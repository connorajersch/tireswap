import type { OptimalDatesResponse } from "../api/types";
import type { CityLink } from "./cityPages";
import type { Place } from "./place";

/** What a prerendered city page carries, so the app can start without fetching it. */
export type EmbeddedCity = {
  place: Place;
  nearby: CityLink[];
  data: OptimalDatesResponse;
};

export const EMBEDDED_CITY_ID = "city-data";

let embedded: EmbeddedCity | null | undefined;

/** The city built into this HTML file, if it is the one at `path`. */
export const embeddedCity = (path: string): EmbeddedCity | null => {
  // Parsed once, so callers get the same objects every time.
  if (embedded === undefined) {
    const text = document.getElementById(EMBEDDED_CITY_ID)?.textContent;
    embedded = text ? (JSON.parse(text) as EmbeddedCity) : null;
  }
  return embedded?.place.path === path ? embedded : null;
};
