import { BAYER_4X4_GLSL } from "../look/shaders.js";

// ============================================================================
// Isometric Hybrid Overlay Shaders (Pixelworld BakedImage RGBA8 + 16-bit depth)
// ============================================================================

export const ISO_LIGHT_VS = /* glsl */ `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_corner;
layout(location = 1) in vec4 a_posRad;   // (u, v, h, radiusXY)
layout(location = 2) in vec4 a_shape;    // (radiusH, strength, isShadow, coneAngle)
layout(location = 3) in vec4 a_color;    // (r, g, b, coneFocus)

uniform vec2 u_origin;
uniform vec2 u_size;

out vec4 v_posRad;
out vec4 v_shape;
out vec4 v_color;

void main() {
  float u = a_posRad.x;
  float v = a_posRad.y;
  float h = a_posRad.z;
  float rxy = a_posRad.w;
  float rh = a_shape.x;

  float cx = 16.0 * (u - v);
  float cy = 8.0 * (u + v) - 8.0 * h;
  float extX = 16.0 * rxy * 2.6 + 6.0;
  float extY = 8.0 * rxy * 2.6 + 8.0 * rh * 1.85 + 6.0;

  vec2 s = vec2(cx, cy) + a_corner * vec2(extX, extY);
  vec2 ndc = ((s - u_origin) / u_size) * 2.0 - 1.0;

  gl_Position = vec4(ndc, 0.0, 1.0);
  v_posRad = a_posRad;
  v_shape = a_shape;
  v_color = a_color;
}
`;

export const ISO_LIGHT_FS = /* glsl */ `#version 300 es
precision highp float;

uniform sampler2D u_baked;
uniform vec2 u_origin;
uniform float u_depthBase;

in vec4 v_posRad;
in vec4 v_shape;
in vec4 v_color;

out vec4 outColor;

void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  vec4 b = texelFetch(u_baked, px, 0);
  if (b.a < 0.5) discard;

  float d = u_depthBase + (b.g * 255.0 * 256.0 + b.b * 255.0) / 256.0;
  float sx = u_origin.x + float(px.x) + 0.5;
  float sy = u_origin.y + float(px.y) + 0.5;
  float ph = 0.75 * (d - sy / 8.0);
  float uvSum = d - ph / 3.0;
  float pu = 0.5 * (uvSum + sx / 16.0);
  float pv = 0.5 * (uvSum - sx / 16.0);

  vec3 delta = vec3(pu - v_posRad.x, pv - v_posRad.y, ph - v_posRad.z);
  float rxy = max(v_posRad.w, 0.01);
  float rh = max(v_shape.x, 0.01);

  if (v_shape.z > 0.5) {
    float d2 = (delta.x * delta.x + delta.y * delta.y) / (rxy * rxy);
    if (d2 > 2.6) discard;
    outColor = vec4(0.0, 0.0, 0.0, exp(-1.6 * d2) * v_shape.y * 0.34);
    return;
  }

  float d2 = (delta.x * delta.x + delta.y * delta.y) / (rxy * rxy) + (delta.z * delta.z) / (rh * rh);
  if (d2 > 3.2) discard;

  float coneWeight = 1.0;
  if (v_color.w > 0.01) {
    float ang = v_shape.w;
    vec2 dir = vec2(cos(ang), sin(ang));
    float len = length(delta.xy);
    if (len > 0.05) coneWeight = smoothstep(0.15, 0.85, dot(delta.xy / len, dir));
  }

  float g = exp(-1.85 * d2) * coneWeight * v_shape.y;
  if (g < 0.004) discard;
  outColor = vec4(v_color.rgb * g * 0.25, 0.0);
}
`;

export const ISO_VOL_VS = /* glsl */ `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_corner;
layout(location = 1) in vec4 a_pos;    // (sx, sy, depth, thickness)
layout(location = 2) in vec4 a_axes;   // (rx, ry, cosA, sinA)
layout(location = 3) in vec4 a_col;    // (r, g, b, opacity)

uniform vec2 u_origin;
uniform vec2 u_size;
uniform float u_snap;

out vec2 v_local;
out float v_depth;
out float v_thickness;
out vec4 v_col;

void main() {
  vec2 center = a_pos.xy;
  if (u_snap > 0.5) center = floor(center) + 0.5;

  vec2 local = a_corner * 3.0;
  vec2 scaled = vec2(local.x * a_axes.x, local.y * a_axes.y);
  vec2 rotated = vec2(scaled.x * a_axes.z - scaled.y * a_axes.w, scaled.x * a_axes.w + scaled.y * a_axes.z);
  vec2 ndc = ((center + rotated - u_origin) / u_size) * 2.0 - 1.0;

  gl_Position = vec4(ndc, 0.0, 1.0);
  v_local = local;
  v_depth = a_pos.z;
  v_thickness = max(a_pos.w, 0.08);
  v_col = a_col;
}
`;

