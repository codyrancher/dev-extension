// Multi-user phase 1, the designer's review (designs/multi-user/reviews/phase1-design.md, "What must change"):
//
// - 5.1: a workspace this person can't open (not here, refused, or no Installations to see) is one state, "You can't
//   open this workspace", with one way on, decided before main's start view; only no answer is "Waiting for <name> to
//   answer" (WorkspaceStart's F, which replaced "restarting"). The "no workspace" banner is gone.
// - 5.2: a note dev-api refuses (403) is "You can't open this note"; other failures keep Try again; an unused id still
//   opens the empty editor. Strata's reads stop on a refusal rather than retrying it for half a minute.
// - 5.3: UiEmptyState, filled, puts its actions full width at the bottom on a phone, inside its own media rule.
// - 7: once this Rancher has run R1 or later, Go back and the automatic rollback offer nothing older than R1, and the
//   sheet says so in a muted line. R1 is one constant (release-floor.mjs), tested at its boundary.
// - 1 (should fix): the Preview panel says "public" or "needs a login here" after its link, as the Share tab does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { workspaceLookupRefused, workspaceLookupStatus } from '../workspace-lookup.mjs';
import { RELEASE_PHASE1_R1, releasePhase1Floor, releasePhase1Keep } from '../release-floor.mjs';
import {
  releaseUpdatesView, releaseUpdatesFloorLine, releaseUpdatesForbidden, releaseUpdatesListed, RELEASE_UPDATES_PREVIEWS,
} from '../release-updates.mjs';
import { releaseUpdatesPreviewFacts } from '../release-updates-previews.mjs';
import { releaseTrackOf, RELEASE_TRACK_HISTORY } from '../release-track.mjs';
import { releaseVerifyRollbackTo } from '../dev-api/release-verify.mjs';
import { releaseInstallCompare } from '../release-install.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p1-design-review-'));

process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

/** A function or declaration of a source, from its head to the brace or line that closes it. */
function sliceOf(text, head, end = '\n}\n') {
  const at = text.indexOf(head);

  assert.ok(at >= 0, head);

  return text.slice(at, text.indexOf(end, at) + end.length);
}

/** A module written into the scratch directory and imported. */
let written = 0;

async function load(text, ext = 'mjs') {
  const file = path.join(dir, `m${ written++ }.${ ext }`);

  fs.writeFileSync(file, text);

  return import(pathToFileURL(file).href);
}

const url = (file) => pathToFileURL(path.join(PKG, file)).href;
/** The template of a single-file component. */
const templateOf = (text) => text.slice(text.indexOf('<template>'), text.lastIndexOf('</template>'));
const fail = (status) => Object.assign(new Error(`HTTP ${ status }`), { status });

// ── 5.1: the workspace page ─────────────────────────────────────────────────────────────────────

test('a failed Installation lookup is a refusal for a 403 or 404, or no Installations to see; anything else is no answer', () => {
  // Rancher's store rejects with the status in `_status`; devFetch with it in `status`; axios in `response.status`.
  assert.equal(workspaceLookupStatus(Object.defineProperty({}, '_status', { value: 403 })), 403);
  assert.equal(workspaceLookupStatus({ response: { status: 404 } }), 404);
  assert.equal(workspaceLookupStatus(fail(503)), 503);
  assert.equal(workspaceLookupStatus(new Error('Network Error')), 0);

  for (const refused of [Object.defineProperty({}, '_status', { value: 403 }), { response: { status: 404 } }, fail(403), fail(404)]) {
    assert.equal(workspaceLookupRefused(refused), true);
  }
  // A timeout, a dropped connection, a 5xx, too many requests: nobody answered, so the page waits.
  for (const unanswered of [new Error('Network Error'), Object.assign(new Error('aborted'), { name: 'AbortError' }), fail(500), fail(502), fail(503), fail(504), fail(408), fail(429), null, undefined]) {
    assert.equal(workspaceLookupRefused(unanswered), false, String(unanswered?.status ?? unanswered?.message));
  }
  // An ended session is the shell's to answer (it signs the person in again), not this workspace's refusal.
  assert.equal(workspaceLookupRefused(fail(401)), false);
  // No Installation type here at all is an answer whatever the lookup threw.
  assert.equal(workspaceLookupRefused(new Error('The appsplus.io types are not in this Rancher yet'), { canSeeInstallations: false }), true);
  assert.equal(workspaceLookupRefused(fail(503), { canSeeInstallations: false }), true);
});

