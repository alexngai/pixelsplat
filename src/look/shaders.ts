/** Shared GLSL 4x4 ordered Bayer threshold matrix in [0, 1). */
export const BAYER_4X4_GLSL = /* glsl */ `
const float BAYER4[16] = float[16](
   0.0,  8.0,  2.0, 10.0,
  12.0,  4.0, 14.0,  6.0,
   3.0, 11.0,  1.0,  9.0,
  15.0,  7.0, 13.0,  5.0
);

float bayerThreshold(ivec2 px) {
  return (BAYER4[((px.y & 3) << 2) | (px.x & 3)] + 0.5) / 16.0;
}
`;

/** Shared GLSL perceptual OKLab conversion + 2-swatch ordered-dithered palette snap. */
export const OKLAB_PALETTE_GLSL = /* glsl */ `
vec3 srgbToOklab(vec3 rgb) {
  vec3 m = clamp(rgb, 0.0, 1.0);
  vec3 c = mix(pow((m + 0.055) / 1.055, vec3(2.4)), m / 12.92, lessThanEqual(m, vec3(0.04045)));
  vec3 lms = vec3(
    dot(vec3(0.4122214708, 0.5363325363, 0.0514459929), c),
    dot(vec3(0.2119034982, 0.6806995451, 0.1073969566), c),
    dot(vec3(0.0883024619, 0.2817188376, 0.6299787005), c)
  );
  lms = pow(max(lms, vec3(0.0)), vec3(1.0 / 3.0));
  return vec3(
    dot(vec3(0.2104542553,  0.7936177850, -0.0040720468), lms),
    dot(vec3(1.9779984951, -2.4285922050,  0.4505937099), lms),
    dot(vec3(0.0259040371,  0.7827717662, -0.8086757660), lms)
  );
}

vec3 quantizeOklabPalette(
  vec3 inputRgb,
  vec3 palRgb[64],
  vec3 palLab[64],
  int palCount,
  float ditherAmount,
  float bayer
) {
  vec3 lab = srgbToOklab(inputRgb);
  int best = 0;
  int second = 0;
  float d1 = 1e9;
  float d2 = 1e9;
  for (int i = 0; i < 64; i++) {
    if (i >= palCount) break;
    vec3 q = lab - palLab[i];
    float dist = 1.25 * q.x * q.x + q.y * q.y + q.z * q.z;
    if (dist < d1) {
      d2 = d1;
      second = best;
      d1 = dist;
      best = i;
    } else if (dist < d2) {
      d2 = dist;
      second = i;
    }
  }
  if (ditherAmount <= 0.001 || palCount < 2) {
    return palRgb[best];
  }
  float r1 = sqrt(max(d1, 0.0));
  float r2 = sqrt(max(d2, 0.0));
  float t = r1 / max(r1 + r2, 1e-5);
  // Apply dither only when input sits meaningfully between the two nearest swatches
  float pickSecond = step(bayer, clamp((t - 0.15) * 1.45 * ditherAmount, 0.0, 0.5));
  return mix(palRgb[best], palRgb[second], pickSecond);
}
`;

/** Fullscreen triangle vertex shader for post-process and cleanup passes. */
export const FULLSCREEN_VS = /* glsl */ `#version 300 es
precision highp float;
void main() {
  vec2 p = vec2(float((gl_VertexID & 1) * 2), float((gl_VertexID >> 1) * 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

/**
 * 8-neighbor depth- and luminance-guarded orphan-speck cleanup pass (anti-flicker).
 *
 * Absorbs stray 1-pixel or 2-pixel isolated specks that buzz during 3D camera motion
 * while preserving intentional high-contrast highlights (stars, windows) and sharp
 * depth-silhouette boundaries.
 */
export const ORPHAN_CLEANUP_FS = /* glsl */ `#version 300 es
precision highp float;

uniform sampler2D u_color;
uniform sampler2D u_depth;
uniform float u_depthGuard;   // max normalized depth difference to allow merge (default ~0.025)
uniform float u_lumaGuard;    // max luminance jump to absorb (default ~0.28, protects stars/glints)

out vec4 outColor;

const ivec2 N8[8] = ivec2[8](
  ivec2(-1, -1), ivec2(0, -1), ivec2(1, -1),
  ivec2(-1,  0),               ivec2(1,  0),
  ivec2(-1,  1), ivec2(0,  1), ivec2(1,  1)
);

bool sameColor(vec3 a, vec3 b) {
  vec3 d = abs(a - b);
  return max(d.r, max(d.g, d.b)) < 0.015;
}

float luma(vec3 c) {
  return dot(c, vec3(0.30, 0.55, 0.15));
}

int countMatches(ivec2 p, ivec2 maxPx, vec3 target, out ivec2 firstMatch) {
  int n = 0;
  firstMatch = p;
  for (int i = 0; i < 8; i++) {
    ivec2 q = clamp(p + N8[i], ivec2(0), maxPx);
    if (sameColor(texelFetch(u_color, q, 0).rgb, target)) {
      if (n == 0) firstMatch = q;
      n++;
    }
  }
  return n;
}

void main() {
  ivec2 sz = textureSize(u_color, 0);
  ivec2 maxPx = sz - ivec2(1);
  ivec2 p = clamp(ivec2(gl_FragCoord.xy), ivec2(0), maxPx);

  vec4 c0 = texelFetch(u_color, p, 0);
  float d0 = texelFetch(u_depth, p, 0).r;

  ivec2 m1;
  int matches = countMatches(p, maxPx, c0.rgb, m1);
  ivec2 m2;
  bool isSpeck = matches == 0 || (matches == 1 && countMatches(m1, maxPx, c0.rgb, m2) == 1);

  if (isSpeck) {
    vec3 nb[8];
    float nd[8];
    for (int i = 0; i < 8; i++) {
      ivec2 q = clamp(p + N8[i], ivec2(0), maxPx);
      nb[i] = texelFetch(u_color, q, 0).rgb;
      nd[i] = texelFetch(u_depth, q, 0).r;
    }

    int bestCount = 0;
    int bestIdx = 0;
    for (int i = 0; i < 8; i++) {
      if (sameColor(nb[i], c0.rgb)) continue;
      int cnt = 0;
      for (int j = 0; j < 8; j++) {
        if (sameColor(nb[i], nb[j])) cnt++;
      }
      if (cnt > bestCount) {
        bestCount = cnt;
        bestIdx = i;
      }
    }

    if (
      bestCount >= 3 &&
      abs(d0 - nd[bestIdx]) < u_depthGuard &&
      abs(luma(c0.rgb) - luma(nb[bestIdx])) < u_lumaGuard
    ) {
      outColor = vec4(nb[bestIdx], c0.a);
      return;
    }
  }

  outColor = c0;
}
`;
