/**
 * What the seed does for an Antigravity (`agy`) pane: seed/chat-hook.mjs run the way agy runs it (its
 * hooks.json and its `title` command), seed/agy-session.sh's settings, and plan-usage.mjs's agy.
 *
 * The hook is run as a process, with a home and a sessions directory of its own, and agy's payloads
 * as its bundled docs give them (builtin/skills/agy-customizations/docs/hooks.md, tests/fixtures/agy/hooks).
 * Its doorbell to dev-api is pointed at a port nothing listens on.
 *
 * `node --test pkg/dev-extension/tests/agy-hook.test.mjs`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { agyRunAs } from '../seed/agent/plan-usage.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOOK = path.join(ROOT, 'seed', 'chat-hook.mjs');
const FIXTURES = path.join(ROOT, 'tests', 'fixtures', 'agy');

/** A pod of its own: `<root>/.home` and `<root>/sessions`, with chat-hook.mjs and the modules it imports beside each other as in /seed. */
function pod() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-hook-'));
  const seed = path.join(root, 'seed');

  fs.mkdirSync(path.join(root, '.home'), { recursive: true });
  fs.mkdirSync(path.join(root, 'sessions'));
  fs.mkdirSync(seed);
  for (const [from, to] of [['seed/chat-hook.mjs', 'chat-hook.mjs'], ['agy-state.mjs', 'agy-state.mjs'], ['agy-listing.mjs', 'agy-listing.mjs']]) {
    fs.copyFileSync(path.join(ROOT, from), path.join(seed, to));
  }

  return {
    root,
    sessions: path.join(root, 'sessions'),
    run(args, payload, envOver = {}) {
      const out = spawnSync(process.execPath, [path.join(seed, 'chat-hook.mjs'), ...args], {
        input: JSON.stringify(payload),
        env:   {
          ...process.env, HOME: path.join(root, '.home'), MC_SESSION: 'p-test-1', CLAUDE_HARNESS_API: 'http://127.0.0.1:9', ...envOver,
        },
        encoding: 'utf8',
      });

      return out.stdout;
    },
    runAsync(args, payload, envOver = {}) {
      return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [path.join(seed, 'chat-hook.mjs'), ...args], {
          env: {
            ...process.env, HOME: path.join(root, '.home'), MC_SESSION: 'p-test-1', CLAUDE_HARNESS_API: 'http://127.0.0.1:9', ...envOver,
          },
        });
        let out = '';

        child.stdout.on('data', (chunk) => {
          out += chunk;
        });
        child.on('error', reject);
        child.on('close', () => resolve(out));
        // One that ends without reading it closes it first: what it did is what is checked.
        child.stdin.on('error', () => {});
        child.stdin.end(JSON.stringify(payload));
      });
    },
    read(name) {
      try {
        return JSON.parse(fs.readFileSync(path.join(root, 'sessions', name), 'utf8'));
      } catch {
        return null;
      }
    },
    done() {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

const pre = (over = {}) => ({
  hookEventName: 'PreInvocation', conversationId: 'c-1', invocationNum: 1, initialNumSteps: 10, lastUserInput: 'Fix the failing unit test', transcriptPath: '/x/transcript_full.jsonl', cwd: '/w', ...over,
});

test('the context staged for a conversation reaches agy, in agy\'s format, once (AGY-H05)', () => {
  const p = pod();

  try {
    fs.writeFileSync(path.join(p.sessions, 'p-test-1.context.md'), 'This conversation is about shell/components/Foo.vue line 23.');
    const first = JSON.parse(p.run(['PreInvocation'], pre()));

    // What agy's hooks.md says a PreInvocation hook injects with, and not claude's hookSpecificOutput,
    // which agy ignored while the context was marked sent.
    assert.deepEqual(first, { injectSteps: [{ systemMessage: { systemMessage: 'This conversation is about shell/components/Foo.vue line 23.' } }] });
    assert.ok(fs.existsSync(path.join(p.sessions, 'p-test-1.context.sent.md')));
    assert.ok(!fs.existsSync(path.join(p.sessions, 'p-test-1.context.md')));
    assert.equal(p.read('p-test-1.state.json').event, 'UserPromptSubmit');
    assert.equal(p.read('p-test-1.state.json').context, 'This conversation is about shell/components/Foo.vue line 23.'.length);
    // The next model call of the same turn sends nothing more.
    assert.deepEqual(JSON.parse(p.run(['PreInvocation'], pre({ invocationNum: 2 }))), {});
  } finally {
    p.done();
  }
});

test('claude\'s context still goes as claude\'s hookSpecificOutput', () => {
  const p = pod();

  try {
    fs.writeFileSync(path.join(p.sessions, 'p-test-1.context.md'), 'ctx');
    const out = JSON.parse(p.run(['UserPromptSubmit'], { hook_event_name: 'UserPromptSubmit', session_id: 's', prompt: 'hi' }));

    assert.deepEqual(out, { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'ctx' } });
  } finally {
    p.done();
  }
});

