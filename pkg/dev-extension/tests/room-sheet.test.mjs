// The one sheet about a Rancher with no room (designs/capacity/design.md, sections 1 to 3 and 5): when it opens, that
// nothing at work is paused with one press, and that a page that cannot read holds nothing back.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

import { Vue, mount, flush, click } from './sfc-mount-rig.mjs';
import { roomModule, roomPieces } from './room-rig.mjs';
import { roomPreviewCapacity } from '../room-previews.mjs';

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
  assert.equal(it.title(), 'This Rancher is busy');
  assert.match(it.text(), /13 of yours are in line\./);
  assert.match(it.at('footer').textContent, /Take all 13 out of line/);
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
  assert.equal(it.title(), 'This Rancher is busy');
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
  assert.match(it.at('[role="alertdialog"]').textContent, /Pause Fix #88\?Its agent stops half way\./);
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

test('on a phone the line\'s rows are one press each, and every pause has a line of its own', async() => {
  const it = sheet(() => ({}), { narrow: true });

  it.module.push(clone(many));
  it.module.openRoom();
  await flush();
  click(it.at('[data-id="disclose"]'));
  await flush();
  assert.equal(it.page.host.querySelectorAll('[data-testid="dev-room-line-row"]').length, 13);
  assert.equal(it.page.host.querySelectorAll('[data-action]').length, 0, 'no button per row');
  it.page.unmount();
});
