"""Turn the npm packages into plain <script> files the viewer can load from file://.

Chrome refuses ES modules on file:// pages, so three.js (core + module + OrbitControls)
and gifenc are rewritten into classic scripts that set window.THREE / window.gifenc.
uPlot and mp4-muxer already ship classic builds and are copied as they are.

Usage (once, after `npm pack three uplot mp4-muxer gifenc` and extracting each .tgz):
    python tools/vendor.py <dir holding three-*/ uplot-*/ mp4-muxer-*/ gifenc-*/>
"""
import re
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "vendor"


def names(spec):
    """'{ a, b as c }' -> [('a','a'), ('b','c')] as (local/source, exported/imported-as)."""
    out = []
    for part in spec.strip().strip("{}").split(","):
        part = part.strip()
        if not part:
            continue
        m = re.fullmatch(r"(\S+)\s+as\s+(\S+)", part)
        out.append((m.group(1), m.group(2)) if m else (part, part))
    return out


def esm_to_function(src, deps):
    """Return JS source of `(function(){...; return {exports}})()`.

    deps maps an import specifier ('./three.core.js', 'three') to a JS expression
    holding that module's namespace object.
    """
    exports = []
    imp = re.compile(r"(?:^|(?<=;))import\s*(\{[^}]*\})\s*from\s*['\"]([^'\"]+)['\"]\s*;?", re.S | re.M)
    reexp = re.compile(r"(?:^|(?<=;))export\s*(\{[^}]*\})\s*from\s*['\"]([^'\"]+)['\"]\s*;?", re.S | re.M)
    exp = re.compile(r"(?:^|(?<=;))export\s*(\{[^}]*\})\s*;?", re.S | re.M)

    def do_import(m):
        pairs = names(m.group(1))
        body = ", ".join(f"{a}: {b}" if a != b else a for a, b in pairs)
        return f"const {{ {body} }} = {deps[m.group(2)]};"

    def do_reexport(m):
        for a, b in names(m.group(1)):
            exports.append((b, f"{deps[m.group(2)]}.{a}"))
        return ""

    def do_export(m):
        for a, b in names(m.group(1)):
            exports.append((b, a))
        return ""

    src = imp.sub(do_import, src)
    src = reexp.sub(do_reexport, src)
    src = exp.sub(do_export, src)
    if re.search(r"^\s*(import|export)\b", src, re.M) or "import.meta" in src:
        raise SystemExit("unhandled import/export left in module")
    obj = ",\n".join(f"  {k}: {v}" for k, v in exports)
    return f"(function () {{\n'use strict';\n{src}\nreturn {{\n{obj}\n}};\n}})()"


def main():
    src = Path(sys.argv[1])
    pkg = lambda prefix: next(src.glob(prefix + "-*")) / "package"
    OUT.mkdir(exist_ok=True)

    three = pkg("three")
    core = (three / "build/three.core.js").read_text(encoding="utf-8")
    module = (three / "build/three.module.js").read_text(encoding="utf-8")
    orbit = (three / "examples/jsm/controls/OrbitControls.js").read_text(encoding="utf-8")
    ver = re.search(r"REVISION = '(\d+)'", core).group(1)
    js = (
        f"/* three.js r{ver} (MIT, https://threejs.org) + OrbitControls, rewritten as a classic script by tools/vendor.py */\n"
        "(function () {\n"
        f"const __core = {esm_to_function(core, {})};\n"
        f"const __module = {esm_to_function(module, {'./three.core.js': '__core'})};\n"
        "const THREE = Object.assign({}, __core, __module);\n"
        f"const __orbit = {esm_to_function(orbit, {'three': 'THREE'})};\n"
        "THREE.OrbitControls = __orbit.OrbitControls;\n"
        "window.THREE = THREE;\n"
        "})();\n"
    )
    (OUT / "three.js").write_text(js, encoding="utf-8")
    shutil.copy(three / "LICENSE", OUT / "LICENSE.three.txt")

    gif = pkg("gifenc")
    g = (gif / "dist/gifenc.esm.js").read_text(encoding="utf-8")
    (OUT / "gifenc.js").write_text(
        "/* gifenc 1.0.3 (MIT, https://github.com/mattdesl/gifenc), rewritten as a classic script */\n"
        f"window.gifenc = {esm_to_function(g, {})};\n", encoding="utf-8")
    shutil.copy(gif / "LICENSE.md", OUT / "LICENSE.gifenc.txt")

    up = pkg("uplot")
    # Patch: let the page choose the canvas pixel ratio (window.uPlotPxRatio) and re-read it
    # (window.uPlotPxRefresh), so charts stay sharp under pinch-zoom, which leaves
    # devicePixelRatio unchanged.
    src = (up / "dist/uPlot.iife.min.js").read_text(encoding="utf-8")
    assert src.count(UPLOT_PX) == 1, "uPlot changed: update the pixel-ratio patch"
    (OUT / "uPlot.iife.min.js").write_text(src.replace(UPLOT_PX, UPLOT_PX_PATCHED), encoding="utf-8")
    shutil.copy(up / "dist/uPlot.min.css", OUT / "uPlot.min.css")
    shutil.copy(up / "LICENSE", OUT / "LICENSE.uplot.txt")

    mux = pkg("mp4-muxer")
    shutil.copy(mux / "build/mp4-muxer.js", OUT / "mp4-muxer.js")
    shutil.copy(mux / "LICENSE", OUT / "LICENSE.mp4-muxer.txt")
    for f in sorted(OUT.iterdir()):
        print(f"{f.name:24s} {f.stat().st_size:>9,d}")


