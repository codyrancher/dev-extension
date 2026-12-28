// F11.1's line, carried the way it travels live (multi-user phase 2, design 2.8; the pm's R1 verification, B1): dev-api
// says how many followed issues the caller's own token cannot read only on GET /github/issues, `{ repo, issues,
// unreadable }` (handoffs/p2-9-a.md, "For B"). Here dev-api's route as server.mjs has it answers github.ts's read as
// github.ts has it, home-data.ts's readFollowed sums it as it has it, and IssueListWidget's line is drawn from that,
// with no hand-made shape anywhere in between. Before the fix the page dropped the count in github.ts and the widget
// read it from the queue, which never carries it, so this failed.
// Mutation: drop the sum in readFollowed, and the line is empty.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { followedUnreadableLine } from '../first-run-copy.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-p2-unreadable-'));
let loads = 0;

process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

/** One top-level declaration of a source, from its head to the line that closes it. */
function slice(text, head, end = '\n}\n') {
  const at = text.indexOf(head);

  assert.ok(at >= 0, head);

  return text.slice(at, text.indexOf(end, at) + end.length);
}

/** A computed property of a component as written: `scope`'s names are its module-level names, `self` its `this`. */
function runComputed(source, name, scope = {}, self = {}) {
  const found = new RegExp(`\\n {4}${ name }\\(\\) \\{\\n([\\s\\S]*?)\\n {4}\\},`).exec(source);

  assert.ok(found, `the component has ${ name }()`);

  return new Function(...Object.keys(scope), found[1]).call(self, ...Object.values(scope));
}

/**
 * The chain, over `readable` (what the caller's token can read, by `owner/name#n`) and `down` (repositories whose read
 * fails): dev-api's githubIssuesFor, then github.ts's issuesByNumber(Read), then home-data.ts's readFollowed, for the
 * person following `followed`. Answers the page's `home` after the read, and what dev-api was asked.
 */
async function followedFor(followed, readable, down = []) {
  const n = ++loads;
  const it = { asked: [], readable, down };

  globalThis[`muP2Unreadable${ n }`] = it;
  const file = path.join(dir, `chain-${ n }.ts`);

  fs.writeFileSync(file, [
    'type Json = any;',
    'type GithubIssue = any;',
    `const it = (globalThis as any).muP2Unreadable${ n };`,
    // dev-api's route, as server.mjs has it, with the caller's own reads (myWorkSides) answering from `readable`.
    'const REPO_NAME = /^[\\w.-]+\\/[\\w.-]+$/;',
    'const failure = (status: number, message: string) => Object.assign(new Error(message), { status });',
    'const partsPerson = () => ({ owner: \'local---u-c\' });',
    'const myWorkSides = (_person: Json) => ({ tracked: async(repo: string, numbers: number[]) => numbers.map((n) => `${ repo }#${ n }`).filter((key) => it.readable.includes(key)).map((key) => ({ key })) });',
    slice(read('dev-api/server.mjs'), 'function myWorkRepoParam('),
    slice(read('dev-api/server.mjs'), 'async function githubIssuesFor('),
    // github.ts, whose devApi reaches that route (or a repository's read fails).
    'const devApi = async(p: string) => { it.asked.push(p); const url = new URL(\'http://dev-api\' + p); if (it.down.includes(url.searchParams.get(\'repo\'))) { throw failure(500, \'HTTP 500\'); } return JSON.parse(JSON.stringify(await githubIssuesFor(url))); };',
    slice(read('github.ts'), 'export async function issuesByNumber('),
    slice(read('github.ts'), 'export async function issuesByNumberRead('),
    // home-data.ts's readFollowed, over the page's home as it starts.
    `const home: Json = { prefs: { trackedIssues: ${ JSON.stringify(followed) } }, queue: { work: { issues: [] } }, followed: [], followedUnreadable: 0 };`,
    slice(read('home/home-data.ts'), 'let followedKeys = \'\';', '\n\n'),
    slice(read('home/home-data.ts'), 'export function readFollowed('),
    slice(read('home/home-data.ts'), 'async function readIssues('),
    'export { home };',
  ].join('\n'));
  const mod = await import(pathToFileURL(file).href);

  await mod.readFollowed(true);

  return { home: mod.home, asked: it.asked };
}

/** IssueListWidget's line for a list showing `source`, from the page's `home`, with no preview. */
function lineOf(home, source = 'assigned-followed') {
  return runComputed(read('components/home/widgets/IssueListWidget.vue'), 'unreadableLine', {
    followedUnreadableLine, UNREADABLE_PREVIEW: null, home,
  }, { config: { source } });
}

test('C follows three issues and can read one: dev-api counts two, and My Work\'s issue list says so', async() => {
  const { home, asked } = await followedFor(['o/r#3', 'o/r#4', 'other/x#9'], ['o/r#3']);

  assert.deepEqual(asked, ['/github/issues?repo=o%2Fr&numbers=3,4', '/github/issues?repo=other%2Fx&numbers=9']);
  assert.deepEqual(home.followed, [{ key: 'o/r#3' }], 'the one C can read is drawn');
  assert.equal(home.followedUnreadable, 2, 'one in each repository, summed');
  assert.equal(lineOf(home), '2 followed issues can\'t be read with your GitHub token.');
  assert.equal(lineOf(home, 'followed'), '2 followed issues can\'t be read with your GitHub token.');
  assert.equal(lineOf(home, 'assigned'), '', 'a list with no followed issues says nothing');
  assert.equal(lineOf(home, 'unassigned'), '', 'nor does Browse\'s pool');
});

test('every followed issue readable: no line; a repository whose read failed says nothing of its issues', async() => {
  const all = await followedFor(['o/r#3', 'o/r#4'], ['o/r#3', 'o/r#4']);

  assert.equal(all.home.followedUnreadable, 0);
  assert.equal(lineOf(all.home), '');
  const down = await followedFor(['o/r#3', 'o/r#4', 'other/x#9'], ['o/r#3'], ['other/x']);

  assert.equal(down.home.followedUnreadable, 1, 'o/r#4 only: other/x was not read, so nothing of it is known');
  assert.equal(lineOf(down.home), '1 followed issue can\'t be read with your GitHub token.');
});

test('the count comes from GET /github/issues alone: the queue never carries it, and nothing on the page reads one there', async() => {
  // What the queue's answer is made of (my-work-standing.mjs workOfQueue) has no such field to read.
  const { workOfQueue } = await import('../my-work-standing.mjs');

  assert.ok(!('unreadable' in workOfQueue({ unreadable: 3 })), 'nothing is taken from the queue');
  assert.doesNotMatch(read('components/home/widgets/IssueListWidget.vue'), /queue\.work\?\.unreadable/);
  // A queue that did carry one changes nothing: the line is the followed read's.
  const { home } = await followedFor(['o/r#3'], ['o/r#3']);

  home.queue.work.unreadable = 5;
  assert.equal(lineOf(home), '');
});
