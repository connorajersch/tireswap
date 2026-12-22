import { describe, expect, it } from "vitest";
import { signupErrorMessage } from "./signupErrors";

describe("signupErrorMessage", () => {
  it("explains the daily signup cap instead of asking for a retry", () => {
    expect(signupErrorMessage("daily_cap_reached")).toBe(
      "We've reached today's limit for new reminder signups. Please try again later.",
    );
  });

  it("maps the other known Worker errors", () => {
    expect(signupErrorMessage("invalid_email")).toBe("Enter a valid email address.");
    expect(signupErrorMessage("invalid_city")).toContain("couldn't find that location");
    expect(signupErrorMessage("rate_limited")).toContain("Too many attempts");
    expect(signupErrorMessage("turnstile_failed")).toContain("Verification failed");
  });

  it("falls back to a generic message for unknown, missing, or prototype keys", () => {
    const fallback = "We couldn't send that right now. Please try again.";
    expect(signupErrorMessage(undefined)).toBe(fallback);
    expect(signupErrorMessage(null)).toBe(fallback);
    expect(signupErrorMessage("")).toBe(fallback);
    expect(signupErrorMessage("something_else")).toBe(fallback);
    expect(signupErrorMessage("constructor")).toBe(fallback);
    expect(signupErrorMessage("toString")).toBe(fallback);
  });
});
