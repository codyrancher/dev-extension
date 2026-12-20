// Next up cards v3 (nextup-cards-v3.md, 2026-11-27): one split button per card whose caret holds everything but the
// face, never the facts; the agent's status trimmed to what the person needs; the agent mark; and the Dev switcher and
// the bell pulsing, with no dot, until what they pulse for is seen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  agentLine, agentFigure, isAgentCard, nextUpRowActions, prepLineOf, snoozeChoices, AGENT_LINE_MAX, TASKS, discussionItems, agentItems, nextUp, workspaceLinkOf,
} from '../next-up.mjs';
import { inboxView } from '../inbox-items.mjs';
import { inboxStateMark, inboxStateMerge } from '../inbox-state.mjs';
import { liveDiffers, switcherPulses, SWITCHER_SEEN_MS } from '../live-differs.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(PKG, rel), 'utf8');

// What the agent in lte-issue-14099 said, as the designer's capture showed it (build 2486).
const SAID = 'I opened draft PR [rancher/dashboard#19929](https://github.com/rancher/dashboard/pull/19929) and all 22 required CI checks pass. Assigning a reviewer, ticking that box and marking it ready are left for you.\n\n**Test media comment:** posted on the PR [here](https://github.com/rancher/dashboard/pull/19929#issuecomment-7046290418), with the e2e videos first and the screenshots below. I stopped the hourly check and marked the pending-comment memory note as done.\n\n**Branch:** the two commits had been ';
const stopped = (said, title = 'Require a cluster to register before AKS import can be created') => ({
  task: 'agent-stopped', key: 'conv:c', conversation: 'c', workspace: 'lte-issue-14099', title, data: { said },
});

// ── §1.3 The agent's status sentence ──

test('agentLine: the screenshot\'s agent, in the words the person needs to act (criterion 19)', () => {
  assert.equal(agentLine(stopped(SAID)), 'I opened draft PR rancher/dashboard#19929 and all 22 required CI checks pass. Assigning a reviewer, ticking that box and marking it ready are left for you.');
  // It is the stopped agent's prep line, and its facts ("in lte-issue-14099 · 52 min") are nowhere in it.
  assert.equal(prepLineOf(stopped(SAID)).text, agentLine(stopped(SAID)));
  assert.doesNotMatch(prepLineOf(stopped(SAID)).text, /lte-|\bmin\b| · /);
});

test('agentLine: the first sentence, then the first later one that speaks to the person, else the second, capped at a word', () => {
  // Addressed later than second: joined with " … ".
  assert.equal(agentLine(stopped('Tests pass. The branch is pushed. Lint is clean. Do you want me to open the PR?')), 'Tests pass. … Do you want me to open the PR?');
  // "your" counts, and so does a question.
  assert.equal(agentLine(stopped('Done. It built. Your review is next.')), 'Done. … Your review is next.');
  assert.equal(agentLine(stopped('Done. It built. Shall I merge?')), 'Done. … Shall I merge?');
  // Nothing addressed: the second sentence.
  assert.equal(agentLine(stopped('Done. It built. It deployed.')), 'Done. It built.');
  assert.equal(agentLine(stopped('One sentence only.')), 'One sentence only.');
  assert.equal(agentLine(stopped('')), '');
  // The title repeats its first words: what follows it.
  assert.equal(agentLine(stopped('I opened draft PR #19929. The description says how to test it.', 'I opened draft PR #19929.')), 'The description says how to test it.');
  // At most AGENT_LINE_MAX characters, cut at a word, with "…".
  const long = agentLine(stopped(`${ 'word '.repeat(80) }end. You decide.`));

  assert.equal(AGENT_LINE_MAX, 240);
  assert.ok(long.length <= AGENT_LINE_MAX, String(long.length));
  assert.match(long, /word…$/);
  // A stalled workspace agent and a stuck one's fallback use it too.
  assert.equal(prepLineOf({ task: 'stalled', title: 't', why: 'Stopped here. Nothing is running. Can you look?' }).text, 'Stopped here. … Can you look?');
  assert.equal(prepLineOf({ task: 'agent-stuck', title: 't', data: { said: 'It failed. Logs are below. Your call.' } }).text, 'It failed. … Your call.');
});

// ── §3 The agent mark ──

