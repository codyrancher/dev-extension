// What an administrator did to somebody's workspaces, agent and tools, with the reason (V62: the question before it
// promises they are told), what the owner of shared workspaces did about somebody (V89: dev-api kept it and no page read
// it), the people whom one of Rancher's own roles lets into somebody's pods, and the hooks a release
// broke. All came to the bell past its marks: the first never pulsed and stayed until Dismiss, in that one browser, and
// the others were looked for only once the panel was open. The store, the bell, the panel and what the page keeps of dev-api's answer are the
// real ones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  click, compile, flush, mount, stub, Vue,
} from './sfc-mount-rig.mjs';
import { moduleOf } from './module-of.mjs';
import * as items from '../inbox-items.mjs';
import * as marks from '../inbox-state.mjs';
import * as record from '../me-record.mjs';
import * as history from '../history-entry.mjs';
import * as hookWords from '../hooks/ui-state.mjs';
import { membersRecordNotify } from '../dev-api/members.mjs';

const { h } = Vue;
const none = () => undefined;
const ROUTES = {
  AGENTS_ROUTE: 'automations', BLANK_CLUSTER: '_', DEV_PRODUCT: 'dev', HOOKS_ROUTE: 'hooks', SETUP_ROUTE: 'setup', TOOLS_ROUTE: 'tools', WORKSPACE_ROUTE: 'workspace', WORKSPACES_ROUTE: 'workspaces',
};
const DISMISSED_BEFORE = 'dev.hooks.adminNoticeDismissed';

/**
 * A page's bell: `prefs` are the person's marks, which follow them; `notices`, `stockMembers` and `shares` what dev-api answers,
 * and `version` the Workbench this page is.
 */
