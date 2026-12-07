import { SplatBuffer } from "../core/buffer.js";
import { quatScaleCovariance, unpackRGB } from "../core/math.js";
import { SPLAT_STRIDE, type Cov3 } from "../core/types.js";

const SH_C0 = 0.28209479177387814;

type PlyPropType =
  | "float" | "float32"
  | "double" | "float64"
  | "uchar" | "uint8"
  | "char" | "int8"
  | "ushort" | "uint16"
  | "short" | "int16"
  | "uint" | "uint32"
  | "int" | "int32";

interface PlyProperty {
  name: string;
  type: PlyPropType;
  byteSize: number;
  offset: number;
}

function propByteSize(type: string): number {
  switch (type) {
    case "uchar": case "uint8": case "char": case "int8": return 1;
    case "ushort": case "uint16": case "short": case "int16": return 2;
    case "float": case "float32": case "uint": case "uint32": case "int": case "int32": return 4;
    case "double": case "float64": return 8;
    default: throw new Error(`Unsupported PLY property type: ${type}`);
  }
}

function readProp(view: DataView, base: number, prop: PlyProperty): number {
  const off = base + prop.offset;
  switch (prop.type) {
    case "float": case "float32": return view.getFloat32(off, true);
    case "double": case "float64": return view.getFloat64(off, true);
    case "uchar": case "uint8": return view.getUint8(off);
    case "char": case "int8": return view.getInt8(off);
    case "ushort": case "uint16": return view.getUint16(off, true);
    case "short": case "int16": return view.getInt16(off, true);
    case "uint": case "uint32": return view.getUint32(off, true);
    case "int": case "int32": return view.getInt32(off, true);
  }
}

function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-Math.max(-20, Math.min(20, x))));
}

export interface PlyParseOptions {
  /** Global uniform scale applied to positions and radii. Default 1. */
  scale?: number;
  /**
   * Convert Y-down captures (COLMAP / most 3DGS training output) to Y-up by rotating the scene
   * 180° about X (`y → -y`, `z → -z`, covariances rotated to match). A rotation, not a mirror,
   * so handedness is preserved. Default false.
   */
  flipY?: boolean;
  /** Minimum opacity threshold; splats below this are skipped. Default 0.02. */
  minOpacity?: number;
  /** Optional target SplatBuffer to append into. */
  target?: SplatBuffer;
  /** Material ID assigned to imported splats. Default 1. */
  materialId?: number;
}

/**
 * Parse a standard 3D Gaussian Splatting `.ply` file (binary_little_endian or ASCII)
 * into a {@link SplatBuffer}. Supports standard `f_dc_0..2` SH colors, `red/green/blue`
 * colors, log-scales `scale_0..2`, quaternions `rot_0..3`, and logit `opacity`.
 */
