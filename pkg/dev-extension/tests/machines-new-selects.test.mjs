// + New on a machine page puts the new chat on show and keeps it there (0.3.10040, m4-sel): it showed the first tab,
// Terminal 2, instead. The pod hands out the lowest free ordinal again once `end` frees it, and dev-api keeps the ended
// chat's row as `gone` for six hours, so the new chat's id often still had that row: the chats left it out as the
// ended one, its tab never came, and the strip fell back to its first. A fresh id (m4-live2) was always right. Here
// the document's next update and the names' re-read come in either order around the press, from a chat on show and
// from a fresh load. The real strip and the shell's Tab choose the tab (machines-c-rig.mjs, realStrip).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flush } from './sfc-mount-rig.mjs';
import {
  machine, terminal, chatRow, machinePage, page, realStrip,
} from './machines-c-rig.mjs';
import { machineChatGeneration, machineWorkspaceChats } from '../machine-workspace-page.mjs';

const strip = await realStrip();
const chats = (...rows) => ({ conversations: rows });
const NEW = '2026-12-21T23:30:41.000Z';
/** The new chat's row from its SessionStart, before any turn; and the row its id's ended chat left. */
const started = (n) => chatRow(n, {
  state: 'idle', was: 'idle', event: 'SessionStart', stops: 0, born: NEW, bornAt: NEW,
});
const ended = (n) => chatRow(n, {
  state: 'gone', was: 'idle', alive: false, stops: 2, born: '2026-12-21T22:44:52.000Z', bornAt: '2026-12-21T22:44:53.000Z',
});
const names = (pairs) => new Map(pairs.map(([n, title]) => [`m-home-server-${ n }`, { title, cli: 'claude' }]));

function opened(rows, create) {
  const m = machine({ tools: { tmux: '3.3a', claude: '2.1.3', agy: false } });

  return machinePage({
    doc:           page(m, [terminal('t2', 'Terminal 2', { made: '2026-12-21T09:00:00.000Z' }), terminal('t3', 'Terminal 3', { made: '2026-12-21T09:00:10.000Z' })]),
    machines:      [m],
    conversations: chats(...rows),
    names:         names([[1, 'deploy notes']]),
    strip,
    create,
  });
}

/** What is on show: the page's own record of it, and the tab the strip says is selected. */
const onShow = (p) => {
  const selected = p.$$('[role="tab"]').filter((a) => a.getAttribute('aria-selected') === 'true').map((a) => a.id);

  return { shown: p.vm().shown, selected };
};
const showing = (key) => ({ shown: key, selected: [`tab-${ key }`] });
const settle = async() => {
  for (let i = 0; i < 4; i++) {
    await flush();
  }
};

/** A names read that answers when told to, so the document can come first. */
function held() {
  let answer;
  const read = new Promise((resolve) => {
    answer = resolve;
  });

  return { read, answer };
}

test('machineWorkspaceChats: a chat made over an ended row stays until the document carries a generation of its own', () => {
  const made = [{
    id: 'm-home-server-2', title: '', cli: 'claude', agent: '', alive: true, resting: false, born: 1, over: machineChatGeneration(ended(2)),
  }];
  const ids = (answer) => machineWorkspaceChats(answer, 'home-server', null, made).map((c) => c.id);

  assert.equal(machineChatGeneration(ended(2)), '2026-12-21T22:44:53.000Z', 'dev-api\'s bornAt');
  assert.equal(machineChatGeneration({ born: NEW }), NEW, 'else the pod\'s stamp');
  assert.equal(machineChatGeneration(null), '');
  assert.deepEqual(ids(chats(chatRow(1), ended(2))), ['m-home-server-1', 'm-home-server-2'], 'the ended row is not its own');
  assert.equal(machineWorkspaceChats(chats(chatRow(1), ended(2)), 'home-server', null, made)[1].agent, '', 'the one made here');
  assert.deepEqual(ids(chats(chatRow(1), started(2))), ['m-home-server-1', 'm-home-server-2']);
  assert.equal(machineWorkspaceChats(chats(chatRow(1), started(2)), 'home-server', null, made)[1].agent, 'idle', 'carried: the document\'s');
  assert.deepEqual(ids(chats(chatRow(1), { ...started(2), state: 'gone' })), ['m-home-server-1'], 'its own generation ended');
  assert.deepEqual(machineWorkspaceChats(chats(chatRow(1), ended(2)), 'home-server', null, [{ ...made[0], over: '' }]).map((c) => c.id), ['m-home-server-1'], 'made where no row was: an ended row is its end');
  assert.deepEqual(ids(chats(chatRow(1), { ...ended(2), state: 'idle', alive: true })), ['m-home-server-1', 'm-home-server-2'], 'a live row carries it, whatever its stamp: one tab');
  assert.deepEqual(machineWorkspaceChats(chats(chatRow(1), chatRow(2, {
    state: 'gone', alive: false, born: '', bornAt: '',
  })), 'home-server', null, [{ ...made[0], over: '' }]).map((c) => c.id), ['m-home-server-1'], 'an ended row with no stamp, made where no row was: its end');
});

