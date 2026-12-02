#!/usr/bin/env python3
"""Checks for fit_import.py against real-world FIT files (no pytest needed).

  bash tests/fetch_fit_samples.sh
  python3 tests/test_fit_import.py [--db strava.db]

Works on a temporary COPY of the database (default: ./strava.db, else an empty schema);
the original is never written. Exit code 0 = all checks passed.
"""
import argparse
import gzip
import json
import shutil
import sqlite3
import sys
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import fit_import as F          # noqa: E402
from load_model import LoadModel  # noqa: E402

S = Path(__file__).resolve().parent / "fit_samples"
FAILS = []


def check(cond, msg):
    print(("  ok   " if cond else "  FAIL ") + msg)
    if not cond:
        FAILS.append(msg)


def rows(conn, sql, *a):
    return conn.execute(sql, a).fetchall()


def fresh_db(src: Path, tmp: Path) -> sqlite3.Connection:
    dst = tmp / f"test_{len(list(tmp.iterdir()))}.db"
    if src and src.exists():
        shutil.copy(src, dst)
    conn = sqlite3.connect(dst)
    conn.execute("""CREATE TABLE IF NOT EXISTS activities (id INTEGER PRIMARY KEY, name TEXT,
        sport_type TEXT, start_date TEXT, start_date_local TEXT, distance REAL, moving_time INTEGER,
        elapsed_time INTEGER, total_elevation_gain REAL, average_speed REAL, max_speed REAL,
        average_heartrate REAL, max_heartrate REAL, average_watts REAL, max_watts REAL,
        weighted_avg_watts REAL, average_cadence REAL, calories REAL, kudos_count INTEGER,
        suffer_score REAL, achievement_count INTEGER, pr_count INTEGER, trainer INTEGER,
        commute INTEGER, description TEXT, raw_json TEXT, synced_at TEXT)""")
    F.ensure_schema(conn)
    # exclusions.py's default rule (virtual rides < 160 W are hidden) would hide the 123 W Zwift sample and
    # change what these checks measure; switch it off in the TEST copy only.
    conn.execute("CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT)")
    conn.execute("INSERT OR REPLACE INTO config(key, value) VALUES ('exclude_rules', '[]')")
    conn.commit()
    return conn


def snapshot(conn, ids):
    q = ",".join("?" * len(ids))
    a = rows(conn, f"SELECT * FROM activities WHERE id IN ({q}) ORDER BY id", *ids)
    def norm(raw):                         # file name / external_id may differ between copies
        j = json.loads(raw)
        j.pop("external_id", None)
        j.get("fit", {}).pop("file_name", None)
        return j
    a = [r[:-2] + (norm(r[-2]),) for r in a]                      # without synced_at
    s = rows(conn, f"SELECT activity_id, watts_json FROM activity_streams WHERE activity_id IN ({q}) ORDER BY 1", *ids)
    e = rows(conn, f"SELECT * FROM power_efforts WHERE activity_id IN ({q}) ORDER BY 1,2", *ids)
    m = rows(conn, f"SELECT activity_id, np_watts FROM activity_metrics WHERE activity_id IN ({q}) ORDER BY 1", *ids)
    return a, s, e, m


def model_row(conn, aid):
    conn.row_factory = sqlite3.Row
    r = conn.execute("""SELECT a.*, m.np_watts FROM activities a LEFT JOIN activity_metrics m
                        ON m.activity_id = a.id WHERE a.id = ?""", (aid,)).fetchone()
    lm = LoadModel(conn)
    out = lm.activity(r)
    conn.row_factory = None
    return out


def import_one(conn, name, **kw):
    res = F.import_file(conn, S / name, **kw)
    conn.commit()
    return res


