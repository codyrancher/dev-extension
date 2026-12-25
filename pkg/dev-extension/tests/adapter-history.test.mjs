import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  projectKey,
  claudeTranscriptPath,
  agyTranscriptPath,
  readTailLines,
  beyondTail,
  claudeHistory,
  hydrateClaudeTurns,
  hydrateAgyTurns,
  hydrateAdapterHistory,
} from '../seed/agent/adapter-history.mjs';

function makeTmpDir(prefix = 'adapter-history-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeJsonl(filePath, records) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const lines = records.map((r) => (typeof r === 'string' ? r : JSON.stringify(r)));

  fs.writeFileSync(filePath, `${ lines.join('\n') }\n`, 'utf8');
}

test('projectKey converts slashes to dashes and resolves Claude transcript path', () => {
  assert.equal(projectKey('/workspaces/lte-live/dashboard'), '-workspaces-lte-live-dashboard');
  assert.equal(
    claudeTranscriptPath('sess-abc', { home: '/workspace/.home', cwd: '/workspaces/lte-live/dashboard' }),
    '/workspace/.home/.claude/projects/-workspaces-lte-live-dashboard/sess-abc.jsonl',
  );
  assert.equal(claudeTranscriptPath('', { home: '/tmp', cwd: '/a' }), '');
});

test('hydrateClaudeTurns parses multi-step turns, deduplicates message.id partials, and attaches tool_results', () => {
  const tmp = makeTmpDir();

  try {
    const home = path.join(tmp, 'home');
    const cwd = '/workspaces/demo/dashboard';
    const sessionId = 'claude-sess-42';
    const filePath = claudeTranscriptPath(sessionId, { home, cwd });

    writeJsonl(filePath, [
      // Ignored meta record & malformed line
      { type: 'user', isMeta: true, message: { role: 'user', content: 'meta ignored' } },
      '{not valid json',
      // Turn 1: User prompt
      {
        type:      'user',
        uuid:      'u-1',
        timestamp: '2026-12-16T10:00:00Z',
        message:   { role: 'user', content: 'Check git status' },
      },
      // Partial streaming snapshot for msg_1 (should be superseded by the final msg_1 record)
      {
        type:      'assistant',
        uuid:      'a-1-partial',
        timestamp: '2026-12-16T10:00:01Z',
        message:   {
          id:      'msg_1',
          role:    'assistant',
          content: [{ type: 'thinking', thinking: 'Checking...' }],
        },
      },
      // Complete snapshot for msg_1 with thinking + tool_use
      {
        type:      'assistant',
        uuid:      'a-1',
        timestamp: '2026-12-16T10:00:02Z',
        message:   {
          id:      'msg_1',
          role:    'assistant',
          content: [
            { type: 'thinking', thinking: 'I should run git status first.' },
            { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'git status' } },
          ],
        },
      },
      // tool_result user record (must NOT create a separate user turn!)
      {
        type:      'user',
        uuid:      'u-tr-1',
        timestamp: '2026-12-16T10:00:03Z',
        message:   {
          role:    'user',
          content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'On branch main\nnothing to commit', is_error: false }],
        },
      },
      // Second step of same assistant turn (new msg_2) with second thought, failed tool, and final text
      {
        type:      'assistant',
        uuid:      'a-2',
        timestamp: '2026-12-16T10:00:04Z',
        message:   {
          id:      'msg_2',
          role:    'assistant',
          content: [
            { type: 'thinking', thinking: 'Now verify lint.' },
            { type: 'tool_use', id: 'toolu_2', name: 'Bash', input: { command: 'yarn lint' } },
            { type: 'text', text: 'Working tree is clean.' },
          ],
        },
      },
      {
        type:      'user',
        uuid:      'u-tr-2',
        timestamp: '2026-12-16T10:00:05Z',
        message:   {
          role:    'user',
          content: [{ type: 'tool_result', tool_use_id: 'toolu_2', content: 'lint failed', is_error: true }],
        },
      },
    ]);

    const turns = hydrateClaudeTurns(sessionId, { home, cwd });

    assert.equal(turns.length, 2);
    assert.equal(turns[0].role, 'user');
    assert.equal(turns[0].text, 'Check git status');

    assert.equal(turns[1].role, 'assistant');
    assert.equal(turns[1].status, 'completed');
    assert.equal(turns[1].thought, 'I should run git status first.\n\nNow verify lint.');
    assert.equal(turns[1].text, 'Working tree is clean.');
    assert.equal(turns[1].toolCalls.length, 2);
    assert.deepEqual(turns[1].toolCalls[0], {
      toolCallId: 'toolu_1',
      title:      'Bash',
      kind:       'tool_use',
      status:     'completed',
      rawInput:   { command: 'git status' },
      rawOutput:  'On branch main\nnothing to commit',
      textAt:     0,
      startedAt:  Date.parse('2026-12-16T10:00:02Z'),
    });
    assert.equal(turns[1].toolCalls[1].toolCallId, 'toolu_2');
    assert.equal(turns[1].toolCalls[1].status, 'error');
    assert.equal(turns[1].toolCalls[1].rawOutput, 'lint failed');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

