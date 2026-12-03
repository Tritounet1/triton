import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { validConvId } from './store.mjs';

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

export function instructions(host) {
  return `Forma Studio: 3D modeling with the Forma engine v${host.version}, by writing Forma-Pipe code.

${PITFALLS}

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

export function createToolRunner({ host, store }) {
  const text = (t, isError = false) => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) });

  async function run(name, args = {}) {
    const conv = args.conversation_id === undefined || args.conversation_id === '' ? 'default' : args.conversation_id;
    if (!validConvId(conv)) return text('ERR: invalid conversation_id (letters, digits, "_" and "-", max 128)', true);
    const state = store.get(conv);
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

export function createMcpServer({ host, callTool, serverVersion }) {
  const server = new Server(
    { name: 'forma-studio', version: serverVersion },
    { capabilities: { tools: {} }, instructions: instructions(host) },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));
  server.setRequestHandler(CallToolRequestSchema, async req => callTool(req.params.name, req.params.arguments));
  return server;
}
