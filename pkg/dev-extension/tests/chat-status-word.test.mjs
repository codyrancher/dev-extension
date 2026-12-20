// The chat's status row says one state word for the work beside the conversation, never its counts or titles,
// so the row is one length whatever runs and nothing in it moves while the person scrolls on a phone (the person,
// 2026-11-28: "instead of specifying the task info beside the show link, just indicate the state, working").
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const show = () => import(pathToFileURL(path.join(root, 'subagent-show.mjs')).href);

const agent = (state, id = state) => ({ id, kind: 'agent', state, name: `Agent ${ id }` });
const shell = (state, id = state) => ({ id, kind: 'bash', state, name: `Shell ${ id }` });

test('the word is Working while anything is going, a subagent asking the person included, and Done once nothing is', async() => {
  const { stripState, STRIP_STATE_RESERVE } = await show();

  for (const state of ['working', 'starting', 'waiting']) {
    assert.deepEqual(stripState([agent('done', 'd'), agent(state)]), {
      word: 'Working', live: true, icon: 'icon-spinner', tone: 'working', spin: true
    }, state);
  }
  for (const rows of [[agent('done')], [agent('done', 'a'), agent('failed'), shell('stopped')], [], null]) {
    assert.deepEqual(stripState(rows), {
      word: 'Done', live: false, icon: 'icon-checkmark', tone: 'muted', spin: false
    }, JSON.stringify(rows));
  }
  assert.equal(STRIP_STATE_RESERVE, 'Working', 'the slot is as wide as the longer word');
  assert.ok(STRIP_STATE_RESERVE.length >= 'Done'.length);
});

test('Show is named for what it opens, with the counts the row leaves out', async() => {
  const { showLabel } = await show();
  const six = [agent('working', 'w1'), shell('working', 'w2'), agent('waiting', 'q'), agent('failed', 'f'), agent('done', 'd1'), agent('done', 'd2')];

  assert.equal(showLabel(six, false), 'Show the 6 tasks, 2 working, 1 needs you, 1 failed, 2 done');
  assert.equal(showLabel([agent('working', 'a'), agent('starting', 'b')], false), 'Show the 2 subagents, 2 working');
  assert.equal(showLabel([agent('waiting', 'a'), agent('waiting', 'b')], false), 'Show the 2 subagents, 2 need you');
  assert.equal(showLabel([agent('done', 'a'), shell('done', 'b')], false), 'Show the 2 tasks, all done');
  assert.equal(showLabel([agent('done')], false), 'Show the 1 subagent, all done');
  assert.equal(showLabel([agent('done', 'a'), agent('stopped')], false), 'Show the 2 subagents, 1 done, 1 stopped');
  assert.equal(showLabel(six, true), 'Hide the tasks');
  assert.equal(showLabel([agent('working')], true), 'Hide the subagents');
  assert.equal(showLabel(undefined, false), 'Show the 0 subagents');
});

test('the opened list starts with the counts', async() => {
  const { stripCounts } = await show();

  assert.equal(stripCounts([agent('working', 'a'), agent('done', 'b'), agent('done', 'c')]), '3 subagents · 1 working · 2 done');
  assert.equal(stripCounts([agent('done', 'a'), shell('done', 'b')]), '2 tasks · all done');
  assert.equal(stripCounts([shell('failed')]), '1 task · 1 failed');
  const strip = source('components/chat/SubagentStrip.vue');

  assert.match(strip, /data-testid="subagent-strip-list"[\s\S]*?<Stack gap="1">\n\s*<UiText size="xs" tone="muted" data-testid="subagent-strip-counts">\{\{ counts \}\}<\/UiText>\n\s*<Box v-for="r in list"/);
});

