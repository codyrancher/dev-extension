// Multi-user phase 3, P3.11's rest and B's part of P3.12 (designs/multi-user/phase3-plan.md rev 1;
// reviews/phase3-plan-design.md 3.1 to 3.5, 4.2, 5.1 to 5.4, 6.3, 6.5 and 10): the agent's start, restart and waiting
// states in every place that draws them, the drawer for everyone with a record, the per-person meters, Create's cluster
// choice, the Go-back stop and the hold on the hand-off path.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  agentStartView, agentStartBody, agentStartWaiting, agentStartPreview, agentStartDownstream, AGENT_START_CARET_MAX, AGENT_START_SLOW_MS,
} from '../agent-start.mjs';
import { runStateOf, RUN_STATES, runSummary } from '../workspace-inventory.mjs';
import { goBackAgentsStopList, goBackAgentsStops } from '../go-back-agents.mjs';
import { finishUpdateSheet, finishUpdatePreview, FINISH_UPDATE_AGENT_STATES } from '../finish-update.mjs';
import { MIGRATE_P3_REGISTRY } from '../dev-api/migrate-p3.mjs';
import { releaseNotesForbiddenIn, RELEASE_NOTES_PERSON_FORBIDDEN } from '../release-notes.mjs';
import { agentItems, factsOf } from '../next-up.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const code = (text) => text.split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n');
const NOW = Date.parse('2026-12-11T12:00:00Z');
const at = (ms) => new Date(NOW - ms).toISOString();

/** GET /me/agent as A answers it, running, with `restart` as given. */
const agent = (o = {}) => ({
  pod: 'dev-u-u-dana/agent', adopted: false, state: 'running', reason: '', message: '', since: at(3_600_000), restart: { pending: false, workspaces: [], busy: [] }, ...o,
});
const busy = (kind, title, state = 'working', o = {}) => ({
  kind, id: `${ kind }-${ title.length }`, title, state, workspace: 'lte-issue-12345', ...o,
});

// ── Review 3.2: the waiting tab's body ──────────────────────────────────────────────────────────────────────────────

test('review 3.2: the waiting body says what the restart waits for, in each of the table\'s forms, with Restart now and its caret', () => {
  const waiting = (...items) => agentStartWaiting({ pending: true, workspaces: ['lte-issue-12345'], busy: items });

  assert.deepEqual(waiting(busy('conversation', 'Plan the release')), {
    state:       'waiting',
    icon:        '',
    title:       'Waiting to restart your agent',
    description: 'Your agent restarts to reach this workspace once Plan the release finishes. Restarting now stops it.',
    action:      { id: 'restart', label: 'Restart now', variant: 'danger' },
    caret:       [{
      id: 'open-conversation:conversation-16', label: 'Open Plan the release', kind: 'conversation', target: 'conversation-16', workspace: 'lte-issue-12345',
    }],
    composer: false,
  });
  assert.equal(waiting(busy('conversation', 'Plan the release', 'asking')).description, 'Your agent restarts to reach this workspace once you answer Plan the release. Restarting now stops it.');
  assert.equal(waiting(busy('run', 'Nightly triage', 'live')).description, 'Your agent restarts to reach this workspace once the Nightly triage run finishes. Restarting now stops it.');
  assert.equal(waiting(busy('conversation', 'A'), busy('conversation', 'Bb'), busy('run', 'Ccc')).description, 'Your agent restarts to reach this workspace once 2 conversations and 1 automation run are done. Restarting now stops them.');
  assert.equal(waiting(busy('run', 'A'), busy('run', 'Bb')).description, 'Your agent restarts to reach this workspace once 2 automation runs are done. Restarting now stops them.', 'a kind with none is left out');
  // At most five rows, newest first as dev-api lists them; the description still counts all of them.
  const many = agentStartBody(agentStartPreview('restart-waiting-many', NOW), { now: NOW, waits: true });

  assert.equal(AGENT_START_CARET_MAX, 5);
  assert.equal(many.caret.length, 5);
  assert.deepEqual(many.caret.map((r) => r.label), ['Open Plan the release', 'Open Fix the flaky e2e test', 'Open Review the cluster list change', 'Open Nightly triage', 'Open Answer the design question']);
  assert.equal(many.caret[3].kind, 'run');
  assert.match(many.description, /once 5 conversations and 1 automation run are done\. Restarting now stops them\.$/);
  // Nothing busy: the restart has begun by itself, so no Restart now; nothing pending: no body at all.
  assert.equal(agentStartWaiting({ pending: true, workspaces: ['x'], busy: [] }), null);
  assert.equal(agentStartWaiting({ pending: false, workspaces: [], busy: [busy('conversation', 'A')] }), null);
  // Mutation: AGENT_START_CARET_MAX 6, or the caret not sliced, and the five-row assert fails.
});

