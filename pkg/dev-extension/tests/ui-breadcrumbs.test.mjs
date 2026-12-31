// UiBreadcrumbs primitive (ui/base/UiBreadcrumbs.vue) and its wiring in PodFileViewer & FileExplorer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Vue, compile, mount } from './sfc-mount-rig.mjs';
import { crumbs } from '../fs-listing.mjs';

const { h } = Vue;
const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const UiBreadcrumbs = compile('ui/base/UiBreadcrumbs.vue', {});

const toItems = (dir) => crumbs(dir).map((c) => ({ label: c.name, value: c.path }));

test('AC-1 & AC-2: renders <nav>/<ol>/<li>, suppresses double "/" after root, and labels root button', (t) => {
  const picked = [];
  const view = mount(() => h(UiBreadcrumbs, {
    items:         toItems('/workspaces/lte-bob/file.txt'),
    mono:          true,
    'data-testid': 'pod-file-crumbs',
    onSelect:      (v) => picked.push(v),
  }));

  t.after(() => view.unmount());

  const nav = view.host.querySelector('nav');

  assert.ok(nav, 'renders semantic <nav>');
  assert.equal(nav.getAttribute('aria-label'), 'Path');
  assert.equal(nav.getAttribute('data-testid'), 'pod-file-crumbs');
  assert.ok(nav.classList.contains('ui-breadcrumbs--mono'));

  const items = [...nav.querySelectorAll('ol > li')];

  assert.equal(items.length, 4);

  // Only 2 separators (between workspaces/lte-bob and lte-bob/file.txt), NEVER a second '/' right after root '/'.
  const seps = [...nav.querySelectorAll('.ui-breadcrumbs__sep')];

  assert.equal(seps.length, 2, 'no duplicate separator after leading root "/"');
  assert.ok(seps.every((s) => s.textContent === '/' && s.getAttribute('aria-hidden') === 'true'));
  assert.equal(items[1].querySelector('.ui-breadcrumbs__sep'), null, 'item after root "/" has no leading separator');

  // Root '/' is a clickable button with accessible name "Root directory".
  const rootBtn = items[0].querySelector('button');

  assert.ok(rootBtn);
  assert.equal(rootBtn.getAttribute('type'), 'button');
  assert.equal(rootBtn.getAttribute('aria-label'), 'Root directory');
  rootBtn.click();
  assert.deepEqual(picked, ['/']);
});

test('AC-3: ancestor segments are <button type="button"> emitting select; final leaf is non-button aria-current="page"', (t) => {
  const picked = [];
  const view = mount(() => h(UiBreadcrumbs, {
    items:    toItems('/workspaces/lte-bob/preview-11.jpg'),
    onSelect: (v) => picked.push(v),
  }));

  t.after(() => view.unmount());

  const buttons = [...view.host.querySelectorAll('button')];

  assert.equal(buttons.length, 3, 'all ancestors are buttons, leaf is not');
  assert.deepEqual(buttons.map((b) => b.textContent.trim()), ['/', 'workspaces', 'lte-bob']);

  buttons[2].click();
  assert.deepEqual(picked, ['/workspaces/lte-bob']);

  const current = view.host.querySelector('[aria-current="page"]');

  assert.ok(current);
  assert.equal(current.tagName, 'SPAN');
  assert.equal(current.textContent.trim(), 'preview-11.jpg');
});

test('root-only path and empty items render cleanly', (t) => {
  const rootOnly = mount(() => h(UiBreadcrumbs, { items: toItems('/') }));

  t.after(() => rootOnly.unmount());
  assert.equal(rootOnly.host.querySelectorAll('button').length, 0);
  assert.equal(rootOnly.host.querySelectorAll('.ui-breadcrumbs__sep').length, 0);
  assert.equal(rootOnly.host.querySelector('[aria-current="page"]')?.textContent.trim(), '/');

  const empty = mount(() => h(UiBreadcrumbs, { items: [] }));

  t.after(() => empty.unmount());
  assert.equal(empty.host.querySelector('nav'), null);
});

test('AC-4 & AC-5: PodFileViewer and FileExplorer wire UiBreadcrumbs and drop UiChip', () => {
  const viewer = read('components/PodFileViewer.vue');
  const explorer = read('components/FileExplorer.vue');

  assert.match(viewer, /<UiBreadcrumbs\n\s+:items="crumbItems"\n\s+mono\n\s+data-testid="pod-file-crumbs"\n\s+@select="go"\n\s+\/>/);
  assert.doesNotMatch(viewer, /\bUiChip\b/);

  assert.match(explorer, /<UiBreadcrumbs\n\s+:items="crumbItems"\n\s+mono\n\s+@select="go"\n\s+\/>/);
  assert.doesNotMatch(explorer, /\bUiChip\b/);

  const baseIndex = read('ui/base/index.ts');
  const catalog = JSON.parse(read('ui/catalog.json'));

  assert.match(baseIndex, /export \{ default as UiBreadcrumbs \} from '\.\/UiBreadcrumbs\.vue';/);
  assert.equal(catalog.base.UiBreadcrumbs.source, 'ui/base/UiBreadcrumbs.vue');
  assert.deepEqual(catalog.base.UiBreadcrumbs.props, ['items', 'label', 'mono']);
});
