// Messages to chats whose agents rest, sent from inside the cluster (designs/capacity/spec.md, G2): each starts an agent,
// so each asks for room. On 28 December 2026 one chat sent seventeen others a word each in 95 seconds, on a machine at 24%,
// and their agents took the whole of it, Rancher too.
//
// server.mjs's own routes run here, over a made-up agents-api whose queue outlives it as the real one's file does. What
// the real one does with a message is tests/chat-p1-start-seed.test.mjs's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CAPACITY_ALONE_MS } from '../dev-api/capacity-service.mjs';
import { conversationProject } from '../conversation-id.mjs';
import { ANN, who } from './capacity-rig.mjs';
import { failure, service, setupOf } from './capacity-service-rig.mjs';

const server = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../dev-api/server.mjs'), 'utf8');

/** Functions of server.mjs by name, with everything else they call from `given`. */
function lifted(names, given) {
  const texts = names.map((name) => {
    const at = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));

    assert.ok(at > 0, name);

    return server.slice(at, server.indexOf('\n}\n', at) + 2);
  });

  // eslint-disable-next-line no-new-func
  return new Function(...Object.keys(given), `${ texts.join('\n') }\nreturn { ${ names.join(', ') } };`)(...Object.values(given));
}

/** What an agent uses: a turn's work for a while, and next to nothing after it. */
const TURN_CORES = 1.5;
const TURN_MS = 90_000;

/** The chats of an agents-api: `heard` is what each agent was given, `queue` what waits for it on the disk. */
function agentsOf(clock) {
  const chats = new Map();
  const failing = {};
  const start = (chat) => {
    if (!chat.up) {
      Object.assign(chat, { up: true, ended: false, startedAt: clock.now });
      chat.starts.push(clock.now);
    }
    chat.heard.push(...chat.queue.splice(0));
  };
  const routes = {
    '/conversations/type': ({ id, text, rests }, chat) => {
      if (!chat.up && rests === 'say' && !failing.old) {
        return { said: 'RESTS' };
      }
      start(chat);
      chat.heard.push(text);

      return { said: 'SENT' };
    },
    '/conversations/queue': ({ text, messageId }, chat) => {
      if (failing.queue) {
        throw failure(500, 'no space left on device');
      }
      if (!messageId || !chat.taken.has(messageId)) {
        chat.queue.push(text);
        chat.taken.add(messageId);
      }

      return { ok: true, queued: chat.queue.join('\n') };
    },
    '/conversations/start': (body, chat) => {
      if (failing.start) {
        throw failure(500, 'the CLI did not start');
      }
      if (failing.hand) {
        chat.up = true;
        failing.hand++;

        return { ok: true, adapter: 'acp', first: 'failed', firstError: 'the CLI took nothing' };
      }
      start(chat);

      return { ok: true, adapter: 'acp', first: 'sent' };
    },
  };

  return {
    chats,
    failing,
    add:   (id, up = false) => chats.set(id, { id, up, ended: false, startedAt: 0, starts: [], heard: [], queue: [], taken: new Set() }),
    write: async(route, body) => routes[route](body, chats.get(body.id)),
    read:  async(route) => {
      const { up, ended } = chats.get(new URL(route, 'http://a').searchParams.get('id'));

      if (failing.read) {
        throw failure(503, 'agents-api is starting');
      }

      return { ok: true, alive: up || ended, ended };
    },
    // One whose agent ended by itself is attached still, and listed as if it ran.
    rows:  () => [...chats.values()].map((c) => ({ id: c.id, workspace: conversationProject(c.id), alive: c.up || c.ended, resting: !c.up && !c.ended, state: c.up ? 'working' : 'idle', tabTitle: `Chat ${ c.id }`, wroteAgo: 60 })),
    used:  () => [...chats.values()].reduce((sum, c) => sum + (c.up ? (clock.now - c.startedAt < TURN_MS ? TURN_CORES : 0.05) : 0), 0),
  };
}

