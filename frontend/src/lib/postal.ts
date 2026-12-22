/** Location ids for each postal code: "N0R", or in rural areas also "N0R0A3". */
export type PostalTowns = Record<string, string[]>;

// Canadian postal codes never use D, F, I, O, Q or U, nor start with W or Z. The Rust
// search (backend/src/search.rs) has the same rules.
const POSTAL_CODE =
  /^[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z](?:\d(?:[ABCEGHJ-NPRSTV-Z]\d?)?)?$/;

/** "n0r 1" -> "N0R1": a postal code of at least three characters; null otherwise. */
export const normalizePostal = (raw: string): string | null => {
  const compact = raw.replace(/[\s-]/g, "").toUpperCase();
  return POSTAL_CODE.test(compact) ? compact : null;
};

/** Rural areas (second character 0) cover many towns, so the rest of the code helps. */
export const canNarrowPostal = (raw: string): boolean => {
  const code = normalizePostal(raw);
  return code !== null && code[1] === "0" && code.length < 6;
};

/**
 * Location ids for a normalized postal code, best match first. A full rural code has its
 * own entry. Otherwise every town in the postal area is an option, limited to those the
 * characters typed so far can still lead to.
 */
export const postalTownIds = (towns: PostalTowns, code: string): string[] => {
  const exact = towns[code];
  if (exact) {
    return exact;
  }
  const area = towns[code.slice(0, 3)] ?? [];
  const reachable = new Set(
    Object.entries(towns).flatMap(([key, ids]) => (key.startsWith(code) ? ids : [])),
  );
  const narrowed = area.filter((id) => reachable.has(id));
  return narrowed.length > 0 ? narrowed : area;
};
