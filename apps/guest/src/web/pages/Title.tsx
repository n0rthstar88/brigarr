import type { MediaKind, TitleCard, TitleDetails } from '@brigarr/contracts';
import { useEffect, useState } from 'react';
import { ApiError, getTitle } from '../api';
import { RequestButton } from '../components/RequestButton';
import { TitleRow } from '../components/TitleCard';

export function TitlePage(props: { kind: MediaKind; id: number; onOpen(card: TitleCard): void; onPerson?(id: number): void }) {
  const [t, setT] = useState<TitleDetails | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setT(null);
    setError(null);
    getTitle(props.kind, props.id).then(setT, (e) => setError(e instanceof ApiError && e.status === 404 ? "We couldn't find that title." : e instanceof Error ? e.message : 'Could not load this title.'));
  }, [props.kind, props.id]);
  if (error) return <p className="hm-muted">{error}</p>;
  if (!t) return <p className="hm-muted">Loading…</p>;
  const facts = [t.year, t.rating, t.runtimeMin ? `${t.runtimeMin} min` : null, t.seasons ? `${t.seasons} season${t.seasons === 1 ? '' : 's'}` : null, ...t.genres].filter(Boolean);
  return (
    <article className="g-title">
      {t.backdrop ? <img className="g-backdrop" src={t.backdrop} alt="" /> : null}
      <div className="g-head">
        <div className="hm-card g-poster">{t.poster ? <img src={t.poster} alt="" /> : null}</div>
        <div>
          <h1>{t.title}</h1>
          <p className="hm-muted">{facts.join(' · ')}</p>
          {!t.available ? <RequestButton t={t} /> : null}
          {t.available && t.watchUrl
            ? <p><span className="hm-ok">In your library</span> — <a className="hm-btn" href={t.watchUrl} target="_blank" rel="noopener noreferrer">Watch in Jellyfin</a></p>
            : <p className="hm-muted">Not in the library yet</p>}
          <p className="g-actions">
            {t.trailer ? <a className="hm-pill" href={t.trailer} target="_blank" rel="noopener noreferrer">Trailer</a> : null}
          </p>
        </div>
      </div>
      <p>{t.overview}</p>
      {t.cast.length ? (
        <section className="g-row"><h2>Cast</h2><div className="g-strip">
          {t.cast.map((c) => (
            <button key={c.personId} type="button" className="g-person" onClick={() => props.onPerson?.(c.personId)}>
              <span className="g-face">{c.photo ? <img src={c.photo} alt="" loading="lazy" /> : null}</span>
              <span>{c.name}</span>{c.character ? <small className="hm-muted">{c.character}</small> : null}
            </button>
          ))}
        </div></section>
      ) : null}
      {t.similar.length ? <TitleRow title="More like this" items={t.similar} onOpen={props.onOpen} /> : null}
    </article>
  );
}
