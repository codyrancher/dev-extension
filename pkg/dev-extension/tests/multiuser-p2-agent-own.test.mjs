// Multi-user phase 2, P2.13 part 2 and P2.7's panel: someone without an agent of their own (design B3, design review
// R2-B2, R2-S1 to R2-S3, R2-S9), the bell's items (design S1, S9, S10) and setupMine. The rules are plain .mjs and run
// here as they are; requireSetup's agent gate runs sliced out of setup-status.ts over stubs; the panel, Settings,
// the footer, the Automations page and the Tools page are read for where they draw what the rules answer. A run that did
// not run (design review W4) runs as server.mjs ships it, and the Assistant's count without a feed through feedOf.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  meRecordAgentOwn, meRecordPanel, meRecordPanelCopy, meRecordKeeps, ME_RECORD_PANEL_PREVIEWS,
} from '../me-record.mjs';
import { setupStatusOf, setupMine } from '../setup-status.mjs';
import {
  connectionGroups, CONNECTION_AGENT_ONLY, CONNECTION_ADOPTED_ONLY, CONNECTIONS,
} from '../connections.mjs';
import {
  inboxItems, inboxFinishedByTitle, INBOX_AGENT_ONLY, INBOX_ADMIN_ONLY,
} from '../inbox-items.mjs';
import { PERSON_SCOPE_AGENT_POD } from '../dev-api/person-scope.mjs';
import { serverPods } from './server-pods-rig.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-p2-agent-own-'));

process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

const A = {
  owner: 'local---u-a1', userId: 'u-a1', name: 'Alex Chen', agentPod: 'dev-agents/agent', moved: ['docs'],
};
const C = {
  owner: 'local---u-c3', userId: 'u-c3', name: 'Casey Lee', agentPod: '', moved: ['docs'], agentFor: 'Alex Chen',
};
const NOBODY = { ...C, agentFor: '' };

const install = (over = {}) => ({
  checked: true, phase: 'ready', devApiReachable: true, admin: true, steps: [], ...over,
});
const base = (over = {}) => ({
  install: install(), keys: ['GH_TOKEN'], github: { fatal: false, login: 'octo' }, prefs: { cli: 'claude' }, health: null, workspaces: [], owner: 'me', read: true, ...over,
});

test('agentOwn: GET /me\'s agentPod, true with no record, unknown until GET /me answers', () => {
  assert.equal(meRecordAgentOwn(A, true), true);
  assert.equal(meRecordAgentOwn(C, true), false, 'agentPod \'\' is no agent of one\'s own');
  assert.equal(meRecordAgentOwn(null, true), true, 'a dev-api older than R1 has no GET /me: everyone keeps the agent');
  assert.equal(meRecordAgentOwn(A, false), null, 'not known yet is neither (R2-S1)');
  assert.equal(meRecordAgentOwn(null, false), null);
});

test('setup: the Coding agent step only with an agent of one\'s own, and never while that is unknown', () => {
  const ids = (agentOwn) => setupStatusOf(base({ agentOwn })).steps.map((s) => s.id);

  assert.ok(ids(true).includes('agent'));
  assert.ok(ids(undefined).includes('agent'), 'left out, as before phase 2');
  assert.ok(!ids(false).includes('agent'), 'absent without an agent of one\'s own (B3)');
  assert.ok(!ids(null).includes('agent'), 'absent while GET /me loads, so it never flashes (R2-S1)');
  assert.equal(setupStatusOf(base({ agentOwn: false })).agentOwn, false);
  assert.equal(setupStatusOf(base({ agentOwn: false })).ready, true, 'the agent step was never required');
});

test('setup: finished once GET /me answers a record without finish', () => {
  assert.equal(setupStatusOf(base({ me: A })).finished, true);
  assert.equal(setupStatusOf(base({ me: { ...C, finish: 'needed' } })).finished, false);
  assert.equal(setupStatusOf(base({ me: null })).finished, false, 'no record: before phase 2, nothing changes');
});

test('setupMine: a workspace with no owner is nobody\'s, and the queue\'s owner counts only their own (F3.3)', () => {
  const ws = [{ owner: '' }, { owner: 'local---u-a1' }, { owner: 'local---u-c3' }, { owner: 'local---u-c3' }];

  assert.equal(setupMine({ workspaces: ws, owner: 'local---u-a1', queue: { login: 'alex' }, github: { login: 'alex' } }), 1);
  assert.equal(setupMine({ workspaces: ws, owner: 'local---u-c3' }), 2);
  assert.equal(setupMine({ workspaces: [{ owner: '' }], owner: 'local---u-a1', queue: { login: 'alex' }, github: { login: 'alex' } }), 0, 'mutation: counting unowned as the cluster owner\'s');
  // C's workspaces never complete A's first step.
  assert.equal(setupStatusOf(base({ workspaces: [{ owner: 'local---u-c3' }], owner: 'local---u-a1' })).steps.find((s) => s.id === 'first-work').state, 'todo');
});