/** One block a line, each under its message's id, as claude 2.1 writes its transcript (C9). */
function blockLines(id, model, blocks, extra = {}) {
  return blocks.map((block, i) => ({
    type: 'assistant', uuid: `${ id }-${ i }`, timestamp: '2026-12-21T10:00:01Z', message: { id, role: 'assistant', model, content: [block] }, ...extra,
  }));
}

test('hydrateClaudeTurns keeps every block of a message claude wrote a line at a time, once each, and the model of the last reply', () => {
  const tmp = makeTmpDir();

  try {
    const filePath = path.join(tmp, 'blocks.jsonl');
    const result = (id, text) => ({ type: 'user', uuid: `r-${ id }`, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] } });

    writeJsonl(filePath, [
      { type: 'user', uuid: 'u-1', message: { role: 'user', content: 'Run the steps' } },
      ...blockLines('msg_a', 'claude-opus-5-5', [
        { type: 'thinking', thinking: 'Step one first.' },
        { type: 'text', text: 'Done 1.' },
        { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'echo 1' } },
      ]),
      result('toolu_1', 'one'),
      // Two calls at once: each its own line, the text before them.
      ...blockLines('msg_b', 'claude-opus-5-5', [
        { type: 'text', text: 'Done 2.' },
        { type: 'tool_use', id: 'toolu_2', name: 'Bash', input: { command: 'echo 2' } },
        { type: 'tool_use', id: 'toolu_3', name: 'Bash', input: { command: 'echo 3' } },
      ]),
      result('toolu_2', 'two'),
      result('toolu_3', 'three'),
      // A block said again under its message's id is the same block, not a second one.
      ...blockLines('msg_c', 'claude-opus-5-5', [
        { type: 'thinking', thinking: 'Wrap up.' },
        { type: 'thinking', thinking: 'Wrap up.' },
        { type: 'text', text: 'All done.' },
        { type: 'text', text: 'All done.' },
        { type: 'tool_use', id: 'toolu_3', name: 'Bash', input: { command: 'echo 3' } },
      ]),
      { type: 'user', uuid: 'u-2', message: { role: 'user', content: 'Once more' } },
      // claude's own message (`<synthetic>`) names no model that ran.
      ...blockLines('msg_d', '<synthetic>', [{ type: 'text', text: 'No response requested.' }]),
    ]);

    const turns = hydrateClaudeTurns('unused', { filePath });

    assert.deepEqual(turns.map((t) => [t.role, t.text]), [
      ['user', 'Run the steps'],
      ['assistant', 'Done 1.\n\nDone 2.\n\nAll done.'],
      ['user', 'Once more'],
      ['assistant', 'No response requested.'],
    ]);
    assert.equal(turns[1].thought, 'Step one first.\n\nWrap up.');
    assert.deepEqual(turns[1].toolCalls.map((c) => [c.toolCallId, c.rawOutput]), [['toolu_1', 'one'], ['toolu_2', 'two'], ['toolu_3', 'three']]);
    assert.deepEqual(turns[1].toolCalls.map((c) => turns[1].text.slice(0, c.textAt)), ['Done 1.', 'Done 1.\n\nDone 2.', 'Done 1.\n\nDone 2.'], 'each after what was said before it');
    assert.equal(turns[1].status, 'completed');
    assert.equal(turns[1].model, 'claude-opus-5-5');
    assert.equal(turns[3].model, undefined, 'not <synthetic>');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('hydrateClaudeTurns: a turn cut off after a text keeps its text and is not read as never having replied', () => {
  const tmp = makeTmpDir();

  try {
    const filePath = path.join(tmp, 'cut.jsonl');

    writeJsonl(filePath, [
      { type: 'user', uuid: 'u-1', message: { role: 'user', content: 'Run the steps' } },
      ...blockLines('msg_a', 'claude-opus-5-5', [{ type: 'text', text: 'Done 1.' }, { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: {} }]),
    ]);

    const [, turn] = hydrateClaudeTurns('unused', { filePath });

    assert.equal(turn.text, 'Done 1.');
    // "Interrupted before replying" is for a turn with no text; this one replied.
    assert.equal(turn.status, 'completed');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('hydrateAgyTurns parses native Antigravity transcript steps and prefers transcript_full.jsonl', () => {
  const tmp = makeTmpDir();

  try {
    const home = path.join(tmp, 'home');
    const sessionId = 'agy-sess-99';
    const logsDir = path.join(home, '.gemini', 'antigravity-cli', 'brain', sessionId, '.system_generated', 'logs');
    const compactPath = path.join(logsDir, 'transcript.jsonl');
    const fullPath = path.join(logsDir, 'transcript_full.jsonl');

    writeJsonl(compactPath, [
      { step_index: 0, source: 'USER', type: 'USER_INPUT', content: 'compact only' },
    ]);
    assert.equal(agyTranscriptPath(sessionId, { home }), compactPath);

    writeJsonl(fullPath, [
      { step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: 'system prompt ignored' },
      { step_index: 1, source: 'USER', type: 'USER_INPUT', created_at: '2026-12-16T10:10:00Z', content: 'Run tests' },
      {
        step_index: 2,
        source:     'MODEL',
        type:       'PLANNER_RESPONSE',
        created_at: '2026-12-16T10:10:01Z',
        thinking:   'Need to run node --test.',
        tool_calls: [
          { name: 'run_command', args: { CommandLine: 'node --test' } },
          { name: 'read_file', args: { Path: '/tmp/a.js' } },
        ],
      },
      {
        step_index: 3,
        source:     'MODEL',
        type:       'GENERIC',
        status:     'DONE',
        content:    'Created At: 2026-12-16T10:10:01Z\nCompleted At: 2026-12-16T10:10:02Z\nCommand exited with code 0.\nAll passed.',
      },
      {
        step_index: 4,
        source:     'MODEL',
        type:       'GENERIC',
        status:     'ERROR',
        content:    'Created At: 2026-12-16T10:10:02Z\nCompleted At: 2026-12-16T10:10:02Z\nENOENT: no such file',
      },
      {
        step_index: 5,
        source:     'MODEL',
        type:       'PLANNER_RESPONSE',
        created_at: '2026-12-16T10:10:03Z',
        thinking:   'Tests passed even though /tmp/a.js was missing.',
        content:    'Tests passed!',
      },
    ]);

    assert.equal(agyTranscriptPath(sessionId, { home }), fullPath);

    const turns = hydrateAgyTurns(sessionId, { home });

    assert.equal(turns.length, 2);
    assert.equal(turns[0].role, 'user');
    assert.equal(turns[0].text, 'Run tests');

    assert.equal(turns[1].role, 'assistant');
    assert.equal(turns[1].thought, 'Need to run node --test.\n\nTests passed even though /tmp/a.js was missing.');
    assert.equal(turns[1].text, 'Tests passed!');
    assert.equal(turns[1].toolCalls.length, 2);
    assert.equal(turns[1].toolCalls[0].title, 'run_command');
    assert.equal(turns[1].toolCalls[0].kind, 'execute');
    assert.equal(turns[1].toolCalls[0].status, 'completed');
    assert.equal(turns[1].toolCalls[0].rawOutput, 'Command exited with code 0.\nAll passed.');
    assert.equal(turns[1].toolCalls[1].title, 'read_file');
    assert.equal(turns[1].toolCalls[1].kind, 'read');
    assert.equal(turns[1].toolCalls[1].status, 'error');
    assert.equal(turns[1].toolCalls[1].rawOutput, 'ENOENT: no such file');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('hydrateAdapterHistory enforces maxTurns/maxBytes bounds and fails soft on missing files', () => {
  const tmp = makeTmpDir();

  try {
    assert.deepEqual(hydrateAdapterHistory('acp', 'does-not-exist', { home: tmp }), []);
    assert.deepEqual(hydrateAdapterHistory('stream-json', 'does-not-exist', { home: tmp, cwd: '/x' }), []);
    assert.deepEqual(hydrateAdapterHistory('tmux', 'any', { home: tmp }), []);

    const filePath = path.join(tmp, 'big.jsonl');
    const records = [];

    for (let i = 1; i <= 15; i++) {
      records.push({ type: 'user', message: { role: 'user', content: `Prompt ${ i }` } });
      records.push({ type: 'assistant', message: { id: `m-${ i }`, role: 'assistant', content: [{ type: 'text', text: `Reply ${ i }` }] } });
    }
    writeJsonl(filePath, records);

    const capped = hydrateClaudeTurns('big', { filePath, maxTurns: 6 });

    assert.equal(capped.length, 6);
    assert.equal(capped[0].text, 'Prompt 13');
    assert.equal(capped[5].text, 'Reply 15');

    // Tail byte bound discards the partial first line cleanly
    const tail = readTailLines(filePath, { maxBytes: 300 });

    assert.ok(tail.length > 0 && tail.length < records.length);
    for (const line of tail) {
      assert.doesNotThrow(() => JSON.parse(line));
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('hydrateAgyTurns unwraps <USER_REQUEST> and strips <ADDITIONAL_METADATA> / <USER_SETTINGS_CHANGE> wrappers', () => {
  const tmp = makeTmpDir();

  try {
    const filePath = path.join(tmp, 'wrapped.jsonl');

    writeJsonl(filePath, [
      {
        step_index: 1,
        source:     'USER',
        type:       'USER_INPUT',
        content:    '<USER_REQUEST>\nFix the login bug\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nCurrent time: 2026-12-16\n</ADDITIONAL_METADATA>\n<USER_SETTINGS_CHANGE>mode=fast</USER_SETTINGS_CHANGE>',
      },
      {
        step_index: 2,
        source:     'MODEL',
        type:       'PLANNER_RESPONSE',
        content:    'On it.',
      },
      {
        step_index: 3,
        source:     'USER',
        type:       'USER_INPUT',
        content:    'Plain follow-up\n<ADDITIONAL_METADATA>extra</ADDITIONAL_METADATA>',
      },
    ]);

    const turns = hydrateAgyTurns('wrapped', { filePath });

    assert.equal(turns.length, 3);
    assert.equal(turns[0].role, 'user');
    assert.equal(turns[0].text, 'Fix the login bug');
    assert.equal(turns[2].role, 'user');
    assert.equal(turns[2].text, 'Plain follow-up');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('hydrateAgyTurns preserves PLANNER_RESPONSE text even when an earlier tool call has no output yet', () => {
  const tmp = makeTmpDir();

  try {
    const filePath = path.join(tmp, 'pending-call-reply.jsonl');

    writeJsonl(filePath, [
      {
        step_index: 0,
        source:     'USER',
        type:       'USER_INPUT',
        content:    'Run the check and report back',
      },
      {
        step_index: 1,
        source:     'MODEL',
        type:       'PLANNER_RESPONSE',
        thinking:   'Running a background check.',
        tool_calls: [{ id: 'bg-1', name: 'run_command', args: { command: 'npm test' } }],
      },
      {
        step_index: 2,
        source:     'MODEL',
        type:       'PLANNER_RESPONSE',
        content:    'The check started and is running cleanly.',
      },
    ]);

    const turns = hydrateAgyTurns('pending-call-reply', { filePath });

    assert.equal(turns.length, 2);
    assert.equal(turns[1].role, 'assistant');
    assert.equal(turns[1].text, 'The check started and is running cleanly.');
    assert.equal(turns[1].status, 'completed');
    assert.equal(turns[1].toolCalls.length, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('hydrateAgyTurns and hydrateClaudeTurns mark a trailing tool-only assistant turn as interrupted', () => {
  const tmp = makeTmpDir();

  try {
    const agyPath = path.join(tmp, 'agy-interrupted.jsonl');

    writeJsonl(agyPath, [
      { step_index: 0, source: 'USER', type: 'USER_INPUT', content: 'Continue the task' },
      {
        step_index: 1,
        source:     'MODEL',
        type:       'PLANNER_RESPONSE',
        thinking:   'Inspecting state.',
        tool_calls: [{ id: 't1', name: 'read_file', args: { path: 'a.js' } }],
      },
      {
        step_index: 2,
        source:     'MODEL',
        type:       'GENERIC',
        content:    'Created At: 2026-12-16T12:51:25Z\nCompleted At: 2026-12-16T12:51:26Z\nfile contents',
      },
    ]);

    const agyTurns = hydrateAgyTurns('agy-interrupted', { filePath: agyPath });

    assert.equal(agyTurns.length, 2);
    assert.equal(agyTurns[1].text, '');
    assert.equal(agyTurns[1].status, 'interrupted');

    const claudePath = path.join(tmp, 'claude-interrupted.jsonl');

    writeJsonl(claudePath, [
      { type: 'user', uuid: 'u1', message: { role: 'user', content: 'Run tests' } },
      {
        type:    'assistant',
        uuid:    'a1',
        message: {
          id:      'msg-1',
          role:    'assistant',
          content: [{ type: 'tool_use', id: 'tu-1', name: 'Bash', input: { command: 'ls' } }],
        },
      },
      {
        type:    'user',
        uuid:    'u2',
        message: {
          role:    'user',
          content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: 'ok' }],
        },
      },
    ]);

    const claudeTurns = hydrateClaudeTurns('claude-interrupted', { filePath: claudePath });

    assert.equal(claudeTurns.length, 2);
    assert.equal(claudeTurns[1].text, '');
    assert.equal(claudeTurns[1].status, 'interrupted');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('a message sent mid-turn is the person\'s, where claude read it; a subagent\'s lines are not this conversation\'s', () => {
  const tmp = makeTmpDir();

  try {
    const filePath = path.join(tmp, 'mid.jsonl');

    writeJsonl(filePath, [
      { type: 'user', uuid: 'u-1', message: { role: 'user', content: 'FAKE first' } },
      ...blockLines('msg_a', 'claude-opus-5-5', [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'one' } }]),
      { type: 'user', uuid: 'r-1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'out' }] } },
      { type: 'attachment', uuid: 'q-1', attachment: { type: 'queued_command', prompt: 'FAKE second', commandMode: 'prompt' } },
      { type: 'attachment', uuid: 'q-2', attachment: { type: 'queued_command', prompt: '<task-notification>x</task-notification>', commandMode: 'task-notification' } },
      { type: 'user', uuid: 's-1', isSidechain: true, message: { role: 'user', content: 'FAKE to a subagent' } },
      ...blockLines('msg_b', 'claude-opus-5-5', [{ type: 'text', text: 'Both done.' }]),
    ]);
    assert.deepEqual(hydrateClaudeTurns('', { filePath }).map((t) => [t.role, t.text]), [
      ['user', 'FAKE first'], ['assistant', ''], ['user', 'FAKE second'], ['assistant', 'Both done.'],
    ]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('claudeHistory reads what the tail leaves out: every turn of a transcript whose end is one large image', async() => {
  const tmp = makeTmpDir();

  try {
    const filePath = path.join(tmp, 'long.jsonl');
    const lines = [];

    for (let n = 1; n <= 30; n += 1) {
      lines.push({ type: 'user', uuid: `u-${ n }`, message: { role: 'user', content: `FAKE ask ${ n } é` } });
      lines.push(...blockLines(`msg_${ n }`, 'claude-opus-5-5', [{ type: 'tool_use', id: `toolu_${ n }`, name: 'Bash', input: { command: 'x' } }]));
      lines.push({ type: 'user', uuid: `r-${ n }`, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_${ n }`, content: 'y'.repeat(20_000) }] } });
      lines.push(...blockLines(`msg_${ n }b`, 'claude-opus-5-5', [{ type: 'text', text: `FAKE answer ${ n }` }]));
    }
    // An image larger than the tail, in a result of the last turn: the tail starts inside it.
    lines.push(...blockLines('msg_img', 'claude-opus-5-5', [{ type: 'tool_use', id: 'toolu_img', name: 'Read', input: {} }]));
    lines.push({ type: 'user', uuid: 'r-img', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_img', is_error: true, content: [{ type: 'image', source: { type: 'base64', data: 'A'.repeat(3 * 1024 * 1024) } }] }] } });
    writeJsonl(filePath, lines);

    assert.ok(hydrateClaudeTurns('', { filePath }).length < 3, 'the tail alone has next to nothing');
    const upTo = beyondTail(filePath);
    const turns = await claudeHistory(filePath, { upTo });

    assert.deepEqual(turns.filter((t) => t.role === 'user').map((t) => t.text), Array.from({ length: 30 }, (_, i) => `FAKE ask ${ i + 1 } é`));
    assert.equal(turns.at(-1).toolCalls.at(-1).status, 'error', 'a line longer than one read is read whole');
    assert.ok(turns[1].toolCalls[0].rawOutput.length < 7000, 'a long output is cut to what the chat draws');
    assert.equal((await claudeHistory(filePath, { upTo, maxTurns: 4 })).length, 4);
    // What was written after the tail was read is the live chat's, not history's.
    fs.appendFileSync(filePath, `${ JSON.stringify({ type: 'user', uuid: 'u-late', message: { role: 'user', content: 'FAKE later' } }) }\n`);
    assert.equal((await claudeHistory(filePath, { upTo })).length, turns.length);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('claudeHistory keeps every call of a very long history, the long values of its oldest cut; a question and a plan are whole', async() => {
  const tmp = makeTmpDir();

  try {
    const filePath = path.join(tmp, 'heavy.jsonl');
    const long = 'z'.repeat(5000);
    const names = ['AskUserQuestion', 'ExitPlanMode', ...Array.from({ length: 600 }, () => 'Write')];

    writeJsonl(filePath, [
      { type: 'user', uuid: 'u-1', message: { role: 'user', content: long } },
      ...names.flatMap((name, i) => [
        ...blockLines(`msg_${ i }`, 'claude-opus-5-5', [{ type: 'tool_use', id: `toolu_${ i }`, name, input: { content: long, n: i } }]),
        { type: 'user', uuid: `r-${ i }`, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_${ i }`, content: long }] } },
      ]),
    ]);
    const [asked, turn] = await claudeHistory(filePath, { upTo: beyondTail(filePath) });
    const size = (i) => [turn.toolCalls[i].rawInput.content.length, turn.toolCalls[i].rawOutput.length];

    assert.equal(asked.text, long, 'the person\'s words are never cut');
    assert.equal(turn.toolCalls.length, 602);
    assert.deepEqual([size(0), size(1), size(2), size(601)], [[5000, 5000], [5000, 5000], [501, 501], [5000, 5000]]);
    assert.deepEqual([turn.toolCalls[2].rawInput.n, turn.toolCalls[2].rawInput.content.at(-1)], [0 + 2, '…']);
    assert.ok(JSON.stringify(turn).length < 2_000_000);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('beyondTail: nothing more to read of a short transcript, or one that is not there', async() => {
  const tmp = makeTmpDir();

  try {
    const filePath = path.join(tmp, 'short.jsonl');

    writeJsonl(filePath, [{ type: 'user', uuid: 'u-1', message: { role: 'user', content: 'FAKE' } }]);
    assert.deepEqual([beyondTail(filePath), beyondTail(path.join(tmp, 'none.jsonl')), beyondTail('')], [0, 0, 0]);
    assert.deepEqual(await claudeHistory(filePath, { upTo: 0 }), []);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
