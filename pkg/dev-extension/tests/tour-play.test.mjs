// The guided-tour player and its write guard as the page runs them (tests/tour-page-rig.mjs: jsdom, the router and the
// network stand-ins): what the guard holds and puts back, what a step remembers and says, and what the end does
// (tours-screen review round 1, items 3, 5, 7 and 8).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import {
  player, guard, router, sent, page, pause, until, closeRig, START, RIG_FIND_MS
} from './tour-page-rig.mjs';

after(closeRig);

const KEY = 'dev.nextUp.filter';
const PREFS = '/k8s/clusters/local/apis/ui.dev-extension.internal/v1alpha1/namespaces/dev-system/devapis/prefs/proxy/me';
const SETTINGS = '/dev/c/_/settings';
const patch = (ops) => window.fetch(PREFS, { method: 'PATCH', body: JSON.stringify({ ops }) });
const kept = () => JSON.parse(sessionStorage.getItem('dev.tour') || 'null');
const tour = (steps, end) => ({
  format: 1, id: 'rig', title: 'Rig', steps: steps.map((s, i) => ({ id: `s${ i }`, title: `S${ i }`, body: 'x', ...s })), ...(end ? { end } : {}),
});

/** A board the way My Work's acts: a tab press writes this browser's copy and the person's preferences. */
function board() {
  page('<button id="tab-newdoc">New doc</button><div id="card">card</div><button id="close">close</button>');
  document.getElementById('tab-newdoc').addEventListener('click', () => {
    localStorage.setItem(KEY, JSON.stringify({ filter: 'newdoc' }));
    patch([{ op: 'set', path: 'focus.nextUpFilter', value: 'newdoc' }]);
  });
  document.getElementById('close').addEventListener('click', () => {
    router.pushes.push('closed');
  });
}

/** The preferences changed by what got out. */
const playedOps = () => sent.filter((s) => s.method === 'PATCH').flatMap((s) => JSON.parse(s.body).ops);

async function played(raw) {
  player.playTour(raw);
  assert.ok(await until(() => player.tourState.ready), 'the first step came up');
}

async function ended() {
  await player.endTour();
  assert.equal(player.tourState.tour, null, 'the tour ended');
}

// -- the guard ------------------------------------------------------------------------------------------------------

test('a copy the page writes while a tour plays is noted at once and goes back when it ends', () => {
  localStorage.setItem(KEY, JSON.stringify({ filter: 'review' }));
  let noted = 0;
  const off = guard.guardTourWrites(() => {}, { onNoted: () => (noted += 1) });

  localStorage.setItem(KEY, JSON.stringify({ filter: 'newdoc' }));
  assert.equal(noted, 1, 'each write is heard, so the player keeps it for a reload');
  assert.deepEqual(guard.tourStorageKept()[KEY], { before: '{"filter":"review"}', wrote: '{"filter":"newdoc"}' });
  assert.equal(guard.tourChoicesHeld(), true);
  off();
  guard.putBackTourStorage();
  assert.equal(localStorage.getItem(KEY), '{"filter":"review"}', 'put back as it was');
  assert.equal(guard.tourChoicesHeld(), false);
});

test('notes once put back are forgotten: a later tour\'s end leaves the person\'s own writes alone', () => {
  // The person picks New doc themselves, with no tour playing
  localStorage.setItem(KEY, JSON.stringify({ filter: 'newdoc' }));
  const off = guard.guardTourWrites(() => {});

  off();
  guard.putBackTourStorage();
  assert.equal(localStorage.getItem(KEY), '{"filter":"newdoc"}');
});

