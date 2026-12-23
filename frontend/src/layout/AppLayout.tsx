import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { dataMode } from "../api/client";
import AppFooter from "../components/AppFooter";
import ExplorePanel from "../components/ExplorePanel";
import SearchBox from "../components/SearchBox";
import SoundButton from "../components/SoundButton";
import { pathKind } from "../lib/cityPages";
import { formatDay } from "../lib/dates";
import { type Place, placeFromLocation, resultsPath } from "../lib/place";
import { WheelEngine, type WheelPage } from "../lib/wheel";
import { ShellContext, useWheelState } from "../lib/wheelContext";

/** The map reads the precomputed bundle, which only the static build ships. */
const exploreEnabled = dataMode === "static";

const pageFor = (pathname: string): WheelPage => {
  if (pathname === "/results" || pathKind(pathname) === "city") {
    return "swap";
  }
  return pathname === "/explore" ? "explore" : "landing";
};

/** Keyboard and screen reader control for the tire; the canvas itself is decorative. */
const DaySlider = ({ wheel }: { wheel: WheelEngine }) => {
  const id = useId();
  const { day } = useWheelState();
  return (
    <>
      <label className="sr-only" htmlFor={id}>
        Day of the year
      </label>
      <input
        id={id}
        className="sr-only day-slider"
        type="range"
        min={1}
        max={365}
        value={day}
        aria-valuetext={formatDay(day)}
        onChange={(event) => wheel.setDay(Number(event.target.value))}
      />
      <div className="day-slider-focus" aria-hidden="true" />
    </>
  );
};

const WheelCanvas = ({ wheel }: { wheel: WheelEngine }) => {
  const ref = useRef<HTMLCanvasElement>(null);
  const { dragging } = useWheelState();
  useEffect(() => (ref.current ? wheel.attach(ref.current) : undefined), [wheel]);
  return (
    <canvas
      ref={ref}
      className={`wheel${dragging ? " is-dragging" : ""}`}
      aria-hidden="true"
    />
  );
};

const AppLayout = () => {
  const { pathname, key } = useLocation();
  const navigate = useNavigate();
  const page = pageFor(pathname);
  const privacy = pathname === "/privacy";
  const update = pathname === "/update";
  const business = /^\/business\/?$/.test(pathname);
  const province = pathKind(pathname) === "province";
  // React Router uses this key until the first navigation inside the app.
  const firstLoad = key === "default";
  const [wheel] = useState(() => new WheelEngine());
  const [place, setPlace] = useState<Place | null>(null);
  const shell = useMemo(() => ({ wheel, place, setPlace }), [wheel, place]);

  useEffect(() => {
    wheel.setPage(page);
    window.scrollTo(0, 0);
  }, [wheel, page, pathname]);

  const explorePath = place?.dataId
    ? `/explore?${new URLSearchParams({ data_id: place.dataId }).toString()}`
    : "/explore";

  return (
    <ShellContext.Provider value={shell}>
      <div
        className={`app page-${page}${privacy ? " page-privacy" : ""}${update ? " page-update" : ""}${province ? " page-province" : ""}${business ? " page-business" : ""}${firstLoad ? " is-first-load" : ""}`}
      >
        <div className="stage">
          <WheelCanvas wheel={wheel} />
          <DaySlider wheel={wheel} />
        </div>

        <header className="app-header">
          <Link
            className="brand"
            to="/"
            onClick={() => setPlace(null)}
            aria-label="TireSwap, start over"
          >
            TireSwap
          </Link>
          <nav className="app-nav">
            <NavLink
              to={place ? resultsPath(place) : "/"}
              className={
                page === "explore" || privacy || update || province || business
                  ? ""
                  : "is-current"
              }
              end
            >
              My swap
            </NavLink>
            {exploreEnabled && (
              <NavLink
                to={explorePath}
                className={page === "explore" ? "is-current" : ""}
              >
                Explore Canada
              </NavLink>
            )}
          </nav>
          {(page !== "landing" || province) && (
            <SearchBox
              variant="header"
              onPick={(location) => {
                const next = placeFromLocation(location);
                if (page === "explore" && next.dataId) {
                  setPlace(next);
                } else {
                  navigate(resultsPath(next));
                }
              }}
            />
          )}
          <SoundButton ratchet={wheel.ratchet} />
        </header>

        <main>
          {exploreEnabled && <ExplorePanel open={page === "explore"} />}
          <Outlet />
        </main>
        <AppFooter />
      </div>
    </ShellContext.Provider>
  );
};

export default AppLayout;
