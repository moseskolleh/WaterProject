import type { PiperData } from '../../domain/view';

/**
 * Trilinear Piper plot, drawn from the milliequivalents the ionic balance
 * already computed.
 *
 * The construction only works when the gap between the triangles equals their
 * side: that is what puts the diamond's lower vertex at apex height and makes
 * the 60-degree projection rays land where they should.
 */

const SIDE = 110;
const RISE = (SIDE * Math.sqrt(3)) / 2;
const LEFT = 26;
const RIGHT = LEFT + 2 * SIDE;
const MIDDLE = LEFT + 1.5 * SIDE;
const BASE = 12 + 3 * RISE;
const WIDTH = 3 * SIDE + 2 * LEFT;
const HEIGHT = BASE + 20;

type P = [x: number, y: number];
const at = ([x, y]: P) => `${x.toFixed(1)} ${y.toFixed(1)}`;
/** The lines of a figure at 20, 40, 60 and 80%, from one side to another. */
const grid = (from: [P, P], to: [P, P]) => [0.2, 0.4, 0.6, 0.8].map((f) => {
  const along = ([a, b]: [P, P]): P => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  return `M${at(along(from))}L${at(along(to))}`;
}).join('');

function outline(corners: P[]) {
  return `M${corners.map(at).join('L')}Z`;
}

export function PiperDiagram({ data }: { data: PiperData }) {
  const p = data.percent;
  const cation: P = [LEFT + (p.naK + p.mg / 2) * SIDE, BASE - p.mg * RISE];
  const anion: P = [RIGHT + (p.cl + p.so4 / 2) * SIDE, BASE - p.so4 * RISE];
  /* up from the cations at 60 degrees and up from the anions at 60 the other
   * way: where the two rays meet */
  const steep = Math.sqrt(3);
  const x = (cation[1] - anion[1] + steep * (cation[0] + anion[0])) / (2 * steep);
  const water: P = [x, cation[1] - steep * (x - cation[0])];

  const triangles = [LEFT, RIGHT].map((x0): [P, P, P] => [[x0, BASE], [x0 + SIDE, BASE], [x0 + SIDE / 2, BASE - RISE]]);
  const [foot, east, top, west]: P[] = [
    [MIDDLE, BASE - RISE], [MIDDLE + SIDE / 2, BASE - 2 * RISE], [MIDDLE, BASE - 3 * RISE],
    [MIDDLE - SIDE / 2, BASE - 2 * RISE],
  ];
  const slanted = (x0: number, turn: number, text: string) => (
    <text transform={`translate(${x0} ${BASE - 2.5 * RISE}) rotate(${turn})`} textAnchor="middle">{text}</text>
  );

  return (
    <svg className="plot" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" fill="none"
      aria-label="Piper diagram of the water sample">
      <g stroke="var(--hair)">
        {triangles.map(([a, b, c]) => (
          <path key={a[0]} d={grid([a, c], [b, c]) + grid([a, b], [c, b]) + grid([b, a], [c, a])} />
        ))}
        <path d={grid([foot, west], [east, top]) + grid([foot, east], [west, top])} />
      </g>
      <g stroke="var(--muted)">
        {triangles.map((corners) => <path key={corners[0][0]} d={outline(corners)} />)}
        <path d={outline([foot, east, top, west])} />
      </g>
      <path d={`M${at(cation)}L${at(water)}L${at(anion)}`} stroke="var(--accent)" strokeDasharray="3 3" />
      <g fill="var(--accent)" stroke="var(--panel)" strokeWidth={1.5}>
        {[cation, anion].map((point, i) => <circle key={i} cx={point[0]} cy={point[1]} r={4} />)}
        <circle cx={water[0]} cy={water[1]} r={6} />
      </g>
      <g fill="var(--soft)" fontSize={11}>
        <text x={LEFT} y={BASE + 14} textAnchor="middle">Ca</text>
        <text x={LEFT + SIDE} y={BASE + 14} textAnchor="middle">Na+K</text>
        <text x={LEFT + SIDE / 2 - 7} y={BASE - RISE - 4} textAnchor="end">Mg</text>
        <text x={RIGHT} y={BASE + 14} textAnchor="middle">HCO₃</text>
        <text x={RIGHT + SIDE} y={BASE + 14} textAnchor="middle">Cl</text>
        <text x={RIGHT + SIDE / 2 + 7} y={BASE - RISE - 4}>SO₄</text>
        {slanted(MIDDLE - SIDE / 4 - 9, -60, 'SO₄ + Cl →')}
        {slanted(MIDDLE + SIDE / 4 + 9, 60, '← Ca + Mg')}
      </g>
    </svg>
  );
}
