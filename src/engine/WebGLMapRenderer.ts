import type {
  EdgeRuntimeGeom,
  LineStyleKind,
  NetworkData,
  RoutePlan,
  StationSymbolType,
} from '../core/types';
import {
  MAX_RENDER_TRAINS,
  TRAIN_STRIDE,
  type SuburbanTrainLabel,
} from '../core/trainSimulator';
import type { CameraSpring } from './CameraSpring';
import {
  AI_QUATREFOIL_PATH,
  AI_RAILWAY_STATION_PATH,
  AI_SCALLOP_SEAL_PATH,
  AI_TRANSFER_ARROW_BODY_1,
  AI_TRANSFER_ARROW_BODY_2,
  AI_TRANSFER_ARROW_COLOR,
  AI_TRANSFER_ARROW_WING_1,
  AI_TRANSFER_ARROW_WING_2,
} from '../ui/aiSymbols';
import {
  ATLAS_FRAG,
  ATLAS_VERT,
  GRID_FRAG,
  GRID_VERT,
  MESH_FRAG,
  MESH_VERT,
  STATION_FRAG,
  STATION_VERT,
  TRACK_FRAG,
  TRACK_VERT,
  TRAIN_FRAG,
  TRAIN_VERT,
} from './shaders';

function tintWithWhite(hex: string, mixWhite: number): string {
  const n = parseInt(hex.replace('#', ''), 16);
  const r = Math.round(((n >> 16) & 255) * (1 - mixWhite) + 255 * mixWhite);
  const g = Math.round(((n >> 8) & 255) * (1 - mixWhite) + 255 * mixWhite);
  const b = Math.round((n & 255) * (1 - mixWhite) + 255 * mixWhite);
  return `rgb(${r}, ${g}, ${b})`;
}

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

