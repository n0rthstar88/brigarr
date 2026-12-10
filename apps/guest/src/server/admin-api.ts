import { GuestProgress, type ChangesAnswer, type GuideInfo, type InviteKind, type JoinBody, type NewRequest, type NewRequestAnswer, type TrafficSnapshot } from '@brigarr/contracts';
import type { JoinAdmin } from './join';
import type { AdminApi } from './requests';

/** The admin piece's internal API (own port and network, shared token). The guest piece's only route to the admin. */
export function createAdminApi(o: { url: string; token: string; fetchImpl?: typeof fetch }): AdminApi & JoinAdmin & { guide(kind: InviteKind): Promise<GuideInfo>; traffic(s: TrafficSnapshot): Promise<void>; look(): Promise<{ defaultTheme: string; signin?: { title: string; subtitle: string; notice: string } }>; guestSettings(): Promise<{ ready: boolean; env: Record<string, string> }>; progress(kind: 'movie' | 'show', tmdbId: number): Promise<GuestProgress | null> } {
  const base = o.url.replace(/\/+$/, '');
  async function call<T>(path: string, init?: { method: 'POST'; body: unknown }, timeoutMs = 30_000): Promise<T> {
    let res: Response;
    try {
      res = await (o.fetchImpl ?? fetch)(`${base}${path}`, {
        method: init?.method ?? 'GET', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
        headers: { authorization: `Bearer ${o.token}`, ...(init ? { 'content-type': 'application/json' } : {}) },
        ...(init ? { body: JSON.stringify(init.body) } : {}),
      });
    } catch {
      throw new Error("Brigarr's admin isn't answering right now.");
    }
    const body = (res.status === 204 ? null : await res.json().catch(() => null)) as { error?: unknown } | null;
    if (!res.ok) throw Object.assign(new Error(typeof body?.error === 'string' && res.status < 500 ? body.error : "Brigarr's admin isn't answering right now."), { status: res.status });
    return body as T;
  }
  return {
    create: (b: NewRequest) => call<NewRequestAnswer>('/internal/requests', { method: 'POST', body: b }),
    decide: (id, b) => call(`/internal/requests/${id}/decide`, { method: 'POST', body: b }),
    changes: (since) => call<ChangesAnswer>(`/internal/requests/changes?since=${since}`),
    // 6d: the code travels in the body, never in a URL (URLs get logged).
    inviteCheck: (code: string) => call<{ ok: true; kind: InviteKind } | { ok: false }>('/internal/invites/check', { method: 'POST', body: { code } }),
    inviteAccept: (b: JoinBody) => call<{ ok: true; username: string }>('/internal/invites/accept', { method: 'POST', body: b }),
    guide: (kind: InviteKind) => call<GuideInfo>(`/internal/guide?kind=${kind}`),
    // Phase 7c: the per-minute counters for Checkmk (through the admin's status page).
    traffic: async (s: TrafficSnapshot) => { await call<null>('/internal/traffic', { method: 'POST', body: s }); },
    // Phase 8c: the admin's default theme (the guest site's default too).
    look: () => call<{ defaultTheme: string; signin?: { title: string; subtitle: string; notice: string } }>('/internal/look', undefined, 3_000), // polish #5: a page waits at most 3 s
    // Setup wizard: the guest's settings from the admin's store.
    guestSettings: () => call<{ ready: boolean; env: Record<string, string> }>('/internal/guest-settings', undefined, 10_000),
    // What a guest may see of a title on the server; checked against the contract (never more than plain states).
    progress: async (kind: 'movie' | 'show', tmdbId: number) => {
      const body = await call<{ progress: unknown }>(`/internal/progress?kind=${kind}&tmdbId=${tmdbId}`, undefined, 10_000);
      return body.progress === null ? null : GuestProgress.parse(body.progress);
    },
  };
}
