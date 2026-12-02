// The Workbench's views (workbench-views.mjs): GitHub's project filter syntax, matched against what a card shows.
// The filters are the team's own project views (rancher's UI Project Board, 2026-12-01).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseView, viewFacts, viewKeeps, viewId, projectViewLink, VIEW_KEYS,
} from '../workbench-views.mjs';

const BOARD = { url: 'https://github.com/orgs/rancher/projects/57', title: 'UI Project Board' };
const FLEET = 'label:area/fleet -status:"Ice Box" -status:Done -status:"QA Review" -status:"QA Working" -status:"QA Blocked" -status:"To Test" ';
const card = (extra = {}) => viewFacts({
  title: 'Fleet: refine the dashboard', repos: ['rancher/dashboard'], labels: ['area/fleet', 'kind/enhancement'], boards: [{ project: 'UI Project Board', url: 'https://github.com/orgs/rancher/projects/57', name: 'Backlog' }], milestone: 'v2.17.0', assignees: ['octo-user'], kind: 'issue', ...extra,
});
const keeps = (filter, facts, project = BOARD) => viewKeeps(parseView(filter), facts, { project, me: 'octo-user' });

test('the Fleet view (projects/57/views/41): its label, and none of its six columns', () => {
  const view = parseView(FLEET);

  assert.deepEqual(view.terms[0], { not: false, key: 'label', values: ['area/fleet'] });
  assert.deepEqual(view.terms.map((t) => [t.not, t.key, t.values[0]]).slice(1), [[true, 'status', 'Ice Box'], [true, 'status', 'Done'], [true, 'status', 'QA Review'], [true, 'status', 'QA Working'], [true, 'status', 'QA Blocked'], [true, 'status', 'To Test']]);
  assert.deepEqual(view.problems, []);
  assert.equal(keeps(FLEET, card()), true);
  assert.equal(keeps(FLEET, card({ boards: [{ project: 'UI Project Board', url: BOARD.url, name: 'QA Review' }] })), false, 'with QA');
  assert.equal(keeps(FLEET, card({ labels: ['area/apps'] })), false);
  assert.equal(keeps(FLEET, card({ boards: [] })), true, 'not on the board: no column to be left out by');
  assert.equal(keeps(FLEET, card({ boards: [{ project: 'Harvester Sprint', url: 'https://github.com/orgs/harvester/projects/7', name: 'Done' }] })), true, 'another board\'s Done is not this board\'s');
  assert.equal(keeps(FLEET, card({ boards: [{ project: 'Harvester Sprint', url: 'x', name: 'Done' }] }), null), false, 'with no project, any board');
});

test('lists, quotes and wildcards: Provisioning (45), No area label (49), Longhorn (68)', () => {
  const provisioning = 'label:"area/aks","area/clusterprovisioningv2","area/eks",ember,area/capi -status:Done';

  assert.deepEqual(parseView(provisioning).terms[0].values, ['area/aks', 'area/clusterprovisioningv2', 'area/eks', 'ember', 'area/capi']);
  assert.equal(keeps(provisioning, card({ labels: ['ember'] })), true);
  assert.equal(keeps(provisioning, card()), false);
  assert.equal(keeps('-label:area/* -status:Done', card()), false);
  assert.equal(keeps('-label:area/* -status:Done', card({ labels: ['kind/bug'] })), true);
  const longhorn = 'repo:longhorn/longhorn -status:Done title:*[UI]*';

  assert.equal(keeps(longhorn, card({ repos: ['longhorn/longhorn'], title: '[FEATURE][UI] Snapshot groups' })), true);
  assert.equal(keeps(longhorn, card({ repos: ['longhorn/longhorn'], title: 'Backend only' })), false);
});

test('assignee:@me, milestone, is:, has:/no:, and plain words in the title', () => {
  assert.equal(keeps('assignee:@me milestone:v2.17.0', card()), true);
  assert.equal(keeps('assignee:@me milestone:v2.16.0', card()), false);
  assert.equal(keeps('is:open is:issue', card()), true);
  assert.equal(keeps('is:pr', card()), false);
  assert.equal(keeps('is:draft', card({ kind: 'pr', draft: true })), true);
  assert.equal(keeps('has:milestone has:label', card()), true);
  assert.equal(keeps('no:milestone', card()), false);
  assert.equal(keeps('no:milestone', card({ milestone: '' })), true);
  assert.equal(keeps('refine dashboard', card()), true);
  assert.equal(keeps('refine pagination', card()), false);
  assert.equal(keeps('-fleet', card()), false, 'a word not in it');
  assert.equal(keeps('', card()), true, 'no terms: every card');
  assert.deepEqual(VIEW_KEYS, ['label', 'status', 'repo', 'milestone', 'assignee', 'title', 'is', 'has', 'no']);
});

test('a pull request\'s card is in the view its issue is: its issue\'s labels and columns count', () => {
  const pr = viewFacts({ title: 'Fix the Fleet dashboard', repos: ['rancher/dashboard'], labels: ['area/fleet'], boards: [{ project: 'UI Project Board', url: BOARD.url, name: 'Review' }], kind: 'pr' });

  assert.equal(viewKeeps(parseView(FLEET), pr, { project: BOARD }), true);
});

test('what it does not read is said, not guessed: groups are not applied, unknown fields left out, display words quiet', () => {
  const harvester = '((repo:harvester/harvester -status:Done) or (repo:rancher/dashboard label:area/harvester))';

  assert.deepEqual(parseView(harvester), { terms: [], ignored: [], problems: ['Groups with "or" are not read yet, so this filter is not applied.'] });
  const p0 = parseView('-status:Done priority:priority/0 sort:updated-desc');

  assert.deepEqual(p0.terms.map((t) => t.key), ['status']);
  assert.deepEqual(p0.ignored, ['priority']);
  assert.deepEqual(p0.problems, ['priority: is a field the Workbench does not read yet: left out.']);
});

