import { oldManualBackups } from './backups';
import { ClientError, redact, readOnlyFetch, writeFetch } from './http';

import type { FieldValue, Indexer, IndexerDefinition, IndexerField, IndexerHealth, IndexerInput } from '@brigarr/contracts';
export type { FieldValue, Indexer, IndexerDefinition, IndexerField, IndexerHealth, IndexerInput } from '@brigarr/contracts';

export interface ProwlarrClientOptions {
  baseUrl: string;
  apiKey: string;
  allowedHosts: ReadonlySet<string>;
  fetchImpl?: typeof fetch;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

type Raw = Record<string, unknown>;
type RawField = { name?: unknown; label?: unknown; type?: unknown; privacy?: unknown; advanced?: unknown; value?: unknown; selectOptions?: unknown };

const asObj = (v: unknown): Raw | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Raw) : null);
const asList = (v: unknown): Raw[] => (Array.isArray(v) ? v.map(asObj).filter((x): x is Raw => x !== null) : []);
const PRIVATE = new Set(['apiKey', 'password']);
const TYPE: Record<string, IndexerField['type']> = { textbox: 'text', number: 'number', select: 'select', checkbox: 'checkbox', password: 'password' };
const protocolOf = (v: unknown): 'usenet' | 'torrent' => (v === 'torrent' ? 'torrent' : 'usenet');
const MAX_MESSAGE = 300;

function isPrivate(f: RawField): boolean {
  return f.type === 'password' || (typeof f.privacy === 'string' && PRIVATE.has(f.privacy));
}

function plainValue(v: unknown): FieldValue {
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v;
  if (Array.isArray(v) && v.every((x) => typeof x === 'number')) return v as number[];
  return null;
}

function mapField(f: RawField): IndexerField {
  const priv = isPrivate(f);
  const out: IndexerField = {
    name: String(f.name ?? ''),
    label: typeof f.label === 'string' && f.label ? f.label : String(f.name ?? ''),
    type: priv ? 'password' : TYPE[String(f.type)] ?? 'other',
    // Prowlarr 2.7 masks these itself (********); Brigarr never forwards them either way.
    value: priv ? (typeof f.value === 'string' && f.value !== '' ? { set: true } : null) : plainValue(f.value),
    advanced: f.advanced === true,
  };
  if (Array.isArray(f.selectOptions)) {
    out.options = asList(f.selectOptions).map((o) => ({ value: typeof o.value === 'number' ? o.value : String(o.value ?? ''), label: String(o.name ?? o.value ?? '') }));
  }
  return out;
}

const fieldsOf = (r: Raw): RawField[] => asList(r.fields) as RawField[];

