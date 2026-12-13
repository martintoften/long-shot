import { useCallback, useEffect, useImperativeHandle, useRef, type Ref } from "react";
import Globe, { type GlobeInstance } from "globe.gl";
import * as THREE from "three";
import type { LatLng } from "@maptap/shared";
import { COLORS, heatColor } from "../theme/heat.ts";
import { globeBorders, type BorderStats } from "./borders.ts";
import { detailTiles, type TileStats } from "./detailTiles.ts";
import { useHoldToSelect } from "./useHoldToSelect.ts";
import "./globe.css";

export interface HeatPoint {
  lat: number;
  lng: number;
  /** 0 is weak (Coral), 1 is strong (Reef). */
  value: number;
  label: string;
}

export interface GlobeResult {
  truth: LatLng;
  guess: LatLng;
}

export interface GlobeHandle {
  /** `altitude: "fit"` pulls back until the whole globe fits the screen, as at the start. */
  flyTo(p: LatLng, opts?: { altitude?: number | "fit"; ms?: number }): void;
  /** The player's pending guess. A hold on the globe also sets it before calling onSelect. */
  setPin(p: LatLng | null): void;
  /** Truth marker, guess marker and an arc between them. The pending pin is hidden while a result is shown. */
  showResult(r: GlobeResult | null): void;
  showHeat(points: HeatPoint[] | null): void;
}

export interface GlobeViewProps {
  ref: Ref<GlobeHandle>;
  selectionEnabled: boolean;
  holdMs?: number;
  onSelect?: (p: LatLng) => void;
  /** Turn slowly on its own, for the welcome screen. Off under reduced motion. */
  spin?: boolean;
  /** Swap in the 8K texture once the 4K one shows, on a fine pointer with a GPU that takes it. Welcome stays on 4K. */
  sharp?: boolean;
}

export interface MapTapTestSeam {
  /** Viewport (client) px of a globe point, or null when it is on the far side. */
  latLngToScreen(lat: number, lng: number): { x: number; y: number } | null;
  getPin(): LatLng | null;
  /** The camera's point of view. Altitude is in globe radii above the surface. */
  view(): LatLng & { altitude: number };
  /** Moves the camera at once. The orbit controls clamp the altitude to the zoom limits on the next frame. */
  setView(v: LatLng & { altitude: number }): void;
  /** What the detail tile layer wants, holds and has fetched. */
  tiles(): TileStats;
  /** Which border levels are loaded and how strongly each is drawn at the current zoom. */
  borders(): BorderStats;
  ready: boolean;
}

declare global {
  interface Window {
    __maptap?: MapTapTestSeam;
  }
}

/** Everything drawn on the globe surface is one HTML marker list, so markers keep a constant screen size. */
type Marker = LatLng & ({ kind: "pin" | "guess" | "truth" } | { kind: "heat"; value: number; label: string });

interface Overlay {
  pin: LatLng | null;
  result: GlobeResult | null;
  heat: HeatPoint[] | null;
}

const TEXTURE_8K = "/textures/earth-blue-marble-8k.webp";
const TEXTURE_4K = "/textures/earth-blue-marble-4k.webp";
/**
 * Closest zoom, in globe radii above the surface: about 400 m per CSS px, where the detail tiles' 460 m pixels are
 * just short of magnified. A thumb's 40 px then spans about 17 km, inside the 25 km a guess needs for full points.
 */
const MIN_ALTITUDE = 0.06;
/** Share of a portrait screen's width that the whole globe spans at the fit altitude. */
const PORTRAIT_FILL = 0.96;
const DEFAULT_FLY_MS = 1000;
const INITIAL_VIEW: LatLng = { lat: 30, lng: 12 };
const ARC_DRAW_MS = 700;
const FRAME_MS = 1200;
const HOLD_TICKS = Array.from({ length: 24 }, (_, i) => i);

const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

