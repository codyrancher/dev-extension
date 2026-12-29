// P1, C3: what a structured chat says, in the designer's words (reviews/p1-plan-design.md, section 4), each in the
// one place the table puts it, and a terminal's chat still saying what it said.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { adapterTroubleLine } from '../chat-adapter.ts';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const pane = read('components/ChatPane.vue');
const turn = read('components/chat/ChatTurn.vue');
const inline = read('components/chat/InlineChat.vue');
const chat = read('chat-conversation.ts');

const count = (text, words) => text.split(words).length - 1;

function cut(text, head, end) {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } not found`);

  return text.slice(start, text.indexOf(end, start) + end.length);
}

/** A top-level declaration, from its head to its closing brace. */
function fnOf(text, head) {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } not found`);
  const rest = text.slice(start);

  return rest.slice(0, /\n\}\n/.exec(rest).index + 3);
}

/** One of ChatPane's computed properties, run against the state given as `this`. */
function computedOf(name, self) {
  const body = cut(pane, `    ${ name }() {`, '\n    },\n');

  return new Function(`return ({ ${ body.trim().replace(/,$/, '') } }).${ name }`)().call(self);
}

test('ST-1 to ST-3: Connecting, Reconnecting, then Still connecting with Retry now, for a terminal\'s chat too', () => {
  assert.equal(computedOf('connectionWords', { reconnecting: false, reconnectFailed: false }), 'Connecting…');
  assert.equal(computedOf('connectionWords', { reconnecting: true, reconnectFailed: false }), 'Reconnecting…');
  assert.equal(computedOf('connectionWords', { reconnecting: true, reconnectFailed: true }), 'Still connecting…');
  assert.equal(computedOf('connectionWords', { reconnecting: false, reconnectFailed: true }), 'Still connecting…');
  assert.equal(count(pane, 'Connection lost. Still trying to reconnect…'), 0, 'ST-3 replaces it everywhere');
  for (const words of ['\'Connecting…\'', '\'Reconnecting…\'', '\'Still connecting…\'']) {
    assert.equal(count(pane, words), 1, words);
  }
  const row = cut(pane, 'v-else-if="reconnecting || connecting"', '</Row>');

  assert.match(row, /:data-testid="reconnectFailed \? 'chat-reconnect-stalled' : \(reconnecting \? 'chat-reconnecting' : 'chat-connecting'\)"/);
  assert.match(row, /<UiDot\n\s+tone="waiting"\n\s+size="sm"\n\s+\/>/, 'a still disc: nothing here is unseen');
  assert.match(row, /tone="waiting"\n\s+truncate\n\s+:title="connectionWords"/);
  assert.match(pane, /v-if="\(reconnecting \|\| connecting\) && reconnectFailed"\n\s+variant="link"\n\s+size="xs"\n\s+@click="retryReconnect"/);
  assert.match(pane, /v-if="\(signedOut && isClaude\) \|\| pasting \|\| reconnecting \|\| connecting \|\| restingShown \|\| goneShown \|\| lineWords \|\| wakeWords"/);
  assert.match(cut(pane, '    statusLeft() {', '\n    },\n'), /this\.reconnecting \|\| this\.connecting \|\| this\.restingShown/);
});

test('ST-6 and ST-7 for a structured chat; a terminal\'s chat keeps "{Agent} is not running."', () => {
  assert.equal(computedOf('goneWords', { agentName: 'Claude', state: { closedReason: '' } }), 'Claude is not running. Sending a message starts it.');
  assert.equal(computedOf('goneWords', { agentName: 'Antigravity', state: {} }), 'Antigravity is not running. Sending a message starts it.');
  assert.equal(computedOf('goneWords', { agentName: 'Antigravity', state: { closedReason: 'resume-failed' } }), 'Antigravity could not reopen this conversation.');
  assert.equal(count(pane, 'Antigravity could not reopen this conversation.'), 1);
  assert.equal(computedOf('goneWords', { agentName: 'Claude', state: {}, typedBy: 'Fake' }), 'Claude is not running.', 'a reader sends nothing');
  assert.equal(computedOf('goneWords', { agentName: 'Claude', state: {}, warmFailed: { code: '' }, typedBy: 'Fake' }), 'Claude did not start.');
  const rows = cut(pane, '<UiText\n                    v-else-if="structured"', '{{ agentName }} is not running.\n');

  assert.match(rows, /tone="muted"\n\s+truncate\n\s+:title="goneWords"\n\s+data-testid="chat-gone"\n\s+>\n\s+\{\{ goneWords \}\}/, 'muted, as ST-4 is: not red');
  assert.match(rows, /v-else\n\s+size="sm"\n\s+tone="muted"\n\s+truncate\n\s+:title="`\$\{ agentName \} is not running\.`"/, 'tmux unchanged');
});

