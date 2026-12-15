// Unit tests for dev-api/conv-route.mjs (Phase 3 C3.2).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { CONV_ID_PATTERN, convRoute } from '../dev-api/conv-route.mjs';

test('convRoute matches all valid conversation ID shapes and captures the ID in group 1', () => {
  const re = convRoute();

  for (const id of ['agent-1', 'agent_ws-2', 'p-abc-3', 'h-abc_ws-4', 'p-alice-0', 'h-my-ws_sub-99']) {
    const m = re.exec(`/conversations/${ id }`);

    assert.ok(m, `should match ${ id }`);
    assert.equal(m[1], id);
  }
});

test('convRoute supports suffix routes and optional capture groups', () => {
  const queue = convRoute('/queue');

  assert.equal(queue.exec('/conversations/agent-1/queue')?.[1], 'agent-1');
  assert.equal(queue.exec('/conversations/agent-1/queue/extra'), null);

  const term = convRoute('/terminal(?:/([A-Za-z0-9_-]+))?');

  assert.deepEqual(term.exec('/conversations/p-abc-3/terminal')?.slice(1), ['p-abc-3', undefined]);
  assert.deepEqual(term.exec('/conversations/p-abc-3/terminal/pane_1')?.slice(1), ['p-abc-3', 'pane_1']);
  assert.equal(term.exec('/conversations/p-abc-3/terminal/a/b'), null);
});

test('convRoute rejects path traversal, uppercase, missing numbers, and unknown prefixes', () => {
  const re = convRoute();
  const q = convRoute('/queue');

  for (const bad of [
    '/conversations/../etc/passwd',
    '/conversations/agent-1/../secret',
    '/conversations/AGENT-1',
    '/conversations/agent',
    '/conversations/x-abc-1',
    '/conversations/p--1',
    '/conversations/agent-1/',
    '/conversations/',
    '/other/agent-1',
  ]) {
    assert.equal(re.test(bad), false, `base should reject ${ bad }`);
    assert.equal(q.test(`${ bad }/queue`), false, `suffix should reject ${ bad }/queue`);
  }
});

test('CONV_ID_PATTERN anchors cleanly as standalone conversation ID matcher', () => {
  const standalone = new RegExp(`^${ CONV_ID_PATTERN }$`);

  assert.equal(standalone.test('agent-1'), true);
  assert.equal(standalone.test('h-abc_ws-4'), true);
  assert.equal(standalone.test('agent-1/extra'), false);
});
