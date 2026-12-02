#!/usr/bin/env python3
"""Copy the shared front-end assets from the Python project into cloud/assets/.

  python3 scripts/sync_assets.py [path/to/health_agent]   (default: ../src)

* dashboard.html, coach_engine.js        → served page / app file (verbatim); coach_engine.mjs = the engine as a module (chat)
* data/countries.geojson                 → country lookup for new tracks
* site/ + design/tokens.css           → site_bundle.txt (marketing site, src/site.js)
* JS_OVERRIDE from export_static.py      → static_override.html (the page's data shim)
Run it whenever dashboard.html / coach_engine.js / export_static.py change, then deploy.
"""
import ast
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
SRC = Path(sys.argv[1]) if len(sys.argv) > 1 else HERE.parent / "src"
OUT = HERE / "assets"
OUT.mkdir(exist_ok=True)

(OUT / "dashboard.html").write_text((SRC / "dashboard.html").read_text(encoding="utf-8"), encoding="utf-8")
(OUT / "coach_engine.js.txt").write_text((SRC / "coach_engine.js").read_text(encoding="utf-8"), encoding="utf-8")
# the same engine as an ES module: the Worker runs model() for the coach chat context (src/coach_chat.js)
(OUT / "coach_engine.mjs").write_text((SRC / "coach_engine.js").read_text(encoding="utf-8") + "\nexport default CoachEngine;\n", encoding="utf-8")
(OUT / "countries.geojson.txt").write_text((SRC / "data" / "countries.geojson").read_text(encoding="utf-8"),
                                          encoding="utf-8")

# marketing site (B55): site/ (+ design tokens) bundled into ONE text asset: {path: {type, text | b64}}; src/site.js serves it
import base64, json
site = SRC / "site"
if site.is_dir():
    ctype = {".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png",
             ".jpg": "image/jpeg", ".webp": "image/webp", ".txt": "text/plain; charset=utf-8"}
    files = {}
    for f in sorted(site.rglob("*")):
        if not f.is_file() or f.suffix not in ctype or f.name.startswith("."):
            continue
        rel = "/" + f.relative_to(site).as_posix()
        if f.suffix in (".html", ".css", ".svg", ".txt"):
            text = f.read_text(encoding="utf-8")
            if rel == "/site.css":   # one stylesheet: the generated tokens first, then the site rules
                text = (SRC / "design" / "tokens.css").read_text(encoding="utf-8") + "\n" + text
            files[rel] = {"type": ctype[f.suffix], "text": text}
        else:
            files[rel] = {"type": ctype[f.suffix], "b64": base64.b64encode(f.read_bytes()).decode()}
    (OUT / "site_bundle.txt").write_text(json.dumps(files, indent=0, sort_keys=True), encoding="utf-8")

tree = ast.parse((SRC / "export_static.py").read_text(encoding="utf-8"))
override = None
for node in ast.walk(tree):
    if isinstance(node, ast.Assign) and any(getattr(t, "id", None) == "JS_OVERRIDE" for t in node.targets):
        override = ast.literal_eval(node.value)
if not override or "__STATIC_DATA__" not in override:
    sys.exit("JS_OVERRIDE not found in export_static.py")
(OUT / "static_override.html").write_text(override, encoding="utf-8")
print("assets synced from", SRC)