/** dev-api over a machine that is `quiet` or not, with `chats` at rest; `on` is one there is already, for a restart. */
async function devApi({ chats = [], wants = 0.35, other = 1.85, on = null } = {}) {
  const agents = on?.agents || agentsOf({ get now() { return world?.now; } });
  let world = on?.world;
  const s = await service({
    wants, on: world,
    over: (made) => {
      world = made;
      made.other['node-1'] = other;

      return {
        conversations: agents.rows,
        hash:          (text) => Buffer.from(text).toString('hex'),
        conversationStartNow: (...args) => routes.conversationStartNow(...args),
        paneAsleep:           (id) => routes.paneAsleep(id),
      };
    },
  });
  const routes = lifted(['paneOf', 'paneAsleep', 'queueFirstMessage', 'typeIntoPane', 'paneWrite', 'conversationType', 'conversationQueue', 'conversationStart', 'conversationStartNow', 'conversationStartedAdapter'], {
    capacity: s.capacity, failure, conversationProject, CAPACITY_ALONE_MS, CONVERSATION_ID: /^[\w-]+$/, AGENTS_API_HOLD_PATIENCE_MS: 1000,
    agentsApi:              agents.read,
    agentsApiWrite:         agents.write,
    agentsApiHere:          () => ({ patiently: (route, write) => write() }),
    conversationPaneStart:  (id) => agents.write('/conversations/start', { id }),
    conversationText:       (body, key) => String(body?.[key] || ''),
    conversationCli:        () => '',
    conversationRowFor:     async(person, id) => agents.rows().find((row) => row.id === id) || null,
    partsPerson:            () => null,
    messageTaken:           async() => false,
    paneStartStatus:        () => 502,
    conversationsRing:      () => {},
    conversationsListFresh: async() => {},
  });
  let listed = new Set(agents.rows().filter((row) => row.alive).map((row) => row.id));

  if (!on) {
    chats.forEach((id) => agents.add(id));
  }

  /** Let time pass a second at a time, as dev-api's loops do, with the list read as it goes. */
  const pass = async(seconds, each = async() => {}) => {
    for (let t = 1; t <= seconds; t++) {
      world.other['node-1'] = other + agents.used();
      world.pass(1000);
      const up = agents.rows().filter((row) => row.alive).map((row) => row.id);

      await s.capacity.woke(up.filter((id) => !listed.has(id)));
      listed = new Set(up);
      if (t % 15 === 0) {
        await s.capacity.look();
      }
      if (t % 5 === 0) {
        await s.capacity.tick();
      }
      await each(t);
      await new Promise((resolve) => setImmediate(resolve));
    }
  };

  return {
    ...s, world, agents, routes, passing: pass,
    type:  (id, text, by = 'agent') => s.as(by, () => routes.conversationType(id, { text })),
    queue: (id, text, by = 'agent') => s.as(by, () => routes.conversationQueue(id, { text })),
    start: (id, by = 'agent') => s.as(by, () => routes.conversationStart(id, {})),
    line:  () => s.capacity.linesOf(who(ANN)),
    chat:  (id) => agents.chats.get(id),
  };
}

const SEVENTEEN = Array.from({ length: 17 }, (_, i) => (i % 3 ? `agent-${ 10 + i }` : `p-lte-a-${ 10 + i }`));

/** The evening: a word to each of the seventeen in 95 seconds, and at its 60th a person's own to an eighteenth. */
async function evening(s) {
  const said = [];
  const began = s.world.now;
  let person = null;

  await s.passing(120, async(t) => {
    for (const [i, id] of SEVENTEEN.entries()) {
      if (t === 1 + Math.round(i * 94 / 16)) {
        said.push(await s.type(id, `Word ${ i }`));
      }
    }
    if (t === 60) {
      person = { said: await s.type('agent-1', 'My own', 'ann'), heard: [...s.chat('agent-1').heard], level: s.capacity.judge().effective };
    }
  });

  return { said, person, began, started: SEVENTEEN.filter((id) => s.chat(id).starts.some((at) => at - began <= 120_000)).length };
}

