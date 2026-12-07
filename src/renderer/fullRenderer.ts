import type { SplatBuffer } from "../core/buffer.js";
import { DepthSorter } from "../core/sort.js";
import type { SplatCamera, Vec3 } from "../core/types.js";
import type { OklabPalette } from "../look/palette.js";
import { FULLSCREEN_VS, ORPHAN_CLEANUP_FS } from "../look/shaders.js";
import {
  cacheUniforms,
  createFramebuffer,
  createTextureRGBA16F,
  createTextureRGBA32F,
  createTextureRGBA8,
  linkProgram,
} from "./gl.js";
import { FULL_POST_FS, FULL_SPLAT_FS, FULL_SPLAT_VS, PRESENT_FS } from "./splatShaders.js";

export type FullViewMode = "final" | "raw" | "depth";

export interface PixelSplatRenderOptions {
  /** Integer pixel scale factor (e.g., 3 means 1 art pixel = 3x3 display pixels). Default 3. */
  pixelSize?: number;
  /** Optional explicit internal pixel-art width (overrides pixelSize). */
  width?: number;
  /** Optional explicit internal pixel-art height (overrides pixelSize). */
  height?: number;
  /** Optional OKLab palette for perceptual palette quantization. Null = full color. */
  palette?: OklabPalette | null;
  /** Ordered Bayer dither strength [0..1]. Default 0.75. */
  dither?: number;
  /** Snap splat centers to pixel centers to reduce subpixel crawl. Default true. */
  snapCenters?: boolean;
  /** Anti-aliasing covariance dilation in px^2. Default 0.25. */
  dilate?: number;
  /** Silhouette & material-boundary outline strength [0..1]. Default 0.7. */
  outlineStrength?: number;
  /** Depth jump threshold (normalized [0..1]) for silhouette outlines. Default 0.015. */
  outlineThreshold?: number;
  /** Enable 8-neighbor depth/luminance-guarded orphan-speck anti-flicker cleanup. Default true. */
  cleanup?: boolean;
  /** Background RGB color in [0..1]. Default [0.03, 0.03, 0.05]. */
  background?: Vec3;
  /** Elapsed time in seconds for GPU procedural splat animations. Default 0. */
  time?: number;
  /** Max screen radius in art pixels per splat (clamps near-camera overdraw). Default 96. */
  maxRadiusPx?: number;
  /** Debug/inspection view mode. Default "final". */
  viewMode?: FullViewMode;
}

export interface FullRenderStats {
  fps: number;
  totalSplats: number;
  visibleSplats: number;
  sortMs: number;
  renderWidth: number;
  renderHeight: number;
}

const SPLATS_PER_ROW = 512;

/**
 * Standalone full-scene WebGL2 pixel-art 3D Gaussian Splat renderer.
 *
 * Pipeline:
 *   1. Zero-allocation O(N) back-to-front depth sort (CPU DepthSorter)
 *   2. Instanced 3D symmetric-covariance Jacobian splat rasterization to low-res MRT FBO
 *      (color + weighted depth/materialId, with GPU animation & optional center snapping)
 *   3. Pixel-art resolve pass (anti-pillow-shading outlines + OKLab palette + 4x4 Bayer)
 *   4. Optional 8-neighbor orphan-speck cleanup pass (CLEAN_FS)
 *   5. Crisp nearest-neighbor upscale to the display canvas
 */
export class PixelSplatRenderer {
  readonly gl: WebGL2RenderingContext;
  private readonly ownsContext: boolean;
  private sorter = new DepthSorter(4096);

  private splatProg: WebGLProgram;
  private postProg: WebGLProgram;
  private cleanProg: WebGLProgram;
  private presentProg: WebGLProgram;

  private uSplat;
  private uPost;
  private uClean;
  private uPresent;

  private quadVbo: WebGLBuffer;
  private orderVbo: WebGLBuffer;
  private orderCap = 0;
  private splatVao: WebGLVertexArrayObject;
  private emptyVao: WebGLVertexArrayObject;

  private splatTex: WebGLTexture | null = null;
  private splatBuffer: SplatBuffer | null = null;

