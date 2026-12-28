// "Approve and merge" on a bot's pull request approved it on GitHub first and read its checks after, so one that was
// red or still running was refused and left approved in the person's name. The checks are read first now.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';

import { ciFromRest } from '../ci-runs.mjs';

const source = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../reviews.ts'), 'utf8');
const fn = (name) => {
  const at = source.search(new RegExp(`\\n(export )?(async )?function ${ name }\\(`));

  assert.ok(at >= 0, name);

  return source.slice(at + 1, source.indexOf('\n}\n', at) + 3).replace(/^export /, '');
};

/** The merges over a GitHub whose one check ended as `conclusion`, keeping what was written. */
function github(conclusion, repository = 'o/r') {
  const wrote = [];
  const gh = async(method, at, body) => {
    if (method !== 'GET') {
      wrote.push([method, at.replace('/repos/o/r/', ''), body]);

      return {};
    }
    if (/\/check-runs/.test(at)) {
      return { check_runs: [{ name: 'build', status: conclusion ? 'completed' : 'in_progress', conclusion }] };
    }

    return /\/status$/.test(at) ? { statuses: [] } : { head: { sha: 'abc', ref: 'bump', repo: { full_name: repository } } };
  };

  return { wrote, ...new Function('gh', 'ciFromRest', 'DEFAULT_REPO', `${ stripTypeScriptTypes(['headToMerge', 'squash', 'mergePr', 'approveAndMerge'].map(fn).join('\n')) }\nreturn { mergePr, approveAndMerge };`)(gh, ciFromRest, 'o/r') };
}

test('a bot\'s pull request with a red or running check is neither approved nor merged', async() => {
  for (const [conclusion, said] of [['failure', /Checks are failing/], [null, /still running/]]) {
    const page = github(conclusion);

    await assert.rejects(page.approveAndMerge(1, 'o/r'), said);
    await assert.rejects(page.mergePr(1, 'o/r'), said);
    assert.deepEqual(page.wrote, []);
  }
});

test('a green one is approved, merged at the head whose checks were read, and its branch deleted unless it is a fork\'s', async() => {
  const page = github('success');

  await page.approveAndMerge(1, 'o/r');
  assert.deepEqual(page.wrote, [
    ['POST', 'pulls/1/reviews', { event: 'APPROVE' }], ['PUT', 'pulls/1/merge', { merge_method: 'squash', sha: 'abc' }], ['DELETE', 'git/refs/heads/bump', undefined],
  ]);
  const fork = github('success', 'someone/r');

  await fork.approveAndMerge(1, 'o/r');
  assert.deepEqual(fork.wrote.map(([method]) => method), ['POST', 'PUT']);
});