test('a guard switched off holds nothing, and a stale switch leaves a later tour\'s guard on', async() => {
  page();
  let noted = 0;
  const off = guard.guardTourWrites(() => {}, { onNoted: () => (noted += 1) });

  off();
  localStorage.setItem(KEY, JSON.stringify({ filter: 'all' }));
  await patch([{ op: 'set', path: 'focus.nextUpFilter', value: 'all' }]);
  assert.equal(noted, 0, 'nothing noted');
  assert.deepEqual(guard.tourStorageKept(), {});
  assert.equal(sent.length, 1, 'the write went out');

  const first = guard.guardTourWrites(() => {});
  const second = guard.guardTourWrites(() => {});

  first();
  await patch([{ op: 'set', path: 'focus.nextUpFilter', value: 'review' }]);
  assert.equal(sent.length, 1, 'the second tour\'s guard still answers it');
  assert.equal(guard.tourChoicesHeld(), true);
  second();
  guard.putBackTourStorage();
});

test('a preference the guard answers is a choice held, unless it only marks the inbox; other writes are refused', async() => {
  page();
  const stopped = [];
  const off = guard.guardTourWrites((what) => stopped.push(what));

  await patch([{ op: 'set', path: 'inbox.ai:run:costs:1', value: { seen: 1 } }]);
  assert.equal(guard.tourChoicesHeld(), false, 'an inbox mark is not a choice');
  await patch([{ op: 'set', path: 'focus.nextUpFilter', value: 'newdoc' }]);
  assert.equal(guard.tourChoicesHeld(), true);
  const refused = await window.fetch('/v1/secrets', { method: 'POST', body: '{}' });

  assert.equal(refused.status, 403);
  assert.deepEqual(stopped, ['POST /v1/secrets']);
  assert.equal(sent.length, 0, 'none of them went out');
  off();
});

// -- the player -----------------------------------------------------------------------------------------------------

test('a step remembers itself once it shows, so a reload comes back to it', async() => {
  page('<div id="a">a</div><div id="b">b</div>');
  await played(tour([{ target: '#a' }, { target: '#b' }]));
  assert.equal(kept()?.index, 0);
  player.nextStep();
  assert.ok(await until(() => player.tourState.ready && player.tourState.index === 1));
  assert.equal(kept()?.index, 1, 'the step shown now');
  assert.equal(kept()?.from, START);
  player.stopTour();
  assert.equal(kept(), null, 'forgotten when the tour stops');
});

test('a step the run moved on from never turns Next on for the step shown now', async() => {
  page('<div id="b">b</div>');
  player.playTour(tour([{ target: '#late' }, { do: [{ wait: '#slow' }], target: '#b' }]));
  await pause(150);
  // The first step's target shows in the moment the person moves on, between two of its looks: its next look finds it
  player.jumpTo(1);
  document.body.insertAdjacentHTML('beforeend', '<div id="late">late</div>');
  await pause(400);
  assert.equal(player.tourState.index, 1);
  assert.equal(player.tourState.ready, false, 'Next is still off: the second step is setting up');
  document.body.insertAdjacentHTML('beforeend', '<div id="slow">slow</div>');
  assert.ok(await until(() => player.tourState.ready));
  assert.equal(player.tourState.error, '');
  player.stopTour();
});

test('a step that gives up says the words for what gave up, names it for the check, and turns Next on', async() => {
  page('<div id="card">card</div>');
  const missing = { target: 'No docs card is on the board now.', '#strip': 'My Work\'s board has not drawn its tabs yet.' };

  await played(tour([{ do: [{ wait: '#strip' }], target: '#card', missing }]));
  assert.equal(player.tourState.error, 'My Work\'s board has not drawn its tabs yet.', 'not the target\'s words');
  assert.equal(player.tourState.detail, 'wait #strip did not show');
  player.stopTour();
  page('<div id="strip">tabs</div>');
  await played(tour([{ do: [{ wait: '#strip' }], target: '#card', missing }]));
  assert.equal(player.tourState.error, 'No docs card is on the board now.');
  assert.equal(player.tourState.detail, 'target #card did not show');
  player.stopTour();
  page('<div id="card">card</div>');
  await played(tour([{ do: [{ click: { text: 'Edit actions…', role: 'menuitem' } }], target: '#card' }]));
  assert.equal(player.tourState.error, '"Edit actions…" is not on the page, so this step cannot press it.');
  player.stopTour();
  assert.ok(RIG_FIND_MS < 8000);
});

