import { config } from "../config";
import { logger } from "./logger";

export type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
};

const isLocalhost = ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);

export function registerServiceWorker() {
  if (!config.enablePwa || !("serviceWorker" in navigator)) return;

  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("/sw.js")
      .then((registration) => {
        logger.info("Service worker registered", { scope: registration.scope });
        registration.addEventListener("updatefound", () => {
          const worker = registration.installing;
          if (!worker) return;
          worker.addEventListener("statechange", () => {
            if (worker.state === "installed" && navigator.serviceWorker.controller) {
              window.dispatchEvent(new CustomEvent("streamly:pwa-update-ready"));
            }
          });
        });
      })
      .catch((error: unknown) => {
        logger.warn("Service worker registration failed", {
          error: error instanceof Error ? error.message : String(error),
          localhost: isLocalhost,
        });
      });
  });
}
