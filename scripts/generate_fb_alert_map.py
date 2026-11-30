import os
import json
import math
import requests
import datetime
from dateutil import parser
import re
import warnings

warnings.filterwarnings("ignore", category=UserWarning)

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import matplotlib.image as mpimg
import matplotlib.patches as patches
import matplotlib.patheffects as patheffects
from matplotlib.patches import FancyBboxPatch
import cartopy.crs as ccrs
import cartopy.feature as cfeature
import shapely
from shapely.geometry import shape, box, Point, Polygon, MultiPolygon
from shapely.validation import make_valid
from shapely.ops import unary_union

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(SCRIPT_DIR)
BASE_DIR = PROJECT_ROOT if os.path.exists(os.path.join(PROJECT_ROOT, "public")) else os.getcwd()

GEOJSON_PATH = os.path.join(BASE_DIR, "public", "data", "ph_provinces.json")
MUNI_GEOJSON_PATH = os.path.join(BASE_DIR, "public", "data", "ph_municipalities.json")
OUTPUT_PATH = os.path.join(BASE_DIR, "public", "facebook_alert_post.png")
CACHE_PATH = os.path.join(BASE_DIR, "public", "data", "cap_alerts.json")
LOGO_PATHS = [
    os.path.join(BASE_DIR, "public", "images", "logo.png"),
    os.path.join(BASE_DIR, "public", "logo512.png"),
    os.path.join(BASE_DIR, "public", "logo192.png")
]

PANAHON_BASE_URL = "https://www.panahon.gov.ph"
PANAHON_CAP_ALERTS_URL = f"{PANAHON_BASE_URL}/api/v1/cap-alerts"
PANAHON_FALLBACK_TOKEN = "9dX46LyxCTqXdl1fbgp0D23VErJHc7KGorDP05kh"
PANAHON_USER_AGENT = (
    "Mozilla/5.0 (Linux; Android 14; SM-A556B) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/158.0.0.0 Mobile Safari/537.36"
)

# Regional Canvas & Map Extent Definitions
# Luzon uses a 4:5 portrait canvas to fit its vertical landmass cleanly without wide ocean margins;
# Visayas and Mindanao use a 16:9 widescreen canvas.
BROADCAST_REGIONS = {
    "luzon": {
        "title": "LUZON",
        "figsize": (10.8, 13.5),
        "header_h": 0.145,
        "extent": [117.65, 125.05, 11.30, 19.10],
    },
    "visayas": {
        "title": "VISAYAS",
        "figsize": (16, 9),
        "header_h": 0.12,
        "extent": [119.20, 127.98, 8.70, 13.05],
    },
    "mindanao": {
        "title": "MINDANAO",
        "figsize": (13.0, 10.5),
        "header_h": 0.135,
        "extent": [117.98, 127.05, 4.38, 10.72],
    }
}

# Color mappings (matching ai_precip_outlook.py and PAGASA levels)
COLORS = {
    'red': '#ef4444',
    'orange': '#f97316',
    'yellow': '#facc15',
    'affecting': '#38bdf8',
    'expecting': '#10b981',
    'default': '#25342a',
    'bg': '#0d1821',
}

def parse_warning_level(text):
    text = str(text).lower()
    if 'red' in text: return 'red'
    if 'orange' in text: return 'orange'
    if 'yellow' in text: return 'yellow'
    return None

def normalize_provinces(provinces_data):
    if not provinces_data:
        return []
    if isinstance(provinces_data, list):
        return provinces_data
    if isinstance(provinces_data, dict):
        return [v for k, v in provinces_data.items() if isinstance(v, dict)]
    return []

def _normalize_weather_system_name(name):
    cleaned = re.sub(r'\s+', ' ', str(name or '')).strip()
    if not cleaned or cleaned.lower() in ['none', 'null', 'undefined']:
        return None
    if cleaned.lower() == 'shearline':
        return 'Shear Line'
    return cleaned

def extract_weather_system(alert):
    if not alert or not isinstance(alert, dict):
        return "Localized Convective Activity"

    # 1. Direct field provided by PAGASA PANaHON API (may be comma/slash-separated)
    ws = alert.get('weather_systems')
    if ws and isinstance(ws, str):
        parts = []
        seen = set()
        for raw_part in re.split(r'\s*[,/]\s*', ws):
            norm = _normalize_weather_system_name(raw_part)
            if norm and norm.lower() not in seen:
                seen.add(norm.lower())
                parts.append(norm)
        if parts:
            return " & ".join(parts)

    # 2. Extract from message text or headline
    msg = str(alert.get('message', ''))
    hdln = str(alert.get('headline', ''))
    combined = (msg + "\n" + hdln).strip()

    # Standard PAGASA label in advisory text: "Weather System: <name>"
    ws_match = re.search(r'Weather\s+System\s*:\s*([^\r\n]+)', combined, re.IGNORECASE)
    if ws_match:
        val = ws_match.group(1).strip()
        val = re.sub(r'[\r\n].*', '', val).strip()
        if val and val.lower() not in ['none', 'null', 'undefined']:
            return val

    # "due to / brought by / associated with"
    sys_match = re.search(r'(?:due to(?: the)?|brought by(?: the)?|associated with(?: the)?)\s+([^\r\n\.,;]+)', combined, re.IGNORECASE)
    if sys_match:
        val = sys_match.group(1).strip()
        if len(val) > 3 and not val.lower().startswith('rainfall') and not val.lower().startswith('thunderstorm'):
            return val.title()

    # Keyword matching against standard meteorology systems
    combined_upper = combined.upper()
    found_systems = []

    tc_match = re.search(r'(SUPER TYPHOON|TYPHOON|SEVERE TROPICAL STORM|TROPICAL STORM|TROPICAL DEPRESSION|TROPICAL CYCLONE)\s+["\']?([A-Z-]{3,})["\']?', combined_upper)
    if tc_match:
        tc_type = tc_match.group(1).title()
        tc_name = tc_match.group(2).upper()
        found_systems.append(f"{tc_type} {tc_name}")
    else:
        if 'SUPER TYPHOON' in combined_upper: found_systems.append("Super Typhoon")
        elif 'TYPHOON' in combined_upper: found_systems.append("Typhoon")
        elif 'SEVERE TROPICAL STORM' in combined_upper: found_systems.append("Severe Tropical Storm")
        elif 'TROPICAL STORM' in combined_upper: found_systems.append("Tropical Storm")
        elif 'TROPICAL DEPRESSION' in combined_upper: found_systems.append("Tropical Depression")
        elif 'TROPICAL CYCLONE' in combined_upper: found_systems.append("Tropical Cyclone")

    if 'SOUTHWEST MONSOON' in combined_upper or 'HABAGAT' in combined_upper:
        found_systems.append("Southwest Monsoon (Habagat)")
    if 'NORTHEASTERLY WINDFLOW' in combined_upper:
        found_systems.append("Northeasterly Windflow")
    elif 'NORTHEAST MONSOON' in combined_upper or 'AMIHAN' in combined_upper:
        found_systems.append("Northeast Monsoon (Amihan)")
    if 'INTERTROPICAL CONVERGENCE ZONE' in combined_upper or 'ITCZ' in combined_upper:
        found_systems.append("Intertropical Convergence Zone (ITCZ)")
    if 'SHEAR LINE' in combined_upper or 'TAIL-END' in combined_upper:
        found_systems.append("Shear Line")
    if 'LOW PRESSURE AREA' in combined_upper or ' LPA ' in combined_upper:
        if 'TROUGH' in combined_upper:
            found_systems.append("Trough of Low Pressure Area (LPA)")
        else:
            found_systems.append("Low Pressure Area (LPA)")
    elif 'TROUGH' in combined_upper:
        found_systems.append("Trough of Weather System")
    if 'EASTERLIES' in combined_upper:
        found_systems.append("Easterlies")

    if found_systems:
        return " & ".join(found_systems[:2])

    return "Localized Convective Activity"

