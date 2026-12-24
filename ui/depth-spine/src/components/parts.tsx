import type { ReactNode } from 'react';
import type { Tone } from '../domain/decision';
import { printed } from '../domain/text';
import type { Flag } from '../domain/view';

/** The small parts the three stages are laid out from. */

export function Metrics({ children }: { children: ReactNode }) {
  return <dl className="metrics">{children}</dl>;
}

interface MetricProps {
  label: string;
  note?: string;
  tone?: Tone;
  children: ReactNode;
}

export function Metric({ label, note, tone, children }: MetricProps) {
  return (
    <div className="metric">
      <dt>{label}</dt>
      <dd className={tone && `is-${tone}`}>
        {children}
        {note && <small>{note}</small>}
      </dd>
    </div>
  );
}

interface CardProps {
  title: string;
  tone?: Tone | 'accent';
  children: ReactNode;
}

export function Card({ title, tone, children }: CardProps) {
  return (
    <section className={`card${tone ? ` is-${tone}` : ''}`}>
      <h3>{title}</h3>
      {children}
    </section>
  );
}

/** Names and values, one to a line; the last can be the line they add up to. */
export function Rows({ rows, total }: { rows: [string, ReactNode][]; total?: [string, ReactNode] }) {
  return (
    <dl className="rows">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
      {total && (
        <div className="is-total">
          <dt>{total[0]}</dt>
          <dd>{total[1]}</dd>
        </div>
      )}
    </dl>
  );
}

const MARKS: Record<Flag['level'], { sign: string; says: string }> = {
  info: { sign: 'i', says: 'Note' },
  warning: { sign: '!', says: 'Warning' },
  error: { sign: '!', says: 'Error' },
};

/**
 * The toolkit's own DataFlags, rendered as they are.
 *
 * These are the same objects the reports carry, so what the analyst sees on
 * screen is exactly what a reviewer will read in the .docx, including the
 * codes, which is how a flag gets discussed over the phone.
 */
export function Flags({ flags, empty }: { flags: Flag[]; empty: string }) {
  if (!flags.length) return <p>{empty}</p>;
  return (
    <ul className="flags">
      {flags.map((f, i) => (
        <li key={`${f.code}-${i}`} className={`is-${f.level}`}>
          <span className="badge" role="img" aria-label={MARKS[f.level].says}>{MARKS[f.level].sign}</span>
          <div>
            {printed(f.message)}
            <code>
              {f.code}
              {f.context && ` · ${f.context}`}
            </code>
          </div>
        </li>
      ))}
    </ul>
  );
}
