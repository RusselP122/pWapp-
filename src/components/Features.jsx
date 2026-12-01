// src/components/Features.jsx
import React, { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  Radio,
  Search,
  X
} from "lucide-react";
import {
  ALL_FEATURES,
  CATEGORIES,
  extractSimplifiedProvinces,
  formatCoords,
  getStormTypeLabel,
  isInsidePar
} from "./home/featuresCatalog";
import ParTacticalStage from "./home/ParTacticalStage";
import { getStormDisplayName } from "../utils/stormNaming";

function useMediaQuery(query) {
  const [matches, setMatches] = useState(() =>
    typeof window !== "undefined" && window.matchMedia
      ? window.matchMedia(query).matches
      : true
  );

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia(query);
    const onChange = () => setMatches(mq.matches);
    onChange();
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, [query]);

  return matches;
}

const Features = () => {
  const shouldReduceMotion = useReducedMotion();
  const isDesktop = useMediaQuery("(min-width: 1024px)");

  const [activeCategory, setActiveCategory] = useState("All");
  const [searchQuery, setSearchQuery] = useState("");
  const [activeId, setActiveId] = useState(ALL_FEATURES[0].id);

  // Live meteorological & geospatial state
  const [provinces, setProvinces] = useState([]);
  const [activeStorms, setActiveStorms] = useState([]);
  const [loadingStorms, setLoadingStorms] = useState(true);
  const [errorStorms, setErrorStorms] = useState(null);
  const [advisoryData, setAdvisoryData] = useState(null);
  const [capAlertCount, setCapAlertCount] = useState(null);
  const [volcanoCounts, setVolcanoCounts] = useState(null);

  // Responsive width measurement for Facebook Page plugin
  const fbWrapRef = useRef(null);
  const [fbWidth, setFbWidth] = useState(460);

  useEffect(() => {
    const el = fbWrapRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const updateWidth = () => {
      const w = Math.floor(el.clientWidth);
      if (w > 0) setFbWidth(Math.min(500, Math.max(260, w)));
    };
    updateWidth();
    const ro = new ResizeObserver(updateWidth);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 1. Live WPAC tropical cyclone feed
  useEffect(() => {
    const controller = new AbortController();
    fetch("https://api.knackwx.com/atcf/v2", { signal: controller.signal })
      .then((res) => {
        if (!res.ok) throw new Error("Failed to fetch active storm data");
        return res.json();
      })
      .then((data) => {
        const wpac = Array.isArray(data)
          ? data.filter((storm) => storm.basin === "WPAC")
          : [];
        setActiveStorms(wpac);
        setLoadingStorms(false);
      })
      .catch((err) => {
        if (err.name === "AbortError") return;
        console.error("Error fetching storms:", err);
        setErrorStorms(err.message);
        setLoadingStorms(false);
      });
    return () => controller.abort();
  }, []);

  // 2. Real Philippine province geometry + live telemetry feeds
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    // Province coastline polygons for 3D tactical map
    fetch("/data/ph_provinces.json", { signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((geo) => {
        if (geo) setProvinces(extractSimplifiedProvinces(geo, 0.045));
      })
      .catch(() => {});

    // AI Multi-Model Rainfall Consensus
    fetch("/data/advisory_data.json", { signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.provinces) setAdvisoryData(data);
      })
      .catch(() => {});

    // Active CAP Advisories count
    fetch("/api/cap-alerts", { signal })
      .then((res) => (res.ok ? res.json() : fetch("/data/cap_alerts.json", { signal }).then((r) => (r.ok ? r.json() : null))))
      .then((json) => {
        const count = json?.data?.alert_count ?? json?.data?.alert_data?.length;
        if (typeof count === "number") setCapAlertCount(count);
      })
      .catch(() => {});

    // Latest PHIVOLCS volcano quake counts
    fetch("/api/volcano-data", { signal })
      .then((res) => (res.ok ? res.json() : fetch("/data/volcano_data.json", { signal }).then((r) => (r.ok ? r.json() : null))))
      .then((json) => {
        const records = json?.records;
        if (Array.isArray(records) && records.length > 0) {
          const latest = records[records.length - 1];
          if (latest?.data) setVolcanoCounts(latest.data);
        }
      })
      .catch(() => {});

    return () => controller.abort();
  }, []);

  // Derive concise real-data summaries for telemetry strip
  const peakAdvisorySummary = useMemo(() => {
    if (!advisoryData?.provinces) return null;
    let maxRain = -1;
    let maxProv = "";
    for (const [prov, info] of Object.entries(advisoryData.provinces)) {
      const mm = Number(info?.rainfall_mm ?? info?.rainfall ?? 0);
      if (mm > maxRain) {
        maxRain = mm;
        maxProv = prov;
      }
    }
    if (!maxProv) return null;
    return {
      province: maxProv,
      rainfallMm: maxRain.toFixed(1),
      initTime: advisoryData.init_time || "Latest Consensus"
    };
  }, [advisoryData]);

  const totalVolcanoQuakes = useMemo(() => {
    if (!volcanoCounts) return null;
    return Object.values(volcanoCounts).reduce(
      (sum, v) => sum + (parseInt(v, 10) || 0),
      0
    );
  }, [volcanoCounts]);

  // Filter features by category + search
  const filteredFeatures = useMemo(() => {
    const query = searchQuery.toLowerCase().trim();
    return ALL_FEATURES.filter((feature) => {
      const matchesCategory =
        activeCategory === "All" || feature.category === activeCategory;
      if (!matchesCategory) return false;
      if (!query) return true;

      return (
        feature.title.toLowerCase().includes(query) ||
        feature.tagline.toLowerCase().includes(query) ||
        feature.description.toLowerCase().includes(query) ||
        feature.tags?.some((t) => t.toLowerCase().includes(query))
      );
    });
  }, [activeCategory, searchQuery]);

  // Ensure activeId stays valid when filtering
  useEffect(() => {
    if (
      filteredFeatures.length > 0 &&
      !filteredFeatures.some((f) => f.id === activeId)
    ) {
      setActiveId(filteredFeatures[0].id);
    }
  }, [filteredFeatures, activeId]);

  const activeFeature = useMemo(
    () =>
      filteredFeatures.find((f) => f.id === activeId) ||
      filteredFeatures[0] ||
      ALL_FEATURES[0],
    [filteredFeatures, activeId]
  );

  const activeFeatureIndex = useMemo(() => {
    const idx = filteredFeatures.findIndex((f) => f.id === activeFeature.id);
    return idx >= 0 ? idx + 1 : 1;
  }, [filteredFeatures, activeFeature]);

  const hasActiveStorms = activeStorms.length > 0;
  const primaryStorm = hasActiveStorms ? activeStorms[0] : null;
  const primaryStormInPar = primaryStorm
    ? isInsidePar(primaryStorm.latitude, primaryStorm.longitude)
    : false;

  const primaryCtaHref = hasActiveStorms ? "/cyclone" : "/radar";
  const primaryCtaLabel = hasActiveStorms
    ? "Track Active Cyclone"
    : "Open Live Radar";

  return (
    <div className="bg-slate-950 text-slate-100 min-h-screen overflow-x-clip">
      {/* =====================================================================
          SECTION 1: FULL-BLEED 3D PAR TACTICAL HERO STAGE
         ===================================================================== */}
      <section className="relative border-b border-white/10">
        {/* Subtle technical coordinate grid backdrop */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-[0.16]"
          style={{
            backgroundImage:
              "linear-gradient(to right, rgba(148,163,184,0.14) 1px, transparent 1px), linear-gradient(to bottom, rgba(148,163,184,0.14) 1px, transparent 1px)",
            backgroundSize: "64px 64px"
          }}
        />

        <div className="relative max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-8 pb-8 lg:py-10 lg:min-h-[600px] lg:max-h-[820px] grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-4 items-center">
          {/* Left Editorial Telemetry Block */}
          <motion.div
            initial={shouldReduceMotion ? false : { opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.55, ease: "easeOut" }}
            className="relative z-20 lg:col-span-5 lg:py-8 space-y-6"
          >
            {/* Telemetry Status Eyebrow (no pill card) */}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono uppercase tracking-[0.18em] text-slate-400">
              <span className="inline-flex items-center gap-2 text-slate-200">
                <span className="relative flex h-2 w-2">
                  <span
                    className={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 ${
                      hasActiveStorms ? "bg-rose-400" : "bg-emerald-400"
                    }`}
                  />
                  <span
                    className={`relative inline-flex rounded-full h-2 w-2 ${
                      hasActiveStorms ? "bg-rose-500" : "bg-emerald-400"
                    }`}
                  />
                </span>
                {loadingStorms
                  ? "SCANNING WPAC BASIN"
                  : hasActiveStorms
                  ? "ACTIVE WPAC SYSTEM"
                  : "WPAC BASIN NORMAL"}
              </span>
              <span className="text-slate-600">/</span>
              <span>PAR MONITOR</span>
            </div>

            {/* Display Headline */}
            <h1 className="font-extrabold tracking-tight text-slate-50 leading-[1.04] text-[clamp(1.9rem,4.7vw,4.1rem)]">
              Philippine
              <span className="block text-sky-400 font-light tracking-[-0.03em]">
                Typhoon/Weather
              </span>
            </h1>

            {/* Concise Mission Lead */}
            <p className="text-sm sm:text-base text-slate-300/90 leading-relaxed max-w-xl">
              Providing unofficial tropical cyclone reports and weather updates.
              Always prioritize proactive preparation but rely on official
              agencies for final guidance.
            </p>

            {/* Direct Command Actions */}
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <a
                href={primaryCtaHref}
                className={`inline-flex items-center gap-2.5 px-5 py-3 text-xs sm:text-sm font-semibold tracking-wide transition-all ${
                  hasActiveStorms
                    ? "bg-rose-500 hover:bg-rose-400 text-slate-950"
                    : "bg-sky-400 hover:bg-sky-300 text-slate-950"
                }`}
              >
                <Radio className="w-4 h-4" />
                <span>{primaryCtaLabel}</span>
                <ArrowRight className="w-4 h-4" />
              </a>

              <a
                href="/forecast"
                className="inline-flex items-center gap-2 px-4 py-3 text-xs sm:text-sm font-medium text-slate-200 border border-white/20 hover:border-sky-400/60 hover:text-sky-300 transition-colors"
              >
                <span>AI 5-Day Forecast</span>
                <ArrowUpRight className="w-4 h-4" />
              </a>

              <a
                href="#observatory"
                className="inline-flex items-center gap-1.5 px-3 py-3 text-xs font-mono uppercase tracking-wider text-slate-400 hover:text-slate-100 transition-colors"
              >
                <span>14 Modules</span>
                <ChevronDown className="w-3.5 h-3.5" />
              </a>
            </div>
          </motion.div>

          {/* Right / Mobile Stacked 3D PAR Tactical Stage */}
          <div className="relative lg:col-span-7 lg:-ml-4">
            {/* Soft Left Edge Blend on Desktop so typography sits effortlessly */}
            <div
              aria-hidden="true"
              className="hidden lg:block pointer-events-none absolute inset-y-0 left-0 w-24 z-10 bg-gradient-to-r from-slate-950 to-transparent"
            />
            <ParTacticalStage
              variant="hero"
              mode={hasActiveStorms ? "cyclone" : "hero"}
              stageView="par"
              accentHex={hasActiveStorms ? "#fb7185" : "#38bdf8"}
              provinces={provinces}
              activeStorms={activeStorms}
              advisoryData={advisoryData}
              telemetryCode={
                hasActiveStorms
                  ? "WPAC TRACKING · ACTIVE"
                  : "PAR MONITOR · WIND STREAMLINES"
              }
              stageHint={
                primaryStorm
                  ? `${primaryStorm.storm_name || primaryStorm.atcf_id} · ${
                      primaryStormInPar ? "INSIDE PAR" : "OUTSIDE PAR"
                    }`
                  : isDesktop
                  ? "Real-time Philippine archipelago & PAR spatial stage — move cursor to tilt"
                  : "Real-time Philippine archipelago & PAR spatial stage"
              }
              className="h-[270px] sm:h-[360px] lg:h-[520px]"
            />
          </div>
        </div>

        {/* Bottom Hairline Live Telemetry Strip (No Cards) */}
        <div className="relative z-20 border-t border-white/10 bg-slate-950/90 backdrop-blur-md">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-px bg-white/10 border-x border-white/10">
              {/* Cell 1: Active Storm / Basin Status */}
              <a
                href={hasActiveStorms ? "/cyclone" : "/outlook"}
                className="bg-slate-950 px-3.5 sm:px-4 py-3.5 flex items-center justify-between gap-3 group hover:bg-slate-900/80 transition-colors"
              >
                <div className="min-w-0">
                  <div className="text-[10px] font-mono uppercase tracking-wider text-slate-500">
                    Western Pacific Basin
                  </div>
                  {loadingStorms ? (
                    <div className="text-xs font-medium text-slate-300 mt-0.5 truncate">
                      Syncing ATCF feed...
                    </div>
                  ) : errorStorms ? (
                    <div className="text-xs font-medium text-slate-300 mt-0.5 truncate">
                      Feed standby · Radar live
                    </div>
                  ) : hasActiveStorms ? (
                    <div className="text-xs font-semibold text-rose-300 mt-0.5 truncate">
                      {(() => {
                        const s = activeStorms[0];
                        const inPar = isInsidePar(s.latitude, s.longitude);
                        const windKmh = Math.round((s.winds * 1.852) / 5) * 5;
                        const { displayName } = getStormDisplayName(
                          s.storm_name,
                          s.cyclone_nature,
                          inPar,
                          s.atcf_id || s.long_atcf_id
                        );
                        return `${displayName} · ${windKmh} km/h · ${
                          inPar ? "Inside PAR" : "Outside PAR"
                        }`;
                      })()}
                    </div>
                  ) : (
                    <div className="text-xs font-medium text-emerald-300 mt-0.5 truncate">
                      Clear · 0 active systems in PAR
                    </div>
                  )}
                </div>
                <ArrowUpRight className="w-4 h-4 shrink-0 text-slate-500 group-hover:text-sky-400 transition-colors" />
              </a>

              {/* Cell 2: AI Consensus Rainfall */}
              <a
                href="/weather-advisory"
                className="bg-slate-950 px-3.5 sm:px-4 py-3.5 flex items-center justify-between gap-3 group hover:bg-slate-900/80 transition-colors"
              >
                <div className="min-w-0">
                  <div className="text-[10px] font-mono uppercase tracking-wider text-slate-500">
                    AI Rainfall Consensus
                  </div>
                  <div className="text-xs font-medium text-slate-200 mt-0.5 truncate">
                    {peakAdvisorySummary
                      ? `Peak ${peakAdvisorySummary.rainfallMm} mm · ${peakAdvisorySummary.province}`
                      : "ECMWF AIFS & AI-GFS Active"}
                  </div>
                </div>
                <ArrowUpRight className="w-4 h-4 shrink-0 text-slate-500 group-hover:text-sky-400 transition-colors" />
              </a>

              {/* Cell 3: CAP Advisories */}
              <a
                href="/alert"
                className="bg-slate-950 px-3.5 sm:px-4 py-3.5 flex items-center justify-between gap-3 group hover:bg-slate-900/80 transition-colors"
              >
                <div className="min-w-0">
                  <div className="text-[10px] font-mono uppercase tracking-wider text-slate-500">
                    PRSD Weather Alerts
                  </div>
                  <div className="text-xs font-medium text-slate-200 mt-0.5 truncate">
                    {capAlertCount !== null
                      ? `${capAlertCount} active advisory bulletin${capAlertCount === 1 ? "" : "s"}`
                      : "Thunderstorm & rainfall watch"}
                  </div>
                </div>
                <ArrowUpRight className="w-4 h-4 shrink-0 text-slate-500 group-hover:text-sky-400 transition-colors" />
              </a>

              {/* Cell 4: Seismic & Volcanoes */}
              <a
                href="/volcanoes"
                className="bg-slate-950 px-3.5 sm:px-4 py-3.5 flex items-center justify-between gap-3 group hover:bg-slate-900/80 transition-colors"
              >
                <div className="min-w-0">
                  <div className="text-[10px] font-mono uppercase tracking-wider text-slate-500">
                    PHIVOLCS Telemetry
                  </div>
                  <div className="text-xs font-medium text-slate-200 mt-0.5 truncate">
                    {totalVolcanoQuakes !== null
                      ? `${totalVolcanoQuakes} logged volcanic quakes · Live`
                      : "Volcanoes & 60s seismic stream"}
                  </div>
                </div>
                <ArrowUpRight className="w-4 h-4 shrink-0 text-slate-500 group-hover:text-sky-400 transition-colors" />
              </a>
            </div>
          </div>
        </div>

        {/* Multi-storm inline banner if > 0 active storms */}
        {hasActiveStorms && (
          <div className="border-t border-rose-500/20 bg-rose-950/20">
            <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
              <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
                {activeStorms.map((storm) => {
                  const inPar = isInsidePar(storm.latitude, storm.longitude);
                  const windKmh = Math.round((storm.winds * 1.852) / 5) * 5;
                  const { displayName } = getStormDisplayName(
                    storm.storm_name,
                    storm.cyclone_nature,
                    inPar,
                    storm.atcf_id || storm.long_atcf_id
                  );
                  return (
                    <a
                      key={storm.long_atcf_id || storm.atcf_id}
                      href="/cyclone"
                      className="inline-flex items-center gap-2 text-rose-200 hover:text-white transition-colors"
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-rose-400" />
                      <span className="font-semibold">{displayName}</span>
                      <span className="text-slate-400">
                        {getStormTypeLabel(storm.cyclone_nature)} · {windKmh} km/h ·{" "}
                        {storm.pressure} hPa · {formatCoords(storm.latitude, storm.longitude)}
                      </span>
                    </a>
                  );
                })}
              </div>
              <a
                href="/tc-info"
                className="text-rose-300 hover:text-rose-200 underline underline-offset-4"
              >
                Full TC Bulletin →
              </a>
            </div>
          </div>
        )}
      </section>

      {/* =====================================================================
          SECTION 2: INTERACTIVE SPATIAL OBSERVATORY (ZERO CARDS)
         ===================================================================== */}
      <section
        id="observatory"
        className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-14 sm:py-20"
      >
        {/* Observatory Header & Command Filter Bar */}
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6 pb-6 border-b border-white/10">
          <div>
            <div className="text-[11px] font-mono uppercase tracking-[0.2em] text-sky-400 mb-2">
              Spatial Observatory · {filteredFeatures.length} of {ALL_FEATURES.length} Modules
            </div>
            <h2 className="text-2xl sm:text-3xl md:text-4xl font-bold tracking-tight text-slate-50">
              Select a Telemetry Layer
            </h2>
            <p className="text-xs sm:text-sm text-slate-400 mt-1.5 max-w-xl">
              {isDesktop
                ? "Hover or focus any instrument row to shift the live 3D Philippine map stage."
                : "Tap any module to preview its live 3D Philippine spatial view and launch."}
            </p>
          </div>

          {/* Hairline Search Input */}
          <div className="relative w-full lg:w-80">
            <Search className="absolute left-0 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter (radar, cyclone, volcano, ECMWF)..."
              aria-label="Filter weather and hazard modules"
              className="w-full bg-transparent border-b border-white/20 focus:border-sky-400 text-sm text-slate-100 placeholder-slate-500 pl-7 pr-8 py-2.5 outline-none transition-colors"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                aria-label="Clear filter"
                className="absolute right-0 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-100 p-1 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {/* Category Underline Tabs */}
        <div className="flex items-center gap-6 overflow-x-auto scrollbar-hide border-b border-white/10 mb-8 lg:mb-10">
          {CATEGORIES.map((category) => {
            const isActive = activeCategory === category;
            return (
              <button
                key={category}
                type="button"
                onClick={() => setActiveCategory(category)}
                className={`relative py-3.5 text-xs sm:text-sm font-medium whitespace-nowrap transition-colors cursor-pointer ${
                  isActive ? "text-slate-50" : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <span>{category}</span>
                {isActive && (
                  <motion.span
                    layoutId="categoryUnderline"
                    transition={{ type: "spring", stiffness: 360, damping: 32 }}
                    className="absolute inset-x-0 bottom-0 h-[2px] bg-sky-400"
                  />
                )}
              </button>
            );
          })}
        </div>

        {/* Empty Search State */}
        {filteredFeatures.length === 0 ? (
          <div className="py-16 border-b border-white/10 text-center max-w-md mx-auto">
            <p className="text-sm text-slate-300 mb-3">
              No telemetry modules matched “{searchQuery}”.
            </p>
            <button
              type="button"
              onClick={() => {
                setSearchQuery("");
                setActiveCategory("All");
              }}
              className="text-xs font-mono uppercase tracking-wider text-sky-400 hover:text-sky-300 border border-sky-400/40 px-4 py-2 cursor-pointer"
            >
              Reset Filter
            </button>
          </div>
        ) : (
          /* Split Observatory Grid: Left Kinetic Index, Right Sticky 3D Stage */
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-start">
            {/* LEFT: Hairline Kinetic Capability List */}
            <div className="lg:col-span-5 divide-y divide-white/10 border-t border-b border-white/10">
              {filteredFeatures.map((feature, idx) => {
                const IconComponent = feature.icon;
                const isSelected = activeFeature.id === feature.id;
                const numLabel = String(idx + 1).padStart(2, "0");

                return (
                  <div
                    key={feature.id}
                    onMouseEnter={() => {
                      if (isDesktop) setActiveId(feature.id);
                    }}
                    onFocus={() => setActiveId(feature.id)}
                    onClick={() => setActiveId(feature.id)}
                    className={`relative py-4 sm:py-5 transition-colors cursor-pointer ${
                      isSelected ? "bg-white/[0.025]" : "hover:bg-white/[0.015]"
                    }`}
                  >
                    {/* Active Vertical Accent Bar */}
                    {isSelected && (
                      <motion.span
                        layoutId="observatoryActiveBar"
                        transition={{ type: "spring", stiffness: 320, damping: 30 }}
                        className="absolute left-0 top-0 bottom-0 w-[2px]"
                        style={{ backgroundColor: feature.accentHex }}
                      />
                    )}

                    <div className="pl-3.5 pr-1">
                      {/* Row Header */}
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-start gap-3 min-w-0">
                          <span
                            className="text-[11px] font-mono pt-1 shrink-0 transition-colors"
                            style={{
                              color: isSelected ? feature.accentHex : "#64748b"
                            }}
                          >
                            {numLabel}
                          </span>
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <h3
                                className={`text-sm sm:text-base font-semibold tracking-tight transition-colors ${
                                  isSelected ? "text-slate-50" : "text-slate-200"
                                }`}
                              >
                                {feature.title}
                              </h3>
                              <span className="text-[10px] font-mono uppercase tracking-wider text-slate-500">
                                {feature.badge}
                              </span>
                            </div>
                            <p className="text-xs text-slate-400 mt-0.5 leading-snug">
                              {feature.tagline}
                            </p>
                          </div>
                        </div>

                        <a
                          href={feature.link}
                          onClick={(e) => e.stopPropagation()}
                          aria-label={feature.linkText}
                          className="shrink-0 p-1.5 text-slate-400 hover:text-sky-300 transition-colors"
                        >
                          <ArrowUpRight className="w-4 h-4" />
                        </a>
                      </div>

                      {/* Expanded Details + Inline Mobile 3D Stage */}
                      <AnimatePresence initial={false}>
                        {isSelected && (
                          <motion.div
                            key={`${feature.id}-detail`}
                            initial={
                              shouldReduceMotion
                                ? { opacity: 1 }
                                : { opacity: 0, height: 0 }
                            }
                            animate={{ opacity: 1, height: "auto" }}
                            exit={
                              shouldReduceMotion
                                ? { opacity: 0 }
                                : { opacity: 0, height: 0 }
                            }
                            transition={{ duration: 0.25, ease: "easeOut" }}
                            className="overflow-hidden"
                          >
                            <div className="pt-3 pl-7 space-y-3">
                              {/* Mobile/Tablet Inline 3D Stage (only mounted when < lg) */}
                              {!isDesktop && (
                                <div className="pt-1 pb-2">
                                  <ParTacticalStage
                                    variant="observatory"
                                    mode={feature.id}
                                    stageView={feature.stageView}
                                    accentHex={feature.accentHex}
                                    provinces={provinces}
                                    activeStorms={activeStorms}
                                    advisoryData={advisoryData}
                                    volcanoCounts={volcanoCounts}
                                    telemetryCode={feature.telemetryCode}
                                    stageHint={feature.stageHint}
                                    className="h-[250px] sm:h-[320px]"
                                  />
                                </div>
                              )}

                              <p className="text-xs text-slate-300/90 leading-relaxed">
                                {feature.description}
                              </p>

                              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                                <div className="flex items-center gap-2 text-[10px] font-mono text-slate-400">
                                  <IconComponent
                                    className="w-3.5 h-3.5 shrink-0"
                                    style={{ color: feature.accentHex }}
                                  />
                                  <span className="truncate">
                                    {feature.tags?.join(" · ")}
                                  </span>
                                </div>

                                <a
                                  href={feature.link}
                                  onClick={(e) => e.stopPropagation()}
                                  className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wide transition-colors"
                                  style={{ color: feature.accentHex }}
                                >
                                  <span>{feature.linkText}</span>
                                  <ArrowRight className="w-3.5 h-3.5" />
                                </a>
                              </div>
                            </div>
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* RIGHT (Desktop >= lg): Sticky 3D Tactical Stage */}
            {isDesktop && (
              <div className="hidden lg:block lg:col-span-7 lg:sticky lg:top-24">
                {/* Instrument Top Header */}
                <div className="flex items-center justify-between gap-4 pb-3 border-b border-white/10 mb-4">
                  <div className="flex items-center gap-3 min-w-0">
                    <span
                      className="text-xs font-mono font-bold"
                      style={{ color: activeFeature.accentHex }}
                    >
                      {String(activeFeatureIndex).padStart(2, "0")} /{" "}
                      {String(filteredFeatures.length).padStart(2, "0")}
                    </span>
                    <span className="text-slate-600">·</span>
                    <span className="text-sm font-semibold text-slate-100 truncate">
                      {activeFeature.title}
                    </span>
                  </div>

                  <a
                    href={activeFeature.link}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition-opacity hover:opacity-90 shrink-0"
                    style={{ backgroundColor: activeFeature.accentHex }}
                  >
                    <span>{activeFeature.linkText}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </a>
                </div>

                {/* Live 3D Tilted PAR / Archipelago Stage */}
                <ParTacticalStage
                  variant="observatory"
                  mode={activeFeature.id}
                  stageView={activeFeature.stageView}
                  accentHex={activeFeature.accentHex}
                  provinces={provinces}
                  activeStorms={activeStorms}
                  advisoryData={advisoryData}
                  volcanoCounts={volcanoCounts}
                  telemetryCode={activeFeature.telemetryCode}
                  stageHint={activeFeature.stageHint}
                  className="h-[480px] xl:h-[530px]"
                />

                {/* Minimal Instrument Footer Strip */}
                <div className="flex items-center justify-between gap-4 pt-3 mt-3 border-t border-white/10 text-[11px] font-mono text-slate-400">
                  <span className="truncate">
                    {activeFeature.tags?.join("  /  ")}
                  </span>
                  <span className="shrink-0 text-slate-300">
                    {activeFeature.id === "weather-advisory" && peakAdvisorySummary
                      ? `MAX 24H: ${peakAdvisorySummary.rainfallMm} mm (${peakAdvisorySummary.province})`
                      : activeFeature.id === "volcanoes" && totalVolcanoQuakes !== null
                      ? `LOGGED VOLCANIC QUAKES: ${totalVolcanoQuakes}`
                      : activeFeature.stageView === "par"
                      ? "FRAMING: PAR DOMAIN"
                      : "FRAMING: ARCHIPELAGO"}
                  </span>
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* =====================================================================
          SECTION 3: COMMUNITY FIELD DISPATCH (NO MACOS WINDOW / NO CARDS)
         ===================================================================== */}
      <section className="border-t border-white/10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-16 sm:py-20 grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
          <div className="lg:col-span-5 space-y-5">
            <div className="inline-flex items-center gap-2 text-[11px] font-mono uppercase tracking-[0.18em] text-sky-400">
              <span className="w-2 h-2 rounded-full bg-sky-400 animate-pulse" />
              <span>Community Field Dispatch</span>
            </div>

            <h2 className="text-2xl sm:text-3xl md:text-4xl font-bold tracking-tight text-slate-50 leading-tight">
              Ground Reports &amp;{" "}
              <span className="text-sky-400 font-light">Early Storm Updates</span>
            </h2>

            <p className="text-sm text-slate-400 leading-relaxed">
              Follow real-time community weather postings, localized rainfall
              reports, and rapid storm developments shared across Luzon, Visayas,
              and Mindanao.
            </p>

            <div className="border-t border-white/10 pt-4 space-y-2.5 text-xs sm:text-sm text-slate-300">
              <div className="flex items-center gap-3">
                <span className="font-mono text-sky-400">01</span>
                <span>Severe cyclone track shifts &amp; PSWS signal updates</span>
              </div>
              <div className="flex items-center gap-3">
                <span className="font-mono text-sky-400">02</span>
                <span>Provincial ground conditions &amp; field observations</span>
              </div>
            </div>

            <div className="pt-2">
              <a
                href="https://www.facebook.com/profile.php?id=100092463782813"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2.5 bg-blue-600 hover:bg-blue-500 text-white px-5 py-3 text-xs sm:text-sm font-semibold tracking-wide transition-colors"
              >
                <svg className="w-4 h-4 fill-current" viewBox="0 0 24 24">
                  <path d="M22 12c0-5.52-4.48-10-10-10S2 6.48 2 12c0 4.84 3.44 8.87 8 9.8V15H8v-3h2V9.5C10 7.57 11.57 6 13.5 6H16v3h-2c-.55 0-1 .45-1 1v2h3v3h-3v6.95c4.56-.93 8-4.96 8-9.75z" />
                </svg>
                <span>Follow Facebook Page</span>
                <ArrowUpRight className="w-4 h-4" />
              </a>
            </div>
          </div>

          <div className="lg:col-span-7 flex justify-center lg:justify-end">
            <div
              ref={fbWrapRef}
              className="w-full max-w-[500px] border border-white/10 bg-slate-900/40"
            >
              <div className="flex items-center justify-between px-4 py-2.5 border-b border-white/10 text-[10px] font-mono uppercase tracking-wider text-slate-400">
                <span>Live Social Stream</span>
                <span className="text-sky-400">FB · PHILIPPINE TYPHOON/WEATHER</span>
              </div>

              <div className="w-full flex justify-center bg-slate-950 overflow-hidden min-h-[480px]">
                <iframe
                  src={`https://www.facebook.com/plugins/page.php?href=https%3A%2F%2Fwww.facebook.com%2Fprofile.php%3Fid%3D100092463782813&tabs=timeline&width=${fbWidth}&height=500&small_header=false&adapt_container_width=true&hide_cover=false&show_facepile=true&appId`}
                  width={fbWidth}
                  height="500"
                  style={{ border: "none", overflow: "hidden" }}
                  scrolling="no"
                  frameBorder="0"
                  allowFullScreen={true}
                  allow="autoplay; clipboard-write; encrypted-media; picture-in-picture; web-share"
                  className="max-w-full h-[500px]"
                  title="Facebook Page Feed"
                />
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};

export default Features;
