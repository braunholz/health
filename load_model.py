"""Shared training-load model.

Used by the Health tab (PMC), the Coach tab and the activity table in
export_static.py, and by the local Flask server (strava_server.py), so every
view shows the same TSS / CTL / ATL.

* Bike rides with a real power meter (Strava ``device_watts``):
      power TSS = hours x IF^2 x 100,  IF = NP / FTP at that date
  FTP at a date = best threshold estimate of the preceding 365 days, each effort weighted by age
      (see ftp_info): 95 % of 20-min power (shorter / longer efforts via simple factors), no decay for
      6 weeks, then -1 % per week down to -10 %; a manual value (ftp_override) always wins
  (outside any window with data: the nearest earlier window, else the first one).
* Everything else with heart rate:
      hrTSS = hours x IF_hr^2 x 100,  IF_hr = (avg HR - rest HR) / (LTHR - rest HR)
  E-bike motor watts and running power are never treated as cycling power.
* Threshold HR (LTHR) at a date, first match wins (see lthr_at):
    'override'          the newest app setting (coach_feedback type 'lthr', see
                        feedback_settings; value null = automatic, clears the config key),
                        else config key ``lthr_override`` (or the constructor argument)
    'power-calibrated'  rides with real power + HR (>= 20 min): each ride implies the
                        LTHR at which its hrTSS equals its power TSS,
                        LTHR_i = rest + (avg HR - rest) / IF; LTHR = median over the
                        preceding 365 days (median -> hrTSS and power TSS agree on the
                        typical ride, robust to HR drift / interval rides). Fewer than
                        10 rides in the window: the 10 most recent before the date,
                        else the first 10. Dates before the first power ride, or with
                        less than 90 days of power history, use the HR-only estimate.
    'hr-estimate'       no power data: mean of 0.89 x 95th-pct max HR and the mean
                        avg HR of the 3 hardest 40-90 min rides, both over the
                        preceding 365 days of non-commute bike rides
    'default'           0.89 x max HR (all-time 95th percentile)
* No HR and no real power: duration estimate (40 TSS/h, 20 TSS/h for commutes).
* Commute = e-bike ride, commute-flagged ride, or an unpowered bike ride shorter
  than 40 min and 15 km. Commutes count towards load but are reported separately.
"""
import bisect
import json
import math
import re
import sqlite3
from datetime import date, timedelta

BIKE = ("Ride", "GravelRide", "MountainBikeRide", "VirtualRide")


def _has_table(conn, name):
    return conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)
    ).fetchone() is not None


LTHR_RANGE = (120, 210)
MODE_PREFS = ("auto", "hr", "power")
TERMS_PREFS = ("expert", "plain")      # B65: plain-language terms (engine-only setting, see coach_engine.js _plainify)
FOCUS_PREFS = ("performance", "fitness", "health")   # B62: focus preset (engine-only setting)
STYLE_PREFS = ("balanced", "polarised", "sweetspot")  # B80: training style (engine-only setting)
CRUNCH_PREFS = ("on", "off")                         # B80: time-crunched mode
RHYTHM_PREFS = ("auto", "2+1", "3+1")                # B81: recovery rhythm
SPORT_PREFS = ("cycling", "running", "both")         # B85: sport mode
VENUE_PREFS = ("auto", "indoor", "outdoor")         # B82: indoor / outdoor per weekday
RUNPACE_RANGE = (150, 600)                           # B85: run threshold pace override, s/km


def clean_modules(m):
    """B62 Coach module overrides, same rules as cleanModules in cloud/src/model/load_model.js: {id: bool}; None = invalid."""
    if not isinstance(m, dict):
        return None
    return {k: v for k, v in list(m.items())[:40]
            if isinstance(k, str) and re.fullmatch(r"[A-Za-z]{1,24}", k) and isinstance(v, bool)}


