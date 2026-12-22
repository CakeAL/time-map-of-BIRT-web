// Pure WebGL2 GLSL 300 es Shaders for Procedural Data-Driven BIRT Time Map
// 5 Draw Calls: Grid -> SDF Tracks -> SDF Stations/Pulses -> SDF Live Trains -> Label/Shield Atlas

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
  // Light: crisp off-white paper matching BJMINI.ai; Dark: low-glare deep navy-slate
  vec3 bgLight = vec3(0.973, 0.978, 0.990);
  vec3 bgDark  = vec3(0.055, 0.075, 0.122);
  vec3 bg = mix(bgLight, bgDark, u_dark);

  if (u_showGrid < 0.01) {
    fragColor = vec4(bg, 1.0);
    return;
  }

  vec2 screenPx = (v_ndc * 0.5 + 0.5) * u_viewport;
  screenPx.y = u_viewport.y - screenPx.y;
  vec2 world = u_camPos + (screenPx - u_viewport * 0.5) / u_camZoom;

  // Architectural Beijing "田字格" (major 120pt, minor 40pt)
  float pxPerWorld = u_camZoom;
  float majorStep = 120.0;
  float minorStep = 40.0;

  vec2 gMajor = abs(fract(world / majorStep + 0.5) - 0.5) * majorStep * pxPerWorld;
  float dMajor = min(gMajor.x, gMajor.y);
  float majorLine = 1.0 - smoothstep(0.5, 1.35, dMajor);

  vec2 gMinor = abs(fract(world / minorStep + 0.5) - 0.5) * minorStep * pxPerWorld;
  float dMinor = min(gMinor.x, gMinor.y);
  float minorFade = smoothstep(0.35, 0.95, u_camZoom);
  float minorLine = (1.0 - smoothstep(0.35, 1.1, dMinor)) * minorFade * 0.45;

  vec3 gridLight = vec3(0.84, 0.87, 0.92);
  vec3 gridDark  = vec3(0.14, 0.19, 0.29);
  vec3 gridCol = mix(gridLight, gridDark, u_dark);

  float alpha = clamp(max(majorLine * 0.65, minorLine * 0.55), 0.0, 1.0) * u_showGrid;
  fragColor = vec4(mix(bg, gridCol, alpha), 1.0);
}
`;

// === DC 2: Analytical SDF Instanced Tracks ===
// Per-instance attributes:
//   a_p0 (vec2), a_p1 (vec2), a_colorLight (vec3), a_colorDark (vec3),
//   a_meta (vec4: width, styleId, edgeId, isSuburban)
// styleId: 0=metro, 1=metro_express, 2=suburban_double, 3=airport, 4=tram, 5=virtual_dash
export const TRACK_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_corner;      // [-1..1, -1..1]
layout(location = 1) in vec2 a_p0;
layout(location = 2) in vec2 a_p1;
layout(location = 3) in vec3 a_colorLight;
layout(location = 4) in vec3 a_colorDark;
layout(location = 5) in vec4 a_meta;        // width, styleId, edgeId, isSuburban
layout(location = 6) in float a_edgeState;  // 0=normal, 1=highlighted, -1=dimmed, -2=hidden

uniform vec2 u_viewport;
uniform vec2 u_camPos;
uniform float u_camZoom;
uniform float u_dark;

out vec2 v_local;      // x along segment [0..segLen], y perpendicular
out float v_segLen;
out float v_halfW;
out float v_style;
out float v_state;
out vec3 v_color;

void main() {
  if (a_edgeState < -1.5) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    return;
  }

  vec2 d = a_p1 - a_p0;
  float len = max(length(d), 0.001);
  vec2 dir = d / len;
  vec2 nrm = vec2(-dir.y, dir.x);

  // Subtle zoom-adaptive thickness so overview never turns thin/aliased
  float zoomBoost = clamp(pow(1.0 / max(u_camZoom, 0.25), 0.22), 0.85, 1.55);
  float stateBoost = a_edgeState > 0.5 ? 1.38 : 1.0;
  float halfW = a_meta.x * 0.5 * zoomBoost * stateBoost;
  float pad = halfW + 2.8 / max(u_camZoom, 0.25);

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
  v_state = a_edgeState;
  v_color = mix(a_colorLight, a_colorDark, u_dark);
}
`;

