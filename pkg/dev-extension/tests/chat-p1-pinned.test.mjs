// Chats P1, N=2 on 0.3.10006 (phone): a message went not sent and gained BTN-1's row, which grew under the jump row;
// Send again was below the fold, and "bottom" was lit. At the bottom, the transcript stays there while what is in it
// grows, and only the reader's own scroll up leaves it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';

import { read } from './chat-p1-page-rig.mjs';

const pane = read('components/ChatPane.vue');
const turns = read('components/chat/ChatTurns.vue');

/** ChatPane's own method, on a stand-in `this`. */
function method(name) {
  const at = pane.indexOf(`    ${ name }() {`);

  assert.ok(at >= 0, `ChatPane has ${ name }`);

  // eslint-disable-next-line no-new-func
  return new Function(`return function ${ pane.slice(at + 4, pane.indexOf('\n    },', at) + 6) }`)();
}

/** A log 600 high over `height` of content, scrolled to `top`. */
function log(height, top) {
  return { scrollHeight: height, clientHeight: 600, scrollTop: top };
}

function pane$(el, atBottom = true) {
  const self = {
    atBottom, lastLogTop: el.scrollTop, ended: 0, logEl: () => el,
    scrollToEnd(force) {
      assert.equal(force, true);
      el.scrollTop = el.scrollHeight - el.clientHeight;
      this.ended++;
    },
  };

  return self;
}

test('at the bottom, a scroll the layout made (what is in the log grew) is followed down, and no jump is offered', () => {
  const onScroll = method('onScroll');
  const el = log(2000, 1400);
  const self = pane$(el);

  // BTN-1's row: 64 more under the bottom; the browser moved nothing, or moved the log down a little.
  for (const top of [1400, 1410]) {
    el.scrollHeight += 64;
    el.scrollTop = top;
    onScroll.call(self);
    assert.equal(self.atBottom, true, `still at the bottom (${ top })`);
    assert.equal(el.scrollHeight - el.scrollTop - el.clientHeight, 0, 'and down to it');
  }
  assert.equal(self.ended, 2);
  // Each move to the end is a scroll too, and the next reading starts from it: a big growth, followed, then the
  // reader's scroll up from the new end (still below where they first were) leaves the bottom.
  onScroll.call(self);
  el.scrollHeight += 1000;
  onScroll.call(self);
  assert.equal(self.ended, 3);
  onScroll.call(self);
  el.scrollTop -= 300;
  onScroll.call(self);
  assert.deepEqual([self.atBottom, self.ended], [false, 3], 'up from the new end');
});

test('the reader\'s own scroll up leaves the bottom, and one back down to it is the bottom again', () => {
  const onScroll = method('onScroll');
  const el = log(2000, 1400);
  const self = pane$(el);

  el.scrollTop = 1200;
  onScroll.call(self);
  assert.deepEqual([self.atBottom, self.ended], [false, 0], 'up: the jump is offered');
  // Away from the bottom, content growing does not pull the reader down.
  el.scrollHeight += 64;
  onScroll.call(self);
  assert.deepEqual([self.atBottom, self.ended], [false, 0]);
  el.scrollTop = 1300;
  onScroll.call(self);
  assert.equal(self.atBottom, false, 'down, not yet at it');
  el.scrollTop = el.scrollHeight - el.clientHeight - 10;
  onScroll.call(self);
  assert.equal(self.atBottom, true, 'within 40 of it');
  // A small scroll up within the 40 stays at the bottom.
  el.scrollTop -= 20;
  onScroll.call(self);
  assert.equal(self.atBottom, true);
});

test('the log\'s observer watches what is in the log, not the log\'s own box alone', () => {
  assert.match(pane, /this\.logObserver\.observe\(logNode\);[\s\S]{0,400}for \(const child of logNode\.children\) \{\n\s+this\.logObserver\.observe\(child\);/);
  // What it does on a change: back to the bottom only when it was there, and not for an open card's own changes.
  assert.match(pane, /new ResizeObserver\(\(\) => \{[\s\S]{0,400}const follow = followsGrowth\([^\n]+\n\n\s+if \(this\.atBottom && follow\) \{\n\s+this\.scrollToEnd\(true\);/);
});

/** InlineChat's transcript (ChatTurns.vue, `<script setup>`): its own onScroll, on a stand-in log, as a pane$ is. */
function turnsPane(el) {
  const at = turns.indexOf('let lastTop = 0;');
  const end = turns.indexOf('\n}\n', turns.indexOf('function onScroll(', at)) + 3;

  assert.ok(at >= 0, 'ChatTurns keeps the last top');
  const self = { atBottom: true, ended: 0 };
  // eslint-disable-next-line no-new-func
  const onScroll = new Function('logEl', 'atBottom', 'scrollToEnd', `${ stripTypeScriptTypes(turns.slice(at, end)) }; return onScroll;`)(
    () => el,
    { get value() { return self.atBottom; }, set value(v) { self.atBottom = v; } },
    (force) => {
      assert.equal(force, true);
      el.scrollTop = el.scrollHeight - el.clientHeight;
      self.ended++;
    },
  );

  return { self, onScroll };
}

test('InlineChat\'s transcript (ChatTurns) keeps to the same rule: layout followed, the reader\'s scroll up leaves', () => {
  const el = log(2000, 1400);
  const { self, onScroll } = turnsPane(el);

  onScroll();
  el.scrollHeight += 64;
  onScroll();
  assert.deepEqual([self.atBottom, self.ended], [true, 1], 'grew at the bottom: followed');
  assert.equal(el.scrollHeight - el.scrollTop - el.clientHeight, 0);
  onScroll();
  el.scrollHeight += 1000;
  onScroll();
  onScroll();
  el.scrollTop -= 300;
  onScroll();
  assert.deepEqual([self.atBottom, self.ended], [false, 2], 'up from the new end leaves');
  el.scrollHeight += 64;
  onScroll();
  assert.deepEqual([self.atBottom, self.ended], [false, 2], 'away from the bottom, growth does not pull');
  el.scrollTop = el.scrollHeight - el.clientHeight - 10;
  onScroll();
  assert.equal(self.atBottom, true);
});

test('ChatTurns\' observer watches what is in the log too, and acts only at the bottom', () => {
  assert.match(turns, /logObserver\.observe\(el\);[\s\S]{0,400}for \(const child of el\.children\) \{\n\s+logObserver\.observe\(child\);/);
  assert.match(turns, /new ResizeObserver\(\(\) => \{[\s\S]{0,400}const follow = followsGrowth\([^\n]+\n\n\s+if \(atBottom\.value && follow\) \{\n\s+scrollToEnd\(true\);/);
});
