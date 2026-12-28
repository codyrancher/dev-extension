// The Skills page saves what is on screen under the name that is selected, so the two are always one skill: a slow read
// of one that was left, or a read that failed, is never what a save writes over another.
import test from 'node:test';
import assert from 'node:assert/strict';

import * as skillsRow from '../skills-row.mjs';
import {
  Vue, click, compile, flush, mount, stub,
} from './sfc-mount-rig.mjs';

const SplitLayout = { render() { return Vue.h('div', [this.$slots.side?.(), this.$slots.default?.()]); } };
const NavRow = { inheritAttrs: false, render() { return Vue.h('button', { 'data-skill': '', onClick: this.$attrs.onClick }, this.$slots.name()); } };
const UiTextarea = { props: ['modelValue'], emits: ['update:modelValue'], render() { return Vue.h('textarea', { value: this.modelValue }); } };
const UiSplitButton = {
  props: ['options', 'menu', 'disabled', 'busy'],
  emits: ['pick'],
  render() {
    return Vue.h('div', { 'data-save': '', 'data-disabled': String(!!this.disabled) }, [this.options[0], ...this.menu].filter((o) => o.id).map((o) => Vue.h('button', { 'data-pick': o.id, disabled: this.disabled || o.disabled, onClick: () => this.$emit('pick', o.id) }, o.label)));
  },
};

async function skillsPage() {
  const reads = [];
  const saved = [];
  const list = ['alpha', 'beta'].map((name) => ({ name, description: '', files: 0 }));
  const Page = compile('pages/Skills.vue', {
    ...Object.fromEntries(['Box', 'Stack', 'Row', 'UiLoading', 'UiBanner', 'UiDialog', 'UiInput', 'UiField', 'UiText', 'UiDot', 'UiBadge', 'UiChip', 'NavHead', 'HoverCard', 'UiEmptyState', 'UiButton'].map((n) => [n, stub(n)])),
    PageHeader: { props: ['title'], render() { return Vue.h('header', [Vue.h('h1', this.title), this.$slots.actions?.()]); } },
    SplitLayout, NavRow, UiTextarea, UiSplitButton, ...skillsRow,
    requireSetup:      async() => true,
    onConnectionSaved: () => () => {},
    hoverCard:    { data: () => ({ card: null }), methods: { openCard() {}, hideCard() {}, keepCard() {}, dropCard() {} } },
    ask:          { data: () => ({ asking: null }), methods: { askQuestion: async() => true } },
    listSkills:   async() => ({ skills: list, version: '1', repo: '', source: '' }),
    readSkill:    (name) => new Promise((resolve, reject) => {
      reads.push({ name, land: (over = {}) => resolve({ name, content: `${ name } prose`, overridden: false, files: [], ...over }), fail: () => reject(new Error(`no ${ name }`)) });
    }),
    saveSkill:    async(...args) => {
      saved.push(args);

      return { version: '2' };
    },
    resetSkill:    async() => ({ version: '3' }),
    seedRolledOut: async() => null,
    installState:  { admin: true },
    BLANK_CLUSTER: '_', DEV_PRODUCT: 'dev', SETTINGS_ROUTE: 'settings',
    meNow:         { record: null },
    readMe:        async() => ({}),
  });
  const page = mount(() => Vue.h({
    ...Page,
    beforeCreate() {
      this.$route = { query: { skill: 'alpha' } };
      this.$router = { replace: async() => {} };
      this.$fetchState = { pending: false };
    },
    created() {
      Page.fetch.call(this);
    },
  }));

  await flush();

  return {
    ...page, reads, saved,
    open:  (name) => click([...page.host.querySelectorAll('[data-skill]')].find((b) => b.textContent.trim() === name)),
    title: () => page.host.querySelector('h1')?.textContent,
    text:  () => page.host.querySelector('textarea')?.value,
    pick:  (id) => page.host.querySelector(`[data-pick=${ id }]`),
  };
}

test('one opened while another is still being read: the one selected is the one on screen, whichever lands last', async() => {
  const page = await skillsPage();

  page.open('beta');
  await flush();
  assert.deepEqual(page.reads.map((r) => r.name), ['alpha', 'beta']);
  page.reads[1].land();
  await flush();
  page.reads[0].land();
  await flush();
  assert.equal(page.title(), 'beta');
  assert.equal(page.text(), 'beta prose');
  page.unmount();
});

test('one that could not be read is not drawn as the one before it', async() => {
  const page = await skillsPage();

  page.reads[0].land();
  await flush();
  assert.equal(page.title(), 'alpha');
  page.open('beta');
  await flush();
  page.reads[1].fail();
  await flush();
  assert.equal(page.title(), undefined, 'nothing a save could write over beta');
  page.unmount();
});

test('one button: Save and commit, with the save alone and the way back in its caret', async() => {
  const page = await skillsPage();

  page.reads[0].land();
  await flush();
  assert.equal(page.host.querySelector('[data-save]').dataset.disabled, 'true', 'nothing to save');
  assert.equal(page.pick('reset'), null);
  page.open('beta');
  await flush();
  page.reads[1].land({ overridden: true });
  await flush();
  assert.equal(page.host.querySelector('[data-save]').dataset.disabled, 'false', 'an edit made before is still to be committed');
  assert.equal(page.pick('save').disabled, true, 'with nothing new for the workspaces');
  assert.ok(page.pick('reset'));
  click(page.pick('commit'));
  await flush();
  assert.deepEqual(page.saved[0], ['beta', 'beta prose', true, 'Skill beta:', 'SKILL.md']);
  page.unmount();
});
