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

export const DEFAULT_LIVE_MARGINS = { left: 46, top: 8, right: 10, bottom: 24 };
export const COMPACT_LIVE_MARGINS = { left: 34, top: 6, right: 6, bottom: 20 };
export const THUMB_MARGINS = { left: 32, top: 6, right: 6, bottom: 18 };
export const EXPORT_MARGINS = { left: 74, top: 108, right: 24, bottom: 44 };

// Bounded LRU cache for static offscreen basemap canvases (ocean, land, borders, PAR, grid)
const basemapCache = new Map();
const MAX_BASEMAP_CACHE = 16;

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
    return width < 560 ? COMPACT_LIVE_MARGINS : DEFAULT_LIVE_MARGINS;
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

    return {
        paths: ens.visiblePaths,
        fixes: ens.fixes,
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

export function normToCanvasPx(width, height, x, y, box = TRACK_BASINS.wp.box, margins = DEFAULT_LIVE_MARGINS) {
    const rect = getPlotRect(width, height, box, margins);
    return [rect.x + x * rect.width, rect.y + y * rect.height];
}

function getOrRenderBasemap(box, plotW, plotH, atlasPaths, provincesPath, showPar, scaleFactor) {
    if (typeof document === "undefined" || !atlasPaths) return null;
    const w = Math.max(1, Math.round(plotW));
    const h = Math.max(1, Math.round(plotH));
    const key = `${box.join(",")}|${w}x${h}|${showPar ? 1 : 0}|${scaleFactor.toFixed(2)}|${provincesPath ? 1 : 0}`;
    if (basemapCache.has(key)) {
        const hit = basemapCache.get(key);
        basemapCache.delete(key);
        basemapCache.set(key, hit);
        return hit;
    }

    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    const [west, south, east, north] = box;
    const scale = w / (east - west);
    const s = scaleFactor;
    const compact = w < 480;

    // Exact Forcast.py ocean color
    ctx.fillStyle = "#87CEEB";
    ctx.fillRect(0, 0, w, h);

    const shifts = [];
    if (west < -180) shifts.push(-360);
    shifts.push(0);
    if (east > 180) shifts.push(360);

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

    // Dashed gray lat/lon gridlines (skip outer spine edges)
    const lonStep = east - west <= 60 ? 5 : 10;
    const latStep = north - south <= 40 ? 5 : 10;

    ctx.save();
    ctx.strokeStyle = "rgba(128, 128, 128, 0.5)";
    ctx.lineWidth = 0.65 * s;
    ctx.setLineDash([3 * s, 3 * s]);
    ctx.beginPath();
    for (let lon = Math.ceil(west / lonStep) * lonStep; lon < east; lon += lonStep) {
        const px = (lon - west) * scale;
        if (px <= 0.5 || px >= w - 0.5) continue;
        ctx.moveTo(px, 0);
        ctx.lineTo(px, h);
    }
    for (let lat = Math.ceil(south / latStep) * latStep; lat <= north; lat += latStep) {
        const py = (north - lat) * scale;
        if (py <= 0.5 || py >= h - 0.5) continue;
        ctx.moveTo(0, py);
        ctx.lineTo(w, py);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    // Sea labels matching Forcast.py (skip crowded WPS label on narrow mobile plots)
    const drawSeaLabel = (lines, lon, lat, fontPx) => {
        const px = (lon - west) * scale;
        const py = (north - lat) * scale;
        if (px < 18 || px > w - 18 || py < 18 || py > h - 18) return;
        ctx.save();
        ctx.fillStyle = "rgba(0, 0, 128, 0.5)";
        ctx.font = `italic 700 ${Math.round(fontPx * s)}px Inter, "DejaVu Sans", system-ui, sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const lineH = Math.round(fontPx * 1.18 * s);
        const startY = py - ((lines.length - 1) * lineH) / 2;
        lines.forEach((ln, idx) => ctx.fillText(ln, px, startY + idx * lineH));
        ctx.restore();
    };

    if (east - west <= 95 && w >= 240) {
        if (east - west <= 60 && w >= 380) {
            drawSeaLabel(["West Philippine", "Sea"], 117.2, 13.0, compact ? 5.5 : 6.5);
        }
        drawSeaLabel(["Philippine", "Sea"], 128.5, 20.0, compact ? 7.5 : 10.5);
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
        ctx.lineWidth = (compact ? 1.8 : 2.6) * s;
        ctx.lineJoin = "miter";
        ctx.stroke();
        ctx.restore();
    }

    basemapCache.set(key, canvas);
    while (basemapCache.size > MAX_BASEMAP_CACHE) {
        basemapCache.delete(basemapCache.keys().next().value);
    }
    return canvas;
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
    } = options;

    const [west, south, east, north] = box;
    const rect = getPlotRect(width, height, box, margins);
    const plotW = rect.width;
    const plotH = rect.height;
    const scale = rect.scale;
    const compact = width < 560;
    const s = scaleFactor;

    const trackCount = plot?.count || 0;
    const isDense = trackCount > 150;
    const isVeryDense = trackCount > 450;

    // Clean white outer frame matching our Forcast.py figures
    ctx.save();
    ctx.fillStyle = "#ffffff";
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

    ctx.translate(rect.x, rect.y);

    // Clip to exact PlateCarree plot box
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, plotW, plotH);
    ctx.clip();

    const cachedBase =
        useBasemapCache && atlasPaths
            ? getOrRenderBasemap(box, plotW, plotH, atlasPaths, provincesPath, showPar, s)
            : null;

    if (cachedBase) {
        ctx.drawImage(cachedBase, 0, 0, plotW, plotH);
    } else {
        // Fallback direct draw (used for high-res exports if desired)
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
        const lonStep = east - west <= 60 ? 5 : 10;
        const latStep = north - south <= 40 ? 5 : 10;
        ctx.save();
        ctx.strokeStyle = "rgba(128, 128, 128, 0.5)";
        ctx.lineWidth = 0.65 * s;
        ctx.setLineDash([3 * s, 3 * s]);
        ctx.beginPath();
        for (let lon = Math.ceil(west / lonStep) * lonStep; lon < east; lon += lonStep) {
            const px = (lon - west) * scale;
            if (px <= 0.5 || px >= plotW - 0.5) continue;
            ctx.moveTo(px, 0);
            ctx.lineTo(px, plotH);
        }
        for (let lat = Math.ceil(south / latStep) * latStep; lat <= north; lat += latStep) {
            const py = (north - lat) * scale;
            if (py <= 0.5 || py >= plotH - 0.5) continue;
            ctx.moveTo(0, py);
            ctx.lineTo(plotW, py);
        }
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();

        if (east - west <= 95 && plotW >= 240) {
            const drawSea = (lines, lon, lat, fontPx) => {
                const px = (lon - west) * scale;
                const py = (north - lat) * scale;
                if (px < 18 || px > plotW - 18 || py < 18 || py > plotH - 18) return;
                ctx.save();
                ctx.fillStyle = "rgba(0, 0, 128, 0.5)";
                ctx.font = `italic 700 ${Math.round(fontPx * s)}px Inter, "DejaVu Sans", system-ui, sans-serif`;
                ctx.textAlign = "center";
                ctx.textBaseline = "middle";
                const lineH = Math.round(fontPx * 1.18 * s);
                const startY = py - ((lines.length - 1) * lineH) / 2;
                lines.forEach((ln, idx) => ctx.fillText(ln, px, startY + idx * lineH));
                ctx.restore();
            };
            if (east - west <= 60 && plotW >= 380) {
                drawSea(["West Philippine", "Sea"], 117.2, 13.0, 6.5);
            }
            drawSea(["Philippine", "Sea"], 128.5, 20.0, 10.5);
        }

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
            ctx.lineWidth = 2.6 * s;
            ctx.lineJoin = "miter";
            ctx.stroke();
            ctx.restore();
        }
    }

    // Ensemble track segments (#404040, matching Forcast.py / fnv3_large_plotter.py)
    ctx.save();
    ctx.strokeStyle = "#404040";
    ctx.globalAlpha = isVeryDense ? 0.5 : isDense ? 0.58 : 0.72;
    ctx.lineWidth = (isVeryDense ? 1.05 : isDense ? 1.35 : compact ? 1.55 : 2.0) * s;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.beginPath();
    for (const path of plot?.paths || []) {
        for (let i = 0; i < path.length; i++) {
            const px = path[i].x * plotW;
            const py = path[i].y * plotH;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
        }
    }
    ctx.stroke();
    ctx.restore();

    // Pressure donut ring markers ordered weakest -> strongest so intense cores draw on top
    const fixes = plot?.fixes || [];
    const ringRadius = (isVeryDense ? 2.2 : isDense ? 2.6 : compact ? 2.7 : 3.3) * s;
    const ringLineW = (isVeryDense ? 1.1 : isDense ? 1.3 : 1.55) * s;

    const ringBuckets = new Map();
    const nullPts = [];
    for (const fix of fixes) {
        const col = getPressureColor(fix.point[4]);
        if (!col) {
            nullPts.push([fix.x * plotW, fix.y * plotH]);
            continue;
        }
        let arr = ringBuckets.get(col);
        if (!arr) {
            arr = [];
            ringBuckets.set(col, arr);
        }
        arr.push([fix.x * plotW, fix.y * plotH]);
    }

    if (ringBuckets.size > 0) {
        ctx.save();
        ctx.fillStyle = isVeryDense ? "rgba(0, 0, 0, 0.14)" : "rgba(0, 0, 0, 0.2)";
        ctx.beginPath();
        for (const pts of ringBuckets.values()) {
            for (const [px, py] of pts) {
                ctx.moveTo(px + ringRadius * 1.4, py);
                ctx.arc(px, py, ringRadius * 1.4, 0, Math.PI * 2);
            }
        }
        ctx.fill();
        ctx.restore();
    }

    ctx.save();
    ctx.lineWidth = ringLineW;
    ctx.globalAlpha = isVeryDense ? 0.92 : isDense ? 0.96 : 1;

    if (nullPts.length > 0 && !isVeryDense) {
        ctx.strokeStyle = "#64748b";
        ctx.beginPath();
        for (const [px, py] of nullPts) {
            ctx.moveTo(px + ringRadius * 0.85, py);
            ctx.arc(px, py, ringRadius * 0.85, 0, Math.PI * 2);
        }
        ctx.stroke();
    }

    for (const range of PRESSURE_DRAW_ORDER) {
        const pts = ringBuckets.get(range.color);
        if (!pts || !pts.length) continue;
        ctx.strokeStyle = range.color;
        ctx.beginPath();
        for (const [px, py] of pts) {
            ctx.moveTo(px + ringRadius, py);
            ctx.arc(px, py, ringRadius, 0, Math.PI * 2);
        }
        ctx.stroke();
    }
    ctx.restore();

    // Paired / Ensemble Mean track (white halo + black line + black dots, visible even at h=0)
    if (showMean && (plot?.meanPaths?.length > 0 || plot?.meanFixes?.length > 0)) {
        ctx.save();
        ctx.lineJoin = "round";
        ctx.lineCap = "round";

        if (plot.meanPaths.length > 0) {
            ctx.strokeStyle = "#ffffff";
            ctx.lineWidth = (compact ? 3.4 : 4.8) * s;
            ctx.beginPath();
            for (const path of plot.meanPaths) {
                for (let i = 0; i < path.length; i++) {
                    const px = path[i].x * plotW;
                    const py = path[i].y * plotH;
                    if (i === 0) ctx.moveTo(px, py);
                    else ctx.lineTo(px, py);
                }
            }
            ctx.stroke();

            ctx.strokeStyle = "#111111";
            ctx.lineWidth = (compact ? 2.0 : 2.8) * s;
            ctx.stroke();
        }

        const dotR = (compact ? 2.1 : 2.7) * s;
        ctx.fillStyle = "#111111";
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 1.2 * s;
        ctx.beginPath();
        for (const node of plot.meanFixes || []) {
            const px = node.x * plotW;
            const py = node.y * plotH;
            ctx.moveTo(px + dotR, py);
            ctx.arc(px, py, dotR, 0, Math.PI * 2);
        }
        ctx.fill();
        ctx.stroke();
        ctx.restore();
    }

    // Visual highlight reticle around hovered/tapped fix
    if (hoveredFix) {
        const hx = hoveredFix.x * plotW;
        const hy = hoveredFix.y * plotH;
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

    ctx.restore(); // End clip to plot box

    // Dynamic axis tick skipping so degree labels never collide
    const lonStep = east - west <= 60 ? 5 : 10;
    const latStep = north - south <= 40 ? 5 : 10;
    const lonCount = Math.max(1, Math.floor((east - west) / lonStep));
    const latCount = Math.max(1, Math.floor((north - south) / latStep));
    const lonSkip = plotW / lonCount < (compact ? 46 : 56) * s ? 2 : 1;
    const latSkip = plotH / latCount < (compact ? 28 : 34) * s ? 2 : 1;

    ctx.save();
    ctx.fillStyle = "#000000";
    ctx.font = `700 ${Math.round((compact ? 9.5 : 11.5) * s)}px Inter, "DejaVu Sans", system-ui, sans-serif`;

    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    let lonIdx = 0;
    for (let lon = Math.ceil(west / lonStep) * lonStep; lon < east; lon += lonStep, lonIdx++) {
        if (lonIdx % lonSkip !== 0) continue;
        const px = (lon - west) * scale;
        if (px < 16 * s || px > plotW - 16 * s) continue;
        const labelLon = wrapLonDelta(lon);
        const dir =
            labelLon === 0 || Math.abs(labelLon) === 180 ? "" : labelLon < 0 ? "W" : "E";
        ctx.fillText(`${Math.abs(labelLon)}°${dir}`, px, plotH + Math.round(5 * s));
    }

    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    let latIdx = 0;
    for (let lat = Math.ceil(south / latStep) * latStep; lat <= north; lat += latStep, latIdx++) {
        if (latIdx % latSkip !== 0) continue;
        const py = (north - lat) * scale;
        if (py < 8 * s || py > plotH - 8 * s) continue;
        const dir = lat === 0 ? "" : lat < 0 ? "S" : "N";
        ctx.fillText(`${Math.abs(lat)}°${dir}`, -Math.round(6 * s), py);
    }
    ctx.restore();

    // Crisp outer border spine matching Cartopy
    ctx.strokeStyle = "#000000";
    ctx.lineWidth = Math.max(1, 1.2 * s);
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
    });

    return new Promise((resolve, reject) => {
        canvas.toBlob(
            (blob) => {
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
                if (blob) resolve(blob);
                else reject(new Error("Comparison PNG encoding failed"));
            },
            "image/png"
        );
    });
}
