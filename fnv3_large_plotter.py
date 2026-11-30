"""
Shared clustering and plotting pipeline for WNC 1000-Member Large Ensemble
5-day (Forcast3.py) and 15-day (forcast4.py) tropical cyclone track graphics.

Aligns cluster detection directly with `plot_monitoring_spaghetti.py`
(`cluster_and_validate_lpas` + `aggregate_nursery_lpas` + `filter_western_pacific`),
renders each cluster in a distinct color, and preserves/names official ATCF
invests (e.g. `91W`) and named storms (e.g. `CEMPAKA (31W)`).
"""

from datetime import datetime, timedelta, timezone
import json
import os
import re
import shutil
import subprocess

import cartopy.crs as ccrs
import cartopy.feature as cfeature
import matplotlib
matplotlib.use('Agg')
import matplotlib.patches as mpatches
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import requests
from shapely.geometry import shape

from plot_monitoring_spaghetti import (
    _classify_genesis_region,
    cluster_and_validate_lpas,
)
from spaghetti_common import (
    fetch_knack_active_storms,
    filter_western_pacific,
    format_percentage,
    haversine_km,
    infer_total_members,
    load_atcf_storms_index,
    load_track_file,
    mean_geo_center,
    normalize_dataframe,
)


CLUSTER_COLORS = [
    '#E05A47',  # Coral Red
    '#1D4ED8',  # Royal Blue
    '#15803D',  # Forest Green
    '#7C3AED',  # Vivid Purple
    '#D97706',  # Amber Orange
    '#DB2777',  # Deep Magenta
    '#0F766E',  # Deep Teal
    '#4338CA',  # Indigo
    '#991B1B',  # Dark Crimson
    '#0369A1',  # Deep Cerulean
    '#65A30D',  # Olive Green
    '#9333EA',  # Orchid
    '#C2410C',  # Burnt Orange
    '#047857',  # Emerald
    '#1E40AF',  # Navy Blue
    '#BE185D',  # Rose
    '#334155',  # Slate
    '#B45309',  # Ochre
    '#0D9488',  # Teal
    '#6D28D9',  # Violet
]

BASIN_TO_LETTER = {
    'WP': 'W',
    'CP': 'C',
    'EP': 'E',
    'AL': 'L',
    'IO': 'B',
    'SH': 'S',
}

LETTER_TO_BASIN = {
    'W': 'WP',
    'C': 'CP',
    'E': 'EP',
    'L': 'AL',
    'B': 'IO',
    'A': 'IO',
    'I': 'IO',
    'S': 'SH',
    'P': 'SH',
}

GENERIC_STORM_NAMES = {
    '', 'INVEST', 'UNKNOWN', 'NONAME', 'NONE', 'NULL', 'N/A', 'LPA',
    'STORM', 'TROPICAL SYSTEM', 'TROPICAL CYCLONE', 'TROPICAL DEPRESSION',
    'LOW PRESSURE AREA',
}

LEGACY_2026_STORM_NAMES = {
    'CP04': 'PENA',
    '04C': 'PENA',
    'WP31': 'CEMPAKA',
    '31W': 'CEMPAKA',
}


def get_latest_run_url():
    base = (
        "https://deepmind.google.com/science/weatherlab/download/"
        "cyclones/FNV3_LARGE_ENSEMBLE/ensemble/cyclogenesis/csv"
    )

    today = datetime.now(timezone.utc).date()
    dates = [today, today - timedelta(days=1), today - timedelta(days=2), today - timedelta(days=3)]
    hours_desc = ["18", "12", "06", "00"]

    for d in dates:
        date_str = d.strftime("%Y_%m_%d")
        for h in hours_desc:
            url = f"{base}/FNV3_LARGE_ENSEMBLE_{date_str}T{h}_00_cyclogenesis.csv"
            try:
                resp = requests.head(url, allow_redirects=True, timeout=10)
            except requests.RequestException:
                continue
            if resp.status_code == 200:
                print(f"Latest available run found: {date_str}T{h}:00")
                return date_str, h, url

    raise RuntimeError("No available FNV3_LARGE_ENSEMBLE cyclogenesis runs found in the last 4 days.")


