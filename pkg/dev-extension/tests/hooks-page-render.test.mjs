// The Hooks page as it draws (2026-12-27). It was read as text until then, so a template that called a function the
// component does not have went out: with hooks pushed to a repository once, the whole page failed to draw.
import test from 'node:test';
import assert from 'node:assert/strict';

import { mountHooksPage } from './hooks-page-rig.mjs';
import { click, flush } from './sfc-mount-rig.mjs';

const hook = (id, kind, extra = {}) => ({
  id, kind, title: `The ${ id }`, version: 2, enabled: true, description: `About ${ id }`, source: '', ...extra,
});
const ONE_EACH = [
  hook('bar', 'nav'), hook('board', 'page', { path: 'board' }), hook('feed', 'widget'), hook('card', 'chat', { sigil: 'card' }),
  hook('docs', 'tool', { image: 'quay.io/one/docs' }), hook('dates', 'module'),
];
const SLUGS = { nav: 'nav', page: 'pages', widget: 'widgets', chat: 'chat', tool: 'tools', module: 'modules' };
const refuse = async() => {
  throw new Error('dev-api is restarting');
};

test('hooks pushed to a repository before: the page draws, with the day of the last push', async() => {
  const page = await mountHooksPage({
    deps: { readMyHooksRepo: async() => ({ repo: 'someone/hooks', lastCommit: 'abcdef0123', lastPush: '2026-03-04T12:00:00Z' }) },
  });
  const repo = page.find('dev-hooks-section-repo');

  assert.ok(repo, 'the Repository section is there');
  assert.match(repo.textContent, /someone\/hooks\s*abcdef0/);
  assert.match(repo.textContent, /Last pushed \S*(4|Mar)/);
  page.unmount();
});

test('one section a kind, in one order, each with its rows, its help and its own words when it has none', async() => {
  const full = await mountHooksPage({ state: { hooks: ONE_EACH } });
  const shown = [...full.host.querySelectorAll('[data-testid^="dev-hooks-section-"]')].map((el) => el.dataset.testid.slice('dev-hooks-section-'.length));

  assert.deepEqual(shown, ['nav', 'pages', 'widgets', 'chat', 'tools', 'modules', 'repo']);
  for (const { id, kind } of ONE_EACH) {
    const section = full.find(`dev-hooks-section-${ SLUGS[kind] }`);

    assert.ok(section.querySelector(`[data-testid="dev-hooks-row-${ id }"]`), `${ kind } is listed in its own section`);
    assert.equal(section.querySelectorAll('[data-testid^="dev-hooks-row-action-"]').length, 1, 'one split button a row');
    assert.ok(section.querySelector(`[testid="dev-hooks-help-${ kind }"]`), `${ kind } has its prompt help`);
  }
  assert.match(full.find('dev-hooks-row-card').textContent, /workbench:card/, 'a chat block says its sigil');
  assert.match(full.find('dev-hooks-row-feed').textContent, /About feed/, 'a widget says what it is');
  full.unmount();

  const none = await mountHooksPage();

  assert.ok(none.find('dev-hooks-row-nav-default'), 'the original bar and menu, with nothing of the person\'s own');
  for (const kind of ['page', 'widget', 'chat', 'tool', 'module']) {
    assert.match(none.find(`dev-hooks-${ SLUGS[kind] }-empty`).textContent, /No .* yet\./);
    assert.ok(none.find(`dev-hooks-new-${ kind }`), `${ kind } can be asked for`);
  }
  none.unmount();

  const user = await mountHooksPage({ admin: false });

  assert.equal(user.find('dev-hooks-section-tools'), null, 'no Tools section for somebody who may not add one and has none');
  user.unmount();
});

test('a failing hook comes first in its section, which counts it, and a page Workbench now has its own of pulses', async() => {
  const page = await mountHooksPage({
    state: {
      hooks:    [hook('alpha', 'page', { path: 'alpha' }), hook('reports', 'page', { path: 'reports', originallyNew: true }), hook('zed', 'page', { path: 'zed' })],
      statuses: { zed: { state: 'failed', error: 'x is not defined' } },
    },
  });
  const section = page.find('dev-hooks-section-pages');
  const rows = [...section.querySelectorAll('[data-stub="UiListRow"]')].map((el) => el.dataset.testid);

  assert.deepEqual(rows, ['dev-hooks-row-zed', 'dev-hooks-row-alpha', 'dev-hooks-row-reports']);
  assert.match(section.textContent, /1 failing/);
  assert.match(page.find('dev-hooks-row-zed').textContent, /nothing is showing/);
  assert.match(page.find('dev-hooks-row-zed').textContent, /x is not defined/);
  assert.match(page.find('dev-hooks-collision-reports').textContent, /added its own page at \/reports\. Yours is still shown\./);
  assert.equal(page.find('dev-hooks-row-action-reports').dataset.pulse, 'true');
  assert.equal(page.find('dev-hooks-row-action-alpha').dataset.pulse, 'false');
  page.unmount();
});

test('a press that dev-api refuses says so where it was pressed', async() => {
  const page = await mountHooksPage({
    state: { hooks: [hook('board', 'page', { path: 'board' })], tabState: 'off' },
    deps:  { toggleSingleHook: refuse, deleteSingleHook: refuse, toggleHooksInTab: refuse },
  });
  const press = async(testid, option) => {
    click(page.find(testid).querySelector(`[data-option="${ option }"]`));
    await flush();
  };

  await press('dev-hooks-row-action-board', 'toggle');
  assert.match(page.find('dev-hooks-row-error-board').textContent, /Not turned off: dev-api is restarting/);

  await press('dev-hooks-row-action-board', 'delete');
  const dialog = page.host.querySelector('[data-stub="UiDialog"]');

  dialog.dispatchEvent(new window.Event('confirm'));
  await flush();
  assert.equal(page.host.querySelector('[data-stub="UiDialog"]').getAttribute('error'), 'Not deleted: dev-api is restarting');

  await press('dev-hooks-new-action', 'turn-on-tab');
  assert.match(page.find('dev-hooks-prompt-error').textContent, /Hooks were not turned on: dev-api is restarting/);
  page.unmount();
});
