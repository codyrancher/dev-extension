// P2 (install): the rules behind the consent card's checks, setup's rows and their messages, what setup creates,
// the removal's order and choices, the setup situation a page decides from, the ClusterRepo a release came from, and
// the publish guard over the tree, the built package and the chart archive. Each test names the requirement it holds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  installMessage, installPodFailure, installPullFailure, installCreateFailure, installApiServiceFailure, installRowWords, installDuration, installTypical,
  installHeading, installCounter, installRowSlow, INSTALL_FAILURES,
} from '../install-messages.mjs';
import {
  installChecksFrom, installChecksSummary, installCheckSize, installCheckNodes, installCheckArch, installCheckLocal, installLeftover, installCheckPreview,
  installNodeSize, installCheckedWhen, INSTALL_CHECK_PREVIEWS, INSTALL_SIZE,
} from '../install-checks.mjs';
import {
  installCreates, installObjectKeys, installObjectLine, installCreatesText, INSTALL_ROW_COVERS, INSTALL_APPS,
} from '../install-objects.mjs';
import {
  REMOVAL_ROWS, removalRows, removalKeepTypes, removalMissing, removalGroups, removalStays, removalTokenIsDev, removalDoneWords, removalStateOf,
  removalCleanupScript, removalEnd, REMOVAL_ANNOTATION, removalFoldersOf,
} from '../install-removal.mjs';
import { setupSituationOf, markerOf, markerHeldElsewhere, SETUP_MARKER } from '../install-situation.mjs';
import { previewSetupRows, previewRemovalRows, PREVIEW_FAILURES, SETUP_PREVIEWS } from '../install-previews.mjs';
import { installSetupReady, INSTALL_TYPICAL_MS } from '../install-phase.mjs';
import { releaseRepoOf } from '../release-repo.mjs';
import { releaseInstallUpgradeBody } from '../release-install.mjs';
import { uiAggregatorObjects } from '../ui-aggregator-install.mjs';
import { extApiObjects } from '../ext-api-install.mjs';
import {
  UI_AGG_APISERVICE, UI_AGG_GROUP, UI_AGG_GROUP_FIRST, UI_AGG_GROUP_NEUTRAL,
} from '../ui-aggregator-api/names.mjs';
import {
  uiAggGroupFor, uiAggGroupEnv, uiAggOnGroup, uiAggChooseGroup,
} from '../ui-aggregator-group.mjs';
import { UI_AGG_WORKSPACES_PATH } from '../ui-aggregator-read.mjs';
import { UI_AGG_STREAMS_BASE } from '../ui-aggregator-stream.mjs';
import {
  nodeRootFor, useNodeRoot, nodeFolders, NODE_ROOT_FIRST, NODE_ROOT_NEUTRAL,
} from '../node-folders.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const ROOT = path.join(PKG, '..', '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const GiB = 1024 ** 3;

// ── R19: every message has its fix, mapped from the cluster's own reason ─────────────────────────────

test('R19: every failure message has what failed (or a row\'s words) and a fix, and no reason is shown without one', () => {
  for (const id of Object.keys(INSTALL_FAILURES)) {
    const m = installMessage(id, {
      kind: 'ClusterRole', name: 'dev-api', owner: 'Helm release x', registry: 'docker.io', image: 'node:24', version: '0.3.900', service: 'Dev\'s API', pod: 'pod/x', object: 'deployment/dev-api',
    }, 'a reason');

    assert.ok(m.fix.length > 20, `${ id } has a fix`);
    assert.ok(id === 'stuck' || m.what.length > 10, `${ id } says what failed`);
    assert.equal(m.quote, 'a reason');
    assert.doesNotMatch(`${ m.what } ${ m.fix }`, /undefined/, id);
  }
  for (const [id, [, make]] of Object.entries(PREVIEW_FAILURES)) {
    assert.equal(make().id, id, 'every preview draws its own message');
    assert.ok(make().fix && make().quote, id);
  }
});

test('R19: a pull that cannot reach the registry, one rate limited, and one of an image that is not there, from the pod and its events', () => {
  const pod = (reason, message, image = 'node:24') => ({ metadata: { name: 'dev-api-1' }, status: { containerStatuses: [{ image, state: { waiting: { reason, message } }, restartCount: 0 }] } });
  const failed = (message) => ({ involvedObject: { name: 'dev-api-1' }, reason: 'Failed', message, lastTimestamp: '2026-11-28T10:00:00Z' });
  const vars = { service: 'Dev\'s API', version: '0.3.900' };
  // Under a BackOff the reason is in the newest Failed event.
  const unreachable = installPodFailure({ pods: [pod('ImagePullBackOff', 'Back-off pulling image "node:24"')], events: [failed('Failed to pull image "node:24": dial tcp 203.0.113.7:443: i/o timeout')] }, vars);

  assert.equal(unreachable.id, 'pull-unreachable');
  assert.match(unreachable.what, /could not reach docker\.io to download node:24/);
  assert.match(unreachable.quote, /i\/o timeout/);
  assert.match(unreachable.fix, /Docker Hub and lscr\.io/);
  const lscr = installPodFailure({ pods: [pod('ErrImagePull', 'failed to resolve reference: dial tcp: lookup lscr.io: no such host', 'lscr.io/linuxserver/chromium@sha256:abc')] }, vars);

  assert.equal(lscr.id, 'pull-unreachable');
  assert.match(lscr.what, /reach lscr\.io/);
  assert.equal(installPodFailure({ pods: [pod('ErrImagePull', 'toomanyrequests: You have reached your pull rate limit')] }, vars).id, 'pull-rate');
  assert.equal(installPodFailure({ pods: [pod('ErrImagePull', 'rpc error: manifest unknown')] }, vars).id, 'pull-missing');
  assert.equal(installPullFailure('nothing recognisable', vars), null);
});

