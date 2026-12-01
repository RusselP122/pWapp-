// src/components/home/featuresCatalog.js
import {
  Cpu,
  Radio,
  Wind,
  ShieldAlert,
  GitFork,
  Activity,
  Flame,
  BarChart3,
  CloudSun,
  CloudRain,
  Layers,
  Compass,
  Waves,
  AlertTriangle
} from "lucide-react";

export const PAR_POLYGON = [
  [5.0, 115.0],
  [15.0, 115.0],
  [21.0, 120.0],
  [25.0, 120.0],
  [25.0, 135.0],
  [5.0, 135.0],
  [5.0, 115.0]
];

export const VIEW_BOUNDS = {
  par: {
    lonMin: 112.0,
    lonMax: 138.0,
    latMin: 3.5,
    latMax: 27.0,
    label: "PAR & WESTERN PACIFIC"
  },
  archipelago: {
    lonMin: 116.2,
    lonMax: 127.8,
    latMin: 4.4,
    latMax: 21.4,
    label: "PHILIPPINE ARCHIPELAGO"
  }
};

export const RADAR_STATIONS = [
  { name: "Aparri", lat: 18.36, lon: 121.63 },
  { name: "Subic", lat: 14.82, lon: 120.36 },
  { name: "Tagaytay", lat: 14.12, lon: 120.97 },
  { name: "Virac", lat: 13.62, lon: 124.33 },
  { name: "Cebu", lat: 10.30, lon: 123.98 },
  { name: "Hinatuan", lat: 8.37, lon: 126.34 },
  { name: "Tampakan", lat: 6.45, lon: 125.05 }
];

export const VOLCANO_SITES = [
  { name: "Pinatubo", key: "pvo", lat: 15.13, lon: 120.35 },
  { name: "Taal", key: "tvo", lat: 14.002, lon: 120.993 },
  { name: "Mayon", key: "mvo", lat: 13.257, lon: 123.685 },
  { name: "Bulusan", key: "bvo", lat: 12.77, lon: 124.05 },
  { name: "Kanlaon", key: "kvo", lat: 10.412, lon: 123.132 },
  { name: "Hibok-Hibok", key: "hvo", lat: 9.203, lon: 124.673 }
];

export const KEY_CITIES = [
  { name: "Baguio", lat: 16.4, lon: 120.6, tag: "Highland" },
  { name: "Tuguegarao", lat: 17.61, lon: 121.73, tag: "Valley" },
  { name: "Metro Manila", lat: 14.6, lon: 120.98, tag: "NCR" },
  { name: "Cebu", lat: 10.32, lon: 123.89, tag: "Visayas" },
  { name: "Davao", lat: 7.19, lon: 125.46, tag: "Mindanao" }
];

export const SEISMIC_ZONES = [
  { name: "Manila Trench", lat: 15.5, lon: 119.3 },
  { name: "Philippine Trench", lat: 11.2, lon: 126.6 },
  { name: "Mindanao Trench", lat: 7.4, lon: 127.0 },
  { name: "Cotabato Trench", lat: 6.1, lon: 123.7 },
  { name: "Marikina / Luzon Fault", lat: 14.8, lon: 121.2 }
];

