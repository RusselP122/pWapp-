import React, { useState, useEffect, useRef, useMemo } from "react";
import {
  CloudRain,
  ChevronUp,
  ChevronDown,
  Compass,
  Layers,
  MapPin,
  ShieldAlert,
  ShieldCheck,
  Download,
  FileText,
  Map as MapIcon,
  Search,
  Wind,
  X,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  PanelRightClose,
  PanelRightOpen,
  BarChart3,
  ListFilter
} from "lucide-react";

// ── Cartography & Exact ai_precip_outlook.py 24-Hr Broadcast Scale ───────────
const OCEAN_BG = "#162533";
const LAND_FILL = "#25342a";
const COAST_STROKE = "#0f172a";
const PROVINCE_BORDER_STROKE = "#475569";

const MIN_ZOOM = 1;
const MAX_ZOOM = 4.5;
const ZOOM_STEP = 1.35;
const DRAG_THRESHOLD_PX = 5;
const TOUCH_DRAG_THRESHOLD_PX = 12;
const ALL_BOUNDS = { minX: -70, maxX: 1070, minY: -75, maxY: 1465 };

const BROADCAST_RAIN_BANDS = [
  { min: 2.5, max: 5, color: "#2a9d8f" },
  { min: 5, max: 15, color: "#52b788" },
  { min: 15, max: 30, color: "#70e000" },
  { min: 30, max: 50, color: "#ffea00" },
  { min: 50, max: 75, color: "#ff9e00" },
  { min: 75, max: 100, color: "#ff5400" },
  { min: 100, max: 150, color: "#d90429" },
  { min: 150, max: 200, color: "#7209b7" },
  { min: 200, max: Infinity, color: "#3a0ca3" }
];

const BROADCAST_RAIN_TICKS = ["2.5", "5", "15", "30", "50", "75", "100", "150", "200+"];

const BROADCAST_TIER_GRID = [
  { label: "LIGHT", short: "LIGHT", color: "#52b788", span: "col-span-2" },
  { label: "MODERATE", short: "MOD.", color: "#9ef01a", span: "col-span-2" },
  { label: "HEAVY", short: "HEAVY", color: "#ff9e00", span: "col-span-2" },
  { label: "INTENSE", short: "INT.", color: "#fb7185", span: "col-span-1" },
  { label: "TORRENTIAL", short: "TORR.", color: "#c084fc", span: "col-span-2" }
];

const WIND_LEGEND_BANDS = [
  { range: "39–61", label: "TD", color: "#38BDF8" },
  { range: "62–88", label: "TS", color: "#EAB308" },
  { range: "89–117", label: "STS", color: "#F97316" },
  { range: "118+", label: "TY", color: "#DC2626" }
];

const REALTIME_LEGEND_BANDS = [
  { range: "2.5–7.5", label: "LIGHT", color: "#38BDF8" },
  { range: "7.5–15", label: "MOD.", color: "#EAB308" },
  { range: "15–30", label: "HEAVY", color: "#F97316" },
  { range: "30+", label: "TORR.", color: "#DC2626" }
];

const RAIN_TIER_DEFS = [
  {
    key: "torrential",
    pill: "Torr",
    label: "Torrential",
    range: "150–200+ mm",
    hex: "#7209b7",
    textHex: "#d8b4fe",
    pillBg: "rgba(114, 9, 183, 0.22)",
    pillBorder: "rgba(192, 132, 252, 0.5)",
    desc: "Extreme widespread flooding & landslides expected."
  },
  {
    key: "intense",
    pill: "Intense",
    label: "Intense",
    range: "100–150 mm",
    hex: "#d90429",
    textHex: "#fda4af",
    pillBg: "rgba(217, 4, 41, 0.22)",
    pillBorder: "rgba(251, 113, 133, 0.5)",
    desc: "Flooding highly likely near rivers and slopes."
  },
  {
    key: "heavy",
    pill: "Heavy",
    label: "Heavy",
    range: "50–100 mm",
    hex: "#ff9e00",
    textHex: "#fdba74",
    pillBg: "rgba(255, 158, 0, 0.18)",
    pillBorder: "rgba(255, 158, 0, 0.45)",
    desc: "Significant rain; localized flooding possible."
  },
  {
    key: "moderate",
    pill: "Mod",
    label: "Moderate",
    range: "15–50 mm",
    hex: "#70e000",
    textHex: "#bef264",
    pillBg: "rgba(112, 224, 0, 0.14)",
    pillBorder: "rgba(112, 224, 0, 0.4)",
    desc: "Steady rain; wet roads and minor ponding."
  },
  {
    key: "light",
    pill: "Light",
    label: "Light",
    range: "2.5–15 mm",
    hex: "#52b788",
    textHex: "#6ee7b7",
    pillBg: "rgba(42, 157, 143, 0.18)",
    pillBorder: "rgba(82, 183, 136, 0.45)",
    desc: "Light scattered showers across the province."
  }
];

const getAlertTierDefs = (activeHazard) => {
  const isWind = activeHazard === "Wind";
  return [
    {
      key: "red",
      pill: "Red",
      label: isWind ? "Typhoon" : "Red Level",
      range: isWind ? "≥118 kph" : ">30 mm/h",
      hex: "#DC2626",
      textHex: "#fca5a5",
      pillBg: "rgba(220, 38, 38, 0.18)",
      pillBorder: "rgba(248, 113, 113, 0.45)",
      desc: isWind ? "Extreme structural damage. Evacuate if advised." : "Torrential downpour; severe flooding expected."
    },
    {
      key: "orange",
      pill: "Orange",
      label: isWind ? "Severe TS" : "Orange Level",
      range: isWind ? "89–117 kph" : "15–30 mm/h",
      hex: "#F97316",
      textHex: "#fdba74",
      pillBg: "rgba(249, 115, 22, 0.18)",
      pillBorder: "rgba(251, 146, 60, 0.45)",
      desc: isWind ? "Significant wind damage possible." : "Heavy rain; localized flooding likely."
    },
    {
      key: "yellow",
      pill: "Yellow",
      label: isWind ? "Trop. Storm" : "Yellow Level",
      range: isWind ? "62–88 kph" : "7.5–15 mm/h",
      hex: "#EAB308",
      textHex: "#fde047",
      pillBg: "rgba(234, 179, 8, 0.16)",
      pillBorder: "rgba(250, 204, 21, 0.45)",
      desc: isWind ? "Moderate wind threat; secure loose items." : "Moderate steady rain; minor ponding possible."
    },
    {
      key: "lightBlue",
      pill: "Lt Blue",
      label: isWind ? "Depression" : "Light Rain",
      range: isWind ? "39–61 kph" : "2.5–7.5 mm/h",
      hex: "#38BDF8",
      textHex: "#7dd3fc",
      pillBg: "rgba(56, 189, 248, 0.16)",
      pillBorder: "rgba(56, 189, 248, 0.45)",
      desc: isWind ? "Breezy conditions; minor impacts." : "Light steady rain on streets."
    }
  ];
};

const normalizeCityKey = (name = "") =>
  name.replace(/[\u2018\u2019]/g, "'").trim().toUpperCase();

// Preferred coastal unit direction [ux, uy] + distance multiplier pushing pills over ocean
const CITY_LABEL_OFFSETS = {
  // Luzon & Batanes/Babuyan
  ITBAYAT: { dir: [-1, 0.14], dist: 1.05 },
  BASCO: { dir: [1, 0.08], dist: 1.05 },
  "BABUYAN IS.": { dir: [1, 0], dist: 1.05 },
  CALAYAN: { dir: [-1, 0.05], dist: 1.05 },
  "CAMIGUIN IS.": { dir: [1, 0.18], dist: 1.08 },
  LAOAG: { dir: [-1, -0.1], dist: 1.05 },
  TUGUEGARAO: { dir: [1, -0.15], dist: 1.35 },
  BAGUIO: { dir: [-1, 0.05], dist: 1.3 },
  DAGUPAN: { dir: [-1, 0.15], dist: 1.1 },
  CABANATUAN: { dir: [1, -0.05], dist: 1.35 },
  CLARK: { dir: [-1, 0.2], dist: 1.3 },
  MANILA: { dir: [-1, 0.15], dist: 1.15 },
  NAGA: { dir: [1, -0.35], dist: 1.2 },
  LEGAZPI: { dir: [1, -0.05], dist: 1.12 },
  CORON: { dir: [-1, 0.08], dist: 1.05 },
  "EL NIDO": { dir: [-1, -0.15], dist: 1.05 },
  "PTO PRINCESA": { dir: [0.9, 0.45], dist: 1.1 },
  "BROOKE'S PT": { dir: [0.95, 0.35], dist: 1.08 },
  // Visayas
  BORACAY: { dir: [-1, -0.22], dist: 1.12 },
  ROXAS: { dir: [0.15, -1], dist: 1.15 },
  ILOILO: { dir: [-1, 0.25], dist: 1.15 },
  BACOLOD: { dir: [0.6, -0.82], dist: 1.2 },
  "CEBU CITY": { dir: [0.9, 0.25], dist: 1.12 },
  TAGBILARAN: { dir: [0.85, 0.48], dist: 1.1 },
  DUMAGUETE: { dir: [-0.95, 0.38], dist: 1.1 },
  CATBALOGAN: { dir: [0.92, -0.68], dist: 1.22 },
  TACLOBAN: { dir: [1, 0.28], dist: 1.2 },
  // Mindanao
  SURIGAO: { dir: [1, -0.28], dist: 1.12 },
  BUTUAN: { dir: [1, 0.08], dist: 1.18 },
  "CAGAYAN DE ORO": { dir: [-0.35, -1], dist: 1.12 },
  DIPOLOG: { dir: [-1, -0.25], dist: 1.08 },
  PAGADIAN: { dir: [-1, 0.28], dist: 1.12 },
  ZAMBOANGA: { dir: [-1, 0.22], dist: 1.1 },
  COTABATO: { dir: [-1, 0.35], dist: 1.15 },
  DAVAO: { dir: [1, 0.02], dist: 1.15 },
  "GEN SANTOS": { dir: [0.88, 0.52], dist: 1.1 }
};

const FALLBACK_LABEL_DIRS = [
  [1, 0], [-1, 0], [0, -1], [0, 1],
  [0.85, -0.65], [-0.85, -0.65], [0.85, 0.65], [-0.85, 0.65]
];

const MODEL_BAR_COLORS = {
  "WeatherNext 3": "#38bdf8",
  WN3: "#38bdf8",
  "WeatherNext 2": "#22d3ee",
  WN2: "#22d3ee",
  AIFS: "#a78bfa",
  AIGFS: "#34d399"
};

const MONTH_ABBR = {
  january: "Jan", february: "Feb", march: "Mar", april: "Apr",
  may: "May", june: "Jun", july: "Jul", august: "Aug",
  september: "Sep", october: "Oct", november: "Nov", december: "Dec"
};

const getBroadcastRainColor = (mm) => {
  const v = Number(mm) || 0;
  if (v < 2.5) return LAND_FILL;
  for (const band of BROADCAST_RAIN_BANDS) {
    if (v >= band.min && v < band.max) return band.color;
  }
  return "#3a0ca3";
};

const getWindColor = (kph) => {
  const rounded = Math.round(Number(kph) || 0);
  if (rounded >= 118) return "#DC2626";
  if (rounded >= 89) return "#F97316";
  if (rounded >= 62) return "#EAB308";
  if (rounded >= 39) return "#38BDF8";
  return "#334155";
};

const getRealtimeRainColor = (mm) => {
  const v = Number(mm) || 0;
  if (v >= 30) return "#DC2626";
  if (v >= 15) return "#F97316";
  if (v >= 7.5) return "#EAB308";
  if (v >= 2.5) return "#38BDF8";
  return "#334155";
};

const getForecastRainCategory = (mm) => {
  const v = Number(mm) || 0;
  if (v >= 150) return "torrential";
  if (v >= 100) return "intense";
  if (v >= 50) return "heavy";
  if (v >= 15) return "moderate";
  if (v >= 2.5) return "light";
  return "normal";
};

const getWindCategory = (kph) => {
  const rounded = Math.round(Number(kph) || 0);
  if (rounded >= 118) return "red";
  if (rounded >= 89) return "orange";
  if (rounded >= 62) return "yellow";
  if (rounded >= 39) return "lightBlue";
  return "normal";
};

const getConfidenceBadgeClass = (confidence) => {
  if (!confidence) return "bg-slate-800/70 text-slate-300 border-slate-700/70";
  if (confidence.includes("High")) return "bg-emerald-500/15 text-emerald-300 border-emerald-500/40";
  if (confidence.includes("Medium")) return "bg-amber-500/15 text-amber-300 border-amber-500/40";
  return "bg-rose-500/15 text-rose-300 border-rose-500/40";
};

const getRegionShortCode = (group, region) => {
  if (region && /NCR|Metro Manila/i.test(region)) return "NCR";
  if (region && /CAR|Cordillera/i.test(region)) return "CAR";
  if (group === "Visayas") return "VIS";
  if (group === "Mindanao") return "MIN";
  return "LUZ";
};

const shortenModelName = (key = "") =>
  key.replace("WeatherNext 3", "WN3").replace("WeatherNext 2", "WN2").replace("GraphCast", "GC");

const parseShortDateFromValidity = (validityStr) => {
  if (!validityStr) return "";
  const startPart = validityStr.split(" to ")[0] || validityStr;
  const monthNamesRegex = "(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)";
  const dm = startPart.match(new RegExp(`\\b(\\d{1,2})\\s+${monthNamesRegex}\\b`, "i"));
  if (dm) {
    const key = dm[2].toLowerCase().slice(0, 3);
    const abbr = MONTH_ABBR[dm[2].toLowerCase()] || key.charAt(0).toUpperCase() + key.slice(1);
    return `${abbr} ${Number(dm[1])}`;
  }
  const md = startPart.match(new RegExp(`\\b${monthNamesRegex}\\s+(\\d{1,2})\\b`, "i"));
  if (md) {
    const key = md[1].toLowerCase().slice(0, 3);
    const abbr = MONTH_ABBR[md[1].toLowerCase()] || key.charAt(0).toUpperCase() + key.slice(1);
    return `${abbr} ${Number(md[2])}`;
  }
  const iso = startPart.match(/\d{4}-(\d{2})-(\d{2})/);
  if (iso) {
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    return `${months[Math.max(0, Number(iso[1]) - 1)]} ${Number(iso[2])}`;
  }
  return "";
};

const formatCompactClock = (str, keepZeroMinutes = false) => {
  if (!str) return "";
  const m = str.match(/(\d{1,2}):(\d{2})\s*(AM|PM)/i);
  if (!m) return "";
  const h = Number(m[1]);
  const min = m[2];
  const ap = m[3].toUpperCase();
  if (!keepZeroMinutes && min === "00") return `${h} ${ap}`;
  return `${h}:${min} ${ap}`;
};

const formatCompactValidity = (validityStr, initTimeStr) => {
  if (!validityStr) return initTimeStr ? `Run ${initTimeStr}` : "Latest Forecast";
  const parts = validityStr.split(" to ");
  const startDate = parseShortDateFromValidity(parts[0]);
  const startTime = formatCompactClock(parts[0], false);
  const startTxt = [startDate, startTime].filter(Boolean).join(", ");

  let windowTxt = startTxt || validityStr;
  if (parts[1]) {
    const endDate = parseShortDateFromValidity(parts[1]);
    const endTime = formatCompactClock(parts[1], false);
    const endTxt = [endDate, endTime].filter(Boolean).join(", ");
    if (startTxt && endTxt) windowTxt = `${startTxt} → ${endTxt}`;
  }

  const runClock = formatCompactClock(initTimeStr, true);
  if (runClock) {
    const tz = /\bPHT\b/i.test(initTimeStr || "") ? "PHT" : "";
    return `${windowTxt} · Run ${runClock}${tz ? ` ${tz}` : ""}`;
  }
  return windowTxt;
};

const computeDaySummaries = (advisoryData, activeHazard) => {
  const isWind = activeHazard === "Wind";
  return [1, 2, 3, 4, 5].map((d) => {
    const dayObj = advisoryData?.days?.[d] || (d === 1 ? advisoryData : null);
    const provs = dayObj?.provinces || {};
    let peakVal = 0;
    let peakProv = "";
    let affected = 0;

    Object.entries(provs).forEach(([name, p]) => {
      const val = isWind
        ? Number(p.wind_kph || 0)
        : Number(p.rainfall !== undefined ? p.rainfall : (p.rainfall_mm || 0));
      if (val >= (isWind ? 39 : 2.5)) affected++;
      if (val > peakVal) {
        peakVal = val;
        peakProv = name;
      }
    });

    const color = isWind
      ? (peakVal >= 39 ? getWindColor(peakVal) : "#334155")
      : (peakVal >= 2.5 ? getBroadcastRainColor(peakVal) : "#334155");

    return {
      day: d,
      shortDate: parseShortDateFromValidity(dayObj?.validity) || `Day ${d}`,
      peakVal,
      peakProv,
      affected,
      peakLabel: isWind ? `${Math.round(peakVal)}kph` : `${Math.round(peakVal)}mm`,
      color
    };
  });
};

