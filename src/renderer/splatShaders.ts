import { BAYER_4X4_GLSL, OKLAB_PALETTE_GLSL } from "../look/shaders.js";

/**
 * Full-scene 3D Gaussian Splat vertex shader:
 * - Reads 16-float splat records from RGBA32F texture (4 texels per splat, 512 splats/row)
 * - Runs per-splat GPU procedural animation (Bob, Wind, Flicker, Drift)
 * - Projects symmetric 3x3 covariance to 2D screen conic via Perspective or Ortho Jacobian
 * - Optional pixel-center snapping to suppress subpixel shimmer during camera motion
 */
export const FULL_SPLAT_VS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;

layout(location = 0) in vec2 a_corner;
layout(location = 1) in int a_index;

uniform highp sampler2D u_splatTex;
uniform int u_splatsPerRow;
uniform mat4 u_view;
uniform mat4 u_proj;
uniform vec2 u_viewport;
uniform float u_focalY;
uniform float u_ortho;
uniform float u_near;
uniform float u_far;
uniform float u_time;
uniform float u_dilate;
uniform float u_snap;
uniform float u_maxRadiusPx;

out vec2 v_offset;
out vec3 v_conic;
out vec4 v_color;
out float v_normDepth;
flat out float v_matId;
flat out float v_noDepth;
flat out float v_noOutline;

void main() {
  int row = a_index / u_splatsPerRow;
  int col = (a_index - row * u_splatsPerRow) * 4;

  vec4 t0 = texelFetch(u_splatTex, ivec2(col,     row), 0); // x, y, z, opacity
  vec4 t1 = texelFetch(u_splatTex, ivec2(col + 1, row), 0); // c00, c01, c02, packedRGB
  vec4 t2 = texelFetch(u_splatTex, ivec2(col + 2, row), 0); // c11, c12, c22, packedMeta
  vec4 t3 = texelFetch(u_splatTex, ivec2(col + 3, row), 0); // phase, speed, range, extra

  vec3 pos = t0.xyz;
  float opacity = t0.w;
  if (opacity <= 0.001) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  // Unpack metadata: anim (4b) | flags (6b) | materialId (12b)
  int meta = int(t2.w + 0.5);
  int anim = meta & 15;
  int flags = (meta >> 4) & 63;
  int matId = (meta >> 10) & 4095;

  // Per-splat GPU procedural animation (zero CPU update cost!)
  float phase = t3.x;
  float speed = t3.y;
  float range = t3.z;
  float extra = t3.w;
  float animBright = 1.0;

  if (anim == 1) {
    // Bob (gentle sinusoidal float)
    pos.y += range * sin(u_time * speed + phase);
  } else if (anim == 2) {
    // Wind sway
    pos.x += range * sin(u_time * speed + pos.y * 1.1 + pos.z * 0.7 + phase);
    pos.z += range * 0.6 * cos(u_time * speed * 0.85 + pos.x * 0.9 + phase);
  } else if (anim == 3) {
    // Flicker (flames, lanterns)
    float w = sin(u_time * speed + phase) * cos(u_time * speed * 0.63 + phase * 1.7);
    pos.y += range * 0.5 * w;
    animBright = 0.88 + 0.22 * w;
  } else if (anim == 4) {
    // Looping horizontal wind drift
    float span = max(extra, 1.0);
    float d = mod(phase + u_time * speed, span);
    pos.x += d - 0.5 * span;
    pos.y += range * sin(u_time * 0.8 + phase);
  }

  vec4 cam = u_view * vec4(pos, 1.0);
  float viewZ = -cam.z;
  if (viewZ <= u_near || viewZ >= u_far) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  // Reconstruct symmetric 3x3 world covariance matrix
  mat3 cov = mat3(
    t1.x, t1.y, t1.z,
    t1.y, t2.x, t2.y,
    t1.z, t2.y, t2.z
  );

  // Project 3D covariance into 2D screen pixels via Perspective or Orthographic Jacobian
  mat3 J;
  if (u_ortho > 0.5) {
    J = mat3(
      u_focalY, 0.0, 0.0,
      0.0, u_focalY, 0.0,
      0.0, 0.0, 0.0
    );
  } else {
    float iz = 1.0 / viewZ;
    vec2 lim = 1.3 * 0.5 * u_viewport / u_focalY;
    float tx = clamp(cam.x * iz, -lim.x, lim.x) * viewZ;
    float ty = clamp(cam.y * iz, -lim.y, lim.y) * viewZ;
    // Column-major Jacobian of [focal*x/(-z), focal*y/(-z)]
    J = mat3(
      u_focalY * iz, 0.0, 0.0,
      0.0, u_focalY * iz, 0.0,
      u_focalY * tx * iz * iz, u_focalY * ty * iz * iz, 0.0
    );
  }

  mat3 T = J * mat3(u_view);
  mat3 c2 = T * cov * transpose(T);

  float A = c2[0][0] + u_dilate;
  float B = c2[0][1];
  float C = c2[1][1] + u_dilate;
  float det = A * C - B * B;
  if (det <= 1e-8) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  v_conic = vec3(C, -B, A) / det;
  vec2 ext = min(3.0 * sqrt(vec2(A, C)), vec2(u_maxRadiusPx));

  vec4 clip = u_proj * cam;
  vec2 ndc = clip.xy / clip.w;
  if (u_snap > 0.5) {
    vec2 px = floor((ndc * 0.5 + 0.5) * u_viewport) + 0.5;
    ndc = (px / u_viewport) * 2.0 - 1.0;
  }

  vec2 extNdc = ext * 2.0 / u_viewport;
  if (any(greaterThan(abs(ndc) - extNdc, vec2(1.0)))) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  // Unpack exact 24-bit sRGB
  int rgbInt = int(t1.w + 0.5);
  vec3 rgb = vec3(
    float(rgbInt & 255),
    float((rgbInt >> 8) & 255),
    float((rgbInt >> 16) & 255)
  ) / 255.0;

  // Near-camera soft fade for volumetric splats so flying through mist/clouds is smooth
  bool isVol = (flags & 4) != 0;
  float nearFade = isVol ? smoothstep(u_near, u_near + 2.2, viewZ) : 1.0;

  gl_Position = vec4(ndc + a_corner * extNdc, 0.0, 1.0);
  v_offset = a_corner * ext;
  v_color = vec4(clamp(rgb * animBright, 0.0, 1.0), opacity * nearFade);
  v_normDepth = clamp((viewZ - u_near) / max(u_far - u_near, 1e-4), 0.0, 1.0);
  v_matId = float(matId & 255) / 255.0;
  v_noDepth = (flags & 2) != 0 ? 1.0 : 0.0;
  v_noOutline = (flags & 8) != 0 ? 1.0 : 0.0;
}
`;

/**
 * Full-scene 3D Gaussian Splat fragment shader writing 2 MRTs:
 * - location 0: premultiplied RGBA color
 * - location 1: premultiplied (normDepth, matId, noOutline, depthWeight)
 */
export const FULL_SPLAT_FS = /* glsl */ `#version 300 es
precision highp float;

