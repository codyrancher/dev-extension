// Claude Code's update line and the restart from the chat (chat-restart.mjs, chat-dialog.mjs): what the screen is read
// as, what the line says and offers in each state, what a restart would drop, and that a restart asked for "when done"
// never runs while a turn is open.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { paneNotices, composerDraft } from '../chat-dialog.mjs';
import {
  RESTART_WORDS, RESTART_LABELS, RESTART_NONE, RESTART_BACK_MS, RESTART_SETTLE_MS,
  inTurn, latchUpdate, restartDrops, restartQuestion, restartMayRun, restartAdvance, restartLook, updateLine, restartFailure,
} from '../chat-restart.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const read = (rel) => fs.readFileSync(path.join(PKG, rel), 'utf8');
const screen = (name) => read(`tests/fixtures/claude/screens/${ name }`);

const RULE = '─'.repeat(80);
/** A classic idle screen: what is above, the hint row, the composer with `typed` in it, and the footer. */
const idle = ({ above = ['● Done.'], hint = '  new task? /clear to save 12k tokens', typed = '' } = {}) => [
  ...above, '', '✻ Worked for 23s · done 6:19 PM', hint, RULE, `❯ ${ typed }`, RULE, '', '  ⏵⏵ bypass permissions on (shift+tab to cycle)',
].join('\n');

/* ── The screen ─────────────────────────────────────────────────────────────────────────────────── */

test('the captured update line reads as installed, and the failed one as failed', () => {
  assert.equal(paneNotices(screen('idle-classic-captured.txt')).update, 'installed');
  assert.equal(paneNotices(screen('auto-update-failed.txt')).update, 'failed');
});

test('every way 2.1.337 words the update line reads as installed', () => {
  for (const tail of ['✔ Update installed · /restart to apply', '✔ Update installed · Restart to update', '✓ Update installed via npm · restart to apply', '✔ Update installed · type /restart']) {
    assert.equal(paneNotices(idle({ hint: `  new task? /clear to save 12k tokens · ${ tail }` })).update, 'installed', tail);
  }
  // In the footer under the composer, where the fullscreen layout draws it.
  assert.equal(paneNotices(`● Done.\n${ RULE }\n❯ \n${ RULE }\n  ⏵⏵ bypass permissions on · ✔ Update installed · /restart to apply`).update, 'installed');
});

test('every failure the updater draws reads as failed', () => {
  for (const tail of ['✗ Auto-update failed · Run claude doctor', 'Auto-update failed: no write permission to npm prefix · Run claude doctor', "Couldn't update or restore /home/x/.local/bin/claude — a copy is at:"]) {
    assert.equal(paneNotices(idle({ hint: `  ${ tail }` })).update, 'failed', tail);
  }
});

test('the words quoted in a reply above the composer are text, not the update line', () => {
  const quoted = idle({ above: ['● The CLI said "Update installed · /restart to apply" an hour ago.', '  Nothing else changed.', '', '  Tests pass.'] });

  assert.equal(paneNotices(quoted).update, '');
  assert.equal(paneNotices(idle({ above: ['● The updater printed "Auto-update failed · Run claude doctor" in CI.', '', 'More.', 'And more.'] })).update, '');
  assert.equal(paneNotices(idle()).update, '');
});

test('the pane\'s own composer: what is typed counts, the CLI\'s hints and an empty box do not', () => {
  assert.equal(composerDraft(idle()), '');
  assert.equal(composerDraft(idle({ typed: 'half a thought' })), 'half a thought');
  assert.equal(composerDraft(idle({ typed: 'Try "fix the lint errors"' })), '');
  assert.equal(composerDraft(idle({ typed: 'Press up to edit queued messages' })), '');
  assert.equal(composerDraft([RULE, '❯ first line', '  second line', RULE].join('\n')), 'first line\n  second line');
  // A dialog has the keyboard: no composer, nothing typed in it.
  assert.equal(composerDraft(screen('trust-folder-fullscreen.txt')), '');
});

/* ── The line, state by state ───────────────────────────────────────────────────────────────────── */

const line = (over = {}) => updateLine({
  update: 'installed', step: '', error: '', phase: 'idle', canRestart: true, ...over,
});

