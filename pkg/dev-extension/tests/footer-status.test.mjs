// The desktop footer's one status item (2026-12-20, reviews/footer-status-design.md): its four states and their words,
// the list's rows and their names, the token setup's grace, and DevSidebar drawing it while every chore it did before
// still runs with the list shut. The phone's drawer is untouched.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  Vue, compile, mount, flush, key, pointer, click, read, stub,
} from './sfc-mount-rig.mjs';
import {
  footerStatus, rancherStatus, browserStatus, setupStatus, tokenWaits, stuckSetups, nextStuckAt, unseenProblems, TOKEN_GRACE_MS, FOOTER_LEVELS,
} from '../footer-status.mjs';
import { machineNewKeyUnread } from '../machine-words.mjs';
import { roomSign } from '../room-words.mjs';

const GiB = 1024 ** 3;
const room = (health, tight = []) => ({
  health, tight, issues: [], summary: '', memoryFree: 8 * GiB, memoryTotal: 16 * GiB, diskFree: 40 * GiB, diskTotal: 80 * GiB,
});
const host = (extra = {}) => ({
  id: 'host', name: 'This Rancher', kind: 'host', phase: 'host', step: 3, url: 'https://rancher.example.test', room: room('ok'), ...extra,
});
const instance = (name, extra = {}) => ({
  id: `local/${ name }`, name, kind: 'instance', phase: 'ready', step: 3, url: `https://${ name }.example.test`, clusterId: `c-${ name }`, room: room('ok'), ...extra,
});
const health = (state, reason = '') => ({ services: [{ id: 'shared-browser', state, reason }] });

// ── The words ─────────────────────────────────────────────────────────────────────────────────────────────────────────

test('each Rancher\'s row and what the item says of it', () => {
  const at = (rancher, opts) => {
    const row = rancherStatus(rancher, opts);

    return [row.level, row.glyph, row.tone, row.word, row.says];
  };

  assert.deepEqual(at(instance('alpha')), ['up', 'dot', 'done', '', ''], 'a healthy row has no word: its soft green disc says it');
  assert.deepEqual(at(instance('alpha', { room: room('error', [{ what: 'disk', free: '1 GiB', health: 'error' }]) })),
    ['problem', 'dot', 'error', 'Nearly out of disk: 1 GiB free', 'alpha is nearly out of disk']);
  assert.deepEqual(at(instance('alpha', { room: room('error', [{ what: 'memory', free: '512 MiB', health: 'error' }, { what: 'disk', free: '3 GiB', health: 'warn' }]) })),
    ['problem', 'dot', 'error', 'Nearly out of memory: 512 MiB free', 'alpha is nearly out of memory'], 'the worst of the two');
  assert.deepEqual(at(instance('alpha', { room: room('error', [{ what: 'disk', free: '3 GiB', health: 'warn' }, { what: 'memory', free: '512 MiB', health: 'error' }]) })).slice(3),
    ['Nearly out of memory: 512 MiB free', 'alpha is nearly out of memory'], 'the one as bad as the room, wherever it is in the list');
  assert.deepEqual(at(instance('alpha', { room: room('warn', [{ what: 'disk', free: '3 GiB', health: 'warn' }]) })),
    ['low', 'dot', 'attention', 'Low on disk: 3 GiB free', 'alpha is low on disk']);
  assert.deepEqual(at(instance('alpha', { room: room('warn', [{ what: 'memory', free: '2 GiB', health: 'warn' }]) })).slice(3),
    ['Low on memory: 2 GiB free', 'alpha is low on memory']);
  assert.deepEqual(at(instance('alpha', { room: room('error') })).slice(3), ['Nearly out of room', 'alpha is nearly out of room'], 'a cluster cached before `tight` says how bad, until it is read');
  assert.deepEqual(at(instance('alpha', { phase: 'error', detail: 'Provisioning failed', room: null })), ['problem', 'dot', 'error', 'Failed', 'alpha failed']);
  assert.equal(rancherStatus(instance('alpha', { phase: 'error', detail: 'Provisioning failed', room: null })).detail, 'Provisioning failed', 'its detail under it');
  assert.deepEqual(at(instance('alpha', { room: null })), ['problem', 'dot', 'error', 'Not connected', 'alpha is not connected'], 'ready, and its cluster missing: not a spinner');
  assert.deepEqual(at(instance('alpha', { direct: true, room: null })), ['up', 'dot', 'done', '', ''], 'made directly on EC2: up, and never a cluster here');
  assert.deepEqual(at(instance('alpha', { room: null }), { clustersKnown: false }).slice(0, 3), ['unknown', 'dot', 'muted'], 'a list that never came proves nothing');
  assert.deepEqual(at(host({ room: null })).slice(0, 3), ['unknown', 'dot', 'muted'], 'nor of this Rancher');
  assert.deepEqual(at(instance('alpha', { phase: 'installing', step: 2, room: null })), ['working', 'spinner', 'waiting', 'Creating · 3 of 4', 'Creating alpha']);
  assert.deepEqual(at(instance('alpha', { phase: 'created', step: 0, room: null })).slice(3), ['Creating · 1 of 4', 'Creating alpha']);
  assert.deepEqual(at(instance('alpha', { phase: 'installing', step: 7, room: null })).slice(3), ['Creating · 4 of 4', 'Creating alpha'], 'never past the last step');
  assert.deepEqual(at(instance('alpha', { phase: 'removing', room: null })), ['working', 'spinner', 'waiting', 'Removing', 'Removing alpha']);
  assert.deepEqual(at(instance('alpha', { phase: 'removing' })).slice(0, 2), ['working', 'spinner'], 'removing wins over its room');
});

test('the shared browser\'s row, and a stuck setup\'s', () => {
  assert.equal(browserStatus(null), null);
  assert.equal(browserStatus(health('unknown')), null, 'nothing known yet');
  assert.deepEqual(['ready', 'starting', 'down'].map((state) => {
    const row = browserStatus(health(state, 'Missing X server'));

    return [row.level, row.tone, row.word, row.detail, row.says];
  }), [
    ['up', 'done', '', '', ''],
    ['working', 'waiting', 'Starting', '', 'Shared browser starting'],
    ['problem', 'error', 'Not answering', 'Missing X server', 'Shared browser not answering'],
  ]);
  const stuck = setupStatus({ name: 'lte-issue-7', title: 'Fix the tabs' });

  assert.deepEqual([stuck.level, stuck.tone, stuck.name, stuck.word, stuck.says, stuck.workspace], ['problem', 'error', 'Fix the tabs', 'Setup is stuck', 'Fix the tabs setup is stuck', 'lte-issue-7']);
});

