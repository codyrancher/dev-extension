// Step 6 of the data-model refactor: a versioned status document - each status with its rev, gen and
// error, the document with when, by whom and why it is behind - and one versionedStore that every
// page store of dev-api's records takes them through (docs/data-model/refactor-plan.md,
// proposed-model.md §6, critique-consistency.md finding 7 and rule 4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { versionedStore, stampVersion } from '../versioned-store.mjs';
import { newsOf } from '../dev-api/news.mjs';
import { newItem, itemGen, itemSummary } from '../ext-api/github-store.mjs';
import { newSetup, setupSummary } from '../dev-api/workspace-setup.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');
const server = source('dev-api/server.mjs');
// The GitHub store moved to external-services-api in step B1, its functions nested in the service's factory.
const githubService = source('ext-api/github-service.mjs');

/** One top-level function of a source, from its first line to the `}` that closes it. */
function fnOf(text, head) {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } is there`);

  return text.slice(start, text.indexOf('\n}\n', start) + 3);
}

/** The same for a function one level inside a factory, whose closing `}` is indented by two. */
function innerFnOf(text, head) {
  const start = text.indexOf(`  ${ head }`);

  assert.ok(start >= 0, `${ head } is there`);

  return text.slice(start, text.indexOf('\n  }\n', start) + 5);
}

const status = (rev, gen, rest = {}) => ({
  name: 'lte-pr-1', rev, gen, ...rest,
});

// ── The reader: versionedStore ──────────────────────────────────────────────────────────────

test('an older rev of the same gen is dropped, and so is the same rev again', () => {
  const store = versionedStore((s) => s.name);

  assert.equal(store.take(status(5, 'a', { stage: 'review' })), true);
  assert.equal(store.take(status(4, 'a', { stage: 'agent' })), false, 'an older rev');
  assert.equal(store.take(status(5, 'a', { stage: 'agent' })), false, 'the same rev');
  assert.equal(store.values['lte-pr-1'].stage, 'review');
  assert.equal(store.take(status(6, 'a', { stage: 'submitted' })), true);
  assert.equal(store.values['lte-pr-1'].stage, 'submitted');
});

test('a gen change resets the entry: another incarnation starts from nothing, whatever its rev', () => {
  const merged = [];
  const store = versionedStore((s) => s.name, {
    merge: (held, s) => {
      merged.push(held);

      return { ...(held || { mine: '' }), ...s };
    },
  });

  store.take(status(9, 'a', { stage: 'approved' }));
  store.values['lte-pr-1'].mine = 'kept by the page';
  store.take(status(10, 'a', { stage: 'approved' }));
  assert.equal(store.values['lte-pr-1'].mine, 'kept by the page', 'within a gen the page keeps its own fields');

  assert.equal(store.take(status(1, 'b', { stage: '' })), true, 'a lower rev of another gen is taken');
  assert.equal(merged.at(-1), undefined, 'merged onto nothing');
  assert.deepEqual(store.values['lte-pr-1'], {
    mine: '', name: 'lte-pr-1', rev: 1, gen: 'b', stage: '',
  });
  assert.equal(store.take(status(10, 'a', { stage: 'approved' })), true, 'and back is another change of gen, not an old rev');
});

test('a name missing from a full document is deleted; a partial one deletes nothing', () => {
  const store = versionedStore((s) => s.name);

  store.takeAll([status(1, 'a'), { name: 'lte-issue-2', rev: 1, gen: 'c' }]);
  assert.equal(store.takeAll([status(1, 'a')]), false, 'not full: nothing new, nothing gone');
  assert.ok(store.values['lte-issue-2']);
  assert.equal(store.takeAll([status(1, 'a')], { full: true }), true);
  assert.deepEqual(Object.keys(store.values), ['lte-pr-1']);
});

test('a full document says nothing about a value with no version: that one is the page\'s own', () => {
  const values = { 'lte-sure-12345': { stage: 'bug-triage' }, 'lte-pr-9': { stage: 'review', rev: 3, gen: 'x' } };
  const store = versionedStore((s) => s.name, { values });

  store.takeAll([status(1, 'a')], { full: true });
  assert.deepEqual(Object.keys(values).sort(), ['lte-pr-1', 'lte-sure-12345'], 'the bug stays, the gone workspace goes');
  assert.equal(store.values, values, 'held in the object it was given, so a reactive one redraws');
});

test('a held value with no version is laid under the first versioned one rather than compared', () => {
  const values = { 'lte-pr-1': { agent: 'working', stage: 'agent' } };
  const store = versionedStore((s) => s.name, { values, merge: (held, s) => ({ ...(held || {}), ...s }) });

  assert.equal(store.take(status(0, '')), true);
  assert.equal(values['lte-pr-1'].agent, 'working');
});

test('delete and re-create: the new incarnation\'s row starts empty', () => {
  const store = versionedStore((s) => s.name, { merge: (held, s) => ({ ...(held || { stage: '' }), ...s }) });

  store.takeAll([status(1_700, 'uid-1', { stage: 'approved' })], { full: true });
  // Deleted: the document no longer has it.
  store.takeAll([], { full: true });
  assert.equal(store.values['lte-pr-1'], undefined);
  // Made again before the page heard of the delete: another gen, so nothing of the old one stands.
  store.takeAll([status(1_700, 'uid-1', { stage: 'approved' })], { full: true });
  store.takeAll([status(1_800, 'uid-2', {})], { full: true });
  assert.equal(store.values['lte-pr-1'].stage, '');
  assert.equal(store.values['lte-pr-1'].gen, 'uid-2');
});

test('forget lets one go, as a writer saying it has none does', () => {
  const store = versionedStore((s) => s.name);

  store.take(status(1, 'a'));
  assert.equal(store.forget('lte-pr-1'), true);
  assert.equal(store.forget('lte-pr-1'), false);
  assert.equal(store.take(status(1, 'a')), true, 'and the same rev is news again');
});

// ── The writer: stampVersion ────────────────────────────────────────────────────────────────

test('a record that did not move keeps its rev; one that did moves past it and the clock', () => {
  const first = stampVersion(null, { stage: 'agent', agent: 'none' }, 'uid', 1_000);

  assert.deepEqual(first, {
    stage: 'agent', agent: 'none', gen: 'uid', rev: 1_000,
  });
  assert.equal(stampVersion(first, { stage: 'agent', agent: 'none' }, 'uid', 5_000), first, 'unchanged: the same record');
  assert.equal(stampVersion(first, { ...first, rev: 99 }, 'uid', 5_000), first, 'what the record says its rev is does not count');
  assert.equal(stampVersion(first, { stage: 'findings', agent: 'none' }, 'uid', 5_000).rev, 5_000);
  assert.equal(stampVersion({ ...first, rev: 9_000 }, { stage: 'findings' }, 'uid', 5_000).rev, 9_001, 'never below the last, whatever the clock says');
});

test('a lost record or another gen still gets a rev above anything a page could hold', () => {
  const before = stampVersion(null, { stage: 'approved' }, 'uid-1', 1_000);
  const restarted = stampVersion(null, { stage: 'approved' }, 'uid-1', 2_000);

  assert.ok(restarted.rev > before.rev, 'a dev-api that lost its file does not start again at 1');
  const again = stampVersion(before, { stage: 'approved' }, 'uid-2', 3_000);

  assert.equal(again.gen, 'uid-2');
  assert.ok(again.rev > before.rev);
  assert.notEqual(stampVersion({ stage: 'approved' }, { stage: 'approved' }, '', 4_000).rev, undefined, 'one from before gens is stamped');
});

// ── dev-api: the status document ────────────────────────────────────────────────────────────

test('GET /workspaces/status answers {at, checkedAt, holder, error, statuses}', () => {
  const route = server.slice(server.indexOf("['GET', /^\\/workspaces\\/status$/"), server.indexOf("['POST', /^\\/workspaces\\/([a-z0-9][a-z0-9-]{0,120})\\/status\\/refresh$/"));

  assert.match(route, /freshWorkspaceStatuses\(\);\s+return workspaceStatusDoc\(\);/);
  // And `stages` since step 9: the stored stages of workspaces that have gone.
  assert.match(server, /responses: {3}\{ 200: \{ description: '\{ at, checkedAt, holder, error, statuses, stages \}' \} \}/);
});

test('the document says it is behind when no pass has run for four ticks, and why a pass failed', () => {
  // Since step 9 the document also carries `stages` (the stored stages of workspaces that have gone)
  // from the process that holds the store; storedStagesDoc answers null on one that does not.
  let gone = null;
  const make = new Function('wsStatus', 'STATUS_STALE_MS', 'Date', 'storedStagesDoc', `${ fnOf(server, 'function workspaceStatusDoc(') }\nreturn workspaceStatusDoc;`);
  const now = Date.parse('2026-11-14T12:00:00Z');
  const clock = { now: () => now, parse: Date.parse };
  const ws = {
    at: '2026-11-14T11:00:00.000Z', checkedAt: '2026-11-14T11:59:30.000Z', holder: 'dev-api-a', error: '', statuses: { 'lte-pr-1': { rev: 1 } },
  };
  const doc = make(ws, 60_000, clock, () => gone);

  assert.deepEqual(doc(), {
    at: ws.at, checkedAt: ws.checkedAt, holder: 'dev-api-a', error: '', statuses: ws.statuses,
  });
  gone = { 'issue-1': { stage: 'merged', round: 1 } };
  assert.deepEqual(doc().stages, gone);
  gone = null;
  ws.checkedAt = '2026-11-14T11:58:00.000Z';
  assert.match(doc().error, /stopped/, 'two minutes without a pass');
  ws.error = 'the workspaces could not be listed';
  assert.equal(doc().error, 'the workspaces could not be listed');
  assert.equal(make({ ...ws, checkedAt: '', error: '' }, 60_000, clock, () => null)().error, '', 'nothing derived yet is nothing behind');
});

test('the heartbeat is not news, so a quiet document is not pushed every tick; its error is', () => {
  const doc = {
    at: 'a', checkedAt: '2026-11-14T12:00:00Z', holder: 'h', error: '', statuses: { x: { rev: 1, gen: 'g' } },
  };

  assert.equal(newsOf(doc), newsOf({ ...doc, checkedAt: '2026-11-14T12:00:15Z' }));
  assert.notEqual(newsOf(doc), newsOf({ ...doc, error: 'dev-api has stopped working these out' }));
  assert.notEqual(newsOf(doc), newsOf({ ...doc, statuses: { x: { rev: 2, gen: 'g' } } }));
});

test('the tick versions every status against what was served, by the Installation\'s uid', () => {
  const tick = server.slice(server.indexOf('const workspaceStatusTick = singleFlight('), server.indexOf('/** One workspace now: its pull request read again'));
  const list = fnOf(server, 'async function workspacesForStatus(');

  assert.match(list, /gen: String\(inst\.metadata\?\.uid \|\| ''\)/);
  assert.match(list, /role: '', gen: '',/, 'a tree alone is gen \'\'');
  assert.match(list, /failed: !instances && !noInstallations\.has\('workspaceStatuses'\)/);

  // Doubt is not a list: the last document stands and says why.
  assert.match(tick, /if \(failed\) \{\s+statusPassDone\('the workspaces could not be listed'\);\s+return;/);
  assert.match(tick, /statusPassDone\('the stage store could not be read'\);\s+return;/);
  // Another incarnation: neither the inputs nor the last status carry over.
  assert.match(tick, /const sameGen = \(held\) => !!held && \(held\.gen === undefined \|\| held\.gen === w\.gen\);/);
  assert.match(tick, /wsStatus\.inputs\[w\.name\] = sameGen\(wsStatus\.inputs\[w\.name\]\) \? wsStatus\.inputs\[w\.name\] : \{ fresh: true \};/);
  assert.match(tick, /if \(prev\) \{\s+next\[w\.name\] = stampVersion\(wsStatus\.statuses\[w\.name\], \{ \.\.\.prev, agent: [^}]+, error: i\.error \|\| '' \}, w\.gen, nowMs\);/);
  assert.match(tick, /next\[w\.name\] = stampVersion\(wsStatus\.statuses\[w\.name\], \{ \.\.\.derived\.status, error: i\.error \|\| '' \}, w\.gen, nowMs\);/);
  assert.doesNotMatch(tick, /next\[w\.name\] = derived\.status;/);
  assert.match(tick, /statusPassDone\('', changed\);\n\}\);/);

  const done = fnOf(server, 'function statusPassDone(');

  assert.match(done, /autoWriteJson\(statusMetaPath\(\), \{/, 'a replica that is not deriving reads when the last pass ran');
  assert.match(done, /if \(changed \|\| error !== was\) \{\s+hubPublish\(\(pathname\) => pathname === '\/workspaces\/status'\);/);
  assert.match(fnOf(server, 'function freshWorkspaceStatuses('), /loadStatusMeta\(\);/);
});

test('the GitHub store keeps the workspaces it has when the Installations cannot be listed', () => {
  // dev-api says who wants what (step B1), and says nothing when it cannot list the Installations;
  // the store, in external-services-api, lets nothing go until it has been told.
  assert.match(fnOf(server, 'async function githubWanted('), /const \{ list, failed \} = await workspacesForStatus\(\);[\s\S]{0,200}if \(failed\) \{\s+return;/);
  assert.match(innerFnOf(githubService, 'async function ghStoreWanted('), /const asked = ghStore\.wanted;\s+if \(!asked\) \{\s+return;/);
});

test('a GitHub item and a setup each carry a gen', () => {
  const item = newItem('o/r', 1, Date.parse('2026-11-14T12:00:00Z'));

  assert.equal(itemGen(item), '2026-11-14T12:00:00.000Z');
  assert.equal(itemGen({ ...item, born: 0 }), '', 'one saved before items had a gen');
  assert.equal(itemSummary(item, 0).gen, itemGen(item));
  assert.match(innerFnOf(githubService, 'function ghStoreAnswer('), /gen: {7}itemGen\(item\),/);
  assert.match(innerFnOf(githubService, 'function ghStoreLoad('), /born: Number\(doc\.born\) \|\| 0,/);
  assert.match(innerFnOf(githubService, 'function ghStoreSave('), /born: item\.born,/);

  const setup = newSetup({ repo: 'o/r' }, { name: 'lte-pr-9', created: true, now: Date.parse('2026-11-14T12:00:00Z') });

  assert.equal(setupSummary(setup).gen, '2026-11-14T12:00:00.000Z');
});

// ── The pages: one versionedStore for each ──────────────────────────────────────────────────

test('statuses: the takers go through one versioned store, and the document is taken whole', () => {
  const statuses = source('workspace-status.ts');
  const from = fnOf(statuses, 'function fromServer(');

  assert.match(statuses, /import \{ versionedStore \} from '\.\/versioned-store\.mjs';/);
  assert.match(statuses, /const serverTaken = versionedStore\(\(s: Json\) => s\.name, \{\s+values: workspaceStatusStore\.byName,\s+merge: {2}\(held: WorkspaceStatus \| undefined, s: Json\) => \(\{ \.\.\.\(held \|\| empty\(\)\), \.\.\.fromServer\(s\) \}\),/);
  assert.match(fnOf(statuses, 'function takeServer('), /serverTaken\.takeAll\(list, \{ full: true \}\)/);
  assert.match(fnOf(statuses, 'async function serverRefresh('), /serverTaken\.take\(\{ \.\.\.answer\.status, name \}\)/);
  assert.doesNotMatch(statuses, /setStatus\(name, \{ \.\.\.\(workspaceStatusStore\.byName\[name\] \|\| empty\(\)\), \.\.\.fromServer\(s\) \}\)/, 'the old taker is gone');

  // rev, gen and error come across; freshness is not invented. The agent comes across too since step
  // A3: it is dev-api's, and the tab no longer works one out. And since step 9 `manual` and `bug`: a
  // stage held by hand is dev-api's record, which this tab no longer keeps a copy of.
  assert.match(from, /rev: {8}Number\(s\.rev\) \|\| 0,\s+gen: {8}String\(s\.gen \?\? ''\),\s+error: {6}String\(s\.error \|\| ''\),/);
  assert.match(from, /readAt: {5}Number\(s\.readAt\) \|\| 0,/);
  assert.match(from, /agent: {6}\(s\.agent \|\| 'none'\) as AgentState,/);
  assert.match(from, /manual: {5}!!s\.manual,\s+bug: {8}String\(s\.bug \|\| ''\),/);
  assert.doesNotMatch(from, /Date\.now\(\)/);
});

test('statuses: a workspace dev-api derives is never worked out by the tab in its place', () => {
  const statuses = source('workspace-status.ts');
  const now = fnOf(statuses, 'export async function readStatusNow(');

  // Since step 9 the tab works out no stage at all: no reading of its own (readWork, readStale), no
  // path for a dev-api from before the route, and a bug's status is dev-api's like the rest.
  assert.doesNotMatch(statuses, /async function readWork\(|async function readStale\(|server === false|reconcileStage|reviewWork\(|fixWork\(|jiraDetail\(|jiraStageOf\(/);
  assert.match(now, /await Promise\.all\(\[github && serverDerives\(name\) \? serverRefresh\(name\) : Promise\.resolve\(\), heardAgents\(\)\]\);\s+return knownStatus\(name\) \|\| \{ \.\.\.provisionalStatus\(name\), agent: agentOf\(name\) \};/);
  assert.match(fnOf(statuses, 'function serverDerives('), /return pr > 0 \|\| !!bug \|\| isFix\(name\);/);
  // No answer is not an older dev-api: asked again, and said meanwhile.
  assert.match(fnOf(statuses, 'function serverStatuses('), /if \(!answer\?\.statuses\) \{\s+statusDoc\.failed = true;\s+serverAsked = null;/);
  // Since step C3 the read goes through ui-aggregator-api, with dev-api's route as its fallback.
  assert.match(statuses, /if \(server && statusDoc\.failed\) \{\s+void readWorkspaceStatusDoc\(\)\.then\(takeServer\)/);
});

test('the rail says why and as of when, in a muted line under the stage', () => {
  const statuses = source('workspace-status.ts');
  const rail = source('components/WorkspaceRail.vue');
  const note = fnOf(statuses, 'export function statusNote(');

  assert.match(note, /if \(derived && \(statusDoc\.failed \|\| statusDoc\.error\)\) \{\s+return \{ error: statusDoc\.error \|\| 'dev-api is not answering', asOf: statusDoc\.checkedAt \|\| statusDoc\.at \};/);
  assert.match(note, /if \(status\?\.error\) \{\s+return \{ error: status\.error, asOf: status\.readAt \?/);
  assert.match(rail, /staleLine\(\) \{\s+const \{ error, asOf \} = statusNote\(this\.status\);/);
  assert.match(rail, /v-if="steps\.length && staleLine"\s+class="workspace-rail__stale"\s+data-testid="dev-status-stale"/);
  assert.match(rail, /&__stale \{\s+margin-top: 6px;\s+color: {6}var\(--muted\);/);
});

test('setups: requests, the list and one setup\'s push all go through one versioned store', () => {
  const service = source('workspace-service.ts');

  assert.match(service, /const setups = versionedStore\(\(setup: WorkspaceSetup\) => setup\.name, \{ values: workspaceSetups\.byName \}\);/);
  assert.match(fnOf(service, 'export async function requestWorkspace('), /setups\.take\(answer\.setup\);/);
  assert.match(fnOf(service, 'export function watchSetups('), /setups\.takeAll\(list, \{ full: true \}\);/);
  assert.match(fnOf(service, 'export function watchSetup('), /setups\.take\(value\.setup\);[\s\S]*setups\.forget\(name\);/);
  assert.doesNotMatch(service, /workspaceSetups\.byName\[[^\]]+\] = /, 'nothing writes the store around it');
  assert.doesNotMatch(service, /\?\.rev !== setup\.rev/);
});

test('GitHub items: the watcher takes through a versioned store and tells each watcher once per version', () => {
  const store = source('github-store.ts');
  const watcher = fnOf(store, 'export function watchGithubItem(');

  assert.match(store, /const items = versionedStore\(\(item: GithubItem\) => item\.key, \{ values: githubStore\.items \}\);/);
  assert.match(watcher, /items\.take\(value\);\s+const item = githubStore\.items\[value\.key\];/);
  assert.match(watcher, /const version = item \? `\$\{ item\.gen \}\/\$\{ item\.rev \}` : '';/);
  assert.doesNotMatch(store, /githubStore\.items\[value\.key\] = value/);
});

test('versionedStore is the one helper, and small', () => {
  const text = source('versioned-store.mjs');
  const body = fnOf(text, 'export function versionedStore(');

  assert.ok(body.split('\n').length <= 60, `versionedStore is ${ body.split('\n').length } lines`);
  assert.doesNotMatch(source('dev-api/server.mjs'), /function versionedStore/, 'inlined into dev-api, not copied');
});
