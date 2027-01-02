import { PAR, parseUtcInitDate } from "./spaghettiConfig.js";
import {
    parseCSV,
    parseLeadTimeHours,
    normalizeLon180,
    hasCorruptJump,
} from "./spaghettiAnalysis.js";

export const FORECAST_MODEL_TO_DATASET = {
    fnv3_base: "fnv3p2",
    fnv3p1: "fnv3p1",
    wnv3: "oper",
    fnv3_large: "large",
    ifs: "ifs",
    aifs: "aifs",
    aigefs: "aigefs",
};

export const MODEL_DISPLAY_NAMES = {
    fnv3_base: "GDM WNC2",
    fnv3p1: "GDM WNC1",
    wnv3: "GDM WNC3",
    fnv3_large: "WNC 1000",
    ifs: "ECMWF IFS",
    aifs: "ECMWF AIFS",
    aigefs: "AI-GEFS",
};

export const TRACK_BASINS = {
    wp: { id: "wp", name: "Western Pacific", box: [105, 0, 155, 40] },
    ph: { id: "ph", name: "Philippines / PAR", box: [112, 3, 138, 27] },
    wp_wide: { id: "wp_wide", name: "Wide Western Pacific", box: [95, 0, 185, 45] },
    cp: { id: "cp", name: "Central North Pacific", box: [155, 0, 245, 45] },
    ep: { id: "ep", name: "Eastern North Pacific", box: [-155, 0, -65, 45] },
    na: { id: "na", name: "North Atlantic", box: [-105, 0, -15, 45] },
    ni: { id: "ni", name: "North Indian Ocean", box: [30, 0, 120, 45] },
    si: { id: "si", name: "South Indian Ocean", box: [25, -45, 115, 0] },
    au: { id: "au", name: "Australian Region", box: [85, -45, 175, 0] },
    sp: { id: "sp", name: "South Pacific", box: [135, -45, 225, 0] },
};

// Exact central pressure (hPa) color ranges from Forcast.py
export const PRESSURE_RANGES = [
    { label: "< 920 hPa", color: "#FF007F", test: (p) => p < 920 },
    { label: "920–945 hPa", color: "#A83232", test: (p) => p >= 920 && p <= 945 },
    { label: "945–970 hPa", color: "#E67E22", test: (p) => p > 945 && p <= 970 },
    { label: "970–990 hPa", color: "#F1C40F", test: (p) => p > 970 && p <= 990 },
    { label: "990–1005 hPa", color: "#2ECC71", test: (p) => p > 990 && p <= 1005 },
    { label: "> 1005 hPa", color: "#3498DB", test: (p) => p > 1005 },
];

// Weakest -> strongest drawing order so intense cyclone cores always draw on top
const PRESSURE_DRAW_ORDER = PRESSURE_RANGES.slice().reverse();

export const MOBILE_BREAKPOINT_PX = 560;
export const DEFAULT_LIVE_MARGINS = { left: 46, top: 8, right: 10, bottom: 24 };
export const MOBILE_INSET_MARGINS = { left: 2, top: 2, right: 2, bottom: 2 };
export const COMPACT_LIVE_MARGINS = { left: 34, top: 6, right: 6, bottom: 20 };
export const THUMB_MARGINS = { left: 32, top: 6, right: 6, bottom: 18 };
export const EXPORT_MARGINS = { left: 74, top: 108, right: 24, bottom: 44 };
export const DEFAULT_CAMERA = { zoom: 1, cx: 0.5, cy: 0.5 };

// Byte-budgeted LRU cache for unzoomed (1x) static offscreen basemap canvases
const basemapCache = new Map();
let totalBasemapBytes = 0;
const MAX_BASEMAP_CACHE = 8;
const ARC_CHUNK_SIZE = 1500;

function getMaxBasemapBytes() {
    if (typeof window !== "undefined") {
        const isCoarse = window.matchMedia?.("(pointer: coarse)")?.matches;
        const lowMem = typeof navigator !== "undefined" && Number(navigator.deviceMemory || 0) > 0 && navigator.deviceMemory <= 4;
        if (isCoarse || lowMem) return 32 * 1024 * 1024;
    }
    return 64 * 1024 * 1024;
}

export function getPressureColor(pressure) {
    if (pressure === null || pressure === undefined || Number.isNaN(pressure)) {
        return null;
    }
    if (pressure < 920) return "#FF007F";
    if (pressure <= 945) return "#A83232";
    if (pressure <= 970) return "#E67E22";
    if (pressure <= 990) return "#F1C40F";
    if (pressure <= 1005) return "#2ECC71";
    return "#3498DB";
}

export function wrapLonDelta(delta) {
    return ((((delta + 180) % 360) + 360) % 360) - 180;
}

export function getBasinAspect(box) {
    const [west, south, east, north] = box;
    return Math.max(0.5, (east - west) / Math.max(1, north - south));
}

/**
 * Computes a centered, uniform PlateCarree plot rectangle (scaleX === scaleY)
 * inside `width × height` minus `margins`, guaranteeing 0% geographic distortion.
 */
export function getPlotRect(width, height, box, margins = DEFAULT_LIVE_MARGINS) {
    const [west, south, east, north] = box;
    const lonSpan = Math.max(1, east - west);
    const latSpan = Math.max(1, north - south);
    const availW = Math.max(1, width - margins.left - margins.right);
    const availH = Math.max(1, height - margins.top - margins.bottom);
    const scale = Math.min(availW / lonSpan, availH / latSpan);
    const plotW = lonSpan * scale;
    const plotH = latSpan * scale;
    const offsetX = margins.left + (availW - plotW) / 2;
    const offsetY = margins.top + (availH - plotH) / 2;
    return { x: offsetX, y: offsetY, width: plotW, height: plotH, scale };
}

export function getLiveMargins(width) {
    return width < MOBILE_BREAKPOINT_PX ? MOBILE_INSET_MARGINS : DEFAULT_LIVE_MARGINS;
}

/**
 * Computes a physical-pixel-snapped, uniform PlateCarree viewport transform
 * (scaleX === scaleY) for any zoom level and camera center.
 * At zoom = 1 it matches `getPlotRect` identically (snapped to device pixels).
 */
export function getViewportTransform(
    width,
    height,
    box,
    margins = DEFAULT_LIVE_MARGINS,
    camera = DEFAULT_CAMERA,
    dpr = 1
) {
    const safeDpr = Math.max(1, Number(dpr) || 1);
    const [west, south, east, north] = box;
    const lonSpan = Math.max(1, east - west);
    const latSpan = Math.max(1, north - south);
    const baseRect = getPlotRect(width, height, box, margins);

    const zoom = Math.max(1, Number(camera?.zoom) || 1);
    const effScale = baseRect.scale * zoom;
    const contentW = lonSpan * effScale;
    const contentH = latSpan * effScale;

    const availW = Math.max(1, width - margins.left - margins.right);
    const availH = Math.max(1, height - margins.top - margins.bottom);

    const devW = Math.max(1, Math.round(Math.min(availW, contentW) * safeDpr));
    const devH = Math.max(1, Math.round(Math.min(availH, contentH) * safeDpr));
    const plotW = devW / safeDpr;
    const plotH = devH / safeDpr;

    const devX = Math.round((margins.left + (availW - plotW) / 2) * safeDpr);
    const devY = Math.round((margins.top + (availH - plotH) / 2) * safeDpr);
    const plotX = devX / safeDpr;
    const plotY = devY / safeDpr;

    const halfNormX = Math.min(0.5, (plotW / effScale) / lonSpan / 2);
    const halfNormY = Math.min(0.5, (plotH / effScale) / latSpan / 2);
    const rawCx = Number.isFinite(camera?.cx) ? camera.cx : 0.5;
    const rawCy = Number.isFinite(camera?.cy) ? camera.cy : 0.5;
    const cx = halfNormX >= 0.5 ? 0.5 : Math.max(halfNormX, Math.min(1 - halfNormX, rawCx));
    const cy = halfNormY >= 0.5 ? 0.5 : Math.max(halfNormY, Math.min(1 - halfNormY, rawCy));

    const normMinX = cx - halfNormX;
    const normMaxX = cx + halfNormX;
    const normMinY = cy - halfNormY;
    const normMaxY = cy + halfNormY;

    const viewBox = [
        west + normMinX * lonSpan,
        north - normMaxY * latSpan,
        west + normMaxX * lonSpan,
        north - normMinY * latSpan,
    ];

    return {
        x: plotX,
        y: plotY,
        width: plotW,
        height: plotH,
        devX,
        devY,
        devW,
        devH,
        scale: effScale,
        contentW,
        contentH,
        zoom,
        cx,
        cy,
        normMinX,
        normMaxX,
        normMinY,
        normMaxY,
        viewBox,
    };
}

