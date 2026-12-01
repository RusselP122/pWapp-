import base64
import io
import json
import math
import os
import re
from datetime import datetime, timedelta

import numpy as np
import pandas as pd
from shapely.geometry import Polygon
from shapely.ops import unary_union

DATA_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "public", "data")
XOR_KEY = 0xAA

# NHC standard cone radii (nautical miles) by lead time (hours)
LEAD_STANDARD = [0, 12, 24, 36, 48, 60, 72, 96, 120, 144]
RADII_NM = [0, 26, 38, 50, 59, 71, 83, 113, 146, 180]


def decode_obfuscated_data(file_path):
    with open(file_path, "r", encoding="utf-8") as f:
        content = f.read().strip()
    encrypted_bytes = base64.b64decode(content)
    decrypted_bytes = bytes([b ^ XOR_KEY for b in encrypted_bytes])
    return decrypted_bytes.decode("utf-8")


def clean_float(val):
    """Return finite float or None so JSON output never contains NaN/Inf."""
    if val is None or pd.isna(val):
        return None
    fval = float(val)
    return fval if math.isfinite(fval) else None


def haversine_km(lat1, lon1, lat2, lon2):
    radius_km = 6371.0
    dlat = math.radians(lat2 - lat1)
    dlon = math.radians(lon2 - lon1)
    a = (
        math.sin(dlat / 2.0) ** 2
        + math.cos(math.radians(lat1))
        * math.cos(math.radians(lat2))
        * math.sin(dlon / 2.0) ** 2
    )
    return radius_km * 2.0 * math.asin(min(1.0, math.sqrt(a)))


def calculate_bearing(lat1, lon1, lat2, lon2):
    lat1_r, lon1_r, lat2_r, lon2_r = map(math.radians, [lat1, lon1, lat2, lon2])
    dlon = lon2_r - lon1_r
    y = math.sin(dlon) * math.cos(lat2_r)
    x = math.cos(lat1_r) * math.sin(lat2_r) - math.sin(lat1_r) * math.cos(lat2_r) * math.cos(dlon)
    bearing = math.degrees(math.atan2(y, x))
    return (bearing + 360.0) % 360.0


def bearing_to_compass(bearing):
    dirs = [
        "N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
        "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW",
    ]
    ix = int((bearing + 11.25) / 22.5)
    return dirs[ix % 16]


def offset_point(lat, lon, distance_km, bearing_deg):
    """Return (lat2, lon2) displaced from (lat, lon) by distance_km along bearing_deg."""
    radius_km = 6371.0
    br = math.radians(bearing_deg)
    la1 = math.radians(lat)
    lo1 = math.radians(lon)
    ang_dist = distance_km / radius_km
    la2 = math.asin(
        math.sin(la1) * math.cos(ang_dist)
        + math.cos(la1) * math.sin(ang_dist) * math.cos(br)
    )
    lo2 = lo1 + math.atan2(
        math.sin(br) * math.sin(ang_dist) * math.cos(la1),
        math.cos(ang_dist) - math.sin(la1) * math.sin(la2),
    )
    return math.degrees(la2), math.degrees(lo2)


def unwrap_lon_near(lon, ref_lon):
    """Adjust longitude by multiples of 360 so it stays continuous near ref_lon."""
    while lon - ref_lon > 180.0:
        lon -= 360.0
    while lon - ref_lon < -180.0:
        lon += 360.0
    return lon


def build_cone_polygon_latlon(lats, lons, lead_times):
    """
    Build the cone-of-uncertainty outer envelope using a continuous swept tangent union.
    Returns list of [lat, lon] pairs for direct Leaflet polygon rendering.
    """
    if not lats or not lons or not lead_times:
        return []

    radii_nm_interp = np.interp(lead_times, LEAD_STANDARD, RADII_NM)
    radii_km = radii_nm_interp * 1.852
    ref_lon = lons[0]

    if len(lats) == 1:
        radius = max(float(radii_km[0]), 0.1)
        pts = []
        for ang in range(0, 360, 10):
            clat, clon = offset_point(lats[0], lons[0], radius, ang)
            clon = unwrap_lon_near(clon, ref_lon)
            pts.append([round(clat, 4), round(clon, 4)])
        return pts

    circles = []
    for i in range(len(lats)):
        circ_coords = []
        radius = max(float(radii_km[i]), 0.1)
        for ang in range(0, 360, 10):
            clat, clon = offset_point(lats[i], lons[i], radius, ang)
            clon = unwrap_lon_near(clon, ref_lon)
            circ_coords.append((clon, clat))
        circles.append(Polygon(circ_coords))

    segments = [
        circles[i].union(circles[i + 1]).convex_hull
        for i in range(len(circles) - 1)
    ]
    cone_geom = unary_union(segments)

    if cone_geom.geom_type == "Polygon":
        geoms = [cone_geom]
    elif cone_geom.geom_type == "MultiPolygon":
        geoms = list(cone_geom.geoms)
    else:
        return []

    if not geoms:
        return []

    largest_geom = max(geoms, key=lambda g: g.area)
    return [[round(lat, 4), round(lon, 4)] for lon, lat in largest_geom.exterior.coords]


