// The send script never presses Enter into a dialog, run for real against the screens both CLIs
// draw (a stub tmux shows a fixture), and the seed's side of what the chat reads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { paneSendScript, paneReadyScript } from '../pane-send.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const claudeScreen = (name) => path.join(here, 'fixtures/claude/screens', name);

/** An agy question as a live pane drew it (the agy audit's fixture, sanitized): no composer, `> 1.` rows. */
const AGY_QUESTION = [
  '? Which comment would you like the screenshot added to?',
  '',
  'Question',
  '─────────────────────────────────────────────────────────────────────',
  '',
  'Question 1/1: Which comment would you like the screenshot added to?',
  '',
  '> 1. (Recommended) The pending reply on RcButtonSplit.vue',
  '  2. The pending reply on RcButton.stories.ts',
  '  3. Write-in...',
  '',
  '  ↑/↓ Navigate · enter Select · esc Skip',
  'esc to cancel                                         auto · Gemini · medium',
].join('\n');
const AGY_IDLE = [
  '─────────────────────────────────────────────────────────────────────',
  '> ',
  '─────────────────────────────────────────────────────────────────────',
  '? for shortcuts                                       auto · Gemini · medium',
].join('\n');

/**
 * The send script over a stub tmux: `capture-pane` prints `screen` (then `after` once Enter or a
 * paste has happened, when given), every other call is logged. Answers the script's last word and
 * the tmux calls it made.
 */
