// Sets light or dark before the page paints: the saved choice, else the system setting.
"use strict";
(function () {
  let t = null;
  try { t = localStorage.getItem("fv.theme"); } catch (e) { /* storage blocked */ }
  if (t !== "light" && t !== "dark") t = matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  document.documentElement.dataset.theme = t;
})();
