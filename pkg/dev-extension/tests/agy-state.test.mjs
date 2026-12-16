/**
 * What Antigravity (`agy`) is doing and asking, read off what it writes and draws (agy-state.mjs).
 *
 * The screens and transcripts under tests/fixtures/agy are real agy 1.5.x output, sanitized: UUIDs
 * replaced, workspace paths as `/workspaces/<ws>`, no account. They are the regression guard for agy's
 * formats: when an update changes one (the question dialog, the footer, a system message), capture the
 * new one over the old and these say what no longer parses. See /tmp/cli-audit/agy-catalog.md for where
 * each came from.
 *
 * `node --test pkg/dev-extension/tests/agy-state.test.mjs`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  agySystemMessage, agyPendingQuestion, agyOpenTasks, agyQuestionScreen, agyScreen, agyState, agyDialog, agyDialogKeys,
  agyStatusOf, agyWaitingOf, agyStepsBusy, agyHintKeys, agyExitCode, agyLatestArtifact,
} from '../agy-state.mjs';
import { agyListingDetail } from '../agy-listing.mjs';
import { agyPhase } from '../agent-clis.mjs';
import { agyFooter, agyStatusFooter } from '../agy-model.mjs';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'agy');
/** A screen fixture without its `#` comment lines. */
const screen = (name) => fs.readFileSync(path.join(FIXTURES, 'screens', name), 'utf8').split('\n').filter((l) => !l.startsWith('#')).join('\n');
/** A transcript fixture's steps, without its note line. */
const steps = (name) => fs.readFileSync(path.join(FIXTURES, 'transcripts', name), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => !e._fixture_note);
const base = (phase = 'idle') => ({ phase, status: '', since: '', verb: '', queue: [] });
const NOW = Date.parse('2026-11-23T15:00:00Z');

test('the fixtures hold no account and no person\'s name', () => {
  for (const dir of ['screens', 'transcripts', 'hooks']) {
    for (const file of fs.readdirSync(path.join(FIXTURES, dir))) {
      const text = fs.readFileSync(path.join(FIXTURES, dir, file), 'utf8');

      assert.doesNotMatch(text, /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/, `${ dir }/${ file } has an email in it`);
      assert.doesNotMatch(text, /octocat/i, `${ dir }/${ file } names an account`);
    }
  }
});

/* ── The question ─────────────────────────────────────────────────────────────────────────── */

test('the question dialog as agy draws it: the question, the options, the highlight, Write-in and the hint bar', () => {
  const shown = agyQuestionScreen(screen('question-dialog.txt'));

  assert.equal(shown.at, 1);
  assert.equal(shown.of, 1);
  assert.equal(shown.prompt, 'Which comment or description would you like the screenshot added to?');
  assert.equal(shown.options.length, 5);
  assert.match(shown.options[0].label, /^\(Recommended\) The pending reply on RcButtonSplit\.vue/, '"(Recommended)" kept');
  assert.equal(shown.cursor, 0, 'the `>` row');
  assert.equal(shown.writeIn, 4);
  assert.equal(shown.multi, false);
  assert.deepEqual(shown.keys, { select: 'Enter', skip: 'Escape' }, 'read off "↑/↓ Navigate · enter Select · esc Skip"');
  assert.equal(agyQuestionScreen(screen('idle-after-turn.txt')), null);
  assert.equal(agyQuestionScreen(''), null);
});

test('an open ask_question is the last call with no result after it, whatever system messages follow', () => {
  const pending = agyPendingQuestion(steps('02-ask-question-pending.jsonl'));

  assert.equal(pending.tool, 'ask_question');
  assert.equal(pending.cli, 'agy');
  assert.equal(pending.id, '64-0');
  assert.equal(pending.questions.length, 1);
  assert.equal(pending.questions[0].options.length, 4, 'agy\'s options are plain strings, and Write-in is not one');
  assert.equal(pending.questions[0].multiSelect, false);
  // Answered: the GENERIC result after the call.
  assert.equal(agyPendingQuestion(steps('03-ask-question-answered.jsonl')), null);

  // A step that calls a read and then the question is answered one result per call: one result is not the question's.
  const call = {
    step_index: 5, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: '2026-11-23T14:00:00Z', tool_calls: [{ name: 'read_file', args: {} }, { name: 'ask_question', args: { questions: [{ question: 'Which?', options: ['a', 'b'], is_multi_select: true }] } }],
  };
  const result = {
    step_index: 6, source: 'MODEL', type: 'GENERIC', created_at: '2026-11-23T14:00:01Z', content: 'Created At: x\nShowing lines 1-2 of 2',
  };

  assert.equal(agyPendingQuestion([call, result]).questions[0].multiSelect, true);
  assert.equal(agyPendingQuestion([call, result, { ...result, step_index: 7 }]), null);
});