export function GlobeView({ ref, selectionEnabled, holdMs = 450, onSelect, spin = false, sharp = false }: GlobeViewProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const mountRef = useRef<HTMLDivElement>(null);
  const globeRef = useRef<GlobeInstance | null>(null);
  const overlay = useRef<Overlay>({ pin: null, result: null, heat: null });
  const aspect = useRef(1);
  const arcFrame = useRef(0);
  const sharpRef = useRef(sharp);
  /** Set once the first texture shows. Swaps to 8K at most once, when `sharp` asks for it. */
  const sharpen = useRef(() => {});

  const paint = useCallback(() => {
    const globe = globeRef.current;
    if (!globe) return;
    const { pin, result, heat } = overlay.current;
    const markers: Marker[] = (heat ?? []).map((h) => ({ kind: "heat" as const, ...h }));
    if (result) markers.push({ kind: "guess", ...result.guess }, { kind: "truth", ...result.truth });
    else if (pin) markers.push({ kind: "pin", ...pin });
    globe
      .htmlElementsData(markers)
      .arcsData(result ? [result] : []);
  }, []);

  useEffect(() => {
    const mount = mountRef.current!;
    const root = rootRef.current!;
    const globe = new Globe(mount, {
      animateIn: false,
      // The stencil lets each border line paint a pixel once, so see-through lines have no beads at their joints.
      rendererConfig: { antialias: true, powerPreference: "high-performance", stencil: true },
    });
    globeRef.current = globe;

    const renderer = globe.renderer();
    const canSharpen = !matchMedia("(pointer: coarse)").matches && renderer.capabilities.maxTextureSize >= 8192;

    globe
      // Transparent, so the page's deep water shows through behind the stars.
      .backgroundColor("rgba(0, 0, 0, 0)")
      .globeImageUrl(TEXTURE_4K)
      // A facet every degree, so a pick on the sphere lands within about 100 m of the imagery drawn over it.
      .globeCurvatureResolution(1)
      .showGraticules(false)
      .showAtmosphere(true)
      .atmosphereColor("#7cc0ff")
      .atmosphereAltitude(0.2)
      .htmlTransitionDuration(0)
      .htmlElement((d) => markerElement(d as Marker))
      .arcStartLat((d) => (d as GlobeResult).guess.lat)
      .arcStartLng((d) => (d as GlobeResult).guess.lng)
      .arcEndLat((d) => (d as GlobeResult).truth.lat)
      .arcEndLng((d) => (d as GlobeResult).truth.lng)
      .arcColor(() => [COLORS.signal, "#ffffff"])
      .arcStroke(0.22)
      .arcAltitudeAutoScale(0.35)
      // One dash as long as the arc. showResult grows it from the guess to the truth.
      .arcDashLength(1)
      .arcDashGap(2)
      .arcDashInitialGap(0)
      .arcDashAnimateTime(0)
      .arcsTransitionDuration(0)
      // No hover raycasting each frame: nothing on the globe uses globe.gl's hover or click events.
      .enablePointerInteraction(false)
      .pointOfView({ ...INITIAL_VIEW, altitude: 2.5 });

    // Matte: a specular highlight on imagery reads as a bright smear over land.
    (globe.globeMaterial() as THREE.MeshPhongMaterial).specular = new THREE.Color(0x000000);

    const stars = starfield(globe.getGlobeRadius());
    globe.scene().add(stars);

    // A soft key light that rides with the camera, up and to the left, so the side facing the player
    // is always lit and the limb falls off gently instead of a fixed light washing out one pole.
    const keyLight = new THREE.DirectionalLight(0xffffff, 1.9);
    globe.lights([new THREE.AmbientLight(0xffffff, 1.6), keyLight]);
    const camera = globe.camera();
    const placeLight = () => {
      camera.updateMatrixWorld();
      keyLight.position.set(-0.5, 0.6, 1).applyMatrix4(camera.matrixWorld);
    };

    let baseWidth = 4096;
    const tiles = detailTiles({
      radius: globe.getGlobeRadius(),
      camera: camera as THREE.PerspectiveCamera,
      size: () => ({ width: root.clientWidth, height: root.clientHeight }),
      baseWidth: () => baseWidth,
    });
    globe.scene().add(tiles.object);

    const borders = globeBorders({ radius: globe.getGlobeRadius() });
    const scene = globe.scene();
    scene.add(borders.object);
    // Right before each render, when the camera's matrices and the canvas size are final. Returns at once unless the
    // camera or the size moved since the last frame.
    scene.onBeforeRender = (r, _scene, cam) => borders.update(r, cam as THREE.PerspectiveCamera);

    const controls = globe.controls();
    controls.addEventListener("change", placeLight);
    controls.addEventListener("change", tiles.cameraMoved);
    controls.dampingFactor = 0.08;
    controls.minDistance = globe.getGlobeRadius() * (1 + MIN_ALTITUDE);

    let fitted = false;
    const resize = () => {
      const { width, height } = root.getBoundingClientRect();
      if (!width || !height) return;
      globe.width(width).height(height);
      aspect.current = width / height;
      const fit = fitAltitude(aspect.current);
      controls.maxDistance = globe.getGlobeRadius() * (1 + Math.max(4, fit * 1.2));
      if (!fitted) {
        fitted = true;
        globe.pointOfView({ ...INITIAL_VIEW, altitude: fit });
        placeLight();
      }
      tiles.cameraMoved();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(root);
    resize();

    const seam: MapTapTestSeam | null = import.meta.env.PROD
      ? null
      : {
          ready: false,
          getPin: () => overlay.current.pin,
          view: () => globe.pointOfView(),
          setView: (v) => globe.pointOfView(v),
          tiles: () => tiles.stats(),
          borders: () => borders.stats(),
          latLngToScreen: (lat, lng) => {
            const p = globe.getCoords(lat, lng, 0);
            const cam = globe.camera().position;
            const facing = (cam.x - p.x) * p.x + (cam.y - p.y) * p.y + (cam.z - p.z) * p.z;
            if (facing <= 0) return null;
            const s = globe.getScreenCoords(lat, lng, 0);
            const r = root.getBoundingClientRect();
            return { x: r.left + s.x, y: r.top + s.y };
          },
        };
    if (seam) window.__maptap = seam;

    globe.onGlobeReady(() => {
      // Only after the 4K texture shows: a later 4K load must never land on top of the 8K one.
      let sharpened = false;
      sharpen.current = () => {
        if (!sharpRef.current || !canSharpen || sharpened) return;
        sharpened = true;
        baseWidth = 8192;
        globe.globeImageUrl(TEXTURE_8K);
      };
      sharpen.current();
      requestAnimationFrame(() => {
        root.dataset.ready = "true";
        if (seam) seam.ready = true;
      });
    });
    paint();

    return () => {
      cancelAnimationFrame(arcFrame.current);
      sharpen.current = () => {};
      observer.disconnect();
      if (seam && window.__maptap === seam) delete window.__maptap;
      scene.onBeforeRender = () => {};
      scene.remove(stars, tiles.object, borders.object);
      tiles.dispose();
      borders.dispose();
      stars.geometry.dispose();
      (stars.material as THREE.Material).dispose();
      globe._destructor();
      renderer.dispose();
      renderer.forceContextLoss();
      globeRef.current = null;
    };
  }, [paint]);

  // Measure now rather than trust the last resize: the page may have just grown or shrunk the globe area for a sheet.
  const liveAspect = useCallback(() => {
    const { width, height } = rootRef.current!.getBoundingClientRect();
    return width / height || aspect.current;
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      flyTo(p, opts) {
        const globe = globeRef.current;
        if (!globe) return;
        const altitude = opts?.altitude === "fit" ? fitAltitude(liveAspect()) : (opts?.altitude ?? globe.pointOfView().altitude);
        globe.pointOfView({ lat: p.lat, lng: p.lng, altitude }, reducedMotion() ? 0 : (opts?.ms ?? DEFAULT_FLY_MS));
      },
      setPin(p) {
        overlay.current.pin = p;
        paint();
      },
      showResult(r) {
        const globe = globeRef.current;
        cancelAnimationFrame(arcFrame.current);
        overlay.current.result = r;
        if (!globe || !r) return paint();
        // The reveal: the camera swings to fit both points while the arc draws from the guess to the truth.
        const still = reducedMotion();
        const drawTo = (t: number) => globe.arcDashLength(t).arcDashInitialGap(1 - t);
        drawTo(still ? 1 : 0);
        paint();
        globe.pointOfView(framing(r.guess, r.truth, liveAspect()), still ? 0 : FRAME_MS);
        if (still) return;
        const start = performance.now();
        const step = (now: number) => {
          const t = Math.min(1, (now - start) / ARC_DRAW_MS);
          drawTo(1 - (1 - t) ** 2);
          if (t < 1) arcFrame.current = requestAnimationFrame(step);
        };
        arcFrame.current = requestAnimationFrame(step);
      },
      showHeat(points) {
        overlay.current.heat = points;
        paint();
      },
    }),
    [paint, liveAspect],
  );

  const pick = useCallback((x: number, y: number) => globeRef.current?.toGlobeCoords(x, y) ?? null, []);
  const onHold = useCallback(
    (p: LatLng) => {
      overlay.current.pin = p;
      paint();
      onSelect?.(p);
    },
    [paint, onSelect],
  );
  const onCameraMove = useCallback((listener: (shiftPx: number) => void) => {
    const globe = globeRef.current;
    // Held here, not read per event: React clears the ref before this subscription's cleanup runs on unmount.
    const root = rootRef.current;
    if (!globe || !root) return () => {};
    const camera = globe.camera();
    const controls = globe.controls();
    const last = camera.position.clone();
    const onChange = () => {
      const shift = screenShift(last, camera.position, globe.getGlobeRadius(), root.clientHeight);
      last.copy(camera.position);
      listener(shift);
    };
    controls.addEventListener("change", onChange);
    return () => controls.removeEventListener("change", onChange);
  }, []);
  const ring = useHoldToSelect({ target: rootRef, enabled: selectionEnabled, holdMs, pick, onHold, onCameraMove });

  useEffect(() => {
    sharpRef.current = sharp;
    sharpen.current();
  }, [sharp]);

  useEffect(() => {
    const controls = globeRef.current?.controls();
    if (!controls) return;
    controls.autoRotate = spin && !reducedMotion();
    controls.autoRotateSpeed = 0.35;
  }, [spin]);

  return (
    <div ref={rootRef} className="globe-root">
      <div ref={mountRef} className="globe-mount" />
      {ring && (
        <svg
          key={ring.id}
          className="hold-ring"
          data-done={ring.done ? "" : undefined}
          style={{ left: ring.x, top: ring.y, ["--hold-ms" as string]: `${holdMs}ms` }}
          viewBox="-36 -36 72 72"
          aria-hidden
        >
          {/* A compass: 24 ticks that light clockwise from north over the hold. Reduced motion shows a still ring. */}
          <circle className="hold-ring-still" r="27" />
          {HOLD_TICKS.map((i) => (
            <line
              key={i}
              className="hold-tick"
              y1={-31}
              y2={i % 6 === 0 ? -20 : -23}
              transform={`rotate(${i * 15})`}
              style={{ ["--i" as string]: i }}
            />
          ))}
        </svg>
      )}
      <div className="globe-credit">Imagery: NASA Blue Marble, NASA GIBS</div>
    </div>
  );
}

