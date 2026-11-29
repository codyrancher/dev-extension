// The onboarding work's first phase (/tmp/onboard-audit/install-onboarding.md, with the person's decisions): what the
// page keeps of a person's preferences, the agent home's repair, the install phase machine, the readiness reads, dev-api's
// health document, the setup status and its gate, the GitHub token check, who can use Dev, and the status chip. Pure
// modules are run; the page files are read as text for the rules nothing else can hold them to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { prefsFromStored } from '../prefs-of.mjs';
import {
  PREFS_PATCH_FIELDS, prefsPatchApply, prefsPatchCheck,
} from '../prefs-patch.mjs';
import {
  installPhaseNext, installStepStuck, INSTALL_TYPICAL_MS, INSTALL_DEGRADED_GRACE_MS,
} from '../install-phase.mjs';
import { serviceReadinessOf, serviceReadinessReason, serviceReadinessApiService } from '../service-readiness.mjs';
import {
  systemHealthOf, systemHealthStores, systemHealthCli, systemHealthApiService,
} from '../dev-api/system-health.mjs';
import { secretFromList } from '../secret-stores.mjs';
import {
  setupStatusOf, setupGithubWouldConflict, setupMine, SETUP_STEP_IDS,
} from '../setup-status.mjs';
import { githubTokenVerdict, githubTokenScopes } from '../github-token.mjs';
import { askToPrompt, askId } from '../ask-prompt.mjs';
import { answeredRead, answeredHas, answeredSet, ANSWERED_KEEP } from '../answered.mjs';
import { liveDiffers, liveReleaseSha } from '../live-differs.mjs';
import { credentialAskAdd, credentialAskList } from '../dev-api/credential-asks.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

// ── 1. Preferences (F46, AC 36) ───────────────────────────────────────────────────────────────

test('every key the patch route accepts comes back out of prefsOf, and a key this build does not know is kept', () => {
  const stored = {
    defaultRancher: 'https://r', cli: 'agy', seenSince: 5, trackedIssues: ['a#1'], seen: { ws: 3 },
    focus: {
      pinned: ['k'], snoozed: { k: 'x' }, done: { d: 'y' }, awaiting: { a: { conversation: 'c' } },
    },
    discussions: { 'r#1:2': { session: 's', at: 't' } },
    setupDone: 'done', githubUser: 'octo', notesBackup: 'disabled', setupLater: ['jira'], interruptDuty: 'on', inbox: { github: { fp: 'none', dismissed: 1 } }, firstSteps: { since: '2026-11-29T00:00:00.000Z' },
    fromANewerRelease: { kept: true, deep: { x: 1 } },
  };
  const out = prefsFromStored(stored);

  for (const field of Object.keys(PREFS_PATCH_FIELDS)) {
    const [top, sub] = field.split('.');

    assert.notEqual(sub ? out[top]?.[sub] : out[top], undefined, `${ field } survives`);
  }
  assert.equal(out.notesBackup, 'disabled', 'the Notes prompt reads the choice back (F46)');
  assert.deepEqual(out.setupLater, ['jira']);
  assert.deepEqual(out.fromANewerRelease, { kept: true, deep: { x: 1 } }, 'a key a newer release wrote is kept');
  out.fromANewerRelease.deep.x = 2;
  assert.equal(stored.fromANewerRelease.deep.x, 1, 'as a copy');
  assert.equal('home' in PREFS_PATCH_FIELDS, false, 'My Work\'s layout is not a preference (it moved to a ConfigMap of its own)');
});

test('a known field of the wrong shape is its empty value, and an absent optional one stays absent', () => {
  const out = prefsFromStored({
    cli: 3, trackedIssues: 'no', notesBackup: {}, setupLater: 'jira', focus: { pinned: [1, 'k'], snoozed: { a: 1, b: 'x' } },
  });

  assert.equal(out.cli, '');
  assert.deepEqual(out.trackedIssues, []);
  assert.equal('notesBackup' in out, false);
  assert.equal('setupLater' in out, false);
  assert.deepEqual(out.focus.pinned, ['k']);
  assert.deepEqual(out.focus.snoozed, { b: 'x' });
  assert.deepEqual(prefsFromStored(null), {
    defaultRancher: '', trackedIssues: [], cli: '', focus: { pinned: [], snoozed: {}, done: {} },
  });
});

test('setupLater is a list: added once, removed, and home is no path at all', () => {
  const ops = [
    { op: 'add', path: 'setupLater', value: 'jira' },
    { op: 'add', path: 'setupLater', value: 'jira' },
  ];

  assert.equal(prefsPatchCheck(ops), '');
  const out = prefsPatchApply({}, ops);

  assert.deepEqual(out.setupLater, ['jira']);
  assert.deepEqual(prefsPatchApply(out, [{ op: 'remove', path: 'setupLater', value: 'jira' }]).setupLater, []);
  assert.match(prefsPatchCheck([{ op: 'set', path: 'home', value: {} }]), /is not a preference/);
});

// ── 2. The agent home's repair (F27, AC 25) ──────────────────────────────────────────────────