EXPECT = {   # file: (sport_type, trainer, has_power, km range, moving-min range, device)
    "Edge810-Vector-2013-08-16-15-35-10.fit": ("Ride", 0, True, (40, 43), (70, 80), "Garmin Edge 810"),
    "2019-02-17-062644-ELEMNT-297E-195-0.fit": ("Ride", 0, True, (77, 80), (200, 225), "Wahoo ELEMNT"),
    "null_compressed_speed_dist.fit": ("VirtualRide", 1, True, (12, 15), (28, 31), "Zwift"),
    "sample-activity-indoor-trainer.fit": ("Ride", 1, True, (0, 0.1), (34, 38), "Garmin Edge 800"),
    "activity-small-fenix2-run.fit": ("Run", 0, False, (8.5, 9.5), (44, 48), "Garmin fenix 2"),
    "developer-types-sample.fit": ("Run", 0, True, (6, 7.5), (55, 58), "Stryd"),
    "20170518-191602-1740899583.fit": ("Rowing", 1, False, (0, 8), (27, 29), None),
    "coros-pace-2-cycling-misaligned-fields.fit": ("Ride", 0, False, (30, 34), (150, 190), "COROS PACE 2"),
    "nick.fit": ("Ride", 0, False, (110, 117), (220, 250), None),
}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", type=Path, default=ROOT / "strava.db")
    a = ap.parse_args()
    if not S.is_dir() or not any(S.iterdir()):
        sys.exit("no samples: run bash tests/fetch_fit_samples.sh")
    tmp = Path(tempfile.mkdtemp(prefix="fit_test_"))
    src = a.db if a.db.exists() else None
    print(f"DB copy of {src or '(empty schema)'} in {tmp}")

    # ── 1. values per file ──────────────────────────────────────────────────────────────────
    print("\n1. import + plausibility")
    conn = fresh_db(src, tmp)
    before = rows(conn, "SELECT COUNT(*) FROM activities")[0][0]
    ids = {}
    for name, (sport, trainer, power, km, mins, dev) in EXPECT.items():
        res = import_one(conn, name)
        r = res[0]
        aid = r["activity_id"]
        ids[name] = aid
        row = dict(zip([c[1] for c in conn.execute("PRAGMA table_info(activities)")],
                       rows(conn, "SELECT * FROM activities WHERE id = ?", aid)[0]))
        raw = json.loads(row["raw_json"])
        print(f" {name}: {r['action']} {aid}\n      {r['summary']}")
        check(r["action"] == "inserted" and aid < 0 and abs(aid) < 2 ** 53, f"{name}: new negative JS-safe id")
        check(row["sport_type"] == sport and row["trainer"] == trainer,
              f"{name}: sport {row['sport_type']}/trainer {row['trainer']} == {sport}/{trainer}")
        check(km[0] <= (row["distance"] or 0) / 1000 <= km[1], f"{name}: distance {(row['distance'] or 0)/1000:.2f} km in {km}")
        check(mins[0] <= row["moving_time"] / 60 <= mins[1], f"{name}: moving {row['moving_time']/60:.1f} min in {mins}")
        check(row["moving_time"] <= row["elapsed_time"], f"{name}: moving <= elapsed")
        check(dev is None or raw["device_name"] == dev, f"{name}: device_name {raw['device_name']!r}")
        check(raw["source"] == "fit" and raw["external_id"] == name, f"{name}: raw_json source/external_id")
        if row["average_heartrate"]:
            check(60 < row["average_heartrate"] < 200 and row["average_heartrate"] <= row["max_heartrate"] <= 230,
                  f"{name}: HR {row['average_heartrate']}/{row['max_heartrate']} plausible")
        check(raw["device_watts"] == power, f"{name}: device_watts {raw['device_watts']}")
        st = rows(conn, "SELECT watts_json FROM activity_streams WHERE activity_id = ?", aid)
        eff = dict(rows(conn, "SELECT duration, watts FROM power_efforts WHERE activity_id = ?", aid))
        if power:
            w = json.loads(st[0][0])
            np_w = rows(conn, "SELECT np_watts FROM activity_metrics WHERE activity_id = ?", aid)[0][0]
            fit = raw["fit"]
            check(abs(len(w) - (fit["timer_time"] or len(w))) <= max(30, 0.03 * len(w)),
                  f"{name}: stream {len(w)} s vs timer {fit['timer_time']} s")
            check(np_w >= row["average_watts"] * 0.99, f"{name}: NP {np_w} >= avg {row['average_watts']}")
            if fit.get("device_avg_power"):
                check(abs(row["average_watts"] - fit["device_avg_power"]) <= max(3, 0.05 * fit["device_avg_power"]),
                      f"{name}: avg {row['average_watts']} W vs device {fit['device_avg_power']} W")
            if fit.get("device_np"):
                check(abs(np_w - fit["device_np"]) <= 0.03 * fit["device_np"],
                      f"{name}: NP {np_w} W vs device NP {fit['device_np']} W")
            durs = sorted(eff)
            check(durs and set(durs) <= set(F.POWER_DURATIONS), f"{name}: efforts at {durs}")
            check(all(eff[x] >= eff[y] for x, y in zip(durs, durs[1:])), f"{name}: efforts non-increasing")
            check(eff[5] <= row["max_watts"], f"{name}: 5 s best {eff[5]} <= max {row['max_watts']}")
        else:
            check(st and st[0][0] is None and eff == {-1: None}, f"{name}: no-power marker like daily_sync")
    check(rows(conn, "SELECT COUNT(*) FROM activities")[0][0] == before + len(EXPECT), "row count +%d" % len(EXPECT))

    # triathlon: 3 activities (transitions skipped), separate ids, chained FIT headers
    res = import_one(conn, "sample_mulitple_header.fit")
    check([r["summary"].split(" ·")[0] for r in res] == ["Swim", "Ride", "Run"] and len({r["activity_id"] for r in res}) == 3,
          f"triathlon -> {[r['summary'].split(' ·')[0] for r in res]}")
    tri_ids = [r["activity_id"] for r in res]

    # load model: power TSS for real bike power, never for running power
    lm = {n: model_row(conn, ids[n]) for n in ("Edge810-Vector-2013-08-16-15-35-10.fit",
                                               "null_compressed_speed_dist.fit", "developer-types-sample.fit")}
    for n, x in lm.items():
        print(f"      load model {n}: method={x['method']} tss={x['tss'] and round(x['tss'], 1)} IF={x['IF'] and round(x['IF'], 2)}")
    check(lm["Edge810-Vector-2013-08-16-15-35-10.fit"]["method"] == "power", "Edge810: power TSS")
    check(lm["null_compressed_speed_dist.fit"]["method"] == "power", "Zwift: power TSS")
    check(lm["developer-types-sample.fit"]["method"] == "hr", "Stryd run: hrTSS (running power ignored)")

    # ── 2. idempotent re-import (incl. .gz / .zip of the same bytes) ─────────────────────────
    print("\n2. idempotency")
    all_ids = list(ids.values()) + tri_ids
    snap = snapshot(conn, all_ids)
    counts = [rows(conn, f"SELECT COUNT(*) FROM {t}")[0][0] for t in ("activities", "activity_streams", "power_efforts", "activity_metrics", "fit_imports")]
    for name in EXPECT:
        import_one(conn, name)
    import_one(conn, "sample_mulitple_header.fit")
    z = tmp / "zwift.fit.gz"
    z.write_bytes(gzip.compress((S / "null_compressed_speed_dist.fit").read_bytes()))
    zz = tmp / "garmin_export.zip"
    with zipfile.ZipFile(zz, "w") as zf:
        zf.write(S / "Edge810-Vector-2013-08-16-15-35-10.fit", "12345_ACTIVITY.fit")
    rg = F.import_file(conn, z)
    rz = F.import_file(conn, zz)
    conn.commit()
    check(rg[0]["activity_id"] == ids["null_compressed_speed_dist.fit"], ".fit.gz -> same id")
    check(rz[0]["activity_id"] == ids["Edge810-Vector-2013-08-16-15-35-10.fit"], ".zip (Garmin export) -> same id")
    counts2 = [rows(conn, f"SELECT COUNT(*) FROM {t}")[0][0] for t in ("activities", "activity_streams", "power_efforts", "activity_metrics", "fit_imports")]
    snap2 = snapshot(conn, all_ids)
    same = snap == snap2
    check(counts == counts2, f"table counts unchanged {counts} -> {counts2}")
    check(same, "rows, streams, efforts, NP identical after re-import")

    # truncated copy of a file already imported complete: complete data kept
    cut = tmp / "Edge810-cut.fit"
    cut.write_bytes((S / "Edge810-Vector-2013-08-16-15-35-10.fit").read_bytes()[:90000])
    rc = F.import_file(conn, cut)
    conn.commit()
    check(rc[0]["action"] == "kept" and snapshot(conn, all_ids)[1:] == snap[1:],
          f"truncated copy (60 %) of an imported ride -> {rc[0]['action']}, data unchanged")

    # ── 3. duplicates → activity_duplicates (via dedupe.py), Strava rows untouched ──────────
    print("\n3. duplicates")
    import dedupe
    from datetime import datetime, timedelta
    conn = fresh_db(src, tmp)

    def strava_row(sid, name, sport, start_iso, mt, el, hr, watts, raw):
        conn.execute("""INSERT INTO activities (id, name, sport_type, start_date, start_date_local, distance,
                        moving_time, elapsed_time, average_heartrate, average_watts, trainer, commute, raw_json,
                        synced_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                     (sid, name, sport, start_iso, start_iso, 10000, mt, el, hr, watts, 0, 0, json.dumps(raw),
                      "2026-01-01"))
        conn.commit()
        return rows(conn, "SELECT * FROM activities WHERE id = ?", sid)[0]

    def dup_of(aid):
        r = rows(conn, "SELECT duplicate_of, reason FROM activity_duplicates WHERE activity_id = ?", aid)
        return r[0] if r else (None, None)

    def first_act(name):
        return F.build_activities(F.decode_fit((S / name).read_bytes()), name, "x")[0]["row"]

    def reimport(name):
        res = import_one(conn, name)
        d = F.reconcile(conn, res[0]["start_date"])
        conn.commit()
        return res[0], d

    # (a) Strava copy without power exists first (Zwift ride via watch) -> FIT row kept, Strava hidden
    zr = first_act("null_compressed_speed_dist.fit")
    sid = 990000000001
    before = strava_row(sid, "Zwift - Strava copy", "VirtualRide", zr["start_date"], 1790, 1810, None, None,
                        {"device_name": "Apple Watch Ultra 2", "device_watts": False})
    n0 = rows(conn, "SELECT COUNT(*) FROM activities")[0][0]
    r, d = reimport("null_compressed_speed_dist.fit")
    print(f"      Zwift: {r['action']} {r['activity_id']} -> {d.get(r['activity_id'])}; Strava row: {dup_of(sid)}")
    check(rows(conn, "SELECT COUNT(*) FROM activities")[0][0] == n0 + 1, "FIT stays its own activity (negative id)")
    check(dup_of(sid)[0] == r["activity_id"] and "power" in dup_of(sid)[1], "Strava copy without power hidden, kept by power")
    check(d.get(r["activity_id"]) == ("primary", sid), "reconcile reports FIT as primary")
    check(rows(conn, "SELECT * FROM activities WHERE id = ?", sid)[0] == before, "Strava row not modified")
    check(not rows(conn, "SELECT 1 FROM activity_streams WHERE activity_id = ?", sid), "no stream written to the Strava row")
    conn.row_factory = sqlite3.Row
    lm = LoadModel(conn)
    daily, _ = lm.daily(conn)
    conn.row_factory = None
    day = zr["start_date_local"][:10]
    hidden = {a for (a,) in rows(conn, "SELECT activity_id FROM activity_duplicates")}
    expect = sum(model_row(conn, a)["tss"] or 0 for (a,) in rows(
        conn, "SELECT id FROM activities WHERE substr(start_date_local, 1, 10) = ?", day) if a not in hidden)
    check(sid in hidden and abs(daily.get(day, 0) - expect) < 0.01,
          f"load model skips the hidden Strava copy ({daily.get(day, 0):.1f} TSS that day, FIT ride "
          f"{model_row(conn, r['activity_id'])['method']} TSS)")
    pairs = rows(conn, "SELECT * FROM activity_duplicates ORDER BY 1")
    reimport("null_compressed_speed_dist.fit")
    dedupe.run(conn)                                    # daily_sync's full scan must agree
    check([p[:3] for p in rows(conn, "SELECT * FROM activity_duplicates ORDER BY 1")] == [p[:3] for p in pairs],
          "re-import + full dedupe.run: identical pairs (no fight)")

    # (b) FIT first, Strava copy later from the same head unit, both with power -> Strava kept (tie)
    r, d = reimport("2019-02-17-062644-ELEMNT-297E-195-0.fit")
    fid = r["activity_id"]
    e = first_act("2019-02-17-062644-ELEMNT-297E-195-0.fit")
    st = (datetime.fromisoformat(e["start_date"].replace("Z", "+00:00")) + timedelta(seconds=60)).strftime("%Y-%m-%dT%H:%M:%SZ")
    check(d.get(fid) is None, "FIT alone: no pair yet")
    sid2 = 990000000002
    before2 = strava_row(sid2, "Gravel mit Freunden", "GravelRide", st, e["moving_time"], e["elapsed_time"] - 60, 124, 102,
                         {"device_name": "Wahoo ELEMNT", "device_watts": True})
    dedupe.run(conn)                                    # as in daily_sync after the Strava fetch
    check(dup_of(fid)[0] == sid2, f"Strava arrives later -> FIT copy hidden ({dup_of(fid)[1]})")
    d = F.reconcile(conn, e["start_date"])
    conn.commit()
    check(d.get(fid) == ("hidden", sid2) and rows(conn, "SELECT * FROM activities WHERE id = ?", sid2)[0] == before2,
          "reconcile agrees, Strava row unmodified")

    # (c) power only wins with >= 75 % of the moving time: Edge810 (77 min) inside a 160-min watch ride with HR
    e8 = first_act("Edge810-Vector-2013-08-16-15-35-10.fit")
    st = (datetime.fromisoformat(e8["start_date"].replace("Z", "+00:00")) - timedelta(minutes=10)).strftime("%Y-%m-%dT%H:%M:%SZ")
    strava_row(990000000003, "long watch ride", "Ride", st, 160 * 60, 165 * 60, 140, None, {"device_name": "Apple Watch Series 4"})
    r, d = reimport("Edge810-Vector-2013-08-16-15-35-10.fit")
    check(dup_of(r["activity_id"])[0] == 990000000003, f"77-min power ride inside 160-min HR ride -> FIT hidden ({dup_of(r['activity_id'])[1]})")

    # (d) other sport family -> no pair
    run = first_act("activity-small-fenix2-run.fit")
    strava_row(990000000004, "bike next to run", "Ride", run["start_date"], 2800, 2800, 120, None, {"device_name": "Garmin Edge 530"})
    r, d = reimport("activity-small-fenix2-run.fit")
    check(dup_of(r["activity_id"])[0] is None and dup_of(990000000004)[0] is None, "overlapping Ride and Run: no pair")

    # ── 4. broken / foreign files ───────────────────────────────────────────────────────────
    print("\n4. corrupt files")
    conn = fresh_db(src, tmp)
    n0 = rows(conn, "SELECT COUNT(*) FROM activities")[0][0]
    junk = tmp / "junk.fit"
    junk.write_bytes(b"\x0e\x10" + bytes(range(256)) * 4)
    for path, expect in [(S / "strava-android-app-201.10-b1218918.fit", "corrupt file"),
                         (S / "activity-unexpected-eof.fit", "no usable session"),
                         (S / "Settings.fit", "not an activity file"),
                         (junk, "not a FIT file")]:
        try:
            F.import_file(conn, path)
            check(False, f"{path.name}: should fail")
        except F.FitError as e:
            check(expect in str(e), f"{path.name}: FitError '{e}'")
    conn.rollback()
    rp = F.import_file(conn, S / "strava-android-app-201.10-b1218918.fit", allow_partial=True)
    check(json.loads(rows(conn, "SELECT raw_json FROM activities WHERE id = ?", rp[0]["activity_id"])[0][0])["fit"]["truncated"],
          "--allow-partial imports readable part, flagged truncated")
    conn.rollback()
    rc = F.import_file(conn, cut)
    conn.commit()
    check(rc[0]["action"] == "inserted" and "TRUNCATED" in rc[0]["summary"],
          f"truncated Edge810 (first 60 % of bytes) alone -> partial ride: {rc[0]['summary']}")
    check(rows(conn, "SELECT COUNT(*) FROM activities")[0][0] == n0 + 1, "only the truncated ride was stored")

    # ── 5. inbox ────────────────────────────────────────────────────────────────────────────
    print("\n5. inbox")
    conn = fresh_db(src, tmp)
    inbox = tmp / "inbox" / "fit"
    inbox.mkdir(parents=True)
    shutil.copy(S / "activity-small-fenix2-run.fit", inbox)
    shutil.copy(z, inbox / "zwift.fit.gz")
    shutil.copy(junk, inbox)
    (inbox / "notes.txt").write_text("ignored")
    res = F.import_inbox(conn, inbox)
    arch = list((tmp / "inbox" / "fit_archive").rglob("*"))
    failed = list((tmp / "inbox" / "fit_failed").iterdir())
    check([r["action"] for r in res].count("inserted") == 2 and [r["action"] for r in res].count("failed") == 1,
          f"inbox actions {[r['action'] for r in res]}")
    check(len([p for p in arch if p.is_file()]) == 2 and [p.name for p in failed] == ["junk.fit"]
          and [p.name for p in inbox.iterdir()] == ["notes.txt"], "files moved to fit_archive/YYYY-MM and fit_failed")

    # ── 6. CLI dry-run writes nothing ───────────────────────────────────────────────────────
    print("\n6. CLI --dry-run")
    db = tmp / "dry.db"
    if src:
        shutil.copy(src, db)
    else:
        fresh_db(None, tmp).close()
        db = sorted(tmp.glob("test_*.db"))[-1]
    before = db.read_bytes()
    rc = F.main([str(S / "Edge810-Vector-2013-08-16-15-35-10.fit"), str(S / "null_compressed_speed_dist.fit"),
                 "--db", str(db), "--dry-run"])
    check(rc == 0 and db.read_bytes() == before, "dry-run: exit 0, database file byte-identical")

    print(f"\n{'ALL CHECKS PASSED' if not FAILS else f'{len(FAILS)} FAILED'}")
    shutil.rmtree(tmp, ignore_errors=True)
    return 1 if FAILS else 0


if __name__ == "__main__":
    sys.exit(main())
