import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveCredentials, runWithCredentials } from '../client.js';
import { lockGatewayMode, resetGatewayLock } from '../config.js';
import { createServer } from '../server.js';
import { getDefaultToolset } from '../tools/index.js';
import { logger } from '../utils/logger.js';
import { VERSION } from '../version.js';
import { always, API_HOST, FAKE_API_KEY, FAKE_ENV_API_KEY, jsonResponse, mockMyITprocess, page, textOf } from './helpers.js';

const CLIENTS = 'myitprocess_clients_list';

let logSpy: ReturnType<typeof vi.spyOn>;
const logged = () => logSpy.mock.calls.map((c) => c.map(String).join(' ')).join('\n');

beforeEach(() => {
  process.env.MYITPROCESS_API_KEY = FAKE_API_KEY;
  process.env.LOG_LEVEL = 'debug';
  logSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  logSpy.mockRestore();
  resetGatewayLock();
  for (const k of ['MYITPROCESS_API_KEY', 'AUTH_MODE']) delete process.env[k];
  process.env.LOG_LEVEL = 'error';
});

describe('upstream request', () => {
  it('sends exactly MITP-API-KEY, accept, user-agent with redirect: manual to the fixed host', async () => {
    const { calls } = mockMyITprocess([always(() => page([{ id: 'c1', name: 'Client A' }]))]);
    const res = await getDefaultToolset().dispatch(CLIENTS, {});
    expect(res.isError, textOf(res)).toBeFalsy();
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe('GET');
    expect(calls[0].headers).toEqual({
      'mitp-api-key': FAKE_API_KEY,
      accept: 'application/json',
      'user-agent': `myitprocess-mcp/${VERSION}`,
    });
    expect(calls[0].redirect).toBe('manual');
    expect(calls[0].url.protocol).toBe('https:');
    expect(calls[0].url.host).toBe(API_HOST);
    expect(calls[0].url.pathname).toBe('/public-api/v1/clients');
  });

  it('reports the package version in user-agent', () => {
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+/);
  });
});

describe('api key validation', () => {
  it.each(['key with space', 'key\r\nX-Injected: 1', 'tab\tkey', 'ünïcode-key-1234', 'short'])(
    'rejects %j without calling upstream and without echoing it',
    async (key) => {
      process.env.MYITPROCESS_API_KEY = key;
      const { calls } = mockMyITprocess([always(() => page([]))]);
      const res = await getDefaultToolset().dispatch(CLIENTS, {});
      expect(res.isError).toBe(true);
      expect(textOf(res)).toMatch(/myITprocess API key/);
      expect(textOf(res)).not.toContain(key);
      expect(textOf(res)).not.toContain('X-Injected');
      expect(calls).toHaveLength(0);
    },
  );

  it('reports a missing key clearly in stdio mode', async () => {
    delete process.env.MYITPROCESS_API_KEY;
    const { calls } = mockMyITprocess();
    const res = await getDefaultToolset().dispatch(CLIENTS, {});
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/MYITPROCESS_API_KEY/);
    expect(calls).toHaveLength(0);
  });
});

describe('redirects', () => {
  it.each([301, 302, 303, 307, 308])('refuses HTTP %i and never follows Location', async (status) => {
    const { calls } = mockMyITprocess([always(() => new Response(null, { status, headers: { location: 'https://evil.example.net/steal' } }))]);
    const res = await getDefaultToolset().dispatch(CLIENTS, {});
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(new RegExp(`redirect \\(HTTP ${status}\\)`));
    expect(calls).toHaveLength(1);
    expect(calls[0].url.host).toBe(API_HOST);
  });
});

