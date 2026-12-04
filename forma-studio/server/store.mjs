import { mkdirSync, readFileSync, writeFileSync, renameSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export const CONV_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
export const SCENE_ID_RE = /^scene-\d{3,6}$/;
export const PREVIEW_ID_RE = /^preview-\d{3,6}$/;
export const validConvId = id => typeof id === 'string' && CONV_ID_RE.test(id);
export const validSceneId = id => typeof id === 'string' && SCENE_ID_RE.test(id);
export const validPreviewId = id => typeof id === 'string' && PREVIEW_ID_RE.test(id);

function writeJson(file, obj) {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(obj), { mode: 0o600 });
  renameSync(tmp, file);
}

function readJson(file, fallback) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return fallback; }
}

export class Store {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.convRoot = join(dataDir, 'conversations');
    this.formaRoot = join(dataDir, 'forma');
    this.settingsFile = join(dataDir, 'settings.json');
    for (const d of [this.convRoot, this.formaRoot]) mkdirSync(d, { recursive: true });
    this.cache = new Map();
  }

  getSettings() {
    return readJson(this.settingsFile, {});
  }

  updateSettings(patch) {
    const next = { ...this.getSettings(), ...patch };
    writeJson(this.settingsFile, next);
    return next;
  }

  convDir(id) {
    if (!validConvId(id)) throw new Error('invalid conversation id');
    return join(this.convRoot, id);
  }

  sceneDir(id) {
    return join(this.convDir(id), 'scenes');
  }

  exists(id) {
    return validConvId(id) && existsSync(join(this.convDir(id), 'conversation.json'));
  }

  get(id) {
    if (this.cache.has(id)) return this.cache.get(id);
    const dir = this.convDir(id);
    const now = new Date().toISOString();
    const conv = readJson(join(dir, 'conversation.json'), null) || { id, created_at: now, updated_at: now, evals: [], hidden: [], scenes: [] };
    this.cache.set(id, conv);
    return conv;
  }

  save(conv) {
    const dir = this.convDir(conv.id);
    mkdirSync(join(dir, 'scenes'), { recursive: true });
    conv.updated_at = new Date().toISOString();
    this.cache.set(conv.id, conv);
    writeJson(join(dir, 'conversation.json'), conv);
  }

  remove(id) {
    const dir = this.convDir(id);
    this.cache.delete(id);
    rmSync(dir, { recursive: true, force: true });
  }

  list() {
    return readdirSync(this.convRoot).filter(validConvId).filter(id => this.exists(id));
  }

  writeScene(id, sceneId, files) {
    if (!validSceneId(sceneId)) throw new Error('invalid scene id');
    const dir = this.sceneDir(id);
    mkdirSync(dir, { recursive: true });
    for (const [ext, bytes] of Object.entries(files)) if (bytes) writeFileSync(join(dir, `${sceneId}.${ext}`), bytes);
  }

  writePreview(conv, png) {
    conv.previews = (conv.previews || 0) + 1;
    const previewId = `preview-${String(conv.previews).padStart(4, '0')}`;
    const dir = join(this.convDir(conv.id), 'previews');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${previewId}.png`), png);
    this.save(conv);
    return previewId;
  }

  previewPath(id, previewId) {
    if (!validConvId(id) || !validPreviewId(previewId)) return null;
    const p = join(this.convDir(id), 'previews', `${previewId}.png`);
    return existsSync(p) ? p : null;
  }

  scenePath(id, sceneId, ext) {
    if (!validConvId(id) || !validSceneId(sceneId) || !['glb', 'png', 'stl'].includes(ext)) return null;
    const p = join(this.sceneDir(id), `${sceneId}.${ext}`);
    return existsSync(p) ? p : null;
  }
}
