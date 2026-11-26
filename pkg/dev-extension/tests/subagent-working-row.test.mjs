import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('a working subagent is said in the history, under claude\'s own working row, in every chat', () => {
  const pane = source('components/ChatPane.vue');
  const stop = pane.indexOf('data-testid="chat-stop"');
  const row = pane.indexOf('data-testid="chat-subagent-working"');

  assert.ok(stop > 0 && row > stop, 'after the main working row');
  assert.match(pane, /v-for="a in \(view === 'main' \? agentRows\.filter\(\(row\) => row\.working\) : \[\]\)"/);
  assert.match(pane, /<UiDot\n\s*tone="working"\n\s*pulse\n\s*\/>\n\s*<UiText\n\s*size="sm"\n\s*tone="muted"\n\s*truncate\n\s*>\n\s*\{\{ a\.description \|\| 'A subagent' \}\}/);
  assert.match(pane, /@click="show\(a\.id\)"\n\s*>\n\s*View/);

  const turns = source('components/chat/ChatTurns.vue');

  assert.match(turns, /<Row v-for="a in agents \|\| \[\]" :key="`working-\$\{ a\.id \}`"/);
  for (const file of ['components/focus/FocusChatBar.vue', 'components/focus/InlineChat.vue']) {
    const text = source(file);

    assert.match(text, /const workingSubagents = computed\(\(\) => chat\.agentRows\.value\.filter\(\(a\) => a\.working\)\);/, file);
    assert.match(text, /:agents="workingSubagents"/, file);
  }
});

test('the subagents dropdown says which are working: a lit dot, a Working tag, the latest line, and a way back to main', () => {
  const pane = source('components/ChatPane.vue');
  const list = pane.slice(pane.indexOf('data-testid="chat-subagents"'), pane.indexOf('name="transcript"'));

  assert.match(pane, /data-testid="chat-subagents-toggle"[\s\S]{0,200}<UiDot\n\s*v-if="workingAgents"\n\s*size="sm"\n\s*tone="working"\n\s*pulse/, 'the chip moves while any is working');
  assert.match(list, /data-testid="chat-subagent-main"/);
  assert.match(list, /v-for="a in agentRows"[\s\S]*?as="button"\n\s*tall\n\s*:current="view === a\.id"/);
  assert.match(list, /:tone="a\.working \? 'working' : 'done'"\n\s*:pulse="a\.working"/);
  assert.match(list, /\{\{ a\.working \? 'Working' : 'Idle' \}\}/);
  assert.match(list, /<template #detail>[\s\S]*?\{\{ a\.last \|\| \(a\.working \? 'Starting…' : 'Nothing said yet'\) \}\}/);
  assert.doesNotMatch(list, /<UiMenuItem/);
});