test('idle: the update, in the info tone, with Restart Claude', () => {
  assert.deepEqual(line(), {
    tone: 'info', icon: 'icon-info-circle', spin: false, text: 'Claude Code updated. Restart to use the new version.', action: 'now', label: 'Restart Claude',
  });
});

test('in a turn, or one waiting on an answer: Restart when done, never Restart now', () => {
  for (const phase of ['working', 'question', 'waiting']) {
    const l = line({ phase });

    assert.equal(l.action, 'whenDone', phase);
    assert.equal(l.label, 'Restart when done', phase);
    assert.equal(l.text, RESTART_WORDS.installed);
  }
  assert.equal(line({ phase: 'login' }).action, 'now', 'a sign-in screen is not a turn');
});

test('queued, restarting, failed: their words and actions', () => {
  assert.deepEqual(line({ step: 'queued', phase: 'working' }), {
    tone: 'info', icon: 'icon-info-circle', spin: false, text: 'Claude restarts on the new version when it\'s done.', action: 'cancel', label: 'Cancel',
  });
  assert.deepEqual(line({ step: 'restarting', update: '' }), {
    tone: 'info', icon: 'icon-spinner', spin: true, text: 'Restarting Claude…', action: '', label: '',
  });
  assert.deepEqual(line({ step: 'failed', error: 'Claude didn\'t restart: dev-api answered 503.' }), {
    tone: 'attention', icon: 'icon-warning', spin: false, text: 'Claude didn\'t restart: dev-api answered 503.', action: 'again', label: 'Try again',
  });
  assert.equal(line({ step: 'failed', error: '' }).text, 'Claude didn\'t restart.');
});

test('a failed update: the warning tone and no Restart', () => {
  assert.deepEqual(line({ update: 'failed' }), {
    tone: 'attention', icon: 'icon-warning', spin: false, text: 'Claude Code couldn\'t update itself. It keeps running this version.', action: '', label: '',
  });
  assert.equal(line({ update: 'failed', phase: 'working' }).action, '');
});

test('a pane the chat cannot rest and start says when the update applies and offers nothing', () => {
  assert.deepEqual(line({ canRestart: false }), {
    tone: 'info', icon: 'icon-info-circle', spin: false, text: 'Claude Code updated. It runs the new version the next time it starts.', action: '', label: '',
  });
  assert.equal(line({ update: '' }), null);
  assert.deepEqual(Object.keys(RESTART_LABELS).sort(), ['again', 'cancel', 'now', 'whenDone']);
});

test('a failed call becomes one sentence', () => {
  assert.equal(restartFailure('dev-api answered 503.'), 'Claude didn\'t restart: dev-api answered 503.');
  assert.equal(restartFailure(''), 'Claude didn\'t restart.');
  assert.ok(restartFailure('x'.repeat(500)).length < 240);
});

/* ── What the line keeps ───────────────────────────────────────────────────────────────────────── */

test('a dialog over the composer keeps the line; a composer without it, or no pane, takes it away', () => {
  assert.equal(latchUpdate('', { update: 'installed', composer: true, phase: 'idle' }), 'installed');
  assert.equal(latchUpdate('installed', { update: '', composer: false, phase: 'question' }), 'installed');
  assert.equal(latchUpdate('installed', { update: '', composer: true, phase: 'idle' }), '');
  assert.equal(latchUpdate('installed', { update: '', composer: false, phase: 'absent' }), '');
  assert.equal(latchUpdate('installed', { update: 'installed', composer: false, phase: 'gone' }), '');
  assert.equal(latchUpdate('', { update: 'failed', composer: true, phase: 'working' }), 'failed');
});

/* ── What a restart would drop, and the question ──────────────────────────────────────────────── */

test('nothing held: no question', () => {
  assert.deepEqual(restartDrops({}), []);
  assert.equal(restartQuestion([]), null);
  assert.deepEqual(restartDrops({ draft: '   ' }), []);
});

