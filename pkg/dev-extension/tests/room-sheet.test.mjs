// The one sheet about a Rancher with no room (designs/capacity/design.md, sections 1 to 3 and 5): when it opens, that
// nothing at work is paused with one press, and that a page that cannot read holds nothing back.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

import { Vue, compile, mount, flush, click, stub } from './sfc-mount-rig.mjs';
import { roomModule, roomPieces } from './room-rig.mjs';
import { roomPreviewCapacity } from '../room-previews.mjs';
import { roomChatTitle } from '../room-words.mjs';

const AT = Date.now();
const many = roomPreviewCapacity('line-13', AT);
const clone = (it) => JSON.parse(JSON.stringify(it));

function sheet(answer, options) {
  window.sessionStorage.clear();
  const module = roomModule(answer);
  const { RoomSheet } = roomPieces(module, options);
  const page = mount(() => Vue.h(RoomSheet));
  const at = (id) => page.host.querySelector(id);

  return {
    module, page, at, text: () => page.host.textContent, title: () => at('h1')?.textContent || '', row: (name) => at(`[data-testid="dev-room-user-w:${ name }"]`),
  };
}

test('thirteen presses open it once, about all of them; the next press of the same busy spell does not', async() => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const it = sheet();

  it.module.push(clone(many));
  for (const line of many.line) {
    assert.equal(it.module.startAnswered({ line }), 'in-line');
    mock.timers.tick(300);
  }
  await flush();
  assert.equal(it.title(), '', 'not while they are still being pressed');
  mock.timers.tick(1000);
  await flush();
  assert.equal(it.title(), 'This Rancher is full');
  assert.match(it.text(), /13 of yours are in line\./);
  assert.match(it.at('footer').textContent, /Take all 13 out of line/);
  assert.ok(it.at('footer').querySelector('[data-stub="Stack"]').hasAttribute('fill'), 'on a phone the one action has the footer\'s width');
  click(it.at('footer [data-id="wait"]'));
  await flush();
  assert.equal(it.title(), '');

  it.module.startAnswered({ line: many.line[0] });
  mock.timers.tick(5000);
  await flush();
  assert.equal(it.title(), '', 'the card says it');

  // Room in between: the next one is a new spell. A reading that says it could not tell is no room.
  const again = async() => {
    it.module.push(clone(many));
    it.module.startAnswered({ line: many.line[0] });
    mock.timers.tick(1000);
    await flush();
  };

  it.module.push({ level: 'ok', note: 'could not be read' });
  await again();
  assert.equal(it.title(), '');
  it.module.push({ level: 'ok', note: '' });
  await again();
  assert.equal(it.title(), 'This Rancher is full');
  it.page.unmount();
  mock.timers.reset();
});

test('no sheet for a turn, for what nobody pressed here, nor for a workspace that was only opened', async() => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const it = sheet();
  const [line] = many.line;

  assert.equal(it.module.startAnswered({ line: { ...line, for: 'turn' } }), 'in-line');
  assert.equal(it.module.startAnswered({ line }, { press: false }), 'in-line');
  assert.equal(it.module.startAnswered({ held: { level: 'full' } }), 'held');
  assert.equal(it.module.startAnswered({ name: 'lte-a' }), 'started');
  assert.equal(it.module.startAnswered(null), 'started');
  mock.timers.tick(5000);
  await flush();
  assert.equal(it.title(), '');
  it.page.unmount();
  mock.timers.reset();
});

test('an older dev-api and a failed read leave the level at ok', async() => {
  let status = 404;
  const it = sheet((path) => {
    throw Object.assign(new Error('No such path.'), { status, path });
  });

  it.module.push(await it.module.read());
  assert.deepEqual([it.module.levelNow(), it.module.room.state, it.module.linesNow()], ['ok', 'none', []]);
  await it.module.read();
  assert.equal(it.module.asked.length, 1, 'and is not asked again at once');

  const failing = sheet(() => {
    throw Object.assign(new Error('timed out'), { status });
  });

  status = 504;
  failing.module.push(roomPreviewCapacity('full', AT));
  assert.equal(failing.module.levelNow(), 'full');
  await assert.rejects(failing.module.read());
  assert.equal(failing.module.levelNow(), 'ok');
  failing.module.openRoom();
  await flush();
  assert.match(failing.text(), /What is using this Rancher could not be read\./);
  it.page.unmount();
  failing.page.unmount();
});

