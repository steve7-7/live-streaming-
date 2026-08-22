import { randomUUID } from "node:crypto";
import webPush from "web-push";
import { db, rows } from "./db";

export interface PushPayload {
  title: string;
  body: string;
  url?: string;
  icon?: string;
}

export function enqueuePushForUser(userId: string, notificationId: string, payload: PushPayload) {
  const subscriptions = rows("SELECT id FROM push_subscriptions WHERE user_id = ?", userId);
  const insert = db.prepare(
    `INSERT INTO push_deliveries (id, notification_id, subscription_id, user_id, payload)
     VALUES (?, ?, ?, ?, ?)`
  );
  subscriptions.forEach((subscription) =>
    insert.run(randomUUID(), notificationId, subscription.id, userId, JSON.stringify(payload))
  );
  return subscriptions.length;
}

const vapidConfig = () => {
  const subject = process.env.WEB_PUSH_SUBJECT;
  const publicKey = process.env.VAPID_PUBLIC_KEY ?? process.env.WEB_PUSH_PUBLIC_KEY;
  const privateKey = process.env.WEB_PUSH_PRIVATE_KEY;
  if (!subject || !publicKey || !privateKey) return null;
  webPush.setVapidDetails(subject, publicKey, privateKey);
  return { subject, publicKey, privateKey };
};

export async function processPushDeliveryBatch(limit = 25) {
  const pending = rows(
    `SELECT d.id, d.payload, d.subscription_id, s.endpoint, s.p256dh, s.auth
     FROM push_deliveries d JOIN push_subscriptions s ON s.id = d.subscription_id
     WHERE d.status = 'pending'
     ORDER BY d.created_at ASC LIMIT ?`,
    limit
  );

  if (!vapidConfig()) {
    pending.forEach((delivery) =>
      db
        .prepare(
          `UPDATE push_deliveries
         SET status = 'skipped', attempts = attempts + 1, updated_at = CURRENT_TIMESTAMP,
             last_error = 'WEB_PUSH_SUBJECT, VAPID_PUBLIC_KEY, and WEB_PUSH_PRIVATE_KEY are not configured'
         WHERE id = ?`
        )
        .run(delivery.id)
    );
    return { processed: pending.length, delivered: 0, failed: 0, skipped: pending.length };
  }

  let delivered = 0;
  let failed = 0;
  for (const delivery of pending) {
    try {
      await webPush.sendNotification(
        {
          endpoint: String(delivery.endpoint),
          keys: { p256dh: String(delivery.p256dh), auth: String(delivery.auth) },
        },
        String(delivery.payload),
        { TTL: 60 * 60 }
      );
      delivered += 1;
      db.prepare(
        `UPDATE push_deliveries
         SET status = 'delivered', attempts = attempts + 1, updated_at = CURRENT_TIMESTAMP,
             delivered_at = CURRENT_TIMESTAMP, last_error = NULL
         WHERE id = ?`
      ).run(delivery.id);
    } catch (error) {
      failed += 1;
      const statusCode =
        typeof error === "object" && error && "statusCode" in error
          ? Number(error.statusCode)
          : undefined;
      if (statusCode === 404 || statusCode === 410) {
        db.prepare("DELETE FROM push_subscriptions WHERE id = ?").run(delivery.subscription_id);
      }
      db.prepare(
        `UPDATE push_deliveries
         SET status = 'failed', attempts = attempts + 1, updated_at = CURRENT_TIMESTAMP,
             last_error = ?
         WHERE id = ?`
      ).run(error instanceof Error ? error.message : "Push delivery failed", delivery.id);
    }
  }

  return { processed: pending.length, delivered, failed, skipped: 0 };
}