test('PreInvocation is a prompt only at the start of a turn the person began (AGY-H02)', () => {
  const p = pod();

  try {
    const events = () => fs.readFileSync(path.join(p.sessions, 'p-test-1.events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).event);

    p.run(['PreInvocation'], pre());
    p.run(['PostInvocation'], { ...pre(), hookEventName: 'PostInvocation' });
    p.run(['PreInvocation'], pre({ invocationNum: 2 }));
    p.run(['PreInvocation'], pre({ invocationNum: 3 }));
    // A turn agy began itself (a timer firing): new steps, the same last prompt.
    p.run(['PreInvocation'], pre({ initialNumSteps: 31 }));
    // The person's next message.
    p.run(['PreInvocation'], pre({ initialNumSteps: 40, lastUserInput: 'Now the e2e test' }));
    assert.deepEqual(events(), ['UserPromptSubmit', 'PostInvocation', 'PreInvocation', 'PreInvocation', 'TurnStart', 'UserPromptSubmit']);
    assert.equal(p.read('p-test-1.state.json').prompt, 'Now the e2e test');
  } finally {
    p.done();
  }
});

test('Stop keeps why agy stopped: its reason, its error, and whether background work still runs (AGY-H04)', () => {
  const p = pod();

  try {
    p.run(['Stop'], {
      hookEventName: 'Stop', conversationId: 'c-1', executionNum: 1, terminationReason: 'ERROR', error: 'RESOURCE_EXHAUSTED (code 429): Individual quota reached.', fullyIdle: false, continuationActive: false,
    });
    const state = p.read('p-test-1.state.json');

    assert.equal(state.event, 'Stop');
    assert.equal(state.terminationReason, 'ERROR');
    assert.equal(state.reason, 'ERROR', 'where dev-api\'s event reader looks');
    assert.equal(state.error, 'RESOURCE_EXHAUSTED (code 429): Individual quota reached.');
    assert.equal(state.message, state.error);
    assert.equal(state.fullyIdle, false);
    assert.equal(state.cli, 'agy');
  } finally {
    p.done();
  }
});

test('agy\'s title command keeps its status without the account, its cost, and its waits as Notifications (AGY-X02, H07)', () => {
  const p = pod();

  try {
    const payload = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'hooks', 'title-payload.json'), 'utf8'));
    const said = p.run(['title'], {
      ...payload, conversation_id: 'c-1', agent_state: 'reviewing', email: 'someone@example.com', tool_confirmation_pending: false, transcript_path: '/nowhere/transcript.jsonl',
    });

    assert.equal(said, '', 'whatever it printed would be the terminal\'s title');
    const status = p.read('p-test-1.agy.json');

    assert.equal(status.state, 'reviewing');
    assert.equal(status.waiting, 'review');
    assert.doesNotMatch(fs.readFileSync(path.join(p.sessions, 'p-test-1.agy.json'), 'utf8'), /someone|example\.com|email/);
    assert.deepEqual(p.read('p-test-1.cost.json').usd, 0.61);
    assert.equal(p.read('p-test-1.cost.json').source, 'agy');
    const state = p.read('p-test-1.state.json');

    // agy's own event, not claude's Notification: a page from before agy's dialogs would draw the
    // pane's list as claude's dialog and answer it with a digit and Enter.
    assert.equal(state.event, 'AgyWaiting');
    assert.equal(state.agyWaiting, 'review');
    // The same wait again writes no second Notification.
    p.run(['title'], {
      ...payload, conversation_id: 'c-1', agent_state: 'reviewing', tool_confirmation_pending: false, transcript_path: '/nowhere/transcript.jsonl',
    });
    assert.equal(fs.readFileSync(path.join(p.sessions, 'p-test-1.events.jsonl'), 'utf8').trim().split('\n').length, 1);

    // A question: agy's state says only that a tool runs; the transcript's last call says which.
    const brain = path.join(p.root, 'brain');

    fs.mkdirSync(brain);
    fs.copyFileSync(path.join(FIXTURES, 'transcripts', '02-ask-question-pending.jsonl'), path.join(brain, 'transcript_full.jsonl'));
    fs.writeFileSync(path.join(brain, 'transcript.jsonl'), '');
    p.run(['title'], {
      ...payload, conversation_id: 'c-1', agent_state: 'tool_use', tool_confirmation_pending: false, transcript_path: path.join(brain, 'transcript.jsonl'),
    });
    assert.equal(p.read('p-test-1.state.json').event, 'AgyWaiting');
    assert.equal(p.read('p-test-1.state.json').agyWaiting, 'question');
    assert.equal(p.read('p-test-1.agy.json').waiting, 'question');
    // Answered and back at work: the wait is taken back, so the listing does not say "input" for ever.
    fs.writeFileSync(path.join(brain, 'transcript_full.jsonl'), fs.readFileSync(path.join(FIXTURES, 'transcripts', '03-ask-question-answered.jsonl')));
    p.run(['title'], {
      ...payload, conversation_id: 'c-1', agent_state: 'working', tool_confirmation_pending: false, transcript_path: path.join(brain, 'transcript.jsonl'),
    });
    assert.equal(p.read('p-test-1.state.json').event, 'PreInvocation');
    assert.equal(p.read('p-test-1.state.json').agyWaitEnded, 'question');
    // But a hook that wrote since is newer, and is left alone.
    p.run(['title'], {
      ...payload, conversation_id: 'c-1', agent_state: 'reviewing', tool_confirmation_pending: false, transcript_path: path.join(brain, 'transcript.jsonl'),
    });
    p.run(['Stop'], { hookEventName: 'Stop', conversationId: 'c-1', terminationReason: 'USER_CANCELED' });
    p.run(['title'], {
      ...payload, conversation_id: 'c-1', agent_state: 'idle', tool_confirmation_pending: false, transcript_path: path.join(brain, 'transcript.jsonl'),
    });
    assert.equal(p.read('p-test-1.state.json').event, 'Stop');

    // agy's own figure is not overwritten by the hook's estimate from the main transcript's tokens.
    p.run(['PostInvocation'], { hookEventName: 'PostInvocation', conversationId: 'c-1', transcriptPath: path.join(FIXTURES, 'transcripts', '01-turn-multicall-reminder.jsonl') });
    assert.equal(p.read('p-test-1.cost.json').usd, 0.61);
  } finally {
    p.done();
  }
});

