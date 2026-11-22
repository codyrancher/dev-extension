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

test('DevTable and WorkspaceRail both use the unified Pager component', () => {
  const table = fs.readFileSync(new URL('../components/ui/DevTable.vue', import.meta.url), 'utf8');
  const rail = fs.readFileSync(new URL('../components/WorkspaceRail.vue', import.meta.url), 'utf8');

  assert.match(table, /import Pager from '\.\/Pager\.vue'/);
  assert.match(table, /attachPageSwipe/);
  assert.match(rail, /import Pager from '\.\/ui\/Pager\.vue'/);
  assert.match(rail, /<Pager/);
});
