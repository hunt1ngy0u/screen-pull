// Service worker: orchestrator. Holds no state in memory;
// all job status lives in chrome.storage.session so it is safe
// when Chrome shuts the service worker down and wakes it again.

// All job updates go through a single queue so they never overwrite each other.
let queue = Promise.resolve();
function updateJob(fn, { create = false } = {}) {
  queue = queue
    .then(async () => {
      const { job } = await chrome.storage.session.get("job");
      // No job (never started, or hard-reset): late messages must not recreate one.
      if (!job && !create) return undefined;
      const next = fn(job ?? {}) ?? job;
      await chrome.storage.session.set({ job: next });
      return next;
    })
    .catch((e) => console.error("[bg] updateJob", e));
  return queue;
}

// A job is done when offscreen has finished AND every ZIP has been saved.
function settle(j) {
  if (j.status === "running" && j.finished && j.saved >= j.zips) {
    return { ...j, status: "done", finishedAt: Date.now() };
  }
  return j;
}

async function ensureOffscreen() {
  const ctx = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
  if (ctx.length) return;
  await chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: ["BLOBS"],
    justification: "Fetch images and build ZIP files",
  });
}

const closeOffscreen = () => chrome.offscreen.closeDocument().catch(() => {});
const toOffscreen = (msg) => chrome.runtime.sendMessage({ target: "offscreen", ...msg });

async function handleDownloadEnd(id) {
  let revoke = null;
  const next = await updateJob((j) => {
    const url = j.dl?.[id];
    if (!url) return j;
    revoke = url;
    const dl = { ...j.dl };
    delete dl[id];
    return settle({ ...j, dl, saved: (j.saved || 0) + 1 });
  });
  if (revoke) toOffscreen({ type: "REVOKE", url: revoke }).catch(() => {});
  if (next && next.status !== "running") closeOffscreen();
}

chrome.downloads.onChanged.addListener((delta) => {
  const s = delta.state?.current;
  if (s === "complete" || s === "interrupted") handleDownloadEnd(delta.id);
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== "background") return;

  (async () => {
    switch (msg.type) {
      // ----- from popup -----
      case "START_DOWNLOAD": {
        const { job } = await chrome.storage.session.get("job");
        if (job?.status === "running") {
          sendResponse({ error: "A download is already running." });
          return;
        }
        const id = crypto.randomUUID();
        await updateJob(() => ({
          id,
          status: "running",
          total: msg.items.length,
          done: 0,
          failed: 0,
          zips: 0,
          saved: 0,
          dl: {},
          finished: false,
          startedAt: Date.now(),
        }), { create: true });
        try {
          await ensureOffscreen();
          await toOffscreen({
            type: "START",
            job: {
              id,
              items: msg.items,
              site: msg.site || "screens",
              batchSize: msg.batchSize || 50,
              tabId: msg.tabId,
              concurrency: 4,
            },
          });
          sendResponse({ ok: true });
        } catch (e) {
          await updateJob((j) => ({ ...j, status: "error", error: String(e) }));
          sendResponse({ error: "Could not start the download." });
        }
        return;
      }

      // Offscreen cannot open the page's blob: URLs, so the content script reads them and we relay.
      case "READ_BLOB": {
        try {
          sendResponse(await chrome.tabs.sendMessage(msg.tabId, { target: "content", type: "READ_BLOB", url: msg.url }));
        } catch {
          sendResponse({ error: "page not available (keep the tab open while downloading)" });
        }
        return;
      }

      case "CLEAR_JOB": {
        // Hard reset: stop a running download, cancel unfinished ZIP saves, drop the job.
        const { job } = await chrome.storage.session.get("job");
        if (job?.status === "running") await toOffscreen({ type: "CANCEL" }).catch(() => {});
        for (const id of Object.keys(job?.dl ?? {})) chrome.downloads.cancel(Number(id)).catch(() => {});
        // Remove the job first, so any message still in flight finds nothing to update.
        queue = queue
          .then(() => chrome.storage.session.remove("job"))
          .catch((e) => console.error("[bg] clearJob", e));
        await queue;
        await closeOffscreen(); // also frees every blob URL it created
        sendResponse({ ok: true });
        return;
      }

      case "CANCEL_DOWNLOAD": {
        toOffscreen({ type: "CANCEL" }).catch(() => {});
        await updateJob((j) => ({ ...j, status: "cancelled", finishedAt: Date.now() }));
        closeOffscreen();
        sendResponse({ ok: true });
        return;
      }

      // ----- from offscreen -----
      case "PROGRESS": {
        await updateJob((j) =>
          j.id === msg.jobId ? { ...j, done: msg.done, failed: msg.failed } : j
        );
        return;
      }

      case "ZIP_READY": {
        // updateJob is called first (no await before it) so the order
        // relative to the DONE message stays correct.
        const cur = await updateJob((j) => (j.id === msg.jobId ? { ...j, zips: j.zips + 1 } : j));
        if (cur?.id !== msg.jobId) return; // the job was reset or replaced: skip this ZIP
        try {
          const downloadId = await chrome.downloads.download({
            url: msg.url,
            filename: `ScreenGrabber/${msg.filename}`,
            conflictAction: "uniquify",
            saveAs: false,
          });
          await updateJob((j) => ({ ...j, dl: { ...j.dl, [downloadId]: msg.url } }));
          // If the download finished before it was registered, handle it now.
          const [item] = await chrome.downloads.search({ id: downloadId });
          if (item && item.state !== "in_progress") handleDownloadEnd(downloadId);
        } catch (e) {
          await updateJob((j) => settle({ ...j, saved: j.saved + 1, error: String(e) }));
        }
        return;
      }

      case "DONE": {
        const next = await updateJob((j) => {
          if (j.id !== msg.jobId) return j;
          const base = { ...j, finished: true };
          if (msg.error) return { ...base, status: "error", error: msg.error };
          return settle(base);
        });
        if (next && next.status !== "running") closeOffscreen();
        return;
      }
    }
  })();

  return true; // async response
});