test('the state is a question, with the dialog drawn from the transcript and answered with arrows', () => {
  const pane = screen('question-dialog.txt');
  const state = agyState(base('working'), { entries: steps('02-ask-question-pending.jsonl'), paneText: pane, now: NOW });

  assert.equal(state.phase, 'question', 'not "Working for ..." with a Stop button');
  assert.equal(state.status, 'Waiting for your answer');
  assert.equal(state.question.tool, 'ask_question');

  const dialog = agyDialog(state.question, pane, {});

  assert.equal(dialog.cli, 'agy');
  assert.equal(dialog.press, 'agy');
  assert.equal(dialog.type, 'question');
  assert.equal(dialog.reply, 'other', 'a typed message is the Write-in answer, never a paste into the dialog');
  assert.equal(dialog.onScreen, true);
  assert.deepEqual(dialog.options.map((o) => o.key), ['1', '2', '3', '4', 'write-in', 'skip']);
  assert.deepEqual(dialog.options.find((o) => o.key === 'write-in'), {
    key: 'write-in', label: 'Write in an answer', selected: false, input: true, action: 'other',
  });

  // From the highlight on row 1: down twice to the third, and Enter. Never a digit.
  assert.deepEqual(agyDialogKeys(dialog, { pick: '3' }, pane), ['Down', 'Down', 'Enter']);
  assert.deepEqual(agyDialogKeys(dialog, { pick: '1' }, pane), ['Enter']);
  assert.deepEqual(agyDialogKeys(dialog, { writeIn: true }, pane), ['Down', 'Down', 'Down', 'Down'], 'only the moves: the caller types, then Enter');
  assert.deepEqual(agyDialogKeys(dialog, { skip: true }, pane), ['Escape']);
  assert.deepEqual(agyDialogKeys(dialog, { pick: 'skip' }, pane), ['Escape']);
  // Counted from where the highlight is NOW: on row 3, row 1 is up twice.
  const moved = pane.replace('> 1. (Recommended)', '  1. (Recommended)').replace('  3. Issue', '> 3. Issue');

  assert.deepEqual(agyDialogKeys(dialog, { pick: '1' }, moved), ['Up', 'Up', 'Enter']);
  // Not on screen, or a different question on screen: nothing is pressed.
  assert.equal(agyDialogKeys(dialog, { pick: '1' }, screen('idle-after-turn.txt')), null);
  assert.equal(agyDialogKeys({ ...dialog, prompt: 'Something else entirely?' }, { pick: '1' }, pane), null);
  assert.equal(agyDialogKeys(dialog, { pick: '9' }, pane), null);
  assert.equal(agyDialogKeys(dialog, { pick: '5' }, pane), null, 'Write-in is never picked as an answer');
});

test('several questions: the step is agy\'s "Question i/N", and a multi-select toggles with Space and moves on', () => {
  const question = {
    cli: 'agy', tool: 'ask_question', id: '9-0', at: '', questions: [
      { question: 'First?', options: [{ label: 'a' }, { label: 'b' }], multiSelect: false },
      { question: 'Second, pick any?', options: [{ label: 'x' }, { label: 'y' }, { label: 'z' }], multiSelect: true },
    ],
  };
  const pane = [
    'Question 2/2: Second, pick any?',
    '',
    '  1. [x] x',
    '> 2. [ ] y',
    '  3. [ ] z',
    '  4. Write-in...',
    '',
    '  ↑/↓ Navigate · space Toggle · enter Submit · esc Skip',
    'esc to cancel                                      auto · Gemini 4 Neon · medium',
  ].join('\n');
  const dialog = agyDialog(question, pane, {});

  assert.deepEqual(dialog.step, { at: 2, of: 2 });
  assert.equal(dialog.prompt, 'Second, pick any?');
  assert.equal(dialog.next, 'Submit');
  assert.deepEqual(dialog.options.slice(0, 3).map((o) => [o.label, o.selected]), [['x', true], ['y', false], ['z', false]], 'the ticks the screen shows');
  assert.deepEqual(agyDialogKeys(dialog, { toggle: '3' }, pane), ['Down', 'Space']);
  assert.deepEqual(agyDialogKeys(dialog, { next: true }, pane), ['Enter'], 'the hint bar\'s submit key');
  assert.deepEqual(agyDialogKeys(dialog, { back: true }, pane), ['Left']);
  assert.deepEqual(agyHintKeys('↑/↓ Navigate · space Toggle · enter Submit · esc Skip'), { toggle: 'Space', submit: 'Enter', skip: 'Escape' });
});

test('an ask_question closed with Esc is not a question for ever: idle with no dialog on screen', () => {
  const state = agyState(base('idle'), { entries: steps('02-ask-question-pending.jsonl'), paneText: screen('idle-after-turn.txt'), now: NOW });

  assert.equal(state.phase, 'idle');
  assert.equal(state.question, null);
});

/* ── Working and idle ─────────────────────────────────────────────────────────────────────── */

