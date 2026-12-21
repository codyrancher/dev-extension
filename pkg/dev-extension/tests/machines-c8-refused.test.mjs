// A send agents-api refuses with words of its own (C8, M=2's finding on 0.3.10038): a picture no longer there, one over
// 1 MB, a file that is not a picture. The ack said why, and the bubble said only "not sent", the words going no further
// than the log, because the page kept the ack's code alone and these have none. Its bubble says them now, on any
// structured chat, a code's own words first. And a picture in the message that cannot be drawn says its name, where it
// left a hole ("Look at   please.").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';

import { heldBadge } from '../chat-state.mjs';
import {
  PKG, chatSource, fnOf, makeRig, flush, socketOf, connected, typed,
} from './chat-p1-page-rig.mjs';

const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const BIG = 'big-fake.png is 1500 KB, over the 1 MB a picture can be.';

/** A send that agents-api answers with `refusal`, on a chat of `session`: the message as the page then holds it. */
async function refusedWith(refusal, session = 'm-proj-a-5') {
  const mod = await makeRig({ adapter: 'stream-json', cliName: 'claude', session });

  await connected(mod);
  mod.rig.answer = (msg) => (msg.cmd === 'send_turn' ? refusal : { ok: true });
  await typed(mod, 'Look at /workspace/.images/m-proj-a-5/big-fake.png please.');

  return mod;
}

test('a refused send keeps agents-api\'s words for its bubble, on a machine chat and a pod chat alike', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const session of ['m-proj-a-5', 'conv-fake-1']) {
    const mod = await refusedWith({ ok: false, error: BIG }, session);

    assert.deepEqual(mod.pending.value.map((p) => [!!p.failed, p.refused]), [[true, BIG]], session);
    assert.equal(heldBadge(mod.pending.value[0], 'Claude').word, 'not sent', 'the badge is as before');
    assert.equal(mod.error.value, '', 'the bubble says it, not the red line');
  }
});

test('a code\'s own words come first; the adapter\'s own are said as ER-4, an exit\'s not at all', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const words = async(refusal) => (await refusedWith(refusal)).pending.value[0].refused;
  const mod = await makeRig({ adapter: 'stream-json', cliName: 'claude' });

  assert.equal(await words({ ok: false, code: 'max-turns', error: 'FAKE the CLI\'s words' }), mod.ADAPTER_CODE_WORDS['max-turns']('Claude'));
  assert.equal(await words({ ok: false, error: 'No active adapter session for conversation "m-proj-a-5"' }), mod.adapterTroubleLine('', 'Claude'));
  assert.equal(await words({ ok: false, error: 'Claude stream process error: spawn claude ENOENT' }), '', 'the status row says an exit');
  assert.equal(await words({ ok: false }), '', 'an ack with no words');
  // Signed out on the machine is the machine's line to say (C3); a pod chat's bubble says the CLI's words.
  const SIGNED_OUT = 'Not logged in · Please run /login';

  assert.equal(await words({ ok: false, code: 'signed-out', error: SIGNED_OUT }), '');
  assert.equal((await refusedWith({ ok: false, code: 'signed-out', error: SIGNED_OUT }, 'conv-fake-1')).pending.value[0].refused, SIGNED_OUT);
});

test('Send again takes the words away with the "not sent"', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await refusedWith({ ok: false, error: BIG });

  mod.rig.answer = () => null;
  await mod.resend(mod.pending.value[0]);
  await flush();
  assert.deepEqual(mod.pending.value.map((p) => [!!p.failed, p.refused]), [[false, '']]);
  assert.equal(socketOf(mod).readyState, 1);
});

test('both skins draw the words under the message, in the error tone, before Send again', () => {
  const pane = read('components/ChatPane.vue');
  const turn = read('components/chat/ChatTurn.vue');

  assert.match(pane, /<UiText\n\s+v-if="m\.structured && m\.failed && m\.refused"\n\s+size="sm"\n\s+tone="error"\n\s+data-testid="chat-turn-refused"\n\s+>\n\s+\{\{ m\.refused \}\}\n\s+<\/UiText>\n\s+<!-- Not sent \(BD-4\)[^\n]*-->\n\s+<Row\n\s+v-if="m\.structured && m\.failed"/);
  assert.match(turn, /<UiText v-if="turn\.structured && turn\.failed && turn\.refused" size="sm" tone="error" data-testid="chat-turn-refused">\{\{ turn\.refused \}\}<\/UiText>\n\s+<!-- Not sent \(BD-4\)[^\n]*-->\n\s+<Row v-if="turn\.structured && turn\.failed"/);
});

/** chat.ts's thumbnail functions, run in a DOM: chat.ts imports more than a test can load, so they are taken whole. */
async function thumbs() {
  const chat = read('chat.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'machines-c8-thumb-'));
  const file = path.join(dir, 'thumbs.ts');

  fs.writeFileSync(file, [
    fnOf(chat, 'function escapeHtml('),
    fnOf(chat, 'export function thumbHtml('),
    fnOf(chat, 'export function thumbInto('),
  ].join('\n'));
  try {
    return await import(pathToFileURL(file).href);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('a picture that cannot be drawn says its name: gone, too large, or bytes that do not draw', async() => {
  const { thumbHtml, thumbInto } = await thumbs();
  const dom = new JSDOM('<!doctype html><span id="box"></span>');
  const box = dom.window.document.getElementById('box');
  const PATH = '/workspace/.images/m-proj-a-5/big-fake.png';
  const said = () => [box.textContent.trim(), box.firstElementChild?.getAttribute('title')];

  thumbInto(box, PATH, 'image', 'missing');
  assert.deepEqual(said(), ['✕ big-fake.png', `Not in the workspace: ${ PATH }`]);
  thumbInto(box, PATH, 'image', 'large');
  assert.deepEqual(said(), ['🖼 big-fake.png', `Open ${ PATH }`]);

  thumbInto(box, PATH, 'image', 'data:image/png;base64,AAAA');
  const img = box.querySelector('img');

  assert.equal(img.getAttribute('alt'), 'big-fake.png', 'named before it has drawn, too');
  img.dispatchEvent(new dom.window.Event('error'));
  assert.deepEqual(said(), ['🖼 big-fake.png', `Not a picture this page can draw: ${ PATH }`]);
  assert.equal(box.querySelector('img'), null);

  thumbInto(box, PATH, 'image', 'data:image/png;base64,AAAA');
  box.querySelector('img').dispatchEvent(new dom.window.Event('load'));
  assert.ok(box.querySelector('img'), 'one that draws stays the picture');
  assert.match(thumbHtml('/workspace/.images/x/<b>.png', 'image', 'missing'), /&#10005; &lt;b&gt;\.png</, 'the name is escaped');
  assert.match(thumbHtml(PATH, 'video', ''), /title="Open the recording">&#9654;<\/span>$/, 'a recording is as it was');
});

test('both hosts that draw a log fill their pictures through thumbInto', () => {
  assert.match(read('components/ChatPane.vue'), /\n\s+thumbInto\(el, path, kind, kind === 'video' \? '' : await this\.thumbFor\(path\)\);\n/);
  assert.match(read('components/chat/ChatTurns.vue'), /\n\s+thumbInto\(box, path, kind, kind === 'video' \? '' : await props\.thumb\(path\)\.catch\(\(\) => 'missing'\)\);\n/);
  for (const file of ['components/ChatPane.vue', 'components/chat/ChatTurns.vue']) {
    assert.doesNotMatch(read(file), /innerHTML = thumbHtml\(/, `${ file } fills none by hand`);
  }
});
