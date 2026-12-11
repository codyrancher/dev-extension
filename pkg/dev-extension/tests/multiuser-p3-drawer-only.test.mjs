// Multi-user phase 3, decision 17 (designs/multi-user/phase3-plan.md) and the design review's section 12
// (reviews/phase3-plan-design.md): someone who is not an administrator gets the drawer and nothing else. Every Workbench
// route draws one state that opens it, the probe asks GET /me and never /live, DevShell starts nothing of the pages, and
// what the drawer reads on their page stays in the drawer's set (U1: no refusal in ten minutes of drawer use).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { gateView } from '../gate-view.mjs';
import { ME_RECORD_DRAWER_ONLY, ME_RECORD_NO_ACCESS } from '../me-record.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');
const href = (file) => JSON.stringify(pathToFileURL(path.join(here, '..', file)).href);

/** `head` to the first `end` after it, in `src`: one function as it ships. */
function slice(src, head, end = '\n}\n') {
  const at = src.indexOf(head);

  assert.ok(at >= 0, head);

  return src.slice(at, src.indexOf(end, at) + end.length);
}

let sandboxes = 0;

/** `lines` as a module of their own, with `T` (reads, marks, answers) in scope; answers its exports and `T`. */
async function sandbox(lines, T) {
  const n = ++sandboxes;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-p3-drawer-only-'));
  const file = path.join(dir, 'mod.ts');

  globalThis[`muP3DrawerOnly${ n }`] = T;
  fs.writeFileSync(file, [
    'type Json = any;',
    'type MeRecord = any;',
    `const T = (globalThis as any).muP3DrawerOnly${ n };`,
    'const DEV_API = \'/api\';',
    // devFetch as api.ts throws it: the status, and a 409's `finish` when its body has one.
    'const devFetch = async(url: string, _o?: Json) => { const path = url.startsWith(DEV_API) ? url.slice(DEV_API.length) : url; T.reads.push(path); const a = (T.answers || {})[path];',
    '  if (a && a.fail) { throw Object.assign(new Error(\'HTTP \' + a.fail), { status: a.fail }, typeof a.body?.finish === \'string\' ? { finish: a.body.finish } : {}); }',
    '  return a; };',
    ...lines,
  ].join('\n'));
  const mod = await import(pathToFileURL(file).href);

  fs.rmSync(dir, { recursive: true, force: true });

  return mod;
}

/** api.ts's probe as it ships, on a page whose administrator check said `admin`, over `answers` by path. */
async function probe(admin, answers) {
  const api = read('api.ts');
  const T = {
    reads: [], marks: [], answers, installState: { admin, finish: '', noAccess: false, drawerOnly: false },
  };
  const mod = await sandbox([
    `import { meRecordFinishForm } from ${ href('me-record.mjs') };`,
    'const reactive = <O>(o: O): O => o;',
    'const installState = T.installState;',
    'const finishOfHealth = () => \'\';',
    'const markFinish = (form: string) => T.marks.push([\'finish\', form]);',
    'const markDevApiReachable = (ok: boolean, status = 0) => T.marks.push(ok ? [\'reachable\', true] : [\'reachable\', false, status]);',
    'const markNoAccess = () => { installState.noAccess = true; T.marks.push([\'no-access\']); };',
    'const markDrawerOnly = (on = true) => { installState.drawerOnly = on; T.marks.push([\'drawer-only\', on]); };',
    slice(api, 'export const meNow = reactive<', '\nlet meReading: Promise<MeRecord | null> | null = null;\n'),
    slice(api, 'export async function readMe('),
    slice(api, 'export async function probeDevApiHealth('),
    slice(api, 'async function probeAsPerson('),
  ], T);

  T.ok = await mod.probeDevApiHealth();

  return T;
}

const RECORD = { owner: 'u-b', kind: 'person', finish: '' };

test('the words are the design\'s, one place for them', () => {
  assert.deepEqual(ME_RECORD_DRAWER_ONLY, {
    title:            'Workbench\'s pages aren\'t open to you',
    description:      'Your agent and your conversations are in the agent drawer. Open it here, or press Ctrl+Shift+` on any Rancher page.',
    phoneDescription: 'Your agent and your conversations are in Conversations.',
    face:             'Open the agent drawer',
    phoneFace:        'Open conversations',
    back:             'Back to Rancher',
  });
  assert.equal(ME_RECORD_DRAWER_ONLY.back, 'Back to Rancher', 'the no-access state\'s way out too');
  assert.notEqual(ME_RECORD_DRAWER_ONLY.title, ME_RECORD_NO_ACCESS.title);
});

