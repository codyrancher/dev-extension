// A permission turned down with words (the coordinator's QH batch; the person: "Keep the card's box"): on a structured
// claude chat the words typed in the Deny row's box went nowhere. The page sent the decision alone, and as a row's
// number: "2" for Deny, which claude's adapter read as an allow. Now the decision is the adapter's own option, and a
// Deny with words carries them as claude's `message`, through the socket and agents-api to the control_response
// claude reads. agy's answer is an option alone (ACP has no words for it), so its rows are as they were.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { makeRig, flush, socketOf, connected } from './chat-p1-page-rig.mjs';
import { chatSocketMessage } from '../chat-socket.mjs';
import { ClaudeStreamAdapter } from '../seed/agent/claude-stream-adapter.mjs';

// What claude's adapter puts up for a can_use_tool request, with its own two options (claude-stream-adapter.mjs).
const CLAUDE_PERMISSION = {
  requestId: 'cr-perm-1',
  kind:      'permission',
  title:     'Bash',
  prompt:    'Bash',
  options:   [
    { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
    { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
  ],
};
// What agy's adapter puts up for ACP's session/request_permission (agy-acp-adapter.mjs).
const AGY_PERMISSION = {
  requestId: '7',
  kind:      'permission',
  title:     'run_command',
  prompt:    'run_command',
  options:   [
    { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once', description: '' },
    { optionId: 'reject_once', name: 'Reject', kind: 'reject_once', description: '' },
  ],
};

async function asked(adapter, cliName, request) {
  const mod = await makeRig({ adapter, cliName });

  await connected(mod);
  socketOf(mod).say({
    kind: 'adapter_state', adapter, state: { phase: 'permission', turns: [], activeRequests: [request] },
  });
  await flush();
  assert.equal(mod.pane.value.dialog?.type, 'permission');

  return mod;
}

const answers = (mod) => mod.rig.frames.filter((f) => f.cmd === 'respond_request');

test('claude: Deny is the row with the card\'s box, and a message from the composer never answers it', async() => {
  const mod = await asked('stream-json', 'claude', CLAUDE_PERMISSION);
  const { options, reply, otherKey } = mod.pane.value.dialog;

  assert.deepEqual(options.map((o) => [o.key, o.label, !!o.input, o.action || '']), [['allow', 'Allow', false, ''], ['deny', 'Deny', true, 'deny']]);
  assert.equal(reply, undefined, 'not an answer typed in the composer');
  assert.equal(otherKey, undefined);
});

test('claude: Deny with words sends them as the denial\'s message; without, the deny alone; Allow its option', async() => {
  const mod = await asked('stream-json', 'claude', CLAUDE_PERMISSION);
  const deny = mod.pane.value.dialog.options.find((o) => o.action === 'deny');

  await mod.choose({ ...deny, text: '  use tok22, tok21 is already spent  ' });
  await flush();
  const [sent] = answers(mod);

  assert.deepEqual([sent.requestId, sent.decision], ['cr-perm-1', { optionId: 'deny', behavior: 'deny', message: 'use tok22, tok21 is already spent' }]);
  assert.deepEqual(chatSocketMessage(JSON.stringify(sent)).decision, sent.decision, 'agents-api takes it whole');

  const bare = await asked('stream-json', 'claude', CLAUDE_PERMISSION);

  await bare.choose({ ...deny, text: '' });
  await flush();
  assert.deepEqual(answers(bare)[0].decision, { optionId: 'deny', behavior: 'deny' });

  const allow = await asked('stream-json', 'claude', CLAUDE_PERMISSION);

  await allow.choose(allow.pane.value.dialog.options[0]);
  await flush();
  assert.equal(answers(allow)[0].decision, 'allow', 'its option, not its number');
});

test('claude\'s adapter writes the words into the control_response claude reads, and a bare deny as before', async() => {
  for (const [decision, response] of [
    [{ optionId: 'deny', behavior: 'deny', message: 'use tok22' }, { behavior: 'deny', message: 'use tok22' }],
    [{ optionId: 'deny', behavior: 'deny' }, { behavior: 'deny', message: 'Denied by user' }],
    ['deny', { behavior: 'deny', message: 'Denied by user' }],
    ['allow', { behavior: 'allow', optionId: 'allow' }],
  ]) {
    const adapter = new ClaudeStreamAdapter({ id: 'conv-deny', spawn: () => null });
    const written = [];

    adapter.state.activeRequests = [{ requestId: 'cr-perm-1', kind: 'permission' }];
    adapter._writeJson = (msg) => written.push(msg);
    await adapter.respondToRequest('cr-perm-1', decision);
    assert.deepEqual(written.map((m) => m.response.response), [response], JSON.stringify(decision));
  }
});

test('agy: its rows are its options, none with a box (ACP\'s answer has no words), and Reject sends its option', async() => {
  const mod = await asked('acp', 'agy', AGY_PERMISSION);
  const { options } = mod.pane.value.dialog;

  assert.deepEqual(options.map((o) => [o.key, o.label, !!o.input]), [['allow_once', 'Allow once', false], ['reject_once', 'Reject', false]]);
  await mod.choose(options[1]);
  await flush();
  assert.equal(answers(mod)[0].decision, 'reject_once', 'an option agy offered, not "2"');
});

test('claude\'s No is found by its kind, whatever the option is called', async() => {
  const named = {
    ...CLAUDE_PERMISSION,
    options: [
      { optionId: 'yes', name: 'Yes', kind: 'allow_once' },
      { optionId: 'yes-always', name: 'Yes, and don\'t ask again', kind: 'allow_always' },
      { optionId: 'no', name: 'No', kind: 'reject_once' },
    ],
  };
  const mod = await asked('stream-json', 'claude', named);

  assert.deepEqual(mod.pane.value.dialog.options.map((o) => [o.key, o.action || '']), [['yes', ''], ['yes-always', ''], ['no', 'deny']]);
  await mod.choose({ ...mod.pane.value.dialog.options[2], text: 'not that file' });
  await flush();
  assert.deepEqual(answers(mod)[0].decision, { optionId: 'no', behavior: 'deny', message: 'not that file' });
});

test('a request with no options of its own: claude\'s Deny still has the box, agy\'s does not', async() => {
  const bare = { requestId: 'r-9', kind: 'permission', prompt: 'Allow it?' };
  const claude = await asked('stream-json', 'claude', bare);
  const agy = await asked('acp', 'agy', bare);

  assert.deepEqual(claude.pane.value.dialog.options.map((o) => [o.key, o.action || '']), [['allow', ''], ['deny', 'deny']]);
  assert.deepEqual(agy.pane.value.dialog.options.map((o) => [o.key, o.action || '']), [['allow', ''], ['deny', '']]);
});
