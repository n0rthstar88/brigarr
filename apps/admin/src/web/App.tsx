import { AppSidebar } from './components/AppSidebar';

import { useEffect, useState } from 'react';
import { WithFooter } from './components/WithFooter';
export { WithFooter } from './components/WithFooter';
import { NavigateProvider } from './running';
import { signOut } from './api';
import { AccountsPage } from './pages/Accounts';
import { SettingsPage, isSettingsTab, type SettingsTab } from './pages/Settings';
import { FoldersPage } from './pages/Folders';
import { HeldPage } from './pages/Held';
import { ImportPage } from './pages/Import';
import { LibraryPageView } from './pages/Library';
import { MovesPage } from './pages/Moves';
import { ProblemsPage } from './pages/Problems';
import { RequestsPage } from './pages/Requests';
import { DownloadsPage } from './pages/Downloads';
import { InvitesPage } from './pages/Invites';
import { QualityPage } from './pages/Quality';
import { UpdatesPage } from './pages/Updates';
import { ReviewPage } from './pages/Review';
import { BootstrapSetup } from './pages/setup/BootstrapSetup';
import { WizardGate } from './pages/setup/WizardPage';

type Page = 'library' | 'users' | 'review' | 'folders' | 'quality' | 'moves' | 'held-copies' | 'import' | 'problems' | 'requests' | 'downloads' | 'invites' | 'updates' | 'settings';

const PAGES: readonly Page[] = ['library', 'users', 'review', 'folders', 'quality', 'moves', 'held-copies', 'import', 'problems', 'requests', 'downloads', 'invites', 'updates', 'settings'];

export interface Route { page: Page; tab: SettingsTab; batchId?: number }

/**
 * The page in the address, so a refresh (or a link) opens it again: `#/<page>`, `#/settings/<tab>` (links from
 * Problems and Discord), `#/moves/<batch>`. No hash, or one that names no page (the wizard's `#/setup/…`), is null.
 */
export function routeFromHash(hash: string): Route | null {
  const m = /^#\/([a-z-]+)(?:\/([a-z0-9-]+))?$/.exec(hash);
  if (!m || !(PAGES as readonly string[]).includes(m[1]!)) return null;
  const page = m[1] as Page;
  if (page === 'settings') return { page, tab: isSettingsTab(m[2]) ? m[2] : 'requests' };
  const batchId = page === 'moves' && m[2] !== undefined && /^\d+$/.test(m[2]) ? Number(m[2]) : undefined;
  return { page, tab: 'requests', ...(batchId !== undefined ? { batchId } : {}) };
}

/** The address for a page; the library (the start page) keeps a bare address. */
export function hashFor(r: Route): string {
  if (r.page === 'library') return '';
  if (r.page === 'settings') return `#/settings/${r.tab}`;
  if (r.page === 'moves' && r.batchId !== undefined) return `#/moves/${r.batchId}`;
  return `#/${r.page}`;
}

export function App() {
  // Setup wizard: bootstrap mode serves only /setup; the full app shows the wizard until it's finished.
  if (window.location.pathname.startsWith('/setup')) return <WithFooter><BootstrapSetup /></WithFooter>;
  return <WizardGate><MainApp /></WizardGate>;
}

function MainApp() {
  const start = routeFromHash(window.location.hash);
  const [page, setPage] = useState<Page>(start?.page ?? 'library');
  const [tab, setTab] = useState<SettingsTab>(start?.tab ?? 'requests');
  const [batchId, setBatchId] = useState<number | undefined>(start?.batchId);
  useEffect(() => {
    // Back/forward and links that change the hash: show the page they name; a bare address is the library.
    const onNav = () => {
      const h = window.location.hash;
      if (h.startsWith('#/setup')) return;
      const r = routeFromHash(h) ?? { page: 'library' as const, tab: 'requests' as const };
      setPage(r.page); setTab(r.tab); setBatchId(r.batchId);
    };
    window.addEventListener('hashchange', onNav);
    window.addEventListener('popstate', onNav);
    return () => { window.removeEventListener('hashchange', onNav); window.removeEventListener('popstate', onNav); };
  }, []);
  const go = (id: string, opts?: { batchId?: number; tab?: SettingsTab }) => {
    const next = (PAGES as readonly string[]).includes(id) ? (id as Page) : 'library';
    const t = next === 'settings' ? opts?.tab ?? 'requests' : tab;
    const hash = hashFor({ page: next, tab: t, batchId: opts?.batchId });
    // A new history entry per page, so Back returns to the last one; the same page again adds none.
    if (hash !== window.location.hash) window.history.pushState(null, '', hash || window.location.pathname + window.location.search);
    setBatchId(opts?.batchId);
    setTab(t);
    setPage(next);
  };
  const onTab = (t: SettingsTab) => go('settings', { tab: t });
  return <NavigateProvider value={go}><WithFooter onNavigate={go}>{pageFor(page, go, batchId, tab, onTab)}</WithFooter></NavigateProvider>;
}

/** Users: accounts only (request and Discord settings moved to Settings in phase 8c). */
export function UsersPage(props: { onNavigate(id: string): void }) {
  return (
    <div className="hm-shell">
      <AppSidebar active="users" onSelect={(id) => id !== 'users' && props.onNavigate(id)} onSignOut={() => void signOut()} />
      <main className="hm-main"><AccountsPage /></main>
    </div>
  );
}

function pageFor(page: Page, go: (id: string, opts?: { batchId?: number; tab?: SettingsTab }) => void, batchId: number | undefined, tab: SettingsTab, onTab: (t: SettingsTab) => void) {
  if (page === 'settings') return <SettingsPage tab={tab} onTab={onTab} onNavigate={go} />;
  if (page === 'library') return <LibraryPageView onNavigate={go} />;
  if (page === 'review') return <ReviewPage onNavigate={go} />;
  if (page === 'folders') return <FoldersPage onNavigate={go} />;
  if (page === 'moves') return <MovesPage key={batchId ?? 'moves'} onNavigate={go} initialBatchId={batchId} />;
  if (page === 'held-copies') return <HeldPage onNavigate={go} />;
  if (page === 'import') return <ImportPage onNavigate={go} />;
  if (page === 'problems') return <ProblemsPage onNavigate={go} />;
  if (page === 'requests') return <RequestsPage onNavigate={go} />;
  if (page === 'downloads') return <DownloadsPage onNavigate={go} />;
  if (page === 'invites') return <InvitesPage onNavigate={go} />;
  if (page === 'updates') return <UpdatesPage onNavigate={go} />;
  if (page === 'quality') return <QualityPage onNavigate={go} />;
  return <UsersPage onNavigate={go} />;
}