test('the gate: a record and not an administrator is the drawer\'s state on every page, and only no access comes before it', () => {
  assert.equal(gateView({ drawerOnly: true }), 'drawer');
  for (const phase of ['idle', 'ready', 'degraded', 'needs-admin', 'needs-finish', 'needs-consent', 'bootstrapping']) {
    for (const admin of [false, null]) {
      for (const checked of [true, false]) {
        assert.equal(gateView({ drawerOnly: true, phase, admin, checked }), 'drawer', `${ phase } ${ admin } ${ checked }`);
        assert.equal(gateView({
          drawerOnly: true, noAccess: true, phase, admin, checked,
        }), 'no-access');
      }
    }
  }
  // Its preview, for the visual check, changes nothing else; an administrator's page is never drawer-only.
  assert.equal(gateView({ preview: 'drawer', phase: 'ready', admin: true, checked: true }), 'drawer');
  assert.equal(gateView({ phase: 'ready', admin: true, checked: true }), '');
  // DevShell passes it, holds the pages for it, and draws it in its own frame.
  const shell = read('pages/DevShell.vue');

  assert.match(shell, /noAccess: this\.install\.noAccess, drawerOnly: this\.install\.drawerOnly, phase: this\.install\.phase,/);
  const gate = shell.slice(shell.indexOf('v-if="blockingSetup"'), shell.indexOf('<RouterView v-else />'));
  const drawer = gate.slice(gate.indexOf('v-else-if="gate === \'drawer\'"'), gate.indexOf('</Box>', gate.indexOf('v-else-if="gate === \'drawer\'"')));

  assert.ok(drawer.length > 40, 'the drawer state is drawn in the gate');
  assert.match(drawer, /fill\n\s+center\n\s+pad="6"\n\s+max-width="640px"/);
  assert.match(drawer, /<UiEmptyState\n\s+icon="icon-terminal"\n\s+:title="drawerWords\.title"\n\s+:description="narrow \? drawerWords\.phoneDescription : drawerWords\.description"\n\s+fill/);
  // The face is the one choice; the caret's one row goes back, on a phone as an action sheet, the face full width.
  assert.match(drawer, /<UiSplitButton\n\s+variant="primary"\n\s+:block="narrow"\n\s+:more-sheet="narrow"\n\s+:options="\[\{ id: 'open', label: narrow \? drawerWords\.phoneFace : drawerWords\.face \}\]"\n\s+value="open"\n\s+:menu="\[\{ id: 'back', label: drawerWords\.back \}\]"/);
  assert.match(drawer, /@pick="drawerPick"\n\s+@more="drawerSheet = true"/);
  assert.match(drawer, /<UiActionSheet\n\s+v-if="narrow && drawerSheet"\n\s+:title="drawerWords\.phoneFace"\n\s+:items="\[\{ id: 'back', label: drawerWords\.back \}\]"\n\s+@pick="drawerPick"\n\s+@close="drawerSheet = false"/);
  assert.match(shell, /drawerWords: {4}ME_RECORD_DRAWER_ONLY,/);
  // The face opens the drawer, on a phone Conversations; the caret goes back to Rancher.
  assert.match(shell, /drawerPick\(id\) \{\n\s+this\.drawerSheet = false;\n\s+if \(id === 'back'\) \{\n\s+this\.toRancher\(\);\n\s+\} else if \(this\.narrow\) \{\n\s+this\.conversations = true;\n\s+\} else \{\n\s+openAgentPanel\(\);\n\s+\}\n\s+\},/);
  assert.match(shell, /import \{ toggleAgentPanel, openAgentPanel \} from '\.\.\/overlay';/);
});

