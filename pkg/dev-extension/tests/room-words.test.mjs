// What a busy or a full Rancher says (designs/capacity/design.md): the words, and which actions one waiting thing has.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { CAPACITY_SLOWED_NOTE } from '../capacity.mjs';
import * as words from '../room-words.mjs';
import { ROOM_PREVIEWS, roomPreviewCapacity, roomPreviewSheet, roomPreviewWorkspace } from '../room-previews.mjs';

const {
  roomBar, roomCanMake, roomChatAction, roomChatWords, roomDoingWords, roomEntryAction, roomInLine, roomLevel, roomOutcomeWords, roomPauseQuestion, roomPlace, roomPressedWords,
  roomSheetAction, roomSheetWords, roomSign, roomSpan, roomUserKey, roomUserRow, roomUsers, roomUsersTurned, roomWakeWords, roomWorkspaceView,
} = words;
const NOW = Date.parse('2026-01-02T12:00:00Z');
const ago = (minutes) => new Date(NOW - (minutes * 60_000)).toISOString();
const line = (over = {}) => ({
  id: 'q-1', kind: 'workspace', what: 'Fix #101', workspace: 'lte-issue-101', place: 3, for: 'room', level: 'busy', reason: 'processor', mine: true, owner: '', mayStartNow: true, mayTakeOut: true, ...over,
});
const user = (over = {}) => ({
  workspace: 'lte-a', tool: '', what: 'Render test', share: 31, ask: true, doing: [], idleSince: '', mine: true, owner: '', mayPause: true, needsReason: false, ...over,
});
const labels = (action) => action && [action.face.label, ...action.menu.map((row) => row.label)];

test('a place reads as it is said', () => {
  assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 22, 101, 111].map((place) => roomPlace({ place })), ['Next', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '101st', '111th']);
  assert.equal(roomInLine({ place: 1 }), 'Next in line');
  assert.equal(roomOutcomeWords(line()), '3rd in line. It starts by itself.');
  assert.equal(roomPressedWords([line({ place: 1 })]), '“Fix #101” is next in line.');
  assert.equal(roomPressedWords([line(), line()]), '2 of yours are in line.');
  // A pause makes no room for what waits for its turn at being set up, so that is said for what it is.
  const turn = line({ for: 'turn' });

  assert.deepEqual([[turn], [turn, turn], [turn, line()], []].map(roomPressedWords), ['“Fix #101” is 3rd in line and waits for its turn.', '2 of yours wait for their turn.', '2 of yours are in line.', '']);
  // A tool's words have the workspace's title in quotes already, and one the bell cut short is closed again.
  const tool = (what) => words.roomNamed(line({ kind: 'tool', what }));

  assert.deepEqual(['Storybook', 'Dev server for “Menu stays open”', 'Dev server for “Menu stays o…'].map(tool), ['Storybook', 'Dev server for “Menu stays open”', 'Dev server for “Menu stays o…”']);
  assert.equal(words.roomToolNotice('Storybook', line({ kind: 'tool' })), 'Storybook is 3rd in line and starts by itself.');
  assert.equal(words.roomToolNotice('Menu stays open', line()), '“Menu stays open” is 3rd in line and starts by itself.');
  assert.deepEqual([30_000, 12 * 60_000, 3.5 * 3600_000, 50 * 3600_000, NaN].map(roomSpan), ['', '12 min', '3 h', '2 days', '']);
});

test('what could not be read is never busy or full', () => {
  for (const capacity of [null, undefined, {}, { level: 'full', note: 'could not be read' }, { level: 'odd' }]) {
    assert.equal(roomLevel(capacity), 'ok');
    assert.equal(roomSign(capacity), null);
    assert.equal(roomCanMake(capacity), false);
  }
});

test('an entry\'s one button, by the level and by who asks', () => {
  assert.deepEqual(labels(roomEntryAction(line({ for: 'turn' }))), ['Take it out']);
  assert.deepEqual(labels(roomEntryAction(line())), ['Start now', 'Take it out of line']);
  assert.deepEqual(labels(roomEntryAction(line({ mayStartNow: false }))), ['Take it out']);
  assert.deepEqual(labels(roomEntryAction(line({ level: 'full', mayStartNow: false }))), ['Take it out']);
  assert.deepEqual(labels(roomEntryAction(line({ level: 'full' }))), ['Take it out', 'Start now anyway…'], 'an administrator, who is asked');
  assert.equal(roomEntryAction(line({ mayStartNow: false, mayTakeOut: false })), null);
});

