import { useEffect, useState } from 'react';
import { STEP_IDS_WEB } from './steps';
import { SetupLayout, type SetupStep } from './Setup';
import { setupApi, type BootStatus } from './setup-api';
import { StepApps } from './StepApps';
import { StepOwner } from './StepOwner';
import type { StepId } from './copy';

/**
 * Bootstrap mode (no apps or owner yet): steps 1 and 2 behind the one-time link. Then Brigarr restarts into the full app,
 * where you sign in and the wizard carries on from step 3.
 */
export function BootstrapSetup() {
  const [status, setStatus] = useState<BootStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [current, setCurrent] = useState<StepId>('owner');
  const [owner, setOwner] = useState<{ username: string; password: string } | undefined>();
  const [restarting, setRestarting] = useState(false);

  useEffect(() => {
    const code = new URLSearchParams(window.location.search).get('code');
    // The code is a one-time credential: off the address bar (and history) at once.
    if (code) window.history.replaceState(null, '', '/setup');
    (code ? setupApi.session(code) : Promise.resolve())
      .then(() => setupApi.status())
      .then((s) => { setStatus(s); setCurrent(s.owner ? 'apps' : 'owner'); }, (e: unknown) => setError(e instanceof Error ? e.message : 'Open the setup link again.'));
  }, []);

  useEffect(() => {
    if (!restarting) return;
    const t = setInterval(() => {
      fetch('/api/health').then((r) => r.json()).then((h: { setup?: boolean }) => { if (!h.setup) window.location.href = '/'; }, () => { /* still restarting */ });
    }, 2000);
    return () => clearInterval(t);
  }, [restarting]);

  if (error) return <main className="hm-setup-alone"><div className="hm-panel"><h2>Brigarr setup</h2><p className="hm-error" role="alert">{error}</p></div></main>;
  if (!status) return <main className="hm-setup-alone"><p className="hm-muted">Opening setup…</p></main>;
  if (restarting) {
    return <main className="hm-setup-alone"><div className="hm-panel"><h2>Brigarr is restarting…</h2><p className="hm-muted">With your apps connected. This page moves on by itself; then sign in with your owner account and the setup carries on.</p></div></main>;
  }

  const steps: SetupStep[] = STEP_IDS_WEB.map((id) => ({
    id, required: id === 'owner' || id === 'apps' || id === 'drives', blockedBy: null,
    state: (id === 'owner' && status.owner) ? 'done' : 'todo',
  }));
  const pick = (id: StepId) => { if (id === 'owner' || (id === 'apps' && status.owner)) setCurrent(id); };

  return (
    <SetupLayout steps={steps} current={current} onPick={pick} footer={<p className="hm-muted hm-setup-note">Steps 3–10 open after Brigarr restarts with your apps.</p>}>
      {current === 'owner' && !status.owner ? (
        <StepOwner api={setupApi} onDone={(o) => { setOwner(o); setStatus({ ...status, owner: true }); setCurrent('apps'); }} />
      ) : (
        <StepApps api={setupApi} mode={status.mode} {...(owner ? { owner } : {})} onDone={() => { void setupApi.restart().then(() => setRestarting(true), (e: unknown) => setError(e instanceof Error ? e.message : 'Could not restart.')); }} />
      )}
    </SetupLayout>
  );
}
