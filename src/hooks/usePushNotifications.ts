import { useCallback, useEffect, useMemo, useState } from "react";
import { config } from "../config";
import { api } from "../lib/api";
import { track } from "../lib/analytics";

const base64UrlToUint8Array = (base64Url: string) => {
  const padding = "=".repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = `${base64Url}${padding}`.replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(base64);
  return Uint8Array.from([...raw].map((char) => char.charCodeAt(0)));
};

const serializeSubscription = (subscription: PushSubscription) => {
  const json = subscription.toJSON();
  return {
    endpoint: subscription.endpoint,
    keys: {
      p256dh: json.keys?.p256dh ?? "",
      auth: json.keys?.auth ?? "",
    },
  };
};

export function usePushNotifications(enabledForUser: boolean) {
  const supported = useMemo(
    () =>
      config.enablePwa &&
      enabledForUser &&
      Boolean(config.vapidPublicKey) &&
      "serviceWorker" in navigator &&
      "PushManager" in window &&
      "Notification" in window,
    [enabledForUser]
  );
  const [permission, setPermission] = useState<NotificationPermission>(() =>
    "Notification" in window ? Notification.permission : "default"
  );
  const [subscribed, setSubscribed] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (!supported) return;
    navigator.serviceWorker.ready
      .then((registration) => registration.pushManager.getSubscription())
      .then((subscription) => setSubscribed(Boolean(subscription)))
      .catch(() => setSubscribed(false));
  }, [supported]);

  const enable = useCallback(async () => {
    if (!supported) return;
    setPending(true);
    setError("");
    try {
      const nextPermission = await Notification.requestPermission();
      setPermission(nextPermission);
      if (nextPermission !== "granted") {
        setError("Notifications were not allowed by the browser.");
        track("push_permission_denied");
        return;
      }
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: base64UrlToUint8Array(config.vapidPublicKey),
      });
      await api.savePushSubscription(serializeSubscription(subscription));
      setSubscribed(true);
      track("push_enabled");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to enable push notifications");
    } finally {
      setPending(false);
    }
  }, [supported]);

  const disable = useCallback(async () => {
    if (!supported) return;
    setPending(true);
    setError("");
    try {
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription();
      if (subscription) {
        await api.deletePushSubscription(subscription.endpoint);
        await subscription.unsubscribe();
      }
      setSubscribed(false);
      track("push_disabled");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to disable push notifications");
    } finally {
      setPending(false);
    }
  }, [supported]);

  return {
    supported,
    permission,
    subscribed,
    pending,
    error,
    enable,
    disable,
  };
}
