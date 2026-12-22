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
  showLiveTrains: boolean;
  fontScale: number;
  selectedStationId: number | null;
  originStationId: number | null;
  destinationStationId: number | null;
  activeRoute: RoutePlan | null;
  trainBuffer: Float32Array;
  trainCount: number;
}

/**
 * Transparent WebGL2 Dynamic Overlay Engine layered cleanly over pure-vector BJMINI.ai SVGs.
 * Renders at locked 60-120fps with 0-GC:
 *   1. Seamless 2-Pass Vector Route Highlight Ribbon (Pass 0 halo -> Pass 1 core, zero curve cuts)
 *   2. M3 Station Click Expressive Spring Pop & Expanding Ripple Pulses
 *   3. 1,000+ Live Trains (Full-route vs Short-turn 区间车 SDF capsules + Tracked Train Halo)
 *   4. Per-Segment & Long-Transfer / Out-of-Station Route Time Badges
 */
export class WebGLMapRenderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly net: NetworkData;
  private readonly edgeGeoms: EdgeRuntimeGeom[];
  private readonly lineColorMap = new Map<
    string,
    { light: [number, number, number]; dark: [number, number, number]; hex: string }
  >();

  private readonly trackProg: WebGLProgram;
  private readonly stationProg: WebGLProgram;
  private readonly trainProg: WebGLProgram;
  private readonly atlasProg: WebGLProgram;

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

  private readonly badgeCanvas: HTMLCanvasElement;
  private readonly badgeCtx: CanvasRenderingContext2D;
  private readonly badgeTex: WebGLTexture;
  private readonly badgeVao: WebGLVertexArrayObject;
  private readonly badgeVbo: WebGLBuffer;
  private readonly badgeAtlasSize = 1024;
  private routeBadgeCount = 0;
  private lastRouteBadgeKey = '';

  private darkMix = 0;
  private trainsMix = 0;
  private lastSelectedStation: number | null = null;
  private pulseStartTime = -10;
  private lastTrackStateKey = '';

  constructor(canvas: HTMLCanvasElement, net: NetworkData, edgeGeoms: EdgeRuntimeGeom[]) {
    const gl = canvas.getContext('webgl2', {
      antialias: true,
      alpha: true,
      premultipliedAlpha: false,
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
    gl.clearColor(0, 0, 0, 0);

    this.trackProg = createProgram(gl, TRACK_VERT, TRACK_FRAG);
    this.stationProg = createProgram(gl, STATION_VERT, STATION_FRAG);
    this.trainProg = createProgram(gl, TRAIN_VERT, TRAIN_FRAG);
    this.atlasProg = createProgram(gl, ATLAS_VERT, ATLAS_FRAG);

    const centeredQuadVbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, centeredQuadVbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    const unitQuadVbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, unitQuadVbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);

    // === 2-Pass Seamless Route Highlight Ribbon ===
    const segRows: number[] = [];
    const segEdgeIdxList: number[] = [];
    for (const edge of net.edges) {
      const col = this.lineColorMap.get(edge.lineCode) ?? {
        light: [0.2, 0.4, 0.8],
        dark: [0.4, 0.65, 1.0],
        hex: '#2563eb',
      };
      const pts = edge.waypoints;
      const w = edge.style === 'suburban_double' ? 4.2 : 4.6;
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

    // === Route Badges Atlas ===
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

    gl.bindVertexArray(null);
  }

  private updateRouteBadges(route: RoutePlan | null): void {
    const key = route ? `${route.id}|${route.totalDurationSec}` : '';
    if (key === this.lastRouteBadgeKey) return;
    this.lastRouteBadgeKey = key;

    if (!route) {
      this.routeBadgeCount = 0;
      return;
    }

    const ctx = this.badgeCtx;
    const S = this.badgeAtlasSize;
    ctx.clearRect(0, 0, S, S);

    let cxPack = 4;
    let cyPack = 4;
    let rowH = 0;
    const rows: number[] = [];
    const scalePx = 2.6;

    const addPill = (text: string, bgHex: string, worldX: number, worldY: number, bold: boolean) => {
      const fontPx = bold ? 26 : 22;
      ctx.font = `700 ${fontPx}px "Barlow Semi Condensed", "Noto Sans SC", sans-serif`;
      const tw = Math.ceil(ctx.measureText(text).width);
      const pw = tw + (bold ? 28 : 20);
      const ph = bold ? 42 : 36;
      if (cxPack + pw + 4 >= S) {
        cxPack = 4;
        cyPack += rowH + 4;
        rowH = 0;
      }
      if (cyPack + ph >= S) return;

      const x = cxPack;
      const y = cyPack;
      cxPack += pw + 4;
      if (ph > rowH) rowH = ph;

      ctx.save();
      ctx.beginPath();
      ctx.roundRect(x + 2, y + 2, pw - 4, ph - 4, ph * 0.5);
      ctx.fillStyle = bgHex;
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, x + pw * 0.5, y + ph * 0.5 + 1);
      ctx.restore();

      rows.push(
        worldX,
        worldY,
        pw / scalePx,
        ph / scalePx,
        x / S,
        y / S,
        (x + pw) / S,
        (y + ph) / S,
        1,
        0.1,
        1,
        1,
      );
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
        const my = (stA.y + stB.y) * 0.5 - 15;
        const mins = Math.max(1, Math.round(seg.durationSec / 60));
        const prefix = seg.isVirtualTransfer ? '出站换乘' : seg.isLongTransfer ? '长换乘' : '换乘';
        const bg = seg.isVirtualTransfer ? '#b91c1c' : seg.isLongTransfer ? '#d97706' : '#1d4ed8';
        addPill(`${prefix} ${mins}分`, bg, mx, my, true);
      }
    }

    const orig = this.net.stations[route.originId];
    const dest = this.net.stations[route.destinationId];
    addPill('起', '#16a34a', orig.x, orig.y - 18, true);
    addPill('终', '#dc2626', dest.x, dest.y - 18, true);

    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.badgeTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.badgeCanvas);
    gl.generateMipmap(gl.TEXTURE_2D);

    this.routeBadgeCount = rows.length / 12;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.badgeVbo);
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

  render(cam: CameraSpring, params: RenderFrameParams): void {
    const gl = this.gl;
    const dt = Math.min(0.05, Math.max(0.001, params.dt));

    gl.clear(gl.COLOR_BUFFER_BIT);

    this.darkMix += ((params.darkMode ? 1 : 0) - this.darkMix) * Math.min(1, dt * 11);
    this.trainsMix += ((params.showLiveTrains ? 1 : 0) - this.trainsMix) * Math.min(1, dt * 13);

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
    const activeStations = params.activeRoute?.stationIds ?? null;
    const pulseAge = params.timeSec - this.pulseStartTime;
    const pulsePhase = pulseAge >= 0 ? (pulseAge * 0.72) % 1.0 : -1;
    let hasVisibleStationOverlay = false;

    for (let i = 0; i < stCount; i++) {
      const isSelected = params.selectedStationId === i;
      const isEnd = params.originStationId === i || params.destinationStationId === i;
      const isOnRoute = activeStations ? activeStations.has(i) : false;

      const targetScale = isSelected ? 1.38 : isEnd ? 1.32 : isOnRoute ? 1.12 : 1.0;
      const curS = this.stationSpringScale[i];
      const curV = this.stationSpringVel[i];
      const acc = (targetScale - curS) * 440 - curV * 26;
      const nextV = curV + acc * dt;
      const nextS = curS + nextV * dt;
      this.stationSpringScale[i] = nextS;
      this.stationSpringVel[i] = nextV;

      const showOverlay = isSelected || isEnd || isOnRoute;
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

    this.updateRouteBadges(params.activeRoute);

    const vw = cam.viewportW;
    const vh = cam.viewportH;

    // 1. Seamless 2-Pass Vector Route Highlight Ribbon
    if (params.activeRoute) {
      gl.useProgram(this.trackProg);
      gl.uniform2f(gl.getUniformLocation(this.trackProg, 'u_viewport'), vw, vh);
      gl.uniform2f(gl.getUniformLocation(this.trackProg, 'u_camPos'), cam.x, cam.y);
      gl.uniform1f(gl.getUniformLocation(this.trackProg, 'u_camZoom'), cam.zoom);
      gl.uniform1f(gl.getUniformLocation(this.trackProg, 'u_dark'), this.darkMix);
      gl.uniform1f(gl.getUniformLocation(this.trackProg, 'u_time'), params.timeSec);
      const uPass = gl.getUniformLocation(this.trackProg, 'u_pass');
      gl.bindVertexArray(this.trackVao);

      gl.uniform1f(uPass, 0.0);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.trackSegCount);
      gl.uniform1f(uPass, 1.0);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.trackSegCount);
    }

    // 2. M3 Station Click Pop & Expanding Ripple Pulse
    if (hasVisibleStationOverlay) {
      gl.useProgram(this.stationProg);
      gl.uniform2f(gl.getUniformLocation(this.stationProg, 'u_viewport'), vw, vh);
      gl.uniform2f(gl.getUniformLocation(this.stationProg, 'u_camPos'), cam.x, cam.y);
      gl.uniform1f(gl.getUniformLocation(this.stationProg, 'u_camZoom'), cam.zoom);
      gl.uniform1f(gl.getUniformLocation(this.stationProg, 'u_dark'), this.darkMix);
      gl.bindVertexArray(this.stationVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, stCount);
    }

    // 3. 0-GC Instanced SDF Live Trains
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

    // 4. Route Per-Segment & Long-Transfer Badges
    if (this.routeBadgeCount > 0) {
      gl.useProgram(this.atlasProg);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.badgeTex);
      gl.uniform1i(gl.getUniformLocation(this.atlasProg, 'u_atlas'), 0);
      gl.uniform2f(gl.getUniformLocation(this.atlasProg, 'u_viewport'), vw, vh);
      gl.uniform2f(gl.getUniformLocation(this.atlasProg, 'u_camPos'), cam.x, cam.y);
      gl.uniform1f(gl.getUniformLocation(this.atlasProg, 'u_camZoom'), cam.zoom);
      gl.uniform1f(gl.getUniformLocation(this.atlasProg, 'u_fontScale'), params.fontScale);
      gl.uniform1f(gl.getUniformLocation(this.atlasProg, 'u_layerAlpha'), 1.0);
      gl.bindVertexArray(this.badgeVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.routeBadgeCount);
    }

    gl.bindVertexArray(null);
  }

  destroy(): void {
    const gl = this.gl;
    gl.deleteTexture(this.badgeTex);
    gl.deleteProgram(this.trackProg);
    gl.deleteProgram(this.stationProg);
    gl.deleteProgram(this.trainProg);
    gl.deleteProgram(this.atlasProg);
  }
}