test('one press pauses what is idle, and asks when it has begun to work since the row was drawn', async() => {
  let loses = { ask: false, doing: [] };
  const it = sheet((path) => (path.endsWith('/pause') ? loses : { paused: true }));

  it.module.push(roomPreviewCapacity('busy', AT));
  it.module.openRoom();
  await flush();
  const idle = it.row('lte-issue-88');

  assert.equal(idle.querySelector('button').textContent.trim(), 'Pause');
  loses = { ask: true, doing: [{ kind: 'working' }] };
  click(idle.querySelector('button'));
  await flush(8);
  assert.match(it.at('[role="alertdialog"]').textContent, /Pause “Fix #88”\?Its agent stops half way\./);
  click(it.at('[data-id="no"]'));
  await flush(8);
  assert.ok(!it.module.asked.some((call) => call.startsWith('POST')), 'no is no');

  loses = { ask: false, doing: [] };
  click(idle.querySelector('button'));
  await flush(8);
  assert.deepEqual(it.module.asked.filter((call) => call.startsWith('POST')), ['POST /workspaces/lte-issue-88/running {"running":false,"pause":true,"reason":"","tool":""}']);
  assert.match(it.row('lte-issue-88').textContent, /Paused/);

  // Gone from the reading, it stays where it was until the sheet closes.
  const rows = () => [...it.page.host.querySelectorAll('[data-testid^="dev-room-user-w"]')].map((el) => el.dataset.testid);
  const before = rows();

  it.module.push({ ...roomPreviewCapacity('busy', AT), users: roomPreviewCapacity('busy', AT).users.filter((user) => user.workspace !== 'lte-issue-88').reverse() });
  await flush();
  assert.deepEqual(rows(), before);
  it.page.unmount();
});

test('what a pause would lose could not be read: it is asked about', async() => {
  const it = sheet((path) => {
    if (path.endsWith('/pause')) {
      throw new Error('timed out');
    }

    return {};
  });

  it.module.push(roomPreviewCapacity('busy', AT));
  it.module.openRoom();
  await flush();
  click(it.row('lte-issue-88').querySelector('button'));
  await flush(8);
  assert.match(it.at('[role="alertdialog"]').textContent, /Its commands and agents stop\. If it has its own Rancher, that is deleted\. Its files/);
  it.page.unmount();
});

test('room again while it is open: it says so and asks nothing', async() => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const it = sheet();

  it.module.push(roomPreviewCapacity('full', AT));
  it.module.startAnswered({ line: roomPreviewCapacity('full', AT).line[0] });
  mock.timers.tick(1000);
  await flush();
  assert.equal(it.title(), 'This Rancher is full');
  assert.doesNotMatch(it.text(), /Start now/);
  it.module.push(roomPreviewCapacity('eased', AT));
  await flush();
  assert.equal(it.title(), 'This Rancher has room again');
  assert.equal(it.at('footer').textContent, '');
  it.page.unmount();
  mock.timers.reset();
});

