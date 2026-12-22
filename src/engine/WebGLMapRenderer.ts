import type {
  EdgeRuntimeGeom,
  LineStyleKind,
  NetworkData,
  RoutePlan,
  StationSymbolType,
} from '../core/types';
import { MAX_RENDER_TRAINS, TRAIN_STRIDE } from '../core/trainSimulator';
import type { CameraSpring } from './CameraSpring';
import {
  ATLAS_FRAG,
  ATLAS_VERT,
  GRID_FRAG,
  GRID_VERT,
  STATION_FRAG,
  STATION_VERT,
  TRACK_FRAG,
  TRACK_VERT,
  TRAIN_FRAG,
  TRAIN_VERT,
} from './shaders';

function hexToRgb01(hex: string): [number, number, number] {
  const n = parseInt(hex.replace('#', ''), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function styleToId(style: LineStyleKind): number {
  switch (style) {
    case 'metro':
      return 0;
    case 'metro_express':
      return 1;
    case 'suburban_double':
      return 2;
    case 'airport':
      return 3;
    case 'tram':
      return 4;
  }
}

function symbolToId(sym: StationSymbolType): number {
  switch (sym) {
    case 'metro_normal':
      return 0;
    case 'metro_transfer':
      return 1;
    case 'metro_long_transfer':
      return 2;
    case 'metro_near_railway':
      return 3;
    case 'suburban_station':
      return 4;
  }
}

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type);
  if (!sh) throw new Error('Failed to create WebGL2 shader');
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(sh) ?? 'unknown';
    gl.deleteShader(sh);
    throw new Error(`Shader compile error: ${info}`);
  }
  return sh;
}

function createProgram(gl: WebGL2RenderingContext, vSrc: string, fSrc: string): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fSrc);
  const prog = gl.createProgram()!;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    throw new Error(`Program link error: ${gl.getProgramInfoLog(prog)}`);
  }
  return prog;
}

export interface RenderFrameParams {
  dt: number;
  timeSec: number;
  darkMode: boolean;
  showGrid: boolean;
  showSuburban: boolean;
  showVirtualTransfers: boolean;
  showStationLabels: boolean;
  showIntervalTimes: boolean;
  showLiveTrains: boolean;
  fontScale: number;
  selectedStationId: number | null;
  originStationId: number | null;
  destinationStationId: number | null;
  activeRoute: RoutePlan | null;
  trainBuffer: Float32Array;
  trainCount: number;
}

interface AtlasQuad {
  cx: number;
  cy: number;
  wWorld: number;
  hWorld: number;
  u0: number;
  v0: number;
  u1: number;
  v1: number;
  opacity: number;
  minZoom: number;
  screenScale: number;
  kind: number; // 0=re-tinted text, 1=pre-styled badge/hex
}

/**
 * Pure WebGL2 5–6 Draw Call Procedural SDF Renderer.
 * Zero per-frame heap allocation; supports M3 spring station pop, smooth dark-mode & layer fades,
 * Figure-1 hexagon interval shields, and full per-segment + long-transfer route time badges.
 */
