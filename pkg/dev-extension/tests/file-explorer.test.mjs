// Settings' Filesystem (components/FileExplorer.vue): what a press on a row does, and which answer is drawn.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  Vue, compile, stub, mount, flush,
} from './sfc-mount-rig.mjs';
import * as listing from '../fs-listing.mjs';

const { h } = Vue;
const entry = (name, kind, extra = {}) => ({ name, kind, points: kind, links: 1, size: 1, mtime: 0, ...extra });
const DISK = {
  '/':        [entry('etc', 'dir'), entry('gone', 'link', { points: 'none', broken: true, target: '/nowhere' })],
  '/etc':     [entry('hosts', 'file')],
  '/etc/ssl': [],
};

/** Rancher's table as the explorer uses it: one name cell a row. */
const UiTable = { props: ['rows'], render() { return h('ul', this.rows.map((row) => h('li', this.$slots['cell:name']({ row })))); } };

function explorer(devApi, admin = true, narrow = false) {
  let viewer = null;
  const PodFileViewer = { inheritAttrs: false, render() { viewer = this.$attrs; return null; } };
  const stubs = Object.fromEntries(['Box', 'Row', 'Stack', 'UiBadge', 'UiBreadcrumbs', 'UiIcon', 'UiText'].map((name) => [name, stub(name)]));
  const buttons = Object.fromEntries(['UiButton', 'UiIconButton'].map((name) => [name, stub(name, { tag: 'button' })]));
  const NarrowMixin = { data: () => ({ narrow }) };
  const FileExplorer = compile('components/FileExplorer.vue', {
    ...listing, ...stubs, ...buttons, NarrowMixin, UiTable, PodFileViewer, devApi, installState: { admin },
  });
  const page = mount(() => h(FileExplorer));

  return {
    ...page,
    viewer: () => viewer,
    press:  async(name) => {
      [...page.host.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.textContent.trim()) === name).click();
      await flush();
    },
    names: () => [...page.host.querySelectorAll('li')].map((li) => li.textContent.trim()),
  };
}

const answer = (path) => ({ path, pod: 'agent-1', namespace: 'agents', entries: DISK[path] });
const pathOf = (url) => decodeURIComponent(url.split('path=')[1]);

test('a file opens from the pod the listing came from, a directory is walked into, and Back and Up return', async(t) => {
  const page = explorer(async(url) => answer(pathOf(url)));

  t.after(() => page.unmount());
  await flush();
  await page.press('etc');
  await page.press('hosts');
  assert.deepEqual([page.viewer().pod, page.viewer().namespace, page.viewer().path], ['agent-1', 'agents', '/etc/hosts']);
  await page.press('Back');
  assert.match(page.names()[0], /^etc/);
  await page.press('etc');
  await page.press('Up one directory');
  assert.match(page.names()[0], /^etc/);
});

test('a slow answer for a directory already left is not drawn', async(t) => {
  const waiting = {};
  const page = explorer((url) => new Promise((resolve) => {
    waiting[pathOf(url)] = () => resolve(answer(pathOf(url)));
  }));

  t.after(() => page.unmount());
  waiting['/']();
  await flush();
  await page.press('etc');
  await page.press('Back');
  waiting['/']();
  await flush();
  waiting['/etc']();
  await flush();
  assert.match(page.names()[0], /^etc/);
});

test('someone who is not an administrator is told so, and nothing is read', async(t) => {
  const page = explorer(() => assert.fail('no read'), false);

  t.after(() => page.unmount());
  await flush();
  assert.match(page.host.textContent, /Only administrators can browse the filesystem\./);
});