def clean_venue(m):
    """B82 indoor / outdoor per weekday, same rules as cleanVenue in cloud/src/model/load_model.js:
    {"1".."7": auto|indoor|outdoor}; other days and values are dropped; None = invalid."""
    if not isinstance(m, dict):
        return None
    return {k: v for k, v in m.items() if isinstance(k, str) and re.fullmatch(r"[1-7]", k) and v in VENUE_PREFS}


STRENGTH_WHERE = ("home", "gym", "both")             # B92: strength profile
STRENGTH_EQUIP = ("mat", "band", "miniband", "dumbbells", "kettlebell", "barbell", "bench", "pullup", "swissball", "trx", "box",
                  "roller", "rower", "bodyweight")
STRENGTH_FOCUS = ("core", "strength", "resilience", "mobility", "bone")
STRENGTH_EXP = ("none", "some", "experienced")
STRENGTH_MIN = (15, 30, 45, 60)


def clean_strength(p):
    """B92 strength profile, same rules as cleanStrength in cloud/src/model/load_model.js and _spClean in coach_engine.js;
    None = not an object (invalid)."""
    if not isinstance(p, dict):
        return None
    num = lambda v: isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)
    def days(v):
        return sorted({int(d) for d in v if num(d) and float(d).is_integer() and 1 <= d <= 7}) if isinstance(v, list) else []
    def kg(v, lo, hi):
        if not num(v) or not lo <= v <= hi:
            return None
        r = math.floor(v * 2 + 0.5) / 2
        return int(r) if r == int(r) else r
    def lst(v, allowed):
        return [x for x in allowed if isinstance(v, list) and x in v]
    kb = sorted({k for k in (kg(v, 2, 48) for v in p.get("kbKg", [])) if k is not None})[:8] if isinstance(p.get("kbKg"), list) else []
    skip = []
    if isinstance(p.get("skip"), list):
        for x in p["skip"]:
            if isinstance(x, str) and re.fullmatch(r"[a-z][a-z0-9_]{1,31}", x) and x not in skip:
                skip.append(x)
    mins = p.get("minutes")
    return {
        "where": p.get("where") if p.get("where") in STRENGTH_WHERE else "home", "gym": p.get("gym") is True, "gymDays": days(p.get("gymDays")),
        "equip": lst(p.get("equip"), STRENGTH_EQUIP), "dbMax": kg(p.get("dbMax"), 1, 80),
        "dbKind": p.get("dbKind") if p.get("dbKind") in ("adjustable", "fixed") else None, "kbKg": kb,
        "minutes": int(mins) if num(mins) and mins in STRENGTH_MIN else None,
        "focus": lst(p.get("focus"), STRENGTH_FOCUS), "exp": p.get("exp") if p.get("exp") in STRENGTH_EXP else "some",
        "skip": skip[:40], "days": days(p.get("days")),
    }


def valid_setting(e: dict) -> bool:
    """App settings sent as coach feedback: {type:'lthr', value: 120-210 | null (automatic)}
    {type:'hrmode', value:'auto'|'hr'|'power'} and {type:'terms', value:'expert'|'plain'},
    {type:'focus', value:'performance'|'fitness'|'health'}, {type:'modules', modules:{id: bool}},
    {type:'style', value:'balanced'|'polarised'|'sweetspot'}, {type:'crunch', value:'on'|'off'},
    {type:'rhythm', value:'auto'|'2+1'|'3+1'}, {type:'sport', value:'cycling'|'running'|'both'},
    {type:'runpace', value: 150-600 s/km | null}, {type:'venue', venue:{'1'..'7': 'auto'|'indoor'|'outdoor'}}. Other types are not checked here."""
    t, v = e.get("type"), e.get("value")
    if t == "lthr":
        return v is None or (isinstance(v, (int, float)) and not isinstance(v, bool)
                             and LTHR_RANGE[0] <= v <= LTHR_RANGE[1])
    if t == "hrmode":
        return v in MODE_PREFS
    if t == "terms":
        return v in TERMS_PREFS
    if t == "focus":
        return v in FOCUS_PREFS
    if t == "style":
        return v in STYLE_PREFS
    if t == "crunch":
        return v in CRUNCH_PREFS
    if t == "rhythm":
        return v in RHYTHM_PREFS
    if t == "sport":
        return v in SPORT_PREFS
    if t == "runpace":
        return v is None or (isinstance(v, (int, float)) and not isinstance(v, bool)
                             and RUNPACE_RANGE[0] <= v <= RUNPACE_RANGE[1])
    if t == "venue":                    # B82
        return clean_venue(e.get("venue")) is not None
    if t == "strength":                 # B92: {strength: {...}} or value null (cleared)
        return ("value" in e and v is None) or clean_strength(e.get("strength")) is not None
    if t == "modules":                  # B62: {modules: {id: bool}} or value null (back to the preset)
        return ("value" in e and v is None) or clean_modules(e.get("modules")) is not None
    return True