test('Connections: Claude Code, the GitHub browser session and the VPN are absent without an agent of one\'s own', () => {
  const states = {
    github: { set: true }, agent: { set: true }, vpn: { set: true }, browser: { signedIn: true }, jira: { set: true },
  };
  // Phase 2's someone else has no agent of their own, and so is not the adopted agent's person either (since phase 3 the
  // browser and the VPN follow `adopted`, multiuser-p3-your-rows.test.mjs).
  const ids = (agentOwn) => {
    const g = connectionGroups(states, { admin: true, agentOwn, adopted: agentOwn });

    return [...g.yours, ...g.fold, ...g.shared, ...g.lab].map((r) => r.id);
  };

  assert.deepEqual([...CONNECTION_AGENT_ONLY, ...CONNECTION_ADOPTED_ONLY], ['agent', 'browser', 'vpn']);
  for (const id of [...CONNECTION_AGENT_ONLY, ...CONNECTION_ADOPTED_ONLY]) {
    assert.ok(ids(true).includes(id), `${ id } for the agent's own person`);
    assert.ok(!ids(false).includes(id), `${ id } absent for someone else (B3)`);
    assert.ok(!ids(null).includes(id), `${ id } absent while unknown (R2-S1)`);
  }
  assert.ok(ids(false).includes('github') && ids(false).includes('jira'), 'their own connections stay');
  assert.ok(!connectionGroups(states, { admin: true, agentOwn: false }).services.some((g) => g.id === 'agent'), 'no Coding agent group');
  // The row's words hold for the one person who sees it: only their work runs on it (design review phase 2, W3).
  const agent = [...connectionGroups(states, { admin: true, agentOwn: true }).yours, ...connectionGroups(states, { admin: true, agentOwn: true }).fold].find((r) => r.id === 'agent');

  assert.equal(CONNECTIONS.agent.why, 'Your conversations, fixes and reviews run on it.');
  assert.doesNotMatch(`${ CONNECTIONS.agent.what } ${ CONNECTIONS.agent.why }`, /other people|everyone|this Rancher/i);
  assert.ok(agent, 'the row is drawn for the agent\'s own person');
});

test('the bell: without an agent of one\'s own, none of the three agent kinds (R2-S3)', () => {
  const src = (agentOwn) => ({
    install:  install(),
    setup:    { steps: [{ id: 'agent', state: 'todo', label: 'Sign Claude Code in', detail: 'Claude Code is signed out.' }] },
    asks:     [{ service: 'vpn', at: '2026-12-10T00:00:00Z' }, { service: 'jira', at: '2026-12-10T00:00:00Z' }],
    vpn:      { at: '2026-12-10T00:00:00Z' },
    signin:   { at: '2026-12-10T00:00:00Z' },
    agentOwn,
    adopted:  agentOwn,
    now:      Date.parse('2026-12-10T01:00:00Z'),
  });
  const ids = (agentOwn) => inboxItems(src(agentOwn)).map((i) => i.id);

  for (const id of ['cli', 'vpn', 'ask-vpn', 'github-signin']) {
    assert.ok(ids(true).includes(id), `${ id } for the agent's own person`);
    assert.ok(!ids(false).includes(id), `${ id } absent for someone else`);
    assert.ok(!ids(null).includes(id), `${ id } absent while unknown`);
  }
  assert.ok(ids(undefined).includes('cli'), 'left out, as before phase 2');
  assert.ok(ids(false).includes('ask-jira'), 'their own asks stay');
  assert.ok(INBOX_AGENT_ONLY.includes('cli'));
});

test('the bell: services, setup, the version and the agent sign-in only for administrators', () => {
  const src = (admin) => ({
    install: install({ admin, steps: [{ id: 'agent', label: 'The agent pod', status: 'failed', reason: 'x' }] }),
    health:  { services: [{ id: 'external-services-api', label: 'External services', state: 'down', reason: 'x' }], people: [{ owner: 'local---u-c3', name: 'Casey Lee', storeReadable: false }] },
    setup:   { steps: [{ id: 'agent', state: 'todo', label: 'Sign Claude Code in', detail: 'Claude Code is signed out.' }] },
    version: { id: 'dev-version', group: 'fyi', title: 'Workbench 1.2.3 is available.', fp: '1.2.3' },
    now:     Date.now(),
  });
  const admin = inboxItems(src(true)).map((i) => i.id);
  const other = inboxItems(src(false)).map((i) => i.id);

  for (const id of ['setup-agent', 'service-external-services-api', 'dev-version', 'cli', 'people-local---u-c3']) {
    assert.ok(admin.includes(id), `${ id } for an administrator`);
    assert.ok(!other.includes(id), `${ id } not for anyone else`);
    assert.ok(INBOX_ADMIN_ONLY.test(id));
  }
});

