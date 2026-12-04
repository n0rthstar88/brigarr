import { useState, type ReactNode } from 'react';
import { signOut } from '../api';
import { AppSidebar } from '../components/AppSidebar';
import { RequestSettings } from './Accounts';
import { DiscordSettings } from './DiscordSettings';
import { IndexersTab } from './settings/Indexers';
import { ProvidersTab } from './settings/Providers';
import { LookTab, SigninLookPanel } from './settings/Look';
import { SignInTab } from './settings/SignIn';
import { ConnectionsTab } from './settings/Connections';
import { AboutTab } from './settings/About';

export type SettingsTab = 'requests' | 'discord' | 'indexers' | 'providers' | 'look' | 'connections' | 'signin' | 'about';

export const SETTINGS_TABS: readonly { id: SettingsTab; label: string }[] = [
  { id: 'requests', label: 'Requests' },
  { id: 'discord', label: 'Discord' },
  { id: 'indexers', label: 'Indexers' },
  { id: 'providers', label: 'Usenet providers' },
  { id: 'look', label: 'Look' },
  { id: 'connections', label: 'Connections' },
  { id: 'signin', label: 'Sign-in' },
  { id: 'about', label: 'About' },
];

export function isSettingsTab(x: unknown): x is SettingsTab {
  return SETTINGS_TABS.some((t) => t.id === x);
}

function tabBody(tab: SettingsTab): ReactNode {
  if (tab === 'requests') return <RequestSettings />;
  if (tab === 'discord') return <DiscordSettings />;
  if (tab === 'indexers') return <IndexersTab />;
  if (tab === 'providers') return <ProvidersTab />;
  if (tab === 'look') return <><LookTab /><SigninLookPanel /></>;
  if (tab === 'signin') return <SignInTab />;
  if (tab === 'about') return <AboutTab />;
  return <ConnectionsTab />;
}

export function SettingsPage(props: { tab: SettingsTab; onTab(t: SettingsTab): void; onNavigate?(id: string): void }) {
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <div className={`hm-shell${menuOpen ? ' open' : ''}`}>
      <AppSidebar active="settings" onSelect={(id) => { setMenuOpen(false); if (id !== 'settings') props.onNavigate?.(id); }} onSignOut={() => void signOut()} />
      <main className="hm-main">
        <button type="button" className="hm-pill hm-menu" onClick={() => setMenuOpen((o) => !o)}>☰ Menu</button>
        <h2>Settings</h2>
        <div className="hm-tabs" role="tablist" aria-label="Settings">
          {SETTINGS_TABS.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={t.id === props.tab}
              className={`hm-tab${t.id === props.tab ? ' hm-tab-on' : ''}`} onClick={() => props.onTab(t.id)}>{t.label}</button>
          ))}
        </div>
        <div role="tabpanel" aria-label={SETTINGS_TABS.find((t) => t.id === props.tab)!.label}>{tabBody(props.tab)}</div>
      </main>
    </div>
  );
}