test('the item is the first state that applies: a problem, then low on room, then work in progress, then All up', () => {
  assert.deepEqual(FOOTER_LEVELS, ['problem', 'low', 'working', 'up']);
  const said = (input) => {
    const status = footerStatus(input);

    return [status.state, status.glyph, status.tone, status.words];
  };
  const low = instance('beta', { room: room('warn', [{ what: 'disk', free: '3 GiB', health: 'warn' }]) });
  const out = instance('alpha', { room: room('error', [{ what: 'disk', free: '1 GiB', health: 'error' }]) });
  const making = instance('gamma', { phase: 'provisioning', step: 1, room: null });

  assert.deepEqual(said({ ranchers: [host(), instance('alpha')] }), ['up', 'dot', 'done', 'All up']);
  assert.deepEqual(said({ ranchers: [host(), making] }), ['working', 'spinner', 'waiting', 'Creating gamma']);
  assert.deepEqual(said({ ranchers: [host(), making, instance('delta', { phase: 'removing' })] }), ['working', 'spinner', 'waiting', '2 in progress']);
  assert.deepEqual(said({ ranchers: [host(), making], admin: true, health: health('starting') }).slice(3), ['2 in progress'], 'the shared browser starting is work too');
  assert.deepEqual(said({ ranchers: [host(), making, low] }), ['low', 'dot', 'attention', 'beta is low on disk']);
  assert.deepEqual(said({ ranchers: [host(), low, instance('delta', { room: room('warn', [{ what: 'memory', free: '1 GiB', health: 'warn' }]) })] }).slice(3), ['2 low on room']);
  assert.deepEqual(said({ ranchers: [host(), making, low, out] }), ['problem', 'dot', 'error', 'alpha is nearly out of disk']);
  assert.deepEqual(said({ ranchers: [host(), out], admin: true, health: health('down', 'gone') }).slice(3), ['2 problems']);
  assert.deepEqual(said({ ranchers: [host()], stuck: [{ name: 'lte-issue-7', title: 'Fix the tabs' }] }).slice(3), ['Fix the tabs setup is stuck']);
  assert.deepEqual(said({ ranchers: [host()], admin: true, health: health('down', 'gone') }).slice(3), ['Shared browser not answering']);
  assert.deepEqual(said({ ranchers: [host(), instance('alpha', { phase: 'error', room: null })] }).slice(3), ['alpha failed']);
  assert.deepEqual(said({ ranchers: [host(), instance('alpha', { room: null })] }).slice(3), ['alpha is not connected']);
  assert.equal(footerStatus({}), null, 'nothing known yet: no item, as before');
  assert.equal(footerStatus({ admin: true, health: health('unknown') }), null);
});

test('while Workbench is being set up nothing says that all is up, and its own browser is still coming', () => {
  const said = (input) => {
    const status = footerStatus({ settingUp: true, admin: true, ranchers: [host()], ...input });

    return [status.state, status.glyph, status.tone, status.words, status.problemKey];
  };
  const low = instance('beta', { room: room('warn', [{ what: 'disk', free: '3 GiB', health: 'warn' }]) });

  assert.deepEqual(said({}), ['working', 'spinner', 'waiting', 'Setting up', '']);
  assert.deepEqual(said({ health: health('down', 'Missing X server') }), ['working', 'spinner', 'waiting', 'Setting up', '']);
  assert.equal(footerStatus({ settingUp: true, admin: true, health: health('down') }).rows[0].word, 'Starting');
  assert.equal(said({ ranchers: [host(), low] })[3], 'Setting up');
  assert.equal(said({ ranchers: [host(), instance('alpha', { phase: 'error', room: null })] })[3], 'alpha failed', 'a real problem is still one');
});

test('the rows, in today\'s order, named with their words; who sees the shared browser; the problems\' key', () => {
  const status = footerStatus({
    admin:  true,
    health: health('down', 'Missing X server'),
    ranchers: [host(), instance('alpha', { room: room('warn', [{ what: 'disk', free: '3 GiB', health: 'warn' }]) }), instance('beta', { phase: 'error', detail: 'Provisioning failed', room: null })],
    stuck:  [{ name: 'lte-issue-7', title: 'Fix the tabs' }],
  });

  assert.deepEqual(status.rows.map((row) => [row.kind, row.label]), [
    ['browser', 'Shared browser, not answering, Missing X server'],
    ['rancher', 'This Rancher'],
    ['rancher', 'alpha, low on disk: 3 GiB free'],
    ['rancher', 'beta, failed, Provisioning failed'],
    ['setup', 'Fix the tabs, setup is stuck'],
  ]);
  assert.equal(status.group, 'Ranchers, machines and the shared browser');
  assert.equal(status.label, 'Ranchers, machines and the shared browser: 3 problems');
  assert.equal(status.problemKey, 'browser:down rancher:local/beta:failed setup:lte-issue-7:stuck');
  assert.equal(status.browser, true);

  const theirs = footerStatus({ admin: false, health: health('down'), ranchers: [host()] });

  assert.deepEqual(theirs.rows.map((row) => row.kind), ['rancher'], 'no shared browser for anyone but an administrator');
  assert.equal(theirs.label, 'Ranchers and machines: All up');
  assert.equal(theirs.browser, false);

  // Which problems, not how bad each is today: a disk's figure moving is no new problem; another kind of one is.
  const at = (free) => footerStatus({ ranchers: [instance('alpha', { room: room('error', [{ what: 'disk', free, health: 'error' }]) })] }).problemKey;

  assert.equal(at('1 GiB'), at('900 MiB'));
  assert.notEqual(at('1 GiB'), footerStatus({ ranchers: [instance('alpha', { room: null })] }).problemKey);
  assert.equal(unseenProblems('a:x b:y', 'a:x b:y'), false);
  assert.equal(unseenProblems('a:x', 'a:x b:y'), false, 'one gone is nothing new');
  assert.equal(unseenProblems('a:x b:y', 'a:x'), true);
  assert.equal(unseenProblems('', 'a:x'), false);
  assert.equal(unseenProblems('a:x', ''), true);
});

test('a setup waiting on a Rancher token is this page\'s chore for a minute, and stuck after it or once the hand-off failed', () => {
  assert.equal(TOKEN_GRACE_MS, 60_000);
  const setups = [
    { name: 'ws-a', title: 'First', state: 'waiting', needs: 'rancher-token' },
    { name: 'ws-b', title: '', state: 'waiting', needs: 'rancher-token' },
    { name: 'ws-c', title: 'Working', state: 'working', needs: '' },
    { name: 'ws-d', title: 'Other wait', state: 'waiting', needs: 'something-else' },
    { name: 'ws-e', title: 'Moved on', state: 'working', needs: 'rancher-token' },
  ];
  const first = tokenWaits({}, setups, 1000);

  assert.deepEqual(first, {
    'ws-a': {
      name: 'ws-a', title: 'First', since: 1000, failed: false,
    },
    'ws-b': {
      name: 'ws-b', title: 'ws-b', since: 1000, failed: false,
    },
  });
  const later = tokenWaits({ ...first, 'ws-b': { ...first['ws-b'], failed: true } }, setups.slice(0, 2), 30_000);

  assert.equal(later['ws-a'].since, 1000, 'since this page first saw it, not since the last frame');
  assert.equal(later['ws-b'].failed, true, 'a failure is kept');
  assert.deepEqual(Object.keys(tokenWaits(later, setups.slice(1, 2), 40_000)), ['ws-b'], 'a wait that ended is gone');
  assert.deepEqual(stuckSetups(later, 1000 + TOKEN_GRACE_MS - 1).map((w) => w.name), ['ws-b'], 'the failed one at once');
  assert.deepEqual(stuckSetups(later, 1000 + TOKEN_GRACE_MS).map((w) => w.name), ['ws-a', 'ws-b'], 'the other after its minute');
  assert.equal(nextStuckAt(later), 1000 + TOKEN_GRACE_MS);
  assert.equal(nextStuckAt({ 'ws-b': { ...later['ws-b'], since: 0 }, 'ws-a': later['ws-a'] }), 1000 + TOKEN_GRACE_MS, 'the failed one is not waited for');
  assert.equal(nextStuckAt({ 'ws-b': { ...later['ws-b'], since: 0 } }), null, 'nor alone');
  assert.equal(nextStuckAt({ 'ws-a': later['ws-a'], 'ws-f': { ...later['ws-a'], name: 'ws-f', since: 5000 } }), 1000 + TOKEN_GRACE_MS, 'the soonest');
  assert.equal(nextStuckAt({}), null);
});

