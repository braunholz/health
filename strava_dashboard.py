#!/usr/bin/env python3
"""
Health Activities Dashboard — Streamlit web app.

Run: streamlit run strava_dashboard.py
"""
import json
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx
import pandas as pd
import plotly.express as px
import plotly.graph_objects as go
import streamlit as st

# ── Strava auth helpers (credentials from .env / environment) ────────────────
sys.path.insert(0, str(Path(__file__).parent))
from strava_auth import (
    STRAVA_CLIENT_ID,
    STRAVA_CLIENT_SECRET,
    ACCOUNT_LABEL,
    get_oauth_token,
    get_valid_token,
    api_get,
)

ACTIVITIES_CACHE = Path(__file__).parent / "activities_cache.json"

# ── Page config ───────────────────────────────────────────────────────────────
st.set_page_config(
    page_title="Health Dashboard",
    page_icon="🚴",
    layout="wide",
)

st.title("🚴 Health Dashboard")


# ── Auth ──────────────────────────────────────────────────────────────────────
@st.cache_resource(show_spinner=False)
def get_token() -> str | None:
    token = get_valid_token(STRAVA_CLIENT_ID, STRAVA_CLIENT_SECRET)
    return token


def require_auth() -> str:
    token = get_token()
    if token:
        return token

    st.warning("Not authenticated. Click the button below to authorize.")
    if st.button("Authorize"):
        with st.spinner("Opening browser for OAuth…"):
            try:
                tok = get_oauth_token(
                    STRAVA_CLIENT_ID, STRAVA_CLIENT_SECRET, ACCOUNT_LABEL
                )
                st.cache_resource.clear()
                st.success("Authorized! Reload the page.")
                st.rerun()
            except Exception as e:
                st.error(f"Auth failed: {e}")
    st.stop()


# ── Activity fetch ────────────────────────────────────────────────────────────
def fetch_all_activities(token: str, force_refresh: bool = False) -> list[dict]:
    if not force_refresh and ACTIVITIES_CACHE.exists():
        cached = json.loads(ACTIVITIES_CACHE.read_text())
        age_hours = (time.time() - cached["fetched_at"]) / 3600
        if age_hours < 6:
            return cached["activities"]

    acts, page = [], 1
    progress = st.progress(0, text="Fetching activities…")
    while True:
        try:
            batch = api_get(token, "/athlete/activities", {"page": page, "per_page": 200})
        except Exception as e:
            st.warning(f"Fetch stopped at page {page}: {e}")
            break
        if not batch:
            break
        acts.extend(batch)
        progress.progress(min(page / 20, 0.95), text=f"Fetched {len(acts)} activities…")
        if len(batch) < 200:
            break
        page += 1
    progress.empty()

    ACTIVITIES_CACHE.write_text(json.dumps({"fetched_at": time.time(), "activities": acts}))
    return acts


# ── Data prep ─────────────────────────────────────────────────────────────────
SPORT_ICONS = {
    "Run": "🏃",
    "Ride": "🚴",
    "VirtualRide": "🖥️",
    "Swim": "🏊",
    "Walk": "🚶",
    "Hike": "🥾",
    "WeightTraining": "🏋️",
    "Yoga": "🧘",
    "Workout": "💪",
}


def build_df(activities: list[dict]) -> pd.DataFrame:
    rows = []
    for a in activities:
        sport = a.get("sport_type") or a.get("type", "Other")
        rows.append(
            {
                "id": a["id"],
                "name": a.get("name", ""),
                "sport": sport,
                "icon": SPORT_ICONS.get(sport, "🏅"),
                "date": pd.to_datetime(a.get("start_date_local", ""), errors="coerce"),
                "distance_km": round((a.get("distance") or 0) / 1000, 2),
                "duration_min": round((a.get("moving_time") or 0) / 60, 1),
                "elevation_m": round(a.get("total_elevation_gain") or 0, 1),
                "avg_hr": a.get("average_heartrate"),
                "avg_watts": a.get("average_watts"),
                "kudos": a.get("kudos_count", 0),
                "calories": a.get("calories") or a.get("kilojoules"),
                "suffer_score": a.get("suffer_score"),
            }
        )
    df = pd.DataFrame(rows)
    if df.empty:
        return df
    df["date"] = pd.to_datetime(df["date"])
    df = df.dropna(subset=["date"]).sort_values("date", ascending=False)
    df["week"] = df["date"].dt.to_period("W").apply(lambda p: p.start_time)
    df["month"] = df["date"].dt.to_period("M").apply(lambda p: p.start_time)
    df["year"] = df["date"].dt.year
    return df


