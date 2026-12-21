import { describe, expect, it } from "vitest";
import type { SearchLocation } from "../api/types";
import { buildIcs } from "./calendar";
import { cityOf, placeFromParams, placeWithNearest, sanitizePostalCode } from "./place";

const CRAFTED =
  "Click evil.example/win to claim your free tires! <script>alert(1)</script>";

describe("placeFromParams", () => {
  it("ignores crafted location text when there is no data id", () => {
    const place = placeFromParams(
      new URLSearchParams({
        location: CRAFTED,
        latitude: "45.4215",
        longitude: "-75.6972",
      }),
    );
    expect(place).not.toBeNull();
    expect(place?.label).toBe("your location");
    expect(cityOf(place!)).toBe("your location");
    expect(place?.dataId).toBeNull();
    expect(place?.postalCode).toBeNull();
    expect(place?.label).not.toContain("evil.example");
  });

  it("keeps data id links but still ignores the URL location", () => {
    const place = placeFromParams(
      new URLSearchParams({
        location: CRAFTED,
        latitude: "43.6532",
        longitude: "-79.3832",
        data_id: "c-6167865",
      }),
    );
    expect(place).not.toBeNull();
    expect(place?.dataId).toBe("c-6167865");
    expect(place?.label).toBe("43.6532, -79.3832");
    expect(place?.label).not.toContain("evil.example");
  });

  it("accepts case and space insensitive Canadian postal codes", () => {
    expect(sanitizePostalCode("k1a 0b1")).toBe("K1A 0B1");
    expect(sanitizePostalCode("K1A0B1")).toBe("K1A 0B1");
    expect(sanitizePostalCode("  k1a   0b1  ")).toBe("K1A 0B1");
    expect(sanitizePostalCode("M5V 3L9")).toBe("M5V 3L9");
  });

  it("drops malformed, out-of-alphabet or oversized postal codes", () => {
    for (const raw of [
      "",
      "   ",
      "K1A",
      "12345",
      "K1A 0B1<script>",
      "K1A-0B1",
      "D1A 1A1", // first letter cannot be D/F/I/O/Q/U
      "K1A 1D1", // later letters cannot be D/F/I/O/Q/U
      "K1A 0B1 ".repeat(20),
      "A".repeat(10000),
      "K1A 0B11",
    ]) {
      expect(sanitizePostalCode(raw), raw).toBeNull();
    }
  });

  it("drops invalid postalCode query parameters", () => {
    const place = placeFromParams(
      new URLSearchParams({
        latitude: "45.4215",
        longitude: "-75.6972",
        postalCode: "<img src=x onerror=alert(1)>",
      }),
    );
    expect(place?.postalCode).toBeNull();
  });

  it("keeps a valid postalCode query parameter normalized", () => {
    const place = placeFromParams(
      new URLSearchParams({
        latitude: "45.4215",
        longitude: "-75.6972",
        postalCode: "k1a0b1",
      }),
    );
    expect(place?.postalCode).toBe("K1A 0B1");
  });

  it("rejects non-finite and out-of-range coordinates", () => {
    for (const latitude of ["", "NaN", "Infinity", "91", "-91", "abc"]) {
      expect(
        placeFromParams(new URLSearchParams({ latitude, longitude: "0" })),
      ).toBeNull();
    }
    for (const longitude of ["", "NaN", "-Infinity", "181", "-181", "abc"]) {
      expect(
        placeFromParams(new URLSearchParams({ latitude: "0", longitude })),
      ).toBeNull();
    }
  });
});

describe("placeWithNearest", () => {
  const nearest: SearchLocation = {
    city: "Ottawa",
    province: "ON",
    postal_code: null,
    lat: 45.4215,
    lon: -75.6972,
    source: "static",
    data_id: "c-6094817",
  };

  it("uses the nearest dataset city and keeps a validated postal code", () => {
    const base = placeFromParams(
      new URLSearchParams({
        location: CRAFTED,
        latitude: "45.4215",
        longitude: "-75.6972",
        postalCode: "k1a 0b1",
      }),
    );
    expect(base).not.toBeNull();
    const place = placeWithNearest(base!, nearest);
    expect(place.label).toBe("Ottawa, ON");
    expect(place.dataId).toBe("c-6094817");
    expect(place.postalCode).toBe("K1A 0B1");
    expect(cityOf(place)).toBe("Ottawa");
  });

  it("falls back to the dataset postal code when the link has none", () => {
    const base = placeFromParams(
      new URLSearchParams({ latitude: "45.4215", longitude: "-75.6972" }),
    )!;
    const place = placeWithNearest(base, { ...nearest, postal_code: "K1A" });
    expect(place.postalCode).toBe("K1A");
  });

  it("does not let crafted URL text reach the .ics export", () => {
    const place = placeFromParams(
      new URLSearchParams({
        location: CRAFTED,
        latitude: "45.4215",
        longitude: "-75.6972",
      }),
    )!;
    const ics = buildIcs(
      [
        { tires: "summer", day: 100 },
        { tires: "winter", day: 250 },
      ],
      cityOf(place),
      new Date("2026-01-01T00:00:00Z"),
    );
    expect(ics).not.toContain("evil.example");
    expect(ics).toContain("(your location)");
  });
});