test('the room\'s shortfall, structured, from the same thresholds as its issues (api.ts roomHealth)', async() => {
  const api = read('api.ts');
  const body = api.slice(api.indexOf('const LOW = {'), api.indexOf('\n}\n', api.indexOf('export function readableBytes(')) + 3);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'footer-room-'));
  const file = path.join(dir, 'room.ts');

  fs.writeFileSync(file, `${ body }\nexport { roomHealth };\n`);
  try {
    const { roomHealth } = await import(pathToFileURL(file).href);
    const of = (memoryFree, diskFree) => roomHealth({
      memoryFree, memoryTotal: 64 * GiB, diskFree, diskTotal: 200 * GiB,
    });

    assert.deepEqual(of(32 * GiB, 100 * GiB), { health: 'ok', issues: [], tight: [] });
    assert.deepEqual(of(32 * GiB, 15 * GiB).tight, [{ what: 'disk', free: '15 GiB', health: 'warn' }]);
    assert.deepEqual(of(2 * GiB, 15 * GiB).tight, [{ what: 'memory', free: '2.0 GiB', health: 'error' }, { what: 'disk', free: '15 GiB', health: 'warn' }], 'worst first, as the issues');
    assert.deepEqual(of(2 * GiB, 15 * GiB).issues, ['memory: 2.0 GiB free', 'low on disk: 15 GiB free']);
    assert.deepEqual(of(32 * GiB, 2 * GiB).tight, [{ what: 'disk', free: '2.0 GiB', health: 'error' }]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── DevSidebar, compiled and mounted ──────────────────────────────────────────────────────────────────────────────────

const { placeMenu } = await import('../menu-place.mjs');
const { openLayer, depthOf } = await import('../components/layers.ts');
const focus = await import('../components/focus.ts');
const { aimAt, hoverOpen } = await import('../components/hover-open.ts');
const footerModule = await import('../footer-status.mjs');

const UiPopover = compile('components/DevPopover.vue', {
  placeMenu, depthOf, openLayer, hoverOpen, aimAt, ...focus,
});
const ui = (names, tag = 'div') => Object.fromEntries(names.map((n) => [n, stub(n, { tag })]));
const HoverCard = compile('components/HoverCard.vue', {
  ...ui(['Box', 'Row', 'Stack', 'UiIcon', 'UiLink', 'UiText']), UiPopover, NarrowMixin: { data: () => ({ narrow: false }) },
});

mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });

/**
 * MachineCard as DevSidebar draws it: its row (the trigger slot), what it was handed, and a button per event it can send,
 * so a test presses the card's fixes as the card would send them (the card's own tests are tests/machines-b2-ui).
 */
const machineCard = {
  name:         'MachineCard',
  inheritAttrs: false,
  props:        ['machine', 'mode', 'working', 'said'],
  emits:        ['act', 'changed', 'chose', 'close'],
  render() {
    return Vue.h('div', {
      'data-stub': 'MachineCard', 'data-mode': this.mode || 'card', 'data-machine': this.machine?.id, 'data-working': this.working || '', 'data-said': this.said?.text || '', 'data-said-tone': this.said?.tone || '',
    }, [
      ...(this.$slots.trigger?.({ attrs: {} }) || []),
      ...['finish', 'password', 'compare', 'trust', 'use-key', 'open-folder', 'remove'].map((id) => Vue.h('button', { 'data-act': id, onClick: () => this.$emit('act', id) })),
      Vue.h('button', { 'data-act': 'remove-workspace', onClick: () => this.$emit('act', 'remove-workspace', { name: 'app' }) }),
      Vue.h('button', { 'data-changed': '', onClick: () => this.$emit('changed') }),
      Vue.h('button', { 'data-close': '', onClick: () => this.$emit('close') }),
    ]);
  },
};

/** RemoveMachine's questions, answered yes at once and recorded: `useKey` answers its result line. */
function removeMachine(calls) {
  return {
    name:    'RemoveMachine',
    emits:   ['changed'],
    methods: {
      async removeMachine(machine) {
        calls.asked.push(['remove', machine.id]);

        return true;
      },
      async removeWorkspace(workspace, machine) {
        calls.asked.push(['remove-workspace', workspace.name, machine.id]);

        return true;
      },
      async trust(machine) {
        calls.asked.push(['trust', machine.id]);
        if (calls.trustFails) {
          throw new Error(calls.trustFails);
        }

        return true;
      },
      async useKey(machine) {
        calls.asked.push(['use-key', machine.id]);
        await calls.useKeyGate;
        if (calls.useKeyFails) {
          throw new Error('The agent pod did not answer.');
        }

        return { tone: 'done', text: `${ machine.name } now signs in with a key.` };
      },
    },
    render: () => Vue.h('div', { 'data-stub': 'RemoveMachine' }),
  };
}

