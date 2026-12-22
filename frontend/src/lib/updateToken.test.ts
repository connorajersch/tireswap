import { describe, expect, it } from "vitest";
import { isAnalyticsExcludedPath } from "./analytics";
import { parseUpdateToken } from "./updateToken";

describe("parseUpdateToken", () => {
  it("reads the token from the URL fragment", () => {
    expect(parseUpdateToken("#token=v2.abc.def")).toBe("v2.abc.def");
    expect(parseUpdateToken("#foo=1&token=v2.abc.def")).toBe("v2.abc.def");
  });

  it("returns an empty string for missing or empty hashes", () => {
    expect(parseUpdateToken("")).toBe("");
    expect(parseUpdateToken("#")).toBe("");
    expect(parseUpdateToken("#token=")).toBe("");
    expect(parseUpdateToken("#other=value")).toBe("");
  });
});

describe("isAnalyticsExcludedPath", () => {
  it("skips analytics on the update page only", () => {
    expect(isAnalyticsExcludedPath("/update")).toBe(true);
    expect(isAnalyticsExcludedPath("/update/")).toBe(true);
    expect(isAnalyticsExcludedPath("/tireswap/update")).toBe(true);
    expect(isAnalyticsExcludedPath("/")).toBe(false);
    expect(isAnalyticsExcludedPath("/results")).toBe(false);
    expect(isAnalyticsExcludedPath("/update-notes")).toBe(false);
  });
});
