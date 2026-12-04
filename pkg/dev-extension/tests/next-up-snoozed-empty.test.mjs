// A tab (or a filter) with only snoozed cards keeps its Snoozed section, under an empty sentence that says nothing else
// waits there (the person, 2026-12-04): the empty notice and the list were one v-if chain, so with no card waiting the
// list, and Snoozed inside it, were never drawn. The jump bar is drawn only with two chips or more: Snoozed alone sat
// 40 above the section it jumps to (the review, 2026-12-04).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nextUpEmptySentence } from '../next-up-filter.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const WIDGET = fs.readFileSync(path.join(PKG, 'components/home/widgets/NextUpWidget.vue'), 'utf8');
const TEMPLATE = WIDGET.slice(WIDGET.indexOf('\n<template>'));
const FIRST_RUN = 'Next up ranks what needs you. Nothing is waiting on you right now.';

test('with nothing snoozed, the empty sentence is what it was', () => {
  assert.equal(nextUpEmptySentence({
    filter: 'documentation', cards: 9, filtered: true, all: 8, firstRun: FIRST_RUN,
  }), 'No Documentation card matches this filter. 8 cards under All do.');
  assert.equal(nextUpEmptySentence({
    filter: 'review', cards: 9, filtered: true, all: 1,
  }), 'No Review card matches this filter. One card under All does.');
  assert.equal(nextUpEmptySentence({ filter: 'all', cards: 9, filtered: true }), 'No card matches this filter.');
  assert.equal(nextUpEmptySentence({ filter: 'documentation', cards: 9, firstRun: FIRST_RUN }), 'No Documentation cards right now. Everything else is under All.');
  assert.equal(nextUpEmptySentence({ filter: 'all', cards: 0, firstRun: FIRST_RUN }), FIRST_RUN);
  assert.equal(nextUpEmptySentence({ filter: 'documentation', cards: 0, filtered: true, firstRun: FIRST_RUN }), FIRST_RUN, 'no work at all: what Next up is');
});

test('with snoozed cards here, it says nothing else waits, and that they are below', () => {
  assert.equal(nextUpEmptySentence({
    filter: 'documentation', cards: 9, filtered: true, all: 9, snoozed: 5,
  }), 'Only the 5 snoozed Documentation cards below match this filter. 9 cards under All do.');
  assert.equal(nextUpEmptySentence({
    filter: 'documentation', cards: 9, filtered: true, all: 1, snoozed: 1,
  }), 'Only the one snoozed Documentation card below matches this filter. One card under All does.');
  assert.equal(nextUpEmptySentence({ filter: 'all', cards: 9, filtered: true, snoozed: 2 }), 'Only the 2 snoozed cards below match this filter.');
  assert.equal(nextUpEmptySentence({ filter: 'all', cards: 9, filtered: true, snoozed: 1 }), 'Only the one snoozed card below matches this filter.');
  assert.equal(nextUpEmptySentence({ filter: 'documentation', cards: 9, snoozed: 5 }), 'No Documentation cards right now apart from the 5 snoozed below. Everything else is under All.');
  assert.equal(nextUpEmptySentence({ filter: 'newdoc', cards: 9, snoozed: 1 }), 'No New doc cards right now apart from the one snoozed below. Everything else is under All.');
  assert.equal(nextUpEmptySentence({ filter: 'all', cards: 0, snoozed: 3, firstRun: FIRST_RUN }), 'Nothing needs you here apart from the 3 snoozed below.');
  assert.equal(nextUpEmptySentence({ filter: 'review', cards: 0, snoozed: 1, firstRun: FIRST_RUN }), 'Nothing needs you here apart from the one snoozed below.');
  assert.equal(nextUpEmptySentence({ filter: 'not-a-tab', cards: 4, snoozed: 2 }), 'Nothing needs you here apart from the 2 snoozed below.', 'an unknown tab is All');
});