test('for one thing with no room it is about that, on a Rancher that is hardly used too, until there is room for it', async() => {
  const it = sheet();
  const base = roomPreviewCapacity('busy', AT);
  const [used, idle] = [base.users[0], base.users[6]];
  const quiet = { ...base, level: 'ok', reason: '', line: [], users: [{ ...used, share: 3 }, { ...idle, share: 0 }] };

  it.module.push(clone(quiet));
  assert.deepEqual([it.module.canMakeRoom(), it.module.canPauseHere()], [false, true]);
  it.module.openRoomFor('“Fix #101”');
  await flush();
  assert.equal(it.title(), 'There is no room for “Fix #101”');
  assert.match(it.text(), /Pause something to make room\. “Fix #101” starts by itself as soon as there is enough\./);
  assert.ok(it.row('lte-pr-41').querySelector('button'), 'one that uses nothing is what to pause');
  assert.doesNotMatch(it.text(), /\d%/, 'and no share says that it would not help');
  assert.equal(it.at('[data-stub="UiProgressBar"]'), null, 'nor a bar that is nearly empty');

  it.module.roomFound('“Fix #102”', true);
  await flush();
  assert.equal(it.title(), 'There is no room for “Fix #101”', 'something else found room');
  it.module.roomFound('“Fix #101”', true);
  await flush();
  assert.deepEqual([it.title(), /It is starting\./.test(it.text())], ['There is room for “Fix #101” now', true]);
  assert.equal(it.at('[data-testid="dev-room-users"]'), null, 'and nothing to pause for it any more');

  // The next one, opened from the sign, is about this Rancher again.
  it.module.closeRoom();
  it.module.push(clone(base));
  it.module.openRoom();
  await flush();
  assert.equal(it.title(), 'This Rancher is busy');
  it.page.unmount();
});

test('once something is paused for one thing, nobody is told to stop what is at work, until a minute has not made room', async() => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const it = sheet((path) => (path.endsWith('/pause') ? { ask: false, doing: [] } : {}));
  const base = roomPreviewCapacity('busy', AT);
  const quiet = { ...base, level: 'ok', reason: '', line: [], users: [{ ...base.users[0], share: 3 }, { ...base.users[6], share: 0 }] };
  const says = () => [/Making room\. “Fix #101” starts/, /Pause something/, /Nothing here is idle/].map((words) => words.test(it.text()));
  const lists = () => [...it.page.host.querySelectorAll('[data-stub="UiList"]')].map((el) => el.getAttribute('label'));

  it.module.push(clone(quiet));
  it.module.openRoomFor('“Fix #101”');
  await flush();
  assert.deepEqual([says(), lists().includes('Idle')], [[false, true, false], true]);
  click(it.row('lte-pr-41').querySelector('button'));
  await flush(8);
  assert.match(it.row('lte-pr-41').textContent, /Paused/);
  assert.deepEqual([says(), lists().includes('Idle'), lists().includes('In use')], [[true, false, false], false, true]);

  mock.timers.tick(59_000);
  await flush();
  assert.deepEqual(says(), [true, false, false]);
  mock.timers.tick(2_000);
  await flush();
  assert.deepEqual([says(), lists().includes('Idle')], [[false, true, true], false], 'a minute after, still without room');

  // Closed and opened again it is still making room for that one, and for nothing else.
  click(it.row('lte-render-test').querySelector('button'));
  await flush(8);
  for (const [named, making] of [['“Fix #101”', true], ['“Fix #102”', false]]) {
    it.module.closeRoom();
    await flush();
    it.module.openRoomFor(named);
    await flush();
    assert.deepEqual([/Making room\./.test(it.text()), /Pause something/.test(it.text())], [making, !making], named);
  }
  it.page.unmount();
  mock.timers.reset();
});

test('a pause that has just been pressed is making room, and one that was refused is not', async() => {
  let refuse = null;
  const it = sheet((path) => (path.endsWith('/pause') ? { ask: false, doing: [] } : new Promise((_, no) => {
    refuse = () => no(new Error('Its agent still runs. Try again.'));
  })));
  const base = roomPreviewCapacity('busy', AT);

  it.module.push({ ...clone(base), level: 'ok', reason: '' });
  it.module.openRoomFor('“Fix #101”');
  await flush();
  click(it.row('lte-pr-41').querySelector('button'));
  await flush(8);
  assert.match(it.text(), /Making room\./);
  refuse();
  await flush(8);
  assert.match(it.text(), /It was not paused\. Its agent still runs\. Try again\./);
  assert.match(it.text(), /Pause something to make room\./);
  it.page.unmount();
});

test('the one thing was paused elsewhere, or can\'t start for another reason: the sheet that is open for it closes', async() => {
  const it = sheet();

  it.module.push({ ...roomPreviewCapacity('busy', AT), level: 'ok', reason: '' });
  it.module.openRoomFor('“Fix #101”');
  await flush();
  it.module.roomFound('“Fix #102”', false);
  await flush();
  assert.notEqual(it.title(), '', 'something else');
  it.module.roomFound('“Fix #101”', false);
  await flush();
  assert.equal(it.title(), '');
  it.page.unmount();
});

test('one that uses next to nothing keeps its place, with its button off, until it is well in the reading again', async() => {
  let refuse = false;
  const it = sheet((path) => {
    if (refuse && !path.endsWith('/pause')) {
      throw new Error('Its agent still runs. Try again.');
    }

    return path.endsWith('/pause') ? { ask: false, doing: [] } : {};
  }, { narrow: true });
  const base = roomPreviewCapacity('busy', AT);
  const [used, idle] = [base.users.find((user) => user.ask), base.users.find((user) => !user.ask)];
  const [a, b] = [{ ...idle, workspace: 'lte-a', share: 4 }, { ...used, workspace: 'lte-b', share: 40 }];
  const push = async(users, over = {}) => {
    it.module.push({ ...clone(base), level: 'full', reason: 'processor', ...over, users: clone(users) });
    await flush();
  };
  const said = (name) => {
    const button = it.row(name).querySelector('button');

    return [/Uses next to nothing now\./.test(it.row(name).textContent), !button ? 'none' : button.disabled ? 'off' : 'on', /Nothing idle is using much/.test(it.text())];
  };

  await push([a, b]);
  it.module.openRoom();
  await flush();
  assert.deepEqual(said('lte-a'), [false, 'on', false]);
  await push([b]);
  assert.deepEqual(said('lte-a'), [true, 'off', true]);
  await push([b, { ...a, share: 1 }]);
  assert.deepEqual(said('lte-a'), [true, 'off', true], 'back at 1%, which comes and goes');
  await push([b, { ...a, share: 2 }]);
  assert.deepEqual(said('lte-a'), [false, 'on', false]);
  await push([b]);
  await push([b, { ...a, share: 1, ask: true, doing: [{ kind: 'working' }] }]);
  assert.deepEqual(said('lte-a').slice(0, 2), [false, 'on'], 'at work, however little it uses');
  // What was at work and has left the reading no longer says that it is.
  await push([a]);
  assert.deepEqual(said('lte-b'), [true, 'off', false]);

  // Short of pods, one that uses nothing helps as much as any.
  await push([b], { reason: 'pods' });
  assert.deepEqual(said('lte-a').slice(0, 2), [false, 'on']);

  // With room again nothing has to be told apart by how little it uses.
  await push([b]);
  assert.deepEqual(said('lte-a').slice(0, 2), [true, 'off']);
  await push([b, { ...a, share: 0 }], { level: 'ok', reason: '' });
  assert.deepEqual(said('lte-a').slice(0, 2), [false, 'on']);

  // Its own pause was refused: it says why, and can be asked again.
  await push([a, b]);
  refuse = true;
  click(it.row('lte-a').querySelector('button'));
  await flush(8);
  await push([b]);
  assert.match(it.row('lte-a').textContent, /It was not paused\. Its agent still runs\. Try again\./);
  assert.equal(said('lte-a')[1], 'on');
  refuse = false;
  click(it.row('lte-a').querySelector('button'));
  await flush(8);
  assert.match(it.row('lte-a').textContent, /Paused/);
  assert.equal(said('lte-a')[1], 'none');

  // For one thing with no room, what uses nothing is the first to pause.
  it.module.closeRoom();
  await push([a, b]);
  it.module.openRoomFor('“Fix #101”');
  await flush();
  await push([b]);
  assert.deepEqual(said('lte-a').slice(0, 2), [false, 'on']);
  it.page.unmount();
});

test('beside its words, one that uses next to nothing has no button: no row moves for that', async() => {
  const it = sheet();
  const base = roomPreviewCapacity('busy', AT);

  it.module.push(clone(base));
  it.module.openRoom();
  await flush();
  assert.ok(it.row('lte-pr-41').querySelector('button'));
  it.module.push({ ...clone(base), users: clone(base).users.filter((user) => user.workspace !== 'lte-pr-41') });
  await flush();
  assert.match(it.row('lte-pr-41').textContent, /Uses next to nothing now\./);
  assert.equal(it.row('lte-pr-41').querySelector('button'), null);
  it.page.unmount();
});

test('it is no reason to stay quiet about a full Rancher later', async() => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const it = sheet();

  it.module.push({ ...roomPreviewCapacity('busy', AT), level: 'ok', reason: '' });
  it.module.openRoomFor('“Fix #101”');
  it.module.closeRoom();
  it.module.push(clone(many));
  it.module.startAnswered({ line: many.line[0] });
  mock.timers.tick(1000);
  await flush();
  assert.equal(it.title(), 'This Rancher is full');
  it.page.unmount();
  mock.timers.reset();
});

