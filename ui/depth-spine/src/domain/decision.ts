import type { SpineView } from './view';

/**
 * The sign-off layer, as a layer rather than a second application.
 *
 * Every stage produces one professional opinion. The toolkit recommends it, a
 * named person accepts it, or signs another value and says why. The decisions
 * are kept with the borehole, saved in the project file and printed in the
 * reports that carry the figure.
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

/* A national limit is law and not a matter of taste, so failing it reads as
 * badly as failing a health limit. */
const TONES: Record<string, Tone> = {
  health_fail: 'bad', national_fail: 'bad', indeterminate: 'warn', aesthetic: 'warn', pass: 'ok',
};

export const verdictTone = (state: string): Tone => TONES[state] ?? 'warn';

/**
 * Whether a decision still belongs to the figures on the page. A new pumping
 * test, sample or rate changes what is recommended, and a signature made
 * before it is of another figure.
 */
export const stands = (record: DecisionRecord, view: SpineView) =>
  record.recommended === view.signOff[record.stage].recommended;

export const timestamp = () => new Date().toISOString().slice(0, 16).replace('T', ' ');
