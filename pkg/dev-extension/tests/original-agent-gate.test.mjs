// The original agent, `dev-agents/agent`, is a cluster administrator's, and opens only for somebody who is an
// administrator now (V65, dev-api/agent-gate.mjs): somebody who set Workbench up, stopped being one and was given
// ordinary access again has a record that names it. Each road to it is asked here, and the roads are read from the route
// table, so one made later that goes round the gate fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { agentGateFor, AGENT_GATE_KEEP_MS, AGENT_GATE_SAID } from '../dev-api/agent-gate.mjs';
import { agentPlaces, agentPlacesAdopted } from '../dev-api/agent-places.mjs';
import { callerClassFor } from '../dev-api/caller-class.mjs';
import { personPodNamespace, PERSON_POD_NAME } from '../dev-api/person-pod.mjs';
import { personBrowserAdopted, personBrowserPlace } from '../dev-api/person-browser.mjs';
import { browserRelayActorOf } from '../dev-api/browser-relay.mjs';
import { setupFailed, setupSummary } from '../dev-api/workspace-setup.mjs';
import { personIdOf } from '../person-id.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');
const failure = (status, message) => Object.assign(new Error(message), { status });
const ANN = { userId: 'u-ann', owner: 'local---u-ann', state: 'active', agentPod: 'dev-agents/agent' };
const BOB = { userId: 'u-bob', owner: 'local---u-bob', state: 'active', agentPod: '' };

/** Every top-level declaration of server.mjs by its name, without its comments. */
const declared = new Map();

for (const m of server.matchAll(/^(?:(?:async )?function\*? (\w+)\(|(?:const|let) (\w+) = )/gm)) {
  const rest = server.slice(m.index);
  const end = m[1] ? rest.indexOf('\n}\n') + 2 : /^[^\n]*;(?=\s*(?:\/\/[^\n]*)?\n)|\n[^\s][^\n]*;(?=\n)/.exec(rest);

  declared.set(m[1] || m[2], m[1] ? rest.slice(0, end) : rest.slice(0, end.index + end[0].length));
}
const plain = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/[^\n]*/g, '');
const slice = (name) => {
  assert.ok(declared.has(name), `server.mjs has no ${ name }`);

  return declared.get(name);
};

test('the gate: an administrator passes, nobody else does, and an answer that did not come is no yes', async() => {
  let at = 0;
  let answer = true;
  const gate = agentGateFor({ isAdmin: async() => (answer instanceof Error ? Promise.reject(answer) : answer), now: () => at });
  const refused = (status, message) => (e) => e.status === status && e.message === message && message.startsWith(e.said) && /\.$/.test(e.said);

  // Before anybody was asked about, not known.
  assert.throws(() => gate.check(ANN), refused(503, AGENT_GATE_SAID.unknown));
  await gate.enter(ANN);
  gate.check(ANN);
  assert.equal(gate.original(ANN), true);
  // A read that fails leaves the yes, for as long as it stands.
  for (const lost of [null, new Error('no answer')]) {
    answer = lost;
    at = AGENT_GATE_KEEP_MS;
    assert.equal(await gate.ask(ANN), true);
    at += 1;
    await assert.rejects(gate.enter(ANN), refused(503, AGENT_GATE_SAID.unknown));
    answer = true;
    at = 0;
    await gate.enter(ANN);
  }
  // A no counts at once, and a lost answer after it is no way back in.
  answer = false;
  await assert.rejects(gate.enter(ANN), (e) => refused(403, AGENT_GATE_SAID.no)(e) && e.final === true);
  answer = null;
  assert.equal(await gate.ask(ANN), false);
  assert.equal(gate.original(ANN), false);
  // Anybody else's agent is their own, and Workbench's own calls name nobody: neither is asked about.
  for (const person of [BOB, null]) {
    await gate.enter(person);
    gate.check(person);
    assert.equal(gate.original(person), false);
  }
});