export const TRACK_FRAG = `#version 300 es
precision highp float;
in vec2 v_local;
in float v_segLen;
in float v_halfW;
in float v_style;
in float v_state;
in vec3 v_color;

uniform float u_camZoom;
uniform float u_dark;
uniform float u_time;

out vec4 fragColor;

void main() {
  float clampedX = clamp(v_local.x, 0.0, v_segLen);
  float dist = length(vec2(v_local.x - clampedX, v_local.y));
  float aa = 1.15 / max(u_camZoom, 0.25);

  vec3 haloCol = mix(vec3(0.985, 0.99, 1.0), vec3(0.055, 0.075, 0.122), u_dark);
  float opacity = v_state < -0.5 ? 0.15 : 1.0;

  // Virtual transfer dashed connector
  if (v_style > 4.5) {
    float dashPeriod = 5.5;
    float dashPhase = fract((v_local.x - u_time * 8.0) / dashPeriod);
    float inDash = smoothstep(0.08, 0.16, dashPhase) * (1.0 - smoothstep(0.55, 0.63, dashPhase));
    float a = (1.0 - smoothstep(v_halfW - aa, v_halfW + aa, dist)) * inDash * opacity;
    if (a < 0.01) discard;
    fragColor = vec4(v_color, a);
    return;
  }

  // Outer subtle halo for clean overpass separation (faithful to BJMINI.ai 4.5/6pt white under-stroke)
  float haloW = v_halfW + 1.15;
  float haloAlpha = 1.0 - smoothstep(haloW - aa, haloW + aa, dist);
  float coreAlpha = 1.0 - smoothstep(v_halfW - aa, v_halfW + aa, dist);
  if (haloAlpha < 0.01) discard;

  vec3 col = v_color;

  // Style 2: Beijing Suburban Railway double-rail alternating pattern (matches 图一图例)
  if (v_style > 1.5 && v_style < 2.5) {
    float innerW = v_halfW * 0.42;
    float innerMask = 1.0 - smoothstep(innerW - aa * 0.7, innerW + aa * 0.7, abs(v_local.y));
    float stripe = step(0.5, fract(v_local.x / 10.0));
    vec3 innerCol = mix(vec3(0.96, 0.97, 0.99), vec3(0.14, 0.17, 0.24), u_dark);
    col = mix(col, innerCol, innerMask * mix(0.28, 0.92, stripe));
  }
  // Style 1: Express corridor subtle pale center line (e.g. Line 6)
  else if (v_style > 0.5 && v_style < 1.5) {
    float innerW = v_halfW * 0.30;
    float innerMask = 1.0 - smoothstep(innerW - aa * 0.7, innerW + aa * 0.7, abs(v_local.y));
    col = mix(col, mix(col, vec3(1.0), 0.65), innerMask);
  }

  // Active route flowing highlight shimmer
  if (v_state > 0.5) {
    float wave = 0.5 + 0.5 * sin(v_local.x * 0.16 - u_time * 4.5);
    col = mix(col, vec3(1.0), wave * 0.24);
  }

  vec3 finalRgb = mix(haloCol, col, coreAlpha);
  float finalAlpha = haloAlpha * opacity;
  fragColor = vec4(finalRgb, finalAlpha);
}
`;

// === DC 3: Analytical SDF Stations (all Figure 1 symbols + M3 click spring & pulse) ===
// symbolId: 0=metro_normal, 1=metro_transfer, 2=metro_long_transfer, 3=metro_near_railway, 4=suburban
export const STATION_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_corner;       // [-1..1, -1..1]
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

  float zoomBoost = clamp(pow(1.0 / max(u_camZoom, 0.25), 0.20), 0.88, 1.45);
  float baseR = a_meta.x * zoomBoost * a_dyn.x;
  float extent = a_dyn.z >= 0.0 ? baseR * 3.6 : baseR * 1.45;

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

