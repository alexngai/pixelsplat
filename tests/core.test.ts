import { describe, expect, it } from "vitest";
import {
  DepthSorter,
  SpatialChunkGrid,
  SplatAnim,
  SplatBuffer,
  SplatFlags,
  axialCovariance,
  createOrbitCamera,
  isoCovariance,
  mulMat4,
  packMeta,
  packRGB,
  quatScaleCovariance,
  unpackMeta,
  unpackRGB,
} from "../src/core/index";

describe("pixelsplat/core math & packing", () => {
  it("round-trips packRGB and packMeta exactly through float32", () => {
    const samples: [number, number, number][] = [
      [0, 0, 0],
      [255, 255, 255],
      [18, 127, 240],
      [232, 59, 91],
    ];
    for (const [r, g, b] of samples) {
      const f32 = new Float32Array([packRGB(r, g, b)])[0]!;
      expect(unpackRGB(f32)).toEqual([r, g, b]);
    }

    const metaVal = packMeta(SplatAnim.Wind, SplatFlags.Emissive | SplatFlags.Volumetric, 321);
    const metaF32 = new Float32Array([metaVal])[0]!;
    expect(unpackMeta(metaF32)).toEqual({
      anim: SplatAnim.Wind,
      flags: SplatFlags.Emissive | SplatFlags.Volumetric,
      materialId: 321,
    });
  });

  it("builds valid symmetric 3x3 covariance matrices", () => {
    const iso = isoCovariance(0.5);
    expect(iso).toEqual([0.25, 0, 0, 0.25, 0, 0.25]);

    const disc = axialCovariance([0, 1, 0], 0.1, 0.5);
    expect(disc[0]).toBeCloseTo(0.25, 6);
    expect(disc[3]).toBeCloseTo(0.01, 6);
    expect(disc[5]).toBeCloseTo(0.25, 6);
    expect(disc[1]).toBeCloseTo(0, 6);

    // 90-deg rotation around Z swaps X and Y scales
    const q = Math.SQRT1_2;
    const rotated = quatScaleCovariance(0, 0, q, q, 2, 0.5, 1);
    expect(rotated[0]).toBeCloseTo(0.25, 5); // X now gets Y's 0.5^2
    expect(rotated[3]).toBeCloseTo(4.0, 5);  // Y now gets X's 2^2
    expect(rotated[5]).toBeCloseTo(1.0, 5);
  });
});

describe("SplatBuffer & DepthSorter", () => {
  it("stores, grows, bounds, and packs splats into RGBA32F", () => {
    const buf = new SplatBuffer(16);
    for (let i = 0; i < 40; i++) {
      buf.addIso([i, -i * 0.5, i * 0.25], 0.2, [100, 150, 200]);
    }
    expect(buf.count).toBe(40);
    const b = buf.bounds();
    expect(b.minX).toBe(0);
    expect(b.maxX).toBe(39);
    expect(b.minY).toBeCloseTo(-19.5, 5);
    expect(b.maxZ).toBeCloseTo(9.75, 5);

    const tex = buf.toRGBA32FTexture(512);
    expect(tex.width).toBe(2048);
    expect(tex.height).toBe(1);
    expect(tex.data[0]).toBe(0);
    expect(tex.data[16]).toBe(1);
  });

  it("sorts back-to-front in O(N) and clips splats behind the camera", () => {
    const buf = new SplatBuffer(16);
    // Camera at (0, 0, 10) looking at (0, 0, 0) -> smaller z is farther away
    buf.addIso([0, 0, 2], 0.2, [255, 0, 0]);   // idx 0: dist 8 (closest in front)
    buf.addIso([0, 0, -5], 0.2, [0, 255, 0]);  // idx 1: dist 15 (farthest)
    buf.addIso([0, 0, 0], 0.2, [0, 0, 255]);   // idx 2: dist 10 (middle)
    buf.addIso([0, 0, 15], 0.2, [255, 255, 0]); // idx 3: behind camera!

    const cam = createOrbitCamera({ target: [0, 0, 0], dist: 10, yaw: 0, pitch: 0, width: 320, height: 240 });
    const sorter = new DepthSorter(1024);
    const res = sorter.sortBuffer(buf, cam.view, cam.near);

    expect(res.count).toBe(3);
    expect(Array.from(res.order)).toEqual([1, 2, 0]);
  });

  it("sorts arbitrary depth arrays both ascending and descending", () => {
    const depths = new Float32Array([5.2, 1.1, 9.8, 3.4, 7.6]);
    const sorter = new DepthSorter(1024);
    expect(Array.from(sorter.sortDepths(depths, 5, true).order)).toEqual([1, 3, 0, 4, 2]);
    expect(Array.from(sorter.sortDepths(depths, 5, false).order)).toEqual([2, 4, 0, 3, 1]);
  });
});

describe("SpatialChunkGrid frustum culling", () => {
  it("culls chunks behind or outside the camera frustum", () => {
    const grid = new SpatialChunkGrid<string>(4);
    grid.insert("center", 0, 0, 0, 1, 1);
    grid.insert("behind", 0, 0, 25, 1, 1);
    grid.insert("far-right", 80, 0, 0, 1, 1);

    const cam = createOrbitCamera({ target: [0, 0, 0], dist: 10, yaw: 0, pitch: 0, width: 320, height: 240 });
    const visible = grid.queryFrustum(cam.view, cam.proj);
    const items = visible.flatMap((c) => c.items);
    expect(items).toContain("center");
    expect(items).not.toContain("behind");
    expect(items).not.toContain("far-right");

    // Sanity check mulMat4
    const vp = mulMat4(cam.proj, cam.view);
    expect(vp.length).toBe(16);
  });
});
