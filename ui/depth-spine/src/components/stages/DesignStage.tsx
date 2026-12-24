import { useId, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { download, metres, printed } from '../../domain/text';
import type { SpineView, YieldBlock } from '../../domain/view';
import { drawSpine, PRINT, SCREEN } from '../drawSpine';
import { Card, Flags, Metric, Metrics, Rows } from '../parts';
import { SignOff, type SignOffProps } from '../SignOff';
import { useScreenDrag, type Interval } from '../useScreenDrag';

interface Props {
  view: SpineView;
  /** Where the screens were left, until Python has the design for them. */
  moved: Interval[] | null;
  readOnly: boolean;
  onPlace: (screens: Interval[] | null) => void;
  signOff: SignOffProps;
}

export function DesignStage({ view, moved, readOnly, onPlace, signOff }: Props) {
  const { section, design, site } = view;
  const id = `spine${useId().replace(/[^\w-]/g, '')}`;
  const [preview, setPreview] = useState<Interval[] | null>(null);
  const placed = moved ?? design.screens;
  const screens = preview ?? placed;
  const drag = useScreenDrag({
    screens,
    placed,
    limits: section.screenLimits,
    onPreview: setPreview,
    onCommit: (next) => {
      setPreview(null);
      onPlace(next);
    },
  });

  /* While a screen is in hand, or the keys have not rested, the figures beside
   * the drawing are of the design before. A signature given then went with the
   * move that came after it. */
  const busy = signOff.busy || preview !== null;

  /* A move that still waits for the keys to rest does not come after this. */
  const back = () => {
    drag.forget();
    setPreview(null);
    onPlace(null);
  };

  /* The section as it is printed: the same drawing on white paper. */
  const save = () => {
    const holder = document.createElement('div');
    const root = createRoot(holder);
    flushSync(() => root.render(drawSpine({ section, screens, paper: PRINT, id: 'section' })));
    const svg = new XMLSerializer().serializeToString(holder.firstElementChild!);
    root.unmount();
    download(svg, 'image/svg+xml', 'svg', site.community, site.boreholeRef, 'section');
  };

  return (
    <div className="stage">
      <Metrics>
        <Metric label="Drilled">{metres(section.totalDepth)} m</Metric>
        <Metric label="Water strikes">
          {section.waterStrikes.length ? `${section.waterStrikes.map(metres).join(', ')} m` : 'none'}
        </Metric>
        <Metric label="Screened" note={`${design.screenShare}% of the hole`}>{design.totalScreenM} m</Metric>
        <Metric label="Casing" note={`${section.slotMm} mm slots`}>
          {section.casingDiameterIn}″ {section.casingMaterial}
        </Metric>
      </Metrics>

      <div className="sheet" aria-busy={signOff.busy}>
        {drawSpine({ section, screens, paper: SCREEN, id, drag: readOnly ? undefined : drag })}
      </div>
      <div className="under">
        <p>
          {readOnly
            ? 'The screens are set below the workspace in this version. The section, the flags and the bill of ' +
              'quantities all come from the same design.'
            : 'Drag a screen or one of its handles, or focus a handle and use the arrow keys: 0.1 m a press, 1 m ' +
              'with Shift. The toolkit then works the design out again: the casing string, the annulus, the flags ' +
              'and the bill of quantities.'}
        </p>
        <div className="actions">
          <span role="status">{signOff.busy ? 'working the design out again…' : ''}</span>
          {view.edited && !readOnly && (
            <button type="button" onClick={back}>Back to the generated design</button>
          )}
          <button type="button" onClick={save}>Save the drawing (SVG)</button>
        </div>
      </div>

      <div className="cards">
        <SafeYield y={design.yield} intake={section.levels.pumpIntake}
          moved={design.flags.some((f) => f.code === 'pump_intake_moved')} />
        {design.yield.methods && design.yield.methods.length > 0 && (
          <Card title="Transmissivity by method, m²/day">
            <Rows rows={design.yield.methods.map((m) => [m.label, m.transmissivity ?? '—'])}
              total={['Preferred', design.yield.transmissivity ?? '—']} />
          </Card>
        )}
        <Card title="Design basis">
          <ul>{design.basis.map((b) => <li key={b}>{printed(b)}</li>)}</ul>
        </Card>
        <Card title="Flags on this design">
          <Flags flags={design.flags} empty="No flags raised on the design or the test." />
        </Card>
      </div>

      <SignOff {...signOff} busy={busy} stage="design" what="the design"
        clean={design.flags.every((f) => f.level === 'info')}
        override={{
          kind: 'number',
          label: 'Certified safe yield',
          unit: 'm³/h',
          start: design.yield.safeYieldM3PerH ?? 0,
          step: 0.01,
          format: (n) => `${n} m3/h`,
        }} />
    </div>
  );
}

/** The safe yield is a band, never a bare number. */
function SafeYield({ y, intake, moved }: { y: YieldBlock; intake?: number; moved: boolean }) {
  const title = 'Recommended safe yield';
  if (y.pending) {
    return (
      <Card title={title} tone="warn">
        <p className="figure is-text">Pending</p>
        <p>{y.pending}</p>
      </Card>
    );
  }
  const { safeYieldM3PerH: safe, lowM3PerH: low, highM3PerH: high } = y;
  /* the intake beside a design is the design's: it may have moved the depth
   * the yield asks for out of a screen and into plain casing, and the
   * drought-year low may have asked for a deeper one */
  const depth = intake ?? y.pumpDepthM;
  return (
    <Card title={title} tone="accent">
      <p className="figure">{safe} <small>m³/h</small></p>
      {safe != null && low != null && high != null && high > low && (
        <div className="band">
          <span>{low}</span>
          <i><b style={{ left: `${Math.min(Math.max((safe - low) / (high - low), 0), 1) * 100}%` }} /></i>
          <span>{high}</span>
        </div>
      )}
      <p>
        Projected to {y.designPeriodDays} days with a safety factor of {y.safetyFactor}. The band is the plausible
        range over the assumptions it rests on.
      </p>
      {depth != null && (
        <p>
          Pump intake at {depth} m
          {y.pumpDepthM != null && depth !== y.pumpDepthM &&
            `, ${moved ? 'moved into plain casing from' : 'set for the drought-year low, deeper than'} the ` +
              `${y.pumpDepthM} m the yield asks for`}.
        </p>
      )}
      <details>
        <summary>What it is worked out from</summary>
        <p>{printed(`${y.basis} ${y.envelopeBasis}`)}</p>
      </details>
    </Card>
  );
}
