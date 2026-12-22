// Pure WebGL2 GLSL 300 es Shaders for Time Map of BIRT
// Combines 3x lossless BJMINI.ai OCG layers (with Hue-Preserving Dark Mode)
// + 2-Pass Seamless Vector Route Highlight + M3 Station Spring/Pulse + 0-GC Live Trains + Route Badges

export const GRID_VERT = `#version 300 es
precision highp float;
out vec2 v_ndc;
void main() {
  vec2 pos[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
  v_ndc = pos[gl_VertexID];
  gl_Position = vec4(v_ndc, 0.0, 1.0);
}
`;

export const GRID_FRAG = `#version 300 es
precision highp float;
in vec2 v_ndc;
uniform vec2 u_viewport;
uniform vec2 u_camPos;
uniform float u_camZoom;
uniform float u_dark;
uniform float u_showGrid;
out vec4 fragColor;

void main() {
  // Pure crisp white paper matching BJMINI.ai; low-glare deep navy-slate in Dark Mode
  vec3 bgLight = vec3(1.0, 1.0, 1.0);
  vec3 bgDark  = vec3(0.052, 0.074, 0.125);
  vec3 bg = mix(bgLight, bgDark, u_dark);

  if (u_showGrid < 0.01) {
    fragColor = vec4(bg, 1.0);
    return;
  }

  vec2 screenPx = (v_ndc * 0.5 + 0.5) * u_viewport;
  screenPx.y = u_viewport.y - screenPx.y;
  vec2 world = u_camPos + (screenPx - u_viewport * 0.5) / u_camZoom;

  // Ultra-subtle architectural Beijing 田字格
  float pxPerWorld = u_camZoom;
  float majorStep = 126.0;
  float minorStep = 42.0;

  vec2 gMajor = abs(fract(world / majorStep + 0.5) - 0.5) * majorStep * pxPerWorld;
  float dMajor = min(gMajor.x, gMajor.y);
  float majorLine = 1.0 - smoothstep(0.4, 1.15, dMajor);

  vec2 gMinor = abs(fract(world / minorStep + 0.5) - 0.5) * minorStep * pxPerWorld;
  float dMinor = min(gMinor.x, gMinor.y);
  float minorFade = smoothstep(0.45, 1.1, u_camZoom);
  float minorLine = (1.0 - smoothstep(0.3, 1.0, dMinor)) * minorFade * 0.45;

  vec3 gridLight = vec3(0.89, 0.915, 0.945);
  vec3 gridDark  = vec3(0.12, 0.165, 0.255);
  vec3 gridCol = mix(gridLight, gridDark, u_dark);

  float alpha = clamp(max(majorLine * 0.55, minorLine * 0.45), 0.0, 1.0) * u_showGrid;
  fragColor = vec4(mix(bg, gridCol, alpha), 1.0);
}
`;

// === Pre-Triangulated Vector Map Mesh (BMG1: 1 Draw Call, 120fps, 0 SVG DOM, GPU Dark Mode!) ===
export const MESH_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_posNorm; // u16 normalized [0..1]
layout(location = 1) in vec4 a_rgba;    // r, g, b normalized [0..1], flags (0..255 raw via uint/float)

uniform vec2 u_worldSize;
uniform vec2 u_viewport;
uniform vec2 u_camPos;
uniform float u_camZoom;
uniform float u_dark;

out vec4 v_color;

