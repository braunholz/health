"""Strava OAuth + API helpers for the local dashboard (strava_dashboard.py).

Credentials come from the environment or .env (STRAVA_CLIENT_ID / STRAVA_CLIENT_SECRET), never from code.
Tokens are cached in tokens.json (git-ignored), keyed by client id.
"""
import http.server
import json
import threading
import time
import webbrowser
from pathlib import Path
from urllib.parse import urlparse, parse_qs

import httpx

from config import env

STRAVA_CLIENT_ID     = env("STRAVA_CLIENT_ID", required=True)
STRAVA_CLIENT_SECRET = env("STRAVA_CLIENT_SECRET", required=True)
ACCOUNT_LABEL        = "Strava account (STRAVA_CLIENT_ID)"

TOKENS_FILE   = Path(__file__).parent / "tokens.json"
REDIRECT_PORT = 8765
REDIRECT_URI  = f"http://localhost:{REDIRECT_PORT}/callback"


# ── Token cache ───────────────────────────────────────────────────────────────

def load_tokens() -> dict:
    if TOKENS_FILE.exists():
        return json.loads(TOKENS_FILE.read_text())
    return {}

def save_tokens(tokens: dict) -> None:
    TOKENS_FILE.write_text(json.dumps(tokens, indent=2))

def get_valid_token(key: str, client_id: str, client_secret: str) -> str | None:
    """Return a valid access token from cache, refreshing if expired."""
    tokens = load_tokens()
    entry  = tokens.get(key)
    if not entry:
        return None

    # Refresh if expired (with 5-minute buffer)
    if entry["expires_at"] < time.time() + 300:
        print(f"  Token for {key} expired, refreshing…")
        r = httpx.post("https://www.strava.com/oauth/token", data={
            "client_id":     client_id,
            "client_secret": client_secret,
            "grant_type":    "refresh_token",
            "refresh_token": entry["refresh_token"],
        })
        r.raise_for_status()
        data = r.json()
        entry = {
            "access_token":  data["access_token"],
            "refresh_token": data["refresh_token"],
            "expires_at":    data["expires_at"],
        }
        tokens[key] = entry
        save_tokens(tokens)
        print(f"  Token refreshed.")

    return entry["access_token"]


# ── OAuth ─────────────────────────────────────────────────────────────────────

def get_oauth_token(client_id: str, client_secret: str, label: str,
                    scope: str = "activity:read_all,activity:write") -> str:
    code_holder: list[str] = []
    done = threading.Event()

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            params = parse_qs(urlparse(self.path).query)
            code = params.get("code", [None])[0]
            if code:
                code_holder.append(code)
                self.send_response(200)
                self.send_header("Content-Type", "text/html")
                self.end_headers()
                self.wfile.write(b"<h2>Authorized - you can close this tab.</h2>")
            else:
                self.send_response(400)
                self.end_headers()
            done.set()
        def log_message(self, *_): pass

    server = http.server.HTTPServer(("localhost", REDIRECT_PORT), Handler)
    threading.Thread(target=server.handle_request, daemon=True).start()

    url = (
        f"https://www.strava.com/oauth/authorize"
        f"?client_id={client_id}&redirect_uri={REDIRECT_URI}"
        f"&response_type=code&scope={scope}&approval_prompt=force"
    )
    print(f"Opening Safari to authorize {label} ...")
    webbrowser.get("safari").open(url)
    done.wait(timeout=300)

    if not code_holder:
        raise RuntimeError(f"OAuth timed out for {label}")

    r = httpx.post("https://www.strava.com/oauth/token", data={
        "client_id": client_id, "client_secret": client_secret,
        "code": code_holder[0], "grant_type": "authorization_code",
    })
    r.raise_for_status()
    data    = r.json()
    athlete = data.get("athlete", {})
    print(f"  Authorized: {athlete.get('firstname')} {athlete.get('lastname')} (id={athlete.get('id')})")

    # Cache for future runs
    tokens = load_tokens()
    tokens[client_id] = {
        "access_token":  data["access_token"],
        "refresh_token": data["refresh_token"],
        "expires_at":    data["expires_at"],
        "label":         label,
    }
    save_tokens(tokens)
    return data["access_token"]


# ── API helpers ───────────────────────────────────────────────────────────────

def api_get(token: str, path: str, params: dict | None = None) -> dict | list:
    r = httpx.get(
        f"https://www.strava.com/api/v3{path}",
        headers={"Authorization": f"Bearer {token}"},
        params=params or {},
        timeout=60,
        follow_redirects=True,
    )
    r.raise_for_status()
    return r.json()
