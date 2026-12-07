import type { SplatBuffer } from "../core/buffer.js";
import { mulberry32, normalize3 } from "../core/math.js";
import { SplatAnim, SplatFlags, type Bounds3D, type Vec3 } from "../core/types.js";

/** Emit a puffy 3D volumetric cumulus cloud cluster with lit top puffs and shaded underside. */
export function emitCumulusCloud(
  target: SplatBuffer,
  center: Vec3,
  opts: {
    radius?: number;
    puffs?: number;
    litColor?: Vec3;
    shadeColor?: Vec3;
    opacity?: number;
    driftSpeed?: number;
    driftSpan?: number;
    seed?: number;
  } = {},
): void {
  const r = opts.radius ?? 2.2;
  const puffs = opts.puffs ?? 9;
  const litCol = opts.litColor ?? [242, 246, 252];
  const shadeCol = opts.shadeColor ?? [155, 174, 200];
  const opacity = opts.opacity ?? 0.42;
  const driftSpeed = opts.driftSpeed ?? 0.25;
  const driftSpan = opts.driftSpan ?? 24;
  const rand = mulberry32(opts.seed ?? 11);

  for (let i = 0; i < puffs; i++) {
    const a = (i / puffs) * Math.PI * 2 + rand() * 0.5;
    const dist = i === 0 ? 0 : r * (0.28 + rand() * 0.45);
    const px = center[0] + Math.cos(a) * dist;
    const pz = center[2] + Math.sin(a) * dist;
    const isTop = i === 0 || i % 2 === 1;
    const py = center[1] + (isTop ? r * (0.14 + rand() * 0.2) : -r * 0.08);
    const pr = r * (i === 0 ? 0.55 : 0.34 + rand() * 0.2);

    target.addDisc([px, py, pz], [0, 1, 0], pr, pr * 0.58, isTop ? litCol : shadeCol, {
      opacity,
      anim: driftSpeed > 0 ? SplatAnim.Drift : SplatAnim.None,
      flags: SplatFlags.Volumetric | SplatFlags.NoDepth | SplatFlags.NoOutline,
      phase: rand() * driftSpan,
      speed: driftSpeed,
      range: 0.12,
      extra: driftSpan,
    });
  }
}

/** Emit a diagonal volumetric light shaft (god-ray / stained-glass beam) as elongated stick splats. */
export function emitLightShaft(
  target: SplatBuffer,
  origin: Vec3,
  dir: Vec3,
  opts: {
    length?: number;
    steps?: number;
    radiusStart?: number;
    radiusEnd?: number;
    color?: Vec3;
    opacity?: number;
    phase?: number;
  } = {},
): void {
  const d = normalize3(dir);
  const length = opts.length ?? 5.0;
  const steps = Math.max(2, opts.steps ?? 16);
  const r0 = opts.radiusStart ?? 0.14;
  const r1 = opts.radiusEnd ?? 0.32;
  const color = opts.color ?? [255, 224, 148];
  const opacity = opts.opacity ?? 0.14;
  const basePhase = opts.phase ?? 0;

  for (let i = 0; i < steps; i++) {
    const t = i / (steps - 1);
    const dist = t * length;
    const px = origin[0] + d[0] * dist;
    const py = origin[1] + d[1] * dist;
    const pz = origin[2] + d[2] * dist;
    const fade = Math.sin(t * Math.PI);
    const rad = r0 + (r1 - r0) * t;
    const halfLen = (length / steps) * 0.85;

    target.addStick([px, py, pz], d, halfLen, rad, color, {
      opacity: opacity * (0.25 + 0.75 * fade),
      anim: SplatAnim.Bob,
      flags: SplatFlags.Emissive | SplatFlags.Volumetric | SplatFlags.NoDepth | SplatFlags.NoOutline,
      phase: basePhase + i * 0.35,
      speed: 0.75,
      range: 0.03,
    });
  }
}

/** Emit drifting emissive dust motes / fireflies inside a 3D bounding box. */
export function emitMotes(
  target: SplatBuffer,
  bounds: Bounds3D,
  opts: {
    count?: number;
    radius?: number;
    colors?: readonly Vec3[];
    seed?: number;
  } = {},
): void {
  const count = opts.count ?? 36;
  const radius = opts.radius ?? 0.045;
  const colors = opts.colors ?? [[255, 232, 130], [120, 225, 255], [255, 248, 220]];
  const rand = mulberry32(opts.seed ?? 37);

  for (let i = 0; i < count; i++) {
    const px = bounds.minX + rand() * (bounds.maxX - bounds.minX);
    const py = bounds.minY + rand() * (bounds.maxY - bounds.minY);
    const pz = bounds.minZ + rand() * (bounds.maxZ - bounds.minZ);
    const col = colors[(rand() * colors.length) | 0]!;
    target.addIso([px, py, pz], radius * (0.75 + rand() * 0.5), col, {
      opacity: 0.92,
      anim: SplatAnim.Bob,
      flags: SplatFlags.Emissive | SplatFlags.NoDepth | SplatFlags.NoOutline,
      phase: rand() * Math.PI * 2,
      speed: 0.5 + rand() * 1.1,
      range: 0.08 + rand() * 0.16,
    });
  }
}

/** Emit a painterly clustered tree/bush foliage canopy with GPU wind sway. */
export function emitFoliageCanopy(
  target: SplatBuffer,
  center: Vec3,
  opts: {
    radius?: number;
    height?: number;
    count?: number;
    shadowColor?: Vec3;
    midColor?: Vec3;
    litColor?: Vec3;
    sunDir?: Vec3;
    materialId?: number;
    seed?: number;
  } = {},
): void {
  const r = opts.radius ?? 1.0;
  const h = opts.height ?? 0.8;
  const count = opts.count ?? 90;
  const cDark = opts.shadowColor ?? [32, 62, 46];
  const cMid = opts.midColor ?? [66, 118, 68];
  const cLit = opts.litColor ?? [136, 186, 92];
  const sun = normalize3(opts.sunDir ?? [-0.5, 0.8, 0.4]);
  const matId = opts.materialId ?? 4;
  const rand = mulberry32(opts.seed ?? 99);

  for (let i = 0; i < count; i++) {
    // Fibonacci-like jittered shell distribution for puffy organic canopy
    const u = rand() * 2 - 1;
    const phi = rand() * Math.PI * 2;
    const sr = Math.sqrt(Math.max(0, 1 - u * u)) * (0.65 + 0.35 * rand());
    const nx = sr * Math.cos(phi);
    const ny = u * 0.85;
    const nz = sr * Math.sin(phi);

    const px = center[0] + nx * r;
    const py = center[1] + ny * h;
    const pz = center[2] + nz * r;

    const lit = nx * sun[0] + ny * sun[1] + nz * sun[2] + (rand() - 0.5) * 0.25;
    const col = lit > 0.35 ? cLit : lit < -0.15 ? cDark : cMid;
    const leafR = r * (0.17 + rand() * 0.09);

    target.addDisc([px, py, pz], [nx, ny + 0.3, nz], leafR, leafR * 0.45, col, {
      opacity: 1.0,
      anim: SplatAnim.Wind,
      materialId: matId,
      phase: rand() * Math.PI * 2,
      speed: 1.1 + rand() * 0.6,
      range: 0.035 * r,
    });
  }
}
