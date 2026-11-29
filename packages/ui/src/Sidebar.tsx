import { Logo } from './Logo';
import { ModeSwitch } from './ModeSwitch';

export interface SidebarItem {
  id: string;
  label: string;
  enabled: boolean;
}

export const SIDEBAR_GROUPS: Array<{ title: string; items: SidebarItem[] }> = [
  {
    title: 'Library',
    items: [
      { id: 'all', label: 'All', enabled: true },
      { id: 'movies', label: 'Movies', enabled: true },
      { id: 'shows', label: 'Shows', enabled: true },
      { id: 'anime-movies', label: 'Anime Movies', enabled: true },
      { id: 'anime-shows', label: 'Anime Shows', enabled: true },
      { id: 'kids-movies', label: 'Kids Movies', enabled: true },
      { id: 'kids-shows', label: 'Kids Shows', enabled: true },
    ],
  },
  {
    title: 'Activity',
    items: ['Requests', 'Downloads', 'Import', 'Held copies', 'Review', 'Moves', 'Problems'].map((label) => ({
      id: label.toLowerCase().replace(/\s+/g, '-'),
      label,
      enabled: ['Requests', 'Downloads', 'Import', 'Held copies', 'Review', 'Moves', 'Problems'].includes(label),
    })),
  },
  {
    title: 'System',
    items: [
      { id: 'updates', label: 'Updates', enabled: true },
      { id: 'folders', label: 'Folders & drives', enabled: true },
      { id: 'quality', label: 'Quality rules', enabled: true },
      { id: 'invites', label: 'Invites', enabled: true },
      { id: 'users', label: 'Users', enabled: true },
      { id: 'settings', label: 'Settings', enabled: true },
    ],
  },
];

export function Sidebar(props: {
  active: string;
  counts?: Partial<Record<string, number>>;
  onSelect(id: string): void;
  onSignOut?(): void;
  mode?: 'simple' | 'advanced';
  /** Sidebar item that gets the pulsing "running" chip. */
  runningId?: string;
  onModeChange?(m: 'simple' | 'advanced'): void;
}) {
  return (
    <nav className="hm-side" aria-label="Main">
      <div className="hm-logo"><Logo size={36} />Brigarr<span className="hm-logo-tag">Admin</span></div>
      {SIDEBAR_GROUPS.map((group) => (
        <div key={group.title}>
          <div className="hm-grp">{group.title}</div>
          {group.items.map((item) => {
            const count = props.counts?.[item.id];
            return (
              <button
                key={item.id}
                type="button"
                className={`hm-it${props.active === item.id ? ' on' : ''}`}
                disabled={!item.enabled}
                title={item.enabled ? undefined : 'Coming soon'}
                onClick={() => props.onSelect(item.id)}
              >
                {item.label}
                {props.runningId === item.id ? <span className="hm-chip-run" role="img" aria-label="running">●</span> : null}
                {count !== undefined ? <span className="hm-n">{count.toLocaleString()}</span> : null}
                {!item.enabled ? <span className="hm-n">soon</span> : null}
              </button>
            );
          })}
        </div>
      ))}
      {props.mode && props.onModeChange ? <ModeSwitch mode={props.mode} onChange={props.onModeChange} /> : null}
      {props.onSignOut ? (
        <button type="button" className="hm-it hm-signout" onClick={() => props.onSignOut?.()}>Sign out</button>
      ) : null}
    </nav>
  );
}
