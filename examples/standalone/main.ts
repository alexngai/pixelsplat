import {
  SplatBuffer,
  SplatFlags,
  createNoise3D,
  createOrbitCamera,
  type SplatCamera,
} from "../../src/core/index";
import { PALETTES, type OklabPalette } from "../../src/look/index";
import { PixelSplatRenderer, type FullViewMode } from "../../src/renderer/index";
import {
  bakeSdfToSplats,
  emitCumulusCloud,
  emitFoliageCanopy,
  emitLightShaft,
  emitMotes,
  opSubtract,
  opUnion,
  parsePly,
  sdBox,
  sdCylinderY,
  sdSphere,
  splatsFromDepthMap,
  splatsFromMesh,
} from "../../src/ingest/index";

type DemoSceneId = "chapel" | "island" | "crystal";

function buildChapelScene(): SplatBuffer {
  const { noise } = createNoise3D(19);
  const stoneColor = (x: number, y: number, z: number): [number, number, number] => {
    const row = Math.floor(y / 0.36);
    const fy = y / 0.36 - row;
    const fx = ((x + z * 0.7) / 0.55 + (row % 2) * 0.5) % 1;
    const mortar = fy < 0.14 || Math.abs(fx) < 0.08 ? 0.72 : 1.0;
    const n = 0.88 + 0.24 * noise(x * 1.4, y * 1.4, z * 1.4);
    return [120 * mortar * n, 114 * mortar * n, 152 * mortar * n];
  };

  const field = (x: number, y: number, z: number) => {
    // Circular stone courtyard slab
    const floor = {
      d: sdCylinderY(x, y, z, 0, -0.45, 0.0, 0, 3.6),
      color: stoneColor(x * 0.8, 0.2, z * 0.8),
      materialId: 1,
    };

    // Main cathedral wall with carved circular rose window & lower lancet
    const wallBase = {
      d: sdBox(x, y, z, 1.85, 2.0, -0.45, 0.32, 2.0, 1.65, 0.06),
      color: stoneColor(x, y, z),
      materialId: 2,
    };
    const roseHole = Math.hypot(y - 2.95, z + 0.45) - 0.82;
    const lancetHole = sdBox(x, y, z, 1.85, 1.05, -0.45, 0.8, 0.65, 0.42, 0.05);
    const crumble = sdSphere(x, y, z, 1.85, 4.3, 0.85, 0.95);
    const wall = opSubtract(opSubtract(opSubtract(wallBase, roseHole), lancetHole), crumble);

    // Rear crumbling wall & standing pillar
    const backWall = opSubtract(
      { d: sdBox(x, y, z, -0.85, 1.45, -2.05, 1.5, 1.45, 0.28, 0.05), color: stoneColor(x, y, z), materialId: 3 },
      sdSphere(x, y, z, -0.35, 2.9, -2.05, 1.05),
    );
    const pillar = {
      d: sdCylinderY(x, y, z, 0.4, 0, 2.65, 1.45, 0.28),
      color: stoneColor(x, y, z),
      materialId: 4,
    };
    const brokenPillar = {
      d: sdCylinderY(x, y, z, -1.9, 0, 1.35, -0.4, 0.3),
      color: stoneColor(x, y, z),
      materialId: 5,
    };

    return opUnion(opUnion(opUnion(opUnion(floor, wall), backWall), pillar), brokenPillar);
  };

  const buf = bakeSdfToSplats(
    field,
    { minX: -3.7, maxX: 3.7, minY: -0.5, maxY: 4.1, minZ: -3.7, maxZ: 3.7 },
    {
      spacing: 0.135,
      sunDir: [-0.52, 0.78, 0.42],
      ambient: 0.22,
      shadowSteps: 14,
      pointLights: [
        { pos: [1.5, 2.95, -0.45], radius: 4.5, color: [160, 140, 220], strength: 0.55 },
        { pos: [-0.9, 0.35, 0.7], radius: 3.0, color: [220, 130, 175], strength: 0.65 },
      ],
    },
  );

  // Stained-glass rose window petals (emissive discs)
  const rainbow: [number, number, number][] = [
    [232, 59, 91],
    [255, 140, 56],
    [255, 228, 94],
    [62, 217, 138],
    [71, 198, 255],
    [184, 92, 255],
  ];
  const cx = 1.82, cy = 2.95, cz = -0.45;
  buf.addDisc([cx, cy, cz], [1, 0, 0], 0.18, 0.04, [255, 248, 224], {
    opacity: 1.0,
    flags: SplatFlags.Emissive | SplatFlags.NoOutline,
    materialId: 10,
  });
  for (let ring = 0; ring < 2; ring++) {
    const n = ring === 0 ? 10 : 16;
    const rad = ring === 0 ? 0.38 : 0.68;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const col = rainbow[(i + ring * 2) % rainbow.length]!;
      buf.addDisc([cx, cy + Math.sin(a) * rad, cz + Math.cos(a) * rad], [1, 0, 0], 0.13, 0.04, col, {
        opacity: 0.96,
        flags: SplatFlags.Emissive | SplatFlags.NoOutline,
        materialId: 10,
      });
    }
  }

  // Volumetric rainbow god-ray shafts cutting diagonally onto the floor
  const beamDir: [number, number, number] = [-2.7, -2.95, 1.15];
  for (let i = 0; i < rainbow.length; i++) {
    const a = (i / rainbow.length) * Math.PI * 2 + 0.2;
    emitLightShaft(buf, [cx - 0.15, cy + Math.sin(a) * 0.45, cz + Math.cos(a) * 0.45], beamDir, {
      length: 4.1,
      steps: 14,
      radiusStart: 0.11,
      radiusEnd: 0.22,
      color: rainbow[i]!,
      opacity: 0.13,
      phase: i * 0.8,
    });
  }

  // Colored floor caustic pool + wind-swaying moss + drifting dust motes
  for (let i = 0; i < 65; i++) {
    const a = (i / 65) * Math.PI * 2 * 3.7;
    const r = Math.sqrt((i + 0.5) / 65) * 0.95;
    const col = rainbow[i % rainbow.length]!;
    buf.addDisc([-0.85 + Math.cos(a) * r, 0.04, 0.65 + Math.sin(a) * r * 0.85], [0, 1, 0], 0.09, 0.02, col, {
      opacity: 0.9,
      flags: SplatFlags.Emissive | SplatFlags.NoOutline,
      materialId: 11,
    });
  }

  emitFoliageCanopy(buf, [-1.95, 0.35, -0.45], { radius: 0.72, height: 0.36, count: 45, seed: 3 });
  emitFoliageCanopy(buf, [1.85, 0.28, 1.35], { radius: 0.58, height: 0.32, count: 35, seed: 9 });
  emitMotes(buf, { minX: -2.2, maxX: 2.0, minY: 0.3, maxY: 3.4, minZ: -1.6, maxZ: 1.8 }, { count: 34 });

  return buf;
}

