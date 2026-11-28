import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { swipeDirection } from '../design/swipe-page.mjs';

test('swipeDirection distinguishes horizontal page swipes from vertical scrolls and short taps', () => {
  assert.equal(swipeDirection(-80, 10), 1, 'swipe left advances to next page');
  assert.equal(swipeDirection(80, -12), -1, 'swipe right goes to previous page');
  assert.equal(swipeDirection(-30, 0), 0, 'short horizontal move is ignored');
  assert.equal(swipeDirection(-70, 70), 0, 'diagonal scroll is ignored');
  assert.equal(swipeDirection(5, -120), 0, 'vertical scroll is ignored');
});

test('one pager, UiPager in ui/base: DevTable\'s range form and the findings section\'s markers', () => {
  const read = (file) => fs.readFileSync(new URL(`../${ file }`, import.meta.url), 'utf8');
  const table = read('components/ui/DevTable.vue');
  const pager = read('ui/base/UiPager.vue');
  const section = read('components/review/FindingsSection.vue');

  assert.ok(!fs.existsSync(new URL('../components/ui/Pager.vue', import.meta.url)), 'moved into the library');
  assert.match(read('ui/base/index.ts'), /export \{ default as UiPager \} from '\.\/UiPager\.vue';/);
  assert.match(table, /import Pager from '\.\.\/\.\.\/ui\/base\/UiPager\.vue';/);
  assert.match(table, /attachPageSwipe/);
  // A table keeps its look: First, Previous, the range, Next, Last.
  assert.match(pager, /data-testid="pagination-first"[\s\S]*data-testid="pagination-prev"[\s\S]*ui-pager__label[\s\S]*data-testid="pagination-next"[\s\S]*data-testid="pagination-last"/);
  // Findings: icon buttons named for the noun and a numbered box per item at every count (the person, 2026-11-27:
  // "go back to the boxes"), wrapping on a desktop and scrolling inside their row on a phone, the current one in view.
  assert.match(pager, /<UiIconButton\n\s+icon="icon-chevron-left"\n\s+tone="default"\n\s+:aria-label="`Previous \$\{ noun \}`"/);
  assert.doesNotMatch(pager, /picker|UiMenu|UiActionSheet|\bmax:/, 'no picker form');
  assert.match(pager, /&__markers \{\n\s+display: {5}flex;\n\s+flex-wrap: {3}wrap;/);
  assert.match(pager, /&__markers \{\n(?:\s+--ui-pager-fade-[a-z]+: +0px;\n)+\n\s+flex: {12}1 1 auto;\n\s+flex-wrap: {7}nowrap;\n\s+overflow-x: {6}auto;/);
  assert.match(pager, /row\.scrollLeft \+= \(b\.left \+ b\.width \/ 2\) - \(r\.left \+ r\.width \/ 2\);/);
  assert.match(pager, /role="group"\n\s+:aria-label="`\$\{ Noun \}s`"\n\s+@keydown="onKey"/, 'one tab stop, the arrows inside');
  assert.match(pager, /:tabindex="idx === focusAt \? 0 : -1"\n\s+:aria-current="idx \+ 1 === page \? 'true' : null"/);
  assert.match(pager, /const to = \{ ArrowLeft: this\.focusAt - 1, ArrowRight: this\.focusAt \+ 1, Home: 0, End: last \}\[event\.key\];/);
  // The current marker is ringed, never filled; marked good is the done tokens and a check; nothing amber.
  assert.match(pager, /&--on \{\n\s+box-shadow: {2}inset 0 0 0 2px var\(--dev-accent\);/);
  assert.match(pager, /&--good \{\n\s+border-color: var\(--status-done\);/);
  assert.doesNotMatch(pager, /--warning|pr-warning/);
  assert.match(section, /<UiPager\n\s+v-if="paged"[\s\S]{0,200}:items="markers"\n\s+:noun="isFindings \? 'finding' : 'thread'"/);
});

test('a marker\'s name says its place, whether it still needs you, and which is current', async() => {
  const { markersOf, markState, nextToGo, countLine } = await import('../review-findings.ts').catch(() => ({}));

  // review-findings.ts is TypeScript; its rules are mirrored by name here where node cannot load it.
  if (!markersOf) {
    const src = fs.readFileSync(new URL('../review-findings.ts', import.meta.url), 'utf8');

    assert.match(src, /return c\.answered \|\| c\.status === 'skipped' \? '' : c\.status === 'approved' \? 'good' : 'todo';/);
    assert.match(src, /return `All \$\{ tally\.all \} marked good\$\{ skipped \}`;/);
    assert.match(src, /return `\$\{ tally\.good \} \$\{ short \? 'good' : 'marked good' \} · \$\{ tally\.all - tally\.good \} to go\$\{ skipped \}`;/);
    assert.match(src, /const i = \(from \+ step\) % items\.length;/, 'N goes round');

    return;
  }
  const items = [{ local: true, status: 'approved' }, { local: true, status: 'pending' }];

  assert.deepEqual(markersOf(items).map((m) => m.state), ['good', 'todo']);
  assert.equal(markState({ local: true, answered: true }), '');
  assert.equal(nextToGo(items, 1), 1);
  assert.equal(countLine({ all: 2, good: 1 }), '1 marked good · 1 to go');
});

// UiPager's pure function, lifted out of the component's script as written.
const pagerSource = fs.readFileSync(new URL('../ui/base/UiPager.vue', import.meta.url), 'utf8');
const edgesSource = pagerSource.slice(pagerSource.indexOf('function scrollEdges('), pagerSource.indexOf('\n}\n', pagerSource.indexOf('function scrollEdges(')) + 2);
// eslint-disable-next-line no-new-func
const scrollEdges = new Function(`${ edgesSource }\nreturn scrollEdges;`)();

test('scrollEdges: an edge fades only while boxes lie past it', () => {
  // A phone's row at 390: 248 of 432 shown.
  assert.deepEqual(scrollEdges({ scrollLeft: 0, scrollWidth: 432, clientWidth: 248 }), { start: false, end: true }, 'at the start: more to the right');
  assert.deepEqual(scrollEdges({ scrollLeft: 92, scrollWidth: 432, clientWidth: 248 }), { start: true, end: true }, 'in the middle: both');
  assert.deepEqual(scrollEdges({ scrollLeft: 184, scrollWidth: 432, clientWidth: 248 }), { start: true, end: false }, 'at the end: more to the left');
  // Centering a box lands on fractions, and a desktop's wrapped boxes never scroll.
  assert.deepEqual(scrollEdges({ scrollLeft: 0.5, scrollWidth: 432, clientWidth: 248 }), { start: false, end: true });
  assert.deepEqual(scrollEdges({ scrollLeft: 183.5, scrollWidth: 432, clientWidth: 248 }), { start: true, end: false });
  assert.deepEqual(scrollEdges({ scrollLeft: 0, scrollWidth: 284, clientWidth: 284 }), { start: false, end: false }, 'nothing hidden');
  assert.deepEqual(scrollEdges({ scrollLeft: 0, scrollWidth: 249, clientWidth: 248 }), { start: false, end: false }, 'a pixel of rounding');
  assert.deepEqual(scrollEdges({}), { start: false, end: false }, 'no row');
});

test('UiPager on a phone: the edge with more boxes past it fades, on scroll and resize, and the current box stays in view', () => {
  const pager = pagerSource;
  const phone = pager.slice(pager.indexOf('@media (max-width: 760px)'));

  // The fade is a mask in the phone's block only (a desktop's boxes wrap, and a mask would clip their focus rings).
  assert.doesNotMatch(pager.slice(0, pager.indexOf('@media (max-width: 760px)')), /mask-image/);
  assert.match(phone, /-webkit-mask-image: linear-gradient\(to right, transparent, currentColor var\(--ui-pager-fade-start\), currentColor calc\(100% - var\(--ui-pager-fade-end\)\), transparent\);\n\s+mask-image: {9}linear-gradient\(to right, transparent, currentColor var\(--ui-pager-fade-start\), currentColor calc\(100% - var\(--ui-pager-fade-end\)\), transparent\);/);
  assert.match(phone, /&__markers--fade-start \{ --ui-pager-fade-start: 48px; \}\n\s+&__markers--fade-end {3}\{ --ui-pager-fade-end: {3}48px; \}/);
  assert.match(pager, /:class="\{ 'ui-pager__markers--fade-start': fadeStart, 'ui-pager__markers--fade-end': fadeEnd \}"/);
  assert.match(pager, /@keydown="onKey"\n\s+@scroll\.passive="edges"/, 'updated on scroll');
  assert.match(pager, /const \{ start, end \} = scrollEdges\(this\.\$refs\.row \|\| \{\}\);\n\s+this\.fadeStart = start;\n\s+this\.fadeEnd = end;/);
  // keepInView runs on open (mounted), on a page change, when the boxes arrive, and on every resize of the row, and
  // always ends by reading the edges.
  assert.match(pager, /mounted\(\) \{\n\s+this\.\$nextTick\(\(\) => this\.track\(\)\);/);
  assert.match(pager, /page\(now\) \{\n\s+this\.focusAt = Math\.max\(0, now - 1\);\n\s+this\.\$nextTick\(\(\) => this\.keepInView\(\)\);/);
  assert.match(pager, /'items\.length'\(\) \{\n\s+this\.\$nextTick\(\(\) => this\.track\(\)\);/);
  assert.match(pager, /this\.resized = new ResizeObserver\(\(\) => this\.keepInView\(\)\);\n\s+this\.resized\.observe\(row\);/);
  assert.match(pager, /beforeUnmount\(\) \{\n\s+this\.resized\?\.disconnect\(\);/);
  assert.match(pager, /row\.scrollLeft \+= \(b\.left \+ b\.width \/ 2\) - \(r\.left \+ r\.width \/ 2\);\n\s+\}\n\s+this\.edges\(\);/);
  // The boxes keep their 44 and the one tab stop.
  assert.match(phone, /&__marker \{\n\s+flex: {7}0 0 auto;\n\s+min-width: {2}44px;\n\s+height: {5}44px;/);
  assert.match(pager, /:tabindex="idx === focusAt \? 0 : -1"/);
});
