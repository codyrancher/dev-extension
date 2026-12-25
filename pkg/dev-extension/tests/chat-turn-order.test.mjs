// A turn drawn in the order it happened: each line of its words over the steps it took next (2026-12-24, a structured
// chat whose eighty steps were one row over eleven sentences), from every reader that makes a turn; and the lists in it,
// nested and numbered as they were written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

/** What a page file's `cut` source exports, run with `head` before it: chat.ts and the conversation import more than node can load. */
async function cutOf(name, head, cut) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-turn-order-'));

  try {
    fs.writeFileSync(path.join(dir, name), [...head, cut].join('\n'));

    return await import(pathToFileURL(path.join(dir, name)).href);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const { turnBlocks, callsAfter } = await import('../chat-format.mjs');
const { parseClaudeTranscript } = await import('../chat-transcript.mjs');
const { parseAgyTranscript } = await import('../agent-clis.mjs');
const chat = read('chat.ts');
const conversation = read('chat-conversation.ts');
const { renderMarkdown } = await cutOf('md.ts', ['const highlight = (code: string) => code;'], chat.slice(chat.indexOf('function escapeHtml('), chat.indexOf('// ── What the pane is asking')));
const { normalizeAdapterTurn } = await cutOf(
  'turn.ts',
  [`import { formatToolOutput } from ${ JSON.stringify(pathToFileURL(path.join(PKG, 'chat-format.mjs')).href) };`, `import { isCompactText, noteOf } from ${ JSON.stringify(pathToFileURL(path.join(PKG, 'chat-transcript.mjs')).href) };`, 'type ChatMessage = any; type ChatToolCall = any;'],
  conversation.slice(conversation.indexOf('export function normalizeAdapterTurn('), conversation.indexOf('/** Project canonical server `activeRequests`')),
);

/** A turn's blocks as `[words, [calls]]`, and its last words. */
const shape = ({ text, tools }) => {
  const { blocks, tail } = turnBlocks(text, tools);

  return [...blocks.map((b) => [b.text, b.items.map((c) => c.id)]), tail];
};

test('a turn is cut where its calls came; words before the first call lead it, words after the last are its answer', () => {
  const text = 'First.\n\nThen this.\n\nDone.';

  assert.deepEqual(shape({ text, tools: [{ id: 'a', textAt: 6 }, { id: 'b', textAt: 6 }, { id: 'c', textAt: 18 }] }), [['First.', ['a', 'b']], ['Then this.', ['c']], 'Done.']);
  assert.deepEqual(shape({ text, tools: [{ id: 'a', textAt: 0 }, { id: 'c', textAt: text.length }] }), [['', ['a']], [text, ['c']], '']);
});

test('a turn whose calls do not say where they came is drawn as it was: its calls, then all it said', () => {
  assert.deepEqual(shape({ text: 'One.\n\nTwo.', tools: [{ id: 'a' }, { id: 'b' }] }), [['', ['a', 'b']], 'One.\n\nTwo.']);
  assert.deepEqual(shape({ text: '  as written  ', tools: [] }), ['  as written  ']);
  assert.deepEqual(shape({ text: 'Cut', tools: [{ id: 'a', textAt: 99 }, { id: 'b', textAt: 1 }] }), [['Cut', ['a', 'b']], ''], 'past the end, or back: no words lost or said twice');
  assert.deepEqual(callsAfter('', 'x', [{ textAt: 1 }]), [{ textAt: 1 }]);
});

const at = (s) => new Date(Date.UTC(2026, 11, 24, 10, 0, s)).toISOString();

test('claude\'s transcript: a line per block, joined into one turn, keeps where each call came', () => {
  const line = (n, block) => JSON.stringify({ type: 'assistant', uuid: `u${ n }`, timestamp: at(n), message: { id: `m${ n }`, role: 'assistant', content: [].concat(block) } });
  const call = (id) => ({ type: 'tool_use', id, name: 'Bash', input: { command: id } });
  const raw = [
    line(1, { type: 'text', text: 'Looking. ' }), line(2, call('a')), line(3, call('b')),
    line(4, [{ type: 'text', text: 'Found it.' }, call('c'), { type: 'text', text: 'Fixing.' }, call('d')]), line(5, { type: 'text', text: 'Done.' }),
  ];
  const [turn] = parseClaudeTranscript(raw);

  assert.deepEqual(shape(turn), [['Looking.', ['a', 'b']], ['Found it.', ['c']], ['Fixing.', ['d']], 'Done.']);
  assert.equal(turn.text, 'Looking.\n\nFound it.\nFixing.\n\nDone.', 'its whole text is as it was, for Copy');
});

test('agy\'s transcript: a step\'s calls come after its words', () => {
  const line = (n, type, content, tools) => JSON.stringify({ step_index: n, type, source: 'MODEL', status: 'DONE', created_at: at(n), content, ...(tools ? { tool_calls: tools.map((name) => ({ name, args: {} })) } : {}) });
  const turn = parseAgyTranscript([
    line(1, 'PLANNER_RESPONSE', 'Looking.', ['run_command']), line(2, 'GENERIC', 'ok'),
    line(3, 'PLANNER_RESPONSE', '', ['view_file']), line(4, 'GENERIC', 'ok'),
    line(5, 'PLANNER_RESPONSE', 'Fixing.', ['edit_file']), line(6, 'GENERIC', 'ok'), line(7, 'PLANNER_RESPONSE', 'Done.'),
  ]).at(-1);

  assert.deepEqual(shape(turn), [['Looking.', ['1-0', '3-0']], ['Fixing.', ['5-0']], 'Done.']);
});

test('a structured turn keeps what its adapter says of where each call came', () => {
  const turn = normalizeAdapterTurn({ id: 't', role: 'assistant', text: 'Looking.\n\nDone.', toolCalls: [{ toolCallId: 'a', name: 'Bash', textAt: 8 }] });

  assert.deepEqual(shape(turn), [['Looking.', ['a']], 'Done.']);
  assert.equal('textAt' in normalizeAdapterTurn({ toolCalls: [{ toolCallId: 'a' }] }).tools[0], false, 'one from before it says nothing');
});

const html = (...lines) => renderMarkdown(lines.join('\n'));

test('numbered points with bullets under them are one list, numbered through', () => {
  assert.equal(
    html('1. **Quotas**', '   - **Why:** fixed costs', '', '2. **Failures**', '   - **Why:** lost runs', '     and customers', '3. Metering'),
    '<ol><li><strong>Quotas</strong><ul><li><strong>Why:</strong> fixed costs</li></ul></li><li><strong>Failures</strong><ul><li><strong>Why:</strong> lost runs and customers</li></ul></li><li>Metering</li></ol>',
  );
  assert.equal(html('- a', '  - b', '    - c', '- d'), '<ul><li>a<ul><li>b<ul><li>c</li></ul></li></ul></li><li>d</li></ul>');
});

test('a list goes on from the number it is written with, and ends where its text does', () => {
  assert.equal(html('1. one', '', 'Between.', '', '2. two'), '<ol><li>one</li></ol>\n<p>Between.</p>\n<ol start="2"><li>two</li></ol>');
  assert.equal(html('- a', '1. b'), '<ul><li>a</li></ul>\n<ol><li>b</li></ol>', 'a list of the other kind is another list');
  assert.equal(html('- a', 'not in it'), '<ul><li>a</li></ul>\n<p>not in it</p>');
  assert.equal(html('- a', '', ''), '<ul><li>a</li></ul>');
});

test('an item holds what is indented under it: a fence as it was written, a second paragraph', () => {
  const out = html('1. Run it:', '   ```sh', '   if x; then', '     y', '', '   fi', '   ```', '', '   Then look.', '2. Next');

  assert.match(out, /^<ol><li>Run it:<pre [^>]*data-copy[^>]*>|^<ol><li>Run it:<pre/);
  assert.equal(out.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|'), '|Run it:|if x; then\n  y\n\nfi|\n|Then look.|Next|');
  assert.equal((out.match(/<li>/g) || []).length, 2);
});
