import { mulMat4 } from "./math.js";
import type { Bounds3D, Mat4 } from "./types.js";

/** 6 frustum plane equations (ax + by + cz + d >= 0 is inside). */
export type FrustumPlanes = Float32Array; // 24 floats = 6 x vec4

/**
 * Extract 6 normalized clip-space frustum planes directly from a column-major
 * `viewProj = proj * view` matrix (Gribb-Hartmann method).
 */
export function extractFrustumPlanes(viewProj: Mat4, out = new Float32Array(24)): FrustumPlanes {
  const m = viewProj;
  const setPlane = (idx: number, a: number, b: number, c: number, d: number) => {
    const len = Math.hypot(a, b, c) || 1;
    const o = idx * 4;
    out[o] = a / len;
    out[o + 1] = b / len;
    out[o + 2] = c / len;
    out[o + 3] = d / len;
  };
  // Left, Right, Bottom, Top, Near, Far
  setPlane(0, m[3]! + m[0]!, m[7]! + m[4]!, m[11]! + m[8]!, m[15]! + m[12]!);
  setPlane(1, m[3]! - m[0]!, m[7]! - m[4]!, m[11]! - m[8]!, m[15]! - m[12]!);
  setPlane(2, m[3]! + m[1]!, m[7]! + m[5]!, m[11]! + m[9]!, m[15]! + m[13]!);
  setPlane(3, m[3]! - m[1]!, m[7]! - m[5]!, m[11]! - m[9]!, m[15]! - m[13]!);
  setPlane(4, m[3]! + m[2]!, m[7]! + m[6]!, m[11]! + m[10]!, m[15]! + m[14]!);
  setPlane(5, m[3]! - m[2]!, m[7]! - m[6]!, m[11]! - m[10]!, m[15]! - m[14]!);
  return out;
}

/** Test whether an axis-aligned 3D bounding box intersects a frustum (with optional world padding). */
export function aabbInFrustum(bounds: Bounds3D, planes: FrustumPlanes, pad = 0): boolean {
  const minX = bounds.minX - pad, maxX = bounds.maxX + pad;
  const minY = bounds.minY - pad, maxY = bounds.maxY + pad;
  const minZ = bounds.minZ - pad, maxZ = bounds.maxZ + pad;

  for (let i = 0; i < 6; i++) {
    const o = i * 4;
    const a = planes[o]!, b = planes[o + 1]!, c = planes[o + 2]!, d = planes[o + 3]!;
    // Positive vertex (farthest along plane normal)
    const px = a >= 0 ? maxX : minX;
    const py = b >= 0 ? maxY : minY;
    const pz = c >= 0 ? maxZ : minZ;
    if (a * px + b * py + c * pz + d < 0) return false;
  }
  return true;
}

export interface SpatialChunk<T> {
  readonly key: string;
  readonly cx: number;
  readonly cz: number;
  bounds: Bounds3D;
  readonly items: T[];
}

/**
 * Lightweight 2D spatial chunk grid (XZ plane) for frustum-culling static splat emitters,
 * lamps, clouds, and world tiles so large worlds only visit visible chunks.
 */
export class SpatialChunkGrid<T> {
  readonly chunkSize: number;
  private chunks = new Map<string, SpatialChunk<T>>();
  private vpScratch = new Float32Array(16);
  private planesScratch = new Float32Array(24);

  constructor(chunkSize = 8) {
    this.chunkSize = Math.max(1e-3, chunkSize);
  }

  get chunkCount(): number {
    return this.chunks.size;
  }

  /** Insert an item with a world-space point and bounding radius into its spatial chunk. */
  insert(item: T, x: number, y: number, z: number, radiusXZ = 0, radiusY = 0): SpatialChunk<T> {
    const cx = Math.floor(x / this.chunkSize);
    const cz = Math.floor(z / this.chunkSize);
    const key = `${cx},${cz}`;
    let chunk = this.chunks.get(key);
    if (!chunk) {
      chunk = {
        key,
        cx,
        cz,
        bounds: {
          minX: x - radiusXZ,
          maxX: x + radiusXZ,
          minY: y - radiusY,
          maxY: y + radiusY,
          minZ: z - radiusXZ,
          maxZ: z + radiusXZ,
        },
        items: [],
      };
      this.chunks.set(key, chunk);
    } else {
      const b = chunk.bounds;
      if (x - radiusXZ < b.minX) b.minX = x - radiusXZ;
      if (x + radiusXZ > b.maxX) b.maxX = x + radiusXZ;
      if (y - radiusY < b.minY) b.minY = y - radiusY;
      if (y + radiusY > b.maxY) b.maxY = y + radiusY;
      if (z - radiusXZ < b.minZ) b.minZ = z - radiusXZ;
      if (z + radiusXZ > b.maxZ) b.maxZ = z + radiusXZ;
    }
    chunk.items.push(item);
    return chunk;
  }

  /** Iterate over all chunks whose AABB intersects the camera frustum. */
  queryFrustum(view: Mat4, proj: Mat4, pad = 0): SpatialChunk<T>[] {
    mulMat4(proj, view, this.vpScratch);
    extractFrustumPlanes(this.vpScratch, this.planesScratch);
    const out: SpatialChunk<T>[] = [];
    for (const chunk of this.chunks.values()) {
      if (aabbInFrustum(chunk.bounds, this.planesScratch, pad)) {
        out.push(chunk);
      }
    }
    return out;
  }

  /** Return all chunks (unfiltered). */
  allChunks(): IterableIterator<SpatialChunk<T>> {
    return this.chunks.values();
  }

  clear(): void {
    this.chunks.clear();
  }
}
