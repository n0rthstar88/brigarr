import type { SearchHit } from '@brigarr/contracts';
import { useEffect, useRef, useState } from 'react';
import { searchTitles } from '../api';
import { TARGET_LABELS } from '../labels';

export const hitKey = (h: SearchHit) => `${h.app}:${h.id ?? `new-${h.tmdbId ?? h.tvdbId}`}`;

/** One search box over movies and shows, results with Show/Movie chips and where each one stands. */
export function TitleSearch(props: {
  initial: string;
  picked: SearchHit | null;
  onPick(hit: SearchHit): void;
  /** Hits that can't be picked say why (e.g. not in the library, in the Add a download dialog). */
  refuse?(hit: SearchHit): string | null;
  label?: string;
  /** Picking is off while something is in flight. */
  disabled?: boolean;
}) {
  const [term, setTerm] = useState(props.initial);
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const token = useRef(0);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  async function search(t: string) {
    const text = t.trim();
    if (text === '') return;
    const mine = ++token.current;
    setBusy(true);
    setProblem(null);
    try {
      const found = await searchTitles(text);
      if (mounted.current && token.current === mine) setHits(found);
    } catch (e) {
      if (mounted.current && token.current === mine) setProblem(e instanceof Error ? e.message : 'The search did not work.');
    } finally {
      if (mounted.current && token.current === mine) setBusy(false);
    }
  }

  useEffect(() => { if (props.initial.trim() !== '') void search(props.initial); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div>
      <form className="hm-import-search" onSubmit={(e) => { e.preventDefault(); void search(term); }}>
        <input className="hm-search" aria-label={props.label ?? 'Search for the title'} value={term} onChange={(e) => setTerm(e.target.value)} />{' '}
        <button type="submit" className="hm-pill" disabled={busy || term.trim() === ''}>Search</button>
      </form>
      {busy ? <p className="hm-muted">Searching…</p> : null}
      {problem ? <p className="hm-error" role="alert">{problem}</p> : null}
      {hits && hits.length === 0 && !busy ? <p className="hm-muted">Nothing found. Try fewer words.</p> : null}
      {hits?.map((h) => {
        const refused = props.refuse?.(h) ?? null;
        const on = props.picked !== null && hitKey(props.picked) === hitKey(h);
        return (
          <div key={hitKey(h)} className={`hm-import-hit${on ? ' pick' : ''}`}>
            <button type="button" className="hm-import-hitbtn" aria-pressed={on} disabled={refused !== null || props.disabled === true} onClick={() => props.onPick(h)}>
              <span className="hm-import-name">{h.title}</span>{' '}
              <span className="hm-chip">{`${h.kind === 'show' ? 'Show' : 'Movie'}${h.year ? ` · ${h.year}` : ''}`}</span>
              <span className="hm-muted hm-import-sub">{h.inLibrary ? `In your library · ${h.section ? TARGET_LABELS[h.section] : 'no section yet'}` : 'Not in your library'}</span>
            </button>
            {refused ? <span className="hm-muted hm-import-sub">{refused}</span> : null}
          </div>
        );
      })}
    </div>
  );
}
