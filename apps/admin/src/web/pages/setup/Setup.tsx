import type { ReactNode } from 'react';
import { Logo } from '@brigarr/ui';
import { STEP_TITLE, type StepId } from './copy';

/** Setup wizard, layout B (James 2026-11-28): every step listed on the left, the current one on the right. */

export interface SetupStep { id: StepId; state: 'todo' | 'done' | 'skipped'; required: boolean; blockedBy: string | null }

export function SetupLayout(props: { steps: SetupStep[]; current: StepId; onPick(id: StepId): void; children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="hm-setup">
      <nav className="hm-setup-steps" aria-label="Setup steps">
        <div className="hm-logo"><Logo size={30} /> Setup</div>
        {props.steps.map((s, i) => {
          const mark = s.state === 'done' ? '✓' : s.state === 'skipped' ? '–' : String(i + 1);
          const cur = s.id === props.current;
          return (
            <button key={s.id} type="button" className={`hm-setup-step ${s.state}${cur ? ' cur' : ''}`} aria-current={cur ? 'step' : undefined} onClick={() => props.onPick(s.id)}>
              <span className="n" aria-hidden="true">{mark}</span>{STEP_TITLE[s.id]}
            </button>
          );
        })}
        <p className="hm-muted hm-setup-note">Saved as you go. Close the tab and come back any time.</p>
        {props.footer}
      </nav>
      <main className="hm-setup-body">{props.children}</main>
    </div>
  );
}

export function StepShell(props: {
  title: string; lede: string; canContinue: boolean; reason?: string; continueLabel: string; busy?: boolean;
  onContinue(): void; onSkip?(): void; children: ReactNode;
}) {
  return (
    <section className="hm-panel" aria-label={props.title}>
      <h2>{props.title}</h2>
      <p className="hm-muted">{props.lede}</p>
      {props.children}
      <div className="hm-setup-actions">
        {props.onSkip ? <button type="button" className="hm-pill" onClick={props.onSkip}>Skip for now</button> : null}
        <button type="button" className="hm-btn" disabled={!props.canContinue || props.busy === true} onClick={props.onContinue}>{props.busy ? 'Working…' : props.continueLabel}</button>
      </div>
      {!props.canContinue && props.reason ? <p className="hm-muted hm-setup-why">{props.reason}</p> : null}
    </section>
  );
}
