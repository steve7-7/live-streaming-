import type { FastifyInstance } from "fastify";
import { Server } from "socket.io";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { db, row, rows, type Row } from "./db";
import { relativeTime, userDto } from "./dto";
import { moderationViolation } from "./moderation";
import { enqueuePushForUser } from "./push";

const roomInput = z.object({
  streamId: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9_-]+$/),
});
const chatInput = roomInput.extend({ text: z.string().trim().min(1).max(500) });
const reactionInput = roomInput.extend({ emoji: z.string().min(1).max(16) });
const giftInput = roomInput.extend({ giftId: z.string().min(1).max(40) });
const moderationInput = roomInput.extend({
  action: z.enum(["delete", "mute", "kick"]),
  messageId: z.string().min(1).max(128).optional(),
  targetUserId: z.string().min(1).max(128).optional(),
  reason: z.string().trim().max(240).optional(),
});
const callInviteInput = z.object({
  toUserId: z.string().min(1).max(128),
  audioOnly: z.boolean().default(false),
});
const callDeclineInput = z.object({ inviteId: z.string().min(1).max(128) });
const dmTypingInput = z.object({
  conversationId: z.string().min(1).max(128),
  typing: z.boolean(),
});
type JwtPayload = { sub: string; type: "access" | "refresh" };

const notificationDto = (record: Row) => ({
  id: String(record.id),
  user: userDto({
    id: record.actor_id,
    name: record.name ?? "Streamly",
    handle: record.handle ?? "@streamly",
    avatar: record.avatar ?? "",
    color: record.color ?? "#8b5cf6",
    status: record.status ?? "online",
    followers: record.followers ?? 0,
  }),
  text: String(record.text),
  time: relativeTime(record.created_at),
  type: String(record.type),
  unread: !record.read_at,
  ...(record.entity_id ? { entityId: String(record.entity_id) } : {}),
});

const messageDto = (record: Row) => ({
  id: String(record.id),
  user: record.user_id
    ? userDto({
        id: record.user_id,
        name: record.name,
        handle: record.handle,
        avatar: record.avatar,
        color: record.color,
        status: record.status,
        followers: record.followers,
      })
    : {
        id: String(record.guest_id ?? `guest-${record.id}`),
        name: String(record.guest_name ?? "Guest"),
        handle: "@guest",
        avatar: "",
        color: "#94a3b8",
        status: "online" as const,
        followers: 0,
      },
  text: String(record.text),
  time: relativeTime(record.created_at),
});

