"""Build a viewer bundle (flights/<name>.js) from a flight folder in the flightviz CSV format.

    python prep/build.py data/l1 [data/synthetic ...]     or     python prep/build.py data

Reads imu.csv, baro.csv and the optional status.csv, events.csv and meta.json (see README).
Derives AGL altitude, vertical speed (from the baro), axial and total acceleration, and, when
gyro columns exist, attitude by gyro integration. Finds launch, burnout, apogee, the largest
shock after apogee, and landing from the data, checks them against meta.json "expected", and
prints a report. Rewrites flights/index.js so the viewer lists every bundle in flights/.
"""
import base64
import csv
import json
import sys
from pathlib import Path

import numpy as np

G = 9.80665
ROOT = Path(__file__).resolve().parent.parent
FLIGHTS = ROOT / "flights"

STATE_NAMES = ["INIT", "PAD", "BOOST", "COAST", "DESCENT", "LANDED", "SAFE"]

# Generic model rocket (BT-50 tube); used when meta.json has no "rocket".
DEFAULT_ROCKET = {
    "name": "Generic model rocket",
    "diameter_mm": 24.8, "length_mm": 405, "nose_mm": 85, "payload_mm": 100,
    "coupler_mm": 4, "fins": 4, "fin_root_mm": 56, "fin_tip_mm": 26,
    "fin_span_mm": 28, "fin_sweep_mm": 26,
}


# ----------------------------------------------------------------------------- reading

def read_table(path):
    """CSV with a header row -> dict of float arrays (empty cells -> NaN)."""
    with open(path, newline="") as f:
        rows = list(csv.reader(f))
    head = [h.strip() for h in rows[0]]
    body = [r for r in rows[1:] if r and any(c.strip() for c in r)]
    out = {}
    for j, h in enumerate(head):
        col = []
        for r in body:
            c = r[j].strip() if j < len(r) else ""
            col.append(float(c) if c else np.nan)
        out[h] = np.array(col, dtype=float)
    return out


def read_events(path):
    with open(path, newline="") as f:
        rows = list(csv.DictReader(f))
    ev = []
    for r in rows:
        r = {k.strip(): (v or "").strip() for k, v in r.items()}
        ev.append({
            "t": float(r["t_s"]), "event": r["event"],
            "value": float(r["value"]) if r.get("value") else None,
            "gate_driven": int(r["gate_driven"]) if r.get("gate_driven") else None,
        })
    return ev


def isa_alt(p_pa):
    return 44330.77 * (1.0 - (p_pa / 101325.0) ** 0.190263)


# ----------------------------------------------------------------------------- maths

def runs(mask):
    """Start and end (inclusive) indices of runs of True."""
    d = np.diff(np.r_[0, mask.astype(int), 0])
    return np.flatnonzero(d == 1), np.flatnonzero(d == -1) - 1


def first_sustained(t, mask, hold_s, after=-np.inf):
    """Start time of the first run of `mask` lasting >= hold_s and >= 2 samples, starting after `after`."""
    for a, b in zip(*runs(mask & (t >= after))):
        if b > a and t[b] - t[a] >= hold_s - 1e-9:
            return t[a], a
    return None, None


def local_slope(t, x, h):
    """Slope of a straight-line fit over t +/- h around each sample (handles gaps and uneven t)."""
    tc = t - t.mean()
    c = lambda a: np.r_[0.0, np.cumsum(a)]
    S1, St, Stt, Sx, Stx = c(np.ones_like(tc)), c(tc), c(tc * tc), c(x), c(tc * x)
    lo = np.searchsorted(t, t - h, "left")
    hi = np.searchsorted(t, t + h, "right")
    n, st, stt = S1[hi] - S1[lo], St[hi] - St[lo], Stt[hi] - Stt[lo]
    sx, stx = Sx[hi] - Sx[lo], Stx[hi] - Stx[lo]
    den = n * stt - st * st
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.where(den > 0, (n * stx - st * sx) / den, np.nan)


def qmul(a, b):
    w1, x1, y1, z1 = a
    w2, x2, y2, z2 = b
    return np.array([w1 * w2 - x1 * x2 - y1 * y2 - z1 * z2,
                     w1 * x2 + x1 * w2 + y1 * z2 - z1 * y2,
                     w1 * y2 - x1 * z2 + y1 * w2 + z1 * x2,
                     w1 * z2 + x1 * y2 - y1 * x2 + z1 * w2])


