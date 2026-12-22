const $ = (id) => document.getElementById(id);
const KNOWN_HOSTS = ["mobbin.com", "pixlpin.com", "mangadex.org"];
const SHOW_DONE_MS = 10 * 60 * 1000; // show the last download result for 10 minutes
const LIVE_SYNC_MS = 600; // minimum delay between grid updates while scanning
const CHECK_SVG =
  '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 8.5l3 3 6-7"/></svg>';

const els = {
  site: $("site"),
  scan: $("scan"),
  scanLabel: $("scan-label"),
  reset: $("reset"),
  scanIcon: $("scan-icon"),
  stopIcon: $("stop-icon"),
  autoscroll: $("autoscroll"),
  darkmode: $("darkmode"),
  menuBtn: $("menu-btn"),
  menu: $("menu"),
  toolbar: $("toolbar"),
  status: $("status"),
  progress: $("progress"),
  fill: $("progress-fill"),
  toggleAll: $("toggle-all"),
  grid: $("grid"),
  empty: $("empty"),
  emptyTitle: $("empty-title"),
  emptyBody: $("empty-body"),
  count: $("count"),
  download: $("download"),
};

const state = {
  tab: null,
  host: "",
  supported: false,
  items: [],
  selected: new Set(),
  scanning: false,
  scanned: false, // already scanned in this popup session
  resetting: false,
  count: 0,
  job: null,
  jobDismissed: true,
  error: "",
};

const cards = new Map(); // url -> card element
let syncChain = Promise.resolve();
let lastSync = 0;

// ---------- Messaging ----------
// Send a message to the content script; if it isn't installed yet, inject it and retry.
async function sendToPage(type, extra = {}) {
  const msg = { target: "content", type, ...extra };
  try {
    return await chrome.tabs.sendMessage(state.tab.id, msg);
  } catch {
    await chrome.scripting.executeScript({ target: { tabId: state.tab.id }, files: ["content.js"] });
    return await chrome.tabs.sendMessage(state.tab.id, msg);
  }
}

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.target !== "popup" || msg.type !== "SCAN_PROGRESS") return;
  if (sender.tab?.id !== state.tab?.id) return;
  if (!state.scanned) return; // ignore late progress after a reset
  state.count = msg.count;
  if (!msg.scanning && state.scanning) {
    state.scanning = false;
    sync().then(render);
    return;
  }
  // Live preview: add new thumbnails while the scan is running.
  if (msg.scanning && Date.now() - lastSync > LIVE_SYNC_MS) {
    sync().then(render);
    return;
  }
  render();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "session" && changes.job) {
    state.job = changes.job.newValue ?? null;
    render();
  }
});

// ---------- Init ----------
async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  state.tab = tab;

  try {
    const u = new URL(tab.url);
    state.host = u.hostname.replace(/^www\./, "");
    state.supported = u.protocol === "https:";
  } catch {
    state.supported = false;
  }
  const known = KNOWN_HOSTS.some((h) => state.host === h || state.host.endsWith("." + h));
  els.site.textContent = state.host ? (known ? state.host : `${state.host} (generic mode)`) : "";
  els.site.title = els.site.textContent;

  const { prefs } = await chrome.storage.local.get("prefs");
  if (typeof prefs?.autoScroll === "boolean") els.autoscroll.checked = prefs.autoScroll;
  // No saved choice: follow the system color scheme (theme.js already applied it).
  const dark =
    typeof prefs?.darkMode === "boolean"
      ? prefs.darkMode
      : matchMedia("(prefers-color-scheme: dark)").matches;
  applyTheme(dark);

  const { job } = await chrome.storage.session.get("job");
  state.job = job ?? null;
  state.jobDismissed = !(
    job &&
    (job.status === "running" || (job.finishedAt && Date.now() - job.finishedAt < SHOW_DONE_MS))
  );

  if (state.supported) {
    try {
      const s = await sendToPage("GET_STATE");
      state.scanning = s.scanning;
      state.scanned = s.scanning || s.count > 0;
      applySnapshot(s);
    } catch {
      state.supported = false;
      state.error = "This page can't be scanned. Reload the tab, then click the extension icon again.";
    }
  }
  render();
}

// Merge the content script results into the popup: new items are added and selected,
// existing items keep their selection state.
function applySnapshot(s) {
  state.count = s.count;
  for (const item of s.items) {
    if (cards.has(item.url)) continue;
    state.items.push(item);
    state.selected.add(item.url);
    const card = makeCard(item, state.items.length);
    cards.set(item.url, card);
    els.grid.append(card);
  }
}

function sync() {
  lastSync = Date.now();
  syncChain = syncChain
    .then(async () => applySnapshot(await sendToPage("GET_STATE", { after: state.items.length })))
    .catch(() => {});
  return syncChain;
}

