import {
  ApiError,
  type IndexEntry,
  type MapData,
  type OptimalDatesResponse,
  type SearchApiResponse,
  type SearchLocation,
} from "./types";
import { cityPath } from "../lib/cityPages";

type LocationIndex = {
  version: number;
  locations: IndexEntry[];
};

const DATA_BASE = `${import.meta.env.BASE_URL}data`;
const MAX_RESULTS = 10;

// Same postal-code character rules the backend enforces.
const POSTAL_FIRST = "ABCEGHJKLMNPRSTVXY";
const POSTAL_OTHER = "ABCEGHJKLMNPRSTVWXYZ";

const PROVINCE_NAMES: Record<string, string> = {
  AB: "alberta",
  BC: "british columbia",
  MB: "manitoba",
  NB: "new brunswick",
  NL: "newfoundland and labrador",
  NS: "nova scotia",
  NT: "northwest territories",
  NU: "nunavut",
  ON: "ontario",
  PE: "prince edward island",
  QC: "quebec",
  SK: "saskatchewan",
  YT: "yukon",
};

let indexPromise: Promise<IndexEntry[]> | null = null;
const resultCache = new Map<string, Promise<OptimalDatesResponse>>();

const normalizeText = (value: string): string =>
  value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

/** Every searchable city and postal area, fetched once per visit. */
export const loadIndex = (): Promise<IndexEntry[]> => {
  if (!indexPromise) {
    indexPromise = fetch(`${DATA_BASE}/locations.json`)
      .then(async (response) => {
        if (!response.ok) {
          throw new ApiError("Failed to load location data", response.status);
        }
        const payload = (await response.json()) as LocationIndex;
        return payload.locations;
      })
      .catch((error: unknown) => {
        indexPromise = null;
        throw error;
      });
  }
  return indexPromise;
};

let mapPromise: Promise<MapData> | null = null;

/** The Explore Canada tiles, fetched once per visit. */
export const loadMap = (): Promise<MapData> => {
  if (!mapPromise) {
    mapPromise = fetch(`${DATA_BASE}/map.json`)
      .then(async (response) => {
        if (!response.ok) {
          throw new ApiError("Failed to load map data", response.status);
        }
        return (await response.json()) as MapData;
      })
      .catch((error: unknown) => {
        mapPromise = null;
        throw error;
      });
  }
  return mapPromise;
};

/** Normalize an FSA (3 chars) or full Canadian postal code (6 chars) to its FSA. */
const normalizePostal = (raw: string): string | null => {
  const compact = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (compact.length !== 3 && compact.length !== 6) {
    return null;
  }
  if (
    !POSTAL_FIRST.includes(compact[0] ?? "") ||
    !/[0-9]/.test(compact[1] ?? "") ||
    !POSTAL_OTHER.includes(compact[2] ?? "")
  ) {
    return null;
  }
  if (compact.length === 6) {
    if (
      !/[0-9]/.test(compact[3] ?? "") ||
      !POSTAL_OTHER.includes(compact[4] ?? "") ||
      !/[0-9]/.test(compact[5] ?? "")
    ) {
      return null;
    }
  }
  return compact.slice(0, 3);
};

const provinceCode = (value: string): string | null => {
  const normalized = normalizeText(value);
  const upper = normalized.toUpperCase();
  if (upper.length === 2 && upper in PROVINCE_NAMES) {
    return upper;
  }
  for (const [code, name] of Object.entries(PROVINCE_NAMES)) {
    if (name === normalized) {
      return code;
    }
  }
  return null;
};

/** Split "Toronto, ON", "Toronto ON" or "Toronto" into a name and optional province. */
const parseCityQuery = (raw: string): { name: string; province: string | null } => {
  const parts = raw
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  let name = normalizeText(parts[0] ?? "");
  let province = parts.length > 1 ? provinceCode(parts.slice(1).join(" ")) : null;
  if (!province) {
    const tokens = name.split(" ");
    if (tokens.length > 1) {
      const maybe = provinceCode(tokens[tokens.length - 1] ?? "");
      if (maybe) {
        province = maybe;
        name = tokens.slice(0, -1).join(" ");
      }
    }
  }
  return { name, province };
};

/** Rank a city name against the query; lower is better, null means no match. */
const rankCity = (cityName: string, query: string): number | null => {
  const name = normalizeText(cityName);
  if (name === query) {
    return 0;
  }
  if (name.startsWith(query)) {
    return 1;
  }
  if (name.split(/[\s\-()/]+/).some((word) => word.startsWith(query))) {
    return 2;
  }
  if (name.includes(query)) {
    return 3;
  }
  return null;
};

