// One note in several places at once (strata/note-saving.mjs through the note page as it ships): two tabs, one closed
// before its words were saved; two devices; a deletion or a restore elsewhere. Whatever was typed is on the server
// afterwards, in the note or in another the page names.
import { test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { flush, read } from './sfc-mount-rig.mjs';
import {
  noteServer, pageStores, openNote, look,
} from './notes-rig.mjs';
import { NOTE_KEPT_MAX, NOTE_KEPT_STALE_MS, NOTE_RETRY_MS, NOTE_SAVE_WAIT_MS } from '../strata/note-saving.mjs';

const NOTE = { id: 'n1', title: 'Plan', content: '<p>one</p>' };
const OFFLINE = new TypeError('Failed to fetch');
let tabs = [];

/** What `work` listens to on the window and the document, as `[target, type, listener]`. */
async function heardBy(work) {
  const heard = [];

  for (const target of [window, document]) {
    target.addEventListener = (type, fn) => {
      heard.push([target, type, fn]);
      Object.getPrototypeOf(target).addEventListener.call(target, type, fn);
    };
  }
  await work();
  delete window.addEventListener;
  delete document.addEventListener;

  return heard;
}

/**
 * A browser tab with the note open. `close()` tells it so, and then nothing reaches it any more and nothing it asks is
 * answered; `crash()` is that without a word.
 */
async function tab(server, id = 'n1', options = {}) {
  let up = true;
  let page;
  const api = Object.fromEntries(Object.entries(server.api).map(([name]) => [name, async(...args) => {
    const got = up ? await server.api[name](...args).then((value) => ({ value }), (error) => ({ error })) : null;

    // The answer a tab was closed before is nobody's.
    await (up ? null : new Promise(() => {}));
    if (got.error) {
      throw got.error;
    }

    return got.value;
  }]));
  const stores = pageStores({ api }, options);
  const heard = await heardBy(async() => {
    page = await openNote(stores, { api }, id, options);
  });
  const crash = () => {
    up = false;
    heard.forEach(([target, type, fn]) => target.removeEventListener(type, fn));
  };

  tabs.push(page);

  return Object.assign(page, {
    stores,
    crash,
    close() {
      heard.filter(([, type]) => type === 'pagehide').forEach(([,, fn]) => fn());
      crash();
    },
  });
}

async function pass(ms) {
  mock.timers.tick(ms);
  await flush(40);
}

/** Every note on the server that is not deleted, as `[title, content]`. */
const all = (server) => [...server.notes.values()].filter((n) => !n.deleted).map((n) => [n.title, n.content]);
const ELSEWHERE = /^This note was also changed somewhere else\. That version is kept as "Plan \(other version\)"\./;

beforeEach(() => {
  localStorage.clear();
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2026-12-27T10:00:00Z') });
});
afterEach(async() => {
  tabs.forEach((page) => page.unmount());
  tabs = [];
  await flush(20);
  mock.timers.reset();
});

test('typed in one tab and closed at once: the other tab goes on from those words when it is looked at', async() => {
  const server = noteServer([NOTE]);
  const first = await tab(server);
  const second = await tab(server);

  await second.type('content', '<p>one and more</p>');
  second.close();
  await look('visible');
  assert.equal(first.editor().content, '<p>one and more</p>');
  await first.type('content', '<p>one and more, and the rest</p>');
  await pass(NOTE_SAVE_WAIT_MS);
  assert.deepEqual(all(server), [['Plan', '<p>one and more, and the rest</p>']]);
  assert.equal(localStorage.length, 0);
});

test('typed in both before the first tab looked: both are on the server, and the page says where the other is', async() => {
  for (const gone of ['close', 'crash']) {
    localStorage.clear();
    const server = noteServer([NOTE]);
    const first = await tab(server);
    const second = await tab(server);

    await second.type('content', '<p>from the second</p>');
    second[gone]();
    await first.type('content', '<p>from the first</p>');
    await pass(NOTE_SAVE_WAIT_MS);
    assert.equal(server.notes.get('n1').content, '<p>from the first</p>');
    // A tab that crashed did not say so: it is waited for, in case it is still up.
    assert.equal(server.notes.size, gone === 'close' ? 2 : 1);
    await pass(NOTE_KEPT_STALE_MS);
    assert.deepEqual(all(server), [['Plan', '<p>from the first</p>'], ['Plan (other version)', '<p>from the second</p>']], gone);
    assert.match(first.said()[0], ELSEWHERE);
    assert.equal(localStorage.length, 0);
  }
});

test('a tab still up keeps its own words: another neither takes them nor writes over them', async() => {
  const server = noteServer([NOTE]);
  const first = await tab(server);
  const second = await tab(server);

  server.down = OFFLINE;
  await second.type('content', '<p>still typing</p>');
  // Offline for longer than a copy is waited for: each try says that its page is up.
  for (let waited = 0; waited < NOTE_KEPT_STALE_MS * 2; waited += NOTE_RETRY_MS.at(-1)) {
    await pass(NOTE_RETRY_MS.at(-1));
  }
  server.down = null;
  await first.type('title', 'Plan B');
  await pass(NOTE_SAVE_WAIT_MS);
  assert.equal(localStorage.length, 1, 'the second\'s');
  assert.equal(second.editor().content, '<p>still typing</p>');
  await pass(NOTE_RETRY_MS.at(-1));
  assert.deepEqual(all(server), [['Plan', '<p>still typing</p>'], ['Plan B (other version)', '<p>one</p>']]);
});

test('two tabs closed offline with different words: the next page has the later ones, and the others as a note', async() => {
  const server = noteServer([NOTE]);
  const first = await tab(server);
  const second = await tab(server);

  server.down = OFFLINE;
  await first.type('content', '<p>earlier</p>');
  await pass(10);
  await second.type('content', '<p>later</p>');
  first.close();
  await pass(1);
  second.close();
  server.down = null;
  // The list's page, or any other of Workbench's: it need not be this note's.
  await pageStores(server).sendKept();
  await pass(0);
  const texts = all(server);

  assert.deepEqual(texts.map(([, content]) => content).sort(), ['<p>earlier</p>', '<p>later</p>']);
  assert.equal(localStorage.length, 0);
});

test('every page of Workbench sends what a closed tab left, not only the notes\'', () => {
  const shell = read('pages/DevShell.vue');

  assert.match(shell, /if \(notesKept\(\)\) \{\s+import\('\.\.\/strata\/stores'\)\.then\(\(\{ sendKept \}\) => sendKept\(\)\)/);
});

test('two devices: words that land between the read and the write are kept, not written over', async() => {
  const server = noteServer([NOTE]);
  const page = await tab(server);
  const { updateNote } = server.api;

  server.api.updateNote = async(...args) => {
    server.api.updateNote = updateNote;
    server.put('n1', { content: '<p>from the phone</p>' });

    return updateNote(...args);
  };
  await page.type('content', '<p>from the desk</p>');
  await pass(NOTE_SAVE_WAIT_MS);
  assert.deepEqual(all(server), [['Plan', '<p>from the desk</p>'], ['Plan (other version)', '<p>from the phone</p>']]);
  assert.match(page.said()[0], ELSEWHERE);

  server.versions = false;
  await page.type('content', '<p>from the desk, more</p>');
  await pass(NOTE_SAVE_WAIT_MS);
  assert.equal(server.notes.get('n1').content, '<p>from the desk, more</p>', 'a dev-api that gives no version is written to as before');
});

test('an older text put back elsewhere while this tab types is kept, though it was typed here once', async() => {
  const server = noteServer([NOTE]);
  const page = await tab(server);

  for (const content of ['<p>first</p>', '<p>second</p>']) {
    await page.type('content', content);
    await pass(NOTE_SAVE_WAIT_MS);
  }
  server.put('n1', { content: '<p>first</p>' });
  await page.type('content', '<p>third</p>');
  await pass(NOTE_SAVE_WAIT_MS);
  assert.deepEqual(all(server), [['Plan', '<p>third</p>'], ['Plan (other version)', '<p>first</p>']]);
});

test('an undo after a save whose answer was lost is saved too', async() => {
  const server = noteServer([NOTE]);
  const page = await tab(server);
  const { updateNote } = server.api;

  server.api.updateNote = async(...args) => {
    await updateNote(...args);
    server.api.updateNote = updateNote;
    throw OFFLINE;
  };
  await page.type('content', '<p>one, no</p>');
  await pass(NOTE_SAVE_WAIT_MS);
  await page.type('content', '<p>one</p>');
  await pass(NOTE_RETRY_MS[0]);
  assert.deepEqual(all(server), [['Plan', '<p>one</p>']]);
});

test('a tab closed before its save was answered, with more typed: its own landed text is not another version', async() => {
  const server = noteServer([NOTE]);
  const page = await tab(server);
  const { updateNote } = server.api;

  server.api.updateNote = async(...args) => {
    await updateNote(...args);
    await new Promise(() => {});
  };
  await page.type('content', '<p>one two</p>');
  await pass(NOTE_SAVE_WAIT_MS);
  await page.type('content', '<p>one two three</p>');
  page.close();
  server.api.updateNote = updateNote;
  const next = await tab(server);

  await pass(0);
  assert.equal(next.editor().content, '<p>one two three</p>');
  assert.deepEqual(all(server), [['Plan', '<p>one two three</p>']]);
});

test('opened again while its save is out: a read from before the save does not bring the older text back', async() => {
  const server = noteServer([NOTE]);
  const stores = pageStores(server);
  const page = await openNote(stores, server, 'n1');
  const go = server.hold();
  const { getNote } = server.api;
  let answer;

  await page.type('content', '<p>newer</p>');
  page.unmount();
  await flush(20);
  server.api.getNote = async(id) => {
    const note = await getNote(id);

    await new Promise((resolve) => {
      answer = resolve;
    });

    return note;
  };
  const again = await openNote(stores, server, 'n1');

  tabs.push(again);
  go();
  await flush(40);
  answer();
  await flush(40);
  assert.equal(again.editor().content, '<p>newer</p>');
  await again.type('content', '<p>newer still</p>');
  await pass(NOTE_SAVE_WAIT_MS);
  assert.deepEqual(all(server), [['Plan', '<p>newer still</p>']]);
});

test('deleted elsewhere while it is open here: said on coming back, and Restore it asks the server', async() => {
  const server = noteServer([NOTE]);
  const page = await tab(server);
  const store = page.stores.useNotesStore();

  server.put('n1', { deleted: 1 });
  await look('visible');
  assert.match(page.said()[0], /^This note is deleted\./);
  assert.deepEqual(store.notes, []);
  server.put('n1', { deleted: 0 });
  await look('visible');
  assert.deepEqual(page.said(), [], 'and restored elsewhere');

  // Deleted again and typed in before this tab was looked at: the note is still in this page's list.
  server.put('n1', { deleted: 1 });
  await page.type('content', '<p>one more</p>');
  await pass(NOTE_SAVE_WAIT_MS);
  assert.match(page.said()[0], /^This note is deleted\./);
  await page.press('strata-restore');
  assert.deepEqual(all(server), [['Plan', '<p>one more</p>']]);
  assert.deepEqual(page.said(), []);
  assert.equal(store.notes.filter((n) => n.id === 'n1').length, 1);
});

test('words this browser could not keep are asked about as the tab closes, and only while they are not saved', async() => {
  const asked = () => !window.dispatchEvent(new window.Event('beforeunload', { cancelable: true }));
  const server = noteServer([NOTE]);
  const page = await tab(server);

  await page.type('content', '<p>short</p>');
  assert.equal(asked(), false, 'kept here, and sent by the next page');
  await page.type('content', 'x'.repeat(NOTE_KEPT_MAX + 1));
  assert.equal(asked(), true);
  await pass(NOTE_SAVE_WAIT_MS);
  assert.equal(asked(), false);
});
