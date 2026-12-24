import { printed } from '../../domain/text';
import type { ParameterStatus, QualityRow } from '../../domain/view';

/**
 * The guideline spine.
 *
 * Same idea as the depth spine: put everything on one shared axis so the
 * judgement is a line crossed rather than two numbers compared. Here the axis
 * is the guideline itself: each determinand is drawn as a multiple of its own
 * binding limit, computed in Python from the standards table, so one vertical
 * line separates compliant from not.
 */

const LEAST = 0.005;

const LIMITS: Partial<Record<ParameterStatus, string>> = {
  exceeds_health: 'over the health limit',
  exceeds_national: 'over the national limit',
  exceeds_aesthetic: 'over the acceptability limit',
  indeterminate: 'could not be graded',
};

/* A national limit is law, not taste, so it reads as badly as a health
 * exceedance. What the toolkit could not grade is neither pass nor failure,
 * and is hatched. */
const TONES: Partial<Record<ParameterStatus, string>> = {
  exceeds_health: 'bad',
  exceeds_national: 'bad',
  exceeds_aesthetic: 'warn',
  indeterminate: 'unknown',
};

export function GuidelineSpine({ rows }: { rows: QualityRow[] }) {
  /* what has no guideline is not judged, so it is not plotted */
  const plotted = rows
    .filter((r) => r.status !== 'no_guideline' && r.status !== 'not_measured')
    .sort((a, b) => (b.ratio ?? -1) - (a.ratio ?? -1));
  const most = Math.max(3, ...plotted.map((r) => (r.ratio ?? 0) * 1.3));
  const place = (ratio: number) =>
    `${(Math.log(Math.max(ratio, LEAST * 1.2) / LEAST) / Math.log(most / LEAST)) * 100}%`;
  const ticks = [0.01, 0.1, 1, 10, 100, 1000].filter((t) => t <= most);

  return (
    <div className="limits">
      <div className="limits-axis" aria-hidden="true">
        <div>
          {ticks.map((t) => (
            <span key={t} className={t === 1 ? 'is-limit' : undefined} style={{ left: place(t) }}>
              {t === 1 ? 'limit' : `${t}×`}
            </span>
          ))}
        </div>
      </div>
      {plotted.map((r) => (
        <div className="limits-row" key={r.parameter} title={r.remark}>
          <span>
            {printed(r.parameter)}
            <small>{LIMITS[r.status] ?? r.limitName}</small>
          </span>
          <div>
            {ticks.map((t) => <i key={t} className={t === 1 ? 'is-limit' : undefined} style={{ left: place(t) }} />)}
            {r.belowDetection || r.ratio === null ? (
              <em>
                {r.belowDetection ? 'below detection'
                  : r.status.startsWith('exceeds') ? 'detected, where none is allowed'
                    : r.status === 'indeterminate' ? 'could not be graded' : 'not detected'}
              </em>
            ) : (
              <b className={`is-${TONES[r.status] ?? 'ok'}`} style={{ width: place(r.ratio) }} />
            )}
          </div>
          <span className={TONES[r.status] && `is-${TONES[r.status]}`}>
            {r.value !== null && <>{r.value} <small>{printed(r.unit)}</small></>}
          </span>
        </div>
      ))}
    </div>
  );
}