test('the widget says the sentence from this tab and filter\'s own snoozed cards', () => {
  const body = WIDGET.slice(WIDGET.indexOf('    emptySentence() {'), WIDGET.indexOf('    emptyAction() {'));

  assert.match(body, /return nextUpEmptySentence\(\{/);
  assert.match(body, /filter: this\.filter, cards: this\.listed\.items\.length, filtered: this\.viewParsed\.terms\.length > 0, all: this\.filterCounts\.all, snoozed: this\.allSnoozed\.length, firstRun: emptySentence\(this\.widget\),/);
  // allSnoozed is this tab and filter's, as the Snoozed section and its chip count them.
  assert.match(WIDGET, /allSnoozed\(\) \{\n\s+return this\.filteredGroups\.flatMap\(\(g\) => g\.snoozed\);/);
});

/** The template attribute `attr` of the element whose opening tag holds `marker`, as an expression over `scope`. */
function condition(marker, attr) {
  const at = TEMPLATE.indexOf(marker);

  assert.ok(at > 0, `${ marker } is in the template`);
  const open = TEMPLATE.lastIndexOf('<', at);
  const tag = TEMPLATE.slice(open, TEMPLATE.indexOf('>', at) + 1);
  const value = new RegExp(`\\s${ attr }="([^"]*)"`).exec(tag);

  assert.ok(value, `${ marker } has ${ attr }: ${ tag.slice(0, 160) }`);

  // Template expressions read the component's own names, as `with` reads them (a sloppy-mode Function body).
  // eslint-disable-next-line no-new-func
  return (scope) => new Function('scope', `with (scope) { return (${ value[1] }); }`)(scope);
}

/** A one-line computed of the widget's, as a function of `this`. */
function computed(name) {
  const body = new RegExp(`\\n {4}${ name }\\(\\) \\{\\n\\s+return ([^;]+);\\n {4}\\},`).exec(WIDGET);

  assert.ok(body, `${ name } is a computed`);

  // eslint-disable-next-line no-new-func
  return new Function(`return ${ body[1] };`);
}

const nothingWaits = computed('nothingWaits');
const jumpTargets = computed('jumpTargets');

const emptyNotice = condition('data-testid="next-up-nothing"', 'v-else-if');
// Whole, not clamped to two lines, while it says where the snoozed cards are: on a phone the clause was cut off.
const emptyWraps = condition('data-testid="next-up-nothing"', ':wrap');
const githubNotice = condition('data-testid="next-up-github-line"', 'v-if');
const list = condition('ref="list"', 'v-if');
const jumpBar = condition('data-testid="workbench-jump-bar"', 'v-if');
const snoozedChip = condition('data-testid="workbench-jump-snoozed"', 'v-if');
const snoozedSection = condition('<SnoozedSection', 'v-if');

/** What is drawn: the GitHub line, else the empty notice (one chain), and the list beside them. */
function drawn(state) {
  const scope = {
    githubLine: '', loading: false, hero: null, queueMissing: '', syncing: false, narrow: false, sections: [], allSnoozed: [], snoozedSections: [], ...state,
  };

  scope.flat = scope.hero ? [scope.hero] : [];
  scope.nothingWaits = nothingWaits.call(scope);
  scope.jumpTargets = jumpTargets.call(scope);
  const notice = githubNotice(scope) ? 'github' : (emptyNotice(scope) ? 'empty' : '');
  const listed = !!list(scope);

  return {
    notice, wrap: notice === 'empty' && !!emptyWraps(scope), list: listed, jumpBar: listed && !!jumpBar(scope), snoozedChip: listed && !!jumpBar(scope) && !!snoozedChip(scope), snoozed: listed && !!snoozedSection(scope),
  };
}

test('a tab with only snoozed cards: the empty sentence, then the list with its Snoozed section, and no jump bar', () => {
  const asleep = { allSnoozed: [{ key: 'a' }, { key: 'b' }], snoozedSections: [{ id: 'reason' }] };

  assert.deepEqual(drawn(asleep), {
    notice: 'empty', wrap: true, list: true, jumpBar: false, snoozedChip: false, snoozed: true,
  }, 'Snoozed would be its only chip, right above the section');
  assert.deepEqual(drawn({ ...asleep, narrow: true }), {
    notice: 'empty', wrap: true, list: true, jumpBar: false, snoozedChip: false, snoozed: true,
  }, 'on a phone, no jump bar: the line under the filter says how many are snoozed');
});

test('nothing at all, cards, loading and a GitHub line are drawn as they were', () => {
  assert.deepEqual(drawn({}), {
    notice: 'empty', wrap: false, list: false, jumpBar: false, snoozedChip: false, snoozed: false,
  }, 'nothing waits and nothing is snoozed: the sentence alone');
  const card = { key: 'c' };

  assert.deepEqual(drawn({ hero: card, sections: [{ id: 'yours' }] }), {
    notice: '', wrap: false, list: true, jumpBar: false, snoozedChip: false, snoozed: false,
  }, 'one section and nothing snoozed: no jump bar');
  assert.deepEqual(drawn({ hero: card, sections: [{ id: 'yours' }, { id: 'waiting' }] }).jumpBar, true);
  assert.deepEqual(drawn({ hero: card, sections: [{ id: 'yours' }, { id: 'waiting' }], narrow: true }).jumpBar, false, 'no bar on a phone');
  assert.deepEqual(drawn({
    hero: card, sections: [{ id: 'yours' }], allSnoozed: [card], snoozedSections: [{ id: 'later' }],
  }), {
    notice: '', wrap: false, list: true, jumpBar: true, snoozedChip: true, snoozed: true,
  });
  assert.deepEqual(drawn({ loading: true, allSnoozed: [card], snoozedSections: [{ id: 'later' }] }), {
    notice: '', wrap: false, list: true, jumpBar: false, snoozedChip: false, snoozed: false,
  }, 'loading: the skeletons');
  assert.deepEqual(drawn({ githubLine: 'GitHub is disconnected.', allSnoozed: [card], snoozedSections: [{ id: 'later' }] }).list, false, 'the GitHub line alone, as before');
  assert.deepEqual(drawn({ githubLine: 'GitHub is disconnected.' }).notice, 'github');
});

test('the Snoozed section is inside the list, after its sections', () => {
  const open = TEMPLATE.indexOf('ref="list"');
  const close = TEMPLATE.indexOf('\n        </Stack>\n', open);
  const section = TEMPLATE.indexOf('<SnoozedSection', open);

  assert.ok(section > open && section < close, 'SnoozedSection is drawn by the list');
  const sections = TEMPLATE.indexOf(':data-testid="`workbench-section-${ section.id }`"', open);

  assert.ok(sections > open && sections < section, 'after the sections');
});

/** The widget's own spy(), run over a list whose section headings sit at `tops` (px from the top of the window). */
function spy(state, tops = {}) {
  const body = /\n {4}spy\(\) \{\n([\s\S]*?)\n {4}\},\n/.exec(WIDGET);

  assert.ok(body, 'spy is a method');
  const heading = (id) => (id in tops ? { getBoundingClientRect: () => ({ top: tops[id], bottom: tops[id] + 20 }) } : null);
  const root = { querySelector: (selector) => heading(/workbench-section-([^"]+)"/.exec(selector)?.[1]) };
  const self = {
    $refs: { list: { $el: root } }, sections: [], allSnoozed: [], inView: 'stale', ...state,
  };

  self.jumpTargets = jumpTargets.call(self);

  // eslint-disable-next-line no-new-func
  new Function('window', body[1]).call(self, { innerHeight: 900 });

  return self.inView;
}

test('with no jump bar, nothing is marked; with one, the section in view, and never a first section that is not there', () => {
  const asleep = { allSnoozed: [{ key: 'a' }] };

  assert.equal(spy(asleep, { snoozed: 600 }), '', 'only snoozed cards: no bar to mark, and no section 0 read');
  assert.equal(spy(asleep, { snoozed: 100 }), '');
  assert.equal(spy({ ...asleep, sections: [{ id: 'yours' }] }, { yours: 500, snoozed: 800 }), 'yours', 'one section and Snoozed: two chips');
  assert.equal(spy({ ...asleep, sections: [{ id: 'yours' }] }, { yours: 10, snoozed: 100 }), 'snoozed');
  const two = { sections: [{ id: 'yours' }, { id: 'waiting' }] };

  assert.equal(spy(two, { yours: 500, waiting: 800 }), 'yours', 'none up yet: the first section');
  assert.equal(spy(two, { yours: 50, waiting: 200 }), 'waiting');
  assert.equal(spy({ ...two, ...asleep }, { yours: 10, waiting: 20, snoozed: 100 }), 'snoozed');
  assert.equal(spy({ sections: [{ id: 'yours' }] }), '', 'one section and nothing snoozed: no bar, nothing marked');
});
