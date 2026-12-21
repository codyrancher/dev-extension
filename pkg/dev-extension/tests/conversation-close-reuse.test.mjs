// A conversation made under an ended one's id is not hidden by that one's Close (M=3's finding on 0.3.10039): + New on
// proj-a started m-proj-a-2, an id ended at 21:55 and closed from its tab at 21:58, and the new chat ran with no tab,
// the page saying only "1 closed conversation · Open". `end` frees an id and the next `new` takes the lowest free one
// (sessions.sh), for a pod's conversations as for a machine's. So closedOf takes a mark from before the conversation
// started as an earlier holder's, and + New or a fork drops the mark for the id it was given. The rule and the rail
// here, which a pod's conversations share; the machine page's in machines-close-reuse.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { flush } from './sfc-mount-rig.mjs';
import { closedOf, conversationStart, unmarkMade } from '../conversation-close.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const ids = (list) => list.map((c) => c.id);
const CLOSED = '2026-12-21T21:58:16.000Z';
const BEFORE = '2026-12-21T21:50:00.000Z';
const AFTER = '2026-12-21T22:46:31.525Z';

test('a mark older than the conversation\'s start is stale: its tab is drawn', () => {
  const list = [{ id: 'p-ws-1', born: BEFORE }, { id: 'p-ws-2', born: AFTER }];
  const marks = { 'p-ws-1': CLOSED, 'p-ws-2': CLOSED };

  assert.deepEqual(ids(closedOf(list, marks).open), ['p-ws-2'], 'born after its mark: a new conversation');
  assert.deepEqual(ids(closedOf(list, marks).closed), ['p-ws-1'], 'closed after it was born: closed');
  assert.deepEqual(ids(closedOf([{ id: 'p-ws-1', born: CLOSED }], marks).closed), ['p-ws-1'], 'a mark at its very start still holds');
});

test('a row with no start time, or a mark with no time, keeps today\'s rule: marked is closed', () => {
  const marks = { 'p-ws-1': CLOSED, 'p-ws-2': 'whenever' };

  assert.deepEqual(ids(closedOf([{ id: 'p-ws-1' }], marks).closed), ['p-ws-1']);
  assert.deepEqual(ids(closedOf([{ id: 'p-ws-1', born: '' }], marks).closed), ['p-ws-1']);
  assert.deepEqual(ids(closedOf([{ id: 'p-ws-2', born: AFTER }], marks).closed), ['p-ws-2']);
  assert.deepEqual(ids(closedOf([{ id: 'p-ws-3', born: BEFORE }], marks).open), ['p-ws-3'], 'unmarked is open, as ever');
  assert.deepEqual(ids(closedOf([{ id: 'p-ws-1', born: AFTER }], marks, { preview: true }).closed), ['p-ws-1'], 'the preview draws every one closed');
});

test('the start is the document row\'s when given (the rail\'s list has none), `born` before `bornAt`, as a time or ms', () => {
  const marks = { 'p-ws-1': CLOSED };
  const bare = [{ id: 'p-ws-1', title: 'Conversation' }];

  assert.deepEqual(ids(closedOf(bare, marks, { rows: { 'p-ws-1': { id: 'p-ws-1', born: AFTER } } }).open), ['p-ws-1'], 'the rail: the document says it is new');
  assert.deepEqual(ids(closedOf(bare, marks, { rows: { 'p-ws-1': { id: 'p-ws-1', born: BEFORE } } }).closed), ['p-ws-1']);
  assert.deepEqual(ids(closedOf(bare, marks, { rows: {} }).closed), ['p-ws-1'], 'no row: today\'s rule');
  assert.equal(conversationStart({ born: AFTER, bornAt: BEFORE }), Date.parse(AFTER), 'the stamped generation first');
  assert.equal(conversationStart({ bornAt: AFTER }), Date.parse(AFTER), 'else when dev-api first saw it');
  assert.equal(conversationStart({ born: BEFORE }, { born: AFTER }), Date.parse(AFTER), 'the document\'s row over the list\'s');
  assert.equal(conversationStart({ born: AFTER }, { id: 'p-ws-1' }), Date.parse(AFTER), 'a row with no time leaves the list\'s');
  assert.equal(conversationStart({ born: 1_700_000_000_000 }), 1_700_000_000_000, 'the machine page\'s ms');
  assert.equal(conversationStart(null), 0);
});

