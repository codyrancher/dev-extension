// Multi-user phase 2 (design review R4-M1, phase2-captures-w2.md Round 4; phase2-checks.md N=21): someone with no road to
// Workbench, refused /live and GET /me by Rancher before dev-api sees them (B, a standard user), gets one can't-open
// state on every Workbench page and in the agent panel, with nothing read after the answer that decided it; and the
// gate, which holds the pages exactly when it has something to draw, is never a blank page.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { gateView } from '../gate-view.mjs';
import { meRecordPanel, meRecordPanelCopy, ME_RECORD_NO_ACCESS } from '../me-record.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');
const TITLE = 'You can\'t open Workbench';
const DESCRIPTION = 'Ask one of this Rancher\'s administrators to give you access.';

/** Every state the gate's inputs can be in, as far as they change its view. */
function* states() {
  const phases = ['idle', 'needs-consent', 'bootstrapping', 'upgrading', 'ready', 'degraded', 'needs-admin', 'needs-finish'];

  for (const preview of ['', 'progress', 'consent', 'checks-running', 'down', 'finish', 'finish-member', 'ready', 'ready-setup', 'removing', 'removed', 'notice', 'remove-review', 'no-access', 'drawer', 'nope']) {
    for (const phase of phases) {
      for (const admin of [true, false, null]) {
        for (const checked of [true, false]) {
          for (const [noAccess, drawerOnly] of [[false, false], [true, false], [false, true], [true, true]]) {
            for (const [readyCard, setupStartedAt, setupDoneAt, removalActive, removalDone] of [[false, 0, 0, false, false], [true, 0, 0, false, false], [false, 5, 0, false, false], [false, 5, 9, false, false], [false, 0, 0, true, false], [false, 0, 0, false, true]]) {
              yield {
                preview, phase, admin, checked, noAccess, drawerOnly, readyCard, setupStartedAt, setupDoneAt, removalActive, removalDone,
              };
            }
          }
        }
      }
    }
  }
}