EVENT_PRIOS = ("A", "B", "C")
EVENT_SPORTS = ("road", "gravel", "mtb", "granfondo", "tt", "run", "trail", "triathlon", "duathlon", "other")
EVENT_DISTANCES = ("5k", "10k", "hm", "m", "sprint", "olympic", "70.3", "full", "standard")   # B85


def clean_event(e: dict):
    """Race / event entry from the app (B08), same rules as eventFields in cloud/src/athlete_do.js:
    {type:'event', id, created, date, name, priority|value 'A'|'B'|'C', sport, duration_h | distance_km,
    elevation_m, notes}. Delete = the same id with value null (or without a priority). Returns the cleaned
    entry, or None when it can't be stored (an active event without a date)."""
    def num(v, lo, hi):
        if isinstance(v, bool) or v is None:
            return None
        try:
            f = float(v)
        except (TypeError, ValueError):
            return None
        return round(f, 2) if lo < f <= hi else None

    def text(v, n):
        if not isinstance(v, str):
            return ""
        return "".join(" " if ord(ch) < 32 or ord(ch) == 127 else ch for ch in v).strip()[:n]

    row = {"id": e["id"], "type": "event"}
    for k in ("created", "date"):
        if isinstance(e.get(k), str):
            row[k] = e[k]
    if e.get("priority") in EVENT_PRIOS:
        row["priority"] = e["priority"]
    if "value" in e:
        row["value"] = e["value"] if e["value"] in EVENT_PRIOS else None
    if row.get("value", "x") is None or (not row.get("priority") and not row.get("value")):
        row["value"] = None                       # deleted
        return row
    if not row.get("date"):
        return None
    name, notes = text(e.get("name"), 80), text(e.get("notes"), 500)
    if name:
        row["name"] = name
    if notes:
        row["notes"] = notes
    row["sport"] = e.get("sport") if e.get("sport") in EVENT_SPORTS else "other"
    for k, lo, hi in (("duration_h", 0, 48), ("distance_km", 0, 2000), ("elevation_m", -1, 20000)):
        v = num(e.get(k), lo, hi)
        if v is not None:
            row[k] = v
    if e.get("race_distance") in EVENT_DISTANCES:
        row["race_distance"] = e["race_distance"]
    return row


def clean_note(e: dict):
    """Free-text note (coach chat): {date, text up to 280 chars}; stored for context only. Same rules as noteFields in
    cloud/src/athlete_do.js. Delete = the same id with value None. Returns the cleaned entry or None."""
    row = {"id": e["id"], "type": "note"}
    if isinstance(e.get("created"), str):
        row["created"] = e["created"]
    if "value" in e and e["value"] is None:
        row["value"] = None
        return row
    text = e.get("text")
    text = "".join(" " if (ord(ch) < 32 or ord(ch) == 127) else ch for ch in text).strip()[:280] if isinstance(text, str) else ""
    if not _iso_day(e.get("date")) or not text:
        return None
    row.update({"date": e["date"], "text": text})
    return row


PLAN_TYPES = ("block", "week_easy", "long_day", "hours_week", "move", "skip")
BLOCK_REASONS = ("holiday", "travel", "illness", "other")


