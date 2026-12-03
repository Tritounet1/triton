import { Worker } from 'node:worker_threads';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const WORKER_URL = new URL('./engine-worker.mjs', import.meta.url);

export class EngineTimeoutError extends Error {
  constructor(ms) {
    super(`Forma evaluation exceeded the ${ms} ms limit; the engine was restarted and session history replayed`);
    this.code = 'FORMA_TIMEOUT';
  }
}

class EngineProcess {
  constructor(dir, log) {
    this.dir = dir;
    this.log = log;
    this.pending = new Map();
    this.nextId = 1;
    this.dead = false;
    this.worker = new Worker(WORKER_URL, { workerData: { dir } });
    this.ready = new Promise((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });
    this.ready.catch(() => {});
    this.worker.on('message', msg => {
      if (msg.ready) return this.readyResolve();
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(msg.error));
      else p.resolve(msg.result);
    });
    this.worker.on('error', e => this.fail(new Error(`Forma engine crashed: ${e.message}`)));
    this.worker.on('exit', code => this.fail(new Error(`Forma engine exited (code ${code})`)));
  }

  fail(err) {
    if (this.dead) return;
    this.dead = true;
    this.readyReject(err);
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }

  call(op, payload, timeoutMs) {
    if (this.dead) return Promise.reject(new Error('Forma engine is not running'));
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new EngineTimeoutError(timeoutMs));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.worker.postMessage({ id, op, payload });
    });
  }

  async terminate() {
    this.fail(new Error('Forma engine stopped'));
    await this.worker.terminate().catch(() => {});
  }
}

export class EngineHost {
  constructor({ timeoutMs = 120_000, loadTimeoutMs = 60_000, getEvals, log = () => {} }) {
    this.timeoutMs = timeoutMs;
    this.loadTimeoutMs = loadTimeoutMs;
    this.getEvals = getEvals;
    this.log = log;
    this.proc = null;
    this.version = null;
    this.dir = null;
    this.spec = '';
    this.skill = '';
    this.loaded = new Set();
    this.chain = Promise.resolve();
    this.restarts = 0;
  }

  lock(fn) {
    const p = this.chain.then(fn, fn);
    this.chain = p.catch(() => {});
    return p;
  }

  async spawn(dir) {
    const proc = new EngineProcess(dir, this.log);
    let timer;
    try {
      await Promise.race([
        proc.ready,
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Forma engine load timed out')), this.loadTimeoutMs); }),
      ]);
      const info = await proc.call('info', {}, this.loadTimeoutMs);
      return { proc, spec: info.spec };
    } catch (e) {
      await proc.terminate();
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  async respawn() {
    const old = this.proc;
    this.proc = null;
    this.loaded = new Set();
    if (old) await old.terminate();
    this.restarts++;
    const { proc } = await this.spawn(this.dir);
    this.proc = proc;
  }

  start(version, dir) {
    return this.lock(async () => {
      const { proc, spec } = await this.spawn(dir);
      const old = this.proc;
      const prev = [...this.loaded];
      this.proc = proc;
      this.version = version;
      this.dir = dir;
      this.spec = spec;
      this.skill = readSkill(dir);
      this.loaded = new Set();
      if (old) await old.terminate();
      return this.recover(prev);
    });
  }

  async call(op, payload, timeoutMs = this.timeoutMs) {
    if (!this.proc || this.proc.dead) await this.respawn();
    const proc = this.proc;
    try {
      return await proc.call(op, payload, timeoutMs);
    } catch (e) {
      if (proc === this.proc && (e instanceof EngineTimeoutError || proc.dead)) await this.respawn();
      throw e;
    }
  }

  async replay(conv) {
    const evals = this.getEvals(conv);
    this.loaded.delete(conv);
    await this.call('open', { conv });
    let failed = 0;
    for (const e of evals) {
      const r = await this.call('eval', { conv, code: e.code, strict: !!e.strict });
      if (!r.ok) failed++;
    }
    this.loaded.add(conv);
    return { conversation_id: conv, evals: evals.length, failed_evals: failed };
  }

  async recover(convs) {
    const done = [], failed = [];
    let pending = [...new Set(convs)];
    while (pending.length) {
      const conv = pending.shift();
      try {
        done.push(await this.replay(conv));
      } catch (e) {
        failed.push({ conversation_id: conv, error: e.message });
        if (!this.loaded.size) {
          const ok = new Set(failed.map(f => f.conversation_id));
          pending = [...new Set(convs)].filter(c => !ok.has(c));
          done.length = 0;
        }
      }
    }
    return { replayed: done, failed };
  }

  run(conv, op, payload = {}) {
    return this.lock(async () => {
      const before = [...this.loaded];
      let phase = 'replay';
      try {
        if (!this.loaded.has(conv)) await this.replay(conv);
        phase = 'op';
        return await this.call(op, { conv, ...payload });
      } catch (e) {
        if (e instanceof EngineTimeoutError) {
          const targets = phase === 'op' ? [...before, conv] : before.filter(c => c !== conv);
          e.recovery = await this.recover(targets);
          if (phase === 'replay') e.message = `Replaying this conversation's history exceeded the ${this.timeoutMs} ms limit; call forma_reset to start over`;
        }
        throw e;
      }
    });
  }

  drop(conv) {
    return this.lock(async () => {
      this.loaded.delete(conv);
      if (this.proc && !this.proc.dead) await this.call('drop', { conv }).catch(() => {});
    });
  }

  async stop() {
    await this.lock(async () => {
      if (this.proc) await this.proc.terminate();
      this.proc = null;
    });
  }
}

function readSkill(dir) {
  try {
    return readFileSync(join(dir, 'SKILL.md'), 'utf8').replace(/^---[\s\S]*?---\s*/, '');
  } catch {
    return '';
  }
}
