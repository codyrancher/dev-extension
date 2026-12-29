// The workspace page's stage button: opening the pull request is what it says when nothing else waits on the person,
// not deleting the workspace; and until the pull request has been read its place is held rather than guessed at.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { actionButton, railActionId, railContextId } from '../action-registry.mjs';
import { goesTo } from '../own-next.mjs';
import { stageFacts } from '../stage-facts.mjs';
import { identityQuoted } from '../workspace-identity.mjs';
import { MEMBERS_ROW } from '../workspace-start-view.mjs';
import { compile, flush, mount, read, stub, Vue } from './sfc-mount-rig.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const rail = fs.readFileSync(path.join(here, '..', 'components/WorkspaceRail.vue'), 'utf8');

/** One member of the rail, as a function to call on a stand-in `this`. */
function member(head, deps = {}) {
  const at = rail.indexOf(`\n    ${ head } {\n`);

  assert.ok(at >= 0, head);
  const body = rail.slice(at + 5, rail.indexOf('\n    },\n', at) + 6);

  return new Function(...Object.keys(deps), `return ({ ${ body } })["${ /(\w+)\(/.exec(head)[1] }"];`)(...Object.values(deps));
}

const deps = {
  actionButton, railActionId, railContextId, goesTo, OPEN_PR: 'open-pr-view', OPEN_GITHUB: 'open-github', STEP: 'step:', STEP_RUNS: {}, MEMBERS_ROW, actionsDoc: () => null,
};
const DELETE = { key: 'you:Delete the workspace', run: 'remove', label: 'Delete the workspace' };

/** The button at a stage that offers `actions` of its own, with the pull request's checks as `ci`. */
function button({
  stage = 'review', pr = 7, actions = [DELETE], ci = { total: 3, failing: 0, pending: 0 }, canShare = false, doc = null, prSteps = null,
} = {}) {
  const status = { kind: 'fix', stage, pr };
  const actionFacts = stageFacts({ status, detail: { meta: { state: 'OPEN', author: 'dev', ci }, reviews: [] }, viewer: 'dev', repo: 'o/r' });

  return member('railButton()', { ...deps, actionsDoc: () => doc }).call({
    canShare, prSteps, status, shown: stage, railVars: { prNumber: String(pr), workspace: 'w' }, actionFacts, actionLayout: { lead: { chosen: actions[0], actions } },
  });
}

/** The caret of a drawn button, as the menu and as a phone's sheet: its rows by what they say, a line as `-`, one in red as `!`. */
async function caret(b) {
  const given = member('railGiven()', { identityQuoted }).call({ railButton: b, railVars: {}, busy: '', railDone: false, doneLabel: () => '', title: 'Menu stays open' });
  const said = [];

  for (const narrow of [false, true]) {
    const Button = compile('components/actions/ActionButton.vue', {
      defineAsyncComponent: () => stub('EditActionsModal'), loadActions: () => {}, NarrowMixin: { data: () => ({ narrow }) }, UiSplitButton: stub('UiSplitButton'), UiActionSheet: stub('UiActionSheet'),
    }, read('components/actions/ActionButton.vue').replace('export const', 'const'));
    const ref = Vue.ref(null);
    const at = mount(() => Vue.h(Button, { ref, button: b, ...given }));

    await flush();
    said.push((narrow ? ref.value.sheetItems : ref.value.menu).map((row) => (row.divider ? '-' : `${ row.danger ? '!' : '' }${ row.label }`)));
    at.unmount();
  }
  assert.deepEqual(said[0], said[1], 'the menu and the phone\'s sheet hold the same');

  return said[0];
}

test('in review with passing checks the button opens the pull request, and Delete is under the actions in red', async() => {
  const b = button();

  assert.equal(b.face?.label, 'Open the pull request');
  assert.deepEqual(b.items.map((i) => i.id), ['open-pr-view']);
  assert.deepEqual(await caret(b), ['!Delete the workspace', '-', 'Edit actions…'], 'the face is not among them');
  assert.deepEqual(await caret(button({ canShare: true, prSteps: { face: '', rows: [] } })), ['Open on GitHub', '-', 'Members', '!Delete the workspace', '-', 'Edit actions…'], 'the owner\'s has Members with it');
  assert.equal(button({ pr: 0 }).face, null, 'no pull request to open: nothing is put forward');
});

