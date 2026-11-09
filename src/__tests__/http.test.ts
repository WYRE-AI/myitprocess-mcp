import { createHmac } from 'node:crypto';
import type { Server } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveCredentials } from '../client.js';
import { isGatewayMode, resetGatewayLock } from '../config.js';
import { resolveHttpConfig, s2sSecretProblem, startHttpServer, StartupError, type HttpConfig } from '../http.js';
import { resetToolsets } from '../tools/index.js';
import { FAKE_API_KEY, FAKE_ENV_API_KEY, FAKE_S2S_SECRET, page } from './helpers.js';

const ENV_KEYS = [
  'AUTH_MODE',
  'CONDUIT_S2S_SECRET',
  'MCP_ALLOW_INSECURE_DEV',
  'MCP_HTTP_HOST',
  'MCP_HTTP_PORT',
  'MCP_ALLOWED_HOSTS',
  'MYITPROCESS_API_KEY',
  'MYITPROCESS_TOOL_TIERS',
];
const saved = new Map(ENV_KEYS.map((k) => [k, process.env[k]]));
const servers: Server[] = [];
const realFetch = globalThis.fetch;

beforeEach(() => {
  for (const k of ENV_KEYS) delete process.env[k];
});
afterEach(async () => {
  vi.unstubAllGlobals();
  resetGatewayLock();
  resetToolsets();
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});
afterAll(() => {
  for (const [k, v] of saved) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

function mint(secret: string, t = Math.floor(Date.now() / 1000)): string {
  return `t=${t},v1=${createHmac('sha256', secret).update(`t=${t}`).digest('hex')}`;
}

async function listen(overrides: Partial<HttpConfig> = {}): Promise<number> {
  const config: HttpConfig = { s2sSecret: FAKE_S2S_SECRET, host: '127.0.0.1', port: 0, authMode: 'gateway', allowedHosts: null, ...overrides };
  const server = await startHttpServer(config);
  servers.push(server);
  return (server.address() as AddressInfo).port;
}

const listTools = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
const callClients = JSON.stringify({
  jsonrpc: '2.0',
  id: 2,
  method: 'tools/call',
  params: { name: 'myitprocess_clients_list', arguments: { page_size: 5 } },
});

const gatewayHeaders = { 'x-myitprocess-api-key': FAKE_API_KEY };

function post(port: number, body: string, headers: Record<string, string> = {}, path = '/mcp') {
  return realFetch(`http://127.0.0.1:${port}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body,
  });
}

/** Loopback traffic goes to the real fetch (the server under test); myITprocess traffic is recorded and mocked. */
function stubVendorOnly() {
  const upstream: Array<{ path: string; apiKey: string | null }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.hostname === '127.0.0.1') return realFetch(input, init);
      upstream.push({ path: url.pathname, apiKey: new Headers(init?.headers).get('mitp-api-key') });
      return page([{ id: 'c-1', name: 'Client A' }]);
    }),
  );
  return upstream;
}

type RpcResult = { result: { tools?: Array<{ name: string }>; content?: Array<{ text: string }>; isError?: boolean } };

describe('resolveHttpConfig (startup fails closed)', () => {
  it('refuses an empty S2S secret (the container default)', () => {
    // Mirrors the Dockerfile ENV with no CONDUIT_S2S_SECRET supplied.
    expect(() =>
      resolveHttpConfig({ MCP_TRANSPORT: 'http', MCP_HTTP_PORT: '8080', MCP_HTTP_HOST: '0.0.0.0', AUTH_MODE: 'gateway', MYITPROCESS_TOOL_TIERS: 'read' }),
    ).toThrow(/CONDUIT_S2S_SECRET is empty/);
  });

  it.each([
    ['changeme', /placeholder/],
    ['replace-with-a-real-secret-0123456789abcdef', /placeholder/],
    ['unknown', /shorter than 32/],
    ['short-but-random-Xy7', /shorter than 32/],
    ['a'.repeat(64), /repeated/],
    ['abcd'.repeat(10), /repeated/],
  ])('refuses weak secret %j', (secret, why) => {
    expect(s2sSecretProblem(secret)).toMatch(why);
    expect(() => resolveHttpConfig({ CONDUIT_S2S_SECRET: secret, AUTH_MODE: 'gateway' })).toThrow(StartupError);
  });

  it('a startup error never echoes the secret', () => {
    const secret = 'short-but-random-Xy7';
    try {
      resolveHttpConfig({ CONDUIT_S2S_SECRET: secret, AUTH_MODE: 'gateway' });
      expect.unreachable();
    } catch (err) {
      expect((err as Error).message).not.toContain(secret);
    }
  });

  it('accepts a strong secret and defaults to 127.0.0.1:8080', () => {
    expect(resolveHttpConfig({ CONDUIT_S2S_SECRET: FAKE_S2S_SECRET, AUTH_MODE: 'gateway' })).toMatchObject({
      host: '127.0.0.1',
      port: 8080,
      authMode: 'gateway',
      allowedHosts: null,
    });
  });

  it('insecure dev mode always binds loopback and still refuses a placeholder', () => {
    expect(resolveHttpConfig({ MCP_ALLOW_INSECURE_DEV: '1', MCP_HTTP_HOST: '0.0.0.0', AUTH_MODE: 'gateway' })).toMatchObject({ host: '127.0.0.1', s2sSecret: '' });
    expect(() => resolveHttpConfig({ MCP_ALLOW_INSECURE_DEV: '1', CONDUIT_S2S_SECRET: 'changeme' })).toThrow(StartupError);
  });

  it('env mode requires a usable key in MYITPROCESS_API_KEY and never echoes it', () => {
    const base = { CONDUIT_S2S_SECRET: FAKE_S2S_SECRET, AUTH_MODE: 'env' };
    expect(() => resolveHttpConfig(base)).toThrow(/MYITPROCESS_API_KEY/);
    const bad = 'bad key with spaces 1234';
    expect(() => resolveHttpConfig({ ...base, MYITPROCESS_API_KEY: bad })).toThrow(/not usable/);
    try {
      resolveHttpConfig({ ...base, MYITPROCESS_API_KEY: bad });
    } catch (err) {
      expect((err as Error).message).not.toContain(bad);
    }
    expect(() => resolveHttpConfig({ ...base, MYITPROCESS_API_KEY: FAKE_API_KEY })).not.toThrow();
  });

  it('rejects unknown AUTH_MODE', () => {
    expect(() => resolveHttpConfig({ CONDUIT_S2S_SECRET: FAKE_S2S_SECRET, AUTH_MODE: 'gatway' })).toThrow(/AUTH_MODE/);
  });

  it.each([' gateway', 'GATEWAY', '\tGateway\n'])('padded/cased AUTH_MODE %j is gateway at startup and per request', (raw) => {
    expect(resolveHttpConfig({ CONDUIT_S2S_SECRET: FAKE_S2S_SECRET, AUTH_MODE: raw }).authMode).toBe('gateway');
    process.env.AUTH_MODE = raw;
    process.env.MYITPROCESS_API_KEY = FAKE_ENV_API_KEY;
    expect(isGatewayMode()).toBe(true);
    expect(() => resolveCredentials()).toThrow(/X-MyITprocess-Api-Key/);
  });

  it('an unparseable AUTH_MODE at request time fails closed (treated as gateway)', () => {
    process.env.AUTH_MODE = 'gatway';
    process.env.MYITPROCESS_API_KEY = FAKE_ENV_API_KEY;
    expect(() => resolveCredentials()).toThrow(/X-MyITprocess-Api-Key/);
  });
});

describe('HTTP transport', () => {
  it('/health is open and reveals no credentials', async () => {
    process.env.MYITPROCESS_API_KEY = FAKE_ENV_API_KEY;
    const port = await listen();
    const res = await realFetch(`http://127.0.0.1:${port}/health`);
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(JSON.parse(body)).toMatchObject({ status: 'ok', mode: 'gateway' });
    expect(body).not.toContain(FAKE_ENV_API_KEY);
  });

  it.each(['//h:99999/', '//[zz]/mcp', 'http://h:99999/mcp'])('answers a malformed request target %j with 400 and stays up', async (target) => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      const port = await listen();
      const raw = await new Promise<string>((resolve, reject) => {
        const socket = connect(port, '127.0.0.1', () => socket.end(`GET ${target} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`));
        let data = '';
        socket.setEncoding('utf8');
        socket.on('data', (chunk: string) => (data += chunk));
        socket.on('end', () => resolve(data));
        socket.on('error', reject);
      });
      await new Promise((r) => setImmediate(r));
      expect(unhandled.map(String)).toEqual([]);
      expect(raw.split('\r\n')[0]).toBe('HTTP/1.1 400 Bad Request');
      expect((await realFetch(`http://127.0.0.1:${port}/health`)).status).toBe(200);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('rejects /mcp without a valid S2S header', async () => {
    const port = await listen();
    expect((await post(port, listTools, gatewayHeaders)).status).toBe(401);
    expect((await post(port, listTools, { ...gatewayHeaders, 'x-gateway-s2s': mint('wrong-secret-wrong-secret-wrong-secret') })).status).toBe(401);
    expect((await post(port, listTools, { ...gatewayHeaders, 'x-gateway-s2s': mint(FAKE_S2S_SECRET, Math.floor(Date.now() / 1000) - 3600) })).status).toBe(401);
  });

  it('enforces MCP_ALLOWED_HOSTS', async () => {
    const port = await listen({ allowedHosts: new Set(['myitprocess-mcp.internal']) });
    expect((await post(port, listTools, { ...gatewayHeaders, 'x-gateway-s2s': mint(FAKE_S2S_SECRET) })).status).toBe(403);
  });

  it('rejects bodies over 1 MiB with 413', async () => {
    const port = await listen();
    const big = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { pad: 'x'.repeat(1024 * 1024) } });
    // The server answers 413 and drops the socket; the client may see the 413 or an EPIPE/reset mid-upload.
    const outcome = await post(port, big, { ...gatewayHeaders, 'x-gateway-s2s': mint(FAKE_S2S_SECRET) }).then(
      (res) => res.status,
      (err: Error & { cause?: { code?: string } }) => err.cause?.code,
    );
    expect([413, 'EPIPE', 'ECONNRESET']).toContain(outcome);
  });

  it('rejects non-POST methods', async () => {
    const port = await listen();
    const res = await realFetch(`http://127.0.0.1:${port}/mcp`, { method: 'GET', headers: { 'x-gateway-s2s': mint(FAKE_S2S_SECRET) } });
    expect(res.status).toBe(405);
  });

  it('gateway mode requires X-MyITprocess-Api-Key even when MYITPROCESS_API_KEY is set', async () => {
    process.env.MYITPROCESS_API_KEY = FAKE_ENV_API_KEY;
    const upstream = stubVendorOnly();
    const port = await listen();
    const res = await post(port, callClients, { 'x-gateway-s2s': mint(FAKE_S2S_SECRET) });
    expect(res.status).toBe(401);
    expect(await res.text()).toMatch(/X-MyITprocess-Api-Key/);
    expect(upstream).toEqual([]);
  });

  it('gateway mode sends the header key upstream as MITP-API-KEY and ignores env', async () => {
    process.env.AUTH_MODE = 'gateway';
    process.env.MYITPROCESS_API_KEY = FAKE_ENV_API_KEY;
    const upstream = stubVendorOnly();
    const port = await listen();
    const headers = { ...gatewayHeaders, 'x-gateway-s2s': mint(FAKE_S2S_SECRET) };

    const list = (await (await post(port, listTools, headers)).json()) as RpcResult;
    expect(list.result.tools).toHaveLength(9);

    const call = (await (await post(port, callClients, headers)).json()) as RpcResult;
    expect(call.result.isError).toBeFalsy();
    expect(call.result.content?.[0].text).toContain('Client A');
    expect(upstream).toEqual([{ path: '/public-api/v1/clients', apiKey: FAKE_API_KEY }]);
  });

  it('ignores any base-URL style header: the upstream host is fixed', async () => {
    const upstream: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(String(input));
        if (url.hostname === '127.0.0.1') return realFetch(input, init);
        upstream.push(url.origin);
        return page([]);
      }),
    );
    const port = await listen();
    await post(port, callClients, {
      ...gatewayHeaders,
      'x-gateway-s2s': mint(FAKE_S2S_SECRET),
      'x-myitprocess-base-url': 'https://evil.example.net',
    });
    expect(upstream).toEqual(['https://reporting.live.myitprocess.com']);
  });

  it('concurrent calls with different tenant keys each reach myITprocess with their own key', async () => {
    const tenants = Array.from({ length: 12 }, (_, i) => ({ key: `${FAKE_API_KEY}-tenant${i}`, client: `Tenant Client ${i}` }));
    const clientByKey = new Map(tenants.map((t) => [t.key, t.client]));
    const upstream: Array<string | null> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(String(input));
        if (url.hostname === '127.0.0.1') return realFetch(input, init);
        const apiKey = new Headers(init?.headers).get('mitp-api-key');
        upstream.push(apiKey);
        // Random delay so requests interleave and any shared-credential bug shows up as a mismatch.
        await new Promise((r) => setTimeout(r, Math.random() * 25));
        return page([{ id: 'c', name: clientByKey.get(apiKey ?? '') ?? 'UNKNOWN' }]);
      }),
    );
    const port = await listen();

    const results = await Promise.all(
      tenants.map(async (t) => {
        const res = await post(port, callClients, { 'x-myitprocess-api-key': t.key, 'x-gateway-s2s': mint(FAKE_S2S_SECRET) });
        return (await res.json()) as RpcResult;
      }),
    );

    results.forEach((r, i) => {
      expect(r.result.isError).toBeFalsy();
      expect(JSON.parse(r.result.content![0].text).items[0].name).toBe(tenants[i].client);
    });
    expect([...upstream].sort()).toEqual(tenants.map((t) => t.key).sort());
  });

  it('gateway mode rejects a malformed header key with a clear tool error and no upstream call', async () => {
    const upstream = stubVendorOnly();
    const port = await listen();
    const badKey = 'bad key with spaces 1234';
    const res = (await (await post(port, callClients, { 'x-myitprocess-api-key': badKey, 'x-gateway-s2s': mint(FAKE_S2S_SECRET) })).json()) as RpcResult;
    expect(res.result.isError).toBe(true);
    expect(res.result.content?.[0].text).toMatch(/myITprocess API key/);
    expect(res.result.content?.[0].text).not.toContain(badKey);
    expect(upstream).toEqual([]);
  });

  it('starting in gateway mode locks the process out of env credentials', async () => {
    await listen();
    process.env.MYITPROCESS_API_KEY = FAKE_ENV_API_KEY;
    expect(() => resolveCredentials()).toThrow(/X-MyITprocess-Api-Key/);
  });

  describe('X-Conduit-Tool-Tiers (reduce-only)', () => {
    async function listWith(port: number, extra: Record<string, string>): Promise<string[]> {
      const res = await post(port, listTools, { ...gatewayHeaders, 'x-gateway-s2s': mint(FAKE_S2S_SECRET), ...extra });
      expect(res.status).toBe(200);
      return ((await res.json()) as RpcResult).result.tools!.map((t) => t.name);
    }

    it('absent header or "read" exposes all 9 read tools', async () => {
      const port = await listen();
      expect(await listWith(port, {})).toHaveLength(9);
      expect(await listWith(port, { 'x-conduit-tool-tiers': 'read' })).toHaveLength(9);
      expect(await listWith(port, { 'x-conduit-tool-tiers': 'READ, write, admin' })).toHaveLength(9);
    });

    it('an empty or non-read header exposes zero tools and blocks calls', async () => {
      const upstream = stubVendorOnly();
      const port = await listen();
      expect(await listWith(port, { 'x-conduit-tool-tiers': '' })).toEqual([]);
      expect(await listWith(port, { 'x-conduit-tool-tiers': 'write,admin' })).toEqual([]);
      const res = (await (await post(port, callClients, { ...gatewayHeaders, 'x-gateway-s2s': mint(FAKE_S2S_SECRET), 'x-conduit-tool-tiers': '' })).json()) as RpcResult;
      expect(res.result.isError).toBe(true);
      expect(res.result.content?.[0].text).toBe('Error: Unknown tool: myitprocess_clients_list');
      expect(upstream).toEqual([]);
    });
  });
});
