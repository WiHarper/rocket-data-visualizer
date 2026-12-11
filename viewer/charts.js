// Linked uPlot charts: altitude, vertical speed, acceleration and (with a gyro) attitude.
// Shared x scale (T+ s), flight-logic state band, event markers, drag to zoom, click to seek.
"use strict";

FV.Charts = class {
  constructor(host, app) {
    this.host = host;
    this.app = app;
    this.plots = [];
    this.win = "full"; // "full" | number (follow window, s) | [a, b]
  }

  setFlight(F) { this.F = F; this.specs = this.makeSpecs(F); }

  makeSpecs(F) {
    const G = FV.G, imu = F.imu, baro = F.baro;
    const hz = (v) => (v >= 100 ? Math.round(v / 10) * 10 : Math.round(v)) + " Hz";
    const alt = { title: "Altitude AGL (m)", key: "alt" };
    if (F.status) {
      const j = joinXY(baro.t, baro.agl, F.status.t, F.status.agl, -2);
      alt.data = [j.x, j.a, j.b];
      alt.series = [
        { label: "baro", stroke: "#7cc4ff", width: 1.5 },
        { label: "flight logic", stroke: "#ffcf5c", width: 1.2, dash: [5, 4], spanGaps: true, pts: false },
      ];
    } else {
      alt.data = [baro.t, baro.agl];
      alt.series = [{ label: "baro", stroke: "#7cc4ff", width: 1.5 }];
    }
    const vz = {
      title: "Vertical speed (m/s)", key: "vz",
      data: [baro.t, baro.vz], series: [{ label: "", stroke: "#9fe6a0", width: 1.5 }], zero: true,
    };
    const acc = {
      title: "Acceleration (g)" + (F.clip_mps2 ? ", clips at ±" + (F.clip_mps2 / G).toFixed(1) + " g" : ""),
      key: "acc", data: [imu.t, imu.axialG, imu.magG], zero: true,
      series: [
        { label: "axial", stroke: "#ff9f5a", width: 1.2 },
        { label: "total", stroke: "#c8a2ff", width: 1, alpha: 0.75 },
      ],
      clip: F.clip_mps2 ? F.clip_mps2 / G : null,
    };
    const specs = [alt, vz, acc];
    if (F.has_gyro) {
      specs.push({
        title: "Tilt (°) and spin (rev/s)",
        key: "att", data: [imu.t, imu.tilt, imu.spin.map((v) => v / 360)],
        series: [
          { label: "tilt", stroke: "#5ce1e6", width: 1.3, scale: "deg" },
          { label: "spin", stroke: "#ff6fae", width: 1, scale: "rps" },
        ],
        dual: true,
      });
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
    this.applyWindow(this.app.tl.t, true);
  }

  opts(sp, w, h, font, top) {
    const s = this.s, self = this, T = FV.T, pr = this.pr;
    const axisBase = { stroke: T.axis, font, size: 44 * s, gap: 3 * s, ticks: { stroke: T.tick, width: 1, size: 4 * s }, grid: { stroke: T.grid, width: 1 } };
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
      Object.assign({}, axisBase, { size: 22 * s, values: (u, v) => v.map((x) => (x === 0 ? "T0" : (x > 0 ? "+" : "") + +x.toFixed(3))) }),
    ];
    const scales = { x: { time: false, auto: false } };
    if (sp.dual) {
      axes.push(Object.assign({}, axisBase, { scale: "deg", stroke: T.ser("#5ce1e6") }));
      axes.push(Object.assign({}, axisBase, { scale: "rps", side: 1, stroke: T.ser("#ff6fae"), grid: { show: false } }));
      scales.deg = { auto: true };
      scales.rps = { auto: true, range: (u, a, b) => { const m = Math.max(Math.abs(a), Math.abs(b), 0.5) * 1.1; return [-m, m]; } };
    } else {
      axes.push(Object.assign({}, axisBase, { scale: "y" }));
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
        drawClear: [(u) => self.drawBands(u)],
        draw: [(u) => self.drawOverlay(u, top)],
        setSelect: [(u) => {
          if (u.select.width > 4) {
            const a = u.posToVal(u.select.left, "x"), b = u.posToVal(u.select.left + u.select.width, "x");
            self.app.setChartWindow([a, b]);
          }
          u.setSelect({ left: 0, width: 0, top: 0, height: 0 }, false);
        }],
      },
    };
  }

  wire(u) {
    let down = null;
    u.over.addEventListener("mousedown", (e) => (down = [e.clientX, e.clientY]));
    u.over.addEventListener("mouseup", (e) => {
      if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 4) {
        const r = u.over.getBoundingClientRect();
        this.app.seek(u.posToVal(e.clientX - r.left, "x"));
      }
      down = null;
    });
    u.over.addEventListener("dblclick", () => this.app.setChartWindow("full"));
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
      const y = u.valToPos(0, sp.dual ? "deg" : "y", true);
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
    ctx.font = `600 ${11 * s}px 'Geist Mono', ui-monospace, 'Cascadia Mono', monospace`;
    ctx.letterSpacing = "-0.03em";
    ctx.fillStyle = T.text;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillText(sp.title, left, y0 - 6 * s);
    ctx.letterSpacing = "0px";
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
    for (const u of this.plots) u.setScale("x", { min: a, max: b });
  }

  destroy() {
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
    if (e.event === "pad_ready") return null;
    if (e.event.startsWith("pyro")) {
      return { color: "#ff4d5e", bold: true, label: "pyro" };
    }
    const c = { launch: "#ff8a3d", burnout: "#4ea1ff", apogee: "#3ccf91", landed: "#b38cff", safe: "#ff4d5e" }[e.event] || "#ccc";
    return { color: c, label: e.event };
  }
  return { color: "rgba(225,225,225,0.4)", dash: true };
}
FV.eventStyle = eventStyle;
