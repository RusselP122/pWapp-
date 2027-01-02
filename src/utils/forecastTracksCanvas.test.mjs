import test from "node:test";
import assert from "node:assert/strict";
import { parseUtcInitDate, DATASETS } from "./spaghettiConfig.js";
import {
    TRACK_BASINS,
    PRESSURE_RANGES,
    EXPORT_MARGINS,
    MOBILE_BREAKPOINT_PX,
    MOBILE_INSET_MARGINS,
    DEFAULT_LIVE_MARGINS,
    DEFAULT_CAMERA,
    getPressureColor,
    getPlotRect,
    getViewportTransform,
    normToPlotPx,
    computeFitTracksCamera,
    getBasinAspect,
    wrapLonDelta,
    parseEnsembleTrackCsv,
    buildBasinPlot,
    formatOurMapTimestamps,
    formatUtcCompact,
    formatPhtTime,
} from "./forecastTracksCanvas.js";

test("parseUtcInitDate handles date-only 00Z strings strictly for Safari/Firefox", () => {
    const d1 = parseUtcInitDate("2027-01-02");
    assert.ok(d1 instanceof Date && !Number.isNaN(d1.getTime()));
    assert.equal(d1.toISOString(), "2027-01-02T00:00:00.000Z");

    const d2 = parseUtcInitDate("2027-01-02 06:00:00");
    assert.equal(d2.toISOString(), "2027-01-02T06:00:00.000Z");

    const d3 = parseUtcInitDate("2027-01-02 18:00");
    assert.equal(d3.toISOString(), "2027-01-02T18:00:00.000Z");

    assert.equal(DATASETS.oper.totalMembers, 64);
});

test("getPlotRect enforces uniform PlateCarree scaling (scaleX === scaleY) across basins", () => {
    for (const basin of Object.values(TRACK_BASINS)) {
        const aspect = getBasinAspect(basin.box);
        const rect = getPlotRect(800, 600, basin.box, EXPORT_MARGINS);
        const actualAspect = rect.width / rect.height;
        assert.ok(
            Math.abs(actualAspect - aspect) < 1e-6,
            `Basin ${basin.id} distorted: expected ${aspect}, got ${actualAspect}`
        );
    }
});

test("getPressureColor matches all Forcast.py pressure bands and handles null", () => {
    assert.equal(PRESSURE_RANGES.length, 6);
    assert.equal(getPressureColor(null), null);
    assert.equal(getPressureColor(NaN), null);
    assert.equal(getPressureColor(910), "#FF007F");
    assert.equal(getPressureColor(920), "#A83232");
    assert.equal(getPressureColor(945), "#A83232");
    assert.equal(getPressureColor(960), "#E67E22");
    assert.equal(getPressureColor(980), "#F1C40F");
    assert.equal(getPressureColor(1000), "#2ECC71");
    assert.equal(getPressureColor(1012), "#3498DB");
});

test("wrapLonDelta normalizes longitude differences across the antimeridian", () => {
    assert.equal(wrapLonDelta(10), 10);
    assert.equal(wrapLonDelta(-10), -10);
    assert.equal(wrapLonDelta(350), -10);
    assert.equal(wrapLonDelta(-350), 10);
    assert.equal(wrapLonDelta(-179 - 140), 41);
});

