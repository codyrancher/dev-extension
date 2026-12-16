// The dialog model both CLIs' chats draw (chat-dialog.mjs): what a screen is asking, what a
// message typed while it is open does, and which keys a choice is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  screenDialog, sendRoute, choiceKeys, stillShowing, pendingPermission, permissionDetail, countdownFrom, dialogFromState, questionDialog,
  composerAt, screenLines, optionRows, dialogStatus, highlighted, surveyOnScreen,
} from '../chat-dialog.mjs';
import { deriveState, paneAsk, questionStep } from '../chat-state.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const screen = (name) => fs.readFileSync(path.join(here, 'fixtures/claude/screens', name), 'utf8');
const NOW = Date.parse('2026-11-26T06:00:00.000Z');
const iso = (agoMs) => new Date(NOW - agoMs).toISOString();
const IDLE = screen('idle-auto-fullscreen-2.1.332.txt');
const midTurn = [
  { type: 'user', timestamp: iso(60_000), message: { role: 'user', content: 'do it' } },
  {
    type: 'assistant', timestamp: iso(30_000), message: { model: 'claude-opus-5-5', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'rm -rf "$DIR"/', description: 'Clean up' } }] },
  },
];
const closed = [
  { type: 'user', timestamp: iso(90_000), message: { role: 'user', content: 'do it' } },
  { type: 'assistant', timestamp: iso(80_000), message: { model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] } },
  { type: 'system', subtype: 'turn_duration', timestamp: iso(79_000) },
];
const state = (over) => deriveState({
  entries: closed, hook: null, attached: true, alive: true, paneText: IDLE, now: NOW, ...over,
});

// ── The send path: never Enter into a dialog ────────────────────────────────────────────────

test('a message typed while a dialog is open is refused, saying why, unless the dialog takes words', () => {
  for (const name of ['perm-bash-safety-captured.txt', 'trust-fullscreen-2.1.332.txt', 'login-method-fullscreen-2.1.332.txt', 'rate-limit-options.txt', 'mcp-new-server-fullscreen.txt', 'model-picker-fullscreen-2.1.332.txt']) {
    const route = sendRoute(screenDialog(screen(name), NOW));

    assert.equal(route.route, 'refuse', name);
    assert.match(route.message, /not typed/, name);
  }
  assert.match(sendRoute(screenDialog(screen('perm-bash-safety-captured.txt'), NOW)).message, /Enter would have answered the prompt/);
  assert.match(sendRoute(screenDialog(screen('trust-fullscreen-2.1.332.txt'), NOW)).message, /"No, exit"/);
  // A survey is dismissed by its own key first; a question is talked over; a plan is told what to change.
  assert.deepEqual(sendRoute(screenDialog(screen('survey-session.txt'), NOW)), { route: 'dismiss', key: '0' });
  assert.deepEqual(sendRoute({ reply: 'clarify' }), { route: 'clarify' });
  assert.deepEqual(sendRoute({ reply: 'feedback' }), { route: 'feedback' });
  assert.deepEqual(sendRoute({ reply: 'other' }), { route: 'other' });
  assert.deepEqual(sendRoute(null), { route: 'send' });
  // A login screen refuses: a message pasted there is a sign-in code.
  assert.equal(sendRoute(dialogFromState({ phase: 'login', login: { kind: 'code', url: '' } }, '')).route, 'refuse');
});

test('an agy question with a Write-in row takes the message as its answer; its other dialogs refuse', () => {
  assert.equal(sendRoute({ cli: 'agy', press: 'agy', reply: 'other', options: [] }).route, 'other');
  assert.equal(sendRoute({ cli: 'agy', press: 'agy', refuse: 'agy is asking for permission', options: [] }).message, 'agy is asking for permission');
});

// ── Keys from the screen as it is now ──────────────────────────────────────────────────────

test('a numbered row is its digit alone, with Enter only if the dialog took the digit as a move', () => {
  const text = screen('login-method-fullscreen-2.1.332.txt');
  const dialog = screenDialog(text, NOW);

  assert.deepEqual(choiceKeys(dialog, dialog.options[2], text), { keys: ['3'], confirm: true });
  assert.equal(stillShowing(dialog, text), true);
  // Once the select has moved on, it is not the dialog the card was drawn for: no Enter.
  assert.equal(stillShowing(dialog, IDLE), false);
  assert.equal(choiceKeys(dialog, dialog.options[2], IDLE), null);
});

