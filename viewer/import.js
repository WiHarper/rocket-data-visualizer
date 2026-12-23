// Load your own data: CSV files -> a flight bundle, entirely in the browser (nothing is uploaded).
// A JavaScript port of prep/build.py plus a forgiving reader: any delimiter, preamble lines, one
// combined log or separate files, column names guessed from common spellings, units guessed from
// headers and from the data (and all of it adjustable in the Load data dialog before building).
"use strict";

FV.Import = (() => {
  const G = FV.G;

  // ------------------------------------------------------------------ CSV reading
  // d: the separator, or " " for columns lined up with spaces.
  function splitLine(line, d) {
    if (d === " ") return line.trim().replace(/\s+(?=[(\[])/g, "").split(/\s+/); // "Time (s)" stays one name
    if (!line.includes('"')) return line.split(d);
    const out = [];
    let cur = "", q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) {
        if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (c === '"') q = false;
        else cur += c;
      } else if (c === '"') q = true;
      else if (c === d) { out.push(cur); cur = ""; }
      else cur += c;
    }
    out.push(cur);
    return out;
  }
  // A cell as a number: plain, with thousands commas, with a decimal comma (dc: allowed when commas
  // aren't the separator), or with its unit written after it ("12.5 m"). NaN for anything else.
  const CELL = /^([-+]?(?:\d[\d.,]*|[.,]\d+)(?:e[-+]?\d+)?)\s*(s|sec|ms|us|m|ft|feet|g|gs|pa|hpa|kpa|mbar|psi|atm|inhg|v|a|°?[cfk]|%|°|deg|deg\/s|dps|rad\/s|m\/s|m\/s²|m\/s2|m\/s\^2|ft\/s|mph)?$/i;
  function num(s, dc) {
    if (s === "") return NaN;
    const v = +s;
    if (v === v) return s.trim() === "" ? NaN : v;
    const m = CELL.exec(s.trim());
    if (!m) return NaN;
    let x = m[1];
    if (x.includes(",")) {
      const dec = x.includes(".") ? x.lastIndexOf(",") > x.lastIndexOf(".") : x.split(",").length === 2 && (dc || !/^[-+]?\d{1,3},\d{3}$/.test(x));
      x = dec ? x.replace(/\./g, "").replace(",", ".") : x.replace(/,/g, "");
    }
    return +x;
  }
  const isNum = (s, dc) => isFinite(num(s, dc));

  // Lines -> { head: [names], cols: [typed arrays], str: [string[] | null], n }. Reads as it goes, so a
  // log of a gigabyte or more never has to sit in memory as text: lines come from an async iterator.
  // Time columns (and the first column) keep full precision; the rest are stored as 32-bit floats.
  async function parseLines(lines, name) {
    // Header and delimiter from the first rows.
    const head0 = [], notes = [];
    let done = false;
    for (;;) {
      const r = await lines.next();
      if (r.done) { done = true; break; }
      const l = r.value;
      if (!l.trim()) continue;
      if (/^\s*(#|\/\/)/.test(l)) { notes.push(l.replace(/^\s*(#|\/\/)\s*/, "")); continue; } // some write the column names as a comment
      head0.push(l);
      if (head0.length >= 300) break;
    }
    if (!head0.length) throw new Error(`${name}: the file is empty`);
    const sample = head0.slice(0, 60);
    // Delimiter: the candidate that gives the most consistent field count over the sample.
    let d = ",", best = -1;
    // A semicolon, tab or bar on most rows wins over commas, which may then be decimal commas; spaces
    // only count when there is nothing else.
    for (const c of [";", "\t", "|", ",", " "]) {
      const counts = sample.map((l) => splitLine(l, c).length);
      const mode = modeOf(counts), hits = mode > 1 ? counts.filter((k) => k === mode).length : 0;
      if (c === " " && best > 0) break;
      if (hits * mode > best) { best = hits * mode; d = c; }
      if (c !== "," && hits > 0.6 * sample.length) break;
    }
    const dc = d !== ",";
    // Header: the last non-numeric line before the first run of numeric rows with the same width.
    const rows = head0.map((l) => splitLine(l, d).map((s) => s.trim()));
    const width = modeOf(rows.slice(0, 200).map((r) => r.length));
    // A data row starts with a number (the time) or is at least half numbers.
    const isData = (r) => r.length === width && (isNum(r[0], dc) || r.filter((s) => isNum(s, dc)).length >= Math.max(1, width / 2));
    const first = rows.findIndex((r, i) => isData(r) && rows.slice(i, i + 5).every(isData));
    if (first < 0) throw new Error(`${name}: could not find rows of numbers`);
    const names = (r) => r && r.length >= width - 1 && r.some((s) => /[a-z]/i.test(s)) && !isData(r);
    let head = first > 0 && names(rows[first - 1]) ? rows[first - 1] : null;
    // A row of units under the names: "Time,Altitude" then "(sec),(ft)".
    const UNIT = /^[(\[]?\s*(s|sec|seconds|ms|us|m|meters|metres|ft|feet|g|gs|pa|hpa|kpa|mbar|psi|atm|inhg|v|volts|a|°?[cf]|deg ?[cf]?|%|deg\/s|dps|rad\/s|m\/s|m\/s²|m\/s2|m\/s\^2|ft\/s|mph|-)?\s*[)\]]?$/i;
    if (head && first > 1 && names(rows[first - 2]) && head.every((s) => UNIT.test(s))) {
      const u = head;
      head = rows[first - 2].map((h, j) => (u[j] ? `${h} (${u[j].replace(/[()[\]]/g, "")})` : h));
    }
    if (!head) head = notes.map((l) => splitLine(l, d).map((s) => s.trim())).reverse().find(names) || null;
    const named = !!head;
    if (!head) head = Array.from({ length: width }, (_, j) => "column " + (j + 1));
    head = head.map((h, j) => h.replace(/^"|"$/g, "") || "column " + (j + 1));
    // Units written in the cells ("12.5 m") go with the name.
    head = head.map((h, j) => { const u = CELL.exec(rows[first][j] || "")?.[2]; return u && !normHead(h).unit ? `${h} (${u})` : h; });
    if (head.filter((h) => /^time@/i.test(h)).length > 1) return channels(head, rows.slice(first), done ? null : lines, d, name);
    // Growing columns.
    let cap = 1 << 16, n = 0;
    const wide = head.map((h, j) => j === 0 || role(h)?.r === "time");
    let cols = head.map((_, j) => (wide[j] ? new Float64Array(cap) : new Float32Array(cap)));
    const str = head.map(() => null);
    const add = (r) => {
      if (r.length < width - 1) return;
      if (n === cap) {
        cap *= 2;
        cols = cols.map((c) => { const g = new c.constructor(cap); g.set(c); return g; });
      }
      for (let j = 0; j < width; j++) {
        const s = r[j] ?? "", v = num(s, dc);
        cols[j][n] = v;
        if (s !== "" && v !== v) {
          // First text in this column (event names): keep its strings from here on.
          if (!str[j]) { str[j] = new Array(n); for (let i = 0; i < n; i++) str[j][i] = Number.isFinite(cols[j][i]) ? String(cols[j][i]) : ""; }
        }
        if (str[j]) str[j][n] = s;
      }
      n++;
    };
    for (let i = first; i < rows.length; i++) add(rows[i]);
    if (!done) for (;;) {
      const r = await lines.next();
      if (r.done) break;
      const l = r.value;
      if (!l || (l.charCodeAt(0) === 35 || l.charCodeAt(0) === 47) && /^\s*(#|\/\/)/.test(l)) continue;
      if (!l.trim()) continue;
      add(splitLine(l, d));
    }
    for (let j = 0; j < width; j++) if (str[j] && str[j].length > n) str[j].length = n;
    return { name, head, cols: cols.map((c) => c.slice(0, n)), str, n, named };
  }
  // Featherweight Raven exports: every channel has its own clock, as "Time@Baro (Atm), Baro (Atm), bILBA"
  // triples side by side. A channel that has run out leaves two empty fields instead of three, which
  // shifts the rest of the row, so rows are read channel by channel. Channels sharing a clock become
  // one table; the result is { parts: [tables] }, only the ones the viewer can use.
  async function channels(head, rows, lines, d, name) {
    const ch = [];
    head.forEach((h, j) => { if (/^time@/i.test(h)) ch.push({ name: (head[j + 1] || "").replace(/^\[(.*)\]$/, "$1"), at: j, t: [], v: [] }); });
    ch.forEach((c, i) => (c.w = (i + 1 < ch.length ? ch[i + 1].at : head.length) - c.at));
    const add = (r) => {
      let i = 0;
      for (const c of ch) {
        if (i >= r.length) break;
        if (!isNum(r[i].trim())) { i += Math.max(1, c.w - 1); continue; }
        c.t.push(+r[i]); c.v.push(isNum((r[i + 1] ?? "").trim()) ? +r[i + 1] : NaN);
        i += c.w;
      }
    };
    rows.forEach(add);
    if (lines) for (;;) {
      const r = await lines.next();
      if (r.done) break;
      if (r.value.trim()) add(splitLine(r.value, d));
    }
    const parts = [];
    for (const c of ch) {
      const r = role(c.name)?.r;
      if (!c.t.length || !(r === "acc1" || r === "alt" || r === "pressure")) continue;
      const same = parts.find((T) => T.n === c.t.length && T.cols[0][0] === c.t[0] && T.cols[0][T.n - 1] === c.t[T.n - 1]);
      if (same) { same.head.push(c.name); same.cols.push(Float32Array.from(c.v)); same.str.push(null); }
      else parts.push({ name, label: c.name, head: ["Time (s)", c.name], cols: [Float64Array.from(c.t), Float32Array.from(c.v)], str: [null, null], n: c.t.length });
    }
    if (!parts.length) throw new Error(`${name}: could not find an altitude, pressure or acceleration channel`);
    // The charges: a channel sits at the battery's voltage until it fires, then drops to nothing.
    const ev = [];
    for (const c of ch) {
      const m = /pyro/i.test(c.name) && c.name.match(/apogee|main/i);
      if (!m) continue;
      const live = quantile(c.v.slice(0, Math.max(1, c.v.length >> 5)), 0.5);
      const k = live > 1 ? c.v.findIndex((v, i) => i > 2 && v < 0.3 * live && c.v[i - 1] > 0.7 * live) : -1;
      if (k >= 0) ev.push({ t: c.t[k], w: /main/i.test(m[0]) ? "main" : "drogue" });
    }
    if (ev.length) parts.push({ name, label: "Charges", head: ["Time (s)", "event"], cols: [Float64Array.from(ev, (e) => e.t), new Float32Array(ev.length).fill(NaN)], str: [null, ev.map((e) => e.w)], n: ev.length });
    return { name, parts };
  }
  // Times written as a clock ("Apr 17 2021 19:06:45.800 UTC") -> seconds since midnight, running on past it.
  function clockTimes(str) {
    let day = 0, last = null;
    return Float64Array.from(str, (s) => {
      const m = /(\d{1,2}):(\d\d):(\d\d(?:\.\d+)?)\s*([ap]m)?/i.exec(s || "");
      if (!m) return NaN;
      let t = (m[4] ? (+m[1] % 12) + (/p/i.test(m[4]) ? 12 : 0) : +m[1]) * 3600 + +m[2] * 60 + +m[3] + day;
      if (last != null && t < last - 43200) { day += 86400; t += 86400; }
      return (last = t);
    });
  }
  // Text (small files, tests) -> the same.
  async function parseCSV(text, name) {
    const all = text.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/);
    let i = 0;
    return parseLines({ next: async () => (i < all.length ? { value: all[i++], done: false } : { done: true }) }, name);
  }
  // A file's lines, read in chunks. onBytes(read) reports progress.
  function fileLines(f, onBytes) {
    const rd = f.stream().getReader();
    let dec = null;
    let buf = "", q = [], qi = 0, eof = false, read = 0, first = true;
    return {
      async next() {
        while (qi >= q.length) {
          if (eof) return { done: true };
          const r = await rd.read();
          if (r.done) { eof = true; if (dec) buf += dec.decode(); q = buf ? [buf] : []; buf = ""; qi = 0; continue; }
          read += r.value.length;
          if (onBytes) onBytes(read);
          if (!dec) {
            // UTF-16 from its byte-order mark; text that isn't UTF-8 is an older Windows file.
            const [a, b] = r.value;
            let enc = a === 255 && b === 254 ? "utf-16le" : a === 254 && b === 255 ? "utf-16be" : "utf-8";
            if (enc === "utf-8" && new TextDecoder().decode(r.value.subarray(0, 4096)).slice(0, -2).includes("\uFFFD")) enc = "windows-1252";
            dec = new TextDecoder(enc);
          }
          buf += dec.decode(r.value, { stream: true });
          if (first) { buf = buf.replace(/^\uFEFF/, ""); first = false; }
          const parts = buf.split(/\r\n|\n|\r/);
          buf = parts.pop(); // may be incomplete (and a \r\n split across chunks leaves an empty line, skipped)
          q = parts; qi = 0;
        }
        return { value: q[qi++], done: false };
      },
    };
  }
  function modeOf(a) {
    const m = new Map();
    let best = a[0], bc = 0;
    for (const x of a) { const c = (m.get(x) || 0) + 1; m.set(x, c); if (c > bc) { bc = c; best = x; } }
    return best;
  }

  // ------------------------------------------------------------------ guessing columns and units
  // Header -> { key: normalised name without units, unit: unit text (from brackets or a suffix) }.
  function normHead(h) {
    h = h.normalize("NFD").replace(/[\u0300-\u036f]/g, ""); // accents
    const br = h.match(/[\(\[\{]([^\)\]\}]*)[\)\]\}]/);
    let key = h.replace(/[\(\[\{].*?[\)\]\}]/g, " ").replace(/²/g, "2").replace(/°/g, "deg").replace(/µ/g, "u")
      .replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
    let unit = br ? br[1].trim().toLowerCase().replace(/²/g, "2").replace(/°/g, "deg").replace(/µ/g, "u") : "";
    const suf = key.match(/_(s|sec|ms|us|millis|micros|g|mps2|ms2|m_s2|m_s_2|dps|deg_s|rad_s|rads|m|ft|feet|pa|hpa|kpa|mbar|psi|c|f)$/);
    if (suf && !unit && key !== suf[1]) { unit = suf[1]; key = key.slice(0, -suf[0].length); }
    return { key, unit };
  }
  const AX = { x: 0, y: 1, z: 2 };
  function role(h) {
    const { key: k, unit } = normHead(h);
    // Fin tab / servo / canard command angle (roll control).
    if (/(^|_)(tab|tabs|fin_tab|servo|canard|canards|deflect|deflection|fin_angle|fin_cmd)(_|$)/.test(k) && !/time/.test(k)) return { r: "tab" };
    // p, q, r with a rotation-rate unit (p_dps, q [rad/s]): body rates about the sensor's x, y, z.
    const pqr = k.match(/^([pqr])$/);
    if (pqr && /dps|deg|rad/.test(unit)) return { r: "gyro", ax: { p: 0, q: 1, r: 2 }[pqr[1]] };
    if (/gps|lat|lon|sat|speed|vel|course|heading|temp|batt|volt|cont|rssi|hdop|max_|_max/.test(k)) {
      if (/^(state|flight_state|phase|mode)$/.test(k)) return { r: "state" };
      if (/^(event|events|event_name)$/.test(k)) return { r: "event" };
      return null;
    }
    if (/^(t|time|timestamp|ts|unixtime|unix|epoch|utctime|utc|datetime|date_time|millis|micros|ms|us|sec|seconds|elapsed|elapsed_time|flight_time|time_since_boot|clock|tick)$/.test(k) || /^time(_|$)/.test(k)) return { r: "time" };
    if (/^(zeit|tiempo|tempo)(_|$)/.test(k)) return { r: "time" };
    let m = k.match(/^(?:imu_)?(?:a|acc|accel|accl|acceleration|lin_acc|low_g|lowg)_?([xyz])$/) || k.match(/^([xyz])_?(?:acc|accel|acceleration)$/);
    if (m) return { r: "acc", ax: AX[m[1]] };
    m = k.match(/^(?:high_g|highg|hg)_?(?:acc|accel)?_?([xyz])$/);
    if (m) return { r: "acc_hi", ax: AX[m[1]] };
    m = k.match(/^(?:imu_)?(?:g|gyr|gyro|gyroscope|w|omega|rate|rot|ang_vel|angular_velocity|angular_rate)_?([xyz])$/) || k.match(/^([xyz])_?(?:gyro|rate)$/);
    if (m) return { r: "gyro", ax: AX[m[1]] };
    if (/^(acc|accel|accl|acceleration|axial_acc(el)?(eration)?|acc_axial|accel_axial|accel_z?_?axial|a|beschleunigung|aceleracion)$/.test(k)) return { r: "acc1" };
    if (/press|^pres$|presion|druck|^p$|^baro_p/.test(k) || (/^baro(meter)?$/.test(k) && /^(atm|k?pa|hpa|mbar|psi|inhg)$/.test(unit))) return { r: "pressure" };
    // (Not one worked out from the accelerometer: it drifts.)
    if (/alt|height|hohe|hoehe|hauteur|quota|^agl$|^asl$|^h$|^baro$|^baro_m$/.test(k)) return /accel/.test(k + unit) ? null : { r: "alt" };
    if (/^(state|state_name|flight_state|flight_phase|phase|mode|status)$/.test(k)) return { r: "state" };
    if (/^(event|events|event_name)$/.test(k)) return { r: "event" };
    return null;
  }

  // A column per event ("Apogee", "Drogue", "Main"), zero except on the row where it happened, as some
  // altimeters write. Returns the event's name, or null.
  function flagEvent(h, T, j) {
    const k = normHead(h).key, ev = /^(drogue|drogue_deploy(ed)?|drogue_fired?|drogue_pyro)$/.test(k) ? "drogue" : /^(main|main_deploy(ed)?|main_fired?|main_pyro|main_chute)$/.test(k) ? "main"
      : /^apogee$/.test(k) ? "apogee" : /^(n_o|nose_over)$/.test(k) ? "nose-over" : /^(stage|staging|stage_sep|separation|stage_separation)$/.test(k) ? "staging" : null;
    if (!ev || T.str[j]) return null;
    let on = 0;
    for (let i = 0; i < T.n; i++) if (T.cols[j][i] > 0) on++;
    return on ? ev : null;
  }
  // Words for a flight phase -> the viewer's state number (FV.STATES), and the chutes they name.
  function phase(w) {
    w = w.toLowerCase();
    return /pad|idle|arm|ready|standby|wait/.test(w) ? 1 : /boost|burn|powered|thrust|ascent|launch|lift/.test(w) ? 2 : /coast/.test(w) ? 3
      : /apogee|drogue|main|desc|chute|recover/.test(w) ? 4 : /land|ground|touch|complete|done/.test(w) ? 5 : null;
  }

  function finiteVals(v) { const o = []; for (const x of v) if (Number.isFinite(x)) o.push(x); return o; }
  function median(a) { if (!a.length) return NaN; const s = Float64Array.from(a).sort(); return s[s.length >> 1]; }
  function quantile(a, q) { if (!a.length) return NaN; const s = Float64Array.from(a).sort(); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; }

  // Seconds per time unit: from the header if it says, else the scale that gives a sane sample interval and log length.
  function timeScale(h, v) {
    const u = normHead(h).unit + " " + normHead(h).key;
    if (/\b(us|usec|micros|microseconds)\b|_us\b|micros/.test(u)) return 1e-6;
    if (/\b(ms|msec|millis|milliseconds)\b|_ms\b|millis/.test(u)) return 1e-3;
    if (/\b(s|sec|secs|seconds)\b/.test(u)) return 1;
    const f = finiteVals(v), d = [];
    if (/unix|epoch/.test(u) && f.length) return f[0] > 1e14 ? 1e-6 : f[0] > 1e11 ? 1e-3 : 1; // seconds since 1970
    for (let i = 1; i < f.length; i++) if (f[i] > f[i - 1]) d.push(f[i] - f[i - 1]);
    let lo = Infinity, hi = -Infinity;
    for (const x of f) { if (x < lo) lo = x; if (x > hi) hi = x; }
    const dt = median(d), span = f.length ? hi - lo : 0;
    for (const s of [1, 1e-3, 1e-6]) if (dt * s <= 1.0 && dt * s >= 2e-5 && span * s < 3e4) return s;
    return 1;
  }

  const ACC_UNITS = { "m/s²": 1, g: G };
  const GYRO_UNITS = { "deg/s": Math.PI / 180, "rad/s": 1 };
  const ALT_UNITS = { m: 1, ft: 0.3048 };
  const P_UNITS = { Pa: 1, "hPa / mbar": 100, kPa: 1000, psi: 6894.757, inHg: 3386.39, atm: 101325 };
  const TIME_UNITS = { s: 1, ms: 1e-3, "µs": 1e-6 };

  function accUnit(h, cols) {
    const u = normHead(h).unit;
    if (/^g$|^gs$|g_?force/.test(u)) return "g";
    if (/m\/?s|mps|ms2/.test(u)) return "m/s²";
    const mags = [];
    const n = cols[0].length, step = Math.max(1, Math.floor(n / 4000));
    for (let i = 0; i < n; i += step) {
      let s = 0, ok = true;
      for (const c of cols) { if (!Number.isFinite(c[i])) { ok = false; break; } s += c[i] * c[i]; }
      if (ok) mags.push(Math.sqrt(s));
    }
    const med = median(mags);
    if (med > 0.4 && med < 3) return "g";
    if (med >= 3) return "m/s²";
    return quantile(mags, 0.999) > 25 ? "m/s²" : "g";
  }
  function gyroUnit(h, cols) {
    const u = normHead(h).unit;
    if (/deg|dps/.test(u)) return "deg/s";
    if (/rad/.test(u)) return "rad/s";
    const all = [];
    for (const c of cols) for (let i = 0; i < c.length; i += Math.max(1, c.length >> 12)) if (Number.isFinite(c[i])) all.push(Math.abs(c[i]));
    return quantile(all, 0.99) > 15 ? "deg/s" : "rad/s";
  }
  // Metres or feet: from the header, else from gravity. Just before apogee a rocket coasts slowly, so it
  // loses speed at about 9.8 m/s2, which is 32 in feet. Returns { unit, said: the header says so }.
  function altUnit(h, t, v) {
    const u = normHead(h).unit, l = h.toLowerCase();
    if (/ft|feet/.test(u + " " + l)) return { unit: "ft", said: true };
    if (/^m$|met/.test(u) || /met(er|re)/.test(l)) return { unit: "m", said: true };
    if (!t) return { unit: "m", said: false };
    const T = [], A = [];
    for (let i = 0; i < v.length; i++) if (Number.isFinite(v[i]) && Number.isFinite(t[i]) && (!T.length || t[i] > T[T.length - 1])) { T.push(t[i]); A.push(v[i]); }
    if (A.length < 12) return { unit: "m", said: false };
    const med = A.map((x, i) => median(A.slice(Math.max(0, i - 2), i + 3))), ia = argmax(med);
    // The climb's last stretch, ending a little before the top (a charge there upsets the pressure).
    let i0 = ia;
    const base = quantile(med.slice(0, ia + 1), 0.05);
    while (i0 > 0 && med[i0] > base + 0.1 * (med[ia] - base)) i0--;
    const up = T[ia] - T[i0], b = T[ia] - 0.12 * up, a = b - Math.min(4, 0.4 * up), x = [], y = [];
    for (let i = i0; i < ia; i++) if (T[i] >= a && T[i] <= b) { x.push(T[i] - b); y.push(med[i]); }
    if (x.length < 6) return { unit: "m", said: false };
    const c = quadFit(x, y), dec = -2 * c[2];
    return { unit: dec > 20 && dec < 60 ? "ft" : "m", said: false };
  }
  // Least-squares parabola c0 + c1 x + c2 x^2.
  function quadFit(x, y) {
    const M = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
    for (let i = 0; i < x.length; i++) { const p = [1, x[i], x[i] * x[i]]; for (let a = 0; a < 3; a++) { for (let b = 0; b < 3; b++) M[a][b] += p[a] * p[b]; M[a][3] += p[a] * y[i]; } }
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) if (j !== i) { const k = M[j][i] / M[i][i]; for (let l = i; l < 4; l++) M[j][l] -= k * M[i][l]; }
    return M.map((m, i) => m[3] / m[i]);
  }
  function pUnit(h, v) {
    const u = normHead(h).unit;
    if (/hpa|mbar|mb\b/.test(u)) return "hPa / mbar";
    if (/kpa/.test(u)) return "kPa";
    if (/psi/.test(u)) return "psi";
    if (/inhg/.test(u)) return "inHg";
    if (/atm/.test(u)) return "atm";
    if (/^pa$/.test(u)) return "Pa";
    const m = median(finiteVals(v));
    return m > 20000 ? "Pa" : m > 200 ? "hPa / mbar" : m > 35 ? "kPa" : m > 15 ? "inHg" : "psi";
  }

  // Files -> a suggested configuration (everything the dialog lets you change).
  function guess(tables, meta) {
    tables = tables.flatMap((T) => T.parts || [T]);
    const cfg = { tables, meta: meta || {}, time: [], acc: null, gyro: null, alt: null, state: null, events: null, tab: null, axis: "auto", title: "" };
    tables.forEach((T, f) => {
      // The first time column with numbers in it; failing that, one written as clock times.
      const tcs = T.head.map((h, j) => (role(h)?.r === "time" ? j : -1)).filter((j) => j >= 0), textual = (j) => T.str[j] && T.cols[j].filter(Number.isFinite).length < T.n / 2;
      const tc = tcs.find((j) => !textual(j)) ?? tcs[0] ?? 0;
      if (textual(tc)) {
        T.cols[tc] = clockTimes(T.str[tc]); T.str[tc] = null;
        cfg.time[f] = { col: tc, unit: "s" };
        return;
      }
      cfg.time[f] = { col: tc, unit: unitName(TIME_UNITS, timeScale(T.head[tc], T.cols[tc])) };
    });
    const pick = (fn) => {
      let best = null;
      tables.forEach((T, f) => { const r = fn(T, f); if (r && (!best || r.score > best.score)) best = r; });
      return best;
    };
    // Accelerometer: prefer a 3-axis low-g set, then a high-g set, then a single axial column.
    cfg.acc = pick((T, f) => {
      for (const kind of ["acc", "acc_hi"]) {
        const cols = [null, null, null];
        T.head.forEach((h, j) => { const r = role(h); if (r?.r === kind && cols[r.ax] == null) cols[r.ax] = j; });
        if (cols.every((c) => c != null)) return { file: f, cols, score: (kind === "acc" ? 3e9 : 2e9) + T.n };
      }
      // One axis only: an axial column, or a lone x, y or z.
      let j = T.head.findIndex((h) => role(h)?.r === "acc1");
      if (j < 0) { const one = T.head.map((h, i) => (role(h)?.r === "acc" ? i : -1)).filter((i) => i >= 0); if (one.length === 1) j = one[0]; }
      return j >= 0 ? { file: f, cols: [null, null, j], score: 1e9 + T.n } : null;
    });
    if (cfg.acc) {
      const T = tables[cfg.acc.file], c = cfg.acc.cols.filter((x) => x != null);
      cfg.acc.unit = accUnit(T.head[c[0]], c.map((j) => T.cols[j]));
    }
    cfg.gyro = pick((T, f) => {
      const cols = [null, null, null];
      T.head.forEach((h, j) => { const r = role(h); if (r?.r === "gyro" && cols[r.ax] == null) cols[r.ax] = j; });
      return cols.every((c) => c != null) ? { file: f, cols, score: T.n + (cfg.acc && cfg.acc.file === f ? 1e9 : 0) } : null;
    });
    if (cfg.gyro) {
      const T = tables[cfg.gyro.file];
      cfg.gyro.unit = gyroUnit(T.head[cfg.gyro.cols[0]], cfg.gyro.cols.map((j) => T.cols[j]));
    }
    const isStatus = (T) => T.head.some((h) => role(h)?.r === "state");
    cfg.alt = pick((T, f) => {
      if (isStatus(T) && tables.length > 1) return null;
      const jp = T.head.findIndex((h) => role(h)?.r === "pressure"), ja = T.head.findIndex((h) => role(h)?.r === "alt");
      // Pressure beats a computed altitude column only when there is no altitude.
      if (ja >= 0) return { file: f, col: ja, kind: "alt", score: 2e9 + T.n - (/agl/.test(T.head[ja].toLowerCase()) ? 1e6 : 0) };
      if (jp >= 0) return { file: f, col: jp, kind: "pressure", score: 1e9 + T.n };
      if (T.named === false && T.head.length === 2) return { file: f, col: 1, kind: "alt", score: T.n }; // no names, two columns: time and altitude
      return null;
    });
    if (cfg.alt) {
      const T = tables[cfg.alt.file];
      if (cfg.alt.kind === "pressure") cfg.alt.unit = pUnit(T.head[cfg.alt.col], T.cols[cfg.alt.col]);
      else {
        const tc = cfg.time[cfg.alt.file], ts = TIME_UNITS[tc.unit], step = Math.max(1, Math.floor(T.n / 20000)), tt = [], vv = [];
        for (let i = 0; i < T.n; i += step) { tt.push(T.cols[tc.col][i] * ts); vv.push(T.cols[cfg.alt.col][i]); }
        const u = altUnit(T.head[cfg.alt.col], tt, vv);
        cfg.alt.unit = u.unit;
        cfg.alt.unitSaid = u.said;
      }
    }
    cfg.state = pick((T, f) => {
      const js = T.head.map((h, i) => (role(h)?.r === "state" ? i : -1)).filter((i) => i >= 0), j = js.find((i) => T.str[i]) ?? js[0] ?? -1; // words over numbers
      return j >= 0 && !T.head.some((h) => role(h)?.r === "event") ? { file: f, col: j, score: T.n } : null;
    });
    cfg.tab = pick((T, f) => {
      const j = T.head.findIndex((h) => role(h)?.r === "tab");
      return j >= 0 ? { file: f, col: j, score: T.n, unit: /rad/.test(normHead(T.head[j]).unit) ? "rad" : "deg" } : null;
    });
    cfg.events = pick((T, f) => {
      const j = T.head.findIndex((h) => role(h)?.r === "event");
      return j >= 0 ? { file: f, col: j, score: T.n } : null;
    });
    cfg.flags = [];
    tables.forEach((T, f) => T.head.forEach((h, j) => { const ev = flagEvent(h, T, j); if (ev) cfg.flags.push({ file: f, col: j, event: ev }); }));
    const m = cfg.meta;
    // Title from the file name: no extension, underscores and dashes as spaces ("flight_03.csv" -> "flight 03").
    const base = tables.map((T) => T.name.replace(/\.[^.]+$/, "")).filter((s) => !/^(imu|baro|status|events)$/i.test(s))[0];
    // Brackets get a space around them ("Flight 2(Dec 5th)" -> "Flight 2 (Dec 5th)").
    cfg.title = m.title || (base && base.replace(/[_-]+/g, " ").replace(/\s*\(\s*/g, " (").replace(/\s*\)\s*/g, ") ").replace(/\s+/g, " ").trim()) || "Your flight";
    return cfg;
  }
  function unitName(table, v) { return Object.keys(table).find((k) => table[k] === v); }

  // ------------------------------------------------------------------ maths (as prep/build.py)
  function runsOf(mask) {
    const a = [], b = [];
    for (let i = 0; i < mask.length; i++) {
      if (mask[i] && (i === 0 || !mask[i - 1])) a.push(i);
      if (mask[i] && (i === mask.length - 1 || !mask[i + 1])) b.push(i);
    }
    return [a, b];
  }
  function firstSustained(t, mask, hold, after = -Infinity) {
    const m = mask.map((v, i) => v && t[i] >= after);
    const [A, B] = runsOf(m);
    for (let k = 0; k < A.length; k++) if (B[k] > A[k] && t[B[k]] - t[A[k]] >= hold - 1e-9) return [t[A[k]], A[k]];
    return [null, null];
  }
  function lowerBound(t, x) { let lo = 0, hi = t.length; while (lo < hi) { const m = (lo + hi) >> 1; if (t[m] < x) lo = m + 1; else hi = m; } return lo; }
  function upperBound(t, x) { let lo = 0, hi = t.length; while (lo < hi) { const m = (lo + hi) >> 1; if (t[m] <= x) lo = m + 1; else hi = m; } return lo; }
  // h: half-window in seconds, one value or one per sample.
  function localSlope(t, x, h) {
    const n = t.length, out = new Float64Array(n);
    let mean = 0;
    for (let i = 0; i < n; i++) mean += t[i];
    mean /= n;
    const S1 = new Float64Array(n + 1), St = new Float64Array(n + 1), Stt = new Float64Array(n + 1), Sx = new Float64Array(n + 1), Stx = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) {
      const tc = t[i] - mean;
      S1[i + 1] = S1[i] + 1; St[i + 1] = St[i] + tc; Stt[i + 1] = Stt[i] + tc * tc; Sx[i + 1] = Sx[i] + x[i]; Stx[i + 1] = Stx[i] + tc * x[i];
    }
    for (let i = 0; i < n; i++) {
      const hw = typeof h === "number" ? h : h[i], lo = lowerBound(t, t[i] - hw), hi = upperBound(t, t[i] + hw);
      const nn = S1[hi] - S1[lo], st = St[hi] - St[lo], stt = Stt[hi] - Stt[lo], sx = Sx[hi] - Sx[lo], stx = Stx[hi] - Stx[lo];
      const den = nn * stt - st * st;
      out[i] = den > 0 ? (nn * stx - st * sx) / den : NaN;
    }
    return out;
  }
  // Half-window for slopes: base seconds, wider where the log is sparse (some altimeters drop to 2
  // readings a second on the way down), so it always spans a few readings.
  function slopeWin(t, base, k = 2.6) {
    return Float64Array.from(t, (_, i) => Math.max(base, k * Math.max(i ? t[i] - t[i - 1] : 0, i < t.length - 1 ? t[i + 1] - t[i] : 0)));
  }
  function qmul(a, b) {
    const [w1, x1, y1, z1] = a, [w2, x2, y2, z2] = b;
    return [w1 * w2 - x1 * x2 - y1 * y2 - z1 * z2, w1 * x2 + x1 * w2 + y1 * z2 - z1 * y2,
      w1 * y2 - x1 * z2 + y1 * w2 + z1 * x2, w1 * z2 + x1 * y2 - y1 * x2 + z1 * w2];
  }
  function qFromTo(u, v) {
    const nu = Math.hypot(...u), nv = Math.hypot(...v);
    u = u.map((x) => x / nu); v = v.map((x) => x / nv);
    const w = 1 + u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
    if (w < 1e-8) return [0, 1, 0, 0];
    const q = [w, u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], n = Math.hypot(...q);
    return q.map((x) => x / n);
  }
  function integrateAttitude(t, gx, gy, gz, q0, i0) {
    const n = t.length, q = new Float32Array(4 * n);
    let cur = q0.slice();
    for (let k = 0; k <= i0; k++) q.set(q0, 4 * k);
    for (let k = i0; k < n - 1; k++) {
      const w = [0.5 * (gx[k] + gx[k + 1]), 0.5 * (gy[k] + gy[k + 1]), 0.5 * (gz[k] + gz[k + 1])];
      const wn = Math.hypot(...w), ang = wn * (t[k + 1] - t[k]);
      if (ang > 1e-12) {
        const s = Math.sin(ang / 2) / wn;
        cur = qmul(cur, [Math.cos(ang / 2), w[0] * s, w[1] * s, w[2] * s]);
        const nn = Math.hypot(...cur);
        cur = cur.map((x) => x / nn);
      }
      q.set(cur, 4 * (k + 1));
    }
    return q;
  }
  function medianRate(t) {
    const d = [];
    for (let i = 1; i < t.length; i++) if (t[i] > t[i - 1]) d.push(t[i] - t[i - 1]);
    return d.length ? 1 / median(d) : null;
  }
  const isaAlt = (p) => 44330.77 * (1 - Math.pow(p / 101325, 0.190263));

  // One stream (time + some columns) from a table: rows with finite values, the clock resets
  // handled, sorted, duplicate times dropped. After a reset the segment kept is the one that
  // overlaps `prefer` ([t0, t1] s) the most, else the one where `key` ranges widest (the flight).
  function stream(cfg, file, cols, key, prefer) {
    const T = cfg.tables[file], tc = cfg.time[file], ts = TIME_UNITS[tc.unit], tv = T.cols[tc.col];
    const idx = [];
    for (let i = 0; i < T.n; i++) if (Number.isFinite(tv[i]) && cols.every((j) => j == null || Number.isFinite(T.cols[j][i]))) idx.push(i);
    // Segments split where the clock goes backwards by more than a second (a logger reset). One stray
    // row from later in the log is not a reset: the clock carries on from the row before it.
    const back = (k) => (tv[idx[k]] - tv[idx[k - 1]]) * ts < -1 && !(k > 1 && tv[idx[k]] >= tv[idx[k - 2]]);
    const segs = [];
    let a = 0;
    for (let k = 1; k <= idx.length; k++) if (k === idx.length || back(k)) { segs.push(idx.slice(a, k)); a = k; }
    let best = segs[0] || [], bestR = -1;
    if (segs.length > 1) for (const s of segs) {
      let r;
      if (prefer) {
        let lo = Infinity, hi = -Infinity;
        for (const i of s) { lo = Math.min(lo, tv[i] * ts); hi = Math.max(hi, tv[i] * ts); }
        r = Math.min(hi, prefer[1]) - Math.max(lo, prefer[0]);
      } else {
        const v = s.map((i) => (key != null ? T.cols[key][i] : tv[i]));
        r = quantile(v, 0.99) - quantile(v, 0.01); // robust to one-sample glitches
      }
      if (r > bestR) { bestR = r; best = s; }
    }
    best = best.slice().sort((x, y) => tv[x] - tv[y]);
    const keep = [];
    for (const i of best) if (!keep.length || tv[i] > tv[keep[keep.length - 1]]) keep.push(i);
    return { t: Float64Array.from(keep, (i) => tv[i] * ts), col: (j) => Float64Array.from(keep, (i) => T.cols[j][i]), rows: keep, segs: segs.length };
  }

  // Logs that can't be a flight (a pressure transducer on a test stand, the wrong column). Odd flights
  // should still load, so only what breaks the laws of motion or is nothing but noise is refused.
  const notFlight = (why) => `This doesn't look like a flight: ${why}. Check the altitude column and its unit under Adjust columns.`;
  function checkFlight(t, agl, tLaunch, tApo, apo, vz) {
    const up = tApo - tLaunch, m = (v) => Math.round(v).toLocaleString("en-US");
    if (!(apo > 5)) throw new Error(notFlight("apart from spikes, the altitude never rises more than 5 m"));
    if (apo > 1e6) throw new Error(notFlight(`it peaks at ${m(apo / 1000)} km`));
    // 2h/t2 is the steady acceleration that covers the climb in that time.
    if (up < 0.3 || (2 * apo) / (up * up) > 150 * G) throw new Error(notFlight(`it climbs ${m(apo)} m in ${up.toFixed(2)} s`));
    // Falling: even without air it takes sqrt(2h/g). The first time it is back below a tenth of the height.
    let down = null;
    for (let i = 0; i < t.length; i++) if (t[i] > tApo && agl[i] < 0.1 * apo) { down = t[i] - tApo; break; }
    if (down != null && down < 0.5 * Math.sqrt((2 * 0.9 * apo) / G)) throw new Error(notFlight(`it drops ${m(0.9 * apo)} m in ${down.toFixed(2)} s, faster than falling`));
    // Mostly up and down: the altitude's total travel against one climb and one descent.
    const step = [];
    for (let i = 0, next = -Infinity; i < t.length; i++) if (t[i] >= next) { step.push(median(Array.from(agl.subarray(Math.max(0, i - 2), i + 3)))); next = t[i] + 0.25; }
    let travel = 0;
    for (let i = 1; i < step.length; i++) travel += Math.abs(step[i] - step[i - 1]);
    if (travel > 8 * apo + 60) throw new Error(notFlight("the altitude jumps up and down all the way through, like noise"));
    let fast = 0;
    for (const v of vz) if (Math.abs(v) > 5000) fast++;
    if (fast > 0.01 * vz.length) throw new Error(notFlight("parts of it move faster than 5,000 m/s"));
  }

  // Drogue, then main: the descent as two straight lines. Returns the time it slows down, or null unless
  // the second line is clearly slower (at least 1.7 times) and both last a while.
  function findMain(t, agl, tApo, tEnd) {
    const x = [], y = [];
    for (let i = 0; i < t.length; i++) if (t[i] > tApo + 3 && t[i] < tEnd - 1) { x.push(t[i]); y.push(agl[i]); }
    if (x.length < 16 || x[x.length - 1] - x[0] < 10) return null;
    const P = [[0], [0], [0], [0], [0]]; // running sums: x, y, xx, xy, yy
    for (let i = 0; i < x.length; i++) { const u = x[i] - x[0], v = y[i]; [u, v, u * u, u * v, v * v].forEach((w, k) => P[k].push(P[k][i] + w)); }
    const line = (a, b) => {
      const n = b - a, [sx, sy, sxx, sxy, syy] = P.map((p) => p[b] - p[a]), den = n * sxx - sx * sx, k = (n * sxy - sx * sy) / den;
      return { k, sse: Math.max(0, syy - (sy * sy) / n - (k * k * den) / n) };
    };
    const one = line(0, x.length).sse;
    let best = null;
    for (let i = 5; i < x.length - 5; i++) {
      if (x[i] - x[0] < 3 || x[x.length - 1] - x[i] < 3) continue;
      const a = line(0, i), b = line(i, x.length), sse = a.sse + b.sse;
      if (!best || sse < best.sse) best = { sse, a: a.k, b: b.k, t: x[i] };
    }
    return best && best.b < -0.5 && best.a < 1.7 * best.b && best.a - best.b < -3 && best.sse < 0.3 * one ? best.t : null;
  }

  // ------------------------------------------------------------------ build
  // cfg (from guess, possibly edited) -> raw bundle (same shape as flights/*.js, with typed arrays).
  function build(cfg) {
    const meta = cfg.meta || {}, notes = [];
    if (!cfg.alt) throw new Error("No altitude or pressure column was found, so this may not be a flight log. If it is, pick the column under Adjust columns.");

    // Baro.
    const B = stream(cfg, cfg.alt.file, [cfg.alt.col], cfg.alt.col);
    let alt = B.col(cfg.alt.col);
    if (cfg.alt.kind === "pressure") { const s = P_UNITS[cfg.alt.unit]; alt = alt.map((p) => isaAlt(p * s)); }
    else { const s = ALT_UNITS[cfg.alt.unit]; alt = alt.map((v) => v * s); }
    let tb = B.t;
    // Single-sample spikes (a first reading before the sensor's first conversion, the pressure pulse of
    // an ejection charge): far off both neighbours while those agree with each other. "Far" grows with
    // the log's own noise and with the time between readings (a parabola's top isn't a spike).
    {
      const keep = [], n = alt.length, dev = new Float64Array(n), spread = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const a = i === 0 ? alt[1] : alt[i - 1], b = i === n - 1 ? alt[n - 2] : i === 0 ? alt[2] : alt[i + 1];
        dev[i] = Math.abs(alt[i] - (a + b) / 2); spread[i] = Math.abs(b - a);
      }
      const noise = median(dev);
      for (let i = 0; i < n; i++) {
        const dt = i && i < n - 1 ? (tb[i + 1] - tb[i - 1]) / 2 : 0;
        if (!(dev[i] > 8 + 12 * noise + 15 * dt * dt && dev[i] > 3 * spread[i])) keep.push(i);
      }
      if (keep.length < alt.length) {
        notes.push(`Skipped ${alt.length - keep.length} bad altitude reading${alt.length - keep.length > 1 ? "s" : ""}.`);
        tb = Float64Array.from(keep, (i) => tb[i]); alt = Float64Array.from(keep, (i) => alt[i]);
      }
    }
    if (tb.length < 10) throw new Error("Too few altitude readings (fewer than 10).");
    if (cfg.alt.kind === "pressure") {
      // Before launch the sensor reads the air at the site: 50 to 110 kPa covers sea level to 5,500 m.
      const p0 = quantile(finiteVals(B.col(cfg.alt.col)), 0.95) * P_UNITS[cfg.alt.unit], k = Math.abs(p0) < 10000 ? (p0 / 1000).toFixed(2) : Math.round(p0 / 1000).toLocaleString("en-US");
      if (!(p0 > 20000 && p0 < 120000)) throw new Error(notFlight(`the pressure peaks around ${k} kPa, and outside air is 50 to 100 kPa`));
    }
    const span = [tb[0], tb[tb.length - 1]];
    if (B.segs > 1) notes.push("The log's clock restarted; using the part with the flight.");

    // IMU.
    let ti, ax, ay, az, gx = null, gy = null, gz = null, derivedAcc = false;
    if (cfg.acc) {
      const cols = cfg.acc.cols, gcols = cfg.gyro && cfg.gyro.file === cfg.acc.file ? cfg.gyro.cols : [];
      const S = stream(cfg, cfg.acc.file, [...cols, ...gcols], cols[2], span);
      const s = ACC_UNITS[cfg.acc.unit], z0 = new Float64Array(S.t.length);
      ti = S.t;
      const A = cols.map((j) => (j == null ? z0 : S.col(j).map((v) => v * s)));
      let Gy = null;
      if (cfg.gyro) {
        const gs = GYRO_UNITS[cfg.gyro.unit];
        if (cfg.gyro.file === cfg.acc.file) Gy = cfg.gyro.cols.map((j) => S.col(j).map((v) => v * gs));
        else {
          const SG = stream(cfg, cfg.gyro.file, cfg.gyro.cols, null, span);
          Gy = cfg.gyro.cols.map((j) => resample(SG.t, SG.col(j), ti).map((v) => v * gs));
        }
      }
      // Rocket axis -> body z (nose up). Auto: the axis carrying the boost (largest 0.3 s mean of |a|).
      const three = cols[0] != null && cols[1] != null;
      let k = 2, sgn = 1;
      if (cfg.axis !== "auto") { sgn = cfg.axis[0] === "-" ? -1 : 1; k = AX[cfg.axis[1]]; }
      else {
        const mag = A[0].map((_, i) => Math.hypot(A[0][i], A[1][i], A[2][i]));
        const im = argmaxWindow(ti, mag, 0.3);
        const lo = lowerBound(ti, ti[im] - 0.15), hi = upperBound(ti, ti[im] + 0.15), m = [0, 0, 0];
        for (let i = lo; i < hi; i++) for (let c = 0; c < 3; c++) m[c] += A[c][i];
        if (three) k = [0, 1, 2].reduce((b, c) => (Math.abs(m[c]) > Math.abs(m[b]) ? c : b), 2);
        sgn = m[k] < 0 ? -1 : 1;
      }
      // Right-handed remap: z' = s*e_k, x' = s*e_(k+1), y' = e_(k+2).
      const k1 = (k + 1) % 3, k2 = (k + 2) % 3;
      const remap = (V) => [V[k1].map((v) => v * sgn), V[k2], V[k].map((v) => v * sgn)];
      [ax, ay, az] = three ? remap(A) : [z0, z0, A[2].map((v) => v * sgn)];
      if (Gy) [gx, gy, gz] = remap(Gy);
      const nm = ["x", "y", "z"];
      if (three && (k !== 2 || sgn < 0)) notes.push(`Rocket axis: accelerometer ${sgn < 0 ? "-" : "+"}${nm[k]}.`);
      if (!three) notes.push("One accelerometer axis, so no sideways acceleration.");
    } else {
      // No accelerometer: acceleration derived from the altitude (a + g along the vertical).
      derivedAcc = true;
      ti = tb;
      const w = slopeWin(tb, 0.5), v = localSlope(tb, alt, w), a = localSlope(tb, v.map((x) => (Number.isFinite(x) ? x : 0)), w);
      az = a.map((x) => (Number.isFinite(x) ? x : 0) + G);
      ax = new Float64Array(tb.length); ay = new Float64Array(tb.length);
      notes.push("No accelerometer: acceleration comes from the altitude, so it's rough.");
    }
    let hasGyro = !!gx;

    // Launch: axial >= 3 g held 50 ms (as the flight logic), else the altitude leaving the pad.
    let [tLaunch] = derivedAcc ? [null] : firstSustained(ti, Array.from(az, (v) => v >= 3 * G), 0.05);
    let launchFrom = "accel", startsInAir = false, groundGuess = null;
    if (tLaunch == null) {
      const ia = argmax(alt);
      // Where the steady climb starts: the last reading still near the lowest one before the top.
      let lo = Infinity;
      for (let j = 0; j <= ia; j++) lo = Math.min(lo, alt[j]);
      const g0 = Math.max(lo, quantile(Array.from(alt.subarray(0, ia + 1)), 0.02));
      let i = ia;
      while (i > 0 && alt[i] > g0 + 1.5) i--;
      if (ia > 0 && alt[ia] - g0 > 10) { tLaunch = tb[i]; launchFrom = "altitude"; }
      // The log starts with the rocket already climbing: step back to when it left the ground, at the
      // speed it is seen at (twice the height over the speed, as from a steady push).
      if (tLaunch != null && i <= 2) {
        const n = Math.max(2, upperBound(tb, tb[0] + 0.3)), v = linFit(Array.from(tb.subarray(0, n)), Array.from(alt.subarray(0, n)));
        if (v > 5) {
          startsInAir = true;
          const last = median(Array.from(alt.subarray(-3))), h0 = cfg.alt.kind === "alt" && Math.abs(alt[0]) < 15 && Math.abs(last) < 30 ? Math.max(0, alt[0]) : 0;
          groundGuess = alt[0] - h0;
          tLaunch = tb[0] - Math.min(1, (2 * h0) / v);
        }
      }
    }
    if (tLaunch == null) {
      const ev = cfg.events ? readEvents(cfg).find((e) => e.event === "launch") : null;
      if (ev) { tLaunch = ev.t; launchFrom = "events"; }
    }
    if (tLaunch == null) {
      const v = finiteVals(alt), r = quantile(v, 0.99) - quantile(v, 0.01);
      if (r < 10) throw new Error(`This log has no flight in it: the altitude stays within ${Math.max(1, Math.ceil(r))} m from start to end${derivedAcc ? "" : ", and the accelerometer never sees a 3 g push"}. If that's wrong, check the altitude column and its unit under Adjust columns.`);
      throw new Error(notFlight(`there's no climb of more than 10 m${derivedAcc ? "" : " and no 3 g push on the accelerometer"}`));
    }
    // Some altimeters take gravity out of a single axis: it reads about 0 on the pad instead of 1 g.
    if (cfg.acc && !derivedAcc && (cfg.acc.cols[0] == null || cfg.acc.cols[1] == null)) {
      const pad = [];
      for (let i = 0; i < ti.length && ti[i] < tLaunch - 0.2; i++) pad.push(az[i]);
      if (pad.length >= 10 && Math.abs(median(pad)) < 0.3 * G) { az = az.map((v) => v + G); notes.push("The accelerometer reads 0 on the pad, so 1 g was added."); }
    }
    if (launchFrom === "altitude" && !derivedAcc) notes.push("Launch found from the altitude.");

    // Ground reference: mean altitude over the 5 s before launch.
    let ground;
    if (meta.ground_alt_m != null) ground = +meta.ground_alt_m;
    else {
      let s = 0, n = 0;
      for (let i = 0; i < tb.length; i++) if (tb[i] >= tLaunch - 5 && tb[i] <= tLaunch - 0.2) { s += alt[i]; n++; }
      if (startsInAir) { ground = groundGuess; notes.push("The log starts with the rocket already moving, so launch is worked out from its first readings."); }
      else if (n < 3) { ground = alt[0]; notes.push("Almost no data before launch: ground level is the first reading."); }
      else ground = s / n;
    }
    let agl = alt.map((v) => v - ground);
    const vzWin = +(meta.vz_window_s ?? (medianRate(tb) < 40 ? 0.5 : 0.25));
    if (cfg.alt.kind === "alt" && cfg.alt.unitSaid === false) notes.push(`The file doesn't say whether altitude is in metres or feet. The coast to apogee fits ${cfg.alt.unit === "ft" ? "feet" : "metres"}; change it under Adjust columns if that's wrong.`);

    // Keep only the flight: 5 s of pad before launch to 5 s after landing.
    const iaFull = argmax(agl), finalFull = median(Array.from(agl.subarray(upperBound(tb, tb[tb.length - 1] - 5))));
    let tLandGuess = null;
    for (let i = iaFull; i < tb.length; i++) if (agl[i] <= finalFull + 3) { tLandGuess = tb[i]; break; }
    // (A first cut with room after the barometer's landing; the touchdown jolt found below can be
    // a few seconds later, and the end is cut again 5 s after it.)
    const logSpan = [Math.min(tb[0], ti[0]), Math.max(tb[tb.length - 1], ti[ti.length - 1])];
    const t0 = tLaunch - 5;
    let t1 = (tLandGuess ?? tb[tb.length - 1]) + 12;
    const cut = (t, arrs) => {
      const a = lowerBound(t, t0), b = upperBound(t, t1);
      return arrs.map((x) => (x ? x.slice(a, b) : x));
    };
    [tb, agl] = cut(tb, [tb, agl]);
    [ti, ax, ay, az, gx, gy, gz] = cut(ti, [ti, ax, ay, az, gx, gy, gz]);
    let magT = Float64Array.from(az, (_, i) => Math.hypot(ax[i], ay[i], az[i]));
    let vz = localSlope(tb, agl, slopeWin(tb, vzWin));

    // The log's own events: an events file, or a column per event (some altimeters).
    const events = cfg.events ? readEvents(cfg) : [];
    for (const f of cfg.flags || []) {
      const T = cfg.tables[f.file], tc = cfg.time[f.file], k = T.cols[f.col].findIndex((v) => v > 0);
      if (k >= 0) events.push({ t: T.cols[tc.col][k] * TIME_UNITS[tc.unit], event: f.event });
    }
    for (const e of events) e.source = "flight logic";
    const words = stateWords(cfg);
    if (words) for (let i = 1; i < words.length; i++) {
      const m = words[i].w.toLowerCase().match(/drogue|main|stag|separat/);
      const name = m && (/^(drogue|main)$/.test(m[0]) ? m[0] : "staging");
      if (m && !events.some((e) => e.event === name)) events.push({ t: words[i].t, event: name, source: "flight logic" });
    }
    const said = (re) => events.find((e) => re.test(e.event) && e.t > tLaunch)?.t ?? null;
    const saidDrogue = said(/^drogue/i);
    let tMain = said(/^main/i);

    // Data-derived events. Apogee: the highest reading; on a noisy barometer-only log, the top of the
    // smoothed curve (an ejection charge's pressure pulse can read higher than the real top).
    let [tBurn] = derivedAcc ? [null] : firstSustained(ti, Array.from(az, (v) => v < 0), 0.05, tLaunch + 0.3);
    let ia = argmax(agl);
    if (derivedAcc) {
      const raw = ia, sm = smooth(tb, agl, 0.6);
      ia = argmax(sm);
      if (Math.abs(tb[ia] - tb[raw]) > 3) ia = raw;
      let j = argmax(vz.map((v, i) => (tb[i] >= tLaunch && tb[i] < tb[ia] ? v : -Infinity)));
      if (tb[j] - tLaunch > 0.15 && tb[j] < tb[ia] - 0.3) tBurn = tb[j]; // fastest point: the motor stops about there
    }
    const tApo = tb[ia], apo = derivedAcc ? median(Array.from(agl.subarray(Math.max(0, ia - 2), ia + 3))) : agl[ia];
    checkFlight(tb, agl, tLaunch, tApo, apo, vz);
    // A second burn on the way up (two stages): another push of 3 g for 0.4 s. The booster is dropped when the
    // log says, else a moment before the second motor lights.
    let burn2 = null, tStage = said(/stag|separat|sustainer/i);
    if (!derivedAcc && tBurn != null) {
      const [a] = firstSustained(ti, Array.from(az, (v, i) => v >= 3 * G && ti[i] < tApo - 2), 0.4, tBurn + 0.5);
      if (a != null) { const [b] = firstSustained(ti, Array.from(az, (v) => v < 0), 0.05, a + 0.3); burn2 = [a, b ?? a + 2]; }
    }
    if (!burn2) tStage = null; else if (tStage == null || tStage < tBurn || tStage > burn2[1]) tStage = Math.max(tBurn + 0.2, burn2[0] - 1.2);
    const tEnd = tb[tb.length - 1], iEnd = upperBound(tb, tEnd - 5), final = median(Array.from(agl.subarray(iEnd)));
    // On a low flight the landing comes soon after, and its bump can be harder than the parachute opening: look
    // no later than just before the rocket is down.
    let tDown = Infinity;
    for (let i = ia + 1; i < tb.length; i++) if (agl[i] <= final + 3) { if (tb[i] - 0.5 > tApo + 1) tDown = tb[i] - 0.5; break; }
    let ish = null;
    if (!derivedAcc) { let m = Infinity; for (let i = 0; i < ti.length; i++) if (ti[i] >= tApo - 3 && ti[i] <= Math.min(tApo + 15, tDown, (tMain ?? Infinity) - 1) && az[i] < m) { m = az[i]; ish = i; } }
    // The strongest pull against the axis is the chute opening (the lines going taut). When the
    // ejection charge fired noticeably earlier, it shows before that as a separate jolt: one very short
    // spike (tens of ms) well above the drag around it. Then the charge is "ejection" and that pull
    // is the chute opening ("shock").
    let iej = null;
    if (ish != null) {
      let pk = 0, ip = -1;
      for (let i = 0; i < ish; i++) {
        if (ti[i] < tApo - 3 || ti[i] > ti[ish] - 0.15) continue;
        const m = Math.abs(magT[i] - G);
        if (m > pk) { pk = m; ip = i; }
      }
      if (ip >= 0 && pk > 6 * G) {
        // Short: above half its peak for under 60 ms. Timed at its start.
        let a = ip, b = ip;
        while (a > 0 && Math.abs(magT[a - 1] - G) > pk / 2) a--;
        while (b < ish && Math.abs(magT[b + 1] - G) > pk / 2) b++;
        if (ti[b] - ti[a] < 0.06) iej = a;
      }
    }
    let tLand = null;
    // A log that stops while the rocket is still coming down: it lands where that descent meets the
    // ground, if that is close; otherwise there is no landing.
    const endRate = tb.length - iEnd > 3 ? linFit(Array.from(tb.subarray(iEnd)), Array.from(agl.subarray(iEnd))) : 0;
    const stillFalling = endRate < -1.5 && tEnd > tApo + 3 && Math.abs(agl[tb.length - 1] - agl[iEnd]) > 0.6 * -endRate * (tEnd - tb[iEnd]);
    if (stillFalling) {
      const h = Math.max(0, agl[tb.length - 1]);
      if (h < 15 || h < 3 * -endRate) tLand = tEnd + h / -endRate;
      notes.push(tLand != null ? "The log stops just before landing, so the landing time is worked out from the last descent rate." : "The log stops while the rocket is still coming down.");
    } else for (let i = ia + 1; i < tb.length; i++) if (agl[i] <= final + 3) { tLand = tb[i]; break; }
    // The touchdown jolt, if the accelerometer caught one near there, marks landing better than the
    // barometer settling (within a few metres of the ground well before it lands).
    if (tLand != null && !derivedAcc) {
      let best = 0, bi = -1;
      for (let i = 0; i < ti.length; i++) {
        if (ti[i] < Math.max(tApo + 5, tLand - 4) || ti[i] > tLand + 6) continue;
        const m = Math.abs(magT[i] - G);
        if (m > best) { best = m; bi = i; }
      }
      if (best > 3 * G) tLand = ti[bi];
    }
    t1 = (tLand ?? tLandGuess ?? tb[tb.length - 1]) + 5;
    [tb, agl, vz] = cut(tb, [tb, agl, vz]);
    [ti, ax, ay, az, gx, gy, gz, magT] = cut(ti, [ti, ax, ay, az, gx, gy, gz, magT]);
    {
      const cutS = Math.max(0, t0 - logSpan[0]) + Math.max(0, logSpan[1] - t1);
      if (cutS > 1) notes.push(`Trimmed to 5 s before launch through 5 s after landing (${cutS >= 120 ? (cutS / 60).toFixed(0) + " min" : cutS.toFixed(0) + " s"} of log left out).`);
    }
    const descT = [], descA = [];
    for (let i = 0; i < tb.length; i++) if (tb[i] > tApo + 5 && tb[i] < (tLand ?? tb[tb.length - 1]) - 3) { descT.push(tb[i]); descA.push(agl[i]); }
    const descentRate = descT.length > 10 ? linFit(descT, descA) : null;

    // Main parachute (dual deployment): from the log, else from the descent slowing down for good. With an
    // accelerometer, its opening jolt near there is the better time.
    let mainFrom = tMain != null ? "log" : null;
    if (tMain == null) { tMain = findMain(tb, agl, tApo, tLand ?? tEnd); if (tMain != null) mainFrom = "data"; }
    if (tMain != null && !derivedAcc) {
      let best = 4 * G, bi = -1;
      for (let i = 0; i < ti.length; i++) if (Math.abs(ti[i] - tMain) < (mainFrom === "log" ? 1.5 : 3)) { const m = Math.abs(magT[i] - G); if (m > best) { best = m; bi = i; } }
      if (bi >= 0) tMain = ti[bi];
    }
    // A charge can fire after its parachute is already out: a backup altimeter's does. What the rocket did
    // counts, so then the time is the jolt of the real opening.
    let late = false;
    if (!derivedAcc) {
      const real = iej ?? ish, d = events.find((e) => /^drogue/i.test(e.event) && e.t > tLaunch);
      if (d && real != null && az[ish] < -3 * G && d.t > ti[ish] + 0.5) { d.t = ti[real]; late = true; }
      const slows = mainFrom === "log" ? findMain(tb, agl, tApo, tLand ?? tEnd) : null;
      if (slows != null && slows < tMain - 1) {
        let best = 4 * G, bi = -1;
        for (let i = 0; i < ti.length; i++) if (Math.abs(ti[i] - slows) < 3 && ti[i] < tMain - 1) { const m = Math.abs(magT[i] - G); if (m > best) { best = m; bi = i; } }
        if (bi >= 0) {
          tMain = ti[bi]; late = true;
          for (const e of events) if (/^main/i.test(e.event)) e.t = tMain;
        }
      }
    }
    if (tMain != null && !(tMain > tApo + 1 && tMain < (tLand ?? tEnd))) tMain = mainFrom = null;
    if (late) notes.push("The log's charges fired after the parachutes were already out, as a backup altimeter's do. The parachutes are timed from the jolts of them opening.");
    else if (mainFrom) notes.push(mainFrom === "log" ? "Drogue and main parachutes, at the times in the log." : "The descent slows down partway, so it is shown with a drogue and a main parachute. The times can be changed under Events.");
    // Without an accelerometer the first chute's time comes from the log, if it says.
    const tFirst = ish == null && saidDrogue != null ? saidDrogue : null;
    const derived = [{ t: tLaunch, event: "launch", source: "data" }];
    if (tBurn != null) derived.push({ t: tBurn, event: "burnout", source: "data" });
    derived.push({ t: tApo, event: "apogee", source: "data", value: apo });
    if (iej != null) derived.push({ t: ti[iej], event: "ejection", source: "data", value: magT[iej] });
    if (ish != null) derived.push({ t: ti[ish], event: "shock", source: "data", value: az[ish] });
    if (burn2) derived.push({ t: burn2[0], event: "ignition 2", source: "data" }, { t: burn2[1], event: "burnout 2", source: "data" }, { t: tStage, event: "staging", source: "data" });
    if (tFirst != null) derived.push({ t: tFirst, event: "shock", source: "data" });
    if (tMain != null) derived.push({ t: tMain, event: "main", source: "data" });
    if (tLand != null) derived.push({ t: tLand, event: "landing", source: "data" });

    // Attitude from the gyro, starting from gravity on the pad.
    const att = {};
    if (hasGyro) {
      const pad = [];
      for (let i = 0; i < ti.length; i++) if (ti[i] >= tLaunch - 2 && ti[i] <= tLaunch - 0.2) pad.push(i);
      const gb = [0, 0, 0], bias = [0, 0, 0];
      for (const i of pad) { gb[0] += ax[i]; gb[1] += ay[i]; gb[2] += az[i]; bias[0] += gx[i]; bias[1] += gy[i]; bias[2] += gz[i]; }
      for (let c = 0; c < 3; c++) { gb[c] /= pad.length || 1; bias[c] /= pad.length || 1; }
      // A few samples are enough for the starting direction (gravity); fewer than 10 make the gyro
      // bias rougher, so the attitude may drift more.
      if (pad.length < 3 || Math.hypot(...gb) < 0.5 * G) {
        hasGyro = false;
        notes.push("Gyro not used: not enough data on the pad to start from.");
      } else {
        if (pad.length < 10) notes.push(`Only ${pad.length} samples on the pad to start the gyro from, so the attitude may drift more than usual.`);
        const q0 = qFromTo(gb, [0, 0, 1]);
        const bx = gx.map((v) => v - bias[0]), by = gy.map((v) => v - bias[1]), bz = gz.map((v) => v - bias[2]);
        const q = integrateAttitude(ti, bx, by, bz, q0, pad[pad.length - 1]);
        const D = 180 / Math.PI, n = ti.length;
        att.q = q;
        att.tilt = new Float32Array(n); att.spin = new Float32Array(n); att.rate = new Float32Array(n);
        for (let i = 0; i < n; i++) {
          const x = q[4 * i + 1], y = q[4 * i + 2];
          att.tilt[i] = Math.acos(Math.max(-1, Math.min(1, 1 - 2 * (x * x + y * y)))) * D;
          att.spin[i] = bz[i] * D;
          att.rate[i] = Math.hypot(bx[i], by[i], bz[i]) * D;
        }
        att.bias = bias.map((v) => +(v * D).toFixed(3));
        att.padTilt = Math.acos(Math.max(-1, Math.min(1, gb[2] / Math.hypot(...gb)))) * D;
      }
    }

    const clip = meta.accel_clip_mps2 ?? null;
    const imuHz = medianRate(ti), baroHz = medianRate(tb);
    let gaps = 0, boostN = 0, clipped = 0, maxAx = -Infinity, maxMag = -Infinity, maxSpin = 0;
    for (let i = 0; i < ti.length; i++) {
      if (i && ti[i] >= tLaunch && ti[i] - ti[i - 1] > 2 / imuHz) gaps++;
      if (ti[i] >= tLaunch && ti[i] <= (tBurn ?? tLaunch + 2)) boostN++;
      if (ti[i] >= tLaunch - 0.5) { maxAx = Math.max(maxAx, az[i]); maxMag = Math.max(maxMag, magT[i]); }
      if (clip && Math.max(Math.abs(ax[i]), Math.abs(ay[i]), Math.abs(az[i])) >= clip - 0.05) clipped++;
      if (hasGyro && ti[i] >= tLaunch) maxSpin = Math.max(maxSpin, Math.abs(att.spin[i]));
    }
    let maxVz = -Infinity;
    for (const v of vz) if (v > maxVz) maxVz = v;
    const stats = {
      ground_alt_m: ground, apogee_agl_m: apo, t_apogee: tApo, max_axial_mps2: maxAx, max_mag_mps2: maxMag, max_vz_mps: maxVz,
      descent_rate_mps: descentRate, boost_s: tBurn != null ? tBurn - tLaunch : null, boost_imu_samples: boostN,
      imu_hz: imuHz, baro_hz: baroHz, imu_gaps: gaps, clipped_samples: clipped,
      t_shock: ish != null ? ti[ish] : tFirst, t_main: tMain, t_burn2: burn2, t_stage: tStage, shock_mps2: ish != null ? az[ish] : null, t_landing: tLand,
      t_ejection: iej != null ? ti[iej] : null,
    };
    if (hasGyro) { stats.max_spin_dps = maxSpin; stats.gyro_bias_dps = att.bias; stats.pad_tilt_deg = att.padTilt; }

    notes.unshift(`From ${[...new Set(cfg.tables.map((T) => T.name))].join(", ")}.`);
    if (!hasGyro) notes.push("No gyro, so the rocket's angle and its sideways drift in the 3D view are estimates: a near-vertical launch, tipping over at apogee.");

    const rel = (t) => Float64Array.from(t, (v) => v - tLaunch), f32 = (a) => Float32Array.from(a);
    const bundle = {
      id: "upload", title: cfg.title || meta.title || "Your flight",
      subtitle: meta.subtitle || `${Math.round(imuHz)} Hz ${derivedAcc ? "altitude-derived accel" : "IMU"}, ${Math.round(baroHz)} Hz altitude`,
      notes: (meta.notes || []).concat(notes), rocket: meta.rocket || DEFAULT_ROCKET, rocket_note: meta.rocket_note || "",
      t_launch_abs: tLaunch, clip_mps2: clip, vz_window_s: vzWin, has_gyro: hasGyro, derived_acc: derivedAcc, stats,
      validation: validate(meta.expected || {}, stats, tLaunch, tBurn, events),
      imu: { t: rel(ti), ax: f32(ax), ay: f32(ay), az: f32(az), mag: f32(magT) },
      baro: { t: rel(tb), agl: f32(agl), vz: f32(vz) },
      status: null,
      events: events.concat(derived).map((e) => Object.assign({}, e, { t: e.t - tLaunch })),
    };
    if (cfg.tab) {
      const S = stream(cfg, cfg.tab.file, [cfg.tab.col], null, [t0, t1]), k = cfg.tab.unit === "rad" ? 180 / Math.PI : 1;
      const a = lowerBound(S.t, t0), b = upperBound(S.t, t1);
      if (b - a > 1) bundle.tab = { t: rel(S.t.slice(a, b)), deg: f32(S.col(cfg.tab.col).slice(a, b).map((v) => v * k)) };
    }
    if (hasGyro) {
      const D = 180 / Math.PI;
      Object.assign(bundle.imu, { gx: f32(gx.map((v) => v * D)), gy: f32(gy.map((v) => v * D)), gz: f32(gz.map((v) => v * D)), q: att.q, tilt: att.tilt, spin: att.spin, rate: att.rate });
    }
    if (cfg.state) {
      const S = stream(cfg, cfg.state.file, [cfg.state.col], null, [tLaunch - 30, tLaunch + 600]);
      const T = cfg.tables[cfg.state.file], aglCol = T.head.findIndex((h) => role(h)?.r === "alt");
      if (words) {
        const n = words.map((w) => phase(w.w));
        if (n.some((v) => v != null)) bundle.status = { t: Float64Array.from(words, (w) => w.t - tLaunch), state: Float32Array.from(n, (v, i) => v ?? (n.slice(0, i).reverse().find((x) => x != null) ?? 1)), agl: new Float32Array(n.length).fill(NaN) };
      } else bundle.status = { t: rel(S.t), state: f32(S.col(cfg.state.col)), agl: aglCol >= 0 ? f32(S.rows.map((i) => T.cols[aglCol][i])) : new Float32Array(S.t.length).fill(NaN) };
      if (bundle.status && !words) for (const k of ["batt_v", "cont"]) { const j = T.head.indexOf(k); if (j >= 0) bundle.status[k] = f32(S.rows.map((i) => T.cols[j][i])); }
    }
    return bundle;
  }

  const DEFAULT_ROCKET = { name: "Generic model rocket", diameter_mm: 24.8, length_mm: 405, nose_mm: 85, payload_mm: 100,
    coupler_mm: 4, fins: 4, fin_root_mm: 56, fin_tip_mm: 26, fin_span_mm: 28, fin_sweep_mm: 26 };

  // Flight states written as words ("BOOST", "MAIN_DESCENT"): [{ t, w }] per row, or null for numbers.
  function stateWords(cfg) {
    const S = cfg.state, T = S && cfg.tables[S.file], str = T && T.str[S.col];
    if (!str) return null;
    const tc = cfg.time[S.file], out = [];
    for (let i = 0; i < T.n; i++) { const t = T.cols[tc.col][i] * TIME_UNITS[tc.unit]; if (Number.isFinite(t) && str[i]) out.push({ t, w: str[i], i }); }
    return out.length ? out.filter((o, k) => k === 0 || k === out.length - 1 || o.w !== out[k - 1].w) : null;
  }
  // Local straight-line fit of x over +/-h seconds (wider where the log is sparse).
  function smooth(t, x, h) {
    const w = slopeWin(t, h), k = localSlope(t, x, w);
    return Float64Array.from(t, (c, i) => {
      const a = lowerBound(t, c - w[i]), b = upperBound(t, c + w[i]);
      let s = 0, st = 0;
      for (let j = a; j < b; j++) { s += x[j]; st += t[j]; }
      return s / (b - a) + (Number.isFinite(k[i]) ? k[i] * (c - st / (b - a)) : 0);
    });
  }
  function readEvents(cfg) {
    const T = cfg.tables[cfg.events.file], tc = cfg.time[cfg.events.file], s = TIME_UNITS[tc.unit];
    const names = T.str[cfg.events.col] || [], vj = T.head.indexOf("value"), gj = T.head.indexOf("gate_driven");
    const out = [];
    for (let i = 0; i < T.n; i++) {
      const t = T.cols[tc.col][i], e = (names[i] || "").trim();
      if (!Number.isFinite(t) || !e) continue;
      out.push({ t: t * s, event: e, value: vj >= 0 && Number.isFinite(T.cols[vj][i]) ? T.cols[vj][i] : null,
        gate_driven: gj >= 0 && Number.isFinite(T.cols[gj][i]) ? T.cols[gj][i] : null });
    }
    return out;
  }
  function validate(expected, s, tLaunch, tBurn, events) {
    const fl = {};
    for (const e of events) if (!fl[e.event]) fl[e.event] = e;
    const got = { launch_t: tLaunch, burnout_t: tBurn, apogee_t: s.t_apogee, apogee_agl_m: s.apogee_agl_m, shock_t: s.t_shock,
      shock_mps2: s.shock_mps2, landing_t: s.t_landing, ground_alt_m: s.ground_alt_m, descent_rate_mps: s.descent_rate_mps,
      fl_launch_t: fl.launch?.t, fl_burnout_t: fl.burnout?.t, fl_apogee_t: fl.apogee?.t, fl_pyro_t: fl.pyro?.t, fl_landed_t: fl.landed?.t };
    return Object.entries(expected).map(([k, [lo, hi]]) => ({ check: k, value: got[k] ?? null, lo, hi, ok: got[k] != null && lo <= got[k] && got[k] <= hi }));
  }
  function argmax(a) { let b = 0; for (let i = 1; i < a.length; i++) if (a[i] > a[b]) b = i; return b; }
  function argmaxWindow(t, v, w) {
    const P = new Float64Array(v.length + 1);
    for (let i = 0; i < v.length; i++) P[i + 1] = P[i] + v[i];
    let best = 0, bv = -Infinity;
    for (let i = 0; i < v.length; i++) {
      const lo = lowerBound(t, t[i] - w / 2), hi = upperBound(t, t[i] + w / 2), m = (P[hi] - P[lo]) / Math.max(1, hi - lo);
      if (m > bv) { bv = m; best = i; }
    }
    return best;
  }
  function linFit(x, y) {
    const n = x.length; let sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (let i = 0; i < n; i++) { sx += x[i]; sy += y[i]; sxx += x[i] * x[i]; sxy += x[i] * y[i]; }
    return (n * sxy - sx * sy) / (n * sxx - sx * sx);
  }
  function resample(t, v, tt) { return Float64Array.from(tt, (x) => FV.interp(t, v, x)); }

  // ------------------------------------------------------------------ reading dropped files
  // FileList / File[] -> { tables, meta }. Folders dropped from Explorer arrive as files with paths.
  const LOG_EXT = /\.(csv|txt|tsv|log|dat|pf2|asc|prn)$/i;
  async function readFiles(files, onProgress) {
    const tables = [];
    let meta = null;
    // Known extensions; if there are none, whatever else was chosen, as altimeters use their own (.pf2).
    const other = /\.(ork|json|zip|png|jpe?g|gif|pdf|mp4|mov|xlsx?|docx?|exe|bin)$/i, known = files.filter((f) => LOG_EXT.test(f.name));
    const logs = known.length ? known : files.filter((f) => !other.test(f.name)), total = logs.reduce((s, f) => s + f.size, 0) || 1;
    let before = 0;
    for (const f of files) {
      if (/\.json$/i.test(f.name)) { try { meta = JSON.parse(await f.text()); } catch (e) { throw new Error(`${f.name}: not valid JSON (${e.message})`); } continue; }
      if (!logs.includes(f)) continue;
      if (f.size > 4e9) throw new Error(`${f.name} is ${(f.size / 1e9).toFixed(1)} GB; the limit is 4 GB.`);
      tables.push(await parseLines(fileLines(f, (b) => onProgress && onProgress((before + b) / total)), f.name));
      before += f.size;
    }
    if (!tables.length) throw new Error("No logs found. Burnout reads text logs, such as .csv and .txt.");
    // Known file roles first, so imu.csv / baro.csv / status.csv / events.csv stay in their roles.
    const order = ["imu", "baro", "status", "events"];
    tables.sort((a, b) => rank(a) - rank(b));
    function rank(T) { const i = order.indexOf(T.name.replace(/\.[^.]+$/, "").toLowerCase()); return i < 0 ? 9 : i; }
    return { tables, meta };
  }

  return { LOG_EXT, parseCSV, parseLines, guess, build, readFiles, role, TIME_UNITS, ACC_UNITS, GYRO_UNITS, ALT_UNITS, P_UNITS };
})();
