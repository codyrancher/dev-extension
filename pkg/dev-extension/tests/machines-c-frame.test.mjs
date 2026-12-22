// The machine workspace page's frame and its machine's state (the designer's review of 0.3.10040, B1 and W5).
// B1: the page was a bare Stack, so its title, line and strip ran from x=0 at both sizes and its button to the window's
// right edge. It is drawn in Page now, as a pod workspace's and the Workspaces page are: the title, the machine line as
// the lede, the split button as the page's actions on a desktop, and on a phone the bottom bar inside the page's inset.
// Page fills as a column, so the strip below the header still runs to the foot (page-fill-column.test.mjs).
// W5: the page's own read was spread over the live machines record, so it said Connecting for seconds beside a footer
// that said connected. The state is now whichever of the two came last.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flush } from './sfc-mount-rig.mjs';
import {
  machine, terminal, chatRow, machinePage, page,
} from './machines-c-rig.mjs';

const found = (extra = {}) => machine({ tools: { tmux: '3.3a', claude: '2.1.3', agy: false }, ...extra });

test('the page is drawn in Page, filling: its title, the machine line as its lede, the split button as its actions', async(t) => {
  const m = found();
  const p = machinePage({ doc: page(m, [terminal('a1', 'Terminal 1', { made: '2026-12-21T09:00:00.000Z' })]), machines: [m] });

  t.after(p.unmount);
  await flush();
  const frame = p.$('[data-stub="Page"]');

  assert.ok(frame, 'in Page');
  assert.equal(frame.dataset.testid, 'machine-workspace');
  assert.equal(frame.dataset.fill, 'true');
  assert.equal(p.$('[data-page-title]').textContent, 'home-server');
  assert.ok(p.$('[data-page-lede] [data-testid="machine-workspace-line"]'), 'the machine line is the lede');
  assert.ok(p.$('[data-page-actions] [data-testid="machine-workspace-action"]'), 'the split button is the page\'s action');
  assert.equal(p.$$('[data-testid="machine-workspace-action"]').length, 1);
  assert.ok(frame.querySelector(':scope > [data-stub="Stack"] [data-stub="Box"][aria-label^="Terminals and chats"]'), 'the strip, in the page');
  assert.equal(p.$('[data-stub="StickyBar"]'), null);
});

test('on a phone: no actions in the header, and the bottom bar inside the page', async(t) => {
  const m = found();
  const p = machinePage({ doc: page(m), machines: [m], narrow: true });

  t.after(p.unmount);
  await flush();
  assert.equal(p.$('[data-page-actions]'), null);
  assert.equal(p.$('[data-testid="machine-workspace-action"]'), null);
  assert.ok(p.$('[data-stub="Page"] [data-stub="StickyBar"] [data-testid="machine-workspace-action-phone"]'), 'the bar, inset with the page');
  assert.ok(p.$('[data-page-lede] [data-testid="machine-workspace-line"]'));
});

test('the machine\'s state is whichever came last, the page\'s own read or the live machines list (W5)', async(t) => {
  const connecting = found({ state: 'connecting' });
  const p = machinePage({ doc: page(connecting), machines: [connecting] });
  const said = () => p.$('[data-testid="machine-workspace-line"]').textContent.replace(/\s+/g, ' ').trim();

  t.after(p.unmount);
  await flush();
  assert.match(said(), /Connecting/, 'both say connecting');
  // The footer's record is told first: the page follows it rather than its own read of a moment ago.
  p.calls.watched['/me/machines'].cb({ machines: [found({ state: 'connected' })] });
  await flush();
  assert.doesNotMatch(said(), /Connecting/);
  assert.equal(p.vm().machine.state, 'connected');
  assert.deepEqual(p.vm().machine.tools, { tmux: '3.3a', claude: '2.1.3', agy: false });
  // A terminal refused: the page's read again comes after the list, and its state is the newer one.
  const unreachable = found({ state: 'unreachable', detail: { why: 'timeout' } });

  p.state.doc = page(unreachable);
  await p.vm().read();
  await flush();
  assert.equal(p.vm().machine.state, 'unreachable');
  assert.deepEqual(p.vm().machine.detail, { why: 'timeout' });
  assert.match(said(), /Not answering/);
  // The list again, with the same state for another reason: its reason with it.
  p.calls.watched['/me/machines'].cb({ machines: [found({ state: 'unreachable', detail: { why: 'refused' } })] });
  await flush();
  assert.deepEqual(p.vm().machine.detail, { why: 'refused' });
  assert.match(said(), /Not answering: connection refused/);
  // A list with no state says nothing of it.
  p.calls.watched['/me/machines'].cb({ machines: [{ ...found(), state: '' }] });
  await flush();
  assert.equal(p.vm().machine.state, 'unreachable');
  assert.deepEqual(p.vm().machine.detail, { why: 'timeout' }, 'the page\'s own read');
});

// W3: a phone with nothing open said nothing above its New row. It says what 1440 says, with no action of its own.
const before = (a, b) => !!(a.compareDocumentPosition(b) & 4);

test('a phone with nothing open: "Nothing open yet" and where to open one, above the New row, with no action of its own (W3)', async(t) => {
  const m = found();
  const p = machinePage({ doc: page(m), machines: [m], narrow: true });

  t.after(p.unmount);
  await flush();
  const empty = p.$('[data-testid="machine-workspace-empty-phone"]');

  assert.ok(empty);
  assert.equal(empty.getAttribute('title'), 'Nothing open yet');
  assert.equal(empty.getAttribute('icon'), 'icon-terminal');
  assert.equal(empty.getAttribute('description'), 'Open a terminal or a chat on home, in ~/home-server, from New.');
  assert.equal(empty.hasAttribute('fill'), false);
  assert.equal(empty.querySelector('button, [data-stub="UiSplitButton"]'), null, 'no action of its own');
  assert.ok(before(empty, p.$('[data-testid="machine-terminal-new-phone"]')), 'above the New row');
  assert.equal(p.$('[data-testid="machine-workspace-empty"]'), null, 'not the 1440 one');
  assert.ok(!p.$('[role="list"]').contains(empty), 'not a row of the list');
});

test('with only closed chats, the phone says what is kept, and Open is the closed row\'s alone', async(t) => {
  const m = found();
  const p = machinePage({
    doc: page(m), machines: [m], narrow: true, conversations: { conversations: [chatRow(1, { alive: false })] }, prefs: { closedConversations: { 'm-home-server-1': '2026-12-21T09:05:00.000Z' } },
  });

  t.after(p.unmount);
  await flush();
  const empty = p.$('[data-testid="machine-workspace-empty-phone"]');

  assert.equal(empty.getAttribute('description'), '1 closed conversation. Everything said in it is kept.');
  assert.equal(p.$('[data-testid="machine-chat-reopen"]'), null);
  assert.ok(before(empty, p.$('[data-testid="machine-chat-closed-phone"]')));
});

test('the phone\'s empty state goes once something is open, and a desktop never draws it', async(t) => {
  const m = found();
  const phone = machinePage({ doc: page(m, [terminal('a1', 'Terminal 1', { made: '2026-12-21T09:00:00.000Z' })]), machines: [m], narrow: true });
  const desk = machinePage({ doc: page(m), machines: [m] });

  t.after(() => {
    phone.unmount();
    desk.unmount();
  });
  await flush();
  assert.equal(phone.$('[data-testid="machine-workspace-empty-phone"]'), null);
  assert.equal(desk.$('[data-testid="machine-workspace-empty-phone"]'), null);
  assert.ok(desk.$('[data-testid="machine-workspace-empty"]'));
});
