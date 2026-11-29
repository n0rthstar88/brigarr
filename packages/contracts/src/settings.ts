/** Phase 8c: Settings → Indexers (Prowlarr) and Usenet providers (SABnzbd). Shared by the clients, the server and the web. */

/** A field value as Brigarr shows it. A private field (key, password) is only ever `{ set: true }` or null, never its value. */
export type FieldValue = string | number | boolean | number[] | { set: true } | null;

export interface IndexerField {
  name: string;
  label: string;
  type: 'text' | 'number' | 'select' | 'checkbox' | 'password' | 'other';
  value: FieldValue;
  options?: { value: number | string; label: string }[];
  advanced: boolean;
}

export interface Indexer { id: number; name: string; definition: string; protocol: 'usenet' | 'torrent'; enabled: boolean; fields: IndexerField[] }
export interface IndexerHealth { indexerId: number; disabledTill: string | null; mostRecentFailure: string | null }
export interface IndexerDefinition { definition: string; name: string; protocol: 'usenet' | 'torrent'; fields: IndexerField[] }

/**
 * One indexer as a form sends it. `definition` is Prowlarr's definitionName, or `<definitionName>#<preset>` for a preset
 * (NZBgeek is a preset of Newznab). `values[name] === undefined` keeps what Prowlarr has. `id` = an existing indexer
 * (a test of it then uses Prowlarr's stored key for an untouched key field).
 */
export interface IndexerInput { id?: number; definition: string; name: string; enabled: boolean; values: Record<string, FieldValue | undefined> }

/** A Usenet provider in SABnzbd. The password is never read back, only whether one is stored. */
export interface UsenetServer { name: string; host: string; port: number; ssl: boolean; username: string; password: { set: boolean }; connections: number; priority: number; enabled: boolean }
/** `password` undefined keeps SABnzbd's stored one. `name` (SAB's key for the server) defaults to the host. */
export interface ServerInput { name?: string; host: string; port: number; ssl: boolean; username: string; password?: string; connections: number; priority: number; enabled: boolean }

export type SettingsEdit =
  /** `force`: Advanced "Save anyway" (Prowlarr skips its own test before saving). */
  | { kind: 'indexer'; op: 'add' | 'update'; id?: number; input: IndexerInput; force?: boolean }
  | { kind: 'indexer'; op: 'remove' | 'enable' | 'disable'; id: number }
  | { kind: 'server'; op: 'save'; input: ServerInput }
  | { kind: 'server'; op: 'remove' | 'make-main'; name: string };

export type SettingsTestResult = { ok: boolean; message?: string };
