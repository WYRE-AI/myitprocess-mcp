import { describe, expect, it } from 'vitest';
import { maxUpstreamBytes } from '../config.js';
import { redactText, redactValue, REDACTED, renderSafe } from '../redact.js';
import { FAKE_API_KEY } from './helpers.js';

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

  it('falls back to text truncation for non-page values', () => {
    const out = renderSafe({ blob: 'z'.repeat(1000) }, 100);
    expect(out).toMatch(/\[truncated: \d+ more characters omitted/);
  });
});
