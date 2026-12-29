// A chat of a conversation that ended with its person's share of a workspace. Its row says so, and all there is of it is the
// transcript: opened as any other, it asked for a socket dev-api refuses, again and again, and read every 1.5 s for good.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';

import { read } from './sfc-mount-rig.mjs';
import {
  ID, calls, later, openChat, readAnswer, rig, settle,
} from './chat-whole-rig.mjs';

const said = [{ type: 'user', message: { role: 'user', content: 'What was asked' } }];
const row = (extra) => ({ conversations: [{ id: ID, readOnly: true, state: 'ended', ...extra }] });
const ENDED = { endedByShare: { kind: 'removed', ownerName: 'Alex Fake' } };
const realInterval = globalThis.setInterval;
let open = null;

afterEach(async() => {
  await open?.done();
  globalThis.setInterval = realInterval;
});

const openOne = async(list, source = {}) => {
  let failing = 1;

  // Its beat a hundred times as fast, as the rig's timers are.
  globalThis.setInterval = (fn, ms) => realInterval(fn, ms / 100);
  open = await openChat({
    source,
    list,
    on: {
      podStateText: async(url) => {
        if (url.startsWith('/chat?') && failing-- > 0) {
          throw new Error('not just now');
        }

        return url.startsWith('/chat?') ? readAnswer(url, { entries: said }) : '';
      },
    },
  });
  await settle();
  later(60_000);
  await settle(300);

  return open.chat;
};
const reads = () => calls('podStateText').map(([url]) => url.split('?')[0]);

test('it is read until its transcript has come, once, with no socket and nothing asked for a box it does not have', async() => {
  // Whatever it ran on, by its row or by this tab's own start of it.
  for (const adapter of ['', 'stream-json']) {
    const chat = await openOne(row({ ...ENDED, adapter }));

    assert.equal(chat.endedWhy.value, 'ended with your access to Alex Fake\'s workspaces');
    assert.equal(chat.typedBy.value, 'nobody');
    assert.match(chat.file.value, /a\.jsonl$/, `${ adapter }: its transcript is there`);
    assert.deepEqual(reads(), ['/chat', '/chat'], `${ adapter }: the one that failed, and the one that came`);
    assert.equal(rig.sockets.length, 0);
    await open.done();
  }
});

test('one that goes on is still followed, a reader\'s too', async() => {
  const chat = await openOne(row({ ownerDisplayName: 'Bo Fake' }));

  assert.equal(chat.endedWhy.value, '');
  assert.ok(rig.sockets.length > 0);
});

test('the line where the box would be says why it ended, and no other line says that nothing runs', () => {
  const pane = read('components/ChatPane.vue');
  const line = pane.slice(pane.indexOf('data-testid="chat-reader-line"'));
  // eslint-disable-next-line no-new-func
  const says = new Function('endedWhy', 'typedBy', 'rendered', `return ${ /\{\{([\s\S]*?)\}\}/.exec(line)[1] };`);
  const computedOf = (name) => {
    const from = pane.indexOf(`    ${ name }() {`);

    // eslint-disable-next-line no-new-func
    return (self) => new Function(`return { ${ pane.slice(from, pane.indexOf('\n    },', from) + 6) } }`)()[name].call(self);
  };
  const gone = {
    polledAt: 'now', cliKnown: true, state: { phase: 'absent' }, messages: [{}], pane: { gone: true }, restart: { step: '' }, reconnecting: false,
  };

  assert.equal(says('ended when Alex Fake lost access', 'nobody', [{}]), 'This conversation ended when Alex Fake lost access. You can still read it.');
  assert.equal(says('ended when Alex Fake lost access', 'nobody', []), 'This conversation ended when Alex Fake lost access.', 'nothing of it to read');
  assert.equal(says('', 'Bo', [{}]), 'Only Bo can type here.');
  for (const name of ['restingShown', 'goneShown']) {
    assert.equal(computedOf(name)({ ...gone, endedWhy: '' }), true, name);
    assert.equal(computedOf(name)({ ...gone, endedWhy: 'ended' }), false, name);
  }
});