test('a system reminder mid-turn is not a reply: the steps say working (2,341 of these in the data)', () => {
  const turn = steps('01-turn-multicall-reminder.jsonl').slice(0, 4);
  const reminder = steps('02-ask-question-pending.jsonl')[1];

  assert.equal(reminder.type, 'SYSTEM_MESSAGE');
  assert.equal(agyStepsBusy([...turn, reminder]), true);
  assert.equal(agyPhase([...turn, reminder], ''), 'working', 'agyPhase read this as idle');
  assert.equal(agyPhase([...turn, reminder], 'esc to cancel                                      auto · Gemini 4 Argon · medium'), 'working');
  // A reply that calls nothing ends the turn, reminder or not.
  const reply = {
    step_index: 99, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-11-24T13:30:00Z', content: 'Done.',
  };

  assert.equal(agyStepsBusy([...turn, reminder, reply]), false);
  // A batched step owes one result per call: the first result is not the turn's end.
  assert.equal(agyStepsBusy(turn.slice(0, 3)), true);
});

test('the footer decides when it is drawn; background work keeps the conversation busy with its own words', () => {
  const quiet = agyState(base('idle'), { entries: steps('01-turn-multicall-reminder.jsonl'), paneText: screen('idle-after-turn.txt'), now: NOW });

  assert.equal(quiet.phase, 'idle');
  assert.equal(quiet.status, 'Ready');
  const task = agyState(base('idle'), { entries: steps('01-turn-multicall-reminder.jsonl'), paneText: screen('background-task-running.txt'), now: NOW });

  assert.equal(task.phase, 'working');
  assert.equal(task.status, 'Waiting on 1 background task');
  const sub = agyState(base('idle'), { entries: steps('01-turn-multicall-reminder.jsonl'), paneText: screen('subagent-running-footer.txt'), now: NOW });

  assert.equal(sub.status, 'Waiting on 1 subagent');
  const busy = agyState(base('idle'), { entries: steps('01-turn-multicall-reminder.jsonl'), paneText: 'Running command... 18s\nesc to cancel                    auto · Gemini 4 Neon · medium', now: Date.parse('2026-11-24T13:26:43Z') });

  assert.equal(busy.phase, 'working');
  assert.equal(busy.verb, 'Running command');
  assert.equal(busy.status, 'Running command for 1m 0s', 'agy\'s own label, timed from the turn\'s prompt');
  const retry = agyState(base('idle'), { entries: steps('01-turn-multicall-reminder.jsonl'), paneText: 'Model unavailable (attempt 2/10), retrying in 12s\nesc to cancel        auto · Gemini 4 Neon · medium', now: NOW });

  assert.match(retry.status, /^Retrying the model \(attempt 2\/10\)/);
});

test('a daemon task does not keep the conversation busy for ever', () => {
  const call = {
    step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: '2026-11-24T13:00:00Z', tool_calls: [{ name: 'run_command', args: { CommandLine: 'yarn dev', IsDaemon: true } }],
  };
  const running = {
    step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'RUNNING', created_at: '2026-11-24T13:00:05Z', content: 'Created At: x\nTool is running as a background task with task id: c/task-2\nTask Description: yarn dev',
  };
  const reply = {
    step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: '2026-11-24T13:00:06Z', content: 'The dev server is up.',
  };

  assert.deepEqual(agyOpenTasks([call, running, reply]), [{
    id: 'c/task-2', daemon: true, name: 'run_command', what: 'yarn dev', log: '.gemini/antigravity-cli/brain/c/.system_generated/tasks/task-2.log',
  }]);
  const state = agyState(base('idle'), { entries: [call, running, reply], paneText: screen('background-task-running.txt'), now: NOW });

  assert.equal(state.phase, 'idle');
  // And a task's end takes it off the list.
  const done = steps('05-system-messages-task-timer.jsonl')[0];

  assert.equal(agyOpenTasks([call, { ...running, content: running.content.replace('c/task-2', '00000000-0000-4000-8000-000000000018/task-9') }, done]).length, 0);
});

