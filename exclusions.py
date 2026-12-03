#!/usr/bin/env python3
"""Keep activities that are not the athlete's out of every statistic (backlog B30).

Another person sometimes rides Zwift / MyWhoosh on the same account. Decision (2026-11, B84 2026-12):
virtual rides with an average power below 160 W AND a best 20 min below 200 W are not the athlete's. Nothing is deleted;
excluded ids are written to

    activity_excluded(activity_id INTEGER PRIMARY KEY, reason TEXT, rule TEXT, excluded_at TEXT)

and every reader skips them through activity_filters.not_hidden_sql() (same
place as dedupe's duplicates).

Rules: config key ``exclude_rules`` = JSON list of objects. An activity matches
a rule when ALL given conditions hold:
    sport          sport_type equals this (string) or is in this (list)
    max_avg_watts  average_watts is known and < this value
    max_best20_watts  best 20-min power (power_efforts, else power_mmp, else NP) is < this value; with no power data at all this
                   condition does not decide (B84: strong peaks = the athlete's own interval session)
    min_avg_watts  average_watts is known and >= this value
    device         device_name contains this text (case-insensitive)
    name_contains  activity name contains this text (case-insensitive)
    before / after start_date_local date < before / >= after (YYYY-MM-DD)
Default (written on first run): [{"sport": "VirtualRide", "max_avg_watts": 160, "max_best20_watts": 200}]
(MyWhoosh and Zwift rides are both stored as VirtualRide.) A stored config that is exactly the old default
[{"sport": "VirtualRide", "max_avg_watts": 160}] is migrated to the new one on the next get_rules().

Manual overrides: ``activity_exclusion_overrides(activity_id PK, action, note, created_at)``,
action 'exclude' (always hidden) or 'include' (never hidden by a rule). Overrides win.

B83 -- the athlete's own marks: ``activity_marks(activity_id PK, reason, created_at)`` with reason
  not_mine         excluded from everything (written to activity_excluded like a manual exclude)
  exclude_metrics  stays in lists and load, ignored for FTP / LTHR calibration, power curve / profile and zones
                   (activity_filters.not_power_sql); reversible with set_mark(conn, id, None) = "include again".
suspect_ids() flags virtual rides that look like someone else's (HR missing or efficiency far off the 90-day median);
only a hint (``suspect`` in activities.json), never an exclusion.

Order on sync: exclusions.apply() BEFORE dedupe.run() -- dedupe never pairs with
an excluded ride, so a watch recording next to an excluded Zwift ride counts again.

Usage:
  python3 exclusions.py [strava.db] --list           # excluded rides + near-threshold ones
  python3 exclusions.py [strava.db] --apply          # re-evaluate rules (+ re-run dedupe)
  python3 exclusions.py [strava.db] --exclude ID [--note TEXT]
  python3 exclusions.py [strava.db] --include ID [--note TEXT]
  python3 exclusions.py [strava.db] --reset ID       # drop a manual override
  python3 exclusions.py [strava.db] --mark ID not_mine|exclude_metrics   # B83 (--unmark ID = include again)
  python3 exclusions.py [strava.db] --rules '[{"sport":"VirtualRide","max_avg_watts":160,"max_best20_watts":200}]'
"""
import json
import sqlite3
import sys
from datetime import datetime, timezone
from pathlib import Path

DB_PATH = Path(__file__).parent / "strava.db"
RULES_KEY = "exclude_rules"
DEFAULT_RULES = [{"sport": "VirtualRide", "max_avg_watts": 160, "max_best20_watts": 200}]
OLD_DEFAULT_RULES = [{"sport": "VirtualRide", "max_avg_watts": 160}]      # B84: migrated to DEFAULT_RULES

SCHEMA = """
CREATE TABLE IF NOT EXISTS activity_excluded (
    activity_id INTEGER PRIMARY KEY,
    reason      TEXT,
    rule        TEXT,
    excluded_at TEXT
);
CREATE TABLE IF NOT EXISTS activity_marks (
    activity_id INTEGER PRIMARY KEY,
    reason      TEXT NOT NULL CHECK (reason IN ('not_mine', 'exclude_metrics')),
    created_at  TEXT
);
CREATE TABLE IF NOT EXISTS activity_exclusion_overrides (
    activity_id INTEGER PRIMARY KEY,
    action      TEXT NOT NULL CHECK (action IN ('exclude', 'include')),
    note        TEXT,
    created_at  TEXT
);
"""


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def ensure_tables(conn):
    conn.executescript(SCHEMA)
    conn.execute("CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT)")