/** WorkspaceDetail's refresh, run as it ships against stubbed lookups. */
async function pageRefresh() {
  const source = read('pages/WorkspaceDetail.vue');
  const refresh = sliceOf(source, '    async refresh({ quick = false } = {}) {', '\n    },\n');
  const mod = await load([
    `import { workspaceLookupRefused } from '${ url('workspace-lookup.mjs') }';`,
    'export const stubs = {};',
    'const getWorkspace = (...a) => stubs.getWorkspace(...a);',
    'const workspaceInstance = (...a) => stubs.workspaceInstance(...a);',
    'const appsPlusAvailable = (...a) => stubs.appsPlusAvailable(...a);',
    'const workspaceFromInstance = (i) => ({ name: i.metadata.name, cluster: \'\' });',
    'const setCluster = () => {};',
    `export const methods = {\n${ refresh }};`,
  ].join('\n'));

  return async({ instance, appsPlus = true, shown = null }) => {
    Object.assign(mod.stubs, {
      getWorkspace:       async() => null,
      workspaceInstance:  async() => (instance instanceof Error || instance?._status ? Promise.reject(instance) : instance),
      appsPlusAvailable:  () => appsPlus,
    });
    // `polled`: whether the page goes on asking on its own (main's start poll), which a refusal must not.
    const page = {
      wsName: 'lte-x', $store: {}, workspace: shown, restarting: false, clusterGone: false, resolveCluster: async() => {}, polled: false,
    };

    page.pollWhileStarting = () => {
      page.polled = true;
    };
    await mod.methods.refresh.call(page);

    return { workspace: page.workspace, restarting: page.restarting, polled: page.polled };
  };
}

test('the workspace page: absent, refused or no Installations is "can\'t open"; only no answer is "restarting"', async() => {
  const refresh = await pageRefresh();
  const cantOpen = { workspace: null, restarting: false, polled: false };
  const restarting = { workspace: null, restarting: true, polled: true };
  const storeRefusal = (status) => Object.defineProperty(new Error('refused'), '_status', { value: status });

  assert.deepEqual(await refresh({ instance: null }), cantOpen, 'the lookup answered and found nothing');
  assert.deepEqual(await refresh({ instance: storeRefusal(403) }), cantOpen, 'Rancher refused the Installations (403)');
  assert.deepEqual(await refresh({ instance: new Error('The appsplus.io types are not in this Rancher yet'), appsPlus: false }), cantOpen, 'no Installations to see');
  assert.deepEqual(await refresh({ instance: new Error('Network Error') }), restarting, 'a dropped connection');
  assert.deepEqual(await refresh({ instance: storeRefusal(503) }), restarting, 'a 5xx');
  assert.deepEqual(await refresh({ instance: storeRefusal(504) }), restarting, 'a gateway timeout');
  // A workspace on screen that is then refused goes to the same state; one that misses a lookup stays and catches up.
  const shown = { name: 'lte-x', cluster: '' };

  assert.deepEqual(await refresh({ instance: storeRefusal(403), shown }), cantOpen);
  assert.deepEqual(await refresh({ instance: storeRefusal(503), shown }), { workspace: shown, restarting: true, polled: true });
  // The Installation answers while the namespace does not: drawn from the Installation, not "can't open".
  const fromInstance = await refresh({ instance: { metadata: { name: 'lte-x', labels: {} } } });

  assert.deepEqual(fromInstance, { workspace: { name: 'lte-x', cluster: '' }, restarting: false, polled: true });
});

