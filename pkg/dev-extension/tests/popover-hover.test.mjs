// UiPopover's `hover` mode (2026-12-20, the footer's status item and the Rancher cards off its rows), compiled and
// mounted: the pointer and the focus open it on hover-open.ts's delays, a click or a key pins it, the arrows move
// through its rows, Escape and Tab close it the way the design says, and a cascade off a row keeps both open. And every
// caller that passes `open` gets what it got before: nothing listened for, the Tab-closes rule, no `toggle`.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import {
  Vue, compile, mount, flush, key, pointer, click, press, read,
} from './sfc-mount-rig.mjs';

const { placeMenu } = await import('../menu-place.mjs');
const { openLayer, depthOf, dismissLayers } = await import('../components/layers.ts');
const focus = await import('../components/focus.ts');
const { aimAt, hoverOpen, onTheWay } = await import('../components/hover-open.ts');

const Pop = compile('components/DevPopover.vue', {
  placeMenu, depthOf, openLayer, hoverOpen, aimAt, ...focus,
});
const { h, ref } = Vue;

mock.timers.enable({ apis: ['setTimeout'] });

/** The footer's shape: an item, a list above it with two rows and a Rancher row whose card opens to its left. */
function footer({ events = [] } = {}) {
  const shown = mount(() => h(Pop, {
    hover:        true,
    side:         'above',
    role:         'group',
    'aria-label': 'Ranchers',
    onToggle:     (now) => events.push(['toggle', now]),
    onClose:      (why) => events.push(['close', why]),
  }, {
    trigger: ({ attrs }) => h('button', { ...attrs, id: 'item' }, 'All up'),
    default: () => [
      h('a', { href: '#tools', id: 'row-browser' }, 'Shared browser'),
      h('button', { id: 'row-host' }, 'This Rancher'),
      h(Pop, {
        hover: 'cascade', side: 'left', role: 'dialog', 'aria-label': 'alpha', onToggle: (now) => events.push(['card', now]),
      }, {
        trigger: ({ attrs }) => h('button', { ...attrs, id: 'row-alpha' }, 'alpha'),
        default: () => [h('button', { id: 'copy' }, 'Copy'), h('button', { id: 'delete' }, 'Delete')],
      }),
    ],
  }));

  return { ...shown, $: (id) => document.getElementById(id), events };
}

const list = () => document.querySelector('[role="group"].dev-popover');
const card = () => document.querySelector('[role="dialog"].dev-popover');
const tick = async(ms) => {
  mock.timers.tick(ms);
  await flush();
};

test('callers that pass `open` keep today\'s popover: no trigger, nothing listened for, Tab closes it back to its control', async() => {
  const open = ref(false);
  const closes = [];
  const anchor = document.createElement('button');

  document.body.appendChild(anchor);
  const shown = mount(() => h(Pop, { open: open.value, anchor, onClose: (why) => closes.push(why) }, {
    trigger: () => h('button', { id: 'never' }, 'never drawn'),
    default: () => [h('button', { id: 'menu-row' }, 'Row')],
  }));

  await flush();
  assert.equal(document.getElementById('never'), null, 'the trigger slot is for `hover` alone');
  assert.equal(document.querySelector('.dev-popover'), null, 'shut until `open`');
  pointer(anchor, 'pointerenter');
  await tick(1000);
  assert.equal(document.querySelector('.dev-popover'), null, 'the pointer opens nothing');

  open.value = true;
  await flush();
  const panel = document.querySelector('.dev-popover');

  assert.ok(panel);
  assert.equal(panel.getAttribute('role'), 'menu');
  assert.equal(panel.hasAttribute('id'), false, 'no id of its own');
  pointer(panel, 'pointerleave');
  await tick(1000);
  assert.ok(document.querySelector('.dev-popover'), 'the pointer leaving closes nothing either');
  document.getElementById('menu-row').focus();
  const tab = key(document.activeElement, 'Tab');

  assert.ok(tab.defaultPrevented, 'Tab from inside is taken');
  assert.deepEqual(closes, ['tab']);
  assert.equal(document.activeElement, anchor, 'and the focus is back on the control');
  assert.ok(document.querySelector('.dev-popover'), 'still the caller\'s to shut');
  key(document.body, 'Escape');
  assert.deepEqual(closes, ['tab', 'escape']);
  shown.unmount();
  anchor.remove();
});

