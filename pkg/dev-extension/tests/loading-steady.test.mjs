// Loading without popping (the person, 2026-12-06: "we show the default layout when loading ... less popping,
// especially when linking to modals"): nothing is drawn that is about to be replaced. My Work starts from the layout,
// the facts and the heights this browser last saw, and draws the built-in default only when the cluster says there is
// no layout; a phone or a wide screen is decided before the first frame; a link that names a pull request's place
// opens its view at once, on that place's tab, and never on another tab first.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  layoutUnknown, layoutFromKept, keptLayout, layoutAfterRead, layoutChanged, factsFromKept, keptFacts, factsToDraw,
  heightsFromKept, withHeight, keptHeights, reserveFor, FACTS_WAIT_MS, skeletonRows, SKELETON_ROWS_MAX,
} from '../my-work-cache.mjs';
import { focusTab, prTabs, PR_TABS } from '../components/pr/pr-view.mjs';
import { linkOf } from '../workspace-link.mjs';

const read = (file) => fs.readFileSync(new URL(`../${ file }`, import.meta.url), 'utf8');

test('the layout cache: kept by resourceVersion, read back as known, and nothing kept for a layout not known', () => {
  assert.deepEqual(layoutFromKept(''), layoutUnknown());
  assert.deepEqual(layoutFromKept('not json'), layoutUnknown());
  assert.deepEqual(layoutFromKept(JSON.stringify({ v: 99, rv: '1', text: 'v: 1' })), layoutUnknown(), 'another version is not read');

  const read1 = layoutAfterRead(layoutUnknown(), { rv: '812', text: 'v: 1\nwidgets: []\n' });

  assert.deepEqual(read1, {
    known: true, rv: '812', text: 'v: 1\nwidgets: []\n', failed: '',
  });
  assert.deepEqual(layoutFromKept(keptLayout(read1)), read1, 'what is kept is what the next visit starts from');
  assert.equal(keptLayout(layoutUnknown()), '', 'an unknown layout keeps nothing');
});

test('no default until known: only a 404 or a 403 draws the built-in default; a failed read keeps the loader, or what was kept', () => {
  const unknown = layoutUnknown();

  for (const status of [404, 403]) {
    assert.deepEqual(layoutAfterRead(unknown, { status }), {
      known: true, rv: '', text: '', failed: '',
    }, `${ status } is the default`);
  }
  // A read that failed with nothing kept: still not known, so the page keeps its loader rather than draw the default.
  const failed = layoutAfterRead(unknown, { error: 'timed out' });

  assert.equal(failed.known, false);
  assert.equal(failed.failed, 'timed out');
  // With a layout kept, a failed read keeps drawing it.
  const kept = layoutFromKept(JSON.stringify({ v: 1, rv: '7', text: 'v: 1' }));

  assert.deepEqual(layoutAfterRead(kept, { error: 'offline' }), { ...kept, failed: 'offline' });
  // The same resourceVersion and text change nothing; another one does.
  assert.equal(layoutChanged(kept, layoutAfterRead(kept, { rv: '7', text: 'v: 1' })), false);
  assert.equal(layoutChanged(kept, layoutAfterRead(kept, { rv: '8', text: 'v: 1\nlanding: my-work' })), true);
  assert.equal(layoutChanged(unknown, layoutAfterRead(unknown, { status: 404 })), true, 'the first answer is always drawn');
});

