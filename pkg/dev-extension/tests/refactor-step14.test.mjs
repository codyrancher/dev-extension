// Step 14 of the data-model refactor: a pull request's review document keyed by its repository, an
// atomic submit, and pages that compose the item's and the review's frames (DD-7, CO-5, CO-9).
//
// What is tested, and against what:
//   - the review documents (dev-api/review-docs.mjs) on a temporary disk: two repositories with the same
//     number keep two documents; an old `pr-<n>` document is read for the one repository it belongs to
//     and written where it was found, and nothing old is moved, renamed or deleted; staging follows the
//     repository;
//   - the number-only aliases: the keyed path's rewrite, the alias rule, and server.mjs's prRepoOf run for
//     real over stubs (its log, its report, its 409);
//   - the submit (dev-api/review-submit.mjs) against a fake GitHub: a crash after the post and a retry
//     posts once; a crash before it, a refusal, a post that never landed, two presses at once, the
//     evidence and the anchors;
//   - the composed frames (pr-frames.mjs) over a fake socket that counts every read, and the rail's
//     wiring: an item's push draws the column with no GET of /my-work/pr;
//   - statically: the routes, the hub topic and its publishes, the allowlist and step 12's forwarding,
//     the page's call sites, and the sizes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  reviewDocsFor, reviewDocKeyed, reviewDocAlias, reviewDocTopic, reviewDocSlug, reviewDocRepoOk, REVIEW_DOC_FILES,
} from '../dev-api/review-docs.mjs';
import {
  reviewSubmitFor, reviewSubmitKey, reviewSubmitMarker, REVIEW_SUBMIT_EVENTS,
} from '../dev-api/review-submit.mjs';
import {
  prFramesFor, prCompose, prFramesReviewPath, PR_FRAMES_LINGER_MS, PR_FRAMES_REVIEW_EVERY_MS, PR_FRAMES_FIRST_WAIT_MS,
} from '../pr-frames.mjs';
import { writeForwardWanted } from '../dev-api/write-forward.mjs';
import { uiAggDevApiAllowed, UI_AGG_DEV_API_WRITES } from '../ui-aggregator-api/dev-api-writes.mjs';
import { shapeOf } from '../call-counter.mjs';
import { devApiSource, devApiAsSent } from './dev-api-shipped.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const server = read('dev-api/server.mjs');
const DEFAULT = 'rancher/dashboard';
const VCUI = 'rancher/virtual-clusters-ui';
const failure = (status, message) => Object.assign(new Error(message), { status });
const flush = async() => {
  for (let i = 0; i < 30; i++) {
    await Promise.resolve();
  }
};

