// I1, as a class: a conversation reads alive, closed and resting by one rule, whichever runtime holds it.
//
// The listing (`sessions.sh states-all`, folded by agent-conversations.mjs) is keyed on state files, and resting is the
// `.resting` mark. A claude pane and a claude agent get their state file from claude's hook, an agy pane from
// agy-session.sh; an agy agent fired no hook and got none, so it had no row: it never read resting once rested, and
// read "never opened" once closed (N=2). Now the adapter manager writes it as agy-session.sh does, and sessions.sh
// lists a `.resting` mark with no state file (an agy agent rested before this) as resting all the same. A running agent
// is the overlay's (state-api.mjs adapterFactOverlay); a closed one is the listing's. This rests each kind, closes each
// kind, runs each kind, and reads the listing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseStates, foldConversations } from '../agent-conversations.mjs';
import { ProviderAdapter, ProviderAdapterManager, writeStartedState } from '../seed/agent/provider-adapter.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SEED = path.join(PKG, 'seed');
const KINDS = ['agent-1', 'agent-2', 'agent-3', 'agent-4'];
const KIND = {
  'agent-1': 'a claude pane', 'agent-2': 'a claude agent', 'agent-3': 'an agy pane', 'agent-4': 'an agy agent',
};
// An agy agent rested before the manager wrote its state file: a `.resting` mark and nothing else.
const OLD_AGY = 'agent-5';

/** An agent that starts and closes, as the manager drives one. */
class FakeAgent extends ProviderAdapter {
  async startSession() {
    this.started = true;
    this.paused = false;
    this.updateState({ phase: 'idle', sessionId: '11111111-2222-4333-8444-555555555555' });
  }
}

/** A scratch agent tree: sessions.sh over it with a tmux that runs only `ALIVE`, and each kind's own writer. */
function rig(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-i1-'));
  const w = path.join(dir, 'w');
  const sessions = path.join(w, 'sessions');
  const home = path.join(w, '.home');
  const bin = path.join(dir, 'bin');

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const d of [sessions, home, bin]) {
    fs.mkdirSync(d, { recursive: true });
  }
  fs.writeFileSync(path.join(bin, 'tmux'), '#!/bin/sh\n[ "$1" = has-session ] || exit 1\nfor a in $ALIVE; do [ "$3" = "=mc-$a" ] && exit 0; done\nexit 1\n', { mode: 0o755 });
  const script = fs.readFileSync(path.join(SEED, 'agent', 'sessions.sh'), 'utf8')
    .replace(/^if \[ "\$\(id -u\)" = 0 \]; then[\s\S]*?^fi$/m, '')
    .replace('SESSIONS=/workspace/sessions', `SESSIONS=${ sessions }`)
    .replace('AGENT_HOME=/workspace/.home', `AGENT_HOME=${ home }`)
    .replace('IMAGES=/workspace/.images', `IMAGES=${ w }/.images`);

  fs.writeFileSync(path.join(dir, 'sessions.sh'), script, { mode: 0o755 });
  const env = (extra = {}) => ({ PATH: `${ bin }:${ process.env.PATH }`, HOME: home, ...extra });
  const run = (args, alive = []) => spawnSync('/bin/sh', [path.join(dir, 'sessions.sh'), ...args], { encoding: 'utf8', env: env({ ALIVE: alive.join(' ') }) }).stdout;
  const born = new Date(Date.now() - 60_000).toISOString();

  for (const id of [...KINDS, OLD_AGY]) {
    fs.mkdirSync(path.join(sessions, id), { recursive: true });
  }
  // claude's hook, as a pane's claude and an agent's both run it (MC_SESSION is the conversation).
  const hook = (id) => spawnSync(process.execPath, [path.join(SEED, 'chat-hook.mjs')], {
    input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: '99999999-2222-4333-8444-555555555555', transcript_path: '', cwd: w }),
    env:   env({ MC_SESSION: id, CLAUDE_HARNESS_API: 'http://127.0.0.1:9' }),
  });
  // agy-session.sh's own mark_started, as a pane's agy-session.sh runs it.
  const markStarted = (id) => {
    const text = fs.readFileSync(path.join(SEED, 'agy-session.sh'), 'utf8');
    const fn = text.slice(text.indexOf('mark_started() {'), text.indexOf('\n}\n', text.indexOf('mark_started() {')) + 3);

    spawnSync('/bin/sh', ['-c', `${ fn }\nmark_started`], { cwd: w, env: env({ STATE: path.join(sessions, `${ id }.state.json`), CONVERSATION: 'aaaaaaaa-2222-4333-8444-555555555555' }) });
  };
  const mgr = new ProviderAdapterManager({ sessionsDir: sessions });

  mgr.register('acp', (opts) => new FakeAgent(opts));
  mgr.register('stream-json', (opts) => new FakeAgent(opts));
  // As rest-idle.mjs marks a pane and restStructured an agent.
  const rest = (id) => fs.writeFileSync(path.join(sessions, `${ id }.resting`), `${ new Date().toISOString() }\n`);
  const listing = (alive = []) => {
    const text = run(['states-all'], alive);
    const { complete, facts } = parseStates(text);
    const dirs = [...KINDS, OLD_AGY].map((id) => ({
      id, born, stamped: true, title: id, cli: ['agent-3', 'agent-4', OLD_AGY].includes(id) ? 'agy' : 'claude',
    }));
    const { conversations } = foldConversations(new Map(), {
      dirs, facts, at: Date.now(), now: Date.now(),
    });

    assert.ok(complete, text);

    return { facts, byId: Object.fromEntries(conversations.map((c) => [c.id, c])) };
  };

  return {
    sessions, run, hook, markStarted, mgr, rest, listing,
  };
}

