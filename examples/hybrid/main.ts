import {
  HybridOverlayRenderer,
  type HybridViewMode,
  createTextureRGBA8,
} from "../../src/index";

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.replace("#", ""), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

// ============================================================================
// Synthetic Isometric Courtyard Baker (Pixelworld BakedImage-compatible RGBA8)
// ============================================================================

const TILE_W = 380;
const TILE_H = 260;
const ORIGIN_X = -190;
const ORIGIN_Y = -78;
const DEPTH_BASE = -12;
const SHADES = 6;

interface BakedTile {
  rgba: Uint8Array;
  paletteRgba: Uint8Array;
  paletteNightRgba: Uint8Array;
}

function buildPalette(night: boolean): Uint8Array {
  const data = new Uint8Array(256 * 4);
  const set = (idx: number, hex: string) => {
    const [r, g, b] = hexToRgb(hex);
    data[idx * 4] = Math.round(r * 255);
    data[idx * 4 + 1] = Math.round(g * 255);
    data[idx * 4 + 2] = Math.round(b * 255);
    data[idx * 4 + 3] = 255;
  };
  set(0, night ? "#0b101b" : "#89b8d8");

  // 5 ramps x 6 shades (shade 0 = outline, shades 1..5 = dark -> bright)
  const dayRamps = [
    ["#2c303a", "#5a606c", "#747b89", "#9198a6", "#aeb5c2", "#cbd2de"], // 0: cobble
    ["#352b26", "#7a6656", "#9a826f", "#bda58e", "#dac3aa", "#f0ddc6"], // 1: limestone
    ["#252c36", "#455365", "#5a6b82", "#7287a3", "#90a5c2", "#b4c7e0"], // 2: slate roof
    ["#182d20", "#2f5739", "#40734a", "#58915d", "#78b174", "#a4d198"], // 3: garden foliage
    ["#122738", "#1d4563", "#275e85", "#387ba8", "#589ec9", "#8bc7e8"], // 4: canal water
  ];
  const nightRamps = [
    ["#0e121c", "#1d2433", "#2b354a", "#3d4b66", "#586b8c", "#899fc4"], // 0: cobble
    ["#16141d", "#2c2838", "#423d52", "#5c5770", "#7d7794", "#b5afd0"], // 1: limestone
    ["#0c121f", "#182338", "#243452", "#344970", "#4b6796", "#7b9bcc"], // 2: slate roof
    ["#091412", "#142922", "#1f3d32", "#2d5747", "#447a63", "#70ad8e"], // 3: foliage
    ["#08111c", "#0f2136", "#173352", "#224a73", "#366c9e", "#639fd1"], // 4: water
  ];

  const ramps = night ? nightRamps : dayRamps;
  for (let r = 0; r < ramps.length; r++) {
    for (let s = 0; s < SHADES; s++) {
      set(1 + r * SHADES + s, ramps[r]![s]!);
    }
  }
  return data;
}