test('queued messages, running tasks and a typed box are each said', () => {
  assert.deepEqual(restartDrops({ queued: 1 }), ['a message that hasn\'t reached Claude yet']);
  assert.deepEqual(restartDrops({ queued: 1, pending: 1 }), ['2 messages that haven\'t reached Claude yet']);
  assert.deepEqual(restartDrops({ tasks: 1 }), ['a background task that is still running']);
  assert.deepEqual(restartDrops({ tasks: 3, draft: 'x' }), ['3 background tasks that are still running', 'the text typed in the terminal\'s message box']);
  assert.deepEqual(restartQuestion(restartDrops({ queued: 1, tasks: 2, draft: 'x' })), {
    title:        'Restart Claude now?',
    message:      'Restarting now drops a message that hasn\'t reached Claude yet, 2 background tasks that are still running and the text typed in the terminal\'s message box. The conversation itself is kept.',
    confirmLabel: 'Restart now',
    cancelLabel:  'Not now',
    danger:       true,
  });
});

/* ── Queued until done ──────────────────────────────────────────────────────────────────────────── */

test('a restart for when done may run only idle, with no dialog, nothing held, and settled', () => {
  const ok = { phase: 'idle', dialog: false, drops: [], quietFor: RESTART_SETTLE_MS };

  assert.equal(restartMayRun(ok), true);
  for (const phase of ['working', 'question', 'waiting', 'login', 'absent', 'gone', '']) {
    assert.equal(restartMayRun({ ...ok, phase }), false, phase);
  }
  assert.equal(restartMayRun({ ...ok, dialog: true }), false);
  assert.equal(restartMayRun({ ...ok, drops: ['a message that hasn\'t reached Claude yet'] }), false);
  assert.equal(restartMayRun({ ...ok, quietFor: RESTART_SETTLE_MS - 1 }), false);
  assert.ok(['working', 'question', 'waiting'].every(inTurn) && !inTurn('idle') && !inTurn('login'));
});

/** Run a conversation through restartLook as chat-conversation.ts does, one look a second; the looks a restart ran at. */
function drive(frames, { start = { ...RESTART_NONE, step: 'queued' } } = {}) {
  let held = { updateSeen: 'installed', restart: start, quietSince: 0 };
  const ran = [];

  frames.forEach((f, i) => {
    const look = restartLook(held, {
      update: 'installed', composer: true, dialog: false, drops: [], readAt: i * 1000, now: i * 1000, ...f,
    });

    held = { updateSeen: look.updateSeen, restart: look.restart, quietSince: look.quietSince };
    if (look.run) {
      ran.push({ at: i, phase: f.phase });
      held.restart = { ...RESTART_NONE, step: 'restarting', at: i * 1000 };
    }
  });

  return { ran, held };
}

test('queued until done: never while a turn is open, and not in the moment before a queued message goes', () => {
  const working = { phase: 'working' };
  const idleNow = { phase: 'idle' };
  // A turn, a moment idle with a message the CLI is about to send, its turn, then a settled idle.
  const frames = [working, working, working, { phase: 'idle', drops: ['a message that hasn\'t reached Claude yet'] }, working, working,
    idleNow, idleNow, idleNow, idleNow, idleNow];
  const { ran } = drive(frames);

  assert.equal(ran.length, 1);
  assert.equal(ran[0].phase, 'idle');
  // Idle from frame 6; quiet for RESTART_SETTLE_MS at frame 9, and not a look before.
  assert.equal(ran[0].at, 6 + RESTART_SETTLE_MS / 1000);
  // Every look, with the run forced off, while a turn is open: none would run.
  for (const phase of ['working', 'question', 'waiting']) {
    assert.equal(drive(Array(10).fill({ phase })).ran.length, 0, phase);
  }
});

test('queued until done: a question, a dialog or a running background task keeps it waiting', () => {
  const settled = Array(6).fill({ phase: 'idle' });

  assert.equal(drive([{ phase: 'question' }, { phase: 'waiting' }, ...Array(6).fill({ phase: 'question' })]).ran.length, 0);
  assert.equal(drive(Array(8).fill({ phase: 'idle', dialog: true })).ran.length, 0);
  assert.equal(drive(Array(8).fill({ phase: 'idle', drops: ['a background task that is still running'] })).ran.length, 0);
  // Brief idles between turns never add up: the clock starts again each time.
  assert.equal(drive([{ phase: 'idle' }, { phase: 'idle' }, { phase: 'working' }, { phase: 'idle' }, { phase: 'idle' }, { phase: 'working' }]).ran.length, 0);
  assert.equal(drive(settled).ran.length, 1);
});

test('queued until done: a pane that stops by itself drops it', () => {
  const { ran, held } = drive([{ phase: 'working' }, { phase: 'absent', composer: false, update: '' }]);

  assert.equal(ran.length, 0);
  assert.equal(held.restart.step, '');
  assert.equal(held.updateSeen, '');
});