test('the layout source starts from the kept layout, maps 404 and 403 to the default, and keeps only what it read', () => {
  const source = read('home/layout-source.ts');

  assert.match(source, /const kept = layoutFromKept\(readKept\(LAYOUT_KEPT\)\);/);
  assert.match(source, /known: {3}kept\.known,/);
  assert.match(source, /return \{ rv: String\(found\?\.metadata\?\.resourceVersion \|\| ''\), text: typeof text === 'string' \? text : '' \};/, 'keyed by resourceVersion');
  assert.match(source, /if \(status === 404 \|\| status === 403\) \{\n\s+return \{ status \};\n\s+\}\n\n\s+return \{ error:/);
  assert.match(source, /if \(next\.known && !next\.failed\) \{\n\s+writeKept\(LAYOUT_KEPT, keptLayout\(next\)\);/);
  assert.doesNotMatch(source, /showing the default layout`;\n\s+\} finally/, 'a failed read no longer says it shows the default');
});

test('My Work draws nothing that will be replaced: a neutral loader until the layout and the facts that pick its widgets are known', () => {
  const page = read('pages/MyWork.vue');

  // `?layout-preview=unread-first` keeps the loader up for its capture (design review R4-M2); nothing else does.
  assert.match(page, /drawable\(\) \{\n\s+return !LAYOUT_PREVIEW\?\.unknown && layoutSource\.known && !!this\.facts;/);
  assert.match(page, /<UiLoading\n\s+v-if="!drawable"\n\s+inline/);
  assert.doesNotMatch(page, /layoutSource\.read\b/, 'drawn on known, not on read: a kept layout is drawn at once');
  assert.match(page, /return factsToDraw\(\{\n\s+live: this\.liveFacts, liveKnown: this\.factsKnown, kept: this\.keptFacts, waited: this\.factsWaited,/);
  assert.match(page, /return !!home\.setup\?\.checked && home\.prefs !== null;/);
  assert.match(page, /setupReady: facts\.setupReady, setupJustDone: this\.setupWasOpen && this\.setupReady, jiraConnected: facts\.jiraConnected,/);
  assert.match(page, /connected\(\) \{\n\s+return \(this\.facts \|\| this\.liveFacts\)\.github;/, 'Dependabot by the same facts');
  assert.match(page, /this\.factsWaited = true;\n\s+\}, FACTS_WAIT_MS\);/);
});

test('the facts that pick the widgets: as read once known, as kept until then, none (the loader waits) with nothing kept', () => {
  const live = { setupReady: true, jiraConnected: true, github: true };
  const kept = factsFromKept(keptFacts({ setupReady: false, jiraConnected: true, github: true }));

  assert.deepEqual(kept, { setupReady: false, jiraConnected: true, github: true });
  assert.equal(factsFromKept(''), null);
  assert.deepEqual(factsToDraw({ live, liveKnown: true, kept }), live);
  assert.deepEqual(factsToDraw({ live, liveKnown: false, kept }), kept);
  assert.equal(factsToDraw({ live, liveKnown: false, kept: null }), null);
  assert.deepEqual(factsToDraw({ live, liveKnown: false, kept: null, waited: true }), live, 'a wait has an end');
  assert.ok(FACTS_WAIT_MS > 0 && FACTS_WAIT_MS <= 5000);
});

test('each widget holds its last height on this screen while it loads, and keeps its height once nothing in it is busy', () => {
  let heights = heightsFromKept('');

  assert.deepEqual(heights, { narrow: {}, wide: {} });
  heights = withHeight(heights, 'wide', 'next', 812.4);
  heights = withHeight(heights, 'narrow', 'next', 1490);
  assert.equal(reserveFor(heightsFromKept(keptHeights(heights)), 'wide', 'next'), 812);
  assert.equal(reserveFor(heights, 'narrow', 'next'), 1490, 'a phone and a wide screen each keep their own');
  assert.equal(reserveFor(heights, 'wide', 'review'), 0);
  assert.equal(reserveFor(withHeight(heights, 'wide', 'next', 0), 'wide', 'next'), 0, 'a body not drawn holds nothing');
  assert.deepEqual(heightsFromKept(JSON.stringify({ v: 1, wide: { a: -3, b: 'x', c: 40 } })).wide, { c: 40 });

  const frame = read('components/home/HomeFrame.vue');

  assert.match(frame, /created\(\) \{\n\s+this\.reserve = this\.open \? reserveFor\(heightsNow\(\), this\.narrow \? 'narrow' : 'wide', this\.widget\.id\) : 0;/);
  assert.match(frame, /const busy = \(\) => !el\.firstElementChild \|\| !!el\.querySelector\('\[aria-busy="true"\]'\);/);
  assert.match(frame, /<Box\n\s+ref="body"\n\s+:min-height="reserve \? `\$\{ reserve \}px` : undefined"/);
});

test('a kept height is held exactly while the widget loads: no more, no less, and never for good', () => {
  const frame = read('components/home/HomeFrame.vue');

  // A skeleton taller than what it stands for would push the widgets under it down, then let them rise.
  assert.match(frame, /:min-height="reserve \? `\$\{ reserve \}px` : undefined"\n\s+:max-height="reserve \? `\$\{ reserve \}px` : undefined"\n\s+:clip="!!reserve"/);
  // Let go when nothing in it is busy, or after RESERVE_MAX_MS whatever is still busy (a spinning button).
  assert.match(frame, /const RESERVE_MAX_MS = 20_000;/);
  assert.match(frame, /const held = this\.reserve \? setTimeout\(\(\) => \{\n\s+this\.reserve = 0;\n\s+\}, RESERVE_MAX_MS\) : null;/);
  assert.match(frame, /clearTimeout\(held\);/);
});

test('a first visit\'s skeletons are the size of what they stand for: the layout\'s rows, the card\'s lines, the row a list shows', () => {
  // Next up: the layout's `rows` cards (5 when it names none), at most SKELETON_ROWS_MAX.
  assert.equal(skeletonRows(undefined), 5);
  assert.equal(skeletonRows(0), 5);
  assert.equal(skeletonRows('x'), 5);
  assert.equal(skeletonRows(3), 3);
  assert.equal(skeletonRows(10), 10);
  assert.equal(skeletonRows(25), SKELETON_ROWS_MAX);
  assert.equal(SKELETON_ROWS_MAX, 10);

  const skeleton = read('components/home/NextUpSkeleton.vue');

  assert.match(skeleton, /return skeletonRows\(this\.rows\);/);
  assert.match(skeleton, /v-for="n in cards"/);
  // Each card has the real card's parts: references, title, its review's lines, the prep line by its avatar, and the
  // button with its workspace's line under it.
  for (const slot of ['lead', 'title', 'meta', 'figure', 'excerpt', 'footer', 'link']) {
    assert.match(skeleton, new RegExp(`<template #${ slot }>`), slot);
  }
  assert.match(skeleton, /<UiDecisionStack>/);
  // Its parts are where Next up's own are: the filter bar's lines where the filter bar goes, the list where the list goes.
  const widget = read('components/home/widgets/NextUpWidget.vue');

  assert.match(widget, /<\/NextUpFilterBar>\n(\s+<!--[\s\S]{0,240}?-->\n)?\s+<NextUpSkeleton\n\s+v-else-if="loading && !syncing && !githubLine"\n\s+part="filters"\n\s+\/>/);
  assert.match(widget, /<NextUpSkeleton\n\s+v-if="loading \|\| \(syncing && !flat\.length\)"\n\s+part="list"\n\s+:rows="config\.rows"\n\s+\/>/);
  // A control's bar is a control's height: 44 on a phone, as a phone's buttons are.
  assert.match(read('ui/base/UiSkeleton.vue'), /@media \(max-width: 760px\) \{\n\s+\.ui-skeleton--control \{ height: 44px; \}/);

  // A work list: the cards its row will show (rowLimit, not a fixed three), a two-line title each, and the Show all line.
  const list = read('components/home/WorkList.vue');

  assert.match(list, /<template v-if="loading && !rows\.length">[\s\S]*?v-for="n in rowLimit"[\s\S]*?<UiSkeleton width="90%" \/>\n\s+<UiSkeleton :width=[\s\S]*?:min-height="phone \? '44px' : '24px'"[\s\S]*?<\/template>/);
  assert.doesNotMatch(list, /v-for="n in 3"/);
});

test('a widget is never an empty frame: its chunk loads under the widget\'s own skeleton, the one the widget draws while it reads', () => {
  const registry = read('home/widgets.ts');
  const skeleton = read('components/home/WidgetSkeleton.vue');

  assert.match(registry, /defineAsyncComponent\(\{\n\s+loader: load, loadingComponent: WidgetSkeleton, errorComponent: WidgetUnread, delay: 0,\n\}\)/);
  assert.match(skeleton, /<NextUpSkeleton\n\s+v-if="widget && widget\.type === 'next-up'"\n\s+:rows="widget\.config && widget\.config\.rows"\n\s+\/>/);
  assert.match(skeleton, /<WorkList\n\s+v-else\n\s+:rows="\[\]"\n\s+loading/);
  assert.match(read('components/home/widgets/NextUpWidget.vue'), /<NextUpSkeleton\n\s+v-if="loading \|\| \(syncing && !flat\.length\)"/);
  assert.match(read('components/home/NextUpSkeleton.vue'), /aria-busy="true"/, 'busy, so its frame holds its height');
  assert.match(read('components/home/widgets/SetupWidget.vue'), /v-if="!status \|\| !status\.checked"\n\s+gap="2"\n\s+aria-busy="true"/);
});

test('phone or wide screen is decided before the first frame, never set on mount', () => {
  assert.match(read('design/narrow.ts'), /data\(\) \{\n\s+return \{ narrow: isNarrow\(\) \};/, 'NarrowMixin');
  assert.match(read('design/narrow.ts'), /export function useNarrow\(\): Ref<boolean> \{\n\s+const narrow = ref\(isNarrow\(\)\);/, 'useNarrow');
  const pr = read('components/WorkspacePr.vue');

  assert.match(pr, /const sheetNarrow = useNarrow\(\);/);
  assert.match(pr, /const sheetNarrow = useNarrow\(\);/);
  assert.doesNotMatch(pr, /const (isNarrow|sheetNarrow) = ref\(false\)/);
  assert.match(read('components/DevModal.vue'), /this\.overSheet = modalStack\.dialogs > 0 && isNarrow\(\);/);
});

test('a link\'s place names its tab before anything is read (pr-view.mjs focusTab)', () => {
  const cases = {
    'first:finding':        'conversation',
    'first:draft':          'conversation',
    'first:needs-you':      'conversation',
    'filter:since-review':  'conversation',
    'discussion:12':        'conversation',
    'l:44':                 'conversation',
    'rd:9':                 'conversation',
    't:123':                'conversation',
    'r:7':                  'conversation',
    'u:3':                  'conversation',
    post:                   'conversation',
    'your-review':          'conversation',
    'tab:findings':         'conversation',
    'tab:replies':          'conversation',
    'tab:files':            'files',
    'tab:checks':           'checks',
    'tab:overview':         'overview',
    'check:lint':           'checks',
    'commits:since-review': 'commits',
    'c:abc1234':            'commits',
    reviewers:              'overview',
    description:            'overview',
    // Only what is read can say: the face's place, the code since a review, an activity row.
    merge:                  '',
    'since-review':         '',
    'u:e:5':                '',
    'tab:nonsense':         '',
    '':                     '',
  };

  for (const [focus, tab] of Object.entries(cases)) {
    assert.equal(focusTab(focus), tab, focus || '(none)');
    assert.ok(tab === '' || PR_TABS.includes(tab));
  }
  // Every link My Work's buttons make (workspace-link.mjs) that opens the view on a place names that place's tab.
  assert.equal(focusTab(linkOf({ open: 'pr', focus: 'first:finding' }).prFocus), 'conversation');
  assert.equal(focusTab(linkOf({ tab: 'files' }).prFocus), 'files');
  assert.equal(focusTab(linkOf({ open: 'reviewers' }).prFocus), 'overview');
});

test('a deep link\'s first render is its tab, and no Overview comes first', () => {
  const pr = read('components/WorkspacePr.vue');

  // The first frame's tab is the link's.
  assert.match(pr, /const tab = ref<[^>]+>\(\(focusTab\(props\.focus\) \|\| 'conversation'\) as 'conversation'\);/);
  assert.match(pr, /const tabDecided = ref\(!!focusTab\(props\.focus\)\);/);
  assert.match(pr, /const shownTab = computed\(\(\) => \(tabDecided\.value \|\| detail\.value \? tab\.value : ''\)\);/);
  // The tab kept from the last visit does not override a link's.
  assert.match(pr, /if \(tabName\(s\.tab\) && !focusTab\(props\.focus\)\) \{/);
  // Overview is set in two places only: a first look with no link, and a landing on Overview's own things.
  const overview = [...pr.matchAll(/tab\.value = 'overview';/g)];

  assert.equal(overview.length, 2);
  assert.match(pr, /\} else if \(\(firstReview\.value \|\| nothingSaid\.value\) && !tabRestored && !props\.focus && !linked\) \{\n(\s+\/\/[^\n]*\n)*\s+tab\.value = 'overview';/);
  assert.match(pr, /function openSummary\(\) \{\n\s+tab\.value = 'overview';/);
  // While it is read: the status line's, the tabs' and the cards' places (PrViewLoading), not a spinner's line.
  assert.match(pr, /<PrViewLoading\n\s+v-else-if="resolving"\n\s+part="all"\n\s+:tabs="tabs"\n\s+:tab="shownTab"/);
  assert.match(pr, /<PrViewLoading\n\s+v-else-if="!detail"\n\s+part="status"/);
  assert.match(pr, /<PrViewLoading\n\s+v-if="!detail && !error"\n\s+part="body"/);
  assert.doesNotMatch(pr, /Loading PR #\{\{ number \}\}…|Looking up the pull request…/);
  // The header is its final height from the first frame: the face's room on a wide screen until the face is read.
  assert.match(pr, /<UiSkeleton\n\s+v-else-if="!detail && !sheetNarrow && !error"\n\s+size="control"\n\s+width="200px"\n\s+\/>/);
  assert.match(pr, /<UiTabBar\n\s+:model-value="shownTab"/);
  // The tabs it loads under are the view's own, every one of them, with no counts yet.
  assert.deepEqual(prTabs().map((t) => t.id), PR_TABS);
  assert.ok(prTabs().every((t) => t.count === ''));
});

test('a linked view opens at once, at its final size, with no flash of the page behind it', () => {
  const detail = read('pages/WorkspaceDetail.vue');
  const rail = read('components/WorkspaceRail.vue');

  // While the workspace is read: the pull request view's own dialog, in place, loading - not the page's loader.
  assert.match(detail, /<UiModal\n\s+v-if="\$fetchState\.pending && linkedPr"\n\s+size="large"\n\s+title="Pull request"\n\s+sheet-header\n\s+instant/);
  assert.match(detail, /<UiLoading v-else-if="\$fetchState\.pending" \/>/);
  assert.match(detail, /return link\.modal === 'pr' \? \{ focus: link\.prFocus \|\| '' \} : null;/);
  assert.match(detail, /readKept\(`modal\.\$\{ this\.wsName \}`, 'session'\) === 'pr'/, 'and the view open before a reload');
  // The rail's view, opened by the address or a reload, is in place from its first frame too.
  assert.match(rail, /this\.takeLink\(\);\n\s+this\.modalInstant = !!this\.modal;/);
  assert.match(rail, /:sheet-header="modal === 'pr'"\n\s+:instant="modalInstant"/);
  const modal = read('components/DevModal.vue');

  assert.match(modal, /'dev-modal--instant': instant \|\| overSheet/);
  assert.match(modal, /\.dev-modal\.dev-modal--instant,\n\.dev-modal\.dev-modal--instant \.dev-modal__panel \{ animation: none; \}/);
  // A card's press: the modal's code is fetched once Next up is drawn, and the PR-only view loads under its own picture.
  assert.match(read('components/home/widgets/NextUpWidget.vue'), /if \(!now\) \{\n\s+loadWorkspaceModal\(\);\n\s+workspaceEmbeds\(\);/);
  assert.match(read('components/WorkspaceModal.vue'), /defineAsyncComponent\(\{ loader: \(\) => import\('\.\/WorkspacePr\.vue'\), loadingComponent: PrStandIn, delay: 0 \}\)/);
});

test('the pull request view\'s loading header is the view\'s own: its number, a phone\'s "#n · author" line, the face\'s room', () => {
  const loading = read('components/pr/PrViewLoading.vue');

  // `all` claims the dialog's header as the view will (UiModalHead), so the tabs do not drop when the view's replaces it.
  assert.match(loading, /<UiModalHead\n\s+v-if="part === 'all'"/);
  assert.match(loading, /<template #subtitle>\n\s+<template v-if="narrow && number">\n\s+#\{\{ number \}\}\n\s+<\/template>\n\s+<UiSkeleton\n\s+v-else-if="narrow"/);
  assert.match(loading, /<template #head>\n\s+<UiSkeleton\n\s+v-if="!narrow"\n\s+size="control"\n\s+width="200px"/);
  // The view's own sticky bar and gutter, so the tabs sit where the view's will.
  assert.match(loading, /<StickyBar\n\s+v-if="part === 'all'"\n\s+controls\n\s+>/);
  assert.match(loading, /:pad="inset \? 4 : 0"/);
  // Every place it stands in for the whole view says which pull request, and those outside the view take its gutter.
  assert.match(read('pages/WorkspaceDetail.vue'), /<PrViewLoading\n\s+part="all"\n\s+:tabs="linkedTabs"\n\s+:tab="focusTab\(linkedPr\.focus\)"\n\s+:number="prNumber"\n\s+inset\n\s+\/>/);
  assert.match(read('components/WorkspaceModal.vue'), /part: 'all', tabs: prTabs\(\), tab: focusTab\(attrs\.focus\), number: Number\(attrs\.pr\) \|\| 0, inset: true,/);
  assert.match(read('components/WorkspacePr.vue'), /<PrViewLoading\n\s+v-else-if="resolving"\n\s+part="all"\n\s+:tabs="tabs"\n\s+:tab="shownTab"\n\s+:number="number \|\| pr \|\| 0"/);
});

test('a card\'s press that opens the pull request view draws and reads nothing of the workspace behind it until it closes', () => {
  const detail = read('pages/WorkspaceDetail.vue');

  // Only for a host's link straight onto the view (WorkspaceModal, a card's press), never a page of its own.
  assert.match(detail, /prFirst\(\) \{\n\s+return this\.embedded && !this\.linkDismissed && !this\.restShown && linkOf\(this\.link\)\?\.modal === 'pr';/);
  assert.match(detail, /:pr-first="prFirst"\n\s+:can-share="canShare"\n\s+@rest="restShown = true"/);
  assert.match(detail, /serverComing\(\) \{\n(\s+\/\/[^\n]*\n)*\s+return !this\.prFirst && /);

  const rail = read('components/WorkspaceRail.vue');

  // Held only while the view the link opened is the one up.
  assert.match(rail, /prOnly:\s+this\.prFirst,/);
  assert.match(rail, /this\.takeLink\(\);\n\s+this\.modalInstant = !!this\.modal;\n(\s+\/\/[^\n]*\n)*\s+this\.prOnly = this\.prOnly && this\.modal === 'pr';/);
  // Nothing drawn: the page's parts are behind `!prOnly`; its dialogs, the view's among them, are not.
  assert.match(rail, /<template v-if="status && !prOnly">\n\s+<!-- The title alone/);
  assert.match(rail, /<\/template>\n\n(\s+<!--[^\n]*-->\n)?\s+<template v-if="status">\n\s+<!--\n\s+One of the column's sections over the page/);
  assert.match(rail, /<WorkspaceSetupStage\n\s+v-if="setupBanner && !prOnly"/);
  // Nothing read but the status the view's actions come from: the conversations, panes, setup, column and GitHub
  // watch start in startRest, at mount only without prOnly.
  const mounted = rail.slice(rail.indexOf('  mounted() {'), rail.indexOf('  beforeUnmount() {'));

  assert.match(mounted, /this\.load\(\);/);
  assert.match(mounted, /if \(!this\.prOnly\) \{\n\s+this\.startRest\(\);\n\s+\}/);
  for (const read of ['loadConversations', 'refreshLive', 'watchSetup', 'watchGithub', 'refreshEvidence', 'watchPopouts']) {
    assert.doesNotMatch(mounted, new RegExp(`${ read }\\(`), `${ read } waits for startRest`);
  }
  const rest = rail.slice(rail.indexOf('    startRest() {'), rail.indexOf('\n    },\n', rail.indexOf('    startRest() {')));

  for (const read of ['this.loadConversations()', 'this.refreshLive()', 'watchSetup(', 'this.watchGithub()', 'this.refreshEvidence()', 'watchPopouts(']) {
    assert.ok(rest.includes(read), `startRest starts ${ read }`);
  }
  assert.match(rest, /if \(this\.restStarted\) \{\n\s+return;\n\s+\}/, 'once');
  // The column waits behind the view; the status does not, since the view reads its stage from it.
  assert.match(rail, /await this\.refreshStatus\(\);\n\s+this\.statusRead = true;\n(\s+\/\/[^\n]*\n)*\s+if \(!this\.prOnly\) \{\n\s+await this\.readColumn\(\);/);
  // Closing the view draws and reads the rest (Back to the workspace); closing the host goes back to My Work as before.
  assert.match(rail, /if \(!name && this\.prOnly\) \{\n\s+this\.prOnly = false;\n\s+this\.startRest\(\);\n\s+this\.\$emit\('rest'\);\n\s+\}/);
});

test('Workspaces and Tools draw once: the rows in their groups, the VPN where it goes, no spinner line that leaves', () => {
  const workspaces = read('pages/WorkspacesPage.vue');

  assert.match(workspaces, /const grouped = \(!!statusDoc\.at \|\| statusDoc\.failed\) && !!this\.heard;/);
  assert.match(workspaces, /\(!grouped && !this\.waited && this\.workspaces\.length > 0\)/);
  assert.match(workspaces, /<template\n\s+v-if="loading"\n\s+#lede\n\s+>\n\s+<UiSkeleton width="16em" \/>/);
  const tools = read('pages/Tools.vue');

  assert.match(tools, /return \(this\.toolsRead && this\.vpnHeard && this\.masterRead\) \|\| this\.waited;/);
  assert.doesNotMatch(tools, /Reading what is running…/);
  assert.match(tools, /<Stack\n\s+v-if="!settled"\n\s+gap="4"\n\s+aria-busy="true"\n\s+data-testid="tools-loading"/);
});
