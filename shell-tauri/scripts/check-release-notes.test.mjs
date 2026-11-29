// The release-note checker against the shared format samples
// (publishing/release-notes/format-samples/cases.json): for each sample, whether it is
// valid, whether it may ship in a release, its warnings, and the values that it reads.
//
//   node --test shell-tauri/scripts/check-release-notes.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { check, releaseOk } from './check-release-notes.mjs';

const samples = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'publishing', 'release-notes', 'format-samples');
const { cases } = JSON.parse(readFileSync(join(samples, 'cases.json'), 'utf8'));

for (const c of cases) {
  test(c.name, () => {
    const result = check(readFileSync(join(samples, c.name), 'utf8'), c.read_as);
    const errors = result.problems.filter((p) => p.level === 'E');
    assert.equal(errors.length === 0, c.valid, `valid: ${JSON.stringify(errors)}`);
    assert.equal(releaseOk(result), c.release_ok, 'release_ok');
    assert.deepEqual(result.problems.filter((p) => p.level === 'W').map((p) => p.rule), c.warnings, 'warnings');
    if (c.valid) assert.deepEqual(result.values, c.values, 'values');
  });
}

test('the samples cover every case', () => {
  assert.ok(cases.length >= 34, `${cases.length} cases`);
});
