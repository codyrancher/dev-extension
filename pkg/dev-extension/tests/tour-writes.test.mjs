// What a playing guided tour lets the page send (tour-writes.mjs, held by tour-guard.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  tourWriteRule, tourStorageNote, tourStoragePutBack, tourStorageNotes, tourWriteIsChoice, tourWriteIsPlayed, TOUR_STORAGE_COPIES
} from '../tour-writes.mjs';
import { uiAggDevApiUrl } from '../ui-aggregator-write.mjs';

const API = '/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy';
const AGG = '/k8s/clusters/local/apis/ext.dev.rancher.io/v1alpha1/devapis/prefs/proxy/github-user---1';

/** A write to dev-api by both of its roads: dev-api's service proxy, and the aggregator's address devFetch sends it to. */
const roads = (route) => [`${ API }${ route }`, uiAggDevApiUrl(`${ API }${ route }`).url];

test('reads always go', () => {
  for (const m of ['GET', 'get', 'HEAD', 'OPTIONS', undefined]) {
    assert.equal(tourWriteRule(m, `${ API }/workspaces`), 'read');
  }
});

test('Rancher\'s who-am-I and its own preference saves pass', () => {
  assert.equal(tourWriteRule('POST', '/v1/ext.cattle.io.selfuser'), 'pass');
  assert.equal(tourWriteRule('PUT', '/v1/userpreferences/u-abc'), 'pass');
});

test('the Workbench\'s preferences are answered as saved, by either road', () => {
  assert.equal(tourWriteRule('PATCH', AGG), 'echo');
  assert.equal(tourWriteRule('PATCH', `${ API }/prefs/github-user---1`), 'echo');
});

test('a workspace page\'s own visit writes pass, by either road', () => {
  for (const route of ['prepare', 'presence', 'status/refresh']) {
    for (const url of roads(`/workspaces/lte-issue-1/${ route }`)) {
      assert.equal(tourWriteRule('POST', url), 'pass', url);
    }
  }
  // Not forced, as dev-api reads it
  for (const url of roads('/workspaces/lte-issue-1/prepare?force=0')) {
    assert.equal(tourWriteRule('POST', url), 'pass', url);
  }
});

test('a forced prepare comes from a button, and is refused by either road', () => {
  for (const url of [...roads('/workspaces/lte-issue-1/prepare?force=1'), ...roads('/workspaces/lte-issue-1/prepare?x=1&force=1')]) {
    assert.equal(tourWriteRule('POST', url), 'refuse', url);
  }
});

test('a workspace\'s other writes are refused, by either road', () => {
  const writes = [
    ['DELETE', '/workspaces/lte-issue-1'],
    ['PUT', '/workspaces/lte-issue-1/stage'],
    ['PUT', '/workspaces/lte-issue-1/role'],
    ['POST', '/workspaces/lte-issue-1/running'],
    ['POST', '/workspaces/lte-issue-1/setup/retry'],
    ['POST', '/workspaces/lte-issue-1/rancher-token'],
    ['POST', '/workspaces/lte-issue-1/prepare/again'],
    ['POST', '/workspaces/lte-issue-1/status/refresh/all'],
    ['PUT', '/workspaces/lte-issue-1/presence'],
    ['DELETE', '/workspaces/lte-issue-1/prepare'],
  ];

  for (const [method, route] of writes) {
    for (const url of roads(route)) {
      assert.equal(tourWriteRule(method, url), 'refuse', `${ method } ${ url }`);
    }
  }
  // The same route anywhere but dev-api's two roads
  assert.equal(tourWriteRule('POST', '/v1/workspaces/lte-issue-1/presence'), 'refuse');
});

test('every other write is refused: a delete, a workspace started, a resource saved', () => {
  assert.equal(tourWriteRule('DELETE', `${ API }/workspaces/lte-issue-1`), 'refuse');
  assert.equal(tourWriteRule('POST', `${ API }/workspaces`), 'refuse');
  assert.equal(tourWriteRule('PUT', '/v1/apps.deployments/default/web'), 'refuse');
  assert.equal(tourWriteRule('POST', '/v3/clusters/c-1?action=generateKubeconfig'), 'refuse');
  assert.equal(tourWriteRule('PUT', `${ API }/tours/x`), 'refuse');
});

