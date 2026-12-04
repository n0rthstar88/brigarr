import { TMDB_NOTICE, licenceUrl, repoUrl, sourceUrl, type BuildInfo } from '@brigarr/contracts';
import { useEffect, useState } from 'react';
import { getSigninLook } from '../api';

/** The guest site's About page (James 2026-12-04): open signed in or out; build facts only, nothing about the apps. */

const out = { target: '_blank', rel: 'noopener noreferrer' } as const;

/** `onBack` only signed out (a page of its own); signed in it sits inside the site, under the tabs. */
export function AboutPage(props: { info: BuildInfo | null; onBack?: () => void }) {
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    getSigninLook().then((l) => { if (live) setName(l.title.trim() || 'Brigarr'); }, () => { if (live) setName('Brigarr'); });
    return () => { live = false; };
  }, []);
  const info = props.info;
  return (
    <section className="g-about">
      <h1>{name ?? 'Brigarr'}</h1>
      <p>Requests for this media server, run with Brigarr.</p>
      {info ? <p>{`Version ${info.version}`}</p> : null}
      {info ? (
        <p>
          <a href={repoUrl(info.repo)} {...out}>GitHub</a>
          {' · '}<a href={sourceUrl(info.repo, info.version)} {...out}>Source code</a>
          {' · '}<a href={licenceUrl(info.repo)} {...out}>AGPL-3.0</a>
        </p>
      ) : null}
      <p>{TMDB_NOTICE}</p>
      {props.onBack ? <p><button type="button" className="hm-pill" onClick={props.onBack}>Back</button></p> : null}
    </section>
  );
}
