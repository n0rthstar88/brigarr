import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SetupLayout, StepShell, type SetupStep } from '../../src/web/pages/setup/Setup';
import { StepApps, type AppsApi } from '../../src/web/pages/setup/StepApps';
import { StepOwner, type OwnerApi } from '../../src/web/pages/setup/StepOwner';

afterEach(cleanup);

const steps: SetupStep[] = [
  { id: 'owner', state: 'done', required: true, blockedBy: null },
  { id: 'apps', state: 'todo', required: true, blockedBy: null },
  { id: 'provider', state: 'todo', required: false, blockedBy: null },
  { id: 'indexers', state: 'todo', required: false, blockedBy: null },
  { id: 'drives', state: 'todo', required: true, blockedBy: null },
  { id: 'quality', state: 'todo', required: false, blockedBy: null },
  { id: 'people', state: 'todo', required: false, blockedBy: null },
  { id: 'guest', state: 'todo', required: false, blockedBy: null },
  { id: 'extras', state: 'skipped', required: false, blockedBy: null },
  { id: 'review', state: 'todo', required: false, blockedBy: 'Finish Drives & folders first.' },
];

describe('setup wizard: layout B', () => {
  it('checklist shows ✓ / – / number per step and highlights the current one', () => {
    const onPick = vi.fn();
    render(<SetupLayout steps={steps} current="apps" onPick={onPick}><p>body</p></SetupLayout>);
    const list = screen.getByRole('navigation', { name: 'Setup steps' });
    const items = within(list).getAllByRole('button');
    expect(items.map((b) => b.textContent)).toEqual([
      '✓Owner account', '2Your apps', '3Usenet provider', '4Indexers', '5Drives & folders', '6Quality', '7People', '8Guest site', '–Extras (optional)', '10Review & apply',
    ]);
    expect(within(list).getByRole('button', { name: /Your apps/ }).getAttribute('aria-current')).toBe('step');
    fireEvent.click(within(list).getByRole('button', { name: /Quality/ }));
    expect(onPick).toHaveBeenCalledWith('quality');
  });

  it('Continue is disabled with its reason line under it', () => {
    render(<StepShell title="Your apps" lede="x" canContinue={false} reason="Turns on when every app has a ✓." continueLabel="Continue" onContinue={() => {}}><p /></StepShell>);
    expect((screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Turns on when every app has a ✓.')).toBeTruthy();
  });
});

function ownerApi(over: Partial<OwnerApi> = {}): OwnerApi {
  return {
    createOwner: vi.fn(async () => ({ ok: true as const })),
    totpStart: vi.fn(async () => ({ otpauth: 'otpauth://totp/Brigarr:owner?secret=ABC&issuer=Brigarr' })),
    totpConfirm: vi.fn(async () => ({ recovery: ['aaaa1111bb', 'cccc2222dd', 'e', 'f', 'g', 'h', 'i', 'j'] })),
    ...over,
  };
}

describe('step 1: owner', () => {
  it('a password under 10 characters keeps Create disabled and says why', () => {
    render(<StepOwner api={ownerApi()} onDone={() => {}} />);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'owner' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'short' } });
    fireEvent.change(screen.getByLabelText('Password again'), { target: { value: 'short' } });
    expect((screen.getByRole('button', { name: 'Create the owner account' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('The password needs at least 10 characters.')).toBeTruthy();
  });

  it('authenticator setup shows the QR and the recovery codes once', async () => {
    const api = ownerApi();
    const onDone = vi.fn();
    render(<StepOwner api={api} onDone={onDone} />);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'owner' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'correct horse battery' } });
    fireEvent.change(screen.getByLabelText('Password again'), { target: { value: 'correct horse battery' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create the owner account' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add an authenticator app' }));
    expect(await screen.findByRole('img', { name: 'QR code for your authenticator app' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Code from the app'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Turn it on' }));
    expect(await screen.findByText('aaaa1111bb')).toBeTruthy();
    expect(screen.getByText(/shown once/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'I saved them, continue' }));
    expect(onDone).toHaveBeenCalledWith({ username: 'owner', password: 'correct horse battery' });
  });
});

function appsApi(over: Partial<AppsApi> = {}): AppsApi {
  return { testApp: vi.fn(async () => ({ ok: true as const, version: '4.0.17' })), saveApps: vi.fn(async () => {}), ...over };
}

