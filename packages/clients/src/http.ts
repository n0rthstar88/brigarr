export type AppName = 'sonarr' | 'radarr' | 'jellyfin' | 'tmdb' | 'sabnzbd' | 'helper' | 'seerr' | 'prowlarr';

/** Error from a media app. The message is built by us, never copied from upstream, so it can't carry secrets. */
export class ClientError extends Error {
  readonly app: AppName;
  readonly status: number | null;
  /** The app's own error body, redacted and cut short; only when the caller asked for it (WriteFetchOptions.errorBody). */
  readonly upstream: string | null;

  constructor(app: AppName, message: string, status: number | null = null, upstream: string | null = null) {
    super(`${app}: ${message}`);
    this.name = 'ClientError';
    this.app = app;
    this.status = status;
    this.upstream = upstream;
  }
}

const KEY_PATTERNS: RegExp[] = [
  /(api_?key=)[^&\s"']+/gi,
  // Final review 8c: indexer URLs in an app's error text carry other key names too (passkey, uid, token…).
  /(\b(?:pass_?key|key|token|auth|uid|user_?id|pass(?:word)?|rsskey|r)=)[^&\s"'\]]+/gi,
  /(X-Api-Key:\s*)\S+/gi,
  /(X-Emby-Token:\s*)\S+/gi,
  /(Token=")[^"]*/gi,
  /(Bearer\s+)\S+/gi,
];

export function redact(text: string, secrets: string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret) out = out.split(secret).join('***');
  }
  for (const pattern of KEY_PATTERNS) out = out.replace(pattern, '$1***');
  return out;
}

export interface ReadOnlyFetchOptions {
  app: AppName;
  baseUrl: string;
  path: string;
  headers: Record<string, string>;
  secrets: string[];
  method?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

interface SendOptions extends ReadOnlyFetchOptions {
  body?: unknown;
  errorBody?: boolean;
}

const MAX_UPSTREAM = 2000;

async function send(opts: SendOptions, method: string): Promise<Response> {
  const url = opts.baseUrl.replace(/\/+$/, '') + opts.path;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const hasBody = opts.body !== undefined;
  const isForm = opts.body instanceof FormData;
  let res: Response;
  try {
    res = await fetchImpl(url, {
      method,
      // Never follow redirects: the key header would be sent on to wherever it points.
      redirect: 'error',
      // A FormData body sets its own multipart Content-Type (with boundary).
      headers: { Accept: 'application/json', ...(hasBody && !isForm ? { 'Content-Type': 'application/json' } : {}), ...opts.headers },
      ...(hasBody ? { body: isForm ? (opts.body as FormData) : JSON.stringify(opts.body) } : {}),
      signal: AbortSignal.timeout(opts.timeoutMs ?? (method === 'GET' ? 15_000 : 60_000)),
    });
  } catch {
    throw new ClientError(opts.app, 'unreachable');
  }
  if (!res.ok) {
    const upstream = opts.errorBody ? redact((await res.text().catch(() => '')).slice(0, MAX_UPSTREAM), opts.secrets) : null;
    throw new ClientError(opts.app, `HTTP ${res.status}`, res.status, upstream);
  }
  return res;
}

function sendReadOnly(opts: ReadOnlyFetchOptions): Promise<Response> {
  const method = (opts.method ?? 'GET').toUpperCase();
  if (method !== 'GET') {
    throw new ClientError(opts.app, `method ${method} blocked (read-only)`);
  }
  return send(opts, 'GET');
}

/** GET-only JSON request to a media app. Any other method throws before touching the network. */
export async function readOnlyFetch(opts: ReadOnlyFetchOptions): Promise<unknown> {
  const res = await sendReadOnly(opts);
  try {
    return await res.json();
  } catch {
    throw new ClientError(opts.app, 'invalid JSON', res.status);
  }
}

/** GET-only request returning raw bytes (posters). */
export async function readOnlyFetchBytes(
  opts: ReadOnlyFetchOptions,
): Promise<{ contentType: string; body: Uint8Array }> {
  const res = await sendReadOnly(opts);
  const body = new Uint8Array(await res.arrayBuffer());
  return { contentType: res.headers.get('content-type') ?? 'application/octet-stream', body };
}

export interface WriteFetchOptions extends Omit<ReadOnlyFetchOptions, 'method'> {
  method: 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  /** Lower-case `host` (any port) or `host:port` entries writes may go to. Empty means every write is refused. */
  allowedHosts: ReadonlySet<string>;
  /** Keep the app's error body (redacted with `secrets`) on the ClientError as `upstream`, e.g. validation messages. */
  errorBody?: boolean;
}

/** True when `allowed` has the URL's lower-case hostname (any port) or `hostname:port` (port defaults to 80/443). */
export function hostAllowed(allowed: ReadonlySet<string>, url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  const host = u.hostname.toLowerCase();
  const port = u.port || (u.protocol === 'https:' ? '443' : u.protocol === 'http:' ? '80' : '');
  return allowed.has(host) || (port !== '' && allowed.has(`${host}:${port}`));
}

const WRITE_METHODS: ReadonlySet<string> = new Set(['POST', 'PUT', 'DELETE']);

/** The only way to write. Refuses before touching the network unless the method is a write and the URL's host is allow-listed. */
export async function writeFetch(opts: WriteFetchOptions): Promise<unknown> {
  // The type already says so; this holds even when a caller casts around it.
  if (!WRITE_METHODS.has(opts.method)) throw new ClientError(opts.app, `method ${String(opts.method)} blocked (writes are POST, PUT or DELETE)`);
  if (opts.allowedHosts.size === 0) throw new ClientError(opts.app, 'writes are off');
  if (!hostAllowed(opts.allowedHosts, opts.baseUrl.replace(/\/+$/, '') + opts.path)) throw new ClientError(opts.app, 'writes not allowed to this host');
  const res = await send(opts, opts.method);
  const text = await res.text();
  if (!text.trim()) return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new ClientError(opts.app, 'invalid JSON', res.status);
  }
}
