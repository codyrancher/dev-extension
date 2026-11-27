// Next up's decision sources as sheets (decision-sources.md, the PM's A15, criteria 115-125): the footer is the
// card's decision under the card's label, opening a sheet writes nothing, no sheet draws more than 15 buttons,
// every sheet has a focus target, and its width is the one A15's table gives it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import {
  TASKS, NEXT_UP_ORDER, nextUpRowActions,
} from '../next-up.mjs';
import {
  SHEETS, SHEET_WIDTHS, SHEET_WIDTH_PROP, FILES_SHOWN, THREADS_SHOWN, CHECKS_SHOWN, POOL_SHOWN,
  sheetOf, sheetFooter, subjectOf, firstSection, hunkTail, threadRows, draftRows, sinceYourReview, mergeLines, mergeBlock, ciExcerpt, checklistOf,
  rerequestRows, latestConversation, withoutChecklist,
} from '../components/home/next-up/next-up-sheets.mjs';
import { stuckCause, STUCK_FIXES } from '../components/home/next-up/next-up-views.mjs';

const require = createRequire(import.meta.url);
const { parse } = require('@vue/compiler-sfc');
const read = (file) => fs.readFileSync(new URL(`../${ file }`, import.meta.url), 'utf8');
const view = (file) => read(`components/home/next-up/${ file }`);

/** One item per task, with the data that changes its card's label, as the widget builds them. */
function itemsPerTask() {
  const base = (task, extra = {}) => ({
    task, key: `k:${ task }`, subject: `s:${ task }`, title: `#42 Fix the thing for ${ task }`, number: 42, repo: 'rancher/dashboard', workspace: 'lte-issue-42', url: 'https://github.com/rancher/dashboard/pull/42', data: {}, ...extra,
  });
  const items = Object.keys(TASKS).map((task) => base(task));

  return [
    ...items,
    base('reply-drafts', { data: { drafts: [{ id: 1, status: 'pending' }, { id: 2, status: 'approved' }] } }),
    base('reply-drafts', { data: { drafts: [{ id: 1, status: 'approved' }, { id: 2, status: 'approved' }] } }),
    base('pr-red', { data: { verdict: { flakesOnly: true, failing: [{ name: 'e2e' }] } } }),
    base('pr-red', { data: { verdict: { flakesOnly: false, failing: [{ name: 'e2e' }] } } }),
    base('dependabot', { data: { kind: 'cleared', green: true, pr: { number: 42 } } }),
    base('dependabot', { data: { kind: 'advisory', group: {} } }),
    base('dependabot', { data: { kind: 'green', review: { verdict: 'stop' } } }),
    base('jira-bug', { data: { step: 'Reproduce', bug: { key: 'SURE-1', summary: 'Broken' } }, origin: 'bug' }),
    base('review-findings', { data: { pending: 3 } }),
    base('my-task', { number: 0, data: { task: { title: 'Write the notes' } } }),
  ];
}

// ── 117: the footer is the card's decision, labeled as the card ──

test('every sheet with a footer labels its primary exactly as the card\'s button, and runs the card\'s runner', () => {
  for (const item of itemsPerTask()) {
    const sheet = sheetOf(item, { view: 'pr' });
    const footer = sheetFooter(item, null, sheet);
    const card = nextUpRowActions(item).primary;

    if (['pick-up', 'review-findings', 'review-post'].includes(item.task)) {
      // The pool's rows are each the decision; the findings view draws its own footer (findings.md).
      assert.equal(footer, null, item.task);
      continue;
    }
    assert.ok(footer, `${ item.task } has a footer`);
    assert.equal(footer.label, card.label, `${ item.task }: the footer says what the card says`);
    // The widget hands the sheet the card's own primary: the label is that one's.
    assert.equal(sheetFooter(item, card, sheet).label, card.label);
    assert.ok(['decide', 'start', 'done', 'jump', 'view', 'fix'].includes(footer.run), item.task);
    if (card.starts) {
      assert.deepEqual([footer.run, footer.id], ['start', card.id], `${ item.task } starts what the card starts`);
    }
  }
});

