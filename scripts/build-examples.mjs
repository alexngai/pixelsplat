import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

async function buildExample(name, placeholder) {
  const dir = path.join(root, "examples", name);
  const distDir = path.join(dir, "dist");
  fs.mkdirSync(distDir, { recursive: true });

  const res = await esbuild.build({
    entryPoints: [path.join(dir, "main.ts")],
    bundle: true,
    format: "iife",
    target: ["es2022"],
    minify: true,
    write: false,
  });

  const js = res.outputFiles[0].text;
  const tpl = fs.readFileSync(path.join(dir, "template.html"), "utf8");
  const html = tpl.replace(placeholder, () => js.replace(/<\/script>/gi, "<\\/script>"));
  const out = path.join(distDir, "index.html");
  fs.writeFileSync(out, html, "utf8");
  console.log(`Built ${path.relative(root, out)} (${(html.length / 1024).toFixed(1)} KB)`);
}

await buildExample("standalone", "__BUNDLE_JS__");
await buildExample("hybrid", "/*__INLINE_JS__*/");

