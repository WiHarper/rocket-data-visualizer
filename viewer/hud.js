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
    const V = FV.L.view;
    const font = (w, px, mono) => `${w} ${px}px ${mono ? "'Geist Mono', ui-monospace, 'Cascadia Mono', monospace" : "Roboto, 'Segoe UI', system-ui, sans-serif"}`;

    // Header.
    c.fillStyle = "#212529";
    c.fillRect(0, 0, FV.L.W, FV.L.head);
    c.fillStyle = "#424246";
    c.fillRect(0, FV.L.head - 1, FV.L.W, 1);
    c.textBaseline = "alphabetic";
    c.fillStyle = "#f2f2f2";
    c.font = font(600, 19, true);
    c.letterSpacing = "-0.04em";
    c.fillText(F.title, 16, 31);
    c.letterSpacing = "0px";
    c.textAlign = "right";
    c.fillStyle = "#f2f2f2";
    c.font = font(600, 26, true);
    c.fillText(FV.fmtT(r.t), FV.L.W - 16, 30);
    const sp = app.tl.cur;
    c.font = font(600, 11);
    c.fillStyle = sp < 0.99 ? "#ffcf5c" : "#9a9a9a";
    if ((app.playing || app.exporting) && Math.abs(sp - 1) > 0.01) c.fillText(`${sp < 1 ? "slow motion " + sp.toFixed(2) : sp.toFixed(sp < 10 ? 1 : 0)}×`, FV.L.W - 16, 43);
    c.textAlign = "left";

    if (app.scene.mode === "wide" && app.scene.k > 1.5) {
      c.textAlign = "right";
      c.font = font(600, 11);
      c.shadowColor = "rgba(0,0,0,0.7)"; c.shadowBlur = 4;
      c.fillStyle = "#f2f2f2";
      c.fillText(`rocket drawn ${Math.round(app.scene.k)}× size`, V.x + V.w - 12, V.y + 22);
      c.shadowBlur = 0;
    }
    c.textAlign = "left";

    // Bottom panel: readouts and dials.
    const P = { x: V.x, y: V.y + V.h - 164, w: V.w, h: 164 };
    const grd = c.createLinearGradient(0, P.y - 30, 0, P.y + P.h);
    grd.addColorStop(0, "rgba(24,25,27,0)");
    grd.addColorStop(0.25, "rgba(24,25,27,0.78)");
    grd.addColorStop(1, "rgba(24,25,27,0.92)");
    c.fillStyle = grd;
    c.fillRect(P.x, P.y - 30, P.w, P.h + 30);

    const col = (label, value, sub, x, yy, color) => {
      c.font = font(700, 10);
      c.fillStyle = "#9a9a9a";
      c.fillText(label, x, yy);
      c.font = font(700, 25, true);
      c.fillStyle = color || "#f2f2f2";
      c.fillText(value, x, yy + 26);
      if (sub) { c.font = font(400, 10.5); c.fillStyle = "#9a9a9a"; c.fillText(sub, x, yy + 41); }
    };
    col("ALTITUDE AGL", r.agl.toFixed(1) + " m", "max " + r.maxAgl.toFixed(1) + " m", P.x + 16, P.y + 26);
    const arrow = r.vz > 0.5 ? "▲" : r.vz < -0.5 ? "▼" : " ";
    col("VERTICAL SPEED", (r.vz >= 0 ? "+" : "") + r.vz.toFixed(1) + " m/s " + arrow, "max " + F.stats.max_vz_mps.toFixed(1) + " m/s", P.x + 16, P.y + 86);
    if (F.has_gyro) {
      col("TILT", r.tilt.toFixed(1) + "°", null, P.x + 182, P.y + 86);
    }

    // g-meter.
    const gMax = F.clip_mps2 ? Math.ceil(F.clip_mps2 / FV.G + 1) : Math.max(5, Math.ceil((F.stats.max_axial_mps2 / FV.G) / 5) * 5);
    dial(c, P.x + 330, P.y + 62, 52, {
      min: -2, max: gMax, value: r.axialG, peak: r.maxAxialG, label: "AXIAL g",
      text: (r.axialG >= 0 ? "+" : "") + r.axialG.toFixed(1), sub: "max " + r.maxAxialG.toFixed(1) + " g",
      red: F.clip_mps2 ? F.clip_mps2 / FV.G : null, font,
    });
    if (F.has_gyro) {
      spinDial(c, P.x + 470, P.y + 62, 52, r, font);
    } else {
      c.font = font(600, 11);
      c.fillStyle = "#8f8f8f";
      c.textAlign = "center";
      c.fillText("no gyro", P.x + 470, P.y + 64);
      c.textAlign = "left";
    }

    // Playheads across the charts.
    const stage = this.canvas.getBoundingClientRect();
    for (const u of app.charts.plots) {
      const o = u.over.getBoundingClientRect();
      const x = (o.left - stage.left + u.valToPos(r.t, "x")) / s;
      if (x < (o.left - stage.left) / s - 1 || x > (o.right - stage.left) / s + 1) continue;
      c.strokeStyle = "rgba(255,255,255,0.85)";
      c.lineWidth = 1.2;
      c.beginPath();
      c.moveTo(x, (o.top - stage.top) / s);
      c.lineTo(x, (o.bottom - stage.top) / s);
      c.stroke();
    }
  }
};