test('the end closes what the tour opened, then passes through end.go when the tour changed a choice on the start page', async() => {
  localStorage.setItem(KEY, JSON.stringify({ filter: 'review' }));
  board();
  await played(tour([{ do: [{ click: '#tab-newdoc' }], target: '#card' }], { do: [{ click: '#close', if: '#close' }], go: SETTINGS }));
  assert.equal(localStorage.getItem(KEY), '{"filter":"newdoc"}', 'the step chose New doc');
  const push = router.push;
  let copyOnReturn = null;

  router.push = function(to) {
    if (to === START) {
      copyOnReturn = localStorage.getItem(KEY);
    }

    return push.call(this, to);
  };
  try {
    await ended();
  } finally {
    router.push = push;
  }
  assert.equal(copyOnReturn, '{"filter":"review"}', 'put back before the person is taken back, so the page reads the person\'s copy');
  assert.deepEqual(router.pushes, ['closed', SETTINGS, START], 'closed where it stood, then through Settings and back');
  assert.equal(localStorage.getItem(KEY), '{"filter":"review"}', 'this browser\'s copy back as it was');
  assert.deepEqual(playedOps().map((o) => o.path), ['playedTours'], 'and nothing sent but that it was played');
  assert.equal(sent.length, 1);
});

test('the end stays on the page when the tour changed nothing, and when the person is not on the start page', async() => {
  board();
  await played(tour([{ target: '#card' }], { do: [{ click: '#close', if: '#close' }], go: SETTINGS }));
  await ended();
  assert.deepEqual(router.pushes, ['closed'], 'nothing chosen: no pass through Settings, so the page keeps its scroll');

  board();
  await played(tour([{ do: [{ click: '#tab-newdoc' }], target: '#card' }, { go: '/dev/c/_/tools', target: '#card' }], { go: SETTINGS }));
  player.nextStep();
  assert.ok(await until(() => player.tourState.ready && player.tourState.index === 1));
  await ended();
  assert.deepEqual(router.pushes, ['/dev/c/_/tools', START], 'the way back draws My Work again by itself');
});

test('an end action that finds nothing does not keep the person where the tour stopped', async() => {
  localStorage.setItem(KEY, JSON.stringify({ filter: 'review' }));
  board();
  await played(tour([{ do: [{ click: '#tab-newdoc' }], target: '#card' }], { do: [{ click: '#gone' }], go: SETTINGS }));
  await ended();
  assert.deepEqual(router.pushes, [SETTINGS, START]);
  assert.equal(localStorage.getItem(KEY), '{"filter":"review"}');
});

test('End pressed while a step is still setting up ends the tour with the page put back', async() => {
  localStorage.setItem(KEY, JSON.stringify({ filter: 'review' }));
  board();
  player.playTour(tour([{ do: [{ click: '#tab-newdoc' }, { wait: '#never' }], target: '#card' }], { go: SETTINGS }));
  assert.ok(await until(() => localStorage.getItem(KEY) === '{"filter":"newdoc"}'), 'the step chose New doc');
  assert.equal(player.tourState.ready, false, 'and is still waiting');
  await ended();
  assert.deepEqual(router.pushes, [SETTINGS, START]);
  assert.equal(localStorage.getItem(KEY), '{"filter":"review"}');
  await pause(RIG_FIND_MS);
  assert.equal(player.tourState.tour, null, 'the abandoned wait says nothing after');
});

test('a tour resumed after a reload puts back the copies it had noted before anything reads them', () => {
  localStorage.setItem(KEY, JSON.stringify({ filter: 'newdoc' }));
  page('<div id="card">card</div>');
  sessionStorage.setItem('dev.tour', JSON.stringify({
    tour: tour([{ target: '#card' }]), index: 0, from: START, stored: { [KEY]: { before: '{"filter":"review"}', wrote: '{"filter":"newdoc"}' } },
  }));
  player.resumeTour();
  assert.equal(localStorage.getItem(KEY), '{"filter":"review"}', 'at once, before the tour plays on');
  player.stopTour();
});

