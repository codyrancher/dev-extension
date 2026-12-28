// A structured chat's row is stamped when its turn began, asked or ended, never when it was read.
//
// It was stamped with the time of the reading, so at each of dev-api's readings (once a minute while anything else in the
// cluster moved) an idle chat's last turn had just ended again: dev-api counted a stop nobody made, and My Work's
// "reported back" card came back after the person had read the chat.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ProviderAdapter } from '../seed/agent/provider-adapter.mjs';
import { foldConversations } from '../agent-conversations.mjs';
import { agentsListingRow, agentsListingState, agentsListingUnseen } from '../dev-api/agents-listing.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** A top-level function of a service's source, by its own words. */
function lift(file, name, scope = {}) {
  const src = fs.readFileSync(path.join(PKG, file), 'utf8');
  const start = src.indexOf(`function ${ name }(`);

  // eslint-disable-next-line no-new-func
  return new Function(...Object.keys(scope), `return (${ src.slice(start, src.indexOf('\n}\n', start) + 2) });`)(...Object.values(scope));
}

const foldOne = lift('dev-api/server.mjs', 'foldOne', { SETTLED: new Set(['idle', 'finished', 'input']) });

/** One chat, read as agents-api's listing and dev-api's document read it, at a clock the test moves. */
function rig(t, { turns = [], base = null, born = '2026-01-01T00:00:00.000Z' } = {}) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-02T10:00:00.000Z') });
  const adapter = new ProviderAdapter({ id: 'agent-1', adapter: 'stream-json', kept: { turns } });
  const manager = { sessions: new Map([['agent-1', adapter]]), restoring: new Set() };
  const overlay = lift('seed/agent/state-api.mjs', 'adapterFactOverlay', { adapterManager: manager });
  const held = new Map();
  let row = null;

  return {
    adapter, manager,
    wait: (seconds) => t.mock.timers.tick(seconds * 1000),
    read() {
      const now = Date.now();
      const facts = new Map([['agent-1', overlay('agent-1', base)]]);
      const [record] = foldConversations(held, {
        dirs: [{ id: 'agent-1', born, stamped: true, title: '', cli: 'claude', adapter: 'stream-json' }], facts, at: now, now,
      }).conversations;
      const state = agentsListingState(record);
      const seen = agentsListingRow(record);

      row = foldOne(row && { ...row, stops: row.stops + agentsListingUnseen(row, seen, state).stops }, seen, state, new Date(now).toISOString());

      return row;
    },
  };
}

test('an idle chat read again and again is the same news: no stop counted, no time moved', (t) => {
  const r = rig(t);

  r.read();
  r.adapter.updateState({ phase: 'working', turns: [{ role: 'assistant', createdAt: Date.now() }] });
  assert.equal(r.read().state, 'working');
  r.wait(30);
  r.adapter.updateState({ phase: 'idle' });
  const ended = new Date().toISOString();

  r.wait(1);
  const first = r.read();

  assert.deepEqual([first.state, first.stops, first.hookAt], ['idle', 1, ended]);
  for (let minute = 0; minute < 5; minute++) {
    r.wait(60);
    const again = r.read();

    assert.deepEqual([again.state, again.stops, again.hookAt, again.changedAt], ['idle', 1, ended, first.changedAt]);
  }
});

test('a turn that failed (a usage limit, a sign-in) says so, as a pane\'s StopFailure does, until the next one', (t) => {
  const r = rig(t);

  r.adapter.updateState({ phase: 'working' });
  r.adapter.updateState({ phase: 'idle', error: 'FAKE limit reached' });
  assert.equal(r.read().event, 'StopFailure');
  r.adapter.updateState({ phase: 'working', error: '' });
  r.adapter.updateState({ phase: 'idle' });
  assert.equal(r.read().event, 'Stop');
});

test('a turn too short for any reading to see is still one stop', (t) => {
  const r = rig(t);

  r.adapter.updateState({ phase: 'working' });
  r.adapter.updateState({ phase: 'idle' });
  const { stops } = r.read();

  r.wait(60);
  r.adapter.updateState({ phase: 'working' });
  r.wait(1);
  r.adapter.updateState({ phase: 'idle' });
  r.wait(1);
  assert.equal(r.read().stops, stops + 1);
});

test('a chat opened again after a restart of agents-api keeps its last turn\'s time, and has ended none', (t) => {
  const said = Date.parse('2026-01-02T08:00:00.000Z');
  const r = rig(t, { turns: [{ role: 'assistant', createdAt: said }] });
  const row = r.read();

  assert.deepEqual([row.state, row.event, row.hookAt], ['idle', 'SessionStart', new Date(said).toISOString()]);
  // Its settings said by the CLI meanwhile are no turn.
  r.wait(60);
  r.adapter.updateState({ phase: 'idle', model: 'a-model' });
  assert.deepEqual([r.read().stops, r.read().hookAt], [0, new Date(said).toISOString()]);
});

test('one whose turns are older than its id (a fork) is a chat all the same, and one with none is stamped by its start', (t) => {
  const r = rig(t, { turns: [{ role: 'assistant', createdAt: Date.parse('2025-12-01T00:00:00.000Z') }] });

  assert.equal(r.read().state, 'idle');
  const fresh = new Date().toISOString();

  r.adapter.updateState({ turns: [] });
  r.wait(60);
  assert.deepEqual([r.read().state, r.read().hookAt], ['idle', fresh]);
});

test('what the adapter says of its turn stands over a transcript written since', (t) => {
  const base = { alive: false, wroteAgo: 1, mainAgo: 1, event: 'Stop', notification: '', at: '2026-01-02T09:00:00.000Z' };
  const r = rig(t, { base });

  r.adapter.updateState({ phase: 'working' });
  r.adapter.updateState({ phase: 'permission' });
  r.wait(40);
  assert.equal(r.read().state, 'input', 'another call\'s result written while it asks');
  r.adapter.updateState({ phase: 'idle' });
  r.wait(40);
  assert.equal(r.read().state, 'idle', 'claude\'s own notes written after the turn');
});

test('one being opened again after a restart keeps the time of its last hook', (t) => {
  const r = rig(t, { base: { alive: false, wroteAgo: 900, event: 'Stop', at: '2026-01-02T09:00:00.000Z' } });

  r.manager.sessions.clear();
  r.manager.restoring.add('agent-1');
  assert.deepEqual([r.read().alive, r.read().hookAt], [true, '2026-01-02T09:00:00.000Z']);
});

test('one coming back after a restart is not at work, whatever its last hook said, nor is one that did not come back (V34)', (t) => {
  for (const event of ['SessionStart', 'Stop', 'UserPromptSubmit']) {
    const r = rig(t, { base: { alive: false, wroteAgo: 20, mainAgo: 20, event, at: '2026-01-02T09:59:40.000Z' } });

    r.manager.sessions.clear();
    r.manager.restoring.add('agent-1');
    assert.deepEqual([r.read().alive, r.read().state], [true, 'idle'], event);
    r.manager.restoring.clear();
    assert.notEqual(r.read().state, 'working', event);
    t.mock.timers.reset();
  }
});