def get_rules(conn):
    """Rules from config; writes the default on first use."""
    ensure_tables(conn)
    row = conn.execute("SELECT value FROM config WHERE key = ?", (RULES_KEY,)).fetchone()
    if row is None:
        conn.execute("INSERT INTO config(key, value) VALUES (?, ?)", (RULES_KEY, json.dumps(DEFAULT_RULES)))
        conn.commit()
        return list(DEFAULT_RULES)
    rules = json.loads(row[0] or "[]")
    if rules == OLD_DEFAULT_RULES:
        conn.execute("UPDATE config SET value = ? WHERE key = ?", (json.dumps(DEFAULT_RULES), RULES_KEY))
        conn.commit()
        return list(DEFAULT_RULES)
    return rules


def set_rules(conn, rules):
    ensure_tables(conn)
    if not isinstance(rules, list) or not all(isinstance(r, dict) for r in rules):
        raise ValueError("rules must be a JSON list of objects")
    conn.execute("INSERT OR REPLACE INTO config(key, value) VALUES (?, ?)", (RULES_KEY, json.dumps(rules)))
    conn.commit()


def matches(rule, act):
    """act: dict with sport_type, average_watts, device, name, date."""
    sport = rule.get("sport")
    if sport is not None:
        if act["sport_type"] not in (sport if isinstance(sport, list) else [sport]):
            return False
    w = act["average_watts"]
    if "max_avg_watts" in rule and (w is None or w <= 0 or w >= rule["max_avg_watts"]):
        return False
    if "min_avg_watts" in rule and (w is None or w < rule["min_avg_watts"]):
        return False
    if "max_best20_watts" in rule:
        peak = act.get("best20") if act.get("best20") is not None else act.get("np")
        if peak is not None and peak >= rule["max_best20_watts"]:
            return False
    if "device" in rule and rule["device"].lower() not in (act["device"] or "").lower():
        return False
    if "name_contains" in rule and rule["name_contains"].lower() not in (act["name"] or "").lower():
        return False
    if "before" in rule and not (act["date"] or "") < rule["before"]:
        return False
    if "after" in rule and not (act["date"] or "") >= rule["after"]:
        return False
    return True


def _describe(rule):
    parts = []
    if "sport" in rule:
        parts.append(rule["sport"] if isinstance(rule["sport"], str) else "/".join(rule["sport"]))
    if "max_avg_watts" in rule:
        parts.append(f"avg < {rule['max_avg_watts']} W")
    if "min_avg_watts" in rule:
        parts.append(f"avg >= {rule['min_avg_watts']} W")
    if "max_best20_watts" in rule:
        parts.append(f"best 20 min < {rule['max_best20_watts']} W")
    for k in ("device", "name_contains", "before", "after"):
        if k in rule:
            parts.append(f"{k} {rule[k]}")
    return ", ".join(parts) or "all"


def _has(conn, name):
    return bool(conn.execute("SELECT 1 FROM sqlite_master WHERE name = ?", (name,)).fetchone())


def _activities(conn):
    eff = ("(SELECT watts FROM power_efforts WHERE activity_id = a.id AND duration = 1200)"
           if _has(conn, "power_efforts") else "NULL")
    mmp = ("(SELECT watts FROM power_mmp WHERE activity_id = a.id AND after_kj = 0 AND duration = 1200)"
           if _has(conn, "power_mmp") else "NULL")
    met = "(SELECT np_watts FROM activity_metrics WHERE activity_id = a.id)" if _has(conn, "activity_metrics") else "NULL"
    wnp = "a.weighted_avg_watts" if any(r[1] == "weighted_avg_watts" for r in conn.execute("PRAGMA table_info(activities)")) else "NULL"
    for r in conn.execute(f"""
            SELECT a.id, a.sport_type, a.average_watts, a.name, substr(a.start_date_local, 1, 10),
                   json_extract(a.raw_json, '$.device_name'), COALESCE({eff}, {mmp}), COALESCE({met}, {wnp})
            FROM activities a"""):
        yield {"id": r[0], "sport_type": r[1], "average_watts": r[2], "name": r[3],
               "date": r[4], "device": r[5], "best20": r[6], "np": r[7]}