  private fboW = 0;
  private fboH = 0;
  private rawColorTex: WebGLTexture | null = null;
  private rawDepthMatTex: WebGLTexture | null = null;
  private rawFb: WebGLFramebuffer | null = null;

  private postColorTex: WebGLTexture | null = null;
  private postDepthTex: WebGLTexture | null = null;
  private postFb: WebGLFramebuffer | null = null;

  private cleanColorTex: WebGLTexture | null = null;
  private cleanFb: WebGLFramebuffer | null = null;

  /**
   * Depth/material targets are RGBA16F when `EXT_color_buffer_float` exists (nearly all WebGL2).
   * RGBA8 fallback keeps working but quantizes the premultiplied depth enough to speckle outlines.
   */
  private readonly floatDepth: boolean;

  private palRgbScratch = new Float32Array(64 * 3);
  private palLabScratch = new Float32Array(64 * 3);

  private lastFrameMs = typeof performance !== "undefined" ? performance.now() : 0;
  private smoothFps = 60;

  constructor(target: HTMLCanvasElement | WebGL2RenderingContext) {
    if ("getContext" in target) {
      const ctx = target.getContext("webgl2", {
        alpha: false,
        antialias: false,
        depth: false,
        preserveDrawingBuffer: false,
      });
      if (!ctx) throw new Error("PixelSplatRenderer requires WebGL2");
      this.gl = ctx;
      this.ownsContext = true;
    } else {
      this.gl = target;
      this.ownsContext = false;
    }

    const gl = this.gl;
    this.floatDepth = gl.getExtension("EXT_color_buffer_float") !== null;
    this.splatProg = linkProgram(gl, FULL_SPLAT_VS, FULL_SPLAT_FS);
    this.postProg = linkProgram(gl, FULLSCREEN_VS, FULL_POST_FS);
    this.cleanProg = linkProgram(gl, FULLSCREEN_VS, ORPHAN_CLEANUP_FS);
    this.presentProg = linkProgram(gl, FULLSCREEN_VS, PRESENT_FS);

    this.uSplat = cacheUniforms(gl, this.splatProg, [
      "u_splatTex",
      "u_splatsPerRow",
      "u_view",
      "u_proj",
      "u_viewport",
      "u_focalY",
      "u_ortho",
      "u_near",
      "u_far",
      "u_time",
      "u_dilate",
      "u_snap",
      "u_maxRadiusPx",
    ]);
    this.uPost = cacheUniforms(gl, this.postProg, [
      "u_color",
      "u_depthMat",
      "u_background",
      "u_palCount",
      "u_palRgb",
      "u_palLab",
      "u_dither",
      "u_outlineStrength",
      "u_outlineThresh",
      "u_viewMode",
    ]);
    this.uClean = cacheUniforms(gl, this.cleanProg, [
      "u_color",
      "u_depth",
      "u_depthGuard",
      "u_lumaGuard",
    ]);
    this.uPresent = cacheUniforms(gl, this.presentProg, ["u_src", "u_canvasSize"]);

    // Instanced quad VAO
    this.quadVbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadVbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    this.orderVbo = gl.createBuffer()!;
    this.splatVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.splatVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadVbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.orderVbo);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribIPointer(1, 1, gl.INT, 0, 0);
    gl.vertexAttribDivisor(1, 1);

    this.emptyVao = gl.createVertexArray()!;
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  /** Upload a {@link SplatBuffer} to GPU RGBA32F storage. Call again whenever splats change. */
  upload(buffer: SplatBuffer): void {
    const gl = this.gl;
    this.splatBuffer = buffer;
    if (this.splatTex) gl.deleteTexture(this.splatTex);
    const packed = buffer.toRGBA32FTexture(SPLATS_PER_ROW);
    this.splatTex = createTextureRGBA32F(gl, packed.width, packed.height, packed.data);

    if (buffer.count > this.orderCap) {
      this.orderCap = Math.max(1024, buffer.count);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.orderVbo);
      gl.bufferData(gl.ARRAY_BUFFER, this.orderCap * 4, gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
    }
  }

