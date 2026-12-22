import { describe, expect, it } from "vitest";
import type { IndexEntry } from "../api/types";
import { cityPath, nearbyCities, pathKind, provinceCities, slugify } from "./cityPages";

const entry = (over: Partial<IndexEntry>): IndexEntry => ({
  id: "c-1",
  city: "Windsor",
  province: "ON",
  postal_code: null,
  lat: 42.3,
  lon: -83.02,
  population: 229_660,
  summer_day: 114,
  winter_day: 315,
  ...over,
});

const windsor = entry({});
const london = entry({ id: "c-2", city: "London", lat: 42.98, lon: -81.23 });
const toronto = entry({ id: "c-3", city: "Toronto", lat: 43.7, lon: -79.42 });
const montreal = entry({
  id: "c-4",
  city: "Montréal",
  province: "QC",
  lat: 45.51,
  lon: -73.59,
});
const village = entry({ id: "c-5", city: "Harrow", population: 3_000, lat: 42.04 });
const entries = [windsor, london, toronto, montreal, village];

describe("slugify", () => {
  it.each([
    ["Montréal", "montreal"],
    ["St. John's", "st-johns"],
    ["Val-d'Or", "val-dor"],
    ["Rosemont–La Petite-Patrie", "rosemont-la-petite-patrie"],
    ["Vancouver (Gastown / Yaletown)", "vancouver"],
  ])("%s -> %s", (name, slug) => {
    expect(slugify(name)).toBe(slug);
  });
});

describe("cityPath", () => {
  it("covers cities at the population cutoff with both dates", () => {
    expect(cityPath(windsor)).toBe("/on/windsor/");
    expect(cityPath(entry({ population: 25_000 }))).toBe("/on/windsor/");
  });

  it("skips small towns, postal areas and places missing a date", () => {
    expect(cityPath(entry({ population: 24_999 }))).toBeNull();
    expect(cityPath(entry({ postal_code: "N9A" }))).toBeNull();
    expect(cityPath(entry({ winter_day: null }))).toBeNull();
  });
});

describe("pathKind", () => {
  it.each([
    ["/on/windsor/", "city"],
    ["/on/windsor", "city"],
    ["/on/", "province"],
    ["/ON", "province"],
    ["/", null],
    ["/results", null],
    ["/xx/windsor/", null],
    ["/on/windsor/extra", null],
  ])("%s -> %s", (path, kind) => {
    expect(pathKind(path)).toBe(kind);
  });
});

describe("links between pages", () => {
  it("lists the closest cities that have a page, nearest first", () => {
    expect(nearbyCities(entries, windsor, 2)).toEqual([
      { name: "London", path: "/on/london/" },
      { name: "Toronto", path: "/on/toronto/" },
    ]);
  });

  it("lists a province's cities by name and every province with pages", () => {
    const ontario = provinceCities(entries, "ON");
    expect(ontario?.cities.map((city) => city.name)).toEqual([
      "London",
      "Toronto",
      "Windsor",
    ]);
    expect(ontario?.provinces.map(({ path }) => path)).toEqual(["/on/", "/qc/"]);
    expect(provinceCities(entries, "NU")).toBeNull();
  });
});
