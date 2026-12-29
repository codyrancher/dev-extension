// A phone's list of a workspace's conversations. Its row said what the agent was doing from a field a listed
// conversation does not have, so every row was the same gray dot; and it never said that one had replied or asked
// something. It says both in words, and a viewer is not offered to start somebody else's agent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const rail = fs.readFileSync(path.join(here, '../components/WorkspaceRail.vue'), 'utf8');

/** One of the rail's methods, as written. */
function method(name) {
  const at = rail.indexOf(`\n    ${ name }(`);

  assert.ok(at >= 0, name);

  return rail.slice(at + 1, rail.indexOf('\n    },\n', at) + 7);
}
const page = (unread, waits = []) => Object.assign(new Function('conversationLine', 'ROOM_RUN', `return {\n${ method('phoneMark') }\n${ method('conversationSaid') }\n};`)((id) => (waits.includes(id) ? { id } : null), 'Waiting for room'), { unread });

test('a phone\'s row says what the conversation needs, in the discussions\' own words', () => {
  assert.deepEqual(page({ a: 'question' }).phoneMark({ id: 'a', agent: 'input' }), { label: 'Needs you', tone: 'asking' });
  assert.deepEqual(page({ a: 'results' }).phoneMark({ id: 'a', agent: 'finished' }), { label: 'New reply', tone: 'accent' });
  assert.deepEqual(page({ a: '' }).phoneMark({ id: 'a', agent: 'working' }), { label: 'Working', tone: 'working' });
  assert.equal(page({}).phoneMark({ id: 'a', agent: 'idle' }), null, 'nothing to say is nothing drawn');
  assert.deepEqual(page({}, ['a']).phoneMark({ id: 'a', agent: 'idle' }), { label: 'Waiting for room', tone: 'waiting' }, 'its agent, or a message to it, is in line');
  assert.deepEqual([page({ a: 'results' }, ['a']).phoneMark({ id: 'a', agent: 'idle' }).label, page({}, ['a']).phoneMark({ id: 'a', agent: 'working' }).label], ['New reply', 'Working']);
});

test('its name for a screen reader says it too, as the desktop\'s tab does', () => {
  assert.equal(page({ a: 'question' }).conversationSaid({ id: 'a', title: 'Fix it' }), 'Fix it, asking you a question');
  assert.equal(page({ a: 'results' }).conversationSaid({ id: 'a' }), 'Conversation, unread reply');
  assert.equal(page({}).conversationSaid({ id: 'a', title: 'Fix it' }), 'Fix it');
  assert.match(rail, /:label="conversationSaid\(c\)"\n\s+testid="dev-conversation-row-phone"/);
  assert.doesNotMatch(rail, /\bc\.state\b/, 'a listed conversation has no state; its agent\'s is `agent`');
});

test('a viewer\'s phone says whose agent rests, and offers no start', () => {
  const resting = rail.indexOf('v-else-if="phoneChatConversation && isViewer"');

  assert.ok(resting > 0 && resting < rail.indexOf('v-else-if="phoneChatConversation"\n'), 'before Open conversation');
  assert.match(rail.slice(resting, resting + 260), /conversation is resting\. It wakes when/);
});