void main() {
  vec2 world = a_posNorm * u_worldSize;
  vec2 screen = (world - u_camPos) * u_camZoom + u_viewport * 0.5;
  vec2 ndc = vec2((screen.x / u_viewport.x) * 2.0 - 1.0, 1.0 - (screen.y / u_viewport.y) * 2.0);
  gl_Position = vec4(ndc, 0.0, 1.0);

  int rawFlags = int(floor(a_rgba.a * 255.0 + 0.5));
  int cls = rawFlags & 7;
  float baseAlpha = float((rawFlags >> 3) & 31) / 31.0;

  vec3 lightRgb = a_rgba.rgb;
  vec3 darkRgb = lightRgb;

  if (cls == 1) {
    // Paper white -> deep navy-slate
    darkRgb = vec3(0.052, 0.074, 0.125);
  } else if (cls == 2) {
    // Ink black -> crisp off-white
    darkRgb = vec3(0.925, 0.949, 1.0);
  } else if (cls == 3) {
    // Muted gray (English subtitles) -> cool readable silver
    darkRgb = vec3(0.58, 0.64, 0.74);
  } else if (cls == 4) {
    // Dark crimson railway hub text -> high-contrast coral-red
    darkRgb = vec3(1.0, 0.46, 0.46);
  } else {
    // Chromatic AI metro/rail colors: preserve exact hue, gently lift dark hues & soften glare pastels
    float lum = dot(lightRgb, vec3(0.299, 0.587, 0.114));
    float lift = smoothstep(0.42, 0.04, lum) * 0.24;
    darkRgb = clamp(lightRgb + vec3(lift * 0.85, lift * 0.92, lift * 1.05), 0.0, 1.0);
    float pastelSoften = smoothstep(0.82, 0.97, lum) * 0.35;
    darkRgb = mix(darkRgb, darkRgb * 0.52 + vec3(0.08, 0.11, 0.18), pastelSoften);
  }

  v_color = vec4(mix(lightRgb, darkRgb, u_dark), baseAlpha);
}
`;

export const MESH_FRAG = `#version 300 es
precision highp float;
in vec4 v_color;
uniform float u_opacity;
out vec4 fragColor;

void main() {
  float a = v_color.a * u_opacity;
  if (a < 0.005) discard;
  fragColor = vec4(v_color.rgb, a);
}
`;

// === 2-Pass Seamless Vector Route Highlight Ribbon (u_pass: 0=halo pass, 1=core pass -> ZERO curve cuts!) ===
export const TRACK_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_corner;      // [-1..1, -1..1]
layout(location = 1) in vec2 a_p0;
layout(location = 2) in vec2 a_p1;
layout(location = 3) in vec3 a_colorLight;
layout(location = 4) in vec3 a_colorDark;
layout(location = 5) in vec4 a_meta;        // width, styleId, edgeId, isSuburban
layout(location = 6) in float a_edgeState;  // 1=active route, <=0 hidden

uniform vec2 u_viewport;
uniform vec2 u_camPos;
uniform float u_camZoom;
uniform float u_dark;

out vec2 v_local;
out float v_segLen;
out float v_halfW;
out float v_style;
out vec3 v_color;

void main() {
  if (a_edgeState < 0.5) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    return;
  }

  vec2 d = a_p1 - a_p0;
  float len = max(length(d), 0.001);
  vec2 dir = d / len;
  vec2 nrm = vec2(-dir.y, dir.x);

  float halfW = a_meta.x * 0.62;
  float pad = halfW + 2.8 + 1.5 / max(u_camZoom, 0.25);

  float along = a_corner.x < 0.0 ? -pad : len + pad;
  float across = a_corner.y * pad;
  vec2 world = a_p0 + dir * along + nrm * across;

  vec2 screen = (world - u_camPos) * u_camZoom + u_viewport * 0.5;
  vec2 ndc = vec2((screen.x / u_viewport.x) * 2.0 - 1.0, 1.0 - (screen.y / u_viewport.y) * 2.0);
  gl_Position = vec4(ndc, 0.0, 1.0);

  v_local = vec2(along, across);
  v_segLen = len;
  v_halfW = halfW;
  v_style = a_meta.y;
  v_color = mix(a_colorLight, a_colorDark, u_dark);
}
`;

