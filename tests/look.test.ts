import { describe, expect, it } from "vitest";
import {
  PALETTES,
  createPalette,
  nearestPaletteIndices,
  oklabDistanceSq,
  rgbToOklab,
} from "../src/look/index";

describe("pixelsplat/look OKLab & palettes", () => {
  it("converts black and white to canonical OKLab lightness 0 and 1", () => {
    const black = rgbToOklab(0, 0, 0);
    const white = rgbToOklab(1, 1, 1);
    expect(black[0]).toBeCloseTo(0, 5);
    expect(white[0]).toBeCloseTo(1, 5);
    expect(Math.abs(white[1])).toBeLessThan(1e-4);
    expect(Math.abs(white[2])).toBeLessThan(1e-4);
  });

  it("matches exact and intermediate colors perceptually in OKLab", () => {
    const pal = createPalette(["#000000", "#ff0000", "#00ff00", "#0000ff", "#ffffff"]);
    expect(nearestPaletteIndices([1, 0, 0], pal).first).toBe(1);
    expect(nearestPaletteIndices([0, 0.95, 0.05], pal).first).toBe(2);

    const bw = createPalette(["#000000", "#ffffff"]);
    const mid = nearestPaletteIndices([0.5, 0.5, 0.5], bw);
    expect([0, 1]).toContain(mid.first);
    expect(mid.mix).toBeGreaterThan(0.25);
    expect(oklabDistanceSq(rgbToOklab(1, 0, 0), rgbToOklab(0, 1, 0))).toBeGreaterThan(0.1);
  });

  it("exposes valid built-in palettes", () => {
    expect(PALETTES.twilightCathedral.count).toBeGreaterThan(10);
    expect(PALETTES.oneBitInk.count).toBe(2);
    expect(PALETTES.mossRuins.rgba.length).toBe(PALETTES.mossRuins.count * 4);
  });
});
