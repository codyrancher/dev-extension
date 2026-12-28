// What may close an idle conversation. Every refusal here is somebody's work surviving, so a pass
// over a transcript that cannot be understood has to come out as "keep".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  decide, inProgress, lastStampMs, lastStepMs, processes, subagentsOf, BACKGROUND_LIMIT_MS, IDLE_MS
} from '../seed/agent/rest-idle.mjs';
import { activityBucket } from '../agent-activity.mjs';
import { paneReadyScript } from '../pane-send.mjs';
import { identityTitle } from '../workspace-identity.mjs';

const NOW = Date.parse('2026-11-02T12:00:00Z');
const IDLE = NOW - IDLE_MS - 60_000;
const at = (ms) => new Date(ms).toISOString();

const line = (o) => JSON.stringify({ timestamp: at(IDLE), ...o });
const prompt = (text = 'do it') => line({ type: 'user', message: { content: text } });
const said = (stop = 'end_turn', content = [{ type: 'text', text: 'done' }]) => line({ type: 'assistant', message: { stop_reason: stop, content } });
const use = (id, name = 'Bash', input = {}) => said('tool_use', [{
  type: 'tool_use', id, name, input
}]);
const result = (id) => line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
const ended = line({ type: 'system', subtype: 'turn_duration' });
const finished = [prompt(), said(), ended].join('\n');

const conversation = (over = {}) => ({
  command:      '/bin/bash /seed/claude-session.sh q id',
  windows:      1,
  claudes:      1,
  children:     [],
  conversation: 'abc',
  queued:       false,
  tail:         finished,
  crons:        0,
  activity:     [IDLE],
  ...over,
});

test('a finished conversation idle past the limit may close', () => {
  assert.equal(decide(conversation(), NOW), '');
});

test('idle means thirty minutes since anything at all touched it', () => {
  assert.match(decide(conversation({ activity: [IDLE, NOW - IDLE_MS + 60_000] }), NOW), /active/);
  assert.match(decide(conversation({ activity: [IDLE, NaN] }), NOW), /could not be read/);
  assert.match(decide(conversation({ activity: [] }), NOW), /could not be read/);
});

test('what is not one claude that can be resumed stays', () => {
  assert.notEqual(decide(conversation({ command: '/bin/bash' }), NOW), '');
  assert.notEqual(decide(conversation({ command: 'agy-session.sh' }), NOW), '');
  assert.notEqual(decide(conversation({ claudes: 0 }), NOW), '');
  assert.notEqual(decide(conversation({ windows: 2 }), NOW), '');
  assert.match(decide(conversation({ conversation: '' }), NOW), /resume/);
  assert.match(decide(conversation({ tail: null }), NOW), /transcript/);
  assert.match(decide(conversation({ queued: true }), NOW), /prompt/);
});

test('a process under claude stays, unless it is an MCP server', () => {
  assert.equal(decide(conversation({ children: ['npm exec figma-developer-mcp --stdio'] }), NOW), '');
  assert.match(decide(conversation({ children: ['npm exec figma-developer-mcp', 'yarn test'] }), NOW), /running under claude/);
});

test('a cron not deleted stays, until it would have expired', () => {
  assert.match(decide(conversation({ crons: 1 }), NOW), /cron/);
  assert.equal(decide(conversation({ crons: 1, activity: [NOW - (8 * 24 * 3600_000)] }), NOW), '');
  assert.equal(decide(conversation({ crons: 0 }), NOW), '');
});

test('a turn is over only when the transcript says so', () => {
  const ask = (...lines) => inProgress(lines.join('\n'), NOW, IDLE);

  assert.equal(ask(prompt(), said(), ended), '');
  assert.equal(ask(prompt(), said()), '');
  assert.equal(ask(prompt(), line({ type: 'user', message: { content: '[Request interrupted by user]' } })), '');
  assert.match(ask(prompt()), /not ended/);
  assert.match(ask(prompt(), use('a'), result('a')), /not ended/);
  assert.match(ask('', 'not json at all'), /no finished turn/);
  assert.match(ask(''), /no finished turn/);
});

