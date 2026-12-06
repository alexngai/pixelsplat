import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const distDir = path.join(root, "dist");

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(distDir, { recursive: true });

const entryPoints = {
  index: path.join(root, "src/index.ts"),
  "core/index": path.join(root, "src/core/index.ts"),
  "look/index": path.join(root, "src/look/index.ts"),
  "renderer/index": path.join(root, "src/renderer/index.ts"),
  "ingest/index": path.join(root, "src/ingest/index.ts"),
};

await esbuild.build({
  entryPoints,
  outdir: distDir,
  bundle: true,
  splitting: true,
  format: "esm",
  target: ["es2022"],
  minify: false,
  sourcemap: true,
});

// Emit TypeScript declarations (.d.ts) matching all subpath exports
const tscBin = path.join(root, "node_modules/.bin/tsc");
execFileSync(tscBin, ["--emitDeclarationOnly"], { cwd: root, stdio: "inherit" });

// Report bundle sizes
let totalBytes = 0;
const walk = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name.endsWith(".js")) {
      const sz = fs.statSync(full).size;
      totalBytes += sz;
      console.log(`  ${path.relative(root, full).padEnd(32)} ${(sz / 1024).toFixed(1)} KB`);
    }
  }
};
console.log("Built pixelsplat ESM package:");
walk(distDir);
console.log(`Total JS: ${(totalBytes / 1024).toFixed(1)} KB`);