def q_from_to(u, v):
    """Shortest rotation taking unit vector u onto unit vector v."""
    u, v = u / np.linalg.norm(u), v / np.linalg.norm(v)
    w = 1.0 + float(np.dot(u, v))
    if w < 1e-8:
        return np.array([0.0, 1.0, 0.0, 0.0])
    q = np.r_[w, np.cross(u, v)]
    return q / np.linalg.norm(q)


def integrate_attitude(t, gyro, q0, i0):
    """Body-to-world quaternions; held at q0 before sample i0, gyro-integrated after it."""
    n = len(t)
    q = np.empty((n, 4))
    q[: i0 + 1] = q0
    cur = q0.copy()
    for k in range(i0, n - 1):
        w = 0.5 * (gyro[k] + gyro[k + 1])
        dt = t[k + 1] - t[k]
        ang = np.linalg.norm(w) * dt
        if ang > 1e-12:
            ax = w / np.linalg.norm(w)
            dq = np.r_[np.cos(ang / 2), ax * np.sin(ang / 2)]
            cur = qmul(cur, dq)
            cur /= np.linalg.norm(cur)
        q[k + 1] = cur
    return q


def body_z_up(q):
    """World z-component of the body z axis (cosine of tilt from vertical)."""
    w, x, y, z = q.T
    return 1 - 2 * (x * x + y * y)


# ----------------------------------------------------------------------------- build

def median_rate(t):
    d = np.diff(t)
    d = d[d > 0]
    return float(1.0 / np.median(d)) if len(d) else None