test('agy\'s title status, when there is one, says what the footer cannot: a review, a permission, its queue', () => {
  const payload = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'hooks', 'title-payload.json'), 'utf8'));
  const status = agyStatusOf({ ...payload, agent_state: 'reviewing', email: 'someone@example.com', tool_confirmation_pending: false }, NOW);

  assert.equal(status.state, 'reviewing');
  assert.equal(status.queued, 1);
  assert.equal(status.tasks, 1);
  assert.deepEqual(status.subagents, [{ name: 'self', role: 'Pre-existing Master Check', status: 'running' }]);
  assert.deepEqual(status.cost, { usd: 0.61, subagents: 0.12, estimated: true });
  assert.doesNotMatch(JSON.stringify(status), /@|email/, 'the account\'s email is never kept');
  assert.equal(agyWaitingOf(status).notification, 'agent_needs_input');
  assert.equal(agyWaitingOf({ ...status, confirming: true }).notification, 'permission_prompt');
  assert.equal(agyWaitingOf({ ...status, state: 'tool_use' }, true).notification, 'elicitation_dialog');
  assert.equal(agyWaitingOf({ ...status, state: 'idle' }, true), null, 'an idle agy with a question in its transcript closed it');

  const plan = {
    step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: '2026-11-24T13:00:00Z', tool_calls: [{ name: 'write_file', args: { Path: '/workspace/.home/.gemini/antigravity-cli/brain/c/implementation_plan.md', Content: '# Plan\n1. do it' } }],
  };
  const review = agyState(base('idle'), { entries: [plan], status, paneText: '', now: NOW });

  assert.equal(review.phase, 'question');
  assert.equal(review.question.tool, 'agy_review');
  assert.equal(review.question.plan, '# Plan\n1. do it');
  assert.equal(review.agyQueued, 1);
  assert.deepEqual(agyLatestArtifact([plan]).path, '/workspace/.home/.gemini/antigravity-cli/brain/c/implementation_plan.md');
  const dialog = agyDialog(review.question, screen('idle-after-turn.txt'));

  assert.equal(dialog.type, 'plan');
  assert.equal(dialog.reply, undefined);
  assert.match(dialog.refuse, /review its plan/);
  assert.deepEqual(dialog.options.map((o) => o.key), ['review']);
  assert.deepEqual(agyDialogKeys(dialog, { pick: 'review' }, screen('idle-after-turn.txt')), ['C-r']);

  const asking = agyState(base('idle'), { entries: [], status: { ...status, state: 'tool_use', confirming: true }, paneText: '', now: NOW });

  assert.equal(asking.question.tool, 'agy_permission');
  assert.deepEqual(agyDialog(asking.question, '').options.map((o) => o.key), ['y', 'n']);
});

test('a permission prompt and the trust dialog on screen are dialogs, answered with arrows and Enter', () => {
  const pane = [
    'Run this command?',
    'Reason: outside workspace',
    '> 1. Yes',
    '  2. Yes, and don\'t ask again for this command',
    '  3. No',
    'esc to cancel                                      default · Gemini 4 Neon · medium',
  ].join('\n');
  const state = agyState(base('working'), { entries: [], paneText: pane, now: NOW });

  assert.equal(state.question.tool, 'agy_permission');
  assert.equal(state.question.prompt, 'Run this command?\nReason: outside workspace');
  const dialog = agyDialog(state.question, pane);

  assert.deepEqual(dialog.options.map((o) => o.label), ['Yes', 'Yes, and don\'t ask again for this command', 'No']);
  assert.deepEqual(agyDialogKeys(dialog, { pick: '3' }, pane), ['Down', 'Down', 'Enter']);
  const trust = agyState(base('working'), { entries: [], paneText: 'Do you trust the contents of this project?\n> 1. Yes\n  2. No', now: NOW });

  assert.equal(trust.question.tool, 'agy_screen');
  assert.equal(agyDialog(trust.question, 'Do you trust the contents of this project?\n> 1. Yes\n  2. No').type, 'trust');
});

/* ── Errors, interrupts, sign-in, the loop ────────────────────────────────────────────────── */

test('why it stopped: the Stop hook\'s error and reason, a quota line on screen, an error step', () => {
  const entries = steps('01-turn-multicall-reminder.jsonl');
  const quota = agyState(base('idle'), {
    entries, hook: { event: 'Stop', at: '2026-11-24T13:30:00Z', terminationReason: 'ERROR', error: 'RESOURCE_EXHAUSTED (code 429): Individual quota reached. Resets in 3h19m18s.' }, paneText: screen('idle-after-turn.txt'), now: NOW,
  });

  assert.equal(quota.phase, 'idle');
  assert.match(quota.status, /^Stopped: RESOURCE_EXHAUSTED \(code 429\)/, 'not "Ready"');
  const cancelled = agyState(base('idle'), { entries, hook: { event: 'Stop', at: '2026-11-24T13:30:00Z', terminationReason: 'USER_CANCELED' }, paneText: screen('idle-after-turn.txt'), now: NOW });

  assert.equal(cancelled.status, 'Interrupted');
  assert.equal(cancelled.interrupted, true);
  const onScreen = agyState(base('idle'), { entries, paneText: `RESOURCE_EXHAUSTED (code 429): Individual quota reached. Resets in 77h25m8s.\n${ screen('idle-after-turn.txt') }`, now: NOW });

  assert.match(onScreen.error, /Individual quota reached/);
  const step = agyState(base('idle'), { entries: [...entries.slice(0, 1), steps('08-errors-checkpoint.jsonl')[2]], paneText: screen('idle-after-turn.txt'), now: NOW });

  assert.match(step.error, /^model output error/);
  // Background work still running at Stop is not idle: agy takes up a turn when it ends.
  const waiting = agyState(base('idle'), { entries, hook: { event: 'Stop', at: '2026-11-24T13:30:00Z', terminationReason: 'NO_TOOL_CALL', fullyIdle: false }, paneText: '', now: NOW });

  assert.equal(waiting.phase, 'working');
});

