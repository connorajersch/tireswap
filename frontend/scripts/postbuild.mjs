// GitHub Pages serves 404.html for unknown paths; shipping a copy of index.html
// lets react-router handle deep links such as /results on a hard refresh.
import { copyFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const frontendDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const distDir = resolve(frontendDir, "dist");
const indexFile = resolve(distDir, "index.html");
const fallbackFile = resolve(distDir, "404.html");

if (!existsSync(indexFile)) {
  console.error(`postbuild: ${indexFile} not found, run vite build first`);
  process.exit(1);
}
copyFileSync(indexFile, fallbackFile);