def load_fnv3_large_dataset(copy_latest_csv=False):
    """
    Downloads or locates the latest FNV3 Large Ensemble CSV (with local fallback),
    returning `(raw_df, local_csv_path, date_str, hour_str, latest_ph)`.
    """
    os.makedirs("temp_data", exist_ok=True)
    local_csv = None
    date_str = None
    hour_str = None

    try:
        date_str, hour_str, latest_url = get_latest_run_url()
        local_csv = f"temp_data/FNV3_LARGE_ENSEMBLE_{date_str}T{hour_str}_00_cyclogenesis.csv"
        if os.path.exists(local_csv) and os.path.getsize(local_csv) > 1000000:
            print(f"Local file {local_csv} found with valid size. Skipping download.")
        else:
            fallback_path = fr"C:\Users\Russel\Desktop\Weather alert\FNV3_LARGE_ENSEMBLE_{date_str}T{hour_str}_00_cyclogenesis.csv"
            if os.path.exists(fallback_path) and os.path.getsize(fallback_path) > 1000000:
                print(f"Copying valid fallback from {fallback_path} to {local_csv}")
                shutil.copy(fallback_path, local_csv)
            else:
                print(f"Downloading latest run with curl to: {local_csv}")
                subprocess.run(["curl", "-L", "-o", local_csv, latest_url], check=True)
        raw_df = pd.read_csv(local_csv, comment="#")
    except Exception as online_err:
        print(f"Online run unavailable ({online_err}); checking local cached datasets...")
        fallback_candidates = [
            "public/data/fnv3_large_latest.dat",
            "public/data/fnv3_large_latest.csv",
        ]
        found_local = next((p for p in fallback_candidates if os.path.exists(p) and os.path.getsize(p) > 0), None)
        if not found_local:
            raise RuntimeError(f"Failed to load FNV3 Large dataset online or locally: {online_err}") from online_err
        local_csv = found_local
        raw_df = load_track_file(local_csv)

    raw_df.columns = raw_df.columns.str.strip()
    if 'lead_time' in raw_df.columns and 'lead_time_hours' not in raw_df.columns:
        raw_df['lead_time_hours'] = pd.to_timedelta(raw_df['lead_time']).dt.total_seconds() / 3600.0

    if copy_latest_csv and local_csv and local_csv.endswith('.csv'):
        os.makedirs("public/data", exist_ok=True)
        shutil.copy(local_csv, "public/data/fnv3_large_latest.csv")
        print("Copied CSV to public/data/fnv3_large_latest.csv")

    if date_str and hour_str:
        latest_utc = datetime.strptime(f"{date_str} {hour_str}", "%Y_%m_%d %H").replace(tzinfo=timezone.utc)
    else:
        init_raw = raw_df['init_time'].dropna().iloc[0] if 'init_time' in raw_df.columns and not raw_df['init_time'].dropna().empty else None
        parsed_init = pd.to_datetime(init_raw, errors='coerce') if init_raw is not None else pd.NaT
        if pd.notna(parsed_init):
            latest_utc = parsed_init.to_pydatetime().replace(tzinfo=timezone.utc) if parsed_init.tzinfo is None else parsed_init.tz_convert(timezone.utc).to_pydatetime()
        else:
            latest_utc = datetime.now(timezone.utc)

    ph_zone = timezone(timedelta(hours=8))
    latest_ph = latest_utc.astimezone(ph_zone)
    return raw_df, local_csv, latest_ph


def get_pressure_color(pressure):
    if np.isnan(pressure):
        return None
    if pressure < 920:
        return '#FF007F'  # Super Typhoon
    elif 920 <= pressure <= 945:
        return '#A83232'  # Typhoon
    elif 945 < pressure <= 970:
        return '#E67E22'  # Severe Tropical Storm
    elif 970 < pressure <= 990:
        return '#F1C40F'  # Tropical Storm
    elif 990 < pressure <= 1005:
        return '#2ECC71'  # Tropical Depression
    else:
        return '#3498DB'  # Low Pressure Area


def parse_atcf_identifier(raw_id):
    """
    Parses ATCF identifiers like 'WP912026', 'WP912026(1)', '91W', 'CP042026', '04C'
    into structured metadata including short_id (e.g. '91W', '04C') and invest flag.
    """
    clean = re.sub(r'\(\d+\)$', '', str(raw_id or '').strip().upper()).strip()
    if not clean:
        return None

    m_full = re.match(r'^([A-Z]{2})(\d{2,3})(\d{4})$', clean)
    if m_full:
        basin, num_s, year_s = m_full.groups()
        num = int(num_s)
        letter = BASIN_TO_LETTER.get(basin, basin[0])
        return {
            'raw': clean,
            'basin': basin,
            'num': num,
            'year': int(year_s),
            'letter': letter,
            'short_id': f"{num:02d}{letter}",
            'is_invest': 90 <= num <= 99,
        }

    m_short_basin = re.match(r'^([A-Z]{2})(\d{2,3})$', clean)
    if m_short_basin:
        basin, num_s = m_short_basin.groups()
        num = int(num_s)
        letter = BASIN_TO_LETTER.get(basin, basin[0])
        return {
            'raw': clean,
            'basin': basin,
            'num': num,
            'year': None,
            'letter': letter,
            'short_id': f"{num:02d}{letter}",
            'is_invest': 90 <= num <= 99,
        }

    m_num_letter = re.match(r'^(\d{2,3})([A-Z])$', clean)
    if m_num_letter:
        num_s, letter = m_num_letter.groups()
        num = int(num_s)
        basin = LETTER_TO_BASIN.get(letter)
        return {
            'raw': clean,
            'basin': basin,
            'num': num,
            'year': None,
            'letter': letter,
            'short_id': f"{num:02d}{letter}",
            'is_invest': 90 <= num <= 99,
        }

    m_invest_txt = re.search(r'\b(\d{2})([A-Z])\b', clean)
    if m_invest_txt:
        num_s, letter = m_invest_txt.groups()
        num = int(num_s)
        basin = LETTER_TO_BASIN.get(letter)
        return {
            'raw': clean,
            'basin': basin,
            'num': num,
            'year': None,
            'letter': letter,
            'short_id': f"{num:02d}{letter}",
            'is_invest': 90 <= num <= 99 or 'INVEST' in clean,
        }

    return None