test('signing in, and the pane without agy in it, in agy\'s words rather than claude\'s', () => {
  const login = agyState(base('idle'), { entries: [], paneText: 'Select login method:\n> 1. Sign in with Google\nhttps://accounts.google.com/o/oauth2/auth?client_id=x&scope=y\nPaste the authorization code below:', now: NOW });

  assert.equal(login.phase, 'login');
  assert.deepEqual(login.login, { kind: 'code', url: 'https://accounts.google.com/o/oauth2/auth?client_id=x&scope=y' });
  assert.equal(login.status, 'Antigravity needs you to sign in');
  const card = agyDialog(login.question, 'Select login method:\n> 1. Sign in with Google\nhttps://accounts.google.com/o/oauth2/auth?client_id=x&scope=y\nPaste the authorization code below:');

  assert.equal(card.cli, 'agy');
  assert.equal(card.type, 'login');
  assert.equal(card.kind, 'code');
  assert.match(card.prompt, /^Antigravity needs you to sign in/, 'not claude\'s "Claude needs you to sign in."');
  assert.equal(card.url, 'https://accounts.google.com/o/oauth2/auth?client_id=x&scope=y');
  // A Google URL in an idle chat's scrollback - an agent's output - is not a sign-in (the PM's case).
  const idle = agyState(base('idle'), { entries: [], paneText: `  See https://accounts.google.com/o/oauth2/v2/auth?client_id=abc\n${ screen('idle-after-turn.txt') }`, now: NOW });

  assert.equal(idle.phase, 'idle');
  assert.equal(idle.login, null);
  // Nor is an agent's numbered reply asking whether to proceed a permission prompt.
  const reply = agyState(base('idle'), { entries: [], paneText: `  Do you want to proceed?\n  1. Yes\n  2. No\n${ screen('idle-after-turn.txt') }`, now: NOW });

  assert.equal(reply.question, null);
  const gone = agyState({ ...base('gone'), status: 'Claude is not running in this pane' }, { paneText: '[agy exited - restarting, Ctrl-C for a shell]', now: NOW });

  assert.equal(gone.status, 'Antigravity exited - restarting', 'without the terminal\'s own "Ctrl-C for a shell"');
  assert.equal(agyState({ ...base('gone'), status: 'x' }, { paneText: '$ ', now: NOW }).status, 'Antigravity isn\'t running');
});

/* ── System messages ──────────────────────────────────────────────────────────────────────── */

