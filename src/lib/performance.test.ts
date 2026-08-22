import { describe, expect, it } from "vitest";
import { metricRating } from "./performance";

describe("performance metric ratings", () => {
  it("classifies core web vital thresholds", () => {
    expect(metricRating("lcp", 2200)).toBe("good");
    expect(metricRating("lcp", 3200)).toBe("needs-improvement");
    expect(metricRating("lcp", 4300)).toBe("poor");
    expect(metricRating("cls", 0.08)).toBe("good");
    expect(metricRating("inp", 450)).toBe("needs-improvement");
    expect(metricRating("ttfb", 1900)).toBe("poor");
  });
});
