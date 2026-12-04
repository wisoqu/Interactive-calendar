/* Apply the saved/system theme before the first paint so dark mode does not
 * flash a white page. Kept as a separate same-origin file because production
 * CSP allows script-src 'self' and blocks inline scripts. */
(function () {
  try {
    var saved = localStorage.getItem("preferred_theme");
    var dark =
      saved === "dark" ||
      (saved !== "light" &&
        window.matchMedia &&
        window.matchMedia("(prefers-color-scheme: dark)").matches);
    var root = document.documentElement;
    if (dark) root.classList.add("dark");
    root.style.colorScheme = dark ? "dark" : "light";
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", dark ? "#09090b" : "#fafafa");
  } catch (e) {}
})();
