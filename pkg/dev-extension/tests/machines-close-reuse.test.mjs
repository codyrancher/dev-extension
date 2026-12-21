// The machine page's half of conversation-close-reuse.test.mjs: a chat made under an ended chat's id (m-proj-a-2 on
// 0.3.10039) has its tab, whatever the person's marks say about the chat that held the id before, and + New drops the
// mark for the id it was given. The page mounted (machines-c-rig.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flush } from './sfc-mount-rig.mjs';
import {
  machine, terminal, chatRow, machinePage, page,
} from './machines-c-rig.mjs';

const CLOSED = '2026-12-21T21:58:16.000Z';
const AFTER = '2026-12-21T22:46:31.525Z';

test('the machine page: a chat born after its id\'s mark has its tab, one closed after it started does not', async(t) => {
  const m = machine({ tools: { tmux: '3.3a', claude: '2.1.3', agy: false } });
  const p = machinePage({
    doc:           page(m, [terminal('a1', 'Terminal 1', { made: '2026-12-21T09:00:00.000Z' })]),
    machines:      [m],
    conversations: { conversations: [chatRow(1), chatRow(2, { born: AFTER })] },
    prefs:         { closedConversations: { 'm-home-server-1': CLOSED, 'm-home-server-2': CLOSED } },
  });

  t.after(p.unmount);
  await flush();
  assert.deepEqual(p.$$('[data-head]').map((n) => n.dataset.head), ['a1', 'm-home-server-2']);
  assert.equal(p.$('[data-testid="machine-chat-closed"] [data-face]').dataset.face, 'm-home-server-1');
});

test('the machine page: + New under a closed id drops its mark, whatever the clocks say', async(t) => {
  const m = machine({ tools: { tmux: '3.3a', claude: '2.1.3', agy: false } });
  // Closed from a browser whose clock ran ahead: the mark is later than anything made now.
  const ahead = '2099-01-01T00:00:00.000Z';
  const p = machinePage({
    doc:           page(m, [terminal('a1', 'Terminal 1', { made: '2026-12-21T09:00:00.000Z' })]),
    machines:      [m],
    conversations: { conversations: [chatRow(1)] },
    prefs:         { closedConversations: { 'm-home-server-2': ahead, 'm-home-server-7': ahead } },
  });

  t.after(p.unmount);
  await flush();
  await p.vm().newChat('claude');
  await flush();
  assert.deepEqual(p.calls.patched, [{ op: 'delete', path: 'closedConversations.m-home-server-2' }]);
  assert.deepEqual(p.vm().closedMarks, { 'm-home-server-7': ahead }, 'the other mark stays');
  assert.deepEqual(p.$$('[data-head]').map((n) => n.dataset.head), ['a1', 'm-home-server-1', 'm-home-server-2']);
  assert.equal(p.$('[data-testid="machine-chat-closed"]'), null);
  await p.vm().newChat('claude');
  await flush();
  assert.equal(p.calls.patched.length, 1, 'no mark, no write');
});
