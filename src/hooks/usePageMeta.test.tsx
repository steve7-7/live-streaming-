import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { usePageMeta } from "./usePageMeta";

describe("usePageMeta", () => {
  it("updates document title, indexable robots tags, canonical, and social metadata", () => {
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
    expect(document.querySelector('meta[name="robots"]')).toHaveAttribute(
      "content",
      "index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1"
    );
    expect(document.querySelector('meta[name="googlebot"]')).toHaveAttribute(
      "content",
      "index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1"
    );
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

  it("uses clean origin + pathname for the default canonical URL", () => {
    window.history.pushState({}, "", "/feed?utm_source=test");

    renderHook(() =>
      usePageMeta({
        title: "Feed — Streamly",
        description: "Creator feed.",
      })
    );

    expect(document.querySelector('link[rel="canonical"]')).toHaveAttribute(
      "href",
      `${window.location.origin}/feed`
    );
  });
});
