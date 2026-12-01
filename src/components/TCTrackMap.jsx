// src/components/TCTrackMap.jsx
import React, {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useMemo,
  useCallback,
  useImperativeHandle,
  forwardRef,
} from "react";
import { createPortal } from "react-dom";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import html2canvas from "html2canvas";
import {
  Maximize2,
  Minimize2,
  RotateCcw,
  Layers,
  Route,
  Eye,
  EyeOff,
  Compass,
} from "lucide-react";

const getAssetUrl = (path) => {
  const base = import.meta.env.BASE_URL || "/";
  const cleanPath = path.startsWith("/") ? path.slice(1) : path;
  return `${base}${cleanPath}`;
};

// Philippine Area of Responsibility (PAR)
const PAR_POLYGON = [
  [5.0, 115.0],
  [15.0, 115.0],
  [21.0, 120.0],
  [25.0, 120.0],
  [25.0, 135.0],
  [5.0, 135.0],
  [5.0, 115.0],
];

const CATEGORY_LEGEND = [
  { code: "STY", label: "Super Typhoon", color: "#FF007F" },
  { code: "TY", label: "Typhoon", color: "#ef4444" },
  { code: "STS", label: "Severe TS", color: "#f97316" },
  { code: "TS", label: "Tropical Storm", color: "#eab308" },
  { code: "TD", label: "Trop. Depression", color: "#22c55e" },
  { code: "LPA", label: "LPA / Disturbance", color: "#38bdf8" },
];

export const getCategoryCode = (category, windKt = null, pressureHpa = null) => {
  if (category) {
    const c = category.toLowerCase();
    if (c.includes("super typhoon")) return "STY";
    if (c.includes("severe tropical storm")) return "STS";
    if (c.includes("tropical storm")) return "TS";
    if (c.includes("tropical depression")) return "TD";
    if (c.includes("typhoon")) return "TY";
    if (c.includes("low pressure")) return "LPA";
  }
  if (typeof windKt === "number" && !Number.isNaN(windKt)) {
    if (windKt >= 100) return "STY";
    if (windKt >= 64) return "TY";
    if (windKt >= 48) return "STS";
    if (windKt >= 34) return "TS";
    if (windKt >= 25) return "TD";
    return "LPA";
  }
  if (typeof pressureHpa === "number" && !Number.isNaN(pressureHpa)) {
    if (pressureHpa < 920) return "STY";
    if (pressureHpa <= 945) return "TY";
    if (pressureHpa <= 970) return "STS";
    if (pressureHpa <= 990) return "TS";
    if (pressureHpa <= 1005) return "TD";
  }
  return "LPA";
};

export const getBrandIconUrl = (code) =>
  getAssetUrl(`/assets/icons/pagasa/brand_${code}.png`);

export const getCategoryColor = (category, windKt = null, pressureHpa = null) => {
  const code = getCategoryCode(category, windKt, pressureHpa);
  return CATEGORY_LEGEND.find((c) => c.code === code)?.color || "#38bdf8";
};

function formatCoord(lat, lon) {
  const latDir = lat >= 0 ? "N" : "S";
  const lonDir = lon >= 0 ? "E" : "W";
  return `${Math.abs(lat).toFixed(1)}°${latDir}, ${Math.abs(lon).toFixed(1)}°${lonDir}`;
}

function formatUtcToPhst(utcStr) {
  if (!utcStr || typeof utcStr !== "string") return null;
  const m = utcStr.match(/^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})/);
  if (!m) return null;
  const dt = new Date(
    Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]))
  );
  if (Number.isNaN(dt.getTime())) return null;
  return (
    dt.toLocaleString("en-PH", {
      timeZone: "Asia/Manila",
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    }) + " PHST"
  );
}

function getMarkerSizeForZoom(zoom, code, isLatest = false) {
  const z = typeof zoom === "number" ? zoom : 5;
  let base;
  if (z <= 3) base = isLatest ? 16 : 11;
  else if (z === 4) base = isLatest ? 19 : 13;
  else if (z === 5) base = isLatest ? 22 : 16;
  else if (z === 6) base = isLatest ? 25 : 18;
  else base = isLatest ? 26 : 20;
  return code === "STY" ? base + 2 : base;
}