def _extract_csrf_token(html):
    for pattern in (
        r'<meta[^>]+name=["\']csrf-token["\'][^>]+content=["\']([^"\']+)["\']',
        r'<meta[^>]+content=["\']([^"\']+)["\'][^>]+name=["\']csrf-token["\']',
    ):
        m = re.search(pattern, html, re.IGNORECASE)
        if m and m.group(1).strip():
            return m.group(1).strip()
    return None

def fetch_panahon_alerts_direct():
    """Fetch live CAP alerts directly from the www.panahon.gov.ph API."""
    session = requests.Session()
    candidate_tokens = []

    home_headers = {
        "User-Agent": PANAHON_USER_AGENT,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9,fil;q=0.8",
        "sec-ch-ua": '"Chromium";v="158", "Not.A/Brand";v="24", "Google Chrome";v="158"',
        "sec-ch-ua-mobile": "?1",
        "sec-ch-ua-platform": '"Android"',
    }

    try:
        home_res = session.get(f"{PANAHON_BASE_URL}/", headers=home_headers, timeout=15)
        if home_res.ok:
            csrf_token = _extract_csrf_token(home_res.text)
            if csrf_token:
                candidate_tokens.append(csrf_token)
    except Exception:
        pass

    if PANAHON_FALLBACK_TOKEN not in candidate_tokens:
        candidate_tokens.append(PANAHON_FALLBACK_TOKEN)

    api_headers = {
        "sec-ch-ua-platform": '"Android"',
        "Referer": f"{PANAHON_BASE_URL}/",
        "X-Requested-With": "XMLHttpRequest",
        "User-Agent": PANAHON_USER_AGENT,
        "Accept": "*/*",
        "sec-ch-ua": '"Chromium";v="158", "Not.A/Brand";v="24", "Google Chrome";v="158"',
        "sec-ch-ua-mobile": "?1",
    }

    last_err = None
    for token in candidate_tokens:
        try:
            res = session.get(
                PANAHON_CAP_ALERTS_URL,
                params={"token": token},
                headers=api_headers,
                timeout=20,
            )
            if not res.ok:
                last_err = f"HTTP {res.status_code}"
                continue
            content_type = res.headers.get("content-type", "").lower()
            if "json" not in content_type:
                last_err = f"Unexpected content-type: {content_type or 'unknown'}"
                continue
            payload = res.json()
            if (
                isinstance(payload, dict)
                and payload.get("success") is not False
                and isinstance(payload.get("data"), dict)
                and isinstance(payload["data"].get("alert_data"), list)
            ):
                return payload
            last_err = "Invalid JSON payload structure from Panahon API"
        except Exception as e:
            last_err = e

    raise RuntimeError(f"Panahon API request failed ({last_err})")

