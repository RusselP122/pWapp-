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
    ZoomIn,
    ZoomOut,
    RotateCcw,
    Maximize2,
    Crosshair,
} from "lucide-react";
import { getDatasetConfig } from "../../utils/spaghettiConfig.js";
import {
    FORECAST_MODEL_TO_DATASET,
    MODEL_DISPLAY_NAMES,
    PRESSURE_RANGES,
    TRACK_BASINS,
    MOBILE_BREAKPOINT_PX,
    DEFAULT_LIVE_MARGINS,
    MOBILE_INSET_MARGINS,
    DEFAULT_CAMERA,
    getBasinAspect,
    getLiveMargins,
    getViewportTransform,
    normToPlotPx,
    computeFitTracksCamera,
    disposeZoomBasemapSlot,
    buildBasinPlot,
    drawOurForecastMap,
    formatOurMapTimestamps,
    getPressureColor,
    renderExportPngBlob,
} from "../../utils/forecastTracksCanvas.js";
import { loadMapLayers, loadModelTrackRun } from "../../utils/forecastDataStore.js";

const MAX_MAIN_CANVAS_PIXELS = 4_500_000;
const INLINE_MAX_ZOOM = 4;
const FULLSCREEN_MAX_ZOOM = 5;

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

function canUseDesktopRightClickOverlay() {
    if (typeof window === "undefined") return false;
    return window.matchMedia("(hover: hover) and (pointer: fine)").matches;
}