function bakeSyntheticCourtyard(): BakedTile {
  const rgba = new Uint8Array(TILE_W * TILE_H * 4);
  const depthBuf = new Float32Array(TILE_W * TILE_H);
  depthBuf.fill(-1e9);
  const rampBuf = new Int16Array(TILE_W * TILE_H);
  rampBuf.fill(-1);

  const plot = (sx: number, sy: number, depth: number, ramp: number, shade: number) => {
    const px = Math.floor(sx - ORIGIN_X);
    const py = Math.floor(sy - ORIGIN_Y);
    if (px < 0 || py < 0 || px >= TILE_W || py >= TILE_H) return;
    const i = py * TILE_W + px;
    if (depth <= depthBuf[i]!) return;
    depthBuf[i] = depth;
    rampBuf[i] = ramp;
    const local16 = Math.max(0, Math.min(65535, Math.floor((depth - DEPTH_BASE) * 256 + 0.5)));
    rgba[i * 4] = 1 + ramp * SHADES + shade;
    rgba[i * 4 + 1] = (local16 >> 8) & 0xff;
    rgba[i * 4 + 2] = local16 & 0xff;
    rgba[i * 4 + 3] = 255;
  };

  const drawIsoBox = (
    u0: number, v0: number, h0: number,
    du: number, dv: number, dh: number,
    wallRamp: number, roofRamp: number,
  ) => {
    const step = 0.045;
    // Top face (h = h0 + dh)
    for (let u = u0; u <= u0 + du; u += step) {
      for (let v = v0; v <= v0 + dv; v += step) {
        const h = h0 + dh;
        const sx = 16 * (u - v);
        const sy = 8 * (u + v) - 8 * h;
        const d = u + v + h / 3;
        plot(sx, sy, d, roofRamp, 4);
      }
    }
    // Left-front face (v = v0 + dv)
    for (let u = u0; u <= u0 + du; u += step) {
      for (let h = h0; h <= h0 + dh; h += step * 1.4) {
        const v = v0 + dv;
        const sx = 16 * (u - v);
        const sy = 8 * (u + v) - 8 * h;
        const d = u + v + h / 3;
        plot(sx, sy, d, wallRamp, 3);
      }
    }
    // Right-front face (u = u0 + du)
    for (let v = v0; v <= v0 + dv; v += step) {
      for (let h = h0; h <= h0 + dh; h += step * 1.4) {
        const u = u0 + du;
        const sx = 16 * (u - v);
        const sy = 8 * (u + v) - 8 * h;
        const d = u + v + h / 3;
        plot(sx, sy, d, wallRamp, 2);
      }
    }
  };

  // Ground courtyard & canal
  drawIsoBox(0, 0, 0, 12, 12, 0.3, 0, 0);
  drawIsoBox(0, 7.2, 0.05, 12, 2.2, 0.28, 4, 4);

  // Courtyard buildings & bridge
  drawIsoBox(0.8, 0.8, 0.3, 3.6, 3.2, 4.8, 1, 2);
  drawIsoBox(5.2, 0.8, 0.3, 3.4, 2.8, 6.2, 1, 2);
  drawIsoBox(0.8, 4.4, 0.3, 2.8, 2.4, 3.4, 1, 2);
  drawIsoBox(9.2, 1.2, 0.3, 2.2, 4.5, 4.0, 1, 2);
  drawIsoBox(4.8, 7.0, 0.3, 2.2, 2.6, 0.5, 1, 0); // canal bridge
  drawIsoBox(1.5, 9.8, 0.3, 2.4, 1.8, 2.6, 1, 2);
  drawIsoBox(8.2, 9.8, 0.3, 2.8, 1.8, 3.6, 1, 2);

  // Garden hedges
  drawIsoBox(4.3, 4.2, 0.3, 1.6, 1.6, 1.2, 3, 3);
  drawIsoBox(6.8, 4.2, 0.3, 1.6, 1.6, 1.5, 3, 3);

  // 1px crisp silhouette / depth-step outlines (shade 0)
  const outIdx = new Uint8Array(TILE_W * TILE_H);
  for (let y = 1; y < TILE_H - 1; y++) {
    for (let x = 1; x < TILE_W - 1; x++) {
      const i = y * TILE_W + x;
      if (rgba[i * 4 + 3] === 0) continue;
      const d = depthBuf[i]!;
      const r = rampBuf[i]!;
      const neighbors = [i - 1, i + 1, i - TILE_W, i + TILE_W];
      for (const n of neighbors) {
        if (rgba[n * 4 + 3] === 0 || depthBuf[n]! < d - 0.65 || (rampBuf[n]! !== r && depthBuf[n]! < d - 0.1)) {
          outIdx[i] = 1;
          break;
        }
      }
    }
  }
  for (let i = 0; i < TILE_W * TILE_H; i++) {
    if (outIdx[i]) rgba[i * 4] = 1 + rampBuf[i]! * SHADES;
  }

  return {
    rgba,
    paletteRgba: buildPalette(false),
    paletteNightRgba: buildPalette(true),
  };
}

