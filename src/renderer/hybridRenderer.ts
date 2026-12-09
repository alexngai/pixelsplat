import { DepthSorter } from "../core/sort.js";
import type { Mat4, Vec3 } from "../core/types.js";
import { FULLSCREEN_VS, ORPHAN_CLEANUP_FS } from "../look/shaders.js";
import { cacheUniforms, createFramebuffer, createTextureRGBA8, linkProgram } from "./gl.js";
import {
  COMPOSED_ISO_COMP_FS,
  COMPOSED_ISO_LIGHT_FS,
  COMPOSED_ISO_LIGHT_VS,
  COMPOSED_ISO_VOL_FS,
  ISO_COMP_FS,
  ISO_LIGHT_FS,
  ISO_LIGHT_VS,
  ISO_VOL_FS,
  ISO_VOL_VS,
  PERSP_COMP_FS,
  PERSP_LIGHT_FS,
  PERSP_LIGHT_VS,
  PERSP_VOL_FS,
  PERSP_VOL_VS,
} from "./hybridShaders.js";
import { PRESENT_FS } from "./splatShaders.js";

export type HybridViewMode = "hybrid" | "baked" | "depth" | "splats";

/** Input descriptor for an external isometric baked tile (compatible with pixelworld's BakedImage). */
export interface IsometricTarget {
  /** RGBA8 texture: R=paletteIndex (1 + ramp*shades + shade), G/B=16-bit local depth, A=coverage. */
  bakedTex: WebGLTexture;
  /** 256x1 RGBA8 indexed palette lookup texture. */
  paletteTex: WebGLTexture;
  width: number;
  height: number;
  originX: number;
  originY: number;
  depthBase: number;
  /** Shades per palette ramp (pixelworld = 6). Default 6. */
  shades?: number;
}

/**
 * Input descriptor for a full-viewport composed isometric frame with 24-bit depth
 * (directly compatible with pixelworld's Compositor OverlayPassContext).
 */
export interface ComposedIsometricTarget {
  /**
   * Composed RGBA8 texture (top-down canvas rows): R=paletteIndex (0=empty), G/B/A=24-bit depth whose
   * last two bits are the page (1 = entities' own palette row, see `entityRow`).
   */
  frameTex: WebGLTexture;
  /**
   * Resolved RGBA8 color texture (bottom-up canvas rows). Lit pixels move by the palette step, so tints
   * the host painted over its palette colors (decals, underlays) survive.
   */
  colorTex: WebGLTexture;
  /** 256xN RGBA8 palette LUT texture. */
  paletteTex: WebGLTexture;
  /** The world's palette row in paletteTex. Default 0. */
  lutRow?: number;
  /** Palette row for pixels whose depth page includes 1 (pixelworld's entities' palette). Default `lutRow`. */
  entityRow?: number;
  /** Canvas viewport width/height in pixels. */
  width: number;
  height: number;
  /** Absolute screen (art) pixel coordinates of the view's top-left corner (may be fractional). */
  origin: readonly [number, number];
  /** Canvas pixels per art pixel. */
  zoom: number;
  /** [minDepth, maxDepth] mapping 24-bit depth back to world depth units. */
  depthRange: readonly [number, number];
  /** Forward projection rows for sx and sy (defaults to 2:1 ISO_PROJECTION). */
  projX?: readonly [number, number, number];
  projY?: readonly [number, number, number];
  /** Column-major 3x3 inverse projection mapping (sx, sy, depth) -> (u, v, h). Defaults to 2:1 ISO inverse. */
  invProj?: readonly number[];
  /** Shades per palette ramp (pixelworld = 6). Default 6. */
  shades?: number;
}

/** Input descriptor for an external 3D perspective low-res G-buffer. */
export interface PerspectiveTarget {
  /** RGBA8 texture: R=paletteIndex, G/B=16-bit linear depth [0..farPlane], A=coverage. */
  gbufTex: WebGLTexture;
  /** 256x1 RGBA8 indexed palette lookup texture. */
  paletteTex: WebGLTexture;
  width: number;
  height: number;
  view: Mat4;
  proj: Mat4;
  invView: Mat4;
  camForward: Vec3;
  camUp: Vec3;
  camRight: Vec3;
  fovYRad: number;
  farPlane: number;
  shades?: number;
}

export interface HybridRenderOptions {
  viewMode?: HybridViewMode;
  bayerQuantize?: boolean;
  halfResVol?: boolean;
  cleanup?: boolean;
  night?: boolean;
  zoom?: number;
  panX?: number;
  panY?: number;
  /** Optional target framebuffer (defaults to null / default canvas). */
  outputFramebuffer?: WebGLFramebuffer | null;
  /** Optional output viewport width (defaults to gl.drawingBufferWidth). */
  outputWidth?: number;
  /** Optional output viewport height (defaults to gl.drawingBufferHeight). */
  outputHeight?: number;
  /**
   * How volumes cover what's under them: their accumulated opacity from `edge[0]` to `edge[1]` covers none to all of it,
   * at most `max`. By default as accumulated (`[0, 1]`), at most 0.92 (0.85 quantized). A narrow edge draws overlapping
   * splats as one shape with a crisp outline, like metaballs: clouds with a solid body.
   */
  volumeEdge?: { edge: readonly [number, number]; max?: number };
}

