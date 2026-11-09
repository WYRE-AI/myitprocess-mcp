import { describe, expect, it } from 'vitest';
import { redactText, renderSafe } from '../redact.js';

/**
 * Redaction runs on vendor text (notes, descriptions, summaries) that the
 * MSP's own users or their clients can write, so every pattern must be linear
 * in the input. Each adversarial input is timed at ~1M and ~4M characters:
 * a linear scanner takes a few milliseconds and scales ~4x; a backtracking
 * regex takes minutes and scales ~16x.
 */

const M = 1_000_000;

/** `unit` repeated to exactly n characters. */
const fill = (unit: string, n: number) => unit.repeat(Math.ceil(n / unit.length)).slice(0, n);

/** Best of three runs, in milliseconds. */
function time(fn: () => unknown): number {
  let best = Infinity;
  for (let i = 0; i < 3; i++) {
    const t = performance.now();
    fn();
    best = Math.min(best, performance.now() - t);
  }
  return best;
}

function expectLinear(run: (n: number) => unknown): void {
  const t1 = time(() => run(M));
  const t4 = time(() => run(4 * M));
  expect(t4, `4M took ${t4.toFixed(1)} ms`).toBeLessThan(500);
  // Floor the 1M time at 1 ms so timer noise on a very fast run cannot fail the ratio.
  expect(t4 / Math.max(t1, 1), `1M ${t1.toFixed(1)} ms, 4M ${t4.toFixed(1)} ms`).toBeLessThan(8);
}

const TEXT_CASES: Array<[string, (n: number) => string]> = [
  ['"-eyJ" repeated (a JWT start after every dash)', (n) => fill('-eyJ', n)],
  ['"eyJ" repeated', (n) => fill('eyJ', n)],
  ['dotted JWT-shaped chain', (n) => fill('eyJhbGciOiJ.eyJzdWIiOiJ.c2lnbmF0dXJl.', n)],
  ['JWT-shaped chain glued without separators', (n) => fill('eyJhbGciOiJ.eyJzdWIiOiJ.c2lnbmF0dXJl', n)],
  ['dots only (many empty segments)', (n) => '.'.repeat(n)],
  ['short dotted segments', (n) => fill('eyJ.a.', n)],
  ['MITP-API-KEY then whitespace, no value', (n) => 'MITP-API-KEY' + ' '.repeat(n)],
  ['MITP-API-KEY: then whitespace, no value', (n) => 'MITP-API-KEY:' + ' '.repeat(n)],
  ['"mitp-api-key" names repeated', (n) => fill('mitp-api-key ', n)],
  ['x-myitprocess-api-key with quotes repeated', (n) => fill('x-myitprocess-api-key"\'', n)],
  ['Bearer then whitespace, no token', (n) => 'Bearer' + '\t'.repeat(n)],
  ['"Bearer " repeated', (n) => fill('Bearer ', n)],
  ['"=" run after a bearer token', (n) => 'Bearer x' + '='.repeat(n)],
];

describe('redaction runs in linear time', () => {
  it.each(TEXT_CASES)('redactText: %s', (_name, make) => {
    const inputs = new Map([M, 4 * M].map((n) => [n, make(n)]));
    expectLinear((n) => redactText(inputs.get(n)!));
  }, 30_000);

  it('renderSafe: one oversized list item made of "-eyJ"', () => {
    const pages = new Map([M, 4 * M].map((n) => [n, { page: 1, pageSize: 100, totalCount: 1, items: [{ id: 1, notes: fill('-eyJ', n) }] }]));
    expectLinear((n) => renderSafe(pages.get(n)!, 60_000));
  }, 30_000);

  it('renderSafe: many list items made of "-eyJ" (binary search over items)', () => {
    const page = (n: number) => ({
      page: 1,
      pageSize: 100,
      totalCount: 100,
      items: Array.from({ length: 100 }, (_, i) => ({ id: i, notes: fill('-eyJ', n / 100) })),
    });
    const pages = new Map([M, 4 * M].map((n) => [n, page(n)]));
    expectLinear((n) => renderSafe(pages.get(n)!, 60_000));
  }, 30_000);

  it('renderSafe: a plain string', () => {
    const inputs = new Map([M, 4 * M].map((n) => [n, fill('-eyJ', n)]));
    expectLinear((n) => renderSafe(inputs.get(n)!, 60_000));
  }, 30_000);
});
