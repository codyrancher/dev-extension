// An agent whose subagents work while it has stopped (the person, 2026-12-01): running too, Next up's darker blue.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activityBucket } from '../agent-activity.mjs';
import { activityBackground, foldConversation } from '../agent-conversations.mjs';
import { workspaceAgents } from '../stage-derive.mjs';
import { workspaceBackground } from '../workspace-background.mjs';
import { nextUpTone, TONE_REASONS, EDGE_TONES } from '../next-up-tone.mjs';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const ago = (n) => new Date(NOW - (n * 1000)).toISOString();
const POD = NOW - 3_600_000;
// The main agent stopped 40s ago, after its last write 41s ago.
const stopped = {
  alive: true, event: 'Stop', notification: '', at: ago(40), wroteAgo: 3, mainAgo: 41,
};

test('the main agent stopped and a subagent wrote a moment ago, or is in the middle of its turn: background', () => {
  assert.equal(activityBucket({ ...stopped, subAgo: 3 }, POD, NOW), 'working');
  assert.equal(activityBackground({ ...stopped, subAgo: 3 }, POD, NOW), true);
  assert.equal(activityBackground({ ...stopped, subAgo: 400, subOpenAgo: 200 }, POD, NOW), true, 'a quiet subagent mid-turn');
});

test('agy stopped with its background tasks running: background', () => {
  assert.equal(activityBackground({
    alive: true, event: 'Stop', notification: '', at: ago(30), wroteAgo: 31, mainAgo: 31, fullyIdle: false,
  }, POD, NOW), true);
});

test('the main agent working, asking, or everything quiet: not background', () => {
  assert.equal(activityBackground({ ...stopped, event: 'PreToolUse', subAgo: 3 }, POD, NOW), false, 'its own turn is open');
  assert.equal(activityBackground({ ...stopped, event: 'PostToolUse', at: ago(2), mainAgo: 2, subAgo: 3 }, POD, NOW), false, 'it wrote a moment ago');
  assert.equal(activityBackground({
    ...stopped, event: 'Notification', notification: 'permission_prompt', subAgo: 3,
  }, POD, NOW), false, 'a question outranks it');
  assert.equal(activityBackground({ ...stopped, wroteAgo: 41, subAgo: 400 }, POD, NOW), false, 'idle');
  assert.equal(activityBackground({ ...stopped, mainAgo: undefined, subAgo: 3 }, POD, NOW), false, 'no main transcript apart: nothing says which');
});

test('the conversation record carries it, a doubtful listing keeps it, and a change moves the rev', () => {
  const held = new Map();
  const dir = { id: 'p-ws-1', born: '2026-12-01T10:00:00.000Z', title: 't', cli: 'claude' };
  const fold = (fact, at = NOW) => foldConversation(held, dir, fact, { podStartedMs: POD, at, now: at });
  const first = fold({ ...stopped, subAgo: 3, subLive: 2 });

  assert.deepEqual([first.record.state, first.record.background, first.record.subagents], ['working', true, 2]);
  const main = fold({ ...stopped, event: 'PreToolUse', at: ago(1), mainAgo: 1, subAgo: 3 }, NOW + 1000);

  assert.deepEqual([main.record.state, main.record.background, main.moved], ['working', false, true], 'the main agent took up again');
  const idle = fold({ ...stopped, wroteAgo: 200, subAgo: 400 }, NOW + 2000);

  assert.deepEqual([idle.record.state, idle.record.background], ['idle', false]);
});

test('a workspace is background when every working conversation in it is; its agent stays working', () => {
  const items = [
    { workspace: 'a', state: 'working', background: true },
    { workspace: 'a', state: 'idle' },
    { workspace: 'b', state: 'working', background: true },
    { workspace: 'b', state: 'working' },
    { workspace: 'c', state: 'idle', background: true },
  ];

  assert.deepEqual(workspaceBackground(items), { a: true });
  assert.deepEqual(workspaceAgents(items), { a: 'working', b: 'working', c: 'idle' });
});

test('Next up: the workspace\'s background is the louder fact too, in its own tone and words', () => {
  assert.ok(EDGE_TONES.includes('background'));
  assert.deepEqual(nextUpTone({ origin: 'pr', task: 'changes-requested', workspace: 'ws' }, { workspace: { tone: 'background', reason: '' } }), {
    tone: 'background', reason: TONE_REASONS.background,
  });
  assert.equal(nextUpTone({ origin: 'workspace', task: 'stalled' }, { workspace: { tone: 'background' } }).tone, 'background');
});