export const ISO_VOL_FS = /* glsl */ `#version 300 es
precision highp float;

uniform sampler2D u_baked;
uniform vec2 u_bakedSize;
uniform vec2 u_volSize;
uniform float u_depthBase;
uniform float u_halfRes;

in vec2 v_local;
in float v_depth;
in float v_thickness;
in vec4 v_col;

out vec4 outColor;

float softDepthAt(ivec2 px, ivec2 maxPx) {
  vec4 b = texelFetch(u_baked, clamp(px, ivec2(0), maxPx), 0);
  if (b.a < 0.5) return 1.0;
  float sceneDepth = u_depthBase + (b.g * 255.0 * 256.0 + b.b * 255.0) / 256.0;
  return clamp((v_depth - sceneDepth + 0.25 * v_thickness) / v_thickness, 0.0, 1.0);
}

void main() {
  float r2 = dot(v_local, v_local);
  if (r2 > 9.0) discard;
  float g = exp(-0.5 * r2);

  ivec2 maxPx = ivec2(u_bakedSize) - ivec2(1);
  float soft = 1.0;
  if (u_halfRes > 0.5) {
    vec2 uv = gl_FragCoord.xy / u_volSize;
    ivec2 basePx = ivec2(floor(uv * u_bakedSize - 0.5));
    soft = 0.25 * (
      softDepthAt(basePx, maxPx) +
      softDepthAt(basePx + ivec2(1, 0), maxPx) +
      softDepthAt(basePx + ivec2(0, 1), maxPx) +
      softDepthAt(basePx + ivec2(1, 1), maxPx)
    );
  } else {
    soft = softDepthAt(ivec2(gl_FragCoord.xy), maxPx);
  }

  float a = g * v_col.a * soft;
  if (a < 0.005) discard;
  outColor = vec4(v_col.rgb * a, a);
}
`;

export const ISO_COMP_FS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;

uniform sampler2D u_baked;
uniform sampler2D u_palette;
uniform sampler2D u_lightTex;
uniform sampler2D u_volTex;

uniform vec2 u_canvasSize;
uniform vec2 u_tileSize;
uniform vec2 u_origin;
uniform vec2 u_pan;
uniform float u_zoom;
uniform int u_viewMode;   // 0=hybrid, 1=baked, 2=depth, 3=splats
uniform float u_quantize;
uniform float u_night;
uniform vec2 u_volEdge;    // volume opacity from x to y covers none to all (0, 1: as accumulated)
uniform vec2 u_volMax;     // the most a volume covers: smooth, quantized
uniform int u_shades;

out vec4 outColor;

${BAYER_4X4_GLSL}

vec3 paletteAt(int idx) {
  return texelFetch(u_palette, ivec2(clamp(idx, 0, 255), 0), 0).rgb;
}

