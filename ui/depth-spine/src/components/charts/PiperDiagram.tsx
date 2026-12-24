import { textWidth } from '../../domain/lettering';
import type { PiperData } from '../../domain/view';

/**
 * Trilinear Piper plot, laid out as the browser app draws it on a phone
 * (web/src/gwt-charts/060-quality-figures.js): every side is numbered and says
 * what it counts and which way, and each quarter of the diamond names its
 * water.
 *
 * The construction is worked out in sides of a triangle, up from the foot of
 * the two triangles; `at` puts it on the sheet.
 */
const WIDTH = 380;
const SIDE = 121;
const RISE = Math.sqrt(3) / 2;
/** Between the two triangles. It sets where the diamond stands, and holds the
 * names of the two sides that face it. */
const GAP = 0.38;
const BASE = 14 + 2 * RISE * (1 + GAP / 2) * SIDE;
const HEIGHT = BASE + 56;
const SIZE = 11;

type P = [x: number, y: number];
const at = ([x, y]: P): P => [WIDTH / 2 + (x - 1 - GAP / 2) * SIDE, BASE - y * SIDE];
const line = (...points: P[]) => `M${points.map((p) => at(p).map((v) => v.toFixed(1)).join(' ')).join('L')}`;
const along = (a: P, b: P, percent: number): P =>
  [a[0] + ((b[0] - a[0]) * percent) / 100, a[1] + ((b[1] - a[1]) * percent) / 100];

/** Where a water with these shares of the anions and the cations plots. */
const diamond = (so4Cl: number, caMg: number): P =>
  [1 + GAP / 2 + (so4Cl - caMg) / 2, RISE * (GAP + so4Cl + caMg)];

const [CA, NA, MG]: P[] = [[0, 0], [1, 0], [0.5, RISE]];
const [HCO3, CL, SO4]: P[] = [[1 + GAP, 0], [2 + GAP, 0], [1.5 + GAP, RISE]];
const [FOOT, EAST, TOP, WEST] = [diamond(0, 0), diamond(1, 0), diamond(1, 1), diamond(0, 1)];

const MARKS = [20, 40, 60, 80];

/** Every numbered side: where it reads 0 and 100%, the way its grid lines
 * leave the frame, which is where a number has to stand for the eye to take
 * it down the right line, the turn of its name, and the name with the arrow
 * it grows along. */
const SIDES: { zero: P; full: P; out: P; turn: number; name: string }[] = [
  { zero: NA, full: CA, out: [0.5, RISE], turn: 0, name: '← Ca' },
  { zero: CA, full: MG, out: [-1, 0], turn: -60, name: 'Mg →' },
  { zero: MG, full: NA, out: [0.5, -RISE], turn: 60, name: 'Na + K →' },
  { zero: HCO3, full: CL, out: [-0.5, RISE], turn: 0, name: 'Cl →' },
  { zero: SO4, full: HCO3, out: [-0.5, -RISE], turn: -60, name: '← HCO₃ + CO₃' },
  { zero: CL, full: SO4, out: [1, 0], turn: 60, name: '← SO₄' },
  { zero: WEST, full: TOP, out: [-0.5, -RISE], turn: -60, name: 'SO₄ + Cl →' },
  { zero: EAST, full: TOP, out: [0.5, -RISE], turn: 60, name: '← Ca + Mg' },
];

/** The quarters of the diamond and the water each holds. */
const WATERS: { middle: P; name: string[] }[] = [
  { middle: diamond(0.25, 0.75), name: ['Ca-Mg-', 'HCO₃'] },
  { middle: diamond(0.75, 0.25), name: ['Na-Cl'] },
  { middle: diamond(0.75, 0.75), name: ['Ca-Mg-', 'Cl-SO₄'] },
  { middle: diamond(0.25, 0.25), name: ['Na-HCO₃'] },
];

/** The lines that part the quarters. */
const PARTS: [P, P][] = [[diamond(0.5, 0), diamond(0.5, 1)], [diamond(0, 0.5), diamond(1, 0.5)]];

/** Whether the line from `a` to `b` passes through the box about (x, y). */
function passesBox(a: P, b: P, [x, y]: P, halfWidth: number, halfHeight: number): boolean {
  let enter = 0;
  let leave = 1;
  return [[a[0], b[0], x, halfWidth], [a[1], b[1], y, halfHeight]].every(([from, to, middle, half]) => {
    const [along, near, far] = [to - from, middle - half - from, middle + half - from];
    if (Math.abs(along) < 1e-9) return near < 0 && far > 0;
    enter = Math.max(enter, Math.min(near / along, far / along));
    leave = Math.min(leave, Math.max(near / along, far / along));
    return enter < leave;
  });
}

/**
 * Where the name of a quarter is written: the nearest place to its middle
 * that is clear of the sample, then in the inner half of the quarter, so that
 * nobody reads it as the name of the next one, then clear of the lines, or of
 * as many as can be, a line that touches the margin of the name counting for
 * half. It is never over a side of the diamond, where the numbers stand.
 */
