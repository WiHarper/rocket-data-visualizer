// The Load data dialog: pick or drop files, check the guessed columns and units, build the flight.
"use strict";

FV.LoadUI = class {
  constructor(app) {
    const $ = (id) => document.getElementById(id);
    this.app = app;
    this.dlg = $("dload");
    this.map = $("map");
    this.found = $("found");
    this.orkbox = $("orkbox");
    this.ork = null;
    this.adjust = $("adjust");
    this.err = $("lerr");
    this.btn = $("lbuild");
    $("bload").onclick = () => this.open();
    $("pickf").onclick = () => $("ffile").click();
    $("pickd").onclick = () => $("fdir").click();
    $("ffile").onchange = (e) => this.take([...e.target.files]);
    $("fdir").onchange = (e) => this.take([...e.target.files]);
    this.btn.onclick = () => this.build();
    // Drop anywhere on the page.
    let depth = 0;
    window.addEventListener("dragenter", (e) => { if (hasFiles(e)) { e.preventDefault(); depth++; document.body.classList.add("dragging"); if (!this.dlg.open) this.open(); } });
    window.addEventListener("dragleave", () => { if (--depth <= 0) { depth = 0; document.body.classList.remove("dragging"); } });
    window.addEventListener("dragover", (e) => { if (hasFiles(e)) e.preventDefault(); });
    window.addEventListener("drop", async (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      document.body.classList.remove("dragging");
      if (!this.dlg.open) this.open();
      this.take(await droppedFiles(e.dataTransfer));
    });
    function hasFiles(e) { return [...(e.dataTransfer?.types || [])].includes("Files"); }
  }

  open() {
    if (this.app.exporting) return;
    this.app.pause();
    if (!this.dlg.open) this.dlg.showModal();
  }

  async take(files) {
    this.err.textContent = "";
    if (!files.length) return;
    // A launch video: on its own it goes on the flight on screen, with a log it waits for Show flight.
    const vids = files.filter((f) => FV.VIDEO_EXT.test(f.name));
    let verr = "";
    if (vids.length) {
      files = files.filter((f) => !vids.includes(f));
      this.err.textContent = "Opening the video";
      try { this.vid = await FV.LaunchVideo.open(vids[0]); } catch (e) { this.vid = null; verr = e.message; }
      this.err.textContent = verr;
      const box = document.getElementById("vidbox");
      box.hidden = !this.vid;
      box.textContent = `Launch video: ${vids[0].name}`;
      if (!files.length) { if (this.vid && !this.pending) this.startVideo(); return; }
    }
    this.pending = false;
    const orks = files.filter((f) => /\.ork$/i.test(f.name)), logs = files.filter((f) => !/\.ork$/i.test(f.name));
    if (orks.length) {
      try { await this.takeOrk(orks[0]); } catch (e) { this.err.textContent = e.message; this.ork = null; this.orkbox.hidden = true; this.btn.disabled = true; return; }
      if (!logs.some((f) => FV.Import.LOG_EXT.test(f.name))) { this.cfg = null; this.found.hidden = this.adjust.hidden = true; this.pending = true; if (verr) this.err.textContent = verr; return; }
      files = logs;
    }
    try {
      this.err.textContent = "Reading";
      const big = files.reduce((s, f) => s + f.size, 0) > 20e6;
      const { tables, meta } = await FV.Import.readFiles(files, big ? (p) => (this.err.textContent = `Reading ${Math.round(p * 100)}%`) : null);
      this.cfg = FV.Import.guess(tables, meta);
      // A design dropped along with a log is the rocket for that log.
      if (orks.length) document.getElementById("orkfly")?.closest("tr").remove(); else { this.ork = null; this.orkbox.hidden = true; }
      this.err.textContent = verr;
      this.render();
      this.pending = !this.btn.disabled;
    } catch (e) {
      this.err.textContent = e.message;
      this.found.hidden = this.adjust.hidden = true;
      this.btn.disabled = true;
    }
  }

  // An OpenRocket design: its shape for the 3D rocket, and a choice of what to fly it on.
  async takeOrk(file) {
    const doc = await FV.Ork.read(file), spec = FV.Ork.design(doc), sims = FV.Ork.sims(doc), box = this.orkbox;
    spec.file = file.name.replace(/\.ork$/i, "");
    this.ork = { spec, sims };
    const len = spec.stages.reduce((s, st) => s + FV.stageLen(st), 0), esc = (x) => String(x).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]), ok = sims.filter((s) => s.branch);
    const opts = ok.map((s, i) => `<option value="${sims.indexOf(s)}"${i ? "" : " selected"}>${esc(s.name)}${s.apogee ? ` (${Math.round(s.apogee).toLocaleString("en-US")} m)` : ""}</option>`).join("");
    box.innerHTML = `<table><tr><td>Rocket</td><td>${esc(spec.name)}, ${len.toFixed(2)} m, ${spec.stages.length === 1 ? "one stage" : spec.stages.length + " stages"}</td></tr>
      <tr><td>Fly it on</td><td><select id="orkfly">${opts}<option value="now">The flight on screen now</option></select></td></tr></table>
      ${this.orkMissing(sims, esc)}${spec.notes.map((n) => `<p class="hint">${esc(n)}</p>`).join("")}`;
    box.hidden = false;
    this.btn.disabled = false;
  }

  // Simulations the file only has summary figures for (OpenRocket's default when saving), and how to
  // get the rest.
  orkMissing(sims, esc) {
    const none = sims.filter((s) => !s.branch);
    if (!sims.length) return `<p class="hint">The file has no simulations, only the rocket.</p>`;
    if (!none.length) return "";
    const names = none.slice(0, 3).map((s) => esc(s.name)).join(", ") + (none.length > 3 ? ` and ${none.length - 3} more` : "");
    return `<div class="orkmiss"><b>${none.length === sims.length ? "This file has the rocket, but not its simulated flights" : "Some simulated flights aren't in this file"}</b>
      <p>OpenRocket saved only summary figures (${names}), which isn't enough to replay a flight. To include all of it, in OpenRocket:</p>
      <ol><li>Open <b>Flight simulations</b> and click <b>Run simulations</b>.</li><li>Choose <b>File &gt; Save as</b>.</li><li>Under <b>Save options</b>, pick <b>All simulated data</b>, and save.</li><li>Open the saved file here.</li></ol></div>`;
  }

  // The mapping form, filled with the guesses.
  render() {
    const c = this.cfg, I = FV.Import, tables = c.tables;
    const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]);
    const colOpts = (sel, f0) => {
      let h = `<option value="">none</option>`;
      tables.forEach((T, f) => {
        if (f0 != null && f !== f0) return;
        T.head.forEach((name, j) => {
          const v = f + ":" + j;
          h += `<option value="${v}"${sel === v ? " selected" : ""}>${tables.length > 1 && f0 == null ? esc(T.label || T.name) + " › " : ""}${esc(name)}</option>`;
        });
      });
      return h;
    };
    const opts = (obj, sel) => Object.keys(obj).map((k) => `<option${k === sel ? " selected" : ""}>${esc(k)}</option>`).join("");
    const fc = (o, j) => (o && o.cols ? (o.cols[j] == null ? "" : o.file + ":" + o.cols[j]) : "");
    let h = `<p class="files">${tables.map((T) => `${esc(T.label || T.name)}: ${T.n.toLocaleString()} rows`).join(" · ")}</p><table>`;
    h += `<tr><td>Title</td><td><input type="text" id="m_title" value="${esc(c.title)}"></td></tr>`;
    tables.forEach((T, f) => {
      h += `<tr><td>Time${tables.length > 1 ? " (" + esc(T.label || T.name) + ")" : ""}</td><td><select id="m_t${f}">${colOpts(f + ":" + c.time[f].col, f).replace('<option value="">none</option>', "")}</select>
        <select id="m_tu${f}">${opts(I.TIME_UNITS, c.time[f].unit)}</select></td></tr>`;
    });
    h += `<tr><td>Altitude or pressure</td><td><select id="m_alt">${colOpts(c.alt ? c.alt.file + ":" + c.alt.col : "")}</select>
      <select id="m_altk"><option value="alt"${c.alt?.kind !== "pressure" ? " selected" : ""}>altitude</option><option value="pressure"${c.alt?.kind === "pressure" ? " selected" : ""}>pressure</option></select>
      <select id="m_altu"></select></td></tr>`;
    h += `<tr><td>Accelerometer</td><td>x <select id="m_a0">${colOpts(fc(c.acc, 0))}</select> y <select id="m_a1">${colOpts(fc(c.acc, 1))}</select> z <select id="m_a2">${colOpts(fc(c.acc, 2))}</select>
      <select id="m_au">${opts(I.ACC_UNITS, c.acc?.unit || "m/s²")}</select></td></tr>`;
    h += `<tr><td>Rocket axis</td><td><select id="m_axis">${["auto", "+x", "-x", "+y", "-y", "+z", "-z"].map((v) => `<option value="${v}">${v === "auto" ? "Auto" : v}</option>`).join("")}</select>
      <span class="hint">Auto picks the axis that carried the boost. With one accelerometer column, put it under z.</span></td></tr>`;
    h += `<tr><td>Gyro</td><td>x <select id="m_g0">${colOpts(fc(c.gyro, 0))}</select> y <select id="m_g1">${colOpts(fc(c.gyro, 1))}</select> z <select id="m_g2">${colOpts(fc(c.gyro, 2))}</select>
      <select id="m_gu">${opts(I.GYRO_UNITS, c.gyro?.unit || "deg/s")}</select></td></tr>`;
    h += `<tr><td>Fin tab angle</td><td><select id="m_tab">${colOpts(c.tab ? c.tab.file + ":" + c.tab.col : "")}</select> <select id="m_tabu"><option value="deg"${c.tab?.unit !== "rad" ? " selected" : ""}>degrees</option><option value="rad"${c.tab?.unit === "rad" ? " selected" : ""}>radians</option></select> <span class="hint">optional: commanded roll-control angle</span></td></tr>`;
    h += `<tr><td>Flight state</td><td><select id="m_state">${colOpts(c.state ? c.state.file + ":" + c.state.col : "")}</select> <span class="hint">optional</span></td></tr>`;
    h += `<tr><td>Events</td><td><select id="m_ev">${colOpts(c.events ? c.events.file + ":" + c.events.col : "")}</select> <span class="hint">optional, a column of names</span></td></tr>`;
    h += `</table>`;
    this.map.innerHTML = h;
    this.adjust.hidden = false;
    this.adjust.open = false;
    this.summary();
    const $ = (id) => document.getElementById(id);
    const altUnits = () => {
      const p = $("m_altk").value === "pressure", cur = c.alt?.unit;
      $("m_altu").innerHTML = opts(p ? I.P_UNITS : I.ALT_UNITS, cur in (p ? I.P_UNITS : I.ALT_UNITS) ? cur : p ? "Pa" : "m");
    };
    $("m_altk").onchange = altUnits;
    altUnits();
    this.btn.disabled = false;
  }

  // What was found, in one short table, so most people can just press Show flight.
  summary() {
    const c = this.cfg, T = c.tables, esc = (x) => String(x).replace(/[&<>]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[ch]);
    const col = (f, j) => esc(T[f].head[j]);
    const rows = [["Time", [...new Set(T.map((_, f) => `${col(f, c.time[f].col)} (${c.time[f].unit})`))].join(", ")]];
    rows.push(["Altitude", c.alt ? `${col(c.alt.file, c.alt.col)} (${c.alt.kind === "pressure" ? "pressure, " : ""}${c.alt.unit}${c.alt.unitSaid === false ? ", guessed from the climb" : ""})` : "<b>not found</b>, pick it under Adjust columns"]);
    rows.push(["Acceleration", c.acc ? `${c.acc.cols.filter((j) => j != null).map((j) => col(c.acc.file, j)).join(", ")} (${c.acc.unit})` : "none, worked out from altitude"]);
    rows.push(["Gyro", c.gyro ? `${c.gyro.cols.map((j) => col(c.gyro.file, j)).join(", ")} (${c.gyro.unit})` : "none"]);
    if (c.tab) rows.push(["Fin tab angle", `${col(c.tab.file, c.tab.col)} (${c.tab.unit === "rad" ? "radians" : "degrees"})`]);
    if (c.flags?.length) rows.push(["Events", c.flags.map((f) => col(f.file, f.col)).join(", ")]);
    if (c.state || c.events) rows.push(["Flight log", [c.state && "states", c.events && "events"].filter(Boolean).join(" and ")]);
    this.found.innerHTML = `<table>${rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join("")}</table>`;
    this.found.hidden = false;
    if (!c.alt) this.adjust.open = true;
  }

  // Read the form back into the configuration.
  readForm() {
    const c = this.cfg, $ = (id) => document.getElementById(id);
    const fj = (id) => { const v = $(id).value; return v ? v.split(":").map(Number) : null; };
    c.title = $("m_title").value.trim() || "Your flight";
    c.tables.forEach((T, f) => { c.time[f] = { col: fj("m_t" + f)[1], unit: $("m_tu" + f).value }; });
    const a = fj("m_alt");
    // (The note about a guessed unit stays only while the guess does.)
    const same = a && c.alt && c.alt.file === a[0] && c.alt.col === a[1] && c.alt.unit === $("m_altu").value;
    c.alt = a ? { file: a[0], col: a[1], kind: $("m_altk").value, unit: $("m_altu").value, unitSaid: same ? c.alt.unitSaid : true } : null;
    const triple = (p, unitId, name) => {
      const v = [0, 1, 2].map((k) => fj(p + k));
      if (v.every((x) => !x)) return null;
      const files = new Set(v.filter(Boolean).map((x) => x[0]));
      if (files.size > 1) throw new Error(`${name}: pick all axes from the same file.`);
      const file = [...files][0];
      if (name === "Gyro" && v.some((x) => !x)) throw new Error("Gyro: pick all three axes, or none.");
      if (name === "Accelerometer" && !v[2]) throw new Error("Accelerometer: z is required (for one column, put it under z).");
      if (name === "Accelerometer" && (!v[0] !== !v[1])) throw new Error("Accelerometer: pick both x and y, or neither.");
      return { file, cols: v.map((x) => (x ? x[1] : null)), unit: $(unitId).value };
    };
    c.acc = triple("m_a", "m_au", "Accelerometer");
    c.gyro = triple("m_g", "m_gu", "Gyro");
    if (c.gyro && !c.acc) throw new Error("Gyro needs an accelerometer too (for the starting attitude).");
    c.axis = $("m_axis").value;
    const tb = fj("m_tab");
    c.tab = tb ? { file: tb[0], col: tb[1], unit: $("m_tabu").value } : null;
    const s = fj("m_state"), e = fj("m_ev");
    c.state = s ? { file: s[0], col: s[1] } : null;
    c.events = e ? { file: e[0], col: e[1] } : null;
    if (c.events && !c.tables[e[0]].str[e[1]]) throw new Error("Events: that column holds numbers; pick the column of event names.");
  }

  finish() {
    this.pending = false;
    this.dlg.close();
    if (this.vid) this.startVideo();
  }
  startVideo() {
    const v = this.vid;
    this.vid = null;
    document.getElementById("vidbox").hidden = true;
    this.err.textContent = "";
    if (this.dlg.open) this.dlg.close();
    this.app.video.use(v);
  }

  build() {
    this.err.textContent = "";
    try {
      if (this.ork) this.app.setOrk(this.ork.spec);
      if (!this.cfg) {
        // Only a design: one of its simulations, or the flight that is up.
        const v = document.getElementById("orkfly").value;
        if (v === "now") this.app.flyOrk(); else this.app.showUpload({ ...FV.Ork.flight(this.ork.sims[+v], this.ork.spec.name), file: this.ork.spec.file });
        this.finish();
        return;
      }
      this.readForm();
      const raw = FV.Import.build(this.cfg);
      if (this.ork) raw.rocket_model = "ork";
      this.app.showUpload(raw);
      this.finish();
    } catch (e) {
      this.err.textContent = e.message;
      console.error(e);
    }
  }
};

// Files from a drop, including the contents of dropped folders.
async function droppedFiles(dt) {
  const entries = [...dt.items].map((it) => it.webkitGetAsEntry && it.webkitGetAsEntry()).filter(Boolean);
  if (!entries.length) return [...dt.files];
  const out = [];
  const walk = async (en) => {
    if (en.isFile) out.push(await new Promise((ok, no) => en.file(ok, no)));
    else if (en.isDirectory) {
      const rd = en.createReader();
      for (;;) {
        const batch = await new Promise((ok, no) => rd.readEntries(ok, no));
        if (!batch.length) break;
        for (const b of batch) await walk(b);
      }
    }
  };
  for (const en of entries) await walk(en);
  return out;
}