/** Every kind started its own way: two panes by their CLI's writer, two agents by the manager, which runs the hook's. */
async function startAll(r) {
  r.hook('agent-1');
  r.hook('agent-2');
  await r.mgr.attach('agent-2', { adapter: 'stream-json', cli: 'claude', cwd: '/w' });
  r.markStarted('agent-3');
  await r.mgr.attach('agent-4', { adapter: 'acp', cli: 'agy', cwd: '/w' });
}

test('I1: each kind rested reads resting in the listing, and an agy agent rested before its state file did too', async(t) => {
  const r = rig(t);

  await startAll(r);
  for (const id of ['agent-2', 'agent-4']) {
    await r.mgr.close(id, { reason: 'rest' });
  }
  for (const id of [...KINDS, OLD_AGY]) {
    r.rest(id);
  }
  // A mark that is no conversation's is not listed.
  fs.writeFileSync(path.join(r.sessions, 'scratch.resting'), '');
  const { byId } = r.listing();
  const lines = r.run(['states-all']).split('\n').map((line) => line.split('\t')[0]);

  assert.deepEqual(lines.filter((id) => id !== '@@end' && id).sort(), [...KINDS, OLD_AGY], 'each once, and only conversations');

  for (const id of [...KINDS, OLD_AGY]) {
    assert.deepEqual([byId[id].alive, byId[id].resting], [false, true], `${ KIND[id] || 'an agy agent rested before' } (${ id })`);
  }
  // One conversation's line for agents-api's doorbell read says it too; `states`, which the browser parsers read, is as it was.
  assert.equal(parseStates(r.run(['state', OLD_AGY])).facts.get(OLD_AGY)?.resting, true);
  assert.equal(r.run(['states']).includes(OLD_AGY), false, '`states` stays byte for byte');
  // A pane of its own running is not resting, mark or not.
  assert.equal(r.listing([OLD_AGY]).facts.has(OLD_AGY), false);
});

test('I1: each kind closed has a row and reads closed, an agy agent as an agy pane does', async(t) => {
  const r = rig(t);

  await startAll(r);
  for (const id of ['agent-2', 'agent-4']) {
    await r.mgr.close(id);
  }
  const { facts, byId } = r.listing();

  for (const id of KINDS) {
    assert.ok(facts.has(id), `${ KIND[id] } has a row`);
    assert.deepEqual([byId[id].alive, byId[id].resting], [false, false], KIND[id]);
  }
  const read = (c) => ({ state: c.state, event: c.event, alive: c.alive, resting: c.resting });

  assert.deepEqual(read(byId['agent-4']), read(byId['agent-3']), 'an agy agent closed reads as an agy pane closed');
  assert.deepEqual(read(byId['agent-2']), read(byId['agent-1']), 'and a claude agent as a claude pane');
  assert.notEqual(byId['agent-4'].state, 'none', 'not "never opened"');
});

test('I1: each kind running reads alive: a pane by tmux, an agent by the overlay over the listing\'s own row', async(t) => {
  const r = rig(t);

  await startAll(r);
  const { facts, byId } = r.listing(['agent-1', 'agent-3']);

  assert.deepEqual([byId['agent-1'].alive, byId['agent-3'].alive], [true, true]);
  const overlay = adapterFactOverlay(r.mgr);

  for (const id of ['agent-2', 'agent-4']) {
    assert.equal(facts.get(id)?.alive, false, `${ KIND[id] }: tmux has no pane of it`);
    assert.equal(overlay(id, facts.get(id)).alive, true, `${ KIND[id] }: its agent runs`);
  }
  // Closed, the overlay leaves the listing's row as it is: resting by the mark, for an agent as for a pane.
  await r.mgr.close('agent-4', { reason: 'rest' });
  r.rest('agent-4');
  const rested = r.listing().facts.get('agent-4');

  assert.deepEqual(overlay('agent-4', rested), rested);
  assert.equal(rested.resting, true);
});

test('I1: the state file an agy agent gets is agy-session.sh\'s, key for key, and a claude agent\'s is left to its hook', async(t) => {
  const r = rig(t);

  r.markStarted('agent-3');
  await r.mgr.attach('agent-4', { adapter: 'acp', cli: 'agy', cwd: '/w' });
  await r.mgr.attach('agent-2', { adapter: 'stream-json', cli: 'claude', cwd: '/w' });
  const pane = JSON.parse(fs.readFileSync(path.join(r.sessions, 'agent-3.state.json'), 'utf8'));
  const agent = JSON.parse(fs.readFileSync(path.join(r.sessions, 'agent-4.state.json'), 'utf8'));

  assert.deepEqual(Object.keys(agent), Object.keys(pane));
  assert.deepEqual([agent.event, agent.cli, agent.sessionId, agent.cwd, agent.transcript], ['SessionStart', 'agy', '11111111-2222-4333-8444-555555555555', '/w', '']);
  assert.ok(Date.parse(agent.at) > Date.now() - 10_000);
  assert.equal(fs.existsSync(path.join(r.sessions, 'agent-2.state.json')), false, 'claude\'s SessionStart hook writes that one');
  assert.throws(() => writeStartedState(r.sessions, '../x'), /conversation|id/i, 'only a conversation\'s id');
});

/** state-api.mjs's adapterFactOverlay, as written there, over this manager. */
function adapterFactOverlay(mgr) {
  const src = fs.readFileSync(path.join(SEED, 'agent', 'state-api.mjs'), 'utf8');
  const start = src.indexOf('function adapterFactOverlay(');
  const text = src.slice(start, src.indexOf('\n}\n', start) + 2);

  // eslint-disable-next-line no-new-func
  return new Function('adapterManager', `return (${ text });`)(mgr);
}