const WeatherAdvisory = () => {
  const [geoData, setGeoData] = useState(null);
  const [advisoryData, setAdvisoryData] = useState(null);
  const [selectedDay, setSelectedDay] = useState(1);
  const [selectedMode, setSelectedMode] = useState("forecast"); // 'forecast' | 'realtime'
  const [activeHazard, setActiveHazard] = useState("Rainfall"); // 'Rainfall' | 'Wind'
  const [realtimeData, setRealtimeData] = useState(null);
  const [selectedRealtimeFrameIdx, setSelectedRealtimeFrameIdx] = useState(0);
  const [activeRegion, setActiveRegion] = useState("All");
  const [hoveredProvince, setHoveredProvince] = useState(null);
  const [selectedProvince, setSelectedProvince] = useState(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [activeSearchIdx, setActiveSearchIdx] = useState(-1);
  const [tooltipPos, setTooltipPos] = useState({ x: 0, y: 0 });
  const [isTooltipVisible, setIsTooltipVisible] = useState(false);
  const [showLabels, setShowLabels] = useState(true);
  const [overlayErrorKey, setOverlayErrorKey] = useState(null);
  const [overlayLoadedKey, setOverlayLoadedKey] = useState(null);
  const [activeTab, setActiveTab] = useState("map"); // 'map' | 'bulletin' on mobile
  const [selectedTierFilter, setSelectedTierFilter] = useState(null);
  const [bulletinView, setBulletinView] = useState("tier"); // 'tier' | 'ranked'
  const [showInactiveTiers, setShowInactiveTiers] = useState(false);
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const [mapViewport, setMapViewport] = useState({ zoom: 1, panX: 0, panY: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const [containerSize, setContainerSize] = useState({ width: 960, height: 800 });

  const mapContainerRef = useRef(null);
  const searchInputRef = useRef(null);
  const searchContainerRef = useRef(null);
  const searchListRef = useRef(null);
  const activePointersRef = useRef(new Map());
  const dragStateRef = useRef(null);
  const pinchStateRef = useRef(null);
  const hasDraggedRef = useRef(false);
  const dragResetTimerRef = useRef(null);

  // Initial data fetches
  useEffect(() => {
    fetch("/data/ph_provinces.json")
      .then((res) => {
        if (!res.ok) throw new Error("Network response was not ok");
        return res.json();
      })
      .then((data) => setGeoData(data))
      .catch((err) => console.error("Failed to load provinces map:", err));

    fetch(`/data/advisory_data.json?t=${Date.now()}`)
      .then((res) => {
        if (!res.ok) throw new Error("Network response was not ok");
        return res.json();
      })
      .then((data) => setAdvisoryData(data))
      .catch((err) => console.error("Failed to load advisory data:", err));

    const fetchJaxaData = () => {
      fetch("/api/fetch-gsmap")
        .then((res) => res.json())
        .then((data) => {
          if (data.success) setRealtimeData(data);
        })
        .catch((err) => console.warn("Failed to fetch real-time GSMaP data:", err));
    };

    fetchJaxaData();
    const intervalId = setInterval(fetchJaxaData, 600000);
    return () => clearInterval(intervalId);
  }, []);

  // Reset tier filter when switching mode or hazard
  useEffect(() => {
    setSelectedTierFilter(null);
    setShowInactiveTiers(false);
  }, [selectedMode, activeHazard]);

  // Reset zoom/pan on region preset change
  useEffect(() => {
    setMapViewport({ zoom: 1, panX: 0, panY: 0 });
  }, [activeRegion]);

  // Close search dropdown on outside tap/click
  useEffect(() => {
    const handleOutside = (e) => {
      if (searchContainerRef.current && !searchContainerRef.current.contains(e.target)) {
        setIsSearchOpen(false);
        setActiveSearchIdx(-1);
      }
    };
    document.addEventListener("pointerdown", handleOutside);
    return () => {
      document.removeEventListener("pointerdown", handleOutside);
      if (dragResetTimerRef.current) clearTimeout(dragResetTimerRef.current);
    };
  }, []);

  // Scroll highlighted search result into view
  useEffect(() => {
    if (activeSearchIdx < 0 || !searchListRef.current) return;
    const item = searchListRef.current.querySelector(`[data-search-idx="${activeSearchIdx}"]`);
    item?.scrollIntoView({ block: "nearest" });
  }, [activeSearchIdx]);

  const currentDayData = useMemo(() => {
    if (selectedMode === "realtime") {
      const selectedFrame = realtimeData?.frames?.[selectedRealtimeFrameIdx];
      const gsmapProvinces = selectedFrame?.provinces || realtimeData?.provinces || {};
      const realtimeProvinces = {};

      Object.entries(gsmapProvinces).forEach(([prov, info]) => {
        const rawRain = info.rainfall !== undefined ? info.rainfall : (info.rainfall_mm || 0);
        realtimeProvinces[prov] = { ...info, rainfall: rawRain, rainfall_mm: rawRain };
      });

      return {
        validity: `JAXA GSMaP Observed (${selectedFrame?.formattedTime || "Live Satellite"})`,
        provinces: realtimeProvinces
      };
    }

    if (!advisoryData) return null;
    if (advisoryData.days && advisoryData.days[selectedDay]) {
      return advisoryData.days[selectedDay];
    }
    return {
      validity: advisoryData.validity || "",
      provinces: advisoryData.provinces || {}
    };
  }, [advisoryData, selectedDay, selectedMode, realtimeData, selectedRealtimeFrameIdx]);

  const getIslandGroup = (region) => {
    if (!region) return "Luzon";
    const r = region.toLowerCase();
    if (r.includes("visayas")) return "Visayas";
    if (
      r.includes("zamboanga") ||
      r.includes("mindanao") ||
      r.includes("davao") ||
      r.includes("soccsksargen") ||
      r.includes("caraga") ||
      r.includes("bangsamoro") ||
      r.includes("muslim")
    ) {
      return "Mindanao";
    }
    return "Luzon";
  };

  // ── CORE SVG PROJECTION & PADDED BOUNDS ──
  const mapData = useMemo(() => {
    if (!geoData) return null;

    let minLon = 180;
    let maxLon = -180;
    let minLat = 90;
    let maxLat = -90;

    const findBounds = (c) => {
      if (typeof c[0] === "number") {
        const [lon, lat] = c;
        if (lon < minLon) minLon = lon;
        if (lon > maxLon) maxLon = lon;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
      } else {
        c.forEach(findBounds);
      }
    };

    geoData.features.forEach((f) => findBounds(f.geometry.coordinates));

    const canvasWidth = 1000;
    const canvasHeight = 1400;

    const project = (lon, lat) => [
      ((lon - minLon) / (maxLon - minLon)) * canvasWidth,
      ((maxLat - lat) / (maxLat - minLat)) * canvasHeight
    ];

    const projectRing = (ring) =>
      ring
        .map((coord, index) => {
          const [x, y] = project(coord[0], coord[1]);
          return `${index === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
        })
        .join(" ") + " Z";

    const projectedFeatures = geoData.features.map((f) => {
      const provName = f.properties.PROV_NAME || f.properties.PROVINCE || f.properties.NAME_1 || f.properties.name || "Unknown";
      const region = f.properties.REGION || "";
      const group = getIslandGroup(region);

      let d = "";
      if (f.geometry.type === "Polygon") {
        d = f.geometry.coordinates.map(projectRing).join(" ");
      } else if (f.geometry.type === "MultiPolygon") {
        d = f.geometry.coordinates.map((poly) => poly.map(projectRing).join(" ")).join(" ");
      }

      let sumX = 0;
      let sumY = 0;
      let count = 0;
      let fMinX = canvasWidth;
      let fMaxX = 0;
      let fMinY = canvasHeight;
      let fMaxY = 0;

      const walk = (c) => {
        if (typeof c[0] === "number") {
          const [x, y] = project(c[0], c[1]);
          sumX += x;
          sumY += y;
          count++;
          if (x < fMinX) fMinX = x;
          if (x > fMaxX) fMaxX = x;
          if (y < fMinY) fMinY = y;
          if (y > fMaxY) fMaxY = y;
        } else {
          c.forEach(walk);
        }
      };
      walk(f.geometry.coordinates);

      return {
        id: f.properties.ID_1 || provName,
        name: provName,
        region,
        group,
        d,
        featureBounds: { minX: fMinX, maxX: fMaxX, minY: fMinY, maxY: fMaxY },
        centroid: count > 0 ? [sumX / count, sumY / count] : [canvasWidth / 2, canvasHeight / 2]
      };
    });

    // Generous padded bounds so Batanes / Basco & Tawi-Tawi pills never clip
    const bounds = {
      All: { ...ALL_BOUNDS },
      Luzon: { minX: canvasWidth, maxX: 0, minY: canvasHeight, maxY: 0 },
      Visayas: { minX: canvasWidth, maxX: 0, minY: canvasHeight, maxY: 0 },
      Mindanao: { minX: canvasWidth, maxX: 0, minY: canvasHeight, maxY: 0 }
    };

    projectedFeatures.forEach((f) => {
      const b = bounds[f.group];
      if (!b || !f.featureBounds) return;
      if (f.featureBounds.minX < b.minX) b.minX = f.featureBounds.minX;
      if (f.featureBounds.maxX > b.maxX) b.maxX = f.featureBounds.maxX;
      if (f.featureBounds.minY < b.minY) b.minY = f.featureBounds.minY;
      if (f.featureBounds.maxY > b.maxY) b.maxY = f.featureBounds.maxY;
    });

    ["Luzon", "Visayas", "Mindanao"].forEach((key) => {
      const b = bounds[key];
      const w = b.maxX - b.minX;
      const h = b.maxY - b.minY;
      const padX = Math.max(w * 0.12, 54);
      const padY = Math.max(h * 0.11, 56);
      bounds[key] = {
        minX: Math.max(ALL_BOUNDS.minX, b.minX - padX),
        maxX: Math.min(ALL_BOUNDS.maxX, b.maxX + padX),
        minY: Math.max(ALL_BOUNDS.minY, b.minY - padY),
        maxY: Math.min(ALL_BOUNDS.maxY, b.maxY + padY)
      };
    });

    const batangasFeature = geoData.features.find((f) => {
      const name = f.properties.PROV_NAME || f.properties.PROVINCE || f.properties.NAME_1 || f.properties.name || "";
      return name === "Batangas";
    });
    const lagunaFeature = geoData.features.find((f) => {
      const name = f.properties.PROV_NAME || f.properties.PROVINCE || f.properties.NAME_1 || f.properties.name || "";
      return name === "Laguna";
    });

    let taalLakePath = "";
    let taalVolcanoPath = "";
    if (batangasFeature?.geometry?.type === "MultiPolygon") {
      const coords = batangasFeature.geometry.coordinates;
      if (coords[2]?.[1]) taalLakePath = projectRing(coords[2][1]);
      if (coords[3]?.[0]) taalVolcanoPath = projectRing(coords[3][0]);
    }

    let lagunaDeBayPath = "";
    if (lagunaFeature?.geometry?.type === "Polygon") {
      const coords = lagunaFeature.geometry.coordinates;
      if (coords[2]) lagunaDeBayPath = projectRing(coords[2]);
    }

    return {
      features: projectedFeatures,
      bounds,
      canvasWidth,
      canvasHeight,
      minLon,
      maxLon,
      minLat,
      maxLat,
      lagunaDeBayPath,
      taalLakePath,
      taalVolcanoPath
    };
  }, [geoData]);

  const isMapReady = Boolean(geoData && advisoryData);

  // Track stage container size for crisp screen-scaled callout pills
  useEffect(() => {
    const el = mapContainerRef.current;
    if (!el || !isMapReady) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setContainerSize({ width: rect.width, height: rect.height });
      }
    };
    update();
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(update);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [isMapReady, isSidebarOpen, activeTab]);

  const isForecastRainMode = selectedMode === "forecast" && activeHazard === "Rainfall";
  const valueUnit = activeHazard === "Wind" ? "kph" : (selectedMode === "realtime" ? "mm/h" : "mm");

  const overlayCacheKey = useMemo(() => {
    const raw = advisoryData?.generated_at || advisoryData?.init_time || "latest";
    return encodeURIComponent(raw);
  }, [advisoryData]);

  const overlayBaseUrl = useMemo(() => {
    if (!isForecastRainMode || !currentDayData) return "";
    return currentDayData.overlay_image || `/images/advisory/rain_day_${selectedDay}.png`;
  }, [isForecastRainMode, currentDayData, selectedDay]);

  const overlayRenderKey = overlayBaseUrl ? `${overlayBaseUrl}?v=${overlayCacheKey}` : "";
  const isOverlayActive = Boolean(
    isForecastRainMode &&
    overlayRenderKey &&
    overlayErrorKey !== overlayRenderKey &&
    overlayLoadedKey === overlayRenderKey
  );

  // ── PAN / ZOOM VIEWBOX ──
  const activeBaseBounds = useMemo(() => {
    if (!mapData) return ALL_BOUNDS;
    return mapData.bounds[activeRegion] || mapData.bounds.All || ALL_BOUNDS;
  }, [mapData, activeRegion]);

  const clampViewport = (nextZoom, nextPanX, nextPanY, base = activeBaseBounds) => {
    const z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, nextZoom));
    if (z <= 1.001) return { zoom: 1, panX: 0, panY: 0 };
    const baseW = base.maxX - base.minX;
    const baseH = base.maxY - base.minY;
    const maxPanX = (baseW - baseW / z) * 0.5 + baseW * 0.18;
    const maxPanY = (baseH - baseH / z) * 0.5 + baseH * 0.18;
    return {
      zoom: z,
      panX: Math.min(maxPanX, Math.max(-maxPanX, nextPanX)),
      panY: Math.min(maxPanY, Math.max(-maxPanY, nextPanY))
    };
  };

  const activeViewBoxObj = useMemo(() => {
    const baseW = activeBaseBounds.maxX - activeBaseBounds.minX;
    const baseH = activeBaseBounds.maxY - activeBaseBounds.minY;
    const centerX = activeBaseBounds.minX + baseW / 2;
    const centerY = activeBaseBounds.minY + baseH / 2;
    const w = baseW / mapViewport.zoom;
    const h = baseH / mapViewport.zoom;
    return {
      x: centerX - w / 2 + mapViewport.panX,
      y: centerY - h / 2 + mapViewport.panY,
      w,
      h
    };
  }, [activeBaseBounds, mapViewport]);

  const activeViewBox = `${activeViewBoxObj.x.toFixed(1)} ${activeViewBoxObj.y.toFixed(1)} ${activeViewBoxObj.w.toFixed(1)} ${activeViewBoxObj.h.toFixed(1)}`;

  // SVG units per screen pixel (keeps callout pills consistently crisp across zooms & viewports)
  const uiScale = useMemo(() => {
    const scaleX = containerSize.width / activeViewBoxObj.w;
    const scaleY = containerSize.height / activeViewBoxObj.h;
    const pxPerUnit = Math.min(scaleX, scaleY) || 1;
    return Math.min(Math.max(1 / pxPerUnit, 0.36), 2.3);
  }, [containerSize, activeViewBoxObj.w, activeViewBoxObj.h]);

  const getStageMetrics = () => {
    const el = mapContainerRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const baseW = activeBaseBounds.maxX - activeBaseBounds.minX;
    const baseH = activeBaseBounds.maxY - activeBaseBounds.minY;
    const baseScale = Math.min(rect.width / baseW, rect.height / baseH);
    const renderedW = baseW * baseScale;
    const renderedH = baseH * baseScale;
    return {
      rect,
      baseW,
      baseH,
      centerX: activeBaseBounds.minX + baseW / 2,
      centerY: activeBaseBounds.minY + baseH / 2,
      renderedW,
      renderedH,
      offsetX: (rect.width - renderedW) / 2,
      offsetY: (rect.height - renderedH) / 2
    };
  };

  // Non-passive wheel zoom centered on cursor
  useEffect(() => {
    const el = mapContainerRef.current;
    if (!el || !isMapReady) return;
    const onWheel = (e) => {
      if (e.target.closest?.("[data-map-ui='true']")) return;
      e.preventDefault();
      const m = getStageMetrics();
      if (!m) return;
      const u = (e.clientX - m.rect.left - m.offsetX) / m.renderedW;
      const v = (e.clientY - m.rect.top - m.offsetY) / m.renderedH;
      const zoomFactor = e.deltaY < 0 ? 1.18 : 1 / 1.18;

      setMapViewport((prev) => {
        const nextZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, prev.zoom * zoomFactor));
        if (Math.abs(nextZoom - prev.zoom) < 0.001) return prev;
        const oldVbW = m.baseW / prev.zoom;
        const oldVbH = m.baseH / prev.zoom;
        const anchorX = m.centerX - oldVbW / 2 + prev.panX + u * oldVbW;
        const anchorY = m.centerY - oldVbH / 2 + prev.panY + v * oldVbH;
        const newVbW = m.baseW / nextZoom;
        const newVbH = m.baseH / nextZoom;
        const newPanX = anchorX - m.centerX + (0.5 - u) * newVbW;
        const newPanY = anchorY - m.centerY + (0.5 - v) * newVbH;
        return clampViewport(nextZoom, newPanX, newPanY, activeBaseBounds);
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [isMapReady, activeBaseBounds]);

  const handleZoomBy = (factor) => {
    setMapViewport((prev) => clampViewport(prev.zoom * factor, prev.panX, prev.panY, activeBaseBounds));
  };

  const handleResetZoom = () => {
    setMapViewport({ zoom: 1, panX: 0, panY: 0 });
  };

  const handleStagePointerDown = (e) => {
    if (e.target.closest?.("[data-map-ui='true']")) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;

    if (dragResetTimerRef.current) {
      clearTimeout(dragResetTimerRef.current);
      dragResetTimerRef.current = null;
    }

    activePointersRef.current.set(e.pointerId, { clientX: e.clientX, clientY: e.clientY });

    if (activePointersRef.current.size === 1) {
      hasDraggedRef.current = false;
      pinchStateRef.current = null;
      dragStateRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        startPanX: mapViewport.panX,
        startPanY: mapViewport.panY,
        startZoom: mapViewport.zoom,
        moved: false
      };
    } else if (activePointersRef.current.size === 2) {
      const m = getStageMetrics();
      if (!m) return;
      const [p1, p2] = Array.from(activePointersRef.current.values());
      const dist = Math.hypot(p2.clientX - p1.clientX, p2.clientY - p1.clientY) || 1;
      const midX = (p1.clientX + p2.clientX) / 2;
      const midY = (p1.clientY + p2.clientY) / 2;
      const u = (midX - m.rect.left - m.offsetX) / m.renderedW;
      const v = (midY - m.rect.top - m.offsetY) / m.renderedH;
      const oldVbW = m.baseW / mapViewport.zoom;
      const oldVbH = m.baseH / mapViewport.zoom;
      pinchStateRef.current = {
        startDist: dist,
        startZoom: mapViewport.zoom,
        anchorX: m.centerX - oldVbW / 2 + mapViewport.panX + u * oldVbW,
        anchorY: m.centerY - oldVbH / 2 + mapViewport.panY + v * oldVbH
      };
      dragStateRef.current = null;
      hasDraggedRef.current = true;
      setIsPanning(true);
      setIsTooltipVisible(false);
    }
  };

  const handleStagePointerMove = (e) => {
    if (e.pointerType === "mouse" && !isPanning && mapContainerRef.current) {
      handleMouseMove(e);
    }
    if (!activePointersRef.current.has(e.pointerId)) return;
    activePointersRef.current.set(e.pointerId, { clientX: e.clientX, clientY: e.clientY });

    if (activePointersRef.current.size === 2 && pinchStateRef.current) {
      const m = getStageMetrics();
      if (!m) return;
      const [p1, p2] = Array.from(activePointersRef.current.values());
      const dist = Math.hypot(p2.clientX - p1.clientX, p2.clientY - p1.clientY) || 1;
      const midX = (p1.clientX + p2.clientX) / 2;
      const midY = (p1.clientY + p2.clientY) / 2;
      const u = (midX - m.rect.left - m.offsetX) / m.renderedW;
      const v = (midY - m.rect.top - m.offsetY) / m.renderedH;
      const ps = pinchStateRef.current;
      const nextZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, ps.startZoom * (dist / ps.startDist)));
      const newVbW = m.baseW / nextZoom;
      const newVbH = m.baseH / nextZoom;
      const newPanX = ps.anchorX - m.centerX + (0.5 - u) * newVbW;
      const newPanY = ps.anchorY - m.centerY + (0.5 - v) * newVbH;
      setMapViewport(clampViewport(nextZoom, newPanX, newPanY, activeBaseBounds));
      return;
    }

    const ds = dragStateRef.current;
    if (ds && ds.pointerId === e.pointerId) {
      const dx = e.clientX - ds.startX;
      const dy = e.clientY - ds.startY;
      if (!ds.moved) {
        const threshold = e.pointerType === "touch" ? TOUCH_DRAG_THRESHOLD_PX : DRAG_THRESHOLD_PX;
        if (Math.hypot(dx, dy) <= threshold) return;
        ds.moved = true;
        hasDraggedRef.current = true;
        setIsPanning(true);
        setIsTooltipVisible(false);
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // ignore if capture unavailable
        }
      }
      const m = getStageMetrics();
      if (!m) return;
      const unitsPerPxX = (m.baseW / ds.startZoom) / m.renderedW;
      const unitsPerPxY = (m.baseH / ds.startZoom) / m.renderedH;
      setMapViewport(
        clampViewport(
          ds.startZoom,
          ds.startPanX - dx * unitsPerPxX,
          ds.startPanY - dy * unitsPerPxY,
          activeBaseBounds
        )
      );
    }
  };

  const handleStagePointerUp = (e) => {
    try {
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore if capture already released
    }
    activePointersRef.current.delete(e.pointerId);
    if (activePointersRef.current.size < 2) pinchStateRef.current = null;
    if (activePointersRef.current.size === 0) {
      dragStateRef.current = null;
      setIsPanning(false);
      if (dragResetTimerRef.current) clearTimeout(dragResetTimerRef.current);
      dragResetTimerRef.current = setTimeout(() => {
        hasDraggedRef.current = false;
        dragResetTimerRef.current = null;
      }, 80);
    }
  };

  const handleMapClickCapture = (e) => {
    if (hasDraggedRef.current) {
      e.stopPropagation();
      e.preventDefault();
      hasDraggedRef.current = false;
    }
  };

  // ── CLASSIFICATION & COLORS ──
  const getCategory = (mm) => {
    if (selectedMode === "realtime") {
      if (mm >= 30) return "red";
      if (mm >= 15) return "orange";
      if (mm >= 7.5) return "yellow";
      if (mm >= 2.5) return "lightBlue";
      return "normal";
    }
    return getForecastRainCategory(mm);
  };

  const getHazardColor = (val) => {
    if (isForecastRainMode) return getBroadcastRainColor(val);
    const cat = activeHazard === "Wind" ? getWindCategory(val) : getCategory(val);
    if (cat === "red") return "#DC2626";
    if (cat === "orange") return "#F97316";
    if (cat === "yellow") return "#EAB308";
    if (cat === "lightBlue") return "#38BDF8";
    return LAND_FILL;
  };

  const getAlertLevel = (val) => {
    if (activeHazard === "Wind") {
      const cat = getWindCategory(val);
      if (cat === "red") return { title: "Typhoon Alert", style: "bg-red-500/12 text-red-300 border-red-500/35", text: "Extreme structural damage expected. Evacuate if advised." };
      if (cat === "orange") return { title: "Severe TS Alert", style: "bg-orange-500/12 text-orange-300 border-orange-500/35", text: "Significant wind damage possible. Secure loose objects." };
      if (cat === "yellow") return { title: "Tropical Storm", style: "bg-yellow-500/12 text-yellow-300 border-yellow-500/35", text: "Moderate wind threat. Monitor updates closely." };
      if (cat === "lightBlue") return { title: "Depression Alert", style: "bg-sky-500/12 text-sky-300 border-sky-500/35", text: "Breezy conditions; minor wind impacts possible." };
      return { title: "Calm / Normal", style: "bg-slate-900/60 text-slate-400 border-slate-800/70", text: "Standard background wind conditions." };
    }

    if (selectedMode === "realtime") {
      const cat = getCategory(val);
      if (cat === "red") return { title: "Torrential Rain", style: "bg-red-500/12 text-red-300 border-red-500/35", text: "Severe torrential rainfall observed (>30 mm/hr)." };
      if (cat === "orange") return { title: "Heavy Rain", style: "bg-orange-500/12 text-orange-300 border-orange-500/35", text: "Heavy rainfall observed (15–30 mm/hr)." };
      if (cat === "yellow") return { title: "Moderate Rain", style: "bg-yellow-500/12 text-yellow-300 border-yellow-500/35", text: "Moderate rainfall observed (7.5–15 mm/hr)." };
      if (cat === "lightBlue") return { title: "Light Rain", style: "bg-sky-500/12 text-sky-300 border-sky-500/35", text: "Light rainfall observed (2.5–7.5 mm/hr)." };
      return { title: "Clear / Trace", style: "bg-slate-900/60 text-slate-400 border-slate-800/70", text: "No significant rainfall currently observed." };
    }

    const cat = getForecastRainCategory(val);
    if (cat === "torrential") return { title: "Torrential (150–200+ mm)", style: "bg-[#7209b7]/18 text-[#e9d5ff] border-[#7209b7]/50", text: "Extreme widespread flooding and landslides expected." };
    if (cat === "intense") return { title: "Intense (100–150 mm)", style: "bg-[#d90429]/18 text-[#fecdd3] border-[#d90429]/50", text: "Flooding highly likely near rivers and slopes." };
    if (cat === "heavy") return { title: "Heavy (50–100 mm)", style: "bg-[#ff9e00]/16 text-[#fed7aa] border-[#ff5400]/45", text: "Significant rainfall; localized flooding possible." };
    if (cat === "moderate") return { title: "Moderate (15–50 mm)", style: "bg-[#70e000]/12 text-[#d9f99d] border-[#70e000]/40", text: "Steady moderate rain with minor ponding possible." };
    if (cat === "light") return { title: "Light (2.5–15 mm)", style: "bg-[#2a9d8f]/16 text-[#a7f3d0] border-[#52b788]/45", text: "Light scattered showers across the province." };
    return { title: "Dry / Trace (< 2.5 mm)", style: "bg-slate-900/60 text-slate-400 border-slate-800/70", text: "Generally fair weather or trace rainfall expected." };
  };

  // ── DERIVED METRICS, DAY SUMMARIES & ENRICHED ACTIVE-FIRST FEED ──
  const provinceMetaMap = useMemo(() => {
    const m = {};
    mapData?.features?.forEach((f) => {
      m[f.name] = { group: f.group, region: f.region };
    });
    return m;
  }, [mapData]);

  const activeTierDefs = useMemo(
    () => (isForecastRainMode ? RAIN_TIER_DEFS : getAlertTierDefs(activeHazard)),
    [isForecastRainMode, activeHazard]
  );

  const daySummaries = useMemo(
    () => computeDaySummaries(advisoryData, activeHazard),
    [advisoryData, activeHazard]
  );

  const compactValidityText = useMemo(
    () =>
      selectedMode === "realtime"
        ? `${realtimeData?.frames?.[selectedRealtimeFrameIdx]?.formattedTime || "Live Satellite"} · ${
            realtimeData?.provider?.replace(" (hokusai.eorc.jaxa.jp)", "") || "JAXA GSMaP"
          }`
        : formatCompactValidity(currentDayData?.validity, advisoryData?.init_time),
    [selectedMode, realtimeData, selectedRealtimeFrameIdx, currentDayData, advisoryData]
  );

  const warningSummaryAll = useMemo(() => {
    const counts = {};
    const lists = {};
    activeTierDefs.forEach((t) => {
      counts[t.key] = 0;
      lists[t.key] = [];
    });
    if (currentDayData?.provinces) {
      Object.entries(currentDayData.provinces).forEach(([name, p]) => {
        const rain = p.rainfall !== undefined ? Number(p.rainfall) : Number(p.rainfall_mm || 0);
        const val = activeHazard === "Wind" ? Number(p.wind_kph || 0) : rain;
        const cat = isForecastRainMode
          ? getForecastRainCategory(val)
          : (activeHazard === "Wind" ? getWindCategory(val) : getCategory(val));
        if (cat !== "normal" && lists[cat]) {
          counts[cat]++;
          lists[cat].push(name);
        }
      });
      Object.values(lists).forEach((arr) => arr.sort());
    }
    return { counts, lists };
  }, [currentDayData, activeHazard, selectedMode, isForecastRainMode, activeTierDefs]);

  const enrichedTierData = useMemo(() => {
    const byTier = {};
    const allAffected = [];
    activeTierDefs.forEach((t) => {
      byTier[t.key] = [];
    });

    if (currentDayData?.provinces) {
      Object.entries(currentDayData.provinces).forEach(([name, p]) => {
        const meta = provinceMetaMap[name] || { group: "Luzon", region: "" };
        if (activeRegion !== "All" && meta.group !== activeRegion) return;

        const rain = p.rainfall !== undefined ? Number(p.rainfall) : Number(p.rainfall_mm || 0);
        const val = activeHazard === "Wind" ? Number(p.wind_kph || 0) : rain;
        const cat = isForecastRainMode
          ? getForecastRainCategory(val)
          : (activeHazard === "Wind" ? getWindCategory(val) : getCategory(val));
        if (cat === "normal" || !byTier[cat]) return;

        const entry = {
          name,
          val,
          rain,
          wind: Number(p.wind_kph || 0),
          cat,
          group: meta.group,
          region: meta.region,
          regionCode: getRegionShortCode(meta.group, meta.region),
          color: isForecastRainMode
            ? getBroadcastRainColor(val)
            : (activeHazard === "Wind" ? getWindColor(val) : getRealtimeRainColor(val))
        };
        byTier[cat].push(entry);
        allAffected.push(entry);
      });
    }

    Object.values(byTier).forEach((arr) => arr.sort((a, b) => b.val - a.val || a.name.localeCompare(b.name)));
    allAffected.sort((a, b) => b.val - a.val || a.name.localeCompare(b.name));

    const counts = {};
    activeTierDefs.forEach((t) => {
      counts[t.key] = byTier[t.key].length;
    });

    return {
      byTier,
      allAffected,
      counts,
      totalAffected: allAffected.length,
      maxAffectedVal: allAffected.length > 0 ? allAffected[0].val : 1
    };
  }, [currentDayData, provinceMetaMap, activeRegion, activeHazard, selectedMode, isForecastRainMode, activeTierDefs]);

  const activeTiersList = useMemo(
    () => activeTierDefs.filter((t) => (enrichedTierData.counts[t.key] || 0) > 0),
    [activeTierDefs, enrichedTierData.counts]
  );

  const inactiveTiersList = useMemo(
    () => activeTierDefs.filter((t) => (enrichedTierData.counts[t.key] || 0) === 0),
    [activeTierDefs, enrichedTierData.counts]
  );

  const highestActiveColor = activeTiersList[0]?.hex || "#38bdf8";

  const filteredProvincesList = useMemo(() => {
    if (!mapData || !searchQuery.trim()) return [];
    const q = searchQuery.toLowerCase().trim();
    return mapData.features.filter((f) => f.name.toLowerCase().includes(q)).slice(0, 8);
  }, [mapData, searchQuery]);

  const selectProvinceByName = (provName) => {
    if (!mapData) return;
    const feature = mapData.features.find((f) => f.name.toLowerCase() === provName.toLowerCase());
    if (!feature) return;

    const provData = currentDayData?.provinces?.[feature.name] || {};
    const rainfall = provData.rainfall !== undefined ? Number(provData.rainfall) : Number(provData.rainfall_mm || 0);
    const val = activeHazard === "Wind" ? Number(provData.wind_kph || 0) : rainfall;

    setSelectedProvince({
      ...feature,
      ...provData,
      rainfall,
      wind_kph: Number(provData.wind_kph || 0),
      alert: getAlertLevel(val)
    });

    if (activeRegion !== "All" && feature.group && feature.group !== activeRegion) {
      setActiveRegion(feature.group);
    }

    setSearchQuery("");
    setIsSearchOpen(false);
    setActiveSearchIdx(-1);
  };

  const handleSearchKeyDown = (e) => {
    if (e.key === "Escape") {
      setIsSearchOpen(false);
      setActiveSearchIdx(-1);
      searchInputRef.current?.blur();
      return;
    }
    if (!filteredProvincesList.length) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setIsSearchOpen(true);
      setActiveSearchIdx((prev) => (prev + 1) % filteredProvincesList.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setIsSearchOpen(true);
      setActiveSearchIdx((prev) => (prev <= 0 ? filteredProvincesList.length - 1 : prev - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const target = filteredProvincesList[activeSearchIdx >= 0 ? activeSearchIdx : 0];
      if (target) selectProvinceByName(target.name);
    }
  };

  const resolvedSelectedProvince = useMemo(() => {
    if (!selectedProvince) return null;
    const provData = currentDayData?.provinces?.[selectedProvince.name] || {};
    const rainfall = provData.rainfall !== undefined ? Number(provData.rainfall) : Number(provData.rainfall_mm || 0);
    const windKph = Number(provData.wind_kph || 0);
    const hazardVal = activeHazard === "Wind" ? windKph : rainfall;
    return {
      ...selectedProvince,
      ...provData,
      rainfall,
      wind_kph: windKph,
      alert: getAlertLevel(hazardVal)
    };
  }, [selectedProvince, currentDayData, activeHazard, selectedMode]);

  const getProvinceTrajectory = (provName) => {
    if (!provName || selectedMode !== "forecast") return [];
    const isWind = activeHazard === "Wind";
    return [1, 2, 3, 4, 5].map((d) => {
      const dayObj = advisoryData?.days?.[d] || (d === 1 ? advisoryData : null);
      const p = dayObj?.provinces?.[provName] || {};
      const val = isWind
        ? Number(p.wind_kph || 0)
        : Number(p.rainfall !== undefined ? p.rainfall : (p.rainfall_mm || 0));
      const color = isWind
        ? (val >= 39 ? getWindColor(val) : "#334155")
        : (val >= 2.5 ? getBroadcastRainColor(val) : "#334155");
      return {
        day: d,
        shortDate: parseShortDateFromValidity(dayObj?.validity) || `D${d}`,
        val,
        color
      };
    });
  };

  // ── COLLISION-AVOIDED BROADCAST CITY CALLOUTS ──
  const visibleCityCallouts = useMemo(() => {
    if (!mapData || !showLabels || !isForecastRainMode || !Array.isArray(currentDayData?.cities)) {
      return { items: [], uiScale, mmFontSize: 10.6 * uiScale, cityFontSize: 7.6 * uiScale };
    }

    const candidates = currentDayData.cities
      .filter((city) => {
        if ((city.rainfall_mm || 0) < 2.5) return false;
        if (activeRegion !== "All" && city.region !== activeRegion) return false;
        return true;
      })
      .sort((a, b) => (b.rainfall_mm || 0) - (a.rainfall_mm || 0));

    const placedBoxes = [];
    const items = [];
    const gap = 4 * uiScale;
    const edgePad = 6 * uiScale;
    const pillH = 26 * uiScale;
    const mmFontSize = 10.6 * uiScale;
    const cityFontSize = 7.6 * uiScale;

    const overlapsAny = (box) =>
      placedBoxes.some(
        (b) => !(box.right + gap < b.left || box.left - gap > b.right || box.bottom + gap < b.top || box.top - gap > b.bottom)
      );

    for (const city of candidates) {
      const cx = ((city.lon - mapData.minLon) / (mapData.maxLon - mapData.minLon)) * mapData.canvasWidth;
      const cy = ((mapData.maxLat - city.lat) / (mapData.maxLat - mapData.minLat)) * mapData.canvasHeight;
      const mmVal = Math.round(city.rainfall_mm || 0);
      const mmText = `${mmVal} mm`;
      const cityText = normalizeCityKey(city.name);

      const estTextW = Math.max(mmText.length * 6.0, cityText.length * 4.85) * uiScale;
      const pillW = Math.max(50 * uiScale, estTextW + 17 * uiScale);

      const pref = CITY_LABEL_OFFSETS[cityText] || { dir: [1, -0.25], dist: 1.0 };
      const dirsToTry = [pref.dir, ...FALLBACK_LABEL_DIRS];
      const baseDist = 20 * (pref.dist || 1) * uiScale;

      let chosen = null;
      for (let i = 0; i < dirsToTry.length; i++) {
        const [rawDx, rawDy] = dirsToTry[i];
        const mag = Math.hypot(rawDx, rawDy) || 1;
        const ux = rawDx / mag;
        const uy = rawDy / mag;

        const centerX = cx + ux * (baseDist + pillW * 0.42);
        const centerY = cy + uy * (baseDist + pillH * 0.46);
        const box = {
          left: centerX - pillW / 2,
          right: centerX + pillW / 2,
          top: centerY - pillH / 2,
          bottom: centerY + pillH / 2
        };

        if (
          box.left < ALL_BOUNDS.minX + edgePad ||
          box.right > ALL_BOUNDS.maxX - edgePad ||
          box.top < ALL_BOUNDS.minY + edgePad ||
          box.bottom > ALL_BOUNDS.maxY - edgePad
        ) {
          continue;
        }

        if (!overlapsAny(box)) {
          const lineEndX = Math.max(box.left, Math.min(box.right, cx)) - cx;
          const lineEndY = Math.max(box.top, Math.min(box.bottom, cy)) - cy;
          chosen = {
            name: cityText,
            cx,
            cy,
            mmText,
            color: getBroadcastRainColor(city.rainfall_mm || 0),
            pillX: box.left - cx,
            pillY: box.top - cy,
            pillW,
            pillH,
            lineEndX,
            lineEndY,
            box
          };
          break;
        }
      }

      if (chosen) {
        placedBoxes.push(chosen.box);
        items.push(chosen);
      }
    }

    return { items, uiScale, mmFontSize, cityFontSize };
  }, [mapData, showLabels, isForecastRainMode, currentDayData, activeRegion, uiScale]);

  const visibleProvinceLabels = useMemo(() => {
    if (!mapData || !showLabels || isForecastRainMode) return { items: [], uiScale };
    const threshold = activeHazard === "Wind" ? 39 : 7.5;
    const isWind = activeHazard === "Wind";
    const gap = 4 * uiScale;
    const pillH = 24 * uiScale;

    const candidates = mapData.features
      .map((feature) => {
        const provData = currentDayData?.provinces?.[feature.name] || {};
        const val = isWind ? (provData.wind_kph || 0) : (provData.rainfall !== undefined ? provData.rainfall : (provData.rainfall_mm || 0));
        const isActive = hoveredProvince?.id === feature.id || selectedProvince?.id === feature.id;
        return { feature, val, isActive };
      })
      .filter(({ feature, val, isActive }) => feature.centroid && (isActive || (val >= threshold && (activeRegion === "All" || feature.group === activeRegion))))
      .sort((a, b) => (b.isActive ? 1 : 0) - (a.isActive ? 1 : 0) || b.val - a.val);

    const placed = [];
    const items = [];
    for (const { feature, val, isActive } of candidates) {
      const [cx, cy] = feature.centroid;
      const valText = `${Math.round(val)} ${isWind ? "kph" : "mm/h"}`;
      const nameText = feature.name.toUpperCase();
      const pillW = Math.max(54 * uiScale, Math.max(valText.length * 5.8, nameText.length * 4.5) * uiScale + 16 * uiScale);
      const box = {
        left: cx - pillW / 2,
        right: cx + pillW / 2,
        top: cy - pillH / 2,
        bottom: cy + pillH / 2
      };
      if (!isActive && placed.some((b) => !(box.right + gap < b.left || box.left - gap > b.right || box.bottom + gap < b.top || box.top - gap > b.bottom))) {
        continue;
      }
      placed.push(box);
      items.push({ id: feature.id, cx, cy, valText, nameText, pillW, pillH, isActive, color: getHazardColor(val) });
    }
    return { items, uiScale };
  }, [mapData, showLabels, isForecastRainMode, currentDayData, activeHazard, activeRegion, hoveredProvince, selectedProvince, uiScale]);

  // ── VIEWPORT-CLAMPED DESKTOP HOVER TOOLTIP ──
  const handleMouseMove = (e) => {
    if (isPanning || !mapContainerRef.current) return;
    const rect = mapContainerRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const tooltipWidth = 280;
    const tooltipHeight = 225;
    const pad = 12;

    let finalX = x + 16;
    let finalY = y + 16;
    if (finalX + tooltipWidth > rect.width - pad) finalX = x - tooltipWidth - 16;
    if (finalY + tooltipHeight > rect.height - pad) finalY = y - tooltipHeight - 16;
    finalX = Math.max(pad, Math.min(rect.width - tooltipWidth - pad, finalX));
    finalY = Math.max(58, Math.min(rect.height - tooltipHeight - pad, finalY));

    setTooltipPos({ x: finalX, y: finalY });
  };

  // ── ASYNC PNG EXPORT (SEAMLESS #162533 OCEAN + EMBEDDED CONTOUR OVERLAY) ──
  const exportMapAsPNG = async () => {
    const svgElement = mapContainerRef.current?.querySelector("svg");
    if (!svgElement) return;

    try {
      const renderProvinceList = (provinces = [], xPos, startY, color) => {
        if (!provinces.length) {
          return `<text x="${xPos}" y="${startY}" fill="#475569" font-size="9.5" text-anchor="middle" font-style="italic">None</text>`;
        }
        const maxLines = 10;
        let markup = "";
        for (let i = 0; i < provinces.length; i++) {
          if (i >= maxLines) {
            markup += `<text x="${xPos}" y="${startY + i * 11.5}" fill="${color}" font-size="8.5" font-weight="bold" text-anchor="middle">+ ${provinces.length - maxLines} more</text>`;
            break;
          }
          markup += `<text x="${xPos}" y="${startY + i * 11.5}" fill="#e2e8f0" font-size="9" text-anchor="middle">${provinces[i]}</text>`;
        }
        return markup;
      };

      const clonedSvg = svgElement.cloneNode(true);
      clonedSvg.setAttribute("viewBox", "-70 -75 1520 1540");
      clonedSvg.setAttribute("width", "1520");
      clonedSvg.setAttribute("height", "1540");
      clonedSvg.setAttribute("preserveAspectRatio", "xMidYMid meet");
      clonedSvg.removeAttribute("style");
      clonedSvg.removeAttribute("class");

      if (isForecastRainMode && overlayRenderKey && overlayErrorKey !== overlayRenderKey) {
        try {
          const resp = await fetch(overlayRenderKey);
          if (resp.ok) {
            const blob = await resp.blob();
            const dataUrl = await new Promise((resolve, reject) => {
              const reader = new FileReader();
              reader.onloadend = () => resolve(reader.result);
              reader.onerror = reject;
              reader.readAsDataURL(blob);
            });
            const imgNode = clonedSvg.querySelector("image");
            if (imgNode && dataUrl) {
              imgNode.setAttribute("href", dataUrl);
              imgNode.setAttributeNS("http://www.w3.org/1999/xlink", "xlink:href", dataUrl);
            }
          }
        } catch (err) {
          console.warn("Could not embed overlay PNG in export:", err);
        }
      }

      const svgNS = "http://www.w3.org/2000/svg";
      const isWind = activeHazard === "Wind";
      const headerTitle =
        selectedMode === "realtime"
          ? "REALTIME SATELLITE RAIN"
          : isWind
            ? `24-HR MAX WIND GUSTS (DAY ${selectedDay})`
            : `24-HR RAINFALL (DAY ${selectedDay})`;

      const titleGroup = document.createElementNS(svgNS, "g");
      titleGroup.setAttribute("transform", "translate(1062, 20)");
      titleGroup.setAttribute("font-family", "sans-serif");
      titleGroup.innerHTML = `
        <rect x="0" y="0" width="370" height="240" rx="14" fill="rgba(11, 19, 26, 0.94)" stroke="rgba(56, 189, 248, 0.35)" stroke-width="1.2" />
        <text x="24" y="40" fill="${isWind ? "#c084fc" : selectedMode === "realtime" ? "#34d399" : "#38bdf8"}" font-size="14" font-weight="bold" letter-spacing="1">${headerTitle}</text>
        <text x="24" y="65" fill="#f1f5f9" font-size="12" font-weight="bold">${advisoryData?.system || "AI Multi-Model Consensus"}</text>
        <line x1="24" y1="80" x2="346" y2="80" stroke="rgba(255,255,255,0.12)" stroke-width="1" />
        <text x="24" y="108" fill="#cbd5e1" font-size="11" font-weight="bold">${selectedMode === "realtime" ? "OBSERVATION TIME:" : "VALIDITY WINDOW:"}</text>
        <text x="24" y="132" fill="${isWind ? "#c084fc" : "#38bdf8"}" font-size="11" font-weight="bold">${currentDayData?.validity?.split(" to ")?.[0] || ""}</text>
        <text x="24" y="152" fill="#64748b" font-size="10">${selectedMode === "realtime" ? "" : "to"}</text>
        <text x="24" y="172" fill="${isWind ? "#c084fc" : "#38bdf8"}" font-size="11" font-weight="bold">${currentDayData?.validity?.split(" to ")?.[1] || ""}</text>
        <line x1="24" y1="192" x2="346" y2="192" stroke="rgba(255,255,255,0.08)" stroke-width="1" />
        <text x="24" y="215" fill="#94a3b8" font-size="10.5">Model Run: ${advisoryData?.init_time || "Latest"}</text>
      `;
      clonedSvg.appendChild(titleGroup);

      const legendGroup = document.createElementNS(svgNS, "g");
      legendGroup.setAttribute("transform", "translate(1062, 282)");
      legendGroup.setAttribute("font-family", "sans-serif");
      if (isForecastRainMode) {
        const swatchW = 35;
        const swatches = BROADCAST_RAIN_BANDS.map(
          (b, i) => `<rect x="${24 + i * swatchW}" y="82" width="${swatchW}" height="20" fill="${b.color}" stroke="#ffffff" stroke-width="0.6" />`
        ).join("");
        const ticks = BROADCAST_RAIN_TICKS.map(
          (t, i) => `<text x="${24 + i * swatchW}" y="118" fill="#e2e8f0" font-size="9.5" font-weight="bold" text-anchor="middle">${t}</text>`
        ).join("");
        const tiers = [
          { x: 59, label: "LIGHT", col: "#52b788" },
          { x: 129, label: "MODERATE", col: "#9ef01a" },
          { x: 199, label: "HEAVY", col: "#ff9e00" },
          { x: 251, label: "INTENSE", col: "#fb7185" },
          { x: 311, label: "TORRENTIAL", col: "#c084fc" }
        ].map((t) => `<text x="${t.x}" y="72" fill="${t.col}" font-size="8.2" font-weight="bold" text-anchor="middle">${t.label}</text>`).join("");
        legendGroup.innerHTML = `
          <rect x="0" y="0" width="370" height="390" rx="14" fill="rgba(11, 19, 26, 0.94)" stroke="rgba(56, 189, 248, 0.35)" stroke-width="1.2" />
          <text x="24" y="38" fill="#38bdf8" font-size="13" font-weight="bold" letter-spacing="1.2">24-HR RAINFALL (mm)</text>
          <line x1="24" y1="50" x2="346" y2="50" stroke="rgba(255,255,255,0.12)" stroke-width="1" />
          ${tiers}${swatches}${ticks}
          <line x1="24" y1="138" x2="346" y2="138" stroke="rgba(255,255,255,0.08)" stroke-width="1" />
          ${RAIN_TIER_DEFS.map((t, idx) => `
            <rect x="24" y="${154 + idx * 38}" width="22" height="22" rx="5" fill="${t.hex}" stroke="rgba(255,255,255,0.25)" stroke-width="0.6" />
            <text x="58" y="${169 + idx * 38}" fill="#f1f5f9" font-size="12.5" font-weight="bold">${t.label} (${t.range})</text>
          `).join("")}
          <rect x="24" y="346" width="22" height="22" rx="5" fill="${LAND_FILL}" stroke="rgba(255,255,255,0.25)" stroke-width="0.6" />
          <text x="58" y="361" fill="#cbd5e1" font-size="12" font-weight="bold">Dry / Trace (&lt; 2.5 mm)</text>
        `;
      } else {
        const defs = getAlertTierDefs(activeHazard);
        legendGroup.innerHTML = `
          <rect x="0" y="0" width="370" height="330" rx="14" fill="rgba(11, 19, 26, 0.94)" stroke="rgba(56, 189, 248, 0.35)" stroke-width="1.2" />
          <text x="24" y="38" fill="${isWind ? "#c084fc" : "#38bdf8"}" font-size="13" font-weight="bold" letter-spacing="1.2">${isWind ? "WIND THREAT LEGEND" : "SATELLITE RAIN LEGEND"}</text>
          <line x1="24" y1="50" x2="346" y2="50" stroke="rgba(255,255,255,0.12)" stroke-width="1" />
          ${defs.map((t, idx) => `
            <rect x="24" y="${68 + idx * 52}" width="24" height="24" rx="6" fill="${t.hex}" stroke="rgba(255,255,255,0.25)" stroke-width="0.6" />
            <text x="60" y="${84 + idx * 52}" fill="#f1f5f9" font-size="13" font-weight="bold">${t.label} (${t.range})</text>
            <text x="60" y="${100 + idx * 52}" fill="#94a3b8" font-size="10">${t.desc}</text>
          `).join("")}
          <rect x="24" y="278" width="24" height="24" rx="6" fill="${LAND_FILL}" stroke="rgba(255,255,255,0.25)" stroke-width="0.6" />
          <text x="60" y="295" fill="#cbd5e1" font-size="12.5" font-weight="bold">${isWind ? "Calm / Normal (< 39 kph)" : "Clear / Trace (< 2.5 mm/hr)"}</text>
        `;
      }
      clonedSvg.appendChild(legendGroup);

      const metricsGroup = document.createElementNS(svgNS, "g");
      metricsGroup.setAttribute("transform", "translate(1062, 694)");
      metricsGroup.setAttribute("font-family", "sans-serif");
      const colW = isForecastRainMode ? 60 : 76;
      const stepX = isForecastRainMode ? 65 : 81;
      const colMarkup = activeTierDefs.map((t, idx) => `
        <g transform="translate(${idx * stepX}, 0)">
          <rect x="0" y="0" width="${colW}" height="62" rx="9" fill="${t.pillBg}" stroke="${t.pillBorder}" stroke-width="1" />
          <text x="${colW / 2}" y="33" fill="${t.textHex}" font-size="21" font-weight="bold" text-anchor="middle">${warningSummaryAll.counts[t.key] || 0}</text>
          <text x="${colW / 2}" y="50" fill="${t.textHex}" font-size="7.8" font-weight="bold" text-anchor="middle">${t.pill.toUpperCase()}</text>
          <line x1="6" y1="74" x2="${colW - 6}" y2="74" stroke="rgba(255,255,255,0.08)" stroke-width="0.8" />
          ${renderProvinceList(warningSummaryAll.lists[t.key], colW / 2, 88, t.textHex)}
        </g>
      `).join("");
      metricsGroup.innerHTML = `
        <rect x="0" y="0" width="370" height="295" rx="14" fill="rgba(11, 19, 26, 0.94)" stroke="rgba(56, 189, 248, 0.35)" stroke-width="1.2" />
        <text x="24" y="38" fill="${isWind ? "#c084fc" : "#38bdf8"}" font-size="13" font-weight="bold" letter-spacing="1.2">${isForecastRainMode ? "PROVINCIAL RAINFALL COUNTS" : "PROVINCIAL METRICS"}</text>
        <line x1="24" y1="50" x2="346" y2="50" stroke="rgba(255,255,255,0.12)" stroke-width="1" />
        <g transform="translate(24, 68)">${colMarkup}</g>
      `;
      clonedSvg.appendChild(metricsGroup);

      const serializer = new XMLSerializer();
      const svgString = serializer.serializeToString(clonedSvg);
      const svgBlob = new Blob([svgString], { type: "image/svg+xml;charset=utf-8" });
      const urlApi = window.URL || window.webkitURL || window;
      const blobURL = urlApi.createObjectURL(svgBlob);

      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        canvas.width = 1520;
        canvas.height = 1540;
        const ctx = canvas.getContext("2d");

        ctx.fillStyle = OCEAN_BG;
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        const grad = ctx.createRadialGradient(500, 700, 120, 620, 720, 1180);
        grad.addColorStop(0, "rgba(22, 37, 51, 0.05)");
        grad.addColorStop(1, "rgba(8, 16, 24, 0.58)");
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

        const pngURL = canvas.toDataURL("image/png");
        const downloadLink = document.createElement("a");
        downloadLink.href = pngURL;
        downloadLink.download = `PH_Weather_Advisory_${activeHazard}_Day${selectedDay}_${new Date().toISOString().split("T")[0]}.png`;
        document.body.appendChild(downloadLink);
        downloadLink.click();
        document.body.removeChild(downloadLink);
        urlApi.revokeObjectURL(blobURL);
      };
      img.src = blobURL;
    } catch (err) {
      console.error("Failed to export SVG map as PNG:", err);
    }
  };

  // ── SHARED PROVINCE DETAIL INSPECTOR (DESKTOP CARD + MOBILE SHEET) ──
  const renderProvinceInspectorContent = (prov, { isMobile = false } = {}) => {
    if (!prov) return null;
    const isWind = activeHazard === "Wind";
    const primaryVal = isWind ? Number(prov.wind_kph || 0) : Number(prov.rainfall || 0);
    const accentHex = isForecastRainMode
      ? getBroadcastRainColor(primaryVal)
      : (isWind ? getWindColor(primaryVal) : getRealtimeRainColor(primaryVal));
    const displayAccent = accentHex === LAND_FILL || accentHex === "#334155" ? "#64748b" : accentHex;
    const severityCat = isForecastRainMode
      ? getForecastRainCategory(primaryVal)
      : (isWind ? getWindCategory(primaryVal) : getCategory(primaryVal));
    const tierMeta = activeTierDefs.find((t) => t.key === severityCat);
    const severityLabel = tierMeta?.label || (isWind ? "Calm" : "Dry / Trace");

    const trajectory = getProvinceTrajectory(prov.name);
    const maxTrajVal = Math.max(...trajectory.map((t) => t.val), isWind ? 62 : 25);

    const modelsObj = isWind && prov.wind_models ? prov.wind_models : prov.models;
    const modelEntries = modelsObj ? Object.entries(modelsObj) : [];
    const maxModelVal = Math.max(...modelEntries.map(([, v]) => Number(v || 0)), isWind ? 40 : 15);

    const hasRange =
      selectedMode === "forecast" &&
      !isWind &&
      prov.min_rainfall !== undefined &&
      prov.max_rainfall !== undefined;

    return (
      <div className="flex flex-col gap-2.5">
        <div className="flex items-start justify-between gap-2 pb-2 border-b border-slate-800/80">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className={`font-extrabold text-slate-50 tracking-tight truncate ${isMobile ? "text-base" : "text-sm"}`}>
                {prov.name}
              </h3>
              <span
                className="px-1.5 py-0.5 rounded text-[9px] font-black uppercase tracking-wider border leading-none shrink-0"
                style={{
                  backgroundColor: `${displayAccent}22`,
                  borderColor: `${displayAccent}80`,
                  color: displayAccent === "#64748b" ? "#cbd5e1" : (tierMeta?.textHex || "#e2e8f0")
                }}
              >
                {severityLabel}
              </span>
            </div>
            <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider mt-0.5 truncate">
              {prov.group} · {prov.region ? prov.region.split("(")[0].trim() : "Philippines"}
            </p>
          </div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setSelectedProvince(null);
              setHoveredProvince(null);
            }}
            className="p-1.5 rounded-lg bg-slate-900/90 border border-slate-800 text-slate-400 hover:text-white hover:border-slate-700 transition-colors cursor-pointer shrink-0 min-h-[32px] min-w-[32px] flex items-center justify-center"
            aria-label="Close province inspector"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Primary Metric Strip */}
        <div
          className="flex items-center justify-between gap-2 rounded-lg bg-slate-900/75 border border-slate-800/80 px-3 py-2"
          style={{ borderLeftWidth: "3px", borderLeftColor: displayAccent }}
        >
          <div className="min-w-0">
            <div className="text-[9px] font-mono uppercase tracking-widest text-slate-400">
              {selectedMode === "realtime"
                ? "Observed Rain"
                : isWind
                  ? `Day ${selectedDay} Max Gust`
                  : `Day ${selectedDay} Consensus`}
            </div>
            <div className="flex items-baseline gap-1.5 mt-0.5">
              <span className="text-2xl font-black font-mono tabular-nums text-white leading-none">
                {Math.round(primaryVal)}
              </span>
              <span className="text-[11px] font-semibold text-slate-400">{valueUnit}</span>
              {hasRange && (
                <span className="text-[10px] font-mono tabular-nums text-slate-400 ml-1">
                  ({Math.round(prov.min_rainfall)}–{Math.round(prov.max_rainfall)})
                </span>
              )}
            </div>
          </div>

          {selectedMode === "forecast" && (
            <div className="flex items-center gap-1.5 px-2 py-1.5 rounded-md bg-slate-950/80 border border-slate-800 text-[10px] font-mono tabular-nums text-slate-300 shrink-0">
              {isWind ? (
                <>
                  <CloudRain className="w-3 h-3 text-sky-400" />
                  <span>
                    <span className="text-slate-500">Rain:</span>{" "}
                    <strong className="text-slate-100">{Math.round(prov.rainfall || 0)}</strong> mm
                  </span>
                </>
              ) : (
                <>
                  <Wind className="w-3 h-3 text-fuchsia-400" />
                  <span>
                    <span className="text-slate-500">Wind:</span>{" "}
                    <strong className="text-slate-100">{Math.round(prov.wind_kph || 0)}</strong> kph
                  </span>
                </>
              )}
            </div>
          )}
        </div>

        {/* Clickable 5-Day Province Trajectory Mini-Bar Chart */}
        {selectedMode === "forecast" && trajectory.length > 0 && (
          <div className="rounded-lg bg-slate-900/50 border border-slate-800/70 px-2.5 pt-2 pb-1.5">
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-[9px] font-mono uppercase tracking-widest text-slate-400">
                5-Day {isWind ? "Gust" : "Rain"} Trajectory
              </span>
              <span className="text-[8.5px] font-mono text-slate-500">Tap bar to jump</span>
            </div>
            <div className="grid grid-cols-5 gap-1.5">
              {trajectory.map((t) => {
                const isCurrent = t.day === selectedDay;
                const pct = Math.max(10, Math.round((t.val / maxTrajVal) * 100));
                const barHex = t.color === "#334155" ? "#475569" : t.color;
                return (
                  <button
                    key={t.day}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedDay(t.day);
                    }}
                    className={`flex flex-col items-center rounded-md px-1 pt-1 pb-1 transition-all cursor-pointer ${
                      isCurrent
                        ? "bg-slate-800/90 ring-1 ring-white/80"
                        : "bg-slate-950/50 hover:bg-slate-800/50 border border-transparent hover:border-slate-700/70"
                    }`}
                  >
                    <span className={`text-[9px] font-mono tabular-nums font-bold leading-none mb-1 ${isCurrent ? "text-white" : "text-slate-300"}`}>
                      {Math.round(t.val)}
                    </span>
                    <div className="w-full h-9 flex items-end justify-center">
                      <div
                        className="w-full max-w-[22px] rounded-t-[3px] transition-all duration-300"
                        style={{ height: `${pct}%`, backgroundColor: barHex, opacity: isCurrent ? 1 : 0.72 }}
                      />
                    </div>
                    <span className={`text-[8.5px] font-bold leading-none mt-1 ${isCurrent ? "text-sky-300" : "text-slate-400"}`}>
                      D{t.day}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Multi-Model Proportional Comparison Bars */}
        {modelEntries.length > 0 && (
          <div className="rounded-lg bg-slate-900/50 border border-slate-800/70 px-2.5 py-2 flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[9px] font-mono uppercase tracking-widest text-slate-400">
                Ensemble Models
              </span>
              {prov.confidence && (
                <span className={`px-1.5 py-0.5 rounded border text-[9px] font-mono font-bold tabular-nums leading-none ${getConfidenceBadgeClass(prov.confidence)}`}>
                  {prov.confidence} · {prov.agreement ?? 0}%
                </span>
              )}
            </div>
            <div className="flex flex-col gap-1.5 mt-0.5">
              {modelEntries.map(([modelKey, rawVal]) => {
                const shortName = shortenModelName(modelKey);
                const val = Number(rawVal || 0);
                const pct = Math.min(100, Math.max(val > 0 ? 4 : 0, (val / maxModelVal) * 100));
                const barColor = MODEL_BAR_COLORS[modelKey] || MODEL_BAR_COLORS[shortName] || "#38bdf8";
                return (
                  <div key={modelKey} className="grid grid-cols-[40px_1fr_46px] items-center gap-2">
                    <span className="text-[10px] font-mono font-bold text-slate-300 truncate">
                      {shortName}
                    </span>
                    <div className="h-1.5 w-full rounded-full bg-slate-950/90 overflow-hidden border border-slate-800/70">
                      <div
                        className="h-full rounded-full transition-all duration-300"
                        style={{ width: `${pct}%`, backgroundColor: barColor }}
                      />
                    </div>
                    <span className="text-[10px] font-mono tabular-nums font-bold text-slate-100 text-right">
                      {val.toFixed(val < 10 && val > 0 ? 1 : 0)}{" "}
                      <span className="text-[8.5px] font-normal text-slate-400">{isWind ? "kph" : "mm"}</span>
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Concise Advisory Strip */}
        {prov.alert && (
          <div className={`px-2.5 py-2 rounded-lg border text-[11px] leading-snug flex items-start gap-2 ${prov.alert.style}`}>
            <ShieldAlert className="w-3.5 h-3.5 mt-0.5 shrink-0" />
            <p className="opacity-95">
              <strong className="uppercase tracking-wider text-[9.5px] mr-1.5">{prov.alert.title}:</strong>
              {prov.alert.text}
            </p>
          </div>
        )}
      </div>
    );
  };

  // Loading screen
  if (!geoData || !advisoryData) {
    return (
      <div className="flex flex-col items-center justify-center h-[calc(100dvh-64px)] w-full bg-[#162533] text-slate-300">
        <div className="relative flex items-center justify-center">
          <div className="absolute w-24 h-24 rounded-full border-2 border-sky-500/25 animate-ping" />
          <div className="absolute w-16 h-16 rounded-full border-2 border-sky-400/40 animate-pulse" />
          <Compass className="w-14 h-14 text-sky-400 animate-spin" style={{ animationDuration: "3s" }} />
        </div>
        <h2 className="mt-8 text-lg font-bold tracking-widest uppercase text-sky-400">
          Loading Weather Advisories
        </h2>
        <p className="mt-2 text-xs text-slate-400 font-mono">
          Loading province geometry &amp; AI multi-model consensus...
        </p>
      </div>
    );
  }

  return (
    <div className="relative h-[calc(100dvh-64px)] w-full bg-[#162533] font-sans overflow-hidden flex flex-col md:flex-row">
      {/* ── MOBILE SEGMENTED SWITCHER ── */}
      <div className="md:hidden shrink-0 px-3 py-2 bg-[#070b14] border-b border-slate-800/80 z-30">
        <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-slate-900/90 border border-slate-800/80">
          <button
            type="button"
            onClick={() => setActiveTab("map")}
            className={`py-2 px-3 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
              activeTab === "map"
                ? "bg-sky-500 text-white shadow-sm shadow-sky-500/25"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <MapIcon className="w-3.5 h-3.5" />
            <span>Map</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("bulletin")}
            className={`py-2 px-3 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
              activeTab === "bulletin"
                ? "bg-sky-500 text-white shadow-sm shadow-sky-500/25"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Bulletin</span>
            <span
              className="px-1.5 py-0.5 rounded-full text-[10px] font-mono tabular-nums font-black leading-none"
              style={{
                backgroundColor:
                  activeTab === "bulletin"
                    ? "rgba(255,255,255,0.22)"
                    : enrichedTierData.totalAffected > 0
                      ? `${highestActiveColor}26`
                      : "rgba(51,65,85,0.5)",
                color:
                  activeTab === "bulletin"
                    ? "#ffffff"
                    : enrichedTierData.totalAffected > 0
                      ? highestActiveColor
                      : "#94a3b8"
              }}
            >
              {enrichedTierData.totalAffected}
            </span>
          </button>
        </div>
      </div>

      {/* ── INTERACTIVE FULL-BLEED MAP STAGE ── */}
      <div
        ref={mapContainerRef}
        onPointerDown={handleStagePointerDown}
        onPointerMove={handleStagePointerMove}
        onPointerUp={handleStagePointerUp}
        onPointerCancel={handleStagePointerUp}
        onClickCapture={handleMapClickCapture}
        onPointerLeave={(e) => {
          if (e.pointerType !== "mouse") return;
          setHoveredProvince(null);
          setIsTooltipVisible(false);
        }}
        className={`relative w-full min-h-0 bg-[#162533] overflow-hidden select-none touch-none ${
          isPanning ? "cursor-grabbing" : "cursor-grab"
        } ${activeTab === "map" ? "flex flex-1" : "hidden"} md:flex md:flex-1 md:h-full`}
      >
        {/* Seamless full-bleed subtle cartographic grid (zero seams) */}
        <div
          className="absolute inset-0 pointer-events-none"
          style={{
            backgroundImage:
              "linear-gradient(to right, rgba(148,163,184,0.055) 1px, transparent 1px), linear-gradient(to bottom, rgba(148,163,184,0.055) 1px, transparent 1px)",
            backgroundSize: "64px 64px"
          }}
        />
        {/* Seamless radial ocean vignette */}
        <div className="absolute inset-0 pointer-events-none bg-[radial-gradient(ellipse_at_center,rgba(22,37,51,0)_18%,rgba(7,15,23,0.68)_100%)]" />

        {/* Dynamic Pan/Zoom Transparent-Background SVG Map */}
        {mapData && (
          <svg
            className="w-full h-full relative z-10 select-none"
            viewBox={activeViewBox}
            preserveAspectRatio="xMidYMid meet"
            onClick={() => {
              setHoveredProvince(null);
              setSelectedProvince(null);
              setIsTooltipVisible(false);
              setIsSearchOpen(false);
              setActiveSearchIdx(-1);
            }}
          >
            {/* Subtle lat/lon reference hairlines */}
            <g
              opacity="0.14"
              pointerEvents="none"
              stroke="rgba(148,163,184,0.45)"
              strokeWidth={0.75 * uiScale}
              strokeDasharray={`${4 * uiScale} ${6 * uiScale}`}
            >
              <line x1={ALL_BOUNDS.minX} y1="200" x2={ALL_BOUNDS.maxX} y2="200" />
              <line x1={ALL_BOUNDS.minX} y1="500" x2={ALL_BOUNDS.maxX} y2="500" />
              <line x1={ALL_BOUNDS.minX} y1="800" x2={ALL_BOUNDS.maxX} y2="800" />
              <line x1={ALL_BOUNDS.minX} y1="1100" x2={ALL_BOUNDS.maxX} y2="1100" />
              <line x1="250" y1={ALL_BOUNDS.minY} x2="250" y2={ALL_BOUNDS.maxY} />
              <line x1="550" y1={ALL_BOUNDS.minY} x2="550" y2={ALL_BOUNDS.maxY} />
              <line x1="850" y1={ALL_BOUNDS.minY} x2="850" y2={ALL_BOUNDS.maxY} />
            </g>

            {/* Compass rose positioned cleanly in WPS open water */}
            <g transform="translate(82, 220)" opacity="0.28" pointerEvents="none" fontFamily="ui-monospace, monospace">
              <circle r="44" fill="none" stroke="rgba(203,213,225,0.28)" strokeWidth="1" />
              <circle r="36" fill="none" stroke="rgba(203,213,225,0.12)" strokeWidth="0.8" strokeDasharray="2 3" />
              <line x1="0" y1="-50" x2="0" y2="50" stroke="rgba(203,213,225,0.3)" strokeWidth="0.8" />
              <line x1="-50" y1="0" x2="50" y2="0" stroke="rgba(203,213,225,0.3)" strokeWidth="0.8" />
              <polygon points="0,-48 4,-11 0,0 -4,-11" fill="rgba(56,189,248,0.65)" />
              <polygon points="0,48 3,11 0,0 -3,11" fill="rgba(203,213,225,0.2)" />
              <polygon points="48,0 11,3 0,0 11,-3" fill="rgba(203,213,225,0.2)" />
              <polygon points="-48,0 -11,3 0,0 -11,-3" fill="rgba(203,213,225,0.2)" />
              <text x="0" y="-56" textAnchor="middle" fill="rgba(226,232,240,0.85)" fontSize="11" fontWeight="700">N</text>
              <text x="60" y="3" textAnchor="middle" fill="rgba(148,163,184,0.6)" fontSize="8.5">E</text>
              <text x="0" y="64" textAnchor="middle" fill="rgba(148,163,184,0.6)" fontSize="8.5">S</text>
              <text x="-60" y="3" textAnchor="middle" fill="rgba(148,163,184,0.6)" fontSize="8.5">W</text>
            </g>

            {/* Layer 1: Dark Slate-Olive Land Base */}
            <g pointerEvents="none">
              {mapData.features.map((feature) => (
                <path
                  key={`base-${feature.id}`}
                  d={feature.d}
                  fill={LAND_FILL}
                  stroke={COAST_STROKE}
                  strokeWidth={1.3}
                  strokeLinejoin="round"
                />
              ))}
            </g>

            {/* Layer 2: Smooth Contoured Rainfall Overlay PNG (aligned 1:1 with ph_provinces.json) */}
            {isForecastRainMode && overlayRenderKey && overlayErrorKey !== overlayRenderKey && (
              <image
                key={overlayRenderKey}
                href={overlayRenderKey}
                x="0"
                y="0"
                width={mapData.canvasWidth}
                height={mapData.canvasHeight}
                preserveAspectRatio="none"
                pointerEvents="none"
                onLoad={() => setOverlayLoadedKey(overlayRenderKey)}
                onError={() => setOverlayErrorKey(overlayRenderKey)}
              />
            )}

            {/* Layer 3: Interactive Province Paths & Borders */}
            <g>
              {mapData.features.map((feature) => {
                const provData = currentDayData?.provinces?.[feature.name] || {};
                const rainfall = provData.rainfall !== undefined ? Number(provData.rainfall) : Number(provData.rainfall_mm || 0);
                const isHovered = hoveredProvince?.id === feature.id;
                const isSelected = selectedProvince?.id === feature.id;
                const isActive = isHovered || isSelected;
                const hazardVal = activeHazard === "Wind" ? Number(provData.wind_kph || 0) : rainfall;
                const fill = isOverlayActive
                  ? (isActive ? "rgba(255, 255, 255, 0.16)" : "transparent")
                  : getHazardColor(hazardVal);

                return (
                  <path
                    key={feature.id}
                    d={feature.d}
                    fill={fill}
                    stroke={isActive ? "#ffffff" : PROVINCE_BORDER_STROKE}
                    strokeWidth={isActive ? Math.max(1.2, 2.0 * uiScale * 0.72) : 0.8}
                    strokeOpacity={isActive ? 1 : 0.82}
                    strokeLinejoin="round"
                    className={`transition-opacity duration-150 ${isPanning ? "cursor-grabbing" : "cursor-pointer"}`}
                    style={{
                      opacity: isOverlayActive
                        ? 1
                        : hoveredProvince
                          ? (isHovered ? 1 : 0.42)
                          : selectedProvince
                            ? (isSelected ? 1 : 0.52)
                            : 1,
                      filter: isActive ? "drop-shadow(0 0 8px rgba(255,255,255,0.45))" : "none"
                    }}
                    onPointerEnter={(e) => {
                      if (e.pointerType !== "mouse" || isPanning) return;
                      setHoveredProvince({
                        ...feature,
                        ...provData,
                        rainfall,
                        wind_kph: Number(provData.wind_kph || 0),
                        alert: getAlertLevel(hazardVal)
                      });
                      setIsTooltipVisible(true);
                    }}
                    onPointerLeave={(e) => {
                      if (e.pointerType !== "mouse") return;
                      setHoveredProvince(null);
                      setIsTooltipVisible(false);
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      const currentProv = {
                        ...feature,
                        ...provData,
                        rainfall,
                        wind_kph: Number(provData.wind_kph || 0),
                        alert: getAlertLevel(hazardVal)
                      };
                      setSelectedProvince((prev) => (prev?.id === feature.id ? null : currentProv));
                    }}
                  />
                );
              })}
            </g>

            {/* Layer 4: Inland Lake Cutouts */}
            <g pointerEvents="none">
              {mapData.lagunaDeBayPath && (
                <path d={mapData.lagunaDeBayPath} fill={OCEAN_BG} stroke={COAST_STROKE} strokeWidth={1.0} />
              )}
              {mapData.taalLakePath && (
                <path d={mapData.taalLakePath} fill={OCEAN_BG} stroke={COAST_STROKE} strokeWidth={1.0} />
              )}
              {mapData.taalVolcanoPath && (
                <path d={mapData.taalVolcanoPath} fill={OCEAN_BG} stroke={COAST_STROKE} strokeWidth={1.0} />
              )}
            </g>

            {/* Layer 5: Collision-Avoided Broadcast City Callouts / Province Fallback Labels */}
            <g pointerEvents="none" className="select-none">
              {isForecastRainMode && Array.isArray(visibleCityCallouts?.items) ? (
                visibleCityCallouts.items.map((c) => {
                  const s = visibleCityCallouts.uiScale;
                  return (
                    <g key={`city-${c.name}`} transform={`translate(${c.cx.toFixed(1)}, ${c.cy.toFixed(1)})`}>
                      <line
                        x1="0"
                        y1="0"
                        x2={c.lineEndX.toFixed(1)}
                        y2={c.lineEndY.toFixed(1)}
                        stroke="rgba(226,232,240,0.72)"
                        strokeWidth={1.15 * s}
                      />
                      <circle r={3.5 * s} fill="#38bdf8" stroke="#ffffff" strokeWidth={1.25 * s} />
                      <g transform={`translate(${c.pillX.toFixed(1)}, ${c.pillY.toFixed(1)})`}>
                        <rect
                          x="0"
                          y="0"
                          width={c.pillW}
                          height={c.pillH}
                          rx={4.5 * s}
                          fill="rgba(9, 16, 24, 0.88)"
                          stroke="rgba(148, 163, 184, 0.5)"
                          strokeWidth={0.9 * s}
                        />
                        <rect
                          x={1.2 * s}
                          y={2.4 * s}
                          width={3 * s}
                          height={c.pillH - 4.8 * s}
                          rx={1.5 * s}
                          fill={c.color}
                        />
                        <text
                          x={c.pillW / 2 + 1.8 * s}
                          y={c.pillH * 0.44}
                          textAnchor="middle"
                          dominantBaseline="middle"
                          fill="#f8fafc"
                          fontSize={visibleCityCallouts.mmFontSize}
                          fontWeight="800"
                          fontFamily="ui-sans-serif, system-ui, sans-serif"
                          style={{ fontVariantNumeric: "tabular-nums" }}
                        >
                          {c.mmText}
                        </text>
                        <text
                          x={c.pillW / 2 + 1.8 * s}
                          y={c.pillH * 0.78}
                          textAnchor="middle"
                          dominantBaseline="middle"
                          fill="#cbd5e1"
                          fontSize={visibleCityCallouts.cityFontSize}
                          fontWeight="700"
                          letterSpacing={0.25 * s}
                          fontFamily="ui-sans-serif, system-ui, sans-serif"
                        >
                          {c.name}
                        </text>
                      </g>
                    </g>
                  );
                })
              ) : (
                visibleProvinceLabels.items.map((lbl) => {
                  const s = visibleProvinceLabels.uiScale;
                  return (
                    <g key={`lbl-${lbl.id}`} transform={`translate(${lbl.cx.toFixed(1)}, ${lbl.cy.toFixed(1)})`}>
                      <rect
                        x={-lbl.pillW / 2}
                        y={-lbl.pillH / 2}
                        width={lbl.pillW}
                        height={lbl.pillH}
                        rx={4.5 * s}
                        fill="rgba(9, 16, 24, 0.88)"
                        stroke={lbl.isActive ? "#38bdf8" : "rgba(148, 163, 184, 0.45)"}
                        strokeWidth={lbl.isActive ? 1.2 * s : 0.85 * s}
                      />
                      <rect
                        x={-lbl.pillW / 2 + 1.2 * s}
                        y={-lbl.pillH / 2 + 2.2 * s}
                        width={3 * s}
                        height={lbl.pillH - 4.4 * s}
                        rx={1.5 * s}
                        fill={lbl.color}
                      />
                      <text
                        x={1.8 * s}
                        y={-lbl.pillH * 0.14}
                        textAnchor="middle"
                        dominantBaseline="middle"
                        fill="#f8fafc"
                        fontSize={10 * s}
                        fontWeight="800"
                        fontFamily="ui-sans-serif, system-ui, sans-serif"
                        style={{ fontVariantNumeric: "tabular-nums" }}
                      >
                        {lbl.valText}
                      </text>
                      <text
                        x={1.8 * s}
                        y={lbl.pillH * 0.24}
                        textAnchor="middle"
                        dominantBaseline="middle"
                        fill={lbl.isActive ? "#38bdf8" : "#cbd5e1"}
                        fontSize={7.2 * s}
                        fontWeight="700"
                        fontFamily="ui-sans-serif, system-ui, sans-serif"
                      >
                        {lbl.nameText}
                      </text>
                    </g>
                  );
                })
              )}
            </g>
          </svg>
        )}

        {/* ── FLOATING TOP COMMAND BAR & KEYBOARD SEARCH ── */}
        <div
          data-map-ui="true"
          className="absolute top-3 left-3 right-3 z-30 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 pointer-events-none"
        >
          <div className="flex items-center gap-1.5 pointer-events-auto max-w-full">
            <div className="bg-[#081018]/88 backdrop-blur-md p-0.5 rounded-lg border border-slate-700/70 shadow-xl flex">
              {["All", "Luzon", "Visayas", "Mindanao"].map((region) => (
                <button
                  key={region}
                  type="button"
                  onClick={() => setActiveRegion(region)}
                  className={`px-2 sm:px-2.5 py-1.5 rounded-md text-[10px] sm:text-[11px] font-bold tracking-wide uppercase cursor-pointer transition-colors ${
                    activeRegion === region
                      ? "bg-sky-500 text-white shadow-sm"
                      : "text-slate-300/80 hover:text-white hover:bg-slate-800/70"
                  }`}
                >
                  {region === "Mindanao" ? (
                    <><span className="sm:hidden">Min</span><span className="hidden sm:inline">Mindanao</span></>
                  ) : region === "Visayas" ? (
                    <><span className="sm:hidden">Vis</span><span className="hidden sm:inline">Visayas</span></>
                  ) : region === "Luzon" ? (
                    <><span className="sm:hidden">Luz</span><span className="hidden sm:inline">Luzon</span></>
                  ) : region}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setShowLabels((v) => !v)}
              title={showLabels ? (isForecastRainMode ? "Hide city mm labels" : "Hide labels") : (isForecastRainMode ? "Show city mm labels" : "Show labels")}
              aria-label={showLabels ? "Hide map labels" : "Show map labels"}
              className={`h-[30px] px-2 sm:px-2.5 rounded-lg text-[11px] font-semibold backdrop-blur-md border shadow-xl flex items-center justify-center gap-1.5 cursor-pointer transition-colors shrink-0 ${
                showLabels
                  ? "bg-emerald-600/90 text-white border-emerald-400/70 hover:bg-emerald-500"
                  : "bg-[#081018]/88 text-slate-300 border-slate-700/70 hover:bg-slate-800/90 hover:text-white"
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span className="hidden sm:inline whitespace-nowrap">
                {isForecastRainMode ? "City mm" : "Labels"}
              </span>
            </button>

            <button
              type="button"
              onClick={exportMapAsPNG}
              title="Export map as PNG"
              aria-label="Export map as PNG"
              className="h-[30px] px-2 sm:px-2.5 rounded-lg text-[11px] font-semibold backdrop-blur-md border border-slate-700/70 bg-[#081018]/88 text-slate-200 hover:bg-slate-800/90 hover:text-sky-300 hover:border-sky-500/60 shadow-xl flex items-center justify-center gap-1.5 cursor-pointer transition-colors shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Export</span>
            </button>
          </div>

          <div ref={searchContainerRef} className="relative pointer-events-auto w-full sm:w-56 md:w-64">
            <div className="flex items-center h-[32px] bg-[#081018]/90 border border-slate-700/75 backdrop-blur-md rounded-lg px-2.5 shadow-xl focus-within:border-sky-400 focus-within:ring-1 focus-within:ring-sky-400/30 transition-colors">
              <Search className="w-3.5 h-3.5 text-slate-400 mr-2 shrink-0" />
              <input
                ref={searchInputRef}
                type="text"
                role="combobox"
                aria-expanded={isSearchOpen && filteredProvincesList.length > 0}
                aria-controls="province-search-listbox"
                aria-autocomplete="list"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setIsSearchOpen(true);
                  setActiveSearchIdx(0);
                }}
                onFocus={() => setIsSearchOpen(true)}
                onKeyDown={handleSearchKeyDown}
                placeholder="Search province..."
                className="bg-transparent text-xs text-slate-100 placeholder-slate-500 focus:outline-none w-full font-medium"
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => {
                    setSearchQuery("");
                    setIsSearchOpen(false);
                    setActiveSearchIdx(-1);
                    searchInputRef.current?.focus();
                  }}
                  className="text-slate-400 hover:text-white p-0.5 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {isSearchOpen && filteredProvincesList.length > 0 && (
              <div
                ref={searchListRef}
                id="province-search-listbox"
                role="listbox"
                className="absolute top-full left-0 right-0 mt-1.5 bg-[#081018]/96 border border-slate-700/80 rounded-lg shadow-2xl backdrop-blur-xl overflow-hidden z-50 max-h-60 overflow-y-auto overscroll-contain touch-pan-y"
              >
                {filteredProvincesList.map((f, idx) => {
                  const pData = currentDayData?.provinces?.[f.name] || {};
                  const pRain = pData.rainfall !== undefined ? Number(pData.rainfall) : Number(pData.rainfall_mm || 0);
                  const pVal = activeHazard === "Wind" ? Number(pData.wind_kph || 0) : pRain;
                  const swatchColor = getHazardColor(pVal);
                  const isHighlighted = idx === activeSearchIdx;

                  return (
                    <button
                      key={f.id}
                      type="button"
                      role="option"
                      aria-selected={isHighlighted}
                      data-search-idx={idx}
                      onMouseEnter={() => setActiveSearchIdx(idx)}
                      onClick={() => selectProvinceByName(f.name)}
                      className={`w-full px-3 py-2 text-left border-b border-slate-800/70 last:border-b-0 flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                        isHighlighted ? "bg-sky-500/20" : "hover:bg-slate-800/70"
                      }`}
                    >
                      <div className="min-w-0">
                        <span className="text-xs font-bold text-slate-100 block truncate">{f.name}</span>
                        <span className="text-[10px] text-slate-400 block truncate">
                          {f.group} · {f.region.split("(")[0].trim()}
                        </span>
                      </div>
                      <span
                        className="text-[10px] font-mono tabular-nums font-bold px-2 py-0.5 rounded border shrink-0"
                        style={{
                          backgroundColor: swatchColor === LAND_FILL ? "rgba(51,65,85,0.4)" : `${swatchColor}24`,
                          borderColor: swatchColor === LAND_FILL ? "rgba(100,116,139,0.4)" : `${swatchColor}80`,
                          color: swatchColor === LAND_FILL ? "#cbd5e1" : "#f8fafc"
                        }}
                      >
                        {Math.round(pVal)} {valueUnit}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Floating Zoom & Sidebar Controls (horizontal pill above colorbar on mobile so Visayas pills stay clear) */}
        <div
          data-map-ui="true"
          className="absolute right-2 bottom-[78px] sm:bottom-auto sm:right-3 sm:top-1/2 sm:-translate-y-1/2 z-20 flex flex-row sm:flex-col gap-1 bg-[#081018]/88 backdrop-blur-md border border-slate-700/75 rounded-lg p-1 shadow-xl"
        >
          <button
            type="button"
            onClick={() => handleZoomBy(ZOOM_STEP)}
            disabled={mapViewport.zoom >= MAX_ZOOM - 0.01}
            title="Zoom in"
            aria-label="Zoom in"
            className="w-7 h-7 rounded flex items-center justify-center text-slate-200 hover:bg-slate-800 hover:text-sky-300 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer transition-colors"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => handleZoomBy(1 / ZOOM_STEP)}
            disabled={mapViewport.zoom <= MIN_ZOOM + 0.01}
            title="Zoom out"
            aria-label="Zoom out"
            className="w-7 h-7 rounded flex items-center justify-center text-slate-200 hover:bg-slate-800 hover:text-sky-300 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer transition-colors"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={handleResetZoom}
            disabled={mapViewport.zoom <= MIN_ZOOM + 0.01 && mapViewport.panX === 0 && mapViewport.panY === 0}
            title="Reset map view"
            aria-label="Reset map view"
            className="w-7 h-7 rounded flex items-center justify-center text-slate-200 hover:bg-slate-800 hover:text-sky-300 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
          <div className="hidden md:block h-px bg-slate-700/70 my-0.5" />
          <button
            type="button"
            onClick={() => setIsSidebarOpen((v) => !v)}
            title={isSidebarOpen ? "Collapse bulletin panel" : "Expand bulletin panel"}
            aria-label={isSidebarOpen ? "Collapse bulletin panel" : "Expand bulletin panel"}
            className="hidden md:flex w-7 h-7 rounded items-center justify-center text-slate-200 hover:bg-slate-800 hover:text-sky-300 cursor-pointer transition-colors"
          >
            {isSidebarOpen ? <PanelRightClose className="w-3.5 h-3.5" /> : <PanelRightOpen className="w-3.5 h-3.5" />}
          </button>
        </div>

        {/* Subtle bottom-left Live Context Pill (hidden when Desktop Inspector card occupies bottom-left) */}
        {!resolvedSelectedProvince && (
          <div
            data-map-ui="true"
            className="hidden sm:flex items-center gap-2 absolute bottom-3 left-3 z-20 pointer-events-none bg-[#081018]/86 backdrop-blur-md border border-slate-700/70 rounded-lg px-3 py-1.5 shadow-xl text-[10.5px] font-mono text-slate-200 max-w-[46%]"
          >
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                selectedMode === "realtime" ? "bg-emerald-400 animate-pulse" : "bg-sky-400"
              }`}
            />
            <span className="truncate">
              {selectedMode === "realtime"
                ? `LIVE GSMaP · ${realtimeData?.frames?.[selectedRealtimeFrameIdx]?.formattedTime || "Satellite"}`
                : `Day ${selectedDay} · ${formatCompactValidity(currentDayData?.validity, advisoryData?.init_time)}`}
            </span>
          </div>
        )}

        {/* ── ALWAYS-VISIBLE RESPONSIVE LEGEND / COLORBAR ── */}
        <div
          data-map-ui="true"
          className={`absolute z-20 pointer-events-none bg-[#081018]/90 backdrop-blur-md border border-slate-700/75 rounded-lg sm:rounded-xl px-2.5 sm:px-3.5 py-2 sm:py-2.5 shadow-2xl bottom-2 left-2 right-2 sm:left-auto sm:bottom-3 sm:right-3 sm:w-[300px] lg:w-[340px] ${
            resolvedSelectedProvince
              ? "hidden lg:block"
              : "block"
          }`}
        >
          {isForecastRainMode ? (
            <>
              <div className="grid grid-cols-9 text-center mb-1 gap-px">
                {BROADCAST_TIER_GRID.map((tier) => (
                  <span
                    key={tier.label}
                    className={`${tier.span} text-[7px] sm:text-[7.5px] font-black tracking-wide leading-none truncate`}
                    style={{ color: tier.color }}
                  >
                    <span className="sm:hidden">{tier.short}</span>
                    <span className="hidden sm:inline">{tier.label}</span>
                  </span>
                ))}
              </div>
              <div className="flex h-2.5 sm:h-3 w-full border border-white/75 overflow-hidden rounded-[2px]">
                {BROADCAST_RAIN_BANDS.map((band, i) => (
                  <div key={i} className="flex-1 h-full" style={{ backgroundColor: band.color }} />
                ))}
              </div>
              <div className="flex justify-between mt-1 text-[8px] sm:text-[8.5px] font-mono font-bold tabular-nums text-slate-100 leading-none">
                {BROADCAST_RAIN_TICKS.map((tick) => (
                  <span key={tick}>{tick}</span>
                ))}
              </div>
              <div className="text-center text-[7.5px] sm:text-[8px] font-bold tracking-[0.14em] text-slate-400 mt-1">
                24-HR RAINFALL (mm)
              </div>
            </>
          ) : (() => {
            const isWind = activeHazard === "Wind";
            const bands = isWind ? WIND_LEGEND_BANDS : REALTIME_LEGEND_BANDS;
            return (
              <>
                <div className="grid grid-cols-4 text-center mb-1 gap-1">
                  {bands.map((b) => (
                    <span key={b.label} className="text-[7.5px] sm:text-[8px] font-black tracking-wide leading-none" style={{ color: b.color }}>
                      {b.label}
                    </span>
                  ))}
                </div>
                <div className="flex h-2.5 sm:h-3 w-full border border-white/75 overflow-hidden rounded-[2px]">
                  {bands.map((b) => (
                    <div key={b.label} className="flex-1 h-full" style={{ backgroundColor: b.color }} />
                  ))}
                </div>
                <div className="grid grid-cols-4 text-center mt-1 text-[8px] sm:text-[8.5px] font-mono font-bold tabular-nums text-slate-100 leading-none">
                  {bands.map((b) => (
                    <span key={b.label}>{b.range}</span>
                  ))}
                </div>
                <div className="text-center text-[7.5px] sm:text-[8px] font-bold tracking-[0.14em] text-slate-400 mt-1">
                  {isWind ? "MAX WIND GUST (kph)" : "SATELLITE RAIN RATE (mm/hr)"}
                </div>
              </>
            );
          })()}
        </div>

        {/* ── VIEWPORT-CLAMPED DESKTOP HOVER TOOLTIP ── */}
        {isTooltipVisible && hoveredProvince && !isPanning && (
          <div
            className="hidden md:flex absolute z-50 pointer-events-none w-[280px] rounded-xl border border-slate-700/75 bg-[#081018]/96 p-3 text-slate-200 shadow-2xl backdrop-blur-lg flex-col gap-2"
            style={{ left: tooltipPos.x, top: tooltipPos.y }}
          >
            <div className="flex justify-between items-start border-b border-slate-800 pb-1.5">
              <div className="min-w-0">
                <h3 className="font-bold text-slate-50 text-sm tracking-tight truncate">{hoveredProvince.name}</h3>
                <p className="text-[10px] font-semibold text-sky-400 uppercase tracking-wider truncate">
                  {hoveredProvince.group} · {hoveredProvince.region ? hoveredProvince.region.split("(")[0].trim() : ""}
                </p>
              </div>
              <MapPin className="w-3.5 h-3.5 text-sky-400 shrink-0 mt-0.5" />
            </div>

            <div className="flex items-center gap-3 bg-slate-900/70 px-2.5 py-2 rounded-lg border border-slate-800">
              <div
                className="w-1.5 h-9 rounded-full shrink-0"
                style={{ backgroundColor: getHazardColor(activeHazard === "Wind" ? hoveredProvince.wind_kph : hoveredProvince.rainfall) }}
              />
              <div className="min-w-0">
                <p className="text-[9px] text-slate-400 font-mono uppercase tracking-wider">
                  {selectedMode === "realtime" ? "Observed Rain" : (activeHazard === "Wind" ? "Max Wind Gust" : "24-Hr Consensus")}
                </p>
                {activeHazard === "Wind" ? (
                  <p className="text-base font-black tabular-nums text-white leading-tight">
                    {Math.round(hoveredProvince.wind_kph || 0)}{" "}
                    <span className="text-xs font-medium text-slate-400">kph</span>
                  </p>
                ) : selectedMode === "forecast" && hoveredProvince.min_rainfall !== undefined && hoveredProvince.max_rainfall !== undefined ? (
                  <p className="text-base font-black tabular-nums text-white leading-tight">
                    {Math.round(hoveredProvince.rainfall)}{" "}
                    <span className="text-xs font-medium text-slate-400">mm</span>
                    <span className="block text-[9.5px] font-mono font-normal text-slate-400">
                      Range: {Math.round(hoveredProvince.min_rainfall)}–{Math.round(hoveredProvince.max_rainfall)} mm
                    </span>
                  </p>
                ) : (
                  <p className="text-base font-black tabular-nums text-white leading-tight">
                    {Math.round(hoveredProvince.rainfall)}{" "}
                    <span className="text-xs font-medium text-slate-400">{selectedMode === "realtime" ? "mm/hr" : "mm"}</span>
                  </p>
                )}
              </div>
            </div>

            {hoveredProvince.confidence && (
              <div className="bg-slate-900/50 px-2.5 py-1.5 rounded-lg border border-slate-800/80 text-[10px] font-mono flex flex-col gap-1">
                <div className="flex justify-between items-center text-slate-400">
                  <span>Confidence</span>
                  <span className={`px-1.5 py-0.5 rounded border text-[9px] font-bold tabular-nums leading-none ${getConfidenceBadgeClass(hoveredProvince.confidence)}`}>
                    {hoveredProvince.confidence} ({hoveredProvince.agreement}%)
                  </span>
                </div>
                {hoveredProvince.models && (
                  <div className="grid grid-cols-3 gap-1 text-[9px] border-t border-slate-800 pt-1">
                    {Object.entries(
                      activeHazard === "Wind" && hoveredProvince.wind_models
                        ? hoveredProvince.wind_models
                        : hoveredProvince.models
                    ).map(([modelKey, val]) => (
                      <div key={modelKey} className="flex flex-col">
                        <span className="text-slate-500 truncate">{shortenModelName(modelKey)}</span>
                        <span className="font-bold tabular-nums text-slate-200">
                          {Math.round(val)} {activeHazard === "Wind" ? "kph" : "mm"}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className={`px-2.5 py-1.5 rounded-lg border text-[10.5px] leading-snug flex flex-col gap-0.5 ${hoveredProvince.alert.style}`}>
              <div className="flex items-center gap-1.5 font-bold uppercase tracking-wider text-[9px]">
                <ShieldAlert className="w-3 h-3 shrink-0" />
                <span>{hoveredProvince.alert.title}</span>
              </div>
              <p className="opacity-90">{hoveredProvince.alert.text}</p>
            </div>
          </div>
        )}

        {/* ── DESKTOP DOCKED PROVINCE DETAIL INSPECTOR ── */}
        {resolvedSelectedProvince && (
          <div
            data-map-ui="true"
            onClick={(e) => e.stopPropagation()}
            className="hidden md:flex flex-col absolute bottom-3 left-3 z-30 w-[320px] lg:w-[340px] rounded-xl border border-slate-700/75 bg-[#070b14]/95 p-3.5 text-slate-200 shadow-[0_20px_50px_rgba(0,0,0,0.65)] backdrop-blur-xl"
          >
            {renderProvinceInspectorContent(resolvedSelectedProvince, { isMobile: false })}
          </div>
        )}
      </div>

      {/* ── COMPACT OPERATIONAL BULLETIN DESK SIDEBAR ── */}
      <aside
        className={`w-full min-h-0 bg-[#060a13]/98 backdrop-blur-xl border-t md:border-t-0 md:border-l border-slate-800/80 flex-col z-20 overflow-hidden shadow-[-12px_0_32px_rgba(0,0,0,0.55)] ${
          activeTab === "bulletin" ? "flex flex-1" : "hidden"
        } ${
          isSidebarOpen
            ? "md:flex md:h-full md:flex-none md:w-[345px] lg:w-[385px] xl:w-[405px]"
            : "md:hidden"
        }`}
      >
        {/* 1. Zero-Bloat Operational Header */}
        <header className="shrink-0 px-3.5 py-2.5 bg-gradient-to-r from-[#091220] to-[#060a13] border-b border-slate-800/80">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span
                className={`w-2 h-2 rounded-full shrink-0 animate-pulse ${
                  selectedMode === "realtime"
                    ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.85)]"
                    : activeHazard === "Wind"
                      ? "bg-fuchsia-400 shadow-[0_0_8px_rgba(232,121,249,0.85)]"
                      : "bg-sky-400 shadow-[0_0_8px_rgba(56,189,248,0.85)]"
                }`}
              />
              <h1 className="text-[13px] lg:text-sm font-black tracking-wide text-slate-50 truncate">
                {selectedMode === "realtime"
                  ? "Live GSMaP"
                  : activeHazard === "Wind"
                    ? "Wind Gust Advisory"
                    : "Rainfall Advisory"}
              </h1>
              <span className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-800 text-[9px] font-mono tabular-nums font-bold text-slate-300 shrink-0">
                {enrichedTierData.totalAffected} active
              </span>
            </div>

            <button
              type="button"
              onClick={() => setIsSidebarOpen(false)}
              className="hidden md:inline-flex items-center justify-center p-1 rounded-md text-slate-400 hover:text-white hover:bg-slate-800/80 transition-colors cursor-pointer shrink-0"
              title="Collapse Bulletin Desk"
              aria-label="Collapse Bulletin Desk"
            >
              <PanelRightClose className="w-4 h-4" />
            </button>
          </div>
          <p className="mt-1 text-[10px] font-mono tabular-nums text-slate-400 truncate">
            {compactValidityText}
          </p>
        </header>

        {/* 2. Tight Unified Control Deck + Data-Rich Timeline */}
        <div className="shrink-0 px-3 pt-2.5 pb-2 bg-[#070c17] border-b border-slate-800/80 flex flex-col gap-2">
          <div className="flex items-center gap-1.5">
            <div className="flex-1 grid grid-cols-2 gap-0.5 p-0.5 rounded-lg bg-slate-900/90 border border-slate-800/80">
              <button
                type="button"
                onClick={() => setSelectedMode("forecast")}
                className={`py-1.5 px-2 rounded-md text-[10px] font-bold tracking-wide transition-all cursor-pointer truncate ${
                  selectedMode === "forecast"
                    ? "bg-sky-500 text-white shadow-sm shadow-sky-500/25"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                5-Day Forecast
              </button>
              <button
                type="button"
                onClick={() => setSelectedMode("realtime")}
                className={`py-1.5 px-2 rounded-md text-[10px] font-bold tracking-wide transition-all cursor-pointer truncate ${
                  selectedMode === "realtime"
                    ? "bg-emerald-600 text-white shadow-sm shadow-emerald-600/25"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                Live GSMaP
              </button>
            </div>

            {selectedMode === "forecast" && (
              <div className="shrink-0 grid grid-cols-2 gap-0.5 p-0.5 rounded-lg bg-slate-900/90 border border-slate-800/80">
                <button
                  type="button"
                  onClick={() => setActiveHazard("Rainfall")}
                  className={`py-1.5 px-2 rounded-md text-[10px] font-bold flex items-center gap-1 transition-all cursor-pointer ${
                    activeHazard === "Rainfall"
                      ? "bg-sky-500/25 text-sky-300 border border-sky-500/40"
                      : "text-slate-400 hover:text-slate-200 border border-transparent"
                  }`}
                  title="Rainfall"
                >
                  <CloudRain className="w-3 h-3" />
                  <span>Rain</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveHazard("Wind")}
                  className={`py-1.5 px-2 rounded-md text-[10px] font-bold flex items-center gap-1 transition-all cursor-pointer ${
                    activeHazard === "Wind"
                      ? "bg-fuchsia-500/25 text-fuchsia-300 border border-fuchsia-500/40"
                      : "text-slate-400 hover:text-slate-200 border border-transparent"
                  }`}
                  title="Wind Gusts"
                >
                  <Wind className="w-3 h-3" />
                  <span>Wind</span>
                </button>
              </div>
            )}
          </div>

          {selectedMode === "forecast" ? (
            <div className="grid grid-cols-5 gap-1">
              {daySummaries.map((ds) => {
                const isSelected = selectedDay === ds.day;
                return (
                  <button
                    key={ds.day}
                    type="button"
                    onClick={() => {
                      setSelectedDay(ds.day);
                      setHoveredProvince(null);
                    }}
                    title={ds.peakProv ? `Day ${ds.day} (${ds.shortDate}) — Peak: ${ds.peakLabel} in ${ds.peakProv}` : `Day ${ds.day}`}
                    className={`relative overflow-hidden rounded-lg px-1 pt-1.5 pb-2 flex flex-col items-center border transition-all cursor-pointer ${
                      isSelected
                        ? "bg-slate-800/95 border-sky-400/80 shadow-md shadow-sky-950/50"
                        : "bg-slate-900/65 border-slate-800/80 hover:bg-slate-800/60 hover:border-slate-700"
                    }`}
                  >
                    <span className={`text-[9.5px] font-black leading-none ${isSelected ? "text-sky-300" : "text-slate-300"}`}>
                      D{ds.day}
                    </span>
                    <span className="text-[8.5px] text-slate-400 leading-none mt-1 truncate">
                      {ds.shortDate}
                    </span>
                    <span className={`text-[9.5px] font-mono tabular-nums font-bold leading-none mt-1 ${ds.peakVal > 0 ? "text-slate-100" : "text-slate-500"}`}>
                      {ds.peakLabel}
                    </span>
                    <span className="absolute bottom-0 left-0 right-0 h-[3px]" style={{ backgroundColor: ds.color }} />
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="grid grid-cols-5 gap-1 p-0.5 rounded-lg bg-slate-900/80 border border-slate-800/80">
              {(realtimeData?.frames || [
                { label: "Latest", offsetHours: 0 },
                { label: "1h ago", offsetHours: 1 },
                { label: "2h ago", offsetHours: 2 },
                { label: "3h ago", offsetHours: 3 },
                { label: "6h ago", offsetHours: 6 }
              ]).map((frame, idx) => {
                const shortLabel = frame.label?.split(" ")[0] || `${idx}h`;
                const isSelected = selectedRealtimeFrameIdx === idx;
                return (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => {
                      setSelectedRealtimeFrameIdx(idx);
                      setHoveredProvince(null);
                    }}
                    className={`py-1.5 rounded-md text-[10px] font-bold transition-all cursor-pointer ${
                      isSelected
                        ? "bg-emerald-500 text-slate-950 font-black shadow-sm"
                        : "text-slate-400 hover:text-slate-200 hover:bg-slate-800/60"
                    }`}
                  >
                    {shortLabel}
                  </button>
                );
              })}
            </div>
          )}

          {/* 3. Click-to-Filter Severity Pills */}
          <div className={`grid gap-1 ${isForecastRainMode ? "grid-cols-5" : "grid-cols-4"}`}>
            {activeTierDefs.map((tier) => {
              const count = enrichedTierData.counts[tier.key] || 0;
              const isFilterActive = selectedTierFilter === tier.key;
              return (
                <button
                  key={tier.key}
                  type="button"
                  onClick={() => setSelectedTierFilter((prev) => (prev === tier.key ? null : tier.key))}
                  title={`Filter by ${tier.label} (${tier.range})`}
                  className={`flex flex-col items-center justify-center rounded-md py-1 px-1 border transition-all cursor-pointer ${
                    isFilterActive
                      ? "ring-1 ring-white/90 scale-[1.02]"
                      : count === 0
                        ? "opacity-40 hover:opacity-75"
                        : "hover:brightness-110"
                  }`}
                  style={{
                    backgroundColor: isFilterActive ? `${tier.hex}38` : tier.pillBg,
                    borderColor: isFilterActive ? tier.hex : tier.pillBorder
                  }}
                >
                  <span className="text-xs font-mono tabular-nums font-black leading-none" style={{ color: tier.textHex }}>
                    {count}
                  </span>
                  <span className="text-[8px] font-bold uppercase tracking-wider mt-0.5 leading-none truncate max-w-full" style={{ color: tier.textHex }}>
                    {tier.pill}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* 4. View Switcher Bar */}
        <div className="shrink-0 px-3 py-2 bg-[#060a13] border-b border-slate-800/70 flex items-center justify-between gap-2">
          <div className="inline-flex items-center gap-0.5 p-0.5 rounded-md bg-slate-900/90 border border-slate-800/80">
            <button
              type="button"
              onClick={() => setBulletinView("tier")}
              className={`px-2 py-1 rounded text-[10px] font-bold flex items-center gap-1 transition-all cursor-pointer ${
                bulletinView === "tier" ? "bg-slate-700/90 text-white" : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <ListFilter className="w-3 h-3" />
              <span>By Tier</span>
            </button>
            <button
              type="button"
              onClick={() => setBulletinView("ranked")}
              className={`px-2 py-1 rounded text-[10px] font-bold flex items-center gap-1 transition-all cursor-pointer ${
                bulletinView === "ranked" ? "bg-slate-700/90 text-white" : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <BarChart3 className="w-3 h-3" />
              <span>Top Ranked</span>
            </button>
          </div>

          <div className="flex items-center gap-1.5 min-w-0">
            {selectedTierFilter && (
              <button
                type="button"
                onClick={() => setSelectedTierFilter(null)}
                className="px-2 py-1 rounded-md bg-slate-800/90 border border-slate-700 text-[9.5px] font-bold text-slate-200 hover:text-white flex items-center gap-1 cursor-pointer shrink-0"
              >
                <span>{activeTierDefs.find((t) => t.key === selectedTierFilter)?.pill}</span>
                <X className="w-2.5 h-2.5" />
              </button>
            )}
            {activeRegion !== "All" && (
              <button
                type="button"
                onClick={() => setActiveRegion("All")}
                className="px-2 py-1 rounded-md bg-sky-500/15 border border-sky-500/40 text-[9.5px] font-bold text-sky-300 hover:bg-sky-500/25 flex items-center gap-1 cursor-pointer shrink-0"
              >
                <span>{activeRegion}</span>
                <X className="w-2.5 h-2.5" />
              </button>
            )}
          </div>
        </div>

        {/* 5. Active-First Scrollable Province Feed + Inline Footer */}
        <div className="flex-1 min-h-0 overflow-y-auto px-3 py-2.5 space-y-2.5">
          {selectedTierFilter && (enrichedTierData.counts[selectedTierFilter] || 0) === 0 ? (
            <div className="p-4 rounded-xl bg-slate-900/50 border border-slate-800/80 text-center">
              <p className="text-xs font-semibold text-slate-300">
                No provinces in {activeTierDefs.find((t) => t.key === selectedTierFilter)?.label}
                {activeRegion !== "All" ? ` (${activeRegion})` : ""}.
              </p>
              <button
                type="button"
                onClick={() => setSelectedTierFilter(null)}
                className="mt-2 px-3 py-1.5 rounded-md bg-sky-500/20 border border-sky-500/40 text-[10px] font-bold text-sky-300 hover:bg-sky-500/30 cursor-pointer"
              >
                Show all active tiers
              </button>
            </div>
          ) : enrichedTierData.totalAffected === 0 ? (
            <div className="p-3.5 rounded-xl bg-emerald-950/30 border border-emerald-500/30 flex items-start gap-2.5">
              <ShieldCheck className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
              <div>
                <h3 className="text-xs font-bold text-emerald-300 uppercase tracking-wide">
                  All Clear — Fair Conditions
                </h3>
                <p className="text-[11px] text-slate-300 mt-0.5 leading-snug">
                  {activeRegion !== "All"
                    ? `No affected provinces in ${activeRegion} for this period.`
                    : isForecastRainMode
                      ? "No rainfall ≥ 2.5 mm forecast across the Philippines for this period."
                      : "No warning thresholds exceeded for this period."}
                </p>
              </div>
            </div>
          ) : bulletinView === "tier" ? (
            <>
              {(selectedTierFilter
                ? activeTiersList.filter((t) => t.key === selectedTierFilter)
                : activeTiersList
              ).map((tier) => {
                const items = enrichedTierData.byTier[tier.key] || [];
                return (
                  <section
                    key={tier.key}
                    className="rounded-xl overflow-hidden bg-slate-950/70 border border-slate-800/80"
                    style={{ borderTopWidth: "2px", borderTopColor: tier.hex }}
                  >
                    <div className="px-3 py-2 bg-slate-900/75 border-b border-slate-800/70 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: tier.hex }} />
                        <div className="min-w-0">
                          <span className="text-[11px] font-black uppercase tracking-wider text-slate-100">
                            {tier.label}
                          </span>
                          <span className="ml-1.5 text-[9.5px] font-mono text-slate-400">
                            {tier.range}
                          </span>
                        </div>
                      </div>
                      <span
                        className="px-1.5 py-0.5 rounded text-[9.5px] font-mono tabular-nums font-bold border shrink-0"
                        style={{ backgroundColor: tier.pillBg, borderColor: tier.pillBorder, color: tier.textHex }}
                      >
                        {items.length}
                      </span>
                    </div>

                    <div className="divide-y divide-slate-800/50">
                      {items.map((item) => {
                        const isSelected = selectedProvince?.name === item.name;
                        return (
                          <button
                            key={item.name}
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              selectProvinceByName(item.name);
                              if (window.innerWidth < 768) setActiveTab("map");
                            }}
                            className={`w-full px-3 py-1.5 flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
                              isSelected ? "bg-sky-500/20 text-white" : "hover:bg-slate-800/55 text-slate-200"
                            }`}
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: item.color }} />
                              <span className="text-xs font-semibold truncate">{item.name}</span>
                              <span className="text-[8.5px] font-mono text-slate-500 uppercase shrink-0 hidden sm:inline">
                                {item.regionCode}
                              </span>
                            </div>
                            <span className="text-xs font-mono tabular-nums font-bold shrink-0 text-slate-100">
                              {Math.round(item.val)}{" "}
                              <span className="text-[9px] font-normal text-slate-400">{valueUnit}</span>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </section>
                );
              })}

              {/* Single compact disclosure row for ALL 0-province inactive tiers */}
              {!selectedTierFilter && inactiveTiersList.length > 0 && (
                <div className="rounded-lg border border-slate-800/80 bg-slate-900/40 overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setShowInactiveTiers((prev) => !prev)}
                    className="w-full px-3 py-2 flex items-center justify-between text-[10.5px] font-semibold text-slate-400 hover:text-slate-200 hover:bg-slate-800/40 transition-colors cursor-pointer"
                  >
                    <span>
                      {inactiveTiersList.length} inactive {inactiveTiersList.length === 1 ? "tier" : "tiers"} (0 provinces) · View scale
                    </span>
                    {showInactiveTiers ? <ChevronUp className="w-3.5 h-3.5 shrink-0" /> : <ChevronDown className="w-3.5 h-3.5 shrink-0" />}
                  </button>
                  {showInactiveTiers && (
                    <div className="border-t border-slate-800/70 divide-y divide-slate-800/40">
                      {inactiveTiersList.map((tier) => (
                        <div key={tier.key} className="px-3 py-1.5 flex items-start gap-2 text-[10px]">
                          <span className="w-2 h-2 rounded-full mt-1 shrink-0 opacity-85" style={{ backgroundColor: tier.hex }} />
                          <div className="min-w-0">
                            <span className="font-bold text-slate-300">{tier.label}</span>
                            <span className="ml-1.5 font-mono text-slate-500">{tier.range}</span>
                            <p className="text-[9.5px] text-slate-500 leading-tight mt-0.5">{tier.desc}</p>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          ) : (
            <div className="rounded-xl overflow-hidden bg-slate-950/70 border border-slate-800/80 divide-y divide-slate-800/50">
              {(selectedTierFilter
                ? enrichedTierData.allAffected.filter((i) => i.cat === selectedTierFilter)
                : enrichedTierData.allAffected
              ).map((item, idx) => {
                const isSelected = selectedProvince?.name === item.name;
                const barPct = Math.max(4, Math.round((item.val / enrichedTierData.maxAffectedVal) * 100));
                return (
                  <button
                    key={item.name}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      selectProvinceByName(item.name);
                      if (window.innerWidth < 768) setActiveTab("map");
                    }}
                    className={`w-full px-3 py-2 flex flex-col gap-1 text-left transition-colors cursor-pointer ${
                      isSelected ? "bg-sky-500/20" : "hover:bg-slate-800/55"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="w-5 text-[10px] font-mono tabular-nums font-bold text-slate-500 shrink-0">
                          {idx + 1}.
                        </span>
                        <span className="text-xs font-semibold text-slate-100 truncate">{item.name}</span>
                        <span className="text-[8.5px] font-mono text-slate-500 uppercase shrink-0">
                          {item.regionCode}
                        </span>
                      </div>
                      <span className="text-xs font-mono tabular-nums font-bold text-slate-100 shrink-0">
                        {Math.round(item.val)}{" "}
                        <span className="text-[9px] font-normal text-slate-400">{valueUnit}</span>
                      </span>
                    </div>
                    <div className="pl-7">
                      <div className="h-1 w-full rounded-full bg-slate-900 overflow-hidden">
                        <div className="h-full rounded-full transition-all duration-300" style={{ width: `${barPct}%`, backgroundColor: item.color }} />
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {/* Inline Attribution Footer (scrolls naturally, steals 0 pinned height) */}
          {advisoryData && (
            <footer className="pt-3 mt-2 border-t border-slate-800/70 flex items-center gap-2.5 px-1 pb-2">
              <img src="/images/logo.png" alt="Logo" className="h-6 w-6 opacity-80 object-contain shrink-0" />
              <div className="min-w-0 text-[9.5px] text-slate-500 font-mono leading-snug">
                <div className="text-emerald-400/90 font-bold truncate">{advisoryData.title}</div>
                <div className="truncate">{advisoryData.system}</div>
              </div>
            </footer>
          )}
        </div>
      </aside>

      {/* ── MOBILE BOTTOM SHEET INSPECTOR (BACKDROP TAP-TO-CLOSE) ── */}
      {resolvedSelectedProvince && (
        <div
          className="fixed inset-0 z-[2100] md:hidden flex flex-col justify-end"
          role="dialog"
          aria-modal="true"
          aria-label={`${resolvedSelectedProvince.name} forecast details`}
        >
          <div
            className="absolute inset-0 bg-slate-950/60 backdrop-blur-[2px]"
            onClick={() => {
              setSelectedProvince(null);
              setHoveredProvince(null);
            }}
          />
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative z-10 max-h-[64dvh] overflow-y-auto overscroll-contain touch-pan-y bg-[#070b14]/98 border-t border-slate-700/80 rounded-t-2xl px-4 pt-2.5 pb-[max(1.5rem,env(safe-area-inset-bottom))] shadow-[0_-14px_40px_rgba(0,0,0,0.85)] backdrop-blur-xl"
          >
            <div className="w-10 h-1 rounded-full bg-slate-700 mx-auto mb-3" />
            {renderProvinceInspectorContent(resolvedSelectedProvince, { isMobile: true })}
          </div>
        </div>
      )}
    </div>
  );
};

export default WeatherAdvisory;
