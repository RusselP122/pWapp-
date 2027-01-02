import React, { useEffect, useLayoutEffect, useRef, useState, useMemo, useCallback } from "react";
import {
    Play,
    Pause,
    ChevronLeft,
    ChevronRight,
    Download,
    Maximize2,
    Loader2,
    AlertCircle,
    Clock,
    Compass,
    Grid,
    RefreshCw,
} from "lucide-react";
import {
    MODEL_DISPLAY_NAMES,
    PRESSURE_RANGES,
    MOBILE_BREAKPOINT_PX,
    MOBILE_INSET_MARGINS,
    THUMB_MARGINS,
    TRACK_BASINS,
    DEFAULT_CAMERA,
    getBasinAspect,
    buildBasinPlot,
    drawOurForecastMap,
    formatCycleBadge,
    formatOurMapTimestamps,
    renderExportPngBlob,
    renderComparisonGridPngBlob,
} from "../../utils/forecastTracksCanvas.js";

const MAX_GRID_CARD_PIXELS = 1_500_000;
import {
    loadMapLayers,
    loadModelTrackRun,
    normalizeCycleStamp,
} from "../../utils/forecastDataStore.js";

function GridCard({
    modelKey,
    modelInfo,
    run,
    loading,
    error,
    layers,
    basin,
    leadHour,
    showPar,
    showMean,
    usePht,
    selectedCycleTime,
    onOpenModel,
    onRetryModel,
}) {
    const canvasRef = useRef(null);
    const cardRef = useRef(null);
    const [visible, setVisible] = useState(true);
    const [saving, setSaving] = useState(false);
    const [isMobileCard, setIsMobileCard] = useState(() =>
        typeof window !== "undefined" ? window.innerWidth < MOBILE_BREAKPOINT_PX : false
    );

    const modelDisplay = MODEL_DISPLAY_NAMES[modelKey] || modelInfo?.name || modelKey;
    const clampedLead = run ? Math.min(leadHour, run.maxLead || 0) : 0;
    const isCapped = Boolean(run && leadHour > (run.maxLead || 0));

    const plot = useMemo(
        () => buildBasinPlot(run, basin.box, clampedLead),
        [run, basin.box, clampedLead]
    );

    const targetStamp = normalizeCycleStamp(selectedCycleTime);
    const runStamp = run?.runIso ? normalizeCycleStamp(run.runIso) : "";
    const cycleDiffers = Boolean(run && targetStamp && runStamp && targetStamp !== runStamp);

    // Defer redraws & release offscreen VRAM for offscreen cards on mobile
    useEffect(() => {
        const el = cardRef.current;
        if (!el || typeof IntersectionObserver === "undefined") return;
        const obs = new IntersectionObserver(
            ([entry]) => setVisible(entry.isIntersecting),
            { rootMargin: "200px" }
        );
        obs.observe(el);
        return () => obs.disconnect();
    }, []);

    useEffect(() => {
        if (visible) return;
        const canvas = canvasRef.current;
        if (canvas) {
            canvas.width = 0;
            canvas.height = 0;
        }
    }, [visible]);

    useLayoutEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas || !layers || !visible) return;

        const render = (entry) => {
            const rect = canvas.getBoundingClientRect();
            const w = rect.width || canvas.clientWidth;
            const h = rect.height || canvas.clientHeight;
            if (!w || !h) return;

            const cardMobile = w < MOBILE_BREAKPOINT_PX;
            setIsMobileCard((prev) => (prev === cardMobile ? prev : cardMobile));

            const rawDpr = Math.min(3, window.devicePixelRatio || 1);
            const areaCapDpr = Math.sqrt(MAX_GRID_CARD_PIXELS / Math.max(1, w * h));
            const dpSize = entry?.devicePixelContentBoxSize?.[0];
            const trustDp =
                dpSize &&
                rawDpr <= areaCapDpr &&
                Math.abs(dpSize.inlineSize / w - rawDpr) < 0.25 &&
                Math.abs(dpSize.blockSize / h - rawDpr) < 0.25;
            let devW;
            let devH;
            if (trustDp) {
                devW = Math.max(1, Math.round(dpSize.inlineSize));
                devH = Math.max(1, Math.round(dpSize.blockSize));
            } else {
                const capDpr = Math.min(rawDpr, areaCapDpr);
                devW = Math.max(1, Math.round(w * capDpr));
                devH = Math.max(1, Math.round(h * capDpr));
            }
            const effDpr = devW / w;

            if (canvas.width !== devW || canvas.height !== devH) {
                canvas.width = devW;
                canvas.height = devH;
            }
            const ctx = canvas.getContext("2d");
            if (!ctx) return;
            ctx.setTransform(effDpr, 0, 0, effDpr, 0, 0);
            drawOurForecastMap(
                ctx,
                w,
                h,
                basin.box,
                plot,
                layers.atlasPaths,
                layers.provincesPath,
                {
                    showPar,
                    showMean,
                    showLegend: false,
                    showMetaStamp: false,
                    showTitle: false,
                    margins: cardMobile ? MOBILE_INSET_MARGINS : THUMB_MARGINS,
                    scaleFactor: cardMobile ? 1.0 : 0.9,
                    useBasemapCache: true,
                    dpr: effDpr,
                    camera: DEFAULT_CAMERA,
                    insetAxes: cardMobile,
                    backdropColor: "#ffffff",
                }
            );
        };

        render(null);
        const ro = new ResizeObserver((entries) => render(entries[0]));
        try {
            ro.observe(canvas, { box: "device-pixel-content-box" });
        } catch {
            ro.observe(canvas);
        }
        return () => ro.disconnect();
    }, [layers, basin.box, plot, showPar, showMean, visible]);

    const handleSaveSingle = async (e) => {
        e.stopPropagation();
        if (!run || !layers || saving) return;
        setSaving(true);
        try {
            const timestamps = formatOurMapTimestamps(run.initMs ?? NaN, clampedLead, usePht);
            const blob = await renderExportPngBlob({
                box: basin.box,
                plot,
                atlasPaths: layers.atlasPaths,
                provincesPath: layers.provincesPath,
                modelDisplay,
                totalMembers: run.configuredTotalMembers || run.totalMembers,
                basinName: basin.name,
                timestamps,
                leadHour: clampedLead,
                showPar,
                showMean,
            });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            const stamp = run.runIso ? run.runIso.slice(0, 13).replace(/[-T]/g, "") + "Z" : "latest";
            a.href = url;
            a.download = `PhWeather-${modelKey}-${basin.id}-${stamp}-${clampedLead}h.png`;
            a.click();
            window.setTimeout(() => URL.revokeObjectURL(url), 60000);
        } finally {
            setSaving(false);
        }
    };

    const geoAspect = getBasinAspect(basin.box);
    const thumbAspect = isMobileCard
        ? geoAspect
        : (360 + THUMB_MARGINS.left + THUMB_MARGINS.right) /
          (360 / geoAspect + THUMB_MARGINS.top + THUMB_MARGINS.bottom);

    return (
        <div
            ref={cardRef}
            className="custom-glass rounded-2xl p-2.5 sm:p-3.5 flex flex-col gap-2.5 border border-white/10 hover:border-cyan-400/40 transition-all shadow-xl min-w-0"
        >
            {/* Card Header */}
            <div className="flex items-start justify-between gap-2 min-w-0">
                <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs font-black text-white truncate">
                            {modelInfo?.name || modelDisplay}
                        </span>
                        <span className="text-[9px] uppercase font-bold text-slate-400 bg-slate-950 px-1.5 py-0.5 rounded border border-white/5">
                            {modelInfo?.shortType || "ENS"}
                        </span>
                        {cycleDiffers && (
                            <span
                                className="text-[9px] font-bold text-amber-300 bg-amber-500/10 border border-amber-400/30 px-1.5 py-0.5 rounded"
                                title="This model serves its latest available run"
                            >
                                Latest
                            </span>
                        )}
                        {isCapped && (
                            <span className="text-[9px] font-mono font-bold text-cyan-300 bg-cyan-500/10 border border-cyan-400/30 px-1.5 py-0.5 rounded">
                                Max +{run.maxLead}h
                            </span>
                        )}
                    </div>
                    <div className="text-[10px] font-mono text-slate-400 mt-0.5 truncate">
                        {run
                            ? `${formatCycleBadge(run.initMs, usePht)} · ${plot.count.toLocaleString()} ${plot.count === 1 ? "track" : "tracks"} · ${
                                  plot.minPressureHpa !== null ? `${plot.minPressureHpa.toFixed(0)} hPa` : "Quiet"
                              }`
                            : loading
                            ? "Loading run..."
                            : "Unavailable"}
                    </div>
                </div>
            </div>

            {/* Live Canvas Thumbnail (full-bleed edge-to-edge on mobile, valid DOM with sibling error overlay) */}
            <div className="-mx-2.5 sm:mx-0 relative">
                <button
                    type="button"
                    onClick={() => onOpenModel(modelKey)}
                    className="relative block w-full bg-white rounded-none sm:rounded-xl overflow-hidden border-y sm:border border-slate-700/70 shadow-inner cursor-pointer group/card focus:outline-none focus:ring-2 focus:ring-cyan-400/60"
                    style={{ aspectRatio: thumbAspect }}
                    title={`Open ${modelInfo?.name || modelDisplay} in interactive viewer`}
                >
                    <canvas
                        ref={canvasRef}
                        className="block w-full h-full"
                        aria-label={`${modelDisplay} forecast comparison map`}
                    />

                    {loading && (
                        <div className="absolute inset-0 flex items-center justify-center bg-slate-950/70 backdrop-blur-[2px]">
                            <Loader2 className="w-6 h-6 text-cyan-400 animate-spin" />
                        </div>
                    )}

                    <span className="hidden sm:flex absolute bottom-1.5 right-1.5 px-2 py-1 rounded-lg bg-slate-950/80 text-white text-[10px] font-bold items-center gap-1 opacity-0 group-hover/card:opacity-100 transition-opacity border border-white/10">
                        <Maximize2 className="w-3 h-3 text-cyan-400" />
                        <span>Open</span>
                    </span>
                </button>

                {error && !loading && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-slate-950/85 p-3 text-center rounded-none sm:rounded-xl">
                        <AlertCircle className="w-6 h-6 text-amber-400" />
                        <span className="text-[10px] font-bold text-slate-300">{error}</span>
                        <button
                            type="button"
                            onClick={() => onRetryModel(modelKey)}
                            className="px-2.5 py-1 rounded bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/40 text-cyan-300 text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer"
                        >
                            <RefreshCw className="w-3 h-3" /> Retry
                        </button>
                    </div>
                )}
            </div>

            {/* Card Footer Actions */}
            <div className="flex items-center justify-between gap-2">
                <button
                    type="button"
                    onClick={() => onOpenModel(modelKey)}
                    className="flex-1 min-h-[34px] px-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-white/10 text-[11px] font-bold text-slate-200 hover:text-white cursor-pointer flex items-center justify-center gap-1.5 transition"
                >
                    <Maximize2 className="w-3 h-3 text-cyan-400" />
                    <span>Inspect</span>
                </button>
                <button
                    type="button"
                    disabled={!run || !layers || saving}
                    onClick={handleSaveSingle}
                    className="min-h-[34px] px-2.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/30 border border-cyan-400/40 text-[11px] font-black text-cyan-200 disabled:opacity-40 cursor-pointer flex items-center gap-1.5 transition"
                    title="Save full-resolution PNG at this hour"
                >
                    {saving ? <Loader2 className="w-3 h-3 animate-spin" /> : <Download className="w-3 h-3" />}
                    <span>PNG</span>
                </button>
            </div>
        </div>
    );
}

