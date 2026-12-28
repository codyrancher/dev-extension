// Fresh-install checks (N=1 blockers 1, 3, and P2 mobile Live toggle):
// 1. AppShell.vue explicitly declares its CSS Grid template on `.ui-shell__content` (desktop, --no-nav, --bare,
//    and mobile <=760px) so Rancher v2.12.3's `.dashboard-content` (`grid-template-areas: none`) cannot stretch
//    `.ui-shell__header` across the viewport.
// 2. Pre-setup gating (`setup-hold.mjs`, `events.ts`, `main.ts`, `install-gate.ts`, `settings-source.ts`,
//    `DevShell.vue`) holds background hub sockets, polls, settings reads, and health probes while Workbench is not
//    set up yet or is bootstrapping.
// 3. Aggregator switch (`ui-aggregator-write.mjs`, `install-readiness.ts`, `api-bootstrap.ts`) resets
//    `uiAggReadRoad` from `absent` when ui-aggregator-api becomes Ready (and self-heals on a service-proxy 401)
//    so reads switch to ui-aggregator-api instead of hammering the raw Service proxy with 401s.
// 4. LiveMenu.vue hides the Live switch when extensionRepo is unset (via settingsSource or `/live`'s always.why).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  uiAggDevApiReadOr, uiAggReadRoad, resetUiAggReadRoad,
} from '../ui-aggregator-write.mjs';
import { liveMenuView } from '../live-menu.mjs';
import {
  releaseRecordRecentlyAbsent, noteReleaseRecordAbsent, RELEASE_RECORD_ABSENT_TTL_MS,
} from '../release-pin.mjs';
import { strataBackupPreselect } from '../strata/backup-view.mjs';

const PKG = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

// ── 1. Blocker 1: AppShell.vue explicit grid template ────────────────────────────────────────────

