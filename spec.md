# Screen Pull: Specification

Chrome (Manifest V3) extension for personal use. Grabs screen image URLs from the active page on mobbin.com, pixlpin.com, and mangadex.org, then downloads them as ZIP files.

Status: MVP (version in `manifest.json`). The code lives in this repo; this document is the reference for expected behavior.

## 1. Goals and non-goals

**Goals**
- Scan the open page and collect screen image URLs, including ones that appear while scrolling (lazy load).
- Show the results as thumbnails that can be selected or dropped.
- Download the selected images as one or more ZIP files with sequential names.
- Keep working even when the popup is closed.
- Let the user reset everything and start over with one click.
- Offer a light and a dark theme.

**Non-goals**
- Distribution through the Chrome Web Store or to other users.
- Bypassing login, paywalls, or access restrictions. The extension only grabs what the logged-in account can already see.
- Storing or syncing image collections to the cloud.
- Capturing images that exist only in a `<canvas>` or inline SVG.

**Copyright note.** UI screens are copyrighted work and both sites' ToS generally forbid scraping. Manga pages on MangaDex belong to their authors and scanlation groups. Downloads are for personal reference or offline reading only and are not redistributed.

## 2. Persona and scenario

A single user (the extension owner) collecting UI design references. Main scenario: open a flow or screen list page, scan, select, download.

## 3. Functional requirements

| ID | Requirement | Done when |
|----|-------------|-----------|
| FR-1 | Scan the active page | Clicking "Scan page" fills the grid with images that pass the size filter, with no duplicate URLs |
| FR-2 | Auto-scroll | The page scrolls from top to bottom, then the original scroll position is restored; stops when the page height and image count do not grow for 3 consecutive steps, or the time/count limit is reached |
| FR-3 | Stop scan | The button becomes "Stop scan" while running; results so far stay visible |
| FR-4 | Size filter | Images narrower than `MIN_WIDTH` (160 px, a constant in `content.js`, no UI input) are excluded |
| FR-5 | Select images | All images are selected after a scan; clicking a card toggles it; "Select all"/"Deselect all" works; the "N of M selected" count is accurate |
| FR-6 | Download ZIP | Selected images are fetched, put in a ZIP named `NNN-slug.ext`, and saved to `Downloads/ScreenGrabber/` |
| FR-7 | Split into batches | One ZIP holds at most 50 images; more than that becomes `-part1`, `-part2`, and so on |
| FR-8 | Progress | The popup shows `done/total` and the failed count; progress remains visible if the popup is closed and reopened, and the last download result stays visible for 10 minutes after it finishes |
| FR-12 | Live preview | Thumbnails appear gradually during the scan; the user's selection is not overwritten when new items arrive |
| FR-9 | Cancel | The "Cancel" button stops fetching; status becomes "Download cancelled" |
| FR-10 | Failure report | Failed images are logged in `_failed.txt` inside the last ZIP (`url<TAB>reason`) |
| FR-11 | Preferences | The auto-scroll and dark mode choices persist between sessions and never overwrite each other |
| FR-13 | Reset | The reset button stops a running scan, clears the collected items (in both the popup and the page), clears the grid, selection, error, and any finished download status, and returns the popup to its empty state. It is a hard reset: it also cancels a running download and returns the page to the top, so the next scan starts from the beginning. It sits next to "Scan page" and is disabled only while there is nothing to reset. Preferences are kept |
| FR-14 | Settings menu | A hamburger button in the header opens a menu with two switches: Auto-scroll and Dark mode. The menu closes on outside click or Escape (focus returns to the button). Auto-scroll is disabled while a scan runs |
| FR-15 | Dark mode | Switching applies immediately, with no page reload and no flash of the wrong theme on the next open. With no saved choice, the system color scheme is followed |

## 4. Non-functional requirements

- **Privacy:** no telemetry and no network requests other than to the scanned page and image URLs.
- **No remote code:** all scripts are bundled locally (MV3 rule). ZIP library: fflate 0.8.4 at `lib/fflate.umd.js`.
- **Resilience:** Chrome may kill the service worker at any time without corrupting the job.
- **Memory:** ZIPs are split per batch to keep RAM under control; compression is off (`level: 0`) because images are already compressed.
- **Safety limits:** at most 1000 images per scan, 3 minutes of auto-scroll.
- **Minimum version:** Chrome 116 (`chrome.runtime.getContexts`).