export function parsePly(input: ArrayBuffer | Uint8Array, opts: PlyParseOptions = {}): SplatBuffer {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const scale = opts.scale ?? 1;
  const flipY = Boolean(opts.flipY);
  const minOpacity = opts.minOpacity ?? 0.02;
  const materialId = opts.materialId ?? 1;

  // Locate "end_header\n" (or "\r\n")
  let headerEnd = -1;
  const decoder = new TextDecoder("ascii");
  const maxHeader = Math.min(bytes.length, 65536);
  const headerSlice = decoder.decode(bytes.subarray(0, maxHeader));
  const markerIdx = headerSlice.indexOf("end_header");
  if (markerIdx < 0) throw new Error("Invalid PLY: missing end_header");
  const nlIdx = headerSlice.indexOf("\n", markerIdx);
  if (nlIdx < 0) throw new Error("Invalid PLY: unterminated end_header line");
  headerEnd = nlIdx + 1;

  const lines = headerSlice.slice(0, markerIdx).split(/\r?\n/);
  if (lines[0]?.trim() !== "ply") throw new Error("Invalid PLY: missing magic 'ply'");

  let format: "binary_little_endian" | "ascii" = "binary_little_endian";
  let vertexCount = 0;
  let inVertex = false;
  const props: PlyProperty[] = [];
  let rowBytes = 0;

  for (const rawLine of lines.slice(1)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("comment")) continue;
    const parts = line.split(/\s+/);
    if (parts[0] === "format") {
      if (parts[1] === "binary_little_endian") format = "binary_little_endian";
      else if (parts[1] === "ascii") format = "ascii";
      else throw new Error(`Unsupported PLY format: ${parts[1]}`);
    } else if (parts[0] === "element") {
      inVertex = parts[1] === "vertex";
      if (inVertex) vertexCount = parseInt(parts[2] ?? "0", 10);
    } else if (parts[0] === "property" && inVertex) {
      if (parts[1] === "list") throw new Error("PLY vertex list properties are not supported");
      const type = parts[1] as PlyPropType;
      const name = parts[2]!;
      const byteSize = propByteSize(type);
      props.push({ name, type, byteSize, offset: rowBytes });
      rowBytes += byteSize;
    }
  }

  const propMap = new Map<string, { idx: number; prop: PlyProperty }>();
  props.forEach((prop, idx) => propMap.set(prop.name, { idx, prop }));

  const out = opts.target ?? new SplatBuffer(Math.max(16, vertexCount));
  const hasSH = propMap.has("f_dc_0") && propMap.has("f_dc_1") && propMap.has("f_dc_2");
  const hasRGB = propMap.has("red") && propMap.has("green") && propMap.has("blue");
  const hasScale = propMap.has("scale_0") && propMap.has("scale_1") && propMap.has("scale_2");
  const hasRot =
    propMap.has("rot_0") && propMap.has("rot_1") && propMap.has("rot_2") && propMap.has("rot_3");
  const hasOpacity = propMap.has("opacity");

  const getValBinary = (view: DataView, base: number, name: string, fallback: number): number => {
    const entry = propMap.get(name);
    return entry ? readProp(view, base, entry.prop) : fallback;
  };

  const emitVertex = (read: (name: string, fallback: number) => number) => {
    const rawOp = hasOpacity ? read("opacity", 10) : 10;
    const opacity = hasOpacity ? sigmoid(rawOp) : 1.0;
    if (opacity < minOpacity) return;

    const flip = flipY ? -1 : 1;
    const x = read("x", 0) * scale;
    const y = read("y", 0) * scale * flip;
    const z = read("z", 0) * scale * flip;

    let r = 200, g = 200, b = 200;
    if (hasSH) {
      r = Math.max(0, Math.min(255, (0.5 + SH_C0 * read("f_dc_0", 0)) * 255));
      g = Math.max(0, Math.min(255, (0.5 + SH_C0 * read("f_dc_1", 0)) * 255));
      b = Math.max(0, Math.min(255, (0.5 + SH_C0 * read("f_dc_2", 0)) * 255));
    } else if (hasRGB) {
      const rgbProp = propMap.get("red")!.prop;
      const isFloat = rgbProp.type === "float" || rgbProp.type === "float32" || rgbProp.type === "double";
      const mult = isFloat ? 255 : 1;
      r = read("red", 0.8) * mult;
      g = read("green", 0.8) * mult;
      b = read("blue", 0.8) * mult;
    }

    const sx = hasScale ? Math.exp(read("scale_0", -3)) * scale : 0.05 * scale;
    const sy = hasScale ? Math.exp(read("scale_1", -3)) * scale : 0.05 * scale;
    const sz = hasScale ? Math.exp(read("scale_2", -3)) * scale : 0.05 * scale;

    // Standard 3DGS PLY stores quaternion as (rot_0=w, rot_1=x, rot_2=y, rot_3=z)
    const c = hasRot
      ? quatScaleCovariance(read("rot_1", 0), read("rot_2", 0), read("rot_3", 0), read("rot_0", 1), sx, sy, sz)
      : quatScaleCovariance(0, 0, 0, 1, sx, sy, sz);
    // R Σ Rᵀ with R = diag(1, -1, -1): only the x-y and x-z terms change sign
    const cov: Cov3 = flipY ? [c[0], -c[1], -c[2], c[3], c[4], c[5]] : c;
    out.addRaw([x, y, z], cov, [r, g, b], { opacity, materialId });
  };

  if (format === "binary_little_endian") {
    const view = new DataView(bytes.buffer, bytes.byteOffset + headerEnd, bytes.byteLength - headerEnd);
    const maxRows = Math.min(vertexCount, Math.floor(view.byteLength / Math.max(1, rowBytes)));
    for (let i = 0; i < maxRows; i++) {
      const base = i * rowBytes;
      emitVertex((name, fb) => getValBinary(view, base, name, fb));
    }
  } else {
    const bodyText = new TextDecoder("ascii").decode(bytes.subarray(headerEnd));
    const bodyLines = bodyText.split(/\r?\n/);
    let parsed = 0;
    for (let li = 0; li < bodyLines.length && parsed < vertexCount; li++) {
      const line = bodyLines[li]!.trim();
      if (!line) continue;
      const cols = line.split(/\s+/);
      emitVertex((name, fb) => {
        const entry = propMap.get(name);
        if (!entry || entry.idx >= cols.length) return fb;
        const v = Number(cols[entry.idx]);
        return Number.isFinite(v) ? v : fb;
      });
      parsed++;
    }
  }

  return out;
}

