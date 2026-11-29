import { AppSidebar } from './components/AppSidebar';

import { useEffect, useState } from 'react';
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

/** `#/settings/<tab>` (links from Problems and Discord) → the Settings page on that tab. */
function fromHash(hash: string): { page: Page; tab: SettingsTab } | null {
  const m = /^#\/settings(?:\/([a-z-]+))?$/.exec(hash);
  if (!m) return null;
  return { page: 'settings', tab: isSettingsTab(m[1]) ? m[1] : 'requests' };
}

export function App() {
  // Setup wizard: bootstrap mode serves only /setup; the full app shows the wizard until it's finished.
  if (window.location.pathname.startsWith('/setup')) return <BootstrapSetup />;
  return <WizardGate><MainApp /></WizardGate>;
}

function MainApp() {
  const start = fromHash(window.location.hash);
  const [page, setPage] = useState<Page>(start?.page ?? 'library');
  const [tab, setTab] = useState<SettingsTab>(start?.tab ?? 'requests');
  const [batchId, setBatchId] = useState<number | undefined>();
  useEffect(() => {
    const onHash = () => { const h = fromHash(window.location.hash); if (h) { setPage(h.page); setTab(h.tab); } };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const go = (id: string, opts?: { batchId?: number; tab?: SettingsTab }) => {
    setBatchId(opts?.batchId);
    const next = (PAGES as readonly string[]).includes(id) ? (id as Page) : 'library';
    if (next === 'settings') {
      const t = opts?.tab ?? 'requests';
      setTab(t);
      window.history.replaceState(null, '', `#/settings/${t}`);
    } else if (window.location.hash.startsWith('#/settings')) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
    setPage(next);
  };
  const onTab = (t: SettingsTab) => go('settings', { tab: t });
  return <NavigateProvider value={go}>{pageFor(page, go, batchId, tab, onTab)}</NavigateProvider>;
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
