import { AppSidebar } from '../components/AppSidebar';
import {
  REVIEW_REASON_TEXT, ReviewReason,
  type ChangeLogEntry, type ClassificationReport, type LibraryRow, type TargetSection,
} from '@brigarr/contracts';
import { Banner, SectionPicker } from '@brigarr/ui';

import { useEffect, useState } from 'react';
import { useViewMode } from '../view-mode';
import { getChangeLog, getLibrary, getReport, pinTitle, runClassification, signOut, unpinTitle } from '../api';
import { SECTIONS_FOR, SECTION_LABELS, TAG_LABELS, TARGET_LABELS, sidebarCounts, tmdbWarning } from '../labels';

const PAGE = 60;

const needYou = (n: number) => (n === 0 ? 'Nothing needs you right now ✓' : n === 1 ? '1 title needs you' : `${n.toLocaleString('en-US')} titles need you`);

function Summary(props: { report: ClassificationReport }) {
  const r = props.report;
  const pct = (r.noReviewShare * 100).toFixed(1);
  return (
    <p className={`hm-summary ${r.meetsTarget ? 'hm-ok' : 'hm-wa'}`}>
      {`${r.noReview.toLocaleString()} of ${r.total.toLocaleString()} titles sorted without review (${pct}%), target 95%`}
    </p>
  );
}

