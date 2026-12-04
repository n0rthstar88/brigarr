import type { MediaKind, SessionInfo, TitleCard } from '@brigarr/contracts';
import { Logo, SiteFooter, useAbout } from '@brigarr/ui';
import { useCallback, useEffect, useState } from 'react';
import { getSession, getTheme } from './api';
import { applyTheme } from '@brigarr/ui/src/themes';
import { AboutPage } from './pages/About';
import { AccountPage } from './pages/Account';
import { GuidePage } from './pages/Guide';
import { HomePage } from './pages/Home';
import { JoinPage } from './pages/Join';
import { PersonPage } from './pages/Person';
import { RequestsPage } from './pages/Requests';
import { SearchPage } from './pages/Search';
import { SignInPage } from './pages/SignIn';
import { TitlePage } from './pages/Title';

type Route = { page: 'join'; code: string } | { page: 'about' } | { page: 'guide'; firstRun?: boolean } | { page: 'home' } | { page: 'search' } | { page: 'account' } | { page: 'requests' } | { page: 'title'; kind: MediaKind; id: number } | { page: 'person'; id: number };

export function parseRoute(path: string): Route {
  const j = /^\/join\/([A-Za-z0-9_-]{20,100})$/.exec(path);
  if (j) return { page: 'join', code: j[1]! };
  const t = /^\/title\/(movie|show)\/(\d{1,9})$/.exec(path);
  if (t) return { page: 'title', kind: t[1] as MediaKind, id: Number(t[2]) };
  const p = /^\/person\/(\d{1,9})$/.exec(path);
  if (p) return { page: 'person', id: Number(p[1]) };
  if (path === '/about') return { page: 'about' };
  if (path === '/guide') return { page: 'guide' };
  if (path === '/search') return { page: 'search' };
  if (path === '/account') return { page: 'account' };
  if (path === '/requests') return { page: 'requests' };
  return { page: 'home' };
}

const pathOf = (r: Route): string =>
  r.page === 'join' ? `/join/${r.code}` : r.page === 'title' ? `/title/${r.kind}/${r.id}` : r.page === 'person' ? `/person/${r.id}` : r.page === 'home' ? '/' : `/${r.page}`;

export function App() {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [route, setRoute] = useState<Route>(() => parseRoute(location.pathname));
  const refresh = useCallback(() => { getSession().then(setSession, () => setSession({ signedIn: false, kidsLocked: false })); }, []);
  useEffect(refresh, [refresh]);
  // Phase 8c (final review): the guest's own theme, else the site default; again whenever who is signed in changes.
  const who = session === null ? 'loading' : session.signedIn ? `guest:${session.viewer.guestId}` : 'signed-out';
  useEffect(() => {
    if (who === 'loading') return;
    getTheme().then((t) => applyTheme(t.theme), () => applyTheme(null));
  }, [who]);
  useEffect(() => {
    const onPop = () => setRoute(parseRoute(location.pathname));
    addEventListener('popstate', onPop);
    return () => removeEventListener('popstate', onPop);
  }, []);
  const go = (r: Route) => { history.pushState(null, '', pathOf(r)); setRoute(r); scrollTo(0, 0); };
  const open = (c: TitleCard) => go({ page: 'title', kind: c.kind, id: c.tmdbId });
  const info = useAbout();
  // Every page ends with the footer (James 2026-12-04); its About opens /about, signed in or out.
  const footer = <SiteFooter info={info} onAbout={() => go({ page: 'about' })} />;

  // An invite link works signed in or out; after joining, the person is signed in (6d).
  if (route.page === 'join') return <><JoinPage code={route.code} onJoined={(s) => { setSession(s); history.replaceState(null, '', '/guide'); setRoute({ page: 'guide', firstRun: true }); }} />{footer}</>;
  if (!session) return <p className="hm-muted g-loading">Loading…</p>;
  // About works signed out too (the sign-in page links it), as a page of its own; it says nothing about the library.
  if (route.page === 'about' && !session.signedIn) return <><main className="hm-main g-main"><AboutPage info={info} onBack={() => go({ page: 'home' })} /></main>{footer}</>;
  if (!session.signedIn) return <><SignInPage kidsLocked={session.kidsLocked} onSignedIn={setSession} />{footer}</>;

  const tabs: { page: 'home' | 'search' | 'requests' | 'guide' | 'account' | 'about'; label: string }[] = [
    { page: 'home', label: 'Home' }, { page: 'search', label: 'Search' }, { page: 'requests', label: 'Requests' }, { page: 'guide', label: 'How to watch' }, { page: 'account', label: 'Account & Settings' },
    { page: 'about', label: 'About' },
  ];
  return (
    <div className="g-shell">
      <header className="g-top">
        <button type="button" className="hm-logo g-brand" onClick={() => go({ page: 'home' })}><Logo size={28} /> Brigarr</button>
        {session.viewer.kidsProfile || session.viewer.role === 'kid' ? <span className="hm-pill on">Kids</span> : null}
      </header>
      <nav className="g-tabs" aria-label="Main">
        {tabs.map((t) => (
          <button key={t.page} type="button" className={`hm-it${route.page === t.page ? ' on' : ''}`} aria-current={route.page === t.page ? 'page' : undefined} onClick={() => go({ page: t.page })}>{t.label}</button>
        ))}
      </nav>
      <main className="hm-main g-main">
        {route.page === 'home' ? <HomePage onOpen={open} /> : null}
        {route.page === 'search' ? <SearchPage onOpen={open} /> : null}
        {route.page === 'title' ? <TitlePage kind={route.kind} id={route.id} onOpen={open} onPerson={(id) => go({ page: 'person', id })} /> : null}
        {route.page === 'person' ? <PersonPage id={route.id} onOpen={open} /> : null}
        {route.page === 'requests' ? <RequestsPage viewer={session.viewer} onOpen={open} /> : null}
        {route.page === 'account' ? <AccountPage session={session} onChanged={refresh} /> : null}
        {route.page === 'about' ? <AboutPage info={info} /> : null}
        {route.page === 'guide' ? <GuidePage {...(route.firstRun ? { firstRun: true } : {})} onDone={() => go({ page: 'home' })} /> : null}
      </main>
      {footer}
    </div>
  );
}
