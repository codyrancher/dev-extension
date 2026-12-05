// Copying from the chat (the person, 2026-12-03: "an easy method to select/copy entire comments and or entire quotes or
// code blocks"): a whole message copies the markdown it was written in, a code block its code without fences, a quote
// its text without `>` markers, and a refused clipboard selects the content instead (ui/copy.mjs, UiCopyButton,
// UiRichText's `copyable`, chat.ts's `data-copy`).
//
// The markdown is chat.ts's own renderMarkdown, with highlight.js's own highlighting, then chat-links.mjs's linkPaths,
// into jsdom, as the chat draws it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  blockCopyText, copyKeys, copyOrSelect, copyStatus, decorateCopyBlocks, selectContents,
} from '../ui/copy.mjs';
import { linkPaths } from '../chat-links.mjs';
import { parseClaudeTranscript } from '../chat-transcript.mjs';

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');
const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

/** chat.ts's markdown, cut out with the real highlighter beside it (chat.ts itself imports more than node can load). */
async function markdown() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-copy-'));
  const chat = read('chat.ts');
  const hl = read('highlight.ts').replace("from 'highlight.js/lib/common';", `from '${ pathToFileURL(require.resolve('highlight.js/lib/common')).href }';`);

  fs.writeFileSync(path.join(dir, 'highlight.ts'), hl);
  fs.writeFileSync(path.join(dir, 'md.ts'), [
    "import { highlight } from './highlight.ts';",
    chat.slice(chat.indexOf('function escapeHtml('), chat.indexOf('// ── What the pane is asking')),
  ].join('\n'));

  return import(pathToFileURL(path.join(dir, 'md.ts')).href);
}

const { renderMarkdown } = await markdown();

/** A message drawn as the chat draws it, with its copy corners on; answers the root and what each corner copies. */
function drawn(source) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>');
  const root = dom.window.document.getElementById('root');
  const corners = [];

  root.innerHTML = linkPaths(renderMarkdown(source));
  decorateCopyBlocks(root, (slot, block) => corners.push({ slot, ...block }));

  return { dom, root, corners };
}

const CODE = [
  '#!/bin/bash',
  '\tif [ "$A" -lt 3 ] && echo \'<b>&amp;</b>\'; then',
  '',
  '    kubectl -n dev-system get cm dev-my-work -o jsonpath=\'{.data.layout\\.yaml}\'   ',
  'see [the shot](file:///workspace/artifacts/shot.png) and /workspace/artifacts/before.png',
  'fi',
].join('\n');

test('a code block copies its exact contents: no fences, no language, every character as written', () => {
  const { corners, root } = drawn(`Run this:\n\n\`\`\`bash\n${ CODE }\n\`\`\`\n\nThen this:\n\n\`\`\`\nplain\n\`\`\``);

  assert.deepEqual(corners.map((c) => c.kind), ['code', 'code']);
  assert.equal(corners[0].label, 'Copy code');
  assert.equal(corners[0].text(), CODE);
  assert.equal(corners[1].text(), 'plain');
  assert.doesNotMatch(corners[0].text(), /```|^bash/);
  // The drawn block is what it was, links and highlighting in it, moved into a positioned box behind its control.
  const box = root.querySelector('[data-copy-block="code"]');

  assert.equal(box.className, 'ui-copy-block');
  assert.equal(box.firstElementChild, corners[0].slot);
  assert.equal(box.children[1].tagName, 'PRE');
  assert.ok(box.querySelector('code.hljs.lang-bash span'), 'still highlighted');
  assert.ok(box.querySelector('a.mc-chat__path[data-path="/workspace/artifacts/before.png"]'), 'still linked');
  assert.equal(corners[0].select(), box.children[1]);
});

test('a quote copies its text without the > markers, markdown and nesting kept as written', () => {
  const quote = ['**Note:** the first line,', 'a second one with `code`', '', '> said before', 'and the last.'];
  const { corners } = drawn(`Before.\n\n${ quote.map((l) => `> ${ l }`.trimEnd()).join('\n') }\n\nAfter.`);

  // One control for the outer quote; the quote inside it is part of what it copies.
  assert.deepEqual(corners.map((c) => [c.kind, c.label]), [['quote', 'Copy quote']]);
  assert.equal(corners[0].text(), quote.join('\n'));
  assert.doesNotMatch(corners[0].text(), /^>/);
});

test('a code block inside a quote has a control of its own, and drawing twice adds none', () => {
  const { root, corners } = drawn('> Look:\n> ```js\n> const a = [1](file:///x);\n> ```\n> done');

  assert.deepEqual(corners.map((c) => c.kind), ['quote', 'code']);
  assert.equal(corners[1].text(), 'const a = [1](file:///x);');
  assert.equal(corners[0].text(), 'Look:\n```js\nconst a = [1](file:///x);\n```\ndone');
  assert.deepEqual(decorateCopyBlocks(root, () => assert.fail('mounted twice')), []);
});

test('a block whose markup carries no source copies its text as drawn', () => {
  const dom = new JSDOM('<!doctype html><div id="r"><pre><code>a\n  b</code></pre><blockquote><p>x</p></blockquote></div>');
  const root = dom.window.document.getElementById('r');

  assert.equal(blockCopyText(root.querySelector('pre')), 'a\n  b');
  assert.equal(blockCopyText(root.querySelector('blockquote')), 'x');
});

test('a whole message copies the markdown it was written in, not the drawn HTML', async() => {
  const source = `Here is the plan.\n\n> **Quoted** from the issue\n\n\`\`\`ts\nconst x = 1;\n\`\`\`\n\n- [a link](https://example.com)\n- /workspace/artifacts/a.png`;
  const line = JSON.stringify({
    type: 'assistant', uuid: 'u1', timestamp: '2026-12-03T00:00:00Z', message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: source }] },
  });
  const [message] = parseClaudeTranscript([line]).filter((m) => m.role === 'assistant');
  const written = [];

  assert.equal(message.text, source);
  assert.equal(await copyOrSelect(message.text, { clipboard: { writeText: async(t) => written.push(t) } }), 'copied');
  assert.deepEqual(written, [source]);

  // Both renderings hand the turn's own text to "Copy message", on the user's and the agent's turns.
  const pane = read('components/ChatPane.vue');
  const turn = read('components/chat/ChatTurn.vue');

  assert.match(pane, /<UiCopyButton\n\s+:text="m\.text"\n\s+label="Copy message"\n\s+selects="\[data-copy-body\]"\n\s+reveal/);
  assert.match(pane, /v-if="\(m\.role === 'assistant' \|\| m\.role === 'user'\) && m\.text && m\.text\.trim\(\)"/);
  assert.equal((turn.match(/<UiCopyButton :text="turn\.text" label="Copy message" selects="\[data-copy-body\]" reveal/g) || []).length, 2);
  // What a refusal selects is the turn's body, inside the turn that scopes it.
  assert.equal((pane.match(/data-copy-body\n/g) || []).length, 2);
  assert.match(pane, /data-copy-scope\n\s+>/);
  assert.match(turn, /data-copy-scope\n\s+>/);
  // The agent's code and quotes get their corners; the CLI's own notes do not.
  assert.match(pane, /:copyable="m\.role !== 'note'"/);
  assert.match(turn, /:copyable="turn\.role === 'assistant'"/);
});

