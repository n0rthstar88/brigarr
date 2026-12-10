// "On the server": what Brigarr has of a title, read only. Shows: each season "x of y", folding open to its episodes.
import type { GuestEpisode, GuestProgress, GuestSeason } from '@brigarr/contracts';
import { useState } from 'react';

const EPISODE: Record<GuestEpisode['state'], string> = {
  ready: 'On the server', missing: 'Missing', downloading: 'Downloading', checking: 'Being checked', 'not-aired': 'Not aired yet',
};
const MOVIE: Record<Exclude<Extract<GuestProgress, { kind: 'movie' }>['state'], 'ready'>, string> = {
  missing: 'Wanted, not downloaded yet', downloading: 'Downloading', checking: 'Being checked', 'not-released': 'Not released yet',
};
const withPercent = (text: string, state: string, percent: number | null) => (state === 'downloading' && percent !== null ? `${text} ${percent}%` : text);

function seasonLine(s: GuestSeason): string {
  const name = s.season === 0 ? 'Specials' : `Season ${s.season}`;
  if (s.aired === 0) return `${name} · Not aired yet`;
  return `${name} · ${s.onDisk} of ${s.aired}${s.onDisk >= s.aired ? ' ✓' : ''}`;
}

function Season(props: { s: GuestSeason }) {
  const [open, setOpen] = useState(false);
  return (
    <li>
      <button type="button" className="hm-pill" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{seasonLine(props.s)}</button>
      {open ? (
        <ul className="g-episodes">
          {props.s.episodes.map((e) => (
            <li key={e.episode}>
              <span>{`${e.episode}. ${e.title ?? 'TBA'}`}</span>{' '}
              <span className={e.state === 'ready' ? 'hm-ok' : e.state === 'missing' ? 'hm-error' : 'hm-muted'}>{withPercent(EPISODE[e.state], e.state, e.percent)}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

export function OnServer(props: { progress: GuestProgress }) {
  const p = props.progress;
  if (p.kind === 'movie') {
    if (p.state === 'ready') return null; // "In your library" already says it
    return <p className="hm-muted">{`On the server: ${withPercent(MOVIE[p.state], p.state, p.percent)}`}</p>;
  }
  if (p.seasons.length === 0) return null;
  return (
    <section className="g-row g-onserver">
      <h2>On the server</h2>
      <ul className="g-seasons">{p.seasons.map((s) => <Season key={s.season} s={s} />)}</ul>
    </section>
  );
}