export interface HybridRenderStats {
  lightSplats: number;
  volSplats: number;
  sortMs: number;
  volWidth: number;
  volHeight: number;
}

/** A composite pass's volume coverage (`HybridRenderOptions.volumeEdge`). */
function setVolumeEdge(
  gl: WebGL2RenderingContext,
  u: Record<string, WebGLUniformLocation | null | undefined>,
  opts: HybridRenderOptions,
): void {
  const v = opts.volumeEdge;
  const [lo, hi] = v?.edge ?? [0, 1];
  gl.uniform2f(u.u_volEdge ?? null, lo, Math.max(hi, lo + 1e-3));
  gl.uniform2f(u.u_volMax ?? null, v?.max ?? 0.92, v?.max ?? 0.85);
}

const MAX_LIGHTS = 1024;
const MAX_VOLS = 4096;

const DEFAULT_ISO_PROJ_X: readonly [number, number, number] = [16, -16, 0];
const DEFAULT_ISO_PROJ_Y: readonly [number, number, number] = [8, 8, -8];
// Column-major inverse of [16, -16, 0; 8, 8, -8; 1, 1, 1/3]
const DEFAULT_ISO_INV_PROJ = new Float32Array([
  0.03125, -0.03125, 0,
  0.015625, 0.015625, -0.09375,
  0.375, 0.375, 0.75,
]);

/**
 * Drop-in WebGL2 hybrid lighting & volumetric pixel-art Gaussian splat renderer.
 *
 * Composites deferred 3D palette-stepping lights, negative cloud shadows, and
 * half-resolution depth-tested volumetric splats (fog, clouds, god-rays, halos)
 * directly over an external host engine's isometric BakedImage, composed 24-bit
 * depth frame (pixelworld OverlayPassContext), or 3D G-buffer.
 */
export class HybridOverlayRenderer {
  readonly gl: WebGL2RenderingContext;
  private sorter = new DepthSorter(4096);

  private isoLightProg: WebGLProgram;
  private isoVolProg: WebGLProgram;
  private isoCompProg: WebGLProgram;

  private perspLightProg: WebGLProgram;
  private perspVolProg: WebGLProgram;
  private perspCompProg: WebGLProgram;

  private composedLightProg: WebGLProgram | null = null;
  private composedVolProg: WebGLProgram | null = null;
  private composedCompProg: WebGLProgram | null = null;

  private cleanProg: WebGLProgram;
  private presentProg: WebGLProgram;

  private uIsoLight;
  private uIsoVol;
  private uIsoComp;
  private uPerspLight;
  private uPerspVol;
  private uPerspComp;
  private uComposedLight: Record<string, WebGLUniformLocation | null> | null = null;
  private uComposedVol: Record<string, WebGLUniformLocation | null> | null = null;
  private uComposedComp: Record<string, WebGLUniformLocation | null> | null = null;
  private uClean;
  private uPresent;

  private quadVbo: WebGLBuffer;
  private lightVao: WebGLVertexArrayObject;
  private lightInstVbo: WebGLBuffer;
  private volVao: WebGLVertexArrayObject;
  private volInstVbo: WebGLBuffer;
  private emptyVao: WebGLVertexArrayObject;

  private lightW = 0;
  private lightH = 0;
  private lightTex: WebGLTexture | null = null;
  private lightFb: WebGLFramebuffer | null = null;

  private volW = 0;
  private volH = 0;
  private volTex: WebGLTexture | null = null;
  private volFb: WebGLFramebuffer | null = null;

  private perspPostW = 0;
  private perspPostH = 0;
  private perspColorTex: WebGLTexture | null = null;
  private perspDepthTex: WebGLTexture | null = null;
  private perspPostFb: WebGLFramebuffer | null = null;
  private perspCleanTex: WebGLTexture | null = null;
  private perspCleanFb: WebGLFramebuffer | null = null;

  // Zero-GC per-frame staging buffers
  private lightBuf = new Float32Array(MAX_LIGHTS * 12);
  private lightCount = 0;

  private volUnsorted = new Float32Array(MAX_VOLS * 12);
  private volDepths = new Float32Array(MAX_VOLS);
  private volSorted = new Float32Array(MAX_VOLS * 12);
  private volCount = 0;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;

    this.isoLightProg = linkProgram(gl, ISO_LIGHT_VS, ISO_LIGHT_FS);
    this.isoVolProg = linkProgram(gl, ISO_VOL_VS, ISO_VOL_FS);
    this.isoCompProg = linkProgram(gl, FULLSCREEN_VS, ISO_COMP_FS);

