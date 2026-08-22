// @vitest-environment node

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { io as socketClient, type Socket } from "socket.io-client";
import { buildApp } from "./app";
import { db, row } from "./db";
import { seedDatabase } from "./seed";

let app: FastifyInstance;
let accessToken: string;
let socketUrl: string;

beforeAll(async () => {
  await seedDatabase();
  app = await buildApp();
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address() as AddressInfo;
  socketUrl = `http://127.0.0.1:${address.port}`;
  const response = await app.inject({
    method: "POST",
    url: "/auth/login",
    payload: { email: "demo@streamly.local", password: "streamly-demo" },
  });
  accessToken = response.json<{ accessToken: string }>().accessToken;
});

afterAll(async () => {
  await app.close();
  db.close();
});

describe("Streamly API", () => {
  it("reports health and serves public filtered streams", async () => {
    const health = await app.inject({ method: "GET", url: "/health" });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toEqual({ status: "ok" });

    const streams = await app.inject({ method: "GET", url: "/streams?category=Gaming" });
    expect(streams.statusCode).toBe(200);
    const items = streams.json<Array<{ category: string }>>();
    expect(items.every((stream) => stream.category === "Gaming")).toBe(true);

    const feed = await app.inject({ method: "GET", url: "/feed" });
    expect(feed.statusCode).toBe(200);
    expect(feed.json<unknown[]>()).not.toHaveLength(0);

    const profile = await app.inject({ method: "GET", url: "/users/arianova" });
    expect(profile.statusCode).toBe(200);
  });

  it("fans out realtime direct-message typing and new messages", async () => {
    const targetLogin = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: "u1@streamly.local", password: "streamly-demo" },
    });
    const targetToken = targetLogin.json<{ accessToken: string }>().accessToken;
    const caller: Socket = socketClient(socketUrl, {
      path: "/socket.io",
      auth: { token: accessToken },
      transports: ["websocket"],
      forceNew: true,
    });
    const target: Socket = socketClient(socketUrl, {
      path: "/socket.io",
      auth: { token: targetToken },
      transports: ["websocket"],
      forceNew: true,
    });
    try {
      await Promise.all(
        [caller, target].map(
          (socket) =>
            new Promise<void>((resolve, reject) => {
              socket.once("connect", resolve);
              socket.once("connect_error", reject);
            })
        )
      );
      const typing = new Promise<{ conversationId: string; typing: boolean }>((resolve) =>
        target.once("dm.typing", resolve)
      );
      caller.emit("dm.typing", { conversationId: "c1", typing: true });
      await expect(typing).resolves.toMatchObject({ conversationId: "c1", typing: true });

      const incoming = new Promise<{ conversationId: string; message: { text: string } }>(
        (resolve) => target.once("dm.message", resolve)
      );
      const sent = await app.inject({
        method: "POST",
        url: "/conversations/c1/messages",
        headers: { authorization: `Bearer ${accessToken}` },
        payload: { text: "Realtime DM fanout" },
      });
      expect(sent.statusCode).toBe(201);
      await expect(incoming).resolves.toMatchObject({
        conversationId: "c1",
        message: { text: "Realtime DM fanout" },
      });
    } finally {
      caller.disconnect();
      target.disconnect();
    }
  });

  it("delivers authenticated realtime call invites to the target user", async () => {
    const targetLogin = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: "u1@streamly.local", password: "streamly-demo" },
    });
    const targetToken = targetLogin.json<{ accessToken: string }>().accessToken;
    const caller: Socket = socketClient(socketUrl, {
      path: "/socket.io",
      auth: { token: accessToken },
      transports: ["websocket"],
      forceNew: true,
    });
    const target: Socket = socketClient(socketUrl, {
      path: "/socket.io",
      auth: { token: targetToken },
      transports: ["websocket"],
      forceNew: true,
    });
    try {
      await Promise.all(
        [caller, target].map(
          (socket) =>
            new Promise<void>((resolve, reject) => {
              socket.once("connect", resolve);
              socket.once("connect_error", reject);
            })
        )
      );
      const incoming = new Promise<{ caller: { id: string }; audioOnly: boolean; roomId: string }>(
        (resolve) => target.once("call.invite", resolve)
      );
      const ack = new Promise<{ ok: true; invite: { roomId: string } }>((resolve) => {
        caller.emit("call.invite", { toUserId: "u1", audioOnly: true }, resolve);
      });

      await expect(ack).resolves.toMatchObject({ ok: true });
      await expect(incoming).resolves.toMatchObject({
        caller: { id: "me" },
        audioOnly: true,
        roomId: expect.stringMatching(/^call-/),
      });
      const notifications = await app.inject({
        method: "GET",
        url: "/notifications",
        headers: { authorization: `Bearer ${targetToken}` },
      });
      expect(notifications.json<Array<{ type: string; unread: boolean }>>()[0]).toMatchObject({
        type: "call",
        unread: true,
      });
    } finally {
      caller.disconnect();
      target.disconnect();
    }
  });

  it("broadcasts and persists realtime room chat for guests", async () => {
    const socket: Socket = socketClient(socketUrl, {
      path: "/socket.io",
      transports: ["websocket"],
      forceNew: true,
    });
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once("connect", resolve);
        socket.once("connect_error", reject);
      });
      const history = new Promise<unknown[]>((resolve) => socket.once("chat.history", resolve));
      socket.emit("room.join", { streamId: "s1" });
      await expect(history).resolves.toEqual(expect.any(Array));

      const incoming = new Promise<{ text: string }>((resolve) =>
        socket.once("chat.message", resolve)
      );
      socket.emit("chat.send", { streamId: "s1", text: "realtime integration" });
      await expect(incoming).resolves.toMatchObject({ text: "realtime integration" });
      expect(
        row(
          "SELECT text FROM live_messages WHERE stream_id = ? ORDER BY created_at DESC LIMIT 1",
          "s1"
        )?.text
      ).toBe("realtime integration");

      const guestGiftError = new Promise<string>((resolve) => socket.once("room.error", resolve));
      socket.emit("gift.send", { streamId: "s1", giftId: "rose" });
      await expect(guestGiftError).resolves.toMatch(/sign in/i);
    } finally {
      socket.disconnect();
    }
  });

  it("creates signed media upload sessions and serves uploaded files", async () => {
    const headers = { authorization: `Bearer ${accessToken}` };
    const signed = await app.inject({
      method: "POST",
      url: "/media/uploads/sign",
      headers,
      payload: { purpose: "avatar", mimeType: "image/png", sizeBytes: 16 },
    });
    expect(signed.statusCode).toBe(201);
    const upload = signed.json<{ id: string; uploadUrl: string; publicUrl: string }>();
    expect(upload.publicUrl).toContain(`/media/uploads/${upload.id}`);

    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const stored = await app.inject({
      method: "PUT",
      url: upload.uploadUrl.replace(/^\/api/, ""),
      headers: { "content-type": "image/png" },
      payload: png,
    });
    expect(stored.statusCode).toBe(204);
    expect(row("SELECT status FROM media_uploads WHERE id = ?", upload.id)?.status).toBe(
      "uploaded"
    );

    const served = await app.inject({ method: "GET", url: `/media/uploads/${upload.id}` });
    expect(served.statusCode).toBe(200);
    expect(served.headers["content-type"]).toContain("image/png");
    expect(Buffer.from(served.rawPayload).equals(png)).toBe(true);
  });

  it("supports wallet top-up and payout provider flows", async () => {
    const unique = randomUUID().slice(0, 8);
    const registration = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: {
        name: "Wallet Tester",
        handle: `wallet_${unique}`,
        email: `wallet-${unique}@example.com`,
        password: "password123",
      },
    });
    const token = registration.json<{ accessToken: string }>().accessToken;
    const headers = { authorization: `Bearer ${token}` };

    const topup = await app.inject({
      method: "POST",
      url: "/me/wallet/topups",
      headers,
      payload: { packageId: "starter" },
    });
    expect(topup.statusCode).toBe(201);
    expect(topup.json<{ status: string; wallet: { balance: number } }>()).toMatchObject({
      status: "completed",
      wallet: { balance: 1000 },
    });

    const payout = await app.inject({
      method: "POST",
      url: "/me/wallet/payouts",
      headers,
      payload: { amount: 250, note: "Test payout" },
    });
    expect(payout.statusCode).toBe(201);
    const payoutId = payout.json<{ id: string; wallet: { balance: number } }>().id;
    expect(payout.json<{ wallet: { balance: number } }>().wallet.balance).toBe(750);

    const adminHeaders = { authorization: `Bearer ${accessToken}` };
    const queue = await app.inject({ method: "GET", url: "/admin/payouts", headers: adminHeaders });
    expect(queue.statusCode).toBe(200);
    expect(queue.json<Array<{ id: string; user: { handle: string } }>>()[0]).toMatchObject({
      id: payoutId,
      user: { handle: `@wallet_${unique}` },
    });

    const approved = await app.inject({
      method: "PATCH",
      url: `/admin/payouts/${payoutId}`,
      headers: adminHeaders,
      payload: { status: "approved", providerRef: "po_test_123" },
    });
    expect(approved.statusCode).toBe(200);
    expect(
      row("SELECT status, provider_ref FROM payout_requests WHERE id = ?", payoutId)
    ).toMatchObject({
      status: "approved",
      provider_ref: "po_test_123",
    });
  });

  it("completes pending wallet top-ups from provider webhooks idempotently", async () => {
    const originalProvider = process.env.WALLET_PROVIDER;
    const originalCheckoutBase = process.env.WALLET_CHECKOUT_BASE_URL;
    const originalSecret = process.env.WALLET_WEBHOOK_SECRET;
    process.env.WALLET_PROVIDER = "stripe";
    process.env.WALLET_CHECKOUT_BASE_URL = "https://checkout.example/pay";
    process.env.WALLET_WEBHOOK_SECRET = "wallet-secret";
    try {
      const unique = randomUUID().slice(0, 8);
      const registration = await app.inject({
        method: "POST",
        url: "/auth/register",
        payload: {
          name: "Webhook Wallet",
          handle: `hook_${unique}`,
          email: `hook-${unique}@example.com`,
          password: "password123",
        },
      });
      const userId = registration.json<{ user: { id: string } }>().user.id;
      const token = registration.json<{ accessToken: string }>().accessToken;
      const topup = await app.inject({
        method: "POST",
        url: "/me/wallet/topups",
        headers: { authorization: `Bearer ${token}` },
        payload: { packageId: "starter" },
      });
      expect(topup.statusCode).toBe(201);
      const providerRef = topup.json<{ providerRef: string; status: string; checkoutUrl: string }>()
        .providerRef;
      expect(topup.json<{ status: string; checkoutUrl: string }>()).toMatchObject({
        status: "pending",
        checkoutUrl: expect.stringContaining("https://checkout.example/pay/"),
      });
      expect(row("SELECT balance FROM wallets WHERE user_id = ?", userId)?.balance).toBe(500);

      const rejected = await app.inject({
        method: "POST",
        url: "/wallet/topups/webhook",
        payload: { providerRef, status: "completed" },
      });
      expect(rejected.statusCode).toBe(401);

      for (let index = 0; index < 2; index += 1) {
        const completed = await app.inject({
          method: "POST",
          url: "/wallet/topups/webhook",
          headers: { "x-wallet-webhook-secret": "wallet-secret" },
          payload: { providerRef, status: "completed" },
        });
        expect(completed.statusCode).toBe(200);
      }
      expect(row("SELECT balance FROM wallets WHERE user_id = ?", userId)?.balance).toBe(1000);
      expect(
        row(
          "SELECT COUNT(*) total FROM wallet_ledger WHERE user_id = ? AND type = 'top_up'",
          userId
        )?.total
      ).toBe(1);
    } finally {
      process.env.WALLET_PROVIDER = originalProvider;
      process.env.WALLET_CHECKOUT_BASE_URL = originalCheckoutBase;
      process.env.WALLET_WEBHOOK_SECRET = originalSecret;
    }
  });

  it("debits wallets and records gift ledger entries", async () => {
    const viewer: Socket = socketClient(socketUrl, {
      path: "/socket.io",
      auth: { token: accessToken },
      transports: ["websocket"],
      forceNew: true,
    });
    try {
      await new Promise<void>((resolve, reject) => {
        viewer.once("connect", resolve);
        viewer.once("connect_error", reject);
      });
      viewer.emit("room.join", { streamId: "s1" });
      const senderBefore = Number(
        row("SELECT balance FROM wallets WHERE user_id = ?", "me")?.balance
      );
      const hostBefore = Number(
        row("SELECT balance FROM wallets WHERE user_id = ?", "u1")?.balance
      );
      const gift = new Promise<{ gift: { id: string; coins: number }; user: { id: string } }>(
        (resolve) => viewer.once("gift", resolve)
      );
      viewer.emit("gift.send", { streamId: "s1", giftId: "rose" });
      await expect(gift).resolves.toMatchObject({
        gift: { id: "rose", coins: 10 },
        user: { id: "me" },
      });
      expect(row("SELECT balance FROM wallets WHERE user_id = ?", "me")?.balance).toBe(
        senderBefore - 10
      );
      expect(row("SELECT balance FROM wallets WHERE user_id = ?", "u1")?.balance).toBe(
        hostBefore + 10
      );
      expect(
        row(
          "SELECT type, amount FROM wallet_ledger WHERE user_id = ? ORDER BY created_at DESC LIMIT 1",
          "me"
        )
      ).toMatchObject({ type: "gift_sent", amount: 10 });
    } finally {
      viewer.disconnect();
    }
  });

  it("allows stream hosts to moderate live chat messages", async () => {
    const hostLogin = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: "u1@streamly.local", password: "streamly-demo" },
    });
    const hostToken = hostLogin.json<{ accessToken: string }>().accessToken;
    const host: Socket = socketClient(socketUrl, {
      path: "/socket.io",
      auth: { token: hostToken },
      transports: ["websocket"],
      forceNew: true,
    });
    const guest: Socket = socketClient(socketUrl, {
      path: "/socket.io",
      transports: ["websocket"],
      forceNew: true,
    });
    try {
      await Promise.all(
        [host, guest].map(
          (socket) =>
            new Promise<void>((resolve, reject) => {
              socket.once("connect", resolve);
              socket.once("connect_error", reject);
            })
        )
      );
      host.emit("room.join", { streamId: "s1" });
      guest.emit("room.join", { streamId: "s1" });
      const message = new Promise<{ id: string; text: string }>((resolve) =>
        host.once("chat.message", resolve)
      );
      guest.emit("chat.send", { streamId: "s1", text: "please moderate me" });
      const sent = await message;
      const deleted = new Promise<{ messageId: string }>((resolve) =>
        guest.once("chat.deleted", resolve)
      );
      host.emit("room.moderate", { streamId: "s1", action: "delete", messageId: sent.id });
      await expect(deleted).resolves.toEqual({ messageId: sent.id });
      expect(
        row("SELECT hidden_at FROM live_messages WHERE id = ?", sent.id)?.hidden_at
      ).toBeTruthy();
    } finally {
      host.disconnect();
      guest.disconnect();
    }
  });

  it("creates and clears persisted social notifications", async () => {
    const unique = randomUUID().slice(0, 8);
    const followerLogin = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: {
        name: "Notification Tester",
        handle: `notif_${unique}`,
        email: `notif-${unique}@example.com`,
        password: "password123",
      },
    });
    const followerToken = followerLogin.json<{ accessToken: string }>().accessToken;
    const follow = await app.inject({
      method: "POST",
      url: "/follows/me",
      headers: { authorization: `Bearer ${followerToken}` },
    });
    expect(follow.statusCode).toBe(204);

    const headers = { authorization: `Bearer ${accessToken}` };
    const notifications = await app.inject({ method: "GET", url: "/notifications", headers });
    expect(notifications.statusCode).toBe(200);
    expect(notifications.json<Array<{ type: string; unread: boolean }>>()[0]).toMatchObject({
      type: "follow",
      unread: true,
    });

    const read = await app.inject({ method: "PATCH", url: "/notifications/read", headers });
    expect(read.statusCode).toBe(204);
    const cleared = await app.inject({ method: "GET", url: "/notifications", headers });
    expect(cleared.json<Array<{ unread: boolean }>>().every((note) => !note.unread)).toBe(true);
  });

  it("blocks, reports, and rejects moderated text", async () => {
    const unique = randomUUID().slice(0, 8);
    const registration = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: {
        name: "Safety Tester",
        handle: `safety_${unique}`,
        email: `safety-${unique}@example.com`,
        password: "password123",
      },
    });
    const token = registration.json<{ accessToken: string }>().accessToken;
    const headers = { authorization: `Bearer ${token}` };

    const blockedComment = await app.inject({
      method: "POST",
      url: "/posts/p1/comments",
      headers,
      payload: { text: "visit spamlink now" },
    });
    expect(blockedComment.statusCode).toBe(422);

    const report = await app.inject({
      method: "POST",
      url: "/reports",
      headers,
      payload: { reportedUserId: "u1", type: "post", entityId: "p1", reason: "Spam in chat" },
    });
    expect(report.statusCode).toBe(201);
    const reportId = report.json<{ id: string }>().id;
    expect(row("SELECT status FROM reports WHERE id = ?", reportId)?.status).toBe("open");

    const forbiddenQueue = await app.inject({ method: "GET", url: "/admin/reports", headers });
    expect(forbiddenQueue.statusCode).toBe(403);

    const adminHeaders = { authorization: `Bearer ${accessToken}` };
    const queue = await app.inject({ method: "GET", url: "/admin/reports", headers: adminHeaders });
    expect(queue.statusCode).toBe(200);
    expect(queue.json<Array<{ id: string; reporter: { id: string } }>>()[0]).toMatchObject({
      id: reportId,
      reporter: { id: registration.json<{ user: { id: string } }>().user.id },
    });
    const reviewed = await app.inject({
      method: "PATCH",
      url: `/admin/reports/${reportId}`,
      headers: adminHeaders,
      payload: { status: "resolved", resolutionNote: "Reviewed in test" },
    });
    expect(reviewed.statusCode).toBe(200);
    expect(row("SELECT status, resolution_note FROM reports WHERE id = ?", reportId)).toMatchObject(
      {
        status: "resolved",
        resolution_note: "Reviewed in test",
      }
    );

    const block = await app.inject({ method: "POST", url: "/blocks/u1", headers });
    expect(block.statusCode).toBe(204);
    const feed = await app.inject({ method: "GET", url: "/feed", headers });
    expect(feed.json<Array<{ user: { id: string } }>>().some((post) => post.user.id === "u1")).toBe(
      false
    );
  });

  it("stores and removes authenticated push subscriptions", async () => {
    const headers = { authorization: `Bearer ${accessToken}`, "user-agent": "vitest" };
    const payload = {
      endpoint: "https://push.example.test/subscription/1",
      keys: { p256dh: "public-key", auth: "auth-secret" },
    };
    const created = await app.inject({
      method: "POST",
      url: "/push/subscriptions",
      headers,
      payload,
    });
    expect(created.statusCode).toBe(204);
    expect(
      row("SELECT user_id FROM push_subscriptions WHERE endpoint = ?", payload.endpoint)?.user_id
    ).toBe("me");

    const unique = randomUUID().slice(0, 8);
    const actorLogin = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: {
        name: "Push Actor",
        handle: `push_${unique}`,
        email: `push-${unique}@example.com`,
        password: "password123",
      },
    });
    const actorToken = actorLogin.json<{ accessToken: string }>().accessToken;
    await app.inject({
      method: "POST",
      url: "/follows/me",
      headers: { authorization: `Bearer ${actorToken}` },
    });
    expect(row("SELECT id FROM push_deliveries WHERE user_id = ?", "me")).toBeTruthy();

    const processed = await app.inject({
      method: "POST",
      url: "/push/deliveries/process",
      headers,
      payload: { limit: 5 },
    });
    expect(processed.statusCode).toBe(200);
    expect(processed.json<{ processed: number; skipped: number }>().processed).toBeGreaterThan(0);
    expect(processed.json<{ skipped: number }>().skipped).toBeGreaterThan(0);

    const removed = await app.inject({
      method: "DELETE",
      url: "/push/subscriptions",
      headers,
      payload: { endpoint: payload.endpoint },
    });
    expect(removed.statusCode).toBe(204);
    expect(
      row("SELECT id FROM push_subscriptions WHERE endpoint = ?", payload.endpoint)
    ).toBeUndefined();
  });

  it("collects first-party analytics events with optional identity", async () => {
    const anonymous = await app.inject({
      method: "POST",
      url: "/analytics",
      headers: { "user-agent": "vitest" },
      payload: {
        event: "watch_stream",
        props: { streamId: "s1" },
        sessionId: "test-session",
        page: "/live/s1",
      },
    });
    expect(anonymous.statusCode).toBe(204);
    expect(
      row("SELECT event FROM analytics_events WHERE session_id = ?", "test-session")?.event
    ).toBe("watch_stream");

    const identified = await app.inject({
      method: "POST",
      url: "/analytics",
      headers: { authorization: `Bearer ${accessToken}` },
      payload: { event: "chat_send", props: { length: 12 }, sessionId: "auth-session" },
    });
    expect(identified.statusCode).toBe(204);
    expect(
      row("SELECT user_id FROM analytics_events WHERE session_id = ?", "auth-session")?.user_id
    ).toBe("me");

    const exported = await app.inject({
      method: "GET",
      url: "/analytics/export.csv?limit=10",
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(exported.statusCode).toBe(200);
    expect(exported.body).toContain("chat_send");
    expect(exported.headers["content-type"]).toContain("text/csv");
  });

  it("protects private endpoints and publisher media tokens", async () => {
    const response = await app.inject({ method: "GET", url: "/me" });
    expect(response.statusCode).toBe(401);

    const publishToken = await app.inject({
      method: "POST",
      url: "/live/token",
      payload: { room: "broadcast", role: "publish" },
    });
    expect(publishToken.statusCode).toBe(401);
  });

  it("issues scoped viewer and publisher media tokens when LiveKit is configured", async () => {
    const previousKey = process.env.LIVEKIT_API_KEY;
    const previousSecret = process.env.LIVEKIT_API_SECRET;
    process.env.LIVEKIT_API_KEY = "test-api-key";
    process.env.LIVEKIT_API_SECRET = "test-secret-that-is-at-least-thirty-two-characters";
    try {
      const viewer = await app.inject({
        method: "POST",
        url: "/live/token",
        payload: { room: "s1", role: "watch" },
      });
      expect(viewer.statusCode).toBe(200);
      expect(viewer.json<{ token: string }>().token.split(".")).toHaveLength(3);

      const publisher = await app.inject({
        method: "POST",
        url: "/live/token",
        headers: { authorization: `Bearer ${accessToken}` },
        payload: { room: "broadcast", role: "publish" },
      });
      expect(publisher.statusCode).toBe(200);
      expect(publisher.json<{ token: string }>().token.split(".")).toHaveLength(3);
    } finally {
      if (previousKey === undefined) delete process.env.LIVEKIT_API_KEY;
      else process.env.LIVEKIT_API_KEY = previousKey;
      if (previousSecret === undefined) delete process.env.LIVEKIT_API_SECRET;
      else process.env.LIVEKIT_API_SECRET = previousSecret;
    }
  });

  it("rotates refresh tokens and rejects reuse", async () => {
    const login = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: "demo@streamly.local", password: "streamly-demo" },
    });
    const oldRefreshToken = login.json<{ refreshToken: string }>().refreshToken;
    const rotated = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      payload: { refreshToken: oldRefreshToken },
    });
    expect(rotated.statusCode).toBe(200);
    expect(rotated.json<{ refreshToken: string }>().refreshToken).not.toBe(oldRefreshToken);

    const reused = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      payload: { refreshToken: oldRefreshToken },
    });
    expect(reused.statusCode).toBe(401);
  });

  it("creates a unique broadcast and marks it ended for its owner", async () => {
    const headers = { authorization: `Bearer ${accessToken}` };
    const created = await app.inject({
      method: "POST",
      url: "/streams",
      headers,
      payload: { title: "Integration Broadcast", category: "Tech" },
    });
    expect(created.statusCode).toBe(201);
    const stream = created.json<{ id: string; live: boolean; title: string }>();
    expect(stream).toMatchObject({ live: true, title: "Integration Broadcast" });

    const ended = await app.inject({
      method: "PATCH",
      url: `/streams/${stream.id}/end`,
      headers,
    });
    expect(ended.statusCode).toBe(200);
    expect(ended.json<{ live: boolean }>().live).toBe(false);
  });

  it("persists profile edits for a registered user", async () => {
    const unique = randomUUID().slice(0, 8);
    const registration = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: {
        name: "Profile Tester",
        handle: `tester_${unique}`,
        email: `tester-${unique}@example.com`,
        password: "password123",
      },
    });
    const token = registration.json<{ accessToken: string }>().accessToken;
    const headers = { authorization: `Bearer ${token}` };
    const updated = await app.inject({
      method: "PATCH",
      url: "/me",
      headers,
      payload: { name: "Updated Creator", handle: `updated.${unique}` },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json<{ name: string; handle: string }>()).toMatchObject({
      name: "Updated Creator",
      handle: `@updated.${unique}`,
    });

    const restored = await app.inject({ method: "GET", url: "/me", headers });
    expect(restored.json<{ name: string }>().name).toBe("Updated Creator");
  });

  it("authenticates the seeded user and returns persisted social data", async () => {
    const headers = { authorization: `Bearer ${accessToken}` };
    const me = await app.inject({ method: "GET", url: "/me", headers });
    expect(me.statusCode).toBe(200);
    expect(me.json<{ handle: string }>().handle).toBe("@you");

    const feed = await app.inject({ method: "GET", url: "/feed", headers });
    expect(feed.statusCode).toBe(200);
    expect(feed.json<unknown[]>()).not.toHaveLength(0);

    const conversations = await app.inject({ method: "GET", url: "/conversations", headers });
    expect(conversations.statusCode).toBe(200);
    expect(conversations.json<unknown[]>()).not.toHaveLength(0);

    const profile = await app.inject({ method: "GET", url: "/users/arianova", headers });
    expect(profile.statusCode).toBe(200);
    expect(profile.json<{ user: { handle: string }; streams: unknown[] }>()).toMatchObject({
      user: { handle: "@arianova" },
    });
    expect(profile.json<{ streams: unknown[] }>().streams).not.toHaveLength(0);
  });
});
