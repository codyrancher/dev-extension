// A set of artifacts opened full size (components/media/MediaViewer.vue): whose text is drawn, and whose the arrow keys are.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  Vue, stub, mount, flush, key,
} from './sfc-mount-rig.mjs';
import { setupComponent } from './notes-rig.mjs';

const { h } = Vue;
const text = (label) => ({ kind: 'text', src: `/${ label }`, label });
const SHOT = { kind: 'image', src: '/a.png', label: 'a.png' };
const CLIP = { kind: 'video', src: '/a.webm', label: 'a.webm' };

function viewer(items, fetch) {
  const drawn = (names) => Object.fromEntries(names.map((name) => [name, stub(name, { slots: ['title', 'default'] })]));

  globalThis.fetch = fetch;
  const Viewer = setupComponent('components/media/MediaViewer.vue', {
    vue:                        Vue,
    '../icons/AppIcon.vue':     { default: stub('AppIcon') },
    '../icons/IconButton.vue':  { default: stub('IconButton') },
    '../pr/ArtifactThumb.vue':  { default: stub('ArtifactThumb') },
    '../VideoPlayer.vue':       { default: stub('VideoPlayer', { tag: 'video' }) },
    '../../highlight':          { highlight: (code) => code },
    '../../artifact-kind':      { artifactLanguage: () => '' },
    './media':                  { firstFrame: (src) => src, still() {} },
    '../hljs-theme.scss':       {},
    '../../ui':                 drawn(['Box', 'Card', 'Grid', 'Row', 'Stack', 'UiChip', 'UiCode', 'UiModal', 'UiText', 'UiZoomStage']),
  });
  const page = mount(() => h(Viewer, { items, start: 0 }));

  return { ...page, shown: () => page.host.textContent.match(/(\d) of/)[1], has: (words) => page.host.innerHTML.includes(words) };
}

test('a slow text file already left is not drawn under the next one\'s name', async(t) => {
  const waiting = {};
  const page = viewer([text('one.log'), text('two.log')], (src) => new Promise((resolve) => {
    waiting[src] = () => resolve({ ok: true, text: async() => `words of ${ src }` });
  }));

  t.after(() => page.unmount());
  key(window, 'ArrowRight');
  await flush();
  waiting['/two.log']();
  await flush();
  waiting['/one.log']();
  await flush();
  assert.equal(page.shown(), '2');
  assert.ok(page.has('words of /two.log') && !page.has('words of /one.log'));
});

test('Up and Down scroll a text file, and a recording keeps its own arrows; a picture\'s go to the next', async(t) => {
  const page = viewer([text('one.log'), CLIP, SHOT], async() => ({ ok: true, text: async() => 'words' }));
  const move = async(target, name) => {
    const event = key(target, name);

    await flush();

    return [page.shown(), event.defaultPrevented];
  };

  t.after(() => page.unmount());
  await flush();
  assert.deepEqual(await move(window, 'ArrowDown'), ['1', false]);
  assert.deepEqual(await move(window, 'ArrowRight'), ['2', true]);
  assert.deepEqual(await move(page.host.querySelector('video'), 'ArrowRight'), ['2', false], 'seeks');
  assert.deepEqual(await move(window, 'ArrowRight'), ['3', true]);
  assert.deepEqual(await move(window, 'ArrowDown'), ['1', true]);
});
