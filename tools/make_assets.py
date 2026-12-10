"""Pack the Poly Haven textures and skies (CC0, https://polyhaven.com) into vendor/polyhaven.js.

The viewer runs from file://, where Chrome won't let WebGL read image files, so the images are
embedded as data: URLs in a classic script that sets window.FV_ASSETS.

Skies: each .hdr (equirectangular, 4k) is analysed for the sun: its direction, colour and
irradiance. The sun is then painted out (the viewer draws it as a real light with shadows), and the
upper hemisphere is stored as an sRGB JPEG, linearly scaled so the brightest remaining sky is ~1.
Irradiances are stored in the same units, so the viewer can light the scene with the sun and sky
in their measured proportion.

Usage: python tools/make_assets.py <folder with the downloaded *_2k.jpg and *_4k.hdr files>
"""
import base64
import io
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "vendor" / "polyhaven.js"

# name -> (Poly Haven id, {map: size})
TEXTURES = {
    "sand": ("gravelly_sand", {"diff": 2048, "nor_gl": 1024, "arm": 1024}),
    "stony": ("dry_ground_rocks", {"diff": 1024, "nor_gl": 1024, "arm": 1024}),
    "lake": ("dry_ground_01", {"diff": 1024, "nor_gl": 1024}),
    "rock": ("dry_riverbed_rock", {"diff": 1024, "nor_gl": 1024, "arm": 512}),
}
SKIES = {"midday": "kloofendal_43d_clear_puresky", "golden": "qwantani_late_afternoon_puresky"}


def read_hdr(path):
    """Radiance RGBE reader (new-style RLE and flat scanlines). Returns float32 HxWx3."""
    data = path.read_bytes()
    if not data.startswith(b"#?"):
        raise SystemExit(f"{path.name}: not a Radiance file")
    end = data.index(b"\n\n")
    pos = end + 2
    line_end = data.index(b"\n", pos)
    dims = data[pos:line_end].split()
    H, W = int(dims[1]), int(dims[3])
    pos = line_end + 1
    buf = np.frombuffer(data, dtype=np.uint8)
    out = np.empty((H, W, 4), dtype=np.uint8)
    for y in range(H):
        if buf[pos] == 2 and buf[pos + 1] == 2 and (int(buf[pos + 2]) << 8 | int(buf[pos + 3])) == W:
            pos += 4
            for c in range(4):
                x = 0
                row = out[y, :, c]
                while x < W:
                    n = int(buf[pos]); pos += 1
                    if n > 128:
                        n -= 128
                        row[x:x + n] = buf[pos]; pos += 1
                    else:
                        row[x:x + n] = buf[pos:pos + n]; pos += n
                    x += n
        else:
            out[y] = buf[pos:pos + W * 4].reshape(W, 4); pos += W * 4
    e = out[..., 3].astype(np.int32)
    f = np.where(e > 0, np.ldexp(1.0, e - 136), 0.0).astype(np.float32)
    return out[..., :3].astype(np.float32) * f[..., None]


def lin_to_srgb(x):
    x = np.clip(x, 0, 1)
    return np.where(x <= 0.0031308, 12.92 * x, 1.055 * np.power(x, 1 / 2.4) - 0.055)


def jpeg_uri(img, q):
    b = io.BytesIO()
    img.save(b, "JPEG", quality=q, optimize=True, progressive=True)
    return "data:image/jpeg;base64," + base64.b64encode(b.getvalue()).decode(), len(b.getvalue())


