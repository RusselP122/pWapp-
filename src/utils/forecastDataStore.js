import SpaghettiWorker from "../workers/spaghettiWorker?worker";
import { getAssetUrl, getDatasetConfig } from "./spaghettiConfig.js";
import {
    FORECAST_MODEL_TO_DATASET,
    buildAtlasPaths,
    buildProvincesPath,
} from "./forecastTracksCanvas.js";

// Shared singleton caches so Single Model and Comparison Grid reuse parsed assets
let mapLayersCache = null;
let mapLayersPromise = null;

let manifestCache = null;
let manifestPromise = null;

const runCache = new Map();
const inFlightRuns = new Map();
const MAX_RUN_CACHE = 12;
let runNonceCounter = 0;

// 2-lane worker pool: fast worker for the 6 lightweight models, heavy worker for fnv3_large (~10 MB)
const workerState = {
    fast: { worker: null, pending: new Map() },
    heavy: { worker: null, pending: new Map() },
};
let nextReqId = 1;

function getWorkerLane(datasetId) {
    const laneKey = datasetId === "large" ? "heavy" : "fast";
    const lane = workerState[laneKey];
    if (!lane.worker) {
        const w = new SpaghettiWorker();
        w.onmessage = (e) => {
            const { requestId, type } = e.data;
            const pending = lane.pending.get(requestId);
            if (!pending) return;
            lane.pending.delete(requestId);
            if (type === "WORKER_ERROR") {
                pending.reject(new Error(e.data.error || "Worker error"));
            } else {
                pending.resolve(e.data);
            }
        };
        w.onerror = (err) => {
            for (const pending of lane.pending.values()) {
                pending.reject(new Error(err?.message || "Track worker crashed"));
            }
            lane.pending.clear();
            try {
                w.terminate();
            } catch {
                // ignore
            }
            lane.worker = null;
        };
        lane.worker = w;
    }
    return lane;
}

function callLaneWorker(datasetId, type, payload) {
    const lane = getWorkerLane(datasetId);
    return new Promise((resolve, reject) => {
        const requestId = nextReqId++;
        lane.pending.set(requestId, { resolve, reject });
        lane.worker.postMessage({ type, requestId, payload });
    });
}

export function normalizeCycleStamp(str) {
    if (!str) return "";
    const digits = String(str).replace(/[^0-9]/g, "");
    return digits.slice(0, 10);
}

export function loadMapLayers(force = false) {
    if (!force && mapLayersCache) return Promise.resolve(mapLayersCache);
    if (!force && mapLayersPromise) return mapLayersPromise;

    mapLayersPromise = Promise.all([
        fetch(getAssetUrl(`/data/world_atlas.json${force ? `?t=${Date.now()}` : ""}`)).then((res) => {
            if (!res.ok) throw new Error(`World atlas HTTP ${res.status}`);
            return res.json();
        }),
        fetch(getAssetUrl(`/data/ph_provinces.json${force ? `?t=${Date.now()}` : ""}`))
            .then((res) => (res.ok ? res.json() : null))
            .catch(() => null),
    ])
        .then(([atlasJson, provincesJson]) => {
            const built = {
                atlasPaths: buildAtlasPaths(atlasJson),
                provincesPath: provincesJson ? buildProvincesPath(provincesJson) : null,
            };
            mapLayersCache = built;
            mapLayersPromise = null;
            return built;
        })
        .catch((err) => {
            mapLayersPromise = null;
            throw err;
        });

    return mapLayersPromise;
}

export function loadCyclesManifest(force = false) {
    if (!force && manifestCache) return Promise.resolve(manifestCache);
    if (!force && manifestPromise) return manifestPromise;

    manifestPromise = fetch(getAssetUrl(`/data/cycles_manifest.json?t=${Date.now()}`))
        .then((res) => {
            if (!res.ok) throw new Error(`Manifest HTTP ${res.status}`);
            return res.json();
        })
        .then((data) => {
            manifestCache = data;
            manifestPromise = null;
            return data;
        })
        .catch((err) => {
            manifestPromise = null;
            throw err;
        });

    return manifestPromise;
}

function setBoundedRunCache(key, value) {
    if (runCache.has(key)) runCache.delete(key);
    runCache.set(key, value);
    while (runCache.size > MAX_RUN_CACHE) {
        runCache.delete(runCache.keys().next().value);
    }
}