def _is_generic_storm_name(name_str, short_id=''):
    clean = re.sub(r'\s+', ' ', str(name_str or '').strip().upper())
    if clean in GENERIC_STORM_NAMES:
        return True
    if short_id and clean == short_id.upper():
        return True
    if re.match(r'^(?:TC\s*)?\d{2,3}[A-Z]?$', clean):
        return True
    if re.match(r'^INVEST\s*\d*[A-Z]?$', clean):
        return True
    if re.match(r'^(?:WP|CP|EP|AL|IO|SH)\d{2,6}$', clean):
        return True
    return False


def _format_official_storm_label(atcf_id_raw, storm_name_raw=None, run_year=None):
    """
    Formats an official invest or named storm cleanly:
      - Invests (e.g. WP912026 / 91W / INVEST) -> '91W'
      - Named storms with international name -> 'CEMPAKA (31W)'
      - Un-named numbered TCs -> '31W'
    """
    parsed = parse_atcf_identifier(atcf_id_raw)
    short_id = parsed['short_id'] if parsed else str(atcf_id_raw or '').strip().upper()
    is_invest = bool(parsed and parsed['is_invest']) or (
        not parsed and 'INVEST' in str(storm_name_raw or '').upper()
    )

    if is_invest:
        return short_id

    clean_name = re.sub(r'\s+', ' ', str(storm_name_raw or '').strip().upper())
    if _is_generic_storm_name(clean_name, short_id) and run_year == 2026 and parsed:
        basin_short = f"{parsed['basin']}{parsed['num']:02d}" if parsed.get('basin') else ''
        legacy = LEGACY_2026_STORM_NAMES.get(short_id) or LEGACY_2026_STORM_NAMES.get(basin_short)
        if legacy:
            clean_name = legacy

    if clean_name and not _is_generic_storm_name(clean_name, short_id):
        if short_id and clean_name != short_id:
            return f"{clean_name} ({short_id})"
        return clean_name

    return short_id or clean_name


def _find_matching_storm_meta(parsed_id, knack_storms, atcf_index_storms, run_year=None):
    """Finds matching storm metadata from live Knack storms or year-matched ATCF index."""
    if not parsed_id:
        return None

    short_id = parsed_id['short_id']
    target_year = parsed_id.get('year') or run_year

    for ks in (knack_storms or []):
        ks_parsed = parse_atcf_identifier(ks.get('atcf_id', ''))
        if ks_parsed and ks_parsed['short_id'] == short_id:
            return {'atcf_id': short_id, 'name': ks.get('name', ''), 'lat': ks.get('lat'), 'lon': ks.get('lon')}

    for idx_s in (atcf_index_storms or []):
        tid_parsed = parse_atcf_identifier(idx_s.get('track_id', ''))
        aid_parsed = parse_atcf_identifier(idx_s.get('atcf_id', ''))
        idx_year = (tid_parsed and tid_parsed.get('year')) or (aid_parsed and aid_parsed.get('year'))
        if target_year and idx_year and idx_year != target_year:
            continue
        if (tid_parsed and tid_parsed['short_id'] == short_id) or (aid_parsed and aid_parsed['short_id'] == short_id):
            return {
                'atcf_id': short_id,
                'name': idx_s.get('storm_name', ''),
                'lat': idx_s.get('latest_lat'),
                'lon': idx_s.get('latest_lon'),
            }

    return None


