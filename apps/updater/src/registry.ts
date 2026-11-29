import { appVersionOf } from '@brigarr/contracts';
import { UpdaterError } from './names';

/** The registry's current digest (and app version label) for repo:tag. ghcr.io and Docker Hub, anonymous. */
const ACCEPT = [
  'application/vnd.oci.image.index.v1+json', 'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.oci.image.manifest.v1+json', 'application/vnd.docker.distribution.manifest.v2+json',
].join(', ');

function split(image: string): { host: string; repo: string; tokenUrl: (repo: string) => string } {
  const parts = image.split('/');
  if (parts[0] === 'ghcr.io') {
    return { host: 'https://ghcr.io', repo: parts.slice(1).join('/'), tokenUrl: (r) => `https://ghcr.io/token?scope=repository:${r}:pull&service=ghcr.io` };
  }
  if (parts.length === 1 || (!parts[0]!.includes('.') && parts[0] !== 'localhost')) {
    const repo = parts.length === 1 ? `library/${parts[0]}` : image;
    return { host: 'https://registry-1.docker.io', repo, tokenUrl: (r) => `https://auth.docker.io/token?service=registry.docker.io&scope=repository:${r}:pull` };
  }
  throw new UpdaterError(`registry not supported: ${parts[0]}`);
}

const RETRIES = 2;
const MAX_WAIT_MS = 60_000;
const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function remoteDigest(image: string, tag: string, fetchImpl: typeof fetch = fetch, sleep: (ms: number) => Promise<void> = defaultSleep): Promise<{ digest: string; appVersion: string | null }> {
  const { host, repo, tokenUrl } = split(image);
  const get = async (url: string, headers: Record<string, string> = {}) => {
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(20_000) });
      } catch {
        throw new UpdaterError('registry unreachable');
      }
      // Rate-limited (2026-11-26 try-out): wait what the registry asks (at most a minute), twice at most.
      if (res.status === 429 && attempt < RETRIES) {
        const secs = Number(res.headers.get('retry-after'));
        await sleep(Math.min(Number.isFinite(secs) && secs > 0 ? secs * 1000 : 5_000, MAX_WAIT_MS));
        continue;
      }
      if (!res.ok) throw new UpdaterError(`registry answered ${res.status}`);
      return res;
    }
  };
  const token = ((await (await get(tokenUrl(repo))).json()) as { token?: string; access_token?: string });
  const auth = { authorization: `Bearer ${token.token ?? token.access_token ?? ''}` };
  const top = await get(`${host}/v2/${repo}/manifests/${tag}`, { ...auth, accept: ACCEPT });
  const digest = top.headers.get('docker-content-digest');
  if (!digest) throw new UpdaterError('registry gave no digest');
  let manifest = (await top.json()) as { manifests?: { digest: string; platform?: { os?: string; architecture?: string } }[]; config?: { digest: string } };
  if (manifest.manifests) {
    const amd = manifest.manifests.find((m) => m.platform?.os === 'linux' && m.platform.architecture === 'amd64');
    if (!amd) throw new UpdaterError('no linux/amd64 image');
    manifest = (await (await get(`${host}/v2/${repo}/manifests/${amd.digest}`, { ...auth, accept: ACCEPT })).json()) as typeof manifest;
  }
  let appVersion: string | null = null;
  if (manifest.config?.digest) {
    const cfg = (await (await get(`${host}/v2/${repo}/blobs/${manifest.config.digest}`, auth)).json()) as { config?: { Labels?: Record<string, string> } };
    const l = cfg.config?.Labels;
    appVersion = appVersionOf(l?.build_version ?? l?.['org.opencontainers.image.version'] ?? null);
  }
  return { digest: `${image}@${digest}`, appVersion };
}
