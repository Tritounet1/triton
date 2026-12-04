import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, mcpClient, textOf } from './helpers.mjs';

const bin = process.env.TRITOU_ANIM_BIN || '';
const skip = bin ? false : 'TRITOU_ANIM_BIN is not set';

let t;
before(async () => { if (bin) t = await startApp({ animBin: bin }); });
after(async () => { await t?.close(); });

const call = (client, name, args) => client.callTool({ name, arguments: { conversation_id: 'anim_conv', ...args } });

const glbJson = glb => JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString());

test('animation tools: pivot, clip, preview, check, show, replay on a new model', { skip }, async () => {
  const client = await mcpClient(t.base);
  assert.match(client.getInstructions(), /Animation tools \(tritou-anim\)/);
  assert.match(client.getInstructions(), /# Model for animation[\s\S]*each wheel and each road wheel/);
  const { tools } = await client.listTools();
  for (const name of ['anim_inspect', 'anim_apply', 'anim_preview', 'anim_check', 'anim_show', 'anim_reset']) {
    assert.ok(tools.some(x => x.name === name), name);
  }

  let r = await call(client, 'anim_inspect', {});
  assert.equal(r.isError, true);
  assert.match(textOf(r), /show_scene first/);

  r = await call(client, 'forma_eval', { code: 'hull = box(2, 1.2, 0.5, z0=0) | mat("olive", color=(0.4,0.5,0.3))\nturret = cyl(0.4, 0.3, z0=0.5) | mat("steel", color=(0.6,0.6,0.6))\nbarrel = cyl(0.05, 1.0, axis=x, at=(0.8, 0, 0.65)) | mat("dark", color=(0.1,0.1,0.1))' });
  assert.ok(!r.isError, textOf(r));
  r = await call(client, 'show_scene', { title: 'Tank' });
  assert.ok(!r.isError, textOf(r));

  r = await call(client, 'anim_inspect', {});
  assert.ok(!r.isError, textOf(r));
  assert.match(textOf(r), /OK scene-001 "Tank", 0 animation/);
  assert.match(textOf(r), /- turret pivot=\(0, 0, 0\)/);

  r = await call(client, 'anim_apply', { ops: [
    { op: 'set_pivot', part: 'turret', anchor: 'bottom' },
    { op: 'parent', part: 'barrel', parent: 'turret' },
    { op: 'clip', name: 'spin', loop: true, tracks: [{ part: 'turret', channel: 'rotation', keys: [{ t: 0, v: [0, 0, 0] }, { t: 4, v: [0, 360, 0] }] }] },
  ] });
  assert.ok(!r.isError, textOf(r));
  assert.match(textOf(r), /applied 3 operation\(s\) on scene-001/);
  assert.match(textOf(r), /- spin: 4s loop, turret\.rotation/);

  r = await call(client, 'anim_apply', { ops: [{ op: 'parent', part: 'nope', parent: 'turret' }] });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /nope/);

  r = await call(client, 'anim_preview', { clip: 'spin', frames: 4 });
  assert.ok(!r.isError, textOf(r));
  assert.match(textOf(r), /clip "spin" at t = 0s, 1s, 2s, 3s/);
  const sheet = r.content.find(c => c.type === 'image');
  assert.equal(Buffer.from(sheet.data, 'base64').subarray(1, 4).toString(), 'PNG');
  const preview = JSON.parse(textOf(r).split('\n').at(-1));
  assert.equal(preview.preview_id, 'preview-0001');
  assert.equal(preview.clip, 'spin');
  const stored = Buffer.from(await (await t.req(preview.urls.png)).arrayBuffer());
  assert.deepEqual(stored, Buffer.from(sheet.data, 'base64'));
  assert.equal((await t.req('/conversations/anim_conv/previews/preview-0099.png')).status, 404);
  assert.equal((await t.req('/conversations/anim_conv/previews/..%2Fscenes%2Fscene-001.png')).status, 400);
  assert.equal((await t.req('/conversations/anim_conv/previews/scene-001.png')).status, 400);

  r = await call(client, 'anim_check', { clip: 'spin' });
  assert.ok(!r.isError, textOf(r));
  assert.match(textOf(r), /no new intersection/);

  r = await call(client, 'anim_apply', { ops: [{ op: 'clip', name: 'sink', duration: 1, tracks: [{ part: 'turret', channel: 'translation', keys: [{ t: 0, v: [0, 0, 0] }, { t: 1, v: [0, -0.4, 0] }] }] }] });
  r = await call(client, 'anim_check', { clip: 'sink' });
  assert.match(textOf(r), /intersection (hull \/ turret|turret \/ hull)/);
  r = await call(client, 'anim_apply', { ops: [{ op: 'remove_clip', name: 'sink' }] });
  assert.ok(!r.isError, textOf(r));

  r = await call(client, 'anim_show', { title: 'Tank animé' });
  assert.ok(!r.isError, textOf(r));
  const info = JSON.parse(textOf(r).split('\n').at(-1));
  assert.equal(info.scene_id, 'scene-002');
  assert.deepEqual(info.clips, ['spin']);
  assert.equal(info.preview_id, 'preview-0002');
  assert.equal((await t.req(`/conversations/anim_conv/previews/${info.preview_id}.png`)).status, 200);
  const glb = Buffer.from(await (await t.req(info.urls.glb)).arrayBuffer());
  const json = glbJson(glb);
  assert.deepEqual(json.animations.map(a => a.name), ['spin']);
  assert.equal(json.asset.extras.tritou_anim.ops.length, 3);
  assert.equal((await t.req(info.urls.stl)).status, 200);
  assert.equal((await t.req(info.urls.png)).status, 200);

  let list = await (await t.req('/conversations/anim_conv/scenes')).json();
  const animated = list.scenes.find(s => s.id === 'scene-002');
  assert.equal(animated.animated, true);
  assert.equal(animated.base_scene, 'scene-001');
  assert.deepEqual(animated.clips, [{ name: 'spin', duration: 4, loop: true }]);

  r = await call(client, 'forma_eval', { code: 'turret = cyl(0.5, 0.35, z0=0.5) | mat("steel", color=(0.6,0.6,0.6))' });
  assert.ok(!r.isError, textOf(r));
  r = await call(client, 'show_scene', { title: 'Tank v2' });
  r = await call(client, 'anim_inspect', {});
  assert.ok(!r.isError, textOf(r));
  assert.match(textOf(r), /OK scene-003 "Tank v2", 3 animation/);
  assert.match(textOf(r), /replayed on scene-003/);
  assert.match(textOf(r), /- barrel parent=turret/);

  r = await call(client, 'forma_eval', { code: 'turret = box(0.5, 0.5, 0.3, z0=0.5)\nbarrel = box(1, 0.1, 0.1, at=(0.8, 0, 0.65))' });
  r = await call(client, 'forma_delete', { parts: ['barrel'] });
  r = await call(client, 'show_scene', { title: 'No barrel' });
  r = await call(client, 'anim_inspect', {});
  assert.ok(!r.isError, textOf(r));
  assert.match(textOf(r), /WARN the model changed \(scene-004\)/);
  assert.match(textOf(r), /OK scene-003/);

  r = await call(client, 'anim_reset', {});
  r = await call(client, 'anim_inspect', {});
  assert.match(textOf(r), /OK scene-004 "No barrel", 0 animation/);

  r = await call(client, 'anim_show', {});
  assert.equal(r.isError, true);
  assert.match(textOf(r), /no clip yet/);
  await client.close();
});

test('animation tools are hidden without the binary', async () => {
  const plain = await startApp({ animBin: '/nonexistent/tritou-anim' });
  try {
    const client = await mcpClient(plain.base);
    const { tools } = await client.listTools();
    assert.ok(!tools.some(x => x.name.startsWith('anim_')));
    assert.doesNotMatch(client.getInstructions(), /tritou-anim|Model for animation/);
    const health = await (await fetch(`${plain.base}/health`)).json();
    assert.equal(health.anim, null);
    await client.close();
  } finally {
    await plain.close();
  }
});