async function page(t, {
  prefs = {}, notices = [], stockMembers = null, shares = [], version = '0.0.1', admin = false,
} = {}) {
  const heard = {};
  const kept = {};
  const went = [];
  const waits = [];
  const beats = [];
  const credential = { reads: 0 };
  const loader = moduleOf('hooks/loader.ts', {
    reactive: Vue.reactive, readHooksTabState: () => 'on', STOCK_ROUTES: {}, normalizeHookPath: (p) => p,
    settingsSource: { settings: {} }, watchApi: () => none, listMyHooks: () => new Promise(none), followHooks: (state) => store.followHooks(state),
  }, ['applyHooksPayloadMeta', 'hooksState', 'startHooksLoader']);
  const store = moduleOf('inbox.ts', {
    ...items, ...marks, ...record, ...history, ...ROUTES, viewOf: items.inboxView,
    reactive: Vue.reactive, vueWatch: Vue.watch, storeScopeRun: (fn) => fn(), scopedKey: (key) => key, setInterval: (fn) => beats.push(fn),
    installState: Vue.reactive({
      checked: true, phase: 'ready', devApiReachable: true, admin, steps: [],
    }),
    readAgentCredential: async() => {
      credential.reads++;
    },
    releasePin: () => new Promise(none),
    room: Vue.reactive({ state: 'none', capacity: null }), ROOM_PREVIEW: '', releaseNotice: {}, meNow: { record: null, known: true }, updates: {}, updatesView: () => ({ inbox: null }), ANNOUNCEMENTS: [], OUR_VERSION: version, hookUpgradeInboxItems: hookWords.hookUpgradeInboxItems,
    ...Object.fromEntries(['watchReleaseNotice', 'watchUpdates', 'onReleaseNews', 'watchSetupStatus', 'onPrefs', 'watchRoom', 'subscribeNow'].map((name) => [name, none])),
    watchApi: (path, cb) => {
      heard[path] = cb;

      return none;
    },
    currentOwner: async() => 'me', readMe: async() => null,
    readPrefs:    async() => ({ inbox: { ...prefs } }),
    patchPrefs:   async(ops) => ops.forEach((op) => {
      prefs[op.path.slice('inbox.'.length)] = op.value;
    }),
    readKept:     (key) => kept[key] || '',
    writeKept:    (key, value) => {
      kept[key] = value;
    },
    dashboardApp: () => ({ config: { globalProperties: { $router: { push: async(to) => went.push([to.name, to.params.workspace]) } } } }),
  }, ['inboxState', 'watchInbox', 'openInbox', 'closeInbox', 'markInboxRead', 'dismissInboxItem', 'restoreInboxItem', 'runInboxAction', 'inboxSheetShown', 'followHooks']);
  const ui = Object.fromEntries(['Box', 'Row', 'Spacer', 'Stack', 'UiList', 'UiText'].map((name) => [name, stub(name)]));
  const deps = {
    ...ui, ...items, ...hookWords, ...store, ...ROUTES, hooksState: loader.hooksState, OUR_VERSION: version,
    runVersionAction: none, updatesView: none, updates: {}, openHooksWorkspaceFor: none, subscribeNow: none, isNarrow: () => false, onNarrowChange: () => none,
    listMembers:  async() => ({ members: stockMembers || [] }),
    UiHeading:    { methods: { focus: () => true }, render: () => h('h2') },
    UiIconButton: {
      props: { badge: [String, Number], badgeTone: String, pulse: Boolean, active: Boolean },
      render() {
        return h('button', { 'data-badge': String(this.badge), 'data-tone': this.badgeTone, 'data-pulse': String(this.pulse) });
      },
    },
    UiPopover: {
      props: { open: Boolean, sheet: Boolean },
      render() {
        return this.open ? h('div', this.$slots.default?.()) : h('i');
      },
    },
    UiNoticeRow: {
      props: { message: String, wrap: Boolean, split: Boolean, filled: Boolean, action: String, menu: Array, dismiss: String }, emits: ['action', 'pick', 'dismiss'],
      render() {
        return h('li', { 'data-message': this.message, 'data-whole': String(this.wrap) }, [
          this.action && h('button', { 'data-action': '', onClick: () => this.$emit('action') }, this.action),
          ...(this.menu || []).filter((row) => row.id).map((row) => h('button', { [row.id === 'dismiss' ? 'data-dismiss' : 'data-row']: '', onClick: () => this.$emit('pick', row.id) }, row.label)),
          this.dismiss && h('button', { 'data-dismiss': '', onClick: () => this.$emit('dismiss') }, this.dismiss),
          this.$slots.default?.(),
        ]);
      },
    },
    // The 800 ms after which what the open panel shows is seen.
    setTimeout:   (fn, ms) => (ms === 800 ? waits.push(fn) : setTimeout(fn, ms)),
    clearTimeout: none,
    CustomEvent:  window.CustomEvent,
  };
  const InboxPanel = compile('components/InboxPanel.vue', deps);
  const view = mount(() => h(compile('components/InboxBell.vue', { ...deps, InboxPanel })));

  t.after(() => view.unmount());
  const settle = async() => {
    for (let i = 0; i < 6; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await flush();
    }
  };

  await settle();
  t.after(loader.startHooksLoader({ owner: 'u-me' }));
  // Both that follow GET /me/hooks hear the same answer.
  loader.applyHooksPayloadMeta({ notices });
  heard['/me/hooks']?.({ hooks: [], notices });
  if (stockMembers) {
    heard['/members']?.({ members: [], stockMembers });
  }
  heard['/members/notifications']?.({ items: shares, unreadCount: shares.length });
  await settle();
  const bell = () => view.host.querySelector('[data-testid=dev-inbox-bell]');
  const rows = () => [...view.host.querySelectorAll('li[data-message]')].filter((li) => li.dataset.message);

  return {
    went, heard, settle, beats, credential,
    /** The versions of the person's own hooks: each save of one is another. */
    versions: {},
    /** What running the person's hooks found, one after another as the loader does: these use what a release removed. */
    async broke(...ids) {
      loader.hooksState.hooks = ['my-work', 'notes', 'format', 'extra'].map((id) => ({ id, kind: 'page', title: id, replaces: id === 'my-work', enabled: true, version: this.versions[id] || 3 }));
      loader.hooksState.statuses = {};
      for (const id of ids) {
        loader.hooksState.statuses[id] = { state: 'failed', reason: 'unstable-removed', workbenchVersion: version };
        await settle();
      }
    },
    /** What the closed bell shows: its count, the count's color and whether it pulses. */
    shows: () => [bell().dataset.badge, bell().dataset.tone, bell().dataset.pulse],
    name:  () => bell().getAttribute('aria-label'),
    said:  () => view.host.querySelector('[data-testid=dev-inbox-live-polite]').textContent.trim(),
    rows:  () => rows().map((li) => [li.dataset.message, li.querySelector('[data-action]')?.textContent || '', li.dataset.whole]),
    async press(what, n = 0) {
      click(rows()[n].querySelector(`[data-${ what }]`));
      await settle();
    },
    async open() {
      store.openInbox();
      await settle();
    },
    /** The panel open for long enough to have been read, then closed. */
    async look() {
      store.openInbox();
      await settle();
      waits.splice(0).forEach((fn) => fn());
      store.closeInbox();
      await settle();
    },
  };
}