def _match_tracks_to_official_storm(tracks, init_dt, knack_storms, active_index_storms, explicit_storms=None):
    """
    Checks if a numeric LPA cluster's early trajectory (<= 48h or time-matched lead)
    lies within 450 km of an active Knack/ATCF storm/invest or an explicit ATCF storm in the CSV.
    Returns `(match_kind, match_info)` where `match_kind` is `'explicit'`, `'official'`, or `None`.
    """
    ref_candidates = []

    for exp_key, exp_info in (explicit_storms or {}).items():
        if exp_info.get('early_lat') is not None and exp_info.get('early_lon') is not None:
            ref_candidates.append({
                'kind': 'explicit',
                'key': exp_key,
                'label': exp_info['label'],
                'short_id': exp_info['short_id'],
                'lat': exp_info['early_lat'],
                'lon': exp_info['early_lon'],
                'target_lead': None,
            })

    for source_list in (knack_storms or [], active_index_storms or []):
        for s in source_list:
            lat = s.get('lat', s.get('latest_lat'))
            lon = s.get('lon', s.get('latest_lon'))
            if lat is None or lon is None or np.isnan(lat) or np.isnan(lon):
                continue

            raw_id = s.get('atcf_id') or s.get('track_id') or s.get('name', '')
            parsed = parse_atcf_identifier(raw_id)
            if not parsed:
                continue
            short_id = parsed['short_id']
            s_name = s.get('name', s.get('storm_name', ''))

            time_str = s.get('init_time') or s.get('last_updated') or ''
            target_lead = None
            if init_dt is not None and time_str:
                try:
                    k_dt = pd.to_datetime(str(time_str).strip())
                    if k_dt.tzinfo is not None:
                        k_dt = k_dt.tz_convert(timezone.utc).tz_localize(None)
                    init_naive = init_dt.replace(tzinfo=None) if init_dt.tzinfo is not None else init_dt
                    lead_diff = (k_dt.to_pydatetime() - init_naive).total_seconds() / 3600.0
                    if lead_diff > 60.0 or lead_diff < -24.0:
                        continue
                    target_lead = max(0.0, lead_diff)
                except Exception:
                    target_lead = None

            ref_candidates.append({
                'kind': 'official',
                'key': short_id,
                'label': _format_official_storm_label(short_id, s_name, run_year=init_dt.year if init_dt else None),
                'short_id': short_id,
                'lat': float(lat),
                'lon': float(lon),
                'target_lead': target_lead,
            })

    if not ref_candidates:
        return None, None

    best_match = None
    best_dist = 450.0

    for t in tracks:
        p_dict = t.get('points_dict', {})
        for ref in ref_candidates:
            for h, (p_lat, p_lon) in p_dict.items():
                if ref['target_lead'] is not None:
                    if abs(h - ref['target_lead']) > 24.0 and h > 48.0:
                        continue
                elif h > 48.0:
                    continue
                d = haversine_km(p_lat, p_lon, ref['lat'], ref['lon'])
                if d < best_dist:
                    best_dist = d
                    best_match = ref

    if best_match is None:
        return None, None
    return best_match['kind'], best_match


def _format_formation_window(gen_hours, init_dt):
    """Formats the cluster's genesis/formation date window using p25–p75 initial lead times."""
    if init_dt is None or not gen_hours:
        return None
    p25_h = float(np.percentile(gen_hours, 25))
    p75_h = float(np.percentile(gen_hours, 75))
    if p75_h <= 6.0:
        return "Active"
    start_dt = init_dt + timedelta(hours=p25_h)
    end_dt = init_dt + timedelta(hours=max(p75_h, p25_h + 24.0))
    if start_dt.month == end_dt.month:
        if start_dt.day == end_dt.day:
            return f"{start_dt.strftime('%b')} {start_dt.day}"
        return f"{start_dt.strftime('%b')} {start_dt.day}–{end_dt.day}"
    return f"{start_dt.strftime('%b')} {start_dt.day}–{end_dt.strftime('%b')} {end_dt.day}"


def _format_region_label(region_name, region_friendly):
    disp = str(region_friendly or '').strip()
    for prefix, repl in [
        ('in the ', ''),
        ('in ', ''),
        ('near the ', 'Near '),
        ('near ', 'Near '),
        ('east of the ', 'East of the '),
        ('east of ', 'East of '),
        ('west of the ', 'West of the '),
        ('west of ', 'West of '),
    ]:
        if disp.startswith(prefix):
            return repl + disp[len(prefix):]
    return str(region_name or '').title()


def _extract_valid_track_records(df_subset, max_lead_hours=None):
    """
    Converts normalized track rows into validated trajectory records ready for Cartopy plotting
    with `central_longitude=180` and extent `[105, 190] x [0, 40]`.
    """
    records = []
    if df_subset.empty:
        return records

    sub = df_subset
    if max_lead_hours is not None:
        sub = sub[sub['lead_time_hours'] <= max_lead_hours]

    if sub.empty:
        return records

    sub = sub.sort_values(['track_id', 'sample', 'lead_time_hours'])
    for (tid, smp), grp in sub.groupby(['track_id', 'sample']):
        grp = grp.dropna(subset=['lat', 'lon'])
        if len(grp) < 2:
            continue

        raw_lons = grp['lon'].to_numpy(dtype=float)
        lons_360 = np.where(raw_lons < 0.0, raw_lons + 360.0, raw_lons)
        lons_shifted = lons_360 - 180.0
        lats = grp['lat'].to_numpy(dtype=float)
        pressures = grp['pressure'].to_numpy(dtype=float)
        winds = grp['wind'].to_numpy(dtype=float)
        leads = grp['lead_time_hours'].to_numpy(dtype=float)

        if np.any(np.isnan(lons_shifted)) or np.any(np.isnan(lats)):
            continue
        if np.any(np.abs(np.diff(lons_shifted)) > 15.0) or np.any(np.abs(np.diff(lats)) > 15.0):
            continue

        in_map = (lons_360 >= 105.0) & (lons_360 <= 190.0) & (lats >= 0.0) & (lats <= 40.0)
        if not np.any(in_map):
            continue
        # Ensure at least 2 points are inside or near the visible map domain
        if np.sum(in_map) < 2 and len(lons_shifted) < 2:
            continue

        records.append({
            'track_id': str(tid),
            'sample': smp,
            'lons_360': lons_360,
            'lons_shifted': lons_shifted,
            'lats': lats,
            'pressures': pressures,
            'winds': winds,
            'lead_times': leads,
            'in_map': in_map,
        })

    return records


