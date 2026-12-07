import type { SplatBuffer } from "./buffer.js";
import { SPLAT_STRIDE, type Mat4 } from "./types.js";

export interface SortResult {
  /** Preallocated Int32Array view `[0, count)` holding splat indices ordered back-to-front. */
  order: Int32Array;
  /** Number of visible/sorted splats. */
  count: number;
  /** CPU sort time in milliseconds. */
  sortMs: number;
}

/**
 * Zero-allocation O(N) counting / bucket sorter for Gaussian splat back-to-front ordering.
 *
 * Uses 16-bit (65,536) or configurable quantized depth buckets so sorting 50k–200k splats
 * stays linear in splat count with zero per-frame garbage collection.
 */
export class DepthSorter {
  private readonly buckets: number;
  private counts: Uint32Array;
  private offsets: Uint32Array;
  private cap = 0;
  private depths = new Float32Array(0);
  private keys = new Uint16Array(0);
  private indices = new Int32Array(0);
  private order = new Int32Array(0);

  constructor(buckets = 4096) {
    this.buckets = Math.max(64, Math.min(65536, buckets | 0));
    this.counts = new Uint32Array(this.buckets);
    this.offsets = new Uint32Array(this.buckets);
  }

  private ensure(n: number): void {
    if (n <= this.cap) return;
    let next = Math.max(256, this.cap);
    while (next < n) next *= 2;
    this.depths = new Float32Array(next);
    this.keys = new Uint16Array(next);
    this.indices = new Int32Array(next);
    this.order = new Int32Array(next);
    this.cap = next;
  }

  /**
   * Sort splats in `buffer` back-to-front using camera view matrix `view`.
   * In right-handed view space, camera looks down `-Z`, so smaller `camZ` (more negative)
   * is farther from the camera and is drawn first.
   */
  sortBuffer(buffer: SplatBuffer, view: Mat4, nearClip = 0.05): SortResult {
    const t0 = typeof performance !== "undefined" ? performance.now() : 0;
    const total = buffer.count;
    this.ensure(total);

    if (total === 0) {
      return { order: this.order.subarray(0, 0), count: 0, sortMs: 0 };
    }

    const data = buffer.data;
    const m2 = view[2]!, m6 = view[6]!, m10 = view[10]!, m14 = view[14]!;
    const depths = this.depths;
    const indices = this.indices;

    let visible = 0;
    let minD = Infinity;
    let maxD = -Infinity;
    const maxCamZ = -nearClip;

    for (let i = 0; i < total; i++) {
      const o = i * SPLAT_STRIDE;
      const camZ = m2 * data[o]! + m6 * data[o + 1]! + m10 * data[o + 2]! + m14;
      if (camZ > maxCamZ) continue; // behind camera / near clip
      depths[visible] = camZ;
      indices[visible] = i;
      if (camZ < minD) minD = camZ;
      if (camZ > maxD) maxD = camZ;
      visible++;
    }

    if (visible === 0) {
      return { order: this.order.subarray(0, 0), count: 0, sortMs: 0 };
    }

    const counts = this.counts;
    const offsets = this.offsets;
    const keys = this.keys;
    const order = this.order;
    const B = this.buckets;

    counts.fill(0);
    const span = maxD - minD;
    const invSpan = span > 1e-6 ? (B - 1) / span : 0;

    // Ascending camZ -> most negative (farthest) first!
    for (let i = 0; i < visible; i++) {
      const k = Math.min(B - 1, Math.max(0, ((depths[i]! - minD) * invSpan) | 0));
      keys[i] = k;
      counts[k] = counts[k]! + 1;
    }

    let acc = 0;
    for (let b = 0; b < B; b++) {
      offsets[b] = acc;
      acc += counts[b]!;
    }

    for (let i = 0; i < visible; i++) {
      const k = keys[i]!;
      const dst = offsets[k]!;
      offsets[k] = dst + 1;
      order[dst] = indices[i]!;
    }

    const sortMs = typeof performance !== "undefined" ? performance.now() - t0 : 0;
    return { order: order.subarray(0, visible), count: visible, sortMs };
  }

  /**
   * Sort arbitrary scalar depth keys `[0, count)` into an ordered index array.
   * Set `ascending = true` to draw smallest depth first; `false` to draw largest first.
   */
  sortDepths(depths: Float32Array, count: number, ascending = true): SortResult {
    const t0 = typeof performance !== "undefined" ? performance.now() : 0;
    this.ensure(count);
    if (count <= 0) {
      return { order: this.order.subarray(0, 0), count: 0, sortMs: 0 };
    }

    let minD = Infinity;
    let maxD = -Infinity;
    for (let i = 0; i < count; i++) {
      const d = depths[i]!;
      if (d < minD) minD = d;
      if (d > maxD) maxD = d;
    }

    const counts = this.counts;
    const offsets = this.offsets;
    const keys = this.keys;
    const order = this.order;
    const B = this.buckets;

    counts.fill(0);
    const span = maxD - minD;
    const invSpan = span > 1e-6 ? (B - 1) / span : 0;

    for (let i = 0; i < count; i++) {
      const raw = ascending ? depths[i]! - minD : maxD - depths[i]!;
      const k = Math.min(B - 1, Math.max(0, (raw * invSpan) | 0));
      keys[i] = k;
      counts[k] = counts[k]! + 1;
    }

    let acc = 0;
    for (let b = 0; b < B; b++) {
      offsets[b] = acc;
      acc += counts[b]!;
    }

    for (let i = 0; i < count; i++) {
      const k = keys[i]!;
      const dst = offsets[k]!;
      offsets[k] = dst + 1;
      order[dst] = i;
    }

    const sortMs = typeof performance !== "undefined" ? performance.now() - t0 : 0;
    return { order: order.subarray(0, count), count, sortMs };
  }
}
