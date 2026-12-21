// A discussion opened as a structured chat gets its finding (agent.ts, stageSessionContext: `<id>.context.md`). agy runs
// no hooks over ACP, so chat-hook.mjs never took it there and agy asked which comment was meant (lte-pr-19977, 12-21);
// the adapter sends it with the next prompt as an embedded resource, which a real agy 1.6.1 read (it repeated a nonce
// it was given only there) and replays as `Content of workbench://context:` after the words. claude in stream-json
// runs its UserPromptSubmit hook, which takes it as before (a real stream chat's .context.sent.md and the answer that
// followed it, 12-19), so the stream adapter adds nothing and the hook is what is tested for it here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { AgyAcpAdapter, CONTEXT_URI } from '../seed/agent/agy-acp-adapter.mjs';
import { ClaudeStreamAdapter } from '../seed/agent/claude-stream-adapter.mjs';
import { hydrateAgyTurns } from '../seed/agent/adapter-history.mjs';
import { agyUserText } from '../agent-clis.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ID = 'p-test-1';
const FINDING = 'This conversation is about shell/config/table-headers.js line 236: FAKE finding.';

/** `<root>/.home`, `<root>/sessions`, and chat-hook.mjs with the modules it imports, as /seed has them. */
function pod(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'discussion-context-'));
  const seed = path.join(root, 'seed');

  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, '.home'), { recursive: true });
  fs.mkdirSync(path.join(root, 'sessions'));
  fs.mkdirSync(seed);
  for (const [from, to] of [['seed/chat-hook.mjs', 'chat-hook.mjs'], ['agy-state.mjs', 'agy-state.mjs'], ['agy-listing.mjs', 'agy-listing.mjs']]) {
    fs.copyFileSync(path.join(ROOT, from), path.join(seed, to));
  }
  const sessions = path.join(root, 'sessions');

  return {
    sessions,
    stage: (text = FINDING) => fs.writeFileSync(path.join(sessions, `${ ID }.context.md`), text),
    staged: () => fs.existsSync(path.join(sessions, `${ ID }.context.md`)),
    sent: () => (fs.existsSync(path.join(sessions, `${ ID }.context.sent.md`)) ? fs.readFileSync(path.join(sessions, `${ ID }.context.sent.md`), 'utf8') : null),
    /** The hook as the CLI runs it on a prompt: its answer, parsed. */
    hook(args, payload) {
      const out = spawnSync(process.execPath, [path.join(seed, 'chat-hook.mjs'), ...args], {
        input: JSON.stringify(payload),
        env:   {
          ...process.env, HOME: path.join(root, '.home'), MC_SESSION: ID, CLAUDE_HARNESS_API: 'http://127.0.0.1:9',
        },
        encoding: 'utf8',
      });

      return JSON.parse(out.stdout || '{}');
    },
  };
}

/** An agy over ACP the test speaks for: every session/prompt is kept and answered at once; `replay` is what a load says. */
function fakeAgy(over = {}) {
  const proc = new EventEmitter();
  const prompts = [];
  let buf = '';
  const send = (o) => proc.stdout.write(`${ JSON.stringify({ jsonrpc: '2.0', ...o }) }\n`);

  Object.assign(proc, {
    pid: 4242, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
  });
  proc.kill = () => setImmediate(() => {
    proc.emit('exit', 0, null);
    proc.emit('close', 0, null);
  });
  proc.stdin.on('data', (chunk) => {
    buf += chunk;
    for (let i; (i = buf.indexOf('\n')) >= 0;) {
      const { id, method, params } = JSON.parse(buf.slice(0, i));

      buf = buf.slice(i + 1);
      if (method === 'initialize') {
        send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true, embeddedContext: true } } } });
      } else if (method === 'session/new') {
        send({ id, result: { sessionId: 'FAKE-agy-1' } });
      } else if (method === 'session/load') {
        for (const update of over.replay || []) {
          send({ method: 'session/update', params: { sessionId: 'FAKE-agy-1', update } });
        }
        send({ id, result: {} });
      } else if (method === 'session/prompt') {
        prompts.push(params.prompt);
        send({ id, result: { stopReason: 'end_turn' } });
      } else if (id !== undefined) {
        send({ id, result: {} });
      }
    }
  });

  return { proc, prompts };
}

async function agyChat(t, over = {}) {
  const p = pod(t);
  const agy = fakeAgy(over);
  const adapter = new AgyAcpAdapter({
    id: ID, sessionsDir: p.sessions, spawn: () => agy.proc, isLockHeld: () => false, exitGraceMs: 30, killGraceMs: 30, ...over.opts,
  });

  t.after(() => adapter.close().catch(() => {}));
  await adapter.startSession(over.start || {});

  return { p, agy, adapter };
}

const userTexts = (adapter) => adapter.state.turns.filter((turn) => turn.role === 'user').map((turn) => turn.text);
const contextOf = (prompt) => prompt.filter((b) => b.type === 'resource' && b.resource?.uri === CONTEXT_URI).map((b) => b.resource.text);

