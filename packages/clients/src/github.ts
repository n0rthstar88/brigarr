import { compareVersions, versionOfTag, type GitHubRelease } from '@brigarr/contracts';

/** Phase 7a: release notes from GitHub's public API (no token, no user data). ETag-cached; a limit keeps the last answer. */
interface Raw { tag_name: string; name: string | null; published_at: string; body: string | null; html_url: string; draft: boolean; prerelease: boolean }

export class GitHubReleases {
  private readonly cache = new Map<string, { etag: string | null; list: GitHubRelease[] }>();
  /** token: optional (phase 7b) — GitHub allows 60 calls an hour without one, 5,000 with. */
  constructor(private readonly o: { fetchImpl?: typeof fetch; token?: string } = {}) {}

  private async list(repo: string): Promise<{ list: GitHubRelease[]; error: string | null }> {
    const old = this.cache.get(repo);
    let res: Response;
    try {
      res = await (this.o.fetchImpl ?? fetch)(`https://api.github.com/repos/${repo}/releases?per_page=20`, {
        headers: { accept: 'application/vnd.github+json', 'user-agent': 'Brigarr', ...(this.o.token ? { authorization: `Bearer ${this.o.token}` } : {}), ...(old?.etag ? { 'if-none-match': old.etag } : {}) },
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      return { list: old?.list ?? [], error: 'Release notes unavailable right now.' };
    }
    if (res.status === 304 && old) return { list: old.list, error: null };
    if (!res.ok) return { list: old?.list ?? [], error: 'Release notes unavailable right now.' };
    const raw = (await res.json()) as Raw[];
    const list = raw.filter((r) => !r.draft && !r.prerelease).map((r) => ({
      tag: r.tag_name, version: versionOfTag(r.tag_name), name: r.name || r.tag_name, publishedAt: r.published_at,
      notes: (r.body ?? '').slice(0, 20_000), url: r.html_url,
    })).filter((r) => r.version !== null);
    list.sort((a, b) => compareVersions(b.version!, a.version!));
    this.cache.set(repo, { etag: res.headers.get('etag'), list });
    return { list, error: null };
  }

  /** Stable releases newer than `running`, newest first (max 10); with no running version, the newest 3. */
  async newer(repo: string, running: string | null): Promise<{ releases: GitHubRelease[]; error: string | null }> {
    const { list, error } = await this.list(repo);
    const releases = running ? list.filter((r) => compareVersions(r.version!, running) > 0).slice(0, 10) : list.slice(0, 3);
    return { releases, error };
  }

  /** The newest stable release (for Brigarr's own repo). */
  async newest(repo: string): Promise<GitHubRelease | null> {
    return (await this.list(repo)).list[0] ?? null;
  }
}
