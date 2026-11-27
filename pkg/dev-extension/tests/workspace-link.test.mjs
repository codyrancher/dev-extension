// Links into a workspace page's dialogs (workspace-link.mjs), and where My Work's buttons point with them:
// each kind of Next up item lands in the dialog its work is in (the findings, the threads to answer, the
// failing check, the conversation that asked), read by the rail on arrival and taken off the address.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  linkOf, linkQuery, linkedConversation, LINK_MODALS,
} from '../workspace-link.mjs';
import {
  NEXT_UP, nextUpActions, rowActions, viewOf,
} from '../row-actions.mjs';

const read = (file) => fs.readFileSync(new URL(`../${ file }`, import.meta.url), 'utf8');
const rail = read('components/WorkspaceRail.vue');
const prView = read('components/WorkspacePr.vue');

test('an address names a view, a section or a conversation; anything else opens nothing, as before', () => {
  assert.deepEqual(linkOf({ open: 'pr', focus: 't:123' }), { modal: 'pr', prFocus: 't:123' });
  assert.deepEqual(linkOf({ open: 'pr' }), { modal: 'pr', prFocus: '' });
  assert.deepEqual(linkOf({ open: 'review', focus: 'ignored' }), { modal: 'review', prFocus: '' });
  assert.deepEqual(linkOf({ open: 'section:findings' }), { section: 'findings' });
  assert.deepEqual(linkOf({ open: 'conversation', focus: 'asking' }), { conversation: 'asking' });
  assert.deepEqual(linkOf({ open: 'conversation' }), { conversation: 'newest' });
  for (const query of [{}, null, { open: 'section:../x' }, { open: 'nothing' }, { tab: 'pr' }]) {
    assert.equal(linkOf(query), null, JSON.stringify(query));
  }
  assert.deepEqual(LINK_MODALS, ['pr', 'review', 'browser', 'share']);
  assert.deepEqual(linkQuery({ open: 'pr', focus: 'tab:checks' }), { open: 'pr', focus: 'tab:checks' });
  assert.deepEqual(linkQuery({ open: 'section:findings' }), { open: 'section:findings' });
  assert.deepEqual(linkQuery(null), {});
});

test('the conversation a link means: the one asking, the last that stopped, one by id, the newest when late', () => {
  const list = [{ id: 'a', agent: 'idle' }, { id: 'b', agent: 'input' }, { id: 'c', agent: 'working' }];

  assert.equal(linkedConversation(list, 'asking'), 'b');
  assert.equal(linkedConversation([{ id: 'a', agent: 'working' }], 'asking'), '', 'waits for the states');
  assert.equal(linkedConversation([{ id: 'a', agent: 'working' }], 'asking', true), 'a', 'then the newest');
  assert.equal(linkedConversation(list, 'stopped'), 'b');
  assert.equal(linkedConversation(list, 'a'), 'a');
  assert.equal(linkedConversation(list, 'zzz'), '');
  assert.equal(linkedConversation(list, 'zzz', true), 'c');
  assert.equal(linkedConversation(list, 'newest'), 'c');
  assert.equal(linkedConversation([], 'asking', true), '');
});

test('every Next up rule whose work is in a dialog lands in it, and each link is one the rail reads', () => {
  const sections = new Set([...read('workspace-rail.ts').matchAll(/id: *'([a-z-]+)'/g)].map((m) => m[1]));
  const withView = Object.entries(NEXT_UP).filter(([, rule]) => rule.view);

  assert.deepEqual(Object.fromEntries(withView.map(([name, rule]) => [name, linkQuery(rule.view)])), {
    'agent-question':  { open: 'conversation', focus: 'asking' },
    'agent-stopped':   { open: 'conversation', focus: 'stopped' },
    'review-findings': { open: 'section:findings' },
    'fix-feedback':    { open: 'pr', focus: 'filter:unresolved' },
    'review-response': { open: 'section:since-review' },
    'fix-draft':       { open: 'pr' },
    stalled:           { open: 'conversation', focus: 'stopped' },
    'bot-stopped':     { open: 'conversation', focus: 'stopped' },
    'mine-draft-green': { open: 'pr' },
  });
  for (const [name, rule] of withView) {
    const link = linkOf(linkQuery(rule.view));

    assert.ok(link, `${ name } is a link the rail reads`);
    if (link.section) {
      assert.ok(sections.has(link.section), `${ name }: the column has a "${ link.section }" section`);
    }
  }
});

