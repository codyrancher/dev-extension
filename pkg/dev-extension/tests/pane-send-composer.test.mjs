// Antigravity's sends came back STUCK (2026-11-19): the check looked for the message anywhere on the screen,
// and Antigravity writes the message into its transcript as it takes it, so the message never left the
// screen; with no hook log to say SENT first, every send "failed" and the page kept the text in the box
// after it was in the conversation. The probe is now looked for in the composer only (pane-send.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

import { paneSendScript } from '../pane-send.mjs';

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

test('Claude: its ❯ box, a wrapped message whole; a screen with no such box is looked at whole, as before', () => {
  const wrapped = ['> an old turn', '', RULE, '❯ a long message that', '  wraps onto a second line', RULE, '', '  ⏵⏵ bypass permissions on'].join('\n');

  assert.equal(composerOf(wrapped), '❯ a long message that\n  wraps onto a second line\n');
  assert.equal(composerOf('╭────╮\n│ > hi │\n╰────╯'), '', 'nothing found: the caller falls back to the whole screen');
  assert.ok(lines.includes('  box=$(composer "$screen"); [ -n "$box" ] || box=$screen'));
  assert.ok(lines.some((l) => l.includes('if printf \'%s\\n\' "$box" | grep -qF -f $P; then')));
});
