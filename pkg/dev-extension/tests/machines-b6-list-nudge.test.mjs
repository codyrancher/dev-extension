// The footer's machine row and card lagged the machine page at an outage's edges, by 6 s going down and 10 s coming
// back (reviews/p1a-10043-designer.md, observation 1): the page reads its machine every 5 s, the list every 15 s. A read
// on the page that says another state than the list holds now has the list read at once (MachineWorkspace listBehind),
// as the footer does after a write, so the footer, its cards and the Workspaces page catch up with the page together.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flush } from './sfc-mount-rig.mjs';
import { machine, machinePage, page } from './machines-c-rig.mjs';

const ASK = ['/me/machines', { force: true }];
const DOC = '/me/machine-workspaces/home-server';

/** The page's own read again, with the machine in `state`. */
async function reads(p, state) {
  p.state.doc = page(machine({ state }));
  await p.vm().read();
  await flush();
}

test('a page read that differs from the list asks the list once, going down and coming back', async(t) => {
  const p = machinePage({ doc: page(machine({ state: 'unreachable' })), machines: [machine({ state: 'connected' })] });

  t.after(p.unmount);
  await flush();
  assert.deepEqual(p.calls.nudged, [ASK], 'the first read, down before the list knows');
  await reads(p, 'unreachable');
  assert.equal(p.calls.nudged.length, 1, 'the same read again, the list still behind: not asked again');
  p.calls.watched['/me/machines'].cb({ machines: [machine({ state: 'unreachable' })] });
  await reads(p, 'unreachable');
  assert.equal(p.calls.nudged.length, 1, 'caught up: nothing to ask');
  await reads(p, 'connected');
  assert.deepEqual(p.calls.nudged, [ASK, ASK], 'back before the list knows');
  await reads(p, 'connecting');
  assert.equal(p.calls.nudged.length, 3, 'another state again, still not the list\'s: asked for it');
  p.calls.watched['/me/machines'].cb({ machines: [machine({ state: 'connecting' })] });
  await reads(p, 'connecting');
  assert.equal(p.calls.nudged.length, 3, 'agreed');
  // The list moves on by itself, and the page's next read is the state it last asked for: asked again, as new.
  p.calls.watched['/me/machines'].cb({ machines: [machine({ state: 'connected' })] });
  await reads(p, 'connecting');
  assert.equal(p.calls.nudged.length, 4, 'a state asked for before is asked for again once the two agreed in between');
});

test('a pushed page frame that differs asks too', async(t) => {
  const p = machinePage({ doc: page(machine()), machines: [machine()] });

  t.after(p.unmount);
  await flush();
  assert.deepEqual(p.calls.nudged, []);
  p.calls.watched[DOC].cb(page(machine({ state: 'unreachable' })));
  await flush();
  assert.deepEqual(p.calls.nudged, [ASK]);
});

test('a page read that agrees with the list, or has nothing to compare, asks nothing', async(t) => {
  const p = machinePage({ doc: page(machine()), machines: [machine()] });

  t.after(p.unmount);
  await flush();
  await reads(p, 'connected');
  assert.deepEqual(p.calls.nudged, [], 'the same state');
  // Another machine of theirs in another state is not this one.
  p.calls.watched['/me/machines'].cb({ machines: [machine(), machine({ id: 'q7m2ab3x9k', name: 'lab', state: 'unreachable' })] });
  await reads(p, 'connected');
  assert.deepEqual(p.calls.nudged, [], 'by id');
  p.calls.watched['/me/machines'].cb({ machines: [] });
  await reads(p, 'unreachable');
  assert.deepEqual(p.calls.nudged, [], 'a list without the machine: nothing it is behind on');
  p.calls.watched['/me/machines'].cb({ machines: [{ ...machine(), state: '' }] });
  await reads(p, 'unreachable');
  assert.deepEqual(p.calls.nudged, [], 'a list with no state for it');
  p.calls.watched['/me/machines'].cb({ machines: [machine()] });
  await reads(p, '');
  assert.deepEqual(p.calls.nudged, [], 'a read with no state for it');
  p.state.doc = page(null);
  await p.vm().read();
  await flush();
  assert.deepEqual(p.calls.nudged, [], 'a read with no machine');
});