describe('step 2: your apps', () => {
  it('bundled: each app shows ✓ with its version after its test', async () => {
    render(<StepApps api={appsApi()} mode="bundled" owner={{ username: 'owner', password: 'correct horse battery' }} onDone={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Test all' }));
    await waitFor(() => expect(screen.getAllByText(/✓/).length).toBeGreaterThanOrEqual(5));
    expect(screen.getAllByText('v4.0.17').length).toBeGreaterThan(0);
    expect((screen.getByRole('button', { name: 'Save and continue' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('existing: a failed test shows the reason and where to find the key', async () => {
    const api = appsApi({ testApp: vi.fn(async (app: string) => (app === 'prowlarr' ? { ok: false as const, message: 'Paste Prowlarr’s API key.', hint: 'Find it in Prowlarr → Settings → General.' } : { ok: true as const, version: '1' })) });
    render(<StepApps api={api} mode="existing" onDone={() => {}} />);
    const row = screen.getByRole('group', { name: 'Prowlarr' });
    fireEvent.change(within(row).getByLabelText('Address'), { target: { value: 'http://192.0.2.10:9696' } });
    fireEvent.click(within(row).getByRole('button', { name: 'Test' }));
    expect(await within(row).findByText('Paste Prowlarr’s API key.')).toBeTruthy();
    expect(within(row).getByText('Find it in Prowlarr → Settings → General.')).toBeTruthy();
  });

  it('Save stays off until Sonarr, Radarr, SABnzbd and Jellyfin pass, and says so', () => {
    render(<StepApps api={appsApi()} mode="existing" onDone={() => {}} />);
    expect((screen.getByRole('button', { name: 'Save and continue' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Turns on when Sonarr, Radarr, SABnzbd and Jellyfin each have a ✓.')).toBeTruthy();
  });

  it('bundled Jellyfin: the same-password tickbox off shows a second password field', () => {
    render(<StepApps api={appsApi()} mode="bundled" owner={{ username: 'owner', password: 'correct horse battery' }} onDone={() => {}} />);
    const jf = screen.getByRole('group', { name: 'Jellyfin' });
    expect(within(jf).queryByLabelText('Jellyfin password')).toBeNull();
    fireEvent.click(within(jf).getByLabelText('Use my Brigarr password for Jellyfin too'));
    expect(within(jf).getByLabelText('Jellyfin password')).toBeTruthy();
  });

  it('saving sends each app with the Jellyfin login, never a key it did not get', async () => {
    const api = appsApi();
    const onDone = vi.fn();
    render(<StepApps api={api} mode="bundled" owner={{ username: 'owner', password: 'correct horse battery' }} onDone={onDone} />);
    fireEvent.click(screen.getByRole('button', { name: 'Test all' }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Save and continue' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Save and continue' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    const sent = vi.mocked(api.saveApps).mock.calls[0]![0];
    expect(sent.jellyfin).toEqual({ url: 'http://jellyfin:8096', username: 'owner', password: 'correct horse battery' });
    expect(sent.sonarr).toEqual({ url: 'http://sonarr:8989' });
  });
});

import { BootstrapSetup } from '../../src/web/pages/setup/BootstrapSetup';

describe('bootstrap setup page', () => {
  it('opens the setup session with the link code, hides the code from the address bar, shows step 1', async () => {
    window.history.replaceState(null, '', '/setup?code=abc123');
    const calls: string[] = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url === '/api/setup/session') return new Response(JSON.stringify({ ok: true }), { status: 200 });
      if (url === '/api/setup/status') return new Response(JSON.stringify({ owner: false, mode: 'bundled', saved: [] }), { status: 200 });
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<BootstrapSetup />);
    expect(await screen.findByRole('region', { name: 'Owner account' })).toBeTruthy();
    expect(calls[0]).toBe('POST /api/setup/session');
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]!.body))).toEqual({ code: 'abc123' });
    expect(window.location.search).toBe('');
    vi.unstubAllGlobals();
  });

  it('a used link says so and how to get a new one', async () => {
    window.history.replaceState(null, '', '/setup?code=used');
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url === '/api/setup/session'
      ? new Response(JSON.stringify({ error: 'That setup link has been used or has expired. Print a new one with brigarr-install --setup-link.' }), { status: 401 })
      : new Response(JSON.stringify({ error: 'Open the setup link again.' }), { status: 401 }))));
    render(<BootstrapSetup />);
    expect(await screen.findByText(/brigarr-install --setup-link/)).toBeTruthy();
    vi.unstubAllGlobals();
  });
});

import { WizardGate } from '../../src/web/pages/setup/WizardPage';

describe('full app: the wizard until it is finished', () => {
  const status = (finished: boolean) => ({ mode: 'existing', saved: ['sonarr', 'radarr', 'sabnzbd', 'jellyfin'], finished, steps: steps.map((s) => (s.id === 'apps' ? { ...s, state: 'done' } : s)) });

  it('not finished: the wizard shows (on the first step not done) with a way to skip for now', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(status(false)), { status: 200 })));
    render(<WizardGate><p>the app</p></WizardGate>);
    expect(await screen.findByRole('navigation', { name: 'Setup steps' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Usenet provider/ }).getAttribute('aria-current')).toBe('step');
    fireEvent.click(screen.getByRole('button', { name: 'Skip setup for now' }));
    expect(screen.getByText('the app')).toBeTruthy();
    vi.unstubAllGlobals();
    sessionStorage.clear();
  });

  it('finished, or no wizard on this install: the app shows straight away', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(status(true)), { status: 200 })));
    render(<WizardGate><p>the app</p></WizardGate>);
    expect(await screen.findByText('the app')).toBeTruthy();
    cleanup();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'off' }), { status: 503 })));
    render(<WizardGate><p>the app</p></WizardGate>);
    expect(await screen.findByText('the app')).toBeTruthy();
    vi.unstubAllGlobals();
  });
});

describe('editing apps later (Settings → Connections → Edit)', () => {
  it('#/setup/apps opens the wizard on the apps step even when setup is finished', async () => {
    window.history.replaceState(null, '', '/#/setup/apps');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ mode: 'existing', saved: [], finished: true, stage: 'all', ceiling: 'all', steps }), { status: 200 })));
    render(<WizardGate><p>the app</p></WizardGate>);
    expect(await screen.findByRole('navigation', { name: 'Setup steps' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Your apps/ }).getAttribute('aria-current')).toBe('step');
    vi.unstubAllGlobals();
    window.history.replaceState(null, '', '/');
  });
});
