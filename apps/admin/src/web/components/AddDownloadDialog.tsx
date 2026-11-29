import type { ImportTarget, SearchHit } from '@brigarr/contracts';
import { MAX_NZB_BYTES } from '@brigarr/contracts';
import { useState } from 'react';
import { ConflictError, addDownloadFile, addDownloadLink } from '../api';
import { useHeld, runningItem, useNavigate } from '../running';
import { HeldNotice } from './Progress';
import { TitleSearch } from './TitleSearch';

export const ADD_EXPLAINER = "Brigarr hands it to SABnzbd. When it finishes it's checked like every download.";

/** Why this link can't be sent, or null. Never repeats the link itself (it may carry an API key). */
export function linkProblem(text: string): string | null {
  let url: URL;
  try { url = new URL(text.trim()); } catch { return 'That is not a link.'; }
  return url.protocol === 'http:' || url.protocol === 'https:' ? null : 'Links must start with http:// or https://.';
}

export function fileProblem(file: { name: string; size: number }): string | null {
  if (!/\.nzb$/i.test(file.name)) return 'Only .nzb files can be added.';
  if (file.size === 0) return 'That file is empty.';
  if (file.size > MAX_NZB_BYTES) return 'That file is over 2 MB.';
  return null;
}

export function AddDownloadDialog(props: { onClose(): void; onAdded(message: string): void }) {
  const [file, setFile] = useState<File | null>(null);
  const [link, setLink] = useState('');
  const [what, setWhat] = useState<SearchHit | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { held, setHeld } = useHeld();
  const navigate = useNavigate();

  const haveLink = link.trim() !== '';
  const ready = (file !== null) !== haveLink; // exactly one of the two
  const why = file && haveLink ? 'Use either a file or a link, not both.' : !file && !haveLink ? 'Pick an .nzb file or paste a link.' : null;

  async function send() {
    setProblem(null);
    const refused = file ? fileProblem(file) : linkProblem(link);
    if (refused) { setProblem(refused); return; }
    const intended: ImportTarget | null = what && what.id !== null ? { app: what.app, id: what.id, files: [] } : null;
    setBusy(true);
    setHeld(null);
    try {
      if (file) await addDownloadFile(file, intended);
      else await addDownloadLink(link.trim(), intended);
      let from = 'the link';
      if (!file) { try { from = `the link to ${new URL(link.trim()).host}`; } catch { /* checked above */ } }
      props.onAdded(`Sent ${file ? file.name : from} to SABnzbd.${intended ? '' : ' Say what it is on this screen when it finishes.'}`);
    } catch (e) {
      if (e instanceof ConflictError && e.running) setHeld(e.running);
      else setProblem(e instanceof Error ? e.message : 'Could not add it.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="hm-panel" role="dialog" aria-label="Add a download">
      <h3>Add a download</h3>
      <p className="hm-muted">{ADD_EXPLAINER}</p>
      <p>
        <label>NZB file{' '}
          <input type="file" accept=".nzb" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setProblem(null); }} />
        </label>
      </p>
      <p>
        <label>Or a link to an NZB{' '}
          <input className="hm-search" value={link} placeholder="https://" autoComplete="off" onChange={(e) => { setLink(e.target.value); setProblem(null); }} />
        </label>
      </p>
      <h4>What is it? (optional)</h4>
      <TitleSearch
        initial="" picked={what} label="What is it?"
        onPick={setWhat}
        refuse={(h) => (h.inLibrary && h.id !== null ? null : 'Not in your library: add it from the Import screen later.')}
      />
      <p className="hm-muted">{what ? `It will be imported as ${what.title} once it has been checked. For a show, Brigarr works out the episodes from the file names.` : 'If you leave this empty the download waits here as "unknown title".'}</p>
      <button type="button" className="hm-btn" disabled={busy || !ready} onClick={() => void send()}>Add</button>{' '}
      <button type="button" className="hm-pill" onClick={props.onClose}>Cancel</button>
      {why ? <p className="hm-muted">{why}</p> : null}
      {held ? <HeldNotice held={held} onShow={() => navigate(runningItem(held) ?? 'moves')} /> : null}
      {problem ? <p className="hm-error" role="alert">{problem}</p> : null}
    </div>
  );
}
