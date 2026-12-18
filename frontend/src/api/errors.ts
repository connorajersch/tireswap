import { ApiError } from "./types";

/** The most specific message an error carries, for showing to a visitor. */
export const errorMessage = (error: unknown, fallback: string): string => {
  if (error instanceof ApiError) {
    if (typeof error.details === "string" && error.details.trim().length > 0) {
      return error.details;
    }
    if (error.details && typeof error.details === "object") {
      const details = error.details as { error?: { message?: string } };
      if (details.error?.message) {
        return details.error.message;
      }
    }
  }
  return error instanceof Error ? error.message : fallback;
};
