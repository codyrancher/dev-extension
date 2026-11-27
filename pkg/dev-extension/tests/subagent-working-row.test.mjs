// Where the chat draws the work running beside a conversation: the chip in the view switch's row,
// the capped live strip under the working row, the panel, the launch rows and the one-line
// completion notes - the same in the drawer, the Focus bar and the inline chat.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('D1, design 6: one status line, directly above the composer, says what is running; no chip, no box, nothing over the transcript', () => {
  const pane = source('components/ChatPane.vue');
  const strip = pane.indexOf('<SubagentStrip');
  const composer = pane.indexOf('name="composer"');

  assert.ok(strip > 0 && composer > strip && pane.slice(strip, composer).split('<SubagentStrip').length === 2, 'just before the composer');
  assert.ok(strip > pane.indexOf('data-testid="chat-stop"'), 'out of the transcript');
  assert.match(pane, /<Box\n\s*v-show="subagents\.length && view === 'main'"\n\s*ref="stripBox"\n\s*gutter="transcript"\n\s*compact\n\s*>\n\s*<SubagentStrip\n\s*:rows="subagents"\n\s*:waiting="!working && !pane\.dialog"\n\s*:turn-at="turnAt"\n\s*:max-list="stripListMax"\n\s*:open="stripOpen"\n\s*:list-id="stripListId"\n\s*lineless\n\s*viewable\n\s*listed\n\s*@view="viewSubagent"\n\s*@all="openPanel"\n\s*@update:open="closeStrip"/);
  // Its line is the status row's (below): the strip's own line is only where no host draws one.
  assert.ok(pane.indexOf('ref="stripBox"') < pane.indexOf('data-testid="chat-status-row"'), 'the list just above the status row');
  assert.doesNotMatch(pane, /data-testid="chat-subagents-toggle"/, 'no chip: the count is said in one element');
  assert.doesNotMatch(pane, /is waiting on \$\{/, 'and no box saying it again');
  // The view switch: in the row above the composer, on every screen.
  assert.match(pane, /&#8681; bottom\n\s*<\/UiChip>\n\s*<!--[^\n]*-->\n\s*<slot name="views" \/>/);
  const term = source('components/PodTerminal.vue');

  assert.match(term, /<Box\n\s*v-if="view === 'terminal'"\n\s*:anchor="coarse \? '' : 'top-right'"/, 'its own switch only over the terminal');
  assert.match(term, /<template #views>/);
  assert.equal((term.match(/v-for="v in VIEWS"/g) || []).length, 2, 'one list of views, drawn in both places');
  // The only thing over the transcript is the way back from a subagent's own.
  assert.match(pane, /<Box\n\s*v-if="view !== 'main'"\n\s*gutter="transcript"\n\s*pad="1"\n\s*compact\n\s*>\n\s*<Row\n\s*gap="2"\n\s*align="center"\n\s*data-testid="chat-subagent-bar"/);

  const turns = source('components/chat/ChatTurns.vue');

  assert.match(turns, /<SubagentStrip v-if="subagents\?\.length" :rows="subagents" :waiting="!working" :turn-at="turnAt" listed @all="emit\('subagents', \$event\)" \/>/);
  for (const file of ['components/focus/FocusChatBar.vue', 'components/focus/InlineChat.vue']) {
    const text = source(file);

    assert.match(text, /const subagentRows = computed\(\(\) => chat\.subagents\.value\);/, file);
    assert.match(text, /:subagents="subagentRows"\n\s*:turn-at="chat\.turnAt\.value"/, file);
    assert.match(text, /@subagents="openSubagents"/, file);
    assert.match(text, /<SubagentPanel\n\s*:open="subagentsOpen"\n\s*:anchor="subagentsAt"\n\s*:rows="subagentRows"/, file);
    assert.doesNotMatch(text, /agentRows\.value\.filter/, `${ file }: no unbounded working rows`);
  }
});

test('design 6: the line is 24 pixels with Show; opened, a list of at most 200 that scrolls, on fixed columns so every View lines up', () => {
  const strip = source('components/chat/SubagentStrip.vue');

  assert.match(strip, /const line = computed\(\(\) => stripLine\(props\.rows, !!props\.waiting\)\);/);
  assert.match(strip, /<Box v-if="!lineless" min-height="24px" role="status" data-testid="subagent-strip-summary">/);
  assert.match(strip, /<UiIcon v-if="line\.live" name="icon-spinner" size="sm" tone="accent" spin \/>/, 'the spinner in a tone that is 3:1 on the light theme');
  assert.match(strip, /:aria-expanded="String\(open\)"\n\s*:aria-controls="listId"/);
  assert.match(strip, /tone="subtle"\n\s*radius="xs"\n\s*pad="2"\n\s*scroll="y"\n\s*:max-height="maxList \|\| '200px'"/);
  const pane = source('components/ChatPane.vue');

  assert.match(pane, /const room = root\.clientHeight - fixed - 120 - 28;\n\n\s*this\.stripListMax = `\$\{ Math\.max\(56, Math\.min\(200, Math\.floor\(room\)\)\) \}px`;/, 'at most 200, and no more than the chat has room for');
  assert.match(pane, /toggleStrip\(\) \{\n\s*if \(!this\.stripOpen\) \{\n\s*this\.sizeStripList\(\);/);
  assert.match(strip, /<Box v-for="r in list" :key="`strip-\$\{ r\.id \}`" min-height="28px"/);
  assert.match(strip, /<Box min-width="72px" max-width="72px">/);
  assert.match(strip, /<Box min-width="48px" max-width="48px">\n\s*<Row justify="end">/);
  assert.match(strip, /@keydown\.escape\.stop="close"/);
  assert.match(strip, /All background work \(\{\{ rows\.length \}\}\)/);
  const panel = source('components/chat/SubagentPanel.vue');

  assert.match(panel, /<DevPopover\n\s*:id="panelId \|\| undefined"\n\s*align="start"\n\s*role="dialog"/);
  assert.match(panel, /scroll="y"\n\s*:max-height="maxHeight"/);
  assert.match(panel, /v-if="rows\.length > FILTER_FROM"/);
  assert.match(pane, /const body = Number\.isFinite\(top\) && Number\.isFinite\(bottom\) && bottom > top \? bottom - top : this\.\$el\?\.clientHeight \|\| 0;\n\n\s*this\.panelHeight = body \? `\$\{ Math\.max\(160, Math\.floor\(body \* 0\.6\)\) \}px` : '60vh';/, '60% of the chat body');
  assert.match(pane, /const top = this\.logEl\(\)\?\.getBoundingClientRect\(\)\.top;/);
});

test('a subagent\'s transcript has a way back that keeps the main log\'s place, and the composer says where messages go', () => {
  const pane = source('components/ChatPane.vue');

  assert.match(pane, /data-testid="chat-subagent-back"\n\s*@click="backToMain"/);
  assert.match(pane, /if \(el && was\.bottom\) \{\n\s*el\.scrollTop = el\.scrollHeight;/);
  assert.match(pane, /view !== 'main' \? 'Messages go to the main conversation'/);
  assert.match(pane, /event\.key === 'Escape' && this\.view !== 'main'/);
});

test('23: a subagent\'s completion note is one line that points to its launch, and does not repeat the report', async() => {
  const { noteOf } = await import(pathToFileURL(path.join(root, 'chat-transcript.mjs')).href);
  const n = noteOf('<task-notification>\n<task-id>a1b2c3d4e5f6a7b8c</task-id>\n<tool-use-id>toolu_9</tool-use-id>\n<status>completed</status>\n<summary>Agent "PM review of the PR view" finished</summary>\n<result>A long report.</result>\n<usage><subagent_tokens>5</subagent_tokens><tool_uses>187</tool_uses><duration_ms>2340000</duration_ms></usage>\n</task-notification>');

  assert.equal(n.text, 'PM review of the PR view finished · 39m 00s · 187 tools');
  assert.equal(n.launch, 'toolu_9');
  assert.equal(n.detail, undefined);
  assert.equal(n.tone, 'quiet');
  const failed = noteOf('<task-notification>\n<task-id>a1</task-id>\n<tool-use-id>toolu_8</tool-use-id>\n<status>failed</status>\n<summary>Agent "Fixer" failed</summary>\n<result>It broke.</result>\n</task-notification>');

  assert.equal(failed.tone, 'warning');
  assert.equal(failed.detail, 'It broke.');
  const pane = source('components/ChatPane.vue');

  assert.match(pane, /v-if="m\.launch"\n\s*variant="link"\n\s*size="small"\n\s*data-testid="chat-note-launch"\n\s*@click="toLaunch\(m\.launch\)"/);
  assert.match(pane, /<SubagentLaunch\n\s*v-for="l in launchesIn\(m\)"/);
  assert.match(source('components/chat/ChatTurn.vue'), /<SubagentLaunch v-for="l in launches"/);
});

test('agents-api sends the rows in a block of their own, before the pane\'s, and the page reads it', async() => {
  const api = source('seed/agent/state-api.mjs');

  assert.match(api, /text: await withSubagents\(await chatOfGeneration\(at\.id, at\.nonce, out\), at\.nonce, at\.cli\)/);
  assert.match(api, /text = await withSubagents\(await chatOfGeneration\(id, nonce, out\), nonce, cli\);/);
  assert.match(api, /`\$\{ text\.slice\(0, pane\) \}@@SUBAGENTS-\$\{ nonce \}\\n\$\{ block \}\\n@@ENDSUBAGENTS-\$\{ nonce \}\\n\$\{ text\.slice\(pane\) \}`/);
  assert.match(source('../../scripts/gen-seed.mjs'), /const SHARED = \[[^\]]*'subagents\.mjs'/);
  const { readFrames } = await import(pathToFileURL(path.join(root, 'chat-frames.mjs')).href);
  const n = 'abc';
  const read = readFrames(`@@FILE-${ n } /x.jsonl\n@@SUBAGENTS-${ n }\n{"rows":[{"id":"a1","state":"working"}],"turnAt":"t"}\n@@ENDSUBAGENTS-${ n }\n@@PANE-${ n }\nhello`, n);

  assert.deepEqual(read.subagents, { rows: [{ id: 'a1', state: 'working' }], turnAt: 't' });
  assert.equal(read.pane, 'hello');
  assert.equal(readFrames(`@@PANE-${ n }\nhello`, n).subagents, undefined, 'an older agents-api: the page makes its own');
});

test('a subagent asking for permission is named in the hook\'s state, so its row can say Needs you', () => {
  const hook = source('seed/chat-hook.mjs');

  assert.match(hook, /agentId: {3}String\(payload\.agent_id \|\| ''\),/);
  assert.match(hook, /if \(!isAgyHook && payload\.agent_id\) \{\n\s*event\.agentId = String\(payload\.agent_id\);/);
});

test('27: a tab says how many subagents are writing, from the listing\'s count through dev-api\'s document', async() => {
  const sh = source('seed/agent/sessions.sh');

  assert.match(sh, /\[ \$\(\(now - sm\)\) -le 90 \] && sub_live=\$\(\(sub_live \+ 1\)\)/);
  assert.match(sh, /if \[ "\$sub_wrote" -ge 0 \] && \[ "\$VERB" != states \]; then\n\s*printf '%s\\t%s\\t%s\\t%s\\t%s\\t%s\\n'/, 'a 6th column on states-all and state only: `states` stays byte for byte');
  const { parseStates, foldConversation } = await import(pathToFileURL(path.join(root, 'agent-conversations.mjs')).href);
  const { facts } = parseStates('agent-3\tyes\t2\t{"event":"Stop","at":"2026-11-27T10:00:00Z"}\t4\t6\n@@end\n');

  assert.equal(facts.get('agent-3').subLive, 6);
  const held = new Map();
  const dir = {
    id: 'agent-3', born: '2026-11-27T09:00:00Z', title: 'Live', cli: 'claude',
  };
  const first = foldConversation(held, dir, facts.get('agent-3'), { at: Date.now(), now: Date.now() });

  assert.equal(first.record.subagents, 6);
  const again = foldConversation(held, dir, { ...facts.get('agent-3'), subLive: 2 }, { at: Date.now(), now: Date.now() + 1000 });

  assert.equal(again.moved, true, 'a changed count is news for the document');
  const { agentsListingRow } = await import(pathToFileURL(path.join(root, 'dev-api/agents-listing.mjs')).href);

  assert.equal(agentsListingRow({ id: 'agent-3', subagents: 6 }).subagents, 6);
  assert.equal(agentsListingRow({ id: 'agent-3' }).subagents, 0, 'an older agents-api: none');
  const tab = source('components/tabbed/ConversationTab.vue');

  assert.match(tab, /this\.stopCounts = onConversations\(\(answer\) => \{/);
  assert.match(tab, /v-if="subagentCount"[\s\S]{0,200}:title="`\$\{ subagentCount \} subagent\$\{ subagentCount === 1 \? '' : 's' \} working`"/);
  assert.match(tab, /⧉\{\{ subagentCount \}\}/);
});

test('the history keeps its room: a question card is at most half the chat, and the panel never covers the composer', () => {
  const pane = source('components/ChatPane.vue');

  assert.match(pane, /v-if="pane\.dialog"\n\s*gutter="transcript"\n\s*pad="2"\n\s*scroll="y"\n\s*max-height="50%"/, 'and not compact: it gives way before the history does');
  assert.match(pane, /ref="log"\n\s*scroll="y"\n\s*fill\n\s*:min-height="pane\.dialog \? '120px' : ''"/);
  assert.match(pane, /<SubagentPanel[\s\S]{0,400}:sheet="false"/, 'under the chip on a phone too: a sheet along the bottom covered the composer');
});

test('24: back from a subagent\'s transcript puts the main log at the message it was on, and the focus on what opened it', () => {
  const pane = source('components/ChatPane.vue');

  assert.match(pane, /anchor\?\.dataset\.turnKey/);
  assert.match(pane, /el\.scrollTop \+= anchor\.getBoundingClientRect\(\)\.top - el\.getBoundingClientRect\(\)\.top - was\.offset;/);
  assert.match(pane, /this\.atBottom = this\.restoreTo\.bottom;\n\s*this\.show\('main'\);/, 'not followed to the bottom while it redraws');
  assert.match(pane, /\[data-subagent-open="\$\{ CSS\.escape\(was\.id\) \}"\]/);
  assert.match(pane, /was\.focus = document\.activeElement !== target;/, 'tried again until a shown control takes it');
  assert.match(source('components/chat/SubagentStrip.vue'), /:data-subagent-open="r\.id"/);
  assert.match(source('components/chat/SubagentLaunch.vue'), /:data-subagent-open="row\.id"/);
});

test('design 6, D4: an error is a closable banner at the top of the conversation; the tab bar holds tabs only', () => {
  const panel = source('components/AgentPanel.vue');
  const extras = panel.slice(panel.indexOf('#tab-row-extras'), panel.indexOf('<Tab\n'));

  assert.doesNotMatch(extras, /\{\{ error \}\}/);
  assert.match(panel, /v-if="error && session\.id === active"[\s\S]{0,120}<UiBanner\n\s*color="error"\n\s*:label="error"\n\s*closable/);
});

test('workspace spec 8, 26: the status line is one control row (24) and its links are xs; nothing under 24; the terminal\'s state is not hung over the chat', () => {
  const strip = source('components/chat/SubagentStrip.vue');

  assert.doesNotMatch(strip, /size="small"/, 'small is 28 now: the line would be 28');
  assert.match(strip, /ref="toggle"\n\s*variant="link"\n\s*size="xs"/);
  assert.match(source('ui/base/UiDisclosure.vue'), /min-height: {4}var\(--dev-control-row\);/, '"▸ Thinking" and "▸ N commands" at least 24');
  assert.match(source('components/PodTerminal.vue'), /v-if="state !== 'open' && view === 'terminal'"\n\s*anchor="bottom-right"/);
});

test('workspace spec 8: one status row, one control row tall, role="status": the subagents\' line, resting, the cost; the announcer is not a status', () => {
  const pane = source('components/ChatPane.vue');
  const row = pane.slice(pane.indexOf('data-testid="chat-status-row"'), pane.indexOf('@click="login"'));

  assert.match(pane, /<Box\n\s*fill\n\s*min-width="0"\n\s*min-height="24px"\n\s*role="status"\n\s*data-testid="chat-status-row"/);
  assert.match(row, /\{\{ stripWords\.text \}\}/);
  assert.match(row, /data-testid="chat-resting"/);
  assert.match(row, /<UiText\n\s*v-if="sessionCost"/, 'the cost always, at the end of the row, not only when nothing else is said');
  assert.match(pane, /data-testid="subagent-strip-open"\n\s*@click="toggleStrip"/);
  assert.doesNotMatch(source('components/chat/SubagentAnnouncer.vue'), /role="status"/);
  assert.match(source('components/chat/SubagentStrip.vue'), /<Box v-if="!lineless" min-height="24px" role="status"/);
});

test('workspace spec 7: one text rail at the box\'s inner left + 16 for the transcript, its rows and the composer', () => {
  assert.match(source('design/tokens.css'), /--dev-transcript-inset: 16px;/);
  const box = source('ui/layout/Box.vue');

  assert.match(box, /this\.gutter === 'transcript' \? 'var\(--dev-transcript-inset, 16px\)'/);
  assert.match(box, /style\.marginInline = `calc\(-1 \* \(\$\{ px \} \+ \$\{ this\.bordered \? '1px' : '0px' \}\)\)`;/, 'bleed: a box pulled out by its own padding and border');
  assert.match(source('ui/base/UiDisclosure.vue'), /padding: {7}2px var\(--dev-space-1\) 2px 0;/, 'chevrons on the rail');
  const pane = source('components/ChatPane.vue');

  assert.doesNotMatch(pane, /gutter="wide"|\n\s*gutter\n/, 'every row of the chat on the one rail');
  assert.match(pane, /:bleed="!\(m\.role === 'user' && look\.bubbles\)"/, 'a message\'s box pulled out, so its text is on the rail');
  assert.match(pane, /v-if="m\.role === 'note' && m\.tone === 'quiet'"\n\s*pad="1"\n\s*bleed/);
  assert.match(pane, /tone="surface"\n\s*bordered\n\s*pad="2"\n\s*bleed/, 'the composer\'s box too, so its "+" is on the rail');
});

test('the status row wraps on a phone rather than pushing the page wider than the screen', () => {
  assert.match(source('components/ChatPane.vue'), /<Row\n\s*gap="2"\n\s*align="center"\n\s*justify="between"\n\s*wrap\n\s*>\n\s*<Row\n\s*gap="2"\n\s*align="center"\n\s*fill\n\s*>\n\s*<Box\n\s*fill\n\s*min-width="0"\n\s*min-height="24px"\n\s*role="status"/);
  assert.match(source('components/chat/SubagentStrip.vue'), /tone="subtle"\n\s*radius="xs"/, 'the opened list on a ground that shows in both themes');
});