// ============================================================================
// App Wiring
// ============================================================================

const canvas = document.getElementById("glCanvas") as HTMLCanvasElement;
const hudEl = document.getElementById("hud")!;
const gl = canvas.getContext("webgl2", { antialias: false, alpha: false });
if (!gl) {
  hudEl.textContent = "WebGL2 unavailable";
  throw new Error("WebGL2 unavailable");
}

const tile = bakeSyntheticCourtyard();
const bakedTex = createTextureRGBA8(gl, TILE_W, TILE_H, tile.rgba, gl.NEAREST);
const palDayTex = createTextureRGBA8(gl, 256, 1, tile.paletteRgba, gl.NEAREST);
const palNightTex = createTextureRGBA8(gl, 256, 1, tile.paletteNightRgba, gl.NEAREST);

const renderer = new HybridOverlayRenderer(gl);

let viewMode: HybridViewMode = "hybrid";
let night = true;
let bayerQuantize = true;
let halfResVol = true;
let animate = true;
let zoom = 2.5;
let panX = 0;
let panY = 0;

// Pan & zoom interactions
let dragging = false;
let lastX = 0;
let lastY = 0;
canvas.addEventListener("pointerdown", (e) => {
  dragging = true;
  lastX = e.clientX;
  lastY = e.clientY;
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener("pointermove", (e) => {
  if (!dragging) return;
  panX += e.clientX - lastX;
  panY += e.clientY - lastY;
  lastX = e.clientX;
  lastY = e.clientY;
});
canvas.addEventListener("pointerup", () => (dragging = false));
canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  zoom = Math.max(1, Math.min(8, zoom * (e.deltaY > 0 ? 0.9 : 1.1)));
}, { passive: false });

document.querySelectorAll<HTMLButtonElement>("#viewTabs button").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("#viewTabs button").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    viewMode = btn.dataset.mode as HybridViewMode;
  });
});
document.querySelectorAll<HTMLButtonElement>("#timeTabs button").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("#timeTabs button").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    night = btn.dataset.night === "1";
  });
});
(document.getElementById("chkQuant") as HTMLInputElement).addEventListener("change", (e) => {
  bayerQuantize = (e.target as HTMLInputElement).checked;
});
(document.getElementById("chkHalf") as HTMLInputElement).addEventListener("change", (e) => {
  halfResVol = (e.target as HTMLInputElement).checked;
});
(document.getElementById("chkAnim") as HTMLInputElement).addEventListener("change", (e) => {
  animate = (e.target as HTMLInputElement).checked;
});

function resize() {
  const rect = canvas.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.max(1, Math.round(rect.width * dpr));
  canvas.height = Math.max(1, Math.round(rect.height * dpr));
}
window.addEventListener("resize", resize);
resize();

let simTime = 0;
let lastNow = performance.now();
let frames = 0;
let fpsAccum = 0;
let fps = 60;

function projectIso(u: number, v: number, h: number): [number, number, number] {
  return [16 * (u - v), 8 * (u + v) - 8 * h, u + v + h / 3];
}

