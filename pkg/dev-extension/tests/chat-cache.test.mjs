// A chat that opens on what this browser kept and says nothing about a read that failed once (2026-12-03).
//
// Reported from a phone: opening a long conversation in the drawer said "Not read just now - dev-api could not be
// reached: Failed to fetch. This is the conversation as it was last read." in red until the conversation had loaded,
// squeezed into a column between "Working for 2m 34s · Stop" and the controls. Pinned here: the quiet rule
// (chat-quiet.mjs), the kept copies (chat-cache.mjs) - their bounds, whose they are, what is kept of a record, and how
// one rewritten since is found - and the chat's use of both (chat-conversation.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CHAT_QUIET_AFTER_MS, CHAT_RETRY_LONGEST_MS, chatTroubleNone, chatTroubleFailed, chatTroubleDue, chatTroubleLine, chatRetryWait, chatTroubleFor,
} from '../chat-quiet.mjs';
import {
  CHAT_CACHE_LINES, CHAT_CACHE_BYTES, CHAT_CACHE_CONVERSATIONS, CHAT_CACHE_TOTAL_BYTES, CHAT_CACHE_KEEP_MS, CHAT_CACHE_MEMORY, CHAT_CACHE_RESULT_CHARS,
  CHAT_CACHE_CLAUDE_TYPES, CHAT_CACHE_ATTACHMENTS,
  chatCacheKey, chatLeanLine, chatCacheSnapshot, chatCacheJoins, chatCacheFits, chatCacheEvict, chatCacheHold, chatCacheHeld, chatCacheLetGo,
  chatCacheStore, utf8Length,
} from '../chat-cache.mjs';
import { readSpan } from '../chat-frames.mjs';
import { parseClaudeTranscript } from '../chat-transcript.mjs';
import { parseAgyTranscript } from '../agent-clis.mjs';
import { parseEntries, deriveState } from '../chat-state.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(PKG, rel), 'utf8');

/* ── The quiet rule ──────────────────────────────────────────────────────────────────────────── */

/**
 * A chat's reads over `ms`, as chat-conversation.ts makes them: a tick every 1.5 s reads when the rule says it may,
 * `fails(t)` says whether a read at t fails, and what the line says is noted at every tick.
 */
function run(ms, fails, { held = true } = {}) {
  let trouble = chatTroubleNone();
  const said = [];
  let reads = 0;

  for (let t = 0; t <= ms; t += 1500) {
    if (chatTroubleDue(trouble, t)) {
      reads++;
      trouble = fails(t) ? chatTroubleFailed(trouble, t, 'dev-api could not be reached: Failed to fetch') : chatTroubleNone();
    }
    said.push({ t, line: chatTroubleLine(trouble, t, { held }) });
  }

  return { said, reads, trouble };
}

test('a single failed read says nothing, however long it is before the next', () => {
  const once = chatTroubleFailed(chatTroubleNone(), 0, 'Failed to fetch');

  assert.equal(chatTroubleLine(once, 1_000), '');
  assert.equal(chatTroubleLine(once, 120_000), '', 'one failure is not a run of them');
  // Failing while loading, then reading: nothing at any tick.
  const { said } = run(30_000, (t) => t < 6_000);

  assert.deepEqual(said.filter((s) => s.line), []);
});

test('reads failing for 20 s say so quietly, and the next good read takes it away', () => {
  const { said } = run(60_000, (t) => t < 40_000);
  const first = said.find((s) => s.line);

  assert.ok(first.t >= CHAT_QUIET_AFTER_MS && first.t < CHAT_QUIET_AFTER_MS + 9_000, `said at ${ first.t }`);
  assert.equal(first.line, 'Couldn\'t refresh for 20 s; showing what was last read.');
  assert.ok(said.some((s) => s.line === 'Couldn\'t refresh for 30 s; showing what was last read.'));
  assert.ok(said.filter((s) => s.t < CHAT_QUIET_AFTER_MS).every((s) => !s.line), 'nothing before 20 s');
  const after = said.filter((s) => s.t >= 48_000);

  assert.ok(after.length && after.every((s) => !s.line), 'gone once a read lands');
  // Nothing held: there is no "last read" to point at.
  assert.equal(run(30_000, () => true, { held: false }).said.at(-1).line, 'Couldn\'t read this conversation for 30 s; still trying.');
});

