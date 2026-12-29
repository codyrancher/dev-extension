// "Approve and merge" on a bot's pull request approved it on GitHub first and read its checks after, so one that was
// red or still running was refused and left approved in the person's name. The checks are read first now.
//
// And a merge has two ways, squashed or with a merge commit (the person, 2026-12-29): each write takes the way it is
// given and none of its own, the question's words and what is sent are the same way, and one press merges once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';

import { ciFromRest } from '../ci-runs.mjs';
import {
  MERGE_HELD, mergeWay, mergeRows, mergeQuestion, mergeNotice, mergeRefused, refusedMethod,
} from '../merge-ways.mjs';

const source = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../reviews.ts'), 'utf8');
const fn = (name) => {
  const at = source.search(new RegExp(`\\n(export )?(async )?function ${ name }[(<]`));

  assert.ok(at >= 0, name);

  return source.slice(at + 1, source.indexOf('\n}\n', at) + 3).replace(/^export /, '');
};

/**
 * The merges over a GitHub whose one check ended as `conclusion`, keeping what was written. `refuse(method, body)` throws
 * GitHub's refusal of a write; `hold` is awaited before the first merge is answered.
 */
function github(conclusion, { repository = 'o/r', refuse = () => {}, hold = null, head = () => 'abc', pull = {} } = {}) {
  const wrote = [];
  const off = [];
  const merged = [];
  const gh = async(method, at, body) => {
    if (method !== 'GET') {
      wrote.push([method, at.replace('/repos/o/r/', ''), body]);
      if (/\/merge$/.test(at)) {
        const first = hold;

        hold = null;
        await first;
      }
      refuse(method, body);

      return {};
    }
    if (/\/check-runs/.test(at)) {
      return { check_runs: [{ name: 'build', status: conclusion ? 'completed' : 'in_progress', conclusion }] };
    }

    return /\/status$/.test(at) ? { statuses: [] } : { ...pull, head: { sha: head(), ref: 'bump', repo: { full_name: repository } } };
  };
  const deps = {
    gh, ciFromRest, MERGE_HELD, mergeWay, mergeRefused, refusedMethod, noteRefusedMerge: (repo, method) => off.push([repo, method]), noteMerged: (repo, num) => merged.push(`${ repo }#${ num }`), DEFAULT_REPO: 'o/r',
  };
  const code = ['headToMerge', 'mergeOnce', 'sendMerge', 'mergePr', 'approveAndMerge'].map(fn).join('\n');

  return { wrote, off, merged, ...new Function(...Object.keys(deps), `const toldHeads = new Map(); const mergesUnderWay = new Set();\n${ stripTypeScriptTypes(code) }\nreturn { mergePr, approveAndMerge };`)(...Object.values(deps)) };
}

/** GitHub's refusal as dev-api passes it on. */
const refusal = (status, message) => Object.assign(new Error(`GitHub PUT /repos/o/r/pulls/1/merge answered ${ status }: ${ JSON.stringify({ message }) }`), { status });
const onMerge = (error) => (method) => {
  if (method === 'PUT') {
    throw error;
  }
};

test('a bot\'s pull request with a red or running check is neither approved nor merged', async() => {
  for (const [conclusion, said] of [['failure', '#1 isn\'t merged: a check is failing. Fix it or run it again first.'], [null, '#1 isn\'t merged: its checks are still running. Merge it when they pass.']]) {
    const page = github(conclusion);

    await assert.rejects(page.approveAndMerge(1, 'o/r', 'bot-merge'), { message: said });
    await assert.rejects(page.mergePr(1, 'o/r', 'merge'), { message: said });
    assert.deepEqual(page.wrote, []);
  }
});

test('a green one is approved, merged at the head whose checks were read, and its branch deleted unless it is a fork\'s', async() => {
  for (const [way, method] of [['bot-merge', 'squash'], ['bot-merge-commit', 'merge']]) {
    const page = github('success');

    await page.approveAndMerge(1, 'o/r', way);
    assert.deepEqual(page.wrote, [
      ['POST', 'pulls/1/reviews', { event: 'APPROVE' }], ['PUT', 'pulls/1/merge', { merge_method: method, sha: 'abc' }], ['DELETE', 'git/refs/heads/bump', undefined],
    ]);
  }
  const fork = github('success', { repository: 'someone/r' });

  await fork.approveAndMerge(1, 'o/r', 'bot-merge');
  assert.deepEqual(fork.wrote.map(([method]) => method), ['POST', 'PUT']);
});