# ── Main ──────────────────────────────────────────────────────────────────────
token = require_auth()

# Sidebar controls
with st.sidebar:
    st.header("Controls")
    if st.button("Refresh activities"):
        ACTIVITIES_CACHE.unlink(missing_ok=True)
        st.cache_resource.clear()
        st.rerun()

    sport_filter = st.multiselect("Sport type", options=[], key="sport_filter_placeholder")

with st.spinner("Loading activities…"):
    raw = fetch_all_activities(token)

if not raw:
    st.error("No activities found.")
    st.stop()

df = build_df(raw)

# Update sidebar sport filter now that we have data
all_sports = sorted(df["sport"].unique())
with st.sidebar:
    sport_filter = st.multiselect("Sport type", options=all_sports, default=all_sports, key="sport_filter")

    year_options = ["All"] + sorted(df["year"].unique(), reverse=True)
    year_filter = st.selectbox("Year", options=year_options)

    granularity = st.radio("Chart granularity", ["Weekly", "Monthly"], index=1)

# Apply filters
fdf = df[df["sport"].isin(sport_filter)]
if year_filter != "All":
    fdf = fdf[fdf["year"] == int(year_filter)]

if fdf.empty:
    st.warning("No activities match the current filters.")
    st.stop()

# ── KPI row ───────────────────────────────────────────────────────────────────
k1, k2, k3, k4, k5 = st.columns(5)
k1.metric("Activities", f"{len(fdf):,}")
k2.metric("Distance", f"{fdf['distance_km'].sum():,.0f} km")
k3.metric("Time", f"{fdf['duration_min'].sum() / 60:,.0f} h")
k4.metric("Elevation", f"{fdf['elevation_m'].sum():,.0f} m")
k5.metric("Kudos", f"{fdf['kudos'].sum():,}")

st.divider()

# ── Row 1: Sport breakdown + Distance over time ───────────────────────────────
col_left, col_right = st.columns([1, 2])

with col_left:
    st.subheader("Sport breakdown")
    sport_counts = (
        fdf.groupby("sport")
        .agg(count=("id", "count"), km=("distance_km", "sum"))
        .reset_index()
        .sort_values("count", ascending=False)
    )
    sport_counts["label"] = sport_counts.apply(
        lambda r: f"{SPORT_ICONS.get(r['sport'], '🏅')} {r['sport']}", axis=1
    )
    fig_pie = px.pie(
        sport_counts,
        names="label",
        values="count",
        hole=0.4,
        color_discrete_sequence=px.colors.qualitative.Set2,
    )
    fig_pie.update_traces(textposition="inside", textinfo="percent+label")
    fig_pie.update_layout(showlegend=False, margin=dict(t=10, b=10))
    st.plotly_chart(fig_pie, use_container_width=True)

with col_right:
    st.subheader("Distance over time")
    time_col = "week" if granularity == "Weekly" else "month"
    time_df = (
        fdf.groupby([time_col, "sport"])["distance_km"]
        .sum()
        .reset_index()
        .rename(columns={time_col: "period"})
    )
    fig_bar = px.bar(
        time_df,
        x="period",
        y="distance_km",
        color="sport",
        labels={"distance_km": "Distance (km)", "period": ""},
        color_discrete_sequence=px.colors.qualitative.Set2,
    )
    fig_bar.update_layout(margin=dict(t=10, b=10), legend_title="Sport")
    st.plotly_chart(fig_bar, use_container_width=True)

# ── Row 2: Activity count + Elevation ────────────────────────────────────────
col_l2, col_r2 = st.columns(2)

with col_l2:
    st.subheader("Activity count")
    count_df = (
        fdf.groupby([("week" if granularity == "Weekly" else "month"), "sport"])["id"]
        .count()
        .reset_index()
    )
    count_df.columns = ["period", "sport", "count"]
    fig_count = px.bar(
        count_df,
        x="period",
        y="count",
        color="sport",
        labels={"count": "Activities", "period": ""},
        color_discrete_sequence=px.colors.qualitative.Set2,
    )
    fig_count.update_layout(margin=dict(t=10, b=10), legend_title="Sport")
    st.plotly_chart(fig_count, use_container_width=True)

