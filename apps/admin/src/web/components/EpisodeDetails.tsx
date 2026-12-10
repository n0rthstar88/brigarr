// An episode's details, like Sonarr's episode window: Summary (file and media info), History, Search.
import type { EpisodeFileView, EpisodeView, ShowHistoryEvent } from '@brigarr/contracts';
import { useEffect, useState } from 'react';
import { getEpisodeHistory } from '../api';
import { airDate, eventName, fileLine, seasonName } from '../simple/show';
import { ReleasePicker } from './ReleasePicker';

type Tab = 'summary' | 'history' | 'search';

export function EpisodeDetails(props: {
  showId: number;
  showTitle: string;
  episode: EpisodeView;
  file: EpisodeFileView | null;
  advanced: boolean;
  writes: boolean;
  onClose(): void;
}) {
  const e = props.episode;
  const [tab, setTab] = useState<Tab>('summary');
  const [events, setEvents] = useState<ShowHistoryEvent[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (tab !== 'history' || events !== null) return;
    let live = true;
    getEpisodeHistory(props.showId, e.id).then((x) => { if (live) setEvents(x); }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [tab, events, props.showId, e.id]);

  const name = `${seasonName(e.season)} Episode ${e.episode}${e.title ? ` · ${e.title}` : ''}`;
  return (
    <div className="hm-panel hm-picker-dialog" role="dialog" aria-label={name}>
      <h3>{name}</h3>
      <p role="tablist">
        {(['summary', 'history', 'search'] as const).map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} className={`hm-pill${tab === t ? ' on' : ''}`} onClick={() => setTab(t)}>
            {t === 'summary' ? 'Summary' : t === 'history' ? 'History' : 'Search'}
          </button>
        ))}{' '}
        <button type="button" className="hm-pill" onClick={props.onClose}>Close</button>
      </p>
      {tab === 'summary' ? (
        <div>
          <p className="hm-muted">{`Aired ${airDate(e.airDate)} · ${e.monitored ? 'Monitored' : 'Not monitored'}`}</p>
          {e.overview ? <p>{e.overview}</p> : null}
          {props.file ? (
            <dl className="hm-facts">
              <dt>File</dt><dd>{fileLine(props.file, props.advanced)}</dd>
              {props.advanced ? <><dt>Path</dt><dd>{props.file.path}</dd></> : null}
              <dt>Audio</dt><dd>{props.file.audio.join(', ') || '—'}</dd>
              <dt>Subtitles</dt><dd>{props.file.subtitles.join(', ') || 'None'}</dd>
              {props.advanced ? <><dt>Video</dt><dd>{props.file.videoCodec ?? '—'}</dd></> : null}
            </dl>
          ) : <p className="hm-muted">No file for this episode.</p>}
        </div>
      ) : null}
      {tab === 'history' ? (
        failed ? <p className="hm-error" role="alert">Can't reach Sonarr. Try again.</p>
          : events === null ? <p className="hm-muted">Loading…</p>
            : events.length === 0 ? <p className="hm-muted">Nothing has happened to this episode yet.</p>
              : (
                <table className="hm-table">
                  <thead><tr><th>When</th><th>What</th>{props.advanced ? <th>Release</th> : null}<th>Quality</th><th>Note</th></tr></thead>
                  <tbody>
                    {events.map((ev, i) => (
                      <tr key={i}>
                        <td>{new Date(ev.at).toLocaleString()}</td>
                        <td>{eventName(ev.kind)}</td>
                        {props.advanced ? <td>{ev.sourceTitle ?? '—'}</td> : null}
                        <td>{ev.quality ?? '—'}</td>
                        <td>{ev.message ?? ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )
      ) : null}
      {tab === 'search' ? (
        props.writes
          ? <ReleasePicker target={{ app: 'sonarr', titleId: props.showId, title: props.showTitle, episodeId: e.id }} onClose={() => setTab('summary')} />
          : <p className="hm-muted">Writes are off, so nothing can be grabbed right now.</p>
      ) : null}
    </div>
  );
}
