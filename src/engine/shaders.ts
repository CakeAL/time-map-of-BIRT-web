// Pure WebGL2 GLSL 300 es Shaders for Time Map of BIRT
// Zero redrawn fake tracks/circles/bitmaps:
// - Direct Stencil highlight of original Rust-tessellated BJMINI.ai GPU vectors (baseMesh & timesMesh)
// - In-place local-scale vector zoom of clicked stations (exact circle OR 6-lobe suburban flower!)
// - 0-GC Instanced SDF Live Trains + Premultiplied-Alpha Suburban Train Micro-Badges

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

  // Exact BJMINI.ai OCG 95 architectural Beijing 田字格 (1.0 pt neutral stroke)
  float pxPerWorld = u_camZoom;
  float majorStep = 41.987738;
  vec2 originMajor = vec2(21.132665, 0.0);
  vec2 originMinor = originMajor + vec2(majorStep * 0.5);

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

  vec3 gridCol = mix(vec3(0.0, 0.0, 0.0), vec3(0.82, 0.89, 1.0), u_dark);
  float majorAlpha = mix(0.024, 0.065, u_dark);
  float minorAlpha = mix(0.012, 0.032, u_dark);

  float alpha = max(majorCov * majorAlpha, minorCov * minorAlpha) * u_showGrid;
  fragColor = vec4(mix(bg, gridCol, alpha), 1.0);
}
`;

// === Pre-Triangulated Vector Map Mesh (BMG1: 1 Draw Call, GPU Dark Mode, In-Place Station Scale!) ===
export const MESH_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_posNorm; // u16 normalized [0..1]
layout(location = 1) in vec4 a_rgba;    // r, g, b normalized [0..1], flags

uniform vec2 u_worldSize;
uniform vec2 u_meshOffset;
uniform vec2 u_viewport;
uniform vec2 u_camPos;
uniform float u_camZoom;
uniform float u_dark;
uniform float u_isTimesLayer;
uniform vec2 u_localCenter;
uniform float u_localScale;

out vec4 v_color;
out vec2 v_localRel;
flat out float v_cls;

void main() {
  vec2 world = a_posNorm * u_worldSize + u_meshOffset;
  if (u_localScale > 1.001) {
    world = u_localCenter + (world - u_localCenter) * u_localScale;
  }
  v_localRel = world - u_localCenter;

  vec2 screen = (world - u_camPos) * u_camZoom + u_viewport * 0.5;
  vec2 ndc = vec2((screen.x / u_viewport.x) * 2.0 - 1.0, 1.0 - (screen.y / u_viewport.y) * 2.0);
  gl_Position = vec4(ndc, 0.0, 1.0);

  int rawFlags = int(floor(a_rgba.a * 255.0 + 0.5));
  int cls = rawFlags & 7;
  v_cls = float(cls);
  float baseAlpha = float((rawFlags >> 3) & 31) / 31.0;

  vec3 lightRgb = a_rgba.rgb;
  vec3 darkRgb = lightRgb;
  float lum = dot(lightRgb, vec3(0.299, 0.587, 0.114));

  if (u_isTimesLayer > 0.5) {
    // High-contrast Dark Mode tuned for OCG 101 quatrefoils, 6-lobe suburban shields & scalloped seals:
    // White / pastel shield fills -> deep tinted navy slate; digits & colored outlines -> vivid luminous tint (>9:1 contrast!)
    if (cls == 1 || lum > 0.70) {
      darkRgb = mix(vec3(0.088, 0.128, 0.215), lightRgb * 0.28, 0.36);
    } else if (cls == 2) {
      darkRgb = vec3(0.96, 0.98, 1.0);
    } else if (cls == 3) {
      darkRgb = vec3(0.78, 0.84, 0.94);
    } else {
      vec3 lifted = clamp(lightRgb * 1.32 + vec3(0.10, 0.12, 0.16), 0.0, 1.0);
      darkRgb = mix(lifted, vec3(1.0), 0.42);
    }
  } else {
    if (cls == 1) {
      darkRgb = vec3(0.052, 0.074, 0.125);
    } else if (cls == 2) {
      darkRgb = vec3(0.94, 0.96, 1.0);
    } else if (cls == 3) {
      darkRgb = vec3(0.66, 0.72, 0.83);
    } else if (cls == 4) {
      darkRgb = vec3(1.0, 0.54, 0.54);
    } else {
      float maxC = max(lightRgb.r, max(lightRgb.g, lightRgb.b));
      float minC = min(lightRgb.r, min(lightRgb.g, lightRgb.b));
      float sat = maxC > 0.01 ? (maxC - minC) / maxC : 0.0;
      if (lum > 0.74 && sat < 0.45) {
        darkRgb = mix(vec3(0.14, 0.19, 0.30), lightRgb * 0.42, 0.55);
      } else {
        float lift = smoothstep(0.45, 0.04, lum) * 0.32;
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
in vec2 v_localRel;
flat in float v_cls;

uniform float u_opacity;
uniform float u_camZoom;
uniform float u_clipRadius;
uniform float u_clipShape; // 0.0 = circle, 1.0 = exact 6-lobe smooth railway/suburban flower
uniform float u_textOnly;  // 1.0 = only ink/muted/railway text glyphs (cls 2, 3, 4)

out vec4 fragColor;

void main() {
  if (u_textOnly > 0.5 && v_cls < 1.5) discard;
  float a = v_color.a * u_opacity;
  if (u_clipRadius > 0.0) {
    float rBound = u_clipRadius;
    if (u_clipShape > 0.5) {
      float ang = atan(v_localRel.y, v_localRel.x);
      rBound = u_clipRadius * (0.91 + 0.09 * cos(6.0 * ang));
    }
    float d = length(v_localRel) - rBound;
    float aa = 0.85 / max(u_camZoom, 0.25);
    a *= 1.0 - smoothstep(-aa, aa, d);
  }
  if (a < 0.005) discard;
  fragColor = vec4(v_color.rgb, a);
}
`;

