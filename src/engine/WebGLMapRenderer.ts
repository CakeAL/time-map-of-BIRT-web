import { fetchCachedAsset } from '../core/cachedAsset';
import type {
  EdgeRuntimeGeom,
  NetworkData,
  RoutePlan,
  StationInfo,
  TransferRule,
} from '../core/types';
import {
  MAX_RENDER_TRAINS,
  TRAIN_STRIDE,
  type SuburbanTrainLabel,
} from '../core/trainSimulator';
import type { CameraSpring } from './CameraSpring';
import {
  ATLAS_FRAG,
  ATLAS_VERT,
  GRID_FRAG,
  GRID_VERT,
  MESH_FRAG,
  MESH_VERT,
  PULSE_FRAG,
  PULSE_VERT,
  STENCIL_CIRCLE_FRAG,
  STENCIL_CIRCLE_VERT,
  STENCIL_RECT_FRAG,
  STENCIL_RECT_VERT,
  STENCIL_TRACK_FRAG,
  STENCIL_TRACK_VERT,
  TRAIN_FRAG,
  TRAIN_VERT,
} from './shaders';

function hexToRgb01(hex: string): [number, number, number] {
  const n = parseInt(hex.replace('#', ''), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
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
  selectedStationId: number | null;
  activeRoute: RoutePlan | null;
  trainBuffer: Float32Array;
  trainCount: number;
  suburbanLabels: SuburbanTrainLabel[];
}

function stationClipSpec(st: StationInfo): { radius: number; shape: number } {
  if (st.symbolType === 'suburban_station') {
    return { radius: 5.45, shape: 1.0 }; // Tight 6-lobe flower matching BJMINI.ai suburban stations
  }
  if (st.symbolType === 'metro_near_railway') {
    return { radius: st.lines.length >= 2 ? 9.15 : 5.45, shape: 1.0 };
  }
  if (st.symbolType === 'metro_long_transfer') {
    return { radius: 8.65, shape: 0.0 }; // Exact black outer ring of long-transfer circle
  }
  if (st.symbolType === 'metro_transfer') {
    return { radius: 8.42, shape: 0.0 }; // Exact black outer ring of twin-arrow transfer circle
  }
  return { radius: 4.65, shape: 0.0 }; // Exact colored outer ring of normal station circle (zero track bleed!)
}

/**
 * Pure 100% WebGL2 High-Performance Renderer (0 SVG DOM, 0 Redrawn Fake Tracks/Badges, 0-GC Hot Loop):
 *   - Cached uniform locations (0 gl.getUniformLocation calls per frame!)
 *   - Direct 2-bit GPU Stencil spotlight on original Rust-tessellated BJMINI.ai meshes:
 *       Bit 0x01 -> original tracks, virtual walk links & station symbols from baseMesh
 *       Bit 0x02 -> original quatrefoils, 6-lobe suburban shields & transfer seals from timesMesh
 *   - In-place local-scale vector pop of the actual clicked station geometry from baseMesh
 *   - Returns `isAnimating` so App.svelte enters 0%-GPU idle sleep when stationary
 */
export class WebGLMapRenderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly net: NetworkData;
  private readonly edgeGeoms: EdgeRuntimeGeom[];
  private readonly lineColorMap = new Map<
    string,
    { light: [number, number, number]; dark: [number, number, number] }
  >();
  private readonly transferLookup = new Map<string, TransferRule>();

  private readonly gridProg: WebGLProgram;
  private readonly meshProg: WebGLProgram;
  private readonly stencilTrackProg: WebGLProgram;
  private readonly stencilCircleProg: WebGLProgram;
  private readonly stencilRectProg: WebGLProgram;
  private readonly pulseProg: WebGLProgram;
  private readonly trainProg: WebGLProgram;
  private readonly atlasProg: WebGLProgram;

  // Pre-cached uniform locations (eliminates ~30 driver lookups per frame!)
  private readonly uGrid: {
    viewport: WebGLUniformLocation | null;
    camPos: WebGLUniformLocation | null;
    camZoom: WebGLUniformLocation | null;
    dark: WebGLUniformLocation | null;
    showGrid: WebGLUniformLocation | null;
  };
  private readonly uMesh: {
    worldSize: WebGLUniformLocation | null;
    meshOffset: WebGLUniformLocation | null;
    viewport: WebGLUniformLocation | null;
    camPos: WebGLUniformLocation | null;
    camZoom: WebGLUniformLocation | null;
    dark: WebGLUniformLocation | null;
    isTimesLayer: WebGLUniformLocation | null;
    localCenter: WebGLUniformLocation | null;
    localScale: WebGLUniformLocation | null;
    opacity: WebGLUniformLocation | null;
    clipRadius: WebGLUniformLocation | null;
    clipShape: WebGLUniformLocation | null;
    textOnly: WebGLUniformLocation | null;
  };
  private readonly uStencilTrack: {
    viewport: WebGLUniformLocation | null;
    camPos: WebGLUniformLocation | null;
    camZoom: WebGLUniformLocation | null;
  };
  private readonly uStencilCircle: {
    viewport: WebGLUniformLocation | null;
    camPos: WebGLUniformLocation | null;
    camZoom: WebGLUniformLocation | null;
  };
  private readonly uStencilRect: {
    viewport: WebGLUniformLocation | null;
    camPos: WebGLUniformLocation | null;
    camZoom: WebGLUniformLocation | null;
  };
  private readonly uPulse: {
    viewport: WebGLUniformLocation | null;
    camPos: WebGLUniformLocation | null;
    camZoom: WebGLUniformLocation | null;
    center: WebGLUniformLocation | null;
    radius: WebGLUniformLocation | null;
    pulseAge: WebGLUniformLocation | null;
    dark: WebGLUniformLocation | null;
    color: WebGLUniformLocation | null;
  };
  private readonly uTrain: {
    viewport: WebGLUniformLocation | null;
    camPos: WebGLUniformLocation | null;
    camZoom: WebGLUniformLocation | null;
    alpha: WebGLUniformLocation | null;
    time: WebGLUniformLocation | null;
    dark: WebGLUniformLocation | null;
  };
  private readonly uAtlas: {
    atlas: WebGLUniformLocation | null;
    viewport: WebGLUniformLocation | null;
    camPos: WebGLUniformLocation | null;
    camZoom: WebGLUniformLocation | null;
    layerAlpha: WebGLUniformLocation | null;
  };

  private readonly emptyVao: WebGLVertexArrayObject;
  private readonly quadVao: WebGLVertexArrayObject;
  private baseMesh: GpuMeshLayer = { vao: null, vbo: null, ebo: null, indexCount: 0 };
  private timesMesh: GpuMeshLayer = { vao: null, vbo: null, ebo: null, indexCount: 0 };

  // Route track + virtual-link stencil geometry
  private readonly trackVao: WebGLVertexArrayObject;
  private readonly trackStateVbo: WebGLBuffer;
  private readonly trackSegCount: number;
  private readonly segEdgeIndex: Int32Array;
  private readonly segVirtualPair: Array<readonly [number, number] | null>;
  private readonly trackStateData: Float32Array;

  // Dynamic tight circle/6-lobe stencil masks for active route stations (Bit 0x01) & time shields (Bit 0x02)
  private readonly baseMaskVao: WebGLVertexArrayObject;
  private readonly baseMaskVbo: WebGLBuffer;
  private baseMaskCount = 0;

  private readonly timesMaskVao: WebGLVertexArrayObject;
  private readonly timesMaskVbo: WebGLBuffer;
  private timesMaskCount = 0;

  // Dynamic tight label rectangle masks for active route station names (Bit 0x04, text glyphs ONLY!)
  private readonly labelMaskVao: WebGLVertexArrayObject;
  private readonly labelMaskVbo: WebGLBuffer;
  private labelMaskCount = 0;

  private readonly trainVao: WebGLVertexArrayObject;
  private readonly trainDynVbo: WebGLBuffer;
  private readonly trainGpuScratch = new Float32Array(MAX_RENDER_TRAINS * TRAIN_STRIDE);

  // Compact 512x512 atlas ONLY for live suburban train numbers (S101, S288, S501, S601...)
  private readonly subBadgeCanvas: HTMLCanvasElement;
  private readonly subBadgeCtx: CanvasRenderingContext2D;
  private readonly subBadgeTex: WebGLTexture;
  private readonly subBadgeVao: WebGLVertexArrayObject;
  private readonly subBadgeVbo: WebGLBuffer;
  private readonly subBadgeRowScratch = new Float32Array(64 * 12);
  private subBadgeCount = 0;
  private lastSubBadgeKey = '';

  // Smooth transition mixes & single-station M3 Expressive pop spring
  private darkMix = 0;
  private gridMix = 1;
  private intervalMix = 1;
  private trainsMix = 0;
  private routeDimMix = 0;

  private lastSelectedStation: number | null = null;
  private poppedStationId: number | null = null;
  private popScale = 1.0;
  private popVel = 0.0;
  private pulseStartTime = -10;
  private lastRouteKey = '';
  private routeMinX = 0;
  private routeMinY = 0;
  private routeMaxX = 0;
  private routeMaxY = 0;
  private hasRouteBBox = false;
  private disposed = false;

  onMeshLoaded?: () => void;

  constructor(canvas: HTMLCanvasElement, net: NetworkData, edgeGeoms: EdgeRuntimeGeom[]) {
    const gl = canvas.getContext('webgl2', {
      antialias: true,
      alpha: false,
      stencil: true,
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
      });
    }
    for (const tr of net.transfers) {
      if (tr.badgeX !== undefined && tr.badgeY !== undefined) {
        const k1 = `${tr.stationId}|${tr.toStationId ?? tr.stationId}|${tr.fromLine}|${tr.toLine}`;
        this.transferLookup.set(k1, tr);
        const k2 = `${tr.stationId}|${tr.toStationId ?? tr.stationId}`;
        if (!this.transferLookup.has(k2)) this.transferLookup.set(k2, tr);
      }
    }

    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    this.gridProg = createProgram(gl, GRID_VERT, GRID_FRAG);
    this.meshProg = createProgram(gl, MESH_VERT, MESH_FRAG);
    this.stencilTrackProg = createProgram(gl, STENCIL_TRACK_VERT, STENCIL_TRACK_FRAG);
    this.stencilCircleProg = createProgram(gl, STENCIL_CIRCLE_VERT, STENCIL_CIRCLE_FRAG);
    this.stencilRectProg = createProgram(gl, STENCIL_RECT_VERT, STENCIL_RECT_FRAG);
    this.pulseProg = createProgram(gl, PULSE_VERT, PULSE_FRAG);
    this.trainProg = createProgram(gl, TRAIN_VERT, TRAIN_FRAG);
    this.atlasProg = createProgram(gl, ATLAS_VERT, ATLAS_FRAG);

    this.uGrid = {
      viewport: gl.getUniformLocation(this.gridProg, 'u_viewport'),
      camPos: gl.getUniformLocation(this.gridProg, 'u_camPos'),
      camZoom: gl.getUniformLocation(this.gridProg, 'u_camZoom'),
      dark: gl.getUniformLocation(this.gridProg, 'u_dark'),
      showGrid: gl.getUniformLocation(this.gridProg, 'u_showGrid'),
    };
    this.uMesh = {
      worldSize: gl.getUniformLocation(this.meshProg, 'u_worldSize'),
      meshOffset: gl.getUniformLocation(this.meshProg, 'u_meshOffset'),
      viewport: gl.getUniformLocation(this.meshProg, 'u_viewport'),
      camPos: gl.getUniformLocation(this.meshProg, 'u_camPos'),
      camZoom: gl.getUniformLocation(this.meshProg, 'u_camZoom'),
      dark: gl.getUniformLocation(this.meshProg, 'u_dark'),
      isTimesLayer: gl.getUniformLocation(this.meshProg, 'u_isTimesLayer'),
      localCenter: gl.getUniformLocation(this.meshProg, 'u_localCenter'),
      localScale: gl.getUniformLocation(this.meshProg, 'u_localScale'),
      opacity: gl.getUniformLocation(this.meshProg, 'u_opacity'),
      clipRadius: gl.getUniformLocation(this.meshProg, 'u_clipRadius'),
      clipShape: gl.getUniformLocation(this.meshProg, 'u_clipShape'),
      textOnly: gl.getUniformLocation(this.meshProg, 'u_textOnly'),
    };
    this.uStencilTrack = {
      viewport: gl.getUniformLocation(this.stencilTrackProg, 'u_viewport'),
      camPos: gl.getUniformLocation(this.stencilTrackProg, 'u_camPos'),
      camZoom: gl.getUniformLocation(this.stencilTrackProg, 'u_camZoom'),
    };
    this.uStencilCircle = {
      viewport: gl.getUniformLocation(this.stencilCircleProg, 'u_viewport'),
      camPos: gl.getUniformLocation(this.stencilCircleProg, 'u_camPos'),
      camZoom: gl.getUniformLocation(this.stencilCircleProg, 'u_camZoom'),
    };
    this.uStencilRect = {
      viewport: gl.getUniformLocation(this.stencilRectProg, 'u_viewport'),
      camPos: gl.getUniformLocation(this.stencilRectProg, 'u_camPos'),
      camZoom: gl.getUniformLocation(this.stencilRectProg, 'u_camZoom'),
    };
    this.uPulse = {
      viewport: gl.getUniformLocation(this.pulseProg, 'u_viewport'),
      camPos: gl.getUniformLocation(this.pulseProg, 'u_camPos'),
      camZoom: gl.getUniformLocation(this.pulseProg, 'u_camZoom'),
      center: gl.getUniformLocation(this.pulseProg, 'u_center'),
      radius: gl.getUniformLocation(this.pulseProg, 'u_radius'),
      pulseAge: gl.getUniformLocation(this.pulseProg, 'u_pulseAge'),
      dark: gl.getUniformLocation(this.pulseProg, 'u_dark'),
      color: gl.getUniformLocation(this.pulseProg, 'u_color'),
    };
    this.uTrain = {
      viewport: gl.getUniformLocation(this.trainProg, 'u_viewport'),
      camPos: gl.getUniformLocation(this.trainProg, 'u_camPos'),
      camZoom: gl.getUniformLocation(this.trainProg, 'u_camZoom'),
      alpha: gl.getUniformLocation(this.trainProg, 'u_alpha'),
      time: gl.getUniformLocation(this.trainProg, 'u_time'),
      dark: gl.getUniformLocation(this.trainProg, 'u_dark'),
    };
    this.uAtlas = {
      atlas: gl.getUniformLocation(this.atlasProg, 'u_atlas'),
      viewport: gl.getUniformLocation(this.atlasProg, 'u_viewport'),
      camPos: gl.getUniformLocation(this.atlasProg, 'u_camPos'),
      camZoom: gl.getUniformLocation(this.atlasProg, 'u_camZoom'),
      layerAlpha: gl.getUniformLocation(this.atlasProg, 'u_layerAlpha'),
    };

    this.emptyVao = gl.createVertexArray()!;

    const centeredQuadVbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, centeredQuadVbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    this.quadVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.quadVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, centeredQuadVbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    const unitQuadVbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, unitQuadVbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);

    // Async load pre-triangulated Rust BMG1 meshes directly into GPU memory
    void this.loadBmgMesh('./data/map_base.bin.gz', 'base');
    void this.loadBmgMesh('./data/map_times.bin.gz', 'times');

    // === Tight Route Corridor Stencil Buffer (exact OCG 98 track centerlines + virtual links) ===
    const segRows: number[] = [];
    const segEdgeIdxList: number[] = [];
    const segVirtList: Array<readonly [number, number] | null> = [];
    for (const edge of net.edges) {
      const pts = edge.waypoints;
      // Tight corridor covering exact original .ai track + white rim without touching adjacent parallel lines
      const halfW = edge.style === 'suburban_double' ? 3.8 : 2.6;
      for (let i = 0; i + 3 < pts.length; i += 2) {
        segRows.push(pts[i], pts[i + 1], pts[i + 2], pts[i + 3], halfW);
        segEdgeIdxList.push(edge.id);
        segVirtList.push(null);
      }
    }
    for (const vl of net.virtualLinks) {
      if (vl.points.length >= 4) {
        segRows.push(vl.points[0], vl.points[1], vl.points[2], vl.points[3], 2.6);
        segEdgeIdxList.push(-1);
        segVirtList.push([vl.fromStationId, vl.toStationId]);
      }
    }

    this.trackSegCount = segEdgeIdxList.length;
    this.segEdgeIndex = Int32Array.from(segEdgeIdxList);
    this.segVirtualPair = segVirtList;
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
    const trackStride = 5 * 4;
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, trackStride, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, trackStride, 8);
    gl.vertexAttribDivisor(2, 1);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, trackStride, 16);
    gl.vertexAttribDivisor(3, 1);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.trackStateVbo);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 1, gl.FLOAT, false, 4, 0);
    gl.vertexAttribDivisor(4, 1);

    // === Dynamic Stencil Circle Buffers (Route Stations Bit 0x01 & Route Time Shields Bit 0x02) ===
    const createMaskVao = (): { vao: WebGLVertexArrayObject; vbo: WebGLBuffer } => {
      const vbo = gl.createBuffer()!;
      const vao = gl.createVertexArray()!;
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, centeredQuadVbo);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 16, 0);
      gl.vertexAttribDivisor(1, 1);
      return { vao, vbo };
    };
    const baseMask = createMaskVao();
    this.baseMaskVao = baseMask.vao;
    this.baseMaskVbo = baseMask.vbo;

    const timesMask = createMaskVao();
    this.timesMaskVao = timesMask.vao;
    this.timesMaskVbo = timesMask.vbo;

    const labelMask = createMaskVao();
    this.labelMaskVao = labelMask.vao;
    this.labelMaskVbo = labelMask.vbo;

    // === 0-GC Instanced Live Trains ===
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

    // === Live Suburban Train Number Micro-Pills (S101, S288, S501, S601...) ===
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
    gl.bindBuffer(gl.ARRAY_BUFFER, this.subBadgeVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.subBadgeRowScratch.byteLength, gl.DYNAMIC_DRAW);

    this.subBadgeVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.subBadgeVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, unitQuadVbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.subBadgeVbo);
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

    gl.bindVertexArray(null);
  }

  private async loadBmgMesh(url: string, target: 'base' | 'times'): Promise<void> {
    try {
      const buf = await fetchCachedAsset(url, {
        onBackgroundUpdate: (freshBuf) => {
          if (!this.disposed) this.uploadBmgMeshBuffer(url, freshBuf, target);
        },
      });
      if (this.disposed) return;
      this.uploadBmgMeshBuffer(url, buf, target);
    } catch (e) {
      console.error('Failed to load BMG mesh:', url, e);
    }
  }

  private uploadBmgMeshBuffer(url: string, buf: ArrayBuffer, target: 'base' | 'times'): void {
    try {
      const view = new DataView(buf);
      const magic = String.fromCharCode(
        view.getUint8(0),
        view.getUint8(1),
        view.getUint8(2),
        view.getUint8(3),
      );

      let vertSlice: Uint8Array;
      let idxSlice: Uint32Array;
      const vertCount = view.getUint32(4, true);
      const idxCount = view.getUint32(8, true);

      if (magic === 'BMG2') {
        const palCount = view.getUint32(12, true);
        const palette = new Uint32Array(buf, 16, palCount);
        const bytes = new Uint8Array(buf);
        let pos = 16 + palCount * 4;

        const readVarint = (): number => {
          let res = 0;
          let shift = 0;
          while (true) {
            const b = bytes[pos++];
            res |= (b & 0x7f) << shift;
            if ((b & 0x80) === 0) return res >>> 0;
            shift += 7;
          }
        };

        const vertBuf = new ArrayBuffer(vertCount * 8);
        vertSlice = new Uint8Array(vertBuf);
        const vU16 = new Uint16Array(vertBuf);
        const vU32 = new Uint32Array(vertBuf);

        // 1. Decode palette RLE color runs into each vertex's upper u32 (r, g, b, flags)
        const runCount = readVarint();
        let vi = 0;
        for (let r = 0; r < runCount; r++) {
          const rgba = palette[readVarint()];
          const len = readVarint();
          const end = vi + len;
          while (vi < end) {
            vU32[(vi << 1) | 1] = rgba;
            vi++;
          }
        }

        // 2. Decode zigzag-varint delta X & Y streams
        let px = 0;
        for (let i = 0; i < vertCount; i++) {
          const u = readVarint();
          px += (u >>> 1) ^ -(u & 1);
          vU16[i << 2] = px;
        }
        let py = 0;
        for (let i = 0; i < vertCount; i++) {
          const u = readVarint();
          py += (u >>> 1) ^ -(u & 1);
          vU16[(i << 2) | 1] = py;
        }

        // 3. Decode High-Water-Mark (HWM) triangle indices
        idxSlice = new Uint32Array(idxCount);
        let nextVert = 0;
        for (let i = 0; i < idxCount; i++) {
          const code = readVarint();
          if (code === 0) {
            idxSlice[i] = nextVert++;
          } else {
            idxSlice[i] = nextVert - code;
          }
        }
      } else if (magic === 'BMG1') {
        const vertBytes = vertCount * 8;
        vertSlice = new Uint8Array(buf, 16, vertBytes);
        idxSlice = new Uint32Array(buf, 16 + vertBytes, idxCount);
      } else {
        throw new Error(`Invalid BMG magic in ${url}: ${magic}`);
      }

      const gl = this.gl;
      const vao = gl.createVertexArray()!;
      const vbo = gl.createBuffer()!;
      const ebo = gl.createBuffer()!;

      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, vertSlice, gl.STATIC_DRAW);

      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.UNSIGNED_SHORT, true, 8, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, 8, 4);

      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ebo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idxSlice, gl.STATIC_DRAW);
      gl.bindVertexArray(null);

      const prev = target === 'base' ? this.baseMesh : this.timesMesh;
      if (prev) {
        gl.deleteVertexArray(prev.vao);
        gl.deleteBuffer(prev.vbo);
        gl.deleteBuffer(prev.ebo);
      }

      const layer: GpuMeshLayer = { vao, vbo, ebo, indexCount: idxCount };
      if (target === 'base') this.baseMesh = layer;
      else this.timesMesh = layer;
      this.onMeshLoaded?.();
    } catch (e) {
      console.error('Failed to decode BMG mesh:', url, e);
    }
  }

  /**
   * Builds surgical GPU stencil masks for the active route ONLY when the route changes:
   *  - Track corridor + virtual transfer walk segments (Bit 0x01)
   *  - Active route station symbols (Bit 0x01, exact circle or 6-lobe flower!)
   *  - Active route interval time shields & long/virtual transfer seals (Bit 0x02, timesMesh ONLY!)
   */
  private syncRouteStencils(route: RoutePlan | null): void {
    const routeKey = route ? `${route.id}|${route.totalDurationSec}` : '';
    if (routeKey === this.lastRouteKey) return;
    this.lastRouteKey = routeKey;

    const gl = this.gl;
    if (!route) {
      this.baseMaskCount = 0;
      this.timesMaskCount = 0;
      this.labelMaskCount = 0;
      this.hasRouteBBox = false;
      this.trackStateData.fill(0);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.trackStateVbo);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.trackStateData);
      return;
    }

    let rMinX = Infinity;
    let rMinY = Infinity;
    let rMaxX = -Infinity;
    let rMaxY = -Infinity;
    const expandBBox = (x: number, y: number, pad: number) => {
      if (x - pad < rMinX) rMinX = x - pad;
      if (x + pad > rMaxX) rMaxX = x + pad;
      if (y - pad < rMinY) rMinY = y - pad;
      if (y + pad > rMaxY) rMaxY = y + pad;
    };

    // Collect active virtual-transfer station pairs in this route
    const activeVirtPairs = new Set<string>();
    for (const seg of route.segments) {
      if (seg.kind === 'transfer' && seg.fromStationId !== seg.toStationId) {
        activeVirtPairs.add(`${seg.fromStationId}|${seg.toStationId}`);
        activeVirtPairs.add(`${seg.toStationId}|${seg.fromStationId}`);
      }
    }

    const activeEdges = route.edgeIds;
    for (let i = 0; i < this.trackSegCount; i++) {
      const eid = this.segEdgeIndex[i];
      if (eid >= 0) {
        this.trackStateData[i] = activeEdges.has(eid) ? 1 : 0;
      } else {
        const pair = this.segVirtualPair[i];
        this.trackStateData[i] =
          pair && activeVirtPairs.has(`${pair[0]}|${pair[1]}`) ? 1 : 0;
      }
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.trackStateVbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.trackStateData);

    // Base mask circles: exact original station icons along the route (zero overhang onto adjacent tracks!)
    const baseDiscs: number[] = [];
    // Label mask rects: tight Chinese + English name boxes (rendered text-only via Bit 0x04!)
    const labelRects: number[] = [];
    for (const sid of route.stationIds) {
      const st = this.net.stations[sid];
      if (!st) continue;
      const spec = stationClipSpec(st);
      baseDiscs.push(st.x, st.y, spec.radius, spec.shape);
      expandBBox(st.x, st.y, spec.radius + 14);

      const lb = st.label;
      if (lb) {
        const sz = lb.size || 8;
        const zhW = st.name.length * sz;
        const pad = 0.9;
        const x0 = lb.x - pad;
        const x1 = lb.x + zhW + pad;
        const y0 = lb.y - sz * 0.96 - pad;
        const y1 = lb.y + sz * 0.16 + pad;
        labelRects.push((x0 + x1) * 0.5, (y0 + y1) * 0.5, (x1 - x0) * 0.5, (y1 - y0) * 0.5);
        expandBBox(x0, y0, 4);
        expandBBox(x1, y1, 4);

        if (st.enName && lb.enX !== undefined && lb.enY !== undefined) {
          const enSz = lb.enSize || 4;
          const enW = st.enName.length * enSz * 0.51;
          const ex0 = lb.enX - pad * 0.7;
          const ex1 = lb.enX + enW + pad * 0.7;
          const ey0 = lb.enY - enSz * 0.85 - pad * 0.6;
          const ey1 = lb.enY + enSz * 0.28 + pad * 0.6;
          labelRects.push((ex0 + ex1) * 0.5, (ey0 + ey1) * 0.5, (ex1 - ex0) * 0.5, (ey1 - ey0) * 0.5);
          expandBBox(ex0, ey0, 4);
          expandBBox(ex1, ey1, 4);
        }
      }
    }
    this.baseMaskCount = baseDiscs.length / 4;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.baseMaskVbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(baseDiscs), gl.DYNAMIC_DRAW);

    this.labelMaskCount = labelRects.length / 4;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.labelMaskVbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(labelRects), gl.DYNAMIC_DRAW);

    // Times mask shapes: tight 4-lobe quatrefoils (shape=2), 6-lobe suburban shields (shape=1) & transfer seals!
    const timesDiscs: number[] = [];
    for (const eid of activeEdges) {
      const geom = this.edgeGeoms[eid];
      if (!geom) continue;
      const e = geom.edge;
      const wpts = e.waypoints;
      for (let wi = 0; wi + 1 < wpts.length; wi += 2) {
        expandBBox(wpts[wi], wpts[wi + 1], 10);
      }
      const bx = e.badgeX ?? geom.midX;
      const by = e.badgeY ?? geom.midY;
      expandBBox(bx, by, 12);
      if (e.style === 'suburban_double') {
        timesDiscs.push(bx, by, 6.75, 1);
      } else {
        // Shift +0.42y from digit baseline to exact white quatrefoil center; clears adjacent OCG 105 pills
        timesDiscs.push(bx, by + 0.42, 5.75, 2);
        if (e.extraBadges) {
          for (const [ex, ey] of e.extraBadges) {
            timesDiscs.push(ex, ey + 0.42, 5.75, 2);
            expandBBox(ex, ey, 12);
          }
        }
      }
    }

    for (const seg of route.segments) {
      if (seg.kind !== 'transfer') continue;
      if (!seg.isLongTransfer && !seg.isVirtualTransfer) continue;
      const stA = this.net.stations[seg.fromStationId];
      const stB = this.net.stations[seg.toStationId];
      if (!stA) continue;

      const rule =
        this.transferLookup.get(
          `${seg.fromStationId}|${seg.toStationId}|${seg.lineCode}|${seg.toLineCode ?? ''}`,
        ) ?? this.transferLookup.get(`${seg.fromStationId}|${seg.toStationId}`);

      if (rule && rule.badgeX !== undefined && rule.badgeY !== undefined) {
        timesDiscs.push(rule.badgeX, rule.badgeY, 8.2, 0);
      } else if (stB && seg.fromStationId !== seg.toStationId) {
        timesDiscs.push((stA.x + stB.x) * 0.5, (stA.y + stB.y) * 0.5, 8.2, 0);
      } else {
        // Fallback top-right long-transfer scalloped seal position
        timesDiscs.push(stA.x + 8.5, stA.y - 8.5, 8.2, 0);
      }
    }

    this.timesMaskCount = timesDiscs.length / 4;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.timesMaskVbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(timesDiscs), gl.DYNAMIC_DRAW);

    this.hasRouteBBox = Number.isFinite(rMinX);
    this.routeMinX = rMinX;
    this.routeMinY = rMinY;
    this.routeMaxX = rMaxX;
    this.routeMaxY = rMaxY;
  }

  /** Renders crisp floating suburban train number micro-pills (S101, S288, S501, S601...) with 0-GC row scratch */
  private updateSuburbanBadges(labels: SuburbanTrainLabel[], darkMode: boolean): void {
    const count = Math.min(labels.length, 64);
    if (count === 0) {
      this.subBadgeCount = 0;
      this.lastSubBadgeKey = '';
      return;
    }

    const S = 512;
    const scalePx = 5.0;
    let key = darkMode ? '1|' : '0|';
    for (let i = 0; i < count; i++) key += labels[i].trainNo + ',';
    const needRepaintTex = key !== this.lastSubBadgeKey;

    const rows = this.subBadgeRowScratch;
    let cxPack = 4;
    let cyPack = 4;
    let rowH = 0;
    let packed = 0;

    if (needRepaintTex) {
      this.lastSubBadgeKey = key;
      this.subBadgeCtx.clearRect(0, 0, S, S);
    }

    const ctx = this.subBadgeCtx;
    for (let i = 0; i < count; i++) {
      const item = labels[i];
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

      const b = packed * 12;
      rows[b] = item.x;
      rows[b + 1] = item.y - 11.5;
      rows[b + 2] = pw / scalePx;
      rows[b + 3] = ph / scalePx;
      rows[b + 4] = cxPack / S;
      rows[b + 5] = cyPack / S;
      rows[b + 6] = (cxPack + pw) / S;
      rows[b + 7] = (cyPack + ph) / S;
      rows[b + 8] = 1;
      rows[b + 9] = 0.1;
      rows[b + 10] = 1;
      rows[b + 11] = 1;
      packed++;

      cxPack += pw + 4;
      if (ph > rowH) rowH = ph;
    }

    const gl = this.gl;
    if (needRepaintTex) {
      gl.bindTexture(gl.TEXTURE_2D, this.subBadgeTex);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.subBadgeCanvas);
      gl.generateMipmap(gl.TEXTURE_2D);
    }

    this.subBadgeCount = packed;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.subBadgeVbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, rows.subarray(0, packed * 12));
  }

  resize(cssWidth: number, cssHeight: number): void {
    const maxDpr = cssWidth < 768 ? 2.0 : 2.5;
    const dpr = Math.min(maxDpr, window.devicePixelRatio || 1);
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
    localCenterX = 0,
    localCenterY = 0,
    localScale = 1.0,
    clipRadius = 0.0,
    clipShape = 0.0,
    textOnly = false,
  ): void {
    if (!layer.vao || layer.indexCount === 0 || opacity < 0.008) return;
    const gl = this.gl;
    const u = this.uMesh;
    gl.useProgram(this.meshProg);
    // Exact 315-station least-squares calibration aligning pdftocairo BMG1 vertices to network.json (<0.1pt concentric!)
    gl.uniform2f(u.worldSize, this.net.bounds.width * 1.0002871, this.net.bounds.height * 1.0002399);
    gl.uniform2f(u.meshOffset, -0.261, 0.048);
    gl.uniform2f(u.viewport, vw, vh);
    gl.uniform2f(u.camPos, cam.x, cam.y);
    gl.uniform1f(u.camZoom, cam.zoom);
    gl.uniform1f(u.dark, this.darkMix);
    gl.uniform1f(u.isTimesLayer, isTimesLayer ? 1.0 : 0.0);
    gl.uniform2f(u.localCenter, localCenterX, localCenterY);
    gl.uniform1f(u.localScale, localScale);
    gl.uniform1f(u.opacity, opacity);
    gl.uniform1f(u.clipRadius, clipRadius);
    gl.uniform1f(u.clipShape, clipShape);
    gl.uniform1f(u.textOnly, textOnly ? 1.0 : 0.0);
    gl.bindVertexArray(layer.vao);
    gl.drawElements(gl.TRIANGLES, layer.indexCount, gl.UNSIGNED_INT, 0);
  }

  /** Renders one frame and returns true if any visual transition/spring/pulse still needs another frame. */
  render(cam: CameraSpring, params: RenderFrameParams): boolean {
    const gl = this.gl;
    const dt = Math.min(0.05, Math.max(0.001, params.dt));
    let animating = false;

    const stepMix = (cur: number, target: number, rate: number): number => {
      const diff = target - cur;
      if (Math.abs(diff) < 0.002) return target;
      animating = true;
      return cur + diff * Math.min(1, dt * rate);
    };

    this.darkMix = stepMix(this.darkMix, params.darkMode ? 1 : 0, 12);
    this.gridMix = stepMix(this.gridMix, params.showGrid ? 1 : 0, 12);
    const intvTarget = params.showIntervalTimes && !params.activeRoute ? 1 : 0;
    this.intervalMix = stepMix(this.intervalMix, intvTarget, 13);
    this.trainsMix = stepMix(this.trainsMix, params.showLiveTrains ? 1 : 0, 13);
    this.routeDimMix = stepMix(this.routeDimMix, params.activeRoute ? 1 : 0, 12);

    // M3 Expressive in-place vector pop spring for the clicked station (only 1 scalar spring!)
    if (params.selectedStationId !== this.lastSelectedStation) {
      this.lastSelectedStation = params.selectedStationId;
      if (params.selectedStationId !== null) {
        this.poppedStationId = params.selectedStationId;
        this.popScale = 1.0;
        this.popVel = 8.8;
        this.pulseStartTime = params.timeSec;
        animating = true;
      }
    }

    if (this.poppedStationId !== null) {
      const targetPop = params.selectedStationId === this.poppedStationId ? 1.26 : 1.0;
      const acc = (targetPop - this.popScale) * 380 - this.popVel * 22;
      this.popVel += acc * dt;
      this.popScale = Math.max(1.0, this.popScale + this.popVel * dt);
      if (Math.abs(targetPop - this.popScale) > 0.002 || Math.abs(this.popVel) > 0.02) {
        animating = true;
      } else {
        this.popScale = targetPop;
        this.popVel = 0;
        if (targetPop === 1.0) this.poppedStationId = null;
      }
    }

    const pulseAge = params.timeSec - this.pulseStartTime;
    if (params.selectedStationId !== null) {
      // Keep the M3 sonar pulse continuously animating while a station is selected (0% GPU idle once deselected)
      animating = true;
    }

    this.syncRouteStencils(params.activeRoute);
    if (this.trainsMix > 0.01) {
      this.updateSuburbanBadges(params.suburbanLabels, params.darkMode);
    } else {
      this.subBadgeCount = 0;
    }

    const vw = cam.viewportW;
    const vh = cam.viewportH;

    // DC 1: World-Space Moving & Scaling Exact OCG 95 田字格 Grid
    gl.useProgram(this.gridProg);
    gl.uniform2f(this.uGrid.viewport, vw, vh);
    gl.uniform2f(this.uGrid.camPos, cam.x, cam.y);
    gl.uniform1f(this.uGrid.camZoom, cam.zoom);
    gl.uniform1f(this.uGrid.dark, this.darkMix);
    gl.uniform1f(this.uGrid.showGrid, this.gridMix);
    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // DC 2: Pre-Triangulated Vector Base Map (dimmed softly when route active for clean spatial context)
    const baseOpacity = 1.0 - this.routeDimMix * 0.74;
    this.drawBmgMesh(this.baseMesh, vw, vh, cam, baseOpacity, false);

    // DC 3: Independent Pre-Triangulated 快捷时间 + 快车标注 Layer (OCG 101 + 105)
    if (this.intervalMix > 0.008) {
      this.drawBmgMesh(this.timesMesh, vw, vh, cam, this.intervalMix * baseOpacity, true);
    }

    // DC 4: Direct Background Element Highlight for Active Route (3-Bit GPU Stencil + Tight Scissor!)
    if (
      params.activeRoute &&
      this.routeDimMix > 0.01 &&
      (this.baseMaskCount > 0 || this.timesMaskCount > 0 || this.labelMaskCount > 0)
    ) {
      const canvasEl = gl.canvas as HTMLCanvasElement;
      let scissorActive = false;
      let routeVisible = true;
      if (this.hasRouteBBox) {
        const dprX = canvasEl.width / Math.max(1, vw);
        const dprY = canvasEl.height / Math.max(1, vh);
        const sx0 = (vw * 0.5 + (this.routeMinX - cam.x) * cam.zoom) * dprX;
        const sx1 = (vw * 0.5 + (this.routeMaxX - cam.x) * cam.zoom) * dprX;
        const syTop = (vh * 0.5 + (this.routeMinY - cam.y) * cam.zoom) * dprY;
        const syBot = (vh * 0.5 + (this.routeMaxY - cam.y) * cam.zoom) * dprY;
        const scX = Math.max(0, Math.floor(sx0) - 4);
        const scY = Math.max(0, Math.floor(canvasEl.height - syBot) - 4);
        const scRight = Math.min(canvasEl.width, Math.ceil(sx1) + 4);
        const scTop = Math.min(canvasEl.height, Math.ceil(canvasEl.height - syTop) + 4);
        const scW = scRight - scX;
        const scH = scTop - scY;
        if (scW <= 0 || scH <= 0) {
          routeVisible = false;
        } else {
          gl.enable(gl.SCISSOR_TEST);
          gl.scissor(scX, scY, scW, scH);
          scissorActive = true;
        }
      }

      if (routeVisible) {
      gl.clearStencil(0);
      gl.stencilMask(0xff);
      gl.clear(gl.STENCIL_BUFFER_BIT);
      gl.enable(gl.STENCIL_TEST);

      // --- Pass A (Bit 0x01): Highlight exact original .ai tracks, virtual walk links & station symbols ---
      gl.colorMask(false, false, false, false);
      gl.stencilMask(0x01);
      gl.stencilFunc(gl.ALWAYS, 0x01, 0x01);
      gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);

      if (this.trackSegCount > 0) {
        gl.useProgram(this.stencilTrackProg);
        gl.uniform2f(this.uStencilTrack.viewport, vw, vh);
        gl.uniform2f(this.uStencilTrack.camPos, cam.x, cam.y);
        gl.uniform1f(this.uStencilTrack.camZoom, cam.zoom);
        gl.bindVertexArray(this.trackVao);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.trackSegCount);
      }

      if (this.baseMaskCount > 0) {
        gl.useProgram(this.stencilCircleProg);
        gl.uniform2f(this.uStencilCircle.viewport, vw, vh);
        gl.uniform2f(this.uStencilCircle.camPos, cam.x, cam.y);
        gl.uniform1f(this.uStencilCircle.camZoom, cam.zoom);
        gl.bindVertexArray(this.baseMaskVao);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.baseMaskCount);
      }

      gl.colorMask(true, true, true, true);
      gl.stencilMask(0x00);
      gl.stencilFunc(gl.EQUAL, 0x01, 0x01);
      gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
      this.drawBmgMesh(this.baseMesh, vw, vh, cam, 1.0, false);

      // --- Pass B (Bit 0x02): Highlight exact original .ai quatrefoils, 6-lobe shields & transfer seals ---
      if (this.timesMaskCount > 0) {
        gl.colorMask(false, false, false, false);
        gl.stencilMask(0x02);
        gl.stencilFunc(gl.ALWAYS, 0x02, 0x02);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);

        gl.useProgram(this.stencilCircleProg);
        gl.uniform2f(this.uStencilCircle.viewport, vw, vh);
        gl.uniform2f(this.uStencilCircle.camPos, cam.x, cam.y);
        gl.uniform1f(this.uStencilCircle.camZoom, cam.zoom);
        gl.bindVertexArray(this.timesMaskVao);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.timesMaskCount);

        gl.colorMask(true, true, true, true);
        gl.stencilMask(0x00);
        gl.stencilFunc(gl.EQUAL, 0x02, 0x02);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
        this.drawBmgMesh(this.timesMesh, vw, vh, cam, 1.0, true);
      }

      // --- Pass C (Bit 0x04): Highlight original .ai station names (text glyphs cls 2/3/4 ONLY!) ---
      if (this.labelMaskCount > 0) {
        gl.colorMask(false, false, false, false);
        gl.stencilMask(0x04);
        gl.stencilFunc(gl.ALWAYS, 0x04, 0x04);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);

        gl.useProgram(this.stencilRectProg);
        gl.uniform2f(this.uStencilRect.viewport, vw, vh);
        gl.uniform2f(this.uStencilRect.camPos, cam.x, cam.y);
        gl.uniform1f(this.uStencilRect.camZoom, cam.zoom);
        gl.bindVertexArray(this.labelMaskVao);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.labelMaskCount);

        gl.colorMask(true, true, true, true);
        gl.stencilMask(0x00);
        gl.stencilFunc(gl.EQUAL, 0x04, 0x05);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
        this.drawBmgMesh(this.baseMesh, vw, vh, cam, 1.0, false, 0, 0, 1.0, 0.0, 0.0, true);
      }

      gl.stencilMask(0xff);
      gl.disable(gl.STENCIL_TEST);
      }
      if (scissorActive) {
        gl.disable(gl.SCISSOR_TEST);
      }
    }

    // DC 5: Clicked Station M3 Expanding Sonar Pulse + Real Original Vector Scale-Up (no fake circle!)
    if (this.poppedStationId !== null && this.popScale > 1.004) {
      const st = this.net.stations[this.poppedStationId];
      if (st) {
        const spec = stationClipSpec(st);
        const col = this.lineColorMap.get(st.lines[0] ?? 'M1');
        const rgb = col ? (params.darkMode ? col.dark : col.light) : [0.18, 0.44, 0.92];

        if (params.selectedStationId === this.poppedStationId) {
          gl.useProgram(this.pulseProg);
          gl.uniform2f(this.uPulse.viewport, vw, vh);
          gl.uniform2f(this.uPulse.camPos, cam.x, cam.y);
          gl.uniform1f(this.uPulse.camZoom, cam.zoom);
          gl.uniform2f(this.uPulse.center, st.x, st.y);
          gl.uniform1f(this.uPulse.radius, spec.radius * this.popScale);
          gl.uniform1f(this.uPulse.pulseAge, Math.max(0, pulseAge));
          gl.uniform1f(this.uPulse.dark, this.darkMix);
          gl.uniform3f(this.uPulse.color, rgb[0], rgb[1], rgb[2]);
          gl.bindVertexArray(this.quadVao);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        }

        // Scale the ACTUAL original BJMINI.ai station vector in-place (scissor-clipped to tiny station bbox!)
        const canvasEl = gl.canvas as HTMLCanvasElement;
        const dprX = canvasEl.width / Math.max(1, vw);
        const dprY = canvasEl.height / Math.max(1, vh);
        const sx = (vw * 0.5 + (st.x - cam.x) * cam.zoom) * dprX;
        const syGl = canvasEl.height - (vh * 0.5 + (st.y - cam.y) * cam.zoom) * dprY;
        const padPx = Math.ceil((spec.radius * this.popScale + 3.0) * cam.zoom * Math.max(dprX, dprY));
        const scX = Math.max(0, Math.floor(sx - padPx));
        const scY = Math.max(0, Math.floor(syGl - padPx));
        const scW = Math.min(canvasEl.width - scX, Math.ceil(sx + padPx) - scX);
        const scH = Math.min(canvasEl.height - scY, Math.ceil(syGl + padPx) - scY);
        if (scW > 0 && scH > 0) {
          gl.enable(gl.SCISSOR_TEST);
          gl.scissor(scX, scY, scW, scH);
          this.drawBmgMesh(
            this.baseMesh,
            vw,
            vh,
            cam,
            1.0,
            false,
            st.x,
            st.y,
            this.popScale,
            spec.radius * this.popScale,
            spec.shape,
          );
          gl.disable(gl.SCISSOR_TEST);
        }
      }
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
      gl.uniform2f(this.uTrain.viewport, vw, vh);
      gl.uniform2f(this.uTrain.camPos, cam.x, cam.y);
      gl.uniform1f(this.uTrain.camZoom, cam.zoom);
      gl.uniform1f(this.uTrain.alpha, this.trainsMix);
      gl.uniform1f(this.uTrain.time, params.timeSec);
      gl.uniform1f(this.uTrain.dark, this.darkMix);
      gl.bindVertexArray(this.trainVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, tc);

      if (this.subBadgeCount > 0) {
        gl.useProgram(this.atlasProg);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.subBadgeTex);
        gl.uniform1i(this.uAtlas.atlas, 0);
        gl.uniform2f(this.uAtlas.viewport, vw, vh);
        gl.uniform2f(this.uAtlas.camPos, cam.x, cam.y);
        gl.uniform1f(this.uAtlas.camZoom, cam.zoom);
        gl.uniform1f(this.uAtlas.layerAlpha, this.trainsMix);
        gl.bindVertexArray(this.subBadgeVao);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.subBadgeCount);
      }
    }

    gl.bindVertexArray(null);
    return animating;
  }

  destroy(): void {
    this.disposed = true;
    const gl = this.gl;
    for (const m of [this.baseMesh, this.timesMesh]) {
      if (m.vao) gl.deleteVertexArray(m.vao);
      if (m.vbo) gl.deleteBuffer(m.vbo);
      if (m.ebo) gl.deleteBuffer(m.ebo);
    }
    gl.deleteTexture(this.subBadgeTex);
    gl.deleteProgram(this.gridProg);
    gl.deleteProgram(this.meshProg);
    gl.deleteProgram(this.stencilTrackProg);
    gl.deleteProgram(this.stencilCircleProg);
    gl.deleteProgram(this.stencilRectProg);
    gl.deleteBuffer(this.labelMaskVbo);
    gl.deleteVertexArray(this.labelMaskVao);
    gl.deleteProgram(this.pulseProg);
    gl.deleteProgram(this.trainProg);
    gl.deleteProgram(this.atlasProg);
  }
}
