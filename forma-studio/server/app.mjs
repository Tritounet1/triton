import { createServer } from 'node:http';
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { createHash, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { Store, validConvId, validPreviewId, validSceneId } from './store.mjs';
import { Versions } from './versions.mjs';
import { EngineHost } from './engine.mjs';
import { createToolRunner, createMcpServer } from './tools.mjs';
import { isVersion } from './semver.mjs';
import { AnimTool } from './anim.mjs';

const SERVICE_VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const MAX_BODY = 8 * 1024 * 1024;
const MIME = { glb: 'model/gltf-binary', png: 'image/png', stl: 'model/stl' };

const digest = s => createHash('sha256').update(String(s)).digest();

export function checkBearer(header, token) {
  const m = /^Bearer (.+)$/.exec(header || '');
  if (!m) return false;
  return timingSafeEqual(digest(m[1]), digest(token));
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(data), 'Cache-Control': 'no-store' });
  res.end(data);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, 'request body too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve(undefined);
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new HttpError(400, 'invalid JSON body')); }
    });
    req.on('error', reject);
  });
}

export async function createApp({
  token,
  dataDir = '/data',
  evalTimeoutMs = 120_000,
  githubToken = '',
  animBin = '',
  fetchImpl = globalThis.fetch,
  npmBin = 'npm',
  log = (...a) => console.log(new Date().toISOString(), ...a),
} = {}) {
  if (!token) throw new Error('FORMA_TOKEN is required');
  const store = new Store(dataDir);
  const versions = new Versions({ formaRoot: store.formaRoot, fetchImpl, githubToken, npmBin, npmCache: join(dataDir, '.npm-cache') });
  const host = new EngineHost({ timeoutMs: evalTimeoutMs, getEvals: conv => store.get(conv).evals, log });

  let wanted = store.getSettings().formaVersion;
  if (wanted && !versions.dirFor(wanted)) {
    log(`persisted Forma ${wanted} is not installed, falling back to bundled ${versions.bundled}`);
    wanted = null;
  }
  const initial = wanted || versions.bundled;
  try {
    await host.start(initial, versions.dirFor(initial));
  } catch (e) {
    if (initial === versions.bundled) throw e;
    log(`Forma ${initial} failed to load (${e.message}), falling back to bundled ${versions.bundled}`);
    await host.start(versions.bundled, versions.bundledDir);
  }
  log(`Forma ${host.version} loaded`);

  const anim = AnimTool.available(animBin) ? new AnimTool({ bin: animBin, tmpRoot: join(dataDir, 'tmp') }) : null;
  let animVersion = null;
  if (anim) {
    try {
      animVersion = await anim.version();
      log(`tritou-anim ${animVersion} enabled`);
    } catch (e) {
      log(`tritou-anim at ${animBin} does not run (${e.message}), animation tools disabled`);
    }
  }
  const animTool = animVersion ? anim : null;
  const callTool = createToolRunner({ host, store, anim: animTool });

  async function handleMcp(req, res) {
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST', 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed (stateless server)' }, id: null }));
      return;
    }
    const body = await readBody(req);
    const server = createMcpServer({ host, callTool, serverVersion: SERVICE_VERSION, anim: !!animTool });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  }

  function sendFile(res, path, ext) {
    const st = statSync(path);
    res.writeHead(200, { 'Content-Type': MIME[ext], 'Content-Length': st.size, 'Cache-Control': 'private, max-age=31536000, immutable' });
    createReadStream(path).pipe(res);
  }

  async function route(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    const method = req.method;

    if (path === '/health' && method === 'GET') {
      return sendJson(res, 200, { ok: true, service: 'forma-studio', version: SERVICE_VERSION, forma: host.version, anim: animVersion, restarts: host.restarts });
    }
    if (!checkBearer(req.headers.authorization, token)) {
      res.setHeader('WWW-Authenticate', 'Bearer');
      return sendJson(res, 401, { error: 'unauthorized' });
    }
    if (path === '/mcp') return handleMcp(req, res);

    if (path === '/versions' && method === 'GET') return sendJson(res, 200, await versions.list(host.version));
    if (path === '/versions/check' && method === 'POST') return sendJson(res, 200, await versions.list(host.version, { force: true }));

    let m = /^\/versions\/([^/]+)(?:\/(install|activate))?$/.exec(path);
    if (m) {
      const v = decodeURIComponent(m[1]);
      if (!isVersion(v)) throw new HttpError(400, 'invalid version');
      if (m[2] === 'install' && method === 'POST') {
        const r = await versions.install(v);
        return sendJson(res, 200, { ok: true, version: v, already_installed: r.already, log: r.log });
      }
      if (m[2] === 'activate' && method === 'POST') {
        const dir = versions.dirFor(v);
        if (!dir) throw new HttpError(404, `Forma ${v} is not installed`);
        const previous = host.version;
        let rec;
        try {
          rec = await host.start(v, dir);
        } catch (e) {
          throw new HttpError(500, `could not load Forma ${v}: ${e.message}`);
        }
        store.updateSettings({ formaVersion: v });
        log(`Forma switched ${previous} -> ${v}`);
        return sendJson(res, 200, { ok: true, previous, active: v, ...rec });
      }
      if (!m[2] && method === 'DELETE') {
        versions.uninstall(v, host.version);
        return sendJson(res, 200, { ok: true, deleted: v });
      }
      throw new HttpError(405, 'method not allowed');
    }

    m = /^\/conversations\/([^/]+)\/previews\/([^/]+)$/.exec(path);
    if (m) {
      if (method !== 'GET') throw new HttpError(405, 'method not allowed');
      let id;
      try { id = decodeURIComponent(m[1]); } catch { throw new HttpError(400, 'invalid conversation id'); }
      const pm = /^([^.]+)\.png$/.exec(m[2]);
      if (!validConvId(id) || !pm || !validPreviewId(pm[1])) throw new HttpError(400, 'invalid preview file');
      const p = store.previewPath(id, pm[1]);
      if (!p) throw new HttpError(404, 'not found');
      return sendFile(res, p, 'png');
    }

    m = /^\/conversations\/([^/]+)(?:\/scenes(?:\/([^/]+))?)?$/.exec(path);
    if (m) {
      let id;
      try { id = decodeURIComponent(m[1]); } catch { throw new HttpError(400, 'invalid conversation id'); }
      if (!validConvId(id)) throw new HttpError(400, 'invalid conversation id');
      const file = m[2];
      if (file === undefined && path.endsWith('/scenes') && method === 'GET') {
        const conv = store.exists(id) ? store.get(id) : null;
        return sendJson(res, 200, { conversation_id: id, scenes: conv ? conv.scenes : [], hidden: conv ? conv.hidden : [], evals: conv ? conv.evals.length : 0 });
      }
      if (file === undefined && !path.endsWith('/scenes') && method === 'DELETE') {
        await host.drop(id);
        store.remove(id);
        return sendJson(res, 200, { ok: true, deleted: id });
      }
      if (file !== undefined && method === 'GET') {
        const fm = /^([^.]+)\.(glb|png|stl)$/.exec(file);
        if (!fm || !validSceneId(fm[1])) throw new HttpError(400, 'invalid scene file');
        const p = store.scenePath(id, fm[1], fm[2]);
        if (!p) throw new HttpError(404, 'not found');
        return sendFile(res, p, fm[2]);
      }
      throw new HttpError(405, 'method not allowed');
    }
    throw new HttpError(404, 'not found');
  }

  const server = createServer((req, res) => {
    route(req, res).catch(e => {
      const status = e.status || 500;
      if (status >= 500) log(`${req.method} ${req.url} -> ${status}: ${e.message}`);
      if (res.headersSent) return res.destroy();
      sendJson(res, status, { error: e.message });
    });
  });
  server.requestTimeout = 0;

  return {
    server,
    host,
    store,
    versions,
    async close() {
      const closed = new Promise(r => server.close(() => r()));
      server.closeAllConnections();
      await closed;
      await host.stop();
    },
  };
}
