import { renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { useRealtimeUser } from "./useRealtimeUser";

it("keeps user realtime disabled behind its feature flag", () => {
  const { result } = renderHook(() => useRealtimeUser("u1"));
  expect(result.current.enabled).toBe(false);
  expect(result.current.connected).toBe(false);
  expect(result.current.incomingInvite).toBeNull();
});
