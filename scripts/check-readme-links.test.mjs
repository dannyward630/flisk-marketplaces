import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkUrl, linksIn, temporaryOutage } from './check-readme-links.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url));

test('the README no longer points at unpublished hosts or a missing repo', () => {
  const markdown = readFileSync(`${REPO}README.md`, 'utf8');
  const urls = linksIn(markdown);
  for (const host of ['glossary.flisk.si', 'roast.flisk.si', 'match.flisk.si', 'tagline.flisk.si', 'links.flisk.si', 'helpdock.flisk.sh', 'github.com/flisk-sh/app-factory']) {
    assert.equal(urls.some((url) => url.includes(host)), false, `README still links ${host}`);
  }
  for (const host of ['glossary.flisk.si', 'roast.flisk.si', 'match.flisk.si', 'tagline.flisk.si', 'links.flisk.si']) {
    assert.ok(markdown.includes(`\`${host}\` (not published)`), `README should name ${host} as unpublished`);
  }
});

test('linksIn keeps only flisk hosts and org repos', () => {
  const urls = linksIn([
    '[app](https://build.flisk.si/)',
    '[mcp](https://citable.flisk.si/mcp)',
    '[repo](https://github.com/flisk-sh/citable).',
    '[third party](https://toolradar.com/tools/citable)',
    '[other org](https://github.com/other/repo)',
  ].join('\n'));
  assert.deepEqual(urls, ['https://build.flisk.si/', 'https://citable.flisk.si/mcp', 'https://github.com/flisk-sh/citable']);
});

test('website checks try HEAD then GET and fail on dead paths', async () => {
  const fake = async (url, init) => {
    if (url.includes('dead')) return new Response(null, { status: 404 });
    return new Response(null, { status: init.method === 'HEAD' ? 404 : 200 });
  };
  assert.equal((await checkUrl('https://build.flisk.si/', fake)).ok, true);
  assert.equal((await checkUrl('https://dead.flisk.si/', fake)).ok, false);
});

const initialized = { jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-03-26', serverInfo: { name: 'citable' } } };
const mcp = 'https://citable.flisk.si/mcp';
test('MCP checks negotiate initialize with POST even when GET is forbidden', async () => {
  const fake = async (_url, init) => {
    if (init.method !== 'POST') return new Response(null, { status: 403 });
    assert.match(init.headers.accept, /application\/json/);
    assert.match(init.headers.accept, /text\/event-stream/);
    assert.equal(JSON.parse(init.body).method, 'initialize');
    return Response.json(initialized);
  };
  const result = await checkUrl(mcp, fake);
  assert.equal(result.ok, true);
  assert.equal(result.status, 200);
});

test('MCP checks accept an initialize response in an SSE message', async () => {
  const fake = async () => new Response('event: message\r\ndata: ' + JSON.stringify(initialized) + '\r\n\r\n', {
    headers: { 'content-type': 'text/event-stream' },
  });
  assert.equal((await checkUrl(mcp, fake)).ok, true);
});

test('MCP checks fail on a 405 or an unrelated 200', async () => {
  assert.equal((await checkUrl(mcp, async () => new Response(null, { status: 405 }))).ok, false);
  assert.equal((await checkUrl(mcp, async () => new Response('<h1>Welcome</h1>'))).ok, false);
  assert.equal((await checkUrl(mcp, async () => Response.json({ ...initialized, id: 2 }))).ok, false);
});

test('Helpdock accepts the published pause only before expiry and only for its 503', async () => {
  const url = 'https://helpdock.flisk.si/mcp';
  const now = new Date('2026-12-06T12:00:00Z');
  const expiry = new Date('2027-01-01T00:00:00Z');
  const planned = async () => new Response(null, { status: 503, headers: { 'retry-after': expiry.toUTCString() } });
  const unplanned = async () => new Response(null, { status: 503 });
  assert.ok(temporaryOutage(url, now));
  assert.equal(temporaryOutage(url, expiry), null);
  assert.equal(temporaryOutage(mcp, now), null);
  assert.equal((await checkUrl(url, planned, now)).ok, true);
  assert.equal((await checkUrl(url, planned, expiry)).ok, false);
  assert.equal((await checkUrl(url, unplanned, now)).ok, false);
});
