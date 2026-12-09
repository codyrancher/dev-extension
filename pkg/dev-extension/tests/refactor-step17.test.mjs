// Step 17 of the data-model refactor (CO-10, CO-5 in part): what a workspace is for - its kind, its pull
// request, issue or bug, its repository, whether it is leased - is labels on its Installation, stamped when
// dev-api makes it and given once to the ones made before by the lease holder; every reader reads them,
// and the name is read only for what has none. A request for another repository's number gets a workspace
// of its own, and `GET /workspaces/for` answers which workspaces are a piece of work.
//
// `node --test pkg/dev-extension/tests/*.test.mjs`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  IDENTITY_LABELS, IDENTITY_KINDS, IDENTITY_ROLES, identityRepoLabel, identityLeasedName, identityFromName, identityAsked, identityLabels,
  identityFromLabels, identityOf, identityRow, identityIs, identityBackfillLabels, identitySameRepo,
} from '../workspace-identity.mjs';
import {
  setupRequest, resolveName, setupPlace, setupDistinctName, newSetup, setupToConfirm, addConversation, setupSummary, WORKSPACE_NAME,
} from '../dev-api/workspace-setup.mjs';
import { idleStops, IDLE_STOP_MS } from '../dev-api/idle-stop.mjs';
import { renderFingerprint } from '../dev-api/render-bundles.mjs';
import { roleOf } from '../workspace-roles.mjs';
import { isFixWorkspace } from '../stage-derive.mjs';
import { issueStage } from '../issue-stage.mjs';
import { devApiSource, devApiAsSent } from './dev-api-shipped.mjs';
import { step17Share, STEP17_SCATTERED, STEP14_DEV_API } from './step17-share.mjs';
import { step21Share, STEP21_SCATTERED } from './step21-share.mjs';
import { livedevP0bShare, LIVEDEV_P0B_SCATTERED } from './livedev-p0b-share.mjs';
import { livedevP1Share, LIVEDEV_P1_SCATTERED } from './livedev-p1-share.mjs';
import { livedevP3Share, LIVEDEV_P3_SCATTERED } from './livedev-p3-share.mjs';
import { livedevP5aShare, LIVEDEV_P5A_SCATTERED } from './livedev-p5a-share.mjs';
import { livedevP5bShare, LIVEDEV_P5B_SCATTERED } from './livedev-p5b-share.mjs';
import { livedevP5cShare, LIVEDEV_P5C_SCATTERED } from './livedev-p5c-share.mjs';
import { afterP5bShare, AFTER_P5B_SCATTERED, AFTER_P5B_AGGREGATOR } from './after-p5b-share.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const server = read('dev-api/server.mjs');
const DEFAULT = 'rancher/dashboard';
const HARVESTER = 'harvester/harvester-ui-extension';
const WS = 'dev.rancher.io/workspace';
const INSTANCES = '/apis/appsplus.io/v1alpha1/appinstances';
const failure = (status, message) => Object.assign(new Error(message), { status });
const sha = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const quiet = { log: () => {}, error: () => {} };
/** A 37-character name: with `lte-` in front it would be 41, past a workspace name's 40 (CO-10's case). */
const LONG = 'issue-19999-the-sidebar-scrolls-sides';

/** A top-level function of a source, from its head to the brace that closes it at the start of a line. */
function fnOf(text, head) {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } is there`);

  return text.slice(start, text.indexOf('\n}\n', start) + 2);
}

/** From the line that starts with `head` to the end of the top-level function that starts with `last`. */
function spanOf(text, head, last) {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } is there`);

  return text.slice(start, text.indexOf('\n}\n', text.indexOf(last, start)) + 2);
}

/** Code from a source run with `stubs` in scope, answering `names`. */
function built(stubs, code, names) {
  return new Function(...Object.keys(stubs), `${ code }\nreturn { ${ names.join(', ') } };`)(...Object.values(stubs));
}

/** An Installation as the apiserver holds one. */
function installation(name, {
  app = 'lte-workspace', repo = '', labels = {}, annotations = {}, created = '2026-11-01T00:00:00Z', deleting = false, workspace = true,
} = {}) {
  return {
    apiVersion: 'appsplus.io/v1alpha1',
    kind:       'AppInstance',
    metadata:   {
      name,
      uid:               `uid-${ name }`,
      creationTimestamp: created,
      labels:            { ...(workspace ? { [WS]: name, 'dev.rancher.io/app': app, 'dev.rancher.io/cluster': 'local' } : {}), ...labels },
      annotations:       { 'dev.rancher.io/rendered-inputs': `1.a.${ name }`, ...annotations },
      ...(deleting ? { deletionTimestamp: '2026-11-15T00:00:00Z' } : {}),
    },
    spec: {
      app, namespace: `dev-${ name }`, targets: [{ clusterName: 'local' }], values: { hostCluster: 'local', ...(repo ? { repo } : {}) }, provisionCluster: { enabled: false },
    },
  };
}

/** An Installation made since step 17: the labels wsMakeInstallation stamps. */
function labelled(name, { app = 'lte-workspace', repo = DEFAULT, context = null, ...rest } = {}) {
  return installation(name, {
    app, repo: repo === DEFAULT ? '' : repo, ...rest, labels: { ...identityLabels({ name, app, repo, context }), ...(rest.labels || {}) },
  });
}

// ── The labels ─────────────────────────────────────────────────────────────────────────────────────

test('the six labels under dev.rancher.io/: a workspace\'s kind is never a Rancher\'s, and every value fits a label', () => {
  assert.deepEqual(IDENTITY_LABELS, {
    kind: 'dev.rancher.io/kind', pr: 'dev.rancher.io/pr', issue: 'dev.rancher.io/issue', bug: 'dev.rancher.io/bug', repo: 'dev.rancher.io/repo', leased: 'dev.rancher.io/leased',
  });
  assert.deepEqual(IDENTITY_KINDS, ['review', 'fix', 'bug', 'other']);
  assert.ok(!IDENTITY_KINDS.includes('rancher'), 'a Rancher\'s Installation keeps `kind=rancher` to itself');
  assert.deepEqual(IDENTITY_ROLES, {
    review: 'reviewer', fix: 'developer', bug: 'jira', other: 'other',
  });
  // The repository: step 14's document key, lower-cased, readable back at the first `__`.
  assert.equal(identityRepoLabel('rancher/dashboard'), 'rancher__dashboard');
  assert.equal(identityRepoLabel('Rancher/Dashboard'), 'rancher__dashboard', 'GitHub\'s names are case-blind');
  assert.equal(identityRepoLabel(HARVESTER), 'harvester__harvester-ui-extension');
  assert.equal(identityRepoLabel(''), '');
  const value = /^[a-z0-9]([a-z0-9._-]{0,61}[a-z0-9])?$/;
  const long = `${ 'o'.repeat(39) }/${ 'n'.repeat(100) }`;
  const longer = `${ 'o'.repeat(39) }/${ 'n'.repeat(99) }x`;

  for (const repo of [long, longer, 'rancher/dash.', 'rancher/_x_', 'a/b-', `rancher/${ 'x'.repeat(57) }`]) {
    const key = identityRepoLabel(repo);

    assert.match(key, value, `${ repo } -> ${ key }`);
    assert.ok(key.length <= 63, key);
    assert.equal(identityRepoLabel(repo), key, 'the same every time');
  }
  assert.notEqual(identityRepoLabel(long), identityRepoLabel(longer), 'one value per repository, past the cut too');
  // Every value a workspace is stamped with is a valid label value.
  for (const [name, app, repo, context] of [['pr-1', 'lte-workspace', DEFAULT, null], [LONG, 'lte-workspace', long, null], ['sure-12167', 'rancher-dev', HARVESTER, null], ['x', 'lte-workspace', DEFAULT, { bug: 'ABC-9' }]]) {
    for (const [key, v] of Object.entries(identityLabels({
      name, app, repo, context,
    }))) {
      assert.ok(key.startsWith('dev.rancher.io/'), key);
      assert.match(v, /^([A-Za-z0-9]([-A-Za-z0-9_.]{0,61}[A-Za-z0-9])?)?$/, `${ key }=${ v }`);
    }
  }
});

