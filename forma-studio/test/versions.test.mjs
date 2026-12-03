import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { startApp, mcpClient, textOf } from './helpers.mjs';

const FAKE_NPM = fileURLToPath(new URL('./fixtures/fake-npm.mjs', import.meta.url));

function mockFetch(calls) {
  return async (url, init) => {
    calls.push({ url: String(url), headers: init?.headers || {} });
    const body = String(url).startsWith('https://registry.npmjs.org/')
      ? {
          'dist-tags': { latest: '0.5.0' },
          versions: { '0.0.0-stage': {}, '0.4.0': {}, '0.4.1': {}, '0.4.2': {}, '0.5.0': {} },
          time: { '0.4.0': '2026-12-01T10:00:00Z', '0.4.1': '2026-12-02T10:00:00Z', '0.4.2': '2026-12-03T00:00:00Z', '0.5.0': '2026-12-03T09:00:00Z' },
        }
      : [
          { tag_name: 'v0.5.0', body: '## New\n- faster booleans', published_at: '2026-12-03T09:01:00Z', html_url: 'https://github.com/wrong-nebula/forma/releases/tag/v0.5.0', draft: false, prerelease: false },
          { tag_name: 'v0.4.2', body: 'Relicensed', published_at: '2026-12-03T00:57:41Z', html_url: 'https://github.com/wrong-nebula/forma/releases/tag/v0.4.2' },
          { tag_name: 'v0.6.0', body: 'draft', draft: true },
        ];
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
}

test('lists versions from npm and GitHub with caching', async () => {
  const calls = [];
  const t = await startApp({ fetchImpl: mockFetch(calls), githubToken: 'ghtok', npmBin: FAKE_NPM });
  try {
    const v = await (await t.req('/versions')).json();
    assert.equal(v.active, '0.4.2');
    assert.equal(v.bundled, '0.4.2');
    assert.deepEqual(v.installed, ['0.4.2']);
    assert.equal(v.latest, '0.5.0');
    assert.equal(v.updateAvailable, true);
    assert.deepEqual(v.available.map(x => x.version), ['0.5.0', '0.4.2', '0.4.1', '0.4.0']);
    assert.equal(v.available[0].notes, '## New\n- faster booleans');
    assert.equal(v.available[0].published_at, '2026-12-03T09:01:00Z');
    assert.equal(v.available[2].notes, '');
    assert.equal(v.available[2].published_at, '2026-12-02T10:00:00Z');
    assert.equal(v.available[1].active, true);
    assert.deepEqual(v.errors, []);
    const gh = calls.find(c => c.url.startsWith('https://api.github.com/'));
    assert.equal(gh.headers.Authorization, 'Bearer ghtok');
    assert.equal(calls.length, 2);
    await t.req('/versions');
    assert.equal(calls.length, 2);
    const checked = await t.req('/versions/check', { method: 'POST' });
    assert.equal(checked.status, 200);
    assert.equal(calls.length, 4);
  } finally {
    await t.close();
  }
});

test('version listing survives network errors', async () => {
  const t = await startApp();
  try {
    const v = await (await t.req('/versions')).json();
    assert.deepEqual(v.available.map(x => x.version), ['0.4.2']);
    assert.equal(v.updateAvailable, false);
    assert.equal(v.errors.length, 2);
  } finally {
    await t.close();
  }
});

test('install, hot activate with replay, delete', async () => {
  const t = await startApp({ fetchImpl: mockFetch([]), npmBin: FAKE_NPM });
  try {
    const client = await mcpClient(t.base);
    await client.callTool({ name: 'forma_eval', arguments: { conversation_id: 'live', code: 'cube = box(1,1,1)\npost = cyl(0.1, 2) | move(1,0,0)' } });

    let r = await t.req('/versions/0.5.0/activate', { method: 'POST' });
    assert.equal(r.status, 404);
    r = await t.req('/versions/0.5.0-bad..x/install', { method: 'POST' });
    assert.equal(r.status, 400);
    r = await t.req('/versions/9.9.9/install', { method: 'POST' });
    assert.equal(r.status, 502);
    assert.match((await r.json()).error, /404 No match/);

    const [a, b] = await Promise.all([t.req('/versions/0.5.0/install', { method: 'POST' }), t.req('/versions/0.5.0/install', { method: 'POST' })]);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    const flags = [(await a.json()).already_installed, (await b.json()).already_installed].sort();
    assert.deepEqual(flags, [false, true]);

    r = await t.req('/versions/0.5.0/activate', { method: 'POST' });
    assert.equal(r.status, 200);
    const act = await r.json();
    assert.equal(act.previous, '0.4.2');
    assert.equal(act.active, '0.5.0');
    assert.deepEqual(act.replayed, [{ conversation_id: 'live', evals: 1, failed_evals: 0 }]);

    const health = await (await fetch(`${t.base}/health`)).json();
    assert.equal(health.forma, '0.5.0');
    const c2 = await mcpClient(t.base);
    assert.match(c2.getInstructions(), /Forma engine v0\.5\.0/);
    assert.match(c2.getInstructions(), /FAKE-BUILD-0\.5\.0/);
    const ins = await c2.callTool({ name: 'forma_inspect', arguments: { conversation_id: 'live' } });
    assert.match(textOf(ins), /parts=2/);

    const v = await (await t.req('/versions')).json();
    assert.equal(v.active, '0.5.0');
    assert.deepEqual(v.installed, ['0.5.0', '0.4.2']);
    assert.equal(v.updateAvailable, false);
    assert.equal(t.app.store.getSettings().formaVersion, '0.5.0');

    assert.equal((await t.req('/versions/0.5.0', { method: 'DELETE' })).status, 409);
    assert.equal((await t.req('/versions/0.4.2', { method: 'POST' })).status, 405);
    assert.equal((await t.req('/versions/0.4.2/activate', { method: 'POST' })).status, 200);
    assert.equal((await t.req('/versions/0.4.2', { method: 'DELETE' })).status, 409);
    assert.equal((await t.req('/versions/0.5.0', { method: 'DELETE' })).status, 200);
    assert.equal((await t.req('/versions/0.5.0', { method: 'DELETE' })).status, 404);
    assert.deepEqual((await (await t.req('/versions')).json()).installed, ['0.4.2']);
    await client.close();
    await c2.close();
  } finally {
    await t.close();
  }
});
