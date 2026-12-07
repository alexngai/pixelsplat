import { SplatBuffer } from "../core/buffer.js";
import { cross3, dot3, mulberry32, normalize3 } from "../core/math.js";
import type { Vec3 } from "../core/types.js";

export interface TriangleMeshInput {
  /** Flat XYZ vertex positions (`length = vertexCount * 3`). */
  positions: Float32Array;
  /** Optional triangle index buffer. If omitted, positions are read as non-indexed triangles. */
  indices?: Uint16Array | Uint32Array;
  /** Optional per-vertex normals (`length = vertexCount * 3`). Computed per-face if omitted. */
  normals?: Float32Array;
  /** Optional per-vertex RGB colors (float [0..1] or Uint8 [0..255], `length = vertexCount * 3`). */
  colors?: Float32Array | Uint8Array;
}

export interface MeshSplatOptions {
  /** Target spacing between surface splats in world units. Default 0.12. */
  spacing?: number;
  /** Default RGB color [0..255] when vertex colors are omitted. Default [190, 195, 210]. */
  defaultColor?: Vec3;
  /** Directional sun vector (normalized internally). Default [-0.5, 0.8, 0.4]. */
  sunDir?: Vec3;
  /** Ambient fill light [0..1]. Default 0.32. */
  ambient?: number;
  /** Deterministic sampling seed. Default 1. */
  seed?: number;
  /** Material ID assigned to sampled splats. Default 1. */
  materialId?: number;
  /** Optional target SplatBuffer to append into. */
  target?: SplatBuffer;
}

/**
 * Area-weighted surface sampler that converts any triangle mesh (glTF, Three.js,
 * pixelworld MeshData, OBJ) into normal-aligned disc Gaussian splats with baked
 * directional lighting.
 */
export function splatsFromMesh(mesh: TriangleMeshInput, opts: MeshSplatOptions = {}): SplatBuffer {
  const spacing = Math.max(1e-3, opts.spacing ?? 0.12);
  const defCol = opts.defaultColor ?? [190, 195, 210];
  const sun = normalize3(opts.sunDir ?? [-0.5, 0.8, 0.4]);
  const ambient = opts.ambient ?? 0.32;
  const rand = mulberry32(opts.seed ?? 1);
  const materialId = opts.materialId ?? 1;

  const pos = mesh.positions;
  const idx = mesh.indices;
  const nrm = mesh.normals;
  const col = mesh.colors;
  const colIsFloat = col instanceof Float32Array;
  const triCount = idx ? Math.floor(idx.length / 3) : Math.floor(pos.length / 9);

  const out = opts.target ?? new SplatBuffer(Math.max(64, triCount * 4));
  const areaPerSplat = spacing * spacing * 0.78;
  const discRadius = spacing * 0.78;
  const discThickness = spacing * 0.18;

  for (let t = 0; t < triCount; t++) {
    const i0 = idx ? idx[t * 3]! : t * 3;
    const i1 = idx ? idx[t * 3 + 1]! : t * 3 + 1;
    const i2 = idx ? idx[t * 3 + 2]! : t * 3 + 2;

    const ax = pos[i0 * 3]!, ay = pos[i0 * 3 + 1]!, az = pos[i0 * 3 + 2]!;
    const bx = pos[i1 * 3]!, by = pos[i1 * 3 + 1]!, bz = pos[i1 * 3 + 2]!;
    const cx = pos[i2 * 3]!, cy = pos[i2 * 3 + 1]!, cz = pos[i2 * 3 + 2]!;

    const e1: Vec3 = [bx - ax, by - ay, bz - az];
    const e2: Vec3 = [cx - ax, cy - ay, cz - az];
    const cr = cross3(e1, e2);
    const area = 0.5 * Math.hypot(cr[0], cr[1], cr[2]);
    if (area < 1e-10) continue;

    const faceNormal = normalize3(cr);
    const exactSamples = area / areaPerSplat;
    const count = Math.floor(exactSamples) + (rand() < exactSamples - Math.floor(exactSamples) ? 1 : 0);
    if (count === 0) continue;

    for (let s = 0; s < count; s++) {
      // Uniform barycentric sampling on triangle
      const r1 = Math.sqrt(rand());
      const r2 = rand();
      const w0 = 1 - r1;
      const w1 = r1 * (1 - r2);
      const w2 = r1 * r2;

      const px = ax * w0 + bx * w1 + cx * w2;
      const py = ay * w0 + by * w1 + cy * w2;
      const pz = az * w0 + bz * w1 + cz * w2;

      let nx = faceNormal[0], ny = faceNormal[1], nz = faceNormal[2];
      if (nrm) {
        const interp = normalize3([
          nrm[i0 * 3]! * w0 + nrm[i1 * 3]! * w1 + nrm[i2 * 3]! * w2,
          nrm[i0 * 3 + 1]! * w0 + nrm[i1 * 3 + 1]! * w1 + nrm[i2 * 3 + 1]! * w2,
          nrm[i0 * 3 + 2]! * w0 + nrm[i1 * 3 + 2]! * w1 + nrm[i2 * 3 + 2]! * w2,
        ]);
        nx = interp[0]; ny = interp[1]; nz = interp[2];
      }

      let cr0 = defCol[0], cg0 = defCol[1], cb0 = defCol[2];
      if (col) {
        const mult = colIsFloat ? 255 : 1;
        cr0 = (col[i0 * 3]! * w0 + col[i1 * 3]! * w1 + col[i2 * 3]! * w2) * mult;
        cg0 = (col[i0 * 3 + 1]! * w0 + col[i1 * 3 + 1]! * w1 + col[i2 * 3 + 1]! * w2) * mult;
        cb0 = (col[i0 * 3 + 2]! * w0 + col[i1 * 3 + 2]! * w1 + col[i2 * 3 + 2]! * w2) * mult;
      }

      const ndl = Math.max(0, dot3([nx, ny, nz], sun));
      const skyFill = 0.14 * Math.max(0, ny * 0.5 + 0.5);
      const lit = Math.min(1.15, ambient + (1 - ambient) * ndl + skyFill);

      out.addDisc(
        [px, py, pz],
        [nx, ny, nz],
        discRadius,
        discThickness,
        [cr0 * lit, cg0 * lit, cb0 * lit],
        { opacity: 1.0, materialId },
      );
    }
  }

  return out;
}
