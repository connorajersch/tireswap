import { useEffect, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { dataMode } from "../api/client";
import {
  loadIndex,
  locationById,
  nearestLocationTo,
  primeResult,
  toSearchLocation,
} from "../api/staticClient";
import { type CityLink, entryForPath, nearbyCities } from "./cityPages";
import { embeddedCity } from "./embeddedCity";
import {
  type Place,
  placeFromLocation,
  placeFromParams,
  placeWithNearest,
} from "./place";

type PlaceState = {
  /** undefined while a city page is looked up, null when there is no such place. */
  place: Place | null | undefined;
  /** Other city pages close by; empty on /results. */
  nearby: CityLink[];
};

const startingState = (path: string | null, query: string): PlaceState => {
  if (!path) {
    return { place: placeFromParams(new URLSearchParams(query)), nearby: [] };
  }
  const embedded = embeddedCity(path);
  if (!embedded) {
    return { place: undefined, nearby: [] };
  }
  if (embedded.place.dataId) {
    primeResult(embedded.place.dataId, embedded.data);
  }
  return { place: embedded.place, nearby: embedded.nearby };
};

/** The place this URL is about: /on/windsor/, or a /results query string. */
export const usePlace = (): PlaceState => {
  const params = useParams();
  const [searchParams] = useSearchParams();
  const query = searchParams.toString();
  const path =
    params.province && params.city
      ? `/${params.province}/${params.city}/`.toLowerCase()
      : null;
  const [state, setState] = useState(() => startingState(path, query));

  useEffect(() => {
    const start = startingState(path, query);
    setState(start);
    let cancelled = false;

    // Names always come from locations.json, never from the URL.
    const resolve = async (): Promise<PlaceState | null> => {
      if (path) {
        if (start.place) {
          return null;
        }
        const entries = await loadIndex();
        const entry = entryForPath(entries, path);
        return entry
          ? {
              place: placeFromLocation(toSearchLocation(entry)),
              nearby: nearbyCities(entries, entry),
            }
          : { place: null, nearby: [] };
      }
      const base = start.place;
      if (!base || dataMode !== "static") {
        return null;
      }
      // With a data id look it up directly; without one use the city nearest the
      // coordinates.
      if (base.dataId) {
        const location = await locationById(base.dataId);
        return location && { place: placeFromLocation(location), nearby: [] };
      }
      const nearest = await nearestLocationTo(base.lat, base.lon);
      return nearest && { place: placeWithNearest(base, nearest), nearby: [] };
    };

    resolve()
      // A city page has nothing to show without the index; /results still has coordinates.
      .catch(() => (path ? { place: null, nearby: [] } : null))
      .then((resolved) => {
        if (!cancelled && resolved) {
          setState(resolved);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [path, query]);

  return state;
};