/** Phase 8c: Prowlarr's indexers. Reads with GET; every change, test and backup goes through writeFetch (allow-listed host). */
export class ProwlarrClient {
  private readonly pollMs: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly o: ProwlarrClientOptions) {
    this.pollMs = o.pollMs ?? 1000;
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  private base(path: string, extraSecrets: string[] = []) {
    return { app: 'prowlarr' as const, baseUrl: this.o.baseUrl, path, headers: { 'X-Api-Key': this.o.apiKey }, secrets: [this.o.apiKey, ...extraSecrets], fetchImpl: this.o.fetchImpl };
  }

  private get(path: string): Promise<unknown> {
    return readOnlyFetch(this.base(path));
  }

  private write(method: 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown, extra: { secrets?: string[]; errorBody?: boolean } = {}): Promise<unknown> {
    return writeFetch({ ...this.base(path, extra.secrets), method, body, allowedHosts: this.o.allowedHosts, errorBody: extra.errorBody });
  }

  mapIndexer(r: Raw): Indexer {
    return {
      id: typeof r.id === 'number' ? r.id : 0,
      name: String(r.name ?? ''),
      definition: String(r.definitionName ?? r.implementation ?? ''),
      protocol: protocolOf(r.protocol),
      enabled: r.enable === true,
      fields: fieldsOf(r).map(mapField),
    };
  }

  async version(): Promise<string> {
    const v = asObj(await this.get('/api/v1/system/status'))?.version;
    if (typeof v !== 'string') throw new ClientError('prowlarr', 'no version');
    return v;
  }

  async indexers(): Promise<Indexer[]> {
    return asList(await this.get('/api/v1/indexer')).map((r) => this.mapIndexer(r));
  }

  async health(): Promise<IndexerHealth[]> {
    return asList(await this.get('/api/v1/indexerstatus')).flatMap((s) => (typeof s.indexerId === 'number'
      ? [{
          indexerId: s.indexerId,
          disabledTill: typeof s.disabledTill === 'string' ? s.disabledTill : null,
          mostRecentFailure: typeof s.mostRecentFailure === 'string' ? s.mostRecentFailure : null,
        }]
      : []));
  }

  private async schema(): Promise<Raw[]> {
    return asList(await this.get('/api/v1/indexer/schema'));
  }

  /** Each schema entry, plus each of its presets as a definition of its own (`Newznab#NZBgeek`). */
  async definitions(): Promise<IndexerDefinition[]> {
    const out: IndexerDefinition[] = [];
    for (const s of await this.schema()) {
      const def = String(s.definitionName ?? s.implementation ?? '');
      const protocol = protocolOf(s.protocol);
      out.push({ definition: def, name: String(s.name || def), protocol, fields: fieldsOf(s).map(mapField) });
      for (const p of asList(s.presets)) {
        const preset = String(p.name ?? '');
        if (!preset) continue;
        out.push({ definition: `${def}#${preset}`, name: preset, protocol, fields: withValues(fieldsOf(s), presetValues(p)).map(mapField) });
      }
    }
    return out;
  }

  /** A new indexer's full resource from its definition (+ preset) with the form's values. */
  private async fresh(input: IndexerInput): Promise<Raw> {
    const [def, preset] = input.definition.split('#', 2) as [string, string | undefined];
    const all = await this.schema();
    const s = all.find((x) => String(x.definitionName ?? x.implementation ?? '') === def);
    if (!s) throw new ClientError('prowlarr', `no definition ${def}`);
    const p = preset ? asList(s.presets).find((x) => x.name === preset) : undefined;
    if (preset && !p) throw new ClientError('prowlarr', `no preset ${preset}`);
    const { presets: _presets, id: _id, ...rest } = s;
    // A new indexer needs an app profile; Prowlarr's schema gives 0. Same as the existing indexers (Prowlarr makes profile 1).
    const profile = asList(await this.get('/api/v1/indexer')).map((r) => r.appProfileId).find((x) => typeof x === 'number' && x > 0) ?? 1;
    const fields = withValues(withValues(fieldsOf(s), p ? presetValues(p) : {}), input.values);
    return { ...rest, name: input.name, enable: input.enabled, appProfileId: profile, fields };
  }

  /** An existing indexer merged with the form: untouched values (undefined) keep what Prowlarr sent back. */
  private async merged(id: number, input: IndexerInput): Promise<Raw> {
    const cur = asObj(await this.get(`/api/v1/indexer/${id}`));
    if (!cur) throw new ClientError('prowlarr', `indexer ${id} not found`);
    return { ...cur, name: input.name, enable: input.enabled, fields: withValues(fieldsOf(cur), input.values) };
  }

  async test(input: IndexerInput): Promise<{ ok: true } | { ok: false; message: string }> {
    // Until the definition is read, every typed value counts as secret; after it, only those typed into key/password fields.
    let typed = Object.values(input.values).filter((v): v is string => typeof v === 'string' && v.length >= 4);
    try {
      const body = input.id !== undefined ? await this.merged(input.id, input) : await this.fresh(input);
      typed = typedSecrets(body, input);
      await this.write('POST', '/api/v1/indexer/test', body, { secrets: typed, errorBody: true });
      return { ok: true };
    } catch (e) {
      return { ok: false, message: failureText(e, typed) };
    }
  }

  /**
   * Prowlarr tests an enabled indexer before it saves; `force` (Advanced "Save anyway") sends forceSave=true to skip that.
   * Refusals keep Prowlarr's own (redacted) reason in ClientError.upstream: see refusalText().
   */
  async add(input: IndexerInput, o: { force?: boolean } = {}): Promise<{ id: number }> {
    const body = await this.fresh(input);
    const res = asObj(await this.write('POST', `/api/v1/indexer${o.force ? '?forceSave=true' : ''}`, body, { secrets: typedSecrets(body, input), errorBody: true }));
    if (typeof res?.id !== 'number') throw new ClientError('prowlarr', 'add failed');
    return { id: res.id };
  }

  async update(id: number, input: IndexerInput, o: { force?: boolean } = {}): Promise<void> {
    const body = await this.merged(id, input);
    await this.write('PUT', `/api/v1/indexer/${id}${o.force ? '?forceSave=true' : ''}`, body, { secrets: typedSecrets(body, input), errorBody: true });
  }

  /** Setup wizard: the apps Prowlarr sends indexers to. */
  async applications(): Promise<{ id: number; name: string; baseUrl: string }[]> {
    return asList(await this.get('/api/v1/applications')).flatMap((a) => (typeof a.id === 'number'
      ? [{ id: a.id, name: String(a.name ?? ''), baseUrl: String(asList(a.fields).find((f) => f.name === 'baseUrl')?.value ?? '') }]
      : []));
  }

  /** Setup wizard: Sonarr or Radarr as an application with full sync (Prowlarr then pushes every indexer to it). */
  async addApplication(o: { app: 'sonarr' | 'radarr'; prowlarrUrl: string; appUrl: string; apiKey: string }): Promise<{ id: number }> {
    const impl = o.app === 'sonarr' ? 'Sonarr' : 'Radarr';
    const schema = asList(await this.get('/api/v1/applications/schema')).find((s) => s.implementation === impl);
    if (!schema) throw new ClientError('prowlarr', `${impl} application not offered`);
    const values: Record<string, unknown> = { prowlarrUrl: o.prowlarrUrl, baseUrl: o.appUrl, apiKey: o.apiKey };
    const fields = asList(schema.fields).map((f) => (String(f.name) in values ? { ...f, value: values[String(f.name)] } : f));
    const res = asObj(await this.write('POST', '/api/v1/applications', { ...schema, fields, name: impl, syncLevel: 'fullSync', tags: [] }, { secrets: [o.apiKey] }));
    if (typeof res?.id !== 'number') throw new ClientError('prowlarr', 'application not saved');
    return { id: res.id };
  }

  async remove(id: number): Promise<void> {
    await this.write('DELETE', `/api/v1/indexer/${id}`);
  }

  async setEnabled(id: number, enabled: boolean): Promise<void> {
    const cur = asObj(await this.get(`/api/v1/indexer/${id}`));
    if (!cur) throw new ClientError('prowlarr', `indexer ${id} not found`);
    // The person turned it on or off on purpose: no Prowlarr test first (a site that is down would refuse "turn on").
    await this.write('PUT', `/api/v1/indexer/${id}?forceSave=true`, { ...cur, enable: enabled }, { errorBody: true });
  }

  async backup(timeoutMs = 120_000): Promise<{ name: string }> {
    const queued = asObj(await this.write('POST', '/api/v1/command', { name: 'Backup' }));
    if (!queued || typeof queued.id !== 'number') throw new ClientError('prowlarr', 'backup failed');
    // Elapsed time is counted in poll intervals so a fake sleep in tests still reaches the timeout (as ArrWriter).
    for (let waited = 0; waited <= timeoutMs; waited += this.pollMs) {
      const status = asObj(await this.get(`/api/v1/command/${queued.id}`))?.status;
      if (status === 'completed') {
        const made = await this.newestBackup();
        // Polish #7: same as Sonarr/Radarr, keep the newest 10 manual backups (best effort, never fails the backup).
        try {
          for (const id of oldManualBackups(asList(await this.get('/api/v1/system/backup')))) await this.write('DELETE', `/api/v1/system/backup/${id}`).catch(() => undefined);
        } catch { /* listing failed: keep them all */ }
        return made;
      }
      if (status === 'failed' || status === 'aborted') break;
      await this.sleep(this.pollMs);
    }
    throw new ClientError('prowlarr', 'backup failed');
  }

  private async newestBackup(): Promise<{ name: string }> {
    let best: { name: string; time: number } | null = null;
    for (const b of asList(await this.get('/api/v1/system/backup'))) {
      const time = typeof b.time === 'string' ? Date.parse(b.time) : NaN;
      if (typeof b.name === 'string' && !Number.isNaN(time) && (!best || time > best.time)) best = { name: b.name, time };
    }
    if (!best) throw new ClientError('prowlarr', 'backup failed');
    return { name: best.name };
  }
}

