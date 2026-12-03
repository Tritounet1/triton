#!/usr/bin/env node
import { cpSync, readFileSync, writeFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const prefix = args[args.indexOf('--prefix') + 1];
const spec = args.find(a => a.startsWith('forma-3d@'));
const version = spec.slice('forma-3d@'.length);
if (version === '9.9.9') {
  console.error('npm ERR! 404 No match found for version 9.9.9');
  process.exit(1);
}
const src = join(dirname(fileURLToPath(import.meta.resolve('forma-3d'))), '..');
const dst = join(prefix, 'node_modules', 'forma-3d');
mkdirSync(dst, { recursive: true });
cpSync(src, dst, { recursive: true });
const pkg = JSON.parse(readFileSync(join(dst, 'package.json'), 'utf8'));
pkg.version = version;
writeFileSync(join(dst, 'package.json'), JSON.stringify(pkg));
appendFileSync(join(dst, 'SKILL.md'), `\nFAKE-BUILD-${version}\n`);
console.log(`added 1 package (fake ${version})`);
