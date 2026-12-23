/**
 * Words beside a drawing, and the wall of a drilled hole.
 *
 * The layout the borehole design sheet uses (groundwater/design/sheet.py and
 * the browser app), so a hole's section reads the same in all three: a name
 * stands in a column beside what it names, wrapped, and never over another.
 */

/** A line of type, and whether it is set softer than the name above it. */
export type Line = [text: string, soft: boolean];
export type Point = [x: number, y: number];

/** Roughly how wide the text is set, a little generously. */
export function textWidth(text: string, size: number): number {
  let width = 0;
  for (const ch of text) {
    if ("iljt.,:;'`|!".includes(ch)) width += 0.3;
    else if ('fr()[]{}/\\ '.includes(ch)) width += 0.38;
    else if ('mwMW@'.includes(ch)) width += 0.9;
    else if (ch >= 'A' && ch <= 'Z') width += 0.68;
    else width += 0.56;
  }
  return width * size;
}

/**
 * The text in lines no wider than `wide`. A long word is broken, and a unit
 * is never left alone at the start of a line.
 */
export function wrap(text: string, wide: number, size: number): string[] {
  const lines: string[] = [];
  let line = '';
  const tied = text.split(/\s+/).filter(Boolean).join(' ')
    .replace(/(\d) (?=(?:m|mm|in)\b)/g, '$1\u00a0');
  for (let word of tied.split(' ')) {
    const longer = line ? `${line} ${word}` : word;
    if (textWidth(longer, size) <= wide) {
      line = longer;
      continue;
    }
    if (line) lines.push(line);
    while (textWidth(word, size) > wide && word.length > 1) {
      let cut = word.length;
      while (cut > 1 && textWidth(`${word.slice(0, cut)}-`, size) > wide) cut -= 1;
      lines.push(`${word.slice(0, cut)}-`);
      word = word.slice(cut);
    }
    line = word;
  }
  if (line) lines.push(line);
  return lines.length ? lines : [''];
}

/** The first lines, the last with an ellipsis if some are left out. */
function shorten(lines: string[], count: number, wide: number, size: number): string[] {
  if (lines.length <= count) return lines;
  let last = lines[count - 1];
  while (last && textWidth(`${last}…`, size) > wide) last = last.slice(0, -1);
  return [...lines.slice(0, count - 1), `${last.replace(/[ ,;:.-]+$/, '')}…`];
}

/**
 * Where to centre blocks of text so that none meets another: each is pushed
 * down until it clears the one above, then the lot is pulled back up from
 * the bottom.
 */
export function stackBlocks(
  anchors: number[], heights: number[], pad: number, top: number, bottom: number,
): number[] {
  let level = top;
  const centres = anchors.map((anchor, i) => {
    const centre = Math.max(anchor, level + heights[i] / 2);
    level = centre + heights[i] / 2 + pad;
    return centre;
  });
  let limit = bottom;
  for (let i = centres.length - 1; i >= 0; i -= 1) {
    centres[i] = Math.min(centres[i], limit - heights[i] / 2);
    limit = centres[i] - heights[i] / 2 - pad;
  }
  return centres;
}

/**
 * Blocks of wrapped lines that fit `room`, and the size they are set in.
 * Where they are too many the type is made smaller, and only then are lines
 * left out, which an ellipsis says.
 */
export function fitBlocks(
  entries: Line[][], wide: number, room: number, size: number, most: number,
): { blocks: Line[][]; size: number } {
  let blocks: Line[][] = [];
  for (let keep = most; keep > 0; keep -= 1) {
    for (const factor of [1, 0.95, 0.9, 0.85, 0.8]) {
      const set = size * factor;
      blocks = entries.map((entry) => entry.flatMap(([text, soft]) =>
        shorten(wrap(text, wide, set), keep, wide, set).map((line): Line => [line, soft])));
      const lines = blocks.reduce((sum, block) => sum + block.length, 0);
      if (lines * set * LEADING + 2.6 * Math.max(blocks.length - 1, 0) <= room) {
        return { blocks, size: set };
      }
    }
  }
  return { blocks, size: size * 0.8 };
}

/** From one line of a block to the next, in the size of its type. */
export const LEADING = 1.17;

/** How far the wall wanders from the bit's diameter, one step after another. */
const WALL = [0.0, 0.6, -0.4, 0.9, 0.2, -0.7, 0.5, -0.2, 0.8, -0.6, 0.1, 0.7, -0.8, 0.3, -0.1, 0.6];
const WALL_STEP = 5.0;

/**
 * The wall of the hole from y0 to y1, as rough as a drilled one. `side` is
 * -1 for the left wall and 1 for the right. The roughness hangs on the
 * depth, so two fills that meet share one wall.
 */
export function holeWall(
  x: number, side: -1 | 1, y0: number, y1: number, ground: number, scale: number,
): Point[] {
  const out = (k: number) => {
    const index = side < 0 ? k : k * 7 + 3;
    return x + side * scale * WALL[((index % WALL.length) + WALL.length) % WALL.length];
  };
  const step = WALL_STEP * scale;
  const at = (y: number) => {
    const t = (y - ground) / step;
    const k = Math.floor(t);
    return out(k) + (out(k + 1) - out(k)) * (t - k);
  };
  const points: Point[] = [[at(y0), y0]];
  for (let k = Math.floor((y0 - ground) / step) + 1; ground + k * step < y1 - 1e-6; k += 1) {
    if (ground + k * step > y0 + 1e-6) points.push([out(k), ground + k * step]);
  }
  points.push([at(y1), y1]);
  return points;
}
