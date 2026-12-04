import { DEFAULT_REPO, TMDB_NOTICE, licenceUrl, repoUrl, sourceUrl, type BuildInfo } from '@brigarr/contracts';
import { useEffect, useState } from 'react';

const out = { target: '_blank', rel: 'noopener noreferrer' } as const;

/** The footer on every page of both sites (James 2026-12-04): the version, GitHub, the running source, the licence, TMDB. */
export function SiteFooter(props: { info: BuildInfo | null; onAbout?: () => void; aboutHref?: string }) {
  const repo = props.info?.repo ?? DEFAULT_REPO;
  const version = props.info?.version ?? null;
  return (
    <footer className="hm-footer">
      <p>
        {version ? `Brigarr ${version}` : 'Brigarr'}
        {' · '}<a href={repoUrl(repo)} {...out}>GitHub</a>
        {' · '}<a href={sourceUrl(repo, version ?? 'dev')} {...out}>Source code</a>
        {' · '}<a href={licenceUrl(repo)} {...out}>AGPL-3.0</a>
        {props.onAbout ? <>{' · '}<button type="button" className="hm-footer-link" onClick={props.onAbout}>About</button></> : null}
        {!props.onAbout && props.aboutHref ? <>{' · '}<a href={props.aboutHref}>About</a></> : null}
      </p>
      <p>{TMDB_NOTICE}</p>
    </footer>
  );
}

/** The build facts from /api/about, read once; null until they arrive and on any failure. */
export function useAbout(): BuildInfo | null {
  const [info, setInfo] = useState<BuildInfo | null>(null);
  useEffect(() => {
    let live = true;
    fetch('/api/about', { credentials: 'same-origin' })
      .then(async (r) => (r.ok ? ((await r.json()) as BuildInfo) : null))
      .then((v) => { if (live && v && typeof v.version === 'string') setInfo(v); })
      .catch(() => {});
    return () => { live = false; };
  }, []);
  return info;
}
