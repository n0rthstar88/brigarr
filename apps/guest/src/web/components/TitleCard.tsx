import type { TitleCard as Card } from '@brigarr/contracts';

export function TitleCard(props: { card: Card; onOpen(card: Card): void }) {
  const c = props.card;
  return (
    <button type="button" className="g-card" onClick={() => props.onOpen(c)} aria-label={`${c.title}${c.year ? ` (${c.year})` : ''}`}>
      <div className="hm-card">
        {c.poster ? <img src={c.poster} alt="" loading="lazy" /> : null}
        {c.available ? <span className="b hm-ok">In your library</span> : null}
        <span className="t">{c.title}<small>{c.year ?? ''}{c.kind === 'show' ? ' · Show' : ''}</small></span>
      </div>
    </button>
  );
}

export function TitleRow(props: { title: string; items: Card[]; error?: string | null; onOpen(card: Card): void }) {
  return (
    <section className="g-row">
      <h2>{props.title}</h2>
      {props.error ? <p className="hm-muted">{props.error}</p> : null}
      <div className="g-strip">{props.items.map((c) => <TitleCard key={`${c.kind}:${c.tmdbId}`} card={c} onOpen={props.onOpen} />)}</div>
    </section>
  );
}