export function normToPlotPx(x, y, vp) {
    return [
        vp.x + (x - vp.normMinX) * vp.contentW,
        vp.y + (y - vp.normMinY) * vp.contentH,
    ];
}

export function computeFitTracksCamera(
    plot,
    width,
    height,
    box,
    margins = DEFAULT_LIVE_MARGINS,
    maxZoom = 4
) {
    const pools = [];
    if (plot?.fixes?.length) pools.push(plot.fixes);
    if (plot?.meanFixes?.length) pools.push(plot.meanFixes);
    if (pools.length === 0) return { ...DEFAULT_CAMERA };

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const list of pools) {
        for (let i = 0; i < list.length; i++) {
            const node = list[i];
            if (node.x < minX) minX = node.x;
            if (node.x > maxX) maxX = node.x;
            if (node.y < minY) minY = node.y;
            if (node.y > maxY) maxY = node.y;
        }
    }
    if (!Number.isFinite(minX)) return { ...DEFAULT_CAMERA };

    const rawSpanX = Math.max(0.01, maxX - minX);
    const rawSpanY = Math.max(0.01, maxY - minY);
    const padX = Math.max(0.04, rawSpanX * 0.22);
    const padY = Math.max(0.04, rawSpanY * 0.22);
    const targetSpanX = Math.max(0.16, rawSpanX + padX * 2);
    const targetSpanY = Math.max(0.16, rawSpanY + padY * 2);

    const [west, south, east, north] = box;
    const lonSpan = Math.max(1, east - west);
    const latSpan = Math.max(1, north - south);
    const baseRect = getPlotRect(width, height, box, margins);
    const availW = Math.max(1, width - margins.left - margins.right);
    const availH = Math.max(1, height - margins.top - margins.bottom);

    const zoomX = availW / (targetSpanX * lonSpan * baseRect.scale);
    const zoomY = availH / (targetSpanY * latSpan * baseRect.scale);
    const zoom = Math.max(1.25, Math.min(maxZoom, Math.min(zoomX, zoomY)));

    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const vp = getViewportTransform(width, height, box, margins, { zoom, cx, cy }, 1);
    return { zoom: vp.zoom, cx: vp.cx, cy: vp.cy };
}

export function inferStepHours(tracks) {
    const diffs = new Map();
    for (const trk of tracks) {
        const pts = trk.points;
        for (let i = 1; i < pts.length; i++) {
            const d = pts[i][0] - pts[i - 1][0];
            if (d > 0 && d <= 24 && Number.isInteger(d)) {
                diffs.set(d, (diffs.get(d) || 0) + 1);
            }
        }
    }
    if (diffs.size === 0) return 6;
    let bestStep = 6;
    let bestCount = -1;
    for (const [step, count] of diffs.entries()) {
        if (count > bestCount || (count === bestCount && step < bestStep)) {
            bestStep = step;
            bestCount = count;
        }
    }
    return bestStep;
}

function splitPointsIntoTracks(sortedPts) {
    const result = [];
    let current = [];
    for (const pt of sortedPts) {
        const prev = current[current.length - 1];
        if (!prev) {
            current.push(pt);
        } else if (pt.h === prev.h || pt.h - prev.h > 24) {
            if (current.length >= 2) result.push(current);
            current = [pt];
        } else {
            current.push(pt);
        }
    }
    if (current.length >= 2) result.push(current);
    return result;
}

function finalizeTrackGroups(groupedMap) {
    const tracks = [];
    let maxLead = 0;

    for (const bucket of groupedMap.values()) {
        const pts = bucket.pts;
        if (pts.length < 2) continue;
        pts.sort((a, b) => a.h - b.h);

        let needsSplit = false;
        for (let i = 1; i < pts.length; i++) {
            if (pts[i].h === pts[i - 1].h || pts[i].h - pts[i - 1].h > 24) {
                needsSplit = true;
                break;
            }
        }

        const chunks = needsSplit ? splitPointsIntoTracks(pts) : [pts];
        for (const chunk of chunks) {
            if (chunk.length < 2 || hasCorruptJump(chunk)) continue;
            const compact = chunk.map((p) => {
                if (p.h > maxLead) maxLead = p.h;
                return [
                    p.h,
                    Math.round(p.lat * 100) / 100,
                    Math.round(p.lon * 100) / 100,
                    p.windKt,
                    p.pres,
                ];
            });
            tracks.push({
                member: bucket.member,
                id: bucket.id,
                points: compact,
            });
        }
    }

    return { tracks, maxLead };
}

function pushTrackRow(groupedMap, member, id, h, lat, lon, windKt, pres) {
    const key = id ? `${id}::${member}` : member;
    let bucket = groupedMap.get(key);
    if (!bucket) {
        bucket = { member, id: id || `M${member}`, pts: [] };
        groupedMap.set(key, bucket);
    }
    bucket.pts.push({ h, lat, lon, windKt, pres });
}

/**
 * Checks whether a CSV row represents an official deterministic control track,
 * mirroring `get_ecmwf_control_or_paired_track` in forecasttrack.py.
 */
function isControlRow(row, datasetId, hasForecastTypeCol) {
    if (row.forecast_type !== undefined && String(row.forecast_type).trim() !== "") {
        const ft = parseFloat(row.forecast_type);
        if (Number.isFinite(ft) && ft === 0) return true;
    }
    const isCtrlRaw = String(row.is_control ?? "").trim().toLowerCase();
    if (isCtrlRaw === "true" || isCtrlRaw === "1") return true;

    if (!hasForecastTypeCol) {
        const sample = String(row.sample ?? "").trim();
        if (datasetId === "aifs") return sample === "0" || sample === "52";
        if (datasetId === "ifs") return sample === "0" || sample === "51";
        if (datasetId === "aigefs") return sample === "0";
    }
    return false;
}

