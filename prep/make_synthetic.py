"""Generate a synthetic TinyFC flight on an Estes Cosmic Cargo (C6-5), in the flightviz CSV format.

    python prep/make_synthetic.py <out_dir> [--replay <replay.exe>] [--seed 7]

Not real data. It exists so the gyro/attitude features can be built before TinyFC flies.
- Ascent: 6-DOF rigid body (thrust curve, drag, normal force, weathercocking into a 3 m/s wind,
  fin-cant roll, small turbulence) launched off a 1 m rod tilted 4 deg.
- Ejection 1.0 s after apogee (a C6-5 delay chosen by the spec rule), 0.8 s tumble, then hanging under a 12" chute (~4.6 m/s) with a
  damped swing and slow spin; lands, falls over and lies still.
- Sensors as TinyFC logs them: IMU 960 Hz (120 Hz averaged for the 2 s pre-trigger), +/-32 g and
  +/-4000 dps int16 quantisation, noise, bias, motor vibration; BMP581 at 100 Hz with noise and
  a small static-port (dynamic pressure) error; status at 10 Hz.
- Flight-logic states/events: the real TinyFC flight logic, run on this data by replay.exe at
  100 Hz (accel averaged), if found. PYRO_ENABLED = 0, so pyro events say "gate not driven".
"""
import argparse
import csv
import json
import re
import subprocess
import tempfile
from pathlib import Path

import numpy as np

G = 9.80665
FS = 960.0
DEFAULT_REPLAY = Path.home() / "Documents/KiCad/10.0/projects/TinyFC V2/firmware/test/build/replay.exe"

# Estes C6 thrust curve (s, N), standard RASP points. Total impulse ~8.8 N s.
C6 = np.array([(0, 0), (0.031, 0.946), (0.092, 4.826), (0.139, 9.936), (0.192, 14.09), (0.209, 11.446),
               (0.231, 7.381), (0.248, 6.151), (0.292, 5.489), (0.37, 4.921), (0.475, 4.448), (0.671, 4.258),
               (0.702, 4.542), (0.723, 4.164), (0.85, 4.448), (1.063, 4.353), (1.211, 4.353), (1.242, 4.069),
               (1.303, 4.258), (1.468, 4.353), (1.656, 4.448), (1.821, 4.448), (1.834, 2.933), (1.847, 1.325),
               (1.86, 0)])
T_BURN = C6[-1, 0]

M_DRY = 0.068 + 0.013          # rocket + TinyFC + battery + empty motor case, kg
M_PROP = 0.0124
LEN, RAD = 0.424, 0.0124
AREA = np.pi * RAD ** 2
CD, CNA, MARGIN = 0.75, 10.0, 0.037     # drag coeff, normal-force slope /rad, CP behind CG (m)
RHO = 1.2
ROD = 0.9
T_LAUNCH_MCU = 61.234                   # MCU clock at first motion (s since power-on)


def qmul(a, b):
    w1, x1, y1, z1 = a
    w2, x2, y2, z2 = b
    return np.array([w1 * w2 - x1 * x2 - y1 * y2 - z1 * z2, w1 * x2 + x1 * w2 + y1 * z2 - z1 * y2,
                     w1 * y2 - x1 * z2 + y1 * w2 + z1 * x2, w1 * z2 + x1 * y2 - y1 * x2 + z1 * w2])


def qaxis(axis, ang):
    axis = np.asarray(axis, float) / np.linalg.norm(axis)
    return np.r_[np.cos(ang / 2), axis * np.sin(ang / 2)]


def rotm(q):
    w, x, y, z = q
    return np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
                     [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
                     [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)]])


def slerp(a, b, s):
    d = np.dot(a, b)
    if d < 0:
        b, d = -b, -d
    if d > 0.9995:
        q = a + s * (b - a)
        return q / np.linalg.norm(q)
    th = np.arccos(d)
    return (np.sin((1 - s) * th) * a + np.sin(s * th) * b) / np.sin(th)


def thrust(t):
    return float(np.interp(t, C6[:, 0], C6[:, 1], left=0, right=0))


IMP = float(np.sum(np.diff(C6[:, 0]) * (C6[1:, 1] + C6[:-1, 1]) / 2))
CUM = np.r_[0, np.cumsum(np.diff(C6[:, 0]) * (C6[1:, 1] + C6[:-1, 1]) / 2)]


def mass(t):
    return M_DRY + M_PROP * (1 - float(np.interp(t, C6[:, 0], CUM)) / IMP)