function getTouchDistance(t1, t2) {
    const dx = t2.clientX - t1.clientX;
    const dy = t2.clientY - t1.clientY;
    return Math.hypot(dx, dy);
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

    // Responsive compact mode measured ONLY from unconstrained outer container
    const [isMobileCompact, setIsMobileCompact] = useState(() =>
        typeof window !== "undefined" ? window.innerWidth < MOBILE_BREAKPOINT_PX : false
    );

    // Interactive zoom/pan camera & fullscreen inspection modal
    const [camera, setCamera] = useState(DEFAULT_CAMERA);
    const [isFullscreen, setIsFullscreen] = useState(false);
    const [isGesturing, setIsGesturing] = useState(false);

    const [nativeImage, setNativeImage] = useState(null);
    const [copyStatus, setCopyStatus] = useState("");
    const [previewModal, setPreviewModal] = useState(null);

    const stageWrapRef = useRef(null);
    const stageRef = useRef(null);
    const canvasRef = useRef(null);
    const reticleRef = useRef(null);
    const dialogRef = useRef(null);
    const fullscreenDialogRef = useRef(null);
    const forceRefreshRef = useRef(false);
    const pngCacheRef = useRef({ key: "", promise: null });
    const isMountedRef = useRef(true);
    const hitRafRef = useRef(null);
    const lastRunIdentityRef = useRef("");
    const zoomBasemapSlotRef = useRef({ canvas: null, key: "" });
    const canvasSizeRef = useRef({ cssW: 0, cssH: 0, devW: 0, devH: 0, dpr: 1 });
    const cameraRef = useRef(camera);
    const hoveredFixRef = useRef(hoveredFix);
    const isGesturingRef = useRef(false);
    const tapTrackerRef = useRef({
        downX: 0,
        downY: 0,
        pointerId: null,
        moved: false,
        multi: false,
        lastTapTime: 0,
        lastTapX: 0,
        lastTapY: 0,
    });
    const mouseDragRef = useRef(null);
    const wheelTimerRef = useRef(null);
    const wheelPreviewRef = useRef(null);

    cameraRef.current = camera;
    hoveredFixRef.current = hoveredFix;

    useEffect(() => {
        isMountedRef.current = true;
        const zoomSlot = zoomBasemapSlotRef.current;
        return () => {
            isMountedRef.current = false;
            if (hitRafRef.current) cancelAnimationFrame(hitRafRef.current);
            if (wheelTimerRef.current) window.clearTimeout(wheelTimerRef.current);
            disposeZoomBasemapSlot(zoomSlot);
            document.body.style.overflow = "";
        };
    }, []);

    // Measure unconstrained outer wrapper for single unified compact breakpoint
    useLayoutEffect(() => {
        const el = stageWrapRef.current;
        if (!el || typeof ResizeObserver === "undefined") return;
        const update = () => {
            const nextCompact = el.clientWidth > 0 && el.clientWidth < MOBILE_BREAKPOINT_PX;
            setIsMobileCompact((prev) => (prev === nextCompact ? prev : nextCompact));
        };
        update();
        const ro = new ResizeObserver(update);
        ro.observe(el);
        return () => ro.disconnect();
    }, []);

    // Release reusable zoom basemap backing store when returning to 1x
    useEffect(() => {
        if (camera.zoom <= 1.01) {
            disposeZoomBasemapSlot(zoomBasemapSlotRef.current);
        }
    }, [camera.zoom]);

    // Sync fullscreen <dialog> open state & lock background body scroll
    useEffect(() => {
        const dialog = fullscreenDialogRef.current;
        if (!dialog) return;
        if (isFullscreen) {
            document.body.style.overflow = "hidden";
            if (!dialog.open) {
                dialog.showModal();
                dialog.focus({ preventScroll: true });
            }
        } else {
            if (dialog.open) dialog.close();
            document.body.style.overflow = "";
        }
        return () => {
            document.body.style.overflow = "";
        };
    }, [isFullscreen]);

    // Reset zoom when switching basins so users never land zoomed into an empty corner
    useEffect(() => {
        setCamera(DEFAULT_CAMERA);
        setHoveredFix(null);
    }, [basinKey]);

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
        setRunState((prev) =>
            prev.reqKey === activeReqKey && !doForce ? prev : { reqKey: activeReqKey, data: null }
        );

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
    const hasAnyFixes = plot.fixes.length > 0 || (showMean && plot.meanFixes.length > 0);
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
        if (isMobileCompact) {
            return [`${modelDisplay} • +${leadHour}h`, "Philippine Typhoon/Weather"];
        }
        return [
            `Runtime: ${timestamps.runtimeText}`,
            `Forecast: +${leadHour}h (${timestamps.throughText})`,
            `Model: ${modelDisplay}`,
            "Processed By: Philippine Typhoon/Weather",
        ];
    }, [isMobileCompact, timestamps.runtimeText, timestamps.throughText, leadHour, modelDisplay]);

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

    // Active layout parameters for current canvas size
    const getActiveMargins = useCallback(
        (cssW) => (isFullscreen || cssW < MOBILE_BREAKPOINT_PX ? MOBILE_INSET_MARGINS : getLiveMargins(cssW)),
        [isFullscreen]
    );

    // Position DOM hover/tap reticle cleanly with 0 VRAM & 0ms canvas redraw
    const syncReticleDom = useCallback(() => {
        const el = reticleRef.current;
        if (!el) return;
        const fix = hoveredFixRef.current;
        const { cssW, cssH, dpr } = canvasSizeRef.current;
        if (!fix || isGesturingRef.current || !cssW || !cssH) {
            el.style.display = "none";
            return;
        }
        const margins = getActiveMargins(cssW);
        const vp = getViewportTransform(cssW, cssH, basin.box, margins, cameraRef.current, dpr);
        const [px, py] = normToPlotPx(fix.x, fix.y, vp);
        if (px < vp.x || px > vp.x + vp.width || py < vp.y || py > vp.y + vp.height) {
            el.style.display = "none";
            return;
        }
        const color = fix.member === "mean" ? "#111111" : getPressureColor(fix.point[4]) || "#0f172a";
        el.style.display = "block";
        el.style.left = `${px}px`;
        el.style.top = `${py}px`;
        el.style.borderColor = color;
    }, [basin.box, getActiveMargins]);

    useEffect(() => {
        syncReticleDom();
    }, [hoveredFix, camera, isGesturing, syncReticleDom]);

    // Imperative canvas renderer (called by ResizeObserver & main draw effect; never triggers setState)
    const renderRef = useRef(() => {});
    renderRef.current = () => {
        const canvas = canvasRef.current;
        if (!canvas || !layers) return;
        const { cssW, cssH, devW, devH, dpr } = canvasSizeRef.current;
        if (!cssW || !cssH || !devW || !devH) return;

        if (canvas.width !== devW || canvas.height !== devH) {
            canvas.width = devW;
            canvas.height = devH;
        }
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        const compact = cssW < MOBILE_BREAKPOINT_PX;
        const useInset = isFullscreen || compact;
        const margins = useInset ? MOBILE_INSET_MARGINS : DEFAULT_LIVE_MARGINS;
        const hideChromeInside = isFullscreen || compact;

        drawOurForecastMap(ctx, cssW, cssH, basin.box, plot, layers.atlasPaths, layers.provincesPath, {
            showPar,
            showMean,
            showLegend: !hideChromeInside,
            showMetaStamp: !hideChromeInside,
            showTitle: false,
            metaLines: liveMetaLines,
            hoveredFix: null, // Rendered as a 0-VRAM DOM reticle overlay!
            margins,
            scaleFactor: 1,
            useBasemapCache: true,
            dpr,
            camera: cameraRef.current,
            insetAxes: useInset,
            backdropColor: isFullscreen ? "#020617" : "#ffffff",
            zoomBasemapSlot: zoomBasemapSlotRef.current,
        });
        syncReticleDom();
    };

    // Main draw effect (re-runs on data/filter/camera/mode changes, NOT on hoveredFix!)
    useLayoutEffect(() => {
        renderRef.current();
    }, [layers, basin.box, plot, showPar, showMean, liveMetaLines, camera, isFullscreen, isMobileCompact]);

    // Physical-pixel-exact ResizeObserver (uses devicePixelContentBoxSize on Chrome Android!)
    useLayoutEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas || typeof ResizeObserver === "undefined") return;

        const measureAndRender = (entry) => {
            const rect = canvas.getBoundingClientRect();
            const cssW = rect.width || canvas.clientWidth;
            const cssH = rect.height || canvas.clientHeight;
            if (!cssW || !cssH) return;

            const rawDpr = Math.min(3, window.devicePixelRatio || 1);
            const areaCapDpr = Math.sqrt(MAX_MAIN_CANVAS_PIXELS / Math.max(1, cssW * cssH));
            const dpSize = entry?.devicePixelContentBoxSize?.[0];
            const trustDp =
                dpSize &&
                rawDpr <= areaCapDpr &&
                Math.abs(dpSize.inlineSize / cssW - rawDpr) < 0.25 &&
                Math.abs(dpSize.blockSize / cssH - rawDpr) < 0.25;
            let devW;
            let devH;
            if (trustDp) {
                devW = Math.max(1, Math.round(dpSize.inlineSize));
                devH = Math.max(1, Math.round(dpSize.blockSize));
            } else {
                const effDpr = Math.min(rawDpr, areaCapDpr);
                devW = Math.max(1, Math.round(cssW * effDpr));
                devH = Math.max(1, Math.round(cssH * effDpr));
            }
            const effDpr = devW / cssW;
            canvasSizeRef.current = { cssW, cssH, devW, devH, dpr: effDpr };
            renderRef.current();
        };

        measureAndRender(null);
        const ro = new ResizeObserver((entries) => measureAndRender(entries[0]));
        try {
            ro.observe(canvas, { box: "device-pixel-content-box" });
        } catch {
            ro.observe(canvas);
        }
        return () => ro.disconnect();
    }, [isFullscreen, isMobileCompact, geoAspect]);

    // Clear hovered fix when plot inputs change
    useEffect(() => {
        setHoveredFix(null);
    }, [basinKey, selectedModel, selectedCycleTime, activeMember, leadHour]);

    // Compute clamped camera zoom anchored at a given canvas CSS coordinate
    const applyZoomAt = useCallback(
        (targetZoom, anchorX, anchorY) => {
            const { cssW, cssH, dpr } = canvasSizeRef.current;
            if (!cssW || !cssH) return;
            const maxZoom = isFullscreen ? FULLSCREEN_MAX_ZOOM : INLINE_MAX_ZOOM;
            const margins = getActiveMargins(cssW);
            const curVp = getViewportTransform(cssW, cssH, basin.box, margins, cameraRef.current, dpr);

            const clampedZoom = Math.max(1, Math.min(maxZoom, targetZoom));
            if (clampedZoom <= 1.05) {
                setCamera(DEFAULT_CAMERA);
                return;
            }

            const ax = Number.isFinite(anchorX) ? anchorX : curVp.x + curVp.width / 2;
            const ay = Number.isFinite(anchorY) ? anchorY : curVp.y + curVp.height / 2;
            const normX = curVp.normMinX + (ax - curVp.x) / curVp.contentW;
            const normY = curVp.normMinY + (ay - curVp.y) / curVp.contentH;

            const nextVpProbe = getViewportTransform(
                cssW,
                cssH,
                basin.box,
                margins,
                { zoom: clampedZoom, cx: normX, cy: normY },
                dpr
            );

            // Keep anchor point visually stationary under finger/cursor when possible
            const offX = ax - (nextVpProbe.x + nextVpProbe.width / 2);
            const offY = ay - (nextVpProbe.y + nextVpProbe.height / 2);
            const adjCx = normX - offX / nextVpProbe.contentW;
            const adjCy = normY - offY / nextVpProbe.contentH;

            const finalVp = getViewportTransform(
                cssW,
                cssH,
                basin.box,
                margins,
                { zoom: clampedZoom, cx: adjCx, cy: adjCy },
                dpr
            );
            setCamera({ zoom: finalVp.zoom, cx: finalVp.cx, cy: finalVp.cy });
        },
        [basin.box, getActiveMargins, isFullscreen]
    );

    const handleZoomIn = useCallback(() => {
        applyZoomAt(cameraRef.current.zoom * 1.65);
    }, [applyZoomAt]);

    const handleZoomOut = useCallback(() => {
        const next = cameraRef.current.zoom / 1.65;
        applyZoomAt(next <= 1.08 ? 1 : next);
    }, [applyZoomAt]);

    const handleResetZoom = useCallback(() => {
        setCamera(DEFAULT_CAMERA);
    }, []);

    const handleFitTracks = useCallback(() => {
        const { cssW, cssH } = canvasSizeRef.current;
        if (!cssW || !cssH) return;
        const maxZoom = isFullscreen ? FULLSCREEN_MAX_ZOOM : INLINE_MAX_ZOOM;
        const margins = getActiveMargins(cssW);
        const nextCam = computeFitTracksCamera(plot, cssW, cssH, basin.box, margins, maxZoom);
        setCamera(nextCam);
    }, [plot, basin.box, getActiveMargins, isFullscreen]);

    // Hoisted, viewport-culled hit-testing matching active camera & exact physical margins
    const runHitTest = useCallback(
        (clientX, clientY, rect, pointerType) => {
            const { cssW, cssH, dpr } = canvasSizeRef.current;
            const w = cssW || rect.width;
            const h = cssH || rect.height;
            if (!w || !h) return;

            const margins = getActiveMargins(w);
            const vp = getViewportTransform(w, h, basin.box, margins, cameraRef.current, dpr);
            const pool = showMean && plot.meanFixes.length ? [plot.meanFixes, plot.fixes] : [plot.fixes];
            const radius = pointerType === "mouse" ? 14 : 24;
            let bestSq = radius * radius;
            let best = null;
            const ox = clientX - rect.left;
            const oy = clientY - rect.top;

            for (const list of pool) {
                for (let i = 0; i < list.length; i++) {
                    const fix = list[i];
                    if (
                        fix.x < vp.normMinX - 0.05 ||
                        fix.x > vp.normMaxX + 0.05 ||
                        fix.y < vp.normMinY - 0.05 ||
                        fix.y > vp.normMaxY + 0.05
                    ) {
                        continue;
                    }
                    const px = vp.x + (fix.x - vp.normMinX) * vp.contentW;
                    const py = vp.y + (fix.y - vp.normMinY) * vp.contentH;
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
        [plot.fixes, plot.meanFixes, showMean, basin.box, getActiveMargins]
    );

    // Two-phase 60fps native touch pinch/pan engine (scroll-safe at zoom === 1!)
    useEffect(() => {
        const stage = stageRef.current;
        if (!stage) return;

        let gesture = null;

        const clearPreview = () => {
            const canvas = canvasRef.current;
            if (canvas) {
                canvas.style.transform = "";
                canvas.style.transformOrigin = "";
            }
            isGesturingRef.current = false;
            setIsGesturing(false);
        };

        const commitPreview = (tx, ty, s, startVp) => {
            const { cssW, cssH, dpr } = canvasSizeRef.current;
            const maxZoom = isFullscreen ? FULLSCREEN_MAX_ZOOM : INLINE_MAX_ZOOM;
            const margins = getActiveMargins(cssW);
            const newZoom = Math.max(1, Math.min(maxZoom, startVp.zoom * s));
            if (newZoom <= 1.05) {
                setCamera(DEFAULT_CAMERA);
                return;
            }
            const centerX = startVp.x + startVp.width / 2;
            const centerY = startVp.y + startVp.height / 2;
            const oldX = (centerX - tx) / s;
            const oldY = (centerY - ty) / s;
            const newCx = startVp.normMinX + (oldX - startVp.x) / startVp.contentW;
            const newCy = startVp.normMinY + (oldY - startVp.y) / startVp.contentH;
            const finalVp = getViewportTransform(
                cssW,
                cssH,
                basin.box,
                margins,
                { zoom: newZoom, cx: newCx, cy: newCy },
                dpr
            );
            setCamera({ zoom: finalVp.zoom, cx: finalVp.cx, cy: finalVp.cy });
        };

        const applyPreview = (tx, ty, s) => {
            const canvas = canvasRef.current;
            if (!canvas) return;
            if (!isGesturingRef.current) {
                isGesturingRef.current = true;
                setIsGesturing(true);
            }
            if (reticleRef.current) reticleRef.current.style.display = "none";
            canvas.style.transformOrigin = "0 0";
            canvas.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${s})`;
        };

        const onTouchStart = (e) => {
            if (!e.touches.length) return;
            const rect = stage.getBoundingClientRect();
            const { cssW, cssH, dpr } = canvasSizeRef.current;
            const margins = getActiveMargins(cssW || rect.width);

            if (e.touches.length === 2) {
                tapTrackerRef.current.multi = true;
                tapTrackerRef.current.moved = true;
                const t1 = e.touches[0];
                const t2 = e.touches[1];
                const dist = Math.max(12, getTouchDistance(t1, t2));
                const mx = (t1.clientX + t2.clientX) / 2 - rect.left;
                const my = (t1.clientY + t2.clientY) / 2 - rect.top;
                const startVp = getViewportTransform(
                    cssW || rect.width,
                    cssH || rect.height,
                    basin.box,
                    margins,
                    cameraRef.current,
                    dpr
                );
                gesture = { mode: "pinch", rect, dist0: dist, mx0: mx, my0: my, tx: 0, ty: 0, s: 1, startVp };
                if (e.cancelable) e.preventDefault();
            } else if (e.touches.length === 1 && (cameraRef.current.zoom > 1.02 || isFullscreen)) {
                const t = e.touches[0];
                const startVp = getViewportTransform(
                    cssW || rect.width,
                    cssH || rect.height,
                    basin.box,
                    margins,
                    cameraRef.current,
                    dpr
                );
                gesture = {
                    mode: "pan",
                    rect,
                    x0: t.clientX,
                    y0: t.clientY,
                    tx: 0,
                    ty: 0,
                    s: 1,
                    startVp,
                    moved: false,
                };
            }
        };

        const onTouchMove = (e) => {
            if (!gesture) return;
            const maxZoom = isFullscreen ? FULLSCREEN_MAX_ZOOM : INLINE_MAX_ZOOM;
            if (e.touches.length === 2 && gesture.mode === "pinch") {
                if (e.cancelable) e.preventDefault();
                const t1 = e.touches[0];
                const t2 = e.touches[1];
                const dist = Math.max(12, getTouchDistance(t1, t2));
                const mx = (t1.clientX + t2.clientX) / 2 - gesture.rect.left;
                const my = (t1.clientY + t2.clientY) / 2 - gesture.rect.top;
                const rawS = dist / gesture.dist0;
                const s = Math.max(0.85 / gesture.startVp.zoom, Math.min((maxZoom * 1.15) / gesture.startVp.zoom, rawS));
                const tx = mx - gesture.mx0 * s;
                const ty = my - gesture.my0 * s;
                gesture.s = s;
                gesture.tx = tx;
                gesture.ty = ty;
                applyPreview(tx, ty, s);
            } else if (e.touches.length === 1 && gesture.mode === "pan") {
                const t = e.touches[0];
                const dx = t.clientX - gesture.x0;
                const dy = t.clientY - gesture.y0;
                if (!gesture.moved && Math.hypot(dx, dy) < 6) return;
                gesture.moved = true;
                if (e.cancelable) e.preventDefault();
                if (gesture.startVp.zoom > 1.02) {
                    gesture.tx = dx;
                    gesture.ty = dy;
                    applyPreview(dx, dy, 1);
                }
            }
        };

        const onTouchEnd = () => {
            if (!gesture) return;
            const g = gesture;
            gesture = null;
            const hadMovement = g.mode === "pinch" || g.moved;
            if (hadMovement && g.startVp.zoom > 1.02) {
                commitPreview(g.tx, g.ty, g.s, g.startVp);
            } else if (g.mode === "pinch") {
                commitPreview(g.tx, g.ty, g.s, g.startVp);
            }
            clearPreview();
        };

        const onWheel = (e) => {
            if (!e.ctrlKey && !e.metaKey && !isFullscreen) return;
            if (e.cancelable) e.preventDefault();
            const rect = stage.getBoundingClientRect();
            const { cssW, cssH, dpr } = canvasSizeRef.current;
            const margins = getActiveMargins(cssW || rect.width);
            const maxZoom = isFullscreen ? FULLSCREEN_MAX_ZOOM : INLINE_MAX_ZOOM;
            if (!wheelPreviewRef.current) {
                wheelPreviewRef.current = {
                    startVp: getViewportTransform(
                        cssW || rect.width,
                        cssH || rect.height,
                        basin.box,
                        margins,
                        cameraRef.current,
                        dpr
                    ),
                    s: 1,
                    tx: 0,
                    ty: 0,
                };
            }
            const wp = wheelPreviewRef.current;
            const factor = Math.exp(-e.deltaY * 0.0025);
            const mx = e.clientX - rect.left;
            const my = e.clientY - rect.top;
            const nextS = Math.max(1 / wp.startVp.zoom, Math.min(maxZoom / wp.startVp.zoom, wp.s * factor));
            const ratio = nextS / wp.s;
            wp.tx = mx - (mx - wp.tx) * ratio;
            wp.ty = my - (my - wp.ty) * ratio;
            wp.s = nextS;
            applyPreview(wp.tx, wp.ty, wp.s);

            if (wheelTimerRef.current) window.clearTimeout(wheelTimerRef.current);
            wheelTimerRef.current = window.setTimeout(() => {
                const fin = wheelPreviewRef.current;
                wheelPreviewRef.current = null;
                if (fin) {
                    commitPreview(fin.tx, fin.ty, fin.s, fin.startVp);
                    clearPreview();
                }
            }, 80);
        };

        const onIosGesture = (e) => {
            if (isFullscreen && e.cancelable) e.preventDefault();
        };

        stage.addEventListener("touchstart", onTouchStart, { passive: false });
        stage.addEventListener("touchmove", onTouchMove, { passive: false });
        stage.addEventListener("touchend", onTouchEnd);
        stage.addEventListener("touchcancel", onTouchEnd);
        stage.addEventListener("wheel", onWheel, { passive: false });
        if (isFullscreen) {
            stage.addEventListener("gesturestart", onIosGesture, { passive: false });
            stage.addEventListener("gesturechange", onIosGesture, { passive: false });
        }

        return () => {
            stage.removeEventListener("touchstart", onTouchStart);
            stage.removeEventListener("touchmove", onTouchMove);
            stage.removeEventListener("touchend", onTouchEnd);
            stage.removeEventListener("touchcancel", onTouchEnd);
            stage.removeEventListener("wheel", onWheel);
            if (isFullscreen) {
                stage.removeEventListener("gesturestart", onIosGesture);
                stage.removeEventListener("gesturechange", onIosGesture);
            }
            if (wheelTimerRef.current) {
                window.clearTimeout(wheelTimerRef.current);
                wheelTimerRef.current = null;
                wheelPreviewRef.current = null;
            }
            clearPreview();
        };
    }, [isFullscreen, basin.box, getActiveMargins]);

    // Unified Pointer handlers (zero-latency touch tap-to-inspect on pointerup + desktop drag-pan & hover)
    const handlePointerDown = useCallback(
        (e) => {
            if (e.pointerType === "touch") {
                if (tapTrackerRef.current.pointerId !== null && tapTrackerRef.current.pointerId !== e.pointerId) {
                    tapTrackerRef.current.multi = true;
                    tapTrackerRef.current.moved = true;
                    return;
                }
                tapTrackerRef.current.pointerId = e.pointerId;
                tapTrackerRef.current.downX = e.clientX;
                tapTrackerRef.current.downY = e.clientY;
                tapTrackerRef.current.moved = false;
                tapTrackerRef.current.multi = false;
                return;
            }
            // Desktop mouse drag-pan when zoomed in
            if (e.button === 0 && cameraRef.current.zoom > 1.02) {
                const { cssW, cssH, dpr } = canvasSizeRef.current;
                const margins = getActiveMargins(cssW);
                mouseDragRef.current = {
                    x0: e.clientX,
                    y0: e.clientY,
                    dx: 0,
                    dy: 0,
                    moved: false,
                    startVp: getViewportTransform(cssW, cssH, basin.box, margins, cameraRef.current, dpr),
                };
                e.currentTarget.setPointerCapture?.(e.pointerId);
            } else {
                const rect = e.currentTarget.getBoundingClientRect();
                runHitTest(e.clientX, e.clientY, rect, "mouse");
            }
        },
        [basin.box, getActiveMargins, runHitTest]
    );

    const handlePointerMove = useCallback(
        (e) => {
            if (e.pointerType === "touch") {
                if (
                    tapTrackerRef.current.pointerId === e.pointerId &&
                    Math.hypot(e.clientX - tapTrackerRef.current.downX, e.clientY - tapTrackerRef.current.downY) > 10
                ) {
                    tapTrackerRef.current.moved = true;
                }
                return;
            }
            if (mouseDragRef.current) {
                const d = mouseDragRef.current;
                d.dx = e.clientX - d.x0;
                d.dy = e.clientY - d.y0;
                if (!d.moved && Math.hypot(d.dx, d.dy) < 5) return;
                d.moved = true;
                const canvas = canvasRef.current;
                if (canvas) {
                    if (!isGesturingRef.current) {
                        isGesturingRef.current = true;
                        setIsGesturing(true);
                    }
                    if (reticleRef.current) reticleRef.current.style.display = "none";
                    canvas.style.transformOrigin = "0 0";
                    canvas.style.transform = `translate3d(${d.dx}px, ${d.dy}px, 0)`;
                }
                return;
            }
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

    const handlePointerUp = useCallback(
        (e) => {
            if (e.pointerType === "touch") {
                const tt = tapTrackerRef.current;
                if (tt.pointerId !== e.pointerId) return;
                const cleanTap = !tt.moved && !tt.multi;
                tt.pointerId = null;
                tt.multi = false;
                if (!cleanTap) return;

                const now = performance.now();
                const isDoubleTap =
                    now - tt.lastTapTime < 280 &&
                    Math.hypot(e.clientX - tt.lastTapX, e.clientY - tt.lastTapY) < 24;

                const rect = e.currentTarget.getBoundingClientRect();
                if (isDoubleTap) {
                    tt.lastTapTime = 0;
                    setHoveredFix(null);
                    if (cameraRef.current.zoom > 1.05) {
                        setCamera(DEFAULT_CAMERA);
                    } else {
                        applyZoomAt(2.25, e.clientX - rect.left, e.clientY - rect.top);
                    }
                    return;
                }
                tt.lastTapTime = now;
                tt.lastTapX = e.clientX;
                tt.lastTapY = e.clientY;
                runHitTest(e.clientX, e.clientY, rect, "touch");
                return;
            }
            if (mouseDragRef.current) {
                const d = mouseDragRef.current;
                mouseDragRef.current = null;
                const canvas = canvasRef.current;
                if (canvas) {
                    canvas.style.transform = "";
                    canvas.style.transformOrigin = "";
                }
                isGesturingRef.current = false;
                setIsGesturing(false);
                if (d.moved) {
                    const { cssW, cssH, dpr } = canvasSizeRef.current;
                    const margins = getActiveMargins(cssW);
                    const newCx = d.startVp.cx - d.dx / d.startVp.contentW;
                    const newCy = d.startVp.cy - d.dy / d.startVp.contentH;
                    const finalVp = getViewportTransform(
                        cssW,
                        cssH,
                        basin.box,
                        margins,
                        { zoom: d.startVp.zoom, cx: newCx, cy: newCy },
                        dpr
                    );
                    setCamera({ zoom: finalVp.zoom, cx: finalVp.cx, cy: finalVp.cy });
                } else {
                    const rect = e.currentTarget.getBoundingClientRect();
                    runHitTest(e.clientX, e.clientY, rect, "mouse");
                }
            }
        },
        [applyZoomAt, basin.box, getActiveMargins, runHitTest]
    );

    const handlePointerCancel = useCallback((e) => {
        if (e.pointerType === "touch") {
            tapTrackerRef.current.pointerId = null;
            tapTrackerRef.current.moved = true;
        }
        mouseDragRef.current = null;
        isGesturingRef.current = false;
        setIsGesturing(false);
        if (canvasRef.current) {
            canvasRef.current.style.transform = "";
            canvasRef.current.style.transformOrigin = "";
        }
    }, []);

    const handlePointerLeave = useCallback((e) => {
        if (hitRafRef.current) {
            cancelAnimationFrame(hitRafRef.current);
            hitRafRef.current = null;
        }
        if (e.pointerType !== "touch" && !mouseDragRef.current) {
            setHoveredFix(null);
        }
    }, []);

    // On-the-fly PNG generator for exact current slider hour (always unzoomed Forcast.py framing!)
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

    // Background desktop right-click PNG overlay (strictly hover+fine & unzoomed inline)
    useEffect(() => {
        if (!frameKey || isPlaying || !layers || isFullscreen || camera.zoom > 1.01) {
            setNativeImage(null);
            return;
        }
        if (!canUseDesktopRightClickOverlay()) {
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
    }, [frameKey, isPlaying, layers, isFullscreen, camera.zoom, plot.count, getPngBlob]);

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
    const isZoomed = camera.zoom > 1.02;
    const hasOverlayImg = Boolean(
        nativeImage &&
            nativeImage.key === frameKey &&
            !isPlaying &&
            !isFullscreen &&
            !isZoomed &&
            canUseDesktopRightClickOverlay()
    );

    // Zero-loop container aspect ratio (exact geoAspect on mobile inset margins)
    const desktopAspect = useMemo(() => {
        const refW = 720;
        const m = DEFAULT_LIVE_MARGINS;
        const plotW = refW - m.left - m.right;
        const plotH = plotW / geoAspect;
        return refW / (plotH + m.top + m.bottom);
    }, [geoAspect]);
    const containerAspect = isMobileCompact ? geoAspect : desktopAspect;
    const coarse = isCoarsePointer();

    // Shared single live map stage (mounted inside <dialog> when fullscreen, inline otherwise)
    const mapStageNode = (fullscreenMode) => (
        <div
            ref={stageRef}
            className={`relative w-full overflow-hidden select-none ${
                fullscreenMode
                    ? "h-full bg-slate-950 touch-none"
                    : `bg-white border-y sm:border border-slate-700/80 rounded-none sm:rounded-xl shadow-inner ${
                          isZoomed ? "touch-none" : "touch-pan-y"
                      }`
            }`}
            style={
                fullscreenMode
                    ? undefined
                    : {
                          aspectRatio: containerAspect,
                          maxWidth: isMobileCompact
                              ? "100%"
                              : `min(100%, calc(34rem * ${containerAspect.toFixed(3)}))`,
                      }
            }
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerCancel}
            onPointerLeave={handlePointerLeave}
            onContextMenu={() => setIsPlaying(false)}
        >
            <canvas
                ref={canvasRef}
                role="img"
                aria-label={`${modelDisplay} forecast tracks | ${timestamps.forecastSpan} | ${timestamps.throughText}`}
                className={`block w-full h-full will-change-transform ${
                    isZoomed ? "cursor-grab active:cursor-grabbing" : "cursor-crosshair"
                }`}
            />

            {/* 0-VRAM DOM highlight reticle (updates in <1ms with zero canvas redraw!) */}
            <div
                ref={reticleRef}
                style={{ display: "none" }}
                className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 w-4 h-4 rounded-full border-2 ring-2 ring-white shadow-md z-10"
            />

            {/* Invisible desktop PNG overlay for native Right-click Save/Copy exact-hour PNG */}
            {hasOverlayImg && (
                <img
                    src={nativeImage.url}
                    alt=""
                    draggable={false}
                    className="absolute inset-0 w-full h-full opacity-0 cursor-crosshair z-[5]"
                />
            )}

            {/* Floating Top-Right Map Inspection Toolbar (Focus + Zoom + Fullscreen) */}
            {!loading && !error && layers && (
                <div
                    className="absolute top-2 right-2 z-20 flex items-center gap-0.5 bg-slate-950/75 backdrop-blur-md border border-white/15 rounded-xl p-0.5 shadow-lg"
                    onPointerDown={(e) => e.stopPropagation()}
                    onPointerUp={(e) => e.stopPropagation()}
                    onClick={(e) => e.stopPropagation()}
                    onTouchStart={(e) => e.stopPropagation()}
                    onTouchEnd={(e) => e.stopPropagation()}
                >
                    {hasAnyFixes && (
                        <button
                            type="button"
                            aria-label="Zoom to active tracks"
                            title="Zoom to active tracks"
                            onClick={handleFitTracks}
                            className="min-h-[30px] min-w-[30px] sm:min-h-[34px] sm:min-w-[34px] flex items-center justify-center rounded-lg text-cyan-300 hover:bg-white/10 active:bg-white/20 cursor-pointer transition"
                        >
                            <Crosshair className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                        </button>
                    )}
                    <button
                        type="button"
                        aria-label="Zoom in"
                        title="Zoom in"
                        disabled={camera.zoom >= (fullscreenMode ? FULLSCREEN_MAX_ZOOM : INLINE_MAX_ZOOM) - 0.01}
                        onClick={handleZoomIn}
                        className="min-h-[30px] min-w-[30px] sm:min-h-[34px] sm:min-w-[34px] flex items-center justify-center rounded-lg text-slate-100 hover:bg-white/10 active:bg-white/20 disabled:opacity-35 cursor-pointer transition"
                    >
                        <ZoomIn className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                    </button>
                    {isZoomed && (
                        <button
                            type="button"
                            aria-label="Zoom out"
                            title="Zoom out"
                            onClick={handleZoomOut}
                            className="min-h-[30px] min-w-[30px] sm:min-h-[34px] sm:min-w-[34px] flex items-center justify-center rounded-lg text-slate-100 hover:bg-white/10 active:bg-white/20 cursor-pointer transition"
                        >
                            <ZoomOut className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                        </button>
                    )}
                    {!fullscreenMode && (
                        <button
                            type="button"
                            aria-label="Expand map fullscreen"
                            title="Fullscreen inspect"
                            onClick={() => setIsFullscreen(true)}
                            className="min-h-[30px] min-w-[30px] sm:min-h-[34px] sm:min-w-[34px] flex items-center justify-center rounded-lg text-cyan-300 hover:bg-white/10 active:bg-white/20 cursor-pointer transition"
                        >
                            <Maximize2 className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                        </button>
                    )}
                </div>
            )}

            {/* Bottom-Left Reset Pill (always reachable when zoomed so mobile users never feel trapped!) */}
            {isZoomed && !isGesturing && (
                <button
                    type="button"
                    aria-label="Reset map zoom"
                    onPointerDown={(e) => e.stopPropagation()}
                    onPointerUp={(e) => e.stopPropagation()}
                    onTouchStart={(e) => e.stopPropagation()}
                    onTouchEnd={(e) => e.stopPropagation()}
                    onClick={(e) => {
                        e.stopPropagation();
                        handleResetZoom();
                    }}
                    className={`absolute left-2 z-20 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-950/80 backdrop-blur-md border border-cyan-400/50 text-[11px] font-black text-cyan-200 shadow-lg cursor-pointer hover:bg-slate-900 ${
                        fullscreenMode ? "top-2" : isMobileCompact ? "bottom-7" : "bottom-2"
                    }`}
                >
                    <RotateCcw className="w-3 h-3" />
                    <span>{camera.zoom.toFixed(1)}× · Reset</span>
                </button>
            )}

            {/* Fullscreen tapped-fix chip floating neatly above the bottom HUD */}
            {fullscreenMode && hoveredFix && !isGesturing && (
                <div
                    className="absolute bottom-2 left-1/2 -translate-x-1/2 z-20 max-w-[94vw] flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-950/90 border border-white/15 text-[11px] font-mono text-slate-200 shadow-xl"
                    onPointerDown={(e) => e.stopPropagation()}
                    onPointerUp={(e) => e.stopPropagation()}
                >
                    <span
                        className="w-2.5 h-2.5 rounded-full border-2 shrink-0"
                        style={{
                            borderColor:
                                hoveredFix.member === "mean"
                                    ? "#ffffff"
                                    : getPressureColor(hoveredFix.point[4]) || "#94a3b8",
                        }}
                    />
                    <span className="truncate">
                        <strong className="text-cyan-300">
                            {hoveredFix.member === "mean" ? hoveredFix.label || "Mean" : `M${hoveredFix.member}`}
                        </strong>{" "}
                        {hoveredFix.id} · +{hoveredFix.point[0]}h ·{" "}
                        {hoveredFix.point[4] !== null ? `${hoveredFix.point[4]} hPa` : "N/A"}
                        {hoveredFix.point[3] !== null ? ` · ${hoveredFix.point[3]} kt` : ""}
                    </span>
                    <button
                        type="button"
                        aria-label="Clear selected fix"
                        onClick={() => setHoveredFix(null)}
                        className="text-slate-400 hover:text-white cursor-pointer shrink-0"
                    >
                        <X className="w-3.5 h-3.5" />
                    </button>
                </div>
            )}

            {/* Loading / Error Overlays */}
            {(loading || (!layers && !layersError)) && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-slate-950/75 backdrop-blur-sm z-30">
                    <Loader2 className="w-7 h-7 text-cyan-400 animate-spin" />
                    <span className="text-xs font-bold text-slate-200 px-4 text-center">
                        Loading {modelDisplay} ensemble tracks...
                    </span>
                </div>
            )}

            {(error || layersError) && !loading && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-slate-950/85 backdrop-blur-sm p-6 text-center z-30">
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
    );

    return (
        <div
            ref={stageWrapRef}
            data-interactive-tracks="true"
            className="flex flex-col gap-2.5 sm:gap-3 mt-1.5 sm:mt-2 focus:outline-none min-w-0"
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

            {/* Full-Bleed Mobile / Centered Desktop True PlateCarree Map Stage */}
            <div className="-mx-2.5 sm:mx-0 flex justify-center">
                {isFullscreen ? (
                    <div
                        className="w-full flex flex-col items-center justify-center gap-2 bg-slate-950/90 border-y sm:border border-white/10 sm:rounded-xl text-xs text-slate-400"
                        style={{ aspectRatio: containerAspect }}
                    >
                        <span>Inspecting map in fullscreen</span>
                        <button
                            type="button"
                            onClick={() => setIsFullscreen(false)}
                            className="px-3 py-1.5 rounded-lg bg-cyan-500/20 border border-cyan-400/40 text-cyan-200 font-bold cursor-pointer"
                        >
                            Return inline
                        </button>
                    </div>
                ) : (
                    mapStageNode(false)
                )}
            </div>

            {/* External compact Pressure Legend on mobile (keeps mobile map 100% unobstructed!) */}
            {isMobileCompact && (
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
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 min-w-0">
                            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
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
                                <span className="text-white font-bold">{hoveredFix.id}</span>
                            </span>
                            <span className="text-cyan-200 whitespace-nowrap">+{hoveredFix.point[0]}h</span>
                            <span className="whitespace-nowrap">
                                {formatCoord(hoveredFix.point[1], true)}{" "}
                                {formatCoord(hoveredFix.point[2], false)}
                            </span>
                            <span className="text-slate-100 font-bold whitespace-nowrap">
                                {hoveredFix.point[4] !== null ? `${hoveredFix.point[4]} hPa` : "N/A"}
                            </span>
                            {hoveredFix.point[3] !== null && (
                                <span className="text-slate-300 whitespace-nowrap">
                                    {hoveredFix.point[3]} kt ({Math.round(hoveredFix.point[3] * 1.852)} km/h)
                                </span>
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
                            ? "Tap a ring for details • Double-tap or pinch to zoom"
                            : "Hover a ring for fix details • Right-click map to save or copy exact hour PNG"}
                    </span>
                )}
            </div>

            {/* Cumulative Forecast Hour Slider & Playback (full-width slider on mobile!) */}
            <div className="flex flex-col gap-2.5 bg-slate-950/80 border border-white/5 rounded-xl p-3">
                <div className="flex flex-col sm:flex-row sm:items-center gap-2">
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

            {/* Fullscreen Portrait & Landscape Map Inspector (<dialog> with 100dvh + safe-area insets) */}
            <dialog
                ref={fullscreenDialogRef}
                tabIndex={-1}
                aria-label={`${modelDisplay} fullscreen map inspector`}
                onClose={() => {
                    setIsFullscreen(false);
                    setCamera(DEFAULT_CAMERA);
                }}
                className="fixed inset-0 m-0 p-0 border-0 w-[100dvw] h-[100dvh] max-w-none max-h-none bg-slate-950 text-slate-100 overflow-hidden backdrop:bg-black/95 focus:outline-none"
            >
                {isFullscreen && (
                    <div
                        className="w-full h-full flex flex-col bg-slate-950"
                        style={{
                            paddingTop: "max(0.375rem, env(safe-area-inset-top))",
                            paddingBottom: "max(0.375rem, env(safe-area-inset-bottom))",
                            paddingLeft: "max(0.375rem, env(safe-area-inset-left))",
                            paddingRight: "max(0.375rem, env(safe-area-inset-right))",
                        }}
                    >
                        {/* Slim Top HUD */}
                        <div className="shrink-0 flex items-center justify-between gap-2 px-2 py-1.5 border-b border-white/10">
                            <div className="flex items-center gap-1.5 min-w-0">
                                <span className="text-[11px] font-black text-cyan-300 truncate shrink-0">
                                    {modelDisplay}
                                </span>
                                <select
                                    id="fs-basin-select"
                                    name="fsBasin"
                                    aria-label="Fullscreen basin"
                                    value={basinKey}
                                    onChange={(e) => {
                                        setIsPlaying(false);
                                        setSelectedMember("");
                                        setBasinKey(e.target.value);
                                    }}
                                    className="max-w-[140px] sm:max-w-[200px] min-w-0 bg-slate-900 text-slate-100 text-[10px] font-bold border border-white/15 rounded-lg px-2 py-1.5 truncate cursor-pointer"
                                >
                                    {Object.values(TRACK_BASINS).map((b) => (
                                        <option key={b.id} value={b.id}>
                                            {b.name}
                                        </option>
                                    ))}
                                </select>
                            </div>

                            <div className="flex items-center gap-1 shrink-0">
                                {basinOverlapsPar && (
                                    <button
                                        type="button"
                                        onClick={togglePar}
                                        aria-pressed={showPar}
                                        className={`min-h-[30px] px-2 rounded-lg text-[10px] font-black border cursor-pointer ${
                                            showPar
                                                ? "bg-orange-500/20 border-orange-400/50 text-orange-300"
                                                : "bg-slate-900 border-white/10 text-slate-400"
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
                                        className={`min-h-[30px] px-2 rounded-lg text-[10px] font-black border cursor-pointer ${
                                            showMean
                                                ? "bg-slate-100/15 border-white/40 text-white"
                                                : "bg-slate-900 border-white/10 text-slate-400"
                                        }`}
                                    >
                                        {meanButtonLabel}
                                    </button>
                                )}
                                <button
                                    type="button"
                                    disabled={!frameKey}
                                    onClick={handleSavePng}
                                    aria-label="Save full-basin PNG"
                                    title="Save full-basin PNG"
                                    className="min-h-[30px] min-w-[30px] flex items-center justify-center rounded-lg bg-cyan-500/20 border border-cyan-400/40 text-cyan-200 disabled:opacity-40 cursor-pointer"
                                >
                                    <Download className="w-3.5 h-3.5" />
                                </button>
                                <button
                                    type="button"
                                    aria-label="Close fullscreen map"
                                    onClick={() => fullscreenDialogRef.current?.close()}
                                    className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded-lg bg-slate-900 border border-white/15 text-slate-100 hover:bg-slate-800 cursor-pointer"
                                >
                                    <X className="w-4 h-4" />
                                </button>
                            </div>
                        </div>

                        {/* Center Full-Viewport Stage */}
                        <div className="flex-1 min-h-0 relative w-full">{mapStageNode(true)}</div>

                        {/* Slim Bottom Playback HUD */}
                        <div className="shrink-0 flex flex-col gap-1 px-2 pt-1.5 pb-1 border-t border-white/10 bg-slate-950">
                            <div className="flex items-center gap-1.5">
                                <button
                                    type="button"
                                    disabled={!effectiveMaxLead}
                                    aria-label={isPlaying ? "Pause tracks" : "Play tracks"}
                                    onClick={() => {
                                        if (leadHour >= effectiveMaxLead) setLeadHour(0);
                                        setIsPlaying((p) => !p);
                                    }}
                                    className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg bg-cyan-500/20 border border-cyan-400/40 text-cyan-300 disabled:opacity-40 cursor-pointer shrink-0"
                                >
                                    {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                                </button>
                                <button
                                    type="button"
                                    disabled={leadHour <= 0}
                                    aria-label="Previous forecast hour"
                                    onClick={() => handleHourChange(leadHour - step)}
                                    className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg bg-slate-900 border border-white/10 text-slate-200 disabled:opacity-35 cursor-pointer shrink-0"
                                >
                                    <ChevronLeft className="w-3.5 h-3.5" />
                                </button>
                                <input
                                    id="fs-hour-slider"
                                    name="fsHour"
                                    type="range"
                                    aria-label="Fullscreen forecast hour"
                                    min={0}
                                    max={effectiveMaxLead}
                                    step={step}
                                    value={leadHour}
                                    disabled={!effectiveMaxLead}
                                    onChange={(e) => handleHourChange(e.target.valueAsNumber)}
                                    className="flex-1 min-w-0 h-2 accent-cyan-400 cursor-pointer"
                                />
                                <button
                                    type="button"
                                    disabled={leadHour >= effectiveMaxLead}
                                    aria-label="Next forecast hour"
                                    onClick={() => handleHourChange(leadHour + step)}
                                    className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg bg-slate-900 border border-white/10 text-slate-200 disabled:opacity-35 cursor-pointer shrink-0"
                                >
                                    <ChevronRight className="w-3.5 h-3.5" />
                                </button>
                                <button
                                    type="button"
                                    disabled={!effectiveMaxLead || leadHour === effectiveMaxLead}
                                    onClick={() => handleHourChange(effectiveMaxLead)}
                                    className="min-h-[34px] px-2 rounded-lg bg-slate-900 border border-white/10 text-[10px] font-black text-slate-200 disabled:opacity-40 cursor-pointer shrink-0"
                                >
                                    All
                                </button>
                            </div>
                            <div className="flex items-center justify-between gap-2 text-[10px] font-mono text-slate-300">
                                <span className="truncate">
                                    <strong className="text-cyan-300">+{leadHour}h</strong> · {timestamps.throughText}
                                </span>
                                <span className="text-slate-400 shrink-0">
                                    {plot.count.toLocaleString()} trk · {minPresDisplay}
                                </span>
                            </div>
                        </div>
                    </div>
                )}
            </dialog>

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
