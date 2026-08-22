import { track } from "./analytics";
import { logger } from "./logger";

type LayoutShiftEntry = PerformanceEntry & {
  value: number;
  hadRecentInput: boolean;
};

type EventTimingEntry = PerformanceEntry & {
  interactionId?: number;
  processingStart: number;
  startTime: number;
};

type NavigationTimingEntry = PerformanceNavigationTiming & {
  activationStart?: number;
};

const rounded = (value: number) => Math.round(value * 100) / 100;

export function metricRating(name: "lcp" | "cls" | "inp" | "ttfb", value: number) {
  if (name === "cls") return value <= 0.1 ? "good" : value <= 0.25 ? "needs-improvement" : "poor";
  if (name === "lcp") return value <= 2500 ? "good" : value <= 4000 ? "needs-improvement" : "poor";
  if (name === "inp") return value <= 200 ? "good" : value <= 500 ? "needs-improvement" : "poor";
  return value <= 800 ? "good" : value <= 1800 ? "needs-improvement" : "poor";
}

const connectionProps = () => {
  const connection = (
    navigator as Navigator & {
      connection?: { effectiveType?: string; saveData?: boolean; downlink?: number };
    }
  ).connection;
  return connection
    ? {
        effectiveType: connection.effectiveType,
        saveData: connection.saveData,
        downlink: connection.downlink,
      }
    : {};
};

const sendMetric = (name: "lcp" | "cls" | "inp" | "ttfb", value: number) => {
  track(`perf_${name}`, {
    value: rounded(value),
    rating: metricRating(name, value),
    ...connectionProps(),
  });
};

function observe(type: string, callback: PerformanceObserverCallback) {
  if (!("PerformanceObserver" in window)) return null;
  try {
    const observer = new PerformanceObserver(callback);
    observer.observe({ type, buffered: true });
    return observer;
  } catch (error) {
    if (import.meta.env.DEV) logger.debug(`PerformanceObserver unsupported: ${type}`, error);
    return null;
  }
}

export function initPerformanceMonitoring() {
  if (typeof window === "undefined") return;

  let lcp = 0;
  let cls = 0;
  let inp = 0;
  const observers: PerformanceObserver[] = [];

  const lcpObserver = observe("largest-contentful-paint", (list) => {
    const entries = list.getEntries();
    const latest = entries[entries.length - 1];
    if (latest) lcp = latest.startTime;
  });
  if (lcpObserver) observers.push(lcpObserver);

  const clsObserver = observe("layout-shift", (list) => {
    for (const entry of list.getEntries() as LayoutShiftEntry[]) {
      if (!entry.hadRecentInput) cls += entry.value;
    }
  });
  if (clsObserver) observers.push(clsObserver);

  const inpObserver = observe("event", (list) => {
    for (const entry of list.getEntries() as EventTimingEntry[]) {
      if (entry.interactionId) inp = Math.max(inp, entry.processingStart - entry.startTime);
    }
  });
  if (inpObserver) observers.push(inpObserver);

  const reportNavigation = () => {
    const navigation = performance.getEntriesByType("navigation")[0] as
      NavigationTimingEntry | undefined;
    if (!navigation) return;
    sendMetric("ttfb", navigation.responseStart - navigation.requestStart);
    track("perf_navigation", {
      domContentLoaded: rounded(navigation.domContentLoadedEventEnd - navigation.startTime),
      load: rounded(navigation.loadEventEnd - navigation.startTime),
      transferSize: navigation.transferSize,
      encodedBodySize: navigation.encodedBodySize,
      type: navigation.type,
      ...connectionProps(),
    });
  };

  const reportFinalVitals = () => {
    if (lcp) sendMetric("lcp", lcp);
    sendMetric("cls", cls);
    if (inp) sendMetric("inp", inp);
    observers.forEach((observer) => observer.disconnect());
  };

  window.addEventListener("load", () => window.setTimeout(reportNavigation, 0), { once: true });
  window.addEventListener("pagehide", reportFinalVitals, { once: true });
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.visibilityState === "hidden") reportFinalVitals();
    },
    { once: true }
  );
}