test('a refused clipboard selects the content, with the focus on the control so the copy key copies it', async() => {
  const dom = new JSDOM('<!doctype html><textarea id="composer"></textarea><pre id="code">echo hi\necho there</pre><button id="copy">c</button>');
  const doc = dom.window.document;
  const pre = doc.getElementById('code');
  const button = doc.getElementById('copy');

  doc.getElementById('composer').focus();
  const denied = { writeText: async() => { throw new dom.window.DOMException('Write permission denied.', 'NotAllowedError'); } };

  assert.equal(await copyOrSelect('echo hi\necho there', { select: pre, focus: button, clipboard: denied }), 'selected');
  assert.equal(doc.getSelection().toString(), 'echo hi\necho there');
  assert.equal(doc.activeElement, button);

  // A page not served over https has no clipboard at all: the same.
  doc.getSelection().removeAllRanges();
  assert.equal(await copyOrSelect('x', { select: pre, clipboard: undefined }), 'selected');
  assert.equal(doc.getSelection().toString(), 'echo hi\necho there');
  assert.equal(await copyOrSelect('x', { clipboard: undefined }), 'failed');
  assert.equal(selectContents(null), false);

  // Copied, the focus stays where it was: in the composer.
  doc.getElementById('composer').focus();
  assert.equal(await copyOrSelect('x', { select: pre, focus: button, clipboard: { writeText: async() => {} } }), 'copied');
  assert.equal(doc.activeElement.id, 'composer');
});

test('what the control says, politely, and how a press keeps the focus where it was', () => {
  assert.equal(copyStatus('copied'), 'Copied');
  assert.equal(copyStatus('selected', 'Win32'), 'Selected: press Ctrl+C to copy');
  assert.equal(copyStatus('selected', 'MacIntel'), 'Selected: press ⌘C to copy');
  assert.equal(copyStatus('selected', 'iPhone', true), 'Selected: long-press it to copy');
  assert.equal(copyStatus(''), '');
  assert.equal(copyKeys('iPhone'), '⌘C');

  const button = read('ui/base/UiCopyButton.vue');

  assert.match(button, /class="ui-copy-btn__said"\n\s+role="status"/);
  assert.match(button, /:aria-label="label"\n\s+@mousedown\.prevent\n\s+@click\.stop="copy"/);
  assert.match(button, /copyOrSelect\(String\(text \?\? ''\), \{ select: this\.target\(\), focus: this\.\$refs\.button \}\)/);
  // Hidden until hovered only where there is hover, and never on a phone-wide screen.
  assert.match(button, /@media \(hover: hover\) and \(min-width: 761px\) \{\n\s+\.ui-copy-btn--reveal \{\n\s+opacity:\s+0;/);
  // One copy logic: UiCopyText goes through it too.
  assert.match(read('ui/base/UiCopyText.vue'), /await copyOrSelect\(this\.text, \{ select: this\.\$refs\.text \}\)/);
  // Tool output copies the whole result, not the cut that is shown.
  assert.match(read('components/chat/ChatToolRow.vue'), /:copy="call\.result" copy-label="Copy output"/);
  assert.equal((read('components/ChatPane.vue').match(/:copy="t\.result"\n\s+copy-label="Copy output"/g) || []).length, 2);
});