test("parseEnsembleTrackCsv handles date-only init_time, embedded mean, and paired CSV", () => {
    const csv = [
        "# Terms of use comment",
        "init_time,track_id,sample,lead_time_hours,lat,lon,minimum_sea_level_pressure_hpa,maximum_sustained_wind_speed_knots",
        "2027-01-02,01W,-1,0,10.0,130.0,1005.0,25.0",
        "2027-01-02,01W,-1,6,11.0,129.0,1001.0,30.0",
        "2027-01-02,01W,1,12,12.5,128.0,990.0,45.0",
        "2027-01-02,01W,1,0,10.0,130.0,1006.0,25.0",
        "2027-01-02,01W,1,6,11.2,129.1,998.0,35.0",
        "2027-01-02,01W,2,0,10.2,131.0,1004.0,30.0",
        "2027-01-02,01W,2,6,11.0,130.2,995.0,55.0",
    ].join("\n");

    const embedded = parseEnsembleTrackCsv(csv);
    assert.equal(embedded.runIso, "2027-01-02T00:00:00.000Z");
    assert.equal(embedded.totalMembers, 2);
    assert.equal(embedded.tracks.length, 2);
    assert.equal(embedded.meanTracks.length, 1);

    const pairedCsv = [
        "init_time,track_id,lead_time_hours,lat,lon,minimum_sea_level_pressure_hpa,maximum_sustained_wind_speed_knots",
        "2027-01-02,PAIR1,0,12.0,128.0,1002.0,30.0",
        "2027-01-02,PAIR1,6,13.0,127.0,992.0,45.0",
        "2027-01-02,PAIR1,12,14.0,126.0,975.0,65.0",
    ].join("\n");

    const withPaired = parseEnsembleTrackCsv(csv, pairedCsv);
    assert.equal(withPaired.meanTracks.length, 1);
    assert.equal(withPaired.meanTracks[0].id, "PAIR1");
    assert.equal(withPaired.meanTracks[0].points.length, 3);
});

test("buildBasinPlot returns meanFixes at h=0, minPressureHpa, member filter, and dateline wrapping", () => {
    const run = {
        step: 6,
        maxLead: 120,
        tracks: [
            {
                member: "01",
                id: "01W",
                points: [
                    [0, 10, 130, 25, 1006],
                    [48, 14, 125, 65, 978],
                    [120, 20, 122, 105, 940],
                ],
            },
            {
                member: "02",
                id: "01W",
                points: [
                    [0, 11, 131, 30, 1004],
                    [48, 15, 126, 80, 962],
                    [120, 21, 123, 120, 918],
                ],
            },
        ],
        meanTracks: [
            {
                id: "01W",
                member: "mean",
                points: [
                    [0, 10.5, 130.5, 28, 1005],
                    [6, 11.0, 129.8, 34, 1000],
                    [12, 11.6, 129.0, 42, 994],
                ],
            },
        ],
    };

    const at0 = buildBasinPlot(run, TRACK_BASINS.wp.box, 0);
    assert.equal(at0.fixes.length, 2);
    assert.equal(at0.minPressureHpa, 1004);
    assert.equal(at0.meanPaths.length, 0);
    assert.equal(at0.meanFixes.length, 1);

    const at48 = buildBasinPlot(run, TRACK_BASINS.wp.box, 48);
    assert.equal(at48.fixes.length, 4);
    assert.equal(at48.minPressureHpa, 962);
    assert.equal(at48.meanPaths.length, 1);

    const m1Only = buildBasinPlot(run, TRACK_BASINS.wp.box, 120, "01");
    assert.equal(m1Only.count, 1);
    assert.deepEqual(m1Only.members, ["01"]);
    assert.equal(m1Only.minPressureHpa, 940);

    const datelineRun = {
        step: 6,
        maxLead: 18,
        tracks: [
            {
                member: "01",
                id: "99W",
                points: [
                    [0, 15, 178, 30, 1002],
                    [6, 16, 179.5, 40, 998],
                    [12, 17, -179, 55, 985],
                    [18, 18, -177, 70, 970],
                ],
            },
        ],
        meanTracks: [],
    };
    const wide = buildBasinPlot(datelineRun, TRACK_BASINS.wp_wide.box, 18);
    assert.equal(wide.count, 1);
    assert.equal(wide.paths[0].length, 4);
    for (let i = 1; i < wide.paths[0].length; i++) {
        assert.ok(wide.paths[0][i].x > wide.paths[0][i - 1].x);
    }
});

test("formatOurMapTimestamps, formatUtcCompact, and formatPhtTime format consistently", () => {
    const initMs = Date.parse("2027-01-02T00:00:00Z");
    assert.equal(formatUtcCompact(initMs), "2027-01-02 00:00 UTC");
    assert.equal(formatPhtTime(initMs), "8:00 AM PHT");

    const pht = formatOurMapTimestamps(initMs, 120, true);
    assert.equal(pht.runtimeText, "8:00 AM PHT, January 02, 2027");
    assert.equal(pht.startDate, "2027-01-02");
    assert.equal(pht.endDate, "2027-01-07");
    assert.equal(pht.forecastSpan, "0–120h");
    assert.equal(pht.throughText, "Jan 07, 2027 · 8:00 AM PHT");

    const utc = formatOurMapTimestamps(initMs, 0, false);
    assert.equal(utc.runtimeText, "00:00 UTC, January 02, 2027");
    assert.equal(utc.forecastSpan, "0h");
    assert.equal(utc.throughText, "Jan 02, 2027 · 00:00 UTC");
});