test('the pointer opens it after 300 ms and it goes 250 ms after the pointer leaves; the panel keeps it', async(t) => {
  const ui = footer();

  t.after(() => ui.unmount());
  const item = ui.$('item');

  assert.equal(item.getAttribute('aria-expanded'), 'false');
  assert.equal(item.hasAttribute('aria-controls'), false, 'no IDREF to a panel that is not there');
  assert.equal(item.hasAttribute('aria-haspopup'), false, 'a group is no popup role');
  pointer(item, 'pointerenter');
  await tick(299);
  assert.equal(list(), null, 'not before the delay: running the pointer along the footer flashes nothing');
  await tick(1);
  assert.ok(list(), 'open');
  assert.equal(item.getAttribute('aria-expanded'), 'true');
  assert.equal(item.getAttribute('aria-controls'), list().id);
  assert.match(list().id, /^dev-popover-\d+$/);
  assert.deepEqual(ui.events, [['toggle', true]]);

  pointer(item, 'pointerleave');
  await tick(200);
  pointer(list(), 'pointerenter');
  await tick(1000);
  assert.ok(list(), 'the pointer crossed to the list in time, and the list stays while it is on it');
  pointer(list(), 'pointerleave');
  await tick(249);
  assert.ok(list());
  await tick(1);
  assert.equal(list(), null, 'gone 250 ms after the pointer left');
  assert.deepEqual(ui.events, [['toggle', true], ['toggle', false]], 'said each way, and no `close`: nobody closed it');
});

test('a touch is not a hover', async(t) => {
  const ui = footer();

  t.after(() => ui.unmount());

  pointer(ui.$('item'), 'pointerenter', 'touch');
  await tick(1000);
  assert.equal(list(), null);
  click(ui.$('item'));
  await flush();
  assert.ok(list(), 'a tap pins it');
  pointer(ui.$('item'), 'pointerleave', 'touch');
  await tick(1000);
  assert.ok(list());
  press(document.body);
  await flush();
  assert.equal(list(), null, 'and a tap elsewhere closes it');
});

test('the focus opens it as a preview and stays on the item; leaving takes it away', async(t) => {
  const ui = footer();

  t.after(() => ui.unmount());
  const item = ui.$('item');

  item.focus();
  await tick(300);
  assert.ok(list(), 'open on focus');
  assert.equal(document.activeElement, item, 'the focus stays on the item');
  assert.equal(key(item, 'ArrowDown').defaultPrevented, false, 'a key on the item is not the list\'s to move');
  assert.equal(document.activeElement, item);
  ui.$('row-host').focus();
  await tick(1000);
  assert.ok(list(), 'the focus moving into the list keeps it');
  item.blur();
  document.activeElement?.blur?.();
  await tick(250);
  assert.equal(list(), null, 'and leaving both closes it');
});

test('a click pins it past the pointer; a second click closes it, and nothing reopens it until the item is come to again', async(t) => {
  const ui = footer();

  t.after(() => ui.unmount());
  const item = ui.$('item');

  pointer(item, 'pointerenter');
  item.focus();
  click(item);
  await flush();
  assert.ok(list(), 'at once, with no delay');
  pointer(item, 'pointerleave');
  item.blur();
  await tick(1000);
  assert.ok(list(), 'pinned');
  pointer(item, 'pointerenter');
  item.focus();
  // A real click's press first: on the item, it is not a press outside the list.
  press(item);
  click(item);
  await tick(1000);
  assert.equal(list(), null, 'the second click closed it, with the pointer and the focus still on the item');
  assert.deepEqual(ui.events.filter(([what]) => what === 'close'), [['close', 'toggle']]);
  pointer(item, 'pointerleave');
  await tick(1000);
  assert.equal(list(), null, 'the pointer leaving, the focus still on the item, does not bring it back');
  pointer(item, 'pointerenter');
  await tick(300);
  assert.ok(list(), 'the pointer arriving again opens it');
});

