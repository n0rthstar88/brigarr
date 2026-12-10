// Pick another release: the app's own search for one movie, season or episode, shown plainly; Grab sends one
// release through the app, so it downloads and gets checked like every download (spec 6.8).
import type { Release, ReleaseTarget, SearchHit } from '@brigarr/contracts';
import { useEffect, useRef, useState } from 'react';
import { ConflictError, getEpisodes, getReleases, grabRelease, type EpisodeOption } from '../api';
import { rejectedLine, releaseAge, releaseSize, simpleReleaseLine } from '../simple/releases';
import { useViewMode } from '../view-mode';
import { TitleSearch } from './TitleSearch';

type App = 'sonarr' | 'radarr';
export interface PickerTitle { app: App; titleId: number; title: string; season?: number | null; /** Start on this one episode (the show page's episode Search). */ episodeId?: number }

const SEARCHING = 'Searching your indexers… this can take a minute';
const SEARCH_FAILED = 'The search did not work. Your indexers may be slow or down.';
const SENT = 'Sent to SABnzbd. It will show up here when it finishes.';

/** A rejected release can be grabbed anyway, unless the app blocklisted it (the server refuses those too). */
const canGrabAnyway = (r: Release) => !r.allowed && !r.rejections.some((x) => /blocklist/i.test(x));

function firstSeason(eps: EpisodeOption[], wanted: number | null | undefined): number | null {
  const seasons = [...new Set(eps.map((e) => e.season))].sort((a, b) => a - b);
  if (wanted !== undefined && wanted !== null && seasons.includes(wanted)) return wanted;
  return seasons.find((s) => s > 0) ?? seasons[0] ?? null;
}