test('review 3.2 and 3.4: a conversation\'s body for each state; the restart\'s words differ for the workspace it is for', () => {
  const body = (a, o = {}) => {
    const b = agentStartBody(a, { now: NOW, ...o });

    return b && [b.state, b.title, b.description, b.action?.label || ''].join(' | ');
  };

  assert.equal(body(agent({ state: 'restarting', since: at(10_000) }), { waits: true }), 'running | Restarting your agent… | So it can work in this workspace. Your conversations are kept. | ');
  assert.equal(body(agent({ state: 'restarting', since: at(10_000) })), 'running | Restarting your agent… | Your conversations are kept. | ', 'any other open conversation');
  assert.equal(body(agent({ state: 'restarting', since: at(AGENT_START_SLOW_MS) })), 'running | Still restarting your agent… | It carries on by itself. | ');
  assert.equal(body(agent({ state: 'starting', since: at(20_000) })), 'running | Starting your agent… | This takes about a minute. | ');
  assert.equal(body(agent({ state: 'starting', since: at(2 * 60_000) })), 'running | Still starting your agent… | It carries on by itself. | ');
  assert.equal(body(agent({ state: 'no-room' })), 'waiting | Your agent is waiting for room on this Rancher. | It starts by itself when there is room. | ');
  assert.equal(body(agent({ state: 'failed', reason: 'image' })), 'error | Your agent didn\'t start | Its image couldn\'t be downloaded. | Try again');
  assert.equal(body(agent({ state: 'failed', reason: 'other' })), 'error | Your agent didn\'t start |  | Try again', 'no reason known');
  assert.equal(body(agent({ state: 'failed', reason: 'crashed' }), { pressed: 'restart' }), 'error | Your agent didn\'t restart | It stopped while starting. | Try again');
  assert.equal(body(agent({ state: 'failed', reason: 'crashed', began: 'restart' })), 'error | Your agent didn\'t restart | It stopped while starting. | Try again');
  // Running and waiting for nothing, stopped, or unread: today's body.
  for (const a of [agent(), agent({ state: 'stopped' }), null]) {
    assert.equal(agentStartBody(a, { now: NOW, waits: false }), null);
  }
  // The drawer's line names the workspace by its title, and counts more than one.
  const restarting = (workspaces) => agentStartView(agent({ state: 'restarting', since: at(10_000), restart: { pending: false, workspaces, busy: [] } }), { now: NOW, titleOf: (n) => (n === 'lte-issue-12345' ? 'Fix flaky cluster list test' : '') }).fix;

  assert.equal(restarting(['lte-issue-12345']), 'So it can work in Fix flaky cluster list test. Your conversations are kept.');
  assert.equal(restarting(['lte-a', 'lte-b']), 'So it can work in 2 new workspaces. Your conversations are kept.');
  assert.equal(restarting([]), 'Your conversations are kept.');
  assert.equal(agentStartView(agent({ state: 'failed', reason: 'image' }), { now: NOW, pressed: 'restart' }).text, 'Your agent didn\'t restart: its image couldn\'t be downloaded.');
});