    this.perspLightProg = linkProgram(gl, PERSP_LIGHT_VS, PERSP_LIGHT_FS);
    this.perspVolProg = linkProgram(gl, PERSP_VOL_VS, PERSP_VOL_FS);
    this.perspCompProg = linkProgram(gl, FULLSCREEN_VS, PERSP_COMP_FS);

    this.cleanProg = linkProgram(gl, FULLSCREEN_VS, ORPHAN_CLEANUP_FS);
    this.presentProg = linkProgram(gl, FULLSCREEN_VS, PRESENT_FS);

    this.uIsoLight = cacheUniforms(gl, this.isoLightProg, ["u_baked", "u_origin", "u_size", "u_depthBase"]);
    this.uIsoVol = cacheUniforms(gl, this.isoVolProg, [
      "u_baked", "u_bakedSize", "u_volSize", "u_origin", "u_size", "u_depthBase", "u_snap", "u_halfRes",
    ]);
    this.uIsoComp = cacheUniforms(gl, this.isoCompProg, [
      "u_baked", "u_palette", "u_lightTex", "u_volTex", "u_canvasSize", "u_tileSize",
      "u_origin", "u_pan", "u_zoom", "u_viewMode", "u_quantize", "u_night", "u_shades", "u_volEdge", "u_volMax",
    ]);

    this.uPerspLight = cacheUniforms(gl, this.perspLightProg, [
      "u_gbuf", "u_view", "u_proj", "u_invView", "u_size", "u_focalY", "u_tanHalfFov", "u_aspect", "u_farPlane",
    ]);
    this.uPerspVol = cacheUniforms(gl, this.perspVolProg, [
      "u_gbuf", "u_size", "u_gbufSize", "u_volSize", "u_farPlane", "u_snap", "u_halfRes",
    ]);
    this.uPerspComp = cacheUniforms(gl, this.perspCompProg, [
      "u_gbuf", "u_palette", "u_lightTex", "u_volTex", "u_gbufSize", "u_farPlane",
      "u_viewMode", "u_quantize", "u_night", "u_shades", "u_volEdge", "u_volMax",
      "u_camForward", "u_camUp", "u_camRight", "u_tanHalfFov", "u_aspect",
    ]);
    this.uClean = cacheUniforms(gl, this.cleanProg, ["u_color", "u_depth", "u_depthGuard", "u_lumaGuard"]);
    this.uPresent = cacheUniforms(gl, this.presentProg, ["u_src", "u_canvasSize"]);

