// Linked uPlot charts: altitude, vertical speed, acceleration and (with a gyro) attitude.
// Shared x scale (T+ s), flight-logic state band, event markers, drag for range stats (and zoom),
// click to seek.
"use strict";

// Every chart the viewer can draw, in the default order; extra: hidden until asked for. A log without
// the sensor for one simply doesn't show it.
FV.CHARTS = [
  { key: "alt", name: "Altitude" }, { key: "vz", name: "Vertical speed" }, { key: "acc", name: "Acceleration" },
  { key: "att", name: "Tilt" }, { key: "roll", name: "Roll rate and angle" }, { key: "tab", name: "Commanded fin angle" },
  { key: "side", name: "Sideways acceleration", extra: true }, { key: "rates", name: "Pitch and yaw rate", extra: true },
];

FV.Charts = class {
  constructor(host, app) {
    this.host = host;
    this.app = app;
    this.plots = [];
    this.win = "full"; // "full" | number (follow window, s) | [a, b]
    // Where the mouse was let go (the range box opens there), before uPlot's own handler runs.
    window.addEventListener("mouseup", (e) => (this.lastUp = [e.clientX, e.clientY]), true);
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && document.getElementById("rangebox")) this.closeRange(); });
    // A press anywhere else closes the range box (a drag on a chart opens the next one).
    document.addEventListener("pointerdown", (e) => { const b = document.getElementById("rangebox"); if (b && !b.contains(e.target)) this.closeRange(); }, true);
    this.loadPrefs();
  }

  // Which charts show and in what order: { order: [keys], off: [keys] }, remembered on this computer.
  loadPrefs() {
    let p = {};
    try { p = JSON.parse(localStorage.getItem("fv.charts") || "{}"); } catch (e) { /* storage blocked */ }
    const keys = FV.CHARTS.map((c) => c.key), had = Array.isArray(p.order) ? p.order.filter((k) => keys.includes(k)) : [];
    this.order = [...had, ...keys.filter((k) => !had.includes(k))];
    this.off = new Set(Array.isArray(p.off) ? p.off : FV.CHARTS.filter((c) => c.extra).map((c) => c.key));
  }
  savePrefs() {
    try { localStorage.setItem("fv.charts", JSON.stringify({ order: this.order, off: [...this.off] })); } catch (e) { /* storage blocked */ }
    this.pick();
  }
  resetPrefs() {
    try { localStorage.removeItem("fv.charts"); } catch (e) { /* storage blocked */ }
    this.loadPrefs();
    this.pick();
  }
  pick() {
    this.specs = this.order.filter((k) => !this.off.has(k)).map((k) => this.all.find((s) => s.key === k)).filter(Boolean);
    FV.noCharts = !this.specs.length; // the 3D view then takes the whole stage
  }
  has(key) { return this.all.some((s) => s.key === key); }

  setFlight(F) { this.F = F; this.all = this.makeSpecs(F); this.pick(); }

  makeSpecs(F) {
    const G = FV.G, imu = F.imu, baro = F.baro;
    const hz = (v) => (v >= 100 ? Math.round(v / 10) * 10 : Math.round(v)) + " Hz";
    const alt = { title: "Altitude AGL (m)", key: "alt" };
    if (F.status && F.status.agl.some(Number.isFinite)) {
      const j = joinXY(baro.t, baro.agl, F.status.t, F.status.agl, -2);
      alt.data = [j.x, j.a, j.b];
      alt.series = [
        { label: "baro", name: "Altitude", unit: "m", stroke: "#7cc4ff", width: 1.5 },
        { label: "flight logic", name: "Altitude (flight logic)", unit: "m", stroke: "#ffcf5c", width: 1.2, dash: [5, 4], spanGaps: true, pts: false },
      ];
    } else {
      alt.data = [baro.t, baro.agl];
      alt.series = [{ label: "baro", name: "Altitude", unit: "m", stroke: "#7cc4ff", width: 1.5 }];
    }
    const vz = {
      title: "Vertical speed (m/s)", key: "vz",
      data: [baro.t, baro.vz], series: [{ label: "", name: "Vertical speed", unit: "m/s", stroke: "#9fe6a0", width: 1.5 }], zero: true,
    };
    const acc = {
      title: F.derived_acc ? "Acceleration from altitude (g)" : "Acceleration (g)" + (F.clip_mps2 ? ", clips at ±" + (F.clip_mps2 / G).toFixed(1) + " g" : ""),
      key: "acc", data: F.derived_acc ? [imu.t, imu.axialG] : [imu.t, imu.axialG, imu.magG], zero: true,
      series: F.derived_acc ? [{ label: "", name: "Axial accel", unit: "g", stroke: "#ff9f5a", width: 1.2 }] : [
        { label: "axial", name: "Axial accel", unit: "g", stroke: "#ff9f5a", width: 1.2 },
        { label: "total", name: "Total accel", unit: "g", stroke: "#c8a2ff", width: 1, alpha: 0.75 },
      ],
      clip: F.clip_mps2 ? F.clip_mps2 / G : null,
    };
    const specs = [alt, vz, acc];
    if (!F.derived_acc && imu.ax.some((v) => v !== 0)) {
      specs.push({
        title: "Sideways acceleration (g)", key: "side", zero: true, data: [imu.t, imu.ax.map((v) => v / G), imu.ay.map((v) => v / G)],
        series: [{ label: "x", name: "Accel x", unit: "g", stroke: "#7cc4ff", width: 1.1 }, { label: "y", name: "Accel y", unit: "g", stroke: "#ffd166", width: 1.1 }],
      });
    }
    if (F.tab) {
      specs.push({
        title: "Commanded fin angle (°)", key: "tab", zero: true, data: [F.tab.t, F.tab.deg],
        series: [{ label: "", name: "Fin command", unit: "°", stroke: "#ffd166", width: 1.3 }],
      });
    }
    if (F.has_gyro) {
      specs.push({
        title: "Tilt (°)", key: "att", data: [imu.t, imu.tilt],
        series: [{ label: "", name: "Tilt", unit: "°", stroke: "#5ce1e6", width: 1.3 }],
      });
      // Roll: rate on the left, roll angle on the right.
      const roll = { key: "roll", dual: true, zero: true, title: "Roll rate (°/s) and roll angle (°)", data: [imu.t, imu.spin, imu.roll], series: [
        { label: "roll rate", name: "Roll rate", unit: "°/s", stroke: "#ff6fae", width: 1.1, scale: "l" },
        { label: "roll angle", name: "Roll angle", unit: "°", stroke: "#ffd166", width: 1.2, scale: "r" },
      ] };
      if (imu.gx) specs.push({
        title: "Pitch and yaw rate (°/s)", key: "rates", zero: true, data: [imu.t, imu.gx, imu.gy],
        series: [{ label: "x", name: "Rate x", unit: "°/s", stroke: "#5ce1e6", width: 1.1 }, { label: "y", name: "Rate y", unit: "°/s", stroke: "#c8a2ff", width: 1.1 }],
      });
      specs.push(roll);
    }
    return specs;
  }

  // Lay the charts out inside the stage. s = CSS px per design unit, pr = device px per CSS px.
  build(s, pr = devicePixelRatio) {
    this.destroy();
    this.s = s;
    this.pr = pr;
    // Patched uPlot (tools/vendor.py): canvases at our ratio, not devicePixelRatio (pinch-zoom).
    window.uPlotPxRatio = () => this.pr;
    if (window.uPlotPxRefresh) uPlotPxRefresh();
    const L = FV.L.charts, n = this.specs.length, gap = 8;
    if (!n) return;
    const h = (L.h - gap * (n - 1)) / n;
    const font = Math.round(11 * s) + "px Roboto, 'Segoe UI', system-ui, sans-serif";
    this.specs.forEach((sp, i) => {
      const el = document.createElement("div");
      el.className = "chart";
      el.style.left = L.x * s + "px";
      el.style.top = (L.y + i * (h + gap)) * s + "px";
      this.host.appendChild(el);
      const u = new uPlot(this.opts(sp, L.w * s, h * s, font, i === 0), sp.data, el);
      u._spec = sp;
      u._el = el;
      this.wire(u);
      this.plots.push(u);
    });
    // Zoomed in: a button in the top chart's title row shows the whole flight again. (A page element, so
    // exports don't get it.)
    const b = (this.outBtn = document.createElement("button"));
    b.id = "chartout"; b.textContent = "Zoom out"; b.title = "Show the whole flight (W, or double-click a chart)";
    b.style.left = (L.x + L.w / 2) * s + "px"; b.style.top = L.y * s + "px";
    b.onclick = () => { this.closeRange(); this.app.setChartWindow("full"); b.blur(); };
    this.host.appendChild(b);
    this.applyWindow(this.app.tl.t, true);
  }

  opts(sp, w, h, font, top) {
    const s = this.s, self = this, T = FV.T, pr = this.pr;
    const axisBase = { stroke: T.axis, font, size: 44 * s, gap: 3 * s, space: 30 * s, ticks: { stroke: T.tick, width: 1, size: 4 * s }, grid: { stroke: T.grid, width: 1 } };
    const showPts = (u, si, i0, i1) => i0 == null || (i1 - i0) < u.bbox.width / (7 * pr);
    const series = [{}].concat(sp.series.map((d) => {
      const c = T.ser(d.stroke);
      return {
        label: d.label, stroke: d.alpha ? hexA(c, d.alpha) : c, width: d.width * s, dash: d.dash && d.dash.map((v) => v * s),
        spanGaps: !!d.spanGaps, scale: d.scale || "y",
        points: { show: d.pts === false ? false : showPts, size: 4.5 * s, width: 1, fill: c, stroke: c },
      };
    }));
    const axes = [
      Object.assign({}, axisBase, { size: 22 * s, space: 50 * s, values: (u, v) => v.map((x) => (x === 0 ? "T0" : (x > 0 ? "+" : "") + +x.toFixed(3))) }),
    ];
    const scales = { x: { time: false, auto: false } };
    if (sp.dual) {
      // Both sides symmetric about zero, so their zero lines meet.
      const sym = (u, a, b) => { const m = Math.max(Math.abs(a), Math.abs(b), 0.5) * 1.1; return [-m, m]; };
      axes.push(Object.assign({}, axisBase, { scale: "l", stroke: T.ser(sp.series[0].stroke) }));
      axes.push(Object.assign({}, axisBase, { scale: "r", side: 1, stroke: T.ser(sp.series[1].stroke), grid: { show: false } }));
      scales.l = { auto: true, range: sym };
      scales.r = { auto: true, range: sym };
    } else {
      // From 100,000 the full number is wider than the margin: 460k.
      const num = new Intl.NumberFormat("en-US"), big = (v) => v.some((x) => Math.abs(x) >= 1e5);
      axes.push(Object.assign({}, axisBase, { scale: "y", values: (u, v) => v.map((x) => (x == null ? "" : big(v) && x ? num.format(x / 1000) + "k" : num.format(x))) }));
      // Empty right axis the same size as the spin axis, so every plot area has the same width.
      axes.push(Object.assign({}, axisBase, { scale: "y", side: 1, grid: { show: false }, ticks: { show: false }, values: (u, v) => v.map(() => "") }));
      scales.y = {
        auto: true,
        range: (u, a, b) => {
          if (sp.clip) { a = Math.min(a, -sp.clip * 1.08); b = Math.max(b, sp.clip * 1.08); }
          const pad = (b - a) * 0.06 || 1;
          return [a - pad, b + pad];
        },
      };
    }
    return {
      width: Math.round(w), height: Math.round(h), legend: { show: false }, pxAlign: 0,
      padding: [20 * s, 8 * s, 0, 0],
      scales, axes, series,
      cursor: { sync: { key: "fv" }, drag: { x: true, y: false, setScale: false }, points: { show: false }, y: false },
      select: { show: true },
      hooks: {
        setCursor: [(u) => self.hover(u)],
        drawClear: [(u) => self.drawBands(u)],
        draw: [(u) => self.drawOverlay(u, top)],
        setSelect: [(u) => {
          if (u.select.width > 4) {
            const a = u.posToVal(u.select.left, "x"), b = u.posToVal(u.select.left + u.select.width, "x");
            self.showRange(u, a, b);
          } else u.setSelect({ left: 0, width: 0, top: 0, height: 0 }, false);
        }],
      },
    };
  }

  wire(u) {
    const box = document.createElement("div");
    box.className = "hv"; box.hidden = true;
    const dots = u._spec.series.map((d) => {
      const e = document.createElement("div");
      e.className = "hvdot"; e.hidden = true; e.style.background = FV.T.ser(d.stroke);
      return e;
    });
    u.over.append(...dots, box);
    u._hover = { box, dots };
    u.over.addEventListener("mouseenter", () => (this.hoverU = u));
    let down = null;
    u.over.addEventListener("mousedown", (e) => (down = [e.clientX, e.clientY]));
    u.over.addEventListener("mouseup", (e) => {
      if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 4) {
        const r = u.over.getBoundingClientRect();
        if (e.detail < 2) this.before = this.app.tl.t;
        this.app.seek(u.posToVal(e.clientX - r.left, "x"));
      }
      down = null;
    });
    // A double-click zooms out and stays at the time it was before its first click.
    u.over.addEventListener("dblclick", () => { this.closeRange(); this.app.setChartWindow("full"); if (this.before != null) this.app.seek(this.before); });
  }

  // Values under the mouse: uPlot shares the cursor between the charts, so hovering one calls this for
  // each. A dot on every line and a small label by the cursor with the nearest sample's values; the
  // hovered chart's label also has the time. Page elements over the canvas, so exports don't get them.
  hover(u) {
    const sp = u._spec, h = u._hover;
    if (!h) return; // still being built
    const x = u.cursor.left, data = sp.data[0];
    const t = x >= 0 ? u.posToVal(x, "x") : NaN;
    if (!(t >= data[0] && t <= data[data.length - 1])) { h.box.hidden = true; for (const d of h.dots) d.hidden = true; return; }
    let rows = u === this.hoverU ? `<div class="t">${FV.fmtT(t)}</div>` : "";
    sp.series.forEach((d, k) => {
      // The nearest sample this line has (two-rate charts hold gaps where only the other one has data).
      const v = sp.data[k + 1], has = (j) => v[j] != null && Number.isFinite(v[j]);
      let a = FV.idx(data, t), b = a + 1;
      while (a >= 0 && !has(a)) a--;
      while (b < v.length && !has(b)) b++;
      const i = a < 0 ? b : b >= v.length || t - data[a] <= data[b] - t ? a : b, dot = h.dots[k];
      dot.hidden = i < 0 || i >= v.length;
      if (dot.hidden) return;
      const px = u.valToPos(data[i], "x"), py = u.valToPos(v[i], d.scale || "y");
      dot.style.transform = `translate(${px}px, ${py}px)`;
      const n = v[i].toFixed(d.unit === "g" ? 2 : d.unit === "°/s" ? 0 : 1).replace(/^-(?=[0.]+$)/, "").replace("-", "−");
      rows += `<div><i style="background:${FV.T.ser(d.stroke)}"></i>${d.label && sp.series.length > 1 ? `<span>${d.label}</span>` : ""}<b>${n}</b>${d.unit[0] === "°" ? "" : " "}${d.unit}</div>`;
    });
    h.box.innerHTML = rows;
    h.box.hidden = false;
    // Right of the cursor, or left of it near the right edge.
    const w = h.box.offsetWidth, g = 8 * this.s;
    h.box.style.left = (x + g + w > u.over.clientWidth ? Math.max(0, x - g - w) : x + g) + "px";
  }

  // Range stats: min, max and mean of every line over [a, b], in a box by the selection, with a
  // button to zoom the charts to it.
  showRange(u, a, b) {
    this.closeRange(u);
    const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
    let rows = "";
    for (const sp of this.specs) {
      const x = sp.data[0];
      let i0 = 0, i1 = x.length;
      while (i0 < x.length && x[i0] < a) i0++;
      while (i1 > 0 && x[i1 - 1] > b) i1--;
      sp.series.forEach((d, k) => {
        const v = sp.data[k + 1];
        let n = 0, s = 0, lo = Infinity, hi = -Infinity;
        for (let i = i0; i < i1; i++) { const y = v[i]; if (y == null || !Number.isFinite(y)) continue; n++; s += y; if (y < lo) lo = y; if (y > hi) hi = y; }
        if (!n) return;
        const mag = Math.max(Math.abs(lo), Math.abs(hi)), dp = mag >= 100 ? 0 : mag >= 10 ? 1 : 2;
        rows += `<tr><td><i style="background:${FV.T.ser(d.stroke)}"></i>${esc(d.name || sp.title)} <span class="hint">${esc(d.unit || "")}</span></td><td>${lo.toFixed(dp)}</td><td>${hi.toFixed(dp)}</td><td>${(s / n).toFixed(dp)}</td></tr>`;
      });
    }
    const box = document.createElement("div");
    box.id = "rangebox";
    box.innerHTML = `<h4>${FV.fmtT(a)} to ${FV.fmtT(b)} · ${(b - a).toFixed(3)} s<button class="zoom">Zoom to this</button><button class="x" aria-label="Close">&times;</button></h4>
      <table><tr><th></th><th>min</th><th>max</th><th>mean</th></tr>${rows}</table>`;
    this.host.appendChild(box);
    // Where the mouse was let go (just below and right of it), kept inside the stage.
    const st = this.host.getBoundingClientRect(), o = u.over.getBoundingClientRect();
    const [mx, my] = this.lastUp || [o.left + u.select.left + u.select.width, o.top];
    let left = mx - st.left + 12, top = my - st.top + 12;
    if (left + box.offsetWidth > st.width - 6) left = mx - st.left - box.offsetWidth - 12;
    if (top + box.offsetHeight > st.height - 6) top = my - st.top - box.offsetHeight - 12;
    box.style.left = Math.max(6, left) + "px";
    box.style.top = Math.max(6, top) + "px";
    // The same stretch stays highlighted on every chart.
    for (const p of this.plots) {
      if (p === u) continue;
      const x0 = p.valToPos(a, "x"), x1 = p.valToPos(b, "x");
      p.setSelect({ left: x0, width: x1 - x0, top: 0, height: p.over.clientHeight }, false);
    }
    box.querySelector(".zoom").onclick = () => { this.closeRange(); this.app.setChartWindow([a, b]); };
    box.querySelector(".x").onclick = () => this.closeRange();
    this.rangeU = u;
  }
  closeRange(keep) {
    document.getElementById("rangebox")?.remove();
    for (const p of this.plots) if (p !== keep) p.setSelect({ left: 0, width: 0, top: 0, height: 0 }, false);
  }

  // State band behind the data.
  drawBands(u) {
    const F = this.F, ctx = u.ctx, { left, top, width, height } = u.bbox;
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, top, width, height);
    ctx.clip();
    for (const r of F.stateRuns) {
      const c = FV.STATES[r.s]?.color;
      if (!c) continue;
      const x0 = u.valToPos(r.a, "x", true), x1 = u.valToPos(r.b, "x", true);
      if (x1 < left || x0 > left + width) continue;
      ctx.fillStyle = hexA(c, FV.T.band);
      ctx.fillRect(x0, top, x1 - x0, height);
    }
    ctx.restore();
  }

  // Clip lines, event markers, chart title and series key.
  drawOverlay(u, top) {
    const F = this.F, T = FV.T, sp = u._spec, ctx = u.ctx, s = this.s * this.pr, { left, top: y0, width, height } = u.bbox;
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, y0, width, height);
    ctx.clip();
    if (sp.clip) {
      ctx.strokeStyle = "rgba(255,77,94,0.7)";
      ctx.setLineDash([6 * s, 4 * s]);
      ctx.lineWidth = 1 * s;
      for (const v of [sp.clip, -sp.clip]) {
        const y = u.valToPos(v, "y", true);
        ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(left + width, y); ctx.stroke();
      }
    }
    if (sp.zero) {
      const y = u.valToPos(0, sp.dual ? "l" : "y", true);
      ctx.strokeStyle = T.zero;
      ctx.setLineDash([]);
      ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(left + width, y); ctx.stroke();
    }
    // Events.
    const rows = [];
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.font = `600 ${10 * s}px Roboto, 'Segoe UI', system-ui, sans-serif`;
    for (const e of F.events) {
      const st = eventStyle(e);
      if (!st) continue;
      const x = u.valToPos(e.t, "x", true);
      if (x < left - 1 || x > left + width + 1) continue;
      const ec = st.dash ? T.dataEv : T.ser(st.color);
      ctx.strokeStyle = ec;
      ctx.lineWidth = (st.bold ? 1.6 : 1) * s;
      ctx.setLineDash(st.dash ? [4 * s, 3 * s] : []);
      ctx.beginPath(); ctx.moveTo(x, y0); ctx.lineTo(x, y0 + height); ctx.stroke();
      if (top && st.label) {
        const w = ctx.measureText(st.label).width + 8 * s;
        let row = 0;
        while (rows.some((r) => r.row === row && x < r.x1 && x + w > r.x0)) row++;
        if (row > 3) continue;
        rows.push({ row, x0: x, x1: x + w });
        const ly = y0 + 4 * s + row * 14 * s;
        ctx.setLineDash([]);
        ctx.fillStyle = T.labelBg;
        ctx.fillRect(x + 2 * s, ly, w - 2 * s, 12.5 * s);
        ctx.fillStyle = ec;
        ctx.fillText(st.label, x + 5 * s, ly + 10 * s);
      }
    }
    ctx.restore();
    // Title and key above the plot area.
    ctx.save();
    ctx.font = `500 ${12 * s}px Roboto, 'Segoe UI', system-ui, sans-serif`;
    ctx.fillStyle = T.text;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillText(sp.title, left, y0 - 6 * s);
    let kx = left + width;
    ctx.font = `${10 * s}px Roboto, 'Segoe UI', system-ui, sans-serif`;
    for (let i = sp.series.length - 1; i >= 0; i--) {
      const d = sp.series[i];
      if (!d.label) continue;
      const w = ctx.measureText(d.label).width;
      kx -= w;
      ctx.fillStyle = T.keyText;
      ctx.fillText(d.label, kx, y0 - 6 * s);
      kx -= 16 * s;
      ctx.strokeStyle = T.ser(d.stroke);
      ctx.lineWidth = 2 * s;
      ctx.setLineDash(d.dash ? d.dash.map((v) => v * s) : []);
      ctx.beginPath(); ctx.moveTo(kx, y0 - 10 * s); ctx.lineTo(kx + 12 * s, y0 - 10 * s); ctx.stroke();
      kx -= 12 * s;
    }
    ctx.restore();
  }

  // ------------------------------------------------------------ x window
  range(t) {
    const F = this.F, w = this.win;
    if (w === "full") return [F.tMin, F.tMax];
    if (Array.isArray(w)) return w;
    return [t - w * 0.7, t + w * 0.3];
  }

  applyWindow(t, force) {
    const [a, b] = this.range(t);
    if (!force && this._a === a && this._b === b) return;
    this._a = a; this._b = b;
    if (this.outBtn) this.outBtn.hidden = this.win === "full";
    for (const u of this.plots) u.setScale("x", { min: a, max: b });
  }

  destroy() {
    this.outBtn?.remove(); this.outBtn = null;
    document.getElementById("rangebox")?.remove();
    for (const u of this.plots) { u.destroy(); u._el.remove(); }
    this.plots = [];
  }
};

