#!/usr/bin/env python3
"""Your indoor workout library (Zwift, MyWhoosh), measured from your own rides.

Each workout you rode since 2023 is classified by what it actually contained,
from the power stream against the FTP you had on that day (load_model):
minutes at VO2max (≥106 % FTP), threshold (95–105 %), sweet spot (88–94 %),
tempo, endurance and recovery, after 10-s smoothing (so 30/15s and 40/20s
count as VO2max work). A workout gets the type most of your rides of it had. The coach engine matches these to its
planned sessions by session type, duration and work time.
"""
import json
import re
import statistics
import time
import urllib.request
from pathlib import Path

SITEMAP_URL = "https://whatsonzwift.com/sitemap.xml"
SITEMAP_CACHE = Path(__file__).parent / "cache" / "whatsonzwift_sitemap.xml"

PLATFORMS = (("Zwift - ", "Zwift"), ("MyWhoosh - ", "MyWhoosh"), ("MyWoosh - ", "MyWhoosh"))
SKIP = re.compile(r"^(Race:|Group Ride:|.*Meetup\b|.*\bRace\b|Watopia$|London$|Innsbruck$|Richmond$|France$|"
                  r"Makuri Islands$|Yorkshire$|New York$|Scotland$|Paris$|Bologna$|Crit City$)", re.I)
SUFFIX = re.compile(r"\s+(on .+ )?in (Watopia|London|Innsbruck|Richmond|France|Makuri Islands|Yorkshire|New York|"
                    r"Scotland|Paris|Bologna|Crit City|Neokyo)$")


def _name(raw):
    for pre, plat in PLATFORMS:
        if raw.startswith(pre):
            n = SUFFIX.sub("", raw[len(pre):]).strip()
            n = re.sub(r"\s+on [^,]+$", "", n) if " on " in n and plat == "Zwift" else n
            n = re.sub(r"\s{2,}", " ", n)
            return (None, None) if not n or SKIP.match(n) else (n, plat)
    return None, None