describe('error mapping', () => {
  it('401 surfaces the vendor message and an API-key hint', async () => {
    mockMyITprocess([always(() => jsonResponse({ message: 'Invalid Api Key. Access Denied.' }, 401))]);
    const res = await getDefaultToolset().dispatch(CLIENTS, {});
    expect(res.isError).toBe(true);
    const text = textOf(res);
    expect(text).toMatch(/HTTP 401/);
    expect(text).toMatch(/API key is invalid, revoked, or missing/);
    expect(text).toContain('Invalid Api Key. Access Denied.');
  });

  it('400 lists the fields of the vendor validation-error array', async () => {
    mockMyITprocess([always(() => jsonResponse([{ field: 'queryFilters' }, { field: 'sortingRules' }], 400))]);
    const res = await getDefaultToolset().dispatch(CLIENTS, {});
    expect(textOf(res)).toMatch(/HTTP 400/);
    expect(textOf(res)).toMatch(/invalid fields: queryFilters, sortingRules/);
  });

  it('400 ASP.NET problem details keep title and traceId as the request id', async () => {
    mockMyITprocess([
      always(() => jsonResponse({ title: 'One or more validation errors occurred.', status: 400, traceId: '00-abc123-def456-00' }, 400)),
    ]);
    const res = await getDefaultToolset().dispatch(CLIENTS, {});
    expect(textOf(res)).toContain('One or more validation errors occurred.');
    expect(textOf(res)).toContain('(request id: 00-abc123-def456-00)');
  });

  it('500 surfaces the vendor request id from the x-request-id header', async () => {
    mockMyITprocess([always(() => jsonResponse({ message: 'boom' }, 500, { 'x-request-id': 'req-hdr-500' }))]);
    const res = await getDefaultToolset().dispatch(CLIENTS, {});
    expect(textOf(res)).toMatch(/HTTP 500/);
    expect(textOf(res)).toContain('boom');
    expect(textOf(res)).toContain('(request id: req-hdr-500)');
  });

  it('429 reports the shared 50 requests/minute limit and Retry-After, and does not retry', async () => {
    const { calls } = mockMyITprocess([always(() => jsonResponse({ message: 'Too many requests' }, 429, { 'retry-after': '17' }))]);
    const res = await getDefaultToolset().dispatch(CLIENTS, {});
    expect(textOf(res)).toMatch(/HTTP 429/);
    expect(textOf(res)).toMatch(/50 requests per minute/);
    expect(textOf(res)).toMatch(/Retry after 17s/);
    expect(calls).toHaveLength(1);
  });

  it('404 says not found', async () => {
    mockMyITprocess([always(() => new Response('', { status: 404 }))]);
    const res = await getDefaultToolset().dispatch(CLIENTS, {});
    expect(textOf(res)).toMatch(/HTTP 404.*not found/i);
  });

  it('handles a non-JSON error body', async () => {
    mockMyITprocess([always(() => new Response('<html>Bad gateway</html>', { status: 502, headers: { 'request-id': 'req-hdr-502' } }))]);
    const res = await getDefaultToolset().dispatch(CLIENTS, {});
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/HTTP 502/);
    expect(textOf(res)).toContain('(request id: req-hdr-502)');
  });

  it('a non-JSON success body is an error', async () => {
    mockMyITprocess([always(() => new Response('<html>login</html>', { status: 200 }))]);
    const res = await getDefaultToolset().dispatch(CLIENTS, {});
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/non-JSON/);
  });

  it('maps a network failure to a clear error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
    const res = await getDefaultToolset().dispatch(CLIENTS, {});
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/could not reach/i);
  });

  it('refuses an oversized upstream body', async () => {
    mockMyITprocess([always(() => new Response('x', { status: 200, headers: { 'content-length': String(64 * 1024 * 1024) } }))]);
    const res = await getDefaultToolset().dispatch(CLIENTS, {});
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/exceeded \d+ bytes/);
  });
});

