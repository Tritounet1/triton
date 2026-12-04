import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { readFileSync } from 'node:fs';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { validConvId } from './store.mjs';
import { AnimError } from './anim.mjs';

const CONV_PROP = {
  conversation_id: {
    type: 'string',
    description: 'Set by the host, do not fill. Identifies the modeling session.',
  },
};

const withConv = (properties = {}, required = []) => ({
  type: 'object',
  properties: { ...properties, ...CONV_PROP },
  ...(required.length ? { required } : {}),
  additionalProperties: false,
});

export const TOOLS = [
  {
    name: 'forma_eval',
    description: 'Run Forma-Pipe code in the persistent modeling session of this conversation. Returns, for each part created or changed, its face count, watertightness and bounding box. On error nothing is applied (automatic rollback).',
    inputSchema: withConv({
      code: { type: 'string', description: 'Forma-Pipe code: one or more lines `name = expr | op ...`.' },
      strict: { type: 'boolean', description: 'Reject non-watertight or non-manifold results (default false, overlapping shapes allowed).' },
    }, ['code']),
  },
  {
    name: 'forma_inspect',
    description: 'List every part in the session with bounding boxes, volumes and watertightness, and which parts are hidden.',
    inputSchema: withConv(),
  },
  {
    name: 'forma_delete',
    description: 'Remove parts from the scene. They are hidden, not destroyed; assigning the same name again makes a part visible again.',
    inputSchema: withConv({
      parts: { type: 'array', items: { type: 'string' }, minItems: 1, description: 'Part names to hide.' },
    }, ['parts']),
  },
  {
    name: 'forma_reset',
    description: 'Empty the session completely and start over from a blank scene.',
    inputSchema: withConv(),
  },
  {
    name: 'show_scene',
    description: 'Assemble every visible part (excluding `_` templates and deleted parts) into one 3D model, save it as a new scene version and return a rendered PNG. Call it after each significant step and at the end.',
    inputSchema: withConv({
      title: { type: 'string', description: 'Short title of this scene version.' },
      parts: { type: 'array', items: { type: 'string' }, description: 'Optional: only these parts.' },
      azimuth: { type: 'number', description: 'Horizontal view angle in degrees (default -60).' },
      elevation: { type: 'number', description: 'Vertical view angle in degrees (default 28).' },
      zoom: { type: 'number', description: 'Zoom factor (default 1, 2 = twice as close).' },
      night: { type: 'boolean', description: 'Night render: materials named bulb*, glow*, warm*, flame*, light* glow.' },
    }),
  },
];

const VIEW_PROPS = {
  azimuth: { type: 'number', description: 'Horizontal view angle in degrees (default -60, same view as show_scene).' },
  elevation: { type: 'number', description: 'Vertical view angle in degrees (default 25).' },
  zoom: { type: 'number', description: 'Zoom factor (default 1).' },
};

const KEYS_SCHEMA = {
  type: 'array',
  minItems: 1,
  items: {
    type: 'object',
    required: ['t', 'v'],
    additionalProperties: false,
    properties: {
      t: { type: 'number', minimum: 0, description: 'Time in seconds.' },
      v: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: 'rotation: XYZ Euler degrees; translation: metres; scale: factors.' },
    },
  },
};

