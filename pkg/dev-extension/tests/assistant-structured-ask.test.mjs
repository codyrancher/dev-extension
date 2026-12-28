// The Assistant's "… is asking you" row for a structured chat (machines verifier, C11, 2026-12-21): a machine chat
// stopped on a question showed under Needs you but had no Asking row, because dev-api read the question from a pod
// transcript or the hook's state file, and a structured chat may have neither. Antigravity over ACP runs no hooks, and
// a machine chat's transcript is on the machine. dev-api now reads it from agents-api's `ask`, the adapter's open
// request (agent-conversations.mjs adapterAsk), over what the transcript and hook said. Each request here is the one
// its adapter opens; it travels state-api.mjs's adapterFactOverlay, the listing's record, dev-api's row, detailOf
// (server.mjs) and the Assistant's askingMessages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { foldConversations } from '../agent-conversations.mjs';
import { agentsListingRow, agentsListingState } from '../dev-api/agents-listing.mjs';
import { askingMessages, assistantAnswer } from '../dev-api/assistant-messages.mjs';
import { agyListingDetail } from '../agy-listing.mjs';
import { artifactInside } from '../dev-api/artifacts.mjs';
import { ClaudeStreamAdapter } from '../seed/agent/claude-stream-adapter.mjs';
import { AgyAcpAdapter } from '../seed/agent/agy-acp-adapter.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const server = read('dev-api/server.mjs');
const AT = '2026-12-21T10:00:00.000Z';

/** A top-level function of `src`, whole. */
function slice(name, src = server) {
  const start = src.indexOf(`\nfunction ${ name }(`);

  assert.ok(start > 0, `${ name } in the source`);

  return src.slice(start + 1, src.indexOf('\n}\n', start) + 2);
}

const QUESTIONS = [
  { question: 'Which disk should the backup go to?', header: 'Disk', multiSelect: false, options: [{ label: 'sda' }, { label: 'sdb' }] },
];

/** The request claude-stream-adapter.mjs opens for claude's can_use_tool of `tool`. */
function claudeAsks(tool, input, body = {}) {
  const adapter = new ClaudeStreamAdapter({ id: 'agent-7', spawn: () => null });

  adapter._writeJson = () => {};
  adapter._handleControlRequest({
    type: 'control_request', request_id: 'cr-1', request: {
      subtype: 'can_use_tool', tool_name: tool, input, tool_use_id: 'toolu_cr-1', ...body,
    },
  });

  return adapter.state.activeRequests[0];
}

/** The request agy-acp-adapter.mjs opens for agy's ACP `session/ask_question`. */
function agyAsks(params) {
  const adapter = new AgyAcpAdapter({ id: 'p-lte-a-3', spawn: () => null, isLockHeld: () => false });

  adapter._handleIncomingRequest({ jsonrpc: '2.0', id: 902, method: 'session/ask_question', params });

  return adapter.state.activeRequests[0];
}

/** state-api.mjs's adapterFactOverlay for a structured chat with `requests` open and no hook state behind it. */
function overlay(id, requests) {
  const src = read('seed/agent/state-api.mjs');
  const start = src.indexOf('function adapterFactOverlay(');
  const text = src.slice(start, src.indexOf('\n}\n', start) + 2);
  const phase = requests[0]?.kind || 'idle';
  const adapter = { turnedAt: Date.parse(AT), getState: () => ({ phase, activeRequests: requests, turns: [{}] }) };
  const manager = { sessions: new Map([[id, adapter]]), restoring: new Set() };

  // eslint-disable-next-line no-new-func
  return new Function('adapterManager', `return (${ text });`)(manager)(id, null);
}

/** dev-api's row for that chat: the listing's record (foldConversations), then agents-listing.mjs. */
function rowOf(id, cli, requests) {
  const dir = {
    id, born: '2026-12-21T09:00:00.000Z', stamped: false, title: 'FAKE Back up the disks', cli, adapter: cli === 'agy' ? 'acp' : 'stream-json',
  };
  const at = Date.parse(AT) + 1_000;
  const record = foldConversations(new Map(), { dirs: [dir], facts: new Map([[id, overlay(id, requests)]]), at, now: at }).conversations[0];

  return { record, row: agentsListingRow(record) };
}

/** server.mjs's detailOf, hookAsk and askedOf, over a pod root and a sessions folder of the test's. */
function devApi(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'structured-ask-'));
  const sessions = path.join(root, 'sessions');

  fs.mkdirSync(sessions);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  // eslint-disable-next-line no-new-func
  const detailOf = new Function(
    'fs', 'AGENT_PREFIX', 'AGENT_ROOT', 'AGENT_SESSIONS', 'QUESTION_TOOLS', 'SAID_MAX', 'TAIL_BYTES', 'agyListingDetail', 'path', 'artifactInside',
    `${ [slice('detailOf'), slice('hookAsk'), slice('askedOf'), slice('tailLines')].join('\n') }\nreturn detailOf;`,
  )(fs, '/workspace/', root, sessions, new Set(['AskUserQuestion', 'ExitPlanMode']), 500, 128 * 1024, agyListingDetail, path, artifactInside);

  return {
    root,
    detail: (row) => detailOf(row, root, sessions),
    hook:   (id, hook) => fs.writeFileSync(path.join(sessions, `${ id }.state.json`), JSON.stringify(hook)),
  };
}