/** A top-level function of a source, from its head to the brace that closes it at the start of a line. */
function fnOf(text, head) {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } is there`);

  return text.slice(start, text.indexOf('\n}\n', start) + 2);
}

/** Code from a source run with `stubs` in scope, answering `names`. */
function built(stubs, code, names) {
  return new Function(...Object.keys(stubs), `${ code }\nreturn { ${ names.join(', ') } };`)(...Object.values(stubs));
}

// ── A disk ──────────────────────────────────────────────────────────────────────────────────────

/**
 * A workspaces mount in a temporary directory: `.artifacts` under it, workspace trees beside it, and
 * which repository each workspace works in (what dev-api reads off its Installation).
 */
function disk({ workspaces = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'step14-'));
  const store = path.join(root, '.artifacts');

  fs.mkdirSync(store, { recursive: true });
  for (const name of Object.keys(workspaces)) {
    fs.mkdirSync(path.join(root, name), { recursive: true });
  }
  const docs = reviewDocsFor({
    fs, path, root: () => store, workspacesRoot: () => root, workspaceRepo: (name) => workspaces[name] || '', defaultRepo: DEFAULT, now: () => Date.parse('2026-11-15T12:00:00Z'),
  });
  // What is on the disk, as relative paths with their content and inode: proof nothing old moved.
  const snapshot = (under = store) => {
    const out = {};
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const at = path.join(dir, e.name);

        if (e.isDirectory()) {
          walk(at);
        } else {
          out[path.relative(under, at)] = `${ fs.lstatSync(at).ino }:${ e.isSymbolicLink() ? `->${ fs.readlinkSync(at) }` : fs.readFileSync(at, 'utf8') }`;
        }
      }
    };

    walk(under);

    return out;
  };

  return {
    root, store, docs, workspaces, snapshot, done: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

/** An old document, as a release before step 14 left it: `.artifacts/pr-<n>/review/`. */
function oldDoc(d, num, files) {
  const dir = path.join(d.store, `pr-${ num }`, 'review');

  fs.mkdirSync(dir, { recursive: true });
  for (const [file, value] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, file), JSON.stringify(value));
  }

  return dir;
}

const comment = (id, rest = {}) => ({
  id, pr: 222, path: 'shell/a.js', line: 2, start_line: null, side: 'RIGHT', body: `finding ${ id }`, status: 'approved', author: 'agent', attachments: [], created_at: `2026-11-15T10:0${ id }:00Z`, updated_at: '', submitted_at: null, ...rest,
});

// ── The storage layout ──────────────────────────────────────────────────────────────────────────

test('two repositories with the same pull request number keep two documents, each under its repository', () => {
  const d = disk();

  try {
    d.docs.write(DEFAULT, 222, 'comments.json', [comment(1)]);
    d.docs.write(VCUI, 222, 'comments.json', [comment(1, { body: 'the other one' }), comment(2)]);
    assert.ok(fs.existsSync(path.join(d.store, 'rancher__dashboard-pr-222', 'review', 'comments.json')));
    assert.ok(fs.existsSync(path.join(d.store, 'rancher__virtual-clusters-ui-pr-222', 'review', 'comments.json')));
    assert.ok(!fs.existsSync(path.join(d.store, 'pr-222')), 'nothing new under the number alone');
    assert.deepEqual(d.docs.read(DEFAULT, 222, 'comments.json').map((c) => c.body), ['finding 1']);
    assert.deepEqual(d.docs.read(VCUI, 222, 'comments.json').map((c) => c.body), ['the other one', 'finding 2']);
    // GitHub's names are case-blind, so the document is too.
    assert.equal(d.docs.read('Rancher/Dashboard', 222, 'comments.json').length, 1);
    // The whole document as its topic carries it.
    const doc = d.docs.doc(VCUI, 222);

    assert.equal(doc.home, 'keyed');
    assert.equal(doc.comments.length, 2);
    assert.deepEqual(doc.replyDrafts, []);
    assert.equal(doc.run, null);
    assert.deepEqual(doc.submit, { pending: null, last: null });
    assert.ok(doc.rev > 0);
    assert.equal(d.docs.doc('o/none', 1).home, 'none');
    assert.equal(d.docs.doc('o/none', 1).rev, 0);
    assert.deepEqual(d.docs.reposWith(222), [DEFAULT, VCUI]);
    assert.deepEqual(REVIEW_DOC_FILES, ['comments.json', 'replies.json', 'run.json', 'submit.json']);
    assert.equal(reviewDocSlug('Rancher/Dashboard'), 'rancher__dashboard');
    assert.equal(reviewDocTopic(VCUI, 222), '/my-work/pr/rancher/virtual-clusters-ui/222/review');
  } finally {
    d.done();
  }
});

test('an old pr-<n> document is read for the one repository it belongs to, written where it was found, and nothing old moves', () => {
  const d = disk({ workspaces: { 'lte-pr-222': VCUI } });

  try {
    const old = oldDoc(d, 222, { 'comments.json': [comment(1)], 'run.json': { pr: 222, project: 'lte-pr-222', state: 'running' } });
    const before = d.snapshot();

    // Whose: its run names the workspace it ran in, which works in virtual-clusters-ui.
    assert.deepEqual(d.docs.legacyOwner(222), { repo: VCUI, why: 'project' });
    assert.equal(d.docs.read(VCUI, 222, 'comments.json').length, 1, 'read where it is');
    assert.equal(d.docs.read(DEFAULT, 222, 'comments.json'), null, 'never for another repository of the same number');
    assert.equal(d.docs.doc(VCUI, 222).home, 'legacy');
    // The answer is remembered beside it, not in it, so it outlives the workspace.
    const claim = JSON.parse(fs.readFileSync(path.join(d.store, '.review-legacy', 'pr-222.json'), 'utf8'));

    assert.equal(claim.repo, VCUI);
    assert.equal(claim.from, 'lte-pr-222');
    delete d.workspaces['lte-pr-222'];
    assert.deepEqual(d.docs.legacyOwner(222), { repo: VCUI, why: 'claim' });

    // Nothing of it was moved, renamed, copied or deleted by reading it.
    const after = d.snapshot();

    for (const [file, was] of Object.entries(before)) {
      assert.equal(after[file], was, file);
    }
    // A write to it goes where it was found: no keyed copy, the same directory.
    d.docs.write(VCUI, 222, 'comments.json', [comment(1), comment(2)]);
    assert.ok(!fs.existsSync(path.join(d.store, 'rancher__virtual-clusters-ui-pr-222')), 'no second copy');
    assert.equal(JSON.parse(fs.readFileSync(path.join(old, 'comments.json'), 'utf8')).length, 2);
    // Another repository's review of the same number is a new, keyed document; the old one is untouched.
    d.docs.write(DEFAULT, 222, 'comments.json', [comment(9)]);
    assert.ok(fs.existsSync(path.join(d.store, 'rancher__dashboard-pr-222', 'review', 'comments.json')));
    assert.equal(JSON.parse(fs.readFileSync(path.join(old, 'comments.json'), 'utf8')).length, 2);
    assert.equal(d.snapshot()['pr-222/review/run.json'], before['pr-222/review/run.json'], 'its run as it was');
  } finally {
    d.done();
  }
});

test('whose an old document is: its run\'s repo, a claim, its run\'s workspace, the one repository of its workspaces, else the default', () => {
  const d = disk({ workspaces: { 'pr-5': DEFAULT, 'lte-pr-6': 'harvester/harvester-ui-extension', 'pr-7': DEFAULT, 'lte-pr-7': VCUI } });

  try {
    assert.deepEqual(d.docs.legacyOwner(4), { repo: '', why: 'none' });
    oldDoc(d, 4, { 'run.json': { repo: VCUI, project: 'pr-5' } });
    assert.deepEqual(d.docs.legacyOwner(4), { repo: VCUI, why: 'run' }, 'a run written since step 14 says');
    oldDoc(d, 5, { 'comments.json': [] });
    assert.deepEqual(d.docs.legacyOwner(5), { repo: DEFAULT, why: 'workspace' });
    oldDoc(d, 6, { 'comments.json': [] });
    assert.deepEqual(d.docs.legacyOwner(6), { repo: 'harvester/harvester-ui-extension', why: 'workspace' });
    assert.ok(!fs.existsSync(path.join(d.store, '.review-legacy', 'pr-6.json')), 'a guess from a workspace is not remembered');
    oldDoc(d, 7, { 'comments.json': [] });
    assert.deepEqual(d.docs.legacyOwner(7), { repo: DEFAULT, why: 'default' }, 'two repositories: no guess');
    oldDoc(d, 8, { 'comments.json': [], 'run.json': { project: 'lte-gone' } });
    assert.deepEqual(d.docs.legacyOwner(8), { repo: DEFAULT, why: 'default' }, 'a workspace that is gone says nothing');
    // The default reads it, as every page before step 14 did.
    assert.equal(d.docs.home(DEFAULT, 8).legacy, true);
  } finally {
    d.done();
  }
});

test('a document is staged in its own repository\'s workspace, as a symlink, and never over a real file', () => {
  const d = disk({ workspaces: { 'pr-222': DEFAULT, 'lte-pr-222': VCUI } });

  try {
    const at = d.docs.write(VCUI, 222, 'comments.json', [comment(1)]);
    const staged = path.join(d.root, 'lte-pr-222', 'artifacts', 'review', 'comments.json');

    assert.equal(fs.readlinkSync(staged), at);
    assert.ok(!fs.existsSync(path.join(d.root, 'pr-222', 'artifacts')), 'not into rancher/dashboard\'s pr-222');
    // A real file where the link would go is left as it is.
    const mine = path.join(d.root, 'pr-222', 'artifacts', 'review', 'comments.json');

    fs.mkdirSync(path.dirname(mine), { recursive: true });
    fs.writeFileSync(mine, 'mine');
    d.docs.write(DEFAULT, 222, 'comments.json', [comment(1)]);
    assert.equal(fs.readFileSync(mine, 'utf8'), 'mine');
    assert.equal(d.docs.workspaceOf(DEFAULT, 222), 'pr-222');
  } finally {
    d.done();
  }
});

// ── The keyed routes and the number-only aliases ─────────────────────────────────────────────────

test('the keyed path is served by its number-only route; a number-only path is never read as keyed', () => {
  assert.deepEqual(reviewDocKeyed('/my-work/pr/rancher/dashboard/222/comments/4'), { repo: DEFAULT, number: 222, path: '/my-work/pr/222/comments/4' });
  assert.deepEqual(reviewDocKeyed('/my-work/pr/harvester/harvester-ui-extension/9'), { repo: 'harvester/harvester-ui-extension', number: 9, path: '/my-work/pr/9' });
  assert.deepEqual(reviewDocKeyed('/my-work/pr/o/r.js/3/review/submit'), { repo: 'o/r.js', number: 3, path: '/my-work/pr/3/review/submit' });
  for (const p of ['/my-work/pr/222', '/my-work/pr/222/comments', '/my-work/pr/5/ci/7', '/my-work/pr/5/ci/7/log', '/my-work/pr/1/2/3/comments', '/my-work/pr/../x/5', '/my-work/pr/o/../5', '/my-work/pr/o/r', '/github/items/o/r/5']) {
    assert.equal(reviewDocKeyed(p), null, p);
  }
  assert.ok(reviewDocRepoOk('o/.github'));
  assert.ok(!reviewDocRepoOk('o/..') && !reviewDocRepoOk('o') && !reviewDocRepoOk('a/b/c'));
});

test('the alias rule: the query, the calling workspace, the only repository with the number, the default, and no answer for several others', () => {
  const alias = (rest) => reviewDocAlias({ asked: '', caller: {}, candidates: [], defaultRepo: DEFAULT, ...rest });

  assert.deepEqual(alias({ asked: VCUI }), { repo: VCUI, why: 'query' });
  assert.deepEqual(alias({ caller: { workspace: 'lte-pr-222', repo: VCUI }, candidates: [DEFAULT] }), { repo: VCUI, why: 'workspace' });
  assert.deepEqual(alias({ caller: { workspace: 'pr-222', repo: '' } }), { repo: DEFAULT, why: 'workspace' }, 'a workspace on the default names none');
  assert.deepEqual(alias({ candidates: [VCUI] }), { repo: VCUI, why: 'only' });
  assert.deepEqual(alias({ candidates: [] }), { repo: DEFAULT, why: 'default' });
  assert.deepEqual(alias({ candidates: [DEFAULT, VCUI] }), { repo: DEFAULT, why: 'default' });
  assert.deepEqual(alias({ candidates: ['a/b', VCUI] }), { repo: '', why: 'ambiguous', candidates: ['a/b', VCUI] });
});

/** server.mjs's prRepoOf and its log, run for real over stubs. */
function aliasRig({ caller = {}, candidates = [], workspaces = {} } = {}) {
  const logged = [];
  const stubs = {
    callerRequest:   { getStore: () => stubs.req },
    callerOf:        async() => ({ owner: '', repo: '', workspace: '', ...caller }),
    workspaceRepoOf: (name) => workspaces[name] || '',
    reviewDocs:      { reposWith: () => candidates },
    reviewDocAlias,
    reviewDocKeyed,
    REPO_NAME:       /^[\w.-]+\/[\w.-]+$/,
    DEFAULT_REPO:    DEFAULT,
    shapeOf,
    failure,
    console:         { log: (line) => logged.push(line) },
    req:             { method: 'GET', socket: { remoteAddress: '10.42.0.9' } },
  };
  const code = [
    'const prKeyed = new WeakSet();', fnOf(server, 'function prKeyedUrl('),
    'const reviewAliases = new Map();', fnOf(server, 'async function prRepoOf('),
    "const reviewWatchers = new Map();", fnOf(server, 'function reviewAliasReport('),
  ].join('\n');

  return {
    ...built(stubs, code, ['prKeyedUrl', 'prRepoOf', 'reviewAliasReport', 'reviewAliases']), logged, stubs,
  };
}

test('prRepoOf: a keyed path names its repository and logs nothing; a number-only one is the alias, resolved and logged once per caller and rule', async() => {
  const rig = aliasRig({ caller: { workspace: 'lte-pr-222', repo: VCUI }, workspaces: { 'lte-pr-222': VCUI } });
  const keyed = rig.prKeyedUrl(new URL('http://dev-api/my-work/pr/rancher/dashboard/222/comments?repo=x/y'));

  assert.equal(keyed.pathname, '/my-work/pr/222/comments', 'served by the number-only route');
  assert.equal(await rig.prRepoOf(keyed, '222'), DEFAULT, 'the path wins over the query');
  // The hub reads a page's topic as it was asked for: the keyed path itself.
  assert.equal(await rig.prRepoOf(new URL('http://dev-api/my-work/pr/rancher/dashboard/222/review'), '222'), DEFAULT);
  assert.deepEqual(rig.logged, []);

  // A skill in its workspace, by number: its workspace's repository, logged once however often it asks.
  for (let i = 0; i < 3; i++) {
    assert.equal(await rig.prRepoOf(new URL('http://dev-api/my-work/pr/222/comments'), '222'), VCUI);
  }
  assert.equal(rig.logged.length, 1);
  assert.match(rig.logged[0], /number-only review route .*GET \/my-work\/pr\/\{n\}\/comments from workspace lte-pr-222, read as rancher\/virtual-clusters-ui \(workspace\)/);
  const report = rig.reviewAliasReport();

  assert.equal(report.callers.length, 1);
  assert.deepEqual({ ...report.callers[0], firstAt: '', lastAt: '' }, {
    route: 'GET /my-work/pr/{n}/comments', why: 'workspace', who: 'workspace lte-pr-222', count: 3, repo: VCUI, firstAt: '', lastAt: '',
  });
  assert.ok(!('loggedAt' in report.callers[0]));
});

test('prRepoOf: a page by number reads the only repository with it; several others are a 409 naming the keyed path; the agent pod is no workspace', async() => {
  const only = aliasRig({ candidates: [VCUI] });

  only.stubs.req = { method: 'PUT', devCaller: { username: 'user-1' } };
  assert.equal(await only.prRepoOf(new URL('http://dev-api/my-work/pr/222/comments/4'), '222'), VCUI);
  assert.match(only.logged[0], /PUT \/my-work\/pr\/\{n\}\/comments\/\{n\} from page user-1, read as rancher\/virtual-clusters-ui \(only\)/);

  const several = aliasRig({ candidates: ['a/b', VCUI] });

  await assert.rejects(several.prRepoOf(new URL('http://dev-api/my-work/pr/222/comments'), '222'), (e) => e.status === 409 && /ask for \/my-work\/pr\/<owner>\/<name>\/222\/comments instead/.test(e.message));
  // A pod in dev-agents reads as a workspace "agents" to callerOf; it is none, so the number decides.
  const agentPod = aliasRig({ caller: { workspace: 'agents' }, candidates: [VCUI] });

  assert.equal(await agentPod.prRepoOf(new URL('http://dev-api/my-work/pr/222'), '222'), VCUI);
});

test('server.mjs: the handler rewrites a keyed path after the forwarding hook, every /my-work/pr route asks prRepoOf, and the writes take the document\'s turn and publish', () => {
  const handler = server.slice(server.indexOf('const server = http.createServer(async(req, res) => {'), server.indexOf("server.on('upgrade',"));
  const hook = handler.indexOf('if (writeForwardWanted(req.method, url.pathname) && await holderWrite(req, res, url)) {');
  const rewrite = handler.indexOf('prKeyedUrl(url);');

  assert.ok(hook > 0 && rewrite > hook, 'after the hook, so the holder is sent the path as it came');
  assert.ok(rewrite < handler.indexOf("const artifact = /^\\/my-work\\/pr\\/\\d+\\/artifact$/") && rewrite < handler.indexOf('for (const [method, pattern, handler] of routes)'), 'before every route');
  const table = server.slice(server.indexOf('const routes = ['), server.indexOf('\n];\n', server.indexOf('const routes = [')));
  const prRoutes = [...table.matchAll(/\['(GET|POST|PUT|DELETE)', \/\^\\\/my-work\\\/pr\\\/[^\n]*/g)].map((m) => m[0]);

  assert.ok(prRoutes.length >= 20);
  assert.ok(prRoutes.every((line) => !line.includes('await repoOf(url)')), 'no /my-work/pr route reads repoOf');
  // repoOf is left for the routes that are not a pull request's review: address-feedback and Dependabot's two.
  assert.equal((table.match(/await repoOf\(url\)/g) || []).length, 3);
  for (const [route, turn] of [
    ["['POST', /^\\/my-work\\/pr\\/(\\d+)\\/comments$/", true], ["['PUT', /^\\/my-work\\/pr\\/(\\d+)\\/comments\\/(\\d+)$/", true], ["['DELETE', /^\\/my-work\\/pr\\/(\\d+)\\/comments\\/(\\d+)$/", true],
    ["['POST', /^\\/my-work\\/pr\\/(\\d+)\\/reply-draft$/", true], ["['PUT', /^\\/my-work\\/pr\\/(\\d+)\\/reply-drafts\\/(\\d+)$/", true], ["['DELETE', /^\\/my-work\\/pr\\/(\\d+)\\/reply-drafts\\/(\\d+)$/", true],
    ["['POST', /^\\/my-work\\/pr\\/(\\d+)\\/review-run$/", true],
  ]) {
    const at = table.indexOf(route);

    assert.ok(at > 0, route);
    const body = table.slice(at, table.indexOf('\n  }],', at));

    assert.match(body, /await prRepoOf\(url, num\)/, route);
    assert.equal(body.includes('reviewDocs.turn(repo, num'), turn, route);
  }
  // Every write of a document publishes it (writeReview); the submit once, whatever came of it.
  assert.match(fnOf(server, 'async function writeReview('), /reviewDocs\.write\(repo, num, key, value\);\n\s+reviewPublish\(repo, num\);/);
  // The keyed topic alone since step 21; the number-only three were published too for one release.
  assert.match(fnOf(server, 'function reviewPublish('), /hubPublish\(\(p\) => p\.toLowerCase\(\) === topic\);\n\s+kickStatusTick\(\);/);
  const submit = table.slice(table.indexOf("['POST', /^\\/my-work\\/pr\\/(?:(?!\\d+\\/)[\\w.-]+\\/[\\w.-]+\\/)?(\\d+)\\/review\\/submit$/"));

  assert.match(submit, /\} finally \{\n\s+\/\/[^\n]+\n\s+reviewPublish\(repo, num\);/);
  // The status tick reads the workspace's own repository's document, and the composite its own.
  assert.match(server, /await refreshLocalInputs\(i, w\.repo\);/);
  assert.match(fnOf(server, 'async function refreshLocalInputs('), /localComments\(repo, i\.pr\)[\s\S]*readReview\(repo, i\.pr, 'run\.json'\)/);
  assert.match(fnOf(server, 'async function prDetail('), /localComments: \(await localComments\(repo, num\)\)\.map\(decorate\),\n\s+replyDrafts: {3}await replyDrafts\(repo, num\),\n\s+run: {11}await readReview\(repo, num, 'run\.json'\),/);
  // A run carries its repository from now on, so an old document's owner is its own word.
  assert.match(table, /const run = \{\n\s+pr: {8}num,\n\s+repo,/);
  assert.match(server, /await writeReview\(repo, pr, 'run\.json', \{\n\s+pr, repo, project: name,/);
  // Nothing reads by the number alone any more.
  assert.doesNotMatch(server, /function workspaceForPr\(|function reviewPaths\(|localComments\(num\)|readReview\(num,|readReview\(pr,/);
});

// ── The hub topic ───────────────────────────────────────────────────────────────────────────────

test('the hub: the review document is a topic on a floor, the composite /my-work/pr/{n} is none and nothing publishes it, and the old tabs\' topics went after their release', () => {
  const watchable = server.slice(server.indexOf('const WATCHABLE = ['), server.indexOf('\n];\n', server.indexOf('const WATCHABLE = [')));

  assert.match(watchable, /\[\/\^\\\/my-work\\\/pr\\\/\[\\w\.-\]\+\\\/\[\\w\.-\]\+\\\/\\d\+\\\/review\$\/, 15_000\],/);
  assert.doesNotMatch(watchable, /\[\/\^\\\/my-work\\\/pr\\\/\\d\+\$\/, /);
  // The number-only `/comments`, `/comments/revision` and `/review-run` stayed a release for tabs from
  // before step 14 and went in step 21, with the revision route; the number-only routes themselves stay,
  // since the skills in ai-skills-priv call them.
  for (const old of ['comments$/, 2_500', 'comments\\/revision$/, 2_500', 'review-run$/, 5_000']) {
    assert.ok(!watchable.includes(old), old);
  }
  assert.doesNotMatch(server, /comments\\\/revision\$\/|'\/my-work\/pr\/\{num\}\/comments\/revision'|prCommentsRevision/);
  assert.match(server, /\['GET', \/\^\\\/my-work\\\/pr\\\/\(\\d\+\)\\\/comments\$\/, /, 'the number-only read the skills call stays');
  const topics = built({}, fnOf(server, 'function githubTopics('), ['githubTopics']).githubTopics({
    repo: 'o/r', number: 5, kind: 'pr',
  });

  assert.deepEqual(['/github/items', '/github/items/o/r/5', '/my-work/pr/5', '/github/items/x/y/5'].filter((p) => topics(p)), ['/github/items', '/github/items/o/r/5']);
  assert.doesNotMatch(fnOf(server, 'function githubFrame('), /my-work/);
  // The topic's route takes the keyed path as the page asks for it, and watches the document's directory.
  assert.match(server, /\['GET', \/\^\\\/my-work\\\/pr\\\/\(\?:\(\?!\\d\+\\\/\)\[\\w\.-\]\+\\\/\[\\w\.-\]\+\\\/\)\?\(\\d\+\)\\\/review\$\/, async\(m, url\) => reviewDocAnswer\(await prRepoOf\(url, m\[1\]\), Number\(m\[1\]\)\), 'p'\],/);
  assert.match(fnOf(server, 'function reviewDocAnswer('), /reviewDocWatch\(repo, num\);\n\n\s+return reviewDocs\.doc\(repo, num, decorate\);/);
  assert.match(fnOf(server, 'function reviewDocWatch('), /fs\.watch\(dir, \(\) => \{/);
  assert.match(server, /setInterval\(reviewDocUnwatch, 60_000\)\.unref\(\);/);
});

test('the hub publishes a document\'s write to its keyed topic alone (the old tabs\' number-only ones went in step 21), whatever case the page named it in', () => {
  const picked = [];
  const { reviewPublish } = built({
    hubPublish: (test) => picked.push(test), kickStatusTick: () => picked.push('tick'), reviewDocTopic,
  }, fnOf(server, 'function reviewPublish('), ['reviewPublish']);

  reviewPublish(VCUI, 222);
  const [pick, tick] = picked;

  assert.equal(tick, 'tick', 'the stage is derived again');
  assert.deepEqual([
    '/my-work/pr/rancher/virtual-clusters-ui/222/review', '/my-work/pr/Rancher/Virtual-Clusters-UI/222/review', '/my-work/pr/rancher/dashboard/222/review',
    '/my-work/pr/222/comments', '/my-work/pr/222/comments/revision', '/my-work/pr/222/review-run', '/my-work/pr/2222/comments', '/my-work/pr/222',
  ].filter((p) => pick(p)), ['/my-work/pr/rancher/virtual-clusters-ui/222/review', '/my-work/pr/Rancher/Virtual-Clusters-UI/222/review']);
});

// ── The submit ──────────────────────────────────────────────────────────────────────────────────

const PATCH = '@@ -1,3 +1,4 @@\n line one\n+line two\n line three\n line four';

/**
 * GitHub for one pull request: its files, its reviews (100 a page), and a POST that records what it
 * was sent. `hooks.post` runs before it answers (a refusal or a dropped connection), `hooks.landed`
 * says whether the review is listed yet, so a list that trails the write can be played.
 */
function fakeGithub() {
  const made = [];
  const posts = [];
  const lists = [];
  const hooks = { post: null, listed: () => true };
  let id = 5000;

  return {
    made,
    posts,
    lists,
    hooks,
    files:   async() => [{ filename: 'shell/a.js', patch: PATCH }],
    reviews: async(repo, num, page) => {
      lists.push(page);

      return made.filter((r) => hooks.listed(r)).slice((page - 1) * 100, page * 100);
    },
    post: async(repo, num, body) => {
      posts.push({ repo, num, body });
      if (hooks.post) {
        await hooks.post(body);
      }
      const review = {
        id: ++id, html_url: `https://github.com/${ repo }/pull/${ num }#pullrequestreview-${ id }`, body: body.body, state: body.event, submitted_at: '2026-11-15T12:00:00Z',
      };

      made.push(review);

      return review;
    },
  };
}

