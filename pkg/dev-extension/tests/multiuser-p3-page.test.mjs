// Multi-user phase 3, P3.11 wave 2's page (designs/multi-user/phase3-plan.md rev 1; reviews/phase3-plan-design.md):
// the rows that say "your" and the rows that wait for phase 4 (decision 12, review 6.2), Finish in phase 3's form and
// the setup form's new words (6.4), Go back's lines about agents (6.5), the two primitives that grow (G6, G7) and the
// agent's start-state words and previews (4.1 to 4.3, 7.6).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { meRecordAgentOwn, meRecordAdopted } from '../me-record.mjs';
import {
  connectionGroups, connectionRemoveText, CONNECTIONS, CONNECTION_AGENT_ONLY, CONNECTION_ADOPTED_ONLY,
} from '../connections.mjs';
import { inboxItems, INBOX_AGENT_ONLY, INBOX_ADOPTED_ONLY } from '../inbox-items.mjs';
import { setupStatusOf } from '../setup-status.mjs';
import {
  SIGNIN_COPY, SIGNIN_AGENT_CLI, SIGNIN_CHAT, signinNeeded, agentSigninRow,
} from '../agent-signin.mjs';
import {
  finishUpdateFormFrom, finishUpdateSheet, finishUpdateVersion, finishUpdateCard, finishUpdatePreview, finishUpdateUndoSteps, finishUpdateOwnSteps, finishUpdateWhole,
  finishUpdateCountsDiffer, FINISH_UPDATE_AGENT_STATES, FINISH_UPDATE_PHASE2,
} from '../finish-update.mjs';
import { releaseUpdatesView } from '../release-updates.mjs';
import { releaseUpdatesPreviewFacts } from '../release-updates-previews.mjs';
import { goBackAgentsLines, goBackAgentsStops } from '../go-back-agents.mjs';
import { UI_STATUS_STATES, uiStatusState } from '../ui/status-states.mjs';
import {
  agentStartView, agentStartPreview, agentStartDownstream, AGENT_START_REASONS, AGENT_START_SLOW_MS, AGENT_START_LATE_MS,
} from '../agent-start.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const code = (text) => text.split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n');
const NOW = Date.parse('2026-12-11T12:00:00Z');

// ── Rows that say "your", and rows that wait for phase 4 ────────────────────────────────────────────

/** GET /me as R1 answers it: everyone with a record has an agent; only `dev-agents/agent`'s person is adopted. */
const ADOPTED = {
  owner: 'local---u-alex', userId: 'u-alex', agentPod: 'dev-agents/agent', adopted: true,
};
const OTHER = {
  owner: 'local---u-dana', userId: 'u-dana', agentPod: 'dev-u-u-dana/agent', adopted: false,
};