def _dedupe_records_by_sample(records):
    """Keeps at most one best track per ensemble sample inside a cluster."""
    by_sample = {}
    for rec in records:
        by_sample.setdefault(rec['sample'], []).append(rec)
    deduped = []
    for rec_list in by_sample.values():
        if len(rec_list) == 1:
            deduped.append(rec_list[0])
        else:
            deduped.append(max(rec_list, key=lambda r: (len(r['lats']), float(np.nanmax(r['winds'])) if not np.all(np.isnan(r['winds'])) else 0.0)))
    return deduped


def _compute_clusters_for_dataset(raw_df, local_csv, max_lead_hours):
    """
    Builds standard-mode tracks and plot_monitoring-matched cluster definitions
    (including official ATCF invests/storms).
    """
    normalized_df = normalize_dataframe(raw_df)
    wp_df = filter_western_pacific(normalized_df)
    total_members = infer_total_members(file_path=local_csv, model_name='GDM WNC Large', df_normalized=normalized_df)
    eff_min_members = max(5, int(total_members * 0.015)) if total_members >= 500 else 5

    knack_storms = fetch_knack_active_storms()
    if knack_storms:
        knack_storms = [
            s for s in knack_storms
            if ((100.0 <= s['lon'] <= 180.0) or (-180.0 <= s['lon'] <= -140.0) or (180.0 <= s['lon'] <= 220.0))
            and (0.0 <= s['lat'] <= 50.0)
        ]
    atcf_index_storms = load_atcf_storms_index(script_file=__file__)
    active_index_storms = [s for s in atcf_index_storms if s.get('active')]

    init_times = normalized_df['init_time'].dropna().unique()
    standard_records = _extract_valid_track_records(normalized_df, max_lead_hours=max_lead_hours)

    clusters = []
    clustered_keys = set()

    for init_val in init_times:
        wp_init = wp_df[wp_df['init_time'] == init_val].copy()
        if wp_init.empty:
            continue

        parsed_init = pd.to_datetime(init_val, errors='coerce')
        init_dt = parsed_init.to_pydatetime() if pd.notna(parsed_init) else datetime.now(timezone.utc)
        run_year = init_dt.year

        # 1. Explicit non-numeric ATCF systems (e.g. WP912026 -> 91W, WP312026 -> CEMPAKA (31W), CP042026 -> PENA (04C))
        explicit_groups = {}
        is_numeric_mask = wp_init['track_id'].astype(str).str.strip().str.isdigit()
        explicit_df = wp_init[~is_numeric_mask].copy()

        for tid, tid_df in explicit_df.groupby('track_id'):
            parsed_tid = parse_atcf_identifier(tid)
            if parsed_tid:
                canonical_key = parsed_tid['short_id']
                matched_meta = _find_matching_storm_meta(parsed_tid, knack_storms, atcf_index_storms, run_year=run_year)
                storm_name = matched_meta.get('name') if matched_meta else None
                label = _format_official_storm_label(canonical_key, storm_name, run_year=run_year)
            else:
                canonical_key = str(tid).strip().upper()
                label = canonical_key

            grp = explicit_groups.setdefault(canonical_key, {
                'key': canonical_key,
                'short_id': canonical_key,
                'label': label,
                'is_official': True,
                'dfs': [],
            })
            grp['dfs'].append(tid_df)

        explicit_meta_for_match = {}
        for c_key, grp in explicit_groups.items():
            combined_df = pd.concat(grp['dfs'], ignore_index=False)
            grp['full_df'] = combined_df
            early = combined_df[combined_df['lead_time_hours'] <= 48.0].dropna(subset=['lat', 'lon'])
            if early.empty:
                early = combined_df.dropna(subset=['lat', 'lon']).head(50)
            if not early.empty:
                early_lat, early_lon = mean_geo_center(early['lat'].tolist(), early['lon'].tolist())
                explicit_meta_for_match[c_key] = {
                    'label': grp['label'],
                    'short_id': grp['short_id'],
                    'early_lat': float(early_lat),
                    'early_lon': float(early_lon),
                }

        # 2. Numeric disturbance tracks clustered via plot_monitoring's exact algorithm
        numeric_df = wp_init[is_numeric_mask].copy()
        lpa_clusters_info = []
        if not numeric_df.empty:
            _, lpa_clusters_info = cluster_and_validate_lpas(
                numeric_df,
                knack_storms=[],
                atcf_index_storms=[],
                total_members=total_members,
                min_members=eff_min_members,
                min_wind_kt=25.0,
                max_mslp_hpa=1004.0,
                min_duration=36.0,
            )

        official_merged_records = {k: _extract_valid_track_records(g['full_df'], max_lead_hours=max_lead_hours) for k, g in explicit_groups.items()}
        official_labels = {k: g['label'] for k, g in explicit_groups.items()}
        unnamed_clusters = []

        for lpa in lpa_clusters_info:
            lpa_tracks = lpa['tracks']
            # Extract track rows from numeric_df belonging to this LPA cluster
            row_indices = [idx for t in lpa_tracks for idx in t.get('index', [])]
            lpa_df = numeric_df.loc[numeric_df.index.intersection(row_indices)].copy()
            if lpa_df.empty:
                continue

            match_kind, match_info = _match_tracks_to_official_storm(
                lpa_tracks,
                init_dt=init_dt,
                knack_storms=knack_storms,
                active_index_storms=active_index_storms,
                explicit_storms=explicit_meta_for_match,
            )

            lpa_records = _extract_valid_track_records(lpa_df, max_lead_hours=max_lead_hours)

            if match_kind == 'explicit' and match_info:
                exp_key = match_info['key']
                official_merged_records.setdefault(exp_key, []).extend(lpa_records)
            elif match_kind == 'official' and match_info:
                off_key = match_info['short_id']
                official_labels.setdefault(off_key, match_info['label'])
                official_merged_records.setdefault(off_key, []).extend(lpa_records)
            else:
                if not lpa_records:
                    continue
                deduped_lpa = _dedupe_records_by_sample(lpa_records)
                min_needed = 5 if max_lead_hours > 120 else 3
                if len(deduped_lpa) < min_needed:
                    continue

                first_lats = [t['f_lat'] for t in lpa_tracks]
                first_lons = [t['f_lon'] for t in lpa_tracks]
                geo_c = mean_geo_center([{'lat': la, 'lon': lo} for la, lo in zip(first_lats, first_lons)])
                reg_name, reg_friendly = _classify_genesis_region(float(geo_c['lat']), float(geo_c['lon']))
                reg_disp = _format_region_label(reg_name, reg_friendly)

                unnamed_clusters.append({
                    'is_official': False,
                    'region_display': reg_disp,
                    'records': deduped_lpa,
                    'member_count': len(deduped_lpa),
                    'full_members': lpa['members'],
                    'max_w': lpa['max_w'],
                    'formation_date': _format_formation_window([float(t['h_min']) for t in lpa_tracks], init_dt),
                })

        # Finalize official clusters (explicit ATCF + numeric promoted by Knack/ATCF match)
        official_clusters = []
        for off_key, raw_recs in official_merged_records.items():
            if not raw_recs:
                continue
            deduped_off = _dedupe_records_by_sample(raw_recs)
            if not deduped_off:
                continue
            official_clusters.append({
                'is_official': True,
                'name': official_labels[off_key],
                'records': deduped_off,
                'member_count': len(deduped_off),
                'formation_date': _format_formation_window(
                    [float(r['lead_times'][0]) for r in deduped_off if len(r['lead_times']) > 0],
                    init_dt,
                ),
            })

        official_clusters.sort(key=lambda c: c['member_count'], reverse=True)
        unnamed_clusters.sort(key=lambda c: (c['member_count'], c['full_members'], c['max_w']), reverse=True)

        for idx, uc in enumerate(unnamed_clusters, start=1):
            uc['name'] = f"Cluster {idx} · {uc['region_display']}"

        for c in official_clusters + unnamed_clusters:
            for r in c['records']:
                clustered_keys.add((r['track_id'], r['sample']))
            clusters.append(c)

    # Assign distinct colors to every cluster
    for c_idx, c in enumerate(clusters):
        c['color'] = CLUSTER_COLORS[c_idx % len(CLUSTER_COLORS)]

    noise_records = [r for r in standard_records if (r['track_id'], r['sample']) not in clustered_keys]
    return standard_records, clusters, noise_records, total_members