const did = (action, more = {}) => ({
  id: `hn-${ action }`, action, workspace: 'lte-one', workspaceTitle: 'Fix the login page', by: 'Dana Shah', byId: 'u-dana', reason: 'the disk is full', at: '2026-12-28T09:00:00.000Z', ...more,
});

test('what an administrator did to somebody\'s things is told with who and why, the whole of it, and where to look', async(t) => {
  const p = await page(t, {
    notices: [
      did('workspace-delete'), did('workspace-pause'), did('workspace-start'),
      did('stop-agent', { workspace: undefined, workspaceTitle: undefined }),
      did('stop-tool', { toolKind: 'u-notebook', toolLabel: 'Notebook server' }),
      did('not-known-here'),
    ],
  });

  await p.open();
  assert.deepEqual(p.rows(), [
    ['Dana Shah deleted your workspace “Fix the login page”: “the disk is full”', '', 'true'],
    ['Dana Shah paused your workspace “Fix the login page”: “the disk is full”', 'Open', 'true'],
    ['Dana Shah started your workspace “Fix the login page”: “the disk is full”', 'Open', 'true'],
    ['Dana Shah stopped your agent: “the disk is full”', '', 'true'],
    ['Dana Shah stopped your Notebook server in “Fix the login page”: “the disk is full”', 'Open Tools', 'true'],
  ]);
  await p.press('action', 1);
  assert.deepEqual(p.went, [['workspace', 'lte-one']]);
});

test('an administrator with no name, and a workspace with no title', async(t) => {
  const p = await page(t, { notices: [did('workspace-pause', { by: '', workspaceTitle: '' })] });

  await p.open();
  assert.equal(p.rows()[0][0], 'An administrator paused your workspace “lte-one”: “the disk is full”');
});

test('such a notice pulses and counts until the panel was open, and is there until Dismiss, in every browser', async(t) => {
  const prefs = {};
  const notices = [did('workspace-delete'), did('disable-all', { id: 'hn-hooks' })];
  const p = await page(t, { prefs, notices });

  assert.deepEqual(p.shows(), ['2', 'neutral', 'true']);
  assert.equal(p.name(), 'Notifications, 2 new, 2 for your information');
  await p.look();
  assert.deepEqual(p.shows(), ['', 'neutral', 'false'], 'read');
  await p.open();
  assert.equal(p.rows().length, 2, 'and still there');
  await p.press('dismiss');
  assert.equal(p.rows().length, 1);

  const elsewhere = await page(t, { prefs, notices });

  assert.deepEqual(elsewhere.shows(), ['', 'neutral', 'false']);
  await elsewhere.open();
  assert.match(elsewhere.rows().map(([message]) => message).join(), /^Dana Shah turned your hooks off/, 'dismissed there too');
});

