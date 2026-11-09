/**
 * The only path to the myITprocess public API. The host is a compile-time
 * constant (never tenant-supplied), so there is no base-URL, host-allowlist,
 * or DNS-pinning layer; what remains is the request contract:
 * - GET only, fixed headers, redirect: "manual" and every 3xx is an error;
 * - the URL is built from an already-encoded path and checked to stay on
 *   https://reporting.live.myitprocess.com under /public-api/v1 at exactly
 *   that path;
 * - response bodies are bounded while streaming;
 * - no automatic retries: the 50 requests/minute limit is shared by every
 *   integration using the MSP's key, so a 429 is reported, not retried;
 * - vendor errors keep HTTP status, message, and any request/trace id.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { validateApiKey } from './auth.js';
import { API_KEY_ENV, isGatewayMode, maxUpstreamBytes, requestTimeoutMs } from './config.js';
import { ApiKeyError, ArgumentError, VendorApiError, type MyITprocessCredentials } from './types.js';
import { VERSION } from './version.js';

export const MYITPROCESS_ORIGIN = 'https://reporting.live.myitprocess.com';
export const API_PREFIX = '/public-api/v1';
/** Upstream auth header, from the vendor spec (securitySchemes.ApiKey). */
export const UPSTREAM_KEY_HEADER = 'MITP-API-KEY';

const credentialStore = new AsyncLocalStorage<MyITprocessCredentials>();
const callerSignal = new AsyncLocalStorage<AbortSignal>();

/** Runs fn with per-request credentials (gateway mode: from X-MyITprocess-Api-Key). */
export function runWithCredentials<T>(creds: MyITprocessCredentials, fn: () => T): T {
  return credentialStore.run(creds, fn);
}

/** The per-request (gateway) key in scope, if any. Used by the logger to redact it exactly. */
export function scopedApiKey(): string | undefined {
  return credentialStore.getStore()?.apiKey.trim() || undefined;
}

/** Per-request credentials if in scope; otherwise MYITPROCESS_API_KEY, except in gateway mode, which never reads env. */
export function resolveCredentials(): MyITprocessCredentials {
  const scoped = credentialStore.getStore();
  if (scoped) return scoped;
  if (isGatewayMode()) {
    throw new ApiKeyError('No myITprocess API key on this request. Gateway mode requires the X-MyITprocess-Api-Key header.');
  }
  const apiKey = process.env[API_KEY_ENV]?.trim();
  if (!apiKey) throw new ApiKeyError(`No myITprocess API key configured. Set ${API_KEY_ENV}.`);
  return { apiKey };
}

/** Runs fn with the MCP request's cancellation signal, so upstream calls abort when the client cancels or disconnects. */
export function runWithAbortSignal<T>(signal: AbortSignal | undefined, fn: () => T): T {
  return signal ? callerSignal.run(signal, fn) : fn();
}

function requestSignal(): AbortSignal {
  const timeout = AbortSignal.timeout(requestTimeoutMs());
  const caller = callerSignal.getStore();
  return caller ? AbortSignal.any([timeout, caller]) : timeout;
}

/** Ordered query pairs; a key may repeat (one `queryFilters` entry per filter). */
export type QueryPairs = ReadonlyArray<readonly [string, string]>;

export function buildUrl(path: string, query: QueryPairs = []): URL {
  const params = new URLSearchParams();
  for (const [key, value] of query) params.append(key, value);
  const qs = params.toString();
  if (!path.startsWith(`${API_PREFIX}/`)) throw new ArgumentError('Refusing to call a path outside the myITprocess public API.');
  let url: URL;
  try {
    url = new URL(`${path}${qs ? `?${qs}` : ''}`, MYITPROCESS_ORIGIN);
  } catch {
    throw new ArgumentError('Refusing to call a path outside the myITprocess public API.');
  }
  if (url.origin !== MYITPROCESS_ORIGIN || url.pathname !== path) {
    throw new ArgumentError('Refusing to call a path outside the myITprocess public API.');
  }
  return url;
}