test('Enter or the arrow toward the list pins it and moves into its rows; the arrows move between them; Escape goes back', async(t) => {
  const ui = footer();

  t.after(() => ui.unmount());
  const item = ui.$('item');

  item.focus();
  assert.equal(key(item, 'ArrowDown').defaultPrevented, false, 'the list is above: down is not toward it');
  click(item, 0);
  await flush();
  assert.equal(document.activeElement, ui.$('row-browser'), 'Enter (a click with no detail) puts the focus on the first row once it is drawn');
  assert.ok(key(document.activeElement, 'ArrowDown').defaultPrevented);
  assert.equal(document.activeElement, ui.$('row-host'));
  key(document.activeElement, 'ArrowDown');
  assert.equal(document.activeElement, ui.$('row-alpha'));
  key(document.activeElement, 'ArrowDown');
  assert.equal(document.activeElement, ui.$('row-browser'), 'round from the last to the first');
  key(document.activeElement, 'ArrowUp');
  assert.equal(document.activeElement, ui.$('row-alpha'), 'and back');
  key(document.activeElement, 'Home');
  assert.equal(document.activeElement, ui.$('row-browser'));
  key(document.activeElement, 'End');
  assert.equal(document.activeElement, ui.$('row-alpha'));
  assert.equal(card(), null, 'the focus on a Rancher row opens no card: the arrows can run down the rows');

  const heard = [];
  const page = (event) => heard.push(event.key);

  document.addEventListener('keydown', page);
  key(document.activeElement, 'Escape');
  document.removeEventListener('keydown', page);
  assert.deepEqual(heard, [], 'the page under it does not hear that Escape');
  await tick(1000);
  assert.equal(list(), null, 'Escape closes it');
  assert.equal(document.activeElement, item, 'and gives the focus back to the item');
  assert.equal(list(), null, 'which does not open it again');

  key(item, 'ArrowUp');
  await flush();
  assert.ok(list(), 'the arrow toward the list (up) opens it too');
  assert.equal(document.activeElement, ui.$('row-browser'));
});

test('Tab past the last row closes it and goes on to the next control; Shift+Tab from the first goes back to the item', async(t) => {
  const ui = footer();

  t.after(() => ui.unmount());
  const item = ui.$('item');

  item.focus();
  click(item, 0);
  await flush();
  const back = key(document.activeElement, 'Tab', { shiftKey: true });

  assert.ok(back.defaultPrevented);
  assert.equal(document.activeElement, item);
  await tick(1000);
  assert.ok(list(), 'still open, as the item\'s preview');
  item.blur();
  await tick(250);
  assert.equal(list(), null, 'a preview no longer pinned: it goes with the focus');
  item.focus();
  await tick(300);

  click(item, 0);
  await flush();
  assert.equal(key(document.activeElement, 'Tab').defaultPrevented, false, 'Tab between rows is the browser\'s own');
  assert.equal(document.activeElement, ui.$('row-browser'), 'and not taken from it');
  ui.$('row-alpha').focus();
  const out = key(document.activeElement, 'Tab');

  assert.equal(out.defaultPrevented, false, 'the browser\'s Tab goes on from the item, to the control after it');
  assert.equal(document.activeElement, item, 'handed back to the item for that');
  await tick(1000);
  assert.equal(list(), null, 'and closed');
  assert.deepEqual(ui.events.filter(([what]) => what === 'close'), [['close', 'tab']]);
});

test('a cascade: the pointer opens a row\'s card and keeps both open; ArrowLeft or Enter goes in, ArrowRight or Escape back', async(t) => {
  const ui = footer();

  t.after(() => ui.unmount());
  const item = ui.$('item');

  click(item);
  await flush();
  const row = ui.$('row-alpha');

  assert.equal(row.getAttribute('aria-haspopup'), 'dialog');
  assert.equal(row.getAttribute('aria-expanded'), 'false');
  pointer(row, 'pointerenter');
  await tick(300);
  assert.ok(card(), 'the card, on hover');
  assert.equal(row.getAttribute('aria-controls'), card().id);
  pointer(row, 'pointerleave');
  pointer(list(), 'pointerleave');
  await tick(100);
  pointer(card(), 'pointerenter');
  await tick(1000);
  assert.ok(card() && list(), 'both stay while the pointer is on the card');
  pointer(card(), 'pointerleave');
  await tick(250);
  assert.equal(card(), null, 'the card goes with the pointer');
  assert.ok(list(), 'the list was pinned');

  row.focus();
  key(row, 'ArrowLeft');
  await flush();
  assert.equal(document.activeElement, ui.$('copy'), 'ArrowLeft opens it on its first action');
  key(document.activeElement, 'ArrowDown');
  assert.equal(document.activeElement, ui.$('delete'), 'the arrows move through the card');
  key(document.activeElement, 'ArrowRight');
  await flush();
  assert.equal(card(), null, 'ArrowRight closes it');
  assert.equal(document.activeElement, row, 'back on its row');
  assert.ok(list(), 'with the list still open');

  click(row, 0);
  await flush();
  assert.equal(document.activeElement, ui.$('copy'), 'Enter opens it on its first action too');
  assert.equal(key(document.activeElement, 'Tab').defaultPrevented, false, 'Tab between its actions is the browser\'s');
  ui.$('delete').focus();
  assert.ok(key(document.activeElement, 'Tab').defaultPrevented, 'Tab past the last action is kept out of the page');
  await flush();
  assert.equal(document.activeElement, row, 'and goes back to the row');
  click(row, 0);
  await flush();
  key(document.activeElement, 'Escape');
  await flush();
  assert.equal(card(), null, 'Escape closes the card alone');
  assert.equal(document.activeElement, row);
  assert.ok(list());
  key(document.activeElement, 'Escape');
  await flush();
  assert.equal(list(), null, 'a second Escape closes the list');
  assert.equal(document.activeElement, item);
});

