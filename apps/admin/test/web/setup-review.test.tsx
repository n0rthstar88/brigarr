import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/web/api', () => ({
  getRun: vi.fn(), getRuns: vi.fn(async () => ({ runs: [] })), ConflictError: class extends Error {},
  getSettingsAccounts: vi.fn(), addAdminAccount: vi.fn(), totpStartSelf: vi.fn(), totpConfirmSelf: vi.fn(), saveOidc: vi.fn(),
}));
import * as api from '../../src/web/api';
import { StepReview, type ReviewSection } from '../../src/web/pages/setup/StepReview';
import { SignInTab } from '../../src/web/pages/settings/SignIn';

afterEach(() => { cleanup(); vi.clearAllMocks(); });

const plan = (n: number) => ({ kind: 'folders' as const, manualSteps: [], notes: [], fingerprint: 'f'.repeat(64), changes: Array.from({ length: n }, (_, i) => ({ id: `c${i}`, target: 'sonarr' as const, action: 'add-root' as const, summary: `Change ${i}`, detail: {}, blockedBy: null })) });
const sections = (): ReviewSection[] => [
  { kind: 'folders', title: 'Folders & drives', load: vi.fn(async () => plan(2)), apply: vi.fn() },
  { kind: 'quality', title: 'Quality', load: vi.fn(async () => ({ ...plan(1), kind: 'quality' as const })), apply: vi.fn() },
  { kind: 'tags', title: 'Labels', load: vi.fn(async () => ({ ...plan(0), kind: 'tags' as const })), apply: vi.fn() },
];

describe('step 10: one list at a time (audit F11)', () => {
  it('while one list applies, the others wait (the server refuses a second run anyway)', async () => {
    let finish: (r: unknown) => void = () => {};
    vi.mocked(api.getRun).mockImplementation(() => new Promise((r) => { finish = r; }) as never);
    const s = sections();
    s[0]!.apply = vi.fn(async () => ({ id: 7, kind: 'folders', status: 'running', backups: [], done: [], skipped: [], failed: null }) as never);
    render(<StepReview mode="bundled" stage="all" ceiling="all" sections={s} setStage={vi.fn()} finish={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Apply 2 changes' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, apply' }));
    expect(await screen.findByText('Waits for the list above to finish.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Apply 1 change' }) as HTMLButtonElement).disabled).toBe(true);
    void finish;
  });
});

describe('step 10: review & apply', () => {
  it('existing install at stage off: explains the stages and offers "Turn on stage setup"', async () => {
    const setStage = vi.fn(async () => ({ ok: true as const, restarting: true }));
    render(<StepReview mode="existing" stage="off" ceiling="moves" sections={sections()} setStage={setStage} finish={vi.fn()} />);
    expect(screen.getByText(/Brigarr changes your apps in steps/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Turn on stage setup' }));
    await waitFor(() => expect(setStage).toHaveBeenCalledWith('setup'));
    expect(await screen.findByText(/Brigarr is restarting/)).toBeTruthy();
  });

  it('at stage setup: each preview shows in order with its own Apply; Finish ends setup', async () => {
    const finish = vi.fn(async () => {});
    render(<StepReview mode="existing" stage="setup" ceiling="moves" sections={sections()} setStage={vi.fn()} finish={finish} />);
    expect(await screen.findByRole('heading', { name: 'Folders & drives' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Apply 2 changes' })).toBeTruthy();
    expect(await screen.findByRole('heading', { name: 'Quality' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Apply 1 change' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Finish setup' }));
    await waitFor(() => expect(finish).toHaveBeenCalled());
  });

  it('fresh install: says so', async () => {
    render(<StepReview mode="bundled" stage="all" ceiling="all" sections={sections()} setStage={vi.fn()} finish={vi.fn()} />);
    expect(screen.getByText(/fresh install, so there’s nothing of yours to lose/)).toBeTruthy();
  });
});

describe('Settings → Sign-in tab', () => {
  it('adds an admin (password rules as the owner step) and lists both', async () => {
    vi.mocked(api.getSettingsAccounts).mockResolvedValueOnce({ accounts: [{ id: 1, username: 'owner', role: 'owner', totp: false }], you: 1, oidc: null })
      .mockResolvedValueOnce({ accounts: [{ id: 1, username: 'owner', role: 'owner', totp: false }, { id: 2, username: 'second', role: 'admin', totp: false }], you: 1, oidc: null });
    vi.mocked(api.addAdminAccount).mockResolvedValue({ id: 2, username: 'second', role: 'admin', totp: false });
    render(<SignInTab />);
    expect(await screen.findByText('owner')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('New admin name'), { target: { value: 'second' } });
    fireEvent.change(screen.getByLabelText('Their password'), { target: { value: 'short' } });
    expect((screen.getByRole('button', { name: 'Add admin' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Their password'), { target: { value: 'another long pw' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add admin' }));
    expect(await screen.findByText('second')).toBeTruthy();
  });

  it('turning the authenticator on shows the QR and recovery codes once', async () => {
    vi.mocked(api.getSettingsAccounts).mockResolvedValue({ accounts: [{ id: 1, username: 'owner', role: 'owner', totp: false }], you: 1, oidc: null });
    vi.mocked(api.totpStartSelf).mockResolvedValue({ token: 't', otpauth: 'otpauth://totp/Brigarr:owner?secret=ABC' });
    vi.mocked(api.totpConfirmSelf).mockResolvedValue({ recovery: ['r1abcdefgh', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8'] });
    render(<SignInTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Turn on an authenticator app' }));
    expect(await screen.findByRole('img', { name: 'QR code for your authenticator app' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Code from the app'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Turn it on' }));
    expect(await screen.findByText('r1abcdefgh')).toBeTruthy();
    expect(screen.getByText(/shown once/)).toBeTruthy();
  });

  it('OIDC save shows the provider’s problem when it can’t be reached', async () => {
    vi.mocked(api.getSettingsAccounts).mockResolvedValue({ accounts: [], you: null, oidc: null });
    vi.mocked(api.saveOidc).mockRejectedValue(new Error('Couldn’t reach the sign-on provider at that address (its /.well-known/openid-configuration).'));
    render(<SignInTab />);
    for (const [label, v] of [['Issuer address', 'https://sso.example/'], ['Client ID', 'b'], ['Client secret', 's'], ['Redirect address', 'https://192.0.2.5:8790/auth/callback']]) {
      fireEvent.change(await screen.findByLabelText(label!), { target: { value: v } });
    }
    fireEvent.click(screen.getByRole('button', { name: 'Test and save' }));
    expect(await screen.findByText(/Couldn’t reach the sign-on provider/)).toBeTruthy();
  });
});
