// Pictures in a note, in the editor as it ships (Tiptap itself, in jsdom): one taken out of the text can be undone, cut
// and pasted, since the server keeps it; and an upload, however long, neither holds back what is typed meanwhile, nor
// moves the caret, nor saves the placeholder only this page can draw.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { flush } from './sfc-mount-rig.mjs';
import { deleted, openEditor as open, uploads } from './notes-editor-rig.mjs';

beforeEach(() => {
  uploads.length = 0;
  deleted.length = 0;
  localStorage.clear();
});

test('a picture taken out and brought back by undo is still on the server', async() => {
  const note = await open('<p>before</p><p><img src="/api/images/p1/thumbnail" alt="Map"></p>');

  note.editor.commands.setTextSelection({ from: 9, to: 10 });
  note.editor.commands.deleteSelection();
  assert.doesNotMatch(await note.text(), /p1/);
  note.editor.commands.undo();
  assert.match(await note.text(), /<img src="\/api\/images\/p1\/thumbnail" alt="Map"/);
  note.page.unmount();
  assert.deepEqual(deleted, []);
});

test('what is typed while a picture uploads is saved without it, and the picture then goes where it was put', async() => {
  const note = await open('<p>one</p>');

  note.editor.commands.setTextSelection(4);
  await note.pick('beach.png');
  assert.match(note.editor.getHTML(), /blob:/, 'drawn at once');
  assert.equal(await note.text(), '<p>one</p>');
  note.editor.commands.insertContent(' two');
  assert.equal(await note.text(), '<p>one two</p>', 'typing goes on being saved');
  const caret = note.editor.state.selection.from;

  uploads[0].resolve({ id: 'p7' });
  await flush(20);
  assert.equal(await note.text(), '<p>one<img src="/api/images/p7/thumbnail" alt="beach"> two</p>');
  assert.equal(note.editor.state.selection.from, caret);
  note.editor.commands.undo();
  assert.doesNotMatch(note.editor.getHTML(), /blob:|p7/, 'undo takes the picture out');
  note.editor.commands.redo();
  assert.match(note.editor.getHTML(), /p7/);
  note.page.unmount();
});

test('two pictures at once each land in their own place, whichever is first', async() => {
  const note = await open('<p>ab</p>');

  note.editor.commands.setTextSelection(2);
  await note.pick('first.png');
  note.editor.commands.setTextSelection(4);
  await note.pick('second.png');
  uploads[1].resolve({ id: 'p2' });
  await flush(20);
  assert.equal(await note.text(), '<p>ab<img src="/api/images/p2/thumbnail" alt="second"></p>');
  uploads[0].resolve({ id: 'p1' });
  await flush(20);
  assert.equal(await note.text(), '<p>a<img src="/api/images/p1/thumbnail" alt="first">b<img src="/api/images/p2/thumbnail" alt="second"></p>');
  note.page.unmount();
});

test('a picture that could not be saved is taken out and said; one whose place is gone is not left on the server', async() => {
  const note = await open('<p>one</p>');

  await note.pick('big.png');
  uploads[0].reject(new Error('HTTP 413'));
  await flush(20);
  assert.equal(note.editor.getHTML(), '<p>one</p>');
  assert.deepEqual(note.page.said(), ['The picture was not saved: HTTP 413']);
  await note.pick('left.png');
  note.page.unmount();
  uploads[1].resolve({ id: 'p9' });
  await flush(20);
  assert.deepEqual(deleted, ['p9']);
});

test('a picture is put after selected text, never over it', async() => {
  const note = await open('<p>keep this</p>');

  note.editor.commands.setTextSelection({ from: 1, to: 5 });
  await note.pick('x.png');
  uploads[0].resolve({ id: 'p1' });
  await flush(20);
  assert.equal(await note.text(), '<p>keep<img src="/api/images/p1/thumbnail" alt="x"> this</p>');
  note.page.unmount();
});
