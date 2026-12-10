// One episode on the show page, laid out like Sonarr's: monitor, number, title, air date, file, and what Brigarr knows.
import type { EpisodeFileView, EpisodeView } from '@brigarr/contracts';
import { airDate, fileLine, fileRange, statusText } from '../simple/show';

export function EpisodeRow(props: {
  episode: EpisodeView;
  /** Every episode of the season, to name a multi-episode file's range. */
  season: EpisodeView[];
  file: EpisodeFileView | null;
  advanced: boolean;
  writes: boolean;
  busy: boolean;
  onMonitor(monitored: boolean): void;
  onOpen(): void;
  onHeld(): void;
}) {
  const e = props.episode;
  const range = props.file ? fileRange(props.file, props.season) : null;
  // A file holding several episodes is shown once, on its first episode; the others point at it.
  const first = props.file ? props.season.filter((x) => props.file!.episodeIds.includes(x.id)).sort((a, b) => a.episode - b.episode)[0] : undefined;
  const status = statusText(e.status);
  const missing = !props.file && e.aired && e.monitored;
  return (
    <tr data-testid="episode" data-episode={String(e.id)}>
      <td>
        <input type="checkbox" aria-label={`Monitor episode ${e.episode}`} checked={e.monitored} disabled={!props.writes || props.busy}
          onChange={() => props.onMonitor(!e.monitored)} />
      </td>
      <td><button type="button" className="hm-link" aria-label={`Episode ${e.episode} details`} onClick={props.onOpen}>{e.episode}</button></td>
      <td>{e.title ?? 'TBA'}</td>
      <td>{airDate(e.airDate)}</td>
      <td>
        {props.file && first && first.id !== e.id ? (
          <span className="hm-muted">{`Part of ${range}`}</span>
        ) : props.file ? (
          <span>{range ? `${range} · ` : ''}{fileLine(props.file, props.advanced)}</span>
        ) : missing ? (
          <span className="hm-error">Missing</span>
        ) : (
          <span className="hm-muted">{e.aired ? 'Not monitored' : 'Unaired'}</span>
        )}
      </td>
      <td>
        {e.status?.kind === 'held' ? (
          <button type="button" className="hm-link" onClick={props.onHeld}>{status}</button>
        ) : status ? <span className="hm-ok">{status}</span> : null}
      </td>
    </tr>
  );
}
