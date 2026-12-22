// Page's `fill` and the pages drawn in it (the designer's review of 0.3.10042, N1). Drawing the machine workspace page
// in Page (B1) made every fill page a flex column, so its body could take the height the header leaves. Automations on
// a phone then lost its lede's second line under the tab switcher, and its first line of content fell to the foot of the
// screen: in a column its header could shrink, and its other children no longer sat one under another as blocks do.
// Now a fill page is a column only when a child marked fill (a Stack or Box with `fill`) is directly in it; that child
// alone grows and every other child keeps its own height. Automations and Notes, with none, are blocks as before.
// Page and PageHeader are rendered from their .vue files with their styles compiled as the build does, and what each
// element gets is the cascade's answer (ui-cascade.mjs); no browser lays the page out here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '@vue/compiler-sfc';
import { read, primitive, computed } from './ui-cascade.mjs';

const Vue = await import('vue');
const { h } = Vue;

const header = primitive('ui/layout/PageHeader.vue', 'pagehead');
const page = primitive('ui/layout/Page.vue', 'page', {
  './PageHeader.vue':  header.component,
  '../../design/narrow': { NarrowMixin: { data: () => ({ narrow: false }) } },
});
const DESKTOP = { width: 1440, reducedMotion: false, hover: true };
const PHONE = { width: 390, reducedMotion: false, hover: false };
const said = (el, env, prop) => computed(el, page.sheet, env)[prop]?.value;

/** A fill page as Automations is: a box, then tabs whose host is `display: contents`, nothing marked fill. */
const automations = () => page.render({ title: 'Automations', lede: 'Event-driven and scheduled automations, recent events, and connected sources.', fill: true }, {
  default: () => [
    h('div', { class: 'ui-box' }, 'Set your team'),
    h('div', { class: 'ui-tabs-host' }, [h('div', { class: 'ui-tabs__switcher' }), h('div', { class: 'tabbed-container ui-tabs' })]),
  ],
});
/** A fill page as the machine workspace page is: one Stack with `fill`, the strip in it. */
const machinePage = () => page.render({ title: 'proj-a', fill: true }, {
  lede: () => [h('span', 'm-dev')],
  default: () => [h('div', { class: 'stack stack--fill' }, [h('section', 'strip')])],
});

test('a fill page with nothing marked fill directly in it is a block, its children as they are (N1)', () => {
  for (const env of [PHONE, DESKTOP]) {
    const root = automations();

    assert.ok(root.classList.contains('ui-page--fill'));
    assert.equal(said(root, env, 'display'), undefined, `not a flex container at ${ env.width }`);
    assert.equal(said(root, env, 'flex'), undefined);
    assert.equal(said(root, env, 'height'), env === PHONE ? 'auto' : '100%');
    for (const child of root.querySelectorAll(':scope > *, .ui-tabs-host > *')) {
      assert.equal(said(child, env, 'flex'), undefined, `${ child.className }: Page sets nothing on it`);
    }
  }
});

test('a fill page with a Stack or Box marked fill in it is a column: that body grows, the header keeps its height', () => {
  for (const env of [PHONE, DESKTOP]) {
    const root = machinePage();
    const head = root.querySelector(':scope > .dev-page-header');
    const body = root.querySelector(':scope > .stack--fill');

    assert.equal(said(root, env, 'display'), 'flex', `a column at ${ env.width }`);
    assert.equal(said(root, env, 'flex-direction'), 'column');
    assert.equal(said(root, env, 'flex'), '1 0 auto');
    assert.equal(said(head, env, 'flex'), 'none', 'the header is never squeezed');
    assert.equal(said(body, env, 'flex'), undefined, 'the body grows by its own `fill`');
  }
  const boxed = page.render({ title: 'proj-a', fill: true }, { default: () => [h('p', 'a line'), h('div', { class: 'ui-box ui-box--fill' })] });

  assert.equal(said(boxed, DESKTOP, 'display'), 'flex', 'a Box marked fill too');
  assert.equal(said(boxed.querySelector(':scope > p'), DESKTOP, 'flex'), 'none', 'and every other child keeps its height');
  assert.equal(said(boxed.querySelector(':scope > .ui-box--fill'), DESKTOP, 'flex'), undefined, 'the Box grows by its own `fill`');
  const nested = page.render({ title: 'Notes', fill: true }, { default: () => [h('div', { class: 'stack' }, [h('div', { class: 'stack stack--fill' })])] });

  assert.equal(said(nested, DESKTOP, 'display'), undefined, 'only one directly in the page counts');
});

/** The children of the Page in a page's template, each with whether it is marked `fill`. */
function pageChildren(file) {
  const { descriptor } = parse(read(file), { filename: file });
  const find = (node) => (node.tag === 'Page' ? node : (node.children || []).map(find).find(Boolean));
  const frame = find(descriptor.template.ast);

  assert.ok(frame, `${ file } is drawn in Page`);
  assert.ok(frame.props.some((p) => p.name === 'fill'), `${ file }'s Page fills`);

  return frame.children.filter((c) => c.type === 1 && c.tag !== 'template').map((c) => [c.tag, c.props.some((p) => p.name === 'fill')]);
}

test('Automations and Notes have no fill body, so they stay blocks; the machine page has its Stack', () => {
  assert.deepEqual(pageChildren('pages/Automations.vue').filter(([, fill]) => fill), []);
  assert.deepEqual(pageChildren('pages/Strata.vue').filter(([, fill]) => fill), []);
  assert.deepEqual(pageChildren('pages/MachineWorkspace.vue'), [['Stack', true]]);
});