test('the sheet: one thing can start now while busy, several cannot all, and a full Rancher offers neither', () => {
  assert.deepEqual(labels(roomSheetAction([line()], 'busy')), ['Wait in line', 'Start now', 'Take it out of line']);
  assert.deepEqual(labels(roomSheetAction([line(), line()], 'busy')), ['Wait in line', 'Take all 2 out of line']);
  assert.deepEqual(labels(roomSheetAction([line({ level: 'full' })], 'full')), ['Wait in line', 'Take it out of line'], 'nor to an administrator');
  assert.equal(roomSheetAction([], 'busy'), null, 'nothing was asked');
  assert.equal(roomSheetWords({ level: 'busy', reason: 'started' }).what, 'A lot was started here in the last few minutes and is still coming up.');
  assert.deepEqual(['started', 'processor', 'memory', 'pods', ''].map((reason) => roomSheetWords({ level: 'full', reason }).what), [
    'What was just started is still coming up, so there is no room for anything else yet.',
    'Almost all of its processor is in use.',
    'Almost all of its memory is in use.',
    'It has no room to start anything else right now.',
    'It has no room to start anything else right now.',
  ]);
  assert.equal(roomSheetWords({ level: 'busy', reason: 'processor' }).what, 'Most of its processor is in use.', 'that it is slower is said once, by what follows');
  assert.equal(roomSheetWords({ level: 'busy' }).next, 'You can still start work, but it may run slower. Pause something to make room.');
  assert.equal(roomSheetWords({ level: 'full' }).next, 'A workspace or a tool you start waits in line and starts by itself when there is room. Pause something to make room sooner.');
  assert.equal(roomSheetWords({ level: 'full', capacity: roomPreviewCapacity('others', NOW) }).next, 'A workspace or a tool you start waits in line and starts by itself when there is room. Most of what is in use is other people\'s work.');
  assert.equal(roomSheetWords({ level: 'busy', capacity: { ...roomPreviewCapacity('others', NOW), level: 'busy' } }).next, 'You can still start work, but it may run slower. Most of what is in use is other people\'s work.');
  assert.match(roomSheetWords({ level: 'full', reason: 'memory' }).next, /^What you start waits in line/, 'a chat too, when it is memory that is short');
  assert.deepEqual(roomSheetWords({ level: 'busy', eased: true }), { title: 'This Rancher has room again', what: '', next: 'What was in line is starting.' });
  // For one thing the cluster has no room for, which can be so on a Rancher that is hardly used.
  const none = (state) => Object.values(roomSheetWords({ level: 'full', capacity: roomPreviewCapacity(state, NOW), none: '“Fix #101”' }));

  assert.deepEqual(none('busy'), [
    'There is no room for “Fix #101”', 'Everything that runs keeps room for itself, even while it is idle. Too little is left.', 'Pause something to make room. “Fix #101” starts by itself as soon as there is enough.',
  ]);
  assert.equal(none('viewer')[2], '“Fix #101” starts by itself as soon as there is enough.', 'with nothing this person may pause');
  assert.equal(roomSheetWords({ level: 'full', capacity: roomPreviewCapacity('busy', NOW), none: '“Fix #101”', making: true }).next, 'Making room. “Fix #101” starts by itself as soon as there is enough.');
  assert.deepEqual(roomSheetWords({ level: 'full', eased: true, none: '“Fix #101”' }), { title: 'There is room for “Fix #101” now', what: '', next: 'It is starting.' });
  assert.equal(roomBar({ level: 'full', reason: 'memory', memory: { used: 27 * (1024 ** 3), of: 32 * (1024 ** 3) } }).valueText, '27 of 32 GB');
  assert.equal(roomBar({ level: 'busy', reason: 'started', processor: { share: 40 } }), null);
});

