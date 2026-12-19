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
  decide, inProgress, lastStampMs, lastStepMs, IDLE_MS
} from '../seed/agent/rest-idle.mjs';
import { activityBucket } from '../agent-activity.mjs';
import { paneReadyScript } from '../pane-send.mjs';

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
  assert.match(read('chat-conversation.ts'), /if \(!attached\.value\) \{\s+if \(await wake\(\)\) \{/);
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
  const body = status.slice(status.indexOf('export function workspaceTitle'), status.indexOf('// The agent\'s state is shown'));

  assert.match(body, /workspace\.title \|\| resolved \|\| \(isLte\(workspace\.name\) \? workspace\.name\.slice\(LTE_PREFIX\.length\) : workspace\.name\)/);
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
  assert.match(panel, /v-if="!loading"\n\s+pad="4"\n\s+data-testid="agent-panel-start"[\s\S]*?@click="pickPrompt\(prompt\)"/);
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
