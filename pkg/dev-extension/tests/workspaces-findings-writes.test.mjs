// Going through findings quickly: Mark good on the next one while the last one's write was still out was undone without a
// word (one write at a time, and the second was dropped).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const source = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'components/review/FindingsSection.vue'), 'utf8');

/** One method of the section, as a function to call on a stand-in `this`. */
function method(head, deps) {
  const at = source.indexOf(`\n    ${ head } {\n`);

  assert.ok(at >= 0, head);

  return new Function(...Object.keys(deps), `return ({ ${ source.slice(at + 5, source.indexOf('\n    },\n', at) + 6) } })["${ /(\w+)\(/.exec(head)[1] }"];`)(...Object.values(deps));
}

function section() {
  const out = [];
  const said = [];
  const deps = {
    amendPrComment: () => {},
    updateComment:  (pr, id, change) => new Promise((resolve, reject) => { out.push({ id, status: change.status, resolve: () => resolve({ id }), reject }); }),
  };
  const it = {
    busy: 0, prNumber: 7, repo: 'acme/app', undo: null, toNextToGo: () => {}, $emit: (name, words) => said.push([name, words]),
    change: method('change(c, run)', deps), markGood: method('async markGood(c)', deps),
  };

  return { it, out, said };
}

const settle = () => new Promise((resolve) => { setTimeout(resolve, 0); });

test('a second finding marked good while the first is being written is written after it, not dropped', async() => {
  const { it, out } = section();
  const [a, b] = [{ id: 1, status: 'pending' }, { id: 2, status: 'pending' }];
  const both = [it.markGood(a), it.markGood(b)];

  await settle();
  assert.deepEqual([out.map((w) => w.id), it.busy, b.status], [[1], 1, 'approved'], 'the first is out, the second waits and shows its mark');
  out[0].resolve();
  await settle();
  assert.deepEqual(out.map((w) => [w.id, w.status]), [[1, 'approved'], [2, 'approved']]);
  out[1].resolve();
  await Promise.all(both);
  assert.deepEqual([a.status, b.status, it.busy], ['approved', 'approved', 0]);
});

test('one that dev-api refused is said and put back, and the one after it still goes', async() => {
  const { it, out, said } = section();
  const [a, b] = [{ id: 1, status: 'pending' }, { id: 2, status: 'pending' }];
  const both = [it.markGood(a), it.markGood(b)];

  await settle();
  out[0].reject(new Error('refused'));
  await settle();
  out[1].resolve();
  await Promise.all(both);
  assert.deepEqual([a.status, b.status], ['pending', 'approved']);
  assert.deepEqual(said, [['error', 'refused'], ['changed', undefined]]);
});