test('with room again, what uses nothing does not come into the list that is open', async() => {
  const it = sheet();
  const busy = roomPreviewCapacity('busy', AT);
  const rows = () => [...it.page.host.querySelectorAll('[data-testid^="dev-room-user-w"]')].map((el) => el.dataset.testid);

  it.module.push(clone(busy));
  it.module.openRoom();
  await flush();
  const before = rows();

  it.module.push({ ...clone(busy), level: 'ok', reason: '', users: [...clone(busy).users, { ...busy.users[6], workspace: 'lte-asleep', share: 0 }] });
  await flush();
  assert.equal(it.title(), 'This Rancher has room again');
  assert.deepEqual(rows(), before);
  it.page.unmount();
});

test('a row that turns from in use to idle keeps its place, and neither caption is drawn until the sheet is opened again', async() => {
  const it = sheet();
  const busy = roomPreviewCapacity('busy', AT);
  const rows = () => [...it.page.host.querySelectorAll('[data-testid^="dev-room-user-w"]')].map((el) => el.dataset.testid);
  // A row says "Idle" of itself too: only what stands over the rows is a caption.
  const captions = () => [...it.page.host.querySelectorAll('[data-stub="UiText"]')].filter((el) => !el.closest('[data-testid^="dev-room-user-w"]')).map((el) => el.textContent.trim()).filter((text) => ['Idle', 'In use'].includes(text));
  const lists = () => [...it.page.host.querySelectorAll('[data-stub="UiList"]')].map((el) => el.getAttribute('label'));

  it.module.push(clone(busy));
  it.module.openRoom();
  await flush();
  const before = rows();

  assert.deepEqual(captions(), ['Idle', 'In use']);
  assert.equal(it.at('[data-stub="Divider"]'), null);
  const turned = { ...clone(busy), users: clone(busy).users.map((user) => ({ ...user, ask: false, doing: [], idleSince: new Date(AT).toISOString() })) };

  it.module.push(turned);
  await flush();
  assert.deepEqual([captions(), rows()], [[], before]);
  assert.ok(lists().every((label) => /^Using the most/.test(label)), 'nor heard');
  assert.ok(it.at('[data-stub="Divider"]'), 'and the two lists are drawn as one');
  // And not again when it goes back: what they said has already been untrue once.
  it.module.push(clone(busy));
  await flush();
  assert.deepEqual(captions(), []);

  it.module.closeRoom();
  await flush();
  it.module.openRoom();
  await flush();
  assert.deepEqual(captions(), ['Idle', 'In use']);
  it.page.unmount();
});

