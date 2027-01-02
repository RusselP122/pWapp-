import React, { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback } from "react";
import {
    Play,
    Pause,
    ChevronLeft,
    ChevronRight,
    Download,
    Copy,
    Check,
    X,
    Loader2,
    AlertCircle,
    RefreshCw,
    Gauge,
    Clock,
    Compass,
} from "lucide-react";
import { getDatasetConfig } from "../../utils/spaghettiConfig.js";
import {
    FORECAST_MODEL_TO_DATASET,
    MODEL_DISPLAY_NAMES,
    PRESSURE_RANGES,
    TRACK_BASINS,
    getBasinAspect,
    getLiveMargins,
    buildBasinPlot,
    drawOurForecastMap,
    formatOurMapTimestamps,
    getPressureColor,
    normToCanvasPx,
    renderExportPngBlob,
} from "../../utils/forecastTracksCanvas.js";
import { loadMapLayers, loadModelTrackRun } from "../../utils/forecastDataStore.js";

function formatCoord(val, isLat) {
    const dir = isLat ? (val >= 0 ? "N" : "S") : val >= 0 ? "E" : "W";
    return `${Math.abs(val).toFixed(1)}°${dir}`;
}

function resolveFilenameRunStamp(run) {
    if (run?.runIso) {
        return run.runIso.slice(0, 13).replace(/[-T]/g, "") + "Z";
    }
    return "latest";
}

function isCoarsePointer() {
    if (typeof window === "undefined") return false;
    return window.matchMedia("(pointer: coarse)").matches;
}

