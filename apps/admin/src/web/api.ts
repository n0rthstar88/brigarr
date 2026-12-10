import type {
  BuildInfo,
  ImportAllResult,
  AlertKind, DiscordStatus,
  ApplyBody, ApplyRun, BrigarrFormat, ChangePlan, Drive, Layout, PlanKind,
  ChangeLogEntry, Classification, ClassificationReport, JellyfinUserAudit, LibraryPage, LibraryQuery, SourceStatus, TargetSection,
  MoveBatch, MovePlan, MoveRequest, WatchHistoryCount, LockState, HeldDecisionBody, HeldJob,
  ImportTarget, Release, ReleaseTarget, SearchHit, StuckItem,
  CommandState, MonitorBody, MovieDetails, ShowDetails, DeleteShowBody, RenameItem, SeriesHistoryEvent, ShowEdit, ShowEditView, ShowHistoryEvent, ShowSearchBody,
  DeletePreview, DeleteRequest, FixId, FixPreview, FixRequest, Problem, ProblemRun,
  AdminRequest, PersonSettings,
  InviteKind, InvitesAnswer, NewInviteAnswer,
  UpdateJob, UpdatesView,
  Indexer, IndexerDefinition, IndexerHealth, IndexerInput, ServerInput, SettingsEdit, SettingsTestResult, UsenetServer,
} from '@brigarr/contracts';
import { LockHolder } from '@brigarr/contracts';

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: 'same-origin', ...init });
  return handle<T>(res);
}

