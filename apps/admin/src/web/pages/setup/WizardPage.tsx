import { useEffect, useState, type ReactNode } from 'react';
import { STEP_LEDE, STEP_TITLE, type StepId } from './copy';
import { SetupLayout } from './Setup';
import { WithFooter } from '../../components/WithFooter';
import { wizardApi, type WizardStatus } from './setup-api';
import { StepApps } from './StepApps';
import { StepCheck } from './StepCheck';
import { StepDrives } from './StepDrives';
import { StepExtras } from './StepExtras';
import { StepGuest } from './StepGuest';
import { StepPeople } from './StepPeople';
import { StepQuality } from './StepQuality';
import { applyPlan, getFolders, getJellyfinUsers, getQuality, getTagsPlan } from '../../api';
import { StepReview, type ReviewSection } from './StepReview';
import { STEP_IDS_WEB } from './steps';
import { RESTART_EVENT, RestartingScreen } from '../../components/Restarting';

/** Full app, wizard not finished: steps 3–10 (1–2 happened before the restart; both can be revisited). */

const SKIP_KEY = 'brigarr.setup.skipped';

/** Review: the existing previews in order (each with its own backup and Apply). */
const REVIEW_SECTIONS: ReviewSection[] = [
  { kind: 'folders', title: 'Folders & drives', load: async () => (await getFolders()).plan, apply: (fingerprint) => applyPlan('folders', { fingerprint }) },
  { kind: 'quality', title: 'Quality', load: async () => (await getQuality(false)).plan, apply: (fingerprint) => applyPlan('quality', { fingerprint, options: { assignProfile: false } }) },
  { kind: 'tags', title: 'Labels', load: () => getTagsPlan(), apply: (fingerprint) => applyPlan('tags', { fingerprint }) },
];

/** `#/setup` or `#/setup/<step>`: open the wizard even after it's finished (editing from Settings). */
function setupHash(): StepId | 'open' | null {
  const m = /^#\/setup(?:\/([a-z]+))?$/.exec(window.location.hash);
  if (!m) return null;
  return (STEP_IDS_WEB as readonly string[]).includes(m[1] ?? '') ? (m[1] as StepId) : 'open';
}

export function WizardPage(props: { status: WizardStatus; onChanged(): void; onSkipAll(): void; start?: StepId }) {
  const firstOpen = props.status.steps.find((s) => s.state === 'todo')?.id ?? 'review';
  const [current, setCurrent] = useState<StepId>(props.start ?? firstOpen);
  // After a step: refresh the checklist and move to the next step still to do.
  const next = () => {
    props.onChanged();
    const order = STEP_IDS_WEB;
    const after = order.slice(order.indexOf(current) + 1).find((id) => props.status.steps.find((s) => s.id === id)?.state !== 'done');
    setCurrent(after ?? 'review');
  };
  const skip = () => { void wizardApi.skip(current).then(next); };
  const openSettings = (tab: 'providers' | 'indexers') => () => { props.onSkipAll(); window.location.hash = `#/settings/${tab}`; };
  const body = (): ReactNode => {
    if (current === 'apps') return <StepApps api={wizardApi} mode={props.status.mode} onDone={next} />;
    if (current === 'provider' || current === 'indexers') return <StepCheck key={current} which={current} api={wizardApi} onDone={next} onSkip={skip} onOpenSettings={openSettings(current === 'provider' ? 'providers' : 'indexers')} />;
    if (current === 'drives') return <StepDrives api={wizardApi} onDone={next} />;
    if (current === 'quality') return <StepQuality api={wizardApi} onDone={next} />;
    if (current === 'people') return <StepPeople api={{ users: getJellyfinUsers, step: wizardApi.step }} onDone={next} />;
    if (current === 'guest') return <StepGuest api={wizardApi} defaults={props.status.guestDefaults ?? null} onDone={next} />;
    if (current === 'extras') return <StepExtras api={{ testDiscord: wizardApi.testDiscord, step: wizardApi.step }} onDone={next} onSkip={skip} />;
    if (current === 'review') {
      return <StepReview mode={props.status.mode} stage={props.status.stage} ceiling={props.status.ceiling} sections={REVIEW_SECTIONS}
        setStage={(s) => wizardApi.stage(s)} finish={async () => { await wizardApi.finish(); window.location.hash = ''; props.onChanged(); }} />;
    }
    return (
      <section className="hm-panel" aria-label={STEP_TITLE[current]}>
        <h2>{STEP_TITLE[current]}</h2>
        <p className="hm-muted">{STEP_LEDE[current]}</p>
      </section>
    );
  };
  return (
    <SetupLayout steps={props.status.steps} current={current} onPick={setCurrent}
      footer={<button type="button" className="hm-pill hm-setup-skipall" onClick={props.onSkipAll}>Skip setup for now</button>}>
      {body()}
    </SetupLayout>
  );
}

/** Shows the wizard instead of the app until it's finished (or skipped for this browser session). */
export function WizardGate(props: { children: ReactNode }) {
  const [status, setStatus] = useState<WizardStatus | null | 'none'>(null);
  const [skipped, setSkipped] = useState(() => sessionStorage.getItem(SKIP_KEY) === '1');
  const [asked, setAsked] = useState(setupHash);
  const [restarting, setRestarting] = useState(false);
  const load = () => { wizardApi.status().then(setStatus, () => setStatus('none')); };
  useEffect(load, []);
  useEffect(() => {
    const on = () => setRestarting(true);
    window.addEventListener(RESTART_EVENT, on);
    return () => window.removeEventListener(RESTART_EVENT, on);
  }, []);
  useEffect(() => {
    const on = () => { setAsked(setupHash()); load(); };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  const show = asked !== null || (!skipped && !!status && status !== 'none' && !status.finished);
  if (restarting) return <RestartingScreen />;
  if (status === null) return <p className="hm-muted hm-setup-alone">Loading…</p>;
  if (status === 'none' || !show) return <>{props.children}</>;
  // The footer too (James 2026-12-04: every page); without About, since the app's pages aren't open yet.
  return <WithFooter><WizardPage key={asked ?? 'auto'} status={status} onChanged={load} {...(asked && asked !== 'open' ? { start: asked } : {})}
    onSkipAll={() => { sessionStorage.setItem(SKIP_KEY, '1'); setSkipped(true); setAsked(null); if (window.location.hash.startsWith('#/setup')) window.location.hash = ''; }} /></WithFooter>;
}
