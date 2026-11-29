import { STEP_LEDE, STEP_TITLE } from './copy';
import { StepShell } from './Setup';

/** Step 6: the quality rules, shown (Review applies them; the Quality page changes them later). */
export function StepQuality(props: { api: { step(id: 'quality', v: Record<string, never>): Promise<unknown> }; onDone(): void }) {
  return (
    <StepShell title={STEP_TITLE.quality} lede={STEP_LEDE.quality} canContinue continueLabel="Use these rules" onContinue={() => { void props.api.step('quality', {}).then(props.onDone); }}>
      <ul className="hm-list">
        <li>Up to 1080p — never 4K, remuxes or cam copies.</li>
        <li>English audio first, dual audio next.</li>
        <li>Original language with subtitles is held for you to approve; any other language is refused.</li>
      </ul>
      <p className="hm-muted">These follow the TRaSH guides. Review sets them up in Sonarr and Radarr as the “Brigarr 1080p” profile.</p>
    </StepShell>
  );
}