/**
 * Roughly how far the picture moved on screen, in CSS px, when the camera went from `a` to `b` (both orbiting the
 * globe center): the turn of the ground under the screen center, plus the zoom's push at the screen edge.
 */
function screenShift(a: THREE.Vector3, b: THREE.Vector3, radius: number, heightPx: number): number {
  const altitude = b.length() - radius;
  const groundPerPx = (2 * altitude * Math.tan((25 * Math.PI) / 180)) / heightPx;
  const turn = (a.angleTo(b) * radius) / groundPerPx;
  const zoom = (Math.abs(a.length() - b.length()) / altitude) * (heightPx / 2);
  return turn + zoom;
}

/** Half of the camera's field of view along the shorter screen side, in radians. */
function narrowHalfFov(aspect: number): number {
  const halfV = (25 * Math.PI) / 180; // globe.gl camera fov is 50 degrees vertical
  return Math.min(halfV, Math.atan(Math.tan(halfV) * aspect));
}

/**
 * Altitude (in globe radii above the surface) at which the whole globe fits the shorter screen side.
 * On a portrait phone the width is what limits how precisely a thumb can place a pin, so the limb sits just inside
 * the screen edges there. Wider screens keep a margin of space around the globe.
 */
function fitAltitude(aspect: number): number {
  const half = narrowHalfFov(aspect);
  const limb = aspect < 1 ? Math.atan(PORTRAIT_FILL * Math.tan(half)) : half * 0.82;
  return 1 / Math.sin(limb) - 1;
}