test('a workspace is made with what the request says it is for: its context, else the name it asked for; its repository; whether it is leased', () => {
  assert.deepEqual(identityLabels({ name: 'pr-222', app: 'lte-workspace', repo: DEFAULT }), {
    'dev.rancher.io/kind': 'review', 'dev.rancher.io/pr': '222', 'dev.rancher.io/repo': 'rancher__dashboard', 'dev.rancher.io/leased': 'true',
  });
  // A review of a pull request that closes an issue is a review: the issue is the setup's context.
  assert.deepEqual(identityLabels({
    name: 'pr-9', app: 'lte-workspace', repo: HARVESTER, context: { pr: 9, issue: 4 },
  }), {
    'dev.rancher.io/kind': 'review', 'dev.rancher.io/pr': '9', 'dev.rancher.io/repo': 'harvester__harvester-ui-extension', 'dev.rancher.io/leased': 'true',
  });
  assert.deepEqual(identityLabels({ name: 'issue-18062', app: 'rancher-dev' }), {
    'dev.rancher.io/kind': 'fix', 'dev.rancher.io/issue': '18062', 'dev.rancher.io/repo': 'rancher__dashboard', 'dev.rancher.io/leased': 'false',
  });
  // A bug's key from the context, any project's; from a name, SURE alone (`pr-19711` has a key's shape).
  assert.equal(identityLabels({ name: 'abc-12', context: { bug: 'ABC-12' } })['dev.rancher.io/bug'], 'ABC-12');
  assert.equal(identityLabels({ name: 'sure-12167' })['dev.rancher.io/bug'], 'SURE-12167');
  assert.equal(identityLabels({ name: 'abc-12' })['dev.rancher.io/kind'], 'other');
  // A context with no number is no context: the name says it.
  assert.equal(identityAsked('lte-issue-5', { issue: null, pr: null }).issue, 5);
  assert.equal(identityAsked('lte-pr-5', { bug: 'SURE-9' }).kind, 'bug');
  // setupRequest takes a bug's key in the context, upper-cased, and refuses what is not one.
  assert.deepEqual(setupRequest({ name: 'sure-1', context: { bug: 'sure-1' } }).context, { issue: null, pr: null, bug: 'SURE-1' });
  assert.throws(() => setupRequest({ name: 'x', context: { bug: 'not a key' } }), (e) => e.status === 400);
  // And read back: labels in, the same identity out; anything else is not labelled.
  const labels = identityLabels({ name: 'lte-sure-12', app: 'lte-workspace' });

  assert.deepEqual(identityFromLabels(labels), {
    kind: 'bug', pr: 0, issue: 0, bug: 'SURE-12', leased: true, labelled: true,
  });
  assert.equal(identityFromLabels({ 'dev.rancher.io/kind': 'rancher' }), null, 'a Rancher is no workspace');
  assert.equal(identityFromLabels({ 'dev.rancher.io/kind': 'fix' }), null, 'without `leased` it is not one of these');
});

// ── The old rules, against the labels ──────────────────────────────────────────────────────────────

/*
 * The seven places that read a workspace's numbers out of its name before step 17, copied as they were
 * (CO-10 in proposed-model.md; a.k.a. the `(?:-|$)` rule, the open-ended rule and the `$`-anchored rule),
 * with the nav group's and the stage kind's and the leased prefix's.
 */
const OLD = {
  // stage-derive.mjs workspaceNumbers, artifact-subjects.mjs numbersIn, WorkspaceDetail.vue, workspace-rail.ts.
  anchored: (name) => ({
    pr:    Number(/(?:^|-)pr-(\d+)(?:-|$)/.exec(name)?.[1]) || 0,
    issue: Number(/(?:^|-)issue-(\d+)(?:-|$)/.exec(name)?.[1]) || 0,
    bug:   (/(?:^|-)(sure-\d+)(?:-|$)/.exec(name)?.[1] || '').toUpperCase(),
  }),
  // workspace-setup.mjs nameContext and DevSidebar.vue's search: no trailing anchor.
  open: (name) => ({
    pr:    Number(/(?:^|-)pr-(\d+)/.exec(name)?.[1]) || 0,
    issue: Number(/(?:^|-)issue-(\d+)/.exec(name)?.[1]) || 0,
  }),
  // review-docs.mjs workspacesFor and server.mjs workspaceForJira: anchored at the end.
  ended: (name, n, kind = 'pr') => new RegExp(`(^|-)${ kind }-${ n }$`).test(name),
  // workspace-roles.mjs roleOf, with no role label.
  role: (name) => (/(^|-)pr-\d+(-|$)/.test(name) ? 'reviewer' : /(^|-)sure-\d+(-|$)/.test(name) ? 'jira' : /(^|-)issue-\d+(-|$)/.test(name) ? 'developer' : 'other'),
  // stage-derive.mjs isFixWorkspace(name, role).
  fix: (name, role = '') => {
    const { pr, issue } = OLD.anchored(name);

    return !pr && (issue > 0 || role === 'developer');
  },
  // config/constants.ts isLte.
  leased: (name) => name.startsWith('lte-'),
};

const NAMES = [
  'lte-pr-19838', 'pr-19840', 'lte-issue-14904', 'issue-18062', 'lte-sure-12167', 'sure-123', 'lte-e2e-experiment', 'dependabot-axios',
  'lte-pr-123-v2', 'lte-issue-5-retry', 'pr-12x', 'issue-5x', 'my-pr-9', 'lte-s14-pr-40', 'xpr-9', 'pr-', 'sure-5-pr-6', LONG, 'preview-issue-18062',
];

test('the seven old name rules against the labels: one reading, and every place the old ones disagreed', () => {
  const disagreed = [];

  for (const name of NAMES) {
    const is = identityFromLabels(identityLabels({ name, app: 'lte-workspace' }));
    const anchored = OLD.anchored(name);
    const kindOf = anchored.bug ? 'bug' : anchored.pr ? 'review' : anchored.issue ? 'fix' : 'other';

    // The labels say what the rule most readers followed said, one number for the kind.
    assert.equal(is.kind, kindOf, name);
    assert.equal(is.pr, kindOf === 'review' ? anchored.pr : 0, `${ name }: pr`);
    assert.equal(is.issue, kindOf === 'fix' ? anchored.issue : 0, `${ name }: issue`);
    assert.equal(is.bug, kindOf === 'bug' ? anchored.bug : '', `${ name }: bug`);
    // And where the others said something else, it is written down here.
    const open = OLD.open(name);

    if (open.pr !== anchored.pr || open.issue !== anchored.issue) {
      disagreed.push(`${ name }: open-ended read pr ${ open.pr } issue ${ open.issue }`);
    }
    if (anchored.pr && !OLD.ended(name, anchored.pr)) {
      disagreed.push(`${ name }: \`$\`-anchored found no review of #${ anchored.pr }`);
    }
    if (OLD.role(name) !== IDENTITY_ROLES[is.kind]) {
      disagreed.push(`${ name }: nav group ${ OLD.role(name) }, labels ${ IDENTITY_ROLES[is.kind] }`);
    }
    for (const role of ['', 'developer']) {
      if (OLD.fix(name, role) !== isFixWorkspace(is, role)) {
        disagreed.push(`${ name }: a fix to the old stage rule with role '${ role }'`);
      }
    }
  }
  assert.deepEqual(disagreed.sort(), [
    // The open-ended rule read numbers that are not a whole part of the name.
    'pr-12x: open-ended read pr 12 issue 0',
    'issue-5x: open-ended read pr 0 issue 5',
    // The `$`-anchored rule found no review workspace for a name the stage called a review: CO-10's case.
    'lte-pr-123-v2: `$`-anchored found no review of #123',
    // A name with a bug and a pull request in it: the nav put it under Reviewer, the status tick (which took
    // the bug first) drew a bug's stages. One rule now, the tick's.
    'sure-5-pr-6: nav group reviewer, labels jira',
    // A bug labelled a developer's was a fix to the old rule; the tick took the bug first and never asked.
    'lte-sure-12167: a fix to the old stage rule with role \'developer\'',
    'sure-123: a fix to the old stage rule with role \'developer\'',
  ].sort());
});

