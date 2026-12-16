import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  ADAPTER_EVENT_TYPES,
  ADAPTER_MODES,
  CANONICAL_PHASES,
  DEFAULT_ADAPTER_MODE,
  ProviderAdapter,
  ProviderAdapterManager,
  adapterFlagPath,
  createCanonicalState,
  dialogFromActiveRequests,
  isStructuredAdapter,
  normalizeAdapterMode,
  readAdapterMode,
  readSessionId,
  readStructuredActiveRegistry,
  truncateToolOutput,
  writeAdapterMode,
  writeSessionId,
} from '../seed/agent/provider-adapter.mjs';
import { TmuxLegacyAdapter } from '../seed/agent/tmux-legacy-adapter.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'provider-adapter-test-'));
}

test('normalizeAdapterMode and isStructuredAdapter handle valid and invalid inputs', () => {
  assert.deepEqual(ADAPTER_MODES, ['tmux', 'acp', 'stream-json']);
  assert.equal(DEFAULT_ADAPTER_MODE, 'tmux');

  assert.equal(normalizeAdapterMode('tmux'), 'tmux');
  assert.equal(normalizeAdapterMode('ACP'), 'acp');
  assert.equal(normalizeAdapterMode(' stream-json \n'), 'stream-json');
  assert.equal(normalizeAdapterMode('unknown'), 'tmux');
  assert.equal(normalizeAdapterMode(null), 'tmux');
  assert.equal(normalizeAdapterMode(undefined), 'tmux');

  assert.equal(isStructuredAdapter('tmux'), false);
  assert.equal(isStructuredAdapter('acp'), true);
  assert.equal(isStructuredAdapter('stream-json'), true);
});

