import { existsSync, readFileSync, readdirSync, mkdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { isVersion, cmpSemver } from './semver.mjs';

export const NPM_PKG = 'forma-3d';
export const REPO = 'wrong-nebula/forma';
const NPM_TTL = 10 * 60_000;
const GITHUB_TTL = 30 * 60_000;

function pkgVersion(dir) {
  try { return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version; } catch { return null; }
}

export function bundledDir() {
  return join(dirname(fileURLToPath(import.meta.resolve(NPM_PKG))), '..');
}

export class Versions {
  constructor({ formaRoot, fetchImpl = globalThis.fetch, githubToken = '', npmBin = 'npm', npmCache }) {
    this.formaRoot = formaRoot;
    this.fetch = fetchImpl;
    this.githubToken = githubToken;
    this.npmBin = npmBin;
    this.npmCache = npmCache || join(formaRoot, '.npm-cache');
    this.bundledDir = bundledDir();
    this.bundled = pkgVersion(this.bundledDir);
    this.npm = { at: 0, data: null, error: null };
    this.github = { at: 0, data: null, error: null };
    this.installChain = Promise.resolve();
    this.installing = new Set();
  }

  installDir(v) {
    return join(this.formaRoot, v);
  }

  pkgDir(v) {
    return join(this.installDir(v), 'node_modules', NPM_PKG);
  }

  isInstalled(v) {
    return isVersion(v) && pkgVersion(this.pkgDir(v)) === v;
  }

  dirFor(v) {
    if (!isVersion(v)) return null;
    if (this.isInstalled(v)) return this.pkgDir(v);
    if (v === this.bundled) return this.bundledDir;
    return null;
  }

  installed() {
    const set = new Set();
    if (this.bundled) set.add(this.bundled);
    if (existsSync(this.formaRoot)) for (const v of readdirSync(this.formaRoot)) if (this.isInstalled(v)) set.add(v);
    return [...set].sort((a, b) => cmpSemver(b, a));
  }

  async getJson(url, headers = {}) {
    const r = await this.fetch(url, { headers: { 'User-Agent': 'forma-studio', Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error(`${url} -> HTTP ${r.status}`);
    return r.json();
  }

  async refresh({ force = false } = {}) {
    const now = Date.now();
    const jobs = [];
    if (force || !this.npm.data || now - this.npm.at > NPM_TTL) {
      jobs.push(this.getJson(`https://registry.npmjs.org/${NPM_PKG}`).then(
        data => { this.npm = { at: Date.now(), data, error: null }; },
        e => { this.npm = { ...this.npm, at: Date.now(), error: e.message }; },
      ));
    }
    if (force || !this.github.data || now - this.github.at > GITHUB_TTL) {
      const headers = { Accept: 'application/vnd.github+json', ...(this.githubToken ? { Authorization: `Bearer ${this.githubToken}` } : {}) };
      jobs.push(this.getJson(`https://api.github.com/repos/${REPO}/releases?per_page=100`, headers).then(
        data => { this.github = { at: Date.now(), data: Array.isArray(data) ? data : [], error: null }; },
        e => { this.github = { ...this.github, at: Date.now(), error: e.message }; },
      ));
    }
    await Promise.all(jobs);
  }

  async list(active, { force = false } = {}) {
    await this.refresh({ force });
    const installed = this.installed();
    const releases = new Map();
    for (const r of this.github.data || []) {
      if (r.draft || typeof r.tag_name !== 'string') continue;
      const v = r.tag_name.replace(/^v/, '');
      if (isVersion(v)) releases.set(v, r);
    }
    const npmData = this.npm.data;
    const npmVersions = Object.keys(npmData?.versions || {}).filter(v => isVersion(v) && !v.startsWith('0.0.0'));
    const names = new Set(npmVersions);
    if (!npmData) for (const v of [...installed, ...releases.keys()]) names.add(v);
    const available = [...names].sort((a, b) => cmpSemver(b, a)).map(v => {
      const rel = releases.get(v);
      return {
        version: v,
        published_at: rel?.published_at || npmData?.time?.[v] || null,
        notes: rel?.body || '',
        release_url: rel?.html_url || null,
        prerelease: rel ? !!rel.prerelease : v.includes('-'),
        on_npm: npmVersions.includes(v),
        installed: installed.includes(v),
        bundled: v === this.bundled,
        active: v === active,
        installing: this.installing.has(v),
      };
    });
    let latest = npmData?.['dist-tags']?.latest;
    if (!isVersion(latest)) latest = available.find(x => !x.prerelease)?.version || null;
    const errors = [this.npm.error && `npm: ${this.npm.error}`, this.github.error && `github: ${this.github.error}`].filter(Boolean);
    return {
      active,
      bundled: this.bundled,
      installed,
      available,
      latest,
      updateAvailable: !!(latest && active && cmpSemver(latest, active) > 0),
      checked_at: new Date(Math.max(this.npm.at, this.github.at) || Date.now()).toISOString(),
      errors,
    };
  }

  install(v) {
    if (!isVersion(v)) return Promise.reject(Object.assign(new Error('invalid version'), { status: 400 }));
    const run = async () => {
      if (this.isInstalled(v) || v === this.bundled) return { version: v, already: true, log: '' };
      this.installing.add(v);
      const dir = this.installDir(v);
      mkdirSync(dir, { recursive: true });
      try {
        const log = await new Promise((resolve, reject) => {
          execFile(this.npmBin, ['install', '--prefix', dir, `${NPM_PKG}@${v}`, '--no-audit', '--no-fund', '--omit=dev', '--no-package-lock', '--ignore-scripts'], {
            timeout: 5 * 60_000,
            maxBuffer: 4 * 1024 * 1024,
            env: { ...process.env, npm_config_update_notifier: 'false', npm_config_cache: this.npmCache },
          }, (err, stdout, stderr) => {
            if (err) reject(new Error(`npm install failed: ${String(stderr || err.message).slice(-800)}`));
            else resolve(`${stdout}${stderr}`.slice(-2000));
          });
        });
        if (!this.isInstalled(v)) throw new Error(`npm install did not produce ${NPM_PKG}@${v}`);
        return { version: v, already: false, log };
      } catch (e) {
        rmSync(dir, { recursive: true, force: true });
        throw Object.assign(e, { status: 502 });
      } finally {
        this.installing.delete(v);
      }
    };
    const p = this.installChain.then(run, run);
    this.installChain = p.catch(() => {});
    return p;
  }

  uninstall(v, active) {
    if (!isVersion(v)) throw Object.assign(new Error('invalid version'), { status: 400 });
    if (v === active) throw Object.assign(new Error('cannot delete the active version'), { status: 409 });
    if (v === this.bundled) throw Object.assign(new Error('cannot delete the bundled version'), { status: 409 });
    if (!this.isInstalled(v)) throw Object.assign(new Error('version not installed'), { status: 404 });
    rmSync(this.installDir(v), { recursive: true, force: true });
  }
}
