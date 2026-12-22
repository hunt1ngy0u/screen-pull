# Changelog

Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and SemVer.
Version number source: `manifest.json`.

## [Unreleased]

### Added
- MangaDex support: open a chapter in long strip mode, scan, and download its pages in reading order as a ZIP (keep the tab open while it downloads).
- Reset button next to Scan page that stops the scan, clears the results, and starts over.
- Settings menu (hamburger button) with Auto-scroll and Dark mode switches.
- Dark mode, following the system setting until you choose one.

### Changed
- Reset now also cancels a running download and scrolls the page back to the top, so the next scan starts from the beginning.
- The app is now called Screen Pull, with a new duck logo, and the interface is in English.

## [0.1.0] - 2026-12-19

### Added
- Scan the active page to collect screen image URLs, with auto-scroll for lazy load.
- Thumbnail grid with image selection and a minimum width filter.
- Download the selected images as ZIP files (at most 50 images per file) to `Downloads/ScreenGrabber/`.
- Download progress that keeps running when the popup is closed, a cancel button, and a `_failed.txt` report.
