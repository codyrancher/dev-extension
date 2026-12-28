// A page that stops reading without closing (a laptop asleep) is let go once enough waits for it: each frame since was
// kept in memory for it, for as long as its connection looked open.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';

const server = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../dev-api/server.mjs'), 'utf8');

/** One of server.mjs's two transports over a connection that keeps `waiting` bytes; `client` is what it subscribed. */
async function open(name, waiting) {
  const at = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = { destroyed: false, wrote: [] };
  const connection = Object.assign(new EventEmitter(), {
    writableLength: waiting, writeHead() {}, setNoDelay() {}, write: (text) => end.wrote.push(text), end() {}, destroy: () => {
      end.destroyed = true;
    },
  });
  const joined = [];
  const left = [];
  const serve = new Function('acceptWebSocket', 'hubOwnerOf', 'joinGuarded', 'leave', 'encodeFrame', 'OP_TEXT', 'OP_PONG', 'PING_MS', 'MAX_TOPICS', 'HUB_BEHIND_BYTES',
    `${ server.slice(at, server.indexOf('\n}\n', at) + 2) } return ${ name };`)(
    () => true, async() => 'owner', (client, topic) => {
      joined.push(topic);
      client.topics.add(topic);
      client.send('{"t":"/live"}');
    }, (client, topic) => {
      left.push(topic);
      client.topics.delete(topic);
    }, (op, text) => text, 1, 10, 25_000, 64, 1000);
  const req = new EventEmitter();

  if (name === 'serveEvents') {
    await serve(req, connection, null);
  } else {
    serve(req, connection, new URL('http://dev-api/events/stream?sub=/live&sub=/vpn'));
    await new Promise((resolve) => setImmediate(resolve));
  }

  const { destroyed, wrote } = { ...end };

  // Ends the beat's timer whichever way it went.
  connection.emit('error', new Error('gone'));

  return { destroyed, wrote: wrote.length, joined, left };
}

for (const name of ['serveEventStream', 'serveEvents']) {
  test(`${ name }: a page too far behind is let go, and one that reads is not`, async() => {
    const behind = await open(name, 1001);

    assert.equal(behind.destroyed, true);
    assert.deepEqual(behind.left, behind.joined, 'and nothing is read for it any more');
    const reads = await open(name, 1000);

    assert.equal(reads.destroyed, false);
    assert.ok(reads.wrote >= 1);
  });
}

test('join: a page let go by its first frame leaves the watch, which then stops being read', () => {
  const at = (name) => server.slice(server.indexOf(`\nfunction ${ name }(`), server.indexOf('\n}\n', server.indexOf(`\nfunction ${ name }(`)) + 2);
  const watch = {
    path: '/live', key: '/live', subs: new Set(), text: '{}', rev: 1, timer: null, linger: null,
  };
  const read = [];
  const { join, leave } = new Function('watches', 'watchableEvery', 'hubKey', 'pump', 'scheduleWatch', 'hubReadIn', 'watchDelay', 'HUB_LINGER_MS', 'setTimeout',
    `${ at('join') }\n${ at('leave') }\nreturn { join, leave };`)(
    new Map([['/live', watch]]), () => 1000, (client, topic) => topic, () => read.push('pump'), () => read.push('scheduled'), () => 0, () => 0, 1, () => 'lingering');
  const client = {
    topics: new Set(), alive: true, send() {
      client.alive = false;
      [...client.topics].forEach((key) => leave(client, key));
    },
  };

  join(client, '/live');
  assert.equal(watch.subs.size, 0);
  assert.equal(watch.linger, 'lingering', 'and it goes when nobody comes back');
  assert.deepEqual(read, []);
});
