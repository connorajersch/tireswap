import type { IndexEntry } from "../api/types";

/**
 * Larger cities get a page of their own at /on/windsor/, rendered to HTML at build time
 * (see src/prerender.tsx). Everywhere else stays on /results.
 */
export const CITY_PAGE_MIN_POPULATION = 25_000;

export const SITE_ORIGIN = "https://tireswap.app";

const PROVINCES: Record<string, string> = {
  AB: "Alberta",
  BC: "British Columbia",
  MB: "Manitoba",
  NB: "New Brunswick",
  NL: "Newfoundland and Labrador",
  NS: "Nova Scotia",
  NT: "Northwest Territories",
  NU: "Nunavut",
  ON: "Ontario",
  PE: "Prince Edward Island",
  QC: "Québec",
  SK: "Saskatchewan",
  YT: "Yukon",
};

export type CityLink = {
  /** "Windsor" */
  name: string;
  path: string;
};

export type CityRow = CityLink & { summerDay: number; winterDay: number };

export type ProvinceCities = {
  code: string;
  name: string;
  cities: CityRow[];
  /** Every province with city pages, this one included. */
  provinces: CityLink[];
};

/** Postal areas come with their neighbourhoods: "Vancouver (Gastown / Yaletown)". */
export const shortCityName = (name: string): string =>
  name.replace(/\s*\(.*\)/, "").trim();

/** "St. John's" -> "st-johns", "Montréal" -> "montreal" */
export const slugify = (name: string): string =>
  shortCityName(name)
    .normalize("NFD")
    .replace(/[\u0300-\u036f.'’]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

export const provincePath = (code: string): string => `/${code.toLowerCase()}/`;

/** "/on/windsor/", or null for places without a page of their own. */
export const cityPath = (entry: IndexEntry): string | null =>
  entry.postal_code === null &&
  entry.population >= CITY_PAGE_MIN_POPULATION &&
  entry.summer_day !== null &&
  entry.winter_day !== null
    ? `${provincePath(entry.province)}${slugify(entry.city)}/`
    : null;

/** Which kind of page a router pathname is, with or without its trailing slash. */
export const pathKind = (pathname: string): "province" | "city" | null => {
  const [code, city, ...rest] = pathname.split("/").filter(Boolean);
  if (!code || !(code.toUpperCase() in PROVINCES) || rest.length > 0) {
    return null;
  }
  return city ? "city" : "province";
};

export const entryForPath = (
  entries: IndexEntry[],
  path: string,
): IndexEntry | undefined => entries.find((entry) => cityPath(entry) === path);

const kmBetween = (a: IndexEntry, b: IndexEntry): number => {
  const rad = Math.PI / 180;
  const x = (b.lon - a.lon) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
  const y = (b.lat - a.lat) * rad;
  return Math.hypot(x, y) * 6371;
};

/** The closest other cities with a page, nearest first. */
export const nearbyCities = (
  entries: IndexEntry[],
  from: IndexEntry,
  count = 6,
): CityLink[] =>
  entries
    .flatMap((entry) => {
      const path = cityPath(entry);
      return path && entry.id !== from.id
        ? [{ name: shortCityName(entry.city), path, km: kmBetween(from, entry) }]
        : [];
    })
    .sort((a, b) => a.km - b.km)
    .slice(0, count)
    .map(({ name, path }) => ({ name, path }));

export const provinceName = (code: string): string => PROVINCES[code] ?? code;

/** Everything a province page shows; null for a province without city pages. */
export const provinceCities = (
  entries: IndexEntry[],
  code: string,
): ProvinceCities | null => {
  const cities: CityRow[] = [];
  const codes = new Set<string>();
  for (const entry of entries) {
    const path = cityPath(entry);
    if (!path || entry.summer_day === null || entry.winter_day === null) {
      continue;
    }
    codes.add(entry.province);
    if (entry.province === code) {
      cities.push({
        name: shortCityName(entry.city),
        path,
        summerDay: entry.summer_day,
        winterDay: entry.winter_day,
      });
    }
  }
  if (cities.length === 0) {
    return null;
  }
  const byName = (a: CityLink, b: CityLink) => a.name.localeCompare(b.name, "en");
  return {
    code,
    name: provinceName(code),
    cities: cities.sort(byName),
    provinces: [...codes]
      .map((other) => ({ name: provinceName(other), path: provincePath(other) }))
      .sort(byName),
  };
};

/** Homepage title, in the prerendered HTML and in the app. */
export const HOME_TITLE = "When to Change Your Winter Tires in Canada | TireSwap";

/** For businesses page title, in the prerendered HTML and in the app. */
export const BUSINESS_TITLE = "Sponsor Your City | TireSwap";

/** Page heading, also used as the document title. `where` is "Windsor, ON" or "Ontario". */
export const swapHeading = (where: string): string =>
  `When to swap winter tires in ${where}`;