const cases = [];

for (const reused of [false, true]) {
  for (const from of ['a chat on show', 'a fresh load']) {
    for (const docFirst of [true, false]) {
      cases.push({ reused, from, docFirst });
    }
  }
}

for (const { reused, from, docFirst } of cases) {
  const id = reused ? 'an ended chat\'s id' : 'a fresh id';
  const order = docFirst ? 'the document, then the names' : 'the names, then the document';

  test(`+ New from ${ from }, made under ${ id }: on show through ${ order }`, async(t) => {
    const rows = reused ? [chatRow(1), ended(2)] : [chatRow(1)];
    const p = opened(rows);

    t.after(p.unmount);
    await settle();
    if (from === 'a chat on show') {
      p.vm().show('m-home-server-1');
      await settle();
      assert.deepEqual(onShow(p), showing('m-home-server-1'));
    } else {
      assert.deepEqual(onShow(p), showing('t2'), 'a fresh load shows the first tab');
    }

    const reading = held();

    p.state.names = reading.read;
    await p.vm().newChat('claude');
    await settle();
    assert.deepEqual(onShow(p), showing('m-home-server-2'), 'on show once made');
    // The document as it was, the ended row and all, before it hears of the new chat.
    p.hear(chats(...rows));
    await settle();
    assert.deepEqual(onShow(p), showing('m-home-server-2'), 'through the document as it was');

    const answer = names([[1, 'deploy notes'], [2, '2']]);
    const steps = [
      async() => {
        p.hear(chats(chatRow(1), started(2)));
        await settle();
      },
      async() => {
        reading.answer(answer);
        p.state.names = answer;
        await settle();
      },
    ];

    for (const step of docFirst ? steps : [...steps].reverse()) {
      await step();
      assert.deepEqual(onShow(p), showing('m-home-server-2'), order);
    }
    assert.equal(p.$$('[role="tab"]').filter((a) => a.id === 'tab-m-home-server-2').length, 1, 'one tab for it');
  });
}

test('the document carrying the new chat before + New answers: on show, one tab', async(t) => {
  let p;
  const create = async(ask) => {
    p.hear(chats(chatRow(1), started(2)));
    await settle();

    return {
      id: 'm-home-server-2', title: '', cli: ask.cli, started: true, adapter: 'stream-json', machineWorkspace: ask.machineWorkspace,
    };
  };

  p = opened([chatRow(1), ended(2)], create);
  t.after(p.unmount);
  await settle();
  p.vm().show('m-home-server-1');
  await settle();
  await p.vm().newChat('claude');
  await settle();
  assert.deepEqual(onShow(p), showing('m-home-server-2'));
  assert.equal(p.vm().made.length, 0, 'carried already: nothing of its own');
  assert.equal(p.calls.namesRead.length, 3, 'on load, on the document carrying it, on its making');
  p.hear(chats(chatRow(1), started(2)));
  await settle();
  assert.equal(p.calls.namesRead.length, 3, 'the row it was carried with already: no move');
});

test('a chat made under an ended chat\'s id, then ended itself, does not come back', async(t) => {
  const p = opened([chatRow(1), ended(2)]);

  t.after(p.unmount);
  await settle();
  await p.vm().newChat('claude');
  await settle();
  p.hear(chats(chatRow(1), started(2)));
  await settle();
  p.hear(chats(chatRow(1), chatRow(2, {
    state: 'gone', alive: false, born: NEW, bornAt: NEW,
  })));
  await settle();
  assert.equal(p.$$('[role="tab"]').some((a) => a.id === 'tab-m-home-server-2'), false);
  assert.deepEqual(onShow(p), showing('m-home-server-1'), 'the tab that took its place');
});
