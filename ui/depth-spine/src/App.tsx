import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Workspace } from './components/Workspace';
import type { Interval } from './components/useScreenDrag';
import type { Ledger } from './domain/decision';
import type { SpineView } from './domain/view';
import { readBakedPayload } from './streamlit/boot';
import {
  componentReady,
  fitFrame,
  isEmbedded,
  onRender,
  setComponentValue,
  setFrameHeight,
} from './streamlit/bridge';

/** What the analyst did, as it is sent to Python. */
export interface Act {
  /** The screens where they were left; null for the generated design. */
  screens?: Interval[] | null;
  ledger: Ledger;
}

/** What Python draws the workspace from. */
interface Given {
  view: SpineView;
  ledger: Ledger;
  /** The last act this view takes account of. */
  applied?: string;
  /** The project's supervisor, offered as the name to sign with. */
  signatory?: string;
}

/**
 * The component is a view. It receives a payload derived by the Python
 * package and sends back what the analyst did: the screens they moved and the
 * decisions they signed. It computes no hydrogeology.
 *
 * Python holds both, so they outlive the page. Each act carries a mark that
 * Python sends back with the view derived from it. Until then the workspace
 * draws the act itself and takes no signature, since the figures beside it
 * are of the design before.
 *
 * Rendered statically (one page with the payload baked in, which is how the
 * in-browser demo shows it) the same workspace is drawn, but nothing can be
 * moved or signed: there is no Python on the other end.
 */
export default function App() {
  const baked = useMemo(() => readBakedPayload(), []);
  const [given, setGiven] = useState<Given | null>(baked.view && { view: baked.view, ledger: {} });
  const [act, setAct] = useState<(Act & { id: string }) | null>(null);
  const acts = useRef(0);
  const root = useRef<HTMLDivElement>(null);
  const isStatic = baked.mode === 'static';

  useEffect(() => {
    if (isStatic) return;
    const off = onRender((args) => {
      if (args.view) setGiven({ ...args, ledger: args.ledger ?? {} } as Given);
    });
    document.body.classList.add('embedded');
    componentReady();
    return off;
  }, [isStatic]);

  useLayoutEffect(() => {
    if (!isEmbedded() || !root.current) return;
    const el = root.current;
    const report = () => {
      const { height } = el.getBoundingClientRect();
      if (isStatic) fitFrame(height);
      else setFrameHeight(height);
    };
    report();
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, [given, isStatic]);

  if (!given) {
    return (
      <div className="page" ref={root}>
        <div className="loading">Waiting for the analysis…</div>
      </div>
    );
  }

  const pending = act && act.id !== given.applied ? act : null;

  /* Streamlit runs once for two messages that come close together, and sees
   * only the second, so an act carries what the one before it moved. */
  const send = (next: Act) => {
    acts.current += 1;
    const whole = { ...pending, ...next, id: `${Date.now()}-${acts.current}` };
    setAct(whole);
    setComponentValue({ ...whole, ...(whole.screens && { screens: whole.screens.map((s) => [s.top, s.base]) }) });
  };

  return (
    <div className="page" ref={root}>
      <Workspace view={given.view} ledger={pending?.ledger ?? given.ledger} pending={pending}
        signatory={given.signatory ?? ''} readOnly={isStatic} onAct={send} />
    </div>
  );
}
