import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { streams, users } from "../src/data.ts";

export interface StaticPageEntry {
  path: string;
  title: string;
  description: string;
  type: "website" | "profile" | "video.other";
  image?: string;
  changefreq: "hourly" | "daily" | "monthly";
  priority: string;
}

const DEFAULT_SITE_URL = "https://afterdark.hyper.co.ke";
const ROBOTS_DIRECTIVE =
  "index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1";

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function normalizeSiteUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return DEFAULT_SITE_URL;
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

export function resolveSiteUrl(rootDir = process.cwd(), env = process.env): string {
  const fromEnv = env.SITE_URL || env.VITE_SITE_URL;
  if (fromEnv && fromEnv.trim()) return normalizeSiteUrl(fromEnv);

  for (const candidate of [join(rootDir, "public", "CNAME"), join(rootDir, "CNAME")]) {
    if (existsSync(candidate)) {
      const domain = readFileSync(candidate, "utf8").split(/\r?\n/)[0]?.trim();
      if (domain) return normalizeSiteUrl(domain);
    }
  }

  return DEFAULT_SITE_URL;
}

export function getIndexablePages(): StaticPageEntry[] {
  const corePages: StaticPageEntry[] = [
    {
      path: "/",
      title: "Streamly — Live Video Social",
      description:
        "Discover live creators, broadcast, chat, react, and keep up with your social stream.",
      type: "website",
      changefreq: "hourly",
      priority: "1.0",
    },
    {
      path: "/feed",
      title: "Feed — Streamly",
      description: "Catch up with creator posts, comments, likes, and moments from Streamly.",
      type: "website",
      changefreq: "hourly",
      priority: "0.9",
    },
    {
      path: "/messages",
      title: "Messages — Streamly",
      description: "Keep conversations, realtime typing, and calls moving on Streamly.",
      type: "website",
      changefreq: "daily",
      priority: "0.6",
    },
    {
      path: "/profile",
      title: "Your profile — Streamly",
      description: "Manage your Streamly creator profile, followers, stats, and settings.",
      type: "website",
      changefreq: "daily",
      priority: "0.6",
    },
    {
      path: "/login",
      title: "Sign in — Streamly",
      description: "Sign in to Streamly to go live, chat, follow creators, and send messages.",
      type: "website",
      changefreq: "monthly",
      priority: "0.5",
    },
  ];

  const profilePages: StaticPageEntry[] = users.map((user) => {
    const cleanHandle = user.handle.replace(/^@/, "");
    const userStreams = streams.filter((stream) => stream.host.id === user.id);
    return {
      path: `/u/${cleanHandle}`,
      title: `${user.name} (${user.handle}) — Streamly`,
      description: `Watch ${user.name}'s streams on Streamly. ${user.followers.toLocaleString()} followers and ${userStreams.length.toLocaleString()} streams.`,
      type: "profile",
      image: user.avatar || userStreams[0]?.thumbnail || "/icon.svg",
      changefreq: "daily",
      priority: "0.8",
    };
  });

  const streamPages: StaticPageEntry[] = streams.map((stream) => ({
    path: `/live/${stream.id}`,
    title: `${stream.title} — Streamly`,
    description: `${stream.host.name} is ${stream.live ? "live" : "on replay"} with ${stream.viewers.toLocaleString()} viewers in ${stream.category}. Watch, chat, and react on Streamly.`,
    type: "video.other",
    image: stream.thumbnail || "/icon.svg",
    changefreq: stream.live ? "hourly" : "daily",
    priority: stream.live ? "0.8" : "0.7",
  }));

  return [...corePages, ...profilePages, ...streamPages];
}

export function renderRobotsTxt(siteUrl: string): string {
  const base = normalizeSiteUrl(siteUrl);
  return [
    "User-agent: *",
    "Allow: /",
    "Allow: /feed",
    "Allow: /messages",
    "Allow: /profile",
    "Allow: /login",
    "Allow: /u/",
    "Allow: /live/",
    "Allow: /sitemap.xml",
    "",
    `Sitemap: ${base}/sitemap.xml`,
    "",
  ].join("\n");
}

export function renderSitemapXml(
  siteUrl: string,
  pages: StaticPageEntry[],
  lastmod = new Date().toISOString().slice(0, 10)
): string {
  const base = normalizeSiteUrl(siteUrl);
  const urls = pages
    .map((page) => {
      const loc = page.path === "/" ? `${base}/` : `${base}${page.path}`;
      return [
        "  <url>",
        `    <loc>${escapeXml(loc)}</loc>`,
        `    <lastmod>${escapeXml(lastmod)}</lastmod>`,
        `    <changefreq>${page.changefreq}</changefreq>`,
        `    <priority>${page.priority}</priority>`,
        "  </url>",
      ].join("\n");
    })
    .join("\n");

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    urls,
    "</urlset>",
    "",
  ].join("\n");
}