function clearItems() {
  state.items = [];
  state.selected.clear();
  cards.clear();
  els.grid.replaceChildren();
}

// ---------- Actions ----------
async function onScan() {
  if (state.scanning) {
    await sendToPage("CANCEL");
    return;
  }
  state.error = "";
  state.jobDismissed = true;
  state.scanned = true;
  clearItems();

  const options = { autoScroll: els.autoscroll.checked };

  try {
    const res = await sendToPage("SCAN", { options });
    state.scanning = res.scanning;
    state.count = res.count;
    if (!res.scanning) await sync();
  } catch {
    state.error = "Couldn't scan this page. Reload the tab, then try again.";
  }
  render();
}

// Merge into the saved preferences so one setting never overwrites another.
async function savePrefs(patch) {
  const { prefs } = await chrome.storage.local.get("prefs");
  await chrome.storage.local.set({ prefs: { ...prefs, ...patch } });
}

function applyTheme(dark) {
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  els.darkmode.checked = dark;
  try {
    localStorage.setItem("theme", dark ? "dark" : "light"); // cache for theme.js
  } catch {
    /* storage unavailable */
  }
}

function setMenu(open, { focus = false } = {}) {
  els.menu.hidden = !open;
  els.menuBtn.setAttribute("aria-expanded", String(open));
  if (open) els.autoscroll.focus();
  else if (focus) els.menuBtn.focus();
}

async function onReset() {
  if (state.resetting) return;
  state.resetting = true;
  render();
  // Hard reset, both sides at once: the page stops scanning, clears its results, and
  // scrolls to the top; the background stops any download and drops the job.
  // allSettled: a missing content script or service worker must not block the reset.
  await Promise.allSettled([
    state.supported ? sendToPage("RESET") : null,
    chrome.runtime.sendMessage({ target: "background", type: "CLEAR_JOB" }),
  ]);
  await syncChain; // let any in-flight sync finish before clearing
  clearItems();
  state.job = null;
  state.jobDismissed = true;
  state.scanning = false;
  state.scanned = false;
  state.count = 0;
  state.error = "";
  state.resetting = false;
  render();
}

async function onDownload() {
  if (state.job?.status === "running") {
    await chrome.runtime.sendMessage({ target: "background", type: "CANCEL_DOWNLOAD" });
    return;
  }
  const chosen = state.items
    .filter((i) => state.selected.has(i.url))
    .map(({ url, alt, kind }) => ({ url, alt, kind }));
  if (!chosen.length) return;

  state.error = "";
  state.job = null;
  state.jobDismissed = false;
  render();

  const res = await chrome.runtime.sendMessage({
    target: "background",
    type: "START_DOWNLOAD",
    items: chosen,
    site: state.host,
    tabId: state.tab.id, // blob: pages are read back from this tab
    batchSize: 50,
  });
  if (res?.error) {
    state.error = res.error;
    state.jobDismissed = true;
    render();
  }
}

function onToggleAll() {
  const all = state.selected.size === state.items.length;
  state.selected = all ? new Set() : new Set(state.items.map((i) => i.url));
  updateSelection();
  render();
}

// ---------- Render ----------
function makeCard(item, index) {
  const card = document.createElement("button");
  card.type = "button";
  card.className = "card loading";
  card.dataset.url = item.url;
  card.title = item.url;
  card.setAttribute("aria-label", `Screen ${index}, ${item.w} × ${item.h}`);
  card.setAttribute("aria-pressed", "true");

  const thumb = document.createElement("div");
  thumb.className = "thumb";

  // The preview uses the small version (thumb) when available; if it fails, try the full URL.
  const img = new Image();
  img.loading = "lazy";
  img.decoding = "async";
  img.referrerPolicy = "no-referrer";
  img.alt = "";
  img.addEventListener("load", () => card.classList.remove("loading"));
  img.addEventListener("error", () => {
    if (img.src !== item.url && !img.dataset.retried) {
      img.dataset.retried = "1";
      img.src = item.url;
      return;
    }
    card.classList.remove("loading");
    card.classList.add("broken");
  });
  img.src = item.thumb || item.url;

  const tick = document.createElement("span");
  tick.className = "tick";
  tick.innerHTML = CHECK_SVG; // static constant

  const meta = document.createElement("div");
  meta.className = "meta";
  meta.textContent = `${item.w}×${item.h}`;

  thumb.append(img, tick);
  card.append(thumb, meta);
  return card;
}

function updateSelection() {
  for (const [url, card] of cards) {
    card.setAttribute("aria-pressed", String(state.selected.has(url)));
  }
}

