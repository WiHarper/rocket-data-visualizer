"""Convert the old L1 flight computer log (FLIGHT.CSV) into the flightviz CSV format.

    python prep/import_l1.py <FLIGHT.CSV> <out_dir> [--replay <replay.exe>] [--from 900 --to 1000]

- Uses the last time segment (the log's clock reset 3 times; the flight is in the 4th).
- Drops the 1567.78 m baro glitch on the first row after each reset.
- IMU: body z (nose) = old Accel_Y; body x = Accel_Z, body y = Accel_X (right-handed). No gyro.
- GPS columns are ignored on purpose.
- If replay.exe (the TinyFC flight-logic PC test) is given or found, it is run on the log and its
  nominal trace becomes status.csv (state + smoothed AGL) and events.csv (what the flight logic decided).
"""
import argparse
import csv
import json
import re
import subprocess
import tempfile
from pathlib import Path

import numpy as np

DEFAULT_REPLAY = Path.home() / "Documents/KiCad/10.0/projects/TinyFC V2/firmware/test/build/replay.exe"
STATE_EVENT = {1: "pad_ready", 2: "launch", 3: "burnout", 4: "apogee", 5: "landed", 6: "safe"}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("log")
    ap.add_argument("out")
    ap.add_argument("--replay", default=str(DEFAULT_REPLAY))
    ap.add_argument("--from", dest="t_from", type=float, default=900.0)
    ap.add_argument("--to", dest="t_to", type=float, default=1000.0)
    a = ap.parse_args()

    with open(a.log, newline="") as f:
        r = csv.reader(f)
        head = [h.strip() for h in next(r)]
        rows = np.array([[float(x) for x in row] for row in r if len(row) == len(head)])
    C = {h: i for i, h in enumerate(head)}
    t = rows[:, C["Time_ms"]]
    resets = np.flatnonzero(np.diff(t) < 0)
    seg = rows[resets[-1] + 1:] if len(resets) else rows
    # Glitch: first sample after power-on reads 1567.78 m before the first real conversion.
    baro = seg[:, C["Baro_Alt_m"]]
    bad = np.zeros(len(seg), bool)
    bad[0] = abs(baro[0] - np.median(baro[1:50])) > 200
    seg = seg[~bad]
    ts = seg[:, C["Time_ms"]] / 1000.0
    w = (ts >= a.t_from) & (ts <= a.t_to)
    S, ts = seg[w], ts[w]
    print(f"segment {len(resets) + 1}: dropped {bad.sum()} glitch row(s); kept {len(S)} rows {ts[0]:.2f}..{ts[-1]:.2f} s")

    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    with open(out / "imu.csv", "w", newline="") as f:
        wr = csv.writer(f)
        wr.writerow(["t_s", "ax", "ay", "az"])
        for row, tt in zip(S, ts):
            wr.writerow([f"{tt:.6f}", f"{row[C['Accel_Z']]:.2f}", f"{row[C['Accel_X']]:.2f}", f"{row[C['Accel_Y']]:.2f}"])
    with open(out / "baro.csv", "w", newline="") as f:
        wr = csv.writer(f)
        wr.writerow(["t_s", "alt_m", "temp_c"])
        for row, tt in zip(S, ts):
            wr.writerow([f"{tt:.6f}", f"{row[C['Baro_Alt_m']]:.2f}", f"{row[C['Temp_C']]:.2f}"])

    replay = Path(a.replay)
    if replay.exists():
        flight_logic(replay, a.log, out, a.t_from, a.t_to)
    else:
        print(f"replay.exe not found at {replay}: no status.csv / events.csv")

    meta_path = out / "meta.json"
    if not meta_path.exists():
        meta_path.write_text(json.dumps(META, indent=2))
    print(f"wrote {out}")


