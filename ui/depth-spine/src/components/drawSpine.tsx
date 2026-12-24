import type { ReactNode } from 'react';
import {
  LEADING, fitBlocks, holeWall, stackBlocks, type Line, type Point,
} from '../domain/lettering';
import { groundColours, patternOf, patternPaths, short } from '../domain/patterns';
import { makeScale, type Scale } from '../domain/scale';
import type { DrawnBand, Section } from '../domain/view';
import type { Edge, Interval, ScreenDrag } from './useScreenDrag';

/**
 * The whole borehole on one depth axis: the formation as it was logged, the
 * hole cut through it with its casing string, and the water levels, all
 * registered against the same ruler.
 *
 * The rock is filled with the symbols of the borehole design sheet, and every
 * word stands in a column of its own beside what it names, with a line to it.
 * It is the drawing the browser app's Depth Spine page draws. The screened
 * intervals carry the handles; everything else is evidence.
 */

/** What the drawing is printed on. */
export interface Paper {
  surface: string;
  ink: string;
  soft: string;
  muted: string;
  grid: string;
  /** Lines from a word to what it names, and round a column. */
  line: string;
  water: string;
  pumping: string;
  handle: string;
}

export const SCREEN: Paper = {
  surface: '#12181a', ink: '#eef3f2', soft: '#b9c4c2', muted: '#97a3a1', grid: '#273032',
  line: '#7f8c8a', water: '#74b7f0', pumping: '#f0a375', handle: '#e07a45',
};

export const PRINT: Paper = {
  surface: '#FFFFFF', ink: '#152220', soft: '#4A5B56', muted: '#6A6963', grid: '#e1e0d9',
  line: '#66727A', water: '#155D92', pumping: '#A34A17', handle: '#C15A2A',
};

/* The drawing's own colours: the hole and what is in it look the same on
 * either paper, and as they do in the report. */
const INK = '#1D2629';
const SOIL = '#7A5B3A';
const GRASS = '#5F8040';
const PIPE = '#F4F6F6';
const CAP = '#3B484E';
const WATER = '#CFE5F4';
const WATER_LINE = '#1F6FAE';
const STRIKE = '#1467A8';
const PUMPED = '#B4531D';
const UNLOGGED = '#E9E4D8';

/* Where each column stands, in units of a drawing 1000 wide. */
const WIDTH = 1000;
const HEIGHT = 760;
const TOP = 78;
const SIZE = 12.5;
const ROCK = [58, 142] as const;
const WORDS = [154, 160] as const;
const GUTTER = 400;
const CENTRE = 524;
const HOLE = 60;
const CASING = 34;
const INNER = 28;
const STRIP = 30;
const CALLS = [646, 160] as const;
const TANK = [826, 868] as const;
const LEVELS = [882, 114] as const;
const KEYS_A_ROW = 6;

const FACES = "'IBM Plex Sans', 'DejaVu Sans', Arial, sans-serif";

const plain = (depth: number) => String(Math.round(depth * 100) / 100);
const tenth = (depth: number) => String(Math.round(depth * 10) / 10);
const interval = (a: number, b: number) => `${tenth(a)}-${tenth(b)} m`;

type Side = (y0: number, y1: number) => Point[];
const straight = (x: number): Side => (y0, y1) => [[x, y0], [x, y1]];
const outline = (points: Point[]) => `M${points.map(([x, y]) => `${short(x)} ${short(y)}`).join('L')}`;
const between = (left: Side, right: Side, y0: number, y1: number) =>
  `${outline([...left(y0, y1), ...right(y0, y1).reverse()])}Z`;

/**
 * The paints of one drawing. A pattern or a shade is defined the first time
 * it is asked for, and every region of a rock is filled from the same one, so
 * a rock runs on across the joints of the log.
 */
