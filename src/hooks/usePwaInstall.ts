import { useCallback, useEffect, useState } from "react";
import { config } from "../config";
import { track } from "../lib/analytics";
import type { BeforeInstallPromptEvent } from "../lib/pwa";

export function usePwaInstall() {
  const [promptEvent, setPromptEvent] = useState<BeforeInstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(
    () => window.matchMedia?.("(display-mode: standalone)").matches ?? false
  );

  useEffect(() => {
    if (!config.enablePwa) return;

    const handleBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      setPromptEvent(event as BeforeInstallPromptEvent);
    };
    const handleInstalled = () => {
      setInstalled(true);
      setPromptEvent(null);
      track("pwa_installed");
    };

    window.addEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
    window.addEventListener("appinstalled", handleInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
      window.removeEventListener("appinstalled", handleInstalled);
    };
  }, []);

  const promptInstall = useCallback(async () => {
    if (!promptEvent) return;
    await promptEvent.prompt();
    const choice = await promptEvent.userChoice;
    track("pwa_install_prompt", { outcome: choice.outcome, platform: choice.platform });
    setPromptEvent(null);
  }, [promptEvent]);

  return {
    canInstall: config.enablePwa && !installed && Boolean(promptEvent),
    promptInstall,
  };
}
