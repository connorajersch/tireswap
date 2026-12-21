import { type FormEvent, useEffect, useRef, useState } from "react";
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
  kind: "sent" | "error";
  message: string;
};

type TurnstileRenderOptions = {
  sitekey: string;
  callback: (token: string) => void;
  "expired-callback": () => void;
  "error-callback": () => void;
  theme?: "auto" | "light" | "dark";
};

type TurnstileApi = {
  render: (container: HTMLElement, options: TurnstileRenderOptions) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId?: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const REMINDERS_ENDPOINT =
  import.meta.env.VITE_REMINDERS_ENDPOINT || "https://api.tireswap.app/subscribe";

const TURNSTILE_SITE_KEY = (
  import.meta.env as unknown as Record<string, string | undefined>
).VITE_TURNSTILE_SITE_KEY;
const TURNSTILE_SCRIPT_URL =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

let turnstileScriptPromise: Promise<TurnstileApi> | null = null;

const loadTurnstile = (): Promise<TurnstileApi> => {
  if (window.turnstile) {
    return Promise.resolve(window.turnstile);
  }
  if (!turnstileScriptPromise) {
    turnstileScriptPromise = new Promise<TurnstileApi>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = TURNSTILE_SCRIPT_URL;
      script.async = true;
      script.defer = true;
      script.onload = () => {
        if (window.turnstile) {
          resolve(window.turnstile);
        } else {
          reject(new Error("turnstile_unavailable"));
        }
      };
      script.onerror = () => reject(new Error("turnstile_load_failed"));
      document.head.appendChild(script);
    }).catch((error) => {
      turnstileScriptPromise = null;
      throw error;
    });
  }
  return turnstileScriptPromise;
};

const EmailReminders = ({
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
  const [turnstileToken, setTurnstileToken] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const widgetContainerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);

  const springDate = isoDate(springDay, now);
  const fallDate = isoDate(fallDay, now);
  const provinceName = province === "unknown" ? "" : province;
  const showForm = !(result && result.kind !== "error");

  useEffect(() => {
    if (!TURNSTILE_SITE_KEY || !showForm) {
      return;
    }
    let cancelled = false;
    loadTurnstile()
      .then((turnstile) => {
        if (cancelled || !widgetContainerRef.current || widgetIdRef.current) {
          return;
        }
        widgetIdRef.current = turnstile.render(widgetContainerRef.current, {
          sitekey: TURNSTILE_SITE_KEY,
          callback: (token) => setTurnstileToken(token),
          "expired-callback": () => setTurnstileToken(""),
          "error-callback": () => setTurnstileToken(""),
        });
      })
      .catch(() => {
        if (!cancelled) {
          setResult({
            kind: "error",
            message:
              "We couldn't load the verification check. Please refresh and try again.",
          });
        }
      });
    return () => {
      cancelled = true;
      if (widgetIdRef.current && window.turnstile) {
        window.turnstile.remove(widgetIdRef.current);
      }
      widgetIdRef.current = null;
    };
  }, [showForm]);

  const resetTurnstile = () => {
    setTurnstileToken("");
    if (widgetIdRef.current && window.turnstile) {
      window.turnstile.reset(widgetIdRef.current);
    }
  };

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
    if (TURNSTILE_SITE_KEY && !turnstileToken) {
      setResult({ kind: "error", message: "Please complete the verification check." });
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
          city_id: cityId,
          springDate: spring ? springDate : null,
          fallDate: fall ? fallDate : null,
          consent,
          newsOffers,
          source: "results",
          website,
          turnstileToken,
        }),
      });
      const data = (await response.json().catch(() => null)) as {
        state?: string;
        error?: string;
      } | null;

      if (!response.ok) {
        if (data?.error === "invalid_email") {
          setResult({ kind: "error", message: "Enter a valid email address." });
        } else if (data?.error === "invalid_city") {
          setResult({
            kind: "error",
            message: "We couldn't find that location. Please pick a city and try again.",
          });
        } else if (data?.error === "rate_limited") {
          setResult({
            kind: "error",
            message: "Too many attempts. Please wait a few minutes and try again.",
          });
        } else if (data?.error === "turnstile_failed") {
          setResult({
            kind: "error",
            message: "Verification failed. Please complete the check and try again.",
          });
        } else {
          setResult({
            kind: "error",
            message: "We couldn't send that right now. Please try again.",
          });
        }
        resetTurnstile();
        return;
      }

      const state = data?.state;
      setResult({
        kind: "sent",
        message: `If ${email.trim()} isn't subscribed yet, we sent a confirmation link to it. If you already get TireSwap reminders, your city and dates were left unchanged. Use the "Update your reminder" link in your latest reminder email to change them.`,
      });

      trackEvent("email_reminder_submit", {
        city_id: cityId,
        province: provinceName,
        spring,
        fall,
        state: state ?? "confirmation_sent",
      });
    } catch {
      setResult({
        kind: "error",
        message: "We couldn't reach the reminder service. Please try again.",
      });
      resetTurnstile();
    } finally {
      setSubmitting(false);
    }
  };

  if (result && result.kind !== "error") {
    return (
      <div className="email-reminders">
        <div className={`email-result email-result-${result.kind}`} role="status">
          <strong>Check your inbox</strong>
          <p>{result.message}</p>
        </div>
        <button
          type="button"
          className="email-again"
          onClick={() => {
            setResult(null);
            setConsent(false);
            setTurnstileToken("");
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
        We&apos;ll send one reminder about two weeks before each swap you choose. Confirm
        by email first; unsubscribe anytime.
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

        {TURNSTILE_SITE_KEY ? (
          <div className="email-turnstile" ref={widgetContainerRef} />
        ) : null}

        {result?.kind === "error" && (
          <p className="email-error" role="alert">
            {result.message}
          </p>
        )}

        <p className="email-note">
          New addresses get a confirmation email first. If you&apos;re already subscribed,
          use the update link in your reminder email to change your city or dates.
        </p>

        <button type="submit" className="email-submit" disabled={submitting}>
          {submitting ? "Sending..." : "Email me these dates"}
        </button>
      </form>
    </div>
  );
};

export default EmailReminders;