test('the probe: a page that is not an administrator\'s asks GET /me alone, never /live, and each answer is its state', async() => {
  let T = await probe(false, { '/me': RECORD });

  assert.deepEqual(T.reads, ['/me']);
  assert.deepEqual(T.marks, [['drawer-only', true], ['finish', ''], ['reachable', true]]);
  assert.equal(T.ok, true);

  T = await probe(false, { '/me': { fail: 403 } });
  assert.deepEqual(T.reads, ['/me']);
  assert.deepEqual(T.marks, [['drawer-only', false], ['no-access']]);

  T = await probe(false, { '/me': { fail: 409, body: { finish: 'needed' } } });
  assert.deepEqual(T.reads, ['/me']);
  assert.deepEqual(T.marks, [['drawer-only', false], ['finish', 'needed'], ['reachable', true]], 'Finish\'s card, not the drawer\'s state');
  // A record that says it waits on Finish is Finish's card too.
  T = await probe(false, { '/me': { ...RECORD, finish: 'setup' } });
  assert.deepEqual(T.marks, [['drawer-only', false], ['finish', 'setup'], ['reachable', true]]);

  T = await probe(false, { '/me': { fail: 503 } });
  assert.deepEqual(T.reads, ['/me']);
  assert.deepEqual(T.marks, [['drawer-only', false], ['reachable', false, 503]], 'dev-api not answering: the blocked gate');
  assert.equal(T.ok, false);

  // An administrator's probe is as it was: /live first.
  T = await probe(true, { '/live': {}, '/me': RECORD });
  assert.equal(T.reads[0], '/live');
  assert.ok(!T.marks.some(([m]) => m === 'drawer-only'));
  // A page whose check has not answered is not taken for anyone else's (product.ts and DevShell probe after it does).
  T = await probe(null, { '/live': {}, '/me': RECORD });
  assert.equal(T.reads[0], '/live');
});

