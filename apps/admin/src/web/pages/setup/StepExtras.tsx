import { useState } from 'react';
import { STEP_LEDE, STEP_TITLE } from './copy';
import { StepShell } from './Setup';

/** Step 9: optional extras. A Discord webhook is saved only after its test message went through. */
export function StepExtras(props: {
  api: { testDiscord(url: string): Promise<{ ok: true } | { ok: false; message: string }>; step(id: 'extras', v: { discordWebhookUrl?: string }): Promise<unknown> };
  onDone(): void; onSkip(): void;
}) {
  const [hook, setHook] = useState('');
  const [tested, setTested] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const needsTest = hook !== '' && tested !== hook;
  async function test() {
    const r = await props.api.testDiscord(hook);
    if (r.ok) { setTested(hook); setMsg({ ok: true, text: 'Test message sent ✓' }); } else { setTested(null); setMsg({ ok: false, text: r.message }); }
  }
  return (
    <StepShell title={STEP_TITLE.extras} lede={STEP_LEDE.extras} canContinue={!needsTest} reason="Send a test message first." continueLabel="Save" onSkip={props.onSkip}
      onContinue={() => { void props.api.step('extras', hook ? { discordWebhookUrl: hook } : {}).then(props.onDone, (e: unknown) => setMsg({ ok: false, text: e instanceof Error ? e.message : 'Could not save.' })); }}>
      <h3>Discord alerts</h3>
      <div className="hm-field"><label htmlFor="x-hook">Discord webhook address</label> <input id="x-hook" type="password" autoComplete="off" value={hook} onChange={(e) => { setHook(e.target.value.trim()); setMsg(null); }} /></div>
      <p className="hm-muted">In Discord: channel settings → Integrations → Webhooks → New Webhook → Copy URL. (A bot with buttons can be set up later in Settings → Discord.)</p>
      <button type="button" className="hm-pill" disabled={!hook} onClick={() => void test()}>Send a test message</button>
      {msg ? <p className={msg.ok ? 'hm-ok' : 'hm-error'}>{msg.text}</p> : null}
      <p className="hm-muted">Monitoring (Checkmk) and the update center are set up from Settings when you want them.</p>
    </StepShell>
  );
}