test('what it is doing: two things at most, the greater loss first', () => {
  const doing = [{ kind: 'working', since: ago(20) }, { kind: 'server', tool: 'storybook' }, { kind: 'command', since: ago(180) }];

  assert.equal(roomDoingWords(user({ doing }), NOW), 'A command has been running for 3 h, and an agent is working');
  assert.equal(roomDoingWords(user({ ask: false, doing: [{ kind: 'server-idle', tool: 'dev-server', since: ago(120) }] }), NOW), 'Its dev server is on, unused for 2 h');
  assert.equal(roomDoingWords(user({ ask: false, idleSince: ago(180) }), NOW), 'Idle for 3 h');
  assert.equal(roomDoingWords(user({ ask: false }), NOW), 'Idle');
});

test('nothing that would lose something is one press, and the question says what', () => {
  assert.equal(roomPauseQuestion(user({ ask: false, doing: [{ kind: 'server-idle' }] })), null);
  assert.equal(roomPauseQuestion({ ask: true }).title, 'Pause it?', 'with no name to give');

  for (const kind of ['rancher', 'own-tool', 'command', 'tests', 'working', 'asked', 'server']) {
    const at = user({ doing: [{ kind }] });

    assert.equal(roomUserRow(at).label, 'Pause…', kind);
    assert.ok(roomPauseQuestion(at).message.length > 'Its files and conversations are kept.'.length, kind);
  }
  const asked = roomPauseQuestion(user({ doing: [{ kind: 'working' }, { kind: 'rancher' }] }));

  assert.equal(asked.title, 'Pause “Render test”?');
  assert.equal(asked.message, 'Its own Rancher is deleted, with everything in it. Its agent stops half way. It goes on when you open the workspace and ask it to. Its files and conversations are kept.');

  // Somebody else's, to an administrator: always asked, with a reason, even when it is idle.
  const theirs = user({ ask: false, mine: false, owner: 'Alex', needsReason: true });

  assert.equal(roomUserRow(theirs).press, 'ask');
  assert.equal(roomPauseQuestion(theirs).input, true);
  assert.match(roomPauseQuestion(theirs).message, /kept\. Alex sees that you paused it, and why\.$/);
  // Whoever paused it is not told to open it: its owner does.
  const goesOn = (of) => /It goes on when .*? to\./.exec(roomPauseQuestion(user({ doing: [{ kind: 'working' }], ...of })).message)[0];

  assert.deepEqual([{}, { mine: false, owner: 'Alex', needsReason: true }, { mine: undefined, owner: 'Alex', needsReason: true }, { mine: false, owner: '' }].map(goesOn), [
    'It goes on when you open the workspace and ask it to.', 'It goes on when Alex opens the workspace and asks it to.', 'It goes on when Alex opens the workspace and asks it to.', 'It goes on when its owner opens the workspace and asks it to.',
  ]);
  // One of the person's own tools: no workspace round it, so nothing of it is kept.
  assert.doesNotMatch(roomPauseQuestion(user({ workspace: '', tool: 'u-registry' })).message, /are kept/);
});

test('what could not be measured: a Rancher of its own is never left out of what a pause deletes', () => {
  const asked = (over) => roomPauseQuestion({ ask: true, unread: true, ...over }).message;
  const kept = 'Its files and conversations are kept.';

  assert.equal(asked({ doing: [{ kind: 'working' }, { kind: 'rancher' }] }), `Its own Rancher is deleted, with everything in it. Its commands and agents stop. ${ kept }`);
  assert.equal(asked({ doing: [{ kind: 'own-tool', what: 'Registry' }] }), `Its own Registry is deleted, with everything in it. Its commands and agents stop. ${ kept }`);
  assert.equal(asked({ doing: [] }), `Its commands and agents stop. ${ kept }`);
  assert.equal(asked({}), `Its commands and agents stop. If it has its own Rancher, that is deleted. ${ kept }`);
  // dev-api did not answer, and the row's own reading is a minute old: what it knew is said, and what it could not is too.
  assert.equal(asked({ unasked: true, doing: [{ kind: 'rancher' }] }), `Its own Rancher is deleted, with everything in it. Its commands and agents stop. ${ kept }`);
  assert.equal(asked({ unasked: true, doing: [] }), `Its commands and agents stop. If it has its own Rancher, that is deleted. ${ kept }`);
});

