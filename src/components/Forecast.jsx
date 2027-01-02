// src/components/Forecast.jsx
import React, { useEffect, useState, useMemo, useRef, useCallback } from "react";
import {
  Layers,
  Map,
  Info,
  Grid,
  Activity,
  Calendar,
  Download,
  GitBranch,
  Database,
} from "lucide-react";
import TCTrackMap from "./TCTrackMap";
import InteractiveTracksViewer from "./forecast/InteractiveTracksViewer";
import ComparisonGrid from "./forecast/ComparisonGrid";
import { loadCyclesManifest } from "../utils/forecastDataStore.js";
import { getAssetUrl, getDatasetConfig, parseUtcInitDate } from "../utils/spaghettiConfig.js";
import {
  FORECAST_MODEL_TO_DATASET,
  formatCycleBadge,
  formatUtcCompact,
  formatPhtTime,
} from "../utils/forecastTracksCanvas.js";

const MODEL_INFO = {
  fnv3_base: {
    name: "GDM WNCP2",
    desc: "Google DeepMind FuXi-Nazca V3 core meteorological forecasting model ensemble (WNCP2).",
    type: "Machine Learning (ML)",
    shortType: "ML",
    resolution: "High Resolution / 50-Member Ensemble",
  },
  fnv3p1: {
    name: "GDM WNCP1",
    desc: "Earlier version of Google's AI cyclone model with an upgraded tracker. Operational Sept 2025 - May 2026.",
    type: "Machine Learning (ML)",
    shortType: "ML",
    resolution: "High Resolution / 50-Member Ensemble",
  },
  wnv3: {
    name: "GDM WNCv3",
    desc: "Google DeepMind WeatherNext Cyclone V3 (WNCv3) high-resolution operational track forecasting ensemble.",
    type: "Machine Learning (ML)",
    shortType: "ML",
    resolution: "High Resolution / 64-Member Ensemble",
  },
  fnv3_large: {
    name: "WNC 1000",
    desc: "DeepMind WeatherNext 1,000-member track ensemble providing enhanced dispersion paths.",
    type: "AI Ensemble Deep-Learning",
    shortType: "AI",
    resolution: "Medium Span / 1,000-Member Dispersion",
  },
  ifs: {
    name: "ECMWF IFS",
    desc: "European Centre for Medium-Range Weather Forecasts Integrated Forecasting System.",
    type: "Physical Hydrodynamic Ensemble",
    shortType: "PHYSICS",
    resolution: "Global Standard / 51-Member Ensemble",
  },
  aifs: {
    name: "ECMWF AIFS",
    desc: "ECMWF's newly integrated Artificial Intelligence hybrid track forecasting engine.",
    type: "AI-Physics Hybrid Model",
    shortType: "HYBRID",
    resolution: "Enhanced Track Accuracy / 52-Member Ensemble",
  },
  aigefs: {
    name: "AI-GEFS",
    desc: "NOAA's Global Ensemble Forecast System tracks parsed and plotted through machine learning.",
    type: "Machine Learning Ensemble",
    shortType: "ML",
    resolution: "Global Coverage / 31-Member Ensemble",
  },
};

const MODEL_KEYS = Object.keys(MODEL_INFO);