test('an unnumbered list (the trust dialog in 2.1.332) is reached with arrows from the highlight, then Enter', () => {
  const text = screen('trust-fullscreen-2.1.332.txt');
  const dialog = screenDialog(text, NOW);

  assert.equal(dialog.press, 'arrows');
  assert.deepEqual(choiceKeys(dialog, dialog.options.find((o) => o.label === 'Yes, I trust this folder'), text), { keys: ['Down'], confirm: false, then: 'Enter' });
  assert.deepEqual(choiceKeys(dialog, dialog.options.find((o) => o.label === 'No, exit'), text), { keys: [], confirm: false, then: 'Enter' });
  // Enter waits for the highlight to be on the choice.
  assert.equal(highlighted({ label: 'No, exit' }, text), true);
  assert.equal(highlighted({ label: 'Yes, I trust this folder' }, text), false);
  assert.equal(highlighted({ label: 'Yes, I trust this folder' }, text.replace('❯ No, exit', '  No, exit').replace('   Yes, I trust', ' ❯ Yes, I trust')), true);
});

// ── What a permission is about ─────────────────────────────────────────────────────────────

test('a permission card shows the command from claude\'s record, not the end of it the screen still shows', () => {
  const text = screen('perm-bash-safety-captured.txt');
  const s = state({ entries: midTurn, paneText: text });

  assert.equal(s.phase, 'waiting');
  assert.equal(s.status, 'Claude is asking for permission');
  const dialog = dialogFromState(s, text, {}, { entries: midTurn, hook: null, now: NOW });

  assert.equal(dialog.type, 'permission');
  assert.equal(dialog.header, 'Safety check');
  assert.equal(dialog.detail.command, 'rm -rf "$DIR"/');
  assert.equal(dialog.detail.description, 'Clean up');
  assert.equal(dialog.detail.scrolled, false, 'the record is all of it');
  assert.match(dialog.warning, /can't be sure it read this command/);
  assert.deepEqual([dialog.countdown.seconds, dialog.countdown.does], [6, 'block']);
  assert.ok(dialog.options.some((o) => o.action === 'deny' && o.input));
});

test('the PermissionRequest hook names the call exactly, and wins over the transcript', () => {
  const hook = {
    event: 'Notification', notification: 'permission_prompt', at: iso(1000), permission: { tool: 'Edit', input: { file_path: '/w/a.ts', old_string: 'a', new_string: 'b' }, toolUseId: 't9', agent: '' },
  };

  assert.deepEqual(pendingPermission(midTurn, hook, 'Edit'), {
    tool: 'Edit', path: '/w/a.ts', diff: '- a\n+ b', id: 't9', agent: '',
  });
  // Without it, the transcript's unanswered call of the kind the title names.
  assert.equal(pendingPermission(midTurn, null, 'Bash').command, 'rm -rf "$DIR"/');
  // A subagent's prompt has only `Agent` pending in the main transcript: that says who asks.
  const viaAgent = [midTurn[0], { type: 'assistant', timestamp: iso(1), message: { content: [{ type: 'tool_use', id: 'a1', name: 'Agent', input: { description: 'Review the diff' } }] } }];

  assert.deepEqual(pendingPermission(viaAgent, null, 'Bash'), { tool: '', agent: 'Review the diff' });
  assert.equal(dialogStatus({ type: 'permission', detail: { agent: 'Review the diff' } }), 'A subagent (Review the diff) is asking for permission');
});

test('a hook\'s call that is over, or of another kind than the dialog on screen, does not lend its command', () => {
  const hook = { event: 'Notification', notification: 'permission_prompt', at: iso(1000), permission: { tool: 'Bash', input: { command: 'rm -rf old' }, toolUseId: 't0' } };
  const answered = [...midTurn, { type: 'user', timestamp: iso(500), message: { content: [{ type: 'tool_result', tool_use_id: 't0', content: 'ok' }] } }];

  assert.equal(pendingPermission(answered, hook, 'Bash').command, 'rm -rf "$DIR"/', 'the transcript\'s waiting call, not the answered one');
  assert.equal(pendingPermission(midTurn, hook, 'Edit'), null, 'an Edit dialog is not about a Bash call');
  assert.equal(pendingPermission(midTurn, hook, 'Bash').command, 'rm -rf old');
});

test('a plan read off the screen alone (2.1.332 writes ExitPlanMode only once it is answered) shows the plan and takes feedback', () => {
  const text = screen('plan-approval-captured-2.1.332.txt');
  const s = state({ entries: midTurn, paneText: text });

  assert.equal(s.phase, 'waiting');
  const dialog = dialogFromState(s, text, {}, { now: NOW });

  assert.equal(dialog.type, 'plan');
  assert.match(dialog.prompt, /^Dummy plan \(chat UI test\)/);
  assert.deepEqual(dialog.options.filter((o) => o.input).map((o) => o.label), ['Tell Claude what to change']);
  assert.equal(sendRoute(dialog).route, 'feedback');
});

test('permissionDetail: a command, a change, an address, bounded', () => {
  assert.deepEqual(permissionDetail('WebFetch', { url: 'https://example.com', prompt: 'read it' }), { tool: 'WebFetch', url: 'https://example.com', description: 'read it' });
  assert.equal(permissionDetail('Write', { file_path: '/a', content: 'x\ny' }).diff, '+ x\n+ y');
  assert.equal(permissionDetail('Bash', { command: 'x'.repeat(10_000) }).command.length, 6000);
  assert.equal(permissionDetail('mcp__figma__get', { fileKey: 'k' }).command, 'fileKey: k');
});

test('countdowns: the safety check\'s auto-block, in either wording, and a question\'s auto-continue', () => {
  assert.deepEqual(countdownFrom('will automatically block this request in 1:05, to avoid', NOW), {
    seconds: 65, readAt: NOW, does: 'block', text: 'Claude Code blocks this automatically when nobody answers',
  });
  assert.equal(countdownFrom('Claude Code will automatically block this request in about 2 minutes, to avoid', NOW).seconds, 120);
  assert.equal(countdownFrom('auto-continue in 14s · any key to stay', NOW).does, 'continue');
  assert.equal(countdownFrom('nothing here', NOW), null);
});

// ── The phase: dialogs with no Notification, and the ones that outlive it ───────────────────

test('a dialog with no Notification behind it is waiting, not Ready', () => {
  for (const [name, status] of [
    ['trust-fullscreen-2.1.332.txt', 'Claude is asking whether to trust this folder'],
    ['login-method-fullscreen-2.1.332.txt', 'Claude is asking how to sign in'],
    ['rate-limit-options.txt', 'Claude hit a usage limit and is asking what to do'],
    ['mcp-new-server-fullscreen.txt', 'Claude is asking about a new MCP server'],
    ['rewind-restore-choice.txt', 'Rewind is open'],
    ['permissions-fullscreen-2.1.332.txt', 'Claude is showing a picker the chat cannot draw'],
  ]) {
    const s = state({ paneText: screen(name) });

    assert.deepEqual([s.phase, s.status], ['waiting', status], name);
  }
});

test('a permission prompt stays drawn after something else writes, while it is on the screen', () => {
  const text = screen('perm-bash-default-mode-fullscreen.txt');
  const hook = { event: 'Notification', notification: 'permission_prompt', message: 'Claude needs your permission', at: iso(20_000) };
  // A parallel tool finished and a subagent wrote, after the Notification: it used to be "spent".
  const later = [...midTurn, { type: 'user', timestamp: iso(5000), message: { content: [{ type: 'tool_result', tool_use_id: 'other', content: 'ok' }] } }];

  assert.equal(state({ entries: later, hook, paneText: text }).phase, 'waiting');
  // Off the screen and spent: the turn moved on.
  assert.equal(state({ entries: later, hook, paneText: screen('working-spinner.txt') }).phase, 'working');
});

test('news sent as a Notification is a notice, not "waiting for you"', () => {
  const hook = { event: 'Notification', notification: 'quota_auto_resume_fired', message: 'Usage limit reset — Claude is continuing your task', at: iso(1000) };
  const s = state({ entries: midTurn, hook, paneText: screen('working-spinner.txt') });

  assert.equal(s.phase, 'working');
  assert.equal(s.notice.message, 'Usage limit reset — Claude is continuing your task');
});

test('a survey under claude\'s spinner: the spinner is not its question, and a press finds it on screen', () => {
  // Seen live, 2026-11-27: "✻ Waiting for 2 background agents to finish" over the survey, and every press refused
  // with "That question is not what the terminal shows right now", since the check read numbered `1.` rows only.
  const plain = screen('survey-session.txt');
  const busy = (glyph) => plain.replace(/^(\s*)● How is Claude/m, `${ glyph } Waiting for 2 background agents to finish\n$1● How is Claude`);
  const card = screenDialog(busy('✻'), NOW);

  assert.equal(card.type, 'survey');
  assert.equal(card.prompt, 'How is Claude doing this session? (optional)');
  assert.equal(surveyOnScreen(card, busy('✻')), true);
  assert.equal(surveyOnScreen(card, busy('✶')), true, 'the spinner turning under it is the same survey');
  assert.equal(surveyOnScreen(card, plain), true, 'and so is the spinner gone');
  assert.equal(surveyOnScreen(card, IDLE), false, 'answered or dismissed: gone');
  assert.equal(surveyOnScreen({ ...card, options: card.options.slice(1) }, plain), false, 'another row is another question');
});

test('a survey above a listening composer is drawn but keeps the conversation Ready', () => {
  const text = screen('survey-session.txt');
  const s = state({ paneText: text });

  assert.deepEqual([s.phase, s.screen], ['idle', 'survey']);
  assert.equal(dialogFromState(s, text, {}, { now: NOW }).dismissKey, '0');
});

test('compacting, an API retry and an automatic resume are said, not "Ready" or a bare "Working"', () => {
  // A compaction in a turn (auto-compaction) is read off the screen; one after a finished turn is
  // the PreCompact hook's to say (below), not the screen's.
  assert.deepEqual([state({ entries: midTurn, paneText: screen('compacting.txt') }).phase, state({ entries: midTurn, paneText: screen('compacting.txt') }).status], ['working', 'Compacting the conversation…']);
  assert.equal(state({ hook: { event: 'PreCompact', at: iso(1000) } }).phase, 'working');
  assert.match(state({ entries: midTurn, paneText: screen('api-retry.txt') }).status, /Overloaded, retrying \(3\/10\) in 18s$/);
  const limited = [closed[0], {
    type: 'assistant', isApiErrorMessage: true, error: 'rate_limit', timestamp: iso(70_000), message: { model: '<synthetic>', stop_reason: 'stop_sequence', content: [{ type: 'text', text: 'You\'ve hit your session limit · resets 7:20pm (UTC)' }] },
  }];
  const s = state({ entries: limited, paneText: screen('usage-limit-auto-continue.txt') });

  assert.equal(s.phase, 'idle');
  assert.equal(s.status, 'Usage limit · continuing automatically at 7:20pm');
  assert.deepEqual(s.limit, {
    message: 'You\'ve hit your session limit · resets 7:20pm (UTC)', resetsAt: '7:20pm (UTC)', resumeAt: '7:20pm', auto: true,
  });
  // Cancelled with Escape: the screen no longer says it will continue, and neither does the chat,
  // though the transcript's "continuing automatically" line is still there.
  const informed = [...limited, { type: 'system', subtype: 'informational', timestamp: iso(69_000), content: 'Usage limit reached · continuing automatically at 7:20pm · esc to cancel' }];
  const cancelled = state({ entries: informed, paneText: IDLE });

  assert.deepEqual([cancelled.limit.auto, cancelled.status], [false, 'Usage limit · resets 7:20pm (UTC)']);
  assert.equal(state({ entries: informed, paneText: '' }).limit.auto, true, 'no screen read: the transcript is all there is');
});

test('a synthetic line that is not an API error is not drawn as one', async() => {
  const { parseClaudeTranscript } = await import('../chat-transcript.mjs');
  const line = (over) => JSON.stringify({
    type: 'assistant', uuid: 'x', timestamp: iso(1), message: { model: '<synthetic>', stop_reason: 'stop_sequence', content: [{ type: 'text', text: 'No response requested.' }] }, ...over,
  });

  assert.deepEqual(parseClaudeTranscript([line({})]), []);
  // An API error is an error by its flag, not by its model: a rename of the flag fails here.
  assert.equal(parseClaudeTranscript([line({ isApiErrorMessage: true, message: { model: '<synthetic>', content: [{ type: 'text', text: 'API Error: 500' }] } })])[0].tone, 'error');
});

test('"Compacting" and a retry are read off the status lines, not from a reply that quotes them', () => {
  const R = '─'.repeat(40);
  const quoted = ['● It printed "✻ Compacting conversation…" and', '  ⎿  API Error (Overloaded) · will retry in 18s · attempt 3/10', '', 'and more', 'and more', 'and more', 'and more', 'and more', 'and more', 'and more', '✻ Worked for 3s · done 6:19 PM', R, '❯ ', R, '  ⏵⏵ bypass permissions on'].join('\n');
  const s = state({ paneText: quoted });

  assert.deepEqual([s.phase, s.compacting, s.retry], ['idle', false, null]);
  assert.equal(state({ entries: midTurn, paneText: `● A reply\n✻ Compacting conversation… (12s)\n\n${ R }\n❯ \n${ R }\n  ⏵⏵ bypass permissions on` }).compacting, true);
});

test('a finished turn whose reply quotes the spinner is not "Compacting"; a turn still open is', () => {
  const text = screen('reply-quoting-compacting.txt');
  const s = state({ paneText: text, hook: { event: 'Stop', at: iso(70_000) } });

  assert.deepEqual([s.phase, s.compacting, s.status], ['idle', false, 'Ready']);
  // The same line while a turn runs is the compaction it says, and the PreCompact hook says so whenever.
  assert.equal(state({ entries: midTurn, paneText: text }).status, 'Compacting the conversation…');
  assert.equal(state({ paneText: text, hook: { event: 'PreCompact', at: iso(1000) } }).compacting, true);
});

test('claude\'s screen readers do not run on another CLI\'s pane: an agy reply quoting the survey is not one to dismiss', () => {
  const agy = fs.readFileSync(path.join(here, 'fixtures/agy/screens/reply-quoting-claude-survey.txt'), 'utf8').split('\n').filter((l) => !l.startsWith('# ')).join('\n');

  // Read as claude's, it is the survey, and a send would press "0" into agy's prompt.
  assert.equal(sendRoute(dialogFromState(state({ paneText: agy }), agy, {}, { now: NOW })).route, 'dismiss');
  // Read as the pane's own CLI's, it is nothing of claude's at all.
  assert.equal(dialogFromState(state({ paneText: agy, cli: 'agy' }), agy, {}, { now: NOW, cli: 'agy' }), null);
  assert.deepEqual([state({ paneText: agy, cli: 'agy' }).screen, sendRoute(null).route], ['', 'send']);
  assert.equal(state({ paneText: screen('trust-fullscreen-2.1.332.txt'), cli: 'agy' }).phase, 'idle', 'claude\'s trust dialog is not looked for on an agy pane');
});

test('a single multi-select read off the screen submits; its button says so', () => {
  const ask = dialogFromState({ phase: 'waiting' }, screen('ask-multi-ticked-captured-2.1.332.txt'), {}, { now: NOW });

  assert.equal(ask.press, 'toggle');
  assert.equal(ask.next, 'Submit');
});

test('PermissionRequest and Elicitation hooks are asks; StopFailure ends a turn', () => {
  assert.equal(state({ entries: midTurn, hook: { event: 'PermissionRequest', at: iso(1000), permission: { tool: 'Bash', input: {} } }, paneText: '' }).status, 'Claude is asking for permission');
  assert.match(state({ entries: midTurn, hook: { event: 'Elicitation', server: 'figma', at: iso(1000) }, paneText: '' }).status, /MCP server figma is asking for input/);
  assert.equal(state({ entries: midTurn, hook: { event: 'StopFailure', error: 'rate_limit', at: iso(1000) }, paneText: '' }).phase, 'idle');
});

// ── The question dialog ────────────────────────────────────────────────────────────────────

const Q = {
  id: 'toolu_q',
  questions: [{
    question: 'Which approach should the fix take?', header: 'Approach', options: [{ label: 'Patch the parser (Recommended)', description: 'Smallest change' }, { label: 'Rewrite the reader' }, { label: 'Leave it' }],
  }],
};

test('a question offers its own words as an answer ("Other"), and the auto-continue countdown', () => {
  const dialog = questionDialog(Q, screen('ask-afk-countdown-fullscreen.txt'), {}, NOW);

  assert.deepEqual(dialog.options.map((o) => o.label), ['Patch the parser (Recommended)', 'Rewrite the reader', 'Leave it', 'Other…']);
  assert.deepEqual(dialog.options[3], {
    key: '4', label: 'Other…', selected: false, input: true, action: 'other',
  });
  assert.equal(dialog.otherKey, '4');
  assert.equal(dialog.countdown.seconds, 14);
});

test('a preview question shows each answer\'s preview, and has no Other row to mis-key', () => {
  const preview = { id: 'p', questions: [{ question: 'Layout?', options: [{ label: 'Stacked', preview: '[a]\n[b]' }, { label: 'Side by side', preview: '[a][b]' }] }] };
  const dialog = questionDialog(preview, '', {}, NOW);

  assert.equal(dialog.press, 'move');
  assert.deepEqual(dialog.options.map((o) => o.preview), ['[a]\n[b]', '[a][b]']);
});

test('the review screen as 2.1.332 draws it: no "Ready to submit", and the unanswered warning', () => {
  const text = screen('ask-review-fullscreen-2.1.332.txt');
  const ask = paneAsk(text, NOW);

  assert.equal(ask.review, true);
  assert.deepEqual(ask.answers[0], { question: 'Which approach should the fix take?', answer: 'Patch the parser (Recommended)' });
  assert.equal(paneAsk(text.replace('Review your answers', 'Review your answers\n Some questions are unanswered'), NOW).unanswered, true);
  assert.deepEqual(questionStep({ questions: [Q.questions[0], Q.questions[0]] }, text), { index: 2, review: true, seen: true });
});

test('the second of two questions is the one shown, though the prompt above it names both (live, 2.1.332)', () => {
  const two = {
    id: 't2',
    questions: [
      { question: 'Pick a size', header: 'Size', options: [{ label: 'Small' }, { label: 'Large' }] },
      { question: 'Pick a shape', header: 'Shape', options: [{ label: 'Circle' }, { label: 'Square' }] },
    ],
  };
  const text = screen('ask-two-second-captured-2.1.332.txt');

  assert.match(text, /"Pick a size"/, 'the asking prompt is on screen above the dialog');
  assert.deepEqual(questionStep(two, text), { index: 1, review: false, seen: true });
  assert.equal(questionDialog(two, text, {}, NOW).prompt, 'Pick a shape');
  // And its review, with the answers the screen shows when they were chosen somewhere else.
  const review = questionDialog(two, screen('ask-review-captured-2.1.332.txt'), {}, NOW);

  assert.equal(review.kind, 'review');
  assert.deepEqual(review.answers, [{ question: 'Pick a size', answer: 'Large' }, { question: 'Pick a shape', answer: 'Square' }]);
});

test('a multi-select\'s free-text row is not an answer, with or without its box', () => {
  assert.deepEqual(paneAsk(screen('ask-multi-tab2-fullscreen.txt'), NOW).options.map((o) => o.label), ['Chat', 'Focus bar']);
  assert.equal(paneAsk(screen('ask-multi-tab2-fullscreen.txt'), NOW).otherKey, '3');
});

// ── The screen, read ───────────────────────────────────────────────────────────────────────

test('the composer is the row under a rule, never a dialog\'s numbered row under one', () => {
  assert.ok(composerAt(screenLines(IDLE)) >= 0);
  assert.equal(composerAt(screenLines(screen('ask-multi-tab2-fullscreen.txt'))), -1);
  assert.equal(composerAt(screenLines('────────\n❯ 4. Chat about this')), -1);
  assert.ok(composerAt(screenLines('════════════\n> \n════════════')) >= 0, 'double-line rule composer');
  assert.ok(composerAt(screenLines('╭──────────╮\n│ > hello  │\n╰──────────╯')) >= 0, 'corner-bordered composer');
});

test('the fullscreen margin does not join a plan\'s own numbered list to its choices', () => {
  const list = optionRows(screenLines(screen('plan-approval-fullscreen.txt')));

  assert.deepEqual(list.rows.map((r) => r.key), ['1', '2', '3', '4', '5']);
  assert.match(list.rows[0].label, /^Yes, clear context/);
});

test('a preview drawn beside the options is not part of any option\'s label: no chip wider than a phone', () => {
  const read = optionRows([
    '❯ 1. Cards on desktop too ┌──────────────┐',
    '     Use cards  │ preview      │',
    '  2. Keep desktop rows   ├──── x ──────┤',
    '                        └──────────────┘',
  ]);

  assert.deepEqual(read.rows.map((r) => [r.label, r.description]), [['Cards on desktop too', 'Use cards'], ['Keep desktop rows', '']]);
});