def flight_logic(replay, log, out, t_from, t_to):
    with tempfile.TemporaryDirectory() as td:
        p = subprocess.run([str(replay), str(log), td], capture_output=True, text=True)
        line = next((l for l in p.stdout.splitlines() if l.startswith("[01_nominal]")), "")
        tr = np.genfromtxt(Path(td) / "01_nominal.csv", delimiter=",", names=True)
    # "[01_nominal] launch 929.78  burnout 931.45  apogee 941.15 (514.2 m)  landed 979.51  pyro 1 @941.15/50ms"
    times = {k: float(v) for k, v in re.findall(r"(launch|burnout|apogee|landed) (\d+\.\d+)", line)}
    pyro = re.findall(r"@(\d+\.\d+)/(\d+)ms", line)
    print("replay:", line.strip())
    ev = []
    st = tr["state"].astype(int)
    for i in np.flatnonzero(np.diff(st) != 0) + 1:
        name = STATE_EVENT.get(st[i])
        if name:
            # The replay summary gives the flight logic's own (backdated) times; the trace is every 2nd sample.
            key = {"launch": "launch", "burnout": "burnout", "apogee": "apogee", "landed": "landed"}.get(name)
            ev.append((times.get(key, tr["t_s"][i]), name, "", ""))
    for tp, ms in pyro:
        # The replay is a simulation: nothing was driven on the real flight. Logged as "would have fired".
        ev.append((float(tp), "pyro", ms, 0))
    ev.sort()
    with open(out / "events.csv", "w", newline="") as f:
        wr = csv.writer(f)
        wr.writerow(["t_s", "event", "value", "gate_driven"])
        for e in ev:
            wr.writerow([f"{e[0]:.3f}", e[1], e[2], e[3]])
    m = (tr["t_s"] >= t_from) & (tr["t_s"] <= t_to)
    with open(out / "status.csv", "w", newline="") as f:
        wr = csv.writer(f)
        wr.writerow(["t_s", "state", "alt_agl_m"])
        for t, s, agl in zip(tr["t_s"][m], st[m], tr["alt_agl_smoothed"][m]):
            wr.writerow([f"{t:.3f}", s, f"{agl:.2f}"])


META = {
    "id": "l1",
    "title": "L1 flight, March 2026",
    "subtitle": "Old flight computer, 20 Hz, accel clipped at 4 g, no gyro",
    "rocket_note": "L1 rocket not modelled: drawn with Cosmic Cargo proportions, upright (no gyro, so no attitude).",
    "accel_clip_mps2": 39.18,
    "vz_window_s": 0.5,
    "notes": [
        "Altitude: barometer (pressure altitude) minus the pad mean.",
        "Vertical speed: derived, a straight-line fit to baro AGL over +/-0.5 s (20 Hz, noisy under the drogue).",
        "Accel: rocket axis = old Accel_Y. Clipped at +/-39.18 m/s2 (4 g) during the 1.6 s boost.",
        "About one sample per second is missing (the logger stalled on its 1 Hz GPS read): ~19 Hz effective.",
        "Flight-logic states and events: TinyFC flight logic replayed on this log on the PC (replay.exe). Pyro: would have fired, nothing was connected.",
        "No gyro: attitude unknown, rocket drawn upright. GPS deliberately not used.",
    ],
    "expected": {
        "launch_t": [929.70, 929.90],
        "burnout_t": [931.30, 931.60],
        "apogee_t": [940.30, 940.45],
        "apogee_agl_m": [513.5, 515.5],
        "shock_t": [943.60, 943.80],
        "shock_mps2": [-36.5, -35.0],
        "landing_t": [973.0, 975.5],
        "ground_alt_m": [126.7, 127.1],
        "descent_rate_mps": [-17.0, -15.0],
        "fl_launch_t": [929.70, 929.90],
        "fl_burnout_t": [931.30, 931.60],
        "fl_apogee_t": [940.30, 941.60],
        "fl_pyro_t": [940.30, 941.60],
        "fl_landed_t": [974.0, 982.0],
    },
}

if __name__ == "__main__":
    main()