test('restarting: over only when a read after ready shows the pane running; failed after two minutes', () => {
  const at = 10_000;
  const going = { ...RESTART_NONE, step: 'restarting', at };

  assert.equal(restartAdvance(going, { phase: 'absent', update: '', readAt: at + 5000, now: at + 5000 }).step, 'restarting');
  // Ready said, but no read since: still restarting, whatever the screen held before.
  const ready = { ...going, readyAt: at + 8000 };

  assert.equal(restartAdvance(ready, { phase: 'idle', update: 'installed', readAt: at + 7000, now: at + 8100 }).step, 'restarting');
  assert.deepEqual(restartAdvance(ready, { phase: 'idle', update: '', readAt: at + 9000, now: at + 9000 }), RESTART_NONE);
  assert.equal(restartAdvance(ready, { phase: 'gone', update: '', readAt: at + 9000, now: at + 9000 }).step, 'restarting');
  assert.deepEqual(restartAdvance(going, { phase: 'absent', update: '', readAt: 0, now: at + RESTART_BACK_MS + 1 }), {
    step: 'failed', at: at + RESTART_BACK_MS + 1, readyAt: 0, error: 'Claude didn\'t come back within two minutes. Open the terminal to see why.',
  });
});

test('back on the new version clears the line; a failure clears once the pane runs with nothing to restart for', () => {
  const at = 1000;
  const ready = { ...RESTART_NONE, step: 'restarting', at, readyAt: at + 4000 };
  const look = restartLook({ updateSeen: '', restart: ready, quietSince: 0 }, {
    update: '', composer: true, phase: 'idle', dialog: false, drops: [], readAt: at + 5000, now: at + 5000,
  });

  assert.equal(updateLine({ update: look.updateSeen, ...look.restart, phase: 'idle', canRestart: true }), null);
  const failed = { ...RESTART_NONE, step: 'failed', error: 'x' };

  assert.equal(restartAdvance(failed, { phase: 'idle', update: 'installed', readAt: 1, now: 1 }).step, 'failed');
  assert.equal(restartAdvance(failed, { phase: 'idle', update: '', readAt: 1, now: 1 }).step, '');
});

/* ── The wiring ─────────────────────────────────────────────────────────────────────────────────── */

test('the conversation restarts by rest and start, and never in a turn', () => {
  const conv = read('chat-conversation.ts');
  const body = conv.slice(conv.indexOf('  async function restartNow('), conv.indexOf('  /** Restart once the turn'));

  assert.match(body, /if \(inTurn\(state\.value\.phase\)\) \{\n\s+restart\.value = \{ \.\.\.RESTART_NONE, step: 'queued' \};\n\n\s+return;/);
  assert.match(body, /await restConversation\(id\);\n\s+await startConversationPane\(id\);\n\s+await conversationReady\(id\);/);
  assert.doesNotMatch(body, /\/restart|typeIntoConversation|sendToPane/, 'not the CLI\'s /restart typed into the pane');
  assert.match(conv, /const canRestart = computed\(\(\) => inAgentPod\.value && cli\.value === 'claude'\);/);
});

test('the chat draws the line with its one action, and asks before dropping anything', () => {
  const pane = read('components/ChatPane.vue');

  assert.match(pane, /v-if="updateNotice"\n\s+gutter="transcript"\n\s+:pad="msgGap"[\s\S]{0,300}:edge-tone="updateNotice\.tone"\n\s+role="status"\n\s+data-testid="chat-update-line"/, 'a turn\'s gap at the transcript\'s inset');
  assert.match(pane, /size="small"\n\s+reach\n\s+:data-testid="`chat-update-\$\{ updateNotice\.action \}`"\n\s+@click="pressRestart\(updateNotice\.action\)"/, 'a small face with a finger\'s target');
  assert.match(pane, /const question = restartQuestion\(this\.restartWouldDrop\);\n\n\s+if \(question && !\(await this\.askQuestion\(question\)\)\) \{\n\s+return;\n\s+\}\n\s+await this\.restartNow\(\);/);
  assert.doesNotMatch(pane, /return s\.update \|\|/, 'the update is not the status line\'s sentence any more');
});
