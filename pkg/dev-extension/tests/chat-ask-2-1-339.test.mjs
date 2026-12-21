// The question dialog as claude 2.1.339 and later draw it, which the chat read as a terminal's text
// with the wrong keys: a title in place of tabs, a question wrapped to the pane under a bar, "Type
// something else", an unnumbered Submit row, no "Chat about this", and a review of "Header:  answer"
// lines. Screens are real captures from 2.1.340 (tests/fixtures/claude/screens/*-2.1.340.txt).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  paneAsk, dialogFromState, questionStep, questionDialog, chatRowOnScreen, onLastRow, screenDialog, paneHasComposer,
} from '../chat-dialog.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const screen = (name) => fs.readFileSync(path.join(here, 'fixtures/claude/screens', name), 'utf8');
const source = (rel) => fs.readFileSync(path.join(here, '..', rel), 'utf8');

test('one multi-select question: its header, its whole question as one sentence, every description, and Submit', () => {
  const text = screen('ask-single-multi-ticked-captured-2.1.340.txt');
  const dialog = dialogFromState({ phase: 'waiting' }, text, {}, { now: 0 });

  assert.equal(screenDialog(text, 0), null, 'not a generic dialog of numbered rows');
  assert.equal(paneHasComposer(text), false);
  assert.equal(dialog.header, 'Git store');
  assert.equal(dialog.prompt, 'The shared store lost objects two checkouts still borrowed, and this sentence is long on purpose so that it wraps on a narrow screen. Which of these should I do?');
  assert.equal(dialog.press, 'toggle');
  assert.equal(dialog.next, 'Submit');
  assert.equal(dialog.reply, 'clarify');
  assert.deepEqual(dialog.options.map((o) => [o.key, o.label, o.description, o.selected]), [
    ['1', 'Fix and ship', 'On main: make the store protect every attached workspace on each daily run, and keep cleanup off', true],
    ['2', 'Repair', 'Restore the missing files from the working copy', false],
    ['3', 'Refetch', 'Download the history again', true],
  ]);
  assert.ok(!dialog.options.some((o) => /Type something|Submit/.test(o.label)), 'the free-text and Submit rows are not answers');
});

test('several questions: the strip says Next, and no step is claimed that the screen does not show', () => {
  const dialog = dialogFromState({ phase: 'waiting' }, screen('ask-multi-tab1-captured-2.1.340.txt'), {}, { now: 0 });

  assert.equal(dialog.prompt, 'Which git features do you want to test in this chat UI? (test only, nothing real)');
  assert.equal(dialog.next, 'Next');
  assert.equal(dialog.step, undefined, 'the strip marks the question on screen only in reverse video');
  assert.deepEqual(dialog.options.map((o) => o.label), ['Branch', 'Commit', 'Push']);
});

test('a single-select question keeps its free-text row, reached by its digit', () => {
  const ask = paneAsk(screen('ask-single-captured-2.1.340.txt'), 0);

  assert.equal(ask.header, 'Size');
  assert.equal(ask.prompt, 'Pick a size');
  assert.equal(ask.otherKey, '3');
  assert.equal(ask.chatKey, '');
  assert.deepEqual(ask.options.map((o) => o.description), ['Fits in a pocket', 'Needs a bag']);
});

test('the review: answers by header, a skipped one empty and said to be unanswered', () => {
  const done = paneAsk(screen('ask-review-captured-2.1.340.txt'), 0);
  const skipped = paneAsk(screen('ask-review-unanswered-captured-2.1.340.txt'), 0);

  assert.equal(done.review, true);
  assert.equal(done.unanswered, false);
  assert.deepEqual(done.answers, [{ question: 'Git', answer: 'Commit' }, { question: 'Style', answer: 'Detailed' }]);
  assert.equal(skipped.unanswered, true);
  assert.deepEqual(skipped.answers.map((a) => a.answer), ['', '']);

  const q = {
    id:        'toolu_x',
    questions: [
      { question: 'Pick a color', header: 'Color', options: [{ label: 'Red' }, { label: 'Blue' }] },
      { question: 'Pick a shape', header: 'Shape', options: [{ label: 'Circle' }, { label: 'Square' }] },
    ],
  };

  assert.deepEqual(questionStep(q, screen('ask-review-unanswered-captured-2.1.340.txt')), { index: 2, review: true, seen: true });
  const reviewed = { ...q, questions: [{ ...q.questions[0], header: 'Git', question: 'Which git features?' }, { ...q.questions[1], header: 'Style', question: 'Which style?' }] };

  assert.deepEqual(questionDialog(reviewed, screen('ask-review-captured-2.1.340.txt'), {}, 0).answers.map((a) => a.answer), ['Commit', 'Detailed'], 'matched to the record by header');
});