def get_storm_name(track_id):
    m = re.match(r"^WP(\d{2})\d{4}$", track_id)
    if m:
        num = int(m.group(1))
        return f"Invest {num}W" if num >= 90 else f"TC {num:02d}W"

    m = re.search(r"WP(\d+)", track_id)
    if m:
        num = int(m.group(1))
        return f"Invest {num}W" if num >= 90 else f"TC {num:02d}W"
    return track_id


def get_category(wind_kt, pressure=None):
    if wind_kt is not None and not math.isnan(wind_kt):
        if wind_kt >= 100:
            return "Super Typhoon"
        if 64 <= wind_kt < 100:
            return "Typhoon"
        if 48 <= wind_kt < 64:
            return "Severe Tropical Storm"
        if 34 <= wind_kt < 48:
            return "Tropical Storm"
        if 25 <= wind_kt < 34:
            return "Tropical Depression"
        return "Low Pressure Area"

    if pressure is not None and not math.isnan(pressure):
        if pressure < 920:
            return "Super Typhoon"
        if 920 <= pressure <= 945:
            return "Typhoon"
        if 945 < pressure <= 970:
            return "Severe Tropical Storm"
        if 970 < pressure <= 990:
            return "Tropical Storm"
        if 990 < pressure <= 1005:
            return "Tropical Depression"
        return "Low Pressure Area"

    return "N/A"


def write_json(path, payload):
    with open(path, "w", encoding="utf-8") as f:
        json.dump(payload, f, indent=2, allow_nan=False)


def parse_paired_df(paired_path):
    csv_text = decode_obfuscated_data(paired_path)
    df = pd.read_csv(io.StringIO(csv_text), comment="#")
    df.columns = df.columns.str.strip()
    if "lead_time_hours" not in df.columns and "lead_time" in df.columns:
        df["lead_time_hours"] = pd.to_timedelta(df["lead_time"]).dt.total_seconds() / 3600.0
    df["track_id_clean"] = df["track_id"].fillna("").astype(str).str.strip()
    return df


def stitch_cycle_history(latest_pt, prior_cycles, cycle_points):
    """Walk backwards through prior cycles matching centers within 600 km."""
    track_pts = [latest_pt]
    curr_lat = latest_pt["lat"]
    curr_lon = latest_pt["lon"]

    for cycle_info in reversed(prior_cycles):
        c_name = cycle_info["cycle"]
        candidates = cycle_points.get(c_name)
        if not candidates:
            continue
        closest_pt = min(
            candidates,
            key=lambda pt: haversine_km(curr_lat, curr_lon, pt["lat"], pt["lon"]),
        )
        if haversine_km(curr_lat, curr_lon, closest_pt["lat"], closest_pt["lon"]) < 600:
            track_pts.append(closest_pt)
            curr_lat = closest_pt["lat"]
            curr_lon = closest_pt["lon"]

    return sorted(track_pts, key=lambda x: x["cycle"])


