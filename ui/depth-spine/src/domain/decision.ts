import type { SpineView } from './view';
import { printed, usd } from './text';

/**
 * The sign-off layer, as a layer rather than a second application.
 *
 * Every stage produces one professional opinion. The toolkit recommends it, a
 * named person accepts it, or signs another value and says why. The decisions
 * are kept with the borehole and saved in the project file; no report prints
 * them, and the page says so.
 */

export type StageId = 'design' | 'quality' | 'costing';

export interface DecisionRecord {
  stage: StageId;
  status: 'accepted' | 'overridden';
  /** What was certified: the recommendation, or the value signed instead. */
  value: string;
  /** The toolkit's recommendation when it was signed, kept either way. */
  recommended: string;
  /** Present when status is 'overridden'. */
  reason?: string;
  signatory: string;
  at: string;
  /** False when the person signed over an outstanding flag. */
  clean: boolean;
}

export type Ledger = Partial<Record<StageId, DecisionRecord>>;

export const STAGES: { id: StageId; label: string }[] = [
  { id: 'design', label: 'Design' },
  { id: 'quality', label: 'Water quality' },
  { id: 'costing', label: 'Costing & BoQ' },
];

export type Tone = 'ok' | 'warn' | 'bad';

/* Driven by the verdict state, so a sample that could not be evaluated is
 * never signed as "Complies". A national limit is law and not a matter of
 * taste, so failing it reads as badly as failing a health limit. */
const HEADLINES: Record<string, { label: string; tone: Tone }> = {
  health_fail: { label: 'Not suitable for drinking', tone: 'bad' },
  national_fail: { label: 'Fails the national standard', tone: 'bad' },
  indeterminate: { label: 'Not proven safe — results incomplete', tone: 'warn' },
  aesthetic: { label: 'Potable — acceptability exceeded', tone: 'warn' },
  pass: { label: 'Complies', tone: 'ok' },
};

export const headline = (state: string | undefined) => HEADLINES[state ?? ''] ?? HEADLINES.indeterminate;

/** What the toolkit recommends at a stage, in the words that are signed. */
export function recommendation(stage: StageId, view: SpineView): string {
  if (stage === 'quality') return headline(view.quality?.verdictState).label;
  if (stage === 'costing') return `US$ ${usd(view.costing.price)}`;
  const y = view.design.yield;
  return y.pending ? 'the design, its yield still pending' : printed(y.rangeText ?? '') || 'the design';
}

/**
 * Whether a decision still belongs to the figures on the page. A new pumping
 * test, sample or rate changes what is recommended, and a signature made
 * before it is of another figure.
 */
export const stands = (record: DecisionRecord, view: SpineView) =>
  record.recommended === recommendation(record.stage, view);

export const timestamp = () => new Date().toISOString().slice(0, 16).replace('T', ' ');
