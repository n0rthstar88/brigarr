import type { TitleCard as Card } from '@brigarr/contracts';
import { useEffect, useState } from 'react';
import { ApiError, search } from '../api';
import { TitleCard } from '../components/TitleCard';

export function SearchPage(props: { onOpen(card: Card): void }) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<Card[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const term = q.trim();
    if (!term) { setResults(null); setError(null); return; }
    const t = setTimeout(() => {
      search(term).then((r) => { setResults(r.results); setError(null); }, (e) => setError(e instanceof ApiError ? e.message : 'Search failed.'));
    }, 300);
    return () => clearTimeout(t);
  }, [q]);
  return (
    <>
      <input className="hm-search" type="search" placeholder="Search movies and shows" aria-label="Search movies and shows" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      {error ? <p className="hm-error" role="alert">{error}</p> : null}
      {results && results.length === 0 ? <p className="hm-muted">Nothing found.</p> : null}
      <div className="hm-grid g-results">{(results ?? []).map((c) => <TitleCard key={`${c.kind}:${c.tmdbId}`} card={c} onOpen={props.onOpen} />)}</div>
    </>
  );
}
