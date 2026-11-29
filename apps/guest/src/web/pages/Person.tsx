import type { PersonDetails, TitleCard as Card } from '@brigarr/contracts';
import { useEffect, useState } from 'react';
import { ApiError, getPerson } from '../api';
import { TitleCard } from '../components/TitleCard';

export function PersonPage(props: { id: number; onOpen(card: Card): void }) {
  const [p, setP] = useState<PersonDetails | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    getPerson(props.id).then(setP, (e) => setError(e instanceof ApiError && e.status === 404 ? "We couldn't find that person." : 'Could not load this page.'));
  }, [props.id]);
  if (error) return <p className="hm-muted">{error}</p>;
  if (!p) return <p className="hm-muted">Loading…</p>;
  return (
    <article>
      <div className="g-head">
        <span className="g-face g-face-big">{p.photo ? <img src={p.photo} alt="" /> : null}</span>
        <div><h1>{p.name}</h1><p className="hm-muted g-bio">{p.bio}</p></div>
      </div>
      <div className="hm-grid g-results">{p.credits.map((c) => <TitleCard key={`${c.kind}:${c.tmdbId}`} card={c} onOpen={props.onOpen} />)}</div>
    </article>
  );
}
