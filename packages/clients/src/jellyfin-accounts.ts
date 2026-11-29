import { ClientError } from './http';

/**
 * Phase 6d: the admin's only writes to the real Jellyfin — make a user, set the policy of a user it just made, remove a user.
 * Fixed host (JELLYFIN_URL); every other method/path throws before the network. The caller (invite service) decides which
 * users may be removed and whether accounts are switched on at all.
 */
export interface JellyfinAccountsOptions {
  url: string; apiKey: string; fetchImpl?: typeof fetch;
  /** Users Brigarr made earlier (invite_accounts). remove() refuses anyone else. */
  isOurs?: (id: string) => boolean;
}

const ID = '[0-9a-fA-F-]{1,64}';
const ALLOWED: Array<[string, RegExp]> = [
  ['POST', /^\/Users\/New$/],
  ['POST', new RegExp(`^/Users/(${ID})/Policy$`)],
  ['DELETE', new RegExp(`^/Users/(${ID})$`)],
  ['GET', /^\/Users$/],
  ['GET', /^\/Library\/VirtualFolders$/],
];

export class JellyfinAccounts {
  private readonly base: string;
  private readonly made = new Set<string>();

  constructor(private readonly opts: JellyfinAccountsOptions) {
    this.base = opts.url.replace(/\/+$/, '');
  }

  private async send(method: string, path: string, body?: unknown): Promise<unknown> {
    const rule = ALLOWED.find(([m, re]) => m === method && re.test(path));
    if (!rule) throw new ClientError('jellyfin', `${method} ${path.split('/')[1] ?? ''} blocked (accounts client)`);
    const target = path.split('/')[2] ?? '';
    if (method === 'POST' && path.endsWith('/Policy') && !this.made.has(target)) {
      throw new ClientError('jellyfin', 'policy blocked: not a user Brigarr just made');
    }
    if (method === 'DELETE' && !this.made.has(target) && !this.opts.isOurs?.(target)) {
      throw new ClientError('jellyfin', 'delete blocked: not a user Brigarr made');
    }
    let res: Response;
    try {
      res = await (this.opts.fetchImpl ?? fetch)(`${this.base}${path}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(15_000),
        headers: { Authorization: `MediaBrowser Token="${this.opts.apiKey}"`, Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    } catch {
      throw new ClientError('jellyfin', 'unreachable');
    }
    if (!res.ok) throw new ClientError('jellyfin', `HTTP ${res.status}`, res.status);
    const text = await res.text().catch(() => '');
    try {
      return text ? (JSON.parse(text) as unknown) : null;
    } catch {
      throw new ClientError('jellyfin', 'invalid answer'); // no status: the call may have worked
    }
  }

  async nameTaken(name: string): Promise<boolean> {
    const users = (await this.send('GET', '/Users')) as { Name?: unknown }[];
    const want = name.toLowerCase();
    return users.some((u) => typeof u.Name === 'string' && u.Name.toLowerCase() === want);
  }

  async kidsLibraryIds(names: string[]): Promise<string[]> {
    const want = new Set(names.map((n) => n.toLowerCase()));
    const libs = (await this.send('GET', '/Library/VirtualFolders')) as { Name?: unknown; ItemId?: unknown }[];
    return libs.filter((l) => typeof l.Name === 'string' && want.has(l.Name.toLowerCase()) && typeof l.ItemId === 'string').map((l) => l.ItemId as string);
  }

  async create(name: string, password: string): Promise<{ id: string; policy: Record<string, unknown> }> {
    const r = (await this.send('POST', '/Users/New', { Name: name, Password: password })) as { Id?: unknown; Policy?: unknown };
    if (typeof r?.Id !== 'string') throw new ClientError('jellyfin', 'invalid answer');
    this.made.add(r.Id);
    return { id: r.Id, policy: (r.Policy && typeof r.Policy === 'object' ? r.Policy : {}) as Record<string, unknown> };
  }

  /**
   * After an unclear create answer (timeout, lost connection, garbled body): the name was free a moment ago under the
   * invite lock, so a user with it now is the one Brigarr just made. Returns its id (and allows its policy/removal), or null.
   */
  async claimByName(name: string): Promise<string | null> {
    const want = name.toLowerCase();
    const users = (await this.send('GET', '/Users')) as { Name?: unknown; Id?: unknown }[];
    const u = users.find((x) => typeof x.Name === 'string' && x.Name.toLowerCase() === want && typeof x.Id === 'string');
    if (!u) return null;
    this.made.add(u.Id as string);
    return u.Id as string;
  }

  async setPolicy(id: string, policy: Record<string, unknown>): Promise<void> {
    await this.send('POST', `/Users/${id}/Policy`, policy);
  }

  async remove(id: string): Promise<void> {
    await this.send('DELETE', `/Users/${id}`);
  }
}