test('unmarkMade: the marks without the new id and the preference write, or null with nothing to drop', () => {
  const marks = { 'p-ws-1': CLOSED, 'p-ws-2': CLOSED };

  assert.deepEqual(unmarkMade(marks, 'p-ws-2'), { marks: { 'p-ws-1': CLOSED }, ops: [{ op: 'delete', path: 'closedConversations.p-ws-2' }] });
  assert.deepEqual(marks, { 'p-ws-1': CLOSED, 'p-ws-2': CLOSED }, 'the person\'s marks are not changed in place');
  assert.equal(unmarkMade(marks, 'p-ws-3'), null);
  assert.equal(unmarkMade(null, 'p-ws-1'), null);
  assert.equal(unmarkMade(marks, ''), null);
});

/** A method of WorkspaceRail.vue, from its line to the next method's. */
const memberOf = (text, head) => {
  const at = text.indexOf(head);

  assert.ok(at >= 0, head);

  return text.slice(at, text.indexOf('\n    },\n', at) + 7);
};

test('the rail: closedOf reads the conversations document\'s start times, and each way a conversation is made drops its mark', async() => {
  const rail = read('components/WorkspaceRail.vue');

  assert.equal((rail.match(/closedOf\(/g) || []).length, 2);
  assert.equal((rail.match(/closedOf\([^\n]*\{ preview: this\.closedPreview, rows: this\.convRows \}\)/g) || []).length, 2, 'the strip and the closed ones');
  assert.match(memberOf(rail, '    async newConversation('), /const started = await whileHeld\([\s\S]*?\n\s+this\.unmarkMade\(started\.id\);\n/);
  assert.match(memberOf(rail, '    async forkLive(conversation) {'), /const forked = await forkConversation\([^\n]*\n\n\s+this\.unmarkMade\(forked\.id\);\n/);
  assert.match(memberOf(rail, '    async focusAsk() {'), /if \(conversation\) \{\n\s+this\.conversations = \[\.\.\.this\.conversations, conversation\];\n\s+this\.currentConversation = conversation\.id;\n\s+this\.unmarkMade\(conversation\.id\);\n/);
  assert.match(rail, /closedPreviewOf, closedOf, closeQuestion, stopQuestion, closedLine, unmarkMade,\n\} from '\.\.\/conversation-close\.mjs';/);

  // Its own unmarkMade, run: the mark goes here at once and in the preferences, and nothing is written without one.
  const body = memberOf(rail, '    unmarkMade(id) {').replace(/^ {4}unmarkMade\(id\) \{/, '').replace(/\},$/, '');
  const writes = [];
  const run = new Function('unmarkMade', 'patchPrefs', 'id', body);
  const self = { closedMarks: { 'p-ws-1': CLOSED, 'p-ws-2': CLOSED } };

  run.call(self, unmarkMade, async(ops) => writes.push(...ops), 'p-ws-2');
  assert.deepEqual(self.closedMarks, { 'p-ws-1': CLOSED });
  assert.deepEqual(writes, [{ op: 'delete', path: 'closedConversations.p-ws-2' }]);
  run.call(self, unmarkMade, async(ops) => writes.push(...ops), 'p-ws-9');
  assert.equal(writes.length, 1);
  // A write that fails is swallowed: the rule reads the mark as stale anyway, and no error reaches the page.
  run.call({ closedMarks: { 'p-ws-1': CLOSED } }, unmarkMade, () => Promise.reject(new Error('dev-api is not answering')), 'p-ws-1');
  await flush();
});
