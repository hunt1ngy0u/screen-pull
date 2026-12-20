# Screen Grabber

Personal Chrome MV3 extension: scans screen image URLs on mobbin.com and pixlpin.com, then downloads them as ZIP files.

Read `spec.md` before changing the workflow, the message protocol, or the job schema. Update `spec.md` in the same commit as any behavior change.

## Run and check

No build step and no bundler. Load this folder through `chrome://extensions` > Load unpacked; click the reload button on the extension card after changing code.

Check syntax before finishing: `for f in *.js; do node --check $f; done`. Every behavior change is tested with the manual test list in `spec.md` section 14, because there are no automated tests.

## Component responsibilities

- `content.js`: read the DOM and auto-scroll. Results live in page memory.
- `theme.js`: tiny blocking script in `popup.html`'s head that applies the cached theme before first paint. Keep it dependency-free (MV3 forbids inline scripts).
- `popup.js`: UI only. The popup closes when it loses focus, so long-running work lives in other components.
- `background.js`: orchestrator. Job state lives in `chrome.storage.session` (key `job`) and changes only through `updateJob` (or `CLEAR_JOB`, which uses the same queue), so it is safe when the service worker is killed.
- `offscreen.js`: image fetching and ZIP building. Blob URLs are created here and released through the `REVOKE` message after the download ends.

## Conventions

- Plain JavaScript. The only dependency is the vendored `lib/fflate.umd.js`, because MV3 rejects remote code.
- Every message carries a `target` (`content`, `popup`, `background`, `offscreen`); a listener returns immediately if the target is not its own. Add new message types to the table in `spec.md` section 7.
- Sends from the content script to the popup and from offscreen to background end with `.catch(() => {})`, because the receiver may not exist.
- The `ZIP_READY` handler calls `updateJob` as its first step, before any `await`, so the order relative to `DONE` is preserved.
- Per-site selectors live only in `ADAPTERS` in `content.js`.
- Write page-derived strings (URLs, `alt`) to the DOM through `textContent` or element properties. `innerHTML` is only for static constants.
- Only fetch `https:` URLs.
- UI text and comments are in English, sentence case; identifiers are in English.

## UI style

The popup follows the tokens in `design.md`. Use the `--color-*` variables in `popup.css`.

- All colors are achromatic; states are distinguished by font weight, opacity, and outline.
- Elevation through a 1 px hairline, no shadows.
- Radius 10 px; pill only for action buttons (primary: black `#0d0d0d` with white text, matching the ChatGPT screenshot; secondary: white with a hairline); square badges.
- Icons are line icons: 16 px, ~1.5 px stroke, round caps and joins, `currentColor`. Icon-only ghost controls use `.btn-icon` (28 px, 10 px radius, hover veil) and need both `title` and `aria-label`.
- The thumbnail grid must use `grid-auto-rows: max-content`; without it, `overflow: hidden` cards collapse into lines.
- The minimum image width is the `MIN_WIDTH` constant in `content.js`, not a UI input.
- System font; sizes 12/14/16 px, and 24 px/600 only for the empty-state title.
- Dark mode is the same set of semantic `--color-*` tokens redefined under `:root[data-theme="dark"]` in `popup.css`. Never hardcode colors in components; use the tokens so both themes work. `--color-pure-white` means "canvas" and `--color-graphite-ink` means "text", not literal white and ink.
- Settings (Auto-scroll, Dark mode) live in the hamburger menu. Save them with `savePrefs(patch)`, which merges into `prefs`; never `set({ prefs: {...} })` directly, or one setting will erase the other.
- Reset is a round 36 px secondary action button next to Scan page; the hamburger is a 28 px `.btn-icon`.
- The logo is the pink ski-mask duck with a white body in `icons/` (transparent PNGs at 16/32/48/128 px); the colors were picked to read on both themes. The popup header uses `icons/icon-48.png` at 24 px.

## Gotchas

- The content script has a `window.__screenGrabber` guard. After changing `content.js`, reload the site tab; otherwise the old version keeps running.
- `chrome.downloads` is only available in the service worker, not in offscreen.
- `fetch` from offscreen is CORS-free thanks to `host_permissions`. A 403 usually comes from a `Referer` check or an expired signed URL.
- Unloaded `<img>` elements are scanned through `data-src`; small blur placeholders (natural width < 50 px) are not treated as final images.
- On Next.js pages, `/_next/image?url=…` is unwrapped to the original URL in `toAbsolute`.
- Reset (`RESET` to the content script) waits for a running scan to fully stop before clearing items, so the scroll position is restored and late `collect()` calls cannot repopulate the list. The popup ignores `SCAN_PROGRESS` while `state.scanned` is false for the same reason.
- Reset never clears a running download job; the reset button is disabled while a job is `running`.

## Scope

Personal reference only, from an account that is already logged in. New features stay inside that scope: grabbing content the user can already see, with no collaboration, publishing, or access bypass.