test('what was paused here is neither idle nor in use: with nothing else idle that is said, and the captions stay', async() => {
  const it = sheet((path) => (path.endsWith('/pause') ? { ask: path.includes('lte-b'), doing: [] } : {}));
  const base = roomPreviewCapacity('busy', AT);
  const [idle, used] = [base.users.find((user) => !user.ask), base.users.find((user) => user.ask)];
  const a = { ...clone(idle), workspace: 'lte-a' };
  const [b, c] = ['lte-b', 'lte-c'].map((workspace) => ({ ...clone(used), workspace }));
  const note = () => /Nothing idle is using much/.test(it.text());
  const captioned = (label = 'In use') => [...it.page.host.querySelectorAll('[data-stub="UiList"]')].some((el) => el.getAttribute('label') === label);

  it.module.push({ ...base, users: [a, b, c] });
  it.module.openRoom();
  await flush();
  assert.equal(note(), false);
  click(it.row('lte-a').querySelector('button'));
  await flush(8);
  assert.match(it.row('lte-a').textContent, /Paused/);
  assert.deepEqual([note(), captioned('Idle')], [true, true]);

  // Its last reading before it is down has nothing running in it: it did not go idle, it was paused.
  click(it.row('lte-b').querySelector('button'));
  await flush(8);
  click(it.at('[data-id="yes"]'));
  await flush(8);
  assert.match(it.row('lte-b').textContent, /Paused/);
  it.module.push({ ...base, users: [{ ...b, ask: false, doing: [] }, c] });
  await flush();
  assert.equal(captioned(), true);
  it.page.unmount();
});

test('on a phone every Pause is the same button, one press or asked', async() => {
  const variants = (it) => [...it.page.host.querySelectorAll('[data-testid^="dev-room-user-w"] button')].map((el) => `${ el.textContent.trim() } ${ el.dataset.variant }`);
  const drawn = async(options) => {
    const it = sheet(() => ({}), options);

    it.module.push(roomPreviewCapacity('busy', AT));
    it.module.openRoom();
    await flush();
    const seen = [...new Set(variants(it))].sort();

    it.page.unmount();

    return seen;
  };

  assert.deepEqual(await drawn({ narrow: true }), ['Pause secondary', 'Pause… secondary']);
  assert.deepEqual(await drawn({}), ['Pause secondary', 'Pause… tertiary']);
});

