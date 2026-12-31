// Builds the page into dist/. With --watch it goes on and builds again after each change.
import { context } from "esbuild";
import { cp, mkdir, rm } from "node:fs/promises";

await rm("dist", { recursive: true, force: true });
await mkdir("dist");
await Promise.all([
  cp("src/page/index.html", "dist/index.html"),
  cp("markdown/markdown.wasm", "dist/markdown.wasm"),
]);
const build = await context({
  entryPoints: ["src/page/main.ts", "src/page/editor.ts", "src/page/style.css"],
  outdir: "dist",
  bundle: true,
  splitting: true,
  format: "esm",
  target: ["es2023", "safari17"],
  minify: true,
  logLevel: "warning",
});
await build.rebuild();
if (process.argv.includes("--watch")) await build.watch();
else await build.dispose();
