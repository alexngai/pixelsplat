/** 3-component vector tuple. */
export type Vec3 = readonly [number, number, number];

/** 4-component vector tuple. */
export type Vec4 = readonly [number, number, number, number];

/** 4x4 column-major transformation matrix (16 floats). */
export type Mat4 = Float32Array;

/** Number of float32 elements stored per Gaussian splat in {@link SplatBuffer}. */
export const SPLAT_STRIDE = 16;

/** Built-in GPU vertex-shader animation modes packed into splat metadata. */
export const SplatAnim = {
  None: 0,
  /** Gentle vertical sinusoidal bobbing (motes, floating crystals, buoys). */
  Bob: 1,
  /** Wind sway along X/Z scaled by height/phase (foliage, reeds, cloth). */
  Wind: 2,
  /** Emissive intensity & tiny jitter flicker (flames, lanterns, sparks). */
  Flicker: 3,
  /** Looping horizontal wind drift (mist, falling embers, clouds). */
  Drift: 4,
} as const;
export type SplatAnimKind = (typeof SplatAnim)[keyof typeof SplatAnim];

/** Per-splat rendering bitflags packed into splat metadata. */
export const SplatFlags = {
  None: 0,
  /** Fullbright emissive splat (exempt from darkening / outline suppression). */
  Emissive: 1 << 0,
  /** Do not write to the scene depth buffer (soft mist, halos, god-rays). */
  NoDepth: 1 << 1,
  /** Treat as soft volumetric splat (uses additive/alpha volumetric path). */
  Volumetric: 1 << 2,
  /** Suppress silhouette outlines on this splat. */
  NoOutline: 1 << 3,
} as const;

/** Axis-aligned 3D bounding box. */
export interface Bounds3D {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

/** Symmetric 3x3 covariance matrix upper-triangle entries: [c00, c01, c02, c11, c12, c22]. */
export type Cov3 = readonly [number, number, number, number, number, number];

/** Camera descriptor accepted by {@link PixelSplatRenderer} and spatial cullers. */
export interface SplatCamera {
  /** Column-major 4x4 world-to-view matrix. */
  view: Mat4;
  /** Column-major 4x4 view-to-clip projection matrix. */
  proj: Mat4;
  /** World-space camera eye position. */
  eye: Vec3;
  /** True for orthographic / isometric projection, false for perspective. */
  ortho: boolean;
  /** Vertical focal length in pixels (perspective) or pixels per world unit (ortho). */
  focalY: number;
  /** Near clip distance. */
  near: number;
  /** Far clip distance. */
  far: number;
}

/** Options for adding a splat via {@link SplatBuffer} helper methods. */
export interface SplatOptions {
  /** Opacity / peak Gaussian weight in [0, 1] (or >1 for crisp opaque discs). Default 1.0. */
  opacity?: number;
  /** GPU animation kind. Default {@link SplatAnim.None}. */
  anim?: SplatAnimKind;
  /** Rendering bitflags ({@link SplatFlags}). Default 0. */
  flags?: number;
  /** Optional material/object ID (0..4095) for outline boundaries or picking. Default 0. */
  materialId?: number;
  /** Animation phase offset (radians). Default 0. */
  phase?: number;
  /** Animation speed multiplier. Default 1. */
  speed?: number;
  /** Animation displacement/intensity amplitude. Default 0. */
  range?: number;
  /** Extra shader parameter (e.g. loop span for Drift). Default 0. */
  extra?: number;
}
