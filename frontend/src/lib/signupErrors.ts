// Error copy for the reminder signup form, keyed by the Worker's `error` field.

const DEFAULT_MESSAGE = "We couldn't send that right now. Please try again.";

const MESSAGES = new Map<string, string>([
  ["invalid_email", "Enter a valid email address."],
  [
    "invalid_city",
    "We couldn't find that location. Please pick a city and try again.",
  ],
  ["rate_limited", "Too many attempts. Please wait a few minutes and try again."],
  [
    "daily_cap_reached",
    "We've reached today's limit for new reminder signups. Please try again later.",
  ],
  [
    "turnstile_failed",
    "Verification failed. Please complete the check and try again.",
  ],
]);

export function signupErrorMessage(error: string | undefined | null): string {
  if (typeof error !== "string") {
    return DEFAULT_MESSAGE;
  }
  return MESSAGES.get(error) ?? DEFAULT_MESSAGE;
}
