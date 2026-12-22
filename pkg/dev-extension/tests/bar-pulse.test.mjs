// An icon button that pulses breathes, at every size. The bar once held its pulse still (248fb671dd), which left the
// bell and the Assistant still for three weeks and a phone's ☰ still when a hook failed (10030's surprise 16); a
// switch to let a bar button breathe again was a second opt-in nobody saw was off. `pulse` is the one opt-in now. The
// bar's three pulsing buttons, a phone's ☰, the bell and the Assistant, each still once what it opens is open, draw
// what they drew at e23c9499b3, and the bell's and the Assistant's 800ms "seen" rules end their pulse. The rules are
// read as the cascade has them (ui-cascade.mjs), not as classes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  PKG, read, primitive, styleOf, computed,
} from './ui-cascade.mjs';
import { inboxView } from '../inbox-items.mjs';
import { inboxStateMark } from '../inbox-state.mjs';
import { tipAfterMove } from '../ui/tip-after-move.mjs';

const button = primitive('ui/base/UiIconButton.vue', 'icon-btn', { '../tip-after-move.mjs': { tipAfterMove } });
const PHONE = { width: 390, reducedMotion: false, hover: false };
const DESKTOP = { width: 1440, reducedMotion: false, hover: false };
const BREATHES = 'dev-unseen-bar 2.4s ease-in-out var(--dev-unseen-cycles)';

/**
 * What a person sees of the button: the animation that wins, its glyph's color, the background behind it, and
 * whether an animation's tint can show there (it never beats an important background).
 */
function seen(props, env) {
  const won = computed(button.render(props), button.sheet, env);

  return {
    animation: won.animation?.value || 'none', color: won.color?.value || '', background: won['background-color']?.value || '', tint: !won['background-color']?.important,
  };
}

test('a pulse breathes at every size, its tint not hidden, and with none set nothing does', () => {
  for (const size of ['sm', 'md', 'lg', 'bar']) {
    for (const env of [PHONE, DESKTOP]) {
      assert.deepEqual(seen({ icon: 'icon-x', size, pulse: true }, env), {
        animation: BREATHES, color: 'var(--dev-accent)', background: 'transparent', tint: true,
      }, `${ size } at ${ env.width }`);
      assert.equal(seen({ icon: 'icon-x', size, pulse: false }, env).animation, 'none', `${ size } at ${ env.width }, no pulse`);
      for (const state of ['hover', 'focus-visible']) {
        assert.equal(seen({ icon: 'icon-x', size, pulse: true }, { ...env, pseudo: [state] }).animation, 'none', `${ size } at ${ env.width }, ${ state }: the control as it always is`);
      }
    }
  }
  assert.equal(seen({ icon: 'icon-x', size: 'bar', pulse: true, label: 'Ask' }, DESKTOP).animation, BREATHES, 'a bar button with words too');
  assert.equal(seen({ icon: 'icon-x', size: 'bar', pulse: true, disabled: true }, DESKTOP).animation, 'none', 'disabled, it does not');
  const catalog = JSON.parse(read('ui/catalog.json')).base.UiIconButton;

  assert.ok(!catalog.props.includes('barPulse') && /`pulse` breathes \(an accent tint and halo, the glyph in the accent\) at every size while something is unseen/.test(catalog.purpose), 'one opt-in, and the catalog says so');
});

/** Every `size="bar"` UiIconButton that passes `pulse`, by its testid, and any second switch for it anywhere. */
function barPulsers() {
  const out = [];
  let second = 0;

  for (const dir of ['components', 'pages', 'ui']) {
    for (const file of fs.readdirSync(path.join(PKG, dir), { recursive: true }).filter((f) => f.endsWith('.vue'))) {
      const src = read(`${ dir }/${ file }`);

      second += (src.match(/bar-pulse|barPulse/g) || []).length;
      for (const [, attrs] of src.matchAll(/<UiIconButton\b([^>]*?)\/?>/g)) {
        if (/\ssize="bar"/.test(attrs) && /\s:?pulse="/.test(attrs)) {
          out.push(attrs.match(/data-testid="([^"]+)"/)?.[1]);
        }
      }
    }
  }

  return { pulsers: out.sort(), second };
}

// What each of the bar's three drew at e23c9499b3, where each set `pulse` and a second switch to breathe: closed and
// unseen it breathes, open it is still, with nothing unseen it is a glyph on nothing; reduced motion is a still tint.
const STILL_TINT = 'color-mix(in srgb, var(--dev-accent) 14%, transparent)';
const BAR = [
  ['dev-drawer-toggle', PHONE, (pulse, open) => ({ icon: open ? 'icon-close' : 'icon-menu', size: 'bar', pulse, 'aria-expanded': open ? 'true' : 'false' })],
  ['dev-inbox-bell', DESKTOP, (pulse, open) => ({ icon: 'icon-notify-bell', size: 'bar', badge: 2, pulse, active: open, 'aria-expanded': open ? 'true' : 'false' })],
  ['dev-inbox-bell', PHONE, (pulse, open) => ({ icon: 'icon-notify-bell', size: 'bar', badge: 2, pulse, active: open, 'aria-expanded': open ? 'true' : 'false' })],
  ['dev-ask', DESKTOP, (pulse, open) => ({ size: 'bar', tone: 'muted', badge: 1, pulse, active: open, 'aria-expanded': open ? 'true' : 'false' })],
];