test('a tool with no result stays, which is also a question waiting for its answer', () => {
  const ask = (...lines) => inProgress(lines.join('\n'), NOW, IDLE);

  assert.match(ask(prompt(), use('a', 'Bash')), /no result/);
  assert.match(ask(prompt(), use('q', 'AskUserQuestion')), /no result/);
  assert.equal(ask(prompt(), use('q', 'AskUserQuestion'), result('q'), said(), ended), '');
});

test('something in the background stays until it has reported back', () => {
  const started = [prompt(), use('b', 'Agent', { run_in_background: true }), result('b'), said(), ended];
  const reported = line({ type: 'attachment', content: '<task-notification><tool-use-id>b</tool-use-id></task-notification>' });

  assert.match(inProgress(started.join('\n'), NOW, IDLE), /background/);
  assert.equal(inProgress([...started, reported, said(), ended].join('\n'), NOW, IDLE), '');
  assert.match(inProgress([prompt(), use('w', 'Workflow'), result('w'), said(), ended].join('\n'), NOW, IDLE), /background/);
  assert.equal(inProgress(started.join('\n'), NOW, NOW - (25 * 3600_000)), '', 'one that never came back in a day is not coming');
});

// A subagent's own transcript, as the CLI writes it beside the conversation's: every line a sidechain's.
const side = (o) => JSON.stringify({ timestamp: at(IDLE), isSidechain: true, agentId: 'v1', ...o });
const subagentRan = (...tail) => tail.join('\n');
const sideAsked = side({ type: 'user', message: { content: 'Verify the build.' } });
const sideUse = (id) => side({ type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'sleep 3600' } }] } });
const sideResult = (id) => side({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
const sideDone = side({ type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Verified.' }] } });
// This claude started an hour before the conversation went idle; the verifier's last step was 50 minutes before that.
const STARTED = IDLE - 3600_000;
const quiet = IDLE - (50 * 60_000);

test('a subagent still working keeps its conversation, however long ago it was launched and however quiet it is', () => {
  // The launch is long out of the tail, the conversation's turn is over, and nothing has been written for 80 minutes.
  const running = (tail, wroteMs = quiet) => decide(conversation({ started: STARTED, subagents: [{ id: 'v1', wroteMs, tail }] }), NOW);

  assert.match(running(subagentRan(sideAsked, sideUse('x'))), /subagent v1 is still working/, 'a tool call with no result (2026-12-21)');
  assert.match(running(subagentRan(sideAsked, sideUse('x'), sideResult('x'))), /subagent v1/, 'waiting for its model');
  assert.match(running(subagentRan(sideAsked)), /subagent v1/, 'just asked');
  assert.match(running(null), /subagent v1/, 'its transcript could not be read');
  assert.match(running(subagentRan(sideAsked, sideUse('x')), STARTED + 1), /subagent v1/, 'written in the second this claude started');
  assert.match(decide(conversation({ started: NaN, subagents: [{ id: 'v1', wroteMs: quiet, tail: sideUse('x') }] }), NOW), /subagent v1/,
    'when the claude\'s start is unknown');
  // Mutations: the subagent check gone, or a subagent's lines read as the conversation's own (skipped as sidechains).
});

test('a conversation whose subagents have all finished, or died with an earlier claude, closes as before', () => {
  const closes = (...subagents) => decide(conversation({ started: STARTED, subagents }), NOW);
  const finishedSub = subagentRan(sideAsked, sideUse('x'), sideResult('x'), sideDone);

  assert.equal(closes(), '');
  assert.equal(closes({ id: 'v1', wroteMs: quiet, tail: finishedSub }, { id: 'v2', wroteMs: quiet, tail: finishedSub }), '');
  // The 15:04 one: mid-call when the pod restarted, so it is nobody's now, and stays mid-call in its transcript.
  assert.equal(closes({ id: 'v3', wroteMs: STARTED - 1, tail: sideUse('x') }), '', 'a subagent of an earlier claude is dead');
  // A claude up for two days, and its subagent silent for one: stuck, not working.
  const longUp = (wroteMs) => decide(conversation({ started: NOW - (2 * BACKGROUND_LIMIT_MS), subagents: [{ id: 'v4', wroteMs, tail: sideUse('x') }] }), NOW);

  assert.equal(longUp(NOW - BACKGROUND_LIMIT_MS), '', 'a day of silence');
  assert.match(longUp(NOW - BACKGROUND_LIMIT_MS + 60_000), /subagent v4/);
  // Mutations: an earlier claude's subagent counted, or no limit on silence.
});

test('the subagents are read from the transcript\'s own folder: each agent-<id>.jsonl, and only one that may still run', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rest-sub-'));
  const transcript = path.join(dir, 'abc.jsonl');
  const sub = path.join(dir, 'abc', 'subagents');
  const touch = (file, text, ms) => {
    fs.writeFileSync(file, text);
    fs.utimesSync(file, ms / 1000, ms / 1000);
  };

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(sub, 'model-calls'), { recursive: true });
  touch(transcript, finished, IDLE);
  touch(path.join(sub, 'agent-a1.jsonl'), subagentRan(sideAsked, sideDone), quiet);
  touch(path.join(sub, 'agent-a1.meta.json'), '{"agentType":"general-purpose"}', quiet);
  touch(path.join(sub, 'agent-a2.jsonl'), sideUse('x'), STARTED - 60_000);
  const read = subagentsOf(transcript, STARTED, NOW).sort((x, y) => x.id.localeCompare(y.id));

  assert.deepEqual(read.map((s) => [s.id, Math.round(s.wroteMs), s.tail === '' ? 'not read' : 'read']), [['a1', quiet, 'read'], ['a2', STARTED - 60_000, 'not read']]);
  assert.equal(decide(conversation({ started: STARTED, subagents: read }), NOW), '');
  fs.appendFileSync(path.join(sub, 'agent-a1.jsonl'), `\n${ sideUse('y') }`);
  assert.match(decide(conversation({ started: STARTED, subagents: subagentsOf(transcript, STARTED, NOW) }), NOW), /subagent a1/);
  assert.deepEqual(subagentsOf(path.join(dir, 'none.jsonl'), STARTED, NOW), []);
  // Mutation: the meta file read as a subagent's transcript - it shows no finished turn, and keeps it.
});

test('ps says how long each process has run, which is how a subagent of an earlier claude is told from a live one', () => {
  const me = processes().find((p) => p.pid === process.pid);

  assert.ok(me && Number.isInteger(me.elapsed) && me.elapsed >= 0 && me.elapsed < 3600, JSON.stringify(me));
  assert.match(me.args, /node/);
});

// The CLI's own forms (2026-12-21): an Agent's result, a SendMessage that woke a subagent, and the notification.
const asyncLaunched = (id, agent) => line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: `Async agent launched successfully.\nagentId: ${ agent } (internal ID)\nThe agent is working in the background.` }] }] } });
const resumedBy = (id, agent) => line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: JSON.stringify({ success: true, message: `Resuming agent ${ agent.slice(0, 7) }`, resumedAgentId: agent }) }] }] } });
const notice = (agent, toolUse = 'toolu_x', type = 'queue-operation') => line({ type, operation: 'enqueue', content: `<task-notification>\n<task-id>${ agent }</task-id>\n<tool-use-id>${ toolUse }</tool-use-id>\n<status>completed</status>\n</task-notification>` });

