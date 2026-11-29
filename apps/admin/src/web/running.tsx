import type { LockState } from '@brigarr/contracts';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { LockHolder } from '@brigarr/contracts';
import { getHeld, getImport, getLock, getProblems } from './api';
import { heldCount } from './simple/downloads';
import { IMPORT_COUNT_POLL_MS, POLL_MS } from './poll';

export type Running = LockState['running'];
interface RunningValue { running: Running; refresh(): void; /** Counts the lock answers, so a free lock is noticed even when it was already free. */ answers: number }

// No provider (pages rendered alone in tests): nothing is known to run, refresh does nothing.
const Ctx = createContext<RunningValue>({ running: null, refresh: () => {}, answers: 0 });

/** Knows what holds the one-change lock: asks once on load and on refresh(), then polls only while something runs. */
export function RunningProvider(props: { children: ReactNode; pollMs?: number }) {
  const [running, setRunning] = useState<Running>(null);
  const [asks, setAsks] = useState(0);
  const [answers, setAnswers] = useState(0);
  const refresh = useCallback(() => setAsks((n) => n + 1), []);

  useEffect(() => {
    let live = true;
    getLock().then((s) => { if (live) { setRunning(s.running); setAnswers((n) => n + 1); } }, () => { /* keep the last answer */ });
    return () => { live = false; };
  }, [asks]);

  useEffect(() => {
    if (running === null) return;
    const t = setInterval(refresh, props.pollMs ?? POLL_MS);
    return () => clearInterval(t);
  }, [running, refresh, props.pollMs]);

  return <Ctx.Provider value={{ running, refresh, answers }}>{props.children}</Ctx.Provider>;
}

export function useRunning(): RunningValue {
  return useContext(Ctx);
}

/** Which sidebar item gets the running chip. */
export function runningItem(r: Running): string | undefined {
  if (!r) return undefined;
  if (r.kind === 'move') return 'moves';
  if (r.kind === 'downloads') return 'held-copies';
  if (r.kind === 'problems') return 'problems';
  if (r.kind === 'requests') return 'requests';
  return r.planKind === 'tags' || r.planKind === null ? 'moves' : r.planKind;
}

// ---- navigation with a target (Show it → Moves on batch N) ----
export type Navigate = (id: string, opts?: { batchId?: number }) => void;
const NavCtx = createContext<Navigate>(() => {});
export const NavigateProvider = NavCtx.Provider;
export function useNavigate(): Navigate {
  return useContext(NavCtx);
}

/**
 * The job a 409 said holds the lock, kept up to date from GET /api/lock (adds its step) and cleared once the
 * lock is answered free. Without a RunningProvider it just keeps what the 409 said.
 */
export function useHeld(): { held: NonNullable<Running> | null; setHeld(h: LockHolder | null): void } {
  const { running, refresh, answers } = useRunning();
  const [held, setHeldState] = useState<LockHolder | null>(null);
  const since = useRef(0);
  useEffect(() => {
    if (held && answers > since.current && running === null) setHeldState(null);
  }, [answers, running, held]);
  // While something holds us back, keep asking: one failed answer must not leave the notice stuck.
  useEffect(() => {
    if (!held) return;
    const t = setInterval(refresh, POLL_MS);
    return () => clearInterval(t);
  }, [held, refresh]);
  const setHeld = useCallback((h: LockHolder | null) => {
    since.current = answers;
    setHeldState(h);
    if (h) refresh();
  }, [answers, refresh]);
  const live = held ? (running && running.kind === held.kind && running.id === held.id ? running : { ...held, step: null }) : null;
  return { held: live, setHeld };
}

// ---- how many held copies wait for a decision (the sidebar badge) ----
interface HeldCountValue { count: number | null; setCount(n: number): void }
const HeldCountCtx = createContext<HeldCountValue>({ count: null, setCount: () => {} });

/** Asks GET /api/held on load and every POLL_MS; the Held copies page pushes its own newer count in with setCount. */
export function HeldCountProvider(props: { children: ReactNode; pollMs?: number }) {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    const ask = () => getHeld().then((jobs) => { if (live) setCount(heldCount(jobs)); }, () => { /* keep the last count */ });
    void ask();
    const t = setInterval(ask, props.pollMs ?? POLL_MS);
    return () => { live = false; clearInterval(t); };
  }, [props.pollMs]);
  return <HeldCountCtx.Provider value={{ count, setCount }}>{props.children}</HeldCountCtx.Provider>;
}

export function useHeldCount(): HeldCountValue {
  return useContext(HeldCountCtx);
}

// ---- how many downloads are stuck on the Import screen (the sidebar badge) ----
const ImportCountCtx = createContext<HeldCountValue>({ count: null, setCount: () => {} });

/** Asks GET /api/import on load and every IMPORT_COUNT_POLL_MS; the Import page (which polls faster itself) pushes its own newer count in with setCount. */
export function ImportCountProvider(props: { children: ReactNode; pollMs?: number }) {
  const [count, setCount] = useState<number | null>(null);
  const pushed = useRef(0);
  const push = useCallback((n: number) => { pushed.current = Date.now(); setCount(n); }, []);
  useEffect(() => {
    let live = true;
    // While the Import page is open it polls the same endpoint itself: skip a poll it just answered.
    const ask = () => {
      if (Date.now() - pushed.current < (props.pollMs ?? IMPORT_COUNT_POLL_MS)) return;
      getImport().then((items) => { if (live) setCount(items.length); }, () => { /* keep the last count */ });
    };
    ask();
    const t = setInterval(ask, props.pollMs ?? IMPORT_COUNT_POLL_MS);
    return () => { live = false; clearInterval(t); };
  }, [props.pollMs]);
  return <ImportCountCtx.Provider value={{ count, setCount: push }}>{props.children}</ImportCountCtx.Provider>;
}

export function useImportCount(): HeldCountValue {
  return useContext(ImportCountCtx);
}

// ---- how many problems are open (the sidebar badge) ----
const ProblemsCountCtx = createContext<HeldCountValue>({ count: null, setCount: () => {} });
/** Problems change at most a few times a day (nightly run, a fix): a slow poll is enough. */
export const PROBLEMS_COUNT_POLL_MS = 5 * 60_000;

/** Asks GET /api/problems on load and every few minutes; the Problems page pushes its own newer count in with setCount. */
export function ProblemsCountProvider(props: { children: ReactNode; pollMs?: number }) {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    const ask = () => getProblems('open').then((v) => { if (live) setCount(v.openCount); }, () => { /* keep the last count */ });
    void ask();
    const t = setInterval(ask, props.pollMs ?? PROBLEMS_COUNT_POLL_MS);
    return () => { live = false; clearInterval(t); };
  }, [props.pollMs]);
  return <ProblemsCountCtx.Provider value={{ count, setCount }}>{props.children}</ProblemsCountCtx.Provider>;
}

export function useProblemsCount(): HeldCountValue {
  return useContext(ProblemsCountCtx);
}