test('the question\'s words and what is sent are the same way of merging', async() => {
  const says = { squash: /All its commits go in as one\.|all its commits go in as one,/, merge: /[Ee]very commit is kept/ };

  for (const [id, title] of [['merge', 'Squash and merge #1?'], ['merge-commit', 'Merge #1?'], ['bot-merge', 'Approve, squash and merge #1?'], ['bot-merge-commit', 'Approve and merge #1?']]) {
    const page = github('success');
    const question = mergeQuestion(id, { number: 1, title: 'Menu stays open' });

    await (mergeWay(id).bot ? page.approveAndMerge : page.mergePr)(1, 'o/r', id);
    const sent = page.wrote.find(([method]) => method === 'PUT')[2];

    assert.equal(question.title, title);
    assert.equal(`${ question.confirmLabel } #1?`, title, 'its button says the same');
    assert.equal(question.message, 'Menu stays open');
    assert.match(question.note, says[sent.merge_method], id);
    assert.doesNotMatch(question.note, says[sent.merge_method === 'squash' ? 'merge' : 'squash'], id);
    assert.equal(/squash/i.test(mergeNotice(id, { number: 1 })), sent.merge_method === 'squash', id);
    assert.equal(sent.sha, 'abc', 'at the head whose checks were read');
  }
});

test('a merge that names no way is not sent, and every caller names one', async() => {
  const page = github('success');

  await assert.rejects(page.mergePr(1, 'o/r'), /nothing says how to merge it/);
  await assert.rejects(page.mergePr(1, 'o/r', 'squash'), /nothing says how to merge it/);
  assert.deepEqual(page.wrote, []);
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const calls = ['home/run-action.ts', 'components/WorkspaceRail.vue', 'components/WorkspacePr.vue'].flatMap((file) => fs.readFileSync(path.join(root, file), 'utf8').match(/await (?:mergePr|approveAndMerge)\([^)]*\)/g) || []);

  assert.equal(calls.length, 4);
  calls.forEach((call) => assert.match(call, /, (id|way)\b/, call));
});

test('a second press while the first runs sends nothing, from any window; the next one after it does', async() => {
  let done;
  const page = github('success', { hold: new Promise((resolve) => {
    done = resolve;
  }) });
  const first = page.mergePr(1, 'o/r', 'merge');

  await assert.rejects(page.mergePr(1, 'O/r', 'merge-commit'), { message: '#1 is already being merged.' });
  await assert.rejects(page.approveAndMerge(1, 'o/r', 'bot-merge'), { message: '#1 is already being merged.' });
  done();
  await first;
  assert.equal(page.wrote.length, 1);
  await page.mergePr(1, 'o/r', 'merge');
  assert.equal(page.wrote.length, 2, 'nothing is left held');
});

test('commits pushed since the person looked are not merged unread, whichever way; told once, they can merge them', async() => {
  for (const way of ['merge', 'merge-commit']) {
    const page = github('success', { head: () => 'new' });

    await assert.rejects(page.mergePr(1, 'o/r', way, 'old'), { message: '#1 has new commits, so it isn\'t merged. Look at them, then merge again.' });
    assert.deepEqual(page.wrote, []);
    await page.mergePr(1, 'o/r', way, 'old');
    assert.equal(page.wrote[0][2].sha, 'new', 'the page may still draw the old head: having said it, the next press goes through');
  }
  for (const way of ['merge', 'merge-commit']) {
    const late = github('success', { refuse: onMerge(refusal(409, 'Head branch was modified. Review and try the merge again.')) });

    await assert.rejects(late.mergePr(1, 'o/r', way, 'abc'), { message: '#1 has new commits, so it isn\'t merged. Look at them, then merge again.' });
    assert.equal(late.wrote[0][2].sha, 'abc', 'GitHub is told which head it is, and refuses any other');
  }
});