/** Point of view centered between two points, far enough out that both sit well inside the screen. */
function framing(a: LatLng, b: LatLng, aspect: number): LatLng & { altitude: number } {
  const va = unit(a);
  const vb = unit(b);
  const sum = va.clone().add(vb);
  const mid = sum.lengthSq() < 1e-6 ? a : toLatLng(sum.normalize());
  // Each point is `half` radians of arc from the center. Keep at least a few degrees of context around them.
  const half = Math.max(va.angleTo(vb) / 2, (10 * Math.PI) / 180);
  const altitude = Math.cos(half) + Math.sin(half) / Math.tan(narrowHalfFov(aspect) * 0.65) - 1;
  return { ...mid, altitude: Math.min(fitAltitude(aspect), Math.max(MIN_ALTITUDE, altitude)) };
}

function unit({ lat, lng }: LatLng): THREE.Vector3 {
  const phi = (lat * Math.PI) / 180;
  const lambda = (lng * Math.PI) / 180;
  return new THREE.Vector3(Math.cos(phi) * Math.cos(lambda), Math.cos(phi) * Math.sin(lambda), Math.sin(phi));
}

function toLatLng(v: THREE.Vector3): LatLng {
  return { lat: (Math.asin(v.z) * 180) / Math.PI, lng: (Math.atan2(v.y, v.x) * 180) / Math.PI };
}

