// That server.mjs asks the room at each start there is, and that what the service is handed is really there. The
// service's own tests stand in for all of it, so nothing else would notice one that is not asked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openCapacity } from './capacity-open.mjs';
import { newSetup, setupDue, setupExpired, setupSummary } from '../dev-api/workspace-setup.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const server = read('dev-api/server.mjs');
const service = read('dev-api/capacity-service.mjs');

test('the service is handed everything it calls', () => {
  const at = server.indexOf('capacityServiceFor({');
  const handed = server.slice(at, server.indexOf('\n});', at));
  const wanted = new Set([...service.matchAll(/\bapi\.(?!mjs)([A-Za-z]+)/g)].map((m) => m[1]));

  for (const name of service.match(/const \{\n([\s\S]*?)\n {2}\} = api;/)[1].split(',').map((n) => n.trim().split(' ')[0]).filter((n) => n && n !== 'now')) {
    wanted.add(name);
  }
  assert.ok(wanted.size > 30);
  assert.deepEqual([...wanted].filter((name) => !new RegExp(`\\b${ name }\\b`).test(handed)), []);
});

test('the stand-in for tests of other things has all that server.mjs asks', () => {
  const asked = new Set([...server.matchAll(/\bcapacity\.(?!mjs)([A-Za-z]+)/g)].map((m) => m[1]));

  assert.ok(asked.size > 20);
  assert.deepEqual([...asked].filter((name) => !(name in openCapacity)), []);
});