/**
 * The submit over a disk and a fake GitHub. `crash.set(file, n)` makes the nth write of that file from
 * now throw, as a process killed there would leave the disk. `make()` is a new process: its own instance
 * over the same disk.
 */
function submitRig({ d = disk(), gh = fakeGithub(), clock = { now: Date.parse('2026-11-15T12:00:00Z') }, text = '' } = {}) {
  const crash = new Map();
  const docs = {
    ...d.docs,
    write: (repo, num, file, value) => {
      if (crash.has(file)) {
        const left = crash.get(file) - 1;

        if (left <= 0) {
          crash.delete(file);
          throw Object.assign(new Error(`killed while writing ${ file }`), { killed: true });
        }
        crash.set(file, left);
      }

      return d.docs.write(repo, num, file, value);
    },
  };
  const slept = [];
  const uploads = [];
  const make = () => reviewSubmitFor({
    docs,
    hash:     (text) => crypto.createHash('sha256').update(text).digest('hex'),
    files:    gh.files,
    reviews:  gh.reviews,
    post:     (...args) => gh.post(...args),
    evidence: (a) => (a.unknown ? (() => {
      throw Object.assign(new Error('Try again in a moment.'), { status: 503 });
    })() : { name: a.path.split('/').pop(), kind: /\.png$/.test(a.path) ? 'image' : /\.webm$/.test(a.path) ? 'video' : 'file', file: a.gone ? null : `/w/${ a.path }` }),
    readText: (file, max) => (text || `${ 'x'.repeat(5000) }END of ${ file }`).slice(-max),
    upload:   async(file) => {
      uploads.push(file);

      return `https://github.com/user-attachments/assets/${ path.basename(file) }`;
    },
    now:      () => clock.now,
    sleep:    async(ms) => {
      slept.push(ms);
      clock.now += ms;
    },
  });

  return {
    d, gh, crash, slept, uploads, clock, make, submit: make().submit, done: d.done,
  };
}

