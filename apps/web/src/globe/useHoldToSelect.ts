import { useEffect, useRef, useState, type RefObject } from "react";
import type { LatLng } from "@maptap/shared";

/** Max pointer travel in CSS px before a hold turns into a drag. Inside it the globe does not turn. */
export const HOLD_SLOP_PX = 4;

/** The camera counts as still once it has not moved for this long. Longer than a frame, so coasting counts as moving. */
const CAMERA_STILL_MS = 100;

/**
 * A camera step that shifts the picture less than this, in CSS px, is not motion. The orbit controls' damping tail
 * goes on for about a second after the globe looks still. All of what is left of it adds up to about 1 px.
 */
const CAMERA_EPSILON_PX = 0.1;

/** Where the progress ring is drawn, in px relative to the target element. `id` restarts the fill animation. */
export interface HoldRing {
  id: number;
  x: number;
  y: number;
  /** The hold completed. The ring stays for a short pulse, then goes. */
  done: boolean;
}

/** How long the completed ring stays on screen for its pulse. */
export const HOLD_PULSE_MS = 220;

export interface HoldToSelectOptions {
  target: RefObject<HTMLElement | null>;
  enabled: boolean;
  holdMs: number;
  /** Maps a point relative to the target to a globe coordinate, or null when it is not on the globe. */
  pick: (x: number, y: number) => LatLng | null;
  onHold: (p: LatLng) => void;
  /**
   * Calls the listener whenever the camera moves (drag, zoom, inertia, fly-to), with how far that step shifted the
   * picture on screen, in CSS px. Returns the unsubscribe function.
   */
  onCameraMove: (listener: (shiftPx: number) => void) => () => void;
}

interface ActiveHold {
  id: number;
  pointerId: number;
  startX: number;
  startY: number;
  x: number;
  y: number;
  timer: number;
}

/**
 * Hold a pointer still on a still globe for `holdMs` to select that spot.
 * A hold arms only when the camera has stopped, and any camera motion during it cancels it, so a pin never lands on
 * a turning globe. Within the slop the pointer's moves are kept from the orbit controls, so finger jitter neither
 * turns the globe nor cancels the hold. Past the slop the drag goes to the controls and the hold is over until the
 * pointer lifts. Drag, pinch and wheel keep working. Returns the ring to draw while a hold is in progress.
 */
export function useHoldToSelect({ target, enabled, holdMs, pick, onHold, onCameraMove }: HoldToSelectOptions): HoldRing | null {
  const [ring, setRing] = useState<HoldRing | null>(null);
  const latest = useRef({ pick, onHold });
  latest.current = { pick, onHold };

  useEffect(() => {
    const el = target.current;
    if (!el || !enabled) return;

    const pointers = new Set<number>();
    let hold: ActiveHold | null = null;
    let nextId = 0;
    let pulseTimer = 0;
    let lastCameraMove = -Infinity;

    const relative = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };

    const cancel = () => {
      if (!hold) return;
      clearTimeout(hold.timer);
      hold = null;
      setRing(null);
    };

    const complete = () => {
      if (!hold) return;
      const { id, x, y } = hold;
      hold = null;
      const p = latest.current.pick(x, y);
      if (!p) return setRing(null);
      setRing({ id, x, y, done: true });
      pulseTimer = window.setTimeout(() => setRing((r) => (r?.id === id ? null : r)), HOLD_PULSE_MS);
      navigator.vibrate?.(15);
      latest.current.onHold(p);
    };

    const onDown = (e: PointerEvent) => {
      // A primary pointer means no other pointer of its type is down, which also drops any missed pointerup.
      if (e.isPrimary) pointers.clear();
      pointers.add(e.pointerId);
      if (pointers.size > 1) return cancel();
      if (e.pointerType === "mouse" && e.button !== 0) return;
      const { x, y } = relative(e);
      if (!latest.current.pick(x, y)) return;
      cancel();
      // A press on a coasting or flying globe would select a spot that is still sliding under the pointer.
      if (performance.now() - lastCameraMove < CAMERA_STILL_MS) return;
      clearTimeout(pulseTimer);
      const id = ++nextId;
      hold = { id, pointerId: e.pointerId, startX: x, startY: y, x, y, timer: window.setTimeout(complete, holdMs) };
      setRing({ id, x, y, done: false });
    };

    const onMove = (e: PointerEvent) => {
      if (!hold || e.pointerId !== hold.pointerId) return;
      const { x, y } = relative(e);
      hold.x = x;
      hold.y = y;
      if (Math.hypot(x - hold.startX, y - hold.startY) > HOLD_SLOP_PX) cancel();
      // The controls listen on the document, so stopping it here keeps the globe still under a holding finger.
      else e.stopPropagation();
    };

    const onCamera = (shiftPx: number) => {
      if (shiftPx < CAMERA_EPSILON_PX) return;
      lastCameraMove = performance.now();
      cancel();
    };

    const onUp = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      if (hold && e.pointerId === hold.pointerId) cancel();
    };

    const onContextMenu = (e: Event) => e.preventDefault();

    // Capture phase: see every pointer before the orbit controls' canvas handlers do anything with it.
    el.addEventListener("pointerdown", onDown, true);
    el.addEventListener("pointermove", onMove, true);
    el.addEventListener("pointerup", onUp, true);
    el.addEventListener("pointercancel", onUp, true);
    el.addEventListener("contextmenu", onContextMenu);
    const unsubscribeCamera = onCameraMove(onCamera);
    return () => {
      unsubscribeCamera();
      cancel();
      clearTimeout(pulseTimer);
      setRing(null);
      el.removeEventListener("pointerdown", onDown, true);
      el.removeEventListener("pointermove", onMove, true);
      el.removeEventListener("pointerup", onUp, true);
      el.removeEventListener("pointercancel", onUp, true);
      el.removeEventListener("contextmenu", onContextMenu);
    };
  }, [target, enabled, holdMs, onCameraMove]);

  return ring;
}