test('the step a tour resumes on after a reload waits longer while the page loads, and the steps after it do not', async() => {
  page('<div id="a">a</div>');
  sessionStorage.setItem('dev.tour', JSON.stringify({
    tour: tour([{ do: [{ wait: '#board' }], target: '#a' }, { do: [{ wait: '#never' }], target: '#a' }]), index: 0, from: START,
  }));
  player.resumeTour();
  await pause(RIG_FIND_MS + 500);
  assert.equal(player.tourState.ready, false, 'still looking past the usual wait');
  document.body.insertAdjacentHTML('beforeend', '<div id="board">board</div>');
  assert.ok(await until(() => player.tourState.ready));
  assert.equal(player.tourState.error, '', 'found once the page drew it');
  const at = Date.now();

  player.nextStep();
  assert.ok(await until(() => player.tourState.ready && player.tourState.index === 1));
  assert.ok(Date.now() - at < RIG_FIND_MS + 1000, 'the next step gives up after the usual wait');
  assert.equal(player.tourState.detail, 'wait #never did not show');
  player.stopTour();
});

test('a step whose page the dashboard cannot open yet says so, not that what it points at is missing', async() => {
  page('<div id="card">card</div>');
  const kept = globalThis.tourRig.router;

  globalThis.tourRig.router = null;
  try {
    player.playTour(tour([{ go: '/dev/c/_/tools', target: '#card', missing: 'No docs card is on the board now.' }]));
    assert.ok(await until(() => player.tourState.ready));
    assert.equal(player.tourState.error, 'The dashboard was not ready to open this step\'s page.');
    assert.match(player.tourState.detail, /not ready to open \/dev\/c\/_\/tools/);
  } finally {
    globalThis.tourRig.router = kept;
    player.stopTour();
  }
});

// -- the tours played -----------------------------------------------------------------------------------------------

test('a tour played is saved as it starts, past the tour\'s own hold on writes, and is not a choice of the person\'s', async() => {
  page('<div id="a">a</div>');
  await played(tour([{ target: '#a' }]));
  assert.deepEqual(playedOps(), [{ op: 'add', path: 'playedTours', value: 'rig' }], 'added, never the whole list');
  assert.deepEqual(player.playedTours.ids, ['rig'], 'What\'s new hears at once');
  assert.equal(guard.tourChoicesHeld(), false, 'so the end does not pass through another page for it');
  await patch([{ op: 'add', path: 'playedTours', value: 'x' }, { op: 'set', path: 'focus.nextUpFilter', value: 'all' }]);
  assert.equal(sent.length, 1, 'nothing else goes out with it');
  await ended();
});

test('the tours played before are read with the ones played since, and only an adopted person\'s come from this browser', async() => {
  const { tourRig } = globalThis;

  page();
  localStorage.setItem('dev.whatsNew.played', '["release-0-1"]');
  player.playedTours.ids = ['rig'];
  await player.syncPlayedTours();
  assert.deepEqual([player.playedTours.ids, playedOps()], [['rig'], []], 'someone else\'s in this browser');
  tourRig.me = { owner: 'local---u-alex', agentPod: 'dev-agents/agent', adopted: true };
  await player.syncPlayedTours();
  assert.deepEqual(playedOps(), [{ op: 'add', path: 'playedTours', value: 'release-0-1' }]);
  tourRig.prefs = { playedTours: ['release-0-2', 7] };
  await player.syncPlayedTours();
  assert.deepEqual(player.playedTours.ids, ['rig', 'release-0-1', 'release-0-2']);
  assert.equal(playedOps().length, 1, 'read once from this browser, then never');
  localStorage.removeItem('dev.whatsNew.played');
});