test('a crash after the post and before the stamp: the retry finds the review by its key on GitHub and stamps it; GitHub has one review', async() => {
  const rig = submitRig();

  try {
    rig.d.docs.write(DEFAULT, 222, 'comments.json', [comment(1), comment(2, { path: '', line: null })]);
    rig.crash.set('comments.json', 1);
    await assert.rejects(rig.submit({ repo: DEFAULT, num: 222, event: 'COMMENT', note: 'Thanks' }), /killed while writing comments\.json/);
    assert.equal(rig.gh.posts.length, 1, 'posted');
    assert.equal(rig.d.docs.read(DEFAULT, 222, 'comments.json').filter((c) => c.submitted_at).length, 0, 'and nothing stamped');
    const pending = rig.d.docs.read(DEFAULT, 222, 'submit.json').pending;

    assert.ok(pending.key && pending.postedAt, 'the submission is pending, posted');
    assert.deepEqual(pending.ids, [1, 2]);
    // The key rides in the body, after what was said, where GitHub keeps it and does not show it.
    assert.equal(rig.gh.posts[0].body.body, `Thanks\n\nfinding 2\n\n${ reviewSubmitMarker(pending.key) }`);
    assert.equal(pending.key, reviewSubmitKey((t) => crypto.createHash('sha256').update(t).digest('hex'), DEFAULT, 222, [comment(1), comment(2)]));

    // A new process (its own turns), and the person presses Submit again.
    const again = await rig.make().submit({ repo: DEFAULT, num: 222, event: 'COMMENT', note: 'Thanks' });

    assert.equal(rig.gh.posts.length, 1, 'posted once, all told');
    assert.deepEqual(again, {
      url: rig.gh.made[0].html_url, posted: 2, moved: [], reviewId: rig.gh.made[0].id, key: pending.key, already: true,
    });
    const stamped = rig.d.docs.read(DEFAULT, 222, 'comments.json');

    assert.ok(stamped.every((c) => c.submitted_at === '2026-11-15T12:00:00Z' && c.review_id === rig.gh.made[0].id && c.review_key === pending.key));
    const state = rig.d.docs.read(DEFAULT, 222, 'submit.json');

    assert.equal(state.pending, null);
    assert.equal(state.last.reviewId, rig.gh.made[0].id);
    // Once more: nothing left, a 409; with the key it was sent with, the same answer.
    await assert.rejects(rig.make().submit({ repo: DEFAULT, num: 222 }), (e) => e.status === 409 && /no comments to submit/.test(e.message));
    assert.equal((await rig.make().submit({ repo: DEFAULT, num: 222, key: pending.key })).already, true);
    assert.equal(rig.gh.posts.length, 1);
  } finally {
    rig.done();
  }
});

test('a crash after the post, where GitHub\'s list trails the write: the retry waits out the settle and still posts nothing', async() => {
  const rig = submitRig();

  try {
    rig.d.docs.write(DEFAULT, 222, 'comments.json', [comment(1)]);
    rig.crash.set('comments.json', 1);
    await assert.rejects(rig.submit({ repo: DEFAULT, num: 222 }));
    // GitHub lists the review only from 15 s after it took it.
    const postedAt = rig.clock.now;

    rig.gh.hooks.listed = () => rig.clock.now >= postedAt + 15_000;
    rig.clock.now += 2_000;
    const again = await rig.make().submit({ repo: DEFAULT, num: 222 });

    assert.deepEqual(rig.slept, [18_000], 'until 20 s after the post');
    assert.equal(again.already, true);
    assert.equal(rig.gh.posts.length, 1);
  } finally {
    rig.done();
  }
});

