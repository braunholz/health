#!/usr/bin/env python3
"""PreToolUse guard: no whole-file reads of large files into the context.

Adapted from the idea of spotify/portal-ai-plugins `shunt` (Apache-2.0), without
its AiKA backend: instead of delegating to another service, a blocked read is
redirected to targeted reads (grep for the section, then Read with offset/limit)
or to a Haiku Explore agent for questions across many files.

Threshold: PACIVO_MAX_READ_LINES (default 350). Never blocks on errors.
"""
import json
import os
import re
import shlex
import sys

LIMIT = int(os.environ.get("PACIVO_MAX_READ_LINES", "350") or 350)

HINT = ("{path} is {n} lines (limit {limit}). Don't load it whole: grep for what you need "
        "(coach_engine.js sections start with `// ── `), then Read with offset/limit for that "
        "range. For a question across many files, use an Explore agent (model haiku) and ask "
        "for the conclusion only.")


def lines_of(path):
    try:
        with open(path, "rb") as f:
            return sum(1 for _ in f)
    except OSError:
        return 0


def deny(path, n):
    print(json.dumps({"hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": "deny",
        "permissionDecisionReason": HINT.format(path=path, n=n, limit=LIMIT)}}))
    sys.exit(0)


def check_read(inp):
    if inp.get("offset") or inp.get("limit"):
        return
    path = inp.get("file_path") or ""
    if not path.endswith((".png", ".jpg", ".jpeg", ".pdf", ".ipynb")) and os.path.isfile(path):
        n = lines_of(path)
        if n > LIMIT:
            deny(path, n)


def check_bash(inp):
    cmd = (inp.get("command") or "").strip()
    if not cmd or re.search(r"[|>;&]", cmd):
        return                                   # pipes, redirects, chains: targeted
    try:
        argv = shlex.split(cmd)
    except ValueError:
        return
    if not argv or argv[0] not in ("cat", "less", "more", "head", "tail"):
        return
    count, files, i = None, [], 1
    while i < len(argv):
        a = argv[i]
        if argv[0] in ("head", "tail") and a in ("-n", "-c") and i + 1 < len(argv):
            count, i = argv[i + 1], i + 2
            continue
        if re.fullmatch(r"-\d+", a):
            count = a[1:]
        elif not a.startswith("-"):
            files.append(a)
        i += 1
    if argv[0] in ("head", "tail"):
        if count is None:
            return                               # default 10 lines
        try:
            if abs(int(str(count).lstrip("+"))) <= LIMIT:
                return
        except ValueError:
            return
    for p in files:
        if os.path.isfile(p):
            n = lines_of(p)
            if n > LIMIT:
                deny(p, n)


def main():
    try:
        data = json.load(sys.stdin)
        tool, inp = data.get("tool_name"), data.get("tool_input") or {}
        if tool == "Read":
            check_read(inp)
        elif tool == "Bash":
            check_bash(inp)
    except SystemExit:
        raise
    except Exception:
        pass                                     # never block on a hook bug


if __name__ == "__main__":
    main()
