import { useEffect, useState } from "react";
import { config } from "../config";

export function useServiceWorkerUpdate() {
  const [updateReady, setUpdateReady] = useState(false);

  useEffect(() => {
    if (!config.enablePwa) return;
    const handler = () => setUpdateReady(true);
    window.addEventListener("streamly:pwa-update-ready", handler);
    return () => window.removeEventListener("streamly:pwa-update-ready", handler);
  }, []);

  return {
    updateReady,
    reload: () => window.location.reload(),
    dismiss: () => setUpdateReady(false),
  };
}
