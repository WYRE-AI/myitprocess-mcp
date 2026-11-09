import { vi } from 'vitest';
import type { CallToolResult } from '../tools/types.js';

/**
 * Every fake credential used by the test suite lives here. .gitleaks.toml
 * allowlists these exact strings and nothing broader.
 */
export const FAKE_API_KEY = 'mitp-test-key-not-real-7f3c9a1e5b2d8046';
export const FAKE_ENV_API_KEY = 'mitp-env-key-must-not-be-used-00000000';
export const FAKE_S2S_SECRET = 'test-s2s-7Hq2Lw9Zr4Kx8Mv3Nb6Pc1Td5Fg0Yj';
/** Unsigned example JWTs, joined at runtime so the source never holds a token-shaped literal for secret scanners to flag. */
export const FAKE_JWT = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', 'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c'].join('.');
export const FAKE_JWT_2 = ['eyJ0eXAiOiJKV1QifQ', 'eyJvaWQiOiJhYmNkZWZnaCJ9', 'Zm9vYmFyYmF6cXV4cXV1eA'].join('.');

export const API_HOST = 'reporting.live.myitprocess.com';
export const API_PREFIX = '/public-api/v1';

export function textOf(result: CallToolResult): string {
  const block = result.content?.[0];
  if (!block || block.type !== 'text') throw new Error(`Expected text content, got ${JSON.stringify(block)}`);
  return block.text;
}

export function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

/** A list page in the shape every myITprocess list endpoint returns. */
export function page(items: unknown[], extra: { page?: number; pageSize?: number; totalCount?: number } = {}): Response {
  return jsonResponse({ page: extra.page ?? 1, pageSize: extra.pageSize ?? 100, totalCount: extra.totalCount ?? items.length, items });
}

export interface RecordedCall {
  method: string;
  url: URL;
  headers: Record<string, string>;
  redirect: RequestRedirect | undefined;
}

export type Route = (call: RecordedCall) => Response | undefined | Promise<Response | undefined>;

/**
 * Stubs globalThis.fetch as the myITprocess API. Unmatched requests answer
 * 599 so a wrong path fails the test loudly instead of looking like a vendor 404.
 */
export function mockMyITprocess(routes: Route[] = []) {
  const calls: RecordedCall[] = [];
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => {
      headers[key] = value;
    });
    const call: RecordedCall = { method: init?.method ?? 'GET', url, headers, redirect: init?.redirect };
    calls.push(call);
    for (const route of routes) {
      const response = await route(call);
      if (response) return response;
    }
    return new Response(`unmatched ${call.method} ${url.pathname}`, { status: 599 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, fetchMock };
}

/** Answers every request with the given response factory. */
export function always(respond: (call: RecordedCall) => Response): Route {
  return (call) => respond(call);
}

/** Decoded repeated query values, e.g. every `queryFilters` entry parsed as JSON. */
export function jsonParams(url: URL, name: string): unknown[] {
  return url.searchParams.getAll(name).map((v) => JSON.parse(v) as unknown);
}
