import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const TIMEOUT_MS = 60_000;
const MAX_OUTPUT = 32 * 1024 * 1024;

export class AnimError extends Error {}

export function embeddedOps(glb) {
  try {
    const json = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString('utf8'));
    const ops = json?.asset?.extras?.tritou_anim?.ops;
    return Array.isArray(ops) ? ops : null;
  } catch {
    return null;
  }
}

function run(bin, args) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: TIMEOUT_MS, maxBuffer: MAX_OUTPUT, encoding: 'utf8' }, (error, stdout, stderr) => {
      if (error) {
        const message = String(stderr || '').trim().replace(/^error: /, '') || error.message;
        reject(new AnimError(message));
      } else resolve({ stdout, stderr });
    });
  });
}

export class AnimTool {
  constructor({ bin, tmpRoot }) {
    this.bin = bin;
    this.tmpRoot = tmpRoot;
    mkdirSync(tmpRoot, { recursive: true });
  }

  static available(bin) {
    return !!bin && existsSync(bin);
  }

  async version() {
    const { stdout } = await run(this.bin, ['--version']);
    return stdout.trim().split(/\s+/).pop();
  }

  async withDir(fn) {
    const dir = mkdtempSync(join(this.tmpRoot, 'anim-'));
    try {
      return await fn(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  async build(baseGlb, ops) {
    if (!ops.length) return { glb: readFileSync(baseGlb), warnings: [], ops: [] };
    return this.withDir(async dir => {
      const script = join(dir, 'script.json');
      const out = join(dir, 'out.glb');
      writeFileSync(script, JSON.stringify({ ops }));
      const { stderr } = await run(this.bin, ['apply', baseGlb, '-s', script, '-o', out]);
      const warnings = stderr.split('\n').filter(l => l.startsWith('warning: ')).map(l => l.slice(9));
      const glb = readFileSync(out);
      return { glb, warnings, ops: embeddedOps(glb) ?? ops };
    });
  }

  async onGlb(glb, fn) {
    return this.withDir(async dir => {
      const file = join(dir, 'model.glb');
      writeFileSync(file, glb);
      return fn(file, dir);
    });
  }

  inspect(glb) {
    return this.onGlb(glb, async file => JSON.parse((await run(this.bin, ['inspect', file, '--json'])).stdout));
  }

  check(glb, clip, samples) {
    return this.onGlb(glb, async file => {
      const args = ['check', file, '--clip', clip, '--json'];
      if (samples) args.push('--samples', String(samples));
      return JSON.parse((await run(this.bin, args)).stdout);
    });
  }

  render(glb, { clip, frames, times, azimuth, elevation, zoom }) {
    return this.onGlb(glb, async (file, dir) => {
      const out = join(dir, 'sheet.png');
      const args = ['render', file, '-o', out];
      if (clip) args.push('--clip', clip);
      if (times?.length) args.push('--times', times.join(','));
      else if (frames) args.push('--frames', String(frames));
      if (azimuth !== undefined) args.push(`--azimuth=${azimuth}`);
      if (elevation !== undefined) args.push(`--elevation=${elevation}`);
      if (zoom !== undefined) args.push(`--zoom=${zoom}`);
      const { stderr } = await run(this.bin, args);
      const m = /times \[([^\]]*)\]/.exec(stderr);
      const used = m ? m[1].split(',').map(s => Number(s.trim())).filter(Number.isFinite) : [];
      return { png: readFileSync(out), times: used };
    });
  }
}
