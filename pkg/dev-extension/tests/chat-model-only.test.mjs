// What is addressed to the model is never drawn as the person's message, nor as prose.
//
// The person saw another agent's report drawn as "You · in Claude's queue" (2026-11-26): claude
// delivers `<agent-message from="…">` as a queued prompt, and the queue was drawn as what the person
// is waiting on. The chat shows what the person wrote, what the agent says to them and what they
// must act on or know; anything else is hidden, or one muted line saying what it is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { turnsRig } from './chat-turns-rig.mjs';
import { parseClaudeTranscript, noteOf } from '../chat-transcript.mjs';
import {
  isCliText, MODEL_ONLY, parseEntries, foldQueue, promptRecords,
} from '../chat-state.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(here, 'fixtures/claude/transcripts/model-only-messages.jsonl');

const MODEL_TEXTS = [
  '<agent-message from="pr-implementer">\nRound two is done.\n</agent-message>',
  'Another Claude session sent a message:\n<agent-message from="pr-implementer">hi</agent-message>',
  '<cross-session-message from="uds:/tmp/cc-socks/x.sock" name="x">hi</cross-session-message>',
  '<teammate-message teammate_id="reviewer">The review is posted.</teammate-message>',
  '<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>Background command "x" completed (exit code 0)</summary>\n</task-notification>',
  '<system-reminder>\nThe user may be away.\n</system-reminder>',
];

test('every model-only kind is known as such, and a person\'s sentence that mentions one is not', () => {
  for (const text of MODEL_TEXTS) {
    assert.equal(isCliText(text), true, text.slice(0, 40));
    assert.ok(MODEL_ONLY.test(text));
  }
  assert.equal(isCliText('Why did the chat show an <agent-message> block as mine?'), false);
  assert.equal(isCliText('Please read <system-reminder> in the docs'), false);
});

test('none is drawn as the person\'s message: one quiet line saying what it is, or nothing', () => {
  for (const text of MODEL_TEXTS) {
    const note = noteOf(text);

    assert.notEqual(note, null, `${ text.slice(0, 40) } is not the person's`);
    assert.ok(note.text === '' || note.tone === 'quiet' || note.tone === 'warning', `${ text.slice(0, 40) }: ${ JSON.stringify(note) }`);
  }
  assert.deepEqual(noteOf(MODEL_TEXTS[0]), { text: 'Claude received a message from pr-implementer', tone: 'quiet', detail: 'Round two is done.' });
  assert.equal(noteOf(MODEL_TEXTS[5]).text, '', 'a system reminder is not drawn at all');
});

test('in a transcript, whichever way they arrive: queued mid-turn, delivered between turns, or as plain user lines', () => {
  const lines = fs.readFileSync(FIXTURE, 'utf8').split('\n').filter(Boolean);
  const drawn = parseClaudeTranscript(lines);
  const mine = drawn.filter((m) => m.role === 'user').map((m) => m.text);

  assert.deepEqual(mine, ['Coordinate the two implementers, please.', 'Why did the chat show an <agent-message> block as mine?']);
  for (const m of drawn) {
    assert.ok(!/<(agent-message|cross-session-message|teammate-message|task-notification|system-reminder)\b/.test(m.role === 'user' ? '' : m.text), `prose carries a wrapper: ${ m.text }`);
  }
  // Every fixture transcript, the same way.
  for (const file of fs.readdirSync(path.dirname(FIXTURE))) {
    for (const m of parseClaudeTranscript(fs.readFileSync(path.join(path.dirname(FIXTURE), file), 'utf8').split('\n').filter(Boolean))) {
      if (m.role === 'user') {
        assert.equal(isCliText(m.text), false, `${ file }: drawn as the person's: ${ m.text.slice(0, 60) }`);
      }
    }
  }
});

test('the queue lists only what the person typed: an agent\'s message left in it is not "You · in Claude\'s queue"', async() => {
  const entries = parseEntries(fs.readFileSync(FIXTURE, 'utf8').split('\n').filter(Boolean));
  const queue = foldQueue(entries);

  // claude writes no dequeue for a message it delivers between turns, so the fold still holds it.
  assert.ok(queue.some((q) => q.includes('<agent-message')));
  // The chat draws none of it, beside what the person queued, and no record counts it.
  assert.ok(queue.every((q) => isCliText(q)));
  const { chat, turns } = await turnsRig([]);

  chat.state.value = { queue: [...queue, 'Look at the second table too.'] };
  assert.deepEqual(turns.value.map((t) => [t.text, t.inQueue]), [['Look at the second table too.', true]]);
  assert.deepEqual(promptRecords(entries, null, queue).map((r) => r.key), ['Coordinate the two implementers, please.', 'Why did the chat show an <agent-message> block as mine?']);
});
