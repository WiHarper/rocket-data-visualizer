// HUD: header, clock, state, readouts, dials and the chart playheads, drawn on one 2D canvas
// over the whole stage (so a frame export is just the canvases composited).
"use strict";

FV.Hud = class {
  constructor(canvas) { this.canvas = canvas; this.ctx = canvas.getContext("2d"); }

  resize(wCss, hCss, dpr, s) {
    this.canvas.width = Math.round(wCss * dpr);
    this.canvas.height = Math.round(hCss * dpr);
    this.canvas.style.width = wCss + "px";
    this.canvas.style.height = hCss + "px";
    this.s = s; this.dpr = dpr;
  }

  draw(F, r, app) {
    const c = this.ctx, s = this.s, dpr = this.dpr;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.canvas.width, this.canvas.height);
    c.setTransform(s * dpr, 0, 0, s * dpr, 0, 0);
    const V = FV.L.view, T = FV.T;
    const font = (w, px, mono) => `${w} ${px}px ${mono ? "'Geist Mono', ui-monospace, 'Cascadia Mono', monospace" : "Roboto, 'Segoe UI', system-ui, sans-serif"}`;

    // Top of the 3D view: the page title or the loaded log's name (live, the HTML header sits here instead), the clock,
    // and the running maxima. Dark palette in both themes, like the readout strip: it's on the photo.
    const D = FV.THEMES.dark, G = FV.G;
    c.textBaseline = "alphabetic";
    const top = c.createLinearGradient(0, V.y, 0, V.y + 120);
    top.addColorStop(0, `rgba(${D.panel},0.78)`);
    top.addColorStop(0.6, `rgba(${D.panel},0.35)`);
    top.addColorStop(1, `rgba(${D.panel},0)`);
    c.fillStyle = top;
    c.fillRect(V.x, V.y, V.w, 120);
    if (app.exporting) { c.fillStyle = D.text; c.font = font(500, 16); c.fillText(app.flightName, V.x + 16, V.y + 30); }
    c.textAlign = "right";
    c.fillStyle = D.text;
    c.font = font(600, 24, true);
    c.fillText(FV.fmtT(r.t), V.x + V.w - 16, V.y + 31);
    const sp = app.tl.cur;
    c.font = font(500, 11);
    c.fillStyle = sp < 0.99 ? D.peak : D.muted;
    if ((app.playing || app.exporting) && Math.abs(sp - 1) > 0.01) c.fillText(`${sp < 1 ? "slow motion " + sp.toFixed(2) : sp.toFixed(sp < 10 ? 1 : 0)}x`, V.x + V.w - 16, V.y + 48);
    c.textAlign = "left";
    [["Max altitude", r.maxAgl.toFixed(1) + " m"], ["Max speed", r.maxVz.toFixed(1) + " m/s"], ["Max accel", r.maxAxialG.toFixed(1) + " g"]].forEach(([k, v], i) => {
      const y = V.y + 60 + i * 17;
      c.font = font(400, 11.5); c.fillStyle = D.text; c.fillText(k, V.x + 16, y);
      c.font = font(600, 12.5, true); c.fillStyle = D.text; c.fillText(v, V.x + 96, y);
    });

    // Readout strip over the bottom of the 3D view: one cell per quantity, each with a label, the
    // value and unit, and a bar in the quantity's chart colour. Always the dark
    // palette: it sits on the photo, where a light panel looks washed out.
    const P = { x: V.x, y: V.y + V.h - 92, w: V.w, h: 92 };
    const grd = c.createLinearGradient(0, P.y - 40, 0, P.y + P.h);
    grd.addColorStop(0, `rgba(${D.panel},0)`);
    grd.addColorStop(0.35, `rgba(${D.panel},0.8)`);
    grd.addColorStop(1, `rgba(${D.panel},0.92)`);
    c.fillStyle = grd;
    c.fillRect(P.x, P.y - 40, P.w, P.h + 40);

    const dp = (v) => (Math.abs(v) >= 1000 ? 0 : 1); // no decimals on big numbers (signed ones from 100), to fit the cell
    const sgn = (v, d) => (v >= 0 ? "+" : "-") + Math.abs(v).toFixed(Math.abs(v) >= 100 ? 0 : d);
    const gMax = F.clip_mps2 ? Math.ceil(F.clip_mps2 / G + 1) : Math.max(5, Math.ceil(F.stats.max_axial_mps2 / G / 5) * 5);
    const vzMax = Math.max(5, F.stats.max_vz_mps), spinMax = Math.max(90, F.stats.max_spin_dps || 0);
    const cells = [
      { label: "Altitude AGL", value: r.agl.toFixed(dp(r.agl)), unit: "m",
        color: "#7cc4ff", lo: 0, hi: Math.max(1, F.stats.apogee_agl_m), v: r.agl, peak: r.maxAgl },
      { label: "Vertical speed", value: sgn(r.vz, 1), unit: "m/s",
        color: "#9fe6a0", lo: -vzMax, hi: vzMax, v: r.vz },
    ];
    if (F.has_gyro) cells.push({ label: "Tilt", value: r.tilt.toFixed(1), unit: "°", color: "#5ce1e6", lo: 0, hi: 90, v: r.tilt });
    cells.push({ label: "Axial accel", value: sgn(r.axialG, 1), unit: "g",
      color: "#ff9f5a", lo: -2, hi: gMax, v: r.axialG, peak: r.maxAxialG, red: F.clip_mps2 ? F.clip_mps2 / G : null });
    if (F.has_gyro) cells.push({ label: "Spin", value: sgn(r.spinDps / 360, 2), unit: "rev/s",
      color: "#ff6fae", lo: -spinMax, hi: spinMax, v: r.spinDps });

    const pad = 18, cw = Math.min(150, (P.w - 2 * pad) / cells.length), y0 = P.y + 26;
    cells.forEach((k, i) => {
      const x = P.x + pad + i * cw, bw = cw - 16;
      if (i) { c.fillStyle = "rgba(255,255,255,0.08)"; c.fillRect(x - 9, y0 - 12, 1, 62); }
      c.font = font(500, 11);
      c.fillStyle = D.muted;
      c.fillText(k.label, x, y0);
      c.font = font(600, 22, true);
      c.fillStyle = D.text;
      c.fillText(k.value, x, y0 + 28);
      const vw = c.measureText(k.value).width;
      c.font = font(400, 12);
      c.fillStyle = D.muted;
      c.fillText(k.unit, x + vw + (k.unit === "°" ? 1 : 4), y0 + 28);
      // Bar: from zero (or the bottom of the range) to the value; a tick at the peak; red past a clip.
      const by = y0 + 42, f = (v) => x + (bw * (Math.max(k.lo, Math.min(k.hi, v)) - k.lo)) / (k.hi - k.lo);
      c.fillStyle = D.raised;
      c.fillRect(x, by, bw, 3);
      if (k.red != null) { c.fillStyle = "rgba(255,77,94,0.55)"; c.fillRect(f(k.red), by, x + bw - f(k.red), 3); }
      const z = f(Math.max(k.lo, 0)), e = f(k.v);
      c.fillStyle = k.color;
      c.fillRect(Math.min(z, e), by, Math.max(1.5, Math.abs(e - z)), 3);
      if (k.lo < 0) { c.fillStyle = D.muted; c.fillRect(z - 0.5, by - 2, 1, 7); }
      if (k.peak > 0) { c.fillStyle = D.peak; c.fillRect(f(k.peak) - 1, by - 3, 2, 9); }
    });

    // Playheads across the charts.
    const stage = this.canvas.getBoundingClientRect();
    for (const u of app.charts.plots) {
      const o = u.over.getBoundingClientRect();
      const x = (o.left - stage.left + u.valToPos(r.t, "x")) / s;
      if (x < (o.left - stage.left) / s - 1 || x > (o.right - stage.left) / s + 1) continue;
      c.strokeStyle = T.playhead;
      c.lineWidth = 1.2;
      c.beginPath();
      c.moveTo(x, (o.top - stage.top) / s);
      c.lineTo(x, (o.bottom - stage.top) / s);
      c.stroke();
    }
  }
};

