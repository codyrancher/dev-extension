// Antigravity's sends came back STUCK (2026-11-19): the check looked for the message anywhere on the screen,
// and Antigravity writes the message into its transcript as it takes it, so the message never left the
// screen; with no hook log to say SENT first, every send "failed" and the page kept the text in the box
// after it was in the conversation. The probe is now looked for in the composer only (pane-send.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

import { paneSendScript, probeForSend } from '../pane-send.mjs';

const lines = paneSendScript({ pane: '"mc-x"', file: '$F', frag: '$P', events: '' });
const composerFn = lines.find((l) => l.startsWith('composer() {'));
const composerOf = (screen) => execFileSync('bash', ['-c', `${ composerFn }\ncomposer "$S"`], { env: { ...process.env, S: screen } }).toString();
const RULE = '─'.repeat(40);

test('Antigravity: the composer, not the transcript that already shows the message', () => {
  const sent = ['  where are we at with this?', '', RULE, '>', RULE, '  ● [18:53:59] task running', RULE, '? for shortcuts'].join('\n');
  const typed = ['earlier', '', RULE, '> where are we at with this?', RULE, '? for shortcuts'].join('\n');

  assert.equal(composerOf(sent).trim(), '>');
  assert.match(composerOf(typed), /^> where are we at with this\?/);
});

test('Antigravity\'s echo has a rule above it too: the composer is the LAST box on the screen (2026-11-20)', () => {
  // The real pane, after "say hello again" was sent: each echoed message sits under its own rule.
  const screen = [RULE, '> say floof', '', '  Floof!', '', RULE, '> say hello again', '', '  Hello again!', '', RULE, '>', RULE, '  ● [16:16:02] working', RULE, '? for shortcuts'].join('\n');

  assert.equal(composerOf(screen).trim(), '>', 'not the echo of the message just sent');
  assert.match(composerOf([RULE, '> say floof', '', RULE, '> say hello again', RULE, '? for shortcuts'].join('\n')), /^> say hello again/, 'still typed: it is there');
});

test('Claude: its ❯ box, a wrapped message whole; a screen with no such box is looked at whole, as before', () => {
  const wrapped = ['> an old turn', '', RULE, '❯ a long message that', '  wraps onto a second line', RULE, '', '  ⏵⏵ bypass permissions on'].join('\n');

  assert.equal(composerOf(wrapped), '❯ a long message that\n  wraps onto a second line\n');
  assert.equal(composerOf('╭────╮\n│ > hi │\n╰────╯').trim(), '> hi', 'box-bordered composer is recognized');
  assert.equal(composerOf('plain prompt\n> hi'), '', 'nothing found: the caller falls back to the whole screen');
  assert.ok(lines.includes('  box=$(composer "$screen"); [ -n "$box" ] || box=$screen'));
  assert.ok(lines.some((l) => l.includes('if printf \'%s\\n\' "$box" | grep -qF -f $P; then')));
});

test('box-bordered and alternate-rule composers (━, ═) are recognized above markdown blockquotes and indented › prose', () => {
  const blockquote = ['Here are the steps:', '> 1. First quoted item', '  › indented breadcrumb', ''].join('\n');
  const boxed = `${ blockquote }╭────────────────────╮\n│ > hello world      │\n╰────────────────────╯\n? for shortcuts`;
  const heavy = `${ blockquote }${ '━'.repeat(40) }\n> hello heavy\n${ '━'.repeat(40) }\n? for shortcuts`;
  const dbl = `${ blockquote }${ '═'.repeat(40) }\n❯ hello double\n${ '═'.repeat(40) }\n  ⏵⏵ bypass permissions on (shift+tab to cycle)`;

  assert.equal(composerOf(boxed).trim(), '> hello world');
  assert.equal(composerOf(heavy).trim(), '> hello heavy');
  assert.equal(composerOf(dbl).trim(), '❯ hello double');
});

test('probeForSend strips embedded image paths so the probe matches even when the CLI folds or wraps the image path', () => {
  const msg = 'The video used a fake terminal /workspace/.images/agent-1/2026-11-30T08-17-27-067Z.jpg . We are supposed to be doing demos.';

  assert.equal(probeForSend(msg), 'The video used a fake terminal');
  assert.equal(probeForSend('/workspace/.images/agent-1/shot.png What is wrong here?'), 'What is wrong here?');
});
