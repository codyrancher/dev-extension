/**
 * One way of being open over the page.
 *
 * Dialogs are DevModal, everything that floats beside a control is DevPopover, both are on the one
 * pile in components/layers.ts, and a picture zooms in ZoomStage. These tests hold that line: the
 * pile's own behaviour, and the source of the components that used to do each of these by hand.
 *
 * `node --test pkg/dev-extension/tests/*.test.mjs`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const source = (file) => fs.readFileSync(path.join(root, file), 'utf8');

/** Every .vue file in the package, relative to it. */
function vueFiles(dir = root, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'dist', 'dist-pkg', 'tests'].includes(entry.name)) {
      continue;
    }
    const full = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      vueFiles(full, out);
    } else if (entry.name.endsWith('.vue')) {
      out.push(path.relative(root, full));
    }
  }

  return out;
}

/* ── The pile ──────────────────────────────────────────────────────────────────────────────── */

// The pile listens on the window; a bare EventTarget is enough of one for it.
globalThis.window = globalThis.window || new EventTarget();

const {
  openLayer, depthOf, pressBegan, dismissLayers, DISMISSES_LAYERS
} = await import('../components/layers.ts');

const key = (name) => Object.assign(new Event('keydown', { cancelable: true }), { key: name });
const press = (target) => {
  const event = new Event('pointerdown');

  Object.defineProperty(event, 'target', { value: target });

  return event;
};
/** A stand-in for a DOM node: only what the pile asks of one. */
const node = (name) => ({ name, closest: () => null });

test('Escape goes to the layer on top, and only to it: a menu over a dialog closes alone', () => {
  const closed = [];
  const dialog = { onKey: (e) => (e.key === 'Escape' ? (closed.push('dialog'), true) : false) };
  const menu = { onKey: (e) => (e.key === 'Escape' ? (closed.push('menu'), true) : false) };
  const shutDialog = openLayer(dialog);
  const shutMenu = openLayer(menu);

  assert.equal(depthOf(dialog), 0);
  assert.equal(depthOf(menu), 1);

  window.dispatchEvent(key('Escape'));
  assert.deepEqual(closed, ['menu'], 'the reviewer picker in the pull request dialog: only the picker');

  shutMenu();
  window.dispatchEvent(key('Escape'));
  assert.deepEqual(closed, ['menu', 'dialog']);
  shutDialog();
});

test('a key the top layer does not claim falls to the one under it', () => {
  const heard = [];
  const dialog = { onKey: (e) => (e.key === 'Tab' ? (heard.push('dialog'), true) : false) };
  const menu = { onKey: (e) => (e.key === 'Escape' ? (heard.push('menu'), true) : false) };
  const shut = [openLayer(dialog), openLayer(menu)];

  window.dispatchEvent(key('Tab'));
  assert.deepEqual(heard, ['dialog'], 'the dialog under an open menu still keeps Tab inside itself');
  shut.forEach((close) => close());
});

test('a press outside goes to the top layer alone, and the dialog under it knows it was not its press', () => {
  const outside = [];
  const panel = node('panel');
  const veil = node('veil');
  const dialog = {};
  const menu = { contains: (n) => n === panel, onOutside: () => outside.push('menu') };
  const shutDialog = openLayer(dialog);
  const shutMenu = openLayer(menu);

  window.dispatchEvent(press(panel));
  assert.deepEqual(outside, [], 'a press in the menu is the menu\'s');

  window.dispatchEvent(press(veil));
  assert.deepEqual(outside, ['menu']);
  assert.equal(pressBegan(dialog), false, 'so the veil under the menu does not close the dialog too');

  shutMenu();
  window.dispatchEvent(press(veil));
  assert.equal(pressBegan(dialog), true);
  shutDialog();
});

