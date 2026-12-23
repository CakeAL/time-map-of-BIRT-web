use std::env;
use std::fs;
use std::io::Write;
use std::path::Path;

use flate2::write::GzEncoder;
use flate2::Compression;
use lyon_tessellation::geom::point;
use lyon_tessellation::path::Path as LyonPath;
use lyon_tessellation::{
    BuffersBuilder, FillOptions, FillRule, FillTessellator, FillVertex, LineCap, LineJoin,
    StrokeOptions, StrokeTessellator, StrokeVertex, VertexBuffers,
};
use usvg::{Node, Options, Paint, Tree};

const WORLD_W: f32 = 2267.87;
const WORLD_H: f32 = 2120.0;

#[repr(C)]
#[derive(Clone, Copy)]
struct GpuVertex {
    x: u16,
    y: u16,
    r: u8,
    g: u8,
    b: u8,
    flags: u8, // bits 0..2 = colorClass (0=exact, 1=paper, 2=ink, 3=muted, 4=railway), bits 3..7 = alpha5 (0..31)
}

fn quantize_u16(val: f32, max_val: f32) -> u16 {
    let t = (val / max_val).clamp(0.0, 1.0);
    (t * 65535.0).round() as u16
}

fn classify_rgb(r: u8, g: u8, b: u8) -> u8 {
    let rf = r as f32 / 2.55;
    let gf = g as f32 / 2.55;
    let bf = b as f32 / 2.55;
    let max_c = rf.max(gf).max(bf);
    let min_c = rf.min(gf).min(bf);
    let chroma = max_c - min_c;
    if chroma <= 2.8 {
        if min_c >= 97.5 {
            return 1; // paper white -> dark navy
        }
        if max_c <= 13.0 {
            return 2; // ink black -> crisp off-white
        }
        if max_c <= 64.0 {
            return 3; // muted gray (English labels)
        }
    }
    if (35.0..=68.0).contains(&rf) && gf <= 16.0 && bf <= 16.0 {
        return 4; // dark crimson railway hub label -> bright coral-red in dark mode
    }
    0 // exact original AI metro/rail color
}

fn pack_flags(color_class: u8, alpha: f32) -> u8 {
    let a5 = (alpha.clamp(0.0, 1.0) * 31.0).round() as u8;
    (color_class & 0x07) | ((a5 & 0x1F) << 3)
}

fn sample_paint(paint: &Paint, opacity: f32, wx: f32, wy: f32, abs_ts: usvg::Transform) -> (u8, u8, u8, u8) {
    match paint {
        Paint::Color(c) => {
            let cls = classify_rgb(c.red, c.green, c.blue);
            (c.red, c.green, c.blue, pack_flags(cls, opacity))
        }
        Paint::LinearGradient(lg) => {
            // Map world point back into gradient local space via combined transform
            let combined = abs_ts.pre_concat(lg.transform());
            let (lx, ly) = if let Some(inv) = combined.invert() {
                let mut pt = usvg::tiny_skia_path::Point::from_xy(wx, wy);
                inv.map_point(&mut pt);
                (pt.x, pt.y)
            } else {
                (wx, wy)
            };
            let dx = lg.x2() - lg.x1();
            let dy = lg.y2() - lg.y1();
            let len_sq = dx * dx + dy * dy;
            let t = if len_sq > 1e-6 {
                (((lx - lg.x1()) * dx + (ly - lg.y1()) * dy) / len_sq).clamp(0.0, 1.0)
            } else {
                0.0
            };
            sample_stops(lg.stops(), t, opacity)
        }
        Paint::RadialGradient(rg) => {
            let combined = abs_ts.pre_concat(rg.transform());
            let (lx, ly) = if let Some(inv) = combined.invert() {
                let mut pt = usvg::tiny_skia_path::Point::from_xy(wx, wy);
                inv.map_point(&mut pt);
                (pt.x, pt.y)
            } else {
                (wx, wy)
            };
            let r = rg.r().get().max(1e-4);
            let t = (((lx - rg.cx()).hypot(ly - rg.cy())) / r).clamp(0.0, 1.0);
            sample_stops(rg.stops(), t, opacity)
        }
        Paint::Pattern(_) => (140, 150, 170, pack_flags(3, opacity)),
    }
}

