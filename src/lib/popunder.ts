import { config } from "../config";
import { track } from "./analytics";
import { logger } from "./logger";

const POPUNDER_SCRIPT_MARKER = "data-streamly-popunder";
const BLOCKED_SCRIPT_ATTRS = new Set(["src", "type", "integrity", "nonce"]);

export interface PopunderOptions {
  enabled?: boolean;
  scriptUrl?: string;
  scriptAttrs?: string | Record<string, string>;
  targetUrl?: string;
}

/** Validates that a URL resolves to http: or https: (blocks javascript:, data:, etc.). */
export function resolveSafeHttpUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const base = typeof window !== "undefined" ? window.location.origin : "https://localhost";
    const parsed = new URL(trimmed, base);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return parsed.href;
  } catch {
    return null;
  }
}

/** Parses optional JSON or object attributes for the injected ad network script tag. */
export function parseScriptAttributes(
  raw?: string | Record<string, string>
): Record<string, string> {
  if (!raw) return {};

  let parsed: unknown = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return {};
    try {
      parsed = JSON.parse(trimmed);
    } catch (error) {
      logger.warn("Invalid VITE_POPUNDER_SCRIPT_ATTRS JSON", {
        error: error instanceof Error ? error.message : String(error),
      });
      return {};
    }
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};

  const safeAttrs: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed)) {
    const normalizedKey = key.trim().toLowerCase();
    if (
      !normalizedKey ||
      normalizedKey.startsWith("on") ||
      BLOCKED_SCRIPT_ATTRS.has(normalizedKey) ||
      !/^[a-z][a-z0-9-]*$/.test(normalizedKey)
    ) {
      continue;
    }
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      safeAttrs[normalizedKey] = String(value);
    }
  }

  return safeAttrs;
}

function injectPopunderScript(
  scriptUrl: string,
  attrs: Record<string, string>
): HTMLScriptElement | null {
  const existing = document.querySelector<HTMLScriptElement>(
    `script[${POPUNDER_SCRIPT_MARKER}="true"]`
  );
  if (existing) return existing;

  const script = document.createElement("script");
  script.src = scriptUrl;
  script.async = true;
  script.referrerPolicy = "no-referrer-when-downgrade";
  script.setAttribute(POPUNDER_SCRIPT_MARKER, "true");

  for (const [key, value] of Object.entries(attrs)) {
    script.setAttribute(key, value);
  }

  script.onerror = () => {
    logger.warn("Popunder ad script failed to load", { src: scriptUrl });
  };

  const container = document.head ?? document.body ?? document.documentElement;
  container.appendChild(script);
  return script;
}

function openPopunderWindow(targetUrl: string): Window | null {
  const popup = window.open(targetUrl, "_blank", "noopener,noreferrer");
  if (popup) {
    try {
      popup.blur();
      window.focus();
    } catch {
      // Modern browsers may restrict focus changes across tabs or windows.
    }
  }
  return popup;
}

/**
 * Registers a global first-click popunder trigger that runs once per page load.
 * Loads the configured ad network script and/or opens a direct popunder URL
 * without interfering with the user's normal click action.
 */
export function initPopunder(options?: PopunderOptions): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return () => {};
  }

  const enabled = options?.enabled ?? config.enablePopunder;
  if (!enabled) return () => {};

  const rawScriptUrl = options?.scriptUrl ?? config.popunderScriptUrl;
  const rawTargetUrl = options?.targetUrl ?? config.popunderUrl;
  const rawScriptAttrs = options?.scriptAttrs ?? config.popunderScriptAttrs;

  const validScriptUrl = resolveSafeHttpUrl(rawScriptUrl);
  const validTargetUrl = resolveSafeHttpUrl(rawTargetUrl);

  if (rawScriptUrl.trim() && !validScriptUrl) {
    logger.warn("Ignoring unsafe or invalid popunder script URL");
  }
  if (rawTargetUrl.trim() && !validTargetUrl) {
    logger.warn("Ignoring unsafe or invalid popunder target URL");
  }

  if (!validScriptUrl && !validTargetUrl) return () => {};

  const attrs = parseScriptAttributes(rawScriptAttrs);
  let triggered = false;

  const handleFirstClick = (event: MouseEvent) => {
    if (triggered) return;
    if (typeof event.button === "number" && event.button !== 0) return;

    triggered = true;
    document.removeEventListener("click", handleFirstClick, true);

    if (validTargetUrl) {
      openPopunderWindow(validTargetUrl);
    }

    if (validScriptUrl) {
      injectPopunderScript(validScriptUrl, attrs);
    }

    track("popunder_triggered", {
      hasScript: Boolean(validScriptUrl),
      hasUrl: Boolean(validTargetUrl),
    });
  };

  document.addEventListener("click", handleFirstClick, true);

  return () => {
    document.removeEventListener("click", handleFirstClick, true);
  };
}
