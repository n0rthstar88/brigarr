import { ClientError, readOnlyFetch, writeFetch } from './http';

/**
 * Setup wizard: a brand-new (bundled) Jellyfin has no users and no API key. This runs its first-run wizard through the
 * API, signs in as the admin it made, and creates Brigarr's own key. The password is used, never stored or logged.
 */

export interface JellyfinSetupOptions { baseUrl: string; allowedHosts: ReadonlySet<string>; fetchImpl?: typeof fetch }

const CLIENT = 'MediaBrowser Client="Brigarr", Device="Brigarr setup", DeviceId="brigarr-setup", Version="1"';

export class JellyfinSetup {
  constructor(private readonly o: JellyfinSetupOptions) {}

  private req(path: string, token?: string, secrets: string[] = []) {
    return {
      app: 'jellyfin' as const, baseUrl: this.o.baseUrl, path,
      headers: { Authorization: token ? `${CLIENT}, Token="${token}"` : CLIENT },
      secrets: [...(token ? [token] : []), ...secrets], fetchImpl: this.o.fetchImpl,
    };
  }

  private post(path: string, body: unknown, token?: string, secrets: string[] = []): Promise<unknown> {
    return writeFetch({ ...this.req(path, token, secrets), method: 'POST', body, allowedHosts: this.o.allowedHosts });
  }

  /** True once the first-run wizard is finished (its endpoints then need a signed-in admin). */
  async startupDone(): Promise<boolean> {
    try {
      await readOnlyFetch(this.req('/Startup/Configuration'));
      return false;
    } catch (e) {
      if (e instanceof ClientError && (e.status === 401 || e.status === 403)) return true;
      throw e;
    }
  }

  async runStartup(u: { username: string; password: string }): Promise<void> {
    await this.post('/Startup/Configuration', { UICulture: 'en-US', MetadataCountryCode: 'US', PreferredMetadataLanguage: 'en' });
    await readOnlyFetch(this.req('/Startup/User')); // Jellyfin makes the first user on this read
    await this.post('/Startup/User', { Name: u.username, Password: u.password }, undefined, [u.password]);
    await this.post('/Startup/RemoteAccess', { EnableRemoteAccess: true });
    await this.post('/Startup/Complete', {});
  }

  async signIn(username: string, password: string): Promise<string> {
    const r = (await this.post('/Users/AuthenticateByName', { Username: username, Pw: password }, undefined, [password])) as { AccessToken?: unknown } | null;
    if (typeof r?.AccessToken !== 'string') throw new ClientError('jellyfin', 'sign-in failed');
    return r.AccessToken;
  }

  /** Setup wizard, drives step: does Jellyfin see this folder? (ValidatePath answers 404 when it doesn't.) */
  async pathExists(token: string, path: string): Promise<boolean> {
    try {
      await this.post('/Environment/ValidatePath', { Path: path, ValidateWritable: false, IsFile: false }, token);
      return true;
    } catch (e) {
      if (e instanceof ClientError && e.status === 404) return false;
      throw e;
    }
  }

  /** Makes an API key named Brigarr and returns it (the newest one with that name). */
  async createApiKey(token: string): Promise<string> {
    await this.post('/Auth/Keys?app=Brigarr', undefined, token);
    const list = (await readOnlyFetch(this.req('/Auth/Keys', token))) as { Items?: { AccessToken?: unknown; AppName?: unknown; DateCreated?: unknown }[] } | null;
    const mine = (list?.Items ?? [])
      .filter((k) => k.AppName === 'Brigarr' && typeof k.AccessToken === 'string')
      .sort((a, b) => String(b.DateCreated).localeCompare(String(a.DateCreated)));
    if (!mine[0]) throw new ClientError('jellyfin', 'API key not created');
    return mine[0].AccessToken as string;
  }
}
