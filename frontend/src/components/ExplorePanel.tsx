import { type MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { errorMessage } from "../api/errors";
import { loadIndex, loadMap, toSearchLocation } from "../api/staticClient";
import type { IndexEntry, MapData } from "../api/types";
import { CanadaMap, swappingTo, toMapCities } from "../lib/canadaMap";
import { type Season, daysUntil, formatDay, isSummer, makeSeason } from "../lib/dates";
import { cityOf, placeFromLocation, resultsPath } from "../lib/place";
import { REGIONS, regionById, regionOfProvince } from "../lib/regions";
import { TYPICAL_SEASON } from "../lib/wheel";
import { useShell, useWheelState } from "../lib/wheelContext";

type MapState =
  | { status: "idle" | "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; locations: IndexEntry[]; data: MapData };

const WEEK_ROWS = 5;

const nextSwap = (season: Season, today: number): number =>
  daysUntil(today, season.summer) <= daysUntil(today, season.winter)
    ? season.summer
    : season.winter;

const median = (values: number[]): number | undefined =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

/**
 * Explore Canada. Always mounted by AppLayout so it can slide shut as well as open;
 * the data loads the first time it opens.
 */
const ExplorePanel = ({ open }: { open: boolean }) => {
  const { wheel, place, setPlace } = useShell();
  const { day, playing } = useWheelState();
  const [params, setParams] = useSearchParams();
  const [state, setState] = useState<MapState>({ status: "idle" });
  const [attempt, setAttempt] = useState(0);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const introduced = useRef(false);

  useEffect(() => {
    if (!open || state.status === "ready") {
      return;
    }
    setState({ status: "loading" });
    Promise.all([loadIndex(), loadMap()]).then(
      ([locations, data]) => setState({ status: "ready", locations, data }),
      (error: unknown) =>
        setState({
          status: "error",
          message: errorMessage(error, "The map didn't load."),
        }),
    );
    // Runs once per opening or retry; the status change it causes must not rerun it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, attempt]);

  const locations = state.status === "ready" ? state.locations : null;
  const cities = useMemo(() => (locations ? toMapCities(locations) : []), [locations]);
  const dated = useMemo(() => cities.filter((city) => city.season !== null), [cities]);
  const map = useMemo(
    () => (state.status === "ready" ? new CanadaMap(state.data, cities) : null),
    [state, cities],
  );

  // The URL holds the region and, on first load, the city: /explore?region=on&data_id=...
  const region = regionById(params.get("region"));
  const linkedId = params.get("data_id");
  const placeId = place?.dataId ?? null;
  const selected = useMemo(
    () => locations?.find((entry) => entry.id === placeId) ?? null,
    [locations, placeId],
  );
  const season = useMemo(
    () => (selected ? makeSeason(selected.summer_day, selected.winter_day) : null),
    [selected],
  );

  const selectEntry = (entry: IndexEntry) => {
    setPlace(placeFromLocation(toSearchLocation(entry)));
  };

  useEffect(() => {
    const linked = locations?.find((entry) => entry.id === linkedId);
    if (open && linked && !placeId) {
      setPlace(placeFromLocation(toSearchLocation(linked)));
    }
  }, [open, locations, linkedId, placeId, setPlace]);

  // Keep the link shareable, and follow a search to a city outside the zoomed region.
  useEffect(() => {
    if (!open || !selected) {
      return;
    }
    const next = new URLSearchParams(params);
    next.set("data_id", selected.id);
    if (region.provinces && !region.provinces.includes(selected.province)) {
      next.set("region", regionOfProvince(selected.province).id);
    }
    if (next.toString() !== params.toString()) {
      setParams(next, { replace: true });
    }
    // Only a new selection should move the region, not the visitor changing it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, selected]);

  useEffect(() => map?.setRegion(region), [map, region]);

  useEffect(() => {
    if (!map) {
      return;
    }
    map.setSelected(
      selected ? (toMapCities([{ ...selected, postal_code: null }])[0] ?? null) : null,
    );
  }, [map, selected]);

  useEffect(() => {
    if (!open) {
      return;
    }
    document.title = "Explore Canada | TireSwap";
    const seasons = dated.flatMap((city) => (city.season ? [city.season] : []));
    const typical: Season = {
      summer: median(seasons.map((s) => s.summer)) ?? TYPICAL_SEASON.summer,
      winter: median(seasons.map((s) => s.winter)) ?? TYPICAL_SEASON.winter,
    };
    wheel.setSubject({
      season: season ?? typical,
      named: season !== null,
      flags: [],
      sidewall: "",
    });
  }, [open, wheel, season, dated]);

  // The first time the map opens, roll ahead to the next swap so it shows what it does.
  useEffect(() => {
    if (!open || !map || introduced.current) {
      return undefined;
    }
    const timer = window.setTimeout(() => {
      introduced.current = true;
      const target = season ? nextSwap(season, wheel.today) : 130;
      wheel.spinTo(target, { forward: true, milliseconds: 3600 });
    }, 750);
    return () => window.clearTimeout(timer);
    // Picking a city must not replay it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, map, wheel]);

  useEffect(
    () =>
      wheel.onFrame((time, seconds) => {
        if (map && canvasRef.current) {
          const current = wheel.getSnapshot().day;
          map.draw(canvasRef.current, current, time, seconds, wheel.reducedMotion);
        }
      }),
    [wheel, map],
  );

  const cityUnder = (event: MouseEvent) =>
    map && canvasRef.current
      ? map.cityAt(canvasRef.current, event.clientX, event.clientY)
      : null;

  const spinTo = (target: number) => {
    introduced.current = true;
    wheel.spinTo(target);
  };
  const togglePlay = () => {
    introduced.current = true;
    wheel.setPlaying(!playing);
  };

  const onSummers = dated.filter((c) => c.season && isSummer(day, c.season)).length;
  const total = dated.length.toLocaleString("en-CA");
  const countLine =
    dated.length === 0
      ? ""
      : onSummers === 0
        ? `All ${total} cities are on winter tires`
        : onSummers === dated.length
          ? `All ${total} cities are on summer tires`
          : `${onSummers.toLocaleString("en-CA")} of ${total} cities are on summer tires`;

  const swapping = dated.flatMap((city) => {
    const tires = swappingTo(city.season, day);
    return tires ? [{ city, tires }] : [];
  });
  const shown = swapping.slice(
    0,
    swapping.length > WEEK_ROWS ? WEEK_ROWS - 1 : WEEK_ROWS,
  );

  const playIcon = (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <path d={playing ? "M2 1h5v16H2zM11 1h5v16h-5z" : "M3 1l14 8-14 8z"} />
    </svg>
  );
  const playLabel = playing ? "Pause" : "Play the year";
  const selectedPlace = selected ? placeFromLocation(toSearchLocation(selected)) : null;

  return (
    <section
      className={`explore${open ? " is-open" : ""}`}
      aria-label="Explore Canada"
      aria-hidden={!open}
    >
      <div className="explore-read">
        <div className="explore-date">
          <div>
            {open ? <h1>{formatDay(day)}</h1> : null}
            <p>{countLine}</p>
          </div>
          <button
            type="button"
            className="play-small"
            aria-label={playLabel}
            onClick={togglePlay}
          >
            {playIcon}
          </button>
        </div>
        <button type="button" className="play" onClick={togglePlay}>
          {playIcon}
          {playLabel}
        </button>
        <div className="week">
          <h2>Swapping this week</h2>
          <ul>
            {shown.map(({ city, tires }) => (
              <li key={city.id}>
                <span className={`swatch swatch-${tires}`} aria-hidden="true" />
                {city.name}
              </li>
            ))}
            {swapping.length === 0 && <li className="indent">Nobody</li>}
            {swapping.length > shown.length && (
              <li className="indent">
                and {(swapping.length - shown.length).toLocaleString("en-CA")} more
              </li>
            )}
          </ul>
        </div>
        <div className="legend">
          <p>
            <span className="ramp ramp-winter" aria-hidden="true" />
            Winter tires
          </p>
          <p>
            <span className="ramp ramp-summer" aria-hidden="true" />
            Summer tires
          </p>
          <p className="hint">Paler tiles swap sooner.</p>
        </div>
        <Link className="explore-privacy" to="/privacy">
          Privacy
        </Link>
      </div>

      <div className="explore-map">
        <canvas
          ref={canvasRef}
          role="img"
          aria-label="Map of Canada showing which areas are on winter or summer tires on the chosen date. Use the city search to pick a city."
          onClick={(event) => {
            const city = cityUnder(event);
            const entry = locations?.find((candidate) => candidate.id === city?.id);
            if (entry) {
              introduced.current = true;
              selectEntry(entry);
            }
          }}
          onPointerMove={(event) => map?.setHovered(cityUnder(event))}
          onPointerLeave={() => map?.setHovered(null)}
        />
        {(state.status === "loading" || state.status === "idle") && (
          <p className="map-message">Loading the map...</p>
        )}
        {state.status === "error" && (
          <p className="map-message" role="alert">
            {state.message}
            <button type="button" onClick={() => setAttempt(attempt + 1)}>
              Try again
            </button>
          </p>
        )}
      </div>

      <div className="explore-city">
        {selected && selectedPlace ? (
          <div className="city-card">
            <h2>
              {selected.postal_code && `${selected.postal_code}, `}
              {cityOf(selectedPlace)}
            </h2>
            <div className="city-dates">
              {(["summer", "winter"] as const).map((tires) => {
                const target =
                  tires === "summer" ? selected.summer_day : selected.winter_day;
                return (
                  <button
                    key={tires}
                    type="button"
                    className={`city-date city-date-${tires}`}
                    disabled={target === null}
                    onClick={() => target !== null && spinTo(target)}
                  >
                    <span>{tires === "summer" ? "Summers on" : "Winters on"}</span>
                    <strong>{target === null ? "No date" : formatDay(target)}</strong>
                  </button>
                );
              })}
            </div>
            <Link className="city-open" to={resultsPath(selectedPlace)}>
              See the tire
            </Link>
          </div>
        ) : (
          <p className="city-prompt">
            Pick a dot to see that city. Spin the tire to change the date.
          </p>
        )}
      </div>

      <div className="explore-regions" role="group" aria-label="Zoom to a region">
        {REGIONS.map((option) => (
          <button
            key={option.id}
            type="button"
            aria-pressed={option.id === region.id}
            onClick={() => {
              const next = new URLSearchParams(params);
              if (option.provinces) {
                next.set("region", option.id);
              } else {
                next.delete("region");
              }
              setParams(next, { replace: true });
            }}
          >
            {option.name}
          </button>
        ))}
      </div>
    </section>
  );
};

export default ExplorePanel;