## 5. Architecture

```
┌──────────────────────────┐
│ Popup (UI)               │  Scan, Reset, menu, thumbnail grid, Download ZIP
└───────┬──────────┬───────┘
        │          │ chrome.runtime.sendMessage
        │   ┌──────▼───────────────────┐        ┌───────────────────────────┐
        │   │ Service Worker           │◄──────►│ Offscreen Document        │
        │   │ (orchestrator)           │        │ - parallel fetch + retry  │
        │   │ - job status             │        │ - build ZIP + blob URL    │
        │   │ - chrome.downloads       │        └───────────────────────────┘
        │   └──────────────────────────┘
        │ chrome.tabs.sendMessage
┌───────▼──────────────────┐
│ Content Script           │  injected when the popup opens
│ - scan DOM               │
│ - auto-scroll            │
│ - per-site adapters      │
└──────────────────────────┘
```

| Component | Responsibility | Must not |
|-----------|----------------|----------|
| Content script (`content.js`) | Read the DOM, auto-scroll, keep results in page memory, send progress | Fetch image files over the network (the one exception: it reads in-page `blob:` images when asked, via `READ_BLOB`) |
| Popup (`popup.html/css/js`, `theme.js`) | UI, start scans and downloads, reset, show status | Hold long-running work (the popup closes when it loses focus) |
| Service worker (`background.js`) | Start/cancel jobs, store job status, trigger `chrome.downloads`, manage the offscreen document, clear finished jobs | Keep state in global variables; create blob URLs |
| Offscreen document (`offscreen.js`) | Fetch images, retry, build ZIPs and blob URLs | Call `chrome.downloads` (the API is unavailable there) |

## 6. Workflow

1. The user opens a screen page and clicks the extension icon.
2. The popup sends `GET_STATE` to the content script. If it is not installed yet, the popup injects `content.js` and retries. Any previous scan results are shown immediately.
3. Clicking "Scan page" sends `SCAN` with options. The content script clears its results, runs `collect()`, and starts auto-scroll if enabled.
4. On every scroll step (450 ms delay): `collect()`, then send `SCAN_PROGRESS`.
5. When finished or stopped, the content script sends `SCAN_PROGRESS` with `scanning:false`. The popup calls `GET_STATE` and renders the grid.
6. The user selects images and clicks "Download ZIP". The popup sends `START_DOWNLOAD`.
7. The service worker creates the job in `chrome.storage.session`, creates the offscreen document if needed, and sends `START`.
8. Offscreen processes batch by batch: parallel fetch (4) with retry, sending `PROGRESS` per image.
9. After each batch, offscreen builds the ZIP and blob URL and sends `ZIP_READY`.
10. The service worker calls `chrome.downloads.download`. When the download ends, it sends `REVOKE` so the blob URL is released.
11. After all batches are processed, offscreen sends `DONE`. The job becomes `done` when `finished` is set and every ZIP is saved (`saved >= zips`); the offscreen document is then closed.
12. Reset: the popup sends `RESET` to the content script (which stops any running scan, waits until it has stopped, clears its items, and scrolls the page to the top) and `CLEAR_JOB` to the service worker (which cancels a running download, then removes the job from `storage.session` and closes the offscreen document), both at once. It then waits for any in-flight grid sync and clears its own state and grid.

## 7. Message protocol

Every message carries a `target` (`content`, `popup`, `background`, `offscreen`). Listeners ignore messages not meant for them.