export function parseEnsembleTrackCsv(csvText, pairedCsvText = null, options = {}) {
    const { datasetId = "" } = options;
    const { rows } = parseCSV(csvText || "");
    const rawRows = rows.filter(
        (r) =>
            (r.lead_time_hours !== undefined || r.lead_time !== undefined) &&
            r.lat !== undefined &&
            r.lon !== undefined
    );

    const runInitTime = rawRows.length > 0 && rawRows[0].init_time ? rawRows[0].init_time : "";
    const parsedDate = parseUtcInitDate(runInitTime);
    const initMs = parsedDate ? parsedDate.getTime() : null;
    const runIso = parsedDate ? parsedDate.toISOString() : "";

    const grouped = new Map();
    const embeddedMean = new Map();
    const officialControl = new Map();
    const embeddedMeanIds = new Set();
    const memberSet = new Set();

    const hasForecastTypeCol = rawRows.some(
        (r) => r.forecast_type !== undefined && String(r.forecast_type).trim() !== ""
    );

    for (const row of rawRows) {
        const h = parseLeadTimeHours(row);
        if (!Number.isFinite(h) || h < 0 || h > 360) continue;

        const sample = (row.sample !== undefined ? String(row.sample).trim() : "") || "0";
        const lat = parseFloat(row.lat);
        const lonRaw = parseFloat(row.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lonRaw) || Math.abs(lat) > 90) continue;

        const lon = normalizeLon180(lonRaw);
        const windRaw = parseFloat(row.maximum_sustained_wind_speed_knots);
        const presRaw = parseFloat(row.minimum_sea_level_pressure_hpa);
        const windKt =
            Number.isFinite(windRaw) && windRaw >= 0 && windRaw <= 300
                ? Math.round(windRaw * 10) / 10
                : null;
        const pres =
            Number.isFinite(presRaw) && presRaw >= 750 && presRaw <= 1100
                ? Math.round(presRaw * 10) / 10
                : null;
        const trackId = row.track_id !== undefined ? String(row.track_id).trim() : "";

        if (sample === "-1") {
            const tid = trackId || "MEAN";
            embeddedMeanIds.add(tid);
            pushTrackRow(embeddedMean, "mean", tid, h, lat, lon, windKt, pres);
            continue;
        }

        if (
            (datasetId === "ifs" || datasetId === "aifs" || datasetId === "aigefs") &&
            isControlRow(row, datasetId, hasForecastTypeCol)
        ) {
            pushTrackRow(officialControl, "control", trackId || "CTRL", h, lat, lon, windKt, pres);
        }

        memberSet.add(sample);
        pushTrackRow(grouped, sample, trackId || `M${sample}`, h, lat, lon, windKt, pres);
    }

    const pairedGrouped = new Map();
    if (pairedCsvText) {
        const { rows: pRows } = parseCSV(pairedCsvText);
        for (const row of pRows) {
            if (row.lat === undefined || row.lon === undefined) continue;
            const h = parseLeadTimeHours(row);
            if (!Number.isFinite(h) || h < 0 || h > 360) continue;
            const lat = parseFloat(row.lat);
            const lonRaw = parseFloat(row.lon);
            if (!Number.isFinite(lat) || !Number.isFinite(lonRaw) || Math.abs(lat) > 90) continue;
            const lon = normalizeLon180(lonRaw);
            const windRaw = parseFloat(row.maximum_sustained_wind_speed_knots);
            const presRaw = parseFloat(row.minimum_sea_level_pressure_hpa);
            const windKt =
                Number.isFinite(windRaw) && windRaw >= 0 && windRaw <= 300
                    ? Math.round(windRaw * 10) / 10
                    : null;
            const pres =
                Number.isFinite(presRaw) && presRaw >= 750 && presRaw <= 1100
                    ? Math.round(presRaw * 10) / 10
                    : null;
            const trackId =
                row.track_id !== undefined ? String(row.track_id).trim() : "MEAN";
            pushTrackRow(pairedGrouped, "mean", trackId || "MEAN", h, lat, lon, windKt, pres);
        }
    }

    const { tracks, maxLead } = finalizeTrackGroups(grouped);
    let meanTracks = [];
    let meanType = null;

    if (pairedGrouped.size > 0) {
        const { tracks: pairedRaw } = finalizeTrackGroups(pairedGrouped);
        meanTracks = pairedRaw.map((t) => ({ id: t.id, member: "mean", label: "Mean", points: t.points }));
        if (meanTracks.length > 0) meanType = "Mean";
    } else if (datasetId === "aigefs") {
        // Official aimn (sample=-1) per storm, falling back to a000 control (sample=0) if -1 is absent
        const { tracks: meanRaw } = finalizeTrackGroups(embeddedMean);
        meanTracks = meanRaw.map((t) => ({ id: t.id, member: "mean", label: "Mean", points: t.points }));
        const fallbackCtrlMap = new Map();
        for (const [k, bucket] of officialControl.entries()) {
            if (!embeddedMeanIds.has(bucket.id)) fallbackCtrlMap.set(k, bucket);
        }
        if (fallbackCtrlMap.size > 0) {
            const { tracks: ctrlRaw } = finalizeTrackGroups(fallbackCtrlMap);
            meanTracks.push(
                ...ctrlRaw.map((t) => ({ id: t.id, member: "mean", label: "Control", points: t.points }))
            );
        }
        if (meanTracks.length > 0) meanType = meanRaw.length > 0 ? "Mean" : "Control";
    } else if ((datasetId === "ifs" || datasetId === "aifs") && officialControl.size > 0) {
        const { tracks: ctrlRaw } = finalizeTrackGroups(officialControl);
        meanTracks = ctrlRaw.map((t) => ({ id: t.id, member: "mean", label: "Control", points: t.points }));
        if (meanTracks.length > 0) meanType = "Control";
    } else if (embeddedMean.size > 0) {
        const { tracks: meanRaw } = finalizeTrackGroups(embeddedMean);
        meanTracks = meanRaw.map((t) => ({ id: t.id, member: "mean", label: "Mean", points: t.points }));
        if (meanTracks.length > 0) meanType = "Mean";
    }

    const step = inferStepHours(tracks.length ? tracks : meanTracks);
    const clampedMaxLead = Math.min(360, Math.ceil(maxLead / step) * step);

    return {
        initMs,
        runIso,
        runInitTime: runInitTime || "latest",
        step,
        maxLead: clampedMaxLead,
        totalMembers: memberSet.size,
        tracks,
        meanTracks,
        meanType,
    };
}

function projectTrackSet(trackList, box, maxHour, step, selectedMember = "") {
    const [west, south, east, north] = box;
    const spanX = east - west;
    const spanY = north - south;
    const midLon = (west + east) / 2;

    const fixes = [];
    const paths = [];
    const memberSet = new Set();
    let minPressureHpa = null;
    let peakKt = null;
    let count = 0;

    for (const trk of trackList || []) {
        if (selectedMember && trk.member !== selectedMember) continue;

        let currentPath = [];
        let inView = false;

        for (const point of trk.points) {
            const [h, lat, lon, windKt, pres] = point;
            if (h < 0 || h > maxHour) continue;

            const x = (midLon + wrapLonDelta(lon - midLon) - west) / spanX;
            const y = (north - lat) / spanY;
            const node = {
                x,
                y,
                point,
                member: trk.member || "mean",
                label: trk.label || null,
                id: trk.id,
            };

            const prev = currentPath[currentPath.length - 1];
            if (!prev || h - prev.point[0] > step * 2 || Math.abs(x - prev.x) > 0.5) {
                currentPath = [];
                paths.push(currentPath);
            }
            currentPath.push(node);

            if (x >= 0 && x <= 1 && y >= 0 && y <= 1) {
                inView = true;
                fixes.push(node);
                if (pres !== null && pres !== undefined && Number.isFinite(pres)) {
                    minPressureHpa =
                        minPressureHpa === null ? pres : Math.min(minPressureHpa, pres);
                }
                if (windKt !== null && windKt !== undefined && Number.isFinite(windKt)) {
                    peakKt = peakKt === null ? windKt : Math.max(peakKt, windKt);
                }
            }
        }

        if (inView) {
            count += 1;
            if (trk.member) memberSet.add(trk.member);
        }
    }

    const visiblePaths = paths.filter(
        (path) =>
            path.length >= 2 &&
            path.some(({ x, y }) => x >= 0 && x <= 1 && y >= 0 && y <= 1)
    );

    return { visiblePaths, fixes, memberSet, minPressureHpa, peakKt, count };
}

export function buildBasinPlot(run, box, maxHour, selectedMember = "") {
    if (!run || !Array.isArray(run.tracks) || !Array.isArray(box) || box.length !== 4) {
        return {
            paths: [],
            fixes: [],
            ringBuckets: new Map(),
            nullFixes: [],
            meanPaths: [],
            meanFixes: [],
            members: [],
            minPressureHpa: null,
            peakKt: null,
            count: 0,
        };
    }

    const step = run.step || 6;
    const ens = projectTrackSet(run.tracks, box, maxHour, step, selectedMember);
    const mean = projectTrackSet(run.meanTracks || [], box, maxHour, step, "");

    const members = Array.from(ens.memberSet).sort((a, b) =>
        a.localeCompare(b, undefined, { numeric: true })
    );

    const ringBuckets = new Map();
    const nullFixes = [];
    for (let i = 0; i < ens.fixes.length; i++) {
        const fix = ens.fixes[i];
        const col = getPressureColor(fix.point[4]);
        if (!col) {
            nullFixes.push(fix);
            continue;
        }
        let arr = ringBuckets.get(col);
        if (!arr) {
            arr = [];
            ringBuckets.set(col, arr);
        }
        arr.push(fix);
    }

    return {
        paths: ens.visiblePaths,
        fixes: ens.fixes,
        ringBuckets,
        nullFixes,
        meanPaths: mean.visiblePaths,
        meanFixes: mean.fixes,
        members,
        minPressureHpa: ens.minPressureHpa,
        peakKt: ens.peakKt,
        count: ens.count,
    };
}

export function formatUtcCompact(ms) {
    if (!Number.isFinite(ms)) return "N/A";
    const d = new Date(ms);
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, "0");
    const day = String(d.getUTCDate()).padStart(2, "0");
    const hh = String(d.getUTCHours()).padStart(2, "0");
    const mm = String(d.getUTCMinutes()).padStart(2, "0");
    return `${y}-${m}-${day} ${hh}:${mm} UTC`;
}

export function formatPhtTime(ms) {
    if (!Number.isFinite(ms)) return "N/A";
    const d = new Date(ms + 8 * 3600000);
    const hh24 = d.getUTCHours();
    const mm = String(d.getUTCMinutes()).padStart(2, "0");
    const period = hh24 >= 12 ? "PM" : "AM";
    const hh12 = hh24 % 12 === 0 ? 12 : hh24 % 12;
    return `${hh12}:${mm} ${period} PHT`;
}

