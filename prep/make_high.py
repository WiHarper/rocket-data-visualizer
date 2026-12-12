"""Simulate a single-stage flight to 200,000 ft (60.96 km) and write it as one CSV log.

    python prep/make_high.py <out.csv>
    node tools/save_flight.js <out.csv> high --title "Synthetic flight to 200,000 ft" --rocket delta

Not real data: it checks that the viewer copes with long, fast, very high flights.
- Point mass in an exponential atmosphere with a Mach-dependent drag coefficient; the burn time is
  searched for the apogee. The nose follows the flight path in thick air and cones slowly where there is
  too little air to steer the fins (above about 35 km).
- Drogue a second after apogee, main at 460 m above the ground, 45 kg under each.
- IMU at 50 Hz (25 Hz on the way down) with noise and bias, altitude at 10 Hz, a flight state in words.
"""
import sys

import numpy as np

G0, RE, SITE = 9.80665, 6371e3, 640.0
TARGET = 200000 * 0.3048
M_DRY, MDOT, ISP, AREA = 45.0, 4.6, 228.0, np.pi * 0.0765 ** 2
DT = 0.01
rng = np.random.default_rng(200)


def rho(h):
    h = h + SITE
    return 1.225 * np.exp(-h / 8400.0) if h < 11000 else 1.225 * np.exp(-11000 / 8400.0) * np.exp(-(h - 11000) / 6500.0)


def sound(h):
    h = h + SITE
    t = 288.15 - 0.0065 * h if h < 11000 else 216.65 if h < 20000 else min(270.65, 216.65 + 0.0017 * (h - 20000))
    return np.sqrt(1.4 * 287.05 * t)


def cd(m):
    return np.interp(m, [0, 0.8, 1.05, 1.5, 2.5, 4, 6], [0.42, 0.42, 0.68, 0.55, 0.40, 0.30, 0.26])


def fly(burn, keep=False):
    """Returns the apogee, or with keep every step: t, position, velocity, non-gravity acceleration, phase."""
    th = np.radians(2.0)
    d = np.array([np.sin(th) * 0.8, np.sin(th) * 0.6, np.cos(th)])
    p, v, t, m = np.zeros(3), np.zeros(3), 0.0, M_DRY + MDOT * burn
    out, phase, t_apo = [], "BOOST", None
    while t < 2000:
        h, s = p[2], np.linalg.norm(v)
        n = v / s if s > 20 else d
        f = np.zeros(3)
        if t < burn:
            f += MDOT * ISP * G0 * min(1, t / 0.15) * min(1, max(0.15, (burn - t) / 0.6)) * n
            m -= MDOT * DT
        elif phase == "BOOST":
            phase = "COAST"
        if phase in ("BOOST", "COAST"):
            f -= 0.5 * rho(h) * s * s * cd(s / sound(h)) * AREA * n
            if v[2] < 0 and t > 5:
                if not keep:
                    return h
                t_apo, phase = t, "APOGEE"
        elif phase == "APOGEE" and t > t_apo + 1:
            phase = "DROGUE"
        elif phase == "DROGUE" and h < 460:
            phase = "MAIN"
            t_main = t
        if phase in ("DROGUE", "MAIN"):
            area = 1.3 if phase == "DROGUE" else 1.3 + 14 * min(1, ((t - t_main) / 1.2) ** 2)
            w = v - np.array([-4.0, -2.0, 0]) * min(1, 4000 / (h + 500))
            f -= 0.5 * rho(h) * np.linalg.norm(w) * w * area
        a = f / m
        g = np.array([0, 0, -G0 * (RE / (RE + h + SITE)) ** 2])
        v = v + (a + g) * DT
        p = p + v * DT
        out.append((t, *p, *v, *a, phase))
        t += DT
        if p[2] <= 0 and t > 5:
            break
    return out


lo, hi = 8.0, 22.0
for _ in range(40):
    mid = (lo + hi) / 2
    if fly(mid) < TARGET:
        lo = mid
    else:
        hi = mid
burn = (lo + hi) / 2
S = fly(burn, True)
t = np.array([s[0] for s in S])
P, V, A = (np.array([s[i:i + 3] for s in S]) for i in (1, 4, 7))
ph = [s[10] for s in S]
iapo, iland = int(np.argmax(P[:, 2])), len(t) - 1
idro, imain = ph.index("DROGUE"), ph.index("MAIN")
print(f"burn {burn:.2f} s, apogee {P[iapo, 2]:.0f} m ({P[iapo, 2] / 0.3048:.0f} ft) at {t[iapo]:.1f} s, max speed "
      f"{np.linalg.norm(V, axis=1).max():.0f} m/s, fastest fall {-V[:, 2].min():.0f} m/s, main {t[imain]:.1f} s, landing {t[-1]:.1f} s")