POST = [  # three.js add-ons for post-processing, in dependency order
    "postprocessing/Pass.js", "shaders/CopyShader.js", "postprocessing/ShaderPass.js", "postprocessing/MaskPass.js",
    "postprocessing/EffectComposer.js", "postprocessing/RenderPass.js", "math/SimplexNoise.js",
    "shaders/GTAOShader.js", "shaders/PoissonDenoiseShader.js", "postprocessing/GTAOPass.js",
    "shaders/LuminosityHighPassShader.js", "postprocessing/UnrealBloomPass.js",
    "shaders/OutputShader.js", "postprocessing/OutputPass.js",
]

# The viewer uses a logarithmic depth buffer: d = log2(1 + w) / log2(far + 1), w = view distance. GTAO
# reconstructs view positions from depth, so it gets w straight from d (converting back to perspective
# depth would lose all precision at range). Depth comparisons keep working: d is monotonic in w.
VIEWPOS = "vec3 getViewPosition( const in vec2 screenPosition, const in float depth ) {"
VIEWPOS_LOG = """uniform float fvNear, fvFar;
vec3 getViewPosition( const in vec2 screenPosition, const in float depth ) {
  if (depth < 1.0) {
    float w = exp2(depth * log2(fvFar + 1.0)) - 1.0;
    vec4 c = cameraProjectionMatrixInverse * vec4(screenPosition * 2.0 - 1.0, 0.0, 1.0);
    vec3 r = c.xyz / c.w;
    return r * (w / -r.z);
  }"""
VIEWZ = "float getViewZ(const in float depth) {"
VIEWZ_LOG = VIEWZ + "\n  return -(exp2(depth * log2(fvFar + 1.0)) - 1.0);"

UPLOT_PX = "_&&function l(){let e=devicePixelRatio;"
UPLOT_PX_PATCHED = "_&&function l(){window.uPlotPxRefresh=l;let e=window.uPlotPxRatio?window.uPlotPxRatio():devicePixelRatio;"


def post(three):
    """Write vendor/three-post.js: EffectComposer, RenderPass, GTAOPass, UnrealBloomPass, OutputPass."""
    jsm = three / "examples/jsm"
    parts, var = [], {}
    for rel in POST:
        src = (jsm / rel).read_text(encoding="utf-8")
        if rel in ("shaders/GTAOShader.js", "shaders/PoissonDenoiseShader.js"):
            if src.count(VIEWPOS) != 1:
                raise SystemExit(f"log-depth patch did not apply to {rel}")
            src = src.replace(VIEWPOS, VIEWPOS_LOG).replace(VIEWZ, VIEWZ_LOG)
        deps = {"three": "THREE"}
        for spec in re.findall(r"from\s*['\"](\.[^'\"]+)['\"]", src):
            target = (Path(rel).parent / spec).as_posix()
            target = str(Path(target)).replace("\\", "/")
            parts_ = []
            for p in target.split("/"):
                if p == "..":
                    parts_.pop()
                elif p != ".":
                    parts_.append(p)
            deps[spec] = var["/".join(parts_)]
        v = "__" + re.sub(r"\W", "_", rel[:-3])
        var[rel] = v
        parts.append(f"const {v} = {esm_to_function(src, deps)};")
    exports = ["EffectComposer", "RenderPass", "ShaderPass", "GTAOPass", "UnrealBloomPass", "OutputPass", "CopyShader"]
    where = {"EffectComposer": "postprocessing/EffectComposer.js", "RenderPass": "postprocessing/RenderPass.js",
             "ShaderPass": "postprocessing/ShaderPass.js", "GTAOPass": "postprocessing/GTAOPass.js",
             "UnrealBloomPass": "postprocessing/UnrealBloomPass.js", "OutputPass": "postprocessing/OutputPass.js",
             "CopyShader": "shaders/CopyShader.js"}
    js = ("/* three.js post-processing add-ons (MIT, https://threejs.org), rewritten as a classic script by\n"
          " * tools/vendor.py. GTAO is patched to read a logarithmic depth buffer (uniforms fvNear, fvFar). */\n"
          "(function () {\n" + "\n".join(parts) + "\n"
          + "".join(f"THREE.{e} = {var[where[e]]}.{e};\n" for e in exports) + "})();\n")
    (OUT / "three-post.js").write_text(js, encoding="utf-8")
    print(f"three-post.js {len(js):,d}")


if __name__ == "__main__":
    if sys.argv[1] == "--post":
        # python tools/vendor.py --post <extracted three package dir (holding package/)>
        post(Path(sys.argv[2]) / "package")
    else:
        main()
