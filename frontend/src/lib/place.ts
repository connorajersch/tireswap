import type { SearchLocation } from "../api/client";

/** A location the visitor picked. It lives in the /results query string. */
export type Place = {
  /** "Windsor, ON" */
  label: string;
  lat: number;
  lon: number;
  postalCode: string | null;
  dataId: string | null;
};

/** Postal areas come with their neighbourhoods: "Vancouver (Gastown / Yaletown)". */
export const shortCityName = (name: string): string =>
  name.replace(/\s*\(.*\)/, "").trim();

const MAX_LABEL_LENGTH = 80;

/** Letters, numbers and the punctuation that appears in place names; everything else becomes a space. */
const UNSAFE_LABEL_CHARS = /[^\p{L}\p{M}\p{N} ,.'()/&\u2013\u2019\u0021-]/gu;

/** Clean a place label taken from the URL: drop control characters, odd symbols and excess length. */
export const sanitizePlaceLabel = (raw: string): string =>
  Array.from(raw.replace(UNSAFE_LABEL_CHARS, " ").replace(/\s+/g, " ").trim())
    .slice(0, MAX_LABEL_LENGTH)
    .join("")
    .trim();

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
});

export const resultsPath = (place: Place): string => {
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
  if (!latitude || !longitude || Number.isNaN(lat) || Number.isNaN(lon)) {
    return null;
  }
  const rawDataId = params.get("data_id");
  const dataId = rawDataId && /^[a-z0-9-]{1,64}$/.test(rawDataId) ? rawDataId : null;
  return {
    // With a data id the label comes from locations.json; never render URL text as the place name.
    // Links from before the redesign can carry the long postal area name.
    label: dataId
      ? coordinateLabel(lat, lon)
      : sanitizePlaceLabel(shortCityName(params.get("location") ?? "")) ||
        "your location",
    lat,
    lon,
    postalCode: params.get("postalCode"),
    dataId,
  };
};

/** "Windsor, ON" -> "Windsor" */
export const cityOf = (place: Place): string => place.label.replace(/, [A-Z]{2}$/, "");

/** "Windsor, ON" -> "ON" */
export const provinceOf = (place: Place): string | null =>
  /, ([A-Z]{2})$/.exec(place.label)?.[1] ?? null;
