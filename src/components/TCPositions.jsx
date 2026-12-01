// src/components/TCPositions.jsx
import React, { useEffect, useState, useMemo, useRef, useCallback } from "react";
import {
  Activity,
  Compass,
  Info,
  Map as MapIcon,
  Wind,
  Layers,
  Download,
  AlertTriangle,
  Globe,
} from "lucide-react";
import TCTrackMap from "./TCTrackMap";

// Helper to resolve asset URLs relative to the base path
const getAssetUrl = (path) => {
  const base = import.meta.env.BASE_URL || "/";
  const cleanPath = path.startsWith("/") ? path.slice(1) : path;
  return `${base}${cleanPath}`;
};

const formatKnots = (kt) => {
  if (kt === null || kt === undefined || Number.isNaN(kt)) return "N/A";
  return `${Math.round(kt)} kt (${Math.round(kt * 1.852)} km/h)`;
};

const TCPositions = () => {
  const [data, setData] = useState(null);
  const [compositeData, setCompositeData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [selectedHistoryIndex, setSelectedHistoryIndex] = useState(null);
  const [isExporting, setIsExporting] = useState(false);

  // Storm indexing & tracking states
  const [stormsList, setStormsList] = useState([]);
  const [stormFilter, setStormFilter] = useState("active"); // "active" | "past"
  const [selectedTrackId, setSelectedTrackId] = useState(null);

  const mapRef = useRef(null);

  const loadLatestStorm = () => {
    fetch(getAssetUrl(`/data/tc_positions_latest.json?t=${Date.now()}`))
      .then((res) => {
        if (!res.ok) {
          throw new Error("Failed to load initialization cycle data.");
        }
        return res.json();
      })
      .then((json) => {
        setData(json);
        setLoading(false);
        if (json.active) {
          setSelectedTrackId(json.track_id);
          setStormsList([
            {
              track_id: json.track_id,
              storm_name: json.storm_name,
              active: true,
            },
          ]);
        }
        if (json.history && json.history.length > 0) {
          setSelectedHistoryIndex(json.history.length - 1);
        }
      })
      .catch((err) => {
        console.error(err);
        setError(err.message);
        setLoading(false);
      });
  };

  // Load storms list index and composite active systems on mount
  useEffect(() => {
    const cacheBust = `?t=${Date.now()}`;
    Promise.all([
      fetch(getAssetUrl(`/data/tc_storms_index.json${cacheBust}`)).then((res) => {
        if (!res.ok) throw new Error("No index available, loading latest storm.");
        return res.json();
      }),
      fetch(getAssetUrl(`/data/tc_positions_composite.json${cacheBust}`))
        .then((res) => (res.ok ? res.json() : null))
        .catch(() => null),
    ])
      .then(([index, composite]) => {
        const list = Array.isArray(index) ? index : [];
        setStormsList(list);
        if (composite && composite.active && Array.isArray(composite.storms)) {
          setCompositeData(composite);
        }
        if (list.length > 0) {
          const firstActive = list.find((s) => s.active);
          if (firstActive) {
            setStormFilter("active");
            setSelectedTrackId(firstActive.track_id);
          } else {
            setStormFilter("past");
            setSelectedTrackId(list[0].track_id);
          }
        } else {
          loadLatestStorm();
        }
      })
      .catch((err) => {
        console.warn(err.message);
        loadLatestStorm();
      });
  }, []);

  // Load storm details when selectedTrackId changes
  useEffect(() => {
    if (!selectedTrackId) return;

    if (selectedTrackId === "COMPOSITE" && compositeData?.active) {
      setSelectedHistoryIndex(null);
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    const numMatch = selectedTrackId.match(/\d+/)?.[0];
    const shortId = numMatch ? `${parseInt(numMatch, 10)}W` : selectedTrackId;

    const fetchTrack = async () => {
      const endpoints = [
        `/data/tc_positions_${selectedTrackId}.json`,
        `/data/tc_positions_${shortId}.json`,
        `/data/tc_positions_latest.json`,
      ];
      for (const ep of endpoints) {
        try {
          const res = await fetch(getAssetUrl(`${ep}?t=${Date.now()}`));
          if (!res.ok) continue;
          const contentType = res.headers.get("content-type");
          if (contentType && !contentType.includes("application/json")) continue;
          const json = await res.json();
          if (!json) continue;
          const isFallbackLatest = ep === "/data/tc_positions_latest.json";
          if (
            isFallbackLatest &&
            json.track_id !== selectedTrackId &&
            json.track_id !== shortId
          ) {
            continue;
          }
          if (json.history || json.latest) return json;
        } catch (e) {}
      }
      throw new Error(`Track dataset unavailable for ${selectedTrackId}.`);
    };

    fetchTrack()
      .then((json) => {
        setData(json);
        setLoading(false);
        if (json.history && json.history.length > 0) {
          setSelectedHistoryIndex(json.history.length - 1);
        } else {
          setSelectedHistoryIndex(null);
        }
      })
      .catch((err) => {
        console.error(err);
        setError(err.message);
        setLoading(false);
      });
  }, [selectedTrackId, compositeData]);

  const activeStorms = useMemo(
    () => stormsList.filter((s) => Boolean(s.active)),
    [stormsList]
  );

  const pastStorms = useMemo(
    () => stormsList.filter((s) => !s.active),
    [stormsList]
  );

  const visibleStorms = stormFilter === "active" ? activeStorms : pastStorms;

  const handleSelectStormFilter = (nextFilter) => {
    setStormFilter(nextFilter);
    setError(null);
    if (nextFilter === "active") {
      if (compositeData?.active && compositeData?.storms?.length > 1) {
        setSelectedTrackId("COMPOSITE");
      } else if (activeStorms.length > 0) {
        setSelectedTrackId(activeStorms[0].track_id);
      } else {
        setSelectedTrackId(null);
      }
    } else if (pastStorms.length > 0) {
      setSelectedTrackId(pastStorms[0].track_id);
    } else {
      setSelectedTrackId(null);
    }
  };

  const isCompositeMode =
    stormFilter === "active" &&
    selectedTrackId === "COMPOSITE" &&
    Boolean(compositeData?.active && compositeData?.storms?.length > 0);

  const currentSelectedPoint = useMemo(() => {
    if (isCompositeMode || !data?.history || selectedHistoryIndex === null) {
      return null;
    }
    return data.history[selectedHistoryIndex] || null;
  }, [isCompositeMode, data, selectedHistoryIndex]);

  const handleSelectHistoryFromMap = useCallback((idx) => {
    setSelectedHistoryIndex(idx);
  }, []);

  const mapStorms = useMemo(() => {
    if (isCompositeMode) return compositeData.storms;
    if (data && data.active) return [data];
    return [];
  }, [isCompositeMode, compositeData, data]);

  const hasActiveContent =
    stormFilter === "active"
      ? isCompositeMode || (activeStorms.length > 0 && Boolean(data?.active))
      : pastStorms.length > 0 && Boolean(data?.active);
  const canDownloadMap = hasActiveContent && mapStorms.length > 0;

  const handleDownloadMap = async () => {
    if (!mapRef.current || isExporting) return;
    setIsExporting(true);
    try {
      const slug = isCompositeMode
        ? "composite"
        : selectedTrackId || data?.track_id || "latest";
      await mapRef.current.exportPng(`tc_positions_${slug}.png`);
    } finally {
      setIsExporting(false);
    }
  };

  // Category color badge
  const getCategoryColorClass = (category) => {
    if (!category) return "bg-slate-800 text-slate-400 border border-slate-500/20";
    const cat = category.toLowerCase();
    if (cat.includes("super typhoon"))
      return "bg-rose-500/20 text-rose-400 border border-rose-500/30";
    if (cat.includes("severe tropical storm"))
      return "bg-orange-500/20 text-orange-400 border border-orange-500/30";
    if (cat.includes("tropical storm"))
      return "bg-yellow-500/20 text-yellow-400 border border-yellow-500/30";
    if (cat.includes("tropical depression"))
      return "bg-emerald-500/20 text-emerald-400 border border-emerald-500/30";
    if (cat.includes("typhoon"))
      return "bg-red-500/20 text-red-400 border border-red-500/30";
    return "bg-blue-500/20 text-blue-400 border border-blue-500/30";
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-950 flex flex-col items-center justify-center text-slate-400 gap-3">
        <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-cyan-400"></div>
        <span className="text-sm font-bold tracking-wider">
          Loading TC initialization cycles...
        </span>
      </div>
    );
  }

  if (error && !data && !isCompositeMode && stormsList.length === 0) {
    return (
      <div className="min-h-[70vh] bg-slate-950 flex flex-col items-center justify-center p-8 text-center gap-4">
        <AlertTriangle className="w-16 h-16 text-rose-500 animate-pulse" />
        <h2 className="text-xl font-black text-white">
          Initialization Cycle Tracking Unavailable
        </h2>
        <p className="text-sm text-slate-500 max-w-md leading-relaxed">
          The forecast initialization cycle datasets could not be loaded or processed at this time. Please check back later.
        </p>
      </div>
    );
  }

  const displayedDetails = currentSelectedPoint || data?.latest;

  return (
    <section className="bg-slate-950 py-5 sm:py-8 md:py-12 relative overflow-hidden selection:bg-cyan-500 selection:text-white">
      <style>{`
        .bg-grid-pattern {
          background-image: linear-gradient(to right, rgba(255,255,255,0.015) 1px, transparent 1px),
                            linear-gradient(to bottom, rgba(255,255,255,0.015) 1px, transparent 1px);
          background-size: 32px 32px;
        }
        .custom-glass {
          background: rgba(15, 23, 42, 0.6);
          backdrop-filter: blur(16px);
          border: 1px solid rgba(255, 255, 255, 0.06);
        }
      `}</style>

      {/* Grid overlay */}
      <div className="absolute inset-0 bg-grid-pattern pointer-events-none z-0"></div>

      <div className="max-w-6xl mx-auto px-3 sm:px-4 relative z-10 flex flex-col gap-5 sm:gap-6 md:gap-8">
        {/* Header Block */}
        <header className="custom-glass rounded-2xl sm:rounded-3xl p-4 sm:p-5 md:p-7 shadow-2xl flex flex-col xl:flex-row justify-between items-start xl:items-center gap-4 sm:gap-6 border border-white/5 relative overflow-hidden">
          <div className="absolute top-0 right-0 w-80 h-80 bg-gradient-to-br from-cyan-500/10 to-indigo-500/10 rounded-full blur-3xl pointer-events-none"></div>

          <div className="min-w-0">
            <div className="flex items-center gap-2 mb-1.5 sm:mb-2">
              <span className="w-2.5 h-2.5 rounded-full bg-cyan-400 animate-pulse shadow-[0_0_8px_rgba(34,211,238,0.7)]"></span>
              <span className="text-[11px] sm:text-xs font-black uppercase tracking-widest text-slate-400">
                Analysis Trend
              </span>
            </div>
            <h1 className="text-2xl md:text-3xl font-black text-white tracking-tight bg-gradient-to-r from-white via-slate-100 to-slate-300 bg-clip-text text-transparent">
              TC Positions
            </h1>
            <p className="text-xs md:text-sm text-slate-400 max-w-xl mt-1 leading-relaxed">
              Tropical cyclone center positions by forecast initialization cycle. Tap any storm icon on the map to view cycle details, intensity, and coordinates.
            </p>
          </div>

          <div className="w-full xl:w-auto flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2.5 sm:gap-3 shrink-0">
            {stormsList.length > 0 && (
              <div className="w-full sm:w-auto flex flex-col sm:flex-row sm:items-center gap-2.5">
                {/* Active vs Past Filter Tabs */}
                <div className="grid grid-cols-2 sm:inline-flex w-full sm:w-auto rounded-xl bg-slate-900 p-1 border border-white/10 shadow-inner">
                  <button
                    type="button"
                    onClick={() => handleSelectStormFilter("active")}
                    className={`px-3 py-2 sm:py-1.5 rounded-lg text-[11px] font-black tracking-wide transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                      stormFilter === "active"
                        ? "bg-slate-800 text-cyan-400 shadow"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        activeStorms.length > 0 ? "bg-emerald-400 animate-pulse" : "bg-slate-600"
                      }`}
                    />
                    <span>Active ({activeStorms.length})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSelectStormFilter("past")}
                    className={`px-3 py-2 sm:py-1.5 rounded-lg text-[11px] font-black tracking-wide transition-all cursor-pointer flex items-center justify-center ${
                      stormFilter === "past"
                        ? "bg-slate-800 text-cyan-400 shadow"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    Past ({pastStorms.length})
                  </button>
                </div>

                {/* Storm Selector scoped to Active or Past */}
                {visibleStorms.length > 0 && (
                  <div className="w-full sm:w-auto flex items-center gap-2 min-w-0">
                    <span className="text-[11px] sm:text-xs font-black uppercase tracking-wider text-slate-400 whitespace-nowrap shrink-0">
                      {stormFilter === "active" ? "Active:" : "Past:"}
                    </span>
                    <select
                      value={selectedTrackId || ""}
                      onChange={(e) => setSelectedTrackId(e.target.value)}
                      className="flex-1 min-w-0 w-full sm:w-auto px-3 py-2.5 sm:py-2 bg-slate-900 border border-white/10 hover:border-slate-500 rounded-xl text-xs font-black tracking-wide text-slate-300 focus:outline-none focus:ring-1 focus:ring-cyan-500 cursor-pointer"
                    >
                      {stormFilter === "active" &&
                        compositeData?.active &&
                        compositeData?.storms?.length > 1 && (
                          <option value="COMPOSITE" className="bg-slate-950 text-cyan-300">
                            All Active Systems ({compositeData.storms.length})
                          </option>
                        )}
                      {visibleStorms.map((storm) => (
                        <option
                          key={storm.track_id}
                          value={storm.track_id}
                          className="bg-slate-950 text-slate-300"
                        >
                          {storm.storm_name}
                          {storm.last_updated ? ` · ${storm.last_updated.slice(0, 10)}` : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            )}

            {canDownloadMap && (
              <button
                type="button"
                onClick={handleDownloadMap}
                disabled={isExporting}
                className="w-full sm:w-auto justify-center px-4 py-2.5 sm:py-2 bg-slate-900 border border-white/10 hover:border-cyan-400/50 rounded-xl text-xs font-black tracking-wide text-slate-300 hover:text-white transition-all shadow-lg flex items-center gap-2 cursor-pointer disabled:opacity-50"
              >
                <Download className={`w-4 h-4 ${isExporting ? "animate-bounce text-cyan-400" : ""}`} />
                <span>{isExporting ? "EXPORTING..." : "DOWNLOAD PNG"}</span>
              </button>
            )}
          </div>
        </header>

        {error ? (
          <div className="custom-glass rounded-3xl p-8 md:p-12 text-center flex flex-col items-center justify-center gap-4 border border-rose-500/20 shadow-2xl">
            <AlertTriangle className="w-12 h-12 text-rose-400" />
            <div>
              <h2 className="text-lg font-bold text-white mb-1">
                Track Data Unavailable
              </h2>
              <p className="text-xs md:text-sm text-slate-400 max-w-md mx-auto">
                {error} Select another system from the storm menu above.
              </p>
            </div>
          </div>
        ) : !hasActiveContent ? (
          /* Empty Calm State */
          <div className="custom-glass rounded-3xl p-8 md:p-12 text-center flex flex-col items-center justify-center gap-5 border border-white/5 shadow-2xl relative">
            <div className="w-20 h-20 bg-slate-900 border border-white/5 rounded-full flex items-center justify-center shadow-lg relative">
              <Activity className="w-10 h-10 text-cyan-500/60" />
              <div className="absolute inset-0 border border-cyan-400/20 rounded-full animate-ping"></div>
            </div>
            <div>
              <h2 className="text-xl font-bold text-white mb-2">
                No Active Tropical Cyclones
              </h2>
              <p className="text-sm text-slate-400 max-w-md mx-auto leading-relaxed">
                There are currently no active tropical cyclones in the Western North Pacific being analyzed across successive model runs. The region remains quiet.
              </p>
            </div>
          </div>
        ) : (
          /* Active Cyclone Tracking Dashboard */
          <div className="grid grid-cols-1 lg:grid-cols-[2.2fr_1fr] gap-5 sm:gap-6 md:gap-8 items-start">
            {/* Left Column: Interactive Leaflet Map View */}
            <div className="custom-glass rounded-2xl sm:rounded-3xl p-2.5 sm:p-3 shadow-2xl border border-white/5 flex flex-col relative min-w-0">
              <div className="border-b border-white/5 px-2 sm:px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400 mb-2">
                <span className="font-bold flex items-center gap-1.5 min-w-0">
                  <MapIcon className="w-4 h-4 text-cyan-400 shrink-0" />
                  <span className="truncate">
                    {isCompositeMode
                      ? "Active Western Pacific Composite Map"
                      : `Cycle Analysis Map (${data.storm_name})`}
                  </span>
                </span>
                <span className="font-mono text-[10px] text-slate-400 font-bold bg-slate-950 px-2.5 py-1 rounded-lg border border-white/5 whitespace-nowrap">
                  Latest:{" "}
                  {isCompositeMode
                    ? compositeData.init_time
                    : data.latest?.init_time || "N/A"}{" "}
                  UTC
                </span>
              </div>

              <TCTrackMap
                ref={mapRef}
                storms={mapStorms}
                selectedHistoryIndex={isCompositeMode ? null : selectedHistoryIndex}
                onSelectHistoryIndex={isCompositeMode ? null : handleSelectHistoryFromMap}
                selectedPoint={currentSelectedPoint}
                defaultShowForecast={false}
                allowForecastToggle={true}
                heightClass="h-[23rem] sm:h-[27rem] md:h-[30rem] lg:h-[32rem]"
                reportTitle="TC POSITION ANALYSIS"
              />
            </div>

            {/* Right Column: Storm Details */}
            <div className="flex flex-col gap-5 sm:gap-6 md:gap-8 min-w-0">
              {isCompositeMode ? (
                <aside className="custom-glass rounded-2xl sm:rounded-3xl p-4 sm:p-5 md:p-6 shadow-2xl border border-white/5 space-y-4">
                  <h2 className="text-xs font-black text-slate-500 uppercase tracking-widest flex items-center gap-1.5">
                    <Globe className="w-4 h-4 text-cyan-400" />
                    <span>Active Systems ({compositeData.storms.length})</span>
                  </h2>
                  <div className="space-y-3">
                    {compositeData.storms.map((storm) => (
                      <button
                        key={storm.track_id}
                        type="button"
                        onClick={() => setSelectedTrackId(storm.track_id)}
                        className="w-full text-left p-3.5 rounded-2xl bg-slate-900/80 hover:bg-slate-900 border border-white/10 hover:border-cyan-400/40 transition-all cursor-pointer space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-black text-sm text-white">
                            {storm.storm_name}
                          </span>
                          <span
                            className={`text-[10px] uppercase font-black px-2 py-0.5 rounded-lg ${getCategoryColorClass(
                              storm.latest?.category
                            )}`}
                          >
                            {storm.latest?.category || "N/A"}
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-x-3 text-[11px] font-mono text-slate-400">
                          <span>
                            {typeof storm.latest?.lat === "number"
                              ? `${storm.latest.lat.toFixed(1)}°N, ${storm.latest.lon.toFixed(1)}°E`
                              : "N/A"}
                          </span>
                          <span>{formatKnots(storm.latest?.wind_kt)}</span>
                          <span>
                            {typeof storm.latest?.pressure_hpa === "number"
                              ? `${storm.latest.pressure_hpa} hPa`
                              : ""}
                          </span>
                        </div>
                      </button>
                    ))}
                  </div>
                </aside>
              ) : (
                /* Storm Parameters Card */
                <aside className="custom-glass rounded-2xl sm:rounded-3xl p-4 sm:p-5 md:p-6 shadow-2xl border border-white/5 space-y-4 relative overflow-hidden">
                  <div className="absolute top-0 right-0 w-24 h-24 bg-cyan-500/5 blur-2xl rounded-full"></div>

                  <div className="flex items-center justify-between">
                    <h2 className="text-xs font-black text-slate-500 uppercase tracking-widest flex items-center gap-1.5">
                      <Layers className="w-4 h-4 text-cyan-400" />
                      <span>
                        {currentSelectedPoint &&
                        selectedHistoryIndex !== data.history.length - 1
                          ? "Selected Cycle Details"
                          : "Storm Details"}
                      </span>
                    </h2>
                    {currentSelectedPoint &&
                      selectedHistoryIndex !== data.history.length - 1 && (
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedHistoryIndex(data.history.length - 1)
                          }
                          className="text-[10px] font-black text-cyan-400 hover:text-cyan-300 cursor-pointer"
                        >
                          Jump to Latest
                        </button>
                      )}
                  </div>

                  <div className="flex items-center justify-between border-b border-white/5 pb-3">
                    <div>
                      <h3 className="text-lg font-black text-white tracking-tight">
                        {data.storm_name}
                      </h3>
                      <span className="text-[10px] font-mono text-slate-500 font-bold uppercase">
                        ATCF: {data.track_id}
                        {(displayedDetails?.cycle || displayedDetails?.init_time)
                          ? ` · ${displayedDetails.cycle || displayedDetails.init_time} UTC`
                          : ""}
                      </span>
                    </div>
                    <span
                      className={`text-[10px] uppercase font-black px-2.5 py-1 rounded-lg ${getCategoryColorClass(
                        displayedDetails?.category
                      )}`}
                    >
                      {displayedDetails?.category || "N/A"}
                    </span>
                  </div>

                  <dl className="grid grid-cols-2 gap-3 sm:gap-4 text-xs md:text-sm">
                    <div className="flex flex-col gap-1 border-r border-white/5 pr-2 min-w-0">
                      <dt className="text-slate-500 font-bold flex items-center gap-1">
                        <Compass className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        <span>Coordinates</span>
                      </dt>
                      <dd className="font-bold text-slate-200 break-words">
                        {typeof displayedDetails?.lat === "number" &&
                        typeof displayedDetails?.lon === "number"
                          ? `${displayedDetails.lat.toFixed(1)}° N, ${displayedDetails.lon.toFixed(1)}° E`
                          : "N/A"}
                      </dd>
                    </div>

                    <div className="flex flex-col gap-1 pl-1 sm:pl-2 min-w-0">
                      <dt className="text-slate-500 font-bold flex items-center gap-1">
                        <Wind className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        <span>Max Winds</span>
                      </dt>
                      <dd className="font-bold text-slate-200 break-words">
                        {formatKnots(displayedDetails?.wind_kt)}
                      </dd>
                    </div>

                    <div className="flex flex-col gap-1 border-r border-white/5 pr-2 border-t border-white/5 pt-2.5 min-w-0">
                      <dt className="text-slate-500 font-bold">Central Pressure</dt>
                      <dd className="font-bold text-slate-200 break-words">
                        {typeof displayedDetails?.pressure_hpa === "number"
                          ? `${displayedDetails.pressure_hpa} hPa`
                          : "N/A"}
                      </dd>
                    </div>

                    <div className="flex flex-col gap-1 pl-1 sm:pl-2 border-t border-white/5 pt-2.5 min-w-0">
                      <dt className="text-slate-500 font-bold">Movement</dt>
                      <dd className="font-bold text-slate-200 leading-tight break-words">
                        {data.latest?.movement || "N/A"}
                      </dd>
                    </div>
                  </dl>

                  <div className="text-[10px] text-slate-500 leading-relaxed border-t border-white/5 pt-3 mt-1 bg-slate-950/20 p-2.5 rounded-xl border border-white/5 flex items-start gap-2">
                    <Info className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                    <span>
                      Click any storm logo along the track on the map to view its cycle popup box and update these parameters.
                    </span>
                  </div>
                </aside>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
};

export default TCPositions;
