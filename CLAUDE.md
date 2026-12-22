# Screen Pull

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
- Only fetch `https:` URLs. The one exception is in-page `blob:` images on adapters with `allowBlob` (MangaDex): the content script reads them (`READ_BLOB`), and only `blob:` URLs of the page's own origin are accepted.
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
- MangaDex reader pages are `blob:` images that only the page can open, so bytes travel content script → background → offscreen as base64. The tab must stay open during the download. Popup previews for those items are `data:` thumbnails made in the page, and `GET_STATE` takes `after` so they are sent once.
- On Next.js pages, `/_next/image?url=…` is unwrapped to the original URL in `toAbsolute`.
- Reset (`RESET` to the content script) waits for a running scan to fully stop before clearing items and scrolling to the top, so late `collect()` calls cannot repopulate the list. The popup ignores `SCAN_PROGRESS` while `state.scanned` is false for the same reason.
- Hard reset (`CLEAR_JOB`) cancels a running download. `updateJob` never recreates a missing job, and `ZIP_READY` ignores a `jobId` that is no longer current, so late offscreen messages after a reset are harmless.

## Versioning

The source of truth for the version is the `version` field in `manifest.json`. Other documents point to it and never copy the number.

Format `MAJOR.MINOR.PATCH` (SemVer). An MV3 manifest accepts only 1-4 integers (0-65535) separated by dots, with no suffix such as `-beta`. Pre-release labels go in `version_name` (e.g. `"0.2.0-beta.1"`), while `version` stays numeric.

### When to bump

During 0.x (pre-stable):

| Type of change | Bump | Example |
|----------------|------|---------|
| Bug fix, `ADAPTERS` selector fix, vendored library update with no API change | PATCH | 0.1.0 → 0.1.1 |
| New feature, new UI option, user-visible behavior change, new message type, new permission | MINOR | 0.1.1 → 0.2.0 |
| Change that breaks stored data or compatibility between components (`prefs` schema, `job` shape, name or payload of an existing message) | MINOR, with a `Breaking` note in the CHANGELOG | 0.2.0 → 0.3.0 |
| Docs, `CLAUDE.md`, refactor with no behavior change, chore | no bump | n/a |

Release 1.0.0 when: the manual tests in `spec.md` section 14 pass on Mobbin and Pixlpin, `ADAPTERS` is filled in from DOM inspection, and `host_permissions` is narrowed to the CDN hosts. After 1.0.0, a breaking change bumps MAJOR.

### Additional rules

- One version bump per release, not per commit. The bump happens in the `chore(release)` commit.
- A new permission or `host_permissions` entry makes Chrome disable the extension until it is re-approved. Bump MINOR and note it in the CHANGELOG.
- `prefs` in `chrome.storage.local` survives across versions. Read it with defaults (`{ ...DEFAULTS, ...prefs }`) and add new fields through the defaults; rename or remove a field only together with a migration.
- `job` in `chrome.storage.session` is cleared by Chrome when the browser closes, so it needs no migration. If its shape changes, update `background.js`, `offscreen.js`, and `popup.js` in one commit.

## Changelog

`CHANGELOG.md` uses the Keep a Changelog format: an `[Unreleased]` section on top, then releases from newest to oldest. Categories: `Added`, `Changed`, `Deprecated`, `Removed`, `Fixed`, `Security`. Breaking changes start with `**Breaking:**`.

