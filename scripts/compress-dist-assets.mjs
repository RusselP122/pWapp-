import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";

const CLOUDFLARE_LIMIT_BYTES = 25 * 1024 * 1024;
const TARGET_MAX_BYTES = Math.floor(24.5 * 1024 * 1024);
const DEFAULT_MIN_BYTES = 1 * 1024 * 1024;
const XOR_KEYS = [0xaa, "CalauanWeather2026"];

function applyXor(buf, key) {
    const out = Buffer.allocUnsafe(buf.length);
    if (typeof key === "string") {
        const keyBuf = Buffer.from(key, "utf8");
        const kLen = keyBuf.length;
        for (let i = 0; i < buf.length; i++) {
            out[i] = buf[i] ^ keyBuf[i % kLen];
        }
    } else {
        for (let i = 0; i < buf.length; i++) {
            out[i] = buf[i] ^ key;
        }
    }
    return out;
}

function looksLikeTrackCsv(headBuf) {
    const head = headBuf.toString("utf8").toLowerCase();
    return (
        head.includes("track_id") ||
        head.includes("init_time") ||
        head.includes("sample") ||
        head.includes("lat,") ||
        head.includes(",lat") ||
        head.includes("basin") ||
        head.trimStart().startsWith("#")
    );
}

function detectXorPayload(encBuf) {
    const probeLen = Math.min(encBuf.length, 1024);
    const probeSlice = encBuf.subarray(0, probeLen);

    for (const key of XOR_KEYS) {
        const decodedHead = applyXor(probeSlice, key);
        if (decodedHead.length >= 2 && decodedHead[0] === 0x1f && decodedHead[1] === 0x8b) {
            return { key, alreadyGzipped: true, csvBuf: null };
        }
        if (looksLikeTrackCsv(decodedHead)) {
            return { key, alreadyGzipped: false, csvBuf: applyXor(encBuf, key) };
        }
    }
    return null;
}

function encodeWithGzipAndXor(csvBuf, key, level) {
    const gzBuf = zlib.gzipSync(csvBuf, { level });
    const xored = applyXor(gzBuf, key);
    return Buffer.from(xored.toString("base64"), "utf8");
}

function stripUnusedColumnsFromCsv(csvText) {
    const lines = csvText.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
    const outLines = [];
    let keepIndices = null;

    for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) {
            continue;
        }

        const cells = line.split(",");
        if (!keepIndices) {
            const lower = cells.map((c) => c.trim().toLowerCase());
            const hasLeadHours = lower.includes("lead_time_hours") || lower.includes("tau");
            const wanted = new Set([
                "init_time",
                "track_id",
                "sample",
                "lead_time_hours",
                "tau",
                "lat",
                "latitude",
                "lon",
                "longitude",
                "minimum_sea_level_pressure_hpa",
                "pressure",
                "mslp",
                "maximum_sustained_wind_speed_knots",
                "wind",
                "vmax",
                "wind_kt",
            ]);
            if (!hasLeadHours) wanted.add("lead_time");

            keepIndices = [];
            lower.forEach((col, idx) => {
                if (wanted.has(col)) keepIndices.push(idx);
            });
            if (keepIndices.length === 0) return null;
        }

        outLines.push(keepIndices.map((idx) => (cells[idx] ?? "").trim()).join(","));
    }

    return Buffer.from(outLines.join("\n") + "\n", "utf8");
}

function formatMiB(bytes) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

/**
 * Compresses large XOR+Base64 `.dat` assets inside `dist/data/` using gzip
 * (preserving the XOR+Base64 envelope) so all deployed static assets stay well
 * below Cloudflare Workers' 25 MiB per-file limit.
 */
export function compressDistAssets({
    distDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "dist"),
    minBytes = DEFAULT_MIN_BYTES,
} = {}) {
    const dataDir = path.join(distDir, "data");
    if (!fs.existsSync(dataDir)) {
        return { compressedCount: 0, oversizedNonDat: [] };
    }

    const entries = fs.readdirSync(dataDir, { withFileTypes: true });
    let compressedCount = 0;

    for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith(".dat")) continue;

        const filePath = path.join(dataDir, entry.name);
        const origSize = fs.statSync(filePath).size;
        if (origSize < minBytes) continue;

        const b64Text = fs.readFileSync(filePath, "utf8").trim();
        const encBuf = Buffer.from(b64Text, "base64");
        const detected = detectXorPayload(encBuf);

        if (!detected) {
            if (origSize > CLOUDFLARE_LIMIT_BYTES) {
                throw new Error(
                    `Unrecognized oversized asset ${entry.name} (${formatMiB(origSize)}) exceeds Cloudflare Workers 25 MiB limit.`
                );
            }
            continue;
        }

        if (detected.alreadyGzipped) {
            if (origSize > CLOUDFLARE_LIMIT_BYTES) {
                throw new Error(
                    `Already-gzipped asset ${entry.name} (${formatMiB(origSize)}) still exceeds Cloudflare Workers 25 MiB limit.`
                );
            }
            continue;
        }

        const level = origSize >= 10 * 1024 * 1024 ? 9 : 6;
        let outBuf = encodeWithGzipAndXor(detected.csvBuf, detected.key, level);

        if (outBuf.length > TARGET_MAX_BYTES) {
            const trimmedCsv = stripUnusedColumnsFromCsv(detected.csvBuf.toString("utf8"));
            if (trimmedCsv) {
                const trimmedOut = encodeWithGzipAndXor(trimmedCsv, detected.key, 9);
                if (trimmedOut.length < outBuf.length) {
                    outBuf = trimmedOut;
                }
            }
        }

        if (outBuf.length > CLOUDFLARE_LIMIT_BYTES) {
            throw new Error(
                `Compressed ${entry.name} (${formatMiB(outBuf.length)}) still exceeds Cloudflare Workers 25 MiB limit.`
            );
        }

        if (outBuf.length < origSize) {
            fs.writeFileSync(filePath, outBuf);
            compressedCount++;
            console.log(
                `[compress-dist-assets] ${entry.name}: ${formatMiB(origSize)} -> ${formatMiB(outBuf.length)}`
            );
        }
    }

    // Report any non-.dat files in dist/ over 25 MiB (e.g. gitignored local .nc files)
    const oversizedNonDat = [];
    const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                walk(full);
            } else if (entry.isFile()) {
                const sz = fs.statSync(full).size;
                if (sz > CLOUDFLARE_LIMIT_BYTES) {
                    oversizedNonDat.push({ path: path.relative(distDir, full), size: sz });
                }
            }
        }
    };
    walk(distDir);

    if (oversizedNonDat.length > 0) {
        for (const item of oversizedNonDat) {
            console.warn(
                `[compress-dist-assets] Warning: ${item.path} (${formatMiB(item.size)}) exceeds 25 MiB (ignored locally if gitignored, e.g. *.nc).`
            );
        }
    }

    return { compressedCount, oversizedNonDat };
}

const isMain =
    process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
    compressDistAssets();
}