export default function ComparisonGrid({
    modelKeys,
    modelInfoMap,
    selectedCycleTime = null,
    horizon,
    basinKey,
    onBasinChange,
    leadHour,
    onLeadHourChange,
    showPar,
    onTogglePar,
    showMean,
    onToggleMean,
    usePht,
    onTogglePht,
    onOpenModel,
}) {
    const [layers, setLayers] = useState(null);
    const [runsByModel, setRunsByModel] = useState({});
    const [loadingByModel, setLoadingByModel] = useState({});
    const [errorsByModel, setErrorsByModel] = useState({});
    const [isPlaying, setIsPlaying] = useState(false);
    const [activeOnly, setActiveOnly] = useState(false);
    const [exportingAll, setExportingAll] = useState(false);

    const maxHour = horizon === "5day" ? 120 : 360;
    const clampedLead = Math.min(leadHour, maxHour);
    const basin = TRACK_BASINS[basinKey] || TRACK_BASINS.wp;
    const [bW, bS, bE, bN] = basin.box;
    const basinOverlapsPar = bE >= 115 && bW <= 135 && bN >= 5 && bS <= 25;

    useEffect(() => {
        let cancelled = false;
        loadMapLayers()
            .then((loaded) => {
                if (!cancelled) setLayers(loaded);
            })
            .catch(() => {});
        return () => {
            cancelled = true;
        };
    }, []);

    const fetchModel = useCallback(
        (mk, forceRefresh = false) => {
            setLoadingByModel((prev) => ({ ...prev, [mk]: true }));
            setErrorsByModel((prev) => ({ ...prev, [mk]: "" }));
            loadModelTrackRun({ modelKey: mk, selectedCycleTime, forceRefresh })
                .then((run) => {
                    setRunsByModel((prev) => ({ ...prev, [mk]: run }));
                    setLoadingByModel((prev) => ({ ...prev, [mk]: false }));
                })
                .catch((err) => {
                    setErrorsByModel((prev) => ({
                        ...prev,
                        [mk]: err?.message || "Failed to load",
                    }));
                    setLoadingByModel((prev) => ({ ...prev, [mk]: false }));
                });
        },
        [selectedCycleTime]
    );

    // Load fast models immediately; fnv3_large runs on its dedicated heavy worker lane
    useEffect(() => {
        setIsPlaying(false);
        modelKeys.forEach((mk) => fetchModel(mk, false));
    }, [modelKeys, fetchModel]);

    // Synchronized playback loop across all 7 models
    useEffect(() => {
        if (!isPlaying) return;
        if (clampedLead >= maxHour) {
            setIsPlaying(false);
            return;
        }
        const t = window.setTimeout(() => {
            onLeadHourChange(Math.min(maxHour, clampedLead + 6));
        }, 550);
        return () => window.clearTimeout(t);
    }, [isPlaying, clampedLead, maxHour, onLeadHourChange]);

    const visibleModelKeys = useMemo(() => {
        if (!activeOnly) return modelKeys;
        return modelKeys.filter((mk) => {
            const run = runsByModel[mk];
            if (!run) return true;
            return buildBasinPlot(run, basin.box, Math.min(clampedLead, run.maxLead || 0)).count > 0;
        });
    }, [activeOnly, modelKeys, runsByModel, basin.box, clampedLead]);

    const handleSaveComparisonPng = async () => {
        if (!layers || exportingAll) return;
        setIsPlaying(false);
        setExportingAll(true);
        try {
            const items = modelKeys.map((mk) => {
                const run = runsByModel[mk] || null;
                const lead = run ? Math.min(clampedLead, run.maxLead || 0) : 0;
                return {
                    modelKey: mk,
                    modelDisplay: MODEL_DISPLAY_NAMES[mk] || modelInfoMap[mk]?.name || mk,
                    run,
                    plot: buildBasinPlot(run, basin.box, lead),
                };
            });
            const blob = await renderComparisonGridPngBlob({
                items,
                box: basin.box,
                basinName: basin.name,
                leadHour: clampedLead,
                usePht,
                showPar,
                showMean,
                atlasPaths: layers.atlasPaths,
                provincesPath: layers.provincesPath,
            });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `PhWeather-Comparison-${basin.id}-${clampedLead}h.png`;
            a.click();
            window.setTimeout(() => URL.revokeObjectURL(url), 60000);
        } finally {
            setExportingAll(false);
        }
    };

    const anyLoaded = modelKeys.some((mk) => Boolean(runsByModel[mk]));

    return (
        <div className="flex flex-col gap-4">
            {/* Synchronized Master Toolbar */}
            <div className="custom-glass rounded-2xl p-3 sm:p-4 flex flex-col gap-3 border border-white/10 shadow-xl">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                        <Grid className="w-4 h-4 text-cyan-400 shrink-0" />
                        <h3 className="text-xs font-black uppercase text-white tracking-wider">
                            Live Multi-Model Comparison ({clampedLead === 0 ? "0h" : `0–${clampedLead}h`})
                        </h3>
                    </div>

                    <button
                        type="button"
                        disabled={!layers || !anyLoaded || exportingAll}
                        onClick={handleSaveComparisonPng}
                        className="w-full sm:w-auto justify-center whitespace-nowrap min-h-[36px] px-3 py-1.5 rounded-xl bg-cyan-500/20 hover:bg-cyan-500/35 border border-cyan-400/50 text-[11px] font-black text-cyan-200 disabled:opacity-40 cursor-pointer flex items-center gap-1.5 transition"
                    >
                        {exportingAll ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                            <Download className="w-3.5 h-3.5" />
                        )}
                        <span>Save Comparison PNG (+{clampedLead}h)</span>
                    </button>
                </div>

                {/* Shared Filter Controls */}
                <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2">
                    <div className="flex items-center gap-2 w-full sm:w-auto min-w-0">
                        <Compass className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                        <select
                            id="comparison-basin-select"
                            name="comparisonBasin"
                            value={basinKey}
                            onChange={(e) => {
                                setIsPlaying(false);
                                onBasinChange(e.target.value);
                            }}
                            aria-label="Comparison basin"
                            className="w-full sm:w-auto sm:max-w-[210px] min-w-0 bg-slate-900 text-slate-100 text-[11px] font-bold border border-white/10 rounded-lg px-2.5 py-2 sm:py-1.5 focus:outline-none focus:border-cyan-400 cursor-pointer truncate"
                        >
                            {Object.values(TRACK_BASINS).map((b) => (
                                <option key={b.id} value={b.id}>
                                    {b.name}
                                </option>
                            ))}
                        </select>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                        {basinOverlapsPar && (
                            <button
                                type="button"
                                onClick={onTogglePar}
                                aria-pressed={showPar}
                                className={`min-h-[32px] px-2.5 rounded-lg text-[10px] font-black border cursor-pointer ${
                                    showPar
                                        ? "bg-orange-500/15 border-orange-400/50 text-orange-300"
                                        : "bg-slate-900 border-white/10 text-slate-400"
                                }`}
                            >
                                PAR
                            </button>
                        )}

                        <button
                            type="button"
                            onClick={onToggleMean}
                            aria-pressed={showMean}
                            className={`min-h-[32px] px-2.5 rounded-lg text-[10px] font-black border cursor-pointer ${
                                showMean
                                    ? "bg-slate-100/15 border-white/40 text-white"
                                    : "bg-slate-900 border-white/10 text-slate-400"
                            }`}
                        >
                            Mean
                        </button>

                        <button
                            type="button"
                            onClick={onTogglePht}
                            className="min-h-[32px] px-2.5 rounded-lg text-[10px] font-black border bg-slate-900 border-white/10 text-cyan-300 cursor-pointer flex items-center gap-1"
                        >
                            <Clock className="w-3 h-3" />
                            <span>{usePht ? "PHT" : "UTC"}</span>
                        </button>

                        <button
                            type="button"
                            onClick={() => setActiveOnly((v) => !v)}
                            aria-pressed={activeOnly}
                            className={`min-h-[32px] px-2.5 rounded-lg text-[10px] font-black border cursor-pointer ${
                                activeOnly
                                    ? "bg-cyan-500/20 border-cyan-400/50 text-cyan-200"
                                    : "bg-slate-900 border-white/10 text-slate-400 hover:text-slate-200"
                            }`}
                        >
                            Active only
                        </button>
                    </div>
                </div>

                {/* Synchronized Forecast Hour Slider (full-width on mobile) */}
                <div className="flex flex-col sm:flex-row sm:items-center gap-2 pt-2 border-t border-white/5">
                    <div className="w-full sm:flex-1 sm:order-2 flex items-center py-1.5">
                        <input
                            id="comparison-hour-slider"
                            name="comparisonHour"
                            type="range"
                            min={0}
                            max={maxHour}
                            step={6}
                            value={clampedLead}
                            aria-label="Synchronized forecast hour"
                            onChange={(e) => {
                                setIsPlaying(false);
                                onLeadHourChange(e.target.valueAsNumber);
                            }}
                            className="w-full h-2 accent-cyan-400 cursor-pointer"
                        />
                    </div>

                    <div className="flex items-center justify-between sm:justify-start gap-1.5 sm:order-1">
                        <div className="flex items-center gap-1.5">
                            <button
                                type="button"
                                aria-label={isPlaying ? "Pause all models" : "Play all models"}
                                onClick={() => {
                                    if (clampedLead >= maxHour) onLeadHourChange(0);
                                    setIsPlaying((p) => !p);
                                }}
                                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg bg-cyan-500/15 hover:bg-cyan-500/30 border border-cyan-400/40 text-cyan-300 cursor-pointer"
                            >
                                {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                            </button>
                            <button
                                type="button"
                                disabled={clampedLead <= 0}
                                aria-label="Previous 6 hours"
                                onClick={() => {
                                    setIsPlaying(false);
                                    onLeadHourChange(Math.max(0, clampedLead - 6));
                                }}
                                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg bg-slate-900 border border-white/10 text-slate-200 disabled:opacity-35 cursor-pointer"
                            >
                                <ChevronLeft className="w-4 h-4" />
                            </button>
                            <button
                                type="button"
                                disabled={clampedLead >= maxHour}
                                aria-label="Next 6 hours"
                                onClick={() => {
                                    setIsPlaying(false);
                                    onLeadHourChange(Math.min(maxHour, clampedLead + 6));
                                }}
                                className="sm:hidden min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg bg-slate-900 border border-white/10 text-slate-200 disabled:opacity-35 cursor-pointer"
                            >
                                <ChevronRight className="w-4 h-4" />
                            </button>
                        </div>
                        <button
                            type="button"
                            disabled={clampedLead === maxHour}
                            onClick={() => {
                                setIsPlaying(false);
                                onLeadHourChange(maxHour);
                            }}
                            className="sm:hidden min-h-[36px] px-3 rounded-lg bg-slate-900 border border-white/10 text-[10px] font-black text-slate-200 disabled:opacity-40 cursor-pointer"
                        >
                            All {maxHour}h
                        </button>
                    </div>

                    <div className="hidden sm:flex items-center gap-1.5 sm:order-3">
                        <button
                            type="button"
                            disabled={clampedLead >= maxHour}
                            aria-label="Next 6 hours"
                            onClick={() => {
                                setIsPlaying(false);
                                onLeadHourChange(Math.min(maxHour, clampedLead + 6));
                            }}
                            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg bg-slate-900 border border-white/10 text-slate-200 disabled:opacity-35 cursor-pointer"
                        >
                            <ChevronRight className="w-4 h-4" />
                        </button>
                        <button
                            type="button"
                            disabled={clampedLead === maxHour}
                            onClick={() => {
                                setIsPlaying(false);
                                onLeadHourChange(maxHour);
                            }}
                            className="min-h-[36px] px-3 rounded-lg bg-slate-900 border border-white/10 text-[10px] font-black text-slate-200 disabled:opacity-40 cursor-pointer"
                        >
                            All {maxHour}h
                        </button>
                    </div>
                </div>

                {/* Single Shared Horizontal Pressure Legend Bar */}
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 pt-2 border-t border-white/5 text-[10px] font-mono text-slate-300">
                    <span className="font-black text-slate-400 uppercase tracking-wider">
                        Central Pressure:
                    </span>
                    {PRESSURE_RANGES.map((item) => (
                        <span key={item.label} className="inline-flex items-center gap-1.5 whitespace-nowrap">
                            <span
                                className="w-2.5 h-2.5 rounded-full border-2 inline-block shrink-0"
                                style={{ borderColor: item.color }}
                            />
                            <span>{item.label}</span>
                        </span>
                    ))}
                </div>
            </div>

            {/* Responsive 7-Model Live Canvas Grid */}
            {visibleModelKeys.length === 0 ? (
                <div className="custom-glass rounded-2xl p-8 text-center text-xs text-slate-400 font-bold">
                    No models currently have active tracks in {basin.name} through +{clampedLead}h.
                    <button
                        type="button"
                        onClick={() => setActiveOnly(false)}
                        className="ml-2 text-cyan-300 underline cursor-pointer"
                    >
                        Show all models
                    </button>
                </div>
            ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 sm:gap-5">
                    {visibleModelKeys.map((mk) => (
                        <GridCard
                            key={mk}
                            modelKey={mk}
                            modelInfo={modelInfoMap[mk]}
                            run={runsByModel[mk] || null}
                            loading={Boolean(loadingByModel[mk])}
                            error={errorsByModel[mk] || ""}
                            layers={layers}
                            basin={basin}
                            leadHour={clampedLead}
                            showPar={showPar}
                            showMean={showMean}
                            usePht={usePht}
                            selectedCycleTime={selectedCycleTime}
                            onOpenModel={onOpenModel}
                            onRetryModel={(k) => fetchModel(k, true)}
                        />
                    ))}
                </div>
            )}
        </div>
    );
}