test('on a phone the line\'s rows are one press each, and every pause has a line of its own', async() => {
  const it = sheet(() => ({}), { narrow: true });

  it.module.push(clone(many));
  it.module.openRoom();
  await flush();
  click(it.at('[data-id="disclose"]'));
  await flush();
  assert.equal(it.page.host.querySelectorAll('[data-testid="dev-room-line-row"]').length, 13);
  assert.equal(it.page.host.querySelectorAll('[data-testid="dev-room-line-row"][aria-haspopup="dialog"] [name="icon-chevron-right"]').length, 13, 'each with the mark that it opens something');
  assert.equal(it.page.host.querySelectorAll('[data-action]').length, 0, 'no button per row');
  it.page.unmount();
});

test('Start now anyway asks about what it was pressed on', async() => {
  const module = roomModule();
  const asked = [];
  const [line] = roomPreviewCapacity('full-admin', AT).line;

  await module.roomAct('start-anyway', line, async(question) => {
    asked.push(question.title);

    return null;
  });
  assert.deepEqual([asked, module.asked], [['Start “Fix #103” on a full Rancher?'], []]);
});

test('a press on the line that is refused says what it was about, its title in quotes', async() => {
  const module = roomModule(() => {
    throw new Error('It did not answer.');
  });
  const { RoomAction, RoomLine } = roomPieces(module, { narrow: true });
  const [line] = roomPreviewCapacity('busy', AT).line;
  const said = [];
  const list = Vue.ref(null);
  const page = mount(() => [Vue.h(RoomAction, { line, onFailed: (words) => said.push(words) }), Vue.h(RoomLine, { lines: [line], ref: list })]);

  click(page.host.querySelector('[data-id="take-out"]'));
  await flush(8);
  list.value.picked = { line, to: null };
  await list.value.act('take-out');
  said.push(list.value.error);
  assert.deepEqual(said, ['“Fix #103”: It did not answer.', '“Fix #103”: It did not answer.']);
  page.unmount();
});

test('a message to a chat at rest: the sheet\'s row says what waits, and opens the workspace at that chat', () => {
  const module = roomModule();
  const [given] = roomPreviewCapacity('full', AT).line;
  const line = {
    ...given, id: 'q-w', kind: 'agent', wake: true, what: 'Second look', about: '', workspace: 'lte-a', conversation: 'p-lte-a-2', mine: true,
  };

  for (const narrow of [false, true]) {
    const { RoomLine } = roomPieces(module, { narrow });
    const list = Vue.ref(null);
    const page = mount(() => Vue.h(RoomLine, { lines: [line, { ...given, id: 'q-x', workspace: 'lte-b' }], about: { 'lte-a': 'Menu stays open after Escape' }, ref: list }));
    const [row, other] = page.host.querySelectorAll('[data-testid="dev-room-line-row"]');

    assert.match(row.textContent.replace(/\s+/g, ' '), /Second look ?A message to this chat/, 'not what the workspace is about');
    assert.deepEqual(list.value.rows.map(({ to }) => [to.params.workspace, to.query]), [['lte-a', { open: 'conversation', focus: 'p-lte-a-2' }], ['lte-b', undefined]]);
    assert.doesNotMatch(other.textContent, /A message/);
    page.unmount();
  }
});

test('a chat\'s tab is marked while its agent waits for room, and not once that works', () => {
  const module = roomModule();
  const marks = Object.fromEntries(['CliMark', 'Row', 'SMenu', 'UiDot', 'UiIconButton', 'UiInput', 'UiText'].map((name) => [name, stub(name)]));
  const Tab = compile('components/tabbed/ConversationTab.vue', { ...marks, ...module, roomChatTitle, agentLabel: (state) => state, cliMark: () => ({ label: 'Claude' }) });
  const tab = (agent) => {
    const page = mount(() => Vue.h(Tab, { conversation: { id: 'p-lte-a-2', title: 'Second look' }, agent }));
    const dot = page.host.querySelector('[data-stub="UiDot"]');
    const mark = page.host.querySelector('[data-stub="CliMark"]');

    page.unmount();

    return dot ? [dot.getAttribute('tone'), dot.getAttribute('title')] : [mark.getAttribute('status')];
  };
  const stop = module.watchRoom();

  module.push({ level: 'full', line: [{ id: 'q-w', kind: 'agent', wake: true, conversation: 'p-lte-a-2', place: 2 }], ended: [] });
  assert.deepEqual([tab('idle'), tab('working')], [['waiting', 'Claude · Waiting for room, 2nd in line'], ['working']]);
  module.push({ level: 'full', line: [], ended: [] });
  assert.deepEqual(tab('idle'), ['idle']);
  stop();
});
