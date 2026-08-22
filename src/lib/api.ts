import { config } from "../config";
import type {
  Conversation,
  DirectMessage,
  FeedComment,
  FeedPost,
  Stream,
  User,
  UserNotification,
} from "../types";
import { AUTH_EXPIRED_EVENT, authStorage, type StoredTokens } from "./authStorage";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly details?: unknown
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export interface AuthResponse extends StoredTokens {
  user: User;
}

export interface ProfileStats {
  followers: number;
  following: number;
  streams: number;
}

export interface PublicProfile {
  user: User;
  stats: ProfileStats;
  streams: Stream[];
  following: boolean;
}

export interface WalletLedgerEntry {
  id: string;
  type: "gift_sent" | "gift_received" | string;
  amount: number;
  description: string;
  time: string;
  createdAt: string;
  counterparty?: User;
}

export interface WalletPayout {
  id: string;
  amount: number;
  status: "pending" | "approved" | "rejected" | "paid" | string;
  provider?: string;
  providerRef?: string;
  note?: string;
  createdAt?: string;
  reviewedAt?: string;
}

export interface WalletTopup {
  id: string;
  status: "pending" | "completed" | string;
  coins: number;
  amountCents: number;
  currency: string;
  provider: string;
  providerRef: string;
  checkoutUrl?: string;
  wallet: WalletSummary;
}

export interface WalletSummary {
  balance: number;
  lifetimeReceived: number;
  ledger: WalletLedgerEntry[];
  payouts?: WalletPayout[];
}

export interface AdminPayout extends WalletPayout {
  user: User;
}

export interface SignedMediaUpload {
  id: string;
  uploadUrl: string;
  publicUrl: string;
  headers: Record<string, string>;
  maxBytes: number;
}

export interface ModerationReport {
  id: string;
  type: "user" | "stream" | "post" | "comment" | "message";
  entityId?: string;
  reason: string;
  status: "open" | "reviewing" | "resolved" | "dismissed";
  createdAt: string;
  resolutionNote?: string;
  reviewedAt?: string;
  reporter: User;
  reportedUser?: User;
}

type RequestOptions = Omit<RequestInit, "body"> & { body?: unknown };
let refreshPromise: Promise<boolean> | null = null;

async function refreshAccessToken(): Promise<boolean> {
  const refreshToken = authStorage.refreshToken();
  if (!refreshToken) return false;
  if (refreshPromise) return refreshPromise;

  refreshPromise = fetch(`${config.apiUrl}/auth/refresh`, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ refreshToken }),
  })
    .then(async (response) => {
      if (!response.ok) return false;
      authStorage.save((await response.json()) as StoredTokens);
      return true;
    })
    .catch(() => false)
    .finally(() => {
      refreshPromise = null;
    });

  const refreshed = await refreshPromise;
  if (!refreshed) {
    authStorage.clear();
    window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
  }
  return refreshed;
}

async function request<T>(
  path: string,
  options: RequestOptions = {},
  canRefresh = true
): Promise<T> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), config.apiTimeoutMs);
  const token = authStorage.accessToken();

  try {
    const response = await fetch(`${config.apiUrl}${path}`, {
      ...options,
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        ...(options.body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...options.headers,
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });

    if (response.status === 401 && canRefresh && !path.startsWith("/auth/")) {
      if (await refreshAccessToken()) return request<T>(path, options, false);
    }

    if (!response.ok) {
      const details = await response.json().catch(() => undefined);
      const message =
        typeof details === "object" && details && "message" in details
          ? String(details.message)
          : `Request failed with status ${response.status}`;
      throw new ApiError(message, response.status, details);
    }

    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new ApiError("The API request timed out", 408);
    }
    throw new ApiError(error instanceof Error ? error.message : "Unable to reach the API", 0);
  } finally {
    window.clearTimeout(timeout);
  }
}

const params = (values: Record<string, string | undefined>) => {
  const search = new URLSearchParams();
  Object.entries(values).forEach(([key, value]) => value && search.set(key, value));
  const query = search.toString();
  return query ? `?${query}` : "";
};