def build(folder):
    folder = Path(folder)
    meta = json.loads((folder / "meta.json").read_text()) if (folder / "meta.json").exists() else {}
    name = meta.get("id", folder.name)
    imu = read_table(folder / "imu.csv")
    baro = read_table(folder / "baro.csv")
    status = read_table(folder / "status.csv") if (folder / "status.csv").exists() else None
    events = read_events(folder / "events.csv") if (folder / "events.csv").exists() else []

    ti = imu["t_s"]
    acc = np.c_[imu["ax"], imu["ay"], imu["az"]]
    axial, mag = acc[:, 2], np.linalg.norm(acc, axis=1)
    has_gyro = all(k in imu and np.isfinite(imu[k]).any() for k in ("gx", "gy", "gz"))

    tb = baro["t_s"]
    if "alt_m" in baro and np.isfinite(baro["alt_m"]).all():
        alt = baro["alt_m"]
    else:
        alt = isa_alt(baro["pressure_pa"])

    # Launch: same rule as the flight logic (axial >= 3 g held 50 ms), backdated to the run start.
    t_launch, _ = first_sustained(ti, axial >= 3 * G, 0.05)
    if t_launch is None:
        t_launch = next((e["t"] for e in events if e["event"] == "launch"), None)
    if t_launch is None:
        raise SystemExit(f"{folder}: no launch found in accel or events")

    # Ground: mean baro over the last few seconds before launch (the flight computer keeps 2 s of pad data).
    if "ground_alt_m" in meta:
        ground = float(meta["ground_alt_m"])
    else:
        m = (tb >= t_launch - 5.0) & (tb <= t_launch - 0.2)
        if m.sum() < 3:
            raise SystemExit(f"{folder}: fewer than 3 baro samples before launch for the ground reference")
        ground = float(alt[m].mean())
    agl = alt - ground
    vz_win = float(meta.get("vz_window_s", 0.25))
    vz = local_slope(tb, agl, vz_win)

    # Data-derived events.
    t_burn, _ = first_sustained(ti, axial < 0, 0.05, after=t_launch + 0.3)
    ia = int(np.argmax(agl))
    t_apo, apo = float(tb[ia]), float(agl[ia])
    w = (ti >= t_apo - 3) & (ti <= t_apo + 15)
    ish = np.flatnonzero(w)[np.argmin(axial[w])] if w.any() else None
    final = float(np.median(agl[tb >= tb[-1] - 5]))
    after = np.flatnonzero((tb > t_apo) & (agl <= final + 3.0))
    t_land = float(tb[after[0]]) if len(after) else None
    desc = (tb > t_apo + 5) & (tb < (t_land if t_land else tb[-1]) - 3)
    descent_rate = float(np.polyfit(tb[desc], agl[desc], 1)[0]) if desc.sum() > 10 else None

    derived_events = [{"t": t_launch, "event": "launch", "source": "data"}]
    if t_burn is not None:
        derived_events.append({"t": t_burn, "event": "burnout", "source": "data"})
    derived_events.append({"t": t_apo, "event": "apogee", "source": "data", "value": apo})
    if ish is not None:
        derived_events.append({"t": float(ti[ish]), "event": "shock", "source": "data", "value": float(axial[ish])})
    if t_land is not None:
        derived_events.append({"t": t_land, "event": "landing", "source": "data"})
    for e in events:
        e["source"] = "flight logic"

    # Attitude.
    att = {}
    if has_gyro:
        gyro = np.c_[imu["gx"], imu["gy"], imu["gz"]]
        pad = (ti >= t_launch - 2.0) & (ti <= t_launch - 0.2)
        if pad.sum() < 10:
            raise SystemExit(f"{folder}: not enough IMU pad samples for the initial attitude")
        bias = gyro[pad].mean(axis=0)
        g_body = acc[pad].mean(axis=0)
        q0 = q_from_to(g_body, np.array([0.0, 0.0, 1.0]))
        i0 = int(np.flatnonzero(pad)[-1])
        q = integrate_attitude(ti, gyro - bias, q0, i0)
        tilt = np.degrees(np.arccos(np.clip(body_z_up(q), -1, 1)))
        att = {"q": q, "tilt": tilt, "spin": np.degrees(gyro[:, 2] - bias[2]),
               "rate": np.degrees(np.linalg.norm(gyro - bias, axis=1)),
               "bias_dps": np.degrees(bias).round(3).tolist(),
               "pad_tilt_deg": float(np.degrees(np.arccos(np.clip(g_body[2] / np.linalg.norm(g_body), -1, 1))))}

    clip = meta.get("accel_clip_mps2")
    burn = (ti >= t_launch) & (ti <= (t_burn if t_burn else t_launch + 2))
    stats = {
        "ground_alt_m": ground, "apogee_agl_m": apo, "t_apogee": t_apo,
        "max_axial_mps2": float(axial[ti >= t_launch - 0.5].max()),
        "max_mag_mps2": float(mag[ti >= t_launch - 0.5].max()),
        "max_vz_mps": float(np.nanmax(vz)),
        "descent_rate_mps": descent_rate,
        "boost_s": (t_burn - t_launch) if t_burn else None,
        "boost_imu_samples": int(burn.sum()),
        "imu_hz": median_rate(ti), "baro_hz": median_rate(tb),
        "imu_gaps": int((np.diff(ti[ti >= t_launch]) > 2.0 / median_rate(ti)).sum()),
        "clipped_samples": int((np.abs(acc) >= clip - 0.05).any(axis=1).sum()) if clip else 0,
        "t_shock": float(ti[ish]) if ish is not None else None,
        "shock_mps2": float(axial[ish]) if ish is not None else None,
        "t_landing": t_land,
    }
    if has_gyro:
        stats["max_spin_dps"] = float(np.abs(att["spin"][ti >= t_launch]).max())
        stats["gyro_bias_dps"] = att["bias_dps"]
        stats["pad_tilt_deg"] = att["pad_tilt_deg"]

    validation = validate(meta.get("expected", {}), stats, t_launch, t_burn, events)

    # Bundle: times relative to launch (T+), so float32 is precise to ~10 us.
    rel = lambda t: (np.asarray(t, float) - t_launch)
    bundle = {
        "id": name,
        "title": meta.get("title", name),
        "subtitle": meta.get("subtitle", ""),
        "notes": meta.get("notes", []),
        "rocket": meta.get("rocket") or DEFAULT_ROCKET,
        "rocket_note": meta.get("rocket_note", ""),
        "t_launch_abs": t_launch,
        "clip_mps2": clip,
        "vz_window_s": vz_win,
        "has_gyro": has_gyro,
        "stats": stats,
        "validation": validation,
        "imu": {"t": f64(rel(ti)), "ax": f32(acc[:, 0]), "ay": f32(acc[:, 1]), "az": f32(acc[:, 2]),
                "mag": f32(mag)},
        "baro": {"t": f64(rel(tb)), "agl": f32(agl), "vz": f32(vz)},
        "status": None,
        "events": [dict(e, t=e["t"] - t_launch) for e in events + derived_events],
    }
    if has_gyro:
        bundle["imu"].update({"gx": f32(np.degrees(imu["gx"])), "gy": f32(np.degrees(imu["gy"])),
                              "gz": f32(np.degrees(imu["gz"])), "q": f32(att["q"].ravel()),
                              "tilt": f32(att["tilt"]), "spin": f32(att["spin"]), "rate": f32(att["rate"])})
    if status is not None:
        bundle["status"] = {"t": f64(rel(status["t_s"])), "state": f32(status["state"]),
                            "agl": f32(status.get("alt_agl_m", np.full(len(status["t_s"]), np.nan)))}
        for k in ("batt_v", "cont"):
            if k in status:
                bundle["status"][k] = f32(status[k])

    FLIGHTS.mkdir(exist_ok=True)
    out = FLIGHTS / f"{name}.js"
    out.write_text("window.FLIGHTS = window.FLIGHTS || {};\nFLIGHTS[" + json.dumps(name) + "] = "
                   + json.dumps(bundle, separators=(",", ":")) + ";\n", encoding="utf-8")
    report(name, folder, stats, t_launch, t_burn, events, validation, out)
    return validation


