// A terminal pane has one connection, for as long as it is on the page. Coming back to a browser tab says so twice (its
// focus, and that it is visible), and each asked for the terminal again while the pod was still being looked for: two
// sockets, and every line drawn twice. One opened after the pane had gone was never closed. And a conversation read as a
// chat made a whole terminal beside it, which nobody saw.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { flush } from './sfc-mount-rig.mjs';
import { EVENTS, mountPod } from './machines-c-rig.mjs';

globalThis.cancelAnimationFrame ??= () => {};

/** A pane whose pod is found when the test says. */
function pane(t, props = { session: 'conv-fake-1' }) {
  const p = mountPod(props);
  const found = [];

  t.after(() => p.unmount());
  p.vm().locatePod = () => new Promise((resolve) => {
    found.push(() => resolve('pod-fake'));
  });

  return { ...p, find: () => found.splice(0).forEach((fn) => fn()) };
}

test('a tab come back to opens one connection, though the browser says so twice', async(t) => {
  const p = pane(t);

  p.vm().state = 'closed';
  p.vm().reconnectIfDropped();
  await flush();
  p.vm().reconnectIfDropped();
  await flush();
  p.find();
  await flush();
  assert.equal(p.calls.sockets.length, 1);
});

test('the connection a pane let go of says nothing of the next one', async(t) => {
  const p = pane(t);

  p.vm().connect('pod-fake');
  const [first] = p.calls.sockets;

  first.emit(EVENTS.EVENT_CONNECTED);
  p.vm().reconnect();
  await flush();
  first.emit(EVENTS.EVENT_DISCONNECTED);
  assert.equal(p.vm().state, 'connecting');
  p.find();
  await flush();
  assert.equal(p.calls.sockets.length, 2);
});

test('a pane closed while its pod is looked for opens nothing', async(t) => {
  const p = pane(t);

  p.vm().connectWhenPodIsUp();
  await flush();
  p.vm().unmounted = true;
  p.find();
  await flush();
  assert.equal(p.calls.sockets.length, 0);
});

test('a conversation that has moved off its terminal is not taken back to it by a look at the tab', async(t) => {
  const p = pane(t);

  p.vm().state = 'closed';
  p.vm().prefAdapter = 'stream-json';
  p.vm().reconnectIfDropped();
  await flush();
  p.find();
  await flush();
  assert.equal(p.calls.sockets.length, 0);
});

test('a terminal is made when one is wanted: not for a chat', async(t) => {
  const chat = mountPod({ session: 'conv-fake-1' }, { own: true });
  const terminal = mountPod({ session: 'machine:w:a1', socketUrl: () => 'ws://machine' }, { own: true });

  t.after(() => [chat, terminal].forEach((p) => p.unmount()));
  await flush();
  assert.deepEqual([chat.calls.made, terminal.calls.made], [0, 1]);
});
