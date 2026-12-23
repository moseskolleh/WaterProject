import { useEffect, useRef, useState } from 'react';
import type { ScreenLimits } from '../domain/view';

export interface Interval {
  top: number;
  base: number;
}

export type Edge = 'top' | 'base' | 'body';

export interface ScreenDrag {
  /** The part being held, if any. */
  held: { index: number; edge: Edge } | null;
  start: (index: number, edge: Edge) => (e: React.PointerEvent<SVGElement>) => void;
  keyDown: (index: number, edge: Edge) => (e: React.KeyboardEvent) => void;
}

interface Options {
  screens: Interval[];
  limits: ScreenLimits;
  /** Local, per frame: moves the drawing only. */
  onPreview: (screens: Interval[]) => void;
  /** On release: hands the intervals to Python to re-derive everything. */
  onCommit: (screens: Interval[]) => void;
}

/** How long after the last key press the screens count as left where they are. */
const KEYS_REST_MS = 500;

const round = (n: number) => Math.round(n * 10) / 10;

/**
 * Direct manipulation of the screened intervals.
 *
 * Dragging moves the drawing locally, because a pointer has to feel attached to
 * what it is dragging. Releasing hands the intervals to Python, which re-runs
 * design_borehole and everything downstream of it. No hydrogeological rule is
 * applied here: the clamping below is only enough to keep the drawing sane
 * while the pointer is down, and the real validation is the designer's.
 */
export function useScreenDrag({ screens, limits, onPreview, onCommit }: Options): ScreenDrag {
  const [held, setHeld] = useState<ScreenDrag['held']>(null);
  const latest = useRef({ onPreview, onCommit });
  useEffect(() => {
    latest.current = { onPreview, onCommit };
  });

  const move = (from: Interval[], index: number, edge: Edge, by: number): Interval[] =>
    from.map((s, i) => {
      if (i !== index) return s;
      const { top: least, base: most, minLength } = limits;
      if (edge === 'top') {
        return { top: round(Math.min(Math.max(s.top + by, least), s.base - minLength)), base: s.base };
      }
      if (edge === 'base') {
        return { top: s.top, base: round(Math.max(Math.min(s.base + by, most), s.top + minLength)) };
      }
      const slide = Math.min(Math.max(by, least - s.top), most - s.base);
      return { top: round(s.top + slide), base: round(s.base + slide) };
    });

  const start: ScreenDrag['start'] = (index, edge) => (e) => {
    const handle = e.currentTarget;
    const drawing = handle.ownerSVGElement;
    const { height = 0 } = drawing?.getBoundingClientRect() ?? {};
    /* a box of no height (a hidden tab, a page mid-layout) would send the
     * screen to the bottom of the hole on the first move */
    if (!drawing || !(height > 0) || e.button !== 0) return;
    const metres = (Number(drawing.dataset.metres) * drawing.viewBox.baseVal.height) / height;
    const from = e.clientY;
    let placed = screens;
    e.preventDefault();
    if (edge !== 'body') handle.focus({ preventScroll: true });
    setHeld({ index, edge });

    const onMove = (event: PointerEvent) => {
      placed = move(screens, index, edge, (event.clientY - from) * metres);
      latest.current.onPreview(placed);
    };
    const onEnd = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
      setHeld(null);
      if (placed !== screens) latest.current.onCommit(placed);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
  };

  /* A held key repeats. The design is worked out once the keys rest, or when
   * the page is left, not at every press. */
  const resting = useRef<{ timer: number; screens: Interval[] } | null>(null);
  const settle = useRef(() => {
    if (!resting.current) return;
    window.clearTimeout(resting.current.timer);
    const placed = resting.current.screens;
    resting.current = null;
    latest.current.onCommit(placed);
  });
  useEffect(() => settle.current, []);

  const keyDown: ScreenDrag['keyDown'] = (index, edge) => (e) => {
    const step = { ArrowUp: -1, ArrowDown: 1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const placed = move(screens, index, edge, step * (e.shiftKey ? 1 : 0.1));
    if (resting.current) window.clearTimeout(resting.current.timer);
    resting.current = { timer: window.setTimeout(settle.current, KEYS_REST_MS), screens: placed };
    onPreview(placed);
  };

  return { held, start, keyDown };
}
