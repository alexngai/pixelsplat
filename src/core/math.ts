import type { Cov3, Mat4, SplatAnimKind, SplatCamera, Vec3 } from "./types.js";

/** Normalize a 3D vector (returns [0, 1, 0] if zero-length). */
export function normalize3(v: Vec3): [number, number, number] {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len < 1e-12) return [0, 1, 0];
  return [v[0] / len, v[1] / len, v[2] / len];
}

export function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function cross3(a: Vec3, b: Vec3): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

/** Multiply two column-major 4x4 matrices: out = a * b. */
export function mulMat4(a: Mat4, b: Mat4, out = new Float32Array(16)): Mat4 {
  for (let c = 0; c < 4; c++) {
    const b0 = b[c * 4]!;
    const b1 = b[c * 4 + 1]!;
    const b2 = b[c * 4 + 2]!;
    const b3 = b[c * 4 + 3]!;
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[r]! * b0 +
        a[4 + r]! * b1 +
        a[8 + r]! * b2 +
        a[12 + r]! * b3;
    }
  }
  return out;
}

/** Standard right-handed perspective projection matrix (OpenGL/WebGL NDC [-1, 1]). */
export function perspectiveMatrix(fovYRad: number, aspect: number, near: number, far: number): Mat4 {
  const f = 1 / Math.tan(fovYRad * 0.5);
  const nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ]);
}

/** Standard right-handed orthographic projection matrix. */
export function orthoMatrix(
  left: number,
  right: number,
  bottom: number,
  top: number,
  near: number,
  far: number,
): Mat4 {
  const rl = 1 / (right - left);
  const tb = 1 / (top - bottom);
  const fn = 1 / (far - near);
  return new Float32Array([
    2 * rl, 0, 0, 0,
    0, 2 * tb, 0, 0,
    0, 0, -2 * fn, 0,
    -(right + left) * rl, -(top + bottom) * tb, -(far + near) * fn, 1,
  ]);
}

/** Standard right-handed lookAt view matrix. */
export function lookAtMatrix(eye: Vec3, target: Vec3, up: Vec3 = [0, 1, 0]): Mat4 {
  const f = normalize3([target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]]);
  const r = normalize3(cross3(f, up));
  const u = cross3(r, f);
  const bx = -f[0], by = -f[1], bz = -f[2];
  return new Float32Array([
    r[0], u[0], bx, 0,
    r[1], u[1], by, 0,
    r[2], u[2], bz, 0,
    -(r[0] * eye[0] + r[1] * eye[1] + r[2] * eye[2]),
    -(u[0] * eye[0] + u[1] * eye[1] + u[2] * eye[2]),
    -(bx * eye[0] + by * eye[1] + bz * eye[2]),
    1,
  ]);
}

/** Invert a rigid (orthonormal rotation + translation) view matrix. */
export function invertRigidView(view: Mat4): Mat4 {
  const r00 = view[0]!, r10 = view[1]!, r20 = view[2]!;
  const r01 = view[4]!, r11 = view[5]!, r21 = view[6]!;
  const r02 = view[8]!, r12 = view[9]!, r22 = view[10]!;
  const tx = view[12]!, ty = view[13]!, tz = view[14]!;

  const ex = -(r00 * tx + r10 * ty + r20 * tz);
  const ey = -(r01 * tx + r11 * ty + r21 * tz);
  const ez = -(r02 * tx + r12 * ty + r22 * tz);

  return new Float32Array([
    r00, r01, r02, 0,
    r10, r11, r12, 0,
    r20, r21, r22, 0,
    ex, ey, ez, 1,
  ]);
}