  private ensureFbos(w: number, h: number): void {
    if (this.fboW === w && this.fboH === h) return;
    const gl = this.gl;
    for (const fb of [this.rawFb, this.postFb, this.cleanFb]) {
      if (fb) gl.deleteFramebuffer(fb);
    }
    for (const tex of [
      this.rawColorTex,
      this.rawDepthMatTex,
      this.postColorTex,
      this.postDepthTex,
      this.cleanColorTex,
    ]) {
      if (tex) gl.deleteTexture(tex);
    }

    const depthTex = () =>
      this.floatDepth ? createTextureRGBA16F(gl, w, h) : createTextureRGBA8(gl, w, h, null, gl.NEAREST);

    this.rawColorTex = createTextureRGBA8(gl, w, h, null, gl.NEAREST);
    this.rawDepthMatTex = depthTex();
    this.rawFb = createFramebuffer(gl, [this.rawColorTex, this.rawDepthMatTex]);

    this.postColorTex = createTextureRGBA8(gl, w, h, null, gl.NEAREST);
    this.postDepthTex = depthTex();
    this.postFb = createFramebuffer(gl, [this.postColorTex, this.postDepthTex]);

    this.cleanColorTex = createTextureRGBA8(gl, w, h, null, gl.NEAREST);
    this.cleanFb = createFramebuffer(gl, [this.cleanColorTex]);

    this.fboW = w;
    this.fboH = h;
  }

