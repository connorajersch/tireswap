export class ApiError extends Error {
  status: number;
  details?: unknown;

  constructor(message: string, status: number, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.details = details;
  }
}

export type SearchLocation = {
  city: string | null;
  province: string | null;
  postal_code: string | null;
  lat: number;
  lon: number;
  source: string;
  /** Precomputed location id used by the static data bundle (e.g. "c-6167865"). */
  data_id?: string;
  /** Address of the location's own page, for cities that have one ("/on/windsor/"). */
  path?: string | null;
};

export type SearchApiResponse = {
  query: string;
  normalized_query: string;
  results: SearchLocation[];
};

export type StationSummary = {
  id: number;
  name: string;
  distance_km: number;
};

export type DistanceSummary = {
  min: number | null;
  avg: number | null;
  max: number | null;
};

export type SeasonalQuality = {
  stations_with_data: number;
  coverage_pct: number;
};

export type DataYearsSummary = {
  min_span_years: number | null;
  avg_span_years: number | null;
  max_span_years: number | null;
};

export type OutlierSummary = {
  season: "summer" | "winter";
  year: number;
  date: string;
  deviation_days: number;
  stations_affected: number;
};

/** One year's swap dates, averaged across the stations ("April 12"). */
export type YearSummary = {
  year: number;
  switch_to_summer: string | null;
  switch_to_winter: string | null;
};

export type OptimalDatesResponse = {
  latitude: number;
  longitude: number;
  switch_to_summer: string | null;
  switch_to_winter: string | null;
  stations_analyzed: number;
  stations: {
    requested: number;
    returned: number;
    list: StationSummary[];
    distance_km: DistanceSummary;
  };
  quality: {
    summer: SeasonalQuality;
    winter: SeasonalQuality;
    data_years: DataYearsSummary;
    outliers: OutlierSummary[];
  };
  /** Newest first. Missing from result files cached before it was added. */
  years?: YearSummary[];
};

/** One entry of data/locations.json (index version 2). */
export type IndexEntry = {
  id: string;
  city: string;
  province: string;
  /** Set for postal areas (FSAs), null for cities. */
  postal_code: string | null;
  lat: number;
  lon: number;
  population: number;
  /** Day of a non-leap year, 1 to 365; null without enough station data. */
  summer_day: number | null;
  winter_day: number | null;
};

/** data/map.json: the hexagon tiles of the Explore Canada map. */
export type MapData = {
  version: number;
  width: number;
  height: number;
  tile_size: number;
  /** [x, y, summer_day, winter_day] */
  tiles: [number, number, number | null, number | null][];
};