def _setup_map_axes(fig, map_adjust=False, wps_fontsize=4):
    projection = ccrs.PlateCarree(central_longitude=180)
    ax = plt.axes(projection=projection)
    if map_adjust:
        fig.subplots_adjust(left=0.05, right=0.78, top=0.92, bottom=0.08)
    ax.set_extent([-75, 10, 0, 40], crs=projection)

    ax.set_facecolor('#87CEEB')
    ax.add_feature(cfeature.LAND, facecolor='#DEB887', edgecolor='#8B4513', linewidth=0.8)
    ax.add_feature(cfeature.BORDERS, linestyle='-', linewidth=0.8, alpha=0.7, color='#654321')

    try:
        script_dir_path = os.path.dirname(os.path.abspath(__file__))
        geojson_paths = [
            os.path.join(script_dir_path, "public", "data", "ph_provinces.json"),
            os.path.join(os.getcwd(), "public", "data", "ph_provinces.json"),
            "public/data/ph_provinces.json",
        ]
        found_geojson = next((p for p in geojson_paths if os.path.exists(p)), None)
        if found_geojson:
            with open(found_geojson, 'r', encoding='utf-8') as f:
                geojson_data = json.load(f)
            geoms = [shape(feat['geometry']) for feat in geojson_data['features']]
            ax.add_geometries(geoms, crs=ccrs.PlateCarree(), facecolor='none', edgecolor='#654321', linewidth=0.4, alpha=0.5, zorder=3)
    except Exception as err:
        print(f"Warning: Failed to overlay province boundaries: {err}")

    gl = ax.gridlines(draw_labels=True, linewidth=0.5, color='gray', alpha=0.5, linestyle='--')
    gl.xlocator = plt.FixedLocator(list(range(110, 181, 10)) + [-170])
    gl.ylocator = plt.FixedLocator(np.arange(0, 41, 5))
    gl.xlabel_style = {'size': 12, 'weight': 'bold'}
    gl.ylabel_style = {'size': 12, 'weight': 'bold'}
    gl.top_labels = False
    gl.right_labels = False

    ax.text(
        118 - 180, 13, 'West Philippine\nSea', fontsize=wps_fontsize, color='navy', weight='bold',
        transform=projection, ha='center', va='center', style='italic', alpha=0.5
    )
    ax.text(
        130 - 180, 20, 'Philippine\nSea', fontsize=9, color='navy', weight='bold',
        transform=projection, ha='center', va='center', style='italic', alpha=0.5
    )

    par_vertices = [
        (115.0 - 180, 5.0), (115.0 - 180, 15.0), (120.0 - 180, 21.0), (120.0 - 180, 25.0),
        (135.0 - 180, 25.0), (135.0 - 180, 5.0), (115.0 - 180, 5.0)
    ]
    ax.add_patch(mpatches.Polygon(
        par_vertices, facecolor='none', edgecolor='#FF6B35',
        linestyle='-', linewidth=3, alpha=0.8, transform=projection
    ))
    return ax, gl, projection