const Forecast = () => {
  const [selectedModel, setSelectedModel] = useState("fnv3_base");
  const [compareMode, setCompareMode] = useState(false);
  const [viewMode, setViewMode] = useState("interactive"); // "interactive" | "forecast_track"
  const [activeModelTab, setActiveModelTab] = useState("characteristics");

  // Shared synchronized state across Single Model & Live Comparison Grid
  const [basinKey, setBasinKey] = useState("wp");
  const [horizon, setHorizon] = useState("15day"); // "5day" | "15day"
  const [leadHour, setLeadHour] = useState(360);
  const [showPar, setShowPar] = useState(true);
  const [showMean, setShowMean] = useState(true);
  const [usePht, setUsePht] = useState(true);

  // Manifest-driven archived cycles (for fnv3_base & fnv3_large)
  const [cyclesManifest, setCyclesManifest] = useState(null);
  const [selectedCycle, setSelectedCycle] = useState(null);
  const [interactiveMeta, setInteractiveMeta] = useState(null);

  // Active TC Forecast Track mode (JSON-backed via TCTrackMap)
  const [stormsIndex, setStormsIndex] = useState([]);
  const [selectedStormId, setSelectedStormId] = useState("latest");
  const [forecastStormsData, setForecastStormsData] = useState([]);
  const [forecastTrackLoading, setForecastTrackLoading] = useState(false);
  const [isExportingForecastMap, setIsExportingForecastMap] = useState(false);
  const forecastMapRef = useRef(null);

  const showForecastTrack = viewMode === "forecast_track" && !compareMode;

  useEffect(() => {
    loadCyclesManifest()
      .then((manifest) => setCyclesManifest(manifest))
      .catch(() => {});
  }, []);

  useEffect(() => {
    fetch(getAssetUrl(`/data/tc_storms_index.json?t=${Date.now()}`))
      .then((res) => (res.ok ? res.json() : []))
      .then((json) => setStormsIndex((json || []).filter((s) => s.active)))
      .catch(() => {});
  }, []);

  const datasetId = FORECAST_MODEL_TO_DATASET[selectedModel] || "fnv3p2";
  const datasetCfg = getDatasetConfig(datasetId);

  const manifestCycles = useMemo(() => {
    if (!cyclesManifest) return [];
    if (compareMode) {
      const seen = new Set();
      const merged = [...(cyclesManifest.base || []), ...(cyclesManifest.large || [])]
        .filter((c) => {
          if (!c?.cycle || seen.has(c.cycle)) return false;
          seen.add(c.cycle);
          return true;
        })
        .sort((a, b) => (a.cycle < b.cycle ? 1 : -1));
      return merged;
    }
    if (datasetCfg.usesCyclesManifest && datasetCfg.manifestKey) {
      return cyclesManifest[datasetCfg.manifestKey] || [];
    }
    return [];
  }, [cyclesManifest, compareMode, datasetCfg.usesCyclesManifest, datasetCfg.manifestKey]);

  // Keep selectedCycle valid when switching models
  const activeCycle = useMemo(() => {
    if (!manifestCycles.length) return null;
    if (selectedCycle && manifestCycles.some((c) => c.cycle === selectedCycle)) {
      return selectedCycle;
    }
    return manifestCycles[0].cycle;
  }, [manifestCycles, selectedCycle]);

  // Expand leadHour when switching 5-Day -> 15-Day from 120h; clamp when shrinking to 5-Day
  const handleHorizonChange = useCallback(
    (nextHorizon) => {
      setHorizon((prevHorizon) => {
        if (nextHorizon === "5day") {
          setLeadHour((prev) => Math.min(prev, 120));
        } else if (prevHorizon === "5day" && nextHorizon === "15day") {
          setLeadHour((prev) => (prev >= 120 ? 360 : prev));
        }
        return nextHorizon;
      });
    },
    []
  );

  const handleSelectModel = useCallback((modelKey) => {
    setSelectedModel(modelKey);
    setSelectedCycle(null);
    setSelectedStormId("latest");
    setViewMode((prev) => {
      if (prev === "forecast_track" && modelKey !== "fnv3_base" && modelKey !== "fnv3_large") {
        return "interactive";
      }
      return prev;
    });
  }, []);

  const handleOpenModelFromGrid = useCallback((modelKey) => {
    setSelectedModel(modelKey);
    setCompareMode(false);
    setViewMode("interactive");
  }, []);

  // Load interactive forecast + cone JSON when Forecast Track mode is active
  useEffect(() => {
    if (!showForecastTrack) {
      setForecastStormsData([]);
      return;
    }

    let cancelled = false;
    setForecastTrackLoading(true);

    const loadForecastJson = async () => {
      try {
        if (selectedStormId === "latest") {
          const res = await fetch(getAssetUrl(`/data/tc_positions_composite.json?t=${Date.now()}`));
          if (res.ok) {
            const json = await res.json();
            const stormsWithForecast = (json?.storms || []).filter(
              (s) => Array.isArray(s?.forecast?.track) && s.forecast.track.length > 0
            );
            if (!cancelled) {
              setForecastStormsData(stormsWithForecast);
              setForecastTrackLoading(false);
            }
            return;
          }
        } else if (selectedStormId) {
          const numMatch = selectedStormId.match(/\d+/)?.[0];
          const shortId = numMatch ? `${parseInt(numMatch, 10)}W` : selectedStormId;
          for (const ep of [
            `/data/tc_positions_${selectedStormId}.json`,
            `/data/tc_positions_${shortId}.json`,
          ]) {
            const res = await fetch(getAssetUrl(`${ep}?t=${Date.now()}`));
            if (res.ok) {
              const json = await res.json();
              if (Array.isArray(json?.forecast?.track) && json.forecast.track.length > 0) {
                if (!cancelled) {
                  setForecastStormsData([json]);
                  setForecastTrackLoading(false);
                }
                return;
              }
            }
          }
        }
      } catch (err) {
        console.warn("Forecast track JSON lookup failed:", err);
      }
      if (!cancelled) {
        setForecastStormsData([]);
        setForecastTrackLoading(false);
      }
    };

    loadForecastJson();
    return () => {
      cancelled = true;
    };
  }, [showForecastTrack, selectedStormId]);

  const canShowForecastTrack =
    !compareMode &&
    (selectedModel === "fnv3_base" || selectedModel === "fnv3_large") &&
    stormsIndex.length > 0;

  return (
    <section className="bg-slate-950 py-3 sm:py-8 md:py-10 relative overflow-x-hidden selection:bg-cyan-500 selection:text-white">
      <style>{`
        .bg-grid-pattern {
          background-image: linear-gradient(to right, rgba(255,255,255,0.015) 1px, transparent 1px),
                            linear-gradient(to bottom, rgba(255,255,255,0.015) 1px, transparent 1px);
          background-size: 32px 32px;
        }
        .custom-glass {
          background: rgba(15, 23, 42, 0.65);
          backdrop-filter: blur(16px);
          border: 1px solid rgba(255, 255, 255, 0.07);
        }
        .custom-scroll {
          -webkit-overflow-scrolling: touch;
        }
        .custom-scroll::-webkit-scrollbar {
          height: 4px;
        }
        .custom-scroll::-webkit-scrollbar-track {
          background: rgba(255,255,255,0.02);
          border-radius: 8px;
        }
        .custom-scroll::-webkit-scrollbar-thumb {
          background: rgba(34,211,238,0.25);
          border-radius: 8px;
        }
        .no-scrollbar::-webkit-scrollbar {
          display: none;
        }
        .no-scrollbar {
          -ms-overflow-style: none;
          scrollbar-width: none;
        }
      `}</style>

      <div className="absolute inset-0 bg-grid-pattern pointer-events-none z-0" />

      <div className="max-w-6xl mx-auto px-2 sm:px-4 md:px-6 relative z-10 flex flex-col gap-3 sm:gap-5 md:gap-6">
        {/* Header */}
        <header className="custom-glass rounded-2xl sm:rounded-3xl p-3 sm:p-5 md:p-6 shadow-2xl flex flex-col xl:flex-row justify-between items-start xl:items-center gap-2.5 sm:gap-5 border-b border-white/5 relative overflow-hidden">
          <div className="absolute top-0 right-0 w-72 h-72 bg-gradient-to-br from-cyan-500/10 to-indigo-500/10 rounded-full blur-3xl pointer-events-none" />

          <div className="min-w-0">
            <div className="flex items-center gap-2 mb-1">
              <span className="w-2 h-2 rounded-full bg-cyan-400 animate-pulse shadow-[0_0_8px_rgba(34,211,238,0.7)]" />
              <span className="text-[10px] sm:text-xs font-black uppercase tracking-widest text-slate-400">
                Meteorological Guidance
              </span>
            </div>
            <h1 className="text-xl sm:text-2xl md:text-3xl font-black text-white tracking-tight bg-gradient-to-r from-white via-slate-100 to-slate-300 bg-clip-text text-transparent">
              Forecast Models
            </h1>
            <p className="hidden sm:block text-xs md:text-sm text-slate-400 max-w-xl mt-1 leading-relaxed">
              Live ensemble cyclone tracks rendered directly from model data with cumulative forecast-hour playback and instant PNG export.
            </p>
          </div>

          <div className="grid grid-cols-3 sm:flex sm:flex-wrap items-center gap-1.5 sm:gap-2 w-full xl:w-auto shrink-0 z-10">
            <a
              href="/spaghetti"
              className="px-2 sm:px-3 py-2 sm:py-2.5 bg-slate-900/80 hover:bg-slate-800 border border-white/10 hover:border-slate-500 rounded-xl text-[10px] sm:text-[11px] font-black tracking-wide text-slate-300 hover:text-white transition-all shadow-lg flex items-center justify-center gap-1 sm:gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Map className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
              <span>SPAGHETTI</span>
            </a>

            <a
              href="/cluster"
              className="px-2 sm:px-3 py-2 sm:py-2.5 bg-slate-900/80 hover:bg-slate-800 border border-white/10 hover:border-slate-500 rounded-xl text-[10px] sm:text-[11px] font-black tracking-wide text-slate-300 hover:text-white transition-all shadow-lg flex items-center justify-center gap-1 sm:gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <GitBranch className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
              <span>CLUSTERS</span>
            </a>

            <button
              type="button"
              onClick={() => setCompareMode((v) => !v)}
              className={`px-2 sm:px-3.5 py-2 sm:py-2.5 rounded-xl text-[10px] sm:text-[11px] font-black tracking-wide transition-all border flex items-center justify-center gap-1 sm:gap-2 cursor-pointer shadow-lg whitespace-nowrap ${
                compareMode
                  ? "bg-cyan-500/15 border-cyan-500/40 text-cyan-400"
                  : "bg-slate-900/80 border-white/10 text-slate-300 hover:text-white"
              }`}
            >
              <Grid className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
              <span className="sm:hidden">{compareMode ? "SINGLE" : "COMPARE"}</span>
              <span className="hidden sm:inline">{compareMode ? "SINGLE MODEL" : "COMPARISON GRID"}</span>
            </button>
          </div>
        </header>

        {/* Model Selector Tabs (Single Model Mode) */}
        {!compareMode && (
          <div className="flex overflow-x-auto w-full custom-scroll no-scrollbar pb-1 gap-1.5 sm:gap-2 overscroll-x-contain">
            {MODEL_KEYS.map((modelKey) => {
              const isSelected = selectedModel === modelKey;
              return (
                <button
                  key={modelKey}
                  type="button"
                  onClick={() => handleSelectModel(modelKey)}
                  className={`px-3 py-2 sm:px-4 sm:py-2.5 rounded-xl text-xs font-black tracking-wider transition-all duration-150 border cursor-pointer whitespace-nowrap shrink-0 ${
                    isSelected
                      ? "bg-slate-800 text-cyan-400 border-cyan-500/40 shadow-lg shadow-cyan-950/40"
                      : "bg-slate-950/60 border-white/5 text-slate-400 hover:text-slate-200 hover:bg-slate-900/60"
                  }`}
                >
                  {MODEL_INFO[modelKey].name}
                </button>
              );
            })}
          </div>
        )}

        {/* Data-Driven Horizon & Run Cycle Controls (zero static PNG probing!) */}
        {!showForecastTrack && (
          <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center justify-between gap-2.5">
            {/* Explicit 5-Day / 15-Day Horizon Toggle */}
            <div className="flex items-center gap-2 shrink-0">
              <span className="text-[10px] uppercase font-black tracking-widest text-slate-500">
                Horizon:
              </span>
              <div className="flex rounded-xl bg-slate-950 p-1 border border-white/10 gap-1">
                <button
                  type="button"
                  onClick={() => handleHorizonChange("5day")}
                  className={`min-h-[32px] px-3 py-1.5 rounded-lg text-[10px] font-black tracking-wide transition cursor-pointer ${
                    horizon === "5day"
                      ? "bg-slate-800 text-cyan-400 shadow"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  5-Day (120h)
                </button>
                <button
                  type="button"
                  onClick={() => handleHorizonChange("15day")}
                  className={`min-h-[32px] px-3 py-1.5 rounded-lg text-[10px] font-black tracking-wide transition cursor-pointer ${
                    horizon === "15day"
                      ? "bg-slate-800 text-cyan-400 shadow"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {selectedModel === "aigefs" && !compareMode ? "Max (240h)" : "15-Day (360h)"}
                </button>
              </div>
            </div>

            {/* Manifest Run Cycle Selector or Latest Run Badge */}
            <div className="flex items-center gap-2 overflow-x-auto custom-scroll no-scrollbar min-w-0">
              <span className="text-[10px] uppercase font-black tracking-widest text-slate-500 flex items-center gap-1 shrink-0">
                <Calendar className="w-3.5 h-3.5 text-cyan-400" />
                <span>Run:</span>
              </span>

              {manifestCycles.length > 0 ? (
                <div className="flex items-center gap-1.5">
                  {manifestCycles.map((c) => {
                    const isActive = activeCycle === c.cycle;
                    const dt = parseUtcInitDate(c.cycle);
                    const label = dt ? formatCycleBadge(dt.getTime(), usePht) : c.cycle;
                    return (
                      <button
                        key={c.cycle}
                        type="button"
                        onClick={() => setSelectedCycle(c.cycle)}
                        className={`px-2.5 py-1.5 rounded-lg text-[10px] font-mono font-bold border whitespace-nowrap shrink-0 cursor-pointer transition ${
                          isActive
                            ? "bg-cyan-500/15 border-cyan-400/70 text-white shadow"
                            : "bg-slate-950/60 border-white/10 text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <span className="px-2.5 py-1.5 rounded-lg text-[10px] font-mono font-bold border border-white/10 bg-slate-950/60 text-cyan-300 whitespace-nowrap">
                  Latest Run
                  {interactiveMeta?.initMs
                    ? ` · ${formatCycleBadge(interactiveMeta.initMs, usePht)}`
                    : ""}
                </span>
              )}
            </div>
          </div>
        )}

        {/* Active TC Forecast Track Mode Switcher (only when active storms exist for WNC Base/Large) */}
        {canShowForecastTrack && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[10px] uppercase font-black tracking-widest text-slate-500">
              View:
            </span>
            <div className="flex rounded-xl bg-slate-950 p-1 border border-white/10 gap-1">
              <button
                type="button"
                onClick={() => setViewMode("interactive")}
                className={`px-3 py-1.5 rounded-lg text-[10px] font-black tracking-wide transition cursor-pointer ${
                  viewMode === "interactive"
                    ? "bg-slate-800 text-cyan-400 shadow"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                ENSEMBLE TRACKS
              </button>
              <button
                type="button"
                onClick={() => setViewMode("forecast_track")}
                className={`px-3 py-1.5 rounded-lg text-[10px] font-black tracking-wide transition cursor-pointer ${
                  viewMode === "forecast_track"
                    ? "bg-slate-800 text-cyan-400 shadow"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                FORECAST TRACK
              </button>
            </div>
          </div>
        )}

        {/* Storm Selector when in Forecast Track mode */}
        {showForecastTrack && stormsIndex.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[10px] uppercase font-black tracking-widest text-slate-500">
              Storm:
            </span>
            <div className="flex flex-wrap rounded-xl bg-slate-950 p-1 border border-white/10 gap-1">
              <button
                type="button"
                onClick={() => setSelectedStormId("latest")}
                className={`px-3 py-1.5 rounded-lg text-[10px] font-black cursor-pointer ${
                  selectedStormId === "latest"
                    ? "bg-slate-800 text-cyan-400 shadow"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                ALL SYSTEMS
              </button>
              {stormsIndex.map((storm) => (
                <button
                  key={storm.track_id}
                  type="button"
                  onClick={() => setSelectedStormId(storm.track_id)}
                  className={`px-3 py-1.5 rounded-lg text-[10px] font-black cursor-pointer ${
                    selectedStormId === storm.track_id
                      ? "bg-slate-800 text-cyan-400 shadow"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {storm.storm_name.toUpperCase()} ({storm.track_id})
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Main Content: Live Canvas Comparison Grid OR Single Model Viewer */}
        {compareMode ? (
          <ComparisonGrid
            modelKeys={MODEL_KEYS}
            modelInfoMap={MODEL_INFO}
            selectedCycleTime={activeCycle}
            horizon={horizon}
            basinKey={basinKey}
            onBasinChange={setBasinKey}
            leadHour={leadHour}
            onLeadHourChange={setLeadHour}
            showPar={showPar}
            onTogglePar={() => setShowPar((v) => !v)}
            showMean={showMean}
            onToggleMean={() => setShowMean((v) => !v)}
            usePht={usePht}
            onTogglePht={() => setUsePht((v) => !v)}
            onOpenModel={handleOpenModelFromGrid}
          />
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-[2fr_1fr] gap-5 sm:gap-6 items-start">
            {/* Left: Interactive Canvas Viewer or TCTrackMap */}
            <div className="custom-glass -mx-2 sm:mx-0 rounded-none sm:rounded-3xl border-x-0 sm:border p-2.5 sm:p-4 shadow-2xl relative flex flex-col min-w-0">
              <div className="border-b border-white/5 px-1 sm:px-2 pb-2 flex items-center justify-between gap-2 text-xs text-slate-400">
                <span className="font-bold flex items-center gap-1.5 min-w-0 truncate">
                  <Activity className="w-3.5 h-3.5 text-cyan-400 animate-pulse shrink-0" />
                  <span className="truncate">
                    {showForecastTrack ? "Official / Active TC Forecast Track" : `${MODEL_INFO[selectedModel]?.name} Tracks`}
                  </span>
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  {showForecastTrack && forecastStormsData.length > 0 && (
                    <button
                      type="button"
                      disabled={isExportingForecastMap}
                      onClick={async () => {
                        if (!forecastMapRef.current || isExportingForecastMap) return;
                        setIsExportingForecastMap(true);
                        try {
                          await forecastMapRef.current.exportPng(
                            `tc_forecast_${selectedStormId || "latest"}.png`
                          );
                        } finally {
                          setIsExportingForecastMap(false);
                        }
                      }}
                      className="px-2.5 py-1 bg-slate-950 hover:bg-slate-800 border border-white/10 hover:border-cyan-400/50 rounded-lg text-[10px] font-black text-slate-300 hover:text-white transition-all flex items-center gap-1 cursor-pointer disabled:opacity-50"
                    >
                      <Download className="w-3 h-3" />
                      <span>{isExportingForecastMap ? "EXPORTING..." : "PNG"}</span>
                    </button>
                  )}
                  <span className="font-mono text-[10px] text-slate-300 font-bold bg-slate-950 px-2 py-0.5 rounded-lg border border-white/5">
                    {showForecastTrack && forecastStormsData[0]?.forecast?.init_time
                      ? `${forecastStormsData[0].forecast.init_time} UTC`
                      : interactiveMeta?.initMs
                      ? formatUtcCompact(interactiveMeta.initMs)
                      : "Loading..."}
                  </span>
                </div>
              </div>

              {showForecastTrack ? (
                forecastTrackLoading ? (
                  <div className="h-80 flex flex-col items-center justify-center gap-2 text-slate-400">
                    <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-cyan-400" />
                    <span className="text-xs font-bold">Loading forecast track...</span>
                  </div>
                ) : forecastStormsData.length > 0 ? (
                  <div className="mt-2">
                    <TCTrackMap
                      ref={forecastMapRef}
                      storms={forecastStormsData}
                      defaultShowForecast={true}
                      allowForecastToggle={true}
                      heightClass="h-[23rem] sm:h-[27rem] md:h-[29rem] lg:h-[31rem]"
                      reportTitle="TC FORECAST TRACK"
                    />
                  </div>
                ) : (
                  <div className="h-72 flex flex-col items-center justify-center gap-2.5 text-slate-500 p-6 text-center">
                    <Database className="w-9 h-9 text-slate-700" />
                    <span className="text-xs font-bold">
                      No active forecast cone JSON available for the selected system.
                    </span>
                  </div>
                )
              ) : (
                <InteractiveTracksViewer
                  selectedModel={selectedModel}
                  modelName={MODEL_INFO[selectedModel]?.name}
                  selectedCycleTime={activeCycle}
                  selectedHorizon={horizon}
                  onMetaUpdate={setInteractiveMeta}
                  basinKey={basinKey}
                  onBasinChange={setBasinKey}
                  showPar={showPar}
                  onTogglePar={() => setShowPar((v) => !v)}
                  showMean={showMean}
                  onToggleMean={() => setShowMean((v) => !v)}
                  usePht={usePht}
                  onTogglePht={() => setUsePht((v) => !v)}
                  leadHour={leadHour}
                  onLeadHourChange={setLeadHour}
                />
              )}
            </div>

            {/* Right: Run Details & Model Info */}
            <div className="flex flex-col gap-5">
              <aside className="custom-glass rounded-2xl sm:rounded-3xl p-4 sm:p-5 shadow-2xl space-y-4 text-xs md:text-sm text-slate-300">
                <div>
                  <h2 className="text-xs font-black text-slate-500 uppercase tracking-widest mb-3 flex items-center gap-1.5">
                    <Layers className="w-4 h-4 text-cyan-400" />
                    <span>Run Details</span>
                  </h2>
                  <dl className="space-y-2.5">
                    <div className="flex justify-between items-center gap-4 border-b border-white/5 pb-2">
                      <dt className="text-slate-500 font-bold">Model Time</dt>
                      <dd className="font-mono text-right text-slate-200 font-bold">
                        {interactiveMeta?.initMs
                          ? formatUtcCompact(interactiveMeta.initMs)
                          : "N/A"}
                      </dd>
                    </div>
                    <div className="flex justify-between items-center gap-4 border-b border-white/5 pb-2">
                      <dt className="text-slate-500 font-bold">Local Time</dt>
                      <dd className="text-right text-cyan-400 font-bold">
                        {interactiveMeta?.initMs
                          ? formatPhtTime(interactiveMeta.initMs)
                          : "N/A"}
                      </dd>
                    </div>
                    {interactiveMeta && (
                      <>
                        <div className="flex justify-between items-center gap-4 border-b border-white/5 pb-2">
                          <dt className="text-slate-500 font-bold">Forecast Hour</dt>
                          <dd className="font-mono text-right text-cyan-300 font-bold">
                            0–{interactiveMeta.leadHour}h / {interactiveMeta.maxLead}h
                          </dd>
                        </div>
                        <div className="flex justify-between items-center gap-4 border-b border-white/5 pb-2">
                          <dt className="text-slate-500 font-bold">Active Members</dt>
                          <dd className="font-mono text-right text-slate-200 font-bold">
                            {interactiveMeta.membersInView} / {interactiveMeta.totalMembers}
                          </dd>
                        </div>
                        <div className="flex justify-between items-center gap-4 border-b border-white/5 pb-2">
                          <dt className="text-slate-500 font-bold">Min Pressure</dt>
                          <dd className="font-mono text-right text-cyan-300 font-bold">
                            {interactiveMeta.minPressureHpa !== null
                              ? `${interactiveMeta.minPressureHpa.toFixed(0)} hPa`
                              : "N/A"}
                          </dd>
                        </div>
                      </>
                    )}
                    <div className="flex justify-between items-center gap-4 border-b border-white/5 pb-2">
                      <dt className="text-slate-500 font-bold">Model Engine</dt>
                      <dd className="text-right text-slate-200 font-bold">
                        {MODEL_INFO[selectedModel]?.name}
                      </dd>
                    </div>
                    <div className="flex justify-between items-center gap-4">
                      <dt className="text-slate-500 font-bold">Visualized By</dt>
                      <dd className="text-right text-slate-200 font-bold">
                        Philippine Typhoon/Weather
                      </dd>
                    </div>
                  </dl>
                </div>

                <div className="border-t border-white/5 pt-3.5 text-xs text-slate-400 leading-relaxed flex items-start gap-2.5">
                  <Info className="w-4 h-4 text-orange-400 shrink-0 mt-0.5" />
                  <p>
                    Guidance is plotted directly from model ensemble tracks. Always verify with official bulletins from PAGASA and local disaster offices.
                  </p>
                </div>
              </aside>

              <div className="custom-glass rounded-2xl sm:rounded-3xl p-4 sm:p-5 shadow-2xl flex flex-col gap-3.5">
                <div className="flex rounded-xl bg-slate-950 p-1 border border-white/5">
                  <button
                    type="button"
                    onClick={() => setActiveModelTab("characteristics")}
                    className={`flex-1 py-2 text-center rounded-lg text-xs font-black tracking-wide transition-all cursor-pointer ${
                      activeModelTab === "characteristics"
                        ? "bg-slate-800 text-cyan-400 shadow"
                        : "text-slate-500"
                    }`}
                  >
                    Details
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveModelTab("precision")}
                    className={`flex-1 py-2 text-center rounded-lg text-xs font-black tracking-wide transition-all cursor-pointer ${
                      activeModelTab === "precision"
                        ? "bg-slate-800 text-cyan-400 shadow"
                        : "text-slate-500"
                    }`}
                  >
                    Specs
                  </button>
                </div>

                {activeModelTab === "characteristics" ? (
                  <div className="text-xs text-slate-400 leading-relaxed space-y-2">
                    <h5 className="text-white font-black">{MODEL_INFO[selectedModel]?.name}</h5>
                    <p className="font-medium">{MODEL_INFO[selectedModel]?.desc}</p>
                  </div>
                ) : (
                  <div className="text-xs text-slate-400 leading-relaxed space-y-2.5">
                    <div className="flex justify-between border-b border-white/5 pb-1.5">
                      <span className="text-slate-500 font-bold">Category</span>
                      <span className="text-white font-black">
                        {MODEL_INFO[selectedModel]?.type}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500 font-bold">Resolution</span>
                      <span className="text-white font-black">
                        {MODEL_INFO[selectedModel]?.resolution}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
};

export default Forecast;