test('DevShell starts nothing of the pages for anyone who is not an administrator, whatever the gate draws', () => {
  const shell = read('pages/DevShell.vue');
  const mounted = shell.slice(shell.indexOf('  async mounted() {'), shell.indexOf('\n  },\n', shell.indexOf('  async mounted() {')));
  const end = mounted.indexOf('if (!admin || this.install.noAccess || this.install.drawerOnly || this.unmounted) {\n      return;\n    }');

  assert.ok(end > 0);
  assert.match(mounted.slice(0, end), /const admin = await whenAdminKnown\(\)\.catch\(\(\) => true\);/);
  // Before it, only the probe and the phone check, which asks nothing.
  for (const start of ['followAssistant()', 'registerAskHost()', 'watchSetupStatus(', 'watchApi(', 'socketsWork()', 'setInterval(', 'currentOwner()', 'readLab()', 'loadAnswered()']) {
    assert.ok(mounted.indexOf(start) > end, `${ start } only after it`);
  }
  assert.deepEqual(mounted.slice(0, end).match(/\b[a-zA-Z]+\(/g).filter((c) => !['mounted(', 'whenAdminKnown(', 'catch(', 'probeDevApiHealth(', 'onNarrowChange('].includes(c)), [], 'nothing else is called first');
});

test('the drawer\'s sign-in and setup read the person\'s own sign-ins, GET /me/usage, never the cluster\'s health', async() => {
  const signin = read('agent-signin.ts');
  const run = async(admin) => {
    const T = { reads: [], answers: { '/me/usage': { cli: { claude: { state: 'signed-out' } }, plans: {} }, '/system/health': { ok: true } } };
    const mod = await sandbox([
      `const installState = { admin: ${ JSON.stringify(admin) } };`,
      `export ${ slice(signin, 'async function signinHealthRead(') }`,
    ], T);

    return { T, health: await mod.signinHealthRead(1000) };
  };

  for (const admin of [false, null]) {
    const { T, health } = await run(admin);

    assert.deepEqual(T.reads, ['/me/usage'], String(admin));
    assert.deepEqual(health, { cli: { claude: { state: 'signed-out' } } }, 'the shape signinNeeded reads');
  }
  assert.deepEqual((await run(true)).T.reads, ['/system/health']);
  // Both of the flow's reads go through it.
  assert.match(signin, /health: \(\) => signinHealthRead\(15_000\),/);
  assert.match(signin, /await signinHealthRead\(10_000\)\.catch\(\(\) => null\)/);
  assert.equal((signin.match(/\/system\/health`/g) || []).length, 1, 'one place asks it, behind the check');

  // The setup the drawer's requireSetup follows: its health, and the workspaces and shared-browser reads it no longer makes.
  const setup = read('setup-status.ts');
  const watched = async(admin) => {
    const T = { reads: [], watched: [], answers: { '/me/usage': { cli: { claude: { state: 'signed-in' } } } } };
    const mod = await sandbox([
      'const sources: Json = { health: undefined };',
      `const whenAdminKnown = () => Promise.resolve(${ JSON.stringify(admin) });`,
      'const watchApi = (path: string, cb: (v: Json) => void, o: Json = {}) => { T.watched.push(path); if (o.read) { o.read().then(cb); } };',
      `export ${ slice(setup, 'function watchHealth(): void {') }`,
      'export { sources };',
    ], T);

    mod.watchHealth();
    await new Promise((resolve) => setTimeout(resolve, 10));

    return { T, sources: mod.sources };
  };
  const person = await watched(false);

  assert.deepEqual(person.T.watched, ['/me/usage']);
  assert.deepEqual(person.sources.health, { cli: { claude: { state: 'signed-in' } } });
  assert.deepEqual((await watched(true)).T.watched, ['/system/health']);
  assert.match(slice(setup, 'function readSources(): Promise<void> {'), /if \(installState\.devApiReachable && installState\.admin === true\) \{\n\s+const workspaces = await devFetch\(`\$\{ DEV_API \}\/workspaces`/);
  assert.match(setup, /const session = installState\.admin === true \? await devFetch\(`\$\{ DEV_API \}\/github\/session`/);
  assert.ok(!/watchApi\('\/system\/health'/.test(slice(setup, 'function follow(): void {')), 'follow starts it only through watchHealth');
});

test('the new conversation sheet offers each CLI\'s own to anyone but an administrator, and asks dev-api nothing', async() => {
  const defaults = read('launch-defaults.ts');
  const run = async(admin) => {
    const T = { reads: [] };
    const mod = await sandbox([
      `import { launchDefaultsOf } from ${ href('launch-options.mjs') };`,
      `const installState = { admin: ${ JSON.stringify(admin) } };`,
      'const devApi = async(path: string) => { T.reads.push(path); return {}; };',
      'const readPrefs = async() => ({ cli: \'agy\' });',
      'let held: Promise<Json> | null = null;',
      'let choices: Promise<Json> | null = null;',
      slice(defaults, 'const NO_CHOICES = ', ';\n'),
      slice(defaults, 'export function readAgentDefaults('),
      slice(defaults, 'export function readAgentChoices('),
    ], T);

    return { T, d: await mod.readAgentDefaults(), c: await mod.readAgentChoices() };
  };
  const person = await run(false);

  assert.deepEqual(person.T.reads, []);
  assert.equal(person.d.cli, 'agy', 'the CLI their preferences name');
  assert.deepEqual(person.c.claude, { models: [], efforts: [], modes: [] });
  assert.deepEqual((await run(true)).T.reads, ['/agent-defaults', '/agent-defaults/choices']);
});

test('the bell, the release notice, housekeeping, the node\'s numbers and Finish are an administrator\'s', async() => {
  // The release notice: Rancher's index for everyone, dev-api's /live only for an administrator.
  const notice = read('release-notice.ts');
  const looks = async(admin) => {
    const T = { reads: [] };
    const mod = await sandbox([
      `const installState = { admin: ${ JSON.stringify(admin) } };`,
      'const releaseNotice: Json = { installed: null, release: null };',
      'const LIVE_EVERY = 4;',
      'let ticks = 0;',
      `export ${ slice(notice, 'async function look(): Promise<void> {') }`,
    ], T);

    for (let i = 0; i < 8; i++) {
      await mod.look();
    }

    return T.reads;
  };

  assert.deepEqual(await looks(false), Array(8).fill('/v1/uiplugins'));
  assert.equal((await looks(true)).filter((p) => p === '/live').length, 2);

  // Housekeeping: neither asked for nor done by the page of anyone else.
  const api = read('api.ts');
  const T = { reads: [] };
  const mod = await sandbox([
    'const installState = { admin: false };',
    `export ${ slice(api, 'export async function runHousekeepingFallback(').replace(/^export /, '') }`,
  ], T);

  await mod.runHousekeepingFallback([{ name: 'w1' }]);
  assert.deepEqual(T.reads, []);

  // The bell's documents, the footer's node numbers and the drawer's Finish face: behind the check.
  assert.match(read('inbox.ts'), /const whenUp = \(up: boolean\) => \{\n\s+if \(!up \|\| watching \|\| installState\.admin !== true\) \{/);
  assert.match(read('inbox.ts'), /vueWatch\(\(\) => installState\.devApiReachable && installState\.admin === true, whenUp, \{ immediate: true \}\);/);
  // Once the shell has answered (N=45: isAdminUser before the schemas load threw, and the hook stopped there).
  assert.match(read('components/UsageMeters.vue'), /whenAdminKnown\(\)\.then\(\(admin\) => \{\n\s+if \(!admin \|\| this\.gone\) \{\n\s+return;\n\s+\}\n\s+this\.stopStats = watch\('\/system\/stats'/);
  const panel = read('components/AgentPanel.vue');

  assert.match(panel, /<SetupAction\n\s+v-if="whoseCopy\.face && admin"/);
  assert.match(slice(panel, '    finishFromPanel() {', '\n    },\n'), /if \(DRAWER_PREVIEW \|\| !isAdminUser\(this\.\$store\.getters\)\) \{\n\s+return;/);
});