float sdHexagon(vec2 p, float r) {
  const vec3 k = vec3(-0.866025404, 0.5, 0.577350269);
  p = abs(p);
  p -= 2.0 * min(dot(k.xy, p), 0.0) * k.xy;
  p -= vec2(clamp(p.x, -k.z * r, k.z * r), r);
  return length(p) * sign(p.y);
}

void main() {
  float aa = 1.05 / max(u_camZoom, 0.25);
  float r = v_radius;
  float dCircle = length(v_uv) - r;

  vec3 fillCore = mix(vec3(1.0), vec3(0.09, 0.12, 0.18), u_dark);
  vec3 strokeInk = mix(vec3(0.08, 0.11, 0.18), vec3(0.92, 0.95, 1.0), u_dark);
  vec3 haloCol = mix(vec3(1.0), vec3(0.055, 0.075, 0.122), u_dark);

  vec4 outCol = vec4(0.0);

  // M3 expanding ripple pulse rings when selected / clicked
  if (v_pulse >= 0.0) {
    float p1 = fract(v_pulse);
    float r1 = mix(r * 1.0, r * 3.3, 1.0 - pow(1.0 - p1, 3.0));
    float ring1 = 1.0 - smoothstep(0.0, aa * 2.2, abs(length(v_uv) - r1) - r * 0.12);
    float alpha1 = ring1 * (1.0 - p1) * 0.65;

    float p2 = fract(v_pulse + 0.45);
    float r2 = mix(r * 1.0, r * 2.9, 1.0 - pow(1.0 - p2, 3.0));
    float ring2 = 1.0 - smoothstep(0.0, aa * 2.0, abs(length(v_uv) - r2) - r * 0.09);
    float alpha2 = ring2 * (1.0 - p2) * 0.45;

    vec3 pulseRgb = mix(vec3(0.24, 0.48, 0.92), vec3(0.48, 0.72, 1.0), u_dark);
    float pa = clamp(max(alpha1, alpha2), 0.0, 1.0);
    outCol = vec4(pulseRgb, pa);
  }

  // Symbol 3 & 4: Hexagon (near railway / suburban station — exact Figure 1 legend)
  if (v_symbol > 2.5) {
    float dh = sdHexagon(v_uv, r * 0.92);
    float outer = 1.0 - smoothstep(r * 0.22 - aa, r * 0.22 + aa, dh);
    float stroke = 1.0 - smoothstep(0.0 - aa, 0.0 + aa, dh);
    float inner = 1.0 - smoothstep(-r * 0.26 - aa, -r * 0.26 + aa, dh);
    vec3 rimCol = v_symbol > 3.5 ? strokeInk : v_color;
    vec3 rgb = mix(haloCol, rimCol, stroke);
    rgb = mix(rgb, fillCore, inner);
    if (v_symbol > 3.5) {
      // Inner subtle dot for suburban railway hexagon
      float dotM = 1.0 - smoothstep(r * 0.26 - aa, r * 0.26 + aa, length(v_uv));
      rgb = mix(rgb, v_color, dotM);
    }
    if (outer > 0.01) {
      outCol = vec4(mix(outCol.rgb, rgb, outer), max(outCol.a, outer * v_opacity));
    }
  }
  // Symbol 1 & 2: Transfer Hub / Long-Transfer Hub (iconic BJMINI.ai dark ring + twin blue arrows)
  else if (v_symbol > 0.5) {
    float outer = 1.0 - smoothstep(r * 0.22 - aa, r * 0.22 + aa, dCircle);
    float border = 1.0 - smoothstep(0.0 - aa, 0.0 + aa, dCircle);
    float inner = 1.0 - smoothstep(-r * 0.20 - aa, -r * 0.20 + aa, dCircle);

    vec3 rimCol = v_symbol > 1.5
      ? mix(vec3(0.84, 0.44, 0.08), vec3(0.98, 0.66, 0.25), u_dark) // Long-transfer amber accent ring
      : strokeInk;
    vec3 rgb = mix(haloCol, rimCol, border);
    rgb = mix(rgb, fillCore, inner);

    // Iconic twin blue circular transfer arcs (#5A92D6 from BJMINI.ai MC10!)
    float rad = length(v_uv);
    float arcBand = 1.0 - smoothstep(r * 0.12 - aa * 0.6, r * 0.12 + aa * 0.6, abs(rad - r * 0.48));
    float ang = atan(v_uv.y, v_uv.x);
    float gap = smoothstep(0.28, 0.42, abs(sin(ang)));
    vec3 xferBlue = mix(vec3(0.353, 0.573, 0.839), vec3(0.49, 0.72, 0.98), u_dark);
    rgb = mix(rgb, xferBlue, arcBand * gap * inner);

    if (outer > 0.01) {
      outCol = vec4(mix(outCol.rgb, rgb, outer), max(outCol.a, outer * v_opacity));
    }
  }
  // Symbol 0: Standard metro station (white core + line-colored ring + outer halo)
  else {
    float outer = 1.0 - smoothstep(r * 0.24 - aa, r * 0.24 + aa, dCircle);
    float border = 1.0 - smoothstep(0.0 - aa, 0.0 + aa, dCircle);
    float inner = 1.0 - smoothstep(-r * 0.34 - aa, -r * 0.34 + aa, dCircle);
    vec3 rgb = mix(haloCol, v_color, border);
    rgb = mix(rgb, fillCore, inner);
    if (outer > 0.01) {
      outCol = vec4(mix(outCol.rgb, rgb, outer), max(outCol.a, outer * v_opacity));
    }
  }

  if (outCol.a < 0.01) discard;
  fragColor = outCol;
}
`;

// === DC 4: Instanced Analytical SDF Live Trains (0-GC, Full-route vs Short-turn 区间车) ===
export const TRAIN_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_corner;   // [-1..1, -1..1]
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

  float zoomBoost = clamp(pow(1.0 / max(u_camZoom, 0.25), 0.30), 0.78, 1.75);
  float sc = a_pose.w * zoomBoost;
  float halfLen = 6.2 * sc;
  float halfWid = 3.0 * sc;
  float flags = a_style.w;
  bool isHighlight = mod(floor(flags / 4.0), 2.0) > 0.5;
  float pad = isHighlight ? halfLen * 2.1 : halfLen * 1.45;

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
  float aa = 0.9 / max(u_camZoom, 0.25);
  float bodyHalf = max(0.1, v_halfLen - v_halfWid);
  float cx = clamp(v_local.x, -bodyHalf, bodyHalf);
  float d = length(vec2(v_local.x - cx, v_local.y)) - v_halfWid;

  bool isShortTurn = mod(floor(v_flags), 2.0) > 0.5;
  bool isStopped   = mod(floor(v_flags / 2.0), 2.0) > 0.5;
  bool isHighlight = mod(floor(v_flags / 4.0), 2.0) > 0.5;

  vec4 outCol = vec4(0.0);

  // Highlight / Tracked train golden pulsing halo
  if (isHighlight) {
    float p = fract(u_time * 0.9);
    float ringD = abs(d - mix(1.0, v_halfLen * 0.95, p)) - 1.1;
    float ringA = (1.0 - smoothstep(0.0, aa * 1.8, ringD)) * (1.0 - p) * 0.85;
    outCol = vec4(vec3(1.0, 0.78, 0.16), ringA);
  }

  float outline = 1.0 - smoothstep(0.95 - aa, 0.95 + aa, d);
  float body = 1.0 - smoothstep(0.0 - aa, 0.0 + aa, d);

  if (outline > 0.01) {
    vec3 rimCol = isHighlight
      ? vec3(1.0, 0.84, 0.22)
      : mix(vec3(1.0), vec3(0.06, 0.09, 0.15), u_dark);

    vec3 bodyCol = v_color;

    // Distinct visual design for Short-Turn (区间车): crisp hollow/light interior band + colored shell!
    if (isShortTurn) {
      float innerD = d + v_halfWid * 0.42;
      float innerMask = 1.0 - smoothstep(-aa * 0.6, aa * 0.6, innerD);
      vec3 innerFill = mix(vec3(0.98, 0.99, 1.0), vec3(0.12, 0.16, 0.24), u_dark);
      bodyCol = mix(bodyCol, innerFill, innerMask * 0.92);
    }

    // Directional bright headlight near nose (+X)
    float noseD = length(v_local - vec2(bodyHalf + v_halfWid * 0.28, 0.0)) - v_halfWid * 0.34;
    float nose = 1.0 - smoothstep(-aa * 0.6, aa * 0.6, noseD);
    bodyCol = mix(bodyCol, vec3(1.0, 0.98, 0.88), nose * (isStopped ? 0.55 : 0.95));

    // Gentle breathing shimmer when stopped right at station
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

// === DC 5: High-DPI Packed Atlas Quads (Station Labels, Hexagon Interval Time Shields, Route Badges) ===
export const ATLAS_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_corner;   // [0..1, 0..1]
layout(location = 1) in vec4 a_worldRect;// centerX, centerY, widthWorld, heightWorld
layout(location = 2) in vec4 a_uvRect;   // u0, v0, u1, v1
layout(location = 3) in vec4 a_opts;     // opacity, minZoom, screenAnchoredScale, kind (0=text, 1=badge/hex)

uniform vec2 u_viewport;
uniform vec2 u_camPos;
uniform float u_camZoom;
uniform float u_fontScale;
uniform float u_layerAlpha;

out vec2 v_uv;
out float v_alpha;
out float v_kind;

void main() {
  float lod = smoothstep(a_opts.y - 0.14, a_opts.y + 0.16, u_camZoom);
  float alpha = a_opts.x * lod * u_layerAlpha;
  if (alpha < 0.01) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    v_alpha = 0.0;
    v_uv = vec2(0.0);
    v_kind = a_opts.w;
    return;
  }

  // Non-linear semantic zoom scaling: readable at overview, crisp & non-bloated close up
  float semScale = a_opts.z > 0.5
    ? u_fontScale * clamp(pow(1.0 / max(u_camZoom, 0.25), 0.42), 0.55, 1.85)
    : 1.0;

  vec2 size = a_worldRect.zw * semScale;
  vec2 world = a_worldRect.xy + (a_corner - 0.5) * size;

  vec2 screen = (world - u_camPos) * u_camZoom + u_viewport * 0.5;
  vec2 ndc = vec2((screen.x / u_viewport.x) * 2.0 - 1.0, 1.0 - (screen.y / u_viewport.y) * 2.0);
  gl_Position = vec4(ndc, 0.0, 1.0);

  v_uv = mix(a_uvRect.xy, a_uvRect.zw, a_corner);
  v_alpha = alpha;
  v_kind = a_opts.w;
}
`;

