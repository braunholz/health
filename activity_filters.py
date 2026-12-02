"""Which activities the app ignores -- ONE rule for every reader.

An activity is *hidden* (no load, not in lists / tracks / coach / workout library)
when its id is in

  * ``activity_duplicates.activity_id``  -- second recording of a session (dedupe.py)
  * ``activity_excluded.activity_id``    -- not Christopher's / excluded by rule or
                                            by hand (exclusions.py)

Rows are never deleted from ``activities``; Strava re-syncs cannot undo either table.
Merged activity parts (merge_activities.py) are NOT hidden: their load still counts
(sum of the parts); only the display folds them into one activity.

Usage in SQL (``a`` = activities alias):

    f"SELECT ... FROM activities a WHERE ...{not_hidden_sql(conn)}"

Cloudflare / D1 port: the same rule is
    a.id NOT IN (SELECT activity_id FROM activity_duplicates
                 UNION SELECT activity_id FROM activity_excluded)
"""

HIDDEN_TABLES = ("activity_duplicates", "activity_excluded")


def _has_table(conn, name):
    return bool(conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
                             (name,)).fetchone())


def hidden_ids_sql(conn, duplicates=True):
    """Sub-select of hidden activity ids, or None when no hiding table exists yet.
    duplicates=False leaves out activity_duplicates (used by dedupe itself)."""
    tables = [t for t in HIDDEN_TABLES
              if (duplicates or t != "activity_duplicates") and _has_table(conn, t)]
    if not tables:
        return None
    return " UNION ".join(f"SELECT activity_id FROM {t}" for t in tables)


def not_hidden_sql(conn, col="a.id", duplicates=True):
    """' AND <col> NOT IN (...)' or '' -- append to a WHERE clause."""
    sub = hidden_ids_sql(conn, duplicates)
    return f" AND {col} NOT IN ({sub})" if sub else ""


def hidden_ids(conn, duplicates=True):
    """Set of hidden activity ids (for Python-side filtering)."""
    sub = hidden_ids_sql(conn, duplicates)
    return {r[0] for r in conn.execute(sub)} if sub else set()


# ── B83: the athlete's own marks (activity_marks: reason not_mine | exclude_metrics) ──
# not_mine ends up in activity_excluded (exclusions.apply) and is hidden like any exclusion. exclude_metrics keeps the
# activity in lists and load, but FTP / LTHR calibration, power curve, power profile and zone mix skip it.

def power_ignored_ids_sql(conn):
    """Sub-select of ids the power metrics skip: hidden activities + marked exclude_metrics (None when there is nothing)."""
    parts = [hidden_ids_sql(conn)]
    if _has_table(conn, "activity_marks"):
        parts.append("SELECT activity_id FROM activity_marks WHERE reason = 'exclude_metrics'")
    parts = [p for p in parts if p]
    return " UNION ".join(parts) if parts else None


def not_power_sql(conn, col="a.id"):
    """' AND <col> NOT IN (...)' for power metrics (hidden + exclude_metrics), or ''."""
    sub = power_ignored_ids_sql(conn)
    return f" AND {col} NOT IN ({sub})" if sub else ""


def power_ignored_ids(conn):
    sub = power_ignored_ids_sql(conn)
    return {r[0] for r in conn.execute(sub)} if sub else set()