test('readAdapterMode defaults to tmux and writeAdapterMode persists atomically', () => {
  const dir = makeTempDir();

  try {
    assert.equal(readAdapterMode(dir, 'conv-1'), 'tmux');
    assert.equal(writeAdapterMode(dir, 'conv-1', 'acp'), 'acp');
    assert.equal(readAdapterMode(dir, 'conv-1'), 'acp');
    assert.equal(fs.readFileSync(adapterFlagPath(dir, 'conv-1'), 'utf8').trim(), 'acp');

    assert.equal(writeAdapterMode(dir, 'conv-1', 'stream-json'), 'stream-json');
    assert.equal(readAdapterMode(dir, 'conv-1'), 'stream-json');

    // Invalid mode throws
    assert.throws(() => writeAdapterMode(dir, 'conv-1', 'bogus'), /Unsupported adapter mode/);

    // Path traversal rejected
    assert.throws(() => adapterFlagPath(dir, '../escape'), /Invalid conversation id/);
    assert.throws(() => adapterFlagPath(dir, 'a/b'), /Invalid conversation id/);
    assert.equal(readAdapterMode(dir, '../escape'), 'tmux');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('createCanonicalState and dialogFromActiveRequests enforce zero phantom dialogs', () => {
  assert.deepEqual(CANONICAL_PHASES, ['idle', 'working', 'question', 'permission', 'login', 'gone']);

  const empty = createCanonicalState({ id: 'c1', adapter: 'acp' });

  assert.equal(empty.phase, 'idle');
  assert.equal(empty.dialog, null);
  assert.equal(empty.seq, 0);
  assert.deepEqual(empty.events, []);
  assert.deepEqual(empty.activeRequests, []);
  assert.deepEqual(empty.queuedFollowUps, []);
  assert.equal(empty.turnId, null);
  assert.equal(empty.error, '');
  assert.equal(empty.model, '');
  assert.equal(empty.effort, '');

  const req = {
    requestId: 'req-42',
    kind:      'question',
    title:     'Pick one',
    prompt:    'Which env?',
    options:   [{ label: 'staging' }],
    questions: [],
  };
  const withReq = createCanonicalState({
    id:             'c1',
    adapter:        'acp',
    phase:          'question',
    activeRequests: [req],
  });

  assert.equal(withReq.dialog?.requestId, 'req-42');
  assert.equal(withReq.dialog?.kind, 'question');
  assert.equal(dialogFromActiveRequests([]), null);
});

test('ProviderAdapter sequences events, bounds ring buffer, and returns cloned snapshots', async() => {
  const adapter = new ProviderAdapter({ id: 'c-seq', adapter: 'acp', maxEvents: 3 });
  const seen = [];

  adapter.on('event', (ev) => seen.push(ev));

  adapter.emitEvent(ADAPTER_EVENT_TYPES.TURN_START, { turnId: 't1' });
  adapter.emitEvent(ADAPTER_EVENT_TYPES.TURN_DELTA, { turnId: 't1', text: 'a' });
  adapter.emitEvent(ADAPTER_EVENT_TYPES.TURN_DELTA, { turnId: 't1', text: 'b' });
  adapter.emitEvent(ADAPTER_EVENT_TYPES.TURN_END, { turnId: 't1' });

  assert.equal(seen.length, 4);
  assert.deepEqual(seen.map((e) => e.seq), [1, 2, 3, 4]);
  assert.equal(adapter.state.events.length, 3);
  assert.deepEqual(adapter.state.events.map((e) => e.seq), [2, 3, 4]);

  const snap = adapter.snapshot();

  snap.phase = 'gone';
  snap.events.push({ seq: 999 });
  assert.equal(adapter.state.phase, 'idle');
  assert.equal(adapter.state.events.length, 3);

  await adapter.setModel('gemini-2.5-pro', 'high');
  assert.equal(adapter.state.model, 'gemini-2.5-pro');
  assert.equal(adapter.state.effort, 'high');

  const q1 = adapter.enqueueFollowUp('follow up 1');
  const q2 = adapter.enqueueFollowUp('follow up 2');

  assert.equal(q1.queued, true);
  assert.equal(q1.position, 1);
  assert.equal(q2.position, 2);
  assert.equal(adapter.dequeueFollowUp()?.text, 'follow up 1');
  assert.equal(adapter.dequeueFollowUp()?.text, 'follow up 2');
  assert.equal(adapter.dequeueFollowUp(), null);

  await adapter.close();
  assert.equal(adapter.closed, true);
  assert.equal(adapter.state.phase, 'gone');
});

test('TmuxLegacyAdapter delegates lifecycle and interaction hooks uniformly', async() => {
  const calls = [];
  const tmux = new TmuxLegacyAdapter({
    id:          'legacy-1',
    onStart:     async() => { calls.push('start'); },
    onSend:      async(text) => { calls.push(`send:${ text }`); return { said: 'SENT' }; },
    onKeys:      async(keys, literal) => { calls.push(`keys:${ keys.join(',') }:${ literal }`); },
    onInterrupt: async() => { calls.push('interrupt'); },
    onPause:     async() => { calls.push('pause'); },
    onClose:     async() => { calls.push('close'); },
  });

  await tmux.startSession();
  assert.equal(tmux.adapter, 'tmux');
  assert.equal(tmux.state.phase, 'idle');

  const sent = await tmux.sendTurn('hello legacy');

  assert.equal(sent.queued, false);
  assert.equal(sent.result.said, 'SENT');

  await tmux.interruptTurn();
  await tmux.respondToRequest('r1', { keys: ['1', 'Enter'], literal: false });
  await tmux.respondToUserInput('r2', 'custom answer');
  await tmux.pause();
  assert.equal(tmux.paused, true);
  await tmux.close();
  assert.equal(tmux.closed, true);
  assert.equal(tmux.state.phase, 'gone');

  assert.deepEqual(calls, [
    'start',
    'send:hello legacy',
    'interrupt',
    'keys:1,Enter:false',
    'keys:custom answer:true',
    'keys:Enter:false',
    'pause',
    'close',
  ]);
});

test('ProviderAdapterManager handles registry, multi-tab fan-out, and Adapter <-> Tmux hand-off', async() => {
  const dir = makeTempDir();

  try {
    const manager = new ProviderAdapterManager({ sessionsDir: dir });
    const lifecycle = [];

    class FakeStructuredAdapter extends ProviderAdapter {
      async startSession() {
        lifecycle.push(`start:${ this.id }`);
        this.started = true;
        this.paused = false;
        this.updateState({ phase: 'idle' });
      }
      async sendTurn(text) {
        lifecycle.push(`send:${ text }`);
        this.emitEvent(ADAPTER_EVENT_TYPES.TURN_START, { turnId: 't-1', text });

        return { queued: false, turnId: 't-1' };
      }
      async pause() {
        lifecycle.push(`pause:${ this.id }`);
        this.paused = true;
      }
      async close() {
        lifecycle.push(`close:${ this.id }`);
        await super.close();
      }
    }

    manager.register('tmux', (opts) => new TmuxLegacyAdapter(opts));
    manager.register('acp', (opts) => new FakeStructuredAdapter(opts));

    assert.equal(manager.hasFactory('acp'), true);
    assert.deepEqual(manager.registeredModes(), ['tmux', 'acp']);

    // Persist adapter flag
    manager.setMode('conv-a', 'acp');
    assert.equal(manager.getMode('conv-a'), 'acp');

    // Subscribe two tabs (plus one throwing subscriber to verify isolation)
    const tabA = [];
    const tabB = [];
    const unsubA = manager.subscribe('conv-a', (msg) => tabA.push(msg));
    const unsubB = manager.subscribe('conv-a', (msg) => tabB.push(msg));

    manager.subscribe('conv-a', () => {
      throw new Error('tab C exploded');
    });

    // Concurrent attach calls coalesce to a single adapter startup
    const [a1, a2] = await Promise.all([
      manager.attach('conv-a'),
      manager.attach('conv-a'),
    ]);

    assert.equal(a1, a2);
    assert.equal(lifecycle.filter((x) => x === 'start:conv-a').length, 1);

    await manager.sendTurn('conv-a', 'hi tabs');
    assert.equal(tabA.some((m) => m.kind === 'adapter_event' && m.event.type === 'turn_start'), true);
    assert.equal(tabB.some((m) => m.kind === 'adapter_event' && m.event.type === 'turn_start'), true);

    // Handoff to tmux pauses & detaches structured adapter
    const ho = await manager.handoffToTmux('conv-a');

    assert.deepEqual(ho, { handedOff: true, previousMode: 'acp' });
    assert.equal(manager.has('conv-a'), false);
    assert.equal(tabA.some((m) => m.kind === 'adapter_event' && m.event.type === 'handoff' && m.event.to === 'tmux'), true);

    // Calling handoffToTmux again is a clean no-op
    assert.deepEqual(await manager.handoffToTmux('conv-a'), { handedOff: false, previousMode: null });

    // Handoff back to adapter calls stopTmux hook and re-attaches
    let stoppedTmux = false;
    const resumed = await manager.handoffToAdapter('conv-a', {
      stopTmux: async() => { stoppedTmux = true; },
    });

    assert.equal(stoppedTmux, true);
    assert.equal(resumed.adapter, 'acp');
    assert.equal(manager.has('conv-a'), true);

    unsubA();
    unsubB();
    await manager.closeAll();
    assert.equal(manager.list().length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ProviderAdapterManager persists .structured-active.json across preserveRegistry closeAll and clears on explicit stop/handoff', async() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-adapter-reg-'));

  try {
    const manager = new ProviderAdapterManager({ sessionsDir: dir });

    class FakeAdapter extends ProviderAdapter {
      async startSession(opts = {}) {
        this.started = true;
        this.paused = false;
        this.closed = false;
        this.updateState({ phase: 'idle', sessionId: opts.sessionId || 'cli-uuid-1' });
      }
      async pause() {
        this.paused = true;
      }
    }

    manager.register('acp', (opts) => new FakeAdapter(opts));
    manager.register('stream-json', (opts) => new FakeAdapter(opts));

    // Restoring set tracks in-flight startup reattaches and clears on attach()
    manager.markRestoring('conv-1');
    assert.equal(manager.isRestoring('conv-1'), true);

    const inst1 = await manager.attach('conv-1', {
      adapter: 'acp',
      cli:     'agy',
      cwd:     '/workspaces/demo/dashboard',
      home:    '/workspace/.home',
    });

    assert.equal(manager.isRestoring('conv-1'), false);
    assert.equal(readSessionId(dir, 'conv-1'), 'cli-uuid-1');

    let reg = readStructuredActiveRegistry(dir);

    assert.equal(reg.sessions['conv-1'].adapter, 'acp');
    assert.equal(reg.sessions['conv-1'].sessionId, 'cli-uuid-1');
    assert.equal(reg.sessions['conv-1'].cwd, '/workspaces/demo/dashboard');

    // Updating adapter state sessionId updates both <id>.id and .structured-active.json
    inst1.updateState({ sessionId: 'cli-uuid-2' });
    assert.equal(readSessionId(dir, 'conv-1'), 'cli-uuid-2');
    reg = readStructuredActiveRegistry(dir);
    assert.equal(reg.sessions['conv-1'].sessionId, 'cli-uuid-2');

    // SIGTERM-style closeAll({ preserveRegistry: true }) closes processes WITHOUT dropping registry entries
    await manager.attach('conv-2', { adapter: 'stream-json', cli: 'claude', sessionId: 'cl-1' });
    await manager.closeAll({ preserveRegistry: true });
    assert.equal(manager.list().length, 0);
    reg = readStructuredActiveRegistry(dir);
    assert.ok(reg.sessions['conv-1'], 'conv-1 preserved across restart');
    assert.ok(reg.sessions['conv-2'], 'conv-2 preserved across restart');

    // Explicit close (rest/end) removes entry even if adapter isn't currently in memory
    await manager.close('conv-1');
    reg = readStructuredActiveRegistry(dir);
    assert.equal(reg.sessions['conv-1'], undefined);
    assert.ok(reg.sessions['conv-2']);

    // Explicit handoffToTmux and setMode('tmux') remove entry from registry
    await manager.attach('conv-2', { adapter: 'stream-json', cli: 'claude', sessionId: 'cl-1' });
    await manager.handoffToTmux('conv-2');
    reg = readStructuredActiveRegistry(dir);
    assert.equal(reg.sessions['conv-2'], undefined);

    await manager.attach('conv-3', { adapter: 'acp', cli: 'agy' });
    assert.ok(readStructuredActiveRegistry(dir).sessions['conv-3']);
    manager.setMode('conv-3', 'tmux');
    assert.equal(readStructuredActiveRegistry(dir).sessions['conv-3'], undefined);

    // Direct writeSessionId helper validates id
    assert.equal(writeSessionId(dir, '../escape', 'bad'), false);
    assert.equal(writeSessionId(dir, 'conv-4', 'good-id'), true);
    assert.equal(readSessionId(dir, 'conv-4'), 'good-id');

    await manager.closeAll();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ProviderAdapterManager auto-revives crashed child processes on attach() and sendTurn(), and bounds turns/outputs', async() => {
  // truncateToolOutput caps oversized strings and objects
  const bigStr = 'x'.repeat(30_000);
  const truncStr = truncateToolOutput(bigStr, 100);

  assert.equal(truncStr.startsWith('x'.repeat(100)), true);
  assert.match(truncStr, /\(truncated\)$/);
  assert.equal(truncateToolOutput('short', 100), 'short');
  assert.equal(truncateToolOutput(null), null);

  let starts = 0;
  let turnsSent = [];

  class CrashableAdapter extends ProviderAdapter {
    constructor(opts) {
      super(opts);
      this.opts = opts;
      this._exited = false;
    }

    async startSession(opts = {}) {
      starts += 1;
      this._exited = false;
      this.started = true;
      this.updateState({ phase: 'idle', sessionId: opts.sessionId || this.state.sessionId || 'sess-revive', error: '' });
    }

    async sendTurn(text) {
      if (this._exited) {
        throw new Error('session is not active');
      }
      turnsSent.push(text);
      this.state.turns.push({ id: `u-${ turnsSent.length }`, role: 'user', text });

      return { ok: true, text };
    }
  }

  const mgr = new ProviderAdapterManager();

  mgr.register('acp', (opts) => new CrashableAdapter(opts));

  const a = await mgr.attach('conv-crash-revive', { adapter: 'acp' });

  assert.equal(starts, 1);

  // Simulate unexpected child exit -> sendTurn auto-revives transparently!
  a._exited = true;
  await mgr.sendTurn('conv-crash-revive', 'after crash 1');
  assert.equal(starts, 2, 'sendTurn auto-revived exited adapter');
  assert.deepEqual(turnsSent, ['after crash 1']);

  // Simulate another unexpected exit -> attach() auto-revives transparently!
  a._exited = true;
  await mgr.attach('conv-crash-revive', { adapter: 'acp' });
  assert.equal(starts, 3, 'attach auto-revived exited adapter');
  assert.equal(a.state.sessionId, 'sess-revive');

  // snapshot() bounds turns to 200
  for (let i = 0; i < 250; i++) {
    a.state.turns.push({ id: `t-${ i }`, role: 'assistant', text: `msg ${ i }` });
  }
  const snap = a.snapshot();

  assert.equal(snap.turns.length, 200);
  assert.equal(snap.turns[0].id, 't-50');
  assert.equal(snap.turns.at(-1).id, 't-249');
});
