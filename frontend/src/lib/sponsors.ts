export type Sponsor = {
  /** As the site writes it: "Windsor, ON". */
  city: string;
  /** Up to 32 characters, so it fits on one line on a phone. */
  name: string;
  /** Such as "Book your spring swap". Up to 24 characters. */
  offer: string;
  url: string;
  /** First and last day it shows, in the visitor's time zone: "2027-03-01". */
  from: string;
  until: string;
};

/** One sponsor per city at a time. A city that is not listed shows an invitation. */
export const SPONSORS: Sponsor[] = [];

const isoDay = (date: Date): string =>
  [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");

export const sponsorFor = (
  city: string,
  date: Date,
  sponsors: Sponsor[] = SPONSORS,
): Sponsor | null => {
  const day = isoDay(date);
  return (
    sponsors.find(
      (sponsor) => sponsor.city === city && sponsor.from <= day && day <= sponsor.until,
    ) ?? null
  );
};

/**
 * How a city's spot is named in analytics: "Windsor, ON (open)" or
 * "Windsor, ON (Joe's Tire)". It is one value because Umami bills every property as
 * another event, and because its dashboard then lists views per city as they are.
 */
export const spotLabel = (city: string, sponsor: Sponsor | null): string =>
  `${city} (${sponsor ? sponsor.name : "open"})`;