test('the workspace page draws "can\'t open" with the review\'s words, one primary choice, and no "no workspace" banner', () => {
  const source = read('pages/WorkspaceDetail.vue');
  const template = templateOf(source);
  const head = '<Box\n    v-else-if="notYours || (!workspace && !(restarting && startInput))"';
  const state = sliceOf(template, head, '\n  </Box>\n');

  // Decided before the start view: with no workspace, only a lookup nobody answered (`restarting`, which refresh never
  // sets for a refusal) draws the start in its place, and that is F, "Waiting for <name> to answer". Absent, refused or
  // no Installations is this one state, whatever else the page holds (a refused start, a `?start-preview=`).
  assert.ok(template.indexOf('<WorkspaceStart') > template.indexOf(head), 'no start view is drawn before can\'t open is decided');
  assert.match(template, /\n  <\/Box>\n  <!--[^\n]*F\. -->\n  <WorkspaceStart\n    v-else-if="!workspace"\n    :input="startInput"\n  \/>/);
  // eslint-disable-next-line no-new-func
  const cantOpenWhen = new Function('workspace', 'restarting', 'startInput', 'notYours = false', `return ${ /v-else-if="([^"]+)"/.exec(head)[1] };`);

  for (const startInput of [null, { kind: 'start', name: 'lte-x', refused: { message: 'no' } }, { kind: 'start', name: 'lte-x', verdict: null }]) {
    assert.equal(cantOpenWhen(null, false, startInput), true, `refused or absent, with ${ JSON.stringify(startInput) }`);
  }
  assert.equal(cantOpenWhen(null, true, { kind: 'waiting', name: 'lte-x', since: 1 }), false, 'no answer waits, as F');
  // Multi-user phase 2 (P2.13 part 2): someone else's is the same state, whatever else the page holds.
  assert.equal(cantOpenWhen({ name: 'lte-x' }, true, { kind: 'waiting', name: 'lte-x', since: 1 }, true), true, 'someone else\'s');
  assert.match(sliceOf(source, '    startInput() {', '\n    },\n'), /if \(this\.restarting && \(!this\.workspace \|\| this\.notReady\)\) \{\n\s+return \{ kind: 'waiting', name, since: this\.restartingSince \};/);
  assert.doesNotMatch(source, /is restarting`/);
  const cantOpen = sliceOf(state, '<UiEmptyState\n', '</UiEmptyState>');

  assert.match(cantOpen, /\n\s+icon="icon-folder"\n/);
  assert.match(cantOpen, /\n\s+title="You can't open this workspace"\n/);
  assert.match(cantOpen, /\n\s+description="It isn't here, or it isn't yours\."\n/);
  assert.match(cantOpen, /\n\s+fill\n/);
  assert.match(cantOpen, /<template #actions>\s+<UiSplitButton\n\s+variant="primary"\n\s+:options="\[\{ id: 'workspaces', label: 'Go to your workspaces', icon: 'icon-folder' \}\]"\n\s+label="Go to your workspaces"[\s\S]*@pick="goToWorkspaces"\n\s+>\n\s+Go to your workspaces\n\s+<\/UiSplitButton>/);
  assert.doesNotMatch(source, /There is no workspace called/);
  assert.doesNotMatch(source, /may have been deleted\./);
  // The way on is the Workspaces page; inside the modal, the route change closes it (WorkspaceModal's own rule).
  assert.match(sliceOf(source, '    goToWorkspaces() {', '\n    },\n'), /this\.\$router\.push\(\{ name: WORKSPACES_ROUTE, params: \{ product: DEV_PRODUCT, cluster: BLANK_CLUSTER \} \}\)/);
  assert.match(read('components/WorkspaceModal.vue'), /'\$route\.fullPath'\(\) \{\n\s+this\.routed = true;\n\s+this\.\$emit\('close', 'route'\);/);
});

// ── 5.2: the note page ──────────────────────────────────────────────────────────────────────────

/** NoteView's load, run as it ships against a stubbed read. */
async function noteLoad() {
  const source = read('components/strata/NoteView.vue');
  const body = sliceOf(source, 'async function load() {');
  const mod = await load([
    'export const stubs: any = {};',
    'const ref = (value: any) => ({ value });',
    'const unreadable = ref(\'\'); const cantOpen = ref(false); const isNew = ref(false); const loaded = ref(false);',
    'const wasDeleted = ref(false); const highlightLineKey = ref(null);',
    'const route = ref({ query: {} }); const props = { noteId: \'n1\' };',
    'const NO_SUCH_NOTE = \'No such note.\';',
    'const loadStrata = async() => {};',
    'const api = { getNote: (id: string) => stubs.getNote(id) };',
    'const take = (note: any) => { stubs.taken = note; };',
    'const notesStore = { upsert() {} };',
    sliceOf(source, 'function asksNew(): boolean {'),
    body,
    'export { load };',
    'export const state = () => ({ unreadable: unreadable.value, refused: cantOpen.value, isNew: isNew.value, loaded: loaded.value });',
    // The page keys the view by the note's id, so each open starts from nothing.
    'export const reset = (query: any) => { unreadable.value = \'\'; cantOpen.value = false; isNew.value = false; loaded.value = false; route.value = { query }; };',
  ].join('\n'), 'ts');

  return async(getNote, query = {}) => {
    mod.reset(query);
    mod.stubs.getNote = getNote;
    await mod.load();

    return mod.state();
  };
}

test('the note page: a 403 is "can\'t open"; other failures keep Try again; an unused id opens the empty editor only as a new note', async() => {
  const run = await noteLoad();

  assert.deepEqual(await run(async() => Promise.reject(fail(403))), {
    unreadable: '', refused: true, isNew: false, loaded: false,
  }, 'refused, whether or not the note is there');
  assert.deepEqual(await run(async() => Promise.reject(Object.assign(new Error('No such note.'), { status: 404 })), { new: '1' }), {
    unreadable: '', refused: false, isNew: true, loaded: true,
  }, 'an unused id with New note\'s `new=1`: the empty editor, as a new note starts');
  // Multi-user phase 2 (P2.13 part 2): without `new=1` it is somebody else's, or gone, and "can't open" too.
  assert.deepEqual(await run(async() => Promise.reject(Object.assign(new Error('No such note.'), { status: 404 }))), {
    unreadable: '', refused: true, isNew: false, loaded: false,
  }, 'an unknown id without `new=1`');
  assert.deepEqual(await run(async() => Promise.reject(fail(503))), {
    unreadable: 'HTTP 503', refused: false, isNew: false, loaded: false,
  }, 'no answer: the error and Try again');
  assert.deepEqual(await run(async() => ({ title: 't', content: 'c', label_ids: [], pinned: 0 })), {
    unreadable: '', refused: false, isNew: false, loaded: true,
  });
});

test('the note page draws "can\'t open" with the review\'s words, before Try again, and no Strata banner over it', () => {
  const source = read('components/strata/NoteView.vue');
  const template = templateOf(source);
  const refusedAt = template.indexOf('v-else-if="cantOpen"');
  const unreadableAt = template.indexOf('v-else-if="unreadable"');
  const cantOpen = sliceOf(template, '<UiEmptyState\n    v-else-if="cantOpen"', '</UiEmptyState>');

  assert.ok(template.indexOf('v-if="loaded"') < refusedAt && refusedAt < unreadableAt, 'loaded, then refused, then the error with Try again');
  assert.match(cantOpen, /\n\s+icon="icon-file"\n\s+title="You can't open this note"\n\s+description="It isn't here, or it isn't yours\."\n\s+fill\n/);
  assert.match(cantOpen, /<UiSplitButton\n\s+variant="primary"\n\s+:options="\[\{ id: 'notes', label: 'Go to your notes', icon: 'icon-file' \}\]"\n\s+label="Go to your notes"[\s\S]*@pick="goToNotes"\n\s+>\n\s+Go to your notes\n\s+<\/UiSplitButton>/);
  assert.doesNotMatch(cantOpen, /strataProblem|UiBanner/);
  // Strata's error banner is drawn only inside the loaded note, which a refused one never is.
  assert.ok(template.indexOf('v-if="strataProblem"') < refusedAt);
  assert.match(sliceOf(source, 'function goToNotes() {'), /router\.push\(listTo\);/);
  assert.match(source, /const listTo = \{ name: STRATA_ROUTE, params: \{ product: DEV_PRODUCT, cluster: BLANK_CLUSTER \} \};/);
  // The Try again state stays as it was for everything else.
  assert.match(template, /The note could not be read: \{\{ unreadable \}\}[\s\S]*@click="load"[\s\S]*Try again/);
});

test('Strata\'s reads give up at once on a refusal, and still wait out a dev-api that is rolling', async() => {
  const source = read('strata/api.ts');
  const mod = await load([
    'const PAUSES_MS = [0, 0, 0, 0, 0];',
    sliceOf(source, 'async function read<T>('),
    'export { read };',
  ].join('\n'), 'ts');
  const counting = (error) => {
    const calls = { n: 0 };

    return { calls, get: async() => { calls.n++; throw error; } };
  };

  for (const [error, n] of [[fail(403), 1], [fail(503), 6], [fail(404), 6]]) {
    const { calls, get } = counting(error);

    await assert.rejects(mod.read(get), (e) => e === error);
    assert.equal(calls.n, n, `HTTP ${ error.status }`);
  }
  const { calls, get } = counting(Object.assign(new Error('No such note.'), { status: 404 }));

  await assert.rejects(mod.read(get, (e) => e?.message === 'No such note.'));
  assert.equal(calls.n, 1, 'an answer `final` recognises is not retried either');
});

// ── 5.3: the primitive ──────────────────────────────────────────────────────────────────────────

test('UiEmptyState, filled, puts its actions full width at the bottom on a phone, in its own media rule', () => {
  const source = read('ui/base/UiEmptyState.vue');
  const style = source.slice(source.indexOf('<style'));
  const phone = sliceOf(style, '@media (max-width: 760px) {', '\n}\n');

  assert.match(phone, /\.ui-empty--fill \{\n\s+> :first-child \{ margin-top: auto; \}\n\n\s+\.ui-empty__actions \{\n\s+flex-direction: column;\n\s+align-self:\s+stretch;\n\s+margin-top:\s+auto;\n\s+\}\n\s+\}/);
  // Only the filled state: an inline empty state keeps its centered actions on a phone.
  assert.equal((phone.match(/ui-empty__actions/g) || []).length, 1);
  assert.match(phone, /^@media \(max-width: 760px\) \{\n {2}\.ui-empty--fill \{/);
  // Not in design/mobile.css, which is for the shell's own overrides.
  assert.doesNotMatch(read('design/mobile.css'), /ui-empty/);
  // The split button fills its row on a phone already, so the face takes the width the slot now has.
  assert.match(read('components/SplitButton.vue'), /@media \(max-width: 760px\) \{\n\s+\.split-btn \{\n\s+width: 100%;/);
});

// ── 7: Go back past phase 1 ─────────────────────────────────────────────────────────────────────

// main shipped 0.3.894 and 0.3.895 before phase 1 merged it, so phase 1's first release is 0.3.896.
const LAST_WITHOUT_PHASE1 = '0.3.895';
const step = (version, by) => {
  const [a, b, c] = version.split('.').map(Number);

  return `${ a }.${ b }.${ c + by }`;
};
const R1 = RELEASE_PHASE1_R1;
const BEFORE = step(R1, -1);
const AFTER = step(R1, 1);

test('R1 is one constant, later than the newest release without phase 1, and the floor starts exactly at it', () => {
  assert.match(R1, /^\d+\.\d+\.\d+$/);
  assert.ok(releaseInstallCompare(R1, LAST_WITHOUT_PHASE1) > 0, `R1 (${ R1 }) is later than ${ LAST_WITHOUT_PHASE1 }`);
  assert.equal(releasePhase1Floor([BEFORE]), '', 'the release before R1 holds nothing back');
  assert.equal(releasePhase1Floor([R1]), R1, 'R1 itself does');
  assert.equal(releasePhase1Floor([AFTER]), R1);
  assert.equal(releasePhase1Floor([BEFORE, '', null, 'later', AFTER]), R1, 'anything that is not a version is ignored');
  assert.equal(releasePhase1Floor([]), '');
  assert.deepEqual(releasePhase1Keep([AFTER, R1, BEFORE, '0.3.800'], R1), [AFTER, R1], 'R1 is offered; the one before it is not');
  assert.deepEqual(releasePhase1Keep([AFTER, R1, BEFORE], ''), [AFTER, R1, BEFORE], 'no floor keeps them all');
  // Named once: the page and the previews read it, and nothing else spells R1's number.
  for (const file of ['release-updates.mjs', 'release-updates.ts', 'release-updates-previews.mjs']) {
    assert.doesNotMatch(read(file), new RegExp(R1.replace(/\./g, '\\.')), file);
  }
});

/** An administrator's facts on `installed`, having run `ran` in turn, each verified; the index lists `listed`, oldest first. */
function factsOn(installed, ran, listed = ran) {
  const index = [...listed].reverse().map((version) => ({ version, rancherRange: '>= 2.10.0', boot: 'boot-a', summary: 's', created: '2026-12-01T00:00:00Z' }));
  const history = ran.map((version, k) => ({
    version, outcome: 'verified', at: `2026-12-0${ k + 1 }T00:00:00Z`, from: ran[k - 1] || '', why: '', by: '',
  }));

  return {
    role: 'admin', owner: false, ours: installed, installed, pluginSpec: installed, services: installed, rancher: 'v2.15.3', conversations: 0,
    repo: { read: true, gone: false, checkedAt: '', error: '', name: 'dev' },
    index,
    record: null,
    track: { verify: null, good: installed, history, listed, hold: '', holdBy: '' },
    pin: null,
    phase: 'ready',
    now: Date.parse('2026-12-09T00:00:00Z'),
  };
}

test('Go back offers nothing older than R1 once this Rancher has run R1 or later, and says so in one muted line', () => {
  const line = `Versions older than ${ R1 } aren't offered. Some of your workspaces, Ranchers and previews would stop working on them.`;

  assert.equal(releaseUpdatesFloorLine(R1), line);
  assert.deepEqual(releaseUpdatesForbidden([line]), [], 'no word a person on a public install does not read');

  // Before R1: as before, every version run here is offered.
  const before = releaseUpdatesView(factsOn(BEFORE, ['0.3.800', BEFORE]));

  assert.deepEqual(before.ranHere, ['0.3.800']);
  assert.equal(before.floored, '');

  // On the release after R1: R1 is offered, the release before it is not, and the line says why.
  const after = releaseUpdatesView(factsOn(AFTER, [BEFORE, R1, AFTER]));

  assert.deepEqual(after.ranHere, [R1]);
  assert.equal(after.backTo, R1);
  assert.equal(after.floored, line);
  assert.ok(after.caret.some((r) => r?.id === 'go-back' && r.version === R1));

  // On R1: nothing is left, so the caret has no Go back at all.
  const atR1 = releaseUpdatesView(factsOn(R1, [BEFORE, R1]));

  assert.deepEqual(atR1.ranHere, []);
  assert.equal(atR1.backTo, '');
  assert.ok(!atR1.caret.some((r) => r?.id === 'go-back'));

  // Run R1 once and gone back below it by hand: it ran here, so the floor still holds.
  const wentBelow = releaseUpdatesView(factsOn('0.3.800', ['0.3.790', R1, '0.3.800'], ['0.3.790', '0.3.800', R1]));

  assert.ok(!wentBelow.ranHere.includes('0.3.790'));

  // Between phase 1 releases, going back stays offered, with no line when nothing was held back.
  const later = releaseUpdatesView(factsOn(step(R1, 2), [R1, AFTER, step(R1, 2)]));

  assert.deepEqual(later.ranHere, [AFTER, R1]);
  assert.equal(later.floored, '');
});

test('the line and the chart site\'s own line both show when both apply', () => {
  // The index has dropped 0.3.700, which ran here, and R1 holds back BEFORE.
  const view = releaseUpdatesView(factsOn(AFTER, ['0.3.700', BEFORE, R1, AFTER], [BEFORE, R1, AFTER]));

  assert.match(view.dropped, /no longer on the chart site/);
  assert.match(view.floored, /^Versions older than /);
  assert.deepEqual(view.ranHere, [R1]);
});

test('the Go back sheet draws the line under the versions, after the chart site\'s, and only for a go-back', () => {
  const sheet = read('components/version/GoBackSheet.vue');
  const template = templateOf(sheet);

  assert.match(sheet, /floored: \{ type: String, default: '' \},/);
  assert.match(template, /data-testid="go-back-dropped"\n\s+>\n\s+\{\{ dropped \}\}\n\s+<\/UiText>\n\s+<UiText\n\s+v-if="floored"\n\s+size="sm"\n\s+tone="muted"\n\s+data-testid="go-back-floored"\n\s+>\n\s+\{\{ floored \}\}\n\s+<\/UiText>/);
  assert.match(read('components/version/VersionSheets.vue'), /:dropped="sheet\.props\.dropped"\n\s+:floored="sheet\.props\.floored"/);
  const ts = read('release-updates.ts');

  assert.match(ts, /floored: {6}id === 'finish-back' \? '' : view\?\.floored \|\| '',/);
});

test('the automatic rollback follows the rule: what a press writes as `listed` has nothing older than R1', async() => {
  const source = read('release-updates.ts');
  const mod = await load([
    `import { releaseTrackOf } from '${ url('release-track.mjs') }';`,
    `import { releaseUpdatesListed } from '${ url('release-updates.mjs') }';`,
    `import { releasePhase1Floor, releasePhase1Keep } from '${ url('release-floor.mjs') }';`,
    'type Json = any;',
    'export const updates: Json = { configMap: null, index: [] };',
    'export const releaseNotice: Json = { installed: \'\' };',
    'export let OUR_VERSION = \'\';',
    'export function setOurs(v: string) { OUR_VERSION = v; }',
    sliceOf(source, 'function listedNow('),
    'export { listedNow };',
  ].join('\n'), 'ts');
  const on = (installed, ran, index) => {
    mod.updates.configMap = { data: { [RELEASE_TRACK_HISTORY]: JSON.stringify(ran.map((version) => ({ version, outcome: 'verified', at: '2026-12-01T00:00:00Z', from: '' }))) } };
    mod.updates.index = index.map((version) => ({ version }));
    mod.releaseNotice.installed = installed;
    mod.setOurs(installed);
  };

  on(BEFORE, ['0.3.800', BEFORE], [R1, BEFORE, '0.3.800']);
  assert.equal(releaseTrackOf(mod.updates.configMap).history.length, 2);
  assert.deepEqual(mod.listedNow(BEFORE), releaseUpdatesListed([R1, BEFORE, '0.3.800']), 'before R1, nothing is held back');
  assert.deepEqual(mod.listedNow(R1), [R1], 'updating to R1 from a page that has it: only R1 and later');
  on(AFTER, [BEFORE, R1, AFTER], [AFTER, R1, BEFORE]);
  assert.deepEqual(mod.listedNow(step(R1, 2)), [AFTER, R1]);
  // dev-api's rollback picks from `listed`: with nothing at or after R1 to go to, it lands in "no earlier version".
  assert.equal(releaseVerifyRollbackTo({ version: R1, good: BEFORE, from: BEFORE, versions: [R1] }), '');
  assert.equal(releaseVerifyRollbackTo({ version: step(R1, 2), good: AFTER, from: AFTER, versions: mod.listedNow(step(R1, 2)) }), AFTER);
  // Each of the three writes of `listed` goes through it.
  assert.equal((source.match(/listedNow\(/g) || []).length, 4, 'defined once, called by Update, Go back and an update made on Rancher\'s page');
  assert.doesNotMatch(source.replace(sliceOf(source, 'function listedNow('), ''), /releaseUpdatesListed\(/);
});

test('two previews draw Go back around R1, for the captures: the line with R1 offered, and nothing left to offer', () => {
  assert.ok(RELEASE_UPDATES_PREVIEWS.includes('go-back-past-phase1'));
  assert.ok(RELEASE_UPDATES_PREVIEWS.includes('go-back-past-phase1-none'));
  const one = releaseUpdatesView(releaseUpdatesPreviewFacts('go-back-past-phase1', { now: Date.now() }));
  const none = releaseUpdatesView(releaseUpdatesPreviewFacts('go-back-past-phase1-none', { now: Date.now() }));

  assert.equal(one.state, 'current');
  assert.deepEqual(one.ranHere, [R1]);
  assert.equal(one.floored, releaseUpdatesFloorLine(R1));
  assert.ok(one.caret.some((r) => r?.id === 'go-back' && r.version === R1));
  assert.equal(none.state, 'current');
  assert.equal(none.backTo, '');
  assert.ok(!none.caret.some((r) => r?.id === 'go-back'));
});

// ── 1: the Preview panel ────────────────────────────────────────────────────────────────────────

test('the Preview panel says who its link opens for, in the Share tab\'s words, and drops the paragraph', () => {
  const panel = templateOf(read('components/WorkspacePreview.vue'));
  const share = templateOf(read('components/WorkspaceShare.vue'));
  const row = sliceOf(panel, '<Row\n          v-if="state.url && state.state === \'serving\'"', '\n        </Row>\n');

  assert.match(row, /<UiLink\n\s+:href="state\.url"\n\s+external\n\s+url\n\s+>[\s\S]*\{\{ state\.url \}\}[\s\S]*<\/UiLink>\n\s+<UiText\n\s+size="sm"\n\s+tone="muted"\n\s+data-testid="preview-link-reach"\n\s+>\n\s+\{\{ state\.host \? 'public' : 'needs a login here' \}\}\n\s+<\/UiText>/);
  assert.ok(share.includes("{{ stateOf(k.kind).host ? 'public' : 'needs a login here' }}"), 'the Share tab says it the same way');
  assert.doesNotMatch(panel, /Share the link\. It is on this Rancher/);
});

test('the Preview panel\'s link wraps inside a phone\'s width: UiLink `url` breaks anywhere and may shrink in its Row (phase1-captures.md, must-fix 1)', () => {
  const link = fs.readFileSync(path.join(PKG, 'ui/base/UiLink.vue'), 'utf8');
  const preview = fs.readFileSync(path.join(PKG, 'components/WorkspacePreview.vue'), 'utf8');

  assert.match(link, /url: \{\n\s+type: {4}Boolean,\n\s+default: false,\n\s+\},/);
  assert.equal(link.match(/'ui-link--url': url/g)?.length, 2, 'both the router link and the anchor');
  assert.match(link, /&--url \{\n\s+overflow-wrap: anywhere;\n\s+min-width: {5}0;\n\s+\}/);
  assert.match(preview, /<UiLink\n\s+:href="state\.url"\n\s+external\n\s+url\n\s+>/);
});