in vec2 v_offset;
in vec3 v_conic;
in vec4 v_color;
in float v_normDepth;
flat in float v_matId;
flat in float v_noDepth;
flat in float v_noOutline;

layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outDepthMat;

void main() {
  vec2 d = v_offset;
  float power = -0.5 * (v_conic.x * d.x * d.x + 2.0 * v_conic.y * d.x * d.y + v_conic.z * d.y * d.y);
  if (power < -4.5) discard;

  float a = min(0.995, v_color.a * exp(power));
  if (a < 0.008) discard;

  outColor = vec4(v_color.rgb * a, a);

  float dw = v_noDepth > 0.5 ? 0.0 : a;
  outDepthMat = vec4(v_normDepth * dw, v_matId * dw, v_noOutline * dw, dw);
}
`;

/**
 * Pixel-art resolve pass for full-scene splat rendering:
 * - Composites over background color
 * - Applies distance-faded, anti-pillow-shading silhouette & material-ID outlines
 * - Quantizes to the active curated palette in OKLab space with 4x4 ordered Bayer dithering
 */
export const FULL_POST_FS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;

uniform sampler2D u_color;
uniform sampler2D u_depthMat;
uniform vec3 u_background;
uniform int u_palCount;
uniform vec3 u_palRgb[64];
uniform vec3 u_palLab[64];
uniform float u_dither;
uniform float u_outlineStrength;
uniform float u_outlineThresh;
uniform int u_viewMode; // 0=final pixel art, 1=raw splats, 2=depth buffer

layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outDepth;

${BAYER_4X4_GLSL}
${OKLAB_PALETTE_GLSL}

float readDepth(ivec2 p, ivec2 maxPx, out float matId, out float noOutline, out float cov) {
  vec4 dm = texelFetch(u_depthMat, clamp(p, ivec2(0), maxPx), 0);
  cov = dm.a;
  if (dm.a < 0.12) {
    matId = -1.0;
    noOutline = 1.0;
    return 1.0;
  }
  matId = dm.g / dm.a;
  noOutline = dm.b / dm.a;
  return dm.r / dm.a;
}

void main() {
  ivec2 sz = textureSize(u_color, 0);
  ivec2 maxPx = sz - ivec2(1);
  ivec2 p = clamp(ivec2(gl_FragCoord.xy), ivec2(0), maxPx);

  vec4 c = texelFetch(u_color, p, 0);
  float matId, noOutline, cov;
  float depth = readDepth(p, maxPx, matId, noOutline, cov);

  // Unpack premultiplied splat color over background
  vec3 rgb = c.rgb + u_background * (1.0 - clamp(c.a, 0.0, 1.0));

  outDepth = vec4(depth, 0.0, 0.0, 1.0);

  if (u_viewMode == 2) {
    vec3 vis = cov < 0.12 ? u_background : mix(vec3(0.95, 0.85, 0.55), vec3(0.08, 0.14, 0.24), clamp(depth * 2.4, 0.0, 1.0));
    outColor = vec4(vis, 1.0);
    return;
  }

  if (u_viewMode == 1) {
    outColor = vec4(clamp(rgb, 0.0, 1.0), 1.0);
    return;
  }

  // Distance-faded silhouette & material boundary outlines (anti-pillow-shading: softer on bright rims)
  if (u_outlineStrength > 0.01 && cov >= 0.18 && noOutline < 0.5) {
    const ivec2 N4[4] = ivec2[4](ivec2(1, 0), ivec2(-1, 0), ivec2(0, 1), ivec2(0, -1));
    bool edge = false;
    bool againstSky = false;
    for (int k = 0; k < 4; k++) {
      float nMat, nNoOl, nCov;
      float nd = readDepth(p + N4[k], maxPx, nMat, nNoOl, nCov);
      float jump = nd - depth;
      if (jump > u_outlineThresh) {
        edge = true;
        if (nCov < 0.12) againstSky = true;
        break;
      }
      if (nCov >= 0.18 && abs(nMat - matId) > 0.003 && jump > -u_outlineThresh * 0.25) {
        edge = true;
        break;
      }
    }
    if (edge) {
      float lum = dot(rgb, vec3(0.30, 0.55, 0.15));
      float rimSoft = lum > 0.55 ? (againstSky ? 0.55 : 0.25) : 1.0;
      float distFade = 1.0 - smoothstep(0.35, 0.85, depth);
      float dark = clamp(u_outlineStrength * rimSoft * distFade, 0.0, 0.85);
      // Tint outlines cool-dark instead of flat grey-black
      rgb = mix(rgb, rgb * vec3(0.28, 0.26, 0.38), dark);
    }
  }

  // Perceptual OKLab palette snap + 4x4 ordered Bayer dithering
  if (u_palCount > 0) {
    float bayer = bayerThreshold(p);
    rgb = quantizeOklabPalette(rgb, u_palRgb, u_palLab, u_palCount, u_dither, bayer);
  }

  outColor = vec4(clamp(rgb, 0.0, 1.0), 1.0);
}
`;

/** Nearest-neighbor upscaling presentation shader to final display canvas. */
export const PRESENT_FS = /* glsl */ `#version 300 es
precision highp float;

uniform sampler2D u_src;
uniform vec2 u_canvasSize;

out vec4 outColor;

void main() {
  vec2 uv = gl_FragCoord.xy / u_canvasSize;
  ivec2 sz = textureSize(u_src, 0);
  ivec2 px = clamp(ivec2(floor(uv * vec2(sz))), ivec2(0), sz - ivec2(1));
  outColor = vec4(texelFetch(u_src, px, 0).rgb, 1.0);
}
`;