void main() {
  vec2 canvasTop = vec2(gl_FragCoord.x, u_canvasSize.y - gl_FragCoord.y);
  vec2 center = u_canvasSize * 0.5 + u_pan;
  vec2 tileCoord = (canvasTop - center) / u_zoom + u_tileSize * 0.5;

  ivec2 px = ivec2(floor(tileCoord));
  vec3 bg = paletteAt(0);
  if (px.x < 0 || px.y < 0 || px.x >= int(u_tileSize.x) || px.y >= int(u_tileSize.y)) {
    outColor = vec4(bg, 1.0);
    return;
  }

  vec4 b = texelFetch(u_baked, px, 0);
  vec4 lt = texelFetch(u_lightTex, px, 0);
  vec4 vol = texture(u_volTex, (vec2(px) + 0.5) / u_tileSize);
  float bayer = bayerThreshold(px + ivec2(u_origin));

  if (u_viewMode == 2) {
    if (b.a < 0.5) { outColor = vec4(bg, 1.0); return; }
    float dLocal = (b.g * 255.0 * 256.0 + b.b * 255.0) / 256.0;
    outColor = vec4(mix(vec3(0.08, 0.14, 0.24), vec3(0.95, 0.85, 0.55), clamp(dLocal / 38.0, 0.0, 1.0)), 1.0);
    return;
  }

  if (u_viewMode == 3) {
    vec3 lightVis = lt.rgb * 2.8;
    vec3 shadowVis = vec3(0.18, 0.35, 0.65) * lt.a * 2.4;
    vec3 volCol = vol.a > 0.001 ? vol.rgb / vol.a : vec3(0.0);
    float va = u_quantize > 0.5 ? clamp(floor(vol.a * 4.0 + bayer) / 4.0, 0.0, 1.0) : vol.a;
    outColor = vec4(mix(vec3(0.04, 0.05, 0.08) + lightVis + shadowVis, volCol, va), 1.0);
    return;
  }

  int idx = int(floor(b.r * 255.0 + 0.5));
  vec3 baseCol = bg;

  if (b.a > 0.5 && idx > 0 && idx < 253) {
    int ramp = (idx - 1) / u_shades;
    int shade = (idx - 1) - ramp * u_shades;
    if (u_viewMode == 1) {
      baseCol = paletteAt(idx);
    } else {
      vec3 lightRGB = lt.rgb * 4.0;
      float lightLuma = dot(lightRGB, vec3(0.30, 0.59, 0.11));
      float cloudShadow = lt.a * 3.0;
      if (shade == 0) {
        baseCol = paletteAt(idx);
        if (lightLuma > 1.2) baseCol = mix(baseCol, paletteAt(1 + ramp * u_shades + 1), 0.35);
      } else {
        float net = lightLuma * 2.4 - cloudShadow * 1.9;
        int stepDelta = u_quantize > 0.5 ? int(floor(net + bayer)) : int(round(net));
        int newShade = clamp(shade + stepDelta, 1, u_shades - 1);
        baseCol = paletteAt(1 + ramp * u_shades + newShade);
        if (lightLuma > 0.05) {
          vec3 lampHue = lightRGB / max(lightLuma, 0.001);
          float tintAmt = clamp(lightLuma * (u_night > 0.5 ? 0.38 : 0.16), 0.0, 0.45);
          if (u_quantize > 0.5) tintAmt = floor(tintAmt * 4.0 + bayer) / 4.0;
          baseCol = mix(baseCol, clamp(baseCol * 0.55 + lampHue * 0.65, 0.0, 1.0), tintAmt);
        }
      }
    }
  } else if (b.a > 0.5) {
    baseCol = paletteAt(idx);
  }

  if (u_viewMode == 0 && vol.a > 0.004) {
    vec3 volCol = vol.rgb / max(vol.a, 0.001);
    float a = clamp((vol.a - u_volEdge.x) / (u_volEdge.y - u_volEdge.x), 0.0, u_volMax.x);
    if (u_quantize > 0.5) a = clamp(floor(a * 4.0 + bayer) / 4.0, 0.0, u_volMax.y);
    baseCol = mix(baseCol, volCol, a);
  }

  outColor = vec4(baseCol, 1.0);
}
`;

// ============================================================================
// 3D Perspective Hybrid Overlay Shaders (Linear 16-bit G-Buffer Depth)
// ============================================================================

export const PERSP_LIGHT_VS = /* glsl */ `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_corner;
layout(location = 1) in vec4 a_posRad;   // (wx, wy, wz, radiusXZ)
layout(location = 2) in vec4 a_shape;    // (radiusY, strength, isShadow, coneAngle)
layout(location = 3) in vec4 a_color;    // (r, g, b, coneFocus)

uniform mat4 u_view;
uniform mat4 u_proj;
uniform vec2 u_size;
uniform float u_focalY;

out vec4 v_posRad;
out vec4 v_shape;
out vec4 v_color;

void main() {
  vec4 vp = u_view * vec4(a_posRad.xyz, 1.0);
  float maxR = max(a_posRad.w, a_shape.x) * 1.9;
  if (-vp.z < -maxR) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  float vz = max(-vp.z, 0.35);
  float radPx = min((maxR * u_focalY) / vz, max(u_size.x, u_size.y));

  if (-vp.z <= maxR * 1.1) {
    gl_Position = vec4(a_corner, 0.0, 1.0);
  } else {
    vec4 clip = u_proj * vp;
    vec2 ndc = clip.xy / clip.w;
    gl_Position = vec4(ndc + a_corner * (radPx * 2.0 / u_size), 0.0, 1.0);
  }

  v_posRad = a_posRad;
  v_shape = a_shape;
  v_color = a_color;
}
`;

export const PERSP_LIGHT_FS = /* glsl */ `#version 300 es
precision highp float;

uniform sampler2D u_gbuf;
uniform mat4 u_invView;
uniform vec2 u_size;
uniform float u_tanHalfFov;
uniform float u_aspect;
uniform float u_farPlane;

in vec4 v_posRad;
in vec4 v_shape;
in vec4 v_color;

out vec4 outColor;