test('a 41-character leased name is still leased: made without its prefix, labelled leased, never stopped as idle, given the shared browser', () => {
  assert.equal(LONG.length, 37);
  assert.equal(`lte-${ LONG }`.length, 41);
  // dev-api makes it without the prefix, and the page names it the same way now (one rule).
  assert.equal(resolveName(LONG, 'lte-workspace', new Set()), LONG);
  assert.equal(identityLeasedName(LONG, 'lte-workspace'), LONG);
  assert.equal(identityLeasedName('issue-5', 'lte-workspace'), 'lte-issue-5');
  assert.equal(identityLeasedName('issue-5', 'rancher-dev'), 'issue-5');
  assert.match(read('components/CreateWorkspaceModal.vue'), /finalName\(\) \{\n\s+return identityLeasedName\(this\.name, this\.app\);/);
  assert.match(fnOf(read('dev-api/workspace-setup.mjs'), 'export function resolveName('), /return names\.has\(asked\) \? asked : identityLeasedName\(asked, app\);/);
  // Its name says nothing of leasing; its labels do.
  const inst = labelled(LONG);

  assert.equal(OLD.leased(LONG), false, 'the old reading: from before leasing');
  assert.equal(inst.metadata.labels['dev.rancher.io/leased'], 'true');
  assert.deepEqual(identityOf(inst), {
    kind: 'fix', pr: 0, issue: 19999, bug: '', leased: true, labelled: true,
  });
  // Unlabelled, its App still says so (and since step 21 it is `other`, not its name's fix); a bare name cannot.
  assert.equal(identityOf(installation(LONG)).leased, true);
  assert.equal(identityOf(installation(LONG)).kind, 'other');
  assert.equal(identityOf({ name: LONG }).leased, false);
  // The idle stop: its row carries the identity, so it is never a candidate however long it sits idle.
  const row = {
    name: LONG, state: 'running', replicas: 1, cluster: 'local', identity: identityRow(identityOf(inst)),
  };
  const clocks = () => ({ since: new Map(), viewed: new Map(), stopping: new Set() });
  const leasedClocks = clocks();
  const oldClocks = clocks();

  for (const now of [0, IDLE_STOP_MS + 1]) {
    assert.deepEqual(idleStops([row], {}, { now, ...leasedClocks }), []);
  }
  assert.deepEqual(idleStops([{ ...row, identity: undefined }], {}, { now: 0, ...oldClocks }), []);
  assert.deepEqual(idleStops([{ ...row, identity: undefined }], {}, { now: IDLE_STOP_MS + 1, ...oldClocks }), [LONG], 'read by its name, as before: stopped');
  // The rail's leased, the workspace page's presence, the prepare's browser, the idle tick's shortcut.
  assert.match(read('components/WorkspaceRail.vue'), /leased\(\) \{\n\s+return identityOf\(this\.workspace \|\| \{\}\)\.leased;/);
  assert.match(read('pages/WorkspaceDetail.vue'), /return !!this\.workspace && !identityOf\(this\.workspace\)\.leased;/);
  assert.match(fnOf(server, 'async function wsPrepare('), /browserCdp: identity\.leased \? `\$\{ await cdpBase\(\) \}` : 'http:\/\/localhost:9222',/);
  assert.match(fnOf(server, 'async function idleStopTick() {'), /if \(!workspaces\.some\(\(w\) => !identityOf\(w\)\.leased\)\) \{/);
  assert.doesNotMatch(read('config/constants.ts'), /export function lteName/);
});

// ── Another repository's number ────────────────────────────────────────────────────────────────────

/** Workspaces as setupPlace weighs them. */
const place = (name, repo, extra = {}) => ({
  name, repo, identity: identityOf(labelled(name, { repo, ...extra })), createdAt: extra.created || '2026-11-01T00:00:00Z',
});

test('repo B #222 while repo A\'s lte-pr-222 exists: a name of its own, found again by its labels next time; never A\'s workspace', () => {
  const asked = (body) => setupRequest({ name: 'pr-222', ...body });
  const a = place('lte-pr-222', DEFAULT, { context: { pr: 222 } });
  let workspaces = [a];
  const names = () => new Set(workspaces.map((w) => w.name));
  const go = (body) => setupPlace(asked(body), resolveName(asked(body).name, 'lte-workspace', names()), workspaces, names(), DEFAULT);

  // Repository A's own request: its workspace, as before.
  assert.deepEqual(go({ repo: DEFAULT, context: { pr: 222 } }), { name: 'lte-pr-222', why: 'asked' });
  assert.deepEqual(go({}), { name: 'lte-pr-222', why: 'asked' }, 'no repository named: as before');
  // B's: never A's.
  const b = go({ repo: HARVESTER, context: { pr: 222 } });

  assert.deepEqual(b, { name: 'lte-pr-222-harvester-ui-extension', why: 'distinct' });
  assert.ok(b.name.length <= 40 && WORKSPACE_NAME.test(b.name));
  // Made with B's labels (wsMakeInstallation, below), it is B's next time, by them.
  workspaces = [a, place(b.name, HARVESTER, { context: { pr: 222 } })];
  assert.deepEqual(go({ repo: HARVESTER, context: { pr: 222 } }), { name: b.name, why: 'found' });
  assert.deepEqual(go({ repo: 'Harvester/Harvester-UI-Extension' }), { name: b.name, why: 'found' }, 'case-blind');
  assert.deepEqual(go({ repo: DEFAULT }), { name: 'lte-pr-222', why: 'asked' }, 'and A\'s is still A\'s');
  // Asked for by its own name it is itself.
  assert.deepEqual(setupPlace(setupRequest({ name: b.name, repo: HARVESTER }), b.name, workspaces, names(), DEFAULT), { name: b.name, why: 'asked' });
});

test('a 409 where no workspace of its own can be made: `create: false`, or a workspace that is no pull request\'s or issue\'s; a bug\'s key is one anywhere', () => {
  const a = place('lte-pr-222', DEFAULT, { context: { pr: 222 } });
  const names = new Set(['lte-pr-222', 'lte-scratch', 'lte-sure-5']);
  const workspaces = [a, place('lte-scratch', DEFAULT), place('lte-sure-5', DEFAULT)];
  const run = (body) => {
    const asked = setupRequest(body);

    return setupPlace(asked, resolveName(asked.name, 'lte-workspace', names), workspaces, names, DEFAULT);
  };

  assert.throws(() => run({
    name: 'pr-222', repo: HARVESTER, create: false, context: { pr: 222 },
  }), (e) => e.status === 409 && e.message.includes(`lte-pr-222 is a workspace of ${ DEFAULT }, not ${ HARVESTER }`) && /Nothing was made or sent/.test(e.message));
  assert.throws(() => run({ name: 'scratch', repo: HARVESTER }), (e) => e.status === 409 && /name one of its own/.test(e.message));
  assert.deepEqual(run({ name: 'sure-5', repo: HARVESTER }), { name: 'lte-sure-5', why: 'asked' }, 'a bug\'s workspace whatever the repository');
  assert.deepEqual(run({ name: 'scratch' }), { name: 'lte-scratch', why: 'asked' });
  // A tree whose checkout does not say its repository is not a mismatch.
  assert.deepEqual(setupPlace(setupRequest({ name: 'pr-7', repo: HARVESTER }), 'lte-pr-7', [{ name: 'lte-pr-7', repo: '', identity: identityOf({ name: 'lte-pr-7' }) }], new Set(['lte-pr-7']), DEFAULT), { name: 'lte-pr-7', why: 'asked' });
  // Work with no workspace by its name, but one by its labels under another: that one.
  assert.deepEqual(run({ name: 'issue-19999', context: { issue: 19999 } }), { name: 'lte-issue-19999', why: 'asked' });
  const long = [place(LONG, DEFAULT)];

  assert.deepEqual(setupPlace(setupRequest({ name: 'issue-19999' }), 'lte-issue-19999', long, new Set([LONG]), DEFAULT), { name: LONG, why: 'found' });
});

test('a name of its own fits, is a workspace name, is nobody else\'s, and has the repository in it while there is room', () => {
  assert.equal(setupDistinctName('lte-pr-222', 'rancher/virtual-clusters-ui', new Set()), 'lte-pr-222-virtual-clusters-ui');
  assert.equal(setupDistinctName('lte-pr-222', 'rancher/virtual-clusters-ui', new Set(['lte-pr-222-virtual-clusters-ui'])), 'lte-pr-222-rancher-virtual-clusters-ui');
  const both = new Set(['lte-pr-222-virtual-clusters-ui', 'lte-pr-222-rancher-virtual-clusters-ui']);
  const hashed = setupDistinctName('lte-pr-222', 'rancher/virtual-clusters-ui', both);

  assert.match(hashed, /^lte-pr-222-[0-9a-f]{6}$/);
  const full = setupDistinctName(`lte-pr-1-${ 'x'.repeat(31) }`, 'o/r', new Set());

  assert.ok(full.length <= 40 && WORKSPACE_NAME.test(full), full);
  for (const repo of ['a/b', 'some-org/a.b_c', 'o/--x--']) {
    const n = setupDistinctName('lte-pr-3', repo, new Set());

    assert.ok(n.length <= 40 && WORKSPACE_NAME.test(n), n);
  }
});

/**
 * workspaceRequest, wsMakeInstallation and what they use, from server.mjs, over an in-memory set of
 * Installations; the setup, the conversation and the review run are stubs that record.
 */
function requests(initial = []) {
  const store = new Map(initial.map((i) => [i.metadata.name, i]));
  const writes = [];
  const stubs = {
    setupRequest,
    resolveName,
    setupPlace,
    newSetup,
    setupToConfirm,
    addConversation,
    setupSummary,
    identityOf,
    identityLabels,
    LABEL_WORKSPACE:         WS,
    LABEL_APP:               'dev.rancher.io/app',
    LABEL_CLUSTER:           'dev.rancher.io/cluster',
    LABEL_ROLE:              'dev.rancher.io/role',
    CREDENTIAL_HELPER_LABEL: 'dev.rancher.io/git-credentials',
    CREDENTIAL_HELPER_VALUE: 'helper',
    // Live dev, Phase 0b: the helper laid out before the Installation (tests/livedev-phase0b.test.mjs).
    credentialEarlyWanted:   () => true,
    wsCredentialsEarly:      async() => 'laid',
    removeInside:            async() => true,
    housekeepingDeps:        {},
    WORKSPACES_ROOT:         '/dev-workspaces',
    CLEANUP_FINALIZER:       'appsplus.io/cleanup',
    PREVIEW_APP:             'dashboard-preview',
    LTE_APP:                 'lte-workspace',
    DEFAULT_REPO:            DEFAULT,
    INSTANCES,
    console:                 quiet,
    failure,
    wsOnceRead:              () => ({}),
    wsOnceWrite:             () => {},
    installations:           async() => ({ items: [...store.values()] }),
    workspaceDirs:           () => [],
    treeRepo:                () => '',
    wsLocked:                (key, fn) => fn(),
    wsSetupLoad:             () => {},
    wsDeletingNames:         () => new Set(),
    wsSetup:                 { records: new Map() },
    wsSetupSave:             (record) => writes.push(['setup', record.name]),
    wsSetupKick:             () => {},
    workspaceMoved:          () => {},
    workspaceRole:           async() => {},
    callerWriteName:         () => '',
    ownerOfCaller:           async() => 'mona',
    secretOwnerOf:           async() => 'mona',
    apps:                    async() => [{ id: 'lte-workspace' }, { id: 'rancher-dev' }],
    templatePrompt:          async(template, o) => `${ template } ${ o.repo }#${ o.pr || o.issue }`,
    wsConversation:          async(name, message) => ({
      id: `p-${ name }-1`, title: message.title || '', delivery: 'queued', queued: message.prompt,
    }),
    readReview:              async() => null,
    writeReview:             async(repo, pr, file, value) => writes.push(['run', repo, pr, value.project]),
    rememberReviewWorkspace: () => {},
    wsSetupSettled:          async() => null,
    requestNote:             () => '',
    k8s:                     async(url, init = {}) => {
      const name = decodeURIComponent(url.slice(INSTANCES.length + 1));

      writes.push([init.method || 'GET', name]);
      if (!store.has(name)) {
        throw failure(404, `${ name } not found`);
      }

      return store.get(name);
    },
    create: async(url, body) => {
      writes.push(['POST', body.metadata.name]);
      store.set(body.metadata.name, { ...body, metadata: { ...body.metadata, uid: `uid-${ body.metadata.name }`, creationTimestamp: new Date().toISOString() } });
    },
  };
  const code = [
    fnOf(server, 'function workspacePlaces('),
    fnOf(server, 'function identityContext('),
    fnOf(server, 'function ownWorkspaces('),
    fnOf(server, 'async function wsMakeInstallation('),
    fnOf(server, 'async function workspaceRequest('),
  ].join('\n');

  return { ...built(stubs, code, ['workspaceRequest', 'wsMakeInstallation']), store, writes };
}

test('workspaceRequest run for real: B #222 is made under its own name with B\'s labels and template, A\'s is never touched, and asked again it is found', async() => {
  const a = labelled('lte-pr-222', { context: { pr: 222 } });
  const before = JSON.stringify(a);
  const r = requests([a]);
  const review = (repo, extra = {}) => ({
    name: 'pr-222', repo, context: { pr: 222 }, message: { title: 'Review #222', template: 'review', pr: 222 }, ...extra,
  });

  // Before B has one, B's request that may not make it is a 409 and nothing is written.
  await assert.rejects(r.workspaceRequest({ ...review(HARVESTER), create: false }), (e) => e.status === 409);
  assert.deepEqual(r.writes, []);
  const made = await r.workspaceRequest(review(HARVESTER));

  assert.equal(made.name, 'lte-pr-222-harvester-ui-extension');
  assert.equal(made.created, true);
  assert.equal(made.repo, HARVESTER);
  const b = r.store.get(made.name);

  assert.deepEqual(Object.fromEntries(Object.entries(b.metadata.labels).filter(([k]) => Object.values(IDENTITY_LABELS).includes(k))), {
    'dev.rancher.io/kind': 'review', 'dev.rancher.io/pr': '222', 'dev.rancher.io/repo': 'harvester__harvester-ui-extension', 'dev.rancher.io/leased': 'true',
  });
  assert.equal(b.spec.values.repo, HARVESTER);
  assert.ok(r.writes.some((w) => w[0] === 'run' && w[1] === HARVESTER && w[3] === made.name), 'the review run is B\'s, in B\'s workspace');
  assert.equal(JSON.stringify(r.store.get('lte-pr-222')), before, 'A\'s Installation as it was');
  assert.ok(!r.writes.some((w) => w[1] === 'lte-pr-222' && w[0] !== 'GET'), 'nothing written to A\'s');
  // Asked again, B's is found by its labels: nothing made.
  const again = await r.workspaceRequest(review(HARVESTER, { message: null }));

  assert.equal(again.name, made.name);
  assert.equal(again.created, false);
  // A's own request is A's workspace.
  const own = await r.workspaceRequest(review(DEFAULT, { message: null }));

  assert.equal(own.name, 'lte-pr-222');
  assert.equal(own.created, false);
  assert.equal(r.store.size, 2);
});

test('wsMakeInstallation stamps the six labels with the rest, from the asked name and context, not from a name of its own', async() => {
  const r = requests();
  const make = (name, asked) => r.wsMakeInstallation(name, { app: 'lte-workspace', ...asked }, 'mona', []);
  const labels = async(name, asked) => {
    const inst = await make(name, asked);

    return Object.fromEntries(Object.entries(inst.metadata.labels).filter(([k]) => Object.values(IDENTITY_LABELS).includes(k)));
  };

  assert.deepEqual(await labels('lte-issue-9-pr-3-tools', { name: 'issue-9', repo: 'o/issue-9-pr-3-tools' }), {
    'dev.rancher.io/kind': 'fix', 'dev.rancher.io/issue': '9', 'dev.rancher.io/repo': 'o__issue-9-pr-3-tools', 'dev.rancher.io/leased': 'true',
  }, 'the asked name, not the made one, whose repository part reads as another number');
  assert.deepEqual(await labels('lte-sure-12', { name: 'sure-12', context: { bug: 'SURE-12' } }), {
    'dev.rancher.io/kind': 'bug', 'dev.rancher.io/bug': 'SURE-12', 'dev.rancher.io/repo': 'rancher__dashboard', 'dev.rancher.io/leased': 'true',
  });
  assert.deepEqual(await labels('issue-4', { name: 'issue-4', app: 'rancher-dev' }), {
    'dev.rancher.io/kind': 'fix', 'dev.rancher.io/issue': '4', 'dev.rancher.io/repo': 'rancher__dashboard', 'dev.rancher.io/leased': 'false',
  });
  const inst = r.store.get('issue-4');

  assert.deepEqual(Object.keys(inst.metadata.labels).filter((k) => !Object.values(IDENTITY_LABELS).includes(k)).sort(), [
    'dev.rancher.io/app', 'dev.rancher.io/cluster', 'dev.rancher.io/git-credentials', 'dev.rancher.io/owner', WS,
  ], 'the labels it always had, all still there');
});

// ── The backfill ───────────────────────────────────────────────────────────────────────────────────

/** The Installations the cluster held on 2026-11-15, by kind: what the backfill is run over here. */
function cluster() {
  return [
    installation('color', { app: 'rancher-single', workspace: false, labels: { 'dev.rancher.io/kind': 'rancher' } }),
    installation('alpha', { app: 'rancher-single', workspace: false, labels: { 'dev.rancher.io/kind': 'rancher' } }),
    installation('issue-18062', { app: 'rancher-dev' }),
    installation('lte-e2e-experiment', { labels: { 'dev.rancher.io/role': 'developer' } }),
    installation('lte-issue-14904'),
    installation('lte-pr-1253', { repo: HARVESTER }),
    installation('lte-pr-19', { repo: 'rancher/longhorn-ui-extension' }),
    installation('lte-pr-19838'),
    installation(LONG),
    installation('lte-sure-12167'),
    installation('preview-issue-18062', { app: 'dashboard-preview', repo: DEFAULT, labels: { 'dev.rancher.io/cluster': 'c-m-abc12345' } }),
    installation('rancher-master', { app: 'rancher-master', workspace: false }),
    installation('share-issue-19351-colors', { app: 'rancher-share', workspace: false, labels: { 'dev.rancher.io/share-of': 'issue-19351' } }),
    installation('lte-pr-7-gone', { deleting: true }),
    labelled('lte-pr-40', { context: { pr: 40 } }),
    // Half labelled by hand: what it has is kept, what it lacks is added.
    installation('lte-issue-3', { labels: { 'dev.rancher.io/kind': 'fix', 'dev.rancher.io/issue': '3' } }),
  ];
}

/** identityBackfill from server.mjs over `items`, with a disk in a temporary directory and a PATCH that applies itself. */
function backfill(items, { holder = true, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'step17-')), fail = () => false } = {}) {
  const patches = [];
  const logs = [];
  const it = { holder, current: true };
  const stubs = {
    auto:                   { get holder() { return it.holder; } },
    kube:                   { list: (kind) => (kind === 'instances' && it.current ? items : null) },
    autoPath:               (...parts) => path.join(dir, ...parts),
    autoReadJson:           (file, fallback) => {
      try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch {
        return fallback;
      }
    },
    autoWriteJson:          (file, value) => fs.writeFileSync(file, JSON.stringify(value)),
    identityBackfillLabels,
    LABEL_WORKSPACE:        WS,
    PREVIEW_APP:            'dashboard-preview',
    DEFAULT_REPO:           DEFAULT,
    INSTANCES,
    AUTO_HOST:              'dev-api-a',
    console:                { log: (line) => logs.push(line), error: (...a) => logs.push(a.join(' ')) },
    setTimeout:             () => 0,
    k8s:                    async(url, init) => {
      const name = decodeURIComponent(url.slice(INSTANCES.length + 1));
      const body = JSON.parse(init.body);

      patches.push({ name, method: init.method, body });
      if (fail(name)) {
        throw failure(500, 'the apiserver said no');
      }
      const inst = items.find((i) => i.metadata.name === name);

      // A JSON merge patch: each label in the body set, nothing else touched.
      Object.assign(inst.metadata.labels, body.metadata.labels);

      return inst;
    },
  };
  const code = spanOf(server, 'const IDENTITY_BACKFILL_VERSION = ', 'function identityBackfillReport(');

  return {
    ...built(stubs, code, ['identityBackfill', 'identityBackfillReport', 'identityBackfillState']), patches, logs, it, dir,
  };
}

/** What may not move: every Installation's spec, annotations and the labels it had, and its render fingerprint. */
function fixed(items) {
  const app = { metadata: { name: 'lte-workspace' }, spec: { templates: ['x'], values: { repo: DEFAULT } } };

  return Object.fromEntries(items.map((i) => [i.metadata.name, {
    spec: sha(i.spec), annotations: sha(i.metadata.annotations), fingerprint: renderFingerprint(app, i), labels: { ...i.metadata.labels },
  }]));
}

test('the backfill: a merge patch of missing labels on each workspace Installation, nothing else; spec, fingerprint and every label it had unchanged', async() => {
  const items = cluster();
  const was = fixed(items);
  const b = backfill(items);
  const record = await b.identityBackfill();

  // Exactly the workspaces that lacked a label: not the Ranchers, rancher-master, the share, the preview,
  // the one being removed, or the one already labelled.
  assert.deepEqual(b.patches.map((p) => p.name).sort(), ['issue-18062', 'lte-e2e-experiment', 'lte-issue-14904', 'lte-issue-3', 'lte-pr-1253', 'lte-pr-19', 'lte-pr-19838', 'lte-sure-12167', LONG].sort());
  for (const p of b.patches) {
    assert.equal(p.method, 'PATCH');
    assert.deepEqual(Object.keys(p.body), ['metadata'], `${ p.name }: the body is metadata alone`);
    assert.deepEqual(Object.keys(p.body.metadata), ['labels'], `${ p.name }: and only its labels`);
    for (const key of Object.keys(p.body.metadata.labels)) {
      assert.ok(Object.values(IDENTITY_LABELS).includes(key), `${ p.name }: ${ key } is an identity label`);
      assert.ok(!(key in was[p.name].labels), `${ p.name }: ${ key } was not there`);
    }
  }
  const now = fixed(items);

  for (const [name, then] of Object.entries(was)) {
    assert.equal(now[name].spec, then.spec, `${ name }: spec`);
    assert.equal(now[name].annotations, then.annotations, `${ name }: annotations`);
    assert.equal(now[name].fingerprint, then.fingerprint, `${ name }: the render fingerprint, so the render check renders nothing`);
    for (const [key, value] of Object.entries(then.labels)) {
      assert.equal(now[name].labels[key], value, `${ name }: ${ key } kept`);
    }
  }
  // What they say now is what their names and specs said.
  const by = (name) => identityOf(items.find((i) => i.metadata.name === name));

  assert.deepEqual(by('lte-pr-1253'), {
    kind: 'review', pr: 1253, issue: 0, bug: '', leased: true, labelled: true,
  });
  assert.equal(items.find((i) => i.metadata.name === 'lte-pr-1253').metadata.labels['dev.rancher.io/repo'], 'harvester__harvester-ui-extension');
  assert.equal(by('issue-18062').leased, false);
  assert.equal(by(LONG).leased, true);
  assert.equal(by('lte-e2e-experiment').kind, 'other');
  assert.equal(by('lte-sure-12167').bug, 'SURE-12167');
  assert.deepEqual(b.patches.find((p) => p.name === 'lte-issue-3').body.metadata.labels, { 'dev.rancher.io/repo': 'rancher__dashboard', 'dev.rancher.io/leased': 'true' }, 'only what it lacked');
  for (const name of ['color', 'alpha', 'rancher-master', 'share-issue-19351-colors', 'preview-issue-18062', 'lte-pr-7-gone']) {
    assert.deepEqual(now[name].labels, was[name].labels, `${ name } untouched`);
  }
  // Recorded and said, with counts.
  assert.deepEqual(record.counts, {
    workspaces: 10, labelled: 9, already: 1, failed: 0, removing: 1, previews: 1,
  });
  assert.equal(record.done, true);
  assert.equal(record.by, 'dev-api-a');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(b.dir, 'identity-labels.json'), 'utf8')), record);
  assert.deepEqual(b.logs, ['[dev-api] identity labels: 9 of 10 workspace Installations labelled, 1 already were, 0 failed (1 previews and 1 being removed left alone); recorded, not run again']);
  assert.deepEqual(b.identityBackfillReport(), record);
});

