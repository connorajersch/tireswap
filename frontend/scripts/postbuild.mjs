// Finishes the static site after `vite build`:
// 1. Copies the empty index.html to 404.html and app.html. The host serves 404.html for
//    unknown paths, where the app sends the visitor home, and app.html for the app
//    routes listed in public/_redirects.
// 2. Writes the homepage, business, city and province pages plus sitemap.xml from public/data
//    (see src/prerender.tsx), and adds link preview tags to app.html. Skipped when the
//    data bundle has not been generated.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "vite";

const frontendDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const distDir = join(frontendDir, "dist");
const bundleDir = join(frontendDir, "dist-prerender");
const dataDir = join(distDir, "data");
const indexFile = join(distDir, "index.html");

if (!existsSync(indexFile)) {
  console.error(`postbuild: ${indexFile} not found, run vite build first`);
  process.exit(1);
}
copyFileSync(indexFile, join(distDir, "404.html"));
copyFileSync(indexFile, join(distDir, "app.html"));

if (!existsSync(join(dataDir, "locations.json"))) {
  console.warn("postbuild: no data/locations.json, skipping the prerendered pages");
  process.exit(0);
}

const readJson = (file) => JSON.parse(readFileSync(join(dataDir, file), "utf8"));

try {
  await build({
    root: frontendDir,
    logLevel: "warn",
    build: {
      ssr: "src/prerender.tsx",
      outDir: bundleDir,
      emptyOutDir: true,
      copyPublicDir: false,
      rolldownOptions: { output: { entryFileNames: "prerender.mjs" } },
    },
  });
  const { buildPages, renderAppPage, renderPage, renderSitemap } = await import(
    pathToFileURL(join(bundleDir, "prerender.mjs")).href
  );

  const template = readFileSync(indexFile, "utf8");
  writeFileSync(join(distDir, "app.html"), renderAppPage(template));
  const pages = buildPages(readJson("locations.json").locations, (id) =>
    readJson(`r/${id}.json`),
  );
  for (const page of pages) {
    const dir = join(distDir, page.path);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "index.html"), renderPage(template, page));
  }
  writeFileSync(join(distDir, "sitemap.xml"), renderSitemap(pages));
  console.log(`postbuild: wrote ${pages.length} pages`);
} finally {
  rmSync(bundleDir, { recursive: true, force: true });
}
