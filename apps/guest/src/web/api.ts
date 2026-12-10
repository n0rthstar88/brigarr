import type { GuestRequest, GuestRequestBody, MediaKind, PersonDetails, Row, Seasons, SessionInfo, TitleCard, TitleDetails, GuestProgress } from '@brigarr/contracts';

/** An answer the server gave in plain words (401/403/409/429/503...). */
export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { credentials: 'same-origin', ...init });
  } catch {
    throw new ApiError("Can't reach Brigarr. Check your connection.", 0);
  }
  const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
  if (!res.ok) throw new ApiError(typeof body?.error === 'string' ? body.error : 'Something went wrong.', res.status);
  return body as T;
}

/** Actions carry X-Brigarr (the server refuses them without it). */
const action = <T>(url: string, body: unknown = {}): Promise<T> =>
  call<T>(url, { method: 'POST', headers: { 'X-Brigarr': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export const getSession = () => call<SessionInfo>('/api/session');
export const signIn = (username: string, password: string) => action<SessionInfo>('/api/signin', { username, password });
export const signOut = () => action<{ ok: true }>('/api/signout');
export const signOutEverywhere = () => action<{ ok: true }>('/api/signout-everywhere');
export const setPin = (pin: string) => action<{ ok: true }>('/api/pin', { pin });
export const kidsOn = () => action<{ ok: true }>('/api/kids-profile/on');
export const kidsOff = (pin: string) => action<{ ok: true }>('/api/kids-profile/off', { pin });
export const resetPin = (password: string) => action<{ ok: true }>('/api/pin/reset', { password });
export const getHome = () => call<{ rows: Row[] }>('/api/home');
export const search = (q: string) => call<{ results: TitleCard[] }>(`/api/search?q=${encodeURIComponent(q)}`);
export const getTitle = (kind: MediaKind, id: number) => call<TitleDetails>(`/api/title/${kind}/${id}`);
export const getPerson = (id: number) => call<PersonDetails>(`/api/person/${id}`);
export const getProgress = (kind: MediaKind, id: number) => call<{ progress: GuestProgress | null }>(`/api/title/${kind}/${id}/progress`);

export interface Approval { adminId: number; kind: MediaKind; tmdbId: number; title: string; seasons: Seasons | null; requester: string; state: string }
export const getMyRequests = () => call<{ requests: GuestRequest[] }>('/api/requests');
export const sendRequest = (b: GuestRequestBody) => action<GuestRequest>('/api/requests', b);
export const getApprovals = () => call<{ approvals: Approval[] }>('/api/approvals');
export const decideApproval = (id: number, b: { approve: boolean; reason?: string }) => action<{ ok: true }>(`/api/approvals/${id}`, b);

export interface EmailSettings { address: string | null; onReady: boolean; onDeclined: boolean }
export const getEmail = () => call<EmailSettings>('/api/email');
export const saveEmail = (s: EmailSettings) => call<EmailSettings>('/api/email', { method: 'PUT', headers: { 'X-Brigarr': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(s) });
export const testEmail = () => action<{ ok: true }>('/api/email/test');
// Phase 8c: color theme (the guest's own, else the site default)
export interface ThemeChoice { theme: string; mine: boolean }
export const getTheme = () => call<ThemeChoice>('/api/theme');
export interface SigninLook { title: string; subtitle: string; notice: string; disclaimer: string }
export const getSigninLook = () => call<SigninLook>('/api/signin-look');
export const saveTheme = (theme: string | null) => call<ThemeChoice>('/api/me/theme', { method: 'PUT', headers: { 'X-Brigarr': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ theme }) });
// 6d: joining by invite
export const joinCheck = (code: string) => action<{ ok: true; kind: 'regular' | 'kid' } | { ok: false; error: string }>('/api/join/check', { code });
export const join = (code: string, username: string, password: string) => action<SessionInfo & { firstRun: true }>('/api/join', { code, username, password });
export interface Guide { ownerName: string; houseRules: string; kind: 'regular' | 'kid'; jellyfinUrl: string; siteUrl: string; username: string }
export const getGuide = () => call<Guide>('/api/guide');