function buildIslandScene(): SplatBuffer {
  // GIS-style heightmap terrain + painterly tree canopies + volumetric cumulus clouds
  const w = 44, h = 44;
  const heights = new Float32Array(w * h);
  const { fbm } = createNoise3D(77);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const nx = (x / (w - 1)) * 2 - 1;
      const ny = (y / (h - 1)) * 2 - 1;
      const r = Math.hypot(nx, ny);
      if (r > 0.95) {
        heights[y * w + x] = NaN;
        continue;
      }
      const ridge = fbm(nx * 2.2 + 3, ny * 2.2 + 7, 1.5, 4);
      const mask = Math.max(0, 1 - r * r);
      heights[y * w + x] = mask * (0.6 + ridge * 2.4) - 0.25;
    }
  }

  const buf = splatsFromDepthMap({
    width: w,
    height: h,
    heights,
    cellSize: 0.16,
    heightScale: 1.0,
    colorAt: (_x, _y, rawH, normal) => {
      if (rawH < 0.05) return [64, 128, 122];     // coastal teal water
      if (rawH < 0.22) return [214, 194, 148];    // sandy beach
      if (normal[1] < 0.72) return [124, 114, 108]; // steep rock cliffs
      if (rawH > 1.35) return [228, 232, 236];    // alpine snow peak
      return [94, 142, 76];                       // lush hillside grass
    },
  });

  // Painterly trees scattered on mid-elevation slopes
  const treeSpots: [number, number, number, number][] = [
    [-1.1, 0.95, 0.7, 0.55],
    [-0.5, 1.15, 1.2, 0.62],
    [1.0, 0.88, -0.8, 0.58],
    [1.4, 0.72, 0.4, 0.5],
    [-1.5, 0.68, -0.9, 0.52],
    [0.3, 1.3, -1.2, 0.6],
  ];
  treeSpots.forEach(([tx, ty, tz, r], idx) => {
    buf.addStick([tx, ty - 0.18, tz], [0, 1, 0], 0.22, 0.07, [102, 78, 56], { materialId: 6 });
    emitFoliageCanopy(buf, [tx, ty + 0.18, tz], { radius: r, height: r * 0.75, count: 65, seed: 20 + idx });
  });

  // Drifting volumetric 3D clouds overhead
  emitCumulusCloud(buf, [-1.5, 3.0, -1.2], { radius: 1.25, puffs: 9, seed: 1, driftSpeed: 0.18, driftSpan: 11 });
  emitCumulusCloud(buf, [1.8, 3.3, 1.1], { radius: 1.1, puffs: 8, seed: 5, driftSpeed: 0.14, driftSpan: 11 });
  emitMotes(buf, { minX: -2.4, maxX: 2.4, minY: 0.6, maxY: 2.8, minZ: -2.4, maxZ: 2.4 }, { count: 22 });

  return buf;
}