test('a subagent woken by SendMessage, or launched by an Agent call that did not say run_in_background, stays until it reports back', () => {
  const ask = (...lines) => inProgress(lines.join('\n'), NOW, IDLE);
  const resume = [prompt(), use('s', 'SendMessage', { to: 'v1', message: 'go on' }), resumedBy('s', 'v1'), said(), ended];
  const launch = [prompt(), use('g', 'Agent', { prompt: 'verify' }), asyncLaunched('g', 'v2'), said(), ended];

  assert.match(ask(...resume), /resumed subagent in the background has not reported back/);
  // Its notification from before it was woken is not this run's end.
  assert.match(ask(notice('v1'), ...resume), /resumed subagent/);
  // The CLI's request logs quote the tag in tool descriptions, and carry ids that have not reported.
  assert.match(ask(...resume, line({ type: 'api-request-blob', body: `<task-notification><task-id>v1</task-id></task-notification>` })), /resumed subagent/);
  assert.match(ask(...launch), /Agent in the background/);
  assert.match(ask(prompt(), use('h', 'Bash', { run_in_background: 'true' }), result('h'), said(), ended), /Bash in the background/, 'as a string');
  // An Agent that ran in its call, whose result is its answer, has nothing more to report.
  assert.equal(ask(prompt(), use('f', 'Agent', { prompt: 'look' }), result('f'), said(), ended), '');
  // Mutations: resumes not counted; an Agent's async result not counted; a notification read from any line, or from
  // anywhere in the tail whatever its order; run_in_background only as a boolean.
});

