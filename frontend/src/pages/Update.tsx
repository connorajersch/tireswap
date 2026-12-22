import { type FormEvent, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { getOptimalDates, type SearchLocation } from "../api/client";
import SearchBox from "../components/SearchBox";
import { isoDate, parseDay } from "../lib/dates";
import { shortCityName } from "../lib/cityPages";
import { parseUpdateToken } from "../lib/updateToken";

const REMINDERS_ENDPOINT =
  import.meta.env.VITE_REMINDERS_ENDPOINT || "https://api.tireswap.app/subscribe";
const API_BASE = REMINDERS_ENDPOINT.replace(/\/+$/, "").replace(/\/subscribe$/, "");
const UPDATE_LOOKUP_ENDPOINT = `${API_BASE}/update/lookup`;
const UPDATE_SAVE_ENDPOINT = `${API_BASE}/update`;

type Subscriber = {
  email: string;
  city: string;
  province: string;
  cityId: string | null;
  springDate: string | null;
  fallDate: string | null;
};

const locationLabel = (location: SearchLocation): string =>
  [shortCityName(location.city ?? ""), location.province].filter(Boolean).join(", ") ||
  location.postal_code ||
  `${location.lat.toFixed(4)}, ${location.lon.toFixed(4)}`;

const linkErrorMessage = (error?: string): string => {
  if (error === "not_subscribed") {
    return "This address is not currently subscribed to reminders. The signup form will not reactivate an unsubscribed address; email privacy@tireswap.app if you want to subscribe again.";
  }
  if (error === "subscriber_not_found") {
    return "We couldn't find a reminder subscription for this link. It may have been deleted.";
  }
  if (error === "rate_limited") {
    return "Too many attempts. Please wait a few minutes and try again.";
  }
  return "This update link isn't valid. Open the link from your latest TireSwap reminder email, or contact hello@tireswap.app for help.";
};

const Update = () => {
  const [token] = useState(() =>
    typeof window === "undefined" ? "" : parseUpdateToken(window.location.hash),
  );
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [subscriber, setSubscriber] = useState<Subscriber | null>(null);
  const [cityId, setCityId] = useState("");
  const [cityLabel, setCityLabel] = useState("");
  const [springDate, setSpringDate] = useState("");
  const [fallDate, setFallDate] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [saved, setSaved] = useState(false);
  const [datesLoading, setDatesLoading] = useState(false);
  const dateRequest = useRef(0);

  useEffect(() => {
    document.title = "Update reminders | TireSwap";
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || !window.location.hash) {
      return;
    }
    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.pathname}${window.location.search}`,
    );
  }, []);

  useEffect(() => {
    if (!token) {
      setLoading(false);
      setLoadError(linkErrorMessage());
      return;
    }
    let cancelled = false;
    const load = async () => {
      try {
        const response = await fetch(UPDATE_LOOKUP_ENDPOINT, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token }),
        });
        const data = (await response.json().catch(() => null)) as
          (Partial<Subscriber> & { error?: string }) | null;
        if (cancelled) return;
        if (!response.ok || !data?.email) {
          setLoadError(linkErrorMessage(data?.error));
          return;
        }
        const current: Subscriber = {
          email: data.email,
          city: data.city ?? "",
          province: data.province ?? "",
          cityId: data.cityId ?? null,
          springDate: data.springDate ?? null,
          fallDate: data.fallDate ?? null,
        };
        setSubscriber(current);
        setCityId(current.cityId ?? "");
        setCityLabel([current.city, current.province].filter(Boolean).join(", "));
        setSpringDate(current.springDate ?? "");
        setFallDate(current.fallDate ?? "");
      } catch {
        if (!cancelled) {
          setLoadError("We couldn't reach the reminder service. Please try again.");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [token]);

  const onPickCity = async (location: SearchLocation) => {
    const ticket = ++dateRequest.current;
    setCityId(location.data_id ?? "");
    setCityLabel(locationLabel(location));
    setSaveError("");
    if (!location.data_id) {
      return;
    }
    setDatesLoading(true);
    try {
      const data = await getOptimalDates(location.lat, location.lon, {
        dataId: location.data_id,
      });
      if (ticket !== dateRequest.current) {
        return;
      }
      const springDay = parseDay(data.switch_to_summer);
      const fallDay = parseDay(data.switch_to_winter);
      const now = new Date();
      if (springDay != null) {
        setSpringDate((previous) => (previous ? isoDate(springDay, now) : previous));
      }
      if (fallDay != null) {
        setFallDate((previous) => (previous ? isoDate(fallDay, now) : previous));
      }
      if (springDay == null || fallDay == null) {
        setSaveError(
          "We don't have both swap dates for that place. Pick a nearby city or adjust the dates yourself.",
        );
      }
    } catch {
      if (ticket === dateRequest.current) {
        setSaveError(
          "We couldn't load the typical dates for that place. Adjust the dates yourself and try again.",
        );
      }
    } finally {
      if (ticket === dateRequest.current) {
        setDatesLoading(false);
      }
    }
  };

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!cityId) {
      setSaveError("Search for and pick your city or postal code from the suggestions.");
      return;
    }
    if (!springDate && !fallDate) {
      setSaveError(
        "Choose at least one reminder date, or leave a date empty to stop that season.",
      );
      return;
    }
    setSaving(true);
    setSaveError("");
    try {
      const response = await fetch(UPDATE_SAVE_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token,
          city_id: cityId,
          springDate: springDate || null,
          fallDate: fallDate || null,
        }),
      });
      const data = (await response.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
      } | null;
      if (!response.ok) {
        if (data?.error === "invalid_token") {
          setSaveError(linkErrorMessage("invalid_token"));
        } else if (data?.error === "invalid_city") {
          setSaveError("Choose a city or postal code from the suggestions.");
        } else if (data?.error === "invalid_date") {
          setSaveError("Enter valid reminder dates within the next 13 months.");
        } else if (data?.error === "no_dates") {
          setSaveError("Choose at least one reminder date.");
        } else if (data?.error === "not_subscribed") {
          setSaveError(linkErrorMessage("not_subscribed"));
        } else if (data?.error === "rate_limited") {
          setSaveError(linkErrorMessage("rate_limited"));
        } else {
          setSaveError("We couldn't save your changes right now. Please try again.");
        }
        return;
      }
      if (subscriber) {
        setSubscriber({
          ...subscriber,
          city: cityLabel,
          cityId,
          springDate: springDate || null,
          fallDate: fallDate || null,
        });
      }
      setSaved(true);
    } catch {
      setSaveError("We couldn't reach the reminder service. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="update-page">
      <div className="update-inner">
        <h1>Update your reminder</h1>

        {loading && <p className="update-intro">Loading your current reminder...</p>}

        {!loading && loadError && (
          <>
            <p className="update-intro" role="alert">
              {loadError}
            </p>
            <p className="update-intro">
              You can also choose a city again on the <Link to="/">home page</Link>.
            </p>
          </>
        )}

        {!loading && subscriber && saved && (
          <div className="email-result email-result-updated" role="status">
            <strong>Reminder updated</strong>
            <p>
              We saved {subscriber.city}
              {subscriber.email ? ` for ${subscriber.email}` : ""}. No need to confirm
              again; the change applies to your next reminder.
            </p>
            <p className="update-home-link">
              <Link to="/">Back to TireSwap</Link>
            </p>
          </div>
        )}

        {!loading && subscriber && !saved && (
          <div className="email-reminders">
            <p className="email-intro">
              Change the city or dates for the reminders sent to{" "}
              <strong>{subscriber.email}</strong>. Updates apply immediately, with no
              confirmation email.
            </p>
            <form onSubmit={onSubmit}>
              <div className="update-city">
                <p className="update-city-current">
                  <strong>City:</strong>{" "}
                  {cityLabel || "Pick your city or postal code below."}
                </p>
                <p className="update-city-hint">
                  To change it, search for your new city or postal code and pick it from
                  the suggestions.
                </p>
                <SearchBox
                  variant="header"
                  onPick={(location) => void onPickCity(location)}
                />
                {datesLoading && (
                  <p className="update-city-hint" role="status">
                    Loading the typical dates for that place...
                  </p>
                )}
              </div>

              <fieldset className="email-seasons">
                <legend>Remind me before</legend>
                <label className="email-field" htmlFor="update-spring">
                  Spring: switch to summers
                  <input
                    id="update-spring"
                    name="springDate"
                    type="date"
                    value={springDate}
                    onChange={(event) => setSpringDate(event.target.value)}
                    disabled={saving}
                  />
                </label>
                <label className="email-field update-fall" htmlFor="update-fall">
                  Fall: switch to winters
                  <input
                    id="update-fall"
                    name="fallDate"
                    type="date"
                    value={fallDate}
                    onChange={(event) => setFallDate(event.target.value)}
                    disabled={saving}
                  />
                </label>
              </fieldset>

              {saveError && (
                <p className="email-error" role="alert">
                  {saveError}
                </p>
              )}

              <p className="email-note">
                Leave a date empty to stop that seasonal reminder. You&apos;ll still get
                at most two reminder emails a year.
              </p>

              <button
                type="submit"
                className="email-submit"
                disabled={saving || datesLoading}
              >
                {saving
                  ? "Saving..."
                  : datesLoading
                    ? "Updating dates..."
                    : "Save reminder changes"}
              </button>
            </form>
          </div>
        )}
      </div>
    </section>
  );
};

export default Update;
