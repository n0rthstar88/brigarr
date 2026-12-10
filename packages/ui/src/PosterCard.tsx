import type { ReactNode } from 'react';

/** `onOpen`: the poster and title become one button (a show card opens its show page). */
export function PosterCard(props: { title: string; badge: string; subtitle: string; posterUrl: string | null; children?: ReactNode; onOpen?(): void }) {
  const inner = (
    <>
      {props.posterUrl ? <img src={props.posterUrl} alt="" loading="lazy" /> : null}
      <span className="b">{props.badge}</span>
      <div className="t">
        {props.title}
        {props.subtitle ? <small>{props.subtitle}</small> : null}
      </div>
    </>
  );
  const card = props.onOpen
    ? <button type="button" className="hm-card hm-card-open" aria-label={`Open ${props.title}`} onClick={props.onOpen}>{inner}</button>
    : <div className="hm-card">{inner}</div>;
  if (!props.children) return card;
  return (
    <div className="hm-cardwrap">
      {card}
      <div className="hm-card-actions">{props.children}</div>
    </div>
  );
}
