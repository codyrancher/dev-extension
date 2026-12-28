// The Workspaces page's ids for a row (W2, M=2's finding on 0.3.10038): a machine workspace and a pod workspace both
// named lte-scratch-n2i drew the same `dev-workspaces-row-lte-scratch-n2i`, so a selector could not tell them apart.
// The row ids come from the row's key, which is the name for a pod workspace (unchanged, as e2e and the checks read
// it) and `machine:<name>` for a machine workspace (workspace-inventory.mjs). The template's own expressions, run on
// the page's two real rows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { machineWorkspaceRows } from '../workspace-inventory.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const page = fs.readFileSync(path.join(PKG, 'pages/WorkspacesPage.vue'), 'utf8');
const template = page.slice(page.indexOf('<template>'));
const NAME = 'lte-scratch-n2i';

/** Every row-level id the template draws, with the expression it is made by: `dev-workspaces-<what>-${ ... }`. */
const ids = [...template.matchAll(/:(?:data-)?testid="`(dev-workspaces-(row|actions|run|where)-\$\{ ([^}]+) \})`"/g)]
  .map(([, literal, what, expr]) => ({ literal, what, expr }));

/** One id, as Vue would make it for this row. */
const idOf = ({ literal }, row) => new Function('row', `return \`${ literal }\`;`)(row);

/** The machine workspace's row, as the page has it, and the pod workspace's: its key is its name (rowOf). */
function rows() {
  const [machine] = machineWorkspaceRows([{
    id: 'm1', name: 'home', user: 'dev', state: 'connected', workspaces: [{ name: NAME, folder: `/home/dev/${ NAME }` }],
  }]);
  const keyed = page.match(/rowOf\(workspace, conversations[\s\S]*?\n      return \{\n        key:\s+(\w+),\n        name,/);

  assert.ok(keyed, 'rowOf returns a key and a name');
  assert.equal(keyed[1], 'name', 'a pod row is keyed by its name');

  return { machine, pod: { key: NAME, name: NAME } };
}

test('a machine workspace and a pod workspace of one name draw different row ids, and the pod\'s are what they were', () => {
  const { machine, pod } = rows();
  const drawn = ids.filter((id) => id.what !== 'where');

  assert.deepEqual(drawn.map((id) => id.what).sort(), ['actions', 'actions', 'row', 'row', 'run'], 'the name as a link and as words alone, both splits and the state');
  for (const id of drawn) {
    assert.equal(id.expr, 'row.key', `${ id.what } by the row's key`);
    assert.notEqual(idOf(id, machine), idOf(id, pod), `${ id.what }: two rows, two ids`);
    assert.equal(idOf(id, pod), `dev-workspaces-${ id.what }-${ NAME }`, 'a pod row keeps the id e2e and the checks know');
    assert.ok(idOf(id, machine).startsWith(`dev-workspaces-${ id.what }-`), 'a machine row is still found by the prefix');
  }
  assert.equal(idOf(drawn.find((id) => id.what === 'row'), machine), `dev-workspaces-row-machine:${ NAME }`);
});

test('the machine line under a machine workspace keeps its name id: only machine rows draw it, and their names are one each', () => {
  const where = ids.filter((id) => id.what === 'where');

  assert.equal(where.length, 1);
  assert.equal(where[0].expr, 'row.name');
  assert.match(template, /v-else-if="row\.where"[\s\S]{0,120}dev-workspaces-where-/, 'drawn for a machine row alone');
});