/** DevSidebar with everything it imports recorded: its chores, its reads, and the footer's item. */
function sidebar({
  mode = 'footer', admin = true, ranchers = [host(), instance('alpha')], clusters = [{ id: 'local' }, { id: 'c-alpha' }], handFails = false, component = null, narrow = false, capacity = null, settingUp = Vue.ref(false),
} = {}) {
  const calls = {
    watched: {}, sweeps: [], picker: 0, setups: null, handed: [], reads: [], stops: [], due: 0, nudged: [], asked: [], useKeyFails: false,
  };
  const deps = {
    ...footerModule,
    footerStatus: (now) => {
      calls.settingUp = now.settingUp;

      return footerModule.footerStatus(now);
    },
    settingUpNow: () => settingUp.value,
    nextStuckAt:  (waits) => {
      calls.due++;

      return footerModule.nextStuckAt(waits);
    },
    defineAsyncComponent: Vue.defineAsyncComponent,
    everyWhileShown:      (fn, ms) => {
      calls.sweeps.push({ fn, ms });

      return () => calls.stops.push('sweep');
    },
    formatElapsedMinutes:    () => '1m',
    listAllWorkspaces:       async() => {
      calls.reads.push('workspaces');

      return [];
    },
    takeRegistrar:           () => null,
    listClusters:            async() => {
      calls.reads.push('clusters');

      return clusters.map((c) => ({ health: 'ok', issues: [], ...c }));
    },
    readableBytes:           (n) => `${ n } B`,
    refreshWorkspaceApis:    async() => {},
    runHousekeepingFallback: async() => {},
    reconcileUnrendered:     async() => {},
    releaseTerminating:      async() => {},
    ensureDefaultApp:        async() => {},
    RANCHER_SHARE_APP:       'rancher-share',
    LABEL_CLUSTER:           'cluster',
    APP_INSTANCE:            'appinstance',
    DEV_PRODUCT:             'dev',
    BLANK_CLUSTER:           '_',
    TOOLS_ROUTE:             'dev-tools',
    readPrefs:               async() => ({ defaultRancher: '' }),
    listRanchers:            async() => {
      calls.reads.push('ranchers');

      return ranchers;
    },
    setDefaultRancher:     async() => {},
    deleteRancherInstance: async() => {},
    ensureRancherHosts:    async() => {},
    RANCHER_STEPS:         ['cluster asked for', 'node provisioning', 'Rancher installing', 'up'],
    watchSetups:           (cb) => {
      calls.setups = cb;

      return () => calls.stops.push('setups');
    },
    handRancherToken: async(name) => {
      calls.handed.push(name);
      if (handFails) {
        throw new Error('refused');
      }

      return false;
    },
    whenAdminKnown:        async() => admin,
    workspaceStatuses:     async() => {},
    ensureCertControllers: async() => {},
    DevDestinations:       stub('DevDestinations'),
    UsageMeters:           stub('UsageMeters'),
    DevDialog:             stub('DevDialog'),
    HoverCard,
    RancherAccess:           stub('RancherAccess'),
    RancherPicker: {
      name: 'RancherPicker',
      mounted() {
        calls.picker++;
      },
      render: () => Vue.h('div', { 'data-stub': 'RancherPicker' }),
    },
    NarrowMixin:        { data: () => ({ narrow }) },
    ...ui(['Box', 'Divider', 'Spacer', 'Stack', 'UiBanner', 'UiProgressBar', 'UiSpinner']),
    ...ui(['UiDot', 'UiText', 'UiLink'], 'span'),
    UiIconButton: stub('UiIconButton', { tag: 'button' }),
    UiNavItem:    stub('UiNavItem', { tag: 'button', slots: ['glyph', 'name', 'detail', 'trail'] }),
    UiPopover,
    watch:        (p, cb, opts) => {
      calls.watched[p] = { cb, every: opts?.every };

      return () => calls.stops.push(p);
    },
    WorkspaceModalStub: stub('WorkspaceModal'),
    // The machines (designs/machines): read on their own path, each row its card, the fixes drawn outside the list.
    machinesIn:         (doc) => (Array.isArray(doc?.machines) ? doc.machines : []),
    machineNewKeyUnread,
    RoomSign:           stub('RoomSign'),
    room:               { capacity, state: capacity ? 'read' : 'none' },
    roomSign,
    watchRoom:          () => () => calls.stops.push('room'),
    nudge:              (p, opts) => calls.nudged.push([p, opts]),
    MachineCard:        machineCard,
    RemoveMachine:      removeMachine(calls),
    // Add a machine, saying which machine it was opened for: none, or the one Finish adding names.
    AddMachineSheetStub: {
      name: 'AddMachineSheet', props: ['machine'], emits: ['connected', 'create', 'close', 'changed'], render() {
        return Vue.h('div', { 'data-stub': 'AddMachineSheet', 'data-machine': this.machine?.id ?? 'none', onDblclick: () => this.$emit('connected'), onClick: () => this.$emit('create', { id: 'made000001', name: 'made' }) });
      },
    },
    OpenFolderSheetStub: {
      name: 'OpenFolderSheet', props: ['machine', 'machines'], emits: ['close', 'changed'], render() {
        return Vue.h('div', { 'data-stub': 'OpenFolderSheet', 'data-machine': this.machine.id, 'data-machines': String(this.machines.length), onClick: () => this.$emit('close') });
      },
    },
    UiIcon:             stub('UiIcon', { tag: 'span' }),
  };
  const source = read('components/DevSidebar.vue')
    .replace("defineAsyncComponent(() => import('./WorkspaceModal.vue'))", 'WorkspaceModalStub')
    .replace("defineAsyncComponent(() => import('./machines/AddMachineSheet.vue'))", 'AddMachineSheetStub')
    .replace("defineAsyncComponent(() => import('./machines/OpenFolderSheet.vue'))", 'OpenFolderSheetStub');

  // What the last page load drew, which the column draws before its first read (the module reads it as it loads).
  localStorage.setItem('dev-extension.nav', JSON.stringify({
    ranchers, clusters: clusters.map((c) => ({ health: 'ok', issues: [], ...c })),
  }));
  // `component`: the same module again, as a second mount in one page load is (its seen problems are the module's).
  const Sidebar = component?.Sidebar || compile('components/DevSidebar.vue', deps, source);

  if (component) {
    Object.assign(component.calls, calls);
  }
  const shown = mount(() => Vue.h(Sidebar, { mode }));

  return {
    ...shown, calls: component?.calls || calls, Sidebar, item: () => document.querySelector('[data-testid="dev-footer-status"]'),
  };
}

const listPanel = () => document.querySelector('[data-testid="dev-footer-status-list"]');

test('every chore runs with the list shut: the picker, the setups watch and its token, /registrar and the minute\'s sweep', async(t) => {
  for (const mode of ['footer', 'drawer']) {
    const side = sidebar({ mode });

    t.after(() => side.unmount());
    await flush();
    assert.equal(listPanel(), null, `${ mode }: the list is shut`);
    assert.equal(side.calls.picker, 1, `${ mode }: RancherPicker is mounted`);
    assert.equal(side.calls.watched['/registrar']?.every, 5000, `${ mode }: the registrar is watched`);
    assert.equal(typeof side.calls.setups, 'function', `${ mode }: the setups are watched`);
    side.calls.setups([{ name: 'ws-a', title: 'First', state: 'waiting', needs: 'rancher-token' }]);
    assert.deepEqual(side.calls.handed, ['ws-a'], `${ mode }: and a waiting setup is handed its token`);
    assert.deepEqual(side.calls.sweeps.map((s) => s.ms), [60_000], `${ mode }: the sweep, every minute while the tab is seen`);
    side.calls.reads.length = 0;
    await side.calls.sweeps[0].fn();
    assert.deepEqual([...side.calls.reads].sort(), ['clusters', 'ranchers', 'workspaces'], `${ mode }: which reads everything`);
    assert.ok(side.item(), `${ mode }: its item is drawn`);
    assert.equal(side.calls.watched['/system/health']?.every, 30_000, `${ mode }: and, for an administrator, the health its browser row reads is watched`);
    if (mode === 'drawer') {
      const meters = side.host.querySelector('[data-stub="UsageMeters"]');

      assert.ok(side.item().compareDocumentPosition(meters) & window.Node.DOCUMENT_POSITION_FOLLOWING, 'over the meters');
    }
    const due = side.calls.due;

    side.unmount();
    assert.ok(side.calls.stops.includes('/registrar') && side.calls.stops.includes('setups') && side.calls.stops.includes('sweep'), `${ mode }: and stops each on unmount`);
    assert.ok(side.calls.stops.includes('/system/health'), `${ mode }: the health watch too`);
    mock.timers.tick(TOKEN_GRACE_MS);
    assert.equal(side.calls.due, due, `${ mode }: and the stuck clock is not left running`);
  }
});