export function registerRealtime(app: FastifyInstance) {
  const io = new Server(app.server, {
    path: "/socket.io",
    cors: {
      origin: process.env.CLIENT_ORIGIN?.split(",") ?? true,
      credentials: true,
    },
  });
  const mutedUntil = new Map<string, number>();

  const requireHost = (streamId: string, userId: string | undefined) => {
    if (!userId) return false;
    return Boolean(row("SELECT 1 FROM streams WHERE id = ? AND host_id = ?", streamId, userId));
  };

  io.use((socket, next) => {
    const token =
      typeof socket.handshake.auth.token === "string" ? socket.handshake.auth.token : "";
    if (!token) return next();
    try {
      const payload = app.jwt.verify<JwtPayload>(token);
      if (payload.type === "access") socket.data.userId = payload.sub;
    } catch {
      // An expired token joins as a guest; protected HTTP calls still require a valid token.
    }
    next();
  });

  const emitPresence = (streamId: string) => {
    io.to(`stream:${streamId}`).emit(
      "room.presence",
      io.sockets.adapter.rooms.get(`stream:${streamId}`)?.size ?? 0
    );
  };

  io.on("connection", (socket) => {
    const joined = new Set<string>();
    const guestId = `guest-${randomUUID()}`;
    const guestName = `Guest ${guestId.slice(-4)}`;
    const sentAt: number[] = [];
    const authenticatedUserId = typeof socket.data.userId === "string" ? socket.data.userId : null;
    if (authenticatedUserId) void socket.join(`user:${authenticatedUserId}`);

    const socketUser = () => {
      const userId = typeof socket.data.userId === "string" ? socket.data.userId : null;
      if (!userId) {
        return {
          id: guestId,
          name: guestName,
          handle: "@guest",
          avatar: "",
          color: "#94a3b8",
          status: "online" as const,
          followers: 0,
        };
      }
      return userDto(
        row(
          `SELECT u.*, (SELECT COUNT(*) FROM follows f WHERE f.followed_id = u.id) followers
           FROM users u WHERE u.id = ?`,
          userId
        )!
      );
    };

    socket.on("call.invite", (input: unknown, reply?: (response: unknown) => void) => {
      const parsed = callInviteInput.safeParse(input);
      const fromUserId = typeof socket.data.userId === "string" ? socket.data.userId : null;
      const fail = (message: string) => {
        socket.emit("user.error", message);
        reply?.({ ok: false, message });
      };
      if (!parsed.success) return fail("Invalid call invite");
      if (!fromUserId) return fail("Sign in to start a realtime call");
      if (parsed.data.toUserId === fromUserId) return fail("Choose another person to call");
      const target = row("SELECT id FROM users WHERE id = ?", parsed.data.toUserId);
      if (!target) return fail("That person is not available");

      const invite = {
        id: randomUUID(),
        caller: socketUser(),
        audioOnly: parsed.data.audioOnly,
        roomId: `call-${randomUUID()}`,
        expiresAt: new Date(Date.now() + 30_000).toISOString(),
      };
      io.to(`user:${parsed.data.toUserId}`).emit("call.invite", invite);
      const notificationId = randomUUID();
      db.prepare(
        "INSERT INTO notifications (id, user_id, actor_id, type, text, entity_id) VALUES (?, ?, ?, 'call', ?, ?)"
      ).run(
        notificationId,
        parsed.data.toUserId,
        fromUserId,
        invite.audioOnly ? "invited you to an audio call" : "invited you to a group call",
        invite.roomId
      );
      const notification = notificationDto(
        row(
          `SELECT n.*, u.name, u.handle, u.avatar, u.color, u.status,
            (SELECT COUNT(*) FROM follows f WHERE f.followed_id = u.id) followers
           FROM notifications n LEFT JOIN users u ON u.id = n.actor_id WHERE n.id = ?`,
          notificationId
        )!
      );
      io.to(`user:${parsed.data.toUserId}`).emit("notification", notification);
      enqueuePushForUser(parsed.data.toUserId, notificationId, {
        title: "Incoming Streamly call",
        body: `${notification.user.name} ${notification.text}`,
        url: `/live/${invite.roomId}`,
        icon: notification.user.avatar || "/icon.svg",
      });
      reply?.({ ok: true, invite });
    });

    socket.on("call.decline", (input: unknown) => {
      const parsed = callDeclineInput.safeParse(input);
      if (!parsed.success) return;
      // Reserved for caller-side missed-call UX once notifications are persisted.
    });

    socket.on("dm.typing", (input: unknown) => {
      const parsed = dmTypingInput.safeParse(input);
      const fromUserId = typeof socket.data.userId === "string" ? socket.data.userId : null;
      if (!parsed.success || !fromUserId) return;
      const member = row(
        "SELECT 1 ok FROM conversation_members WHERE conversation_id = ? AND user_id = ?",
        parsed.data.conversationId,
        fromUserId
      );
      if (!member) return;
      rows(
        "SELECT user_id FROM conversation_members WHERE conversation_id = ? AND user_id <> ?",
        parsed.data.conversationId,
        fromUserId
      ).forEach((target) =>
        io.to(`user:${target.user_id}`).emit("dm.typing", {
          conversationId: parsed.data.conversationId,
          userId: fromUserId,
          typing: parsed.data.typing,
        })
      );
    });

    socket.on("room.join", (input: unknown) => {
      const parsed = roomInput.safeParse(input);
      if (!parsed.success) return;
      const { streamId } = parsed.data;
      const exists =
        ["broadcast", "group"].includes(streamId) ||
        streamId.startsWith("call-") ||
        Boolean(row("SELECT 1 ok FROM streams WHERE id = ?", streamId));
      if (!exists) return socket.emit("room.error", "Stream not found");

      const roomName = `stream:${streamId}`;
      void socket.join(roomName);
      joined.add(streamId);
      const history = rows(
        `SELECT m.*, u.name, u.handle, u.avatar, u.color, u.status,
          (SELECT COUNT(*) FROM follows f WHERE f.followed_id = u.id) followers
         FROM live_messages m LEFT JOIN users u ON u.id = m.user_id
         WHERE m.stream_id = ? AND m.hidden_at IS NULL ORDER BY m.created_at DESC LIMIT 50`,
        streamId
      )
        .reverse()
        .map(messageDto);
      socket.emit("chat.history", history);
      socket.to(roomName).emit("room.system", {
        id: randomUUID(),
        user: socketUser(),
        text: "joined the room",
        time: "now",
        system: true,
      });
      emitPresence(streamId);
    });

    socket.on("chat.send", (input: unknown) => {
      const parsed = chatInput.safeParse(input);
      if (!parsed.success || !joined.has(parsed.data.streamId)) return;
      const now = Date.now();
      const userId = typeof socket.data.userId === "string" ? socket.data.userId : null;
      if (userId && (mutedUntil.get(`${parsed.data.streamId}:${userId}`) ?? 0) > now) {
        return socket.emit("room.error", "You are muted in this live room");
      }
      sentAt.push(now);
      while (sentAt[0] < now - 10_000) sentAt.shift();
      if (sentAt.length > 5)
        return socket.emit("room.error", "You're sending messages too quickly");
      const violation = moderationViolation(parsed.data.text);
      if (violation) return socket.emit("room.error", violation);

      const id = randomUUID();
      db.prepare(
        "INSERT INTO live_messages (id, stream_id, user_id, guest_name, text) VALUES (?, ?, ?, ?, ?)"
      ).run(id, parsed.data.streamId, userId, userId ? null : guestName, parsed.data.text);
      const message = row(
        `SELECT m.*, u.name, u.handle, u.avatar, u.color, u.status,
          (SELECT COUNT(*) FROM follows f WHERE f.followed_id = u.id) followers
         FROM live_messages m LEFT JOIN users u ON u.id = m.user_id WHERE m.id = ?`,
        id
      )!;
      io.to(`stream:${parsed.data.streamId}`).emit("chat.message", messageDto(message));
    });

    socket.on(
      "room.moderate",
      (input: unknown, reply?: (result: { ok: boolean; error?: string }) => void) => {
        const parsed = moderationInput.safeParse(input);
        const moderatorId = typeof socket.data.userId === "string" ? socket.data.userId : undefined;
        if (!parsed.success || !joined.has(parsed.data.streamId)) return;
        if (!requireHost(parsed.data.streamId, moderatorId)) {
          const error = "Only the host can moderate this live room";
          socket.emit("room.error", error);
          reply?.({ ok: false, error });
          return;
        }

        const message = parsed.data.messageId
          ? row(
              "SELECT id, user_id FROM live_messages WHERE id = ? AND stream_id = ?",
              parsed.data.messageId,
              parsed.data.streamId
            )
          : undefined;
        const targetUserId =
          parsed.data.targetUserId ?? (message?.user_id ? String(message.user_id) : undefined);
        if (parsed.data.action !== "delete" && !targetUserId) {
          const error = "Select an authenticated viewer to moderate";
          socket.emit("room.error", error);
          reply?.({ ok: false, error });
          return;
        }

        const actionId = randomUUID();
        db.prepare(
          `INSERT INTO live_moderation_actions
          (id, stream_id, moderator_id, target_user_id, message_id, action, reason)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(
          actionId,
          parsed.data.streamId,
          moderatorId!,
          targetUserId ?? null,
          parsed.data.messageId ?? null,
          parsed.data.action,
          parsed.data.reason ?? null
        );

        if (parsed.data.action === "delete" && parsed.data.messageId) {
          db.prepare(
            "UPDATE live_messages SET hidden_at = CURRENT_TIMESTAMP WHERE id = ? AND stream_id = ?"
          ).run(parsed.data.messageId, parsed.data.streamId);
          io.to(`stream:${parsed.data.streamId}`).emit("chat.deleted", {
            messageId: parsed.data.messageId,
          });
        }
        if (parsed.data.action === "mute" && targetUserId) {
          mutedUntil.set(`${parsed.data.streamId}:${targetUserId}`, Date.now() + 10 * 60_000);
        }
        if (parsed.data.action === "kick" && targetUserId) {
          io.to(`user:${targetUserId}`).emit("room.kicked", {
            streamId: parsed.data.streamId,
            reason: parsed.data.reason ?? "Removed by the host",
          });
        }
        io.to(`stream:${parsed.data.streamId}`).emit("room.system", {
          id: actionId,
          user: socketUser(),
          text:
            parsed.data.action === "delete"
              ? "removed a message"
              : parsed.data.action === "mute"
                ? "muted a viewer"
                : "removed a viewer",
          time: "now",
          system: true,
        });
        reply?.({ ok: true });
      }
    );

    socket.on("reaction.send", (input: unknown) => {
      const parsed = reactionInput.safeParse(input);
      if (!parsed.success || !joined.has(parsed.data.streamId)) return;
      io.to(`stream:${parsed.data.streamId}`).emit("reaction", {
        id: randomUUID(),
        emoji: parsed.data.emoji,
        x: 5 + Math.random() * 80,
      });
    });

    socket.on("gift.send", (input: unknown) => {
      const parsed = giftInput.safeParse(input);
      if (!parsed.success || !joined.has(parsed.data.streamId)) return;
      const gift = row("SELECT * FROM gifts WHERE id = ?", parsed.data.giftId);
      if (!gift) return socket.emit("room.error", "Gift not found");
      const userId = typeof socket.data.userId === "string" ? socket.data.userId : null;
      if (!userId) return socket.emit("room.error", "Sign in to send gifts from your wallet");
      const stream = row("SELECT host_id FROM streams WHERE id = ?", parsed.data.streamId);
      const hostId = stream?.host_id ? String(stream.host_id) : null;
      if (!hostId) return socket.emit("room.error", "Stream not found");
      if (hostId === userId)
        return socket.emit("room.error", "You cannot send gifts to your own stream");

      const cost = Number(gift.coin_cost);
      db.prepare("INSERT OR IGNORE INTO wallets (user_id, balance) VALUES (?, 0)").run(userId);
      db.prepare("INSERT OR IGNORE INTO wallets (user_id, balance) VALUES (?, 0)").run(hostId);
      db.exec("BEGIN");
      try {
        const debit = db
          .prepare(
            "UPDATE wallets SET balance = balance - ?, updated_at = CURRENT_TIMESTAMP WHERE user_id = ? AND balance >= ?"
          )
          .run(cost, userId, cost);
        if (!debit.changes) {
          db.exec("ROLLBACK");
          return socket.emit("room.error", "Insufficient wallet balance for this gift");
        }

        const id = randomUUID();
        db.prepare(
          `INSERT INTO gift_events
            (id, stream_id, sender_id, guest_name, gift_id, coin_cost, recipient_id)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(id, parsed.data.streamId, userId, null, gift.id, cost, hostId);
        db.prepare(
          "UPDATE wallets SET balance = balance + ?, lifetime_received = lifetime_received + ?, updated_at = CURRENT_TIMESTAMP WHERE user_id = ?"
        ).run(cost, cost, hostId);
        db.prepare(
          `INSERT INTO wallet_ledger
            (id, user_id, counterparty_id, stream_id, gift_event_id, type, amount, description)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          randomUUID(),
          userId,
          hostId,
          parsed.data.streamId,
          id,
          "gift_sent",
          cost,
          `Sent ${gift.name}`
        );
        db.prepare(
          `INSERT INTO wallet_ledger
            (id, user_id, counterparty_id, stream_id, gift_event_id, type, amount, description)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          randomUUID(),
          hostId,
          userId,
          parsed.data.streamId,
          id,
          "gift_received",
          cost,
          `Received ${gift.name}`
        );
        db.exec("COMMIT");

        socket.emit("wallet.updated", { balanceDelta: -cost });
        io.to(`user:${hostId}`).emit("wallet.updated", { balanceDelta: cost });
        io.to(`stream:${parsed.data.streamId}`).emit("gift", {
          id,
          user: socketUser(),
          gift: {
            id: String(gift.id),
            name: String(gift.name),
            emoji: String(gift.emoji),
            coins: cost,
          },
          time: "now",
        });
      } catch (error) {
        db.exec("ROLLBACK");
        socket.emit("room.error", error instanceof Error ? error.message : "Unable to send gift");
      }
    });

    socket.on("disconnecting", () => {
      joined.forEach((streamId) => {
        const roomName = `stream:${streamId}`;
        const current = io.sockets.adapter.rooms.get(roomName)?.size ?? 1;
        socket.to(roomName).emit("room.presence", Math.max(0, current - 1));
        socket.to(roomName).emit("room.system", {
          id: randomUUID(),
          user: socketUser(),
          text: "left the room",
          time: "now",
          system: true,
        });
      });
    });
  });

  app.addHook("onClose", () => io.close());
  return io;
}