def get_alerts():
    data = None
    last_error = None
    fetched_live = False

    # 1. Primary: Fetch directly from live PANaHON portal (www.panahon.gov.ph)
    try:
        data = fetch_panahon_alerts_direct()
        fetched_live = True
        print("Successfully fetched live alerts directly from PAGASA PANaHON.")
    except Exception as e:
        last_error = e

    # 2. Secondary fallback: GarbinWx
    if not fetched_live:
        garbin_url = "https://data.garbinwx.org/api/cap-alerts.json"
        try:
            print(f"Notice: Falling back to GarbinWx ({last_error})...")
            res = requests.get(
                garbin_url,
                headers={
                    "User-Agent": "PhilippineWeatherApp/2.0 (contact@garbinwx.org)",
                    "Accept": "application/json"
                },
                timeout=12
            )
            if res.ok:
                payload = res.json()
                if isinstance(payload, dict) and isinstance(payload.get("data"), dict) and isinstance(payload["data"].get("alert_data"), list):
                    data = payload
                    fetched_live = True
        except Exception as e:
            last_error = e

    # Sanitize alerts: remove defacement scripts and dummy notes
    if data and isinstance(data.get("data"), dict) and isinstance(data["data"].get("alert_data"), list):
        data["data"]["alert_data"] = [
            a for a in data["data"]["alert_data"]
            if a and not (
                "<script" in str(a.get("headline", "")) or
                "<script" in str(a.get("message", "")) or
                (a.get("event") == "NOTE" and a.get("subtype") == "NOTE")
            )
        ]

    # Cache freshly fetched alerts to public/data/cap_alerts.json
    if fetched_live and data and data.get("data", {}).get("alert_data"):
        try:
            os.makedirs(os.path.dirname(CACHE_PATH), exist_ok=True)
            with open(CACHE_PATH, "w", encoding="utf-8") as cf:
                json.dump(data, cf, ensure_ascii=False, indent=2)
        except Exception:
            pass

    # 3. Tertiary fallback: Local cached cap_alerts.json
    if not fetched_live:
        print(f"Warning: Failed to fetch live alerts ({last_error}). Falling back to cached cap_alerts.json if available.")
        if os.path.exists(CACHE_PATH):
            with open(CACHE_PATH, "r", encoding="utf-8") as f:
                data = json.load(f)
        else:
            data = {"data": {"alert_data": []}}
    
    alerts = data.get('data', {}).get('alert_data', [])
    filtered_alerts = []
    now = datetime.datetime.now(datetime.timezone.utc)
    
    for a in alerts:
        if not a: continue
        
        event = str(a.get('event', '')).upper()
        type_ = str(a.get('type', '')).upper()
        headline = str(a.get('headline', ''))
        
        event_lower = event.lower()
        subtype_lower = str(a.get('subtype', '')).lower()
        message_lower = str(a.get('message', '')).lower()
        headline_lower = headline.lower()
        
        if 'general flood advisory' in headline_lower or 'general flood advisory' in subtype_lower or 'general flood advisory' in event_lower:
            continue
        if 'thunderstorm information' in headline_lower or 'thunderstorm information' in subtype_lower or 'thunderstorm information' in event_lower:
            continue
        if 'thunderstorm watch' in headline_lower or 'thunderstorm watch' in subtype_lower or 'thunderstorm watch' in event_lower:
            continue
        if 'tropical cyclone' in headline_lower or 'tropical cyclone' in event_lower or 'tropical cyclone' in subtype_lower or 'signal no.' in headline_lower or 'signal no.' in message_lower or 'tcws' in headline_lower:
            continue
            
        if 'final' in subtype_lower:
            continue
            
        if event == "THUNDERSTORM" or type_ == "THUNDERSTORM":
            continue
            
        is_rainfall_related = (
            event == "RAINFALL" or
            event == "FLOOD" or
            'flood' in subtype_lower or
            'rain' in message_lower
        )
        
        if not is_rainfall_related:
            continue
            
        # Check expiry
        if a.get('expires'):
            try:
                expires_dt = parser.parse(a['expires'])
                if expires_dt.tzinfo is None:
                    expires_dt = expires_dt.replace(tzinfo=datetime.timezone(datetime.timedelta(hours=8)))
                if expires_dt < now:
                    continue
            except Exception:
                pass
                
        if a.get('issued_date'):
            try:
                issued_dt = parser.parse(a['issued_date'])
                if issued_dt.tzinfo is None:
                    issued_dt = issued_dt.replace(tzinfo=datetime.timezone(datetime.timedelta(hours=8)))
                diff = (now - issued_dt).total_seconds()
                if diff < -300 or diff > 4 * 3600:
                    continue
            except Exception:
                pass
        
        filtered_alerts.append(a)
        
    return filtered_alerts

def _pair_to_lon_lat(pair):
    """Normalize a [lat, lon] or [lon, lat] coordinate pair into (lon, lat)."""
    if not isinstance(pair, (list, tuple)) or len(pair) < 2:
        return None
    try:
        v1 = float(pair[0])
        v2 = float(pair[1])
    except (TypeError, ValueError):
        return None
    if not (math.isfinite(v1) and math.isfinite(v2)):
        return None
    # Reject projected coordinates (e.g. UTM meters)
    if abs(v1) > 180.0 or abs(v2) > 180.0:
        return None

    # Auto-detect [lon, lat] vs [lat, lon] (Philippines: lon ~110..130, lat ~4..23)
    if abs(v1) > 50.0 and abs(v2) <= 50.0:
        lon, lat = v1, v2
    elif abs(v1) <= 50.0 and abs(v2) > 50.0:
        lon, lat = v2, v1
    elif abs(v1) > 90.0 and abs(v2) <= 90.0:
        lon, lat = v1, v2
    elif abs(v1) <= 90.0 and abs(v2) > 90.0:
        lon, lat = v2, v1
    else:
        lon, lat = v2, v1

    if not (-180.0 <= lon <= 180.0 and -90.0 <= lat <= 90.0):
        return None
    return (lon, lat)

def _ring_to_lon_lat(ring):
    if not isinstance(ring, (list, tuple)):
        return []
    pts = []
    for p in ring:
        pt = _pair_to_lon_lat(p)
        if pt is not None:
            pts.append(pt)
    return pts

def polygon_str_to_shapely(poly_str):
    if not poly_str or not isinstance(poly_str, str): return None
    try:
        parts = poly_str.strip().split()
        ring = []
        for p in parts:
            if ',' in p:
                lat_str, lon_str = p.split(',', 1)
                lon, lat = float(lon_str), float(lat_str)
                if math.isfinite(lon) and math.isfinite(lat) and -180.0 <= lon <= 180.0 and -90.0 <= lat <= 90.0:
                    ring.append((lon, lat))
        if len(ring) >= 3:
            return make_valid(Polygon(ring))
    except Exception:
        pass
    return None

def shape_str_to_shapely(shape_str):
    if not shape_str or not isinstance(shape_str, str): return None
    try:
        coords_data = json.loads(shape_str)
        if not isinstance(coords_data, list) or len(coords_data) == 0:
            return None

        def get_depth(c):
            if isinstance(c, (list, tuple)) and len(c) > 0:
                return 1 + get_depth(c[0])
            return 0

        depth = get_depth(coords_data)

        # Depth 2: [[lat, lon], ...] or [[lon, lat], ...] -> Single Ring
        if depth == 2:
            pts = _ring_to_lon_lat(coords_data)
            if len(pts) >= 3:
                return make_valid(Polygon(pts))

        # Depth 3: [[[lat, lon], ...], [interior ring...]] -> Polygon with rings
        elif depth == 3:
            rings = [pts for ring in coords_data if len(pts := _ring_to_lon_lat(ring)) >= 3]
            if rings:
                return make_valid(Polygon(rings[0], rings[1:]))

        # Depth 4: [[[[lat, lon], ...]]] -> MultiPolygon
        elif depth == 4:
            polys = []
            for poly_rings in coords_data:
                rings = [pts for ring in poly_rings if len(pts := _ring_to_lon_lat(ring)) >= 3]
                if rings:
                    polys.append(Polygon(rings[0], rings[1:]))
            if len(polys) == 1:
                return make_valid(polys[0])
            elif len(polys) > 1:
                return make_valid(MultiPolygon(polys))

    except Exception:
        pass
    return None

