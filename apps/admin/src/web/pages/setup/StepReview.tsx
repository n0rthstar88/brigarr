import type { ApplyRun, ChangePlan } from '@brigarr/contracts';
import { useEffect, useState } from 'react';
import { ChangeList } from '../../components/ChangeList';
import { RestartingScreen } from '../../components/Restarting';
import { STEP_LEDE, STEP_TITLE } from './copy';

export interface ReviewSection { kind: 'folders' | 'quality' | 'tags'; title: string; load(): Promise<ChangePlan>; apply(fingerprint: string): Promise<ApplyRun> }
type Stage = 'off' | 'setup' | 'moves' | 'all';

function Section(props: { s: ReviewSection; waitingFor: string | null; onRunning(running: boolean): void }) {
  const [plan, setPlan] = useState<ChangePlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => { props.s.load().then(setPlan, (e: unknown) => setError(e instanceof Error ? e.message : 'Could not load the preview.')); };
  useEffect(load, []);
  return (
    <div className="hm-setup-review">
      <h3>{props.s.title}</h3>
      {error ? <p className="hm-error">{error}</p> : null}
      {plan ? <ChangeList plan={plan} onApply={props.s.apply} onReload={load} waitingFor={props.waitingFor} onRunning={props.onRunning} /> : !error ? <p className="hm-muted">Loading the preview…</p> : null}
    </div>
  );
}

/** Step 10: what Brigarr will change, shown first (the existing previews, in order), each applied after a backup. */
export function StepReview(props: {
  mode: 'bundled' | 'existing'; stage: Stage; ceiling: Stage; sections: ReviewSection[];
  setStage(stage: 'setup'): Promise<unknown>; finish(): Promise<void>;
}) {
  const [restarting, setRestarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Audit F11: one list applies at a time (the server holds one change lock; a second Apply was refused).
  const [running, setRunning] = useState<ReviewSection['kind'] | null>(null);
  if (restarting) return <RestartingScreen what="At stage “setup”, so the previews below can be applied." />;
  return (
    <section className="hm-panel" aria-label={STEP_TITLE.review}>
      <h2>{STEP_TITLE.review}</h2>
      <p className="hm-muted">{STEP_LEDE.review}</p>
      {props.mode === 'bundled' ? <p className="hm-ok">This is a fresh install, so there’s nothing of yours to lose; Brigarr still backs up each app first.</p> : null}
      {props.stage === 'off' ? (
        <div className="hm-panel">
          <p>Brigarr changes your apps in steps, so nothing surprises you: <b>setup</b> (folders, quality, labels), then <b>moves</b> (sorting titles into the right folders, one batch at a time), then <b>all</b> (downloads, fixes, requests).</p>
          <p className="hm-muted">Right now Brigarr only reads your apps. Turning on “setup” lets the previews below be applied.</p>
          <button type="button" className="hm-btn" onClick={() => { void props.setStage('setup').then(() => setRestarting(true), (e: unknown) => setError(e instanceof Error ? e.message : 'Could not change the stage.')); }}>Turn on stage setup</button>
          {error ? <p className="hm-error" role="alert">{error}</p> : null}
        </div>
      ) : (
        <>
          {props.sections.map((s) => (
            <Section key={s.kind} s={s} waitingFor={running !== null && running !== s.kind ? 'Waits for the list above to finish.' : null}
              onRunning={(on) => setRunning((cur) => (on ? s.kind : cur === s.kind ? null : cur))} />
          ))}
          {props.ceiling !== 'all' ? <p className="hm-muted">{`This server allows stages up to “${props.ceiling}”. Downloads, fixes and requests need stage “all”: run brigarr-install --stage all on the server when you’re ready.`}</p> : null}
        </>
      )}
      <div className="hm-setup-actions">
        <button type="button" className="hm-btn" onClick={() => void props.finish()}>Finish setup</button>
      </div>
    </section>
  );
}