test('a refusal is one sentence with what to do now, and a way the repository doesn\'t allow is taken off', async() => {
  const cases = [
    ['merge', refusal(405, 'Squash merges are not allowed on this repository.'), 'GitHub didn\'t merge #1: this repository doesn\'t allow squashing. Use Merge instead.', ['o/r', 'squash']],
    ['merge-commit', refusal(405, 'Merge commits are not allowed on this repository.'), 'GitHub didn\'t merge #1: this repository doesn\'t allow merge commits. Use Squash and merge instead.', ['o/r', 'merge']],
    ['merge', refusal(403, 'Resource not accessible by personal access token'), 'GitHub didn\'t merge #1: your GitHub token may not merge here. Change it in Settings.'],
    ['merge', refusal(403, 'Must have push access to the repository'), 'GitHub didn\'t merge #1: you can\'t merge in this repository. Ask somebody who can.'],
    ['merge', refusal(404, 'Not Found'), 'GitHub didn\'t merge #1: you can\'t merge in this repository. Ask somebody who can.'],
    ['merge', refusal(405, 'At least 1 approving review is required by reviewers with write access'), 'GitHub didn\'t merge #1: At least 1 approving review is required by reviewers with write access.'],
    ['merge', Object.assign(new Error('Failed to fetch'), {}), 'GitHub\'s answer didn\'t arrive, so #1 may be merged. Look at it on GitHub before you merge again.'],
  ];

  for (const [way, error, said, off] of cases) {
    const page = github('success', { refuse: onMerge(error) });

    await assert.rejects(page.mergePr(1, 'o/r', way), { message: said });
    assert.deepEqual(page.off, off ? [off] : [], said);
  }
  const bot = github('success', { refuse: onMerge(refusal(405, 'Squash merges are not allowed on this repository.')) });

  await assert.rejects(bot.approveAndMerge(1, 'o/r', 'bot-merge'), { message: '#1 is approved, but not merged: this repository doesn\'t allow squashing. Use Approve and merge instead.' });
  assert.deepEqual(bot.wrote.map(([method]) => method), ['POST', 'PUT'], 'its branch is kept');
  // A token GitHub refuses is what the credential rows are read from (home/run-action.ts startFailure): said as it was.
  const refused = refusal(401, 'Bad credentials');

  await assert.rejects(github('success', { refuse: onMerge(refused) }).mergePr(1, 'o/r', 'merge'), refused);
});

test('a way is offered where the repository allows it or did not say, and GitHub\'s page where only rebasing is left', () => {
  const ids = (allowed, options) => mergeRows(allowed, options).map((row) => row.id);

  assert.deepEqual(ids({}), ['merge', 'merge-commit']);
  assert.deepEqual(ids(undefined), ['merge', 'merge-commit']);
  assert.deepEqual(ids({ squash: false }), ['merge-commit']);
  assert.deepEqual(ids({ squash: true, merge: false }), ['merge']);
  assert.deepEqual(ids({ squash: false, merge: false }), ['merge-github']);
  assert.deepEqual(ids({}, { bot: true }), ['bot-merge', 'bot-merge-commit']);
  assert.deepEqual(mergeRows({}).map((row) => [row.label, row.description]), [['Squash and merge', 'All its commits go in as one'], ['Merge', 'Keeps every commit, and adds a merge commit']]);
});

test('the question says which replies are not sent, and the notice what stays', () => {
  assert.equal(mergeQuestion('merge', { number: 1, title: 'A', replies: 2 }).note, 'All its commits go in as one. 2 replies you drafted are not sent.');
  assert.equal(mergeQuestion('merge-commit', { number: 1, title: 'A', replies: 1 }).note, 'Every commit is kept, and a merge commit is added. 1 reply you drafted is not sent.');
  assert.equal(mergeQuestion('merge', { number: 1 }).message, 'All its commits go in as one.', 'with no title to say, that is the message');
  assert.equal(mergeNotice('merge', { number: 1, workspace: true }), '#1 is squashed and merged. Its workspace stays until you delete it.');
  assert.equal(mergeNotice('merge-commit', { number: 1 }), '#1 is merged.');
  assert.equal(mergeNotice('bot-merge', { number: 1, branchKept: true }), '#1 is approved, squashed and merged. GitHub didn\'t delete its branch.');
  assert.equal(mergeNotice('bot-merge-commit', { number: 1 }), '#1 is approved and merged.');
});

test('one that is merged or closed already is said to be, and nothing is sent, not even a bot\'s approval', async() => {
  for (const [pull, said] of [[{ state: 'closed', merged: true }, '#1 is merged already.'], [{ state: 'closed', merged: false }, '#1 is closed, so it can\'t be merged.']]) {
    const page = github('success', { pull });

    await assert.rejects(page.approveAndMerge(1, 'o/r', 'bot-merge'), { message: said });
    await assert.rejects(page.mergePr(1, 'o/r', 'merge-commit', 'an older head'), { message: said });
    assert.deepEqual(page.wrote, []);
    assert.deepEqual(page.merged, pull.merged ? ['o/r#1', 'o/r#1'] : [], 'a merged one leaves the page\'s lists, a closed one is not called merged');
  }
  const open = github('success', { pull: { state: 'open', merged: false } });

  await open.mergePr(1, 'o/r', 'merge');
  assert.equal(open.wrote.length, 1);
  assert.deepEqual(open.merged, ['o/r#1']);
  const refused = github('success', { refuse: () => { throw new Error('no'); } });

  await assert.rejects(refused.mergePr(1, 'o/r', 'merge'));
  assert.deepEqual(refused.merged, [], 'one GitHub refused stays in them');
});