export function getCachedModelRun({ modelKey, selectedCycleTime = null }) {
    const datasetId = FORECAST_MODEL_TO_DATASET[modelKey] || "fnv3p2";
    const cfg = getDatasetConfig(datasetId);
    let csvUrl = cfg.csvPath;
    let pairedUrl = cfg.pairedPath || null;

    if (cfg.usesCyclesManifest && cfg.manifestKey && manifestCache) {
        const cycles = manifestCache[cfg.manifestKey] || [];
        if (cycles.length > 0) {
            const targetStamp = normalizeCycleStamp(selectedCycleTime);
            const match = targetStamp
                ? cycles.find((c) => normalizeCycleStamp(c.cycle) === targetStamp)
                : null;
            const chosen = match || cycles[0];
            csvUrl = `/data/${chosen.tracks}`;
            if (chosen.paired) pairedUrl = `/data/${chosen.paired}`;
        }
    }

    const cacheKey = `${cfg.id}|${csvUrl}|${pairedUrl || ""}`;
    return runCache.get(cacheKey) || null;
}

export async function loadModelTrackRun({
    modelKey,
    selectedCycleTime = null,
    forceRefresh = false,
}) {
    const datasetId = FORECAST_MODEL_TO_DATASET[modelKey] || "fnv3p2";
    const cfg = getDatasetConfig(datasetId);

    let csvUrl = cfg.csvPath;
    let pairedUrl = cfg.pairedPath || null;
    let matchedCycle = true;

    if (cfg.usesCyclesManifest && cfg.manifestKey) {
        try {
            const manifest = await loadCyclesManifest(forceRefresh);
            const cycles = manifest?.[cfg.manifestKey] || [];
            if (cycles.length > 0) {
                const targetStamp = normalizeCycleStamp(selectedCycleTime);
                const match = targetStamp
                    ? cycles.find((c) => normalizeCycleStamp(c.cycle) === targetStamp)
                    : null;
                const chosen = match || cycles[0];
                matchedCycle = Boolean(!targetStamp || match);
                csvUrl = `/data/${chosen.tracks}`;
                if (chosen.paired) pairedUrl = `/data/${chosen.paired}`;
            }
        } catch {
            // Fall back to cfg.csvPath if cycles_manifest.json cannot be loaded
            matchedCycle = false;
        }
    } else if (selectedCycleTime) {
        matchedCycle = false;
    }

    const cacheKey = `${cfg.id}|${csvUrl}|${pairedUrl || ""}`;

    if (!forceRefresh && runCache.has(cacheKey)) {
        const cached = runCache.get(cacheKey);
        return cached;
    }

    if (!forceRefresh && inFlightRuns.has(cacheKey)) {
        return inFlightRuns.get(cacheKey);
    }

    const task = (async () => {
        const bust = forceRefresh ? `?t=${Date.now()}` : "";
        let encryptedCsv = null;
        let encryptedPaired = null;

        const cacheCheck = forceRefresh
            ? { hasCache: false }
            : await callLaneWorker(cfg.id, "HAS_CACHE", { cacheKey });

        if (!cacheCheck.hasCache || forceRefresh) {
            const fetchMain = fetch(getAssetUrl(`${csvUrl}${bust}`)).then((res) => {
                if (!res.ok) throw new Error(`Track file HTTP ${res.status}`);
                return res.text();
            });
            const fetchPaired = pairedUrl
                ? fetch(getAssetUrl(`${pairedUrl}${bust}`))
                      .then((res) => (res.ok ? res.text() : null))
                      .catch(() => null)
                : Promise.resolve(null);

            [encryptedCsv, encryptedPaired] = await Promise.all([fetchMain, fetchPaired]);
        }

        const parsed = await callLaneWorker(cfg.id, "PARSE_TRACKS_CANVAS", {
            cacheKey,
            encryptedCsv,
            encryptedPaired,
            datasetId: cfg.id,
            forceRefresh,
        });

        const enriched = {
            ...parsed.run,
            modelKey,
            datasetId: cfg.id,
            configuredTotalMembers: cfg.totalMembers,
            usesManifest: Boolean(cfg.usesCyclesManifest),
            matchedCycle,
            cacheKey,
            runNonce: ++runNonceCounter,
        };

        setBoundedRunCache(cacheKey, enriched);
        return enriched;
    })();

    if (!forceRefresh) {
        inFlightRuns.set(cacheKey, task);
    }

    try {
        return await task;
    } finally {
        if (inFlightRuns.get(cacheKey) === task) {
            inFlightRuns.delete(cacheKey);
        }
    }
}
