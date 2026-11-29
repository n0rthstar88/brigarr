import type { GitHubRelease } from '@brigarr/contracts';

/** GitHub release notes as plain React text: headings, lists and paragraphs only (never HTML). */
function Body({ text }: { text: string }) {
  const blocks: JSX.Element[] = [];
  let list: string[] = [];
  const flush = () => { if (list.length) { blocks.push(<ul key={`u${blocks.length}`}>{list.map((l, i) => <li key={i}>{l}</li>)}</ul>); list = []; } };
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_`]{1,3}/g, '').trimEnd();
    const h = /^#{1,6}\s+(.*)$/.exec(line);
    const li = /^\s*[-*+]\s+(.*)$/.exec(line);
    if (h) { flush(); blocks.push(<h4 key={`h${blocks.length}`}>{h[1]}</h4>); }
    else if (li) list.push(li[1]!);
    else if (line.trim()) { flush(); blocks.push(<p key={`p${blocks.length}`}>{line.trim()}</p>); }
    else flush();
  }
  flush();
  return <>{blocks}</>;
}

export function ReleaseNotes({ releases }: { releases: GitHubRelease[] }) {
  return (
    <div className="hm-notes">
      {releases.map((r) => (
        <section key={r.tag} aria-label={`Release ${r.name}`}>
          <h3>{r.name}{r.publishedAt ? <span className="hm-muted"> · {new Date(r.publishedAt).toLocaleDateString()}</span> : null}</h3>
          <Body text={r.notes} />
        </section>
      ))}
    </div>
  );
}