def load_existing_history(storm_filepath, latest_tid, latest_pt):
    existing_history = []
    if os.path.exists(storm_filepath):
        try:
            with open(storm_filepath, "r", encoding="utf-8") as f_exist:
                exist_data = json.load(f_exist)
                existing_history = exist_data.get("history", [])
        except Exception as e:
            print(f"Warning: Could not read existing storm file {storm_filepath}: {e}")

    # If upgraded from an Invest (WP90-WP99) to a numbered TC, inherit recent matching history
    if not existing_history:
        for fname in sorted(os.listdir(DATA_DIR)):
            if (fname.startswith("tc_positions_WP9") or fname.startswith("tc_positions_9")) and fname.endswith(".json"):
                old_path = os.path.join(DATA_DIR, fname)
                try:
                    with open(old_path, "r", encoding="utf-8") as f_old:
                        old_data = json.load(f_old)
                        old_hist = old_data.get("history", [])
                        if old_hist:
                            last_pt = old_hist[-1]
                            if haversine_km(latest_pt["lat"], latest_pt["lon"], last_pt["lat"], last_pt["lon"]) < 600:
                                print(f"Found matching historical Invest file {fname} for upgraded storm {latest_tid}")
                                existing_history = old_hist
                                break
                except Exception:
                    pass

    # Prevent merging unrelated storms when Invest IDs recycle (> 5 days gap)
    if existing_history:
        try:
            latest_existing_cycle_str = max(pt["cycle"] for pt in existing_history)
            latest_existing_time = datetime.strptime(latest_existing_cycle_str, "%Y-%m-%d %H:%M")
            current_cycle_time = datetime.strptime(latest_pt["cycle"], "%Y-%m-%d %H:%M")
            if (current_cycle_time - latest_existing_time).days > 5:
                print(f"Detected Invest ID reuse for {latest_tid} (gap > 5 days). Resetting old history.")
                existing_history = []
        except Exception as ex:
            print(f"Error checking history age: {ex}")

    return existing_history


def compute_movement(track_pts):
    if len(track_pts) < 2:
        return "Stationary"
    prev = track_pts[-2]
    latest = track_pts[-1]
    dist_km = haversine_km(prev["lat"], prev["lon"], latest["lat"], latest["lon"])
    dt_hours = (
        datetime.strptime(latest["cycle"], "%Y-%m-%d %H:%M")
        - datetime.strptime(prev["cycle"], "%Y-%m-%d %H:%M")
    ).total_seconds() / 3600.0

    if dt_hours <= 0 or dist_km < 0.5:
        return "Stationary"

    speed_kmh = dist_km / dt_hours
    bearing = calculate_bearing(prev["lat"], prev["lon"], latest["lat"], latest["lon"])
    return f"{bearing_to_compass(bearing)} at {speed_kmh:.1f} km/h ({speed_kmh / 1.852:.1f} kt)"


def build_forecast_payload(latest_df, track_id, init_time_str):
    """Extract ensemble-mean forecast track points and uncertainty cone for Leaflet."""
    if latest_df is None or latest_df.empty:
        return None

    storm_df = latest_df[
        (latest_df["track_id_clean"] == track_id)
        & (latest_df["sample"] == -1)
        & (latest_df["lead_time_hours"] >= 0)
    ].sort_values(by="lead_time_hours")

    if storm_df.empty:
        return None

    try:
        init_dt = datetime.strptime(init_time_str, "%Y-%m-%d %H:%M")
    except ValueError:
        init_dt = None

    track = []
    f_lats, f_lons, f_leads = [], [], []

    for _, row in storm_df.iterrows():
        lat = clean_float(row.get("lat"))
        lon = clean_float(row.get("lon"))
        lead = clean_float(row.get("lead_time_hours"))
        if lat is None or lon is None or lead is None:
            continue

        wind_kt = clean_float(row.get("maximum_sustained_wind_speed_knots"))
        pressure_hpa = clean_float(row.get("minimum_sea_level_pressure_hpa"))
        lead_int = int(round(lead))
        valid_time = (
            (init_dt + timedelta(hours=lead)).strftime("%Y-%m-%d %H:%M")
            if init_dt is not None
            else None
        )

        f_lats.append(lat)
        f_lons.append(lon)
        f_leads.append(lead)
        track.append({
            "lead_time_hours": lead_int,
            "valid_time": valid_time,
            "lat": round(lat, 2),
            "lon": round(lon, 2),
            "pressure_hpa": round(pressure_hpa, 1) if pressure_hpa is not None else None,
            "wind_kt": round(wind_kt, 1) if wind_kt is not None else None,
            "wind_kmh": round(wind_kt * 1.852) if wind_kt is not None else None,
            "category": get_category(wind_kt, pressure_hpa),
        })

    if not track:
        return None

    cone = build_cone_polygon_latlon(f_lats, f_lons, f_leads)
    return {
        "init_time": init_time_str,
        "track": track,
        "cone": cone,
    }


