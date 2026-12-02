#!/usr/bin/env python3
"""Manage the Strava push subscription (webhook) of the Health Coach Worker (backlog B51).

  python3 cloud/scripts/strava_push_subscription.py view            # show the current subscription (id, callback_url)
  python3 cloud/scripts/strava_push_subscription.py create          # subscribe https://<worker>/strava/webhook
  python3 cloud/scripts/strava_push_subscription.py delete [--id N] # unsubscribe (rollback); N defaults to the one `view` finds

Secrets are read, never printed:
  STRAVA_CLIENT_ID / STRAVA_CLIENT_SECRET   from the repo's .env (override the file with --env-file)
  verify token                              from cloud/.secrets/strava_verify_token (the same value as the Worker secret STRAVA_VERIFY_TOKEN)

`create` makes Strava call the callback once (GET ?hub.challenge=...) before it answers, so the Worker must already be
deployed with STRAVA_VERIFY_TOKEN set. Strava allows ONE subscription per API application.
`--dry-run` prints what would be sent (without any secret) and calls nothing.
Strava rejects / Cloudflare blocks Python's default User-Agent, so a fixed one is sent.
"""
import argparse
import json
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
CLOUD = HERE.parent
REPO = CLOUD.parent
API = "https://www.strava.com/api/v3/push_subscriptions"
DEFAULT_CALLBACK = "https://health-coach-api.post-071.workers.dev/strava/webhook"
USER_AGENT = "HealthCoach-push-subscription/1.0 (+personal training dashboard)"
TOKEN_FILE = CLOUD / ".secrets" / "strava_verify_token"


def fail(msg, code=1):
    print(f"error: {msg}", file=sys.stderr)
    sys.exit(code)


def read_env(path):
    out = {}
    try:
        lines = Path(path).read_text().splitlines()
    except OSError as e:
        fail(f"cannot read {path}: {e.strerror}")
    for line in lines:
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, _, v = line.partition("=")
            out[k.strip()] = v.strip().strip('"').strip("'")
    return out


def credentials(env_file):
    e = read_env(env_file)
    cid, sec = e.get("STRAVA_CLIENT_ID", ""), e.get("STRAVA_CLIENT_SECRET", "")
    if not cid or not sec:
        fail(f"STRAVA_CLIENT_ID / STRAVA_CLIENT_SECRET missing in {env_file}")
    return cid, sec


def verify_token(path):
    try:
        t = Path(path).read_text().strip()
    except OSError:
        fail(f"{path} not found: generate it first (see cloud/README.md, Strava push subscription)")
    if len(t) < 16:
        fail(f"{path} looks too short (use at least 16 random characters)")
    return t


def call(method, url, form=None):
    """-> (status, parsed JSON or text). Nothing from the request is ever printed."""
    data = urllib.parse.urlencode(form).encode() if form is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            status, body = r.status, r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        status, body = e.code, e.read().decode("utf-8", "replace")
    except urllib.error.URLError as e:
        fail(f"network error: {e.reason}")
    try:
        return status, json.loads(body) if body.strip() else None
    except ValueError:
        return status, body[:300]


def show(status, body):
    print(f"HTTP {status}")
    if body is not None:
        print(json.dumps(body, indent=2) if not isinstance(body, str) else body)


def find_subscriptions(cid, sec):
    status, body = call("GET", f"{API}?{urllib.parse.urlencode({'client_id': cid, 'client_secret': sec})}")
    if status != 200 or not isinstance(body, list):
        show(status, body)
        fail("could not list subscriptions")
    return body


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--env-file", default=str(REPO / ".env"))
    ap.add_argument("--token-file", default=str(TOKEN_FILE))
    ap.add_argument("--callback", default=DEFAULT_CALLBACK)
    ap.add_argument("--dry-run", action="store_true", help="print what would be sent, call nothing")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("view", help="show the current subscription")
    sub.add_parser("create", help="create the subscription (Strava validates the callback first)")
    d = sub.add_parser("delete", help="delete the subscription (rollback)")
    d.add_argument("--id", type=int, help="subscription id (default: the one `view` shows)")
    a = ap.parse_args()

    if not a.callback.startswith("https://"):
        fail("callback must be https")
    cid, sec = credentials(a.env_file)

    if a.cmd == "view":
        if a.dry_run:
            print(f"GET {API}?client_id=<from .env>&client_secret=<from .env>")
            return
        subs = find_subscriptions(cid, sec)
        if not subs:
            print("no push subscription")
        for s in subs:
            print(json.dumps({k: s.get(k) for k in ("id", "callback_url", "created_at", "updated_at", "resource_state")}, indent=2))

    elif a.cmd == "create":
        tok = verify_token(a.token_file)
        form = {"client_id": cid, "client_secret": sec, "callback_url": a.callback, "verify_token": tok}
        if a.dry_run:
            print(f"POST {API}\n  callback_url={a.callback}\n  client_id/client_secret/verify_token: <from .env / {a.token_file}>")
            return
        existing = find_subscriptions(cid, sec)
        if existing:
            fail(f"a subscription already exists (id {existing[0].get('id')}, {existing[0].get('callback_url')}): delete it first")
        status, body = call("POST", API, form)
        show(status, body)
        if status not in (200, 201):
            fail("Strava did not create the subscription (is the Worker deployed with STRAVA_VERIFY_TOKEN set to the same value?)")
        print("created. Next: `view`, then set the Worker var/secret STRAVA_SUBSCRIPTION_ID to this id (optional hardening, see README).")

    elif a.cmd == "delete":
        sid = a.id
        if a.dry_run:
            print(f"DELETE {API}/{sid or '<id from view>'}?client_id=<from .env>&client_secret=<from .env>")
            return
        if sid is None:
            subs = find_subscriptions(cid, sec)
            if not subs:
                print("no push subscription, nothing to delete")
                return
            sid = subs[0]["id"]
        status, body = call("DELETE", f"{API}/{sid}?{urllib.parse.urlencode({'client_id': cid, 'client_secret': sec})}")
        show(status, body)
        if status not in (200, 204):
            fail("delete failed")
        print(f"deleted subscription {sid}.")


if __name__ == "__main__":
    main()
