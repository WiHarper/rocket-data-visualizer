"""Generate the demo flight, in the flightviz CSV format: an L1 certification sort of flight on an H motor.

    python prep/make_synthetic.py <out_dir> [--replay <replay.exe>] [--seed 7]

Not real data, and no particular rocket or motor.
- Ascent: 6-DOF rigid body (thrust curve, drag, normal force, weathercocking into a 3 m/s wind,
  fin-cant roll, small turbulence) launched off a 1.8 m rail tilted 2.5 deg. 66 mm x 1.22 m, 1.4 kg.
- Ejection 1.0 s after apogee, 0.8 s tumble, then hanging under one parachute (~5.7 m/s) with a
  damped swing and slow spin; lands, falls over and lies still.
- Sensors as a flight computer logs them: IMU 200 Hz to 3 s after the ejection and 50 Hz under the
  parachute (averages of a 1000 Hz simulation), +/-32 g and +/-4000 dps int16 quantisation, noise,
  bias, motor vibration; barometer at 50 Hz with noise and a small static-port (dynamic pressure)
  error; status at 10 Hz. The log ends 5 s after landing. Small on purpose: it is the first thing the page loads.
- Flight-logic states/events: the flight computer's own flight logic, run on this data by replay.exe at
  100 Hz (accel averaged), if found.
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
FS = 1000.0
DEFAULT_REPLAY = Path.home() / "Documents/KiCad/10.0/projects/TinyFC V2/firmware/test/build/replay.exe"

# A made-up H motor (s, N): about 170 N s in 1.35 s, 126 N on average.
MOTOR = np.array([(0, 0), (0.02, 95), (0.05, 158), (0.12, 150), (0.3, 152), (0.55, 154), (0.8, 146), (1.0, 128),
                  (1.12, 108), (1.2, 70), (1.27, 28), (1.35, 0)], float)
T_BURN = MOTOR[-1, 0]

M_DRY, M_PROP = 1.30, 0.095    # rocket with the empty motor, and the propellant, kg
LEN, RAD = 1.22, 0.033
AREA = np.pi * RAD ** 2
CD, CNA, MARGIN = 0.62, 10.0, 0.10      # drag coeff, normal-force slope /rad, CP behind CG (m)
DAMP, TURB = 3.6e-3, 5e-3               # pitch damping (N m per rho V w), turbulence (N m)
ROLL_F, ROLL_D, I_ROLL = 5e-6, 1e-4, 1.5e-3   # fin-cant roll: forcing, damping, inertia
RHO = 1.2
ROD = 1.8
SINK = 5.7                              # under the parachute, m/s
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
    return float(np.interp(t, MOTOR[:, 0], MOTOR[:, 1], left=0, right=0))


IMP = float(np.sum(np.diff(MOTOR[:, 0]) * (MOTOR[1:, 1] + MOTOR[:-1, 1]) / 2))
CUM = np.r_[0, np.cumsum(np.diff(MOTOR[:, 0]) * (MOTOR[1:, 1] + MOTOR[:-1, 1]) / 2)]


def mass(t):
    return M_DRY + M_PROP * (1 - float(np.interp(t, MOTOR[:, 0], CUM)) / IMP)


def simulate(rng):
    """Truth at 1000 Hz from T-30 s to T+160 s: time, position, velocity, attitude quaternion, events."""
    t = np.arange(-30.0, 160.0, 1 / FS)
    n = len(t)
    pos, vel, q = np.zeros((n, 3)), np.zeros((n, 3)), np.zeros((n, 4))
    spikes = np.zeros((n, 3))            # extra body-frame specific force (shocks)

    # Pad: rail tilted 2.5 deg towards azimuth 60 deg; board heading on the rod arbitrary (37 deg).
    tilt_axis = np.array([-np.sin(np.radians(60)), np.cos(np.radians(60)), 0])
    q_pad = qmul(qaxis(tilt_axis, np.radians(2.5)), qaxis([0, 0, 1], np.radians(37)))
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
        I = np.array([m * LEN ** 2 / 12, m * LEN ** 2 / 12, I_ROLL])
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
            tau += -DAMP * RHO * V * np.r_[w[0], w[1], 0]
            tau[2] += ROLL_F * qd - ROLL_D * RHO * V * w[2]
        else:
            tau = np.zeros(3)
        turb += (-turb / 0.05) * dt + TURB * np.sqrt(2 * dt / 0.05) * rng.standard_normal(3) * np.r_[1, 1, 0.05]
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
            target = np.r_[wind[0], wind[1], -SINK]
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
    th = np.array([thrust(x) for x in t]) / MOTOR[:, 1].max()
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
    p -= 0.004 * qd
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
    p_ej[k_ej:k_ej + 100] = 40.0           # ejection gas puff in the bay: +40 Pa for 0.1 s
    f, w, tb, p, temp = sensors(rng, t, pos, vel, q, spikes, land_k)
    p += np.interp(tb, t, p_ej)

    apo = pos[:, 2].max()
    print(f"truth: rod exit T+{ev['rod_exit']:.3f}  burnout T+{ev['burnout']:.2f}  apogee {apo:.1f} m at T+{ev['apogee']:.2f}"
          f"  ejection T+{ev['ejection']:.2f}  landing T+{ev['landing']:.2f}  max v {np.linalg.norm(vel, axis=1).max():.1f} m/s")

    mcu = t + T_LAUNCH_MCU
    mcub = tb + T_LAUNCH_MCU
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)

    # Logged: from 2 s before launch to 5 s after landing, averaged from the simulation's 1000 Hz.
    t_trig = 0.05
    t_slow, t_end = ev["ejection"] + 3.0, ev["landing"] + 5.0
    k0, k1, k2 = (int(np.searchsorted(t, x)) for x in (t_trig - 2.0, t_slow, t_end))
    blocks = [slice(k, k + 5) for k in range(k0, k1, 5)]
    blocks += [slice(k, k + 20) for k in range(blocks[-1].stop, k2, 20)]
    with open(out / "imu.csv", "w", newline="") as fh:
        wr = csv.writer(fh)
        wr.writerow(["t_s", "ax", "ay", "az", "gx", "gy", "gz"])
        for b in blocks:
            wr.writerow([f"{mcu[b].mean():.6f}", *(f"{x:.4f}" for x in f[b].mean(0)), *(f"{x:.5f}" for x in w[b].mean(0))])
    bw = np.flatnonzero((tb >= t_trig - 2.0) & (tb < t_end))
    with open(out / "baro.csv", "w", newline="") as fh:
        wr = csv.writer(fh)
        wr.writerow(["t_s", "pressure_pa", "temp_c"])
        for k in bw[::2]:
            wr.writerow([f"{mcub[k]:.6f}", f"{p[k]:.2f}", f"{temp[k]:.2f}"])

    replay = Path(a.replay)
    if replay.exists():
        run_flight_logic(replay, out, t, f, tb, mcub, p, t_trig, T_LAUNCH_MCU + t_end)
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
        "descent_rate_mps": [-SINK - 0.4, -SINK + 0.4],
        "fl_apogee_t": [T_LAUNCH_MCU + ev["apogee"], T_LAUNCH_MCU + ev["apogee"] + 1.5],
    }
    (out / "meta.json").write_text(json.dumps(meta, indent=2))
    print(f"wrote {out}")


def run_flight_logic(replay, out, t, f, tb, mcub, p, t_trig, t_stop):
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
    ev = sorted(e for e in ev if e[0] < t_stop)
    with open(out / "events.csv", "w", newline="") as fh:
        wr = csv.writer(fh)
        wr.writerow(["t_s", "event", "value", "gate_driven"])
        for e in ev:
            wr.writerow([f"{e[0]:.3f}", e[1], e[2], e[3]])
    t0 = T_LAUNCH_MCU + t_trig - 2.0
    m = (tr["t_s"] >= t0) & (tr["t_s"] < t_stop)
    ts, st, agl = tr["t_s"][m], tr["state"][m].astype(int), tr["alt_agl_smoothed"][m]
    keep = np.r_[True, np.diff(np.floor(ts * 10)) > 0]       # 10 Hz, as the flight computer's status record
    with open(out / "status.csv", "w", newline="") as fh:
        wr = csv.writer(fh)
        wr.writerow(["t_s", "state", "alt_agl_m", "batt_v", "cont"])
        for tt, s, aa in zip(ts[keep], st[keep], agl[keep]):
            wr.writerow([f"{tt:.3f}", s, f"{aa:.2f}", f"{3.95 - 0.0004 * (tt - t0):.3f}", 0])


META = {
    "id": "demo",
    "title": "",
    "subtitle": "",
    "rocket_note": "",
    "notes": ["Simulated, not a real flight."],
    "rocket": {"name": "L1 rocket", "diameter_mm": 66, "length_mm": 1220, "nose_mm": 230, "payload_mm": 300, "coupler_mm": 10,
               "fins": 4, "fin_root_mm": 210, "fin_tip_mm": 90, "fin_span_mm": 116, "fin_sweep_mm": 104, "scale": 2},
}

if __name__ == "__main__":
    main()