test('R19: a crashing service quotes its last log line; an unschedulable pod says full or tainted; an unavailable APIService says so', () => {
  const crash = installPodFailure({
    pods: [{ metadata: { name: 'x' }, status: { containerStatuses: [{ state: { waiting: { reason: 'CrashLoopBackOff' } }, restartCount: 4, lastState: { terminated: { exitCode: 1, message: '' } } }] } }],
    logLine: 'Error: listen EADDRINUSE',
  }, { service: 'The external services API' });

  assert.equal(crash.id, 'crash');
  assert.equal(crash.quote, 'Error: listen EADDRINUSE');
  assert.match(crash.what, /starts and stops/);
  const unschedulable = (message) => ({ metadata: { name: 'agent-1' }, status: { conditions: [{ type: 'PodScheduled', status: 'False', reason: 'Unschedulable', message }] } });

  assert.equal(installPodFailure({ pods: [unschedulable('0/1 nodes are available: 1 Insufficient memory.')] }, { service: 'The agent pod' }).id, 'pending-full');
  assert.equal(installPodFailure({ pods: [unschedulable('0/1 nodes are available: 1 node(s) had untolerated taint {node.kubernetes.io/disk-pressure: }.')] }, { service: 'The agent pod' }).id, 'pending-taint');
  assert.equal(installPodFailure({ pods: [{ metadata: { name: 'ok' }, status: { containerStatuses: [{ state: { running: {} }, restartCount: 0 }] } }] }, {}), null);
  const api = installApiServiceFailure({ status: { conditions: [{ type: 'Available', status: 'False', reason: 'FailedDiscoveryCheck', message: 'failing or missing response' }] } });

  assert.equal(api.id, 'apiservice');
  assert.match(api.fix, /namespaces on this cluster cannot finish deleting/);
  assert.equal(installApiServiceFailure({ status: { conditions: [{ type: 'Available', status: 'True' }] } }), null);
});

test('R11, R19: a refused create says refused, a conflict names the owner, and the agent pod\'s admission refusal is the privileged message', () => {
  assert.equal(installCreateFailure({ status: 403, message: 'clusterrolebindings is forbidden: User "u-1" cannot create' }, { kind: 'ClusterRoleBinding', name: 'x' }).id, 'create-refused');
  const conflict = installCreateFailure({ status: 409, message: 'already exists' }, { kind: 'ClusterRole', name: 'dev-api', owner: 'Helm release tools' });

  assert.equal(conflict.id, 'create-conflict');
  assert.match(conflict.fix, /Helm release tools/);
  const privileged = installCreateFailure({ status: 403, message: 'pods "agent-admission-check" is forbidden: violates PodSecurity "baseline:latest": privileged' }, { kind: 'Pod', name: 'agent' });

  assert.equal(privileged.id, 'privileged');
  assert.match(privileged.what, /Nothing else has been created/);
  assert.match(privileged.fix, /Allow privileged pods there, then press Retry setup/);
});

test('R13: a row\'s words: starting, slow past twice its usual time, ready; the heading turns on a failure', () => {
  assert.equal(installRowWords({ state: 'running', elapsedMs: 48_000, typicalMs: 90_000 }), 'Starting');
  assert.equal(installRowWords({ state: 'slow', elapsedMs: 240_000, typicalMs: 60_000 }), 'Taking longer than usual');
  assert.equal(installRowWords({ state: 'ready', tookMs: 72_000 }), 'Ready');
  assert.equal(installRowWords({ state: 'ready', tookMs: 300 }), 'Ready');
  assert.equal(installRowWords({ state: 'waiting', removal: true }), 'Waiting');
  assert.equal(installDuration(600_000), '10 min');
  assert.equal(installTypical(180_000), '3 min');
  assert.equal(installRowSlow({ state: 'running', startedAt: 1, typicalMs: 10 }, 22), true);
  assert.equal(installRowSlow({ state: 'running', startedAt: 1, typicalMs: 10 }, 20), false);
  assert.equal(installHeading({ failed: 0, slow: 1 }).title, 'Setting up Workbench…');
  assert.equal(installHeading({ failed: 1, slow: 1 }).title, 'Setup needs a fix');
  assert.match(installHeading({ failed: 1, slow: 1 }).text, /One step failed and one is taking longer than usual\. Retry setup creates only what is missing\./);
  assert.equal(installCounter({ done: 5, total: 8, failed: 1, slow: 1 }), '5 of 8 ready · 1 failed · 1 slow');
  assert.equal(installHeading({ failed: 1, removal: true }).title, 'Removal needs a fix');
});

// ── R9, R17, D3: the checks ──────────────────────────────────────────────────────────────────────────

test('R9: the P2 test Rancher (t3.xlarge, 100 GB) lands in "recommended"; a t3.medium with a 20 GB disk is blocked with its real numbers', () => {
  const node = (cpu, memKi) => ({ status: { capacity: { cpu: String(cpu), memory: `${ memKi }Ki` }, nodeInfo: { architecture: 'amd64' } } });
  // Read off p2-fresh on 2026-11-28: 16162324Ki of memory, 85.9 GB free.
  const big = installCheckSize(node(4, 16_162_324), { node: { fs: { availableBytes: 85_968_076_800 } } });

  assert.equal(big.state, 'ok');
  // Rancher's home page shows the node's 16162324Ki as "15 GiB": the check says what Rancher says, and compares the capacity.
  assert.equal(big.text, 'The node has 4 CPUs, 15 GiB of memory and 80 GiB of free disk.');
  assert.deepEqual(installNodeSize(node(2, 3_980_000), { node: { fs: { availableBytes: 12 * GiB } } }), {
    cpu: 2, memGiB: 4, memShown: 3.8, diskGiB: 12,
  });
  const small = installCheckSize(node(2, 3_980_000), { node: { fs: { availableBytes: 12 * GiB } } });

  assert.equal(small.state, 'error');
  assert.equal(small.blocks, true);
  assert.equal(small.text, `This node has 3.8 GiB of memory and 12 GiB of free disk. Workbench needs at least ${ INSTALL_SIZE.floor.memGiB } GiB and ${ INSTALL_SIZE.floor.diskGiB } GiB, and works well from 4 CPUs, 16 GiB and 60 GiB.`);
  assert.equal(small.fix, 'Give the node more memory or disk, then press Check again.');
  const warn = installCheckSize(node(2, 8_000_000), { node: { fs: { availableBytes: 34 * GiB } } });

  assert.equal(warn.state, 'warn');
  assert.equal(warn.blocks, false);
  assert.equal(warn.fix, 'Setup will work. A second workspace may not start.');
});