# Attitude: nose axis per step, then a roll about it, as rotation matrices body -> world.
speed = np.linalg.norm(V, axis=1)
axis = np.zeros_like(P)
roll = np.cumsum(np.interp(t, [0, 2, burn, t[idro], t[idro] + 40, t[-1]], [0, 60, 150, 95, 25, 12])) * DT
d0 = np.array([np.sin(np.radians(2)) * 0.8, np.sin(np.radians(2)) * 0.6, np.cos(np.radians(2))])
cur = d0.copy()
for i in range(len(t)):
    q = 0.5 * rho(P[i, 2]) * speed[i] ** 2
    if i < idro:
        want = V[i] / speed[i] if speed[i] > 20 else d0
        cone = np.radians(13) * np.exp(-q / 25.0) * min(1, max(0, (t[i] - burn) / 20))
        e1 = np.cross(want, [0.6, -0.8, 0.0]); e1 /= np.linalg.norm(e1)
        e2 = np.cross(want, e1)
        want = want * np.cos(cone) + np.sin(cone) * (np.cos(0.22 * t[i]) * e1 + np.sin(0.22 * t[i]) * e2)
        # In a near vacuum nothing turns it to follow the path, so it keeps its attitude over the top.
        k = min(1, DT * (0.02 + q / 400.0 * 8))
    else:
        s = t[i] - t[idro]
        amp = np.radians(7 + 40 * np.exp(-s / 25))
        want = np.array([np.sin(amp) * np.sin(0.8 * t[i]), np.sin(amp) * 0.7 * np.sin(0.67 * t[i] + 1), 1.0])
        k = min(1, DT * 0.9)
    cur = cur + (want / np.linalg.norm(want) - cur) * k
    cur /= np.linalg.norm(cur)
    axis[i] = cur


def frames(ax, r):
    z = ax
    x = np.cross([0.0, 1.0, 0.0], z); x /= np.linalg.norm(x, axis=1)[:, None]
    y = np.cross(z, x)
    c, s = np.cos(np.radians(r))[:, None], np.sin(np.radians(r))[:, None]
    return np.stack([x * c + y * s, -x * s + y * c, z], axis=2)


# Pad before launch and lying on the ground after landing.
npre, npost = int(3 / DT), int(8 / DT)
fall = np.clip(np.arange(npost) * DT / 0.7, 0, 1)
side = np.array([axis[-1][0], axis[-1][1], 0.02]); side /= np.linalg.norm(side)
post_ax = axis[-1] * np.cos(fall * np.pi / 2)[:, None] + side * np.sin(fall * np.pi / 2)[:, None]
post_ax /= np.linalg.norm(post_ax, axis=1)[:, None]
T = np.r_[-npre * DT + np.arange(npre) * DT, t, t[-1] + DT * (1 + np.arange(npost))]
AX = np.vstack([np.repeat(d0[None], npre, 0), axis, post_ax])
RO = np.r_[np.zeros(npre), roll, np.full(npost, roll[-1])]
F = np.vstack([np.repeat([[0, 0, G0]], npre, 0), A, np.repeat([[0, 0, G0]], npost, 0)])
k0 = npre + iland
F[k0:k0 + 3] += np.array([0, 0, 14 * G0])  # touchdown
F[npre + idro:npre + idro + 4] += -9 * G0 * AX[npre + idro]  # ejection charge
H = np.r_[np.zeros(npre), P[:, 2], np.zeros(npost)]
W = ["PAD"] * npre + ph + ["LANDED"] * npost
R = frames(AX, RO)
# Body rates from one frame to the next (exact for the viewer's integration).
D = np.einsum("nji,njk->nik", R[:-1], R[1:])
w = np.stack([D[:, 2, 1] - D[:, 1, 2], D[:, 0, 2] - D[:, 2, 0], D[:, 1, 0] - D[:, 0, 1]], 1) / 2 / DT
w = np.vstack([w, w[-1:]])
f = np.einsum("nji,nj->ni", R, F)
shake = np.r_[np.zeros(npre), np.where(t < burn, 1.0, 0.02), np.zeros(npost)][:, None]
f = f + rng.standard_normal(f.shape) * (0.03 + 4.0 * shake) + [0.05, -0.04, 0.06]
w = w + rng.standard_normal(w.shape) * np.radians(0.05) + np.radians([0.02, -0.015, 0.01])
H = H + rng.standard_normal(len(H)) * 0.25

with open(sys.argv[1], "w", newline="") as fh:
    fh.write("time_s,ax_mps2,ay_mps2,az_mps2,gx_dps,gy_dps,gz_dps,altitude_m,flight_state\n")
    slow = npre + idro + int(10 / DT)
    i = 0
    while i < len(T):
        step = 2 if i < slow else 4
        # Means over the step: that is what a log at this rate holds, and it keeps the integrals right.
        a, g = f[i:i + step].mean(0), np.degrees(w[i:i + step].mean(0))
        alt = f"{H[i]:.2f}" if (i // step) % (5 if step == 2 else 2) == 0 else ""
        fh.write(f"{T[i]:.3f},{a[0]:.3f},{a[1]:.3f},{a[2]:.3f},{g[0]:.3f},{g[1]:.3f},{g[2]:.3f},{alt},{W[i]}\n")
        i += step
print("rows written")