test('the bar\'s three pulsing buttons, with no second switch, draw what they drew at e23c9499b3', () => {
  assert.deepEqual(barPulsers(), { pulsers: ['dev-ask', 'dev-drawer-toggle', 'dev-inbox-bell'], second: 0 });
  const shell = read('pages/DevShell.vue');

  assert.match(shell, /size="bar"\n\s+:pulse="brandPulse && !drawer"\n\s+:aria-label="brandPulse \? switcherLabel/, 'the ☰, while what the menu holds is unseen, until the drawer opens');
  assert.match(shell, /:pulse="!narrow && assistantBadge\.pulse"\n\s+aria-keyshortcuts="Control\+Shift\+Backquote"\n\s+:aria-expanded="\(narrow \? conversations : drawerLive\.open\) \? 'true' : 'false'"/, 'the Assistant, on a desktop');
  assert.match(read('components/InboxBell.vue'), /:pulse="pulse"\n\s+:active="inbox\.open"\n\s+:aria-label="label"\n\s+:aria-expanded="inbox\.open \? 'true' : 'false'"/, 'the bell');

  for (const [name, env, props] of BAR) {
    const at = `${ name } at ${ env.width }`;

    assert.deepEqual(seen(props(true, false), env), {
      animation: BREATHES, color: 'var(--dev-accent)', background: 'transparent', tint: true,
    }, `${ at }: unseen, it breathes`);
    assert.equal(seen(props(true, true), env).animation, 'none', `${ at }: open, it is still`);
    assert.deepEqual([seen(props(false, false), env).animation, seen(props(false, false), env).background], ['none', 'transparent'], `${ at }: nothing unseen`);
    const still = computed(button.render(props(true, false)), button.sheet, { ...env, reducedMotion: true });

    assert.deepEqual([still.animation.value, still['background-color'].value, still['box-shadow'].value], ['none', STILL_TINT, 'inset 0 0 0 1px var(--dev-accent)'], `${ at }: reduced motion`);
  }
  assert.match(styleOf('ui/base/UiBrandButton.vue', 'data-v-brand'), new RegExp(`\\.ui-brand-button--pulse\\[data-v-brand\\] \\{\\s+animation: ${ BREATHES.replace(/[()]/g, '\\$&') };`), 'the desktop menu button\'s own breath');
});

/** One of a component's own members (a computed, watcher or method from `head`), with `names` given to it. */
function member(file, head, names = {}) {
  const src = read(file);
  const at = src.indexOf(`\n    ${ head }`);

  assert.ok(at >= 0, `${ file } has ${ head }`);
  const body = src.slice(src.indexOf('(', at), src.indexOf('\n    },', at) + 6);

  // eslint-disable-next-line no-new-func
  return new Function(...Object.keys(names), `return function ${ body }`)(...Object.values(names));
}

test('the bell breathes until its panel has been open 800ms; open, it is still, and a stray press leaves it breathing', () => {
  const items = [{ id: 'credential', group: 'needs', fp: 'a', title: 'Renew' }, { id: 'announcement-x', group: 'fyi', fp: 'x:1', title: 'News' }];
  let marks = {};
  const timers = [];
  const names = {
    setTimeout: (fn, ms) => timers.push([fn, ms]), clearTimeout: () => undefined, inboxSheetShown: () => undefined, document: { activeElement: null },
    // What markInboxRead keeps for what the open panel shows (inbox.ts): each item seen at its fingerprint.
    markInboxRead: () => {
      marks = Object.fromEntries(items.map((item) => [item.id, inboxStateMark(marks[item.id], item, 'seen', 1)]));
    },
  };
  const pulse = member('components/InboxBell.vue', 'pulse() {');
  const opened = member('components/InboxBell.vue', '\'inbox.open\'(open) {', names);
  const bell = {
    inbox: { ready: true, open: false }, get view() { return inboxView(items, marks); }, narrow: false, measureGap: () => undefined, $refs: {},
  };
  const drawn = () => seen({
    icon: 'icon-notify-bell', size: 'bar', pulse: pulse.call(bell), active: bell.inbox.open, 'aria-expanded': bell.inbox.open ? 'true' : 'false',
  }, DESKTOP).animation;

  assert.equal(drawn(), BREATHES, 'two unseen');
  // A stray press: open and shut before 800ms, so nothing is seen.
  bell.inbox.open = true;
  opened.call(bell, true);
  assert.equal(drawn(), 'none', 'open, still');
  bell.inbox.open = false;
  opened.call(bell, false);
  timers.filter(([, ms]) => ms === 800).forEach(([fn]) => fn());
  assert.equal(drawn(), BREATHES, 'shut too soon: still unseen');
  timers.length = 0;
  // Open 800ms: seen, and it does not breathe again once closed.
  bell.inbox.open = true;
  opened.call(bell, true);
  assert.deepEqual(timers.map(([, ms]) => ms), [800]);
  timers[0][0]();
  bell.inbox.open = false;
  opened.call(bell, false);
  assert.equal(drawn(), 'none', 'seen');
  items.push({ id: 'vpn', group: 'needs', fp: 'v', title: 'Sign in' });
  assert.equal(drawn(), BREATHES, 'something new');
});

test('the Assistant\'s feed is seen once it has been in front of the person 800ms, which ends its pulse', () => {
  const timers = [];
  const shown = [];
  const feedSeen = member('components/AgentPanel.vue', 'feedSeen(now) {', {
    setTimeout: (fn, ms) => timers.push([fn, ms]), clearTimeout: () => undefined, markAssistantSeen: (list) => shown.push(list),
  });
  const panel = { freshKeys: {}, feedView: { shown: ['m1'] } };

  feedSeen.call(panel, 'm1');
  assert.deepEqual(timers.map(([, ms]) => ms), [800]);
  timers[0][0]();
  assert.deepEqual(shown, [['m1']]);
  assert.match(read('assistant-feed.mjs'), /pulse: visible\.some\(\(m\) => m\.unseen && !m\.resolvedAt\)/, 'and the badge pulses only while one is unseen');
});
