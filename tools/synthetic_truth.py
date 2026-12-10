"""Write the synthetic flight's true path (from the simulator) for validating the viewer's estimates.

Re-runs prep/make_synthetic.py's simulate() with the same seed (7), so it is the exact flight in
data/synthetic, and writes data/synthetic/truth_track.csv at 50 Hz from launch to landing:
t_s (since first motion), east_m, north_m, up_m (relative to the pad). The viewer never reads it;
it's only for checking the IMU sideways-motion estimate (see docs/STATUS.md).

Usage: python tools/synthetic_truth.py
"""
import csv
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "prep"))
import make_synthetic as ms  # noqa: E402


def main():
    t, pos, vel, q, spikes, ev, q_pad, land_k = ms.simulate(np.random.default_rng(7))
    out = ROOT / "data" / "synthetic" / "truth_track.csv"
    k0, k1 = int(np.searchsorted(t, 0.0)), land_k
    step = max(1, int(round((t[1] - t[0]) ** -1 / 50)))
    with open(out, "w", newline="") as fh:
        wr = csv.writer(fh)
        wr.writerow(["t_s", "east_m", "north_m", "up_m"])
        for k in range(k0, k1 + 1, step):
            wr.writerow([f"{t[k]:.4f}", f"{pos[k, 0]:.3f}", f"{pos[k, 1]:.3f}", f"{pos[k, 2]:.3f}"])
    k_ej = int(np.searchsorted(t, ev["ejection"]))
    print(f"apogee {pos[:, 2].max():.1f} m; at ejection (T+{ev['ejection']:.2f}) sideways "
          f"{np.hypot(*pos[k_ej, :2]):.1f} m; at landing {np.hypot(*pos[land_k, :2]):.1f} m -> {out}")


if __name__ == "__main__":
    main()
