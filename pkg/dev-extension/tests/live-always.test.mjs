// Live dev, always on (agents/docs/live-dev/plan.md, "Always on"; the owner's word, 2026-11-16): the build runs on lte-live
// and nobody starts, stops or leases it; the Live tab is gone; a live tab's badge says "Live" in the top-right corner
// and a stable tab draws nothing; and a build that stays broken goes back to its last commit, then to main.
//
//   - dev-api's keeper: liveSlotAlwaysStep's acts, and the routes, the sweep and the clock in server.mjs;
//   - the Dev menu's Live section: no start, no stop, no experiments;
//   - the badge, from channel.ts's source;
//   - the build script's recovery, run for real against a git repository with a fake vue-cli-service.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { LIVE_BUILD_SCRIPT, LIVE_DONE_PLUGIN } from '../live-tool.mjs';
import {
  liveSlotAlwaysStep, LIVE_SLOT_WORKSPACE, LIVE_SLOT_ALWAYS_ON, liveSlotRepos,
} from '../dev-api/live-slot.mjs';
import { liveMenuView } from '../live-menu.mjs';
import { devSettingsUse, devSettingsFrom } from '../dev-settings.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what, check, ms = 15_000) {
  const end = Date.now() + ms;

  for (;;) {
    const got = check();

    if (got) {
      return got;
    }
    if (Date.now() > end) {
      throw new Error(`timed out waiting for ${ what }`);
    }
    await wait(100);
  }
}

// ── dev-api's keeper ────────────────────────────────────────────────────────────────────────────

test('the keeper: lte-live made when it is not there, the slot moved there, started when nothing holds it', () => {
  devSettingsUse(devSettingsFrom({ extensionRepo: 'octo-org/dev-extension' }));
  const ws = { deleting: false, uid: 'u1' };
  const at = (workspace, removing = false) => ({ workspace, namespace: `dev-${ workspace }-extension-live`, removing });

  assert.equal(LIVE_SLOT_WORKSPACE, 'lte-live');
  assert.equal(liveSlotAlwaysStep({ instance: undefined, binding: null }).act, 'none', 'nothing read: nothing done on a guess');
  assert.equal(liveSlotAlwaysStep({ instance: null, binding: null }).act, 'make-workspace');
  assert.equal(liveSlotAlwaysStep({ instance: { deleting: true, uid: 'u1' }, binding: null }).act, 'wait');
  assert.equal(liveSlotAlwaysStep({ instance: { deleting: false, uid: '' }, binding: null }).act, 'wait');
  assert.equal(liveSlotAlwaysStep({ instance: ws, binding: at('lte-old', true) }).act, 'wait', 'a slot stopping is waited for');
  assert.deepEqual(liveSlotAlwaysStep({ instance: ws, binding: at('lte-old') }), { act: 'move', from: 'lte-old', why: 'lte-old held the slot; it moves to lte-live' });
  assert.equal(liveSlotAlwaysStep({ instance: ws, binding: null }).act, 'start');
  assert.equal(liveSlotAlwaysStep({ instance: ws, binding: at('lte-live') }).act, 'none');
  assert.match(LIVE_SLOT_ALWAYS_ON, /always on/);
  assert.deepEqual(liveSlotRepos(), ['octo-org/dev-extension']);

  // With no extensionRepo set there is no live build: nothing is made, started or moved, and the reason names the key.
  devSettingsUse(devSettingsFrom({}));
  assert.deepEqual(liveSlotRepos(), []);
  for (const instance of [null, ws, undefined]) {
    const step = liveSlotAlwaysStep({ instance, binding: null });

    assert.equal(step.act, 'none');
    assert.match(step.why, /live dev is off: extensionRepo is not set/);
  }
});