test("parseEnsembleTrackCsv extracts official Control/Mean tracks matching forecasttrack.py", () => {
    // 1. ECMWF IFS official control via forecast_type=0 / is_control=True
    const ifsCsv = [
        "init_time,track_id,sample,forecast_type,is_control,lead_time_hours,lat,lon,minimum_sea_level_pressure_hpa,maximum_sustained_wind_speed_knots",
        "2027-01-02 00:00:00,70W,51,0.0,True,0,15.0,130.0,1000.0,35.0",
        "2027-01-02 00:00:00,70W,51,0.0,True,6,15.5,129.0,996.0,40.0",
        "2027-01-02 00:00:00,70W,1,4.0,False,0,14.8,130.2,1002.0,30.0",
        "2027-01-02 00:00:00,70W,1,4.0,False,6,15.2,129.3,999.0,35.0",
    ].join("\n");
    const ifsRun = parseEnsembleTrackCsv(ifsCsv, null, { datasetId: "ifs" });
    assert.equal(ifsRun.meanType, "Control");
    assert.equal(ifsRun.meanTracks.length, 1);
    assert.equal(ifsRun.meanTracks[0].label, "Control");
    assert.equal(ifsRun.totalMembers, 2);

    // 2. ECMWF AIFS fallback sample=52 when forecast_type is absent
    const aifsCsv = [
        "init_time,track_id,sample,lead_time_hours,lat,lon,minimum_sea_level_pressure_hpa,maximum_sustained_wind_speed_knots",
        "2027-01-02 00:00:00,70U,52,0,10.0,140.0,1004.0,28.0",
        "2027-01-02 00:00:00,70U,52,6,10.5,139.0,1001.0,32.0",
        "2027-01-02 00:00:00,70U,1,0,10.2,140.1,1005.0,25.0",
        "2027-01-02 00:00:00,70U,1,6,10.7,139.2,1003.0,29.0",
    ].join("\n");
    const aifsRun = parseEnsembleTrackCsv(aifsCsv, null, { datasetId: "aifs" });
    assert.equal(aifsRun.meanType, "Control");
    assert.equal(aifsRun.meanTracks.length, 1);
    assert.equal(aifsRun.meanTracks[0].id, "70U");

    // 3. AI-GEFS uses official aimn (sample=-1) and falls back to a000 (sample=0) when -1 is absent
    const aigefsCsv = [
        "track_id,sample,init_time,lead_time_hours,lat,lon,minimum_sea_level_pressure_hpa,maximum_sustained_wind_speed_knots",
        "SP99,-1,2027-01-02 06:00:00,0,-11.7,153.0,1006.0,30.0",
        "SP99,-1,2027-01-02 06:00:00,6,-12.0,152.3,1004.0,32.0",
        "SP99,0,2027-01-02 06:00:00,0,-11.8,152.9,1007.0,29.0",
        "SP99,0,2027-01-02 06:00:00,6,-12.1,152.1,1005.0,31.0",
        "WP01,0,2027-01-02 06:00:00,0,12.0,130.0,1002.0,35.0",
        "WP01,0,2027-01-02 06:00:00,6,12.5,129.0,998.0,40.0",
    ].join("\n");
    const aigefsRun = parseEnsembleTrackCsv(aigefsCsv, null, { datasetId: "aigefs" });
    assert.equal(aigefsRun.meanType, "Mean");
    assert.equal(aigefsRun.meanTracks.length, 2);
    const sp = aigefsRun.meanTracks.find((t) => t.id === "SP99");
    const wp = aigefsRun.meanTracks.find((t) => t.id === "WP01");
    assert.equal(sp.label, "Mean");
    assert.equal(wp.label, "Control");
    assert.equal(aigefsRun.totalMembers, 1); // sample=0 only (sample=-1 excluded from member count)
});

