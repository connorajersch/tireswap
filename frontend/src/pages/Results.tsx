import { useEffect, useMemo, useRef, useState } from "react";
import { Navigate, useSearchParams } from "react-router-dom";
import { type OptimalDatesResponse, dataMode, getOptimalDates } from "../api/client";
import { errorMessage } from "../api/errors";
import { locationById, nearestLocationTo } from "../api/staticClient";
import Reminders from "../components/Reminders";
import WhyTheseDates from "../components/WhyTheseDates";
import { trackEvent } from "../lib/analytics";
import {
  type Season,
  dayOffset,
  daysUntil,
  formatDay,
  makeSeason,
  parseDay,
} from "../lib/dates";
import {
  type Place,
  cityOf,
  placeFromLocation,
  placeFromParams,
  placeWithNearest,
  provinceOf,
} from "../lib/place";
import { TYPICAL_SEASON } from "../lib/wheel";
import { useShell, useWheelState } from "../lib/wheelContext";

type Load =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; data: OptimalDatesResponse };

type OddYear = {
  day: number;
  year: number;
  season: "summer" | "winter";
  deviation: number;
  stations: number;
};

const plural = (count: number, noun: string): string =>
  `${count} ${noun}${count === 1 ? "" : "s"}`;

const inDays = (days: number): string =>
  days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`;

const cityEventProps = (place: Place) => ({
  city_id: place.dataId ?? "unknown",
  province: provinceOf(place) ?? "unknown",
});

const oddYearsOf = (data: OptimalDatesResponse): OddYear[] =>
  data.quality.outliers.flatMap((outlier) => {
    const day = parseDay(outlier.date);
    return day === null
      ? []
      : [
          {
            day,
            year: outlier.year,
            season: outlier.season,
            deviation: outlier.deviation_days,
            stations: outlier.stations_affected,
          },
        ];
  });

const sidewallText = (place: Place, data: OptimalDatesResponse): string => {
  const north = `${Math.abs(place.lat).toFixed(2)}${place.lat < 0 ? "S" : "N"}`;
  const west = `${Math.abs(place.lon).toFixed(2)}${place.lon < 0 ? "W" : "E"}`;
  const years = data.quality.data_years.avg_span_years;
  return [
    place.label.replace(",", "").toUpperCase(),
    `${north} ${west}`,
    plural(data.stations.returned, "STATION").toUpperCase(),
    ...(years === null ? [] : [`${years.toFixed(1)} YEARS`]),
    "SWAP AT 7 DEGREES",
  ].join("   ");
};

const statusLine = (
  day: number,
  today: number,
  season: Season,
  oddYears: OddYear[],
  stations: number,
): string => {
  if (day === season.summer) {
    return "Swap day. Put the summers on.";
  }
  if (day === season.winter) {
    return "Swap day. Put the winters on.";
  }
  const odd = oddYears.find((year) => year.day === day);
  if (odd) {
    const upTo = odd.stations > 1 ? "up to " : "";
    const when = odd.deviation < 0 ? "early" : "late";
    const swap = odd.season === "summer" ? "spring" : "fall";
    return `${odd.stations} of ${stations} stations had their ${swap} swap ${upTo}${plural(Math.abs(odd.deviation), "day")} ${when} in ${odd.year}. We left it out.`;
  }
  const summer = day > season.summer && day < season.winter;
  const length = season.winter - season.summer;
  if (day === today && length < 60) {
    return summer
      ? `Today: summer tires, but only for ${plural(daysUntil(day, season.winter), "more day")}.`
      : `Today: winter tires. Summer lasts just ${plural(length, "day")} here.`;
  }
  const tires = summer ? "summer" : "winter";
  const left = daysUntil(day, summer ? season.winter : season.summer);
  const sentence = `${tires} tires, ${plural(left, "day")} until you swap.`;
  return day === today
    ? `Today: ${sentence}`
    : sentence.charAt(0).toUpperCase() + sentence.slice(1);
};

/** The date under the pointer. Split out because it re-renders as the tire turns. */
const DateHeadline = ({
  season,
  oddYears,
  stations,
  fallback,
}: {
  season: Season | null;
  oddYears: OddYear[];
  stations: number;
  fallback: string;
}) => {
  const { wheel } = useShell();
  const { day } = useWheelState();
  return (
    <>
      <h1>{formatDay(day)}</h1>
      <p className="status">
        {season ? statusLine(day, wheel.today, season, oddYears, stations) : fallback}
      </p>
    </>
  );
};

const DateCard = ({
  tires,
  day,
  today,
  onSpin,
}: {
  tires: "summer" | "winter";
  day: number | null;
  today: number;
  onSpin: (day: number) => void;
}) => (
  <button
    type="button"
    className={`date-card date-card-${tires}`}
    disabled={day === null}
    onClick={() => day !== null && onSpin(day)}
  >
    <span>{tires === "summer" ? "Summers on" : "Winters on"}</span>
    <strong>{day === null ? "No date" : formatDay(day)}</strong>
    <small>{day === null ? "Not enough data" : inDays(daysUntil(today, day))}</small>
  </button>
);

const Results = () => {
  const [searchParams] = useSearchParams();
  const query = searchParams.toString();
  const [place, setResolvedPlace] = useState<Place | null>(() =>
    placeFromParams(new URLSearchParams(query)),
  );
  const { wheel, setPlace } = useShell();
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [reminding, setReminding] = useState(false);
  const whyRef = useRef<HTMLElement>(null);
  const trackedLoad = useRef<string | null>(null);

  // Resolve the place name from locations.json, never from the URL. With a data id
  // look it up directly; without one use the city nearest the coordinates.
  useEffect(() => {
    const base = placeFromParams(new URLSearchParams(query));
    setResolvedPlace(base);
    if (!base || dataMode !== "static") {
      return undefined;
    }
    let cancelled = false;
    const resolve = base.dataId
      ? locationById(base.dataId).then((location) =>
          location ? placeFromLocation(location) : null,
        )
      : nearestLocationTo(base.lat, base.lon).then((location) =>
          location ? placeWithNearest(base, location) : null,
        );
    resolve
      .then((resolved) => {
        if (!cancelled && resolved) {
          setResolvedPlace(resolved);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [query]);

  useEffect(() => {
    if (!place) {
      return undefined;
    }
    let cancelled = false;
    setPlace(place);
    setLoad({ status: "loading" });
    setReminding(false);
    wheel.spinTo(wheel.today, { turns: 1, milliseconds: 2400 });
    getOptimalDates(place.lat, place.lon, { dataId: place.dataId ?? undefined }).then(
      (data) => {
        if (!cancelled) {
          setLoad({ status: "ready", data });
          const key = `${place.dataId ?? place.label}:${attempt}`;
          if (trackedLoad.current !== key) {
            trackedLoad.current = key;
            trackEvent("results_view", {
              ...cityEventProps(place),
              kind: place.postalCode ? "postal" : "city",
            });
          }
        }
      },
      (error: unknown) => {
        if (!cancelled) {
          const message = errorMessage(error, "Failed to load your dates.");
          setLoad({ status: "error", message });
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [place, attempt, wheel, setPlace]);

  const data = load.status === "ready" ? load.data : null;
  const summer = parseDay(data?.switch_to_summer);
  const winter = parseDay(data?.switch_to_winter);
  const season = useMemo(() => makeSeason(summer, winter), [summer, winter]);
  const oddYears = useMemo(() => (data ? oddYearsOf(data) : []), [data]);

  useEffect(() => {
    if (place) {
      document.title = season
        ? `${formatDay(season.summer)} and ${formatDay(season.winter)} in ${place.label} | TireSwap`
        : `${place.label} | TireSwap`;
    }
    wheel.setSubject(
      place && data && season
        ? {
            season,
            named: true,
            flags: oddYears.map(({ day, year }) => ({ day, year })),
            sidewall: sidewallText(place, data),
          }
        : { season: TYPICAL_SEASON, named: false, flags: [], sidewall: "" },
    );
  }, [wheel, place, data, season, oddYears]);

  if (!place) {
    return <Navigate to="/" replace />;
  }

  // Snap to the nearest swap date already on screen rather than a full turn away.
  const spinTo = (day: number) => {
    if (dayOffset(wheel.getSnapshot().day, day) !== 0) {
      wheel.spinTo(day);
    }
  };

  return (
    <>
      <section className="hero swap">
        <p className="place">
          {place.postalCode ? `${place.postalCode}, ${place.label}` : place.label}
        </p>
        <DateHeadline
          season={season}
          oddYears={oddYears}
          stations={data?.stations.returned ?? 0}
          fallback={
            load.status === "loading"
              ? "Checking the stations..."
              : load.status === "error"
                ? load.message
                : `There isn't enough weather data near ${cityOf(place)} for both dates.`
          }
        />
        {data && (
          <div className="date-cards">
            <DateCard tires="winter" day={winter} today={wheel.today} onSpin={spinTo} />
            <DateCard tires="summer" day={summer} today={wheel.today} onSpin={spinTo} />
          </div>
        )}
        {season && reminding && (
          <Reminders
            season={season}
            city={cityOf(place)}
            cityId={place.dataId ?? "unknown"}
            province={provinceOf(place) ?? "unknown"}
            today={wheel.today}
            onClose={() => setReminding(false)}
          />
        )}
        <div className="swap-actions">
          {load.status === "error" ? (
            <button
              type="button"
              className="primary"
              onClick={() => setAttempt(attempt + 1)}
            >
              Try again
            </button>
          ) : (
            <button type="button" className="primary" onClick={() => spinTo(wheel.today)}>
              Today
            </button>
          )}
          {season && (
            <button
              type="button"
              aria-expanded={reminding}
              onClick={() => {
                if (!reminding) {
                  trackEvent("reminder_open", cityEventProps(place));
                }
                setReminding(!reminding);
              }}
            >
              Remind me
            </button>
          )}
          {data && (
            <button
              type="button"
              onClick={() => {
                setReminding(false);
                trackEvent("why_dates_open", cityEventProps(place));
                whyRef.current?.scrollIntoView({
                  behavior: wheel.reducedMotion ? "auto" : "smooth",
                });
              }}
            >
              Why these dates?
            </button>
          )}
        </div>
      </section>
      {data && (
        <WhyTheseDates
          ref={whyRef}
          city={cityOf(place)}
          province={provinceOf(place)}
          data={data}
        />
      )}
    </>
  );
};

export default Results;