test('the evening of 28 December: seventeen chats at rest, a word to each in 95 seconds, on a machine at 24%', async(t) => {
  const s = await devApi({ chats: [...SEVENTEEN, 'agent-1'] });

  assert.equal(Math.round(100 * s.capacity.judge().node.used / 12), 24);
  const seen = await evening(s);

  t.diagnostic(`${ seen.started } of 17 agents started in the first two minutes`);
  assert.ok(seen.started >= 4 && seen.started <= 6, `${ seen.started } started in two minutes`);
  assert.equal(seen.said.filter((a) => a.said === 'SENT').length + seen.said.filter((a) => a.said === 'WAITS').length, 17);
  const waits = seen.said.find((a) => a.said === 'WAITS');

  assert.match(waits.note, /^This Rancher is full, so that chat's agent has not started\. Your message is kept and is delivered by itself when there is room: that chat is next in line\. Do not send it again\.$/);
  assert.deepEqual([waits.line.kind, waits.line.wake, waits.line.from], ['agent', true, 'agent']);
  assert.deepEqual([seen.person.said.said, seen.person.heard, seen.person.level], ['SENT', ['My own'], 'full'], 'a person\'s own message goes at once, though it is full');
  let most = 0;
  let last = 0;

  await s.passing(20 * 60, async() => {
    most = Math.max(most, s.world.other['node-1'] + 1.05);
    last = s.line().length ? s.world.now : last;
  });
  t.diagnostic(`the last was started ${ ((last - seen.began) / 60_000).toFixed(1) } minutes after the first word; ${ most.toFixed(1) } of 12 cores at most`);
  assert.deepEqual(SEVENTEEN.map((id) => s.chat(id).heard), SEVENTEEN.map((_, i) => [`Word ${ i }`]), 'each has its word, once');
  assert.ok(SEVENTEEN.every((id) => s.chat(id).starts.length === 1));
  assert.ok(most <= 12, `${ most } cores wanted`);
  assert.deepEqual([s.line(), s.world.line().ended], [[], []], 'nothing waits, and the bell has nothing to tell');
});

test('with the guard off all seventeen start as they are asked, which is what happened', async() => {
  const s = await devApi({ chats: [...SEVENTEEN, 'agent-1'] });

  s.api.devSettings = () => ({ capacity: '{"guard":"off"}' });
  assert.equal((await evening(s)).started, 17);
});

test('what waits survives a new dev-api and a new agents-api, and is delivered once', async() => {
  const s = await devApi({ chats: [...SEVENTEEN, 'agent-1'] });

  await evening(s);
  const waiting = s.line().map((line) => line.conversation);

  assert.ok(waiting.length > 8);
  // Gone with its agents and all it knew: only the queue is on the disk.
  s.agents.chats.forEach((chat) => {
    chat.up = false;
  });
  s.api.auto.holder = false;
  const next = await devApi({ on: s });

  assert.deepEqual(next.line().map((line) => line.conversation), waiting, 'in the order they were');
  await next.passing(20 * 60);
  assert.deepEqual(SEVENTEEN.map((id) => s.chat(id).heard), SEVENTEEN.map((_, i) => [`Word ${ i }`]));
});

test('several messages to one chat go in the order they came, words sent twice while it waits go once, and queue and start know that it waits', async() => {
  const s = await devApi({ chats: ['agent-2'], wants: 4 });
  const first = await s.type('agent-2', 'One');
  const again = await s.type('agent-2', 'One');
  const other = await s.type('agent-2', 'Two');

  assert.deepEqual([first.said, again.said, other.said], ['WAITS', 'WAITS', 'WAITS']);
  assert.equal(new Set([first, again, other].map((a) => a.line.id)).size, 1, 'one start for them all');
  // What a sender does that takes the answer for a no.
  const queued = await s.queue('agent-2', 'Two');
  const started = await s.start('agent-2');

  assert.deepEqual([queued.line.id, queued.note, started.started, started.line.id, started.note], [first.line.id, first.note, false, first.line.id, first.note]);
  assert.deepEqual([s.chat('agent-2').up, s.line().length], [false, 1]);
  s.room();
  await s.passing(180);
  assert.deepEqual([s.chat('agent-2').heard, s.chat('agent-2').starts.length], [['One', 'Two'], 1]);
  await s.type('agent-2', 'One');
  assert.deepEqual(s.chat('agent-2').heard, ['One', 'Two', 'One'], 'later the same words are another message');
});

test('a person never waits: their message, their start, and the kept one goes with it', async() => {
  const s = await devApi({ chats: ['agent-2', 'agent-3'], wants: 4 });

  await s.type('agent-2', 'Kept');
  await s.type('agent-3', 'Kept too');
  assert.equal((await s.type('agent-2', 'Mine', 'ann')).said, 'SENT');
  assert.equal((await s.start('agent-3', 'ann')).started, true);
  assert.deepEqual([s.chat('agent-2').heard, s.chat('agent-3').heard], [['Kept', 'Mine'], ['Kept too']]);
  await s.passing(30);
  assert.deepEqual([s.line(), s.capacity.judge().effective], [[], 'full'], 'their places are given up, full as it is');
  assert.deepEqual([s.chat('agent-2').heard.length, s.chat('agent-2').starts.length], [2, 1]);
});

test('taken out of line by a person, it is told of for the chat to say, and its message goes with the next one', async() => {
  const s = await devApi({ chats: ['agent-2'], wants: 4 });
  const { line } = await s.type('agent-2', 'Kept');

  await s.as('ann', async() => s.capacity.act({ do: 'take-out', ids: [line.id] }, await s.capacity.who()));
  assert.deepEqual([s.line(), (await s.capacity.answer(who(ANN))).ended.map((e) => [e.id, e.how, e.conversation, e.wake])], [[], [[line.id, 'taken-out', 'agent-2', true]]]);
  await s.type('agent-2', 'Mine', 'ann');
  assert.deepEqual(s.chat('agent-2').heard, ['Kept', 'Mine']);
});

test('a chat woken by its person at the page: what is kept is delivered by the next look, and nothing is said twice', async() => {
  const s = await devApi({ chats: ['agent-2'], wants: 4 });

  await s.passing(25, async(t) => {
    if (t === 1) {
      await s.type('agent-2', 'Kept');
    }
    if (t === 5) {
      // By its socket, which dev-api does not see: only the list says so.
      Object.assign(s.chat('agent-2'), { up: true, startedAt: s.world.now });
    }
  });
  assert.deepEqual([s.chat('agent-2').heard, s.line()], [['Kept'], []]);
});

const CRASHED = Array.from({ length: 8 }, (_, i) => `agent-${ 30 + i }`);

/** Eight chats whose agents ended by themselves at once, as on a machine out of memory, each sent a word from inside. */
async function crashed(options) {
  const s = await devApi({ chats: CRASHED, ...options });

  CRASHED.forEach((id) => Object.assign(s.chat(id), { ended: true }));
  // Seen by the list as running long before anybody writes to them.
  await s.passing(5);

  return { s, started: () => CRASHED.filter((id) => s.chat(id).starts.length).length, said: await Promise.all(CRASHED.map((id, i) => (i % 2 ? s.start(id) : s.type(id, `Word ${ i }`)))) };
}

test('chats whose agents ended by themselves wait like those at rest: none starts on a full machine because it is listed as alive', async() => {
  const { s, said, started } = await crashed({ wants: 4 });

  assert.deepEqual(said.map((a) => !!a.line), CRASHED.map(() => true), 'a message and a start are both weighed');
  await s.passing(120);
  assert.deepEqual([started(), s.line().length], [0, 8]);
  // Nor while nobody can say whether they run.
  s.agents.failing.read = true;
  await s.passing(30);
  assert.deepEqual([started(), s.line().length], [0, 8]);
  s.agents.failing.read = false;
  // Its person's own message starts it at once, full as it is, and what was kept goes with it; and so does one at the page.
  assert.equal((await s.type(CRASHED[0], 'Mine', 'ann')).said, 'SENT');
  assert.deepEqual([s.chat(CRASHED[0]).heard, started()], [['Word 0', 'Mine'], 1]);
  assert.equal((await s.start(CRASHED[1], 'ann')).started, true);
  Object.assign(s.chat(CRASHED[2]), { up: true, ended: false, startedAt: s.world.now });
  await s.passing(30);
  assert.deepEqual([s.chat(CRASHED[2]).heard, started(), s.line().length], [['Word 2'], 2, 5], 'the three their person woke have left the line, and nobody else has');
});

test('chats whose agents ended by themselves are let go a few at a time once there is room, each once', async() => {
  const { s, started } = await crashed({ wants: 4 });

  await s.passing(30);
  s.room();
  await s.passing(120);
  const early = started();

  assert.ok(early > 0 && early < 8, `${ early } of 8 in the first two minutes`);
  await s.passing(900);
  assert.deepEqual([started(), s.line().length, CRASHED.map((id) => s.chat(id).starts.length)], [8, 0, CRASHED.map(() => 1)]);
  assert.deepEqual(CRASHED.filter((id, i) => !(i % 2)).map((id) => s.chat(id).heard.length), [1, 1, 1, 1]);
});

test('an agent that runs is not touched, whoever writes to it, and a chat with room is started at once', async() => {
  const full = await devApi({ chats: ['agent-2'], wants: 4 });

  full.chat('agent-2').up = true;
  assert.equal((await full.type('agent-2', 'One')).said, 'SENT');
  assert.equal((await full.start('agent-2')).started, true);
  const quiet = await devApi({ chats: ['agent-2'] });

  assert.deepEqual(await quiet.type('agent-2', 'One'), { id: 'agent-2', said: 'SENT' });
  assert.deepEqual([quiet.chat('agent-2').heard, quiet.world.line().starts.map((s) => s.conversation)], [['One'], ['agent-2']], 'and counts');
});

test('a message that cannot be kept is refused, with nothing in line for it', async() => {
  const s = await devApi({ chats: ['agent-2'], wants: 4 });

  s.agents.failing.queue = true;
  await assert.rejects(s.type('agent-2', 'One'), /no space left/);
  assert.deepEqual([s.line(), s.world.line().ended], [[], []]);
  s.agents.failing.queue = false;
  await s.type('agent-2', 'One');
  s.agents.failing.queue = true;
  await assert.rejects(s.type('agent-2', 'Two'), /no space left/);
  assert.equal(s.line().length, 1, 'the first still waits');
});

test('an agent that will not start is tried three times and told of, and its message stays kept', async() => {
  const s = await devApi({ chats: ['agent-2'], wants: 4 });

  await s.type('agent-2', 'One');
  s.agents.failing.start = true;
  s.room();
  await s.passing(300);
  assert.deepEqual([s.line(), s.world.line().ended.map((e) => [e.how, e.conversation])], [[], [['failed', 'agent-2']]]);
  s.agents.failing.start = false;
  await s.type('agent-2', 'Two');
  assert.deepEqual(s.chat('agent-2').heard, ['One', 'Two']);
});

test('an agent that is up and did not get what was kept has not started: it is given it again', async() => {
  const s = await devApi({ chats: ['agent-2'], wants: 4 });

  await s.type('agent-2', 'One');
  s.agents.failing.hand = 1;
  s.room();
  for (let i = 0; i < 24 && s.agents.failing.hand === 1; i++) {
    await s.passing(5);
  }
  assert.ok(s.agents.failing.hand > 1, 'its agent was started, and took nothing');
  assert.deepEqual([s.chat('agent-2').heard, s.line().length], [[], 1], 'still in line');
  s.agents.failing.hand = 0;
  await s.passing(60);
  assert.deepEqual([s.chat('agent-2').heard, s.line()], [['One'], []]);
});

test('an agents-api from before says nothing of rest: the message goes as it always did', async() => {
  const s = await devApi({ chats: ['agent-2'], wants: 4 });

  s.agents.failing.old = true;
  assert.equal((await s.type('agent-2', 'One')).said, 'SENT');
});

test('a chat on one\'s own computer, and one of a workspace on another cluster, use none of this room', async() => {
  const s = await devApi({ chats: ['m-home-server-1', 'p-lte-far-1'], wants: 4 });

  s.instance('lte-far', ANN, { 'dev.rancher.io/cluster': 'cluster-b' });
  assert.deepEqual([(await s.type('p-lte-far-1', 'One')).said, (await s.type('m-home-server-1', 'One')).said], ['SENT', 'SENT']);
  await s.capacity.woke(['p-lte-far-1', 'm-home-server-1']);
  assert.equal(s.capacity.judge().coming.count, 0);
});

test('a waiting chat is not its workspace waiting, and is behind what the same person has started', async() => {
  const s = await devApi({ chats: ['p-lte-a-1'], wants: 4 });

  await s.type('p-lte-a-1', 'One');
  assert.equal(s.capacity.lineOf('lte-a'), null, 'the workspace runs');
  assert.equal(s.capacity.agentWaits('p-lte-a-1', 'lte-a'), false);
  assert.equal(s.capacity.conversationLines(who(ANN)).get('p-lte-a-1').wake, true, 'the chat\'s row says so');
  const tool = await s.as('ann', () => s.capacity.tool('lte-a', 'dev-server', {}, 'dev-lte-a-dev-server'));

  assert.deepEqual(s.line().map((line) => [line.place, line.kind]), [[1, 'tool'], [2, 'agent']]);
  assert.equal(tool.line.place, 1);
});

test('one whose workspace itself is in line, or whose chat ended, waits for itself or not at all', async() => {
  const s = await devApi({ chats: ['p-lte-a-1', 'p-lte-a-2'], wants: 4 });
  const record = Object.assign(setupOf('lte-a'), { conversations: [{ id: 'p-lte-a-2' }] });

  s.api.wsSetup.records.set('lte-a', record);
  await s.as('ann', () => s.capacity.setup(record, 'start', { owner: ANN, room: 'wait' }));
  assert.equal((await s.type('p-lte-a-2', 'One')).line.id, record.inLine, 'the setup starts this one');
  assert.notEqual((await s.type('p-lte-a-1', 'One')).line.id, record.inLine);
  const rows = s.api.conversations;

  s.api.conversations = () => rows().map((row) => (row.id === 'p-lte-a-1' ? { ...row, state: 'gone' } : row));
  await s.capacity.tick();
  assert.deepEqual(s.line().map((line) => line.kind), ['start']);
});

test('an agent somebody woke counts like any other, once', async() => {
  const s = await devApi({ chats: ['agent-2', 'agent-3', 'p-lte-a-1', 'agent_auto-sweep-4'] });
  const starts = () => s.world.line().starts?.map((x) => `${ x.kind } ${ x.conversation || x.workspace }`) || [];

  await s.type('agent-2', 'One');
  assert.deepEqual(starts(), ['agent agent-2']);
  await s.capacity.woke(['agent-2', 'agent-3']);
  assert.deepEqual(starts(), ['agent agent-2', 'agent agent-3']);
  const before = s.capacity.judge().coming.count;

  await s.capacity.woke(['agent-3']);
  assert.deepEqual([before, s.capacity.judge().coming.count], [2, 2]);
  // Started by a setup, whose own start is counted, and by an automation's run.
  await s.capacity.admit({ kind: 'workspace', workspace: 'lte-a', owner: ANN, from: 'page' });
  await s.capacity.admit({ kind: 'run', automation: 'sweep', run: 'r1', owner: ANN, from: 'automation' });
  await s.capacity.woke(['p-lte-a-1', 'agent_auto-sweep-4']);
  assert.equal(s.capacity.judge().coming.count, 4);
  s.world.pass(125_000);
  await s.capacity.woke(['agent-2']);
  assert.ok(starts().includes('agent agent-2'), 'two minutes later it is another start');
});

test('started past a full Rancher, by an answer or from the line, the log says who and what', async() => {
  const s = await devApi({ chats: ['agent-2'], wants: 4 });
  const said = [];
  const log = console.log;

  console.log = (line) => said.push(String(line));
  try {
    await s.as('dana', () => s.capacity.tool('lte-a', 'dev-server', { room: 'now' }, 'dev-lte-a-dev-server'));
    await s.as('ann', () => s.capacity.tool('lte-b', 'dev-server', { room: 'now' }, 'dev-lte-b-dev-server'));
    const { line } = await s.type('agent-2', 'One');

    await s.as('dana', async() => s.capacity.act({ do: 'start', ids: [line.id] }, await s.capacity.who()));
  } finally {
    console.log = log;
  }
  const past = said.filter((line) => line.includes('though this Rancher is full'));

  assert.equal(past.length, 2, said.join('\n'));
  assert.match(past[0], /started now though this Rancher is full: tool:lte-a:dev-server:: \(tool\), by local---user-bbbbb, with [\d.]+ of 12 cores in use, [\d.]+ more to come and 0 in line$/);
  assert.match(past[1], /: agent:::agent-2: \(agent\), by local---user-bbbbb, /);
});
