import { useQuery } from "@tanstack/react-query";
import { config } from "../config";
import { conversations, dmThreads, feedPosts, me, streams, users } from "../data";
import type { UserNotification } from "../types";
import { api, type PublicProfile } from "../lib/api";
import { authStorage } from "../lib/authStorage";

export interface StreamFilters {
  category?: string;
  q?: string;
}

const demoStreams = ({ category, q }: StreamFilters) => {
  const term = q?.trim().toLowerCase();
  return streams.filter(
    (stream) =>
      (!category || category === "All" || stream.category === category) &&
      (!term ||
        stream.title.toLowerCase().includes(term) ||
        stream.host.name.toLowerCase().includes(term))
  );
};

export const queryKeys = {
  session: ["session"] as const,
  followers: ["followers"] as const,
  profileStats: ["profile-stats"] as const,
  wallet: ["wallet"] as const,
  publicProfile: (handle: string) => ["public-profile", handle] as const,
  streams: (filters: StreamFilters = {}) => ["streams", filters] as const,
  stream: (id: string) => ["stream", id] as const,
  feed: ["feed"] as const,
  notifications: ["notifications"] as const,
  conversations: ["conversations"] as const,
  messages: (conversationId: string) => ["messages", conversationId] as const,
  adminReports: (status: string) => ["admin-reports", status] as const,
  adminPayouts: (status: string) => ["admin-payouts", status] as const,
};

/**
 * Query hooks are the only production-facing data imports. Fixtures are supplied as
 * initial data while VITE_ENABLE_API is false, preserving the offline demo and tests.
 */
export function useSession() {
  return useQuery({
    queryKey: queryKeys.session,
    queryFn: api.session,
    initialData: config.enableApi ? undefined : me,
    enabled: config.enableApi && authStorage.hasSession(),
  });
}

export function useFollowers() {
  return useQuery({
    queryKey: queryKeys.followers,
    queryFn: api.followers,
    initialData: config.enableApi ? undefined : users,
    enabled: config.enableApi,
  });
}

export function useProfileStats() {
  return useQuery({
    queryKey: queryKeys.profileStats,
    queryFn: api.profileStats,
    initialData: config.enableApi
      ? undefined
      : { followers: me.followers, following: 348, streams: 27 },
    enabled: config.enableApi,
  });
}

export function useWallet(enabled = true) {
  return useQuery({
    queryKey: queryKeys.wallet,
    queryFn: api.wallet,
    initialData: config.enableApi
      ? undefined
      : {
          balance: 2500,
          lifetimeReceived: 1840,
          ledger: [
            {
              id: "demo-wallet-1",
              type: "gift_received",
              amount: 100,
              description: "Received Diamond",
              time: "2h",
              createdAt: new Date().toISOString(),
              counterparty: users[0],
            },
          ],
        },
    enabled: config.enableApi && authStorage.hasSession() && enabled,
  });
}

export function usePublicProfile(handle: string) {
  const normalized = `@${handle.replace(/^@/, "").toLowerCase()}`;
  const fixtureUser = users.find((user) => user.handle.toLowerCase() === normalized);
  const fixtureStreams = fixtureUser
    ? streams.filter((stream) => stream.host.id === fixtureUser.id)
    : [];
  const fixtureProfile: PublicProfile | null = fixtureUser
    ? {
        user: fixtureUser,
        stats: {
          followers: fixtureUser.followers,
          following: 0,
          streams: fixtureStreams.length,
        },
        streams: fixtureStreams,
        following: false,
      }
    : null;

  return useQuery<PublicProfile | null>({
    queryKey: queryKeys.publicProfile(normalized),
    queryFn: () => api.publicProfile(normalized),
    initialData: config.enableApi ? undefined : fixtureProfile,
    enabled: config.enableApi,
  });
}

export function useStreams(filters: StreamFilters = {}) {
  return useQuery({
    queryKey: queryKeys.streams(filters),
    queryFn: () => api.streams(filters),
    initialData: config.enableApi ? undefined : demoStreams(filters),
    enabled: config.enableApi,
  });
}

export function useStream(id: string | undefined) {
  return useQuery({
    queryKey: queryKeys.stream(id ?? ""),
    queryFn: () => api.stream(id!),
    initialData: config.enableApi ? undefined : streams.find((stream) => stream.id === id),
    enabled: config.enableApi && Boolean(id),
  });
}

export function useFeed() {
  return useQuery({
    queryKey: queryKeys.feed,
    queryFn: api.feed,
    initialData: config.enableApi ? undefined : feedPosts,
    enabled: config.enableApi,
  });
}

const demoNotifications = (): UserNotification[] => [
  {
    id: "n1",
    user: users[0],
    text: "started a live stream",
    time: "now",
    type: "live",
    unread: true,
    entityId: "s1",
  },
  {
    id: "n2",
    user: users[3],
    text: "liked your broadcast",
    time: "5m",
    type: "like",
    unread: true,
  },
  {
    id: "n3",
    user: users[7],
    text: "invited you to a group call",
    time: "12m",
    type: "call",
    unread: true,
  },
  {
    id: "n4",
    user: users[1],
    text: 'commented: "amazing setup!"',
    time: "1h",
    type: "comment",
    unread: false,
  },
  {
    id: "n5",
    user: users[5],
    text: "started following you",
    time: "2h",
    type: "follow",
    unread: false,
  },
  {
    id: "n6",
    user: users[6],
    text: "sent you a gift 🎁",
    time: "3h",
    type: "gift",
    unread: false,
  },
];

export function useNotifications() {
  return useQuery({
    queryKey: queryKeys.notifications,
    queryFn: api.notifications,
    initialData: config.enableApi ? undefined : demoNotifications(),
    enabled: config.enableApi && authStorage.hasSession(),
  });
}

export function useConversations() {
  return useQuery({
    queryKey: queryKeys.conversations,
    queryFn: api.conversations,
    initialData: config.enableApi ? undefined : conversations,
    enabled: config.enableApi,
  });
}

export function useAdminReports(
  status: "open" | "reviewing" | "resolved" | "dismissed" | "all" = "open",
  enabled = true
) {
  return useQuery({
    queryKey: queryKeys.adminReports(status),
    queryFn: () => api.adminReports(status),
    initialData: config.enableApi ? undefined : [],
    enabled: config.enableApi && authStorage.hasSession() && enabled,
    retry: false,
  });
}

export function useAdminPayouts(
  status: "pending" | "approved" | "rejected" | "paid" | "all" = "pending",
  enabled = true
) {
  return useQuery({
    queryKey: queryKeys.adminPayouts(status),
    queryFn: () => api.adminPayouts(status),
    initialData: config.enableApi ? undefined : [],
    enabled: config.enableApi && authStorage.hasSession() && enabled,
    retry: false,
  });
}

export function useMessages(conversationId: string | undefined) {
  return useQuery({
    queryKey: queryKeys.messages(conversationId ?? ""),
    queryFn: () => api.messages(conversationId!),
    initialData:
      config.enableApi || !conversationId ? undefined : (dmThreads[conversationId] ?? []),
    enabled: config.enableApi && Boolean(conversationId),
  });
}
