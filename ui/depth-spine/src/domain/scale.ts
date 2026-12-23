/**
 * The one depth <-> drawing mapping in the application.
 *
 * Every column calls the same scale, which is what makes the alignment between
 * the cuttings log, the casing string and the water levels true rather than
 * drawn: a screen that misses a water strike cannot be rendered as though it
 * hits one. The scale is built from the payload, so a 70 m hole and a 30 m hole
 * both fill the drawing.
 */
export interface Scale {
  /** Depth (m) -> place down the drawing. Nothing is drawn below the hole. */
  y: (depth: number) => number;
  /** A distance on the drawing -> metres. */
  metres: (distance: number) => number;
  total: number;
  top: number;
  bottom: number;
  /** Between one number of the ruler and the next, in metres. */
  step: number;
  /** The length of one bar of the ruler, in metres. */
  bar: number;
}

export function makeScale(total: number, top: number, bottom: number): Scale {
  const perMetre = (bottom - top) / total;
  const step = [1, 2, 5, 10, 20, 25, 50, 100].find((s) => s * perMetre >= 38) ?? 200;
  return {
    y: (depth) => top + Math.min(Math.max(depth, 0), total) * perMetre,
    metres: (distance) => distance / perMetre,
    total,
    top,
    bottom,
    step,
    bar: (step / 5) * perMetre >= 6 ? step / 5 : step / 2,
  };
}