// === Route Track Corridor Stencil Mask (writes stencil bit 0x01 ONLY — zero fake redrawn lines!) ===
export const STENCIL_TRACK_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_corner;     // [-1..1, -1..1]
layout(location = 1) in vec2 a_p0;
layout(location = 2) in vec2 a_p1;
layout(location = 3) in float a_halfW;
layout(location = 4) in float a_edgeState; // 1 = active route, 0 = inactive

uniform vec2 u_viewport;
uniform vec2 u_camPos;
uniform float u_camZoom;

out vec2 v_local;
out float v_segLen;
out float v_halfW;

void main() {
  if (a_edgeState < 0.5) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    return;
  }

  vec2 d = a_p1 - a_p0;
  float len = max(length(d), 0.001);
  vec2 dir = d / len;
  vec2 nrm = vec2(-dir.y, dir.x);

  float pad = a_halfW + 0.6;
  float along = a_corner.x < 0.0 ? -pad : len + pad;
  float across = a_corner.y * pad;
  vec2 world = a_p0 + dir * along + nrm * across;

  vec2 screen = (world - u_camPos) * u_camZoom + u_viewport * 0.5;
  vec2 ndc = vec2((screen.x / u_viewport.x) * 2.0 - 1.0, 1.0 - (screen.y / u_viewport.y) * 2.0);
  gl_Position = vec4(ndc, 0.0, 1.0);

  v_local = vec2(along, across);
  v_segLen = len;
  v_halfW = a_halfW;
}
`;

export const STENCIL_TRACK_FRAG = `#version 300 es
precision highp float;
in vec2 v_local;
in float v_segLen;
in float v_halfW;
out vec4 fragColor;

void main() {
  float clampedX = clamp(v_local.x, 0.0, v_segLen);
  float dist = length(vec2(v_local.x - clampedX, v_local.y));
  if (dist > v_halfW) discard;
  fragColor = vec4(1.0);
}
`;

// === Tight Circular / 6-Lobe Flower Stencil Stamper (reveals original .ai stations & OCG 101 shields!) ===
export const STENCIL_CIRCLE_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_corner;  // [-1..1, -1..1]
layout(location = 1) in vec4 a_disc;    // cx, cy, radius, shape (0=circle, 1=6-lobe flower)

uniform vec2 u_viewport;
uniform vec2 u_camPos;
uniform float u_camZoom;

out vec2 v_local;
out float v_radius;
out float v_shape;

void main() {
  float r = a_disc.z;
  vec2 world = a_disc.xy + a_corner * r;
  vec2 screen = (world - u_camPos) * u_camZoom + u_viewport * 0.5;
  vec2 ndc = vec2((screen.x / u_viewport.x) * 2.0 - 1.0, 1.0 - (screen.y / u_viewport.y) * 2.0);
  gl_Position = vec4(ndc, 0.0, 1.0);

  v_local = a_corner * r;
  v_radius = r;
  v_shape = a_disc.w;
}
`;