def _profile(watts, ftp, mt):
    if not watts or not ftp:
        return None
    w = [v or 0 for v in watts]
    k = 10
    cs = [0]
    for v in w:
        cs.append(cs[-1] + v)
    sm = [(cs[min(len(w), i + k // 2)] - cs[max(0, i - k // 2)]) / (min(len(w), i + k // 2) - max(0, i - k // 2))
          for i in range(len(w))]
    scale = (mt or len(w)) / len(w) / 60          # samples → minutes
    edges = [("rec", 0, 0.56), ("end", 0.56, 0.76), ("tempo", 0.76, 0.88), ("sst", 0.88, 0.95),
             ("thr", 0.95, 1.06), ("vo2", 1.06, 1.21), ("ana", 1.21, 99)]
    mins = {n: 0.0 for n, _, _ in edges}
    for v in sm:
        r = v / ftp
        for n, lo, hi in edges:
            if lo <= r < hi:
                mins[n] += scale
                break
    # normalized power → intensity factor
    r30 = [sum(w[i:i + 30]) / 30 for i in range(0, max(1, len(w) - 29))]
    np_ = (statistics.mean(x ** 4 for x in r30)) ** 0.25 if r30 else 0
    return {k: round(v, 1) for k, v in mins.items()}, round(np_ / ftp, 2)


def _code(m, IF):
    hi = m["vo2"] + m["ana"]
    if hi >= 10:
        return "VO2", round(hi)
    if m["thr"] >= 20 or (m["thr"] + m["vo2"] >= 22 and m["thr"] >= 10):   # incl. over-unders
        return "THR", round(m["thr"] + m["vo2"])
    if m["sst"] + m["thr"] + m["vo2"] >= 18 and m["vo2"] >= 5 and m["thr"] >= 5:   # over-unders around FTP
        return "THR", round(m["sst"] + m["thr"] + m["vo2"])
    if m["sst"] + m["thr"] >= 24:
        return "SST", round(m["sst"] + m["thr"])
    if 1.5 <= hi < 10 and IF < 0.80 and m["thr"] + m["sst"] < 12:
        return "OPEN", round(hi, 1)
    if IF < 0.62 and hi < 1:
        return "REC", 0
    if IF < 0.80 and m["tempo"] + m["sst"] + m["thr"] < 15 and hi < 1.5:
        return "END", 0
    return None, 0


# ── Links to whatsonzwift.com (Zwift workouts) ────────────────────────────────
def _sitemap():
    """whatsonzwift.com workout pages, cached for a week. [] when unreachable."""
    try:
        fresh = SITEMAP_CACHE.exists() and time.time() - SITEMAP_CACHE.stat().st_mtime < 7 * 86400
        if not fresh:
            req = urllib.request.Request(SITEMAP_URL, headers={"User-Agent": "HealthCoach/1.0 (personal training dashboard)"})
            data = urllib.request.urlopen(req, timeout=20).read()
            SITEMAP_CACHE.parent.mkdir(exist_ok=True)
            SITEMAP_CACHE.write_bytes(data)
        xml = SITEMAP_CACHE.read_text(encoding="utf-8")
    except Exception:
        if not SITEMAP_CACHE.exists():
            return []
        xml = SITEMAP_CACHE.read_text(encoding="utf-8")
    ents = re.findall(r"<url>\s*<loc>([^<]+)</loc>(?:\s*<lastmod>([^<]+)</lastmod>)?", xml)
    return [(u, lm or "") for u, lm in ents if "/workouts/" in u and len(u.rstrip("/").split("/")) >= 6]


def _c(s):
    return re.sub(r"[^a-z0-9]", "", s.lower().replace("×", "x").replace("+", "plus"))


def _woz_link(name, pages):
    """URL of a Zwift workout on whatsonzwift.com, or None.
    1. Same page name (whatsonzwift slugs drop '/', "'" and '.'; '+' becomes 'plus').
    2. Programme workouts ('Zwift Academy 2021: Workout 1 | VO2 Over/Unders', training camps):
       a page ending in the workout title, in a collection that shares the programme words,
       year and workout number."""
    if not pages:
        return None
    def rank(urls):    # current collections before the legacy '…-to-burn' ones, then newest
        return sorted(urls, key=lambda x: ("-to-burn" in x[0], x[1]), reverse=False)[0][0] if urls else None
    exact = [(u, lm) for u, lm in pages if _c(u.rstrip("/").split("/")[-1]) == _c(name)]
    if exact:
        ok = [x for x in exact if "-to-burn" not in x[0]]
        return max(ok or exact, key=lambda x: x[1])[0]
    tail = [(u, lm) for u, lm in pages if len(_c(name)) >= 8 and _c(u.rstrip("/").split("/")[-1]).endswith(_c(name))]
    if tail:                   # e.g. '04. Power Surge' → …/spring-training-2024/longer-workouts-04-power-surge
        ok = [x for x in tail if "-to-burn" not in x[0]]
        return max(ok or tail, key=lambda x: x[1])[0]
    segs = [x for x in re.split(r"\s*[:|]\s*", name) if _c(x)]
    if len(segs) < 2:
        return None
    words = {w for w in re.findall(r"[a-z]+|\d{4}", name.lower()) if len(w) >= 4 and w not in ("workout", "zwift", "group")}
    num = re.search(r"Workout\s*#?\s*(\d+)", name)
    best, score = None, 0
    for title in sorted(segs[1:], key=lambda x: -len(_c(x))):
        t = _c(title)
        if len(t) < 6:
            continue
        for u, lm in pages:
            coll, slug = u.rstrip("/").split("/")[-2:]
            if not _c(slug).endswith(t):
                continue
            if num and not re.match(rf"0?{num.group(1)}-", slug):
                continue
            sc = sum(1 for w in words if w in u.lower() and w not in title.lower())
            if sc > score or (sc == score and best and "-to-burn" in best):
                best, score = u, sc
        if best:
            break
    return best if score >= 1 else None


def build(conn, load_model, since="2023-01-01"):
    from activity_filters import not_hidden_sql            # duplicates + excluded rides
    from merge_activities import merge_groups, part_ids, merged_watts
    no_dup = not_hidden_sql(conn)
    parts = part_ids(conn)                                  # folded into their parent below
    groups = merge_groups(conn)
    rows = conn.execute(f"""
        SELECT a.id, a.name, substr(a.start_date_local,1,10) AS d, a.moving_time AS mt, s.watts_json
        FROM activities a JOIN activity_streams s ON s.activity_id = a.id
        WHERE a.sport_type = 'VirtualRide' AND a.start_date_local >= ? AND s.watts_json IS NOT NULL{no_dup}
        ORDER BY a.start_date_local""", (since,)).fetchall()
    lib = {}
    for r in rows:
        if r["id"] in parts:
            continue
        if r["id"] in groups:                               # merged activity: one ride, joined stream
            w = merged_watts(conn, r["id"])
            if w is None:
                continue
            mt = sum(x[0] for x in conn.execute(
                f"SELECT moving_time FROM activities WHERE id IN ({','.join('?' * len(groups[r['id']]))})",
                [m[0] for m in groups[r["id"]]]) if x[0])
            r = {**dict(r), "watts_json": json.dumps(w), "mt": mt}
        name, plat = _name(r["name"] or "")
        if not name:
            continue
        ftp = load_model.ftp_at(r["d"])
        try:
            prof = _profile(json.loads(r["watts_json"]), ftp, r["mt"])
        except Exception:
            prof = None
        if not prof:
            continue
        mins, IF = prof
        code, work = _code(mins, IF)
        lib.setdefault((plat, name), []).append({"code": code, "work": work, "mins": round((r["mt"] or 0) / 60),
                                                 "IF": IF, "d": r["d"], "id": r["id"],
                                                 "zones": {k: round(v) for k, v in mins.items() if v >= 1}})
    pages = _sitemap()
    out = []
    for (plat, name), rides in lib.items():
        if max(x["IF"] for x in rides) >= 0.75:      # ignore aborted / easy-spun rides of a hard workout
            rides = [x for x in rides if x["IF"] >= 0.6]
        codes = [x["code"] for x in rides if x["code"]]
        if not codes:
            continue
        # the type most rides of it had (your FTP on the platform and here can differ a little);
        # described by the newest ride of that type
        best = max(set(codes), key=lambda k: (codes.count(k), max(x["d"] for x in rides if x["code"] == k)))
        ride = max((x for x in rides if x["code"] == best), key=lambda x: x["d"])
        out.append({"name": name, "platform": plat, "count": len(rides), "last": max(x["d"] for x in rides),
                    "code": best, "work": ride["work"], "mins": ride["mins"], "IF": ride["IF"],
                    "id": ride["id"], "zones": ride["zones"],
                    "url": _woz_link(name, pages) if plat == "Zwift" else None})
    return sorted(out, key=lambda e: (e["code"], -e["count"]))


if __name__ == "__main__":
    import sqlite3, sys
    from load_model import LoadModel
    conn = sqlite3.connect(sys.argv[1] if len(sys.argv) > 1 else "strava.db")
    conn.row_factory = sqlite3.Row
    lib = build(conn, LoadModel(conn))
    for e in lib:
        print(f"{e['code']:5} {e['platform']:8} {e['name'][:44]:44} {e['mins']:>3}′ ×{e['count']} {e.get('url') or '—'}")
    print(len(lib), "workouts")
