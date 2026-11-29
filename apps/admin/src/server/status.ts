import { createHash, timingSafeEqual } from 'node:crypto';
import type { StatusAnswer, StatusPart, TrafficSnapshot } from '@brigarr/contracts';
import type { FastifyInstance } from 'fastify';
import type { Database } from './db';
import type { Heartbeats } from './heartbeats';
import type { WriteStage } from './stages';
import type { WriteTarget } from './writes';

/** Phase 7c: Brigarr's insides for Checkmk on the server (token + address gated; everything else gets a plain 404). */

export interface StatusDeps {
  version: string;
  heartbeats: Heartbeats;
  db: Database;
  discord?: () => { mode: string; connected: boolean; lastError: string | null };
  updater?: () => Promise<unknown>;
  guest?: () => { lastPush: number | null; snapshot: TrafficSnapshot | null };
  /** Phase 8a: which writes are on (the 8a pre-check keeps them all off on production). */
  writes?: () => { stage: WriteStage; on: WriteTarget[]; invites: 'off' | 'test' | 'on' };
  now?: () => number;
  /** When the admin started (the guest gets 3 minutes to send its first report). */
  startedAt?: number;
}

const T = { ipWarn: 200, ipCrit: 600, reqWarn: 3_000, reqCrit: 10_000, signInWarn: 20, signInCrit: 100 } as const;
const WINDOW_MIN = 15;
const GUEST_SILENT_MS = 3 * 60_000;
const rank = { ok: 0, warn: 1, crit: 2 } as const;
const n = (x: number): string => x.toLocaleString('en-US');

/** The worst minute of the last 15 (failed sign-ins: their sum over the 15). */
export function trafficOf(s: TrafficSnapshot, now: number): NonNullable<StatusAnswer['traffic']> {
  const cut = new Date(now - WINDOW_MIN * 60_000).toISOString().slice(0, 16);
  const recent = s.minutes.filter((m) => m.minute > cut);
  const top = recent.reduce<TrafficSnapshot['minutes'][number] | null>((a, m) => (!a || m.topIpCount > a.topIpCount ? m : a), null);
  const worst = {
    requests: Math.max(0, ...recent.map((m) => m.requests)),
    topIp: top?.topIp ?? null,
    topIpCount: top?.topIpCount ?? 0,
    nonUs: recent.reduce((a, m) => a + m.nonUs, 0),
    failedSignIns15: recent.reduce((a, m) => a + m.failedSignIns, 0),
  };
  const issues: { state: 'warn' | 'crit'; text: string }[] = [];
  if (worst.topIpCount > T.ipWarn) issues.push({ state: worst.topIpCount > T.ipCrit ? 'crit' : 'warn', text: `busiest IP ${worst.topIp} ${n(worst.topIpCount)}/min` });
  if (worst.requests > T.reqWarn) issues.push({ state: worst.requests > T.reqCrit ? 'crit' : 'warn', text: `${n(worst.requests)} requests in one minute` });
  if (worst.failedSignIns15 > T.signInWarn) issues.push({ state: worst.failedSignIns15 > T.signInCrit ? 'crit' : 'warn', text: `${n(worst.failedSignIns15)} failed sign-ins in 15 min` });
  if (worst.nonUs > 0) issues.push({ state: 'warn', text: `${n(worst.nonUs)} visit${worst.nonUs === 1 ? '' : 's'} from outside the US got through` });
  const state = issues.reduce<'ok' | 'warn' | 'crit'>((a, i) => (rank[i.state] > rank[a] ? i.state : a), 'ok');
  const text = issues.length
    ? issues.sort((a, b) => rank[b.state] - rank[a.state]).map((i) => i.text).join('; ')
    : `worst minute (15 min): ${n(worst.requests)} requests; busiest IP ${n(worst.topIpCount)}/min; ${n(worst.failedSignIns15)} failed sign-ins`;
  return { state, text, worst };
}

export async function buildStatus(d: StatusDeps): Promise<StatusAnswer> {
  const parts: Record<string, StatusPart> = {};
  try {
    d.db.prepare('SELECT 1').get();
    parts.db = { state: 'ok', text: 'db ok' };
  } catch {
    parts.db = { state: 'crit', text: "database can't be read" };
  }
  Object.assign(parts, d.heartbeats.parts());
  if (d.writes) {
    const w = d.writes();
    const head = `stage ${w.stage}; ${w.on.length ? `writes on: ${w.on.join(', ')}` : 'writes: all off'}`;
    parts.writes = { state: 'ok', text: w.invites === 'off' ? head : `${head}; invites ${w.invites}` };
  }
  if (d.discord) {
    const s = d.discord();
    if (s.mode === 'bot') parts.discord = s.connected ? { state: 'ok', text: 'discord connected' } : { state: 'warn', text: `discord not connected: ${s.lastError ?? 'connecting'}` };
    else if (s.mode === 'webhook') parts.discord = { state: 'ok', text: 'discord webhook' };
  }
  if (d.updater) {
    try {
      await Promise.race([d.updater(), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 5_000).unref())]);
      parts.updater = { state: 'ok', text: 'updater ok' };
    } catch {
      parts.updater = { state: 'warn', text: 'updater not answering' };
    }
  }
  let traffic: StatusAnswer['traffic'] = null;
  if (d.guest) {
    const now = (d.now ?? Date.now)();
    const g = d.guest();
    const since = g.lastPush ?? d.startedAt ?? now;
    if (now - since > GUEST_SILENT_MS) parts.guest = { state: 'crit', text: `guest site hasn't reported for ${Math.floor((now - since) / 60_000)} min` };
    else parts.guest = g.lastPush === null ? { state: 'ok', text: 'waiting for the guest site' } : { state: 'ok', text: 'guest ok' };
    if (g.snapshot) traffic = trafficOf(g.snapshot, now);
  }
  return { version: d.version, parts, traffic };
}

const sha = (s: string): Buffer => createHash('sha256').update(s).digest();
const bare = (addr: string | undefined): string => (addr ?? '').replace(/^::ffff:/, '');

export function registerStatusRoute(app: FastifyInstance, o: { token: string; allowedFrom: ReadonlySet<string>; build: () => Promise<StatusAnswer> }): void {
  const want = sha(o.token);
  app.get('/api/status', async (req, reply) => {
    const m = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '');
    const ok = timingSafeEqual(sha(m?.[1] ?? ''), want);
    if (!m || !ok || !o.allowedFrom.has(bare(req.socket.remoteAddress))) return reply.code(404).send({ error: 'not found' });
    return o.build();
  });
}
