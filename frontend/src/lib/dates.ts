/**
 * Swap dates are handled as a day of a non-leap year, 1 (January 1) to 365, the same
 * convention the Rust analyzer uses. Everything that turns on the tire works in days.
 */
export const DAYS_IN_YEAR = 365;

export const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const MONTH_LENGTHS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** Each month with its length and the number of days before it. */
export const MONTH_SPANS = MONTHS.map((name, index) => ({
  name,
  index,
  length: MONTH_LENGTHS[index] ?? 30,
  start: MONTH_LENGTHS.slice(0, index).reduce((sum, days) => sum + days, 0),
}));

/** Wrap any number onto 1..365. */
export const wrapDay = (day: number): number =>
  ((((day - 1) % DAYS_IN_YEAR) + DAYS_IN_YEAR) % DAYS_IN_YEAR) + 1;

/** Days forward from one day to the next occurrence of another, 0..364. */
export const daysUntil = (from: number, to: number): number =>
  (((to - from) % DAYS_IN_YEAR) + DAYS_IN_YEAR) % DAYS_IN_YEAR;

/** Shortest signed distance from one day to another, -182.5..182.5. */
export const dayOffset = (from: number, to: number): number => {
  const ahead = daysUntil(from, to);
  return ahead > DAYS_IN_YEAR / 2 ? ahead - DAYS_IN_YEAR : ahead;
};

export const dayParts = (day: number): { month: number; date: number } => {
  const wrapped = wrapDay(Math.round(day));
  for (let i = MONTH_SPANS.length - 1; i >= 0; i--) {
    const span = MONTH_SPANS[i];
    if (span && span.start < wrapped) {
      return { month: i, date: wrapped - span.start };
    }
  }
  return { month: 0, date: wrapped };
};

/** 115 -> "April 25" */
export const formatDay = (day: number): string => {
  const { month, date } = dayParts(day);
  return `${MONTHS[month] ?? ""} ${date}`;
};

/** "April 25" -> 115; null for anything else. */
export const parseDay = (text: string | null | undefined): number | null => {
  const match = /^([A-Za-z]+) (\d{1,2})$/.exec(text?.trim() ?? "");
  const span = MONTH_SPANS.find((month) => month.name === match?.[1]);
  const date = Number(match?.[2]);
  return span && date >= 1 && date <= span.length ? span.start + date : null;
};

export const dayOfYear = (date: Date): number => {
  const span = MONTH_SPANS[date.getMonth()];
  // February 29 counts as the 28th, so every date has a place on a 365-day tire.
  return (span?.start ?? 0) + Math.min(date.getDate(), span?.length ?? 31);
};

/** The next calendar date a day of the year falls on, today included. */
export const nextDate = (day: number, now: Date): Date => {
  const { month, date } = dayParts(day);
  const year = now.getFullYear() + (day < dayOfYear(now) ? 1 : 0);
  return new Date(year, month, date);
};

/** The next occurrence of a swap day as a local YYYY-MM-DD date. */
export const isoDate = (day: number, now: Date): string => {
  const date = nextDate(day, now);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const dayOfMonth = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${dayOfMonth}`;
};

/** True from the spring swap up to, but not including, the fall swap. */
export const isSummer = (day: number, season: Season): boolean =>
  day >= season.summer && day < season.winter;

export type Season = {
  /** Day to put summer tires on. */
  summer: number;
  /** Day to put winter tires on. Always later in the year than `summer`. */
  winter: number;
};

export const makeSeason = (
  summer: number | null | undefined,
  winter: number | null | undefined,
): Season | null =>
  summer != null && winter != null && winter > summer ? { summer, winter } : null;