def load_regional_geometries():
    LUZON_REGIONS = [
        'Bicol Region (Region V)', 'CALABARZON (Region IV-A)', 'Cagayan Valley (Region II)',
        'Central Luzon (Region III)', 'Cordillera Administrative Region (CAR)',
        'Ilocos Region (Region I)', 'MIMAROPA (Region IV-B)', 'Metropolitan Manila'
    ]
    VISAYAS_REGIONS = [
        'Central Visayas (Region VII)', 'Eastern Visayas (Region VIII)', 'Western Visayas (Region VI)'
    ]
    MINDANAO_REGIONS = [
        'Autonomous Region of Muslim Mindanao (ARMM)', 'Caraga (Region XIII)',
        'Davao Region (Region XI)', 'Northern Mindanao (Region X)',
        'SOCCSKSARGEN (Region XII)', 'Zamboanga Peninsula (Region IX)'
    ]

    all_provs = []
    luzon_main_geoms = []
    palawan_geoms = []
    batanes_babuyan_geoms = []
    visayas_geoms = []
    mindanao_geoms = []
    prov_lookup = {}

    bb_box = box(120.8, 18.7, 122.6, 21.4)
    with open(GEOJSON_PATH, "r", encoding="utf-8") as f:
        geo_data = json.load(f)

    for feat in geo_data["features"]:
        reg = feat["properties"].get("REGION", "")
        pname = feat["properties"].get("NAME_1", feat["properties"].get("PROVINCE", ""))
        geom = make_valid(shape(feat["geometry"]))
        all_provs.append(geom)

        clean_pname = pname.strip().lower()
        if 'manila' in clean_pname: clean_pname = 'metropolitan manila'
        prov_lookup[clean_pname] = geom

        if reg in LUZON_REGIONS:
            if pname.lower() == "palawan":
                palawan_geoms.append(geom)
            elif pname.lower() == "batanes":
                batanes_babuyan_geoms.append(geom)
            elif pname.lower() == "cagayan":
                babuyan_part = geom.intersection(bb_box)
                cagayan_main = geom.difference(bb_box)
                if not babuyan_part.is_empty:
                    batanes_babuyan_geoms.append(babuyan_part)
                if not cagayan_main.is_empty:
                    luzon_main_geoms.append(cagayan_main)
            else:
                luzon_main_geoms.append(geom)
        elif reg in VISAYAS_REGIONS:
            visayas_geoms.append(geom)
        elif reg in MINDANAO_REGIONS:
            mindanao_geoms.append(geom)

    return {
        "all": all_provs,
        "land": unary_union(all_provs) if all_provs else None,
        "luzon_main": luzon_main_geoms,
        "palawan": palawan_geoms,
        "batanes_babuyan": batanes_babuyan_geoms,
        "visayas": visayas_geoms,
        "mindanao": mindanao_geoms,
        "prov_lookup": prov_lookup
    }

def get_ph_lakes():
    """
    Loads all major Philippine inland lakes (Laguna de Bay, Taal Lake, Naujan Lake,
    Bato Lake, Buhi Lake, Lake Lanao, Lake Mainit, Lake Buluan, Danao Lake, etc.)
    from ph_municipalities.json Waterbody features, falling back to enclosed
    laguna/taal province-boundary cutouts if ph_municipalities.json is unavailable.
    """
    lake_geoms = []
    if os.path.exists(MUNI_GEOJSON_PATH):
        try:
            with open(MUNI_GEOJSON_PATH, "r", encoding="utf-8") as f:
                muni_data = json.load(f)
            for feat in muni_data.get("features", []):
                props = feat.get("properties") or {}
                if (props.get("ENGTYPE_2") == "Waterbody" or props.get("TYPE_2") == "Waterbody") and feat.get("geometry"):
                    lake_geoms.append(make_valid(shape(feat["geometry"])))
        except Exception as e:
            print(f"Notice loading Waterbody lakes from ph_municipalities.json: {e}")

    if lake_geoms:
        return unary_union(lake_geoms)

    # Fallback: extract enclosed Laguna de Bay and Taal Lake holes from ph_provinces.json
    try:
        with open(GEOJSON_PATH, "r", encoding="utf-8") as f:
            geo_data = json.load(f)

        all_geoms = [make_valid(shape(feat["geometry"])) for feat in geo_data.get("features", []) if feat.get("geometry")]
        if not all_geoms:
            return None

        u_all = unary_union(all_geoms)
        polys = [u_all] if u_all.geom_type == "Polygon" else (list(u_all.geoms) if u_all.geom_type == "MultiPolygon" else [])
        holes = [Polygon(ring) for poly in polys for ring in poly.interiors if Polygon(ring).area > 0.0005]
        if holes:
            return unary_union(holes)
    except Exception as e:
        print(f"Notice loading inland lakes: {e}")
    return None

def _plot_alert_geometries(ax, shapes_list, u_lakes, linewidth=0.75):
    """Render alert geometries on a GeoAxes with inland lakes subtracted."""
    for s in sorted(shapes_list, key=lambda x: x['priority']):
        geom = s['geometry']
        if u_lakes and not u_lakes.is_empty:
            try:
                diff_geom = geom.difference(u_lakes)
                if not diff_geom.is_empty:
                    geom = diff_geom
            except Exception:
                pass
        ax.add_geometries(
            [geom],
            crs=ccrs.PlateCarree(),
            facecolor=s['color'],
            edgecolor='#ffffff',
            linewidth=linewidth,
            alpha=0.92,
            zorder=5,
        )

def _render_inset_box(fig, rect, title, pill_w, title_fs, extent, border_geoms, inset_alerts, u_lakes):
    """Render a framed Palawan or Batanes & Babuyan inset mini-map."""
    inset_bg = FancyBboxPatch(
        (rect[0] - 0.004, rect[1] - 0.004),
        rect[2] + 0.008,
        rect[3] + 0.008,
        boxstyle='round,pad=0.004,rounding_size=0.012',
        transform=fig.transFigure,
        facecolor='#162533',
        edgecolor='#38bdf8',
        lw=1.5,
        zorder=30,
    )
    fig.patches.append(inset_bg)

    title_pill = FancyBboxPatch(
        (rect[0] + 0.010, rect[1] + rect[3] - 0.036),
        pill_w,
        0.027,
        boxstyle='round,pad=0.0,rounding_size=0.007',
        transform=fig.transFigure,
        facecolor='#0369a1',
        edgecolor='none',
        zorder=32,
    )
    fig.patches.append(title_pill)
    fig.text(
        rect[0] + 0.010 + pill_w / 2,
        rect[1] + rect[3] - 0.0225,
        title,
        fontsize=title_fs,
        fontweight='heavy',
        color='#ffffff',
        ha='center',
        va='center',
        zorder=33,
    )

    ax_in = fig.add_axes(rect, projection=ccrs.PlateCarree(), zorder=31)
    ax_in.set_extent(extent, crs=ccrs.PlateCarree())
    ax_in.set_aspect('auto')
    ax_in.set_facecolor('#162533')
    for spine in ax_in.spines.values():
        spine.set_visible(False)
    ax_in.add_feature(cfeature.OCEAN, facecolor='#162533', zorder=0)
    if border_geoms:
        ax_in.add_geometries(
            border_geoms,
            crs=ccrs.PlateCarree(),
            facecolor='#25342a',
            edgecolor='#475569',
            linewidth=0.8,
            alpha=0.85,
            zorder=3,
        )
        ax_in.add_geometries(
            border_geoms,
            crs=ccrs.PlateCarree(),
            facecolor='none',
            edgecolor='#0f172a',
            linewidth=1.1,
            zorder=4,
        )
    else:
        ax_in.add_feature(cfeature.LAND, facecolor='#25342a', zorder=1)
        ax_in.add_feature(cfeature.COASTLINE, linewidth=1.2, edgecolor='#0f172a', zorder=4)
    _plot_alert_geometries(ax_in, inset_alerts, u_lakes, linewidth=0.7)
    if u_lakes and not u_lakes.is_empty:
        ax_in.add_geometries([u_lakes], crs=ccrs.PlateCarree(), facecolor='#162533', edgecolor='#0f172a', linewidth=0.8, zorder=6)

