// Regenerate backend/data/map_tiles.csv: the hexagon tiles behind the Explore Canada map.
//
// Each row is one tile: its centre in the 1000-unit map space the frontend draws in,
// plus the latitude/longitude the Rust precompute step analyzes for that tile.
// The outline comes from Natural Earth (public domain) through the world-atlas package.
//
// The tiles only change if the projection or tile size changes, so the CSV is committed
// and this script is not part of the normal build. To run it:
//
//   mkdir -p /tmp/tiles && npm install --prefix /tmp/tiles world-atlas@2 topojson-client@3 d3-geo@3
//   NODE_MODULES=/tmp/tiles/node_modules node scripts/build_map_tiles.mjs
//
// It also prints the projection constants used by frontend/src/lib/projection.ts.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const modules = resolve(process.env.NODE_MODULES ?? "node_modules");
const require = createRequire(pathToFileURL(resolve(modules, "index.js")));
const { geoConicConformal, geoContains } = await import(
  pathToFileURL(require.resolve("d3-geo")).href
);
const { feature } = require("topojson-client");

const WIDTH = 1000;
const HEIGHT = 860;
const SIZE = 9.6; // hexagon radius in map units

const world = JSON.parse(
  readFileSync(resolve(modules, "world-atlas/countries-50m.json"), "utf8"),
);
const canada = feature(world, world.objects.countries).features.find(
  (f) => f.properties.name === "Canada",
);
const projection = geoConicConformal()
  .rotate([96, 0])
  .parallels([49, 77])
  .fitSize([WIDTH, HEIGHT], canada);

// Keep a tile on the coast when a populated place would otherwise fall off the map.
const places = readFileSync(resolve(root, "backend/data/locations.csv"), "utf8")
  .trim()
  .split("\n")
  .slice(1)
  .map((line) => line.split(","))
  .filter((c) => c[3] === "" && Number(c[6]) >= 15000)
  .map((c) => projection([Number(c[5]), Number(c[4])]));

const dx = SIZE * Math.sqrt(3);
const dy = SIZE * 1.5;
const rows = ["x,y,lat,lon"];
for (let r = 0; r * dy < HEIGHT + SIZE; r++) {
  for (let q = 0; q * dx < WIDTH + dx; q++) {
    const x = q * dx + (r % 2 ? dx / 2 : 0);
    const y = r * dy;
    const inside = [
      [0, 0],
      [0.5, 0],
      [-0.5, 0],
      [0, 0.55],
      [0, -0.55],
    ].filter(([ox, oy]) =>
      geoContains(canada, projection.invert([x + ox * dx, y + oy * SIZE])),
    ).length;
    const hasPlace = places.some((p) => Math.hypot(p[0] - x, p[1] - y) < SIZE * 0.9);
    if (inside < 2 && !hasPlace) continue;
    const [lon, lat] = projection.invert([x, y]);
    rows.push(`${Math.round(x)},${Math.round(y)},${lat.toFixed(4)},${lon.toFixed(4)}`);
  }
}
writeFileSync(resolve(root, "backend/data/map_tiles.csv"), `${rows.join("\n")}\n`);

const rad = Math.PI / 180;
const tany = (y) => Math.tan((Math.PI / 2 + y) / 2);
const [y0, y1] = [49 * rad, 77 * rad];
const n = Math.log(Math.cos(y0) / Math.cos(y1)) / Math.log(tany(y1) / tany(y0));
const f = (Math.cos(y0) * tany(y0) ** n) / n;
const raw = (lon, lat) => {
  const rr = f / tany(lat * rad) ** n;
  return [rr * Math.sin(n * (lon + 96) * rad), f - rr * Math.cos(n * (lon + 96) * rad)];
};
const [a, b] = [[-83, 42], [-120, 60]].map(([lon, lat]) => ({
  raw: raw(lon, lat),
  px: projection([lon, lat]),
}));
const scale = (b.px[0] - a.px[0]) / (b.raw[0] - a.raw[0]);
console.log(`${rows.length - 1} tiles`);
console.log({ n, f, scale, tx: a.px[0] - scale * a.raw[0], ty: a.px[1] + scale * a.raw[1] });
