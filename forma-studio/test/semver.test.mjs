import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cmpSemver, isVersion } from '../server/semver.mjs';

test('validates versions', () => {
  for (const v of ['0.4.2', '1.0.0-rc.1', '10.20.30', '1.0.0-alpha-1']) assert.ok(isVersion(v), v);
  for (const v of ['0.4', '01.2.3', 'v1.2.3', '1.2.3; rm -rf /', '../1.2.3', '1.2.3-', '', null]) assert.ok(!isVersion(v), String(v));
});

test('orders versions', () => {
  const sorted = ['0.4.10', '0.4.2', '1.0.0', '1.0.0-rc.1', '1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-beta.11', '1.0.0-beta.2', '0.0.0-stage'].sort(cmpSemver);
  assert.deepEqual(sorted, ['0.0.0-stage', '0.4.2', '0.4.10', '1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0']);
  assert.equal(cmpSemver('0.4.2', '0.4.2'), 0);
  assert.ok(cmpSemver('0.5.0', '0.4.9') > 0);
});
