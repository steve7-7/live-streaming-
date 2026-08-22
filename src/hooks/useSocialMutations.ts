import { useMutation, useQueryClient } from "@tanstack/react-query";
import { config } from "../config";
import { api } from "../lib/api";
import { queryKeys } from "./useData";

export function useSetPostLike() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ postId, liked }: { postId: string; liked: boolean }) =>
      config.enableApi ? api.setPostLike(postId, liked) : Promise.resolve(undefined),
    onSettled: () => {
      if (config.enableApi) void client.invalidateQueries({ queryKey: queryKeys.feed });
    },
  });
}

export function useSetFollow() {
  return useMutation({
    mutationFn: ({ userId, following }: { userId: string; following: boolean }) =>
      config.enableApi ? api.setFollow(userId, following) : Promise.resolve(),
  });
}

export function useSetBlock() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ userId, blocked }: { userId: string; blocked: boolean }) =>
      config.enableApi ? api.setBlock(userId, blocked) : Promise.resolve(),
    onSettled: () => {
      if (config.enableApi) {
        void client.invalidateQueries({ queryKey: queryKeys.feed });
        void client.invalidateQueries({ queryKey: queryKeys.conversations });
      }
    },
  });
}

export function useReport() {
  return useMutation({
    mutationFn: (input: {
      reportedUserId?: string;
      type: "user" | "stream" | "post" | "comment" | "message";
      entityId?: string;
      reason: string;
    }) =>
      config.enableApi
        ? api.report(input)
        : Promise.resolve({ id: "demo-report", status: "open" as const }),
  });
}

export function useUpdateAdminReport() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      status,
      resolutionNote,
    }: {
      id: string;
      status: "open" | "reviewing" | "resolved" | "dismissed";
      resolutionNote?: string;
    }) =>
      config.enableApi
        ? api.updateAdminReport(id, { status, resolutionNote })
        : Promise.resolve(undefined),
    onSettled: () => {
      if (config.enableApi) void client.invalidateQueries({ queryKey: ["admin-reports"] });
    },
  });
}

export function useTopupWallet() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (packageId: "starter" | "boost" | "creator") =>
      config.enableApi ? api.topupWallet(packageId) : Promise.resolve(undefined),
    onSettled: () => {
      if (config.enableApi) void client.invalidateQueries({ queryKey: queryKeys.wallet });
    },
  });
}

export function useRequestPayout() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ amount, note }: { amount: number; note?: string }) =>
      config.enableApi ? api.requestPayout(amount, note) : Promise.resolve(undefined),
    onSettled: () => {
      if (config.enableApi) {
        void client.invalidateQueries({ queryKey: queryKeys.wallet });
        void client.invalidateQueries({ queryKey: ["admin-payouts"] });
      }
    },
  });
}

export function useUpdateAdminPayout() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      status,
      providerRef,
    }: {
      id: string;
      status: "approved" | "rejected" | "paid";
      providerRef?: string;
    }) =>
      config.enableApi
        ? api.updateAdminPayout(id, { status, providerRef })
        : Promise.resolve(undefined),
    onSettled: () => {
      if (config.enableApi) {
        void client.invalidateQueries({ queryKey: ["admin-payouts"] });
        void client.invalidateQueries({ queryKey: queryKeys.wallet });
      }
    },
  });
}

export function useSendMessage() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ conversationId, text }: { conversationId: string; text: string }) =>
      config.enableApi ? api.sendMessage(conversationId, text) : Promise.resolve(undefined),
    onSettled: (_data, _error, variables) => {
      if (config.enableApi) {
        void client.invalidateQueries({ queryKey: queryKeys.messages(variables.conversationId) });
        void client.invalidateQueries({ queryKey: queryKeys.conversations });
      }
    },
  });
}

export function useAddComment() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ postId, text }: { postId: string; text: string }) =>
      config.enableApi ? api.addComment(postId, text) : Promise.resolve(undefined),
    onSettled: () => {
      if (config.enableApi) void client.invalidateQueries({ queryKey: queryKeys.feed });
    },
  });
}