export const STENCIL_CIRCLE_FRAG = `#version 300 es
precision highp float;
in vec2 v_local;
in float v_radius;
in float v_shape;
out vec4 fragColor;

void main() {
  float rBound = v_radius;
  if (v_shape > 1.5) {
    // Exact BJMINI.ai 4-lobe quatrefoil time shield (tips at 0/90/180/270°, waist ~0.78*R at 30-45°)
    vec2 q = abs(v_local);
    if (q.y > q.x) q = q.yx;
    float ang = atan(q.y, q.x);
    rBound = v_radius * (0.785 + 0.215 * pow(max(0.0, cos(ang * 2.0)), 1.6));
  } else if (v_shape > 0.5) {
    float ang = atan(v_local.y, v_local.x);
    rBound = v_radius * (0.91 + 0.09 * cos(6.0 * ang));
  }
  if (length(v_local) > rBound) discard;
  fragColor = vec4(1.0);
}
`;

// === Tight Axis-Aligned Rectangle Stencil Stamper (reveals route station labels ONLY via Bit 0x04) ===
export const STENCIL_RECT_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_corner; // [-1..1, -1..1]
layout(location = 1) in vec4 a_rect;   // cx, cy, halfW, halfH

uniform vec2 u_viewport;
uniform vec2 u_camPos;
uniform float u_camZoom;

void main() {
  vec2 world = a_rect.xy + a_corner * a_rect.zw;
  vec2 screen = (world - u_camPos) * u_camZoom + u_viewport * 0.5;
  vec2 ndc = vec2((screen.x / u_viewport.x) * 2.0 - 1.0, 1.0 - (screen.y / u_viewport.y) * 2.0);
  gl_Position = vec4(ndc, 0.0, 1.0);
}
`;

export const STENCIL_RECT_FRAG = `#version 300 es
precision highp float;
out vec4 fragColor;
void main() {
  fragColor = vec4(1.0);
}
`;

// === Pure M3 Expressive Expanding Sonar Pulse (no fake solid circle over station center!) ===
export const PULSE_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_corner; // [-1..1, -1..1]

uniform vec2 u_viewport;
uniform vec2 u_camPos;
uniform float u_camZoom;
uniform vec2 u_center;
uniform float u_radius;

out vec2 v_uv;

void main() {
  float extent = u_radius * 3.8;
  vec2 world = u_center + a_corner * extent;
  vec2 screen = (world - u_camPos) * u_camZoom + u_viewport * 0.5;
  vec2 ndc = vec2((screen.x / u_viewport.x) * 2.0 - 1.0, 1.0 - (screen.y / u_viewport.y) * 2.0);
  gl_Position = vec4(ndc, 0.0, 1.0);
  v_uv = a_corner * extent;
}
`;

export const PULSE_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;

uniform float u_radius;
uniform float u_pulseAge; // seconds since click (0..2.4s)
uniform float u_camZoom;
uniform float u_dark;
uniform vec3 u_color;

out vec4 fragColor;

