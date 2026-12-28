// The Skills page while there is no list to draw: one empty state with the press that helps. Before GitHub was connected
// it was a red error, "0 of 0", "Nothing matches that." and "Pick a skill.", with nothing to press.
import test from 'node:test';
import assert from 'node:assert/strict';

import * as skillsRow from '../skills-row.mjs';
import {
  Vue, click, compile, flush, mount, stub,
} from './sfc-mount-rig.mjs';

const NO_TOKEN = Object.assign(new Error('No GitHub token is set. Add one in Workbench\'s Settings.'), { status: 503 });
const missing = Object.assign(new Error('GitHub could not resolve octocat/skills@main: Not Found'), { status: 502 });
/** The real button, with its menu's rows as plain buttons. */
const UiSplitButton = compile('components/SplitButton.vue', {
  SMenu: {
    props: ['items'],
    emits: ['select'],
    render() { return this.items.map((item) => Vue.h('button', { 'data-row': item.id, onClick: () => this.$emit('select', item.id) }, item.label)); },
  },
  behindDialog: () => false,
  modalStack:   [],
});
const list = ['alpha', 'beta'].map((name) => ({ name, description: '', files: 0 }));

/** The page with `answers`, what each read of the list comes to: an error, or the skills. */
async function skillsPage(answers, { gate = () => true, query = {}, admin = true } = {}) {
  const at = { reads: 0, asked: [], saved: [], opened: [], timers: [], went: [] };
  const realTimeout = globalThis.setTimeout;
  const Page = compile('pages/Skills.vue', {
    ...Object.fromEntries(['Box', 'Stack', 'Row', 'UiLoading', 'UiDialog', 'UiField', 'UiText', 'UiDot', 'UiBadge', 'UiChip', 'NavHead', 'HoverCard', 'PageHeader', 'UiInput', 'UiTextarea'].map((n) => [n, stub(n)])),
    UiSplitButton,
    UiBanner:     { props: ['label'], render() { return Vue.h('p', { 'data-banner': '' }, this.label); } },
    SplitLayout:  { render() { return Vue.h('div', { 'data-list': '' }, [this.$slots.side?.(), this.$slots.default?.()]); } },
    NavRow:       { render() { return Vue.h('i', this.$slots.name()); } },
    UiEmptyState: {
      props: ['title', 'description', 'state'],
      render() { return Vue.h('div', { 'data-empty': this.state || 'plain' }, [Vue.h('h2', this.title), Vue.h('p', this.description), this.$slots.actions?.()]); },
    },
    ...skillsRow,
    hoverCard:         { data: () => ({ card: null }), methods: { openCard() {}, hideCard() {}, keepCard() {}, dropCard() {} } },
    ask:               { data: () => ({ asking: null }), methods: { askQuestion: async() => true } },
    listSkills:        async() => {
      const answer = answers[Math.min(at.reads++, answers.length - 1)];

      if (answer instanceof Error) {
        throw answer;
      }

      return { skills: answer, version: '1', repo: '', source: '' };
    },
    readSkill:         async(name) => {
      if (answers[Math.max(0, at.reads - 1)] instanceof Error) {
        throw NO_TOKEN;
      }
      at.opened.push(name);

      return { name, content: '', overridden: false, files: [] };
    },
    saveSkill: null, resetSkill: null, seedRolledOut: null,
    installState:      { admin },
    BLANK_CLUSTER: '_', DEV_PRODUCT: 'dev', SETTINGS_ROUTE: 'settings',
    meNow:             { record: null },
    readMe:            async() => ({}),
    requireSetup:      async(needs, why) => {
      at.asked.push([needs, why]);

      return gate();
    },
    onConnectionSaved: (cb) => {
      at.saved.push(cb);

      return () => at.saved.splice(at.saved.indexOf(cb), 1);
    },
    setTimeout:        (cb, ms) => (ms >= 1000 ? at.timers.push({ cb, ms }) : realTimeout(cb, ms)),
    clearTimeout:      () => {
      at.timers.length = 0;
    },
  });
  const page = mount(() => Vue.h({
    ...Page,
    beforeCreate() {
      this.$route = { query };
      this.$router = { replace: async() => {}, push: (to) => at.went.push(to) };
      this.$fetchState = { pending: false };
    },
    created() {
      Page.fetch.call(this);
    },
  }));

  await flush(8);

  return {
    ...page, at,
    said:   () => {
      const empty = page.host.querySelector('[data-testid="skills-unread"]') || page.host.querySelector('[data-empty]:not([data-list] *)');

      return empty ? [empty.dataset.empty, empty.querySelector('h2').textContent, empty.querySelector('p').textContent, [...empty.querySelectorAll('.split-btn__main, [data-row]')].map((el) => el.textContent.trim()).join(' | ')] : null;
    },
    others: () => page.host.querySelectorAll('[data-banner], [data-list]').length,
    press:  async(row = '') => {
      click(page.host.querySelector(row ? `[data-row="${ row }"]` : '[data-testid="skills-unread-action"]'));
      await flush(8);
    },
  };
}