test('a list opened by hover or by focus alone is kept by its card: the pointer on the card, or the focus in it', async(t) => {
  const ui = footer();

  t.after(() => ui.unmount());
  const item = ui.$('item');

  pointer(item, 'pointerenter');
  await tick(300);
  pointer(item, 'pointerleave');
  pointer(list(), 'pointerenter');
  pointer(ui.$('row-alpha'), 'pointerenter');
  await tick(300);
  assert.ok(card());
  pointer(ui.$('row-alpha'), 'pointerleave');
  pointer(list(), 'pointerleave');
  pointer(card(), 'pointerenter');
  await tick(1000);
  assert.ok(list() && card(), 'the pointer on the card keeps the list it came from, never pinned');
  pointer(card(), 'pointerleave');
  await tick(250);
  await tick(250);
  assert.equal(list(), null, 'and both go once it leaves');

  item.focus();
  await tick(300);
  assert.ok(list(), 'a preview, on focus');
  ui.$('row-alpha').focus();
  key(ui.$('row-alpha'), 'ArrowLeft');
  await flush();
  assert.equal(document.activeElement, ui.$('copy'));
  await tick(1000);
  assert.ok(list() && card(), 'the focus in the card is focus in the list it came from');
});

test('a card that goes while the pointer is on it lets its list go too', async(t) => {
  const row = ref(true);
  const shown = mount(() => h(Pop, { hover: true, side: 'above', role: 'group' }, {
    trigger: ({ attrs }) => h('button', { ...attrs, id: 'gone-item' }, 'Item'),
    default: () => (row.value ? [h(Pop, { hover: 'cascade', side: 'left', role: 'dialog' }, {
      trigger: ({ attrs }) => h('button', { ...attrs, id: 'gone-row' }, 'Row'),
      default: () => [h('button', 'Copy')],
    })] : [h('span', 'Nothing')]),
  }));

  t.after(() => shown.unmount());
  pointer(document.getElementById('gone-item'), 'pointerenter');
  await tick(300);
  pointer(document.getElementById('gone-item'), 'pointerleave');
  pointer(list(), 'pointerenter');
  pointer(document.getElementById('gone-row'), 'pointerenter');
  await tick(300);
  pointer(document.getElementById('gone-row'), 'pointerleave');
  pointer(list(), 'pointerleave');
  pointer(card(), 'pointerenter');
  await tick(1000);
  assert.ok(list() && card());
  // Its Rancher removed: the row and its card are gone, and no pointerleave comes from either.
  row.value = false;
  await flush();
  assert.equal(card(), null);
  await tick(250);
  assert.equal(list(), null, 'nothing holds the list once its card is gone');
});

test('a press outside a cascade and its list closes both; one on the list closes the card alone', async(t) => {
  const ui = footer();

  t.after(() => ui.unmount());

  click(ui.$('item'));
  await flush();
  click(ui.$('row-alpha'));
  await flush();
  assert.ok(card());
  press(ui.$('row-host'));
  await flush();
  assert.equal(card(), null);
  assert.ok(list(), 'a press on the list is not outside it');
  click(ui.$('row-alpha'));
  await flush();
  press(document.body);
  await flush();
  assert.equal(card(), null);
  assert.equal(list(), null, 'both');
});

