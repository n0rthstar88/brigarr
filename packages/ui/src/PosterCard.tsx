import type { ReactNode } from 'react';

export function PosterCard(props: { title: string; badge: string; subtitle: string; posterUrl: string | null; children?: ReactNode }) {
  const card = (
    <div className="hm-card">
      {props.posterUrl ? <img src={props.posterUrl} alt="" loading="lazy" /> : null}
      <span className="b">{props.badge}</span>
      <div className="t">
        {props.title}
        {props.subtitle ? <small>{props.subtitle}</small> : null}
      </div>
    </div>
  );
  if (!props.children) return card;
  return (
    <div className="hm-cardwrap">
      {card}
      <div className="hm-card-actions">{props.children}</div>
    </div>
  );
}
