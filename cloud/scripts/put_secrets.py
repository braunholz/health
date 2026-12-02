#!/usr/bin/env python3
"""Set the Worker's secrets without ever printing them.

  python3 scripts/put_secrets.py <path/to/health_agent copy>

Reads HEALTH_UPLOAD_TOKEN / STRAVA_CLIENT_ID / STRAVA_CLIENT_SECRET from .env and the refresh
token from tokens.json; generates READ_KEY, ADMIN_TOKEN and TOKEN_ENC_KEY once (kept in
cloud/.secrets/, mode 600, git-ignored) and pipes everything to `wrangler secret bulk` (stdin).
Needs CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID in the environment.
"""
import base64
import hashlib
import json
import os
import secrets
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
SRC = Path(sys.argv[1])
SEC = HERE / ".secrets"
SEC.mkdir(mode=0o700, exist_ok=True)


def env_file(p):
    out = {}
    for line in p.read_text().splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, _, v = line.partition("=")
            out[k.strip()] = v.strip().strip('"').strip("'")
    return out


def generated(name, make):
    f = SEC / name
    if not f.exists():
        f.write_text(make())
        f.chmod(0o600)
    return f.read_text().strip()


e = env_file(SRC / ".env")
tokens = json.loads((SRC / "tokens.json").read_text())
cid = e["STRAVA_CLIENT_ID"]
vals = {
    "UPLOAD_TOKEN_SHA256": hashlib.sha256(e["HEALTH_UPLOAD_TOKEN"].encode()).hexdigest(),
    "STRAVA_CLIENT_ID": cid,
    "STRAVA_CLIENT_SECRET": e["STRAVA_CLIENT_SECRET"],
    "STRAVA_REFRESH_TOKEN": tokens[cid]["refresh_token"],
    "READ_KEY": generated("read_key", lambda: secrets.token_urlsafe(24)),
    "ADMIN_TOKEN": generated("admin_token", lambda: secrets.token_urlsafe(32)),
    "TOKEN_ENC_KEY": generated("token_enc_key", lambda: base64.b64encode(os.urandom(32)).decode()),
}
r = subprocess.run(["npx", "wrangler", "secret", "bulk"], cwd=HERE, input=json.dumps(vals),
                   text=True, capture_output=True)
ok = r.returncode == 0
print("secrets set:" if ok else "FAILED:", ", ".join(sorted(vals)))
if not ok:
    # wrangler's own messages never contain the values; print only its last lines
    print("\n".join((r.stdout + r.stderr).strip().splitlines()[-5:]))
    sys.exit(1)
