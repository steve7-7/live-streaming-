import { renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { usePageMeta } from "./usePageMeta";

it("updates document title and social metadata", () => {
  renderHook(() =>
    usePageMeta({
      title: "Live coding — Streamly",
      description: "Watch a creator build live.",
      image: "/thumbnail.jpg",
      type: "video.other",
      url: "https://streamly.example/live/s1",
    })
  );

  expect(document.title).toBe("Live coding — Streamly");
  expect(document.querySelector('meta[name="description"]')).toHaveAttribute(
    "content",
    "Watch a creator build live."
  );
  expect(document.querySelector('meta[property="og:type"]')).toHaveAttribute(
    "content",
    "video.other"
  );
  expect(document.querySelector('meta[property="og:image"]')).toHaveAttribute(
    "content",
    new URL("/thumbnail.jpg", window.location.origin).href
  );
  expect(document.querySelector('link[rel="canonical"]')).toHaveAttribute(
    "href",
    "https://streamly.example/live/s1"
  );
});