/**
 * Encode a {@link SplatBuffer} into a standard `binary_little_endian` 3DGS `.ply` file
 * (isotropic/diagonal scale approximation from covariance diagonal + SH DC color + logit opacity).
 */
export function encodePly(buffer: SplatBuffer): Uint8Array {
  const n = buffer.count;
  const headerStr = [
    "ply",
    "format binary_little_endian 1.0",
    `element vertex ${n}`,
    "property float x",
    "property float y",
    "property float z",
    "property float f_dc_0",
    "property float f_dc_1",
    "property float f_dc_2",
    "property float opacity",
    "property float scale_0",
    "property float scale_1",
    "property float scale_2",
    "property float rot_0",
    "property float rot_1",
    "property float rot_2",
    "property float rot_3",
    "end_header\n",
  ].join("\n");

  const headerBytes = new TextEncoder().encode(headerStr);
  const floatsPerVertex = 14;
  const rowBytes = floatsPerVertex * 4;
  const out = new Uint8Array(headerBytes.length + n * rowBytes);
  out.set(headerBytes, 0);

  const view = new DataView(out.buffer, headerBytes.length);
  const d = buffer.data;

  for (let i = 0; i < n; i++) {
    const o = i * SPLAT_STRIDE;
    const base = i * rowBytes;
    const x = d[o]!, y = d[o + 1]!, z = d[o + 2]!;
    const op = Math.max(1e-4, Math.min(1 - 1e-4, d[o + 3]!));
    const logitOp = Math.log(op / (1 - op));

    const [r, g, b] = unpackRGB(d[o + 7]!);
    const fdc0 = (r / 255 - 0.5) / SH_C0;
    const fdc1 = (g / 255 - 0.5) / SH_C0;
    const fdc2 = (b / 255 - 0.5) / SH_C0;

    const sx = Math.sqrt(Math.max(1e-10, d[o + 4]!));
    const sy = Math.sqrt(Math.max(1e-10, d[o + 8]!));
    const sz = Math.sqrt(Math.max(1e-10, d[o + 10]!));

    view.setFloat32(base + 0, x, true);
    view.setFloat32(base + 4, y, true);
    view.setFloat32(base + 8, z, true);
    view.setFloat32(base + 12, fdc0, true);
    view.setFloat32(base + 16, fdc1, true);
    view.setFloat32(base + 20, fdc2, true);
    view.setFloat32(base + 24, logitOp, true);
    view.setFloat32(base + 28, Math.log(sx), true);
    view.setFloat32(base + 32, Math.log(sy), true);
    view.setFloat32(base + 36, Math.log(sz), true);
    view.setFloat32(base + 40, 1, true); // rot_0 = w
    view.setFloat32(base + 44, 0, true);
    view.setFloat32(base + 48, 0, true);
    view.setFloat32(base + 52, 0, true);
  }

  return out;
}
