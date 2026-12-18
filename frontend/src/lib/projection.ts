/**
 * The map projection behind backend/data/map_tiles.csv: Lambert conformal conic,
 * standard parallels 49 and 77 north, central meridian 96 west. The constants are
 * printed by scripts/build_map_tiles.mjs and must match the committed tiles.
 */
const CONE = 0.9007450595160099;
const RADIUS = 1.7668328336294319;
const SCALE = 1194.0594730033984;
const OFFSET_X = 426.2670089748649;
const OFFSET_Y = 1962.317959031717;
const CENTRAL_MERIDIAN = -96;

const RAD = Math.PI / 180;

/** Latitude/longitude to a point in the 1000 x 860 map space. */
export const project = (lat: number, lon: number): { x: number; y: number } => {
  const r = RADIUS / Math.tan((Math.PI / 2 + lat * RAD) / 2) ** CONE;
  const angle = CONE * (lon - CENTRAL_MERIDIAN) * RAD;
  return {
    x: OFFSET_X + SCALE * r * Math.sin(angle),
    y: OFFSET_Y - SCALE * (RADIUS - r * Math.cos(angle)),
  };
};