test('agy-session.sh: the account hidden, the title command registered once and never over another, and the onboarding file readable', () => {
  const script = fs.readFileSync(path.join(ROOT, 'seed', 'agy-session.sh'), 'utf8');

  assert.match(script, /^export AGY_CLI_HIDE_ACCOUNT_INFO=1$/m);
  const trust = script.slice(script.indexOf('trust_here() {'), script.indexOf('\n}\n', script.indexOf('trust_here() {')) + 3);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-home-'));
  const dir = path.join(home, '.gemini', 'antigravity-cli');
  const run = () => spawnSync('bash', ['-c', `${ trust }\ntrust_here`], { cwd: os.tmpdir(), env: { ...process.env, HOME: home }, encoding: 'utf8' });

  try {
    fs.mkdirSync(path.join(dir, 'cache'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ model: 'Gemini 4 Neon (Medium)' }));
    // As the root-run agy left it: complete, but unreadable to the user agy runs as.
    fs.writeFileSync(path.join(dir, 'cache', 'onboarding.json'), JSON.stringify({ onboardingComplete: true, consumerOnboardingComplete: true }));
    fs.chmodSync(path.join(dir, 'cache', 'onboarding.json'), 0);
    run();
    const settings = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));

    assert.equal(settings.model, 'Gemini 4 Neon (Medium)', 'merged, not replaced');
    assert.ok(settings.trustedWorkspaces.includes(fs.realpathSync(os.tmpdir())) || settings.trustedWorkspaces.includes(os.tmpdir()));
    // Only when /seed has the hook, which this test's machine may not.
    if (fs.existsSync('/seed/chat-hook.mjs')) {
      assert.deepEqual(settings.title, { type: 'command', command: 'node /seed/chat-hook.mjs title', enabled: true });
    }
    const onboarding = JSON.parse(fs.readFileSync(path.join(dir, 'cache', 'onboarding.json'), 'utf8'));

    assert.equal(onboarding.onboardingComplete, true, 'rewritten where it could not be read');
    // Somebody's own title command is theirs.
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ title: { type: 'command', command: '~/my-title.sh', enabled: false } }));
    run();
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).title, { type: 'command', command: '~/my-title.sh', enabled: false });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
  // Run as root, each file it writes or finds is given back to its directory's owner.
  assert.match(trust, /process\.getuid\(\) !== 0/);
  assert.match(trust, /fs\.chownSync\(f, dir\.uid, dir\.gid\)/);
  assert.match(trust, /title && \(!t \|\| typeof t !== "object" \|\| !t\.command\)/);
});

