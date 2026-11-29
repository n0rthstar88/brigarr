import type { ActionId, AlertKind, DiscordStatus, Problem, UpdateJob, UpdatesView } from '@brigarr/contracts';
import type { Database } from '../db';
import { createDiscordActions, type ActionHandler } from '../discord-actions';
import type { DiscordTransport } from '../discord-bot';
import { createDiscordNotifier, type AlertSource } from '../discord';
import type { HeldService } from '../held-service';
import type { RequestService } from '../request-service';
import type { WritesOn } from '../writes';
import type { WriteKind } from '../stages';
import { createAppsDownWatch } from './apps-down';
import { createDriveWatch, type DiskReading } from './drives';
import { heldHandlers, heldSources } from './held';
import { batchesSource } from './batches';
import { indexersSource, problemHandlers, problemsSource } from './problems';
import { createRequestAlerts, requestHandlers } from './requests';
import { reviewSource } from './review';
import { updateHandlers, updatesSource } from './updates';

/** Phase 7b: every alert source, the buttons, and the timers, in one place for main.ts. */

export interface AlertsDeps {
  db: Database;
  transport: DiscordTransport;
  mode: 'bot' | 'webhook';
  ownerId: string | null;
  adminUrl: string;
  tz: string;
  held?: Pick<HeldService, 'list' | 'decide' | 'autoDelete'> | undefined;
  requests?: Pick<RequestService, 'decide'> | undefined;
  problems?: { list(f: 'open' | 'dismissed' | 'all'): Problem[]; get(id: number): Problem; dismiss(id: number, note: string | undefined, who: { sub: string; name: string }): Problem } | undefined;
  updates?: { pendingAlerts(): { key: string; content: string; services?: string[] }[]; markAlerted(k: string): void; view(): Pick<UpdatesView, 'rows'>; updateAndWait(s: string, who: { sub: string; name: string }): Promise<UpdateJob> } | undefined;
  invites?: { pendingAlerts(): { key: string; content: string }[]; markAlerted(k: string): void } | undefined;
  reviewCount: () => number;
  readDisks: () => Promise<DiskReading[]>;
  probes: { name: string; ping: () => Promise<unknown> }[];
  /** Phase 8a/8b: buttons whose write is off (per-app switch or stage) are hidden. */
  writesFor: (kind: WriteKind | null) => WritesOn;
}

const ROUND_MS = 30_000;
const DRIVES_MS = 30 * 60_000;
const APPS_MS = 60_000;

export function setupAlerts(d: AlertsDeps) {
  const drives = createDriveWatch({ db: d.db, read: d.readDisks, adminUrl: d.adminUrl });
  const apps = createAppsDownWatch({ db: d.db, probes: d.probes, tz: d.tz });

  const handlers: Partial<Record<ActionId, ActionHandler>> = {
    ...(d.held ? heldHandlers(d.held, d.adminUrl) : {}),
    ...(d.requests ? requestHandlers({ db: d.db, requests: d.requests, adminUrl: d.adminUrl }) : {}),
    ...(d.updates ? updateHandlers(d.updates) : {}),
    ...(d.problems ? problemHandlers(d.problems) : {}),
  };
  // Buttons only with the bot: a webhook message can't carry them.
  const actions = d.mode === 'bot' && d.ownerId
    ? createDiscordActions({ db: d.db, transport: d.transport, ownerId: d.ownerId, adminUrl: d.adminUrl, tz: d.tz, handlers, writesFor: d.writesFor })
    : undefined;
  if (actions) d.transport.onTap((t) => actions.handle(t));

  const sources: AlertSource[] = [createRequestAlerts(d.db, d.adminUrl)];
  if (d.invites) {
    const inv = d.invites;
    sources.push({ kind: 'invites', pending: () => inv.pendingAlerts().map((a) => ({ ...a, kind: 'invites' as const })), mark: inv.markAlerted });
  }
  if (d.updates) sources.push(updatesSource(d.updates));
  if (d.held) sources.push(...heldSources({ db: d.db, held: d.held, adminUrl: d.adminUrl, tz: d.tz }));
  if (d.problems) sources.push(problemsSource({ db: d.db, problems: d.problems, adminUrl: d.adminUrl }), indexersSource({ db: d.db, problems: d.problems, adminUrl: d.adminUrl }));
  sources.push(reviewSource({ db: d.db, count: d.reviewCount, adminUrl: d.adminUrl }), drives.source, apps.source, batchesSource(d.db, d.adminUrl));

  const notifier = createDiscordNotifier({ db: d.db, transport: d.transport, adminUrl: d.adminUrl, sources, ...(actions ? { actions } : {}) });
  const timers: NodeJS.Timeout[] = [];

  return {
    handlers,
    status(): DiscordStatus {
      return { mode: d.mode, ...d.transport.status(), switches: notifier.switches() };
    },
    setSwitch(kind: AlertKind, on: boolean, who: { sub: string; name: string }): DiscordStatus {
      notifier.setSwitch(kind, on, who);
      return this.status();
    },
    /** onBeat: called after every run (failed or not), for the status page's heartbeats. */
    start(onError: (what: string, e: unknown) => void, onBeat: (what: string) => void = () => {}): void {
      const every = (ms: number, what: string, f: () => Promise<void>) => {
        timers.push(setInterval(() => void f().catch((e: unknown) => onError(what, e)).finally(() => onBeat(what)), ms).unref());
      };
      every(ROUND_MS, 'discord alerts', () => notifier.notifyOnce());
      every(DRIVES_MS, 'drive space check', () => drives.tick());
      every(APPS_MS, 'app check', () => apps.tick());
      setTimeout(() => void drives.tick().catch((e: unknown) => onError('drive space check', e)), 60_000).unref();
    },
    async close(): Promise<void> {
      for (const t of timers) clearInterval(t);
      await d.transport.close();
    },
  };
}