test('agentFigure: the Dev mark on every agent waiting on the person, in the asking color, the error color when stuck', () => {
  for (const task of ['agent-plan', 'agent-permission', 'agent-question', 'agent-stopped', 'stalled']) {
    assert.deepEqual(agentFigure({ task }), { icon: 'dev-agent', tone: 'asking', label: 'Agent waiting on you' }, task);
  }
  assert.deepEqual(agentFigure({ task: 'agent-stuck' }), { icon: 'dev-agent', tone: 'error', label: 'Agent stopped on an error' });
  for (const task of ['draft-to-read', 'review-findings', 'merge', 'pr-red', 'jira-bug']) {
    assert.equal(agentFigure({ task }), null, `${ task }: its decision is not an agent's`);
  }
  // An agent's card always has a prep line for the mark to stand before: its words, else what the task is.
  for (const task of ['agent-plan', 'agent-permission', 'agent-question', 'agent-stopped', 'agent-stuck', 'stalled']) {
    assert.ok(prepLineOf({ task, data: {} })?.text, task);
  }
  assert.equal(prepLineOf({ task: 'agent-question', data: {} }).text, TASKS['agent-question'].label);
  const widget = read('components/home/widgets/NextUpWidget.vue');

  assert.match(widget, /<UiIcon\n\s+v-if="figureOf\(item\)"\n\s+:name="figureOf\(item\)\.icon"\n\s+size="xl"\n\s+:tone="figureOf\(item\)\.tone"\n\s+:label="figureOf\(item\)\.label"/);
  const icon = read('ui/base/UiIcon.vue');

  assert.match(icon, /'dev-agent': \{\n\s+viewBox: '8 13 48 48',/);
  assert.ok(icon.includes(read('ui/base/ClaudeLogo.vue').match(/d="([^"]+)"/)[1]), 'the mascot\'s own path');
  assert.match(icon, /:role="label \? 'img' : undefined"\n\s+:aria-label="label \|\| undefined"\n\s+:aria-hidden="label \? undefined : 'true'"\n\s+v-clean-tooltip="label \|\| title \|\| undefined"/);
  assert.match(icon, /&--size-xl \{ font-size: 20px; \}/);
  assert.doesNotMatch(icon, /from '\.\.\/\.\.\/components/, 'ui/ imports nothing outside itself');
});

// ── §1.1 The caret ──

test('the caret (nextup-workspace-modal.md §2.3): putting it off, then leaving; no facts, no Look closer, never the face', () => {
  const now = new Date('2026-11-27T10:00:00Z');
  const red = nextUpRowActions({ task: 'pr-red', key: 'k', workspace: 'lte-issue-1', url: 'https://github.com/x', data: { verdict: { flakesOnly: false } } }, now);

  // Open workspace first on every card with a workspace, also where the face opens it (open-workspace-brief, review round 1).
  assert.deepEqual(red.groups.map((g) => g.map((m) => m.label)), [
    ['Open workspace'],
    ['Snooze 1 hour', 'Snooze 4 hours', 'Snooze until tomorrow 9:00', 'Snooze a week', 'Done'],
    ['Open on GitHub', 'Go to the workspace page'],
  ]);
  assert.deepEqual(red.menu, red.groups.flat());
  // The screenshot's agent card: Reply, then the same caret as any card.
  const agent = nextUpRowActions(stopped(SAID), now);

  assert.equal(agent.primary.label, 'Reply');
  assert.deepEqual(agent.groups.map((g) => g.map((m) => m.label)), [['Open workspace'], ['Snooze 1 hour', 'Snooze 4 hours', 'Snooze until tomorrow 9:00', 'Snooze a week', 'Done'], ['Go to the workspace page']]);
  for (const task of Object.keys(TASKS)) {
    const { primary, menu, groups } = nextUpRowActions({ task, key: task, workspace: 'lte-issue-1', url: 'https://github.com/x', number: 1, data: {} }, now);

    assert.ok(!menu.some((m) => /Look closer|Read the|Rerun|Ask for changes/.test(m.label)), `${ task }: no in-card resolution rows`);
    assert.ok(!menu.some((m) => m.label === primary.label), `${ task }: the face is not repeated`);
    assert.ok(groups.every((g) => g.length), `${ task }: no empty group, so no divider stands alone`);
    for (const m of menu) {
      assert.ok(m.label.length <= 40, `${ task }: "${ m.label }" is one short line`);
      assert.doesNotMatch(m.label, / · |\bmin\b|lte-/, `${ task }: no facts in "${ m.label }"`);
    }
    // Every card, a conversation's too, has the four Snooze lengths and Done (the person, 2026-11-27).
    assert.equal(menu.filter((m) => String(m.id).startsWith('snooze')).length, 4, task);
    assert.ok(menu.some((m) => m.id === 'done'), `${ task } has Done`);
  }
  assert.ok(isAgentCard({ task: 'stalled' }) && snoozeChoices({ task: 'stalled' }).length === 4, 'a stalled agent is an agent card, snoozed like any');
  assert.ok(!isAgentCard({ task: 'draft-to-read' }));
});

test('the card draws one split button: its caret the menu with dividers between groups, the phone\'s sheet with no why', () => {
  const widget = read('components/home/widgets/NextUpWidget.vue');

  assert.doesNotMatch(widget, /__facts|factsLine|next-up-more|icon-actions|look-closer/);
  assert.match(widget, /if \(rows\.length && m\.group !== group\) \{\n\s+rows\.push\(\{ id: `divider-\$\{ rows\.length \}`, divider: true \}\);/);
  assert.match(widget, /const MENU_MIN = '200px';\nconst MENU_MAX = '320px';/);
  // One action button (ActionButton): on a phone its caret is a sheet of the same rows, Snooze's lengths under one.
  assert.match(widget, /:sheet="narrow"/);
  assert.match(widget, /:sheet-extra="sheetItems\(item\)"/);
  assert.match(widget, /:sheet-title="cardTitle\(item\)"/);
  assert.match(widget, /:face-disabled="!!primaryOf\(item\)\.disabled && !!buttonOf\(item\)\.face && buttonOf\(item\)\.face\.own"/);
  assert.match(widget, /:right-icon="primaryOf\(item\)\.external && buttonOf\(item\)\.face && buttonOf\(item\)\.face\.own \? 'icon-external-link' : ''"/);
  assert.match(read('components/actions/ActionButton.vue'), /<UiActionSheet\n\s+v-if="sheetOpen"\n\s+:title="sheetTitle \|\| \(button\.context \? button\.context\.name : ''\)"\n\s+:items="sheetItems"/);
  // Look first looks without starting anything: the pull request's view (a workspace is Open workspace's).
  assert.match(widget, /if \(m\.id === 'look-first'\) \{\n(\s+\/\/[^\n]*\n)*\s+if \(m\.pr\) \{\n\s+this\.openPr\(item, m\.pr, null\);/);
  // Open workspace leads the caret, above the actions, on the menu and on the phone's sheet (open-workspace-brief spec v1).
  assert.match(widget, /:lead="leadOf\(item\)"/);
  const split = read('components/SplitButton.vue');

  // `menu` rows as given: dividers kept, no dot filler, the face never among them.
  assert.match(split, /rows\(\) \{\n\s+if \(this\.extra\.length\) \{\n\s+return this\.extra;\n\s+\}/);
  assert.match(split, /:value="extra\.length \? '' : chosen\.id"/);
  assert.match(split, /:min-width="menuMin"\n\s+:max-width="menuMax"/);
  const menu = read('components/ui/SMenu.vue');

  assert.match(menu, /return this\.minWidth \|\| this\.maxWidth \? \{ minWidth: inner\(this\.minWidth\), maxWidth: inner\(this\.maxWidth\) \} : undefined;/);
  assert.match(menu, /\.s-menu__item-label \{\n\s+flex:\s+1 1 auto;\n\s+min-width:\s+0;\n\s+overflow:\s+hidden;\n\s+text-overflow: ellipsis;/);
});

// ── §2 The card at every width ──

test('the decision card is laid out by its own width: three columns at 1280, a 256 action column from 600, one under 600', () => {
  const card = read('ui/base/UiItemCard.vue');
  const stack = read('ui/base/UiDecisionStack.vue');

  assert.match(card, /container: ui-item-card \/ inline-size;/);
  assert.match(card, /grid-template-columns: minmax\(0, 1fr\) var\(--dev-card-action, 256px\);\n(\s+\/\*[^\n]*\n)?\s+grid-template-areas:\s+"body action";/);
  assert.match(card, /\.ui-item-card--decision\.ui-item-card--with-detail \.ui-item-card__frame \{ grid-template-areas: "body action" "detail action"; \}/);
  assert.match(card, /@container ui-item-card \(min-width: 1278px\) \{\n\s+\.ui-item-card--decision \.ui-item-card__frame \{\n\s+grid-template-columns: minmax\(320px, 2fr\) minmax\(0, 3fr\) auto;\n\s+grid-template-areas:\s+"title info action";\n\s+column-gap:\s+var\(--dev-space-6\);/);
  // The detail row exists only with detail: an empty one under the spanning action took 3px (measured, build 2573).
  assert.match(card, /\.ui-item-card--decision\.ui-item-card--with-detail \.ui-item-card__frame \{ grid-template-areas: "title info action" "\. detail action"; \}/);
  assert.match(card, /\.ui-item-card--decision \.ui-item-card__body \{ display: contents; \}/);
  assert.match(card, /\.ui-item-card--decision\.ui-item-card--no-info \.ui-item-card__title \{ grid-column: 1 \/ 3; \}/);
  // The figure is a 20px column 6 before the words, with a hanging indent; the clamps are 2 lines, 3 on a phone.
  assert.match(card, /&\.ui-item-card__excerpt--figure \{ grid-template-columns: 20px minmax\(0, 1fr\); \}/);
  assert.match(card, /\.ui-item-card--decision \.ui-item-card__excerpt-text \{ -webkit-line-clamp: 3; \}/);
  assert.doesNotMatch(card, /:deep\(\.ui-image\) \{ display: inline-block/, 'the inline avatar hack is gone');
  assert.doesNotMatch(card, /padding-right: 52px/, 'no lane for a ⋯');
  assert.match(read('design/tokens.css'), /--dev-card-action: 256px;/);
  // The action is the split button alone, 256 on a desktop (a confirm's Cancel under it), the card's width on a phone.
  assert.doesNotMatch(stack, /@container ui-item-card \(min-width/, 'no link beside the button at any width');
  assert.match(stack, /width:\s+var\(--dev-card-action, 256px\);/);
  assert.doesNotMatch(stack, /secondary/);
});

// ── §4.2 The Dev switcher ──

test('the Dev switcher pulses until the person has seen what live has, again for a new commit or a checkout turning dirty', () => {
  const release = { version: '0.3.862', sha: 'aaa' };
  const at = (sha, dirty) => liveDiffers({ build: { serving: 5, sha, dirty }, release }, '0.3.862');
  const dirty = at('aaa', true);

  assert.equal(dirty.fp, 'aaa|dirty');
  assert.equal(at('bbb', false).fp, 'bbb|clean');
  assert.equal(at('aaa', false).fp, '', 'nothing differs, nothing to see');
  assert.equal(switcherPulses(dirty, { seenFp: '' }), true, 'not yet seen');
  assert.equal(switcherPulses(dirty, { seenFp: 'aaa|dirty' }), false, 'seen');
  assert.equal(switcherPulses(at('aaa', true), { seenFp: dirty.fp }), false, 'another save into a dirty checkout is not new');
  assert.equal(switcherPulses(at('ccc', true), { seenFp: dirty.fp }), true, 'a new commit is');
  assert.equal(switcherPulses(at('bbb', true), { seenFp: 'bbb|clean' }), true, 'a clean checkout turning dirty is');
  assert.equal(switcherPulses(dirty, { seenFp: '', menuOpen: true }), false, 'not while the menu is open');
  assert.equal(switcherPulses(dirty, { seenFp: '', liveTab: true }), false, 'a live tab never animates');
  assert.equal(SWITCHER_SEEN_MS, 800);
  const shell = read('pages/DevShell.vue');

  assert.match(shell, /liveWhy: this\.pulse \? this\.liveDiff\.why : ''/, 'the switcher says why while Live pulses');
  assert.match(shell, /return `dev-switcher-seen\.\$\{ this\.owner \|\| 'anyone' \}`;/);
  assert.match(shell, /if \(this\.menu && fp && fp !== this\.switcherSeen\) \{\n\s+this\.switcherSeen = fp;\n\s+writeKept\(this\.switcherSeenKey, fp\);/);
  const brand = read('ui/base/UiBrandButton.vue');

  assert.doesNotMatch(brand, /::after|dev-halo/, 'no dot, pulsing or waiting');
  assert.match(brand, /&--pulse:hover,\n\s+&--pulse:focus-visible,\n\s+&--pulse\.ui-brand-button--open \{\n\s+animation: none;/);
  assert.match(brand, /\.ui-brand-button--pulse \{\n\s+animation:\s+none;\n\s+background-color: color-mix\(in srgb, var\(--dev-accent\) 14%, transparent\);\n\s+box-shadow:\s+inset 0 0 0 1px var\(--dev-accent\);/);
});

// ── §4.3 The bell ──

test('the bell: every shown item is unseen until the open panel has shown it at its fingerprint; then the count stays and the pulse goes', () => {
  const items = [
    { id: 'credential', group: 'needs', fp: 'a', title: 'Renew' },
    { id: 'announcement-x', group: 'fyi', fp: 'x:1', title: 'News' },
  ];
  const fresh = inboxView(items, {});

  assert.equal(fresh.unseen, 2);
  assert.deepEqual(fresh.shown.map((i) => i.unseen), [true, true]);
  // Opened: each is marked seen, the news read too.
  const now = 1_000;
  const marks = {
    credential:       inboxStateMark(undefined, items[0], 'seen', now),
    'announcement-x': inboxStateMark(inboxStateMark(undefined, items[1], 'seen', now), items[1], 'read', now),
  };
  const seen = inboxView(items, marks);

  assert.deepEqual(marks.credential, { fp: 'a', seen: now });
  assert.equal(seen.unseen, 0, 'the pulse goes');
  assert.equal(seen.badge, 1, 'Needs you keeps its count until fixed or dismissed');
  assert.equal(seen.fyiUnread, 0, 'the news leaves the count');
  // An item about something else is new again.
  assert.equal(inboxView([{ ...items[0], fp: 'b' }, items[1]], marks).unseen, 1);
  assert.equal(inboxView([...items, { id: 'vpn', group: 'needs', fp: 'v' }], marks).unseen, 1, 'a new item');
  // Kept like `read`: the newer of the two copies, and both times when they agree.
  assert.deepEqual(inboxStateMerge({ credential: { fp: 'a', seen: 5 } }, { credential: { fp: 'a', read: 7 } }).credential, { fp: 'a', read: 7, seen: 5 });
  const bell = read('components/InboxBell.vue');
  const pulse = bell.slice(bell.indexOf('    pulse() {'), bell.indexOf('    /** Nothing is counted until'));
  const run = (ctx) => new Function('ctx', `return (function () {${ pulse.slice(pulse.indexOf('{') + 1, pulse.lastIndexOf('}')) }}).call(ctx);`)(ctx);

  assert.equal(run({ inbox: { ready: true, open: false }, view: fresh }), true);
  assert.equal(run({ inbox: { ready: true, open: true }, view: fresh }), false, 'not while the panel is open');
  assert.equal(run({ inbox: { ready: false, open: false }, view: fresh }), false, 'not before the marks are read');
  assert.equal(run({ inbox: { ready: true, open: false }, view: inboxView([items[1]], {}) }), true, 'news alone pulses too');
  assert.equal(run({ inbox: { ready: true, open: false }, view: seen }), false);
  assert.match(bell, /:pulse="pulse"/);
  assert.match(bell, /this\.seenTimer = setTimeout\(\(\) => \{\n\s+if \(this\.inbox\.open\) \{\n\s+markInboxRead\(\);/, 'open 800ms, not a stray press');
  const inbox = read('inbox.ts');

  // One write for every item the panel showed, kept here and in the person's preferences.
  assert.match(inbox, /let value = inboxStateMark\(merged\[item\.id\], item, 'seen', now\) as Mark;/);
  assert.match(inbox, /patchPrefs\(Object\.entries\(next\)\.map\(/);
  const button = read('ui/base/UiIconButton.vue');

  assert.match(button, /&--pulse:hover:not\(:disabled\),\n\s+&--pulse:focus-visible:not\(:disabled\),\n\s+&--pulse\[aria-expanded="true"\] \{\n\s+animation: none;/);
  assert.match(button, /\.ui-icon-btn--pulse:not\(:disabled\) \{\n\s+animation:\s+none;\n\s+background-color: color-mix\(in srgb, var\(--dev-accent\) 14%, transparent\);\n\s+box-shadow:\s+inset 0 0 0 1px var\(--dev-accent\);/);
});

test('the bar pulse: 6% to 18% of the accent with a 3px halo every 2.4s, never opacity or a filter', () => {
  const tokens = read('design/tokens.css');
  const frames = tokens.slice(tokens.indexOf('@keyframes dev-unseen-bar {'), tokens.indexOf('\n}\n', tokens.indexOf('@keyframes dev-unseen-bar {')));

  assert.match(frames, /0%,\n\s+100% \{\n\s+background-color: color-mix\(in srgb, var\(--dev-accent\) 6%, transparent\);\n\s+box-shadow:\s+0 0 0 0 color-mix\(in srgb, var\(--dev-accent\) 0%, transparent\);/);
  assert.match(frames, /50% \{\n\s+background-color: color-mix\(in srgb, var\(--dev-accent\) 18%, transparent\);\n\s+box-shadow:\s+0 0 0 3px color-mix\(in srgb, var\(--dev-accent\) 35%, transparent\);/);
  assert.doesNotMatch(frames, /opacity|filter/);
});

// ── conversation-unread.md: one card per workspace with conversations that need the person ──

test('unread conversations: one card per workspace, "Answer the agent\'s question" while one waits, the agent\'s words, the conversation\'s own link', () => {
  const now = Date.now();
  const t = (min) => new Date(now - min * 60_000).toISOString();
  const conversations = [
    { id: 's1', workspace: 'lte-pr-5', state: 'idle', event: 'Stop', said: 'Checked it. The guard is right. Do you want me to reply?', changedAt: t(30) },
    { id: 's2', workspace: 'lte-pr-5', state: 'input', question: { questions: [{ question: 'Which branch should I use?' }] }, said: 'x', changedAt: t(10) },
    { id: 's3', workspace: 'lte-pr-6', state: 'idle', event: 'Stop', said: 'Done. Nothing else to change.', changedAt: t(20) },
  ];
  const discussions = { 'rancher/dashboard#5:11': { session: 's1' }, 'rancher/dashboard#5:12': { session: 's2' }, 'rancher/dashboard#6:rd3': { session: 's3' } };
  const items = discussionItems(conversations, { discussions, seenSince: now - 3600_000 });

  assert.deepEqual(items.map((i) => [i.key, i.task]), [['discussion:lte-pr-5', 'discussion-question'], ['discussion:lte-pr-6', 'discussion-done']]);
  const [ask, done] = items;

  assert.equal(nextUpRowActions(ask).primary.label, 'Answer the agent\'s question');
  assert.equal(prepLineOf(ask).text, 'Which branch should I use?');
  assert.ok(agentFigure(ask), 'the agent mark before its words');
  // The unread state's own link: the conversation itself, which the workspace lands on whatever its stage.
  assert.deepEqual(workspaceLinkOf(ask), { open: 'conversation', focus: 's2' });
  assert.deepEqual(nextUpRowActions(done).primary, {
    id: 'open', label: 'Read the discussion', rule: 'workspace', link: { open: 'conversation', focus: 's3' },
  });
  assert.equal(prepLineOf(done).text, 'Done. Nothing else to change.');
  assert.equal(done.url, 'https://github.com/rancher/dashboard/pull/6');
  assert.ok(nextUpRowActions(done).menu.some((m) => m.label === 'Open on GitHub'), 'its PR on GitHub, from the caret');
  assert.ok(nextUpRowActions(ask).menu.some((m) => m.id === 'done'), 'Done on a question: handled as of now, back on a new one');
  // A discussion is never an agent card of its own as well, and a conversation an agent card shows is not repeated.
  assert.deepEqual(agentItems(conversations, { discussions, now }), []);
  assert.deepEqual(discussionItems(conversations, { discussions, seenSince: now - 3600_000, covered: new Set(['s1', 's2']) }).map((i) => i.key), ['discussion:lte-pr-6']);
  // A question ranks with the agents asking; a result with a stopped agent.
  assert.equal(nextUp(items).items[0].task, 'discussion-question');
});

test('unread conversations: read goes, a new agent turn comes back, a question stays until answered, nothing from before the marks began (criteria 3 to 5)', () => {
  const now = Date.now();
  const t = (min) => new Date(now - min * 60_000).toISOString();
  const since = now - 3600_000;
  const result = { id: 's1', workspace: 'lte-pr-5', state: 'idle', event: 'Stop', said: 'Here is what I found.', changedAt: t(20) };
  const asking = { id: 's2', workspace: 'lte-pr-7', state: 'input', question: { header: 'Allow the edit?' }, said: '', changedAt: t(10) };
  // Both are discussions (the person's entries for them); a workspace's own tabs are agentItems' reports.
  const anchored = { 'r/d#5:1': { session: 's1' }, 'r/d#7:2': { session: 's2' } };
  const tasks = (conversations, marks = {}, seenSince = since) => discussionItems(conversations, { discussions: { ...anchored, ...marks }, seenSince }).map((i) => i.task);

  assert.deepEqual(tasks([result]), ['discussion-done'], 'unread');
  assert.deepEqual(tasks([result], { 'conv:s1': { seenAt: result.changedAt } }), [], 'read (its click wrote the mark): the card goes');
  assert.deepEqual(tasks([{ ...result, changedAt: t(1) }], { 'conv:s1': { seenAt: result.changedAt } }), ['discussion-done'], 'a new agent turn: back');
  assert.deepEqual(tasks([asking], { 'conv:s2': { seenAt: t(1) } }), ['discussion-question'], 'a click does not answer a question');
  assert.deepEqual(tasks([{ ...asking, state: 'idle', event: 'Stop', question: null, said: 'Edited.', changedAt: t(2) }], { 'conv:s2': { seenAt: t(2) } }), [], 'answered, and its reply read: gone');
  assert.deepEqual(tasks([{ ...result, state: 'working' }]), [], 'still working: nothing to read yet');
  // A discussion's answer is news for 14 days, whenever the marks began (conversation-unread.mjs DISCUSSION_LOOKBACK_MS).
  assert.deepEqual(tasks([{ ...result, changedAt: t(15 * 24 * 60) }], {}, now), [], 'older than the lookback');
  assert.deepEqual(tasks([{ ...result, state: 'gone' }]), [], 'a pane that is gone is the stuck agent\'s card, not this one');
});

test('the phone\'s sheet: one snooze length is a row of its own, several open under "Snooze…"', () => {
  const widget = read('components/home/widgets/NextUpWidget.vue');

  assert.match(widget, /\.\.\.\(snoozes\.length === 1 \? \[\{ \.\.\.row\(snoozes\[0\]\), icon: 'icon-pause' \}\] : \[\]\),/);
  assert.match(widget, /\.\.\.\(snoozes\.length > 1 \? \[\{ id: 'snooze', label: 'Snooze…'/);
});

test('the workspace modal: Back closes one layer at a time, each layer inside with an entry of its own, none left behind', () => {
  const modal = read('components/WorkspaceModal.vue');
  const dev = read('components/DevModal.vue');

  // DevModal counts the dialogs opened over a page modal; the workspace modal gives each one an entry.
  assert.match(dev, /\} else if \(modalStack\.pages > 0 && this\.depth > 0\) \{\n\s+this\.inPage = true;\n\s+modalStack\.inPage \+= 1;/);
  assert.match(modal, /'modalStack\.inPage'\(now, was\) \{/);
  // Each entry counted as a layer's (history-entry.mjs), so no Back of the modal's goes below the page's own entry.
  assert.match(modal, /window\.history\.pushState\(\{ \.\.\.historyEntryState\(window\.history\.state, 'workspaceModal', this\.token\), workspaceLayer: this\.layers \}, ''\);/);
  // Back over a layer's entry closes the top layer, as Escape does; a layer Escape closed takes its entry away.
  assert.match(modal, /window\.dispatchEvent\(new KeyboardEvent\('keydown', \{ key: 'Escape', bubbles: true \}\)\);/);
  assert.match(modal, /> this\.layers && historyEntryBack\(\)\) \{\n\s+this\.consuming \+= 1;/);
  // The dialog is named by the workspace's own title, the rail's h1 (§1.3).
  assert.match(modal, /return `\$\{ this\.railTitle \|\| this\.title/);
});

test('a pull request with no workspace: the PR view\'s own header is the modal\'s title (its title and state badge), never hidden behind one of ours', () => {
  const modal = read('components/WorkspaceModal.vue');

  assert.match(modal, /<template\n\s+v-if="name"\n\s+#title\n\s+>/, 'our title slot only for a workspace');
  assert.match(modal, /if \(!this\.name && this\.pr\) \{\n\s+return this\.title \|\| `\$\{ this\.pr\.repo \}#\$\{ this\.pr\.number \}`;/, 'never ", workspace" for a PR alone');
  assert.match(read('components/WorkspacePr.vue'), /<UiModalHead\n\s+:label="`Pull request #\$\{ number \}/, 'the PR view names the dialog once drawn');
});
