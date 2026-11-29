import { readOnlyFetch, writeFetch } from './http';

export interface HelperClientOptions {
  url: string;
  token: string;
  allowedHosts: ReadonlySet<string>;
  fetchImpl?: typeof fetch;
}

export interface HelperRemoveResult { removed: string[]; backedUp: string[]; dryRun: boolean }
export interface HelperMkdirResult { path: string; created: boolean; dryRun: boolean }

/** The Brigarr helper's two media-tree actions; writes like every other app write (WRITE_HOSTS). */
export class HelperClient {
  constructor(private readonly opts: HelperClientOptions) {}

  private post(path: string, body: unknown): Promise<unknown> {
    return writeFetch({
      app: 'helper', baseUrl: this.opts.url, path, method: 'POST', body,
      headers: { Authorization: `Bearer ${this.opts.token}` }, secrets: [this.opts.token],
      fetchImpl: this.opts.fetchImpl, allowedHosts: this.opts.allowedHosts,
    });
  }

  /** Phase 8c: is the helper answering? (its health route; no version) */
  async health(): Promise<void> {
    await readOnlyFetch({ app: 'helper', baseUrl: this.opts.url, path: '/v1/health', headers: {}, secrets: [this.opts.token], fetchImpl: this.opts.fetchImpl });
  }

  async removeMetadata(paths: string[]): Promise<HelperRemoveResult> {
    return (await this.post('/v1/remove-metadata', { paths })) as HelperRemoveResult;
  }

  async mkdir(path: string): Promise<HelperMkdirResult> {
    return (await this.post('/v1/mkdir', { path })) as HelperMkdirResult;
  }
}
