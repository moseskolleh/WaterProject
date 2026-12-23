import { useState } from 'react';
import type { Act } from '../App';
import { STAGES, stands, type DecisionRecord, type Ledger, type StageId } from '../domain/decision';
import type { SpineView } from '../domain/view';
import type { SignOffProps } from './SignOff';
import { CostingStage } from './stages/CostingStage';
import { DesignStage } from './stages/DesignStage';
import { WaterQualityStage } from './stages/WaterQualityStage';
import type { Interval } from './useScreenDrag';

interface Props {
  view: SpineView;
  ledger: Ledger;
  /** What Python has been sent and has not answered yet. */
  pending: Act | null;
  /** Offered to sign with until a name is typed. */
  signatory: string;
  /** No Python on the other end: draw everything, edit nothing. */
  readOnly: boolean;
  onAct: (act: Act) => void;
}

/**
 * One shell for the whole borehole.
 *
 * Stages are the lifecycle, not a tab list: each carries the state of its own
 * decision, so "where are we?" is answered by the header.
 */
export function Workspace({ view, ledger, pending, signatory, readOnly, onAct }: Props) {
  const [chosen, setStage] = useState<StageId>('design');
  const [typed, setTyped] = useState<string | null>(null);
  const { site } = view;
  const stages = STAGES.filter((s) => s.id !== 'quality' || view.quality);
  const stage = stages.some((s) => s.id === chosen) ? chosen : 'design';
  const signed = stages.filter(({ id }) => ledger[id] && stands(ledger[id], view)).length;

  /* A signature belongs to the figures that were in front of the person, so a
   * moved screen takes the design's and the price's away. */
  const place = (screens: Interval[] | null) => onAct({ screens, ledger: { quality: ledger.quality } });

  const signOff: SignOffProps = {
    view,
    decision: ledger[stage],
    signatory: typed ?? Object.values(ledger).find((record) => record)?.signatory ?? signatory,
    onSignatory: setTyped,
    onDecide: (record: DecisionRecord | null) => onAct({ ledger: { ...ledger, [stage]: record ?? undefined } }),
    busy: pending !== null,
    readOnly,
  };

  return (
    <div className="workspace">
      <header>
        <h2>
          {site.community}
          {site.boreholeRef && ` · ${site.boreholeRef}`}
        </h2>
        <span>{[site.district, view.section.drillingMethod].filter(Boolean).join(' · ')}</span>
        {view.edited && <span className="edited">screens placed by hand</span>}
      </header>
      <nav aria-label="Stage">
        {stages.map(({ id, label }) => {
          const record = ledger[id];
          const state = !record ? 'open' : !stands(record, view) ? 'stale' : record.status;
          return (
            <button key={id} type="button" aria-current={stage === id ? 'page' : undefined}
              onClick={() => setStage(id)}>
              <span className={`dot is-${state}`} />
              {label}
            </button>
          );
        })}
        {!readOnly && <span>{signed} of {stages.length} signed</span>}
      </nav>

      {stage === 'design' && (
        <DesignStage key="design" view={view} moved={pending?.screens ?? null} readOnly={readOnly} onPlace={place}
          signOff={signOff} />
      )}
      {stage === 'quality' && view.quality && <WaterQualityStage quality={view.quality} signOff={signOff} />}
      {stage === 'costing' && <CostingStage view={view} signOff={signOff} />}
    </div>
  );
}
