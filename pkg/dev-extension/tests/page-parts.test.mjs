// After an update, a tab opened before it asks for parts of the page whose files are gone (V25): the notes, the releases,
// the terminal and most sheets did nothing when pressed. Rancher here answers 404 for them, as it does.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';

import { compile, read, stub, Vue } from './sfc-mount-rig.mjs';

const wait = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
let left = [];

afterEach(() => {
  left.forEach((fn) => fn());
  left = [];
  document.body.innerHTML = '';
  sessionStorage.clear();
});

/**
 * page-parts.ts as it ships, with webpack's reader refusing (`reads` refusals, then the part), Rancher answering `status`
 * for the file, and a router that hears a failed page the way vue-router does.
 */
async function page({ status = 404, reads = 9, pressed = true, typed = '' } = {}) {
  const went = [];
  const asked = [];
  let tries = 0;
  let failed = () => {};
  const router = { resolve: (to) => ({ href: `/dashboard${ to }` }), onError: (fn) => (failed = fn) };
  const win = {
    sessionStorage, location: { pathname: '/dashboard/here', search: '', hash: '', assign: (to) => went.push(to), reload: () => went.push('reload') },
  };
  const Notice = compile('components/PagePartNotice.vue', {
    Row: stub('Row'), UiButton: stub('UiButton', { tag: 'button' }), UiIconButton: stub('UiIconButton', { tag: 'button' }), UiText: stub('UiText'), UiToast: stub('UiToast', { slots: ['action'] }),
  });
  const deps = {
    createApp:              Vue.createApp,
    OUR_VERSION:            '1.0.0',
    dashboardApp:           () => ({ config: { globalProperties: { $router: router } } }),
    whenDashboardStore:     (then) => then({}),
    PagePartNotice:         Notice,
    window:                 win,
    navigator:              { userActivation: { isActive: pressed } },
    fetch:                  async(url, init) => {
      asked.push([init.method, url]);
      if (!status) {
        throw new Error('no connection');
      }

      return { status };
    },
    __webpack_chunk_load__: async(id) => {
      if (tries++ < reads) {
        throw Object.assign(new Error(`Loading chunk ${ id } failed.`), { name: 'ChunkLoadError', request: `/parts/${ id }.js` });
      }

      return [id];
    },
  };
  const source = stripTypeScriptTypes(read('page-parts.ts')).replace(/^import .*$/gm, '').replace(/^export /gm, '');
  const parts = new Function(...Object.keys(deps), `${ source }\nreturn { watchPageParts, partWords, part: (id) => __webpack_chunk_load__(id) };`)(...Object.values(deps));

  if (typed) {
    document.body.innerHTML = typed;
    document.querySelectorAll('textarea, input').forEach((el) => {
      el.value = 'words';
    });
  }
  parts.watchPageParts();
  left.push(() => document.querySelector('[data-testid="page-part-close"]')?.click());

  return {
    ...parts,
    went,
    asked,
    /** A press that opens a page, or without `to` a sheet or a terminal. */
    async press(to = '') {
      const answer = await parts.part('notes').then((got) => got, (error) => {
        if (to) {
          failed(error, { fullPath: to });
        }

        return error;
      });

      await wait(80);

      return answer;
    },
    notice: () => document.querySelector('[data-testid="page-part-notice"]')?.textContent.replace(/\s+/g, ' ').trim() || '',
    reload: () => document.querySelector('[data-testid="page-part-reload"]'),
  };
}

test('a page whose file went with an update opens all the same, by loading it from the new version', async() => {
  const p = await page();

  await p.press('/notes/7?tab=a#line');
  assert.deepEqual(p.asked, [['HEAD', '/parts/notes.js']]);
  assert.deepEqual([p.went, p.notice()], [['/dashboard/notes/7?tab=a#line'], '']);
});

test('typed words are not lost to it: the person is told, and Reload page takes them where they were going', async() => {
  for (const typed of ['<textarea></textarea>', '<div role="dialog"><input></div>']) {
    const p = await page({ typed });

    await p.press('/notes');
    assert.deepEqual(p.went, [], typed);
    assert.match(p.notice(), /Workbench was updated\. Reloading this page loses what you typed, so save or copy it first\./);
    // Over a page's bottom bar, not on it: on a phone it covered the button that saves what is typed.
    assert.equal(document.querySelector('[data-testid="page-part-notice"]').getAttribute('offset'), 'bar');
    p.reload().click();
    assert.deepEqual(p.went, ['/dashboard/notes']);
    document.querySelector('[data-testid="page-part-close"]').click();
    assert.equal(p.notice(), '');
  }
});

test('a chat\'s draft and a terminal\'s keys do not hold it: the one is kept, the other was never the page\'s', async() => {
  const p = await page({ typed: '<textarea data-draft-kept></textarea><textarea class="xterm-helper-textarea"></textarea><input>' });

  await p.press('/notes');
  assert.deepEqual(p.went, ['/dashboard/notes']);
});

test('a version whose own file is missing loads the page once, and then says it', async() => {
  await (await page()).press('/notes');
  const again = await page();

  await again.press('/notes');
  assert.deepEqual(again.went, []);
  assert.ok(again.reload());
});

test('a sheet or a terminal has no page to go to: said, with a reload of this one, unless the place says it itself', async() => {
  const p = await page();

  await p.press();
  assert.deepEqual(p.went, []);
  assert.match(p.notice(), /Workbench was updated\. Reload this page\./);
  p.reload().click();
  assert.deepEqual(p.went, ['reload']);

  const own = await page();
  const error = await own.part('xterm').catch((e) => e);

  assert.deepEqual(own.partWords(error), { words: 'Workbench was updated. Reload this page.', gone: true });
  assert.equal(own.partWords(new Error('another')), null);
});

test('a place that says it itself leaves the notice out', async() => {
  document.body.innerHTML = '';
  const p = await page();

  p.partWords(await p.part('xterm').catch((e) => e));
  await wait(80);
  assert.equal(p.notice(), '');
});

test('a page of two files is one press: said once, and it still goes to that page', async() => {
  const p = await page({ typed: '<textarea></textarea>' });
  const pressed = p.press('/notes');

  // The page's second file fails after the one the router hears of.
  await p.part('editor').catch(() => {});
  await pressed;
  assert.equal(document.querySelectorAll('[data-testid="page-part-notice"]').length, 1);
  p.reload().click();
  assert.deepEqual(p.went, ['/dashboard/notes']);
});

test('a part nobody pressed for says nothing', async() => {
  const p = await page({ pressed: false });

  await p.press();
  assert.deepEqual([p.notice(), p.went], ['', []]);
});

test('one lost on the way is read once more by itself, and only then said, without a reload that could not help', async() => {
  const once = await page({ status: 200, reads: 1 });

  assert.deepEqual([await once.press('/notes'), once.notice()], [['notes'], '']);
  const off = await page({ status: 0 });

  await off.press('/notes');
  assert.match(off.notice(), /This part of Workbench did not load\. Check your connection and try again\./);
  assert.deepEqual([off.went, off.reload()], [[], null]);
});

test('every page Workbench loads on watches for it, and every box that keeps its draft says so', () => {
  assert.match(read('overlay.ts'), /export function registerAgentOverlay[\s\S]*?watchPageParts\(\);/);
  for (const file of ['components/ChatPane.vue', 'components/chat/ChatComposer.vue']) {
    assert.match(read(file), /data-testid="chat-(bar-)?input"\n\s+data-draft-kept\n/, file);
  }
});