test('a submit that never reached GitHub (killed before the post, refused by it) leaves nothing pending, and posts once when asked again', async() => {
  const rig = submitRig();

  try {
    rig.d.docs.write(DEFAULT, 222, 'comments.json', [comment(1, { attachments: [{ path: 'artifacts/shot.png' }] })]);
    // Killed as it recorded that the post was about to go (the third write: pending, uploading the
    // one image, posting): pending, and never posted.
    rig.crash.set('submit.json', 3);
    await assert.rejects(rig.submit({ repo: DEFAULT, num: 222 }), /killed while writing submit\.json/);
    assert.equal(rig.gh.posts.length, 0);
    assert.ok(rig.d.docs.read(DEFAULT, 222, 'submit.json').pending.key);
    assert.equal(rig.d.docs.read(DEFAULT, 222, 'submit.json').pending.postedAt, undefined);
    // GitHub refuses it (a 422): nothing on GitHub, so nothing pending, and nothing waited for.
    rig.gh.hooks.post = async() => {
      throw failure(422, 'GitHub POST answered 422: Unprocessable');
    };
    await assert.rejects(rig.make().submit({ repo: DEFAULT, num: 222 }), (e) => e.status === 422);
    assert.equal(rig.d.docs.read(DEFAULT, 222, 'submit.json').pending, null);
    assert.equal(rig.gh.made.length, 0);
    assert.deepEqual(rig.slept, []);
    // Then it goes, once.
    rig.gh.hooks.post = null;
    const sent = await rig.make().submit({ repo: DEFAULT, num: 222 });

    assert.equal(sent.already, false);
    assert.equal(rig.gh.made.length, 1);
    assert.equal(rig.gh.posts.length, 2, 'the refused one and this one');
    // The image went up each time it was sent, and is in the inline comment.
    assert.ok(rig.uploads.length === 3 && rig.uploads.every((f) => f === '/w/artifacts/shot.png'));
    assert.match(rig.gh.posts.at(-1).body.comments[0].body, /!\[shot\.png\]\(https:\/\/github\.com\/user-attachments\/assets\/shot\.png\)/);
  } finally {
    rig.done();
  }
});

test('a post whose answer was lost and that GitHub never took: the retry looks, waits out the settle, finds nothing and posts it, once', async() => {
  const rig = submitRig();

  try {
    rig.d.docs.write(DEFAULT, 222, 'comments.json', [comment(1)]);
    // The connection broke with the review sent and not taken: GitHub has none.
    const realPost = rig.gh.post;

    rig.gh.post = async(repo, num, body) => {
      rig.gh.posts.push({ repo, num, body });
      throw failure(502, 'the connection broke before GitHub had it');
    };
    await assert.rejects(rig.submit({ repo: DEFAULT, num: 222 }), (e) => e.status === 502 && /Submitting again looks for it/.test(e.message) && !!e.pending);
    assert.ok(rig.d.docs.read(DEFAULT, 222, 'submit.json').pending.postedAt, 'it may have landed: pending');
    rig.gh.post = realPost;
    const again = await rig.make().submit({ repo: DEFAULT, num: 222 });

    assert.equal(again.already, false);
    assert.deepEqual(rig.slept, [20_000], 'looked, waited the settle, looked again');
    assert.equal(rig.gh.made.length, 1, 'one review on GitHub');
    assert.equal(rig.d.docs.read(DEFAULT, 222, 'submit.json').last.reviewId, rig.gh.made[0].id);
  } finally {
    rig.done();
  }
});

test('two presses at once in one process: one review; refused while a finding is pending, a lost anchor or gone evidence posts nothing', async() => {
  const rig = submitRig();

  try {
    rig.d.docs.write(DEFAULT, 222, 'comments.json', [comment(1), comment(2)]);
    const both = await Promise.allSettled([rig.submit({ repo: DEFAULT, num: 222 }), rig.submit({ repo: DEFAULT, num: 222 })]);

    assert.equal(both[0].status, 'fulfilled');
    assert.equal(both[1].status, 'rejected');
    assert.match(both[1].reason.message, /no comments to submit/);
    assert.equal(rig.gh.made.length, 1);

    rig.d.docs.write(VCUI, 7, 'comments.json', [comment(1), comment(2, { status: 'pending' })]);
    await assert.rejects(rig.submit({ repo: VCUI, num: 7 }), (e) => e.status === 409 && /1 comment is still pending/.test(e.message));
    rig.d.docs.write(VCUI, 7, 'comments.json', [comment(1, { line: 40 })]);
    await assert.rejects(rig.submit({ repo: VCUI, num: 7 }), (e) => e.status === 422 && /cannot be posted/.test(e.message));
    rig.d.docs.write(VCUI, 7, 'comments.json', [comment(1, { attachments: [{ path: 'artifacts/run.webm', gone: true }] })]);
    await assert.rejects(rig.submit({ repo: VCUI, num: 7 }), (e) => e.status === 409 && /evidence on one comment is gone/.test(e.message));
    rig.d.docs.write(VCUI, 7, 'comments.json', [comment(1, { attachments: [{ path: 'artifacts/run.webm', unknown: true }] })]);
    await assert.rejects(rig.submit({ repo: VCUI, num: 7 }), (e) => e.status === 503 && !/gone/.test(e.message), 'whose files are whose is not known yet');
    assert.equal(rig.gh.posts.length, 1, 'none of those reached GitHub');
    assert.equal(rig.d.docs.read(VCUI, 7, 'submit.json').pending, null);
    await assert.rejects(rig.submit({ repo: VCUI, num: 7, event: 'MERGE' }), (e) => e.status === 400);
    assert.deepEqual(REVIEW_SUBMIT_EVENTS, ['COMMENT', 'APPROVE', 'REQUEST_CHANGES']);
  } finally {
    rig.done();
  }
});

test('a text attachment goes in folded, its tail where it is long; a recording as its bare link; the marker is the body when nothing is said', async() => {
  const rig = submitRig();

  try {
    rig.d.docs.write(DEFAULT, 222, 'comments.json', [comment(1, { body: 'see [[attach:out.log]]', attachments: [{ path: 'artifacts/out.log' }, { path: 'artifacts/run.webm' }] })]);
    const sent = await rig.submit({ repo: DEFAULT, num: 222, event: 'REQUEST_CHANGES' });
    const posted = rig.gh.posts[0].body;

    assert.equal(posted.event, 'REQUEST_CHANGES');
    assert.equal(posted.body, reviewSubmitMarker(sent.key));
    assert.match(posted.comments[0].body, /^see _The last 4000 of \d+ characters of `out\.log`; the whole file is in the workspace at `artifacts\/out\.log`\._\n\n<details><summary>out\.log<\/summary>\n\n```text\nx+END of \/w\/artifacts\/out\.log\n```\n\n<\/details>\n\nhttps:\/\/github\.com\/user-attachments\/assets\/run\.webm$/);
    assert.deepEqual(posted.comments[0].line, 2);
  } finally {
    rig.done();
  }
});

test('a recording is posted as a paragraph of its own wherever its marker was put, and an image stays in its sentence', async() => {
  const rig = submitRig();
  const at = (name) => `https://github.com/user-attachments/assets/${ name }`;
  const said = {
    'It jumps: [[attach:run.webm]]. Then it settles.':             `It jumps:\n\n${ at('run.webm') }\n\nThen it settles.`,
    '- the list jumps [[attach:artifacts/run.webm]]\n- and back':  `- the list jumps\n\n${ at('run.webm') }\n\n- and back`,
    '[[attach:run.webm]]':                                         at('run.webm'),
    [`Before: ${ at('0a1b-2c') } and [the log](${ at('3d4e') })`]: `Before:\n\n${ at('0a1b-2c') }\n\nand [the log](${ at('3d4e') })`,
    'The gap [[attach:shot.png]] is new.':                         `The gap ![shot.png](${ at('shot.png') }) is new.`,
    // Code is somebody's source, a suggestion's above all, which is applied as it is posted.
    ...Object.fromEntries([
      `Host it:\n\n\`\`\`suggestion\nconst clip = 'x ${ at('1a') }';\n// ${ at('2b') }\n\`\`\``,
      `Run \`play ${ at('3c') } now\` and \`\`a \` ${ at('4d') } b\`\` here.`,
      `> ~~~\n> ${ at('5e') }\n> ~~~`,
    ].map((body) => [body, body])),
    [`\`\`\`js\na ${ at('6f') }\n\`\`\`\nSo ${ at('7a') } then \`b\`.`]: `\`\`\`js\na ${ at('6f') }\n\`\`\`\nSo\n\n${ at('7a') }\n\nthen \`b\`.`,
    [`One \` alone: ${ at('8b') }\n\nand \` another.`]:            `One \` alone:\n\n${ at('8b') }\n\nand \` another.`,
  };

  try {
    rig.d.docs.write(DEFAULT, 222, 'comments.json', Object.keys(said).map((body, i) => comment(i + 1, {
      body, attachments: [...body.matchAll(/attach:(?:artifacts\/)?([^\]]+)/g)].map((m) => ({ path: `artifacts/${ m[1] }` })),
    })));
    await rig.submit({ repo: DEFAULT, num: 222, note: `Seen here: ${ at('5f6a') }` });
    const posted = rig.gh.posts[0].body;

    assert.deepEqual(posted.comments.map((c) => c.body), Object.values(said));
    assert.ok(posted.body.startsWith(`Seen here:\n\n${ at('5f6a') }\n\n`));
  } finally {
    rig.done();
  }
});

