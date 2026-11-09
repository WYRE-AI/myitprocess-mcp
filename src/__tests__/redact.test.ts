import { describe, expect, it } from 'vitest';
import { maxUpstreamBytes } from '../config.js';
import { redactText, redactValue, REDACTED, renderSafe } from '../redact.js';
import { FAKE_API_KEY, FAKE_JWT, FAKE_JWT_2 } from './helpers.js';

describe('redaction', () => {
  it('removes known secrets by exact match', () => {
    expect(redactText(`a ${FAKE_API_KEY} b`, [FAKE_API_KEY])).toBe(`a ${REDACTED} b`);
  });

  it('removes MITP-API-KEY header echoes, bearer tokens and JWTs by shape', () => {
    expect(redactText(`MITP-API-KEY: ${FAKE_API_KEY}`)).toBe(`MITP-API-KEY: ${REDACTED}`);
    expect(redactText(`"mitp-api-key":"${FAKE_API_KEY}"`)).toBe(`"mitp-api-key":"${REDACTED}"`);
    expect(redactText(`x-myitprocess-api-key=${FAKE_API_KEY}&x=1`)).toBe(`x-myitprocess-api-key=${REDACTED}&x=1`);
    expect(redactText('Authorization: Bearer abc.def-ghi')).toBe(`Authorization: ${REDACTED}`);
    expect(redactText('t=eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.SflKxwRJSMeKKF2QT4')).toBe(`t=${REDACTED}`);
  });

  describe('JWTs', () => {
    const JWT = FAKE_JWT;
    const JWT2 = FAKE_JWT_2;
    const leaks = (out: string) => ['eyJhbGci', 'eyJzdWIi', 'SflKxw', 'eyJ0eXAi', 'eyJvaWQi', 'Zm9vYmFy'].filter((p) => out.includes(p));

    it.each([
      ['alone', JWT, REDACTED],
      ['in a URL query', `https://x/cb?id_token=${JWT}&state=1`, `https://x/cb?id_token=${REDACTED}&state=1`],
      ['glued after a word', `token${JWT}`, `token${REDACTED}`],
      ['followed by a dot', `${JWT}.`, `${REDACTED}.`],
    ])('redacts a JWT %s', (_name, input, expected) => {
      expect(redactText(input)).toBe(expected);
    });

    it.each([
      ['separated by a space', `${JWT} ${JWT2}`],
      ['separated by a dot', `${JWT}.${JWT2}`],
      ['separated by a dash', `${JWT}-${JWT2}`],
      ['glued with no separator', `${JWT}${JWT2}`],
      ['three glued', `${JWT}${JWT2}${JWT}`],
      ['after a JWT-like dotted prefix', `eyJxxxxxxxxx.${JWT}`],
    ])('fully redacts back-to-back JWTs %s', (_name, input) => {
      const out = redactText(input);
      expect(leaks(out)).toEqual([]);
      expect(out).toContain(REDACTED);
    });

    it('fully redacts a JWT inside a long run of JWT-shaped noise', () => {
      const out = redactText(`${'-eyJ'.repeat(5000)}${JWT}${'-eyJ'.repeat(5000)}`);
      expect(leaks(out)).toEqual([]);
    });

    it.each([
      'eyJ is a prefix, not a token.',
      'monkeyJumps.over.thefence',
      'version 1.2.3 and host a.b.c.example.com',
      'eyJshort.abcdefgh.abcdefgh',
      'eyJhbGciOiJ.abcdefg.abcdefgh',
      'MITP-API-KEY header documentation',
    ])('leaves ordinary text untouched: %j', (text) => {
      expect(redactText(text)).toBe(text);
    });
  });

  it('keeps ordinary vCIO data intact', () => {
    const body = {
      page: 1,
      pageSize: 100,
      totalCount: 1,
      items: [{ id: 7, name: 'Upgrade backup', budget: 1200, client: { id: 'c-1', name: 'Client A' }, findingsIds: [1, 2] }],
    };
    expect(JSON.parse(renderSafe(body, 10_000))).toEqual(body);
  });

  it('redacts string values under credential-named keys', () => {
    expect(redactValue({ 'MITP-API-KEY': 'k', apiKey: 'z', authorization: 'Bearer y', nested: [{ password: 'p' }] })).toEqual({
      'MITP-API-KEY': REDACTED,
      apiKey: REDACTED,
      authorization: REDACTED,
      nested: [{ password: REDACTED }],
    });
  });

  it('serializes tool output compactly', () => {
    expect(renderSafe({ items: [{ id: 'a' }], totalCount: 1 }, 10_000)).toBe('{"items":[{"id":"a"}],"totalCount":1}');
  });

  it('caps upstream bodies at 4 MiB by default', () => {
    delete process.env.MYITPROCESS_MAX_UPSTREAM_BYTES;
    expect(maxUpstreamBytes()).toBe(4 * 1024 * 1024);
  });

  it('redacts before truncating so a key cannot survive as a prefix', () => {
    const out = renderSafe(`${'x'.repeat(10)}${FAKE_API_KEY}`, 30, [FAKE_API_KEY]);
    expect(out).not.toContain(FAKE_API_KEY.slice(0, 12));
  });
});

