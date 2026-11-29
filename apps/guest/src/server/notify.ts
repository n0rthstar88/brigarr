import type { Viewer } from '@brigarr/contracts';
import type { GuestDb } from './db';
import { GuestError, type GuestRequestRow } from './requests';

/** Ready / declined emails, to the address a guest saved with that switch on. Never other guests' names. */

export interface EmailSettings { address: string | null; onReady: boolean; onDeclined: boolean }

const ADDRESS = /^[^\s<>()@,;:"]+@[^\s<>()@,;:"]+\.[A-Za-z]{2,}$/;
const MAX_TRIES = 3;
const escape = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function createNotifier(deps: {
  db: GuestDb;
  requests: { toNotify(): GuestRequestRow[]; markNotified(id: string, state: string): unknown };
  mailer: { send(m: { to: string; subject: string; text: string; html: string }): Promise<void> } | null;
  siteUrl: string;
}) {
  const { db } = deps;
  db.exec('CREATE TABLE IF NOT EXISTS email_settings (guest_id INTEGER PRIMARY KEY, address TEXT, on_ready INTEGER NOT NULL, on_declined INTEGER NOT NULL)');
  const tries = new Map<string, number>();
  let running: Promise<void> | null = null;
  const tests = new Map<number, number[]>();

  function settingsFor(guestId: number): EmailSettings {
    const r = db.prepare('SELECT * FROM email_settings WHERE guest_id = ?').get(guestId) as { address: string | null; on_ready: number; on_declined: number } | undefined;
    if (!r || !r.address) return { address: null, onReady: false, onDeclined: false };
    return { address: r.address, onReady: r.on_ready === 1, onDeclined: r.on_declined === 1 };
  }

  function saveSettings(v: Viewer, s: EmailSettings): EmailSettings {
    const address = s.address?.trim() || null;
    if (address !== null && (!ADDRESS.test(address) || address.length > 200)) throw new GuestError(400, "That doesn't look like an email address.");
    db.prepare('INSERT INTO email_settings (guest_id, address, on_ready, on_declined) VALUES (?, ?, ?, ?) ON CONFLICT(guest_id) DO UPDATE SET address = excluded.address, on_ready = excluded.on_ready, on_declined = excluded.on_declined')
      .run(v.guestId, address, address && s.onReady ? 1 : 0, address && s.onDeclined ? 1 : 0);
    return settingsFor(v.guestId);
  }

  function mailFor(r: GuestRequestRow): { subject: string; text: string; html: string } {
    const link = `${deps.siteUrl.replace(/\/+$/, '')}/requests`;
    if (r.state === 'ready') {
      return {
        subject: `Ready to watch: ${r.title}`,
        text: `${r.title} is ready to watch in Jellyfin.\n\nSee your requests: ${link}\n`,
        html: `<p><strong>${escape(r.title)}</strong> is ready to watch in Jellyfin.</p><p><a href="${escape(link)}">See your requests</a></p>`,
      };
    }
    return {
      subject: `Request declined: ${r.title}`,
      text: `Your request for ${r.title} was declined.${r.reason ? `\nReason: ${r.reason}` : ''}\n\nSee your requests: ${link}\n`,
      html: `<p>Your request for <strong>${escape(r.title)}</strong> was declined.</p>${r.reason ? `<p>Reason: ${escape(r.reason)}</p>` : ''}<p><a href="${escape(link)}">See your requests</a></p>`,
    };
  }

  /** One email per row reaching ready or declined; one round at a time; a failed send is tried on the next rounds, three times at most. */
  function notifyChanges(): Promise<void> {
    if (!running) running = round().finally(() => { running = null; });
    return running;
  }

  async function round(): Promise<void> {
    for (const r of deps.requests.toNotify()) {
      const s = settingsFor(r.guest_id);
      const wanted = s.address && (r.state === 'ready' ? s.onReady : s.onDeclined);
      if (!wanted || !deps.mailer) { deps.requests.markNotified(r.id, r.state); continue; }
      const k = `${r.id}:${r.state}`;
      try {
        await deps.mailer.send({ to: s.address!, ...mailFor(r) });
        deps.requests.markNotified(r.id, r.state);
        tries.delete(k);
      } catch {
        const n = (tries.get(k) ?? 0) + 1;
        tries.set(k, n);
        if (n >= MAX_TRIES) { deps.requests.markNotified(r.id, r.state); tries.delete(k); }
      }
    }
  }

  async function sendTest(v: Viewer): Promise<void> {
    const s = settingsFor(v.guestId);
    if (!s.address) throw new GuestError(400, 'Save an email address first.');
    if (!deps.mailer) throw new GuestError(409, "Email isn't set up on this server.");
    // At most 3 test emails an hour per guest: the sending account's standing matters once the site is public.
    const hour = Date.now() - 3_600_000;
    const recent = (tests.get(v.guestId) ?? []).filter((t) => t > hour);
    if (recent.length >= 3) throw new GuestError(409, "You've sent a few test emails already. Try again in an hour.");
    tests.set(v.guestId, [...recent, Date.now()]);
    try {
      await deps.mailer.send({ to: s.address, subject: 'Brigarr test email', text: 'This is a test email from Brigarr. Ready and declined emails will look like this.\n', html: '<p>This is a test email from Brigarr. Ready and declined emails will look like this.</p>' });
    } catch (e) {
      throw new GuestError(409, e instanceof Error && e.message.includes('allow-list') ? 'In test, Brigarr only emails the owner.' : "The email couldn't be sent. Try again later.");
    }
  }

  return { settings: (v: Viewer) => settingsFor(v.guestId), saveSettings, notifyChanges, sendTest };
}

export type Notifier = ReturnType<typeof createNotifier>;