test('a caller can close it once a row was chosen, and the item\'s focus does not reopen it', async(t) => {
  const ui = footer();

  t.after(() => ui.unmount());
  const popover = () => ui.vm.$.subTree.component.proxy;

  ui.$('item').focus();
  click(ui.$('item'), 0);
  await flush();
  popover().dismiss('chose', true);
  await tick(1000);
  assert.equal(list(), null);
  assert.equal(document.activeElement, ui.$('item'));
});

test('the catalog and the guide name the mode', () => {
  const catalog = JSON.parse(read('ui/catalog.json'));

  assert.ok(catalog.base.UiPopover.props.includes('hover'));
  assert.match(catalog.base.UiPopover.purpose, /`hover`/);
  assert.match(catalog.base.UiPopover.purpose, /`hover="cascade"`/);
});

test('an arrow in a field inside a hover panel moves its caret, not the focus', async(t) => {
  const shown = mount(() => h(Pop, { hover: true, side: 'above', role: 'group' }, {
    trigger: ({ attrs }) => h('button', { ...attrs, id: 'field-item' }, 'Item'),
    default: () => [h('button', { id: 'field-row' }, 'Row'), h('input', { id: 'field' })],
  }));

  t.after(() => shown.unmount());
  click(document.getElementById('field-item'), 0);
  await flush();
  document.getElementById('field').focus();
  assert.equal(key(document.activeElement, 'ArrowDown').defaultPrevented, false);
  assert.equal(document.activeElement.id, 'field');
  assert.equal(key(document.activeElement, 'Home').defaultPrevented, false);
});

/** Two machines' rows with a card each to their left, laid out as the footer's list is at 1440 (home over lab). */
function twoCards(t) {
  const cascade = (name) => h(Pop, { hover: 'cascade', side: 'left', role: 'dialog', 'aria-label': name }, {
    trigger: ({ attrs }) => h('button', { ...attrs, id: `row-${ name }` }, name),
    default: () => [h('button', {}, `Remove ${ name }`)],
  });
  const shown = mount(() => h(Pop, { hover: true, side: 'above', role: 'group', 'aria-label': 'Machines' }, {
    trigger: ({ attrs }) => h('button', { ...attrs, id: 'machines' }, '2 problems'),
    default: () => [cascade('home'), cascade('lab')],
  }));

  t.after(() => shown.unmount());
  click(document.getElementById('machines'));

  const at = (target, type, x, y) => {
    const event = new window.Event(type, { bubbles: type === 'pointermove' });

    Object.defineProperties(event, { pointerType: { value: 'mouse' }, clientX: { value: x }, clientY: { value: y } });
    target.dispatchEvent(event);
  };

  return {
    at,
    row:  (name) => document.getElementById(`row-${ name }`),
    card: () => [...document.querySelectorAll('[role="dialog"].dev-popover')].map((el) => el.getAttribute('aria-label')).join(),
    async open(name) {
      at(this.row(name), 'pointerenter', 1290, 771);
      await tick(300);
      const panel = document.querySelector('[role="dialog"].dev-popover');

      panel.getBoundingClientRect = () => ({ left: 850, right: 1150, top: 560, bottom: 850, width: 300, height: 290 });

      return panel;
    },
  };
}

test('on its way to a card the pointer crosses another row, and the card stays the one it was heading for', async(t) => {
  const ui = twoCards(t);

  await flush();
  const panel = await ui.open('home');

  assert.equal(ui.card(), 'home');
  // Down and to the left, over lab's row for longer than its card takes to open, to home's button.
  ui.at(ui.row('home'), 'pointerleave', 1262, 789);
  ui.at(ui.row('lab'), 'pointerenter', 1262, 789);
  for (let i = 1; i <= 5; i++) {
    ui.at(document.body, 'pointermove', 1262 - i * 20, 789 + i * 5);
    await tick(120);
    assert.equal(ui.card(), 'home', `${ i * 120 } ms over lab's row`);
  }
  ui.at(ui.row('lab'), 'pointerleave', 1155, 815);
  ui.at(panel, 'pointerenter', 1149, 817);
  await tick(2000);
  assert.equal(ui.card(), 'home', 'and it is still home\'s once the pointer is on it');
});

test('a pointer that comes to rest on the other row gets that row\'s card', async(t) => {
  const ui = twoCards(t);

  await flush();
  await ui.open('home');
  ui.at(ui.row('home'), 'pointerleave', 1262, 789);
  ui.at(ui.row('lab'), 'pointerenter', 1262, 789);
  ui.at(document.body, 'pointermove', 1250, 792);
  await tick(250);
  assert.equal(ui.card(), 'home', 'resting: not yet');
  await tick(300);
  assert.equal(ui.card(), 'lab', 'it came to rest on lab');
});

