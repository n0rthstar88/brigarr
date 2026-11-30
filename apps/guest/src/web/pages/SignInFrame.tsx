import { Logo } from '@brigarr/ui';
import { useEffect, useState, type ReactNode } from 'react';
import { getSigninLook, type SigninLook } from '../api';

const EMPTY: SigninLook = { title: '', subtitle: '', notice: '', disclaimer: '' };

/** The signed-out frame (sign-in and join): Jellyfin's layout in the theme's colors, with the admin's name and notice. */
export function SignInFrame(props: { heading: string; children: ReactNode }) {
  const [look, setLook] = useState<SigninLook>(EMPTY);
  useEffect(() => { getSigninLook().then(setLook, () => setLook(EMPTY)); }, []);
  const title = look.title.trim() || 'Brigarr';
  const cut = title.lastIndexOf(' ');
  const [first, last] = cut > 0 ? [title.slice(0, cut), title.slice(cut + 1)] : ['', title];
  return (
    <div className="g-signin-page">
      <div className="g-signin-corner"><Logo size={30} /></div>
      <main className="g-signin">
        <div className="g-wordmark">
          <div className="g-wm-title">{first ? <>{first} </> : null}<span>{last}</span></div>
          {look.subtitle.trim() ? <div className="g-wm-sub">{look.subtitle}</div> : null}
          <div className="g-wm-strip" aria-hidden="true" />
        </div>
        <h1 className="g-signin-h">{props.heading}</h1>
        {props.children}
        {look.notice.trim() ? <div className="g-notice" role="note"><span aria-hidden="true">📣</span><p>{look.notice}</p></div> : null}
        {look.disclaimer.trim() ? <p className="g-disclaimer">{look.disclaimer}</p> : null}
      </main>
      <footer className="g-signin-by">Requests powered by Brigarr</footer>
    </div>
  );
}