export const TRACK_FRAG = `#version 300 es
precision highp float;
in vec2 v_local;
in float v_segLen;
in float v_halfW;
in float v_style;
in vec3 v_color;

uniform float u_camZoom;
uniform float u_dark;
uniform float u_time;
uniform float u_pass; // 0.0 = halo pass, 1.0 = seamless colored core pass

out vec4 fragColor;

void main() {
  float clampedX = clamp(v_local.x, 0.0, v_segLen);
  float dist = length(vec2(v_local.x - clampedX, v_local.y));
  float aa = 1.05 / max(u_camZoom, 0.25);

  if (u_pass < 0.5) {
    // Pass 0: Continuous outer glow/halo underneath entire route
    float haloW = v_halfW + 2.1;
    float a = 1.0 - smoothstep(haloW - aa, haloW + aa, dist);
    if (a < 0.01) discard;
    vec3 haloRgb = mix(vec3(1.0, 1.0, 1.0), vec3(0.08, 0.13, 0.24), u_dark);
    fragColor = vec4(haloRgb, a * 0.92);
    return;
  }

  // Pass 1: Continuous seamless colored core (never cut by neighbor halos!)
  float a = 1.0 - smoothstep(v_halfW - aa, v_halfW + aa, dist);
  if (a < 0.01) discard;
  float wave = 0.5 + 0.5 * sin(v_local.x * 0.15 - u_time * 4.5);
  vec3 col = mix(v_color, vec3(1.0), wave * 0.22);
  fragColor = vec4(col, a);
}
`;

// === M3 Interactive Station Highlight & Expanding Pulse Overlay (only active/selected/route stations) ===
export const STATION_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_corner;
layout(location = 1) in vec2 a_pos;
layout(location = 2) in vec3 a_colorLight;
layout(location = 3) in vec3 a_colorDark;
layout(location = 4) in vec3 a_meta;         // radius, symbolId, isSuburban
layout(location = 5) in vec3 a_dyn;          // scale, opacity, pulsePhase (0..1, <0 off)

uniform vec2 u_viewport;
uniform vec2 u_camPos;
uniform float u_camZoom;
uniform float u_dark;

out vec2 v_uv;
out float v_radius;
out float v_symbol;
out float v_opacity;
out float v_pulse;
out vec3 v_color;

void main() {
  if (a_dyn.y < 0.01) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    return;
  }

  float baseR = a_meta.x * a_dyn.x;
  float extent = a_dyn.z >= 0.0 ? baseR * 3.8 : baseR * 1.45;

  vec2 world = a_pos + a_corner * extent;
  vec2 screen = (world - u_camPos) * u_camZoom + u_viewport * 0.5;
  vec2 ndc = vec2((screen.x / u_viewport.x) * 2.0 - 1.0, 1.0 - (screen.y / u_viewport.y) * 2.0);
  gl_Position = vec4(ndc, 0.0, 1.0);

  v_uv = a_corner * extent;
  v_radius = baseR;
  v_symbol = a_meta.y;
  v_opacity = a_dyn.y;
  v_pulse = a_dyn.z;
  v_color = mix(a_colorLight, a_colorDark, u_dark);
}
`;

export const STATION_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
in float v_radius;
in float v_symbol;
in float v_opacity;
in float v_pulse;
in vec3 v_color;

uniform float u_camZoom;
uniform float u_dark;

out vec4 fragColor;

void main() {
  float aa = 0.95 / max(u_camZoom, 0.25);
  float r = v_radius;
  float dCircle = length(v_uv) - r;
  vec4 outCol = vec4(0.0);

  // M3 expanding ripple pulse rings when clicked/selected
  if (v_pulse >= 0.0) {
    float p1 = fract(v_pulse);
    float r1 = mix(r * 1.0, r * 3.5, 1.0 - pow(1.0 - p1, 3.0));
    float ring1 = 1.0 - smoothstep(0.0, aa * 2.0, abs(length(v_uv) - r1) - r * 0.14);
    float alpha1 = ring1 * (1.0 - p1) * 0.72;

    float p2 = fract(v_pulse + 0.45);
    float r2 = mix(r * 1.0, r * 3.0, 1.0 - pow(1.0 - p2, 3.0));
    float ring2 = 1.0 - smoothstep(0.0, aa * 1.8, abs(length(v_uv) - r2) - r * 0.10);
    float alpha2 = ring2 * (1.0 - p2) * 0.50;

    vec3 pulseRgb = mix(vec3(0.18, 0.44, 0.92), vec3(0.45, 0.72, 1.0), u_dark);
    outCol = vec4(pulseRgb, clamp(max(alpha1, alpha2), 0.0, 1.0));
  }

  vec3 fillCore = mix(vec3(1.0), vec3(0.09, 0.13, 0.20), u_dark);
  vec3 haloCol = mix(vec3(1.0), vec3(0.052, 0.074, 0.125), u_dark);
  float outer = 1.0 - smoothstep(r * 0.24 - aa, r * 0.24 + aa, dCircle);
  float border = 1.0 - smoothstep(0.0 - aa, 0.0 + aa, dCircle);
  float inner = 1.0 - smoothstep(-r * 0.30 - aa, -r * 0.30 + aa, dCircle);
  vec3 rgb = mix(haloCol, v_color, border);
  rgb = mix(rgb, fillCore, inner);

  if (outer > 0.01) {
    outCol = vec4(mix(outCol.rgb, rgb, outer), max(outCol.a, outer * v_opacity));
  }

  if (outCol.a < 0.01) discard;
  fragColor = outCol;
}
`;