function send(screenText, { after = null, force = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-send-guard-'));

  try {
    fs.writeFileSync(path.join(dir, 'screen'), screenText);
    if (after !== null) {
      fs.writeFileSync(path.join(dir, 'after'), after);
    }
    fs.writeFileSync(path.join(dir, 'text'), 'Hello there');
    fs.writeFileSync(path.join(dir, 'frag'), 'Hello there');
    fs.writeFileSync(path.join(dir, 'tmux'), [
      '#!/bin/sh',
      `D=${ dir }`,
      'echo "$*" >> "$D/log"',
      'case "$1" in',
      '  capture-pane) if [ -f "$D/pasted" ] && [ -f "$D/after" ]; then cat "$D/after"; else cat "$D/screen"; fi ;;',
      '  paste-buffer) : > "$D/pasted" ;;',
      'esac',
      'exit 0',
    ].join('\n'), { mode: 0o755 });
    const script = paneSendScript({
      pane: 'P', file: path.join(dir, 'text'), frag: path.join(dir, 'frag'), events: '', as: `${ dir }/`, force,
    }).join('\n');
    const run = spawnSync('/bin/sh', ['-c', script], { encoding: 'utf8' });
    const log = fs.existsSync(path.join(dir, 'log')) ? fs.readFileSync(path.join(dir, 'log'), 'utf8').trim().split('\n') : [];

    return { said: run.stdout.trim().split('\n').pop(), log };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('nothing is pasted, and no Enter pressed, into a claude dialog: the send answers DIALOG', () => {
  for (const name of ['perm-bash-safety-captured.txt', 'perm-bash-default-mode-fullscreen.txt', 'perm-edit-fullscreen.txt', 'trust-fullscreen-2.1.332.txt', 'trust-folder-fullscreen.txt',
    'login-method-fullscreen-2.1.332.txt', 'rate-limit-options.txt', 'mcp-new-server-fullscreen.txt', 'ask-single-fullscreen.txt', 'ask-review-fullscreen-2.1.332.txt', 'plan-approval-fullscreen.txt',
    'model-picker-fullscreen-2.1.332.txt', 'rewind-restore-choice.txt', 'plan-approval-captured-2.1.332.txt', 'perm-bash-manual-captured-2.1.332.txt', 'ask-two-second-captured-2.1.332.txt']) {
    const { said, log } = send(fs.readFileSync(claudeScreen(name), 'utf8'));

    assert.equal(said, 'DIALOG', name);
    assert.ok(!log.some((l) => /^(paste-buffer|send-keys)/.test(l)), `${ name }: ${ log.join(' | ') }`);
  }
});

test('nor into an agy question, whose rows are `> 1.` with its composer gone', () => {
  const { said, log } = send(AGY_QUESTION);

  assert.equal(said, 'DIALOG');
  assert.ok(!log.some((l) => /^(paste-buffer|send-keys)/.test(l)));
});

test('nor into an agy question with the prompt that asked it still on screen above, under a rule of its own', () => {
  // A live pane's question (2026-11-26) with its prompt's echo above it, as a 50-row pane shows it:
  // the echo's rule and `>` row read as the composer, and the send picked "(Recommended)".
  const { said, log } = send(fs.readFileSync(path.join(here, 'fixtures/agy/question-under-echo.txt'), 'utf8'));

  assert.equal(said, 'DIALOG');
  assert.ok(!log.some((l) => /^(paste-buffer|send-keys)/.test(l)), log.join(' | '));
});

test('agy\'s own captures: a question under its prompt\'s echo is a dialog; its idle screens are typed into', () => {
  const agy = (name) => fs.readFileSync(path.join(here, 'fixtures/agy/screens', name), 'utf8').split('\n').filter((l) => !l.startsWith('# ')).join('\n');

  // The real stuck pane (121x18) and the same at 200x50 (derived, as the agy implementer labels it).
  for (const name of ['question-echoed-prompt-121x18.txt', 'question-echoed-prompt-200x50.txt', 'question-dialog.txt']) {
    assert.equal(send(agy(name)).said, 'DIALOG', name);
  }
  for (const name of ['idle-after-turn.txt', 'background-task-running.txt', 'subagent-running-footer.txt', 'idle-banner-announcement-placeholder.txt']) {
    assert.ok(send(agy(name)).log.some((l) => l.startsWith('paste-buffer')), name);
  }
});

test('SENT is a prompt recorded after the paste, not a Stop landing beside an older prompt', () => {
  // A question talked over: its reply ends (Stop) while the message is typed, and the box does not
  // take the Enter. The log's last lines still held the turn's UserPromptSubmit from before.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-false-sent-'));
  const R = '─'.repeat(60);

  try {
    fs.writeFileSync(path.join(dir, 'screen'), ['● What would you like to clarify?', R, '❯ which one is friendliest?', R, '  ⏵⏵ manual mode on'].join('\n'));
    fs.writeFileSync(path.join(dir, 'events'), '{"event":"UserPromptSubmit"}\n{"event":"Notification","notification":"permission_prompt"}\n');
    fs.writeFileSync(path.join(dir, 'text'), 'which one is friendliest?');
    fs.writeFileSync(path.join(dir, 'frag'), 'which one is friendliest?');
    fs.writeFileSync(path.join(dir, 'tmux'), ['#!/bin/sh', `D=${ dir }`, 'case "$1" in', '  capture-pane) cat "$D/screen" ;;',
      '  send-keys) [ -f "$D/stopped" ] || { echo \'{"event":"Stop"}\' >> "$D/events"; : > "$D/stopped"; } ;;', 'esac', 'exit 0'].join('\n'), { mode: 0o755 });
    const script = paneSendScript({
      pane: 'P', file: path.join(dir, 'text'), frag: path.join(dir, 'frag'), events: path.join(dir, 'events'), as: `${ dir }/`,
    }).join('\n');

    assert.equal(spawnSync('/bin/sh', ['-c', script], { encoding: 'utf8' }).stdout.trim(), 'STUCK');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a screen with a composer is typed into as before, both CLIs, a survey above it included', () => {
  for (const text of [fs.readFileSync(claudeScreen('idle-auto-fullscreen-2.1.332.txt'), 'utf8'), fs.readFileSync(claudeScreen('idle-titled-rule-captured-2.1.332.txt'), 'utf8'), fs.readFileSync(claudeScreen('survey-session.txt'), 'utf8'), fs.readFileSync(claudeScreen('working-spinner.txt'), 'utf8'), AGY_IDLE]) {
    const { log } = send(text);

    assert.ok(log.some((l) => l.startsWith('paste-buffer')), text.slice(-60));
  }
});

test('a dialog that comes up after the paste is not pressed on', () => {
  const { said, log } = send(fs.readFileSync(claudeScreen('idle-auto-fullscreen-2.1.332.txt'), 'utf8'), { after: fs.readFileSync(claudeScreen('perm-bash-default-mode-fullscreen.txt'), 'utf8') });

  assert.equal(said, 'DIALOG');
  assert.ok(log.some((l) => l.startsWith('paste-buffer')));
  assert.ok(!log.some((l) => /^send-keys .*Enter/.test(l)), log.join(' | '));
});

test('box-bordered and ━/═-ruled composers with blockquote `> 1.` and indented `›` prose are typed into, not DIALOG', () => {
  const prose = ['Here is a quoted list:', '> 1. First quoted step', '  › indented breadcrumb', ''];
  const boxed = [...prose, '╭──────────────────────────────╮', '│ >                            │', '╰──────────────────────────────╯'].join('\n');
  const heavy = [...prose, '━'.repeat(40), '> ', '━'.repeat(40)].join('\n');
  const dbl = [...prose, '═'.repeat(40), '❯ ', '═'.repeat(40)].join('\n');

  for (const [label, screen] of [['boxed', boxed], ['heavy', heavy], ['double', dbl]]) {
    const { said, log } = send(screen, { after: `${ screen }\nHello there` });

    assert.notEqual(said, 'DIALOG', label);
    assert.ok(log.some((l) => l.startsWith('paste-buffer')), label);
  }
});

test('idle/busy composer footers prevent DIALOG false positives on `> 1.` prose, while real agy permission dialogs still block', () => {
  const prose = ['Summary:', '> 1. Quoted markdown item', '  › indented detail'];

  for (const footer of [
    '? for shortcuts                                       auto · Gemini · medium',
    '  ⏵⏵ auto mode on (shift+tab to cycle)',
    '  esc to interrupt',
    'esc to cancel                                         auto · Gemini · medium',
  ]) {
    const screen = [...prose, footer].join('\n');
    const { said, log } = send(screen, { after: `${ screen }\nHello there` });

    assert.notEqual(said, 'DIALOG', footer);
    assert.ok(log.some((l) => l.startsWith('paste-buffer')), footer);
  }

  // Genuine agy permission dialog with `esc to cancel` footer still returns DIALOG and pastes nothing.
  const agyPerm = [
    'Run this command?',
    'Reason: outside workspace',
    '> 1. Yes',
    '  2. No',
    'esc to cancel                                         default · Gemini · medium',
  ].join('\n');
  const perm = send(agyPerm);

  assert.equal(perm.said, 'DIALOG');
  assert.ok(!perm.log.some((l) => /^(paste-buffer|send-keys)/.test(l)));

  // Explicit force: true bypasses the dialog() guard (for "Send anyway" recovery).
  const forced = send(AGY_QUESTION, { force: true, after: `${ AGY_IDLE }\nHello there` });

  assert.notEqual(forced.said, 'DIALOG');
  assert.ok(forced.log.some((l) => l.startsWith('paste-buffer')));
});

test('ready is the composer or any mode\'s footer, not bypass mode\'s words alone', () => {
  const ready = (text) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-ready-'));

    try {
      fs.writeFileSync(path.join(dir, 'screen'), text);
      fs.writeFileSync(path.join(dir, 'tmux'), `#!/bin/sh\ncat ${ dir }/screen\n`, { mode: 0o755 });

      return spawnSync('/bin/sh', ['-c', paneReadyScript({ pane: 'P', as: `${ dir }/`, tries: 1 }).join('\n')], { encoding: 'utf8' }).stdout.trim();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  for (const name of ['idle-auto-fullscreen-2.1.332.txt', 'plan-mode-footer-idle.txt', 'auto-mode-footer-idle.txt', 'idle-classic-captured.txt']) {
    assert.equal(ready(fs.readFileSync(claudeScreen(name), 'utf8')), 'READY', name);
  }
  assert.equal(ready(AGY_IDLE), 'READY');
  assert.equal(ready(fs.readFileSync(claudeScreen('trust-fullscreen-2.1.332.txt'), 'utf8')), 'NOTREADY');
  assert.equal(ready('Resuming…\n'), 'NOTREADY');
});

// ── The seed's side ───────────────────────────────────────────────────────────────────────

test('the pane waits for its person: a question\'s AFK timer is a day, not a minute, and the pane is big enough to read', () => {
  const session = fs.readFileSync(path.join(PKG, 'seed/claude-session.sh'), 'utf8');
  const shell = fs.readFileSync(path.join(PKG, 'seed/shell.sh'), 'utf8');

  assert.match(session, /^export CLAUDE_AFK_TIMEOUT_MS=\$\{CLAUDE_AFK_TIMEOUT_MS:-86400000\}$/m);
  assert.ok(86_400_000 < 2 ** 31 - 1, 'under the setTimeout ceiling, past which it fires at once');
  assert.match(shell, /new-session -d -x 200 -y 50 -s "mc-\$SESSION"/);
  assert.match(fs.readFileSync(path.join(PKG, 'chat-read.mjs'), 'utf8'), /tmux capture-pane -p -t "=mc-\$ID:" \| tail -n 60/);
});

test('the hooks the chat reads are registered, and the PermissionRequest one decides nothing', () => {
  const defaults = fs.readFileSync(path.join(PKG, 'seed/claude-defaults.mjs'), 'utf8');

  assert.match(defaults, /\['SessionStart', 'UserPromptSubmit', 'Stop', 'StopFailure', 'Notification', 'PermissionRequest', 'PreCompact', 'PostCompact', 'Elicitation', 'SessionEnd'\]/);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-hook-perm-'));
  const env = {
    ...process.env, HOME: path.join(home, '.home'), MC_SESSION: 'p-ws-1', CLAUDE_HARNESS_API: 'http://127.0.0.1:9',
  };
  const fire = (payload) => spawnSync(process.execPath, [path.join(PKG, 'seed/chat-hook.mjs')], { input: JSON.stringify(payload), env, encoding: 'utf8' });

  try {
    fs.mkdirSync(env.HOME, { recursive: true });
    const asked = fire({
      hook_event_name: 'PermissionRequest', session_id: 's', tool_name: 'Bash', tool_input: { command: `rm -rf "$DIR"/ ${ 'x'.repeat(9000) }`, description: 'Clean' }, tool_use_id: 'toolu_1',
    });

    assert.equal(asked.status, 0);
    assert.equal(asked.stdout, '', 'no decision: the prompt is drawn as it would be');
    const state = () => JSON.parse(fs.readFileSync(path.join(home, 'sessions', 'p-ws-1.state.json'), 'utf8'));

    assert.equal(state().event, 'PermissionRequest');
    assert.equal(state().permission.tool, 'Bash');
    assert.equal(state().permission.input.command.length, 8000, 'bounded');
    assert.equal(state().permission.toolUseId, 'toolu_1');
    // The Notification that says the prompt is up keeps what it is about.
    fire({
      hook_event_name: 'Notification', session_id: 's', notification_type: 'permission_prompt', message: 'Claude needs your permission',
    });
    assert.deepEqual([state().event, state().notification, state().permission.tool], ['Notification', 'permission_prompt', 'Bash']);
    fire({ hook_event_name: 'StopFailure', session_id: 's', error: 'rate_limit', last_assistant_message: 'You\'ve hit your session limit' });
    assert.deepEqual([state().event, state().error, state().permission], ['StopFailure', 'rate_limit', undefined]);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
