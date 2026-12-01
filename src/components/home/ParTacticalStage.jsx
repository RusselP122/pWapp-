// src/components/home/ParTacticalStage.jsx
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  motion,
  useMotionValue,
  useReducedMotion,
  useSpring,
  useTransform
} from "framer-motion";
import {
  KEY_CITIES,
  PAR_POLYGON,
  RADAR_STATIONS,
  SEISMIC_ZONES,
  VIEW_BOUNDS,
  VOLCANO_SITES,
  isInsidePar,
  projectCoord
} from "./featuresCatalog";
import { getStormDisplayName } from "../../utils/stormNaming";

const HAZARD_HIGHLIGHT_PROVINCES = new Set([
  "Aurora",
  "Quezon",
  "Camarines Norte",
  "Camarines Sur",
  "Albay",
  "Sorsogon",
  "Catanduanes",
  "Northern Samar",
  "Eastern Samar",
  "Samar",
  "Leyte",
  "Surigao del Norte",
  "Surigao del Sur",
  "Cagayan",
  "Isabela",
  "Benguet"
]);

function hexToRgba(hex, alpha) {
  const clean = (hex || "#38bdf8").replace("#", "");
  const num = parseInt(clean, 16);
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function getRainfallFill(mm) {
  if (mm >= 35) return "rgba(56, 189, 248, 0.58)";
  if (mm >= 15) return "rgba(14, 165, 233, 0.42)";
  if (mm >= 5) return "rgba(2, 132, 199, 0.28)";
  if (mm >= 1) return "rgba(30, 58, 138, 0.34)";
  return "rgba(15, 23, 42, 0.72)";
}

function drawPolygonPath(ctx, ring, bounds, w, h) {
  if (!ring || ring.length < 3) return;
  for (let i = 0; i < ring.length; i++) {
    const [lon, lat] = ring[i];
    const [x, y] = projectCoord(lon, lat, bounds, w, h);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function drawCubicTrack(ctx, pts, bounds, w, h, progress = 1) {
  if (pts.length < 2) return;
  const screenPts = pts.map(([lon, lat]) => projectCoord(lon, lat, bounds, w, h));
  const totalSegments = screenPts.length - 1;
  const drawLimit = Math.max(0.01, Math.min(1, progress)) * totalSegments;

  ctx.beginPath();
  ctx.moveTo(screenPts[0][0], screenPts[0][1]);
  for (let i = 0; i < totalSegments; i++) {
    if (i >= drawLimit) break;
    const p0 = screenPts[i];
    const p1 = screenPts[i + 1];
    const segT = Math.min(1, drawLimit - i);
    const ex = p0[0] + (p1[0] - p0[0]) * segT;
    const ey = p0[1] + (p1[1] - p0[1]) * segT;
    const cx = (p0[0] + ex) / 2;
    const cy = (p0[1] + ey) / 2 - (i % 2 === 0 ? 4 : -4);
    ctx.quadraticCurveTo(cx, cy, ex, ey);
  }
  ctx.stroke();
}

const ParTacticalStage = ({
  variant = "hero", // "hero" | "observatory"
  mode = "hero",
  stageView = "par",
  accentHex = "#38bdf8",
  provinces = [],
  activeStorms = [],
  advisoryData = null,
  volcanoCounts = null,
  capAlerts = null,
  telemetryCode = "WPAC · LIVE",
  stageHint = "",
  className = ""
}) => {
  const containerRef = useRef(null);
  const canvasRef = useRef(null);
  const shouldReduceMotion = useReducedMotion();
  const [isVisible, setIsVisible] = useState(true);
  const [isTouchDevice, setIsTouchDevice] = useState(false);

  // Detect hover/pointer capability for clean mobile vs desktop 3D tilt behavior
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(hover: none), (pointer: coarse)");
    const update = () => setIsTouchDevice(mq.matches);
    update();
    mq.addEventListener?.("change", update);
    return () => mq.removeEventListener?.("change", update);
  }, []);

  // Pause animation loop when off-screen
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      ([entry]) => setIsVisible(entry.isIntersecting),
      { threshold: 0.05 }
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // Motion values for tactile 3D tilt
  const pointerX = useMotionValue(0);
  const pointerY = useMotionValue(0);
  const smoothX = useSpring(pointerX, { stiffness: 110, damping: 20, mass: 0.7 });
  const smoothY = useSpring(pointerY, { stiffness: 110, damping: 20, mass: 0.7 });

  const baseTiltX = variant === "hero" ? 13 : 10;
  const baseTiltY = variant === "hero" ? -6 : 0;

  const rotateX = useTransform(smoothY, [-0.5, 0.5], [baseTiltX + 6, baseTiltX - 6]);
  const rotateY = useTransform(smoothX, [-0.5, 0.5], [baseTiltY - 8, baseTiltY + 8]);

  const handlePointerMove = (e) => {
    if (shouldReduceMotion || isTouchDevice || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / rect.width - 0.5;
    const ny = (e.clientY - rect.top) / rect.height - 0.5;
    pointerX.set(nx);
    pointerY.set(ny);
  };

  const handlePointerLeave = () => {
    pointerX.set(0);
    pointerY.set(0);
  };

  // Mutable ref for smooth 60fps canvas access without recreating animation loop
  const stateRef = useRef({
    mode,
    stageView,
    accentHex,
    provinces,
    activeStorms,
    advisoryProvinces: advisoryData?.provinces || null,
    volcanoCounts,
    capAlerts
  });

  useEffect(() => {
    stateRef.current = {
      mode,
      stageView,
      accentHex,
      provinces,
      activeStorms,
      advisoryProvinces: advisoryData?.provinces || null,
      volcanoCounts,
      capAlerts
    };
  }, [
    mode,
    stageView,
    accentHex,
    provinces,
    activeStorms,
    advisoryData,
    volcanoCounts,
    capAlerts
  ]);

  // Pre-seed particles once for smooth wind streamlines
  const particlesRef = useRef(
    Array.from({ length: 64 }, (_, i) => ({
      u: (i * 0.6180339887) % 1,
      v: ((i * 0.3819660113) + 0.13) % 1,
      speed: 0.12 + (i % 7) * 0.025,
      len: 10 + (i % 5) * 4,
      phase: i * 0.7
    }))
  );

  const boundsRef = useRef({ ...(VIEW_BOUNDS[stageView] || VIEW_BOUNDS.par) });
  const staticRedrawRef = useRef(null);

  // Canvas animation & responsive sizing
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let width = container.clientWidth || 640;
    let height = container.clientHeight || 420;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      if (!container) return;
      width = Math.max(240, container.clientWidth);
      height = Math.max(200, container.clientHeight);
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    };

    resize();
    let ro = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(resize);
      ro.observe(container);
    }

    const curBounds = boundsRef.current;

    let rafId = 0;
    let startTime = performance.now();
    let lastTime = startTime;

    const renderFrame = (now) => {
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;
      const t = shouldReduceMotion ? 0 : (now - startTime) / 1000;

      const {
        mode: activeMode,
        stageView: targetView,
        accentHex: colorHex,
        provinces: provList,
        activeStorms: storms,
        advisoryProvinces
      } = stateRef.current;

      const target = VIEW_BOUNDS[targetView] || VIEW_BOUNDS.par;
      const lerpAmt = shouldReduceMotion ? 1 : 0.1;
      curBounds.lonMin += (target.lonMin - curBounds.lonMin) * lerpAmt;
      curBounds.lonMax += (target.lonMax - curBounds.lonMax) * lerpAmt;
      curBounds.latMin += (target.latMin - curBounds.latMin) * lerpAmt;
      curBounds.latMax += (target.latMax - curBounds.latMax) * lerpAmt;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, width, height);

      // 1. Graticule Lat/Lon Lines
      ctx.lineWidth = 0.75;
      ctx.strokeStyle = "rgba(148, 163, 184, 0.11)";
      for (let lon = 115; lon <= 135; lon += 5) {
        const [x] = projectCoord(lon, curBounds.latMin, curBounds, width, height);
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.stroke();
      }
      for (let lat = 5; lat <= 25; lat += 5) {
        const [, y] = projectCoord(curBounds.lonMin, lat, curBounds, width, height);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
      }

      // 2. Philippine Archipelago Provinces (real ph_provinces.json polygons)
      if (provList && provList.length > 0) {
        for (let p = 0; p < provList.length; p++) {
          const prov = provList[p];
          let fill = "rgba(15, 23, 42, 0.78)";
          let stroke = "rgba(148, 163, 184, 0.24)";

          if (activeMode === "weather-advisory" && advisoryProvinces) {
            const match = advisoryProvinces[prov.name];
            if (match) {
              fill = getRainfallFill(Number(match.rainfall_mm || match.rainfall || 0));
              stroke = "rgba(56, 189, 248, 0.42)";
            }
          } else if (activeMode === "risk-area" && HAZARD_HIGHLIGHT_PROVINCES.has(prov.name)) {
            const pulse = 0.25 + 0.16 * Math.sin(t * 2.6 + p * 0.2);
            fill = `rgba(244, 63, 94, ${pulse.toFixed(3)})`;
            stroke = "rgba(251, 113, 133, 0.65)";
          } else if (activeMode === "radar") {
            fill = "rgba(6, 30, 26, 0.72)";
            stroke = "rgba(16, 185, 129, 0.32)";
          } else if (activeMode === "earthquake" || activeMode === "volcanoes") {
            fill = "rgba(18, 18, 34, 0.78)";
            stroke = hexToRgba(colorHex, 0.26);
          }

          ctx.fillStyle = fill;
          ctx.strokeStyle = stroke;
          ctx.lineWidth = 0.85;

          ctx.beginPath();
          for (let r = 0; r < prov.rings.length; r++) {
            drawPolygonPath(ctx, prov.rings[r], curBounds, width, height);
          }
          ctx.fill();
          ctx.stroke();
        }
      }

      // 3. PAR Boundary Wireframe
      ctx.save();
      ctx.beginPath();
      for (let i = 0; i < PAR_POLYGON.length; i++) {
        const [lat, lon] = PAR_POLYGON[i];
        const [px, py] = projectCoord(lon, lat, curBounds, width, height);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.setLineDash([6, 6]);
      ctx.lineDashOffset = -t * 14;
      ctx.strokeStyle =
        activeMode === "cyclone" || activeMode === "tc-info"
          ? "rgba(251, 113, 133, 0.75)"
          : hexToRgba(colorHex, 0.48);
      ctx.lineWidth = activeMode === "cyclone" ? 1.8 : 1.25;
      ctx.stroke();
      ctx.restore();

      // 4. Mode-Specific Animated Meteorological / Geophysical Layers
      if (activeMode === "hero" || activeMode === "weather" || activeMode === "models") {
        // Atmospheric Wind Streamlines
        const particles = particlesRef.current;
        for (let i = 0; i < particles.length; i++) {
          const pt = particles[i];
          if (!shouldReduceMotion) {
            pt.u -= pt.speed * dt * (activeMode === "models" ? 1.35 : 0.85);
            pt.v += Math.sin(pt.u * Math.PI * 2 + pt.phase) * dt * 0.03;
            if (pt.u < -0.05) pt.u = 1.05;
            if (pt.v < 0) pt.v += 1;
            if (pt.v > 1) pt.v -= 1;
          }
          const x = pt.u * width;
          const y = pt.v * height;
          const dx = -pt.len;
          const dy = Math.sin(pt.u * 6 + pt.phase) * 3;
          const grad = ctx.createLinearGradient(x, y, x + dx, y + dy);
          grad.addColorStop(0, hexToRgba(colorHex, 0.65));
          grad.addColorStop(1, hexToRgba(colorHex, 0));
          ctx.strokeStyle = grad;
          ctx.lineWidth = activeMode === "models" ? 1.7 : 1.25;
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x + dx, y + dy);
          ctx.stroke();
        }

        if (activeMode === "models") {
          // Animated Isobar Arcs
          ctx.strokeStyle = "rgba(45, 212, 191, 0.25)";
          ctx.lineWidth = 1;
          for (let k = 0; k < 4; k++) {
            const shift = Math.sin(t * 0.7 + k) * 14;
            ctx.beginPath();
            ctx.moveTo(width * 0.1, height * (0.2 + k * 0.18) + shift);
            ctx.bezierCurveTo(
              width * 0.4,
              height * (0.1 + k * 0.16) - shift,
              width * 0.7,
              height * (0.3 + k * 0.15) + shift,
              width * 0.95,
              height * (0.22 + k * 0.18)
            );
            ctx.stroke();
          }
        }
      } else if (activeMode === "radar") {
        // Rotating Doppler Radar Sweep over Central Luzon / Archipelago
        const [rx, ry] = projectCoord(121.3, 13.6, curBounds, width, height);
        const maxR = Math.min(width, height) * 0.44;

        // Concentric range rings
        for (let r = 1; r <= 3; r++) {
          ctx.beginPath();
          ctx.arc(rx, ry, (maxR * r) / 3, 0, Math.PI * 2);
          ctx.strokeStyle = "rgba(16, 185, 129, 0.22)";
          ctx.lineWidth = 1;
          ctx.stroke();
        }

        // Sweep wedge
        const angle = (t * 1.4) % (Math.PI * 2);
        ctx.save();
        ctx.translate(rx, ry);
        ctx.rotate(angle);
        const sweepGrad = ctx.createRadialGradient(0, 0, 8, 0, 0, maxR);
        sweepGrad.addColorStop(0, "rgba(16, 185, 129, 0.45)");
        sweepGrad.addColorStop(1, "rgba(16, 185, 129, 0.03)");
        ctx.fillStyle = sweepGrad;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.arc(0, 0, maxR, -0.55, 0);
        ctx.closePath();
        ctx.fill();

        ctx.strokeStyle = "rgba(52, 211, 153, 0.85)";
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(maxR, 0);
        ctx.stroke();
        ctx.restore();

        // Simulated convective rain echo blobs
        const echoes = [
          [122.4, 14.4, 15, "rgba(250, 204, 21, 0.45)"],
          [123.7, 13.3, 18, "rgba(16, 185, 129, 0.48)"],
          [125.6, 8.9, 16, "rgba(56, 189, 248, 0.45)"],
          [120.7, 16.3, 12, "rgba(239, 68, 68, 0.42)"]
        ];
        for (let i = 0; i < echoes.length; i++) {
          const [elon, elat, er, eCol] = echoes[i];
          const [ex, ey] = projectCoord(elon, elat, curBounds, width, height);
          const pulseR = er + Math.sin(t * 2 + i) * 3;
          const eg = ctx.createRadialGradient(ex, ey, 1, ex, ey, pulseR);
          eg.addColorStop(0, eCol);
          eg.addColorStop(1, "rgba(0,0,0,0)");
          ctx.fillStyle = eg;
          ctx.beginPath();
          ctx.arc(ex, ey, pulseR, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (activeMode === "ai-forecast" || activeMode === "spaghetti") {
        // Ensemble / AI Forecast Trajectories entering PAR
        const tracks =
          activeMode === "ai-forecast"
            ? [
                {
                  pts: [
                    [134.5, 11.2],
                    [130.0, 12.6],
                    [125.5, 14.2],
                    [121.2, 16.1],
                    [117.4, 18.0]
                  ],
                  color: "#38bdf8",
                  width: 2.6,
                  label: "ECMWF AIFS"
                },
                {
                  pts: [
                    [134.5, 11.2],
                    [130.2, 12.1],
                    [126.0, 13.4],
                    [122.1, 15.0],
                    [118.5, 16.9]
                  ],
                  color: "#818cf8",
                  width: 2.0,
                  label: "AI-GFS"
                }
              ]
            : Array.from({ length: 12 }, (_, idx) => {
                const spread = (idx - 5.5) * 0.55;
                const colors = ["#818cf8", "#38bdf8", "#fb7185", "#10b981"];
                return {
                  pts: [
                    [134.2, 11.5],
                    [129.8, 12.5 + spread * 0.25],
                    [125.6, 14.0 + spread * 0.55],
                    [121.5, 15.8 + spread * 0.9],
                    [117.5, 17.5 + spread * 1.2]
                  ],
                  color: colors[idx % colors.length],
                  width: idx === 5 ? 2.4 : 1.2
                };
              });

        // Confidence Cone for AI Forecast
        if (activeMode === "ai-forecast") {
          const upper = [
            [134.5, 11.2],
            [129.5, 13.7],
            [124.8, 15.8],
            [120.5, 18.2],
            [116.5, 20.4]
          ];
          const lower = [
            [118.9, 15.2],
            [122.7, 13.3],
            [126.8, 11.8],
            [130.5, 11.0],
            [134.5, 11.2]
          ];
          ctx.beginPath();
          [...upper, ...lower].forEach(([lon, lat], idx) => {
            const [cx, cy] = projectCoord(lon, lat, curBounds, width, height);
            if (idx === 0) ctx.moveTo(cx, cy);
            else ctx.lineTo(cx, cy);
          });
          ctx.closePath();
          const coneGrad = ctx.createLinearGradient(width * 0.85, height * 0.6, width * 0.2, height * 0.25);
          coneGrad.addColorStop(0, "rgba(56, 189, 248, 0.22)");
          coneGrad.addColorStop(1, "rgba(99, 102, 241, 0.05)");
          ctx.fillStyle = coneGrad;
          ctx.fill();
        }

        const prog = shouldReduceMotion ? 1 : ((t * 0.28) % 1.25);
        for (let i = 0; i < tracks.length; i++) {
          ctx.strokeStyle = tracks[i].color;
          ctx.lineWidth = tracks[i].width;
          ctx.globalAlpha = activeMode === "spaghetti" ? 0.72 : 0.92;
          drawCubicTrack(ctx, tracks[i].pts, curBounds, width, height, prog);
        }
        ctx.globalAlpha = 1;
      } else if (activeMode === "earthquake") {
        // Seismic shockwaves along Philippine trenches
        for (let i = 0; i < SEISMIC_ZONES.length; i++) {
          const z = SEISMIC_ZONES[i];
          const [zx, zy] = projectCoord(z.lon, z.lat, curBounds, width, height);
          const wave = ((t * 0.65 + i * 0.24) % 1);
          const radius = 8 + wave * 42;
          ctx.beginPath();
          ctx.arc(zx, zy, radius, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(167, 139, 250, ${(1 - wave) * 0.75})`;
          ctx.lineWidth = 1.6;
          ctx.stroke();

          ctx.beginPath();
          ctx.arc(zx, zy, 3.2, 0, Math.PI * 2);
          ctx.fillStyle = "#c4b5fd";
          ctx.fill();
        }

        // Bottom live seismogram waveform strip
        ctx.beginPath();
        const baseY = height - 28;
        for (let x = 16; x < width - 16; x += 3) {
          const norm = (x - 16) / (width - 32);
          const envelope = Math.exp(-Math.pow((norm - ((t * 0.22) % 1)) * 9, 2));
          const amp = (Math.sin(x * 0.45 + t * 14) * 14 + Math.cos(x * 0.9) * 5) * envelope;
          const py = baseY + amp + Math.sin(x * 0.1 + t * 2) * 1.2;
          if (x === 16) ctx.moveTo(x, py);
          else ctx.lineTo(x, py);
        }
        ctx.strokeStyle = "rgba(167, 139, 250, 0.8)";
        ctx.lineWidth = 1.5;
        ctx.stroke();
      } else if (activeMode === "volcanoes") {
        for (let i = 0; i < VOLCANO_SITES.length; i++) {
          const v = VOLCANO_SITES[i];
          const [vx, vy] = projectCoord(v.lon, v.lat, curBounds, width, height);
          const pulse = (t * 0.8 + i * 0.3) % 1;
          const grad = ctx.createRadialGradient(vx, vy, 2, vx, vy, 24);
          grad.addColorStop(0, "rgba(251, 146, 60, 0.85)");
          grad.addColorStop(1, "rgba(251, 146, 60, 0)");
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(vx, vy, 24, 0, Math.PI * 2);
          ctx.fill();

          ctx.beginPath();
          ctx.arc(vx, vy, 6 + pulse * 18, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(251, 146, 60, ${(1 - pulse) * 0.7})`;
          ctx.lineWidth = 1.4;
          ctx.stroke();
        }
      } else if (activeMode === "synoptic") {
        // Thermal gradient & city arcs
        const sunGrad = ctx.createLinearGradient(0, 0, width, height);
        sunGrad.addColorStop(0, "rgba(34, 211, 238, 0.10)");
        sunGrad.addColorStop(0.5, "rgba(251, 146, 60, 0.08)");
        sunGrad.addColorStop(1, "rgba(244, 63, 94, 0.10)");
        ctx.fillStyle = sunGrad;
        ctx.fillRect(0, 0, width, height);

        for (let i = 0; i < KEY_CITIES.length - 1; i++) {
          const [x1, y1] = projectCoord(KEY_CITIES[i].lon, KEY_CITIES[i].lat, curBounds, width, height);
          const [x2, y2] = projectCoord(
            KEY_CITIES[i + 1].lon,
            KEY_CITIES[i + 1].lat,
            curBounds,
            width,
            height
          );
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.strokeStyle = "rgba(34, 211, 238, 0.35)";
          ctx.setLineDash([3, 4]);
          ctx.lineDashOffset = -t * 16;
          ctx.stroke();
          ctx.setLineDash([]);
        }
      } else if (activeMode === "weather-advisory") {
        // Drifting rainband particles over Luzon/Visayas/Mindanao
        const particles = particlesRef.current;
        for (let i = 0; i < particles.length; i++) {
          const pt = particles[i];
          if (!shouldReduceMotion) {
            pt.u -= pt.speed * dt * 0.45;
            pt.v += pt.speed * dt * 0.35;
            if (pt.u < 0) pt.u += 1;
            if (pt.v > 1) pt.v -= 1;
          }
          const x = pt.u * width;
          const y = pt.v * height;
          ctx.strokeStyle = "rgba(125, 211, 252, 0.42)";
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x - 5, y + 8);
          ctx.stroke();
        }
      } else if (activeMode === "outlook") {
        // Extended Genesis Lobe envelopes in Philippine Sea & West Philippine Sea
        const lobes = [
          { lon: 130.5, lat: 11.0, rx: 46, ry: 32, col: "245, 158, 11" },
          { lon: 117.5, lat: 13.8, rx: 32, ry: 24, col: "56, 189, 248" }
        ];
        for (let i = 0; i < lobes.length; i++) {
          const lb = lobes[i];
          const [lx, ly] = projectCoord(lb.lon, lb.lat, curBounds, width, height);
          const scale = 1 + Math.sin(t * 2 + i) * 0.08;
          ctx.save();
          ctx.translate(lx, ly);
          ctx.rotate(t * 0.25 * (i === 0 ? 1 : -1));
          ctx.beginPath();
          ctx.ellipse(0, 0, lb.rx * scale, lb.ry * scale, 0, 0, Math.PI * 2);
          ctx.fillStyle = `rgba(${lb.col}, 0.14)`;
          ctx.fill();
          ctx.setLineDash([4, 4]);
          ctx.strokeStyle = `rgba(${lb.col}, 0.72)`;
          ctx.lineWidth = 1.5;
          ctx.stroke();
          ctx.restore();
        }
      } else if (activeMode === "enso") {
        // Zonal SST Anomaly Wave across Pacific Grid
        for (let band = 0; band < 6; band++) {
          ctx.beginPath();
          const baseY = height * (0.34 + band * 0.09);
          for (let x = 0; x <= width; x += 8) {
            const y = baseY + Math.sin(x * 0.018 - t * 2.1 + band * 0.7) * 10;
            if (x === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.strokeStyle =
            band % 2 === 0 ? "rgba(192, 132, 252, 0.52)" : "rgba(56, 189, 248, 0.35)";
          ctx.lineWidth = 2;
          ctx.stroke();
        }
      } else if (activeMode === "risk-area") {
        // Coastal Surge Pulse Waves from East
        for (let i = 0; i < 4; i++) {
          const [sx, sy] = projectCoord(125.0, 9.0 + i * 2.8, curBounds, width, height);
          const p = (t * 0.7 + i * 0.25) % 1;
          ctx.beginPath();
          ctx.arc(sx, sy, 10 + p * 34, Math.PI * 0.6, Math.PI * 1.4);
          ctx.strokeStyle = `rgba(251, 113, 133, ${(1 - p) * 0.8})`;
          ctx.lineWidth = 2;
          ctx.stroke();
        }
      }

      // 5. Live Active WPAC Cyclones OR Cyclone Standby Reticle
      if (storms && storms.length > 0) {
        for (let i = 0; i < storms.length; i++) {
          const storm = storms[i];
          const [sx, sy] = projectCoord(storm.longitude, storm.latitude, curBounds, width, height);
          const inPar = isInsidePar(storm.latitude, storm.longitude);
          const stormCol = inPar ? "244, 63, 94" : "245, 158, 11";

          // Expanding pressure wave
          const pulse = (t * 0.75 + i * 0.35) % 1;
          ctx.beginPath();
          ctx.arc(sx, sy, 10 + pulse * 36, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(${stormCol}, ${(1 - pulse) * 0.75})`;
          ctx.lineWidth = 1.6;
          ctx.stroke();

          // Rotating vortex spiral arms
          ctx.save();
          ctx.translate(sx, sy);
          ctx.rotate(-t * 2.4);
          ctx.strokeStyle = `rgba(${stormCol}, 0.9)`;
          ctx.lineWidth = 2;
          for (let arm = 0; arm < 2; arm++) {
            ctx.rotate(Math.PI);
            ctx.beginPath();
            ctx.arc(5, 0, 9, 0, Math.PI * 0.85);
            ctx.stroke();
          }
          ctx.restore();

          // Eye core
          ctx.beginPath();
          ctx.arc(sx, sy, 4, 0, Math.PI * 2);
          ctx.fillStyle = inPar ? "#fb7185" : "#fbbf24";
          ctx.fill();
        }
      } else if (activeMode === "cyclone" || activeMode === "tc-info") {
        // Basin Clear PAR Scanning Reticle
        const [cx, cy] = projectCoord(125.0, 14.5, curBounds, width, height);
        for (let r = 1; r <= 3; r++) {
          const pulse = ((t * 0.4 + r * 0.33) % 1);
          ctx.beginPath();
          ctx.arc(cx, cy, 18 + pulse * 58, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(251, 113, 133, ${(1 - pulse) * 0.45})`;
          ctx.lineWidth = 1.25;
          ctx.stroke();
        }
      }

      ctx.restore();

      if (!shouldReduceMotion) {
        rafId = requestAnimationFrame(renderFrame);
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === "hidden") {
        cancelAnimationFrame(rafId);
      } else if (isVisible && !shouldReduceMotion) {
        lastTime = performance.now();
        rafId = requestAnimationFrame(renderFrame);
      }
    };

    staticRedrawRef.current = () => {
      if (isVisible) renderFrame(performance.now());
    };

    document.addEventListener("visibilitychange", handleVisibility);

    if (isVisible) {
      rafId = requestAnimationFrame(renderFrame);
    }

    return () => {
      staticRedrawRef.current = null;
      cancelAnimationFrame(rafId);
      ro?.disconnect();
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [isVisible, shouldReduceMotion]);

  useEffect(() => {
    if (shouldReduceMotion && staticRedrawRef.current) {
      staticRedrawRef.current();
    }
  }, [shouldReduceMotion, mode, stageView, accentHex, provinces, activeStorms, advisoryData]);

  // Projected elevated HTML pins for Plane 2 (translateZ 48px)
  const targetBounds = VIEW_BOUNDS[stageView] || VIEW_BOUNDS.par;

  const projectedMarkers = useMemo(() => {
    const markers = [];

    // Always project active storms if present
    activeStorms.forEach((storm) => {
      const [xPct, yPct] = projectCoord(storm.longitude, storm.latitude, targetBounds, 100, 100);
      if (xPct < -5 || xPct > 105 || yPct < -5 || yPct > 105) return;
      const inPar = isInsidePar(storm.latitude, storm.longitude);
      const { displayName } = getStormDisplayName(
        storm.storm_name,
        storm.cyclone_nature,
        inPar,
        storm.atcf_id || storm.long_atcf_id
      );
      markers.push({
        id: `storm-${storm.long_atcf_id || storm.atcf_id}`,
        xPct,
        yPct,
        title: displayName,
        sub: inPar ? "Inside PAR" : "Outside PAR",
        tone: inPar ? "rose" : "amber",
        priority: true
      });
    });

    if (mode === "radar") {
      RADAR_STATIONS.forEach((s) => {
        const [xPct, yPct] = projectCoord(s.lon, s.lat, targetBounds, 100, 100);
        markers.push({
          id: `rad-${s.name}`,
          xPct,
          yPct,
          title: s.name,
          sub: "Doppler",
          tone: "emerald",
          hideOnMobile: s.name === "Tagaytay"
        });
      });
    } else if (mode === "volcanoes") {
      VOLCANO_SITES.forEach((v) => {
        const [xPct, yPct] = projectCoord(v.lon, v.lat, targetBounds, 100, 100);
        markers.push({
          id: `vol-${v.name}`,
          xPct,
          yPct,
          title: v.name,
          sub: "PHIVOLCS",
          tone: "orange",
          hideOnMobile: v.name === "Bulusan"
        });
      });
    } else if (mode === "synoptic" || mode === "weather") {
      KEY_CITIES.forEach((c) => {
        const [xPct, yPct] = projectCoord(c.lon, c.lat, targetBounds, 100, 100);
        markers.push({
          id: `city-${c.name}`,
          xPct,
          yPct,
          title: c.name,
          sub: c.tag,
          tone: "cyan",
          hideOnMobile: c.name === "Tuguegarao"
        });
      });
    }

    return markers;
  }, [activeStorms, mode, targetBounds]);

  const toneClasses = {
    rose: "border-rose-400/60 bg-rose-950/85 text-rose-200",
    amber: "border-amber-400/60 bg-amber-950/85 text-amber-200",
    emerald: "border-emerald-400/50 bg-slate-950/85 text-emerald-300",
    orange: "border-orange-400/50 bg-slate-950/85 text-orange-300",
    cyan: "border-cyan-400/50 bg-slate-950/85 text-cyan-200"
  };

  return (
    <div
      ref={containerRef}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      className={`relative w-full select-none ${className}`}
      style={{ perspective: "1200px" }}
    >
      {/* 3D Tilted Spatial Plane */}
      <motion.div
        style={{
          transformStyle: "preserve-3d",
          rotateX: shouldReduceMotion ? 0 : rotateX,
          rotateY: shouldReduceMotion ? 0 : rotateY
        }}
        animate={
          !shouldReduceMotion && isTouchDevice
            ? {
                rotateY: [-2.5, 2.5, -2.5],
                rotateX: [baseTiltX - 1.5, baseTiltX + 1.5, baseTiltX - 1.5]
              }
            : undefined
        }
        transition={
          !shouldReduceMotion && isTouchDevice
            ? { duration: 10, repeat: Infinity, ease: "easeInOut" }
            : undefined
        }
        className="relative w-full h-full"
      >
        {/* PLANE 0: Deep Atmospheric Base Shadow & Ambient Grid Glow */}
        <div
          className="absolute inset-0 pointer-events-none"
          style={{ transform: "translateZ(-24px)" }}
        >
          <div
            className="w-full h-full opacity-60 transition-colors duration-700"
            style={{
              background: `radial-gradient(ellipse at 55% 50%, ${hexToRgba(
                accentHex,
                0.14
              )} 0%, rgba(2, 6, 23, 0) 70%)`
            }}
          />
        </div>

        {/* PLANE 1: Live Animated Meteorological Canvas */}
        <div
          className="absolute inset-0"
          style={{ transform: "translateZ(18px)" }}
        >
          <canvas
            ref={canvasRef}
            aria-label="Interactive 3D Philippine Area of Responsibility tactical map"
            className="w-full h-full block"
          />

          {/* Subtle Corner Instrument Reticles (non-card framing) */}
          <span className="pointer-events-none absolute top-2 left-2 w-3 h-3 border-t border-l border-white/25" />
          <span className="pointer-events-none absolute top-2 right-2 w-3 h-3 border-t border-r border-white/25" />
          <span className="pointer-events-none absolute bottom-2 left-2 w-3 h-3 border-b border-l border-white/25" />
          <span className="pointer-events-none absolute bottom-2 right-2 w-3 h-3 border-b border-r border-white/25" />
        </div>

        {/* PLANE 2: Elevated Floating Spatial Telemetry Markers */}
        <div
          className="absolute inset-0 pointer-events-none"
          style={{ transform: "translateZ(48px)" }}
        >
          {projectedMarkers.map((m) => {
            const clampedX = Math.max(10, Math.min(90, m.xPct));
            const flipBelow = m.yPct < 22;
            return (
              <motion.div
                key={m.id}
                initial={{ opacity: 0, scale: 0.85 }}
                animate={{
                  opacity: 1,
                  scale: 1,
                  left: `${clampedX}%`,
                  top: `${m.yPct}%`
                }}
                transition={{ type: "spring", stiffness: 120, damping: 20 }}
                className={`absolute -translate-x-1/2 ${
                  flipBelow ? "translate-y-2 pt-1.5" : "-translate-y-full pb-1.5"
                } ${m.hideOnMobile ? "hidden sm:block" : ""}`}
              >
                {flipBelow && <div className="mx-auto w-px h-2 bg-white/40" />}
                <div
                  className={`px-2 py-0.5 rounded border backdrop-blur-md text-[10px] font-mono leading-tight whitespace-nowrap shadow-lg ${
                    toneClasses[m.tone] || toneClasses.cyan
                  }`}
                >
                  <div className="font-semibold tracking-tight">{m.title}</div>
                  <div className="text-[9px] opacity-80">{m.sub}</div>
                </div>
                {!flipBelow && <div className="mx-auto w-px h-2 bg-white/40" />}
              </motion.div>
            );
          })}
        </div>

        {/* PLANE 3: Floating HUD Status Readout */}
        <div
          className="absolute inset-x-3 sm:inset-x-4 top-3 flex items-center justify-between gap-2 pointer-events-none"
          style={{ transform: "translateZ(64px)" }}
        >
          <div className="inline-flex items-center gap-2 px-2.5 py-1 bg-slate-950/75 border border-white/15 backdrop-blur-md text-[10px] font-mono tracking-wider uppercase text-slate-200">
            <span
              className="w-1.5 h-1.5 rounded-full animate-pulse"
              style={{ backgroundColor: accentHex }}
            />
            <span className="truncate max-w-[200px] sm:max-w-none">{telemetryCode}</span>
          </div>

          <div className="hidden sm:block px-2 py-1 bg-slate-950/65 border border-white/10 backdrop-blur-md text-[10px] font-mono text-slate-400">
            {targetBounds.label}
          </div>
        </div>

        {/* Bottom HUD Telemetry Caption */}
        {stageHint && (
          <div
            className="absolute inset-x-3 sm:inset-x-4 bottom-3 flex items-center justify-between gap-3 pointer-events-none"
            style={{ transform: "translateZ(56px)" }}
          >
            <p
              className="text-[11px] font-mono text-slate-300/90 bg-slate-950/75 border-l-2 pl-2.5 pr-2 py-1 backdrop-blur-md truncate"
              style={{ borderColor: accentHex }}
            >
              {stageHint}
            </p>
          </div>
        )}
      </motion.div>
    </div>
  );
};

export default ParTacticalStage;