test('dev-api: the routes refuse the slot, the sweep never ends its lease, the holder keeps it on a clock', () => {
  const server = read('dev-api/server.mjs');

  assert.match(server, /\['POST', \/\^\\\/tools\\\/\(\[a-z0-9-\]\+\)\\\/\(\[a-z0-9-\]\+\)\$\/, async\(m, url, body, req\) => \{\n\s+if \(m\[2\] === LIVE_SLOT_KIND\) \{\n\s+throw failure\(409, LIVE_SLOT_ALWAYS_ON\);/);
  assert.match(server, /\['DELETE', \/\^\\\/tools\\\/\(\[a-z0-9-\]\+\)\\\/\(\[a-z0-9-\]\+\)\$\/, async\(m[^)]*\) => \{\n\s+if \(m\[2\] === LIVE_SLOT_KIND\) \{\n\s+throw failure\(409, LIVE_SLOT_ALWAYS_ON\);/);
  assert.match(server, /const expired = kind !== LIVE_SLOT_KIND && Number\.isFinite\(expires\) && expires < now;/);
  assert.match(server, /setInterval\(\(\) => liveAlwaysTick\(\)\.catch\(\(\) => \{\}\), LIVE_SLOT_ALWAYS_EVERY_MS\);/);
  const tick = server.slice(server.indexOf('async function liveAlwaysTick('), server.indexOf('function liveAlwaysSoon('));

  assert.match(tick, /if \(!auto\.holder \|\| liveAlwaysHeld\.running\) \{/, 'the Lease holder only, one look at a time');
  assert.match(tick, /workspaceRequest\(\{\n\s+name: LIVE_SLOT_WORKSPACE, repo: liveSlotRepos\(\)\[0\], title: LIVE_SLOT_TITLE, role: 'other',\n\s+\}, null\)/);
  assert.match(tick, /await stopTool\(step\.from, LIVE_SLOT_KIND\);/);
  assert.match(tick, /await startTool\(LIVE_SLOT_WORKSPACE, LIVE_SLOT_KIND, \{\}, null\);/);
  // startTool no longer asks who is starting the slot: the routes refuse it, and the keeper is the only caller.
  assert.ok(!server.includes('liveSlotStartRefusal'));
  // A workspace deleted under the build still takes it (the delete stops every tool), and the keeper makes lte-live again.
  assert.match(server, /await Promise\.all\(TOOL_KINDS\.map\(\(kind\) => stopTool\(name, kind\)\.catch\(\(\) => null\)\)\);/);
});

// ── The Dev menu's Live section ─────────────────────────────────────────────────────────────────

test('the Live section starts, stops and makes nothing: it says how the build is and moves this tab', () => {
  const held = (build, extra = {}) => ({
    bound: { workspace: 'lte-live', namespace: 'dev-lte-live-extension-live', removing: false }, build, plugin: 'present', ...extra,
  });
  const stable = { active: 'stable', build: 0 };

  assert.equal(liveMenuView({ admin: false }).show, false);
  assert.equal(liveMenuView({ admin: true, tab: stable }).kind, 'reading');
  assert.deepEqual(
    (({ kind, detail, actions }) => ({ kind, detail, actions }))(liveMenuView({ admin: true, tab: stable, record: { bound: null } })),
    { kind: 'starting', detail: 'dev-api is starting the live build', actions: [] },
    'nothing holds it: dev-api is bringing it up, and there is nothing to press',
  );
  assert.deepEqual(liveMenuView({ admin: true, tab: stable, record: held({ state: 'building', build: 1 }) }).actions, ['workspace']);
  assert.deepEqual(liveMenuView({ admin: true, tab: stable, record: held({ state: 'ok', build: 4, serving: 4 }) }).actions, ['switch', 'open', 'workspace']);
  assert.deepEqual(liveMenuView({ admin: true, tab: stable, record: held({ state: 'ok', build: 4, serving: 4 }, { plugin: 'absent' }) }).actions, ['workspace']);
  const live = liveMenuView({ admin: true, tab: { active: 'live', build: 4 }, record: held({ state: 'ok', build: 5, serving: 5 }) });

  assert.deepEqual([live.kind, live.detail, live.actions], ['live-tab', '#5 ready', ['reload', 'stable']]);
  assert.equal(liveMenuView({ admin: true, tab: { active: 'live', build: 4 }, record: { bound: null } }).detail, 'the live build is restarting');
  for (const view of [liveMenuView({ admin: true, tab: stable, record: { bound: null } }), liveMenuView({ admin: true, tab: stable, record: held({ state: 'ok', serving: 2, build: 2 }) })]) {
    assert.ok(!view.actions.some((a) => ['stop', 'new', 'start'].includes(a)), view.kind);
    assert.equal('experiments' in view, false);
  }
  const vue = read('components/LiveMenu.vue');

  assert.ok(!/startLiveSlot|stopLiveSlot|newLiveExperiment|dev-menu-live-stop|dev-menu-live-new/.test(vue), 'no start, stop or experiment in the section');
});

test('the Live tab is gone: no LivePanel, no Live row, no tab in the drawer', () => {
  for (const gone of ['components/LivePanel.vue', 'components/LiveChanges.vue', 'live-panel.mjs', 'live-tab.ts']) {
    assert.equal(fs.existsSync(path.join(PKG, gone)), false, gone);
  }
  assert.ok(!/LivePanel|LIVE_TAB/.test(read('components/AgentPanel.vue')));
  assert.ok(!/LivePanel|phone-live-row/.test(read('components/GlobalConversations.vue')));
  // The Tools strip's entry only looks: Open live tab, on the workspace the build runs on.
  const tools = read('components/WorkspaceTools.vue');

  assert.ok(!/startLiveSlot|stopLiveSlot|renewLive|live-slot-stop|live-slot-start/.test(tools));
  assert.match(tools, /if \(!bound \|\| bound\.removing \|\| bound\.workspace !== this\.workspace\) \{\n\s+return null;/);
  // Nothing in the page leases it any more.
  assert.ok(!/renewTool|LIVE_RENEW/.test(read('live-feed.ts')));
});

// ── The badge ───────────────────────────────────────────────────────────────────────────────────

test('the badge: "Live" in the top-right corner of a live tab, nothing in a stable tab, a click back to stable', () => {
  const channel = read('channel.ts');
  const draw = channel.slice(channel.indexOf('function drawPill('), channel.indexOf('/**\n * After the shell\'s router'));

  assert.match(channel, /const LIVE_STATES: PillState\[\] = \['live', 'waiting', 'signin', 'stuck'\];/);
  // Since the notifications work also nothing on a Dev page, where the switcher reads "Dev Live" (pillWanted).
  assert.match(draw, /if \(!pillWanted\(pill, path \|\| currentPath\(\)\)\) \{\n\s+el\?\.remove\(\);\n\s+return;/, 'a stable state draws nothing, and takes a badge away');
  assert.match(channel, /return \(LIVE_STATES as string\[\]\)\.includes\(pill\) && !DEV_PAGE\.test\(String\(path \|\| ''\)\);/);
  assert.match(draw, /el\.textContent = 'Live';/);
  // On the header's middle line (2026-11-17), measured when there is a header and a 55px one's when not.
  // Just left of Rancher's own header controls since the notifications work (criterion 39), 8px in where there are none.
  // Left of Rancher's controls when that spot is empty, else just under the header (criterion 39).
  assert.match(draw, /`top:\$\{ pillSpot\(\)\.top \}px`, `right:\$\{ pillSpot\(\)\.right \}px`/);
  assert.match(channel, /if \(right === 8 \|\| headerFree\(right, top, width\)\) \{\n\s+return \{ top, right \};/);
  assert.match(channel, /return controls\?\.width \? Math\.ceil\(window\.innerWidth - controls\.left \+ 8\) : 8;/);
  assert.match(channel, /return Math\.floor\(box\?\.height \? box\.top \+ \(box\.height - PILL_HEIGHT\) \/ 2 : \(PILL_HEADER - PILL_HEIGHT\) \/ 2\);/);
  assert.ok(!/left:8px|bottom:8px/.test(draw), 'not the bottom-left any more');
  // Kept beside the controls as they grow (2026-11-27: the namespace filter comes after the badge and was drawn under it).
  assert.match(draw, /\n {2}followHeaderForPill\(\);\n/, 'every draw follows the header');
  const follow = channel.slice(channel.indexOf('function followHeaderForPill('), channel.indexOf('/**\n * Dev\'s own pages'));

  assert.match(follow, /pillSizes = new ResizeObserver\(\(\) => \{\n\s+if \(!pillBeside\?\.isConnected\) \{\n\s+followHeaderForPill\(\);\n\s+\}\n\s+placePill\(\);/, 'the group growing moves the badge, and a replaced group is found again');
  assert.match(follow, /if \(!badge \|\| document\.querySelector\('header \.rd-header-right'\)\) \{\n\s+pillWaits\?\.disconnect\(\);/, 'the wait for a header stops when it comes or when there is no badge');
  assert.match(draw, /el\.addEventListener\('click', \(\) => backToStable\(\)\);/);
  // Nothing else is said on it: the news, the offer to go live, Retry and Reload are gone.
  assert.ok(!/tellPill|NEWS_EVENT|liveLine|offerLive|retryLive|pillButton/.test(channel));
});

// ── The build script, back to something that builds ─────────────────────────────────────────────

test('the build script, stuck: the changes stashed and the last commit built, then main with the commit kept as a branch', async(t) => {
  if (!['setsid', 'git', 'find'].every((cmd) => spawnSync('sh', ['-c', `command -v ${ cmd }`]).status === 0)) {
    t.skip('this machine lacks the tools node:24 has');

    return;
  }
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'live-always-'));
  const ws = path.join(top, 'workspaces', 'lte-live');
  const root = path.join(ws, 'dashboard');
  const origin = path.join(top, 'origin.git');
  const cfg = path.join(top, 'live-config');
  const live = path.join(ws, '.live');
  const calls = path.join(top, 'calls');
  const git = (...args) => spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: path.join(top, 'gitconfig') } });
  const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(top, 'gitconfig') };

  fs.writeFileSync(path.join(top, 'gitconfig'), '[user]\n\tname = t\n\temail = t@t\n[init]\n\tdefaultBranch = main\n');
  // A checkout of a repository whose main has one commit more than the branch the checkout is on.
  fs.mkdirSync(path.join(root, 'pkg', 'dev-extension'), { recursive: true });
  spawnSync('git', ['init', '-q', '--bare', origin], { env });
  git('init', '-q');
  fs.writeFileSync(path.join(root, '.gitignore'), 'node_modules/\n');
  fs.writeFileSync(path.join(root, 'pkg', 'dev-extension', 'package.json'), '{}');
  fs.writeFileSync(path.join(root, 'pkg', 'dev-extension', 'index.ts'), 'export default 1;\n');
  git('add', '-A');
  git('commit', '-qm', 'one');
  git('remote', 'add', 'origin', origin);
  git('push', '-q', 'origin', 'main');
  git('checkout', '-qb', 'work');
  fs.writeFileSync(path.join(root, 'pkg', 'dev-extension', 'index.ts'), 'export default 2;\n');
  git('commit', '-qam', 'two, which does not build');
  const two = git('rev-parse', 'HEAD').stdout.trim();
  const one = git('rev-parse', 'origin/main').stdout.trim();

  fs.writeFileSync(path.join(root, 'pkg', 'dev-extension', 'index.ts'), 'export default 3;\n');
  fs.writeFileSync(path.join(root, 'pkg', 'dev-extension', 'new.ts'), 'export {};\n');
  // The workspace's own: installed, and the files the layout keeps out of git.
  fs.mkdirSync(path.join(root, 'node_modules', '.bin'), { recursive: true });
  fs.mkdirSync(path.join(root, 'node_modules', '@rancher', 'shell'), { recursive: true });
  fs.mkdirSync(path.join(ws, '.home'), { recursive: true });
  fs.writeFileSync(path.join(root, '.install-done'), '');
  fs.appendFileSync(path.join(root, '.git', 'info', 'exclude'), '.install-done\n');
  fs.mkdirSync(cfg);
  fs.writeFileSync(path.join(top, 'loadavg'), '0.10 0.10 0.10 1/100 1\n');
  // Fails as vue-cli does when a run's first build fails, whatever is checked out: so every step back is tried.
  fs.writeFileSync(path.join(root, 'node_modules', '.bin', 'vue-cli-service'), [
    '#!/bin/sh',
    `echo "$(git rev-parse HEAD)|$(cat index.ts)" >> "${ calls }"`,
    'exit 3',
  ].join('\n'), { mode: 0o755 });
  fs.writeFileSync(path.join(cfg, 'live-done-plugin.js'), LIVE_DONE_PLUGIN);
  const script = LIVE_BUILD_SCRIPT.replaceAll('/workspaces/', `${ top }/workspaces/`).replaceAll('/live-config/', `${ cfg }/`).replaceAll('/proc/loadavg', `${ top }/loadavg`);

  fs.writeFileSync(path.join(cfg, 'build.sh'), script);
  const child = spawn('sh', [path.join(cfg, 'build.sh')], { env: { ...env, LIVE_WORKSPACE: 'lte-live', LIVE_RECOVER_AFTER: '3' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  const runs = () => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n') : []);

  child.stdout.on('data', (c) => {
    out += c;
  });
  try {
    await until('the first run, of the changes', () => runs().length === 1);
    assert.equal(runs()[0], `${ two }|export default 3;`);
    // Nothing changes: after the wait, the changes go into a named stash and the last commit is built.
    await until('the second run, of the last commit', () => runs().length === 2);
    assert.equal(runs()[1], `${ two }|export default 2;`);
    assert.match(git('stash', 'list').stdout, /^stash@\{0\}: On work: live: the build stayed broken for 3 seconds \(/);
    assert.equal(git('status', '--porcelain').stdout, '', 'new.ts went into the stash too');
    assert.ok(fs.existsSync(path.join(root, '.install-done')), 'what the layout keeps out of git stays');
    // Still nothing: main, with the commit it was on kept as a branch.
    await until('the third run, of main', () => runs().length === 3);
    assert.equal(runs()[2], `${ one }|export default 1;`);
    assert.equal(git('symbolic-ref', '--short', 'HEAD').stdout.trim(), 'main');
    assert.match(git('branch', '--list', 'live/failed-*', '--format=%(objectname)').stdout, new RegExp(`^${ two }$`, 'm'));
    // Main does not build either: it waits for a change, and tries nothing more.
    await until('the failure said', () => /neither the checkout's last commit nor main builds/.test(fs.readFileSync(path.join(live, 'status.json'), 'utf8')));
    await wait(4000);
    assert.equal(runs().length, 3, 'no fourth run without a change');
    // A change: built at once, and the count starts again.
    fs.writeFileSync(path.join(root, 'pkg', 'dev-extension', 'index.ts'), 'export default 4;\n');
    await until('the run after a change', () => runs().length === 4);
    assert.equal(runs()[3], `${ one }|export default 4;`);
    // The stash brings the work back, once the script is stopped and the edit on main is thrown away.
    child.kill('SIGKILL');
    spawnSync('pkill', ['-KILL', '-f', path.join(cfg, 'build.sh')]);
    git('checkout', '-q', '--', '.');
    git('checkout', '-q', 'work');
    assert.equal(git('stash', 'pop', '-q').status, 0);
    assert.equal(fs.readFileSync(path.join(root, 'pkg', 'dev-extension', 'new.ts'), 'utf8'), 'export {};\n');
    assert.equal(fs.readFileSync(path.join(root, 'pkg', 'dev-extension', 'index.ts'), 'utf8'), 'export default 3;\n');
  } finally {
    child.kill('SIGKILL');
    spawnSync('pkill', ['-KILL', '-f', path.join(cfg, 'build.sh')]);
    fs.rmSync(top, { recursive: true, force: true });
  }
  assert.match(out, /the checkout's changes are stashed \(git stash list\), and its last commit is being built/);
  assert.match(out, /the checkout is on origin\/main now, and the commit it was on is the branch live\/failed-/);
});
