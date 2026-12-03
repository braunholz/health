#!/usr/bin/env python3
"""V7: the iOS and web illustrations must be the same drawings.

Compares the path data between the `illus-paths:begin` / `illus-paths:end` markers in
HealthDashboard/HealthDashboard/IllustrationView.swift and dashboard.html: same kinds, same strokes in the same order,
same colour role (ink / accent), same path strings. Also checks the path grammar both renderers support
(absolute M / L / C / Z, numbers inside the 48 x 48 grid). Standard library only; run by scripts/ci_smoke.sh.
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SWIFT = ROOT / "HealthDashboard" / "HealthDashboard" / "IllustrationView.swift"
WEB = ROOT / "dashboard.html"
KINDS = ["rest", "race", "sick", "empty", "weekDone", "sync"]


def block(text, name):
    m = re.search(r"illus-paths:begin(.*?)illus-paths:end", text, re.S)
    if not m:
        sys.exit(f"{name}: illus-paths markers not found")
    return m.group(1)


def swift_paths():
    b = block(SWIFT.read_text(encoding="utf-8"), "IllustrationView.swift")
    out = {}
    for m in re.finditer(r"case \.(\w+):\s*return \[(.*?)\n\s*\]", b, re.S):
        out[m.group(1)] = re.findall(r'\(\.(ink|accent), "([^"]+)"\)', m.group(2))
    return out


def web_paths():
    b = block(WEB.read_text(encoding="utf-8"), "dashboard.html")
    out = {}
    for m in re.finditer(r"^\s*(\w+): \[(.*)\],\s*$", b, re.M):
        out[m.group(1)] = re.findall(r"\['(ink|accent)', '([^']+)'\]", m.group(2))
    return out


def check_grammar(kind, d, errors):
    tokens = d.split()
    need = {"M": 2, "L": 2, "C": 6, "Z": 0}
    i = 0
    while i < len(tokens):
        c = tokens[i]
        if c not in need:
            errors.append(f"{kind}: unexpected token {c!r} (only absolute M / L / C / Z)")
            return
        nums = tokens[i + 1:i + 1 + need[c]]
        try:
            vals = [float(n) for n in nums]
        except ValueError:
            errors.append(f"{kind}: {c} needs {need[c]} numbers")
            return
        if len(vals) != need[c] or any(v < 0 or v > 48 for v in vals):
            errors.append(f"{kind}: {c} {nums} outside the 48 x 48 grid or short")
        i += 1 + need[c]


def main():
    s, w = swift_paths(), web_paths()
    errors = []
    for k in KINDS:
        if k not in s:
            errors.append(f"Swift is missing {k}")
        if k not in w:
            errors.append(f"web is missing {k}")
        if k in s and k in w and s[k] != w[k]:
            errors.append(f"{k}: Swift and web path data differ")
        for role, d in s.get(k, []):
            check_grammar(k, d, errors)
        roles = {r for r, _ in s.get(k, [])}
        if roles != {"ink", "accent"}:
            errors.append(f"{k}: needs exactly the two colours ink + accent, has {sorted(roles)}")
    extra = (set(s) | set(w)) - set(KINDS)
    if extra:
        errors.append(f"unknown kinds: {sorted(extra)}")
    if errors:
        print("\n".join(errors))
        sys.exit(1)
    print(f"illustrations ok: {len(KINDS)} kinds, iOS and web identical")


if __name__ == "__main__":
    main()
