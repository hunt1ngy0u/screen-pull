# Screen Pull (personal)

Chrome (MV3) extension that grabs screen image URLs from the active page
(mobbin.com, pixlpin.com, mangadex.org) and downloads them as a ZIP. For personal reference only.

## Install

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and pick this folder.
3. Open a screen page on Mobbin/Pixlpin (log in as usual), or a chapter on MangaDex in long strip mode, then click the extension icon.

## Use

Scan page -> select/deselect thumbnails -> Download ZIP.
ZIPs are saved to `Downloads/ScreenGrabber/` (split into 50 images per file).

Use the reset button (circular arrow, next to Scan page) to stop a running scan,
clear the results, and start over.

## Settings

The hamburger button (top right) opens a menu with **Auto-scroll** and **Dark mode**.
With no saved choice, dark mode follows your system setting.

## Per-site tuning

Edit `ADAPTERS` in `content.js`: fill in `scope` (selector for the screen list area) and
`exclude` (selectors to ignore, e.g. the header logo) after inspecting the DOM.