test('a log that has a code fence in it stays inside its own', async() => {
  const rig = submitRig({ text: 'one\n```\ntwo\n````\nthree' });

  try {
    rig.d.docs.write(DEFAULT, 222, 'comments.json', [comment(1, { attachments: [{ path: 'artifacts/out.log' }] })]);
    await rig.submit({ repo: DEFAULT, num: 222 });
    assert.match(rig.gh.posts[0].body.comments[0].body, /\n`{5}text\none\n```\ntwo\n````\nthree\n`{5}\n\n<\/details>$/);
  } finally {
    rig.done();
  }
});

test('server.mjs: the submit route, its instance (GitHub through external-services-api, the review through /github/write), and its spec', () => {
  const instance = server.slice(server.indexOf('const reviewSubmit = reviewSubmitFor({'), server.indexOf('\n});\n', server.indexOf('const reviewSubmit = reviewSubmitFor({')));

  assert.match(instance, /reviews: {2}\(repo, num, page\) => ghRest\('GET', `\/repos\/\$\{ repo \}\/pulls\/\$\{ num \}\/reviews\?per_page=100&page=\$\{ page \}`\),/);
  assert.match(instance, /post: {5}async\(repo, num, body\) => \(await ghWrite\(\{\n\s+method: 'POST', path: `\/repos\/\$\{ repo \}\/pulls\/\$\{ num \}\/reviews`, body, item: \{ repo, number: Number\(num\) \},/);
  assert.match(instance, /upload: {3}async\(file, repo, num\) => \(await uploadToGithub\(file, `https:\/\/github\.com\/\$\{ repo \}\/pull\/\$\{ num \}`, partsPerson\(\)\)\)\.href,/);
  assert.match(server, /const done = await reviewSubmit\.submit\(\{\n\s+repo, num, event: String\(body\?\.event \|\| 'COMMENT'\), note: body\?\.note, by: callerWriteName\(req\), key: body\?\.key,\n\s+\}\);\n\n\s+return \{ \.\.\.done, review: reviewDocs\.doc\(repo, num, decorate\) \};/);
  const openapi = read('dev-api/openapi.mjs');

  assert.match(openapi, /'\/my-work\/pr\/\{owner\}\/\{name\}\/\{num\}\/review\/submit': \{\n\s+post: \{\n\s+operationId: 'submitReview',[\s\S]{0,400}idempotency key/);
  assert.match(openapi, /'\/my-work\/pr\/\{owner\}\/\{name\}\/\{num\}\/review': \{\n\s+get: \{\n\s+operationId: 'reviewDocument',/);
});

// ── Composed frames ─────────────────────────────────────────────────────────────────────────────

/** A pull request's two halves, as dev-api pushes them. */
const ITEM = (rev, rest = {}) => ({
  key: 'rancher/dashboard#222', repo: DEFAULT, number: 222, kind: 'pr', rev, gen: 'g1', detail: { meta: { number: 222, title: `rev ${ rev }`, ci: { failing: 0 } }, reviews: [], files: [] }, ...rest,
});
const DOC = (rev, comments = [comment(1)]) => ({
  repo: DEFAULT, number: 222, home: 'keyed', comments, replyDrafts: [], run: { state: 'running' }, submit: { pending: null, last: null }, rev,
});

/** pr-frames.mjs over a fake socket: `push(path, value)` delivers a frame, and every read is counted by path. */
function framesRig({
  lingerMs = PR_FRAMES_LINGER_MS, lingerMax, live = false, now,
} = {}) {
  const watched = new Map();
  const reads = [];
  const timers = new Map();
  let id = 0;
  const frames = prFramesFor({
    watchItem: (repo, num, onChange) => {
      const key = `/github/items/${ repo }/${ num }`;

      watched.set(key, (item) => onChange(item, false));

      return () => watched.delete(key);
    },
    watchPath: (p, onValue, opts) => {
      assert.equal(opts.every, PR_FRAMES_REVIEW_EVERY_MS);
      watched.set(p, onValue);

      return () => watched.delete(p);
    },
    readItem: async(repo, num) => {
      reads.push(`/github/items/${ repo }/${ num }`);

      return ITEM(1);
    },
    readPath: async(p) => {
      reads.push(p);

      return DOC(10);
    },
    viewer:   async() => 'me',
    live:     () => live,
    ...(now ? { now } : {}),
    lingerMs,
    ...(lingerMax ? { lingerMax } : {}),
    timers:   {
      set: (fn, ms) => {
        timers.set(++id, { fn, ms });

        return id;
      },
      clear: (t) => timers.delete(t),
    },
  });

  return {
    frames, watched, reads, timers, push: (p, value) => watched.get(p)?.(value), fire: () => [...timers.values()].forEach((t) => t.fn()),
  };
}

test('composed frames: the composite is the item\'s detail with the review\'s findings, drafts and run, in GET /my-work/pr/{n}\'s shape', () => {
  assert.deepEqual(prCompose(ITEM(3), DOC(9), 'me'), {
    meta: { number: 222, title: 'rev 3', ci: { failing: 0 } }, reviews: [], files: [], localComments: [comment(1)], replyDrafts: [], run: { state: 'running' }, uploading: null, viewer: 'me',
  });
  assert.deepEqual(prCompose(ITEM(3), undefined, '').localComments, []);
  assert.equal(prCompose(ITEM(3, { kind: 'issue' }), DOC(1), 'me'), null);
  assert.equal(prCompose(undefined, DOC(1), 'me'), null);
  assert.equal(prFramesReviewPath(DEFAULT, 222), '/my-work/pr/rancher/dashboard/222/review');
  // The keys the server's composite has, and nothing the page would read is missing.
  assert.match(fnOf(server, 'async function prDetail('), /\.\.\.item\.detail,\n\s+localComments:[^\n]+\n\s+replyDrafts:[^\n]+\n\s+run:[^\n]+\n\s+viewer:/);
});

test('composed frames: a read holds both halves, the next read is the pushes\' and costs nothing, and each push tells the holder which half moved', async() => {
  const rig = framesRig();
  const first = await rig.frames.read(DEFAULT, 222);

  assert.deepEqual(rig.reads, ['/github/items/rancher/dashboard/222', '/my-work/pr/rancher/dashboard/222/review'], 'the two halves, never the composite');
  assert.equal(first.meta.title, 'rev 1');
  assert.deepEqual([...rig.watched.keys()], ['/github/items/rancher/dashboard/222', '/my-work/pr/rancher/dashboard/222/review']);
  const heard = [];
  const stop = rig.frames.hold(DEFAULT, 222, (d, why) => heard.push([why, d.meta.title, d.localComments.length]));

  await flush();
  assert.deepEqual(heard, [['held', 'rev 1', 1]], 'what is held, at once');
  rig.push('/github/items/rancher/dashboard/222', ITEM(2));
  rig.push('/my-work/pr/rancher/dashboard/222/review', DOC(11, [comment(1), comment(2)]));
  // A frame read before this page's write, landing after: not taken.
  rig.push('/my-work/pr/rancher/dashboard/222/review', DOC(10, []));
  assert.deepEqual(heard.slice(1), [['item', 'rev 2', 1], ['review', 'rev 2', 2]]);
  assert.equal((await rig.frames.read(DEFAULT, 222)).localComments.length, 2);
  assert.equal(rig.reads.length, 2, 'no read: the pushes are current');
  // The page's own change shown before its push, and the push after it replaces it.
  rig.frames.amend(DEFAULT, 222, 'review', (doc) => ({ ...doc, comments: doc.comments.slice(1) }));
  assert.deepEqual(heard.at(-1), ['amend', 'rev 2', 1]);
  rig.frames.take(DEFAULT, 222, DOC(12, [comment(3)]));
  assert.deepEqual(heard.at(-1), ['review', 'rev 2', 1]);
  rig.frames.amend(DEFAULT, 222, 'item', (detail) => ({ ...detail, meta: { ...detail.meta, title: 'retitled' } }));
  assert.equal(rig.frames.peek(DEFAULT, 222).meta.title, 'retitled');
  // Let go, it lingers a minute, then both subscriptions end.
  stop();
  assert.equal(rig.watched.size, 2);
  rig.fire();
  assert.equal(rig.watched.size, 0);
  assert.equal(rig.frames.held(), 0);
});

test('composed frames: with the socket up, a first read waits for the two frames its subscription brings and reads nothing; frames that do not come are read after the wait', async() => {
  const rig = framesRig({ live: true });
  const reading = rig.frames.read(DEFAULT, 222);

  await flush();
  assert.deepEqual(rig.reads, [], 'nothing read beside the subscription');
  rig.push('/my-work/pr/rancher/dashboard/222/review', DOC(10));
  rig.push('/github/items/rancher/dashboard/222', ITEM(4));
  assert.equal((await reading).meta.title, 'rev 4');
  assert.deepEqual(rig.reads, []);
  // A subscription whose frames do not come (dev-api's hub refused it): read once the wait is up.
  const slow = framesRig({ live: true });
  const later = slow.frames.read('o/r', 5);

  await flush();
  assert.deepEqual(slow.reads, []);
  const wait = [...slow.timers.values()].find((t) => t.ms === PR_FRAMES_FIRST_WAIT_MS);

  wait.fn();
  assert.equal((await later).meta.title, 'rev 1');
  assert.deepEqual(slow.reads, ['/github/items/o/r/5', '/my-work/pr/o/r/5/review']);
});

test('composed frames: a read of something that is not a pull request throws as the composite\'s 404 did; reads in flight are shared; too many lingering are let go', async() => {
  const rig = framesRig({ lingerMax: 2 });
  const [a, b] = await Promise.all([rig.frames.read(DEFAULT, 222), rig.frames.read(DEFAULT, 222)]);

  assert.equal(a.meta.title, b.meta.title);
  assert.equal(rig.reads.length, 2, 'one read of each half for both');
  for (const n of [1, 2, 3]) {
    await rig.frames.read('o/r', n);
  }
  assert.equal(rig.frames.held(), 2, 'the oldest two of four lingering let go');
  const notPr = prFramesFor({
    watchItem: () => () => {}, watchPath: () => () => {}, readItem: async() => ITEM(1, { kind: 'issue' }), readPath: async() => DOC(1), viewer: async() => '', timers: { set: () => 0, clear: () => {} },
  });

  await assert.rejects(notPr.read('o/r', 9), (e) => e.status === 404 && /o\/r#9 is not a pull request/.test(e.message));
});

test('the rail makes no GET /my-work/pr on an item push: the push is composed from what is held, and the column drawn from it', async() => {
  const rig = framesRig();
  const drawn = [];

  await rig.frames.read(DEFAULT, 222);
  rig.frames.hold(DEFAULT, 222, (d, why) => {
    if (why !== 'held') {
      drawn.push(d.meta.title);
    }
  });
  await flush();
  const before = rig.reads.length;

  for (let rev = 2; rev <= 5; rev++) {
    rig.push('/github/items/rancher/dashboard/222', ITEM(rev));
  }
  assert.deepEqual(drawn, ['rev 2', 'rev 3', 'rev 4', 'rev 5']);
  assert.equal(rig.reads.length, before, 'no read at all');
  assert.ok(!rig.reads.some((p) => /^\/my-work\/pr\/(?:[\w.-]+\/[\w.-]+\/)?\d+$/.test(p)), 'never the composite');

  // The wiring: the rail follows its pull request with holdPr and draws a push with recomposeEvidence,
  // which reads nothing but a new attachment's kind and, when the head or the failing count moved, /ci.
  const rail = read('components/WorkspaceRail.vue');
  const hold = rail.slice(rail.indexOf('    holdPrFrames() {'), rail.indexOf('\n    },\n', rail.indexOf('    holdPrFrames() {')));

  assert.match(hold, /this\.stopPr = holdPr\(this\.repo, pr, \(d, why\) => \{\n[^\n]+\n\s+if \(why !== 'held'\) \{\n\s+this\.prPushed\(d\);/);
  const pushed = rail.slice(rail.indexOf('    async prPushed(d) {'), rail.indexOf('\n    },\n', rail.indexOf('    async prPushed(d) {')));

  assert.match(pushed, /recomposeEvidence\(this\.workspace\?\.name \|\| '', this\.status, stage, d\)/);
  assert.doesNotMatch(pushed, /prDetail|forgetPrDetail|devFetch|api\(/);
  const watchGithub = rail.slice(rail.indexOf('    watchGithub() {'), rail.indexOf('\n    },\n', rail.indexOf('    watchGithub() {')));

  assert.doesNotMatch(watchGithub, /\bpr\b.*watchGithubItem|watchGithubItem\(repo, pr/, 'the pull request is not watched for a re-read');
  assert.doesNotMatch(rail, /forgetPrDetail|commentsRevision|comments\/revision|watchPrComments/);
  const rs = read('workspace-rail.ts');
  const recompose = fnOf(rs, 'export async function recomposeEvidence(');

  assert.doesNotMatch(recompose, /prDetail\(|readBranch\(|latestAgentReport\(|readArtifacts\(|issueBody\(/);
  assert.match(recompose, /if \(!failing\) \{\n\s+have\.ci = null;\n\s+\} else if \(status\.pr && \(failing !== \(Number\(before\?\.meta\?\.ci\?\.failing\) \|\| 0\) \|\| d\.meta\?\.headSha !== before\?\.meta\?\.headSha \|\| !have\.ci\)\) \{/);
  assert.match(fnOf(rs, 'export async function gatherEvidence('), /lastSources\.set\(workspace, \{ stage, have \}\);/);
});

test('the page: prDetail is the composed frames, the 25-second cache and every forget are gone, and a review\'s routes are keyed', () => {
  const reviews = read('reviews.ts');

  assert.doesNotMatch(reviews, /source-cache|source\(|forgetPrDetail|prDetail\.forget|prDetail\.amend|commentsRevision|bodyWithEvidence|uploadedEmbed/);
  assert.match(reviews, /export function prDetail\(num: number, repo: string = DEFAULT_REPO\): Promise<Json> \{\n\s+return prFrames\.read\(repo, num\);\n\}/);
  assert.match(reviews, /live: {6}socketUp,/);
  assert.match(read('events.ts'), /export function socketUp\(\): boolean \{\n\s+return up;\n\}/);
  assert.match(reviews, /function prPath\(repo: string, num: number, rest = ''\): string \{\n\s+return `\/my-work\/pr\/\$\{ repo \}\/\$\{ Number\(num\) \}\$\{ rest \}`;\n\}/);
  // Every route a review is read or written by names its repository; the artifact's alone does not need one.
  const numberOnly = [...reviews.matchAll(/\/my-work\/pr\/\$\{ num \}[^`]*/g)].map((m) => m[0]);

  assert.deepEqual(numberOnly, ['/my-work/pr/${ num }/artifact?path=${ encodeURIComponent(path) }']);
  // The submit is one write and the answer's document is taken at once.
  const submit = fnOf(reviews, 'export async function submitReview(');

  assert.match(submit, /api\(prPath\(repo, num, '\/review\/submit'\), \{ method: 'POST', body: JSON\.stringify\(\{ event, note \}\) \}\)/);
  assert.match(submit, /prFrames\.take\(repo, num, answer\.review\);/);
  assert.doesNotMatch(submit, /submitted_at|comments\/|resolveAnchors|upload/);
  for (const file of ['components/WorkspacePr.vue', 'components/WorkspaceRail.vue']) {
    assert.doesNotMatch(read(file), /forgetPrDetail|commentsRevision|comments\/revision/, file);
  }
  // The PR tab follows the two pushes; it polls nothing and reads nothing on an item push.
  const tab = read('components/WorkspacePr.vue');

  assert.match(tab, /stopPr = holdPr\(repo\.value, number\.value, \(d\) => pushed\(d\)\);/);
  assert.doesNotMatch(tab, /watchGithubItem|watchPath|review-run`/);
  // A finding is deleted in the workspace's FindingsSection, which the pull request view's tracker draws.
  assert.match(read('components/review/FindingsSection.vue'), /deleteComment\(this\.prNumber, c\.id, this\.repo\)/);
});

test('the probe: window.__devCalls.prFrames() says, per pull request held, its findings as counts and when its composed state last changed, never their words', async() => {
  let t = Date.parse('2026-11-15T12:00:00Z');
  const rig = framesRig({ now: () => t });

  await rig.frames.read(DEFAULT, 222);
  assert.deepEqual(rig.frames.report(), [{
    pr: 'rancher/dashboard#222', holders: 0, listeners: 0, item: { kind: 'pr', gen: 'g1', rev: 1 }, review: {
      rev: 10, home: 'keyed', findings: 1, open: 1, drafts: 0, run: true,
    }, changes: 2, why: 'read', changedAt: '2026-11-15T12:00:00.000Z',
  }]);
  t += 5_000;
  rig.push('/my-work/pr/rancher/dashboard/222/review', DOC(11, [comment(1), comment(2, { submitted_at: '2026-11-15T11:00:00Z' })]));
  const [line] = rig.frames.report();

  assert.deepEqual({ ...line.review, changes: line.changes, why: line.why, changedAt: line.changedAt }, {
    rev: 11, home: 'keyed', findings: 2, open: 1, drafts: 0, run: true, changes: 3, why: 'review', changedAt: '2026-11-15T12:00:05.000Z',
  });
  // A frame that is not newer changes nothing, and no finding's words are in it.
  rig.push('/my-work/pr/rancher/dashboard/222/review', DOC(11, []));
  assert.equal(rig.frames.report()[0].changes, 3);
  assert.doesNotMatch(JSON.stringify(rig.frames.report()), /finding \d|shell\/a\.js/);
  // The page's wiring, and the two attributes a check finds the findings view by.
  assert.match(read('page-calls.ts'), /w\.__devCalls\.prFrames = \(\) => prFramesProbe\?\.\(\) \?\? null;/);
  assert.match(read('reviews.ts'), /\nsetPrFramesProbe\(\(\) => prFrames\.report\(\)\);\n/);
  assert.match(read('components/StageSteps.vue'), /<UiStepper\b/);
  assert.match(read('ui/base/UiStepper.vue'), /:data-step="step\.key"/);
  // ── workspace design (2026-11-27) ── a section is one of the review links (WorkspaceLinks), opened by the rail.
  assert.match(read('components/WorkspaceLinks.vue'), /<UiLinkAction[\s\S]{0,200}:data-section="link\.section\.id"\n\s+@click="\$emit\('open', link\.section\)"/);
  assert.match(read('components/WorkspaceRail.vue'), /@open="openCameBack"/);
  // A review's findings are the `findings` stage's section, counted in its title (what the check reads) by the
  // tally its count line uses: "to go" is the findings not marked good (tests/workspace-rail-shared.test.mjs).
  assert.match(read('workspace-rail.ts'), /sections\.push\(\{ id: 'findings', title: findingsTitle\('findings', itemTally\(item\)\)/);
  assert.match(read('workspace-rail.ts'), /return `Findings \(\$\{ tally \? tally\.all - tally\.good : 0 \} to review\)`;/);
  assert.match(read('workspace-rail.ts'), /export const REVIEW_STEPS: RailStep\[\] = \['agent', 'findings', 'submitted', 'response', 'approved', 'merged'\]/);
});

/*
 * 0.3.798 drew no finding on any page: pr-frames called its timers as methods (`timers.clear(...)`), which
 * Chrome refuses ("Illegal invocation") and node does not, so `hold` threw once it had subscribed and every
 * read of a pull request was rejected, while every test above passed. This runs the page's chain for real
 * with Chrome's kind of timers (tests/step14-page-rig.mjs, in a child process for its browser globals).
 */
test('the page as Chrome runs it: the hub\'s frames through events.ts, github-store.ts, pr-frames.mjs and reviews.ts\' wiring to the rail\'s column - a push draws the finding, nothing is read', () => {
  const run = spawnSync(process.execPath, ['--no-warnings', path.join(here, 'step14-page-rig.mjs')], { encoding: 'utf8', timeout: 60_000 });
  const out = JSON.parse(String(run.stdout || '').trim().split('\n').at(-1) || 'null');

  assert.ok(out, `the rig said nothing: ${ String(run.stderr || '').slice(0, 400) }`);
  assert.deepEqual(out.errors, [], 'no "Illegal invocation", or anything else');
  assert.deepEqual(out.steps, [
    { step: 'socket', up: true, sockets: 1 },
    { step: 'column at load', findings: 'Findings (0 to review)', heard: [['item', 0]] },
    {
      step: 'after the push', heard: [['item', 0], ['review', 1]], recomposed: 'Findings (1 to review)', column: 'Findings (1 to review)',
    },
  ]);
  assert.deepEqual(out.reads, [], 'no HTTP read of the item, the document or the composite: the frames are enough');
  assert.deepEqual(out.subscribed.at(-1), ['/github/items/rancher/dashboard/60', '/my-work/pr/rancher/dashboard/60/review', '/registrar']);
  assert.equal(out.probe.length, 1);
  assert.deepEqual({ listeners: out.probe[0].listeners, findings: out.probe[0].review.findings }, { listeners: 1, findings: 1 });
  // And nowhere on the page is a timer kept as a value to be called as a method.
  const pageFiles = (dir) => fs.readdirSync(path.join(PKG, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = path.join(dir, e.name);

    if (e.isDirectory()) {
      return ['node_modules', 'tests', 'dev-api', 'ext-api', 'ui-aggregator-api', 'seed', 'agent-seed', 'builder'].includes(e.name) ? [] : pageFiles(rel);
    }

    return /\.(ts|mjs|js|vue)$/.test(e.name) && !/generated/.test(e.name) ? [rel] : [];
  });

  for (const file of pageFiles('.')) {
    const code = read(file).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');

    assert.doesNotMatch(code, /:\s*(set|clear)(Timeout|Interval)\s*[,}]|=\s*(set|clear)(Timeout|Interval)\s*[,;]/, file);
  }
  assert.match(read('pr-frames.mjs'), /const PR_FRAMES_TIMERS = \{ set: \(fn, ms\) => setTimeout\(fn, ms\), clear: \(id\) => clearTimeout\(id\) \};/);
});

// ── The allowlist, forwarding and sizes ─────────────────────────────────────────────────────────

test('the aggregator forwards a review\'s keyed writes and its submit, and still an older tab\'s number-only ones; dev-api makes them where the lease is', () => {
  for (const [method, route] of [
    ['POST', '/my-work/pr/rancher/dashboard/222/comments'], ['PUT', '/my-work/pr/rancher/dashboard/222/comments/4'], ['DELETE', '/my-work/pr/Harvester/harvester-ui-extension/222/comments/4'],
    ['POST', '/my-work/pr/rancher/dashboard/222/review-run'], ['POST', '/my-work/pr/rancher/dashboard/222/upload'], ['PUT', '/my-work/pr/o/r.js/1/reply-drafts/2'],
    ['DELETE', '/my-work/pr/o/r/1/reply-drafts/2'], ['POST', '/my-work/pr/rancher/dashboard/222/review/submit'],
    ['POST', '/my-work/pr/222/comments'], ['PUT', '/my-work/pr/222/comments/4'], ['POST', '/my-work/pr/222/review/submit'],
  ]) {
    assert.ok(uiAggDevApiAllowed(method, route), `${ method } ${ route }`);
    assert.equal(writeForwardWanted(method, route), true, `${ method } ${ route } is the holder's`);
  }
  for (const [method, route] of [
    ['POST', '/my-work/pr/rancher/dashboard/222/review'], ['POST', '/my-work/pr/rancher/dashboard/222/reply-draft'], ['GET', '/my-work/pr/rancher/dashboard/222/review'],
    ['POST', '/my-work/pr/a/b/c/222/comments'], ['POST', '/my-work/pr/rancher/dashboard/222/review/submit/x'],
  ]) {
    assert.ok(!uiAggDevApiAllowed(method, route), `${ method } ${ route } is not forwarded`);
  }
  const source = read('ui-aggregator-api/dev-api-writes.mjs');

  assert.match(source, /':p': {2}'\(\?:\[\\\\w\.-\]\+\/\[\\\\w\.-\]\+\/\)\?\\\\d\+',/);
  assert.match(source, /'POST \/my-work\/pr\/:p\/\(comments\|review-run\|upload\|review\/submit\|reply-drafts\/send\|ci\/rerun\)', 'PUT\|DELETE \/my-work\/pr\/:p\/\(comments\|reply-drafts\)\/:n',/);
  // One since (2026-11-19): the GitHub sign-in prompt's "not now", beside the VPN's (widened the same day to its
  // sign-in, code and cancel). And one more: closing a workspace's browser context, or one tab, from Tools.
  // Onboarding P3 added one entry (a credential checked from the cluster, `POST /connections/check`), and the
  // Focus page's removal took one out (`PUT /focus`). Multi-user P1's verification added three (a conversation's queue
  // taken back, a migration's actions, a browser context made) and widened one (address-feedback). Multi-user P3.5 added
  // two (the caller's own agent's start and restart, and its Rancher token).
  // Multi-user P5 added 7 People & access write routes (`/people*`).
  // Multi-user P6 added 1 entry (`POST /members/notify`) and widened `/workspaces/:w/...` with `|seen`.
  // Live hooks phase 2 added 3 entries (`/me/hooks/workspace`, `/me/hooks/:id`, `/me/hooks/:id/(enable|disable|restore|revert|state|status|storage)`).
  // Live hooks phase 4 added 1 entry (`/people/:id/hooks(/:a)?/(disable|enable)`).
  // Hook Primitives v1.2 added 1 entry (`DELETE /me/session-asks/:id`).
  // Machines (step B1) added 1 (`POST /me/machines/:a/(scan|pin|password|check|use-key|workspaces)`) and widened two.
  assert.equal(UI_AGG_DEV_API_WRITES.length, 57, 'no entry added by step 14: two widened (+7 in phase 5, +1 in phase 6, +3 in live hooks phase 2, +1 in live hooks phase 4, -1 retired migrations, +1 fresh-install /system/adopt, +1 Hook Primitives v1.2, +1 machines)');
});

test('the sizes: dev-api as sent under its budget and grown by step 14\'s pieces; the aggregator by its one part and one alternative', () => {
  const generated = read('ui-aggregator-api.generated.ts');
  const shipped = JSON.parse(generated.slice(generated.indexOf('= "') + 2, generated.lastIndexOf('";') + 1));
  const agg = JSON.stringify({ 'server.mjs': shipped, version: '0.0.0' }).length;

  assert.ok(agg < 96_000, `ui-aggregator-api is ${ agg } bytes as the PUT carries it`);
  assert.ok(agg < 96_000, `ui-aggregator-api is ${ agg } bytes as the PUT carries it`);
  assert.ok(devApiAsSent() < 900_000, `dev-api is ${ devApiAsSent() } as the PUT carries it`);
  const devSource = devApiSource();

  // The modules are inlined, the page's GitHub client is not.
  for (const name of ['function reviewDocsFor(', 'function reviewSubmitFor(', 'function resolveAnchors(', 'function prRepoOf(']) {
    assert.ok(devSource.includes(name), name);
  }
  assert.ok(!devSource.includes('prFramesFor'));
});