function buildCrystalMeshScene(): SplatBuffer {
  // Build an indexed low-poly octahedron crystal cluster + pedestal mesh -> splatsFromMesh()
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const addOcta = (cx: number, cy: number, cz: number, rx: number, ry: number, rz: number, rgb: [number, number, number]) => {
    const base = positions.length / 3;
    const verts: [number, number, number][] = [
      [cx, cy + ry, cz],
      [cx + rx, cy, cz],
      [cx, cy, cz + rz],
      [cx - rx, cy, cz],
      [cx, cy, cz - rz],
      [cx, cy - ry, cz],
    ];
    for (const v of verts) {
      positions.push(v[0], v[1], v[2]);
      colors.push(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255);
    }
    const tris = [
      0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 1,
      5, 2, 1, 5, 3, 2, 5, 4, 3, 5, 1, 4,
    ];
    for (const t of tris) indices.push(base + t);
  };

  addOcta(0, 1.6, 0, 0.85, 1.6, 0.85, [92, 206, 255]);
  addOcta(-1.1, 0.95, 0.55, 0.52, 0.95, 0.52, [190, 108, 255]);
  addOcta(1.05, 1.05, -0.45, 0.58, 1.15, 0.58, [255, 140, 92]);
  addOcta(0.45, 0.72, 1.1, 0.42, 0.72, 0.42, [96, 224, 152]);
  addOcta(0, -0.15, 0, 2.3, 0.25, 2.3, [86, 82, 114]);

  const buf = splatsFromMesh(
    {
      positions: new Float32Array(positions),
      indices: new Uint16Array(indices),
      colors: new Float32Array(colors),
    },
    { spacing: 0.1, sunDir: [-0.45, 0.82, 0.45], ambient: 0.28 },
  );
  emitMotes(buf, { minX: -2.0, maxX: 2.0, minY: 0.2, maxY: 3.1, minZ: -2.0, maxZ: 2.0 }, { count: 32 });
  return buf;
}

const PALETTE_LIST: Record<string, OklabPalette | null> = {
  twilight: PALETTES.twilightCathedral,
  moss: PALETTES.mossRuins,
  ember: PALETTES.emberForge,
  paris: PALETTES.parisianDay,
  onebit: PALETTES.oneBitInk,
  none: null,
};