async function fetchMaybeGzipped(url: string): Promise<ArrayBuffer> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch ${url}: ${res.status}`);
  const buf = await res.arrayBuffer();
  const head = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
  // Check gzip magic 0x1f 0x8b
  if (head[0] === 0x1f && head[1] === 0x8b && typeof DecompressionStream !== 'undefined') {
    const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
    return await new Response(stream).arrayBuffer();
  }
  return buf;
}

interface GpuMeshLayer {
  vao: WebGLVertexArrayObject | null;
  vbo: WebGLBuffer | null;
  ebo: WebGLBuffer | null;
  indexCount: number;
}

export interface RenderFrameParams {
  dt: number;
  timeSec: number;
  darkMode: boolean;
  showGrid: boolean;
  showIntervalTimes: boolean;
  showLiveTrains: boolean;
  fontScale: number;
  selectedStationId: number | null;
  originStationId: number | null;
  destinationStationId: number | null;
  activeRoute: RoutePlan | null;
  trainBuffer: Float32Array;
  trainCount: number;
  suburbanLabels: SuburbanTrainLabel[];
}

/**
 * Pure 100% WebGL2 120fps Renderer (0 SVG DOM nodes!):
 *   DC 1: World-space moving & scaling 田字格 architectural background
 *   DC 2: Pre-triangulated BMG1 Base Map (Rust usvg+lyon, 100% original BJMINI.ai, GPU Dark Mode)
 *   DC 3: Pre-triangulated BMG1 快捷时间 Layer (mutually exclusive with Live Trains)
 *   DC 4: Seamless 2-Pass Vector Route Highlight Ribbon
 *   DC 5: M3 Station Click Spring Pop & Expanding Ripple Pulses
 *   DC 6: 0-GC Instanced SDF Live Trains (1,000+ trains)
 *   DC 7: 4x-Supersampled Authentic Quatrefoil Route Shields, Scalloped Transfer Seals & Route Labels
 */
export class WebGLMapRenderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly net: NetworkData;
  private readonly edgeGeoms: EdgeRuntimeGeom[];
  private readonly lineColorMap = new Map<
    string,
    { light: [number, number, number]; dark: [number, number, number]; hex: string; darkHex: string }
  >();

  private readonly gridProg: WebGLProgram;
  private readonly meshProg: WebGLProgram;
  private readonly trackProg: WebGLProgram;
  private readonly stationProg: WebGLProgram;
  private readonly trainProg: WebGLProgram;
  private readonly atlasProg: WebGLProgram;

  private readonly emptyVao: WebGLVertexArrayObject;
  private baseMesh: GpuMeshLayer = { vao: null, vbo: null, ebo: null, indexCount: 0 };
  private timesMesh: GpuMeshLayer = { vao: null, vbo: null, ebo: null, indexCount: 0 };

  private readonly trackVao: WebGLVertexArrayObject;
  private readonly trackStateVbo: WebGLBuffer;
  private readonly trackSegCount: number;
  private readonly segEdgeIndex: Int32Array;
  private readonly trackStateData: Float32Array;

  private readonly stationVao: WebGLVertexArrayObject;
  private readonly stationDynVbo: WebGLBuffer;
  private readonly stationDynData: Float32Array;
  private readonly stationSpringScale: Float32Array;
  private readonly stationSpringVel: Float32Array;

  private readonly trainVao: WebGLVertexArrayObject;
  private readonly trainDynVbo: WebGLBuffer;
  private readonly trainGpuScratch = new Float32Array(MAX_RENDER_TRAINS * TRAIN_STRIDE);

  // 4x Supersampled Route Quatrefoil Shields + Scalloped Transfer Seals + Route Station Labels
  private readonly badgeCanvas: HTMLCanvasElement;
  private readonly badgeCtx: CanvasRenderingContext2D;
  private readonly badgeTex: WebGLTexture;
  private readonly badgeVao: WebGLVertexArrayObject;
  private readonly badgeVbo: WebGLBuffer;
  private readonly badgeAtlasSize = 2048;
  private routeBadgeCount = 0;
  private lastRouteBadgeKey = '';

  // Dedicated dynamic atlas for live suburban train numbers (S101, S201, S501, S601...)
  private readonly subBadgeCanvas: HTMLCanvasElement;
  private readonly subBadgeCtx: CanvasRenderingContext2D;
  private readonly subBadgeTex: WebGLTexture;
  private readonly subBadgeVao: WebGLVertexArrayObject;
  private readonly subBadgeVbo: WebGLBuffer;
  private subBadgeCount = 0;
  private lastSubBadgeKey = '';

  private darkMix = 0;
  private gridMix = 1;
  private intervalMix = 1;
  private trainsMix = 0;
  private routeDimMix = 0;
  private lastSelectedStation: number | null = null;
  private pulseStartTime = -10;
  private lastTrackStateKey = '';
  private disposed = false;

  constructor(canvas: HTMLCanvasElement, net: NetworkData, edgeGeoms: EdgeRuntimeGeom[]) {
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
        darkHex: l.darkColor,
      });
    }

    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    this.gridProg = createProgram(gl, GRID_VERT, GRID_FRAG);
    this.meshProg = createProgram(gl, MESH_VERT, MESH_FRAG);
    this.trackProg = createProgram(gl, TRACK_VERT, TRACK_FRAG);
    this.stationProg = createProgram(gl, STATION_VERT, STATION_FRAG);
    this.trainProg = createProgram(gl, TRAIN_VERT, TRAIN_FRAG);
    this.atlasProg = createProgram(gl, ATLAS_VERT, ATLAS_FRAG);

    this.emptyVao = gl.createVertexArray()!;

    const centeredQuadVbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, centeredQuadVbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    const unitQuadVbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, unitQuadVbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);

    // Async load pre-triangulated Rust BMG1 meshes directly into GPU memory
    void this.loadBmgMesh('./data/map_base.bin.gz', 'base');
    void this.loadBmgMesh('./data/map_times.bin.gz', 'times');

    // === Exact OCG 98 Track Polylines (0.035 tolerance, zero Catmull-Rom corner overshoot!) ===
    const segRows: number[] = [];
    const segEdgeIdxList: number[] = [];
    for (const edge of net.edges) {
      const col = this.lineColorMap.get(edge.lineCode) ?? {
        light: [0.2, 0.4, 0.8],
        dark: [0.4, 0.65, 1.0],
        hex: '#2563eb',
        darkHex: '#60a5fa',
      };
      const pts = edge.waypoints;
      const w = edge.style === 'suburban_double' ? 4.6 : 4.8;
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
      }
    }

    this.trackSegCount = segEdgeIdxList.length;
    this.segEdgeIndex = Int32Array.from(segEdgeIdxList);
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

    // === M3 Station Pop & Ripple Pulse ===
    const stCount = net.stations.length;
    const stStatic = new Float32Array(stCount * 11);
    this.stationDynData = new Float32Array(stCount * 3);
    this.stationSpringScale = new Float32Array(stCount).fill(1);
    this.stationSpringVel = new Float32Array(stCount);

    for (let i = 0; i < stCount; i++) {
      const s = net.stations[i];
      const col = this.lineColorMap.get(s.lines[0] ?? 'M1') ?? {
        light: [0.15, 0.35, 0.65],
        dark: [0.35, 0.6, 0.9],
        hex: '#2255AA',
        darkHex: '#60a5fa',
      };
      const isSub = s.symbolType === 'suburban_station' ? 1 : 0;
      const radius =
        s.symbolType === 'metro_transfer' || s.symbolType === 'metro_long_transfer' ? 7.4 : 4.6;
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

    // === Live Trains ===
    this.trainDynVbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.trainDynVbo);
    gl.bufferData(gl.ARRAY_BUFFER, MAX_RENDER_TRAINS * TRAIN_STRIDE * 4, gl.DYNAMIC_DRAW);

    this.trainVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.trainVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, centeredQuadVbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.trainDynVbo);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 32, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 32, 16);
    gl.vertexAttribDivisor(2, 1);

    // === 4x Supersampled Route Quatrefoil & Scalloped Seals Atlas ===
    this.badgeCanvas = document.createElement('canvas');
    this.badgeCanvas.width = this.badgeAtlasSize;
    this.badgeCanvas.height = this.badgeAtlasSize;
    this.badgeCtx = this.badgeCanvas.getContext('2d')!;
    this.badgeTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.badgeTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this.badgeVbo = gl.createBuffer()!;
    this.badgeVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.badgeVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, unitQuadVbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.badgeVbo);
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

    // === Suburban Train Number Micro-Badges (S101, S201, S501, S601...) ===
    this.subBadgeCanvas = document.createElement('canvas');
    this.subBadgeCanvas.width = 512;
    this.subBadgeCanvas.height = 512;
    this.subBadgeCtx = this.subBadgeCanvas.getContext('2d')!;
    this.subBadgeTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.subBadgeTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this.subBadgeVbo = gl.createBuffer()!;
    this.subBadgeVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.subBadgeVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, unitQuadVbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.subBadgeVbo);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, s, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, s, 16);
    gl.vertexAttribDivisor(2, 1);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 4, gl.FLOAT, false, s, 32);
    gl.vertexAttribDivisor(3, 1);

    gl.bindVertexArray(null);
  }

  private async loadBmgMesh(url: string, target: 'base' | 'times'): Promise<void> {
    try {
      const buf = await fetchMaybeGzipped(url);
      if (this.disposed) return;
      const view = new DataView(buf);
      const magic = String.fromCharCode(
        view.getUint8(0),
        view.getUint8(1),
        view.getUint8(2),
        view.getUint8(3),
      );
      if (magic !== 'BMG1') throw new Error(`Invalid BMG1 magic in ${url}: ${magic}`);
      const vertCount = view.getUint32(4, true);
      const idxCount = view.getUint32(8, true);
      const vertBytes = vertCount * 8;
      const vertSlice = new Uint8Array(buf, 16, vertBytes);
      const idxSlice = new Uint32Array(buf, 16 + vertBytes, idxCount);

      const gl = this.gl;
      const vao = gl.createVertexArray()!;
      const vbo = gl.createBuffer()!;
      const ebo = gl.createBuffer()!;

      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, vertSlice, gl.STATIC_DRAW);

      // Layout: x:u16, y:u16 (norm 0..1), r:u8, g:u8, b:u8, flags:u8 (norm 0..1)
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.UNSIGNED_SHORT, true, 8, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, 8, 4);

      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ebo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idxSlice, gl.STATIC_DRAW);
      gl.bindVertexArray(null);

      const layer: GpuMeshLayer = { vao, vbo, ebo, indexCount: idxCount };
      if (target === 'base') this.baseMesh = layer;
      else this.timesMesh = layer;
    } catch (e) {
      console.error('Failed to load BMG1 mesh:', url, e);
    }
  }

  /**
   * Renders 5x-supersampled 100% authentic BJMINI.ai route overlays:
   * - Exact plump stroke-free pastel 4-petal quatrefoil shields (extracted from OCG 101!)
   * - Exact BJMINI.ai station circles, twin-arrow transfer rings, and 6-lobe railway stations (OCG 102!)
   * - Crisp 12-scallop transfer seals & Origin/Dest pins (NO duplicate station names, NO messy stencil clipping!)
   */
  private updateRouteBadges(route: RoutePlan | null, darkMode: boolean): void {
    const key = route ? `${route.id}|${route.totalDurationSec}|${darkMode ? 1 : 0}` : '';
    if (key === this.lastRouteBadgeKey) return;
    this.lastRouteBadgeKey = key;

    if (!route) {
      this.routeBadgeCount = 0;
      return;
    }

    const ctx = this.badgeCtx;
    const S = this.badgeAtlasSize;
    ctx.clearRect(0, 0, S, S);

    let cxPack = 6;
    let cyPack = 6;
    let rowH = 0;
    const rows: number[] = [];
    const scalePx = 5.0;

    const alloc = (pw: number, ph: number) => {
      if (cxPack + pw + 6 >= S) {
        cxPack = 6;
        cyPack += rowH + 6;
        rowH = 0;
      }
      if (cyPack + ph + 6 >= S) return null;
      const pos = { x: cxPack, y: cyPack };
      cxPack += pw + 6;
      if (ph > rowH) rowH = ph;
      return pos;
    };

    const pushQuad = (
      worldX: number,
      worldY: number,
      slotX: number,
      slotY: number,
      pw: number,
      ph: number,
      fixedWorld = false,
    ) => {
      rows.push(
        worldX,
        worldY,
        pw / scalePx,
        ph / scalePx,
        slotX / S,
        slotY / S,
        (slotX + pw) / S,
        (slotY + ph) / S,
        1,
        0.1,
        fixedWorld ? 0 : 1,
        1,
      );
    };

    const qfPath = new Path2D(AI_QUATREFOIL_PATH);
    const arrowBody1 = new Path2D(AI_TRANSFER_ARROW_BODY_1);
    const arrowWing1 = new Path2D(AI_TRANSFER_ARROW_WING_1);
    const arrowBody2 = new Path2D(AI_TRANSFER_ARROW_BODY_2);
    const arrowWing2 = new Path2D(AI_TRANSFER_ARROW_WING_2);
    const sealPath = new Path2D(AI_SCALLOP_SEAL_PATH);
    const railPath = new Path2D(AI_RAILWAY_STATION_PATH);

    // 1. Exact BJMINI.ai stroke-free plump pastel quatrefoil shield
    const drawAiQuatrefoil = (mins: number, lineHex: string, worldX: number, worldY: number) => {
      const sz = 66;
      const slot = alloc(sz, sz);
      if (!slot) return;
      ctx.save();
      ctx.translate(slot.x + 2, slot.y + 3);
      ctx.scale((sz - 4) / 11.56, (sz - 6) / 11.04);
      ctx.fillStyle = darkMode ? '#152038' : tintWithWhite(lineHex, 0.80);
      ctx.fill(qfPath);
      ctx.restore();

      ctx.save();
      ctx.font = '700 31px "Barlow Semi Condensed", "DINish", system-ui, sans-serif';
      ctx.fillStyle = darkMode ? tintWithWhite(lineHex, 0.56) : lineHex;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(mins), slot.x + sz * 0.5, slot.y + sz * 0.5 + 1);
      ctx.restore();
      pushQuad(worldX, worldY, slot.x, slot.y, sz, sz, true);
    };

    // 2. Exact BJMINI.ai station symbol (Regular ring / Twin-Arrow Transfer ring / 6-Lobe Railway ring)
    const drawAiStationSymbol = (
      st: NetworkData['stations'][number],
      lineHex: string,
    ) => {
      const isTransfer =
        st.symbolType === 'metro_transfer' || st.symbolType === 'metro_long_transfer';
      const isRail =
        st.symbolType === 'metro_near_railway' || st.symbolType === 'suburban_station';
      const sz = isTransfer ? 96 : isRail ? 76 : 62;
      const slot = alloc(sz, sz);
      if (!slot) return;
      const cx = slot.x + sz * 0.5;
      const cy = slot.y + sz * 0.5;
      const paper = darkMode ? '#0d1321' : '#ffffff';

      ctx.save();
      if (isTransfer) {
        ctx.translate(slot.x, slot.y);
        ctx.scale(sz / 32, sz / 32);
        ctx.beginPath();
        ctx.arc(16, 16, 15, 0, Math.PI * 2);
        ctx.fillStyle = paper;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(16, 16, 12.2, 0, Math.PI * 2);
        ctx.fillStyle = paper;
        ctx.fill();
        ctx.lineWidth = 3.2;
        ctx.strokeStyle = darkMode ? '#eef3ff' : '#000000';
        ctx.stroke();
        // Exact BJMINI.ai OCG 102 curved twin arrows (white-filled blue-stroked bodies + solid blue wings!)
        ctx.fillStyle = paper;
        ctx.strokeStyle = AI_TRANSFER_ARROW_COLOR;
        ctx.lineWidth = 0.55;
        ctx.fill(arrowBody1);
        ctx.stroke(arrowBody1);
        ctx.fill(arrowBody2);
        ctx.stroke(arrowBody2);
        ctx.fillStyle = AI_TRANSFER_ARROW_COLOR;
        ctx.fill(arrowWing1);
        ctx.fill(arrowWing2);
      } else if (isRail) {
        ctx.translate(slot.x, slot.y);
        ctx.scale(sz / 32, sz / 32);
        ctx.fillStyle = paper;
        ctx.fill(railPath);
        ctx.lineWidth = 3.2;
        ctx.strokeStyle = lineHex;
        ctx.stroke(railPath);
      } else {
        // Outer white halo + colored ring + white core matching OCG 102
        ctx.beginPath();
        ctx.arc(cx, cy, sz * 0.44, 0, Math.PI * 2);
        ctx.fillStyle = paper;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(cx, cy, sz * 0.34, 0, Math.PI * 2);
        ctx.fillStyle = paper;
        ctx.fill();
        ctx.lineWidth = sz * 0.14;
        ctx.strokeStyle = lineHex;
        ctx.stroke();
      }
      ctx.restore();
      pushQuad(st.x, st.y, slot.x, slot.y, sz, sz, true);
    };

    // 3. Exact BJMINI.ai OCG 101 soft wavy 10-lobe scalloped transfer time seal (zero spiky stars!)
    const drawScallopedTransferSeal = (
      mins: number,
      fromHex: string,
      toHex: string,
      worldX: number,
      worldY: number,
    ) => {
      const sz = 68;
      const slot = alloc(sz, sz);
      if (!slot) return;
      const cx = slot.x + sz * 0.5;
      const cy = slot.y + sz * 0.5;

      ctx.save();
      ctx.translate(slot.x, slot.y);
      ctx.scale(sz / 32, sz / 32);
      const grad = ctx.createLinearGradient(3, 3, 29, 29);
      grad.addColorStop(0, fromHex);
      grad.addColorStop(1, toHex);
      ctx.fillStyle = grad;
      ctx.fill(sealPath);
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = darkMode ? '#0d1321' : '#ffffff';
      ctx.stroke(sealPath);
      ctx.restore();

      ctx.save();
      ctx.font = '700 26px "Barlow Semi Condensed", "DINish", sans-serif';
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(mins), cx, cy + 1);
      ctx.restore();
      pushQuad(worldX, worldY, slot.x, slot.y, sz, sz, true);
    };

    // 4. Crisp M3 pin pill for Origin / Destination
    const drawEndpointPin = (label: string, bg: string, worldX: number, worldY: number) => {
      const pw = 68;
      const ph = 56;
      const slot = alloc(pw, ph);
      if (!slot) return;
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(slot.x + 4, slot.y + 4, pw - 8, ph - 8, 24);
      ctx.fillStyle = bg;
      ctx.fill();
      ctx.lineWidth = 4.5;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
      ctx.font = '700 28px "Noto Sans SC", system-ui, sans-serif';
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, slot.x + pw * 0.5, slot.y + ph * 0.5 + 1);
      ctx.restore();
      pushQuad(worldX, worldY, slot.x, slot.y, pw, ph, false);
    };

    // Map each route station to the color of the route leg passing through it
    const stColorMap = new Map<number, string>();
    for (const seg of route.segments) {
      const col = this.lineColorMap.get(seg.lineCode);
      const hex = darkMode ? (col?.darkHex ?? '#60a5fa') : (col?.hex ?? '#1d4ed8');
      if (!stColorMap.has(seg.fromStationId)) stColorMap.set(seg.fromStationId, hex);
      stColorMap.set(seg.toStationId, hex);
    }

    // Draw authentic .ai station circles/transfer rings on active route
    for (const sid of route.stationIds) {
      const st = this.net.stations[sid];
      if (!st) continue;
      drawAiStationSymbol(st, stColorMap.get(sid) ?? '#1d4ed8');
    }

    // Draw authentic .ai quatrefoils & scalloped transfer seals on active route
    for (const seg of route.segments) {
      if (seg.kind === 'ride' && seg.edgeId !== undefined) {
        const g = this.edgeGeoms[seg.edgeId];
        if (!g) continue;
        const mins = g.edge.displayMin || Math.max(1, Math.round(seg.durationSec / 60));
        const col = this.lineColorMap.get(seg.lineCode);
        drawAiQuatrefoil(
          mins,
          darkMode ? (col?.darkHex ?? '#60a5fa') : (col?.hex ?? '#1d4ed8'),
          g.midX,
          g.midY,
        );
      } else if (seg.kind === 'transfer') {
        const stA = this.net.stations[seg.fromStationId];
        const stB = this.net.stations[seg.toStationId];
        if (!stA || !stB) continue;
        const mx = (stA.x + stB.x) * 0.5 + (stA.id === stB.id ? 12 : 0);
        const my = (stA.y + stB.y) * 0.5 - (stA.id === stB.id ? 12 : 0);
        const mins = Math.max(1, Math.round(seg.durationSec / 60));
        const c1 = this.lineColorMap.get(seg.lineCode)?.hex ?? '#2563eb';
        const c2 = this.lineColorMap.get(seg.toLineCode ?? seg.lineCode)?.hex ?? '#d97706';
        drawScallopedTransferSeal(mins, c1, c2, mx, my);
      }
    }

    const orig = this.net.stations[route.originId];
    const dest = this.net.stations[route.destinationId];
    // Smart pin offset: push pin opposite to first/last segment direction so it NEVER covers adjacent quatrefoils!
    const pinOffset = (st: typeof orig, neighborId: number | undefined): [number, number] => {
      if (neighborId === undefined) return [0, -18];
      const nb = this.net.stations[neighborId];
      if (!nb) return [0, -18];
      const dx = st.x - nb.x;
      const dy = st.y - nb.y;
      const len = Math.hypot(dx, dy);
      if (len < 1) return [0, -18];
      // If route runs vertically up/down from this endpoint, offset horizontally to the left so pin never sits on the track!
      if (Math.abs(dy) > Math.abs(dx) * 1.4) {
        return [-17, 0];
      }
      return [0, -18];
    };
    const firstSeg = route.segments[0];
    const lastSeg = route.segments[route.segments.length - 1];
    const [ox, oy] = pinOffset(orig, firstSeg?.toStationId);
    const [dxOff, dyOff] = pinOffset(dest, lastSeg?.fromStationId);
    drawEndpointPin('起', '#16a34a', orig.x + ox, orig.y + oy);
    drawEndpointPin('终', '#dc2626', dest.x + dxOff, dest.y + dyOff);

    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.badgeTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.badgeCanvas);
    gl.generateMipmap(gl.TEXTURE_2D);

    this.routeBadgeCount = rows.length / 12;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.badgeVbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(rows), gl.DYNAMIC_DRAW);
  }

  /** Renders crisp floating suburban train number micro-pills (S101, S201, S501, S601...) next to active suburban trains */
  private updateSuburbanBadges(labels: SuburbanTrainLabel[], darkMode: boolean): void {
    if (labels.length === 0) {
      this.subBadgeCount = 0;
      this.lastSubBadgeKey = '';
      return;
    }

    const S = 512;
    const scalePx = 5.0;
    const key = `${darkMode ? 1 : 0}|${labels.map((l) => l.trainNo).join(',')}`;
    const needRepaintTex = key !== this.lastSubBadgeKey;

    const rows: number[] = [];
    let cxPack = 4;
    let cyPack = 4;
    let rowH = 0;

    if (needRepaintTex) {
      this.lastSubBadgeKey = key;
      this.subBadgeCtx.clearRect(0, 0, S, S);
    }

    const ctx = this.subBadgeCtx;
    for (const item of labels) {
      const pw = 88;
      const ph = 36;
      if (cxPack + pw + 4 >= S) {
        cxPack = 4;
        cyPack += rowH + 4;
        rowH = 0;
      }
      if (cyPack + ph + 4 >= S) break;

      if (needRepaintTex) {
        const bg = darkMode ? item.darkColorHex : item.colorHex;
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(cxPack + 2, cyPack + 2, pw - 4, ph - 4, 14);
        ctx.fillStyle = bg;
        ctx.fill();
        ctx.lineWidth = 3;
        ctx.strokeStyle = darkMode ? '#0d1424' : '#ffffff';
        ctx.stroke();
        ctx.font = '700 22px "Barlow Semi Condensed", "DINish", system-ui, sans-serif';
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(item.trainNo, cxPack + pw * 0.5, cyPack + ph * 0.5 + 1);
        ctx.restore();
      }

      rows.push(
        item.x,
        item.y - 11.5,
        pw / scalePx,
        ph / scalePx,
        cxPack / S,
        cyPack / S,
        (cxPack + pw) / S,
        (cyPack + ph) / S,
        1,
        0.1,
        1,
        1,
      );
      cxPack += pw + 4;
      if (ph > rowH) rowH = ph;
    }

    const gl = this.gl;
    if (needRepaintTex) {
      gl.bindTexture(gl.TEXTURE_2D, this.subBadgeTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.subBadgeCanvas);
      gl.generateMipmap(gl.TEXTURE_2D);
    }

    this.subBadgeCount = rows.length / 12;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.subBadgeVbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(rows), gl.DYNAMIC_DRAW);
  }

  resize(cssWidth: number, cssHeight: number): void {
    const dpr = Math.min(2.5, window.devicePixelRatio || 1);
    const canvas = this.gl.canvas as HTMLCanvasElement;
    const pw = Math.max(1, Math.round(cssWidth * dpr));
    const ph = Math.max(1, Math.round(cssHeight * dpr));
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    this.gl.viewport(0, 0, pw, ph);
  }

  private drawBmgMesh(
    layer: GpuMeshLayer,
    vw: number,
    vh: number,
    cam: CameraSpring,
    opacity: number,
    isTimesLayer: boolean,
  ): void {
    if (!layer.vao || layer.indexCount === 0 || opacity < 0.008) return;
    const gl = this.gl;
    gl.useProgram(this.meshProg);
    gl.uniform2f(gl.getUniformLocation(this.meshProg, 'u_worldSize'), this.net.bounds.width, this.net.bounds.height);
    gl.uniform2f(gl.getUniformLocation(this.meshProg, 'u_viewport'), vw, vh);
    gl.uniform2f(gl.getUniformLocation(this.meshProg, 'u_camPos'), cam.x, cam.y);
    gl.uniform1f(gl.getUniformLocation(this.meshProg, 'u_camZoom'), cam.zoom);
    gl.uniform1f(gl.getUniformLocation(this.meshProg, 'u_dark'), this.darkMix);
    gl.uniform1f(gl.getUniformLocation(this.meshProg, 'u_isTimesLayer'), isTimesLayer ? 1.0 : 0.0);
    gl.uniform1f(gl.getUniformLocation(this.meshProg, 'u_opacity'), opacity);
    gl.bindVertexArray(layer.vao);
    gl.drawElements(gl.TRIANGLES, layer.indexCount, gl.UNSIGNED_INT, 0);
  }

  render(cam: CameraSpring, params: RenderFrameParams): void {
    const gl = this.gl;
    const dt = Math.min(0.05, Math.max(0.001, params.dt));

    this.darkMix += ((params.darkMode ? 1 : 0) - this.darkMix) * Math.min(1, dt * 11);
    this.gridMix += ((params.showGrid ? 1 : 0) - this.gridMix) * Math.min(1, dt * 12);
    const intvTarget = params.showIntervalTimes && !params.activeRoute ? 1 : 0;
    this.intervalMix += (intvTarget - this.intervalMix) * Math.min(1, dt * 13);
    this.trainsMix += ((params.showLiveTrains ? 1 : 0) - this.trainsMix) * Math.min(1, dt * 13);
    this.routeDimMix += ((params.activeRoute ? 1 : 0) - this.routeDimMix) * Math.min(1, dt * 12);

    if (params.selectedStationId !== this.lastSelectedStation) {
      this.lastSelectedStation = params.selectedStationId;
      if (params.selectedStationId !== null) {
        this.stationSpringVel[params.selectedStationId] = 12.5;
        this.pulseStartTime = params.timeSec;
      }
    }

    const routeKey = params.activeRoute?.id ?? '';
    if (routeKey !== this.lastTrackStateKey) {
      this.lastTrackStateKey = routeKey;
      const activeEdges = params.activeRoute?.edgeIds ?? null;
      for (let i = 0; i < this.trackSegCount; i++) {
        this.trackStateData[i] = activeEdges && activeEdges.has(this.segEdgeIndex[i]) ? 1 : 0;
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, this.trackStateVbo);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.trackStateData);
    }

    const stCount = this.net.stations.length;
    const pulseAge = params.timeSec - this.pulseStartTime;
    const pulsePhase = pulseAge >= 0 ? (pulseAge * 0.72) % 1.0 : -1;
    let hasVisibleStationOverlay = false;

    for (let i = 0; i < stCount; i++) {
      const isSelected = params.selectedStationId === i;
      const isEnd = params.originStationId === i || params.destinationStationId === i;

      const targetScale = isSelected ? 1.38 : isEnd ? 1.24 : 1.0;
      const curS = this.stationSpringScale[i];
      const curV = this.stationSpringVel[i];
      const acc = (targetScale - curS) * 440 - curV * 26;
      const nextV = curV + acc * dt;
      const nextS = curS + nextV * dt;
      this.stationSpringScale[i] = nextS;
      this.stationSpringVel[i] = nextV;

      // Only draw M3 spring pop / ripple on the selected station (never paint fake circles over authentic .ai route stations!)
      const showOverlay = isSelected;
      if (showOverlay) hasVisibleStationOverlay = true;

      const b = i * 3;
      this.stationDynData[b] = nextS;
      this.stationDynData[b + 1] = showOverlay ? 1.0 : 0.0;
      this.stationDynData[b + 2] = isSelected ? pulsePhase : -1;
    }
    if (hasVisibleStationOverlay) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.stationDynVbo);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.stationDynData);
    }

    this.updateRouteBadges(params.activeRoute, params.darkMode);
    if (this.trainsMix > 0.01) {
      this.updateSuburbanBadges(params.suburbanLabels, params.darkMode);
    } else {
      this.subBadgeCount = 0;
    }

    const vw = cam.viewportW;
    const vh = cam.viewportH;

    // DC 1: World-Space Moving & Scaling Exact OCG 95 田字格 Grid
    gl.useProgram(this.gridProg);
    gl.uniform2f(gl.getUniformLocation(this.gridProg, 'u_viewport'), vw, vh);
    gl.uniform2f(gl.getUniformLocation(this.gridProg, 'u_camPos'), cam.x, cam.y);
    gl.uniform1f(gl.getUniformLocation(this.gridProg, 'u_camZoom'), cam.zoom);
    gl.uniform1f(gl.getUniformLocation(this.gridProg, 'u_dark'), this.darkMix);
    gl.uniform1f(gl.getUniformLocation(this.gridProg, 'u_showGrid'), this.gridMix);
    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // DC 2: Pre-Triangulated Vector Base Map (softly dimmed to 0.30 when route active so ALL original .ai
    // station names remain cleanly intact without stencil-cutting crossing tracks or English labels!)
    const baseOpacity = 1.0 - this.routeDimMix * 0.70;
    this.drawBmgMesh(this.baseMesh, vw, vh, cam, baseOpacity, false);

    // DC 3: Independent Pre-Triangulated 快捷时间 + 快车标注 Layer (OCG 101 + 105)
    if (this.intervalMix > 0.008) {
      this.drawBmgMesh(this.timesMesh, vw, vh, cam, this.intervalMix * baseOpacity, true);
    }

    // DC 4: Clean 2-Pass Authentic BJMINI.ai Active Route Ribbon (exact OCG 98 track geometry & width!)
    if (params.activeRoute && params.activeRoute.edgeIds.size > 0) {
      gl.useProgram(this.trackProg);
      gl.uniform2f(gl.getUniformLocation(this.trackProg, 'u_viewport'), vw, vh);
      gl.uniform2f(gl.getUniformLocation(this.trackProg, 'u_camPos'), cam.x, cam.y);
      gl.uniform1f(gl.getUniformLocation(this.trackProg, 'u_camZoom'), cam.zoom);
      gl.uniform1f(gl.getUniformLocation(this.trackProg, 'u_dark'), this.darkMix);
      gl.uniform1f(gl.getUniformLocation(this.trackProg, 'u_time'), params.timeSec);
      gl.uniform1f(gl.getUniformLocation(this.trackProg, 'u_maskExpand'), 0.0);
      const uPass = gl.getUniformLocation(this.trackProg, 'u_pass');
      gl.bindVertexArray(this.trackVao);

      gl.uniform1f(uPass, 0.0);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.trackSegCount);
      gl.uniform1f(uPass, 1.0);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.trackSegCount);
    }

    // DC 5: M3 Station Click Pop & Ripple Pulse
    if (hasVisibleStationOverlay) {
      gl.useProgram(this.stationProg);
      gl.uniform2f(gl.getUniformLocation(this.stationProg, 'u_viewport'), vw, vh);
      gl.uniform2f(gl.getUniformLocation(this.stationProg, 'u_camPos'), cam.x, cam.y);
      gl.uniform1f(gl.getUniformLocation(this.stationProg, 'u_camZoom'), cam.zoom);
      gl.uniform1f(gl.getUniformLocation(this.stationProg, 'u_dark'), this.darkMix);
      gl.bindVertexArray(this.stationVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, stCount);
    }

    // DC 6: 0-GC Instanced SDF Live Trains
    if (this.trainsMix > 0.01 && params.trainCount > 0) {
      const src = params.trainBuffer;
      const dst = this.trainGpuScratch;
      const tc = params.trainCount;
      for (let i = 0; i < tc; i++) {
        const b = i * TRAIN_STRIDE;
        dst[b] = src[b];
        dst[b + 1] = src[b + 1];
        dst[b + 2] = src[b + 2];
        dst[b + 3] = src[b + 7];
        dst[b + 4] = src[b + 3];
        dst[b + 5] = src[b + 4];
        dst[b + 6] = src[b + 5];
        dst[b + 7] = src[b + 6];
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

    // DC 7: Minimal Endpoint Pins + Live Suburban Train Number Micro-Pills (S101, S201, S501...)
    if (this.routeBadgeCount > 0 || this.subBadgeCount > 0) {
      gl.useProgram(this.atlasProg);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform1i(gl.getUniformLocation(this.atlasProg, 'u_atlas'), 0);
      gl.uniform2f(gl.getUniformLocation(this.atlasProg, 'u_viewport'), vw, vh);
      gl.uniform2f(gl.getUniformLocation(this.atlasProg, 'u_camPos'), cam.x, cam.y);
      gl.uniform1f(gl.getUniformLocation(this.atlasProg, 'u_camZoom'), cam.zoom);
      gl.uniform1f(gl.getUniformLocation(this.atlasProg, 'u_fontScale'), params.fontScale);

      if (this.routeBadgeCount > 0) {
        gl.bindTexture(gl.TEXTURE_2D, this.badgeTex);
        gl.uniform1f(gl.getUniformLocation(this.atlasProg, 'u_layerAlpha'), 1.0);
        gl.bindVertexArray(this.badgeVao);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.routeBadgeCount);
      }

      if (this.subBadgeCount > 0 && this.trainsMix > 0.01) {
        gl.bindTexture(gl.TEXTURE_2D, this.subBadgeTex);
        gl.uniform1f(gl.getUniformLocation(this.atlasProg, 'u_layerAlpha'), this.trainsMix);
        gl.bindVertexArray(this.subBadgeVao);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.subBadgeCount);
      }
    }

    gl.bindVertexArray(null);
  }

  destroy(): void {
    this.disposed = true;
    const gl = this.gl;
    for (const m of [this.baseMesh, this.timesMesh]) {
      if (m.vao) gl.deleteVertexArray(m.vao);
      if (m.vbo) gl.deleteBuffer(m.vbo);
      if (m.ebo) gl.deleteBuffer(m.ebo);
    }
    gl.deleteTexture(this.badgeTex);
    gl.deleteTexture(this.subBadgeTex);
    gl.deleteProgram(this.gridProg);
    gl.deleteProgram(this.meshProg);
    gl.deleteProgram(this.trackProg);
    gl.deleteProgram(this.stationProg);
    gl.deleteProgram(this.trainProg);
    gl.deleteProgram(this.atlasProg);
  }
}
