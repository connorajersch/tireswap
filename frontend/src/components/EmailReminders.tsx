import { type FormEvent, useState } from "react";
import { trackEvent } from "../lib/analytics";
import { formatDay, isoDate } from "../lib/dates";

type EmailRemindersProps = {
  city: string;
  cityId: string;
  province: string;
  springDay: number;
  fallDay: number;
  now: Date;
};

type Result = {
  kind: "sent" | "updated" | "pending" | "error";
  message: string;
};

const REMINDERS_ENDPOINT =
  import.meta.env.VITE_REMINDERS_ENDPOINT || "https://api.tireswap.app/subscribe";

const EmailReminders = ({
  city,
  cityId,
  province,
  springDay,
  fallDay,
  now,
}: EmailRemindersProps) => {
  const [email, setEmail] = useState("");
  const [spring, setSpring] = useState(true);
  const [fall, setFall] = useState(true);
  const [consent, setConsent] = useState(false);
  const [newsOffers, setNewsOffers] = useState(false);
  const [website, setWebsite] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<Result | null>(null);

  const springDate = isoDate(springDay, now);
  const fallDate = isoDate(fallDay, now);
  const provinceName = province === "unknown" ? "" : province;

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!spring && !fall) {
      setResult({ kind: "error", message: "Choose at least one reminder." });
      return;
    }
    if (!consent) {
      setResult({ kind: "error", message: "Please confirm you want these emails." });
      return;
    }

    setSubmitting(true);
    setResult(null);
    try {
      const response = await fetch(REMINDERS_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: email.trim(),
          city,
          province: provinceName,
          springDate: spring ? springDate : null,
          fallDate: fall ? fallDate : null,
          consent,
          newsOffers,
          source: "results",
          website,
        }),
      });
      const data = (await response.json().catch(() => null)) as {
        state?: string;
        error?: string;
      } | null;

      if (!response.ok) {
        if (data?.error === "invalid_email") {
          setResult({ kind: "error", message: "Enter a valid email address." });
        } else if (data?.error === "rate_limited") {
          setResult({
            kind: "error",
            message: "Too many attempts. Please wait a few minutes and try again.",
          });
        } else {
          setResult({
            kind: "error",
            message: "We couldn't send that right now. Please try again.",
          });
        }
        return;
      }

      const state = data?.state;
      if (state === "updated") {
        setResult({
          kind: "updated",
          message: "You're already subscribed. We updated your reminder dates.",
        });
      } else if (state === "pending") {
        setResult({
          kind: "pending",
          message: "Check your inbox to confirm your reminders.",
        });
      } else {
        setResult({
          kind: "sent",
          message: `Check your inbox to confirm. We sent a confirmation link to ${email.trim()}.`,
        });
      }

      trackEvent("email_reminder_submit", {
        city_id: cityId,
        province: provinceName,
        spring,
        fall,
        state: state ?? "sent",
      });
    } catch {
      setResult({
        kind: "error",
        message: "We couldn't reach the reminder service. Please try again.",
      });
    } finally {
      setSubmitting(false);
    }
  };

  if (result && result.kind !== "error") {
    return (
      <div className="email-reminders">
        <div className={`email-result email-result-${result.kind}`} role="status">
          <strong>
            {result.kind === "updated" ? "Reminders updated" : "One more step"}
          </strong>
          <p>{result.message}</p>
        </div>
        <button
          type="button"
          className="email-again"
          onClick={() => {
            setResult(null);
            setConsent(false);
          }}
        >
          Use a different email
        </button>
      </div>
    );
  }

  return (
    <div className="email-reminders">
      <p className="email-intro">
        We&apos;ll send one reminder about two weeks before each swap you choose. Confirm by
        email first; unsubscribe anytime.
      </p>
      <form onSubmit={onSubmit}>
        <label className="email-field" htmlFor="reminder-email">
          Email
          <input
            id="reminder-email"
            name="email"
            type="email"
            autoComplete="email"
            inputMode="email"
            placeholder="you@example.com"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            required
            disabled={submitting}
          />
        </label>

        <fieldset className="email-seasons">
          <legend>Remind me before</legend>
          <label className="email-check">
            <input
              type="checkbox"
              checked={spring}
              onChange={(event) => setSpring(event.target.checked)}
              disabled={submitting}
            />
            <span>
              Spring: switch to summers on <strong>{formatDay(springDay)}</strong>
            </span>
          </label>
          <label className="email-check">
            <input
              type="checkbox"
              checked={fall}
              onChange={(event) => setFall(event.target.checked)}
              disabled={submitting}
            />
            <span>
              Fall: switch to winters on <strong>{formatDay(fallDay)}</strong>
            </span>
          </label>
        </fieldset>

        <label className="email-check email-consent">
          <input
            type="checkbox"
            checked={consent}
            onChange={(event) => setConsent(event.target.checked)}
            required
            disabled={submitting}
          />
          <span>
            Email me these reminders. I understand I&apos;ll get at most two emails a year
            and can unsubscribe at any time. See the{" "}
            <a href="/privacy" target="_blank" rel="noopener noreferrer">
              privacy policy
            </a>
            .
          </span>
        </label>

        <label className="email-check email-news">
          <input
            type="checkbox"
            checked={newsOffers}
            onChange={(event) => setNewsOffers(event.target.checked)}
            disabled={submitting}
          />
          <span>Also send me occasional TireSwap news and offers.</span>
        </label>

        <div className="email-honeypot" aria-hidden="true">
          <label>
            Website
            <input
              type="text"
              tabIndex={-1}
              autoComplete="off"
              value={website}
              onChange={(event) => setWebsite(event.target.value)}
            />
          </label>
        </div>

        {result?.kind === "error" && (
          <p className="email-error" role="alert">
            {result.message}
          </p>
        )}

        <p className="email-note">
          We&apos;ll send a confirmation email first. You won&apos;t get reminders until
          you click it.
        </p>

        <button type="submit" className="email-submit" disabled={submitting}>
          {submitting ? "Sending..." : "Email me these dates"}
        </button>
      </form>
    </div>
  );
};

export default EmailReminders;