test('the backfill runs once: not again in the process, not in the next one, idempotent without its record, again only for what failed; the holder\'s alone', async() => {
  const items = cluster();
  const first = backfill(items);

  await first.identityBackfill();
  const n = first.patches.length;

  assert.ok(n > 0);
  await first.identityBackfill();
  assert.equal(first.patches.length, n, 'not again in this process');
  // The next holder, or this one restarted: the record on the disk says it ran.
  const next = backfill(items, { dir: first.dir });

  assert.equal((await next.identityBackfill()).done, true);
  assert.equal(next.patches.length, 0);
  // Without the record it is run, and finds nothing to do.
  fs.rmSync(path.join(first.dir, 'identity-labels.json'));
  const bare = backfill(items, { dir: first.dir });
  const again = await bare.identityBackfill();

  assert.equal(bare.patches.length, 0, 'idempotent');
  assert.deepEqual({ labelled: again.counts.labelled, already: again.counts.already, done: again.done }, { labelled: 0, already: 10, done: true });
  // A patch that fails: not recorded as done, and the next run patches that one alone.
  const fresh = cluster();
  let down = true;
  const flaky = backfill(fresh, { fail: (name) => down && name === 'lte-pr-19' });
  const partial = await flaky.identityBackfill();

  assert.equal(partial.done, false);
  assert.deepEqual(partial.failed.map((f) => f.name), ['lte-pr-19']);
  assert.match(flaky.logs.at(-1), /1 failed .*tried again in a minute$/);
  down = false;
  flaky.patches.length = 0;
  const done = await flaky.identityBackfill();

  assert.deepEqual(flaky.patches.map((p) => p.name), ['lte-pr-19']);
  assert.equal(done.done, true);
  // Not the holder, or no current copy of the Installations: nothing read, nothing written.
  const other = backfill(cluster(), { holder: false });

  assert.equal(await other.identityBackfill(), null);
  assert.equal(other.patches.length, 0);
  const blind = backfill(cluster());

  blind.it.current = false;
  assert.equal(await blind.identityBackfill(), null);
  assert.equal(blind.patches.length, 0);
});

