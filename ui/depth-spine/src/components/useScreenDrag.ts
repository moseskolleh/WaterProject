import { useCallback, useEffect, useRef, useState } from 'react';
import type { ScreenLimits } from '../domain/view';

export interface Interval {
  top: number;
  base: number;
}

export type Edge = 'top' | 'base' | 'body';

export interface ScreenDrag {
  /** The part being held, if any. */
  held: { index: number; edge: Edge } | null;
  /** The drawing's ref: a finger on a screen moves it and does not scroll. */
  claim: React.RefCallback<SVGSVGElement>;
  start: (index: number, edge: Edge) => (e: React.PointerEvent<SVGElement>) => void;
  keyDown: (index: number, edge: Edge) => (e: React.KeyboardEvent) => void;
  /** Drops a move that still waits for the keys to rest. */
  forget: () => void;
}

interface Options {
  /** The screens as they are drawn: the design's, or where they are in hand. */
  screens: Interval[];
  /** The screens of the design, or of the one Python was asked for. */
  placed: Interval[];
  limits: ScreenLimits;
  /** Local, per frame: moves the drawing only. Null draws the design's again. */
  onPreview: (screens: Interval[] | null) => void;
  /** On release: hands the intervals to Python to re-derive everything. */
  onCommit: (screens: Interval[]) => void;
}

/** How long after the last key press the screens count as left where they are. */
const KEYS_REST_MS = 500;

/** A screen is placed to the tenth of a metre. */
const round = (n: number) => Math.round(n * 10) / 10;

const sameDepths = (a: Interval[], b: Interval[]) =>
  a.length === b.length &&
  a.every((s, i) => round(s.top) === round(b[i].top) && round(s.base) === round(b[i].base));

/**
 * Direct manipulation of the screened intervals.
 *
 * Dragging moves the drawing locally, because a pointer has to feel attached to
 * what it is dragging. Releasing hands the intervals to Python, which re-runs
 * design_borehole and everything downstream of it. No hydrogeological rule is
 * applied here: the clamping below is only enough to keep the drawing sane
 * while the pointer is down, and the real validation is the designer's.
 *
 * The browser app moves a screen by the same rules, in moveScreen of
 * web/src/gwt-app/160-page-spine.js: the same pull leaves the same screens in
 * both.
 */
export function useScreenDrag({ screens, placed, limits, onPreview, onCommit }: Options): ScreenDrag {
  const [held, setHeld] = useState<ScreenDrag['held']>(null);
  const latest = useRef({ placed, onPreview, onCommit });
  useEffect(() => {
    latest.current = { placed, onPreview, onCommit };
  });

  /* What was signed goes with the screens it was signed on, so a click, a slip
   * of the hand and a step that was taken back hand nothing over. */
  const leave = useRef((at: Interval[]) => {
    if (sameDepths(at, latest.current.placed)) latest.current.onPreview(null);
    else latest.current.onCommit(at);
  });

  /* A finger that lands on a screen moves it, and one that lands beside it
   * scrolls the page. A browser does not heed touch-action on the parts of a
   * drawing and would take the drag for a scroll after a few pixels, so the
   * touch is claimed as it starts. React listens for touches passively, and a
   * passive listener cannot claim one. Two fingers zoom, and are left to the
   * browser. */
  const claim = useCallback((drawing: SVGSVGElement | null) => {
    if (!drawing) return undefined;
    const onTouch = (e: TouchEvent) => {
      const onScreen = (e.target as Element).closest('.spine-body, .spine-handle');
      if (e.cancelable && e.touches.length === 1 && onScreen) e.preventDefault();
    };
    drawing.addEventListener('touchstart', onTouch, { passive: false });
    return () => drawing.removeEventListener('touchstart', onTouch);
  }, []);

  /** The screens where the keys have them, until the keys rest. */
  const resting = useRef<{ timer: number; screens: Interval[] } | null>(null);
  const forget = () => {
    window.clearTimeout(resting.current?.timer);
    resting.current = null;
  };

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
    /* the main button and the first finger, and one screen at a time */
    if (held || e.button !== 0 || !e.isPrimary) return;
    /* a box of no height (a hidden tab, a page mid-layout) would send the
     * screen to the bottom of the hole on the first move */
    if (!drawing || !(height > 0)) return;
    const metres = (Number(drawing.dataset.metres) * drawing.viewBox.baseVal.height) / height;
    const { clientY: from, pointerId } = e;
    let at = screens;
    e.preventDefault();
    if (edge !== 'body') handle.focus({ preventScroll: true });
    setHeld({ index, edge });
    /* what the keys moved goes on in the hand, and is left with it */
    forget();

    const onMove = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return;
      at = move(screens, index, edge, (event.clientY - from) * metres);
      latest.current.onPreview(at);
    };
    /* a drag the browser breaks off was not left anywhere */
    const onEnd = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
      setHeld(null);
      leave.current(event.type === 'pointerup' ? at : screens);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
  };

  /* A held key repeats. The design is worked out once the keys rest, or when
   * the page is left, not at every press. */
  const settle = useRef(() => {
    if (!resting.current) return;
    window.clearTimeout(resting.current.timer);
    const at = resting.current.screens;
    resting.current = null;
    leave.current(at);
  });
  useEffect(() => settle.current, []);

  const keyDown: ScreenDrag['keyDown'] = (index, edge) => (e) => {
    const step = { ArrowUp: -1, ArrowDown: 1 }[e.key];
    if (!step) return;
    e.preventDefault();
    if (held) return;
    const at = move(screens, index, edge, step * (e.shiftKey ? 1 : 0.1));
    window.clearTimeout(resting.current?.timer);
    resting.current = { timer: window.setTimeout(settle.current, KEYS_REST_MS), screens: at };
    onPreview(at);
  };

  return { held, claim, start, keyDown, forget };
}
