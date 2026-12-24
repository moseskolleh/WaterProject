import { useState } from 'react';
import { superseded, timestamp, type DecisionRecord, type StageId } from '../domain/decision';
import { printed } from '../domain/text';
import type { SpineView } from '../domain/view';

/** The value signed in place of the recommendation. */
type OverrideSpec =
  | {
      kind: 'number';
      label: string;
      unit: string;
      start: number;
      step: number;
      format: (n: number) => string;
    }
  | { kind: 'choice'; label: string; options: string[]; start: string };

export interface SignOffProps {
  view: SpineView;
  decision?: DecisionRecord;
  signatory: string;
  onSignatory: (name: string) => void;
  onDecide: (record: DecisionRecord | null) => void;
  /** The figures are being worked out again. */
  busy: boolean;
  /** Nothing can receive a decision here, so do not offer to take one. */
  readOnly: boolean;
}

interface Props extends SignOffProps {
  stage: StageId;
  /** What is accepted, on the button: the design, the verdict, the price. */
  what: string;
  /** False when a check is still flagged. Accepting anyway is recorded. */
  clean: boolean;
  override: OverrideSpec;
}

/**
 * The decision on a stage. Accepting is one press. Signing another value costs
 * that value and a reason. Either way a person puts their name to it.
 */
export function SignOff({
  stage, view, what, clean, override, decision, signatory, onSignatory, onDecide, busy, readOnly,
}: Props) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [value, setValue] = useState(String(override.start));
  const { printedIn, detail } = view.signOff[stage];
  /* never null for a stage that is on the page */
  const recommended = view.signOff[stage].recommended ?? '';

  if (readOnly) {
    return (
      <section className="signoff">
        <h3>Sign off {what}</h3>
        <p>
          The toolkit recommends <b>{printed(recommended)}</b>. A decision is signed in the installed application;
          this page shows the figures it would be signed on.
        </p>
      </section>
    );
  }

  if (decision) {
    const accepted = decision.status === 'accepted';
    const changed = superseded(decision, view.signOff[stage]);
    return (
      <section className={`signoff is-${accepted && !changed ? 'ok' : 'warn'}`}>
        <h3>
          {accepted ? 'Accepted' : 'Signed at another value'}: {printed(decision.value)}
        </h3>
        <p>
          {decision.signatory} · {decision.at} UTC
          {!decision.clean && ' · signed over an open flag'}
        </p>
        {!accepted && (
          <p>
            The toolkit recommended {printed(decision.recommended)}. {decision.reason}
          </p>
        )}
        {changed && (
          <p role="alert">
            The figures have changed since: the toolkit recommended {printed(changed[0])} then
            and {printed(changed[1] ?? 'nothing')} now. Reopen the decision and sign again.
          </p>
        )}
        <div className="actions">
          <button type="button" onClick={() => onDecide(null)}>Reopen the decision</button>
        </div>
      </section>
    );
  }

  const name = signatory.trim();
  const sign = (record: Pick<DecisionRecord, 'status' | 'value' | 'reason'>) =>
    onDecide({ stage, recommended, detail: detail ?? undefined, signatory: name, at: timestamp(), clean, ...record });
  const amount = Number(value);
  const signable = reason.trim() !== '' && (override.kind === 'choice' || (value.trim() !== '' && amount >= 0));

  return (
    <section className="signoff">
      <h3>Sign off {what}</h3>
      <p>
        The toolkit recommends <b>{printed(recommended)}</b>.{!clean && ' A check is still flagged.'} The
        decision is saved with the project and printed in {printedIn}.
      </p>
      <label>
        Signed by
        <input type="text" value={signatory} placeholder="name and role" autoComplete="name"
          onChange={(e) => onSignatory(e.target.value)} />
      </label>

      {open && (
        <div className="override">
          {override.kind === 'number' ? (
            <label>
              {override.label}, {override.unit}
              <input type="number" value={value} step={override.step} min={0}
                onChange={(e) => setValue(e.target.value)} />
            </label>
          ) : (
            <label>
              {override.label}
              <select value={value} onChange={(e) => setValue(e.target.value)}>
                {override.options.map((o) => <option key={o}>{o}</option>)}
              </select>
            </label>
          )}
          <label className="is-wide">
            Reason (required)
            <textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. the dry-season level is 3 m lower, so the lower figure is certified." />
          </label>
        </div>
      )}

      <div className="actions">
        {open ? (
          <>
            <button type="button" className="is-primary" disabled={!name || busy || !signable}
              onClick={() => sign({
                status: 'overridden',
                value: override.kind === 'number' ? override.format(amount) : value,
                reason: reason.trim(),
              })}>
              Sign this value
            </button>
            <button type="button" onClick={() => setOpen(false)}>Cancel</button>
          </>
        ) : (
          <>
            <button type="button" className="is-primary" disabled={!name || busy}
              onClick={() => sign({ status: 'accepted', value: recommended })}>
              Accept {what}
            </button>
            <button type="button" onClick={() => setOpen(true)}>Sign another value…</button>
          </>
        )}
        {!name && <span>Enter who is signing first.</span>}
      </div>
    </section>
  );
}