test("getViewportTransform preserves uniform PlateCarree scaling, clamps bounds, and snaps physical pixels", () => {
    for (const dpr of [1, 2.625, 2.75, 3]) {
        for (const zoom of [1, 2.5, 4]) {
            for (const basin of Object.values(TRACK_BASINS)) {
                const vp = getViewportTransform(
                    360,
                    700,
                    basin.box,
                    MOBILE_INSET_MARGINS,
                    { zoom, cx: 0.99, cy: 0.01 },
                    dpr
                );
                assert.ok(vp.normMinX >= -1e-9 && vp.normMaxX <= 1 + 1e-9, `${basin.id} X out of bounds`);
                assert.ok(vp.normMinY >= -1e-9 && vp.normMaxY <= 1 + 1e-9, `${basin.id} Y out of bounds`);
                assert.equal(vp.devW, Math.round(vp.width * dpr));
                assert.equal(vp.devH, Math.round(vp.height * dpr));
                const [vw, vs, ve, vn] = vp.viewBox;
                const scaleX = vp.width / (ve - vw);
                const scaleY = vp.height / (vn - vs);
                assert.ok(Math.abs(scaleX - scaleY) < 0.15, `${basin.id} @${zoom}x distorted: ${scaleX} vs ${scaleY}`);
            }
        }
    }

    const baseVp = getViewportTransform(720, 540, TRACK_BASINS.wp.box, DEFAULT_LIVE_MARGINS, DEFAULT_CAMERA, 2);
    const [px, py] = normToPlotPx(0.5, 0.5, baseVp);
    assert.ok(Math.abs(px - (baseVp.x + baseVp.width / 2)) < 1e-6);
    assert.ok(Math.abs(py - (baseVp.y + baseVp.height / 2)) < 1e-6);
    assert.equal(MOBILE_BREAKPOINT_PX, 560);
});

test("buildBasinPlot pre-buckets ringBuckets/nullFixes and computeFitTracksCamera handles empty, single, and clustered tracks", () => {
    const emptyPlot = buildBasinPlot(null, TRACK_BASINS.au.box, 120);
    assert.ok(emptyPlot.ringBuckets instanceof Map);
    assert.equal(emptyPlot.nullFixes.length, 0);
    assert.deepEqual(
        computeFitTracksCamera(emptyPlot, 360, 180, TRACK_BASINS.au.box, MOBILE_INSET_MARGINS, 4),
        DEFAULT_CAMERA
    );

    const run = {
        step: 6,
        maxLead: 48,
        tracks: [
            {
                member: "01",
                id: "01S",
                points: [
                    [0, -14, 150, 35, 998],
                    [6, -15, 152, 45, 985],
                    [12, -16, 154, 60, null],
                ],
            },
            {
                member: "02",
                id: "01S",
                points: [
                    [0, -14.5, 151, 30, 1002],
                    [6, -15.5, 153, 55, 965],
                ],
            },
        ],
        meanTracks: [],
    };
    const plot = buildBasinPlot(run, TRACK_BASINS.au.box, 12);
    let bucketCount = plot.nullFixes.length;
    for (const arr of plot.ringBuckets.values()) bucketCount += arr.length;
    assert.equal(bucketCount, plot.fixes.length);
    assert.equal(plot.nullFixes.length, 1);

    const fit = computeFitTracksCamera(plot, 360, 180, TRACK_BASINS.au.box, MOBILE_INSET_MARGINS, 4);
    assert.ok(fit.zoom >= 1.25 && fit.zoom <= 4, `Unexpected zoom: ${fit.zoom}`);
    assert.ok(fit.cx > 0.5 && fit.cy < 0.5, `Expected east-north cluster center, got ${fit.cx}, ${fit.cy}`);

    // Single-point storm should clamp cleanly to <= maxZoom without blowing up
    const singlePoint = { fixes: [{ x: 0.5, y: 0.5, point: [0, -20, 130, 30, 1000] }], meanFixes: [] };
    const singleFit = computeFitTracksCamera(singlePoint, 360, 180, TRACK_BASINS.au.box, MOBILE_INSET_MARGINS, 4);
    assert.ok(singleFit.zoom >= 1.25 && singleFit.zoom <= 4);
});
