import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, mcpClient, textOf } from './helpers.mjs';

const HEAVY = 'h = sphere(1, segs=128) | add(sphere(1, segs=128) | move(0.3,0.2,0.1)) | add(sphere(1, segs=128) | move(-0.3,0.2,0.1)) | add(sphere(1, segs=128) | move(0,-0.3,0.2)) | add(sphere(1, segs=128) | move(0.1,0.1,-0.3))';

test('eval timeout terminates the worker, restarts it and replays sessions', async () => {
  const t = await startApp({ evalTimeoutMs: 250 });
  try {
    const client = await mcpClient(t.base);
    let r = await client.callTool({ name: 'forma_eval', arguments: { conversation_id: 'a', code: 'one = box(1,1,1)\ntwo = cyl(0.2, 1) | move(2,0,0)' } });
    assert.ok(!r.isError, textOf(r));
    r = await client.callTool({ name: 'forma_eval', arguments: { conversation_id: 'b', code: 'other = sphere(0.5)' } });
    assert.ok(!r.isError, textOf(r));

    const t0 = Date.now();
    r = await client.callTool({ name: 'forma_eval', arguments: { conversation_id: 'a', code: HEAVY } });
    assert.equal(r.isError, true);
    assert.match(textOf(r), /exceeded the 250 ms limit/);
    assert.match(textOf(r), /replayed 2 session/);
    assert.ok(Date.now() - t0 < 5000);
    assert.equal(t.app.host.restarts, 1);

    r = await client.callTool({ name: 'forma_inspect', arguments: { conversation_id: 'a' } });
    assert.match(textOf(r), /parts=2/);
    assert.match(textOf(r), /- one:/);
    assert.doesNotMatch(textOf(r), /- h:/);
    r = await client.callTool({ name: 'forma_inspect', arguments: { conversation_id: 'b' } });
    assert.match(textOf(r), /- other:/);
    assert.equal(t.app.store.get('a').evals.length, 1);

    r = await client.callTool({ name: 'forma_eval', arguments: { conversation_id: 'a', code: 'three = box(0.5,0.5,0.5) | move(0,2,0)' } });
    assert.ok(!r.isError, textOf(r));
    const health = await (await fetch(`${t.base}/health`)).json();
    assert.equal(health.restarts, 1);
    await client.close();
  } finally {
    await t.close();
  }
});

test('history survives a service restart', async () => {
  const t = await startApp();
  try {
    const client = await mcpClient(t.base);
    await client.callTool({ name: 'forma_eval', arguments: { conversation_id: 'persist', code: 'keep = box(1,2,3)\ngone = box(1,1,1) | move(3,0,0)' } });
    await client.callTool({ name: 'forma_delete', arguments: { conversation_id: 'persist', parts: ['gone'] } });
    await client.close();
    await t.app.close();
    t.app = null;

    const { createApp } = await import('../server/app.mjs');
    const app2 = await createApp({ token: 'x', dataDir: t.dataDir, fetchImpl: async () => { throw new Error('offline'); }, log: () => {} });
    t.app = app2;
    await new Promise(r => app2.server.listen(0, '127.0.0.1', r));
    const base2 = `http://127.0.0.1:${app2.server.address().port}`;
    const c2 = await mcpClient(base2, 'x');
    const r = await c2.callTool({ name: 'forma_inspect', arguments: { conversation_id: 'persist' } });
    assert.match(textOf(r), /- keep:.*size=\[1\.00,2\.00,3\.00\]/);
    assert.match(textOf(r), /hidden: gone/);
    const s = await c2.callTool({ name: 'show_scene', arguments: { conversation_id: 'persist' } });
    assert.equal(JSON.parse(textOf(s).split('\n').at(-1)).parts, 1);
    await c2.close();
  } finally {
    await t.close();
  }
});