test('straight down the rows there is no wait beyond the card\'s own', async(t) => {
  const ui = twoCards(t);

  await flush();
  await ui.open('home');
  ui.at(ui.row('home'), 'pointerleave', 1290, 789);
  ui.at(ui.row('lab'), 'pointerenter', 1290, 789);
  ui.at(document.body, 'pointermove', 1290, 806);
  await tick(300);
  assert.equal(ui.card(), 'lab');
});

test('the way to a card is the triangle to its near edge, on either side', () => {
  const box = { left: 850, right: 1150, top: 560, bottom: 850 };
  const from = { x: 1262, y: 789 };

  assert.equal(onTheWay(from, { x: 1200, y: 805 }, box), true);
  assert.equal(onTheWay(from, { x: 1200, y: 700 }, box), true, 'up to the card\'s top');
  assert.equal(onTheWay(from, { x: 1255, y: 830 }, box), false, 'down the rows');
  assert.equal(onTheWay(from, { x: 1300, y: 789 }, box), false, 'away from it');
  assert.equal(onTheWay({ x: 700, y: 789 }, { x: 790, y: 805 }, box), true, 'a card to the right');
  assert.equal(onTheWay({ x: 1000, y: 900 }, { x: 1000, y: 870 }, box), false, 'not beside it');
});

test('on a phone the list is a sheet that only a press opens, a row\'s card another over it, each closed on its own', async(t) => {
  const events = [];
  const phone = (props, trigger, rows) => h(Pop, { hover: true, sheet: true, ...props }, { trigger: ({ attrs }) => h('button', { ...attrs, id: trigger }), default: rows });
  const shown = mount(() => phone({ role: 'group', 'aria-label': 'Ranchers', onToggle: (now) => events.push(now) }, 'item', () => [
    h('button', { id: 'row-host' }, 'This Rancher'),
    phone({ hover: 'cascade', role: 'dialog', 'aria-label': 'alpha' }, 'row-alpha', () => h('button', { id: 'copy' }, 'Copy')),
  ]));
  const at = (id) => document.getElementById(id);

  t.after(() => shown.unmount());
  pointer(at('item'), 'pointerenter');
  at('item').focus();
  await tick(1000);
  assert.equal(list(), null, 'nor the pointer or the focus');

  at('item').dispatchEvent(new window.MouseEvent('click', { bubbles: true, detail: 1 }));
  await flush();
  assert.equal(document.activeElement.id, 'row-host', 'in it at once: it covers its control');
  assert.equal(list().querySelector('.dev-popover__title').textContent.trim(), 'Ranchers');
  at('row-alpha').click();
  await flush();
  assert.ok(card());
  assert.equal(document.querySelectorAll('.dev-popover-scrim').length, 2);

  [...document.querySelectorAll('.dev-popover-scrim')].at(-1).click();
  await flush();
  assert.deepEqual([card(), Boolean(list()), document.activeElement.id], [null, true, 'row-alpha']);
  list().querySelector('[data-testid="dev-popover-cancel"]').click();
  await flush();
  await tick(1000);
  assert.deepEqual([list(), document.activeElement.id, events], [null, 'item', [true, false]], 'and the focus on its control does not open it again');
});

test('☰, or a phone\'s Back out of the drawer it was opened from, shuts a hover panel: nothing else knows it is up', async() => {
  const { $, events, unmount } = footer();

  click($('item'));
  await flush();
  assert.ok(list());
  assert.equal(dismissLayers(), 1);
  await flush();
  assert.equal(list(), null);
  assert.deepEqual(events.slice(-2), [['close', 'menu'], ['toggle', false]]);
  assert.equal(dismissLayers(), 0);
  unmount();

  // The drawer closing any way asks them all, and only as it closes.
  const shell = read('pages/DevShell.vue');

  assert.match(shell, /drawer\(open\) \{\n\s+this\.drawerMoved\(open\);/);
  assert.match(shell, /drawerMoved\(open\) \{\n\s+if \(!open\) \{\n\s+this\.drawerEntry\?\.closed\(\);\n\s+dismissLayers\(\);\n\s+\}/);
});