test('the item: its words and name, the list on hover with each row, and the shared browser only for an administrator', async(t) => {
  // The room is the cluster's, joined to its Rancher by the column (rancherRows), `tight` and all.
  const side = sidebar({ clusters: [{ id: 'local' }, { id: 'c-alpha', health: 'warn', tight: [{ what: 'disk', free: '3 GiB', health: 'warn' }] }] });

  t.after(() => side.unmount());
  await flush();
  side.calls.watched['/system/health'].cb(health('ready'));
  await flush();
  const item = side.item();

  assert.equal(item.getAttribute('aria-label'), 'Ranchers, machines and the shared browser: alpha is low on disk');
  assert.equal(item.getAttribute('data-state'), 'low');
  assert.equal(item.getAttribute('name-max'), '240px', 'cut short at 240px, the words whole in its name');
  assert.equal(item.getAttribute('aria-expanded'), 'false');
  assert.match(item.textContent, /alpha is low on disk/);
  assert.equal(item.querySelector('[data-stub="UiDot"]').getAttribute('tone'), 'attention', 'the input token');
  // Above the item, as asked, though here there is room under it too.
  item.getBoundingClientRect = () => ({
    top: 300, bottom: 332, left: 700, right: 940, width: 240, height: 32,
  });
  assert.equal(item.querySelector('[data-stub="UiText"]').getAttribute('tone'), 'attention', 'the words in the disc\'s token');
  pointer(item, 'pointerenter');
  mock.timers.tick(300);
  await flush();
  const list = listPanel();

  assert.ok(list, 'open on hover');
  assert.ok(parseFloat(list.style.top) < 300, `above the item (${ list.style.top })`);
  assert.equal(list.getAttribute('role'), 'group');
  assert.equal(list.getAttribute('aria-label'), 'Ranchers, machines and the shared browser', 'the group has the item\'s name');
  assert.deepEqual([...list.querySelectorAll('[aria-label]')].filter((el) => el.matches('button, [data-testid="dev-footer-row-browser"]')).map((el) => el.getAttribute('aria-label')),
    ['Shared browser', 'This Rancher', 'alpha, low on disk: 3 GiB free', 'Add a machine'], 'and Add a machine last, with no machines yet (R2)');
  assert.equal(list.querySelectorAll('[data-stub="Divider"]').length, 2, 'a rule after the shared browser, and one before the machines');
  assert.equal(list.querySelector('[data-testid="dev-footer-row-browser"]').getAttribute('to') !== null, true, 'the shared browser goes to Tools');
  click(list.querySelector('[data-testid="dev-footer-row-browser"]'));
  await flush();
  assert.equal(listPanel(), null, 'and going there puts the list away');
  side.unmount();

  const alone = sidebar({ ranchers: [], clusters: [{ id: 'local' }] });

  t.after(() => alone.unmount());
  await flush();
  alone.calls.watched['/system/health'].cb(health('ready'));
  await flush();
  click(alone.item());
  await flush();
  assert.ok(listPanel());
  assert.equal(listPanel().querySelectorAll('[data-stub="Divider"]').length, 1, 'no rule of its own under the shared browser with only the machines after it: theirs');
  alone.unmount();

  const theirs = sidebar({ admin: false });

  t.after(() => theirs.unmount());
  await flush();
  assert.equal(theirs.item().getAttribute('aria-label'), 'Ranchers and machines: All up');
  assert.equal(theirs.calls.watched['/system/health'], undefined, 'no administrator\'s read for anyone else');
});

test('a busy or full Rancher says so beside This Rancher in the list, and the item still says All up', async(t) => {
  const row = async(options) => {
    const side = sidebar(options);

    t.after(() => side.unmount());
    await flush();
    assert.ok(options.item.test(side.item().textContent), side.item().textContent);
    click(side.item());
    await flush();
    const el = listPanel().querySelector('[data-rancher="host"]');
    const said = [el.getAttribute('aria-label'), el.querySelector('[data-stub="UiDot"]').getAttribute('tone'), el.querySelector('[data-stub="UiText"]')?.textContent.trim() || ''];

    side.unmount();
    assert.ok(side.calls.stops.includes('room'), 'the reading let go of');

    return said;
  };
  const up = /All up/;

  assert.deepEqual(await row({ capacity: { level: 'busy' }, item: up }), ['This Rancher, busy', 'attention', 'Busy']);
  assert.deepEqual(await row({ capacity: { level: 'full' }, item: up }), ['This Rancher, full', 'error', 'Full']);
  assert.deepEqual(await row({ capacity: { level: 'ok' }, item: up }), ['This Rancher', 'done', '']);
  assert.deepEqual(await row({ item: up }), ['This Rancher', 'done', ''], 'an older dev-api, or a reading that failed');
  assert.deepEqual(await row({
    capacity: { level: 'busy' }, item: /low on disk/, clusters: [{ id: 'local', health: 'warn', tight: [{ what: 'disk', free: '3 GiB', health: 'warn' }] }, { id: 'c-alpha' }],
  }), ['This Rancher, low on disk: 3 GiB free', 'attention', 'Low on disk: 3 GiB free'], 'what it is short of says more');
});

test('the item is told that Workbench is being set up, and when it is done, as the setup rows are (R22)', async(t) => {
  const settingUp = Vue.ref(true);
  const side = sidebar({ settingUp });

  t.after(() => side.unmount());
  await flush();
  assert.equal(side.calls.settingUp, true);
  settingUp.value = false;
  await flush();
  assert.equal(side.calls.settingUp, false);
});

test('a problem pulses UiDot\'s own pulse until the list is opened, and the live region says it once', async(t) => {
  const side = sidebar();

  t.after(() => side.unmount());
  await flush();
  const dot = () => side.item().querySelector('[data-stub="UiDot"]');
  const said = () => side.host.querySelector('[data-testid="dev-footer-status-said"]').textContent.trim();

  const region = side.host.querySelector('[data-testid="dev-footer-status-said"]');

  assert.equal(region.getAttribute('role'), 'status', 'a polite live region');
  assert.ok(region.hasAttribute('sr-only'), 'heard, not seen');
  assert.equal(dot().getAttribute('pulse'), 'false', 'All up is steady');
  assert.equal(side.item().hasAttribute('pulse'), false, 'never the row\'s own pulse');
  side.calls.watched['/system/health'].cb(health('down', 'Missing X server'));
  await flush();
  assert.equal(side.item().getAttribute('data-state'), 'problem');
  assert.equal(dot().getAttribute('tone'), 'error');
  assert.equal(dot().getAttribute('pulse'), 'true', 'pulsing');
  assert.equal(said(), 'Shared browser not answering', 'said once');
  side.calls.watched['/system/health'].cb(health('down', 'Missing X server'));
  await flush();
  assert.equal(said(), 'Shared browser not answering', 'the same read says nothing new');

  click(side.item());
  await flush();
  assert.ok(listPanel());
  assert.equal(dot().getAttribute('pulse'), 'false', 'seen');
  // A problem that appears while the list is open is seen as it appears: a setup whose minute ran out.
  side.calls.setups([{ name: 'ws-z', title: 'Zed', state: 'waiting', needs: 'rancher-token' }]);
  mock.timers.tick(TOKEN_GRACE_MS);
  await flush();
  assert.match(side.item().getAttribute('aria-label'), /2 problems/);
  assert.equal(dot().getAttribute('pulse'), 'false', 'seen as it came');
  key(document.activeElement || document.body, 'Escape');
  await flush();
  assert.equal(dot().getAttribute('pulse'), 'false', 'and stays seen once the list is shut');

  // A second problem is said; one of two going is not; the same words again, after they went, are said again.
  side.calls.watched['/system/health'].cb(health('ready'));
  await flush();
  side.unmount();
  const two = sidebar({ ranchers: [host(), instance('alpha', { clusterId: 'c-gone' })] });

  t.after(() => two.unmount());
  await flush();
  const said2 = () => two.host.querySelector('[data-testid="dev-footer-status-said"]').textContent.trim();

  assert.equal(said2(), '', 'what was already wrong at load is not said over the page');
  two.calls.watched['/system/health'].cb(health('down', 'gone'));
  await flush();
  assert.equal(said2(), '2 problems');
  two.calls.watched['/system/health'].cb(health('ready'));
  await flush();
  assert.equal(said2(), '2 problems', 'a problem going says nothing');
  const changes = [];
  const seen = new window.MutationObserver((records) => changes.push(...records));

  seen.observe(two.host.querySelector('[data-testid="dev-footer-status-said"]'), { childList: true, characterData: true, subtree: true });
  two.calls.watched['/system/health'].cb(health('down', 'gone'));
  await flush();
  seen.disconnect();
  assert.equal(said2(), '2 problems');
  assert.ok(changes.length > 0, 'the same words, said again: emptied and filled, so a screen reader hears them');
});

