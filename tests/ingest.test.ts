import { describe, expect, it } from "vitest";
import { SplatBuffer, SPLAT_STRIDE, unpackRGB } from "../src/core/index";
import {
  bakeSdfToSplats,
  emitCumulusCloud,
  emitFoliageCanopy,
  emitLightShaft,
  emitMotes,
  encodePly,
  opSubtract,
  opUnion,
  parsePly,
  sdBox,
  sdSphere,
  splatsFromDepthMap,
  splatsFromMesh,
} from "../src/ingest/index";

describe("pixelsplat/ingest PLY round-trip", () => {
  it("encodes and parses binary_little_endian 3DGS PLY accurately", () => {
    const src = new SplatBuffer(8);
    src.addIso([1.25, -0.5, 3.75], 0.15, [220, 80, 40], { opacity: 0.9 });
    src.addIso([-2.0, 4.0, 0.25], 0.35, [40, 190, 240], { opacity: 0.65 });

    const bytes = encodePly(src);
    const parsed = parsePly(bytes);
    expect(parsed.count).toBe(2);

    const d = parsed.data;
    expect(d[0]).toBeCloseTo(1.25, 4);
    expect(d[1]).toBeCloseTo(-0.5, 4);
    expect(d[2]).toBeCloseTo(3.75, 4);
    expect(d[3]).toBeCloseTo(0.9, 3);
    const [r, g, b] = unpackRGB(d[7]!);
    expect(Math.abs(r - 220)).toBeLessThanOrEqual(2);
    expect(Math.abs(g - 80)).toBeLessThanOrEqual(2);
    expect(Math.abs(b - 40)).toBeLessThanOrEqual(2);
  });

  it("reads rot_0..3 as (w, x, y, z) and rotates covariance correctly under flipY", () => {
    // Binary 3DGS PLY: x y z scale_0..2 (log) rot_0..3 (w, x, y, z)
    const writePly = (rows: number[][]): Uint8Array => {
      const names = ["x", "y", "z", "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3"];
      const header = new TextEncoder().encode(
        ["ply", "format binary_little_endian 1.0", `element vertex ${rows.length}`,
          ...names.map((n) => `property float ${n}`), "end_header\n"].join("\n"),
      );
      const out = new Uint8Array(header.length + rows.length * names.length * 4);
      out.set(header);
      const view = new DataView(out.buffer, header.length);
      rows.flat().forEach((v, i) => view.setFloat32(i * 4, v, true));
      return out;
    };
    const cov = (d: Float32Array, i = 0) => {
      const o = i * SPLAT_STRIDE;
      return [d[o + 4]!, d[o + 5]!, d[o + 6]!, d[o + 8]!, d[o + 9]!, d[o + 10]!];
    };
    const logS = [Math.log(2), Math.log(0.5), Math.log(1)];

    // 45° about Z, scales (2, 0.5, 1): Σ = R diag(4, 0.25, 1) Rᵀ
    const h = Math.PI / 8;
    const zRot = cov(parsePly(writePly([[0, 0, 0, ...logS, Math.cos(h), 0, 0, Math.sin(h)]])).data);
    [2.125, 1.875, 0, 2.125, 0, 1].forEach((v, i) => expect(zRot[i]).toBeCloseTo(v, 5));

    // Arbitrary rotation: flipY must equal a 180° turn about X applied to position and covariance
    const bytes = writePly([[1, 2, 3, ...logS, 0.8, 0.3, 0.4, 0.33]]);
    const plain = parsePly(bytes).data;
    const flipped = parsePly(bytes, { flipY: true }).data;
    expect([flipped[0], flipped[1], flipped[2]]).toEqual([1, -2, -3]);
    const c = cov(plain);
    const expected = [c[0]!, -c[1]!, -c[2]!, c[3]!, c[4]!, c[5]!];
    cov(flipped).forEach((v, i) => expect(v).toBeCloseTo(expected[i]!, 5));
  });

  it("parses ASCII PLY with uchar RGB colors", () => {
    const ascii = [
      "ply",
      "format ascii 1.0",
      "element vertex 2",
      "property float x",
      "property float y",
      "property float z",
      "property uchar red",
      "property uchar green",
      "property uchar blue",
      "end_header",
      "1.0 2.0 3.0 255 128 0",
      "-1.0 0.5 0.0 10 20 30",
    ].join("\n");

    const parsed = parsePly(new TextEncoder().encode(ascii));
    expect(parsed.count).toBe(2);
    expect(unpackRGB(parsed.data[7]!)).toEqual([255, 128, 0]);
    expect(unpackRGB(parsed.data[SPLAT_STRIDE + 7]!)).toEqual([10, 20, 30]);
  });
});

describe("pixelsplat/ingest mesh, depth map, SDF, and emitters", () => {
  it("samples area-weighted surface splats from a triangle mesh", () => {
    // 2x2 unit quad on XZ plane (area = 4)
    const positions = new Float32Array([
      -1, 0, -1,
       1, 0, -1,
       1, 0,  1,
      -1, 0,  1,
    ]);
    const indices = new Uint16Array([0, 1, 2, 0, 2, 3]);
    const splats = splatsFromMesh({ positions, indices }, { spacing: 0.25, seed: 42 });
    expect(splats.count).toBeGreaterThan(40);
    const b = splats.bounds();
    expect(b.minY).toBeCloseTo(0, 4);
    expect(b.maxY).toBeCloseTo(0, 4);
  });

  it("lifts an elevation heightmap into 3D surface splats", () => {
    const w = 8, h = 8;
    const heights = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        heights[y * w + x] = Math.sin(x * 0.5) + Math.cos(y * 0.5);
      }
    }
    const splats = splatsFromDepthMap({ width: w, height: h, heights, cellSize: 0.5 });
    expect(splats.count).toBe(64);
  });

  it("bakes CSG SDF geometry onto the zero isosurface", () => {
    const field = (x: number, y: number, z: number) => {
      const box = { d: sdBox(x, y, z, 0, 0, 0, 1, 1, 1, 0.1), color: [140, 130, 160] as const, materialId: 1 };
      const carved = opSubtract(box, sdSphere(x, y, z, 0, 0, 0, 0.9));
      const orb = { d: sdSphere(x, y, z, 0, 0, 0, 0.45), color: [255, 190, 80] as const, materialId: 2, emissive: true };
      return opUnion(carved, orb);
    };
    const splats = bakeSdfToSplats(
      field,
      { minX: -1.2, maxX: 1.2, minY: -1.2, maxY: 1.2, minZ: -1.2, maxZ: 1.2 },
      { spacing: 0.25, shadowSteps: 8 },
    );
    expect(splats.count).toBeGreaterThan(100);
  });

  it("emits cumulus clouds, light shafts, motes, and foliage canopies", () => {
    const buf = new SplatBuffer();
    emitCumulusCloud(buf, [0, 5, 0], { puffs: 8 });
    emitLightShaft(buf, [2, 4, 0], [-1, -1, 0], { steps: 10 });
    emitMotes(buf, { minX: -2, maxX: 2, minY: 0, maxY: 3, minZ: -2, maxZ: 2 }, { count: 12 });
    emitFoliageCanopy(buf, [0, 2, 0], { count: 30 });
    expect(buf.count).toBe(8 + 10 + 12 + 30);
  });
});