test('a pane start chowns a root-owned ~/.gemini as it does ~/.claude', () => {
  const shell = read('seed/shell.sh');
  const block = shell.slice(shell.indexOf('if [ "$(id -u)" = 0 ]; then\n  for d in'), shell.indexOf('HOME_DIR="$HOME_DIR" TRUST_DIRS'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-'));
  const bin = path.join(dir, 'bin');
  const home = path.join(dir, 'home');

  fs.mkdirSync(bin);
  fs.mkdirSync(path.join(home, '.gemini', 'antigravity-cli', 'cache'), { recursive: true });
  fs.mkdirSync(path.join(home, '.claude'));
  // id says root and chown writes down what it was asked, so the block runs as it does in the pod.
  fs.writeFileSync(path.join(bin, 'id'), '#!/bin/sh\necho 0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'chown'), `#!/bin/sh\necho "$@" >> ${ dir }/chowned\n`, { mode: 0o755 });
  execFileSync('/bin/sh', ['-c', `HOME_DIR=${ home }\n${ block }`], { env: { PATH: `${ bin }:/usr/bin:/bin` } });
  const chowned = fs.readFileSync(path.join(dir, 'chowned'), 'utf8');

  assert.match(chowned, new RegExp(`-R node:node ${ home }/\\.gemini\\n`));
  assert.match(chowned, new RegExp(`-R node:node ${ home }/\\.claude\\n`));
  fs.rmSync(dir, { recursive: true, force: true });
  assert.doesNotMatch(read('seed/agent/boot.sh'), /\.gemini.*chown/, 'not in a hashed boot file, which would roll the pod');
});

// ── 3. The install phase machine (F8, F9, AC 7, 8, 10) ─────────────────────────────────────────

const row = (id, status, extra = {}) => ({
  id, status, startedAt: 0, typicalMs: INSTALL_TYPICAL_MS[id], ...extra,
});

test('a pass that writes nothing never says Updating: rows running with dev-api answering are ready', () => {
  const now = 1_000_000;
  const steps = ['rbac', 'extApi', 'devApi'].map((id) => row(id, 'running', { startedAt: now - 1000 }));

  assert.equal(installPhaseNext({
    phase: 'ready', reachable: true, checked: true, steps, problems: {}, writing: false,
  }, now).phase, 'ready');
  assert.equal(installPhaseNext({
    phase: 'ready', reachable: true, checked: true, steps, problems: {}, writing: true,
  }, now).phase, 'upgrading', 'only a real roll is Updating');
});

test('a row running past twice its typical time is stuck, and a lasting failure is degraded after the grace', () => {
  const now = 10_000_000;
  const slow = row('extApi', 'running', { startedAt: now - 2 * INSTALL_TYPICAL_MS.extApi - 1 });
  const fresh = row('extApi', 'running', { startedAt: now - 2 * INSTALL_TYPICAL_MS.extApi + 1000 });

  assert.equal(installStepStuck(slow, now), true);
  assert.equal(installStepStuck(fresh, now), false);
  const first = installPhaseNext({
    phase: 'ready', reachable: true, steps: [slow], problems: {}, failingSince: 0,
  }, now);

  assert.deepEqual(first, { phase: 'ready', failingSince: now }, 'within the grace, still ready');
  assert.equal(installPhaseNext({
    phase: 'ready', reachable: true, steps: [slow], problems: {}, failingSince: now,
  }, now + INSTALL_DEGRADED_GRACE_MS).phase, 'degraded');
  assert.equal(installPhaseNext({
    phase: 'ready', reachable: true, steps: [], problems: { 'x/y': 'waiting for the pod' }, failingSince: 0,
  }, now).failingSince, 0, 'a rollout\'s words are not a failure');
});

test('the waiting phases hold until dev-api answers this person, and unreachable while installing is bootstrapping', () => {
  for (const phase of ['needs-consent', 'needs-admin', 'no-access']) {
    assert.equal(installPhaseNext({ phase, reachable: false, checked: true, steps: [row('rbac', 'running')] }, 1).phase, phase);
  }
  for (const phase of ['needs-admin', 'no-access']) {
    assert.equal(installPhaseNext({ phase, reachable: true, checked: true, steps: [] }, 1).phase, 'ready', `${ phase } lifts when dev-api answers`);
  }
  // P2's R31: an administrator's consent holds even where an earlier Dev's services still answer.
  assert.equal(installPhaseNext({ phase: 'needs-consent', reachable: true, checked: true, steps: [] }, 1).phase, 'needs-consent');
  assert.equal(installPhaseNext({
    phase: 'idle', reachable: false, checked: true, steps: [row('rbac', 'running')],
  }, 1).phase, 'bootstrapping');
});

// ── 4. Readiness read from the cluster (F7, AC 7, 9) ──────────────────────────────────────────

const deployment = (status, spec = {}) => ({ metadata: { generation: 2 }, spec: { replicas: 1, ...spec }, status: { observedGeneration: 2, replicas: 1, updatedReplicas: 1, ...status } });
const waitingPod = (reason, message = '') => ({ metadata: {}, status: { containerStatuses: [{ state: { waiting: { reason, message } } }] } });

test('a Deployment is ready only when Available; a pull that will not clear is down with its reason; Pending says why', () => {
  assert.equal(serviceReadinessOf(deployment({ availableReplicas: 1, conditions: [{ type: 'Available', status: 'True' }] }), []).state, 'ready');
  assert.deepEqual(serviceReadinessOf(deployment({ availableReplicas: 0 }), [waitingPod('ImagePullBackOff', 'Back-off pulling image "node:24"')]), {
    state: 'down', reason: 'ImagePullBackOff: Back-off pulling image "node:24"',
  });
  assert.equal(serviceReadinessOf(deployment({ availableReplicas: 0 }), [waitingPod('ContainerCreating')]).state, 'starting');
  assert.match(serviceReadinessReason([{ metadata: {}, status: { conditions: [{ type: 'PodScheduled', status: 'False', message: '0/1 nodes are available: Insufficient memory.' }] } }]), /^Pending: 0\/1 nodes are available: Insufficient memory/);
  assert.equal(serviceReadinessOf(null, []).state, 'missing');
  assert.equal(serviceReadinessOf(deployment({}, { replicas: 0 }), []).state, 'down');
  assert.equal(serviceReadinessOf(deployment({ availableReplicas: 1, updatedReplicas: 0, replicas: 2 }), []).rolling, true, 'the old pod serves while the new one comes up');
  assert.equal(serviceReadinessApiService({ status: { conditions: [{ type: 'Available', status: 'False', message: 'FailedDiscoveryCheck' }] } }).state, 'down');
  assert.equal(serviceReadinessApiService(null).state, 'missing');
});

test('the readiness reads settle the rows: api.ts no longer marks a service ready because its installer returned', () => {
  const api = read('api.ts');
  const install = api.slice(api.indexOf('export async function installDevResources('), api.indexOf('\n}\n', api.indexOf('export async function installDevResources(')));

  assert.doesNotMatch(install, /setInstallStep\('(extApi|devApi|uiAgg|apps)', 'ready'\)/);
  assert.match(install, /await verifyInstallNow\(\);/);
  const readiness = read('install-readiness.ts');

  assert.match(readiness, /customresourcedefinitions/, 'Apps Plus is ready when its CRDs are Established (AC 9)');
  assert.match(readiness, /'The Apps Plus CRDs are not registered/);
  assert.match(readiness, /registerInstallVerify\(verifyInstall\);/);
  assert.match(api, /markInstallWriting\(name\);/, 'a roll is what Updating means');
});

// ── 5. dev-api's GET /system/health ───────────────────────────────────────────────────────────

const store = (name, keys = ['GH_TOKEN']) => ({ metadata: { name }, data: Object.fromEntries(keys.map((k) => [k, Buffer.from('v').toString('base64')])) });

test('the stores: counts and flags only, two with nobody named is the conflict the 409 is, and agrees with secretFromList', () => {
  const one = [store('dev-secrets-a')];
  const two = [store('dev-secrets-a'), store('dev-secrets-b'), store('dev-secrets-c', ['JIRA_TOKEN'])];

  assert.deepEqual(systemHealthStores(one, 'GH_TOKEN', ''), {
    holding: 1, named: false, conflict: false, ownerMissing: false,
  });
  assert.equal(systemHealthStores(two, 'GH_TOKEN', '').conflict, true);
  assert.throws(() => secretFromList(two, 'GH_TOKEN', '', ''), (e) => e.status === 409, 'the same rule as the stores\' read');
  assert.deepEqual(systemHealthStores(two, 'GH_TOKEN', 'b'), {
    holding: 2, named: true, conflict: false, ownerMissing: false,
  });
  assert.equal(systemHealthStores(two, 'GH_TOKEN', 'dev-secrets-c').ownerMissing, true, 'a default with no token answers nothing');
  assert.equal(secretFromList(two, 'GH_TOKEN', '', 'dev-secrets-c'), '');
  assert.doesNotMatch(JSON.stringify(systemHealthStores(two, 'GH_TOKEN', 'b')), /dev-secrets/, 'no store\'s name, which is a person\'s id');
});

test('the document: each service\'s state, unknown when it could not be read, the APIService by its discovery, the CLIs by the usage read', () => {
  const doc = systemHealthOf({
    release:          '0.3.900',
    deployments:      [{ metadata: { name: 'external-services-api' }, spec: { replicas: 1 }, status: { availableReplicas: 1 } }],
    pods:             [],
    apiServiceStatus: 503,
    agentDeployment:  undefined,
    stores:           [store('dev-secrets-a'), store('dev-secrets-b')],
    owner:            '',
    usage:            { claude: { error: 'not signed in' }, agy: { week: { percent: 3 } } },
  });
  const by = Object.fromEntries(doc.services.map((s) => [s.id, s]));

  assert.equal(by['dev-api'].state, 'ready');
  assert.equal(by['external-services-api'].state, 'ready');
  assert.equal(by['ui-aggregator-api'].state, 'missing');
  assert.equal(by['aggregator-apiservice'].state, 'down');
  assert.match(by['aggregator-apiservice'].reason, /no namespace on this cluster finishes deleting/);
  assert.equal(by.agent.state, 'unknown', 'a failed read is not evidence');
  assert.equal(doc.cli.claude.state, 'signed-out');
  assert.equal(doc.cli.agy.state, 'signed-in');
  assert.equal(doc.github.conflict, true);
  assert.equal(doc.attention, 4, 'two services, the conflict and Claude');
  assert.equal(systemHealthApiService(200).state, 'ready');
  assert.equal(systemHealthApiService(404).state, 'missing');
  assert.equal(systemHealthCli({ claude: { error: 'the login has expired; it is renewed when a conversation next runs' } }).claude.state, 'signed-out');
  assert.equal(systemHealthCli({ agy: { error: 'not installed' } }).agy.state, 'not-installed');
  assert.equal(systemHealthCli(null).claude.state, 'unknown');
});

test('the route is served, read for everyone at most every 15 s, watched on the hub, and never a value from a store', () => {
  const server = read('dev-api/server.mjs');

  assert.match(server, /\['GET', \/\^\\\/system\\\/health\$\/, async\(\) => systemHealth\.get\(\)\],/);
  assert.match(server, /\[\/\^\\\/system\\\/health\$\/, 30_000\],/);
  assert.match(server, /'\/system\/health': \{/);
  assert.match(server, /const systemHealth = heldFor\(SYSTEM_HEALTH_HOLD_MS, readSystemHealth\);/);
  assert.doesNotMatch(read('dev-api/system-health.mjs'), /Buffer\.from|base64|atob/, 'stores are only tested for holding a key');
  assert.doesNotMatch(read('dev-api/system-health.mjs').replace(/^\s*\/\/.*$/gm, ''), /holders[,:]|standing/, 'the document carries no store names');
});

// ── 6. The setup status (3.3a, AC 37) ────────────────────────────────────────────────────────

const install = (phase, extra = {}) => ({
  checked: true, phase, devApiReachable: !['bootstrapping', 'needs-admin', 'no-access', 'needs-consent'].includes(phase), admin: true, steps: [], ...extra,
});
const base = (over = {}) => ({
  install: install('ready'), keys: ['GH_TOKEN'], github: { fatal: false, login: 'octo', detail: '' }, prefs: { cli: 'claude' }, health: null, workspaces: [], owner: 'me', read: true, ...over,
});
const stepOf = (status, id) => status.steps.find((s) => s.id === id);

test('nothing is said before the first read: checked waits for the probe, the admin question and the sources', () => {
  assert.equal(setupStatusOf(base({ read: false })).checked, false);
  assert.equal(setupStatusOf(base({ install: install('ready', { admin: null }) })).checked, false);
  assert.equal(setupStatusOf(base({ read: false, install: install('bootstrapping') })).adminSetupNeeded, false);
  assert.equal(setupStatusOf(base()).checked, true);
});

test('the cluster step follows the phase, and only it sends an administrator to the setup page', () => {
  const cases = {
    ready: 'done', upgrading: 'done', bootstrapping: 'running', 'needs-consent': 'todo', 'needs-admin': 'blocked', 'no-access': 'blocked', degraded: 'failed', idle: 'running',
  };

  for (const [phase, state] of Object.entries(cases)) {
    assert.equal(stepOf(setupStatusOf(base({ install: install(phase) })), 'cluster').state, state, phase);
  }
  assert.equal(setupStatusOf(base({ install: install('needs-consent') })).adminSetupNeeded, true);
  assert.equal(setupStatusOf(base({ install: install('degraded') })).adminSetupNeeded, true);
  assert.equal(setupStatusOf(base()).access, 'admins', 'administrators only, for now (the person\'s decision)');
  assert.equal(setupStatusOf(base({ install: install('needs-consent', { admin: false }) })).adminSetupNeeded, false);
  assert.equal(setupStatusOf(base({ install: install('ready') })).canAct, true);
  assert.equal(setupStatusOf(base({ install: install('bootstrapping') })).canAct, false);
});

test('GitHub: todo with no token, failed when GitHub refused it, done with the login; agent: todo until chosen, and when its CLI is signed out', () => {
  assert.equal(stepOf(setupStatusOf(base({ keys: [] })), 'github').state, 'todo');
  assert.equal(stepOf(setupStatusOf(base({ github: { fatal: true, detail: 'GitHub refused this token (401).' } })), 'github').state, 'failed');
  assert.equal(stepOf(setupStatusOf(base()), 'github').label, 'GitHub: @octo');
  assert.equal(stepOf(setupStatusOf(base({ prefs: { cli: '' } })), 'agent').state, 'todo');
  const signedOut = stepOf(setupStatusOf(base({ health: { cli: { claude: { state: 'signed-out', detail: 'Claude is signed out.' } } } })), 'agent');

  assert.equal(signedOut.state, 'todo');
  assert.match(signedOut.label, /Sign Claude Code in/);
  // Onboarding P3 (decision D1): the coding agent is not a setup step; its sign-in is asked when it first starts.
  assert.match(stepOf(setupStatusOf(base()), 'agent').why, /asks you to sign in when it first starts/);
  assert.equal(stepOf(setupStatusOf(base()), 'agent').required, false);
  assert.equal(setupStatusOf(base({ prefs: {} })).ready, true, 'no agent choice is needed to be set up');
  assert.equal(setupStatusOf(base()).ready, true);
  assert.equal(setupStatusOf(base({ keys: [] })).ready, false);
});

test('access is a fact for administrators, never a choice; integrations are done by their keys, and Later is kept from either store', () => {
  assert.equal(stepOf(setupStatusOf(base({ install: install('ready', { admin: false }) })), 'access'), undefined);
  assert.deepEqual([stepOf(setupStatusOf(base()), 'access').state, stepOf(setupStatusOf(base()), 'access').label], ['done', 'Only administrators can use Dev']);
  assert.equal(stepOf(setupStatusOf(base({ laterHere: ['jira'] })), 'jira').later, true, 'put off in this browser while dev-api does not keep setupLater');
  const s = setupStatusOf(base({ keys: ['GH_TOKEN', 'JIRA_TOKEN', 'VPN_USERNAME'], prefs: { cli: 'claude', setupLater: ['figma'], notesBackup: 'disabled' } }));

  assert.equal(stepOf(s, 'jira').state, 'done');
  assert.equal(stepOf(s, 'vpn').state, 'todo', 'every key the VPN needs');
  assert.equal(stepOf(s, 'figma').later, true);
  assert.equal(stepOf(s, 'notes-backup').state, 'done');
  assert.deepEqual(s.steps.map((st) => st.id), SETUP_STEP_IDS);
});

test('first work: this person\'s workspaces, and the ones made before the owner label are the cluster owner\'s', () => {
  const ws = [{ owner: '' }, { owner: '' }, { owner: 'other' }];

  assert.equal(setupMine({ workspaces: ws, owner: 'me' }, true), 2, 'an admin, with the logins unknown, is the cluster owner');
  assert.equal(setupMine({ workspaces: ws, owner: 'me' }, false), 0);
  assert.equal(setupMine({ workspaces: ws, owner: 'me', queue: { login: 'boss' }, github: { login: 'me-gh' } }, true), 0, 'the queue runs on somebody else\'s token');
  assert.equal(setupMine({ workspaces: ws, owner: 'other', queue: { login: 'boss' }, github: { login: 'boss' } }, false), 3);
  assert.equal(stepOf(setupStatusOf(base({ workspaces: ws })), 'first-work').state, 'done');
});

test('a second token: saving would conflict only with one holder, nobody named, and not already this person\'s', () => {
  const health = (holding, named = false) => ({ github: { holding, named } });

  assert.equal(setupGithubWouldConflict(health(1), false), true);
  assert.equal(setupGithubWouldConflict(health(1), true), false, 'replacing your own');
  assert.equal(setupGithubWouldConflict(health(0), false), false, 'the first token');
  assert.equal(setupGithubWouldConflict(health(1, true), false), false, 'a default is named');
  assert.equal(setupStatusOf(base({ health: { github: { conflict: true } } })).sharedStoreConflict, true);
});

test('requireSetup: never throws, never navigates, lets the action run where nobody can be asked, asks GitHub and the agent their own prompt', () => {
  const gate = read('setup-status.ts');
  const fn = gate.slice(gate.indexOf('export async function requireSetup('), gate.indexOf('\n}\n', gate.indexOf('export async function requireSetup(')));

  assert.match(fn, /if \(!setupPromptHosted\(\)\) \{\n\s+return true;/);
  assert.match(fn, /openSetupPrompt\('github', why\)/);
  assert.match(fn, /if \(need === 'agent' \|\| !step \|\| step\.state === 'done'\) \{\n\s+continue;/, 'the agent is never asked before it starts (P3, D1)');
  assert.match(fn, /promptForSecret\(need, why\)/);
  assert.match(fn, /\} catch \{[\s\S]*return true;/);
  assert.doesNotMatch(fn, /router|\$router|location/);
  for (const [file, needs] of [
    ['pages/Focus.vue', /requireSetup\(\['github', 'agent'\]/], ['components/WorkspaceRail.vue', /requireSetup\(\['github', 'agent'\]/],
    ['components/AgentPanel.vue', /requireSetup\(\['agent'\]/], ['components/GlobalConversations.vue', /requireSetup\(\['agent'\]/],
    ['components/CreateWorkspaceModal.vue', /requireSetup\(\['github', 'author'\]/],
  ]) {
    assert.match(read(file), needs, file);
  }
});

// ── 7. The GitHub token check (F14, F15, AC 15, 16) ───────────────────────────────────────────

test('GitHub\'s answer as a verdict: refused, no repo, no project, fine-grained, SSO, no answer', () => {
  assert.deepEqual(githubTokenScopes('repo, read:user'), ['repo', 'read:user']);
  const refused = githubTokenVerdict({ status: 401, body: { message: 'Bad credentials' } });

  assert.equal(refused.fatal, true);
  assert.match(refused.detail, /refused this token \(401: Bad credentials\)/);
  const noRepo = githubTokenVerdict({ status: 200, scopes: 'read:user', body: { login: 'o' } });

  assert.equal(noRepo.fatal, true);
  assert.deepEqual(noRepo.missing, ['repo', 'project']);
  const noProject = githubTokenVerdict({ status: 200, scopes: 'repo, read:user, read:project', body: { login: 'o' } }, { status: 200 });

  assert.equal(noProject.fatal, false);
  assert.deepEqual(noProject.missing, ['project']);
  assert.match(noProject.detail, /`project` scope/);
  const good = githubTokenVerdict({ status: 200, scopes: 'repo, user, project', body: { login: 'octo' } }, { status: 200 });

  assert.deepEqual([good.state, good.fatal, good.login], ['ok', false, 'octo']);
  assert.match(githubTokenVerdict({ status: 200, scopes: null, body: { login: 'o' } }).detail, /fine-grained/);
  assert.match(githubTokenVerdict({ status: 200, scopes: 'repo, read:user, project', body: {} }, { status: 200, sso: 'partial-results; organizations=1,2' }).detail, /single sign-on/);
  assert.equal(githubTokenVerdict({ status: 0 }).state, 'unreachable');
  assert.match(read('github-token.mjs'), /scopes=repo,read:user,project/, 'the link asks for project, not read:project');
  assert.doesNotMatch(read('connections.mjs') + read('secrets.ts') + read('secret-prompt.ts'), /read:project/);
});

// Onboarding P3 replaced the GitHub step with the connect sheet: a save follows an accepted check, and nothing else.
test('the GitHub ask saves nothing GitHub has not answered for', () => {
  const sheet = read('components/connect/ConnectSheet.vue');

  assert.match(sheet, /if \(outcome\.state === 'ok' && \(outcome\.canSave \|\| outcome\.signedIn\)\) \{\n\s+await this\.save\(outcome\);/);
  assert.match(read('secret-owner.ts'), /application\/strategic-merge-patch\+json/);
});

// ── 8. Who can use Dev: held until phase 2 (the person's decision, 2026-11-27) ───────────────

test('nothing in the page can make or bind a role that grants Dev: the GlobalRole code is gone, and the copy says administrators only', () => {
  const page = fs.readdirSync(PKG, { recursive: true })
    .filter((f) => /\.(ts|vue|mjs)$/.test(f) && !/node_modules|\.generated\.ts$|^tests\/|^dev-api\/|^ext-api\/|^ui-aggregator-api\/|^seed\/|^agent-seed\//.test(f));
  const making = page.filter((f) => /management\.cattle\.io\.globalroles(?!binding)|dev-extension-user|applyAccessChoice/.test(read(f)));

  assert.deepEqual(making, [], 'no page code names the Dev user role or a GlobalRole write');
  assert.equal(fs.existsSync(path.join(PKG, 'access-role.mjs')), false);
  assert.equal(fs.existsSync(path.join(PKG, 'access.ts')), false);
  assert.match(read('pages/Setup.vue'), /Only Rancher administrators can use Dev on this Rancher for now\. Per-person access is coming/);
  // P2's design 1.6: the card says administrators only, and promises nothing more.
  assert.match(read('components/setup/ClusterSetup.vue'), /Only Rancher administrators can use Dev on this Rancher for now\./);
  assert.doesNotMatch(read('components/setup/ClusterSetup.vue') + read('setup-status.mjs'), /Dev user role|opens by itself within/);
  for (const file of ['connections.mjs', 'secret-prompt.ts']) {
    assert.doesNotMatch(read(file), /which Rancher administrators can read|Stored privately|never shared with other users/, `${ file } says only what is true of who can read a token`);
  }
  assert.match(read('connections.mjs'), /Saved to your own Secret on this Rancher\. Its administrators and Dev\\'s agents can read it\./);
});

// ── 9. The status chip became the inbox: its tests are in notify-inbox.test.mjs ──

// ── 10. What the page no longer does ─────────────────────────────────────────────────────────

test('nothing opens by itself: Quick Start only for ?setup=1, closable; no "Nothing can fail"; no install-local in the UI', () => {
  const shell = read('pages/DevShell.vue');
  const check = shell.slice(shell.indexOf('checkQuickSetup() {'), shell.indexOf('\n    },\n', shell.indexOf('checkQuickSetup() {')));

  assert.doesNotMatch(check, /setSecretKeys|readPrefs|setupDone/);
  assert.match(check, /q\.setup === '1'/);
  // Onboarding P3: Quick Start is gone; ?setup=1 opens the one GitHub ask, which is closable like every ask.
  assert.equal(fs.existsSync(path.join(PKG, 'components/QuickSetupModal.vue')), false);
  assert.match(check, /void askFor\('github'\);/);
  for (const file of ['pages/DevShell.vue', 'components/setup/ClusterSetup.vue', 'components/connect/ConnectSheet.vue']) {
    assert.doesNotMatch(read(file), /Nothing can fail/);
  }
  assert.doesNotMatch(read('release-install.ts').split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n'), /install-local/);
});

test('admin is asked once management has loaded, never assumed; only an admin\'s page installs, and a fresh cluster waits for Set up now', () => {
  const product = read('product.ts');
  const gate = read('install-gate.ts');

  assert.doesNotMatch(product, /let admin = true|admin = true/);
  assert.match(gate, /whenManagementReady\(store, \(\) => \{/);
  assert.match(gate, /\} catch \{\n\s+admin = false;/);
  assert.match(product, /whenInstallAllowed\(\(\) => \{\n\s+installDevResources\(store\)/);
  // P2's R11: the agent waits for the Cluster check (the dry run of its pod) before it is created.
  assert.match(read('main.ts'), /whenInstallAllowed\(async\(\) => \{\n[\s\S]*?if \(!\(await whenClusterChecked\(\)\)\) \{\n\s+return;\n\s+\}\n\s+setInstallStep\('agent', 'running'\);\n\s+ensureAgent\(\)/);
  assert.doesNotMatch(read('main.ts'), /whenLoggedIn\(\(\) => \{\n\s+setInstallStep\('agent'/);
  assert.match(gate, /return Number\(e\?\.status\) !== 404;/, 'only a missing dev-api Deployment asks for consent');
  // P2: the consent card's items come from install-objects.mjs, which the installers' own builders feed.
  assert.match(read('install-objects.mjs'), /An agent pod with full control of this cluster/);
  assert.match(read('install-objects.mjs'), /privileged and bound to cluster-admin/);
});

// ── 11. The queue's login without a second read of the queue ─────────────────────────────────

test('the queue login comes from the shared watch\'s frame, and the queue is read only when no frame comes', async() => {
  const { queueLoginOnce } = await import('../queue-login.mjs');
  const timers = [];
  const later = (fn) => {
    timers.push(fn);

    return timers.length;
  };
  const cancel = (id) => {
    timers[id - 1] = null;
  };
  let reads = 0;
  let stops = 0;
  let deliver = null;
  const watch = (cb) => {
    deliver = cb;

    return () => {
      stops++;
    };
  };
  const readQueue = () => {
    reads++;

    return Promise.resolve({ work: { login: 'from-read' } });
  };

  // A page with My Work open: the watch hands the held frame, and nothing reads the queue.
  const first = queueLoginOnce({ watch, read: readQueue, later, cancel });

  deliver({ work: null, standing: { state: 'setup' } });
  deliver({ work: { login: 'octo' } });
  assert.equal(await first, 'octo');
  assert.equal(reads, 0, 'no read of its own');
  assert.equal(stops, 1, 'the watch is let go');
  assert.equal(timers[0], null, 'the fallback is cancelled');

  // A page without it and no frame: one read when the wait runs out.
  const second = queueLoginOnce({ watch, read: readQueue, later, cancel });

  timers[1]();
  assert.equal(await second, 'from-read');
  assert.equal(reads, 1);
  assert.equal(stops, 2);
  assert.doesNotMatch(read('setup-status.ts'), /my-work\/queue/, 'setup-status never fetches the queue by its path');
});

// ── 12. Integration asks: once, to their own person, in one tab, never after Later or a refresh (M2) ──

test('an ask prompts once, in one tab that can be seen, whoever asked (one person for now), and never after Later or when connected', () => {
  const asks = [
    { service: 'jira', owner: 'other', at: '2026-11-27T10:00:00Z' },
    { service: 'confluence', owner: '', at: '2026-11-27T10:01:00Z' },
  ];
  const steps = [{ id: 'confluence', state: 'todo' }, { id: 'jira', state: 'todo' }];
  let map = {};
  const ctx = (over = {}) => ({
    visible: true, steps, answered: (key) => answeredHas(map, key), ...over,
  });

  assert.equal(askToPrompt(asks, ctx()).service, 'confluence', 'the newest, and an ask from the drawer (no owner) reaches the person');
  assert.equal(askToPrompt(asks, ctx({ visible: false })), null, 'not in a hidden tab');
  map = answeredSet(map, `ask:${ askId(asks[1]) }`, 'tab-1', 1);
  map = answeredRead(JSON.stringify(map));
  assert.equal(askToPrompt(asks, ctx()).service, 'jira', 'asked once: the next one, not that one again after a refresh or in another tab');
  map = {};
  assert.equal(askToPrompt([asks[1]], ctx({ steps: [{ id: 'confluence', later: true }] })), null, 'put off with Later');
  assert.equal(askToPrompt([asks[1]], ctx({ steps: [{ id: 'confluence', state: 'done' }] })), null, 'already connected');
  const shell = read('pages/DevShell.vue');

  assert.match(shell, /markAnswered\(key, mine\);\n\s+await new Promise\(\(resolve\) => setTimeout\(resolve, 250\)\);\n\n\s+return answeredStored\(\)\[key\]\?\.fp === mine;/, 'one tab claims it before prompting');
  assert.match(shell, /if \(at && await this\.claim\(`ask:vpn:\$\{ at \}`\)\) \{/, 'the VPN login the same way');
  assert.match(shell, /if \(at && await this\.claim\(`ask:github-signin:\$\{ at \}`\)\) \{/, 'and the shared browser\'s sign-in');
});

test('dev-api keeps every ask, a drawer conversation\'s with no owner included, and refuses an unknown service', () => {
  const now = Date.parse('2026-11-27T10:00:00Z');

  assert.equal(credentialAskAdd([], { service: 'confluence', owner: '' }, now).length, 1, 'no ask is dropped for want of an owner (19a)');
  assert.equal(credentialAskAdd([], { service: 'nope', owner: 'me' }, now), null);
  const one = credentialAskAdd([], { service: 'confluence', owner: 'me', reason: 'r' }, now);
  const again = credentialAskAdd(one, { service: 'confluence', owner: 'me', reason: 'r2' }, now + 1000);

  assert.equal(again.length, 1, 'a retry asks once');
  assert.equal(credentialAskList(again, now + 25 * 60 * 60_000).asks.length, 0, 'kept a day');
});

test('the answers store: kept per person as text, capped, and unreadable text is none', () => {
  let map = {};

  for (let i = 0; i < ANSWERED_KEEP + 5; i++) {
    map = answeredSet(map, `k${ i }`, 'x', i);
  }
  assert.equal(Object.keys(map).length, ANSWERED_KEEP);
  assert.equal(answeredHas(map, 'k0'), false, 'the oldest go first');
  assert.deepEqual(answeredRead('not json'), {});
  assert.equal(answeredHas({ a: { fp: '1' } }, 'a', '2'), false);
  assert.match(read('answered.ts'), /answeredState\.map = answeredSet\(answeredStored\(\), id, fp, Date\.now\(\)\);/, 'written onto what is stored, so another tab\'s answer is kept');
});

// ── 13. Live differs from stable (the person, 2026-11-27) ─────────────────────────────────────

test('live differs when its checkout has uncommitted changes or its commit is not the installed release\'s, and only while it serves', () => {
  const release = {
    version: '0.3.863', sha: 'bbb', history: [{ version: '0.3.862', sha: 'aaa' }, { version: '0.3.863', sha: 'bbb' }],
  };
  const live = (build) => ({ build: { serving: 5, ...build }, release });

  assert.equal(liveReleaseSha(release, '0.3.862'), 'aaa');
  assert.equal(liveReleaseSha(release, '0.3.863'), 'bbb');
  assert.equal(liveDiffers(live({ sha: 'aaa', dirty: false }), '0.3.862').differs, false, 'live is the installed release');
  assert.match(liveDiffers(live({ sha: 'aaa', dirty: true }), '0.3.862').why, /uncommitted changes/);
  assert.match(liveDiffers(live({ sha: 'bbb', dirty: false }), '0.3.862').why, /commits after 0\.3\.862/);
  assert.equal(liveDiffers(live({ sha: 'zzz', dirty: false }), '0.3.700').differs, false, 'an installed release whose commit is unknown says nothing');
  assert.equal(liveDiffers({ build: { serving: 0, dirty: true }, release }, '0.3.862').differs, false, 'nothing served, nothing to try');
  const shell = read('pages/DevShell.vue');

  // The pulse is the only visual signal (the person, 2026-11-27: "the pulsing is sufficient"); the labels say why.
  assert.doesNotMatch(shell + read('components/LiveMenu.vue'), /live-differs"|switch-differs|open-differs/, 'no dot');
  assert.match(read('inbox.ts'), /watchApi\('\/live', \(record: Json\) => \{\n\s+src\.live = record \|\| null;\n\s+\}, \{ every: LIVE_FEED_EVERY_MS \}\);/, 'the /live watch an admin tab already has, not a new poll');
});

test('every agent-starting entry point asks for setup first, and forks say why they do not', () => {
  for (const [file, re] of [
    ['components/WorkspaceRail.vue', /async focusAsk\(\) \{\n\s+if \(!this\.conversations\.length\) \{\n[^\n]*\n\s+if \(!await requireSetup\(\['agent'\]/],
    ['components/code/CodeDiscussion.vue', /requireSetup\(\['agent'\]/], ['focus-agent.ts', /requireSetup\(\['agent'\]/],
    ['components/focus/FocusCard.vue', /requireSetup\(\['agent'\]/], ['components/focus/ChangeSet.vue', /requireSetup\(\['agent'\]/],
    ['components/focus/ReviewPass.vue', /requireSetup\(\['agent'\]/], ['components/DevSidebar.vue', /requireSetup\(\['agent'\]/],
  ]) {
    assert.match(read(file), re, file);
  }
  for (const file of ['components/WorkspaceRail.vue', 'components/AgentPanel.vue', 'components/GlobalConversations.vue']) {
    assert.match(read(file), /Not gated on setup: a fork continues a conversation whose CLI already ran/, file);
  }
  assert.match(read('secret-prompt.ts'), /github: +\{ id: 'github' \}/, '?prompt-secret=github is the GitHub ask, checked with GitHub');
  assert.match(read('github-token-check.ts'), /signal:  stop\.signal,/, 'the GitHub check gives up');
  // A preview's Retry setup (P2: the split button's pick) changes nothing.
  assert.match(read('components/setup/ClusterSetup.vue'), /async pickProgress\(id\) \{\n\s+if \(this\.preview\) \{\n\s+return;/);
  assert.match(read('pages/Focus.vue'), /<InboxBell \/>/, 'the Focus deck has the inbox');
});

// ── 14. Focus's "Ask the agent" on a workspace card (round 3) ──────────────────────────────────

test('Focus asks for setup only when a workspace card\'s question would start the workspace\'s first conversation', async() => {
  const { stripTypeScriptTypes } = await import('node:module');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'focus-agent-'));
  const calls = [];

  // The roads, stubbed: whether the workspace has conversations, and what the gate answers, are the test's.
  fs.writeFileSync(path.join(dir, 'reviews.mjs'), `
export const listConversations = async (ws) => { globalThis.fa.calls.push('list ' + ws); if (globalThis.fa.listFails) throw new Error('no'); return globalThis.fa.held; };
export const openConversation = async (ws) => { globalThis.fa.calls.push('open ' + ws); return { id: 'p-' + ws + '-1' }; };
export const sayInConversation = async (c, p) => { globalThis.fa.calls.push('say ' + c.id + ' ' + p); };
`);
  fs.writeFileSync(path.join(dir, 'agent.mjs'), `
export const agentSessions = async () => [];
export const startAgentSession = async () => 'agent-1';
export const queueSessionPrompt = async () => {};
`);
  fs.writeFileSync(path.join(dir, 'setup.mjs'), `
export const requireSetup = async (needs) => { globalThis.fa.calls.push('gate ' + needs.join()); return globalThis.fa.allow; };
`);
  fs.writeFileSync(path.join(dir, 'focus-agent.mjs'), stripTypeScriptTypes(read('focus-agent.ts'))
    .replace("from './reviews';", "from './reviews.mjs';").replace("from './agent';", "from './agent.mjs';")
    .replace("from './setup-status';", "from './setup.mjs';"));
  globalThis.fa = {
    calls, held: [], allow: false, listFails: false,
  };
  const { conversationFor, queueForLater } = await import(path.join(dir, 'focus-agent.mjs'));
  const task = { workspace: 'ws' };

  // No conversation yet, and the person cancels: nothing is made, and the caller is told.
  await assert.rejects(conversationFor(task), /coding agent is not set up/);
  await assert.rejects(queueForLater(task, 'hi'), /coding agent is not set up/);
  assert.deepEqual(calls, ['list ws', 'gate agent', 'list ws', 'gate agent']);
  // They finish it: the conversation is made, and the prompt goes in.
  calls.length = 0;
  globalThis.fa.allow = true;
  assert.deepEqual(await conversationFor(task), { id: 'p-ws-1', workspace: 'ws' });
  await queueForLater(task, 'hi');
  assert.deepEqual(calls, ['list ws', 'gate agent', 'open ws', 'list ws', 'gate agent', 'open ws', 'say p-ws-1 hi']);
  // One already there: no gate at all, since nothing new starts.
  calls.length = 0;
  globalThis.fa.allow = false;
  globalThis.fa.held = [{ id: 'p-ws-1' }];
  assert.deepEqual(await conversationFor(task), { id: 'p-ws-1', workspace: 'ws' });
  assert.deepEqual(calls, ['list ws', 'open ws']);
  // A list that cannot be read asks nothing, as before the gate.
  calls.length = 0;
  globalThis.fa.listFails = true;
  await conversationFor(task);
  assert.deepEqual(calls, ['list ws', 'open ws']);
  fs.rmSync(dir, { recursive: true, force: true });
  delete globalThis.fa;
});


test('live differing from stable pulses the switcher and the Live entries slowly, and holds still under reduced motion', () => {
  // Since 2026-11-27 the pulse is the design consult's unseen pulse (design/tokens.css `dev-unseen`, `dev-halo`): a
  // tint and halo that breathe every 2.4s, `--dev-unseen-cycles` times, and never the words' opacity.
  // The switcher and the bell breathe as bar controls (`dev-unseen-bar`, nextup-cards-v3.md §4), the menu's rows as rows.
  for (const [file, cls, keyframes] of [['ui/base/UiBrandButton.vue', 'ui-brand-button', 'dev-unseen-bar'], ['ui/base/UiIconButton.vue', 'ui-icon-btn', 'dev-unseen-bar'], ['ui/base/UiMenuItem.vue', 'ui-menu-item', 'dev-unseen']]) {
    const sfc = read(file);

    assert.match(sfc, /pulse: \{\n\s+type:    Boolean,\n\s+default: false,/, `${ file } takes pulse`);
    assert.match(sfc, new RegExp(`'${ cls }--pulse': pulse`), `${ file } draws it as a class`);
    assert.match(sfc, new RegExp(`animation:\\s+${ keyframes } 2\\.4s ease-in-out var\\(--dev-unseen-cycles\\);`), 'one cycle every 2.4s: well under three a second');
    assert.match(sfc, new RegExp(`@media \\(prefers-reduced-motion: reduce\\) \\{\\n(\\s+//[^\\n]*\\n)*\\s+\\.${ cls }--pulse[^{]*\\{\\n\\s+animation:\\s+none;`), 'no animation under reduced motion');
    assert.match(sfc, /var\(--dev-accent\)/, 'the accent that stays');
  }
  const catalog = JSON.parse(read('ui/catalog.json'));
  const entries = Object.values(catalog).flatMap((group) => (group && typeof group === 'object' ? Object.entries(group) : []));

  for (const name of ['UiBrandButton', 'UiIconButton', 'UiMenuItem']) {
    assert.ok(entries.some(([key, entry]) => key === name && entry.props?.includes('pulse')), `${ name } catalogs pulse`);
  }
  assert.match(read('pages/DevShell.vue'), /:pulse="pulse"\n\s+:aria-label="switcherLabel"/);
  const menu = read('components/LiveMenu.vue');

  assert.match(menu, /data-testid="dev-menu-live-switch"[\s\S]{0,200}:pulse="!!\(liveDiff && liveDiff\.differs\)"\n\s+:aria-label="liveDiff && liveDiff\.differs \? `Switch this tab to Dev Live\. \$\{ liveDiff\.why \}` : undefined"/);
  assert.match(menu, /data-testid="dev-menu-live-open"\n\s+:pulse="!!\(liveDiff && liveDiff\.differs\)"\n\s+:aria-label="liveDiff && liveDiff\.differs \? `Open Dev Live in a new tab\. \$\{ liveDiff\.why \}` : undefined"/);
});
