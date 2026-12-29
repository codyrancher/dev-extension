// Where the chat draws the work running beside a conversation: the chip in the view switch's row,
// the capped live strip under the working row, the panel, the launch rows and the one-line
// completion notes - the same in the drawer and the inline chat.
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
  assert.doesNotMatch(pane.slice(0, strip), /data-testid="chat-stop"/, 'no duplicate working row in the transcript');
  assert.match(pane, /<Box\n\s*v-show="subagents\.length && view === 'main'"\n\s*ref="stripBox"\n\s*gutter="transcript"\n\s*compact\n\s*>\n\s*<SubagentStrip\n\s*:rows="subagents"\n\s*:turn-at="turnAt"\n\s*:max-list="stripListMax"\n\s*:open="stripOpen"\n\s*:list-id="stripListId"\n\s*lineless\n\s*viewable\n\s*listed\n\s*@view="viewSubagent"\n\s*@all="openPanel"\n\s*@update:open="closeStrip"/);
  // Its line is the status row's (below): the strip's own line is only where no host draws one.
  assert.ok(pane.indexOf('ref="stripBox"') < pane.indexOf('data-testid="chat-status-row"'), 'the list just above the status row');
  assert.doesNotMatch(pane, /data-testid="chat-subagents-toggle"/, 'no chip: the count is said in one element');
  assert.doesNotMatch(pane, /is waiting on \$\{/, 'and no box saying it again');
  // The view switch: in the header of the view the conversation is in (the person, 2026-12-05: "the terminal/chat
  // toggle needs to go into the header"), which the pane claims (conversation-head.ts); it covered the first message
  // and its Copy at the top right, and took a row of its own on a phone. A view with no header gets it above the
  // transcript, never over it.
  assert.doesNotMatch(pane, /<slot name="views" \/>/, 'not in the status row');
  const term = source('components/PodTerminal.vue');

  assert.match(term, /inject: \{ conversationHead: \{ from: CONVERSATION_HEAD, default: null \} \},/);
  assert.match(term, /this\.conversationHead\?\.claim\(\{\n\s+uid: {5}this\.\$\.uid,\n\s+session: \(\) => this\.session,\n\s+view: {4}\(\) => this\.view,\n\s+setView: \(view\) => this\.setView\(view\),/);
  assert.match(term, /<Box\n\s*v-if="!conversationHead(?: && showViewSwitch)?"\n\s*pad="1"\n\s*gutter="transcript"\n\s*compact\n\s*>/, 'no header: above the transcript, not anchored over it');
  assert.doesNotMatch(term, /top-inset|hover-reveal|coarse \?/, 'nothing floats over the first message');
  assert.doesNotMatch(term, /<template #views>/);
  assert.equal((term.match(/<UiSegmented\b/g) || []).length, 1, 'one switch');
  // The only thing over the transcript is the way back from a subagent's own.
  assert.match(pane, /<Box\n\s*v-if="view !== 'main'"\n\s*gutter="transcript"\n\s*pad="1"\n\s*compact\n\s*>\n\s*<Row\n\s*gap="2"\n\s*align="center"\n\s*data-testid="chat-subagent-bar"/);

  const turns = source('components/chat/ChatTurns.vue');

  assert.match(turns, /<SubagentStrip v-if="working \|\| subagents\?\.length" :rows="subagents \|\| \[\]" :working="working" :agent="agent \|\| 'Claude'" :turn-at="turnAt" listed @stop="emit\('stop'\)" @all="emit\('subagents', \$event\)" \/>/);
  for (const file of ['components/chat/InlineChat.vue']) {
    const text = source(file);

    assert.match(text, /const subagentRows = computed\(\(\) => chat\.subagents\.value\);/, file);
    assert.match(text, /:subagents="subagentRows"\n\s*:turn-at="chat\.turnAt\.value"/, file);
    assert.match(text, /@subagents="openSubagents"/, file);
    assert.match(text, /<SubagentPanel\n\s*:open="subagentsOpen"\n\s*:anchor="subagentsAt"\n\s*:rows="subagentRows"/, file);
    assert.doesNotMatch(text, /agentRows\.value\.filter/, `${ file }: no unbounded working rows`);
  }
});

test('design 6: the line is 24 pixels with Working for <duration>; opened, a list of at most 200 that scrolls, on fixed columns so every View lines up', () => {
  const strip = source('components/chat/SubagentStrip.vue');

  assert.match(strip, /const workingWords = computed\(\(\) => workingLabel\(\{ since: props\.turnAt \|\| '', rows: props\.rows, now: now\.value \}\)\);/);
  // One unified working indicator for the conversation and its subagents, a link when subagents are working.
  assert.match(strip, /<Box v-if="!lineless && anyWorking" min-height="24px" data-testid="subagent-strip-summary-row">\n\s+<Row gap="3" align="center">\n\s+<!--[\s\S]*?-->\n\s+<UiWorking\n\s+ref="toggle"/);
  assert.match(strip, /:aria-label="showName"/);
  assert.match(strip, /max-width="var\(--dev-prose-max\)"\n\s+data-testid="subagent-strip-list"/, 'the opened list at most 720 wide');
  assert.match(strip, /:label="workingWords"\n\s*:pressable="hasWorkingSubagents"/, 'the moving mark and its words (working-motion-design.md)');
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

test('27: the subagents are counted once, in the status row, and never in a tab\'s title (workspace-roomier.md §2.2)', async() => {
  // dev-api still counts them in the conversations document; nothing on a tab reads it.
  const { agentsListingRow } = await import(pathToFileURL(path.join(root, 'dev-api/agents-listing.mjs')).href);

  assert.equal(agentsListingRow({ id: 'agent-3', subagents: 6 }).subagents, 6);
  const tab = source('components/tabbed/ConversationTab.vue');

  assert.doesNotMatch(tab, /dev-conversation-tab-subagents|subagentCount|onConversations|⧉/);
  assert.match(tab, /<Row\n\s+gap="3"\n\s+align="center"\n\s+data-testid="dev-conversation-tab"/, 'mark, title and caret 6 apart');
  const tabbed = source('components/tabbed/ConversationTabbed.vue');

  assert.doesNotMatch(tabbed, /gap: 3px !important/);
  assert.match(tabbed, /min-height: var\(--dev-conversation-tab-row\);\n\s+height: {5}var\(--dev-conversation-tab-row\);\n\s+padding: {4}0 var\(--dev-conversation-tab-pad\);/);
  assert.match(source('design/tokens.css'), /--dev-conversation-tab-row: 42px;\n\s+--dev-conversation-tab-pad: 16px;/);
});

test('the history keeps its room: a question card is in it (chat-ask-inline.test.mjs), and the panel never covers the composer', () => {
  const pane = source('components/ChatPane.vue');

  assert.match(pane, /<Box\n\s*v-if="pane\.dialog && !cardInTurn"\n\s*data-testid="chat-dialog-box"\n\s*>\n\s*<ChatQuestion/, 'no box of its own beside the log');
  assert.match(pane, /<Box\n\s*v-if="m\.asking && pane\.dialog"\n\s*data-testid="chat-dialog-box"\n\s*>\n\s*<ChatQuestion/, 'nor in its turn');
  assert.match(pane, /ref="log"\n\s*scroll="y"\n\s*fill\n\s*gutter="transcript"/);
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
  // The box at the top of the open conversation also holds the drawer's "Reopen this panel to continue." line
  // (onboarding P3, sign-off F), so it shows for either; the banner in it is the error's, as it was.
  assert.match(panel, /v-if="\(error \|\| quietLine\) && session\.id === active"[\s\S]{0,500}<UiBanner\n\s*v-if="error"\n\s*color="error"\n\s*:label="error"\n\s*closable/);
});

test('workspace spec 8, 26: the status line is one control row (24) and its links are xs; nothing under 24; the terminal\'s state is not hung over the chat', () => {
  const strip = source('components/chat/SubagentStrip.vue');

  assert.doesNotMatch(strip, /size="small"/, 'small is 28 now: the line would be 28');
  assert.match(strip, /<UiWorking\n\s*ref="toggle"/);
  assert.match(source('ui/base/UiWorking.vue'), /&__press \{[^}]*min-height: {4}24px;/, 'its press is a control row tall');
  assert.match(source('ui/base/UiDisclosure.vue'), /min-height: {4}var\(--dev-control-row\);/, '"▸ Thinking" and "▸ N commands" at least 24');
  assert.match(source('components/PodTerminal.vue'), /v-else-if="state !== 'open' && view === 'terminal'"\n\s*anchor="bottom-right"/);
  assert.match(source('components/PodTerminal.vue'), /v-if="box && view === 'terminal'"\n\s*anchor="bottom-right"/, 'a host\'s words are terminal-only too');
});

test('workspace spec 8: one status row, one control row tall, role="status": the unified working indicator, resting, the cost; the announcer is not a status', () => {
  const pane = source('components/ChatPane.vue');
  const row = pane.slice(pane.indexOf('data-testid="chat-status-row"'), pane.indexOf('@click="login"'));

  // One unified working indicator for all agents/subagents in the status row, a link when subagents are working, Stop beside it.
  // First an open card's own word, which takes the work word's place (chat-ask-inline.test.mjs), else the work word.
  assert.match(pane, /data-testid="chat-status-row"\n\s*>\n\s*<!--[^\n]*-->\n\s*<Row\n\s*v-if="view === 'main' && asksYou"[\s\S]*?<\/Row>\n\s*<!--[\s\S]*?-->\n\s*<UiWorking\n\s*v-else-if="view === 'main' && anyWorking"/);
  assert.ok(pane.indexOf('data-testid="chat-status-work"') < pane.indexOf('data-testid="chat-status-state"'), 'the working link before the resting or error words');
  assert.match(pane, /role="status"\n\s*data-testid="chat-status-state"/);
  const status = pane.slice(pane.indexOf('data-testid="chat-status-row"'), pane.indexOf('data-testid="chat-status-work"'));

  assert.doesNotMatch(status, /sessionCost/, 'the cost is not news to read out');
  assert.match(pane, /<UiText\n\s*v-if="sessionCost"\n\s*size="xs"\n\s*tone="muted"\n\s*tabular\n\s*nowrap/, 'tabular, not mono, beside the model chip');
  assert.match(pane, /:aria-label="showName"\n\s*:aria-expanded="String\(stripOpen\)"/);
  assert.match(pane, /<Box\n\s*gutter="transcript"\n\s*pad="3"\n\s*compact\n\s*>/, '6 above and below: 36');
  assert.match(row, /:label="workingWords"/);
  assert.match(row, /data-testid="chat-resting"/);
  assert.ok(pane.indexOf('v-if="sessionCost"') > pane.indexOf("@click=\"toggleMenu('model')\""), 'the cost after the model chip');
  assert.match(pane, /data-testid="chat-status-work"\n\s*@press="toggleStrip"/);
  assert.match(pane, /querySelector\?\.\('\[data-testid="chat-status-work"\] \[data-ui-working-press\]'\)/, 'Escape gives the focus back to the words');
  assert.doesNotMatch(source('components/chat/SubagentAnnouncer.vue'), /role="status"/);
  // The strip's line is not a live region: its words tick every second. UiWorking says once that the work began.
  assert.doesNotMatch(source('components/chat/SubagentStrip.vue'), /role="status"/);
});

test('one inset around the whole conversation: no bleed, the scroller gives back its scrollbar (workspace-roomier.md, one inset)', () => {
  assert.match(source('design/tokens.css'), /--dev-transcript-inset: 16px;/);
  assert.match(source('design/mobile.css'), /--dev-transcript-inset: 10px;/);
  const box = source('ui/layout/Box.vue');

  assert.match(box, /this\.gutter === 'transcript' \? 'var\(--dev-transcript-inset, 16px\)'/);
  assert.match(box, /style\.paddingRight = `max\(0px, calc\(var\(--dev-transcript-inset, 16px\) - \$\{ this\.scrollbarWidth \}px\)\)`;/, 'the inset less the scrollbar');
  assert.match(box, /&--gutter-stable {4}\{ scrollbar-gutter: stable; position: relative; \}/);
  assert.match(box, /el\.offsetWidth - el\.clientWidth - \(parseFloat\(cs\.borderLeftWidth\) \|\| 0\) - \(parseFloat\(cs\.borderRightWidth\) \|\| 0\)/);
  assert.match(box, /&--bordered-clear {3}\{ border: 1px solid transparent; \}/);
  const pane = source('components/ChatPane.vue');

  assert.doesNotMatch(pane, /gutter="wide"|\n\s*gutter\n|\n\s*bleed\n|:bleed=/, 'every block at the one inset, nothing pulled out');
  assert.match(pane, /gutter="transcript"\n\s*inset-top\n/, 'the first turn as far below the tabs as from the sides');
  assert.match(pane, /\|\| 'clear'"/, 'a borderless turn keeps a clear 1px edge, so its text is where a bordered one\'s is');
  assert.match(pane, /gutter="transcript"\n\s*inset-bottom\n\s*compact/, 'the composer the inset above the box\'s bottom');
  assert.match(pane, /tone="surface"\n\s*bordered\n\s*pad="2"\n\s*pad-inline="0"/, 'the composer\'s placeholder at its textarea\'s own 11');
  assert.match(source('ui/base/UiDisclosure.vue'), /padding: {7}2px var\(--dev-space-1\) 2px 0;/);
});

test('a conversation\'s text fills its turn: UiRichText `transcript`, no 720 cap, 20px leading and 6px paragraphs', () => {
  const rich = source('ui/base/UiRichText.vue');

  assert.match(rich, /&\.ui-rich--size-md \{ line-height: var\(--dev-transcript-lh-md\); \}/);
  assert.match(rich, /:deep\(p\), :deep\(li\), :deep\(blockquote\), :deep\(h1\), :deep\(h2\), :deep\(h3\), :deep\(h4\), :deep\(h5\), :deep\(h6\) \{ max-width: none; \}/);
  assert.match(rich, /:deep\(p\) \{ margin-bottom: var\(--dev-space-3\); \}/);
  assert.match(rich, /:deep\(ul\), :deep\(ol\) \{ margin: var\(--dev-space-2\) 0 var\(--dev-space-3\); \}/);
  assert.match(source('design/tokens.css'), /--dev-transcript-lh-sm: 18px;\n\s+--dev-transcript-lh-md: 20px;\n\s+--dev-transcript-lh-lg: 22px;/);
});

test('the status row is one line on a phone: its words truncate rather than wrap, and a sentence is a note on its own row', () => {
  // The left takes what the controls leave; an error, a read that keeps failing and what "mine" found are notes under
  // the controls (StatusBar), read whole: beside them on a phone they were a column of a word or two a line (2026-12-03).
  const pane = source('components/ChatPane.vue');

  assert.match(pane, /<StatusBar :stack-narrow="!!lineWords \|\| \(state\.terminal && restingShown\)">\n\s*<Box\n\s*v-if="statusLeft"\n\s*fill\n\s*>/, 'the place in line, and a terminal that has the chat, alone have a line of their own there (R9)');
  assert.match(pane, /:truncate="!narrow && !keptWords"\n\s*:title="lineWords \|\| wakeWords"/, 'and is read whole: a phone has no hover');
  assert.doesNotMatch(pane, /:wrap="!!error"|:min-width="error \? '50%' : ''"/);
  assert.match(pane, /<template #controls>[\s\S]*?My messages\n[\s\S]*?&#8593;[\s\S]*?<\/template>/);
  assert.match(pane, /<template\n\s*v-if="error \|\| stale \|\| notice \|\| mineNote(?: \|\| heldNote \|\| answering)?"\n\s*#note\n\s*>/);
  const note = pane.slice(pane.indexOf('#note'), pane.indexOf('</StatusBar>'));

  for (const id of ['chat-error', 'chat-stale', 'chat-mine-note']) {
    assert.ok(note.includes(`data-testid="${ id }"`), id);
  }
  assert.match(note, /<UiText\n\s*size="xs"\n\s*tone="secondary"\n\s*>\n\s*\{\{ stale \}\}/, 'a read that keeps failing is said quietly, not in red');
  const bar = source('ui/layout/StatusBar.vue');

  assert.match(bar, /&__status \{\n\s*flex: 1 1 auto;\n\s*min-width: 0;/, 'the status truncates');
  assert.match(bar, /&__controls \{\n\s*display: flex;\n\s*flex: 0 0 auto;/, 'the controls keep their width');
  assert.match(bar, /class="ui-status-bar__note"/, 'the note is a row of its own');
  assert.match(source('components/chat/SubagentStrip.vue'), /tone="subtle"\n\s*radius="xs"/, 'the opened list on a ground that shows in both themes');
});
