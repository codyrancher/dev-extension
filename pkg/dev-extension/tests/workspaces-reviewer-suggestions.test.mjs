// Who the reviewer picker offers: the people this person asks most, and the repository's collaborators.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(PKG, 'github.ts'), 'utf8');
const DAY = 86_400_000;

/** github.ts itself, its imports replaced; `answers` is what dev-api says to each path in turn. */
function github({ mine = [], answers = [] } = {}) {
  const kept = new Map();
  const asked = [];
  const body = stripTypeScriptTypes(source.replace(/^import[\s\S]*?from '[^']+';$/gm, ''), { mode: 'transform' }).replace(/^export /gm, '');
  const make = new Function(
    'DEV_API', 'devFetch', 'localStorage', 'MY_WORK_QUEUE_PATH', 'queueStanding', 'workOfQueue', 'queueTrouble',
    `${ body }\nreturn { topReviewers, reviewerPool, collaboratorIdentities };`,
  );
  const api = make('', async(at) => {
    asked.push(at);
    const next = at === '/queue' ? {} : answers.shift();

    if (next instanceof Error) {
      throw next;
    }

    return next;
  }, { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) }, '/queue', () => ({ state: 'fresh', note: '' }), () => ({ mine }), () => '');

  return { ...api, asked, kept };
}

const pr = (repo, daysAgo, reviewers) => ({ repo, updatedAt: new Date(Date.now() - daysAgo * DAY).toISOString(), reviewers });

test('the people asked on this repository lately, then elsewhere lately, then before that; the rest of a tie by how often and by name', async() => {
  const g = github({
    mine: [
      pr('acme/app', 1, ['bea', 'acme/team', 'renovate']), pr('acme/app', 80, ['cat', 'bea']), pr('acme/app', 2, ['dan']),
      pr('acme/docs', 1, ['eve', 'bea', 'eve2']), pr('acme/app', 200, ['fay', 'dan']), { repo: 'acme/app', reviewers: ['gus'] },
    ],
  });

  assert.deepEqual(await g.topReviewers('acme/app', 9), [
    { who: 'bea', count: 2 }, { who: 'dan', count: 1 }, { who: 'cat', count: 1 },
    { who: 'eve', count: 1 }, { who: 'eve2', count: 1 }, { who: 'fay', count: 1 }, { who: 'gus', count: 1 },
  ]);
  assert.equal((await github({ mine: [pr('acme/app', 1, ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'])] }).topReviewers('acme/app')).length, 5);
  await g.topReviewers('acme/app');
  assert.deepEqual(g.asked, ['/queue'], 'kept for a week');
});

test('the collaborators are read once for every picker, and a read that failed is not kept as nobody', async() => {
  const people = { collaborators: [{ login: 'zoe', avatar: 'z' }, { login: 'amy' }, { login: '' }] };
  const g = github({ answers: [new Error('503'), people] });

  assert.deepEqual(await g.collaboratorIdentities('acme/app'), []);
  assert.deepEqual((await g.collaboratorIdentities('acme/app')).map((i) => i.login), ['zoe', 'amy'], 'asked again');
  assert.deepEqual(await g.reviewerPool('acme/app'), ['amy', 'zoe'], 'by name');
  assert.equal(g.asked.length, 2, 'the reviewer picker reads what the login field already had');
});
