import { describe, expect, it } from "vitest";
import locationsCsv from "../../../backend/data/locations.csv?raw";
import { shortCityName } from "./cityPages";
import { SPONSORS, type Sponsor, sponsorFor, spotLabel } from "./sponsors";

const joes: Sponsor = {
  city: "Windsor, ON",
  name: "Joe's Tire",
  offer: "Book your spring swap",
  url: "https://example.com/",
  from: "2027-03-01",
  until: "2027-05-31",
};

describe("sponsorFor", () => {
  it("shows a sponsor from its first day through its last", () => {
    const on = (month: number, day: number) =>
      sponsorFor("Windsor, ON", new Date(2027, month - 1, day, 23, 59), [joes]);
    expect(on(2, 28)).toBeNull();
    expect(on(3, 1)).toBe(joes);
    expect(on(5, 31)).toBe(joes);
    expect(on(6, 1)).toBeNull();
  });

  it("leaves other cities open", () => {
    expect(sponsorFor("London, ON", new Date(2027, 3, 1), [joes])).toBeNull();
  });
});

describe("spotLabel", () => {
  it("names the city whether or not it has a sponsor", () => {
    expect(spotLabel("Windsor, ON", null)).toBe("Windsor, ON (open)");
    expect(spotLabel("Windsor, ON", joes)).toBe("Windsor, ON (Joe's Tire)");
  });
});

describe("SPONSORS", () => {
  // Columns: id, city, province, ... Only a few names are quoted.
  const cities = new Set(
    [...locationsCsv.matchAll(/^c-\d+,("[^"]*"|[^,]*),([A-Z]{2}),/gm)].map(
      ([, city, province]) =>
        `${shortCityName((city ?? "").replace(/"/g, ""))}, ${province}`,
    ),
  );

  it("reads every city", () => {
    expect(cities.size).toBe(1636);
    expect(cities).toContain("Windsor, ON");
    expect(cities).toContain("Montréal, QC");
  });

  it("only lists real cities, short text, https links and valid dates, without overlaps", () => {
    SPONSORS.forEach((sponsor, index) => {
      expect(cities).toContain(sponsor.city);
      expect(sponsor.name.length).toBeLessThanOrEqual(32);
      expect(sponsor.offer.length).toBeLessThanOrEqual(24);
      expect(sponsor.url).toMatch(/^https:\/\//);
      for (const day of [sponsor.from, sponsor.until]) {
        expect(new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10)).toBe(day);
      }
      expect(sponsor.from <= sponsor.until).toBe(true);
      const clash = SPONSORS.slice(index + 1).find(
        (other) =>
          other.city === sponsor.city &&
          other.from <= sponsor.until &&
          sponsor.from <= other.until,
      );
      expect(clash).toBeUndefined();
    });
  });
});
