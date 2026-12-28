// A conversation strip with more tabs than fit scrolls sideways and keeps the open one on screen (2026-12-03).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { hiddenEdges, scrollToShow, wheelSideways } from '../tab-scroll.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

// A strip 400 wide at x=100, scrolled 200 in, with a 32 fade at each edge: tabs at 132..468 are clear of it.
const strip = {
  scrollLeft: 200, stripLeft: 100, stripRight: 500, inset: 32,
};

test('a tab already clear of both fades stays where it is', () => {
  assert.equal(scrollToShow({ ...strip, tabLeft: 140, tabRight: 300 }), 200);
  assert.equal(scrollToShow({ ...strip, tabLeft: 132, tabRight: 468 }), 200, 'exactly at the fades');
});

test('a tab past the end is brought in until its end clears the fade, and one before the start until its start does', () => {
  assert.equal(scrollToShow({ ...strip, tabLeft: 600, tabRight: 700 }), 200 + (700 - 468), 'wholly past the end');
  assert.equal(scrollToShow({ ...strip, tabLeft: 420, tabRight: 520 }), 200 + (520 - 468), 'cut by the end');
  assert.equal(scrollToShow({ ...strip, tabLeft: -50, tabRight: 60 }), 200 - (132 + 50), 'wholly before the start');
  assert.equal(scrollToShow({ ...strip, tabLeft: 110, tabRight: 200 }), 200 - (132 - 110), 'cut by the start');
});

test('a tab wider than the strip shows its start, where its mark and name are', () => {
  assert.equal(scrollToShow({ ...strip, tabLeft: 300, tabRight: 900 }), 200 + (300 - 132));
  assert.equal(scrollToShow({ ...strip, tabLeft: 50, tabRight: 650 }), 200 - (132 - 50));
});

test('no inset by default, and the answer may run past the range for the browser to clamp', () => {
  assert.equal(scrollToShow({
    scrollLeft: 0, stripLeft: 0, stripRight: 300, tabLeft: 0, tabRight: 100,
  }), 0);
  assert.equal(scrollToShow({
    scrollLeft: 0, stripLeft: 0, stripRight: 300, tabLeft: 10, tabRight: 100, inset: 32,
  }), -22, 'the first tab: clamped to 0 by the browser');
});

test('only an up-and-down wheel is turned sideways, in pixels whatever it counts in', () => {
  assert.equal(wheelSideways({ deltaY: 100 }), 100);
  assert.equal(wheelSideways({ deltaY: -3, deltaMode: 1 }), -48, 'lines (Firefox)');
  assert.equal(wheelSideways({ deltaY: 1, deltaMode: 2 }, 400), 400, 'pages: the strip\'s width');
  assert.equal(wheelSideways({ deltaX: 40, deltaY: 10 }), 0, 'a trackpad\'s sideways swipe is the browser\'s already');
  assert.equal(wheelSideways({ deltaY: 100, shiftKey: true }), 0, 'Shift and the wheel too');
  assert.equal(wheelSideways({}), 0);
});

test('an edge fades only while tabs are past it', () => {
  assert.deepEqual(hiddenEdges({ scrollLeft: 0, scrollWidth: 400, clientWidth: 400 }), { start: false, end: false }, 'all fit');
  assert.deepEqual(hiddenEdges({ scrollLeft: 0, scrollWidth: 900, clientWidth: 400 }), { start: false, end: true });
  assert.deepEqual(hiddenEdges({ scrollLeft: 250, scrollWidth: 900, clientWidth: 400 }), { start: true, end: true });
  assert.deepEqual(hiddenEdges({ scrollLeft: 499.5, scrollWidth: 900, clientWidth: 400 }), { start: true, end: false }, 'a fractional end');
});

test('the strip scrolls its tabs in a row of their own, with the extras after them, and keeps the open tab in view', () => {
  const tabbed = read('components/tabbed/ConversationTabbed.vue');
  const template = tabbed.slice(tabbed.indexOf('<template>\n  <div\n    class="tabbed-container"'));
  const list = template.slice(template.indexOf('ref="tablist"'), template.indexOf('\n      </ul>\n'));

  assert.match(template, /<div\n\s+v-if="!hideTabs"\n\s+class="tab-strip"/);
  assert.match(list, /@scroll\.passive="noteEdges"\n\s+@wheel="onStripWheel"/);
  assert.match(list, /<slot\n\s+v-if="sideTabs"\n\s+name="tab-row-extras"/, 'in the list only for side tabs, as the shell has it');
  assert.match(template, /<\/ul>\n\s+<div\n\s+v-if="!sideTabs && more"\n\s+class="tab-more"\n[\s\S]*?<\/UiMenu>\n\s+<\/div>\n\s+<div\n\s+v-if="!sideTabs && \$slots\['tab-row-extras'\]"\n\s+class="tab-row-extras"\n\s+>\n\s+<slot name="tab-row-extras" \/>/, 'after the scrolling list and its menu, so it never scrolls away');

  assert.match(tabbed, /> \.tabs\.horizontal \{[\s\S]*?--strip-fade: 32px;[\s\S]*?overflow-x: {6}auto;\n\s+overflow-y: {6}hidden;/);
  assert.match(tabbed, /getComputedStyle\(strip\)\.getPropertyValue\('--strip-fade'\)/, 'the open tab is kept clear of the fade the CSS draws');
  assert.match(tabbed, /activeTabName\(\) \{\n\s+this\.\$nextTick\(\(\) => this\.showActive\(true\)\);/, 'on every choice of tab');
  assert.match(tabbed, /const order = tabs\.map\(\(t\) => t\.name\)\.join\('\\n'\);\n\n\s+if \(order !== this\.stripOrder\) \{\n\s+this\.stripOrder = order;\n\s+this\.\$nextTick\(\(\) => \{\n\s+this\.observeStrip\(\);\n\s+this\.showActive\(\);/, 'a tab added, closed or moved, and not a label that changed');
  assert.match(tabbed, /new ResizeObserver\(/, 'and when the strip or a tab changes width');
  assert.match(tabbed, /beforeUnmount\(\) \{\n\s+this\.stripObserver\?\.disconnect\(\);/);
  assert.match(tabbed, /\.tabs\.horizontal,\n\.tab-strip \.tab-row-extras \{/, 'the New split and the drawer\'s menu keep their sizes outside the list');
});