export default function InteractiveTracksViewer({
    selectedModel,
    modelName,
    selectedCycleTime = null,
    selectedHorizon = "15day",
    onMetaUpdate = null,
    // Optional controlled shared state (used to sync with ComparisonGrid)
    basinKey: controlledBasinKey,
    onBasinChange,
    showPar: controlledShowPar,
    onTogglePar,
    showMean: controlledShowMean,
    onToggleMean,
    usePht: controlledUsePht,
    onTogglePht,
    leadHour: controlledLeadHour,
    onLeadHourChange,
}) {
    const datasetId = FORECAST_MODEL_TO_DATASET[selectedModel] || "fnv3p2";
    const datasetCfg = getDatasetConfig(datasetId);
    const modelDisplay = MODEL_DISPLAY_NAMES[selectedModel] || modelName || datasetCfg.label;

    const [internalBasinKey, setInternalBasinKey] = useState("wp");
    const [internalShowPar, setInternalShowPar] = useState(true);
    const [internalShowMean, setInternalShowMean] = useState(true);
    const [internalUsePht, setInternalUsePht] = useState(true);
    const [internalLeadHour, setInternalLeadHour] = useState(selectedHorizon === "5day" ? 120 : 360);

    const basinKey = controlledBasinKey ?? internalBasinKey;
    const setBasinKey = useCallback(
        (val) => {
            if (onBasinChange) onBasinChange(val);
            else setInternalBasinKey(val);
        },
        [onBasinChange]
    );
    const showPar = controlledShowPar ?? internalShowPar;
    const togglePar = useCallback(() => {
        if (onTogglePar) onTogglePar();
        else setInternalShowPar((v) => !v);
    }, [onTogglePar]);
    const showMean = controlledShowMean ?? internalShowMean;
    const toggleMean = useCallback(() => {
        if (onToggleMean) onToggleMean();
        else setInternalShowMean((v) => !v);
    }, [onToggleMean]);
    const usePht = controlledUsePht ?? internalUsePht;
    const togglePht = useCallback(() => {
        if (onTogglePht) onTogglePht();
        else setInternalUsePht((v) => !v);
    }, [onTogglePht]);
    const leadHourRaw = controlledLeadHour ?? internalLeadHour;
    const setLeadHour = useCallback(
        (next) => {
            if (onLeadHourChange) onLeadHourChange(next);
            else setInternalLeadHour(next);
        },
        [onLeadHourChange]
    );

    const [layers, setLayers] = useState(null);
    const [layersError, setLayersError] = useState("");
    const [runState, setRunState] = useState({ reqKey: "", data: null });
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [retryCounter, setRetryCounter] = useState(0);

    const [selectedMember, setSelectedMember] = useState("");
    const [isPlaying, setIsPlaying] = useState(false);
    const [hoveredFix, setHoveredFix] = useState(null);
    const [canvasWidth, setCanvasWidth] = useState(720);

    const [nativeImage, setNativeImage] = useState(null);
    const [copyStatus, setCopyStatus] = useState("");
    const [previewModal, setPreviewModal] = useState(null);

    const canvasRef = useRef(null);
    const dialogRef = useRef(null);
    const forceRefreshRef = useRef(false);
    const pngCacheRef = useRef({ key: "", promise: null });
    const isMountedRef = useRef(true);
    const hitRafRef = useRef(null);
    const lastRunIdentityRef = useRef("");

    useEffect(() => {
        isMountedRef.current = true;
        return () => {
            isMountedRef.current = false;
            if (hitRafRef.current) cancelAnimationFrame(hitRafRef.current);
        };
    }, []);

    // Load vector world atlas + Philippine provinces once (re-attempted on Retry if failed)
    useEffect(() => {
        let cancelled = false;
        if (layers && !layersError) return;
        loadMapLayers(Boolean(layersError))
            .then((loaded) => {
                if (!cancelled) {
                    setLayers(loaded);
                    setLayersError("");
                }
            })
            .catch((err) => {
                if (!cancelled) {
                    setLayersError(err?.message || "Could not load map boundaries");
                }
            });
        return () => {
            cancelled = true;
        };
    }, [layers, layersError, retryCounter]);

    const activeReqKey = `${selectedModel}|${selectedCycleTime || "latest"}`;

    // Fetch & decode ensemble track run via shared 2-worker store
    useEffect(() => {
        let cancelled = false;
        const doForce = forceRefreshRef.current;
        forceRefreshRef.current = false;

        setIsPlaying(false);
        setHoveredFix(null);
        setError("");
        setLoading(true);
        // Clear previous model's run immediately so stale tracks/metadata never flash
        setRunState((prev) => (prev.reqKey === activeReqKey && !doForce ? prev : { reqKey: activeReqKey, data: null }));

        loadModelTrackRun({
            modelKey: selectedModel,
            selectedCycleTime,
            forceRefresh: doForce,
        })
            .then((loadedRun) => {
                if (cancelled) return;
                setRunState({ reqKey: activeReqKey, data: loadedRun });
                setSelectedMember("");
                setLoading(false);
            })
            .catch((err) => {
                if (cancelled) return;
                setRunState({ reqKey: activeReqKey, data: null });
                setError(err?.message || "Unable to load ensemble track data.");
                setLoading(false);
            });

        return () => {
            cancelled = true;
        };
    }, [activeReqKey, selectedModel, selectedCycleTime, retryCounter]);

    const run = runState.reqKey === activeReqKey ? runState.data : null;
    const step = run?.step || 6;
    const effectiveMaxLead = useMemo(() => {
        if (!run || !run.maxLead) return 0;
        const limit = selectedHorizon === "5day" ? 120 : run.maxLead;
        return Math.min(run.maxLead, limit);
    }, [run, selectedHorizon]);

    // Reset slider only when a brand-new run loads (NOT when toggling 5D/15D horizon)
    useEffect(() => {
        if (!run) return;
        const identity = `${run.modelKey}|${run.runInitTime}|${run.runNonce}`;
        if (lastRunIdentityRef.current !== identity) {
            lastRunIdentityRef.current = identity;
            if (controlledLeadHour === undefined) {
                setLeadHour(effectiveMaxLead);
            } else if (controlledLeadHour > effectiveMaxLead) {
                setLeadHour(effectiveMaxLead);
            }
            setIsPlaying(false);
        } else if (leadHourRaw > effectiveMaxLead) {
            setLeadHour(effectiveMaxLead);
        }
    }, [run, effectiveMaxLead, controlledLeadHour, leadHourRaw, setLeadHour]);

    const leadHour = effectiveMaxLead > 0 ? Math.min(leadHourRaw, effectiveMaxLead) : 0;

    // Playback loop
    useEffect(() => {
        if (!isPlaying) return;
        if (leadHour >= effectiveMaxLead) {
            setIsPlaying(false);
            return;
        }
        const timer = window.setTimeout(() => {
            setLeadHour(Math.min(effectiveMaxLead, leadHour + step));
        }, 450);
        return () => window.clearTimeout(timer);
    }, [isPlaying, leadHour, effectiveMaxLead, step, setLeadHour]);

    const basin = TRACK_BASINS[basinKey] || TRACK_BASINS.wp;
    const geoAspect = getBasinAspect(basin.box);
    const [bW, bS, bE, bN] = basin.box;
    const basinOverlapsPar = bE >= 115 && bW <= 135 && bN >= 5 && bS <= 25;

    const membersAtMax = useMemo(
        () => (run ? buildBasinPlot(run, basin.box, effectiveMaxLead).members : []),
        [run, basin.box, effectiveMaxLead]
    );
    const activeMember = membersAtMax.includes(selectedMember) ? selectedMember : "";

    const plot = useMemo(
        () => buildBasinPlot(run, basin.box, leadHour, activeMember),
        [run, basin.box, leadHour, activeMember]
    );

    const hasMeanTracks = Boolean(run?.meanTracks?.length);
    const meanButtonLabel = run?.meanType === "Control" ? "Control" : "Mean";
    const showEmptyHelper =
        Boolean(!loading && !error && layers && run) &&
        plot.count === 0 &&
        !(showMean && (plot.meanPaths.length > 0 || plot.meanFixes.length > 0));

    // Only scan other basins when the active basin is truly empty at full horizon
    const otherBasinsWithTracks = useMemo(() => {
        if (!run || membersAtMax.length > 0 || !showEmptyHelper) return [];
        return Object.values(TRACK_BASINS)
            .filter((b) => b.id !== basinKey)
            .map((b) => ({
                ...b,
                count: buildBasinPlot(run, b.box, effectiveMaxLead).count,
            }))
            .filter((b) => b.count > 0)
            .sort((a, b) => b.count - a.count)
            .slice(0, 3);
    }, [run, basinKey, effectiveMaxLead, membersAtMax.length, showEmptyHelper]);

    const timestamps = useMemo(
        () => formatOurMapTimestamps(run?.initMs ?? NaN, leadHour, usePht),
        [run?.initMs, leadHour, usePht]
    );

    const liveMetaLines = useMemo(() => {
        if (canvasWidth < 460) {
            return [
                `${modelDisplay} • +${leadHour}h`,
                "Philippine Typhoon/Weather",
            ];
        }
        return [
            `Runtime: ${timestamps.runtimeText}`,
            `Forecast: +${leadHour}h (${timestamps.throughText})`,
            `Model: ${modelDisplay}`,
            "Processed By: Philippine Typhoon/Weather",
        ];
    }, [canvasWidth, timestamps.runtimeText, timestamps.throughText, leadHour, modelDisplay]);

    const exportFilename = useMemo(() => {
        const stamp = resolveFilenameRunStamp(run);
        const safeMember = activeMember.replace(/[^a-zA-Z0-9_-]/g, "");
        const memberSuffix = safeMember ? `-${safeMember}` : "";
        return `PhWeather-${selectedModel}-${basinKey}-${stamp}-${leadHour}h${memberSuffix}.png`;
    }, [run, selectedModel, basinKey, leadHour, activeMember]);

    // Enable Save/Copy PNG even when 0 tracks are in view (so quiet/all-clear maps can be saved!)
    const frameKey = useMemo(
        () =>
            run && layers && !loading && !error
                ? `${run.cacheKey}|${run.runNonce}|${basinKey}|${activeMember}|${leadHour}|${showPar ? 1 : 0}|${showMean ? 1 : 0}|${usePht ? 1 : 0}`
                : "",
        [run, layers, loading, error, basinKey, activeMember, leadHour, showPar, showMean, usePht]
    );

    // Sync live run details cleanly to parent Forecast.jsx
    useEffect(() => {
        if (!onMetaUpdate) return;
        if (!run || loading || error) {
            onMetaUpdate(null);
            return;
        }
        onMetaUpdate({
            initMs: run.initMs,
            runIso: run.runIso,
            runInitTime: run.runInitTime,
            totalMembers: run.configuredTotalMembers || run.totalMembers,
            activeTrackMembers: run.totalMembers,
            maxLead: effectiveMaxLead,
            fullMaxLead: run.maxLead,
            leadHour,
            tracksInView: plot.count,
            membersInView: plot.members.length,
            minPressureHpa: plot.minPressureHpa,
            basinName: basin.name,
            usesManifest: run.usesManifest,
            matchedCycle: run.matchedCycle,
            timestamps,
        });
    }, [
        onMetaUpdate,
        run,
        loading,
        error,
        effectiveMaxLead,
        leadHour,
        plot.count,
        plot.members.length,
        plot.minPressureHpa,
        basin.name,
        timestamps,
    ]);

    // Render live interactive canvas map in our Forcast.py style
    const isCompactCanvas = canvasWidth < 540;

    useLayoutEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas || !layers) return;

        const render = () => {
            const w = canvas.clientWidth;
            const h = canvas.clientHeight;
            if (!w || !h) return;
            if (Math.abs(w - canvasWidth) > 2) setCanvasWidth(w);
            const dpr = Math.min(3, window.devicePixelRatio || 1);
            canvas.width = Math.round(w * dpr);
            canvas.height = Math.round(h * dpr);
            const ctx = canvas.getContext("2d");
            if (!ctx) return;
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            const margins = getLiveMargins(w);
            const compact = w < 540;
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
                    showLegend: !compact,
                    showMetaStamp: !compact,
                    showTitle: false,
                    metaLines: liveMetaLines,
                    hoveredFix,
                    margins,
                    scaleFactor: 1,
                    useBasemapCache: true,
                }
            );
        };

        render();
        const ro = new ResizeObserver(render);
        ro.observe(canvas);
        return () => ro.disconnect();
    }, [layers, basin.box, plot, showPar, showMean, liveMetaLines, hoveredFix, canvasWidth]);

    // Clear hovered fix when plot inputs change
    useEffect(() => {
        setHoveredFix(null);
    }, [basinKey, selectedModel, selectedCycleTime, activeMember, leadHour]);

    // On-the-fly PNG generator for exact current slider hour (never caches rejected promises)
    const getPngBlob = useCallback(() => {
        if (!layers || !run || !frameKey) {
            return Promise.reject(new Error("Map is still loading"));
        }
        if (pngCacheRef.current.key === frameKey && pngCacheRef.current.promise) {
            return pngCacheRef.current.promise;
        }
        const promise = renderExportPngBlob({
            box: basin.box,
            plot,
            atlasPaths: layers.atlasPaths,
            provincesPath: layers.provincesPath,
            modelDisplay,
            totalMembers: run.configuredTotalMembers || run.totalMembers,
            basinName: basin.name,
            timestamps,
            leadHour,
            showPar,
            showMean,
            selectedMember: activeMember,
        }).catch((err) => {
            if (pngCacheRef.current.key === frameKey) {
                pngCacheRef.current = { key: "", promise: null };
            }
            throw err;
        });
        pngCacheRef.current = { key: frameKey, promise };
        return promise;
    }, [
        layers,
        run,
        frameKey,
        basin.box,
        basin.name,
        plot,
        modelDisplay,
        timestamps,
        leadHour,
        showPar,
        showMean,
        activeMember,
    ]);

    // Background desktop right-click PNG overlay (longer debounce for dense runs)
    useEffect(() => {
        if (!frameKey || isPlaying || !layers) {
            setNativeImage(null);
            return;
        }
        if (typeof window === "undefined" || !window.matchMedia("(any-pointer: fine)").matches) {
            setNativeImage(null);
            return;
        }

        let cancelled = false;
        let objectUrl = null;
        const delay = plot.count > 300 ? 450 : 180;
        const timer = window.setTimeout(async () => {
            try {
                const blob = await getPngBlob();
                if (cancelled) return;
                objectUrl = URL.createObjectURL(blob);
                const img = new Image();
                img.src = objectUrl;
                await img.decode();
                if (cancelled) {
                    URL.revokeObjectURL(objectUrl);
                    objectUrl = null;
                    return;
                }
                setNativeImage({ key: frameKey, url: objectUrl });
            } catch {
                if (objectUrl) {
                    URL.revokeObjectURL(objectUrl);
                    objectUrl = null;
                }
            }
        }, delay);

        return () => {
            cancelled = true;
            window.clearTimeout(timer);
            if (objectUrl) URL.revokeObjectURL(objectUrl);
            setNativeImage(null);
        };
    }, [frameKey, isPlaying, layers, plot.count, getPngBlob]);

    useEffect(() => {
        const dialog = dialogRef.current;
        if (!previewModal) {
            if (dialog?.open) dialog.close();
            return;
        }
        if (dialog && !dialog.open) dialog.showModal();
        return () => URL.revokeObjectURL(previewModal.url);
    }, [previewModal]);

    useEffect(() => {
        if (!copyStatus) return;
        const t = window.setTimeout(() => setCopyStatus(""), 2400);
        return () => window.clearTimeout(t);
    }, [copyStatus]);

    const openPreviewModal = useCallback(
        async (denied = false) => {
            if (!frameKey) return;
            setIsPlaying(false);
            try {
                const blob = await getPngBlob();
                const url = URL.createObjectURL(blob);
                if (!isMountedRef.current) {
                    URL.revokeObjectURL(url);
                    return;
                }
                setPreviewModal({ url, denied });
            } catch {
                if (isMountedRef.current) setCopyStatus("Could not create PNG");
            }
        },
        [frameKey, getPngBlob]
    );

    const handleSavePng = useCallback(async () => {
        if (!frameKey) return;
        setIsPlaying(false);
        try {
            const blob = await getPngBlob();
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = exportFilename;
            a.click();
            window.setTimeout(() => URL.revokeObjectURL(url), 60000);
        } catch {
            setCopyStatus("Could not create PNG");
        }
    }, [frameKey, getPngBlob, exportFilename]);

    const handleCopyPng = useCallback(async () => {
        if (!frameKey) return;
        setIsPlaying(false);
        try {
            if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
                await openPreviewModal(true);
                return;
            }
            const blobPromise = getPngBlob();
            await navigator.clipboard.write([new ClipboardItem({ "image/png": blobPromise })]);
            if (isMountedRef.current) {
                setPreviewModal(null);
                setCopyStatus("Copied");
            }
        } catch {
            await openPreviewModal(true);
        }
    }, [frameKey, getPngBlob, openPreviewModal]);

    const handleRetry = () => {
        forceRefreshRef.current = true;
        setRetryCounter((c) => c + 1);
    };

    const handleHourChange = useCallback(
        (next) => {
            setIsPlaying(false);
            setLeadHour(Math.max(0, Math.min(effectiveMaxLead, next)));
        },
        [effectiveMaxLead, setLeadHour]
    );

    // Zero-allocation squared-distance hit-testing over both ensemble & mean fixes
    const runHitTest = useCallback(
        (clientX, clientY, rect, pointerType) => {
            const pool = showMean && plot.meanFixes.length ? [plot.meanFixes, plot.fixes] : [plot.fixes];
            const radius = pointerType === "mouse" ? 14 : 24;
            let bestSq = radius * radius;
            let best = null;
            const margins = getLiveMargins(rect.width);
            const ox = clientX - rect.left;
            const oy = clientY - rect.top;

            for (const list of pool) {
                for (let i = 0; i < list.length; i++) {
                    const fix = list[i];
                    const [px, py] = normToCanvasPx(rect.width, rect.height, fix.x, fix.y, basin.box, margins);
                    const dx = ox - px;
                    const dy = oy - py;
                    const dSq = dx * dx + dy * dy;
                    if (dSq <= bestSq) {
                        best = fix;
                        bestSq = dSq;
                    }
                }
            }
            setHoveredFix((prev) => (prev === best ? prev : best));
        },
        [plot.fixes, plot.meanFixes, showMean, basin.box]
    );

    const handlePointerMove = useCallback(
        (e) => {
            if (e.pointerType === "touch") return;
            const rect = e.currentTarget.getBoundingClientRect();
            const cx = e.clientX;
            const cy = e.clientY;
            if (hitRafRef.current) cancelAnimationFrame(hitRafRef.current);
            hitRafRef.current = requestAnimationFrame(() => {
                hitRafRef.current = null;
                runHitTest(cx, cy, rect, "mouse");
            });
        },
        [runHitTest]
    );

    const handlePointerDown = useCallback(
        (e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            runHitTest(e.clientX, e.clientY, rect, e.pointerType);
        },
        [runHitTest]
    );

    const handlePointerLeave = useCallback((e) => {
        if (hitRafRef.current) {
            cancelAnimationFrame(hitRafRef.current);
            hitRafRef.current = null;
        }
        // Keep tapped fix details visible on touch devices until user dismisses or taps elsewhere
        if (e.pointerType !== "touch") {
            setHoveredFix(null);
        }
    }, []);

    const handleKeyDown = (e) => {
        if (e.target?.tagName === "SELECT" || e.target?.tagName === "INPUT") return;
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c" && !e.shiftKey && !e.altKey) {
            if (window.getSelection()?.toString()) return;
            if (frameKey) {
                e.preventDefault();
                handleCopyPng();
            }
            return;
        }
        if (e.key === "ArrowLeft" && effectiveMaxLead > 0) {
            e.preventDefault();
            e.stopPropagation();
            handleHourChange(leadHour - step);
        } else if (e.key === "ArrowRight" && effectiveMaxLead > 0) {
            e.preventDefault();
            e.stopPropagation();
            handleHourChange(leadHour + step);
        } else if (e.key === " " && e.target === e.currentTarget && effectiveMaxLead > 0) {
            e.preventDefault();
            e.stopPropagation();
            if (leadHour >= effectiveMaxLead) setLeadHour(0);
            setIsPlaying((p) => !p);
        }
    };

    const minPresDisplay =
        plot.minPressureHpa !== null ? `${plot.minPressureHpa.toFixed(0)} hPa` : "N/A";
    const hasOverlayImg = Boolean(nativeImage && nativeImage.key === frameKey && !isPlaying);

    // Frame aspect ratio matching actual canvasWidth & live margins (zero excess white padding!)
    const containerAspect = useMemo(() => {
        const effectiveW = Math.max(260, canvasWidth);
        const m = getLiveMargins(effectiveW);
        const approxPlotW = Math.max(180, effectiveW - m.left - m.right);
        const approxPlotH = approxPlotW / geoAspect;
        return (approxPlotW + m.left + m.right) / (approxPlotH + m.top + m.bottom);
    }, [geoAspect, canvasWidth]);

    const coarse = isCoarsePointer();

    return (
        <div
            data-interactive-tracks="true"
            className="flex flex-col gap-2.5 sm:gap-3 mt-2 focus:outline-none min-w-0"
            tabIndex={0}
            onKeyDown={handleKeyDown}
        >
            {/* Controls Bar (Mobile-first wrapping with generous touch targets) */}
            <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-2 bg-slate-950/80 border border-white/5 rounded-xl px-2.5 sm:px-3 py-2">
                <div className="grid grid-cols-2 sm:flex sm:items-center gap-2 w-full sm:w-auto min-w-0">
                    <label className="flex items-center gap-1.5 min-w-0 w-full sm:w-auto">
                        <Compass className="w-3.5 h-3.5 text-cyan-400 shrink-0 hidden sm:inline" />
                        <span className="sr-only">Basin</span>
                        <select
                            id="tracks-basin-select"
                            name="tracksBasin"
                            value={basinKey}
                            onChange={(e) => {
                                setIsPlaying(false);
                                setSelectedMember("");
                                setBasinKey(e.target.value);
                            }}
                            aria-label="Basin"
                            className="w-full sm:w-auto sm:max-w-[200px] min-w-0 bg-slate-900 text-slate-100 text-[11px] font-bold border border-white/10 rounded-lg px-2 py-2 sm:py-1.5 focus:outline-none focus:border-cyan-400 cursor-pointer truncate"
                        >
                            {Object.values(TRACK_BASINS).map((b) => (
                                <option key={b.id} value={b.id}>
                                    {b.name}
                                </option>
                            ))}
                        </select>
                    </label>

                    <select
                        id="tracks-member-select"
                        name="tracksMember"
                        value={activeMember}
                        onChange={(e) => {
                            setIsPlaying(false);
                            setSelectedMember(e.target.value);
                        }}
                        aria-label="Ensemble member"
                        disabled={!membersAtMax.length}
                        className="w-full sm:w-auto sm:max-w-[170px] min-w-0 bg-slate-900 text-slate-200 text-[11px] font-bold border border-white/10 rounded-lg px-2 py-2 sm:py-1.5 focus:outline-none focus:border-cyan-400 cursor-pointer disabled:opacity-50 truncate"
                    >
                        <option value="">All members ({membersAtMax.length})</option>
                        {membersAtMax.map((m) => (
                            <option key={m} value={m}>
                                Member {m}
                            </option>
                        ))}
                    </select>
                </div>

                <div className="flex flex-wrap items-center justify-between sm:justify-end gap-2">
                    <div className="flex items-center gap-1.5">
                        {basinOverlapsPar && (
                            <button
                                type="button"
                                onClick={togglePar}
                                aria-pressed={showPar}
                                className={`min-h-[32px] px-2.5 py-1 rounded-lg text-[10px] font-black tracking-wide border transition cursor-pointer ${
                                    showPar
                                        ? "bg-orange-500/15 border-orange-400/50 text-orange-300"
                                        : "bg-slate-900 border-white/10 text-slate-400 hover:text-slate-200"
                                }`}
                            >
                                PAR
                            </button>
                        )}

                        {hasMeanTracks && (
                            <button
                                type="button"
                                onClick={toggleMean}
                                aria-pressed={showMean}
                                className={`min-h-[32px] px-2.5 py-1 rounded-lg text-[10px] font-black tracking-wide border transition cursor-pointer ${
                                    showMean
                                        ? "bg-slate-100/15 border-white/40 text-white"
                                        : "bg-slate-900 border-white/10 text-slate-400 hover:text-slate-200"
                                }`}
                                title={`Show/hide official ${meanButtonLabel.toLowerCase()} track`}
                            >
                                {meanButtonLabel}
                            </button>
                        )}

                        <button
                            type="button"
                            onClick={togglePht}
                            className="min-h-[32px] px-2.5 py-1 rounded-lg text-[10px] font-black tracking-wide border bg-slate-900 border-white/10 text-cyan-300 hover:bg-slate-800 transition cursor-pointer flex items-center gap-1"
                            title="Toggle timezone between PHT (UTC+8) and UTC"
                        >
                            <Clock className="w-3 h-3" />
                            <span>{usePht ? "PHT" : "UTC"}</span>
                        </button>
                    </div>

                    <div className="flex items-center gap-2 text-[11px] text-slate-300 font-semibold">
                        <span>
                            <strong className="text-white">{plot.count.toLocaleString()}</strong>{" "}
                            {plot.count === 1 ? "track" : "tracks"}
                        </span>
                        <span className="text-slate-600">•</span>
                        <span className="inline-flex items-center gap-1">
                            <Gauge className="w-3 h-3 text-cyan-400" />
                            <strong className="text-cyan-300">{minPresDisplay}</strong>
                        </span>
                    </div>
                </div>
            </div>

            {/* True PlateCarree Aspect-Ratio Canvas Stage (0% stretching on every basin & viewport) */}
            <div className="flex justify-center w-full">
                <div
                    className="relative w-full bg-white border border-slate-700/80 rounded-xl overflow-hidden shadow-inner"
                    style={{
                        aspectRatio: containerAspect,
                        maxWidth: `min(100%, calc(34rem * ${containerAspect.toFixed(3)}))`,
                    }}
                >
                    <canvas
                        ref={canvasRef}
                        role="img"
                        aria-label={`${modelDisplay} forecast tracks | ${timestamps.forecastSpan} | ${timestamps.throughText}`}
                        className="block w-full h-full cursor-crosshair touch-pan-y"
                        onPointerDown={handlePointerDown}
                        onPointerMove={handlePointerMove}
                        onPointerCancel={() => setHoveredFix(null)}
                        onPointerLeave={handlePointerLeave}
                        onContextMenu={() => setIsPlaying(false)}
                    />

                    {/* Invisible desktop PNG overlay for native Right-click Save/Copy exact-hour PNG */}
                    {hasOverlayImg && (
                        <img
                            src={nativeImage.url}
                            alt=""
                            draggable={false}
                            className="absolute inset-0 w-full h-full opacity-0 cursor-crosshair touch-pan-y"
                            onPointerDown={handlePointerDown}
                            onPointerMove={handlePointerMove}
                            onPointerCancel={() => setHoveredFix(null)}
                            onPointerLeave={handlePointerLeave}
                            onContextMenu={() => setIsPlaying(false)}
                        />
                    )}

                    {/* Loading / Error Overlays */}
                    {(loading || (!layers && !layersError)) && (
                        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-slate-950/75 backdrop-blur-sm z-20">
                            <Loader2 className="w-7 h-7 text-cyan-400 animate-spin" />
                            <span className="text-xs font-bold text-slate-200 px-4 text-center">
                                Loading {modelDisplay} ensemble tracks...
                            </span>
                        </div>
                    )}

                    {(error || layersError) && !loading && (
                        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-slate-950/85 backdrop-blur-sm p-6 text-center z-20">
                            <AlertCircle className="w-8 h-8 text-amber-400" />
                            <p className="text-xs font-bold text-slate-200 max-w-sm">
                                {error || layersError}
                            </p>
                            <button
                                type="button"
                                onClick={handleRetry}
                                className="px-3.5 py-2 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/40 text-cyan-300 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                            >
                                <RefreshCw className="w-3.5 h-3.5" />
                                Retry
                            </button>
                        </div>
                    )}
                </div>
            </div>

            {/* External compact Pressure Legend on mobile (keeps mobile map 100% unobstructed!) */}
            {isCompactCanvas && (
                <div className="flex flex-wrap items-center justify-between gap-x-2.5 gap-y-1 px-2.5 py-1.5 rounded-lg bg-slate-950/75 border border-white/5 text-[9.5px] font-mono text-slate-200">
                    {PRESSURE_RANGES.map((item) => (
                        <span key={item.label} className="inline-flex items-center gap-1 whitespace-nowrap">
                            <span
                                className="w-2.5 h-2.5 rounded-full border-2 inline-block shrink-0"
                                style={{ borderColor: item.color }}
                            />
                            <span>{item.label.replace(" hPa", "")}</span>
                        </span>
                    ))}
                    <span className="text-[9px] text-slate-500 ml-auto">hPa</span>
                </div>
            )}

            {/* Non-overlapping slim Empty-Basin helper bar outside the canvas */}
            {showEmptyHelper && (
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-900/90 border border-cyan-500/20 text-[11px]">
                    <span className="text-slate-300 font-semibold">
                        No track points in <strong className="text-white">{basin.name}</strong> at +{leadHour}h.
                        {membersAtMax.length > 0 && (
                            <span className="text-slate-400">
                                {" "}
                                {activeMember
                                    ? "Selected member appears later."
                                    : "Slide forward or click All."}
                            </span>
                        )}
                    </span>
                    {otherBasinsWithTracks.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[10px] text-slate-400">Jump to:</span>
                            {otherBasinsWithTracks.map((b) => (
                                <button
                                    key={b.id}
                                    type="button"
                                    onClick={() => {
                                        setSelectedMember("");
                                        setBasinKey(b.id);
                                    }}
                                    className="px-2.5 py-1 rounded-md bg-cyan-500/15 hover:bg-cyan-500/30 border border-cyan-400/40 text-cyan-200 text-[10px] font-bold cursor-pointer"
                                >
                                    {b.name} ({b.count})
                                </button>
                            ))}
                        </div>
                    )}
                </div>
            )}

            {/* Hover / Tap Fix Readout (fixed min-height to avoid jumping slider) */}
            <div className="min-h-[34px] flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-slate-950/70 border border-white/5 text-[11px] font-mono text-slate-300">
                {hoveredFix ? (
                    <>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
                            <span
                                className="inline-block w-2.5 h-2.5 rounded-full border-2 shrink-0"
                                style={{
                                    borderColor:
                                        hoveredFix.member === "mean"
                                            ? "#ffffff"
                                            : getPressureColor(hoveredFix.point[4]) || "#94a3b8",
                                }}
                            />
                            <span className="text-cyan-300 font-bold">
                                {hoveredFix.member === "mean"
                                    ? hoveredFix.label || "Mean"
                                    : `M${hoveredFix.member}`}
                            </span>
                            <span className="text-slate-600">|</span>
                            <span className="text-white font-bold">{hoveredFix.id}</span>
                            <span className="text-slate-600">|</span>
                            <span className="text-cyan-200">+{hoveredFix.point[0]}h</span>
                            <span className="text-slate-600">|</span>
                            <span>
                                {formatCoord(hoveredFix.point[1], true)}{" "}
                                {formatCoord(hoveredFix.point[2], false)}
                            </span>
                            <span className="text-slate-600">|</span>
                            <span className="text-slate-100 font-bold">
                                {hoveredFix.point[4] !== null ? `${hoveredFix.point[4]} hPa` : "N/A"}
                            </span>
                            {hoveredFix.point[3] !== null && (
                                <>
                                    <span className="text-slate-600">|</span>
                                    <span className="text-slate-300">
                                        {hoveredFix.point[3]} kt ({Math.round(hoveredFix.point[3] * 1.852)} km/h)
                                    </span>
                                </>
                            )}
                        </div>
                        <button
                            type="button"
                            aria-label="Clear selected fix"
                            onClick={() => setHoveredFix(null)}
                            className="p-1 text-slate-400 hover:text-white cursor-pointer shrink-0"
                        >
                            <X className="w-3.5 h-3.5" />
                        </button>
                    </>
                ) : (
                    <span className="text-slate-500 text-[10px]">
                        {coarse
                            ? "Tap a pressure ring for fix details"
                            : "Hover a pressure ring for fix details • Right-click map to save or copy exact hour PNG"}
                    </span>
                )}
            </div>

            {/* Cumulative Forecast Hour Slider & Playback (full-width slider on mobile!) */}
            <div className="flex flex-col gap-2.5 bg-slate-950/80 border border-white/5 rounded-xl p-3">
                <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                    {/* Slider gets its own full-width row on mobile */}
                    <div className="w-full sm:flex-1 sm:order-2 flex items-center py-1.5">
                        <input
                            id="tracks-hour-slider"
                            name="tracksHour"
                            type="range"
                            aria-label="Show tracks through forecast hour"
                            min={0}
                            max={effectiveMaxLead}
                            step={step}
                            value={leadHour}
                            disabled={!effectiveMaxLead}
                            aria-valuetext={`Forecast ${timestamps.forecastSpan} | ${timestamps.throughText}`}
                            onChange={(e) => handleHourChange(e.target.valueAsNumber)}
                            className="w-full h-2 accent-cyan-400 cursor-pointer disabled:opacity-40"
                        />
                    </div>

                    <div className="flex items-center justify-between sm:justify-start gap-2 sm:order-1">
                        <div className="flex items-center gap-1.5">
                            <button
                                type="button"
                                disabled={!effectiveMaxLead}
                                aria-label={isPlaying ? "Pause tracks" : "Play tracks"}
                                onClick={() => {
                                    if (leadHour >= effectiveMaxLead) setLeadHour(0);
                                    setIsPlaying((p) => !p);
                                }}
                                className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg bg-cyan-500/15 hover:bg-cyan-500/30 border border-cyan-400/40 text-cyan-300 disabled:opacity-40 cursor-pointer transition shrink-0"
                            >
                                {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                            </button>

                            <button
                                type="button"
                                disabled={leadHour <= 0}
                                aria-label="Previous forecast hour"
                                onClick={() => handleHourChange(leadHour - step)}
                                className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg bg-slate-900 hover:bg-slate-800 border border-white/10 text-slate-200 disabled:opacity-35 cursor-pointer transition shrink-0"
                            >
                                <ChevronLeft className="w-4 h-4" />
                            </button>

                            <button
                                type="button"
                                disabled={leadHour >= effectiveMaxLead}
                                aria-label="Next forecast hour"
                                onClick={() => handleHourChange(leadHour + step)}
                                className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg bg-slate-900 hover:bg-slate-800 border border-white/10 text-slate-200 disabled:opacity-35 cursor-pointer transition shrink-0 sm:hidden"
                            >
                                <ChevronRight className="w-4 h-4" />
                            </button>
                        </div>

                        <button
                            type="button"
                            disabled={!effectiveMaxLead || leadHour === effectiveMaxLead}
                            onClick={() => handleHourChange(effectiveMaxLead)}
                            className="sm:hidden min-h-[38px] px-3 rounded-lg bg-slate-900 hover:bg-slate-800 border border-white/10 text-[11px] font-black text-slate-200 disabled:opacity-40 cursor-pointer whitespace-nowrap transition shrink-0"
                        >
                            All {effectiveMaxLead}h
                        </button>
                    </div>

                    <div className="hidden sm:flex items-center gap-1.5 sm:order-3">
                        <button
                            type="button"
                            disabled={leadHour >= effectiveMaxLead}
                            aria-label="Next forecast hour"
                            onClick={() => handleHourChange(leadHour + step)}
                            className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg bg-slate-900 hover:bg-slate-800 border border-white/10 text-slate-200 disabled:opacity-35 cursor-pointer transition shrink-0"
                        >
                            <ChevronRight className="w-4 h-4" />
                        </button>

                        <button
                            type="button"
                            disabled={!effectiveMaxLead || leadHour === effectiveMaxLead}
                            onClick={() => handleHourChange(effectiveMaxLead)}
                            className="min-h-[38px] px-3 rounded-lg bg-slate-900 hover:bg-slate-800 border border-white/10 text-[10px] font-black text-slate-200 disabled:opacity-40 cursor-pointer whitespace-nowrap transition shrink-0"
                        >
                            All {effectiveMaxLead}h
                        </button>
                    </div>
                </div>

                {/* Valid Time + Save / Copy PNG Actions */}
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pt-2 border-t border-white/5">
                    <div className="flex flex-col sm:flex-row sm:items-center gap-0.5 sm:gap-2 text-[11px] font-mono">
                        <span className="font-bold text-cyan-300">
                            Forecast {timestamps.forecastSpan}
                        </span>
                        <span className="hidden sm:inline text-slate-600">•</span>
                        <span className="text-slate-300">{timestamps.throughText}</span>
                    </div>

                    <div className="flex items-center gap-2 w-full sm:w-auto">
                        {copyStatus && copyStatus !== "Copied" && (
                            <span role="status" className="text-[10px] text-amber-300 font-bold">
                                {copyStatus}
                            </span>
                        )}
                        <button
                            type="button"
                            disabled={!frameKey}
                            onClick={handleCopyPng}
                            className="flex-1 sm:flex-none justify-center whitespace-nowrap min-h-[38px] px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-white/10 hover:border-cyan-400/40 text-[11px] font-bold text-slate-200 disabled:opacity-40 cursor-pointer flex items-center gap-1.5 transition"
                        >
                            {copyStatus === "Copied" ? (
                                <>
                                    <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                                    <span className="text-emerald-300">Copied</span>
                                </>
                            ) : (
                                <>
                                    <Copy className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                                    <span>Copy PNG</span>
                                </>
                            )}
                        </button>
                        <button
                            type="button"
                            disabled={!frameKey}
                            onClick={handleSavePng}
                            className="flex-1 sm:flex-none justify-center whitespace-nowrap min-h-[38px] px-3 py-1.5 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/35 border border-cyan-400/50 text-[11px] font-black text-cyan-200 disabled:opacity-40 cursor-pointer flex items-center gap-1.5 transition"
                        >
                            <Download className="w-3.5 h-3.5 shrink-0" />
                            <span>
                                Save <span className="hidden sm:inline">PNG </span>(+{leadHour}h)
                            </span>
                        </button>
                    </div>
                </div>
            </div>

            {/* Properly centered preview modal (Tailwind v4 Preflight safe with m-auto) */}
            <dialog
                ref={dialogRef}
                aria-label="Map image preview"
                onClose={() => setPreviewModal(null)}
                onClick={(e) => {
                    if (e.target === dialogRef.current) dialogRef.current?.close();
                }}
                className="m-auto p-0 bg-slate-900 text-slate-100 border border-white/15 rounded-2xl max-w-3xl w-[94vw] max-h-[92dvh] overflow-y-auto overscroll-contain shadow-2xl backdrop:bg-black/80"
            >
                {previewModal && (
                    <div className="p-4 flex flex-col gap-3">
                        <div className="flex items-center justify-between gap-2">
                            <strong className="text-xs font-black uppercase tracking-wider text-white">
                                Map Image — Forecast {timestamps.forecastSpan}
                            </strong>
                            <button
                                type="button"
                                aria-label="Close image preview"
                                onClick={() => dialogRef.current?.close()}
                                className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-300 cursor-pointer"
                            >
                                <X className="w-4 h-4" />
                            </button>
                        </div>
                        <img
                            src={previewModal.url}
                            alt={`${modelDisplay} forecast map at ${timestamps.forecastSpan}`}
                            className="w-full h-auto rounded-lg border border-white/10 bg-white"
                        />
                        {previewModal.denied && (
                            <p className="text-[11px] text-slate-400">
                                Automatic copy is unavailable in this browser. Press and hold or right-click the image to copy it.
                            </p>
                        )}
                        <div className="flex items-center justify-end gap-2">
                            <button
                                type="button"
                                onClick={handleCopyPng}
                                className="flex-1 sm:flex-none justify-center min-h-[38px] px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-white/10 text-xs font-bold text-slate-200 cursor-pointer flex items-center gap-1.5"
                            >
                                <Copy className="w-3.5 h-3.5 text-cyan-400" />
                                <span>Copy PNG</span>
                            </button>
                            <button
                                type="button"
                                onClick={handleSavePng}
                                className="flex-1 sm:flex-none justify-center min-h-[38px] px-3 py-1.5 rounded-lg bg-cyan-500/25 hover:bg-cyan-500/40 border border-cyan-400/50 text-xs font-black text-cyan-200 cursor-pointer flex items-center gap-1.5"
                            >
                                <Download className="w-3.5 h-3.5" />
                                <span>Save PNG</span>
                            </button>
                        </div>
                    </div>
                )}
            </dialog>
        </div>
    );
}