test('the problems the list was opened on stay seen across a second mount in the page load', async(t) => {
  const first = sidebar({ ranchers: [host(), instance('alpha', { clusterId: 'c-gone' })] });

  t.after(() => first.unmount());
  await flush();
  const dot = () => document.querySelector('[data-testid="dev-footer-status"] [data-stub="UiDot"]');

  assert.equal(dot().getAttribute('pulse'), 'true');
  click(first.item());
  await flush();
  first.unmount();
  const again = sidebar({ ranchers: [host(), instance('alpha', { clusterId: 'c-gone' })], component: first });

  t.after(() => again.unmount());
  await flush();
  assert.equal(dot().getAttribute('pulse'), 'false', 'the module keeps what was seen');
});

test('a Rancher that is up with its cluster missing is not connected only when the cluster list was read', async(t) => {
  const side = sidebar({ ranchers: [host(), instance('alpha', { clusterId: 'c-gone' }), instance('gamma', { phase: 'provisioning', step: 1, url: '' })], clusters: [] });

  t.after(() => side.unmount());
  await flush();
  assert.equal(side.item().getAttribute('data-state'), 'working', 'nothing read is nothing proven');
  click(side.item());
  await flush();
  const labels = [...listPanel().querySelectorAll('button[aria-label]')].map((el) => el.getAttribute('aria-label'));

  assert.ok(labels.includes('gamma, creating · 2 of 4'), 'of the four steps');
});

test('a spinner is in the color of its words: the item\'s, a Rancher\'s and a machine\'s', async(t) => {
  const side = sidebar({ ranchers: [host(), instance('gamma', { phase: 'provisioning', step: 1, url: '', room: null })] });

  t.after(() => side.unmount());
  await flush();
  side.calls.watched['/me/machines'].cb({ machines: [machineOf('lab', { state: 'connecting' })] });
  await flush();
  click(side.item());
  await flush();
  const list = listPanel();
  const spun = [side.item(), list.querySelector('[data-rancher="local/gamma"]'), list.querySelector('[data-stub="MachineCard"] [data-machine]')];

  assert.deepEqual(spun.map((row) => row.querySelector('[data-stub="UiSpinner"]').getAttribute('tone')), ['waiting', 'waiting', 'waiting']);
  assert.deepEqual(spun.map((row) => row.querySelector('[data-stub="UiText"]').getAttribute('tone')), ['waiting', 'waiting', 'waiting']);
});

test('UiNavItem caps its name\'s width when asked, and only then', async(t) => {
  const NavItem = compile('ui/base/UiNavItem.vue', {});
  const shown = mount(() => [
    Vue.h(NavItem, { nameMax: '240px', id: 'capped' }, { name: () => 'A long name' }),
    Vue.h(NavItem, { id: 'free' }, { name: () => 'Another' }),
  ]);

  t.after(() => shown.unmount());
  assert.equal(document.querySelector('#capped .ui-nav-item__name').style.maxWidth, '240px');
  assert.equal(document.querySelector('#free .ui-nav-item__name').getAttribute('style'), null);
});

test('a token setup is stuck after a minute, or at once when this page\'s hand-off failed; its row opens the workspace', async(t) => {
  const side = sidebar();

  t.after(() => side.unmount());
  await flush();
  side.calls.setups([{ name: 'ws-a', title: 'Fix the tabs', state: 'waiting', needs: 'rancher-token' }]);
  await flush();
  mock.timers.tick(TOKEN_GRACE_MS - 1);
  await flush();
  assert.equal(side.item().getAttribute('data-state'), 'up', 'the page\'s own chore for a minute: nothing said');
  mock.timers.tick(1);
  await flush();
  assert.equal(side.item().getAttribute('aria-label'), 'Ranchers, machines and the shared browser: Fix the tabs setup is stuck');
  click(side.item());
  await flush();
  const row = listPanel().querySelector('[data-setup="ws-a"]');

  assert.equal(row.getAttribute('aria-label'), 'Fix the tabs, setup is stuck');
  click(row);
  await flush();
  assert.equal(listPanel(), null, 'the list goes');
  const modal = side.host.querySelector('[data-stub="WorkspaceModal"]');

  assert.ok(modal, 'the workspace in its large dialog');
  assert.equal(modal.getAttribute('name'), 'ws-a');
  assert.equal(modal.getAttribute('title'), 'Fix the tabs');
  side.unmount();

  const failing = sidebar({ handFails: true });

  t.after(() => failing.unmount());
  await flush();
  failing.calls.setups([{ name: 'ws-b', title: 'Other', state: 'waiting', needs: 'rancher-token' }]);
  await flush();
  assert.equal(failing.item().getAttribute('data-state'), 'problem', 'a failed hand-off is stuck now');
  failing.unmount();

  const ended = sidebar({ handFails: true });

  t.after(() => ended.unmount());
  await flush();
  // The wait ends before its hand-off answers: the failure is of nothing still waiting.
  ended.calls.setups([{ name: 'ws-c', title: 'Gone', state: 'waiting', needs: 'rancher-token' }]);
  ended.calls.setups([]);
  await flush();
  assert.equal(ended.item().getAttribute('data-state'), 'up', 'no stuck row for a setup that moved on');
});