void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  vec4 g = texelFetch(u_gbuf, px, 0);
  if (g.a < 0.5) discard;

  float linZ = ((g.g * 255.0 * 256.0 + g.b * 255.0) / 65535.0) * u_farPlane;
  vec2 ndc = (gl_FragCoord.xy / u_size) * 2.0 - 1.0;
  vec3 viewPos = vec3(ndc.x * u_tanHalfFov * u_aspect, ndc.y * u_tanHalfFov, -1.0) * linZ;
  vec3 worldPos = (u_invView * vec4(viewPos, 1.0)).xyz;

  vec3 delta = worldPos - v_posRad.xyz;
  float rxz = max(v_posRad.w, 0.05);
  float ry = max(v_shape.x, 0.05);

  if (v_shape.z > 0.5) {
    float d2 = (delta.x * delta.x + delta.z * delta.z) / (rxz * rxz);
    if (d2 > 2.6) discard;
    outColor = vec4(0.0, 0.0, 0.0, exp(-1.6 * d2) * v_shape.y * 0.34);
    return;
  }

  float d2 = (delta.x * delta.x + delta.z * delta.z) / (rxz * rxz) + (delta.y * delta.y) / (ry * ry);
  if (d2 > 3.2) discard;

  float coneWeight = 1.0;
  if (v_color.w > 0.01) {
    float ang = v_shape.w;
    vec2 dir = vec2(cos(ang), sin(ang));
    float len = length(delta.xz);
    if (len > 0.05) coneWeight = smoothstep(0.15, 0.85, dot(delta.xz / len, dir));
  }

  float att = exp(-1.85 * d2) * coneWeight * v_shape.y;
  if (att < 0.004) discard;
  outColor = vec4(v_color.rgb * att * 0.25, 0.0);
}
`;

export const PERSP_VOL_VS = /* glsl */ `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_corner;
layout(location = 1) in vec4 a_pos;    // (ndcX, ndcY, viewZ, thickness)
layout(location = 2) in vec4 a_axes;   // (rxPx, ryPx, cosA, sinA)
layout(location = 3) in vec4 a_col;    // (r, g, b, opacity)

uniform vec2 u_size;
uniform float u_snap;

out vec2 v_local;
out float v_viewZ;
out float v_thickness;
out vec4 v_col;

void main() {
  vec2 centerPx = (a_pos.xy * 0.5 + 0.5) * u_size;
  if (u_snap > 0.5) centerPx = floor(centerPx) + 0.5;

  vec2 local = a_corner * 3.0;
  vec2 scaled = vec2(local.x * a_axes.x, local.y * a_axes.y);
  vec2 rotated = vec2(scaled.x * a_axes.z - scaled.y * a_axes.w, scaled.x * a_axes.w + scaled.y * a_axes.z);
  vec2 ndc = ((centerPx + rotated) / u_size) * 2.0 - 1.0;

  gl_Position = vec4(ndc, 0.0, 1.0);
  v_local = local;
  v_viewZ = a_pos.z;
  v_thickness = max(a_pos.w, 0.15);
  v_col = a_col;
}
`;

export const PERSP_VOL_FS = /* glsl */ `#version 300 es
precision highp float;

uniform sampler2D u_gbuf;
uniform vec2 u_gbufSize;
uniform vec2 u_volSize;
uniform float u_farPlane;
uniform float u_halfRes;

in vec2 v_local;
in float v_viewZ;
in float v_thickness;
in vec4 v_col;

out vec4 outColor;

float softDepthAt(ivec2 px, ivec2 maxPx) {
  vec4 g = texelFetch(u_gbuf, clamp(px, ivec2(0), maxPx), 0);
  if (g.a < 0.5) return 1.0;
  float sceneZ = ((g.g * 255.0 * 256.0 + g.b * 255.0) / 65535.0) * u_farPlane;
  return clamp((sceneZ - v_viewZ + 0.25 * v_thickness) / v_thickness, 0.0, 1.0);
}

