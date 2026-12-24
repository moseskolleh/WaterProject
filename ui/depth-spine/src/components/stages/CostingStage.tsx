import { download, printed, usd } from '../../domain/text';
import type { CostingBlock, SpineView } from '../../domain/view';
import { Card, Flags, Metric, Metrics, Rows } from '../parts';
import { SignOff, type SignOffProps } from '../SignOff';

const quantity = (n: number, unit: string) =>
  /^m[3³]$/.test(unit) ? n.toFixed(2) : Number.isInteger(n) ? String(n) : n.toFixed(1);

/** A unit cost to the cent where it is not whole dollars: a km costs 2.50. */
const rate = (n: number) => (Number.isInteger(n) ? usd(n) : n.toFixed(2));

/** Quantities the design drives, so the analyst can see what moved with it. */
const DESIGN_DRIVEN = /casing|screen|gravel|grout|seal|drill/i;

const STAGE_COLOURS = [
  'oklch(0.72 0.13 190)',
  'oklch(0.68 0.13 245)',
  'oklch(0.72 0.13 145)',
  'oklch(0.82 0.13 105)',
  'oklch(0.78 0.14 70)',
  'oklch(0.68 0.14 40)',
  'oklch(0.66 0.15 15)',
  'oklch(0.7 0.12 305)',
];

/** The bill of quantities as a spreadsheet opens it. */
function bill(c: CostingBlock): string {
  const cell = (value: string | number) => {
    const text = String(value);
    return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  const rows: (string | number)[][] = [
    ['Stage', 'Code', 'Item', 'Unit', 'Quantity', 'Unit cost (US$)', 'Amount (US$)', 'Note'],
    ...c.items.map((i) => [
      i.stage, i.code, i.item, printed(i.unit), i.quantity, i.unitCost, i.amount.toFixed(2), i.note,
    ]),
    ...([
      ['Direct works cost', c.directCost],
      [`Overheads, ${c.overheadsPercent}%`, c.overheads],
      ['Cost to build', c.totalCost],
      [`Margin, ${c.marginPercent}%`, c.margin],
      ['Price to client', c.price],
    ] as const).map(([label, amount]) => ['', '', label, '', '', '', amount.toFixed(2), '']),
  ];
  /* the mark at the start tells Excel the file is UTF-8, for the m³ */
  return `\uFEFF${rows.map((row) => row.map(cell).join(',')).join('\r\n')}\r\n`;
}

export function CostingStage({ view, signOff }: { view: SpineView; signOff: SignOffProps }) {
  const { costing: c, site } = view;
  const stages = [...new Set(c.items.map((i) => i.stage))];
  const colour = (stage: string) => STAGE_COLOURS[stages.indexOf(stage) % STAGE_COLOURS.length];
  const swatch = (stage: string) => <i className="swatch" style={{ background: colour(stage) }} />;
  const basis = c.quantityBasis;
  const length = (m: number | null) => (m === null ? '—' : `${m} m`);

  return (
    <div className="stage">
      <Metrics>
        <Metric label="Direct cost">US$ {usd(c.directCost)}</Metric>
        <Metric label="Cost to build" note={`with ${c.overheadsPercent}% overheads`}>US$ {usd(c.totalCost)}</Metric>
        <Metric label="Price to client" note={`with ${c.marginPercent}% margin`}>US$ {usd(c.price)}</Metric>
        <Metric label="Per metre" note="at cost">US$ {usd(c.costPerMetre)}</Metric>
      </Metrics>

      <div className="sheet">
        <table>
          <thead>
            <tr>
              <th>Item</th>
              <th>Unit</th>
              <th className="number">Quantity</th>
              <th className="number">Unit cost, US$</th>
              <th className="number">Amount, US$</th>
            </tr>
          </thead>
          {stages.map((stage) => {
            const lines = c.items.filter((i) => i.stage === stage);
            return (
              <tbody key={stage}>
                <tr className="is-stage">
                  <th colSpan={4} scope="rowgroup">{swatch(stage)}{stage}</th>
                  <td className="number">{usd(lines.reduce((sum, l) => sum + l.amount, 0))}</td>
                </tr>
                {lines.map((l) => (
                  <tr key={l.code}>
                    <td>
                      {printed(l.item)}
                      {l.note && <small>{printed(l.note)}</small>}
                    </td>
                    <td>{printed(l.unit)}</td>
                    <td className={`number${DESIGN_DRIVEN.test(l.item) ? ' is-derived' : ''}`}>
                      {quantity(l.quantity, l.unit)}
                    </td>
                    <td className="number">{rate(l.unitCost)}</td>
                    <td className="number">{usd(l.amount)}</td>
                  </tr>
                ))}
              </tbody>
            );
          })}
          <tfoot>
            <tr>
              <th colSpan={4} scope="row">Direct works cost</th>
              <td className="number">{usd(c.directCost)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      <div className="under">
        <p>
          The quantities in <span className="is-derived">blue-green</span> come from the design and move with the
          screens on the section. The unit costs are the contractor's cost from the toolkit's rate table, not the
          price: overheads and margin are added once, below.
        </p>
        <div className="actions">
          <button type="button" onClick={() => download(bill(c), 'text/csv', 'csv', site.community,
            site.boreholeRef, 'bill-of-quantities')}>
            Save the bill (CSV)
          </button>
        </div>
      </div>

      <div className="cards">
        <Card title="Price to client" tone="accent">
          <p className="figure"><small>US$</small> {usd(c.price)}</p>
          <p>
            Direct cost {usd(c.directCost)} and overheads {usd(c.overheads)} make a cost
            of {usd(c.totalCost)}. The margin adds {usd(c.margin)}.
            {c.contingencyPercent > 0 &&
              ` The client's own ${c.contingencyPercent}% contingency is shown on the Costing page, outside the price.`}
          </p>
          <p>SLE {usd(c.price * c.exchangeRate)} at {c.exchangeRate} to the dollar.</p>
        </Card>
        <Card title="By stage">
          <div className="split" aria-hidden="true">
            {c.byStage.map((s) => <i key={s.label} style={{ width: `${s.share}%`, background: colour(s.label) }} />)}
          </div>
          <dl className="rows">
            {c.byStage.map((s) => (
              <div key={s.label}>
                <dt>{swatch(s.label)}{s.label}</dt>
                <dd>{usd(s.amount)} · {s.share}%</dd>
              </div>
            ))}
          </dl>
        </Card>
        <Card title="By category">
          <Rows rows={c.byCategory.map((r) => [r.label, `${usd(r.amount)} · ${r.share}%`])} />
        </Card>
        <Card title="Quantities from the design">
          <Rows rows={[
            ['Total depth', length(basis.totalDepthM)],
            ['Plain casing', length(basis.casingM)],
            ['Screen', length(basis.screenM)],
            ['Gravel pack interval', length(basis.gravelIntervalM)],
            ['Overburden', length(basis.overburdenM)],
          ]} />
        </Card>
        {c.assumptions.length > 0 && (
          <Card title="Assumed where the design is silent">
            <ul>{c.assumptions.map((a) => <li key={a}>{printed(a)}</li>)}</ul>
          </Card>
        )}
        <Card title="Flags on this estimate">
          <Flags flags={c.flags} empty="No flags raised on the estimate." />
        </Card>
      </div>

      <SignOff key="costing" {...signOff} stage="costing" what="the price"
        clean={c.flags.every((f) => f.level === 'info')}
        override={{
          kind: 'number',
          label: 'Price to client',
          unit: 'US$',
          start: Math.round(c.price),
          step: 50,
          format: (n) => `US$ ${usd(n)}`,
        }} />
    </div>
  );
}
