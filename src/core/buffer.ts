import {
  axialCovariance,
  isoCovariance,
  packMeta,
  packRGB,
  quatScaleCovariance,
} from "./math.js";
import {
  SPLAT_STRIDE,
  SplatAnim,
  type Bounds3D,
  type Cov3,
  type SplatOptions,
  type Vec3,
} from "./types.js";

/**
 * Dynamic, compact GPU-ready buffer of 3D Gaussian splats.
 *
 * Layout per splat (16 float32 = 64 bytes, packs cleanly into 4 RGBA32F texels):
 *   [0..3]   x, y, z, opacity
 *   [4..7]   c00, c01, c02, packedRGB
 *   [8..11]  c11, c12, c22, packedMeta
 *   [12..15] phase, speed, range, extra
 */
export class SplatBuffer {
  private buf: Float32Array;
  private len = 0;

  constructor(initialCapacity = 1024) {
    const cap = Math.max(16, initialCapacity | 0);
    this.buf = new Float32Array(cap * SPLAT_STRIDE);
  }

  /** Number of splats currently stored. */
  get count(): number {
    return this.len;
  }

  /** Allocated capacity in splats. */
  get capacity(): number {
    return this.buf.length / SPLAT_STRIDE;
  }

  /** View over the active float32 range `[0, count * 16)`. */
  get data(): Float32Array {
    return this.buf.subarray(0, this.len * SPLAT_STRIDE);
  }

  private ensure(extra: number): void {
    const needed = this.len + extra;
    if (needed <= this.capacity) return;
    let nextCap = this.capacity;
    while (nextCap < needed) nextCap *= 2;
    const expanded = new Float32Array(nextCap * SPLAT_STRIDE);
    expanded.set(this.buf.subarray(0, this.len * SPLAT_STRIDE));
    this.buf = expanded;
  }

  /** Reset count to 0 without freeing memory. */
  clear(): void {
    this.len = 0;
  }

  /** Push a splat with an explicit symmetric 3x3 covariance matrix. */
  addRaw(
    pos: Vec3,
    cov: Cov3,
    rgb: Vec3,
    opts: SplatOptions = {},
  ): number {
    this.ensure(1);
    const idx = this.len++;
    const o = idx * SPLAT_STRIDE;
    const d = this.buf;
    d[o] = pos[0];
    d[o + 1] = pos[1];
    d[o + 2] = pos[2];
    d[o + 3] = opts.opacity ?? 1.0;

    d[o + 4] = cov[0];
    d[o + 5] = cov[1];
    d[o + 6] = cov[2];
    d[o + 7] = packRGB(rgb[0], rgb[1], rgb[2]);

    d[o + 8] = cov[3];
    d[o + 9] = cov[4];
    d[o + 10] = cov[5];
    d[o + 11] = packMeta(opts.anim ?? SplatAnim.None, opts.flags ?? 0, opts.materialId ?? 0);

    d[o + 12] = opts.phase ?? 0;
    d[o + 13] = opts.speed ?? 1;
    d[o + 14] = opts.range ?? 0;
    d[o + 15] = opts.extra ?? 0;
    return idx;
  }

  /** Add an isotropic spherical splat (mist, embers, lanterns, glowing orbs). */
  addIso(pos: Vec3, radius: number, rgb: Vec3, opts?: SplatOptions): number {
    return this.addRaw(pos, isoCovariance(radius), rgb, opts);
  }

  /** Add a flat surface-aligned disc splat (`normal` = thin axis, `radius` = tangential spread). */
  addDisc(
    pos: Vec3,
    normal: Vec3,
    radius: number,
    thickness: number,
    rgb: Vec3,
    opts?: SplatOptions,
  ): number {
    return this.addRaw(pos, axialCovariance(normal, thickness, radius), rgb, opts);
  }

  /** Add an elongated rod/beam splat aligned along `dir` with half-length `halfLen` and `radius`. */
  addStick(
    pos: Vec3,
    dir: Vec3,
    halfLen: number,
    radius: number,
    rgb: Vec3,
    opts?: SplatOptions,
  ): number {
    return this.addRaw(pos, axialCovariance(dir, halfLen, radius), rgb, opts);
  }

  /** Add a general 3D ellipsoid splat from quaternion `(qx, qy, qz, qw)` and 3D scales `(sx, sy, sz)`. */
  addEllipsoid(
    pos: Vec3,
    quat: readonly [number, number, number, number],
    scale: Vec3,
    rgb: Vec3,
    opts?: SplatOptions,
  ): number {
    const cov = quatScaleCovariance(quat[0], quat[1], quat[2], quat[3], scale[0], scale[1], scale[2]);
    return this.addRaw(pos, cov, rgb, opts);
  }

  /** Append all splats from another {@link SplatBuffer}. */
  append(other: SplatBuffer): void {
    if (other.len === 0) return;
    this.ensure(other.len);
    this.buf.set(other.data, this.len * SPLAT_STRIDE);
    this.len += other.len;
  }

  /** Compute the axis-aligned 3D bounding box of all splat centers. */
  bounds(): Bounds3D {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    const d = this.buf;
    for (let i = 0; i < this.len; i++) {
      const o = i * SPLAT_STRIDE;
      const x = d[o]!, y = d[o + 1]!, z = d[o + 2]!;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    if (this.len === 0) {
      return { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0 };
    }
    return { minX, minY, minZ, maxX, maxY, maxZ };
  }

  /**
   * Pack active splats into a power-of-two-width RGBA32F texture buffer
   * (4 RGBA32F texels per splat, 512 splats per row -> width = 2048).
   */
  toRGBA32FTexture(splatsPerRow = 512): {
    width: number;
    height: number;
    splatsPerRow: number;
    data: Float32Array;
  } {
    const width = splatsPerRow * 4;
    const height = Math.max(1, Math.ceil(this.len / splatsPerRow));
    const texData = new Float32Array(width * height * 4);
    texData.set(this.data);
    return { width, height, splatsPerRow, data: texData };
  }
}