function joinXY(xa, ya, xb, yb, xbFrom) {
  // Union of two time bases; each series is null where it has no sample.
  const x = [], a = [], b = [];
  let i = 0, j = 0;
  while (j < xb.length && xb[j] < xbFrom) j++;
  while (i < xa.length || j < xb.length) {
    const ta = i < xa.length ? xa[i] : Infinity, tb = j < xb.length ? xb[j] : Infinity;
    if (ta === tb) { x.push(ta); a.push(ya[i++]); b.push(yb[j++]); }
    else if (ta < tb) { x.push(ta); a.push(ya[i++]); b.push(null); }
    else { x.push(tb); a.push(null); b.push(yb[j++]); }
  }
  return { x, a, b };
}

function hexA(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
FV.hexA = hexA;

// Event marker styles: flight-logic decisions solid, data-derived ones dashed.
function eventStyle(e) {
  if (e.source === "flight logic") {
    if (e.event === "pad_ready" || e.event === "nose-over") return null;
    if (e.event.startsWith("pyro")) {
      return { color: "#ff4d5e", bold: true, label: "pyro" };
    }
    const c = { launch: "#ff8a3d", burnout: "#4ea1ff", apogee: "#3ccf91", staging: "#e8c14a", drogue: "#ff5a6a", main: "#ffb347", landed: "#b38cff", safe: "#ff4d5e" }[e.event] || "#ccc";
    return { color: c, label: e.event };
  }
  return { color: "rgba(225,225,225,0.4)", dash: true };
}
FV.eventStyle = eventStyle;