test('the designer\'s 10.1: a workspace on another cluster is its own body, with the cluster icon, no state, no press and no composer', () => {
  const b = agentStartDownstream('Alex Chen');
  const vue = read('components/agent/AgentStateBody.vue');

  assert.equal(b.icon, 'icon-cluster');
  assert.equal(b.action, null);
  assert.equal(b.composer, false);
  assert.match(vue, /:state="body\.state === 'downstream' \? '' : body\.state"/, 'nothing failed and nothing will change by itself: no state glyph');
  // The rail reads it from the conversation start's 409, not from GET /me/agent.
  const now = code(read('agent-now.ts'));
  const rail = code(read('components/WorkspaceRail.vue'));

  assert.match(now, /e\?\.status === 409 && e\?\.reason === 'downstream'/);
  assert.equal((rail.match(/if \(!agentNoteDownstream\(this\.workspace\.name, e\)\) \{\n\s+this\.noteError\(e\);/g) || []).length, 2, 'resume and New conversation');
  assert.match(rail, /if \(this\.agentNow\.downstream\[this\.workspace\.name\]\) \{\n\s+return agentStartDownstream\(finishRun\.adopted\?\.name \|\| ''\);/);
});

test('review 4.2: the body is drawn in place of the terminal in the drawer\'s and the rail\'s tabs and in every phone conversation', () => {
  const panel = code(read('components/AgentPanel.vue'));
  const rail = code(read('components/WorkspaceRail.vue'));
  const phone = code(read('components/GlobalConversations.vue'));

  // Drawer: a tab, then its phone dialog.
  assert.match(panel, /<AgentStateBody\n\s+v-if="agentBody"[\s\S]{0,160}\/>\n\s+<PodTerminal\n\s+v-else-if="seen\.includes\(session\.id\) && !narrow"/);
  assert.match(panel, /<AgentStateBody\n\s+v-if="agentBody"[\s\S]{0,160}\/>\n\s+<PodTerminal\n\s+v-else\n\s+:key="phoneChatSession\.id"/);
  // Rail: a tab, then its phone dialog.
  assert.match(rail, /<AgentStateBody\n\s+v-if="shownConversation && shownConversation\.id === c\.id && agentBodyOf\(c\)"/);
  assert.match(rail, /<AgentStateBody\n\s+v-if="phoneChatConversation && agentBodyOf\(phoneChatConversation\)"/);
  // The waiting body is the conversation's that waits, or any in a workspace the restart is for.
  assert.match(rail, /const here = \(restart\?\.workspaces \|\| \[\]\)\.includes\(this\.workspace\.name\) \|\| !!this\.agentNow\.preview;\n\s+const waits = conversation\?\.agent === 'waiting' \|\| \(!!restart\?\.pending && here\);/);
  // The phone's conversation list.
  assert.match(phone, /<AgentStateBody\n\s+v-if="agentBody"[\s\S]{0,160}\/>\n\s+<PodTerminal\n\s+v-else/);
  // Restart now, Try again and the caret's rows: a drawer conversation in the drawer, a run on the Automations page.
  assert.match(rail, /agentPress\(row\.id\)/);
  assert.match(rail, /!row\.workspace\) \{\n\s+openAgentPanel\(row\.target\);/);
  assert.match(rail, /name: AGENTS_ROUTE[^\n]+query: \{ run: row\.target \}/);
  assert.match(rail, /name: WORKSPACE_ROUTE[^\n]+query: \{ open: 'conversation', focus: row\.target \}/, 'another workspace: its page, on that tab');
  // The face: danger for Restart now, busy as "Restarting…", full width with an action sheet on a phone.
  const body = read('components/agent/AgentStateBody.vue');

  assert.match(body, /:variant="body\.action\.variant \|\| 'primary'"/);
  assert.match(body, /return this\.body\.action\?\.id === 'restart' \? 'Restarting…' : this\.body\.action\?\.label;/);
  assert.match(body, /:block="narrow"\n\s+:more-sheet="narrow"/);
});

test('review 4.2: the drawer\'s top line, its Try again, the line under the composer, and no composer while failed', () => {
  const panel = code(read('components/AgentPanel.vue'));

  assert.match(panel, /agentStartView\(this\.agentNow\.agent, \{ now: this\.agentNow\.now, admin: this\.admin, pressed: this\.agentNow\.pressed \}\)/, 'an administrator reads the pod\'s own words');
  assert.match(panel, /data-testid="agent-panel-start-state"/);
  assert.match(panel, /<SetupAction\n\s+v-if="agentLine\.action"[\s\S]{0,200}testid="agent-panel-try-again"/);
  assert.match(panel, /<AssistantComposer\n\s+v-if="!agentLine \|\| agentLine\.composer"/);
  assert.match(panel, /v-if="agentLine && agentLine\.composer"[\s\S]{0,400}\{\{ AGENT_START_COMPOSER \}\}/);
  // Review 6.1: the strip's internal word is gone.
  assert.match(panel, /Reading your conversations…/);
  assert.doesNotMatch(panel, /Reading the pod/);
  // Opening the drawer starts a stopped agent; an agent preview reads nothing else.
  assert.match(panel, /agentWake\(\)\.catch\(\(\) => undefined\);\n\s+if \(this\.agentNow\.preview\) \{\n\s+return;/);
  // GlobalConversations: the same block at the top of the list.
  const phone = code(read('components/GlobalConversations.vue'));

  assert.match(phone, /data-testid="conversations-start-state"/);
  assert.match(phone, /agentWake\(\)\.catch/);
  // AgentSignin: before its own steps, in the drawer's words; Try again as its face.
  const signin = code(read('components/AgentSignin.vue'));

  assert.match(signin, /return this\.paging \? null : agentStartView\(/);
  assert.match(signin, /\{\{ agentLine\.fix \}\} The sign-in carries on by itself\./);
  assert.match(signin, /return \{ id: 'agent-start', label: this\.agentLine\.action\.label \};/);
  assert.match(signin, /<UiStatusLine\n\s+v-if="agentLine\.glyph === 'waiting'"/);
  assert.match(signin, /<UiResultLine\n\s+v-else-if="agentLine\.glyph === 'error'"\n\s+tone="error"/);
});

test('agent-now.ts: one reader of GET /me/agent, read again only while the state moves, previews read and press nothing', () => {
  const now = code(read('agent-now.ts'));

  assert.match(now, /devFetch\(`\$\{ DEV_API \}\/me\/agent`/);
  assert.match(now, /devFetch\(`\$\{ DEV_API \}\/me\/agent\/\$\{ kind \}`, \{ method: 'POST'/);
  assert.match(now, /const AGENT_NOW_MOVING = \['starting', 'restarting', 'no-room'\];/);
  assert.match(now, /return !!agent && \(AGENT_NOW_MOVING\.includes\(agent\.state\) \|\| !!agent\.restart\?\.pending\);/);
  assert.match(now, /if \(agentNow\.preview \|\| agentNow\.pressing\) \{\n\s+return;/, 'a press in a preview does nothing');
  assert.match(now, /agentNow\.agent \|\|= agentStartPreview\(agentNow\.preview\)/, 'a preview answers its own');
  // Never the adopted person's agent, which is never stopped.
  assert.match(now, /if \(agent && agent\.state === 'stopped' && !agent\.adopted\) \{\n\s+await agentPress\('start'\);/);
  // A call that does not answer at all is the page's own `unreachable`.
  assert.match(now, /if \(!e\?\.status \|\| e\.status >= 500\) \{[\s\S]{0,140}reason: 'unreachable'/);
});

// ── Review 2 and 3.3: the tab's waiting disc and the Workspaces row ─────────────────────────────────────────────────

test('review section 2: a conversation tab\'s `waiting` is a still disc in the waiting token, "agent waits for a restart"', () => {
  const status = read('workspace-status.ts');
  const tab = code(read('components/tabbed/ConversationTab.vue'));

  assert.match(status, /export type AgentState = 'working' \| 'input' \| 'idle' \| 'finished' \| 'waiting' \| 'none';/);
  assert.match(status, /waiting: {2}'agent waits for a restart',/);
  assert.match(tab, /waiting: {2}'waiting',/);
  assert.match(tab, /<CliMark\n\s+v-if="mark && agent !== 'waiting'"/, 'the disc, not the mark, while it waits');
  assert.match(tab, /:pulse="agent === 'working'"/, 'still');
  assert.match(tab, /:title="mark \? `\$\{ mark\.label \} · \$\{ label \}` : label"/, '"Claude · agent waits for a restart"');
});

test('review 3.3: a workspace with a waiting conversation "Waits for your agent", and Open lands on that tab', () => {
  const ws = { name: 'lte-issue-12345', state: 'running', labels: {} };
  const list = (state, alive = false) => [{
    id: 'agent_lte-issue-12345-3', workspace: 'lte-issue-12345', state, alive,
  }];

  assert.deepEqual(runStateOf(ws, list('waiting')), { state: 'waiting', live: [], waiting: 'agent_lte-issue-12345-3' });
  assert.notEqual(runStateOf(ws, list('idle')).state, 'waiting');
  assert.equal(runStateOf({ ...ws, state: 'stopped' }, list('waiting')).state, 'stopped', 'a stopped workspace says so first');
  assert.deepEqual(RUN_STATES.waiting, {
    label: 'Waits for your agent', tone: 'waiting', what: 'Its conversation starts once your agent restarts, which happens by itself when nothing else is running. Open it to restart now.',
  });
  assert.equal(runSummary(['waiting', 'running']), '1 running · 1 waits for your agent');
  assert.match(code(read('pages/WorkspacesPage.vue')), /\.\.\.\(run\.waiting \? \{ query: \{ open: 'conversation', focus: run\.waiting \} \} : \{\}\)/);
  // Mutation: runStateOf without the waiting branch, and the first assert fails.
});

// ── Review 5.1: the drawer for everyone with a record ───────────────────────────────────────────────────────────────

test('review 5.1: the chord, the restored drawer and the phone\'s Conversations follow GET /me answering a record, not being an administrator', () => {
  const overlay = code(read('overlay.ts'));

  assert.doesNotMatch(overlay, /isAdminUser|isAdmin\(\)/);
  assert.match(overlay, /recordKnown = !!me\?\.owner;/, 'kept for the page\'s life once dev-api answered');
  assert.match(overlay, /if \(meNow\.known\) \{/, 'a failure that is no answer is asked again');
  assert.match(overlay, /if \(isTyping\(event\) \|\| recordKnown === false\) \{\n\s+return;\n\s+\}/, 'no record: the chord does nothing');
  assert.match(overlay, /hasRecord\(\)\.then\(\(ok\) => \{\n\s+if \(ok\) \{\n\s+panelInstance\(\)\.toggle\(\);/);
  assert.match(overlay, /hasRecord\(\)\.then\(\(ok\) => \{\n\s+if \(ok\) \{\n\s+panelInstance\(\);\n/, 'restoring waits for GET /me, not the schemas');
  const nav = read('components/DevDestinations.vue');
  const navSurface = read('hooks/nav-surface.mjs');
  const barBuilder = navSurface.slice(navSurface.indexOf('export function buildStockBarEntries'), navSurface.indexOf('export function buildStockMenuEntries'));

  assert.match(nav, /resolveNavBar\(\{[\s\S]*?record:\s+!!meNow\.record\?\.owner,/);
  assert.doesNotMatch(nav, /admin: true/);
  assert.match(barBuilder, /id:\s+'conversations',\n\s+label:\s+'Conversations',\n\s+mark:\s+'ChatMark',\n\s+action:\s+'conversations',\n\s+phone:\s+true,\n\s+record:\s+true,/);
  assert.doesNotMatch(barBuilder, /admin: true/);
  assert.match(barBuilder, /\(!g\.record \|\| record\)/);
  // Mutation: the chord gated by isAdminUser again, and the first assert fails.
});

// ── Review 6.3: the meters per person ───────────────────────────────────────────────────────────────────────────────

test('review 6.3: each person\'s own plan from GET /me/usage: "your" plan, signed out in the bar\'s place, stale words, never the raw error', () => {
  const meters = code(read('components/UsageMeters.vue'));

  assert.match(meters, /watch\('\/me\/usage'/);
  assert.match(meters, /read: \(\) => devFetch\(`\$\{ DEV_API \}\/me\/usage`/);
  assert.doesNotMatch(meters, /'\/system\/usage'/, 'nobody else\'s reading');
  assert.match(meters, /keep\(`dev\.planUsage\.\$\{ owner \}`, merged\);/, 'kept per person in a shared browser');
  assert.match(meters, /title: {3}`Your Claude plan\$\{ claude\.plan \? ` \(\$\{ claude\.plan \}\)` : '' \}: /);
  assert.match(meters, /title: {3}`Your Antigravity plan: /);
  assert.match(meters, /return `, as of \$\{ clock\(this\.usage\.staleSince\) \}, while your agent is stopped`;/);
  assert.match(meters, /`, as of \$\{ clock\(block\.staleSince\) \}; newer numbers couldn't be read`/);
  assert.doesNotMatch(meters, /claude\.error \|\||agy\.error \|\|/, 'the raw error is not printed');
  assert.match(meters, /title: `\$\{ name \}: you're not signed in`/);
  assert.equal((meters.match(/data-testid="dev-usage-signed-out"/g) || []).length, 2, 'footer and phone');
  // Antigravity never signed in is absent; Claude signed out keeps its column.
  assert.match(meters, /if \(usageSignedOut\(u\) && \(id === 'claude' \|\| \/expired\/i\.test\(u\.error\)\)\) \{/);
});

// ── Decision 13: Create ──────────────────────────────────────────────────────────────────────────────────────────────

test('decision 13: Create offers no other cluster, so nobody who is not adopted can make a workspace there', () => {
  const create = code(read('components/CreateWorkspaceModal.vue'));

  assert.match(create, /this\.clusters = clusters\.filter\(\(entry\) => entry\.id === 'local'\);/);
  assert.doesNotMatch(create, /another cluster/i);
});

// ── P3.12: the Go-back stop, the hold, the labels ───────────────────────────────────────────────────────────────────

/** GET /system/agent-pods as A answers it (`pod` per A's reply). */
const POD = (userId, o = {}) => ({
  owner: `local---${ userId }`, userId, name: userId, pod: `dev-u-${ userId }/agent`, state: 'running', running: 0, runs: 0, adopted: false, version: '0.3.904', ...o,
});

test('P3.12: Go back stops phase 3\'s pods by Deployment name before installing, and deletes nothing', () => {
  const pods = [
    POD('u-alex', { adopted: true, version: '', pod: 'dev-agents/agent' }),
    POD('u-cam'),
    POD('u-dana', { pod: '' }),
    POD('u-eve', { state: 'stopped' }),
    POD('u-fay', { version: '0.3.890' }),
    POD('u-gil', { pod: 'kube-system/coredns' }),
  ];

  assert.deepEqual(goBackAgentsStopList(pods, '0.3.903'), [
    { namespace: 'dev-u-u-cam', name: 'agent' },
    { namespace: 'dev-u-u-dana', name: 'agent' },
  ], 'never the adopted pod, one already stopped, one the target knows, or one outside a person\'s namespace');
  assert.deepEqual(goBackAgentsStopList(pods, '0.3.904'), [], 'the target is R1 or later: they keep running');
  assert.deepEqual(goBackAgentsStopList(null, '0.3.903'), []);
  assert.equal(goBackAgentsStops(pods[0], '0.3.0'), false);
  // The install's own road: before the first attempt, by name, a scale to 0; no delete, no label selector.
  const install = code(read('release-install.ts'));
  const stop = install.slice(install.indexOf('async function stopAgentsBefore('), install.indexOf('async function installAs('));

  assert.match(install, /async function installAs\(wanted: Json\): Promise<Json> \{\n\s+if \(wanted\.purpose === 'rollback'\) \{\n\s+await stopAgentsBefore\(String\(wanted\.version\)\);/);
  assert.match(stop, /goBackAgentsStopList\(Array\.isArray\(pods\) \? pods : pods\?\.pods, target\)/);
  assert.match(stop, /deployments\/\$\{ name \}\/scale`, \{\n\s+method: 'PATCH'[^\n]+body: JSON\.stringify\(\{ spec: \{ replicas: 0 \} \}\)/);
  assert.doesNotMatch(stop, /DELETE|labelSelector|delete/i);
  // Mutation: method 'DELETE' on the Deployment, and the last two asserts fail.
});

test('P3.12: R2\'s hold is asked on every road to an install: the hand-off, its carry-on through it, and a press', () => {
  const install = code(read('release-install.ts'));
  const handOff = install.slice(install.indexOf('async function handOff('), install.indexOf('export async function installByPress('));

  assert.match(handOff, /const hold = await releaseHeld\(wanted\);\n\n\s+if \(hold\.held\.length\) \{/);
  assert.match(install.slice(install.indexOf('export async function installByPress(')), /const hold = await releaseHeld\(wanted\);/);
  assert.match(install, /export function releaseCarryOn\(release: Json\): void \{\n\s+releaseHandOff\(release\);\n\}/, 'the carry-on goes through the hand-off');
  assert.match(install.slice(install.indexOf('export function releaseHandOff(')), /handOff\(/);
});

test('P3.12: phase 3\'s step labels, count words and agent-form sheet words pass the forbidden words and carry no hash', () => {
  // Finish's own list (multiuser-p2-finish.test.mjs): the release notes' words and the internal ones.
  const FORBIDDEN = [...RELEASE_NOTES_PERSON_FORBIDDEN, 'migration', 'migrations', 'phase', 'ConfigMap', 'namespace', 'secret store', 'hash'];
  const texts = [
    ...MIGRATE_P3_REGISTRY.map((e) => e.label),
    // The count words, as counts-differ says them for each of phase 3's kinds.
    ...[['agentLogin', 2, 1], ['agentCredential', 1, 0]].map(([kind, before, after]) => finishUpdateSheet({ ...finishUpdatePreview('agent-counts-differ'), differ: { kind, before, after } }).blocks.find((b) => b.kind === 'status').fix),
    ...FINISH_UPDATE_AGENT_STATES.flatMap((state) => {
      const s = finishUpdateSheet(finishUpdatePreview(`agent-${ state }`));

      return [s.title, s.face?.label, ...s.blocks.flatMap((b) => [b.text, b.fix, b.label])];
    }),
  ].filter(Boolean);

  assert.match(texts.join('\n'), /2 Claude Code sign-ins before, 1 now\./);
  assert.match(texts.join('\n'), /1 agent's Rancher token before, 0 now\./);
  assert.deepEqual(MIGRATE_P3_REGISTRY.map((e) => e.label), ['Move the agent\'s Claude Code sign-in to its person\'s own place', 'Move the agent\'s Rancher token to its person\'s own place']);
  for (const text of texts) {
    assert.deepEqual(releaseNotesForbiddenIn(text, FORBIDDEN), [], text);
    assert.doesNotMatch(text, /\b[0-9a-f]{12,}\b/, text);
  }
});

test('Next up: a private workspace\'s conversation is its own origin, in its private workspace, never a drawer item', () => {
  const now = Date.parse('2026-12-11T06:00:00Z');
  const asks = {
    workspace: '', state: 'input', changedAt: '2026-12-11T05:59:00Z', question: { tool: 'AskUserQuestion', questions: [{ question: 'Which hook first?' }] },
  };
  const items = agentItems([
    { id: 'h-hooks-1', kind: 'private', title: 'Tidy the hooks', ...asks },
    { id: 'agent-3', kind: 'drawer', title: 'Ask about the release', ...asks },
  ], { now, workspacesLoaded: true });
  const by = Object.fromEntries(items.map((item) => [item.conversation, item]));

  assert.deepEqual([by['h-hooks-1'].origin, by['h-hooks-1'].where, by['h-hooks-1'].place, factsOf(by['h-hooks-1'])], ['private', 'in hooks', 'hooks', 'in hooks']);
  assert.equal(by['h-hooks-1'].task, 'agent-question');
  assert.deepEqual([by['agent-3'].origin, by['agent-3'].where, by['agent-3'].place], ['drawer', 'drawer', ''], 'the drawer\'s own as before');
  // A listing without the kind: the id alone says whose it is.
  assert.equal(agentItems([{ id: 'h-hooks-2', title: 'Another', ...asks }], { now })[0].origin, 'private');
  // Mutation: `const drawer = c.kind === 'drawer' || !c.workspace;` again - fails.
});
