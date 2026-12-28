/**
 * Ticking a box in a pull request's description.
 *
 * The whole risk is counting: the box somebody pressed is the Nth the renderer drew, and the
 * character to rewrite is the Nth bracket the source has. Everything below is a way those two
 * counts can come apart.
 *
 * `node --test pkg/dev-extension/tests/*.test.mjs`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import fs from 'node:fs';
import { createRequire } from 'node:module';

import { taskPositions, numberTaskBoxes, setTask } from '../pr-body.mjs';

const { marked } = createRequire(import.meta.url)('marked');
const taskDone = (body, n) => taskPositions(body)[n]?.done ?? null;

const BODY = [
  '## Summary',
  '',
  'Fixes #19517',
  '',
  '- [x] Tests written',
  '- [ ] Docs updated',
  '* [X] Screenshot attached',
  '  - [ ] and a sub-item',
  '',
  'Some prose with [ ] a bracket in it, and a [link](https://example.com).',
  '',
  '```sh',
  '- [ ] not a box: this is a shell block',
  '```',
  '',
  '1. [ ] a numbered task',
].join('\n');

test('every task box is found, and nothing else is', () => {
  const boxes = taskPositions(BODY);

  assert.equal(boxes.length, 5, 'four list items, one numbered - not the prose and not the fence');
  assert.deepEqual(boxes.map((b) => b.done), [true, false, true, false, false]);
});

test('a box inside a fenced block is not a box', () => {
  // The renderer draws it as code, so counting it would shift every box after it.
  const fenced = ['- [ ] real', '```', '- [ ] code', '```', '- [ ] also real'].join('\n');

  assert.equal(taskPositions(fenced).length, 2);
  // And toggling the second one reaches the one after the fence, not the one inside it.
  assert.match(setTask(fenced, 1, true), /```\n- \[ \] code\n```\n- \[x\] also real/);
});

test('a longer fence closes only on one at least as long', () => {
  const body = ['````', '```', '- [ ] still inside', '````', '- [ ] out here'].join('\n');

  assert.equal(taskPositions(body).length, 1);
});

test('toggling changes one character and nothing else', () => {
  const after = setTask(BODY, 1, true);

  assert.equal(after.length, BODY.length);
  assert.match(after, /- \[x\] Docs updated/);
  // Everything around it is byte-identical: no reflow, no re-rendered markdown.
  assert.equal(after.replace('- [x] Docs updated', '- [ ] Docs updated'), BODY);
});

test('a ticked box unticks, whatever case it was written in', () => {
  assert.match(setTask(BODY, 2, false), /\* \[ \] Screenshot attached/);
  assert.match(setTask(BODY, 0, false), /- \[ \] Tests written/);
});

test('a box that is not there changes nothing', () => {
  assert.equal(setTask(BODY, 99, true), BODY);
  assert.equal(setTask(BODY, -1, true), BODY);
  assert.equal(setTask('', 0, true), '');
  assert.equal(setTask(undefined, 0, true), '');
});

test('the rendered boxes are numbered in the same order, and live', () => {
  const html = numberTaskBoxes('<ul><li><input checked="" disabled="" type="checkbox"> a</li><li><input disabled="" type="checkbox"> b</li></ul>', '- [x] a\n- [ ] b');

  assert.match(html, /data-task="0"/);
  assert.match(html, /data-task="1"/);
  assert.doesNotMatch(html, /disabled/, 'a box you cannot press is the bug being fixed');
  // The rest of the input is left alone, so `checked` still draws the tick.
  assert.match(html, /checked=""/);
});

test('numbering leaves other inputs and other html alone', () => {
  const html = numberTaskBoxes('<p>text</p><input type="text"><input type="checkbox" disabled>', '- [ ] a');

  assert.match(html, /<input type="text">/);
  assert.equal((html.match(/data-task=/g) || []).length, 1);
});

test('a press is written as a state, so a box ticked elsewhere in between stays ticked', () => {
  // Box 1 is "Docs updated", unticked here; somebody else ticks it before this press is written.
  const elsewhere = setTask(BODY, 1, true);

  assert.equal(taskDone(BODY, 1), false);
  assert.equal(taskDone(elsewhere, 1), true);
  assert.equal(setTask(elsewhere, 1, true), elsewhere);
  assert.equal(taskDone(setTask(BODY, 1, true), 1), true);
  assert.equal(taskDone(setTask(BODY, 0, false), 0), false);
});

test('the renderer\'s boxes are the source\'s, one for one, whatever the author wrote around them', () => {
  for (const body of [
    BODY, '<!--\n- [ ] tick this in a template\'s own words\n-->\n\n- [ ] real', 'x <!-- one line --> y\n- [ ] real', '> - [ ] quoted\n\n- [x] real',
    '- [x](https://a.test) a link\n- [ ] real', '- [ ]\n- [ ] real', '- - [x] nested\n- [ ] real', '- ```\n  - [ ] code\n  ```\n- [x] real', '- [ ] a\r\n- [x] b',
  ]) {
    const drawn = [...marked.parse(body, { gfm: true, breaks: true }).matchAll(/<input[^>]*type="checkbox"[^>]*>/g)].map((m) => /checked/.test(m[0]));

    assert.deepEqual(taskPositions(body).map((b) => b.done), drawn, body);
  }
});

test('boxes that cannot be told apart stay dead, rather than ticking another line on GitHub', () => {
  // Four spaces in a paragraph's list-less text is code to the renderer, and a task here.
  const body = 'text\n\n    - [ ] code\n\n- [ ] real';
  const html = marked.parse(body, { gfm: true });

  assert.equal(numberTaskBoxes(html, body), html);
  assert.match(numberTaskBoxes(marked.parse('- [ ] real', { gfm: true }), '- [ ] real'), /<input type="checkbox" data-task="0">|<input data-task="0"|type="checkbox" data-task="0"/);
});

test('a box added above the pressed one since: the press is refused, not written on the wrong line', () => {
  const shown = '- [ ] Tests\n- [ ] Docs';
  const now = '- [ ] Changelog\n- [ ] Tests\n- [ ] Docs';

  assert.throws(() => setTask(now, 0, true, taskPositions(shown)[0].label), /the description has changed on GitHub/);
  assert.equal(setTask('Intro\n- [ ] Tests\n- [ ] Docs', 0, true, 'Tests'), 'Intro\n- [x] Tests\n- [ ] Docs');
  const rail = fs.readFileSync(new URL('../components/WorkspaceRail.vue', import.meta.url), 'utf8');

  assert.match(rail, /setTask\(await prBodyNow\(item\.repo, item\.pr\), n, want, label\)/, 'the write says which box it meant');
  assert.match(fs.readFileSync(new URL('../components/WorkspacePr.vue', import.meta.url), 'utf8'), /numberTaskBoxes\(renderBody\([^\n]+repo\.value\), body\)/);
});
