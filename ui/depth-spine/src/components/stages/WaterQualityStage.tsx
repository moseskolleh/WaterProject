import { headline } from '../../domain/decision';
import { printed } from '../../domain/text';
import type { QualityBlock } from '../../domain/view';
import { GuidelineSpine } from '../charts/GuidelineSpine';
import { PiperDiagram } from '../charts/PiperDiagram';
import { StiffDiagram } from '../charts/StiffDiagram';
import { Card, Flags, Metric, Metrics, Rows } from '../parts';
import { SignOff, type SignOffProps } from '../SignOff';

/** What the cations and the anions of a sound analysis may differ by. */
const BALANCE_LIMIT = 5;

export function WaterQualityStage({ quality: q, signOff }: { quality: QualityBlock; signOff: SignOffProps }) {
  const verdict = headline(q.verdictState);
  const judged = q.rows.filter((r) => r.status !== 'no_guideline');
  const count = (...states: string[]) => judged.filter((r) => states.includes(r.status)).length;
  /* only what was graded and found compliant is within the limits: a row that
   * could not be graded is neither */
  const within = count('within_limits', 'below_detection');
  const ungraded = count('indeterminate', 'not_measured');
  const names = (list: string[]) => list.map(printed).join(', ') || 'none';
  const { ionic, corrosivity: c } = q;
  const balanced = ionic && Math.abs(ionic.errorPercent) <= BALANCE_LIMIT;

  return (
    <div className="stage">
      <Metrics>
        <Metric label="Sampled" note={q.laboratory}>{q.sampleDate || '—'}</Metric>
        <Metric label="Within limits" note={ungraded ? `${ungraded} could not be graded` : undefined}>
          {within} of {judged.length}
        </Metric>
        <Metric label="Health exceedances" tone={q.healthExceedances.length ? 'bad' : undefined}>
          {q.healthExceedances.length || 'none'}
        </Metric>
        {ionic && (
          <Metric label="Ionic balance" note={`accepted within ±${BALANCE_LIMIT}%`} tone={balanced ? undefined : 'warn'}>
            {ionic.errorPercent}%
          </Metric>
        )}
        {c && <Metric label="Corrosivity" tone={c.isAggressive ? 'warn' : undefined}>{c.classification}</Metric>}
      </Metrics>

      <div className="sheet">
        <h3>Every determinand as a multiple of its own binding limit</h3>
        <GuidelineSpine rows={q.rows} />
      </div>
      <div className="under">
        <p>
          The limits are the toolkit's: the WHO health-based guideline value, the WHO acceptability value or the
          national standard, whichever binds.
        </p>
      </div>

      <div className="cards">
        <Card title="Suitability" tone={verdict.tone}>
          <p className="figure is-text">{verdict.label}</p>
          <p>{printed(q.verdict)}</p>
          {q.wqi && <p>Water quality index {q.wqi.value}: {q.wqi.rating}.</p>}
        </Card>
        <Card title="Exceedances">
          <Rows rows={[
            ['Health-based', names(q.healthExceedances)],
            ['National standard', names(q.nationalExceedances)],
            ['Acceptability', names(q.aestheticExceedances)],
            ['Could not be graded', names(q.indeterminate)],
          ]} />
        </Card>
        {q.piper && (
          <Card title="Piper diagram: the type of water">
            <PiperDiagram data={q.piper} />
            <p>Each grid line is 20% of the total, in meq/L.</p>
          </Card>
        )}
        {q.piper && (
          <Card title="Stiff diagram: the shape of its ions">
            <StiffDiagram data={q.piper} />
          </Card>
        )}
        {ionic && (
          <Card title="Ionic balance">
            <Rows rows={[
              ['Sum of cations', `${ionic.cationsMeq} meq/L`],
              ['Sum of anions', `${ionic.anionsMeq} meq/L`],
            ]} total={['Error', `${ionic.errorPercent > 0 ? '+' : ''}${ionic.errorPercent}%`]} />
            <p>
              {balanced
                ? 'The analysis is internally consistent, so the rest of this page can be relied on.'
                : 'The analysis does not balance. Treat every figure here with caution.'}
              {ionic.usedAlkalinity && ' Bicarbonate was worked out from the alkalinity.'}
            </p>
          </Card>
        )}
        {c && (
          <Card title="Corrosivity indices">
            <Rows rows={[
              ['Langelier (LSI)', c.lsi ?? '—'],
              ['Ryznar (RSI)', c.rsi ?? '—'],
              ['Aggressive index', c.aggressiveIndex ?? '—'],
              ['Larson-Skold', c.larsonSkold ?? '—'],
            ]} total={['Classification', c.classification]} />
            {c.assumptions.length > 0 && <p>{printed(c.assumptions.join(' '))}</p>}
          </Card>
        )}
        {c && (
          <Card title="Pump and rising main materials" tone={c.isAggressive ? 'warn' : 'ok'}>
            <p>{printed(c.materialsNote || c.verdict)}</p>
          </Card>
        )}
        <Card title="Flags on this analysis">
          <Flags flags={q.flags} empty="No flags raised on the sample." />
        </Card>
      </div>

      <SignOff key="quality" {...signOff} stage="quality" what="the verdict" clean={q.verdictState === 'pass'}
        override={{
          kind: 'choice',
          label: 'Certified verdict',
          options: [
            'Complies',
            'Potable — acceptability exceeded',
            'Potable after treatment',
            'Not proven safe — results incomplete',
            'Fails the national standard',
            'Not suitable for drinking',
          ],
          start: verdict.label,
        }} />
    </div>
  );
}