void main() {
  float aa = 1.0 / max(u_camZoom, 0.25);
  float dist = length(v_uv);
  float r = u_radius;
  float alpha = 0.0;

  // Two continuous staggered M3 Expressive decelerating sonar waves in the station's exact theme color
  float cycle = u_pulseAge * 0.54;
  for (int i = 0; i < 2; i++) {
    float t = fract(cycle + float(i) * 0.5);
    float ease = 1.0 - pow(1.0 - t, 3.0);
    float ringR = mix(r * 0.96, r * 3.35, ease);
    float ringW = mix(r * 0.15, r * 0.06, ease);
    float ring = 1.0 - smoothstep(0.0, aa * 1.8, abs(dist - ringR) - ringW);
    alpha = max(alpha, ring * (1.0 - t) * (1.0 - t) * 0.76);
  }

  // Subtle ambient halo hugging just outside the popped original station vector
  float haloD = abs(dist - r * 1.24) - r * 0.09;
  float halo = (1.0 - smoothstep(0.0, aa * 1.8, haloD)) * 0.32;
  alpha = max(alpha, halo);

  if (alpha < 0.008) discard;
  // Pure station line theme color (already dark-mode lifted on CPU via lineColorMap.dark)
  fragColor = vec4(u_color, alpha);
}
`;

// === Instanced Analytical SDF Live Trains (0-GC, Full-route vs Short-turn 区间车 vs Express 大站快车) ===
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
  bool isThrough   = mod(floor(v_flags / 16.0), 2.0) > 0.5;

  vec4 outCol = vec4(0.0);

  if (isHighlight) {
    float p = fract(u_time * 0.9);
    float ringD = abs(d - mix(1.0, v_halfLen * 0.95, p)) - 1.1;
    float ringA = (1.0 - smoothstep(0.0, aa * 1.8, ringD)) * (1.0 - p) * 0.88;
    outCol = vec4(vec3(1.0, 0.78, 0.16), ringA);
  } else if (isExpress) {
    float auraD = d - 1.25;
    float auraA = (1.0 - smoothstep(0.0, aa * 2.2, auraD)) * (0.34 + 0.12 * sin(u_time * 5.0));
    outCol = vec4(vec3(0.18, 0.74, 1.0), auraA);
  } else if (isThrough) {
    // Line 9 theme color (#A9C421 light / #BDD83B dark) aura for 房-9跨线车 (Fangshan orange body + Line 9 lime rim!)
    float auraD = d - 1.15;
    float auraA = (1.0 - smoothstep(0.0, aa * 2.2, auraD)) * 0.42;
    vec3 l9Col = mix(vec3(0.663, 0.769, 0.129), vec3(0.741, 0.847, 0.231), u_dark);
    outCol = vec4(l9Col, auraA);
  }

  float rimThickness = (isExpress || isThrough) ? 1.15 : 0.9;
  float outline = 1.0 - smoothstep(rimThickness - aa, rimThickness + aa, d);
  float body = 1.0 - smoothstep(0.0 - aa, 0.0 + aa, d);

  if (outline > 0.01) {
    vec3 l9Rim = mix(vec3(0.663, 0.769, 0.129), vec3(0.741, 0.847, 0.231), u_dark);
    vec3 rimCol = isHighlight
      ? vec3(1.0, 0.84, 0.22)
      : isExpress
        ? vec3(0.22, 0.78, 1.0)
        : isThrough
          ? l9Rim
          : mix(vec3(1.0), vec3(0.05, 0.08, 0.14), u_dark);

    vec3 bodyCol = v_color;

    if (isShortTurn && !isExpress) {
      // Full sleek hollow interior + vivid line-colored directional nose dot inside the front!
      float innerD = d + v_halfWid * 0.42;
      float innerMask = 1.0 - smoothstep(-aa * 0.6, aa * 0.6, innerD);
      vec3 innerFill = mix(vec3(0.99, 0.995, 1.0), vec3(0.09, 0.13, 0.22), u_dark);
      bodyCol = mix(bodyCol, innerFill, innerMask * 0.96);

      float noseD = length(v_local - vec2(bodyHalf + v_halfWid * 0.04, 0.0)) - v_halfWid * 0.36;
      float nose = 1.0 - smoothstep(-aa * 0.6, aa * 0.6, noseD);
      bodyCol = mix(bodyCol, v_color, nose);
    } else {
      if (isExpress) {
        float ay = abs(v_local.y);
        float inY = step(ay, v_halfWid * 0.68);
        float c1 = abs((v_local.x - v_halfWid * 0.18) + ay * 0.72) - v_halfWid * 0.16;
        float c2 = abs((v_local.x + v_halfWid * 0.56) + ay * 0.72) - v_halfWid * 0.16;
        float chev = (1.0 - smoothstep(-aa * 0.7, aa * 0.7, min(c1, c2))) * inY;
        bodyCol = mix(bodyCol, vec3(1.0, 0.99, 0.92), chev * 0.95);
      }

      float noseD = length(v_local - vec2(bodyHalf + v_halfWid * 0.28, 0.0)) - v_halfWid * 0.34;
      float nose = 1.0 - smoothstep(-aa * 0.6, aa * 0.6, noseD);
      bodyCol = mix(bodyCol, vec3(1.0, 0.98, 0.86), nose * (isStopped ? 0.65 : 0.98));
    }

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

// === Live Suburban Train Number Micro-Pills (S101, S288, S501, S601...) — Premultiplied Alpha ===
export const ATLAS_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_corner;   // [0..1, 0..1]
layout(location = 1) in vec4 a_worldRect;// centerX, centerY, widthWorld, heightWorld
layout(location = 2) in vec4 a_uvRect;   // u0, v0, u1, v1
layout(location = 3) in vec4 a_opts;     // opacity, minZoom, screenScale, kind

uniform vec2 u_viewport;
uniform vec2 u_camPos;
uniform float u_camZoom;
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
    : clamp(pow(1.0 / max(u_camZoom, 0.25), 0.45), 0.55, 1.85);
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
  // Unpremultiply so zero black/gray bilinear fringe ever appears around crisp pills
  vec3 rgb = tex.a > 0.004 ? tex.rgb / tex.a : tex.rgb;
  fragColor = vec4(rgb, a);
}
`;
