import type { Vec3 } from "../core/types.js";

export interface OklabPalette {
  readonly name: string;
  readonly count: number;
  readonly hex: readonly number[];
  /** Float32 RGB channels in [0, 1], length = count * 3. */
  readonly rgb: Float32Array;
  /** Precomputed OKLab coordinates (L, a, b), length = count * 3. */
  readonly oklab: Float32Array;
  /** Packed RGBA8 texture bytes (count x 1). */
  readonly rgba: Uint8Array;
}

/** Parse a 0xRRGGBB number or "#rrggbb" hex string into [r, g, b] in [0..255]. */
export function parseHexColor(color: number | string): [number, number, number] {
  const n =
    typeof color === "number"
      ? color >>> 0
      : parseInt(color.replace(/^#/, ""), 16) >>> 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** Convert sRGB [0..1] to Björn Ottosson's perceptual OKLab [L, a, b]. */
export function rgbToOklab(r: number, g: number, b: number): [number, number, number] {
  const lr = srgbToLinear(Math.max(0, Math.min(1, r)));
  const lg = srgbToLinear(Math.max(0, Math.min(1, g)));
  const lb = srgbToLinear(Math.max(0, Math.min(1, b)));

  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);

  return [
    0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
  ];
}

/** Squared perceptual distance in OKLab (with optional lightness emphasis). */
export function oklabDistanceSq(a: Vec3, b: Vec3, lightnessWeight = 1.25): number {
  const dL = a[0] - b[0];
  const da = a[1] - b[1];
  const db = a[2] - b[2];
  return lightnessWeight * dL * dL + da * da + db * db;
}

/** Build an {@link OklabPalette} from an array of 0xRRGGBB or "#rrggbb" colors (max 64 for fast GPU OKLab lookup). */
export function createPalette(colors: readonly (number | string)[], name = "Custom"): OklabPalette {
  const count = Math.max(1, Math.min(64, colors.length));
  const hex: number[] = new Array(count);
  const rgb = new Float32Array(count * 3);
  const oklab = new Float32Array(count * 3);
  const rgba = new Uint8Array(count * 4);

  for (let i = 0; i < count; i++) {
    const [r8, g8, b8] = parseHexColor(colors[i]!);
    hex[i] = (r8 << 16) | (g8 << 8) | b8;
    const r = r8 / 255, g = g8 / 255, b = b8 / 255;
    rgb[i * 3] = r;
    rgb[i * 3 + 1] = g;
    rgb[i * 3 + 2] = b;
    const [L, a, ob] = rgbToOklab(r, g, b);
    oklab[i * 3] = L;
    oklab[i * 3 + 1] = a;
    oklab[i * 3 + 2] = ob;
    rgba[i * 4] = r8;
    rgba[i * 4 + 1] = g8;
    rgba[i * 4 + 2] = b8;
    rgba[i * 4 + 3] = 255;
  }

  return { name, count, hex, rgb, oklab, rgba };
}

/** Find the nearest (and second-nearest) palette indices for an sRGB [0..1] color in OKLab space. */
export function nearestPaletteIndices(
  rgb: Vec3,
  palette: OklabPalette,
): { first: number; second: number; mix: number } {
  const lab = rgbToOklab(rgb[0], rgb[1], rgb[2]);
  let best = 0;
  let second = 0;
  let d1 = Infinity;
  let d2 = Infinity;

  for (let i = 0; i < palette.count; i++) {
    const o = i * 3;
    const d = oklabDistanceSq(lab, [palette.oklab[o]!, palette.oklab[o + 1]!, palette.oklab[o + 2]!]);
    if (d < d1) {
      d2 = d1;
      second = best;
      d1 = d;
      best = i;
    } else if (d < d2) {
      d2 = d;
      second = i;
    }
  }

  const denom = Math.sqrt(d1) + Math.sqrt(d2);
  const mix = denom > 1e-6 ? Math.sqrt(d1) / denom : 0;
  return { first: best, second, mix };
}

/** Built-in curated pixel-art palettes ready for standalone scenes or `.ply` stylization. */
export const PALETTES = {
  /** Slate-violet cathedral ruins with stained-glass rainbow & damp moss accents. */
  twilightCathedral: createPalette(
    [
      0x07060c, 0x181526, 0x2b2640, 0x453e63, 0x6c658c, 0xa49ec2, 0xd9d4eb,
      0x1d3630, 0x3b6b50, 0x6ba66a,
      0xe83b5b, 0xff8c38, 0xffe45e, 0x3ed98a, 0x47c6ff, 0xb85cff, 0xfff7e0,
    ],
    "Twilight Cathedral",
  ),
  /** Deep forest moss, weathered stone, warm torchlight & glowing crimson berries. */
  mossRuins: createPalette(
    [
      0x0a1012, 0x182624, 0x284234, 0x446e42, 0x7ba356, 0xc3db88, 0xeff5d0,
      0x343840, 0x5c636e, 0x8f98a3, 0xc7ced4,
      0x4a141c, 0xa82834, 0xe8643c, 0xffbd4a, 0xfff1b8,
    ],
    "Moss Ruins",
  ),
  /** Volcanic charcoal & glowing forge embers. */
  emberForge: createPalette(
    [
      0x0d090a, 0x21181c, 0x3b2d33, 0x5e4c52, 0x8c787c, 0xc2b2b0,
      0x451214, 0x8c221c, 0xd44e24, 0xf28b30, 0xffd15c, 0xfff4c4,
    ],
    "Ember Forge",
  ),
  /** Warm Parisian limestone daylight with slate roofs & river teal. */
  parisianDay: createPalette(
    [
      0x18202c, 0x2b3648, 0x4b5c73, 0x7b91ab, 0xb5c9d9, 0xe8eff2,
      0x4c4338, 0x7d705c, 0xab9c82, 0xd4c7ab, 0xf0e8d4,
      0x1f3636, 0x355c58, 0x54857c,
      0x274026, 0x466e38, 0x729c52,
      0xb54830, 0xe68b4c, 0xffe08a,
    ],
    "Parisian Day",
  ),
  /** Classic 1-bit crisp monochrome ink & paper. */
  oneBitInk: createPalette([0x0c1014, 0xe8eed8], "1-Bit Ink"),
} as const;
