import { config } from "../config";
import { authStorage } from "./authStorage";
import { logger } from "./logger";

interface AnalyticsPayload {
  event: string;
  props?: Record<string, unknown>;
  sessionId: string;
  page: string;
}

const sessionId = (() => {
  const key = "streamly_analytics_session";
  const existing = sessionStorage.getItem(key);
  if (existing) return existing;
  const next = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  sessionStorage.setItem(key, next);
  return next;
})();

function sendAnalytics(payload: AnalyticsPayload) {
  const body = JSON.stringify(payload);
  const token = authStorage.accessToken();

  if (!token && navigator.sendBeacon) {
    const blob = new Blob([body], { type: "application/json" });
    if (navigator.sendBeacon(config.analyticsUrl, blob)) return;
  }

  void fetch(config.analyticsUrl, {
    method: "POST",
    keepalive: true,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body,
  }).catch((error: unknown) => {
    if (import.meta.env.DEV) logger.debug("analytics delivery failed", error);
  });
}

/** Product analytics shim; calls are first-party collected behind VITE_ENABLE_ANALYTICS. */
export function track(event: string, props?: Record<string, unknown>) {
  if (import.meta.env.DEV) logger.debug(`track:${event}`, props);
  if (!config.enableAnalytics) return;
  sendAnalytics({ event, props, sessionId, page: window.location.pathname });
}

/** Initialises error reporting (Sentry) when a DSN is configured. */
export function initObservability() {
  if (!config.sentryDsn) return;
  import("@sentry/react")
    .then((Sentry) => {
      Sentry.init({ dsn: config.sentryDsn, tracesSampleRate: 0.1 });
      logger.info("error reporting initialised");
    })
    .catch((e: unknown) => logger.warn("error reporting failed to load", e));
}