void main() {
  float r2 = dot(v_local, v_local);
  if (r2 > 9.0) discard;
  float g = exp(-0.5 * r2);

  float nearFade = smoothstep(0.45, 2.4, v_viewZ);
  if (nearFade < 0.01) discard;

  ivec2 maxPx = ivec2(u_gbufSize) - ivec2(1);
  float soft = 1.0;
  if (u_halfRes > 0.5) {
    vec2 uv = gl_FragCoord.xy / u_volSize;
    ivec2 basePx = ivec2(floor(uv * u_gbufSize - 0.5));
    soft = 0.25 * (
      softDepthAt(basePx, maxPx) +
      softDepthAt(basePx + ivec2(1, 0), maxPx) +
      softDepthAt(basePx + ivec2(0, 1), maxPx) +
      softDepthAt(basePx + ivec2(1, 1), maxPx)
    );
  } else {
    soft = softDepthAt(ivec2(gl_FragCoord.xy), maxPx);
  }

  float a = g * v_col.a * soft * nearFade;
  if (a < 0.005) discard;
  outColor = vec4(v_col.rgb * a, a);
}
`;

export const PERSP_COMP_FS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;

uniform sampler2D u_gbuf;
uniform sampler2D u_palette;
uniform sampler2D u_lightTex;
uniform sampler2D u_volTex;

uniform vec2 u_gbufSize;
uniform float u_farPlane;
uniform int u_viewMode;   // 0=hybrid, 1=baked, 2=depth, 3=splats
uniform float u_quantize;
uniform float u_night;
uniform vec2 u_volEdge;    // volume opacity from x to y covers none to all (0, 1: as accumulated)
uniform vec2 u_volMax;     // the most a volume covers: smooth, quantized
uniform int u_shades;
uniform vec3 u_camForward;
uniform vec3 u_camUp;
uniform vec3 u_camRight;
uniform float u_tanHalfFov;
uniform float u_aspect;

layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outDepth;

${BAYER_4X4_GLSL}

vec3 paletteAt(int idx) {
  return texelFetch(u_palette, ivec2(clamp(idx, 0, 255), 0), 0).rgb;
}

float depthAt(ivec2 px, ivec2 maxPx) {
  vec4 g = texelFetch(u_gbuf, clamp(px, ivec2(0), maxPx), 0);
  if (g.a < 0.5) return u_farPlane;
  return ((g.g * 255.0 * 256.0 + g.b * 255.0) / 65535.0) * u_farPlane;
}

float starHash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

void main() {
  ivec2 maxPx = ivec2(u_gbufSize) - ivec2(1);
  ivec2 px = clamp(ivec2(gl_FragCoord.xy), ivec2(0), maxPx);
  float bayer = bayerThreshold(px);

  vec4 g = texelFetch(u_gbuf, px, 0);
  vec4 lt = texelFetch(u_lightTex, px, 0);
  vec4 vol = texture(u_volTex, (vec2(px) + 0.5) / u_gbufSize);
  float linZ = g.a > 0.5 ? ((g.g * 255.0 * 256.0 + g.b * 255.0) / 65535.0) * u_farPlane : u_farPlane;
  outDepth = vec4(clamp(linZ / u_farPlane, 0.0, 1.0), 0.0, 0.0, 1.0);

  if (u_viewMode == 2) {
    if (g.a < 0.5) { outColor = vec4(0.05, 0.07, 0.11, 1.0); return; }
    outColor = vec4(mix(vec3(0.08, 0.14, 0.24), vec3(0.95, 0.85, 0.55), clamp(1.0 - linZ / 42.0, 0.0, 1.0)), 1.0);
    return;
  }

  if (u_viewMode == 3) {
    vec3 lightVis = lt.rgb * 2.8;
    vec3 shadowVis = vec3(0.18, 0.35, 0.65) * lt.a * 2.4;
    vec3 volCol = vol.a > 0.001 ? vol.rgb / vol.a : vec3(0.0);
    float va = u_quantize > 0.5 ? clamp(floor(vol.a * 4.0 + bayer) / 4.0, 0.0, 1.0) : vol.a;
    outColor = vec4(mix(vec3(0.04, 0.05, 0.08) + lightVis + shadowVis, volCol, va), 1.0);
    return;
  }

  vec2 ndc = ((vec2(px) + 0.5) / u_gbufSize) * 2.0 - 1.0;
  vec3 rayDir = normalize(
    u_camForward +
    u_camRight * (ndc.x * u_tanHalfFov * u_aspect) +
    u_camUp * (ndc.y * u_tanHalfFov)
  );
  float skyT = clamp((clamp(rayDir.y, -0.25, 1.0) + 0.08) * 1.45, 0.0, 1.0);
  if (u_quantize > 0.5) skyT = floor(skyT * 6.0 + bayer) / 6.0;
  vec3 horizonCol = u_night > 0.5 ? vec3(0.12, 0.16, 0.28) : vec3(0.76, 0.84, 0.90);
  vec3 zenithCol  = u_night > 0.5 ? vec3(0.03, 0.04, 0.09) : vec3(0.28, 0.46, 0.72);
  vec3 skyCol = mix(horizonCol, zenithCol, skyT);

  if (u_night > 0.5 && g.a < 0.5 && rayDir.y > 0.01) {
    vec2 skyGrid = floor(vec2(atan(rayDir.z, rayDir.x) * 38.0, asin(clamp(rayDir.y, -1.0, 1.0)) * 38.0));
    if (starHash(skyGrid) > 0.978) {
      skyCol = mix(skyCol, vec3(0.95, 0.96, 1.0), smoothstep(0.01, 0.14, rayDir.y));
    }
  }

  vec3 baseCol = skyCol;
  int idx = int(floor(g.r * 255.0 + 0.5));

  if (g.a > 0.5 && idx > 0 && idx < 253) {
    int ramp = (idx - 1) / u_shades;
    int shade = (idx - 1) - ramp * u_shades;
    float outlineFade = 1.0 - smoothstep(14.0, 32.0, linZ);
    bool isEdge = false;
    if (outlineFade > 0.25) {
      float zR = depthAt(px + ivec2(1, 0), maxPx);
      float zL = depthAt(px + ivec2(-1, 0), maxPx);
      float zU = depthAt(px + ivec2(0, 1), maxPx);
      float zD = depthAt(px + ivec2(0, -1), maxPx);
      float maxJump = max(max(zR - linZ, zL - linZ), max(zU - linZ, zD - linZ));
      if (maxJump > max(0.55, linZ * 0.045)) isEdge = true;
    }

    if (u_viewMode == 1) {
      baseCol = paletteAt(isEdge ? (1 + ramp * u_shades) : idx);
    } else if (isEdge) {
      baseCol = paletteAt(1 + ramp * u_shades);
    } else {
      vec3 lightRGB = lt.rgb * 4.0;
      float lightLuma = dot(lightRGB, vec3(0.30, 0.59, 0.11));
      float cloudShadow = lt.a * 3.0;
      float net = lightLuma * 2.4 - cloudShadow * 1.9;
      int stepDelta = u_quantize > 0.5 ? int(floor(net + bayer)) : int(round(net));
      int newShade = clamp(shade + stepDelta, 1, u_shades - 1);
      baseCol = paletteAt(1 + ramp * u_shades + newShade);
      if (lightLuma > 0.05) {
        vec3 lampHue = lightRGB / max(lightLuma, 0.001);
        float tintAmt = clamp(lightLuma * (u_night > 0.5 ? 0.38 : 0.16), 0.0, 0.45);
        if (u_quantize > 0.5) tintAmt = floor(tintAmt * 4.0 + bayer) / 4.0;
        baseCol = mix(baseCol, clamp(baseCol * 0.55 + lampHue * 0.65, 0.0, 1.0), tintAmt);
      }
    }

    float haze = smoothstep(20.0, 56.0, linZ) * 0.65;
    if (u_quantize > 0.5) haze = floor(haze * 4.0 + bayer) / 4.0;
    baseCol = mix(baseCol, horizonCol, haze);
  }

  if (u_viewMode == 0 && vol.a > 0.004) {
    vec3 volCol = vol.rgb / max(vol.a, 0.001);
    float a = clamp((vol.a - u_volEdge.x) / (u_volEdge.y - u_volEdge.x), 0.0, u_volMax.x);
    if (u_quantize > 0.5) a = clamp(floor(a * 4.0 + bayer) / 4.0, 0.0, u_volMax.y);
    baseCol = mix(baseCol, volCol, a);
  }

  outColor = vec4(baseCol, 1.0);
}
`;