test('one of the person\'s own tools is stopped, and everything in it goes', () => {
  const tool = user({ workspace: '', tool: 'u-registry', what: 'Registry', doing: [{ kind: 'own-tool', what: 'Registry' }] });

  assert.deepEqual([roomPauseQuestion(tool).title, roomPauseQuestion(tool).message, roomPauseQuestion(tool).confirmLabel], [
    'Stop Registry?', 'Everything in it is deleted, its sign-in too. It starts empty next time.', 'Stop it',
  ]);
  const said = (state, of) => words.roomPausingWords({ state, why: 'It timed out.' }, { tool: roomUserRow(of).tool });

  assert.deepEqual(['pausing', 'paused', 'refused'].map((state) => said(state, tool)), ['Stopping…', 'Stopped', 'It was not stopped. It timed out.']);
  assert.deepEqual(['pausing', 'paused', 'refused'].map((state) => said(state, user())), ['Pausing…', 'Paused', 'It was not paused. It timed out.']);
  assert.equal(words.roomRefused(''), 'It was not paused. It did not answer.', 'with no reason given');
  assert.equal(words.roomRefused('its agent still runs.'), 'It was not paused. Its agent still runs.', 'a sentence of its own, whatever was sent');
  assert.equal(words.roomRefused('Its agent still runs. Try again.', { named: '“Fix #101”' }), '“Fix #101” was not paused. Its agent still runs. Try again.', 'where no row beside it says which');
});

test('the largest: five rows, idle first, each in the place it was first drawn', () => {
  const capacity = roomPreviewCapacity('busy', NOW);
  const first = roomUsers(capacity, { now: NOW });

  assert.deepEqual([first.idle.length, first.busy.length, first.more], [2, 3, 2]);
  assert.equal(first.busy[0].title, 'Render test');
  const order = capacity.users.map((it) => ({ key: roomUserKey(it), idle: !it.ask }));
  // An idle one that began to work stays where it was, and is no longer one press.
  const later = { ...capacity, users: [user({ workspace: 'lte-new', share: 90 }), ...capacity.users.map((it) => (it.ask ? it : { ...it, ask: true, doing: [{ kind: 'working' }] })).reverse()] };
  const drawn = roomUsers(later, { order, all: true, now: NOW });

  assert.deepEqual(drawn.idle.map((row) => row.key), first.idle.map((row) => row.key));
  assert.ok(drawn.idle.every((row) => row.press === 'ask'));
  assert.equal(drawn.busy[drawn.busy.length - 1].key, 'w:lte-new');
  assert.ok(roomUsers(roomPreviewCapacity('nothing-idle', NOW)).note);
  // Other people's: a count and a share; a shared one to read only has its owner and no button.
  const others = roomUsers(roomPreviewCapacity('others', NOW));

  assert.deepEqual(others.others, { text: 'Other people\'s workspaces, 3', share: '41%' });
  assert.deepEqual([others.busy[0].whose, others.busy[0].words, others.busy[0].press], ['Alex\'s', 'Ask Alex to pause it.', '']);
  assert.ok(others.rest, 'Rancher itself uses the most');
  assert.equal(first.rest, null);
});

test('for one thing with no room, an idle workspace helps as much as a busy one: no share is said, and idle ones are listed', () => {
  const base = roomPreviewCapacity('busy', NOW);
  const capacity = { ...base, level: 'ok', reason: '', users: [base.users[0], { ...base.users[6], share: 0 }], others: { count: 3, share: 41 }, rest: { share: 60 } };
  const of = roomUsers(capacity, { none: '“Fix #101”', now: NOW });

  assert.deepEqual([of.heading, of.idle.map((row) => [row.title, row.share]), of.busy.map((row) => row.share), of.others, of.rest], [
    'Running here', [['Review #41', '']], [''], { text: 'Other people\'s workspaces, 3', share: '' }, null,
  ]);
  const alone = { ...capacity, users: [base.users[0]] };

  assert.match(roomUsers(alone, { none: '“Fix #101”', now: NOW }).note, /^Nothing here is idle\. Pausing one/);
  assert.equal(roomUsers(alone, { none: '“Fix #101”', making: true, now: NOW }).note, '', 'not while a pause is making room');
  assert.deepEqual([roomUsers(capacity, { now: NOW }).heading, roomUsers(capacity, { now: NOW }).idle[0].share], ['Using the most processor', '0%']);
});

