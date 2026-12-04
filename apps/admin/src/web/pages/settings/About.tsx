import { TMDB_NOTICE, licenceUrl, repoUrl, sourceUrl, type BuildInfo } from '@brigarr/contracts';
import { useEffect, useState } from 'react';
import { getAbout, getUpdates } from '../../api';

/** Settings → About (James 2026-12-04): what build is running, where its source is, credits, and the apps it talks to. */

const out = { target: '_blank', rel: 'noopener noreferrer' } as const;

/** "2026-12-04T10:00:00Z" → "2026-12-04 10:00 UTC"; anything else as given. */
function builtText(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

export function AboutTab() {
  const [info, setInfo] = useState<BuildInfo | null>(null);
  const [failed, setFailed] = useState(false);
  const [apps, setApps] = useState<Array<{ label: string; running: string }> | null>(null);
  useEffect(() => {
    let live = true;
    getAbout().then((i) => { if (live) setInfo(i); }).catch(() => { if (live) setFailed(true); });
    getUpdates()
      .then((v) => { if (live) setApps(v.rows.filter((r): r is typeof r & { running: string } => r.running !== null).map((r) => ({ label: r.label, running: r.running }))); })
      .catch(() => {});
    return () => { live = false; };
  }, []);
  if (!info) return failed ? <p className="hm-muted">Could not read the build details.</p> : <p className="hm-muted">Loading…</p>;
  return (
    <section>
      <h3>About</h3>
      <p>Brigarr manages requests, downloads and the library on top of Sonarr, Radarr, SABnzbd and Jellyfin.</p>
      <ul className="hm-plain">
        <li>{`Version ${info.version}`}</li>
        {info.buildDate ? <li>{`Built ${builtText(info.buildDate)}`}</li> : null}
        {info.commit ? <li><a href={`${repoUrl(info.repo)}/commit/${info.commit}`} {...out}>{`Commit ${info.commit}`}</a></li> : null}
      </ul>
      <p>
        <a href={repoUrl(info.repo)} {...out}>GitHub</a>
        {' · '}<a href={sourceUrl(info.repo, info.version)} {...out}>Source code</a>
        {' · '}<a href={licenceUrl(info.repo)} {...out}>AGPL-3.0</a>
      </p>
      <h3>Credits</h3>
      <p>{TMDB_NOTICE}</p>
      <p>Media server: Jellyfin</p>
      {apps && apps.length ? (
        <>
          <h3>Connected apps</h3>
          <ul className="hm-plain" aria-label="Connected apps">
            {apps.map((a) => <li key={a.label}>{`${a.label} ${a.running}`}</li>)}
          </ul>
        </>
      ) : null}
    </section>
  );
}