describe('truncation of large list pages', () => {
  const big = {
    page: 2,
    pageSize: 100,
    totalCount: 450,
    items: Array.from({ length: 100 }, (_, i) => ({ id: i, name: `Recommendation ${i}`, description: 'd'.repeat(200) })),
  };

  it('drops items from the end but keeps page, pageSize and totalCount', () => {
    const out = JSON.parse(renderSafe(big, 5_000));
    expect(out).toMatchObject({ page: 2, pageSize: 100, totalCount: 450, truncated: true, total_items_in_page: 100 });
    expect(out.items.length).toBe(out.returned_items);
    expect(out.items.length).toBeGreaterThan(0);
    expect(out.items.length).toBeLessThan(100);
    expect(out.items[0].id).toBe(0);
    expect(out.truncation_hint).toMatch(/page_size/);
  });

  it('stays within the cap', () => {
    expect(renderSafe(big, 5_000).length).toBeLessThanOrEqual(5_000);
  });

  it('redacts secrets in kept items and in the page fields', () => {
    const withSecrets = { ...big, note: `MITP-API-KEY: ${FAKE_API_KEY}`, items: big.items.map((it) => ({ ...it, description: `${FAKE_JWT} ${it.description}` })) };
    const out = renderSafe(withSecrets, 5_000, [FAKE_API_KEY]);
    expect(out).not.toContain(FAKE_API_KEY);
    expect(out).not.toContain('eyJhbGci');
    expect(JSON.parse(out).note).toBe(`MITP-API-KEY: ${REDACTED}`);
    expect(JSON.parse(out).items[0].description.startsWith(REDACTED)).toBe(true);
  });

  describe('when the first item alone exceeds the cap', () => {
    const huge = { page: 3, pageSize: 50, totalCount: 120, items: [{ id: 1, description: 'q'.repeat(20_000) }, { id: 2, name: 'small' }] };

    it('returns that item cut as clearly marked text, never an empty page', () => {
      const out = renderSafe(huge, 5_000);
      expect(out.length).toBeLessThanOrEqual(5_000);
      const parsed = JSON.parse(out);
      expect(parsed).toMatchObject({ page: 3, pageSize: 50, totalCount: 120, truncated: true, returned_items: 0, total_items_in_page: 2 });
      expect(parsed.truncated_item).toMatch(/^\{"id":1,"description":"q+$/);
      expect(parsed.truncated_item.length).toBeGreaterThan(4_000);
      expect(parsed.truncation_hint).toMatch(/truncated_item/);
      expect(parsed.truncation_hint).not.toMatch(/at most 1\)/);
    });

    it('cuts after redaction and keeps the JSON escaping within the cap', () => {
      const tricky = { ...huge, items: [{ id: 1, description: `${'"\\\n'.repeat(3_000)} ${FAKE_API_KEY}`.repeat(3) }] };
      const out = renderSafe(tricky, 5_000, [FAKE_API_KEY]);
      expect(out.length).toBeLessThanOrEqual(5_000);
      expect(out).not.toContain(FAKE_API_KEY.slice(0, 12));
      expect(JSON.parse(out).truncated_item.length).toBeGreaterThan(0);
    });
  });

  it('shrinks a top-level array structurally too', () => {
    const arr = Array.from({ length: 100 }, (_, i) => ({ id: i, description: 'd'.repeat(200) }));
    const out = renderSafe(arr, 5_000);
    expect(out.length).toBeLessThanOrEqual(5_000);
    const parsed = JSON.parse(out);
    expect(parsed).toMatchObject({ truncated: true, total_items_in_page: 100 });
    expect(parsed.items.length).toBe(parsed.returned_items);
    expect(parsed.items.length).toBeGreaterThan(0);
  });

  it('falls back to text truncation for non-page values', () => {
    const out = renderSafe({ blob: 'z'.repeat(1000) }, 100);
    expect(out).toMatch(/\[truncated: \d+ more characters omitted/);
  });
});
