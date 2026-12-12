"""Simulate a two-stage flight to 200,000 ft (60.96 km) and write it as one CSV log.

    python prep/make_high.py <out.csv>
    node tools/save_flight.js <out.csv> high --title "Synthetic flight to 200,000 ft"

Not real data: it checks that the viewer copes with staged, fast, very high flights. Round numbers, not
any real rocket's.
- Point mass in an exponential atmosphere with a Mach-dependent drag coefficient. The booster burns for
  4.6 s, the stack coasts, the booster is dropped 1.5 s before the upper stage lights at 14.6 s. Its thrust and burn
  time are searched for a peak of 566 m/s2 and the apogee.
- The nose follows the flight path in thick air and cones slowly where there is too little air to steer the
  fins (above about 35 km).
- Drogue a second after apogee, main at 300 m above the ground.
- IMU at 50 Hz (25 Hz on the way down) with noise and bias, altitude at 10 Hz, a flight state in words.
"""
import sys

import numpy as np

G0, RE, SITE = 9.80665, 6371e3, 640.0
TARGET = 200000 * 0.3048
PEAK = 566.0                                       # m/s2, reached late in the second burn
M0, PROP1, BURN1, ISP1 = 30.0, 10.0, 4.6, 215.0    # the whole stack, and the booster's propellant
COAST, DROP, M_DRY, ISP2 = 10.0, 9.2, 6.4, 225.0   # coast before staging, the spent booster, the upper stage empty
GAP = 1.5                                          # from separation to ignition
AREA1, AREA2 = np.pi * 0.05 ** 2, np.pi * 0.038 ** 2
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


def fly(burn2, thrust2, keep=False):
    """Returns (apogee, peak acceleration in the second burn), or with keep every step: t, position, velocity,
    non-gravity acceleration, phase."""
    th = np.radians(2.0)
    d = np.array([np.sin(th) * 0.8, np.sin(th) * 0.6, np.cos(th)])
    mdot2 = thrust2 / (ISP2 * G0)
    p, v, t, m = np.zeros(3), np.zeros(3), 0.0, M0
    t2 = BURN1 + COAST
    out, phase, t_apo, peak = [], "BOOST", None, 0.0
    while t < 2000:
        h, s = p[2], np.linalg.norm(v)
        n = v / s if s > 20 else d
        f = np.zeros(3)
        if phase == "BOOST":
            f += PROP1 / BURN1 * ISP1 * G0 * min(1, t / 0.1) * (1.16 - 0.32 * t / BURN1) * min(1, max(0.1, (BURN1 - t) / 0.4)) * n
            m -= PROP1 / BURN1 * DT
            if t >= BURN1:
                phase = "COAST"
        elif phase == "COAST" and t >= t2 - GAP:
            phase, m = "STAGING", M_DRY + mdot2 * burn2
        elif phase == "STAGING" and t >= t2:
            phase = "STAGE 2 BURN"
        if phase == "STAGE 2 BURN":
            u = t - t2
            f += thrust2 * min(1, u / 0.1) * min(1, max(0.1, (burn2 - u) / 0.3)) * n
            m = max(M_DRY, m - mdot2 * DT)
            if u >= burn2:
                phase = "COAST 2"
        if phase in ("BOOST", "COAST", "STAGING", "STAGE 2 BURN", "COAST 2"):
            f -= 0.5 * rho(h) * s * s * cd(s / sound(h)) * (AREA1 if t < t2 - GAP else AREA2) * n
            if v[2] < 0 and t > 5:
                if not keep:
                    return h, peak
                t_apo, phase = t, "APOGEE"
        elif phase == "APOGEE" and t > t_apo + 1:
            phase = "DROGUE"
        elif phase == "DROGUE" and h < 300:
            phase = "MAIN"
            t_main = t
        if phase in ("DROGUE", "MAIN"):
            area = 0.16 if phase == "DROGUE" else 0.16 + 1.7 * min(1, ((t - t_main) / 1.0) ** 2)
            w = v - np.array([-4.0, -2.0, 0]) * min(1, 4000 / (h + 500))
            f -= 0.5 * rho(h) * np.linalg.norm(w) * w * area
        a = f / m
        g = np.array([0, 0, -G0 * (RE / (RE + h + SITE)) ** 2])
        if phase == "STAGE 2 BURN":
            peak = max(peak, np.linalg.norm(a + g))
        v = v + (a + g) * DT
        p = p + v * DT
        out.append((t, *p, *v, *a, phase))
        t += DT
        if p[2] <= 0 and t > 5:
            break
    return out


burn2, thrust2 = 3.0, 4000.0
for _ in range(12):
    lo, hi = 1500.0, 9000.0
    for _ in range(22):
        thrust2 = (lo + hi) / 2
        if fly(burn2, thrust2)[1] < PEAK:
            lo = thrust2
        else:
            hi = thrust2
    lo, hi = 0.8, 8.0
    for _ in range(22):
        mid = (lo + hi) / 2
        if fly(mid, thrust2)[0] < TARGET:
            lo = mid
        else:
            hi = mid
    burn2 = (lo + hi) / 2
S = fly(burn2, thrust2, True)
t = np.array([s[0] for s in S])
P, V, A = (np.array([s[i:i + 3] for s in S]) for i in (1, 4, 7))
ph = [s[10] for s in S]
iapo, iland = int(np.argmax(P[:, 2])), len(t) - 1
idro, imain = ph.index("DROGUE"), ph.index("MAIN")
ig2 = ph.index("STAGE 2 BURN")
burn = t[ph.index("COAST 2")]
firing = np.array([p in ("BOOST", "STAGE 2 BURN") for p in ph])
G_V = np.array([0, 0, -G0])
print(f"second burn {burn2:.2f} s at {thrust2:.0f} N from {t[ig2]:.1f} s, peak {np.linalg.norm(A + G_V, axis=1)[:iapo].max():.0f} m/s2, apogee {P[iapo, 2]:.0f} m "
      f"({P[iapo, 2] / 0.3048:.0f} ft) at {t[iapo]:.1f} s, max speed {np.linalg.norm(V, axis=1).max():.0f} m/s, fastest fall {-V[:, 2].min():.0f} m/s, main {t[imain]:.1f} s, landing {t[-1]:.1f} s")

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
shake = np.r_[np.zeros(npre), np.where(firing, 1.0, 0.02), np.zeros(npost)][:, None]
f = f + rng.standard_normal(f.shape) * (0.03 + 3.0 * shake) + [0.05, -0.04, 0.06]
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
