/**
 * Output hygiene for anything returned to the model or written to logs.
 * Order matters: redact first, then truncate, so a secret straddling the
 * truncation boundary can never survive as a partial prefix.
 *
 * myITprocess keys have no documented shape, so the key in use is removed by
 * exact match (callers pass it as a known secret); header echoes such as
 * `MITP-API-KEY: ...`, bearer tokens, and JWTs are removed by shape.
 */

export const REDACTED = '[REDACTED]';

/** Normalized (lower-case, no `_`/`-`) key names whose string values are credentials. */
const SENSITIVE_KEYS = new Set([
  'mitpapikey',
  'xmyitprocessapikey',
  'apikey',
  'xapikey',
  'authorization',
  'password',
  'secret',
  'clientsecret',
  'token',
  'accesstoken',
]);

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEYS.has(key.toLowerCase().replace(/[_-]/g, ''));
}

/** Recursively replaces string values under credential-named keys. Returns a new value; the input is not mutated. */
export function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 64) return REDACTED;
  if (Array.isArray(value)) return value.map((v) => redactValue(v, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      out[key] = isSensitiveKey(key) && typeof v === 'string' && v.length > 0 ? REDACTED : redactValue(v, depth + 1);
    }
    return out;
  }
  return value;
}

const DOT = 0x2e;

/** Base64url characters plus ".": [A-Za-z0-9_.-]. */
function isTokenChar(c: number): boolean {
  return (c >= 0x61 && c <= 0x7a) || (c >= 0x41 && c <= 0x5a) || (c >= 0x30 && c <= 0x39) || c === 0x5f || c === 0x2d || c === DOT;
}

/** Index of the first "eyJ" inside text[from, to), or -1. Never looks past `to`. */
function findEyJ(text: string, from: number, to: number): number {
  for (let i = from; i + 3 <= to; i++) {
    if (text.charCodeAt(i) === 0x65 && text.charCodeAt(i + 1) === 0x79 && text.charCodeAt(i + 2) === 0x4a) return i;
  }
  return -1;
}

/**
 * Redacts JWT-shaped tokens: three consecutive dot-separated segments of
 * [A-Za-z0-9_-], each at least 8 characters, the first counted from an "eyJ".
 * No word boundary is needed, so a token glued to other text still matches;
 * the text before its "eyJ" is kept.
 *
 * Every segment is tried as the start of a token and the union of all
 * matches is redacted. That covers tokens that touch: a JWT whose header is
 * glued to the previous signature (`...sig1eyJhdr2.payload2.sig2`) or that
 * follows a dotted prefix starting with "eyJ" would otherwise lose only its
 * first segments and leak the rest.
 *
 * One forward pass, O(n) in the text length: each maximal run of
 * [A-Za-z0-9_.-] is scanned once to record its segment bounds, then each
 * segment is searched for "eyJ" once, only within itself. A regex such as
 * \beyJ[...]{8,}\.[...]{8,}\.[...]{8,} instead retries from every "eyJ" of a
 * long run, which is quadratic on vendor text such as a meeting summary.
 */
function redactJwts(text: string): string {
  const out: string[] = [];
  let copied = 0; // text[0, copied) is already in `out`
  let cutStart = -1; // pending redaction text[cutStart, cutEnd), merged while matches overlap
  let cutEnd = -1;
  const flush = () => {
    if (cutStart < 0) return;
    out.push(text.slice(copied, cutStart), REDACTED);
    copied = cutEnd;
    cutStart = -1;
  };
  let i = 0;
  while (i < text.length) {
    if (!isTokenChar(text.charCodeAt(i))) {
      i++;
      continue;
    }
    const starts: number[] = [];
    const ends: number[] = [];
    let start = i;
    for (; i < text.length && isTokenChar(text.charCodeAt(i)); i++) {
      if (text.charCodeAt(i) === DOT) {
        starts.push(start);
        ends.push(i);
        start = i + 1;
      }
    }
    starts.push(start);
    ends.push(i);
    for (let k = 0; k + 2 < starts.length; k++) {
      if (ends[k + 1] - starts[k + 1] < 8 || ends[k + 2] - starts[k + 2] < 8) continue;
      const at = findEyJ(text, starts[k], ends[k]);
      if (at < 0 || ends[k] - at < 11) continue;
      if (cutStart >= 0 && at <= cutEnd) {
        cutEnd = ends[k + 2];
      } else {
        flush();
        cutStart = at;
        cutEnd = ends[k + 2];
      }
    }
  }
  flush();
  out.push(text.slice(copied));
  return out.join('');
}

/**
 * Header echoes and bearer tokens. Each pattern starts with a literal name
 * and has no nested or adjacent repeats over the same characters, so it is
 * linear (see redact-timing.test.ts).
 */
