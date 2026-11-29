import { WRITES_OFF, type ApplyRun, type Change, type ChangePlan } from '@brigarr/contracts';
import { ClientError, refusalText, type FieldValue, type Indexer, type IndexerDefinition, type IndexerHealth, type IndexerInput, type ProwlarrClient, type SabClient, type ServerInput, type UsenetServer } from '@brigarr/clients';
import { z } from 'zod';
import { APPLY_LABEL, ConflictError, type Lock } from './apply-service';
import type { AdminSession } from './auth-types';
import { BadRequestError } from './classification-service';
import type { Database } from './db';
import { fingerprint } from './fingerprint';
import type { WriteStage } from './stages';
import { stageAllows } from './stages';
import type { WritesOn } from './writes';

// ---- what a form sends ----

const FieldValueSchema: z.ZodType<FieldValue> = z.union([
  z.string().max(4000), z.number(), z.boolean(), z.array(z.number()).max(200), z.object({ set: z.literal(true) }), z.null(),
]);
const IndexerInputSchema = z.object({
  id: z.number().int().positive().optional(),
  definition: z.string().min(1).max(200),
  name: z.string().trim().min(1).max(100),
  enabled: z.boolean(),
  values: z.record(z.string().max(200), FieldValueSchema.optional()),
});
const ServerInputSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  host: z.string().trim().min(1).max(255).regex(/^[A-Za-z0-9.-]+$/, 'host name only'),
  port: z.number().int().min(1).max(65535),
  ssl: z.boolean(),
  username: z.string().max(200),
  password: z.string().min(1).max(500).optional(),
  connections: z.number().int().min(1).max(500),
  priority: z.number().int().min(0).max(99),
  enabled: z.boolean(),
});

export const SettingsEditSchema = z.union([
  z.object({ kind: z.literal('indexer'), op: z.enum(['add', 'update']), id: z.number().int().positive().optional(), input: IndexerInputSchema, force: z.boolean().optional() }),
  z.object({ kind: z.literal('indexer'), op: z.enum(['remove', 'enable', 'disable']), id: z.number().int().positive() }),
  z.object({ kind: z.literal('server'), op: z.literal('save'), input: ServerInputSchema }),
  z.object({ kind: z.literal('server'), op: z.enum(['remove', 'make-main']), name: z.string().min(1).max(200) }),
]);
export type { SettingsEdit } from '@brigarr/contracts';
type SettingsEdit = z.infer<typeof SettingsEditSchema>;

export const SettingsApplyBody = z.object({ edit: SettingsEditSchema, fingerprint: z.string().length(64) });
export const SettingsTestBody = z.union([
  z.object({ target: z.literal('indexer'), input: IndexerInputSchema }),
  z.object({ target: z.literal('server'), input: ServerInputSchema }),
]);

// ---- ports ----

export type ProwlarrPort = Pick<ProwlarrClient, 'indexers' | 'health' | 'definitions' | 'test' | 'add' | 'update' | 'remove' | 'setEnabled' | 'backup'>;
export type SabServersPort = Pick<SabClient, 'servers' | 'testServer' | 'saveServer' | 'deleteServer' | 'backupConfig'>;
export interface BackupPort { backup(): Promise<{ name: string }> }

export interface SettingsDeps {
  db: Database;
  lock: Lock;
  prowlarr: ProwlarrPort | null;
  sab: SabServersPort | null;
  sonarr: BackupPort;
  radarr: BackupPort;
  /** The per-app switch (WRITE_HOSTS), before the stage. */
  writesOn: () => WritesOn;
  stage: WriteStage;
  now?: () => Date;
}

/** The copy on every indexer row (Prowlarr's fullSync pushes indexers to both apps). */
export const SYNC_NOTE = ' Prowlarr will also make this change in Sonarr and Radarr.';
const APP_NAME = { prowlarr: 'Prowlarr', sabnzbd: 'SABnzbd', sonarr: 'Sonarr', radarr: 'Radarr' } as const;

/** `{ set: true }` is a read-back of a stored secret: "leave it". Never forwarded, so Prowlarr keeps its value. */
function cleanValues(values: IndexerInput['values']): IndexerInput['values'] {
  const out: IndexerInput['values'] = {};
  for (const [k, v] of Object.entries(values)) {
    if (v === undefined || (typeof v === 'object' && v !== null && !Array.isArray(v))) continue;
    out[k] = v;
  }
  return out;
}
const cleanIndexer = (i: IndexerInput): IndexerInput => ({ ...i, values: cleanValues(i.values) });

