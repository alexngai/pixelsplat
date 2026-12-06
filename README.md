# pixelsplat

Zero-dependency TypeScript & WebGL2 library for **pixel-art 3D Gaussian splats** — supporting both **standalone full-scene splat rendering** and **hybrid depth-composited lighting & volumetrics** over existing isometric or 3D engines (such as [`pixelworld`](https://github.com/alexngai/pixelworld)).

## Features

- **Core (`pixelsplat/core`)**
  - Compact 16-float (`64 B`) [`SplatBuffer`](src/core/buffer.ts) with symmetric 3×3 covariance (`addIso`, `addDisc`, `addStick`, `addEllipsoid`) and GPU procedural animation fields (`Bob`, `Wind`, `Flicker`, `Drift`).
  - Zero-allocation $O(N)$ counting/bucket [`DepthSorter`](src/core/sort.ts).
  - 6-plane Gribb-Hartmann frustum culling & [`SpatialChunkGrid`](src/core/spatial.ts).
- **Pixel-Art Finish (`pixelsplat/look`)**
  - Perceptual **OKLab** palette quantization ([`createPalette`](src/look/palette.ts), built-in `PALETTES`) + 4×4 ordered Bayer dithering.
  - 8-neighbor depth- & luminance-guarded orphan-speck anti-flicker cleanup (`ORPHAN_CLEANUP_FS`).
- **WebGL2 Renderers (`pixelsplat/renderer`)**
  - [`PixelSplatRenderer`](src/renderer/fullRenderer.ts) — Standalone full-scene 3D covariance Jacobian splat renderer with pixel-center snapping, distance-faded anti-pillow-shading outlines, OKLab Bayer resolve, and `CLEAN_FS`.
  - [`HybridOverlayRenderer`](src/renderer/hybridRenderer.ts) — Drop-in deferred 3D palette-stepping lights, negative cloud shadows, and half-resolution (`0.5×`, 4× fill-rate reduction) depth-averaged volumetric splats over external isometric `BakedImage` or 3D perspective G-buffer depth textures.
- **Ingest & Emitters (`pixelsplat/ingest`)**
  - [`parsePly`](src/ingest/ply.ts) / [`encodePly`](src/ingest/ply.ts) — Standard 3DGS binary & ASCII `.ply` import/export.
  - [`splatsFromMesh`](src/ingest/mesh.ts) — Area-weighted triangle mesh sampler to surface-aligned disc splats.
  - [`splatsFromDepthMap`](src/ingest/depthMap.ts) — Elevation / GIS DSM + RGBA orthoimagery lifter.
  - [`bakeSdfToSplats`](src/ingest/sdf.ts) — Lightweight SDF primitives + CSG baker with Newton surface pull, SDF AO, and cast shadows.
  - [`emitCumulusCloud`](src/ingest/emitters.ts), [`emitLightShaft`](src/ingest/emitters.ts), [`emitFoliageCanopy`](src/ingest/emitters.ts), [`emitMotes`](src/ingest/emitters.ts).

## Subpath Exports

```ts
import { SplatBuffer, createOrbitCamera } from "pixelsplat/core";
import { PALETTES, createPalette } from "pixelsplat/look";
import { PixelSplatRenderer, HybridOverlayRenderer } from "pixelsplat/renderer";
import { parsePly, splatsFromMesh, splatsFromDepthMap, bakeSdfToSplats } from "pixelsplat/ingest";
```

## Quick Start (Standalone Full-Scene)

```ts
import { createOrbitCamera } from "pixelsplat/core";
import { PALETTES } from "pixelsplat/look";
import { PixelSplatRenderer } from "pixelsplat/renderer";
import { parsePly } from "pixelsplat/ingest";

const canvas = document.querySelector<HTMLCanvasElement>("#view")!;
const renderer = new PixelSplatRenderer(canvas);
const splats = parsePly(await (await fetch("/scene.ply")).arrayBuffer());
renderer.upload(splats);

function frame(ms: number) {
  const cam = createOrbitCamera({
    target: [0, 1, 0],
    dist: 8,
    yaw: ms * 0.0003,
    pitch: 0.3,
    width: canvas.width,
    height: canvas.height,
  });
  renderer.render(cam, {
    pixelSize: 3,
    palette: PALETTES.twilightCathedral,
    dither: 0.75,
    snapCenters: true,
    cleanup: true,
    time: ms * 0.001,
  });
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
```

## Development

```sh
npm run check           # typecheck + unit tests + ESM & .d.ts build
npm run build:examples  # bundle interactive browser demos
```