test('with no action left the last rows are all there is, with no line over them', async() => {
  const b = button({ pr: 0, canShare: true });

  assert.deepEqual([b.items, b.empty], [[], true]);
  assert.deepEqual(await caret(b), ['Members', '!Delete the workspace', '-', 'Edit actions…']);
});

test('merged, deleting it is what the button puts forward, and is not in the caret too', async() => {
  const b = button({ stage: 'merged', pr: 0, canShare: true });

  assert.equal(b.face?.id, 'delete-workspace');
  assert.deepEqual(await caret(b), ['Members', '-', 'Edit actions…']);
});

test('an order of the person\'s own is kept: Delete is where they put it, and Members has its place under it all', async() => {
  const { id } = button().context;
  const doc = { v: 1, contexts: { [id]: ['delete-workspace', 'open-pr-view'] } };

  assert.deepEqual(await caret(button({ canShare: true, doc })), ['!Delete the workspace', '-', 'Members', '-', 'Edit actions…']);
  assert.deepEqual(await caret(button({ doc: { v: 1, contexts: { other: ['delete-workspace'] } } })), ['!Delete the workspace', '-', 'Edit actions…'], 'an order of another place says nothing of this one');
});

test('Members and Delete are pressed from there as from anywhere: the sheet, and the row\'s own delete', async() => {
  const did = [];
  const run = member('async runRailAction(id)', { ...deps, actionPrompt: () => null });
  const lead = { actions: [] };
  const rail = { railButton: button({ canShare: true }), busy: '', actionLayout: { lead }, $emit: (what) => did.push(what), pickSplit: (...a) => did.push(a) };

  await run.call(rail, 'members');
  await run.call(rail, 'delete-workspace');
  assert.deepEqual(did, ['members', [lead, DELETE.key]]);
  await run.call({ ...rail, busy: 'merge' }, 'delete-workspace');
  assert.equal(did.length, 2, 'not while something else runs');
});

test('its press opens the pull request view here, and starts nothing', async() => {
  const did = [];
  const run = member('async runRailAction(id)', { ...deps, actionPrompt: () => null });

  await run.call({
    railButton: button(), busy: '', actionLayout: { lead: { actions: [] } }, showPullRequest: () => did.push('view'), pickSplit: (...a) => did.push(a), sendPrompt: (...a) => did.push(a),
  }, 'open-pr-view');
  assert.deepEqual(did, ['view']);
});

test('until what it is judged by is read the button holds its place, and a read that failed lets it go', () => {
  const reading = (over) => member('railReading()').call({ isViewer: false, columnRead: false, provisional: null, prDetail: null, status: { pr: 7 }, ...over });
  const named = { pr: 0 };

  assert.equal(reading(), true, 'the pull request is not read');
  assert.equal(reading({ prDetail: {} }), false);
  assert.equal(reading({ columnRead: true }), false, 'the read is over, whatever it found');
  assert.equal(reading({ status: named, provisional: named }), true, 'only what the name says');
  assert.equal(reading({ status: { pr: 0 }, provisional: named }), false, 'an issue has no pull request to wait for');
  assert.equal(reading({ isViewer: true }), false);

  const shown = (over) => member('railShown()').call({ isViewer: false, railReading: false, railButton: button(), ...over });

  assert.deepEqual([shown(), shown({ railReading: true }), shown({ isViewer: true })], [true, false, false]);
  assert.equal(shown({ railButton: button({ pr: 0 }) }), true, 'with only Delete left it is still there to press');
  assert.equal(shown({ railButton: { face: null, items: [], empty: false } }), false);
});

test('with nothing to put forward the button is the quiet one', () => {
  const of = (b) => member('railGiven()', { identityQuoted }).call({
    railButton: b, railVars: {}, busy: '', railDone: false, doneLabel: () => 'Done', title: 'Menu stays open', workspace: { name: 'w' },
  });
  const given = (b) => of(b).variant;

  assert.deepEqual([given(button()), given(button({ pr: 0 }))], ['primary', 'secondary']);
  assert.equal(of(button()).moreLabel, 'More actions for “Menu stays open”', 'its caret says the title, not the workspace\'s name');
});