def evaluate(conn):
    """{activity_id: (reason, rule_json)} that should be excluded now. No writes
    except the default rules on first use."""
    rules = get_rules(conn)
    over = {r[0]: (r[1], r[2]) for r in conn.execute(
        "SELECT activity_id, action, note FROM activity_exclusion_overrides")}
    marks = mark_map(conn)
    out = {}
    for a in _activities(conn):
        o = over.get(a["id"])
        if o and o[0] == "include":
            continue
        if marks.get(a["id"]) == "not_mine":      # B83: the athlete's own mark
            out[a["id"]] = ("manual: not_mine", "manual")
            continue
        if o and o[0] == "exclude":
            out[a["id"]] = (f"manual{': ' + o[1] if o[1] else ''}", "manual")
            continue
        for rule in rules:
            if matches(rule, a):
                w = a["average_watts"]
                out[a["id"]] = (f"rule: {_describe(rule)} (avg {w:.0f} W)" if w else f"rule: {_describe(rule)}",
                                json.dumps(rule, sort_keys=True))
                break
    return out


def apply(conn):
    """Sync activity_excluded with rules + overrides. Idempotent.
    Returns (n_excluded, n_added, n_removed). Call BEFORE dedupe.run()."""
    ensure_tables(conn)
    want = evaluate(conn)
    have = {r[0]: (r[1], r[2]) for r in conn.execute(
        "SELECT activity_id, reason, rule FROM activity_excluded")}
    gone = [k for k in have if k not in want]
    conn.executemany("DELETE FROM activity_excluded WHERE activity_id = ?", [(k,) for k in gone])
    added = 0
    for k, (reason, rule) in want.items():
        if k in have:
            if have[k] != (reason, rule):
                conn.execute("UPDATE activity_excluded SET reason = ?, rule = ? WHERE activity_id = ?",
                             (reason, rule, k))
        else:
            conn.execute("INSERT INTO activity_excluded VALUES (?,?,?,?)", (k, reason, rule, _now()))
            added += 1
    conn.commit()
    return len(want), added, len(gone)


def override(conn, activity_id, action, note=None):
    ensure_tables(conn)
    if action is None:
        conn.execute("DELETE FROM activity_exclusion_overrides WHERE activity_id = ?", (activity_id,))
    else:
        conn.execute("INSERT OR REPLACE INTO activity_exclusion_overrides VALUES (?,?,?,?)",
                     (activity_id, action, note, _now()))
    conn.commit()


MARK_REASONS = ("not_mine", "exclude_metrics")


def mark_map(conn):
    """{activity_id: 'not_mine' | 'exclude_metrics'}"""
    ensure_tables(conn)
    return {r[0]: r[1] for r in conn.execute("SELECT activity_id, reason FROM activity_marks")}


def set_mark(conn, activity_id, reason, now=None):
    """Mark an activity or clear the mark (reason None = include again), then re-sync activity_excluded.
    A ride that a rule would exclude gets an 'include' override when the mark is cleared. Returns False for an unknown id."""
    if reason is not None and reason not in MARK_REASONS:
        raise ValueError("reason must be not_mine, exclude_metrics or None")
    ensure_tables(conn)
    if not conn.execute("SELECT 1 FROM activities WHERE id = ?", (activity_id,)).fetchone():
        return False
    conn.execute("DELETE FROM activity_marks WHERE activity_id = ?", (activity_id,))
    conn.execute("DELETE FROM activity_exclusion_overrides WHERE activity_id = ?", (activity_id,))
    if reason:
        conn.execute("INSERT INTO activity_marks VALUES (?,?,?)", (activity_id, reason, now or _now()))
    elif activity_id in evaluate(conn):
        conn.execute("INSERT INTO activity_exclusion_overrides VALUES (?, 'include', 'include again', ?)",
                     (activity_id, now or _now()))
    apply(conn)
    return True


def excluded_list(conn):
    """[{id, date, name, sport, reason ('rule'|'not_mine'), at}] -- what the UI offers "Include again" for."""
    ensure_tables(conn)
    return [{"id": r[0], "date": r[1], "name": r[2], "sport": r[3],
             "reason": "rule" if (r[4] or "").startswith("rule") else "not_mine", "at": r[5]}
            for r in conn.execute("""
                SELECT e.activity_id, substr(a.start_date_local, 1, 10), a.name, a.sport_type, e.reason, e.excluded_at
                FROM activity_excluded e JOIN activities a ON a.id = e.activity_id
                ORDER BY a.start_date_local DESC, a.id""")]


SUSPECT_DAYS, SUSPECT_MIN_BASE, SUSPECT_EF_OFF = 90, 5, 0.3


