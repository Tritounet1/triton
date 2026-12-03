import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { startApp, mcpClient, textOf, TOKEN } from './helpers.mjs';

let t;
before(async () => { t = await startApp(); });
after(async () => { await t.close(); });

const raw = (path, headers = {}) => new Promise((resolve, reject) => {
  const u = new URL(t.base);
  const r = request({ host: u.hostname, port: u.port, path, method: 'GET', headers }, res => {
    const chunks = [];
    res.on('data', c => chunks.push(c));
    res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }));
  });
  r.on('error', reject);
  r.end();
});

test('health is public', async () => {
  const r = await fetch(`${t.base}/health`);
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.ok, true);
  assert.equal(j.forma, t.app.versions.bundled);
});

test('rejects missing or wrong tokens', async () => {
  for (const headers of [{}, { Authorization: 'Bearer nope' }, { Authorization: TOKEN }, { Authorization: `Basic ${TOKEN}` }, { Authorization: `Bearer ${TOKEN}x` }]) {
    for (const path of ['/versions', '/mcp', '/conversations/default/scenes']) {
      const r = await fetch(t.base + path, { headers });
      assert.equal(r.status, 401, `${path} ${JSON.stringify(headers)}`);
    }
  }
  const r = await fetch(`${t.base}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 401);
  await assert.rejects(mcpClient(t.base, 'bad-token'));
});

test('rejects path traversal and invalid ids', async () => {
  const auth = { Authorization: `Bearer ${TOKEN}` };
  const cases = [
    '/conversations/..%2F..%2Fetc/scenes',
    '/conversations/%2e%2e/scenes/scene-001.glb',
    '/conversations/default/scenes/..%2Fconversation.json',
    '/conversations/default/scenes/scene-001.json',
    '/conversations/default/scenes/scene-1.glb',
    '/conversations/default/scenes/%2e%2e%2f%2e%2e%2fsettings.png',
    '/conversations/a.b/scenes',
    '/versions/..%2F..%2Fetc/install',
    '/versions/1.2/activate',
  ];
  for (const p of cases) {
    const r = await raw(p, auth);
    assert.ok(r.status === 400 || r.status === 404, `${p} -> ${r.status}`);
    assert.ok(!r.body.includes('evals'), p);
  }
  const r = await raw('/conversations/../settings.json', auth);
  assert.equal(r.status, 404);
});

test('MCP round trip: eval, show_scene, download files', async () => {
  const client = await mcpClient(t.base);
  const instr = client.getInstructions();
  assert.match(instr, new RegExp(`Forma engine v${t.app.host.version.replace(/\./g, '\\.')}`));
  assert.match(instr, /WORLD ORIGIN/);
  assert.match(instr, /Language specification[\s\S]*box\(sx,sy,sz/);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(x => x.name).sort(), ['forma_delete', 'forma_eval', 'forma_inspect', 'forma_reset', 'show_scene']);
  for (const tool of tools) assert.match(tool.inputSchema.properties.conversation_id.description, /Set by the host, do not fill/);

  const conv = 'conv_test-1';
  let r = await client.callTool({ name: 'forma_eval', arguments: { conversation_id: conv, code: 'base = box(2, 2, 0.2, z0=0) | mat("stone", color=(0.6,0.6,0.6))\ntower = cyl(0.4, 2, z0=0.2) | mat("brick", color=(0.7,0.3,0.2))\n_tpl = sphere(0.3)' } });
  assert.ok(!r.isError, textOf(r));
  assert.match(textOf(r), /^OK/);
  assert.match(textOf(r), /tower/);

  r = await client.callTool({ name: 'forma_eval', arguments: { conversation_id: conv, code: 'bad = nope(1)' } });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /ERR/);

  r = await client.callTool({ name: 'forma_eval', arguments: { conversation_id: conv, code: 'roof = cone(0.6, 0, 0.8, z0=2.2) | mat("glow_roof", color=(0.9,0.7,0.1))' } });
  assert.ok(!r.isError, textOf(r));

  r = await client.callTool({ name: 'forma_delete', arguments: { conversation_id: conv, parts: ['roof', 'ghost'] } });
  assert.match(textOf(r), /hidden: roof/);
  assert.match(textOf(r), /unknown parts: ghost/);

  r = await client.callTool({ name: 'show_scene', arguments: { conversation_id: conv, title: 'Tower' } });
  assert.ok(!r.isError, textOf(r));
  const img = r.content.find(c => c.type === 'image');
  assert.equal(img.mimeType, 'image/png');
  assert.equal(Buffer.from(img.data, 'base64').subarray(1, 4).toString(), 'PNG');
  const info = JSON.parse(textOf(r).split('\n').at(-1));
  assert.equal(info.scene_id, 'scene-001');
  assert.equal(info.parts, 2);

  r = await client.callTool({ name: 'show_scene', arguments: { conversation_id: conv, night: true, azimuth: 30 } });
  const info2 = JSON.parse(textOf(r).split('\n').at(-1));
  assert.equal(info2.scene_id, 'scene-002');

  const other = await client.callTool({ name: 'forma_inspect', arguments: {} });
  assert.match(textOf(other), /parts=0/);

  const glb = Buffer.from(await (await t.req(info.urls.glb)).arrayBuffer());
  assert.equal(glb.subarray(0, 4).toString(), 'glTF');
  const json = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString());
  assert.deepEqual(json.nodes.map(n => n.name).sort(), ['base', 'tower']);
  const png = await t.req(info.urls.png);
  assert.equal(png.headers.get('content-type'), 'image/png');
  const stl = Buffer.from(await (await t.req(info.urls.stl)).arrayBuffer());
  assert.equal(stl.length, 84 + stl.readUInt32LE(80) * 50);
  assert.ok(stl.readUInt32LE(80) > 0);

  const list = await (await t.req(`/conversations/${conv}/scenes`)).json();
  assert.deepEqual(list.scenes.map(s => s.id), ['scene-001', 'scene-002']);
  assert.deepEqual(list.hidden, ['roof']);
  assert.equal(list.evals, 2);

  r = await client.callTool({ name: 'forma_eval', arguments: { conversation_id: conv, code: 'roof = cone(0.7, 0, 0.8, z0=2.2)' } });
  r = await client.callTool({ name: 'forma_inspect', arguments: { conversation_id: conv } });
  assert.doesNotMatch(textOf(r), /hidden:/);

  r = await client.callTool({ name: 'forma_reset', arguments: { conversation_id: conv } });
  r = await client.callTool({ name: 'show_scene', arguments: { conversation_id: conv } });
  assert.equal(r.isError, true);

  r = await client.callTool({ name: 'forma_eval', arguments: { conversation_id: '../x', code: 'a = box(1,1,1)' } });
  assert.equal(r.isError, true);
  await client.close();

  const del = await t.req(`/conversations/${conv}`, { method: 'DELETE' });
  assert.equal(del.status, 200);
  assert.equal((await t.req(info.urls.glb)).status, 404);
});

test('GET /mcp is not allowed in stateless mode', async () => {
  const r = await t.req('/mcp');
  assert.equal(r.status, 405);
});