test('a Rancher row opens its card to the list\'s left, with its actions reachable by keyboard', async(t) => {
  const side = sidebar();

  t.after(() => side.unmount());
  await flush();
  side.calls.watched['/system/health'].cb(health('ready'));
  await flush();
  side.item().focus();
  click(side.item(), 0);
  await flush();
  const row = listPanel().querySelector('[data-rancher="local/alpha"]');

  assert.equal(document.activeElement.getAttribute('data-testid'), 'dev-footer-row-browser', 'Enter moved into the rows');
  row.focus();
  mock.timers.tick(1000);
  await flush();
  assert.equal(document.querySelector('.dev-popover[role="dialog"]'), null, 'arrowing onto a row opens no card: the arrow toward it does');
  // Where the row is, so where the card goes can be told: to its left, 4px off it.
  row.getBoundingClientRect = () => ({
    top: 400, bottom: 432, left: 500, right: 700, width: 200, height: 32,
  });
  key(row, 'ArrowLeft');
  await flush();
  const card = document.querySelector('.dev-popover[role="dialog"]');

  assert.ok(card, 'its card');
  assert.equal(card.style.left, '496px', 'to the list\'s left, though the right has room');
  assert.equal(card.style.top, '400px', 'top-aligned with its row');
  assert.equal(card.getAttribute('aria-label'), 'alpha');
  assert.equal(document.activeElement.getAttribute('data-testid'), 'dev-rancher-copy', 'on its first action');
  key(document.activeElement, 'ArrowDown');
  assert.equal(document.activeElement.getAttribute('data-testid'), 'dev-rancher-delete', 'and the next');
  assert.ok(card.querySelector('[data-stub="RancherAccess"]'), 'with its access');
  key(document.activeElement, 'ArrowRight');
  await flush();
  assert.equal(document.activeElement, row, 'back to its row');
});

test('a Rancher made directly on EC2 has no Delete, which could only fail: nothing here holds it', async(t) => {
  const side = sidebar({ ranchers: [host(), instance('alpha', { direct: true, clusterId: '' })] });

  t.after(() => side.unmount());
  await flush();
  side.item().focus();
  click(side.item(), 0);
  await flush();
  const row = listPanel().querySelector('[data-rancher="local/alpha"]');

  row.focus();
  key(row, 'ArrowLeft');
  await flush();
  const card = document.querySelector('.dev-popover[role="dialog"]');

  assert.ok(card.querySelector('[data-testid="dev-rancher-copy"]'), 'its address still copies');
  assert.equal(card.querySelector('[data-testid="dev-rancher-delete"]'), null);
});