def f32(a):
    return {"f32": base64.b64encode(np.asarray(a, "<f4").tobytes()).decode()}


def f64(a):
    return {"f64": base64.b64encode(np.asarray(a, "<f8").tobytes()).decode()}


# ----------------------------------------------------------------------------- checks

def validate(expected, s, t_launch, t_burn, events):
    """Compare derived values with meta.json "expected": {"key": [lo, hi], ...}."""
    fl = {}
    for e in events:
        fl.setdefault(e["event"], e)
    got = {
        "launch_t": t_launch, "burnout_t": t_burn, "apogee_t": s["t_apogee"],
        "apogee_agl_m": s["apogee_agl_m"], "shock_t": s["t_shock"], "shock_mps2": s["shock_mps2"],
        "landing_t": s["t_landing"], "ground_alt_m": s["ground_alt_m"],
        "descent_rate_mps": s["descent_rate_mps"],
        "fl_launch_t": fl.get("launch", {}).get("t"), "fl_burnout_t": fl.get("burnout", {}).get("t"),
        "fl_apogee_t": fl.get("apogee", {}).get("t"), "fl_pyro_t": fl.get("pyro", {}).get("t"),
        "fl_landed_t": fl.get("landed", {}).get("t"),
    }
    rows = []
    for key, (lo, hi) in expected.items():
        v = got.get(key)
        rows.append({"check": key, "value": v, "lo": lo, "hi": hi,
                     "ok": bool(v is not None and lo <= v <= hi)})
    return rows


def report(name, folder, s, t_launch, t_burn, events, validation, out):
    f = lambda v, d=2: "-" if v is None else f"{v:.{d}f}"
    print(f"\n=== {name}  ({folder})")
    print(f"  rates: IMU {f(s['imu_hz'], 0)} Hz, baro {f(s['baro_hz'], 0)} Hz; IMU gaps {s['imu_gaps']}; "
          f"boost samples {s['boost_imu_samples']}; clipped {s['clipped_samples']}")
    print(f"  ground {f(s['ground_alt_m'])} m | launch {f(t_launch, 3)} | burnout {f(t_burn, 3)} | "
          f"apogee {f(s['apogee_agl_m'], 1)} m AGL @ {f(s['t_apogee'], 3)} | shock {f(s['shock_mps2'], 1)} m/s2 @ "
          f"{f(s['t_shock'], 3)} | landing {f(s['t_landing'], 2)} | descent {f(s['descent_rate_mps'])} m/s")
    print(f"  max axial {f(s['max_axial_mps2'] / G)} g, max |a| {f(s['max_mag_mps2'] / G)} g, "
          f"max vz {f(s['max_vz_mps'], 1)} m/s (derived)" +
          (f", max spin {f(s['max_spin_dps'], 0)} dps, gyro bias {s['gyro_bias_dps']} dps" if "max_spin_dps" in s else ""))
    if events:
        print("  flight logic: " + ", ".join(f"{e['event']} {e['t']:.3f}" + (f" ({e['value']:g} ms, gate {'driven' if e['gate_driven'] else 'not driven'})" if e["event"].startswith("pyro") else "") for e in events))
    for r in validation:
        print(f"  [{'PASS' if r['ok'] else 'FAIL'}] {r['check']:18s} {f(r['value'], 3):>10s}  in [{r['lo']}, {r['hi']}]")
    print(f"  -> {out.relative_to(ROOT)} ({out.stat().st_size / 1e6:.1f} MB)")


def write_index():
    names = sorted(p.stem for p in FLIGHTS.glob("*.js") if p.stem != "index")
    (FLIGHTS / "index.js").write_text("window.FLIGHT_LIST = " + json.dumps(names) + ";\n", encoding="utf-8")


if __name__ == "__main__":
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    folders = []
    for a in map(Path, sys.argv[1:]):
        # A parent folder (e.g. data/) means every subfolder holding an imu.csv.
        folders += [a] if (a / "imu.csv").exists() else sorted(p.parent for p in a.glob("*/imu.csv"))
    results = [build(a) for a in folders]
    write_index()
    bad = sum(not r["ok"] for v in results for r in v)
    print(f"\n{sum(len(v) for v in results)} checks, {bad} failed")
    sys.exit(1 if bad else 0)