test('decision 12: GET /me\'s `adopted` decides the browser and VPN; having an agent decides Claude Code', () => {
  assert.equal(meRecordAgentOwn(OTHER, true), true, 'everyone with a record has an agent of their own');
  assert.equal(meRecordAdopted(OTHER, true), false);
  assert.equal(meRecordAdopted(ADOPTED, true), true);
  assert.equal(meRecordAdopted(OTHER, false), null, 'unknown until GET /me answers');
  assert.equal(meRecordAdopted(null, true), true, 'no record (a dev-api before phase 2): the one agent, as before');
  assert.equal(meRecordAdopted({ owner: 'local---u-alex', agentPod: 'dev-agents/agent' }, true), true, 'phase 2\'s dev-api: an agent of one\'s own was the adopted one');
  assert.equal(meRecordAdopted({ owner: 'local---u-dana', agentPod: '' }, true), false);
  assert.deepEqual(CONNECTION_AGENT_ONLY, ['agent', 'browser']);
  assert.deepEqual(CONNECTION_ADOPTED_ONLY, []);
  assert.deepEqual(INBOX_AGENT_ONLY, ['cli', 'github-signin', 'ask-github-signin']);
  assert.deepEqual(INBOX_ADOPTED_ONLY, []);
  const states = {
    github: { set: true }, agent: { set: true }, vpn: { set: true }, browser: { signedIn: true },
  };
  const ids = (me, { admin = true } = {}) => {
    const g = connectionGroups(states, { admin, agentOwn: meRecordAgentOwn(me, true), adopted: meRecordAdopted(me, true) });

    return [...g.yours, ...g.fold, ...g.shared, ...g.lab].map((r) => r.id);
  };

  assert.ok(ids(OTHER, { admin: false }).includes('agent') && ids(OTHER, { admin: false }).includes('browser'), 'D has their own Claude Code and GitHub browser rows');
  assert.ok(!ids(OTHER, { admin: false }).includes('vpn'), 'non-admin D has no VPN row');
  assert.ok(['agent', 'browser', 'vpn'].every((id) => ids(ADOPTED, { admin: true }).includes(id)), 'admin A has all three');
  // The bell, the same way.
  const bell = (me, { admin = true } = {}) => inboxItems({
    install:  { admin },
    setup:    { steps: [{ id: 'agent', state: 'todo', label: 'Sign Claude Code in', detail: 'Claude Code is signed out.' }] },
    asks:     [{ service: 'vpn', at: '2026-12-10T00:00:00Z' }, { service: 'github-signin', at: '2026-12-10T00:00:00Z' }],
    vpn:      { at: '2026-12-10T00:00:00Z' },
    signin:   { at: '2026-12-10T00:00:00Z' },
    agentOwn: meRecordAgentOwn(me, true),
    adopted:  meRecordAdopted(me, true),
    now:      NOW,
  }).map((i) => i.id);

  assert.ok(bell(OTHER, { admin: true }).includes('cli') && bell(OTHER, { admin: false }).includes('github-signin'), 'D is told their own Claude Code and browser session');
  assert.ok(!bell(OTHER, { admin: false }).includes('vpn'), 'non-admin D has no VPN bell item');
  assert.ok(['cli', 'vpn', 'github-signin'].every((id) => bell(ADOPTED, { admin: true }).includes(id)));
  // Setup's status carries it through, and the Tools page's Browser card follows agentOwn in phase 4.
  assert.equal(setupStatusOf({ adopted: false }).adopted, false);
  assert.equal(setupStatusOf({}).adopted, true, 'left out, as before phase 3');
  assert.match(read('setup-status.ts'), /adopted: {4}meRecordAdopted\(meNow\.record, meNow\.known\),/);
  assert.match(read('inbox.ts'), /adopted: {7}src\.setup \? src\.setup\.adopted : null,/);
  assert.match(read('components/connect/ConnectionsSection.vue'), /adopted: this\.status \? this\.status\.adopted : null,/);
  const tools = read('pages/Tools.vue');

  assert.match(tools, /agentOwn\(\) \{\n\s+return meRecordAgentOwn\(meNow\.record, meNow\.known\) === true;/);
  assert.equal((tools.match(/tool\.kind === 'browser' && agentOwn && /g) || []).length, 3, 'its status, its lines and its face');
});

test('review 6.2: Claude Code\'s and Antigravity\'s words say "your", and no row anyone but the adopted person sees speaks for everyone', () => {
  assert.equal(CONNECTIONS.agent.stops, 'Your conversations, fixes and reviews will stop until you sign in again.');
  assert.equal(SIGNIN_COPY.installing, 'Getting Claude Code ready for your agent. The sign-in carries on by itself when it is.');
  assert.equal(SIGNIN_COPY.installSlow, 'Claude Code is still being made ready for your agent. Try again in a few minutes; it carries on by itself.');
  assert.equal(SIGNIN_COPY.already, 'You\'re already signed in to Claude Code.');
  assert.equal(SIGNIN_AGENT_CLI.signedOut, 'None of your conversations, fixes or reviews can start until you sign in to Claude Code.');
  assert.equal(SIGNIN_AGENT_CLI.signedOutOther, 'Your Claude Code conversations can\'t start until you sign in to it.');
  assert.equal(SIGNIN_CHAT.line, 'You\'re not signed in to Claude Code');
  const step = setupStatusOf({ health: { cli: { claude: { state: 'signed-out', detail: 'Claude Code is signed out.' } } } }).steps.find((s) => s.id === 'agent');

  assert.equal(step.detail, 'Claude Code is signed out. Your conversations stop at a sign-in prompt until you sign in.');
  // What D can see: every row's words and its removal sheet's.
  const g = connectionGroups({ agent: { set: true }, github: { set: true } }, { admin: true, agentOwn: true, adopted: false });
  const seen = [...g.yours, ...g.fold, ...g.shared, ...g.lab].flatMap((r) => {
    const sheet = connectionRemoveText(r.id, { admin: true }) || {};

    return [JSON.stringify(r), sheet.title, sheet.stops];
  }).join('\n');

  assert.doesNotMatch(seen, /everyone on this Rancher|for everyone|anyone on this Rancher|everybody/i);
  // Phase 4: each person has their own agents' browser, so its sign-out speaks for their agents, not everyone.
  assert.match(connectionRemoveText('browser', { admin: true }).title, /in your agents' browser/);
  // The comments that said one sign-in serves everyone are gone.
  assert.doesNotMatch(read('connections.mjs'), /One sign-in for everyone|whose login they share/);
  assert.doesNotMatch(read('agent-signin.mjs'), /would replace everybody's/);
});

test('P3.6: the sign-in starts when the caller\'s own Claude Code is signed out, as GET /system/health answers for them', () => {
  // Since P3.7 health's `cli` is the caller's own pod's (A), so the page reads it as before.
  assert.equal(signinNeeded({ cli: { claude: { state: 'signed-out' } } }, { now: NOW }), true);
  assert.equal(signinNeeded({ cli: { claude: { state: 'signed-in' } } }, { now: NOW }), false);
  assert.equal(signinNeeded(null, { now: NOW }), false, 'an unknown health never stops an action');
  assert.equal(agentSigninRow({ cli: { claude: { state: 'signed-out' } } }).note, SIGNIN_AGENT_CLI.signedOut);
});

// ── Finish in phase 3's form ────────────────────────────────────────────────────────────────────────

/** GET /system/migrations with phase 1's and 2's applied, and phase 3's two as asked. */
function registry({ p2 = true, p3 = false } = {}) {
  return [
    ...['grants', 'tokens'].map((name) => ({ name, phase: 1, applied: true })),
    ...FINISH_UPDATE_PHASE2.map((name) => ({
      name, phase: 2, applied: p2, count: name === 'person-adopt' ? { workspaces: 26, notes: 214 } : undefined,
    })),
    ...['agent-login', 'agent-credential'].map((name) => ({ name, phase: 3, applied: p3 })),
  ];
}

test('Finish takes phase 3\'s form only when every step left is phase 3\'s', () => {
  assert.equal(finishUpdateFormFrom(registry(), null), 'agent');
  assert.equal(finishUpdateFormFrom(registry({ p2: false }), null), 'needed', 'phase 2\'s left too: phase 2\'s words');
  assert.equal(finishUpdateFormFrom(registry({ p3: true }), null), 'needed', 'nothing left: not phase 3\'s');
  assert.equal(finishUpdateFormFrom(registry().map((e) => ({ ...e, phase: undefined })), null), 'needed', 'a dev-api with no tags');
  assert.equal(finishUpdateFormFrom(registry().map((e) => (e.phase === 3 ? { ...e, phase: '3' } : e)), null), 'needed', 'the tag is a number');
  // "Step 1 of 2": phase 3's own two, not the seven.
  assert.deepEqual(finishUpdateOwnSteps(registry(), 'agent'), ['agent-login', 'agent-credential']);
  assert.deepEqual(finishUpdateWhole(registry(), finishUpdateOwnSteps(registry(), 'agent')), ['agent-login', 'agent-credential']);
  assert.deepEqual(finishUpdateOwnSteps(registry(), 'needed'), FINISH_UPDATE_PHASE2);
});

test('decision 14: Undo restores phase 3\'s two, last first, and never person-adopt; phase 2\'s where none is phase 3\'s', () => {
  assert.deepEqual([...finishUpdateUndoSteps(registry({ p3: true }))].reverse(), ['agent-credential', 'agent-login']);
  assert.deepEqual(finishUpdateUndoSteps(registry().filter((e) => e.phase !== 3)), FINISH_UPDATE_PHASE2);
  assert.deepEqual(finishUpdateUndoSteps(null), FINISH_UPDATE_PHASE2);
  const ts = read('finish-update.ts');

  assert.match(ts, /const steps = finishUpdateUndoSteps\(await readMigrations\(\) \|\| finishRun\.migrations\);\n\n\s+for \(const name of \[\.\.\.steps\]\.reverse\(\)\) \{/);
  assert.doesNotMatch(code(ts), /FINISH_PHASE2/);
  assert.match(ts, /const whole = finishUpdateWhole\(list, finishUpdateOwnSteps\(list, finishRun\.form\)\);/);
  assert.match(ts, /finishRun\.tiles = finishRun\.form === 'agent' \|\| finishRun\.form === 'browser' \? \{\} : finishUpdateTiles\(list\)/);
});

/** What a sheet says, as a person reads it. */
const words = (sheet) => sheet.blocks.flatMap((b) => [b.text, b.fix, b.label, ...(b.rows || []).map((r) => `${ r.k } ${ r.v }`)]).filter(Boolean);

test('review 6.4: the sheet in phase 3\'s form gives the agent its sign-ins, with no heading, tiles or chooser', () => {
  const mine = finishUpdateSheet(finishUpdatePreview('agent-planned'));

  assert.equal(mine.title, 'Finish the update');
  assert.deepEqual(mine.face, { id: 'finish', label: 'Finish the update' });
  assert.equal(mine.faceOff, false);
  assert.deepEqual(mine.blocks, [
    { kind: 'text', text: 'This step gives your agent its own Claude Code sign-in and Rancher access.' },
    { kind: 'secondary', text: 'From now on each agent uses only its own person\'s sign-ins. Nobody signs in again, and nothing you see changes.' },
  ]);
  const theirs = finishUpdateSheet(finishUpdatePreview('agent-planned-for'));

  assert.equal(theirs.blocks[0].text, 'This step gives Alex Chen\'s agent its own Claude Code sign-in and Rancher access.');
  assert.equal(theirs.blocks.length, 2);
  // Even with tiles and candidates handed in, none is drawn.
  const loud = finishUpdateSheet({
    ...finishUpdatePreview('agent-planned'), tiles: { workspaces: 26 }, choice: { ...finishUpdatePreview('agent-planned').choice, candidates: [{ userId: 'u-x', name: 'X' }, { userId: 'u-y', name: 'Y' }], others: 2 },
  });

  assert.deepEqual(loud.blocks.map((b) => b.kind), ['text', 'secondary']);
  const running = finishUpdateSheet(finishUpdatePreview('agent-running'));

  assert.equal(running.blocks[0].fix, 'Step 2 of 2. Keep this page open until it\'s done.');
  assert.match(words(finishUpdateSheet(finishUpdatePreview('agent-failed'))).join('\n'), /The update stopped at step 2 of 2\./);
  const done = finishUpdateSheet({ ...finishUpdatePreview('agent-done'), tiles: { workspaces: 26 }, undo: false });

  assert.equal(done.blocks[0].text, 'The update is finished.');
  assert.equal(done.blocks[0].fix, 'Everything is where it was.');
  assert.deepEqual(done.caret, []);
  assert.equal(finishUpdateSheet(finishUpdatePreview('agent-changed')).blocks[2].text, 'Something changed while this was open. Workbench checked again.', 'the designer\'s 10, 1');
  // With the adopted person unread and the viewer not them (10, 2).
  const unread = { ...finishUpdatePreview('agent-planned-for'), choice: { ...finishUpdatePreview('agent-planned-for').choice, adopt: null } };

  assert.equal(finishUpdateSheet(unread).blocks[0].text, 'This step gives Workbench\'s first agent its own Claude Code sign-in and Rancher access.');
  assert.equal(finishUpdateVersion('agent', '0.3.904').text, 'One more step gives Workbench\'s first agent sign-ins of its own, as everyone else\'s has.');
  // Every state draws, and no internal word reaches the person.
  for (const state of FINISH_UPDATE_AGENT_STATES) {
    const sheet = finishUpdateSheet(finishUpdatePreview(`agent-${ state }`));

    assert.ok(sheet.face, state);
    assert.doesNotMatch(words(sheet).join('\n'), /agent-login|agent-credential|Secret|dev-agents|claude-credentials|token-|phase 3|migration/i, state);
  }
  assert.equal(finishUpdatePreview('agent-choose'), null, 'phase 3\'s form chooses no one');
});

test('review 6.4: phase 3\'s count words, the setup form\'s new words, and About\'s line', () => {
  assert.deepEqual(finishUpdateCountsDiffer({ counts: { agentCredential: 1 } }, { counts: { agentCredential: 0 } }), { kind: 'agentCredential', before: 1, after: 0 });
  assert.match(words(finishUpdateSheet({ ...finishUpdatePreview('agent-counts-differ'), undo: false })).join('\n'), /^1 agent's Rancher token before, 0 now\. Workbench still has everything from before this step\. If something looks wrong, go back to 0\.3\.899 and undo this step there\./m);
  assert.match(words(finishUpdateSheet({ ...finishUpdatePreview('agent-counts-differ'), differ: { kind: 'agentLogin', before: 2, after: 1 } })).join('\n'), /^2 Claude Code sign-ins before, 1 now\./m);
  // The setup form (a fresh install).
  const setup = finishUpdateSheet(finishUpdatePreview('setup-planned'));

  assert.equal(setup.blocks[0].text, 'This step says whose the agent Workbench set up is.');
  assert.equal(setup.blocks[1].text, 'It acts as you, with your access. Everyone else gets an agent of their own when they first use one.');
  assert.equal(finishUpdateSheet({ ...finishUpdatePreview('setup-choose'), picked: 'u-alex' }).blocks[1].text, 'It acts as Alex Chen, with their access. Everyone else gets an agent of their own when they first use one.');
  assert.equal(finishUpdateSheet(finishUpdatePreview('setup-done')).blocks[0].fix, 'The agent here acts as you.');
  assert.equal(finishUpdateCard({ form: 'setup', admin: true }).text, 'Workbench keeps each person\'s work and agent separate. This step says whose the agent it set up is.');
  // About's line, as the adopted person and as someone finishing for them; the bell is phase 2's.
  const alex = { userId: 'u-alex', name: 'Alex Chen' };

  assert.equal(finishUpdateVersion('agent', '0.3.904', { person: alex, mine: true }).text, 'One more step gives your agent sign-ins of its own, as everyone else\'s has.');
  assert.equal(finishUpdateVersion('agent', '0.3.904', { person: alex }).text, 'One more step gives Alex Chen\'s agent sign-ins of its own, as everyone else\'s has.');
  assert.equal(finishUpdateVersion('agent', '0.3.904').fix, 'Until then Workbench works as it does now.');
  assert.equal(finishUpdateVersion('agent', '0.3.904').bell, finishUpdateVersion('needed', '0.3.904').bell);
  assert.equal(finishUpdateVersion('agent', '0.3.904').face.label, 'Finish the update');
  for (const [id, line] of [['finish-agent', 'One more step gives your agent sign-ins of its own, as everyone else\'s has.'], ['finish-agent-for', 'One more step gives Alex Chen\'s agent sign-ins of its own, as everyone else\'s has.']]) {
    const view = releaseUpdatesView(releaseUpdatesPreviewFacts(id, { role: 'admin', now: NOW }));

    assert.equal(view.state, 'finish', id);
    assert.equal(view.form, 'agent', id);
    assert.deepEqual(view.blocks.find((b) => b.id === 'finish'), {
      kind: 'status', state: 'warn', text: line, fix: 'Until then Workbench works as it does now.', id: 'finish',
    }, id);
  }
  assert.match(read('finish-update.ts'), /if \(!finishRun\.adopted && finishRun\.migrations && \['agent', 'browser'\]\.includes\(finishUpdateFormFrom\(finishRun\.migrations, null\)\)\) \{\n\s+finishRun\.adopted = \(await readAdopted\(\)\)\.adopt;/);
  assert.match(read('release-updates.ts'), /adopted: {7}finishRun\.adopted,/);
});

// ── Go back's lines about agents ───────────────────────────────────────────────────────────────────

const POD = (name, userId, running, o = {}) => ({
  owner: `local---${ userId }`, userId, name, pod: `dev-u-${ userId }/agent`, state: 'running', running, runs: 0, adopted: false, version: '0.3.904', ...o,
});
const PODS = [POD('Alex Chen', 'u-alex', 2, { adopted: true, version: '' }), POD('Cam Ruiz', 'u-cam', 1), POD('Dana Shah', 'u-dana', 0)];
const lines = (o) => goBackAgentsLines({
  target: '0.3.903', restarts: false, conversations: 2, pods: PODS, ...o,
}).map((l) => [l.state, l.text, l.fix || ''].join(' | '));

test('review 6.5: Go back says whose agents stop, the viewer\'s own first and never among the others', () => {
  // A, the adopted person: their agent goes on; the others' stop.
  assert.deepEqual(lines({ me: 'u-alex', adopted: true }), [
    'info | Your agent does not restart. Its running conversations continue. | ',
    'warn | Cam Ruiz\'s and Dana Shah\'s agents stop until Workbench is updated again. | 1 of their conversations is running now and will stop. Everything they have is kept.',
  ]);
  assert.deepEqual(lines({ me: 'u-alex', adopted: true, restarts: true, conversations: 1 })[0], 'warn | Your agent restarts. 1 conversation is running now and will stop; it can be resumed afterwards. | ');
  // D: their own first, then A's restart when there is one, then everyone else but D.
  assert.deepEqual(lines({ me: 'u-dana', adopted: false }), [
    'warn | Your agent stops until Workbench is updated again. | Your conversations are kept.',
    'warn | Cam Ruiz\'s agent stops until Workbench is updated again. | 1 of their conversations is running now and will stop. Everything they have is kept.',
  ]);
  assert.deepEqual(lines({ me: 'u-dana', adopted: false, restarts: true })[1], 'warn | Alex Chen\'s agent restarts. 2 of their conversations are running now and will stop; they can be resumed afterwards. | ');
  // Conversations and automation runs counted apart (the designer's 10.2), and no restart line with nothing running (3a).
  const counted = (running, runs) => lines({
    me: 'u-dana', adopted: false, restarts: true, pods: [POD('Alex Chen', 'u-alex', running, { adopted: true, version: '', runs }), POD('Cam Ruiz', 'u-cam', running, { runs }), POD('Dana Shah', 'u-dana', 0)],
  });

  assert.deepEqual(counted(0, 1), [
    'warn | Your agent stops until Workbench is updated again. | Your conversations are kept.',
    'warn | Alex Chen\'s agent restarts. 1 of their automation runs is running now and will stop. | ',
    'warn | Cam Ruiz\'s agent stops until Workbench is updated again. | 1 of their automation runs is running now and will stop. Everything they have is kept.',
  ]);
  assert.deepEqual(counted(2, 1).slice(1), [
    'warn | Alex Chen\'s agent restarts. 2 of their conversations and 1 automation run are running now and will stop. The conversations can be resumed afterwards. | ',
    'warn | Cam Ruiz\'s agent stops until Workbench is updated again. | 2 of their conversations and 1 automation run are running now and will stop. Everything they have is kept.',
  ]);
  assert.match(counted(3, 2)[1], /3 of their conversations and 2 automation runs are running now/);
  assert.deepEqual(counted(0, 0).map((l) => l.split(' | ')[1]), ['Your agent stops until Workbench is updated again.', 'Cam Ruiz\'s agent stops until Workbench is updated again.'], 'nothing of A\'s runs: no line about A');
  assert.match(counted(1, null)[1], /^warn \| Alex Chen's agent may restart\. Any of their running conversations will stop; they can be resumed afterwards\./, 'a count unread');
  // The others' fix: none running, and unread.
  assert.match(lines({ me: 'u-cam', adopted: false }).at(-1), /Dana Shah's agent stops until Workbench is updated again\. \| Everything they have is kept\.$/);
  assert.match(lines({ me: 'u-alex', adopted: true, pods: [...PODS, POD('Eli Park', 'u-eli', null)] }).at(-1), /\| Any of their running conversations will stop\. Everything they have is kept\.$/);
  // Up to three names, then "and N others".
  const many = [PODS[0], ...['Cam Ruiz', 'Dana Shah', 'Eli Park', 'Fay Wong', 'Gus Hale'].map((n, k) => POD(n, `u-${ k }`, 1))];

  assert.match(lines({ me: 'u-alex', adopted: true, pods: many })[1], /^warn \| Cam Ruiz's, Dana Shah's, Eli Park's and 2 others' agents stop until Workbench is updated again\. \| 5 of their conversations are running now/);
  assert.match(lines({ me: 'u-alex', adopted: true, pods: many.slice(0, 5) })[1], /Eli Park's and 1 other's agents stop/);
  // A target that knows them: no line about anyone else's, and a stopped pod has nothing to stop.
  assert.deepEqual(lines({ me: 'u-alex', adopted: true, target: '0.3.904' }), ['info | Your agent does not restart. Its running conversations continue. | ']);
  assert.equal(lines({ me: 'u-alex', adopted: true, pods: PODS.map((p) => ({ ...p, state: 'stopped' })) }).length, 1);
  assert.equal(goBackAgentsStops(POD('X', 'u-x', 0, { version: '' }), '0.3.999'), true, 'a pod that does not say its release stops, to be safe');
  assert.equal(goBackAgentsStops(PODS[0], '0.3.100'), false, 'the adopted pod is never stopped');
  // No pods read (a dev-api before phase 3): the one line it has always been.
  assert.deepEqual(lines({ pods: null, adopted: null }), ['info | The agent does not restart. Running conversations continue. | ']);
  assert.deepEqual(lines({ pods: null, adopted: null, restarts: null }), ['warn | The agent may restart. Any running conversations will stop; they can be resumed afterwards. | ']);
  // The viewer is never among the others, whatever the list says.
  for (const me of ['u-alex', 'u-cam', 'u-dana']) {
    const others = goBackAgentsLines({
      target: '0.3.903', restarts: true, conversations: 0, me, adopted: me === 'u-alex', pods: PODS,
    }).filter((l) => l.id !== 'own');
    const name = PODS.find((p) => p.userId === me).name;

    assert.ok(others.every((l) => !l.text.includes(name)), me);
  }
});

test('the Go back sheet draws each line with its fix, and reads the pods only when it opens', () => {
  const sheet = read('components/version/GoBackSheet.vue');

  assert.match(sheet, /<UiStatusLine\n\s+v-for="line in agentLines"\n\s+:key="line\.id"\n\s+:state="line\.state"\n\s+:spoken="''"\n\s+:data-testid="line\.id === 'own' \? 'go-back-agent' : `go-back-agent-\$\{ line\.id \}`"\n\s+>\n\s+\{\{ line\.text \}\}\n\s+<template\n\s+v-if="line\.fix"\n\s+#fix\n\s+>/);
  assert.match(sheet, /return goBackAgentsLines\(\{\n\s+target: this\.choice\.version, restarts: this\.choice\.restarts \?\? null, conversations: this\.conversations, me: this\.me, adopted: this\.adopted, pods: this\.pods,/);
  const ts = read('release-updates.ts');

  assert.match(ts, /countRunningConversations\(\)\.catch\(\(\) => undefined\);\n\s+readAgentPods\(\)\.catch\(\(\) => undefined\);\n\s+versionSheet\.open = 'go-back';/);
  assert.match(ts, /devFetch\(`\$\{ DEV_API \}\/system\/agent-pods`/);
  assert.match(read('components/version/VersionSheets.vue'), /:pods="goBackPods \? goBackPods\.pods : updates\.agentPods"/);
});

// ── The two primitives (G6, G7) and the start states' words ───────────────────────────────────────

test('G6 and G7: one map from state to glyph and color, which UiStatusLine and UiEmptyState both draw from', () => {
  assert.deepEqual(UI_STATUS_STATES.waiting, { glyph: 'icon-history', token: '--status-waiting', spoken: 'Waiting' });
  assert.doesNotMatch(UI_STATUS_STATES.waiting.glyph, /spin/, 'still: it resolves by itself');
  assert.match(UI_STATUS_STATES.running.glyph, /icon-spin/);
  assert.equal(uiStatusState('nope'), UI_STATUS_STATES.info);
  const line = read('ui/base/UiStatusLine.vue');
  const empty = read('ui/base/UiEmptyState.vue');

  assert.match(line, /import \{ UI_STATUS_STATES, uiStatusState \} from '\.\.\/status-states\.mjs';/);
  assert.match(line, /validator: \(v\) => Object\.hasOwn\(UI_STATUS_STATES, v\),/);
  assert.match(line, /:style="\{ color: `var\(\$\{ look\.token \}\)` \}"/);
  assert.doesNotMatch(line, /--status-done|--status-error|icon-checkmark/, 'no second map');
  assert.match(empty, /import \{ uiStatusState \} from '\.\.\/status-states\.mjs';/);
  assert.match(empty, /validator: \(v\) => \['', 'running', 'waiting', 'error'\]\.includes\(v\),/);
  assert.match(empty, /return this\.look \? this\.look\.glyph : this\.icon;/, '`icon` is ignored when `state` is set');
  const catalog = JSON.parse(read('ui/catalog.json'));

  assert.match(catalog.base.UiStatusLine.purpose, /waiting as a still clock/);
  assert.ok(catalog.base.UiEmptyState.props.includes('state'));
  assert.match(catalog.base.UiEmptyState.purpose, /`state` \(running, waiting, error\)/);
});

test('review 4.1 to 4.3: the start states\' words, every reason code worded, and the previews', () => {
  const at = (ms) => new Date(NOW - ms).toISOString();
  const view = (agent, o) => agentStartView(agent, { now: NOW, ...o });

  assert.deepEqual(view({ state: 'starting', since: at(1000) }), {
    state: 'starting', glyph: 'running', text: 'Starting your agent…', fix: 'This takes about a minute.', quote: '', action: null, composer: true,
  });
  assert.equal(view({ state: 'starting', since: at(AGENT_START_SLOW_MS) }).text, 'Still starting your agent…');
  assert.equal(view({ state: 'starting', since: at(AGENT_START_LATE_MS) }).text, 'Your agent didn\'t start.');
  assert.equal(view({ state: 'no-room' }).glyph, 'waiting');
  assert.equal(view({ state: 'no-room' }).action, null, 'no room has no button');
  assert.equal(view({ state: 'restarting', restart: { workspaces: ['lte-issue-1'] } }).fix, 'So it can work in lte-issue-1. Your conversations are kept.');
  for (const code_ of ['unschedulable', 'image', 'crashed', 'refused', 'missing', 'timeout']) {
    assert.ok(AGENT_START_REASONS[code_], code_);
    assert.equal(view({ state: 'failed', reason: code_ }).text, `Your agent didn't start: ${ AGENT_START_REASONS[code_] }.`);
  }
  const failed = view({ state: 'failed', reason: 'image', message: 'Back-off pulling image "node:24"' });

  assert.equal(failed.quote, '', 'the pod\'s own words only for an administrator');
  assert.equal(view({ state: 'failed', reason: 'image', message: 'Back-off' }, { admin: true }).quote, 'Back-off');
  assert.deepEqual(failed.action, { id: 'start', label: 'Try again' });
  assert.equal(failed.composer, false, 'nothing sent could go anywhere');
  assert.equal(view({ state: 'failed', reason: 'other' }).text, 'Your agent didn\'t start.');
  // A workspace on another cluster is not a failed start (the designer's 10.1).
  assert.ok(!('downstream' in AGENT_START_REASONS));
  assert.deepEqual(agentStartDownstream('Alex Chen'), {
    state: 'downstream', icon: 'icon-cluster', title: 'Your agent can\'t work in this workspace yet', description: 'This workspace is on another cluster. For now, only Alex Chen\'s agent works on other clusters.', action: null, composer: false,
  });
  assert.equal(agentStartDownstream('').description, 'This workspace is on another cluster. For now, only Workbench\'s first agent works on other clusters.');
  assert.equal(view({ state: 'running' }), null);
  assert.equal(view({ state: 'stopped' }), null, 'stopped is not drawn');
  for (const [id, state] of [['agent-starting', 'starting'], ['agent-slow', 'slow'], ['agent-failed', 'failed'], ['agent-no-room', 'no-room'], ['agent-restarting', 'restarting']]) {
    assert.equal(view(agentStartPreview(id, NOW)).state, state, id);
  }
  assert.equal(agentStartPreview('restart-waiting', NOW).restart.busy.length, 1);
  assert.equal(agentStartPreview('restart-waiting-many', NOW).restart.busy.length, 6, 'more than the five rows the tab body shows');
  assert.equal(agentStartPreview('nope', NOW), null);
});