// === Instanced Analytical SDF Live Trains (0-GC, Full-route vs Short-turn 区间车) ===
export const TRAIN_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_corner;
layout(location = 1) in vec4 a_pose;     // x, y, angle, scale
layout(location = 2) in vec4 a_style;    // r, g, b, flags

uniform vec2 u_viewport;
uniform vec2 u_camPos;
uniform float u_camZoom;
uniform float u_alpha;

out vec2 v_local;
out vec3 v_color;
out float v_flags;
out float v_halfLen;
out float v_halfWid;

void main() {
  if (u_alpha < 0.01) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    return;
  }

  float zoomBoost = clamp(pow(1.0 / max(u_camZoom, 0.25), 0.25), 0.78, 1.6);
  float sc = a_pose.w * zoomBoost;
  float halfLen = 5.6 * sc;
  float halfWid = 2.7 * sc;
  float flags = a_style.w;
  bool isHighlight = mod(floor(flags / 4.0), 2.0) > 0.5;
  float pad = isHighlight ? halfLen * 2.2 : halfLen * 1.45;

  float c = cos(a_pose.z);
  float s = sin(a_pose.z);
  vec2 local = vec2(a_corner.x * pad, a_corner.y * (isHighlight ? halfLen * 1.45 : halfWid * 2.2));
  vec2 rot = vec2(local.x * c - local.y * s, local.x * s + local.y * c);
  vec2 world = a_pose.xy + rot;

  vec2 screen = (world - u_camPos) * u_camZoom + u_viewport * 0.5;
  vec2 ndc = vec2((screen.x / u_viewport.x) * 2.0 - 1.0, 1.0 - (screen.y / u_viewport.y) * 2.0);
  gl_Position = vec4(ndc, 0.0, 1.0);

  v_local = local;
  v_color = a_style.rgb;
  v_flags = flags;
  v_halfLen = halfLen;
  v_halfWid = halfWid;
}
`;

export const TRAIN_FRAG = `#version 300 es
precision highp float;
in vec2 v_local;
in float v_halfLen;
in float v_halfWid;
in vec3 v_color;
in float v_flags;

uniform float u_camZoom;
uniform float u_alpha;
uniform float u_time;
uniform float u_dark;

out vec4 fragColor;