fn sample_stops(stops: &[usvg::Stop], t: f32, base_opacity: f32) -> (u8, u8, u8, u8) {
    if stops.is_empty() {
        return (128, 128, 128, pack_flags(0, base_opacity));
    }
    if t <= stops[0].offset().get() {
        let s = &stops[0];
        let c = s.color();
        return (c.red, c.green, c.blue, pack_flags(0, base_opacity * s.opacity().get()));
    }
    for w in stops.windows(2) {
        let t0 = w[0].offset().get();
        let t1 = w[1].offset().get();
        if t <= t1 {
            let f = if (t1 - t0).abs() > 1e-6 {
                ((t - t0) / (t1 - t0)).clamp(0.0, 1.0)
            } else {
                0.0
            };
            let c0 = w[0].color();
            let c1 = w[1].color();
            let r = (c0.red as f32 + (c1.red as f32 - c0.red as f32) * f).round() as u8;
            let g = (c0.green as f32 + (c1.green as f32 - c0.green as f32) * f).round() as u8;
            let b = (c0.blue as f32 + (c1.blue as f32 - c0.blue as f32) * f).round() as u8;
            let op = (w[0].opacity().get() + (w[1].opacity().get() - w[0].opacity().get()) * f)
                * base_opacity;
            return (r, g, b, pack_flags(0, op));
        }
    }
    let s = stops.last().unwrap();
    let c = s.color();
    (c.red, c.green, c.blue, pack_flags(0, base_opacity * s.opacity().get()))
}

fn convert_to_lyon_path(skia_path: &usvg::tiny_skia_path::Path, ts: usvg::Transform) -> LyonPath {
    let mut builder = LyonPath::builder();
    let mut has_subpath = false;
    let map_pt = |p: usvg::tiny_skia_path::Point| {
        let mut pt = p;
        ts.map_point(&mut pt);
        point(pt.x, pt.y)
    };
    for seg in skia_path.segments() {
        match seg {
            usvg::tiny_skia_path::PathSegment::MoveTo(p) => {
                if has_subpath {
                    builder.end(false);
                }
                builder.begin(map_pt(p));
                has_subpath = true;
            }
            usvg::tiny_skia_path::PathSegment::LineTo(p) => {
                if has_subpath {
                    builder.line_to(map_pt(p));
                }
            }
            usvg::tiny_skia_path::PathSegment::QuadTo(p1, p2) => {
                if has_subpath {
                    builder.quadratic_bezier_to(map_pt(p1), map_pt(p2));
                }
            }
            usvg::tiny_skia_path::PathSegment::CubicTo(p1, p2, p3) => {
                if has_subpath {
                    builder.cubic_bezier_to(map_pt(p1), map_pt(p2), map_pt(p3));
                }
            }
            usvg::tiny_skia_path::PathSegment::Close => {
                if has_subpath {
                    builder.end(true);
                    has_subpath = false;
                }
            }
        }
    }
    if has_subpath {
        builder.end(false);
    }
    builder.build()
}

fn walk_group(
    group: &usvg::Group,
    parent_opacity: f32,
    fill_tess: &mut FillTessellator,
    stroke_tess: &mut StrokeTessellator,
    mesh: &mut VertexBuffers<GpuVertex, u32>,
) {
    let group_op = parent_opacity * group.opacity().get();
    if group_op <= 0.004 {
        return;
    }

    for child in group.children() {
        match child {
            Node::Group(g) => {
                walk_group(g, group_op, fill_tess, stroke_tess, mesh);
            }
            Node::Path(p) => {
                if !p.is_visible() {
                    continue;
                }
                let abs_ts = p.abs_transform();
                if let Some(bbox) = p.abs_bounding_box() {
                    // Skip elements completely below cropped map bottom (PDF banner area y > 2120)
                    if bbox.top() > WORLD_H + 12.0 || bbox.bottom() < -12.0 {
                        continue;
                    }
                }

                // Fill
                if let Some(fill) = p.fill() {
                    let op = group_op * fill.opacity().get();
                    if op > 0.004 {
                        let lyon_path = convert_to_lyon_path(p.data(), abs_ts);
                        let rule = match fill.rule() {
                            usvg::FillRule::NonZero => FillRule::NonZero,
                            usvg::FillRule::EvenOdd => FillRule::EvenOdd,
                        };
                        let opts = FillOptions::tolerance(0.015).with_fill_rule(rule);
                        let paint = fill.paint();
                        let _ = fill_tess.tessellate_path(
                            &lyon_path,
                            &opts,
                            &mut BuffersBuilder::new(mesh, |v: FillVertex| {
                                let pos = v.position();
                                let (r, g, b, flags) = sample_paint(paint, op, pos.x, pos.y, abs_ts);
                                GpuVertex {
                                    x: quantize_u16(pos.x, WORLD_W),
                                    y: quantize_u16(pos.y, WORLD_H),
                                    r,
                                    g,
                                    b,
                                    flags,
                                }
                            }),
                        );
                    }
                }

                // Stroke (with dasharray expansion via tiny_skia_path when present)
                if let Some(stroke) = p.stroke() {
                    let op = group_op * stroke.opacity().get();
                    if op > 0.004 {
                        let dashed_storage;
                        let path_data = if let Some(dash_arr) = stroke.dasharray() {
                            if let Some(sd) = usvg::tiny_skia_path::StrokeDash::new(
                                dash_arr.to_vec(),
                                stroke.dashoffset(),
                            ) {
                                dashed_storage = p.data().dash(&sd, 1.0);
                                dashed_storage.as_ref().unwrap_or(p.data())
                            } else {
                                p.data()
                            }
                        } else {
                            p.data()
                        };

                        let lyon_path = convert_to_lyon_path(path_data, abs_ts);
                        // Scale stroke width by average transform scale
                        let sx = abs_ts.sx.hypot(abs_ts.ky);
                        let sy = abs_ts.kx.hypot(abs_ts.sy);
                        let scale = ((sx + sy) * 0.5).max(1e-4);
                        let cap = match stroke.linecap() {
                            usvg::LineCap::Butt => LineCap::Butt,
                            usvg::LineCap::Round => LineCap::Round,
                            usvg::LineCap::Square => LineCap::Square,
                        };
                        let join = match stroke.linejoin() {
                            usvg::LineJoin::Miter | usvg::LineJoin::MiterClip => LineJoin::Miter,
                            usvg::LineJoin::Round => LineJoin::Round,
                            usvg::LineJoin::Bevel => LineJoin::Bevel,
                        };
                        let opts = StrokeOptions::tolerance(0.015)
                            .with_line_width(stroke.width().get() * scale)
                            .with_line_cap(cap)
                            .with_line_join(join)
                            .with_miter_limit(stroke.miterlimit().get());
                        let paint = stroke.paint();
                        let _ = stroke_tess.tessellate_path(
                            &lyon_path,
                            &opts,
                            &mut BuffersBuilder::new(mesh, |v: StrokeVertex| {
                                let pos = v.position();
                                let (r, g, b, flags) = sample_paint(paint, op, pos.x, pos.y, abs_ts);
                                GpuVertex {
                                    x: quantize_u16(pos.x, WORLD_W),
                                    y: quantize_u16(pos.y, WORLD_H),
                                    r,
                                    g,
                                    b,
                                    flags,
                                }
                            }),
                        );
                    }
                }
            }
            Node::Text(t) => {
                walk_group(t.flattened(), group_op, fill_tess, stroke_tess, mesh);
            }
            Node::Image(_) => {}
        }
    }
}