test('a decision the card makes itself is the footer\'s, and a write to GitHub goes through decideNextUp\'s confirmation', () => {
  const [send] = itemsPerTask().filter((i) => i.task === 'reply-drafts' && i.data.drafts?.every((d) => d.status === 'approved'));
  const footer = sheetFooter(send);

  assert.equal(footer.run, 'decide');
  assert.equal(footer.id, 'send-replies');
  assert.deepEqual(footer.more.map((m) => m.id), ['send-rerequest', 'rerequest-only']);
  assert.equal(sheetFooter({ ...send, task: 'merge', data: {} }).id, 'merge');
  // The host passes no `confirmed` flag, so decideNextUp asks first, naming the subject (next-up-run.ts).
  const host = view('NextUpSource.vue');

  assert.doesNotMatch(host, /confirmed:/);
  assert.match(read('home/next-up-run.ts'), /const ask = \(title: string, message: string, confirmLabel: string\) => \(how\.confirmed \? Promise\.resolve\(true\) : confirmAction/);
});

test('the footer\'s primary is never disabled: busy is said, not drawn as disabled', () => {
  const host = view('NextUpSource.vue');
  const foot = host.slice(host.indexOf('#footer'));

  assert.doesNotMatch(foot, /:disabled=/);
  assert.match(foot, /ref="decide"/);
});

// ── 124: opening reads only ──

/** The calls that write: to GitHub, to dev-api's drafts, to a pane, to the person's marks. */
const WRITES = /\b(markReplyDraft|updateReplyDraft|discardReplyDraft|sendReplyDrafts|requestReviewers|amendPrReviewers|startNextUp|decideNextUp|markNextUp|startConversationPane|mergePr|approveAndMerge|submitReview|patchPrefs|\$refs\.triage\.apply|method: '(POST|PUT|PATCH|DELETE)')\b/;

/**
 * A function's body in an options-API component, from its name to its closing brace at the same indent: a
 * method (four spaces) or a lifecycle hook (two).
 */
function methodBody(text, name) {
  const hook = ['mounted', 'created', 'beforeUnmount', 'data'].includes(name);
  const pad = hook ? 2 : 4;
  const at = text.search(new RegExp(`\\n {${ pad }}(async )?${ name }\\(`));

  if (at < 0) {
    return '';
  }
  const rest = text.slice(at + 1);
  // It ends at the first closing brace at its own indent.
  const end = rest.search(new RegExp(`\\n {${ pad }}\\}`));

  return end < 0 ? rest : rest.slice(0, end + pad + 2);
}

const SHEET_FILES = ['NextUpSource.vue', 'AgentPrompt.vue', 'ScreenView.vue', 'PrSince.vue', 'PrBrief.vue', 'PrThreads.vue', 'PrDrafts.vue', 'PrChecks.vue', 'ReviewerPicker.vue', 'WorkChange.vue', 'IssueView.vue', 'JiraBugView.vue', 'PoolView.vue', 'FileRows.vue'];

test('opening a sheet writes nothing: no write in what runs on open (data, computed, watch, mounted, the reads)', () => {
  for (const file of SHEET_FILES) {
    const text = view(file);
    const script = text.slice(0, text.indexOf('</script>'));
    const open = ['mounted', 'created', 'read', 'readCode', 'land', 'tell', 'show', 'reveal'].map((name) => methodBody(script, name)).join('\n');
    const declarative = script.slice(script.indexOf('  data()'), script.indexOf('\n  methods: {'));

    assert.ok(script.indexOf('  data()') > 0 && script.indexOf('\n  methods: {') > script.indexOf('  data()'), `${ file }: data() comes before methods`);
    assert.doesNotMatch(open, WRITES, `${ file }: a method that runs on open writes`);
    assert.doesNotMatch(declarative, WRITES, `${ file }: data, computed or watch writes`);
  }
  // The host's mounted runs nothing that decides or starts: it lands the keyboard, and that is all.
  const host = methodBody(view('NextUpSource.vue'), 'mounted');

  assert.match(host, /this\.land\(\)/);
  assert.doesNotMatch(host, /\b(run|runSecondary|decide|begin|mark|step)\(/);
  // And the helper finds what it is asked for, so the checks above are not vacuous.
  assert.match(methodBody(view('PrDrafts.vue'), 'read'), /prDetail\(/);
  assert.match(methodBody(view('PrDrafts.vue'), 'mark'), /markReplyDraft\(/);
  assert.match(methodBody(view('ScreenView.vue'), 'mounted'), /this\.read\(\)/);
});

test('every write in a sheet is in a press handler, and every runner is handed the press that asked', () => {
  const handlers = new Set(['run', 'runSecondary', 'decide', 'begin', 'mark', 'fix', 'prReady', 'viewStart', 'step', 'unmark', 'markAll', 'save', 'onMenu', 'request', 'apply']);

  for (const file of SHEET_FILES) {
    const text = view(file);
    const script = text.slice(0, text.indexOf('</script>'));
    const methods = [...script.matchAll(/\n {4}(?:async )?(\w+)\([^)]*\) \{/g)].map((m) => m[1]);

    for (const name of methods) {
      if (WRITES.test(methodBody(script, name))) {
        assert.ok(handlers.has(name), `${ file }: ${ name } writes and is not a press handler`);
      }
    }
  }
  const host = view('NextUpSource.vue');

  for (const call of host.match(/(startNextUp|decideNextUp|markNextUp)\([^)]*\)/g) || []) {
    assert.match(call, /pressNow\(\)|, press[,)]/, call);
  }
});

// ── 121: at most 15 buttons ──

/** What each control draws as buttons. A tab bar is counted from its tabs below. */
const BUTTONS = {
  UiButton: 1, UiIconButton: 1, UiSplitButton: 2, UiChip: 1, UiMenu: 1, UiDisclosure: 1, button: 1,
};

/** How many times a `v-for` draws, by its source, per file: every list that holds a control is capped. */
const CAPS = {
  'FileRows.vue':       { shown: FILES_SHOWN },
  'PrThreads.vue':      { shown: THREADS_SHOWN },
  'PrChecks.vue':       { shown: CHECKS_SHOWN },
  'PoolView.vue':       { shown: POOL_SHOWN },
  'ReviewerPicker.vue': { shown: 8 },
  'AgentPrompt.vue':    { replies: 2 },
};

/** The children the template uses by name, counted with their own templates. */
const CHILDREN = { FileRows: 'FileRows.vue', StageStrip: 'StageStrip.vue' };

/**
 * InlineChat in its compact form: a prompt's options (four, as Claude's questions give at most), "Other", and
 * the box's send and attach. Measured live; the transcript is not drawn until asked for.
 */
const INLINE_CHAT = 7;

function countNodes(nodes, file) {
  let total = 0;
  let chain = null;

  const flush = () => {
    if (chain) {
      total += Math.max(...chain);
      chain = null;
    }
  };

  for (const node of nodes || []) {
    if (node.type !== 1) {
      continue;
    }
    const dir = (name) => node.props.find((p) => p.type === 7 && p.name === name);
    let n = countNode(node, file);
    const each = dir('for');

    if (each && n) {
      const source = String(each.exp?.content || '').split(/\s+in\s+/)[1]?.trim() || '';
      const cap = CAPS[file]?.[source] ?? (/\.slice\(0, (\d+)\)$/.exec(source) ? Number(/\.slice\(0, (\d+)\)$/.exec(source)[1]) : null);

      assert.ok(cap, `${ file }: a v-for over "${ source }" draws controls and has no cap`);
      n *= cap;
    }
    if (dir('if')) {
      flush();
      chain = [n];
    } else if (dir('else-if') || dir('else')) {
      (chain || (chain = [0])).push(n);
      if (dir('else')) {
        flush();
      }
    } else {
      flush();
      total += n;
    }
  }
  flush();

  return total;
}

function countNode(node, file) {
  if (node.tag === 'InlineChat') {
    return INLINE_CHAT;
  }
  if (node.tag === 'UiTabBar') {
    return 2;
  }
  if (CHILDREN[node.tag]) {
    return buttonsOf(CHILDREN[node.tag]);
  }

  return (BUTTONS[node.tag] || 0) + countNodes(node.children, file);
}

function buttonsOf(file) {
  const { descriptor } = parse(view(file));

  return countNodes(descriptor.template.ast.children, file);
}

/** The view file each body draws, for the count. */
const BODY_FILES = {
  agent: 'AgentPrompt.vue', screen: 'ScreenView.vue', since: 'PrSince.vue', brief: 'PrBrief.vue', threads: 'PrThreads.vue', drafts: 'PrDrafts.vue', checks: 'PrChecks.vue', reviewers: 'ReviewerPicker.vue', change: 'WorkChange.vue', issue: 'IssueView.vue', jira: 'JiraBugView.vue', pool: 'PoolView.vue',
};

test('no sheet draws more than 15 buttons, counting the header\'s ⋯ and × and the footer\'s', () => {
  const counted = {};

  for (const item of itemsPerTask()) {
    const sheet = sheetOf(item, { view: 'pr' });

    if (sheet.body === 'findings') {
      continue; // WorkspacePr's findings layout is its owner's, and its own criteria (101-112) count it.
    }
    const footer = sheetFooter(item, null, sheet);
    const body = BODY_FILES[sheet.body] ? buttonsOf(BODY_FILES[sheet.body]) : 0;
    const foot = footer ? (footer.more?.length ? 2 : 1) + (footer.secondary ? 1 : 0) : 0;
    const total = 2 + body + foot;

    counted[item.task] = Math.max(counted[item.task] || 0, total);
    assert.ok(total <= 15, `${ item.task }: ${ total } buttons (body ${ body }, footer ${ foot })`);
  }
  assert.ok(Object.keys(counted).length >= 25);
});

test('the counter counts: a list with controls and no cap fails, and an if-chain counts its largest branch', () => {
  const ast = parse('<template><Stack><UiButton v-if="a" /><Row v-else><UiButton /><UiButton /></Row><UiChip v-for="x in xs.slice(0, 3)" /></Stack></template>').descriptor.template.ast;

  assert.equal(countNodes(ast.children, 'X.vue'), 5);
  const uncapped = parse('<template><UiButton v-for="x in xs" /></template>').descriptor.template.ast;

  assert.throws(() => countNodes(uncapped.children, 'X.vue'), /no cap/);
});

// ── 120: a focus target on every sheet ──

test('every sheet names its focus on open, and the control it names exists', () => {
  const tasks = NEXT_UP_ORDER.flatMap((g) => g.tasks.flat()).filter((t) => t !== '*');

  for (const task of tasks) {
    const sheet = SHEETS[task];

    assert.ok(sheet, `${ task } has a sheet`);
    assert.ok(['option', 'composer', 'primary', 'body', 'self'].includes(sheet.focus), task);
    if (sheet.focus === 'body') {
      assert.match(view(BODY_FILES[sheet.body]), /data-next-up-focus/, `${ task }: ${ BODY_FILES[sheet.body] } marks its focus target`);
    }
    if (sheet.focus === 'primary') {
      assert.ok(sheetFooter({ task, number: 1, workspace: 'w', data: {} }, null, sheet), `${ task } focuses a footer it has`);
    }
    if (['option', 'composer'].includes(sheet.focus)) {
      assert.equal(sheet.body, 'agent', task);
    }
    if (sheet.focus === 'self') {
      assert.equal(sheet.body, 'findings', task);
    }
  }
  const host = view('NextUpSource.vue');

  assert.match(host, /mounted\(\) \{[\s\S]*?this\.land\(\);/);
  assert.match(host, /querySelector\?\.\('\[data-next-up-focus\]'\)/);
});

// ── 122: widths from A15's table ──

test('each sheet is 560, 720 or 900 as A15\'s table says, and UiModal draws those widths from the tokens', () => {
  const table = {
    S: ['rerequest', 'behind', 'merge', 'my-task'],
    M: ['agent-question', 'agent-plan', 'agent-permission', 'agent-stopped', 'stalled', 'review-asked', 'review-unstarted', 'needs-reviewers', 'draft-green', 'conflicts', 'thin', 'jira-urgent', 'jira-bug', 'issue-in-progress', 'issue-not-started', 'pick-up', 'dependabot'],
    L: ['agent-stuck', 'review-response', 'fix-feedback', 'changes-requested', 'reply-drafts', 'pr-red', 'no-pr', 'draft-to-read', 'review-findings', 'review-post'],
  };

  for (const [size, tasks] of Object.entries(table)) {
    for (const task of tasks) {
      assert.equal(SHEETS[task].size, size, task);
    }
  }
  assert.deepEqual(Object.keys(SHEETS).sort(), Object.values(table).flat().sort());
  assert.deepEqual(SHEET_WIDTHS, { S: 560, M: 720, L: 900 });
  assert.deepEqual(SHEET_WIDTH_PROP, { S: 'sm', M: 'md', L: 'lg' });
  const tokens = read('design/tokens.css');

  assert.match(tokens, /--dev-modal-sm: 560px;/);
  assert.match(tokens, /--dev-modal: {4}720px;/);
  assert.match(tokens, /--dev-modal-lg: 900px;/);
  const modal = read('components/DevModal.vue');

  assert.match(modal, /&--w-sm &__panel \{ width: var\(--dev-modal-sm\); \}/);
  assert.match(modal, /&--w-md &__panel \{ width: var\(--dev-modal\); \}/);
  assert.match(modal, /&--w-lg &__panel \{ width: var\(--dev-modal-lg\); \}/);
  assert.match(modal, /max-height: min\(860px, calc\(100vh - 72px\)\);/);
  assert.match(view('NextUpSource.vue'), /:width="width"/);
});

// ── 116, 118, 119: header, tabs, no facts card ──

test('the title is the subject, never a button label or an id', () => {
  const bad = /^#\d|^lte-|^(Reply|Answer|Fix CI|Start fix|Mark \d+ good)$/;

  for (const item of itemsPerTask()) {
    assert.doesNotMatch(subjectOf(item), bad, item.task);
  }
  assert.equal(subjectOf({ title: '#19799 Add RcProgressBar' }), 'Add RcProgressBar');
  assert.equal(subjectOf({ title: 'SURE-1234 Login fails', origin: 'bug', data: { bug: { summary: 'Login fails' } } }), 'Login fails');
  assert.equal(subjectOf({ title: 'lte-issue-1', workspace: 'lte-issue-1' }), 'The agent in lte-issue-1');
  assert.equal(subjectOf({ title: 'Drawer conversation abc', workspace: '' }), 'Drawer conversation abc');
});

test('the header holds the subject, ⋯ and × only: no subtitle, no head links, no context row', () => {
  const host = view('NextUpSource.vue');
  const template = host.slice(host.indexOf('<template>'));

  assert.doesNotMatch(template, /next-up-source-context|#head|:subtitle=/);
  assert.match(template, /menu-always/);
  assert.match(host, /id: 'leave', label: 'Go to the workspace page'/);
  assert.match(host, /'Open in Jira ↗' : 'Open on GitHub ↗'/);
  // WorkspacePr only for findings: every other PR sheet is a slim view of reads.
  assert.match(template, /<WorkspacePr\n\s+v-if="body === 'findings'"/);
  assert.equal((template.match(/<WorkspacePr/g) || []).length, 1);
});

test('tabs only where the decision reads two sources: re-review and the draft', () => {
  const withTabs = SHEET_FILES.filter((file) => /<UiTabBar/.test(view(file)));

  assert.deepEqual(withTabs.sort(), ['PrBrief.vue', 'PrSince.vue']);
  const brief = view('PrBrief.vue');
  const tabs = brief.slice(brief.indexOf('<UiTabBar') - 200, brief.indexOf('<UiTabBar'));

  assert.match(tabs, /mode === 'draft'/);
});

test('no body draws the PR facts card\'s words', () => {
  const facts = /wants to merge|milestone|assigned to|Merging is blocked|J and K|Ship It|Review \/ Respond/i;

  for (const file of SHEET_FILES.filter((f) => f !== 'NextUpSource.vue')) {
    const text = view(file);
    const template = text.slice(text.indexOf('<template>'));

    assert.doesNotMatch(template.replace(/<!--[\s\S]*?-->/g, ''), facts, file);
  }
});

// ── The pure halves of the slim views ──

test('a description\'s first section, and the commented code\'s last six rows', () => {
  assert.deepEqual(firstSection('### Summary\nFixes #1\n\n### Changes\n- a\n- b\n- c\n### Tests\nx', 10), { text: '### Summary\nFixes #1\n\n### Changes\n- a\n- b\n- c', more: true });
  assert.equal(firstSection(Array.from({ length: 30 }, (_, i) => `line ${ i }`).join('\n'), 12).text.split('\n').length, 12);
  const tail = hunkTail('@@ -1,8 +1,9 @@\n a\n b\n c\n-d\n+e\n+f\n g\n h', 6);

  assert.equal(tail.length, 6);
  assert.deepEqual(tail.map((r) => r.kind), ['ctx', 'del', 'add', 'add', 'ctx', 'ctx']);
  assert.equal(tail[5].marked, true);
  assert.equal(tail.filter((r) => r.marked).length, 1);
});

test('threads, drafts and what changed since a review come off the pull request\'s own data', () => {
  const detail = {
    viewer: 'me',
    meta:   { author: 'dev' },
    reviews: [{ author: 'me', state: 'COMMENTED', submittedAt: '2026-11-20T00:00:00Z' }, { author: 'rev', state: 'CHANGES_REQUESTED', submittedAt: '2026-11-19T00:00:00Z' }],
    commits: [{ sha: 'aaaaaaa1', message: 'old', date: '2026-11-19T00:00:00Z' }, { sha: 'bbbbbbb2', message: 'new one\n\nbody', date: '2026-11-21T00:00:00Z' }],
    reviewComments: [
      { id: 10, path: 'a.js', line: 4, author: 'rev', body: 'one\ntwo\nthree\nfour', diffHunk: '@@ -1,2 +1,2 @@\n x\n+y', createdAt: '2026-11-18T00:00:00Z' },
      { id: 11, path: 'a.js', line: 4, author: 'dev', body: 'fixed', inReplyTo: 10, createdAt: '2026-11-22T00:00:00Z' },
    ],
    discussion:  [{ id: 20, author: 'dev', body: 'pushed', createdAt: '2026-11-22T01:00:00Z' }],
    replyDrafts: [{ id: 5, in_reply_to: 10, body: 'Thanks', status: 'pending' }],
    threads:     [{ resolved: false }],
  };
  const since = sinceYourReview(detail);

  assert.deepEqual(since.commits.map((c) => c.line), ['new one']);
  assert.deepEqual(since.replies.map((r) => r.id), ['11', '20']);
  const [draft] = draftRows(detail);

  assert.equal(draft.author, 'rev');
  assert.equal(draft.said.text, 'one\ntwo\nthree');
  assert.equal(draft.place, 'a.js:4');
  assert.equal(draft.code.at(-1).marked, true);
  const rows = threadRows([{ commentId: 10, path: 'a.js', line: 4, author: 'rev', body: 'one\ntwo\nthree', resolved: false }, { commentId: 11, resolved: true }], detail);

  assert.equal(rows.length, 1);
  assert.equal(rows[0].text, 'one\ntwo');
  assert.deepEqual(rerequestRows(detail), [{ who: 'me', answered: 2 }, { who: 'rev', answered: 2 }]);
});

test('merge says what blocks it, CI opens at its assertion, and a checklist is read off the description', () => {
  const ok = mergeLines({ pr: { checks: { total: 41, failing: 0, pending: 0 }, mergeState: 'CLEAN' }, detail: { threads: [] }, approvals: [{ author: 'rak' }] });

  assert.deepEqual(ok.map((l) => l.text), ['Approved by @rak', '41 checks pass', 'No conflicts']);
  assert.equal(mergeBlock(ok), null);
  const blocked = mergeLines({ pr: { checks: { total: 41 } }, detail: { threads: [{ resolved: false }] }, approvals: [{ author: 'rak' }] });

  assert.deepEqual(mergeBlock(blocked), { id: 'threads', label: 'Resolve 1 thread first' });
  const log = ciExcerpt({ text: Array.from({ length: 40 }, (_, i) => `l${ i }`).join('\n'), hits: [20], at: 851 });

  assert.equal(log.rows.length, 15);
  assert.equal(log.rows[log.at].marked, true);
  assert.equal(log.rows[log.at].new, 870);
  assert.deepEqual(checklistOf('- [x] Linked\n- [ ] Tested\ntext'), [{ id: 0, text: 'Linked', done: true }, { id: 1, text: 'Tested', done: false }]);
  // Outside draft-green the checklist is not drawn: the template's words ("has a Milestone") are not the decision's.
  assert.equal(withoutChecklist('### Summary\nFixes #1\n### Checklist\n- [x] The PR has a Milestone\n### After\nok\n- [ ] stray'), '### Summary\nFixes #1\n### After\nok');
  assert.equal(latestConversation([{ id: 'a', workspace: 'w', changedAt: '2026-01-01' }, { id: 'b', workspace: 'w', changedAt: '2026-02-01' }], 'w'), 'b');
});

test('a sheet without what its view reads falls back to the item\'s own words', () => {
  assert.equal(sheetOf({ task: 'no-pr', workspace: '' }).body, 'task');
  assert.equal(sheetOf({ task: 'merge', number: 0 }).body, 'task');
  assert.equal(sheetOf({ task: 'agent-stopped' }, { view: 'task' }).body, 'task');
  assert.equal(sheetOf({ task: 'fix-feedback', number: 3 }, { view: 'chat' }).body, 'conversation');
  assert.equal(sheetFooter({ task: 'fix-feedback', number: 3 }, { id: 'open-started', label: 'Open it' }), null);
});

// ── The grade's round 7 (pm-mywork, /tmp/pm-mywork/r7) ──

test('a stuck agent\'s footer is the fix for its cause: Sign in, Restart the agent, or Open the terminal', () => {
  const stuck = (data) => ({ task: 'agent-stuck', conversation: 'c1', workspace: 'lte-x', title: 'x', data });

  assert.equal(stuckCause({ notification: 'Its sign-in expired' }), 'signin');
  assert.equal(stuckCause({}, 'Invalid API key · Please run /login'), 'signin');
  assert.equal(stuckCause({ event: 'StopFailure' }), 'crash');
  assert.equal(stuckCause({ state: 'gone' }), 'crash');
  assert.equal(stuckCause({}, 'Traceback (most recent call last):'), 'crash');
  assert.equal(stuckCause({ notification: 'Usage limit reached' }), 'unknown');
  // A sign-in wall wins over a crash: a restart would stop at the same wall.
  assert.equal(stuckCause({ event: 'StopFailure' }, 'OAuth token has expired'), 'signin');
  assert.deepEqual(Object.values(STUCK_FIXES).map((f) => f.label), ['Sign in', 'Restart the agent', 'Open the terminal']);

  const sheet = sheetOf(stuck({}), { view: 'screen' });

  assert.deepEqual([sheetFooter(stuck({ notification: 'Its sign-in expired' }), null, sheet).label, sheetFooter(stuck({ notification: 'Its sign-in expired' }), null, sheet).run], ['Sign in', 'fix']);
  assert.equal(sheetFooter(stuck({ event: 'StopFailure' }), null, sheet).label, 'Restart the agent');
  // A workspace's terminal is on its page, and the button says so, as the card's does.
  assert.equal(sheetFooter(stuck({}), null, sheet).label, 'Go to the workspace terminal');
  assert.equal(sheetFooter({ ...stuck({}), workspace: '' }, null, sheet).label, 'Open the terminal');
  // The screen, once read, says more than the conversation did.
  assert.equal(sheetFooter(stuck({}), null, sheet, { screen: 'Error: segmentation fault\nexited with code 139' }).label, 'Restart the agent');
  // The card's label and the footer's agree for every cause.
  for (const data of [{ notification: 'Its sign-in expired' }, { event: 'StopFailure' }, { notification: 'Usage limit reached' }]) {
    assert.equal(sheetFooter(stuck(data), null, sheet).label, nextUpRowActions(stuck(data)).primary.label, JSON.stringify(data));
  }
});

test('the fixes run only on a press; a restart asks first, naming the agent, and only then restarts', () => {
  const run = read('home/next-up-run.ts');
  const fix = run.slice(run.indexOf('export async function fixStuckNextUp('));

  assert.match(fix.slice(0, 400), /\{\n\s+if \(!pressed\(press\)\) \{\n\s+return NOT_PRESSED;\n\s+\}/);
  assert.ok(fix.indexOf('confirmAction(') > 0 && fix.indexOf('confirmAction(') < fix.indexOf('startConversationPane('), 'the confirmation before the restart');
  assert.match(fix, /title: `Restart the agent in \$\{ where \}\?`/);
  assert.match(fix, /\)\) \{\n\s+return \{ ok: false, cancelled: true \};\n\s+\}\n\s+await startConversationPane\(conversation\);/);
  assert.match(fix, /openSetupPrompt\('agent'/);
  // A workspace's terminal is a navigation the caller takes; the drawer's opens in place.
  assert.match(fix, /navigate: workspaceRoute\(item\.workspace, \{ open: 'conversation', focus: conversation \}\)/);
  assert.match(fix, /await openAgentPanel\(conversation\);\n\s+focusConversation\(conversation\);/);
  // The sheet hands the runner the press it heard, and takes the navigation after closing.
  const host = view('NextUpSource.vue');

  assert.match(host, /f\.run === 'fix'\) \{\n\s+await this\.fix\(f\.id, press\);/);
  assert.match(methodBody(host, 'fix'), /fixStuckNextUp\(id, this\.item, press\)/);
  assert.match(methodBody(host, 'fix'), /this\.\$emit\('close', 'button'\);\n\s+setTimeout\(\(\) => router\.push\(done\.navigate\), 60\);/);
});

test('the stuck agent\'s runner refuses without a press, and a restart that is not confirmed restarts nothing', async() => {
  // The runner's own guard, run as the page runs it: no press, no fix.
  const { pressed, NOT_PRESSED } = await import('../home/next-up-press.mjs');

  assert.equal(pressed(null), false);
  assert.equal(pressed({ type: 'click', isTrusted: false }), false);
  assert.equal(NOT_PRESSED.ok, false);
  const run = read('home/next-up-run.ts');
  const fix = run.slice(run.indexOf('export async function fixStuckNextUp('), run.indexOf('// ── end of a stuck agent\'s fix ──\n', run.indexOf('export async function fixStuckNextUp(')));

  // Nothing that writes comes before the press check.
  assert.ok(fix.indexOf('pressed(press)') < Math.min(...['startConversationPane(', 'openSetupPrompt(', 'openAgentPanel('].map((w) => fix.indexOf(w))));
});

test('the agent\'s draft decides Mark ready, asks for changes beside it, and is read in its Code tab', () => {
  const item = { task: 'draft-to-read', number: 7, workspace: 'lte-issue-7', data: {} };
  const footer = sheetFooter(item, null, sheetOf(item));

  assert.deepEqual([footer.label, footer.run, footer.id], ['Mark ready', 'decide', 'mark-ready']);
  assert.deepEqual(footer.secondary, { label: 'Ask for changes', run: 'ask' });
  assert.doesNotMatch(view('PrBrief.vue'), /nextTab|Read the draft/);
  assert.match(view('NextUpSource.vue'), /s\.run === 'ask'\) \{\n\s+this\.ask\(\);/);
});

test('the two-source sheets draw their tabs 32 tall, and UiTabBar keeps 36 as its default', () => {
  for (const file of ['PrSince.vue', 'PrBrief.vue']) {
    assert.match(view(file), /<UiTabBar\n\s+v-model="tab"\n\s+size="sm"/, file);
  }
  const bar = read('ui/base/UiTabBar.vue');

  assert.match(bar, /\.ui-tab-bar--sm \.ui-tab-bar__tab \{ min-height: 32px; \}/);
  assert.match(bar, /min-height: {4}36px;/);
  // A phone's tabs are a finger's height either way.
  assert.match(bar.slice(bar.indexOf('@media (max-width: 760px)')), /\.ui-tab-bar--sm \.ui-tab-bar__tab \{ min-height: 44px; \}/);
});

test('a comment with no author we can name is "Someone\'s", never "@"', () => {
  for (const file of ['PrDrafts.vue', 'PrThreads.vue']) {
    const template = view(file).slice(view(file).indexOf('<template>'));

    assert.doesNotMatch(template, /@\{\{ \w+(\.\w+)*author \}\}/, file);
    assert.match(view(file), /'Someone'/, file);
  }
});
