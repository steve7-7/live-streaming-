import Fastify, { type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import jwt from "@fastify/jwt";
import { compare, hash } from "bcryptjs";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { z } from "zod";
import { AccessToken } from "livekit-server-sdk";
import { db, row, rows, type Row } from "./db";
import { relativeTime, userDto } from "./dto";
import { registerRealtime } from "./realtime";
import { assertAllowedText } from "./moderation";
import { enqueuePushForUser, processPushDeliveryBatch } from "./push";

const credentials = z.object({ email: z.string().email(), password: z.string().min(8).max(128) });
const registerBody = credentials.extend({
  name: z.string().trim().min(2).max(80),
  handle: z.string().trim().min(2).max(30),
});
const textBody = z.object({ text: z.string().trim().min(1).max(2_000) });
const reportBody = z.object({
  reportedUserId: z.string().optional(),
  type: z.enum(["user", "stream", "post", "comment", "message"]),
  entityId: z.string().optional(),
  reason: z.string().trim().min(3).max(500),
});
const reportReviewBody = z.object({
  status: z.enum(["open", "reviewing", "resolved", "dismissed"]),
  resolutionNote: z.string().trim().max(500).optional(),
});
const analyticsBody = z.object({
  event: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/^[a-zA-Z0-9_.:-]+$/),
  props: z.record(z.string(), z.unknown()).optional(),
  sessionId: z.string().trim().min(1).max(128).optional(),
  page: z.string().trim().max(300).optional(),
});
const pushSubscriptionBody = z.object({
  endpoint: z.string().url().max(2_000),
  keys: z.object({
    p256dh: z.string().min(1).max(500),
    auth: z.string().min(1).max(500),
  }),
});
const topupPackages = {
  starter: { coins: 500, amountCents: 499 },
  boost: { coins: 1200, amountCents: 999 },
  creator: { coins: 3000, amountCents: 1999 },
} as const;
const topupBody = z.object({ packageId: z.enum(["starter", "boost", "creator"]) });
const payoutBody = z.object({
  amount: z.number().int().min(100).max(100_000),
  note: z.string().trim().max(500).optional(),
});
const payoutReviewBody = z.object({
  status: z.enum(["approved", "rejected", "paid"]),
  providerRef: z.string().trim().max(200).optional(),
});
const topupWebhookBody = z.object({
  providerRef: z.string().trim().min(1).max(200),
  status: z.enum(["completed", "failed", "canceled"]),
});
const mediaSignBody = z.object({
  purpose: z.enum(["avatar", "post", "thumbnail"]),
  mimeType: z.enum(["image/jpeg", "image/png", "image/webp", "image/gif"]),
  sizeBytes: z.number().int().min(1).max(5_000_000),
});
const profileBody = z
  .object({
    name: z.string().trim().min(2).max(80).optional(),
    handle: z
      .string()
      .trim()
      .min(2)
      .max(30)
      .regex(
        /^@?[a-zA-Z0-9_.]+$/,
        "Handle can only contain letters, numbers, dots, and underscores"
      )
      .optional(),
    avatar: z.union([z.string().url(), z.literal("")]).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, "At least one field is required");

type AuthPayload = { sub: string; type: "access" | "refresh" };
const accessSecret = process.env.JWT_SECRET ?? "local-development-access-secret-change-me";
const refreshSecret =
  process.env.JWT_REFRESH_SECRET ?? "local-development-refresh-secret-change-me";
const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");
const userSelect = `SELECT u.*, (SELECT COUNT(*) FROM follows f WHERE f.followed_id = u.id) followers`;

export async function buildApp() {
  if (
    process.env.NODE_ENV === "production" &&
    (!process.env.JWT_SECRET || !process.env.JWT_REFRESH_SECRET || !process.env.CLIENT_ORIGIN)
  ) {
    throw new Error("JWT_SECRET, JWT_REFRESH_SECRET, and CLIENT_ORIGIN are required in production");
  }
  const app = Fastify({ logger: process.env.NODE_ENV !== "test" });
  await app.register(cors, {
    origin: process.env.CLIENT_ORIGIN?.split(",") ?? true,
    credentials: true,
  });
  await app.register(jwt, { secret: accessSecret });
  app.addContentTypeParser(
    /^image\/(jpeg|png|webp|gif)$/,
    { parseAs: "buffer" },
    (_request, body, done) => done(null, body)
  );
  const realtime = registerRealtime(app);

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof z.ZodError) {
      return reply.code(400).send({ message: "Invalid request", issues: error.issues });
    }
    const databaseError = error as { code?: string; message?: string };
    if (
      databaseError.code === "SQLITE_CONSTRAINT_UNIQUE" ||
      databaseError.message?.includes("UNIQUE constraint failed")
    ) {
      return reply.code(409).send({ message: "That email or handle is already registered" });
    }
    app.log.error(error);
    const failure = error as { statusCode?: number; message?: string };
    return reply.code(failure.statusCode ?? 500).send({
      message: failure.statusCode ? (failure.message ?? "Request failed") : "Internal server error",
    });
  });

  const requireUser = async (request: FastifyRequest) => {
    await request.jwtVerify();
    const payload = request.user as AuthPayload;
    if (payload.type !== "access") {
      throw Object.assign(new Error("Unauthorized"), { statusCode: 401 });
    }
    return payload.sub;
  };

  const optionalUser = async (request: FastifyRequest) => {
    if (!request.headers.authorization) return null;
    try {
      await request.jwtVerify();
      const payload = request.user as AuthPayload;
      return payload.type === "access" ? payload.sub : null;
    } catch {
      return null;
    }
  };

  const requireAdmin = async (request: FastifyRequest) => {
    const userId = await requireUser(request);
    const account = row("SELECT role FROM users WHERE id = ?", userId);
    if (account?.role !== "admin") {
      throw Object.assign(new Error("Admin access required"), { statusCode: 403 });
    }
    return userId;
  };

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

  const reportDto = (record: Row) => ({
    id: String(record.id),
    type: String(record.type),
    entityId: record.entity_id ? String(record.entity_id) : undefined,
    reason: String(record.reason),
    status: String(record.status),
    createdAt: String(record.created_at),
    resolutionNote: record.resolution_note ? String(record.resolution_note) : undefined,
    reviewedAt: record.reviewed_at ? String(record.reviewed_at) : undefined,
    reporter: userDto({
      id: record.reporter_id,
      name: record.reporter_name,
      handle: record.reporter_handle,
      avatar: record.reporter_avatar,
      color: record.reporter_color,
      status: record.reporter_status,
      followers: record.reporter_followers,
      role: record.reporter_role,
    }),
    reportedUser: record.reported_user_id
      ? userDto({
          id: record.reported_user_id,
          name: record.reported_name,
          handle: record.reported_handle,
          avatar: record.reported_avatar,
          color: record.reported_color,
          status: record.reported_status,
          followers: record.reported_followers,
          role: record.reported_role,
        })
      : undefined,
  });

  const reportSelect = `SELECT r.*,
    reporter.name reporter_name, reporter.handle reporter_handle, reporter.avatar reporter_avatar,
    reporter.color reporter_color, reporter.status reporter_status, reporter.role reporter_role,
    (SELECT COUNT(*) FROM follows f WHERE f.followed_id = reporter.id) reporter_followers,
    reported.name reported_name, reported.handle reported_handle, reported.avatar reported_avatar,
    reported.color reported_color, reported.status reported_status, reported.role reported_role,
    (SELECT COUNT(*) FROM follows f WHERE f.followed_id = reported.id) reported_followers
   FROM reports r
   JOIN users reporter ON reporter.id = r.reporter_id
   LEFT JOIN users reported ON reported.id = r.reported_user_id`;

  const walletDto = (userId: string) => {
    db.prepare("INSERT OR IGNORE INTO wallets (user_id, balance) VALUES (?, 0)").run(userId);
    const wallet = row("SELECT balance, lifetime_received FROM wallets WHERE user_id = ?", userId)!;
    const ledger = rows(
      `SELECT l.*, u.name, u.handle, u.avatar, u.color, u.status,
        (SELECT COUNT(*) FROM follows f WHERE f.followed_id = u.id) followers
       FROM wallet_ledger l LEFT JOIN users u ON u.id = l.counterparty_id
       WHERE l.user_id = ? ORDER BY l.created_at DESC LIMIT 20`,
      userId
    ).map((entry) => ({
      id: String(entry.id),
      type: String(entry.type),
      amount: Number(entry.amount),
      description: String(entry.description),
      time: relativeTime(entry.created_at),
      createdAt: String(entry.created_at),
      counterparty: entry.counterparty_id
        ? userDto({
            id: entry.counterparty_id,
            name: entry.name,
            handle: entry.handle,
            avatar: entry.avatar,
            color: entry.color,
            status: entry.status,
            followers: entry.followers,
          })
        : undefined,
    }));
    const payouts = rows(
      `SELECT id, amount, status, provider, provider_ref, note, created_at, reviewed_at
       FROM payout_requests WHERE user_id = ? ORDER BY created_at DESC LIMIT 10`,
      userId
    ).map((payout) => ({
      id: String(payout.id),
      amount: Number(payout.amount),
      status: String(payout.status),
      provider: String(payout.provider),
      providerRef: payout.provider_ref ? String(payout.provider_ref) : undefined,
      note: payout.note ? String(payout.note) : undefined,
      createdAt: String(payout.created_at),
      reviewedAt: payout.reviewed_at ? String(payout.reviewed_at) : undefined,
    }));
    return {
      balance: Number(wallet.balance),
      lifetimeReceived: Number(wallet.lifetime_received),
      ledger,
      payouts,
    };
  };

  const uploadRoot = resolve(process.cwd(), process.env.MEDIA_UPLOAD_DIR ?? "data/uploads");
  mkdirSync(uploadRoot, { recursive: true });
  const mediaBaseUrl = (process.env.PUBLIC_MEDIA_BASE_URL ?? "/api/media/uploads").replace(
    /\/$/,
    ""
  );
  const mediaExtension = (mimeType: string) =>
    ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" })[
      mimeType
    ] ?? "bin";

  const payoutDto = (record: Row) => ({
    id: String(record.id),
    amount: Number(record.amount),
    status: String(record.status),
    provider: String(record.provider),
    providerRef: record.provider_ref ? String(record.provider_ref) : undefined,
    note: record.note ? String(record.note) : undefined,
    createdAt: String(record.created_at),
    reviewedAt: record.reviewed_at ? String(record.reviewed_at) : undefined,
    user: userDto({
      id: record.user_id,
      name: record.name,
      handle: record.handle,
      avatar: record.avatar,
      color: record.color,
      status: record.user_status,
      followers: record.followers,
      role: record.role,
    }),
  });

  const completeTopup = (topup: Row) => {
    if (topup.status === "completed") return false;
    db.prepare("INSERT OR IGNORE INTO wallets (user_id, balance) VALUES (?, 0)").run(topup.user_id);
    db.prepare(
      "UPDATE wallets SET balance = balance + ?, updated_at = CURRENT_TIMESTAMP WHERE user_id = ?"
    ).run(topup.coins, topup.user_id);
    db.prepare(
      `INSERT INTO wallet_ledger
        (id, user_id, type, amount, description)
       VALUES (?, ?, 'top_up', ?, ?)`
    ).run(randomUUID(), topup.user_id, topup.coins, `Top up ${topup.coins} coins`);
    return true;
  };

  const notifyUser = (
    userId: string,
    actorId: string,
    type: "live" | "follow" | "comment" | "like" | "gift" | "call",
    text: string,
    entityId?: string
  ) => {
    if (userId === actorId) return null;
    const id = randomUUID();
    db.prepare(
      "INSERT INTO notifications (id, user_id, actor_id, type, text, entity_id) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(id, userId, actorId, type, text, entityId ?? null);
    const notification = notificationDto(
      row(
        `SELECT n.*, u.name, u.handle, u.avatar, u.color, u.status,
          (SELECT COUNT(*) FROM follows f WHERE f.followed_id = u.id) followers
         FROM notifications n LEFT JOIN users u ON u.id = n.actor_id WHERE n.id = ?`,
        id
      )!
    );
    realtime.to(`user:${userId}`).emit("notification", notification);
    enqueuePushForUser(userId, id, {
      title: "Streamly",
      body: `${notification.user.name} ${text}`,
      url: entityId ? (type === "live" ? `/live/${entityId}` : "/notifications") : "/notifications",
      icon: notification.user.avatar || "/icon.svg",
    });
    return notification;
  };

  const issueTokens = (userId: string) => {
    const accessToken = app.jwt.sign(
      { sub: userId, type: "access", jti: randomUUID() },
      { expiresIn: "15m" }
    );
    const refreshToken = app.jwt.sign(
      { sub: userId, type: "refresh", jti: randomUUID() },
      { key: refreshSecret, expiresIn: "30d" }
    );
    db.prepare(
      "INSERT INTO refresh_tokens (id, token_hash, user_id, expires_at) VALUES (?, ?, ?, ?)"
    ).run(
      randomUUID(),
      tokenHash(refreshToken),
      userId,
      new Date(Date.now() + 30 * 86_400_000).toISOString()
    );
    return { accessToken, refreshToken };
  };

  app.get("/health", () => ({ status: "ok" }));

  app.post("/analytics", async (request, reply) => {
    const input = analyticsBody.parse(request.body);
    const userId = await optionalUser(request);
    db.prepare(
      `INSERT INTO analytics_events
        (id, user_id, event, props, session_id, page, user_agent)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      randomUUID(),
      userId,
      input.event,
      JSON.stringify(input.props ?? {}),
      input.sessionId ?? null,
      input.page ?? null,
      request.headers["user-agent"] ? String(request.headers["user-agent"]) : null
    );
    return reply.code(204).send();
  });

  app.get("/analytics/export.csv", { preHandler: requireUser }, (request, reply) => {
    const input = z
      .object({ limit: z.coerce.number().int().min(1).max(5000).default(1000) })
      .parse(request.query);
    const events = rows(
      `SELECT event, props, session_id, page, user_agent, created_at
       FROM analytics_events WHERE user_id = ?
       ORDER BY created_at DESC LIMIT ?`,
      (request.user as AuthPayload).sub,
      input.limit
    );
    const escape = (value: unknown) => `"${String(value ?? "").replaceAll('"', '""')}"`;
    const csv = [
      ["event", "props", "session_id", "page", "user_agent", "created_at"].map(escape).join(","),
      ...events.map((event) =>
        [event.event, event.props, event.session_id, event.page, event.user_agent, event.created_at]
          .map(escape)
          .join(",")
      ),
    ].join("\n");
    return reply.header("content-type", "text/csv; charset=utf-8").send(`${csv}\n`);
  });

  app.post("/push/deliveries/process", { preHandler: requireUser }, async (request) => {
    const input = z
      .object({ limit: z.number().int().min(1).max(100).optional() })
      .parse(request.body ?? {});
    return processPushDeliveryBatch(input.limit ?? 25);
  });

  app.post("/push/subscriptions", { preHandler: requireUser }, (request, reply) => {
    const input = pushSubscriptionBody.parse(request.body);
    const userId = (request.user as AuthPayload).sub;
    db.prepare(
      `INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, user_agent)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET
         user_id = excluded.user_id,
         p256dh = excluded.p256dh,
         auth = excluded.auth,
         user_agent = excluded.user_agent,
         updated_at = CURRENT_TIMESTAMP`
    ).run(
      randomUUID(),
      userId,
      input.endpoint,
      input.keys.p256dh,
      input.keys.auth,
      request.headers["user-agent"] ? String(request.headers["user-agent"]) : null
    );
    return reply.code(204).send();
  });

  app.delete("/push/subscriptions", { preHandler: requireUser }, (request, reply) => {
    const input = z.object({ endpoint: z.string().url().max(2_000) }).parse(request.body);
    db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?").run(
      input.endpoint,
      (request.user as AuthPayload).sub
    );
    return reply.code(204).send();
  });

  app.post("/live/token", async (request, reply) => {
    const input = z
      .object({
        room: z
          .string()
          .trim()
          .min(1)
          .max(128)
          .regex(/^[a-zA-Z0-9_-]+$/),
        role: z.enum(["watch", "publish"]),
      })
      .parse(request.body);
    const userId = await optionalUser(request);
    if (input.role === "publish" && !userId) {
      return reply.code(401).send({ message: "Sign in to publish media" });
    }
    const apiKey = process.env.LIVEKIT_API_KEY;
    const apiSecret = process.env.LIVEKIT_API_SECRET;
    if (!apiKey || !apiSecret) {
      return reply.code(503).send({ message: "Live media service is not configured" });
    }

    if (
      input.role === "publish" &&
      !["broadcast", "group"].includes(input.room) &&
      !input.room.startsWith("call-")
    ) {
      const owned = row(
        "SELECT 1 ok FROM streams WHERE id = ? AND host_id = ?",
        input.room,
        userId
      );
      if (!owned) return reply.code(403).send({ message: "You cannot publish to this room" });
    }

    const identity = userId ?? `guest-${randomUUID()}`;
    const token = new AccessToken(apiKey, apiSecret, {
      identity,
      name: userId
        ? String(row("SELECT name FROM users WHERE id = ?", userId)?.name ?? "Creator")
        : "Guest",
      ttl: "2h",
    });
    token.addGrant({
      roomJoin: true,
      room: input.room,
      canSubscribe: true,
      canPublish: input.role === "publish",
      canPublishData: input.role === "publish",
    });
    return { token: await token.toJwt() };
  });

  app.post("/auth/register", async (request, reply) => {
    const input = registerBody.parse(request.body);
    const id = randomUUID();
    const handleValue = `@${input.handle.replace(/^@/, "").toLowerCase()}`;
    db.prepare(
      "INSERT INTO users (id, email, password_hash, name, handle, status) VALUES (?, ?, ?, ?, ?, 'online')"
    ).run(id, input.email.toLowerCase(), await hash(input.password, 12), input.name, handleValue);
    db.prepare("INSERT INTO wallets (user_id, balance) VALUES (?, ?)").run(id, 500);
    const user = row(`${userSelect} FROM users u WHERE u.id = ?`, id)!;
    return reply.code(201).send({ user: userDto(user), ...issueTokens(id) });
  });

  app.post("/auth/login", async (request, reply) => {
    const input = credentials.parse(request.body);
    const user = row(
      `${userSelect} FROM users u WHERE lower(u.email) = ?`,
      input.email.toLowerCase()
    );
    if (!user || !(await compare(input.password, String(user.password_hash)))) {
      return reply.code(401).send({ message: "Invalid email or password" });
    }
    db.prepare(
      "UPDATE users SET status = 'online', updated_at = CURRENT_TIMESTAMP WHERE id = ?"
    ).run(user.id);
    return { user: userDto({ ...user, status: "online" }), ...issueTokens(String(user.id)) };
  });

  app.post("/auth/refresh", async (request, reply) => {
    const { refreshToken } = z.object({ refreshToken: z.string().min(1) }).parse(request.body);
    let payload: AuthPayload;
    try {
      payload = app.jwt.verify<AuthPayload>(refreshToken, { key: refreshSecret });
    } catch {
      return reply.code(401).send({ message: "Invalid refresh token" });
    }
    const stored = row(
      "SELECT id FROM refresh_tokens WHERE token_hash = ? AND datetime(expires_at) > datetime('now')",
      tokenHash(refreshToken)
    );
    if (!stored || payload.type !== "refresh")
      return reply.code(401).send({ message: "Refresh token expired" });
    db.prepare("DELETE FROM refresh_tokens WHERE id = ?").run(stored.id);
    return issueTokens(payload.sub);
  });

  app.post("/auth/logout", { preHandler: requireUser }, async (request, reply) => {
    const { refreshToken } = z
      .object({ refreshToken: z.string().optional() })
      .parse(request.body ?? {});
    if (refreshToken)
      db.prepare("DELETE FROM refresh_tokens WHERE token_hash = ?").run(tokenHash(refreshToken));
    return reply.code(204).send();
  });

  app.get("/me", { preHandler: requireUser }, async (request, reply) => {
    const user = row(
      `${userSelect} FROM users u WHERE u.id = ?`,
      (request.user as AuthPayload).sub
    );
    return user ? userDto(user) : reply.code(404).send({ message: "User not found" });
  });

  app.patch("/me", { preHandler: requireUser }, async (request) => {
    const input = profileBody.parse(request.body);
    const userId = (request.user as AuthPayload).sub;
    const handleValue = input.handle ? `@${input.handle.replace(/^@/, "").toLowerCase()}` : null;
    db.prepare(
      `UPDATE users SET
      name = COALESCE(?, name), handle = COALESCE(?, handle), avatar = COALESCE(?, avatar),
      updated_at = CURRENT_TIMESTAMP WHERE id = ?`
    ).run(input.name ?? null, handleValue, input.avatar ?? null, userId);
    return userDto(row(`${userSelect} FROM users u WHERE u.id = ?`, userId)!);
  });

  app.get("/me/stats", { preHandler: requireUser }, (request) => {
    const userId = (request.user as AuthPayload).sub;
    return row(
      `SELECT
        (SELECT COUNT(*) FROM follows WHERE followed_id = ?) followers,
        (SELECT COUNT(*) FROM follows WHERE follower_id = ?) following,
        (SELECT COUNT(*) FROM streams WHERE host_id = ?) streams`,
      userId,
      userId,
      userId
    );
  });

  app.post("/media/uploads/sign", { preHandler: requireUser }, (request, reply) => {
    const userId = (request.user as AuthPayload).sub;
    const input = mediaSignBody.parse(request.body);
    const id = randomUUID();
    const token = randomUUID();
    const storageKey = `${userId}/${id}.${mediaExtension(input.mimeType)}`;
    const publicUrl = `${mediaBaseUrl}/${id}`;
    db.prepare(
      `INSERT INTO media_uploads
        (id, user_id, purpose, mime_type, size_bytes, storage_key, public_url, upload_token)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, userId, input.purpose, input.mimeType, input.sizeBytes, storageKey, publicUrl, token);
    return reply.code(201).send({
      id,
      uploadUrl: `/api/media/uploads/${id}/blob?token=${token}`,
      publicUrl,
      headers: { "content-type": input.mimeType },
      maxBytes: input.sizeBytes,
    });
  });

  app.put("/media/uploads/:id/blob", (request, reply) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
    const { token } = z.object({ token: z.string().min(1) }).parse(request.query);
    const upload = row("SELECT * FROM media_uploads WHERE id = ? AND upload_token = ?", id, token);
    if (!upload) return reply.code(404).send({ message: "Upload session not found" });
    const body = Buffer.isBuffer(request.body) ? request.body : Buffer.from([]);
    if (body.length === 0) return reply.code(400).send({ message: "Upload body is required" });
    if (body.length > Number(upload.size_bytes)) {
      return reply.code(413).send({ message: "Uploaded file exceeds signed size" });
    }
    if (request.headers["content-type"] !== upload.mime_type) {
      return reply.code(415).send({ message: "Uploaded file type does not match signed type" });
    }
    const filePath = resolve(uploadRoot, String(upload.storage_key));
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, body);
    db.prepare(
      "UPDATE media_uploads SET status = 'uploaded', uploaded_at = CURRENT_TIMESTAMP WHERE id = ?"
    ).run(id);
    return reply.code(204).send();
  });

  app.get("/media/uploads/:id", (request, reply) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
    const upload = row("SELECT * FROM media_uploads WHERE id = ? AND status = 'uploaded'", id);
    if (!upload) return reply.code(404).send({ message: "Media not found" });
    const filePath = resolve(uploadRoot, String(upload.storage_key));
    return reply.header("content-type", String(upload.mime_type)).send(readFileSync(filePath));
  });

  app.get("/me/wallet", { preHandler: requireUser }, (request) =>
    walletDto((request.user as AuthPayload).sub)
  );

  app.post("/me/wallet/topups", { preHandler: requireUser }, (request, reply) => {
    const userId = (request.user as AuthPayload).sub;
    const input = topupBody.parse(request.body);
    const pack = topupPackages[input.packageId];
    const id = randomUUID();
    const provider = process.env.WALLET_PROVIDER ?? "demo";
    const providerRef = `${provider}_${id}`;
    const checkoutUrl = process.env.WALLET_CHECKOUT_BASE_URL
      ? `${process.env.WALLET_CHECKOUT_BASE_URL.replace(/\/$/, "")}/${id}`
      : null;
    const autoComplete = provider === "demo" || !checkoutUrl;

    db.exec("BEGIN");
    try {
      db.prepare(
        `INSERT INTO wallet_topups
          (id, user_id, package_id, coins, amount_cents, status, provider, provider_ref, checkout_url, completed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ? = 'completed' THEN CURRENT_TIMESTAMP ELSE NULL END)`
      ).run(
        id,
        userId,
        input.packageId,
        pack.coins,
        pack.amountCents,
        autoComplete ? "completed" : "pending",
        provider,
        providerRef,
        checkoutUrl,
        autoComplete ? "completed" : "pending"
      );
      if (autoComplete) {
        db.prepare("INSERT OR IGNORE INTO wallets (user_id, balance) VALUES (?, 0)").run(userId);
        db.prepare(
          "UPDATE wallets SET balance = balance + ?, updated_at = CURRENT_TIMESTAMP WHERE user_id = ?"
        ).run(pack.coins, userId);
        db.prepare(
          `INSERT INTO wallet_ledger
            (id, user_id, type, amount, description)
           VALUES (?, ?, 'top_up', ?, ?)`
        ).run(randomUUID(), userId, pack.coins, `Top up ${pack.coins} coins`);
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }

    return reply.code(201).send({
      id,
      status: autoComplete ? "completed" : "pending",
      coins: pack.coins,
      amountCents: pack.amountCents,
      currency: "usd",
      provider,
      providerRef,
      ...(checkoutUrl ? { checkoutUrl } : {}),
      wallet: walletDto(userId),
    });
  });

  app.post("/wallet/topups/webhook", (request, reply) => {
    const secret = process.env.WALLET_WEBHOOK_SECRET;
    if (secret && request.headers["x-wallet-webhook-secret"] !== secret) {
      return reply.code(401).send({ message: "Invalid wallet webhook signature" });
    }
    if (!secret && process.env.NODE_ENV === "production") {
      return reply.code(503).send({ message: "Wallet webhook secret is required" });
    }

    const input = topupWebhookBody.parse(request.body);
    const topup = row("SELECT * FROM wallet_topups WHERE provider_ref = ?", input.providerRef);
    if (!topup) return reply.code(404).send({ message: "Top-up not found" });

    db.exec("BEGIN");
    try {
      if (input.status === "completed") completeTopup(topup);
      db.prepare(
        `UPDATE wallet_topups
         SET status = ?, completed_at = CASE WHEN ? = 'completed' THEN COALESCE(completed_at, CURRENT_TIMESTAMP) ELSE completed_at END
         WHERE id = ?`
      ).run(input.status, input.status, topup.id);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }

    return {
      id: String(topup.id),
      providerRef: input.providerRef,
      status: input.status,
      wallet: walletDto(String(topup.user_id)),
    };
  });

  app.post("/me/wallet/payouts", { preHandler: requireUser }, (request, reply) => {
    const userId = (request.user as AuthPayload).sub;
    const input = payoutBody.parse(request.body);
    const id = randomUUID();
    db.prepare("INSERT OR IGNORE INTO wallets (user_id, balance) VALUES (?, 0)").run(userId);
    db.exec("BEGIN");
    try {
      const debit = db
        .prepare(
          "UPDATE wallets SET balance = balance - ?, updated_at = CURRENT_TIMESTAMP WHERE user_id = ? AND balance >= ?"
        )
        .run(input.amount, userId, input.amount);
      if (!debit.changes) {
        db.exec("ROLLBACK");
        return reply.code(422).send({ message: "Insufficient wallet balance for this payout" });
      }
      db.prepare("INSERT INTO payout_requests (id, user_id, amount, note) VALUES (?, ?, ?, ?)").run(
        id,
        userId,
        input.amount,
        input.note ?? null
      );
      db.prepare(
        `INSERT INTO wallet_ledger (id, user_id, type, amount, description)
         VALUES (?, ?, 'payout_requested', ?, ?)`
      ).run(randomUUID(), userId, input.amount, "Payout requested");
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return reply
      .code(201)
      .send({ id, status: "pending", amount: input.amount, wallet: walletDto(userId) });
  });

  app.get("/admin/payouts", { preHandler: requireAdmin }, (request) => {
    const input = z
      .object({
        status: z.enum(["pending", "approved", "rejected", "paid", "all"]).default("pending"),
        limit: z.coerce.number().int().min(1).max(100).default(25),
      })
      .parse(request.query);
    const where = input.status === "all" ? "" : "WHERE p.status = ?";
    const values = input.status === "all" ? [input.limit] : [input.status, input.limit];
    return rows(
      `SELECT p.*, u.name, u.handle, u.avatar, u.color, u.status user_status, u.role,
        (SELECT COUNT(*) FROM follows f WHERE f.followed_id = u.id) followers
       FROM payout_requests p JOIN users u ON u.id = p.user_id
       ${where} ORDER BY p.created_at DESC LIMIT ?`,
      ...values
    ).map(payoutDto);
  });

  app.patch("/admin/payouts/:id", { preHandler: requireAdmin }, (request, reply) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
    const input = payoutReviewBody.parse(request.body);
    const moderatorId = (request.user as AuthPayload).sub;
    const existing = row("SELECT user_id, amount, status FROM payout_requests WHERE id = ?", id);
    if (!existing) return reply.code(404).send({ message: "Payout request not found" });
    if (existing.status === "rejected" || existing.status === "paid") {
      return reply.code(409).send({ message: "Payout request is already finalized" });
    }
    db.exec("BEGIN");
    try {
      db.prepare(
        `UPDATE payout_requests
         SET status = ?, provider_ref = ?, reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP
         WHERE id = ?`
      ).run(input.status, input.providerRef ?? null, moderatorId, id);
      if (input.status === "rejected") {
        db.prepare(
          "UPDATE wallets SET balance = balance + ?, updated_at = CURRENT_TIMESTAMP WHERE user_id = ?"
        ).run(existing.amount, existing.user_id);
        db.prepare(
          `INSERT INTO wallet_ledger (id, user_id, type, amount, description)
           VALUES (?, ?, 'payout_refunded', ?, ?)`
        ).run(randomUUID(), existing.user_id, existing.amount, "Payout request refunded");
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    const updated = row(
      `SELECT p.*, u.name, u.handle, u.avatar, u.color, u.status user_status, u.role,
        (SELECT COUNT(*) FROM follows f WHERE f.followed_id = u.id) followers
       FROM payout_requests p JOIN users u ON u.id = p.user_id WHERE p.id = ?`,
      id
    )!;
    return payoutDto(updated);
  });

  app.get("/me/followers", { preHandler: requireUser }, (request) => {
    const userId = (request.user as AuthPayload).sub;
    return rows(
      `${userSelect} FROM users u JOIN follows f ON f.follower_id = u.id
       WHERE f.followed_id = ? ORDER BY f.created_at DESC LIMIT 20`,
      userId
    ).map(userDto);
  });

  const streamFromRow = (record: Row) => ({
    id: String(record.stream_id),
    title: String(record.title),
    host: userDto({
      id: record.host_id,
      name: record.name,
      handle: record.handle,
      avatar: record.avatar,
      color: record.color,
      status: record.user_status,
      followers: record.followers,
    }),
    category: String(record.category),
    thumbnail: String(record.thumbnail),
    viewers: Number(record.viewers),
    live: record.stream_status === "live",
    tags: JSON.parse(String(record.tags)) as string[],
  });
  const streamSql = `SELECT s.id stream_id, s.*, s.status stream_status, u.id host_id, u.name, u.handle,
    u.avatar, u.color, u.status user_status,
    (SELECT COUNT(*) FROM follows f WHERE f.followed_id = u.id) followers
    FROM streams s JOIN users u ON u.id = s.host_id`;

  app.get("/streams", (request) => {
    const query = z
      .object({ category: z.string().optional(), q: z.string().optional() })
      .parse(request.query);
    const clauses: string[] = [];
    const values: string[] = [];
    if (query.category) {
      clauses.push("s.category = ?");
      values.push(query.category);
    }
    if (query.q) {
      clauses.push("(lower(s.title) LIKE ? OR lower(u.name) LIKE ?)");
      values.push(`%${query.q.toLowerCase()}%`, `%${query.q.toLowerCase()}%`);
    }
    const where = clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "";
    return rows(`${streamSql}${where} ORDER BY s.viewers DESC`, ...values).map(streamFromRow);
  });

  app.get("/streams/:id", (request, reply) => {
    const { id } = z.object({ id: z.string() }).parse(request.params);
    const stream = row(`${streamSql} WHERE s.id = ?`, id);
    return stream ? streamFromRow(stream) : reply.code(404).send({ message: "Stream not found" });
  });

  app.post("/streams", { preHandler: requireUser }, (request, reply) => {
    const input = z
      .object({
        title: z.string().trim().min(1).max(140),
        category: z.string().trim().min(1).max(50),
      })
      .parse(request.body);
    const id = randomUUID();
    const hostId = (request.user as AuthPayload).sub;
    db.prepare(
      `INSERT INTO streams
      (id, title, category, thumbnail, viewers, status, tags, host_id)
      VALUES (?, ?, ?, ?, 0, 'live', '[]', ?)`
    ).run(id, input.title, input.category, `https://picsum.photos/seed/${id}/600/400`, hostId);
    rows("SELECT follower_id FROM follows WHERE followed_id = ?", hostId).forEach((follower) =>
      notifyUser(
        String(follower.follower_id),
        hostId,
        "live",
        `started a live stream: ${input.title}`,
        id
      )
    );
    return reply.code(201).send(streamFromRow(row(`${streamSql} WHERE s.id = ?`, id)!));
  });

  app.patch("/streams/:id/end", { preHandler: requireUser }, (request, reply) => {
    const { id } = z.object({ id: z.string() }).parse(request.params);
    const result = db
      .prepare("UPDATE streams SET status = 'vod' WHERE id = ? AND host_id = ?")
      .run(id, (request.user as AuthPayload).sub);
    if (!result.changes) return reply.code(404).send({ message: "Stream not found" });
    return streamFromRow(row(`${streamSql} WHERE s.id = ?`, id)!);
  });

  app.get("/users/:handle", async (request, reply) => {
    const { handle } = z.object({ handle: z.string().min(1) }).parse(request.params);
    const normalizedHandle = `@${handle.replace(/^@/, "").toLowerCase()}`;
    const profile = row(`${userSelect} FROM users u WHERE lower(u.handle) = ?`, normalizedHandle);
    if (!profile) return reply.code(404).send({ message: "Profile not found" });

    const profileId = String(profile.id);
    const viewerId = await optionalUser(request);
    const stats = row(
      `SELECT
        (SELECT COUNT(*) FROM follows WHERE followed_id = ?) followers,
        (SELECT COUNT(*) FROM follows WHERE follower_id = ?) following,
        (SELECT COUNT(*) FROM streams WHERE host_id = ?) streams`,
      profileId,
      profileId,
      profileId
    );
    const profileStreams = rows(
      `${streamSql} WHERE s.host_id = ? ORDER BY s.started_at DESC`,
      profileId
    ).map(streamFromRow);
    const following = Boolean(
      row("SELECT 1 ok FROM follows WHERE follower_id = ? AND followed_id = ?", viewerId, profileId)
    );
    return { user: userDto(profile), stats, streams: profileStreams, following };
  });

  const feedFor = (viewerId: string) =>
    rows(
      `SELECT p.*, u.name, u.handle, u.avatar, u.color, u.status,
      (SELECT COUNT(*) FROM follows f WHERE f.followed_id = u.id) followers,
      p.like_count likes,
      EXISTS(SELECT 1 FROM post_likes pl WHERE pl.post_id = p.id AND pl.user_id = ?) liked
      FROM feed_posts p JOIN users u ON u.id = p.user_id
      WHERE NOT EXISTS(SELECT 1 FROM user_blocks b WHERE b.blocker_id = ? AND b.blocked_id = p.user_id)
        AND NOT EXISTS(SELECT 1 FROM user_blocks b WHERE b.blocker_id = p.user_id AND b.blocked_id = ?)
      ORDER BY p.created_at DESC`,
      viewerId,
      viewerId,
      viewerId
    ).map((post) => ({
      id: String(post.id),
      user: userDto({ ...post, id: post.user_id }),
      caption: String(post.caption),
      media: String(post.media),
      isVideo: Boolean(post.is_video),
      likes: Number(post.likes),
      liked: Boolean(post.liked),
      time: relativeTime(post.created_at),
      comments: rows(
        `SELECT c.*, u.name, u.handle, u.avatar, u.color, u.status,
          (SELECT COUNT(*) FROM follows f WHERE f.followed_id = u.id) followers
          FROM feed_comments c JOIN users u ON u.id = c.user_id WHERE c.post_id = ? ORDER BY c.created_at`,
        post.id
      ).map((comment) => ({
        id: String(comment.id),
        user: userDto({ ...comment, id: comment.user_id }),
        text: String(comment.text),
        time: relativeTime(comment.created_at),
        likes: Number(comment.like_count),
        liked: false,
      })),
    }));

  app.get("/feed", async (request) => feedFor((await optionalUser(request)) ?? ""));

  app.post("/posts/:id/comments", { preHandler: requireUser }, (request, reply) => {
    const { id: postId } = z.object({ id: z.string() }).parse(request.params);
    const { text } = textBody.parse(request.body);
    assertAllowedText(text);
    const userId = (request.user as AuthPayload).sub;
    const id = randomUUID();
    db.prepare("INSERT INTO feed_comments (id, post_id, user_id, text) VALUES (?, ?, ?, ?)").run(
      id,
      postId,
      userId,
      text
    );
    const post = row("SELECT user_id FROM feed_posts WHERE id = ?", postId);
    if (post) {
      notifyUser(String(post.user_id), userId, "comment", `commented: "${text}"`, postId);
    }
    const user = row(`${userSelect} FROM users u WHERE u.id = ?`, userId)!;
    return reply
      .code(201)
      .send({ id, user: userDto(user), text, time: "now", likes: 0, liked: false });
  });

  app.post("/posts/:id/like", { preHandler: requireUser }, (request, reply) => {
    const { id } = z.object({ id: z.string() }).parse(request.params);
    const userId = (request.user as AuthPayload).sub;
    const result = db
      .prepare("INSERT OR IGNORE INTO post_likes (post_id, user_id) VALUES (?, ?)")
      .run(id, userId);
    if (result.changes) {
      db.prepare("UPDATE feed_posts SET like_count = like_count + 1 WHERE id = ?").run(id);
      const post = row("SELECT user_id FROM feed_posts WHERE id = ?", id);
      if (post) notifyUser(String(post.user_id), userId, "like", "liked your post", id);
    }
    return reply.code(204).send();
  });
  app.delete("/posts/:id/like", { preHandler: requireUser }, (request, reply) => {
    const { id } = z.object({ id: z.string() }).parse(request.params);
    const result = db
      .prepare("DELETE FROM post_likes WHERE post_id = ? AND user_id = ?")
      .run(id, (request.user as AuthPayload).sub);
    if (result.changes) {
      db.prepare("UPDATE feed_posts SET like_count = MAX(0, like_count - 1) WHERE id = ?").run(id);
    }
    return reply.code(204).send();
  });

  app.post("/follows/:userId", { preHandler: requireUser }, (request, reply) => {
    const { userId } = z.object({ userId: z.string() }).parse(request.params);
    const followerId = (request.user as AuthPayload).sub;
    const result = db
      .prepare("INSERT OR IGNORE INTO follows (follower_id, followed_id) VALUES (?, ?)")
      .run(followerId, userId);
    if (result.changes) notifyUser(userId, followerId, "follow", "started following you", userId);
    return reply.code(204).send();
  });
  app.delete("/follows/:userId", { preHandler: requireUser }, (request, reply) => {
    const { userId } = z.object({ userId: z.string() }).parse(request.params);
    db.prepare("DELETE FROM follows WHERE follower_id = ? AND followed_id = ?").run(
      (request.user as AuthPayload).sub,
      userId
    );
    return reply.code(204).send();
  });

  app.post("/blocks/:userId", { preHandler: requireUser }, (request, reply) => {
    const { userId } = z.object({ userId: z.string() }).parse(request.params);
    const blockerId = (request.user as AuthPayload).sub;
    if (userId === blockerId) return reply.code(400).send({ message: "You cannot block yourself" });
    db.prepare("INSERT OR IGNORE INTO user_blocks (blocker_id, blocked_id) VALUES (?, ?)").run(
      blockerId,
      userId
    );
    db.prepare(
      "DELETE FROM follows WHERE (follower_id = ? AND followed_id = ?) OR (follower_id = ? AND followed_id = ?)"
    ).run(blockerId, userId, userId, blockerId);
    return reply.code(204).send();
  });

  app.delete("/blocks/:userId", { preHandler: requireUser }, (request, reply) => {
    const { userId } = z.object({ userId: z.string() }).parse(request.params);
    db.prepare("DELETE FROM user_blocks WHERE blocker_id = ? AND blocked_id = ?").run(
      (request.user as AuthPayload).sub,
      userId
    );
    return reply.code(204).send();
  });

  app.post("/reports", { preHandler: requireUser }, (request, reply) => {
    const input = reportBody.parse(request.body);
    const id = randomUUID();
    db.prepare(
      "INSERT INTO reports (id, reporter_id, reported_user_id, type, entity_id, reason) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(
      id,
      (request.user as AuthPayload).sub,
      input.reportedUserId ?? null,
      input.type,
      input.entityId ?? null,
      input.reason
    );
    return reply.code(201).send({ id, status: "open" });
  });

  app.get("/admin/reports", { preHandler: requireAdmin }, (request) => {
    const input = z
      .object({
        status: z.enum(["open", "reviewing", "resolved", "dismissed", "all"]).default("open"),
        limit: z.coerce.number().int().min(1).max(100).default(25),
      })
      .parse(request.query);
    const where = input.status === "all" ? "" : "WHERE r.status = ?";
    const values = input.status === "all" ? [input.limit] : [input.status, input.limit];
    return rows(`${reportSelect} ${where} ORDER BY r.created_at DESC LIMIT ?`, ...values).map(
      reportDto
    );
  });

  app.patch("/admin/reports/:id", { preHandler: requireAdmin }, (request, reply) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
    const input = reportReviewBody.parse(request.body);
    const moderatorId = (request.user as AuthPayload).sub;
    const result = db
      .prepare(
        `UPDATE reports
       SET status = ?, resolution_note = ?, reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP
       WHERE id = ?`
      )
      .run(input.status, input.resolutionNote ?? null, moderatorId, id);
    if (!result.changes) return reply.code(404).send({ message: "Report not found" });
    return reportDto(row(`${reportSelect} WHERE r.id = ?`, id)!);
  });

  app.get("/notifications", { preHandler: requireUser }, (request) => {
    const userId = (request.user as AuthPayload).sub;
    return rows(
      `SELECT n.*, u.name, u.handle, u.avatar, u.color, u.status,
        (SELECT COUNT(*) FROM follows f WHERE f.followed_id = u.id) followers
       FROM notifications n LEFT JOIN users u ON u.id = n.actor_id
       WHERE n.user_id = ? ORDER BY n.created_at DESC LIMIT 50`,
      userId
    ).map(notificationDto);
  });

  app.patch("/notifications/read", { preHandler: requireUser }, (request, reply) => {
    const userId = (request.user as AuthPayload).sub;
    db.prepare(
      "UPDATE notifications SET read_at = CURRENT_TIMESTAMP WHERE user_id = ? AND read_at IS NULL"
    ).run(userId);
    return reply.code(204).send();
  });

  const canAccessConversation = (conversationId: string, userId: string) =>
    Boolean(
      row(
        "SELECT 1 ok FROM conversation_members WHERE conversation_id = ? AND user_id = ?",
        conversationId,
        userId
      )
    );

  app.get("/conversations", { preHandler: requireUser }, (request) => {
    const userId = (request.user as AuthPayload).sub;
    return rows(
      `SELECT c.id, other.id user_id, other.name, other.handle, other.avatar, other.color, other.status,
      (SELECT COUNT(*) FROM follows f WHERE f.followed_id = other.id) followers,
      (SELECT text FROM direct_messages d WHERE d.conversation_id = c.id ORDER BY d.created_at DESC LIMIT 1) last_message,
      (SELECT created_at FROM direct_messages d WHERE d.conversation_id = c.id ORDER BY d.created_at DESC LIMIT 1) message_time
      FROM conversations c JOIN conversation_members mine ON mine.conversation_id = c.id AND mine.user_id = ?
      JOIN conversation_members theirs ON theirs.conversation_id = c.id AND theirs.user_id <> ?
      JOIN users other ON other.id = theirs.user_id ORDER BY c.updated_at DESC`,
      userId,
      userId
    ).map((item) => ({
      id: String(item.id),
      user: userDto({ ...item, id: item.user_id }),
      lastMessage: String(item.last_message ?? ""),
      time: relativeTime(item.message_time),
      unread: 0,
    }));
  });

  app.get("/conversations/:id/messages", { preHandler: requireUser }, (request, reply) => {
    const { id } = z.object({ id: z.string() }).parse(request.params);
    const userId = (request.user as AuthPayload).sub;
    if (!canAccessConversation(id, userId))
      return reply.code(404).send({ message: "Conversation not found" });
    return rows(
      "SELECT * FROM direct_messages WHERE conversation_id = ? ORDER BY created_at",
      id
    ).map((message) => ({
      id: String(message.id),
      fromMe: message.sender_id === userId,
      text: String(message.text),
      time: relativeTime(message.created_at),
    }));
  });

  app.post("/conversations/:id/messages", { preHandler: requireUser }, (request, reply) => {
    const { id: conversationId } = z.object({ id: z.string() }).parse(request.params);
    const { text } = textBody.parse(request.body);
    assertAllowedText(text);
    const userId = (request.user as AuthPayload).sub;
    if (!canAccessConversation(conversationId, userId))
      return reply.code(404).send({ message: "Conversation not found" });
    const blocked = row(
      `SELECT 1 ok FROM conversation_members mine
       JOIN conversation_members other ON other.conversation_id = mine.conversation_id AND other.user_id <> mine.user_id
       JOIN user_blocks b ON (b.blocker_id = mine.user_id AND b.blocked_id = other.user_id)
          OR (b.blocker_id = other.user_id AND b.blocked_id = mine.user_id)
       WHERE mine.conversation_id = ? AND mine.user_id = ?`,
      conversationId,
      userId
    );
    if (blocked) return reply.code(403).send({ message: "This conversation is blocked" });
    const id = randomUUID();
    db.prepare(
      "INSERT INTO direct_messages (id, conversation_id, sender_id, text) VALUES (?, ?, ?, ?)"
    ).run(id, conversationId, userId, text);
    db.prepare("UPDATE conversations SET updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(
      conversationId
    );
    rows(
      "SELECT user_id FROM conversation_members WHERE conversation_id = ? AND user_id <> ?",
      conversationId,
      userId
    ).forEach((target) =>
      realtime.to(`user:${target.user_id}`).emit("dm.message", {
        conversationId,
        message: { id, fromMe: false, text, time: "now" },
      })
    );
    return reply.code(201).send({ id, fromMe: true, text, time: "now" });
  });

  return app;
}