test('one that has left the reading says so, and offers nothing: pausing it would make no room', () => {
  const idle = user({ workspace: 'lte-a', ask: false, doing: [], share: 0, gone: true });
  const used = user({ workspace: 'lte-b' });
  const of = roomUsers({ level: 'full', reason: 'processor', users: [idle, used] }, { order: [{ key: 'w:lte-a', idle: true }], now: NOW });

  assert.deepEqual([of.idle[0].words, of.idle[0].share, of.idle[0].press, of.idle[0].off, of.idle[0].working], ['Uses next to nothing now.', '', '', true, false]);
  assert.match(of.note, /^Nothing idle is using much\./);
  assert.equal(roomUserRow({ ...used, gone: true }, NOW).working, false, 'nor does it say what it did last');
  assert.equal(roomUserRow({ ...idle, mayPause: false }, NOW).off, false, 'with no button, there is none to turn off');
});

test('nothing idle is said of what the rows are now, not of what they were when the sheet opened', () => {
  const capacity = { level: 'full', users: [user({ workspace: 'lte-a', ask: false }), user({ workspace: 'lte-b' })] };
  const order = [{ key: 'w:lte-a', idle: true }, { key: 'w:lte-b', idle: false }];
  const said = (users, of = {}) => [roomUsers({ ...capacity, users }, { order, now: NOW, ...of }).note !== '', roomUsersTurned({ ...capacity, users }, { order, ...of })];
  const [a, b] = capacity.users;

  assert.deepEqual(said([a, b]), [false, false]);
  assert.deepEqual(said([{ ...a, ask: true }, b]), [true, true], 'the idle one began to work');
  assert.deepEqual(said([a, { ...b, ask: false }]), [false, true], 'one in use has gone idle');
  assert.deepEqual(said([{ ...a, ask: true }, { ...b, ask: false }]), [false, true], 'both');
  // One paused here is neither: it does not count as idle, and it did not turn.
  assert.deepEqual(said([a, b], { paused: ['w:lte-a'] }), [true, false]);
  assert.deepEqual(said([a, { ...b, ask: false }], { paused: ['w:lte-b'] }), [false, false]);
  assert.deepEqual(said([a, b], { paused: ['w:lte-a', 'w:lte-b'] }), [false, false], 'with nothing left to pause there is nothing to say');
});

test('the workspace\'s own page', () => {
  const view = (over) => roomWorkspaceView({ title: 'lte-issue-101', ...over });
  const seen = (over) => {
    const it = view(over);

    return [it.heading, it.line, labels(it.action)];
  };

  assert.deepEqual(seen({ line: line({ for: 'turn' }) }), ['“lte-issue-101” is 3rd in line', 'Two workspaces are being set up. It starts by itself after them.', ['Take it out']]);
  assert.deepEqual(seen({ line: line(), withAgent: true, canMake: true }), ['“lte-issue-101” is 3rd in line', 'This Rancher is busy. It starts by itself when there is room, and its agent with it.', ['Start now', 'Make room', 'Take it out of line']]);
  assert.deepEqual(seen({ line: line({ level: 'full', mayStartNow: false }), canMake: true })[2], ['Make room', 'Take it out of line']);
  assert.deepEqual(seen({ line: line({ level: 'full' }), canMake: true })[2], ['Make room', 'Take it out of line', 'Start now anyway…']);
  assert.deepEqual(seen({ line: line({ level: 'full', mayStartNow: false }) })[2], ['Take it out']);
  assert.deepEqual(seen({ held: { level: 'busy', mayStartNow: true }, canMake: true }), ['“lte-issue-101” is paused', 'This Rancher is busy, so it did not start by itself.', ['Start now', 'Make room']], 'a start does not wait there');
  assert.deepEqual(seen({ held: { level: 'full', mayStartNow: true }, canMake: true })[2], ['Wait in line', 'Make room']);
  assert.deepEqual(seen({ takenOut: true }), ['“lte-issue-101” was not made', 'It was taken out of line.', ['Make it now']]);
  assert.deepEqual(seen({ takenOut: true, mayMake: false })[2], null, 'a viewer is told, and offered nothing');
  assert.deepEqual(seen({ line: line({ mine: false, mayStartNow: false, mayTakeOut: false }) }), ['“lte-issue-101” is 3rd in line', 'It starts by itself when there is room.', null]);
});

