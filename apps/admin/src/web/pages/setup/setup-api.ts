import { noteRestart } from '../../components/Restarting';
import type { AppInput, AppTest, SetupApp } from './StepApps';

/** Calls for the bootstrap (setup) server and the full app's wizard routes. Every action carries X-Brigarr. */

async function req<T>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, body === undefined
    ? { credentials: 'same-origin' }
    : { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Brigarr': '1' }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(typeof data.error === 'string' ? data.error : `Brigarr answered ${res.status}.`);
  return data;
}

export interface BootStatus { owner: boolean; mode: 'bundled' | 'existing'; saved: SetupApp[] }

export const setupApi = {
  session: (code: string) => req<{ ok: true }>('/api/setup/session', { code }),
  status: () => req<BootStatus>('/api/setup/status'),
  createOwner: async (username: string, password: string) => {
    try { await req('/api/setup/owner', { username, password }); return { ok: true as const }; } catch (e) { return { ok: false as const, error: e instanceof Error ? e.message : 'Could not make the account.' }; }
  },
  totpStart: () => req<{ otpauth: string }>('/api/setup/totp/start', {}),
  totpConfirm: (code: string) => req<{ recovery: string[] }>('/api/setup/totp/confirm', { code }),
  testApp: (app: SetupApp, input: AppInput) => req<AppTest>('/api/setup/apps/test', { app, input }),
  saveApps: async (apps: Partial<Record<SetupApp, AppInput>>) => { await req('/api/setup/apps/save', { apps }); },
  restart: () => req<{ restarting: true }>('/api/setup/restart', {}),
};

export interface GuestDefaults { guestSiteUrl: string; publicJellyfinUrl: string; invites: 'off' | 'on' }
export interface WizardStatus { mode: 'bundled' | 'existing'; saved: SetupApp[]; finished: boolean; stage: 'off' | 'setup' | 'moves' | 'all'; ceiling: 'off' | 'setup' | 'moves' | 'all'; guestDefaults?: GuestDefaults | null; steps: { id: import('./copy').StepId; state: 'todo' | 'done' | 'skipped'; required: boolean; blockedBy: string | null }[] }

/** The full app's wizard routes (signed in). */
export const wizardApi = {
  status: () => req<WizardStatus>('/api/wizard/status'),
  testApp: (app: SetupApp, input: AppInput) => req<AppTest>('/api/wizard/apps/test', { app, input }),
  saveApps: async (apps: Partial<Record<SetupApp, AppInput>>) => { noteRestart(await req('/api/wizard/apps/save', { apps })); },
  check: (id: 'provider' | 'indexers') => req<{ ok: boolean; message: string }>(`/api/wizard/check/${id}`, {}),
  step: async (id: 'drives' | 'quality' | 'people' | 'guest' | 'extras', values: unknown) => noteRestart(await req<{ ok: true; warning?: string; restarting?: boolean }>(`/api/wizard/step/${id}`, values)),
  checkDrives: (drives: string[]) => req<{ results: { app: string; drive: string; ok: boolean; fix: string | null }[] }>('/api/wizard/drives/check', { drives }),
  testDiscord: (webhookUrl: string) => req<{ ok: true } | { ok: false; message: string }>('/api/wizard/discord/test', { webhookUrl }),
  skip: (id: string) => req<{ ok: true }>(`/api/wizard/skip/${id}`, {}),
  finish: async () => noteRestart(await req<{ ok: true; restarting?: boolean }>('/api/wizard/finish', {})),
  stage: (stage: 'setup' | 'moves' | 'all') => req<{ ok: true; restarting: true }>('/api/wizard/stage', { stage }),
};
