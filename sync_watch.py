#!/usr/bin/env python3
"""Runs every hour on the Mac (launchd, see scripts/install_sync_agent.sh).

Starts daily_sync.py (Apple Health inbox → Strava → rebuild + upload) when
  * the iPhone app asked for it (sync_request_*.json in the web inbox, sent when
    the app opens), or new Apple Health uploads are waiting, or
  * the last sync is older than 20 hours (the daily run).
Otherwise it only lists one FTP folder and exits. A lock file prevents overlap.
"""
import fcntl
import json
import sqlite3
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).parent
LOCK = HERE / ".sync_watch.lock"
DAILY = timedelta(hours=20)


def log(msg):
    print(f"[{datetime.now().isoformat(timespec='seconds')}] {msg}", flush=True)


def last_sync():
    try:
        conn = sqlite3.connect(HERE / "strava.db")
        row = conn.execute("SELECT value FROM config WHERE key='last_sync'").fetchone()
        conn.close()
        return datetime.fromisoformat(json.loads(row[0])) if row else None
    except Exception:
        return None


def pending():
    """(sync request files, number of health uploads) waiting in the web inbox."""
    import export_static as es
    ftp = es.ftp_connect()
    try:
        try:
            names = ftp.nlst(f"/{es.FTP_REMOTE_DIR}/app/inbox")
        except Exception:
            names = []
        base = [n.rsplit("/", 1)[-1] for n in names]
        reqs = [n for n, b in zip(names, base) if b.startswith("sync_request_")]
        uploads = sum(b.startswith(("health_", "feedback_")) and b.endswith(".json") for b in base)
        return reqs, uploads
    finally:
        try:
            ftp.quit()
        except Exception:
            pass


def clear(reqs):
    import export_static as es
    ftp = es.ftp_connect()
    try:
        for n in reqs:
            try:
                ftp.delete(n)
            except Exception:
                pass
    finally:
        try:
            ftp.quit()
        except Exception:
            pass


def main():
    with open(LOCK, "w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return                                    # a sync is still running
        try:
            reqs, uploads = pending()
        except Exception as exc:
            log(f"inbox check failed: {exc}")
            return
        last = last_sync()
        stale = last is None or datetime.now(timezone.utc) - last > DAILY
        if not (reqs or uploads or stale):
            return
        why = ", ".join(w for w, on in (("app request", reqs), (f"{uploads} health upload(s)", uploads),
                                        ("daily run", stale)) if on)
        log(f"sync starting ({why})")
        r = subprocess.run([sys.executable, str(HERE / "daily_sync.py")], cwd=HERE,
                           capture_output=True, text=True, timeout=1800)
        tail = "\n".join((r.stdout + r.stderr).strip().splitlines()[-12:])
        log(f"sync {'done' if r.returncode == 0 else 'FAILED'}\n{tail}")
        if r.returncode == 0 and reqs:
            clear(reqs)


if __name__ == "__main__":
    main()
