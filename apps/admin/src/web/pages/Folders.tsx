import { AppSidebar } from '../components/AppSidebar';
import { Drive, SECTION_APP, TargetSection, type Layout } from '@brigarr/contracts';
import { Banner } from '@brigarr/ui';

import { useEffect, useState } from 'react';
import { applyPlan, getFolders, saveLayout, signOut, type FolderCell, type FoldersView } from '../api';
import { ChangeList } from '../components/ChangeList';
import { SimpleChangeList, Tile } from '../components/SimpleChangeList';
import { folderStatusLines } from '../simple/folders';
import { useViewMode } from '../view-mode';
import { TARGET_LABELS } from '../labels';

const APP_NAME = { sonarr: 'Sonarr', radarr: 'Radarr' } as const;

function Mark(props: { label: string; ok: boolean | null; okText: string; badText: string; noneText?: string }) {
  const text = props.ok === null ? props.noneText ?? '' : props.ok ? props.okText : props.badText;
  return (
    <span
      className={props.ok === null ? 'hm-muted' : props.ok ? 'hm-ok' : 'hm-wa'}
      aria-label={`${props.label}: ${text}`}
      role="img"
      style={{ marginRight: 6 }}
    >
      {props.ok === null ? '—' : props.ok ? '✓' : '✗'}
    </span>
  );
}

function Cell(props: { cell: FolderCell }) {
  const { cell } = props;
  const where = `${TARGET_LABELS[cell.section]} on ${cell.drive}`;
  const app = APP_NAME[SECTION_APP[cell.section]];
  return (
    <td data-cell={`${cell.section}:${cell.drive}`}>
      <Mark label={where} ok={cell.folder} okText="folder ok" badText="folder missing" />
      <Mark label={where} ok={cell.root} okText={`${app} root added`} badText={`${app} root missing`} />
      <Mark label={where} ok={cell.jellyfin} okText="Jellyfin library path set" badText="Jellyfin library path missing" noneText="no managed Jellyfin" />
    </td>
  );
}

export function FoldersPage(props: { onNavigate?(id: string): void }) {
  const [view, setView] = useState<FoldersView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [driveError, setDriveError] = useState<string | null>(null);
  const simple = useViewMode().mode === 'simple';

  const load = () => {
    getFolders().then((v) => { setView(v); setError(null); }, () => setError('Could not load the folder preview.'));
  };
  useEffect(load, []);

  async function save(layout: Layout) {
    try {
      await saveLayout(layout);
      setDriveError(null);
      load();
    } catch (e) {
      setDriveError(e instanceof Error ? e.message : 'Could not save the drives.');
    }
  }

  function addDrive() {
    const name = typed.trim();
    if (!Drive.safeParse(name).success) return setDriveError('Drive names look like data4.');
    if (!view) return;
    if (view.layout.drives.includes(name)) return setDriveError(`${name} is already in the list.`);
    setTyped('');
    void save({ drives: [...view.layout.drives, name], defaultDrive: view.layout.defaultDrive });
  }

  const cellOf = (section: TargetSection, drive: string) => view?.cells.find((c) => c.section === section && c.drive === drive);
  const legacy = view?.legacy;

  return (
    <div className={`hm-shell${menuOpen ? ' open' : ''}`}>
      <AppSidebar active="folders" onSelect={(id) => { setMenuOpen(false); if (id !== 'folders') props.onNavigate?.(id); }} onSignOut={() => void signOut()} />
      <main className="hm-main">
        <button type="button" className="hm-pill hm-menu" onClick={() => setMenuOpen((o) => !o)}>☰ Menu</button>
        <h2>Folders &amp; drives</h2>
        {error ? <Banner>{error}</Banner> : null}
        {view ? (
          <>
            <div className="hm-panel">
              <label>
                Default drive{' '}
                <select
                  className="hm-select"
                  aria-label="Default drive"
                  value={view.layout.defaultDrive}
                  onChange={(e) => void save({ drives: view.layout.drives, defaultDrive: e.target.value })}
                >
                  {view.layout.drives.map((d) => <option key={d} value={d}>{d}</option>)}
                </select>
              </label>
              <p>
                <input
                  className="hm-search"
                  aria-label="New drive"
                  placeholder="data4"
                  value={typed}
                  onChange={(e) => setTyped(e.target.value)}
                />{' '}
                <button type="button" className="hm-pill" onClick={addDrive}>{simple ? 'Add a drive (its name, like data4)' : 'Add a drive'}</button>
              </p>
              {driveError ? <p className="hm-error">{driveError}</p> : null}
            </div>
            {simple ? (
              <div className="hm-panel" data-testid="folder-status">
                {folderStatusLines(view.cells, view.layout.drives).map((l) => (
                  <div key={l.text} className="hm-simple-line">
                    <Tile tone={l.tone} label={l.tone === 'ok' ? 'set up' : 'needs folders'} />
                    <span>{l.text}</span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="hm-panel">
                <p className="hm-muted">Each cell shows: folder exists, Sonarr or Radarr root added, Jellyfin library path set.</p>
                <table className="hm-table">
                  <thead><tr><th>Section</th>{view.layout.drives.map((d) => <th key={d}>{d}</th>)}</tr></thead>
                  <tbody>
                    {TargetSection.options.map((s) => (
                      <tr key={s}>
                        <td>{TARGET_LABELS[s]}</td>
                        {view.layout.drives.map((d) => {
                          const cell = cellOf(s, d);
                          return cell ? <Cell key={d} cell={cell} /> : <td key={d} />;
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {legacy && (legacy.sonarr > 0 || legacy.radarr > 0) ? (
                  <p className="hm-muted">{`Old shared Anime folder: ${legacy.sonarr} shows, ${legacy.radarr} movies still there. It's removed once empty.`}</p>
                ) : null}
              </div>
            )}
            {simple
              ? <SimpleChangeList plan={view.plan} onApply={(fingerprint) => applyPlan('folders', { fingerprint })} onReload={load} />
              : <ChangeList plan={view.plan} onApply={(fingerprint) => applyPlan('folders', { fingerprint })} onReload={load} />}
          </>
        ) : null}
      </main>
    </div>
  );
}