def generate_empty_state():
    """Write quiet-basin JSON files when no active Western Pacific storms exist."""
    print("No active Western Pacific storms found. Generating empty state JSON files...")

    write_json(
        os.path.join(DATA_DIR, "tc_positions_latest.json"),
        {
            "active": False,
            "storm_name": None,
            "track_id": None,
            "latest": None,
            "history": [],
            "forecast": None,
        },
    )

    write_json(
        os.path.join(DATA_DIR, "tc_positions_composite.json"),
        {
            "active": False,
            "init_time": None,
            "storms": [],
        },
    )

    index_path = os.path.join(DATA_DIR, "tc_storms_index.json")
    if os.path.exists(index_path):
        try:
            with open(index_path, "r", encoding="utf-8") as f_idx:
                storms_index = json.load(f_idx)
            for item in storms_index:
                item["active"] = False
            write_json(index_path, storms_index)
            print("Marked all storms in index as inactive.")
        except Exception as e:
            print(f"Warning: Could not update index file on empty state: {e}")


def main():
    os.makedirs(DATA_DIR, exist_ok=True)
    manifest_path = os.path.join(DATA_DIR, "cycles_manifest.json")
    if not os.path.exists(manifest_path):
        print(f"Error: Manifest not found at {manifest_path}")
        generate_empty_state()
        return

    with open(manifest_path, "r", encoding="utf-8") as f:
        manifest = json.load(f)

    base_cycles = sorted(manifest.get("base", []), key=lambda c: c["cycle"])
    if not base_cycles:
        print("No base cycles found in manifest.")
        generate_empty_state()
        return

    cycle_points = {}
    parsed_dfs = {}

    for cycle in base_cycles:
        cycle_name = cycle.get("cycle")
        paired_fn = cycle.get("paired")
        if not cycle_name or not paired_fn:
            continue

        paired_path = os.path.join(DATA_DIR, paired_fn)
        if not os.path.exists(paired_path):
            continue

        try:
            df = parse_paired_df(paired_path)
            parsed_dfs[cycle_name] = df

            df_zero = df[
                (df["lead_time_hours"] == 0)
                & (df["track_id_clean"].str.startswith("WP"))
                & (df["sample"] == -1)
            ]

            points = []
            for _, row in df_zero.iterrows():
                lat = clean_float(row.get("lat"))
                lon = clean_float(row.get("lon"))
                if lat is None or lon is None:
                    continue
                points.append({
                    "cycle": cycle_name,
                    "track_id": row["track_id_clean"],
                    "lat": lat,
                    "lon": lon,
                    "pressure": clean_float(row.get("minimum_sea_level_pressure_hpa")),
                    "wind_kt": clean_float(row.get("maximum_sustained_wind_speed_knots")),
                })
            if points:
                cycle_points[cycle_name] = points
        except Exception as e:
            print(f"Error parsing cycle {cycle_name}: {e}")

    latest_cycle = base_cycles[-1]["cycle"]
    latest_pts = cycle_points.get(latest_cycle)
    if not latest_pts:
        print("No active WP tracks in the latest cycle.")
        generate_empty_state()
        return

    # Primary storm = lowest central pressure (fallback to highest wind if pressure missing)
    primary_pt = min(
        latest_pts,
        key=lambda pt: (
            pt["pressure"] if pt["pressure"] is not None else 9999.0,
            -(pt["wind_kt"] if pt["wind_kt"] is not None else 0.0),
        ),
    )
    primary_tid = primary_pt["track_id"]

    active_track_ids = {pt["track_id"] for pt in latest_pts}
    active_storms_info = {}
    composite_storms = []
    latest_df = parsed_dfs.get(latest_cycle)
    prior_cycles = base_cycles[:-1]

    for pt in latest_pts:
        latest_tid = pt["track_id"]
        track_pts = stitch_cycle_history(pt, prior_cycles, cycle_points)
        movement_str = compute_movement(track_pts)

        latest_pt = track_pts[-1]
        oldest_tid = track_pts[0]["track_id"]
        latest_name = get_storm_name(latest_tid)
        oldest_name = get_storm_name(oldest_tid)
        storm_name = (
            f"{latest_name} ({oldest_name})"
            if latest_tid != oldest_tid and "Invest" in oldest_name and "TC" in latest_name
            else latest_name
        )

        print(f"Tracking Storm: {storm_name} ({latest_tid})")

        latest_cat = get_category(latest_pt["wind_kt"], latest_pt["pressure"])
        storm_filename = f"tc_positions_{latest_tid}.json"
        storm_filepath = os.path.join(DATA_DIR, storm_filename)

        existing_history = load_existing_history(storm_filepath, latest_tid, latest_pt)
        history_by_cycle = {h_pt["cycle"]: h_pt for h_pt in existing_history}

        for t_pt in track_pts:
            pt_wind = t_pt["wind_kt"]
            pt_press = t_pt["pressure"]
            history_by_cycle[t_pt["cycle"]] = {
                "cycle": t_pt["cycle"],
                "lat": t_pt["lat"],
                "lon": t_pt["lon"],
                "pressure_hpa": pt_press,
                "wind_kt": pt_wind,
                "wind_kmh": round(pt_wind * 1.852) if pt_wind is not None else None,
                "category": get_category(pt_wind, pt_press),
            }

        merged_history = sorted(history_by_cycle.values(), key=lambda x: x["cycle"])
        forecast_payload = build_forecast_payload(latest_df, latest_tid, latest_pt["cycle"])

        json_output = {
            "active": True,
            "storm_name": storm_name,
            "track_id": latest_tid,
            "latest": {
                "lat": latest_pt["lat"],
                "lon": latest_pt["lon"],
                "pressure_hpa": latest_pt["pressure"],
                "wind_kt": latest_pt["wind_kt"],
                "wind_kmh": round(latest_pt["wind_kt"] * 1.852) if latest_pt["wind_kt"] is not None else None,
                "movement": movement_str,
                "init_time": latest_pt["cycle"],
                "category": latest_cat,
            },
            "history": merged_history,
            "forecast": forecast_payload,
        }

        write_json(storm_filepath, json_output)
        print(f"Storm-specific JSON saved to {storm_filepath}")

        # Short ID alias (e.g. tc_positions_11W.json)
        if latest_tid.startswith("WP") and len(latest_tid) >= 4:
            try:
                num_part = int(latest_tid[2:4])
                short_filepath = os.path.join(DATA_DIR, f"tc_positions_{num_part}W.json")
                write_json(short_filepath, json_output)
            except Exception:
                pass

        if latest_tid == primary_tid:
            write_json(os.path.join(DATA_DIR, "tc_positions_latest.json"), json_output)
            print("Generic tc_positions_latest.json updated.")

        composite_storms.append({
            "track_id": latest_tid,
            "storm_name": storm_name,
            "latest": json_output["latest"],
            "history": merged_history,
            "forecast": forecast_payload,
        })

        active_storms_info[latest_tid] = {
            "storm_name": storm_name,
            "active": True,
            "last_updated": latest_pt["cycle"],
            "latest_lat": latest_pt["lat"],
            "latest_lon": latest_pt["lon"],
            "category": latest_cat,
        }

    # Write composite JSON containing all active storms (for multi-storm interactive map)
    write_json(
        os.path.join(DATA_DIR, "tc_positions_composite.json"),
        {
            "active": True,
            "init_time": latest_cycle,
            "storms": composite_storms,
        },
    )
    print(f"Composite JSON updated with {len(composite_storms)} active system(s).")

    # Maintain/Update storms index file (tc_storms_index.json)
    index_path = os.path.join(DATA_DIR, "tc_storms_index.json")
    storms_index = []
    if os.path.exists(index_path):
        try:
            with open(index_path, "r", encoding="utf-8") as f_idx:
                storms_index = json.load(f_idx)
        except Exception as e:
            print(f"Warning: Could not read index file {index_path}: {e}")

    for item in storms_index:
        if item.get("track_id") not in active_track_ids:
            item["active"] = False

    for tid, info in active_storms_info.items():
        existing_item = next((item for item in storms_index if item.get("track_id") == tid), None)
        if existing_item is not None:
            existing_item.update({
                "storm_name": info["storm_name"],
                "active": True,
                "last_updated": info["last_updated"],
                "latest_lat": info["latest_lat"],
                "latest_lon": info["latest_lon"],
                "category": info["category"],
            })
        else:
            storms_index.append({
                "track_id": tid,
                "storm_name": info["storm_name"],
                "active": True,
                "last_updated": info["last_updated"],
                "latest_lat": info["latest_lat"],
                "latest_lon": info["latest_lon"],
                "category": info["category"],
            })

    storms_index = sorted(storms_index, key=lambda x: x.get("last_updated", ""), reverse=True)
    write_json(index_path, storms_index)
    print(f"Index successfully updated at {index_path}")


if __name__ == "__main__":
    main()