def simulate(rng):
    """Truth at 960 Hz from T-30 s to T+125 s: time, position, velocity, attitude quaternion, events."""
    t = np.arange(-30.0, 125.0, 1 / FS)
    n = len(t)
    pos, vel, q = np.zeros((n, 3)), np.zeros((n, 3)), np.zeros((n, 4))
    spikes = np.zeros((n, 3))            # extra body-frame specific force (shocks)

    # Pad: rod tilted 4 deg towards azimuth 60 deg; board heading on the rod arbitrary (37 deg).
    tilt_axis = np.array([-np.sin(np.radians(60)), np.cos(np.radians(60)), 0])
    q_pad = qmul(qaxis(tilt_axis, np.radians(4)), qaxis([0, 0, 1], np.radians(37)))
    wind = np.array([3.0 * np.cos(np.radians(200)), 3.0 * np.sin(np.radians(200)), 0.0])
    gust = np.zeros(3)

    i0 = int(np.searchsorted(t, 0.0))
    q[: i0 + 1] = q_pad
    p, v, qq, w = np.zeros(3), np.zeros(3), q_pad.copy(), np.zeros(3)
    on_rod, s_rod = True, 0.0
    t_ej = np.inf                       # set to apogee + 1.0 s once the climb stops
    turb = np.zeros(3)
    dt = 1 / FS
    k = i0
    ev = {}
    # ---- ascent, rigid body
    while t[k] < t_ej:
        tk = t[k] - 0.0
        m = mass(tk)
        I = np.array([m * LEN ** 2 / 12, m * LEN ** 2 / 12, 0.5 * m * RAD ** 2])
        R = rotm(qq)
        zb = R[:, 2]
        gust += (-gust / 2.0) * dt + 0.8 * np.sqrt(2 * dt / 2.0) * rng.standard_normal(3) * np.r_[1, 1, 0.3]
        vair = v - (wind + gust) * min(1.0, 0.3 + p[2] / 20)
        V = np.linalg.norm(vair)
        qd = 0.5 * RHO * V * V
        F = thrust(tk) * zb
        if V > 0.1:
            F += -qd * CD * AREA * vair / V
            vb = R.T @ (vair / V)
            fn_b = -qd * AREA * CNA * np.r_[vb[0], vb[1], 0.0]
            F += R @ fn_b
            tau = np.cross([0, 0, -MARGIN], fn_b)
            tau += -6.1e-5 * RHO * V * np.r_[w[0], w[1], 0] * 1.2
            tau[2] += 1.24e-7 * qd - 3.1e-7 * RHO * V * w[2]
        else:
            tau = np.zeros(3)
        turb += (-turb / 0.05) * dt + 4e-5 * np.sqrt(2 * dt / 0.05) * rng.standard_normal(3) * np.r_[1, 1, 0.05]
        tau = tau + turb * min(1.0, V / 30)
        a = F / m + np.r_[0, 0, -G]
        if on_rod:
            along = max(0.0, float(np.dot(a, zb)))
            a = along * zb
            v = np.dot(v, zb) * zb + a * dt
            p = p + v * dt
            s_rod = np.dot(p, zb)
            if s_rod >= ROD:
                on_rod = False
                ev["rod_exit"] = t[k]
        else:
            v = v + a * dt
            p = p + v * dt
            wd = (tau - np.cross(w, I * w)) / I
            w = w + wd * dt
            ang = np.linalg.norm(w) * dt
            if ang > 0:
                qq = qmul(qq, qaxis(w, ang))
                qq /= np.linalg.norm(qq)
        if not on_rod and v[2] < 0 and t_ej == np.inf:
            t_ej = t[k] + 1.0
        k += 1
        pos[k], vel[k], q[k] = p, v, qq
    k_ej = k
    ev["ejection"] = t[k_ej]
    ev["burnout"] = T_BURN

    # Ejection: body kicked backwards (-12 g for 8 ms), then chute-opening jerk at +0.8 s.
    shock = lambda kk, vec, dur: spikes.__setitem__(slice(kk, kk + int(dur * FS)), spikes[kk:kk + int(dur * FS)] + np.outer(np.exp(-np.arange(int(dur * FS)) / (dur * FS / 3)), vec))
    shock(k_ej, np.r_[1.5, -2.0, -12.0] * G, 0.012)

    # ---- tumble 0.8 s, then hang nose-up under the chute with a damped swing and slow spin
    w_t = np.r_[6.0, -4.5, 3.0]
    t_open = t[k_ej] + 0.8
    k_open = int(np.searchsorted(t, t_open))
    shock(k_open, np.r_[0.8, 1.0, 4.0] * G, 0.06)
    psi, ph, q_open = 0.0, rng.uniform(0, 2 * np.pi, 2), None
    land_k = None
    for k in range(k_ej + 1, n):
        tk = t[k]
        if tk < t_open:
            wt = w_t * np.exp(-(tk - t[k_ej]) / 0.6)
            qq = qmul(qq, qaxis(wt, np.linalg.norm(wt) * dt))
            v = v + (np.r_[0, 0, -G] - 0.02 * v * np.linalg.norm(v)) * dt
        else:
            s = tk - t_open
            if q_open is None:
                q_open = qq.copy()
            psi += 2 * np.pi * 0.3 * (1 + 0.3 * np.sin(0.2 * tk)) * dt
            amp = np.radians(6 + 24 * np.exp(-s / 3))
            thx = amp * np.sin(2 * np.pi * 0.9 * s + ph[0])
            thy = 0.7 * amp * np.sin(2 * np.pi * 0.85 * s + ph[1])
            qp = qmul(qaxis([0, 0, 1], psi), qmul(qaxis([1, 0, 0], thx), qaxis([0, 1, 0], thy)))
            if s < 0.6:
                qp = slerp(q_open, qp, 0.5 - 0.5 * np.cos(np.pi * s / 0.6))
            qq = qp
            target = np.r_[wind[0], wind[1], -4.6]
            v = v + (target - v) * min(1.0, dt / 0.4)
        p = p + v * dt
        if p[2] <= 0:
            land_k = k
            break
        pos[k], vel[k], q[k] = p, v, qq
    ev["landing"] = t[land_k]
    ev["apogee"] = t[int(np.argmax(pos[:, 2]))]
    # Landing: 15 g along world up for 25 ms, then falls over (88 deg) in 0.7 s with a small bounce.
    R = rotm(q[land_k - 1])
    shock(land_k, R.T @ np.r_[0.0, 0.0, 15.0 * G], 0.025)
    q_l = q[land_k - 1]
    fall_axis = np.cross([0, 0, 1], R[:, 2] + np.r_[0.3, 0.1, 0])
    q_lie = qmul(qaxis(fall_axis, np.radians(88)), q_l)
    for k in range(land_k, n):
        s = (t[k] - t[land_k]) / 0.7
        e = 1.0 if s >= 1 else (1 - np.cos(np.pi * s)) / 2
        if 1 <= s < 1.4:
            e = 1 - 0.04 * np.sin(np.pi * (s - 1) / 0.4)
        q[k] = slerp(q_l, q_lie, min(e, 1.0)) if e <= 1 else q_lie
        pos[k] = np.r_[p[0], p[1], 0.0]
        vel[k] = 0
    return t, pos, vel, q, spikes, ev, q_pad, land_k