test('a notice dismissed in this browser before its mark was kept with the others stays dismissed', async(t) => {
  window.localStorage.setItem(DISMISSED_BEFORE, JSON.stringify(['hn-hooks']));
  t.after(() => window.localStorage.removeItem(DISMISSED_BEFORE));
  const p = await page(t, { notices: [did('disable-all', { id: 'hn-hooks' }), did('stop-agent')] });

  assert.deepEqual(p.shows(), ['1', 'neutral', 'true']);
});

/** What dev-api writes for the person when `owner` shares, changes their role or removes them (dev-api/members.mjs). */
const shared = (action, more = {}) => membersRecordNotify({ owner: 'local---u-alex', ownerName: 'Alex Chen', memberUserId: 'u-me', action, at: new Date(Date.now() - 60_000).toISOString(), ...more }).item;

test('what the owner of shared workspaces did about somebody is told in one line, with where to look', async(t) => {
  const from = (n) => ({ owner: `local---u-${ n }` });
  const p = await page(t, {
    shares: [
      shared('added', { toRole: 'viewer', ...from(1) }),
      shared('changed', { toRole: 'collaborator', ...from(2) }),
      shared('changed', { toRole: 'viewer', endedCount: 2, ...from(3) }),
      shared('changed', { toRole: 'viewer', ...from(4) }),
      shared('removed', { endedCount: 1, ...from(5) }),
      shared('removed', from(6)),
    ],
  });

  assert.deepEqual(p.shows(), ['6', 'neutral', 'true']);
  await p.open();
  assert.deepEqual(p.rows(), [
    ['Alex Chen shared their workspaces with you.', 'Open', 'true'],
    ['Alex Chen made you a collaborator on their workspaces.', 'Open', 'true'],
    ['Alex Chen made you a viewer of their workspaces. Your 2 conversations in them ended; you keep the transcripts.', 'Read them', 'true'],
    ['Alex Chen made you a viewer of their workspaces.', 'Open', 'true'],
    ['You\'re no longer in Alex Chen\'s workspaces. Your conversation in them ended; you keep the transcript.', 'Read them', 'true'],
    ['You\'re no longer in Alex Chen\'s workspaces.', '', 'true'],
  ]);
});

test('only the last thing an owner did is told, for a month, and what is done after a Dismiss is new', async(t) => {
  const day = 24 * 60 * 60_000;
  const ago = (days) => ({ at: new Date(Date.now() - days * day).toISOString() });
  const prefs = {};
  const added = shared('added', ago(2));
  const removed = shared('removed', ago(1));
  const p = await page(t, { prefs, shares: [removed, added, shared('added', { ...ago(31), owner: 'local---u-bo', ownerName: 'Bo Park' })] });

  await p.open();
  assert.deepEqual(p.rows().map(([message]) => message), ['You\'re no longer in Alex Chen\'s workspaces.']);
  await p.press('dismiss');
  assert.equal(p.rows()[0][0], 'Nothing new.');

  const later = await page(t, { prefs, shares: [removed, added] });

  assert.deepEqual(later.shows(), ['', 'neutral', 'false'], 'dismissed in every browser');
  later.heard['/members/notifications']({ items: [shared('added'), removed, added] });
  await later.settle();
  assert.deepEqual(later.shows(), ['1', 'neutral', 'true'], 'shared with them again');
});

