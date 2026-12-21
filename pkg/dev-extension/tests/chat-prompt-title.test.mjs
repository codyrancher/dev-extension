// A structured chat is named by its first message (`<id>/.prompt-title`), since claude in stream-json writes no
// ai-title and a machine's agy names its conversations on the machine: tabs read "1", "2" (C's finding on M=2). Only the
// first message with words names it, cut at a word to 60 characters; a rename and the CLI's own title come first
// (readIdentity: tests/chat-p1-idle-seed.test.mjs for a pod chat, tests/machines-a3-chat.test.mjs for a machine's).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ProviderAdapter, ProviderAdapterManager } from '../seed/agent/provider-adapter.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class FakeAdapter extends ProviderAdapter {
  async startSession() {
    this.started = true;
    this.closed = false;
    this.paused = false;
    this._exited = false;
    this.updateState({ phase: 'idle', sessionId: 'FAKE-cli-1' });
  }

  async sendTurn(text, attachments, { handed } = {}) {
    handed?.({ accepted: true, turnId: `FAKE-${ text.length }` });

    return { stopReason: 'end_turn' };
  }
}

async function rig(t, id = 'FAKE-chat-1') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prompt-title-'));
  const manager = new ProviderAdapterManager({ sessionsDir: dir });

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  manager.register('stream-json', (opts) => new FakeAdapter(opts));
  fs.mkdirSync(path.join(dir, id));
  await manager.attach(id, { adapter: 'stream-json' });

  return { manager, file: path.join(dir, id, '.prompt-title') };
}

const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);

test('the first message with words names the chat, cut at a word to 60 characters, and the next does not rename it', async(t) => {
  const { manager, file } = await rig(t);

  await manager.submitTurn('FAKE-chat-1', ' \n\t ');
  await sleep(50);
  assert.equal(read(file), null, 'whitespace names nothing');
  await manager.submitTurn('FAKE-chat-1', 'Find out why the build on the release branch\nfails when the cache is cold, and fix it');
  await sleep(50);
  assert.equal(read(file), 'Find out why the build on the release branch fails when the…');
  await manager.sendTurn('FAKE-chat-1', 'A second message');
  await sleep(50);
  assert.equal(read(file), 'Find out why the build on the release branch fails when the…', 'the first stays');
  // Mutations: whitespace written; no cut, or a cut mid-word; the file overwritten by the next message.
});

test('a short first message is its title as it is, and one sent by sendTurn names it too', async(t) => {
  const { manager, file } = await rig(t);

  await manager.sendTurn('FAKE-chat-1', '  Fix   the login page  ');
  await sleep(50);
  assert.equal(read(file), 'Fix the login page');
  // Mutation: sendTurn without the title - nothing written.
});

test('a 60-character word with no space in it is cut at 60, not dropped', async(t) => {
  const { manager, file } = await rig(t);

  await manager.submitTurn('FAKE-chat-1', 'x'.repeat(80));
  await sleep(50);
  assert.equal(read(file), `${ 'x'.repeat(60) }…`);
});

test('a chat with a message before this one is not named by it: a chat read back from its history keeps its name', async(t) => {
  const { manager, file } = await rig(t);

  // What a restart reads back of a chat from before titles (C9): its first message is in its transcript, perhaps
  // further back than the 200 turns read, so this is not it.
  manager.get('FAKE-chat-1').state.turns = [{ role: 'user', text: 'An earlier message' }, { role: 'assistant', text: 'An answer' }];
  await manager.sendTurn('FAKE-chat-1', 'Run these twelve commands');
  await manager.submitTurn('FAKE-chat-1', 'And these');
  await sleep(50);
  assert.equal(read(file), null);
  // Mutation: _titled without the earlier-message check - the file names it "Run these twelve commands".
});

test('the manager is told once the name is written, so what lists the tabs reads it again (state-api.mjs, titled)', async(t) => {
  const { manager, file } = await rig(t);
  const told = [];

  manager.titled = () => told.push(read(file));
  await manager.submitTurn('FAKE-chat-1', 'Name the tab');
  await sleep(50);
  assert.deepEqual(told, ['Name the tab'], 'after the write, not before it');
  // Mutation: not told - nothing; told before the write's callback - null.
});