test('one answer lost right after a restart shuts no administrator out', async() => {
  let reviews = 0;
  let groups = 0;
  const lostOnce = (n) => (n === 1 ? Promise.reject(new Error('connection refused')) : undefined);
  const callers = callerClassFor({
    pods:   async() => [],
    groups: async() => await lostOnce(++groups) || [],
    review: async() => await lostOnce(++reviews) || { allowed: true },
  });

  assert.deepEqual(await callers.rightsOf('u-ann'), { admin: true, user: true });
  assert.deepEqual([reviews, groups], [2, 2]);
});

test('a setup refused by the gate stops at once and says why; one that was not told tries again', () => {
  const gate = (admin) => {
    const g = agentGateFor({ isAdmin: () => admin });

    return g.enter(ANN).catch((e) => e);
  };

  return Promise.all([gate(false), gate(null)]).then(([no, unknown]) => {
    const record = (e) => {
      const r = { name: 'fix-1', conversations: [], step: 'conversation', state: 'working' };

      setupFailed(r, e, 0, { final: !!e.final });

      return setupSummary(r);
    };

    assert.deepEqual([record(no).state, record(no).said], ['failed', no.said]);
    assert.equal(record(unknown).state, 'working');
  });
});

/** A thing with a `close`, as a socket and an answer are. */
class Stream extends EventEmitter {
  destroy() {
    this.destroyed = true;
    this.emit('close');
  }

  writeHead(status) {
    this.status = status;
  }

  end() {}
}

/** The doors as server.mjs has them, for `person`, over an answer of Rancher's that `rights` holds. */
function doors(person, rights) {
  const seen = { refused: [], passed: [], reached: 0 };
  const original = {
    relay:   async() => ({ status: 200, text: '{}' }),
    upgrade: async() => ({ status: 101 }),
    call:    async() => ({}),
  };
  const refuse = (socket, key, ...rest) => seen.refused.push(rest.at(-1));
  const stubs = {
    agentGateFor,
    AGENT_GATE_SAID,
    agentPlaces,
    agentPlacesAdopted,
    personPodNamespace,
    PERSON_POD_NAME,
    personBrowserPlace,
    personBrowserAdopted,
    browserRelayActorOf,
    personIdOf,
    failure,
    AGENT_NAMESPACE:         'dev-agents',
    AGENT_ROOT:              '/agent-workspace',
    AUTO_POD_WAIT_MS:        0,
    PERSON_RECORD_MOUNTS:    { users: '/dev-users' },
    LABEL_WORKSPACE:         'ws',
    GITHUB_BROWSER_CDP:      'http://127.0.0.1:1',
    BROWSER_NONE:            { detail: '' },
    userIsAdmin:             async() => rights.admin,
    personOf:                async() => person,
    personHere:              async() => person,
    people:                  { people: async() => [person], agent: async() => (agentPlacesAdopted(person) ? person : null), adopted: async() => true },
    callerRequest:           { getStore: () => ({ devPerson: person }) },
    agentsApiClient:         original,
    agentsApiOwn:            { of: () => ({ ...original, own: true, call: async() => ({}) }) },
    agentPod:                async() => ({ original: true }),
    agentPodIn:              async() => ({ own: true }),
    personPodRunning:        new Map([['dev-u-u-bob', { running: true }]]),
    personPodLooking:        new Map(),
    personPodLook:           async() => ({ deployment: {}, state: { state: 'running' }, up: null }),
    personPodObjects:        () => ({}),
    personPodRoots:          { get: async() => ({}) },
    personPodTreesFor:       async() => [],
    personPodRestart:        () => null,
    personPodBusyOf:         async() => null,
    personPodApply:          async() => {},
    personBrowserLook:       async() => ({ state: { state: 'running' } }),
    machinesRight:           () => {},
    routeGuard:              { caller: async() => ({ class: 'person' }) },
    machines:                { terminal: async(who) => who.agents() && { machine: 'm', session: 's', folder: '/' } },
    MACHINES_WRITE_OPS:      new Set(),
    agentsHeldFor:           () => ({ conversations: new Map() }),
    conversationsRing:       () => {},
    agentsApiPassRoute:      () => ({ route: '/chat' }),
    send:                    (res, status, body) => seen.refused.push({ status, error: body.error }),
    socketKey:               () => 'key',
    terminalProtocols:       () => [''],
    socketAskParams:         () => new URLSearchParams(),
    terminalAsk:             () => ({ mode: 'write', cols: 80, rows: 24 }),
    chatSocketAsk:           () => ({}),
    chatSocketQuery:         () => '',
    refuseTerminal:          refuse,
    refuseChat:              refuse,
    passSocket:              ({ up, person: whose, refuse: say }) => (up.status === 101 ? seen.passed.push(whose) : say({ status: up.status, error: up.error })),
    terminalsOpen:           new Set(),
    terminalTally:           {},
    chatsOpen:               new Set(),
    chatTally:               {},
    kubeList:                () => ({ items: [] }),
    workspaceDirs:           () => ['kept'],
    personOwns:              () => false,
    projectMembersCallerRole: () => 'none',
    projectMembersState:     {},
    // What dev-api-browser-desktop holds.
    personRolesRight:        new Set(),
    personNamespaceEnsure:   async() => {},
    k8s:                     async() => null,
    WS_PERSON_READER:        {},
    reviewWorkspace:         () => '',
    artifactTrees:           { evidence: (given, { names, home }) => [...names, home].filter(Boolean).join(' ') },
  };
  const names = [
    'agentGate', 'agentGateStreams', 'agentGateHold', 'agentGateSweep', 'agentPodOf', 'agentPodNamespaceOf', 'personPodKnown', 'partsPersonOf', 'partsPerson',
    'agentsApiFor', 'agentsApiHere', 'agentsApiOf', 'agentsApiUpgrade', 'agentRootOf', 'agentRootFor', 'listingPodOf', 'autoPodFor', 'serveAgentsApi',
    'serveTerminal', 'serveMachineTerminal', 'machinesRun', 'machinesWho', 'serveChat', 'cdpBase', 'browserRelayPerson', 'workspacesReadable', 'artifactFile',
    'personAgentAnswer', 'personBrowserAnswer',
  ];
  // eslint-disable-next-line no-new-func
  const fns = new Function(...Object.keys(stubs), `${ names.map(slice).join('\n') }\nreturn { ${ names.join(', ') } };`)(...Object.values(stubs));

  return { ...fns, seen, original };
}

