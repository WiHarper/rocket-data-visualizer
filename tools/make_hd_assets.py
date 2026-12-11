"""Pack the 4K Poly Haven ground and rock textures (CC0, https://polyhaven.com) for cinematic export.

One classic script per texture, vendor/hd/<name>.js, each adding its maps to window.FV_ASSETS_HD as
data: URLs (the viewer runs from file://, where WebGL can't read image files). The viewer loads them
only when a cinematic export starts, so the first page load is unchanged. Each file stays under
Cloudflare Pages' 25 MiB limit.

Height maps (*_disp_4k.jpg, for the 3D ground) go in their own file, vendor/hd/disp.js:
python tools/make_hd_assets.py --disp <folder with the downloaded *_disp_4k.jpg files>

Usage: python tools/make_hd_assets.py <folder with the downloaded *_4k.jpg files>
"""
import base64
import io
import json
import sys
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "vendor" / "hd"

# name -> (Poly Haven id, {map: (size, JPEG quality)}); names match vendor/polyhaven.js.
TEXTURES = {
    "sand": ("gravelly_sand", {"diff": (4096, 84), "nor_gl": (4096, 86), "arm": (2048, 85)}),
    "stony": ("dry_ground_rocks", {"diff": (4096, 84), "nor_gl": (4096, 86), "arm": (2048, 85)}),
    "lake": ("dry_ground_01", {"diff": (4096, 84), "nor_gl": (4096, 86)}),
    "rock": ("dry_riverbed_rock", {"diff": (4096, 84), "nor_gl": (4096, 86), "arm": (2048, 85)}),
}
LIMIT = 25 * 1024 * 1024


def disp(src):
    out = {}
    for name, (pid, _) in TEXTURES.items():
        f = src / f"{pid}_disp_4k.jpg"
        with open(f, "rb") as fh:
            if fh.read(3) != b"\xff\xd8\xff":
                raise SystemExit(f"{f.name}: not a JPEG")
        img = Image.open(f).convert("L").resize((2048, 2048), Image.LANCZOS)
        b = io.BytesIO()
        img.save(b, "JPEG", quality=92, optimize=True)
        out[f"{name}_disp"] = "data:image/jpeg;base64," + base64.b64encode(b.getvalue()).decode()
        print(f"{name}_disp 2048px {len(b.getvalue()) / 1e6:6.2f} MB")
    p = OUT / "disp.js"
    p.write_text("/* Poly Haven height maps (CC0 1.0, https://polyhaven.com/license), packed by tools/make_hd_assets.py --disp. */\n"
                 "(window.FV_ASSETS_HD = window.FV_ASSETS_HD || {}), Object.assign(window.FV_ASSETS_HD, " + json.dumps(out) + ");\n", encoding="utf-8")
    print(f"-> {p.relative_to(ROOT)} {p.stat().st_size / 1e6:.1f} MB")


def main():
    if sys.argv[1] == "--disp":
        return disp(Path(sys.argv[2]))
    src = Path(sys.argv[1])
    OUT.mkdir(parents=True, exist_ok=True)
    total = 0
    for name, (pid, maps) in TEXTURES.items():
        out = {}
        for m, (size, q) in maps.items():
            f = src / f"{pid}_{m}_4k.jpg"
            with open(f, "rb") as fh:
                if fh.read(3) != b"\xff\xd8\xff":
                    raise SystemExit(f"{f.name}: not a JPEG")
            img = Image.open(f).convert("RGB")
            if img.size[0] != size:
                img = img.resize((size, size), Image.LANCZOS)
            b = io.BytesIO()
            img.save(b, "JPEG", quality=q, optimize=True, progressive=True)
            out[f"{name}_{m.split('_')[0]}"] = "data:image/jpeg;base64," + base64.b64encode(b.getvalue()).decode()
            print(f"{name}_{m:7s} {size:5d}px {len(b.getvalue()) / 1e6:6.2f} MB")
        js = (f"/* Poly Haven {pid}, 4K (CC0 1.0, https://polyhaven.com/license), packed by tools/make_hd_assets.py. */\n"
              "(window.FV_ASSETS_HD = window.FV_ASSETS_HD || {}), Object.assign(window.FV_ASSETS_HD, " + json.dumps(out) + ");\n")
        p = OUT / f"{name}.js"
        p.write_text(js, encoding="utf-8")
        n = p.stat().st_size
        total += n
        if n > LIMIT:
            raise SystemExit(f"{p.name} is {n / 2**20:.1f} MiB, over the 25 MiB per-file limit")
        print(f"-> {p.relative_to(ROOT)} {n / 1e6:.1f} MB")
    print(f"total {total / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
