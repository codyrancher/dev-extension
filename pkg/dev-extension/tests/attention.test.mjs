// Where a link lands (design/attention.ts): the keyboard goes there, and stays there only until the person goes elsewhere.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { press } from './sfc-mount-rig.mjs';
import { attend, clearAttention } from '../design/attention.ts';

globalThis.KeyboardEvent = window.KeyboardEvent;

function page() {
  document.body.innerHTML = '<div id="card" tabindex="-1">card</div><div id="other" tabindex="-1">other</div><input id="box">';
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });

  return Object.fromEntries(['card', 'other', 'box'].map((id) => [id, document.getElementById(id)]));
}

test('a dialog that takes the focus as it opens gives it back to the landing; a press by the person does not', (t) => {
  t.after(() => mock.timers.reset());
  const { card, box } = page();

  attend(card);
  mock.timers.tick(1);
  box.focus();
  mock.timers.tick(350);
  assert.equal(document.activeElement, card, 'taken by nobody\'s press');
  press(box);
  box.focus();
  mock.timers.tick(600);
  assert.equal(document.activeElement, box, 'what is typed next goes where they pressed');
  assert.equal(card.getAttribute('data-attention'), null, 'faded');
});

test('a landing at once after another leaves nothing of the first listening', (t) => {
  t.after(() => mock.timers.reset());
  const { card, other } = page();
  let read = 0;

  attend(card, { hold: 'read', onRead: () => read++ });
  mock.timers.tick(1);
  press(card);
  assert.equal(read, 1, 'a press on it is reading it');
  attend(card, { hold: 'read', onRead: () => read++ });
  attend(other);
  mock.timers.tick(1);
  press(card);
  assert.equal(read, 1);
  clearAttention();
});