test('Next up buttons carry their view when the item has a workspace, and fall back to its link when not', () => {
  const findings = nextUpActions({ rule: 'review-findings', what: 'PR #5', workspace: 'pr-5', url: 'https://github.com/o/r/pull/5' });

  assert.equal(findings.primary.label, 'Go through findings');
  assert.deepEqual(viewOf(findings.primary), { open: 'section:findings' });
  const asked = nextUpActions({ rule: 'agent-question', what: 'Issue #7', workspace: 'issue-7' });

  assert.deepEqual(viewOf(asked.primary), { open: 'conversation', focus: 'asking' });
  const nowhere = nextUpActions({ rule: 'fix-feedback', what: 'PR #5', url: 'https://github.com/o/r/pull/5' });

  assert.equal(nowhere.primary.id, 'url', 'no workspace: GitHub');
  assert.deepEqual(viewOf(nowhere.primary), {});
  // Red CI: Fix CI starts work; seeing the failing check is a link beside it.
  const red = nextUpActions({ rule: 'mine-red', what: 'PR #5', workspace: 'issue-4', url: 'https://github.com/o/r/pull/5' });

  assert.equal(red.primary.id, 'fix-ci');
  assert.deepEqual(viewOf(red.menu[0]), { open: 'pr', focus: 'tab:checks' });
  const redNoWorkspace = nextUpActions({ rule: 'mine-red', what: 'PR #5', url: 'https://github.com/o/r/pull/5' });

  assert.equal(redNoWorkspace.menu[0].href, 'https://github.com/o/r/pull/5/checks');
  assert.equal(redNoWorkspace.menu.filter((m) => m.id === 'url').length, 1, 'one link, not two of the same id');
});

test('My Work\'s list rows land in their dialog too: findings, the review, the failing checks', () => {
  assert.deepEqual(viewOf(rowActions('review', { number: 1 }, { workspace: 'pr-1', findings: true }).primary), { open: 'section:findings' });
  assert.deepEqual(viewOf(rowActions('review', { number: 1 }, { workspace: 'pr-1' }).primary), { open: 'pr' });
  const red = rowActions('mine', { number: 2, checks: { failing: 1, pending: 0, total: 3 }, runs: [] }, { workspace: 'issue-9' });

  assert.deepEqual(viewOf(red.menu.find((m) => m.id === 'open-checks')), { open: 'pr', focus: 'tab:checks' });
  assert.ok(!rowActions('mine', { number: 2, checks: { failing: 1 }, runs: [] }).menu.some((m) => m.id === 'open-checks'), 'no workspace, no page to land on');
  // The row passes the picked action's view to the route.
  assert.match(read('components/home/WorkRow.vue'), /router: this\.\$router, \.\.\.this\.context, view: picked\.view, href: picked\.href,/);
  assert.match(read('home/run-action.ts'), /ctx\.router\.push\(workspaceRoute\(ctx\.workspace, ctx\.view\)\);/);
  assert.match(read('home/run-action.ts'), /name: WORKSPACE_ROUTE, params: \{ product: DEV_PRODUCT, cluster: BLANK_CLUSTER, workspace: name \}, \.\.\.\(query\.open \? \{ query \} : \{\}\),/);
});

test('the rail reads the link once on arrival, over the kept view, and takes it off the address', () => {
  const mounted = rail.slice(rail.indexOf('  mounted() {'), rail.indexOf('  mounted() {') + 900);

  assert.ok(mounted.indexOf('this.takeLink();') > mounted.indexOf("this.prFocus = this.modal === 'pr'"), 'after the kept view is restored');
  assert.match(rail, /takeLink\(\) \{\n\s+const link = linkOf\(this\.\$route\?\.query\);/);
  assert.match(rail, /if \(link\.modal\) \{\n\s+this\.modal = link\.modal;\n\s+this\.prFocus = link\.prFocus \|\| '';/);
  assert.match(rail, /delete query\.open;\n\s+delete query\.focus;\n\s+this\.\$router\.replace\(\{ query, hash: this\.\$route\.hash \}\)/);
  // A section or a conversation opens once it has arrived, or settles when its wait is over.
  assert.match(rail, /if \(section\) \{\n\s+this\.openCameBack\(section\);/);
  assert.match(rail, /this\.showConversation\(id\);\n\s+this\.popped = true;/);
  assert.match(rail, /linkProgress\(\) \{\n\s+this\.followLink\(\);/);
});

test('the pull request view takes a tab, the index\'s filter or the first failing check as its focus', () => {
  const jump = prView.slice(prView.indexOf('function jumpToKey('), prView.indexOf('// ── end of the deep links ──'));

  assert.match(jump, /if \(key\.startsWith\('tab:'\)\) \{/);
  assert.match(jump, /if \(name === 'checks'\) \{\n\s+openFirstFailingCheck\(\);/);
  assert.match(jump, /indexFilter\.value = filter;\n\s+const first = filterEntries\(entries\.value, filter, sinceReview\.value\)\[0\];/);
  assert.match(prView, /data-anchor="your-review"/, '`focus=your-review` lands on the review being written');
  assert.match(prView, /function openFirstFailingCheck\(tries = 0\) \{/);
});
