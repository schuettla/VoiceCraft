/* Applied before first paint so a stored theme never flashes the default.
   Kept as an external file: the Tauri CSP allows same-origin scripts only. */
(function () {
  try {
    var theme = localStorage.getItem("voicecraft.theme");
    var colors = {
      phosphor: "#090b0d",
      amber: "#0d0c0b",
      nocturne: "#0b0d14",
      mono: "#ffffff",
      paper: "#ffffff",
      blueprint: "#071426",
      tape: "#f4efe6",
      moss: "#0b1210",
      contrast: "#ffffff",
      terminal: "#050805",
    };
    if (!theme || !colors[theme]) return;
    var root = document.documentElement;
    root.setAttribute("data-theme", theme);
    // Light schemas must not inherit shadcn's dark defaults.
    var light =
      theme === "mono" || theme === "paper" || theme === "tape" || theme === "contrast";
    root.classList.toggle("dark", !light);
    root.style.colorScheme = light ? "light" : "dark";
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", colors[theme]);
  } catch (error) {
    /* blocked storage: keep the default Phosphor Lab */
  }
})();