test('the gate holds the pages exactly when it has something to draw: every view it can answer is drawn, so it is never blank', () => {
  const shell = read('pages/DevShell.vue');
  const setup = read('components/setup/ClusterSetup.vue');
  const views = new Set();

  for (const s of states()) {
    views.add(gateView(s));
    views.add(gateView({ ...s, page: true }));
  }
  views.delete('');
  // DevShell's rule is gate-view.mjs's, and it holds the pages when, and only when, the view is not ''.
  assert.match(shell, /gate\(\) \{\n\s+return gateView\(\{\n\s+preview: this\.setupPreview, noAccess: this\.install\.noAccess, drawerOnly: this\.install\.drawerOnly, phase: this\.install\.phase, admin: this\.install\.admin, checked: this\.install\.checked, readyCard: this\.install\.readyCard, setupStartedAt: this\.install\.setupStartedAt, setupDoneAt: this\.install\.setupDoneAt, removalActive: this\.removal\.active, removalDone: this\.removal\.done,\n\s+\}\);/);
  assert.match(shell, /blockingSetup\(\) \{\n\s+return this\.gate !== '';\n\s+\}/);
  assert.match(setup, /view\(\) \{\n\s+return gateView\(\{\n\s+preview: this\.preview, noAccess: this\.install\.noAccess, phase: this\.install\.phase, admin: this\.install\.admin, checked: this\.install\.checked, readyCard: this\.install\.readyCard, setupStartedAt: this\.install\.setupStartedAt, setupDoneAt: this\.install\.setupDoneAt, removalActive: this\.removal\.active, removalDone: this\.removal\.done, page: this\.page,\n\s+\}\);/, 'ClusterSetup\'s card is the same rule');
  // Each view has its drawing: two in DevShell's frame, the rest ClusterSetup's cards.
  const gate = shell.slice(shell.indexOf('v-if="blockingSetup"'), shell.indexOf('<RouterView v-else />'));

  assert.match(gate, /v-if="gate === 'no-access'"[\s\S]*?<UiEmptyState[\s\S]*?<UiLoading\n\s+v-else-if="gate === 'checking'"[\s\S]*?<Box\n\s+v-else\n[\s\S]*?<ClusterSetup :preview="setupPreview" \/>/);
  for (const view of views) {
    if (view === 'no-access' || view === 'checking' || view === 'drawer') {
      continue;
    }
    assert.match(setup, new RegExp(`v-(else-)?if="view === '${ view }'"`), `ClusterSetup draws ${ view }`);
  }
  assert.deepEqual([...views].sort(), ['blocked', 'checking', 'consent', 'drawer', 'finish', 'no-access', 'notice', 'progress', 'ready', 'remove-review', 'removed', 'removing']);
  // The one way in before (N=21): a `?setup-gate=` the gate does not know held the page with nothing in it. Now it
  // changes nothing.
  assert.equal(gateView({ preview: 'nope', phase: 'ready', admin: true, checked: true }), '');
  assert.equal(gateView({ preview: 'nope', phase: 'needs-finish', admin: true, checked: true }), 'finish');
});

test('no access: the one state on every Workbench page, before Finish and after, whatever else the page knows', () => {
  for (const s of states()) {
    if (s.preview && s.preview !== 'nope') {
      continue;
    }
    assert.equal(gateView({ ...s, noAccess: true }), 'no-access', JSON.stringify(s));
  }
  // Every Workbench route is a child of DevShell, whose RouterView is drawn only when the gate does not hold.
  const routes = read('routing/index.ts');
  const children = routes.slice(routes.indexOf('component: DevShell,'));

  for (const page of ['MyWork', 'Tools', 'Settings', 'StrataNote', 'Strata', 'WorkspaceDetail', 'WorkspacesPage', 'Setup', 'Home']) {
    assert.match(children, new RegExp(`component: *${ page },`), `${ page } is drawn inside DevShell`);
  }
  assert.equal(routes.match(/component: *DevShell\b/g).length, 1, 'one shell, every page under it');
  // Its frame and words: no bar, nav, bell or footer (AppShell bare), the gate's 640px frame, the lock, one way out.
  const shell = read('pages/DevShell.vue');
  const state = shell.slice(shell.indexOf('v-if="gate === \'no-access\'"'), shell.indexOf('</Box>', shell.indexOf('v-if="gate === \'no-access\'"')));

  assert.match(shell, /<AppShell\n\s+:bare="blockingSetup"/);
  assert.match(shell, /v-if="!narrow && !blockingSetup"\n\s+#footer/);
  assert.match(state, /fill\n\s+center\n\s+pad="6"\n\s+max-width="640px"/);
  assert.match(state, /<UiEmptyState\n\s+icon="icon-lock"\n\s+title="You can't open Workbench"\n\s+:description="noAccessWords\.description"\n\s+fill\n/);
  assert.match(state, /<UiSplitButton\n\s+variant="primary"\n\s+:options="\[\{ id: 'back', label: 'Back to Rancher' \}\]"\n\s+label="Back to Rancher"\n\s+testid="dev-no-access-back"\n\s+@pick="toRancher"/);
  assert.doesNotMatch(state, /UiLoading|UiLink|<ClusterSetup/, 'no loader, and the way out said once');
  assert.equal(ME_RECORD_NO_ACCESS.title, TITLE);
  assert.equal(ME_RECORD_NO_ACCESS.description, DESCRIPTION);
  // On a phone the empty state's actions go full width to the foot (UiEmptyState's `fill`).
  assert.match(read('ui/base/UiEmptyState.vue'), /@media \(max-width: 760px\) \{\n\s+\.ui-empty--fill \{[\s\S]*?\.ui-empty__actions \{\n\s+flex-direction: column;\n\s+align-self:\s+stretch;\n\s+margin-top:\s+auto;/);
});

test('checking: a page that is not an administrator\'s is held until dev-api says, and always ends; an administrator\'s never waits', () => {
  assert.equal(gateView({ phase: 'idle', admin: false, checked: false }), 'checking');
  // It ends in one of the states R4-M1 names: no access, the Finish card's second form, `needs-admin`, or the pages.
  assert.equal(gateView({ phase: 'idle', admin: false, checked: true, noAccess: true }), 'no-access');
  assert.equal(gateView({ phase: 'needs-finish', admin: false, checked: true }), 'finish');
  assert.equal(gateView({ phase: 'needs-admin', admin: false, checked: true }), 'blocked');
  assert.equal(gateView({ phase: 'ready', admin: false, checked: true }), '');
  // An administrator's page, or one whose answer is not in yet, draws as it did (the person, 2026-12-07: never held on a
  // guess).
  for (const admin of [true, null]) {
    assert.equal(gateView({ phase: 'idle', admin, checked: false }), '', String(admin));
  }
  // Every probe ends by marking it checked (install-state.ts), so the hold always lifts.
  const state = read('install-state.ts');

  assert.match(state, /export function markDevApiReachable\(reachable: boolean, status = 0\) \{\n\s+installState\.devApiReachable = reachable;\n\s+installState\.devApiStatus = reachable \? 0 : status;\n\s+installState\.checked = true;/);
  assert.match(state, /export function markNoAccess\(\) \{\n\s+installState\.noAccess = true;\n\s+markDevApiReachable\(false, 403\);\n\}/);
});

/**
 * api.ts's probeDevApiHealth and readMe as they ship, over a tab's answers by path. Answers what it marked and what it
 * read, in order.
 */
async function probeWith(answers) {
  const api = read('api.ts');
  const slice = (head, end = '\n}\n') => api.slice(api.indexOf(head), api.indexOf(end, api.indexOf(head)) + end.length);
  const T = { marks: [], reads: [], answers };
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mu-p2-no-access-')), 'probe.ts');

  globalThis.muP2NoAccess = T;
  fs.writeFileSync(file, [
    `import { meRecordFinishForm } from ${ JSON.stringify(pathToFileURL(path.join(here, '..', 'me-record.mjs')).href) };`,
    'type Json = any;',
    'type MeRecord = any;',
    'const T = (globalThis as any).muP2NoAccess;',
    'const DEV_API = \'/api\';',
    'const reactive = <O>(o: O): O => o;',
    'const installState = { finish: \'\', noAccess: false };',
    'const markFinish = (form: string) => T.marks.push([\'finish\', form]);',
    'const markDevApiReachable = (ok: boolean, status = 0) => T.marks.push(ok ? [\'reachable\', true] : [\'reachable\', false, status]);',
    'const markNoAccess = () => { installState.noAccess = true; T.marks.push([\'no-access\']); };',
    // R2's probe reads an administrator's health when GET /me says nothing; nothing here needs it.
    'const finishOfHealth = () => \'\';',
    'const devFetch = async(url: string) => { const path = url.slice(DEV_API.length); T.reads.push(path); const a = T.answers[path];',
    '  if (a && a.fail) { throw Object.assign(new Error(\'HTTP \' + a.fail), { status: a.fail }); }',
    '  return a; };',
    slice('export const meNow = reactive<', '\nlet meReading: Promise<MeRecord | null> | null = null;\n'),
    slice('export async function readMe('),
    slice('export async function probeDevApiHealth('),
  ].join('\n'));
  await (await import(pathToFileURL(file).href)).probeDevApiHealth();
  fs.rmSync(path.dirname(file), { recursive: true, force: true });

  return T;
}

test('the probe: /live and GET /me both refused is no access, and nothing else is read; any other answer is as before', async() => {
  const cases = [
    // B: Rancher refuses both at the aggregator.
    ['B, no access', { '/live': { fail: 403 }, '/me': { fail: 403 } }, [['no-access']], ['/live', '/me']],
    // GET /me failing some other way: today's refusal, not the no-access state (R4-M1's last state).
    ['GET /me failing', { '/live': { fail: 403 }, '/me': { fail: 503 } }, [['reachable', false, 403]], ['/live', '/me']],
    // dev-api not answering: GET /me is not asked; product.ts holds a non-administrator's page on it (`needs-admin`).
    ['not answering', { '/live': { fail: 503 } }, [['reachable', false, 503]], ['/live']],
    // An administrator: as before.
    ['admin', { '/live': {}, '/me': { owner: 'local---u-mg272' } }, [['finish', ''], ['reachable', true]], ['/live', '/me']],
    ['admin, waiting on Finish', { '/live': {}, '/me': { owner: 'local---u-mg272', finish: 'needed' } }, [['finish', 'needed'], ['reachable', true]], ['/live', '/me']],
  ];

  for (const [why, answers, marks, reads] of cases) {
    const T = await probeWith(answers);

    assert.deepEqual(T.marks, marks, why);
    assert.deepEqual(T.reads, reads, why);
  }
});

test('nothing is read after the answer that decided it: the shell starts nothing, no page is drawn, and the panel reads nothing', () => {
  const shell = read('pages/DevShell.vue');
  const mounted = shell.slice(shell.indexOf('  async mounted() {'), shell.indexOf('\n  },\n', shell.indexOf('  async mounted() {')));

  // Before anything else: a page that is not an administrator's waits for the probe's answer (product.ts asks it too,
  // and GET /me is read once), and with no access returns before any watcher, read or socket is started.
  // Since decision 17 (phase 3) a page that is not an administrator's starts nothing of the pages whatever the answer.
  assert.match(mounted, /^ {2}async mounted\(\) \{\n(\s+\/\/[^\n]*\n)+\s+const admin = await whenAdminKnown\(\)\.catch\(\(\) => true\);\n\n\s+if \(!admin && !this\.install\.checked\) \{\n\s+await probeDevApiHealth\(\);\n\s+\}\n(\s+\/\/[^\n]*\n)+\s+if \(!admin && !this\.unmounted\) \{\n\s+this\.stopNarrow = onNarrowChange\(\(narrow\) => \{\n\s+this\.narrow = narrow;\n\s+\}\);\n\s+\}\n\s+if \(!admin \|\| this\.install\.noAccess \|\| this\.install\.drawerOnly \|\| this\.unmounted\) \{\n\s+return;\n\s+\}\n/);
  const first = mounted.indexOf('if (!admin || this.install.noAccess || this.install.drawerOnly || this.unmounted) {');

  for (const start of ['followAssistant()', 'watchSetupStatus(', 'watchApi(', 'pageVisit()', 'loadAnswered()', 'currentOwner()', 'socketsWork()', 'setInterval(', 'readLab()', 'watchInterruptDuty(']) {
    assert.ok(mounted.indexOf(start) > first, `${ start } only after it`);
  }
  // The health probe asks nothing again either, should no access come after the shell started.
  assert.match(shell, /\/\/ No access is an end \(R4-M1\): nothing is asked again\.\n\s+if \(this\.install\.noAccess\) \{\n\s+return;\n\s+\}/);
  // No page is drawn, so none reads: the pages are DevShell's RouterView, drawn only when the gate holds nothing.
  assert.match(shell, /<RouterView v-else \/>/);
  // The agent panel, which opens over any Rancher page outside DevShell: the same words, nothing of the Assistant drawn
  // or followed.
  const panel = meRecordPanel({ me: null, known: true, tried: true, noAccess: true });

  assert.equal(panel.state, 'no-access');
  assert.deepEqual(meRecordPanelCopy(panel), { tone: 'info', line: TITLE, fix: DESCRIPTION });
  assert.equal(meRecordPanel({ preview: 'no-access' }).state, 'no-access', 'its preview, for the capture');
  assert.equal(meRecordPanel({ me: null, known: true, tried: true }).state, 'own', 'no record and no refusal: today\'s panel');
  const agentPanel = read('components/AgentPanel.vue');

  assert.match(agentPanel, /noAccess: this\.install\.noAccess,/);
  assert.match(agentPanel, /if \(ME_RECORD_PANEL_PREVIEWS\.includes\(DRAWER_PREVIEW\) \|\| this\.whose\.state === 'no-access'\) \{\n\s+return;/, 'nothing followed or read');
  assert.match(agentPanel, /v-if="whoseCopy"[\s\S]*?v-else-if="agentOwn"/, 'its line in place of the Assistant\'s feed');
  // The designer's answer (Round 4, "the panel's tab for B"): the tab is "Workbench", with no count and no options menu;
  // only × stays, and the body holds the two lines with no button (the copy has no face).
  assert.match(agentPanel, /noAccess\(\) \{\n\s+return this\.whose\.state === 'no-access';\n\s+\}/);
  assert.match(agentPanel, /firstTabLabel\(\) \{\n\s+return this\.noAccess \? 'Workbench' : 'Assistant';/);
  assert.match(agentPanel, /data-testid="assistant-tab"\n\s+>\n\s+\{\{ firstTabLabel \}\}/, 'the tab says it');
  assert.match(agentPanel, /:name="ASSISTANT_TAB"\n\s+:label="firstTabLabel"/, 'and its name says it too');
  assert.match(agentPanel, /<UiBadge\n\s+v-if="feedView\.badge\.count && !noAccess"/, 'no count');
  assert.match(agentPanel, /<SMenu\n\s+v-if="!noAccess"\n\s+:items="menuItems"/, 'no options menu');
  assert.match(agentPanel, /<UiIconButton\n\s+icon="icon-close"[\s\S]*?data-testid="agent-panel-close"/, 'the × stays, drawn for everyone');
  assert.equal(meRecordPanelCopy(panel).face, undefined, 'no button in the body');
  assert.match(agentPanel, /<SetupAction\n\s+v-if="whoseCopy\.face && admin"/);
});
