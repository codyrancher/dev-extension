// A feedback card's line (next-up.mjs PREP_LINE['changes-requested']): the reviewer's words, never the person's own
// reply or an empty quote (the design review, 2026-12-01: a card read `@you: “”`).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepLineOf, allThreadsAnswered } from '../next-up.mjs';

const card = { task: 'changes-requested', origin: 'pr', data: {} };
const line = (threads, me = 'octo-user') => prepLineOf(card, { threads, me })?.text;

test('the first open thread a reviewer spoke last in, with a sentence to quote', () => {
  assert.equal(line([
    { resolved: true, lastAuthor: 'octo-reviewer', body: 'Resolved one.' },
    { resolved: false, lastAuthor: 'octo-user', body: 'Done, thanks.' },
    { resolved: false, lastAuthor: 'octo-reviewer', body: '```suggestion\n```' },
    { resolved: false, lastAuthor: 'octo-reviewer', body: 'Please keep the old name. It is public.' },
  ]), '@octo-reviewer: “Please keep the old name.”');
});

test('every open thread answered by the person: ask them to look again, and whom', () => {
  const answered = [{ resolved: false, lastAuthor: 'Octo-User', body: '' }, { resolved: false, lastAuthor: 'octo-user', body: 'Fixed.' }];

  assert.equal(line(answered), 'You answered all 2 open threads · ask the reviewer to look again');
  assert.equal(prepLineOf(card, { threads: answered.slice(1), me: 'octo-user', again: ['octo-reviewer'] })?.text, 'You answered the open thread · ask @octo-reviewer to look again');
  assert.equal(allThreadsAnswered(answered, 'octo-user'), true);
  assert.equal(allThreadsAnswered([...answered, { resolved: false, lastAuthor: 'octo-reviewer' }], 'octo-user'), false);
  assert.equal(allThreadsAnswered([{ resolved: true, lastAuthor: 'octo-reviewer' }], 'octo-user'), false, 'no open thread: nothing to ask about');
  assert.equal(allThreadsAnswered(answered, ''), false, 'without a login, not known');
});

test('open threads with nothing to quote, or no threads read yet', () => {
  assert.equal(line([{ resolved: false, lastAuthor: 'octo-reviewer', body: '' }]), '1 open thread · changes requested');
  assert.equal(line([]), 'Changes were requested');
  assert.equal(prepLineOf(card, {})?.text, 'Changes were requested');
  assert.equal(line([{ resolved: false, lastAuthor: 'octo-reviewer', body: 'Rename it.' }], ''), '@octo-reviewer: “Rename it.”', 'without a login, every thread is a reviewer\'s');
});