test('NT-1 and NT-2 in the note row; Stop says Stopping while it waits', () => {
  assert.equal(count(chat, '\'1 message will send once connected.\''), 1);
  assert.equal(count(chat, '`${ heldCount.value } messages will send once connected.`'), 1);
  assert.match(pane, /v-if="error \|\| stale \|\| notice \|\| mineNote \|\| heldNote \|\| answering"\n\s+#note/);
  assert.match(pane, /v-if="heldNote"\n\s+size="sm"\n\s+tone="muted"\n\s+data-testid="chat-held-note"\n\s+>\n\s+\{\{ heldNote \}\}/);
  assert.match(pane, /v-if="answering"\n\s+size="sm"\n\s+tone="muted"\n\s+data-testid="chat-answering"\n\s+>\n\s+Sending your answer…/);
  assert.equal(count(pane, 'Sending your answer…'), 1);
  assert.match(pane, /:busy="stopping"\n\s+data-testid="chat-stop"\n\s+@click="stop"\n\s+>\n\s+\{\{ stopping \? 'Stopping…' : 'Stop' \}\}/);
});

test('ER-1 to ER-5, with the agent\'s name, the change\'s word and the view\'s', () => {
  assert.equal(adapterTroubleLine('stop', 'Antigravity'), 'Not connected, so Antigravity did not stop. Try again in a moment.');
  assert.equal(adapterTroubleLine('answer', 'Claude'), 'Not connected, so your answer was not sent. Try again in a moment.');
  assert.equal(adapterTroubleLine('model', 'Claude'), 'Not connected, so the model did not change. Try again in a moment.');
  assert.equal(adapterTroubleLine('effort', 'Claude'), 'Not connected, so the effort did not change. Try again in a moment.');
  assert.equal(adapterTroubleLine('mode', 'Claude'), 'Not connected, so the mode did not change. Try again in a moment.');
  assert.equal(adapterTroubleLine('', 'Claude'), 'Something went wrong reaching Claude. Try again in a moment.');
  // ER-5: the switch to Terminal, and "Stop it and go on here".
  assert.equal(adapterTroubleLine('chat', 'Claude'), 'Not connected, so the terminal was not stopped. Try again in a moment.');
  assert.equal(adapterTroubleLine('terminal', 'Antigravity'), 'Not connected, so the terminal did not open. Try again in a moment.');
  assert.equal(count(chat, '\'Adapter error\''), 0, 'never a word about adapters');
});

test('BD-1 to BD-4 and BTN-1 in both skins, from one helper; a terminal\'s chat keeps its own row and links', () => {
  // The drawer.
  assert.match(pane, /<UiBadge\n\s+v-if="m\.structured && heldBadgeOf\(m\)"\n\s+size="xs"\n\s+:tone="heldBadgeOf\(m\)\.tone"\n\s+:title="heldBadgeOf\(m\)\.title"\n\s+data-testid="chat-turn-held"\n\s+>\n\s+\{\{ heldBadgeOf\(m\)\.word \}\}/);
  assert.match(pane, /return heldBadge\(m, this\.agentName, \{ waking: !!m\.waking \}\);/, 'BD-1w from the message\'s own waking');
  assert.match(pane, /<Row\n\s+v-else-if="m\.failed"\n\s+gap="1"\n\s+align="center"/, 'the terminal\'s "not recorded" row, kept');
  // The automations log.
  assert.match(turn, /const badge = computed\(\(\) => \(props\.turn\.structured \? heldBadge\(props\.turn, props\.agent \|\| 'Claude', \{ waking: !!props\.turn\.waking \}\) : null\)\);/);
  assert.match(turn, /<UiBadge\n\s+v-if="badge"\n\s+size="xs"\n\s+:tone="badge\.tone"\n\s+:title="badge\.title"\n\s+data-testid="chat-turn-held"/);
  assert.equal(count(turn, 'v-if="turn.failed && !turn.structured"'), 2, 'its two links for a terminal\'s message only');
  assert.match(turn, /return `in \$\{ props\.agent \|\| 'Claude' \}'s queue`;/);
  assert.equal(count(turn, 'claude’s queue'), 0, 'BD-3 names the agent');
  for (const [name, src, pick] of [['ChatPane', pane, '@pick="(id) => (id === \'remove\' ? discard(m) : resend(m))"'], ['ChatTurn', turn, '@pick="onResendPick"']]) {
    const button = cut(src, '<UiSplitButton', '</UiSplitButton>');

    assert.match(button, /variant="secondary"\n\s+small\n\s+:options="\[\{ id: 'again', label: 'Send again' \}\]"\n\s+value="again"\n\s+:menu="(m|turn)\.lined \? \[\] : \[\{ id: 'remove', label: 'Remove' \}\]"\n\s+label="Send again"\n\s+testid="chat-turn-resend"/, name);
    assert.ok(button.includes(pick), name);
    assert.match(src, /<Row\s+v-if="(m|turn)\.structured && \1\.failed"\s+justify="end"\s*>/, `${ name }: under the text, on a not-sent bubble only`);
  }
  assert.match(turn, /if \(id === 'remove'\) \{\n\s+emit\('discard', props\.turn\);\n\s+\} else \{\n\s+emit\('resend', props\.turn\);/);
});

test('the composer: Send stays for a structured chat while it connects; "Reconnecting to the conversation…" is a terminal\'s', () => {
  const chip = cut(pane, 'data-testid="chat-send"', '</UiChip>');

  assert.match(chip, /:disabled="!canSend"\n/);
  assert.match(chip, /:title="reconnecting && !structured \? 'Reconnecting to the conversation…' : \(canSend \? 'Send' : 'Nothing to send'\)"/);
  assert.match(chip, /\{\{ sending && !structured \? '…' : '↑' \}\}/);
  assert.match(chat, /const canSend = computed\(\(\) => !!draft\.value\.trim\(\) && !sending\.value && \(!reconnecting\.value \|\| structured\.value\)\);/);
});

test('the empty transcript: a structured chat never says a pane is not running or that it waits for one', () => {
  const empty = cut(pane, '<template v-if="!attached && !polledAt && !(structured && madeHere) && !lineWords">', 'Nothing has been said yet.');

  assert.match(empty, /Reading this conversation…\n\s+<\/template>\n\s+<template v-else-if="endedWhy">\n\s+Its transcript wasn't found\.\n\s+<\/template>\n\s+<template v-else-if="!attached && !structured">\n\s+Nothing is running in this conversation yet\. Say something to start it\.\n\s+<\/template>\n\s+<template v-else-if="!file && !structured">\n\s+Waiting for the conversation to begin\.\n\s+<\/template>\n\s+<template v-else>\n\s+Nothing has been said yet\./);
  assert.match(cut(pane, '    madeHere() {', '\n    },\n'), /return !!conversationLaunch\(this\.session\);/);
  assert.match(inline, /if \(!attached\.value && !chat\.structured\.value && !lineWords\.value\) \{\n\s+return 'Nothing is running here yet\. Say something to start it\.';/);
});

test('no terminal for a structured chat: the Customize rows and InlineChat\'s stuck card are a terminal\'s', () => {
  assert.match(pane, /v-if="customize\.length && slashSpot && !slashSpot\.name\.slice\(1\) && !structured"/);
  assert.match(pane, /v-for="c in customize"\n\s+v-show="slashSpot && !slashSpot\.name\.slice\(1\) && !structured"/);
  assert.match(pane, /async openManager\(name\) \{\n(?:\s+\/\/.*\n)+\s+if \(conversation\.structured\.value\) \{\n\s+return;\n\s+\}\n\s+await conversation\.openManager\(name\);/);
  assert.match(inline, /const stuck = computed\(\(\) => !chat\.structured\.value && turns\.value\.some\(\(turn\) => turn\.failed\)\);/);
});

test('InlineChat says NT-1 while held and not connected, else its own waiting line, and names the agent', () => {
  assert.match(inline, /<UiText v-else-if="heldNote" as="p" size="xs" tone="muted">\{\{ heldNote \}\}<\/UiText>\n\s+<UiText v-else-if="waitingCount" as="p" size="xs" tone="muted">\{\{ waitingCount \}\} waiting to go in\.<\/UiText>/);
  assert.match(inline, /const agentName = computed\(\(\) => \(chat\.cli\.value === 'agy' \? 'Antigravity' : 'Claude'\)\);/);
  assert.match(inline, /:agent="agentName"/);
});

test('lint-ui: nothing outside ui/ adds a style, a class or a raw element', () => {
  const repo = path.join(PKG, '..', '..');
  const out = execFileSync(process.execPath, [path.join(repo, 'scripts', 'lint-ui.mjs')], { cwd: repo, encoding: 'utf8' });

  assert.match(out, /ui-lint: 0 violations/);
});

test('ST-4v, ST-9 and ST-7 at rest: restingWords says them, in their own muted row before ST-4, which is unchanged', () => {
  const self = (extra) => ({ agentName: 'Claude', typedBy: '', warmFailed: null, state: { closedReason: '' }, ...extra });
  const gone = (s) => computedOf('goneWords', s);

  assert.equal(computedOf('restingWords', self({})), '', 'the owner and a collaborator see ST-4');
  assert.equal(computedOf('restingWords', self({ typedBy: 'Fake' })), 'Claude is resting.', 'ST-4v');
  assert.equal(computedOf('restingWords', self({ state: { terminal: true }, warmFailed: { code: '' } })), 'Claude is running in the terminal.', 'before a warm that failed');
  assert.equal(computedOf('restingWords', self({ agentName: 'Antigravity', state: { terminal: true }, typedBy: 'Fake' })), 'Antigravity is running in the terminal.');
  const unstarted = self({ warmFailed: { code: 'start-failed' } });

  unstarted.goneWords = gone(unstarted);
  assert.equal(computedOf('restingWords', unstarted), 'Claude did not start. Sending a message tries again.', 'ST-9');
  // A claude that fails at start (A's `start-failed`) and is left gone rather than at rest says ST-9 there too.
  assert.equal(gone(unstarted), 'Claude did not start. Sending a message tries again.', 'ST-9 when gone');
  assert.equal(gone(self({ warmFailed: { code: 'start-failed' }, agentName: 'Antigravity' })), 'Antigravity did not start. Sending a message tries again.');
  const agy = self({ agentName: 'Antigravity', warmFailed: { code: 'resume-failed' } });

  agy.goneWords = gone(agy);
  assert.equal(computedOf('restingWords', agy), 'Antigravity could not reopen this conversation.', 'ST-7, from goneWords');
  assert.equal(count(pane, 'Sending a message tries again.'), 1);
  assert.equal(count(pane, 'is resting.`'), 1, 'ST-4v once');
  // Its terminal has it (Q41): the line, and the button for whoever may stop it, in both skins.
  for (const skin of [pane, inline]) {
    assert.match(skin, /data-testid="chat-bring-back"\n\s+@click="(chat\.)?bringBack(\(\))?"\n\s+>\n\s+Stop it and go on here\n/);
    assert.match(skin, /:title="`Stops the terminal and what \$\{ agentName \} is doing in it, and goes on in this chat`"/);
  }
  assert.match(inline, /<Row v-if="state\?\.terminal" [^>]*role="status"[^>]*>\n\s+<UiText size="xs" tone="muted">\{\{ agentName \}\} is running in the terminal\.<\/UiText>\n\s+<UiButton\n\s+v-if="chat\.canBringBack\.value"/);

  const status = cut(pane, 'data-testid="chat-status-state"', '</Row>\n                <UiButton');
  const failed = cut(status, 'v-else-if="restingShown && restingWords"', '</UiText>');

  assert.match(failed, /size="sm"\n\s+tone="muted"\n\s+truncate\n\s+:title="restingWords"\n\s+:data-testid="state\.terminal \? 'chat-in-terminal' : \(warmFailed \? 'chat-warm-failed' : 'chat-resting-viewer'\)"/);
  assert.ok(status.indexOf('restingShown && restingWords') < status.indexOf('v-else-if="restingShown"\n'), 'before ST-4');
  assert.match(status, /v-else-if="restingShown"\n\s+size="sm"\n\s+tone="muted"\n\s+truncate\n\s+:title="`\$\{ agentName \} is resting\. Sending a message wakes it\.`"/, 'ST-4 as it was');
  const note = cut(pane, '#note', '</template>');

  assert.doesNotMatch(note, /warmFailed|restingWords|did not start/, 'ST-9 is never in the error line');
});

test('CC-1: a structured chat is resting with nothing said; a terminal\'s chat still needs its history', () => {
  const resting = (extra) => computedOf('restingShown', {
    polledAt: 'now', cliKnown: true, state: { phase: 'absent' }, messages: [], structured: false, restart: { step: '' }, ...extra,
  });

  assert.equal(resting({ structured: true }), true);
  assert.equal(resting({ structured: false }), false);
  assert.equal(resting({ messages: [{}] }), true);
  assert.equal(resting({ structured: true, state: { phase: 'gone' } }), false, 'gone is not resting');
});

test('ST-5, ST-8, ST-8r, ST-8s and NT-3 have one source each on the structured road; BD-1w comes from heldBadge', () => {
  assert.equal(count(chat, 'const WAKING_WORDS = \'Waking this conversation…\';'), 1);
  const done = cut(chat, '  function wakeDone(', '\n  }\n');

  assert.match(done, /const words = `Woke in \$\{ Math\.round\(\(Date\.now\(\) - began\) \/ 1000\) \}s`;/);
  assert.match(done, /if \(!said \|\| !began\) \{\n\s+if \(pasting\.value === WAKING_WORDS\) \{\n\s+pasting\.value = '';/, 'ST-8r: no Woke when nobody waited');
  assert.match(done, /\}, 8000\);/);
  assert.equal(count(chat, 'messages will send once ${ agent } is ready.'), 1);
  assert.equal(count(chat, '1 message will send once ${ agent } is ready.'), 1);
  // CC-4: a press into the box warms, in both skins; a focus only says where the box is, so the desktop's own focus
  // on a chat it opens (mounted, takeFocus) never warms one.
  assert.match(inline, /@focusin="chat\.composerFocus\(true\)"\n\s+@focusout="chat\.composerFocus\(false\)"\n\s+@pointerdown="onComposerPress"/);
  assert.match(pane, /@blur="focused = false; composerFocus\(false\)"\n\s+@pointerdown="composerPress"/);
  assert.match(cut(pane, '<UiTextarea\n                ref="box"', '/>'), /@pointerdown="composerPress"/, 'on the box itself');
});

test('CC-4: ChatPane warms on its owner\'s press into the box, never on its focus; InlineChat on a press in its text box only', () => {
  const method = (head) => {
    const body = cut(pane, `    ${ head }() {`, '\n    },\n').replace(/^[^{]*\{/, '').replace(/\n {4}\},\n$/, '');

    // eslint-disable-next-line no-new-func
    return new Function(body);
  };
  const calls = [];
  const self = () => ({
    atBottom: false, focused: false, composerFocus: (on) => calls.push(['focus', on]), composerPress: () => calls.push(['press']),
  });

  method('onBoxFocus').call(self());
  assert.deepEqual(calls.splice(0), [['focus', true]], 'focus: kept, not warmed');
  assert.doesNotMatch(cut(pane, '    onBoxFocus() {', '\n    },\n'), /composerPress|warm\(/);
  // The mount's own focus and takeFocus go through the box's focus, nothing else.
  assert.match(cut(pane, '  mounted() {', '\n  },\n'), /this\.\$refs\.box\?\.focus\?\.\(\{ preventScroll: true \}\);/);
  assert.doesNotMatch(cut(pane, '  mounted() {', '\n  },\n'), /composerPress|warm\(/);

  const press = cut(inline, 'function onComposerPress(', '\n}\n');
  const inlineCalls = [];
  // eslint-disable-next-line no-new-func
  const run = new Function('chat', `${ press.replace(/\(event: PointerEvent\): void/, '(event)').replace(/ as Element \| null/, '') }\nreturn onComposerPress;`)({ composerPress: () => inlineCalls.push('press') });
  const at = (inBox) => ({ target: { closest: (sel) => (sel === 'textarea' && inBox ? {} : null) } });

  run(at(false));
  assert.deepEqual(inlineCalls, [], 'a button in the composer warms nothing');
  run(at(true));
  assert.deepEqual(inlineCalls, ['press']);
});

// ── C5: the held restart's words (CC-5, UP-1 to UP-4) ───────────────────────────────────────────

const UNTIL = '2026-12-16T20:42:00Z';
const US = { locale: 'en-US', timeZone: 'America/New_York' };

test('updateWords: UP-1 to UP-4 verbatim, with 1 reply finishes and 2 replies finish', async() => {
  const { updateWords } = await import('../chat-state.mjs');

  assert.equal(updateWords('error', { busy: 1, until: UNTIL }, US), 'Not yet. Workbench will update once 1 reply finishes, by 3:42 PM at the latest. Try again then.');
  assert.equal(updateWords('error', { busy: 2, until: UNTIL }, US), 'Not yet. Workbench will update once 2 replies finish, by 3:42 PM at the latest. Try again then.');
  assert.equal(updateWords('banner', { busy: 1, until: UNTIL }, US), 'Workbench will update once 1 reply finishes, by 3:42 PM at the latest.');
  assert.equal(updateWords('banner', { busy: 3, until: UNTIL }, US), 'Workbench will update once 3 replies finish, by 3:42 PM at the latest.');
  assert.equal(updateWords('note', { busy: 2, until: UNTIL }, US), 'waiting for Workbench to update, by 3:42 PM at the latest');
  assert.equal(updateWords('start', { busy: 2, until: UNTIL }, US), 'Starting once Workbench updates, by 3:42 PM at the latest.');
});

test('updateWords with busy null: UP-1 and UP-2 say soon; UP-3 and UP-4 have no count to leave out', async() => {
  const { updateWords } = await import('../chat-state.mjs');
  const held = { busy: null, until: UNTIL };

  assert.equal(updateWords('error', held, US), 'Not yet. Workbench will update soon, by 3:42 PM at the latest. Try again then.');
  assert.equal(updateWords('banner', held, US), 'Workbench will update soon, by 3:42 PM at the latest.');
  assert.equal(updateWords('note', held, US), 'waiting for Workbench to update, by 3:42 PM at the latest');
  assert.equal(updateWords('start', held, US), 'Starting once Workbench updates, by 3:42 PM at the latest.');
});

test('{time} follows the person\'s locale and zone: 3:42 PM in en-US, 15:42 in en-GB, no zone name', async() => {
  const { updateWords } = await import('../chat-state.mjs');

  assert.match(updateWords('start', { until: UNTIL }, US), / 3:42 PM at the latest\.$/);
  assert.match(updateWords('start', { until: '2026-12-16T15:42:00Z' }, { locale: 'en-GB', timeZone: 'Europe/London' }), / 15:42 at the latest\.$/);
  assert.doesNotMatch(updateWords('start', { until: UNTIL }, US), /UTC|EST|GMT|\u202f/);
  assert.match(fnOf(read('chat-state.mjs'), 'export function updateWords('), /toLocaleTimeString\(locale, \{ hour: 'numeric', minute: '2-digit', timeZone \}\)/, 'the browser\'s own locale and zone when none is given');
});

/** api.ts's devFetch and conversations.ts's conversationApi, over node's type stripping, with a fetch that answers `answer`. */
async function heldRig(answer) {
  const api = read('api.ts');
  const conv = read('conversations.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-p1-held-'));
  const decl = (text, name) => new RegExp(`^(?:export )?const ${ name } = [^\\n]+;$`, 'm').exec(text)[0];

  fs.writeFileSync(path.join(dir, 'held.ts'), [
    `import { updateWords } from ${ JSON.stringify(pathToFileURL(path.join(PKG, 'chat-state.mjs')).href) };`,
    'type Json = any;',
    decl(api, 'COMING_BACK'), 'const RETRY_PAUSE_MS = [0];', decl(api, 'PROXIED_API'), decl(api, 'UNPROVEN_MESSAGE'),
    'const UI_AGG_ANSWERED_BY = "answeredBy"; const UI_AGG_ANSWERED_HEADER = "x-answered-by";',
    'const uiAggDevApiPlainUrl = (u: string) => u; const uiAggDevApiUrl = () => null;',
    'const uiAggDevApiWriteOr = null; const uiAggDevApiReadOr = null; const notePageWrite = null; const notePageRead = null;',
    'const csrfHeader = () => ({}); const noteRancherAnswer = () => {}; const holdForAdmin = async() => undefined; const devApiReadsReady = async() => true;',
    'const fetch = async() => (globalThis as any).heldAnswer();',
    "const DEV_API = '/dev-api';",
    decl(conv, 'CONVERSATION_CALL_MS'),
    'const forgetPushedLists = () => {};',
    // The wait for the person's agent, which lets this refusal straight through (agent-up.test.mjs).
    'const agentUp = (make: any) => make();',
    fnOf(api, 'export async function devFetch('),
    fnOf(conv, 'export async function conversationApi('),
    fnOf(conv, 'async function conversationCall('),
  ].join('\n'));
  globalThis.heldAnswer = () => ({
    ok: false, status: answer.status, headers: new Headers(), json: async() => answer.body,
  });
  try {
    return await import(pathToFileURL(path.join(dir, 'held.ts')).href);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('a held 503 reaches conversationApi\'s caller with its status, notYet, busy, until and retryAfter, said as UP-1', async() => {
  const body = { error: 'Restart held while 2 replies run.', notYet: 'held', busy: 2, until: UNTIL, retryAfter: 30 };
  const { conversationApi } = await heldRig({ status: 503, body });
  const e = await conversationApi('/conversations/p-fake-1/start', { method: 'POST' }).catch((x) => x);

  assert.equal(e.status, 503);
  assert.equal(e.notYet, 'held');
  assert.equal(e.busy, 2);
  assert.equal(e.until, UNTIL);
  assert.equal(e.retryAfter, 30);
  assert.match(e.message, /^Not yet\. Workbench will update once 2 replies finish, by .+ at the latest\. Try again then\.$/, 'UP-1');
  assert.doesNotMatch(e.message, /Restart held/, 'never the body\'s own error');

  const unknown = await heldRig({ status: 503, body: { ...body, busy: null } });
  const n = await unknown.conversationApi('/conversations/p-fake-1/start', { method: 'POST' }).catch((x) => x);

  assert.equal(n.busy, null);
  assert.match(n.message, /^Not yet\. Workbench will update soon, by /, 'busy null is still UP-1, never ER-4');

  const plain = await heldRig({ status: 503, body: { error: 'no endpoints' } });
  const p = await plain.conversationApi('/conversations/p-fake-1/start', { method: 'POST' }).catch((x) => x);

  assert.equal(p.message, 'no endpoints', 'any other 503 as it was');
  assert.equal(p.status, 503);
  assert.equal(p.notYet, undefined);
});

test('the chat says UP-1 for a held rest, start or send, and checks the hold before the M6 mapping', async() => {
  const { updateWords } = await import('../chat-state.mjs');
  const held = Object.assign(new Error(updateWords('error', { busy: 1, until: UNTIL })), { status: 503, notYet: 'held', busy: 1, until: UNTIL });
  const rig = await import('./chat-p1-page-rig.mjs');
  const structured = await rig.makeRig();

  await rig.connected(structured);
  structured.rig.fails = { rest: held };
  await structured.restartNow();
  assert.equal(structured.restart.value.error, updateWords('error', held), 'whole, not "Restart failed: …"');

  const tmux = await rig.makeRig({ adapter: 'tmux', cliName: 'claude' });

  tmux.rig.fails = { type: held };
  await rig.typed(tmux, 'a held send');
  assert.equal(tmux.error.value, updateWords('error', held));
  // Any held error that reaches the M6 mapping, on any command, counted or not.
  for (const kind of ['', 'stop', 'answer', 'model']) {
    assert.equal(structured.adapterTrouble(held, kind), updateWords('error', held), `${ kind || 'a frame' }: UP-1, never ER-4`);
  }
  const unknown = { ...held, busy: null };

  assert.equal(structured.adapterTrouble(unknown, 'stop'), updateWords('error', unknown));
  assert.match(structured.adapterTrouble(new Error('the adapter said no'), 'stop'), /^Something went wrong reaching /, 'anything else is still M6\'s ER-4');
});

test('the rail\'s setup banner: UP-2 and UP-3 from `held`, today\'s text without it', async() => {
  const { updateWords } = await import('../chat-state.mjs');
  const rail = read('components/WorkspaceRail.vue');
  const body = cut(rail, '    setupBanner() {', '\n    },\n');
  const { firstWaitsWords, keepsFirstMessage, setupNeedsWords } = await import('../setup-stage.mjs');
  const banner = new Function('updateWords', 'firstWaitsWords', 'keepsFirstMessage', 'setupNeedsWords', `return ({ ${ body.trim().replace(/,$/, '') } }).setupBanner;`)(updateWords, firstWaitsWords, keepsFirstMessage, setupNeedsWords);
  const held = { busy: 1, until: UNTIL };
  const say = (setup) => banner.call({ setup }).text;

  // dev-api's sentence for a person (`said`), never its raw `error` (10011's surprise 5).
  assert.equal(say({ state: 'waiting', error: 'Restart held while 1 reply runs.', held }), `Waiting: ${ updateWords('banner', held) }`);
  assert.equal(say({ state: 'waiting', error: 'agents-api: it does not serve that path yet (404)', said: 'The token is not there yet.' }), 'Waiting: The token is not there yet.');
  assert.equal(say({ state: 'waiting', error: 'agents-api: it does not serve that path yet (404)' }), 'Waiting: Setup is waiting on something before it can go on.');
  assert.equal(say({ state: 'running', note: 'UP-0', error: 'Restart held', held }), `Setting up: ${ updateWords('note', held) }.`);
  assert.equal(say({ state: 'running', note: 'checking out', said: '' }), 'Setting up: checking out.');
  assert.equal(say({ state: 'running', note: 'checking out', error: 'clone failed' }), 'Setting up: checking out.');
  assert.equal(say({ state: 'running', note: 'checking out', said: 'The clone failed.' }), 'Setting up: checking out (the last try failed: The clone failed; trying again).');
  assert.equal(say({ state: 'failed', step: 'pod', error: 'ImagePullBackOff' }), 'Setting this workspace up stopped at "pod".');
  assert.equal(say({ state: 'failed', step: 'pod', said: 'The image could not be pulled.' }), 'Setting this workspace up stopped at "pod": The image could not be pulled.');
});

test('UP-4: a held start is tried again until it goes, said beside its busy control, and cleared when it goes on', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse(UNTIL) - 120_000 });
  const conv = read('conversations.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-p1-while-'));

  fs.writeFileSync(path.join(dir, 'while.ts'), `type HeldStart = any;\n${ fnOf(conv, 'export async function whileHeld') }`);
  const { whileHeld } = await import(pathToFileURL(path.join(dir, 'while.ts')).href);

  fs.rmSync(dir, { recursive: true, force: true });
  const heard = [];
  const held = () => Object.assign(new Error('held'), { notYet: 'held', busy: 1, until: UNTIL, retryAfter: 10 });
  let tries = 0;
  const going = whileHeld(async() => {
    tries++;
    if (tries < 3) {
      throw held();
    }

    return 'started';
  }, (h) => heard.push(h));

  await flushAll();
  assert.deepEqual(heard, [{ busy: 1, until: UNTIL }]);
  t.mock.timers.tick(10_000);
  await flushAll();
  t.mock.timers.tick(10_000);
  await flushAll();
  assert.equal(await going, 'started');
  assert.deepEqual(heard.at(-1), null, 'cleared once it goes on');
  assert.equal(tries, 3);

  const failing = [];
  const failed = whileHeld(async() => {
    throw new Error('the pod is gone');
  }, (h) => failing.push(h));

  await assert.rejects(failed, /the pod is gone/);
  assert.deepEqual(failing, [null], 'any other failure is the start\'s, and clears the line');

  t.mock.timers.tick(10 * 60_000);
  const late = [];

  await assert.rejects(whileHeld(async() => {
    throw held();
  }, (h) => late.push(h)), /held/, 'a minute past `until`, it is failed as any');
  assert.deepEqual(late, [null]);

  const modal = read('components/NewConversationModal.vue');

  assert.match(modal, /<template #footer>\n\s+<UiText\n\s+v-if="held"\n\s+size="sm"\n\s+tone="muted"\n\s+data-testid="newconv-held"\n\s+>\n\s+\{\{ held \}\}/, 'beside Start, muted');
  for (const file of ['components/GlobalConversations.vue', 'components/AgentPanel.vue', 'components/WorkspaceRail.vue']) {
    const text = read(file);

    assert.match(text, /:held="startHeld"/, `${ file } hands the modal its line`);
    assert.match(text, /whileHeld\(/, `${ file } waits a held start out`);
    assert.match(text, /this\.startHeld = held \? updateWords\('start', held\) : '';/);
  }
  const rail = read('components/WorkspaceRail.vue');

  assert.match(cut(rail, '    async resumeConversation(conversation) {', '\n    },\n'), /this\.resumeHeld = held \? updateWords\('start', held\) : '';/);
  assert.equal((rail.match(/v-if="resuming === (?:c\.id|phoneChat) && resumeHeld"/g) || []).length, 2, 'Open conversation on the desktop and the phone');
});

test('no UP line in the status row, on a sent message, or on the replies waited for', () => {
  const status = cut(pane, 'data-testid="chat-status-state"', '</Row>\n                <UiButton');

  assert.doesNotMatch(status, /updateWords|Workbench will update|Not yet\./);
  assert.doesNotMatch(read('chat-state.mjs').slice(read('chat-state.mjs').indexOf('export function heldBadge(')), /^[^\n]*updateWords/m);
  assert.doesNotMatch(chat, /pasting\.value = [^;\n]*updateWords/, 'never the status row\'s words');
  assert.doesNotMatch(turn, /updateWords|Workbench will update/);
});

async function flushAll() {
  for (let i = 0; i < 20; i++) {
    await Promise.resolve();
  }
}

/** conversations.ts's whileHeld, run for real. */
async function realWhileHeld() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-p1-while2-'));

  fs.writeFileSync(path.join(dir, 'while.ts'), `type HeldStart = any;\n${ fnOf(read('conversations.ts'), 'export async function whileHeld') }`);
  try {
    return (await import(pathToFileURL(path.join(dir, 'while.ts')).href)).whileHeld;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('plan 8.7: a second press while a start is held starts no second loop and no second conversation, in the drawer and the Assistant', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse(UNTIL) - 120_000 });
  const whileHeld = await realWhileHeld();
  const { updateWords } = await import('../chat-state.mjs');

  for (const file of ['components/GlobalConversations.vue', 'components/AgentPanel.vue']) {
    const method = cut(read(file), '    async startNew(cli = \'\', launch = {}) {', '\n    },\n').trim().replace(/,$/, '');
    let tries = 0;
    const startAgentSession = async() => {
      tries++;
      if (tries < 3) {
        throw Object.assign(new Error('held'), { notYet: 'held', busy: 1, until: UNTIL, retryAfter: 10 });
      }

      return `p-fake-${ tries }`;
    };
    const startNew = new Function('requireSetup', 'whileHeld', 'startAgentSession', 'updateWords', 'conversationLabel', `return ({ ${ method } }).startNew;`)(
      async() => true, whileHeld, startAgentSession, updateWords, (id) => id,
    );
    const page = {
      choosing: true, starting: false, startHeld: '', error: '', sessions: [], optimisticIds: [], opened: [],
      open(s) {
        this.opened.push(s.id);
      },
      show(id) {
        this.opened.push(id);
      },
      addTab(id) {
        this.sessions.push({ id });
      },
    };
    const first = startNew.call(page, 'claude');

    await flushAll();
    assert.equal(page.startHeld, updateWords('start', { busy: 1, until: UNTIL }), `${ file }: UP-4 while held`);
    await startNew.call(page, 'claude');
    t.mock.timers.tick(10_000);
    await flushAll();
    await startNew.call(page, 'claude');
    t.mock.timers.tick(10_000);
    await flushAll();
    await first;
    assert.equal(tries, 3, `${ file }: one loop, its own tries alone`);
    assert.deepEqual(page.opened, ['p-fake-3'], `${ file }: one conversation`);
    assert.equal(page.sessions.length, 1);
    assert.equal(page.startHeld, '', 'cleared once it goes');
  }
  assert.match(read('components/AgentPanel.vue'), /<NewConversationModal\n\s+v-if="choosing"\n\s+:initial-cli="defaultCli"\n\s+:busy="!!startHeld"\n\s+:held="startHeld"/, 'the Assistant\'s Start is busy while held');
});

test('plan 8.7: the rail\'s + and Open conversation are busy for the whole held start, so a second press starts nothing', () => {
  const rail = read('components/WorkspaceRail.vue');

  for (const [head, guard, set, clear] of [
    ['    async newConversation(', 'if (this.starting) {\n        return;\n      }', 'this.starting = true;', 'this.starting = false;'],
    ['    async resumeConversation(conversation) {', 'if (this.resuming) {\n        return;\n      }', 'this.resuming = conversation.id;', 'this.resuming = \'\';'],
  ]) {
    const body = cut(rail, head, '\n    },\n');
    const loop = body.indexOf('await whileHeld(');

    assert.ok(body.indexOf(guard) >= 0 && body.indexOf(guard) < body.indexOf(set), `${ head.trim() }: a press while one goes returns`);
    assert.ok(body.indexOf(set) < loop && loop < body.indexOf(clear), `${ head.trim() }: busy from before the held loop to after it`);
    assert.equal(body.split(clear).length - 1, 1, `${ head.trim() }: not busy again until it is over`);
    assert.match(body.slice(body.lastIndexOf('} finally {')), new RegExp(clear.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'cleared only once it is over');
  }
});