els.grid.addEventListener("click", (e) => {
  const card = e.target.closest(".card");
  if (!card) return;
  const url = card.dataset.url;
  if (state.selected.has(url)) state.selected.delete(url);
  else state.selected.add(url);
  card.setAttribute("aria-pressed", String(state.selected.has(url)));
  render();
});

const images = (n) => `${n} ${n === 1 ? "image" : "images"}`;

function emptyCopy(total) {
  if (state.scanning) {
    return ["Scanning…", `${images(state.count)} found so far. Keep the tab open.`];
  }
  if (state.error || !state.supported) {
    return [
      "Can't scan this page",
      state.error || "The extension only works on https pages. Open Mobbin, Pixlpin, or a MangaDex chapter, then click the extension icon again.",
    ];
  }
  if (state.scanned && !total) {
    return [
      "No images yet",
      "No matching images on this page. Turn on auto-scroll or open a screen list, then scan again.",
    ];
  }
  return [
    "Grab screens from this page",
    "Open a screen or flow list on Mobbin or Pixlpin, or a chapter on MangaDex, then click Scan page.",
  ];
}

function statusText(job, showJob, total) {
  if (state.error && total) return state.error;
  if (showJob && job.status === "running") {
    return `Downloading ${job.done}/${job.total}` + (job.failed ? ` · ${job.failed} failed` : "");
  }
  if (showJob && job.status === "done") {
    const ok = job.total - job.failed;
    let s = `Done: ${ok} succeeded, ${job.failed} failed, ${job.zips} ZIP ${job.zips === 1 ? "file" : "files"}.`;
    if (job.failed) s += " Failed items are listed in _failed.txt.";
    return s;
  }
  if (showJob && job.status === "cancelled") return "Download cancelled.";
  if (showJob && job.status === "error") return "Download failed. Try again.";
  if (state.scanning) return `Scanning… ${images(state.count)}`;
  if (total) return `${images(total)} found.`;
  return "";
}

function render() {
  const job = state.job;
  const running = job?.status === "running";
  const showJob = !!job && !state.jobDismissed;
  const total = state.items.length;
  const sel = state.selected.size;

  // Scan button: primary when ready, secondary while running
  els.scanLabel.textContent = state.scanning ? "Stop scan" : "Scan page";
  els.scanIcon.hidden = state.scanning;
  els.stopIcon.hidden = !state.scanning;
  els.scan.classList.toggle("btn-primary", !state.scanning);
  els.scan.classList.toggle("btn-secondary", state.scanning);
  els.scan.disabled = !state.supported || running || state.resetting;
  els.autoscroll.disabled = state.scanning;
  els.reset.disabled =
    state.resetting || !(total || state.scanning || state.scanned || showJob);

  // Download button: primary when ready, secondary ("Cancel") while running
  els.download.textContent = running ? "Cancel" : "Download ZIP";
  els.download.classList.toggle("btn-primary", !running);
  els.download.classList.toggle("btn-secondary", running);
  els.download.disabled = running ? false : !sel || state.scanning;
  els.count.textContent = total ? `${sel} of ${total} selected` : "";

  // Toolbar: status, select all, progress
  const status = statusText(job, showJob, total);
  els.status.textContent = status;
  els.toggleAll.hidden = !total;
  els.toggleAll.disabled = running;
  els.toggleAll.textContent = total && sel === total ? "Deselect all" : "Select all";
  els.toolbar.hidden = !status && !total;

  const showProgress = (showJob && running) || state.scanning;
  els.progress.hidden = !showProgress;
  els.progress.classList.toggle("indeterminate", state.scanning && !(showJob && running));
  if (showJob && running) {
    els.fill.style.width = job.total ? `${Math.round((job.done / job.total) * 100)}%` : "0";
  } else {
    els.fill.style.width = "";
  }

  // Grid vs empty state
  els.grid.hidden = !total;
  els.empty.hidden = total > 0;
  if (!total) {
    const [title, body] = emptyCopy(total);
    els.emptyTitle.textContent = title;
    els.emptyBody.textContent = body;
  }
}

els.scan.addEventListener("click", onScan);
els.download.addEventListener("click", onDownload);
els.toggleAll.addEventListener("click", onToggleAll);
els.reset.addEventListener("click", onReset);
els.menuBtn.addEventListener("click", () => setMenu(els.menu.hidden));
els.autoscroll.addEventListener("change", () => savePrefs({ autoScroll: els.autoscroll.checked }));
els.darkmode.addEventListener("change", () => {
  applyTheme(els.darkmode.checked);
  savePrefs({ darkMode: els.darkmode.checked });
});
document.addEventListener("click", (e) => {
  if (els.menu.hidden || els.menu.contains(e.target) || els.menuBtn.contains(e.target)) return;
  setMenu(false);
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !els.menu.hidden) setMenu(false, { focus: true });
});

init();
