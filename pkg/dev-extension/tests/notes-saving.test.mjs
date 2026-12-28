// A note's writing is never lost (strata/note-saving.mjs, through the note page as it ships): offline, a tab closed
// right after typing, an undo typed while a save is out, two places writing one note, and a new note whose first save
// failed. Each is typed into the page and read back from the server it saves to.
import { test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { flush } from './sfc-mount-rig.mjs';
import {
  noteServer, pageStores, openNote, look,
} from './notes-rig.mjs';
import { NOTE_KEPT_STALE_MS, NOTE_RETRY_MS, NOTE_SAVE_WAIT_MS } from '../strata/note-saving.mjs';

const OFFLINE = new TypeError('Failed to fetch');
const NOTE = { id: 'n1', title: 'Plan', content: '<p>one</p>' };
let pages = [];

async function open(server, id = 'n1', options = {}) {
  const stores = options.stores || pageStores(server, options);
  const page = await openNote(stores, server, id, options);

  pages.push(page);

  return Object.assign(page, { stores });
}

/** Time goes by, and what it sets off is answered. */
async function pass(ms) {
  mock.timers.tick(ms);
  await flush(40);
}

/** The tab is closed: nothing in it runs again, whatever it had started. */
function kill(page, server) {
  pages = pages.filter((p) => p !== page);
  mock.timers.reset();
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  server.down = null;
}

beforeEach(() => {
  localStorage.clear();
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2026-12-27T10:00:00Z') });
});
afterEach(async() => {
  pages.forEach((page) => page.unmount());
  pages = [];
  await flush(20);
  mock.timers.reset();
});

test('typing is saved once it stops, and the copy in the browser goes with the save', async() => {
  const server = noteServer([NOTE]);
  const page = await open(server);

  await page.type('content', '<p>one t</p>');
  await pass(NOTE_SAVE_WAIT_MS - 1);
  await page.type('content', '<p>one two</p>');
  assert.equal(localStorage.length, 1, 'kept here from the first letter');
  await pass(NOTE_SAVE_WAIT_MS);
  assert.deepEqual(server.calls, [['update', 'n1', 'Plan']]);
  assert.equal(server.notes.get('n1').content, '<p>one two</p>');
  assert.equal(localStorage.length, 0);
  await pass(60_000);
  assert.equal(server.calls.length, 1, 'nothing more to say');
});

test('a save that fails is tried again until it lands, the page saying so meanwhile', async() => {
  const server = noteServer([NOTE]);
  const page = await open(server);

  server.down = OFFLINE;
  await page.type('content', '<p>on the train</p>');
  await pass(NOTE_SAVE_WAIT_MS);
  assert.deepEqual(page.said(), ['Your last changes aren\'t saved yet, and are sent again until they are. Workbench is not answering just now.']);
  await pass(NOTE_RETRY_MS[0]);
  assert.equal(page.said().length, 1);
  server.down = null;
  await pass(NOTE_RETRY_MS[1]);
  assert.equal(server.notes.get('n1').content, '<p>on the train</p>');
  assert.deepEqual(page.said(), []);
});

test('an update of Workbench is not explained in its own words, and what was typed before it lands with nothing more typed; a refusal is', async() => {
  const server = noteServer([NOTE]);
  const page = await open(server);
  const line = (why) => [`Your last changes aren't saved yet, and are sent again until they are. ${ why }`];

  server.down = Object.assign(new Error('No process holds the lease just now.'), { status: 503 });
  await page.type('content', '<p>the last word</p>');
  await pass(NOTE_SAVE_WAIT_MS);
  assert.deepEqual(page.said(), line('Workbench is not answering just now.'));
  server.down = Object.assign(new Error('That note is too long.'), { status: 413 });
  await pass(NOTE_RETRY_MS[0]);
  assert.deepEqual(page.said(), line('That note is too long.'));
  server.down = null;
  await pass(NOTE_RETRY_MS[1]);
  assert.equal(server.notes.get('n1').content, '<p>the last word</p>');
  assert.deepEqual(page.said(), []);
});

test('back online, or back at the tab, it is sent at once', async() => {
  const server = noteServer([NOTE]);
  const page = await open(server);

  server.down = OFFLINE;
  await page.type('content', '<p>two</p>');
  await pass(NOTE_SAVE_WAIT_MS);
  server.down = null;
  window.dispatchEvent(new window.Event('online'));
  await flush(20);
  assert.equal(server.notes.get('n1').content, '<p>two</p>');
});

test('leaving the page right after typing saves it, and goes on trying after a failure', async() => {
  const server = noteServer([NOTE]);
  const page = await open(server);

  server.down = OFFLINE;
  await page.type('content', '<p>left</p>');
  page.unmount();
  pages = [];
  await flush(20);
  server.down = null;
  await pass(NOTE_RETRY_MS[0]);
  assert.equal(server.notes.get('n1').content, '<p>left</p>');
});

test('a tab put away is saved without waiting for the typing to stop', async() => {
  const server = noteServer([NOTE]);
  const page = await open(server);

  await page.type('content', '<p>last words</p>');
  await look('hidden');
  assert.equal(server.notes.get('n1').content, '<p>last words</p>');
  await look('visible');
});

test('a tab closed with a change not saved: the note opens with it and saves it, and so does the list a while later', async() => {
  const server = noteServer([NOTE, { ...NOTE, id: 'n2' }]);
  const first = await open(server);

  server.down = OFFLINE;
  await first.type('content', '<p>typed, then gone</p>');
  kill(first, server);

  const again = await open(server);

  assert.equal(again.editor().content, '<p>typed, then gone</p>');
  assert.equal(server.notes.get('n1').content, '<p>typed, then gone</p>');

  const second = await open(server, 'n2');

  server.down = OFFLINE;
  await second.type('title', 'Second');
  kill(second, server);
  // A page that is still up saves its own; only one left for a while is taken over.
  await pageStores(server).loadStrata(true);
  assert.equal(server.notes.get('n2').title, 'Plan');
  await pass(NOTE_KEPT_STALE_MS);
  const later = pageStores(server);

  await later.loadStrata(true);
  assert.equal(server.notes.get('n2').title, 'Second');
  assert.equal(later.useNotesStore().getNoteById('n2').title, 'Second', 'the list read after it has it');
  assert.equal(localStorage.length, 0);
});

test('one person\'s unsaved note is not sent, or shown, for another who signs in to the same browser', async() => {
  const server = noteServer([NOTE]);
  const mine = await open(server);

  server.down = OFFLINE;
  await mine.type('content', '<p>mine</p>');
  kill(mine, server);
  await pass(NOTE_KEPT_STALE_MS);
  const theirs = noteServer([]);

  await pageStores(theirs, { owner: 'u-two' }).loadStrata(true);
  assert.deepEqual(theirs.calls, []);
  assert.equal(localStorage.length, 1, 'it waits for its writer');
  // Not known who is signed in: nothing is kept where the next person would find it.
  localStorage.clear();
  const unknown = await open(server, 'n1', { owner: '', known: false });

  await unknown.type('content', '<p>whose</p>');
  assert.equal(localStorage.length, 0);
});

test('an undo typed while the save of what it undoes is out is saved too', async() => {
  const server = noteServer([NOTE]);
  const page = await open(server);
  const go = server.hold();

  await page.type('content', '<p>one, no</p>');
  await pass(NOTE_SAVE_WAIT_MS);
  await page.type('content', '<p>one</p>');
  await pass(NOTE_SAVE_WAIT_MS);
  go();
  await flush(40);
  assert.equal(server.notes.get('n1').content, '<p>one</p>');
});

test('a slow save never lands over a newer one', async() => {
  const server = noteServer([NOTE]);
  const page = await open(server);
  const go = server.hold();

  await page.type('title', 'First');
  await pass(NOTE_SAVE_WAIT_MS);
  await page.type('title', 'Second');
  await pass(NOTE_SAVE_WAIT_MS);
  assert.deepEqual(server.calls, [['update', 'n1', 'First']], 'the second waits its turn');
  go();
  await flush(40);
  assert.deepEqual(server.calls, [['update', 'n1', 'First'], ['update', 'n1', 'Second']]);
  assert.equal(server.notes.size, 1, 'its own earlier text is not taken for somebody else\'s');
});

test('a note changed elsewhere while it is typed in here: both are kept, and the page says where the other is', async() => {
  const server = noteServer([NOTE]);
  const page = await open(server);

  server.put('n1', { content: '<p>from the phone</p>' });
  await page.type('content', '<p>from the desk</p>');
  await pass(NOTE_SAVE_WAIT_MS);
  const [, other] = [...server.notes.values()];

  assert.equal(server.notes.get('n1').content, '<p>from the desk</p>');
  assert.deepEqual([other.title, other.content], ['Plan (other version)', '<p>from the phone</p>']);
  assert.match(page.said()[0], /^This note was also changed somewhere else\. That version is kept as "Plan \(other version\)"\./);
  await page.press('strata-open-other');
  assert.equal(page.pushed.at(-1).params.id, other.id);
  await page.type('content', '<p>from the desk, more</p>');
  await pass(NOTE_SAVE_WAIT_MS);
  assert.equal(server.notes.size, 2, 'once');
});

test('a save whose answer was lost is not taken for somebody else\'s writing', async() => {
  const server = noteServer([NOTE]);
  const page = await open(server);
  const { updateNote } = server.api;

  server.api.updateNote = async(...args) => {
    await updateNote(...args);
    server.api.updateNote = updateNote;
    throw OFFLINE;
  };
  await page.type('content', '<p>two</p>');
  await pass(NOTE_SAVE_WAIT_MS);
  await page.type('content', '<p>two three</p>');
  await pass(NOTE_RETRY_MS[0]);
  assert.equal(server.notes.get('n1').content, '<p>two three</p>');
  assert.equal(server.notes.size, 1);
});

test('back at a tab with nothing waiting, what was written elsewhere is drawn', async() => {
  const server = noteServer([NOTE]);
  const page = await open(server);

  server.put('n1', { content: '<p>by an agent</p>', label_ids: ['l1'] });
  await look('visible');
  assert.equal(page.editor().content, '<p>by an agent</p>');
  assert.deepEqual(page.editor()['note-label-ids'], ['l1']);
  await pass(NOTE_SAVE_WAIT_MS);
  assert.deepEqual(server.calls, [], 'reading it is not a change to save');
});

test('a new note whose first save fails is still made, once', async() => {
  const server = noteServer([]);
  const page = await open(server, 'n9', { query: { new: '1' } });

  server.down = OFFLINE;
  await page.type('title', 'Idea');
  await pass(NOTE_SAVE_WAIT_MS);
  await page.type('content', '<p>more</p>');
  server.down = null;
  await pass(NOTE_RETRY_MS[0]);
  assert.deepEqual([server.notes.get('n9').title, server.notes.get('n9').content], ['Idea', '<p>more</p>']);
  assert.deepEqual(page.stores.useNotesStore().notes.map((n) => n.id), ['n9'], 'listed once');
  assert.deepEqual(page.pushed.map((to) => [to.query, to.replace]), [[{}, true]]);
});

test('deleting right after typing keeps what was typed for Undo, and Undo brings the note back once', async() => {
  const server = noteServer([NOTE]);
  const page = await open(server);

  await page.type('content', '<p>one and the last line</p>');
  page.editor().onDelete();
  await flush(40);
  assert.deepEqual([server.notes.get('n1').deleted, server.notes.get('n1').content], [1, '<p>one and the last line</p>']);
  const store = page.stores.useNotesStore();

  assert.deepEqual([store.lastDeletedNoteId, store.notes.length], ['n1', 0]);
  await store.restoreNote('n1');
  assert.equal(server.notes.get('n1').deleted, 0);
  assert.equal(store.notes.length, 1);
});

test('deleting a new note that could not be made does not bring it back later', async() => {
  const server = noteServer([]);
  const page = await open(server, 'n9', { query: { new: '1' } });

  server.down = OFFLINE;
  await page.type('title', 'Never mind');
  page.editor().onDelete();
  await flush(40);
  page.unmount();
  pages = [];
  server.down = null;
  await pass(NOTE_KEPT_STALE_MS);
  assert.equal(server.notes.size, 0);
  assert.equal(localStorage.length, 0);
});

test('"Restore it" on a note deleted elsewhere restores it on the server', async() => {
  const server = noteServer([NOTE]);
  const stores = pageStores(server);

  // Listed here before it was deleted somewhere else.
  await stores.loadStrata(true);
  server.put('n1', { deleted: 1 });
  const page = await open(server, 'n1', { stores });

  assert.match(page.said()[0], /^This note is deleted\./);
  assert.deepEqual(stores.useNotesStore().notes, [], 'and it leaves the list');
  await page.press('strata-restore');
  assert.equal(server.notes.get('n1').deleted, 0);
  assert.deepEqual(page.said(), []);
});

test('a slow search never lands over a newer one, or over the list once the filters are cleared', async() => {
  const server = noteServer([NOTE, { ...NOTE, id: 'n2', title: 'Shopping' }]);
  const { search } = server.api;
  let answer;
  const store = pageStores(server).useNotesStore();

  await store.fetchNotes();
  server.api.search = (q) => (q === 'Pl' ? new Promise((resolve) => {
    answer = () => resolve(search(q));
  }) : search(q));
  store.searchQuery = 'Pl';
  const slow = store.search();

  await flush();
  store.searchQuery = 'Shop';
  await store.search();
  answer();
  await slow;
  assert.deepEqual(store.notes.map((n) => n.title), ['Shopping']);

  store.searchQuery = 'Pl';
  const slower = store.search();

  await flush();
  store.clearFilters();
  await flush(20);
  answer();
  await slower;
  assert.equal(store.notes.length, 2);
});

test('a note made from the search box is listed once', async() => {
  const server = noteServer([NOTE]);
  const store = pageStores(server).useNotesStore();

  await store.fetchNotes();
  await store.createNote({ id: 'n3', title: 'New' });
  assert.deepEqual(store.notes.map((n) => n.id), ['n3', 'n1']);
});