export function applyPageMetaToHtml(
  templateHtml: string,
  page: StaticPageEntry,
  siteUrl: string
): string {
  const base = normalizeSiteUrl(siteUrl);
  const canonicalUrl = page.path === "/" ? `${base}/` : `${base}${page.path}`;
  const absoluteImage = new URL(page.image || "/icon.svg", `${base}/`).href;
  const escapedTitle = escapeHtmlAttr(page.title);
  const escapedDesc = escapeHtmlAttr(page.description);
  const escapedUrl = escapeHtmlAttr(canonicalUrl);
  const escapedImage = escapeHtmlAttr(absoluteImage);

  let html = templateHtml;
  html = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapedTitle}</title>`);
  html = html.replace(
    /<meta\s+name="robots"[\s\S]*?\/>/i,
    `<meta name="robots" content="${ROBOTS_DIRECTIVE}" />`
  );
  html = html.replace(
    /<meta\s+name="description"[\s\S]*?\/>/i,
    `<meta name="description" content="${escapedDesc}" />`
  );
  html = html.replace(
    /<meta\s+property="og:title"[\s\S]*?\/>/i,
    `<meta property="og:title" content="${escapedTitle}" />`
  );
  html = html.replace(
    /<meta\s+property="og:description"[\s\S]*?\/>/i,
    `<meta property="og:description" content="${escapedDesc}" />`
  );
  html = html.replace(
    /<meta\s+property="og:type"[\s\S]*?\/>/i,
    `<meta property="og:type" content="${page.type}" />`
  );
  html = html.replace(
    /<meta\s+property="og:url"[\s\S]*?\/>/i,
    `<meta property="og:url" content="${escapedUrl}" />`
  );
  html = html.replace(
    /<meta\s+property="og:image"[\s\S]*?\/>/i,
    `<meta property="og:image" content="${escapedImage}" />`
  );
  html = html.replace(
    /<meta\s+name="twitter:title"[\s\S]*?\/>/i,
    `<meta name="twitter:title" content="${escapedTitle}" />`
  );
  html = html.replace(
    /<meta\s+name="twitter:description"[\s\S]*?\/>/i,
    `<meta name="twitter:description" content="${escapedDesc}" />`
  );
  html = html.replace(
    /<meta\s+name="twitter:image"[\s\S]*?\/>/i,
    `<meta name="twitter:image" content="${escapedImage}" />`
  );
  html = html.replace(
    /<link\s+rel="canonical"[\s\S]*?\/>/i,
    `<link rel="canonical" href="${escapedUrl}" />`
  );
  html = html.replace(/"url":\s*"https:\/\/[^"]+"/i, `"url": "${base}/"`);

  return html;
}

export function buildStaticSeoPages({
  distDir = resolve(process.cwd(), "dist"),
  siteUrl = resolveSiteUrl(),
  lastmod,
}: {
  distDir?: string;
  siteUrl?: string;
  lastmod?: string;
} = {}) {
  const indexPath = join(distDir, "index.html");
  if (!existsSync(indexPath)) {
    throw new Error(`Expected built HTML at ${indexPath}. Run vite build first.`);
  }

  const templateHtml = readFileSync(indexPath, "utf8");
  const pages = getIndexablePages();

  for (const page of pages) {
    const html = applyPageMetaToHtml(templateHtml, page, siteUrl);
    const outFile =
      page.path === "/" ? indexPath : join(distDir, page.path.replace(/^\/+/, ""), "index.html");
    mkdirSync(dirname(outFile), { recursive: true });
    writeFileSync(outFile, html, "utf8");
  }

  // Fallback for dynamic/unlisted client routes on GitHub Pages
  const homeHtml = applyPageMetaToHtml(templateHtml, pages[0], siteUrl);
  writeFileSync(join(distDir, "404.html"), homeHtml, "utf8");
  writeFileSync(join(distDir, "robots.txt"), renderRobotsTxt(siteUrl), "utf8");
  writeFileSync(join(distDir, "sitemap.xml"), renderSitemapXml(siteUrl, pages, lastmod), "utf8");
  writeFileSync(join(distDir, ".nojekyll"), "", "utf8");

  return { siteUrl: normalizeSiteUrl(siteUrl), pageCount: pages.length };
}

const isMain =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const result = buildStaticSeoPages();
  console.log(
    `Generated ${result.pageCount} indexable GitHub Pages routes, robots.txt, and sitemap.xml for ${result.siteUrl}`
  );
}