export class WebGLMapRenderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly net: NetworkData;
  private readonly edgeGeoms: EdgeRuntimeGeom[];
  private readonly lineColorMap = new Map<string, { light: [number, number, number]; dark: [number, number, number]; hex: string }>();

  // Programs
  private readonly gridProg: WebGLProgram;
  private readonly trackProg: WebGLProgram;
  private readonly stationProg: WebGLProgram;
  private readonly trainProg: WebGLProgram;
  private readonly atlasProg: WebGLProgram;

  // VAOs & Dynamic Buffers
  private readonly emptyVao: WebGLVertexArrayObject;
  private readonly trackVao: WebGLVertexArrayObject;
  private readonly trackStateVbo: WebGLBuffer;
  private readonly trackSegCount: number;
  private readonly segEdgeIndex: Int32Array;
  private readonly segIsSuburban: Uint8Array;
  private readonly segIsVirtual: Uint8Array;
  private readonly trackStateData: Float32Array;

  private readonly stationVao: WebGLVertexArrayObject;
  private readonly stationDynVbo: WebGLBuffer;
  private readonly stationDynData: Float32Array;
  private readonly stationSpringScale: Float32Array;
  private readonly stationSpringVel: Float32Array;

  private readonly trainVao: WebGLVertexArrayObject;
  private readonly trainDynVbo: WebGLBuffer;

  // Packed Atlas Layers: Station Labels (static), Interval Hex Shields (static), Route Badges (dynamic)
  private readonly atlasTex: WebGLTexture;
  private readonly atlasSize = 2048;
  private readonly atlasCanvas: HTMLCanvasElement;
  private readonly atlasCtx: CanvasRenderingContext2D;
  private routeAtlasStartY = 1720;

  private readonly labelVao: WebGLVertexArrayObject;
  private readonly labelVbo: WebGLBuffer;
  private labelCount = 0;

  private readonly intervalVao: WebGLVertexArrayObject;
  private readonly intervalVbo: WebGLBuffer;
  private intervalCount = 0;

  private readonly routeBadgeVao: WebGLVertexArrayObject;
  private readonly routeBadgeVbo: WebGLBuffer;
  private routeBadgeCount = 0;
  private lastRouteBadgeKey = '';

  // Smooth M3 animated uniforms
  private darkMix = 0;
  private gridMix = 1;
  private intervalMix = 1;
  private trainsMix = 0;
  private lastSelectedStation: number | null = null;
  private pulseStartTime = -10;
  private lastTrackStateKey = '';

  private dpr = 1;

  constructor(
    canvas: HTMLCanvasElement,
    net: NetworkData,
    edgeGeoms: EdgeRuntimeGeom[],
  ) {
    const gl = canvas.getContext('webgl2', {
      antialias: true,
      alpha: false,
      desynchronized: true,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('WebGL2 is not supported in this browser');
    this.gl = gl;
    this.net = net;
    this.edgeGeoms = edgeGeoms;

    for (const l of net.lines) {
      this.lineColorMap.set(l.code, {
        light: hexToRgb01(l.color),
        dark: hexToRgb01(l.darkColor),
        hex: l.color,
      });
    }

    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    this.gridProg = createProgram(gl, GRID_VERT, GRID_FRAG);
    this.trackProg = createProgram(gl, TRACK_VERT, TRACK_FRAG);
    this.stationProg = createProgram(gl, STATION_VERT, STATION_FRAG);
    this.trainProg = createProgram(gl, TRAIN_VERT, TRAIN_FRAG);
    this.atlasProg = createProgram(gl, ATLAS_VERT, ATLAS_FRAG);

    this.emptyVao = gl.createVertexArray()!;

    // Quad geometry [-1..1] for tracks, stations, trains
    const centeredQuad = new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]);
    const centeredQuadVbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, centeredQuadVbo);
    gl.bufferData(gl.ARRAY_BUFFER, centeredQuad, gl.STATIC_DRAW);

    // Quad geometry [0..1] for atlas quads
    const unitQuad = new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]);
    const unitQuadVbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, unitQuadVbo);
    gl.bufferData(gl.ARRAY_BUFFER, unitQuad, gl.STATIC_DRAW);

    // === Build DC 2: Tracks ===
    const segRows: number[] = [];
    const segEdgeIdxList: number[] = [];
    const segSubList: number[] = [];
    const segVirtList: number[] = [];

    for (const edge of net.edges) {
      const col = this.lineColorMap.get(edge.lineCode) ?? {
        light: [0.3, 0.4, 0.6],
        dark: [0.5, 0.6, 0.8],
        hex: '#446699',
      };
      const pts = edge.waypoints;
      const w = edge.style === 'suburban_double' ? 3.5 : edge.style === 'tram' ? 3.2 : 4.2;
      const stId = styleToId(edge.style);
      const isSub = edge.style === 'suburban_double' ? 1 : 0;
      for (let i = 0; i + 3 < pts.length; i += 2) {
        segRows.push(
          pts[i],
          pts[i + 1],
          pts[i + 2],
          pts[i + 3],
          col.light[0],
          col.light[1],
          col.light[2],
          col.dark[0],
          col.dark[1],
          col.dark[2],
          w,
          stId,
          edge.id,
          isSub,
        );
        segEdgeIdxList.push(edge.id);
        segSubList.push(isSub);
        segVirtList.push(0);
      }
    }

    // Virtual transfer dashed links
    for (const vl of net.virtualLinks) {
      if (vl.points.length >= 4) {
        segRows.push(
          vl.points[0],
          vl.points[1],
          vl.points[2],
          vl.points[3],
          0.32,
          0.38,
          0.52,
          0.62,
          0.72,
          0.92,
          2.0,
          5, // virtual_dash
          -1,
          0,
        );
        segEdgeIdxList.push(-1);
        segSubList.push(0);
        segVirtList.push(1);
      }
    }

    this.trackSegCount = segEdgeIdxList.length;
    this.segEdgeIndex = Int32Array.from(segEdgeIdxList);
    this.segIsSuburban = Uint8Array.from(segSubList);
    this.segIsVirtual = Uint8Array.from(segVirtList);
    this.trackStateData = new Float32Array(this.trackSegCount);

    const trackStaticVbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, trackStaticVbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(segRows), gl.STATIC_DRAW);

    this.trackStateVbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.trackStateVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.trackStateData, gl.DYNAMIC_DRAW);

    this.trackVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.trackVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, centeredQuadVbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, trackStaticVbo);
    const trackStride = 14 * 4;
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, trackStride, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, trackStride, 8);
    gl.vertexAttribDivisor(2, 1);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 3, gl.FLOAT, false, trackStride, 16);
    gl.vertexAttribDivisor(3, 1);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 3, gl.FLOAT, false, trackStride, 28);
    gl.vertexAttribDivisor(4, 1);
    gl.enableVertexAttribArray(5);
    gl.vertexAttribPointer(5, 4, gl.FLOAT, false, trackStride, 40);
    gl.vertexAttribDivisor(5, 1);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.trackStateVbo);
    gl.enableVertexAttribArray(6);
    gl.vertexAttribPointer(6, 1, gl.FLOAT, false, 4, 0);
    gl.vertexAttribDivisor(6, 1);

    // === Build DC 3: Stations ===
    const stCount = net.stations.length;
    const stStatic = new Float32Array(stCount * 11);
    this.stationDynData = new Float32Array(stCount * 3);
    this.stationSpringScale = new Float32Array(stCount).fill(1);
    this.stationSpringVel = new Float32Array(stCount);

    for (let i = 0; i < stCount; i++) {
      const s = net.stations[i];
      const primaryLine = s.lines[0] ?? 'M1';
      const col = this.lineColorMap.get(primaryLine) ?? {
        light: [0.15, 0.35, 0.65],
        dark: [0.35, 0.6, 0.9],
        hex: '#2255AA',
      };
      const isSub = s.symbolType === 'suburban_station' ? 1 : 0;
      const radius =
        s.symbolType === 'metro_transfer' || s.symbolType === 'metro_long_transfer'
          ? 7.2
          : s.symbolType === 'metro_near_railway' || isSub
            ? 5.6
            : 4.3;
      const b = i * 11;
      stStatic[b] = s.x;
      stStatic[b + 1] = s.y;
      stStatic[b + 2] = col.light[0];
      stStatic[b + 3] = col.light[1];
      stStatic[b + 4] = col.light[2];
      stStatic[b + 5] = col.dark[0];
      stStatic[b + 6] = col.dark[1];
      stStatic[b + 7] = col.dark[2];
      stStatic[b + 8] = radius;
      stStatic[b + 9] = symbolToId(s.symbolType);
      stStatic[b + 10] = isSub;

      this.stationDynData[i * 3] = 1;
      this.stationDynData[i * 3 + 1] = 1;
      this.stationDynData[i * 3 + 2] = -1;
    }

    const stStaticVbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, stStaticVbo);
    gl.bufferData(gl.ARRAY_BUFFER, stStatic, gl.STATIC_DRAW);

    this.stationDynVbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.stationDynVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.stationDynData, gl.DYNAMIC_DRAW);

    this.stationVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.stationVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, centeredQuadVbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, stStaticVbo);
    const stStride = 11 * 4;
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, stStride, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 3, gl.FLOAT, false, stStride, 8);
    gl.vertexAttribDivisor(2, 1);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 3, gl.FLOAT, false, stStride, 20);
    gl.vertexAttribDivisor(3, 1);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 3, gl.FLOAT, false, stStride, 32);
    gl.vertexAttribDivisor(4, 1);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.stationDynVbo);
    gl.enableVertexAttribArray(5);
    gl.vertexAttribPointer(5, 3, gl.FLOAT, false, 12, 0);
    gl.vertexAttribDivisor(5, 1);

    // === Build DC 4: Live Trains ===
    this.trainDynVbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.trainDynVbo);
    gl.bufferData(gl.ARRAY_BUFFER, MAX_RENDER_TRAINS * TRAIN_STRIDE * 4, gl.DYNAMIC_DRAW);

    this.trainVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.trainVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, centeredQuadVbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.trainDynVbo);
    // Train buffer layout: [x, y, angle, r, g, b, flags, scale] -> pack as 2 attribs with matching shader
    // Note: remap pose (x,y,angle,scale) via shader-aligned layout:
    // Actually our TRAIN_STRIDE is [x, y, angle, r, g, b, flags, scale]; let's match cleanly:
    // Let's reorder in upload or adjust pointers — better: upload uses stride 32 bytes:
    // Wait: a_pose expects (x, y, angle, scale) and a_style expects (r, g, b, flags).
    // Let's check: in TrainSimulator, [0]=x, [1]=y, [2]=angle, [3]=r, [4]=g, [5]=b, [6]=flags, [7]=scale!
    // We'll bind a_pose (vec4) and a_style (vec4) cleanly by swizzling a compact scratch buffer or reordering in shaders?
    // Even simpler & zero-cost: create a 32B-aligned VBO layout where shader reads (x,y,angle,r) & (g,b,flags,scale) OR update TrainSimulator?
    // Let's keep both crisp: we'll copy with zero allocation in uploadTrains!
    const trainStrideBytes = 8 * 4;
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, trainStrideBytes, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, trainStrideBytes, 16);
    gl.vertexAttribDivisor(2, 1);

    // === Build DC 5: High-DPI Packed Atlas (Station Labels + Interval Hex Shields + Route Badges) ===
    this.atlasCanvas = document.createElement('canvas');
    this.atlasCanvas.width = this.atlasSize;
    this.atlasCanvas.height = this.atlasSize;
    this.atlasCtx = this.atlasCanvas.getContext('2d')!;

    this.atlasTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    const makeAtlasVao = () => {
      const vbo = gl.createBuffer()!;
      const vao = gl.createVertexArray()!;
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, unitQuadVbo);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      const s = 12 * 4;
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 4, gl.FLOAT, false, s, 0);
      gl.vertexAttribDivisor(1, 1);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 4, gl.FLOAT, false, s, 16);
      gl.vertexAttribDivisor(2, 1);
      gl.enableVertexAttribArray(3);
      gl.vertexAttribPointer(3, 4, gl.FLOAT, false, s, 32);
      gl.vertexAttribDivisor(3, 1);
      return { vao, vbo };
    };

    const lbl = makeAtlasVao();
    this.labelVao = lbl.vao;
    this.labelVbo = lbl.vbo;

    const intv = makeAtlasVao();
    this.intervalVao = intv.vao;
    this.intervalVbo = intv.vbo;

    const rbd = makeAtlasVao();
    this.routeBadgeVao = rbd.vao;
    this.routeBadgeVbo = rbd.vbo;

    this.rebuildStaticAtlas();
    // Re-bake once open-source web fonts finish loading for razor-sharp typography
    if (typeof document !== 'undefined' && document.fonts) {
      void document.fonts.ready.then(() => {
        this.rebuildStaticAtlas();
        this.lastRouteBadgeKey = '';
      });
    }

    gl.bindVertexArray(null);
  }

  private readonly trainGpuScratch = new Float32Array(MAX_RENDER_TRAINS * TRAIN_STRIDE);

  private packQuadsToFloat32(quads: AtlasQuad[]): Float32Array {
    const out = new Float32Array(quads.length * 12);
    for (let i = 0; i < quads.length; i++) {
      const q = quads[i];
      const b = i * 12;
      out[b] = q.cx;
      out[b + 1] = q.cy;
      out[b + 2] = q.wWorld;
      out[b + 3] = q.hWorld;
      out[b + 4] = q.u0;
      out[b + 5] = q.v0;
      out[b + 6] = q.u1;
      out[b + 7] = q.v1;
      out[b + 8] = q.opacity;
      out[b + 9] = q.minZoom;
      out[b + 10] = q.screenScale;
      out[b + 11] = q.kind;
    }
    return out;
  }

  /**
   * Rasterizes all 446 station labels (horizontal & vertical) + reusable Figure-1 Hexagon Time Shields
   * into one packed 2048x2048 high-DPI WebGL2 texture atlas.
   */
  private rebuildStaticAtlas(): void {
    const ctx = this.atlasCtx;
    const S = this.atlasSize;
    ctx.clearRect(0, 0, S, S);

    let cursorX = 2;
    let cursorY = 2;
    let rowH = 0;

    const allocRect = (w: number, h: number): { x: number; y: number } | null => {
      const pw = Math.ceil(w) + 2;
      const ph = Math.ceil(h) + 2;
      if (cursorX + pw >= S - 2) {
        cursorX = 2;
        cursorY += rowH + 2;
        rowH = 0;
      }
      if (cursorY + ph >= S - 320) return null; // Keep bottom 320px shelf for dynamic route badges
      const pos = { x: cursorX, y: cursorY };
      cursorX += pw;
      if (ph > rowH) rowH = ph;
      return pos;
    };

    const labelQuads: AtlasQuad[] = [];
    const scalePx = 2.4; // Crisp supersampled rasterization

    // 1. Station Labels (Red channel = halo mask, Green channel = ink mask for instant Light/Dark GPU tinting!)
    for (const st of this.net.stations) {
      const isTransfer =
        st.symbolType === 'metro_transfer' ||
        st.symbolType === 'metro_long_transfer' ||
        st.symbolType === 'metro_near_railway';
      const isSub = st.symbolType === 'suburban_station';
      const fontPt = isTransfer ? 9.5 : 8.2;
      const fontPx = Math.round(fontPt * scalePx);
      const weight = isTransfer ? '700' : '500';
      ctx.font = `${weight} ${fontPx}px "Noto Sans SC", "Source Han Sans SC", system-ui, sans-serif`;

      const vertical = st.label.vertical && st.name.length <= 7;
      let boxW: number;
      let boxH: number;
      if (vertical) {
        boxW = fontPx + 10;
        boxH = st.name.length * (fontPx * 1.06) + 10;
      } else {
        const m = ctx.measureText(st.name);
        boxW = Math.ceil(m.width) + 12;
        boxH = fontPx + 10;
      }

      const slot = allocRect(boxW, boxH);
      if (!slot) continue;

      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      ctx.lineWidth = 4.6;

      const drawText = (strokeStyle: string | null, fillStyle: string | null) => {
        if (vertical) {
          const step = fontPx * 1.04;
          const startY = slot.y + boxH * 0.5 - ((st.name.length - 1) * step) * 0.5;
          for (let ci = 0; ci < st.name.length; ci++) {
            const ch = st.name[ci];
            if (strokeStyle) {
              ctx.strokeStyle = strokeStyle;
              ctx.strokeText(ch, slot.x + boxW * 0.5, startY + ci * step);
            }
            if (fillStyle) {
              ctx.fillStyle = fillStyle;
              ctx.fillText(ch, slot.x + boxW * 0.5, startY + ci * step);
            }
          }
        } else {
          if (strokeStyle) {
            ctx.strokeStyle = strokeStyle;
            ctx.strokeText(st.name, slot.x + boxW * 0.5, slot.y + boxH * 0.5);
          }
          if (fillStyle) {
            ctx.fillStyle = fillStyle;
            ctx.fillText(st.name, slot.x + boxW * 0.5, slot.y + boxH * 0.5);
          }
        }
      };

      // Pass 1: Red halo mask
      drawText('#ff0000', null);
      // Pass 2: Green crisp glyph ink
      drawText(null, '#00ff00');
      ctx.restore();

      // Anchor placement relative to station (preserving BJMINI.ai label side)
      const wWorld = boxW / scalePx;
      const hWorld = boxH / scalePx;
      const dx = Math.max(-24, Math.min(24, st.label.dx));
      const dy = Math.max(-24, Math.min(24, st.label.dy));
      const cx = st.x + (Math.abs(dx) < 3 ? 0 : dx > 0 ? wWorld * 0.5 + 7 : -wWorld * 0.5 - 7);
      const cy = st.y + (Math.abs(dy) < 3 ? (Math.abs(dx) < 3 ? -hWorld * 0.5 - 7 : 0) : dy > 0 ? hWorld * 0.5 + 7 : -hWorld * 0.5 - 7);

      labelQuads.push({
        cx,
        cy,
        wWorld,
        hWorld,
        u0: slot.x / S,
        v0: slot.y / S,
        u1: (slot.x + boxW) / S,
        v1: (slot.y + boxH) / S,
        opacity: isSub ? 0.88 : 1.0,
        minZoom: isTransfer ? 0.25 : 0.62,
        screenScale: 1,
        kind: 0,
      });
    }

    // 2. Reusable Figure-1 Hexagon Interval Time Shields (1..60 min)
    const hexUvByMin = new Map<number, { u0: number; v0: number; u1: number; v1: number }>();
    const uniqueMins = new Set<number>();
    for (const g of this.edgeGeoms) uniqueMins.add(g.edge.displayMin);

    const hexSizePx = 38;
    for (const minVal of uniqueMins) {
      const slot = allocRect(hexSizePx, hexSizePx);
      if (!slot) break;
      const cx = slot.x + hexSizePx * 0.5;
      const cy = slot.y + hexSizePx * 0.5;
      const r = hexSizePx * 0.41;

      ctx.save();
      ctx.beginPath();
      for (let k = 0; k < 6; k++) {
        const ang = (Math.PI / 3) * k - Math.PI / 6;
        const px = cx + r * Math.cos(ang);
        const py = cy + r * Math.sin(ang);
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fillStyle = '#0f1f48';
      ctx.fill();
      ctx.lineWidth = 2.4;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();

      ctx.font = '700 18px "Barlow Semi Condensed", "DINish", ui-monospace, monospace';
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(minVal), cx, cy + 1);
      ctx.restore();

      hexUvByMin.set(minVal, {
        u0: slot.x / S,
        v0: slot.y / S,
        u1: (slot.x + hexSizePx) / S,
        v1: (slot.y + hexSizePx) / S,
      });
    }

    const intervalQuads: AtlasQuad[] = [];
    for (const g of this.edgeGeoms) {
      const uv = hexUvByMin.get(g.edge.displayMin);
      if (!uv) continue;
      // Only show on edges long enough to avoid crowding at mid-zoom
      const minZoom = g.edge.arcLength < 22 ? 1.15 : g.edge.arcLength < 34 ? 0.72 : 0.45;
      intervalQuads.push({
        cx: g.midX,
        cy: g.midY,
        wWorld: 12.5,
        hWorld: 12.5,
        u0: uv.u0,
        v0: uv.v0,
        u1: uv.u1,
        v1: uv.v1,
        opacity: 0.96,
        minZoom,
        screenScale: 1,
        kind: 1,
      });
    }

    this.routeAtlasStartY = Math.min(S - 260, cursorY + rowH + 6);
    this.uploadAtlasTexture();

    const gl = this.gl;
    this.labelCount = labelQuads.length;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.labelVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.packQuadsToFloat32(labelQuads), gl.STATIC_DRAW);

    this.intervalCount = intervalQuads.length;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.intervalVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.packQuadsToFloat32(intervalQuads), gl.STATIC_DRAW);
  }

  /**
   * Builds crisp per-segment & long-transfer time badges along EVERY segment of the active route!
   */
  private updateRouteBadges(route: RoutePlan | null): void {
    const key = route ? `${route.id}|${route.totalDurationSec}` : '';
    if (key === this.lastRouteBadgeKey) return;
    this.lastRouteBadgeKey = key;

    if (!route) {
      this.routeBadgeCount = 0;
      return;
    }

    const ctx = this.atlasCtx;
    const S = this.atlasSize;
    const startY = this.routeAtlasStartY;
    ctx.clearRect(0, startY, S, S - startY);

    let cxPack = 2;
    let cyPack = startY + 2;
    let rowH = 0;

    const quads: AtlasQuad[] = [];
    const scalePx = 2.2;

    const addPill = (
      text: string,
      bgHex: string,
      worldX: number,
      worldY: number,
      isTransfer: boolean,
    ) => {
      const fontPx = isTransfer ? 20 : 18;
      ctx.font = `700 ${fontPx}px "Barlow Semi Condensed", "Noto Sans SC", sans-serif`;
      const tw = Math.ceil(ctx.measureText(text).width);
      const pw = tw + (isTransfer ? 22 : 16);
      const ph = isTransfer ? 34 : 30;
      if (cxPack + pw + 2 >= S) {
        cxPack = 2;
        cyPack += rowH + 2;
        rowH = 0;
      }
      if (cyPack + ph >= S) return;

      const x = cxPack;
      const y = cyPack;
      cxPack += pw + 2;
      if (ph > rowH) rowH = ph;

      ctx.save();
      const rad = ph * 0.5;
      ctx.beginPath();
      ctx.roundRect(x + 1.5, y + 1.5, pw - 3, ph - 3, rad);
      ctx.fillStyle = bgHex;
      ctx.fill();
      ctx.lineWidth = 2.6;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, x + pw * 0.5, y + ph * 0.5 + 0.5);
      ctx.restore();

      quads.push({
        cx: worldX,
        cy: worldY,
        wWorld: pw / scalePx,
        hWorld: ph / scalePx,
        u0: x / S,
        v0: y / S,
        u1: (x + pw) / S,
        v1: (y + ph) / S,
        opacity: 1,
        minZoom: 0.2,
        screenScale: 1,
        kind: 1,
      });
    };

    for (const seg of route.segments) {
      if (seg.kind === 'ride' && seg.edgeId !== undefined) {
        const g = this.edgeGeoms[seg.edgeId];
        if (!g) continue;
        const mins = Math.max(1, Math.round(seg.durationSec / 60));
        const lineHex = this.lineColorMap.get(seg.lineCode)?.hex ?? '#0b173b';
        addPill(`${mins}分`, lineHex, g.midX, g.midY, false);
      } else if (seg.kind === 'transfer') {
        const stA = this.net.stations[seg.fromStationId];
        const stB = this.net.stations[seg.toStationId];
        const mx = (stA.x + stB.x) * 0.5;
        const my = (stA.y + stB.y) * 0.5 - 14;
        const mins = Math.max(1, Math.round(seg.durationSec / 60));
        const prefix = seg.isVirtualTransfer
          ? '出站换乘'
          : seg.isLongTransfer
            ? '长换乘'
            : '换乘';
        const bg = seg.isVirtualTransfer
          ? '#b91c1c'
          : seg.isLongTransfer
            ? '#d97706'
            : '#1d4ed8';
        addPill(`${prefix} ${mins}分`, bg, mx, my, true);
      }
    }

    // Origin & Destination markers
    const orig = this.net.stations[route.originId];
    const dest = this.net.stations[route.destinationId];
    addPill('起', '#16a34a', orig.x, orig.y - 16, true);
    addPill('终', '#dc2626', dest.x, dest.y - 16, true);

    this.uploadAtlasTexture();
    const gl = this.gl;
    this.routeBadgeCount = quads.length;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.routeBadgeVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.packQuadsToFloat32(quads), gl.DYNAMIC_DRAW);
  }

  private uploadAtlasTexture(): void {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.atlasCanvas);
    gl.generateMipmap(gl.TEXTURE_2D);
  }

  resize(cssWidth: number, cssHeight: number): void {
    this.dpr = Math.min(2.5, window.devicePixelRatio || 1);
    const canvas = this.gl.canvas as HTMLCanvasElement;
    const pw = Math.max(1, Math.round(cssWidth * this.dpr));
    const ph = Math.max(1, Math.round(cssHeight * this.dpr));
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    this.gl.viewport(0, 0, pw, ph);
  }

  render(cam: CameraSpring, params: RenderFrameParams): void {
    const gl = this.gl;
    const dt = Math.min(0.05, Math.max(0.001, params.dt));

    // Smooth M3 Standard Easing (~220-260ms exponential approach)
    const darkTarget = params.darkMode ? 1 : 0;
    this.darkMix += (darkTarget - this.darkMix) * Math.min(1, dt * 11);
    const gridTarget = params.showGrid ? 1 : 0;
    this.gridMix += (gridTarget - this.gridMix) * Math.min(1, dt * 12);
    const intvTarget = params.showIntervalTimes && !params.activeRoute ? 1 : 0;
    this.intervalMix += (intvTarget - this.intervalMix) * Math.min(1, dt * 13);
    const trainTarget = params.showLiveTrains ? 1 : 0;
    this.trainsMix += (trainTarget - this.trainsMix) * Math.min(1, dt * 13);

    // Trigger M3 station click spring impulse when selected station changes
    if (params.selectedStationId !== this.lastSelectedStation) {
      this.lastSelectedStation = params.selectedStationId;
      if (params.selectedStationId !== null) {
        this.stationSpringVel[params.selectedStationId] = 11.5; // Expressive pop velocity
        this.pulseStartTime = params.timeSec;
      }
    }

    // Update track state buffer only when route / layer visibility changes
    const routeKey = `${params.activeRoute?.id ?? ''}|${params.showSuburban ? 1 : 0}|${params.showVirtualTransfers ? 1 : 0}`;
    if (routeKey !== this.lastTrackStateKey) {
      this.lastTrackStateKey = routeKey;
      const activeEdges = params.activeRoute?.edgeIds ?? null;
      for (let i = 0; i < this.trackSegCount; i++) {
        if (this.segIsSuburban[i] && !params.showSuburban) {
          this.trackStateData[i] = -2;
        } else if (this.segIsVirtual[i] && !params.showVirtualTransfers) {
          this.trackStateData[i] = -2;
        } else if (activeEdges) {
          this.trackStateData[i] = activeEdges.has(this.segEdgeIndex[i]) ? 1 : -1;
        } else {
          this.trackStateData[i] = 0;
        }
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, this.trackStateVbo);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.trackStateData);
    }

    // Update station M3 spring scales, opacities & ripple pulse (0-GC)
    const stCount = this.net.stations.length;
    const activeStations = params.activeRoute?.stationIds ?? null;
    const pulseAge = params.timeSec - this.pulseStartTime;
    const pulsePhase = pulseAge >= 0 ? (pulseAge * 0.72) % 1.0 : -1;

    for (let i = 0; i < stCount; i++) {
      const s = this.net.stations[i];
      const isSelected = params.selectedStationId === i;
      const isEnd = params.originStationId === i || params.destinationStationId === i;
      const isOnRoute = activeStations ? activeStations.has(i) : false;

      const targetScale = isSelected ? 1.32 : isEnd ? 1.28 : isOnRoute ? 1.12 : 1.0;
      const curS = this.stationSpringScale[i];
      const curV = this.stationSpringVel[i];
      // Expressive Spatial Spring: stiffness=500, damping=28
      const acc = (targetScale - curS) * 420 - curV * 26;
      const nextV = curV + acc * dt;
      const nextS = curS + nextV * dt;
      this.stationSpringScale[i] = nextS;
      this.stationSpringVel[i] = nextV;

      let opacity = 1.0;
      if (s.symbolType === 'suburban_station' && !params.showSuburban) opacity = 0.0;
      else if (activeStations && !isOnRoute && !isSelected) opacity = 0.22;

      const b = i * 3;
      this.stationDynData[b] = nextS;
      this.stationDynData[b + 1] = opacity;
      this.stationDynData[b + 2] = isSelected ? pulsePhase : -1;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.stationDynVbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.stationDynData);

    // Update route per-segment & long-transfer badges when activeRoute changes
    this.updateRouteBadges(params.activeRoute);

    const vw = cam.viewportW;
    const vh = cam.viewportH;

    // === DC 1: Procedural 田字格 Background ===
    gl.useProgram(this.gridProg);
    gl.uniform2f(gl.getUniformLocation(this.gridProg, 'u_viewport'), vw, vh);
    gl.uniform2f(gl.getUniformLocation(this.gridProg, 'u_camPos'), cam.x, cam.y);
    gl.uniform1f(gl.getUniformLocation(this.gridProg, 'u_camZoom'), cam.zoom);
    gl.uniform1f(gl.getUniformLocation(this.gridProg, 'u_dark'), this.darkMix);
    gl.uniform1f(gl.getUniformLocation(this.gridProg, 'u_showGrid'), this.gridMix);
    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // === DC 2: Analytical SDF Tracks ===
    gl.useProgram(this.trackProg);
    gl.uniform2f(gl.getUniformLocation(this.trackProg, 'u_viewport'), vw, vh);
    gl.uniform2f(gl.getUniformLocation(this.trackProg, 'u_camPos'), cam.x, cam.y);
    gl.uniform1f(gl.getUniformLocation(this.trackProg, 'u_camZoom'), cam.zoom);
    gl.uniform1f(gl.getUniformLocation(this.trackProg, 'u_dark'), this.darkMix);
    gl.uniform1f(gl.getUniformLocation(this.trackProg, 'u_time'), params.timeSec);
    gl.bindVertexArray(this.trackVao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.trackSegCount);

    // === DC 3: Analytical SDF Stations & M3 Click Pulse ===
    gl.useProgram(this.stationProg);
    gl.uniform2f(gl.getUniformLocation(this.stationProg, 'u_viewport'), vw, vh);
    gl.uniform2f(gl.getUniformLocation(this.stationProg, 'u_camPos'), cam.x, cam.y);
    gl.uniform1f(gl.getUniformLocation(this.stationProg, 'u_camZoom'), cam.zoom);
    gl.uniform1f(gl.getUniformLocation(this.stationProg, 'u_dark'), this.darkMix);
    gl.bindVertexArray(this.stationVao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, stCount);

    // === DC 4: Instanced SDF Live Trains (0-GC) ===
    if (this.trainsMix > 0.01 && params.trainCount > 0) {
      // Pack SOA buffer [x, y, angle, r, g, b, flags, scale] -> shader [x, y, angle, scale, r, g, b, flags]
      const src = params.trainBuffer;
      const dst = this.trainGpuScratch;
      const tc = params.trainCount;
      for (let i = 0; i < tc; i++) {
        const b = i * TRAIN_STRIDE;
        dst[b] = src[b];
        dst[b + 1] = src[b + 1];
        dst[b + 2] = src[b + 2];
        dst[b + 3] = src[b + 7]; // scale
        dst[b + 4] = src[b + 3]; // r
        dst[b + 5] = src[b + 4]; // g
        dst[b + 6] = src[b + 5]; // b
        dst[b + 7] = src[b + 6]; // flags
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, this.trainDynVbo);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, dst.subarray(0, tc * TRAIN_STRIDE));

      gl.useProgram(this.trainProg);
      gl.uniform2f(gl.getUniformLocation(this.trainProg, 'u_viewport'), vw, vh);
      gl.uniform2f(gl.getUniformLocation(this.trainProg, 'u_camPos'), cam.x, cam.y);
      gl.uniform1f(gl.getUniformLocation(this.trainProg, 'u_camZoom'), cam.zoom);
      gl.uniform1f(gl.getUniformLocation(this.trainProg, 'u_alpha'), this.trainsMix);
      gl.uniform1f(gl.getUniformLocation(this.trainProg, 'u_time'), params.timeSec);
      gl.uniform1f(gl.getUniformLocation(this.trainProg, 'u_dark'), this.darkMix);
      gl.bindVertexArray(this.trainVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, tc);
    }

    // === DC 5: High-DPI Packed Atlas (Station Labels + Interval Hex Shields + Route Badges) ===
    gl.useProgram(this.atlasProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
    gl.uniform1i(gl.getUniformLocation(this.atlasProg, 'u_atlas'), 0);
    gl.uniform2f(gl.getUniformLocation(this.atlasProg, 'u_viewport'), vw, vh);
    gl.uniform2f(gl.getUniformLocation(this.atlasProg, 'u_camPos'), cam.x, cam.y);
    gl.uniform1f(gl.getUniformLocation(this.atlasProg, 'u_camZoom'), cam.zoom);
    gl.uniform1f(gl.getUniformLocation(this.atlasProg, 'u_dark'), this.darkMix);
    gl.uniform1f(gl.getUniformLocation(this.atlasProg, 'u_fontScale'), params.fontScale);

    const uLayerAlpha = gl.getUniformLocation(this.atlasProg, 'u_layerAlpha');

    if (params.showStationLabels && this.labelCount > 0) {
      gl.uniform1f(uLayerAlpha, params.activeRoute ? 0.52 : 1.0);
      gl.bindVertexArray(this.labelVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.labelCount);
    }

    if (this.intervalMix > 0.01 && this.intervalCount > 0) {
      gl.uniform1f(uLayerAlpha, this.intervalMix);
      gl.bindVertexArray(this.intervalVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.intervalCount);
    }

    if (this.routeBadgeCount > 0) {
      gl.uniform1f(uLayerAlpha, 1.0);
      gl.bindVertexArray(this.routeBadgeVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.routeBadgeCount);
    }

    gl.bindVertexArray(null);
  }

  destroy(): void {
    const gl = this.gl;
    gl.deleteTexture(this.atlasTex);
    gl.deleteProgram(this.gridProg);
    gl.deleteProgram(this.trackProg);
    gl.deleteProgram(this.stationProg);
    gl.deleteProgram(this.trainProg);
    gl.deleteProgram(this.atlasProg);
  }
}
