import { afterEach, describe, expect, it, vi } from "vitest";
import { initPopunder, parseScriptAttributes, resolveSafeHttpUrl } from "./popunder";

describe("popunder", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length) {
      cleanups.pop()?.();
    }
    document.querySelectorAll('script[data-streamly-popunder="true"]').forEach((el) => el.remove());
    vi.restoreAllMocks();
  });

  it("loads the ad network script on the first click anywhere and only once per page load", () => {
    const cleanup = initPopunder({
      enabled: true,
      scriptUrl: "https://ads.example.com/popunder.js",
      scriptAttrs: '{"data-zone":"98765","data-cfasync":"false"}',
    });
    cleanups.push(cleanup);

    expect(document.querySelectorAll('script[data-streamly-popunder="true"]')).toHaveLength(0);

    document.body.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));

    const scriptsAfterFirstClick = document.querySelectorAll(
      'script[data-streamly-popunder="true"]'
    );
    expect(scriptsAfterFirstClick).toHaveLength(1);
    const script = scriptsAfterFirstClick[0] as HTMLScriptElement;
    expect(script.src).toBe("https://ads.example.com/popunder.js");
    expect(script.async).toBe(true);
    expect(script.getAttribute("data-zone")).toBe("98765");
    expect(script.getAttribute("data-cfasync")).toBe("false");

    // Subsequent clicks on the same page load must not inject another script
    document.body.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
    expect(document.querySelectorAll('script[data-streamly-popunder="true"]')).toHaveLength(1);
  });

  it("triggers even when a child element stops propagation without blocking the click", () => {
    const cleanup = initPopunder({
      enabled: true,
      scriptUrl: "//cdn.example.com/tag.js",
    });
    cleanups.push(cleanup);

    const button = document.createElement("button");
    const buttonClickSpy = vi.fn((event: MouseEvent) => event.stopPropagation());
    button.addEventListener("click", buttonClickSpy);
    document.body.appendChild(button);

    try {
      button.click();
      expect(buttonClickSpy).toHaveBeenCalledTimes(1);
      const script = document.querySelector<HTMLScriptElement>(
        'script[data-streamly-popunder="true"]'
      );
      expect(script).not.toBeNull();
      expect(script?.src).toMatch(/^https?:\/\/cdn\.example\.com\/tag\.js$/);
    } finally {
      button.remove();
    }
  });

  it("opens a direct popunder URL once and refocuses the current window", () => {
    const blur = vi.fn();
    const openSpy = vi.spyOn(window, "open").mockReturnValue({ blur } as unknown as Window);
    const focusSpy = vi.spyOn(window, "focus").mockImplementation(() => {});

    const cleanup = initPopunder({
      enabled: true,
      targetUrl: "https://partner.example.com/offer",
    });
    cleanups.push(cleanup);

    document.body.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
    document.body.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));

    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(openSpy).toHaveBeenCalledWith(
      "https://partner.example.com/offer",
      "_blank",
      "noopener,noreferrer"
    );
    expect(blur).toHaveBeenCalledTimes(1);
    expect(focusSpy).toHaveBeenCalledTimes(1);
  });

  it("ignores non-primary mouse button clicks until the first primary click", () => {
    const cleanup = initPopunder({
      enabled: true,
      scriptUrl: "https://ads.example.com/popunder.js",
    });
    cleanups.push(cleanup);

    document.body.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 2 }));
    expect(document.querySelectorAll('script[data-streamly-popunder="true"]')).toHaveLength(0);

    document.body.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
    expect(document.querySelectorAll('script[data-streamly-popunder="true"]')).toHaveLength(1);
  });

  it("does nothing when disabled or after cleanup is called", () => {
    const disabledCleanup = initPopunder({
      enabled: false,
      scriptUrl: "https://ads.example.com/popunder.js",
    });
    cleanups.push(disabledCleanup);

    document.body.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
    expect(document.querySelectorAll('script[data-streamly-popunder="true"]')).toHaveLength(0);

    const activeCleanup = initPopunder({
      enabled: true,
      scriptUrl: "https://ads.example.com/popunder.js",
    });
    activeCleanup();

    document.body.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
    expect(document.querySelectorAll('script[data-streamly-popunder="true"]')).toHaveLength(0);
  });

  it("validates safe http(s) URLs and filters unsafe script attributes", () => {
    expect(resolveSafeHttpUrl("https://ads.example.com/pop.js")).toBe(
      "https://ads.example.com/pop.js"
    );
    expect(resolveSafeHttpUrl("//ads.example.com/pop.js")).toMatch(
      /^https?:\/\/ads\.example\.com\/pop\.js$/
    );
    expect(resolveSafeHttpUrl("javascript:alert(1)")).toBeNull();
    expect(resolveSafeHttpUrl("data:text/javascript,alert(1)")).toBeNull();
    expect(resolveSafeHttpUrl("")).toBeNull();

    expect(
      parseScriptAttributes(
        '{"data-zone":"123","data-cfasync":false,"onload":"evil()","src":"https://evil.test"}'
      )
    ).toEqual({
      "data-zone": "123",
      "data-cfasync": "false",
    });
    expect(parseScriptAttributes("not-valid-json")).toEqual({});
  });
});
