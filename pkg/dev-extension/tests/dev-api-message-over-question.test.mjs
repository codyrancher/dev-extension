// A message is never typed into a conversation that is waiting on the person's answer: it would land as the answer.
// Its row is looked for as the person the message is for names it: in their own agent pod it is not under its bare id.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentsListingKey } from '../dev-api/agents-listing.mjs';
import { openCapacity } from './capacity-open.mjs';

const server = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../dev-api/server.mjs'), 'utf8');
const slice = (name) => {
  const at = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));

  assert.ok(at > 0, name);

  return server.slice(at, server.indexOf('\n}\n', at) + 2);
};

/** A message for conversation `p-ws-1` of `person`, `doc` the conversations' document; what was typed. */
async function say(person, doc) {
  const typed = [];
  const given = {
    conversationsIn:      async() => [{ id: 'p-ws-1', title: 'Fix' }],
    isDiscussion:         () => false,
    paneAlive:            async() => true,
    conversationDoc:      doc,
    agentsListingKey,
    agentPodNamespaceOf:  (p) => p?.pod || '',
    partsPerson:          () => person,
    failure:              (status, message) => Object.assign(new Error(message), { status }),
    typeIntoPane:         async(id, text) => {
      typed.push(text);

      return 'SENT';
    },
    capacity:             openCapacity,
    ADAPTERS_STRUCTURED:  new Set(),
    PANE_SEND_FAILURE:    {},
  };
  const wsConversation = new Function(...Object.keys(given), `${ slice('listingPodOf') }\n${ slice('conversationRowFor') }\n${ slice('wsConversation') }\nreturn wsConversation;`)(...Object.values(given));
  const answer = await wsConversation('ws', { find: 'any', title: 'Fix', open: 'send', prompt: 'go on' }).catch((e) => e.status || e.message);

  return { typed, answer };
}

const asking = (key) => ({ items: { [key]: { state: 'input' } } });

test('a question open in the person\'s own pod, or in the first one, is not answered by a message', async() => {
  for (const [person, key] of [[{ owner: 'cyd', pod: 'dev-u-cyd' }, 'p-ws-1@cyd'], [{ owner: 'ana' }, 'p-ws-1'], [null, 'p-ws-1']]) {
    assert.deepEqual(await say(person, async() => asking(key)), { typed: [], answer: 409 }, key);
  }
  // One of that id in another pod says nothing about this one.
  assert.deepEqual((await say({ owner: 'cyd', pod: 'dev-u-cyd' }, async() => asking('p-ws-1'))).typed, ['go on']);
});

test('while the conversations cannot be read now, what was last read is believed', async() => {
  const read = async(force) => {
    if (force) {
      throw new Error('503');
    }

    return asking('p-ws-1');
  };

  assert.deepEqual(await say(null, read), { typed: [], answer: 409 });
});
