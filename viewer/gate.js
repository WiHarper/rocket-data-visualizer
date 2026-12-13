// Phones get a notice instead of the viewer (it needs a big screen and a desktop GPU). Runs before
// the rest of the page loads; window.stop() keeps a phone from downloading ~10 MB it won't use.
// "Continue anyway" remembers the choice for this tab and reloads.
"use strict";
(function () {
  const phone = matchMedia("(pointer: coarse)").matches && Math.min(screen.width, screen.height) < 600;
  if (!phone || sessionStorage.getItem("fv.anyway")) return;
  document.getElementById("gate").hidden = false;
  document.getElementById("loading").hidden = true;
  document.getElementById("gatego").onclick = function () { sessionStorage.setItem("fv.anyway", "1"); location.reload(); };
  window.stop();
})();
