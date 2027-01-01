// Cross-CLI ownership guard and structured-adapter `.id` protection in seed/chat-hook.mjs,
// plus MC_SESSION_CLI export in seed/agent/state-api.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOOK = path.join(PKG, 'seed/chat-hook.mjs');

function makeSessionsDir(t, prefix) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const home = path.join(root, '.home');
  const dir = path.join(root, 'sessions');

  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(dir, { recursive: true });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  return { root, home, dir };
}

function runHook(home, session, payload, { args = [], env = {} } = {}) {
  const done = spawnSync(process.execPath, [HOOK, ...args], {
    input:    JSON.stringify(payload),
    encoding: 'utf8',
    env:      {
      ...process.env,
      HOME:           home,
      MC_SESSION:     session,
      MC_SESSION_CLI: '',
      MC_LOOP_PID:    '',
      DEV_RING_URL:   '',
      ...env,
    },
  });

  assert.equal(done.status, 0, done.stderr);

  return done.stdout;
}

test('AC-1: Claude hooks (SessionStart, UserPromptSubmit, Stop, status) on an agy session leave all files untouched', (t) => {
  for (const mode of ['launch', 'adapter', 'env']) {
    const { home, dir } = makeSessionsDir(t, 'hook-cli-agy-');
    const id = 'p-demo-1';

    fs.writeFileSync(path.join(dir, `${ id }.id`), 'orig-agy-uuid\n');
    fs.writeFileSync(path.join(dir, `${ id }.context.md`), 'staged context\n');
    if (mode === 'launch') {
      fs.writeFileSync(path.join(dir, `${ id }.launch`), 'agy\n');
    } else if (mode === 'adapter') {
      fs.writeFileSync(path.join(dir, `${ id }.adapter`), 'acp\n');
    }
    const extraEnv = mode === 'env' ? { MC_SESSION_CLI: 'agy' } : {};

    runHook(home, id, { hook_event_name: 'SessionStart', session_id: 'bad-claude-uuid' }, { env: extraEnv });
    runHook(home, id, { hook_event_name: 'UserPromptSubmit', session_id: 'bad-claude-uuid', prompt: 'hi' }, { env: extraEnv });
    runHook(home, id, { hook_event_name: 'Stop', session_id: 'bad-claude-uuid' }, { env: extraEnv });
    runHook(home, id, { session_id: 'bad-claude-uuid', cost: { total_cost_usd: 1.23 } }, { args: ['status'], env: extraEnv });

    assert.equal(fs.readFileSync(path.join(dir, `${ id }.id`), 'utf8'), 'orig-agy-uuid\n', `${ mode }: .id preserved`);
    assert.equal(fs.existsSync(path.join(dir, `${ id }.state.json`)), false, `${ mode }: no .state.json`);
    assert.equal(fs.existsSync(path.join(dir, `${ id }.cost.json`)), false, `${ mode }: no .cost.json`);
    assert.equal(fs.existsSync(path.join(dir, `${ id }.events.jsonl`)), false, `${ mode }: no .events.jsonl`);
    assert.equal(fs.existsSync(path.join(dir, `${ id }.context.md`)), true, `${ mode }: .context.md not consumed`);
  }
});

test('AC-1: Antigravity hooks (SessionStart, PreInvocation, Stop, title) on a claude session print {} and leave all files untouched', (t) => {
  for (const mode of ['launch', 'adapter', 'env']) {
    const { home, dir } = makeSessionsDir(t, 'hook-cli-claude-');
    const id = 'p-demo-2';

    fs.writeFileSync(path.join(dir, `${ id }.id`), 'orig-claude-uuid\n');
    if (mode === 'launch') {
      fs.writeFileSync(path.join(dir, `${ id }.launch`), 'claude\n');
    } else if (mode === 'adapter') {
      fs.writeFileSync(path.join(dir, `${ id }.adapter`), 'stream-json\n');
    }
    const extraEnv = mode === 'env' ? { MC_SESSION_CLI: 'claude' } : {};

    const out1 = runHook(home, id, { hookEventName: 'SessionStart', conversationId: 'bad-agy-uuid' }, { env: extraEnv });
    const out2 = runHook(home, id, { hookEventName: 'PreInvocation', conversationId: 'bad-agy-uuid' }, { env: extraEnv });
    const out3 = runHook(home, id, { hookEventName: 'Stop', conversationId: 'bad-agy-uuid' }, { env: extraEnv });
    const outTitle = runHook(home, id, { agent_state: 'waiting' }, { args: ['title'], env: extraEnv });

    assert.equal(out1.trim(), '{}', `${ mode }: SessionStart prints {}`);
    assert.equal(out2.trim(), '{}', `${ mode }: PreInvocation prints {}`);
    assert.equal(out3.trim(), '{}', `${ mode }: Stop prints {}`);
    assert.equal(outTitle.trim(), '', `${ mode }: title prints nothing`);

    assert.equal(fs.readFileSync(path.join(dir, `${ id }.id`), 'utf8'), 'orig-claude-uuid\n', `${ mode }: .id preserved`);
    assert.equal(fs.existsSync(path.join(dir, `${ id }.state.json`)), false, `${ mode }: no .state.json`);
    assert.equal(fs.existsSync(path.join(dir, `${ id }.agy.json`)), false, `${ mode }: no .agy.json`);
    assert.equal(fs.existsSync(path.join(dir, `${ id }.events.jsonl`)), false, `${ mode }: no .events.jsonl`);
  }
});

test('AC-2: structured adapter SessionStart does not overwrite .id, while legacy tmux SessionStart still writes .id', (t) => {
  const { home, dir } = makeSessionsDir(t, 'hook-cli-id-');

  // Structured stream-json session: matching Claude SessionStart must NOT overwrite .id, but still writes .state.json.
  fs.writeFileSync(path.join(dir, 'p-struct.adapter'), 'stream-json\n');
  fs.writeFileSync(path.join(dir, 'p-struct.id'), 'protocol-uuid\n');
  runHook(home, 'p-struct', { hook_event_name: 'SessionStart', session_id: 'hook-uuid' });
  assert.equal(fs.readFileSync(path.join(dir, 'p-struct.id'), 'utf8'), 'protocol-uuid\n', 'structured .id untouched');
  assert.equal(fs.existsSync(path.join(dir, 'p-struct.state.json')), true, 'matching-CLI state still written');

  // Legacy tmux session (no .adapter): SessionStart writes .id as before.
  runHook(home, 'agent-legacy', { hook_event_name: 'SessionStart', session_id: 'legacy-uuid' });
  assert.equal(fs.readFileSync(path.join(dir, 'agent-legacy.id'), 'utf8'), 'legacy-uuid\n', 'legacy tmux .id written');
});

test('AC-3: state-api.mjs buildStructuredAttachOpts exports MC_SESSION_CLI: effectiveCli alongside MC_SESSION', () => {
  const src = fs.readFileSync(path.join(PKG, 'seed/agent/state-api.mjs'), 'utf8');

  assert.match(src, /MC_SESSION:\s+id,\n\s+MC_SESSION_CLI:\s+effectiveCli,/);
});