test('an owner is told of each collaborator who lost access to Workbench, whole and with no button', async(t) => {
  const lost = (member, name, endedCount, at = new Date().toISOString()) => ({
    id: `lost-${ member }-${ at }`, kind: 'lost', member, owner: 'local---u-ann', endedCount, at, text: `${ name } no longer has access to Workbench, so they are no longer in your workspaces.`,
  });
  const prefs = {};
  const bo = lost('u-bo', 'Bo Park', 2);
  // What Bo did as an owner is another matter, and keeps its own item.
  const theirs = shared('added', { owner: 'local---u-bo', ownerName: 'Bo Park' });
  const p = await page(t, { prefs, shares: [bo, lost('u-kai', 'Kai Ito', 0), theirs] });

  await p.open();
  assert.deepEqual(p.rows(), [
    ['Bo Park no longer has access to Workbench, so they are no longer in your workspaces.', '', 'true'],
    ['Kai Ito no longer has access to Workbench, so they are no longer in your workspaces.', '', 'true'],
    ['Bo Park shared their workspaces with you.', 'Open', 'true'],
  ]);
  await p.press('dismiss');
  const later = await page(t, { prefs, shares: [lost('u-bo', 'Bo Park', 0, new Date(Date.now() + 1000).toISOString()), bo] });

  await later.open();
  assert.equal(later.rows().length, 1, 'the last time only, and news again after a Dismiss');
});

test('Read them opens the conversations, where the ended ones are', async(t) => {
  const p = await page(t, { shares: [shared('removed', { endedCount: 2 })] });
  let asked = 0;
  const count = () => asked++;

  window.addEventListener('dev:open-conversations', count);
  t.after(() => window.removeEventListener('dev:open-conversations', count));
  await p.open();
  await p.press('action');
  assert.equal(asked, 1);
});

const person = (userId, displayName, role, ...kinds) => ({ userId, displayName, role, stockRoles: kinds.map((kind) => ({ kind, bindingName: `${ userId }-${ kind }` })) });

test('somebody with one of Rancher\'s own roles is counted and pulses with the panel never opened, one item each', async(t) => {
  const p = await page(t, {
    stockMembers: [
      person('u-sam', 'Sam Lee', 'none', 'stock-readonly', 'stock-member'), person('u-ann', 'Ann Lee', 'none', 'stock-owner', 'stock-member'), person('u-kai', 'Kai Ito', 'none', 'stock-readonly'),
      person('u-bo', 'Bo Park', 'collaborator', 'stock-member'), person('u-lee', 'Lee Doe', 'viewer', 'stock-member', 'stock-owner'), person('u-max', 'Max Ray', 'viewer', 'stock-readonly'),
    ],
  });

  assert.deepEqual(p.shows(), ['6', 'attention', 'true']);
  await p.open();
  assert.ok(p.rows().every(([, action, whole]) => action === 'Open Members' && whole === 'true'), 'the whole of it: what the role gives comes last');
  assert.deepEqual(p.rows().map(([message]) => message), [
    'Sam Lee has Rancher\'s Member role on your workspaces: no Workbench access, but a shell in their pods.',
    'Ann Lee has Rancher\'s Owner role on your workspaces: no Workbench access, but full control of their pods.',
    'Kai Ito has Rancher\'s Read-only role on your workspaces: no Workbench access, but read access to their pods.',
    'Bo Park also has Rancher\'s Member role on your workspaces, which gives a shell in their pods.',
    'Lee Doe also has Rancher\'s Owner role on your workspaces, which gives full control of their pods.',
    'Max Ray also has Rancher\'s Read-only role on your workspaces, which gives read access to their pods.',
  ]);
});