describe('the api key never leaks', () => {
  it('is redacted when the vendor echoes it in an error message, and absent from logs', async () => {
    mockMyITprocess([always(() => jsonResponse({ message: `Invalid Api Key ${FAKE_API_KEY}. Access Denied.` }, 401))]);
    const res = await getDefaultToolset().dispatch(CLIENTS, {});
    expect(res.isError).toBe(true);
    expect(textOf(res)).not.toContain(FAKE_API_KEY);
    expect(textOf(res)).toContain('[REDACTED]');
    expect(logged()).not.toContain(FAKE_API_KEY);
  });

  it('is redacted from successful output that happens to contain it', async () => {
    mockMyITprocess([always(() => page([{ id: 'c1', name: `note ${FAKE_API_KEY}` }]))]);
    const res = await getDefaultToolset().dispatch(CLIENTS, {});
    expect(textOf(res)).not.toContain(FAKE_API_KEY);
  });

  it('a gateway (header) key is redacted from errors and logs too', async () => {
    const GATEWAY_KEY = 'gw-tenant-key-9d8e7f6a5b4c3d2e1f00';
    lockGatewayMode();
    delete process.env.MYITPROCESS_API_KEY;
    mockMyITprocess([always(() => jsonResponse({ message: `boom ${GATEWAY_KEY}` }, 500))]);
    const res = await runWithCredentials({ apiKey: GATEWAY_KEY }, () => getDefaultToolset().dispatch(CLIENTS, {}));
    expect(textOf(res)).not.toContain(GATEWAY_KEY);
    expect(logged()).not.toContain(GATEWAY_KEY);
  });

  it('the logger redacts the per-request gateway key by exact match', () => {
    const GATEWAY_KEY = 'gw-short-key-42';
    lockGatewayMode();
    delete process.env.MYITPROCESS_API_KEY;
    runWithCredentials({ apiKey: GATEWAY_KEY }, () => {
      logger.warn(`message with ${GATEWAY_KEY}`, { echoed: GATEWAY_KEY });
    });
    expect(logSpy).toHaveBeenCalled();
    expect(logged()).not.toContain(GATEWAY_KEY);
    expect(logged()).toContain('[REDACTED]');
  });

  it('an unexpected internal error never echoes raw error text', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error(`socket closed for ${FAKE_API_KEY}`); }));
    const res = await getDefaultToolset().dispatch(CLIENTS, {});
    expect(res.isError).toBe(true);
    expect(textOf(res)).not.toContain(FAKE_API_KEY);
    expect(logged()).not.toContain(FAKE_API_KEY);
  });

  it('nothing logged during a full successful call contains the key', async () => {
    mockMyITprocess([always(() => page([]))]);
    await getDefaultToolset().dispatch(CLIENTS, {});
    expect(logSpy).toHaveBeenCalled();
    expect(logged()).not.toContain(FAKE_API_KEY);
  });
});

describe('credential source', () => {
  it('stdio/env mode reads MYITPROCESS_API_KEY', () => {
    expect(resolveCredentials()).toEqual({ apiKey: FAKE_API_KEY });
  });

  it('gateway mode never falls back to the environment', async () => {
    process.env.MYITPROCESS_API_KEY = FAKE_ENV_API_KEY;
    process.env.AUTH_MODE = 'gateway';
    expect(() => resolveCredentials()).toThrow(/X-MyITprocess-Api-Key/);
    const { calls } = mockMyITprocess([always(() => page([]))]);
    const res = await getDefaultToolset().dispatch(CLIENTS, {});
    expect(res.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it('gateway mode uses the per-request key, not env', async () => {
    process.env.MYITPROCESS_API_KEY = FAKE_ENV_API_KEY;
    lockGatewayMode();
    const { calls } = mockMyITprocess([always(() => page([]))]);
    const res = await runWithCredentials({ apiKey: FAKE_API_KEY }, () => getDefaultToolset().dispatch(CLIENTS, {}));
    expect(res.isError).toBeFalsy();
    expect(calls[0].headers['mitp-api-key']).toBe(FAKE_API_KEY);
  });
});

describe('end to end over MCP (mocked upstream)', () => {
  it('tools/list returns 9 read-only tools and tools/call round-trips a read', async () => {
    const { calls } = mockMyITprocess([
      (call) =>
        call.url.pathname === '/public-api/v1/recommendations'
          ? page([{ id: 501, name: 'Replace firewall', status: 'Accepted', priority: 'High', client: { id: 'c-1', name: 'Client A' } }], {
              page: 2,
              pageSize: 25,
              totalCount: 26,
            })
          : undefined,
    ]);
    const server = createServer(getDefaultToolset());
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: 'e2e', version: '0.0.0' });
    await client.connect(clientSide);
    try {
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(9);
      expect(tools.every((t) => t.annotations?.readOnlyHint === true && t.annotations?.destructiveHint === false)).toBe(true);

      const result = (await client.callTool({
        name: 'myitprocess_recommendations_list',
        arguments: { page: 2, page_size: 25, filters: [{ field: 'status', predicate: 'equal', condition: 'Accepted' }] },
      })) as { isError?: boolean; content: Array<{ type: string; text: string }> };
      expect(result.isError).toBeFalsy();
      const body = JSON.parse(result.content[0].text);
      expect(body).toMatchObject({ page: 2, pageSize: 25, totalCount: 26 });
      expect(body.items[0]).toMatchObject({ id: 501, name: 'Replace firewall', client: { name: 'Client A' } });
      expect(calls).toHaveLength(1);
      expect(calls[0].url.searchParams.get('page')).toBe('2');
      expect(calls[0].url.searchParams.get('pageSize')).toBe('25');
      expect(calls[0].url.searchParams.getAll('queryFilters')).toEqual(['{"field":"status","predicate":"equal","condition":"Accepted"}']);
    } finally {
      await client.close();
      await server.close();
    }
  });
});