/** Build an orbit camera looking at `target` from spherical `(yaw, pitch, dist)`. */
export function createOrbitCamera(opts: {
  target: Vec3;
  dist: number;
  yaw: number;
  pitch: number;
  width: number;
  height: number;
  fovYDeg?: number;
  ortho?: boolean;
  near?: number;
  far?: number;
}): SplatCamera {
  const { target, dist, yaw, pitch, width, height } = opts;
  const near = opts.near ?? 0.1;
  const far = opts.far ?? 200;
  const ortho = Boolean(opts.ortho);
  const cp = Math.cos(pitch);
  const eye: [number, number, number] = [
    target[0] + Math.sin(yaw) * cp * dist,
    target[1] + Math.sin(pitch) * dist,
    target[2] + Math.cos(yaw) * cp * dist,
  ];
  const view = lookAtMatrix(eye, target, [0, 1, 0]);
  const aspect = Math.max(1e-4, width / Math.max(1, height));
  const fovY = ((opts.fovYDeg ?? 45) * Math.PI) / 180;

  if (ortho) {
    const halfH = Math.tan(fovY * 0.5) * dist;
    const halfW = halfH * aspect;
    return {
      view,
      proj: orthoMatrix(-halfW, halfW, -halfH, halfH, near, far),
      eye,
      ortho: true,
      focalY: height / (2 * halfH),
      near,
      far,
    };
  }

  return {
    view,
    proj: perspectiveMatrix(fovY, aspect, near, far),
    eye,
    ortho: false,
    focalY: height / (2 * Math.tan(fovY * 0.5)),
    near,
    far,
  };
}

// ---------------------------------------------------------------------------
// 3D Gaussian Covariance Helpers
// ---------------------------------------------------------------------------

/** Isotropic spherical covariance diag(r^2, r^2, r^2). */
export function isoCovariance(radius: number): Cov3 {
  const v = radius * radius;
  return [v, 0, 0, v, 0, v];
}

/**
 * Axis-aligned ellipsoid covariance with standard deviation `scaleAlong` along `axis`
 * and `scalePerp` perpendicular to `axis`.
 * - For flat surface-aligned discs: `scaleAlong < scalePerp` (`axis` = surface normal).
 * - For elongated sticks/beams: `scaleAlong > scalePerp` (`axis` = beam direction).
 */
export function axialCovariance(axis: Vec3, scaleAlong: number, scalePerp: number): Cov3 {
  const [ax, ay, az] = normalize3(axis);
  const a2 = scaleAlong * scaleAlong;
  const p2 = scalePerp * scalePerp;
  const d = a2 - p2;
  return [
    p2 + d * ax * ax,
    d * ax * ay,
    d * ax * az,
    p2 + d * ay * ay,
    d * ay * az,
    p2 + d * az * az,
  ];
}

/**
 * Compute symmetric 3x3 covariance `R * diag(sx^2, sy^2, sz^2) * R^T` from a unit quaternion
 * `(qx, qy, qz, qw)` and 3D standard deviations `(sx, sy, sz)` (standard 3DGS `.ply` format).
 */
export function quatScaleCovariance(
  qx: number,
  qy: number,
  qz: number,
  qw: number,
  sx: number,
  sy: number,
  sz: number,
): Cov3 {
  const qlen = Math.hypot(qx, qy, qz, qw) || 1;
  const x = qx / qlen, y = qy / qlen, z = qz / qlen, w = qw / qlen;
  const xx = x * x, yy = y * y, zz = z * z;
  const xy = x * y, xz = x * z, yz = y * z;
  const wx = w * x, wy = w * y, wz = w * z;

  // Rotation matrix columns scaled by (sx, sy, sz) -> M = R * S
  const m00 = (1 - 2 * (yy + zz)) * sx;
  const m10 = (2 * (xy + wz)) * sx;
  const m20 = (2 * (xz - wy)) * sx;

  const m01 = (2 * (xy - wz)) * sy;
  const m11 = (1 - 2 * (xx + zz)) * sy;
  const m21 = (2 * (yz + wx)) * sy;

  const m02 = (2 * (xz + wy)) * sz;
  const m12 = (2 * (yz - wx)) * sz;
  const m22 = (1 - 2 * (xx + yy)) * sz;

  // Sigma = M * M^T
  const c00 = m00 * m00 + m01 * m01 + m02 * m02;
  const c01 = m00 * m10 + m01 * m11 + m02 * m12;
  const c02 = m00 * m20 + m01 * m21 + m02 * m22;
  const c11 = m10 * m10 + m11 * m11 + m12 * m12;
  const c12 = m10 * m20 + m11 * m21 + m12 * m22;
  const c22 = m20 * m20 + m21 * m21 + m22 * m22;
  return [c00, c01, c02, c11, c12, c22];
}