Every `feat`, `fix`, or `perf` commit adds one line (written from the user's point of view, not function names) under `[Unreleased]` in the same commit. At release time, `[Unreleased]` is renamed to `[x.y.z] - YYYY-MM-DD` and a new empty `[Unreleased]` section is created above it.

## Git workflow

Principles:

- `main` can always be loaded through Load unpacked and passes `node --check`. All work happens on branches.
- Linear history: rebase the branch onto `main`, then `git merge --ff-only`.
- One logical change per commit, and every commit leaves the extension loadable.
- The agent prepares the changes, the commit message, and a proposed version number. Commits, tags, and pushes are run after the user asks for them.

### Branch naming

`<type>/<short-slug>`, where the type is the same as the commit type: `feat/`, `fix/`, `refactor/`, `docs/`, `chore/`. Examples: `fix/skip-placeholder-images`, `feat/zip-batch-option`.

### Commit messages

Conventional Commits, in English:

```
<type>(<scope>): <imperative summary, max 72 characters, no period>

<body: why, not what. Required for fix: symptom, cause, reason for the solution>

<optional footer: Refs, BREAKING CHANGE: ...>
```

- Types: `feat`, `fix`, `perf`, `refactor`, `docs`, `chore`.
- Scopes: `content`, `popup`, `background`, `offscreen`, `manifest`, `adapter`, `spec`, `deps`, `release`.
- Breaking change: add `!` after the scope and a `BREAKING CHANGE:` footer.

Examples:

```
fix(content): skip blur placeholders under 50px natural width

Lazy-loaded <img> briefly shows a tiny blurred placeholder whose
rendered size passes the min-width filter, so the placeholder URL
ended up in results. Check naturalWidth before using currentSrc and
fall back to data-src otherwise.
```

```
feat(popup): add batch size option for ZIP splitting
```

```
chore(release): v0.2.0
```

### Fixing a bug

1. Reproduce first and write down the steps: page, action, wrong result.
2. `git switch main && git switch -c fix/<slug>`.
3. Fix the root cause with the smallest possible change; no refactoring in the same commit.
4. If `spec.md` is wrong or a new edge case turns up, update `spec.md` (section 10) in the same commit.
5. Verify: `node --check`, reload the extension and the tab, repeat the reproduction steps, then run the related manual tests from `spec.md` section 14.
6. Commit `fix(<scope>): ...` with a body covering symptom, cause, and solution. Add a `Fixed` line under `[Unreleased]`.
7. Rebase onto `main`, `merge --ff-only`, then release a PATCH (see Release).

### New feature

1. Make sure the feature is in scope (see Scope), then write the change into `spec.md` first: the requirement (new FR), message types (section 7), data model (section 8), test steps (section 14).
2. `git switch -c feat/<slug>`.
3. For a large feature, split the implementation per component (`feat(background): ...`, `feat(popup): ...`). The `spec.md` change goes in the commit that changes the behavior.
4. New UI follows the UI style section.
5. Verify with the relevant manual tests plus new test steps; also run the tests that touch the components you changed.
6. Add an `Added` line under `[Unreleased]`, merge, then release a MINOR.

### Site selector fix

Mobbin's or Pixlpin's DOM changed and scan results are empty or full of icons: change `ADAPTERS` only. Commit `fix(adapter): ...` with a body naming the site, the old and new selectors, and the page used for testing. Release a PATCH.

### Refactor, docs, chore

No version bump and no CHANGELOG entry (unless the effect is user-visible, then `Changed`). Behavior stays the same, proven by running the relevant manual tests, since there are no automated tests.

### Updating the vendored library

Replace `lib/fflate.umd.js`, update its version number in `spec.md` section 4, and run the download tests (scenarios 5 and 6). Commit `chore(deps): bump fflate to x.y.z`, release a PATCH.

### Breaking changes

When the `prefs` schema, the `job` shape, or the message protocol changes: write a migration or a read-with-defaults reader, change all related components in one commit, update the tables in `spec.md` sections 7 and 8, mark the commit with `!`, and note `**Breaking:**` in the CHANGELOG. Release a MINOR (MAJOR after 1.0.0).

### Undoing changes

On `main`, use `git revert <sha>`. `reset --hard` and force push to `main` are not used. On a personal branch, force push only with `--force-with-lease`.

## Release

1. Be on `main` with a clean working tree; `node --check` passes and the relevant manual tests pass.
2. Decide the new version from the "When to bump" table.
3. Change `version` in `manifest.json`; in the CHANGELOG, rename `[Unreleased]` to `[x.y.z] - YYYY-MM-DD` and create a new empty `[Unreleased]`.
4. `git commit -am "chore(release): vX.Y.Z"`.
5. `git tag -a vX.Y.Z -m "vX.Y.Z"`.
6. If there is a remote: `git push origin main vX.Y.Z`.
7. Reload the extension and confirm the new version shows in `chrome://extensions`.
8. Optional backup: `git archive --format=zip -o ../screen-pull-vX.Y.Z.zip vX.Y.Z`.

## Repo hygiene

- Before committing, read `git status` and `git diff --staged`; stage per file or with `git add -p`.
- `.gitignore` contains `.DS_Store`, `*.zip`, and `node_modules/`.
- New repo: `git init`, first commit `chore: initial commit`, then `git tag -a v0.1.0 -m "v0.1.0"` for the current MVP state.
- Downloaded files, image ZIPs, and session data stay out of the repo.

## Scope

Personal reference or offline reading only, of content the user can already see in their browser (logged in, where the site needs it). New features stay inside that scope: no collaboration, no publishing or redistribution, no access bypass.
