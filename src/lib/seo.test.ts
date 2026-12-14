import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { buildStaticSeoPages, resolveSiteUrl } from "../../scripts/generate-pages-seo";
import { streams, users } from "../data";

const root = process.cwd();
const read = (relativePath: string) => readFileSync(resolve(root, relativePath), "utf8");

describe("GitHub Pages SEO crawlability and indexability", () => {
  it("uses GitHub Pages config with custom CNAME and without vercel.json", () => {
    expect(existsSync(resolve(root, "vercel.json"))).toBe(false);
    expect(existsSync(resolve(root, "public/.nojekyll"))).toBe(true);
    expect(existsSync(resolve(root, ".github/workflows/pages.yml"))).toBe(true);
    expect(read("public/CNAME").trim()).toBe("afterdark.hyper.co.ke");
    expect(resolveSiteUrl(root, {})).toBe("https://afterdark.hyper.co.ke");
  });

  it("allows all pages in public/robots.txt with an absolute sitemap URL", () => {
    const robots = read("public/robots.txt");

    expect(robots).toMatch(/^User-agent:\s*\*/m);
    expect(robots).toMatch(/^Allow:\s*\/$/m);
    expect(robots).not.toMatch(/^Disallow:\s*\S+/im);
    expect(robots).toContain("Sitemap: https://afterdark.hyper.co.ke/sitemap.xml");
    expect(robots).not.toContain("vercel.app");
  });

  it("lists all core, creator profile, and stream pages in public/sitemap.xml with absolute URLs", () => {
    const sitemap = read("public/sitemap.xml");
    const locs = Array.from(sitemap.matchAll(/<loc>(.*?)<\/loc>/g), (match) => match[1]);

    expect(locs.length).toBeGreaterThanOrEqual(5 + users.length + streams.length);
    for (const loc of locs) {
      expect(loc).toMatch(/^https:\/\//);
      expect(loc).not.toContain("vercel.app");
    }

    const paths = new Set(locs.map((loc) => new URL(loc).pathname));
    for (const corePath of ["/", "/feed", "/messages", "/profile", "/login"]) {
      expect(paths.has(corePath)).toBe(true);
    }
    for (const user of users) {
      expect(paths.has(`/u/${user.handle.replace(/^@/, "")}`)).toBe(true);
    }
    for (const stream of streams) {
      expect(paths.has(`/live/${stream.id}`)).toBe(true);
    }
  });

  it("marks index.html explicitly indexable with canonical and sitemap links", () => {
    const html = read("index.html");

    expect(html).toMatch(/<meta\s+name="robots"[\s\S]*?index,\s*follow/i);
    expect(html).not.toMatch(/noindex/i);
    expect(html).toMatch(/<link\s+rel="canonical"\s+href="https:\/\/[^"]+"/);
    expect(html).toMatch(/<link\s+rel="sitemap"[^>]*href="\/sitemap\.xml"/);
    expect(html).not.toContain("vercel.app");
  });

  it("generates per-route static HTML, 404.html, robots.txt, and sitemap.xml for GitHub Pages", () => {
    const tempDist = mkdtempSync(join(tmpdir(), "streamly-gh-pages-"));
    try {
      writeFileSync(join(tempDist, "index.html"), read("index.html"), "utf8");
      const result = buildStaticSeoPages({
        distDir: tempDist,
        siteUrl: "https://streamly.example.com",
        lastmod: "2026-12-12",
      });

      expect(result.siteUrl).toBe("https://streamly.example.com");
      expect(result.pageCount).toBe(5 + users.length + streams.length);

      expect(existsSync(join(tempDist, ".nojekyll"))).toBe(true);
      expect(existsSync(join(tempDist, "404.html"))).toBe(true);

      const feedHtml = readFileSync(join(tempDist, "feed", "index.html"), "utf8");
      expect(feedHtml).toContain("<title>Feed — Streamly</title>");
      expect(feedHtml).toContain(
        '<link rel="canonical" href="https://streamly.example.com/feed" />'
      );
      expect(feedHtml).toContain('name="robots" content="index, follow');

      const profileHtml = readFileSync(join(tempDist, "u", "arianova", "index.html"), "utf8");
      expect(profileHtml).toContain("Aria Nova (@arianova) — Streamly");
      expect(profileHtml).toContain(
        '<link rel="canonical" href="https://streamly.example.com/u/arianova" />'
      );

      const streamHtml = readFileSync(join(tempDist, "live", "s1", "index.html"), "utf8");
      expect(streamHtml).toContain("Late Night Lofi");
      expect(streamHtml).toContain(
        '<link rel="canonical" href="https://streamly.example.com/live/s1" />'
      );

      const robots = readFileSync(join(tempDist, "robots.txt"), "utf8");
      expect(robots).toContain("Sitemap: https://streamly.example.com/sitemap.xml");
      expect(robots).not.toMatch(/^Disallow:\s*\S+/im);

      const sitemap = readFileSync(join(tempDist, "sitemap.xml"), "utf8");
      expect(sitemap).toContain("<loc>https://streamly.example.com/u/arianova</loc>");
      expect(sitemap).toContain("<loc>https://streamly.example.com/live/s1</loc>");
    } finally {
      rmSync(tempDist, { recursive: true, force: true });
    }
  });

  it("resolves siteUrl from SITE_URL env or CNAME file", () => {
    expect(resolveSiteUrl(root, { SITE_URL: "https://live.example.com/" })).toBe(
      "https://live.example.com"
    );

    const tempRoot = mkdtempSync(join(tmpdir(), "streamly-cname-"));
    try {
      writeFileSync(join(tempRoot, "CNAME"), "custom.example.org\n", "utf8");
      expect(resolveSiteUrl(tempRoot, {})).toBe("https://custom.example.org");
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