function namePlace(name: string[], [x, y]: P, sample: P, lines: [P, P][]): P {
  const middle = diamond(0.5, 0.5);
  const halfWidth = (Math.max(...name.map((words) => textWidth(words, SIZE))) / 2 + 2) / SIDE;
  const halfHeight = (6 * name.length) / SIDE;
  let best = { place: [x, y] as P, cost: Infinity };
  for (let across = -10; across <= 10; across += 1) {
    for (let rise = -16; rise <= 16; rise += 1) {
      const place: P = [x + across / 50, y + rise / 50];
      /* the diamond is 1 wide and the root of 3 high, a quarter half that */
      const out = Math.abs(across) / 50 / 0.25 + Math.abs(rise) / 50 / (RISE / 2);
      if (out > 1 || (Math.abs(place[0] - middle[0]) + halfWidth) / 0.5 +
        (Math.abs(place[1] - middle[1]) + halfHeight) / RISE > 1) continue;
      const cost = Math.hypot(across, rise) / 50 + (out > 0.5 ? 5 : 0) +
        (passesBox(sample, sample, place, halfWidth + 8 / SIDE, halfHeight + 8 / SIDE) ? 10 : 0) +
        [0, 2 / SIDE].reduce((struck, margin) => struck + 0.5 * lines.filter(([a, b]) =>
          passesBox(a, b, place, halfWidth - margin, halfHeight - margin)).length, 0);
      if (cost < best.cost - 1e-9) best = { place, cost };
    }
  }
  return best.place;
}

export function PiperDiagram({ data }: { data: PiperData }) {
  /* of the ions plotted, as the other two apps count them: of all the ions,
   * nitrate and iron included, the three shares do not make 100% */
  const { ca, mg, naK, hco3, cl, so4 } = data.meq;
  const cations = ca + mg + naK || 1;
  const anions = hco3 + cl + so4 || 1;
  const cation: P = [(naK + mg / 2) / cations, (mg / cations) * RISE];
  const anion: P = [1 + GAP + (cl + so4 / 2) / anions, (so4 / anions) * RISE];
  const water = diamond((cl + so4) / anions, (ca + mg) / cations);
  const ways: [P, P][] = [[cation, water], [water, anion]];
  const dot = (point: P) =>
    <circle cx={at(point)[0]} cy={at(point)[1]} r={point === water ? 5 : 4} data-sample="" />;

  return (
    <svg className="plot" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" fill="none"
      aria-label="Piper diagram of the water sample">
      <g stroke="var(--hair)">
        {[[CA, NA, MG], [HCO3, CL, SO4]].map(([a, b, c]) => (
          <path key={a[0]} d={MARKS.map((f) => line(along(a, c, f), along(b, c, f)) +
            line(along(a, b, f), along(c, b, f)) + line(along(b, a, f), along(c, a, f))).join('')} />
        ))}
        <path d={MARKS.map((f) => line(along(FOOT, WEST, f), along(EAST, TOP, f)) +
          line(along(FOOT, EAST, f), along(WEST, TOP, f))).join('')} />
      </g>
      {PARTS.map((part, i) => (
        <path key={i} d={line(...part)} stroke="var(--muted)" strokeDasharray="4 3" strokeOpacity={0.7} data-way="" />
      ))}
      {ways.map((way, i) => (
        <path key={i} d={line(...way)} stroke="var(--accent)" strokeDasharray="3 3" data-way="" />
      ))}
      {/* the letters stand on the lines, which stop short of them */}
      <g fontSize={SIZE} textAnchor="middle" dominantBaseline="central" stroke="var(--panel)"
        strokeWidth={3} strokeLinejoin="round" paintOrder="stroke">
        <g fill="var(--muted)">
          {SIDES.flatMap(({ zero, full, out, name }) => MARKS.map((f) => {
            const [x, y] = at(along(zero, full, f));
            /* a little farther off where the mark of a water on the side would touch it */
            const touched = out[1] !== 0 && [cation, water, anion].map(at).some((mark) =>
              Math.abs(mark[0] - x - out[0] * 9.5) < 13 && Math.abs(mark[1] - y - out[1] * 9.5) < 11);
            const off = touched ? 15 : 9.5;
            return (
              <text key={name + f} x={x + out[0] * off} y={y + out[1] * off}
                textAnchor={out[1] ? 'middle' : out[0] < 0 ? 'end' : 'start'}>{f}</text>
            );
          }))}
          {WATERS.map(({ middle, name }) => {
            const [x, y] = at(namePlace(name, middle, water, [...ways, ...PARTS]));
            return name.map((words, i) => (
              <text key={words} x={x} y={y + (i - (name.length - 1) / 2) * 12} data-field="">{words}</text>
            ));
          })}
        </g>
        <g fill="var(--soft)">
          {SIDES.map(({ zero, full, turn, name }) => {
            /* along the side, outside its numbers */
            const [x, y] = at(along(zero, full, 50));
            const away = turn ? [Math.sign(turn) * RISE * 30, -15] : [0, 30];
            return (
              <text key={name} transform={`translate(${(x + away[0]).toFixed(1)} ${(y + away[1]).toFixed(1)}) rotate(${turn})`}>
                {name}
              </text>
            );
          })}
          <text x={at([0.5, 0])[0]} y={BASE + 48} fontWeight={600}>Cations (% of meq/L)</text>
          <text x={at([1.5 + GAP, 0])[0]} y={BASE + 48} fontWeight={600}>Anions (% of meq/L)</text>
        </g>
      </g>
      <g stroke="var(--muted)">
        {[[CA, NA, MG], [HCO3, CL, SO4], [FOOT, EAST, TOP, WEST]].map((corners) => (
          <path key={corners[0].join()} d={`${line(...corners, corners[0])}Z`} data-outline="" />
        ))}
      </g>
      <g fill="var(--accent)" stroke="var(--panel)" strokeWidth={1.5}>
        {dot(cation)}
        {dot(anion)}
        {dot(water)}
      </g>
    </svg>
  );
}
