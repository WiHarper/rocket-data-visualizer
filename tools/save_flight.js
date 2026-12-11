// Save a flight log as a built-in flight, linkable as ?flight=<id> (not listed anywhere on the page).
// Runs the same importer as Load data (viewer/import.js), so the flight looks exactly as it does
// when the CSV is loaded in the browser.
//
//   node tools/save_flight.js <log.csv> <id> [--title "..."] [--rocket classic|delta|tabs] [--events events.json]
//
// --events: a JSON file of hand-set event times ({ "shock": 9.9, ... }, seconds on the log's detected
// timeline), the same as the Events panel; visitors can still change them on their own computer.
// Writes flights/<id>.js and adds <id> to flights/index.js.
"use strict";
const fs = require("fs"), path = require("path"), vm = require("vm");

const args = process.argv.slice(2), opt = {};
for (let i = 2; i < args.length; i += 2) opt[args[i].replace(/^--/, "")] = args[i + 1];
const [csv, id] = args;
if (!csv || !id || !/^[a-z0-9_-]+$/.test(id)) {
  console.error('usage: node tools/save_flight.js <log.csv> <id: a-z 0-9 _ -> [--title "..."] [--rocket classic|delta|tabs] [--events file.json]');
  process.exit(1);
}
const root = path.join(__dirname, "..");

// The importer needs only FV.G and FV.interp from the page.
const FV = { G: 9.80665 };
FV.idx = (t, x) => {
  let lo = 0, hi = t.length - 1;
  if (x <= t[0]) return 0;
  if (x >= t[hi]) return hi;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (t[m] <= x) lo = m; else hi = m; }
  return lo;
};
FV.interp = (t, v, x) => {
  const i = FV.idx(t, x);
  if (i >= t.length - 1 || x <= t[0]) return v[i];
  return v[i] + ((v[i + 1] - v[i]) * (x - t[i])) / (t[i + 1] - t[i]);
};
const ctx = { FV, window: {}, console, Float64Array, Float32Array, Array, Math, Number, String, Object, JSON, Error, Map, Set, isFinite, isNaN, TextDecoder };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(root, "viewer/import.js"), "utf8"), ctx);

(async () => {
  const name = path.basename(csv);
  const T = await FV.Import.parseCSV(fs.readFileSync(csv, "utf8"), name);
  const cfg = FV.Import.guess([T], null);
  const raw = FV.Import.build(cfg);
  raw.id = id;
  if (opt.title) raw.title = opt.title;
  if (opt.rocket) raw.rocket_model = opt.rocket;
  if (opt.events) raw.ev_override = JSON.parse(fs.readFileSync(opt.events, "utf8"));
  // Typed arrays as base64, as flights/*.js store them (FV.decode).
  const enc = (o) => {
    if (o instanceof Float32Array) return { f32: Buffer.from(o.buffer, o.byteOffset, o.byteLength).toString("base64") };
    if (o instanceof Float64Array) return { f64: Buffer.from(o.buffer, o.byteOffset, o.byteLength).toString("base64") };
    if (Array.isArray(o)) return o.map(enc);
    if (o && typeof o === "object") { const r = {}; for (const k in o) r[k] = enc(o[k]); return r; }
    return o;
  };
  const out = path.join(root, "flights", id + ".js");
  fs.writeFileSync(out, `window.FLIGHTS = window.FLIGHTS || {};\nFLIGHTS[${JSON.stringify(id)}] = ${JSON.stringify(enc(raw))};\n`);
  const idx = path.join(root, "flights", "index.js");
  const list = JSON.parse(fs.readFileSync(idx, "utf8").match(/FLIGHT_LIST = (\[.*?\])/)[1]);
  if (!list.includes(id)) list.push(id);
  fs.writeFileSync(idx, `window.FLIGHT_LIST = ${JSON.stringify(list)};\n`);
  console.log(`${out}: ${raw.title}, ${(fs.statSync(out).size / 1e3).toFixed(0)} kB. Link: ?flight=${id}`);
})().catch((e) => { console.error(e.message); process.exit(1); });