function paintbox(id: string) {
  const defs: ReactNode[] = [];
  const named = new Map<string, string>();
  const once = (name: string, make: (key: string) => ReactNode) => {
    let known = named.get(name);
    if (!known) {
      known = `${id}-${named.size}`;
      named.set(name, known);
      defs.push(make(known));
    }
    return `url(#${known})`;
  };
  return {
    defs,
    marks(key: string, scale: number, [x, y]: Point): string {
      return once([key, scale, x, y].join(' '), (name) => {
        const { tile, ink, light } = patternOf(key);
        return (
          <pattern key={name} id={name} width={tile[0]} height={tile[1]} patternUnits="userSpaceOnUse"
            patternTransform={`translate(${short(x)} ${short(y)}) scale(${scale})`}>
            {patternPaths(key).map(({ how, width, d }) => (how === 'solid'
              ? <path key={how} d={d} fill={ink} />
              : <path key={how + width} d={d} fill={how === 'open' ? light ?? 'none' : 'none'} stroke={ink}
                strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" />))}
          </pattern>
        );
      });
    },
    ground(rock: string, weathered: boolean): string {
      const [head, foot] = groundColours(rock, weathered);
      if (head === foot) return head;
      return once(`${rock} ${weathered}`, (name) => (
        <linearGradient key={name} id={name} x1={0} y1={0} x2={0} y2={1}>
          <stop offset={0} stopColor={head} />
          <stop offset={1} stopColor={foot} />
        </linearGradient>
      ));
    },
  };
}
type Paint = ReturnType<typeof paintbox>;

/** The depths over which the rock is in a state, whatever the rock. */
function runsOf(bands: DrawnBand[], state: 'weathered' | 'fractured'): Point[] {
  const runs: Point[] = [];
  for (const band of bands) {
    if (!band[state]) continue;
    const last = runs.at(-1);
    if (last && Math.abs(last[1] - band.top) < 1e-9) last[1] = band.base;
    else runs.push([band.top, band.base]);
  }
  return runs;
}

/**
 * A stretch of the log drawn down the figure: each body of rock in its
 * symbol, what has happened to it laid over in one run however many rocks it
 * crosses, and a line at every change of rock.
 */
function rockColumn(
  paint: Paint, bands: DrawnBand[], scale: Scale, left: Side, right: Side, origin?: Point,
): ReactNode {
  const { y } = scale;
  const size = 1.55;
  const start = origin ?? [left(scale.top, scale.top + 1)[0][0], scale.top];
  if (!bands.length) return <path d={between(left, right, scale.top, scale.bottom)} fill={UNLOGGED} />;
  return (
    <g>
      {/* each ground reaches a little under the next, so no light shows at a joint */}
      {bands.map((b, i) => (
        <path key={`g${b.top}`} d={between(left, right, y(b.top), y(b.base) + (bands[i + 1] ? 0.6 : 0))}
          fill={paint.ground(b.rock, b.weathered)} />
      ))}
      {bands.filter((b) => patternOf(b.rock).marks.length > 0).map((b) => (
        <path key={`m${b.top}`} d={between(left, right, y(b.top), y(b.base))}
          fill={paint.marks(b.rock, size, start)} data-pattern={b.rock} />
      ))}
      {(['weathered', 'fractured'] as const).flatMap((state) => runsOf(bands, state).map(([a, b]) => (
        <path key={`${state}${a}`} d={between(left, right, y(a), y(b))} data-pattern={state}
          fill={paint.marks(state, size * 0.9, [left(y(a), y(a) + 1)[0][0] - 2 * size, y(a)])} />
      )))}
      {bands.map((b, i) => i > 0 && bands[i - 1].rock !== b.rock && (
        <path key={`j${b.top}`} stroke={INK} strokeWidth={0.9}
          d={outline([left(y(b.top), y(b.top) + 1)[0], right(y(b.top), y(b.top) + 1)[0]])} />
      ))}
    </g>
  );
}

/** The symbols in the log, each once: the rocks, then what happened to them. */
function symbolsIn(bands: DrawnBand[]): { key: string; label: string; ground: string }[] {
  const keys = [...new Set(bands.map((b) => b.rock))];
  for (const state of ['weathered', 'fractured'] as const) {
    if (bands.some((b) => b[state])) keys.push(state);
  }
  return keys.map((key) => ({
    key, label: patternOf(key).label, ground: patternOf(key).ground ?? '#FFFFFF',
  }));
}

/** The water level sign: a triangle standing on its point, lines below. */
function levelMark(x: number, y: number, colour: string, fill = colour): ReactNode {
  return (
    <g stroke={colour} strokeWidth={1.1}>
      <path d={`M${x} ${y - 0.8}l-5.2 -8.8h10.4Z`} fill={fill} />
      <path d={`M${x - 3.6} ${y + 3}h7.2M${x - 1.8} ${y + 5.6}h3.6`} />
    </g>
  );
}

interface Call {
  /** The place named, in the drawing's units. */
  x: number;
  y: number;
  colour: string;
  lines: Line[];
}

interface DrawProps {
  section: Section;
  /** The intervals drawn: the live drag, not the payload. */
  screens: Interval[];
  paper: Paper;
  /** What the paints are named after; one page may hold several drawings. */
  id: string;
  /** Absent where the screens cannot be moved. */
  drag?: ScreenDrag;
}

export function drawSpine({ section, screens, paper, id, drag }: DrawProps) {
  const total = section.totalDepth;
  const bands = section.drawn
    .map((b) => ({ ...b, base: Math.min(b.base, total) }))
    .filter((b) => b.base > b.top);
  const symbols = symbolsIn(bands);
  const { restLevel, pumpingLevel, pumpIntake, maxDrawdown, stabilised } = section.levels;
  const atRest = (m: number) => `at rest (SWL) ${m.toFixed(2)} m`;
  const pumpedTo = (m: number) => `${stabilised ? 'pumping' : 'deepest'} level ${m.toFixed(2)} m`;
  const intakeAt = (m: number) => `pump intake ${plain(m)} m`;
  /* A level or an intake below the bottom of the hole has no place in the
   * column. It is written under it, and the key moves down to make room: left
   * out, it was a column that said "none recorded". */
  const deeper = ([
    [restLevel, atRest, paper.water], [pumpingLevel, pumpedTo, paper.pumping], [pumpIntake, intakeAt, paper.ink],
  ] as const)
    .flatMap(([at, says, fill]) => (at !== undefined && at > total ? [{ at, text: says(at), fill }] : []))
    .sort((a, b) => a.at - b.at);
  const deeperRoom = deeper.length * 15;
  const scale = makeScale(total, TOP,
    HEIGHT - 44 - Math.ceil(symbols.length / KEYS_A_ROW) * 21 - deeperRoom);
  const { y, bottom } = scale;
  const paint = paintbox(id);
  const room = bottom - TOP;

  /* words, with the paper's colour round them so no line behind runs through */
  const words = (x: number, at: number, text: string, more: React.SVGProps<SVGTextElement> = {}) => (
    <text key={`${text}${at}`} x={x} y={at} fontSize={SIZE} fill={paper.ink} stroke={paper.surface} strokeWidth={3}
      strokeLinejoin="round" paintOrder="stroke" pointerEvents="none" {...more}>{text}</text>
  );
  const block = (lines: Line[], x: number, middle: number, size: number, colour = paper.ink) =>
    lines.map(([text, soft], n) => words(x, middle + (n - lines.length / 2) * size * LEADING + size * 0.86, text,
      { fontSize: size, fill: soft ? paper.soft : colour, key: n }));

  /* names beside a column, each with a line to what it names */
  const named = (calls: Call[], x: number, wide: number, bend?: number) => {
    const list = [...calls].sort((a, b) => a.y - b.y);
    const set = fitBlocks(list.map((c) => c.lines), wide, room, SIZE, 3);
    const middles = stackBlocks(list.map((c) => c.y), set.blocks.map((b) => b.length * set.size * LEADING), 5,
      TOP + 2, bottom);
    return list.map((call, i) => {
      const line = `M${call.x} ${short(call.y)}${bend ? `H${bend}` : ''}L${x - 5} ${short(middles[i])}`;
      return (
        <g key={call.lines[0][0]}>
          <path d={line} fill="none" stroke={paper.surface} strokeWidth={3} />
          <path d={line} fill="none" stroke={paper.soft} strokeWidth={1} />
          <circle cx={call.x} cy={call.y} r={2.2} fill={paper.soft} stroke={paper.surface} strokeWidth={0.8} />
          {block(set.blocks[i], x, middles[i], set.size, call.colour)}
        </g>
      );
    });
  };

  /* --- the ruler, carried faintly across every column --------------------- */
  const numbers: number[] = [];
  for (let d = 0; d <= total + 1e-9; d += scale.step) numbers.push(d);
  const bars: number[] = [];
  for (let d = 0; d < total - 1e-9; d += scale.bar) bars.push(d);
  const ruler = (
    <g>
      {numbers.map((d) => (
        <line key={d} x1={50} y1={y(d)} x2={WIDTH - 10} y2={y(d)} stroke={paper.grid} strokeWidth={0.8} />
      ))}
      {numbers.filter((d) => d === total || y(total) - y(d) > 14).map((d) =>
        words(36, y(d) + 4.4, plain(d), { textAnchor: 'end', fill: paper.soft }))}
      {!numbers.includes(total) && words(36, bottom + 4.4, plain(total), { textAnchor: 'end', fontWeight: 600 })}
      {bars.map((d, i) => (
        <rect key={d} x={42} y={y(d)} width={5} height={y(d + scale.bar) - y(d)} strokeWidth={0.7}
          fill={i % 2 ? paper.surface : paper.soft} stroke={paper.soft} />
      ))}
      {words(47, TOP - 12, 'm', { textAnchor: 'end', fill: paper.muted })}
    </g>
  );

  /* --- the formation, in the driller's own words -------------------------- */
  const rows = section.lithology.filter((u) => u.top < total);
  const middle = (u: { top: number; base: number }) => (y(u.top) + y(u.base)) / 2;
  const said = fitBlocks(rows.map((u): Line[] => [[u.description, false]]), WORDS[1], room, SIZE, 4);
  const saidAt = stackBlocks(rows.map(middle), said.blocks.map((b) => b.length * said.size * LEADING), 2.6,
    TOP + 2, bottom);
  const formation = (
    <g>
      {rockColumn(paint, bands, scale, straight(ROCK[0]), straight(ROCK[1]))}
      <rect x={ROCK[0]} y={TOP} width={ROCK[1] - ROCK[0]} height={room} fill="none" stroke={paper.line} />
      {rows.map((u, i) => (
        <g key={u.top}>
          <title>{`${plain(u.top)}-${plain(u.base)} m: ${u.description}`}</title>
          <rect x={ROCK[0]} y={y(u.top)} width={WORDS[0] + WORDS[1] - ROCK[0]} height={y(u.base) - y(u.top)}
            fill="transparent" />
          {i > 0 && <line x1={ROCK[1]} y1={y(u.top)} x2={ROCK[1] + 5} y2={y(u.top)} stroke={paper.line} />}
          <path d={`M${ROCK[1] + 2} ${short(middle(u))}L${WORDS[0] - 3} ${short(saidAt[i])}`} stroke={paper.line}
            strokeWidth={0.8} />
          {block(said.blocks[i], WORDS[0], saidAt[i], said.size)}
        </g>
      ))}
    </g>
  );

  /* --- the hole, and what fills it outside the casing ---------------------- */
  const wall = (side: -1 | 1): Side => (y0, y1) => holeWall(CENTRE + side * HOLE, side, y0, y1, TOP, 1.6);
  const [wallLeft, wallRight] = [wall(-1), wall(1)];
  const calls: Call[] = [];
  const annulus = (band: [number, number], pattern: string | null, label: string, share: number) => {
    if (band[1] <= band[0]) return null;
    const [y0, y1] = [y(band[0]), y(band[1])];
    calls.push({ x: CENTRE + (CASING + HOLE) / 2, y: y0 + (y1 - y0) * share, colour: paper.ink,
      lines: [[`${label} ${interval(...band)}`, false]] });
    return (
      <g key={label}>
        {[[wallLeft, straight(CENTRE - CASING)], [straight(CENTRE + CASING), wallRight]].map(([a, b], i) => {
          const d = between(a, b, y0, y1);
          return (
            <g key={i}>
              <path d={d} fill={pattern ? patternOf(pattern).ground : '#F3EFE6'} />
              {pattern && <path d={d} fill={paint.marks(pattern, 1.5, [CENTRE, TOP])} data-pattern={pattern} />}
            </g>
          );
        })}
        {band[0] > 0 && (
          <path d={`M${CENTRE - HOLE} ${y0}H${CENTRE - CASING}M${CENTRE + CASING} ${y0}H${CENTRE + HOLE}`}
            stroke={INK} strokeWidth={0.8} />
        )}
      </g>
    );
  };
  const [pack, packName] = {
    none: [null, 'no gravel pack (formation)'],
    'formation stabiliser': ['stabiliser', 'formation stabiliser'],
    'gravel pack': ['gravel_pack', 'gravel pack'],
  }[section.annularFill] as [string | null, string];
  const hole = (
    <g>
      {rockColumn(paint, bands, scale, straight(CENTRE - HOLE - STRIP), wallLeft)}
      {rockColumn(paint, bands, scale, wallRight, straight(CENTRE + HOLE + STRIP), [CENTRE + HOLE, TOP])}
      {annulus(section.sanitarySeal, 'grout', 'cement grout', 0.38)}
      {annulus(section.backfill, 'backfill', 'backfill', 0.5)}
      {annulus(section.gravelPack, pack, packName, 0.36)}
      <path d={outline([...wallLeft(TOP, bottom), ...wallRight(TOP, bottom).reverse()])} fill="none"
        stroke="#26343B" strokeWidth={1.6} strokeLinejoin="round" />
    </g>
  );

  /* --- the casing, with the water standing in it --------------------------- */
  const rest = restLevel !== undefined && restLevel <= total ? restLevel : null;
  const pumped = pumpingLevel !== undefined && pumpingLevel <= total ? pumpingLevel : null;
  const stick = 26;
  const pipe = (y0: number, y1: number, tint: string) => [CENTRE - CASING, CENTRE + INNER].map((x) => (
    <rect key={x} x={x} y={y0} width={CASING - INNER} height={y1 - y0} fill={tint} stroke="#37444A"
      strokeWidth={0.9} />
  ));
  const level = rest !== null && (
    <g>
      <line x1={CENTRE - INNER} y1={y(rest)} x2={CENTRE + INNER} y2={y(rest)} stroke={WATER_LINE}
        strokeWidth={1.6} />
      {levelMark(CENTRE, y(rest), WATER_LINE)}
    </g>
  );
  const casing = (
    <g>
      <rect x={CENTRE - INNER} y={TOP - stick} width={INNER * 2} height={room + stick} fill="#FFFFFF" />
      {rest !== null && (
        <rect x={CENTRE - INNER} y={y(rest)} width={INNER * 2} height={bottom - y(rest)} fill={WATER} />
      )}
      {pipe(TOP - stick, TOP, PIPE)}
      <rect x={CENTRE - CASING - 5} y={TOP - stick - 5} width={CASING * 2 + 10} height={7} rx={1} fill={CAP}
        stroke={INK} strokeWidth={0.7} />
      {section.segments.filter((s) => s.kind !== 'screen').map((s) => {
        if (s.kind === 'sump') {
          calls.push({ x: CENTRE + CASING - 2, y: middle(s), colour: paper.ink,
            lines: [[`sump ${interval(s.top, s.base)}`, false]] });
        }
        return <g key={s.top}>{pipe(y(s.top), y(s.base), s.kind === 'sump' ? '#A9B4B9' : PIPE)}</g>;
      })}
      <path d={`M${CENTRE - CASING} ${bottom - 5}h${CASING * 2}v4l-4 3h${8 - CASING * 2}l-4 -3Z`} fill={CAP}
        stroke={INK} strokeWidth={0.7} />
    </g>
  );

  /* --- the screens: the only thing here that is moved ---------------------- */
  const slots = screens.map((s, i) => {
    const [y0, y1] = [y(s.top), Math.max(y(s.base), y(s.top) + 1)];
    const count = Math.max(Math.floor((y1 - y0 - 2) / 5), 0);
    calls.push({ x: CENTRE + CASING - 2, y: (y0 + y1) / 2, colour: paper.ink, lines: [
      [`screen ${i + 1}: ${interval(s.top, s.base)}`, false],
      [`${(s.base - s.top).toFixed(1)} m of ${plain(section.slotMm)} mm slots`, true],
    ] });
    return (
      <g key={i}>
        <rect x={CENTRE - CASING} y={y0} width={CASING * 2} height={y1 - y0}
          fill={rest !== null && s.base > rest ? WATER : '#FFFFFF'} />
        {pipe(y0, y1, '#BFD8EA')}
        {Array.from({ length: count }, (_, n) => {
          const at = short(y0 + (y1 - y0 - (count - 1) * 5) / 2 + n * 5);
          return (
            <g key={n}>
              <path d={`M${CENTRE - INNER + 2} ${at}h${INNER * 2 - 4}`} stroke="#7FA6C2" strokeWidth={0.8} />
              <path d={`M${CENTRE - CASING} ${at}h${CASING - INNER}M${CENTRE + INNER} ${at}h${CASING - INNER}`}
                stroke="#1F323E" strokeWidth={1.9} />
            </g>
          );
        })}
        {drag && (
          <rect x={CENTRE - CASING} y={y0} width={CASING * 2} height={y1 - y0} fill="transparent"
            className="spine-body" onPointerDown={drag.start(i, 'body')} />
        )}
      </g>
    );
  });
  const handle = (i: number, edge: Exclude<Edge, 'body'>) => {
    const { top: least, base: most, minLength } = section.screenLimits;
    const { top, base } = screens[i];
    const at = edge === 'top' ? top : base;
    const held = drag?.held?.index === i && drag.held.edge === edge;
    /* the designer joins two screens that touch, and the next one takes the
     * number of the second: its handle must not be taken for the one in use */
    return (
      <g key={`${screens.length}-${i}-${edge}`} role="slider" tabIndex={0} aria-orientation="vertical"
        className={`spine-handle${held ? ' is-held' : ''}`}
        aria-label={`${edge === 'top' ? 'Top' : 'Base'} of screen ${i + 1}, metres below ground level`}
        aria-valuemin={edge === 'top' ? least : top + minLength}
        aria-valuemax={edge === 'top' ? base - minLength : most}
        aria-valuenow={at} aria-valuetext={`${at.toFixed(1)} metres`}
        onPointerDown={drag?.start(i, edge)} onKeyDown={drag?.keyDown(i, edge)}>
        <rect x={CENTRE - CASING - 10} y={y(at) - 5} width={CASING * 2 + 20} height={10} rx={5} fill={paper.handle}
          stroke={paper.surface} />
        <path d={`M${CENTRE - 7} ${y(at) - 1.5}h14M${CENTRE - 7} ${y(at) + 1.5}h14`} stroke={paper.surface} />
      </g>
    );
  };

  /* --- the water strikes, on the left of the hole --------------------------- */
  const strikes = section.waterStrikes.filter((s) => s <= total).sort((a, b) => a - b);
  const strikeAt = stackBlocks(strikes.map(y), strikes.map(() => SIZE * 2.34), 3, TOP + 2, bottom);
  const strikeMarks = strikes.map((s, i) => {
    const tip = CENTRE - HOLE;
    const line = `M${GUTTER + 4} ${short(strikeAt[i])}L${tip - STRIP - 2} ${y(s)}H${tip - 8}`;
    return (
      <g key={s}>
        <path d={line} fill="none" stroke="#FFFFFF" strokeWidth={4} />
        <path d={line} fill="none" stroke={STRIKE} strokeWidth={2} />
        <path d={`M${tip + 1} ${y(s)}l-11 -5v10Z`} fill={STRIKE} stroke="#FFFFFF" strokeWidth={0.8} />
        {words(GUTTER, strikeAt[i] - 2.6, 'water strike', { textAnchor: 'end', fill: paper.water })}
        {words(GUTTER, strikeAt[i] + 11.8, `${plain(s)} m`, { textAnchor: 'end', fill: paper.water })}
      </g>
    );
  });

  /* --- the levels: at rest, the level the test reached, the intake ---------- */
  const mid = (TANK[0] + TANK[1]) / 2;
  const tankWide = TANK[1] - TANK[0];
  const levels: Call[] = [];
  if (pumpIntake !== undefined && pumpIntake <= total) {
    levels.push({ x: mid + 17, y: y(pumpIntake), colour: paper.ink, lines: [[intakeAt(pumpIntake), false]] });
  }
  if (rest !== null) {
    levels.push({ x: TANK[1], y: y(rest), colour: paper.water, lines: [[atRest(rest), false]] });
  }
  if (pumped !== null) {
    levels.push({ x: TANK[1], y: y(pumped), colour: paper.pumping, lines: [
      [pumpedTo(pumped), false],
      ...(stabilised === false ? [['not stabilised when the test ended', true] as Line] : []),
    ] });
  }
  const falls = rest !== null && pumped !== null && y(pumped) - y(rest) > 14;
  if (falls) {
    levels.push({ x: mid - 1, y: (y(rest) + y(pumped)) / 2, colour: paper.pumping,
      lines: [[`drawdown ${(maxDrawdown ?? pumped - rest).toFixed(2)} m`, false]] });
  }
  const tank = (
    <g>
      <rect x={TANK[0]} y={TOP} width={tankWide} height={room} fill="#FFFFFF" />
      {rest !== null && <rect x={TANK[0]} y={y(rest)} width={tankWide} height={bottom - y(rest)} fill={WATER} />}
      {rest !== null && pumped !== null && pumped > rest && (
        <rect x={TANK[0]} y={y(rest)} width={tankWide} height={y(pumped) - y(rest)} fill="#E9F3FA" />
      )}
      {pumpIntake !== undefined && pumpIntake <= total && (
        <g>
          <path d={`M${mid + 11} ${TOP}V${y(pumpIntake) - 12}`} stroke="#7C898F" strokeWidth={4} />
          <rect x={mid + 5} y={y(pumpIntake) - 14} width={12} height={14} rx={1.5} fill="#C8A052" stroke={INK}
            strokeWidth={0.8} />
          <path d={`M${mid + 7} ${y(pumpIntake) + 1.5}h8`} stroke={INK} strokeWidth={1.4} />
        </g>
      )}
      <rect x={TANK[0]} y={TOP} width={tankWide} height={room} fill="none" stroke={paper.line} />
      {rest !== null && (
        <g>
          <path d={`M${TANK[0]} ${y(rest)}H${TANK[1]}`} stroke={WATER_LINE} strokeWidth={1.8} />
          {levelMark(TANK[0] + 12, y(rest), WATER_LINE)}
        </g>
      )}
      {pumped !== null && (
        <g>
          <path d={`M${TANK[0]} ${y(pumped)}H${TANK[1]}`} stroke={PUMPED} strokeWidth={1.8}
            strokeDasharray={stabilised ? undefined : '6 3'} />
          {levelMark(TANK[0] + 12, y(pumped), PUMPED, '#FFFFFF')}
        </g>
      )}
      {falls && (
        <path d={`M${mid - 1} ${y(rest) + 2}V${y(pumped) - 3}m-3.4 -6l3.4 6l3.4 -6`} fill="none" stroke={PUMPED}
          strokeWidth={1.4} />
      )}
      {named(levels, LEVELS[0], LEVELS[1])}
      {!levels.length && !deeper.length && words(LEVELS[0], TOP + 14, 'none recorded', { fill: paper.muted })}
      {deeper.length > 0 && words(TANK[0], bottom + 20, 'deeper than the hole:', { fill: paper.soft })}
      {deeper.map(({ text, fill }, i) => words(TANK[0], bottom + 35 + i * 15, text, { fill }))}
    </g>
  );

  /* --- the ground, the headings and the key ---------------------------------- */
  const heading = { fontWeight: 600, fill: paper.soft };
  const grass: string[] = [];
  for (let g = ROCK[0] + 6; g < CENTRE + HOLE + STRIP; g += 13) {
    if (Math.abs(g - CENTRE) < HOLE + 4) continue;
    const tall = 5 + ((g * 7) % 4);
    grass.push(`M${g} ${TOP - 1}l-2.4 ${-tall}M${g} ${TOP - 1}v${-tall - 1.4}M${g} ${TOP - 1}l2.6 ${-tall}`);
  }
  const key = symbols.map((symbol, i) => {
    const x = ROCK[0] + (i % KEYS_A_ROW) * 154;
    const at = bottom + 34 + deeperRoom + Math.floor(i / KEYS_A_ROW) * 21;
    const box = { x, y: at, width: 26, height: 14 };
    return (
      <g key={symbol.key}>
        <rect {...box} fill={symbol.ground} />
        {patternOf(symbol.key).marks.length > 0 && <rect {...box} fill={paint.marks(symbol.key, 1.2, [x, at])} />}
        <rect {...box} fill="none" stroke={INK} strokeWidth={0.7} />
        {words(x + 33, at + 11.4, symbol.label, { fill: paper.soft, fontSize: 12 })}
      </g>
    );
  });
  const names = named(calls, CALLS[0], CALLS[1], CENTRE + HOLE + STRIP + 5);

  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} className="spine-drawing"
      ref={drag?.claim} data-metres={scale.metres(1)} fontFamily={FACES} role={drag ? 'group' : 'img'}
      aria-label="The borehole on one depth axis">
      <defs>{paint.defs}</defs>
      <rect width={WIDTH} height={HEIGHT} fill={paper.surface} />
      {words(16, 24, 'Depth and formation', heading)}
      {words(CENTRE, 24, 'Construction', { ...heading, textAnchor: 'middle' })}
      {words(TANK[0], 24, 'Water levels', heading)}
      {ruler}
      <path d={`M${ROCK[0]} ${TOP}H${CENTRE - HOLE}M${CENTRE + HOLE} ${TOP}h${STRIP}`} stroke={SOIL} strokeWidth={2.4} />
      <path d={grass.join('')} stroke={GRASS} fill="none" />
      {formation}
      {hole}
      {casing}
      {level}
      {slots}
      {rest !== null && screens.some((s) => s.top < rest && s.base > rest) && level}
      {names}
      {strikeMarks}
      {tank}
      {words(CENTRE, bottom + 20, `drilled to ${plain(total)} m`, { textAnchor: 'middle' })}
      {key}
      {drag && screens.flatMap((_, i) => [handle(i, 'top'), handle(i, 'base')])}
    </svg>
  );
}