test('localStorage the page wrote while a tour played goes back to what it held, unless another tab wrote it since', () => {
  let notes = {};

  // The board's copy of its choices: the tour picks New doc, then clears the filter
  notes = tourStorageNote(notes, 'dev.nextUp.filter', '{"filter":"review"}', '{"filter":"newdoc"}');
  notes = tourStorageNote(notes, 'dev.nextUp.filter', '{"filter":"newdoc"}', '{"filter":"newdoc","search":""}');
  // A key that was not there before the tour
  notes = tourStorageNote(notes, 'dev.new', null, '1');
  // A key the tour wrote back to what it held
  notes = tourStorageNote(notes, 'dev.same', 'a', 'a');
  // A key another tab wrote after the tour did
  notes = tourStorageNote(notes, 'dev.theirs', 'x', 'y');
  assert.deepEqual(notes['dev.nextUp.filter'], { before: '{"filter":"review"}', wrote: '{"filter":"newdoc","search":""}' }, 'what it held before the first write, what the tour wrote last');

  const now = {
    'dev.nextUp.filter': '{"filter":"newdoc","search":""}', 'dev.new': '1', 'dev.same': 'a', 'dev.theirs': 'z',
  };

  assert.deepEqual(tourStoragePutBack(notes, (key) => now[key] ?? null), [
    { key: 'dev.nextUp.filter', value: '{"filter":"review"}' },
    { key: 'dev.new', value: null },
  ]);
  assert.deepEqual(tourStoragePutBack({}, () => null), []);
  assert.deepEqual(tourStoragePutBack(null, () => null), []);
});

test('the notes kept for a reload read back only as notes', () => {
  assert.deepEqual(tourStorageNotes(JSON.parse(JSON.stringify({ a: { before: null, wrote: '1' }, b: { before: 'x', wrote: 'y', extra: 1 } }))), {
    a: { before: null, wrote: '1' }, b: { before: 'x', wrote: 'y' },
  });
  for (const raw of [null, undefined, 'x', [], { a: null }, { a: { before: 1, wrote: '1' } }, { a: { wrote: '1' } }]) {
    assert.deepEqual(Object.keys(tourStorageNotes(raw)), [], JSON.stringify(raw));
  }
});

test('the copies of the person\'s preferences are the board\'s and interrupt duty\'s keys, as the page spells them', () => {
  const read = (file) => readFileSync(new URL(`../${ file }`, import.meta.url), 'utf8');

  assert.deepEqual(TOUR_STORAGE_COPIES, ['dev.nextUp.filter', 'dev.interruptDuty']);
  assert.match(read('components/home/widgets/NextUpWidget.vue'), /const FILTER_LOCAL_KEY = 'dev\.nextUp\.filter';/);
  assert.match(read('home/interrupt-duty-state.mjs'), /export const DUTY_LOCAL_KEY = 'dev\.interruptDuty';/);
});

test('a preferences write is a choice unless it only sets the inbox\'s marks', () => {
  const body = (...paths) => JSON.stringify({ ops: paths.map((path) => ({ op: 'set', path, value: 1 })) });

  assert.equal(tourWriteIsChoice(body('inbox.ai:run:costs:1', 'inbox.gh:pr:2')), false);
  assert.equal(tourWriteIsChoice(body('focus.nextUpFilter')), true);
  assert.equal(tourWriteIsChoice(body('inbox.ai:run:costs:1', 'focus.nextUpSearch')), true, 'one choice among marks is a choice');
  assert.equal(tourWriteIsChoice(body('inboxes')), true, 'only the inbox\'s own key');
  for (const odd of ['', 'not json', '{}', '{"ops":"x"}']) {
    assert.equal(tourWriteIsChoice(odd), true, `${ odd || 'empty' }: not operations, so taken as a choice`);
  }
});

test('the one preferences write a tour lets out is the note that it was played, by itself', () => {
  const body = (...paths) => JSON.stringify({ ops: paths.map((path) => ({ op: 'add', path, value: 'x' })) });

  assert.equal(tourWriteIsPlayed(body('playedTours')), true);
  for (const other of [body(), body('playedTours', 'focus.nextUpFilter'), body('trackedIssues'), 'not json', '{}']) {
    assert.equal(tourWriteIsPlayed(other), false, other);
  }
});

// What the rig in tests/tour-play.test.mjs cannot reach: the page resumes a tour at sign-in, before any page reads the
// copies, and the player tells the tour's check which keys it puts back.
test('a tour resumes at sign-in, and the player tells the check what it puts back', () => {
  const read = (file) => readFileSync(new URL(`../${ file }`, import.meta.url), 'utf8');

  assert.match(read('main.ts'), /whenLoggedIn\(resumeTour\);/);
  assert.match(read('tour-play.ts'), /restores: \{ storage: TOUR_STORAGE_COPIES \}/);
});