/** Typed REST contract. DTOs intentionally reuse the domain models in types.ts. */
export const api = {
  login: (email: string, password: string) =>
    request<AuthResponse>("/auth/login", { method: "POST", body: { email, password } }, false),
  register: (input: { name: string; handle: string; email: string; password: string }) =>
    request<AuthResponse>("/auth/register", { method: "POST", body: input }, false),
  logout: (refreshToken: string | null) =>
    request<void>("/auth/logout", { method: "POST", body: { refreshToken } }, false),
  liveToken: (room: string, role: "watch" | "publish") =>
    request<{ token: string }>("/live/token", { method: "POST", body: { room, role } }),
  session: () => request<User>("/me"),
  updateProfile: (input: { name?: string; handle?: string; avatar?: string }) =>
    request<User>("/me", { method: "PATCH", body: input }),
  signMediaUpload: (input: {
    purpose: "avatar" | "post" | "thumbnail";
    mimeType: "image/jpeg" | "image/png" | "image/webp" | "image/gif";
    sizeBytes: number;
  }) => request<SignedMediaUpload>("/media/uploads/sign", { method: "POST", body: input }),
  uploadMedia: async (signed: SignedMediaUpload, file: File) => {
    const response = await fetch(signed.uploadUrl, {
      method: "PUT",
      headers: signed.headers,
      body: file,
    });
    if (!response.ok) throw new ApiError("Media upload failed", response.status);
    return signed.publicUrl;
  },
  followers: () => request<User[]>("/me/followers"),
  profileStats: () => request<ProfileStats>("/me/stats"),
  wallet: () => request<WalletSummary>("/me/wallet"),
  topupWallet: (packageId: "starter" | "boost" | "creator") =>
    request<WalletTopup>("/me/wallet/topups", { method: "POST", body: { packageId } }),
  requestPayout: (amount: number, note?: string) =>
    request<{ id: string; status: string; amount: number; wallet: WalletSummary }>(
      "/me/wallet/payouts",
      {
        method: "POST",
        body: { amount, note },
      }
    ),
  publicProfile: (handle: string) =>
    request<PublicProfile>(`/users/${encodeURIComponent(handle.replace(/^@/, ""))}`),
  streams: (filters: { category?: string; q?: string } = {}) =>
    request<Stream[]>(`/streams${params(filters)}`),
  stream: (id: string) => request<Stream>(`/streams/${encodeURIComponent(id)}`),
  createStream: (title: string, category: string) =>
    request<Stream>("/streams", { method: "POST", body: { title, category } }),
  endStream: (id: string) =>
    request<Stream>(`/streams/${encodeURIComponent(id)}/end`, { method: "PATCH" }),
  feed: () => request<FeedPost[]>("/feed"),
  notifications: () => request<UserNotification[]>("/notifications"),
  markNotificationsRead: () => request<void>("/notifications/read", { method: "PATCH" }),
  conversations: () => request<Conversation[]>("/conversations"),
  messages: (conversationId: string) =>
    request<DirectMessage[]>(`/conversations/${encodeURIComponent(conversationId)}/messages`),
  sendMessage: (conversationId: string, text: string) =>
    request<DirectMessage>(`/conversations/${encodeURIComponent(conversationId)}/messages`, {
      method: "POST",
      body: { text },
    }),
  addComment: (postId: string, text: string) =>
    request<FeedComment>(`/posts/${encodeURIComponent(postId)}/comments`, {
      method: "POST",
      body: { text },
    }),
  setPostLike: (postId: string, liked: boolean) =>
    request<void>(`/posts/${encodeURIComponent(postId)}/like`, {
      method: liked ? "POST" : "DELETE",
    }),
  setFollow: (userId: string, following: boolean) =>
    request<void>(`/follows/${encodeURIComponent(userId)}`, {
      method: following ? "POST" : "DELETE",
    }),
  setBlock: (userId: string, blocked: boolean) =>
    request<void>(`/blocks/${encodeURIComponent(userId)}`, {
      method: blocked ? "POST" : "DELETE",
    }),
  report: (input: {
    reportedUserId?: string;
    type: "user" | "stream" | "post" | "comment" | "message";
    entityId?: string;
    reason: string;
  }) => request<{ id: string; status: "open" }>("/reports", { method: "POST", body: input }),
  adminReports: (status: "open" | "reviewing" | "resolved" | "dismissed" | "all" = "open") =>
    request<ModerationReport[]>(`/admin/reports${params({ status })}`),
  updateAdminReport: (
    id: string,
    input: { status: "open" | "reviewing" | "resolved" | "dismissed"; resolutionNote?: string }
  ) =>
    request<ModerationReport>(`/admin/reports/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: input,
    }),
  adminPayouts: (status: "pending" | "approved" | "rejected" | "paid" | "all" = "pending") =>
    request<AdminPayout[]>(`/admin/payouts${params({ status })}`),
  updateAdminPayout: (
    id: string,
    input: { status: "approved" | "rejected" | "paid"; providerRef?: string }
  ) =>
    request<AdminPayout>(`/admin/payouts/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: input,
    }),
  savePushSubscription: (subscription: {
    endpoint: string;
    keys: { p256dh: string; auth: string };
  }) => request<void>("/push/subscriptions", { method: "POST", body: subscription }),
  deletePushSubscription: (endpoint: string) =>
    request<void>("/push/subscriptions", { method: "DELETE", body: { endpoint } }),
};
