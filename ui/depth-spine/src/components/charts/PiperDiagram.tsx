import { textWidth } from '../../domain/lettering';
import type { PiperData } from '../../domain/view';

/**
 * Trilinear Piper plot, laid out as the browser app draws it
 * (web/src/gwt-charts/060-quality-figures.js): every side is numbered and says
 * what it counts and which way, and each quarter of the diamond names its
 * water.
 *
 * The construction is worked out in sides of a triangle, up from the foot of
 * the two triangles; `at` puts it on the sheet.
 */
const WIDTH = 380;
const SIDE = 123;
const RISE = Math.sqrt(3) / 2;
/** Between the two triangles. It sets where the diamond stands, and holds the
 * names of the two sides that face it. */
const GAP = 0.34;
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
  { zero: SO4, full: HCO3, out: [-0.5, -RISE], turn: -60, name: '← HCO₃' },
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

/**
 * Where the name of a quarter is written: the nearest place to its middle
 * that is clear of the sample, where there is one, and never over a side of
 * the diamond, where the numbers stand.
 */
function namePlace(name: string[], [x, y]: P, sample: P): P {
  const middle = diamond(0.5, 0.5);
  const halfWidth = (Math.max(...name.map((words) => textWidth(words, SIZE))) / 2 + 1) / SIDE;
  const halfHeight = (6 * name.length) / SIDE;
  const places = [0, -0.12, 0.12, -0.2, 0.2].map((shift) => {
    /* the diamond is 1 wide and the root of 3 high. A name that would cross a
     * side slides along towards the middle. */
    const slide = Math.max(0, ((Math.abs(x - middle[0]) + halfWidth) / 0.5 +
      (Math.abs(y + shift - middle[1]) + halfHeight) / RISE - 1) / 2);
    const place: P = [x + Math.sign(middle[0] - x) * slide, y + shift];
    const covers = Math.abs(sample[0] - place[0]) < halfWidth + 8 / SIDE &&
      Math.abs(sample[1] - place[1]) < halfHeight + 8 / SIDE;
    return { place, fits: slide <= Math.abs(x - middle[0]) / 2, cost: (covers ? 10 : 0) + Math.abs(shift) + slide };
  });
  return places.filter((p) => p.fits).sort((a, b) => a.cost - b.cost)[0]?.place ?? [x, y];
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
  const dot = (point: P) => <circle cx={at(point)[0]} cy={at(point)[1]} r={point === water ? 5 : 4} />;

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
      <path d={line(diamond(0.5, 0), diamond(0.5, 1)) + line(diamond(0, 0.5), diamond(1, 0.5))}
        stroke="var(--muted)" strokeDasharray="4 3" strokeOpacity={0.7} />
      <g stroke="var(--muted)">
        {[[CA, NA, MG], [HCO3, CL, SO4], [FOOT, EAST, TOP, WEST]].map((corners) => (
          <path key={corners[0].join()} d={`${line(...corners)}Z`} />
        ))}
      </g>
      <g fontSize={SIZE} textAnchor="middle" dominantBaseline="central">
        <g fill="var(--muted)">
          {SIDES.flatMap(({ zero, full, out, name }) => MARKS.map((f) => {
            const [x, y] = at(along(zero, full, f));
            return (
              <text key={name + f} x={x + out[0] * 9.5} y={y + out[1] * 9.5}
                textAnchor={out[1] ? 'middle' : out[0] < 0 ? 'end' : 'start'}>{f}</text>
            );
          }))}
          {WATERS.map(({ middle, name }) => {
            const [x, y] = at(namePlace(name, middle, water));
            return name.map((words, i) => (
              <text key={words} x={x} y={y + (i - (name.length - 1) / 2) * 12} stroke="var(--panel)"
                strokeWidth={3} paintOrder="stroke">{words}</text>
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
      <path d={line(cation, water, anion)} stroke="var(--accent)" strokeDasharray="3 3" />
      <g fill="var(--accent)" stroke="var(--panel)" strokeWidth={1.5}>
        {dot(cation)}
        {dot(anion)}
        {dot(water)}
      </g>
    </svg>
  );
}
