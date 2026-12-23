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

  // Exact BJMINI.ai OCG 95 architectural Beijing 田字格 (measured directly from source/BJMINI.ai!)
  // OCG 95 uses world-space 1.0 pt stroke width, pure neutral black at 0.02 (major) & 0.01 (minor),
  // with physically accurate area-coverage attenuation when zoomed out so lines stay crisp at every zoom!
  float pxPerWorld = u_camZoom;
  float majorStep = 41.987738;
  vec2 originMajor = vec2(21.132665, 0.0);
  vec2 originMinor = originMajor + vec2(majorStep * 0.5);

  // World-space 1.0 pt line width -> half-width in CSS pixels, with box-filter coverage when < 1px
  float strokePx = max(1.0, 1.0 * pxPerWorld);
  float halfPx = strokePx * 0.5;
  float coverage = clamp(pxPerWorld, 0.15, 1.0);

  vec2 wMajor = world - originMajor;
  vec2 gMajor = abs(fract(wMajor / majorStep + 0.5) - 0.5) * majorStep * pxPerWorld;
  float dMajor = min(gMajor.x, gMajor.y);
  float majorCov = (1.0 - smoothstep(halfPx - 0.5, halfPx + 0.5, dMajor)) * coverage;

  vec2 wMinor = world - originMinor;
  vec2 gMinor = abs(fract(wMinor / majorStep + 0.5) - 0.5) * majorStep * pxPerWorld;
  float dMinor = min(gMinor.x, gMinor.y);
  float minorCov = (1.0 - smoothstep(halfPx - 0.5, halfPx + 0.5, dMinor)) * coverage;

  // Light Mode: exact OCG 95 pure neutral black (major ~2.4%, minor ~1.2% -> crisp RGB 249 / 252 on white)
  // Dark Mode: subtle cool slate-white grid (major ~6.5%, minor ~3.2%)
  vec3 gridCol = mix(vec3(0.0, 0.0, 0.0), vec3(0.82, 0.89, 1.0), u_dark);
  float majorAlpha = mix(0.024, 0.065, u_dark);
  float minorAlpha = mix(0.012, 0.032, u_dark);

  // Combine major + minor faithfully (matching OCG 95 layered masks)
  float alpha = max(majorCov * majorAlpha, minorCov * minorAlpha) * u_showGrid;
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
uniform float u_isTimesLayer;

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
  float lum = dot(lightRgb, vec3(0.299, 0.587, 0.114));

  if (u_isTimesLayer > 0.5) {
    // High-contrast Dark Mode specifically tuned for OCG 101 quatrefoil shields & scalloped time badges:
    // Pastel/white shield fills -> deep indigo-tinted slate; line-colored digits -> bright crisp tint (>8:1 contrast!)
    if (cls == 1 || lum > 0.72) {
      darkRgb = mix(vec3(0.095, 0.135, 0.225), lightRgb * 0.26, 0.42);
    } else if (cls == 2) {
      darkRgb = vec3(0.95, 0.97, 1.0);
    } else if (cls == 3) {
      darkRgb = vec3(0.76, 0.82, 0.92);
    } else {
      // Vivid high-luminance digits on dark shields (preserves exact line hue!)
      darkRgb = mix(lightRgb, vec3(1.0), 0.56);
    }
  } else {
    if (cls == 1) {
      // Paper white -> deep navy-slate
      darkRgb = vec3(0.052, 0.074, 0.125);
    } else if (cls == 2) {
      // Ink black -> crisp off-white
      darkRgb = vec3(0.935, 0.955, 1.0);
    } else if (cls == 3) {
      // Muted gray (English subtitles) -> readable cool silver
      darkRgb = vec3(0.64, 0.70, 0.80);
    } else if (cls == 4) {
      // Dark crimson railway hub text -> high-contrast coral-red
      darkRgb = vec3(1.0, 0.52, 0.52);
    } else {
      // Chromatic AI metro/rail colors & shortcut pills:
      // Keep light-pastel shortcut badge fills dark enough OR bright enough for their inner ink text,
      // and lift very dark lines (#00009B, #59009B, #912324) for crisp legibility on dark navy.
      float maxC = max(lightRgb.r, max(lightRgb.g, lightRgb.b));
      float minC = min(lightRgb.r, min(lightRgb.g, lightRgb.b));
      float sat = maxC > 0.01 ? (maxC - minC) / maxC : 0.0;
      if (lum > 0.74 && sat < 0.45) {
        // Pastel pill backgrounds (e.g. shortcut pills like 军事博物馆 15-2, 蒲黄榆 5):
        // Deepen softly so dark-mode white text or lifted colored text remains razor-sharp!
        darkRgb = mix(vec3(0.14, 0.19, 0.30), lightRgb * 0.42, 0.55);
      } else {
        float lift = smoothstep(0.45, 0.04, lum) * 0.30;
        darkRgb = clamp(lightRgb + vec3(lift * 0.85, lift * 0.92, lift * 1.08), 0.0, 1.0);
      }
    }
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

// === Route Stencil Spotlight & Subtle Flow Shimmer (u_pass: 0=stencil mask, 1=subtle flow shimmer) ===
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
uniform float u_maskExpand; // >0 for stencil corridor pass, 0 for subtle shimmer pass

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

  float halfW = a_meta.x * 0.56 + u_maskExpand;
  float pad = halfW + 2.4 + 1.5 / max(u_camZoom, 0.25);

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
uniform float u_pass; // 0.0 = stencil spotlight mask, 1.0 = subtle animated flow shimmer on original track

out vec4 fragColor;

void main() {
  float clampedX = clamp(v_local.x, 0.0, v_segLen);
  float dist = length(vec2(v_local.x - clampedX, v_local.y));
  float aa = 1.05 / max(u_camZoom, 0.25);

  if (u_pass < 0.5) {
    // Pass 0: Clean subtle paper casing underneath entire active route
    float haloW = v_halfW + 1.45;
    float a = 1.0 - smoothstep(haloW - aa, haloW + aa, dist);
    if (a < 0.01) discard;
    vec3 haloRgb = mix(vec3(1.0, 1.0, 1.0), vec3(0.052, 0.074, 0.125), u_dark);
    fragColor = vec4(haloRgb, a * 0.95);
    return;
  }

  // Pass 1: Crisp authentic BJMINI.ai line-colored track (1:1 original width & hue, zero muddy shimmer!)
  float a = 1.0 - smoothstep(v_halfW - aa, v_halfW + aa, dist);
  if (a < 0.01) discard;
  // Suburban double-stripe style when v_style == 2
  vec3 col = v_color;
  if (abs(v_style - 2.0) < 0.5) {
    float stripe = step(0.5, fract(v_local.x / 18.0));
    float inner = 1.0 - smoothstep(v_halfW * 0.48 - aa, v_halfW * 0.48 + aa, abs(v_local.y));
    col = mix(col, mix(vec3(1.0), vec3(0.08, 0.12, 0.20), u_dark), inner * stripe);
  }
  fragColor = vec4(col, a);
}
`;

// === Route Label/Station Spotlight Stencil Mask (reveals original .ai station circles & station names!) ===
export const MASK_RECT_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_corner;   // [-1..1, -1..1]
layout(location = 1) in vec4 a_box;      // cx, cy, halfW, halfH

uniform vec2 u_viewport;
uniform vec2 u_camPos;
uniform float u_camZoom;

out vec2 v_local;
out vec2 v_half;

void main() {
  vec2 world = a_box.xy + a_corner * a_box.zw;
  vec2 screen = (world - u_camPos) * u_camZoom + u_viewport * 0.5;
  vec2 ndc = vec2((screen.x / u_viewport.x) * 2.0 - 1.0, 1.0 - (screen.y / u_viewport.y) * 2.0);
  gl_Position = vec4(ndc, 0.0, 1.0);
  v_local = a_corner * a_box.zw;
  v_half = a_box.zw;
}
`;

export const MASK_RECT_FRAG = `#version 300 es
precision highp float;
in vec2 v_local;
in vec2 v_half;
out vec4 fragColor;
void main() {
  // Rounded rectangle SDF so station & label spotlight zones have soft rounded silhouettes
  float r = min(v_half.x, v_half.y) * 0.65;
  vec2 q = abs(v_local) - (v_half - vec2(r));
  float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
  if (d > 0.0) discard;
  fragColor = vec4(1.0);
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
  float flags = a_style.w;
  bool isHighlight = mod(floor(flags / 4.0), 2.0) > 0.5;
  bool isExpress   = mod(floor(flags / 8.0), 2.0) > 0.5;
  float halfLen = (isExpress ? 6.5 : 5.6) * sc;
  float halfWid = (isExpress ? 2.95 : 2.7) * sc;
  float pad = isHighlight ? halfLen * 2.2 : halfLen * 1.55;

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
  bool isExpress   = mod(floor(v_flags / 8.0), 2.0) > 0.5;

  vec4 outCol = vec4(0.0);

  if (isHighlight) {
    float p = fract(u_time * 0.9);
    float ringD = abs(d - mix(1.0, v_halfLen * 0.95, p)) - 1.1;
    float ringA = (1.0 - smoothstep(0.0, aa * 1.8, ringD)) * (1.0 - p) * 0.88;
    outCol = vec4(vec3(1.0, 0.78, 0.16), ringA);
  } else if (isExpress) {
    // Subtle pulsing sky-blue express aura so 大站快车 stands out across the whole map!
    float auraD = d - 1.25;
    float auraA = (1.0 - smoothstep(0.0, aa * 2.2, auraD)) * (0.34 + 0.12 * sin(u_time * 5.0));
    outCol = vec4(vec3(0.18, 0.74, 1.0), auraA);
  }

  float rimThickness = isExpress ? 1.15 : 0.9;
  float outline = 1.0 - smoothstep(rimThickness - aa, rimThickness + aa, d);
  float body = 1.0 - smoothstep(0.0 - aa, 0.0 + aa, d);

  if (outline > 0.01) {
    vec3 rimCol = isHighlight
      ? vec3(1.0, 0.84, 0.22)
      : isExpress
        ? vec3(0.22, 0.78, 1.0)
        : mix(vec3(1.0), vec3(0.05, 0.08, 0.14), u_dark);

    vec3 bodyCol = v_color;

    // Distinct hollow interior for Short-Turn (区间车), except pure Express keeps bold body + chevrons
    if (isShortTurn && !isExpress) {
      float innerD = d + v_halfWid * 0.42;
      float innerMask = 1.0 - smoothstep(-aa * 0.6, aa * 0.6, innerD);
      vec3 innerFill = mix(vec3(0.99, 0.995, 1.0), vec3(0.10, 0.14, 0.22), u_dark);
      bodyCol = mix(bodyCol, innerFill, innerMask * 0.92);
    }

    // Analytical SDF double forward chevrons (>>) inside Express (大站快车) capsule!
    if (isExpress) {
      float ay = abs(v_local.y);
      float inY = step(ay, v_halfWid * 0.68);
      float c1 = abs((v_local.x - v_halfWid * 0.18) + ay * 0.72) - v_halfWid * 0.16;
      float c2 = abs((v_local.x + v_halfWid * 0.56) + ay * 0.72) - v_halfWid * 0.16;
      float chev = (1.0 - smoothstep(-aa * 0.7, aa * 0.7, min(c1, c2))) * inY;
      bodyCol = mix(bodyCol, vec3(1.0, 0.99, 0.92), chev * 0.95);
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

  float semScale = a_opts.z < 0.5
    ? 1.0
    : u_fontScale * clamp(pow(1.0 / max(u_camZoom, 0.25), 0.45), 0.55, 1.85);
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