export function formatCycleBadge(ms, usePht = true) {
    if (!Number.isFinite(ms)) return "N/A";
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const d = new Date(ms + (usePht ? 8 * 3600000 : 0));
    const day = String(d.getUTCDate()).padStart(2, "0");
    const mon = months[d.getUTCMonth()];
    const hh24 = d.getUTCHours();
    if (usePht) {
        const period = hh24 >= 12 ? "PM" : "AM";
        const hh12 = hh24 % 12 === 0 ? 12 : hh24 % 12;
        return `${mon} ${day} · ${hh12}${period} PHT`;
    }
    return `${mon} ${day} · ${String(hh24).padStart(2, "0")}Z`;
}

function formatYmd(ms, usePht) {
    if (!Number.isFinite(ms)) return "N/A";
    const d = new Date(ms + (usePht ? 8 * 3600000 : 0));
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, "0");
    const day = String(d.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
}

function formatTimeAndLongDate(ms, usePht) {
    if (!Number.isFinite(ms)) return "N/A";
    const d = new Date(ms + (usePht ? 8 * 3600000 : 0));
    const hh24 = d.getUTCHours();
    const mm = String(d.getUTCMinutes()).padStart(2, "0");
    const months = [
        "January", "February", "March", "April", "May", "June",
        "July", "August", "September", "October", "November", "December",
    ];
    const dayStr = String(d.getUTCDate()).padStart(2, "0");
    const monthName = months[d.getUTCMonth()];
    const year = d.getUTCFullYear();

    if (usePht) {
        const period = hh24 >= 12 ? "PM" : "AM";
        const hh12 = hh24 % 12 === 0 ? 12 : hh24 % 12;
        return `${hh12}:${mm} ${period} PHT, ${monthName} ${dayStr}, ${year}`;
    }
    return `${String(hh24).padStart(2, "0")}:${mm} UTC, ${monthName} ${dayStr}, ${year}`;
}

function formatShortValid(ms, usePht) {
    if (!Number.isFinite(ms)) return "N/A";
    const d = new Date(ms + (usePht ? 8 * 3600000 : 0));
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const hh24 = d.getUTCHours();
    const mm = String(d.getUTCMinutes()).padStart(2, "0");
    const dayStr = String(d.getUTCDate()).padStart(2, "0");
    const year = d.getUTCFullYear();
    if (usePht) {
        const period = hh24 >= 12 ? "PM" : "AM";
        const hh12 = hh24 % 12 === 0 ? 12 : hh24 % 12;
        return `${months[d.getUTCMonth()]} ${dayStr}, ${year} · ${hh12}:${mm} ${period} PHT`;
    }
    return `${months[d.getUTCMonth()]} ${dayStr}, ${year} · ${String(hh24).padStart(2, "0")}:${mm} UTC`;
}

export function formatOurMapTimestamps(initMs, leadHour, usePht = true) {
    const validLead = Number.isFinite(leadHour) ? leadHour : 0;
    const validMs = Number.isFinite(initMs) ? initMs + validLead * 3600000 : NaN;
    return {
        runtimeText: formatTimeAndLongDate(initMs, usePht),
        startDate: formatYmd(initMs, usePht),
        endDate: formatYmd(validMs, usePht),
        forecastSpan: validLead > 0 ? `0–${validLead}h` : "0h",
        throughText: formatShortValid(validMs, usePht),
    };
}

export function buildAtlasPaths(atlas) {
    const coast = new Path2D();
    for (const ring of atlas?.coast || []) {
        for (let i = 0; i < ring.length; i++) {
            const [lon, lat] = ring[i];
            if (i === 0) coast.moveTo(lon, -lat);
            else coast.lineTo(lon, -lat);
        }
        coast.closePath();
    }

    const borders = new Path2D();
    for (const line of atlas?.borders || []) {
        for (let i = 0; i < line.length; i++) {
            const [lon, lat] = line[i];
            if (i === 0) borders.moveTo(lon, -lat);
            else borders.lineTo(lon, -lat);
        }
    }

    return { coast, borders };
}

function addRingToPath(path, ring) {
    for (let i = 0; i < ring.length; i++) {
        const [lon, lat] = ring[i];
        if (i === 0) path.moveTo(lon, -lat);
        else path.lineTo(lon, -lat);
    }
    path.closePath();
}

export function buildProvincesPath(geoJson) {
    const path = new Path2D();
    for (const feature of geoJson?.features || []) {
        const geom = feature?.geometry;
        if (!geom) continue;
        if (geom.type === "Polygon") {
            for (const ring of geom.coordinates || []) {
                if (ring.length >= 3) addRingToPath(path, ring);
            }
        } else if (geom.type === "MultiPolygon") {
            for (const poly of geom.coordinates || []) {
                for (const ring of poly || []) {
                    if (ring.length >= 3) addRingToPath(path, ring);
                }
            }
        }
    }
    return path;
}

export function normToCanvasPx(
    width,
    height,
    x,
    y,
    box = TRACK_BASINS.wp.box,
    margins = DEFAULT_LIVE_MARGINS,
    camera = DEFAULT_CAMERA,
    dpr = 1
) {
    const vp = getViewportTransform(width, height, box, margins, camera, dpr);
    return normToPlotPx(x, y, vp);
}

function getDynamicGridStep(span) {
    if (span <= 12) return 2;
    if (span <= 60) return 5;
    return 10;
}

function drawRoundedRectPath(ctx, x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
}

