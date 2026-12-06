// Checks the links this README makes promises about: every flisk.si/flisk.sh host and every github.com/flisk-sh
// repo. Third-party sites (Toolradar, Product Hunt, Claude) change independently of this repo and are out of scope.
// Run with `node scripts/check-readme-links.mjs`; importable helpers are used by check-readme-links.test.mjs.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { pathToFileURL } from 'node:url';

const REPO = fileURLToPath(new URL('..', import.meta.url));

// A service can be paused on purpose. Keep the expiry short: after it, the 503 is a failure again.
const TEMPORARY_OUTAGES = {
  'helpdock.flisk.si': {
    until: '2027-01-01T00:00:00.000Z',
    reason: 'Helpdock is paused until 2027-01-01 (Retry-After on the live 503).',
  },
};

export const OWNED_HOST = /^(?:[a-z0-9-]+\.flisk\.(?:si|sh)|github\.com)$/;

// Pull the URLs the README actually points at, dropping markdown punctuation.
export function linksIn(markdown) {
  return [
    ...new Set(
      [...markdown.matchAll(/https:\/\/[^\s<>"'`)\]}|]+/g)]
        .map(([url]) => url.replace(/[.,;:]+$/, ''))
        .filter((url) => {
          const host = new URL(url).hostname;
          return OWNED_HOST.test(host) && (host !== 'github.com' || url.startsWith('https://github.com/flisk-sh/'));
        }),
    ),
  ];
}

export function temporaryOutage(url, now = new Date()) {
  const host = new URL(url).hostname;
  const outage = TEMPORARY_OUTAGES[host];
  return outage && now.getTime() < Date.parse(outage.until) ? outage : null;
}

const initialize = {
  headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
  body: JSON.stringify({
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: {
      protocolVersion: '2025-03-26', capabilities: {},
      clientInfo: { name: 'flisk-readme-links', version: '1' },
    },
  }),
};

async function initialized(response) {
  const isReply = (message) => message?.jsonrpc === '2.0' && message.id === 1
    && typeof message.result?.protocolVersion === 'string' && typeof message.result?.serverInfo?.name === 'string';
  const type = response.headers.get('content-type')?.split(';')[0].trim();
  if (type === 'application/json') return isReply(await response.json());
  if (type !== 'text/event-stream') return false;
  const events = (await response.text()).split(/\r?\n\r?\n/);
  for (const event of events) {
    const data = event.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n');
    if (data && [JSON.parse(data)].flat().some(isReply)) return true;
  }
  return false;
}

// Browser links get a cheap HEAD and then GET. MCP links must answer the client's initial JSON-RPC request.
export async function checkUrl(url, fetchImpl = fetch, now = new Date()) {
  const target = new URL(url);
  const mcp = target.hostname !== 'github.com' && /^\/mcp\/?$/.test(target.pathname);
  const paused = temporaryOutage(url, now);
  let response;
  for (const method of (mcp ? ['POST'] : ['HEAD', 'GET'])) {
    try {
      response = await fetchImpl(url, {
        method, redirect: 'follow', signal: AbortSignal.timeout(12_000), ...(mcp ? initialize : {}),
      });
    } catch (error) {
      return { url, status: 0, ok: false, note: error.message };
    }
    if (response.status < 400) break;
  }

  const status = response.status;
  if (status === 503 && paused && Date.parse(response.headers.get('retry-after')) === Date.parse(paused.until)) {
    return { url, status, ok: true, note: paused.reason };
  }
  if (status >= 400) return { url, status, ok: false, note: `HTTP ${status}` };
  if (!mcp) return { url, status, ok: true, note: '' };
  const ok = await initialized(response).catch(() => false);
  return { url, status, ok, note: ok ? 'MCP initialize answered' : 'invalid MCP initialize response' };
}

export async function main(argv = process.argv.slice(2)) {
  const readme = argv[0] || `${REPO}README.md`;
  const markdown = await readFile(readme, 'utf8');
  const urls = linksIn(markdown);
  if (urls.length === 0) throw new Error('No flisk URLs found in the README; the checker is broken.');
  const results = await Promise.all(urls.map((url) => checkUrl(url)));
  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.status || 'DNS'} ${r.url}${r.note ? ` (${r.note})` : ''}`);
  console.log(`\n${results.length - failed.length}/${results.length} flisk links resolve.`);
  if (failed.length) throw new Error(`${failed.length} README link(s) do not resolve.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
