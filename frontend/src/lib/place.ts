import type { SearchLocation } from "../api/client";
import { shortCityName } from "./cityPages";

/** A location the visitor picked. It lives in the URL: a city page or a /results query. */
export type Place = {
  /** "Windsor, ON" */
  label: string;
  lat: number;
  lon: number;
  postalCode: string | null;
  dataId: string | null;
  /** The city's own page, "/on/windsor/", when it has one. */
  path: string | null;
};

const NEUTRAL_LABEL = "your location";

const MAX_POSTAL_INPUT_LENGTH = 12;

// Same Canadian postal-code letter rules the backend/static search enforces:
// no D, F, I, O, Q or U; first character cannot be a digit.
const POSTAL_CODE_PATTERN =
  /^[ABCEGHJKLMNPRSTVXY][0-9][ABCEGHJKLMNPRSTVWXYZ][0-9][ABCEGHJKLMNPRSTVWXYZ][0-9]$/;

/** Accept a full Canadian postal code (A1A 1A1), ignoring case and spaces; null otherwise. */
export const sanitizePostalCode = (raw: string | null): string | null => {
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_POSTAL_INPUT_LENGTH) {
    return null;
  }
  const compact = trimmed.replace(/\s+/g, "").toUpperCase();
  if (!POSTAL_CODE_PATTERN.test(compact)) {
    return null;
  }
  return `${compact.slice(0, 3)} ${compact.slice(3)}`;
};

const coordinateLabel = (lat: number, lon: number): string =>
  `${lat.toFixed(4)}, ${lon.toFixed(4)}`;

export const placeFromLocation = (location: SearchLocation): Place => ({
  label:
    [shortCityName(location.city ?? ""), location.province].filter(Boolean).join(", ") ||
    location.postal_code ||
    coordinateLabel(location.lat, location.lon),
  lat: location.lat,
  lon: location.lon,
  postalCode: location.postal_code,
  dataId: location.data_id ?? null,
  path: location.path ?? null,
});

/** Keep a validated URL postal code when the nearest dataset entry has none. */
export const placeWithNearest = (base: Place, nearest: SearchLocation): Place => {
  const resolved = placeFromLocation(nearest);
  return {
    ...resolved,
    postalCode: base.postalCode ?? resolved.postalCode,
  };
};

export const resultsPath = (place: Place): string => {
  // Older /results links can carry a postal code, which a city page has no room for.
  if (place.path && !place.postalCode) {
    return place.path;
  }
  const params = new URLSearchParams({
    location: place.label,
    latitude: place.lat.toString(),
    longitude: place.lon.toString(),
  });
  if (place.postalCode) {
    params.set("postalCode", place.postalCode);
  }
  if (place.dataId) {
    params.set("data_id", place.dataId);
  }
  return `/results?${params.toString()}`;
};

/** Read a place back out of a /results query string; null when it has no coordinates. */
export const placeFromParams = (params: URLSearchParams): Place | null => {
  const latitude = params.get("latitude");
  const longitude = params.get("longitude");
  const lat = Number(latitude);
  const lon = Number(longitude);
  if (
    !latitude ||
    !longitude ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    lat < -90 ||
    lat > 90 ||
    lon < -180 ||
    lon > 180
  ) {
    return null;
  }
  const rawDataId = params.get("data_id");
  const dataId = rawDataId && /^[a-z0-9-]{1,64}$/.test(rawDataId) ? rawDataId : null;
  return {
    // Never render URL text as the place name. A data id is resolved from locations.json;
    // a link without one resolves to the nearest city in Results, with this neutral fallback.
    label: dataId ? coordinateLabel(lat, lon) : NEUTRAL_LABEL,
    lat,
    lon,
    postalCode: sanitizePostalCode(params.get("postalCode")),
    dataId,
    path: null,
  };
};

/** "Windsor, ON" -> "Windsor" */
export const cityOf = (place: Place): string => place.label.replace(/, [A-Z]{2}$/, "");

/** "Windsor, ON" -> "ON" */
export const provinceOf = (place: Place): string | null =>
  /, ([A-Z]{2})$/.exec(place.label)?.[1] ?? null;