test('every kind of system message agy writes is told apart', () => {
  const kinds = [...steps('05-system-messages-task-timer.jsonl'), ...steps('06-system-messages-subagents.jsonl'), ...steps('11-subagent-transcript-head.jsonl')]
    .filter((e) => e.type === 'SYSTEM_MESSAGE').map((e) => agySystemMessage(e.content));

  assert.deepEqual(kinds.map((k) => k.kind), ['task-finished', 'task-canceled', 'task-running', 'wakeup', 'subagent-error', 'subagent-idle', 'message', 'message']);
  assert.equal(kinds[0].taskId, '00000000-0000-4000-8000-000000000018/task-9');
  assert.equal(agyExitCode(kinds[0].result), 0);
  assert.equal(kinds[2].seconds, 300);
  assert.match(kinds[3].text, /^Check CI status of PR #19878/);
  assert.equal(kinds[4].role, 'Ingress/apps/modal bug recorder');
  assert.equal(kinds[4].typeName, 'repro-recorder');
  assert.match(kinds[4].result, /^RESOURCE_EXHAUSTED \(code 429\)/);
  assert.equal(agySystemMessage(steps('02-ask-question-pending.jsonl')[1].content).kind, 'reminder');
  assert.equal(agySystemMessage('The following is a <SYSTEM_MESSAGE> not actually sent by the user.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=t sender=system priority=MESSAGE_PRIORITY_LOW content=[Notice] All your subagents and background tasks have been stopped due to server restart.\n</SYSTEM_MESSAGE>').kind, 'restart');
  // The preamble names the tag in its own sentence; the body is the tag that opens a line.
  assert.equal(agySystemMessage('The following is a <SYSTEM_MESSAGE> not actually sent by the user.\n\n<SYSTEM_MESSAGE>\nSome context.\n</SYSTEM_MESSAGE>').text, 'Some context.');
  assert.equal(agyExitCode('\nThe command exited with code 1.\nOutput:'), 1, 'the older spelling');
});

test('the listing\'s detail for an agy conversation: its last reply and its open question', () => {
  const detail = agyListingDetail([...steps('07-tool-call-shapes.jsonl').slice(2, 3), ...steps('02-ask-question-pending.jsonl')]);

  assert.match(detail.said, /^I have launched the Phase 4 Developer subagent/);
  assert.equal(detail.question.tool, 'ask_question');
  assert.match(detail.question.header, /^Which comment or description/);
  assert.equal(detail.question.options.length, 4);
  assert.equal(agyListingDetail(steps('03-ask-question-answered.jsonl')).question, null);
});

/* ── The footer ───────────────────────────────────────────────────────────────────────────── */

test('every footer agy draws parses, background work and a single-effort model included', () => {
  const real = screen('footer-variants.txt').split('\n').filter((l) => l.startsWith('REAL')).map((l) => l.slice(6));

  assert.equal(real.length, 4);
  for (const line of real) {
    assert.ok(agyFooter(line)?.model, line);
  }
  assert.deepEqual(agyFooter(screen('background-task-running.txt')), { mode: 'auto', model: 'Gemini 4 Neon', effort: 'medium' });
  assert.deepEqual(agyFooter(screen('subagent-running-footer.txt')), { mode: 'auto', model: 'Gemini 4 Neon', effort: 'medium' });
  assert.deepEqual(agyFooter('? for shortcuts                                    GPT-OSS 120B'), { mode: 'default', model: 'GPT-OSS 120B', effort: '' });
  assert.equal(agyFooter('  ↑/↓ Navigate · enter Select · esc Skip'), null);
  assert.equal(agyFooter('esc to cancel'), null);
  // agy's own status, for when the footer is covered.
  assert.deepEqual(agyStatusFooter({ mode: 'plan', model: { id: 'gemini-4-neon-medium', name: 'Gemini 4 Neon', effort: 'medium' } }), { mode: 'plan', model: 'Gemini 4 Neon', effort: 'medium' });
  assert.deepEqual(agyStatusFooter({ mode: '', model: { name: 'Gemini 4 Argon (Medium)', effort: 'medium' } }), { mode: 'default', model: 'Gemini 4 Argon', effort: 'medium' });
  assert.equal(agyStatusFooter(null), null);
  const s = agyScreen(screen('background-task-running.txt'));

  assert.deepEqual([s.idle, s.busy, s.tasks, s.running], [true, false, 1, true]);
  assert.equal(agyScreen(screen('idle-banner-announcement-placeholder.txt')).idle, true, 'the announcement above the composer');
  // Words left in the composer take `? for shortcuts` away; the footer is then the model alone.
  assert.equal(agyScreen(`${ '─'.repeat(80) }\n> d\n${ '─'.repeat(80) }\n${ ' '.repeat(51) }auto · Gemini 4 Neon · medium`).idle, true);
  // An agent's words about a pull request's review are not agy asking for one.
  assert.equal(agyScreen(`  press Send, and re-request review from a reviewer.\n${ screen('idle-after-turn.txt') }`).prompt, null);
});

test('a pane 200 columns wide, read 60 lines deep: the live dialog and footer parse, and scrollback is not read as live', () => {
  const rule = '─'.repeat(200);
  const footer = (left, right) => `${ left }${ ' '.repeat(200 - left.length - right.length) }${ right }`;
  const dialog = screen('question-dialog.txt').split('\n').filter((l) => !/^esc to cancel/.test(l)).map((l) => l.replace(/─+/, rule));
  const live = [
    ...Array.from({ length: 30 }, (_, i) => `  earlier output line ${ i }`),
    ...dialog,
    footer('esc to cancel', 'auto · Gemini 4 Argon · medium · 1 subagent(s)'),
  ].slice(-60).join('\n');
  const shown = agyQuestionScreen(live);

  assert.equal(shown?.options.length, 5);
  assert.deepEqual(agyFooter(live), { mode: 'auto', model: 'Gemini 4 Argon', effort: 'medium' });
  const question = agyPendingQuestion(steps('02-ask-question-pending.jsonl'));

  assert.deepEqual(agyDialogKeys(agyDialog(question, live), { pick: '2' }, live), ['Down', 'Enter']);

  // The same dialog answered and gone on from, still in view above the conversation that followed it,
  // with a quota line from hours ago further up.
  const answered = [
    'RESOURCE_EXHAUSTED (code 429): Individual quota reached. Resets in 3h19m18s.',
    ...Array.from({ length: 12 }, (_, i) => `  older output line ${ i }`),
    ...dialog,
    '',
    '● Ran 2 commands (ctrl+o to expand)',
    '  The screenshot is attached to the pending reply on RcButtonSplit.vue.',
    ...Array.from({ length: 10 }, (_, i) => `  more of the answer ${ i }`),
    rule,
    '>',
    rule,
    footer('? for shortcuts', 'auto · Gemini 4 Argon · medium'),
  ].slice(-60).join('\n');

  assert.equal(agyQuestionScreen(answered), null);
  assert.equal(agyScreen(answered).error, '', 'a quota line deep in the scrollback is not why it stopped now');
  const state = agyState(base('idle'), { entries: steps('03-ask-question-answered.jsonl'), paneText: answered, now: NOW });

  assert.equal(state.phase, 'idle');
  assert.equal(state.status, 'Ready');
});

test('the real question screen with the prompt echoed above it, and its 200x50 form: one question, no onboarding, no composer', () => {
  for (const name of ['question-echoed-prompt-121x18.txt', 'question-echoed-prompt-200x50.txt']) {
    const pane = screen(name);
    const s = agyScreen(pane);

    assert.equal(s.question?.options.length, 5, name);
    assert.equal(s.question.cursor, 0, name);
    assert.equal(s.prompt, null, `${ name }: the old onboarding text in the history is not a dialog`);
    assert.equal(s.busy, true, name);
    const question = agyPendingQuestion(steps('02-ask-question-pending.jsonl'));
    const state = agyState(base('working'), { entries: steps('02-ask-question-pending.jsonl'), paneText: pane, now: NOW });

    assert.equal(state.phase, 'question', name);
    assert.deepEqual(agyDialogKeys(agyDialog(question, pane), { pick: '4' }, pane), ['Down', 'Down', 'Down', 'Enter'], name);
    // What a composer finder has to get right (pane-send.mjs, the seed's guard): the only `>` line under a
    // rule is the echo of the prompt sent, and nothing closes it; the dialog's own `>` row is not under one.
    const lines = pane.split('\n');
    const echo = lines.findIndex((l) => /^> Can you add a screenshot/.test(l));

    assert.ok(/^─+$/.test(lines[echo - 1]), `${ name }: the echo sits under a rule`);
    assert.ok(!lines.slice(echo + 1).some((l) => /^>\s*$/.test(l)), `${ name }: and there is no empty composer anywhere below it`);
  }
});

test('queued messages drawn above the composer rule (`▸ ...`) populate screen.queue and state.queue', () => {
  const rule = '─'.repeat(100);
  const pane = [
    '● Running command... 18s',
    '▸ all pages should be full width /workspace/.images/agent-1/2026-11-29T15-45-21-161Z.png',
    '▸ edit should always be the default (alt+m to send immediately)',
    rule,
    '>',
    rule,
    '  Press up to edit queued messages                                     auto · Gemini 4 Argon · medium',
  ].join('\n');
  const s = agyScreen(pane);

  assert.deepEqual(s.queue, [
    'all pages should be full width /workspace/.images/agent-1/2026-11-29T15-45-21-161Z.png',
    'edit should always be the default',
  ]);
  const state = agyState(base('working'), { entries: steps('01-turn-multicall-reminder.jsonl').slice(0, 4), paneText: pane, now: NOW });

  assert.deepEqual(state.queue, s.queue);
  assert.equal(state.agyQueued, 2);
});

test('queued messages above the composer rule are still read when a running task box sits below the composer', () => {
  const rule = '─'.repeat(100);
  const pane = [
    '  Running command... 18s (esc to cancel)',
    '▸ The video used a fake terminal /workspace/.imag... (alt+m to send immediately)',
    rule,
    '>',
    rule,
    '  ● [08:18:10] node record-editing-and-live.mjs running',
    rule,
    'esc to cancel                                     auto · Gemini 4 Argon · medium · 1 task(s)',
  ].join('\n');
  const s = agyScreen(pane);

  assert.deepEqual(s.queue, [
    'The video used a fake terminal /workspace/.imag...',
  ]);
});

/* ── Chat robustness regressions (P1-3, P1-4, P1-5, P1-6) ─────────────────────────────────── */

test('screen.idle recognizes a live composer with unknown model, missing effort, or extra status line, but stays false when working or in a dialog', () => {
  const rule = '─'.repeat(80);
  const unknownModel = [rule, '> ', rule, '                                            auto · DeepSeek R2 · medium'].join('\n');
  const noEffort = [rule, '> draft text', rule, '                                            auto · CustomModel'].join('\n');
  const extraLine = [rule, '> ', rule, '? for shortcuts                             auto · Gemini 4 Neon · medium', 'Update available: v2.0.0'].join('\n');
  const boxedIdle = ['╭────────────────────────────────╮', '│ >                              │', '╰────────────────────────────────╯', '                 UnknownModel'].join('\n');

  assert.equal(agyScreen(unknownModel).idle, true, 'unknown model name with composer');
  assert.equal(agyScreen(noEffort).idle, true, 'missing effort with composer');
  assert.equal(agyScreen(extraLine).idle, true, 'notification line below footer');
  assert.equal(agyScreen(boxedIdle).idle, true, 'box-bordered composer');

  // Actively working or showing a dialog must remain idle === false.
  const workingSpinner = ['Thinking... 5s', rule, '> ', rule, '                                            auto · CustomModel'].join('\n');
  const workingFooter = [rule, '> ', rule, 'esc to cancel                               auto · CustomModel', 'Update available'].join('\n');

  assert.equal(agyScreen(workingSpinner).idle, false, 'spinner verb above composer is busy');
  assert.equal(agyScreen(workingFooter).idle, false, 'esc to cancel footer is busy');
  assert.equal(agyScreen(screen('question-dialog.txt')).idle, false, 'live question dialog is not idle');
});

test('agyQuestionScreen rejects scrollback Question 1/1 above ? for shortcuts or idle composer without an active hint bar', () => {
  const rule = '─'.repeat(80);
  const scrollbackNoHint = [
    'Question 1/1: Which approach do you prefer?',
    '> 1. Option A',
    '  2. Option B',
    rule,
    '> ',
    rule,
    '? for shortcuts                                    auto · Gemini 4 Neon · medium',
  ].join('\n');
  const scrollbackDirectlyAboveShortcuts = [
    'Question 1/1: Which approach do you prefer?',
    '> 1. Option A',
    '  2. Option B',
    '? for shortcuts                                    auto · Gemini 4 Neon · medium',
  ].join('\n');
  const scrollbackWithHintAboveShortcuts = [
    'Question 1/1: Which approach do you prefer?',
    '> 1. Option A',
    '  2. Option B',
    '  ↑/↓ Navigate · enter Select · esc Skip',
    '? for shortcuts                                    auto · Gemini 4 Neon · medium',
  ].join('\n');

  assert.equal(agyQuestionScreen(scrollbackNoHint), null);
  assert.equal(agyQuestionScreen(scrollbackDirectlyAboveShortcuts), null);
  assert.equal(agyQuestionScreen(scrollbackWithHintAboveShortcuts), null);
  // Real live question dialog still parses.
  assert.equal(agyQuestionScreen(screen('question-dialog.txt'))?.options.length, 5);
});

test('plan-review detection ignores quoted prose mentioning ctrl+r above an idle composer, while real standalone review bars still trigger', () => {
  const rule = '─'.repeat(80);
  const quotedProse = [
    '● I checked line 517 where it looks for "Press ctrl+r to review pending artifacts" in the bottom 12 lines.',
    '  > Press ctrl+r to review pending artifacts',
    rule,
    '> ',
    rule,
    '? for shortcuts                                    auto · Gemini 4 Neon · medium',
  ].join('\n');
  const realBar = [
    '● Plan written to implementation_plan.md.',
    'Press ctrl+r to review pending artifacts · shift+a to approve all',
    rule,
    '> ',
    rule,
    '? for shortcuts                                    auto · Gemini 4 Neon · medium',
  ].join('\n');

  assert.equal(agyScreen(quotedProse).prompt, null, 'quoted prose must not trigger review prompt');
  assert.equal(agyScreen(realBar).prompt?.kind, 'review', 'real standalone review bar triggers review prompt');
  assert.equal(agyScreen(realBar).prompt?.approveAll, true);
});

test('stale .agy.json flags and stale ask_question are suppressed when the live screen is drawn and idle', () => {
  const idlePane = screen('idle-after-turn.txt');
  const pendingEntries = steps('02-ask-question-pending.jsonl');
  const baseStatus = {
    at: new Date(NOW).toISOString(), conversation: 'c', state: 'idle', confirming: false, queued: 0, tasks: 0, subagents: [],
  };

  // When screen.drawn && screen.idle with no dialog on screen, stale flags do not block sends.
  const staleConfirming = agyState(base('idle'), { entries: [], status: { ...baseStatus, state: 'tool_use', confirming: true }, paneText: idlePane, now: NOW });
  const staleReviewing = agyState(base('idle'), { entries: [], status: { ...baseStatus, state: 'reviewing' }, paneText: idlePane, now: NOW });
  const staleAuth = agyState(base('idle'), { entries: [], status: { ...baseStatus, state: 'authenticating' }, paneText: idlePane, now: NOW });
  const staleQuestion = agyState(base('idle'), { entries: pendingEntries, status: { ...baseStatus, state: 'tool_use' }, paneText: idlePane, now: NOW });

  assert.equal(staleConfirming.phase, 'idle');
  assert.equal(staleConfirming.question, null);
  assert.equal(staleReviewing.phase, 'idle');
  assert.equal(staleReviewing.question, null);
  assert.equal(staleAuth.phase, 'idle');
  assert.equal(staleAuth.login, null);
  assert.equal(staleQuestion.phase, 'idle');
  assert.equal(staleQuestion.question, null);

  // When screen is NOT drawn (empty paneText), fresh status flags still surface their prompts.
  assert.equal(agyState(base('idle'), { entries: [], status: { ...baseStatus, confirming: true }, paneText: '', now: NOW }).question?.tool, 'agy_permission');
  assert.equal(agyState(base('idle'), { entries: [], status: { ...baseStatus, state: 'reviewing' }, paneText: '', now: NOW }).question?.tool, 'agy_review');
  assert.equal(agyState(base('idle'), { entries: [], status: { ...baseStatus, state: 'authenticating' }, paneText: '', now: NOW }).phase, 'login');
});
