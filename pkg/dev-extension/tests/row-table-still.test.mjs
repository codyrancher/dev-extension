// A row of a pressable UiRowTable that leads nowhere (`still`): somebody else's workspace under All (V63). The table
// keeps its look, so its columns stay in line with the other groups'.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { click, compile, flush, mount, Vue } from './sfc-mount-rig.mjs';

const UiRowTable = compile('ui/base/UiRowTable.vue', {});

test('a still row takes no press and does not look like it would, beside one that does', async(t) => {
  const pressed = [];
  const page = mount(() => Vue.h(UiRowTable, { columns: ['1fr'], rows: [{ key: 'opens' }, { key: 'not', still: true }], press: true, onPress: (row) => pressed.push(row.key) }, { cell: ({ row }) => row.key }));

  t.after(() => page.unmount());
  const rows = [...page.host.querySelectorAll('[role="row"]')];

  assert.deepEqual(rows.map((row) => row.classList.contains('ui-row-table__row--press')), [true, false]);
  rows.forEach((row) => click(row));
  await flush();
  assert.deepEqual(pressed, ['opens']);
  assert.ok(page.host.querySelector('.ui-row-table--press'));
});