test('agy: the first message takes the staged context to the model as an embedded resource, and the drawn turn is the words alone', async(t) => {
  const { p, agy, adapter } = await agyChat(t);

  p.stage();
  await adapter.sendTurn('was this introduced by this change?');
  assert.deepEqual(agy.prompts[0][0], { type: 'text', text: 'was this introduced by this change?' });
  assert.deepEqual(contextOf(agy.prompts[0]), [FINDING]);
  assert.equal(CONTEXT_URI, 'workbench://context');
  assert.deepEqual(userTexts(adapter), ['was this introduced by this change?']);
  assert.ok(!p.staged(), 'taken');
  assert.equal(p.sent(), FINDING, 'kept beside it as sent, as the hook keeps it');
  // Mutations: no resource block; the context in the turn's text; the file left staged.
});

test('agy: the second message goes without it', async(t) => {
  const { p, agy, adapter } = await agyChat(t);

  p.stage();
  await adapter.sendTurn('first');
  await adapter.sendTurn('second');
  assert.deepEqual(contextOf(agy.prompts[0]), [FINDING]);
  assert.deepEqual(agy.prompts[1], [{ type: 'text', text: 'second' }]);
  // Mutation: read the context without moving it - every message carries it.
});

test('agy: with nothing staged the prompt is the words alone', async(t) => {
  const { agy, adapter } = await agyChat(t);

  await adapter.sendTurn('hello');
  assert.deepEqual(agy.prompts, [[{ type: 'text', text: 'hello' }]]);
  // Mutation: an empty resource sent whatever is staged.
});

test('agy: a context staged while the conversation runs goes with the next message', async(t) => {
  const { p, agy, adapter } = await agyChat(t);

  await adapter.sendTurn('before');
  p.stage('FAKE later finding');
  await adapter.sendTurn('after');
  assert.deepEqual(contextOf(agy.prompts[0]), []);
  assert.deepEqual(contextOf(agy.prompts[1]), ['FAKE later finding']);
  // Mutation: taken only at the session's start.
});

test('agy: a message queued behind a running one takes the context when it is sent, not when it is queued', async(t) => {
  const { p, agy, adapter } = await agyChat(t);
  let release;

  adapter._sendRpc = ((sendRpc) => function(method, params, opts) {
    return method === 'session/prompt' && !release
      ? new Promise((resolve) => {
        release = () => sendRpc.call(this, method, params, opts).then(resolve);
        opts?.onWritten?.();
      })
      : sendRpc.call(this, method, params, opts);
  })(adapter._sendRpc);
  const running = adapter.sendTurn('running');

  await new Promise((resolve) => setImmediate(resolve));
  p.stage();
  await adapter.sendTurn('queued');
  assert.ok(p.staged(), 'not taken by a queued message');
  release();
  await running;
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(agy.prompts.map(contextOf), [[], [FINDING]]);
});

test('agy: a message agy never got leaves the context for the next one', async(t) => {
  const { p, agy, adapter } = await agyChat(t);

  // A prompt whose write failed, as _sendRpc rejects one (unsent): agy never had it.
  adapter._sendRpc = ((sendRpc) => function(method, params, opts) {
    return method === 'session/prompt' && !agy.prompts.length && !this.failed
      ? Promise.reject(new Error((this.failed = 'FAKE write failed')))
      : sendRpc.call(this, method, params, opts);
  })(adapter._sendRpc);
  p.stage();
  await assert.rejects(() => adapter.sendTurn('first'), /FAKE write failed/);
  assert.ok(p.staged(), 'back for the next message');
  await adapter.sendTurn('again');
  assert.deepEqual(contextOf(agy.prompts[0]), [FINDING]);
  // Mutation: not put back.
});

test('agy: one staged while that message was failing is the one the next message takes', async(t) => {
  const { p, agy, adapter } = await agyChat(t);

  adapter._sendRpc = ((sendRpc) => function(method, params, opts) {
    if (method === 'session/prompt' && !this.failed) {
      p.stage('FAKE newer finding');

      return Promise.reject(new Error((this.failed = 'FAKE write failed')));
    }

    return sendRpc.call(this, method, params, opts);
  })(adapter._sendRpc);
  p.stage();
  await assert.rejects(() => adapter.sendTurn('first'), /FAKE write failed/);
  await adapter.sendTurn('again');
  assert.deepEqual(contextOf(agy.prompts[0]), ['FAKE newer finding']);
  // Mutation: the failed message's context put back over the newer one.
});