const URL_AT = new URL('http://dev-api/agents-api/chat?id=agent-1');
/** Each road a request takes to its agent, made as one: throws, or says a refusal, for somebody the gate refuses. */
const ROADS = {
  'a route\'s call':     async(d) => d.partsPersonOf({}).then(() => d.agentsApiHere()),
  'a pass-through':      async(d) => d.serveAgentsApi(new Stream(), URL_AT, {}),
  'a terminal':          async(d) => d.serveTerminal({ headers: {} }, new Stream(), null, 'agent-1', URL_AT),
  'a machine\'s terminal': async(d) => d.serveMachineTerminal({ headers: {} }, new Stream(), null, ['', 'home', '1', ''], URL_AT),
  'a chat':              async(d) => d.serveChat({ headers: {} }, new Stream(), null, 'agent-1', URL_AT),
  'a command':           async(d) => d.agentPodOf(await d.browserRelayPerson({}, {}).catch(() => ANN)),
  'an automation\'s run': async(d, person) => d.autoPodFor(person),
  'the files it keeps':  async(d, person) => d.partsPersonOf({}).then(() => d.agentRootFor(person)),
  'its browser':         async(d, person) => d.cdpBase(person),
  'its browser relayed': async(d) => d.browserRelayPerson({}, {}),
  'its browser\'s page':  async(d) => d.personBrowserAnswer({}),
};