test('a woken or launched subagent with its notification closes', () => {
  const ask = (...lines) => inProgress(lines.join('\n'), NOW, IDLE);

  assert.equal(ask(prompt(), use('s', 'SendMessage', { to: 'v1' }), resumedBy('s', 'v1'), resumedBy('s', 'v1'), said(), ended, notice('v1'), said(), ended), '');
  assert.equal(ask(prompt(), use('g', 'Agent', {}), asyncLaunched('g', 'v2'), said(), ended, notice('v2', 'g', 'attachment'), said(), ended), '');
  assert.equal(ask(prompt(), use('g', 'Agent', {}), asyncLaunched('g', 'v2'), said(), ended, notice('v2', 'other', 'user'), said(), ended), '', 'by its agent id');
  assert.equal(ask(prompt(), use('g', 'Agent', { run_in_background: true }), asyncLaunched('g', 'v2'), said(), ended, notice('v2', 'other'), said(), ended), '');
  // A second wake after the first one's end is pending again, until its own.
  assert.match(ask(prompt(), use('s', 'SendMessage', {}), resumedBy('s', 'v1'), said(), ended, notice('v1'), prompt(), use('t', 'SendMessage', {}), resumedBy('t', 'v1'), said(), ended), /resumed/);
});

test('a wake-up stays until it is overdue, and a stopped one does not count', () => {
  const wake = (input) => [prompt(), use('z', 'ScheduleWakeup', input), result('z'), said(), ended].join('\n');

  assert.match(inProgress(wake({ delaySeconds: 3600 }), NOW, IDLE), /wake-up/);
  assert.equal(inProgress(wake({ stop: true }), NOW, IDLE), '');
  assert.equal(inProgress(wake({ delaySeconds: 60 }), IDLE + 3_000_000, IDLE), '');
});

test('the last thing that happened ignores lines with no stamp, which the CLI rewrites while idle', () => {
  assert.equal(lastStampMs(`${ finished }\n{"type":"ai-title","title":"x"}\n`), IDLE);
  assert.ok(Number.isNaN(lastStampMs('{"type":"ai-title"}')));
  assert.ok(Number.isNaN(lastStampMs(null)));
});

test('closed for being idle reads as idle and never as finished', () => {
  assert.equal(activityBucket({
    alive: false, resting: true, event: 'Stop', at: at(NOW), wroteAgo: 5000
  }, NOW - 3600_000, NOW), 'idle');
});

