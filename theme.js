// Applies the saved theme before first paint to avoid a light flash in dark mode.
// This is only a cache; the source of truth is `prefs.darkMode` in chrome.storage.local
// (when unset, the system color scheme is followed). popup.js keeps both in sync.
(() => {
  let theme;
  try {
    theme = localStorage.getItem("theme");
  } catch {
    /* storage unavailable */
  }
  if (theme !== "dark" && theme !== "light") {
    theme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  document.documentElement.dataset.theme = theme;
})();
