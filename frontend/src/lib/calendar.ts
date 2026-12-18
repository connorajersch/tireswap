import { nextDate } from "./dates";

export type SwapEvent = { tires: "summer" | "winter"; day: number };

const stamp = (date: Date): string =>
  [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, "0"))
    .join("");

/** All-day events end on the following day in both iCalendar and Google Calendar. */
const span = (day: number, now: Date): { start: string; end: string } => {
  const date = nextDate(day, now);
  const after = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);
  return { start: stamp(date), end: stamp(after) };
};

const title = (event: SwapEvent, place: string): string =>
  `Put ${event.tires} tires on (${place})`;

export const googleCalendarUrl = (event: SwapEvent, place: string, now: Date): string => {
  const { start, end } = span(event.day, now);
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: title(event, place),
    dates: `${start}/${end}`,
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
};

const escapeText = (text: string): string => text.replace(/([\\;,])/g, "\\$1");

/** An .ics file with one all-day event per swap and an alert two weeks ahead. */
export const buildIcs = (events: SwapEvent[], place: string, now: Date): string => {
  const created = now.toISOString().replace(/[-:]|\.\d+/g, "");
  const slug = place.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const lines = events.flatMap((event) => {
    const { start, end } = span(event.day, now);
    return [
      "BEGIN:VEVENT",
      `UID:${event.tires}-${start}-${slug}@tireswap`,
      `DTSTAMP:${created}`,
      `DTSTART;VALUE=DATE:${start}`,
      `DTEND;VALUE=DATE:${end}`,
      `SUMMARY:${escapeText(title(event, place))}`,
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      "DESCRIPTION:Book your tire swap",
      "TRIGGER:-P14D",
      "END:VALARM",
      "END:VEVENT",
    ];
  });
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//TireSwap//EN",
    ...lines,
    "END:VCALENDAR",
    "",
  ].join("\r\n");
};

export const downloadIcs = (events: SwapEvent[], place: string, now: Date): void => {
  const file = new Blob([buildIcs(events, place, now)], { type: "text/calendar" });
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = "tireswap.ics";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
};