test('each start asks, and the loops run', () => {
  const body = (from, to = '\n}\n') => {
    const at = server.indexOf(from);

    assert.ok(at > 0, from);

    return server.slice(at, server.indexOf(to, at));
  };

  assert.match(body('async function workspaceRequest('), /capacity\.setup\(record, unmade \? 'workspace' : 'start'/);
  assert.match(body('async function workspaceRequest('), /capacity\.setup\(record, 'agent'/);
  assert.match(body('async function conversationCreate('), /capacity\.agent\(id/);
  assert.match(body('async function conversationStart('), /capacity\.agent\(id/);
  assert.match(body('async function conversationUnwait('), /capacity\.leave\(/);
  assert.match(body('async function wsSetupPane('), /capacity\.alone\(c\.id, \(\) => wsStartPane\(/, 'a setup starts a conversation in its turn');
  assert.doesNotMatch(body('const WS_STEPS = {', '\n};\n'), /wsStartPane\(/, 'and in no other way');
  assert.match(body('async function conversationsAnswer('), /capacity\.conversationLines\(/);
  assert.equal((server.match(/capacity\.runSaid/g) || []).length, 4, 'the runs\' three reads and the Assistant\'s');
  assert.match(body('async function startAutoRun('), /capacity\.admit\(\{\s+kind: 'run'/);
  assert.match(body('async function settleAutoRuns('), /if \(run\.inLine\)/);
  assert.match(body('async function wsRunningAsked('), /capacity\.start\(name, body/);
  assert.match(server, /= await wsRunningAsked\(m\[1\], body, /);
  assert.match(server, /capacity\.tool\(m\[1\], m\[2\], body/);
  assert.match(server, /capacity\.tool\('', m\[1\], body/);
  assert.match(server, /setInterval\(\(\) => capacity\.look\(\), CAPACITY_READ_MS\)/);
  assert.match(server, /setInterval\(\(\) => capacity\.tick\(\)/);
  assert.match(server, /setInterval\(\(\) => capacity\.record\(\), CAPACITY_RECORD_MS\)/);
});

test('an agent that came to life since the last list is counted, but not on a process\'s first look', () => {
  const at = server.indexOf('  // Never on this process\'s first look');
  const text = server.slice(at, server.indexOf('\n  }\n', at) + 5);
  const told = [];
  const look = (first, before) => {
    // eslint-disable-next-line no-new-func
    new Function('first', 'rows', 'items', 'doc', 'capacity', text)(first, [{ key: 'a', row: { id: 'agent-1' } }, { key: 'b', row: { id: 'agent-2' } }, { key: 'c', row: { id: 'agent-3' } }], { a: { alive: true }, b: { alive: true }, c: { alive: false } }, before, { woke: async(ids) => told.push(ids) });
  };

  look(false, { items: { a: { alive: true }, b: { alive: false }, c: { alive: true } } });
  look(false, { items: { a: { alive: true }, b: { alive: true } } });
  look(true, {});
  look(false, {});
  assert.deepEqual(told, [['agent-2'], ['agent-1', 'agent-2']]);
});

test('a message with a workspace that is asked for again wakes its chat in its turn, when it comes from inside', () => {
  const at = server.indexOf('async function workspaceRequest(');
  const text = server.slice(at, server.indexOf('\n}\n', at));

  assert.match(text, /const wakes = conversation\?\.delivery === 'queued' && !conversation\.runs && await capacity\.inside\(req\);/);
  assert.match(text, /if \(conversation && \(!conversation\.reused \|\| wakes\) && !unmade && !stopped && !live && !record\.inLine && capacity\.local\(instance\)\) \{\n[\s\S]{0,200}capacity\.setup\(record, 'agent'/);
});

test('a setup in line is left alone, and one taken out before it was made is kept', () => {
  const now = Date.parse('2026-11-12T12:00:00Z');
  const record = newSetup({ name: 'lte-p1', title: '' }, { name: 'lte-p1', created: true, now });

  assert.equal(setupDue(record, now), true);
  record.inLine = 'q-1';
  assert.equal(setupDue(record, now), false);
  delete record.inLine;
  Object.assign(record, { state: 'failed', finishedAt: new Date(now).toISOString(), takenOut: 'start' });
  const later = now + 400 * 24 * 3600_000;

  assert.deepEqual([setupExpired(record, later), setupSummary(record).takenOut], [true, true]);
  record.takenOut = 'workspace';
  assert.equal(setupExpired(record, later), false, 'forgotten, the render check would make it');
});

/** One route's function out of server.mjs's table, with what it calls standing in. */
function route(start, stubs) {
  const from = server.indexOf(start);

  assert.ok(from > 0, start);
  const text = server.slice(server.indexOf('async(m, url, body', from), server.indexOf("'p:", from)).replace(/,\s*$/, '');

  // eslint-disable-next-line no-new-func
  return new Function(...Object.keys(stubs), `return ${ text };`)(...Object.values(stubs));
}

test('a tool that waits has no namespace to renew: its renewal answers it as it waits', async() => {
  const waits = { kind: 'dev-server', running: true, waiting: true };
  const renewed = [];
  const renew = (toolWaits) => route("['POST', /^\\/tools\\/([a-z0-9-]+)\\/([a-z0-9-]+)\\/renew$/", {
    capacity: { ...openCapacity, toolWaits }, renewTool: async(...args) => renewed.push(args.slice(0, 3)),
  });

  assert.equal(await renew(async() => waits)(['', 'lte-a', 'dev-server'], null, { minutes: 60 }), waits);
  assert.deepEqual(renewed, []);
  await renew(async() => null)(['', 'lte-a', 'dev-server'], null, { minutes: 60 });
  assert.deepEqual(renewed, [['lte-a', 'dev-server', 60]]);
});

test('Retry of a setup under way keeps its turn; one that stopped asks for room again', async() => {
  const press = async(record) => {
    const asked = [];

    await route("['POST', /^\\/workspaces\\/([a-z0-9][a-z0-9-]{0,40})\\/setup\\/retry$/", {
      wsSetupLoad: () => {}, wsSetup: { records: new Map([['lte-p1', record]]) }, failure: (status, message) => new Error(message), setupResumed: (r) => Object.assign(r, { state: 'working', retryAt: 0 }),
      CAPACITY_SETUP_STEPS: ['bundle', 'namespace', 'pod', 'prepare'], capacity: { ...openCapacity, setup: async(r, as) => asked.push(as) }, installationNamed: async() => ({}), workspaceOwnerOf: () => '', wsSetupSave: () => {}, wsSetupKick: () => {},
    })(['', 'lte-p1'], null, {});

    return [asked, record.state, record.retryAt];
  };

  assert.deepEqual(await press({ name: 'lte-p1', state: 'working', step: 'pod', turn: true, retryAt: 5 }), [[], 'working', 0]);
  assert.deepEqual(await press({ name: 'lte-p1', state: 'failed', step: 'pod', turn: true, retryAt: 0 }), [['workspace'], 'working', 0]);
});