def run_fnv3_forecast_plots(
    forecast_days,
    max_lead_hours,
    output_prefix,
    fallback_init_str,
    copy_latest_csv=False,
    wps_fontsize=4,
    raw_df_override=None,
    local_csv_override=None,
    latest_ph_override=None,
):
    """Generates both standard and cluster plots for 5-day or 15-day FNV3 Large Ensemble runs."""
    if raw_df_override is not None:
        raw_df = raw_df_override
        local_csv = local_csv_override or ''
        latest_ph = latest_ph_override or datetime.now(timezone(timedelta(hours=8)))
    else:
        raw_df, local_csv, latest_ph = load_fnv3_large_dataset(copy_latest_csv=copy_latest_csv)

    required_columns = ['init_time', 'track_id', 'sample', 'lead_time_hours', 'lat', 'lon', 'minimum_sea_level_pressure_hpa']
    missing_columns = [col for col in required_columns if col not in raw_df.columns]
    if missing_columns:
        raise RuntimeError(f"Missing required columns in CSV: {missing_columns}")

    time_label = latest_ph.strftime("%I:%M %p").lstrip("0")
    latest_runtime_text = f"{time_label} PHT, {latest_ph.strftime('%B %d, %Y')}"
    forecast_start_date_text = latest_ph.strftime("%Y-%m-%d")
    forecast_end_date_text = (latest_ph + timedelta(days=forecast_days)).strftime("%Y-%m-%d")

    init_times = raw_df['init_time'].dropna().unique()
    init_time_str = str(init_times[0]).replace(':', '').replace(' ', 'T') if len(init_times) > 0 else fallback_init_str

    standard_records, clusters, noise_records, total_ensemble_members = _compute_clusters_for_dataset(
        raw_df, local_csv=local_csv, max_lead_hours=max_lead_hours
    )

    output_dir = "public/assets"
    os.makedirs(output_dir, exist_ok=True)
    generated_files = []

    for mode in ['standard', 'cluster']:
        plotted_tracks = 0
        legend = None
        fig = plt.figure(figsize=(14, 11), facecolor='white')
        ax, gl, projection = _setup_map_axes(fig, map_adjust=False, wps_fontsize=wps_fontsize)

        if mode == 'standard':
            track_linewidth = 1.2
            track_alpha = 0.6
            dot_markersize = 2.5
            dot_markeredgewidth = 0.8
            dot_shadow_size = 3.5
            dot_shadow_alpha = 0.15

            for rec in standard_records:
                mask = rec['in_map']
                lons_crop = rec['lons_shifted'][mask]
                lats_crop = rec['lats'][mask]
                pressures_crop = rec['pressures'][mask]

                if len(lons_crop) < 2:
                    continue

                ax.plot(
                    lons_crop, lats_crop,
                    color='#404040', linewidth=track_linewidth, alpha=track_alpha,
                    zorder=3, transform=projection
                )
                for i in range(len(lons_crop)):
                    color = get_pressure_color(pressures_crop[i])
                    if color is None:
                        continue
                    ax.plot(
                        lons_crop[i], lats_crop[i], color='black', marker='o',
                        markersize=dot_markersize if dot_shadow_size <= 0 else dot_shadow_size,
                        markeredgewidth=0, alpha=dot_shadow_alpha, zorder=4, transform=projection
                    )
                    ax.plot(
                        lons_crop[i], lats_crop[i], markerfacecolor='none', markeredgecolor=color,
                        marker='o', markersize=dot_markersize, markeredgewidth=dot_markeredgewidth,
                        zorder=4, transform=projection
                    )
                plotted_tracks += 1

            pressure_ranges = [
                {'pressure_range': '< 920 hPa', 'color': '#FF007F'},
                {'pressure_range': '920–945 hPa', 'color': '#A83232'},
                {'pressure_range': '945–970 hPa', 'color': '#E67E22'},
                {'pressure_range': '970–990 hPa', 'color': '#F1C40F'},
                {'pressure_range': '990–1005 hPa', 'color': '#2ECC71'},
                {'pressure_range': '> 1005 hPa', 'color': '#3498DB'},
            ]
            legend_elements = [
                plt.Line2D(
                    [0], [0], marker='o', color='none', markerfacecolor='none',
                    markeredgecolor=r['color'], markeredgewidth=1.5,
                    markersize=6, label=r['pressure_range']
                )
                for r in pressure_ranges
            ]
            legend = ax.legend(
                handles=legend_elements, loc='upper left', bbox_to_anchor=(0.02, 0.98),
                frameon=False, fontsize=10
            )
        else:
            # 1. Background unclustered / noise tracks
            for rec in noise_records:
                ax.plot(
                    rec['lons_shifted'], rec['lats'],
                    color='#808080', linewidth=0.55, alpha=0.18,
                    zorder=3, transform=projection
                )

            # 2. Plot each validated cluster in its distinct color
            cluster_legend_elements = []
            n_clusters = len(clusters)
            for c_idx, c in enumerate(clusters):
                c_size = c['member_count']
                if c_size <= 60:
                    lw, alpha = 1.05, 0.58
                elif c_size <= 250:
                    lw, alpha = 0.95, 0.48
                else:
                    lw, alpha = 0.80, 0.30

                z_ord = 4.0 + ((n_clusters - c_idx) * 0.02 if c_size <= 250 else c_idx * 0.01)
                for rec in c['records']:
                    ax.plot(
                        rec['lons_shifted'], rec['lats'],
                        color=c['color'], linewidth=lw, alpha=alpha,
                        zorder=z_ord, transform=projection
                    )
                    plotted_tracks += 1

                _, pct_str = format_percentage(c_size, total_ensemble_members)
                f_date = c.get('formation_date')
                meta_part = f"{pct_str} | {f_date}" if f_date else pct_str
                legend_label = f"{c['name']} ({meta_part})"
                cluster_legend_elements.append(
                    plt.Line2D([0], [0], color=c['color'], linewidth=2.6, label=legend_label)
                )

            noise_samples = len({r['sample'] for r in noise_records})
            if noise_samples > 0:
                noise_raw_pct, noise_pct_str = format_percentage(noise_samples, total_ensemble_members)
                if noise_raw_pct >= 0.5 or not cluster_legend_elements:
                    cluster_legend_elements.append(
                        plt.Line2D(
                            [0], [0], color='#808080', linewidth=1.5, linestyle='--',
                            label=f"Noise ({noise_pct_str})"
                        )
                    )

            legend = ax.legend(
                handles=cluster_legend_elements, loc='upper right', bbox_to_anchor=(0.98, 0.98),
                frameon=True, facecolor='white', framealpha=0.92, edgecolor='gray',
                title="Ensemble Cluster Support", title_fontsize=9.5, fontsize=8.5
            )

        legend_text = (
            f"Runtime: {latest_runtime_text}\n"
            "Processed By: Philippine Typhoon/Weather"
        )
        plt.text(
            0.98, 0.02, legend_text,
            transform=ax.transAxes, fontsize=10, verticalalignment='bottom', horizontalalignment='right'
        )

        title_suffix = " (Clusters)" if mode == 'cluster' else ""
        title_obj = ax.set_title(
            f"WNC 1000 Ensemble {forecast_days}-Day Forecast Tropical Cyclone Tracks{title_suffix}\n"
            f"Western Pacific ({forecast_start_date_text} to {forecast_end_date_text})",
            fontsize=14, weight='bold'
        )

        suffix = "_cluster" if mode == 'cluster' else ""
        output_file = f"{output_dir}/{output_prefix}_{init_time_str}{suffix}.png"
        extra_artists = [title_obj, gl]
        if legend is not None:
            extra_artists.append(legend)
        plt.savefig(
            output_file, dpi=300, bbox_inches='tight',
            facecolor=fig.get_facecolor(), edgecolor='none', bbox_extra_artists=extra_artists
        )
        plt.close()
        print(f"Plot saved to {output_file}")
        print(f"Summary ({mode} mode): {plotted_tracks} tracks plotted.")
        generated_files.append(output_file)

    return generated_files, clusters, noise_records
