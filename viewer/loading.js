// Loading bar: fills as the big files finish downloading (weights are their sizes in MB), then
// the app calls fvLoading.done() once the scenery is decoded.
"use strict";
(function () {
  const bar = document.getElementById("lprog");
  const flight = new URLSearchParams(location.search).get("flight") || "synthetic";
  const W = { "three.js": 2.2, "three-post.js": 0.1, "polyhaven.js": 5.9, "uPlot.iife.min.js": 0.05, "mp4-muxer.js": 0.05, "gifenc.js": 0.02 };
  W[flight + ".js"] = flight === "synthetic" ? 9.9 : flight === "l1" ? 0.15 : 5;
  const total = Object.values(W).reduce((a, b) => a + b, 0) + 1; // + 1 for decoding the scenery
  const seen = new Set();
  let got = 0;
  const show = (f) => (bar.style.width = (100 * f).toFixed(1) + "%");
  if (window.PerformanceObserver) new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      const name = e.name.split("?")[0].split("/").pop();
      if (W[name] && !seen.has(name)) { seen.add(name); got += W[name]; }
    }
    show(Math.min(0.97, got / total));
  }).observe({ type: "resource", buffered: true });
  window.fvLoading = { done: () => show(1) };
})();