def _iso_day(v) -> bool:
    if not isinstance(v, str) or len(v) != 10:
        return False
    try:
        return date.fromisoformat(v).isoformat() == v
    except ValueError:
        return False


def clean_plan(e: dict):
    """Season plan input from the app (B59), same rules as planFields in cloud/src/athlete_do.js:
    block {from, to, reason holiday|travel|illness|other} (1-60 days), week_easy {monday}, long_day {weekday 1-7 | None},
    hours_week {monday?, hours 0-40 | None}, move {from, to}, skip {date}. Delete = the same id with value None.
    'date' is the last day the entry matters (block: to, move: the later day). Returns the cleaned entry or None."""
    def num(v):
        if isinstance(v, bool) or v is None:
            return None
        try:
            return float(v)
        except (TypeError, ValueError):
            return None

    t = e.get("type")
    row = {"id": e["id"], "type": t}
    if isinstance(e.get("created"), str):
        row["created"] = e["created"]
    if "value" in e and e["value"] is None:
        row["value"] = None                       # deleted
        return row
    if t == "block":
        f, to = e.get("from"), e.get("to")
        if not (_iso_day(f) and _iso_day(to)) or to < f or (date.fromisoformat(to) - date.fromisoformat(f)).days > 59:
            return None
        row.update({"from": f, "to": to, "date": to, "reason": e.get("reason") if e.get("reason") in BLOCK_REASONS else "other"})
    elif t == "week_easy":
        if not _iso_day(e.get("monday")):
            return None
        row.update({"monday": e["monday"], "date": e["monday"]})
    elif t == "long_day":
        w = e.get("weekday")
        if w is None:
            row["weekday"] = None
        else:
            v = num(w)
            if v is None or v != int(v) or not 1 <= v <= 7:
                return None
            row["weekday"] = int(v)
    elif t == "hours_week":
        h = e.get("hours")
        if h is None:
            row["hours"] = None
        else:
            v = num(h)
            if v is None or not 0 <= v <= 40:
                return None
            q = round(v * 4) / 4
            row["hours"] = int(q) if q == int(q) else q
        if e.get("monday") is not None:
            if not _iso_day(e["monday"]):
                return None
            row.update({"monday": e["monday"], "date": e["monday"]})
    elif t == "move":
        f, to = e.get("from"), e.get("to")
        if not (_iso_day(f) and _iso_day(to)) or f == to:
            return None
        row.update({"from": f, "to": to, "date": max(f, to)})
    elif t == "skip":
        if not _iso_day(e.get("date")):
            return None
        row["date"] = e["date"]
    else:
        return None
    return row


def feedback_settings(conn) -> dict:
    """Newest valid 'lthr' / 'hrmode' entry from coach_feedback (the app's Training settings).
    Returns {'lthr': {'value': 158 | None} | None, 'hrmode': 'auto'|'hr'|'power' | None};
    None = never set in the app, so the config keys apply."""
    out = {"lthr": None, "hrmode": None}
    if not _has_table(conn, "coach_feedback"):
        return out
    for t in ("lthr", "hrmode"):
        for (raw,) in conn.execute(
                "SELECT json FROM coach_feedback WHERE type=? ORDER BY created DESC", (t,)):
            try:
                e = json.loads(raw)
            except (TypeError, ValueError):
                continue
            if isinstance(e, dict) and valid_setting(e):
                out[t] = {"value": e.get("value")} if t == "lthr" else e["value"]
                break
    return out


# FTP estimate (B09). Keep in sync with cloud/src/model/load_model.js (parity test).
FTP_FACTORS = {300: 0.72, 600: 0.85, 1200: 0.95, 1800: 0.98, 3600: 1.0}   # FTP = best power x factor
FTP_DECAY_START = 42        # days: efforts up to 6 weeks old count fully
FTP_DECAY_WEEKLY = 0.01     # then -1 % per week ...
FTP_DECAY_CAP = 0.10        # ... down to at most -10 % (the floor)
FTP_QUALIFY = 0.95          # a "hard effort" is within 5 % of the best (decayed) estimate
FTP_BREAKTHROUGH_DAYS = 21  # a new best within 3 weeks that beats the older efforts by > 2 %
FTP_BREAKTHROUGH_GAIN = 1.02


