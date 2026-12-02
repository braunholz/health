#!/usr/bin/env python3
"""Fail if CLAUDE.md or docs/DECISIONS.md mention a repo path that no longer exists (keeps the knowledge base honest)."""
import re, sys, pathlib
root = pathlib.Path(__file__).resolve().parent.parent
bad = []
for doc in ("CLAUDE.md", "docs/DECISIONS.md"):
    text = (root / doc).read_text(encoding="utf-8")
    for p in sorted(set(re.findall(r"`([A-Za-z0-9_./-]+\.(?:js|py|swift|md|json|css|html|yml|sh|toml|txt|php))`", text))):
        if "<" in p or p.startswith("."):
            continue
        cand = [root / p] + list(root.glob(f"**/{p}")) if "/" not in p else [root / p]
        if not any(c.exists() for c in cand):
            bad.append(f"{doc}: {p}")
if bad:
    print("knowledge base mentions missing paths:\n  " + "\n  ".join(bad)); sys.exit(1)
print("kb ok: CLAUDE.md and docs/DECISIONS.md paths exist")