def body_rates(t, q):
    """Body rates (rad/s) at each sample from consecutive quaternions (exact for integration)."""
    w = np.zeros((len(t), 3))
    qc = q * np.r_[1, -1, -1, -1]
    for k in range(len(t) - 1):
        d = qmul(qc[k], q[k + 1])
        if d[0] < 0:
            d = -d
        s = np.linalg.norm(d[1:])
        if s > 1e-12:
            w[k] = d[1:] / s * 2 * np.arctan2(s, d[0]) / (t[k + 1] - t[k])
    w[-1] = w[-2]
    return w


def sensors(rng, t, pos, vel, q, spikes, land_k):
    n = len(t)
    acc_w = np.gradient(vel, t, axis=0)
    acc_w[land_k - 2:land_k + 2] = 0      # the touchdown step is modelled by the landing shock instead
    acc_w += np.r_[0, 0, G]
    f = np.einsum("nji,nj->ni", np.array([rotm(x) for x in q]), acc_w) + spikes
    w = body_rates(t, q)

    # Motor vibration (scaled by thrust) and aero buffeting.
    th = np.array([thrust(x) for x in t]) / 14.09
    vib = np.zeros((n, 3))
    for fr, amp in ((187.0, 0.9), (263.0, 0.6), (411.0, 0.4)):
        vib += amp * G * np.sin(2 * np.pi * fr * t[:, None] * (1 + 0.01 * rng.standard_normal(3)) + rng.uniform(0, 6.3, 3))
    f += vib * th[:, None] * np.r_[0.6, 0.6, 1.0]
    speed = np.linalg.norm(vel, axis=1)
    f += rng.standard_normal((n, 3)) * (0.004 * speed)[:, None] * G
    w += rng.standard_normal((n, 3)) * np.radians(4.0) * th[:, None]

    # LSM6DSV32X: noise, bias, int16 at +/-32 g and +/-4000 dps, clipping.
    f += rng.standard_normal((n, 3)) * 150e-6 * G * np.sqrt(480) + np.r_[0.12, -0.08, 0.15]
    w += rng.standard_normal((n, 3)) * np.radians(2.8e-3 * np.sqrt(480)) + np.radians(np.r_[0.42, -0.27, 0.18])
    lsb_a, lsb_g = 32 * G / 32768, np.radians(4000) / 32768
    f = np.clip(np.round(f / lsb_a), -32768, 32767) * lsb_a
    w = np.clip(np.round(w / lsb_g), -32768, 32767) * lsb_g

    # BMP581 at 100 Hz: ISA pressure at 182 m MSL, QNH 1018 hPa, static-port error, ejection puff, noise.
    tb = np.arange(t[0], t[-1], 0.01)
    alt = np.interp(tb, t, pos[:, 2]) + 182.0
    p = 101800.0 * (1 - alt / 44330.77) ** (1 / 0.190263)
    qd = 0.5 * RHO * np.interp(tb, t, speed) ** 2
    p -= 0.02 * qd
    p += rng.standard_normal(len(tb)) * 1.2
    temp = 23.5 + 0.004 * (tb - tb[0]) + rng.standard_normal(len(tb)) * 0.01
    return f, w, tb, p, temp


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--replay", default=str(DEFAULT_REPLAY))
    ap.add_argument("--seed", type=int, default=7)
    a = ap.parse_args()
    rng = np.random.default_rng(a.seed)
    t, pos, vel, q, spikes, ev, q_pad, land_k = simulate(rng)
    k_ej = int(np.searchsorted(t, ev["ejection"]))
    p_ej = np.zeros(len(t))
    p_ej[k_ej:k_ej + 96] = 40.0           # ejection gas puff in the bay: +40 Pa for 0.1 s
    f, w, tb, p, temp = sensors(rng, t, pos, vel, q, spikes, land_k)
    p += np.interp(tb, t, p_ej)

    apo = pos[:, 2].max()
    print(f"truth: rod exit T+{ev['rod_exit']:.3f}  burnout T+{ev['burnout']:.2f}  apogee {apo:.1f} m at T+{ev['apogee']:.2f}"
          f"  ejection T+{ev['ejection']:.2f}  landing T+{ev['landing']:.2f}  max v {np.linalg.norm(vel, axis=1).max():.1f} m/s")

    mcu = t + T_LAUNCH_MCU
    mcub = tb + T_LAUNCH_MCU
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)

    # Logged window: 2 s pre-trigger at 120 Hz (mean of 8), then 960 Hz until trigger + 120 s.
    t_trig = 0.05
    pre = (t >= t_trig - 2.0) & (t < t_trig)
    ipre = np.flatnonzero(pre)
    ipre = ipre[: len(ipre) // 8 * 8].reshape(-1, 8)
    post = (t >= t_trig) & (t < t_trig + 120)
    with open(out / "imu.csv", "w", newline="") as fh:
        wr = csv.writer(fh)
        wr.writerow(["t_s", "ax", "ay", "az", "gx", "gy", "gz"])
        for blk in ipre:
            wr.writerow([f"{mcu[blk].mean():.6f}", *(f"{x:.4f}" for x in f[blk].mean(0)), *(f"{x:.5f}" for x in w[blk].mean(0))])
        for k in np.flatnonzero(post):
            wr.writerow([f"{mcu[k]:.6f}", *(f"{x:.4f}" for x in f[k]), *(f"{x:.5f}" for x in w[k])])
    bw = (tb >= t_trig - 2.0) & (tb < t_trig + 120)
    with open(out / "baro.csv", "w", newline="") as fh:
        wr = csv.writer(fh)
        wr.writerow(["t_s", "pressure_pa", "temp_c"])
        for k in np.flatnonzero(bw):
            wr.writerow([f"{mcub[k]:.6f}", f"{p[k]:.2f}", f"{temp[k]:.2f}"])

    replay = Path(a.replay)
    if replay.exists():
        run_flight_logic(replay, out, t, f, tb, mcub, p, t_trig)
    else:
        print(f"replay.exe not found at {replay}: no status.csv / events.csv")

    meta = dict(META)
    meta["truth"] = {k: round(v + T_LAUNCH_MCU, 4) for k, v in ev.items()}
    meta["truth"]["apogee_agl_m"] = round(float(apo), 2)
    meta["expected"] = {
        "launch_t": [T_LAUNCH_MCU, T_LAUNCH_MCU + 0.1],
        "apogee_t": [T_LAUNCH_MCU + ev["apogee"] - 0.3, T_LAUNCH_MCU + ev["apogee"] + 0.3],
        "apogee_agl_m": [apo - 2.0, apo + 2.0],
        "landing_t": [T_LAUNCH_MCU + ev["landing"] - 1.0, T_LAUNCH_MCU + ev["landing"] + 1.0],
        "descent_rate_mps": [-5.0, -4.2],
        "fl_apogee_t": [T_LAUNCH_MCU + ev["apogee"], T_LAUNCH_MCU + ev["apogee"] + 1.5],
    }
    (out / "meta.json").write_text(json.dumps(meta, indent=2))
    print(f"wrote {out}")


def run_flight_logic(replay, out, t, f, tb, mcub, p, t_trig):
    """Feed the real flight logic: 100 Hz, baro altitude + accel averaged over each 10 ms, from power-on."""
    alt = 44330.77 * (1 - (p / 101325.0) ** 0.190263)
    k = np.searchsorted(t, tb)
    with tempfile.TemporaryDirectory() as td:
        log = Path(td) / "synthetic_FLIGHT.CSV"
        with open(log, "w", newline="") as fh:
            wr = csv.writer(fh)
            wr.writerow(["Time_ms", "Baro_Alt_m", "Accel_X", "Accel_Y", "Accel_Z"])
            for i in range(len(tb)):
                a = f[max(0, k[i] - 10):k[i] + 1].mean(0)
                # replay.c takes Accel_Y as the rocket axis (old board), so put body z there.
                wr.writerow([int(round(mcub[i] * 1000)), f"{alt[i]:.3f}", f"{a[0]:.3f}", f"{a[2]:.3f}", f"{a[1]:.3f}"])
        r = subprocess.run([str(replay), str(log), td], capture_output=True, text=True)
        line = next((l for l in r.stdout.splitlines() if l.startswith("[01_nominal]")), "")
        tr = np.genfromtxt(Path(td) / "01_nominal.csv", delimiter=",", names=True)
    print("flight logic:", line.strip())
    times = dict((k2, float(v)) for k2, v in re.findall(r"(launch|burnout|apogee|landed) (\d+\.\d+)", line))
    ev = [(v, k2 if k2 != "landed" else "landed", "", "") for k2, v in times.items()]
    ev += [(float(tp), "pyro", ms, 0) for tp, ms in re.findall(r"@(\d+\.\d+)/(\d+)ms", line)]
    ev.sort()
    with open(out / "events.csv", "w", newline="") as fh:
        wr = csv.writer(fh)
        wr.writerow(["t_s", "event", "value", "gate_driven"])
        for e in ev:
            wr.writerow([f"{e[0]:.3f}", e[1], e[2], e[3]])
    t0 = T_LAUNCH_MCU + t_trig - 2.0
    m = (tr["t_s"] >= t0) & (tr["t_s"] < T_LAUNCH_MCU + t_trig + 120)
    ts, st, agl = tr["t_s"][m], tr["state"][m].astype(int), tr["alt_agl_smoothed"][m]
    keep = np.r_[True, np.diff(np.floor(ts * 10)) > 0]       # 10 Hz, as TinyFC's status record
    with open(out / "status.csv", "w", newline="") as fh:
        wr = csv.writer(fh)
        wr.writerow(["t_s", "state", "alt_agl_m", "batt_v", "cont"])
        for tt, s, aa in zip(ts[keep], st[keep], agl[keep]):
            wr.writerow([f"{tt:.3f}", s, f"{aa:.2f}", f"{3.95 - 0.0004 * (tt - t0):.3f}", 0])


META = {
    "id": "synthetic",
    "title": "Synthetic TinyFC flight (not real data)",
    "subtitle": "Simulated Estes Cosmic Cargo on a C6-5, TinyFC in the payload bay",
    "rocket_note": "Estes Cosmic Cargo proportions (BT-50, 424 mm). Fin shape approximate.",
    "notes": [
        "SYNTHETIC: a 6-DOF simulation plus modelled TinyFC sensors, for building the viewer before real flights.",
        "Altitude: simulated BMP581 pressure -> ISA altitude, minus the pad mean. Includes a small static-port error at speed.",
        "Vertical speed: derived from baro (straight-line fit over +/-0.25 s).",
        "Attitude: integrated from the gyro, starting from gravity on the pad. Roll and heading are relative, not absolute, and drift.",
        "Horizontal position: not measured by TinyFC (no GPS, no magnetometer), so not shown.",
        "Flight-logic states and events: the real TinyFC flight logic (replay.exe) run on this data at 100 Hz. PYRO_ENABLED = 0: 'would have fired'.",
    ],
}

if __name__ == "__main__":
    main()
