// Loading bar: fills as the big files finish downloading (weights are their sizes in MB), then
// the app calls fvLoading.done() once the scenery is decoded.
// The first visit shows the About text above the bar, until Start is pressed.
"use strict";
(function () {
  let first = true;
  try { first = !localStorage.getItem("fv.seen"); } catch (e) { /* storage blocked */ }
  document.getElementById("loading").classList.toggle("first", first);
  const bar = document.getElementById("lprog");
  const flight = new URLSearchParams(location.search).get("flight") || "demo";
  const W = { "three.js": 2.2, "three-post.js": 0.1, "polyhaven.js": 5.9, "uPlot.iife.min.js": 0.05, "mp4-muxer.js": 0.05 };
  W[flight + ".js"] = flight === "demo" ? 0.8 : 2;
  const total = Object.values(W).reduce((a, b) => a + b, 0) + 1; // + 1 for decoding the scenery
  const seen = new Set(), part = {};
  let got = 0;
  const show = (f) => (bar.style.width = (100 * f).toFixed(1) + "%");
  const update = () => {
    let p = got;
    for (const k in part) if (!seen.has(k)) p += W[k] * part[k];
    show(Math.min(0.97, p / total));
  };
  if (window.PerformanceObserver) new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      const name = e.name.split("?")[0].split("/").pop();
      if (W[name] && !seen.has(name)) { seen.add(name); got += W[name]; }
    }
    update();
  }).observe({ type: "resource", buffered: true });
  // part(name, fraction): a file the app downloads itself, with byte progress (the flight).
  window.fvLoading = { first, done: () => show(1), part: (name, f) => { if (W[name] == null) W[name] = 5; part[name] = f; update(); } };
})();