// ============================================================================
// Composed 24-bit Depth Isometric Frame Shaders (Pixelworld Compositor Hook)
// ============================================================================

export const COMPOSED_ISO_LIGHT_VS = /* glsl */ `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_corner;
layout(location = 1) in vec4 a_posRad;   // (u, v, h, radiusXY)
layout(location = 2) in vec4 a_shape;    // (radiusH, strength, isShadow, coneAngle)
layout(location = 3) in vec4 a_color;    // (r, g, b, coneFocus)

uniform vec2 u_origin;      // art grid origin: absolute art px of light texel (0, 0) = floor(view origin)
uniform vec2 u_artSize;     // art grid size in art px
uniform vec3 u_projX;       // forward projection row for sx
uniform vec3 u_projY;       // forward projection row for sy

out vec4 v_posRad;
out vec4 v_shape;
out vec4 v_color;

void main() {
  vec3 uvh = a_posRad.xyz;
  float rxy = a_posRad.w;
  float rh = a_shape.x;

  float cx = dot(u_projX, uvh);
  float cy = dot(u_projY, uvh);
  float extX = (abs(u_projX.x) + abs(u_projX.y)) * rxy * 1.9 + abs(u_projX.z) * rh * 1.9 + 6.0;
  float extY = (abs(u_projY.x) + abs(u_projY.y)) * rxy * 1.9 + abs(u_projY.z) * rh * 1.9 + 6.0;

  vec2 s = vec2(cx, cy) + a_corner * vec2(extX, extY);
  vec2 ndc = ((s - u_origin) / u_artSize) * 2.0 - 1.0;

  gl_Position = vec4(ndc, 0.0, 1.0);
  v_posRad = a_posRad;
  v_shape = a_shape;
  v_color = a_color;
}
`;