def main():
    print("Loading geographic data...")
    if not os.path.exists(GEOJSON_PATH):
        print(f"Error: Could not find {GEOJSON_PATH}")
        return
        
    geoms_dict = load_regional_geometries()
    u_lakes = get_ph_lakes()
    u_land = geoms_dict.get("land")
    if u_land is not None and u_lakes is not None and not u_lakes.is_empty:
        try:
            u_land = u_land.difference(u_lakes)
        except Exception:
            pass
    
    print("Fetching alerts...")
    alerts = get_alerts()
    print(f"Found {len(alerts)} active alerts.")
    
    # Collect alert shapes
    alert_shapes = []
    
    for alert in alerts:
        provinces = normalize_provinces(alert.get('provinces'))
        for prov in provinces:
            province_name = prov.get('province') or prov.get('areaDesc')
            municipality_name = prov.get('municipality')
            name = municipality_name if municipality_name else province_name
            if not name: continue
            
            area_type = str(prov.get('type', '')).lower()
            
            warning_level = None
            if area_type in ['yellow', 'orange', 'red']:
                warning_level = area_type
            else:
                level_text = f"{prov.get('headline','')} {prov.get('description','')} {alert.get('headline','')} {alert.get('description','')} {alert.get('subtype','')}"
                warning_level = parse_warning_level(level_text)
                
            if warning_level in ['red', 'orange', 'yellow']:
                color = COLORS[warning_level]
            elif area_type in ['affecting', 'light-moderate', 'light moderate', 'moderate']:
                color = COLORS['affecting']
            elif area_type in ['expecting', 'expected']:
                color = COLORS['expecting']
            else:
                color = COLORS['affecting']
                
            geom = None
            if prov.get('shape'):
                geom = shape_str_to_shapely(prov.get('shape'))
            if not geom and prov.get('polygon'):
                geom = polygon_str_to_shapely(prov.get('polygon'))
                
            color_label = None
            if color == COLORS['red']: color_label = '🔴 RED WARNING'
            elif color == COLORS['orange']: color_label = '🟠 ORANGE WARNING'
            elif color == COLORS['yellow']: color_label = '🟡 YELLOW ADVISORY'
            elif color == COLORS['affecting']: color_label = '🟦 AFFECTING'
            elif color == COLORS['expecting']: color_label = '🟩 EXPECTING'

            priority_map = {'#ef4444': 5, '#f97316': 4, '#facc15': 3, '#38bdf8': 2, '#10b981': 1}
            priority = priority_map.get(color, 0)

            if geom and not geom.is_empty:
                alert_shapes.append({
                    'name': name,
                    'province': province_name,
                    'municipality': municipality_name,
                    'color_label': color_label,
                    'geometry': geom,
                    'color': color,
                    'priority': priority,
                    'alert': alert
                })
            elif not municipality_name:
                # Fallback to province lookup geometry ONLY if it's a province-wide alert without municipality
                c_prov = str(province_name or '').strip().lower()
                if 'manila' in c_prov: c_prov = 'metropolitan manila'
                matched_geom = geoms_dict["prov_lookup"].get(c_prov)
                if matched_geom:
                    alert_shapes.append({
                        'name': name,
                        'province': province_name,
                        'municipality': municipality_name,
                        'color_label': color_label,
                        'geometry': matched_geom,
                        'color': color,
                        'priority': priority,
                        'alert': alert
                    })

    if not alert_shapes:
        print("No active rainfall alerts found. No images will be generated.")
        return

    # Sort shapes by priority so higher priority warnings render on top
    alert_shapes.sort(key=lambda x: x['priority'])

    # Determine which island groups have active alerts
    u_luzon = unary_union(geoms_dict["luzon_main"] + geoms_dict["palawan"] + geoms_dict["batanes_babuyan"])
    u_visayas = unary_union(geoms_dict["visayas"])
    u_mindanao = unary_union(geoms_dict["mindanao"])

    active_groups = set()
    for shape_item in alert_shapes:
        geom = shape_item['geometry']
        assigned_group = None
        if geom.intersects(u_luzon):
            assigned_group = "Luzon"
        elif geom.intersects(u_visayas):
            assigned_group = "Visayas"
        elif geom.intersects(u_mindanao):
            assigned_group = "Mindanao"
        else:
            # Fallback to centroid proximity
            c = geom.centroid
            d_luz = u_luzon.distance(c)
            d_vis = u_visayas.distance(c)
            d_min = u_mindanao.distance(c)
            min_d = min(d_luz, d_vis, d_min)
            if min_d == d_luz: assigned_group = "Luzon"
            elif min_d == d_vis: assigned_group = "Visayas"
            else: assigned_group = "Mindanao"
            
        shape_item['island_group'] = assigned_group
        active_groups.add(assigned_group)

    pst = datetime.timezone(datetime.timedelta(hours=8))

    # ── Render TV Broadcast Map for each active region ────────────────────────
    for target_group in ["Luzon", "Visayas", "Mindanao"]:
        if target_group not in active_groups:
            print(f"No alerts in {target_group}. Skipping.")
            continue

        print(f"Rendering broadcast map for {target_group}...")
        region_key = target_group.lower()
        region_info = BROADCAST_REGIONS[region_key]
        target_alerts = [s for s in alert_shapes if s.get('island_group') == target_group]

        # Extract distinct alerts that affect this target region (highest severity first)
        group_alerts = []
        seen_alert_ids = set()
        for s in sorted(target_alerts, key=lambda x: x['priority'], reverse=True):
            alt = s.get('alert')
            if alt:
                aid = alt.get('identifier') or alt.get('headline')
                if aid and aid not in seen_alert_ids:
                    seen_alert_ids.add(aid)
                    group_alerts.append(alt)
        if not group_alerts and alerts:
            group_alerts = [alerts[0]]

        # Determine weather system(s) for this region without duplicate entries
        systems = []
        seen_systems = set()
        for alt in group_alerts:
            ws = extract_weather_system(alt)
            for item in ws.split(" & "):
                clean_item = item.strip()
                if clean_item and clean_item.lower() not in seen_systems:
                    seen_systems.add(clean_item.lower())
                    systems.append(clean_item)
        region_weather_system = " & ".join(systems) if systems else "Localized Convective Activity"

        # Determine advisory title and issue time for this region
        primary_alert = group_alerts[0] if group_alerts else None
        region_advisory_title = (primary_alert.get('headline') or 'Rainfall Advisory').strip() if primary_alert else 'Rainfall Advisory'

        issued_date_raw = primary_alert.get('issued_date') if primary_alert else None
        if issued_date_raw:
            try:
                dt_obj = parser.parse(issued_date_raw)
                if dt_obj.tzinfo is None:
                    dt_obj = dt_obj.replace(tzinfo=pst)
                issued_time_str = dt_obj.strftime("%I:%M %p, %d %B %Y (%A)")
                short_time = dt_obj.strftime("%I:%M %p")
            except Exception:
                issued_time_str = datetime.datetime.now(pst).strftime("%I:%M %p, %d %B %Y (%A)")
                short_time = datetime.datetime.now(pst).strftime("%I:%M %p")
        else:
            issued_time_str = datetime.datetime.now(pst).strftime("%I:%M %p, %d %B %Y (%A)")
            short_time = datetime.datetime.now(pst).strftime("%I:%M %p")

        # Canvas & Main Map Axis (placed strictly below the top header banner)
        figsize = region_info["figsize"]
        header_h = region_info["header_h"]
        fig = plt.figure(figsize=figsize, dpi=200)
        fig.patch.set_facecolor(COLORS['bg'])

        ax = fig.add_axes([0, 0, 1, 1.0 - header_h], projection=ccrs.PlateCarree())
        ax.set_extent(region_info["extent"], crs=ccrs.PlateCarree())
        ax.set_facecolor('#162533')
        for spine in ax.spines.values():
            spine.set_visible(False)

        # Deep Navy Ocean & Dark Slate-Olive Land (matching ai_precip_outlook.py)
        ax.add_feature(cfeature.OCEAN, facecolor='#162533', zorder=0)
        if u_land is not None and not u_land.is_empty:
            ax.add_geometries([u_land], crs=ccrs.PlateCarree(), facecolor='#25342a', edgecolor='none', zorder=1)
        else:
            ax.add_feature(cfeature.LAND, facecolor='#25342a', zorder=1)

        # Base province boundaries & coastlines
        if "all" in geoms_dict:
            ax.add_geometries(geoms_dict["all"], crs=ccrs.PlateCarree(), facecolor='none', edgecolor='#475569', linewidth=0.8, alpha=0.85, zorder=3)
        if u_land is not None and not u_land.is_empty:
            ax.add_geometries([u_land], crs=ccrs.PlateCarree(), facecolor='none', edgecolor='#0f172a', linewidth=1.2, zorder=4)
        else:
            ax.add_feature(cfeature.COASTLINE, linewidth=1.3, edgecolor='#0f172a', zorder=4)

        # Plot alert shapes (with lakes subtracted so inland water bodies are not colored)
        _plot_alert_geometries(ax, target_alerts, u_lakes, linewidth=0.75)

        # Paint inland lakes as clean ocean water above alerts and borders (matching ai_precip_outlook.py)
        if u_lakes and not u_lakes.is_empty:
            ax.add_geometries([u_lakes], crs=ccrs.PlateCarree(), facecolor='#162533', edgecolor='#0f172a', linewidth=0.95, zorder=6)

        # ── Dedicated Inset Mini-Maps on Luzon View (Always Shown, matching ai_precip_outlook.py) ──
        if region_key == "luzon":
            u_palawan = unary_union(geoms_dict["palawan"]) if geoms_dict.get("palawan") else None
            palawan_alerts = [
                s for s in target_alerts
                if (s.get('province', '').lower() == 'palawan') or
                   (u_palawan and s['geometry'].intersects(u_palawan))
            ]

            u_bb = unary_union(geoms_dict["batanes_babuyan"]) if geoms_dict.get("batanes_babuyan") else None
            bb_alerts = [
                s for s in target_alerts
                if (s.get('province', '').lower() == 'batanes') or
                   (u_bb and s['geometry'].intersects(u_bb))
            ]

            # 1. Palawan Inset (Bottom-Left)
            _render_inset_box(
                fig,
                rect=[0.025, 0.025, 0.245, 0.285],
                title='PALAWAN',
                pill_w=0.115,
                title_fs=9.5,
                extent=[116.70, 120.40, 7.50, 12.88],
                border_geoms=geoms_dict.get("palawan"),
                inset_alerts=palawan_alerts,
                u_lakes=u_lakes,
            )

            # 2. Batanes & Babuyan Inset (Upper-Right)
            _render_inset_box(
                fig,
                rect=[0.735, 0.510, 0.240, 0.300],
                title='BATANES & BABUYAN',
                pill_w=0.195,
                title_fs=8.8,
                extent=[120.71, 122.53, 18.60, 21.45],
                border_geoms=geoms_dict.get("batanes_babuyan"),
                inset_alerts=bb_alerts,
                u_lakes=u_lakes,
            )

        # ── Top Broadcast Header Banner ──────────────────────────────────────
        header_y0 = 1.0 - header_h
        header_bg = patches.Rectangle((0, header_y0), 1, header_h, transform=fig.transFigure, facecolor='#0b131a', alpha=0.97, zorder=40)
        fig.patches.append(header_bg)
        header_divider = patches.Rectangle((0, header_y0), 1, 0.002, transform=fig.transFigure, facecolor='#1e293b', zorder=41)
        fig.patches.append(header_divider)

        sub_title = f'{target_group.upper()} · {region_weather_system} · {short_time}'
        legend_items = [
            ("EXPECTING", COLORS['expecting'], '#000000'),
            ("AFFECTING", COLORS['affecting'], '#000000'),
            ("YELLOW", COLORS['yellow'], '#000000'),
            ("ORANGE", COLORS['orange'], '#ffffff'),
            ("RED", COLORS['red'], '#ffffff'),
        ]
        found_logo = next((p for p in LOGO_PATHS if os.path.exists(p)), None)

        if region_key == "luzon":
            # Two-row header tailored for 4:5 portrait width (10.8" x 13.5")
            if found_logo:
                try:
                    logo_img = mpimg.imread(found_logo)
                    logo_ax = fig.add_axes([0.025, 0.908, 0.105, 0.078], zorder=45)
                    logo_ax.imshow(logo_img)
                    logo_ax.axis('off')
                except Exception:
                    fig.text(0.075, 0.947, 'PHIL\nWX', fontsize=12, fontweight='heavy', color='#38bdf8', ha='center', va='center', zorder=42)
            else:
                fig.text(0.075, 0.947, 'PHIL\nWX', fontsize=12, fontweight='heavy', color='#38bdf8', ha='center', va='center', zorder=42)

            cx = 0.56
            title_pill = FancyBboxPatch((cx - 0.39, 0.946), 0.78, 0.038, boxstyle='round,pad=0.0,rounding_size=0.010',
                                        transform=fig.transFigure, facecolor='#1e293b', edgecolor='#38bdf8', lw=1.2, zorder=41)
            fig.patches.append(title_pill)
            fig.text(cx, 0.965, 'RAINFALL ADVISORY', fontsize=19, fontweight='heavy', color='#f8fafc', ha='center', va='center', zorder=42)

            sub_pill_w = min(0.80, max(0.46, len(sub_title) * 0.0094 + 0.04))
            sub_pill = FancyBboxPatch((cx - sub_pill_w / 2, 0.909), sub_pill_w, 0.029, boxstyle='round,pad=0.0,rounding_size=0.008',
                                      transform=fig.transFigure, facecolor='#0369a1', edgecolor='none', zorder=41)
            fig.patches.append(sub_pill)
            sub_fs = 8.4 if len(sub_title) > 68 else (9.2 if len(sub_title) > 52 else 10.0)
            fig.text(cx, 0.9235, sub_title, fontsize=sub_fs, fontweight='bold', color='#ffffff', ha='center', va='center', zorder=42)

            # Row 2: Full-width Warning Level Legend bar
            fig.text(0.03, 0.880, 'WARNING LEVELS', fontsize=8.5, fontweight='bold', color='#94a3b8', ha='left', va='center', zorder=42)
            start_x = 0.215
            lp_w = 0.142
            spacing = 0.011
            y_pill = 0.866
            h_pill = 0.028
            for i, (l_name, l_color, l_tc) in enumerate(legend_items):
                px = start_x + i * (lp_w + spacing)
                lpill = FancyBboxPatch((px, y_pill), lp_w, h_pill, boxstyle='round,pad=0.0,rounding_size=0.006',
                                       transform=fig.transFigure, facecolor=l_color, edgecolor='#ffffff', lw=0.9, zorder=42)
                fig.patches.append(lpill)
                fig.text(px + lp_w / 2, y_pill + h_pill / 2, l_name, fontsize=8.5, fontweight='heavy',
                         color=l_tc, ha='center', va='center', zorder=43)
        else:
            # Landscape header (Visayas 16:9 and Mindanao ~5:4: Logo | Title/Subtitle | Legend)
            is_compact_landscape = figsize[0] < 15.0
            logo_rect = [0.015, 0.875, 0.085, 0.112] if is_compact_landscape else [0.015, 0.888, 0.08, 0.10]
            if found_logo:
                try:
                    logo_img = mpimg.imread(found_logo)
                    logo_ax = fig.add_axes(logo_rect, zorder=45)
                    logo_ax.imshow(logo_img)
                    logo_ax.axis('off')
                except Exception:
                    fig.text(0.055, 1.0 - header_h / 2, 'PHIL\nWX', fontsize=12, fontweight='heavy', color='#38bdf8', ha='center', va='center', zorder=42)
            else:
                fig.text(0.055, 1.0 - header_h / 2, 'PHIL\nWX', fontsize=12, fontweight='heavy', color='#38bdf8', ha='center', va='center', zorder=42)

            if is_compact_landscape:
                cx = 0.352
                title_pill = FancyBboxPatch((cx - 0.195, 0.933), 0.39, 0.050, boxstyle='round,pad=0.0,rounding_size=0.012',
                                            transform=fig.transFigure, facecolor='#1e293b', edgecolor='#38bdf8', lw=1.2, zorder=41)
                fig.patches.append(title_pill)
                fig.text(cx, 0.958, 'RAINFALL ADVISORY', fontsize=18.5, fontweight='heavy', color='#f8fafc', ha='center', va='center', zorder=42)

                sub_pill_w = min(0.475, max(0.32, len(sub_title) * 0.0076 + 0.03))
                sub_pill = FancyBboxPatch((cx - sub_pill_w / 2, 0.883), sub_pill_w, 0.038, boxstyle='round,pad=0.0,rounding_size=0.010',
                                          transform=fig.transFigure, facecolor='#0369a1', edgecolor='none', zorder=41)
                fig.patches.append(sub_pill)
                if len(sub_title) > 68:
                    sub_font_size = 7.0
                elif len(sub_title) > 52:
                    sub_font_size = 7.8
                elif len(sub_title) > 38:
                    sub_font_size = 8.8
                else:
                    sub_font_size = 9.8
                fig.text(cx, 0.902, sub_title, fontsize=sub_font_size, fontweight='bold', color='#ffffff', ha='center', va='center', zorder=42)

                start_x = 0.608
                lp_w = 0.072
                spacing = 0.005
                total_w = len(legend_items) * lp_w + (len(legend_items) - 1) * spacing
                y_pill = 0.934
                h_pill = 0.042
                for i, (l_name, l_color, l_tc) in enumerate(legend_items):
                    px = start_x + i * (lp_w + spacing)
                    lpill = FancyBboxPatch((px, y_pill), lp_w, h_pill, boxstyle='round,pad=0.0,rounding_size=0.006',
                                           transform=fig.transFigure, facecolor=l_color, edgecolor='#ffffff', lw=0.9, zorder=42)
                    fig.patches.append(lpill)
                    fig.text(px + lp_w / 2, y_pill + h_pill / 2, l_name, fontsize=7.6, fontweight='heavy',
                             color=l_tc, ha='center', va='center', zorder=43)

                fig.text(start_x + total_w / 2, 0.896, 'PAGASA RAINFALL WARNING LEVELS', fontsize=8.4, fontweight='bold',
                         color='#94a3b8', ha='center', va='center', zorder=42)
            else:
                cx = 0.365
                title_pill = FancyBboxPatch((cx - 0.19, 0.936), 0.38, 0.048, boxstyle='round,pad=0.0,rounding_size=0.012',
                                            transform=fig.transFigure, facecolor='#1e293b', edgecolor='#38bdf8', lw=1.2, zorder=41)
                fig.patches.append(title_pill)
                fig.text(cx, 0.960, 'RAINFALL ADVISORY', fontsize=20, fontweight='heavy', color='#f8fafc', ha='center', va='center', zorder=42)

                sub_pill_w = min(0.49, max(0.30, len(sub_title) * 0.0064 + 0.03))
                sub_pill = FancyBboxPatch((cx - sub_pill_w / 2, 0.892), sub_pill_w, 0.034, boxstyle='round,pad=0.0,rounding_size=0.010',
                                          transform=fig.transFigure, facecolor='#0369a1', edgecolor='none', zorder=41)
                fig.patches.append(sub_pill)
                if len(sub_title) > 68:
                    sub_font_size = 7.6
                elif len(sub_title) > 52:
                    sub_font_size = 8.4
                elif len(sub_title) > 38:
                    sub_font_size = 9.5
                else:
                    sub_font_size = 10.2
                fig.text(cx, 0.909, sub_title, fontsize=sub_font_size, fontweight='bold', color='#ffffff', ha='center', va='center', zorder=42)

                # Top-right Warning Level Legend Pills (strictly x >= 0.630)
                start_x = 0.632
                lp_w = 0.064
                spacing = 0.005
                total_w = len(legend_items) * lp_w + (len(legend_items) - 1) * spacing
                y_pill = 0.937
                h_pill = 0.036
                for i, (l_name, l_color, l_tc) in enumerate(legend_items):
                    px = start_x + i * (lp_w + spacing)
                    lpill = FancyBboxPatch((px, y_pill), lp_w, h_pill, boxstyle='round,pad=0.0,rounding_size=0.006',
                                           transform=fig.transFigure, facecolor=l_color, edgecolor='#ffffff', lw=0.9, zorder=42)
                    fig.patches.append(lpill)
                    fig.text(px + lp_w / 2, y_pill + h_pill / 2, l_name, fontsize=8.2, fontweight='heavy',
                             color=l_tc, ha='center', va='center', zorder=43)

                fig.text(start_x + total_w / 2, 0.904, 'PAGASA RAINFALL WARNING LEVELS', fontsize=8.8, fontweight='bold',
                         color='#94a3b8', ha='center', va='center', zorder=42)

        # ── Source Attribution Badge (Bottom-Right) ──────────────────────────
        fig.text(
            0.978,
            0.020,
            'SOURCE: DOST-PAGASA',
            fontsize=9.2,
            fontweight='heavy',
            color='#e2e8f0',
            ha='right',
            va='bottom',
            zorder=52,
            bbox=dict(
                boxstyle='round,pad=0.35,rounding_size=0.22',
                facecolor='#0b131a',
                edgecolor='#334155',
                linewidth=0.9,
                alpha=0.90,
            ),
            path_effects=[patheffects.withStroke(linewidth=2.0, foreground='#0b131a', alpha=0.9)],
        )

        # Save map image
        out_path = OUTPUT_PATH.replace(".png", f"_{target_group}.png")
        fig.savefig(out_path, dpi=200, facecolor=COLORS['bg'], edgecolor='none')
        plt.close(fig)
        print(f"Map successfully saved to {out_path}")

        # ── Generate Facebook Text Caption ───────────────────────────────────
        caption_lines = []
        caption_lines.append(f"⚠️ RAINFALL ADVISORY: {target_group.upper()} ⚠️")
        caption_lines.append(f"WEATHER SYSTEM: {region_weather_system}")
        if region_advisory_title and "WEATHER ADVISORY" not in region_advisory_title.upper():
            caption_lines.append(f"ADVISORY: {region_advisory_title}")
        caption_lines.append(f"Issued at: {issued_time_str}")
        caption_lines.append("")
        
        grouped_areas = {}
        for s in target_alerts:
            label = s.get('color_label')
            if not label: continue
            
            if label not in grouped_areas:
                grouped_areas[label] = {}
                
            prov_name = s.get('province')
            muni_name = s.get('municipality')
            if not prov_name: continue
                
            if prov_name not in grouped_areas[label]:
                grouped_areas[label][prov_name] = set()
                
            if muni_name:
                grouped_areas[label][prov_name].add(muni_name)
                
        full_labels = {
            '🔴 RED WARNING': '🔴 RED WARNING (Emergency)\nSerious flooding expected. Evacuate.',
            '🟠 ORANGE WARNING': '🟠 ORANGE WARNING (High)\nFlooding is threatening. Be prepared.',
            '🟡 YELLOW ADVISORY': '🟡 YELLOW ADVISORY (Moderate)\nFlooding is possible. Monitor updates.',
            '🟦 AFFECTING': '🟦 AFFECTING (Light / Moderate)\nCurrently affecting the area.',
            '🟩 EXPECTING': '🟩 EXPECTING (Standby)\nExpected to affect the area.'
        }
        
        for base_label, full_label in full_labels.items():
            if base_label in grouped_areas and grouped_areas[base_label]:
                caption_lines.append(full_label)
                caption_lines.append("Affected Areas:")
                
                for prov in sorted(grouped_areas[base_label].keys()):
                    munis = sorted(list(grouped_areas[base_label][prov]))
                    hashtag_prov = f"#{prov.replace(' ', '')}"
                    if munis:
                        munis_str = ", ".join(munis)
                        caption_lines.append(f" • {hashtag_prov} ({munis_str})")
                    else:
                        caption_lines.append(f" • {hashtag_prov}")
                
                caption_lines.append("")
        
        caption_lines.append("Data automatically generated from Real-Time DOST-PAGASA.")
        caption_lines.append("Always verify information with official sources.")
        
        caption_path = OUTPUT_PATH.replace(".png", f"_{target_group}.txt")
        with open(caption_path, "w", encoding="utf-8") as f:
            f.write("\n".join(caption_lines))
        print(f"Caption successfully saved to {caption_path}")

if __name__ == "__main__":
    main()