const OP_SCHEMA = {
  type: 'object',
  required: ['op'],
  properties: {
    op: { type: 'string', enum: ['set_pivot', 'parent', 'clip', 'remove_clip'] },
    part: { type: 'string', description: 'set_pivot, parent: part name.' },
    anchor: { type: 'string', enum: ['center', 'bottom', 'top', 'min_x', 'max_x', 'min_y', 'max_y', 'min_z', 'max_z'], description: 'set_pivot: point of the part bounding box (glTF axes, bottom/top = along Y).' },
    at: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: 'set_pivot: explicit pivot point (glTF world coordinates).' },
    offset: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: 'set_pivot: offset added to the anchor.' },
    parent: { type: 'string', description: 'parent: new parent part; omit to detach to the root.' },
    name: { type: 'string', description: 'clip, remove_clip: clip name (an existing clip with this name is replaced).' },
    loop: { type: 'boolean', description: 'clip: loops (default false).' },
    duration: { type: 'number', description: 'clip: length in seconds (default: last key).' },
    tracks: {
      type: 'array',
      description: 'clip: one track per part and channel.',
      items: {
        type: 'object',
        required: ['part', 'channel', 'keys'],
        additionalProperties: false,
        properties: {
          part: { type: 'string' },
          channel: { type: 'string', enum: ['rotation', 'translation', 'scale'] },
          interpolation: { type: 'string', enum: ['linear', 'step'] },
          mode: { type: 'string', enum: ['relative', 'absolute'] },
          keys: KEYS_SCHEMA,
        },
      },
    },
  },
};

export const ANIM_TOOLS = [
  {
    name: 'anim_inspect',
    description: 'Animation: list the parts of the latest saved scene (parent, pivot, bounds, in glTF axes: Y up) and the clips created so far.',
    inputSchema: withConv(),
  },
  {
    name: 'anim_apply',
    description: 'Animation: apply operations (set_pivot, parent, clip, remove_clip) to the latest saved scene, all or nothing. They are added to the animation script of this conversation.',
    inputSchema: withConv({
      ops: { type: 'array', minItems: 1, items: OP_SCHEMA, description: 'Operations, applied in order.' },
    }, ['ops']),
  },
  {
    name: 'anim_preview',
    description: 'Animation: render a contact sheet (PNG) of several frames of a clip, or of the rest pose when clip is omitted. Look at it after each clip.',
    inputSchema: withConv({
      clip: { type: 'string', description: 'Clip to sample; omit for the rest pose.' },
      frames: { type: 'integer', minimum: 1, maximum: 24, description: 'Frames spread over the clip (default 6).' },
      times: { type: 'array', items: { type: 'number', minimum: 0 }, maxItems: 24, description: 'Explicit times in seconds, instead of frames.' },
      ...VIEW_PROPS,
    }),
  },
  {
    name: 'anim_check',
    description: 'Animation: sample a clip and list parts that interpenetrate more than at rest, or go below the ground.',
    inputSchema: withConv({
      clip: { type: 'string', description: 'Clip name.' },
      samples: { type: 'integer', minimum: 2, maximum: 240, description: 'Sampled times (default 48).' },
    }, ['clip']),
  },
  {
    name: 'anim_show',
    description: 'Animation: save the animated model as a new scene version (the user can play its clips in the viewer and download the animated GLB) and return a contact sheet of the first clip. Call it when the clips are checked.',
    inputSchema: withConv({
      title: { type: 'string', description: 'Short title of this version.' },
    }),
  },
  {
    name: 'anim_reset',
    description: 'Animation: forget every animation operation of this conversation and start again from the latest saved scene.',
    inputSchema: withConv(),
  },
];

