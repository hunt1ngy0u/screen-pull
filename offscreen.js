// Offscreen document: fetches images (parallel + retry) and builds ZIPs.
// Done here because the service worker has no URL.createObjectURL
// and the popup can close at any time.
const { zipSync, strToU8 } = fflate;

let abort = null;

const send = (m) => chrome.runtime.sendMessage({ target: "background", ...m }).catch(() => {});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== "offscreen") return;
  if (msg.type === "START") {
    run(msg.job);
    sendResponse({ ok: true });
  } else if (msg.type === "CANCEL") {
    abort?.abort();
    sendResponse({ ok: true });
  } else if (msg.type === "REVOKE") {
    URL.revokeObjectURL(msg.url);
  }
});

// ---------- Helpers ----------
const EXT_BY_TYPE = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
  "image/svg+xml": "svg",
  "image/bmp": "bmp",
};

function extFrom(type, url) {
  if (EXT_BY_TYPE[type]) return EXT_BY_TYPE[type];
  const m = new URL(url).pathname.match(/\.(jpe?g|png|webp|gif|avif|svg)$/i);
  return m ? m[1].toLowerCase().replace("jpeg", "jpg") : "img";
}

const slug = (s) =>
  s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);

function makeName(item, ext, pad) {
  let base = item.kind === "blob" ? "page" : slug(item.alt || "");
  if (!base) {
    try {
      const last = decodeURIComponent(new URL(item.url).pathname.split("/").pop() || "");
      base = slug(last.replace(/\.[a-z0-9]+$/i, ""));
    } catch {
      /* ignore */
    }
  }
  return `${String(item.index).padStart(pad, "0")}-${base || "image"}.${ext}`;
}

const chunk = (arr, n) => {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
};

async function pool(list, limit, worker, signal) {
  let i = 0;
  const runners = Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (i < list.length && !signal.aborted) await worker(list[i++]);
  });
  await Promise.all(runners);
}

async function fetchImage(url, signal) {
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { signal, credentials: "include" });
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }
      const type = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
      if (type && !type.startsWith("image/") && type !== "application/octet-stream") {
        throw Object.assign(new Error(`not an image (${type})`), { status: 415 });
      }
      const data = new Uint8Array(await res.arrayBuffer());
      return { data, ext: extFrom(type, url) };
    } catch (e) {
      if (signal.aborted) throw e;
      lastErr = e;
      // 4xx (except 429) won't improve if retried
      if (e.status && e.status >= 400 && e.status < 500 && e.status !== 429) break;
      await sleep(400 * attempt);
    }
  }
  throw lastErr;
}

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// blob: images live in the page, so they come through the background from the content script.
async function fetchBlob(item, tabId, signal) {
  const res = await chrome.runtime.sendMessage({ target: "background", type: "READ_BLOB", tabId, url: item.url });
  if (signal.aborted) throw new Error("cancelled");
  if (!res || res.error) throw new Error(res?.error || "no response from the page");
  const type = (res.type || "").split(";")[0].trim().toLowerCase();
  return { data: b64ToBytes(res.b64), ext: extFrom(type, item.url) };
}

// ---------- Job ----------
async function run(job) {
  abort = new AbortController();
  const { signal } = abort;

  const total = job.items.length;
  const pad = Math.max(3, String(total).length);
  const numbered = job.items.map((it, i) => ({ ...it, index: i + 1 }));
  const batches = chunk(numbered, job.batchSize);
  const stamp = new Date().toISOString().slice(0, 10);
  const site = String(job.site).replace(/[^a-z0-9.-]/gi, "_");

  let done = 0;
  const failures = [];

  try {
    for (let b = 0; b < batches.length && !signal.aborted; b++) {
      const files = {};

      await pool(
        batches[b],
        job.concurrency,
        async (item) => {
          try {
            const { data, ext } =
              item.kind === "blob" ? await fetchBlob(item, job.tabId, signal) : await fetchImage(item.url, signal);
            files[makeName(item, ext, pad)] = [data, { level: 0 }]; // images are already compressed
          } catch (e) {
            if (!signal.aborted) failures.push({ url: item.url, error: String(e.message || e) });
          }
          done++;
          send({ type: "PROGRESS", jobId: job.id, done, failed: failures.length, total });
        },
        signal
      );
      if (signal.aborted) break;

      const isLast = b === batches.length - 1;
      if (isLast && failures.length) {
        const text = failures.map((f) => `${f.url}\t${f.error}`).join("\n");
        files["_failed.txt"] = [strToU8(text), { level: 0 }];
      }
      const count = Object.keys(files).length;
      if (!count) continue;

      const blob = new Blob([zipSync(files)], { type: "application/zip" });
      const url = URL.createObjectURL(blob);
      const part = batches.length > 1 ? `-part${b + 1}` : "";
      send({
        type: "ZIP_READY",
        jobId: job.id,
        url,
        filename: `${site}-${stamp}${part}.zip`,
        count,
      });
    }
    send({ type: "DONE", jobId: job.id, cancelled: signal.aborted });
  } catch (e) {
    send({ type: "DONE", jobId: job.id, error: String(e?.message || e) });
  }
}