test('a press on ☰ is not a press outside: the menu over it waits for the click, which dismisses it', () => {
  const outside = [];
  const toggle = { name: 'toggle', closest: (selector) => (selector === DISMISSES_LAYERS ? toggle : null) };
  const inToggle = { name: 'icon', closest: (selector) => (selector === DISMISSES_LAYERS ? toggle : null) };
  const menu = { contains: () => false, onOutside: () => outside.push('menu') };
  const shut = openLayer(menu);

  window.dispatchEvent(press(toggle));
  window.dispatchEvent(press(inToggle));
  assert.deepEqual(outside, [], 'the inbox\'s sheet sent its Back on the press, ahead of the nav\'s entry');
  assert.equal(pressBegan(menu), true, 'the press still began on it');
  window.dispatchEvent(press(node('header')));
  assert.deepEqual(outside, ['menu'], 'anywhere else outside closes it, as before');
  shut();
  // The control that says so is the one whose click dismisses them.
  const shell = source('pages/DevShell.vue');

  assert.match(shell, /data-testid="dev-drawer-toggle"\n\s+data-dismisses-layers\n\s+@click="toggleDrawer"/);
  assert.match(shell, /toggleDrawer\(\) \{[\s\S]*?this\.openDrawer\(\);\n\s+dismissLayers\(\);/);
  assert.equal(DISMISSES_LAYERS, '[data-dismisses-layers]');
});

/* ── The components ────────────────────────────────────────────────────────────────────────── */

test('only DevModal and DevPopover teleport, place and listen for outside presses', () => {
  // A toast is not anchored to anything and closes itself. The action
  // sheet (2026-11-27, a card's caret on a phone) is a dialog over a scrim along the bottom: DevModal draws
  // every size as the whole screen on a phone, and DevPopover's sheet has no scrim and closes on Tab, as a
  // menu does. It goes on the same layer pile (openLayer, depthOf, pressBegan) and listens for nothing itself.
  const allowed = new Set([
    'components/DevModal.vue', 'components/DevPopover.vue', 'components/strata/UndoToast.vue', 'ui/base/UiActionSheet.vue',
  ]);
  const teleporting = vueFiles().filter((file) => /<Teleport\b/.test(source(file)));

  assert.deepEqual(teleporting.filter((file) => !allowed.has(file)), []);

  for (const file of vueFiles()) {
    const text = source(file);

    if (file !== 'components/DevPopover.vue') {
      assert.doesNotMatch(text, /menu-place\.mjs|placeMenu\(/, `${ file } places a popover of its own`);
    }
    assert.doesNotMatch(text, /addEventListener\('(mousedown|pointerdown|click)',[^)]*true\)/, `${ file } listens for presses outside itself`);
  }
});

test('DevModal stands aside for nothing by name: the pile decides who has Escape', () => {
  const modal = source('components/DevModal.vue');

  assert.doesNotMatch(modal, /document\.querySelector\(/);
  assert.doesNotMatch(modal, /split-btn__menu|tab-menu__list|s-menu__panel/);
  assert.match(modal, /openLayer\(/);
});

test('the menus are SMenu on DevPopover; the pop-out is a DevModal', () => {
  assert.match(source('components/ui/SMenu.vue'), /<DevPopover\b/);
  assert.match(source('components/SplitButton.vue'), /<SMenu\b/);
  assert.match(source('components/tabbed/ConversationTab.vue'), /<SMenu\b/);
  for (const file of ['components/pr/Reviewers.vue', 'components/HoverCard.vue', 'components/strata/LineLabelPopover.vue', 'pages/DevShell.vue']) {
    assert.match(source(file), /<(?:Dev|Ui)Popover\b/, file);
  }

  const popout = source('md-popout.mjs');

  assert.match(popout, /import DevModal from/);
  assert.doesNotMatch(popout, /addEventListener\('keydown'/);
});

test('one zoom: the viewers use UiZoomStage and none zooms on its own', () => {
  for (const file of ['components/media/MediaViewer.vue', 'components/pr/ArtifactViewer.vue', 'components/PodFileViewer.vue']) {
    const text = source(file);

    assert.match(text, /<UiZoomStage\b/, file);
    assert.doesNotMatch(text, /@wheel=|onWheel/, file);
  }
  // Its styles are what fit the picture and let it zoom and pan: the 0.3.861 migration dropped them (2026-11-26).
  const stage = source('ui/base/UiZoomStage.vue');

  assert.equal(fs.existsSync(path.join(root, 'components', 'ZoomStage.vue')), false, 'one copy, in the library');
  assert.match(stage, /overflow:\s+hidden;/);
  assert.match(stage, /touch-action:\s+none;/);
  assert.match(stage, /max-width:\s+100%;\n\s+max-height:\s+100%;/, 'opens fitted');
  assert.match(stage, /:style="moved"/);
  // Strata's image and a chat's picture open in the one viewer, keeping Strata's test id.
  assert.match(source('components/strata/NoteEditor.vue'), /<MediaViewer[\s\S]{0,80}testid="strata-image-viewer"/);
  assert.match(source('components/ChatPane.vue'), /<MediaViewer\b/);
});

test('what this replaced is gone', () => {
  for (const gone of ['components/strata/ImageViewer.vue', 'components/tabbed/TabMenu.vue', 'components/ConfirmDeleteWorkspace.vue']) {
    assert.equal(fs.existsSync(path.join(root, gone)), false, gone);
  }
  for (const file of vueFiles()) {
    assert.doesNotMatch(source(file), /ImageViewer|TabMenu|ConfirmDeleteWorkspace/, file);
  }
});

test('no z-index of four digits outside the token scale', () => {
  for (const file of [...vueFiles(), 'design/mobile.css', 'md-popout.mjs']) {
    const text = source(file).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');

    assert.doesNotMatch(text, /z-index:\s*\d{4}/, file);
  }
  assert.match(source('design/tokens.css'), /--dev-z-modal:\s+1200;[\s\S]*--dev-z-popover:\s+1400;[\s\S]*--dev-z-toast:\s+2500;/);
});

test('a null layer is refused, so it cannot take every later key down with it (0.3.750)', () => {
  const closed = [];
  const shutNothing = openLayer(null);
  const shutDialog = openLayer({ onKey: (e) => (e.key === 'Escape' ? (closed.push('dialog'), true) : false) });

  assert.doesNotThrow(() => window.dispatchEvent(key('Escape')));
  assert.deepEqual(closed, ['dialog']);
  shutDialog();
  shutNothing();
});

test('a dialog\'s pile entry and its z-index are two names, not one computed shadowing the other', () => {
  for (const file of ['components/DevModal.vue', 'components/DevPopover.vue']) {
    const text = source(file);
    const computed = text.slice(text.indexOf('  computed: {'), text.indexOf('\n  },\n', text.indexOf('  computed: {')));

    assert.doesNotMatch(computed, /^ {4}layer\(\) \{/m, `${ file }: a computed named layer would swallow this.layer = {...}`);
  }
  assert.match(source('components/DevModal.vue'), /:style="\[layerStyle, viewportStyle\]"/);
});

/* ── ☰ on a phone: the nav shows whatever else is open (the person, 2026-12-17) ─────────────── */

test('☰ dismisses every menu, popover and action sheet up, the top one first, and leaves the dialogs to their hosts', () => {
  const heard = [];
  const shut = [
    openLayer({ onKey: () => false }),
    openLayer({ onKey: () => false, dismiss: () => heard.push('menu') }),
    openLayer({ onKey: () => false }),
    openLayer({ onKey: () => false, dismiss: () => heard.push('sheet') }),
  ];

  assert.equal(dismissLayers(), 2);
  assert.deepEqual(heard, ['sheet', 'menu']);
  shut.forEach((close) => close());
  assert.equal(dismissLayers(), 0, 'none up');
});

test('every kind of layer is one ☰ closes or covers: each on the pile says which, and every host that asks on close keeps it up on ☰ instead', () => {
  // What goes on the pile, and how ☰ treats it: a menu, a popover and an action sheet close (`dismiss`, why 'menu'); a
  // dialog closes through its host (dialog-stack.mjs) or stays under the nav; the nav is the nav; a workspace's review
  // keys are the workspace's, which is a dialog. A new kind has to say which it is here.
  const onPile = vueFiles().concat(['components/layers.ts']).filter((file) => /\bopenLayer\(/.test(source(file)) && file !== 'components/layers.ts');

  assert.deepEqual(onPile.sort(), [
    'components/DevModal.vue', 'components/DevPopover.vue', 'components/WorkspaceReview.vue', 'ui/base/UiActionSheet.vue', 'ui/layout/AppShell.vue',
  ]);
  for (const file of ['components/DevPopover.vue', 'ui/base/UiActionSheet.vue']) {
    assert.match(source(file), /dismiss: +\(\) => (\(this\.hoverMode \? this\.dismiss\('menu'\) : )?this\.\$emit\('close', 'menu'\)\)?,/, `${ file } closes on ☰`);
    // Its scrim leaves a phone's top bar in reach, as a dialog does (DevModal's belowHeader), so ☰ can be pressed.
    assert.match(source(file), /@media \(max-width: 760px\) \{\n {2}\.(dev-popover-scrim|ui-action-sheet) \{ top: var\(--header-height, 55px\); \}\n\}/, `${ file }'s scrim`);
  }
  assert.match(source('components/DevModal.vue'), /belowHeader: \{\n\s+type: +Boolean,\n\s+default: true,/);
  assert.doesNotMatch(vueFiles().map(source).join('\n'), /below-header="false"|:below-header="false"/, 'no dialog covers the top bar');
  assert.doesNotMatch(source('components/DevModal.vue'), /dismiss:/, 'a dialog is closed by its host, not by the pile');

  // Every host whose close handler asks first (something typed: "Discard what you typed?") answers ☰ without asking.
  const askers = [];

  for (const file of vueFiles()) {
    const text = source(file);
    const handlers = new Set([...text.matchAll(/<(?:UiModal|DevModal)\b[^>]*?\s@close="(\w+)"/g)].map((m) => m[1]));

    for (const name of handlers) {
      const at = text.search(new RegExp(`^ {4}(?:async )?${ name }\\([^)]*\\) \\{$`, 'm'));

      if (at < 0) {
        continue;
      }
      const body = text.slice(at, text.indexOf('\n    },\n', at));

      if (/\bask[A-Z]\w*\(/.test(body)) {
        askers.push(file);
        assert.match(body, /why === 'menu'/, `${ file }: ${ name } leaves it up on ☰, asking nothing`);
      }
    }
  }
  assert.deepEqual(askers.sort(), ['components/connect/ConnectSheet.vue', 'components/pr/ArtifactViewer.vue']);
});

test('a phone\'s open nav is the screen\'s size, not the layout viewport\'s, as a phone\'s dialog is', () => {
  // Over the conversations the layout viewport grew past the screen (innerWidth 399 on a 390 phone), and the nav, held
  // to it by `right: 0` and `bottom: 0`, ran 9px off the right edge, its usage figures cut off (2026-12-19).
  const shell = source('ui/layout/AppShell.vue');
  const phone = shell.slice(shell.indexOf('@media (max-width: 760px)'));
  const nav = phone.slice(phone.indexOf('.ui-shell__nav {'), phone.indexOf('&--open', phone.indexOf('.ui-shell__nav {')));

  assert.match(nav, /\n\s+left:\s+0;\n/);
  assert.match(nav, /\n\s+width:\s+100vw;\n/);
  assert.match(nav, /\n\s+height:\s+calc\(100vh - var\(--header-height, 55px\)\);\n\s+height:\s+calc\(100dvh - var\(--header-height, 55px\)\);\n/, 'the dynamic viewport where there is one');
  assert.doesNotMatch(nav, /\n\s+(right|bottom):/, 'nothing holds it to the layout viewport\'s edges');
  assert.doesNotMatch(nav, /width:\s+100%/);
  assert.match(source('components/DevModal.vue'), /width:\s+100vw;\n\s+height:\s+100vh;\n\s+height:\s+100dvh;/, 'as DevModal sizes a phone\'s dialog');
});