test('ChatPane\'s row: one unified working indicator for the conversation and its subagents, a link when subagents are working, Stop beside it', async() => {
  const { workingLabel } = await show();
  const pane = source('components/ChatPane.vue');
  const row = pane.slice(pane.indexOf('data-testid="chat-status-row"'), pane.indexOf('&#8593; mine'));

  assert.equal(workingLabel({ since: '2026-11-29T21:00:00Z', now: Date.parse('2026-11-29T21:02:04Z') }), 'Working for 2m 04s');
  assert.equal(workingLabel({ since: '', rows: [{ state: 'working', startedAt: '2026-11-29T21:01:30Z' }], now: Date.parse('2026-11-29T21:02:00Z') }), 'Working for 30s');
  assert.equal(workingLabel({ since: '', rows: [] }), 'Working');
  // `v-else`: a question's own word takes the work word's place while it is open (chat-ask-inline.test.mjs).
  assert.match(row, /<Row\n\s*v-else-if="view === 'main' && anyWorking"\n\s*gap="2"\n\s*align="center"\n\s*role="status"\n\s*data-testid="chat-status-work"\n\s*>\n\s*<UiDot\n\s*tone="working"\n\s*pulse\n\s*\/>\n\s*<UiButton\n\s*v-if="hasWorkingSubagents"\n\s*variant="link"\n\s*size="xs"\n\s*:aria-label="showName"\n\s*:aria-expanded="String\(stripOpen\)"\n\s*:aria-controls="stripListId"\n\s*data-testid="subagent-strip-open"\n\s*@click="toggleStrip"\n\s*>\n\s*\{\{ workingWords \}\}\n\s*<\/UiButton>\n\s*<UiText\n\s*v-else\n\s*size="sm"\n\s*tone="muted"\n\s*data-testid="subagent-strip-summary"\n\s*>\n\s*\{\{ workingWords \}\}\n\s*<\/UiText>\n\s*<\/Row>/);
  assert.ok(row.indexOf('data-testid="chat-status-work"') < row.indexOf('data-testid="chat-stop"'), 'the working indicator, then Stop');
  assert.ok(row.indexOf('data-testid="chat-stop"') < row.indexOf('data-testid="chat-status-state"'), 'then what the conversation itself is doing');
  assert.doesNotMatch(row, /stripLine|stripWords|\.text \}\}/, 'no counts or titles in the row');
  assert.doesNotMatch(pane, /open the terminal\s*</, 'the Terminal/Chat switch is the way to the terminal');
  assert.doesNotMatch(pane, /title="Answer it in the terminal"/);
  assert.doesNotMatch(pane.slice(pane.indexOf('statusLeft() {'), pane.indexOf('viewedRow() {')), /'waiting'/, 'the waiting phase puts nothing in the row: an open card does, with its own word');
  assert.match(pane, /workingWords\(\) \{\n\s*return workingLabel\(/);
  // What is left of the line takes the rest of the left and truncates, its whole words in the title; an error is a note under it.
  assert.match(row, /<Box\n\s*v-if="\(signedOut && isClaude\) \|\| pasting \|\| (?:reconnecting \|\| )?(?:connecting \|\| )?restingShown \|\| goneShown"\n\s*fill\n\s*>/);
  // "Not running" is the pane gone, once a poll and CLI have settled, except between a restart's rest and its start (chat-restart.mjs).
  assert.match(pane, /goneShown\(\) \{\n\s*return !!\(this\.polledAt && this\.cliKnown && this\.pane\.gone\) && this\.restart\.step !== 'restarting'(?: && !this\.reconnecting)?;/);
  assert.match(row, /v-else-if="pasting"\n\s*size="sm"\n\s*tone="muted"\n\s*truncate\n\s*:title="pasting"/);
  assert.match(row, /truncate\n\s*:title="`\$\{ agentName \} is resting\. Sending a message wakes it\.`"\n\s*data-testid="chat-resting"/);
  assert.match(row, /v-if="signedOut && isClaude"\n\s*size="sm"\n\s*tone="error"\n\s*data-testid="chat-signed-out"\n\s*>\n\s*\{\{ signinChat\.line \}\}/, 'signed out is said first, in plain words (C8)');
  assert.doesNotMatch(row, /v-else-if="error"/, 'an error is not squeezed into the row: it is a note under the controls');
  assert.match(pane, /<UiText\n\s*v-if="error"\n\s*size="sm"\n\s*tone="error"\n\s*data-testid="chat-error"\n\s*>/);
  assert.match(row, /v-if="signedOut && isClaude"[\s\S]*?data-testid="chat-signin"\n\s*@click="login"/, 'Sign in opens the sign-in sheet');
  // The controls on the right are unchanged.
  for (const control of ['&#8593; mine', '&#8595; mine', '&#8681; bottom', 'moveCaret(-1)']) {
    assert.ok(pane.includes(control), control);
  }
});

test('the strip\'s own line, in the inline chats, says the same unified working indicator', () => {
  const strip = source('components/chat/SubagentStrip.vue');

  assert.match(strip, /<Row gap="2" align="center" role="status" data-testid="subagent-strip-summary">\n\s*<UiDot tone="working" pulse \/>\n\s*<UiButton\n\s*v-if="hasWorkingSubagents"\n\s*ref="toggle"/);
  assert.doesNotMatch(strip, /stripLine|waiting\?: boolean/, 'no counts on the line, and nothing left to say about the CLI waiting');
  assert.match(strip, /const showName = computed\(\(\) => showLabel\(props\.rows, open\.value\)\);/);
});

test('UiText `reserve`: the words and the reserved words share one grid cell, the reserved ones hidden and never read', () => {
  const text = source('ui/base/UiText.vue');

  assert.match(text, /reserve: \{\n\s*type: {4}String,\n\s*default: '',/);
  assert.match(text, /<template v-if="reserve">\n\s*<span class="ui-text__shown"><slot \/><\/span>\n\s*<span\n\s*class="ui-text__reserve"\n\s*aria-hidden="true"\n\s*>\{\{ reserve \}\}<\/span>\n\s*<\/template>\n\s*<slot v-else \/>/);
  assert.match(text, /&--reserve \{\n\s*display: {5}inline-grid;\n\s*white-space: nowrap;\n\s*flex-shrink: 0;\n\s*\}/);
  assert.match(text, /&__shown,\n\s*&__reserve \{\n\s*grid-area: 1 \/ 1;\n\s*\}/);
  assert.match(text, /&__reserve \{\n\s*visibility: hidden;\n\s*\}/, 'hidden: out of the accessibility tree and innerText');
  const catalog = JSON.parse(source('ui/catalog.json'));

  assert.ok(catalog.base.UiText.props.includes('reserve'));
});