export const COMPOSED_ISO_LIGHT_FS = /* glsl */ `#version 300 es
precision highp float;

uniform sampler2D u_frame;     // R=paletteIdx, GBA=24-bit depth (top-down canvas rows)
uniform vec2 u_canvasSize;
uniform vec2 u_origin;         // art grid origin (whole art px), shared with the VS
uniform vec2 u_viewOrigin;     // exact (fractional) view origin in absolute art px
uniform float u_zoom;
uniform vec2 u_depthRange;
uniform mat3 u_invProj;        // column-major inverse: (sx, sy, depth) -> (u, v, h)

in vec4 v_posRad;
in vec4 v_shape;
in vec4 v_color;

out vec4 outColor;

void main() {
  // Each light texel is one absolute art pixel; read the frame at that art pixel's centre
  // (clamped, so art pixels cut by the canvas edge read their visible part)
  vec2 art = u_origin + floor(gl_FragCoord.xy);
  ivec2 framePx = ivec2(floor((art + 0.5 - u_viewOrigin) * u_zoom));
  vec4 f = texelFetch(u_frame, clamp(framePx, ivec2(0), ivec2(u_canvasSize) - ivec2(1)), 0);
  if (f.r < 0.002) discard;

  float e = dot(floor(f.gba * 255.0 + 0.5), vec3(65536.0, 256.0, 1.0));
  float z = e / 16777215.0;
  float d = u_depthRange.x + (1.0 - z) * (u_depthRange.y - u_depthRange.x);
  vec3 worldPos = u_invProj * vec3(art + 0.5, d);

  vec3 delta = worldPos - v_posRad.xyz;
  float rxy = max(v_posRad.w, 0.01);
  float rh = max(v_shape.x, 0.01);

  if (v_shape.z > 0.5) {
    float d2 = (delta.x * delta.x + delta.y * delta.y) / (rxy * rxy);
    if (d2 > 2.6) discard;
    outColor = vec4(0.0, 0.0, 0.0, exp(-1.6 * d2) * v_shape.y * 0.34);
    return;
  }

  float d2 = (delta.x * delta.x + delta.y * delta.y) / (rxy * rxy) + (delta.z * delta.z) / (rh * rh);
  if (d2 > 3.2) discard;

  float coneWeight = 1.0;
  if (v_color.w > 0.01) {
    float ang = v_shape.w;
    vec2 dir = vec2(cos(ang), sin(ang));
    float len = length(delta.xy);
    if (len > 0.05) coneWeight = smoothstep(0.15, 0.85, dot(delta.xy / len, dir));
  }

  float g = exp(-1.85 * d2) * coneWeight * v_shape.y;
  if (g < 0.004) discard;
  outColor = vec4(v_color.rgb * g * 0.25, 0.0);
}
`;

export const COMPOSED_ISO_VOL_FS = /* glsl */ `#version 300 es
precision highp float;

uniform sampler2D u_frame;
uniform vec2 u_canvasSize;
uniform vec2 u_volSize;
uniform vec2 u_size;           // art grid size, shared with the VS
uniform vec2 u_origin;         // art grid origin (whole art px), shared with the VS
uniform vec2 u_viewOrigin;     // exact (fractional) view origin in absolute art px
uniform float u_zoom;
uniform vec2 u_depthRange;
uniform float u_halfRes;

in vec2 v_local;
in float v_depth;
in float v_thickness;
in vec4 v_col;

out vec4 outColor;

// Soft occlusion against the frame at grid art pixel a (read at the art pixel's centre)
float softDepthAt(vec2 a) {
  ivec2 px = ivec2(floor((u_origin + a + 0.5 - u_viewOrigin) * u_zoom));
  vec4 f = texelFetch(u_frame, clamp(px, ivec2(0), ivec2(u_canvasSize) - ivec2(1)), 0);
  if (f.r < 0.002) return 1.0;
  float e = dot(floor(f.gba * 255.0 + 0.5), vec3(65536.0, 256.0, 1.0));
  float z = e / 16777215.0;
  float sceneDepth = u_depthRange.x + (1.0 - z) * (u_depthRange.y - u_depthRange.x);
  return clamp((v_depth - sceneDepth + 0.25 * v_thickness) / v_thickness, 0.0, 1.0);
}

void main() {
  float r2 = dot(v_local, v_local);
  if (r2 > 9.0) discard;
  float g = exp(-0.5 * r2);

  vec2 gridPos = gl_FragCoord.xy / u_volSize * u_size;
  float soft = 1.0;
  if (u_halfRes > 0.5) {
    // Average the 2x2 art pixels this half-res texel covers
    vec2 a = floor(gridPos - 0.5);
    soft = 0.25 * (
      softDepthAt(a) +
      softDepthAt(a + vec2(1.0, 0.0)) +
      softDepthAt(a + vec2(0.0, 1.0)) +
      softDepthAt(a + vec2(1.0, 1.0))
    );
  } else {
    soft = softDepthAt(floor(gridPos));
  }

  float a = g * v_col.a * soft;
  if (a < 0.005) discard;
  outColor = vec4(v_col.rgb * a, a);
}
`;

export const COMPOSED_ISO_COMP_FS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;

uniform sampler2D u_frame;     // top-down canvas rows: R=paletteIdx, GBA=24-bit depth (last 2 bits: page)
uniform sampler2D u_color;     // bottom-up canvas rows: resolved color (host tints included)
uniform sampler2D u_palette;   // 256 x N palette LUT
uniform sampler2D u_lightTex;  // art-res light accumulation
uniform sampler2D u_volTex;    // half-art-res volumetric accumulation

uniform vec2 u_canvasSize;
uniform vec2 u_artSize;        // art grid size of u_lightTex / u_volTex
uniform vec2 u_origin;         // art grid origin (whole art px)
uniform vec2 u_viewOrigin;     // exact (fractional) view origin in absolute art px
uniform float u_zoom;
uniform int u_lutRow;
uniform int u_entityRow;       // palette row for pixels whose page includes 1
uniform int u_shades;
uniform int u_viewMode;        // 0=hybrid, 1=baked, 2=depth, 3=splats
uniform float u_quantize;
uniform float u_night;
uniform vec2 u_volEdge;    // volume opacity from x to y covers none to all (0, 1: as accumulated)
uniform vec2 u_volMax;     // the most a volume covers: smooth, quantized

