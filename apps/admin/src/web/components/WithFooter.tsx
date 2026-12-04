import { SiteFooter, useAbout } from '@brigarr/ui';
import type { ReactNode } from 'react';

/** Every page ends with the site footer (James 2026-12-04); its About opens Settings → About when there is a router. */
export function WithFooter(props: { children: ReactNode; onNavigate?: (id: string, opts?: { tab?: 'about' }) => void }) {
  const info = useAbout();
  const nav = props.onNavigate;
  return <>{props.children}<SiteFooter info={info} {...(nav ? { onAbout: () => nav('settings', { tab: 'about' }) } : {})} /></>;
}
