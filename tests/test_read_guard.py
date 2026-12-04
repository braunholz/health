"""Checks for .claude/hooks/read_guard.py (blocks whole-file reads of large files)."""
import json, subprocess, sys, os
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HOOK = os.path.join(ROOT, ".claude", "hooks", "read_guard.py")
BIG = os.path.join(ROOT, "coach_engine.js")
SMALL = os.path.join(ROOT, "CLAUDE.md")

def run(tool, inp):
    out = subprocess.run([sys.executable, HOOK], input=json.dumps({"tool_name": tool, "tool_input": inp}),
                         capture_output=True, text=True, check=True).stdout.strip()
    return "deny" if '"deny"' in out else "allow"

cases = [
    ("Read", {"file_path": BIG}, "deny"),
    ("Read", {"file_path": BIG, "offset": 100, "limit": 50}, "allow"),
    ("Read", {"file_path": SMALL}, "allow"),
    ("Read", {"file_path": "/nope/missing.js"}, "allow"),
    ("Bash", {"command": f"cat {BIG}"}, "deny"),
    ("Bash", {"command": f"cat -n {BIG}"}, "deny"),
    ("Bash", {"command": f"head -50 {BIG}"}, "allow"),
    ("Bash", {"command": f"head -n 2000 {BIG}"}, "deny"),
    ("Bash", {"command": f"tail {BIG}"}, "allow"),
    ("Bash", {"command": f"cat {BIG} | grep ENGINE_VERSION"}, "allow"),
    ("Bash", {"command": f"cat {SMALL}"}, "allow"),
    ("Bash", {"command": "git status"}, "allow"),
    ("Grep", {"pattern": "x"}, "allow"),
]
bad = [(t, i, e) for t, i, e in cases if run(t, i) != e]
for b in bad: print("FAIL", b)
print(f"read_guard: {len(cases) - len(bad)}/{len(cases)} pass")
sys.exit(1 if bad else 0)
