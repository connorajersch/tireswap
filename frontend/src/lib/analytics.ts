type Primitive = string | number | boolean;

export type AnalyticsEventName =
  | "results_view"
  | "reminder_open"
  | "calendar_export"
  | "why_dates_open"
  | "email_reminder_open"
  | "email_reminder_submit"
  | "sponsor_view"
  | "sponsor_click";

type AnalyticsPayload = Record<string, Primitive>;

type QueuedEvent = {
  name: AnalyticsEventName;
  data: AnalyticsPayload;
};

const SCRIPT_ID = "tireswap-analytics";
const QUEUE_LIMIT = 50;
export const DEFAULT_WEBSITE_ID = "8d6566ef-6f85-4825-b7f2-809f141f45b0";
const DEFAULT_DOMAIN = "tireswap.app";

let enabled = false;
let loaded = false;
let queue: QueuedEvent[] = [];

declare global {
  interface Window {
    umami?: {
      track: (name: string, data?: AnalyticsPayload) => void;
    };
  }
}

const allowedHosts = (domains: string): string[] =>
  domains
    .split(",")
    .map((domain) => domain.trim())
    .filter(Boolean);

const flush = (): void => {
  if (!window.umami) {
    return;
  }
  loaded = true;
  for (const event of queue) {
    window.umami.track(event.name, event.data);
  }
  queue = [];
};

export const isAnalyticsExcludedPath = (pathname: string): boolean =>
  /(?:^|\/)update\/?$/.test(pathname);

export const initAnalytics = (): void => {
  if (typeof window === "undefined" || !import.meta.env.PROD) {
    return;
  }
  if (isAnalyticsExcludedPath(window.location.pathname)) {
    return;
  }

  const websiteId = import.meta.env.VITE_UMAMI_WEBSITE_ID || DEFAULT_WEBSITE_ID;
  const domains = import.meta.env.VITE_ANALYTICS_DOMAIN || DEFAULT_DOMAIN;
  if (!websiteId || document.getElementById(SCRIPT_ID)) {
    return;
  }
  if (!allowedHosts(domains).includes(window.location.hostname)) {
    return;
  }

  enabled = true;
  const script = document.createElement("script");
  script.id = SCRIPT_ID;
  script.async = true;
  script.src = "https://cloud.umami.is/script.js";
  script.dataset.websiteId = websiteId;
  script.dataset.domains = domains;
  script.dataset.excludeSearch = "true";
  script.dataset.excludeHash = "true";
  script.dataset.doNotTrack = "true";
  script.addEventListener("load", flush, { once: true });
  document.head.appendChild(script);
};

export const trackEvent = (name: AnalyticsEventName, data: AnalyticsPayload): void => {
  if (typeof window === "undefined" || !enabled) {
    return;
  }
  if (window.umami && loaded) {
    window.umami.track(name, data);
    return;
  }
  if (queue.length < QUEUE_LIMIT) {
    queue.push({ name, data });
  }
};
