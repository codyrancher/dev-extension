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

  p.calls.listing = { conversations: [{ id: 'conv-fake-1' }] };
  p.vm().state = 'closed';
  p.vm().reconnectIfDropped();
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

test('a terminal whose chat no listing had named is asked about before a look at the tab opens it again', async(t) => {
  // dev-api did not answer when the tab loaded on its terminal, and another tab has brought the chat back since.
  const p = pane(t);
  const look = async() => {
    p.vm().reconnectIfDropped();
    await flush();
    p.find();
    await flush();

    return p.calls.sockets.length;
  };

  p.vm().state = 'closed';
  assert.equal(await look(), 0, 'no answer yet: it may be such a chat');
  p.calls.listing = { conversations: [{ id: 'conv-fake-1', adapter: 'stream-json' }] };
  assert.equal(await look(), 0);
  assert.equal(p.vm().state, 'closed');

  // A terminal's own chat is known from the listing its tab loaded with, and is not asked about again.
  const own = mountPod({ session: 'conv-fake-2' }, { own: true, listing: { conversations: [{ id: 'conv-fake-2' }] } });

  t.after(() => own.unmount());
  await flush();
  const heard = own.calls.heard;
  let again = 0;

  own.vm().reconnect = () => again++;
  own.vm().state = 'closed';
  own.vm().reconnectIfDropped();
  assert.deepEqual([again, own.calls.heard - heard], [1, 0]);
});

test('a terminal is made when one is wanted: not for a chat', async(t) => {
  const chat = mountPod({ session: 'conv-fake-1' }, { own: true });
  const terminal = mountPod({ session: 'machine:w:a1', socketUrl: () => 'ws://machine' }, { own: true });

  t.after(() => [chat, terminal].forEach((p) => p.unmount()));
  await flush();
  assert.deepEqual([chat.calls.made, terminal.calls.made], [0, 1]);
});

test('a terminal whose code did not load says why in its own place, asks the pod for nothing, and offers what helps (V25)', async(t) => {
  const p = pane(t);
  const button = () => p.host.querySelector('[data-testid="terminal-part-again"]');

  p.vm().view = 'terminal';
  p.calls.partWords = { words: 'Workbench was updated. Reload this page.', gone: true };
  await p.vm().attachTerminal();
  await flush();
  assert.match(p.host.textContent, /Workbench was updated\. Reload this page\./);
  p.find();
  await flush();
  assert.equal(p.calls.sockets.length, 0);
  button().click();
  assert.equal(p.calls.reloads, 1);

  // Lost on the way: only the code is asked for again.
  const off = pane(t);
  let asked = 0;

  off.vm().view = 'terminal';
  off.calls.partWords = { words: 'This part of Workbench did not load.', gone: false };
  off.calls.terminalPart = async() => {
    asked++;
    throw new Error('lost');
  };
  await off.vm().attachTerminal();
  await flush();
  off.host.querySelector('[data-testid="terminal-part-again"]').click();
  await flush();
  assert.deepEqual([asked, off.calls.reloads], [6, 0], 'its three parts, twice');
});
