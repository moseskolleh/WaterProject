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
  /** The design or the bill it stood for. A verdict has none, and neither has
   * a decision from an older file. */
  detail?: string;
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

/** Said of a line that only one of two bills has. */
const NOTHING = 'no such line';

/**
 * What was recommended when a decision was signed and what is now, or null
 * while the decision stands. A name put to one design is not a name put to the
 * next, although both give the same yield: so where the figure is the same,
 * the design or the bill behind it is compared, and the two texts are the
 * parts that differ. The second is null where what was signed is no longer in
 * the project. This is `superseded` in groundwater/signoff.py, which the
 * reports go by; tests/test_signoff.py holds the two together.
 */
export function superseded(
  record: DecisionRecord, now: { recommended: string | null; detail: string | null },
): [string, string | null] | null {
  if (now.recommended !== record.recommended) return [record.recommended, now.recommended];
  if (!record.detail) return null;
  if (!now.detail) return [record.recommended, null];
  const before = record.detail.split('; ');
  const after = now.detail.split('; ');
  const old = before.filter((part) => !after.includes(part));
  const fresh = after.filter((part) => !before.includes(part));
  if (!old.length && !fresh.length) return null;
  return [old.join('; ') || NOTHING, fresh.join('; ') || NOTHING];
}

/**
 * Whether a decision still belongs to the figures on the page. A new pumping
 * test, log, sample or rate changes what is recommended, or the design or the
 * bill behind it, and a signature made before it is of another one.
 */
export const stands = (record: DecisionRecord, view: SpineView) =>
  !superseded(record, view.signOff[record.stage]);

export const timestamp = () => new Date().toISOString().slice(0, 16).replace('T', ' ');