export const ANIM_INSTRUCTIONS = `# Model for animation
Models made here can be animated afterwards, and an animation can only move whole parts. So while modeling a vehicle, a machine, a character or anything with moving pieces, make EVERY piece that could move on its own a separate named part:
- each wheel and each road wheel (wheel_1_l, wheel_2_l, ... wheel_1_r), its hub separate or not, never all the wheels of a side in one part;
- each hatch, door, lid and flap, as its own part, so it can swing on its hinge edge;
- turret, mantlet, barrel, remote weapon station, radar, antenna, arm, leg, head, fingers of a gripper...
- for repeated pieces build one template (\`_wheel = cyl(...) | mat(...)\`) and place copies as separate parts (\`wheel_1_l = _wheel | move(...)\`) instead of \`at=[...]\`, \`array()\` or \`radial()\` inside a single part, and never \`add()\` a moving piece into its support.
- name sides with _l (left) and _r (right) and number repeated pieces from front to back.
Static detail (bolts, plates, camouflage, stowage) can stay merged.

# Animation tools (tritou-anim)
The anim_* tools animate the latest scene saved with show_scene, by moving its parts rigidly. Each part is one node.
- AXES: animation uses glTF axes, Y up. Forma X stays X, Forma Z (up) is glTF Y, Forma Y is glTF -Z. A turret yaw is a rotation around Y; a wheel whose axle runs along Forma Y rolls around glTF Z; bounds and pivots from anim_inspect are in glTF axes.
- Order: anim_inspect, then pivots (set_pivot) and hierarchy (parent) BEFORE clips. A pivot is the point a part turns around: turret = anchor bottom, wheel = center, door = hinge edge, arm = top. Parent parts that move together (barrel -> mantlet -> turret, hub -> wheel, hand -> arm); parenting never moves a part.
- Clip keys: t in seconds, v = [x, y, z]. Rotation v is XYZ Euler degrees around the part's own axes, relative to the rest pose by default, so [0,0,0] is the rest pose. A full turn is 0 -> 360. A looping clip must end like it starts.
- Rotation direction: positive angles follow the right-hand rule (thumb along +axis). Check the result instead of guessing: after each clip call anim_preview (contact sheet) and anim_check (intersections, parts below the ground), fix, then anim_show.
- If the model is changed and saved again, the animation script is replayed on the new version automatically.`;

const PITFALLS = `# Forma rules learned in practice
- Units are meters and Z points up. A tabletop object is about 0.05 to 0.3 m, a house 5 to 10 m. Keep a consistent scale.
- Without \`z0=\`, primitives are CENTERED on the origin (or on \`at=\`). Use \`z0=\` to rest an object on the ground.
- \`rot(rx,ry,rz)\` (degrees) and \`scale\` act around the WORLD ORIGIN: build an element centered at the origin, then \`rot\`, then \`move\`.
- \`cone(r0, r1, h)\`: r0 is the bottom radius, r1 the top radius (\`cone(0, r, h)\` points down).
- \`extrude2d(profile, z0, z1) | rot(90,0,0)\` turns an (x, y) profile into an (x, z) profile extruded along y (roofs, stars, silhouettes).
- One part = one material. For several colors create several parts (\`mat()\` at the end of each chain). \`add()\` merges geometry into a single part with a single color.
- NEVER assemble a big scene with dozens or hundreds of \`add()\`: a boolean union of 400+ parts did not finish in 10 minutes and pairwise unions fail on overlaps. Keep separate parts; \`show_scene\` assembles every visible part automatically.
- Parts whose name starts with \`_\` are TEMPLATES: excluded from the scene, reusable (\`house1 = _house | rot(0,0,30) | move(2,0,0) | mat(...)\`).
- To repeat an element: \`at=[(x,y,z), ...]\` on a primitive, \`radial(n)\` (copies around Z, offset the object from the origin first), \`array(n, step)\`.
- Avoid \`subsurf\` on pointed shapes (it shrinks them a lot). Prefer \`bevel(...)\` to round edges.
- Materials whose name starts with \`bulb\`, \`glow\`, \`warm\`, \`flame\` or \`light\` light up in night renders.
- A failed call is rolled back: read the error, fix and retry. \`strict\` is off by default.
- Reuse a name to replace a part; \`forma_reset\` starts from an empty scene.

# How to work
1. Think briefly about composition (scale, elements, colors), then build in steps with \`forma_eval\`, one group of elements per call.
2. Call \`show_scene\` after each significant step to check the render (floating parts, intersections, proportions) and fix what is wrong.
3. Finish with \`show_scene\`.

# Tools in this server
The SKILL.md below documents the standalone forma-mcp tools (eval, inspect, tx, export). Here use forma_eval, forma_inspect, forma_delete, forma_reset and show_scene instead. \`load()\` of files and exports to paths are not available.`;

