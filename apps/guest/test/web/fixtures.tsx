import { vi } from 'vitest';

/** Stub fetch: "METHOD url" → [status, body]. */
export function mockFetch(routes: Record<string, (init?: RequestInit) => [number, unknown]>) {
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${url}`;
    const hit = Object.entries(routes).find(([k]) => k === key);
    if (!hit) throw new Error(`unmocked fetch ${key}`);
    const [status, body] = hit[1](init);
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}

export const bodies = (m: ReturnType<typeof mockFetch>, url: string) =>
  m.mock.calls.filter(([u, i]) => u === url && i?.method === 'POST').map((c) => JSON.parse(((c[1] as RequestInit).body as string) || '{}'));

export const viewer = { guestId: 1, jellyfinId: 'u', name: 'Emily', role: 'member' as const, kidsProfile: false };
