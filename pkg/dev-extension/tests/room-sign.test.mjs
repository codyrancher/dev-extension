// The quiet sign of a busy or full Rancher (designs/capacity/design.md, section 6), where the shell draws it and the one
// sheet, and the list row's `lead-width`, which the sheet's line is drawn with.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  Vue, click, compile, flush, mount, read, stub,
} from './sfc-mount-rig.mjs';
import { roomModule } from './room-rig.mjs';
import { roomPreviewCapacity } from '../room-previews.mjs';
import { roomSign } from '../room-words.mjs';

const busy = () => roomPreviewCapacity('busy-many');
const alone = (level) => ({ ...busy(), level, line: [] });

function sign(answer, props = { bar: true }) {
  const module = roomModule(answer);
  const RoomSign = compile('components/room/RoomSign.vue', {
    ...module, roomSign, UiNavItem: stub('UiNavItem', { tag: 'button', slots: ['glyph', 'name', 'detail', 'trail'] }), ...Object.fromEntries(['UiDot', 'UiIcon', 'UiText'].map((name) => [name, stub(name, { tag: 'span' })])),
  });
  const page = mount(() => Vue.h(RoomSign, props));
  const at = () => page.host.querySelector('[data-testid="dev-room-sign"]');
  const words = () => at() && [...at().querySelectorAll('[data-stub="UiText"]')].map((el) => el.textContent.trim());

  return {
    module, page, at, words, tones: () => [...at().querySelectorAll('[tone]')].filter((el) => el.dataset.stub !== 'UiIcon').map((el) => el.getAttribute('tone')),
  };
}

test('busy and full are said in one tone with a still disc, with what waits of the person\'s, and a press opens the sheet', async() => {
  const foot = sign();

  foot.module.push(busy());
  await flush();
  assert.deepEqual(foot.words(), ['This Rancher is busy · 13 in line']);
  assert.deepEqual(foot.tones(), ['attention', 'attention']);
  assert.equal(foot.at().querySelector('[data-stub="UiDot"]').hasAttribute('pulse'), false, 'a reading, not news');

  foot.module.push(alone('full'));
  await flush();
  assert.deepEqual(foot.words(), ['This Rancher is full']);
  assert.deepEqual(foot.tones(), ['error', 'error']);

  assert.equal(foot.module.room.sheet.open, false);
  click(foot.at());
  assert.equal(foot.module.room.sheet.open, true);
  assert.deepEqual(foot.module.room.sheet.pressed, [], 'nothing was just asked, so the sheet has no footer');
  foot.page.unmount();
  assert.equal(foot.module.watched(), false, 'and it lets go of the reading');

  const drawer = sign(undefined, {});

  drawer.module.push(busy());
  await flush();
  assert.deepEqual(drawer.words(), ['This Rancher is busy', '13 in line'], 'a drawer\'s row says it under');
  drawer.page.unmount();
});

test('nothing at all with room, before the first reading, from an older dev-api, or once a reading failed', async() => {
  let status = 0;
  const it = sign(() => {
    throw Object.assign(new Error('no'), { status });
  });

  await flush();
  assert.equal(it.at(), null, 'unread');
  for (const doc of [alone('ok'), { ...busy(), note: 'could not be read' }]) {
    it.module.push(busy());
    await flush();
    assert.ok(it.at());
    it.module.push(doc);
    await flush();
    assert.equal(it.at(), null);
  }

  it.module.push(busy());
  status = 503;
  await assert.rejects(it.module.read());
  await flush();
  assert.equal(it.at(), null, 'a reading that failed');

  it.module.push(busy());
  status = 404;
  it.module.push(await it.module.read());
  await flush();
  assert.equal(it.at(), null, 'an older dev-api');
  assert.equal(it.page.host.textContent, '');
  it.page.unmount();
});

test('the shell mounts the one sheet, always; the sign is after the footer\'s meters and over the drawer\'s', () => {
  const shell = read('pages/DevShell.vue');
  const footer = shell.slice(shell.indexOf('#footer'), shell.indexOf('#overlays'));

  assert.equal(shell.match(/<RoomSheet\b/g).length, 1);
  assert.match(shell.slice(shell.indexOf('#overlays')), /<RoomSheet \/>/, 'with no v-if: it keeps the reading and opens itself');
  assert.match(footer, /<UsageMeters layout="footer" \/>\s+<RoomSign bar \/>\s+<Spacer \/>/);
  assert.match(read('components/DevSidebar.vue'), /<RoomSign v-if="mode === 'drawer'" \/>\s+<Box\s+v-if="mode === 'drawer'"[^>]+>\s+<UsageMeters layout="stack" \/>/);
});

test('a list row\'s lead is as wide as `lead-width` says, and as wide as itself without', () => {
  const UiListRow = compile('ui/base/UiListRow.vue', {});
  const row = (props) => {
    const page = mount(() => Vue.h(UiListRow, props, { lead: () => 'Next', title: () => 'Fix #101' }));
    const lead = page.host.querySelector('.ui-list-row__lead');
    const got = [lead.style.width, lead.parentElement.classList.contains('ui-list-row--lead-width'), lead.textContent];

    page.unmount();

    return got;
  };

  assert.deepEqual(row({ leadWidth: '40px' }), ['40px', true, 'Next']);
  assert.deepEqual(row({}), ['', false, 'Next']);
});