fn compile_svg_to_bin(in_svg: &Path, out_bin: &Path) {
    let svg_data = fs::read(in_svg).expect("Failed to read input SVG");
    let mut opt = Options::default();
    opt.dpi = 72.0; // Exact 1:1 PDF point coordinates (prevents 96/72 = 1.333x scaling & bottom-right crop!)
    let tree = Tree::from_data(&svg_data, &opt, &usvg::Resolvers::default())
        .expect("Failed to parse SVG with usvg");
    let sz = tree.size();
    assert!(
        (sz.width() - WORLD_W).abs() < 2.0,
        "SVG width mismatch: got {}, expected {} (check DPI/pt units!)",
        sz.width(),
        WORLD_W
    );

    let mut mesh: VertexBuffers<GpuVertex, u32> = VertexBuffers::new();
    let mut fill_tess = FillTessellator::new();
    let mut stroke_tess = StrokeTessellator::new();

    walk_group(tree.root(), 1.0, &mut fill_tess, &mut stroke_tess, &mut mesh);

    let v_count = mesh.vertices.len() as u32;
    let i_count = mesh.indices.len() as u32;

    // Pack binary format "BMG1":
    //   [0..4]  "BMG1"
    //   [4..8]  u32 vertexCount
    //   [8..12] u32 indexCount
    //   [12..16] u32 reserved (0)
    //   [16 .. 16 + v*8] vertices (x:u16, y:u16, r:u8, g:u8, b:u8, flags:u8)
    //   [.. + i*4] indices (u32 LE)
    let mut out = Vec::with_capacity(16 + mesh.vertices.len() * 8 + mesh.indices.len() * 4);
    out.extend_from_slice(b"BMG1");
    out.extend_from_slice(&v_count.to_le_bytes());
    out.extend_from_slice(&i_count.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());

    for v in &mesh.vertices {
        out.extend_from_slice(&v.x.to_le_bytes());
        out.extend_from_slice(&v.y.to_le_bytes());
        out.push(v.r);
        out.push(v.g);
        out.push(v.b);
        out.push(v.flags);
    }
    for &idx in &mesh.indices {
        out.extend_from_slice(&idx.to_le_bytes());
    }

    let mut gz = GzEncoder::new(Vec::new(), Compression::best());
    gz.write_all(&out).unwrap();
    let gz_data = gz.finish().unwrap();
    fs::write(out_bin, &gz_data).expect("Failed to write gzipped output bin");

    println!(
        "[BMG1.gz] {} -> {} | verts={} tris={} | raw={:.1} KB, gz={:.1} KB",
        in_svg.display(),
        out_bin.display(),
        v_count,
        i_count / 3,
        out.len() as f64 / 1024.0,
        gz_data.len() as f64 / 1024.0
    );
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() != 3 {
        eprintln!("Usage: svg-to-webgl <input.svg> <output.bin>");
        std::process::exit(1);
    }
    compile_svg_to_bin(Path::new(&args[1]), Path::new(&args[2]));
}
