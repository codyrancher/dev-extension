// The Live section's tour of what's new (live-tour.mjs): one per Live build, asked for, then played.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  liveTourId, liveTourTitle, liveTourRow, liveTourPrompt, liveTourWorkspace, liveTourWorthAsking, LIVE_TOUR_SKILL
} from '../live-tour.mjs';
import { readTour } from '../tour-format.mjs';

const SHA = '3f2a1c9e0b7d4a6f8e1c2b3a4d5e6f708192a3b4';
const build = { sha: SHA, dirty: false, serving: 1 };

test('a Live build\'s tour is named after its commit, a valid tour id', () => {
  assert.equal(liveTourId(SHA), 'live-3f2a1c9e');
  assert.equal(liveTourId(''), '');
  assert.equal(liveTourId('not-a-sha'), '');
  assert.equal(liveTourTitle(SHA), 'Tour of what\'s new in Live 3f2a1c9e');
  // The id is one readTour takes
  assert.deepEqual(readTour({ format: 1, id: liveTourId(SHA), title: 'What\'s new in Live', channel: 'live', steps: [{ id: 'a', title: 'A', body: 'x' }] }).problems, []);
});

test('no row while Live is the installed version or its build is not known', () => {
  assert.equal(liveTourRow({ differs: false, build }).state, '');
  assert.equal(liveTourRow({ differs: true, build: null }).state, '');
});

test('make, then asked for this build in this browser, then play once it is saved', () => {
  assert.equal(liveTourRow({ differs: true, build }).state, 'make');
  assert.equal(liveTourRow({ differs: true, build, asked: { id: 'live-3f2a1c9e' } }).state, 'asked');
  // An ask for an older build does not count for this one
  assert.equal(liveTourRow({ differs: true, build, asked: { id: 'live-00000000' } }).state, 'make');
  const play = liveTourRow({ differs: true, build, asked: { id: 'live-3f2a1c9e' }, tours: [{ id: 'live-3f2a1c9e', steps: 6 }] });

  assert.equal(play.state, 'play');
  assert.equal(play.label, 'Current Live changes');
  assert.match(play.detail, /: 6 steps$/);
});

test('the ask names the skill, both commits, uncommitted changes, and the tour\'s id, channel and about', () => {
  const p = liveTourPrompt({ installed: '0.3.87605', installedSha: 'd13df9e0a2d71ccf01771c0dc21f88b2e765d00a', build: { ...build, dirty: true } });

  assert.match(p, new RegExp(LIVE_TOUR_SKILL));
  assert.match(p, /built from commit d13df9e0a2d71ccf01771c0dc21f88b2e765d00a/);
  assert.match(p, new RegExp(`Live: commit ${ SHA }, with uncommitted changes`));
  assert.match(p, /id `live-3f2a1c9e`, channel `live`/);
  assert.match(p, /about from "0\.3\.87605 \(d13df9e0\)" to "Live 3f2a1c9e"/);
  assert.match(p, /--live --save/);
});

test('without the installed release\'s commit, the ask says how to find it', () => {
  const p = liveTourPrompt({ installed: '0.3.87605', build });

  assert.match(p, /Its commit is not known here: it is the one whose subject starts "dev-extension 0\.3\.87605:"/);
  assert.doesNotMatch(p, /uncommitted/);
});

test('the ask goes to the workspace the Live slot is bound to, none while it is being removed', () => {
  assert.equal(liveTourWorkspace({ bound: { workspace: 'lte-live' } }), 'lte-live');
  assert.equal(liveTourWorkspace({ bound: { workspace: 'lte-live', removing: true } }), '');
  assert.equal(liveTourWorkspace(null), '');
});

test('worth asking when Live differs, or when the installed release\'s commit is not known and a build serves', () => {
  assert.equal(liveTourWorthAsking({ differs: true, installedSha: 'd13df9e0', build }), true);
  assert.equal(liveTourWorthAsking({ differs: false, installedSha: 'd13df9e0', build }), false);
  // A release made outside dev-api's runner: its record has no commit, so nobody can say Live is the same
  assert.equal(liveTourWorthAsking({ differs: false, installedSha: '', build }), true);
  assert.equal(liveTourWorthAsking({ differs: false, installedSha: '', build: { ...build, serving: 0 } }), false);
});

