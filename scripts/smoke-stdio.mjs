#!/usr/bin/env node
// Spawns the built stdio server (dist/index.js) and checks the tool surface
// plus argument and key handling. Makes no network call: every tool call made
// here must be refused before any request (a traversal ID, then a malformed
// key). Upstream round-trips are covered by the mocked tests in src/__tests__.
// Usage: npm run build && npm run smoke
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const SMOKE_KEY = 'mitp-smoke-key-not-real-0000000000000';
const MALFORMED_KEY = 'malformed key with spaces';

const EXPECTED = [
  'myitprocess_clients_list',
  'myitprocess_findings_list',
  'myitprocess_initiatives_list',
  'myitprocess_meetings_list',
  'myitprocess_recommendations_configurations_list',
  'myitprocess_recommendations_list',
  'myitprocess_reviews_list',
  'myitprocess_reviews_overdue_categories_list',
  'myitprocess_users_list',
];

function fail(message) {
  console.error(`smoke-stdio: FAIL - ${message}`);
  process.exitCode = 1;
}

async function withServer(apiKey, fn) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['dist/index.js'],
    env: { PATH: process.env.PATH ?? '', LOG_LEVEL: 'error', MYITPROCESS_API_KEY: apiKey },
  });
  const client = new Client({ name: 'smoke', version: '0.0.0' });
  try {
    await client.connect(transport);
    await fn(client);
  } finally {
    await client.close().catch(() => {});
  }
}

const text = (result) => result.content?.[0]?.text ?? '';

try {
  let toolCount = 0;
  await withServer(SMOKE_KEY, async (client) => {
    const { tools } = await client.listTools();
    toolCount = tools.length;
    const names = tools.map((t) => t.name).sort();
    if (tools.length !== 9) fail(`expected 9 tools, got ${tools.length}`);
    if (JSON.stringify(names) !== JSON.stringify(EXPECTED)) fail(`tool names differ: ${names.join(', ')}`);
    if (!tools.every((t) => t.annotations?.readOnlyHint === true && t.annotations?.destructiveHint === false)) fail('a tool is not annotated read-only');

    const traversal = await client.callTool({ name: 'myitprocess_recommendations_configurations_list', arguments: { recommendation_id: '../users' } });
    if (!traversal.isError || !/recommendation_id/.test(text(traversal))) fail(`traversal ID was not refused: ${text(traversal).slice(0, 200)}`);

    const unknown = await client.callTool({ name: 'myitprocess_clients_delete', arguments: {} });
    if (!unknown.isError) fail('unknown tool did not error');
  });

  await withServer(MALFORMED_KEY, async (client) => {
    const refused = await client.callTool({ name: 'myitprocess_clients_list', arguments: {} });
    if (!refused.isError || !/myITprocess API key is malformed/.test(text(refused))) fail(`malformed key was not refused: ${text(refused).slice(0, 200)}`);
    if (text(refused).includes(MALFORMED_KEY)) fail('key leaked into tool output');
  });

  if (!process.exitCode) console.log(`smoke-stdio: OK (${toolCount} read-only tools; traversal ID and malformed key refused without a network call)`);
} catch (err) {
  fail(err instanceof Error ? err.message : String(err));
}