/** The picker for one title. Without a title it starts with a search over the library (Held copies know only a name). */
export function ReleasePicker(props: { target?: PickerTitle; initialTerm?: string; onClose(): void }) {
  const simple = useViewMode().mode === 'simple';
  const [title, setTitle] = useState<PickerTitle | null>(props.target ?? null);
  const [picked, setPicked] = useState<SearchHit | null>(null);
  const [episodes, setEpisodes] = useState<EpisodeOption[] | null>(null);
  const [season, setSeason] = useState<number | null>(null);
  const [episodeId, setEpisodeId] = useState<number | null>(null);
  const [releases, setReleases] = useState<Release[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [asking, setAsking] = useState<{ release: Release; anyway: boolean } | null>(null);
  const [grabbing, setGrabbing] = useState(false);
  const [grabProblem, setGrabProblem] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const mounted = useRef(true);
  const token = useRef(0);
  const epToken = useRef(0);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  // A show: its episodes, so James can say which season (or one episode) to search.
  useEffect(() => {
    if (!title || title.app !== 'sonarr') return;
    const mine = ++epToken.current;
    setEpisodes(null);
    getEpisodes(title.titleId).then((eps) => {
      if (!mounted.current || epToken.current !== mine) return;
      setEpisodes(eps);
      const start = eps.find((e) => e.id === title.episodeId);
      setSeason(firstSeason(eps, start ? start.season : title.season));
      setEpisodeId(start ? start.id : null);
    }).catch(() => { if (mounted.current && epToken.current === mine) setFailed('Could not load the episodes. Try again.'); });
  }, [title]);

  const query: ReleaseTarget | null = !title ? null
    : title.app === 'radarr' ? { app: 'radarr', titleId: title.titleId }
    : episodeId !== null ? { app: 'sonarr', titleId: title.titleId, episodeId }
    : season !== null ? { app: 'sonarr', titleId: title.titleId, season }
    : null;
  const queryKey = query ? JSON.stringify(query) : '';

  async function search(q: ReleaseTarget) {
    const mine = ++token.current;
    setSearching(true);
    setFailed(null);
    setReleases(null);
    setAsking(null);
    try {
      const found = await getReleases(q);
      if (mounted.current && token.current === mine) setReleases(found);
    } catch {
      if (mounted.current && token.current === mine) setFailed(SEARCH_FAILED);
    } finally {
      if (mounted.current && token.current === mine) setSearching(false);
    }
  }

  useEffect(() => { if (query) void search(query); }, [queryKey]); // eslint-disable-line react-hooks/exhaustive-deps

  async function grab(r: Release, anyway: boolean) {
    if (!query) return;
    setGrabbing(true);
    setGrabProblem(null);
    try {
      await grabRelease(query, { guid: r.guid, indexerId: r.indexerId }, anyway);
      if (mounted.current) { setSent(true); setAsking(null); }
    } catch (e) {
      if (mounted.current) setGrabProblem(e instanceof ConflictError || e instanceof Error ? e.message : 'Could not send it.');
    } finally {
      if (mounted.current) setGrabbing(false);
    }
  }

  function pickTitle(h: SearchHit) {
    if (h.id === null) return;
    setPicked(h);
    setTitle({ app: h.app, titleId: h.id, title: h.title });
  }

  const seasons = episodes ? [...new Set(episodes.map((e) => e.season))].sort((a, b) => a - b) : [];
  const inSeason = episodes?.filter((e) => e.season === season) ?? [];

  return (
    <div className="hm-panel hm-picker-dialog" role="dialog" aria-label="Pick another release">
      <h3>{title ? `Pick another release — ${title.title}` : 'Pick another release'}</h3>
      {sent ? (
        <>
          <p className="hm-ok">{SENT}</p>
          <button type="button" className="hm-pill" onClick={props.onClose}>Close</button>
        </>
      ) : (
        <>
          {!props.target ? (
            <TitleSearch
              initial={props.initialTerm ?? ''}
              picked={picked}
              onPick={pickTitle}
              refuse={(h) => (h.inLibrary && h.id !== null ? null : 'Add it to your library first (Import screen).')}
              label="Which title?"
              disabled={searching || grabbing}
            />
          ) : null}
          {title?.app === 'sonarr' && episodes ? (
            <p>
              <label>Season{' '}
                <select value={season ?? ''} disabled={searching || grabbing} onChange={(e) => { setSeason(e.target.value === '' ? null : Number(e.target.value)); setEpisodeId(null); }}>
                  {seasons.map((s) => <option key={s} value={s}>{s === 0 ? 'Specials' : `Season ${s}`}</option>)}
                </select>
              </label>{' '}
              <label>Episode{' '}
                <select value={episodeId ?? ''} disabled={searching || grabbing} onChange={(e) => setEpisodeId(e.target.value === '' ? null : Number(e.target.value))}>
                  <option value="">Whole season</option>
                  {inSeason.map((e) => <option key={e.id} value={e.id}>{`Episode ${e.episode}${e.title ? ` · ${e.title}` : ''}`}</option>)}
                </select>
              </label>
            </p>
          ) : null}
          {searching ? <p className="hm-muted">{SEARCHING}</p> : null}
          {failed ? (
            <div>
              <p className="hm-error" role="alert">{failed}</p>
              <button type="button" className="hm-btn" onClick={() => { if (query) void search(query); else if (title) setTitle({ ...title }); }}>Try again</button>
            </div>
          ) : null}
          {releases && releases.length === 0 ? <p className="hm-muted">Your indexers found nothing for this. Try another season or episode, or try again later.</p> : null}
          {releases && releases.length > 0 ? (
            <table className="hm-table hm-releases">
              <thead>
                {simple ? (
                  <tr><th>Release</th><th>Indexer</th><th /></tr>
                ) : (
                  <tr><th>Release name</th><th>Quality</th><th>Languages</th><th>Size</th><th>Score</th><th>Formats</th><th>Indexer</th><th>Group</th><th>Age</th><th /></tr>
                )}
              </thead>
              <tbody>
                {releases.map((r) => (
                  <tr key={`${r.indexerId}:${r.guid}`} data-testid="release-row" data-guid={r.guid} className={r.allowed ? '' : 'hm-release-off'}>
                    {simple ? (
                      <>
                        <td>{simpleReleaseLine(r)}{r.allowed ? null : <div className="hm-muted">{rejectedLine(r)}</div>}</td>
                        <td>{r.indexer}</td>
                      </>
                    ) : (
                      <>
                        <td>{r.title}{r.allowed ? null : <div className="hm-muted">{rejectedLine(r)}</div>}</td>
                        <td>{r.quality}</td>
                        <td>{r.languages.join(' + ') || '—'}</td>
                        <td>{releaseSize(r.sizeBytes)}</td>
                        <td>{String(r.score)}</td>
                        <td>{r.formats.join(', ') || '—'}</td>
                        <td>{r.indexer}</td>
                        <td>{r.releaseGroup ?? '—'}</td>
                        <td>{releaseAge(r.ageDays)}</td>
                      </>
                    )}
                    <td>{r.allowed || canGrabAnyway(r) ? (
                      <button type="button" className="hm-pill" disabled={grabbing} onClick={() => { setAsking({ release: r, anyway: !r.allowed }); setGrabProblem(null); }}>
                        {r.allowed ? 'Grab' : 'Grab anyway'}
                      </button>
                    ) : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          {asking ? (
            <div className="hm-banner" data-testid="grab-confirm">
              {asking.anyway ? (
                <p>{`Download ${asking.release.title} anyway? It was turned down because: ${asking.release.rejections.join('; ')}. It will be checked like every download.`}</p>
              ) : (
                <p>{`Download ${asking.release.title}? It will be checked like every download.`}</p>
              )}
              <button type="button" className="hm-btn" disabled={grabbing} onClick={() => void grab(asking.release, asking.anyway)}>
                {asking.anyway ? 'Yes, download it anyway' : 'Yes, download it'}
              </button>{' '}
              <button type="button" className="hm-pill" disabled={grabbing} onClick={() => setAsking(null)}>Cancel</button>
            </div>
          ) : null}
          {grabProblem ? <p className="hm-error" role="alert">{grabProblem}</p> : null}
          <p><button type="button" className="hm-pill" onClick={props.onClose}>Close</button></p>
        </>
      )}
    </div>
  );
}