test('Blocker 1: AppShell.vue explicitly declares CSS Grid areas, rows, and columns on .ui-shell__content for all modes', () => {
  const src = read('ui/layout/AppShell.vue');
  const style = src.slice(src.indexOf('<style lang="scss" scoped>'));

  // Desktop default with nav
  const contentBlock = /&__content \{([\s\S]*?)\n  \}/.exec(style)?.[1] || '';

  assert.match(contentBlock, /display:\s+grid;/, '.ui-shell__content declares display: grid');
  assert.match(contentBlock, /grid-template-areas:\s+'header header'\s+'nav main';/, 'desktop default defines header, nav, and main areas');
  assert.match(contentBlock, /grid-template-rows:\s+var\(--header-height,\s*55px\)\s+minmax\(0,\s*1fr\);/, 'desktop rows lock header height and 1fr main');
  assert.match(contentBlock, /grid-template-columns:\s+var\(--nav-width,\s*240px\)\s+minmax\(0,\s*1fr\);/, 'desktop columns lock nav width and 1fr main');

  // Bare mode (setup consent / complete)
  const bareBlock = /&--bare \{([\s\S]*?)\n    \}/.exec(contentBlock)?.[1] || '';

  assert.match(bareBlock, /grid-template-areas:\s+'main';/, '--bare uses single-cell main grid');
  assert.match(bareBlock, /grid-template-rows:\s+minmax\(0,\s*1fr\);/, '--bare row fills full height');
  assert.match(bareBlock, /grid-template-columns:\s+minmax\(0,\s*1fr\);/, '--bare column fills full width');

  // --no-nav desktop mode (does not override --bare)
  const noNavBlock = /&--no-nav \{([\s\S]*?)\n  \}/.exec(style)?.[1] || '';

  assert.match(noNavBlock, /\.ui-shell__content:not\(\.ui-shell__content--bare\) \{[\s\S]*?grid-template-areas:\s+'header'\s+'main';[\s\S]*?grid-template-columns:\s+minmax\(0,\s*1fr\);/, '--no-nav collapses to single-column header + main without overriding --bare');

  // Mobile <= 760px (does not override --bare)
  const mobileBlock = style.slice(style.indexOf('@media (max-width: 760px)'));

  assert.match(mobileBlock, /\.ui-shell__content:not\(\.ui-shell__content--bare\) \{[\s\S]*?grid-template-areas:\s+'header'\s+'main';[\s\S]*?grid-template-columns:\s+minmax\(0,\s*1fr\);/, 'mobile collapses to single-column header + main without overriding --bare');
});

// ── 2. Blocker 3 parts 1 & 2: setup-hold.mjs state machine and events.ts gating ──────────────────

test('Blocker 3: setup-hold.mjs holds while checking/pending and wakes listeners once on release', async() => {
  const mod = await import(`${ pathToFileURL(path.join(PKG, 'setup-hold.mjs')).href }?state-machine`);

  assert.equal(mod.setupHeld(), false, 'defaults to ready for standalone tests');
  let immediate = 0;

  mod.whenSetupReleased(() => {
    immediate++;
  });
  assert.equal(immediate, 1, 'whenSetupReleased runs immediately when not held');

  mod.setupHold.waitMs = 30;
  mod.holdUntilSetUp();
  assert.equal(mod.setupHeld(), true, 'holdUntilSetUp enters checking');
  mod.markSetupPending();
  assert.equal(mod.setupHold.state, 'pending', 'markSetupPending enters pending and clears checking timer');

  let woken = 0;
  let cancelled = 0;
  let listenerCalls = 0;

  mod.whenSetupReleased(() => {
    woken++;
  });
  const cancel = mod.whenSetupReleased(() => {
    cancelled++;
  });

  cancel();
  const unsub = mod.onSetupReleased(() => {
    listenerCalls++;
  });

  // Pending must stay held past waitMs (unlike checking).
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(mod.setupHeld(), true, 'pending hold does not time out');
  assert.equal(woken, 0);
  assert.equal(listenerCalls, 0);

  mod.releaseSetupHold();
  assert.equal(mod.setupHeld(), false);
  assert.equal(woken, 1, 'waiter ran once');
  assert.equal(cancelled, 0, 'cancelled waiter did not run');
  assert.equal(listenerCalls, 1, 'listener notified once');

  // Releasing again when already ready is a no-op.
  mod.releaseSetupHold();
  assert.equal(listenerCalls, 1);
  unsub();
});

test('Blocker 3: events.ts opens zero sockets and sends zero polls while setupHold is held, then connects on release', async() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fi-events-hold-'));
  const real = (file) => pathToFileURL(path.join(PKG, file)).href;
  const sockets = [];
  const reads = [];

  try {
    fs.writeFileSync(path.join(dir, 'page-calls.mjs'), 'export function countPageCall() {}\nexport function notePageStream() {}\n');
    fs.writeFileSync(path.join(dir, 'admin-hold.mjs'), `${ read('admin-hold.mjs') }\ntakeAdminAnswer(true);\n`);
    fs.writeFileSync(path.join(dir, 'setup-hold.mjs'), read('setup-hold.mjs'));
    fs.writeFileSync(path.join(dir, 'api.mjs'), [
      'export const DEV_API = \'/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy\';',
      'export const devApiLoadUrl = (url) => url;',
      'export async function devFetch() { return {}; }',
      'export const readRegistrarDoc = async() => ({});',
      'export const readWorkspaceStatusDoc = async() => ({});',
    ].join('\n'));
    fs.writeFileSync(path.join(dir, 'http.mjs'), 'export async function devApi(p) { globalThis.__fiReads.push(p); return { ok: true }; }\n');
    fs.writeFileSync(path.join(dir, 'dev-log.mjs'), 'export function note() {}\n');
    fs.writeFileSync(path.join(dir, 'ui-aggregator-stream.mjs'), [
      'export const uiAggStreamUrl = (kind, p, road, origin) => `${ origin }/agg/${ kind }${ p }?road=${ road }`;',
      'export const uiAggStreamProbe = async() => ({ absent: false, status: 426, why: \'\' });',
      'export const uiAggStreamGroupKnown = () => true;',
      'export const uiAggStreamGroupReady = async() => true;',
    ].join('\n'));
    fs.writeFileSync(path.join(dir, 'events.ts'), read('events.ts')
      .replace("from './page-calls';", "from './page-calls.mjs';")
      .replace("from './api';", "from './api.mjs';")
      .replace("from './http';", "from './http.mjs';")
      .replace("from './call-counter.mjs';", `from '${ real('call-counter.mjs') }';`)
      .replace("from './events-retry.mjs';", `from '${ real('events-retry.mjs') }';`)
      .replace("from './dev-api/news.mjs';", `from '${ real('dev-api/news.mjs') }';`));

    globalThis.__fiReads = reads;
    const prevWindow = globalThis.window;
    const prevWS = globalThis.WebSocket;

    globalThis.window = { location: { protocol: 'https:', host: 'rancher.test' } };
    globalThis.WebSocket = class FakeWS {
      constructor(url) {
        this.url = url;
        sockets.push(this);
      }
      close() {}
      send() {}
    };

    try {
      const hold = await import(pathToFileURL(path.join(dir, 'setup-hold.mjs')).href);
      const events = await import(pathToFileURL(path.join(dir, 'events.ts')).href);

      hold.holdUntilSetUp();
      hold.markSetupPending();

      const stop = events.watch('/live', () => {}, { every: 1000 });

      await new Promise((resolve) => setTimeout(resolve, 30));
      assert.equal(sockets.length, 0, 'no WebSocket opened while setup is pending');
      assert.equal(reads.length, 0, 'no HTTP poll sent while setup is pending');

      hold.releaseSetupHold();
      await new Promise((resolve) => setTimeout(resolve, 30));
      assert.equal(sockets.length, 1, 'WebSocket opens once setup is released');
      assert.match(sockets[0].url, /road=ui-aggregator-api/, 'connects through ui-aggregator-api');
      assert.equal(reads.length, 1, 'initial poll fires once setup is released');
      stop();
    } finally {
      globalThis.window = prevWindow;
      globalThis.WebSocket = prevWS;
      delete globalThis.__fiReads;
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Blocker 3: main.ts, install-gate.ts, settings-source.ts, DevShell.vue, and install-readiness.ts wire setup hold and aggregator reset', () => {
  assert.match(read('main.ts'), /holdUntilSetUp\(\);/, 'main.ts engages setup hold at boot');
  assert.match(read('install-gate.ts'), /releaseSetupHold\(\);/, 'install-gate.ts releases hold when cluster is set up or non-admin');
  assert.match(read('install-gate.ts'), /markSetupPending\(\);/, 'install-gate.ts marks pending while bootstrapping/removing');
  assert.match(read('settings-source.ts'), /whenSetupReleased\(/, 'settings-source.ts waits for setup before reading /settings');
  assert.match(read('pages/DevShell.vue'), /whenSetupReleased\(/, 'DevShell.vue holds admin backend watchers until setup is ready');
  assert.match(read('pages/DevShell.vue'), /if \(setupHeld\(\) \|\| this\.install\.phase === 'needs-consent'\) \{/, 'DevShell.vue healthTimer skips probes while setup is held or awaiting consent');
  assert.match(read('install-readiness.ts'), /resetUiAggReadRoad\(\);[\s\S]*?installState\.setUp = true;[\s\S]*?releaseSetupHold\(\);/, 'install-readiness.ts resets aggregator road, marks setUp, and releases hold when setup completes');
  assert.match(read('api-bootstrap.ts'), /if \(!setupRunning\(\)\) \{\n\s+resetUiAggReadRoad\(\);\n\s+await probeDevApiHealth\(\);/, 'api-bootstrap.ts avoids premature probe during fresh setup');
});

// ── 3. Blocker 3 part 3: uiAggReadRoad reset & 401 self-healing ──────────────────────────────────

test('Blocker 3: resetUiAggReadRoad() and service-proxy 401 self-heal switch reads back to ui-aggregator-api', async() => {
  Object.assign(uiAggReadRoad, { state: 'unknown', why: '' });

  // 1. Pre-setup 404 latches uiAggReadRoad to absent.
  let aggCalls = 0;
  let fbCalls = 0;
  const err404 = Object.assign(new Error('HTTP 404'), { status: 404 });

  await uiAggDevApiReadOr({
    route:         '/live',
    viaAggregator: async() => {
      aggCalls++;
      throw err404;
    },
    viaFallback: async() => {
      fbCalls++;

      return { ok: true };
    },
  });
  assert.equal(uiAggReadRoad.state, 'absent');
  assert.equal(aggCalls, 1);
  assert.equal(fbCalls, 1);

  // 2. Explicit reset (called when uiAgg becomes Ready / setup finishes) switches the next read to ui-aggregator-api.
  resetUiAggReadRoad();
  assert.equal(uiAggReadRoad.state, 'unknown');
  const ans = await uiAggDevApiReadOr({
    route:         '/live',
    viaAggregator: async() => {
      aggCalls++;

      return { via: 'agg' };
    },
    viaFallback: async() => {
      fbCalls++;

      return { via: 'fb' };
    },
  });

  assert.deepEqual(ans, { via: 'agg' });
  assert.equal(uiAggReadRoad.state, 'aggregator');
  assert.equal(aggCalls, 2);
  assert.equal(fbCalls, 1);

  // 3. Defense-in-depth: if uiAggReadRoad was absent and service proxy returns 401, clear absent so the next read tries ui-aggregator-api.
  Object.assign(uiAggReadRoad, { state: 'absent', why: 'earlier 404' });
  await assert.rejects(
    () => uiAggDevApiReadOr({
      route:         '/settings',
      viaAggregator: async() => ({ ok: true }),
      viaFallback:   async() => {
        throw Object.assign(new Error('Unauthorized'), { status: 401 });
      },
    }),
    (e) => e.status === 401,
  );
  assert.equal(uiAggReadRoad.state, 'unknown', '401 on service proxy clears sticky absent state');

  const recovered = await uiAggDevApiReadOr({
    route:         '/settings',
    viaAggregator: async() => ({ ok: 'via-agg' }),
    viaFallback:   async() => {
      throw new Error('should not hit service proxy again');
    },
  });

  assert.deepEqual(recovered, { ok: 'via-agg' });
  assert.equal(uiAggReadRoad.state, 'aggregator');
  Object.assign(uiAggReadRoad, { state: 'unknown', why: '' });
});

// ── 4. P2: Mobile drawer hides Live (Off) when extensionRepo is unset ────────────────────────────

test('P2: LiveMenu hides the Live toggle when extensionRepo is unset via settingsSource or /live always.why', () => {
  const src = read('components/LiveMenu.vue');

  assert.match(src, /settingsSource\.read && !settingsSource\.settings\.extensionRepo/, 'hides when settingsSource says extensionRepo is unset');
  assert.match(src, /String\(this\.record\?\.always\?\.why \|\| ''\)\.includes\('extensionRepo'\)/, 'hides when /live record says extensionRepo is unset');
  assert.equal(liveMenuView({ admin: true, tab: { active: 'stable', build: 0 }, off: true }).show, false);
});

// ── 5. N=2 P1: dev-release 404 suppression & Dependabot pre-GitHub gating ────────────────────────

test('N=2 P1: releaseRecordRecentlyAbsent caches 404 within TTL and clears on write, preventing repeated dev-release 404s', () => {
  assert.equal(releaseRecordRecentlyAbsent(), false, 'false without window/sessionStorage');

  const store = new Map();
  const prevWindow = globalThis.window;

  globalThis.window = {
    sessionStorage: {
      getItem:    (k) => (store.has(k) ? store.get(k) : null),
      setItem:    (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
  };

  try {
    const t0 = 1_700_000_000_000;

    assert.equal(releaseRecordRecentlyAbsent(t0), false);
    noteReleaseRecordAbsent(true, t0);
    assert.equal(releaseRecordRecentlyAbsent(t0 + 1_000), true, 'suppressed immediately after 404');
    assert.equal(releaseRecordRecentlyAbsent(t0 + RELEASE_RECORD_ABSENT_TTL_MS - 1), true, 'suppressed until TTL');
    assert.equal(releaseRecordRecentlyAbsent(t0 + RELEASE_RECORD_ABSENT_TTL_MS), false, 'expires at TTL');

    noteReleaseRecordAbsent(true, t0);
    noteReleaseRecordAbsent(false);
    assert.equal(releaseRecordRecentlyAbsent(t0 + 1_000), false, 'cleared on write or explicit reset');
  } finally {
    globalThis.window = prevWindow;
  }

  assert.match(read('api-bootstrap.ts'), /if \(releaseRecordRecentlyAbsent\(\)\) \{/, 'releasePin skips redundant 404 in same tab');
  assert.match(read('release-install.ts'), /noteReleaseRecordAbsent\(!configMap\);/, 'readReleaseRecord records absent state');
  assert.match(read('release-install.ts'), /noteReleaseRecordAbsent\(false\);/, 'writeReleaseRecord clears absent state');
  assert.match(read('release-updates.ts'), /if \(updates\.recordUnreadable \|\| \(!force && \(recordMissing \|\| releaseRecordRecentlyAbsent\(\)\)\)\) \{/, 'release-updates skips background 404 polling');
  assert.match(read('release-updates.ts'), /whenSetupReleased\(resolve\);/, 'watchUpdates waits for Cluster Setup');
});

test('N=2 P1: Dependabot does not poll before GitHub is connected', () => {
  assert.match(read('home/home-data.ts'), /if \(held\.loading \|\| serviceState\('github'\) === 'todo'\) \{/, 'readDependabot skips when GitHub is not connected');
  const next = read('components/home/widgets/NextUpWidget.vue');

  assert.match(next, /const state = serviceState\('github'\);\n\n\s+return state === 'done' \|\| \(this\.headless && state !== 'todo'\) \? homeRepo\(\) : '';/, 'NextUpWidget only reads Dependabot once GitHub is connected');
  assert.match(next, /dependabotRepo: \{\n\s+immediate: true,\n\s+handler\(repo\) \{\n\s+if \(repo && !dependabotOf\(repo\)\.loaded\) \{/, 'and when GitHub connects later');
});

// ── 6. N=2 P2: Strata backup modal button copy when GitHub is not connected ──────────────────────

test('N=2 P2: Strata backup modal defaults to local and labels primary action "Keep on this Rancher only" when GitHub is not connected', () => {
  assert.equal(strataBackupPreselect({ mode: 'unset', repo: '' }, '').mode, 'local');
  assert.match(read('pages/Strata.vue'), /if \(!backupLogin\.value\) \{\n\s+return 'Keep on this Rancher only';\n\s+\}/);
});
