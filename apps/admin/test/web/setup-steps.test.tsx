import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StepDrives } from '../../src/web/pages/setup/StepDrives';
import { StepExtras } from '../../src/web/pages/setup/StepExtras';
import { StepGuest } from '../../src/web/pages/setup/StepGuest';
import { StepCheck } from '../../src/web/pages/setup/StepCheck';
import { StepPeople } from '../../src/web/pages/setup/StepPeople';

afterEach(cleanup);

describe('step 5: drives & folders', () => {
  it('Continue stays off while any fix is shown, with the exact line to add', async () => {
    const api = {
      checkDrives: vi.fn(async () => ({ results: [
        { app: 'sonarr', drive: 'data', ok: true, fix: null },
        { app: 'radarr', drive: 'data', ok: false, fix: 'Radarr can’t see /data/Media-Server. Add this under radarr’s volumes: in its compose file, then restart it:\n  - /path/to/your/media:/data' },
      ] })),
      step: vi.fn(async () => ({ ok: true as const })),
    };
    render(<StepDrives api={api} onDone={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Check the folders' }));
    expect(await screen.findByText(/Radarr can’t see \/data\/Media-Server/)).toBeTruthy();
    expect(screen.getByText(/- \/path\/to\/your\/media:\/data/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save drives' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Turns on when every app sees every drive.')).toBeTruthy();
  });

  it('all seen: saves the drives and the default', async () => {
    const api = { checkDrives: vi.fn(async () => ({ results: [{ app: 'sonarr', drive: 'data', ok: true, fix: null }] })), step: vi.fn(async () => ({ ok: true as const })) };
    const onDone = vi.fn();
    render(<StepDrives api={api} onDone={onDone} />);
    fireEvent.click(screen.getByRole('button', { name: 'Check the folders' }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Save drives' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Save drives' }));
    await waitFor(() => expect(api.step).toHaveBeenCalledWith('drives', { drives: ['data'], defaultDrive: 'data' }));
    expect(onDone).toHaveBeenCalled();
  });
});

describe('steps 3–4: provider and indexers checks', () => {
  it('indexers step can be skipped, and says what that means', async () => {
    const onSkip = vi.fn();
    render(<StepCheck which="indexers" api={{ check: vi.fn(async () => ({ ok: false, message: 'Prowlarr has no indexers yet.' })) }} onDone={() => {}} onSkip={onSkip} />);
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByText('Prowlarr has no indexers yet.')).toBeTruthy();
    expect(screen.getByText('Skipping means downloads won’t find anything until you add one.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Skip for now' }));
    expect(onSkip).toHaveBeenCalled();
  });
});

describe('step 7: people', () => {
  it('lists the Jellyfin admins for "which one is you?" and saves the choice', async () => {
    const api = {
      users: vi.fn(async () => ({ users: [
        { id: 'a'.repeat(32), name: 'Owner', isAdmin: true, isDisabled: false, isHidden: false, allLibraries: true, libraries: [], maxParentalRating: null, lastActivity: null },
        { id: 'b'.repeat(32), name: 'Kid', isAdmin: false, isDisabled: false, isHidden: false, allLibraries: false, libraries: ['Kids Movies'], maxParentalRating: null, lastActivity: null },
      ] })),
      step: vi.fn(async () => ({ ok: true as const })),
    };
    render(<StepPeople api={api} onDone={() => {}} />);
    const owner = await screen.findByLabelText('Owner');
    expect(screen.queryByLabelText('Kid')).toBeNull(); // only admins can be the owner
    fireEvent.click(owner);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.step).toHaveBeenCalledWith('people', { ownerJellyfinId: 'a'.repeat(32) }));
  });
});

describe('step 8: guest site', () => {
  it('without a TMDB token it says the guest site stays closed, and how to get one', async () => {
    const api = { step: vi.fn(async () => ({ ok: true as const, warning: 'The guest site stays closed until a TMDB token is saved.' })) };
    render(<StepGuest api={api} onDone={() => {}} />);
    expect(screen.getByText(/themoviedb\.org/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Guest site address'), { target: { value: 'https://media.example' } });
    fireEvent.change(screen.getByLabelText('Jellyfin address for guests'), { target: { value: 'https://watch.example' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('The guest site stays closed until a TMDB token is saved.')).toBeTruthy();
    expect(api.step).toHaveBeenCalledWith('guest', { guestSiteUrl: 'https://media.example', publicJellyfinUrl: 'https://watch.example', invites: 'off' });
  });
});

describe('step 8: guest site defaults (audit F4)', () => {
  it('a bundled install arrives filled in (this server, both ports) with invites ticked; Save sends them', async () => {
    const api = { step: vi.fn(async () => ({ ok: true as const })) };
    const defaults = { guestSiteUrl: 'https://192.0.2.7:8792', publicJellyfinUrl: 'http://192.0.2.7:8096', invites: 'on' as const };
    render(<StepGuest api={api} defaults={defaults} onDone={() => {}} />);
    expect((screen.getByLabelText('Guest site address') as HTMLInputElement).value).toBe('https://192.0.2.7:8792');
    expect((screen.getByLabelText('Jellyfin address for guests') as HTMLInputElement).value).toBe('http://192.0.2.7:8096');
    expect((screen.getByLabelText('Invites make Jellyfin accounts for new people') as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.step).toHaveBeenCalledWith('guest', { ...defaults }));
  });
});

describe('step 9: extras', () => {
  it('every item is optional; a Discord webhook must pass its test before Save', async () => {
    const api = { testDiscord: vi.fn(async () => ({ ok: true as const })), step: vi.fn(async () => ({ ok: true as const })) };
    render(<StepExtras api={api} onDone={() => {}} onSkip={() => {}} />);
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false); // nothing typed = fine
    fireEvent.change(screen.getByLabelText('Discord webhook address'), { target: { value: 'https://discord.com/api/webhooks/1/abc' } });
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Send a test message first.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send a test message' }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.step).toHaveBeenCalledWith('extras', { discordWebhookUrl: 'https://discord.com/api/webhooks/1/abc' }));
  });
});