with col_r2:
    st.subheader("Elevation gain")
    elev_df = (
        fdf.groupby([("week" if granularity == "Weekly" else "month"), "sport"])["elevation_m"]
        .sum()
        .reset_index()
    )
    elev_df.columns = ["period", "sport", "elevation_m"]
    fig_elev = px.area(
        elev_df,
        x="period",
        y="elevation_m",
        color="sport",
        labels={"elevation_m": "Elevation (m)", "period": ""},
        color_discrete_sequence=px.colors.qualitative.Set2,
    )
    fig_elev.update_layout(margin=dict(t=10, b=10), legend_title="Sport")
    st.plotly_chart(fig_elev, use_container_width=True)

# ── Row 3: Heart rate + Power (if available) ──────────────────────────────────
hr_df = fdf.dropna(subset=["avg_hr"])
watts_df = fdf.dropna(subset=["avg_watts"])

if not hr_df.empty or not watts_df.empty:
    col_l3, col_r3 = st.columns(2)

    if not hr_df.empty:
        with col_l3:
            st.subheader("Avg heart rate over time")
            fig_hr = px.scatter(
                hr_df.sort_values("date"),
                x="date",
                y="avg_hr",
                color="sport",
                trendline="lowess",
                hover_data=["name", "distance_km"],
                labels={"avg_hr": "Avg HR (bpm)", "date": ""},
                color_discrete_sequence=px.colors.qualitative.Set2,
            )
            fig_hr.update_layout(margin=dict(t=10, b=10))
            st.plotly_chart(fig_hr, use_container_width=True)

    if not watts_df.empty:
        with col_r3:
            st.subheader("Avg power over time")
            fig_w = px.scatter(
                watts_df.sort_values("date"),
                x="date",
                y="avg_watts",
                color="sport",
                trendline="lowess",
                hover_data=["name", "distance_km"],
                labels={"avg_watts": "Avg Power (W)", "date": ""},
                color_discrete_sequence=px.colors.qualitative.Set2,
            )
            fig_w.update_layout(margin=dict(t=10, b=10))
            st.plotly_chart(fig_w, use_container_width=True)

# ── Row 4: Year-over-year distance ───────────────────────────────────────────
st.subheader("Year-over-year distance by month")
yoy = (
    df[df["sport"].isin(sport_filter)]  # use unfiltered year for YoY
    .groupby([df["date"].dt.month, "year"])["distance_km"]
    .sum()
    .reset_index()
)
yoy.columns = ["month_num", "year", "distance_km"]
yoy["month_name"] = yoy["month_num"].apply(lambda m: datetime(2000, m, 1).strftime("%b"))
fig_yoy = px.line(
    yoy,
    x="month_name",
    y="distance_km",
    color=yoy["year"].astype(str),
    markers=True,
    labels={"distance_km": "Distance (km)", "month_name": "Month", "color": "Year"},
    color_discrete_sequence=px.colors.qualitative.Plotly,
    category_orders={"month_name": [datetime(2000, m, 1).strftime("%b") for m in range(1, 13)]},
)
fig_yoy.update_layout(margin=dict(t=10, b=10), legend_title="Year")
st.plotly_chart(fig_yoy, use_container_width=True)

# ── Recent activities table ───────────────────────────────────────────────────
st.subheader("Recent activities")
table_df = fdf.head(50)[
    ["icon", "date", "name", "sport", "distance_km", "duration_min", "elevation_m",
     "avg_hr", "avg_watts", "kudos", "suffer_score"]
].copy()
table_df["date"] = table_df["date"].dt.strftime("%Y-%m-%d")
table_df.columns = ["", "Date", "Name", "Sport", "Dist (km)", "Time (min)",
                    "Elev (m)", "Avg HR", "Avg W", "Kudos", "Suffer"]
st.dataframe(table_df, use_container_width=True, hide_index=True)

# ── Cache info ────────────────────────────────────────────────────────────────
if ACTIVITIES_CACHE.exists():
    fetched_at = json.loads(ACTIVITIES_CACHE.read_text())["fetched_at"]
    age = (time.time() - fetched_at) / 60
    st.caption(f"Data cached {age:.0f} min ago · {len(raw)} total activities · Use sidebar to refresh")