export async function vendorGet(creds: MyITprocessCredentials, path: string, query: QueryPairs = []): Promise<unknown> {
  const apiKey = validateApiKey(creds.apiKey);
  const url = buildUrl(path, query);
  const headers: Record<string, string> = {
    [UPSTREAM_KEY_HEADER]: apiKey,
    accept: 'application/json',
    'user-agent': `myitprocess-mcp/${VERSION}`,
  };

  let res: Response;
  try {
    res = await fetch(url, { method: 'GET', headers, redirect: 'manual', signal: requestSignal() });
  } catch (err) {
    const aborted = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    throw new VendorApiError(
      aborted ? 'The myITprocess API request timed out or was cancelled.' : 'Could not reach the myITprocess API (network error).',
    );
  }

  if ((res.status >= 300 && res.status < 400) || res.type === 'opaqueredirect') {
    await res.body?.cancel().catch(() => undefined);
    throw new VendorApiError(`myITprocess API answered GET ${path} with a redirect (HTTP ${res.status}); refusing to follow it.`, res.status);
  }
  if (!res.ok) throw await vendorError(res);

  const text = await readBoundedText(res, maxUpstreamBytes());
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new VendorApiError(`myITprocess API returned a non-JSON body for GET ${path}.`, res.status);
  }
}

const MAX_VENDOR_MESSAGE = 1000;
const REQUEST_ID_HEADERS = ['x-request-id', 'request-id', 'x-correlation-id', 'x-ms-request-id'];

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/**
 * Error bodies seen in the spec: `{message}` (401/500) and an array of
 * `{field}` validation errors (400). ASP.NET problem details (`title`,
 * `traceId`) are handled too, since the API is served by Kestrel.
 */
async function vendorError(res: Response): Promise<VendorApiError> {
  const body = await readBoundedText(res, 64 * 1024).catch(() => '');
  let message: string | undefined;
  let requestId: string | undefined;
  try {
    const parsed = JSON.parse(body) as unknown;
    if (Array.isArray(parsed)) {
      const fields = parsed.map((e) => str((e as { field?: unknown })?.field)).filter(Boolean);
      if (fields.length) message = `invalid fields: ${fields.join(', ')}`;
    } else if (parsed && typeof parsed === 'object') {
      const o = parsed as Record<string, unknown>;
      message = str(o.message) ?? str(o.title) ?? str(o.error);
      requestId = str(o.traceId) ?? str(o.requestId) ?? str(o.request_id);
    }
  } catch {
    message = body.trim() || undefined;
  }
  for (const name of REQUEST_ID_HEADERS) requestId ??= res.headers.get(name) ?? undefined;

  const status = res.status;
  const hint =
    status === 401 || status === 403
      ? ': the API key is invalid, revoked, or missing'
      : status === 404
        ? ': not found'
        : status === 400
          ? ': the request parameters were rejected'
          : status === 429
            ? ': rate limited (myITprocess allows 50 requests per minute per IT provider, shared by every integration using this key)'
            : '';
  const retryAfter = status === 429 ? Number.parseInt(res.headers.get('retry-after') ?? '', 10) : Number.NaN;
  const parts = [
    `myITprocess API error (HTTP ${status})${hint}.`,
    message ? message.slice(0, MAX_VENDOR_MESSAGE) : undefined,
    Number.isFinite(retryAfter) ? `Retry after ${retryAfter}s.` : undefined,
    requestId ? `(request id: ${requestId.slice(0, 200)})` : undefined,
  ];
  return new VendorApiError(parts.filter(Boolean).join(' '), status, requestId);
}

/** Reads a response body as text, cancelling the stream as soon as it exceeds maxBytes. */
async function readBoundedText(res: Response, maxBytes: number): Promise<string> {
  const tooLarge = () => new VendorApiError(`myITprocess API response exceeded ${maxBytes} bytes; request a smaller page_size or add filters.`);
  const declared = Number.parseInt(res.headers.get('content-length') ?? '', 10);
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => undefined);
    throw tooLarge();
  }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}