test('the keys: Escape where there is no "Chat about this", Enter only once Right has reached the Submit row', () => {
  assert.equal(chatRowOnScreen(screen('ask-single-multi-captured-2.1.340.txt')), false);
  assert.equal(chatRowOnScreen(screen('ask-multi-ticked-captured-2.1.332.txt')), true);
  assert.equal(onLastRow(screen('ask-single-multi-ticked-captured-2.1.340.txt')), false);
  assert.equal(onLastRow(screen('ask-single-multi-submit-row-captured-2.1.340.txt')), true);

  const conversation = source('chat-conversation.ts');

  assert.match(conversation, /await keys\('Right'\);\n(?:.*\n){1,3}\s+await wait\(400\);\n\s+if \(onLastRow\(await screenNow\(\)\)\) \{\n\s+await keys\('Enter'\);/);
  assert.match(conversation, /dialog\.reply === 'clarify' && dialog\.cli !== 'agy' && !chatRowOnScreen\(paneText\.value\)[^\n]*\{\n(?:.*\n){1,4}\s+await keys\('Escape'\);/);
});

test('the card: a question is a sentence, each answer a full-width row with what it means, and Submit a button', () => {
  const card = source('components/chat/ChatQuestion.vue');

  assert.match(card, /v-else-if="dialog\.prompt && dialog\.type === 'question'"\n\s+as="p"/, 'the question is text, not a terminal block');
  assert.match(card, /<Card\n\s+v-for="option in chips"\n(?:.*\n)*?\s+as="button"\n(?:.*\n)*?\s+:aria-pressed="dialog\.press === 'toggle' \? String\(!!option\.selected\) : undefined"/);
  assert.match(card, /v-if="option\.description"/);
  assert.match(card, /data-testid="chat-dialog-next"\n\s+@click="emit\('next'\)"/);
});

const { deriveState, hookQuestion } = await import('../chat-state.mjs');
const GIT_STORE = {
  question:    'The shared store lost objects two checkouts still borrowed, and this sentence is long on purpose so that it wraps on a narrow screen. Which of these should I do?',
  header:      'Git store',
  multiSelect: true,
  options:     [
    { label: 'Fix and ship', description: 'On main: make the store protect every attached workspace on each daily run, and keep cleanup off' },
    { label: 'Repair', description: 'Restore the missing files from the working copy' },
    { label: 'Refetch', description: 'Download the history again' },
  ],
};
const asking = (questions, event = 'Notification') => ({
  event, notification: event === 'Notification' ? 'permission_prompt' : undefined, at: '2026-12-09T00:20:10.908Z', permission: { tool: 'AskUserQuestion', input: { questions }, toolUseId: '', agent: '' },
});

test('2.1.339 writes the question only with its answer: the hook\'s record is the question while its dialog is up', () => {
  const pane = screen('ask-single-multi-ticked-captured-2.1.340.txt');
  const state = deriveState({
    entries: [], hook: asking([GIT_STORE]), attached: true, alive: true, paneText: pane, now: 0,
  });

  assert.equal(state.phase, 'question');
  assert.match(state.question.id, /^asked:The shared store lost objects/, '2.1.340 sends no tool_use_id with it: known by what it asks');
  const dialog = dialogFromState(state, pane, {}, { now: 0 });

  assert.equal(dialog.fromPane, undefined, 'drawn from the record, not the screen');
  assert.equal(dialog.prompt, GIT_STORE.question);
  assert.equal(dialog.header, 'Git store');
  assert.equal(dialog.next, 'Submit');
  assert.deepEqual(dialog.options.map((o) => [o.label, o.selected]), [['Fix and ship', true], ['Repair', false], ['Refetch', true]], 'the ticks are the screen\'s');

  // Answered (the same call is in with its result), on the PermissionRequest itself, from a subagent, or with no dialog on screen.
  const call = (questions) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_q1', name: 'AskUserQuestion', input: { questions } }] } });
  const result = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_q1', content: 'ok' }] } };

  assert.equal(hookQuestion(asking([GIT_STORE]), [call([GIT_STORE]), result], pane, 0), null);
  assert.ok(hookQuestion(asking([GIT_STORE]), [call([{ ...GIT_STORE, question: 'An earlier question' }]), result], pane, 0), 'another question answered earlier is not this one');
  assert.ok(hookQuestion(asking([GIT_STORE], 'PermissionRequest'), [], pane, 0));
  assert.equal(hookQuestion({ ...asking([GIT_STORE]), permission: { ...asking([GIT_STORE]).permission, agent: 'Explore' } }, [], pane, 0), null);
  assert.equal(hookQuestion(asking([GIT_STORE]), [], screen('idle-auto-fullscreen-2.1.332.txt'), 0), null);
  assert.equal(hookQuestion({ ...asking([GIT_STORE]), event: 'Stop' }, [], pane, 0), null);
});

test('of several questions, the record says which one the screen is on', () => {
  const questions = [
    { question: 'Which git features do you want to test in this chat UI? (test only, nothing real)', header: 'Git', multiSelect: true, options: [{ label: 'Branch' }, { label: 'Commit' }, { label: 'Push' }] },
    { question: 'Which response style do you prefer for this test?', header: 'Style', options: [{ label: 'Short' }, { label: 'Detailed' }] },
  ];
  const first = screen('ask-multi-tab1-captured-2.1.340.txt');
  const second = screen('ask-two-second-captured-2.1.340.txt');
  const one = dialogFromState(deriveState({ entries: [], hook: asking(questions), attached: true, alive: true, paneText: first, now: 0 }), first, {}, { now: 0 });
  const two = dialogFromState(deriveState({ entries: [], hook: asking(questions), attached: true, alive: true, paneText: second, now: 0 }), second, {}, { now: 0 });

  assert.deepEqual([one.header, one.step, one.next], ['Git', { at: 1, of: 2 }, 'Next']);
  assert.deepEqual([two.header, two.step, two.press], ['Style', { at: 2, of: 2 }, 'pick']);
});

test('dev-api\'s listing takes a waiting question from the hook state, so Next up says "Question for you", not "Permission to give"', async () => {
  const fsMod = await import('node:fs');
  const osMod = await import('node:os');
  const pathMod = await import('node:path');
  const server = fsMod.readFileSync(new URL('../dev-api/server.mjs', import.meta.url), 'utf8');
  const at = server.indexOf('function hookAsk(row, detail, sessions = AGENT_SESSIONS) {');
  const source = server.slice(at, server.indexOf('\n}\n', at) + 2);

  assert.ok(at > 0);
  // Since multi-user P3.4 a person's pod's hook files are under their own root, so both take its sessions folder.
  assert.match(server, /function detailOf\(row, root = AGENT_ROOT, sessions = AGENT_SESSIONS\) \{[\s\S]*?return askedOf\(row, hookAsk\(row, detail, sessions\)\);[\s\S]*?return askedOf\(row, hookAsk\(row, detail, sessions\)\);\n\}/, 'both of detailOf\'s ordinary returns go through it, then a structured chat\'s open request');
  const dir = fsMod.mkdtempSync(pathMod.join(osMod.tmpdir(), 'hook-ask-'));
  // eslint-disable-next-line no-new-func
  const hookAsk = new Function('fs', 'AGENT_SESSIONS', 'QUESTION_TOOLS', `${ source }\nreturn hookAsk;`)(fsMod, dir, new Set(['AskUserQuestion', 'ExitPlanMode']));
  const write = (id, hook) => fsMod.writeFileSync(pathMod.join(dir, `${ id }.state.json`), JSON.stringify(hook));

  try {
    write('agent-1', asking([GIT_STORE]));
    assert.deepEqual(hookAsk({ id: 'agent-1' }, { said: '', question: null }).question, { tool: 'AskUserQuestion', header: 'Git store', options: ['Fix and ship', 'Repair', 'Refetch'] });
    const found = { tool: 'ExitPlanMode', header: 'A plan to approve', options: [] };

    assert.equal(hookAsk({ id: 'agent-1' }, { said: '', question: found }).question, found, 'the transcript\'s answer wins');
    write('agent-2', { ...asking([GIT_STORE]), permission: { ...asking([GIT_STORE]).permission, agent: 'Explore' } });
    write('agent-3', { ...asking([GIT_STORE]), permission: { tool: 'Bash', input: { command: 'ls' } } });
    write('agent-4', { ...asking([GIT_STORE]), event: 'Stop' });
    for (const id of ['agent-2', 'agent-3', 'agent-4', 'agent-5', '../agent-1']) {
      assert.equal(hookAsk({ id }, { said: '', question: null }).question, null, id);
    }
  } finally {
    fsMod.rmSync(dir, { recursive: true, force: true });
  }
});

test('a phone-width pane too short for the question: the card is the record\'s, whole, at every step (2026-12-09)', () => {
  // 48x24: the title, the tab strip and the question's first lines scrolled off ("↑ 6 more lines").
  const hook = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/claude/hooks/ask-narrow-hook-2.1.340.json'), 'utf8'));
  const card = (name) => {
    const pane = screen(name);

    return dialogFromState(deriveState({ entries: [], hook, attached: true, alive: true, paneText: pane, now: 0 }), pane, {}, { now: 0 });
  };
  const one = card('ask-narrow-scrolled-q1-captured-2.1.340.txt');

  assert.match(screen('ask-narrow-scrolled-q1-captured-2.1.340.txt'), /↑ \d+ more lines/);
  assert.deepEqual([one.kind, one.header, one.step, one.press], ['options', 'P1.11', { at: 1, of: 2 }, 'pick']);
  assert.equal(one.prompt, hook.permission.input.questions[0].question, 'the whole question, not the lines left on screen');
  assert.deepEqual(one.options.map((o) => o.label), ['Do both (Recommended)', 'Only the catalog credential', 'Neither for now', 'Other…']);
  const two = card('ask-narrow-q2-captured-2.1.340.txt');

  assert.deepEqual([two.header, two.step], ['Test accts', { at: 2, of: 2 }]);
  assert.deepEqual(two.options.map((o) => o.label), ['I\'ll provide them', 'Finish without them', 'Other…']);
  const review = card('ask-narrow-review-captured-2.1.340.txt');

  assert.equal(review.kind, 'review');
  assert.deepEqual(review.options.map((o) => o.label), ['Submit answers', 'Back']);
});