function presetValues(p: Raw): Record<string, FieldValue | undefined> {
  return Object.fromEntries(asList(p.fields).map((f) => [String(f.name ?? ''), plainValue(f.value)]));
}

/** Fields with the given values put in; `undefined` (or a `{ set: true }` read-back) keeps the field's own value. */
function withValues(fields: RawField[], values: Record<string, FieldValue | undefined>): RawField[] {
  return fields.map((f) => {
    const v = values[String(f.name ?? '')];
    if (v === undefined || (typeof v === 'object' && v !== null && !Array.isArray(v))) return f;
    // Polish #1: an empty value for a key or password keeps the stored one (a blank never wipes a secret).
    if (v === '' && isPrivate(f)) return f;
    return { ...f, value: v };
  });
}

/** Values the person typed into private fields (keys, passwords): never in a log line or an answer. Polish #8: only those. */
function typedSecrets(body: Raw, input: IndexerInput): string[] {
  const priv = new Set(fieldsOf(body).filter(isPrivate).map((f) => String(f.name ?? '')));
  return Object.entries(input.values).flatMap(([k, v]) => (priv.has(k) && typeof v === 'string' && v.length >= 4 ? [v] : []));
}

/** Prowlarr's validation messages from its error body; a body cut short (not JSON any more) still gives its whole messages. */
function messagesOf(upstream: string): string[] {
  try {
    return asList(JSON.parse(upstream) as unknown).map((x) => x.errorMessage).filter((x): x is string => typeof x === 'string');
  } catch {
    const out: string[] = [];
    for (const m of upstream.matchAll(/"errorMessage"\s*:\s*"((?:[^"\\]|\\.)*)"/g)) {
      try { out.push(JSON.parse(`"${m[1]}"`) as string); } catch { /* half an escape: skip it */ }
    }
    return out;
  }
}

/** Prowlarr's reason for refusing a save (its validation messages, already redacted), or null. */
export function refusalText(e: unknown): string | null {
  if (!(e instanceof ClientError) || e.app !== 'prowlarr' || !e.upstream) return null;
  const texts = messagesOf(e.upstream);
  return texts.length ? redact(texts.join(' '), []).slice(0, MAX_MESSAGE) : null;
}

/** Prowlarr's test failure in its own words (validation messages), with typed secrets removed. */
function failureText(e: unknown, typed: string[]): string {
  if (!(e instanceof ClientError)) return 'The test could not run.';
  let msg = e.message.replace(/^prowlarr: /, '');
  if (e.upstream) {
    const texts = messagesOf(e.upstream);
    if (texts.length) msg = texts.join(' ');
  }
  // Patterns too (final review 8c): an existing indexer's stored key is never typed here, so only a pattern can catch it.
  return redact(msg, typed).slice(0, MAX_MESSAGE);
}