test('the backfill moves no render, no status and no Bundle: the fingerprint, render-core and the status tick\'s watch read no label', () => {
  // The fingerprint is the renderer's version, the App's name and spec, the Installation's name and spec.
  assert.match(read('dev-api/render-bundles.mjs'), /const instancePart = renderCanonical\(\{ name: instance\?\.metadata\?\.name \|\| '', spec: instance\?\.spec \|\| \{\} \}\);/);
  const app = { metadata: { name: 'a' }, spec: { values: {} } };
  const inst = installation('lte-pr-1');

  assert.equal(renderFingerprint(app, inst), renderFingerprint(app, { ...inst, metadata: { ...inst.metadata, labels: { ...inst.metadata.labels, ...identityLabels({ name: 'lte-pr-1', app: 'lte-workspace' }) } } }));
  // The check renders only an Installation whose stamp is not its fingerprint. Since multi-user P1.7 that takes the
  // metadata of the values Secret an Installation names (its uid and version), which a label does not move either.
  assert.match(server, /const fp = renderFingerprint\(app, instance, await renderValuesMeta\(instance\)\);\n\n\s+if \(instance\.metadata\?\.annotations\?\.\[RENDERED_INPUTS\] === fp\) \{\n\s+continue;/);
  // render-core reads an Installation's spec and its name: never a label.
  assert.doesNotMatch(read('render-core.mjs'), /labels/);
  // What an Installation event moves a status for: role, repository, uid, deletion.
  assert.match(fnOf(server, 'function instanceIdentity('), /return \[labels\[LABEL_ROLE\] \|\| '', String\(inst\?\.spec\?\.values\?\.repo \|\| ''\), inst\?\.metadata\?\.uid \|\| '', inst\?\.metadata\?\.deletionTimestamp \? 'removing' : ''\]\.join\('\|'\);/);
  // The patch itself: labels in the body, nothing else; JSON merge patch, the content type k8s() sends a PATCH with.
  assert.match(fnOf(server, 'async function identityBackfill('), /await k8s\(`\$\{ INSTANCES \}\/\$\{ encodeURIComponent\(name\) \}`, \{ method: 'PATCH', body: JSON\.stringify\(\{ metadata: \{ labels: add \} \}\) \}\);/);
  assert.match(fnOf(server, 'async function k8s(path, init = {}) {'), /'content-type': init\.method === 'PATCH' \? 'application\/merge-patch\+json' : 'application\/json',/);
  // On the holder, on its own clock, first a little after the lease; its record on /system/calls.
  assert.match(server.slice(server.indexOf('server.listen(PORT')), /setTimeout\(identityBackfillClock, 15_000\);/);
  assert.match(server, /reviewAliases: reviewAliasReport\(\), identity: identityBackfillReport\(\)(, guard: routeGuard\.report\(\))? \};/);
  assert.match(fnOf(server, 'function identityBackfillClock() {'), /if \(!identityBackfillState\.done\) \{\n\s+setTimeout\(identityBackfillClock, IDENTITY_BACKFILL_EVERY_MS\);/);
});

// ── The readers ────────────────────────────────────────────────────────────────────────────────────

/** The workspaces with what each is for, and GET /workspaces/for, from server.mjs over an informer's copy and a disk. */
function lookups(items, dirs = [], repos = {}) {
  const it = { items };
  const stubs = {
    kube:            { list: (kind) => (kind === 'instances' ? it.items : null) },
    LABEL_WORKSPACE: WS,
    PREVIEW_APP:     'dashboard-preview',
    DEFAULT_REPO:    DEFAULT,
    REPO_NAME:       /^[\w.-]+\/[\w.-]+$/,
    identityOf,
    identityIs,
    identityRow,
    failure,
    workspaceDirs:   () => dirs,
    treeRepo:        (name) => repos[name] || '',
  };
  const code = spanOf(server, 'function workspacePlaces(', 'function workspacesForAnswer(');

  return built(stubs, code, ['workspacePlaces', 'workspaceIdentities', 'workspaceIdentity', 'workspacesWith', 'workspacesForAnswer']);
}

test('GET /workspaces/for: the workspaces that are the work, by their labels, newest first; the repository\'s own; a bug\'s anywhere; a tree by its name', () => {
  const items = [
    labelled('lte-pr-222', { context: { pr: 222 }, created: '2026-11-01T00:00:00Z' }),
    labelled('lte-pr-222-harvester-ui-extension', { repo: HARVESTER, context: { pr: 222 }, created: '2026-11-15T00:00:00Z' }),
    labelled(LONG, { created: '2026-11-02T00:00:00Z' }),
    labelled('lte-sure-12', { repo: HARVESTER, context: { bug: 'SURE-12' } }),
    installation('preview-issue-19999', { app: 'dashboard-preview', repo: DEFAULT }),
    installation('lte-pr-5'),
  ];
  const l = lookups(items, ['old-pr-9', 'lte-pr-222'], { 'old-pr-9': HARVESTER });
  const ask = (query) => l.workspacesForAnswer(new URL(`http://x/workspaces/for?${ query }`));

  assert.deepEqual(ask('repo=rancher/dashboard&pr=222'), {
    repo: DEFAULT,
    pr:   222,
    issue: 0,
    bug:   '',
    workspaces: [{
      name: 'lte-pr-222', repo: DEFAULT, createdAt: '2026-11-01T00:00:00Z', kind: 'review', pr: 222, leased: true,
    }],
  });
  assert.deepEqual(ask(`repo=${ HARVESTER }&pr=222`).workspaces.map((w) => w.name), ['lte-pr-222-harvester-ui-extension']);
  assert.deepEqual(ask('pr=222').workspaces.map((w) => w.name), ['lte-pr-222'], 'rancher/dashboard when no repository is named');
  // A leased fix whose name had no room for `lte-`: found by its labels (a name guess, `lte-issue-19999`, missed it);
  // the preview named for it is no piece of work.
  assert.deepEqual(ask('issue=19999').workspaces, [{
    name: LONG, repo: DEFAULT, createdAt: '2026-11-02T00:00:00Z', kind: 'fix', issue: 19999, leased: true,
  }]);
  assert.deepEqual(ask('bug=sure-12').workspaces.map((w) => w.name), ['lte-sure-12'], 'a Jira key is one anywhere');
  assert.deepEqual(ask('bug=SURE-12&repo=rancher/dashboard').workspaces, [], 'unless a repository is named');
  // A tree with no Installation, by its name. An Installation with no labels was read by its name too
  // (TRANSITIONAL) until step 21, which made it `other`: it is no review of #5 to this route.
  assert.deepEqual(ask('pr=5').workspaces, []);
  assert.deepEqual(ask(`repo=${ HARVESTER }&pr=9`).workspaces.map((w) => [w.name, w.labelled]), [['old-pr-9', false]]);
  assert.deepEqual(ask('pr=404').workspaces, [], 'no workspace is an answer');
  for (const bad of ['', 'pr=1&issue=2', 'repo=nope&pr=1', 'pr=abc']) {
    assert.throws(() => ask(bad), (e) => e.status === 400, bad);
  }
  // The route, before any route that could take `for` for a workspace's name, and its spec.
  const route = server.indexOf("['GET', /^\\/workspaces\\/for$/, async(m, url) => workspacesForAnswer(url), 'p'],");

  assert.ok(route > 0 && route < server.indexOf("['POST', /^\\/workspaces$/,"));
  const spec = server.slice(server.indexOf("'/workspaces/for': {"), server.indexOf("'/workspaces/setup': {"));

  assert.match(spec, /operationId: 'workspacesFor'/);
  for (const word of ['dev.rancher.io/kind', 'leased', 'repo', 'pr', 'issue', 'bug', 'labelled: false']) {
    assert.ok(spec.includes(word), `the spec says ${ word }`);
  }
  // A read: nothing forwards it to the lease holder, and the aggregator is not asked to pass it.
  assert.doesNotMatch(read('ui-aggregator-api/dev-api-writes.mjs'), /workspaces\/for/);
});

test('dev-api reads the labels where it read names: the status tick, the registrar, the prepare, the review documents, Jira, housekeeping', () => {
  const items = [labelled(LONG), labelled('lte-pr-40', { context: { pr: 40 } }), installation('lte-pr-41'), labelled('lte-x', { context: { bug: 'SURE-3' } })];
  const l = lookups(items, ['tree-issue-8']);

  assert.deepEqual(l.workspaceIdentity(LONG), {
    kind: 'fix', pr: 0, issue: 19999, bug: '', leased: true, labelled: true,
  });
  assert.equal(l.workspaceIdentity('tree-issue-8').issue, 8, 'a tree by its name');
  assert.equal(l.workspaceIdentity('nowhere-pr-3').pr, 3, 'and anything unknown by its name');
  assert.deepEqual(l.workspacesWith({ bug: 'SURE-3' }).map((w) => w.name), ['lte-x'], 'Jira\'s workspace by its label, not `sure-<n>$`');
  // The readers, each asking identityOf or a lookup by the labels.
  assert.match(fnOf(server, 'async function workspacesForStatus() {'), /gen: String\(inst\.metadata\?\.uid \|\| ''\), identity: identityOf\(inst\),/);
  assert.match(fnOf(server, 'async function githubWanted() {'), /const n = identityOf\(w\);/);
  assert.match(fnOf(server, 'function deriveWorkspaceStatus('), /const is = identityOf\(w\);\n\s+const \{ pr: named, issue, bug \} = is;/);
  assert.match(fnOf(server, 'function deriveWorkspaceStatus('), /const isFix = isFixWorkspace\(is, w\.role\);/);
  assert.match(fnOf(server, 'function workspaceWork('), /const \{ pr: named \} = identityOf\(w\);/);
  assert.match(fnOf(server, 'async function readWorkspaceGithub('), /const \{ pr, issue \} = identityOf\(w\);/);
  assert.match(fnOf(server, 'function workspacesAbout('), /const n = identityOf\(\{ name, identity: i\.identity \}\);/);
  assert.match(fnOf(server, 'function workspaceItems() {'), /const n = identityOf\(\{ name, identity: i\.identity \}\);/);
  assert.match(server, /i\.identity = identityRow\(is\);/);
  assert.match(fnOf(server, 'async function reconcileRegistrar(instances) {'), /ws\.identity = identityRow\(inst\?\.spec\?\.app === PREVIEW_APP \? \{\n\s+kind: 'other', leased: false, labelled: true,\n\s+\} : identityOf\(inst \|\| \{ name \}\)\);/);
  assert.match(fnOf(server, 'async function wsPrepare('), /const ctx = context \|\| identityContext\(identity\);/);
  assert.match(fnOf(server, 'function wsPrepareOnce('), /opts\.context \|\| identityContext\(workspaceIdentity\(name\)\)/);
  assert.match(fnOf(server, 'function workspaceForJira(key) {'), /return workspacesWith\(\{ bug: jiraKey\(key\) \}\)\[0\]\?\.name \|\| '';/);
  assert.match(server, /workspacesForPr: \(num\) => \[\.\.\.workspaceIdentities\(\)\.values\(\)\]\.filter\(\(w\) => w\.identity\.kind === 'review' && w\.identity\.pr === num\)\.map\(\(w\) => w\.name\),/);
  // removeTree keeps its artifacts with housekeeping's capture since step 21, whose numbers are these.
  assert.match(fnOf(server, 'async function removeTree('), /captureArtifacts\(housekeepingDeps, name\)/);
  assert.match(server, /numbersIn: \(name\) => \{\n\s+const \{ issue, pr \} = workspaceIdentity\(name\);/);
  // The name rules are gone from dev-api, but the one the B4c pin holds until its switch (about 2026-11-22):
  // automation-events.mjs's workspaceForItem, which tells an event's workspace for the automations' log.
  for (const gone of ['workspaceNumbers', 'nameContext', 'numbersIn(name)', 'LTE_PREFIX', "startsWith('lte-')"]) {
    assert.ok(!server.includes(gone), `server.mjs has no ${ gone }`);
  }
  for (const file of ['dev-api/workspace-setup.mjs', 'dev-api/idle-stop.mjs', 'dev-api/review-docs.mjs', 'dev-api/server.mjs']) {
    assert.doesNotMatch(read(file), /pr-\(\\d|issue-\(\\d|sure-\\d|\(\^\|-\)pr-\$\{/, file);
  }
  assert.match(read('dev-api/automation-events.mjs'), /const named = new RegExp\(`\(\^\|-\)\$\{ kind === 'pr' \? 'pr' : 'issue' \}-\$\{ n \}\$`\);/, 'still there, pinned by B4c');
});

test('the page reads each row\'s identity: the nav group, the search, My Work\'s and the tracker\'s workspace, the queue, the rail, the gone stage', () => {
  // The nav group: a role label first, then what the row says it is for; one rule with the stage's.
  assert.equal(roleOf({ name: LONG, identity: identityRow(identityOf(labelled(LONG))) }), 'developer');
  assert.equal(roleOf({ name: 'lte-pr-7', role: 'developer', identity: { kind: 'review', pr: 7, leased: true } }), 'developer');
  assert.equal(roleOf({ name: 'whatever', identity: { kind: 'bug', bug: 'ABC-1', leased: true } }), 'jira');
  assert.equal(roleOf({ name: 'lte-pr-9' }), 'reviewer', 'TRANSITIONAL: a row from an older dev-api, by its name');
  assert.equal(roleOf({ name: 'x', role: 'jira-reviewer' }), 'jira');
  // A gone workspace's stage: its name is all that is left of it, read by the one rule, whatever its shape.
  assert.equal(issueStage({ number: 19999 }, { stages: { [LONG]: { stage: 'review', round: 2 } } }).stage, 'review');
  assert.equal(issueStage({ number: 19437 }, { stages: { 'issue-19437': { stage: 'feedback' } } }).stage, 'feedback');
  assert.equal(issueStage({ number: 19437 }, { stages: { 'lte-issue-19437': { stage: 'draft' } } }).stage, 'draft');
  // No page file guesses a name or reads one: the one name rule is workspace-identity.mjs's.
  const pageFiles = (dir) => fs.readdirSync(path.join(PKG, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = path.join(dir, e.name);

    if (e.isDirectory()) {
      return ['node_modules', 'tests', 'dev-api', 'ext-api', 'ui-aggregator-api', 'seed', 'agent-seed', 'builder', 'l10n'].includes(e.name) ? [] : pageFiles(rel);
    }

    return /\.(ts|mjs|js|vue)$/.test(e.name) && !/generated/.test(e.name) ? [rel] : [];
  });

  for (const file of pageFiles('.').filter((f) => f !== 'workspace-identity.mjs')) {
    const code = read(file).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');

    assert.doesNotMatch(code, /lteName|numbersIn|workspaceNumbers|nameContext/, file);
    assert.doesNotMatch(code, /pr-\(\\d|issue-\(\\d|sure-\\d|has\(`(lte-)?issue-|includes\(base\)/, file);
  }
  // Where each reader reads it.
  // The search, the nav's and the Workspaces page's alike (workspace-inventory.mjs since 2026-12-05).
  assert.match(read('workspace-inventory.mjs'), /const is = identityOf\(workspace\);\n\n\s+return \[\n\s+is\.issue,\n\s+is\.pr,/);
  assert.match(read('components/DevSidebar.vue'), /return workspaceHits\(workspace, this\.statuses\[workspace\.name\], this\.search\);/);
  assert.match(read('workspace-rail.ts'), /export async function gatherEvidence\(workspace: string, status: WorkspaceStatus, stage: Stage, onUpdate\?: \(sections: EvidenceSection\[\], done: boolean\) => void, out\?: \{ failed: Failed \}, issue = 0\)/);
  assert.match(read('components/WorkspaceRail.vue'), /\}, out, this\.issue\);/);
  assert.match(read('pages/WorkspaceDetail.vue'), /identity\(\) \{\n\s+return this\.workspace \? identityOf\(this\.workspace\) : workspaceIdentity\(this\.wsName\);/);
  assert.match(read('api.ts'), /identity: instance \? identityRow\(identityOf\(instance\)\) : workspaceIdentity\(name\)/);
  assert.match(read('api.ts'), /identity:  identityRow\(identityOf\(instance\)\),/);
  assert.match(read('workspace-status.ts'), /return isFixWorkspace\(workspaceIdentity\(name\), roles\[name\]\);/);
  // My Work's rows find their workspace in the page's one store since the editable home (home/home-data.ts).
  assert.match(read('home/home-data.ts'), /identityIs\(identityOf\(w\), w\.repo \|\| '', \{ repo: repo \|\| homeRepo\(\), \.\.\.context \}\)/);
  assert.match(read('reviews.ts'), /context: \{ bug: key \},/, 'a bug\'s workspace is labelled with its key, any project\'s');
  assert.match(read('reviews.ts'), /return answer\.name \|\| name;/, 'ensureWorkspace answers the name dev-api made');
  assert.match(read('components/CreateWorkspaceModal.vue'), /this\.made = made;/);
  assert.ok(!fs.existsSync(path.join(PKG, 'artifact-subjects.mjs')), 'artifact-subjects.mjs, a name rule and nothing else, is gone');
});

test('the page as Chrome runs it: the sidebar\'s groups, the workspace column, the queue and a gone stage from /registrar\'s rows', () => {
  const run = spawnSync(process.execPath, ['--no-warnings', path.join(here, 'step17-page-rig.mjs')], { encoding: 'utf8', timeout: 60_000 });
  const out = JSON.parse(String(run.stdout || '').trim().split('\n').at(-1) || 'null');

  assert.ok(out, `the rig said nothing: ${ String(run.stderr || '').slice(0, 400) }`);
  assert.deepEqual(out.errors, [], 'no "Illegal invocation", or anything else');
  assert.deepEqual(out.roles, {
    'lte-pr-19838':                      'reviewer',
    'lte-pr-222':                        'reviewer',
    'lte-pr-222-harvester-ui-extension': 'reviewer',
    [LONG]:                              'developer',
    'lte-pr-7':                          'developer',
    'lte-sure-12':                       'jira',
    'lte-e2e-experiment':                'developer',
    'issue-18062':                       'developer',
  });
  assert.equal(out.leased[LONG], true, 'leased, by its row');
  assert.equal(out.leased['issue-18062'], false);
  assert.deepEqual(out.issueWorkspace, {
    'rancher/dashboard#19999':      LONG,
    'rancher/other#19999':          '',
    'rancher/dashboard#18062':      'issue-18062',
    'rancher/dashboard#5 location': { app: 'lte-workspace', name: 'issue-5' },
  });
  assert.equal(out.goneStage.stage, 'review');
});

// ── RBAC, what did not move, and the sizes ─────────────────────────────────────────────────────────

test('RBAC: dev-api\'s ClusterRole already has `patch` on appinstances, which the backfill uses; nothing was added', () => {
  const api = read('api.ts');
  const rule = /apiGroups: \['appsplus\.io'\], resources: \['appinstances'\], verbs: \[([^\]]*)\]/.exec(api);

  assert.ok(rule);
  assert.deepEqual(rule[1].split(',').map((v) => v.trim().replace(/'/g, '')), ['get', 'list', 'watch', 'create', 'delete', 'patch']);
  assert.equal((api.match(/resources: \['appinstances'\]/g) || []).length, 1, 'one rule names them');
  // Every write dev-api makes to an Installation is a create, a delete or a merge patch: no update.
  for (const [, method] of server.matchAll(/k8s\(`\$\{ INSTANCES \}\/[^`]*`, \{ method: '(\w+)'/g)) {
    assert.ok(['PATCH', 'DELETE'].includes(method), method);
  }
});

test('what did not move: the agent pod\'s hashed files, the aggregator, the API versions', () => {
  const file = (name) => crypto.createHash('sha256').update(fs.readFileSync(path.join(PKG, name))).digest('hex');

  assert.equal(file('seed/agent/boot.sh'), '0111b73f26c4b9c0f379ff25d907ca7594803dd1eacdb4763dfd2e6618eaa111');
  assert.equal(file('seed/terminal-tools.sh'), 'b2007d0cc42266e1ba4ac74882149186bae9199e9ef280ab119aeac5e2fc9fe8');
  assert.equal(file('seed/tmux.conf'), '83dcb71db9ace93ae97854d30091623eb0c4de08c14509f7ad3013e350bc3d31');
  assert.ok(!server.includes('containerPort'));
  assert.match(fnOf(server, 'async function wsMakeInstallation('), /apiVersion: 'appsplus\.io\/v1alpha1',/);
});

test('the sizes: dev-api as sent under its budget and grown by step 17\'s pieces; the aggregator untouched', () => {
  const generated = read('ui-aggregator-api.generated.ts');
  const shipped = JSON.parse(generated.slice(generated.indexOf('= "') + 2, generated.lastIndexOf('";') + 1));
  const agg = JSON.stringify({ 'server.mjs': shipped, version: '0.0.0' }).length;

  assert.ok(agg - AFTER_P5B_AGGREGATOR <= 91_420, `ui-aggregator-api is ${ agg } bytes as the PUT carries it, as step 14 left it (and ${ AFTER_P5B_AGGREGATOR } after Phase 5b)`);
  assert.ok(devApiAsSent() < 900_000, `dev-api is ${ devApiAsSent() } as the PUT carries it`);
  const devSource = devApiSource();
  const share = step17Share(devSource);

  assert.ok(share > 10_000 && share < 25_000, `step 17's pieces are ${ share } bytes`);
  assert.ok(devSource.length - share - STEP17_SCATTERED - step21Share(devSource) - STEP21_SCATTERED - livedevP0bShare(devSource) - LIVEDEV_P0B_SCATTERED - livedevP1Share(devSource) - LIVEDEV_P1_SCATTERED - livedevP3Share(devSource) - LIVEDEV_P3_SCATTERED - livedevP5aShare(devSource) - LIVEDEV_P5A_SCATTERED - livedevP5bShare(devSource) - LIVEDEV_P5B_SCATTERED - livedevP5cShare(devSource) - LIVEDEV_P5C_SCATTERED - afterP5bShare(devSource) - AFTER_P5B_SCATTERED <= STEP14_DEV_API, `dev-api ships at ${ devSource.length }, ${ share } of it step 17's`);
  // The module is inlined once, and the bundle's names are unique.
  assert.equal((devSource.match(/\nfunction identityOf\(/g) || []).length, 1);
  assert.ok(identitySameRepo('A/B', 'a/b'));
});
