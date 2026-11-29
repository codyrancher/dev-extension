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

test('ChatPane\'s row: the word in its reserved slot, Show after it, no counts, titles or terminal link', () => {
  const pane = source('components/ChatPane.vue');
  const row = pane.slice(pane.indexOf('data-testid="chat-status-row"'), pane.indexOf('&#8593; mine'));

  assert.match(row, /<Row\n\s*v-if="view === 'main' && subagents\.length"\n\s*gap="2"\n\s*align="center"\n\s*role="status"\n\s*data-testid="chat-status-work"\n\s*>\n\s*<UiIcon\n\s*:name="stripWord\.icon"\n\s*size="sm"\n\s*:tone="stripWord\.tone"\n\s*:spin="stripWord\.spin"\n\s*\/>\n\s*<UiText\n\s*size="sm"\n\s*:tone="stripWord\.tone"\n\s*:reserve="stripReserve"\n\s*data-testid="subagent-strip-summary"\n\s*>\n\s*\{\{ stripWord\.word \}\}/);
  assert.ok(row.indexOf('data-testid="chat-status-work"') < row.indexOf('data-testid="subagent-strip-open"'), 'the word, then Show');
  assert.ok(row.indexOf('data-testid="subagent-strip-open"') < row.indexOf('data-testid="chat-status-state"'), 'then what the conversation itself is doing');
  assert.doesNotMatch(row, /stripLine|stripWords|\.text \}\}/, 'no counts or titles in the row');
  assert.doesNotMatch(pane, /open the terminal\s*</, 'the Terminal/Chat switch is the way to the terminal');
  assert.doesNotMatch(pane, /title="Answer it in the terminal"/);
  assert.doesNotMatch(pane.slice(pane.indexOf('statusLeft() {'), pane.indexOf('viewedRow() {')), /'waiting'/, 'a question no longer puts anything in the row');
  assert.match(pane, /stripWord\(\) \{\n\s*return stripState\(this\.subagents\);/);
  assert.match(pane, /stripReserve: \(\) => STRIP_STATE_RESERVE,/);
  // What is left of the line takes the rest of the left and truncates, its whole words in the title; an error is read whole.
  assert.match(row, /<Box\n\s*v-if="error \|\| pasting \|\| \(state\.phase === 'absent' && messages\.length\) \|\| pane\.gone"\n\s*fill\n\s*>/);
  assert.match(row, /v-else-if="pasting"\n\s*size="sm"\n\s*tone="muted"\n\s*truncate\n\s*:title="pasting"/);
  assert.match(row, /truncate\n\s*:title="`\$\{ agentName \} is resting\. Sending a message wakes it\.`"\n\s*data-testid="chat-resting"/);
  assert.match(row, /v-if="error"\n\s*size="sm"\n\s*tone="error"\n\s*>/);
  assert.match(row, /@click="login"/, '/login stays');
  // The controls on the right are unchanged.
  for (const control of ['&#8593; mine', '&#8595; mine', '&#8681; bottom', 'moveCaret(-1)']) {
    assert.ok(pane.includes(control), control);
  }
});

test('the strip\'s own line, in the inline chats, says the same word in the same slot', () => {
  const strip = source('components/chat/SubagentStrip.vue');

  assert.match(strip, /<Row gap="2" align="center" role="status" data-testid="subagent-strip-summary">\n\s*<UiIcon :name="state\.icon" size="sm" :tone="state\.tone" :spin="state\.spin" \/>\n\s*<UiText size="sm" :tone="state\.tone" :reserve="STRIP_STATE_RESERVE">\{\{ state\.word \}\}<\/UiText>\n\s*<\/Row>\n\s*<UiButton\n\s*ref="toggle"/);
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