def _ftp_decay(age):
    """Weight of an effort that is `age` days old (1.0 .. 1 - FTP_DECAY_CAP)."""
    return 1.0 - min(FTP_DECAY_CAP, max(0, age - FTP_DECAY_START) * FTP_DECAY_WEEKLY / 7)


class LoadModel:
    LTHR_MIN_RIDES = 10

    def __init__(self, conn, ftp_override=None, lthr_override=None, today=None):
        from activity_filters import not_hidden_sql, not_power_sql
        hrs = sorted(r[0] for r in conn.execute(
            "SELECT max_heartrate FROM activities a WHERE max_heartrate > 0" + not_hidden_sql(conn)))
        # 95th percentile: the raw maximum contains sensor spikes (240-254 bpm)
        self.max_hr = int(hrs[int(len(hrs) * 0.95)]) if hrs else 190
        self.rest_hr = 50.0
        if _has_table(conn, "health_metrics"):
            rh = [r[0] for r in conn.execute(
                "SELECT resting_hr FROM health_metrics WHERE resting_hr > 0 "
                "ORDER BY date DESC LIMIT 60")]
            if rh:
                self.rest_hr = float(sorted(rh)[len(rh) // 2])
        self.lthr_default = round(self.max_hr * 0.89)
        self.lthr = self.lthr_default          # provisional; set from lthr_at() below
        if not ftp_override and _has_table(conn, "config"):      # manual FTP in config (like lthr_override)
            row = conn.execute("SELECT value FROM config WHERE key='ftp_override'").fetchone()
            if row and row[0]:
                try:
                    ftp_override = json.loads(row[0])
                except Exception:
                    ftp_override = row[0]
        try:
            self.ftp_override = float(ftp_override) if ftp_override else None
        except (TypeError, ValueError):
            self.ftp_override = None

        self._p20 = []          # [(date, FTP estimate of the day's best effort)], see FTP_FACTORS
        if _has_table(conn, "power_efforts"):
            ph, dph = ",".join("?" * len(BIKE)), ",".join("?" * len(FTP_FACTORS))
            best = {}
            for d, dur, w in conn.execute(f"""
                    SELECT substr(a.start_date_local, 1, 10) AS d, pe.duration, MAX(pe.watts)
                    FROM power_efforts pe JOIN activities a ON a.id = pe.activity_id
                    WHERE pe.duration IN ({dph}) AND pe.watts > 0 AND a.sport_type IN ({ph}){not_power_sql(conn)}
                    GROUP BY d, pe.duration""", (*FTP_FACTORS, *BIKE)):
                best[d] = max(best.get(d, 0), w * FTP_FACTORS[dur])
            self._p20 = sorted(best.items())
        self._dates = [d for d, _ in self._p20]
        self._cache = {}
        self._info_cache = {}
        last = conn.execute("SELECT MAX(start_date_local) FROM activities").fetchone()[0]
        last = last[:10] if last else None
        # "now" for the current estimate: today (so a pause without rides decays it), never before the last activity
        self.today = (today.isoformat() if isinstance(today, date) else today) or date.today().isoformat()
        ref = max(last, self.today) if last else None
        self.ftp_info = self.ftp_info_at(ref) if ref else None
        self.ftp = self.ftp_info["ftp"] if self.ftp_info else None

        app = feedback_settings(conn)["lthr"]
        if lthr_override is None and app is not None:
            lthr_override = app["value"]           # set in the app; None = automatic
        elif lthr_override is None and _has_table(conn, "config"):
            row = conn.execute("SELECT value FROM config WHERE key='lthr_override'").fetchone()
            if row and row[0]:
                try:
                    lthr_override = json.loads(row[0])
                except Exception:
                    lthr_override = row[0]
        try:
            self.lthr_override = float(lthr_override) if lthr_override else None
        except (TypeError, ValueError):
            self.lthr_override = None
        self._calib_hr_points(conn)
        self._lthr_cache = {}
        self.lthr, self.lthr_method = self.lthr_at(last[:10]) if last else (self.lthr_default, "default")
        # the calibrated value without any override ("Automatic" in the app settings)
        self.lthr_auto, self.lthr_auto_method = (self.lthr_calibrated(last[:10]) if last
                                                 else (self.lthr_default, "default"))

    # ── threshold heart rate ─────────────────────────────────────────────────
    def _calib_hr_points(self, conn):
        """Per-ride inputs for lthr_at: implied LTHR of rides with real power + HR,
        and avg / max HR of non-commute bike rides (for the HR-only estimate)."""
        np_join = ("LEFT JOIN activity_metrics m ON m.activity_id = a.id"
                   if _has_table(conn, "activity_metrics") else "")
        np_col = "m.np_watts" if np_join else "NULL"
        from activity_filters import not_hidden_sql, power_ignored_ids
        no_power = power_ignored_ids(conn)       # B83: hidden + marked exclude_metrics
        ph = ",".join("?" * len(BIKE))
        self._lt_pts, self._hr_pts = [], []     # [(date, implied LTHR)], [(date, avg, max, secs)]
        cur = conn.cursor()
        cur.row_factory = sqlite3.Row           # activity() reads columns by name
        for r in cur.execute(f"""
                SELECT a.id, a.sport_type, a.start_date_local, a.moving_time, a.distance,
                       a.average_heartrate, a.max_heartrate, a.average_watts, a.commute,
                       a.raw_json, {np_col} AS np_watts
                FROM activities a {np_join}
                WHERE a.start_date_local IS NOT NULL AND a.average_heartrate > 0
                  AND a.sport_type IN ({ph}){not_hidden_sql(conn)}
                ORDER BY a.start_date_local""", BIKE):
            x = self.activity(r)
            d, hr, mt = r["start_date_local"][:10], r["average_heartrate"], r["moving_time"] or 0
            if x["method"] == "power" and r["id"] not in no_power and mt >= 1200 and x["IF"] and 0.3 <= x["IF"] <= 1.3 \
                    and hr > self.rest_hr + 10:
                self._lt_pts.append((d, self.rest_hr + (hr - self.rest_hr) / x["IF"]))
            if not x["commute"]:
                self._hr_pts.append((d, hr, r["max_heartrate"] or 0, mt))
        self._lt_dates = [d for d, _ in self._lt_pts]
        self._hr_dates = [p[0] for p in self._hr_pts]

    @staticmethod
    def _window(dates, end_iso, days=365):
        lo = (date.fromisoformat(end_iso) - timedelta(days=days)).isoformat()
        return bisect.bisect_right(dates, lo), bisect.bisect_right(dates, end_iso)

    @staticmethod
    def _median(v):
        v = sorted(v)
        n = len(v)
        return v[n // 2] if n % 2 else (v[n // 2 - 1] + v[n // 2]) / 2

    def lthr_power(self, d):
        """Power-calibrated LTHR at date d (None without enough power + HR rides)."""
        N, pts = self.LTHR_MIN_RIDES, self._lt_pts
        if len(pts) < N:
            return None
        i, j = self._window(self._lt_dates, d)
        # before the first power ride, or < 90 days of power history (FTP from a short history is
        # usually too low, which inflates IF and drags the implied LTHR down): use the HR estimate
        if j == 0 or self._lt_dates[0] > (date.fromisoformat(d) - timedelta(days=90)).isoformat():
            return None
        sel = pts[i:j] if j - i >= N else pts[max(0, j - N):j] if j >= N else pts[:N]
        return self._median([v for _, v in sel])

    def lthr_hr_estimate(self, d):
        """LTHR from heart rate alone at date d (None without enough rides)."""
        N, pts = self.LTHR_MIN_RIDES, self._hr_pts
        if len(pts) < N:
            return None
        i, j = self._window(self._hr_dates, d)
        sel = pts[i:j] if j - i >= N else pts[max(0, j - 3 * N):j] if j >= N else pts[:3 * N]
        est = []
        mx = sorted(p[2] for p in sel if p[2] > 0)
        if len(mx) >= N:
            est.append(0.89 * mx[min(len(mx) - 1, int(len(mx) * 0.95))])
        top = sorted(p[1] for p in sel if 2400 <= p[3] <= 5400)[-3:]
        if len(top) == 3:
            est.append(sum(top) / 3)
        return sum(est) / len(est) if est else None

    def lthr_at(self, d):
        """(LTHR in bpm, method) at date d (ISO). method: 'override' |
        'power-calibrated' | 'hr-estimate' | 'default'."""
        if self.lthr_override:
            return round(self.lthr_override), "override"
        return self.lthr_calibrated(d)

    def lthr_calibrated(self, d):
        """lthr_at without the override: 'power-calibrated' | 'hr-estimate' | 'default'."""
        if d not in self._lthr_cache:
            v, how = self.lthr_power(d), "power-calibrated"
            if v is None:
                v, how = self.lthr_hr_estimate(d), "hr-estimate"
            if v is None:
                v, how = self.lthr_default, "default"
            # keep it physiological: between rest HR + 30 and max HR
            v = min(max(v, self.rest_hr + 30), self.max_hr)
            self._lthr_cache[d] = (round(v), how)
        return self._lthr_cache[d]

    def _efforts(self, end_iso):
        """[(date, estimate)] of the 365 days up to end_iso."""
        lo = (date.fromisoformat(end_iso) - timedelta(days=365)).isoformat()
        i, j = bisect.bisect_left(self._dates, lo), bisect.bisect_right(self._dates, end_iso)
        return self._p20[i:j]

    def ftp_info_at(self, d):
        """The threshold estimate at date d (ISO) and how far to trust it:
          {ftp, raw, source: 'auto'|'manual'|'none', confidence: 'high'|'medium'|'low'|'manual'|None,
           last_hard, age_days, hard_84d, decay_pct, breakthrough: {date, ftp, prior} | None}
        Every effort of the last 365 days gives an estimate (power x FTP_FACTORS[duration]); it counts
        fully for 6 weeks, then loses 1 % per week (at most 10 %). FTP = the best weighted estimate, so
        a new best effort raises it at once and a pause lowers it gently. A "hard effort" is one within
        5 % of that best. Confidence: high = a hard effort in the last 6 weeks and 2+ in 12 weeks,
        medium = a hard effort in the last 12 weeks, low = older or none. A manual value always wins."""
        if self.ftp_override:
            return {"ftp": self.ftp_override, "raw": self.ftp_override, "source": "manual", "confidence": "manual",
                    "last_hard": None, "age_days": None, "hard_84d": 0, "decay_pct": 0, "breakthrough": None}
        if not self._p20:
            return {"ftp": None, "raw": None, "source": "none", "confidence": None,
                    "last_hard": None, "age_days": None, "hard_84d": 0, "decay_pct": 0, "breakthrough": None}
        if d in self._info_cache:
            return self._info_cache[d]
        eff = self._efforts(d)
        if not eff:      # nothing in the last year: the last year before the newest effort, aged from d
            j = bisect.bisect_right(self._dates, d)
            anchor = self._dates[j - 1] if j > 0 else (
                date.fromisoformat(self._dates[0]) + timedelta(days=365)).isoformat()
            eff = self._efforts(anchor)
        d0 = date.fromisoformat(d)
        rows = []        # (date, age, estimate, weighted)
        for e_d, w in eff:
            age = max(0, (d0 - date.fromisoformat(e_d)).days)
            rows.append((e_d, age, w, w * _ftp_decay(age)))
        top = max(r[3] for r in rows)
        raw = max(r[2] for r in rows)
        hard = [r for r in rows if r[3] >= FTP_QUALIFY * top]
        newest = min(hard, key=lambda r: r[1])
        n84 = sum(1 for r in hard if r[1] <= 84)
        conf = ("high" if newest[1] <= 42 and n84 >= 2 else "medium" if newest[1] <= 84 else "low")
        bt = None
        recent = [r for r in rows if r[1] <= FTP_BREAKTHROUGH_DAYS]
        older = [r for r in rows if r[1] > FTP_BREAKTHROUGH_DAYS]
        if recent and older:
            prior = max(r[3] for r in older)
            best = max(recent, key=lambda r: r[3])
            if best[3] > prior * FTP_BREAKTHROUGH_GAIN:
                bt = {"date": best[0], "ftp": round(best[3], 1), "prior": round(prior, 1)}
        info = {"ftp": round(top, 1), "raw": round(raw, 1), "source": "auto", "confidence": conf,
                "last_hard": newest[0], "age_days": newest[1], "hard_84d": n84,
                "decay_pct": round((1 - top / raw) * 100, 1), "breakthrough": bt}
        self._info_cache[d] = info
        return info

    def ftp_at(self, d):
        return self.ftp_info_at(d)["ftp"]

    def activity(self, r):
        """r: mapping with sport_type, start_date_local, moving_time, distance,
        average_heartrate, average_watts, commute, raw_json, np_watts.
        Returns {tss, method, IF, np, ftp, real_power, commute} (tss None if < 1 min)."""
        mt = r["moving_time"] or 0
        sport = r["sport_type"] or ""
        try:
            j = json.loads(r["raw_json"] or "{}")
        except Exception:
            j = {}
        hr = r["average_heartrate"] or 0
        dist = r["distance"] or 0
        real_power = (sport in BIKE and bool(j.get("device_watts"))
                      and (r["average_watts"] or 0) > 0)
        commute = (sport == "EBikeRide" or bool(r["commute"])
                   or (sport in BIKE and not real_power and mt < 40 * 60 and dist < 15000))
        out = {"tss": None, "method": None, "IF": None, "np": None, "ftp": None,
               "real_power": real_power, "commute": commute}
        if mt < 60:
            return out
        h = mt / 3600
        ftp = self.ftp_at((r["start_date_local"] or "")[:10]) if real_power else None
        if real_power and ftp:
            np_w = r["np_watts"] or j.get("weighted_average_watts") or r["average_watts"]
            IF = np_w / ftp
            out.update(tss=h * IF * IF * 100, method="power", IF=IF, np=np_w, ftp=ftp)
        elif hr > 0:
            lthr = (self.lthr_at((r["start_date_local"] or "")[:10] or date.today().isoformat())[0]
                    if hasattr(self, "_lthr_cache") else self.lthr)
            ifh = max(0.0, (hr - self.rest_hr) / max(1.0, lthr - self.rest_hr))
            out.update(tss=h * ifh * ifh * 100, method="hr", lthr=lthr)
        else:
            out.update(tss=h * (20 if commute else 40), method="est")
        return out

    def daily(self, conn):
        """({date: tss}, {date: training tss without commutes}) over all activities."""
        np_join = ("LEFT JOIN activity_metrics m ON m.activity_id = a.id"
                   if _has_table(conn, "activity_metrics") else "")
        np_col = "m.np_watts" if np_join else "NULL"
        from activity_filters import not_hidden_sql   # duplicates + excluded rides
        no_dup = not_hidden_sql(conn)
        daily, train = {}, {}
        for r in conn.execute(f"""
                SELECT a.sport_type, a.start_date_local, a.moving_time, a.distance,
                       a.average_heartrate, a.average_watts, a.commute, a.raw_json,
                       {np_col} AS np_watts
                FROM activities a {np_join}
                WHERE a.start_date_local IS NOT NULL{no_dup}"""):
            x = self.activity(r)
            if x["tss"] is None:
                continue
            d = r["start_date_local"][:10]
            daily[d] = daily.get(d, 0.0) + x["tss"]
            if not x["commute"]:
                train[d] = train.get(d, 0.0) + x["tss"]
        return daily, train