function createBrandDivIcon({ code, size, isLatest = false }) {
  const iconUrl = getBrandIconUrl(code);
  const ringStyle = isLatest
    ? "box-shadow:0 0 0 1.5px rgba(255,255,255,0.85), 0 0 10px rgba(250,204,21,0.5);border-radius:9999px;"
    : "";
  return L.divIcon({
    className: "tc-brand-marker",
    html: `<div style="width:${size}px;height:${size}px;max-width:${size}px;max-height:${size}px;display:flex;align-items:center;justify-content:center;${ringStyle}"><img src="${iconUrl}" width="${size}" height="${size}" alt="${code}" style="width:${size}px !important;height:${size}px !important;max-width:${size}px !important;max-height:${size}px !important;object-fit:contain;display:block;filter:drop-shadow(0 1px 4px rgba(0,0,0,0.7));" /></div>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
    popupAnchor: [0, -Math.round(size / 2) - 4],
  });
}

function buildFixPopupHtml({
  stormName,
  trackId,
  timeUtc,
  badge,
  lat,
  lon,
  windKt,
  windKmh,
  pressureHpa,
  movement,
  category,
  code,
  color,
}) {
  const iconUrl = getBrandIconUrl(code);
  const windStr =
    typeof windKt === "number"
      ? `${Math.round(windKt)} kt (${windKmh ?? Math.round(windKt * 1.852)} km/h)`
      : "N/A";
  const pressStr = typeof pressureHpa === "number" ? `${pressureHpa} hPa` : "N/A";
  const phstStr = formatUtcToPhst(timeUtc);

  return `
    <div style="padding:10px 12px;min-width:195px;max-width:min(255px,calc(100vw - 56px));font-family:Inter,system-ui,sans-serif;">
      <div style="display:flex;align-items:center;gap:8px;padding-right:20px;margin-bottom:7px;border-bottom:1px solid rgba(255,255,255,0.08);padding-bottom:7px;">
        <img src="${iconUrl}" alt="${code}" style="width:24px;height:24px;object-fit:contain;flex-shrink:0;" />
        <div style="min-width:0;flex:1;">
          <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
            <span style="font-weight:900;font-size:12px;color:#ffffff;letter-spacing:-0.01em;">${stormName || "System"}</span>
            ${badge ? `<span style="font-size:8.5px;font-weight:800;padding:1px 5px;border-radius:999px;background:${color}28;color:${color};border:1px solid ${color}55;">${badge}</span>` : ""}
          </div>
          <div style="font-size:9.5px;font-weight:700;color:${color};margin-top:1px;">${category || "Disturbance"}${trackId ? ` · ${trackId}` : ""}</div>
        </div>
      </div>

      <div style="display:grid;grid-template-columns:auto 1fr;gap:3px 8px;font-size:10.5px;line-height:1.4;">
        <span style="color:#94a3b8;font-weight:600;">Cycle</span>
        <span style="color:#f8fafc;font-weight:700;font-family:ui-monospace,monospace;text-align:right;white-space:nowrap;">${timeUtc ? `${timeUtc} UTC` : "N/A"}</span>
        ${phstStr ? `<span style="color:#94a3b8;font-weight:600;">Local</span><span style="color:#38bdf8;font-weight:700;text-align:right;white-space:nowrap;">${phstStr}</span>` : ""}
        <span style="color:#94a3b8;font-weight:600;">Position</span>
        <span style="color:#f8fafc;font-weight:700;font-family:ui-monospace,monospace;text-align:right;white-space:nowrap;">${formatCoord(lat, lon)}</span>
        <span style="color:#94a3b8;font-weight:600;">Winds</span>
        <span style="color:#f8fafc;font-weight:700;font-family:ui-monospace,monospace;text-align:right;">${windStr}</span>
        <span style="color:#94a3b8;font-weight:600;">Pressure</span>
        <span style="color:#f8fafc;font-weight:700;font-family:ui-monospace,monospace;text-align:right;">${pressStr}</span>
        ${movement ? `<span style="color:#94a3b8;font-weight:600;">Movement</span><span style="color:#e2e8f0;font-weight:600;text-align:right;">${movement}</span>` : ""}
      </div>
    </div>
  `;
}

function buildCompactTooltipHtml({ stormName, timeLabel, windKt, color }) {
  const windPart = typeof windKt === "number" ? ` · ${Math.round(windKt)} kt` : "";
  return `
    <div style="background:rgba(15,23,42,0.92);border:1px solid ${color}66;border-radius:8px;padding:4px 8px;color:#f8fafc;font-family:Inter,system-ui,sans-serif;font-size:10px;font-weight:700;white-space:nowrap;box-shadow:0 4px 12px rgba(0,0,0,0.45);">
      ${stormName || "TC"} · ${timeLabel}${windPart}
    </div>
  `;
}

const TCTrackMap = forwardRef(function TCTrackMap(
  {
    storms = [],
    selectedHistoryIndex = null,
    onSelectHistoryIndex = null,
    defaultShowForecast = false,
    allowForecastToggle = true,
    heightClass = "h-[23rem] sm:h-[27rem] md:h-[30rem] lg:h-[32rem]",
    reportTitle = "TROPICAL CYCLONE TRACK REPORT",
    selectedPoint = null,
    extraHeaderBadge = null,
    onFullscreenChange = null,
  },
  ref
) {
  const inlineMountRef = useRef(null);
  const exportWrapperRef = useRef(null);
  const mapElRef = useRef(null);
  const mapRef = useRef(null);
  const canvasRendererRef = useRef(null);
  const boundariesLayerRef = useRef(null);
  const provincesLayerRef = useRef(null);
  const trackLayerGroupRef = useRef(null);
  const brandMarkersRef = useRef([]);
  const lastFitKeyRef = useRef("");
  const onSelectHistoryIndexRef = useRef(onSelectHistoryIndex);
  onSelectHistoryIndexRef.current = onSelectHistoryIndex;
  const lastMapClickIdxRef = useRef(null);

  const portalHost = useMemo(() => {
    const el = document.createElement("div");
    el.className = "relative w-full flex flex-col";
    return el;
  }, []);

  const [mapReady, setMapReady] = useState(false);
  const [mapZoom, setMapZoom] = useState(4);
  const [showProvinces, setShowProvinces] = useState(true);
  const [showForecast, setShowForecast] = useState(defaultShowForecast);
  const [showLegend, setShowLegend] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isExporting, setIsExporting] = useState(false);

  const hasAnyForecast = useMemo(
    () => storms.some((s) => Array.isArray(s?.forecast?.track) && s.forecast.track.length > 0),
    [storms]
  );

  // Sync defaultShowForecast prop changes (e.g. mode changes)
  useEffect(() => {
    setShowForecast(defaultShowForecast);
  }, [defaultShowForecast]);

  useEffect(() => {
    onFullscreenChange?.(isFullscreen);
  }, [isFullscreen, onFullscreenChange]);

  // Compute Leaflet bounds encompassing active storms (and forecast/cone if enabled)
  const computeStormBounds = useCallback(() => {
    const pts = [];
    for (const storm of storms) {
      if (!storm) continue;
      for (const pt of storm.history || []) {
        if (typeof pt.lat === "number" && typeof pt.lon === "number") {
          pts.push([pt.lat, pt.lon]);
        }
      }
      if (showForecast && storm.forecast) {
        for (const fpt of storm.forecast.track || []) {
          if (typeof fpt.lat === "number" && typeof fpt.lon === "number") {
            pts.push([fpt.lat, fpt.lon]);
          }
        }
        for (const cpt of storm.forecast.cone || []) {
          if (Array.isArray(cpt) && cpt.length >= 2) {
            pts.push([cpt[0], cpt[1]]);
          }
        }
      }
    }
    if (pts.length === 0) return null;
    return L.latLngBounds(pts);
  }, [storms, showForecast]);

  const fitToStorms = useCallback(
    (animate = true) => {
      const map = mapRef.current;
      if (!map) return;
      const bounds = computeStormBounds();
      if (bounds && bounds.isValid()) {
        map.fitBounds(bounds, {
          padding: [48, 48],
          maxZoom: 7,
          animate,
        });
      } else {
        map.setView([16, 128], 4, { animate });
      }
    },
    [computeStormBounds]
  );

  // Initialize Leaflet map once
  useEffect(() => {
    if (mapRef.current || !mapElRef.current) return;

    const canvasRenderer = L.canvas({ padding: 0.5 });
    canvasRendererRef.current = canvasRenderer;

    const map = L.map(mapElRef.current, {
      zoomControl: false,
      worldCopyJump: false,
      maxBounds: [
        [-85, -180],
        [85, 180],
      ],
      maxBoundsViscosity: 1.0,
      minZoom: 3,
      maxZoom: 12,
      preferCanvas: true,
      renderer: canvasRenderer,
    }).setView([16, 128], 4);

    L.control.zoom({ position: "bottomright" }).addTo(map);

    L.tileLayer(
      "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}",
      {
        attribution: "Tiles &copy; Esri",
        maxZoom: 16,
        noWrap: true,
        crossOrigin: true,
      }
    ).addTo(map);

    const boundariesPane = map.createPane("boundariesPane");
    boundariesPane.style.zIndex = "420";
    boundariesPane.style.pointerEvents = "none";
    const boundariesRenderer = L.canvas({ pane: "boundariesPane", padding: 0.5 });

    const trackPane = map.createPane("trackPane");
    trackPane.style.zIndex = "450";
    trackPane.style.pointerEvents = "none";

    const handleZoomEnd = () => {
      setMapZoom(map.getZoom());
    };
    map.on("zoomend", handleZoomEnd);

    const parLayer = L.polyline(PAR_POLYGON, {
      pane: "boundariesPane",
      renderer: boundariesRenderer,
      color: "#f97316",
      weight: 2.2,
      opacity: 0.9,
      interactive: false,
    }).addTo(map);

    boundariesLayerRef.current = parLayer;
    trackLayerGroupRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    const provincesController = new AbortController();
    fetch(getAssetUrl("/data/ph_provinces.json"), {
      signal: provincesController.signal,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((geo) => {
        if (!geo || provincesController.signal.aborted || !mapRef.current) return;
        const provLayer = L.geoJSON(geo, {
          pane: "boundariesPane",
          renderer: boundariesRenderer,
          interactive: false,
          style: {
            color: "rgba(255, 255, 255, 0.38)",
            weight: 0.8,
            opacity: 1,
            fillOpacity: 0,
          },
        });
        provincesLayerRef.current = provLayer;
        provLayer.addTo(mapRef.current);
      })
      .catch((err) => {
        if (err?.name !== "AbortError") {
          console.warn("Could not load ph_provinces.json:", err);
        }
      });

    const raf = requestAnimationFrame(() => {
      map.invalidateSize({ animate: false });
      setMapReady(true);
    });

    return () => {
      map.off("zoomend", handleZoomEnd);
      provincesController.abort();
      cancelAnimationFrame(raf);
      map.remove();
      mapRef.current = null;
      canvasRendererRef.current = null;
      boundariesLayerRef.current = null;
      provincesLayerRef.current = null;
      trackLayerGroupRef.current = null;
      setMapReady(false);
    };
  }, []);

  // Toggle Philippine provinces layer
  useEffect(() => {
    const map = mapRef.current;
    const provLayer = provincesLayerRef.current;
    if (!map || !provLayer) return;
    if (showProvinces && !map.hasLayer(provLayer)) {
      provLayer.addTo(map);
    } else if (!showProvinces && map.hasLayer(provLayer)) {
      map.removeLayer(provLayer);
    }
  }, [showProvinces, mapReady]);

  // Move persistent portal host between inline slot and document.body so fullscreen
  // escapes parent backdrop-filter / z-index stacking contexts without remounting Leaflet.
  useLayoutEffect(() => {
    if (isFullscreen) {
      portalHost.className =
        "fixed inset-0 h-[100dvh] z-[9999] bg-slate-950/95 backdrop-blur-md p-2 sm:p-4 md:p-6 flex flex-col";
      document.body.appendChild(portalHost);
      document.body.style.overflow = "hidden";
    } else {
      portalHost.className = "relative w-full flex flex-col";
      if (inlineMountRef.current && portalHost.parentNode !== inlineMountRef.current) {
        inlineMountRef.current.appendChild(portalHost);
      }
      document.body.style.overflow = "";
    }

    const map = mapRef.current;
    if (map) {
      map.invalidateSize({ animate: false });
      requestAnimationFrame(() => map.invalidateSize({ animate: false }));
    }
  }, [isFullscreen, portalHost]);

  useEffect(() => {
    return () => {
      document.body.style.overflow = "";
      portalHost.remove();
    };
  }, [portalHost]);

  // Invalidate map size after layout transitions settle
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const t = setTimeout(() => {
      map.invalidateSize({ animate: false });
    }, 80);
    return () => clearTimeout(t);
  }, [isFullscreen, mapReady]);

  // Close fullscreen on Escape
  useEffect(() => {
    if (!isFullscreen) return;
    const onKey = (e) => {
      if (e.key === "Escape") setIsFullscreen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isFullscreen]);

  // Render storm tracks, markers, forecast tracks, and uncertainty cones
  useEffect(() => {
    const map = mapRef.current;
    const group = trackLayerGroupRef.current;
    if (!map || !group || !mapReady) return;

    group.clearLayers();
    brandMarkersRef.current = [];
    const currentZoom = map.getZoom();
    const trackRenderer = L.canvas({ pane: "trackPane", padding: 0.5 });
    const isSingleStorm = storms.length === 1;

    for (const storm of storms) {
      if (!storm) continue;
      const history = Array.isArray(storm.history) ? storm.history : [];
      const forecast = storm.forecast;

      // 1. Forecast cone + track (rendered underneath history points so latest point stays on top)
      if (showForecast && forecast && Array.isArray(forecast.track) && forecast.track.length > 0) {
        if (Array.isArray(forecast.cone) && forecast.cone.length >= 3) {
          L.polygon(forecast.cone, {
            pane: "trackPane",
            renderer: trackRenderer,
            color: "#e2e8f0",
            weight: 1.5,
            dashArray: "5 5",
            opacity: 0.65,
            fillColor: "#ffffff",
            fillOpacity: 0.12,
            interactive: false,
          }).addTo(group);
        }

        const forecastLatLngs = forecast.track
          .filter((pt) => typeof pt.lat === "number" && typeof pt.lon === "number")
          .map((pt) => [pt.lat, pt.lon]);

        if (forecastLatLngs.length >= 2) {
          L.polyline(forecastLatLngs, {
            pane: "trackPane",
            renderer: trackRenderer,
            color: "#22d3ee",
            weight: 2.5,
            dashArray: "6 5",
            opacity: 0.9,
            interactive: false,
          }).addTo(group);
        }

        forecast.track.forEach((fpt, fIdx) => {
          if (typeof fpt.lat !== "number" || typeof fpt.lon !== "number") return;
          const code = getCategoryCode(fpt.category, fpt.wind_kt, fpt.pressure_hpa);
          const color = getCategoryColor(fpt.category, fpt.wind_kt, fpt.pressure_hpa);
          const isZero = fIdx === 0;
          const size = getMarkerSizeForZoom(currentZoom, code, isZero);
          const leadBadge = `+${fpt.lead_time_hours}h`;

          const marker = L.marker([fpt.lat, fpt.lon], {
            interactive: true,
            zIndexOffset: isZero ? 120 : fIdx,
            icon: createBrandDivIcon({ code, size, isLatest: false }),
          }).addTo(group);
          brandMarkersRef.current.push({ marker, code, isLatest: isZero });

          marker.bindTooltip(
            buildCompactTooltipHtml({
              stormName: storm.storm_name,
              timeLabel: leadBadge,
              windKt: fpt.wind_kt,
              color,
            }),
            { className: "radar-tooltip", direction: "top", offset: [0, -Math.round(size / 2)] }
          );

          marker.bindPopup(
            buildFixPopupHtml({
              stormName: storm.storm_name,
              trackId: storm.track_id,
              timeUtc: fpt.valid_time ? `${fpt.valid_time} (${leadBadge})` : leadBadge,
              badge: "FORECAST",
              lat: fpt.lat,
              lon: fpt.lon,
              windKt: fpt.wind_kt,
              windKmh: fpt.wind_kmh,
              pressureHpa: fpt.pressure_hpa,
              category: fpt.category,
              code,
              color,
            }),
            {
              className: "tc-brand-popup",
              closeButton: true,
              maxWidth: 260,
              autoPan: true,
              autoPanPaddingTopLeft: L.point(12, 54),
              autoPanPaddingBottomRight: L.point(12, 16),
            }
          );

          // Compact lead-time pills on key 24h intervals
          const lead = fpt.lead_time_hours;
          const isKeyLead =
            lead > 0 &&
            (lead % 24 === 0 || fIdx === forecast.track.length - 1);
          if (isKeyLead) {
            L.marker([fpt.lat, fpt.lon], {
              pane: "trackPane",
              interactive: false,
              icon: L.divIcon({
                className: "",
                html: `<div style="transform:translate(12px,-15px);display:inline-block;padding:1px 5px;border-radius:6px;background:rgba(15,23,42,0.88);border:1px solid ${color}88;color:#f8fafc;font-size:9px;font-weight:800;font-family:ui-monospace,monospace;white-space:nowrap;pointer-events:none;">+${lead}h</div>`,
                iconSize: [0, 0],
              }),
            }).addTo(group);
          }
        });
      }

      // 2. Past / Initialization History Track
      const histLatLngs = history
        .filter((pt) => typeof pt.lat === "number" && typeof pt.lon === "number")
        .map((pt) => [pt.lat, pt.lon]);

      if (histLatLngs.length >= 2) {
        L.polyline(histLatLngs, {
          pane: "trackPane",
          renderer: trackRenderer,
          color: showForecast ? "#94a3b8" : "#e2e8f0",
          weight: showForecast ? 2 : 2.5,
          dashArray: showForecast ? "4 4" : undefined,
          opacity: showForecast ? 0.8 : 0.9,
          interactive: false,
        }).addTo(group);
      }

      history.forEach((pt, idx) => {
        if (typeof pt.lat !== "number" || typeof pt.lon !== "number") return;
        const isLatest = idx === history.length - 1;
        const code = getCategoryCode(pt.category, pt.wind_kt, pt.pressure_hpa);
        const color = getCategoryColor(pt.category, pt.wind_kt, pt.pressure_hpa);
        const size = getMarkerSizeForZoom(currentZoom, code, isLatest);

        const marker = L.marker([pt.lat, pt.lon], {
          interactive: true,
          zIndexOffset: isLatest ? 300 : idx,
          icon: createBrandDivIcon({ code, size, isLatest }),
        }).addTo(group);
        brandMarkersRef.current.push({ marker, code, isLatest });

        marker.bindTooltip(
          buildCompactTooltipHtml({
            stormName: storm.storm_name,
            timeLabel: `${pt.cycle} UTC`,
            windKt: pt.wind_kt,
            color,
          }),
          { className: "radar-tooltip", direction: "top", offset: [0, -Math.round(size / 2)] }
        );

        marker.bindPopup(
          buildFixPopupHtml({
            stormName: storm.storm_name,
            trackId: storm.track_id,
            timeUtc: pt.cycle,
            badge: isLatest ? "LATEST" : `CYCLE #${idx + 1}`,
            lat: pt.lat,
            lon: pt.lon,
            windKt: pt.wind_kt,
            windKmh: pt.wind_kmh,
            pressureHpa: pt.pressure_hpa,
            movement: isLatest ? storm.latest?.movement : null,
            category: pt.category,
            code,
            color,
          }),
          { className: "tc-brand-popup", closeButton: true, maxWidth: 290 }
        );

        marker.on("click", () => {
          if (isSingleStorm && onSelectHistoryIndexRef.current) {
            lastMapClickIdxRef.current = idx;
            onSelectHistoryIndexRef.current(idx);
          }
        });

        // Storm callout badge on latest point
        if (isLatest) {
          L.marker([pt.lat, pt.lon], {
            pane: "trackPane",
            interactive: false,
            icon: L.divIcon({
              className: "",
              html: `<div style="transform:translate(16px,-22px);display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:8px;background:rgba(15,23,42,0.92);border:1px solid ${color};color:#ffffff;font-size:10px;font-weight:800;white-space:nowrap;box-shadow:0 4px 12px rgba(0,0,0,0.45);pointer-events:none;"><span style="width:6px;height:6px;border-radius:50%;background:${color};display:inline-block;"></span>${storm.storm_name}${pt.wind_kt ? ` · ${Math.round(pt.wind_kt)}kt` : ""}</div>`,
              iconSize: [0, 0],
            }),
          }).addTo(group);
        }
      });
    }

    // Auto-fit once per storm set / forecast visibility change
    const fitKey = `${storms.map((s) => `${s?.track_id}:${s?.history?.length || 0}`).join("|")}|f:${showForecast}`;
    if (lastFitKeyRef.current !== fitKey) {
      lastFitKeyRef.current = fitKey;
      fitToStorms(false);
    }
  }, [storms, showForecast, mapReady, fitToStorms]);

  // Rescale brand marker icons smoothly in-place on zoom changes (keeps open popups open)
  useEffect(() => {
    if (!mapReady) return;
    for (const entry of brandMarkersRef.current) {
      const size = getMarkerSizeForZoom(mapZoom, entry.code, entry.isLatest);
      entry.marker.setIcon(
        createBrandDivIcon({ code: entry.code, size, isLatest: entry.isLatest })
      );
      const tip = entry.marker.getTooltip();
      if (tip) {
        tip.options.offset = [0, -Math.round(size / 2)];
      }
    }
  }, [mapZoom, mapReady]);

  // Smooth pan only when selected point changes from outside the map (e.g. Jump to Latest)
  const prevSelectionRef = useRef({ trackId: null, idx: null });
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || storms.length !== 1) return;
    const storm = storms[0];
    if (!storm) return;

    const trackChanged = prevSelectionRef.current.trackId !== storm.track_id;
    const idxChanged = prevSelectionRef.current.idx !== selectedHistoryIndex;
    prevSelectionRef.current = { trackId: storm.track_id, idx: selectedHistoryIndex };

    if (lastMapClickIdxRef.current === selectedHistoryIndex) {
      lastMapClickIdxRef.current = null;
      return;
    }

    if (trackChanged || !idxChanged || selectedHistoryIndex === null) return;
    const pt = storm.history?.[selectedHistoryIndex];
    if (pt && typeof pt.lat === "number" && typeof pt.lon === "number") {
      map.panTo([pt.lat, pt.lon], { animate: true, duration: 0.45 });
    }
  }, [storms, selectedHistoryIndex, mapReady]);

  // Export clean high-res PNG snapshot using html2canvas
  const exportPng = useCallback(
    async (filename = "tc_positions_map.png") => {
      if (!exportWrapperRef.current || isExporting) return;
      setIsExporting(true);
      try {
        const dpr = Math.min(2.5, window.devicePixelRatio || 2);
        const canvas = await html2canvas(exportWrapperRef.current, {
          useCORS: true,
          allowTaint: false,
          scale: dpr,
          backgroundColor: "#020617",
          logging: false,
          ignoreElements: (node) =>
            node.classList &&
            (node.classList.contains("leaflet-control-container") ||
              node.classList.contains("no-export")),
        });

        const ctx = canvas.getContext("2d");
        ctx.resetTransform();
        const fontSize = Math.max(14, Math.min(26, canvas.width * 0.015));
        ctx.font = `800 ${fontSize}px Inter, system-ui, sans-serif`;
        ctx.textAlign = "right";
        ctx.textBaseline = "bottom";
        const padX = Math.max(14, canvas.width * 0.015);
        const padY = Math.max(12, canvas.height * 0.015);
        ctx.lineWidth = Math.max(2, fontSize * 0.14);
        ctx.strokeStyle = "rgba(2, 6, 23, 0.92)";
        ctx.strokeText("Philippine Typhoon/Weather", canvas.width - padX, canvas.height - padY);
        ctx.fillStyle = "rgba(226, 232, 240, 0.85)";
        ctx.fillText("Philippine Typhoon/Weather", canvas.width - padX, canvas.height - padY);

        await new Promise((resolve) => {
          canvas.toBlob((blob) => {
            if (blob) {
              const url = URL.createObjectURL(blob);
              const a = document.createElement("a");
              a.href = url;
              a.download = filename;
              a.click();
              setTimeout(() => URL.revokeObjectURL(url), 1000);
            }
            resolve();
          }, "image/png");
        });
      } catch (err) {
        console.error("Failed to export map PNG:", err);
      } finally {
        setIsExporting(false);
      }
    },
    [isExporting]
  );

  useImperativeHandle(
    ref,
    () => ({
      exportPng,
      fitToStorms,
      isExporting,
    }),
    [exportPng, fitToStorms, isExporting]
  );

  const primaryStorm = storms[0];
  const displayMeta = selectedPoint || primaryStorm?.latest;

  const mapCardJsx = (
    <div
      ref={exportWrapperRef}
      className={`relative w-full bg-slate-950 border border-white/10 rounded-2xl overflow-hidden shadow-inner flex flex-col ${
        isFullscreen ? "flex-1 min-h-0" : heightClass
      }`}
    >
        {/* Top Compact Report Banner (visible in UI and included in PNG exports) */}
        {primaryStorm && displayMeta && (
          <div className="bg-slate-900/95 border-b border-white/10 px-2.5 sm:px-3.5 py-1.5 sm:py-2 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 sm:gap-2 text-[10px] sm:text-[11px] z-20 shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <span
                className="w-2.5 h-2.5 rounded-full shrink-0"
                style={{
                  backgroundColor: getCategoryColor(
                    displayMeta.category,
                    displayMeta.wind_kt,
                    displayMeta.pressure_hpa
                  ),
                }}
              />
              <span className="font-black text-white tracking-wide truncate">
                {storms.length > 1
                  ? `${reportTitle} (${storms.length} SYSTEMS)`
                  : `${primaryStorm.storm_name} · ${reportTitle}`}
              </span>
              {extraHeaderBadge}
            </div>

            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono text-[10px] text-slate-300">
              {storms.length === 1 ? (
                <>
                  <span className="whitespace-nowrap">
                    {formatCoord(displayMeta.lat, displayMeta.lon)}
                  </span>
                  <span className="whitespace-nowrap">
                    {typeof displayMeta.wind_kt === "number"
                      ? `${Math.round(displayMeta.wind_kt)} kt (${displayMeta.wind_kmh ?? Math.round(displayMeta.wind_kt * 1.852)} km/h)`
                      : "N/A"}
                  </span>
                  <span className="whitespace-nowrap">
                    {typeof displayMeta.pressure_hpa === "number"
                      ? `${displayMeta.pressure_hpa} hPa`
                      : "N/A"}
                  </span>
                  <span className="text-cyan-300 whitespace-nowrap hidden md:inline">
                    {(displayMeta.cycle || displayMeta.init_time || "")} UTC
                  </span>
                </>
              ) : (
                <span className="truncate">
                  {storms.map((s) => s.storm_name).join(" • ")}
                </span>
              )}
            </div>
          </div>
        )}

        {/* Map Container */}
        <div className="relative flex-1 min-h-0 w-full">
          <div ref={mapElRef} className="w-full h-full bg-slate-950 z-0" />

          {/* Floating Interactive Controls (kept below popupPane 700 so open popups stay unobstructed) */}
          <div className="no-export absolute top-2.5 right-2.5 z-[680] flex flex-wrap items-center gap-1.5 justify-end max-w-[calc(100%-20px)]">
            {allowForecastToggle && hasAnyForecast && (
              <button
                type="button"
                onClick={() => setShowForecast((v) => !v)}
                className={`min-h-[34px] sm:min-h-0 px-2.5 py-1.5 rounded-xl text-[10px] font-black tracking-wide border transition-all shadow-lg cursor-pointer flex items-center gap-1.5 backdrop-blur-md ${
                  showForecast
                    ? "bg-cyan-500/20 text-cyan-300 border-cyan-400/50"
                    : "bg-slate-900/90 text-slate-300 border-white/10 hover:border-slate-500"
                }`}
                title="Toggle Forecast Track & Uncertainty Cone"
              >
                <Route className="w-3.5 h-3.5" />
                <span>{showForecast ? "Forecast: ON" : "Forecast"}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setShowProvinces((v) => !v)}
              className={`min-h-[34px] min-w-[34px] sm:min-h-0 sm:min-w-0 px-2 sm:px-2.5 py-1.5 rounded-xl text-[10px] font-black tracking-wide border transition-all shadow-lg cursor-pointer flex items-center justify-center gap-1.5 backdrop-blur-md ${
                showProvinces
                  ? "bg-slate-800/90 text-white border-white/20"
                  : "bg-slate-900/90 text-slate-400 border-white/10 hover:text-white"
              }`}
              title="Toggle Philippine Provincial Borders"
            >
              <Layers className="w-3.5 h-3.5 text-cyan-400" />
              <span className="hidden sm:inline">Provinces</span>
            </button>

            <button
              type="button"
              onClick={() => fitToStorms(true)}
              className="min-h-[34px] min-w-[34px] sm:min-h-0 sm:min-w-0 p-2 sm:p-1.5 rounded-xl bg-slate-900/90 hover:bg-slate-800 text-slate-200 border border-white/10 hover:border-slate-500 transition-all shadow-lg cursor-pointer backdrop-blur-md flex items-center justify-center"
              title="Fit Storm Track"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={() => setShowLegend((v) => !v)}
              className="min-h-[34px] min-w-[34px] sm:min-h-0 sm:min-w-0 p-2 sm:p-1.5 rounded-xl bg-slate-900/90 hover:bg-slate-800 text-slate-200 border border-white/10 hover:border-slate-500 transition-all shadow-lg cursor-pointer backdrop-blur-md flex items-center justify-center"
              title={showLegend ? "Hide Legend" : "Show Legend"}
            >
              {showLegend ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
            </button>

            <button
              type="button"
              onClick={() => setIsFullscreen((v) => !v)}
              className="min-h-[34px] min-w-[34px] sm:min-h-0 sm:min-w-0 p-2 sm:p-1.5 rounded-xl bg-slate-900/90 hover:bg-slate-800 text-slate-200 border border-white/10 hover:border-slate-500 transition-all shadow-lg cursor-pointer backdrop-blur-md flex items-center justify-center"
              title={isFullscreen ? "Exit Fullscreen (ESC)" : "Fullscreen Map"}
            >
              {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            </button>
          </div>

          {/* Selected Timeline Point Indicator Pill */}
          {storms.length === 1 && selectedPoint && (
            <div className="no-export absolute top-2.5 left-2.5 z-[670] hidden md:flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-900/90 border border-cyan-500/30 text-[10px] font-bold text-slate-200 shadow-lg backdrop-blur-md pointer-events-none">
              <Compass className="w-3.5 h-3.5 text-cyan-400" />
              <span>Focused: {selectedPoint.cycle} UTC</span>
            </div>
          )}
        </div>

        {/* Compact Bottom Legend Bar (outside map canvas so it never obscures mobile popups or controls) */}
        {showLegend && (
          <div className="bg-slate-900/95 border-t border-white/10 px-2.5 sm:px-3.5 py-2 shrink-0">
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-x-3 gap-y-1.5 text-[9.5px] sm:text-[10px] font-bold text-slate-300">
              {CATEGORY_LEGEND.map((item) => (
                <div key={item.label} className="flex items-center gap-1.5 min-w-0">
                  <img
                    src={getBrandIconUrl(item.code)}
                    alt={item.code}
                    className="w-3.5 h-3.5 object-contain shrink-0"
                  />
                  <span className="truncate">{item.label}</span>
                </div>
              ))}
              <div className="flex items-center gap-1.5">
                <span className="w-3 border-t-2 border-solid border-orange-500 shrink-0" />
                <span className="truncate">PAR Boundary</span>
              </div>
              {showForecast && hasAnyForecast && (
                <div className="flex items-center gap-1.5">
                  <span className="w-3 border-t-2 border-dashed border-cyan-400 shrink-0" />
                  <span className="truncate">Forecast / Cone</span>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
  );

  return (
    <>
      <div ref={inlineMountRef} className="relative w-full" />
      {createPortal(mapCardJsx, portalHost)}
    </>
  );
});

export default TCTrackMap;