/** The Assistant's messages for one conversation in the document, as GET /assistant reads it. */
function assistantOf(record, detail) {
  return askingMessages([{
    id: record.id, title: record.title, workspace: record.workspace, state: agentsListingState(record), changedAt: AT, ...detail,
  }]);
}

test('what a chat last said is read from its own pod\'s directory alone, whatever path its hook wrote', (t) => {
  const api = devApi(t);
  const theirs = fs.mkdtempSync(path.join(os.tmpdir(), 'structured-ask-theirs-'));
  const line = (text) => `${ JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } }) }\n`;

  t.after(() => fs.rmSync(theirs, { recursive: true, force: true }));
  fs.writeFileSync(path.join(api.root, 'mine.jsonl'), line('FAKE mine'));
  fs.writeFileSync(path.join(theirs, 'theirs.jsonl'), line('FAKE theirs'));
  fs.symlinkSync(path.join(theirs, 'theirs.jsonl'), path.join(api.root, 'link.jsonl'));
  assert.equal(api.detail({ id: 'agent-1', transcript: '/workspace/mine.jsonl' }).said, 'FAKE mine');
  for (const at of [`../${ path.basename(theirs) }/theirs.jsonl`, 'link.jsonl', 'gone.jsonl']) {
    assert.equal(api.detail({ id: 'agent-1', transcript: `/workspace/${ at }` }).said, '', at);
  }
});

test('a structured claude chat with no transcript in the pod and no hook, as a machine chat is, asking: the Assistant\'s row', (t) => {
  const api = devApi(t);
  const { record, row } = rowOf('agent-7', 'claude', [claudeAsks('AskUserQuestion', { questions: QUESTIONS })]);

  assert.equal(row.transcript, '', 'nothing of it in the pod to read');
  assert.equal(agentsListingState(record), 'input');
  const detail = api.detail(row);

  assert.deepEqual(detail.question, { tool: 'AskUserQuestion', header: 'Which disk should the backup go to?', options: ['sda', 'sdb'] });
  const [asking] = assistantOf(record, detail);

  assert.deepEqual([asking?.kind, asking?.title, asking?.text, asking?.why], [
    'agent-asking', 'FAKE Back up the disks is asking you', 'Which disk should the backup go to?', 'Options: sda · sdb',
  ]);
  assert.equal(assistantAnswer(null, [{ ...record, state: 'input', changedAt: AT, ...detail }]).messages[0].kind, 'agent-asking', 'GET /assistant has it');
});

test('a pod Antigravity chat over ACP asking, which runs no hooks: the Assistant\'s row', (t) => {
  const api = devApi(t);
  const { record, row } = rowOf('p-lte-a-3', 'agy', [agyAsks({
    sessionId: 's-1', questions: [{ question: 'Which cluster?', header: 'Cluster', options: [{ label: 'local' }, { label: 'prod' }] }],
  })]);

  assert.equal(row.transcript, '');
  const [asking] = assistantOf(record, api.detail(row));

  assert.deepEqual([asking?.title, asking?.text, asking?.why, asking?.workspace], ['FAKE Back up the disks is asking you', 'Which cluster?', 'Options: local · prod', 'lte-a']);
});

test('a plan is a plan to approve, with the card\'s choices; an older agents-api\'s ask with no options still asks', (t) => {
  const api = devApi(t);
  const { record, row } = rowOf('agent-7', 'claude', [claudeAsks('ExitPlanMode', { plan: '## Steps\n\n1. Copy the disk.' })]);
  const [plan] = assistantOf(record, api.detail(row));

  assert.deepEqual([plan?.text, plan?.why], ['A plan to approve', 'Options: Approve · No, keep planning']);

  const older = api.detail({ ...row, ask: { tool: 'AskUserQuestion', text: 'Which disk?' } });

  assert.deepEqual(older.question, { tool: 'AskUserQuestion', header: 'Which disk?', options: [] });
  assert.equal(assistantOf(record, older)[0]?.why, 'Stopped until you answer');
  // What agents-api sends is held to the document's own bounds where dev-api takes it in, and only labels are taken.
  const long = agentsListingRow({ ...record, ask: { tool: 'AskUserQuestion', text: 'q'.repeat(400), options: ['a', 7, '', 'b'.repeat(90), 'c', 'd', 'e'] } });

  assert.deepEqual(long.ask, { tool: 'AskUserQuestion', text: 'q'.repeat(300), options: ['a', 'b'.repeat(80), 'c', 'd'] });
  assert.deepEqual(api.detail(long).question, { tool: 'AskUserQuestion', header: 'q'.repeat(120), options: ['a', 'b'.repeat(80), 'c', 'd'] });
  for (const options of [[], [7, ''], 'sda', null]) {
    assert.equal('options' in agentsListingRow({ ...record, ask: { tool: 'AskUserQuestion', text: 'x', options } }).ask, false, JSON.stringify(options));
  }
  assert.deepEqual(api.detail({ ...row, ask: { tool: 'AskUserQuestion' } }).question, { tool: 'AskUserQuestion', header: '', options: [] }, 'no text: the row says it waits');
});