/** Actions carry the X-Brigarr header (the server refuses them without it) and a JSON body. */
function action<T>(url: string, method: 'POST' | 'PUT' | 'DELETE', body: unknown = {}): Promise<T> {
  return call<T>(url, {
    method,
    headers: { 'X-Brigarr': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/** The server answered 409: the plan changed or another change is running (then `running` says which). */
export class ConflictError extends Error {
  constructor(message: string, readonly running: LockHolder | null = null) {
    super(message);
  }
}

async function handle<T>(res: Response): Promise<T> {
  if (res.status === 401) {
    location.assign('/auth/login');
    throw new Error('signed out');
  }
  if (res.status === 400) {
    // 400 messages are our own words (e.g. "section doesn't fit a movie"), safe to show.
    const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
    throw new Error(typeof body?.error === 'string' ? body.error : 'request refused');
  }
  if (res.status === 409) {
    // 409 messages are our own words ("Things changed since the preview..."), safe to show.
    const body = (await res.json().catch(() => null)) as { error?: unknown; running?: unknown } | null;
    const running = LockHolder.safeParse(body?.running);
    throw new ConflictError(typeof body?.error === 'string' ? body.error : 'Another change is in the way.', running.success ? running.data : null);
  }
  if (res.status === 502) {
    // 502 is ours: an app Brigarr reads could not be reached ("Prowlarr: unreachable"); never carries a key.
    const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
    throw new Error(typeof body?.error === 'string' ? body.error : 'request failed (502)');
  }
  if (!res.ok) throw new Error(`request failed (${res.status})`);
  return (await res.json()) as T;
}

export function getLibrary(q: Partial<LibraryQuery>): Promise<LibraryPage> {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== '') params.set(k, String(v));
  return call<LibraryPage>(`/api/library?${params}`);
}

export function refreshLibrary(): Promise<{ sources: SourceStatus[] }> {
  return action('/api/library/refresh', 'POST');
}

export function getJellyfinUsers(): Promise<{ users: JellyfinUserAudit[]; error?: string }> {
  return call('/api/jellyfin/users');
}

export async function signOut(): Promise<void> {
  await action('/auth/logout', 'POST');
  location.assign('/auth/signed-out');
}

export function getReport(): Promise<ClassificationReport> {
  return call('/api/classification/report');
}

export function runClassification(): Promise<ClassificationReport> {
  return action('/api/classification/run', 'POST');
}

export async function pinTitle(key: string, section: TargetSection): Promise<Classification> {
  return (await action<{ classification: Classification }>('/api/pins', 'POST', { key, section })).classification;
}

export async function unpinTitle(key: string): Promise<Classification> {
  return (await action<{ classification: Classification }>(`/api/pins/${encodeURIComponent(key)}`, 'DELETE')).classification;
}

export function getChangeLog(limit = 20): Promise<{ entries: ChangeLogEntry[] }> {
  return call(`/api/change-log?limit=${limit}`);
}

export function countWatchHistory(): Promise<WatchHistoryCount | { error: string }> {
  return action('/api/jellyfin/watch-history/count', 'POST');
}

export interface FolderCell { section: TargetSection; drive: Drive; folder: boolean; root: boolean; jellyfin: boolean | null }
export interface FoldersView {
  layout: Layout;
  cells: FolderCell[];
  legacy: { sonarr: number; radarr: number; jellyfin: number | null };
  plan: ChangePlan;
}
export interface QualityAppView { matches: boolean; differences: string[]; usage: Array<{ profile: string; titles: number }> }
export interface QualityView {
  definition: { profile: { name: string }; allowed720: string[]; cutoffGroup: { name: string; qualities: string[] }; formats: BrigarrFormat[] };
  apps: Record<'sonarr' | 'radarr', QualityAppView>;
  plan: ChangePlan;
}

export function getLayout(): Promise<Layout> {
  return call('/api/layout');
}

export function saveLayout(layout: Layout): Promise<Layout> {
  return action('/api/layout', 'PUT', layout);
}

export function getFolders(): Promise<FoldersView> {
  return call('/api/folders');
}

export function getQuality(assignProfile: boolean): Promise<QualityView> {
  return call(`/api/quality?assignProfile=${assignProfile ? 1 : 0}`);
}

export function getTagsPlan(): Promise<ChangePlan> {
  return call('/api/tags');
}

export function applyPlan(kind: PlanKind, body: { fingerprint: string; options?: ApplyBody['options'] }): Promise<ApplyRun> {
  return action(`/api/apply/${kind}`, 'POST', body);
}

export function getRuns(limit = 5): Promise<{ runs: ApplyRun[] }> {
  return call(`/api/runs?limit=${limit}`);
}

/** What holds the one-change-at-a-time lock right now. */
export function getLock(): Promise<LockState> {
  return call('/api/lock');
}

export function getRun(id: number): Promise<ApplyRun> {
  return call(`/api/runs/${id}`);
}

// ---- moves ----
export type StartExtras = { fingerprint: string; snapshotNote: string };
export interface BackfillView { next: MovePlan | null; titlesLeft: number; batchesLeft: number; waitingForFolders: number; needsReview: number }

export function previewMove(req: Omit<MoveRequest, 'allowCrossDrive'> & { allowCrossDrive?: boolean }): Promise<MovePlan> {
  return action('/api/moves/preview', 'POST', req);
}

export function startMove(req: Omit<MoveRequest, 'allowCrossDrive'> & { allowCrossDrive?: boolean } & StartExtras): Promise<MoveBatch> {
  return action('/api/moves', 'POST', req);
}

export function getBackfill(): Promise<BackfillView> {
  return call('/api/backfill');
}

export function runBackfill(body: StartExtras): Promise<MoveBatch> {
  return action('/api/backfill/run', 'POST', body);
}

export async function getBatches(limit = 20): Promise<MoveBatch[]> {
  return (await call<{ batches: MoveBatch[] }>(`/api/batches?limit=${limit}`)).batches;
}

export function getBatch(id: number): Promise<MoveBatch> {
  return call(`/api/batches/${id}`);
}

export function ackBatch(id: number): Promise<MoveBatch> {
  return action(`/api/batches/${id}/ack`, 'POST');
}

// ---- held copies ----
export async function getHeld(): Promise<HeldJob[]> {
  return (await call<{ jobs: HeldJob[] }>('/api/held')).jobs;
}

export function decideHeld(id: number, body: HeldDecisionBody): Promise<HeldJob> {
  return action(`/api/held/${id}/decide`, 'POST', body);
}

export async function getAutoDelete(): Promise<boolean> {
  return (await call<{ on: boolean }>('/api/settings/auto-delete')).on;
}

export async function setAutoDelete(on: boolean): Promise<boolean> {
  return (await action<{ on: boolean }>('/api/settings/auto-delete', 'POST', { on })).on;
}

// Phase 8c: Settings → Look (the admin's default theme, also the guest site's default).
export function getLook(): Promise<{ defaultTheme: string }> {
  return call('/api/settings/look');
}

export function saveLook(defaultTheme: string): Promise<{ defaultTheme: string }> {
  return action('/api/settings/look', 'PUT', { defaultTheme });
}

export interface SigninLookSettings { title: string; subtitle: string; notice: string }
export function getSigninLook(): Promise<SigninLookSettings> {
  return call('/api/settings/signin-look');
}
export function saveSigninLook(s: SigninLookSettings): Promise<SigninLookSettings> {
  return action('/api/settings/signin-look', 'PUT', s);
}

export interface Connection { app: string; address: string | null; keySet: boolean; reachable: boolean; version: string | null; writes: 'on' | 'off' | 'read-only'; offReason: string | null }
/** The running build (footer, Settings → About). */
export function getAbout(): Promise<BuildInfo> {
  return call('/api/about');
}

export function getConnections(): Promise<{ apps: Connection[] }> {
  return call('/api/settings/connections');
}

// Setup wizard: Settings → Sign-in.
export interface AdminAccount { id: number; username: string; role: 'owner' | 'admin'; totp: boolean }
export function getSettingsAccounts(): Promise<{ accounts: AdminAccount[]; you: number | null; oidc: { issuer: string; clientId: string; redirectUrl: string } | null }> {
  return call('/api/settings/accounts');
}
export function addAdminAccount(username: string, password: string): Promise<AdminAccount> {
  return action('/api/settings/accounts', 'POST', { username, password });
}
export function totpStartSelf(): Promise<{ token: string; otpauth: string }> {
  return action('/api/settings/accounts/totp/start', 'POST', {});
}
export function totpConfirmSelf(token: string, code: string): Promise<{ recovery: string[] }> {
  return action('/api/settings/accounts/totp/confirm', 'POST', { token, code });
}
export function saveOidc(o: { issuer: string; clientId: string; clientSecret: string; redirectUrl: string }): Promise<{ ok: true; restarting: true }> {
  return action('/api/settings/oidc', 'PUT', o);
}

// ---- pick another release ----
export async function getReleases(t: ReleaseTarget): Promise<Release[]> {
  const q = new URLSearchParams({ app: t.app, titleId: String(t.titleId) });
  if (t.season !== undefined) q.set('season', String(t.season));
  if (t.episodeId !== undefined) q.set('episodeId', String(t.episodeId));
  return (await call<{ releases: Release[] }>(`/api/releases?${q}`)).releases;
}

/** `anyway`: grab a release the app rejected (never a blocklisted one; the server refuses those). */
export function grabRelease(target: ReleaseTarget, r: { guid: string; indexerId: number }, anyway = false): Promise<{ ok: true }> {
  return action('/api/releases/grab', 'POST', { target, guid: r.guid, indexerId: r.indexerId, ...(anyway ? { anyway: true } : {}) });
}

// ---- show page ----

/** The show is gone from Sonarr (404): the page says so and links back to the library. */
export class GoneError extends Error {}

export async function getShow(id: number): Promise<ShowDetails> {
  const res = await fetch(`/api/shows/${id}`, { credentials: 'same-origin' });
  if (res.status === 404) {
    const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
    throw new GoneError(typeof body?.error === 'string' ? body.error : "This show isn't in Sonarr any more.");
  }
  return handle<ShowDetails>(res);
}

export async function getEpisodeHistory(id: number, episodeId: number): Promise<ShowHistoryEvent[]> {
  return (await call<{ events: ShowHistoryEvent[] }>(`/api/shows/${id}/episodes/${episodeId}/history`)).events;
}

export function setMonitored(id: number, body: MonitorBody): Promise<{ ok: true }> {
  return action(`/api/shows/${id}/monitor`, 'POST', body);
}

export async function searchShow(id: number, body: ShowSearchBody): Promise<number> {
  return (await action<{ commandId: number }>(`/api/shows/${id}/search`, 'POST', body)).commandId;
}

export async function refreshShow(id: number): Promise<number> {
  return (await action<{ commandId: number }>(`/api/shows/${id}/refresh`, 'POST')).commandId;
}

export function getCommand(id: number, commandId: number): Promise<CommandState> {
  return call<CommandState>(`/api/shows/${id}/commands/${commandId}`);
}

// ---- import ----
export async function getImport(): Promise<StuckItem[]> {
  return (await call<{ items: StuckItem[] }>('/api/import')).items;
}

export async function searchTitles(term: string): Promise<SearchHit[]> {
  return (await call<{ hits: SearchHit[] }>(`/api/import/search?${new URLSearchParams({ term })}`)).hits;
}

export interface EpisodeOption { id: number; season: number; episode: number; absolute: number | null; title: string | null }

export async function getEpisodes(titleId: number): Promise<EpisodeOption[]> {
  return (await call<{ episodes: EpisodeOption[] }>(`/api/import/episodes?${new URLSearchParams({ titleId: String(titleId) })}`)).episodes;
}

export async function getGuesses(key: string, titleId: number): Promise<StuckItem['guesses']> {
  return (await call<{ guesses: StuckItem['guesses'] }>(`/api/import/guesses?${new URLSearchParams({ key, titleId: String(titleId) })}`)).guesses;
}

export function addTitle(hit: { app: 'sonarr' | 'radarr'; tmdbId: number | null; tvdbId: number | null }, section: TargetSection | null): Promise<{ app: 'sonarr' | 'radarr'; id: number }> {
  return action('/api/import/add', 'POST', { hit, section });
}

export function importFiles(key: string, target: ImportTarget): Promise<{ ok: true; held?: boolean }> {
  return action('/api/import/files', 'POST', { key, target });
}

/** Import all: every stuck download Brigarr can place, every check overridden. */
export function importAll(): Promise<ImportAllResult> {
  return action('/api/import/all', 'POST', {});
}

export function sendToHeld(key: string): Promise<{ ok: true }> {
  return action('/api/import/send-to-held', 'POST', { key });
}

export function removeDownload(key: string, search: boolean): Promise<{ ok: true }> {
  return action('/api/import/remove', 'POST', { key, search });
}

/** A link goes as JSON; SABnzbd fetches it, not Brigarr. */
export function addDownloadLink(url: string, intended: ImportTarget | null): Promise<{ nzoId: string }> {
  return action('/api/import/downloads', 'POST', { url, intended });
}

/** An .nzb file goes as multipart (field `nzb`, optional `intended` as JSON text). */
export function addDownloadFile(file: File, intended: ImportTarget | null): Promise<{ nzoId: string }> {
  const form = new FormData();
  if (intended) form.append('intended', JSON.stringify(intended));
  form.append('nzb', file, file.name);
  return call('/api/import/downloads', { method: 'POST', headers: { 'X-Brigarr': '1' }, body: form });
}

// ---- Phase 5: problems ----
export interface ProblemsView { problems: Problem[]; run: ProblemRun | null; running: boolean; openCount: number }

export function getProblems(state: 'open' | 'dismissed' | 'all' = 'open'): Promise<ProblemsView> {
  return call<ProblemsView>(`/api/problems?state=${state}`);
}

export function runProblems(): Promise<{ run?: ProblemRun; running?: true }> {
  return action('/api/problems/run', 'POST');
}

export function dismissProblem(id: number, note?: string): Promise<Problem> {
  return action(`/api/problems/${id}/dismiss`, 'POST', note ? { note } : {});
}

export function undismissProblem(id: number): Promise<Problem> {
  return action(`/api/problems/${id}/undismiss`, 'POST');
}

export function previewFix(id: number, fix: FixId, targetIndex: number): Promise<FixPreview> {
  return call<FixPreview>(`/api/problems/${id}/preview?fix=${fix}&targetIndex=${targetIndex}`);
}

export function applyFix(id: number, body: FixRequest): Promise<Problem> {
  return action(`/api/problems/${id}/fix`, 'POST', body);
}

export function getDeletePreview(id: number): Promise<DeletePreview> {
  return call<DeletePreview>(`/api/problems/${id}/delete-preview`);
}

export function deleteProblemFiles(id: number, body: DeleteRequest): Promise<Problem> {
  return action(`/api/problems/${id}/delete-files`, 'POST', body);
}

// ---- Phase 6b: requests, people, downloads ----
export function getRequests(tab: 'waiting' | 'approved' | 'declined'): Promise<{ requests: AdminRequest[]; waiting: number }> {
  return call(`/api/requests?tab=${tab}`);
}
export function decideRequest(id: number, body: { approve: boolean; reason?: string; section?: TargetSection }): Promise<AdminRequest> {
  return action(`/api/requests/${id}/decide`, 'POST', body);
}
export function getPeople(): Promise<{ people: PersonSettings[] }> {
  return call('/api/people');
}
export function savePerson(s: PersonSettings): Promise<PersonSettings> {
  return action(`/api/people/${encodeURIComponent(s.jellyfinId)}/settings`, 'PUT', s);
}
export interface DownloadsView {
  sab: { nzoId: string; name: string; category: string; percent: number; etaSec: number | null; sizeMb: number; status: string }[] | null;
  sonarr: { id: number; title: string; state: string; status: string; messages: string[] }[] | null;
  radarr: { id: number; title: string; state: string; status: string; messages: string[] }[] | null;
  held: number;
  stuck: number;
  errors: string[];
}
export function getDownloads(): Promise<DownloadsView> {
  return call('/api/downloads');
}

// ---- Phase 6d: invites ----
export function getInvites(): Promise<InvitesAnswer> {
  return call('/api/invites');
}
export function makeInvite(b: { kind: InviteKind; note: string; days: number; uses: number }): Promise<NewInviteAnswer> {
  return action('/api/invites', 'POST', b);
}
export function revokeInvite(id: number): Promise<{ ok: true }> {
  return action(`/api/invites/${id}/revoke`, 'POST');
}
export function removeTestAccounts(): Promise<{ removed: number; failed: number }> {
  return action('/api/invites/remove-test-accounts', 'POST');
}
export function getHouseRules(): Promise<{ text: string }> {
  return call('/api/house-rules');
}
export function saveHouseRules(text: string): Promise<{ text: string }> {
  return action('/api/house-rules', 'PUT', { text });
}

// ---- Phase 7a: updates ----
export function getUpdates(): Promise<UpdatesView> {
  return call('/api/updates');
}
export function checkUpdates(): Promise<UpdatesView> {
  return action('/api/updates/check', 'POST');
}
export function updateApp(service: string): Promise<UpdateJob> {
  return action(`/api/updates/${encodeURIComponent(service)}/update`, 'POST');
}
export function updateAll(): Promise<{ queued: string[] }> {
  return action('/api/updates/all', 'POST');
}
export function rollbackApp(service: string, restoreConfig: boolean): Promise<UpdateJob> {
  return action(`/api/updates/${encodeURIComponent(service)}/rollback`, 'POST', { restoreConfig });
}
export function getUpdateJob(id: string): Promise<UpdateJob> {
  return call(`/api/updates/jobs/${encodeURIComponent(id)}`);
}

// Phase 7b: Discord settings.
export function getDiscordStatus(): Promise<DiscordStatus> {
  return call('/api/settings/discord');
}
export function setDiscordSwitch(kind: AlertKind, on: boolean): Promise<DiscordStatus> {
  return action('/api/settings/discord/switch', 'POST', { kind, on });
}

// ---- Settings: indexers and Usenet providers (phase 8c) ----

export function getIndexers(): Promise<{ list: Indexer[]; health: IndexerHealth[] }> {
  return call('/api/settings/indexers');
}

export function getIndexerDefinitions(): Promise<{ definitions: IndexerDefinition[] }> {
  return call('/api/settings/indexer-definitions');
}

export function getServers(): Promise<{ servers: UsenetServer[] }> {
  return call('/api/settings/servers');
}

export function previewSettings(edit: SettingsEdit): Promise<ChangePlan> {
  return action('/api/settings/preview', 'POST', edit);
}

export function applySettings(edit: SettingsEdit, fingerprint: string): Promise<ApplyRun> {
  return action('/api/settings/apply', 'POST', { edit, fingerprint });
}

export function testSettings(target: 'indexer', input: IndexerInput): Promise<SettingsTestResult>;
export function testSettings(target: 'server', input: ServerInput): Promise<SettingsTestResult>;
export function testSettings(target: 'indexer' | 'server', input: IndexerInput | ServerInput): Promise<SettingsTestResult> {
  return action('/api/settings/test', 'POST', { target, input });
}


// ---- show page step 2 ----

export async function getRenamePreview(id: number): Promise<RenameItem[]> {
  return (await call<{ items: RenameItem[] }>(`/api/shows/${id}/rename`)).items;
}

export async function renameShowFiles(id: number, fileIds: number[]): Promise<number> {
  return (await action<{ commandId: number }>(`/api/shows/${id}/rename`, 'POST', { fileIds })).commandId;
}

export function deleteShowFiles(id: number, fileIds: number[], confirm: string): Promise<{ ok: true }> {
  return action(`/api/shows/${id}/delete-files`, 'POST', { fileIds, confirm });
}

export function getShowEdit(id: number): Promise<ShowEditView> {
  return call<ShowEditView>(`/api/shows/${id}/edit`);
}

export function saveShowEdit(id: number, edit: ShowEdit): Promise<{ ok: true }> {
  return action(`/api/shows/${id}/edit`, 'PUT', edit);
}

export function deleteShow(id: number, body: DeleteShowBody): Promise<{ ok: true }> {
  return action(`/api/shows/${id}/delete`, 'POST', body);
}

export async function getSeriesHistory(id: number): Promise<SeriesHistoryEvent[]> {
  return (await call<{ events: SeriesHistoryEvent[] }>(`/api/shows/${id}/history`)).events;
}

// ---- movie page ----

export async function getMovie(id: number): Promise<MovieDetails> {
  const res = await fetch(`/api/movies/${id}`, { credentials: 'same-origin' });
  if (res.status === 404) {
    const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
    throw new GoneError(typeof body?.error === 'string' ? body.error : "This movie isn't in Radarr any more.");
  }
  return handle<MovieDetails>(res);
}

export async function getMovieHistory(id: number): Promise<ShowHistoryEvent[]> {
  return (await call<{ events: ShowHistoryEvent[] }>(`/api/movies/${id}/history`)).events;
}

export function setMovieMonitored(id: number, monitored: boolean): Promise<{ ok: true }> {
  return action(`/api/movies/${id}/monitor`, 'POST', { monitored });
}

export async function movieCommand(id: number, which: 'search' | 'refresh'): Promise<number> {
  return (await action<{ commandId: number }>(`/api/movies/${id}/${which}`, 'POST')).commandId;
}

export function getMovieCommand(id: number, commandId: number): Promise<CommandState> {
  return call<CommandState>(`/api/movies/${id}/commands/${commandId}`);
}