for (const [road, take] of Object.entries(ROADS)) {
  test(`${ road }: the original agent's for an administrator, refused for anybody else, and never opened on not knowing`, async() => {
    const refusal = async(admin) => {
      const d = doors(ANN, { admin });
      const threw = await take(d, ANN).then(() => null, (e) => ({ status: e.status, error: e.message }));

      assert.equal(d.seen.passed.length, 0);

      return threw || d.seen.refused[0];
    };

    const { status, error } = await refusal(false) || {};

    assert.deepEqual([status, error], [403, AGENT_GATE_SAID.no]);
    assert.equal((await refusal(null))?.status, 503);
    assert.equal((await refusal(null)).error, AGENT_GATE_SAID.unknown);
    // An administrator, and anybody with an agent of their own, whatever they are.
    for (const [person, admin] of [[ANN, true], [BOB, false], [BOB, null]]) {
      const d = doors(person, { admin });

      if (person === BOB && road === 'its browser') {
        continue; // Theirs is found by its name in the cluster, which is not here.
      }
      await take(d, person);
      assert.deepEqual(d.seen.refused, [], `${ person.userId }, ${ admin }`);
    }
  });
}

test('somebody whose browser cannot be told is given nobody\'s, not the first administrator\'s', async() => {
  const d = doors(BOB, { admin: true });

  await assert.rejects(d.cdpBase({ ...BOB, userId: '' }), (e) => e.status === 503);
  assert.equal(await d.cdpBase(), 'http://127.0.0.1:1', 'Workbench\'s own look at it');
});

test('evidence is found in the original agent\'s files, and in a workspace nobody owns, for an administrator alone', async() => {
  for (const [person, admin, found] of [[ANN, true, 'kept /agent-workspace'], [ANN, false, ''], [ANN, null, ''], [BOB, false, '/dev-users/u-bob']]) {
    const d = doors(person, { admin });

    await d.partsPersonOf({});
    // Not a refusal: the rest of a pull request's page is theirs.
    assert.equal(d.artifactFile('shot.png', null, person), found, `${ person.userId }, ${ admin }`);
  }
});

test('GET /me/agent says the original agent is refused, and still tells the pod its places', async() => {
  const no = await doors(ANN, { admin: false }).personAgentAnswer({});

  assert.deepEqual([no.state, no.message, no.adopted], ['refused', AGENT_GATE_SAID.no, true]);
  assert.deepEqual(no.places, agentPlaces(ANN));
  assert.equal((await doors(ANN, { admin: true }).personAgentAnswer({})).state, 'running');
  assert.equal((await doors(BOB, { admin: false }).personAgentAnswer({})).state, 'running');
  await assert.rejects(doors(ANN, { admin: null }).personAgentAnswer({}), (e) => e.status === 503);
});