export function instructions(host, { anim = false } = {}) {
  return `Forma Studio: 3D modeling with the Forma engine v${host.version}, by writing Forma-Pipe code.

${PITFALLS}
${anim ? `\n${ANIM_INSTRUCTIONS}\n` : ''}
# Language specification (Forma ${host.version})
${host.spec}

# Forma documentation (SKILL.md)
${host.skill.slice(0, 9000)}`;
}

export function summarizeObs(text, max = 3500) {
  const lines = String(text || '').split('\n');
  const head = lines[0] || '';
  const diff = lines.find(l => l.startsWith('diff:')) || '';
  const touched = new Set([...diff.matchAll(/[+~-]?([A-Za-z_]\w*)(?= \(vol|: )/g)].map(m => m[1]));
  const out = [head];
  let partCount = 0;
  for (let i = 1; i < lines.length; i++) {
    const m = lines[i].match(/^- (\w+):/);
    if (m) {
      partCount++;
      if (touched.has(m[1]) || touched.size === 0) {
        out.push(lines[i]);
        if (lines[i + 1]?.startsWith('  ')) out.push(lines[i + 1]);
      }
    } else if (/^(WARN|ERR|diff:)/.test(lines[i]) || (!lines[i].startsWith('  ') && !lines[i].startsWith('- ') && lines[i].trim())) {
      out.push(lines[i]);
    }
  }
  let s = out.join('\n');
  if (s.length > max) s = `${s.slice(0, max)}\n... (${partCount} parts in total, output truncated)`;
  return s;
}

const definedNames = code => [...String(code).matchAll(/^\s*([A-Za-z_]\w*)\s*=(?!=)/gm)].map(m => m[1]);

const num = (v, d, lo, hi) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);

const r3 = v => Math.round(v * 1000) / 1000;
const fmt3 = a => `(${a.map(r3).join(', ')})`;

function describeParts(report, max = 8000) {
  const lines = report.parts.map(p => {
    const b = p.bounds;
    return `- ${p.name}${p.parent ? ` parent=${p.parent}` : ''} pivot=${fmt3(p.pivot)}${b ? ` min=${fmt3(b.min)} max=${fmt3(b.max)}` : ''}`;
  });
  let out = `${report.parts.length} parts (glTF axes, Y up, metres)\n${lines.join('\n')}`;
  if (out.length > max) out = `${out.slice(0, max)}\n... (truncated)`;
  return `${out}\n${describeClips(report.clips)}`;
}

function describeClips(clips) {
  if (!clips.length) return 'clips: none';
  return `clips:\n${clips.map(c => `- ${c.name}: ${c.duration}s${c.loop ? ' loop' : ''}, ${c.tracks.map(t => `${t.part}.${t.channel}`).join(', ')}`).join('\n')}`;
}