| Direction | `type` | Payload | Response |
|-----------|--------|---------|----------|
| popup → content | `GET_STATE` | `{ after? }` (number of items the popup already has) | `{ scanning, count, items[] }` (only the items after that position) |
| popup → content | `SCAN` | `{ options: { autoScroll } }` | `{ scanning, count }` |
| popup → content | `CANCEL` | none | `{ ok }` |
| popup → content | `RESET` | none | `{ ok }` (sent after any running scan has stopped and the items are cleared) |
| content → popup | `SCAN_PROGRESS` | `{ count, scanning }` | none (may fail if the popup is closed) |
| popup → background | `START_DOWNLOAD` | `{ items[{url,alt,kind}], site, batchSize, tabId }` | `{ ok }` or `{ error }` |
| popup → background | `CANCEL_DOWNLOAD` | none | `{ ok }` |
| popup → background | `CLEAR_JOB` | none | `{ ok }` (cancels a running job, cancels unfinished ZIP saves, removes the job, closes the offscreen document) |
| background → offscreen | `START` | `{ job: { id, items, site, batchSize, tabId, concurrency } }` | `{ ok }` |
| background → offscreen | `CANCEL` | none | `{ ok }` |
| background → offscreen | `REVOKE` | `{ url }` | none |
| offscreen → background | `READ_BLOB` | `{ tabId, url }` | `{ type, b64 }` or `{ error }` (the background relays it to the content script) |
| background → content | `READ_BLOB` | `{ url }` | `{ type, b64 }` or `{ error }` (only `blob:` URLs of the page's own origin, only on adapters with `allowBlob`) |
| offscreen → background | `PROGRESS` | `{ jobId, done, failed, total }` | none |
| offscreen → background | `ZIP_READY` | `{ jobId, url, filename, count }` | none |
| offscreen → background | `DONE` | `{ jobId, cancelled?, error? }` | none |

## 8. Data model

**Image item** (in content script memory)
```
{ url: string, thumb?: string, w: number, h: number, alt: string, kind: "img" | "bg" | "blob" }
```
`thumb` is a small version already loaded by the page, used only for the popup preview; downloads always use `url`. For `blob` items `thumb` is a 240 px `data:` JPEG made in the page, because the popup cannot open the page's `blob:` URLs.
Dedupe key: full URL without the hash. If the same URL is found again, the largest size is kept.

**Job** (`chrome.storage.session`, key `job`)
```
{ id, status: "running"|"done"|"cancelled"|"error",
  total, done, failed,
  zips,        // number of ZIPs announced by offscreen
  saved,       // number of ZIP downloads that have ended
  dl: { [downloadId]: blobUrl },
  finished,    // offscreen has sent DONE
  startedAt, finishedAt?, error? }
```
One active job at a time. All changes go through the `updateJob` queue (and `CLEAR_JOB`, which uses the same queue). `updateJob` never creates a missing job (only `START_DOWNLOAD` may), so late offscreen messages cannot bring back a reset job.

**Preferences** (`chrome.storage.local`, key `prefs`): `{ autoScroll?: boolean, darkMode?: boolean }`. Each setting is saved by merging into the existing object. `darkMode` unset means "follow the system". The resolved theme is also cached in the popup's `localStorage` (`theme`) only so `theme.js` can apply it before first paint.

## 9. Image extraction rules

1. Sources: `<img>` (including the browser's choice from `<picture>`), `data-src`/`data-lazy-src`/`data-original`/`data-srcset` for images not yet loaded, and `background-image` on `div, figure, a, span, li, section`.
2. For a loaded `<img>` with natural width ≥ 50 px, take the largest candidate from `srcset`; otherwise use `currentSrc`, then `src`.
3. `https:` URLs only. `data:`, `blob:`, and `http:` are skipped, with one exception: on an adapter with `allowBlob`, `blob:` URLs of the page's own origin are accepted (kind `blob`) and read through the content script (`READ_BLOB`), because only the page can open them.
4. URLs of the form `/_next/image?url=…` are unwrapped to the original URL (full resolution).
5. The width that counts is the larger of the natural size and the rendered size. Below `MIN_WIDTH` (160 px) the image is skipped. This value sits above the size of icons, app logos, and avatars (usually ≤ 128 px) and below screen thumbnails; an adapter may override it via `minWidth`.
6. Elements inside the adapter's `exclude` selector are skipped; if `scope` is set, only that area is scanned.
7. Adapters may set `imgSelector` (scan only those `<img>` elements; background images are then skipped), `allowBlob`, `scope`, `exclude`, and `minWidth`. MangaDex uses `imgSelector: ".md--page img"` with `allowBlob`.
8. File naming: `NNN-slug.ext`. Blob items are named `NNN-page.ext`, with the extension taken from the blob's type. `NNN` is sequential with at least 3 digits of padding; `slug` comes from `alt`, or the URL file name, at most 40 ASCII characters. The extension comes from `Content-Type`, falling back to the URL, finally `img`.

## 10. Error handling and edge cases

| Case | Behavior |
|------|----------|
| Page is not `https:` (e.g. `chrome://`) | The popup shows "Can't scan this page"; the Scan button is disabled |
| Popup closed with the menu open | The menu is closed the next time the popup opens |
| Popup closed during scan | The scan continues on the page; when the popup reopens, `GET_STATE` restores status |
| Popup closed during download | The job continues; status is read from `storage.session` |
| HTTP 4xx (except 429) | Not retried; recorded as failed |
| HTTP 5xx, 429, network error | Retry up to 3 times with a 400 ms × attempt delay |
| Response is not an image (e.g. an HTML error page) | Recorded as failed |
| Every image in a batch fails | The batch is skipped without a ZIP; failures still go into `_failed.txt` in the last ZIP |
| Expired signed URL | Fails (403/410); rescan, then download right away |
| Download finishes before it is registered | Handled via `chrome.downloads.search` after registration |
| Service worker killed by Chrome | State is safe in `storage.session`; woken by a message or download event |
| Offscreen crash, job stuck at `running` | The "Cancel" button resets the job, after which Reset can clear it |
| Reset during a scan | The scan stops, the scroll position is restored, and no items remain |
| Reset during a download | The download is cancelled and the job removed; late offscreen messages are ignored |
| Tab closed or navigated away while a `blob:` download runs | The blob pages are gone; the remaining images are recorded as failed ("page not available") |
| Extension reloaded while the page is open | The old content script is invalid; reload the tab |

## 11. UI specification

Follows `design.md` ("graphite ink on warm paper").

- **Size:** popup 380 × 560 px. 52 px header, controls area, status, progress, scrollable 3-column grid, footer.
- **Colors:** fully achromatic. Canvas and header `#ffffff` (no rule), footer `#f9f9f9`, text `#0d0d0d`, secondary `#5d5d5d`, muted `#8f8f8f`, hairline `#0000001a`, hover `#0000000d`.
- **Elevation:** 1 px hairline border, no shadow.
- **Logo:** the pink ski-mask duck with a white body (chosen so it reads on both themes). Used as the extension icon (`icons/icon-16/32/48/128.png`, transparent background) and as the 24 px mark in the popup header.
- **Header:** logo and title on the left; on the right the site hostname and the hamburger button.
- **Controls row:** the "Scan page" pill (fills the width) and, to its right, the reset button.
- **Reset button:** round secondary action button, 36 × 36 px (white fill, hairline border, pill radius, same height as the scan button), 16 px counter-clockwise circular arrow (line icon, 1.5 px stroke at 16 px, round caps and joins, `currentColor`). Disabled: muted icon and lighter border. Tooltip and accessible name: "Reset scan and results".
- **Hamburger button:** compact icon button, 28 × 28 px, transparent, 10 px radius, hover veil, 16 px three-line icon. Tooltip and accessible name: "Settings"; `aria-expanded` reflects the menu state.
- **Settings menu:** a surface card anchored under the hamburger (224 px wide, canvas fill, 1 px strong hairline, 10 px radius, no shadow, 6 px padding). Two rows, 8/10 px padding, label left and switch right, hover veil: "Auto-scroll" and "Dark mode".
- **Dark theme:** same achromatic semantic tokens, inverted: canvas `#212121`, footer `#171717`, text `#ececec`, secondary `#b4b4b4`, muted `#8f8f8f`, hairline `#ffffff1a` (strong `#ffffff33`), hover `#ffffff14`, disabled/track `#3a3a3a`. The primary pill becomes light (`#ececec`) with canvas-colored text. Derived from the light tokens; `design.md` itself documents only the light theme.
- **Buttons:** 36 px tall, single-line label. Primary actions (Scan page, Download ZIP) are black `#0d0d0d` pills with white text, following the ChatGPT "Log in" button; in-progress actions (Stop scan, Cancel) are white pills with a hairline. Auto-scroll is a switch.
- **Radius:** 10 px for cards and ghost/icon buttons; pill only for action buttons; selection badge is square (0 px).
- **Typography:** system font; 12/14/16 px for UI text, 24 px/600 only for the empty-state title.
- **Thumbnail selection:** 3:4 ratio, `cover` image aligned to the top, natural size under the card. Selected: 2 px `#0d0d0d` outline and a white check in a black badge; not selected: image dimmed (opacity 0.4) with an empty box. The grid uses `grid-auto-rows: max-content` so rows do not collapse to 0 px.
- **Main states:** empty, scanning (grid fills live), no results, results ready, downloading (button becomes "Cancel"), done, cancelled, error, unsupported page.
- **UI text:** English, sentence case, active verbs.

## 12. Permissions

| Permission | Reason |
|------------|--------|
| `activeTab`, `scripting` | Inject the content script into the active tab when the popup opens |
| `downloads` | Save ZIPs to `Downloads/ScreenGrabber/` |
| `offscreen` | Hidden document for fetching and building ZIPs/blob URLs |
| `storage` | Job status (`session`) and preferences (`local`) |
| `host_permissions: https://*/*` | Fetch images from any CDN without CORS obstacles. Can be narrowed to the Mobbin/Pixlpin CDN hosts once they are known |

## 13. File structure

```
screen-pull/
├── manifest.json
├── background.js      service worker
├── content.js         scan DOM + auto-scroll + ADAPTERS
├── offscreen.html
├── offscreen.js       fetch + ZIP
├── popup.html
├── popup.css          tokens from design.md (+ dark theme)
├── popup.js
├── theme.js           applies the saved theme before first paint
├── icons/             duck logo: icon-16/32/48/128.png
├── lib/fflate.umd.js  ZIP library (vendored)
├── README.md
├── CHANGELOG.md
├── design.md          UI reference
├── spec.md
└── CLAUDE.md
```

## 14. Manual tests (acceptance)

1. Install unpacked; the duck icon appears without errors in `chrome://extensions`.
2. On a lazy-loaded screen list page: scan with auto-scroll on; more images than without auto-scroll; scroll position returns to where it was.
3. Stop the scan midway; the grid shows the results so far.
4. Close the popup while a scan runs, then reopen; status and results are restored.
5. Uncheck some images and download; the ZIP contains only the selected ones, named `001-…`, `002-…`.
6. Select more than 50 images; `-part1` and `-part2` are produced.
7. Close the popup during a download; the download still finishes and reopening shows "Done".
8. Turn off the network mid-download; failed images are recorded in `_failed.txt`.
9. Click "Cancel" during a download; status changes and no new ZIP appears.
10. Open `chrome://extensions`, then the popup; "Can't scan this page" appears, with no errors in the console.
11. Click the reset button after a scan; the grid, selection, and count clear, the empty state returns, and "Scan page" works again. Click it during a scan; the scan stops, the scroll position is restored, and the grid is empty.
12. Open the hamburger menu; it shows Auto-scroll and Dark mode. Click outside or press Escape; it closes. Toggle Dark mode; the popup switches at once, and after closing and reopening it is still dark with no light flash. Toggle Auto-scroll, reload the extension, and confirm both choices were kept.
13. On a MangaDex chapter in long strip mode: scan with auto-scroll; only the page images appear (no logo or avatar) with working previews; download; the ZIP holds `001-page.png`, `002-page.png`, … in reading order and the pages open correctly. Close the tab mid-download; the rest are listed in `_failed.txt`.
14. Finish a download, click reset, close and reopen the popup; the old "Done" message does not come back. Start a download and click reset in the middle; the download stops, the button returns to "Download ZIP", and no new ZIP appears.

## 15. Risks and limitations

- Site DOM structures change at any time; fixes go in `ADAPTERS` (`scope`, `exclude`).
- CDNs that check the `Referer` header or use signed URLs may reject fetches from the extension. Planned mitigation: a `declarativeNetRequest` rule that sets `Referer`.
- Images in `<canvas>` or inline SVG are not captured.
- MangaDex single-page mode keeps only a few pages loaded, so scan in long strip mode. If the reader frees pages that scroll out of view, the scan can miss them (to be checked on a long chapter).
- ToS and copyright violations are the user's risk; personal use only.

## 16. Open questions and roadmap

- The Mobbin and Pixlpin image CDN hosts (to narrow `host_permissions`).
- The exact `scope`/`exclude` selectors per site after inspecting the DOM.
- File naming from the app/screen name when available in the DOM, instead of `alt`; for MangaDex, the manga title and chapter number in the ZIP name.
- UI options for ZIP batch size and parallel request count.
- A `Referer` rule if proven necessary.
