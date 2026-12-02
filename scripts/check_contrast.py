#!/usr/bin/env python3
"""WCAG contrast check for design/tokens.json (PR V1). Exit 1 when a pair fails.

  python3 scripts/check_contrast.py          # check, print failures and the weakest pairs
  python3 scripts/check_contrast.py -v       # print every pair

Rules (both light and dark):
* role "text":    >= 4.5:1 (WCAG 1.4.3) on every surface in its "on" list, default card, bg, sunken
* role "graphic": >= 3:1  (WCAG 1.4.11) on every surface in its "on" list, default card, bg
Defaults and minimums come from "contrastDefaults" in tokens.json. Surfaces and decorative tokens are not checked.
Standard library only.
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "design" / "tokens.json"


def _lin(c):
    c /= 255
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def luminance(hex_):
    h = hex_.lstrip("#")
    r, g, b = (int(h[i:i + 2], 16) for i in (0, 2, 4))
    return 0.2126 * _lin(r) + 0.7152 * _lin(g) + 0.0722 * _lin(b)


def ratio(a, b):
    lo, hi = sorted((luminance(a), luminance(b)))
    return (hi + 0.05) / (lo + 0.05)


def pairs(tokens):
    """-> list of (mode, fg, bg, ratio, min)."""
    colors, defaults = tokens["color"], tokens["contrastDefaults"]
    out = []
    for name, c in colors.items():
        rule = defaults.get(c["role"])
        if not rule:
            continue
        for surface in c.get("on", rule["on"]):
            for mode in ("light", "dark"):
                out.append((mode, name, surface, ratio(c[mode], colors[surface][mode]), rule["min"]))
    return out


def main(argv):
    # sanity: the formula reproduces the WCAG reference values
    assert abs(ratio("#FFFFFF", "#000000") - 21) < 1e-9
    assert abs(ratio("#777777", "#FFFFFF") - 4.48) < 0.01
    verbose = "-v" in argv
    path = Path(argv[argv.index("--tokens") + 1]) if "--tokens" in argv else SRC
    tokens = json.loads(path.read_text(encoding="utf-8"))
    result = pairs(tokens)
    fails = [p for p in result if p[3] < p[4]]
    shown = result if verbose else sorted(result, key=lambda p: p[3] - p[4])[:6]
    print(f"{'mode':5} {'token':12} {'on':11} {'ratio':>6}  min")
    for mode, fg, bg, r, need in shown:
        print(f"{mode:5} {fg:12} {bg:11} {r:6.2f}  {need:g}{'  FAIL' if r < need else ''}")
    if fails:
        sys.exit(f"contrast: {len(fails)} of {len(result)} pairs below the WCAG minimum")
    print(f"contrast ok: {len(result)} pairs (text >= 4.5:1, graphics >= 3:1, light and dark)")


if __name__ == "__main__":
    main(sys.argv[1:])