def sky(path):
    L = read_hdr(path)
    H, W, _ = L.shape
    rows = (np.arange(H) + 0.5) / H
    el = (0.5 - rows) * np.pi                        # +pi/2 at the top row
    az = ((np.arange(W) + 0.5) / W - 0.5) * 2 * np.pi
    dOmega = np.broadcast_to((np.pi / H) * (2 * np.pi / W) * np.cos(el)[:, None], (H, W))
    lum = L @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
    # Sun: the brightest pixel; everything within 2.5 deg of it that is far above the surrounding sky.
    r0, c0 = np.unravel_index(np.argmax(lum), lum.shape)
    sun_el, sun_az = el[r0], az[c0]
    sd = np.array([np.cos(sun_el) * np.cos(sun_az), np.sin(sun_el), np.cos(sun_el) * np.sin(sun_az)])
    D = np.stack([np.cos(el)[:, None] * np.cos(az)[None, :], np.broadcast_to(np.sin(el)[:, None], (H, W)),
                  np.cos(el)[:, None] * np.sin(az)[None, :]], -1)
    ang = np.degrees(np.arccos(np.clip(D @ sd, -1, 1)))
    # Paint out the sun and the camera's flare: within 9 deg, clamp the sky to a soft aureole rising
    # gently from the 9-14 deg ring level; whatever is above it counts as direct sun.
    ring = (ang > 9) & (ang < 14)
    ring_rgb = (L[ring] * dOmega[ring][:, None]).sum(0) / dOmega[ring].sum()
    near = ang < 9
    target = ring_rgb[None, :] * (1 + 1.6 * np.exp(-ang[near] / 2.5))[:, None]
    u = np.clip((9 - ang[near]) / 4, 0, 1)                             # fade the clamp in from 9 to 5 deg
    excess = np.maximum(L[near] - target, 0) * (u * u * (3 - 2 * u))[:, None]
    sunE_rgb = (excess * dOmega[near][:, None]).sum(0)                  # irradiance at normal incidence
    L[near] = L[near] - excess
    skyE = float(((L @ [0.2126, 0.7152, 0.0722]) * np.sin(np.maximum(el, 0))[:, None] * dOmega).sum())
    horizon = L[(np.abs(el) < np.radians(3))[:, None].repeat(W, 1)].mean(0)
    # Scale so the 99.9th percentile of the upper hemisphere is 1.
    upper = L[: H // 2]
    scale = 1.0 / float(np.percentile(upper @ [0.2126, 0.7152, 0.0722], 99.9))
    img = Image.fromarray((lin_to_srgb(upper * scale) * 255 + 0.5).astype(np.uint8))
    uri, n = jpeg_uri(img, 90)
    sunE = float(sunE_rgb @ [0.2126, 0.7152, 0.0722])
    return {
        "img": uri,
        "sunDir": [round(float(v), 5) for v in sd],
        "sunCol": [round(float(v), 4) for v in sunE_rgb / sunE],
        "sunE": round(sunE * scale, 4),
        "skyE": round(skyE * scale, 4),
        "horizon": [round(float(v) * scale, 4) for v in horizon],
        "elevDeg": round(float(np.degrees(sun_el)), 2),
    }, n


def main():
    src = Path(sys.argv[1])
    assets = {"tex": {}, "sky": {}}
    total = 0
    for name, (pid, maps) in TEXTURES.items():
        for m, size in maps.items():
            f = src / f"{pid}_{m}_2k.jpg"
            with open(f, "rb") as fh:
                if fh.read(3) != b"\xff\xd8\xff":
                    raise SystemExit(f"{f.name}: not a JPEG")
            img = Image.open(f).convert("RGB")
            if img.size[0] != size:
                img = img.resize((size, size), Image.LANCZOS)
            uri, n = jpeg_uri(img, 82 if m == "diff" else 88)
            assets["tex"][f"{name}_{m.split('_')[0]}"] = uri
            total += n
            print(f"{name}_{m:7s} {size:5d}px {n / 1e6:6.2f} MB")
    for name, pid in SKIES.items():
        info, n = sky(src / f"{pid}_4k.hdr")
        assets["sky"][name] = info
        total += n
        print(f"sky {name:7s} {n / 1e6:6.2f} MB  sun elev {info['elevDeg']} deg, sunE {info['sunE']}, skyE {info['skyE']}")
    js = ("/* Poly Haven assets (CC0 1.0, https://polyhaven.com/license), packed by tools/make_assets.py.\n"
          f" * Textures: {', '.join(p for p, _ in TEXTURES.values())}. Skies: {', '.join(SKIES.values())}. */\n"
          "window.FV_ASSETS = " + json.dumps(assets) + ";\n")
    OUT.write_text(js, encoding="utf-8")
    print(f"images {total / 1e6:.1f} MB -> {OUT.name} {OUT.stat().st_size / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