test('a permission, or a subagent\'s question, is not the conversation asking: no row, whatever a hook still holds', (t) => {
  const api = devApi(t);
  const { record, row } = rowOf('agent-7', 'claude', [claudeAsks('Bash', { command: 'df -h' })]);

  assert.equal(row.ask?.tool, 'Bash');
  // An approved plan's request the hook never rewrote: the open request is the Bash, not a question.
  api.hook('agent-7', { event: 'PermissionRequest', permission: { tool: 'ExitPlanMode', input: {} } });
  assert.equal(api.detail(row).question, null);
  assert.deepEqual(assistantOf(record, api.detail(row)), []);

  const sub = rowOf('agent-7', 'claude', [claudeAsks('AskUserQuestion', { questions: QUESTIONS }, { agent_id: 'a1' })]);

  assert.equal(sub.row.ask?.subagent, true);
  assert.equal(api.detail(sub.row).question, null, 'a subagent\'s question is not the conversation\'s');
});

test('a hook\'s question for the same request keeps claude\'s own header; one for another request gives way to the open one', (t) => {
  const api = devApi(t);
  const { row } = rowOf('agent-7', 'claude', [claudeAsks('AskUserQuestion', { questions: QUESTIONS })]);

  api.hook('agent-7', { event: 'PermissionRequest', permission: { tool: 'AskUserQuestion', input: { questions: QUESTIONS } } });
  assert.deepEqual(api.detail(row).question, { tool: 'AskUserQuestion', header: 'Disk', options: ['sda', 'sdb'] });
  api.hook('agent-7', { event: 'PermissionRequest', permission: { tool: 'ExitPlanMode', input: {} } });
  assert.deepEqual(api.detail(row).question, { tool: 'AskUserQuestion', header: 'Which disk should the backup go to?', options: ['sda', 'sdb'] });
});

test('a structured chat with a transcript in the pod takes what it said from there, and what it asks from its open request', (t) => {
  const api = devApi(t);
  const { row } = rowOf('agent-7', 'claude', [claudeAsks('AskUserQuestion', { questions: QUESTIONS })]);
  const said = { type: 'assistant', message: { content: [{ type: 'text', text: 'I listed the disks.' }] } };

  // A pod chat's own hook gives its transcript, where claude writes the question only with its answer.
  fs.writeFileSync(path.join(api.root, 'claude.jsonl'), `cut\n${ JSON.stringify(said) }\n`);
  assert.deepEqual(api.detail({ ...row, transcript: '/workspace/claude.jsonl' }), {
    said: 'I listed the disks.', question: { tool: 'AskUserQuestion', header: 'Which disk should the backup go to?', options: ['sda', 'sdb'] },
  });
  // An Antigravity transcript names its own question tool; the open request is the one the chat's card answers.
  fs.copyFileSync(path.join(PKG, 'tests/fixtures/agy/transcripts/02-ask-question-pending.jsonl'), path.join(api.root, 'agy.jsonl'));
  const agy = rowOf('p-lte-a-3', 'agy', [agyAsks({ sessionId: 's-1', question: 'Which comment?', options: [{ name: 'The first' }] })]).row;

  assert.deepEqual(api.detail({ ...agy, transcript: '/workspace/agy.jsonl' }).question, { tool: 'AskUserQuestion', header: 'Which comment?', options: ['The first'] });
  assert.equal(api.detail({ ...agy, ask: undefined, transcript: '/workspace/agy.jsonl' }).question.tool, 'ask_question', 'its transcript\'s, with none open');
});

test('a tmux chat, which has no ask, reads its question from its transcript or its hook as before', (t) => {
  const api = devApi(t);
  const transcript = path.join(api.root, 'transcript.jsonl');
  const asked = {
    type: 'assistant', message: { content: [{ type: 'text', text: 'One thing first.' }, { type: 'tool_use', id: 'tu-1', name: 'AskUserQuestion', input: { questions: QUESTIONS } }] },
  };

  fs.writeFileSync(transcript, `cut\n${ JSON.stringify({ type: 'user', message: { content: 'Back up the disks' } }) }\n${ JSON.stringify(asked) }\n`);
  const row = { id: 'agent-9', transcript: '/workspace/transcript.jsonl' };

  assert.deepEqual(api.detail(row), { said: 'One thing first.', question: { tool: 'AskUserQuestion', header: 'Disk', options: ['sda', 'sdb'] } });
  api.hook('agent-8', { event: 'PermissionRequest', permission: { tool: 'ExitPlanMode', input: {} } });
  assert.deepEqual(api.detail({ id: 'agent-8', transcript: '' }), { said: '', question: { tool: 'ExitPlanMode', header: 'A plan to approve', options: [] } });
  assert.deepEqual(api.detail({ id: 'agent-6', transcript: '' }), { said: '', question: null }, 'nothing asked');
});