// ---------------------------------------------------------------------------
// Exact Float32 Bit-Packing Helpers (24-bit exact integer mantissa)
// ---------------------------------------------------------------------------

/** Pack sRGB channels in [0..255] into a 24-bit float32-exact integer. */
export function packRGB(r: number, g: number, b: number): number {
  const rb = Math.max(0, Math.min(255, Math.round(r)));
  const gb = Math.max(0, Math.min(255, Math.round(g)));
  const bb = Math.max(0, Math.min(255, Math.round(b)));
  return rb + gb * 256 + bb * 65536;
}

/** Unpack a 24-bit integer from {@link packRGB} back to [r, g, b] in [0..255]. */
export function unpackRGB(packed: number): [number, number, number] {
  const p = Math.round(packed);
  const r = p & 255;
  const g = (p >>> 8) & 255;
  const b = (p >>> 16) & 255;
  return [r, g, b];
}

/** Pack `(animKind: 4b, flags: 6b, materialId: 12b)` into a 22-bit float32-exact integer. */
export function packMeta(anim: SplatAnimKind, flags: number, materialId: number): number {
  return (anim & 15) | ((flags & 63) << 4) | ((materialId & 4095) << 10);
}

/** Unpack splat metadata integer. */
export function unpackMeta(meta: number): { anim: SplatAnimKind; flags: number; materialId: number } {
  const m = Math.round(meta);
  return {
    anim: (m & 15) as SplatAnimKind,
    flags: (m >>> 4) & 63,
    materialId: (m >>> 10) & 4095,
  };
}

// ---------------------------------------------------------------------------
// Deterministic Seeded PRNG & 3D Value Noise
// ---------------------------------------------------------------------------

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createNoise3D(seed: number): {
  noise: (x: number, y: number, z: number) => number;
  fbm: (x: number, y: number, z: number, octaves?: number) => number;
} {
  const rand = mulberry32(seed ^ 0x9e3779b9);
  const perm = new Uint8Array(512);
  const grad = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    perm[i] = i;
    grad[i] = rand();
  }
  for (let i = 255; i > 0; i--) {
    const j = (rand() * (i + 1)) | 0;
    const tmp = perm[i]!;
    perm[i] = perm[j]!;
    perm[j] = tmp;
  }
  for (let i = 0; i < 256; i++) perm[i + 256] = perm[i]!;

  const noise = (x: number, y: number, z: number): number => {
    let xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    const xf = x - xi, yf = y - yi, zf = z - zi;
    xi &= 255; yi &= 255; zi &= 255;
    const u = xf * xf * (3 - 2 * xf);
    const v = yf * yf * (3 - 2 * yf);
    const w = zf * zf * (3 - 2 * zf);
    const A = perm[xi]! + yi;
    const B = perm[xi + 1]! + yi;
    const AA = perm[A]! + zi;
    const AB = perm[A + 1]! + zi;
    const BA = perm[B]! + zi;
    const BB = perm[B + 1]! + zi;
    const x00 = grad[perm[AA]!]! + u * (grad[perm[BA]!]! - grad[perm[AA]!]!);
    const x10 = grad[perm[AB]!]! + u * (grad[perm[BB]!]! - grad[perm[AB]!]!);
    const x01 = grad[perm[AA + 1]!]! + u * (grad[perm[BA + 1]!]! - grad[perm[AA + 1]!]!);
    const x11 = grad[perm[AB + 1]!]! + u * (grad[perm[BB + 1]!]! - grad[perm[AB + 1]!]!);
    const y0 = x00 + v * (x10 - x00);
    const y1 = x01 + v * (x11 - x01);
    return y0 + w * (y1 - y0);
  };

  const fbm = (x: number, y: number, z: number, octaves = 3): number => {
    let sum = 0, amp = 0.5, norm = 0;
    let px = x, py = y, pz = z;
    for (let i = 0; i < octaves; i++) {
      sum += amp * noise(px, py, pz);
      norm += amp;
      px *= 2.03; py *= 2.03; pz *= 2.03;
      amp *= 0.5;
    }
    return sum / norm;
  };

  return { noise, fbm };
}
