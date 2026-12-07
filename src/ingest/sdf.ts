import { SplatBuffer } from "../core/buffer.js";
import { dot3, mulberry32, normalize3 } from "../core/math.js";
import { SplatFlags, type Bounds3D, type Vec3 } from "../core/types.js";

export interface SdfSample {
  /** Signed distance (negative inside, 0 on surface, positive outside). */
  d: number;
  /** Surface base color [0..255]. */
  color: Vec3;
  /** Material ID for silhouette/crease boundaries (1..4095). */
  materialId?: number;
  /** Emissive surface (ignores sun/shadow darkening). */
  emissive?: boolean;
}

export type SdfField = (x: number, y: number, z: number) => SdfSample;

// ---------------------------------------------------------------------------
// Core SDF Primitives & CSG Combinators
// ---------------------------------------------------------------------------

export function sdSphere(x: number, y: number, z: number, cx: number, cy: number, cz: number, r: number): number {
  return Math.hypot(x - cx, y - cy, z - cz) - r;
}

export function sdBox(
  x: number,
  y: number,
  z: number,
  cx: number,
  cy: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number,
  round = 0,
): number {
  const qx = Math.abs(x - cx) - (hx - round);
  const qy = Math.abs(y - cy) - (hy - round);
  const qz = Math.abs(z - cz) - (hz - round);
  const outD = Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0));
  const inD = Math.min(Math.max(qx, Math.max(qy, qz)), 0);
  return outD + inD - round;
}

export function sdCylinderY(
  x: number,
  y: number,
  z: number,
  cx: number,
  y0: number,
  y1: number,
  cz: number,
  r: number,
): number {
  const dr = Math.hypot(x - cx, z - cz) - r;
  const halfH = (y1 - y0) * 0.5;
  const dy = Math.abs(y - (y0 + halfH)) - halfH;
  return Math.min(Math.max(dr, dy), 0) + Math.hypot(Math.max(dr, 0), Math.max(dy, 0));
}

export function sdCapsule(
  x: number,
  y: number,
  z: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  r: number,
): number {
  const pax = x - ax, pay = y - ay, paz = z - az;
  const bax = bx - ax, bay = by - ay, baz = bz - az;
  const h = Math.max(0, Math.min(1, (pax * bax + pay * bay + paz * baz) / (bax * bax + bay * bay + baz * baz || 1)));
  return Math.hypot(pax - bax * h, pay - bay * h, paz - baz * h) - r;
}

export function sdTorusY(
  x: number,
  y: number,
  z: number,
  cx: number,
  cy: number,
  cz: number,
  majorR: number,
  minorR: number,
): number {
  const qx = Math.hypot(x - cx, z - cz) - majorR;
  const qy = y - cy;
  return Math.hypot(qx, qy) - minorR;
}

export function opUnion(a: SdfSample, b: SdfSample): SdfSample {
  return a.d <= b.d ? a : b;
}

export function opSubtract(base: SdfSample, cutDist: number): SdfSample {
  return { ...base, d: Math.max(base.d, -cutDist) };
}

export function opSmoothUnion(a: SdfSample, b: SdfSample, k: number): SdfSample {
  const h = Math.max(k - Math.abs(a.d - b.d), 0) / Math.max(k, 1e-6);
  const d = Math.min(a.d, b.d) - h * h * k * 0.25;
  const t = a.d < b.d ? 0.5 * h : 1 - 0.5 * h;
  return {
    d,
    color: [
      a.color[0] * (1 - t) + b.color[0] * t,
      a.color[1] * (1 - t) + b.color[1] * t,
      a.color[2] * (1 - t) + b.color[2] * t,
    ],
    materialId: a.d <= b.d ? a.materialId : b.materialId,
    emissive: a.d <= b.d ? a.emissive : b.emissive,
  };
}

// ---------------------------------------------------------------------------
// SDF-to-Splat Baker (Newton Surface Pull + SDF AO + Raymarched Cast Shadows)
// ---------------------------------------------------------------------------

export interface SdfBakeOptions {
  /** World-space grid spacing between surface splats. Default 0.14. */
  spacing?: number;
  /** Directional sun vector (normalized internally). Default [-0.5, 0.78, 0.42]. */
  sunDir?: Vec3;
  /** Ambient lighting floor [0..1]. Default 0.22. */
  ambient?: number;
  /** Raymarched cast shadow steps (0 disables shadows). Default 18. */
  shadowSteps?: number;
  /** Max shadow march distance. Default 12. */
  shadowMaxDist?: number;
  /** Ambient occlusion strength [0..1]. Default 0.55. */
  aoStrength?: number;
  /** Optional point lights baked onto surface splats. */
  pointLights?: readonly { pos: Vec3; radius: number; color: Vec3; strength: number }[];
  /** Deterministic jitter seed. Default 7. */
  seed?: number;
  /** Optional target SplatBuffer to append into. */
  target?: SplatBuffer;
}

/**
 * Sample an implicit SDF field across `bounds`, Newton-pull candidate points onto
 * the exact zero isosurface, evaluate finite-difference normals, 3-tap SDF ambient
 * occlusion, raymarched cast shadows, and point lights, and emit surface-aligned
 * disc Gaussian splats.
 */