function drawBasemapLayers(ctx, viewBox, plotW, plotH, atlasPaths, provincesPath, showPar, scaleFactor, compact, dpr = 1) {
    const [west, south, east, north] = viewBox;
    const scale = plotW / Math.max(0.001, east - west);
    const s = scaleFactor;
    const safeDpr = Math.max(1, Number(dpr) || 1);

    // Exact Forcast.py ocean color
    ctx.fillStyle = "#87CEEB";
    ctx.fillRect(0, 0, plotW, plotH);

    const shifts = [];
    if (west < -180) shifts.push(-360);
    shifts.push(0);
    if (east > 180) shifts.push(360);

    if (atlasPaths) {
        for (const shift of shifts) {
            ctx.save();
            ctx.translate((shift - west) * scale, north * scale);
            ctx.scale(scale, scale);

            ctx.fillStyle = "#DEB887";
            ctx.fill(atlasPaths.coast);

            ctx.save();
            ctx.globalAlpha = 0.7;
            ctx.strokeStyle = "#654321";
            ctx.lineWidth = (0.8 * s) / scale;
            ctx.stroke(atlasPaths.borders);
            ctx.restore();

            ctx.strokeStyle = "#8B4513";
            ctx.lineWidth = (0.85 * s) / scale;
            ctx.stroke(atlasPaths.coast);
            ctx.restore();
        }
    }

    // Fill + stroke high-res Philippine provinces so GADM coastlines never overhang blue water
    if (provincesPath && east >= 115 && west <= 128 && north >= 4 && south <= 22) {
        ctx.save();
        ctx.translate(-west * scale, north * scale);
        ctx.scale(scale, scale);
        ctx.fillStyle = "#DEB887";
        ctx.fill(provincesPath);
        ctx.globalAlpha = 0.52;
        ctx.strokeStyle = "#654321";
        ctx.lineWidth = (0.5 * s) / scale;
        ctx.stroke(provincesPath);
        ctx.restore();
    }

    // Dashed gray lat/lon gridlines snapped cleanly to device pixels
    const lonStep = getDynamicGridStep(east - west);
    const latStep = getDynamicGridStep(north - south);

    ctx.save();
    ctx.strokeStyle = "rgba(128, 128, 128, 0.5)";
    ctx.lineWidth = Math.max(1 / safeDpr, 0.65 * s);
    ctx.setLineDash([3 * s, 3 * s]);
    ctx.beginPath();
    for (let lon = Math.ceil(west / lonStep) * lonStep; lon < east; lon += lonStep) {
        const pxRaw = (lon - west) * scale;
        if (pxRaw <= 0.5 || pxRaw >= plotW - 0.5) continue;
        const px = (Math.round(pxRaw * safeDpr) + 0.5) / safeDpr;
        ctx.moveTo(px, 0);
        ctx.lineTo(px, plotH);
    }
    for (let lat = Math.ceil(south / latStep) * latStep; lat <= north; lat += latStep) {
        const pyRaw = (north - lat) * scale;
        if (pyRaw <= 0.5 || pyRaw >= plotH - 0.5) continue;
        const py = (Math.round(pyRaw * safeDpr) + 0.5) / safeDpr;
        ctx.moveTo(0, py);
        ctx.lineTo(plotW, py);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    // Sea labels matching Forcast.py (readable floor on phones; WPS visible when space allows or zoomed)
    const drawSeaLabel = (lines, lon, lat, fontPx, maxWidth = undefined) => {
        const px = (lon - west) * scale;
        const py = (north - lat) * scale;
        if (px < 18 || px > plotW - 18 || py < 18 || py > plotH - 18) return;
        ctx.save();
        ctx.fillStyle = "rgba(0, 0, 128, 0.5)";
        const scaledPx = Math.round(fontPx * s * 2) / 2;
        ctx.font = `italic 700 ${scaledPx}px Inter, "DejaVu Sans", system-ui, sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const lineH = scaledPx * 1.18;
        const startY = py - ((lines.length - 1) * lineH) / 2;
        lines.forEach((ln, idx) => {
            if (maxWidth !== undefined) ctx.fillText(ln, px, startY + idx * lineH, maxWidth);
            else ctx.fillText(ln, px, startY + idx * lineH);
        });
        ctx.restore();
    };

    if (east - west <= 95 && plotW >= 240) {
        if ((!compact && east - west <= 60 && plotW >= 380) || (east - west <= 30 && plotW >= 300)) {
            const wpsFontPx = east - west <= 30 ? (compact ? 7.0 : 8.5) : 6.0;
            drawSeaLabel(["West Philippine", "Sea"], 117.5, 13.0, wpsFontPx, Math.max(24, 4.3 * scale));
        }
        drawSeaLabel(["Philippine", "Sea"], 128.5, 20.0, compact ? 9.5 : 10.5);
    }

    // Solid orange PAR boundary
    if (showPar && east >= 115 && west <= 135 && north >= 5 && south <= 25) {
        ctx.save();
        ctx.beginPath();
        for (let i = 0; i < PAR.length; i++) {
            const [lat, lon] = PAR[i];
            const px = (lon - west) * scale;
            const py = (north - lat) * scale;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
        }
        ctx.strokeStyle = "#FF6B35";
        ctx.globalAlpha = 0.85;
        ctx.lineWidth = (compact ? 2.0 : 2.6) * s;
        ctx.lineJoin = "miter";
        ctx.stroke();
        ctx.restore();
    }
}

export function disposeZoomBasemapSlot(slot) {
    if (!slot) return;
    if (slot.canvas) {
        slot.canvas.width = 0;
        slot.canvas.height = 0;
    }
    slot.canvas = null;
    slot.key = "";
}

function getOrRenderBasemap(box, devW, devH, dpr, atlasPaths, provincesPath, showPar, scaleFactor, compact) {
    if (typeof document === "undefined" || !atlasPaths) return null;
    const safeW = Math.max(1, Math.round(devW));
    const safeH = Math.max(1, Math.round(devH));
    const safeDpr = Math.max(1, Number(dpr) || 1);
    const key = `${box.join(",")}|${safeW}x${safeH}|${safeDpr.toFixed(3)}|${showPar ? 1 : 0}|${scaleFactor.toFixed(2)}|${provincesPath ? 1 : 0}|${compact ? 1 : 0}`;
    if (basemapCache.has(key)) {
        const hit = basemapCache.get(key);
        basemapCache.delete(key);
        basemapCache.set(key, hit);
        return hit.canvas;
    }

    const canvas = document.createElement("canvas");
    canvas.width = safeW;
    canvas.height = safeH;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.setTransform(safeDpr, 0, 0, safeDpr, 0, 0);
    drawBasemapLayers(
        ctx,
        box,
        safeW / safeDpr,
        safeH / safeDpr,
        atlasPaths,
        provincesPath,
        showPar,
        scaleFactor,
        compact,
        safeDpr
    );

    const bytes = safeW * safeH * 4;
    const maxBytes = getMaxBasemapBytes();
    basemapCache.set(key, { canvas, bytes });
    totalBasemapBytes += bytes;

    while (basemapCache.size > MAX_BASEMAP_CACHE || (basemapCache.size > 1 && totalBasemapBytes > maxBytes)) {
        const oldestKey = basemapCache.keys().next().value;
        const oldest = basemapCache.get(oldestKey);
        basemapCache.delete(oldestKey);
        if (oldest) {
            totalBasemapBytes = Math.max(0, totalBasemapBytes - oldest.bytes);
            oldest.canvas.width = 0;
            oldest.canvas.height = 0;
        }
    }
    return canvas;
}

function getOrRenderZoomBasemap(slot, viewBox, devW, devH, dpr, atlasPaths, provincesPath, showPar, scaleFactor, compact) {
    if (!slot || typeof document === "undefined" || !atlasPaths) return null;
    const safeW = Math.max(1, Math.round(devW));
    const safeH = Math.max(1, Math.round(devH));
    const safeDpr = Math.max(1, Number(dpr) || 1);
    const key = `${viewBox.map((n) => n.toFixed(4)).join(",")}|${safeW}x${safeH}|${safeDpr.toFixed(3)}|${showPar ? 1 : 0}|${scaleFactor.toFixed(2)}|${provincesPath ? 1 : 0}|${compact ? 1 : 0}`;
    if (slot.canvas && slot.key === key) {
        return slot.canvas;
    }

    if (!slot.canvas) {
        slot.canvas = document.createElement("canvas");
    }
    if (slot.canvas.width !== safeW || slot.canvas.height !== safeH) {
        slot.canvas.width = safeW;
        slot.canvas.height = safeH;
    }
    const ctx = slot.canvas.getContext("2d");
    if (!ctx) return null;
    ctx.setTransform(safeDpr, 0, 0, safeDpr, 0, 0);
    drawBasemapLayers(
        ctx,
        viewBox,
        safeW / safeDpr,
        safeH / safeDpr,
        atlasPaths,
        provincesPath,
        showPar,
        scaleFactor,
        compact,
        safeDpr
    );
    slot.key = key;
    return slot.canvas;
}

export function drawOurForecastMap(
    ctx,
    width,
    height,
    box,
    plot,
    atlasPaths,
    provincesPath,
    options = {}
) {
    const {
        showPar = true,
        showMean = true,
        showLegend = true,
        showMetaStamp = true,
        showTitle = false,
        titleLine1 = "",
        titleLine2 = "",
        metaLines = [],
        hoveredFix = null,
        margins = DEFAULT_LIVE_MARGINS,
        scaleFactor = 1,
        useBasemapCache = true,
        dpr = 1,
        camera = DEFAULT_CAMERA,
        insetAxes = false,
        backdropColor = "#ffffff",
        zoomBasemapSlot = null,
    } = options;

    const safeDpr = Math.max(1, Number(dpr) || 1);
    const vp = getViewportTransform(width, height, box, margins, camera, safeDpr);
    const plotW = vp.width;
    const plotH = vp.height;
    const scale = vp.scale;
    const [vWest, vSouth, vEast, vNorth] = vp.viewBox;
    const compact = width < MOBILE_BREAKPOINT_PX;
    const s = scaleFactor;
    const zoomScale = Math.min(1.25, Math.pow(vp.zoom, 0.16));

    const trackCount = plot?.count || 0;
    const isDense = trackCount > 150;
    const isVeryDense = trackCount > 450;

    // Outer frame background (white for inline & export, dark slate for fullscreen modal)
    ctx.save();
    ctx.fillStyle = backdropColor;
    ctx.fillRect(0, 0, width, height);

    // Optional centered 2-line bold title cleanly above the top map spine
    if (showTitle && titleLine1) {
        ctx.save();
        ctx.fillStyle = "#000000";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const f1 = Math.round(21.5 * s);
        const f2 = Math.round(18.5 * s);
        ctx.font = `700 ${f1}px Inter, "DejaVu Sans", system-ui, sans-serif`;
        ctx.fillText(titleLine1, width / 2, Math.round(25 * s), width - 56);
        if (titleLine2) {
            ctx.font = `700 ${f2}px Inter, "DejaVu Sans", system-ui, sans-serif`;
            ctx.fillText(titleLine2, width / 2, Math.round(52 * s), width - 56);
        }
        ctx.restore();
    }

    ctx.translate(vp.x, vp.y);

    // Clip to exact physical-pixel-snapped PlateCarree plot box
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, plotW, plotH);
    ctx.clip();

    const isZoomed = vp.zoom > 1.001;
    let offBasemap = null;
    if (atlasPaths && useBasemapCache) {
        if (isZoomed) {
            if (zoomBasemapSlot) {
                offBasemap = getOrRenderZoomBasemap(
                    zoomBasemapSlot,
                    vp.viewBox,
                    vp.devW,
                    vp.devH,
                    safeDpr,
                    atlasPaths,
                    provincesPath,
                    showPar,
                    s,
                    compact
                );
            }
        } else {
            offBasemap = getOrRenderBasemap(
                box,
                vp.devW,
                vp.devH,
                safeDpr,
                atlasPaths,
                provincesPath,
                showPar,
                s,
                compact
            );
        }
    }

    if (offBasemap) {
        // 1:1 physical-pixel blit (zero bilinear resampling on fractional DPRs & respects prior ctx.translate!)
        const curT = ctx.getTransform();
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(offBasemap, Math.round(curT.e), Math.round(curT.f));
        ctx.restore();
    } else {
        drawBasemapLayers(
            ctx,
            vp.viewBox,
            plotW,
            plotH,
            atlasPaths,
            provincesPath,
            showPar,
            s,
            compact,
            safeDpr
        );
    }

    // Viewport culling bounds in normalized [0..1] basin coordinates
    const ringRadius = (isVeryDense ? 2.2 : isDense ? 2.6 : compact ? 2.65 : 3.3) * s * zoomScale;
    const ringLineW = (isVeryDense ? 1.1 : isDense ? 1.3 : 1.55) * s * zoomScale;
    const padNormX = ((ringRadius * 2 + 6) / Math.max(1, vp.contentW));
    const padNormY = ((ringRadius * 2 + 6) / Math.max(1, vp.contentH));
    const cMinX = vp.normMinX - padNormX;
    const cMaxX = vp.normMaxX + padNormX;
    const cMinY = vp.normMinY - padNormY;
    const cMaxY = vp.normMaxY + padNormY;

    const toPxX = (x) => (x - vp.normMinX) * vp.contentW;
    const toPxY = (y) => (y - vp.normMinY) * vp.contentH;

    // Ensemble track segments (#404040, matching Forcast.py / fnv3_large_plotter.py)
    ctx.save();
    ctx.strokeStyle = "#404040";
    ctx.globalAlpha = isVeryDense ? 0.5 : isDense ? 0.58 : 0.72;
    ctx.lineWidth = (isVeryDense ? 1.05 : isDense ? 1.35 : compact ? 1.55 : 2.0) * s * zoomScale;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.beginPath();
    let segCount = 0;
    for (const path of plot?.paths || []) {
        for (let i = 1; i < path.length; i++) {
            const a = path[i - 1];
            const b = path[i];
            if (
                (a.x < cMinX && b.x < cMinX) ||
                (a.x > cMaxX && b.x > cMaxX) ||
                (a.y < cMinY && b.y < cMinY) ||
                (a.y > cMaxY && b.y > cMaxY)
            ) {
                continue;
            }
            ctx.moveTo(toPxX(a.x), toPxY(a.y));
            ctx.lineTo(toPxX(b.x), toPxY(b.y));
            segCount += 1;
            if (segCount >= 2500) {
                ctx.stroke();
                ctx.beginPath();
                segCount = 0;
            }
        }
    }
    if (segCount > 0) ctx.stroke();
    ctx.restore();

    // Pre-bucketed pressure donut ring markers ordered weakest -> strongest with Skia-safe chunking
    let ringBuckets = plot?.ringBuckets;
    let nullFixes = plot?.nullFixes;
    if (!(ringBuckets instanceof Map)) {
        ringBuckets = new Map();
        nullFixes = [];
        for (const fix of plot?.fixes || []) {
            const col = getPressureColor(fix.point[4]);
            if (!col) {
                nullFixes.push(fix);
                continue;
            }
            let arr = ringBuckets.get(col);
            if (!arr) {
                arr = [];
                ringBuckets.set(col, arr);
            }
            arr.push(fix);
        }
    }

    if (ringBuckets.size > 0) {
        const haloR = ringRadius * 1.25;
        ctx.save();
        ctx.fillStyle = isVeryDense
            ? "rgba(0, 0, 0, 0.13)"
            : compact
            ? "rgba(0, 0, 0, 0.15)"
            : "rgba(0, 0, 0, 0.18)";
        ctx.beginPath();
        let arcCount = 0;
        for (const list of ringBuckets.values()) {
            for (let i = 0; i < list.length; i++) {
                const fx = list[i];
                if (fx.x < cMinX || fx.x > cMaxX || fx.y < cMinY || fx.y > cMaxY) continue;
                const px = toPxX(fx.x);
                const py = toPxY(fx.y);
                ctx.moveTo(px + haloR, py);
                ctx.arc(px, py, haloR, 0, Math.PI * 2);
                arcCount += 1;
                if (arcCount >= ARC_CHUNK_SIZE) {
                    ctx.fill();
                    ctx.beginPath();
                    arcCount = 0;
                }
            }
        }
        if (arcCount > 0) ctx.fill();
        ctx.restore();
    }

    ctx.save();
    ctx.lineWidth = ringLineW;
    ctx.globalAlpha = isVeryDense ? 0.92 : isDense ? 0.96 : 1;

    if (nullFixes && nullFixes.length > 0 && !isVeryDense) {
        const nr = ringRadius * 0.85;
        ctx.strokeStyle = "#64748b";
        ctx.beginPath();
        let arcCount = 0;
        for (let i = 0; i < nullFixes.length; i++) {
            const fx = nullFixes[i];
            if (fx.x < cMinX || fx.x > cMaxX || fx.y < cMinY || fx.y > cMaxY) continue;
            const px = toPxX(fx.x);
            const py = toPxY(fx.y);
            ctx.moveTo(px + nr, py);
            ctx.arc(px, py, nr, 0, Math.PI * 2);
            arcCount += 1;
            if (arcCount >= ARC_CHUNK_SIZE) {
                ctx.stroke();
                ctx.beginPath();
                arcCount = 0;
            }
        }
        if (arcCount > 0) ctx.stroke();
    }

    for (const range of PRESSURE_DRAW_ORDER) {
        const list = ringBuckets.get(range.color);
        if (!list || !list.length) continue;
        ctx.strokeStyle = range.color;
        ctx.beginPath();
        let arcCount = 0;
        for (let i = 0; i < list.length; i++) {
            const fx = list[i];
            if (fx.x < cMinX || fx.x > cMaxX || fx.y < cMinY || fx.y > cMaxY) continue;
            const px = toPxX(fx.x);
            const py = toPxY(fx.y);
            ctx.moveTo(px + ringRadius, py);
            ctx.arc(px, py, ringRadius, 0, Math.PI * 2);
            arcCount += 1;
            if (arcCount >= ARC_CHUNK_SIZE) {
                ctx.stroke();
                ctx.beginPath();
                arcCount = 0;
            }
        }
        if (arcCount > 0) ctx.stroke();
    }
    ctx.restore();

    // Paired / Ensemble Mean track (white halo + black line + black dots, visible even at h=0)
    if (showMean && (plot?.meanPaths?.length > 0 || plot?.meanFixes?.length > 0)) {
        ctx.save();
        ctx.lineJoin = "round";
        ctx.lineCap = "round";

        if (plot.meanPaths.length > 0) {
            ctx.strokeStyle = "#ffffff";
            ctx.lineWidth = (compact ? 3.4 : 4.8) * s * zoomScale;
            ctx.beginPath();
            for (const path of plot.meanPaths) {
                for (let i = 0; i < path.length; i++) {
                    const px = toPxX(path[i].x);
                    const py = toPxY(path[i].y);
                    if (i === 0) ctx.moveTo(px, py);
                    else ctx.lineTo(px, py);
                }
            }
            ctx.stroke();

            ctx.strokeStyle = "#111111";
            ctx.lineWidth = (compact ? 2.0 : 2.8) * s * zoomScale;
            ctx.stroke();
        }

        const dotR = (compact ? 2.1 : 2.7) * s * zoomScale;
        ctx.fillStyle = "#111111";
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 1.2 * s;
        ctx.beginPath();
        for (const node of plot.meanFixes || []) {
            if (node.x < cMinX || node.x > cMaxX || node.y < cMinY || node.y > cMaxY) continue;
            const px = toPxX(node.x);
            const py = toPxY(node.y);
            ctx.moveTo(px + dotR, py);
            ctx.arc(px, py, dotR, 0, Math.PI * 2);
        }
        ctx.fill();
        ctx.stroke();
        ctx.restore();
    }

    // Visual highlight reticle around hovered/tapped fix (used for exports / callers passing hoveredFix)
    if (hoveredFix) {
        const hx = toPxX(hoveredFix.x);
        const hy = toPxY(hoveredFix.y);
        const hCol = hoveredFix.member === "mean" ? "#111111" : getPressureColor(hoveredFix.point[4]) || "#0f172a";
        ctx.save();
        ctx.beginPath();
        ctx.arc(hx, hy, ringRadius + 4.5 * s, 0, Math.PI * 2);
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 3.2 * s;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(hx, hy, ringRadius + 4.5 * s, 0, Math.PI * 2);
        ctx.strokeStyle = hCol;
        ctx.lineWidth = 1.9 * s;
        ctx.stroke();
        ctx.restore();
    }

    // Top-left hollow-donut pressure legend inside map (clean crisp Forcast.py style)
    if (showLegend) {
        const legX = Math.round((compact ? 11 : 16) * s);
        const legY = Math.round((compact ? 13 : 18) * s);
        const rowH = Math.round((compact ? 13 : 18.5) * s);
        const iconR = (compact ? 3.2 : 4.4) * s;

        ctx.save();
        ctx.font = `500 ${Math.round((compact ? 9 : 11.5) * s)}px Inter, "DejaVu Sans", system-ui, sans-serif`;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";

        PRESSURE_RANGES.forEach((item, idx) => {
            const cy = legY + idx * rowH;
            ctx.beginPath();
            ctx.arc(legX, cy, iconR, 0, Math.PI * 2);
            ctx.strokeStyle = item.color;
            ctx.lineWidth = (compact ? 1.6 : 1.9) * s;
            ctx.stroke();

            const tx = legX + Math.round((compact ? 9 : 11.5) * s);
            ctx.fillStyle = "#111111";
            ctx.fillText(item.label, tx, cy + 0.5);
        });
        ctx.restore();
    }

    // Bottom-right metadata stamp (clean crisp Forcast.py style, maxWidth guarded)
    if (showMetaStamp && metaLines.length > 0) {
        ctx.save();
        const fontPx = Math.round((compact ? 8.5 : 11) * s);
        const lineH = Math.round(fontPx * 1.34);
        ctx.font = `500 ${fontPx}px Inter, "DejaVu Sans", system-ui, sans-serif`;
        ctx.textAlign = "right";
        ctx.textBaseline = "bottom";

        const padX = Math.round((compact ? 8 : 13) * s);
        const padY = Math.round((compact ? 7 : 10) * s);
        const maxTextW = Math.max(40, plotW - padX * 2);

        for (let i = 0; i < metaLines.length; i++) {
            const line = metaLines[metaLines.length - 1 - i];
            const ty = plotH - padY - i * lineH;
            ctx.fillStyle = "#111111";
            ctx.fillText(line, plotW - padX, ty, maxTextW);
        }
        ctx.restore();
    }

    // Dynamic axis tick skipping based on active visible viewBox span
    const lonStep = getDynamicGridStep(vEast - vWest);
    const latStep = getDynamicGridStep(vNorth - vSouth);
    const lonCount = Math.max(1, Math.floor((vEast - vWest) / lonStep));
    const latCount = Math.max(1, Math.floor((vNorth - vSouth) / latStep));
    const lonSkip = plotW / lonCount < (compact ? 50 : 58) * s ? 2 : 1;
    const latSkip = plotH / latCount < (compact ? 28 : 34) * s ? 2 : 1;

    // Crisp translucent inset pill chips on mobile (< 560px) — zero fuzzy strokeText halos!
    if (insetAxes) {
        const fontPx = Math.round(9.5 * s);
        const padX = 3.5 * s;
        const padY = 1.5 * s;
        const chipH = fontPx + padY * 2;

        ctx.save();
        ctx.font = `700 ${fontPx}px Inter, "DejaVu Sans", system-ui, sans-serif`;
        ctx.textBaseline = "middle";

        ctx.textAlign = "center";
        let lonIdx = 0;
        for (let lon = Math.ceil(vWest / lonStep) * lonStep; lon < vEast; lon += lonStep, lonIdx++) {
            if (lonIdx % lonSkip !== 0) continue;
            const px = (lon - vWest) * scale;
            if (px < 40 * s || px > plotW - 18 * s) continue;
            const labelLon = wrapLonDelta(lon);
            const dir = labelLon === 0 || Math.abs(labelLon) === 180 ? "" : labelLon < 0 ? "W" : "E";
            const label = `${Math.abs(labelLon)}°${dir}`;
            const tw = ctx.measureText(label).width;
            const cw = tw + padX * 2;
            const cx = Math.round(px - cw / 2);
            const cy = Math.round(plotH - chipH - 4 * s);
            ctx.fillStyle = "rgba(255, 255, 255, 0.86)";
            drawRoundedRectPath(ctx, cx, cy, cw, chipH, 2.5 * s);
            ctx.fill();
            ctx.fillStyle = "#0f172a";
            ctx.fillText(label, cx + cw / 2, cy + chipH / 2 + 0.5);
        }

        ctx.textAlign = "left";
        let latIdx = 0;
        for (let lat = Math.ceil(vSouth / latStep) * latStep; lat <= vNorth; lat += latStep, latIdx++) {
            if (latIdx % latSkip !== 0) continue;
            const py = (vNorth - lat) * scale;
            if (py < 14 * s || py > plotH - 24 * s) continue;
            const dir = lat === 0 ? "" : lat < 0 ? "S" : "N";
            const label = `${Math.abs(lat)}°${dir}`;
            const tw = ctx.measureText(label).width;
            const cw = tw + padX * 2;
            const cx = Math.round(4 * s);
            const cy = Math.round(py - chipH / 2);
            ctx.fillStyle = "rgba(255, 255, 255, 0.86)";
            drawRoundedRectPath(ctx, cx, cy, cw, chipH, 2.5 * s);
            ctx.fill();
            ctx.fillStyle = "#0f172a";
            ctx.fillText(label, cx + padX, cy + chipH / 2 + 0.5);
        }
        ctx.restore();
    }

    ctx.restore(); // End clip to plot box

    // External Cartopy tick labels on desktop & exports
    if (!insetAxes) {
        ctx.save();
        ctx.fillStyle = backdropColor === "#ffffff" ? "#000000" : "#e2e8f0";
        ctx.font = `700 ${Math.round((compact ? 9.5 : 11.5) * s)}px Inter, "DejaVu Sans", system-ui, sans-serif`;

        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        let lonIdx = 0;
        for (let lon = Math.ceil(vWest / lonStep) * lonStep; lon < vEast; lon += lonStep, lonIdx++) {
            if (lonIdx % lonSkip !== 0) continue;
            const px = (lon - vWest) * scale;
            if (px < 16 * s || px > plotW - 16 * s) continue;
            const labelLon = wrapLonDelta(lon);
            const dir =
                labelLon === 0 || Math.abs(labelLon) === 180 ? "" : labelLon < 0 ? "W" : "E";
            ctx.fillText(`${Math.abs(labelLon)}°${dir}`, px, plotH + Math.round(5 * s));
        }

        ctx.textAlign = "right";
        ctx.textBaseline = "middle";
        let latIdx = 0;
        for (let lat = Math.ceil(vSouth / latStep) * latStep; lat <= vNorth; lat += latStep, latIdx++) {
            if (latIdx % latSkip !== 0) continue;
            const py = (vNorth - lat) * scale;
            if (py < 8 * s || py > plotH - 8 * s) continue;
            const dir = lat === 0 ? "" : lat < 0 ? "S" : "N";
            ctx.fillText(`${Math.abs(lat)}°${dir}`, -Math.round(6 * s), py);
        }
        ctx.restore();
    }

    // Crisp outer border spine snapped to physical pixels
    ctx.strokeStyle = backdropColor === "#ffffff" ? "#000000" : "rgba(148, 163, 184, 0.7)";
    ctx.lineWidth = Math.max(1 / safeDpr, Math.round(1.2 * s * safeDpr) / safeDpr);
    ctx.strokeRect(0, 0, plotW, plotH);

    ctx.restore();
}

export function renderExportPngBlob({
    box,
    plot,
    atlasPaths,
    provincesPath,
    modelDisplay,
    totalMembers,
    basinName,
    timestamps,
    leadHour,
    showPar = true,
    showMean = true,
    selectedMember = "",
}) {
    const width = 1600;
    const geoAspect = getBasinAspect(box);
    const plotW = width - EXPORT_MARGINS.left - EXPORT_MARGINS.right;
    const plotH = Math.round(Math.max(640, Math.min(1380, plotW / geoAspect)));
    const height = plotH + EXPORT_MARGINS.top + EXPORT_MARGINS.bottom;

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");

    const memberText = selectedMember
        ? `Member ${selectedMember}`
        : modelDisplay.includes(String(totalMembers))
        ? "Ensemble"
        : `${totalMembers} Ensemble`;
    const spanLabel = leadHour > 0 ? `(0–${leadHour}h)` : "(0h)";
    const titleLine1 = `${modelDisplay} ${memberText} Forecast Tropical Cyclone Tracks ${spanLabel}`;
    const titleLine2 = `${basinName} (${timestamps.startDate} to ${timestamps.endDate})`;

    const metaLines = [
        `Runtime: ${timestamps.runtimeText}`,
        `Forecast: +${leadHour}h (${timestamps.throughText})`,
        `Model: ${modelDisplay}`,
        "Processed By: Philippine Typhoon/Weather",
    ];

    drawOurForecastMap(ctx, width, height, box, plot, atlasPaths, provincesPath, {
        showPar,
        showMean,
        showLegend: true,
        showMetaStamp: true,
        showTitle: true,
        titleLine1,
        titleLine2,
        metaLines,
        margins: EXPORT_MARGINS,
        scaleFactor: 1.35,
        useBasemapCache: false,
        dpr: 1,
        camera: DEFAULT_CAMERA,
        insetAxes: false,
        backdropColor: "#ffffff",
    });

    return new Promise((resolve, reject) => {
        canvas.toBlob(
            (blob) => {
                canvas.width = 0;
                canvas.height = 0;
                if (blob) resolve(blob);
                else reject(new Error("PNG encoding failed"));
            },
            "image/png"
        );
    });
}

/**
 * Renders a combined 4×2 multi-model comparison PNG (7 live models + 1 summary/legend tile).
 */
export function renderComparisonGridPngBlob({
    items,
    box,
    basinName,
    leadHour,
    usePht,
    showPar = true,
    showMean = true,
    atlasPaths,
    provincesPath,
}) {
    const width = 2400;
    const headerH = 128;
    const pad = 28;
    const cols = 4;
    const rows = 2;
    const cellGap = 22;
    const cellW = Math.floor((width - pad * 2 - cellGap * (cols - 1)) / cols);
    const cellHeaderH = 44;
    const geoAspect = getBasinAspect(box);
    const cellMapH = Math.round(Math.max(300, Math.min(480, (cellW - 44) / geoAspect)));
    const cellH = cellHeaderH + cellMapH + 22;
    const height = headerH + pad + rows * cellH + (rows - 1) * cellGap + pad;

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");

    ctx.fillStyle = "#f8fafc";
    ctx.fillRect(0, 0, width, height);

    // Unified header banner
    ctx.fillStyle = "#0f172a";
    ctx.fillRect(0, 0, width, headerH);
    ctx.fillStyle = "#ffffff";
    ctx.font = '800 38px Inter, "DejaVu Sans", system-ui, sans-serif';
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(
        `Multi-Model Ensemble Forecast Comparison (0–${leadHour}h)`,
        pad,
        48
    );
    ctx.fillStyle = "#38bdf8";
    ctx.font = '600 22px Inter, "DejaVu Sans", system-ui, sans-serif';
    ctx.fillText(
        `${basinName}  •  Timezone: ${usePht ? "PHT (UTC+8)" : "UTC"}  •  Philippine Typhoon/Weather`,
        pad,
        92
    );

    const panelMargins = { left: 42, top: 8, right: 10, bottom: 26 };

    for (let i = 0; i < 7; i++) {
        const item = items[i];
        const col = i % cols;
        const row = Math.floor(i / cols);
        const cx = pad + col * (cellW + cellGap);
        const cy = headerH + pad + row * (cellH + cellGap);

        ctx.fillStyle = "#ffffff";
        ctx.strokeStyle = "#cbd5e1";
        ctx.lineWidth = 2;
        ctx.fillRect(cx, cy, cellW, cellH);
        ctx.strokeRect(cx, cy, cellW, cellH);

        if (!item) continue;

        ctx.fillStyle = "#0f172a";
        ctx.font = '800 18px Inter, "DejaVu Sans", system-ui, sans-serif';
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(item.modelDisplay, cx + 12, cy + 22);

        const rightInfo = item.run
            ? `${formatCycleBadge(item.run.initMs, usePht)} · ${item.plot.count} trk`
            : "Loading...";
        ctx.fillStyle = "#475569";
        ctx.font = '600 13px Inter, "DejaVu Sans", system-ui, sans-serif';
        ctx.textAlign = "right";
        ctx.fillText(rightInfo, cx + cellW - 12, cy + 22);

        if (item.run) {
            ctx.save();
            ctx.translate(cx + 2, cy + cellHeaderH);
            drawOurForecastMap(
                ctx,
                cellW - 4,
                cellMapH + 18,
                box,
                item.plot,
                atlasPaths,
                provincesPath,
                {
                    showPar,
                    showMean,
                    showLegend: false,
                    showMetaStamp: false,
                    showTitle: false,
                    margins: panelMargins,
                    scaleFactor: 0.9,
                    useBasemapCache: true,
                    dpr: 1,
                    camera: DEFAULT_CAMERA,
                    insetAxes: false,
                    backdropColor: "#ffffff",
                }
            );
            ctx.restore();
        }
    }

    // 8th tile: Shared Pressure Legend + Model Summary Table
    const lx = pad + 3 * (cellW + cellGap);
    const ly = headerH + pad + 1 * (cellH + cellGap);
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = "#cbd5e1";
    ctx.lineWidth = 2;
    ctx.fillRect(lx, ly, cellW, cellH);
    ctx.strokeRect(lx, ly, cellW, cellH);

    ctx.fillStyle = "#0f172a";
    ctx.font = '800 19px Inter, "DejaVu Sans", system-ui, sans-serif';
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText("Central Pressure Legend", lx + 20, ly + 20);

    PRESSURE_RANGES.forEach((item, idx) => {
        const colIdx = idx % 2;
        const rowIdx = Math.floor(idx / 2);
        const rx = lx + 28 + colIdx * Math.floor((cellW - 40) / 2);
        const ry = ly + 66 + rowIdx * 32;
        ctx.beginPath();
        ctx.arc(rx, ry, 7, 0, Math.PI * 2);
        ctx.strokeStyle = item.color;
        ctx.lineWidth = 3;
        ctx.stroke();

        ctx.fillStyle = "#0f172a";
        ctx.font = '600 15px Inter, "DejaVu Sans", system-ui, sans-serif';
        ctx.textBaseline = "middle";
        ctx.fillText(item.label, rx + 16, ry);
    });

    ctx.fillStyle = "#0f172a";
    ctx.font = '800 17px Inter, "DejaVu Sans", system-ui, sans-serif';
    ctx.textBaseline = "top";
    ctx.fillText("Model Summary (Min Pressure)", lx + 20, ly + 172);

    items.forEach((it, idx) => {
        const ry = ly + 206 + idx * 28;
        if (ry > ly + cellH - 40) return;
        ctx.fillStyle = "#334155";
        ctx.font = '700 14px Inter, "DejaVu Sans", system-ui, sans-serif';
        ctx.textAlign = "left";
        ctx.fillText(it.modelDisplay, lx + 20, ry);

        const presTxt =
            it.plot?.minPressureHpa !== null && it.plot?.minPressureHpa !== undefined
                ? `${it.plot.minPressureHpa.toFixed(0)} hPa`
                : "No tracks";
        ctx.textAlign = "right";
        ctx.fillStyle = it.plot?.minPressureHpa !== null ? "#0284c7" : "#94a3b8";
        ctx.fillText(presTxt, lx + cellW - 20, ry);
    });

    ctx.textAlign = "center";
    ctx.fillStyle = "#64748b";
    ctx.font = '600 13px Inter, "DejaVu Sans", system-ui, sans-serif';
    ctx.fillText("Processed By: Philippine Typhoon/Weather", lx + cellW / 2, ly + cellH - 26);

    return new Promise((resolve, reject) => {
        canvas.toBlob(
            (blob) => {
                canvas.width = 0;
                canvas.height = 0;
                if (blob) resolve(blob);
                else reject(new Error("Comparison PNG encoding failed"));
            },
            "image/png"
        );
    });
}