test('D3, R9: more than one node, an architecture no image is built for, and a hidden local cluster block; arm64 warns', () => {
  const nodes = installCheckNodes([{}, {}, {}]);

  assert.equal(nodes.blocks, true);
  assert.match(nodes.text, /^This Rancher runs on 3 nodes\. Workbench keeps conversations and checkouts in folders on one node/);
  assert.equal(nodes.fix, 'Install Workbench on a single-node Rancher, such as Rancher in Docker or a one-node K3s.');
  assert.equal(installCheckNodes([{}]).state, 'ok');
  assert.equal(installCheckArch({ status: { nodeInfo: { architecture: 's390x' } } }).blocks, true);
  assert.equal(installCheckArch({ status: { nodeInfo: { architecture: 's390x' } } }).fix, 'Use an amd64 or arm64 node.', 'both architectures the images are built for');
  assert.equal(installCheckArch({ status: { nodeInfo: { architecture: 'arm64' } } }).state, 'warn');
  assert.equal(installCheckArch({ status: { nodeInfo: { architecture: 'amd64' } } }).state, 'ok');
  assert.equal(installCheckLocal(null).blocks, true);
  assert.match(installCheckLocal(null).fix, /A hosted Rancher that hides it can't run Workbench/);
});

test('R9, R17: the checklist in order, a read that failed blocks as "couldn\'t check", and every preview draws', () => {
  const lines = installChecksFrom({ cluster: { id: 'local' }, nodes: { error: 'nodes is forbidden' } });

  assert.deepEqual(lines.map((l) => l.id), ['local', 'nodes', 'size', 'arch', 'fleet'], 'Fleet\'s certificate check last (fleet-tls.test.mjs)');
  assert.ok(lines.filter((l) => !['local', 'fleet'].includes(l.id)).every((l) => l.state === 'error' && /^Workbench couldn't check/.test(l.text) && l.quote === 'nodes is forbidden'));
  assert.equal(installChecksSummary(lines).text, 'Setup is blocked by 3 checks.');
  const running = installChecksFrom({});

  assert.ok(installChecksSummary(running).running);
  assert.equal(installChecksSummary(running).text, '', 'nothing is "blocked" while the checks run');
  for (const id of INSTALL_CHECK_PREVIEWS) {
    const p = installCheckPreview(id, '0.3.900');
    const drawn = installChecksFrom(p.reads, { leftover: p.leftover });

    assert.ok(drawn.length >= 4, id);
    assert.ok(drawn.every((l) => l.text), id);
    assert.ok(drawn.filter((l) => l.state === 'error' || l.state === 'warn').every((l) => l.fix), `${ id }: a warned or failed line has its fix`);
  }
  assert.equal(installCheckedWhen(0, 1), 'Checking this Rancher…');
  assert.equal(installCheckedWhen(1_000, 21_000), 'Checked 20 s ago');
  assert.equal(installCheckedWhen(1_000, 200_000), 'Checked 3 min ago');
});

test('R31, R34: what an earlier Dev left: services, a newer release, a removal that did not finish, only the folders', () => {
  const ns = (name, terminating) => ({ metadata: { name, ...(terminating ? { deletionTimestamp: 'x' } : {}) }, status: { phase: terminating ? 'Terminating' : 'Active' } });

  assert.equal(installLeftover({}).kind, 'none');
  const services = installLeftover({
    devSystem: ns('dev-system'), devApi: { metadata: { labels: { 'dev.rancher.io/version': '0.3.866' } } }, ours: '0.3.900', services: 4, workspaces: 2,
  });

  assert.equal(services.kind, 'services');
  assert.equal(services.line.text, 'Workbench was set up on this Rancher before. Its services are still here.');
  assert.equal(services.line.quote, 'Workbench 0.3.866 · 4 services · 2 workspaces');
  assert.equal(installLeftover({ devSystem: ns('dev-system'), devApi: { metadata: { labels: { 'dev.rancher.io/version': '0.3.950' } } }, ours: '0.3.900' }).kind, 'newer');
  const held = installLeftover({ devSystem: ns('dev-system', true), holder: 'APIService v1.x' });

  assert.equal(held.kind, 'terminating');
  assert.equal(held.line.quote, 'held by APIService v1.x');
  assert.equal(held.line.fix, 'Remove everything first finishes it. Then set Workbench up as new.');
  const folders = installLeftover({ keptFolders: { conversations: 14, bytes: 2.1e9 } });

  assert.equal(folders.kind, 'folders');
  assert.equal(folders.line.quote, '14 conversations · 2.1 GB');
});

// ── R12, R31, A2, A5: the situation a page decides from ─────────────────────────────────────────────

test('R12, R31, A2, A5: fresh, set up before P2 (no card, as the owner\'s cluster), reinstalled, following, resumed, removing', () => {
  const ns = (marker) => ({ metadata: { name: 'dev-system', annotations: marker ? { [SETUP_MARKER]: JSON.stringify(marker) } : {} } });
  const at = 1_000_000;
  const facts = (extra) => ({
    devSystem: null, devAgents: null, devApi: null, apiService: null, plugin: { metadata: { uid: 'u2' } }, marker: null, ...extra,
  });
  const kind = (f, tab = 'me') => setupSituationOf(f, { now: at, tab, ours: '0.3.900', apiService: 'v1alpha1.x' }).kind;

  assert.equal(kind(facts({})), 'fresh');
  // A cluster set up before P2: dev-system with no marker, dev-api there. Exactly as before: no card, no notice.
  assert.equal(kind(facts({ devSystem: ns(null), devApi: {}, devAgents: {}, apiService: {} })), 'set-up');
  // Set up by P2 under this UIPlugin, and the same UIPlugin now: an upgrade.
  const done = { startedAt: 1, doneAt: 2, pluginUid: 'u2' };

  assert.equal(kind(facts({ devSystem: ns(done), marker: done, devApi: {} })), 'set-up');
  // Rancher's Uninstall then Install made a new UIPlugin: the leftover card.
  assert.equal(kind(facts({ devSystem: ns({ ...done, pluginUid: 'u1' }), marker: { ...done, pluginUid: 'u1' }, devApi: {} })), 'leftover');
  const running = {
    startedAt: at - 60_000, beat: at - 10_000, tab: 'other',
  };

  assert.equal(kind(facts({ devSystem: ns(running), marker: running })), 'following');
  assert.equal(kind(facts({ devSystem: ns({ ...running, beat: at - 60_000 }), marker: { ...running, beat: at - 60_000 } })), 'resume');
  assert.equal(markerHeldElsewhere(running, { now: at, tab: 'other' }), false, 'the tab that wrote it is not held off by its own beat');
  assert.equal(kind(facts({ removal: { startedAt: 1 } })), 'removing');
  assert.deepEqual(markerOf(ns(done)), done);
  assert.equal(markerOf(ns(null)), null);
  assert.equal(markerOf({ metadata: { annotations: { [SETUP_MARKER]: 'not json' } } }), null);
});

// ── R10, R14, R22: what setup creates, and its rows ─────────────────────────────────────────────────

test('R10: every consent item has a row; the shared browser\'s row does not hold the gate; ready means rows 1 to 7', () => {
  const items = installCreates().map((i) => i.id);
  const covered = new Set(Object.values(INSTALL_ROW_COVERS).flat());

  assert.deepEqual(items.filter((id) => !covered.has(id)), []);
  assert.deepEqual(Object.keys(INSTALL_ROW_COVERS), ['cluster', 'rbac', 'extApi', 'devApi', 'uiAgg', 'apps', 'agent', 'browser']);
  assert.ok(Object.keys(INSTALL_ROW_COVERS).every((id) => INSTALL_TYPICAL_MS[id] > 0));
  const rows = previewSetupRows('ready-browser');

  assert.equal(rows.length, 8);
  assert.equal(rows.find((r) => r.id === 'browser').status, 'running');
  assert.equal(installSetupReady(rows), true, 'the shared browser still coming up does not hold the gate');
  assert.equal(installSetupReady(previewSetupRows('progress')), false);
  const state = read('install-state.ts');

  assert.deepEqual([...state.matchAll(/^\s+step\('(\w+)'/gm)].map((m) => m[1]), Object.keys(INSTALL_ROW_COVERS), 'install-state.ts draws the rows in this order');
  assert.match(state, /step\('browser', 'Shared browser'[^\n]*, true\),/, 'the browser row is optional');
});

test('R22: the consent card\'s object names come from the installers\' own builders and names, and every name the installers create is on it', () => {
  const keys = installObjectKeys();
  const agg = Object.values(uiAggregatorObjects({ namespace: 'dev-system' })).map((v) => (typeof v === 'function' ? v('') : v)).filter((b) => b?.metadata?.name);
  const ext = Object.values(extApiObjects({ namespace: 'dev-system', workspacesHostPath: '/x' })).filter((b) => b?.metadata?.name);

  for (const b of [...agg, ...ext]) {
    assert.ok(keys.some((k) => k.startsWith(`${ b.kind } `) && k.endsWith(`/${ b.metadata.name }`) || k === `${ b.kind } ${ b.metadata.name }`), `${ b.kind } ${ b.metadata.name } is listed`);
  }
  // Each literal name the page's installers create in dev-system, dev-agents and cluster-wide is listed (api.ts, agent.ts).
  const sources = read('api.ts') + read('api-bootstrap.ts') + read('agent.ts') + read('pod.ts');

  for (const name of ['claude-credentials', 'dev-api-edit', 'github-browser', 'github-browser-services', 'agents-api', 'dev-agents-cluster-admin', 'dev-api-holder', 'dev-workspaces']) {
    assert.ok(keys.some((k) => k.endsWith(`/${ name }`) || k.endsWith(` ${ name }`)), `${ name } is on the card`);
    const spelled = {
      'dev-api-edit':            /\$\{ API_NAME \}-edit/,
      'github-browser-services': /const cmName = `\$\{ name \}-services`;/,
    }[name]?.test(sources) ?? sources.includes(name);

    assert.ok(spelled || read('dev-api/server.mjs').includes(name) || read('dev-api/holder-lease.mjs').includes(name), `${ name } is one the installers or dev-api make`);
  }
  // The Apps the page makes, by the names apps.ts gives them.
  const apps = read('apps.ts') + read('apps-rancher.ts') + read('apps-vpn.ts') + read('lte.ts') + read('config/constants.ts');

  for (const name of INSTALL_APPS) {
    assert.match(apps, new RegExp(`['"\`]${ name }['"\`]`), `App ${ name } is one apps.ts makes`);
  }
  // Nothing on the card sets a fixed clusterIP or names the old chart address (R4).
  for (const b of [...agg, ...ext].filter((x) => x.kind === 'Service')) {
    assert.equal(b.spec?.clusterIP, undefined, `${ b.metadata.name } has no fixed clusterIP`);
  }
  assert.ok(installObjectLine(installCreates()[0]).includes('dev-agents: Deployment agent'));
  assert.match(installCreatesText(), /^Setting up Workbench on this Rancher creates:/);
});

test('R22: the objects on the card equal what a read-only listing of a fresh Rancher found after setup (p2-fresh, 2026-11-28)', () => {
  const observed = JSON.parse(read('tests/p2-fresh-objects.json'));

  observed.objects = observed.objects.map((k) => k.replace('<UI_AGG_APISERVICE>', UI_AGG_APISERVICE));
  // Phase 5 per-person agent namespaces/deployments (`dev-u-<each person>`) are created on demand per person, not by initial single-user setup.
  const listed = new Set(installObjectKeys().filter((k) => !k.includes('dev-u-<each person>')).map((k) => k.replace('dev-prefs-<each person>', 'dev-prefs-*')));
  const seen = new Set(observed.objects.map((k) => k.replace(/dev-prefs-[\w-]+$/, 'dev-prefs-*')));

  assert.deepEqual([...seen].filter((k) => !listed.has(k)).sort(), [], 'made by setup but not on the card');
  assert.deepEqual([...listed].filter((k) => !seen.has(k)).sort(), [], 'on the card but not made by setup');
});

test('R4, R18: no Service setup creates sets a clusterIP, the page names no fixed address, and the shared browser image is pinned', () => {
  const api = `${ read('api.ts') }\n${ read('api-bootstrap.ts') }`;

  assert.doesNotMatch(api, /clusterIP:\s*['"`]\d/);
  assert.doesNotMatch(read('agent.ts'), /clusterIP:\s*['"`]\d/);
  for (const file of ['api.ts', 'api-bootstrap.ts', 'agent.ts', 'install-setup.ts', 'install-objects.mjs', 'apps.ts', 'pod.ts']) {
    assert.doesNotMatch(read(file), /10\.43\.200\.80/, file);
  }
  assert.match(api, /export const GITHUB_BROWSER_IMAGE = 'lscr\.io\/linuxserver\/chromium@sha256:[0-9a-f]{64}';/);
});

// ── R25 to R29: removal ──────────────────────────────────────────────────────────────────────────────

test('R27: the removal\'s order: workspaces first, the API registration before any namespace, the extension last', () => {
  const ids = REMOVAL_ROWS.map((r) => r.id);

  assert.ok(ids.indexOf('apiservice') < ids.indexOf('namespaces'), 'the APIService before any namespace');
  assert.ok(ids.indexOf('workspaces') < ids.indexOf('templates'));
  assert.ok(ids.indexOf('namespaces') < ids.indexOf('types'));
  assert.equal(ids[ids.length - 1], 'extension');
  assert.deepEqual(removalRows({ clouds: 0 }).map((r) => r.id).includes('clouds'), false, 'no cloud row without cloud Ranchers');
  assert.equal(removalRows({ reinstall: true }).find((r) => r.id === 'extension').keep, true, 'Remove everything first keeps the extension');
  assert.equal(removalRows({ keepFolders: true }).find((r) => r.id === 'folders').keep, true);
});

test('R27: the workspace types stay while an App or an Installation that is not Dev\'s exists', () => {
  const app = (name) => ({ metadata: { name } });

  assert.equal(removalKeepTypes({ apps: INSTALL_APPS.map(app), instances: [], devApps: INSTALL_APPS }).keep, false);
  assert.equal(removalKeepTypes({ apps: [...INSTALL_APPS.map(app), app('my-own-app')], instances: [], devApps: INSTALL_APPS }).keep, true);
  assert.equal(removalKeepTypes({ apps: [], instances: [{ metadata: { name: 'x', labels: { 'dev.rancher.io/workspace': 'x' } }, spec: { app: 'lte-workspace' } }], devApps: INSTALL_APPS }).keep, false);
  assert.equal(removalKeepTypes({ apps: [], instances: [{ metadata: { name: 'y' }, spec: { app: 'someone-elses' } }], devApps: INSTALL_APPS }).keep, true);
});

test('R26, R29: removal does not start until the word is typed and, with cloud Ranchers, a choice is made; what stays is said', () => {
  const clouds = [{ name: 'demo' }];

  assert.equal(removalMissing({ typed: '', clouds: [], cloudsChoice: '' }).hint, 'Type remove to confirm.');
  assert.equal(removalMissing({ typed: '  Remove ', clouds: [], cloudsChoice: '' }).what, '');
  assert.equal(removalMissing({ typed: 'remove', clouds, cloudsChoice: '' }).hint, 'Choose what happens to the 1 Rancher, then type remove.');
  assert.equal(removalMissing({ typed: 'remove', clouds, cloudsChoice: 'leave' }).what, '');
  assert.equal(removalMissing({ typed: 'delete', clouds, cloudsChoice: 'delete' }).what, 'word');
  const groups = removalGroups({
    workspaces: 3, previews: 1, shares: 2, unpushed: [{ name: 'lte-issue-1', what: 'uncommitted changes' }], people: 2, roles: 17, tokens: 7, keepTypes: true,
  });

  assert.equal(groups[0].title, '3 workspaces, 1 preview and 2 shares');
  assert.match(groups.find((g) => g.id === 'unpushed').title, /^1 workspace has work that isn't on GitHub: “lte-issue-1” \(uncommitted changes\)\.$/);
  assert.match(groups.find((g) => g.id === 'cluster').text, /kept: the Apps Plus extension still uses them/);
  assert.equal(removalGroups({ people: 0 }).find((g) => g.id === 'settings').text, 'Workbench\'s settings and the My Work layout.');
  const stays = removalStays({
    repo: 'dev', keepFolders: true, clouds: [{ name: 'demo' }], cloudsChoice: 'leave',
  });

  assert.match(stays[0], /The chart repository you added \(dev\)\./);
  assert.ok(stays.some((s) => /Tokens you gave Workbench still work at GitHub/.test(s)));
  assert.ok(stays.some((s) => /keep costing money/.test(s)));
});

test('R27: the tokens removed are Dev\'s own by their descriptions; the cleanup pod deletes only Dev\'s two folders', () => {
  assert.equal(removalTokenIsDev({ description: 'Extension Studio agent terminal' }), true);
  assert.equal(removalTokenIsDev({ description: 'dev workspace lte-issue-12' }), true);
  assert.equal(removalTokenIsDev({ description: 'share lte-pr-3: fetches the workspace build for a preview on another cluster' }), true);
  assert.equal(removalTokenIsDev({ description: 'UI session' }), false);
  assert.equal(removalTokenIsDev({ description: 'p2 observer (read-only)' }), false);
  const script = removalCleanupScript();

  assert.deepEqual([...script.matchAll(/rm -rf (\S+)/g)].map((m) => m[1]), ['/host/var/lib/rancher/extension-studio/', '/host/var/lib/rancher/dev-workspaces/']);
  assert.doesNotMatch(script, /rm -rf \/host\/var\/lib\/rancher\/?$/m);
});

test('A2, R28: the removal\'s record lives on the UIPlugin; the end screen and its rows; previews draw', () => {
  const state = { startedAt: 5, choices: { keepFolders: false }, rows: { workspaces: { status: 'ready' } } };

  assert.deepEqual(removalStateOf({ metadata: { annotations: { [REMOVAL_ANNOTATION]: JSON.stringify(state) } } }), state);
  assert.equal(removalStateOf({ metadata: { annotations: { [REMOVAL_ANNOTATION]: '{' } } }), null);
  assert.equal(removalEnd({ tookMs: 150_000 }).title, 'Workbench is removed from this Rancher.');
  assert.equal(removalEnd({ tookMs: 150_000 }).text, 'Removed in 2 min 30 s. Reload to take Workbench out of the side menu.');
  assert.equal(removalEnd({ reinstall: true }).face, 'Set up Workbench');
  assert.equal(removalDoneWords({ id: 'types' }, { keepTypes: true }), 'Kept · Apps Plus still uses them');
  assert.equal(removalDoneWords({ id: 'namespaces' }, { namespaces: ['dev-agents', 'dev-system'] }), 'Removed · dev-agents, dev-system');
  assert.equal(removalDoneWords({ id: 'extension', keep: true }, {}), 'Kept · you are reinstalling');
  assert.equal(removalFoldersOf({ metadata: { annotations: { 'dev.rancher.io/folders-kept': '{"conversations":3}' } } }).conversations, 3);
  assert.equal(previewRemovalRows('removing-stuck').find((r) => r.status === 'failed').failure.fix.length > 10, true);
  for (const id of ['notice', 'remove-review', 'removed', 'ready', 'consent']) {
    assert.ok(SETUP_PREVIEWS.includes(id), id);
  }
});

// ── R3: the ClusterRepo a release came from ──────────────────────────────────────────────────────────

test('R3: the release\'s ClusterRepo, whatever it was called: the catalog App\'s label, then the annotation, then the repository whose index lists the chart', () => {
  assert.equal(releaseRepoOf({ metadata: { labels: { 'catalog.cattle.io/cluster-repo-name': 'dev' } } }), 'dev');
  assert.equal(releaseRepoOf({ metadata: { annotations: { 'catalog.cattle.io/ui-source-repo': 'my-extensions' } } }), 'my-extensions');
  assert.equal(releaseRepoOf(null, [{ name: 'rancher-charts', index: { entries: { x: [] } } }, { name: 'tools', index: { entries: { 'dev-extension': [{}] } } }]), 'tools');
  assert.equal(releaseRepoOf(null, []), '');
  // The upgrade names that repository; with none given it is install-local.sh's body, byte for byte (livedev-phase5c).
  assert.match(releaseInstallUpgradeBody('0.3.900', 'dev'), /"catalog\.cattle\.io\/ui-source-repo":"dev"/);
  assert.match(releaseInstallUpgradeBody('0.3.900'), /"catalog\.cattle\.io\/ui-source-repo":"dev-extension"/);
  // The page asks for the name only after the usual one answered 404, so the owner's calls are unchanged.
  const ts = read('release-install.ts');

  assert.match(ts, /await patch\(REPO\)\.catch\(async\(e: Json\) => \{\n\s+if \(Number\(e\?\.status\) !== 404\) \{/);
  assert.match(ts, /await import\('\.\/release-repo'\)/);
});

// ── R6, A1: the chart ────────────────────────────────────────────────────────────────────────────────

test('R6, A1: the Available card: display name Dev, the sentence a stranger understands, and an icon Rancher can fetch', () => {
  const chart = fs.readFileSync(path.join(ROOT, 'scripts', 'chart-template', 'Chart.yaml'), 'utf8');
  const pkg = JSON.parse(read('package.json'));

  assert.match(chart, /catalog\.cattle\.io\/display-name: Workbench\n/);
  assert.equal(pkg.rancher.annotations['catalog.cattle.io/display-name'], 'Workbench');
  assert.equal(pkg.description, 'Fix issues and review pull requests in workspaces with coding agents. Needs a single-node Rancher and an administrator; Workbench checks your cluster before it installs anything.');
  assert.match(chart.replace(/\n\s+/g, ' '), /description: >- Fix issues and review pull requests in workspaces with coding agents\. Needs a single-node Rancher and an administrator; Workbench checks your cluster before it installs anything\./);
  // Rancher draws its generic icon for a data URI (its icon link fetches the chart's icon server-side), seen on 2.15.3.
  assert.match(chart, /^icon: __REPO_URL__\/icon\.svg$/m);
});

// ── R1, criterion 4: the publish guard ───────────────────────────────────────────────────────────────

test('R1: publishing refuses a hit in the tree, in the built package, and in the unpacked chart archive; a clean set passes', async() => {
  const { publishGuard, publishApplyAllowlist } = await import('../../../scripts/publish-guard.mjs');
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'p2-publish-guard-'));
  // Put together at run time, so this file never holds one whole.
  const planted = { ip: ['93', '184', '216', '34'].join('.'), mail: `${ 'zq' }@${ 'corp-of-nobody' }.org`, key: `AKIA${ 'Q7X2Z4WYTRU8PLMN' }` };

  try {
    // A tree: a git checkout with one tracked file.
    const tree = path.join(scratch, 'tree');

    fs.mkdirSync(path.join(tree, 'pkg', 'dev-extension'), { recursive: true });
    fs.writeFileSync(path.join(tree, 'pkg', 'dev-extension', 'a.ts'), 'export const x = 1;\n');
    execFileSync('git', ['init', '-q'], { cwd: tree });
    execFileSync('git', ['add', '-A'], { cwd: tree });
    const dist = path.join(scratch, 'dist');
    const chartDir = path.join(scratch, 'chart', 'dev-extension');

    fs.mkdirSync(dist, { recursive: true });
    fs.mkdirSync(chartDir, { recursive: true });
    fs.writeFileSync(path.join(dist, 'dev-extension-9.9.9.umd.min.js'), 'var a=1;\n');
    fs.writeFileSync(path.join(chartDir, 'values.yaml'), 'plugin:\n  endpoint: https://charts.example.org/x\n');
    const archive = path.join(scratch, 'dev-extension-9.9.9.tgz');
    const pack = () => execFileSync('tar', ['-czf', archive, '-C', path.join(scratch, 'chart'), 'dev-extension']);

    pack();
    const run = () => publishGuard({
      tree, dist, archives: [archive], allowlist: [], treeAllowlist: [], vendor: new Set(),
    });

    assert.deepEqual((await run()).lines, [], 'a clean tree, package and archive pass');
    // In the tree.
    fs.writeFileSync(path.join(tree, 'pkg', 'dev-extension', 'a.ts'), `export const host = '${ planted.ip }';\n`);
    let out = await run();

    assert.equal(out.ok, false);
    assert.ok(out.lines.some((l) => /^tree: pkg\/dev-extension\/a\.ts:1: public IPv4 address$/.test(l)), out.lines.join('\n'));
    assert.ok(out.lines.every((l) => !l.includes(planted.ip)), 'a hit never prints the matched text');
    fs.writeFileSync(path.join(tree, 'pkg', 'dev-extension', 'a.ts'), 'export const x = 1;\n');
    // In the built package.
    fs.writeFileSync(path.join(dist, 'dev-extension-9.9.9.umd.min.js'), `var a="${ planted.mail }";\n`);
    out = await run();
    assert.deepEqual(out.lines, ['dist: dev-extension-9.9.9.umd.min.js:1: email address']);
    fs.writeFileSync(path.join(dist, 'dev-extension-9.9.9.umd.min.js'), 'var a=1;\n');
    // In the chart archive.
    fs.writeFileSync(path.join(chartDir, 'values.yaml'), `secret: ${ planted.key }\n`);
    pack();
    out = await run();
    assert.deepEqual(out.lines, ['archive dev-extension-9.9.9.tgz: dev-extension-<v>.tgz:dev-extension/values.yaml:1: credential shape: AWS access key']);
    // The built-output allowlist excuses exactly its count, and an entry that excuses nothing fails.
    const hit = { file: 'dev-extension-9.9.9.umd.min.js', rule: 'email', line: 1 };
    const entry = {
      file: 'dev-extension-<v>.umd.min.js', rule: 'email', count: 1, reason: 'a bundled library\'s license header names its author',
    };

    assert.deepEqual(publishApplyAllowlist([hit], [entry]), { remaining: [], problems: [] });
    assert.equal(publishApplyAllowlist([hit, { ...hit, line: 2 }], [entry]).remaining.length, 2, 'one more than allowed fails them all');
    assert.match(publishApplyAllowlist([], [entry]).problems[0], /matches nothing: remove it/);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test('R1: release-site.sh runs the guard for an https site and refuses without it; the in-cluster http repository is laid out as before', () => {
  const site = fs.readFileSync(path.join(ROOT, 'scripts', 'release-site.sh'), 'utf8');

  assert.match(site, /case "\$REPO_URL" in\n\s+https:\/\/\*\)/);
  assert.match(site, /node "\$ROOT\/scripts\/publish-guard\.mjs" --tree "\$\{GUARD_TREE:-\$ROOT\}" --dist "\$ROOT\/dist-pkg\/\$PKG-\$V"/);
  assert.match(site, /refused: the publish guard found hits; \$V is not laid out/);
  assert.ok(site.indexOf('publish-guard.mjs') < site.indexOf('$HELM repo index'), 'the guard runs before the index names the version');
  const allow = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'publish-guard-allowlist.json'), 'utf8'));

  assert.ok(allow.length <= 8 && allow.every((e) => e.reason.length >= 20 && Number.isInteger(e.count)));
});

test('Grading 2: a new installation gets the neutral API group and node folders from the start; one that has the first keeps them', () => {
  // The choice, from what the cluster has registered and where its agent pod keeps its conversations.
  assert.equal(uiAggGroupFor({ neutral: false, first: false }), UI_AGG_GROUP_NEUTRAL);
  assert.equal(uiAggGroupFor({ neutral: false, first: true }), UI_AGG_GROUP_FIRST);
  assert.equal(uiAggGroupFor({ neutral: true, first: true }), UI_AGG_GROUP_NEUTRAL);
  assert.equal(nodeRootFor({ agentPath: `${ NODE_ROOT_FIRST }/agent`, group: UI_AGG_GROUP_NEUTRAL }), NODE_ROOT_FIRST);
  assert.equal(nodeRootFor({ agentPath: '', group: UI_AGG_GROUP_FIRST }), NODE_ROOT_FIRST);
  assert.equal(nodeRootFor({ agentPath: '', group: UI_AGG_GROUP_NEUTRAL }), NODE_ROOT_NEUTRAL);
  // Neither the first group's domain nor the old product's name, spelled from the first names so no test repeats them.
  const old = new RegExp(`${ UI_AGG_GROUP_FIRST.split('.').slice(-2).join('\\.') }|${ NODE_ROOT_FIRST.split('/').pop() }`);

  assert.doesNotMatch(UI_AGG_GROUP_NEUTRAL + NODE_ROOT_NEUTRAL, old);
  assert.throws(() => uiAggChooseGroup('ui.example.com'));

  // Until a page has chosen: the first names, and the aggregator's Deployment exactly as before (no env).
  assert.equal(UI_AGG_GROUP, UI_AGG_GROUP_FIRST);
  assert.deepEqual(uiAggGroupEnv(), []);
  const env = (o) => o.deployment.spec.template.spec.containers[0].env.map((e) => e.name);

  assert.deepEqual(env(uiAggregatorObjects({ namespace: 'dev-system' })), ['PORT', 'NODE_EXTRA_CA_CERTS']);
  let told = '';

  uiAggOnGroup((group) => {
    told = group;
  });
  uiAggChooseGroup(UI_AGG_GROUP_NEUTRAL);
  useNodeRoot(nodeRootFor({ group: UI_AGG_GROUP_NEUTRAL }));
  try {
    assert.equal(told, UI_AGG_GROUP_NEUTRAL);
    assert.equal(UI_AGG_APISERVICE, 'v1alpha1.ui.dev-extension.internal');
    assert.equal(UI_AGG_WORKSPACES_PATH, '/apis/ui.dev-extension.internal/v1alpha1/workspaces');
    assert.ok(UI_AGG_STREAMS_BASE.includes('/apis/ui.dev-extension.internal/v1alpha1/'));
    const objects = uiAggregatorObjects({ namespace: 'dev-system' });

    assert.equal(objects.apiService('').metadata.name, 'v1alpha1.ui.dev-extension.internal');
    assert.equal(objects.apiService('').spec.group, UI_AGG_GROUP_NEUTRAL);
    assert.deepEqual(objects.deployment.spec.template.spec.containers[0].env.at(-1), { name: 'UI_AGG_GROUP', value: UI_AGG_GROUP_NEUTRAL });
    // What the person is shown and what the removal deletes name neither the owner's domain nor the old product.
    assert.deepEqual(nodeFolders(), ['/var/lib/rancher/dev-extension/agent', '/var/lib/rancher/dev-extension/browser-config', '/var/lib/rancher/dev-extension/users', '/var/lib/rancher/dev-workspaces']);
    assert.doesNotMatch(installCreatesText(), old);
    assert.ok(installObjectKeys().includes('APIService v1alpha1.ui.dev-extension.internal'));
    assert.deepEqual([...removalCleanupScript().matchAll(/rm -rf (\S+)/g)].map((m) => m[1]), ['/host/var/lib/rancher/dev-extension/', '/host/var/lib/rancher/dev-workspaces/']);
  } finally {
    uiAggChooseGroup(UI_AGG_GROUP_FIRST);
    useNodeRoot(NODE_ROOT_FIRST);
  }

  // The process takes its group from its Deployment's env, and the first one without it.
  const groupOf = (extra) => execFileSync(process.execPath, ['--input-type=module', '-e', `import('${ path.join(PKG, 'ui-aggregator-api', 'names.mjs') }').then((n) => console.log(n.UI_AGG_APISERVICE))`], { env: { ...process.env, ...extra }, encoding: 'utf8' }).trim();

  assert.equal(groupOf({ UI_AGG_GROUP: UI_AGG_GROUP_NEUTRAL }), 'v1alpha1.ui.dev-extension.internal');
  assert.equal(groupOf({ UI_AGG_GROUP: '' }), `v1alpha1.${ UI_AGG_GROUP_FIRST }`);
  // The page chooses before it reads anything or installs anything, and never installs with the names unknown.
  assert.match(read('install-setup.ts'), /export async function readSetupFacts\(\): Promise<Json> \{\n[^\n]*\n\s+if \(!\(await whenInstallNamesKnown\(\)\)\) \{/);
  assert.match(read('install-gate.ts'), /const before = installNames\.known && await setUpBefore\(\);/);
  assert.match(read('install-names.ts'), /return Number\(e\?\.status\) === 404 \? false : null;/);
});

test('Grading 8: a failed download names the container that failed and its image, from that row\'s own pods', () => {
  const pod = (name, container, image, app) => ({
    metadata: { name, labels: { app } },
    status:   { containerStatuses: [{ name: container, image, state: { waiting: { reason: 'ErrImagePull', message: 'dial tcp 203.0.113.7:443: i/o timeout' } } }] },
  });
  const browser = installPodFailure({ pods: [pod('github-browser-1', 'github-browser', 'lscr.io/linuxserver/chromium@sha256:03e51eb010a4c3ff93ae0440c5b5d22ff5ae0a3c2898e292cf4d0bcd1ef9088e', 'github-browser')] }, { service: 'The shared browser', version: '0' });

  assert.equal(browser.id, 'pull-unreachable');
  assert.equal(browser.what, 'This cluster could not reach lscr.io to download lscr.io/linuxserver/chromium, the image of the github-browser container.');
  // The readiness reads filter the pods to the row's own: Steve answers a labelSelector with the whole namespace.
  assert.match(read('install-readiness.ts'), /\.filter\(\(p: Json\) => p\?\.metadata\?\.labels\?\.app === app\)/);
});

test('Grading 3, 9: Apps Plus waits for its types; the phone keeps the setup action in view; Continue hands focus to Connect GitHub', () => {
  assert.match(read('apps-plus-product.ts'), /ifHaveType:\s+APP,/);
  // On a card's foot (not `bare`) the phone's control is in a bottom StickyBar; drawn, in setup-action-bare.test.mjs.
  const action = read('components/setup/SetupAction.vue');

  assert.match(action, /<component\n\s+:is="holder"\n\s+v-if="narrow"/);
  assert.match(action, /return this\.bare \? Plain : StickyBar;[\s\S]*return this\.bare \? \{\} : \{ edge: 'bottom', tone: 'raised' \};/);
  const setup = read('components/setup/ClusterSetup.vue');

  assert.match(setup, /const CONNECT_GITHUB = '\[data-testid="home-setup-github"\]';/);
  assert.match(setup, /\.then\(\(\) => focusWhenDrawn\(CONNECT_GITHUB\)\)/);
  assert.match(read('components/home/widgets/SetupWidget.vue'), /testid="home-setup-github"/);
});

test('Grading 5: after a setup the cluster refused, the review lists only what exists: the two namespaces, and the extension kept', () => {
  const refused = removalGroups({
    services: [], settings: 0, roles: 0, apiService: false, types: false, tokens: 0, namespacesFound: ['dev-agents', 'dev-system'], reinstall: true,
  });

  assert.deepEqual(refused.map((g) => g.id), ['namespaces', 'extension']);
  assert.equal(refused[0].title, '2 namespaces');
  assert.equal(refused[0].text, 'dev-agents and dev-system, with nothing of Workbench\'s running in them.');
  // A full installation still lists every group, and a service that is not there is not named.
  const full = removalGroups({
    services: ['dev-api', 'ui-aggregator-api', 'agent'], settings: 2, roles: 17, apiService: true, types: true, tokens: 1,
  });

  assert.deepEqual(full.map((g) => g.id), ['services', 'settings', 'cluster', 'tokens', 'extension']);
  assert.equal(full[0].text, 'Workbench\'s API, the API that Rancher serves for Workbench and the agent pod.');
  assert.equal(full[2].text, 'The API registration and 17 roles. The workspace types too.');
});

test('Grading round 3, F1: the heading and Retry setup follow blocking rows only; a failed shared browser keeps its own Retry', () => {
  const setup = read('components/setup/ClusterSetup.vue');

  assert.match(setup, /return installHeading\(\{ failed: this\.blocking\.failed, slow: this\.blocking\.slow \}\);/);
  assert.match(setup, /blocking\(\) \{\n\s+const rows = this\.rows\.filter\(\(r\) => !r\.optional\);/);
  assert.match(setup, /trouble\(\) \{\n\s+const rows = this\.rows\.filter\(\(r\) => !r\.optional\);/);
  // What the PM saw: the browser failed while a blocking row still started; the heading is still "Setting up Dev…".
  assert.equal(installHeading({ failed: 0, slow: 0 }).title, 'Setting up Workbench…');
  const rows = read('components/setup/SetupRows.vue');

  // Its own Retry beside whatever is under its row (failed, slow, or a download cut off), and its fix names that button,
  // on setup and on Tools alike (lap 3b's P5: Tools said "press Retry setup" beside "Retry the shared browser"). Not for a Chromium that does not
  // answer (`said`, shared-browser-status.mjs): its Deployment is there, so a retry would change nothing.
  assert.match(rows, /v-if="ownRetry\(row\)"/);
  assert.match(rows, /ownRetry\(row\) \{\n\s+return row\.optional && !this\.removal && !row\.said && !!this\.under\(row\);/);
  assert.match(rows, /data-testid="dev-setup-row-retry"\n\s+@click="\$emit\('retry', row\.id\)"/);
  assert.match(read('install-messages.mjs'), /replace\(\/Retry setup\/g, 'Retry the shared browser'\)/);
  assert.match(rows, /return installRowMessage\(row, this\.now, \{ removal: this\.removal \}\);/);
  assert.match(read('components/setup/SharedBrowserState.vue'), /return installRowMessage\(this\.row, this\.now\);/);
  assert.match(setup, /@retry="retryBrowser"/);
});

test('Grading round 3, F2: a rate limit names the registry that answered 429, from the reason', () => {
  const reason = 'failed to pull and unpack image "lscr.io/linuxserver/chromium@sha256:03e5": failed to resolve reference: unexpected status from HEAD request to https://ghcr.io/v2/linuxserver/chromium/manifests/sha256:03e5: 429 Too Many Requests';
  const ghcr = installPullFailure(reason, { image: 'lscr.io/linuxserver/chromium@sha256:03e5', container: 'github-browser' });

  assert.equal(ghcr.id, 'pull-rate');
  assert.equal(ghcr.what, 'ghcr.io is limiting downloads from this cluster\'s address.');
  const hub = installPullFailure('toomanyrequests: You have reached your pull rate limit. https://www.docker.com/increase-rate-limit', { image: 'node:24' });

  assert.equal(hub.what, 'Docker Hub is limiting downloads from this cluster\'s address.');
  assert.equal(installPullFailure('429 Too Many Requests', { image: 'quay.io/x/y:1' }).what, 'quay.io is limiting downloads from this cluster\'s address.');
});

test('Grading round 3: a menu opened from a toast clears the toast rather than covering its words', () => {
  const pop = read('components/DevPopover.vue');

  assert.match(pop, /const toast = this\.overToast \? el\.closest\('\.ui-toast'\)\?\.getBoundingClientRect\(\) : null;/);
  assert.match(pop, /top: toast\.top, bottom: toast\.bottom/);
});
