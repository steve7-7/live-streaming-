import { useEffect } from "react";

interface PageMeta {
  title: string;
  description: string;
  image?: string;
  type?: "website" | "profile" | "video.other";
  url?: string;
  robots?: string;
  enabled?: boolean;
}

const DEFAULT_ROBOTS =
  "index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1";

const setMeta = (
  selector: string,
  attribute: "name" | "property",
  key: string,
  content: string
) => {
  let element = document.head.querySelector<HTMLMetaElement>(selector);
  if (!element) {
    element = document.createElement("meta");
    element.setAttribute(attribute, key);
    document.head.append(element);
  }
  element.content = content;
};

const setCanonical = (href: string) => {
  let element = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!element) {
    element = document.createElement("link");
    element.rel = "canonical";
    document.head.append(element);
  }
  element.href = href;
};

export function usePageMeta({
  title,
  description,
  image = "/icon.svg",
  type = "website",
  url,
  robots = DEFAULT_ROBOTS,
  enabled = true,
}: PageMeta) {
  useEffect(() => {
    if (!enabled) return;
    const absoluteUrl = url ?? `${window.location.origin}${window.location.pathname}`;
    const absoluteImage = new URL(image, window.location.origin).href;

    document.title = title;
    setMeta('meta[name="robots"]', "name", "robots", robots);
    setMeta('meta[name="googlebot"]', "name", "googlebot", robots);
    setMeta('meta[name="description"]', "name", "description", description);
    setMeta('meta[property="og:title"]', "property", "og:title", title);
    setMeta('meta[property="og:description"]', "property", "og:description", description);
    setMeta('meta[property="og:type"]', "property", "og:type", type);
    setMeta('meta[property="og:url"]', "property", "og:url", absoluteUrl);
    setMeta('meta[property="og:image"]', "property", "og:image", absoluteImage);
    setMeta('meta[name="twitter:card"]', "name", "twitter:card", "summary_large_image");
    setMeta('meta[name="twitter:title"]', "name", "twitter:title", title);
    setMeta('meta[name="twitter:description"]', "name", "twitter:description", description);
    setMeta('meta[name="twitter:image"]', "name", "twitter:image", absoluteImage);
    setCanonical(absoluteUrl);
  }, [description, enabled, image, robots, title, type, url]);
}