export function bakeSdfToSplats(
  field: SdfField,
  bounds: Bounds3D,
  opts: SdfBakeOptions = {},
): SplatBuffer {
  const res = Math.max(0.02, opts.spacing ?? 0.14);
  const sun = normalize3(opts.sunDir ?? [-0.5, 0.78, 0.42]);
  const ambient = opts.ambient ?? 0.22;
  const shadowSteps = opts.shadowSteps ?? 18;
  const shadowMax = opts.shadowMaxDist ?? 12;
  const aoStrength = opts.aoStrength ?? 0.55;
  const pointLights = opts.pointLights ?? [];
  const rand = mulberry32(opts.seed ?? 7);

  const out = opts.target ?? new SplatBuffer(4096);
  const nxCount = Math.max(1, Math.ceil((bounds.maxX - bounds.minX) / res));
  const nyCount = Math.max(1, Math.ceil((bounds.maxY - bounds.minY) / res));
  const nzCount = Math.max(1, Math.ceil((bounds.maxZ - bounds.minZ) / res));

  const eps = Math.min(0.015, res * 0.15);
  const band = res * 0.95;
  const radius = res * 0.78;
  const thickness = res * 0.22;

  const grad = (x: number, y: number, z: number, d0: number): [number, number, number] => {
    const gx = field(x + eps, y, z).d - d0;
    const gy = field(x, y + eps, z).d - d0;
    const gz = field(x, y, z + eps).d - d0;
    return normalize3([gx, gy, gz]);
  };

  const castShadow = (ox: number, oy: number, oz: number): number => {
    if (shadowSteps <= 0) return 1.0;
    let t = res * 1.4;
    let shade = 1.0;
    for (let s = 0; s < shadowSteps && t < shadowMax; s++) {
      const h = field(ox + sun[0] * t, oy + sun[1] * t, oz + sun[2] * t).d;
      if (h < res * 0.15) return 0.25;
      shade = Math.min(shade, (4.5 * h) / t);
      t += Math.max(res * 0.5, h);
    }
    return 0.25 + 0.75 * Math.max(0, Math.min(1, shade));
  };

  for (let iz = 0; iz <= nzCount; iz++) {
    const bz = bounds.minZ + iz * res;
    for (let iy = 0; iy <= nyCount; iy++) {
      const by = bounds.minY + iy * res;
      for (let ix = 0; ix <= nxCount; ix++) {
        let px = bounds.minX + ix * res + (rand() - 0.5) * res * 0.4;
        let py = by + (rand() - 0.5) * res * 0.4;
        let pz = bz + (rand() - 0.5) * res * 0.4;

        let sample = field(px, py, pz);
        if (Math.abs(sample.d) > band) continue;

        // Newton-pull onto exact zero surface
        for (let iter = 0; iter < 5 && Math.abs(sample.d) > 0.003; iter++) {
          const n = grad(px, py, pz, sample.d);
          px -= n[0] * sample.d;
          py -= n[1] * sample.d;
          pz -= n[2] * sample.d;
          sample = field(px, py, pz);
        }
        if (Math.abs(sample.d) > res * 0.35) continue;

        const normal = grad(px, py, pz, sample.d);
        let r = sample.color[0];
        let g = sample.color[1];
        let b = sample.color[2];

        if (!sample.emissive) {
          // 3-tap SDF ambient occlusion along normal
          let occ = 0;
          let w = 1;
          for (let j = 1; j <= 3; j++) {
            const h = res * 1.4 * j;
            const sd = field(px + normal[0] * h, py + normal[1] * h, pz + normal[2] * h).d;
            occ += (Math.max(0, h - sd) * w) / h;
            w *= 0.55;
          }
          const ao = Math.max(0.25, 1 - aoStrength * (occ / 1.85));

          const ndl = Math.max(0, dot3(normal, sun));
          const sh = ndl > 0.04 ? castShadow(px + normal[0] * res * 0.35, py + normal[1] * res * 0.35, pz + normal[2] * res * 0.35) : 0.4;
          const sky = 0.14 * Math.max(0, normal[1] * 0.5 + 0.5);
          const lit = (ambient + (1 - ambient) * ndl * sh + sky) * ao;

          r *= lit;
          g *= lit;
          b *= lit;

          // Local point lights
          for (const pl of pointLights) {
            const dx = pl.pos[0] - px;
            const dy = pl.pos[1] - py;
            const dz = pl.pos[2] - pz;
            const d2 = dx * dx + dy * dy + dz * dz;
            const r2 = pl.radius * pl.radius;
            if (d2 >= r2) continue;
            const dist = Math.sqrt(d2) || 1e-4;
            const att = Math.pow(1 - dist / pl.radius, 1.8) * pl.strength;
            const facing = 0.35 + 0.65 * Math.max(0, (dx * normal[0] + dy * normal[1] + dz * normal[2]) / dist);
            r += pl.color[0] * att * facing;
            g += pl.color[1] * att * facing;
            b += pl.color[2] * att * facing;
          }
        }

        out.addDisc([px, py, pz], normal, radius, thickness, [r, g, b], {
          opacity: 1.0,
          materialId: sample.materialId ?? 1,
          flags: sample.emissive ? SplatFlags.Emissive : SplatFlags.None,
        });
      }
    }
  }

  return out;
}