export const ATLAS_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
in float v_alpha;
in float v_kind;

uniform sampler2D u_atlas;
uniform float u_dark;

out vec4 fragColor;

void main() {
  vec4 tex = texture(u_atlas, v_uv);
  if (v_kind < 0.5) {
    // Text stored as: R = halo mask, G = glyph ink mask, A = combined alpha
    float halo = tex.r;
    float ink = tex.g;
    vec3 haloRgb = mix(vec3(0.973, 0.978, 0.990), vec3(0.055, 0.075, 0.122), u_dark);
    vec3 inkRgb  = mix(vec3(0.09, 0.12, 0.19), vec3(0.92, 0.95, 1.0), u_dark);
    float a = max(halo * 0.92, ink) * v_alpha;
    if (a < 0.01) discard;
    vec3 rgb = mix(haloRgb, inkRgb, ink);
    fragColor = vec4(rgb, a);
  } else {
    // Pre-styled RGBA badge / hexagon shield (interval time or route segment badge)
    float a = tex.a * v_alpha;
    if (a < 0.01) discard;
    // Slight brightness balance in dark mode for crisp readability
    vec3 rgb = mix(tex.rgb, mix(tex.rgb, vec3(0.96, 0.98, 1.0), 0.08), u_dark);
    fragColor = vec4(rgb, a);
  }
}
`;
