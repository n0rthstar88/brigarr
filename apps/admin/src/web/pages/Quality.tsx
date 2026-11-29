import { AppSidebar } from '../components/AppSidebar';
import { Banner } from '@brigarr/ui';

import { useEffect, useState } from 'react';
import { applyPlan, getQuality, signOut, type QualityAppView, type QualityView } from '../api';
import { ChangeList } from '../components/ChangeList';
import { SimpleChangeList } from '../components/SimpleChangeList';
import { useViewMode } from '../view-mode';

/** Plain words for each format's place in the order (English first, anything else never). */
const FORMAT_ORDER: Record<string, string> = {
  'Brigarr: English audio': '1st: English audio is preferred.',
  'Brigarr: Dual audio': '2nd: dual or multi audio, which has an English track.',
  'Brigarr: Original language': '3rd: original language with subtitles. Allowed, held for approval.',
  'Brigarr: Other language': '4th: any other language is rejected.',
};

// Must match FORMAT_ORDER above: only original language with subtitles is held; any other language is rejected.
const SIMPLE_SUMMARY = 'Max 1080p · English audio first, dual audio next · original language with subtitles is held for you to approve · other languages, 4K, remuxes and cam copies never';

const NOUN = { sonarr: ['show', 'shows'], radarr: ['movie', 'movies'] } as const;
const NAME = { sonarr: 'Sonarr', radarr: 'Radarr' } as const;

function usageText(app: 'sonarr' | 'radarr', view: QualityAppView): string {
  return view.usage.map((u) => `${u.titles.toLocaleString()} ${NOUN[app][u.titles === 1 ? 0 : 1]} on ${u.profile}`).join(', ');
}

export function QualityPage(props: { onNavigate?(id: string): void }) {
  const [assign, setAssign] = useState(false);
  const [version, setVersion] = useState(0);
  const [view, setView] = useState<QualityView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const simple = useViewMode().mode === 'simple';

  useEffect(() => {
    let live = true;
    setLoading(true);
    getQuality(assign)
      .then((v) => { if (live) { setView(v); setError(null); } }, () => live && setError('Could not load the quality preview.'))
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [assign, version]);

  return (
    <div className={`hm-shell${menuOpen ? ' open' : ''}`}>
      <AppSidebar active="quality" onSelect={(id) => { setMenuOpen(false); if (id !== 'quality') props.onNavigate?.(id); }} onSignOut={() => void signOut()} />
      <main className="hm-main">
        <button type="button" className="hm-pill hm-menu" onClick={() => setMenuOpen((o) => !o)}>☰ Menu</button>
        <h2>Quality rules</h2>
        {error ? <Banner>{error}</Banner> : null}
        {view && simple ? (
          <>
            <div className="hm-panel">
              <p className="hm-summary">{SIMPLE_SUMMARY}</p>
              {view.apps.sonarr.matches && view.apps.radarr.matches ? <p className="hm-ok">Your apps match this ✓</p> : null}
              <label>
                <input type="checkbox" checked={assign} onChange={(e) => setAssign(e.target.checked)} /> Also use it for every title
              </label>
            </div>
            <SimpleChangeList
              plan={view.plan}
              loading={loading}
              onApply={(fingerprint) => applyPlan('quality', { fingerprint, options: { assignProfile: assign } })}
              onReload={() => setVersion((n) => n + 1)}
            />
          </>
        ) : null}
        {view && !simple ? (
          <>
            <div className="hm-panel">
              <p>Allowed: 720p and 1080p from HDTV, WEBRip, WEB-DL and Blu-ray. Never: 4K, remuxes, cam/telesync/screener copies, SD.</p>
              <table className="hm-table">
                <thead><tr><th>Format</th><th>Score</th><th>Order</th></tr></thead>
                <tbody>
                  {view.definition.formats.map((f) => (
                    <tr key={f.name}><td>{f.name}</td><td>{f.score.toLocaleString('en-US')}</td><td>{FORMAT_ORDER[f.name] ?? ''}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="hm-panel">
              {(['sonarr', 'radarr'] as const).map((app) => {
                const a = view.apps[app];
                return (
                  <div key={app} data-testid={`quality-${app}`}>
                    <h4>{NAME[app]}</h4>
                    <p className={a.matches ? 'hm-ok' : 'hm-wa'}>{a.matches ? 'Matches' : 'Differs'}</p>
                    {a.differences.length > 0 ? <ul>{a.differences.map((d) => <li key={d}>{d}</li>)}</ul> : null}
                    {a.usage.length > 0 ? <p className="hm-muted">{usageText(app, a)}</p> : null}
                  </div>
                );
              })}
              <label>
                <input type="checkbox" checked={assign} onChange={(e) => setAssign(e.target.checked)} /> Also use Brigarr 1080p for every title
              </label>
            </div>
            <ChangeList
              plan={view.plan}
              loading={loading}
              onApply={(fingerprint) => applyPlan('quality', { fingerprint, options: { assignProfile: assign } })}
              onReload={() => setVersion((n) => n + 1)}
            />
            <p className="hm-muted">
              Brigarr&apos;s quality profile and language formats follow the TRaSH guides (
              <a href="https://trash-guides.info/" target="_blank" rel="noopener noreferrer">trash-guides.info</a>).
            </p>
          </>
        ) : null}
      </main>
    </div>
  );
}
