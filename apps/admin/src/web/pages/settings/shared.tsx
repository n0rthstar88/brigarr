import type { ChangePlan, SettingsEdit, SettingsTestResult } from '@brigarr/contracts';
import { useRef, useState } from 'react';
import { applySettings, previewSettings } from '../../api';
import { ChangeList } from '../../components/ChangeList';

/**
 * Save only after a passing Test with exactly the values now in the form (spec: test before save).
 * Changing any value after a pass turns Save off again.
 */
export function useTestGate<T>(input: T) {
  const key = JSON.stringify(input);
  const [passedFor, setPassedFor] = useState<string | null>(null);
  const [result, setResult] = useState<{ for: string; r: SettingsTestResult } | null>(null);
  const [testing, setTesting] = useState(false);
  async function run(test: (input: T) => Promise<SettingsTestResult>) {
    setTesting(true);
    const at = key;
    try {
      const r = await test(input);
      setResult({ for: at, r });
      setPassedFor(r.ok ? at : null);
    } catch (e) {
      setResult({ for: at, r: { ok: false, message: e instanceof Error ? e.message : 'the test could not run' } });
      setPassedFor(null);
    } finally {
      setTesting(false);
    }
  }
  const shown = result && result.for === key ? result.r : null;
  return { passed: passedFor === key, testing, run, result: shown };
}

export function TestResult(props: { result: SettingsTestResult | null; okText?: string }) {
  if (!props.result) return null;
  return props.result.ok
    ? <p className="hm-ok" role="status">{props.okText ?? 'Test passed.'}</p>
    : <p className="hm-error" role="alert">{`Test failed: ${props.result.message ?? 'no reason given'}`}</p>;
}

/**
 * Preview rows for one settings change, then the usual Apply flow (backup first, one job at a time).
 * Before Apply, a reload means the preview went stale (409): fetch it again. After Apply, it means the run ended.
 */
export function SettingsChange(props: { edit: SettingsEdit; plan: ChangePlan; backupWhat: string; onPlan(p: ChangePlan): void; onDone(): void; onClose(): void }) {
  const applied = useRef(false);
  const [loading, setLoading] = useState(false);
  const reload = () => {
    if (applied.current) { props.onDone(); return; }
    setLoading(true);
    previewSettings(props.edit).then(props.onPlan, () => { /* the old preview stays, Apply answers again */ }).finally(() => setLoading(false));
  };
  return (
    <div>
      <ChangeList plan={props.plan} backupWhat={props.backupWhat} loading={loading} onReload={reload}
        onApply={(fp) => { applied.current = true; return applySettings(props.edit, fp).catch((e: unknown) => { applied.current = false; throw e; }); }} />
      <button type="button" className="hm-pill" onClick={props.onClose}>Close</button>
    </div>
  );
}