test('a failed read is retried after a wait that doubles from half a second to four', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 9].map(chatRetryWait), [500, 1_000, 2_000, 4_000, 4_000, 4_000, 4_000]);
  let trouble = chatTroubleFailed(chatTroubleNone(), 10_000);

  assert.equal(chatTroubleDue(trouble, 10_400), false);
  assert.equal(chatTroubleDue(trouble, 10_500), true);
  trouble = chatTroubleFailed(trouble, 10_500);
  assert.equal(trouble.since, 10_000, 'the run is counted from its first failure');
  assert.equal(chatTroubleDue(trouble, 11_400), false);
  assert.equal(chatTroubleDue(chatTroubleNone(), 0), true);
  // A dev-api that is down for a minute is still asked at least every four seconds.
  const { reads } = run(60_000, () => true);

  assert.ok(reads >= 60_000 / CHAT_RETRY_LONGEST_MS, `${ reads } reads`);
  assert.equal(chatTroubleFor(19_999), '10 s');
  assert.equal(chatTroubleFor(45_000), '40 s');
  assert.equal(chatTroubleFor(125_000), '2 min');
});

test('the chat: a failed read retries quietly through the rule, and what a press did not do is still `error`', () => {
  const chat = read('chat-conversation.ts');
  const body = (head) => {
    const at = chat.indexOf(head);

    return chat.slice(at, chat.indexOf('\n  }\n', at));
  };

  assert.doesNotMatch(chat, /error\.value = `Not read just now/, 'the push\'s failed read is not an error');
  assert.match(body('  async function readByAsking('), /restoring \|\| !chatTroubleDue\(trouble, Date\.now\(\)\)/);
  assert.match(body('  async function readByAsking('), /\} catch \(e: any\) \{\n\s+readFailed\(e\.message \|\| String\(e\)\);/);
  assert.doesNotMatch(body('  async function readByAsking('), /catch \(e: any\) \{\n\s+error\.value/);
  assert.match(body('  function heard('), /frame\?\.kind === 'error'\) \{[\s\S]*?readFailed\(/);
  assert.match(body('  function heard('), /frame\?\.kind === 'same'\) \{\n\s+readOk\(\);/);
  assert.match(body('  function takePushed('), /readFailed\('agents-api pushed a read without its frames/);
  assert.match(body('  async function loadEarlier('), /catch \(e: any\) \{[\s\S]*?readFailed\(/);
  // The line moves with the time, and a tab brought back starts a new run.
  assert.match(body('  function tick('), /sayTrouble\(\);/);
  assert.match(body('  function onVisibility('), /trouble = chatTroubleNone\(\);/);
  // A send that failed is still said, in red.
  assert.match(chat, /error\.value = SAY_FAILURE|throw new Error\(SAY_FAILURE/);
  assert.match(read('components/ChatPane.vue'), /<template\n\s*v-if="error \|\| stale \|\| notice \|\| mineNote(?: \|\| heldNote \|\| answering)?"\n\s*#note\n\s*>/);
});

/* ── What is kept of a record ────────────────────────────────────────────────────────────────── */

const line = (o) => JSON.stringify(o);

test('a record keeps what the chat draws: the CLI\'s bookkeeping, raw tool results and file contents are not kept', () => {
  for (const type of ['api-request', 'api-request-blob', 'file-history-snapshot', 'file-history-delta', 'data-flow-records', 'something-new']) {
    assert.equal(chatLeanLine(line({ type, uuid: 'x', body: 'secret' })), null, type);
  }
  assert.equal(chatLeanLine('{"type":"user","message":{"content":"cut mid-wr'), null, 'a cut record');
  assert.equal(chatLeanLine('[1,2]'), null);
  const long = 'x'.repeat(20_000);
  const user = JSON.parse(chatLeanLine(line({
    type: 'user', uuid: 'u', toolUseResult: { originalFile: 'the whole file', stdout: long },
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: long }, { type: 'tool_result', tool_use_id: 't2', content: [{ type: 'text', text: long }, { type: 'image', source: { type: 'base64', data: 'AAAA' } }] }] },
  })));

  assert.equal(user.toolUseResult, true, 'kept as "there was one", which is all that is asked of it');
  assert.equal(user.message.content[0].content.length, CHAT_CACHE_RESULT_CHARS, 'cut where the chat cuts it, with one more for its …');
  assert.equal(user.message.content[1].content[0].text.length, CHAT_CACHE_RESULT_CHARS);
  assert.equal(user.message.content[1].content[1].source.data, 'AAAA', 'a picture the chat draws is kept');
  const assistant = JSON.parse(chatLeanLine(line({
    type: 'assistant', uuid: 'a', message: { model: 'claude-x', content: [{ type: 'thinking', thinking: 'hm', signature: 'Eq0...' }, { type: 'redacted_thinking', data: 'cipher' }, { type: 'text', text: 'hi' }] },
  })));

  assert.deepEqual(assistant.message.content, [{ type: 'thinking', thinking: 'hm' }, { type: 'redacted_thinking' }, { type: 'text', text: 'hi' }]);
  assert.equal(assistant.message.model, 'claude-x');
  const file = JSON.parse(chatLeanLine(line({ type: 'attachment', attachment: { type: 'file', filename: 'a.env', displayPath: 'a.env', content: { type: 'text', file: { content: 'TOKEN=1', numLines: 1 } } } })));

  assert.deepEqual(file.attachment.content, { file: { numLines: 1 } }, 'the chat says "Read a.env (1 lines)", not what is in it');
  assert.equal(chatLeanLine(line({ type: 'attachment', attachment: { type: 'nested_memory', content: 'CLAUDE.md' } })), null, 'an attachment the chat does not draw');
  const step = line({ step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'agy says' });

  assert.equal(chatLeanLine(step), step, 'an agy step is a turn or a tool call, kept whole');
  // A record still too big once leaned is kept without its pictures.
  const shot = chatLeanLine(line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't', content: [{ type: 'image', source: { type: 'base64', data: 'A'.repeat(300_000) } }] }] } }));

  assert.ok(shot.length < 1_000);
  assert.deepEqual(JSON.parse(shot).message.content[0].content[0], { type: 'image', source: { type: 'omitted' } });
});

test('every claude and agy fixture reads the same from what is kept: the same turns and the same state', () => {
  const norm = (ms) => JSON.stringify(ms.map((m) => ({ ...m, tools: (m.tools || []).map((t) => ({ ...t, result: t.result === undefined ? undefined : String(t.result).slice(0, 6000) })) })));
  const now = Date.parse('2026-12-03T00:00:00Z');
  let files = 0;

  for (const cli of ['claude', 'agy']) {
    const dir = path.join(PKG, 'tests', 'fixtures', cli, 'transcripts');

    for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl'))) {
      const raw = fs.readFileSync(path.join(dir, name), 'utf8').split('\n').filter((l) => l.trim());
      const lean = raw.map(chatLeanLine).filter((l) => l !== null);
      const parse = cli === 'agy' ? parseAgyTranscript : parseClaudeTranscript;
      const state = (lines) => JSON.stringify(deriveState({
        entries: parseEntries(lines), hook: null, attached: true, alive: true, paneText: '', now, cli,
      }));

      assert.equal(norm(parse(lean)), norm(parse(raw)), `${ cli }/${ name }: the turns`);
      assert.equal(state(lean), state(raw), `${ cli }/${ name }: the state`);
      files++;
    }
  }
  assert.ok(files >= 40, `${ files } fixtures`);
});

test('every record type and attachment the chat reads is one that is kept', () => {
  const sources = ['chat-transcript.mjs', 'chat-state.mjs', 'subagents.mjs', 'conversation-cost.mjs'].map(read).join('\n');
  const types = new Set([...sources.matchAll(/\b(?:entry|e|entries\[i\])\??\.type === '([a-z-]+)'/g)].map((m) => m[1]));
  const attachments = new Set([...sources.matchAll(/\b(?:attachment|a)\??\.type === '([a-z_]+)'/g)].map((m) => m[1]));
  const note = read('chat-transcript.mjs');
  const cases = note.slice(note.indexOf('function attachmentNote('), note.indexOf('export function parseClaudeTranscript'));

  for (const m of cases.matchAll(/case '([a-z_]+)':/g)) {
    attachments.add(m[1]);
  }
  assert.ok(types.size >= 10 && attachments.size >= 10, `${ types.size } types, ${ attachments.size } attachments`);
  for (const type of types) {
    assert.ok(CHAT_CACHE_CLAUDE_TYPES.includes(type), `a ${ type } record is read, so it is kept`);
  }
  for (const type of attachments) {
    assert.ok(CHAT_CACHE_ATTACHMENTS.includes(type), `a ${ type } attachment is read, so it is kept`);
  }
});

/* ── What is kept of a conversation: its bounds ─────────────────────────────────────────────── */

/** A transcript as a file and as the view holds its last `tail` bytes: lines, the offset, a record being written. */
function transcript(records, { tail = Infinity, writing = '' } = {}) {
  const text = `${ records.map(line).join('\n') }\n${ writing }`;
  const bytes = Buffer.from(text);
  const from = Math.max(0, bytes.length - tail);
  const held = bytes.subarray(from).toString();
  const parts = held.split('\n');
  const remainder = parts.pop();

  return {
    bytes, offset: bytes.length, remainder, lines: parts.filter((l) => l.trim()),
  };
}

const turn = (i, size = 100) => [
  { type: 'user', uuid: `u${ i }`, timestamp: '2026-12-03T07:00:00Z', message: { role: 'user', content: `question ${ i } ${ 'é'.repeat(size) }` } },
  { type: 'api-request-blob', uuid: `b${ i }`, body: 'x'.repeat(size) },
  { type: 'assistant', uuid: `a${ i }`, timestamp: '2026-12-03T07:00:01Z', message: { role: 'assistant', model: 'claude-opus', content: [{ type: 'text', text: `answer ${ i } 😀` }] } },
];

test('what is kept of a conversation ends on a whole record at the offset, and begins where its oldest record does', () => {
  const t = transcript([...turn(1), ...turn(2), ...turn(3)], { writing: '{"type":"assistant","message":{"content":"half' });
  const snap = chatCacheSnapshot({
    owner: 'u-1', id: 'agent-4', cli: 'claude', file: '/x.jsonl', offset: t.offset, remainder: t.remainder, lines: t.lines,
  }, { now: 5 });

  assert.equal(snap.offset, t.offset - Buffer.byteLength(t.remainder), 'the record being written is read again, whole');
  assert.equal(snap.lines.length, 6, 'the three turns; not the API requests between them');
  assert.ok(snap.lines.every((l) => !l.includes('api-request-blob')));
  // The bytes from `start` to `offset` are the file's own, and begin with the oldest kept record.
  const region = t.bytes.subarray(snap.start, snap.offset).toString();

  assert.ok(region.startsWith(line(turn(1)[0])), 'start is where the oldest kept record begins');
  assert.ok(region.endsWith(`${ line(turn(3)[2]) }\n`));
  assert.equal(snap.bytes, snap.lines.reduce((n, l) => n + utf8Length(l) + 1, 0));
  assert.deepEqual({
    key: snap.key, owner: snap.owner, id: snap.id, cli: snap.cli, at: snap.at,
  }, {
    key: 'u-1|agent-4', owner: 'u-1', id: 'agent-4', cli: 'claude', at: 5,
  });
  // A byte-cut first read begins mid-record: that record is not kept, and start is the next one's.
  const cut = transcript([...turn(1), ...turn(2)], { tail: Buffer.byteLength(line(turn(2)[0])) + Buffer.byteLength(line(turn(2)[1])) + Buffer.byteLength(line(turn(2)[2])) + 30 });
  const fromCut = chatCacheSnapshot({
    owner: 'u', id: 'a', file: '/x', offset: cut.offset, remainder: cut.remainder, lines: cut.lines,
  });

  assert.ok(cut.bytes.subarray(fromCut.start).toString().startsWith(line(turn(2)[0])));
  assert.equal(chatCacheSnapshot({
    owner: '', id: 'a', file: '/x', offset: cut.offset, lines: cut.lines,
  }), null, 'nobody\'s is not kept');
  assert.equal(chatCacheSnapshot({
    owner: 'u', id: 'a', file: '', offset: cut.offset, lines: cut.lines,
  }), null, 'no file, no copy');
});

test('a kept conversation is its newest records, at most CHAT_CACHE_LINES and CHAT_CACHE_BYTES', () => {
  const many = transcript(Array.from({ length: 300 }, (_, i) => turn(i, 10)).flat());
  const snap = chatCacheSnapshot({
    owner: 'u', id: 'a', file: '/x', offset: many.offset, lines: many.lines,
  });

  assert.equal(snap.lines.length, CHAT_CACHE_LINES);
  assert.ok(snap.lines.at(-1).includes('answer 299'), 'the newest');
  const big = transcript(Array.from({ length: 200 }, (_, i) => turn(i, 4_000)).flat());
  const capped = chatCacheSnapshot({
    owner: 'u', id: 'a', file: '/x', offset: big.offset, lines: big.lines,
  });

  assert.ok(capped.bytes <= CHAT_CACHE_BYTES && capped.bytes > CHAT_CACHE_BYTES * 0.9, `${ capped.bytes } bytes`);
  assert.ok(capped.lines.at(-1).includes('answer 199'));
  assert.ok(big.bytes.subarray(capped.start).toString().startsWith(capped.lines[0].slice(0, 30)), 'contiguous: start is the oldest kept record');
  // A save leans only what is new: the memo carries the records it has seen, and no more.
  const memo = new Map();

  chatCacheSnapshot({
    owner: 'u', id: 'a', file: '/x', offset: many.offset, lines: many.lines,
  }, { memo });
  assert.equal(memo.size, CHAT_CACHE_LINES + 200, 'the kept records and the requests between them');
  const again = chatCacheSnapshot({
    owner: 'u', id: 'a', file: '/x', offset: many.offset, lines: many.lines,
  }, { memo });

  assert.deepEqual(again.lines, snap.lines);
});

test('this browser keeps the newest 12 conversations up to 4 MB together, none older than two weeks', () => {
  const now = 1_000 * CHAT_CACHE_KEEP_MS;
  const index = Array.from({ length: 15 }, (_, i) => ({ key: `u|c${ i }`, at: now - i * 1_000, bytes: 100_000 }));

  assert.deepEqual(chatCacheEvict(index, now), ['u|c12', 'u|c13', 'u|c14'], 'the oldest past twelve');
  assert.equal(CHAT_CACHE_CONVERSATIONS, 12);
  const heavy = Array.from({ length: 10 }, (_, i) => ({ key: `u|h${ i }`, at: now - i, bytes: 500_000 }));

  assert.deepEqual(chatCacheEvict(heavy, now), ['u|h8', 'u|h9'], `the oldest until the rest fit ${ CHAT_CACHE_TOTAL_BYTES }`);
  assert.deepEqual(chatCacheEvict([{ key: 'u|old', at: now - CHAT_CACHE_KEEP_MS, bytes: 1 }, { key: 'u|new', at: now, bytes: 1 }], now), ['u|old']);
  assert.deepEqual(chatCacheEvict([], now), []);
});

test('memory holds the newest eight conversations for the life of the tab, the one opened last the newest', () => {
  const snap = (i) => ({ key: `mem|m${ i }`, lines: ['{}'] });

  for (let i = 0; i < CHAT_CACHE_MEMORY; i++) {
    chatCacheHold(snap(i));
  }
  assert.ok(chatCacheHeld('mem|m0'), 'opened again: now the newest');
  chatCacheHold(snap(100));
  assert.equal(chatCacheHeld('mem|m1'), null, 'the oldest went');
  assert.ok(chatCacheHeld('mem|m0'));
  chatCacheLetGo('mem|m0');
  assert.equal(chatCacheHeld('mem|m0'), null);
  assert.equal(chatCacheHeld(''), null);
});

/* ── Whose it is ─────────────────────────────────────────────────────────────────────────────── */

test('a kept conversation is its owner\'s alone: keyed by owner and id, and checked again when it is drawn', () => {
  assert.equal(chatCacheKey('u-alice', 'agent-4'), 'u-alice|agent-4');
  assert.notEqual(chatCacheKey('u-alice', 'agent-4'), chatCacheKey('u-bob', 'agent-4'));
  assert.equal(chatCacheKey('', 'agent-4'), '', 'not known whose: nothing kept or found');
  assert.equal(chatCacheKey('u-alice', ''), '');
  const t = transcript(turn(1));
  const alice = chatCacheSnapshot({
    owner: 'u-alice', id: 'agent-4', cli: 'claude', file: '/x', offset: t.offset, lines: t.lines,
  }, { now: 1_000 });

  assert.equal(chatCacheFits(alice, {
    owner: 'u-alice', id: 'agent-4', cli: 'claude', now: 2_000,
  }), true);
  assert.equal(chatCacheFits(alice, {
    owner: 'u-bob', id: 'agent-4', cli: 'claude', now: 2_000,
  }), false, 'never drawn for somebody else');
  assert.equal(chatCacheFits({ ...alice, key: 'u-bob|agent-4' }, {
    owner: 'u-bob', id: 'agent-4', cli: 'claude', now: 2_000,
  }), false, 'a record under the right key that says it is someone else\'s');
  assert.equal(chatCacheFits(alice, {
    owner: 'u-alice', id: 'agent-5', cli: 'claude', now: 2_000,
  }), false);
  assert.equal(chatCacheFits(alice, {
    owner: 'u-alice', id: 'agent-4', cli: 'agy', now: 2_000,
  }), false, 'another CLI keeps its transcript elsewhere');
  assert.equal(chatCacheFits(alice, {
    owner: 'u-alice', id: 'agent-4', cli: 'claude', now: 1_000 + CHAT_CACHE_KEEP_MS,
  }), false, 'too old');
  const born = (at) => chatCacheFits(alice, {
    owner: 'u-alice', id: 'agent-4', cli: 'claude', now: 2_000, born: at,
  });

  assert.deepEqual([born(0), born(1_000), born(1_001)], [true, true, false], 'kept before this conversation was made: the last one to have its id');
  assert.equal(chatCacheFits(null, { owner: 'u-alice', id: 'agent-4' }), false);
});

/** IndexedDB as much as the store uses of it: requests answered on a later microtask, in the order they were made. */
function fakeIndexedDb() {
  const dbs = new Map();
  const request = (work) => {
    const r = { result: undefined, onsuccess: null, onerror: null };

    queueMicrotask(() => {
      r.result = work();
      r.onsuccess?.();
    });

    return r;
  };

  return {
    dbs,
    open(name) {
      const r = {
        result: null, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null,
      };

      queueMicrotask(() => {
        if (!dbs.has(name)) {
          const stores = new Map();

          r.result = {
            stores,
            objectStoreNames: { contains: (n) => stores.has(n) },
            createObjectStore: (n) => stores.set(n, new Map()),
            transaction: () => ({
              objectStore: (n) => ({
                get:    (k) => request(() => structuredClone(stores.get(n).get(k))),
                put:    (v) => request(() => stores.get(n).set(v.key, structuredClone(v))),
                delete: (k) => request(() => stores.get(n).delete(k)),
                getAll: () => request(() => [...stores.get(n).values()].map((v) => structuredClone(v))),
              }),
            }),
          };
          dbs.set(name, r.result);
          r.onupgradeneeded?.();
        }
        r.result = dbs.get(name);
        r.onsuccess?.();
      });

      return r;
    },
  };
}

test('IndexedDB: a put is found by its owner\'s key only, and evicts past the bounds', async() => {
  const idb = fakeIndexedDb();
  const store = chatCacheStore(idb);
  const t = transcript(turn(1));
  const now = 10 * CHAT_CACHE_KEEP_MS;
  const snap = (owner, id, at) => chatCacheSnapshot({
    owner, id, cli: 'claude', file: '/x', offset: t.offset, lines: t.lines,
  }, { now: at });

  await store.put(snap('u-alice', 'agent-4', now), now);
  await store.put(snap('u-bob', 'agent-4', now), now);
  assert.equal((await store.get(chatCacheKey('u-alice', 'agent-4'))).owner, 'u-alice');
  assert.equal((await store.get(chatCacheKey('u-bob', 'agent-4'))).owner, 'u-bob');
  assert.equal(await store.get(chatCacheKey('u-carol', 'agent-4')), null);
  assert.equal(await store.get(''), null);
  for (let i = 0; i < CHAT_CACHE_CONVERSATIONS + 2; i++) {
    await store.put(snap('u-alice', `c${ i }`, now + 1 + i), now + 100);
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
  const db = idb.dbs.get('dev-extension.chat-cache');

  assert.equal(db.stores.get('transcripts').size, CHAT_CACHE_CONVERSATIONS, 'the newest twelve, everyone\'s together');
  assert.equal(db.stores.get('index').size, CHAT_CACHE_CONVERSATIONS);
  assert.equal(await store.get(chatCacheKey('u-bob', 'agent-4')), null, 'the oldest went');
  assert.ok(await store.get(chatCacheKey('u-alice', `c${ CHAT_CACHE_CONVERSATIONS + 1 }`)));
  await store.drop(chatCacheKey('u-alice', `c${ CHAT_CACHE_CONVERSATIONS + 1 }`));
  assert.equal(await store.get(chatCacheKey('u-alice', `c${ CHAT_CACHE_CONVERSATIONS + 1 }`)), null);
  // A browser with no IndexedDB, or one that throws, keeps nothing and fails nothing.
  const none = chatCacheStore(null);

  assert.equal(await none.get('u|a'), null);
  await none.put(snap('u', 'a', now));
  const throwing = chatCacheStore({
    open() {
      throw new Error('SecurityError');
    },
  });

  assert.equal(await throwing.get('u|a'), null);
});

/* ── Stale, not wrong ────────────────────────────────────────────────────────────────────────── */

test('a transcript rewritten since it was kept replaces the kept copy', () => {
  // The first read from the kept offset begins with a whole record: the copy is still this file's.
  assert.equal(chatCacheJoins('{"type":"user","uuid":"u9"}\n{"type":"assi'), 'ok');
  // It begins mid-record: the file was rewritten in place, and the kept offset is inside some other record.
  assert.equal(chatCacheJoins('ype":"user"}\n{"type":"user"}\n'), 'rewritten');
  assert.equal(chatCacheJoins('\n{"type":"user"}\n'), 'rewritten', 'the offset was one byte short of a record');
  assert.equal(chatCacheJoins('[1]\n'), 'rewritten');
  assert.equal(chatCacheJoins('ype":"us'), 'rewritten');
  // Not yet the end of its first record: the next read says.
  assert.equal(chatCacheJoins('{"type":"user","message":{"content":"lo'), 'wait');
  assert.equal(chatCacheJoins(''), 'wait');
  // A different transcript (a /clear, a /resume) or a shorter one is a restart to the read, kept copy or not.
  const held = { file: '/p/a.jsonl', offset: 5_000 };

  assert.deepEqual(readSpan(held, { file: '/p/b.jsonl', size: 9_000, off: 5_000 }), { restart: true, use: false });
  assert.deepEqual(readSpan(held, { file: '/p/a.jsonl', size: 4_000, off: 5_000 }), { restart: true, use: false });
  assert.deepEqual(readSpan(held, { file: '/p/a.jsonl', size: 6_000, off: 5_000 }), { restart: false, use: true });
});

test('the chat: a kept copy is drawn before the first read, which then reads on from it, and is replaced when it is not the file\'s', () => {
  const chat = read('chat-conversation.ts');
  const body = (head) => {
    const at = chat.indexOf(head);

    return chat.slice(at, chat.indexOf('\n  }\n', at));
  };

  // Nothing reads until the kept copy is drawn or found missing; then the push or a read from its offset.
  assert.match(body('  function startReading('), /restore\(pane\)[\s\S]*?begin\(\);/);
  assert.match(body('  function follow('), /restoring \|\| !pushable\(\)/);
  assert.match(body('  function tick('), /!inView\(\) \|\| restoring\)/);
  assert.match(chat, /watch\(enabled, \(on\) => \{\n\s+if \(!on\) \{\n\s+unfollow\(\);\n\n\s+return;\n\s+\}\n\s+startReading\(\);/);
  // Memory first, then IndexedDB, only for the person's own key, and only while nothing has been read.
  const restore = body('  async function restore(');

  assert.match(restore, /currentOwner\(\)/);
  assert.match(restore, /chatCacheFits\(snap, \{ owner, id: pane, cli: cli\.value, born \}\) && pane === paneId\.value && !offset\.value && !lines\.value\.length/);
  assert.match(restore, /let snap: any = chatCacheHeld\(key\);[\s\S]*?KEPT\.get\(key\)/);
  assert.match(restore, /offset\.value = snap\.offset;\n\s+historyStart\.value = snap\.start;/);
  assert.doesNotMatch(restore, /derive\(\)/, 'whether it is running or working is the first read\'s to say');
  // The first read joined to it decides: whole record, or rewritten and read again from nothing.
  assert.match(body('  function absorb('), /chatCacheJoins\(remainder\.value \+ frame\.data\)[\s\S]*?if \(joined === 'rewritten'\) \{\n\s+forgetKept\(\);/);
  assert.match(body('  function forgetKept('), /chatCacheLetGo\(key\);\n\s+KEPT\.drop\(key\);[\s\S]*?offset\.value = 0;/);
  // Kept as it grows, when the drawer closes or the page goes, and before the view moves to another conversation.
  assert.match(body('  function keepNow('), /if \(!keptOwner \|\| !inAgentPod\.value \|\| fromCache\.value\) \{/);
  assert.match(chat, /\/\/ Kept for the next time this conversation is opened in this tab: the drawer closed, or the page left\.\n\s+keepNow\(\);/);
  assert.match(body('  function readAgain('), /if \(heldFor !== now\) \{\n\s+keepNow\(\);\n\s+\}/);
  // The status row says nothing about a kept copy's state until a read lands.
  const pane = read('components/ChatPane.vue');

  assert.match(pane, /anyWorking\(\) \{[\s\S]*?return !!\(this\.polledAt && \(/);
  assert.match(pane, /:data-cached="fromCache \? 'yes' : 'no'"/);
});
