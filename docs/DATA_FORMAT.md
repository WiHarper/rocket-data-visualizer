# Data format for a logger

Burnout reads most CSV logs as they are. If you are writing your own logger, this format needs no guessing. `prep/build.py` reads it too.

Write one folder per flight under `data/`. All values are in SI units.

- `t_s` is seconds on one monotonic clock, shared by every file in the folder. Write it with ≥ 6 decimals. Any starting point works: the viewer shows T± from launch.
- Missing samples are missing rows. Don't interpolate or fill gaps.
- Empty cells mean "no value".

## `imu.csv` (required)

```
t_s,ax,ay,az,gx,gy,gz
61.284566,1.0345,-0.4210,9.8402,0.00731,-0.00470,0.00312
```

| Column | Meaning |
|---|---|
| `ax ay az` | Specific force in m/s² (what an accelerometer reads: +9.8 along "up" at rest) |
| `gx gy gz` | Angular rate in rad/s. Omit these three columns when there is no gyro. |

- Rocket body frame: +z points to the nose, and x and y are radial, right-handed. Map the board's axes to the rocket's before writing the file.
- Rates: the example logger writes its 2 s pre-trigger ring at 120 Hz (means of 8 samples), then 960 Hz. Write the rows exactly like that, with no resampling.

## `baro.csv` (required)

```
t_s,pressure_pa,temp_c
```

or, for an absolute pressure altitude:

```
t_s,alt_m[,temp_c]
```

- Altitude from pressure: the build uses the ISA formula, `alt_m = 44330.77 * (1 - (p / 101325) ** 0.190263)`.
- Ground reference: the mean altitude from T−5 s to T−0.2 s (the example logger keeps 2 s of pad data). Set `ground_alt_m` in `meta.json` to override it.

## `status.csv` (optional, a flight computer status record, 10 Hz)

```
t_s,state,alt_agl_m,batt_v,cont
```

- `state`: 0 INIT, 1 PAD, 2 BOOST, 3 COAST, 4 DESCENT, 5 LANDED, 6 SAFE.
- `alt_agl_m`: the flight logic's own smoothed AGL.
- `batt_v` and `cont` are optional.

## `events.csv` (optional, every flight-logic event as logged)

```
t_s,event,value,gate_driven
61.300,launch,,
69.070,apogee,,
69.070,pyro,50,0
```

- `event` is one of: `pad_ready, launch, burnout, apogee, drogue, main, landed, safe, pyro, pyro_retry, gap, reset`.
- `value` is the pulse length in ms for pyro events, or the length in seconds for `gap`.
- `gate_driven` is 1 if the gate was actually driven, and 0 for "would have fired" (`PYRO_ENABLED` = 0).

## `meta.json` (optional)

All keys are optional:

```json
{
  "id": "flight3", "title": "Flight 3, Cosmic Cargo C6-5", "subtitle": "...",
  "notes": ["..."],
  "rocket": {"diameter_mm": 24.8, "length_mm": 424, "nose_mm": 73, "payload_mm": 81, "coupler_mm": 10,
             "fins": 3, "fin_root_mm": 70, "fin_tip_mm": 35, "fin_span_mm": 45, "fin_sweep_mm": 35},
  "accel_clip_mps2": null, "vz_window_s": 0.25, "ground_alt_m": null,
  "expected": {"apogee_agl_m": [230, 240], "launch_t": [61.2, 61.4]}
}
```

- `rocket`: the shape the 3D model is built from. Only the Python build uses it. On the page, pick the rocket under Settings.
- `expected`: windows that `build.py` checks and prints as PASS/FAIL. The keys are:
  - data checks: `launch_t, burnout_t, apogee_t, apogee_agl_m, shock_t, shock_mps2, landing_t, ground_alt_m, descent_rate_mps`;
  - flight-logic checks: `fl_launch_t, fl_burnout_t, fl_apogee_t, fl_pyro_t, fl_landed_t`.
