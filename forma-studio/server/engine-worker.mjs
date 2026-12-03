import { parentPort, workerData } from 'node:worker_threads';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mergeGlb, mergeStl, renderGlb } from './mesh.mjs';

const mod = await import(pathToFileURL(join(workerData.dir, 'lib', 'index.mjs')).href);
const engine = await mod.loadForma();
const sessions = new Map();

function session(conv) {
  let s = sessions.get(conv);
  if (!s) {
    s = engine.createSession();
    sessions.set(conv, s);
  }
  return s;
}

function drop(conv) {
  const s = sessions.get(conv);
  if (s) {
    try { s.free(); } catch {}
    sessions.delete(conv);
  }
}

function evalCode(conv, code, strict) {
  try {
    const obs = session(conv).eval(code, { strict });
    return { ok: obs.ok !== false, text: obs.text || '', diff: obs.diff || '', warnings: obs.warnings || [] };
  } catch (e) {
    return { ok: false, text: `ERR: ${e.message}`, diff: '', warnings: [] };
  }
}

function scene(conv, { hidden = [], parts = null, view = {} }) {
  const s = session(conv);
  const all = Object.keys(s.inspect().parts || {});
  const visible = all.filter(n => !n.startsWith('_') && !hidden.includes(n));
  const names = parts && parts.length ? parts.filter(p => all.includes(p)) : visible;
  const missing = parts && parts.length ? parts.filter(p => !all.includes(p)) : [];
  if (!names.length) return { ok: false, error: 'no visible part to show', missing };
  const merged = mergeGlb(names.map(n => ({ name: n, bytes: s.exportBytes('glb', { part: n }) })));
  const stl = mergeStl(names.map(n => s.exportBytes('stl', { part: n })));
  let png = null, renderError = null;
  try {
    png = renderGlb(merged.bytes, { width: merged.tris > 600_000 ? 640 : 900, ...view });
  } catch (e) {
    renderError = e.message;
  }
  return { ok: true, names, missing, glb: merged.bytes, stl: new Uint8Array(stl), png: png ? new Uint8Array(png) : null, tris: merged.tris, renderError };
}

const handlers = {
  info: () => ({ spec: engine.spec() }),
  open: ({ conv }) => { drop(conv); session(conv); return { ok: true }; },
  drop: ({ conv }) => { drop(conv); return { ok: true }; },
  eval: ({ conv, code, strict }) => evalCode(conv, code, !!strict),
  inspect: ({ conv }) => { const o = session(conv).inspect(); return { text: o.text || '', parts: Object.keys(o.parts || {}) }; },
  reset: ({ conv }) => ({ text: session(conv).tx('reset') }),
  scene: ({ conv, ...opts }) => scene(conv, opts),
};

parentPort.on('message', ({ id, op, payload }) => {
  let result, error = null;
  try {
    const h = handlers[op];
    if (!h) throw new Error(`unknown op ${op}`);
    result = h(payload || {});
  } catch (e) {
    error = e.message;
  }
  const transfer = [];
  if (result) for (const k of ['glb', 'stl', 'png']) if (result[k]) transfer.push(result[k].buffer);
  parentPort.postMessage({ id, result, error }, transfer);
});

parentPort.postMessage({ ready: true });
