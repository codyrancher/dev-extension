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

test('one pager, UiPager in ui/base: DevTable\'s and My Work\'s', () => {
  const read = (file) => fs.readFileSync(new URL(`../${ file }`, import.meta.url), 'utf8');
  const table = read('components/ui/DevTable.vue');
  const pager = read('ui/base/UiPager.vue');

  assert.ok(!fs.existsSync(new URL('../components/ui/Pager.vue', import.meta.url)), 'moved into the library');
  assert.match(read('ui/base/index.ts'), /export \{ default as UiPager \} from '\.\/UiPager\.vue';/);
  assert.match(table, /import Pager from '\.\.\/\.\.\/ui\/base\/UiPager\.vue';/);
  assert.match(table, /attachPageSwipe/);
  // A table keeps its look: First, Previous, the range, Next, Last.
  assert.match(pager, /data-testid="pagination-first"[\s\S]*data-testid="pagination-prev"[\s\S]*ui-pager__label[\s\S]*data-testid="pagination-next"[\s\S]*data-testid="pagination-last"/);
});

test('a finding\'s mark says whether it still needs you', () => {
  // review-findings.ts is run by workspace-rail-shared.test.mjs; its rule is only read here.
  assert.match(fs.readFileSync(new URL('../review-findings.ts', import.meta.url), 'utf8'), /return c\.answered \|\| c\.status === 'skipped' \? '' : c\.status === 'approved' \? 'good' : 'todo';/);
});