void main() {
  float aa = 0.85 / max(u_camZoom, 0.25);
  float bodyHalf = max(0.1, v_halfLen - v_halfWid);
  float cx = clamp(v_local.x, -bodyHalf, bodyHalf);
  float d = length(vec2(v_local.x - cx, v_local.y)) - v_halfWid;

  bool isShortTurn = mod(floor(v_flags), 2.0) > 0.5;
  bool isStopped   = mod(floor(v_flags / 2.0), 2.0) > 0.5;
  bool isHighlight = mod(floor(v_flags / 4.0), 2.0) > 0.5;

  vec4 outCol = vec4(0.0);

  if (isHighlight) {
    float p = fract(u_time * 0.9);
    float ringD = abs(d - mix(1.0, v_halfLen * 0.95, p)) - 1.1;
    float ringA = (1.0 - smoothstep(0.0, aa * 1.8, ringD)) * (1.0 - p) * 0.88;
    outCol = vec4(vec3(1.0, 0.78, 0.16), ringA);
  }

  float outline = 1.0 - smoothstep(0.9 - aa, 0.9 + aa, d);
  float body = 1.0 - smoothstep(0.0 - aa, 0.0 + aa, d);

  if (outline > 0.01) {
    vec3 rimCol = isHighlight
      ? vec3(1.0, 0.84, 0.22)
      : mix(vec3(1.0), vec3(0.05, 0.08, 0.14), u_dark);

    vec3 bodyCol = v_color;

    // Distinct hollow interior for Short-Turn (区间车)
    if (isShortTurn) {
      float innerD = d + v_halfWid * 0.42;
      float innerMask = 1.0 - smoothstep(-aa * 0.6, aa * 0.6, innerD);
      vec3 innerFill = mix(vec3(0.99, 0.995, 1.0), vec3(0.10, 0.14, 0.22), u_dark);
      bodyCol = mix(bodyCol, innerFill, innerMask * 0.92);
    }

    // Directional headlight near nose (+X)
    float noseD = length(v_local - vec2(bodyHalf + v_halfWid * 0.28, 0.0)) - v_halfWid * 0.34;
    float nose = 1.0 - smoothstep(-aa * 0.6, aa * 0.6, noseD);
    bodyCol = mix(bodyCol, vec3(1.0, 0.98, 0.86), nose * (isStopped ? 0.55 : 0.95));

    if (isStopped) {
      float breathe = 0.5 + 0.5 * sin(u_time * 6.0);
      bodyCol = mix(bodyCol, vec3(1.0), breathe * 0.18);
    }

    vec3 rgb = mix(rimCol, bodyCol, body);
    outCol = vec4(mix(outCol.rgb, rgb, outline), max(outCol.a, outline));
  }

  outCol.a *= u_alpha;
  if (outCol.a < 0.01) discard;
  fragColor = outCol;
}
`;

// === Dynamic Route Per-Segment & Long-Transfer Time Badges ===
export const ATLAS_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_corner;   // [0..1, 0..1]
layout(location = 1) in vec4 a_worldRect;// centerX, centerY, widthWorld, heightWorld
layout(location = 2) in vec4 a_uvRect;   // u0, v0, u1, v1
layout(location = 3) in vec4 a_opts;     // opacity, minZoom, screenScale, kind

uniform vec2 u_viewport;
uniform vec2 u_camPos;
uniform float u_camZoom;
uniform float u_fontScale;
uniform float u_layerAlpha;

out vec2 v_uv;
out float v_alpha;

void main() {
  float alpha = a_opts.x * u_layerAlpha;
  if (alpha < 0.01) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    v_alpha = 0.0;
    v_uv = vec2(0.0);
    return;
  }

  float semScale = u_fontScale * clamp(pow(1.0 / max(u_camZoom, 0.25), 0.45), 0.55, 1.85);
  vec2 size = a_worldRect.zw * semScale;
  vec2 world = a_worldRect.xy + (a_corner - 0.5) * size;

  vec2 screen = (world - u_camPos) * u_camZoom + u_viewport * 0.5;
  vec2 ndc = vec2((screen.x / u_viewport.x) * 2.0 - 1.0, 1.0 - (screen.y / u_viewport.y) * 2.0);
  gl_Position = vec4(ndc, 0.0, 1.0);

  v_uv = mix(a_uvRect.xy, a_uvRect.zw, a_corner);
  v_alpha = alpha;
}
`;

export const ATLAS_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
in float v_alpha;
uniform sampler2D u_atlas;
out vec4 fragColor;

void main() {
  vec4 tex = texture(u_atlas, v_uv);
  float a = tex.a * v_alpha;
  if (a < 0.01) discard;
  fragColor = vec4(tex.rgb, a);
}
`;