export function createToolRunner({ host, store, anim = null }) {
  const text = (t, isError = false) => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) });

  const sceneGlb = (conv, id) => {
    const p = store.scenePath(conv, id, 'glb');
    if (!p) throw new AnimError(`the file of ${id} is missing`);
    return p;
  };

  async function animCurrent(conv, state) {
    const plan = state.anim || { base: null, ops: [] };
    const latest = [...state.scenes].reverse().find(s => !s.animated);
    if (!latest) throw new AnimError('no saved scene yet: model it with forma_eval and save it with show_scene first');
    const notes = [];
    let base = (plan.base && state.scenes.find(s => s.id === plan.base)) || latest;
    let built = null;
    if (base.id !== latest.id) {
      try {
        built = await anim.build(sceneGlb(conv, latest.id), plan.ops);
        notes.push(`model changed: the animation script was replayed on ${latest.id}`);
        base = latest;
      } catch (e) {
        notes.push(`WARN the model changed (${latest.id}) but replaying the animation on it failed: ${e.message}. Still animating ${base.id}; fix the script with anim_apply or call anim_reset.`);
      }
    }
    if (!built) built = await anim.build(sceneGlb(conv, base.id), plan.ops);
    if (plan.base !== base.id) {
      state.anim = { base: base.id, ops: plan.ops };
      store.save(state);
    }
    return { base, glb: built.glb, notes, ops: plan.ops };
  }

  async function runAnim(name, args, conv, state) {
    if (!anim) return text('ERR: animation tools are not available on this server', true);
    switch (name) {
      case 'anim_inspect': {
        const cur = await animCurrent(conv, state);
        const report = await anim.inspect(cur.glb);
        return text([`OK ${cur.base.id} "${cur.base.title}", ${cur.ops.length} animation operation(s)`, ...cur.notes, describeParts(report)].join('\n'));
      }
      case 'anim_apply': {
        const ops = Array.isArray(args.ops) ? args.ops : [];
        if (!ops.length) return text('ERR: ops must be a non-empty array', true);
        const cur = await animCurrent(conv, state);
        const all = [...cur.ops, ...ops];
        const built = await anim.build(sceneGlb(conv, cur.base.id), all);
        const report = await anim.inspect(built.glb);
        state.anim = { base: cur.base.id, ops: built.ops };
        store.save(state);
        return text([
          `OK applied ${ops.length} operation(s) on ${cur.base.id} (${built.ops.length} in the script)`,
          ...cur.notes,
          ...built.warnings.map(w => `WARN ${w}`),
          describeClips(report.clips),
        ].join('\n'));
      }
      case 'anim_preview': {
        const cur = await animCurrent(conv, state);
        const clip = typeof args.clip === 'string' && args.clip ? args.clip : undefined;
        const times = Array.isArray(args.times) ? args.times.filter(t => typeof t === 'number' && t >= 0).slice(0, 24) : undefined;
        const r = await anim.render(cur.glb, {
          clip,
          times,
          frames: Number.isInteger(args.frames) ? Math.min(24, Math.max(1, args.frames)) : 6,
          azimuth: num(args.azimuth, undefined, -3600, 3600),
          elevation: num(args.elevation, undefined, -89, 89),
          zoom: num(args.zoom, undefined, 0.05, 50),
        });
        const head = `OK ${clip ? `clip "${clip}"` : 'rest pose'} at t = ${r.times.map(t => `${r3(t)}s`).join(', ')} (left to right, top to bottom)`;
        const previewId = store.writePreview(state, r.png);
        const info = JSON.stringify({ preview_id: previewId, conversation_id: conv, clip: clip ?? null, times: r.times.map(r3), urls: { png: `/conversations/${conv}/previews/${previewId}.png` } });
        return { content: [{ type: 'text', text: [head, ...cur.notes, info].join('\n') }, { type: 'image', data: Buffer.from(r.png).toString('base64'), mimeType: 'image/png' }] };
      }
      case 'anim_check': {
        if (typeof args.clip !== 'string' || !args.clip) return text('ERR: clip is required', true);
        const cur = await animCurrent(conv, state);
        const samples = Number.isInteger(args.samples) ? Math.min(240, Math.max(2, args.samples)) : undefined;
        const r = await anim.check(cur.glb, args.clip, samples);
        const lines = [`OK clip "${r.clip}" ${r.duration}s, ${r.samples} samples, tolerance ${r.tolerance} m`, ...cur.notes];
        if (!r.collisions.length && !r.below_ground.length) lines.push('no new intersection, nothing below the ground');
        for (const c of r.collisions) lines.push(`intersection ${c.parts[0]} / ${c.parts[1]}: ${c.depth} m deep at ${c.worst_time}s (from ${c.first_time}s)`);
        for (const b of r.below_ground) lines.push(`below ground ${b.part}: ${b.depth} m at ${b.worst_time}s (from ${b.first_time}s)`);
        if (r.collisions.length) lines.push('Parts are treated as convex hulls: look at anim_preview at those times before changing anything.');
        return text(lines.join('\n'));
      }
      case 'anim_show': {
        const cur = await animCurrent(conv, state);
        const report = await anim.inspect(cur.glb);
        if (!report.clips.length) return text('ERR: no clip yet: create one with anim_apply (op "clip") first', true);
        const first = report.clips[0].name;
        const rest = await anim.render(cur.glb, { frames: 1 });
        const sheet = await anim.render(cur.glb, { clip: first, frames: 6 });
        const idx = (state.scenes.at(-1)?.index || 0) + 1;
        const id = `scene-${String(idx).padStart(3, '0')}`;
        const stl = store.scenePath(conv, cur.base.id, 'stl');
        store.writeScene(conv, id, { glb: cur.glb, png: rest.png, stl: stl ? readFileSync(stl) : null });
        const base = `/conversations/${conv}/scenes/${id}`;
        const clips = report.clips.map(c => ({ name: c.name, duration: c.duration, loop: c.loop }));
        const meta = {
          id,
          index: idx,
          title: typeof args.title === 'string' && args.title.trim() ? args.title.trim().slice(0, 200) : `${cur.base.title} (animated)`,
          parts: cur.base.parts,
          part_count: cur.base.part_count,
          triangles: cur.base.triangles,
          glb_bytes: cur.glb.byteLength,
          forma_version: cur.base.forma_version,
          view: cur.base.view,
          has_png: true,
          animated: true,
          base_scene: cur.base.id,
          clips,
          created_at: new Date().toISOString(),
          urls: { glb: `${base}.glb`, png: `${base}.png`, stl: stl ? `${base}.stl` : null },
        };
        state.scenes.push(meta);
        store.save(state);
        const previewId = store.writePreview(state, sheet.png);
        const lines = [
          `OK animated scene ${id} "${meta.title}" from ${cur.base.id}: ${clips.map(c => `${c.name} (${c.duration}s${c.loop ? ', loop' : ''})`).join(', ')}. Contact sheet of "${first}" below.`,
          ...cur.notes,
          JSON.stringify({ scene_id: id, conversation_id: conv, title: meta.title, parts: meta.part_count, triangles: meta.triangles, clips: clips.map(c => c.name), preview_id: previewId, urls: meta.urls }),
        ];
        return { content: [{ type: 'text', text: lines.join('\n') }, { type: 'image', data: Buffer.from(sheet.png).toString('base64'), mimeType: 'image/png' }] };
      }
      case 'anim_reset': {
        state.anim = { base: null, ops: [] };
        store.save(state);
        return text('OK animation script cleared; the next anim_* call starts from the latest saved scene');
      }
      default:
        return text(`ERR: unknown tool ${name}`, true);
    }
  }

  async function run(name, args = {}) {
    const conv = args.conversation_id === undefined || args.conversation_id === '' ? 'default' : args.conversation_id;
    if (!validConvId(conv)) return text('ERR: invalid conversation_id (letters, digits, "_" and "-", max 128)', true);
    const state = store.get(conv);
    if (name.startsWith('anim_')) return runAnim(name, args, conv, state);
    switch (name) {
      case 'forma_eval': {
        const code = typeof args.code === 'string' ? args.code : '';
        if (!code.trim()) return text('ERR: empty code', true);
        const strict = args.strict === true;
        const r = await host.run(conv, 'eval', { code, strict });
        if (r.ok) {
          state.evals.push({ code, strict, at: new Date().toISOString() });
          const names = definedNames(code);
          state.hidden = state.hidden.filter(n => !names.includes(n));
          store.save(state);
        }
        return text(summarizeObs(r.text), !r.ok);
      }
      case 'forma_inspect': {
        const r = await host.run(conv, 'inspect');
        const hidden = state.hidden.filter(n => r.parts.includes(n));
        return text(summarizeObs(r.text, 8000) + (hidden.length ? `\nhidden: ${hidden.join(', ')}` : ''));
      }
      case 'forma_delete': {
        const parts = Array.isArray(args.parts) ? args.parts.filter(p => typeof p === 'string' && p) : [];
        if (!parts.length) return text('ERR: parts must be a non-empty array of part names', true);
        const r = await host.run(conv, 'inspect');
        const known = parts.filter(p => r.parts.includes(p));
        const unknown = parts.filter(p => !r.parts.includes(p));
        state.hidden = [...new Set([...state.hidden, ...known])];
        store.save(state);
        return text(`OK hidden: ${known.join(', ') || '(none)'}${unknown.length ? `\nWARN unknown parts: ${unknown.join(', ')}` : ''}`);
      }
      case 'forma_reset': {
        await host.run(conv, 'reset');
        state.evals = [];
        state.hidden = [];
        store.save(state);
        return text('OK empty scene');
      }
      case 'show_scene': {
        const view = {
          azimuth: num(args.azimuth, -60, -3600, 3600),
          elevation: num(args.elevation, 28, -89, 89),
          zoom: num(args.zoom, 1, 0.05, 50),
          night: args.night === true,
        };
        const parts = Array.isArray(args.parts) ? args.parts.filter(p => typeof p === 'string' && p) : null;
        const t0 = Date.now();
        const r = await host.run(conv, 'scene', { hidden: state.hidden, parts, view });
        if (!r.ok) return text(`ERR: ${r.error}${r.missing?.length ? ` (unknown parts: ${r.missing.join(', ')})` : ''}`, true);
        const idx = (state.scenes.at(-1)?.index || 0) + 1;
        const id = `scene-${String(idx).padStart(3, '0')}`;
        store.writeScene(conv, id, { glb: r.glb, png: r.png, stl: r.stl });
        const base = `/conversations/${conv}/scenes/${id}`;
        const meta = {
          id,
          index: idx,
          title: typeof args.title === 'string' && args.title.trim() ? args.title.trim().slice(0, 200) : `Version ${idx}`,
          parts: r.names,
          part_count: r.names.length,
          triangles: r.tris,
          glb_bytes: r.glb.byteLength,
          forma_version: host.version,
          view,
          has_png: !!r.png,
          created_at: new Date().toISOString(),
          urls: { glb: `${base}.glb`, png: r.png ? `${base}.png` : null, stl: `${base}.stl` },
        };
        state.scenes.push(meta);
        store.save(state);
        const lines = [
          `OK scene ${id} "${meta.title}": ${meta.part_count} parts, ${meta.triangles} triangles, ${(meta.glb_bytes / 1e6).toFixed(2)} MB (${Date.now() - t0} ms).`,
          r.missing?.length ? `WARN unknown parts ignored: ${r.missing.join(', ')}` : null,
          r.renderError ? `WARN render failed: ${r.renderError}` : null,
          JSON.stringify({ scene_id: id, conversation_id: conv, title: meta.title, parts: meta.part_count, triangles: meta.triangles, urls: meta.urls }),
        ].filter(Boolean);
        const content = [{ type: 'text', text: lines.join('\n') }];
        if (r.png) content.push({ type: 'image', data: Buffer.from(r.png).toString('base64'), mimeType: 'image/png' });
        return { content };
      }
      default:
        return text(`ERR: unknown tool ${name}`, true);
    }
  }

  return async function call(name, args) {
    try {
      return await run(name, args || {});
    } catch (e) {
      const rec = e.recovery ? ` (replayed ${e.recovery.replayed.length} session(s)${e.recovery.failed.length ? `, ${e.recovery.failed.length} failed` : ''})` : '';
      return text(`ERR: ${e.message}${rec}`, true);
    }
  };
}

export function createMcpServer({ host, callTool, serverVersion, anim = false }) {
  const server = new Server(
    { name: 'forma-studio', version: serverVersion },
    { capabilities: { tools: {} }, instructions: instructions(host, { anim }) },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: anim ? [...TOOLS, ...ANIM_TOOLS] : TOOLS }));
  server.setRequestHandler(CallToolRequestSchema, async req => callTool(req.params.name, req.params.arguments));
  return server;
}