export function isInsidePar(lat, lon) {
  const normLon = ((lon % 360) + 360) % 360;
  let inside = false;
  for (let i = 0, j = PAR_POLYGON.length - 1; i < PAR_POLYGON.length; j = i++) {
    const yi = PAR_POLYGON[i][0];
    const xi = PAR_POLYGON[i][1];
    const yj = PAR_POLYGON[j][0];
    const xj = PAR_POLYGON[j][1];
    const intersect =
      yi > lat !== yj > lat &&
      normLon < ((xj - xi) * (lat - yi)) / (yj - yi + 0.0000001) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function formatCoords(lat, lon) {
  const latDir = lat >= 0 ? "N" : "S";
  const lonDir = lon >= 0 ? "E" : "W";
  return `${Math.abs(lat).toFixed(1)}°${latDir}, ${Math.abs(lon).toFixed(1)}°${lonDir}`;
}

export function getStormTypeLabel(nature) {
  const types = {
    TD: "Tropical Depression",
    TS: "Tropical Storm",
    TY: "Typhoon",
    STY: "Super Typhoon",
    LO: "Low Pressure Area",
    DB: "Tropical Disturbance",
    TC: "Tropical Cyclone"
  };
  return types[nature] || "Tropical Weather System";
}

export function projectCoord(lon, lat, bounds, width, height) {
  const x = ((lon - bounds.lonMin) / (bounds.lonMax - bounds.lonMin)) * width;
  const y = ((bounds.latMax - lat) / (bounds.latMax - bounds.latMin)) * height;
  return [x, y];
}

/**
 * Decimate GeoJSON rings with a minimal angular distance threshold so
 * 200KB province geometry renders smoothly on 60fps Canvas & 3D planes.
 */
export function extractSimplifiedProvinces(geoJson, minStepDeg = 0.045) {
  if (!geoJson || !Array.isArray(geoJson.features)) return [];

  const simplifyRing = (ring) => {
    if (!Array.isArray(ring) || ring.length < 3) return null;
    const out = [];
    let lastLon = null;
    let lastLat = null;
    for (let i = 0; i < ring.length; i++) {
      const pt = ring[i];
      if (!Array.isArray(pt) || pt.length < 2) continue;
      const [lon, lat] = pt;
      if (
        lastLon === null ||
        i === ring.length - 1 ||
        Math.abs(lon - lastLon) + Math.abs(lat - lastLat) >= minStepDeg
      ) {
        out.push([lon, lat]);
        lastLon = lon;
        lastLat = lat;
      }
    }
    return out.length >= 3 ? out : null;
  };

  const provinces = [];
  for (const feature of geoJson.features) {
    const geom = feature?.geometry;
    if (!geom) continue;
    const name = feature.properties?.PROVINCE || feature.properties?.NAME_1 || "";
    const region = feature.properties?.REGION || "";
    const rings = [];

    if (geom.type === "Polygon" && Array.isArray(geom.coordinates)) {
      for (const ring of geom.coordinates) {
        const simplified = simplifyRing(ring);
        if (simplified) rings.push(simplified);
      }
    } else if (geom.type === "MultiPolygon" && Array.isArray(geom.coordinates)) {
      for (const poly of geom.coordinates) {
        if (!Array.isArray(poly)) continue;
        for (const ring of poly) {
          const simplified = simplifyRing(ring);
          if (simplified) rings.push(simplified);
        }
      }
    }

    if (rings.length > 0) {
      provinces.push({ name, region, rings });
    }
  }
  return provinces;
}

export const CATEGORIES = [
  "All",
  "Forecasts",
  "Cyclones",
  "Radar & Weather",
  "Alerts",
  "Seismology"
];

export const ALL_FEATURES = [
  {
    id: "ai-forecast",
    title: "AI 5-Day Storm Forecast",
    tagline: "Machine learning intensity & trajectory predictions",
    category: "Forecasts",
    badge: "AI-POWERED",
    telemetryCode: "ECMWF AIFS · AI-GFS",
    accentHex: "#38bdf8",
    stageView: "par",
    stageHint: "Multi-model trajectory & spread envelope across PAR",
    icon: Cpu,
    description:
      "Deep learning models (ECMWF AIFS, AI-GFS) estimating tropical disturbance tracks, central pressures, and gust potentials across the Philippine archipelago.",
    link: "/forecast",
    linkText: "Launch AI Forecast",
    tags: ["ECMWF AIFS", "AI-GFS", "PAR Path", "5-Day Horizon"]
  },
  {
    id: "radar",
    title: "Live Doppler Radar",
    tagline: "High-resolution PAGASA station composite loops",
    category: "Radar & Weather",
    badge: "REAL-TIME",
    telemetryCode: "PAGASA DOPPLER · dBZ",
    accentHex: "#10b981",
    stageView: "archipelago",
    stageHint: "Nationwide station composite sweep & convective echo tracking",
    icon: Radio,
    description:
      "Near real-time reflectivity imagery from nationwide PAGASA Doppler radars. Track rainbands, thunderstorm cores, and storm movement with playback loops.",
    link: "/radar",
    linkText: "View Live Radar",
    tags: ["PAGASA Network", "Reflectivity Loop", "Station Selector", "Live"]
  },
  {
    id: "cyclone",
    title: "Tropical Cyclone Tracker",
    tagline: "Real-time track, PAR entry & storm category status",
    category: "Cyclones",
    badge: "CRITICAL",
    telemetryCode: "ATCF · PAR PERIMETER",
    accentHex: "#fb7185",
    stageView: "par",
    stageHint: "Active WPAC storm coordinates, isobars & PAR boundary status",
    icon: Wind,
    description:
      "Track active typhoons, tropical storms, and low-pressure areas. View coordinates, forecast cones, current winds, and PAR boundary status.",
    link: "/cyclone",
    linkText: "Open Cyclone Tracker",
    tags: ["ATCF Live", "PAR Polygon", "JTWC / PAGASA", "Intensity"]
  },
  {
    id: "spaghetti",
    title: "Spaghetti Ensemble Plots",
    tagline: "Multi-model ensemble track convergence & spread",
    category: "Forecasts",
    badge: "ENSEMBLES",
    telemetryCode: "GEFS · ECMWF EPS · UKMET",
    accentHex: "#818cf8",
    stageView: "par",
    stageHint: "Perturbed member spread showing landfall corridor uncertainty",
    icon: GitFork,
    description:
      "Compare GEFS, ECMWF EPS, UKMET, and CMC ensemble members to understand storm path uncertainty and potential Philippine landfall scenarios.",
    link: "/spaghetti",
    linkText: "View Spaghetti Plots",
    tags: ["GEFS 31-Member", "ECMWF EPS", "Model Spread", "Landfall"]
  },
  {
    id: "earthquake",
    title: "Earthquake Monitor",
    tagline: "PHIVOLCS real-time seismic events & fault line maps",
    category: "Seismology",
    badge: "SEISMOLOGY",
    telemetryCode: "PHIVOLCS · SEISMIC STREAM",
    accentHex: "#a78bfa",
    stageView: "archipelago",
    stageHint: "Subduction trenches, active faults & seismic wave propagation",
    icon: Activity,
    description:
      "Interactive earthquake map with magnitude circles, depth scales, active fault overlays, and automatic 1-minute PHIVOLCS feed sync.",
    link: "/earthquake",
    linkText: "Explore Earthquake Map",
    tags: ["PHIVOLCS Feed", "Active Faults", "Magnitude", "Tsunami Risk"]
  },
  {
    id: "volcanoes",
    title: "Volcano Alert Status",
    tagline: "Active volcano bulletins, seismic swarms & SO2 flux",
    category: "Seismology",
    badge: "GEOLOGY",
    telemetryCode: "MVO · TVO · KVO · BVO",
    accentHex: "#fb923c",
    stageView: "archipelago",
    stageHint: "Monitored calderas & live PHIVOLCS seismic swarm telemetry",
    icon: Flame,
    description:
      "Monitor alert levels (Level 0 to 5) for Taal, Mayon, Kanlaon, Bulusan, and other active volcanoes with official PHIVOLCS advisories.",
    link: "/volcanoes",
    linkText: "View Volcano Bulletins",
    tags: ["Alert Levels 0-5", "Mayon", "Taal", "Kanlaon", "SO2 Flux"]
  },
  {
    id: "synoptic",
    title: "Daily Synoptic Reports",
    tagline: "Official synoptic station maximum & minimum temperatures",
    category: "Radar & Weather",
    badge: "CLIMATE DATA",
    telemetryCode: "OGIMET · SYNOPTIC",
    accentHex: "#22d3ee",
    stageView: "archipelago",
    stageHint: "Station temperature extremes & surface thermal gradients",
    icon: BarChart3,
    description:
      "View verified 24-hour extremes, heat index values, and Ogimet observations across PAGASA synoptic stations nationwide.",
    link: "/synoptic-reports",
    linkText: "View Synoptic Reports",
    tags: ["Ogimet Synop", "High/Low Temps", "Heat Index", "Rain Totals"]
  },
  {
    id: "weather-advisory",
    title: "Weather Advisory & Rainfall",
    tagline: "ECMWF IFS & AI multi-model provincial precipitation maps",
    category: "Alerts",
    badge: "ADVISORY",
    telemetryCode: "PROVINCIAL CONSENSUS",
    accentHex: "#38bdf8",
    stageView: "archipelago",
    stageHint: "Live provincial consensus precipitation shading",
    icon: CloudRain,
    description:
      "High-resolution provincial rainfall advisory maps for Shear Lines, Southwest Monsoon (Habagat), Northeast Monsoon (Amihan), and LPA systems.",
    link: "/weather-advisory",
    linkText: "View Advisories",
    tags: ["ECMWF 0.25°", "Shear Line", "Habagat / Amihan", "Provincial"]
  },
  {
    id: "tc-info",
    title: "Tropical Cyclone Bulletins",
    tagline: "Official live storm summary & intensity metrics",
    category: "Cyclones",
    badge: "LIVE BULLETIN",
    telemetryCode: "PRESSURE · WIND RADII",
    accentHex: "#f43f5e",
    stageView: "par",
    stageHint: "Central pressure, sustained winds & distance from landmass",
    icon: Compass,
    description:
      "Comprehensive weather bulletin format showing central pressure, sustained winds, gusts, direction, and distance from major Philippine landmasses.",
    link: "/tc-info",
    linkText: "Read TC Information",
    tags: ["Central Pressure", "Max Gusts", "Movement", "PAR Status"]
  },
  {
    id: "outlook",
    title: "Tropical Weather Outlook",
    tagline: "2-week tropical disturbance genesis guidance",
    category: "Cyclones",
    badge: "GENESIS OUTLOOK",
    telemetryCode: "EXTENDED CYCLOGENESIS",
    accentHex: "#f59e0b",
    stageView: "par",
    stageHint: "Extended LPA formation probability corridors over Philippine Sea",
    icon: AlertTriangle,
    description:
      "Identify potential low-pressure development areas over the Philippine Sea, West Philippine Sea, and Caroline Islands 7 to 14 days in advance.",
    link: "/outlook",
    linkText: "View 2-Week Outlook",
    tags: ["LPA Formation", "Week 1 & 2", "ECMWF / GFS", "Genesis Risk"]
  },
  {
    id: "weather",
    title: "City Weather & Forecast",
    tagline: "Live conditions & hourly forecasts for Philippine cities",
    category: "Radar & Weather",
    badge: "LOCAL WEATHER",
    telemetryCode: "HOURLY · CITY OUTLOOK",
    accentHex: "#60a5fa",
    stageView: "archipelago",
    stageHint: "Urban surface stations, wind streamlines & rain probabilities",
    icon: CloudSun,
    description:
      "Check live temperature, humidity, UV index, rain probability, and 7-day forecasts for Metro Manila, Cebu, Davao, Baguio, and key municipalities.",
    link: "/weather",
    linkText: "Check City Weather",
    tags: ["Hourly Forecast", "Rain Probability", "UV Index", "7-Day Outlook"]
  },
  {
    id: "models",
    title: "Forecast Numerical Models",
    tagline: "Global GFS & ECMWF model run visualizations",
    category: "Forecasts",
    badge: "GLOBAL MODELS",
    telemetryCode: "GFS · ECMWF · MSLP WIND",
    accentHex: "#2dd4bf",
    stageView: "par",
    stageHint: "Synoptic MSLP wind vectors, moisture convergence & rain runs",
    icon: Layers,
    description:
      "Interactive model maps covering GFS Accumulated Rainfall, MSLP wind fields, temperature anomalies, and moisture convergence.",
    link: "/forecast-models",
    linkText: "Open Model Maps",
    tags: ["GFS 0.25°", "Accumulated Rain", "MSLP Wind", "Dynamic Runs"]
  },
  {
    id: "enso",
    title: "ENSO Climate Monitor",
    tagline: "El Niño & La Niña Pacific SST anomaly tracker",
    category: "Forecasts",
    badge: "CLIMATOLOGY",
    telemetryCode: "PACIFIC SST · ONI INDEX",
    accentHex: "#c084fc",
    stageView: "par",
    stageHint: "Pacific zonal SST anomaly oscillation & monsoon rainfall shifts",
    icon: Waves,
    description:
      "Track Niño 3.4 sea surface temperature anomalies, Oceanic Niño Index (ONI), and climate outlook impacts on Philippine seasonal rainfall.",
    link: "/enso",
    linkText: "View ENSO Diagnostics",
    tags: ["Niño 3.4", "SST Anomaly", "Drought / Rain", "Seasonal Forecast"]
  },
  {
    id: "risk-area",
    title: "Risk Area Hazard Assessment",
    tagline: "Vulnerability analysis & high-risk zone mapping",
    category: "Alerts",
    badge: "HAZARDS",
    telemetryCode: "SURGE · FLOOD · LANDSLIDE",
    accentHex: "#fb7185",
    stageView: "archipelago",
    stageHint: "Exposed eastern seaboard & upland river basin hazard corridors",
    icon: ShieldAlert,
    description:
      "Identify high-risk coastal and mountainous regions susceptible to storm surges, riverine flooding, and landslide hazards.",
    link: "/risk-area",
    linkText: "Explore Risk Zones",
    tags: ["Flood Hazards", "Landslide Risk", "Storm Surge", "Preparedness"]
  }
];