function init(): void {
  const canvas = document.getElementById("gl-canvas") as HTMLCanvasElement | null;
  const statusEl = document.getElementById("status-readout");
  const errorEl = document.getElementById("error-banner");
  if (!canvas) return;

  try {
    const renderer = new PixelSplatRenderer(canvas);
    const sceneCache = new Map<DemoSceneId, SplatBuffer>();

    const getScene = (id: DemoSceneId): SplatBuffer => {
      let s = sceneCache.get(id);
      if (!s) {
        s = id === "chapel" ? buildChapelScene() : id === "island" ? buildIslandScene() : buildCrystalMeshScene();
        sceneCache.set(id, s);
      }
      return s;
    };

    const state = {
      sceneId: "chapel" as DemoSceneId | "ply",
      paletteKey: "twilight",
      viewMode: "final" as FullViewMode,
      pixelSize: 3,
      dither: 0.75,
      outline: 0.7,
      snap: true,
      cleanup: true,
      ortho: false,
      autoOrbit: true,
      yaw: -0.55,
      pitch: 0.34,
      dist: 9.2,
      target: [0, 1.35, 0] as [number, number, number],
    };

    const loadScene = (id: DemoSceneId) => {
      state.sceneId = id;
      const buf = getScene(id);
      renderer.upload(buf);
      if (id === "chapel") {
        state.paletteKey = "twilight";
        state.target = [0, 1.35, 0];
        state.dist = 9.2;
      } else if (id === "island") {
        state.paletteKey = "paris";
        state.target = [0, 1.0, 0];
        state.dist = 10.5;
      } else {
        state.paletteKey = "twilight";
        state.target = [0, 1.2, 0];
        state.dist = 7.4;
      }
      syncUI();
    };

    const resize = () => {
      const parent = canvas.parentElement;
      if (!parent) return;
      const rect = parent.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      canvas.height = Math.max(1, Math.floor(rect.height * dpr));
    };

    // UI wiring
    const sceneBtns = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-scene]"));
    const modeBtns = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-mode]"));
    const selPalette = document.getElementById("sel-palette") as HTMLSelectElement | null;
    const slPx = document.getElementById("sl-px") as HTMLInputElement | null;
    const slDither = document.getElementById("sl-dither") as HTMLInputElement | null;
    const slOutline = document.getElementById("sl-outline") as HTMLInputElement | null;
    const chkSnap = document.getElementById("chk-snap") as HTMLInputElement | null;
    const chkClean = document.getElementById("chk-clean") as HTMLInputElement | null;
    const chkOrtho = document.getElementById("chk-ortho") as HTMLInputElement | null;
    const chkOrbit = document.getElementById("chk-orbit") as HTMLInputElement | null;
    const filePly = document.getElementById("file-ply") as HTMLInputElement | null;

    const valPx = document.getElementById("val-px");
    const valDither = document.getElementById("val-dither");
    const valOutline = document.getElementById("val-outline");

    const syncUI = () => {
      for (const b of sceneBtns) b.dataset.active = b.dataset.scene === state.sceneId ? "true" : "false";
      for (const b of modeBtns) b.dataset.active = b.dataset.mode === state.viewMode ? "true" : "false";
      if (selPalette) selPalette.value = state.paletteKey;
      if (slPx) slPx.value = String(state.pixelSize);
      if (slDither) slDither.value = String(Math.round(state.dither * 100));
      if (slOutline) slOutline.value = String(Math.round(state.outline * 100));
      if (chkSnap) chkSnap.checked = state.snap;
      if (chkClean) chkClean.checked = state.cleanup;
      if (chkOrtho) chkOrtho.checked = state.ortho;
      if (chkOrbit) chkOrbit.checked = state.autoOrbit;
      if (valPx) valPx.textContent = `${state.pixelSize}×`;
      if (valDither) valDither.textContent = `${Math.round(state.dither * 100)}%`;
      if (valOutline) valOutline.textContent = `${Math.round(state.outline * 100)}%`;
    };

    for (const b of sceneBtns) {
      b.addEventListener("click", () => loadScene((b.dataset.scene as DemoSceneId) ?? "chapel"));
    }
    for (const b of modeBtns) {
      b.addEventListener("click", () => {
        state.viewMode = (b.dataset.mode as FullViewMode) ?? "final";
        syncUI();
      });
    }
    selPalette?.addEventListener("change", () => { state.paletteKey = selPalette.value; syncUI(); });
    slPx?.addEventListener("input", () => { state.pixelSize = Number(slPx.value); syncUI(); });
    slDither?.addEventListener("input", () => { state.dither = Number(slDither.value) / 100; syncUI(); });
    slOutline?.addEventListener("input", () => { state.outline = Number(slOutline.value) / 100; syncUI(); });
    chkSnap?.addEventListener("change", () => { state.snap = chkSnap.checked; syncUI(); });
    chkClean?.addEventListener("change", () => { state.cleanup = chkClean.checked; syncUI(); });
    chkOrtho?.addEventListener("change", () => { state.ortho = chkOrtho.checked; syncUI(); });
    chkOrbit?.addEventListener("change", () => { state.autoOrbit = chkOrbit.checked; syncUI(); });

    filePly?.addEventListener("change", async () => {
      const f = filePly.files?.[0];
      if (!f) return;
      const bytes = await f.arrayBuffer();
      const buf = parsePly(bytes, { flipY: true });
      const b = buf.bounds();
      const cx = (b.minX + b.maxX) * 0.5;
      const cy = (b.minY + b.maxY) * 0.5;
      const cz = (b.minZ + b.maxZ) * 0.5;
      const diag = Math.hypot(b.maxX - b.minX, b.maxY - b.minY, b.maxZ - b.minZ) || 4;
      state.sceneId = "ply";
      state.target = [cx, cy, cz];
      state.dist = diag * 1.4;
      renderer.upload(buf);
      syncUI();
    });

    // Pointer orbit & wheel zoom
    let dragging = false;
    let lastX = 0, lastY = 0;
    canvas.addEventListener("pointerdown", (e) => {
      dragging = true;
      state.autoOrbit = false;
      lastX = e.clientX;
      lastY = e.clientY;
      canvas.setPointerCapture(e.pointerId);
      syncUI();
    });
    canvas.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      state.yaw -= (e.clientX - lastX) * 0.008;
      state.pitch = Math.max(-1.2, Math.min(1.2, state.pitch + (e.clientY - lastY) * 0.007));
      lastX = e.clientX;
      lastY = e.clientY;
    });
    canvas.addEventListener("pointerup", (e) => {
      dragging = false;
      canvas.releasePointerCapture(e.pointerId);
    });
    canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      state.dist = Math.max(2.5, Math.min(35, state.dist * (e.deltaY > 0 ? 1.1 : 0.9)));
    }, { passive: false });

    new ResizeObserver(resize).observe(canvas.parentElement!);
    resize();
    loadScene("chapel");

    const start = performance.now();
    let prev = start;
    let frame = 0;

    const tick = () => {
      const now = performance.now();
      const dt = Math.min(0.05, (now - prev) * 0.001);
      prev = now;
      if (state.autoOrbit) state.yaw += dt * 0.28;

      const cam: SplatCamera = createOrbitCamera({
        target: state.target,
        dist: state.dist,
        yaw: state.yaw,
        pitch: state.pitch,
        width: canvas.width,
        height: canvas.height,
        ortho: state.ortho,
      });

      const pal = PALETTE_LIST[state.paletteKey] ?? null;
      const bg: [number, number, number] = pal
        ? [pal.rgb[0]!, pal.rgb[1]!, pal.rgb[2]!]
        : [0.04, 0.04, 0.06];

      const stats = renderer.render(cam, {
        pixelSize: state.pixelSize,
        palette: pal,
        dither: state.dither,
        snapCenters: state.snap,
        outlineStrength: state.outline,
        cleanup: state.cleanup,
        background: bg,
        time: (now - start) * 0.001,
        viewMode: state.viewMode,
      });

      frame++;
      if (statusEl && frame % 10 === 1) {
        statusEl.textContent =
          `${Math.round(stats.fps)} fps · ${stats.visibleSplats.toLocaleString()} splats · ` +
          `${stats.sortMs.toFixed(2)} ms sort · ${stats.renderWidth}×${stats.renderHeight} art px`;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  } catch (err) {
    console.error(err);
    if (errorEl) {
      errorEl.textContent = `Init failed: ${err instanceof Error ? err.message : String(err)}`;
      errorEl.style.display = "block";
    }
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}
