import { describe, expect, it } from "vitest";
import { canNarrowPostal, normalizePostal, postalTownIds } from "./postal";

describe("normalizePostal", () => {
  it.each([
    ["N0R 0A3", "N0R0A3"],
    ["n0r", "N0R"],
    ["n0r 1", "N0R1"],
    ["m5v-2t6", "M5V2T6"],
    ["N0", null],
    ["D2A", null],
    ["N0R 0A3 1", null],
    ["Toronto", null],
  ])("%s -> %s", (raw, code) => {
    expect(normalizePostal(raw)).toBe(code);
  });
});

describe("postalTownIds", () => {
  const towns = {
    M5V: ["toronto"],
    N0R: ["essex", "belle-river", "harrow"],
    N0R0A3: ["belle-river"],
    N0R0A7: ["harrow"],
    N0R1J0: ["essex"],
  };

  it("goes straight to the town of a full rural code", () => {
    expect(postalTownIds(towns, "N0R0A3")).toEqual(["belle-river"]);
  });

  it("offers the whole area, then narrows as more is typed", () => {
    expect(postalTownIds(towns, "N0R")).toEqual(["essex", "belle-river", "harrow"]);
    expect(postalTownIds(towns, "N0R0")).toEqual(["belle-river", "harrow"]);
    expect(postalTownIds(towns, "N0R1")).toEqual(["essex"]);
  });

  it("falls back to the area for codes without their own entry", () => {
    expect(postalTownIds(towns, "N0R9Z9")).toEqual(["essex", "belle-river", "harrow"]);
    expect(postalTownIds(towns, "M5V2T6")).toEqual(["toronto"]);
    expect(postalTownIds(towns, "X0A")).toEqual([]);
  });
});

describe("canNarrowPostal", () => {
  it("is only for unfinished rural codes", () => {
    expect(canNarrowPostal("N0R")).toBe(true);
    expect(canNarrowPostal("N0R 0A3")).toBe(false);
    expect(canNarrowPostal("N9J")).toBe(false);
    expect(canNarrowPostal("Essex")).toBe(false);
  });
});
