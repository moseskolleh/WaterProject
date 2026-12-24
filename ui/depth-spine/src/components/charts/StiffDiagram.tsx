import type { PiperData } from '../../domain/view';

/** Stiff diagram: the shape of the water, in meq/L from the ionic balance. */
const WIDTH = 360;
const HEIGHT = 158;
const MIDDLE = WIDTH / 2;
const HALF = 124;
const ROW = 36;
const TOP = 22;

export function StiffDiagram({ data }: { data: PiperData }) {
  const m = data.meq;
  const rows: { left: [string, number]; right: [string, number] }[] = [
    { left: ['Na+K', m.naK], right: ['Cl', m.cl] },
    { left: ['Ca', m.ca], right: ['HCO₃ + CO₃', m.hco3] },
    { left: ['Mg', m.mg], right: ['SO₄', m.so4] },
  ];
  const peak = Math.max(...rows.flatMap((r) => [r.left[1], r.right[1]]), 0.1);
  /* up to a saturated brine, about 6,000 meq/L; sea water has 550 of chloride */
  const step = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000]
    .find((s) => peak <= s * 2) ?? 5000;
  const x = (meq: number) => MIDDLE + (meq / (step * 2)) * HALF;
  const y = (i: number) => TOP + i * ROW;
  const foot = y(rows.length - 1) + 16;
  const corners = [
    ...rows.map((r, i) => `${x(-r.left[1])} ${y(i)}`),
    ...rows.map((r, i) => `${x(r.right[1])} ${y(i)}`).reverse(),
  ];

  return (
    <svg className="plot" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" fill="none"
      aria-label="Stiff diagram of the water sample">
      <g stroke="var(--hair)">
        {rows.map((r, i) => <path key={r.left[0]} d={`M${MIDDLE - HALF} ${y(i)}h${HALF * 2}`} />)}
        {[-2, -1, 1, 2].map((n) => <path key={n} d={`M${x(n * step)} ${TOP - 10}V${foot}`} />)}
      </g>
      <path d={`M${corners.join('L')}Z`} fill="var(--accent)" fillOpacity={0.3} stroke="var(--accent)"
        strokeWidth={1.6} strokeLinejoin="round" />
      <path d={`M${MIDDLE} ${TOP - 10}V${foot}`} stroke="var(--muted)" />
      <g fill="var(--soft)" fontSize={11}>
        {rows.map((r, i) => (
          <g key={r.left[0]}>
            <text x={MIDDLE - HALF - 8} y={y(i) + 4} textAnchor="end">{r.left[0]}</text>
            {r.right[0].split(/ (?=\+)/).map((name, k) => (
              <text key={name} x={MIDDLE + HALF + 8} y={y(i) + 4 + k * 13}>{name}</text>
            ))}
          </g>
        ))}
        {[-2, -1, 0, 1, 2].map((n) => (
          <text key={n} x={x(n * step)} y={foot + 14} textAnchor="middle">
            {Math.abs(n * step).toLocaleString('en-GB')}
          </text>
        ))}
        <text x={MIDDLE - HALF / 2} y={foot + 31} textAnchor="middle">cations</text>
        <text x={MIDDLE} y={foot + 31} textAnchor="middle">meq/L</text>
        <text x={MIDDLE + HALF / 2} y={foot + 31} textAnchor="middle">anions</text>
      </g>
    </svg>
  );
}
