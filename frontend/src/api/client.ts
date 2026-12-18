import { ApiError, type OptimalDatesResponse, type SearchApiResponse } from "./types";
import { getOptimalDatesStatic, searchLocationsStatic } from "./staticClient";

export { ApiError };
export type {
  DataYearsSummary,
  DistanceSummary,
  IndexEntry,
  MapData,
  OptimalDatesResponse,
  OutlierSummary,
  SearchApiResponse,
  SearchLocation,
  SeasonalQuality,
  StationSummary,
} from "./types";

export type DataMode = "api" | "static";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL;
const API_TOKEN = import.meta.env.VITE_API_TOKEN;

/** "api" calls the Rust backend; "static" reads the precomputed GitHub Pages bundle. */
export const dataMode: DataMode =
  import.meta.env.VITE_DATA_MODE === "api" || import.meta.env.VITE_DATA_MODE === "static"
    ? import.meta.env.VITE_DATA_MODE
    : API_BASE_URL
      ? "api"
      : "static";

if (dataMode === "api" && !API_BASE_URL) {
  // eslint-disable-next-line no-console
  console.warn("VITE_API_BASE_URL is not set. API calls will fail.");
}

type RequestOptions = Omit<RequestInit, "headers"> & {
  headers?: Record<string, string>;
};

export const apiClient = async <T>(
  path: string,
  options: RequestOptions = {},
): Promise<T> => {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(API_TOKEN ? { Authorization: `Bearer ${API_TOKEN}` } : {}),
      ...options.headers,
    },
  });

  if (!response.ok) {
    let details: unknown = undefined;
    try {
      details = await response.json();
    } catch {
      details = await response.text();
    }
    throw new ApiError("API request failed", response.status, details);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return (await response.json()) as T;
};

export const searchLocations = async (query: string): Promise<SearchApiResponse> => {
  if (dataMode === "static") {
    return searchLocationsStatic(query);
  }
  const params = new URLSearchParams({ query });
  return apiClient<SearchApiResponse>(`/api/search?${params.toString()}`);
};

export type OptimalDatesOptions = {
  numStations?: number;
  /** Precomputed location id; only used in static mode to skip the nearest-location lookup. */
  dataId?: string;
};

export const getOptimalDates = async (
  latitude: number,
  longitude: number,
  options: OptimalDatesOptions = {},
): Promise<OptimalDatesResponse> => {
  if (dataMode === "static") {
    return getOptimalDatesStatic(latitude, longitude, options.dataId);
  }
  const params = new URLSearchParams({
    latitude: latitude.toString(),
    longitude: longitude.toString(),
    num_stations: (options.numStations ?? 5).toString(),
  });
  return apiClient<OptimalDatesResponse>(`/api/optimal-dates?${params.toString()}`);
};
