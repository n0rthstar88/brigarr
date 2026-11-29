import type { Problem, ProblemKind } from '@brigarr/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { getProblems, runProblems, signOut, type ProblemsView } from '../api';
import { AppSidebar } from '../components/AppSidebar';
import { ProblemCard } from '../components/ProblemCard';
import { useProblemsCount } from '../running';
import { KIND_ORDER, KIND_TITLE, NO_PROBLEMS, duration } from '../simple/problems';
import { useViewMode } from '../view-mode';

type Filter = 'open' | 'dismissed';

export function ProblemsPage(props: { onNavigate?(id: string): void }) {
  const [view, setView] = useState<ProblemsView | null>(null);
  const [filter, setFilter] = useState<Filter>('open');
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const simple = useViewMode().mode === 'simple';
  const { setCount } = useProblemsCount();
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const load = useCallback(async (f: Filter) => {
    try {
      const v = await getProblems(f);
      if (!mounted.current) return;
      setView(v);
      setCount(v.openCount);
      setError(null);
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : 'Could not load the problems.');
    }
  }, [setCount]);

  useEffect(() => { void load(filter); }, [load, filter]);

  async function checkNow() {
    setChecking(true);
    setError(null);
    try {
      await runProblems();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The check failed.');
    } finally {
      if (mounted.current) setChecking(false);
      void load(filter);
    }
  }

  const groups = new Map<ProblemKind, Problem[]>();
  for (const p of view?.problems ?? []) groups.set(p.kind, [...(groups.get(p.kind) ?? []), p]);
  const run = view?.run ?? null;

  return (
    <div className={`hm-shell${menuOpen ? ' open' : ''}`}>
      <AppSidebar active="problems" onSelect={(id) => id !== 'problems' && props.onNavigate?.(id)} onSignOut={() => void signOut()} />
      <main className="hm-main">
        <button type="button" className="hm-pill hm-menu" onClick={() => setMenuOpen((o) => !o)}>☰ Menu</button>
        <h1>Problems</h1>
        <div className="hm-panel">
          <p>
            {run ? `Last check: ${new Date(run.startedAt).toLocaleString()} (${duration(run)})` : 'Not checked yet.'}
            {view?.running || checking ? ' · Checking now…' : null}
          </p>
          {run?.skipped.length ? (
            <p className="hm-muted">Skipped: {run.skipped.map((s) => `${s.check === 'all' ? 'everything' : KIND_TITLE[s.check]} (${s.why})`).join('; ')}</p>
          ) : null}
          <button type="button" className="hm-btn" disabled={checking} onClick={() => void checkNow()}>{checking ? 'Checking…' : 'Check now'}</button>{' '}
          <button type="button" className={filter === 'open' ? 'hm-btn' : 'hm-pill'} aria-pressed={filter === 'open'} onClick={() => setFilter('open')}>
            Open{view ? ` (${view.openCount})` : ''}
          </button>{' '}
          <button type="button" className={filter === 'dismissed' ? 'hm-btn' : 'hm-pill'} aria-pressed={filter === 'dismissed'} onClick={() => setFilter('dismissed')}>Marked fine</button>
          {simple ? null : <p className="hm-muted">Runs nightly at 04:00 and on Check now. Fixes always preview first and back up first.</p>}
        </div>
        {error ? <p className="hm-error" role="alert">{error}</p> : null}
        {view === null ? (error ? null : <p className="hm-muted">Loading…</p>) : view.problems.length === 0 ? (
          <p className="hm-ok">{filter === 'open' ? NO_PROBLEMS : 'Nothing is marked fine.'}</p>
        ) : (
          KIND_ORDER.filter((k) => groups.has(k)).map((k) => (
            <div key={k}>
              <h2>{KIND_TITLE[k]} ({groups.get(k)!.length}){simple ? '' : ` · ${k}`}</h2>
              {groups.get(k)!.map((p) => (
                <ProblemCard key={p.id} problem={p} simple={simple} onChanged={() => void load(filter)} onNavigate={props.onNavigate} />
              ))}
            </div>
          ))
        )}
      </main>
    </div>
  );
}
