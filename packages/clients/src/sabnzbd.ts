import { ClientError, readOnlyFetch, writeFetch } from './http';

export interface SabHistorySlot {
  nzoId: string;
  name: string;
  category: string;
  status: string;
  storage: string;
}

export interface SabQueueSlot { nzoId: string; name: string; category: string; percent: number; etaSec: number | null; sizeMb: number; status: string }

import type { ServerInput, UsenetServer } from '@brigarr/contracts';
export type { ServerInput, UsenetServer } from '@brigarr/contracts';

/** SABnzbd swaps an all-'*' password for the stored one when `server` names a saved server (test_nntp_server). */
const MASKED = '**********';
const MAX_MESSAGE = 300;

export interface SabClientOptions {
  url: string;
  apiKey: string;
  allowedHosts: ReadonlySet<string>;
  fetchImpl?: typeof fetch;
}

function asObj(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** SABnzbd API client. The key travels in the query (as SABnzbd requires); errors are built by us and never carry it. */
export class SabClient {
  constructor(private readonly opts: SabClientOptions) {}

  private req(query: string) {
    const o = this.opts;
    return {
      app: 'sabnzbd' as const,
      baseUrl: o.url,
      path: `/api?${query}&output=json&apikey=${encodeURIComponent(o.apiKey)}`,
      headers: {},
      secrets: [o.apiKey],
      fetchImpl: o.fetchImpl,
    };
  }

  private write(query: string, body?: unknown, extraSecrets: string[] = []): Promise<unknown> {
    const r = this.req(query);
    return writeFetch({ ...r, secrets: [...r.secrets, ...extraSecrets], method: 'POST', body, allowedHosts: this.opts.allowedHosts });
  }

  /** Parameters in a form body (not the URL), so a password never sits in a query string or an access log. */
  private form(fields: Record<string, string | number | undefined>): FormData {
    const f = new FormData();
    for (const [k, v] of Object.entries(fields)) if (v !== undefined) f.append(k, String(v));
    return f;
  }

  private serverFields(input: ServerInput): Record<string, string | number | undefined> {
    return {
      host: input.host, port: input.port, ssl: input.ssl ? 1 : 0, username: input.username, connections: input.connections,
      priority: input.priority, enable: input.enabled ? 1 : 0, password: input.password,
    };
  }

  async servers(): Promise<UsenetServer[]> {
    const res = asObj(await readOnlyFetch(this.req('mode=get_config&section=servers')));
    const config = asObj(res?.config);
    if (!config) throw new ClientError('sabnzbd', 'no server list');
    // A fresh SABnzbd with no servers leaves the list out (or answers ""): that means none.
    const list = Array.isArray(config.servers) ? config.servers : [];
    return list.map(asObj).filter((x): x is Record<string, unknown> => x !== null).map((s) => ({
      name: String(s.name ?? ''),
      host: String(s.host ?? ''),
      port: Number(s.port) || 0,
      ssl: Number(s.ssl) === 1,
      username: typeof s.username === 'string' ? s.username : '',
      password: { set: typeof s.password === 'string' && s.password !== '' },
      connections: Number(s.connections) || 0,
      priority: Number(s.priority) || 0,
      enabled: Number(s.enable) === 1,
    }));
  }

  /** Adds the server when its name is new, edits it when it exists (SABnzbd's set_config does both). */
  async saveServer(input: ServerInput): Promise<void> {
    const keyword = input.name ?? input.host;
    const typed = input.password ? [input.password] : [];
    const res = asObj(await this.write('mode=set_config&section=servers', this.form({ keyword, ...this.serverFields(input) }), typed));
    if (res?.status === false || res?.error) throw new ClientError('sabnzbd', 'request refused');
  }

  async deleteServer(name: string): Promise<void> {
    const res = asObj(await this.write('mode=del_config', this.form({ section: 'servers', keyword: name })));
    if (res?.status === false || res?.error) throw new ClientError('sabnzbd', 'request refused');
  }

  /** SABnzbd's own server test. Never a change; still a POST, so it needs SABnzbd's write switch. */
  async testServer(input: ServerInput): Promise<{ ok: true } | { ok: false; message: string }> {
    const typed = input.password ? [input.password] : [];
    const server = input.name ?? input.host;
    try {
      // An existing (named) server with no typed password: SAB's masked placeholder keeps its stored one.
      // A new server has nothing stored, so an untyped password is simply empty (the placeholder makes SAB refuse).
      const fields = { ...this.serverFields(input), server, password: input.password ?? (input.name ? MASKED : '') };
      const res = asObj(asObj(await this.write('mode=config&name=test_server', this.form(fields), typed))?.value);
      if (res?.result === true) return { ok: true };
      let msg = typeof res?.message === 'string' && res.message ? res.message : 'The test failed.';
      for (const t of typed) msg = msg.split(t).join('***');
      return { ok: false, message: msg.slice(0, MAX_MESSAGE) };
    } catch (e) {
      return { ok: false, message: e instanceof ClientError ? e.message.replace(/^sabnzbd: /, '') : 'The test could not run.' };
    }
  }

  /** SABnzbd 5's config backup (Config → General → Backup). Returns the file name only. */
  async backupConfig(): Promise<{ name: string }> {
    const res = asObj(asObj(await this.write('mode=config&name=create_backup'))?.value);
    const path = typeof res?.message === 'string' ? res.message : '';
    if (res?.result !== true || !path) throw new ClientError('sabnzbd', 'backup failed');
    return { name: path.split('/').pop()! };
  }

  async history(limit: number): Promise<SabHistorySlot[]> {
    const n = Math.max(1, Math.floor(limit));
    const raw = asObj(await readOnlyFetch(this.req(`mode=history&limit=${n}`)));
    if (raw?.status === false) throw new ClientError('sabnzbd', 'request refused');
    const slots = asObj(raw?.history)?.slots;
    if (!Array.isArray(slots)) throw new ClientError('sabnzbd', 'invalid JSON');
    const out: SabHistorySlot[] = [];
    for (const s of slots) {
      const o = asObj(s);
      if (!o || typeof o.nzo_id !== 'string') continue;
      out.push({
        nzoId: o.nzo_id,
        name: typeof o.name === 'string' ? o.name : '',
        category: typeof o.category === 'string' ? o.category : '',
        status: typeof o.status === 'string' ? o.status : '',
        storage: typeof o.storage === 'string' ? o.storage : '',
      });
    }
    return out;
  }

  /** What SABnzbd is downloading now (the admin Downloads page). */
  /** Setup wizard: categories with their folder and script. */
  async categories(): Promise<{ name: string; dir: string; script: string }[]> {
    const raw = asObj(asObj(await readOnlyFetch(this.req('mode=get_config&section=categories')))?.config)?.categories;
    return (Array.isArray(raw) ? raw : []).flatMap((c) => {
      const o = asObj(c);
      return o && typeof o.name === 'string' ? [{ name: o.name, dir: typeof o.dir === 'string' ? o.dir : '', script: typeof o.script === 'string' ? o.script : 'Default' }] : [];
    });
  }

  /** Setup wizard: makes or changes one of Brigarr's categories (its folder under the complete folder). */
  async saveCategory(c: { name: 'movies' | 'shows' | 'manual'; dir: string }): Promise<void> {
    await this.write(`mode=set_config&section=categories&keyword=${encodeURIComponent(c.name)}`, this.form({ name: c.name, dir: c.dir }));
  }

  /** Setup wizard: the misc switches Brigarr relies on (samples skipped, hopeless jobs failed, the hook may fail). */
  async setSwitches(s: { ignore_samples: 1; fail_hopeless_jobs: 1; script_can_fail: 1 }): Promise<void> {
    for (const [k, v] of Object.entries(s)) await this.write(`mode=set_config&section=misc&keyword=${k}&value=${v}`);
  }

  /** Phase 8c: SABnzbd's version (also a reachability check). */
  async version(): Promise<string | null> {
    const v = asObj(await readOnlyFetch(this.req('mode=version')))?.version;
    return typeof v === 'string' ? v : null;
  }

  async queue(): Promise<SabQueueSlot[]> {
    const raw = asObj(await readOnlyFetch(this.req('mode=queue&limit=200')));
    if (raw?.status === false) throw new ClientError('sabnzbd', 'request refused');
    const slots = asObj(raw?.queue)?.slots;
    if (!Array.isArray(slots)) throw new ClientError('sabnzbd', 'invalid JSON');
    const seconds = (t: unknown): number | null => {
      const m = typeof t === 'string' ? /^(\d+):(\d{2}):(\d{2})$/.exec(t) : null;
      if (!m) return null;
      const s = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
      return s > 0 ? s : null;
    };
    const out: SabQueueSlot[] = [];
    for (const x of slots) {
      const o = asObj(x);
      if (!o || typeof o.nzo_id !== 'string') continue;
      out.push({
        nzoId: o.nzo_id, name: typeof o.filename === 'string' ? o.filename : '', category: typeof o.cat === 'string' ? o.cat : '',
        percent: Number(o.percentage) || 0, etaSec: seconds(o.timeleft), sizeMb: Number(o.mb) || 0, status: typeof o.status === 'string' ? o.status : '',
      });
    }
    return out;
  }

  /** Uploads an NZB (multipart, field `name`); returns the job's nzo id. */
  async addFile(name: string, nzb: Uint8Array, category: string): Promise<string> {
    const form = new FormData();
    form.append('name', new Blob([nzb as BlobPart], { type: 'application/x-nzb' }), name);
    return this.firstId(await this.write(`mode=addfile&cat=${encodeURIComponent(category)}`, form));
  }

  /** `jobName` names the job; without it SABnzbd names it after the link's file name, which may carry an indexer key. */
  async addUrl(url: string, category: string, jobName?: string): Promise<string> {
    // Standard single encoding: SABnzbd decodes `name` once and fetches the result (ruling R23).
    const name = encodeURIComponent(url);
    const nzbname = jobName ? `&nzbname=${encodeURIComponent(jobName)}` : '';
    return this.firstId(await this.write(`mode=addurl&cat=${encodeURIComponent(category)}&name=${name}${nzbname}`));
  }

  async deleteHistory(nzoId: string, delFiles: boolean): Promise<void> {
    const res = asObj(await this.write(`mode=history&name=delete&value=${encodeURIComponent(nzoId)}&del_files=${delFiles ? 1 : 0}`));
    if (res?.status !== true) throw new ClientError('sabnzbd', 'request refused');
  }

  private firstId(res: unknown): string {
    const o = asObj(res);
    const ids = o?.nzo_ids;
    if (o?.status !== true) throw new ClientError('sabnzbd', 'request refused');
    if (!Array.isArray(ids) || typeof ids[0] !== 'string' || !ids[0]) throw new ClientError('sabnzbd', 'no job id returned');
    return ids[0];
  }
}
