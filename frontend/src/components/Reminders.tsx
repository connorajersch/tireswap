import { useEffect, useState } from "react";
import EmailReminders from "./EmailReminders";
import { type SwapEvent, downloadIcs, googleCalendarUrl } from "../lib/calendar";
import { type Season, daysUntil, formatDay, nextDate } from "../lib/dates";
import { trackEvent } from "../lib/analytics";

type RemindersProps = {
  season: Season;
  city: string;
  cityId: string;
  province: string;
  today: number;
  onClose: () => void;
};

const Reminders = ({
  season,
  city,
  cityId,
  province,
  today,
  onClose,
}: RemindersProps) => {
  const now = new Date();
  const [tab, setTab] = useState<"calendar" | "email">("email");
  useEffect(() => {
    if (tab === "email") {
      trackEvent("email_reminder_open", { city_id: cityId, province });
    }
  }, [tab, cityId, province]);
  const events: SwapEvent[] = [
    { tires: "summer" as const, day: season.summer },
    { tires: "winter" as const, day: season.winter },
  ].sort((a, b) => daysUntil(today, a.day) - daysUntil(today, b.day));

  return (
    <section className="reminders" aria-label="Reminders">
      <header>
        <h2>{tab === "calendar" ? "Put it in your calendar" : "Email me these dates"}</h2>
        <button type="button" aria-label="Close reminders" onClick={onClose}>
          <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
            <path d="M3 3l14 14M17 3L3 17" />
          </svg>
        </button>
      </header>
      <div className="reminder-tabs" role="tablist" aria-label="Reminder method">
        <button
          type="button"
          role="tab"
          id="reminder-tab-email"
          aria-selected={tab === "email"}
          aria-controls="reminder-panel-email"
          onClick={() => setTab("email")}
        >
          Email
        </button>
        <button
          type="button"
          role="tab"
          id="reminder-tab-calendar"
          aria-selected={tab === "calendar"}
          aria-controls="reminder-panel-calendar"
          onClick={() => setTab("calendar")}
        >
          Calendar
        </button>
      </div>
      {tab === "calendar" ? (
        <div
          id="reminder-panel-calendar"
          role="tabpanel"
          aria-labelledby="reminder-tab-calendar"
        >
          <ul>
            {events.map((event) => (
              <li key={event.tires}>
                <span className={`swatch swatch-${event.tires}`} aria-hidden="true" />
                <span>
                  {event.tires === "summer" ? "Summers" : "Winters"} on{" "}
                  {formatDay(event.day)}, {nextDate(event.day, now).getFullYear()}
                </span>
                <a
                  href={googleCalendarUrl(event, city, now)}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() =>
                    trackEvent("calendar_export", {
                      city_id: cityId,
                      province,
                      method: "google",
                    })
                  }
                >
                  Google Calendar
                </a>
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="download"
            onClick={() => {
              trackEvent("calendar_export", {
                city_id: cityId,
                province,
                method: "ics",
              });
              downloadIcs(events, city, now);
            }}
          >
            Download both (.ics)
          </button>
          <p>
            For Apple Calendar or Outlook. Alerts you two weeks ahead, in time to book a
            shop.
          </p>
        </div>
      ) : (
        <div
          id="reminder-panel-email"
          role="tabpanel"
          aria-labelledby="reminder-tab-email"
        >
          <EmailReminders
            city={city}
            cityId={cityId}
            province={province}
            springDay={season.summer}
            fallDay={season.winter}
            now={now}
          />
        </div>
      )}
    </section>
  );
};

export default Reminders;