const TEXT_PATTERNS: Array<[RegExp, string]> = [
  // `MITP-API-KEY: v`, `"mitp-api-key":"v"`, `x-myitprocess-api-key=v`: keep the name, drop the value.
  [/((?:mitp|x-myitprocess)-api-key["']?\s*[:=]\s*["']?)[^\s"',;&}]+/gi, `$1${REDACTED}`],
  [/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, REDACTED],
];

/** Pattern-based redaction plus exact removal of any secrets known for this request. */
export function redactText(text: string, knownSecrets: readonly (string | undefined)[] = []): string {
  let out = text;
  for (const secret of knownSecrets) {
    if (secret && secret.length >= 4) out = out.split(secret).join(REDACTED);
  }
  for (const [pattern, replacement] of TEXT_PATTERNS) out = out.replace(pattern, replacement);
  return redactJwts(out);
}

export function truncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const omitted = text.length - maxChars;
  return `${text.slice(0, maxChars)}\n\n[truncated: ${omitted} more characters omitted. Request a smaller page_size or add filters.]`;
}

type Page = Record<string, unknown> & { items: unknown[] };

function isPage(value: unknown): value is Page {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Array.isArray((value as Page).items);
}

/** The longest prefix of `text` whose JSON string literal (quotes included) is at most `max` characters. */
function jsonStringPrefix(text: string, max: number): string {
  let s = text.slice(0, Math.max(0, max - 2));
  // Escaping only lengthens, so drop the overshoot and re-measure. Usually one pass; a cut surrogate pair can need another.
  for (let len = JSON.stringify(s).length; len > max; len = JSON.stringify(s).length) s = s.slice(0, s.length - (len - max));
  return s;
}

/**
 * Fits a list page under the cap by dropping `items` from the end while
 * keeping every other top-level field (page, pageSize, totalCount), so the
 * model can still page. If not even the first item fits, that item is
 * returned cut as text in `truncated_item` rather than an empty page.
 * Returns undefined when the other fields alone do not fit.
 *
 * The other fields and each item are serialized and redacted once, up front;
 * the binary search then only joins already-redacted slices. Redacting the
 * pieces separately matches redacting the whole text: they are joined by
 * JSON punctuation outside any string, which no redaction pattern (and no
 * token-shaped secret) crosses. `items` is written last.
 */
function shrinkPage(page: Page, maxChars: number, redact: (s: string) => string): string | undefined {
  const total = page.items.length;
  const fields = redact(JSON.stringify({ ...page, items: undefined })).slice(1, -1);
  const items = page.items.map((v) => redact(JSON.stringify(v) ?? 'null'));
  const assemble = (meta: Record<string, unknown>, n: number) =>
    `{${fields ? `${fields},` : ''}${JSON.stringify(meta).slice(1, -1)},"items":[${items.slice(0, n).join(',')}]}`;
  const build = (n: number) =>
    assemble(
      {
        truncated: true,
        returned_items: n,
        total_items_in_page: total,
        truncation_hint:
          `Only the first ${n} of ${total} items in this page fit in the response. Moving to the next page skips the rest: ` +
          `to see them, repeat this request with a smaller page_size (at most ${Math.max(n, 1)}).`,
      },
      n,
    );
  // Output length only grows with n, so binary-search the largest n that fits.
  let lo = 0;
  let hi = total;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (build(mid).length <= maxChars) lo = mid;
    else hi = mid - 1;
  }
  if (lo > 0) return build(lo);
  if (total === 0) return undefined; // nothing to drop: the other fields alone are too large

  // Not even one item fits: return the first one cut as text rather than an empty page.
  const meta = (cut: string) => ({
    truncated: true,
    returned_items: 0,
    total_items_in_page: total,
    truncation_hint:
      `The first of ${total} items in this page is larger than the response limit on its own (${items[0].length} characters ` +
      'of JSON), so truncated_item holds only its start, cut as text. No other item was returned, and moving to the next ' +
      'page skips them: narrow the request with filters, or step through this page with page_size=1.',
    truncated_item: cut,
  });
  const room = maxChars - (assemble(meta(''), 0).length - 2); // budget for the item's JSON string literal, quotes included
  return room >= 2 ? assemble(meta(jsonStringPrefix(items[0], room)), 0) : undefined;
}

/**
 * Serializes, redacts, then fits the cap. The single exit path for tool
 * output. Length is measured on the redacted text. An oversized list page
 * (or top-level array) is shrunk structurally, keeping the pagination
 * fields; anything else is cut as text.
 */
export function renderSafe(value: unknown, maxChars: number, knownSecrets: readonly (string | undefined)[] = []): string {
  const redact = (text: string) => redactText(text, knownSecrets);
  if (typeof value === 'string') return truncate(redact(value), maxChars);
  const redacted = redactValue(value);
  const text = redact(JSON.stringify(redacted) ?? 'null');
  if (text.length <= maxChars) return text;
  const page = Array.isArray(redacted) ? { items: redacted } : isPage(redacted) ? redacted : undefined;
  return (page && shrinkPage(page, maxChars, redact)) || truncate(text, maxChars);
}
