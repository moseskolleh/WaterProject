/**
 * The geological symbols, as SVG paths.
 *
 * The marks are the toolkit's one table, data/lithology_patterns.json, which
 * the reports' drawings, the browser app and this workspace all lay: a rock
 * looks the same wherever it is drawn. The build takes the table in, so a
 * symbol changed there is a build to make again, which the checks ask for.
 * How a mark is written is said in the table's own note.
 */
import table from '../../../../src/groundwater/data/lithology_patterns.json';

type Mark = (string | number)[];

export interface Pattern {
  label: string;
  tile: [number, number];
  marks: Mark[];
  ink: string;
  ground?: string;
  /** What fills an open shape. */
  light?: string;
  /** The colour the ground fades to with depth. */
  fresh?: string;
  /** The colour weathering stains a rock with. */
  stain?: string;
}

const PATTERNS = table.patterns as unknown as Record<string, Pattern>;

export function patternOf(key: string): Pattern {
  return PATTERNS[key] ?? PATTERNS.other;
}

function mix(a: string, b: string, share: number): string {
  let out = '#';
  for (let i = 1; i < 7; i += 2) {
    const x = parseInt(a.slice(i, i + 2), 16);
    const y = parseInt(b.slice(i, i + 2), 16);
    out += Math.floor(x + (y - x) * share + 0.5).toString(16).toUpperCase().padStart(2, '0');
  }
  return out;
}

/**
 * The colours of a body of rock at its top and at its foot. A weathering
 * profile is most altered at the top, so saprolite fades towards the colour
 * of rock with depth, and weathered rock is stained at its top and nearly
 * clean at its foot. Every other rock is one colour.
 */
export function groundColours(rock: string, weathered: boolean): [string, string] {
  const { ground = '#FFFFFF', fresh } = patternOf(rock);
  if (fresh) return [ground, fresh];
  const { stain } = patternOf('weathered');
  return weathered && stain ? [mix(ground, stain, 0.7), mix(ground, stain, 0.15)] : [ground, ground];
}

export interface PatternPath {
  /** An outline filled light, a shape of solid ink, or a stroke. */
  how: 'open' | 'solid' | 'stroke';
  width: number;
  d: string;
}

export const short = (v: number) => String(Math.round(v * 100) / 100);

/** One mark moved by (dx, dy), and the box it stands in. */
function markPath(mark: Mark, dx: number, dy: number): PatternPath & { box: number[] } {
  const [kind, ...at] = mark as [string, ...number[]];
  if (kind === 'line' || kind === 'area') {
    const xs: number[] = [];
    const ys: number[] = [];
    let d = '';
    for (let i = 1; i < at.length; i += 2) {
      xs.push(at[i] + dx);
      ys.push(at[i + 1] + dy);
      d += `${i === 1 ? 'M' : 'L'}${short(at[i] + dx)} ${short(at[i + 1] + dy)}`;
    }
    return {
      how: kind === 'line' ? 'stroke' : 'open',
      width: at[0],
      d: kind === 'line' ? d : `${d}Z`,
      box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
    };
  }
  const dot = kind === 'dot';
  const [cx, cy] = [at[1] + dx, at[2] + dy];
  const [rx, ry, turn] = dot ? [at[0], at[0], 0] : [at[3], at[4], at[5]];
  const angle = (turn * Math.PI) / 180;
  const [ux, uy] = [rx * Math.cos(angle), rx * Math.sin(angle)];
  const reach = Math.max(rx, ry);
  const arc = `a${short(rx)} ${short(ry)} ${short(turn)} 1 0 `;
  return {
    how: dot || !at[0] ? 'solid' : 'open',
    width: dot ? 0 : at[0],
    d:
      `M${short(cx - ux)} ${short(cy - uy)}${arc}${short(2 * ux)} ${short(2 * uy)}` +
      `${arc}${short(-2 * ux)} ${short(-2 * uy)}Z`,
    box: [cx - reach, cy - reach, cx + reach, cy + reach],
  };
}

const RANK = { open: 0, solid: 1, stroke: 2 };
const drawn = new Map<string, PatternPath[]>();

/**
 * The marks of a tile. SVG cuts a pattern off at the edge of its tile, so a
 * mark that crosses an edge is drawn again on the far side, which is where
 * the next tile continues it. Stones come first and strokes last, so a line
 * is never hidden by a pebble.
 */
export function patternPaths(key: string): PatternPath[] {
  const known = drawn.get(key);
  if (known) return known;
  const { tile, marks } = patternOf(key);
  const [w, h] = tile;
  const groups = new Map<string, PatternPath>();
  for (const mark of marks) {
    for (const dx of [-w, 0, w]) {
      for (const dy of [-h, 0, h]) {
        const { how, width, d, box } = markPath(mark, dx, dy);
        const half = width / 2;
        if (box[2] + half <= 0 || box[0] - half >= w || box[3] + half <= 0 || box[1] - half >= h) continue;
        const group = groups.get(how + width) ?? { how, width, d: '' };
        group.d += d;
        groups.set(how + width, group);
      }
    }
  }
  const paths = [...groups.values()].sort((a, b) => RANK[a.how] - RANK[b.how] || a.width - b.width);
  drawn.set(key, paths);
  return paths;
}
