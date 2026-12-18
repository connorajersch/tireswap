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

export const placeFromLocation = (location: SearchLocation): Place => ({
  label:
    [shortCityName(location.city ?? ""), location.province].filter(Boolean).join(", ") ||
    location.postal_code ||
    `${location.lat.toFixed(4)}, ${location.lon.toFixed(4)}`,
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
  return {
    // Links from before the redesign can carry the long postal area name.
    label: shortCityName(params.get("location") ?? "") || "your location",
    lat,
    lon,
    postalCode: params.get("postalCode"),
    dataId: params.get("data_id"),
  };
};

/** "Windsor, ON" -> "Windsor" */
export const cityOf = (place: Place): string => place.label.replace(/, [A-Z]{2}$/, "");

/** "Windsor, ON" -> "ON" */
export const provinceOf = (place: Place): string | null =>
  /, ([A-Z]{2})$/.exec(place.label)?.[1] ?? null;
