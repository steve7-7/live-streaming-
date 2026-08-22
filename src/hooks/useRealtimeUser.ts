import { useCallback, useEffect, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";
import { config } from "../config";
import { authStorage } from "../lib/authStorage";
import type { Conversation, DirectMessage, User, UserNotification } from "../types";
import { queryKeys } from "./useData";
import { queryClient } from "../lib/queryClient";

export interface IncomingDirectMessage {
  conversationId: string;
  message: DirectMessage;
}

interface TypingEvent {
  conversationId: string;
  typing: boolean;
}

export interface CallInvite {
  id: string;
  caller: User;
  audioOnly: boolean;
  roomId: string;
  expiresAt: string;
}

export function useRealtimeUser(userId: string | undefined) {
  const enabled = config.enableRealtime && Boolean(userId) && Boolean(authStorage.accessToken());
  const socketRef = useRef<Socket | null>(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState("");
  const [incomingInvite, setIncomingInvite] = useState<CallInvite | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const socket = io(config.wsUrl || undefined, {
      path: "/socket.io",
      auth: { token: authStorage.accessToken() },
      transports: ["websocket", "polling"],
    });
    socketRef.current = socket;

    socket.on("connect", () => {
      setConnected(true);
      setError("");
    });
    socket.on("disconnect", () => setConnected(false));
    socket.on("connect_error", (cause) => {
      setConnected(false);
      setError(cause.message || "Realtime connection failed");
    });
    socket.on("user.error", (message: string) => setError(message));
    socket.on("call.invite", (invite: CallInvite) => setIncomingInvite(invite));
    socket.on("notification", (notification: UserNotification) => {
      queryClient.setQueryData<UserNotification[]>(queryKeys.notifications, (current = []) => [
        notification,
        ...current.filter((item) => item.id !== notification.id),
      ]);
    });
    socket.on("dm.typing", (event: TypingEvent) => {
      queryClient.setQueryData<Conversation[]>(queryKeys.conversations, (current = []) =>
        current.map((conversation) =>
          conversation.id === event.conversationId
            ? { ...conversation, typing: event.typing }
            : conversation
        )
      );
    });
    socket.on("dm.message", (event: IncomingDirectMessage) => {
      queryClient.setQueryData<DirectMessage[]>(
        queryKeys.messages(event.conversationId),
        (current = []) => [
          ...current.filter((message) => message.id !== event.message.id),
          event.message,
        ]
      );
      queryClient.setQueryData<Conversation[]>(queryKeys.conversations, (current = []) =>
        current.map((conversation) =>
          conversation.id === event.conversationId
            ? {
                ...conversation,
                lastMessage: event.message.text,
                time: event.message.time,
                unread: conversation.unread + 1,
                typing: false,
              }
            : conversation
        )
      );
    });

    return () => {
      socketRef.current = null;
      socket.disconnect();
    };
  }, [enabled, userId]);

  const sendCallInvite = useCallback(
    (toUserId: string, audioOnly: boolean) =>
      new Promise<CallInvite>((resolve, reject) => {
        const socket = socketRef.current;
        if (!enabled || !socket) {
          reject(new Error("Realtime calls are not connected"));
          return;
        }
        socket.emit(
          "call.invite",
          { toUserId, audioOnly },
          (response: { ok: true; invite: CallInvite } | { ok: false; message: string }) => {
            if (response.ok) resolve(response.invite);
            else reject(new Error(response.message));
          }
        );
      }),
    [enabled]
  );

  const declineCallInvite = useCallback((inviteId: string) => {
    socketRef.current?.emit("call.decline", { inviteId });
  }, []);

  const sendTyping = useCallback((conversationId: string, typing: boolean) => {
    socketRef.current?.emit("dm.typing", { conversationId, typing });
  }, []);

  return {
    enabled,
    connected,
    error,
    incomingInvite,
    clearIncomingInvite: () => setIncomingInvite(null),
    sendCallInvite,
    declineCallInvite,
    sendTyping,
  };
}