function frame(now: number) {
  const dt = Math.min(0.1, (now - lastNow) * 0.001);
  lastNow = now;
  if (animate) simTime += dt;

  renderer.beginFrame();

  // Street lamps & sweeping headlight cone (3D isometric coordinates)
  const lamps: [number, number, number, number, number, number][] = [
    [4.4, 6.2, 1.4, 1.0, 0.72, 0.34],
    [7.4, 6.2, 1.4, 1.0, 0.72, 0.34],
    [5.8, 8.2, 1.6, 0.36, 0.85, 1.0],
    [3.8, 3.8, 1.8, 1.0, 0.58, 0.28],
    [8.8, 6.0, 1.6, 1.0, 0.76, 0.42],
  ];

  const lampScale = night ? 1.55 : 0.45;
  for (let i = 0; i < lamps.length; i++) {
    const [u, v, h, r, g, b] = lamps[i]!;
    const pulse = 0.92 + 0.08 * Math.sin(simTime * 3.1 + i * 1.7);
    renderer.pushLight(u, v, h, 3.1, 2.6, lampScale * pulse, false, r, g, b);
    const [sx, sy, depth] = projectIso(u, v, h);
    renderer.pushVolumetric(sx, sy, depth + 0.25, 1.4, 9, 9, 0, r, g, b, night ? 0.46 : 0.14);
  }

  // Sweeping vehicle spotlight along the street
  const carU = 1.0 + ((simTime * 1.6) % 10.5);
  const carV = 6.3;
  renderer.pushLight(carU, carV, 0.9, 3.8, 1.8, night ? 2.1 : 0.5, false, 1.0, 0.92, 0.72, 0.0, 1.0);

  // Drifting cumulus cloud shadows + overhead cloud puffs
  for (let c = 0; c < 3; c++) {
    const cu = ((simTime * 0.55 + c * 4.5) % 15) - 1.5;
    const cv = 2.0 + c * 3.8;
    renderer.pushLight(cu, cv, 0.5, 2.8, 4.0, night ? 0.55 : 1.35, true, 0, 0, 0);
    for (let p = 0; p < 4; p++) {
      const [sx, sy, depth] = projectIso(cu + (p - 1.5) * 0.65, cv + Math.sin(p) * 0.4, 8.2 + (p % 2) * 0.45);
      renderer.pushVolumetric(
        sx, sy, depth, 2.2, 16 + p * 3, 10 + p * 2, 0.12,
        night ? 0.36 : 0.98,
        night ? 0.44 : 0.97,
        night ? 0.64 : 0.94,
        night ? 0.26 : 0.42,
      );
    }
  }

  // Canal ground mist + fireflies
  for (let m = 0; m < 16; m++) {
    const u = ((m * 0.85 + simTime * 0.35) % 11.5) + 0.3;
    const v = 7.6 + Math.sin(simTime * 0.9 + m) * 0.65;
    const [sx, sy, depth] = projectIso(u, v, 0.65);
    renderer.pushVolumetric(
      sx, sy, depth, 1.8, 14, 7, 0.05,
      night ? 0.42 : 0.86,
      night ? 0.64 : 0.94,
      night ? 0.88 : 1.0,
      night ? 0.24 : 0.18,
    );
  }
  for (let f = 0; f < 10; f++) {
    const u = 4.5 + Math.cos(simTime * 0.7 + f * 1.4) * 3.5;
    const v = 5.5 + Math.sin(simTime * 0.9 + f * 1.9) * 3.0;
    const h = 1.6 + Math.sin(simTime * 2.1 + f) * 0.8;
    const [sx, sy, depth] = projectIso(u, v, h);
    renderer.pushVolumetric(sx, sy, depth, 0.9, 3.5, 3.5, 0, 1.0, 0.9, 0.42, night ? 0.68 : 0.22);
  }

  const stats = renderer.renderIsometric(
    {
      bakedTex,
      paletteTex: night ? palNightTex : palDayTex,
      width: TILE_W,
      height: TILE_H,
      originX: ORIGIN_X,
      originY: ORIGIN_Y,
      depthBase: DEPTH_BASE,
      shades: SHADES,
    },
    {
      viewMode,
      bayerQuantize,
      halfResVol,
      night,
      zoom,
      panX,
      panY,
    },
  );

  frames++;
  fpsAccum += dt;
  if (fpsAccum >= 0.4) {
    fps = Math.round(frames / fpsAccum);
    frames = 0;
    fpsAccum = 0;
    hudEl.textContent = `${fps} fps · ${stats.lightSplats} lights · ${stats.volSplats} vol splats (${stats.volWidth}×${stats.volHeight}) · ${stats.sortMs.toFixed(2)} ms sort`;
  }

  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);
