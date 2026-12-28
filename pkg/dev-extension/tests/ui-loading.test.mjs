// UiLoading's `label` is drawn beside the spinner with `inline`, and nowhere else: Rancher's Loading has words of its own.
// Three pages gave it a sentence nobody saw, and Vue says nothing of it.
//
// `node --test pkg/dev-extension/tests/*.test.mjs`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PKG, primitive } from './ui-cascade.mjs';

const { parse } = await import('@vue/compiler-sfc');
const { h, nextTick } = await import('vue');

const Loading = { name: 'Loading', render: () => h('div', { class: 'loading-indicator' }) };
const spinner = primitive('ui/base/UiSpinner.vue', 'loading-spinner', { '../tokens': { TONES: ['muted'] } });
const loading = primitive('ui/base/UiLoading.vue', 'ui-loading', {
  '@shell/components/Loading': Loading, './UiSpinner.vue': spinner.component,
});

test('over a page it is Rancher\'s own loader, which is handed no words', () => {
  const el = loading.render({ label: 'Reading' });

  assert.ok(el.classList.contains('loading-indicator'));
  assert.equal(el.getAttribute('label'), null);
});

test('inline it says its words beside the spinner, or "Loading…", and nothing for its first 250ms', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const [props, words] of [[{ label: 'Starting' }, 'Starting'], [{}, 'Loading…']]) {
    const el = loading.render({ inline: true, ...props });

    t.mock.timers.tick(249);
    await nextTick();
    assert.equal(el.textContent.trim(), '');
    t.mock.timers.tick(1);
    await nextTick();
    assert.equal(el.textContent.trim(), words);
  }
});

/** Every UiLoading in a template, as the names of what it is given. */
function loaders(node, found = []) {
  if (['UiLoading', 'ui-loading'].includes(node.tag)) {
    found.push(node.props.map((p) => p.arg?.content || p.name));
  }
  (node.children || []).forEach((child) => loaders(child, found));

  return found;
}

test('no page gives words to one that is not inline', () => {
  const files = ['pages', 'components', 'ui'].flatMap((dir) => fs.readdirSync(path.join(PKG, dir), { recursive: true }).filter((f) => f.endsWith('.vue')).map((f) => path.join(dir, f)));
  const all = files.flatMap((file) => {
    const { template } = parse(fs.readFileSync(path.join(PKG, file), 'utf8'), { filename: file }).descriptor;

    return (template ? loaders(template.ast) : []).map((given) => ({ file, given }));
  });

  assert.ok(all.length >= 10, 'the loaders are found');
  assert.deepEqual(all.filter(({ given }) => given.includes('label') && !given.includes('inline')).map(({ file }) => file), []);
});