/** The edit with every typed secret replaced, for fingerprints, rows and logs. */
function redacted(edit: SettingsEdit, privateFields: ReadonlySet<string>): unknown {
  if (edit.kind === 'indexer' && 'input' in edit) {
    const values = Object.fromEntries(Object.entries(cleanValues(edit.input.values)).map(([k, v]) => [k, privateFields.has(k) ? '<new>' : v]));
    return { ...edit, input: { ...edit.input, values } };
  }
  if (edit.kind === 'server' && edit.op === 'save') return { ...edit, input: { ...edit.input, password: edit.input.password ? '<new>' : undefined } };
  return edit;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const isMainOf = (list: UsenetServer[]) => {
  const enabled = list.filter((s) => s.enabled);
  const best = Math.min(...(enabled.length ? enabled : list).map((s) => s.priority));
  return (s: UsenetServer) => s.priority === best;
};

interface Step { change: Change; run(): Promise<{ after: unknown }> }

export function createSettingsService(deps: SettingsDeps) {
  const { db, lock } = deps;
  const now = deps.now ?? (() => new Date());
  let background: Promise<void> = Promise.resolve();

  const setupOn = () => stageAllows(deps.stage, 'setup');
  const on = (app: 'prowlarr' | 'sabnzbd' | 'sonarr' | 'radarr') => deps.writesOn()[app] === true;

  function needProwlarr(): ProwlarrPort {
    if (!deps.prowlarr) throw new BadRequestError('Prowlarr is not set up (PROWLARR_URL and its key).');
    return deps.prowlarr;
  }
  function needSab(): SabServersPort {
    if (!deps.sab) throw new BadRequestError('SABnzbd is not set up.');
    return deps.sab;
  }

  /** The plan rows and, for apply, what each row does. Reads the apps' current state (it goes into the fingerprint). */
  async function build(edit: SettingsEdit): Promise<{ plan: ChangePlan; steps: Step[] }> {
    if (edit.kind === 'indexer') return buildIndexer(edit);
    return buildServer(edit);
  }

  async function buildIndexer(edit: Extract<SettingsEdit, { kind: 'indexer' }>): Promise<{ plan: ChangePlan; steps: Step[] }> {
    const p = needProwlarr();
    const list = await p.indexers();
    const blockedBy = setupOn() && on('prowlarr') && on('sonarr') && on('radarr') ? null : WRITES_OFF;
    let current: Indexer | null = null;
    let fields: Indexer['fields'] = [];
    let step: Step;
    const row = (action: Change['action'], id: string, summary: string, detail: Record<string, unknown>): Change =>
      ({ id, target: 'prowlarr', action, summary: summary + SYNC_NOTE, detail, blockedBy });

    if (edit.op === 'add') {
      const defs = await p.definitions();
      const def = defs.find((d) => d.definition === edit.input.definition);
      if (!def) throw new BadRequestError('That indexer type is not in Prowlarr.');
      fields = def.fields;
      const input = cleanIndexer(edit.input);
      const c = row('indexer-add', `prowlarr:indexer-add:${input.name}`, `Add the indexer ${input.name} (${def.name}).`, { name: input.name, definition: input.definition });
      step = { change: c, run: async () => ({ after: { id: (await p.add(input, { force: edit.force === true })).id, name: input.name } }) };
    } else {
      const id = edit.op === 'update' ? edit.id ?? edit.input.id : edit.id;
      current = list.find((i) => i.id === id) ?? null;
      if (!current) throw new BadRequestError('That indexer is not in Prowlarr any more.');
      const cur = current;
      fields = cur.fields;
      if (edit.op === 'update') {
        const input = cleanIndexer({ ...edit.input, id: cur.id });
        const changed = fields.filter((f) => f.name in input.values && (f.type === 'password' || JSON.stringify(f.value) !== JSON.stringify(input.values[f.name])));
        const what = [
          ...(input.name !== cur.name ? [`name to ${input.name}`] : []),
          ...(input.enabled !== cur.enabled ? [input.enabled ? 'turn it on' : 'turn it off'] : []),
          ...changed.map((f) => (f.type === 'password' ? `a new ${f.label}` : f.label)),
        ];
        const c = row('indexer-update', `prowlarr:indexer-update:${cur.id}`, `Change the indexer ${cur.name}: ${what.length ? what.join(', ') : 'nothing'}.`,
          { id: cur.id, fields: changed.map((f) => f.name) });
        step = { change: c, run: async () => { await p.update(cur.id, input, { force: edit.force === true }); return { after: { id: cur.id, fields: changed.map((f) => f.name) } }; } };
      } else if (edit.op === 'remove') {
        const c = row('indexer-remove', `prowlarr:indexer-remove:${cur.id}`, `Remove the indexer ${cur.name}.`, { id: cur.id, name: cur.name });
        step = { change: c, run: async () => { await p.remove(cur.id); return { after: { removed: cur.id } }; } };
      } else {
        const enable = edit.op === 'enable';
        const c = row('indexer-enable', `prowlarr:indexer-enable:${cur.id}:${enable}`, `${enable ? 'Turn on' : 'Turn off'} the indexer ${cur.name}.`, { id: cur.id, enabled: enable });
        step = { change: c, run: async () => { await p.setEnabled(cur.id, enable); return { after: { id: cur.id, enabled: enable } }; } };
      }
    }
    const privateFields = new Set(fields.filter((f) => f.type === 'password').map((f) => f.name));
    const changes = [step.change];
    const fp = fingerprint({ kind: 'indexers', edit: redacted(edit, privateFields), current, changes, lastChange: lastChange('prowlarr:%') });
    return { plan: { kind: 'indexers', changes, manualSteps: [], notes: [], fingerprint: fp }, steps: [step] };
  }

  async function buildServer(edit: Extract<SettingsEdit, { kind: 'server' }>): Promise<{ plan: ChangePlan; steps: Step[] }> {
    const sab = needSab();
    const list = await sab.servers();
    const blockedBy = setupOn() && on('sabnzbd') ? null : WRITES_OFF;
    const isMain = isMainOf(list);
    const toInput = (s: UsenetServer, over: Partial<ServerInput> = {}): ServerInput => ({
      name: s.name, host: s.host, port: s.port, ssl: s.ssl, username: s.username, connections: s.connections, priority: s.priority, enabled: s.enabled, ...over,
    });
    const save = (input: ServerInput, summary: string): Step => ({
      change: { id: `sabnzbd:server-save:${input.name ?? input.host}:${input.priority}`, target: 'sabnzbd', action: 'server-save', summary, detail: { name: input.name ?? input.host, priority: input.priority }, blockedBy },
      run: async () => { await sab.saveServer(input); return { after: { name: input.name ?? input.host, priority: input.priority, password: input.password ? 'changed' : 'kept' } }; },
    });
    const find = (name: string) => {
      const s = list.find((x) => x.name === name);
      if (!s) throw new BadRequestError('That Usenet provider is not in SABnzbd any more.');
      return s;
    };
    const steps: Step[] = [];
    if (edit.op === 'save') {
      const input = edit.input;
      const name = input.name ?? input.host;
      const cur = list.find((x) => x.name === name);
      // Polish #4: an add (no name) never silently becomes an edit of a server SABnzbd keys by the same address.
      if (input.name === undefined && cur) throw new BadRequestError(`SABnzbd already has the provider ${name}. Edit that one instead.`);
      if (!cur) {
        steps.push(save(input, `Add the Usenet provider ${input.host} (${plural(input.connections, 'connection', 'connections')}, ${input.ssl ? 'SSL' : 'no SSL'}, priority ${input.priority}).`));
      } else {
        const what = [
          ...(cur.host !== input.host ? [`server ${input.host}`] : []),
          ...(cur.port !== input.port ? [`port ${input.port}`] : []),
          ...(cur.ssl !== input.ssl ? [input.ssl ? 'SSL on' : 'SSL off'] : []),
          ...(cur.username !== input.username ? ['username'] : []),
          ...(input.password ? ['a new password'] : []),
          ...(cur.connections !== input.connections ? [`${input.connections} connections`] : []),
          ...(cur.priority !== input.priority ? [`priority ${input.priority}`] : []),
          ...(cur.enabled !== input.enabled ? [input.enabled ? 'turn it on' : 'turn it off'] : []),
        ];
        steps.push(save({ ...input, name }, `Change the Usenet provider ${name}: ${what.length ? what.join(', ') : 'nothing'}.`));
      }
    } else if (edit.op === 'remove') {
      const target = find(edit.name);
      const rest = list.filter((s) => s !== target);
      // Never leave SABnzbd with only backups: the next one becomes main first (if removing fails, two mains is harmless).
      // Polish #3: only an enabled server counts as "still main"; only an enabled one is promoted.
      const restOn = rest.filter((s) => s.enabled);
      if (isMain(target) && restOn.length && !restOn.some((s) => s.priority === target.priority)) {
        const next = [...restOn].sort((a, b) => a.priority - b.priority)[0]!;
        steps.push(save(toInput(next, { priority: target.priority }), `Make ${next.name} the main Usenet provider (priority ${target.priority}).`));
      }
      steps.push({
        change: { id: `sabnzbd:server-remove:${target.name}`, target: 'sabnzbd', action: 'server-remove', summary: `Remove the Usenet provider ${target.name}.`, detail: { name: target.name }, blockedBy },
        run: async () => { await sab.deleteServer(target.name); return { after: { removed: target.name } }; },
      });
    } else {
      const target = find(edit.name);
      const main = list.find((s) => isMain(s) && s !== target);
      if (!main || isMain(target)) throw new BadRequestError(`${target.name} is already the main Usenet provider.`);
      steps.push(save(toInput(target, { priority: main.priority }), `Make ${target.name} the main Usenet provider (priority ${main.priority}).`));
      steps.push(save(toInput(main, { priority: target.priority }), `Make ${main.name} a backup (priority ${target.priority}).`));
    }
    const changes = steps.map((s) => s.change);
    const fp = fingerprint({ kind: 'providers', edit: redacted(edit, new Set()), current: list, changes, lastChange: lastChange('sabnzbd:%') });
    return { plan: { kind: 'providers', changes, manualSteps: [], notes: [], fingerprint: fp }, steps };
  }

  /**
   * Polish #2: a key or password reads back only as "set", so a change to one alone doesn't move `current`. The newest
   * change_log row Brigarr wrote for that app does: a preview made before another tab's change no longer matches.
   */
  function lastChange(target: string): number {
    return (db.prepare('SELECT COALESCE(MAX(id), 0) AS n FROM change_log WHERE target LIKE ?').get(target) as { n: number }).n;
  }

  function save(run: ApplyRun): void {
    db.prepare('UPDATE apply_runs SET json = ? WHERE id = ?').run(JSON.stringify(run), run.id);
  }

  function logStep(who: AdminSession, change: Change, after: unknown): void {
    db.prepare('INSERT INTO change_log (at, who_sub, who_name, action, target, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(now().toISOString(), who.sub, who.name, `apply:${change.action}`, change.id, null, JSON.stringify(after));
  }

  function failureMessage(e: unknown, change: Change): string {
    const name = APP_NAME[change.target as 'prowlarr' | 'sabnzbd'] ?? change.target;
    const reason = refusalText(e);
    if (reason) return `${name} refused: ${reason}`;
    if (e instanceof ClientError) return e.status ? `${name} refused: HTTP ${e.status}` : `${name} failed: ${e.message.replace(/^\w+: /, '')}`;
    return `${name} change failed.`;
  }

  async function execute(run: ApplyRun, kind: 'indexers' | 'providers', steps: Step[], who: AdminSession): Promise<void> {
    const runnable = steps.filter((s) => !s.change.blockedBy);
    run.skipped = steps.filter((s) => s.change.blockedBy).map((s) => s.change.id);
    save(run);
    if (!runnable.length) return;
    // Backups first: indexers live in Prowlarr and (through its sync) in Sonarr and Radarr; providers in SABnzbd's config.
    const backups: Array<[ApplyRun['backups'][number]['app'], () => Promise<{ name: string }>]> = kind === 'indexers'
      ? [['prowlarr', () => needProwlarr().backup()], ['sonarr', () => deps.sonarr.backup()], ['radarr', () => deps.radarr.backup()]]
      : [['sabnzbd', () => needSab().backupConfig()]];
    for (const [app, backup] of backups) {
      try {
        run.backups.push({ app, name: (await backup()).name });
        save(run);
      } catch {
        run.failed = { id: `backup:${app}`, message: `${APP_NAME[app]} backup failed, nothing was changed.` };
        return;
      }
    }
    for (const step of runnable) {
      try {
        const { after } = await step.run();
        logStep(who, step.change, after);
        run.done.push(step.change.id);
        save(run);
      } catch (e) {
        const message = failureMessage(e, step.change);
        logStep(who, step.change, { failed: message });
        run.failed = { id: step.change.id, message };
        return;
      }
    }
  }

  async function preview(edit: SettingsEdit): Promise<ChangePlan> {
    return (await build(edit)).plan;
  }

  async function apply(edit: SettingsEdit, fp: string, who: AdminSession): Promise<ApplyRun> {
    const kind = edit.kind === 'indexer' ? 'indexers' : 'providers';
    const release = lock.tryAcquire({ kind: 'apply', planKind: kind, label: APPLY_LABEL[kind] });
    if (!release) throw new ConflictError('Another change is still running.', lock.holder());
    let built: { plan: ChangePlan; steps: Step[] };
    let run: ApplyRun;
    let snapshot: ApplyRun;
    try {
      built = await build(edit);
      if (built.plan.fingerprint !== fp) throw new ConflictError('Things changed since the preview. Preview again.');
      const startedAt = now().toISOString();
      const row = db.prepare('INSERT INTO apply_runs (kind, started_at, json) VALUES (?, ?, ?)').run(kind, startedAt, '{}');
      run = {
        id: Number(row.lastInsertRowid), kind, startedAt, finishedAt: null, who: who.name,
        status: 'running', backups: [], done: [], skipped: [], failed: null, total: built.plan.changes.filter((c) => !c.blockedBy).length,
      };
      lock.setId(run.id);
      save(run);
      snapshot = structuredClone(run);
    } catch (e) {
      release();
      throw e;
    }
    const finish = () => {
      try {
        run.status = run.failed ? 'failed' : 'done';
        run.finishedAt = now().toISOString();
        save(run);
      } finally {
        release();
      }
    };
    background = execute(run, kind, built.steps, who)
      .catch(() => { run.failed = { id: 'run', message: 'The run stopped unexpectedly.' }; })
      .finally(finish)
      .catch(() => { console.error('settings: could not save the final state of run', run.id); });
    return snapshot;
  }

  /** Not a change: no preview, backup or lock. Still a POST to the app, so its write switch must be on, at any stage but off. */
  async function test(target: 'indexer', input: IndexerInput): Promise<{ ok: boolean; message?: string }>;
  async function test(target: 'server', input: ServerInput): Promise<{ ok: boolean; message?: string }>;
  async function test(target: 'indexer' | 'server', input: IndexerInput | ServerInput): Promise<{ ok: boolean; message?: string }> {
    if (deps.stage === 'off') return { ok: false, message: 'Writes are off (stage off), so Brigarr cannot run a test.' };
    if (target === 'indexer') {
      if (!on('prowlarr')) return { ok: false, message: 'Writes to Prowlarr are off, so Brigarr cannot run a test.' };
      return needProwlarr().test(cleanIndexer(input as IndexerInput));
    }
    if (!on('sabnzbd')) return { ok: false, message: 'Writes to SABnzbd are off, so Brigarr cannot run a test.' };
    return needSab().testServer(input as ServerInput);
  }

  return {
    preview,
    apply,
    test,
    async indexers(): Promise<{ list: Indexer[]; health: IndexerHealth[] }> {
      const p = needProwlarr();
      const [list, health] = await Promise.all([p.indexers(), p.health()]);
      return { list, health };
    },
    async definitions(): Promise<IndexerDefinition[]> {
      return needProwlarr().definitions();
    },
    async servers(): Promise<UsenetServer[]> {
      return needSab().servers();
    },
    run(id: number): ApplyRun | null {
      const row = db.prepare('SELECT json FROM apply_runs WHERE id = ?').get(id) as { json: string } | undefined;
      return row ? (JSON.parse(row.json) as ApplyRun) : null;
    },
    /** Resolves when the run started last has finished (tests and shutdown). */
    whenIdle: () => background,
  };
}

export type SettingsService = ReturnType<typeof createSettingsService>;