export const toSearchLocation = (entry: IndexEntry): SearchLocation => ({
  city: entry.city,
  province: entry.province,
  postal_code: entry.postal_code,
  lat: entry.lat,
  lon: entry.lon,
  source: "static",
  data_id: entry.id,
  path: cityPath(entry),
});

/** Look up one indexed location by its data id (e.g. "c-6167865"); null when unknown. */
export const locationById = async (dataId: string): Promise<SearchLocation | null> => {
  if (!/^[a-z0-9-]{1,64}$/.test(dataId)) {
    return null;
  }
  const locations = await loadIndex();
  const entry = locations.find((location) => location.id === dataId);
  return entry ? toSearchLocation(entry) : null;
};

/** Locate the indexed entry nearest to a coordinate pair; null when the index is empty. */
export const nearestLocationTo = async (
  latitude: number,
  longitude: number,
): Promise<SearchLocation | null> => {
  const locations = await loadIndex();
  const nearest = nearestLocation(locations, latitude, longitude);
  return nearest ? toSearchLocation(nearest) : null;
};

/** The largest cities, for a search box nobody has typed in yet. */
export const popularLocationsStatic = async (count: number): Promise<SearchLocation[]> =>
  (await loadIndex())
    .filter((entry) => entry.postal_code === null)
    .sort((a, b) => b.population - a.population)
    .slice(0, count)
    .map(toSearchLocation);

export const searchLocationsStatic = async (
  query: string,
): Promise<SearchApiResponse> => {
  const trimmed = query.trim();
  if (!trimmed) {
    throw new ApiError("Invalid query", 400, {
      error: { message: "query must not be empty" },
    });
  }

  const locations = await loadIndex();

  const fsa = normalizePostal(trimmed);
  if (fsa) {
    const match = locations.find((entry) => entry.postal_code === fsa);
    if (!match) {
      throw new ApiError("No results found for query", 404);
    }
    return {
      query,
      normalized_query: fsa,
      results: [toSearchLocation(match)],
    };
  }

  const { name, province } = parseCityQuery(trimmed);
  if (!name) {
    throw new ApiError("Invalid query", 400, {
      error: { message: "query must not be empty" },
    });
  }

  const results = locations
    .filter(
      (entry) =>
        entry.postal_code === null && (province === null || entry.province === province),
    )
    .map((entry) => ({ entry, rank: rankCity(entry.city, name) }))
    .filter((match): match is { entry: IndexEntry; rank: number } => match.rank !== null)
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        b.entry.population - a.entry.population ||
        a.entry.city.localeCompare(b.entry.city),
    )
    .slice(0, MAX_RESULTS)
    .map((match) => toSearchLocation(match.entry));

  if (results.length === 0) {
    throw new ApiError("No results found for query", 404);
  }

  return {
    query,
    normalized_query: name,
    results,
  };
};

const haversineKm = (lat1: number, lon1: number, lat2: number, lon2: number): number => {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(a)));
};

const nearestLocation = (
  locations: IndexEntry[],
  latitude: number,
  longitude: number,
): IndexEntry | null => {
  let best: IndexEntry | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const entry of locations) {
    const distance = haversineKm(latitude, longitude, entry.lat, entry.lon);
    if (distance < bestDistance) {
      best = entry;
      bestDistance = distance;
    }
  }
  return best;
};

/** Use a result that came with the page instead of fetching it. */
export const primeResult = (id: string, data: OptimalDatesResponse): void => {
  resultCache.set(id, Promise.resolve(data));
};

const fetchResult = (id: string): Promise<OptimalDatesResponse> => {
  const cached = resultCache.get(id);
  if (cached) {
    return cached;
  }
  const pending = fetch(`${DATA_BASE}/r/${encodeURIComponent(id)}.json`).then(
    async (response) => {
      if (!response.ok) {
        throw new ApiError(
          "Recommendation data is not available for this location",
          response.status,
        );
      }
      return (await response.json()) as OptimalDatesResponse;
    },
  );
  resultCache.set(id, pending);
  pending.catch(() => {
    resultCache.delete(id);
  });
  return pending;
};

export const getOptimalDatesStatic = async (
  latitude: number,
  longitude: number,
  dataId?: string,
): Promise<OptimalDatesResponse> => {
  if (dataId && /^[a-z0-9-]+$/.test(dataId)) {
    return fetchResult(dataId);
  }

  const locations = await loadIndex();
  const nearest = nearestLocation(locations, latitude, longitude);
  if (!nearest) {
    throw new ApiError("No precomputed location data available", 404);
  }
  return fetchResult(nearest.id);
};