test('it counts until Dismiss or until it is put right, pulses until the panel was open, and is new again in another role', async(t) => {
  const prefs = {};
  const p = await page(t, { prefs, stockMembers: [person('u-sam', 'Sam Lee', 'none', 'stock-readonly')] });

  await p.look();
  assert.deepEqual(p.shows(), ['1', 'attention', 'false'], 'seen, and still to do');
  p.heard['/members']({ members: [], stockMembers: [] });
  await p.settle();
  assert.deepEqual(p.shows(), ['', 'neutral', 'false'], 'the role is gone');

  const next = await page(t, { prefs, stockMembers: [person('u-sam', 'Sam Lee', 'none', 'stock-readonly')] });

  assert.deepEqual([next.shows(), next.said()], [['1', 'attention', 'false'], ''], 'seen before, so not said again as the page loads');
  await next.open();
  await next.press('dismiss');
  assert.deepEqual(next.shows(), ['', 'neutral', 'false']);
  next.heard['/members']({ members: [], stockMembers: [person('u-sam', 'Sam Lee', 'none', 'stock-owner')] });
  await next.settle();
  assert.equal(next.shows()[0], '1', 'they can do more now');
  assert.match(next.said(), /^New, needs you: Sam Lee has Rancher's Owner role/);
});

test('a hook that a release broke is news once: it pulses until the panel was open and counts until Dismiss, in every browser and release', async(t) => {
  const prefs = {};
  const p = await page(t, { prefs });

  await p.broke('my-work');
  assert.deepEqual(p.shows(), ['1', 'attention', 'true']);
  assert.match(p.said(), /^New, needs you: Your my-work page doesn't work with Workbench 0\.0\.1\. It uses a module that is gone, so the original is showing\./);
  await p.look();
  assert.deepEqual(p.shows(), ['1', 'attention', 'false'], 'seen, and still to do');
  const next = await page(t, { prefs, version: '0.0.2' });

  await next.broke('my-work');
  assert.deepEqual([next.shows(), next.said()], [['1', 'attention', 'false'], ''], 'another release: still there, and nothing new');
  await p.open();
  assert.deepEqual(p.rows().map(([, action, whole]) => [action, whole]), [['Fix with your agent', 'true']]);
  await p.press('dismiss');
  assert.deepEqual([p.rows()[0][0], p.shows()], ['Nothing new.', ['', 'neutral', 'false']]);

  const elsewhere = await page(t, { prefs });

  await elsewhere.broke('my-work');
  assert.deepEqual(elsewhere.shows(), ['', 'neutral', 'false'], 'dismissed there too');
  const later = await page(t, { prefs, version: '0.0.2' });

  await later.broke('my-work');
  assert.deepEqual([later.shows(), later.said()], [['', 'neutral', 'false'], ''], 'dismissed in every release after it');
  later.versions['my-work'] = 4;
  await later.broke('my-work');
  assert.deepEqual(later.shows(), ['1', 'attention', 'true'], 'changed, and broken again, is news');
});

test('whom the first agent acts as is read on an administrator\'s page only, at its start and later', async(t) => {
  for (const admin of [true, false]) {
    const p = await page(t, { admin });

    p.beats.forEach((beat) => beat());
    await p.settle();
    assert.equal(p.credential.reads, admin ? 2 : 0);
  }
});

test('three such hooks are one item, seen and dismissed for each of them', async(t) => {
  const prefs = {};
  const p = await page(t, { prefs });

  await p.broke('my-work', 'notes');
  assert.equal(p.shows()[0], '2');
  await p.look();
  await p.broke('my-work', 'notes', 'format');
  assert.deepEqual(p.shows(), ['1', 'attention', 'true'], 'one of the three is new');
  await p.look();
  assert.equal(p.shows()[2], 'false');
  await p.open();
  assert.deepEqual(p.rows(), [['3 of your hooks don\'t work with Workbench 0.0.1. The originals are showing.', 'Open Hooks', 'true']]);
  await p.press('dismiss');
  assert.equal(p.rows()[0][0], 'Nothing new.');

  // The page finds them one by one, so for a moment there are one, then two.
  const elsewhere = await page(t, { prefs });

  for (const found of [['my-work'], ['my-work', 'notes'], ['my-work', 'notes', 'format']]) {
    await elsewhere.broke(...found);
    assert.deepEqual([elsewhere.shows(), elsewhere.said()], [['', 'neutral', 'false'], ''], `${ found.length } found`);
  }
  await elsewhere.broke('my-work', 'notes', 'format', 'extra');
  assert.deepEqual(elsewhere.shows(), ['1', 'attention', 'true'], 'and another is news');
});