test('the question before starting something on a full Rancher names it', () => {
  const asked = (of) => words.roomStartQuestion(of).title;

  assert.deepEqual([line(), line({ kind: 'tool', what: 'Dev server for “Fix #101”' }), { id: 'q-1' }].map(asked), [
    'Start “Fix #101” on a full Rancher?', 'Start Dev server for “Fix #101” on a full Rancher?', 'Start it on a full Rancher?',
  ]);
});

test('a conversation and the sign', () => {
  assert.equal(roomChatWords(line({ place: 2 })), '2nd in line. Your message goes when there is room.');
  assert.equal(roomChatWords(line({ place: 2, for: 'turn' })), '2nd in line. Your message goes when its turn comes.');
  assert.equal(roomChatAction(line(), roomPreviewCapacity('busy')).label, 'Start now');
  assert.equal(roomChatAction(line({ level: 'full' }), roomPreviewCapacity('full')).label, 'Make room');
  assert.equal(roomChatAction(line({ level: 'full' }), { level: 'full', users: [] }), null);
  assert.equal(roomWakeWords(null), 'Starting its workspace…');
  assert.equal(roomWakeWords(line({ place: 1 })), 'Its workspace is next in line.');
  assert.deepEqual(roomSign({ level: 'full', line: [line(), line({ mine: false })] }), { level: 'full', tone: 'error', text: 'This Rancher is full', count: '1 in line', word: 'Full' });
});

test('a made-up busy Rancher has nothing wait for room, as a real one has not', () => {
  const busy = ROOM_PREVIEWS.filter((state) => roomPreviewCapacity(state, NOW)?.level === 'busy');

  assert.deepEqual(busy, ['busy', 'busy-many', 'nothing-idle', 'held-busy']);
  for (const state of busy) {
    assert.ok(roomPreviewCapacity(state, NOW).line.every((it) => it.for === 'turn'), state);
    assert.deepEqual(roomPreviewSheet(state, NOW)?.pressed || [], [], `${ state }: its sheet is the sign's, with no Wait in line`);
  }
  assert.equal(roomPressedWords(roomPreviewCapacity('busy-many', NOW).line), '13 of yours wait for their turn.');
  assert.match(roomWorkspaceView({ title: 'Fix #103', ...roomPreviewWorkspace('busy', NOW) }).line, /^Two workspaces are being set up\./);
  for (const state of ['full', 'line-13', 'eased']) {
    assert.ok(roomPreviewCapacity(state, NOW).line.every((it) => it.for === 'room'), state);
  }
  // A reading that failed is only looked at once something was pressed and had no room.
  assert.deepEqual([roomPreviewSheet('unread', NOW)].map(({ level, pressed }) => [level, pressed[0].for, pressed[0].level]), [['full', 'room', 'full']]);
});

test('a workspace that is held says so without saying that this Rancher is full, which has ended by then', () => {
  assert.equal(words.ROOM_SLOWED, 'Slower for now, to make room for other work. It speeds up by itself.');
  assert.match(CAPACITY_SLOWED_NOTE, /^This workspace is slower for now, to make room for other work on this Rancher\. /);
});

test('no sentence uses the words of the machinery', () => {
  const source = Object.values(words).map((it) => (typeof it === 'string' ? it : JSON.stringify(it) || '')).join('\n');
  const said = [source];

  for (const state of ROOM_PREVIEWS) {
    const capacity = roomPreviewCapacity(state, NOW);

    for (const level of ['busy', 'full']) {
      for (const reason of ['processor', 'memory', 'started', 'pods', '']) {
        said.push(...Object.values(roomSheetWords({ level, reason, capacity })));
      }
    }
    said.push(...(capacity?.users || []).flatMap((it) => [roomDoingWords(it, NOW), roomPauseQuestion(it)?.message || '']));
  }
  assert.doesNotMatch(said.join('\n'), /governor|cgroup|\bpods?\b|\bnode|capacity|\bscale|queue|machine/i);
});