const CONNECT = ['plain', 'Connect GitHub to see your skills', 'Skills are what your agents know how to do.', 'Connect GitHub'];
const READING = ['running', 'Reading your skills…', '', ''];

test('before GitHub is connected: one thing said, and the press that fixes it', async() => {
  const page = await skillsPage([NO_TOKEN, list]);

  assert.deepEqual(page.said(), CONNECT);
  assert.equal(page.others(), 0, 'in place of the error, the empty list and "Pick a skill."');
  await page.press();
  assert.deepEqual(page.at.asked, [[['github'], 'Workbench reads your skills from GitHub with your token.']]);
  assert.equal(page.said(), null);
  assert.deepEqual([page.others(), page.at.opened], [1, ['alpha']], 'the list, with its first skill open');
  page.unmount();
  assert.equal(page.at.saved.length, 0);
});

test('the sheet closed without a token: it still says what to do', async() => {
  const page = await skillsPage([NO_TOKEN], { gate: () => false });

  await page.press();
  assert.deepEqual([page.said(), page.at.reads], [CONNECT, 1]);
  page.unmount();
});

test('connected anywhere on the page, a skill that was linked to opens; until the services have the token it reads, and says so', async() => {
  const page = await skillsPage([NO_TOKEN, NO_TOKEN, list], { query: { skill: 'beta' } });

  assert.deepEqual([page.said(), page.others()], [CONNECT, 0], 'the linked skill\'s own error is not drawn beside it');
  page.at.saved.forEach((cb) => cb('jira'));
  await flush(8);
  assert.equal(page.at.reads, 1, 'another connection is no reason to read');
  page.at.saved.forEach((cb) => cb('github'));
  await flush(8);
  assert.deepEqual(page.said(), READING, 'not asked to connect what was just connected');
  assert.deepEqual(page.at.timers.map((t) => t.ms), [skillsRow.SKILLS_NOTICE_RETRY_MS]);
  page.at.timers[0].cb();
  await flush(8);
  assert.deepEqual([page.said(), page.at.opened], [null, ['beta']]);
  page.unmount();
});

test('a list that cannot be read for another reason says why, with Try again', async() => {
  const page = await skillsPage([Object.assign(new Error('The skills could not be fetched from octocat/skills: fetch failed'), { status: 503 }), list]);

  assert.deepEqual(page.said(), ['error', 'Your skills could not be read.', 'Could not reach github.com from this Rancher to read the skills in octocat/skills.', 'Try again']);
  assert.equal(page.others(), 0);
  await page.press();
  assert.deepEqual([page.said(), page.at.asked, page.at.opened], [null, [], ['alpha']]);
  page.unmount();
});

test('a repository with nothing to read: another one for somebody who may choose it, with Try again behind the caret', async() => {
  const page = await skillsPage([missing, missing, list]);
  const gone = ['error', 'Your skills could not be read.', 'octocat/skills does not exist on GitHub, or your GitHub token cannot read it.', 'Choose a skills repository | Try again'];

  assert.deepEqual(page.said(), gone);
  await page.press();
  assert.deepEqual([page.at.went, page.at.reads], [[{ name: 'settings', params: { product: 'dev', cluster: '_' }, hash: '#skills' }], 1]);
  await page.press('again');
  assert.deepEqual([page.said(), page.at.reads], [gone, 2]);
  await page.press('again');
  assert.deepEqual([page.said(), page.at.opened], [null, ['alpha']]);
  page.unmount();
});

test('nobody else is sent to a choice that is not theirs', async() => {
  const page = await skillsPage([missing], { admin: false });

  assert.deepEqual(page.said().slice(2), ['octocat/skills does not exist on GitHub, or your GitHub token cannot read it. An administrator can choose another one.', 'Try again']);
  page.unmount();
});

test('with no repository set there are no skills yet, which is not an error', async() => {
  const none = Object.assign(new Error('No skills repository is set: skillsRepo is not set.'), { status: 409 });

  for (const [admin, button] of [[true, 'Choose a skills repository'], [false, '']]) {
    const page = await skillsPage([none], { admin });

    assert.deepEqual(page.said(), ['plain', 'This Rancher has no skills yet', 'Skills are what your agents know how to do.', button]);
    page.unmount();
  }
});

test('each reason the services give is told from the others', () => {
  const actions = (status, message) => skillsRow.skillsPageUnread({ status, message }, { canEdit: true }).actions.map((a) => a.id).join(' ');

  assert.equal(actions(502, 'octocat/skills@0123456789ab has no rancher-dashboard/seed/layout.mjs'), 'choose again');
  assert.equal(actions(502, 'octocat/skills@0123456789ab has no skills'), 'choose again');
  assert.equal(actions(503, NO_TOKEN.message), 'connect');
  assert.equal(actions(0, 'Failed to fetch'), 'again');
});

test('a repository that is not named is "the skills repository" inside the sentence', () => {
  assert.equal(skillsRow.skillsPageUnread({ status: 502, message: 'fetch failed' }).description, 'Could not reach github.com from this Rancher to read the skills in the skills repository.');
  assert.equal(skillsRow.skillsRowReason({ status: 502, message: 'Not Found' }), 'The skills repository does not exist on GitHub, or your GitHub token cannot read it.');
});
