// The workspace page's stage button: opening the pull request is what it says when nothing else waits on the person,
// not deleting the workspace; and until the pull request has been read its place is held rather than guessed at.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { actionButton, railActionId, railContextId } from '../action-registry.mjs';
import { stageFacts } from '../stage-facts.mjs';
import { identityQuoted } from '../workspace-identity.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const rail = fs.readFileSync(path.join(here, '..', 'components/WorkspaceRail.vue'), 'utf8');

/** One member of the rail, as a function to call on a stand-in `this`. */
function member(head, deps = {}) {
  const at = rail.indexOf(`\n    ${ head } {\n`);

  assert.ok(at >= 0, head);
  const body = rail.slice(at + 5, rail.indexOf('\n    },\n', at) + 6);

  return new Function(...Object.keys(deps), `return ({ ${ body } })["${ /(\w+)\(/.exec(head)[1] }"];`)(...Object.values(deps));
}

const deps = { actionButton, railActionId, railContextId, OPEN_PR: 'open-pr-view', actionsDoc: () => null };
const DELETE = { key: 'you:Delete the workspace', run: 'remove', label: 'Delete the workspace' };

/** The button at a stage that offers `actions` of its own, with the pull request's checks as `ci`. */
function button({ stage = 'review', pr = 7, actions = [DELETE], ci = { total: 3, failing: 0, pending: 0 } } = {}) {
  const status = { kind: 'fix', stage, pr };
  const actionFacts = stageFacts({ status, detail: { meta: { state: 'OPEN', author: 'dev', ci }, reviews: [] }, viewer: 'dev', repo: 'o/r' });

  return member('railButton()', deps).call({
    status, shown: stage, railVars: { prNumber: String(pr), workspace: 'w' }, actionFacts, actionLayout: { lead: { chosen: actions[0], actions } },
  });
}

test('in review with passing checks the button opens the pull request, and Delete is last in its caret', () => {
  const b = button();

  assert.equal(b.face?.label, 'Open the pull request');
  assert.deepEqual(b.items.map((i) => i.id), ['open-pr-view', 'delete-workspace']);
  assert.equal(button({ pr: 0 }).face, null, 'no pull request to open: nothing is put forward');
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
