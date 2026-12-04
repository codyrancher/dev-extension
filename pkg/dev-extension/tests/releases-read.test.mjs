/**
 * GET /releases's helpers (dev-api/releases-read.mjs): the questions it asks GitHub and how it trims the answers.
 * The rules that read them are releases-model.mjs's, tested in releases-model.test.mjs.
 *
 * `node --test pkg/dev-extension/tests/releases-read.test.mjs`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RELEASES_TESTS_TTL_MS, releasesChecksOf, releasesGithubErrors, releasesLookup, releasesMemoryNext, releasesPrimeKeep, releasesPrsIn,
  releasesQuery, releasesStaging, releasesStep3, releasesTablesOf, releasesTestsAnswer, releasesTestsKeep, releasesTestsQuery,
  releasesTestsWanted, releasesTrim, releasesVersionsIn, releasesWithin,
} from '../dev-api/releases-read.mjs';

const REPOS = { dashboard: 'o/dashboard', rancher: 'o/rancher', dynamicContent: 'o/content' };

test('the first query asks for every version\'s tags and each minor\'s branches, and nothing that is not a version', () => {
  const query = releasesQuery(REPOS, ['v2.16.0', 'v2.16.1', 'v2.16.x', '"bad"']);

  assert.match(query, /tv2_16_0:release\(tagName:"v2\.16\.0"\)/);
  assert.match(query, /tv2_16_1:release\(tagName:"v2\.16\.1"\)/);
  assert.match(query, /r2_16:object\(expression:"release-2\.16"\)/, 'a minor\'s release branch');
  assert.ok(!/r2_16_1|bad|2\.16\.x/.test(query));
  assert.match(query, /refPrefix:"refs\/heads\/"/);
});

test('a pull request\'s e2e checks are read from both ends of its list, each once', () => {
  assert.match(releasesTestsQuery(REPOS, [18947], {}), /f:contexts\(first:100\).*l:contexts\(last:100\)/);
  const run = (name, url) => ({
    name, status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: url, checkSuite: { workflowRun: { runAttempt: 2 } },
  });
  const pr = {
    commits: {
      nodes: [{
        commit: {
          statusCheckRollup: {
            f: { nodes: [run('lint', 'a'), run('e2e-test (admin)', 'b')] },
            l: { nodes: [run('e2e-test (admin)', 'b'), run('e2e-test (standard)', 'c'), {}] },
          },
        },
      }],
    },
  };

  assert.deepEqual(releasesChecksOf(pr).map((c) => `${ c.name } ${ c.attempt }`), ['e2e-test (admin) 2', 'e2e-test (standard) 2']);
  assert.deepEqual(releasesChecksOf(null), []);
});

test('step 3 keeps one line of rancher\'s setting and the commit that wrote it', () => {
  const rancher = {
    f2_16: { text: 'package settings\n\n\tUIDashboardIndex = NewSetting("ui-dashboard-index", "https://example.invalid/dashboard/release-2.16/index.html")\n' },
    s2_16: { blame: { ranges: [{ startingLine: 1, endingLine: 2, commit: { oid: 'a' } }, { startingLine: 3, endingLine: 3, commit: { oid: 'b' } }] } },
    f2_17: null,
    refs:  {},
  };

  assert.deepEqual(releasesStep3(rancher), {
    2.16: { line: 'UIDashboardIndex = NewSetting("ui-dashboard-index", "https://example.invalid/dashboard/release-2.16/index.html")', oid: 'b' },
    2.17: null,
  });
  assert.deepEqual(Object.keys(rancher), ['refs'], 'the file and its blame are not handed on');
});

test('the answer is trimmed to each line\'s milestone and each file\'s text', () => {
  const file = (text) => ({ object: { text } });
  const data = {
    d: {
      m: {
        bm: { nodes: [{ oid: 'a', file: file(JSON.stringify({ branches: { master: { milestone: { version: 'v2.17.0', codeFreeze: false }, other: 1 } } })) }, { oid: 'b', file: file('not json') }] },
        vj: { nodes: [{ oid: 'c', file: file('CURRENT_RANCHER_VERSION = \'2.16\'') }] },
      },
      r2_16: { vj: { nodes: [{ oid: 'd', file: null }] } },
    },
  };

  releasesTrim(data);
  assert.deepEqual(data.d.m.bm.nodes, [{ oid: 'a', branches: { master: { version: 'v2.17.0', codeFreeze: false } } }, { oid: 'b', branches: null }]);
  assert.deepEqual(data.d.m.vj.nodes, [{ oid: 'c', text: 'CURRENT_RANCHER_VERSION = \'2.16\'' }]);
  assert.deepEqual(data.d.r2_16.vj.nodes, [{ oid: 'd', text: null }]);
});

test('merged pull requests since the oldest commit read, and the planning tables kept by their first version', () => {
  const pr = (number, state) => ({ number, state });
  const history = { nodes: [{ committedDate: '2026-12-01', associatedPullRequests: { nodes: [pr(1, 'MERGED'), pr(2, 'OPEN')] } }, { committedDate: '2025-01-01', associatedPullRequests: { nodes: [pr(3, 'MERGED')] } }] };

  assert.deepEqual(releasesPrsIn([history, null], '2026-01-01'), [1]);
  const storage = '<p>x</p><table><tr><td>Rancher v2.16.1 - Prime</td><td>Code Freeze</td></tr></table><table><tr><td>Rancher v2.99.0 - notes</td></tr></table>';

  assert.deepEqual(Object.keys(releasesTablesOf(storage)), ['v2.16.1'], 'a table without a code freeze is not kept');
  assert.deepEqual(releasesVersionsIn(['Rancher v2.16.1 and Rancher v2.15.5', 'Rancher v2.16.1']), ['v2.16.1', 'v2.15.5']);
  assert.deepEqual(releasesVersionsIn(['<p><strong>Rancher</strong>&nbsp;v2.16.2 - Prime</p>', 'Rancher<br/>v2.16.3']), ['v2.16.2', 'v2.16.3'], 'read from the text, as the page reads the tables');
});

test('a dates memory that could not be read is never written over, and nothing older than the first release is kept', () => {
  const at = '2026-12-04T10:00:00Z';
  const failed = releasesMemoryNext({ ok: false, error: '503 from the API' }, { 'v2.16.1': '<table>a</table>' }, at);

  assert.equal(failed.write, null, 'a failed read writes nothing');
  assert.deepEqual([failed.memory.tables, failed.memory.error], [{}, '503 from the API']);

  const stored = {
    tables: { 'v2.14.0': 'old', 'v2.16.0': 'kept', 'v2.16.1': 'b' }, on: ['v2.16.0', 'v2.16.1'], left: { 'v2.14.0': '2026-01-01T00:00:00Z' },
  };
  const next = releasesMemoryNext({ ok: true, value: stored }, { 'v2.16.1': 'b', 'v2.16.2': 'c' }, at);

  assert.deepEqual(next.write, {
    tables: { 'v2.16.0': 'kept', 'v2.16.1': 'b', 'v2.16.2': 'c' }, on: ['v2.16.1', 'v2.16.2'], left: { 'v2.16.0': at },
  }, 'a table the page dropped is kept with the day it left; v2.14.0 is pruned');
  assert.equal(releasesMemoryNext({ ok: true, value: next.write }, { 'v2.16.1': 'b', 'v2.16.2': 'c' }, '2026-12-05T10:00:00Z').write, null, 'nothing changed: no write');
  assert.equal(releasesMemoryNext({ ok: true, value: stored }, null, at).write, null, 'no planning page: no write');
  assert.deepEqual(releasesMemoryNext({ ok: true, value: null }, { 'v2.16.1': 'b' }, at).write, { tables: { 'v2.16.1': 'b' }, on: ['v2.16.1'], left: {} }, 'the first read');
});

test('staging is the chart index\'s newest build of each line, and a lookup that fails is asked again', async() => {
  const heads = new Map([['2.16', { tag: 'v2.16.0-99327e5-head' }], ['2.15', { tag: 'v2.15.4-02df4c6-head' }], ['2.13', { tag: 'v2.13.12-e106048-head' }]]);
  const dates = new Map();
  const asked = [];
  let fail = true;
  const date = async(tag) => {
    asked.push(tag);
    if (tag.startsWith('v2.15') && fail) {
      throw new Error('401');
    }

    return tag.startsWith('v2.13') ? { exists: false } : { exists: true, created: `${ tag.slice(1, 5) }-dec` };
  };
  const errors = [];
  const first = await releasesStaging(['2.16', '2.15', '2.13', '2.12'], heads, date, dates, errors);

  assert.deepEqual(errors, ['staging: 401'], 'said, as a Prime lookup that fails is');
  assert.deepEqual(first, {
    2.16: { tag: 'v2.16.0-99327e5-head', exists: true, date: '2.16-dec' }, 2.15: null, 2.13: { tag: 'v2.13.12-e106048-head', exists: false, date: '' }, 2.12: { tag: '', exists: false, date: '' },
  }, 'a failed lookup is Unknown (null), not "no image"');
  assert.deepEqual([...dates.keys()], ['v2.16.0-99327e5-head'], 'only a date is kept');
  fail = false;
  asked.length = 0;
  const second = await releasesStaging(['2.16', '2.15', '2.13'], heads, date, dates);

  assert.deepEqual(asked.sort(), ['v2.13.12-e106048-head', 'v2.15.4-02df4c6-head'], 'the failed one and the missing one are asked again, the dated one is not');
  assert.equal(second['2.15'].date, '2.15-dec');
});

test('finished checks are kept for a while; running, empty and failed reads are asked again', () => {
  const done = [{ status: 'COMPLETED', conclusion: 'SUCCESS' }];

  assert.equal(releasesTestsKeep(done), true);
  assert.equal(releasesTestsKeep([{ status: 'IN_PROGRESS' }]), false);
  assert.equal(releasesTestsKeep([]), false, 'no e2e checks yet');
  assert.equal(releasesTestsKeep(null), false, 'a failed read');
  const kept = new Map([[1, { checks: done, at: 0 }], [2, { checks: done, at: 1_000 }]]);

  assert.deepEqual(releasesTestsWanted([1, 2, 3], kept, RELEASES_TESTS_TTL_MS + 500), [1, 3], 'one kept too long and one never read');
});

test('a fresh read of a pull request\'s checks wins over what an earlier read kept', () => {
  const passed = [{ status: 'COMPLETED', conclusion: 'SUCCESS' }];
  const rerun = [{ status: 'IN_PROGRESS', conclusion: null }];
  const kept = new Map([[1, { checks: passed, at: 0 }], [2, { checks: passed, at: 0 }], [3, { checks: passed, at: 0 }]]);
  const now = RELEASES_TESTS_TTL_MS + 1;

  assert.equal(releasesTestsAnswer(kept, 1, rerun, now), rerun, 'rerun since: the run now, not the old pass');
  assert.equal(kept.has(1), false, 'and the old pass is not kept to come back later');
  assert.equal(releasesTestsAnswer(kept, 2, undefined, now), passed, 'not asked this time: what was kept');
  assert.equal(releasesTestsAnswer(kept, 3, null, now), passed, 'the read failed: the finished run read before');
  assert.equal(releasesTestsAnswer(kept, 4, null, now), null, 'never read: Unknown');
  const failed = [{ status: 'COMPLETED', conclusion: 'FAILURE' }];

  assert.equal(releasesTestsAnswer(kept, 2, failed, now), failed);
  assert.deepEqual(kept.get(2), { checks: failed, at: now }, 'a finished run read now is kept from now');
  assert.deepEqual(releasesTestsAnswer(kept, 5, [], now), [], 'no e2e checks: said, not kept');
});

test('a Prime image is kept only with its build date, and GitHub\'s errors keep the field each failed on', () => {
  assert.equal(releasesPrimeKeep({ exists: true, created: '2026-12-15T09:00:00Z' }), true);
  assert.equal(releasesPrimeKeep({ exists: true, created: '' }), false, 'its date could not be read: asked again');
  assert.equal(releasesPrimeKeep({ exists: false }), false);
  assert.deepEqual(releasesGithubErrors([
    { message: 'Something went wrong', path: ['r', 'tv2_16_1'] },
    { message: 'Timeout', path: ['d', 'm', 'bm', 'nodes', 3] },
    new Error('GitHub answered 502.'),
  ]), [
    { message: 'Something went wrong', path: 'r.tv2_16_1' }, { message: 'Timeout', path: 'd.m.bm.nodes.3' }, { message: 'GitHub answered 502.', path: '' },
  ]);
  assert.deepEqual(releasesGithubErrors(undefined), []);
});

test('the image pass\'s budget ends every request still out, and every one made after, as Unknown', async() => {
  const budget = new AbortController();
  // A registry that never answers: each request waits until its signal ends it, and fails at once if it already has,
  // as fetch does.
  const silent = (url, init) => new Promise((resolve, reject) => {
    if (init.signal.aborted) {
      reject(init.signal.reason);
    }
    init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
  });
  const within = releasesWithin(budget.signal, silent);
  const errors = [];
  const pass = releasesLookup(['v1', 'v2', 'v3', 'v4'], new Map(), (v) => within(v, { signal: AbortSignal.timeout(60_000) }), () => true, errors, 2);

  setTimeout(() => budget.abort(new Error('budget')), 20);
  assert.deepEqual(await pass, {
    v1: null, v2: null, v3: null, v4: null,
  }, 'two were running, two not yet started');
  assert.deepEqual(errors, ['budget']);
  const own = new AbortController();
  const late = releasesWithin(new AbortController().signal, silent)('x', { signal: own.signal });

  own.abort(new Error('its own timeout'));
  await assert.rejects(late, /its own timeout/, 'a request\'s own timeout still holds');
});

test('a lookup that throws is Unknown and not kept, and what the rule accepts is kept', async() => {
  const kept = new Map();
  const errors = [];
  let calls = 0;
  const ask = async(v) => {
    calls++;
    if (v === 'v2') {
      throw new Error('registry timed out');
    }

    return { exists: v === 'v1' };
  };
  const got = await releasesLookup(['v1', 'v2', 'v3'], kept, ask, (x) => x.exists, errors);

  assert.deepEqual(got, { v1: { exists: true }, v2: null, v3: { exists: false } });
  assert.deepEqual([[...kept.keys()], errors], [['v1'], ['registry timed out']]);
  await releasesLookup(['v1', 'v2', 'v3'], kept, ask, (x) => x.exists, []);
  assert.equal(calls, 5, 'v2 and v3 are asked again, v1 is not');
});