out vec4 outColor;

${BAYER_4X4_GLSL}

vec3 paletteAt(int idx, int row) {
  return texelFetch(u_palette, ivec2(clamp(idx, 0, 255), row), 0).rgb;
}

void main() {
  ivec2 fc = ivec2(gl_FragCoord.xy);
  ivec2 q = ivec2(fc.x, int(u_canvasSize.y) - 1 - fc.y);
  vec4 f = texelFetch(u_frame, q, 0);
  vec3 baseCol = texelFetch(u_color, fc, 0).rgb;

  // Same art pixel the host uses for this canvas pixel: floor(origin + q / zoom)
  vec2 gridPos = u_viewOrigin - u_origin + (vec2(q) + 0.5) / u_zoom;
  ivec2 artPx = ivec2(u_origin) + ivec2(floor(gridPos));
  ivec2 lightPx = clamp(ivec2(floor(gridPos)), ivec2(0), ivec2(u_artSize) - ivec2(1));
  vec4 lt = texelFetch(u_lightTex, lightPx, 0);
  vec4 vol = texture(u_volTex, gridPos / u_artSize);
  float bayer = bayerThreshold(artPx);

  if (u_viewMode == 2) {
    if (f.r < 0.002) { outColor = vec4(baseCol, 1.0); return; }
    float e = dot(floor(f.gba * 255.0 + 0.5), vec3(65536.0, 256.0, 1.0));
    float z = 1.0 - e / 16777215.0;
    outColor = vec4(mix(vec3(0.08, 0.14, 0.24), vec3(0.95, 0.85, 0.55), clamp(z, 0.0, 1.0)), 1.0);
    return;
  }

  if (u_viewMode == 3) {
    vec3 lightVis = lt.rgb * 2.8;
    vec3 shadowVis = vec3(0.18, 0.35, 0.65) * lt.a * 2.4;
    vec3 volCol = vol.a > 0.001 ? vol.rgb / vol.a : vec3(0.0);
    float va = u_quantize > 0.5 ? clamp(floor(vol.a * 4.0 + bayer) / 4.0, 0.0, 1.0) : vol.a;
    outColor = vec4(mix(vec3(0.04, 0.05, 0.08) + lightVis + shadowVis, volCol, va), 1.0);
    return;
  }

  int idx = int(floor(f.r * 255.0 + 0.5));
  int page = int(floor(f.a * 255.0 + 0.5)) & 3;
  int row = (page & 1) == 1 ? u_entityRow : u_lutRow;
  if (u_viewMode == 0 && idx > 0 && idx < 253) {
    vec3 lightRGB = lt.rgb * 4.0;
    float lightLuma = dot(lightRGB, vec3(0.30, 0.59, 0.11));
    float cloudShadow = lt.a * 3.0;
    if (lightLuma > 0.01 || cloudShadow > 0.01) {
      int ramp = (idx - 1) / u_shades;
      int shade = (idx - 1) - ramp * u_shades;
      // Move by the palette step rather than replacing the color, so host tints over it survive
      vec3 own = paletteAt(idx, row);
      if (shade == 0) {
        if (lightLuma > 1.2) baseCol += 0.35 * (paletteAt(1 + ramp * u_shades + 1, row) - own);
      } else {
        float net = lightLuma * 2.4 - cloudShadow * 1.9;
        int stepDelta = u_quantize > 0.5 ? int(floor(net + bayer)) : int(round(net));
        int newShade = clamp(shade + stepDelta, 1, u_shades - 1);
        baseCol = clamp(baseCol + paletteAt(1 + ramp * u_shades + newShade, row) - own, 0.0, 1.0);
        if (lightLuma > 0.05) {
          vec3 lampHue = lightRGB / max(lightLuma, 0.001);
          float tintAmt = clamp(lightLuma * (u_night > 0.5 ? 0.38 : 0.16), 0.0, 0.45);
          if (u_quantize > 0.5) tintAmt = floor(tintAmt * 4.0 + bayer) / 4.0;
          baseCol = mix(baseCol, clamp(baseCol * 0.55 + lampHue * 0.65, 0.0, 1.0), tintAmt);
        }
      }
    }
  }

  if (u_viewMode == 0 && vol.a > 0.004) {
    vec3 volCol = vol.rgb / max(vol.a, 0.001);
    float a = clamp((vol.a - u_volEdge.x) / (u_volEdge.y - u_volEdge.x), 0.0, u_volMax.x);
    if (u_quantize > 0.5) a = clamp(floor(a * 4.0 + bayer) / 4.0, 0.0, u_volMax.y);
    baseCol = mix(baseCol, volCol, a);
  }

  outColor = vec4(baseCol, 1.0);
}
`;