    this.quadVbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadVbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    this.lightVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.lightVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadVbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.lightInstVbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lightInstVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.lightBuf.byteLength, gl.DYNAMIC_DRAW);
    for (let i = 0; i < 3; i++) {
      gl.enableVertexAttribArray(1 + i);
      gl.vertexAttribPointer(1 + i, 4, gl.FLOAT, false, 48, i * 16);
      gl.vertexAttribDivisor(1 + i, 1);
    }

    this.volVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.volVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadVbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.volInstVbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.volInstVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.volSorted.byteLength, gl.DYNAMIC_DRAW);
    for (let i = 0; i < 3; i++) {
      gl.enableVertexAttribArray(1 + i);
      gl.vertexAttribPointer(1 + i, 4, gl.FLOAT, false, 48, i * 16);
      gl.vertexAttribDivisor(1 + i, 1);
    }

    this.emptyVao = gl.createVertexArray()!;
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  /** Reset per-frame dynamic light & volumetric queues before pushing splats. */
  beginFrame(): void {
    this.lightCount = 0;
    this.volCount = 0;
  }

  /** Push a deferred 3D light or negative cloud-shadow splat (isometric `(u, v, h)` or 3D `(x, y, z)`). */
  pushLight(
    x: number,
    y: number,
    z: number,
    radiusHoriz: number,
    radiusVert: number,
    strength: number,
    isShadow: boolean,
    r: number,
    g: number,
    b: number,
    coneAngle = 0,
    coneFocus = 0,
  ): boolean {
    if (this.lightCount >= MAX_LIGHTS) return false;
    const o = this.lightCount * 12;
    this.lightBuf[o] = x;
    this.lightBuf[o + 1] = y;
    this.lightBuf[o + 2] = z;
    this.lightBuf[o + 3] = radiusHoriz;
    this.lightBuf[o + 4] = radiusVert;
    this.lightBuf[o + 5] = strength;
    this.lightBuf[o + 6] = isShadow ? 1 : 0;
    this.lightBuf[o + 7] = coneAngle;
    this.lightBuf[o + 8] = r;
    this.lightBuf[o + 9] = g;
    this.lightBuf[o + 10] = b;
    this.lightBuf[o + 11] = coneFocus;
    this.lightCount++;
    return true;
  }

  /**
   * Push a projected 2D volumetric Gaussian splat (sorted automatically via O(N) bucket sort).
   * `posX/posY`: absolute screen art px (isometric paths) or NDC (perspective). `depth`: iso depth
   * (larger = nearer) or positive view Z (perspective). `rx/ry`: std-dev in target art/G-buffer px,
   * independent of `halfResVol`.
   */
  pushVolumetric(
    posX: number,
    posY: number,
    depth: number,
    thickness: number,
    rx: number,
    ry: number,
    angleRad: number,
    r: number,
    g: number,
    b: number,
    opacity: number,
  ): boolean {
    if (this.volCount >= MAX_VOLS) return false;
    const o = this.volCount * 12;
    this.volUnsorted[o] = posX;
    this.volUnsorted[o + 1] = posY;
    this.volUnsorted[o + 2] = depth;
    this.volUnsorted[o + 3] = thickness;
    this.volUnsorted[o + 4] = rx;
    this.volUnsorted[o + 5] = ry;
    this.volUnsorted[o + 6] = Math.cos(angleRad);
    this.volUnsorted[o + 7] = Math.sin(angleRad);
    this.volUnsorted[o + 8] = r;
    this.volUnsorted[o + 9] = g;
    this.volUnsorted[o + 10] = b;
    this.volUnsorted[o + 11] = opacity;
    this.volDepths[this.volCount] = depth;
    this.volCount++;
    return true;
  }

  private ensureLightVolFbos(w: number, h: number, halfResVol: boolean): void {
    const gl = this.gl;
    if (this.lightW !== w || this.lightH !== h) {
      if (this.lightFb) gl.deleteFramebuffer(this.lightFb);
      if (this.lightTex) gl.deleteTexture(this.lightTex);
      this.lightTex = createTextureRGBA8(gl, w, h, null, gl.NEAREST);
      this.lightFb = createFramebuffer(gl, [this.lightTex]);
      this.lightW = w;
      this.lightH = h;
    }
    const vw = halfResVol ? Math.max(1, Math.ceil(w / 2)) : w;
    const vh = halfResVol ? Math.max(1, Math.ceil(h / 2)) : h;
    if (this.volW !== vw || this.volH !== vh) {
      if (this.volFb) gl.deleteFramebuffer(this.volFb);
      if (this.volTex) gl.deleteTexture(this.volTex);
      this.volTex = createTextureRGBA8(gl, vw, vh, null, gl.LINEAR);
      this.volFb = createFramebuffer(gl, [this.volTex]);
      this.volW = vw;
      this.volH = vh;
    }
  }

  private ensurePerspPostFbos(w: number, h: number): void {
    if (this.perspPostW === w && this.perspPostH === h) return;
    const gl = this.gl;
    if (this.perspPostFb) gl.deleteFramebuffer(this.perspPostFb);
    if (this.perspColorTex) gl.deleteTexture(this.perspColorTex);
    if (this.perspDepthTex) gl.deleteTexture(this.perspDepthTex);
    if (this.perspCleanFb) gl.deleteFramebuffer(this.perspCleanFb);
    if (this.perspCleanTex) gl.deleteTexture(this.perspCleanTex);

    this.perspColorTex = createTextureRGBA8(gl, w, h, null, gl.NEAREST);
    this.perspDepthTex = createTextureRGBA8(gl, w, h, null, gl.NEAREST);
    this.perspPostFb = createFramebuffer(gl, [this.perspColorTex, this.perspDepthTex]);

    this.perspCleanTex = createTextureRGBA8(gl, w, h, null, gl.NEAREST);
    this.perspCleanFb = createFramebuffer(gl, [this.perspCleanTex]);

    this.perspPostW = w;
    this.perspPostH = h;
  }

  private sortVolumetrics(ascending: boolean): number {
    if (this.volCount === 0) return 0;
    const res = this.sorter.sortDepths(this.volDepths, this.volCount, ascending);
    const order = res.order;
    const src = this.volUnsorted;
    const dst = this.volSorted;
    for (let i = 0; i < res.count; i++) {
      const s = order[i]! * 12;
      const d = i * 12;
      dst[d] = src[s]!;
      dst[d + 1] = src[s + 1]!;
      dst[d + 2] = src[s + 2]!;
      dst[d + 3] = src[s + 3]!;
      dst[d + 4] = src[s + 4]!;
      dst[d + 5] = src[s + 5]!;
      dst[d + 6] = src[s + 6]!;
      dst[d + 7] = src[s + 7]!;
      dst[d + 8] = src[s + 8]!;
      dst[d + 9] = src[s + 9]!;
      dst[d + 10] = src[s + 10]!;
      dst[d + 11] = src[s + 11]!;
    }
    return res.sortMs;
  }

  /** Composite queued isometric lights & volumetrics over an external BakedImage texture. */
  renderIsometric(target: IsometricTarget, opts: HybridRenderOptions = {}): HybridRenderStats {
    const gl = this.gl;
    const halfRes = opts.halfResVol !== false;
    const quantize = opts.bayerQuantize !== false;
    const mode = opts.viewMode ?? "hybrid";
    this.ensureLightVolFbos(target.width, target.height, halfRes);

    // Ascending isometric depth (larger d = closer to camera)
    const sortMs = this.sortVolumetrics(true);

    // Pass 1: Deferred light/shadow splats
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.lightFb);
    gl.viewport(0, 0, target.width, target.height);
    gl.disable(gl.DEPTH_TEST);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    if (this.lightCount > 0 && mode !== "baked") {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.useProgram(this.isoLightProg);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, target.bakedTex);
      gl.uniform1i(this.uIsoLight.u_baked, 0);
      gl.uniform2f(this.uIsoLight.u_origin, target.originX, target.originY);
      gl.uniform2f(this.uIsoLight.u_size, target.width, target.height);
      gl.uniform1f(this.uIsoLight.u_depthBase, target.depthBase);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.lightInstVbo);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.lightBuf.subarray(0, this.lightCount * 12));
      gl.bindVertexArray(this.lightVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.lightCount);
    }

    // Pass 2: Half-res or full-res depth-tested volumetric splats
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.volFb);
    gl.viewport(0, 0, this.volW, this.volH);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    if (this.volCount > 0 && mode !== "baked") {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(this.isoVolProg);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, target.bakedTex);
      gl.uniform1i(this.uIsoVol.u_baked, 0);
      gl.uniform2f(this.uIsoVol.u_bakedSize, target.width, target.height);
      gl.uniform2f(this.uIsoVol.u_volSize, this.volW, this.volH);
      gl.uniform2f(this.uIsoVol.u_origin, target.originX, target.originY);
      gl.uniform2f(this.uIsoVol.u_size, target.width, target.height);
      gl.uniform1f(this.uIsoVol.u_depthBase, target.depthBase);
      gl.uniform1f(this.uIsoVol.u_snap, quantize ? 1 : 0);
      gl.uniform1f(this.uIsoVol.u_halfRes, halfRes ? 1 : 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.volInstVbo);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.volSorted.subarray(0, this.volCount * 12));
      gl.bindVertexArray(this.volVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.volCount);
    }

    // Pass 3: World-anchored Bayer composite to display canvas (or host FBO)
    const outW = opts.outputWidth ?? gl.drawingBufferWidth;
    const outH = opts.outputHeight ?? gl.drawingBufferHeight;
    gl.bindFramebuffer(gl.FRAMEBUFFER, opts.outputFramebuffer ?? null);
    gl.viewport(0, 0, outW, outH);
    gl.disable(gl.BLEND);
    gl.useProgram(this.isoCompProg);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, target.bakedTex);
    gl.uniform1i(this.uIsoComp.u_baked, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, target.paletteTex);
    gl.uniform1i(this.uIsoComp.u_palette, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.lightTex);
    gl.uniform1i(this.uIsoComp.u_lightTex, 2);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.volTex);
    gl.uniform1i(this.uIsoComp.u_volTex, 3);

    const modeInt = mode === "hybrid" ? 0 : mode === "baked" ? 1 : mode === "depth" ? 2 : 3;
    gl.uniform2f(this.uIsoComp.u_canvasSize, outW, outH);
    gl.uniform2f(this.uIsoComp.u_tileSize, target.width, target.height);
    gl.uniform2f(this.uIsoComp.u_origin, target.originX, target.originY);
    gl.uniform2f(this.uIsoComp.u_pan, opts.panX ?? 0, opts.panY ?? 0);
    gl.uniform1f(this.uIsoComp.u_zoom, opts.zoom ?? 2);
    gl.uniform1i(this.uIsoComp.u_viewMode, modeInt);
    gl.uniform1f(this.uIsoComp.u_quantize, quantize ? 1 : 0);
    gl.uniform1f(this.uIsoComp.u_night, opts.night ? 1 : 0);
    setVolumeEdge(gl, this.uIsoComp, opts);
    gl.uniform1i(this.uIsoComp.u_shades, target.shades ?? 6);

    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);

    return {
      lightSplats: this.lightCount,
      volSplats: this.volCount,
      sortMs,
      volWidth: this.volW,
      volHeight: this.volH,
    };
  }

  /** Composite queued 3D perspective lights & volumetrics over a low-res 3D G-buffer. */
  renderPerspective(target: PerspectiveTarget, opts: HybridRenderOptions = {}): HybridRenderStats {
    const gl = this.gl;
    const halfRes = opts.halfResVol !== false;
    const quantize = opts.bayerQuantize !== false;
    const mode = opts.viewMode ?? "hybrid";
    this.ensureLightVolFbos(target.width, target.height, halfRes);
    this.ensurePerspPostFbos(target.width, target.height);

    // Descending viewZ (largest viewZ = farthest from camera -> drawn first!)
    const sortMs = this.sortVolumetrics(false);

    const aspect = target.width / Math.max(1, target.height);
    const tanHalfFov = Math.tan(target.fovYRad * 0.5);
    const focalY = target.height / (2 * tanHalfFov);

    // Pass 1: Perspective deferred light & cloud-shadow splats
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.lightFb);
    gl.viewport(0, 0, target.width, target.height);
    gl.disable(gl.DEPTH_TEST);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    if (this.lightCount > 0 && mode !== "baked") {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.useProgram(this.perspLightProg);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, target.gbufTex);
      gl.uniform1i(this.uPerspLight.u_gbuf, 0);
      gl.uniformMatrix4fv(this.uPerspLight.u_view, false, target.view);
      gl.uniformMatrix4fv(this.uPerspLight.u_proj, false, target.proj);
      gl.uniformMatrix4fv(this.uPerspLight.u_invView, false, target.invView);
      gl.uniform2f(this.uPerspLight.u_size, target.width, target.height);
      gl.uniform1f(this.uPerspLight.u_focalY, focalY);
      gl.uniform1f(this.uPerspLight.u_tanHalfFov, tanHalfFov);
      gl.uniform1f(this.uPerspLight.u_aspect, aspect);
      gl.uniform1f(this.uPerspLight.u_farPlane, target.farPlane);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.lightInstVbo);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.lightBuf.subarray(0, this.lightCount * 12));
      gl.bindVertexArray(this.lightVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.lightCount);
    }

    // Pass 2: Half-res perspective volumetric splats
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.volFb);
    gl.viewport(0, 0, this.volW, this.volH);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    if (this.volCount > 0 && mode !== "baked") {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(this.perspVolProg);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, target.gbufTex);
      gl.uniform1i(this.uPerspVol.u_gbuf, 0);
      // Radii are in G-buffer pixels whatever the volumetric resolution (matches the iso paths)
      gl.uniform2f(this.uPerspVol.u_size, target.width, target.height);
      gl.uniform2f(this.uPerspVol.u_gbufSize, target.width, target.height);
      gl.uniform2f(this.uPerspVol.u_volSize, this.volW, this.volH);
      gl.uniform1f(this.uPerspVol.u_farPlane, target.farPlane);
      gl.uniform1f(this.uPerspVol.u_snap, quantize ? 1 : 0);
      gl.uniform1f(this.uPerspVol.u_halfRes, halfRes ? 1 : 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.volInstVbo);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.volSorted.subarray(0, this.volCount * 12));
      gl.bindVertexArray(this.volVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.volCount);
    }

    // Pass 3: Perspective skybox + distance outlines + 4x4 Bayer composite -> perspPostFb
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.perspPostFb);
    gl.viewport(0, 0, target.width, target.height);
    gl.disable(gl.BLEND);
    gl.useProgram(this.perspCompProg);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, target.gbufTex);
    gl.uniform1i(this.uPerspComp.u_gbuf, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, target.paletteTex);
    gl.uniform1i(this.uPerspComp.u_palette, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.lightTex);
    gl.uniform1i(this.uPerspComp.u_lightTex, 2);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.volTex);
    gl.uniform1i(this.uPerspComp.u_volTex, 3);

    const modeInt = mode === "hybrid" ? 0 : mode === "baked" ? 1 : mode === "depth" ? 2 : 3;
    gl.uniform2f(this.uPerspComp.u_gbufSize, target.width, target.height);
    gl.uniform1f(this.uPerspComp.u_farPlane, target.farPlane);
    gl.uniform1i(this.uPerspComp.u_viewMode, modeInt);
    gl.uniform1f(this.uPerspComp.u_quantize, quantize ? 1 : 0);
    gl.uniform1f(this.uPerspComp.u_night, opts.night ? 1 : 0);
    setVolumeEdge(gl, this.uPerspComp, opts);
    gl.uniform1i(this.uPerspComp.u_shades, target.shades ?? 6);
    gl.uniform3f(this.uPerspComp.u_camForward, target.camForward[0], target.camForward[1], target.camForward[2]);
    gl.uniform3f(this.uPerspComp.u_camUp, target.camUp[0], target.camUp[1], target.camUp[2]);
    gl.uniform3f(this.uPerspComp.u_camRight, target.camRight[0], target.camRight[1], target.camRight[2]);
    gl.uniform1f(this.uPerspComp.u_tanHalfFov, tanHalfFov);
    gl.uniform1f(this.uPerspComp.u_aspect, aspect);

    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // Optional Pass 4: 8-neighbor orphan-speck anti-flicker cleanup (CLEAN_FS!)
    let finalTex = this.perspColorTex!;
    if (opts.cleanup !== false && modeInt === 0) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.perspCleanFb);
      gl.viewport(0, 0, target.width, target.height);
      gl.useProgram(this.cleanProg);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.perspColorTex);
      gl.uniform1i(this.uClean.u_color, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.perspDepthTex);
      gl.uniform1i(this.uClean.u_depth, 1);
      gl.uniform1f(this.uClean.u_depthGuard, 0.02);
      gl.uniform1f(this.uClean.u_lumaGuard, 0.26);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      finalTex = this.perspCleanTex!;
    }

    // Present nearest-neighbor to display canvas (or host FBO)
    const outW = opts.outputWidth ?? gl.drawingBufferWidth;
    const outH = opts.outputHeight ?? gl.drawingBufferHeight;
    gl.bindFramebuffer(gl.FRAMEBUFFER, opts.outputFramebuffer ?? null);
    gl.viewport(0, 0, outW, outH);
    gl.useProgram(this.presentProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, finalTex);
    gl.uniform1i(this.uPresent.u_src, 0);
    gl.uniform2f(this.uPresent.u_canvasSize, outW, outH);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);

    return {
      lightSplats: this.lightCount,
      volSplats: this.volCount,
      sortMs,
      volWidth: this.volW,
      volHeight: this.volH,
    };
  }

  private ensureComposedProgs(): void {
    if (this.composedLightProg) return;
    const gl = this.gl;
    this.composedLightProg = linkProgram(gl, COMPOSED_ISO_LIGHT_VS, COMPOSED_ISO_LIGHT_FS);
    this.composedVolProg = linkProgram(gl, ISO_VOL_VS, COMPOSED_ISO_VOL_FS);
    this.composedCompProg = linkProgram(gl, FULLSCREEN_VS, COMPOSED_ISO_COMP_FS);

    this.uComposedLight = cacheUniforms(gl, this.composedLightProg, [
      "u_frame", "u_canvasSize", "u_origin", "u_viewOrigin", "u_artSize", "u_zoom", "u_depthRange",
      "u_projX", "u_projY", "u_invProj",
    ]);
    this.uComposedVol = cacheUniforms(gl, this.composedVolProg, [
      "u_frame", "u_canvasSize", "u_volSize", "u_origin", "u_viewOrigin", "u_zoom", "u_size", "u_depthRange",
      "u_snap", "u_halfRes",
    ]);
    this.uComposedComp = cacheUniforms(gl, this.composedCompProg, [
      "u_frame", "u_color", "u_palette", "u_lightTex", "u_volTex",
      "u_canvasSize", "u_artSize", "u_origin", "u_viewOrigin", "u_zoom", "u_lutRow", "u_entityRow", "u_shades",
      "u_viewMode", "u_quantize", "u_night", "u_volEdge", "u_volMax",
    ]);
  }

  /**
   * Composite queued isometric 3D lights & depth-occluded volumetric splats directly
   * over a full-viewport composed 24-bit depth frame (e.g. pixelworld's Compositor OverlayPassContext).
   */
  renderComposedIsometric(target: ComposedIsometricTarget, opts: HybridRenderOptions = {}): HybridRenderStats {
    this.ensureComposedProgs();
    const gl = this.gl;
    const halfRes = opts.halfResVol !== false;
    const quantize = opts.bayerQuantize !== false;
    const mode = opts.viewMode ?? "hybrid";
    const zoom = Math.max(0.01, target.zoom);
    // Light/vol grids sit on whole art pixels from floor(origin); the host's origin is usually
    // fractional while scrolling, so the grid needs one extra column and row to cover the view.
    const [viewX, viewY] = target.origin;
    const gridX = Math.floor(viewX);
    const gridY = Math.floor(viewY);
    const artW = Math.max(1, Math.ceil(target.width / zoom)) + 1;
    const artH = Math.max(1, Math.ceil(target.height / zoom)) + 1;
    this.ensureLightVolFbos(artW, artH, halfRes);

    // Ascending isometric depth (larger d = closer to camera)
    const sortMs = this.sortVolumetrics(true);

    const projX = target.projX ?? DEFAULT_ISO_PROJ_X;
    const projY = target.projY ?? DEFAULT_ISO_PROJ_Y;
    const invProj = target.invProj ? new Float32Array(target.invProj) : DEFAULT_ISO_INV_PROJ;

    // Pass 1: Art-resolution deferred light/shadow splats
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.lightFb);
    gl.viewport(0, 0, artW, artH);
    gl.disable(gl.DEPTH_TEST);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    if (this.lightCount > 0 && mode !== "baked") {
      const u = this.uComposedLight!;
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.useProgram(this.composedLightProg);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, target.frameTex);
      gl.uniform1i(u.u_frame!, 0);
      gl.uniform2f(u.u_canvasSize!, target.width, target.height);
      gl.uniform2f(u.u_origin!, gridX, gridY);
      gl.uniform2f(u.u_viewOrigin!, viewX, viewY);
      gl.uniform2f(u.u_artSize!, artW, artH);
      gl.uniform1f(u.u_zoom!, zoom);
      gl.uniform2f(u.u_depthRange!, target.depthRange[0], target.depthRange[1]);
      gl.uniform3f(u.u_projX!, projX[0], projX[1], projX[2]);
      gl.uniform3f(u.u_projY!, projY[0], projY[1], projY[2]);
      gl.uniformMatrix3fv(u.u_invProj!, false, invProj);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.lightInstVbo);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.lightBuf.subarray(0, this.lightCount * 12));
      gl.bindVertexArray(this.lightVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.lightCount);
    }

    // Pass 2: Half-art-res (or art-res) 24-bit depth-occluded volumetric splats
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.volFb);
    gl.viewport(0, 0, this.volW, this.volH);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    if (this.volCount > 0 && mode !== "baked") {
      const u = this.uComposedVol!;
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(this.composedVolProg);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, target.frameTex);
      gl.uniform1i(u.u_frame!, 0);
      gl.uniform2f(u.u_canvasSize!, target.width, target.height);
      gl.uniform2f(u.u_volSize!, this.volW, this.volH);
      gl.uniform2f(u.u_origin!, gridX, gridY);
      gl.uniform2f(u.u_viewOrigin!, viewX, viewY);
      gl.uniform1f(u.u_zoom!, zoom);
      gl.uniform2f(u.u_size!, artW, artH);
      gl.uniform2f(u.u_depthRange!, target.depthRange[0], target.depthRange[1]);
      gl.uniform1f(u.u_snap!, quantize ? 1 : 0);
      gl.uniform1f(u.u_halfRes!, halfRes ? 1 : 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.volInstVbo);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.volSorted.subarray(0, this.volCount * 12));
      gl.bindVertexArray(this.volVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.volCount);
    }

    // Pass 3: World-anchored Bayer composite to target framebuffer
    const outW = opts.outputWidth ?? target.width;
    const outH = opts.outputHeight ?? target.height;
    gl.bindFramebuffer(gl.FRAMEBUFFER, opts.outputFramebuffer ?? null);
    gl.viewport(0, 0, outW, outH);
    gl.disable(gl.BLEND);
    gl.useProgram(this.composedCompProg);

    const u = this.uComposedComp!;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, target.frameTex);
    gl.uniform1i(u.u_frame!, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, target.colorTex);
    gl.uniform1i(u.u_color!, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, target.paletteTex);
    gl.uniform1i(u.u_palette!, 2);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.lightTex);
    gl.uniform1i(u.u_lightTex!, 3);
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, this.volTex);
    gl.uniform1i(u.u_volTex!, 4);

    const modeInt = mode === "hybrid" ? 0 : mode === "baked" ? 1 : mode === "depth" ? 2 : 3;
    gl.uniform2f(u.u_canvasSize!, target.width, target.height);
    gl.uniform2f(u.u_artSize!, artW, artH);
    gl.uniform2f(u.u_origin!, gridX, gridY);
    gl.uniform2f(u.u_viewOrigin!, viewX, viewY);
    gl.uniform1f(u.u_zoom!, zoom);
    const lutRow = target.lutRow ?? 0;
    gl.uniform1i(u.u_lutRow!, lutRow);
    gl.uniform1i(u.u_entityRow!, target.entityRow ?? lutRow);
    gl.uniform1i(u.u_shades!, target.shades ?? 6);
    gl.uniform1i(u.u_viewMode!, modeInt);
    gl.uniform1f(u.u_quantize!, quantize ? 1 : 0);
    gl.uniform1f(u.u_night!, opts.night ? 1 : 0);
    setVolumeEdge(gl, u, opts);

    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);

    return {
      lightSplats: this.lightCount,
      volSplats: this.volCount,
      sortMs,
      volWidth: this.volW,
      volHeight: this.volH,
    };
  }

  dispose(): void {
    const gl = this.gl;
    for (const p of [
      this.isoLightProg, this.isoVolProg, this.isoCompProg,
      this.perspLightProg, this.perspVolProg, this.perspCompProg,
      this.composedLightProg, this.composedVolProg, this.composedCompProg,
      this.cleanProg, this.presentProg,
    ]) {
      if (p) gl.deleteProgram(p);
    }
    for (const b of [this.quadVbo, this.lightInstVbo, this.volInstVbo]) gl.deleteBuffer(b);
    for (const v of [this.lightVao, this.volVao, this.emptyVao]) gl.deleteVertexArray(v);
    for (const fb of [this.lightFb, this.volFb, this.perspPostFb, this.perspCleanFb]) {
      if (fb) gl.deleteFramebuffer(fb);
    }
    for (const t of [this.lightTex, this.volTex, this.perspColorTex, this.perspDepthTex, this.perspCleanTex]) {
      if (t) gl.deleteTexture(t);
    }
  }
}