test('the shell: one footer item drawn by the sidebar, and the phone\'s drawer as it was', () => {
  const shell = read('pages/DevShell.vue');

  assert.match(shell, /v-if="!narrow && !blockingSetup"\n\s+#footer\n\s+>\n\s+<UsageMeters layout="footer" \/>\n\s+<RoomSign bar \/>\n\s+<Spacer \/>\n\s+<!--[\s\S]*?-->\n\s+<DevSidebar mode="footer" \/>\n\s+<\/template>/);
  assert.doesNotMatch(shell, /SharedBrowserStatus/);
  assert.ok(!fs.existsSync(path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'components', 'SharedBrowserStatus.vue')));
  assert.match(shell, /<template\n\s+v-if="narrow"\n\s+#nav\n\s+>\n\s+<DevSidebar\n\s+mode="drawer"/);
  assert.doesNotMatch(read('components/DevSidebar.vue'), /dev-footer-ranchers|showRancher|icon-longhorn/, 'the row of Ranchers is gone');
});

// ── The machines (designs/machines/screens-s1.md, section 2) ─────────────────────────────────────────────────────

const machineOf = (name, extra = {}) => ({
  id: `${ name }000000`.slice(0, 10), name, host: `${ name }.lan`, port: 22, user: 'dev', signIn: 'key', publicKey: `ssh-ed25519 AAAA workbench-${ name }`, pinned: null, state: 'connected', detail: {}, tools: {}, made: '', workspaces: [], ...extra,
});

test('a phone\'s drawer opens the same list as a sheet, on a press', async(t) => {
  const side = sidebar({ mode: 'drawer', narrow: true });

  t.after(() => side.unmount());
  await flush();
  side.calls.watched['/me/machines'].cb({ machines: [machineOf('home')] });
  await flush();
  pointer(side.item(), 'pointerenter');
  mock.timers.tick(1000);
  await flush();
  assert.equal(listPanel(), null);
  click(side.item());
  await flush();
  assert.ok(listPanel().className.includes('dev-popover--sheet'));
  assert.ok(listPanel().querySelector('[data-stub="MachineCard"][data-machine="home000000"]'));
  assert.ok(listPanel().querySelector('[data-testid="dev-footer-add-machine"]'));
});

test('the footer reads the person\'s machines on their own topic, every 15 s with no socket', async(t) => {
  const side = sidebar();

  t.after(() => side.unmount());
  await flush();
  assert.equal(side.calls.watched['/me/machines']?.every, 15_000);
  side.unmount();
  assert.ok(side.calls.stops.includes('/me/machines'), 'and stops when it goes');
});

test('each machine is a row after a rule under the Ranchers, its card off it, in the item\'s words, and Add a machine last', async(t) => {
  const side = sidebar({ admin: false });

  t.after(() => side.unmount());
  await flush();
  side.calls.watched['/me/machines'].cb({
    machines: [machineOf('home'), machineOf('lab', { state: 'connecting' }), machineOf('box', { state: 'unreachable', detail: { why: 'timeout' } })],
  });
  await flush();
  assert.equal(side.item().getAttribute('aria-label'), 'Ranchers and machines: box is not answering', 'a low machine is the item\'s words');
  assert.equal(side.host.querySelector('[data-stub="Box"]').getAttribute('aria-label'), 'Ranchers and machines', 'the footer is named for both');
  click(side.item());
  await flush();
  const list = listPanel();
  const cards = [...list.querySelectorAll('[data-stub="MachineCard"]')];

  assert.deepEqual(cards.map((c) => c.dataset.machine), ['home000000', 'lab000000', 'box000000'], 'in the order they were added');
  assert.deepEqual(cards.map((c) => c.dataset.mode), ['card', 'card', 'card']);
  const rows = cards.map((c) => c.querySelector('[data-machine]'));

  assert.deepEqual(rows.map((r) => [r.getAttribute('aria-label'), r.dataset.state]), [['home', 'up'], ['lab, connecting', 'working'], ['box, not answering, timed out', 'low']]);
  for (const r of rows) {
    assert.equal(list.querySelectorAll(`[aria-label="${ r.getAttribute('aria-label') }"]`).length, 1, 'a machine is its card\'s row only, not a Rancher\'s too');
  }
  assert.ok(rows[1].querySelector('[data-stub="UiSpinner"]'), 'connecting spins');
  assert.equal(rows[0].querySelector('[data-stub="UiDot"]').getAttribute('tone'), 'done', 'connected is its soft green disc');
  assert.equal(rows[0].querySelector('[data-stub="UiText"]'), null, 'and no word');
  assert.equal(rows[2].querySelector('[data-stub="UiText"]').textContent.trim(), 'Not answering');
  const order = [...list.querySelectorAll('[data-stub="Divider"], [data-stub="MachineCard"], [data-testid="dev-footer-add-machine"], [data-testid^="dev-footer-row"]')]
    .map((el) => el.dataset.testid || el.dataset.stub);

  assert.deepEqual(order.slice(-5), ['Divider', 'MachineCard', 'MachineCard', 'MachineCard', 'dev-footer-add-machine'], 'a rule, the machines, then Add a machine');
  assert.equal(list.querySelector('[data-testid="dev-footer-add-machine"] [data-stub="UiIcon"]').getAttribute('name'), 'icon-plus');
  assert.equal(document.querySelector('[data-stub="AddMachineSheet"]'), null);
  click(list.querySelector('[data-testid="dev-footer-add-machine"]'));
  await flush();
  assert.equal(listPanel(), null, 'Add a machine puts the list away');
  const sheet = document.querySelector('[data-stub="AddMachineSheet"]');

  assert.ok(sheet, 'and opens its sheet');
  assert.equal(sheet.dataset.machine, 'none', 'for a new machine');
});

test('a Trust refused for a key not read yet is said on the sheet\'s error line, until a check reads the key', async(t) => {
  const side = sidebar();

  t.after(() => side.unmount());
  await flush();
  const unread = machineOf('lab', { state: 'host-key-changed', pinned: { type: 'ssh-ed25519', fingerprint: 'SHA256:old' }, detail: {} });

  side.calls.watched['/me/machines'].cb({ machines: [unread] });
  await flush();
  click(side.item());
  await flush();
  const card = () => document.querySelector(`[data-stub="MachineCard"][data-machine="${ unread.id }"]:not([data-mode="sheet"])`);
  const sheet = () => document.querySelector('[data-stub="MachineCard"][data-mode="sheet"]');

  click(card().querySelector('[data-act="compare"]'));
  await flush();
  assert.equal(sheet()?.dataset.said, '', 'nothing said before a Trust');
  side.calls.trustFails = 'lab\'s new key has not been read yet. Check again first.';
  click(sheet().querySelector('[data-act="trust"]'));
  await flush();
  assert.deepEqual([sheet()?.dataset.said, sheet()?.dataset.saidTone], ['lab\'s new key has not been read yet. Check again first.', 'error'], 'on the sheet it came from');
  assert.equal(side.host.querySelector('[data-stub="UiBanner"]'), null, 'and not in the page\'s error');
  side.calls.watched['/me/machines'].cb({ machines: [{ ...unread, detail: { offered: 'SHA256:new' } }] });
  await flush();
  assert.equal(sheet()?.dataset.said, '', 'gone once a check has read the new key');
  side.calls.trustFails = 'The agent pod did not answer.';
  click(sheet().querySelector('[data-act="trust"]'));
  await flush();
  assert.equal(sheet()?.dataset.said, '', 'any other failure is not the sheet\'s');
  assert.equal(side.host.querySelector('[data-stub="UiBanner"]')?.getAttribute('label'), 'lab: The agent pod did not answer.', 'it is the page\'s, as before');
});

test('a card\'s fixes are run outside the list: Finish adding, the sheet, and the questions; a write reads the machines again', async(t) => {
  const side = sidebar();

  t.after(() => side.unmount());
  await flush();
  const fresh = machineOf('home', { state: 'new' });
  const refused = machineOf('lab', { state: 'password-refused', signIn: 'password' });

  side.calls.watched['/me/machines'].cb({ machines: [fresh, refused] });
  await flush();
  const open = async() => {
    click(side.item());
    await flush();

    return (id) => listPanel().querySelector(`[data-stub="MachineCard"][data-machine="${ id }"]`);
  };
  const press = async(card, what) => {
    click(card.querySelector(what));
    await flush();
  };

  await press((await open())(fresh.id), '[data-act="finish"]');
  assert.equal(listPanel(), null, 'the list goes');
  assert.equal(document.querySelector('[data-stub="AddMachineSheet"]')?.dataset.machine, fresh.id, 'Finish adding opens Add a machine at it');
  const folder = () => document.querySelector('[data-stub="OpenFolderSheet"]');

  document.querySelector('[data-stub="AddMachineSheet"]').dispatchEvent(new window.Event('dblclick'));
  await flush();
  assert.deepEqual([!!document.querySelector('[data-stub="AddMachineSheet"]'), folder()], [true, null], 'connected asks for no workspace');
  click(document.querySelector('[data-stub="AddMachineSheet"]'));
  await flush();
  assert.equal(document.querySelector('[data-stub="AddMachineSheet"]'), null, 'Create workspace: adding is done');
  assert.deepEqual([folder()?.dataset.machine, folder()?.dataset.machines], ['made000001', '2'], 'and a folder of it is asked for');
  click(folder());
  await flush();
  assert.equal(folder(), null);
  await press((await open())(refused.id), '[data-act="open-folder"]');
  assert.equal(listPanel(), null, 'Create workspace puts the list away');
  assert.equal(folder()?.dataset.machine, refused.id, 'from a card too');
  click(folder());
  await flush();
  await press((await open())(refused.id), '[data-act="password"]');
  const sheet = () => document.querySelector('[data-stub="MachineCard"][data-mode="sheet"]');

  assert.equal(sheet()?.dataset.machine, refused.id, 'Enter the new password opens its sheet');
  await press(sheet(), '[data-close]');
  assert.equal(sheet(), null, 'and its × shuts it');
  await press((await open())(fresh.id), '[data-act="compare"]');
  assert.equal(listPanel(), null, 'Compare the keys puts the list away');
  assert.equal(sheet()?.dataset.machine, fresh.id, 'and opens the sheet, where both keys are whole');
  assert.deepEqual(side.calls.asked, [], 'nothing is asked from the card');
  await press(sheet(), '[data-close]');
  await press((await open())(refused.id), '[data-act="remove"]');
  await press((await open())(refused.id), '[data-act="remove-workspace"]');
  assert.equal(listPanel(), null, 'the question is outside the list, which goes');
  await press((await open())(refused.id), '[data-act="trust"]');
  await press((await open())(refused.id), '[data-act="use-key"]');
  assert.deepEqual(side.calls.asked, [['remove', refused.id], ['remove-workspace', 'app', refused.id], ['trust', refused.id], ['use-key', refused.id]], 'each asked by the page\'s RemoveMachine');
  const card = (await open())(refused.id);

  assert.equal(card.dataset.said, 'lab now signs in with a key.', 'Use a key instead\'s result, on its card');
  assert.equal(card.dataset.working, '', 'and nothing runs on it now');
  let letGo;

  side.calls.useKeyGate = new Promise((resolve) => {
    letGo = resolve;
  });
  await press(card, '[data-act="use-key"]');
  assert.equal((await open())(refused.id).dataset.working, 'use-key', 'its card spins while it runs');
  letGo();
  await flush();
  side.calls.useKeyGate = null;
  const done = listPanel().querySelector(`[data-stub="MachineCard"][data-machine="${ refused.id }"]`);

  assert.equal(done.dataset.working, '', 'and nothing once it is done');
  side.calls.useKeyFails = true;
  await press(done, '[data-act="use-key"]');
  assert.equal(side.host.querySelector('[data-stub="UiBanner"]')?.getAttribute('label'), 'lab: The agent pod did not answer.', 'a fix that fails says so on the page');
  assert.deepEqual(side.calls.nudged, [], 'the stubbed questions wrote nothing');
  await press((await open())(refused.id), '[data-changed]');
  assert.deepEqual(side.calls.nudged, [['/me/machines', { force: true }]], 'a card\'s write reads the machines again, now');
});
