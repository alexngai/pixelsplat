# pixelsplat

Zero-dependency TypeScript + WebGL2 library for **pixel-art 3D Gaussian splats**. Render whole splat scenes with a pixel-art finish, or add depth-aware lights, cloud shadows and volumetric fog on top of an existing isometric or 3D engine (such as [`pixelworld`](https://github.com/alexngai/pixelworld)).

<table>
  <tr>
    <td><img src="docs/images/standalone-ruin.png" alt="SDF ruin rendered by PixelSplatRenderer with the Twilight Cathedral palette"></td>
    <td><img src="docs/images/hybrid-night.png" alt="Isometric courtyard lit at night by HybridOverlayRenderer"></td>
  </tr>
  <tr>
    <td align="center"><b>Standalone</b>: <code>PixelSplatRenderer</code> drawing an SDF-baked ruin with an OKLab palette, Bayer dither and outlines</td>
    <td align="center"><b>Hybrid</b>: <code>HybridOverlayRenderer</code> adding lamps, a headlight, mist and fireflies to a baked isometric frame</td>
  </tr>
</table>

## Demos

<table>
  <tr>
    <td><img src="docs/images/standalone-raw.png" alt="Raw 3DGS view of the ruin scene"></td>
    <td><img src="docs/images/standalone-terrain.png" alt="Height-field island turned into splats"></td>
    <td><img src="docs/images/standalone-crystal.png" alt="Triangle mesh sampled into splats"></td>
  </tr>
  <tr>
    <td align="center">The ruin's raw splats, before palette, dither and outlines</td>
    <td align="center"><code>splatsFromDepthMap</code>: a height field lifted to disc splats, with cloud emitters</td>
    <td align="center"><code>splatsFromMesh</code>: a triangle mesh sampled into disc splats</td>
  </tr>
  <tr>
    <td><img src="docs/images/hybrid-baked.png" alt="The host's baked isometric frame without overlays"></td>
    <td><img src="docs/images/hybrid-day.png" alt="Day palette with drifting cloud shadows"></td>
    <td><img src="docs/images/hybrid-splats.png" alt="The light and volumetric buffers alone"></td>
  </tr>
  <tr>
    <td align="center">The host's baked frame on its own</td>
    <td align="center">Day palette: cloud shadows step shades down, cloud puffs are depth-tested volumetrics</td>
    <td align="center">The light and half-res volumetric buffers alone</td>
  </tr>
</table>

Both demos build to single self-contained HTML files:

```bash
npm ci && npm run build:examples
```

Then open `examples/standalone/dist/index.html` or `examples/hybrid/dist/index.html` in a browser. Drag to orbit (standalone) or pan (hybrid), scroll to zoom; the side panel switches scenes, palettes, view modes and each pipeline stage.

## Install

```bash
npm install pixelsplat
```

ESM only. Rendering needs WebGL2; when `EXT_color_buffer_float` is available (nearly all WebGL2 devices) outlines use 16-bit depth. `pixelsplat/core`, `pixelsplat/ingest` and the palette helpers also run in Node, so you can bake splats offline.

| Import | Contents |
|---|---|
| `pixelsplat/core` | `SplatBuffer`, `SplatAnim`, `SplatFlags`, `DepthSorter`, `createOrbitCamera`, matrix and covariance helpers, `SpatialChunkGrid` frustum culling |
| `pixelsplat/look` | `createPalette`, built-in `PALETTES`, OKLab helpers, the Bayer, palette and cleanup GLSL |
| `pixelsplat/renderer` | `PixelSplatRenderer` (standalone), `HybridOverlayRenderer` (overlay) |
| `pixelsplat/ingest` | `parsePly` / `encodePly`, `splatsFromMesh`, `splatsFromDepthMap`, `bakeSdfToSplats` and SDF primitives, emitters |
| `pixelsplat` | all of the above |

## Standalone rendering

```ts
import { createOrbitCamera } from "pixelsplat/core";
import { PALETTES } from "pixelsplat/look";
import { PixelSplatRenderer } from "pixelsplat/renderer";
import { parsePly } from "pixelsplat/ingest";

const canvas = document.querySelector<HTMLCanvasElement>("#view")!;
const renderer = new PixelSplatRenderer(canvas);
renderer.upload(parsePly(await (await fetch("/scene.ply")).arrayBuffer(), { flipY: true }));

function frame(ms: number) {
  const cam = createOrbitCamera({
    target: [0, 1, 0],
    dist: 8,
    yaw: ms * 0.0003,
    pitch: 0.3,
    width: canvas.width,
    height: canvas.height,
  });
  renderer.render(cam, { pixelSize: 3, palette: PALETTES.twilightCathedral, time: ms * 0.001 });
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
```

Each frame the renderer sorts splats back to front on the CPU, rasterizes them at art resolution (canvas size ÷ `pixelSize`), resolves outlines, palette and dither, removes isolated flickering pixels, and upscales with nearest-neighbour filtering. Call `upload()` again whenever the buffer changes, and `dispose()` to free GPU resources. `render()` returns `{ fps, totalSplats, visibleSplats, sortMs, renderWidth, renderHeight }`.

| Option | Default | |
|---|---|---|
| `pixelSize` | `3` | Canvas pixels per art pixel |
| `width`, `height` | from `pixelSize` | Explicit art resolution |
| `palette` | `null` | An `OklabPalette` (≤ 64 colors) to quantize to; `null` keeps full color |
| `dither` | `0.75` | 4×4 Bayer dither strength between the two nearest palette colors |
| `outlineStrength` | `0.7` | Silhouette and material-boundary outline darkness |
| `outlineThreshold` | `0.015` | Depth jump (fraction of `near`–`far`) that counts as a silhouette |
| `snapCenters` | `true` | Snap splat centers to pixel centers to stop sub-pixel crawl |
| `cleanup` | `true` | Absorb isolated 1–2 px specks that flicker under camera motion |
| `background` | `[0.03, 0.03, 0.05]` | Background RGB, 0–1 |
| `time` | `0` | Seconds, drives GPU splat animation |
| `dilate` | `0.25` | Anti-aliasing covariance dilation in px² |
| `maxRadiusPx` | `96` | Clamp on a splat's radius in art pixels, limits overdraw near the camera |
| `viewMode` | `"final"` | `"final"`, `"raw"` (splats only) or `"depth"` |

Built-in palettes: `twilightCathedral`, `mossRuins`, `emberForge`, `parisianDay`, `oneBitInk`. Make your own with `createPalette([0x0c1014, "#e8eed8", ...], "Name")`.

**Cameras.** `createOrbitCamera({ target, dist, yaw, pitch, width, height, fovYDeg = 45, ortho = false, near = 0.1, far = 200 })` returns a `SplatCamera`. To use your own camera, pass `{ view, proj, eye, ortho, focalY, near, far }`: column-major matrices, and `focalY` in canvas pixels (`height / (2 tan(fovY / 2))`), or pixels per world unit when `ortho` is true.

## Authoring splats

```ts
import { SplatAnim, SplatBuffer, SplatFlags } from "pixelsplat/core";

const splats = new SplatBuffer();
// Colors are sRGB 0–255
splats.addIso([0, 2, 0], 0.15, [255, 200, 120], { anim: SplatAnim.Flicker, speed: 6, range: 0.05 });
splats.addDisc([1, 0, 0], [0, 1, 0], 0.3, 0.04, [90, 140, 80]); // normal, radius, thickness
splats.addStick([0, 1, 1], [0, 1, 0], 0.5, 0.05, [200, 180, 150]); // direction, half-length, radius
splats.addEllipsoid([2, 1, 0], [0, 0, 0, 1], [0.3, 0.1, 0.2], [180, 180, 200], { materialId: 7 }); // quat (x, y, z, w), std-dev scales
splats.addIso([0, 1, 0], 0.6, [200, 210, 230], {
  opacity: 0.3,
  flags: SplatFlags.Volumetric | SplatFlags.NoDepth | SplatFlags.NoOutline,
});
```

A splat is 16 floats (64 bytes): position, opacity, 3×3 covariance, packed color, packed animation/flags/material id, and four animation parameters. Animation runs in the vertex shader, so animated splats cost nothing on the CPU.

| `anim` | Motion (parameters `phase`, `speed`, `range`, `extra`) |
|---|---|
| `SplatAnim.Bob` | Vertical sine bob of amplitude `range` |
| `SplatAnim.Wind` | Sway in x and z of amplitude `range` |
| `SplatAnim.Flicker` | Brightness flicker with a small vertical jitter |
| `SplatAnim.Drift` | Loops along +x across a span of `extra` world units, bobbing by `range` |

| `flags` | Effect |
|---|---|
| `SplatFlags.NoDepth` | Not written to the outline/cleanup depth (mist, halos, god rays) |
| `SplatFlags.Volumetric` | Fades out near the camera, so you can fly through it |
| `SplatFlags.NoOutline` | Never outlined |
| `SplatFlags.Emissive` | Stored, but not read by the renderer yet |

`materialId` (0–4095) marks object boundaries: the resolve pass outlines pixels where neighbouring material ids differ.

## Importing content

```ts
import {
  bakeSdfToSplats, emitCumulusCloud, opSubtract, opUnion, parsePly, sdBox, sdSphere,
  splatsFromDepthMap, splatsFromMesh,
} from "pixelsplat/ingest";

// 3DGS captures (binary little-endian or ASCII). flipY turns Y-down captures upright (a 180° turn about X).
const scene = parsePly(plyBytes, { flipY: true, minOpacity: 0.05 });

// Any triangle mesh: positions, plus optional indices, normals and colors. `target` appends to a buffer.
splatsFromMesh({ positions, indices, normals }, { spacing: 0.08, target: scene });

// Height fields and DSM tiles, with optional aligned RGBA imagery
const terrain = splatsFromDepthMap({ width: 256, height: 256, heights, rgba, cellSize: 0.25, stride: 2 });

// Signed distance fields: combine primitives, then bake with AO and cast shadows
const ruin = bakeSdfToSplats(
  (x, y, z) =>
    opUnion(
      opSubtract({ d: sdBox(x, y, z, 0, 1, 0, 1, 1, 1, 0.05), color: [140, 130, 160], materialId: 1 }, sdSphere(x, y, z, 0, 1.6, 0, 0.9)),
      { d: sdSphere(x, y, z, 0, 0.6, 0, 0.35), color: [255, 190, 80], materialId: 2, emissive: true },
    ),
  { minX: -1.5, maxX: 1.5, minY: -0.2, maxY: 2.2, minZ: -1.5, maxZ: 1.5 },
  { spacing: 0.1 },
);

// Procedural emitters append to an existing buffer
emitCumulusCloud(terrain, [0, 6, 0], { radius: 2.5 });
```

Also available: `emitLightShaft`, `emitMotes`, `emitFoliageCanopy`, and the SDF primitives `sdCylinderY`, `sdCapsule`, `sdTorusY` with `opSmoothUnion`. `encodePly` writes a standard 3DGS `.ply`. Ingest runs on the CPU, so bake large SDF volumes offline or in a worker.

## Hybrid overlay

`HybridOverlayRenderer` doesn't draw your geometry. It reads the palette indices and depth your engine already rendered and adds:

- **Lights** that step each pixel up its palette ramp and tint it, instead of adding blurry color.
- **Shadows** (clouds, for example) that step shades down.
- **Volumetric splats** (fog, mist, glows, clouds) softly occluded by scene depth, drawn at half resolution by default.

The output stays inside the host's palette. Each frame: call `beginFrame()`, push lights and volumetrics, then call the `render*` method that matches your engine's output.

| Method | Host input | Light `x, y, z` | Volumetric `posX, posY` and `depth` |
|---|---|---|---|
| `renderIsometric` | One baked RGBA8 tile (`IsometricTarget`) | Iso `u, v, h` | Absolute screen art px; iso depth `u + v + h/3` |
| `renderComposedIsometric` | Full-view frame with 24-bit depth (`ComposedIsometricTarget`, such as pixelworld's overlay pass) | Iso `u, v, h` | Absolute screen art px; iso depth |
| `renderPerspective` | Low-res 3D G-buffer (`PerspectiveTarget`) | World `x, y, z` | NDC; positive view-space Z |

- `pushLight(x, y, z, radiusHoriz, radiusVert, strength, isShadow, r, g, b, coneAngle?, coneFocus?)`: color is 0–1. A `coneFocus` above 0 turns it into a soft cone facing `coneAngle` (radians, in the ground plane). Shadows ignore height but are only drawn near `z`, so push them at the height of the ground they fall on.
- `pushVolumetric(posX, posY, depth, thickness, rx, ry, angleRad, r, g, b, opacity)`: `rx` and `ry` are standard deviations in the host's art (or G-buffer) pixels, whatever `halfResVol` is. `thickness` is the depth range over which the splat fades as it passes behind geometry.
- Up to 1024 lights and 4096 volumetrics per frame; `push*` returns `false` when full.

### Isometric tile

The iso projection is pixelworld's `ISO_PROJECTION`: `sx = 16(u − v)`, `sy = 8(u + v) − 8h`, `depth = u + v + h/3`. The baked tile is RGBA8 with R = palette index, G/B = depth above `depthBase` as 8.8 fixed point, A = coverage. The 256×1 palette has the background at index 0 and ramps at `1 + ramp × shades + shade`, where shade 0 is the outline and shades 1 to `shades − 1` run dark to bright. Indices 253–255 are drawn unlit.

```ts
import { HybridOverlayRenderer } from "pixelsplat/renderer";

const overlay = new HybridOverlayRenderer(gl);
const iso = (u: number, v: number, h: number) => [16 * (u - v), 8 * (u + v) - 8 * h, u + v + h / 3] as const;

function frame() {
  overlay.beginFrame();
  // A warm street lamp at (u, v, h) = (4.4, 6.2, 1.4) and its glow halo just in front of it
  overlay.pushLight(4.4, 6.2, 1.4, 3.1, 2.6, 1.5, false, 1.0, 0.72, 0.34);
  const [sx, sy, depth] = iso(4.4, 6.2, 1.4);
  overlay.pushVolumetric(sx, sy, depth + 0.25, 1.4, 9, 9, 0, 1.0, 0.72, 0.34, 0.45);
  // A cloud shadow, pushed at ground height
  overlay.pushLight(cloudU, cloudV, 0.5, 2.8, 4.0, 0.6, true, 0, 0, 0);

  overlay.renderIsometric(
    { bakedTex, paletteTex, width: 380, height: 260, originX: -190, originY: -78, depthBase: -12, shades: 6 },
    { night: true, zoom: 2.5 },
  );
  requestAnimationFrame(frame);
}
```

[`examples/hybrid/main.ts`](examples/hybrid/main.ts) has the full scene, including how it bakes the test tile.

### pixelworld overlay pass

pixelworld's overlay screen pass hands you its composed frame each frame. Return this from a layer's `screenPass(frame)`; pixelworld restores its own GL state after the pass. Fractional view origins (smooth scrolling) are handled, so lights stay locked to art pixels. Lit pixels move by the palette step instead of being replaced, so pixelworld's board decals and underlay stay visible under lights, and sprites with their own palette are stepped in `entityRow`.

```ts
import type { OverlayPassContext, ScreenPass } from "pixelworld";
import { projectionInverse } from "pixelworld/grid";
import { HybridOverlayRenderer } from "pixelsplat/renderer";

let overlay: HybridOverlayRenderer | null = null;

const pass: ScreenPass = {
  type: "overlay",
  draw(ctx: OverlayPassContext) {
    overlay ??= new HybridOverlayRenderer(ctx.gl);
    overlay.beginFrame();
    // pushLight / pushVolumetric for this frame
    overlay.renderComposedIsometric(
      {
        frameTex: ctx.frameTex, colorTex: ctx.colorTex, paletteTex: ctx.paletteTex, lutRow: ctx.lutRow, entityRow: ctx.entityRow,
        width: ctx.width, height: ctx.height, origin: ctx.origin, zoom: ctx.zoom, depthRange: ctx.depthRange,
        projX: ctx.projection.x, projY: ctx.projection.y, invProj: projectionInverse(ctx.projection),
      },
      { night: ctx.night, outputFramebuffer: ctx.outputFb },
    );
  },
};
```

The overlay hook is on pixelworld's `feat/overlay-screen-pass` branch; its [`docs/pixelsplat.md`](https://github.com/alexngai/pixelworld/blob/feat/overlay-screen-pass/docs/pixelsplat.md) has a complete layer.

### Perspective G-buffer

`renderPerspective` takes a low-res G-buffer (`gbufTex` RGBA8: R = palette index, G/B = 16-bit linear depth over `[0, farPlane]`, A = coverage) and your camera (`view`, `proj`, `invView`, `camForward`, `camUp`, `camRight`, `fovYRad`, `farPlane`). It draws a stylized sky, distance outlines and haze, lights and volumetrics, then the speck cleanup pass. No example scene ships for this path yet.

### Options

| Option | Default | |
|---|---|---|
| `viewMode` | `"hybrid"` | `"hybrid"`, `"baked"` (host only), `"depth"` or `"splats"` (light and volumetric buffers only) |
| `night` | `false` | Stronger lamp tint for night palettes |
| `bayerQuantize` | `true` | Dither light steps and volumetric alpha into 4 levels with a 4×4 Bayer matrix, and snap volumetric centers to pixels |
| `halfResVol` | `true` | Draw volumetrics at half resolution (a quarter of the fill) |
| `cleanup` | `true` | Speck cleanup (perspective only) |
| `zoom`, `panX`, `panY` | `2`, `0`, `0` | Where the tile lands on the canvas (`renderIsometric` only) |
| `outputFramebuffer` | `null` | Draw target; `null` is the canvas |
| `outputWidth`, `outputHeight` | drawing buffer size (composed: target size) | Output viewport |

## Known limitations

- `encodePly` writes axis-aligned scales; splat rotation isn't exported yet.
- Splats are sorted on the CPU by their rest positions, so `Drift` splats with a large `extra` span can draw in the wrong order against nearby geometry.
- `SplatFlags.Emissive` isn't read by the renderer yet.
- Material outlines compare only the low 8 bits of `materialId`.
- `renderPerspective`'s sky, haze and outline distances are tuned for scenes a few dozen units across.

## Development

```bash
npm run check           # typecheck, unit tests, ESM and .d.ts build
npm run build:examples  # bundle the browser demos
```

A version bump on `main` is published to npm by GitHub Actions; see [RELEASING.md](RELEASING.md).

## License

[MIT](LICENSE)
