import { SplatBuffer } from "../core/buffer.js";
import { dot3, normalize3 } from "../core/math.js";
import type { Vec3 } from "../core/types.js";

export interface DepthMapInput {
  width: number;
  height: number;
  /** Elevation / height values (`length = width * height`). NaN values are skipped. */
  heights: Float32Array;
  /** Optional aligned RGBA8 color map (`length = width * height * 4`). */
  rgba?: Uint8Array;
  /** Optional procedural color callback when `rgba` is omitted. */
  colorAt?: (x: number, y: number, h: number, normal: Vec3) => Vec3;
  /** World spacing per grid cell. Default 0.25. */
  cellSize?: number;
  /** Vertical exaggeration factor. Default 1.0. */
  heightScale?: number;
  /** Stride for downsampling large grids (1 = every cell, 2 = every 2nd cell). Default 1. */
  stride?: number;
  /** Directional sun vector for shading. Default [-0.5, 0.8, 0.4]. */
  sunDir?: Vec3;
  /** Ambient fill light [0..1]. Default 0.35. */
  ambient?: number;
  /** Material ID assigned to splats. Default 1. */
  materialId?: number;
  /** Optional target SplatBuffer to append into. */
  target?: SplatBuffer;
}

/**
 * Lift a 2D elevation / GIS DSM / depth map (+ optional aligned RGBA orthoimagery)
 * directly into surface-aligned 3D Gaussian disc splats.
 */
export function splatsFromDepthMap(input: DepthMapInput): SplatBuffer {
  const { width, height, heights, rgba, colorAt } = input;
  const cellSize = input.cellSize ?? 0.25;
  const heightScale = input.heightScale ?? 1.0;
  const stride = Math.max(1, input.stride ?? 1);
  const sun = normalize3(input.sunDir ?? [-0.5, 0.8, 0.4]);
  const ambient = input.ambient ?? 0.35;
  const materialId = input.materialId ?? 1;

  const estCount = Math.ceil(width / stride) * Math.ceil(height / stride);
  const out = input.target ?? new SplatBuffer(estCount);

  const halfW = (width - 1) * 0.5;
  const halfH = (height - 1) * 0.5;
  const stepWorld = cellSize * stride;
  const radius = stepWorld * 0.78;
  const thickness = stepWorld * 0.2;

  const hAt = (x: number, y: number): number => {
    const cx = Math.max(0, Math.min(width - 1, x));
    const cy = Math.max(0, Math.min(height - 1, y));
    const v = heights[cy * width + cx]!;
    return Number.isFinite(v) ? v * heightScale : 0;
  };

  for (let y = 0; y < height; y += stride) {
    for (let x = 0; x < width; x += stride) {
      const idx = y * width + x;
      const rawH = heights[idx]!;
      if (!Number.isFinite(rawH)) continue;
      if (rgba && rgba[idx * 4 + 3]! < 16) continue;

      const h = rawH * heightScale;
      const hL = hAt(x - stride, y);
      const hR = hAt(x + stride, y);
      const hU = hAt(x, y - stride);
      const hD = hAt(x, y + stride);

      // Central-difference surface normal in right-handed Y-up space
      const normal = normalize3([-(hR - hL) / (2 * stepWorld), 1.0, -(hD - hU) / (2 * stepWorld)]);

      const wx = (x - halfW) * cellSize;
      const wz = (y - halfH) * cellSize;

      let rgb: Vec3;
      if (rgba) {
        rgb = [rgba[idx * 4]!, rgba[idx * 4 + 1]!, rgba[idx * 4 + 2]!];
      } else if (colorAt) {
        rgb = colorAt(x, y, rawH, normal);
      } else {
        rgb = [165, 175, 160];
      }

      const ndl = Math.max(0, dot3(normal, sun));
      const lit = Math.min(1.15, ambient + (1 - ambient) * ndl);

      out.addDisc([wx, h, wz], normal, radius, thickness, [rgb[0] * lit, rgb[1] * lit, rgb[2] * lit], {
        opacity: 1.0,
        materialId,
      });
    }
  }

  return out;
}