test('the bell: no github-default, before Finish or after (design S1; R2, P2.15: every queue is its person\'s own)', () => {
  const ids = (finished) => inboxItems({ install: install(), setup: { steps: [], sharedStoreConflict: true, finished }, now: Date.now() }).map((i) => i.id);

  assert.ok(!ids(false).includes('github-default'));
  assert.ok(!ids(true).includes('github-default'));
  assert.doesNotMatch(read('inbox-items.mjs'), /sharedStoreConflict|'github-default'|setup-github/);
  assert.doesNotMatch(read('inbox.ts'), /setup-github|#queue/);
});

test('the bell: the FYI when someone else finished the update, in its update and setup forms (S9, R3-B1)', () => {
  const by = (setup) => ({ ...C, finishedBy: { owner: A.owner, name: 'Alex Chen', setup } });
  const fyi = (me) => inboxItems({ install: install(), me, now: Date.now() }).find((i) => i.id === 'finished-by');

  assert.equal(fyi(by(false)).title, 'Alex Chen finished Workbench\'s update. The work that was here is yours.');
  assert.equal(fyi(by(false)).group, 'fyi');
  assert.equal(fyi(by(true)).title, 'Alex Chen finished setting up Workbench. The agent here acts as you.');
  assert.ok(!/update/i.test(fyi(by(true)).title), 'the setup form never says update (R3-B1)');
  assert.equal(fyi(C), undefined, 'none without finishedBy');
  assert.equal(inboxFinishedByTitle({ ...A, finishedBy: { owner: A.owner, name: 'Alex Chen', setup: false } }), '', 'never for the person themself');
  assert.notEqual(fyi(by(false)).fp, fyi(by(true)).fp);
});

test('the bell: a Blocking item for each person whose connections cannot be read (S10)', () => {
  const items = inboxItems({
    install: install(),
    health:  { people: [{ owner: 'local---u-c3', name: 'Casey Lee', storeReadable: false }, { owner: 'local---u-a1', name: 'Alex Chen', storeReadable: true }] },
    now:     Date.now(),
  });
  const people = items.filter((i) => i.id.startsWith('people-'));

  assert.equal(people.length, 1);
  assert.equal(people[0].title, 'Workbench can\'t read Casey Lee\'s connections, so their GitHub, Jira and Confluence calls fail.');
  assert.equal(people[0].group, 'blocking');
  assert.deepEqual(people[0].action, { id: 'retry', label: 'Try again' });
  assert.equal(people[0].dismissible, false);
});

test('the panel: agentFor names the agent\'s person, never the viewer, and \'\' is the waiting state (R2-B2)', () => {
  const other = meRecordPanel({ me: C, known: true });

  assert.deepEqual(other, { state: 'other', name: 'Alex Chen' });
  const copy = meRecordPanelCopy(other);

  assert.equal(copy.line, 'Your own agent isn\'t on this Rancher yet.');
  assert.equal(copy.fix, 'The agent here acts as Alex Chen, with their access, so it takes work only from them. You get an agent of your own in a later update.');
  assert.ok(!copy.fix.includes(C.name), 'mutation: <Name> from GET /me\'s name says the viewer\'s own');
  assert.ok(!copy.fix.includes(C.userId) && !copy.fix.includes('u-a1'), 'never an id');
  assert.equal(copy.tone, 'info');
  assert.equal(copy.face, undefined, 'B3\'s line has no press');

  const waiting = meRecordPanel({ me: NOBODY, known: true });

  assert.deepEqual(waiting, { state: 'waiting', setup: false });
  assert.deepEqual(meRecordPanelCopy(waiting), {
    tone: 'warn', line: 'The agent is waiting for Workbench\'s update to be finished.', fix: 'Nothing here is lost.', face: { id: 'finish', label: 'Finish the update' },
  });
  const setup = meRecordPanelCopy(meRecordPanel({ me: { ...NOBODY, finish: 'setup' }, known: true }));

  assert.equal(setup.line, 'The agent is waiting for Workbench\'s setup to be finished.');
  assert.equal(setup.fix, 'That step says whose the agent is.');
  assert.equal(setup.face.label, 'Finish setting up');
  assert.ok(![setup.line, setup.fix, setup.face.label].some((w) => /update/i.test(w)), 'the setup form never says update (R3-B1)');
});

test('the panel: the agent\'s own person, unknown, a failed read, and health\'s update.finish', () => {
  assert.deepEqual(meRecordPanel({ me: A, known: true, finish: 'needed' }), { state: 'own' }, 'A in R1 before Finish keeps today\'s panel');
  assert.deepEqual(meRecordPanel({ me: null, known: true }), { state: 'own' }, 'a dev-api older than R1');
  assert.deepEqual(meRecordPanel({ known: false }), { state: 'unknown' }, 'nothing agent-only before GET /me settles');
  assert.deepEqual(meRecordPanel({ known: false, tried: true }), { state: 'own' }, 'dev-api down never hides the person\'s conversations');
  assert.deepEqual(meRecordPanel({ known: false, tried: true, finish: 'needed' }), { state: 'waiting', setup: false });
  assert.deepEqual(meRecordPanel({ known: false, tried: true, finish: 'setup' }), { state: 'waiting', setup: true });
  assert.deepEqual(meRecordPanel({ me: NOBODY, known: true, finish: 'setup' }), { state: 'waiting', setup: true });
  assert.equal(meRecordPanelCopy({ state: 'own' }), null);
  assert.equal(meRecordPanelCopy({ state: 'unknown' }), null);
});

test('the panel: ?drawer-preview=waiting and waiting-setup draw the waiting state over any record, and read nothing', () => {
  assert.deepEqual(ME_RECORD_PANEL_PREVIEWS, ['waiting', 'waiting-setup']);
  assert.deepEqual(meRecordPanel({ me: A, known: true, preview: 'waiting' }), { state: 'waiting', setup: false });
  assert.deepEqual(meRecordPanel({ me: A, known: true, preview: 'waiting-setup' }), { state: 'waiting', setup: true });
  assert.deepEqual(meRecordPanel({ me: A, known: true, preview: 'empty' }), { state: 'own' });
  const panel = read('components/AgentPanel.vue');
  const finish = panel.slice(panel.indexOf('    finishFromPanel() {'), panel.indexOf('\n    },', panel.indexOf('    finishFromPanel() {')));

  // A preview's Finish the update opens nothing, and since decision 17 nobody's but an administrator's does.
  assert.match(finish, /if \(DRAWER_PREVIEW \|\| !isAdminUser\(this\.\$store\.getters\)\) \{\s*return;/, 'a preview\'s Finish the update opens nothing');
  const open = panel.slice(panel.indexOf('    setOpen(open'), panel.indexOf('    startAgent() {'));
  const early = open.indexOf('if (ME_RECORD_PANEL_PREVIEWS.includes(DRAWER_PREVIEW) || this.whose.state === \'no-access\') {');

  assert.ok(early > 0 && early < open.indexOf('followAssistant()') && early < open.indexOf('readMe()'), 'and opening it reads and follows nothing');
});

test('the panel draws only the line for anyone else, and starts nothing: no conversations read, no credential minted', () => {
  const panel = read('components/AgentPanel.vue');
  const template = panel.slice(panel.indexOf('<template>'));

  assert.match(template, /<Box v-if="agentOwn">\s*<SplitButton\s+label="New conversation"/, 'New conversation is the agent\'s own');
  assert.match(template, /v-if="whoseCopy"[\s\S]*?<UiStatusLine\s+:state="whoseCopy.tone"\s+strong/);
  assert.match(template, /v-else-if="agentOwn"\s+fill\s+scroll="y"\s+data-testid="assistant-scroller"/, 'the composer, the feed and Other things to ask only for the agent\'s person');
  assert.match(panel, /return this\.phoneChat && this\.agentOwn \? this\.byId\(this\.phoneChat\) : null;/, 'no conversation dialog for anyone else');
  const watcher = panel.slice(panel.indexOf('    agentOwn(own) {'), panel.indexOf('\n    },', panel.indexOf('    agentOwn(own) {')));

  assert.match(watcher, /this\.sessions = \[\];/, 'and no conversation tab');
  const start = panel.slice(panel.indexOf('    startAgent() {'), panel.indexOf('    finishFromPanel() {'));

  assert.match(start, /!this\.agentOwn/, 'the conversations and the mint wait on the agent being the person\'s own');
  assert.match(start, /this\.refresh\(/);
  const open = panel.slice(panel.indexOf('    setOpen(open'), panel.indexOf('    startAgent() {'));

  assert.ok(!/this\.refresh\(/.test(open), 'opening reads nothing until startAgent decides');
  assert.match(open, /this\.startAgent\(\)/);
});

test('credential.ts mints only for the person GET /me names as the agent\'s', () => {
  const cred = read('credential.ts');
  const ensure = cred.slice(cred.indexOf('export async function ensureAgentCredential('), cred.indexOf('export async function readAgentCredential('));
  const guard = ensure.indexOf('if (!await mintsForThisPerson())');

  assert.ok(guard > 0, 'the guard');
  assert.ok(guard < ensure.indexOf('await mintToken()'), 'before the mint');
  assert.ok(guard < ensure.indexOf('writeKept(MINTED_KEY'), 'and before this tab claims it');
  assert.match(cred, /return meRecordAgentOwn\(meNow\.record, meNow\.known\) === true;/, 'unknown mints nothing');
});

test('Settings\' Agent CLI, the footer\'s plan bars and the Automations line follow agentOwn', () => {
  assert.match(read('pages/Settings.vue'), /<Section\s+v-if="agentOwn === true"\s+id="cli"/);
  const meters = read('components/UsageMeters.vue');

  assert.match(meters, /return meRecordAgentOwn\(meNow\.record, meNow\.known\) === true;/);
  assert.match(meters, /const plans = this\.agentOwn \? \[plan\('claude'/, 'the node\'s bars stay');
  const agents = read('pages/Agents.vue');

  assert.match(agents, /return whose\.state === 'other' \? meRecordPanelCopy\(whose\) : null;/, 'B3\'s line, with the same words, only for someone else\'s agent');
  assert.match(agents, /data-testid="agents-new"/, 'New automation stays');
  // Since R2 (P2.15) Setup has no queue-owner section at all: every person's queue is their own.
  assert.doesNotMatch(read('pages/Setup.vue'), /id="queue"|secret-owner|owners/);
});

/** A top-level declaration of dev-api/server.mjs, as it ships: a function to its closing brace, or one line. */
function serverPart(head) {
  const server = read('dev-api/server.mjs');
  const start = server.indexOf(`\n${ head }`) + 1;

  assert.ok(start > 0, head);

  return head.startsWith('const ') ? server.slice(start, server.indexOf('\n', start)) : server.slice(start, server.indexOf('\n}\n', start) + 2);
}

/**
 * startAutoRun's two ways of not running and updateAutoRun's Assistant hook, as they ship, over a person (`theirs`, the
 * agent is theirs or not), a credential answer (`missing`) and a store that records every Assistant message.
 */
function runRig({ person, missing = '' }) {
  const runs = [{ id: 'r1', automation: 'review-mine', state: 'starting', note: '' }];
  const said = [];
  // Since multi-user P3.4 a run goes to its person's own pod, or the adopted pod for the adopted person: by the shipped
  // routing, and agentIsTheirs as it ships, so whose agent it is comes from `person` alone.
  const pods = serverPods({ person });
  const stubs = {
    ...pods.stubs,
    PERSON_SCOPE_AGENT_POD,
    partsOwner:      () => person.owner,
    autoRuns:        () => runs,
    autoSaveRuns:    () => {},
    assistantChange: (change) => said.push(change({ messages: [] })),
    upsertMessage:   (doc, m) => m,
    runMessage:      (run) => ({ key: run.id, state: run.state }),
    autoPath:        (...parts) => path.join(dir, 'auto', ...parts),
    AUTO_DIR_IN_AGENT: '/workspace/.automations',
    fs,
    path,
    agentPod:        async() => ({ metadata: { namespace: 'dev-agents', name: 'agent-0' } }),
    autoCredential:  async() => missing,
    wsPersonId:      async() => '',
  };
  const names = Object.keys(stubs);
  // eslint-disable-next-line no-new-func
  const fns = new Function(...names, [
    serverPart('const AUTO_SKIPPED = '), serverPart('const AUTO_NOT_THEIRS = '), serverPart('const AGENT_PREFIX = '), serverPart('const AUTO_POD_WAIT_MS = '),
    pods.code, serverPart('function agentIsTheirs('), serverPart('function autoDirInPod('), serverPart('async function autoPodFor('),
    serverPart('function assistantRunMoved('), serverPart('function updateAutoRun('), serverPart('async function startAutoRun('),
    'return { startAutoRun, updateAutoRun, AUTO_NOT_THEIRS };',
  ].join('\n'))(...names.map((n) => stubs[n]));

  return { ...fns, runs, said };
}

test('a run that did not run (design review W4): `skipped`, "didn\'t run" in the idle tone over its note, and no Assistant message', async() => {
  const { runStateWord, runStateTone, RUN_LIVE_STATES } = await import('../automation-run-state.mjs');

  // Someone without an agent of their own: since multi-user P3.4 everyone with a record has one, so somebody with no
  // record yet. The state, the designer's note, and nothing said in the Assistant.
  const notTheirs = runRig({ person: { ...C, record: false } });

  await notTheirs.startAutoRun({ name: 'review-mine', action: 'agent' }, notTheirs.runs[0]);
  assert.deepEqual([notTheirs.runs[0].state, notTheirs.runs[0].note], ['skipped', 'Your own agent isn\'t on this Rancher yet.']);
  assert.ok(notTheirs.runs[0].endedAt);
  assert.deepEqual(notTheirs.said, [], 'no Assistant message for a run that did not run');
  // Without the person's credential in their own agent (F29.2): the same state, its own note, and nothing said either.
  const noCredential = runRig({ person: A, missing: 'Your agent is still installing its tools. Run it again in a minute.' });

  await noCredential.startAutoRun({ name: 'review-mine', action: 'script' }, noCredential.runs[0]);
  assert.deepEqual([noCredential.runs[0].state, noCredential.runs[0].note], ['skipped', 'Your agent is still installing its tools. Run it again in a minute.']);
  assert.deepEqual(noCredential.said, []);
  // A run that did run is still said: the hook is the same one.
  notTheirs.updateAutoRun('review-mine', 'r1', { state: 'done' });
  assert.deepEqual(notTheirs.said, [{ key: 'r1', state: 'done', owner: C.owner }]);
  // The page's words and tone for it, and it is not under way.
  assert.equal(runStateWord('skipped'), 'didn\'t run');
  assert.equal(runStateTone('skipped'), 'idle');
  assert.ok(!RUN_LIVE_STATES.includes('skipped'));
  assert.deepEqual(['failed', 'done', 'requested', 'running'].map((s) => [runStateWord(s), runStateTone(s)]), [['failed', 'error'], ['done', 'done'], ['queued', 'attention'], ['running', 'accent']]);
  assert.match(read('ui/tokens/index.ts'), /export const TONES = \[[^\]]*'idle'\]/);
  assert.match(read('ui/base/UiText.vue'), /&--tone-idle\s+\{ color: var\(--status-idle\); \}/);
  assert.match(read('ui/base/UiDot.vue'), /&--tone-idle\s+\{ background: var\(--status-idle\);/);
  // Wherever a run's state is drawn: the Last run cell ("didn't run 09:21:52 AM" over the note), the run list, RunLog.
  const tab = read('components/automations/AutomationsTab.vue');

  assert.match(tab, /:tone="runStateTone\(row\.last\.state\)"\n\s+>\n\s+\{\{ runStateWord\(row\.last\.state\) \}\}\n\s+<\/UiText>\n\s+<UiText\n\s+size="xs"\n\s+tone="muted"\n\s+>\n\s+\{\{ lastStamp\(row\.last\) \}\}[\s\S]{0,200}\{\{ lastNote\(row\.last\) \}\}/);
  assert.match(tab, /state: {3}runStateWord\(run\.state\),/);
  assert.equal((tab.match(/:tone="runStateTone\(row\.run\.state\)"/g) || []).length, 2, 'the run list\'s dot and word');
  const log = read('components/automations/RunLog.vue');

  assert.match(log, /\{ k: 'State', v: runStateWord\(r\.state\) \}/);
  assert.match(log, /:tone="runStateTone\(run\.state\)"\n\s+>\n\s+\{\{ runStateWord\(run\.state\) \}\}/);
  assert.match(log, /run\.state === 'failed' \|\| run\.state === 'skipped' \? 'No conversation was made\.'/);
  // The run list's word is runRows' `state`, runStateWord's already.
  assert.doesNotMatch(tab + log, /\{\{ (row\.last\.state|row\.run\.state|run\.state) \}\}/, 'no state drawn as its raw name');
});

test('no Assistant count on the panel\'s tab or the header while the panel has no feed (design review W4)', async() => {
  const { feedOf } = await import('../assistant-feed.mjs');
  // What C already has: one run message of the agent's person's time, unseen.
  const messages = [{
    key: 'run:r1', fp: '1', kind: 'automation-run', level: 'fyi', state: 'failed', at: new Date().toISOString(), updatedAt: new Date().toISOString(),
  }];

  assert.equal(feedOf(messages, {}).badge.count, 1, 'with a feed, as today');
  assert.deepEqual(feedOf(messages, {}, Date.now(), { feed: false }).badge, { count: 0, tone: 'neutral', pulse: false });
  assert.equal(feedOf([{ ...messages[0], level: 'asking' }], {}, Date.now(), { feed: false }).badge.count, 0, 'nor anything pressing');
  // Both counts are assistantView's badge, which has a feed only for the agent's own person, once GET /me has said.
  assert.match(read('assistant.ts'), /return feedOf\(assistantFeed\.messages, assistantMarks\(\), assistantFeed\.now, \{ feed: meRecordAgentOwn\(meNow\.record, meNow\.known\) === true \}\);/);
  assert.match(read('pages/DevShell.vue'), /assistantBadge\(\) \{\n\s+return assistantView\(\)\.badge;/);
  const panel = read('components/AgentPanel.vue');

  assert.match(panel, /feedView\(\) \{\n\s+return assistantView\(\);/);
  assert.match(panel, /v-if="feedView\.badge\.count( && !noAccess)?"[\s\S]{0,200}data-testid="assistant-tab-count"/);
});

test('Tools: the Browser card keeps its name and description; its status, sign-in line and face are the agent\'s person\'s (W5)', () => {
  const tools = read('pages/Tools.vue');

  // Since phase 3 the adopted agent's person's (decision 12), whose pod alone reaches the browser until phase 4.
  assert.match(tools, /adoptedAgent\(\) \{\n\s+return meRecordAdopted\(meNow\.record, meNow\.known\) === true;/, 'unknown draws none of them');
  assert.match(tools, /v-if="tool\.kind === 'browser' && adoptedAgent && browserBadge"\n\s+:tone="browserBadge\.tone"[\s\S]{0,120}data-testid="tools-browser-state"/, 'its status');
  assert.match(tools, /v-if="tool\.kind === 'browser' && adoptedAgent && browserFace"[\s\S]{0,300}testid="tools-browser-action"/, 'its face');
  assert.match(tools, /v-if="tool\.kind === 'browser' && adoptedAgent && \(browserComing \|\| browserDown \|\| sessionLine\.text\)"/, 'its lines, the sign-in line among them');
  // The name and the description are every card's, whoever reads them.
  assert.match(tools, /<Section\n\s+v-for="tool in tools"\n\s+:key="tool\.kind"\n\s+boxed\n\s+:title="tool\.label"/);
  assert.match(tools, /<UiText\n\s+as="p"\n\s+tone="muted"\n\s+>\n\s+\{\{ tool\.what \}\}/);
  assert.equal((tools.match(/tool\.kind === 'browser'/g) || []).length, 3, 'nothing else of the card is the browser\'s');
});

/** requireSetup and agentOwnNow, sliced out of setup-status.ts, over stubs that record what was asked. */
async function gateRig({ me, known, answers = me, hosted = true }) {
  const ts = read('setup-status.ts');
  const from = ts.indexOf('export async function requireSetup(');
  const to = ts.indexOf('/** A check answered this recently');
  const own = ts.slice(ts.indexOf('export async function agentOwnNow('), ts.indexOf('/** A check answered this recently'));
  const body = ts.slice(from, ts.indexOf('\n/**', from)).replace('import(\'./overlay\')', 'import(\'./overlay-stub.mjs\')');
  const n = Math.random().toString(36).slice(2);
  const rig = {
    asked: [], opened: 0, reads: 0, me, known,
  };

  globalThis[`muAgentOwn${ n }`] = rig;
  fs.writeFileSync(path.join(dir, 'overlay-stub.mjs'), 'export const openAssistant = () => { globalThis.muAgentOwnOpened = (globalThis.muAgentOwnOpened || 0) + 1; };\n');
  fs.writeFileSync(path.join(dir, `gate-${ n }.ts`), `
import { meRecordAgentOwn } from ${ JSON.stringify(pathToFileURL(path.join(PKG, 'me-record.mjs')).href) };
type Json = any;
type SetupNeed = string;
const it = globalThis.muAgentOwn${ n };
const meNow = { get record() { return it.me; }, get known() { return it.known; } };
const readMe = async() => { it.reads++; it.me = ${ JSON.stringify(answers) }; it.known = true; return it.me; };
const start = () => {};
const setupPromptHosted = () => ${ hosted };
const current = { checked: true, steps: [{ id: 'github', state: 'todo' }] };
const sources = { keys: [], health: null, prefs: {} };
const refreshSetupStatus = async() => current;
const openSetupPrompt = async(id: string) => { it.asked.push(id); return false; };
const promptForSecret = async(id: string) => { it.asked.push(id); return false; };
const requireAgentSignin = async() => { it.asked.push('agent'); return true; };
const requireAuthor = async() => { it.asked.push('author'); return true; };
const requireAws = async() => true;
const requireRancherOauth = async() => true;
const requireCertEmail = async() => true;
${ body }
${ own }
`);
  const mod = await import(pathToFileURL(path.join(dir, `gate-${ n }.ts`)).href);

  return { rig, requireSetup: mod.requireSetup };
}

test('requireSetup([\'agent\']): without an agent of one\'s own it opens the panel, asks nothing first, and answers false', async() => {
  globalThis.muAgentOwnOpened = 0;
  const { rig, requireSetup } = await gateRig({ me: C, known: true });

  assert.equal(await requireSetup(['github', 'agent'], 'Review'), false);
  assert.deepEqual(rig.asked, [], 'GitHub is never asked for a press that can\'t run (R2-S2)');
  assert.equal(globalThis.muAgentOwnOpened, 1, 'the panel opens on its Assistant tab');
});

test('requireSetup([\'agent\']): waits for GET /me while it loads (R2-S1), then asks as today for the agent\'s person', async() => {
  globalThis.muAgentOwnOpened = 0;
  const waiting = await gateRig({ me: null, known: false, answers: C });

  assert.equal(await waiting.requireSetup(['agent'], 'Fix CI'), false);
  assert.equal(waiting.rig.reads, 1, 'GET /me was read before deciding');
  assert.equal(globalThis.muAgentOwnOpened, 1);

  globalThis.muAgentOwnOpened = 0;
  const own = await gateRig({ me: A, known: true });

  assert.equal(await own.requireSetup(['github', 'agent'], 'Review'), false, 'GitHub not connected: asked and cancelled, as today');
  assert.deepEqual(own.rig.asked, ['github']);
  assert.equal(globalThis.muAgentOwnOpened, 0, 'the agent\'s own person never sees the line');

  const other = await gateRig({ me: C, known: true });

  assert.equal(await other.requireSetup(['github'], 'Save'), false, 'a press that needs no agent is asked as today');
  assert.deepEqual(other.rig.asked, ['github']);
});

test('the page\'s own lists keep every row until the record is finished, then the viewer\'s and unowned ones', () => {
  assert.equal(meRecordKeeps({ ...A, finish: 'needed' }, C.owner), true, 'before Finish, as today');
  assert.equal(meRecordKeeps(A, C.owner), false);
  assert.equal(meRecordKeeps(A, A.owner), true);
  assert.equal(meRecordKeeps(A, ''), true);
  assert.equal(meRecordKeeps(null, C.owner), true, 'no record: as today');
});

test('?inbox-preview= draws the FYI in both forms and the people item from fixtures, and its press does nothing', async() => {
  const { inboxPreview, INBOX_PREVIEWS } = await import('../inbox-items.mjs');
  const titles = (preview) => {
    const p = inboxPreview(preview);

    return inboxItems({ install: install(), me: p?.me, health: p?.people ? { people: p.people } : null, now: Date.now() })
      .filter((i) => i.id === 'finished-by' || i.id.startsWith('people-')).map((i) => i.title);
  };

  assert.deepEqual(INBOX_PREVIEWS, ['finished-by', 'finished-by-setup', 'people']);
  assert.deepEqual(titles('finished-by'), ['Alex Chen finished Workbench\'s update. The work that was here is yours.']);
  assert.deepEqual(titles('finished-by-setup'), ['Alex Chen finished setting up Workbench. The agent here acts as you.']);
  assert.deepEqual(titles('people'), ['Workbench can\'t read Casey Lee\'s connections, so their GitHub, Jira and Confluence calls fail.']);
  assert.equal(inboxPreview(''), null);
  assert.equal(inboxPreview('empty'), null);
  const inbox = read('inbox.ts');

  assert.match(inbox, /if \(PREVIEW && \/\^\(people-\|finished-by\$\)\/\.test\(String\(item\?\.id \|\| ''\)\)\) \{\s*return true;/);
});

test('Next up hands GET /me to its three builders, so another person\'s conversation is no card of the viewer\'s (F9.1)', () => {
  const widget = read('components/home/widgets/NextUpWidget.vue');
  const items = widget.slice(widget.indexOf('    items() {'), widget.indexOf('...mineItems('));

  assert.match(items, /const viewer = this\.meNow\.record;/);
  assert.equal((items.match(/\bviewer,/g) || []).length, 3, 'agentItems, discussionItems and workspaceItems');
});