test('agy and its hook take it once between them: what the adapter sent, the hook does not send again, and the other way round', async(t) => {
  const { p, agy, adapter } = await agyChat(t);
  const pre = (n) => ({
    hookEventName: 'PreInvocation', conversationId: 'c-1', invocationNum: 1, initialNumSteps: n, lastUserInput: `FAKE ${ n }`, transcriptPath: '/x/transcript_full.jsonl', cwd: '/w',
  });

  p.stage();
  await adapter.sendTurn('one');
  assert.deepEqual(p.hook(['PreInvocation'], pre(1)), {}, 'the hook finds it gone');
  p.stage('FAKE second finding');
  assert.deepEqual(p.hook(['PreInvocation'], pre(2)), { injectSteps: [{ systemMessage: { systemMessage: 'FAKE second finding' } }] });
  await adapter.sendTurn('two');
  assert.deepEqual(agy.prompts.map(contextOf), [[FINDING], []], 'the adapter finds it gone');
});

test('agy: what it replays of a message with a context, and its transcript, are drawn as the words alone', async(t) => {
  const { p, adapter } = await agyChat(t, {
    start: { sessionId: 'FAKE-agy-1' },
    replay: [
      { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'was this introduced by this change?' } },
      // As agy 1.6.1 replayed the resource it was sent (captured 12-21).
      { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: `\nContent of ${ CONTEXT_URI }:\n${ FINDING }\n` } },
    ],
  });

  assert.deepEqual(userTexts(adapter), ['was this introduced by this change?']);
  // As agy 1.6.1 wrote the message into its transcript (captured 12-21).
  const step = `<USER_REQUEST>\nwas this introduced by this change?\nContent of ${ CONTEXT_URI }:\n${ FINDING }\n\n</USER_REQUEST>`;

  // A file the person attached is written the same way, and is theirs: kept.
  const theirs = `<USER_REQUEST>\nlook at this\nContent of file:///tmp/a.txt:\nhello\n</USER_REQUEST>`;

  assert.equal(agyUserText(step), 'was this introduced by this change?');
  assert.equal(agyUserText(theirs), 'look at this\nContent of file:///tmp/a.txt:\nhello');
  const transcript = path.join(p.sessions, 'transcript.jsonl');

  fs.writeFileSync(transcript, [step, theirs].map((content, i) => `${ JSON.stringify({
    step_index: i, source: 'USER_EXPLICIT', type: 'USER_INPUT', content, created_at: '2026-12-21T19:57:56Z',
  }) }\n`).join(''));
  assert.deepEqual(hydrateAgyTurns('FAKE-agy-1', { filePath: transcript }).map((turn) => turn.text), ['was this introduced by this change?', 'look at this\nContent of file:///tmp/a.txt:\nhello']);
  // Mutations: the replayed chunk drawn; the context left in either transcript reader.
});

/** A claude in stream-json the test speaks for, running the real hook on each message as claude runs UserPromptSubmit. */
function fakeClaude(p, seen) {
  const proc = new EventEmitter();
  let buf = '';
  const say = (o) => proc.stdout.write(`${ JSON.stringify({ session_id: 'FAKE-s', ...o }) }\n`);

  Object.assign(proc, {
    pid: 4848, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
  });
  proc.kill = () => setImmediate(() => {
    proc.emit('exit', null, 'SIGTERM');
    proc.emit('close', null, 'SIGTERM');
  });
  proc.stdin.on('data', (chunk) => {
    buf += chunk;
    for (let i; (i = buf.indexOf('\n')) >= 0;) {
      const msg = JSON.parse(buf.slice(0, i));

      buf = buf.slice(i + 1);
      if (msg.type === 'control_request' && msg.request?.subtype === 'initialize') {
        say({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } });
      } else if (msg.type === 'user') {
        const answer = p.hook(['UserPromptSubmit'], { hook_event_name: 'UserPromptSubmit', session_id: 'FAKE-s', prompt: msg.message.content[0]?.text });

        seen.push({ blocks: msg.message.content, context: answer.hookSpecificOutput?.additionalContext ?? null });
        say(msg);
        say({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'FAKE reply' }] } });
        say({
          type: 'result', subtype: 'success', is_error: false, result: 'FAKE reply', stop_reason: 'end_turn', num_turns: 1,
        });
      }
    }
  });

  return proc;
}

test('claude in stream-json gets it once, from its hook: the message is the words, and a later one staged goes with the next', async(t) => {
  const p = pod(t);
  const seen = [];
  const adapter = new ClaudeStreamAdapter({
    id: ID, sessionsDir: p.sessions, exitGraceMs: 30, killGraceMs: 30, spawn: () => fakeClaude(p, seen),
  });

  t.after(() => adapter.close().catch(() => {}));
  await adapter.startSession({});
  p.stage();
  await adapter.sendTurn('was this introduced by this change?');
  await adapter.sendTurn('and the second?');
  p.stage('FAKE later finding');
  await adapter.sendTurn('third');
  assert.deepEqual(seen.map((s) => s.context), [FINDING, null, 'FAKE later finding']);
  assert.deepEqual(seen.map((s) => s.blocks), ['was this introduced by this change?', 'and the second?', 'third'].map((text) => [{ type: 'text', text }]));
  assert.deepEqual(userTexts(adapter), ['was this introduced by this change?', 'and the second?', 'third']);
  // Mutation (chat-hook.mjs): read the context without moving it - the second message carries it again.
});
