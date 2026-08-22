import { useEffect } from "react";
import { useMutation } from "@tanstack/react-query";
import type { UserNotification } from "../types";
import Modal from "./Modal";
import Avatar from "./Avatar";
import { Icon } from "./Icons";
import { useNotifications, queryKeys } from "../hooks/useData";
import { usePushNotifications } from "../hooks/usePushNotifications";
import { useAuth } from "../auth/AuthContext";
import { api } from "../lib/api";
import { queryClient } from "../lib/queryClient";
import { config } from "../config";

const iconFor = (type: UserNotification["type"]) => {
  switch (type) {
    case "live":
      return { icon: <Icon.Video className="h-3.5 w-3.5" />, color: "bg-red-500" };
    case "follow":
      return { icon: <Icon.User className="h-3.5 w-3.5" />, color: "bg-emerald-500" };
    case "comment":
      return { icon: <Icon.Comment className="h-3.5 w-3.5" />, color: "bg-cyan-500" };
    case "like":
      return { icon: <Icon.Heart className="h-3.5 w-3.5" />, color: "bg-pink-500" };
    case "gift":
      return { icon: <Icon.Gift className="h-3.5 w-3.5" />, color: "bg-amber-500" };
    case "call":
      return { icon: <Icon.Users className="h-3.5 w-3.5" />, color: "bg-violet-500" };
  }
};

export default function NotificationsPanel({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { user } = useAuth();
  const push = usePushNotifications(Boolean(user));
  const { data: notes = [] } = useNotifications();
  const markRead = useMutation({
    mutationFn: api.markNotificationsRead,
    onSuccess: () => {
      queryClient.setQueryData<UserNotification[]>(queryKeys.notifications, (current) =>
        current?.map((note) => ({ ...note, unread: false }))
      );
    },
  });

  useEffect(() => {
    if (open && config.enableApi && notes.some((note) => note.unread)) markRead.mutate();
    // markRead is intentionally excluded to avoid creating a new mutation loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, notes]);

  return (
    <Modal open={open} onClose={onClose} title="Notifications">
      <div className="space-y-3">
        {push.supported && (
          <div className="rounded-2xl border border-violet-100 bg-violet-50 p-3 dark:border-violet-500/20 dark:bg-violet-500/10">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-sm font-semibold text-slate-800 dark:text-white">
                  Push notifications
                </p>
                <p className="text-xs text-slate-500">
                  Get notified when followed creators go live.
                </p>
              </div>
              <button
                onClick={() => void (push.subscribed ? push.disable() : push.enable())}
                disabled={push.pending}
                className="rounded-full bg-violet-500 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-60"
              >
                {push.subscribed ? "Disable" : "Enable"}
              </button>
            </div>
            {push.error && <p className="mt-2 text-xs text-red-500">{push.error}</p>}
          </div>
        )}
        <div className="space-y-1">
          {notes.length === 0 && (
            <p className="rounded-2xl bg-slate-50 p-4 text-sm text-slate-500 dark:bg-slate-800/60">
              No notifications yet. Follow creators, go live, or start chatting to see updates here.
            </p>
          )}
          {notes.map((n) => {
            const visual = iconFor(n.type);
            return (
              <div
                key={n.id}
                className={`flex items-center gap-3 rounded-2xl p-2.5 ${n.unread ? "bg-violet-50 dark:bg-violet-500/10" : "hover:bg-slate-50 dark:hover:bg-slate-800"}`}
              >
                <div className="relative">
                  <Avatar user={n.user} size="md" />
                  <span
                    className={`absolute -bottom-0.5 -right-0.5 flex h-5 w-5 items-center justify-center rounded-full text-white ring-2 ring-white dark:ring-slate-900 ${visual.color}`}
                  >
                    {visual.icon}
                  </span>
                </div>
                <p className="flex-1 text-sm text-slate-700 dark:text-slate-200">
                  <span className="font-semibold">{n.user.name}</span> {n.text}
                </p>
                <span className="text-xs text-slate-400">{n.time}</span>
              </div>
            );
          })}
        </div>
      </div>
    </Modal>
  );
}