  /** Render the uploaded splats from `camera` to the WebGL2 canvas. */
  render(camera: SplatCamera, opts: PixelSplatRenderOptions = {}): FullRenderStats {
    const now = typeof performance !== "undefined" ? performance.now() : 0;
    const dt = Math.max(1, now - this.lastFrameMs);
    this.lastFrameMs = now;
    this.smoothFps = this.smoothFps * 0.9 + (1000 / dt) * 0.1;

    const gl = this.gl;
    const canvasW = gl.drawingBufferWidth;
    const canvasH = gl.drawingBufferHeight;
    const pixelSize = Math.max(1, Math.round(opts.pixelSize ?? 3));
    const renderW = Math.max(16, opts.width ?? Math.max(32, Math.floor(canvasW / pixelSize)));
    const renderH = Math.max(16, opts.height ?? Math.max(32, Math.floor(canvasH / pixelSize)));

    this.ensureFbos(renderW, renderH);

    // Scale camera focal length from display/provided viewport to internal art-pixel height
    const focalScale = renderH / Math.max(1, canvasH);
    const artFocalY = camera.focalY * focalScale;

    let visibleSplats = 0;
    let sortMs = 0;

    // 1. Splat Rasterization Pass -> rawFb (color + weighted depth/materialId)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.rawFb);
    gl.viewport(0, 0, renderW, renderH);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 0]);
    gl.clearBufferfv(gl.COLOR, 1, [0, 0, 0, 0]);

    if (this.splatBuffer && this.splatTex && this.splatBuffer.count > 0) {
      const sorted = this.sorter.sortBuffer(this.splatBuffer, camera.view, camera.near);
      visibleSplats = sorted.count;
      sortMs = sorted.sortMs;

      if (visibleSplats > 0) {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.useProgram(this.splatProg);

        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.splatTex);
        gl.uniform1i(this.uSplat.u_splatTex, 0);
        gl.uniform1i(this.uSplat.u_splatsPerRow, SPLATS_PER_ROW);
        gl.uniformMatrix4fv(this.uSplat.u_view, false, camera.view);
        gl.uniformMatrix4fv(this.uSplat.u_proj, false, camera.proj);
        gl.uniform2f(this.uSplat.u_viewport, renderW, renderH);
        gl.uniform1f(this.uSplat.u_focalY, artFocalY);
        gl.uniform1f(this.uSplat.u_ortho, camera.ortho ? 1.0 : 0.0);
        gl.uniform1f(this.uSplat.u_near, camera.near);
        gl.uniform1f(this.uSplat.u_far, camera.far);
        gl.uniform1f(this.uSplat.u_time, opts.time ?? 0);
        gl.uniform1f(this.uSplat.u_dilate, opts.dilate ?? 0.25);
        gl.uniform1f(this.uSplat.u_snap, opts.snapCenters !== false ? 1.0 : 0.0);
        gl.uniform1f(this.uSplat.u_maxRadiusPx, opts.maxRadiusPx ?? 96);

        gl.bindBuffer(gl.ARRAY_BUFFER, this.orderVbo);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, sorted.order);
        gl.bindVertexArray(this.splatVao);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, visibleSplats);
      }
    }

    // 2. Pixel-Art Resolve Pass (Outlines + OKLab Palette + 4x4 Bayer Dither)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.postFb);
    gl.viewport(0, 0, renderW, renderH);
    gl.disable(gl.BLEND);
    gl.useProgram(this.postProg);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.rawColorTex);
    gl.uniform1i(this.uPost.u_color, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.rawDepthMatTex);
    gl.uniform1i(this.uPost.u_depthMat, 1);

    const bg = opts.background ?? [0.03, 0.03, 0.05];
    gl.uniform3f(this.uPost.u_background, bg[0], bg[1], bg[2]);

    const pal = opts.palette ?? null;
    if (pal && pal.count > 0) {
      this.palRgbScratch.fill(0);
      this.palLabScratch.fill(0);
      this.palRgbScratch.set(pal.rgb);
      this.palLabScratch.set(pal.oklab);
      gl.uniform1i(this.uPost.u_palCount, pal.count);
      gl.uniform3fv(this.uPost.u_palRgb, this.palRgbScratch);
      gl.uniform3fv(this.uPost.u_palLab, this.palLabScratch);
    } else {
      gl.uniform1i(this.uPost.u_palCount, 0);
    }

    const modeInt = opts.viewMode === "raw" ? 1 : opts.viewMode === "depth" ? 2 : 0;
    gl.uniform1f(this.uPost.u_dither, opts.dither ?? 0.75);
    gl.uniform1f(this.uPost.u_outlineStrength, opts.outlineStrength ?? 0.7);
    gl.uniform1f(this.uPost.u_outlineThresh, opts.outlineThreshold ?? 0.015);
    gl.uniform1i(this.uPost.u_viewMode, modeInt);

    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 3. Optional 8-Neighbor Orphan-Speck Anti-Flicker Cleanup (CLEAN_FS)
    let finalTex = this.postColorTex!;
    if (opts.cleanup !== false && modeInt === 0) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.cleanFb);
      gl.viewport(0, 0, renderW, renderH);
      gl.useProgram(this.cleanProg);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.postColorTex);
      gl.uniform1i(this.uClean.u_color, 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.postDepthTex);
      gl.uniform1i(this.uClean.u_depth, 1);

      gl.uniform1f(this.uClean.u_depthGuard, 0.025);
      gl.uniform1f(this.uClean.u_lumaGuard, 0.28);

      gl.drawArrays(gl.TRIANGLES, 0, 3);
      finalTex = this.cleanColorTex!;
    }

    // 4. Present Nearest-Neighbor to Display Canvas
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvasW, canvasH);
    gl.useProgram(this.presentProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, finalTex);
    gl.uniform1i(this.uPresent.u_src, 0);
    gl.uniform2f(this.uPresent.u_canvasSize, canvasW, canvasH);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);

    return {
      fps: this.smoothFps,
      totalSplats: this.splatBuffer?.count ?? 0,
      visibleSplats,
      sortMs,
      renderWidth: renderW,
      renderHeight: renderH,
    };
  }

  /** Free all allocated WebGL2 GPU resources. */
  dispose(): void {
    const gl = this.gl;
    for (const p of [this.splatProg, this.postProg, this.cleanProg, this.presentProg]) {
      gl.deleteProgram(p);
    }
    for (const b of [this.quadVbo, this.orderVbo]) gl.deleteBuffer(b);
    for (const v of [this.splatVao, this.emptyVao]) gl.deleteVertexArray(v);
    for (const fb of [this.rawFb, this.postFb, this.cleanFb]) {
      if (fb) gl.deleteFramebuffer(fb);
    }
    for (const t of [
      this.splatTex,
      this.rawColorTex,
      this.rawDepthMatTex,
      this.postColorTex,
      this.postDepthTex,
      this.cleanColorTex,
    ]) {
      if (t) gl.deleteTexture(t);
    }
    if (this.ownsContext) {
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
  }
}