function ReviewRow(props: { row: LibraryRow; onPinned(key: string): void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const c = props.row.classification!;
  async function pick(section: string) {
    setBusy(true);
    try {
      await pinTitle(props.row.key, section as TargetSection);
      props.onPinned(props.row.key);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not pin this title.');
      setBusy(false);
    }
  }
  return (
    <div className="hm-review-row" data-testid={`review-${props.row.key}`}>
      {props.row.posterUrl ? <img className="poster" src={props.row.posterUrl} alt="" loading="lazy" /> : <div className="poster" />}
      <div>
        <strong>{props.row.title}</strong>{' '}
        <span className="hm-muted">
          {[props.row.year, props.row.kind === 'movie' ? 'Movie' : 'Show', TAG_LABELS[c.rating]].filter((x) => x !== null).join(' · ')}
        </span>
        {c.review.map((r) => <p key={r} className="hm-reason">{REVIEW_REASON_TEXT[r]}</p>)}
        <ul className="hm-why">{c.why.map((w) => <li key={w}>{w}</li>)}</ul>
        <SectionPicker
          options={SECTIONS_FOR[props.row.kind].map((s) => ({ id: s, label: TARGET_LABELS[s] }))}
          value={c.section}
          suggested={c.suggested}
          disabled={busy}
          onPick={(s) => void pick(s)}
        />
        {error ? <p className="hm-error">{error}</p> : null}
      </div>
    </div>
  );
}

export function ReviewPage(props: { onNavigate?(id: string): void }) {
  const [report, setReport] = useState<ClassificationReport | null>(null);
  const [rows, setRows] = useState<LibraryRow[]>([]);
  const [total, setTotal] = useState(0);
  const [counted, setCounted] = useState(false);
  const [offset, setOffset] = useState(0);
  const [log, setLog] = useState<ChangeLogEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [reload, setReload] = useState(0);
  const simple = useViewMode().mode === 'simple';

  const loadReport = () => void getReport().then(setReport, () => setError('Could not load the report.'));
  const loadLog = () => void getChangeLog(20).then((r) => setLog(r.entries), () => setLog([]));
  useEffect(() => {
    loadReport();
    loadLog();
  }, []);

  useEffect(() => {
    let live = true;
    getLibrary({ review: '1', limit: PAGE, offset })
      .then((page) => {
        if (!live) return;
        setRows((prev) => (offset === 0 ? page.items : [...prev, ...page.items]));
        setTotal(page.total);
        setCounted(true);
      })
      .catch(() => live && setError('Could not load the review list.'));
    return () => {
      live = false;
    };
  }, [offset, reload]);

  function pinned(key: string) {
    setRows((prev) => prev.filter((r) => r.key !== key));
    setTotal((t) => Math.max(0, t - 1));
    loadReport();
    loadLog();
  }

  async function undo(entry: ChangeLogEntry) {
    if (!entry.key) return;
    await unpinTitle(entry.key).catch(() => setError('Could not undo that pin.'));
    loadReport();
    loadLog();
    setOffset(0);
    setReload((n) => n + 1);
  }

  async function rerun() {
    const next = await runClassification().catch(() => null);
    if (next) setReport(next);
    else setError('Could not run classification.');
    setOffset(0);
    setReload((n) => n + 1);
  }

  function select(id: string) {
    setMenuOpen(false);
    if (id !== 'review') props.onNavigate?.(id);
  }

  const tmdb = report ? tmdbWarning(report) : null;
  return (
    <div className={`hm-shell${menuOpen ? ' open' : ''}`}>
      <AppSidebar active="review" counts={sidebarCounts(report)} onSelect={select} onSignOut={() => void signOut()} />
      <main className="hm-main">
        <button type="button" className="hm-pill hm-menu" onClick={() => setMenuOpen((o) => !o)}>☰ Menu</button>
        <h2>Review</h2>
        {error ? <Banner>{error}</Banner> : null}
        {report && report.ranAt === null ? <p className="hm-muted">Not sorted yet. The first run starts after the library refresh.</p> : null}
        {report && report.ranAt !== null ? (
          <>
            {simple ? (counted ? <p className="hm-summary">{needYou(total)}</p> : null) : <Summary report={report} />}
            {tmdb ? <Banner>{tmdb}</Banner> : null}
            {report.skipped > 0 ? <Banner>{`${report.skipped.toLocaleString()} ${report.skipped === 1 ? 'title' : 'titles'} skipped (bad data)`}</Banner> : null}
            {report.orphanPins.map((p) => (
              <Banner key={p.stableId}>{`Pinned title not in library: ${p.stableId} → ${TARGET_LABELS[p.section]}`}</Banner>
            ))}
            <div className="hm-panel">
              <h3>Would move</h3>
              {report.moves.length === 0 ? <p className="hm-muted">Nothing would move.</p> : (
                <table className="hm-table">
                  <thead><tr><th>From folder</th><th>To section</th><th>Titles</th></tr></thead>
                  <tbody>
                    {report.moves.map((m) => (
                      <tr key={`${m.from}>${m.to}`}><td>{SECTION_LABELS[m.from]}</td><td>{TARGET_LABELS[m.to]}</td><td>{m.count.toLocaleString()}</td></tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
            <div className="hm-panel">
              <h3>Why titles need review</h3>
              <table className="hm-table">
                <tbody>
                  {ReviewReason.options.map((r) => (
                    <tr key={r}><td>{REVIEW_REASON_TEXT[r]}</td><td>{(report.byReason[r] ?? 0).toLocaleString()}</td></tr>
                  ))}
                </tbody>
              </table>
              <p className="hm-muted">{`Your corrections so far: ${report.corrections.toLocaleString()}`}</p>
              <button type="button" className="hm-btn" onClick={() => void rerun()}>Run again</button>
            </div>
          </>
        ) : null}
        <div className="hm-panel">
          <h3>{`Needs review (${total.toLocaleString()})`}</h3>
          {rows.length === 0 ? <p className="hm-muted">Nothing to review.</p> : null}
          {rows.filter((r) => r.classification).map((r) => <ReviewRow key={r.key} row={r} onPinned={pinned} />)}
          {rows.length < total ? (
            <p><button type="button" className="hm-btn" onClick={() => setOffset(rows.length)}>Load more</button></p>
          ) : null}
        </div>
        {log.length > 0 ? (
          <div className="hm-panel">
            <h3>Recent decisions</h3>
            <table className="hm-table">
              <tbody>
                {log.map((e, n) => {
                  const after = (e.after as { pinned?: TargetSection | null } | null)?.pinned;
                  return (
                    <tr key={`${e.at}-${n}`}>
                      <td>{new Date(e.at).toLocaleString()}</td>
                      <td>{e.who}</td>
                      <td>{e.action === 'pin' && after ? `Pinned ${e.target} to ${TARGET_LABELS[after]}` : `Unpinned ${e.target}`}</td>
                      <td>{e.action === 'pin' && e.key ? <button type="button" className="hm-pill" onClick={() => void undo(e)}>Undo</button> : null}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}
      </main>
    </div>
  );
}
