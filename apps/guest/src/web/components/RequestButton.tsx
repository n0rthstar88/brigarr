import { STATE_WORDS, type GuestRequest, type TitleDetails } from '@brigarr/contracts';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, getMyRequests, sendRequest } from '../api';

export const minutes = (s: number | null) => (s === null ? '' : s < 3600 ? ` · ${Math.max(1, Math.round(s / 60))} min left` : ` · ${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min left`);
export const stateLine = (r: Pick<GuestRequest, 'state' | 'progress' | 'etaSec'>) =>
  `${STATE_WORDS[r.state]}${r.state === 'downloading' && r.progress !== null ? ` · ${Math.round(r.progress * 100)}%${minutes(r.etaSec)}` : ''}`;

/** How often, and how many times, the page asks again after a request is sent: Brigarr's answer (often a decline) comes a few seconds later. */
export const FOLLOW_MS = 4_000;
const FOLLOW_TRIES = 15;

/** Request (movie) or Request… (show: all seasons or picked ones); shows the newest request's state, a decline with its reason. */
export function RequestButton(props: { t: TitleDetails }) {
  const { t } = props;
  const [mine, setMine] = useState<GuestRequest | null | undefined>(undefined);
  const [choosing, setChoosing] = useState(false);
  const [all, setAll] = useState(true);
  const [picked, setPicked] = useState<number[]>([]);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The newest request for this title (the list comes newest first), declined ones included.
  const load = useCallback(() => getMyRequests().then((r) => setMine(r.requests.find((x) => x.kind === t.kind && x.tmdbId === t.tmdbId) ?? null), () => setMine((m) => m ?? null)), [t.kind, t.tmdbId]);
  useEffect(() => { void load(); }, [load]);
  // Just sent: follow it until Brigarr has answered.
  const waiting = done && mine?.state === 'requested';
  useEffect(() => {
    if (!waiting) return;
    let n = 0;
    const timer = setInterval(() => { if (++n > FOLLOW_TRIES) clearInterval(timer); else void load(); }, FOLLOW_MS);
    return () => clearInterval(timer);
  }, [waiting, load]);

  async function send() {
    setBusy(true);
    setError(null);
    try {
      const r = await sendRequest(t.kind === 'movie' ? { kind: 'movie', tmdbId: t.tmdbId } : { kind: 'show', tmdbId: t.tmdbId, seasons: all ? 'all' : [...picked].sort((a, b) => a - b) });
      setMine(r);
      setDone(true);
      setChoosing(false);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not send the request.');
    } finally {
      setBusy(false);
    }
  }

  if (mine === undefined) return null;
  const declined = mine?.state === 'declined' ? mine : null;
  if (mine && !declined) return <p className="hm-muted">{waiting ? "Requested — we'll let you know" : stateLine(mine)}</p>;
  if (!t.requestable) return <p className="hm-muted">This can't be requested on this account.</p>;
  const again = declined ? ' again' : '';
  return (
    <div className="g-request">
      {declined ? <p className="hm-error" role="status">{`Declined${declined.reason ? ` — ${declined.reason}` : ''}`}</p> : null}
      {t.kind === 'movie'
        ? <button type="button" className="hm-btn" disabled={busy} onClick={() => void send()}>{`Request${again}`}</button>
        : <button type="button" className="hm-btn" disabled={busy} onClick={() => setChoosing(true)}>{`Request${again}…`}</button>}
      {choosing ? (
        <fieldset className="g-pin">
          <legend>Which seasons?</legend>
          <label><input type="radio" name="seasons" checked={all} onChange={() => setAll(true)} /> All seasons (and new ones)</label>
          <label><input type="radio" name="seasons" checked={!all} onChange={() => setAll(false)} /> Choose seasons</label>
          {!all ? t.seasonNumbers.map((n) => (
            <label key={n} className="g-check"><input type="checkbox" checked={picked.includes(n)} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, n] : p.filter((x) => x !== n)))} /> {`Season ${n}`}</label>
          )) : null}
          <button type="button" className="hm-btn" disabled={busy || (!all && picked.length === 0)} onClick={() => void send()}>Send request</button>
        </fieldset>
      ) : null}
      {error ? <p className="hm-error" role="alert">{error}</p> : null}
    </div>
  );
}