/** A Signal yellow drop with a Deep water center. The thin dark edge keeps it readable over ice and desert. */
const PIN_SVG = `<svg viewBox="0 0 32 44" width="32" height="44"><path d="M16 43C16 43 3 26.5 3 16a13 13 0 0 1 26 0C29 26.5 16 43 16 43Z" fill="${COLORS.signal}" stroke="${COLORS.deepWater}" stroke-width="1.5"/><circle cx="16" cy="16" r="5.5" fill="${COLORS.deepWater}"/></svg>`;

function markerElement(m: Marker): HTMLElement {
  const el = document.createElement("div");
  el.className = `globe-marker globe-marker-${m.kind}`;
  if (m.kind === "heat") {
    const dot = document.createElement("span");
    dot.className = "heat-dot";
    dot.style.background = heatColor(m.value);
    dot.title = m.label;
    el.append(dot);
  } else {
    el.innerHTML = m.kind === "truth" ? `<span class="truth-dot"></span>` : PIN_SVG;
  }
  return el;
}

function starfield(globeRadius: number): THREE.Points {
  const count = 2500;
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const v = new THREE.Vector3().randomDirection().multiplyScalar(globeRadius * (40 + Math.random() * 20));
    positions.set([v.x, v.y, v.z], i * 3);
    const b = 0.25 + Math.random() ** 3 * 0.75;
    colors.set([b * 0.9, b * 0.95, b], i * 3);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  const material = new THREE.PointsMaterial({ size: 1.6, sizeAttenuation: false, vertexColors: true, depthWrite: false });
  return new THREE.Points(geometry, material);
}
