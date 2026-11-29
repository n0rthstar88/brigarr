import { useEffect, useState } from 'react';
import { STEP_LEDE, STEP_TITLE } from './copy';
import { StepShell } from './Setup';

/**
 * Steps 3–4: Usenet provider and indexers. Brigarr checks what SABnzbd and Prowlarr already have; to add or change
 * them, open the matching Settings tab (8c screens), then check again.
 */
export function StepCheck(props: {
  which: 'provider' | 'indexers';
  api: { check(id: 'provider' | 'indexers'): Promise<{ ok: boolean; message: string }> };
  onDone(): void; onSkip(): void; onOpenSettings?(): void;
}) {
  const [r, setR] = useState<{ ok: boolean; message: string } | null>(null);
  const run = () => { props.api.check(props.which).then(setR, (e: unknown) => setR({ ok: false, message: e instanceof Error ? e.message : 'Could not check.' })); };
  useEffect(run, [props.which]);
  const skipNote = props.which === 'indexers' ? 'Skipping means downloads won’t find anything until you add one.' : 'Skipping means nothing can download until you add one.';
  return (
    <StepShell title={STEP_TITLE[props.which]} lede={STEP_LEDE[props.which]} canContinue={r?.ok === true} reason={r?.ok === false ? 'Add one, then check again.' : undefined} continueLabel="Continue" onContinue={props.onDone} onSkip={props.onSkip}>
      {r ? <p className={r.ok ? 'hm-ok' : 'hm-error'}>{r.message}</p> : <p className="hm-muted">Checking…</p>}
      <p>
        <button type="button" className="hm-pill" onClick={run}>Check again</button>{' '}
        {props.onOpenSettings ? <button type="button" className="hm-pill" onClick={props.onOpenSettings}>{props.which === 'provider' ? 'Add or change providers' : 'Add or change indexers'}</button> : null}
      </p>
      {r && !r.ok ? <p className="hm-muted">{skipNote}</p> : null}
    </StepShell>
  );
}
