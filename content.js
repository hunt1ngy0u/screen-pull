// Content script. Injected on demand by the popup (chrome.scripting.executeScript).
// Guarded so it is not installed twice on the same page.
(() => {
  if (window.__screenGrabber) return;

  // ---------------------------------------------------------------
  // Per-site adapters. Fill in `scope` (selector for the screen list area) and
  // `exclude` after inspecting the site's DOM. Empty = generic mode.
  // ---------------------------------------------------------------
  const ADAPTERS = {
    "mobbin.com": { scope: null, exclude: "nav, footer" },
    "pixlpin.com": { scope: null, exclude: "nav, footer" },
    // The reader keeps every page as a blob: image inside `.md--page`. `allowBlob` lets the
    // content script read those bytes itself (see READ_BLOB); `imgSelector` skips logos and avatars.
    "mangadex.org": { scope: null, exclude: "nav, footer", imgSelector: ".md--page img", allowBlob: true },
  };

  const host = location.hostname.replace(/^www\./, "");
  const adapter =
    Object.entries(ADAPTERS).find(([k]) => host === k || host.endsWith("." + k))?.[1] ?? {};

  // Minimum image width (px). The larger of the natural size and the rendered size is
  // what gets judged. Icons, app logos, and avatars are usually <= 128 px; screen
  // thumbnails <= 150 px are very rare. 160 filters out the former without dropping small screens.
  // An adapter may override it via `minWidth` when a site needs a different value.
  const MIN_WIDTH = adapter.minWidth ?? 160;

  const MAX_ITEMS = 1000; // safety limit
  const MAX_MS = 3 * 60 * 1000; // auto-scroll time limit
  const STEP_DELAY = 450; // delay per scroll step (ms)

  const state = {
    items: new Map(), // url -> { url, thumb?, w, h, alt, kind }
    scanning: false,
    cancel: false,
    options: { autoScroll: true },
  };
  window.__screenGrabber = state;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ---------- URL normalization ----------
  // blob: URLs only work inside the page that created them, so only the page's own origin is accepted.
  const isOwnBlob = (raw) => typeof raw === "string" && raw.startsWith(`blob:${location.origin}/`);

  function toAbsolute(raw) {
    if (!raw) return null;
    if (adapter.allowBlob && isOwnBlob(raw)) return raw;
    try {
      const u = new URL(String(raw).trim(), document.baseURI);
      if (u.protocol !== "https:") return null; // skip data:, blob:, http:
      // Next.js image optimizer: take the original URL (full resolution)
      if (u.pathname.endsWith("/_next/image") && u.searchParams.get("url")) {
        const inner = new URL(u.searchParams.get("url"), u.origin);
        if (inner.protocol === "https:") return inner.href;
      }
      u.hash = "";
      return u.href;
    } catch {
      return null;
    }
  }

  // Pick the largest candidate from srcset ("a.jpg 1x, b.jpg 2x" / "a 400w, b 800w")
  function bestFromSrcset(srcset) {
    if (!srcset) return null;
    let best = null;
    let bestW = -1;
    for (const part of srcset.split(/,\s+/)) {
      const [u, d] = part.trim().split(/\s+/);
      if (!u) continue;
      const weight = d ? parseFloat(d) || 0 : 1;
      if (weight > bestW) {
        best = u.replace(/,$/, "");
        bestW = weight;
      }
    }
    return best;
  }

  // Small version URL already loaded by the page, used only for the popup preview.
  // Not unwrapped from /_next/image and never used for downloading.
  function toThumb(raw, url) {
    if (!raw) return null;
    try {
      const u = new URL(String(raw).trim(), document.baseURI);
      if (u.protocol !== "https:") return null;
      u.hash = "";
      return u.href === url ? null : u.href;
    } catch {
      return null;
    }
  }

  // The popup cannot open the page's blob: URLs, so blob items carry a small data: preview.
  function thumbFromImg(img) {
    try {
      const w = 240;
      const h = Math.max(1, Math.round((img.naturalHeight / img.naturalWidth) * w));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      canvas.getContext("2d").drawImage(img, 0, 0, w, h);
      return canvas.toDataURL("image/jpeg", 0.6);
    } catch {
      return null;
    }
  }

  function add(raw, width, height, alt, kind, thumbRaw, imgEl) {
    if (state.items.size >= MAX_ITEMS) return;
    if (width < MIN_WIDTH) return;
    const url = toAbsolute(raw);
    if (!url) return;
    const thumb = toThumb(thumbRaw, url);
    const prev = state.items.get(url);
    if (prev) {
      if (width > prev.w) {
        prev.w = Math.round(width);
        prev.h = Math.round(height);
      }
      if (thumb && !prev.thumb) prev.thumb = thumb;
      return;
    }
    const item = {
      url,
      w: Math.round(width),
      h: Math.round(height),
      alt: (alt || "").trim().slice(0, 80),
      kind: url.startsWith("blob:") ? "blob" : kind,
    };
    if (thumb) item.thumb = thumb;
    if (item.kind === "blob" && imgEl) item.thumb = thumbFromImg(imgEl) || undefined;
    state.items.set(url, item);
  }

  // ---------- Collection ----------
  const BG_URL = /url\((['"]?)(.*?)\1\)/g;

  function collect() {
    const root = (adapter.scope && document.querySelector(adapter.scope)) || document;
    const excluded = (el) => adapter.exclude && el.closest(adapter.exclude);

    // <img> (including the one the browser picks from <picture>)
    root.querySelectorAll(adapter.imgSelector || "img").forEach((img) => {
      if (excluded(img)) return;
      const rect = img.getBoundingClientRect();
      const loaded = img.complete && img.naturalWidth >= 50;
      const lazy = img.dataset.src || img.dataset.lazySrc || img.dataset.original;
      const raw = loaded
        ? bestFromSrcset(img.srcset) || img.currentSrc || img.src
        : bestFromSrcset(img.dataset.srcset) || lazy;
      if (!raw) return;
      add(
        raw,
        Math.max(img.naturalWidth, rect.width),
        Math.max(img.naturalHeight, rect.height),
        img.alt,
        "img",
        loaded ? img.currentSrc || img.src : null,
        loaded ? img : null
      );
    });

    if (adapter.imgSelector) return; // this adapter lists its page images explicitly

    // background-image
    root.querySelectorAll("div, figure, a, span, li, section").forEach((el) => {
      if (excluded(el)) return;
      const r = el.getBoundingClientRect();
      if (r.width < MIN_WIDTH) return;
      const bg = getComputedStyle(el).backgroundImage;
      if (!bg || bg === "none") return;
      for (const m of bg.matchAll(BG_URL)) {
        add(m[2], r.width, r.height, el.getAttribute("aria-label"), "bg");
      }
    });
  }

  // ---------- Auto-scroll ----------
  // Find the element that actually scrolls (window or an inner container).
  function findScroller() {
    let best = document.scrollingElement || document.documentElement;
    let bestH = best.scrollHeight;
    document.querySelectorAll("div, main, section").forEach((el) => {
      if (el.scrollHeight <= el.clientHeight + 200) return;
      if (!/(auto|scroll)/.test(getComputedStyle(el).overflowY)) return;
      if (el.scrollHeight > bestH) {
        best = el;
        bestH = el.scrollHeight;
      }
    });
    return best;
  }

  function emit(scanning) {
    try {
      chrome.runtime
        .sendMessage({
          target: "popup",
          type: "SCAN_PROGRESS",
          count: state.items.size,
          scanning,
        })
        .catch(() => {}); // the popup may be closed
    } catch {
      /* extension context invalidated (extension was reloaded) */
    }
  }

  async function run() {
    state.scanning = true;
    state.cancel = false;
    const startedAt = Date.now();
    collect();
    emit(true);

    if (state.options.autoScroll) {
      const sc = findScroller();
      const startTop = sc.scrollTop;
      sc.scrollTo({ top: 0, behavior: "instant" });
      await sleep(300);

      let idle = 0;
      let lastH = -1;
      let lastCount = -1;

      while (!state.cancel && Date.now() - startedAt < MAX_MS && state.items.size < MAX_ITEMS) {
        const step = Math.max(300, sc.clientHeight * 0.8);
        sc.scrollTo({ top: sc.scrollTop + step, behavior: "instant" });
        await sleep(STEP_DELAY);
        if (state.cancel) break;
        collect();
        emit(true);

        const atBottom = sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 4;
        const grew = sc.scrollHeight !== lastH || state.items.size !== lastCount;
        idle = atBottom && !grew ? idle + 1 : 0;
        lastH = sc.scrollHeight;
        lastCount = state.items.size;
        if (idle >= 3) break;
      }
      sc.scrollTo({ top: startTop, behavior: "instant" });
    }

    state.scanning = false;
    emit(false);
  }

  // `after`: how many items the popup already has, so only new ones are sent
  // (blob items carry a preview, which would make every snapshot large).
  const snapshot = (after = 0) => ({
    scanning: state.scanning,
    count: state.items.size,
    items: [...state.items.values()].slice(after),
  });

  // Read the bytes of an in-page blob: image. Base64 because extension messages are JSON.
  async function readBlob(url) {
    if (!adapter.allowBlob || !isOwnBlob(url)) throw new Error("blob not allowed here");
    const blob = await (await fetch(url)).blob();
    const b64 = await new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).split(",")[1] || "");
      r.onerror = () => reject(r.error);
      r.readAsDataURL(blob);
    });
    return { type: blob.type, b64 };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.target !== "content") return;
    switch (msg.type) {
      case "GET_STATE":
        sendResponse(snapshot(msg.after || 0));
        break;
      case "READ_BLOB":
        readBlob(msg.url).then(sendResponse, (e) => sendResponse({ error: String(e?.message || e) }));
        return true; // async response
      case "SCAN":
        if (!state.scanning) {
          state.items.clear();
          state.options = { ...state.options, ...(msg.options || {}) };
          run();
        }
        sendResponse({ scanning: state.scanning, count: state.items.size });
        break;
      case "CANCEL":
        state.cancel = true;
        sendResponse({ ok: true });
        break;
      case "RESET":
        // Hard reset: stop any running scan, wait until it has fully stopped, drop every
        // collected item, and return the page to the top so the next scan starts from the beginning.
        state.cancel = true;
        (async () => {
          while (state.scanning) await sleep(50);
          state.items.clear();
          state.cancel = false;
          findScroller().scrollTo({ top: 0, behavior: "instant" });
          sendResponse({ ok: true });
        })();
        return true; // async response
    }
  });
})();