test('a view\'s id, and a GitHub project view\'s link', () => {
  assert.equal(viewId('Fleet'), 'fleet');
  assert.equal(viewId('Features (not a11y or Vai)'), 'features-not-a11y-or-vai');
  assert.equal(viewId('!!!'), 'view');
  assert.deepEqual(projectViewLink('https://github.com/orgs/rancher/projects/57/views/41'), { owner: 'rancher', kind: 'organization', number: 57, view: 41 });
  assert.deepEqual(projectViewLink('https://github.com/users/octo-user/projects/3'), { owner: 'octo-user', kind: 'user', number: 3, view: 0 });
  assert.equal(projectViewLink('https://github.com/rancher/dashboard/issues/1'), null);
});

// ── The pickers write into the filter (2026-12-02) ──────────────────────────────────────────────────────────────
import {
  viewChoice, withViewChoice, withViewValue, viewValue,
} from '../workbench-views.mjs';

test('a picker reads its qualifier from the filter: its own terms, not the - ones', () => {
  assert.deepEqual(viewChoice(`${ FLEET } repo:rancher/dashboard`, 'repo'), ['rancher/dashboard']);
  assert.deepEqual(viewChoice('repo:a/b,c/d -repo:e/f repo:g/h', 'repo'), ['a/b', 'c/d', 'g/h']);
  assert.deepEqual(viewChoice('milestone:"Rancher 2.13.1",v2.17.0', 'milestone'), ['Rancher 2.13.1', 'v2.17.0']);
  assert.deepEqual(viewChoice(FLEET, 'repo'), []);
  assert.deepEqual(viewChoice('no:label,milestone', 'no'), ['label', 'milestone']);
});

test('a picker writes its qualifier back, the rest of the filter as it was typed', () => {
  assert.equal(withViewChoice(FLEET, 'repo', ['rancher/dashboard']), `${ FLEET.trim() } repo:rancher/dashboard`);
  assert.equal(withViewChoice(`${ FLEET } repo:rancher/dashboard`, 'repo', ['rancher/*']), `${ FLEET.trim() } repo:rancher/*`);
  assert.equal(withViewChoice(`${ FLEET } repo:rancher/dashboard`, 'repo', []), FLEET.trim(), 'every repository: the term gone');
  assert.equal(withViewChoice('-repo:a/b repo:c/d fleet', 'repo', []), '-repo:a/b fleet', 'a - term is the person\'s own');
  assert.equal(withViewChoice('', 'milestone', ['Rancher 2.13.1', 'v2.17.0']), 'milestone:"Rancher 2.13.1",v2.17.0');
  assert.equal(withViewChoice('label:x (a or b)', 'repo', ['r/s']), 'label:x repo:r/s (a or b)', 'what is not read is kept');
  // What it writes reads back as what was picked, and keeps the same cards.
  const written = withViewChoice(FLEET, 'milestone', ['v2.17.0']);

  assert.deepEqual(viewChoice(written, 'milestone'), ['v2.17.0']);
  assert.equal(keeps(written, card()), true);
  assert.equal(keeps(written, card({ milestone: 'v2.18.0' })), false);
  assert.equal(keeps(withViewChoice('', 'repo', ['rancher/*']), card()), true, 'a whole owner');
  assert.equal(keeps(withViewChoice('', 'repo', ['harvester/*']), card()), false);
});

test('no:milestone taken in and out beside the other no: values; a value with a space is quoted', () => {
  assert.equal(withViewValue('label:x', 'no', 'milestone', true), 'label:x no:milestone');
  assert.equal(withViewValue('no:label label:x', 'no', 'milestone', true), 'label:x no:label,milestone');
  assert.equal(withViewValue('no:label,milestone label:x', 'no', 'milestone', false), 'label:x no:label');
  assert.equal(withViewValue('no:milestone', 'no', 'milestone', false), '');
  assert.equal(keeps('no:milestone', card({ milestone: '' })), true);
  assert.equal(viewValue('Rancher 2.13.1'), '"Rancher 2.13.1"');
  assert.equal(viewValue('v2.17.0'), 'v2.17.0');
});

import { viewDiff } from '../workbench-views.mjs';

test('a picker\'s term can lead the filter, so a long filter\'s end never hides it', () => {
  assert.equal(withViewChoice(FLEET, 'milestone', ['v2.17.0'], { first: true }), `milestone:v2.17.0 ${ FLEET.trim() }`);
  assert.equal(withViewChoice(`milestone:v2.17.0 ${ FLEET }`, 'milestone', ['v2.18.0'], { first: true }), `milestone:v2.18.0 ${ FLEET.trim() }`);
  assert.equal(withViewValue('label:x', 'no', 'milestone', true, { first: true }), 'no:milestone label:x');
});

test('what a filter changed from its saved view: the terms added and the ones taken out, as typed', () => {
  assert.deepEqual(viewDiff(FLEET, `milestone:v2.17.0 ${ FLEET }`), { added: ['milestone:v2.17.0'], removed: [] });
  assert.deepEqual(viewDiff(FLEET, FLEET.replace(' -status:Done', '')), { added: [], removed: ['-status:Done'] });
  assert.deepEqual(viewDiff(FLEET, `  ${ FLEET.trim() }   `), { added: [], removed: [] }, 'spaces are not a change');
  assert.deepEqual(viewDiff('repo:a/b', 'repo:c/d'), { added: ['repo:c/d'], removed: ['repo:a/b'] });
});