test('losing the rights closes what is open at the next look, and an answer that did not come closes nothing', async() => {
  const rights = { admin: true };
  const d = doors(ANN, rights);
  const [terminal, answer, bobs] = [new Stream(), new Stream(), new Stream()];

  d.agentGateHold(terminal, ANN);
  d.agentGateHold(bobs, BOB);
  // Neither before Rancher has said anything of them, nor when it says nothing after a yes.
  for (const admin of [null, true, null]) {
    rights.admin = admin;
    await d.agentGateSweep();
    assert.ok(!terminal.destroyed);
  }
  await d.serveAgentsApi(answer, URL_AT, {});
  assert.equal(d.agentGateStreams.size, 2);
  rights.admin = false;
  await d.agentGateSweep();
  assert.deepEqual([terminal, answer, bobs].map((s) => !!s.destroyed), [true, true, false]);
  assert.equal(d.agentGateStreams.size, 0);
  // Every process has sockets of its own, so each looks, the lease holder or not, and at once when it starts.
  assert.match(server, /const gate = \(\) => agentGateSweep\(\)[^\n]*\n\n {2}gate\(\);\n {2}setInterval\(gate, ACCESS_PEOPLE_REVOKE_EVERY_MS\);/);
  // The two that pass bytes on their own are held as they open.
  assert.match(slice('passSocket'), /agentGateHold\(socket, person\);/);
  assert.match(slice('serveUpgrade'), /agentGateHold\(socket, person\);\n[\s\S]*browserRelayUpgrade\(/);
});

/*
 * The roads, from the route table. A route reaches the original agent when a function it calls, or one that calls, names
 * one of REACH: its agents-api, its pod, its home as mounted here, its browser. The gate's doors are where that may be;
 * what else may is Workbench's own work, each with its reason.
 */
const REACH = /\bagentsApiClient\b|\bagentPod\(|\bAGENT_ROOT\b|\bAGENT_SESSIONS\b|\bagentRootOf\(|\bGITHUB_BROWSER_CDP\b|\b(?:cdpBase|browserSession|githubBrowserSession)\(\)/;
const DOORS = ['agentsApiFor', 'agentPodOf', 'agentRootFor', 'artifactFile', 'cdpBase'];
const OWN_WORK = {
  listingWork:          'reads every pod\'s list into the document whose rows are answered by owner',
  personPodTools:       'copies the CLIs out of that pod for everybody\'s',
  browserTool:          'names the browser\'s address, which the network lets dev-api alone reach',
  autoDirInPod:         'a path, in the pod autoPodFor answered',
  adoptFound:           'reads whose the first places are, before the setup',
  agentPodsRunning:     'housekeeping in every pod',
  readSystemHealth:     'the health page\'s facts',
  releaseVerifyFacts:   'whether a release came up',
};

const calls = new Map([...declared].map(([name, text]) => [name, new Set((plain(text).match(/(?<![\w.$])[A-Za-z_]\w*/g) || []).filter((w) => w !== name && declared.has(w)))]));

/** The ways from `text` to REACH that pass none of `stops`, as the names on them. */
function roadsFrom(text, stops) {
  const found = [];
  const seen = new Set(stops);
  const queue = [['', text, []]];

  while (queue.length) {
    const [name, body, way] = queue.shift();

    if (REACH.test(plain(body).replace(/^(?:async )?function \w+\(/, ''))) {
      found.push(way.join(' > ') || name || 'the route itself');
    }
    for (const next of name ? calls.get(name) : (plain(body).match(/(?<![\w.$])[A-Za-z_]\w*/g) || []).filter((w) => declared.has(w))) {
      if (!seen.has(next)) {
        seen.add(next);
        queue.push([next, declared.get(next), [...way, next]]);
      }
    }
  }

  return found;
}

const table = slice('routes').split(/\n {2}(?=\[')/).slice(1);
const classOf = (entry) => /'([a-z]+)(?::[a-z0-9]+)?'\],?\s*(?:\/\/[^\n]*)?\s*(?:\];)?$/.exec(plain(entry).trimEnd())?.[1];
/** What a route's code names that is no road of its caller's: the tables and the guard, which have every function in them. */
const NOT_CALLED = ['routes', 'handlerRoutes', 'routeGuard', 'callerClass', 'people', 'server', 'hub'];

test('no route anybody but an administrator may use goes round the gate', () => {
  const open = table.filter((entry) => classOf(entry) !== 'a');

  assert.ok(table.length > 300 && open.length > 150, `${ table.length } routes, ${ open.length } not an administrator's alone`);
  assert.ok(table.every(classOf), 'every route\'s class is read');
  const round = [...open.map((entry) => [entry.split('\n')[0].slice(0, 90), entry]), ['a request no table serves', slice('serveRequest')], ['a socket', slice('serveUpgrade')]]
    .flatMap(([at, text]) => roadsFrom(text, [...NOT_CALLED, ...DOORS, ...Object.keys(OWN_WORK)]).map((way) => `${ at }: ${ way }`));

  assert.deepEqual(round, []);
});

test('what is let past is still what it is said to be: every name is there, and reaches the original agent', () => {
  for (const name of [...DOORS, ...Object.keys(OWN_WORK)]) {
    assert.ok(roadsFrom(slice(name).replace(/^[^\n]*\n/, ''), [...NOT_CALLED, name, ...[...DOORS, ...Object.keys(OWN_WORK)].filter((n) => n !== name)]).length, `${ name } reaches it no more: take it off the list`);
  }
});

test('a request that could not be told whose it is reaches nobody\'s agent', async() => {
  const d = doors(ANN, { admin: true });
  // eslint-disable-next-line no-new-func
  const partsPersonOf = new Function('personOf', 'failure', 'people', 'personHere', 'personPodKnown', `${ slice('partsPersonOf') }\nreturn partsPersonOf;`)(
    () => Promise.reject(new Error('lost')), failure, { adopted: async() => true }, null, async() => {});
  const req = {};

  await partsPersonOf(req);
  assert.throws(() => d.agentsApiFor(req.devPerson), (e) => e.status === 503);
});

/** server.mjs's loops over `records`, with `named` the declarations to run and each run's person, as an owner, in `ran`. */
function loops(records, named, { setUp = true, ...stubs } = {}) {
  const ran = [];
  const active = (r) => r.state === 'active';
  let now = null;
  const people = {
    now:     () => now,
    adopted: async() => setUp,
    agent:   async() => records.find((r) => active(r) && agentPlacesAdopted(r)) || null,
    byOwner: async(owner) => records.find((r) => active(r) && r.owner === owner) || null,
    removed: async(owner) => records.some((r) => r.state === 'removed' && r.owner === owner),
    run:     async(person, fn) => {
      const before = now;

      now = person;
      try {
        return await fn(person);
      } finally {
        now = before;
      }
    },
    each: async(fn) => {
      const all = records.filter(active);

      for (const r of all) {
        await people.run(r, fn);
      }

      return all;
    },
  };
  const all = { people, ...stubs };
  // eslint-disable-next-line no-new-func
  const fns = new Function(...Object.keys(all), `${ named.map(slice).join('\n') }\nreturn { ${ named.join(', ') } };`)(...Object.values(all));

  return { ...fns, ran, did: async() => ran.push(people.now()?.owner || 'nobody') };
}

test('a workspace\'s setup is carried on as whoever asked for it, else its owner, whoever\'s request woke it', async() => {
  for (const [record, owner, as] of [[{ person: BOB.owner }, ANN.owner, BOB.owner], [{}, BOB.owner, BOB.owner], [{ person: '' }, '', ANN.owner]]) {
    const wsSetup = { records: new Map([['ws-1', record]]), running: new Map(), again: new Set() };
    const l = loops([ANN, BOB], ['personAs', 'wsSetupKick'], {
      auto: { holder: true }, wsSetup, workspaceOwnerOf: () => owner, wsSetupRun: () => l.did(),
    });

    l.wsSetupKick('ws-1');
    await wsSetup.running.get('ws-1');
    assert.deepEqual(l.ran, [as]);
  }
  assert.match(slice('workspaceRequest'), /record\.person = String\(partsPerson\(\)\?\.owner \|\| record\.person \|\| ''\);/);
});

test('the setup of somebody whose access was removed rests, whoever asked for it last, and goes on once they have it again (V61)', async() => {
  const bob = { ...BOB, state: 'removed' };
  const wsSetup = { records: new Map([['ws-1', { person: ANN.owner }]]), running: new Map(), again: new Set() };
  const l = loops([ANN, bob], ['personAs', 'wsSetupKick'], {
    auto: { holder: true }, wsSetup, workspaceOwnerOf: () => BOB.owner, wsSetupRun: () => l.did(),
  });

  l.wsSetupKick('ws-1');
  await wsSetup.running.get('ws-1');
  assert.deepEqual([l.ran, wsSetup.running.size], [[], 0]);
  bob.state = 'active';
  l.wsSetupKick('ws-1');
  await wsSetup.running.get('ws-1');
  assert.deepEqual(l.ran, [ANN.owner]);
});

test('what Workbench does for the original agent\'s person: as them, as nobody once their access is gone, and not before a setup', async() => {
  const gone = { ...ANN, state: 'removed' };

  for (const [records, setUp, as] of [[[ANN, BOB], true, [ANN.owner]], [[gone, BOB], true, ['nobody']], [[], false, []]]) {
    const l = loops(records, ['personAgentLoop'], { setUp });

    await l.personAgentLoop(l.did);
    assert.deepEqual(l.ran, as);
  }
  // Everybody's own: nobody's turn is for a Workbench that is not set up, and not for one whose people are all removed.
  for (const [records, setUp, as] of [[[ANN, BOB], true, [ANN.owner, BOB.owner]], [[gone], true, []], [[], false, ['nobody']]]) {
    const l = loops(records, ['autoEach'], { setUp });

    await l.autoEach(l.did);
    assert.deepEqual(l.ran, as);
  }
});
