import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../server/app.mjs';

export const TOKEN = 'test-token-123';

export const offlineFetch = async () => { throw new Error('offline'); };

export async function startApp(opts = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'forma-studio-test-'));
  const app = await createApp({ token: TOKEN, dataDir, fetchImpl: offlineFetch, log: () => {}, ...opts });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const ctx = {
    app,
    base,
    dataDir,
    req: (path, init = {}) => fetch(base + path, { ...init, headers: { Authorization: `Bearer ${TOKEN}`, ...(init.headers || {}) } }),
    async close() {
      await ctx.app?.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
  return ctx;
}

export async function mcpClient(base, token = TOKEN) {
  const client = new Client({ name: 'forma-studio-test', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } });
  await client.connect(transport);
  return client;
}

export const textOf = r => r.content.filter(c => c.type === 'text').map(c => c.text).join('\n');
