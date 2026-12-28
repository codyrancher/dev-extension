// Two people who share a browser profile saw each other's drafts, open pages and messages on their way: nothing
// told the page's storage who was signed in. The shell's store says so now, and what an earlier release kept, which
// names nobody, stays the first person's to sign in after it.
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { clearLocalOwner, localOwnerFrom } from '../local-scope.mjs';
import {
  readDraft, readKept, readSending, writeDraft, writeKept, writeSending,
} from '../page-memory.mjs';

function memoryStore() {
  const map = new Map();

  return {
    map, get length() { return map.size; }, key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k),
  };
}

let signedIn = '';
let local = null;

beforeEach(() => {
  local = memoryStore();
  globalThis.window = { localStorage: local, sessionStorage: memoryStore() };
  signedIn = 'local://fake-one';
  localOwnerFrom(() => signedIn);
});
afterEach(() => {
  clearLocalOwner();
  delete globalThis.window;
});

const everything = () => ({ kept: readKept('conversation.fake-ws'), draft: readDraft('agent-1'), sending: readSending('agent-1').map((p) => p.text) });
const NOTHING = { kept: '', draft: '', sending: [] };
const EVERYTHING = { kept: 'agent-1', draft: 'half a thought', sending: ['on its way'] };

function keepAll() {
  writeKept('conversation.fake-ws', 'agent-1');
  writeDraft('agent-1', 'half a thought');
  writeSending('agent-1', [{ key: 'a', text: 'on its way' }]);
}

/** As 0.3.1067 kept it. */
function keptBefore() {
  local.setItem('dev-extension.conversation.fake-ws', 'agent-1');
  local.setItem('mc-chat.drafts', JSON.stringify({ 'agent-1': { text: 'half a thought', at: Date.now() } }));
  local.setItem('mc-chat.pending', JSON.stringify({ 'agent-1': [{ key: 'a', text: 'on its way' }] }));
}

test('another person signed in to the same browser sees and sends nothing of the first, who finds it all again', () => {
  keepAll();
  signedIn = 'local://fake-two';
  assert.deepEqual(everything(), NOTHING);
  signedIn = 'local://fake-one';
  assert.deepEqual(everything(), EVERYTHING);
});

test('before the shell has said who is signed in, it is the last person here', () => {
  keepAll();
  clearLocalOwner();
  assert.deepEqual(everything(), EVERYTHING);
});

test('what an earlier release kept is the first person\'s after it, and nobody else\'s', () => {
  keptBefore();
  assert.deepEqual(everything(), EVERYTHING);
  signedIn = 'local://fake-two';
  assert.deepEqual(everything(), NOTHING);
});

test('what was kept before does not come back once it is changed or gone', () => {
  keptBefore();
  writeKept('conversation.fake-ws', '');
  writeDraft('agent-1', '');
  writeSending('agent-1', []);
  assert.deepEqual(everything(), NOTHING);
});

test('a tab of the release before, still open, loses nothing it keeps meanwhile', () => {
  writeDraft('agent-1', 'older');
  writeDraft('agent-2', 'mine');
  writeSending('agent-1', [{ key: 'b', text: 'second' }]);
  local.setItem('mc-chat.drafts', JSON.stringify({ 'agent-1': { text: 'newer', at: Date.now() + 5 } }));
  local.setItem('mc-chat.pending', JSON.stringify({ 'agent-1': [{ key: 'a', text: 'first' }] }));
  assert.deepEqual([readDraft('agent-1'), readDraft('agent-2')], ['newer', 'mine']);
  assert.deepEqual(readSending('agent-1').map((p) => p.text), ['first', 'second']);
});

test('the page says who is signed in as it starts, asked again at each use', () => {
  const overlay = fs.readFileSync(new URL('../overlay.ts', import.meta.url), 'utf8');
  const starts = overlay.slice(overlay.indexOf('export function registerAgentOverlay('), overlay.indexOf('restoreDrawer();'));

  assert.match(starts, /\n {2}localOwnerFrom\(\(\) => dashboardStore\(\)\?\.getters\?\.\['auth\/principalId'\] \|\| ''\);/);
});