test('the wiring: the pod closes on a timer, a send wakes, the hook stays quiet', () => {
  const read = (file) => fs.readFileSync(new URL(`../${ file }`, import.meta.url), 'utf8');

  assert.match(read('dev-api/server.mjs'), /'rest-idle'\]/);
  assert.match(read('dev-api/server.mjs'), /setInterval\(\(\) => restIdle\(\)/);
  assert.match(read('seed/agent/sessions.sh'), /exec node \/seed\/rest-idle\.mjs/);
  assert.match(read('seed/shell.sh'), /sessions\/\$SESSION\.resting/);
  assert.match(read('seed/chat-hook.mjs'), /\.resting`\)\)\) \{\s+process\.exit\(0\)/);
  assert.match(read('chat-conversation.ts'), /if \(!attached\.value\) \{\s+const onSocketNow = await wake\(\);/);
  assert.match(read('conversations.ts'), /said === 'NOPANE' && !woken && workspace/);
  assert.ok(paneReadyScript({ pane: 'p' }).some((l) => l.includes('bypass permissions') && l.includes('shift\\+tab to cycle')));
});

test('a tab: rename and close are in its menu on every strip, and the middle button closes it', () => {
  const tab = fs.readFileSync(new URL('../components/tabbed/ConversationTab.vue', import.meta.url), 'utf8');

  assert.match(tab, /\['rename', \.\.\.\(Array\.isArray\(this\.actions\) \? this\.actions : \[\]\), 'close'\]/);
  assert.match(tab, /if \(id === 'rename'\) \{\s+this\.startRename\(\);/);
  assert.match(tab, /@mousedown\.middle\.prevent\s+@auxclick\.middle\.stop\.prevent="onMiddle"/);
  assert.doesNotMatch(tab, /control--rename|control--close/, 'only the caret is drawn on the tab');
});

test('a workspace is called by its work, and never by how it is run', () => {
  const status = fs.readFileSync(new URL('../workspace-status.ts', import.meta.url), 'utf8');

  assert.match(status, /export function workspaceTitle\([^\n]*\{\n  return identityTitle\(workspace, resolved\);\n\}/);
  assert.equal(identityTitle({ name: 'lte-issue-101', title: 'Menu stays open' }, 'Another'), 'Menu stays open');
  assert.equal(identityTitle({ name: 'lte-issue-101' }, 'Menu stays open'), 'Menu stays open');
  assert.equal(identityTitle({ name: 'lte-issue-101' }), 'issue-101');
  assert.equal(identityTitle({ name: 'render-lte-test' }), 'render-lte-test');
});

test('it runs through a symlink, which is what every file in /seed is', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rest-'));

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // A stand-in tmux with nothing to list, so reaching the end proves main ran.
  fs.writeFileSync(path.join(dir, 'tmux'), '#!/bin/sh\n', { mode: 0o755 });
  fs.symlinkSync(fileURLToPath(new URL('../seed/agent/rest-idle.mjs', import.meta.url)), path.join(dir, 'rest-idle.mjs'));
  const run = spawnSync('node', [path.join(dir, 'rest-idle.mjs'), '--dry-run'], {
    encoding: 'utf8', env: { ...process.env, PATH: `${ dir }:${ process.env.PATH }` },
  });

  assert.match(run.stdout, /^@@END$/m);
});

test('the drawer: closing the last conversation leaves it empty rather than starting another', () => {
  const panel = fs.readFileSync(new URL('../components/AgentPanel.vue', import.meta.url), 'utf8');
  const close = panel.slice(panel.indexOf('async closeSession'), panel.indexOf('// Naming'));

  assert.doesNotMatch(close, /startNew/);
  // None left: the Assistant's tab, pinned first (2026-12-02), and nothing started.
  assert.match(panel, /if \(!this\.sessions\.length\) \{\s+this\.select\(ASSISTANT_TAB\);\s+return;\s+\}/);
  // Under the Assistant's ask, the panel's other starters fill a new conversation's box without sending (onboarding P4, R16).
  assert.match(panel, /pad="4"\n\s+data-testid="agent-panel-start"[\s\S]*?@click="pickPrompt\(prompt\)"/);
});

/* ── Antigravity (agy-session.sh) ─────────────────────────────────────────────────────────────── */

const UUID = '5e4ae061-0f24-4e9a-bb0e-6a4f1eeb1521';
const step = (o) => ({ created_at: at(IDLE), status: 'DONE', ...o });
const asked = step({ type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'do it' });
const called = (name = 'run_command') => step({ type: 'PLANNER_RESPONSE', source: 'MODEL', tool_calls: [{ name, args: {} }] });
const answered = step({ type: 'GENERIC', source: 'MODEL', content: 'Created At: 2026-11-02T11:28:00Z\nCompleted At: 2026-11-02T11:28:01Z' });
const replied = step({ type: 'PLANNER_RESPONSE', source: 'MODEL', content: 'Done.' });
const RULE = '─'.repeat(80);
/** agy at its prompt, as the pane draws it. */
const IDLE_SCREEN = [RULE, '>', RULE, '? for shortcuts                                    auto · Gemini 4 Neon · medium'].join('\n');
const stop = (over = {}) => ({
  event: 'Stop', at: at(IDLE), terminationReason: 'NO_TOOL_CALL', fullyIdle: true, cli: 'agy', ...over
});

const agyPane = (over = {}) => ({
  command:      '/bin/bash /seed/agy-session.sh \'/workspace/.queue/agent-1\' \'/workspace/sessions/agent-1.id\'',
  windows:      1,
  agys:         1,
  children:     [],
  conversation: UUID,
  queued:       false,
  status:       {
    at: at(IDLE), conversation: UUID, state: 'idle', confirming: false, queued: 0, tasks: 0, subagents: [{ name: 'self', role: 'r', status: 'completed' }],
  },
  hook:         stop(),
  steps:        [asked, called(), answered, replied],
  screen:       IDLE_SCREEN,
  activity:     [IDLE],
  ...over,
});
const withStatus = (over) => agyPane({ status: { ...agyPane().status, ...over } });

test('an Antigravity pane idle past the limit, its turn over, may close', () => {
  assert.equal(decide(agyPane(), NOW), '');
});

test('an agy pane closes only with one agy in it and a uuid to resume it by', () => {
  assert.match(decide(agyPane({ agys: 0 }), NOW), /not one agy/);
  assert.match(decide(agyPane({ agys: 2 }), NOW), /not one agy/);
  assert.match(decide(agyPane({ windows: 2 }), NOW), /not one agy/);
  // agy-session.sh resumes by the uuid alone: with none, its next start is a new conversation.
  assert.match(decide(agyPane({ conversation: '' }), NOW), /resume/);
  assert.match(decide(agyPane({ conversation: undefined }), NOW), /resume/);
  assert.match(decide(agyPane({ conversation: 'not-a-conversation' }), NOW), /resume/);
});

test('agy working by its own state stays', () => {
  for (const state of ['working', 'tool_use', 'initializing', 'reviewing', 'authenticating', 'error', '']) {
    assert.match(decide(withStatus({ state }), NOW), /Antigravity says it is/, state);
  }
  assert.match(decide(withStatus({ confirming: true }), NOW), /not idle/, 'a permission it is asking for');
  assert.match(decide(withStatus({ tasks: 1 }), NOW), /not idle/, 'a background task');
  assert.match(decide(withStatus({ subagents: [{ name: 'self', role: 'r', status: 'running' }] }), NOW), /not idle/, 'a subagent');
  assert.match(decide(agyPane({ screen: `${ RULE }\n>\n${ RULE }\nesc to cancel                    auto · Gemini 4 Neon · medium` }), NOW), /not idle/, 'a turn its footer says is running');
  assert.match(decide(agyPane({ hook: stop({ fullyIdle: false }) }), NOW), /not idle/, 'a Stop that waits on background work');
});

test('a question agy is waiting on stays', () => {
  const question = agyPane({ steps: [asked, called('ask_question')], hook: { event: 'PostInvocation', at: at(IDLE), cli: 'agy' } });

  assert.notEqual(decide(question, NOW), '');
  const dialog = fs.readFileSync(new URL('./fixtures/agy/screens/question-dialog.txt', import.meta.url), 'utf8').split('\n').filter((l) => !l.startsWith('#')).join('\n');

  assert.match(decide({ ...question, screen: dialog }, NOW), /not idle: Waiting for your answer/);
});

test('a prompt queued for agy stays, in the queue directory or in its own input queue', () => {
  assert.match(decide(agyPane({ queued: true }), NOW), /prompt is waiting/);
  assert.match(decide(withStatus({ queued: 1 }), NOW), /queue/);
  assert.match(decide(agyPane({ screen: `▸ and the tests too (alt+m to send immediately)\n${ IDLE_SCREEN }` }), NOW), /queue/);
});

test('agy active in the last thirty minutes stays, and so does one whose activity cannot be read', () => {
  assert.match(decide(agyPane({ activity: [IDLE, NOW - IDLE_MS + 60_000] }), NOW), /active/);
  assert.match(decide(agyPane({ activity: [IDLE, NaN] }), NOW), /could not be read/);
  assert.match(decide(agyPane({ activity: [] }), NOW), /could not be read/);
});

test('a process under agy stays, unless it is an MCP server: an idle agy runs none', () => {
  assert.match(decide(agyPane({ children: ['/bin/bash -c yarn test'] }), NOW), /running under agy/);
  assert.match(decide(agyPane({ children: ['npx -y figma-developer-mcp --stdio', 'node vite.js'] }), NOW), /running under agy/);
  assert.equal(decide(agyPane({ children: ['npx -y figma-developer-mcp --stdio'] }), NOW), '');
});

test('agy\'s state, transcript or screen that cannot be read keeps it', () => {
  assert.match(decide(agyPane({ status: null }), NOW), /state could not be read/);
  assert.match(decide(withStatus({ conversation: '0e1c0de9-22b1-4baf-a5b2-1835e72cd51f' }), NOW), /state could not be read/, 'another conversation\'s');
  assert.match(decide(agyPane({ steps: null }), NOW), /transcript could not be read/);
  assert.match(decide(agyPane({ screen: null }), NOW), /screen could not be read/);
  assert.match(decide(agyPane({ steps: [] }), NOW), /no finished turn/);
});

test('a turn agy\'s steps leave open stays, unless agy stopped it short after its last step', () => {
  const open = [asked, called(), answered];

  assert.match(decide(agyPane({ steps: [asked, called()] }), NOW), /not ended/, 'a call with no result');
  assert.match(decide(agyPane({ steps: open }), NOW), /not ended/, 'a result the model has not answered');
  assert.match(decide(agyPane({ steps: [asked] }), NOW), /not ended/, 'a prompt with no reply');
  assert.match(decide(agyPane({ steps: open, hook: stop() }), NOW), /not ended/, 'a Stop for a reply that is not in the steps is not believed');
  // An error goes to agy's database, not its transcript (2 of the 25 rested by hand on 2026-12-03).
  assert.equal(decide(agyPane({ steps: open, hook: stop({ terminationReason: 'ERROR', error: 'transport error (NotFound, HTTP 404)' }) }), NOW), '');
  assert.equal(decide(agyPane({ steps: open, hook: stop({ terminationReason: 'USER_CANCELED' }) }), NOW), '');
  assert.match(decide(agyPane({ steps: open, hook: stop({ terminationReason: 'ERROR', at: at(IDLE - 60_000) }) }), NOW), /not ended/, 'a Stop before the last step was an earlier turn\'s');
});

test('the last thing that happened in an agy transcript is its newest step', () => {
  assert.equal(lastStepMs([step({ created_at: at(IDLE - 5000) }), step({}), { type: 'CHECKPOINT' }]), IDLE);
  assert.ok(Number.isNaN(lastStepMs([{ type: 'CHECKPOINT' }])));
  assert.ok(Number.isNaN(lastStepMs(null)));
});

test('agy\'s reader travels beside it in /seed, and its panes are read as agy\'s', () => {
  const genSeed = fs.readFileSync(new URL('../../../scripts/gen-seed.mjs', import.meta.url), 'utf8');
  const source = fs.readFileSync(new URL('../seed/agent/rest-idle.mjs', import.meta.url), 'utf8');

  assert.match(genSeed, /const SHARED = \[[^\]]*'agy-state\.mjs', 'agy-listing\.mjs'/);
  assert.match(source, /await import\('\.\/agy-state\.mjs'\)/);
  assert.match(source, /\/agy-session\\\.sh\/\.test\(row\.command\) \? readAgyConversation : readConversation/);
});