test('plan-usage runs agy as the home\'s owner when it runs as root, so agy never writes root-owned files there', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-owner-'));
  const { uid, gid } = fs.statSync(home);

  try {
    assert.deepEqual(agyRunAs(home, () => 1000), {}, 'not root: as itself');
    assert.deepEqual(agyRunAs(home, () => 0), uid === 0 ? {} : { uid, gid });
    assert.deepEqual(agyRunAs(path.join(home, 'missing'), () => 0), {});
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('a quota error agy wrote only to its database is what the title status says it stopped on (AGY-F10, S26, P16)', async() => {
  const { DatabaseSync } = await import('node:sqlite');
  const p = pod();

  try {
    const dir = path.join(p.root, '.home', '.gemini', 'antigravity-cli', 'conversations');

    fs.mkdirSync(dir, { recursive: true });
    const db = new DatabaseSync(path.join(dir, 'c-1.db'));
    // agy's columns that are read, and an error blob as its protobuf leaves it: a length byte, then the text.
    const blob = Buffer.concat([Buffer.from([0x0a, 0x68]), Buffer.from('hIndividual quota reached. Resets in 3h19m18s.'), Buffer.from([0x12, 0x80]), Buffer.from('RESOURCE_EXHAUSTED (code 429): Individual quota reached. Resets in 3h19m18s.')]);

    db.exec('CREATE TABLE steps (idx INTEGER, step_type INTEGER, status INTEGER, error_details BLOB, step_payload BLOB)');
    db.prepare('INSERT INTO steps VALUES (?, ?, ?, ?, ?)').run(1, 14, 3, null, null);
    db.prepare('INSERT INTO steps VALUES (?, ?, ?, ?, ?)').run(2, 17, 3, blob, null);
    db.close();
    p.run(['title'], { conversation_id: 'c-1', agent_state: 'idle', transcript_path: '/nowhere/transcript.jsonl' });
    assert.equal(p.read('p-test-1.agy.json').error, 'Individual quota reached. Resets in 3h19m18s.');

    // One the model got past (a reply after it) is history.
    const again = new DatabaseSync(path.join(dir, 'c-1.db'));

    again.prepare('INSERT INTO steps VALUES (?, ?, ?, ?, ?)').run(3, 15, 3, null, null);
    again.close();
    p.run(['title'], { conversation_id: 'c-1', agent_state: 'idle', transcript_path: '/nowhere/transcript.jsonl' });
    assert.equal(p.read('p-test-1.agy.json').error, '');
  } finally {
    p.done();
  }
});

test('agy title authenticating writes AgyWaiting(auth) without ringing dev-api, while AgyIdle and non-auth waits ring immediately', async() => {
  const p = pod();
  const rings = [];
  const server = http.createServer((req, res) => {
    rings.push(`${ req.method } ${ req.url }`);
    res.writeHead(200);
    res.end('ok');
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const api = `http://127.0.0.1:${ server.address().port }`;

  try {
    // Startup authenticating pulse: writes state + events, skips immediate doorbell ring.
    await p.runAsync(['title'], {
      conversation_id: '', agent_state: 'authenticating', tool_confirmation_pending: false, transcript_path: '/nowhere/transcript.jsonl',
    }, { CLAUDE_HARNESS_API: api });
    const authState = p.read('p-test-1.state.json');

    assert.equal(authState.event, 'AgyWaiting');
    assert.equal(authState.agyWaiting, 'auth');
    assert.equal(rings.length, 0, 'AgyWaiting(auth) does not ring dev-api immediately');

    // Clearing to idle writes AgyIdle and rings immediately.
    await p.runAsync(['title'], {
      conversation_id: 'c-1', agent_state: 'idle', tool_confirmation_pending: false, transcript_path: '/nowhere/transcript.jsonl',
    }, { CLAUDE_HARNESS_API: api });
    const idleState = p.read('p-test-1.state.json');

    assert.equal(idleState.event, 'AgyIdle');
    assert.equal(idleState.agyWaitEnded, 'auth');
    assert.equal(rings.length, 1, 'AgyIdle rings dev-api');
    assert.equal(rings[0], 'POST /conversations/ring?id=p-test-1');

    // Non-auth wait (review) writes AgyWaiting(review) and rings immediately.
    await p.runAsync(['title'], {
      conversation_id: 'c-1', agent_state: 'reviewing', tool_confirmation_pending: false, transcript_path: '/nowhere/transcript.jsonl',
    }, { CLAUDE_HARNESS_API: api });
    const reviewState = p.read('p-test-1.state.json');

    assert.equal(reviewState.event, 'AgyWaiting');
    assert.equal(reviewState.agyWaiting, 'review');
    assert.equal(rings.length, 2, 'non-auth AgyWaiting rings dev-api immediately');

    const lines = fs.readFileSync(path.join(p.sessions, 'p-test-1.events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

    assert.deepEqual(lines.map((l) => [l.event, l.agyWaiting || l.agyWaitEnded || '']), [
      ['AgyWaiting', 'auth'],
      ['AgyIdle', 'auth'],
      ['AgyWaiting', 'review'],
    ]);
  } finally {
    server.close();
    p.done();
  }
});