def suspect_ids(rows):
    """Ids of virtual rides with power whose HR is missing or whose efficiency (avg W / avg HR) is > 30 % off the median
    of the rides in the 90 days before (>= 5 such rides needed). rows: dicts with id, sport_type, start_date_local,
    average_heartrate, average_watts. Mirror of exclusions.js suspectIds()."""
    from datetime import date, timedelta
    from statistics import median
    day = lambda r: r["start_date_local"][:10]
    base = [(r["id"], day(r), r["average_watts"] / r["average_heartrate"]) for r in rows
            if (r["average_heartrate"] or 0) > 0 and (r["average_watts"] or 0) > 0 and r["start_date_local"]]
    out = set()
    for r in rows:
        if r["sport_type"] != "VirtualRide" or not (r["average_watts"] or 0) > 0 or not r["start_date_local"]:
            continue
        d = day(r)
        lo = (date.fromisoformat(d) - timedelta(days=SUSPECT_DAYS)).isoformat()
        ref = [ef for i, bd, ef in base if i != r["id"] and lo <= bd <= d]
        if len(ref) < SUSPECT_MIN_BASE:
            continue
        if not (r["average_heartrate"] or 0) > 0:
            out.add(r["id"])
        elif abs(r["average_watts"] / r["average_heartrate"] / median(ref) - 1) > SUSPECT_EF_OFF:
            out.add(r["id"])
    return out


def _rerun_dedupe(conn):
    try:
        from dedupe import run as dedupe_run
        n, new, removed = dedupe_run(conn)
        print(f"dedupe re-run: {n} duplicates ({new} new, {removed} removed)")
    except Exception as exc:
        print(f"dedupe re-run failed: {exc}", file=sys.stderr)


def print_list(conn, near=(145, 175)):
    print("Rules:", json.dumps(get_rules(conn)))
    rows = conn.execute("""
        SELECT e.activity_id, substr(a.start_date_local,1,16), a.sport_type, a.name,
               a.average_watts, a.moving_time, e.reason
        FROM activity_excluded e LEFT JOIN activities a ON a.id = e.activity_id
        ORDER BY a.start_date_local""").fetchall()
    print(f"{len(rows)} excluded:")
    for r in rows:
        print(f"  {r[1]} {r[0]:>12} {r[2]:<12} {round(r[4] or 0):>4} W {round((r[5] or 0) / 60):>4}′  {r[3]}  [{r[6]}]")
    ex = {r[0] for r in rows}
    sports = sorted({s for rule in get_rules(conn) if "sport" in rule
                     for s in ([rule["sport"]] if isinstance(rule["sport"], str) else rule["sport"])})
    if sports:
        ph = ",".join("?" * len(sports))
        near_rows = conn.execute(f"""
            SELECT id, substr(start_date_local,1,16), sport_type, name, average_watts, moving_time,
                   average_heartrate
            FROM activities WHERE sport_type IN ({ph}) AND average_watts >= ? AND average_watts < ?
            ORDER BY average_watts""", (*sports, near[0], near[1])).fetchall()
        print(f"Near the threshold ({near[0]}-{near[1]} W) -- please double-check:")
        for r in near_rows:
            tag = "EXCLUDED" if r[0] in ex else "counted "
            hr = f"HR {r[6]:.0f}" if r[6] else "no HR"
            print(f"  {tag} {r[1]} {r[0]:>12} {round(r[4]):>4} W {round((r[5] or 0) / 60):>4}′ {hr:<7} {r[3]}")


def main(argv):
    args = [a for a in argv if not a.startswith("--")]
    opt = lambda k: argv[argv.index(k) + 1] if k in argv and argv.index(k) + 1 < len(argv) else None
    db = args[0] if args and not args[0].isdigit() else str(DB_PATH)
    conn = sqlite3.connect(db)
    ensure_tables(conn)
    changed = False
    for flag, action in (("--exclude", "exclude"), ("--include", "include"), ("--reset", None)):
        if flag in argv:
            aid = int(opt(flag))
            if not conn.execute("SELECT 1 FROM activities WHERE id = ?", (aid,)).fetchone():
                sys.exit(f"activity {aid} not found")
            override(conn, aid, action, opt("--note"))
            print(f"{flag[2:]} {aid}")
            changed = True
    if "--mark" in argv or "--unmark" in argv:
        aid = int(opt("--mark") or opt("--unmark"))
        reason = argv[argv.index("--mark") + 2] if "--mark" in argv else None
        if not set_mark(conn, aid, reason):
            sys.exit(f"activity {aid} not found")
        print(f"{reason or 'unmark'} {aid}")
        changed = True
    if "--rules" in argv:
        set_rules(conn, json.loads(opt("--rules")))
        changed = True
    if changed or "--apply" in argv:
        n, added, removed = apply(conn)
        print(f"{n} excluded activities ({added} new, {removed} removed)")
        _rerun_dedupe(conn)
    if "--list" in argv or not (changed or "--apply" in argv):
        print_list(conn)


if __name__ == "__main__":
    main(sys.argv[1:])