function roundRect(c, x, y, w, h, r) {
  c.beginPath();
  c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath();
}

function dial(c, cx, cy, R, o) {
  const a0 = Math.PI * 0.75, a1 = Math.PI * 2.25;
  const ang = (v) => a0 + ((Math.max(o.min, Math.min(o.max, v)) - o.min) / (o.max - o.min)) * (a1 - a0);
  c.lineCap = "round";
  c.lineWidth = 7;
  c.strokeStyle = "#2c3237";
  c.beginPath(); c.arc(cx, cy, R, a0, a1); c.stroke();
  if (o.red != null) {
    c.strokeStyle = "rgba(255,77,94,0.65)";
    c.beginPath(); c.arc(cx, cy, R, ang(o.red), a1); c.stroke();
  }
  c.strokeStyle = "#ff9f5a";
  c.beginPath(); c.arc(cx, cy, R, ang(0), ang(o.value), o.value < 0); c.stroke();
  c.lineCap = "butt";
  // Ticks.
  c.lineWidth = 1;
  c.strokeStyle = "#606368";
  c.fillStyle = "#8f8f8f";
  c.font = o.font(400, 8.5);
  c.textAlign = "center";
  const step = o.max - o.min > 12 ? 5 : 1;
  for (let v = Math.ceil(o.min / step) * step; v <= o.max; v += step) {
    const a = ang(v);
    c.beginPath(); c.moveTo(cx + Math.cos(a) * (R - 8), cy + Math.sin(a) * (R - 8)); c.lineTo(cx + Math.cos(a) * (R - 13), cy + Math.sin(a) * (R - 13)); c.stroke();
    if (Math.sin(a) < 0.45) c.fillText(String(v), cx + Math.cos(a) * (R - 21), cy + Math.sin(a) * (R - 21) + 3);
  }
  // Peak marker.
  if (o.peak > 0) {
    const a = ang(o.peak);
    c.fillStyle = "#ffcf5c";
    c.beginPath();
    c.moveTo(cx + Math.cos(a) * (R + 6), cy + Math.sin(a) * (R + 6));
    c.lineTo(cx + Math.cos(a + 0.07) * (R + 13), cy + Math.sin(a + 0.07) * (R + 13));
    c.lineTo(cx + Math.cos(a - 0.07) * (R + 13), cy + Math.sin(a - 0.07) * (R + 13));
    c.fill();
  }
  // Needle.
  const a = ang(o.value);
  c.strokeStyle = "#f2f2f2";
  c.lineWidth = 2;
  c.beginPath(); c.moveTo(cx, cy); c.lineTo(cx + Math.cos(a) * (R - 6), cy + Math.sin(a) * (R - 6)); c.stroke();
  c.fillStyle = "#f2f2f2";
  c.beginPath(); c.arc(cx, cy, 3, 0, 7); c.fill();
  c.font = o.font(700, 15, true);
  c.fillText(o.text, cx, cy + 30);
  c.font = o.font(700, 9.5);
  c.fillStyle = "#9a9a9a";
  c.fillText(o.label, cx, cy + R + 14);
  c.font = o.font(400, 9.5);
  c.fillText(o.sub, cx, cy + R + 26);
  c.textAlign = "left";
}

function spinDial(c, cx, cy, R, r, font) {
  // A disc that turns with the integrated roll angle (relative), and the spin rate.
  c.lineWidth = 2;
  c.strokeStyle = "#3a3d42";
  c.beginPath(); c.arc(cx, cy, R, 0, 7); c.stroke();
  const a = (-r.roll * Math.PI) / 180 - Math.PI / 2;
  for (let k = 0; k < 3; k++) {
    const b = a + (k * 2 * Math.PI) / 3;
    c.strokeStyle = k === 0 ? "#ff6fae" : "#4a4d52";
    c.lineWidth = k === 0 ? 4 : 2;
    c.beginPath(); c.moveTo(cx + Math.cos(b) * (R * 0.45), cy + Math.sin(b) * (R * 0.45));
    c.lineTo(cx + Math.cos(b) * (R - 3), cy + Math.sin(b) * (R - 3)); c.stroke();
  }
  const rps = r.spinDps / 360;
  c.textAlign = "center";
  c.font = font(700, 15, true);
  c.fillStyle = "#f2f2f2";
  c.fillText((rps >= 0 ? "+" : "") + rps.toFixed(2), cx, cy + 5);
  c.font = font(700, 9.5);
  c.fillStyle = "#9a9a9a";
  c.fillText("SPIN rev/s", cx, cy + R + 14);
  c.font = font(400, 9.5);
  c.fillText(Math.abs(r.spinDps).toFixed(0) + " °/s", cx, cy + R + 26);
  c.textAlign = "left";
}
