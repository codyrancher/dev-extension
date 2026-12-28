// Strata's note page over a dev-api kept in memory: strata/stores.ts and NoteView.vue as they ship, their imports
// handed in. A test says what the server does (offline, slow, changed by somebody else) and types into the page.
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { parse, compileScript } from '@vue/compiler-sfc';
import {
  read, Vue, stub, mount, flush,
} from './sfc-mount-rig.mjs';
import * as noteSaving from '../strata/note-saving.mjs';

const ts = createRequire(import.meta.url)('typescript');

/** The exports of an ES module's text, each module it imports handed in by the name it is imported from. */
export function run(file, code, deps) {
  const { outputText } = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } });
  const exports = {};

  // eslint-disable-next-line no-new-func
  new Function('require', 'exports', outputText)((from) => {
    assert.ok(from in deps, `${ file } imports ${ from }, which the test does not give it`);

    return deps[from];
  }, exports);

  return exports;
}

/**
 * The TypeScript module `file` with the ones it imports beside it, as they ship. `given` hands in the packages by name
 * and any file by its path from the package's root.
 */
export function tsModule(file, given) {
  if (!(file in given)) {
    given[file] = run(file, read(file), new Proxy({}, {
      has: () => true,
      get: (_, from) => (from.startsWith('.') ? tsModule(`${ path.join(path.dirname(file), from) }.ts`, given) : given[from]),
    }));
  }

  return given[file];
}

/** A `<script setup lang="ts">` component as the build compiles it. */
export function setupComponent(file, deps) {
  const { descriptor } = parse(read(file), { filename: path.basename(file), sourceMap: false });
  const script = compileScript(descriptor, {
    id: path.basename(file), inlineTemplate: true, isProd: true, genDefaultAs: '_sfc_main',
  });

  return run(file, `${ script.content }\nexport default _sfc_main;`, deps).default;
}

export const NO_SUCH_NOTE = 'No such note.';

const fail = (status, message = `HTTP ${ status }`) => Object.assign(new Error(message), { status });

/**
 * dev-api's notes, in memory. `down` fails every call with that error; `hold()` makes the next write wait until the
 * function it answers is called; `calls` is what was asked, reads left out.
 */
export function noteServer(rows = []) {
  const notes = new Map();
  let held = null;
  const server = {
    notes, down: null, calls: [], versions: true,
    put(id, data) {
      notes.set(id, {
        id, title: '', content: '', created_at: '2026-01-01 00:00:00', updated_at: '2026-01-01 00:00:00', deleted: 0, sort_order: 0, pinned: 0, pin_order: 0, label_ids: [], ...notes.get(id), ...data,
      });

      return { ...notes.get(id) };
    },
    hold() {
      let go;

      held = new Promise((resolve) => {
        go = resolve;
      });

      return go;
    },
  };
  const answer = async(work, call) => {
    if (call) {
      server.calls.push(call);
    }
    const wait = call && held;

    if (wait) {
      held = null;
      await wait;
    }
    if (server.down) {
      throw server.down;
    }

    return work();
  };
  const one = (id) => {
    if (!notes.has(id)) {
      throw fail(404, NO_SUCH_NOTE);
    }

    return { ...notes.get(id) };
  };

  /** A note read by itself says which text it is, unless this is a dev-api from before that (`versions` false). */
  const read = (id) => {
    const note = one(id);

    return { ...note, ...(server.versions ? { version: `${ note.title }/${ note.content }` } : {}) };
  };

  rows.forEach((row) => server.put(row.id, row));
  server.api = {
    getNotes:    () => answer(() => [...notes.values()].filter((n) => !n.deleted).map((n) => ({ ...n }))),
    getNote:     (id) => answer(() => read(id)),
    noteNow:     (id) => answer(() => read(id)),
    createNote:  (data) => answer(() => server.put(data.id, { ...data, deleted: 0 }), ['create', data.id, data.title]),
    updateNote:  (id, { over, ...data }) => answer(() => {
      if (over && over !== read(id).version) {
        throw fail(409, 'The note changed meanwhile.');
      }

      return one(id) && server.put(id, data);
    }, ['update', id, data.title]),
    deleteNote:  (id) => answer(() => server.put(id, { deleted: 1 }) && undefined, ['delete', id]),
    restoreNote: (id) => answer(() => server.put(id, { deleted: 0 }), ['restore', id]),
    addNoteLabel: (id, label) => answer(() => server.put(id, { label_ids: [...one(id).label_ids, label] }), ['label', id, label]),
    getLabels:   () => answer(() => []),
    search:      (q) => answer(() => [...notes.values()].filter((n) => !n.deleted && n.title.includes(q)).map((n) => ({ ...n }))),
  };

  return server;
}

/** The stores of one page load, over `server`, for the signed-in `owner` ('' and `known` false: not known yet). */
export function pageStores(server, { owner = 'u-one', known = true } = {}) {
  return run('strata/stores.ts', read('strata/stores.ts'), {
    vue:                  Vue,
    '../api':             { meNow: { known }, readMe: async() => (owner ? { owner } : null) },
    './api':              { api: server.api, NO_SUCH_NOTE, STRATA_STORE: '' },
    './note-saving.mjs':  noteSaving,
  });
}

/**
 * NoteView open on `id`. `type(field, text)` is the editor's own emit; `at` is the route, `pushed` where the page sent
 * the router, `leave()` goes to another page.
 */
export async function openNote(stores, server, id, { query = {}, NoteEditor } = {}) {
  const at = Vue.reactive({
    value: {
      path: `/dev/c/_/strata/note/${ id }`, params: { id }, query, hash: '',
    },
  });
  const pushed = [];
  const ui = Object.fromEntries(['Box', 'Row', 'Stack', 'UiEmptyState', 'UiText'].map((name) => [name, stub(name)]));
  const NoteView = setupComponent('components/strata/NoteView.vue', {
    vue:                         Vue,
    '../../strata/router':       { useHostRoute: () => Vue.computed(() => at.value), useHostRouter: () => ({ push: (to) => pushed.push(to) }) },
    './NoteEditor.vue':          { default: NoteEditor || { ...stub('NoteEditor'), name: 'NoteEditor' } },
    '../../strata/stores':       stores,
    '../../strata/api':          { api: server.api, NO_SUCH_NOTE },
    '../../config/constants':    {
      DEV_PRODUCT: 'dev', BLANK_CLUSTER: '_', STRATA_ROUTE: 'dev-strata', STRATA_NOTE_ROUTE: 'dev-strata-note',
    },
    '../../ui':                  {
      ...ui,
      UiBanner:      { props: ['label'], render() { return Vue.h('div', { 'data-stub': 'UiBanner' }, [this.label, this.$slots.default?.()]); } },
      UiButton:      stub('UiButton', { tag: 'button' }),
      UiSplitButton: stub('UiSplitButton', { tag: 'button' }),
    },
  });
  const page = mount(() => Vue.h(NoteView, { noteId: id }));

  await flush(40);
  /** The editor's vnode: what the page gives it and listens to. */
  const editor = () => {
    const walk = (vnode) => {
      if (vnode?.component?.type?.name === 'NoteEditor') {
        return vnode;
      }
      for (const child of [vnode?.component?.subTree, ...(Array.isArray(vnode?.children) ? vnode.children : [])]) {
        const found = child && typeof child === 'object' && walk(child);

        if (found) {
          return found;
        }
      }

      return null;
    };

    return walk(page.vm.$.subTree)?.props;
  };

  return {
    ...page,
    pushed,
    at,
    editor,
    async type(field, text) {
      editor()[`onUpdate:${ field }`](text);
      await flush();
    },
    async press(testid) {
      page.host.querySelector(`[data-testid="${ testid }"]`).click();
      await flush(20);
    },
    testid: () => page.host.querySelector('[data-testid]')?.dataset.testid,
    said:   () => [...page.host.querySelectorAll('[data-stub="UiBanner"], [role="status"]')].map((el) => el.textContent.trim()),
  };
}

/** The tab hidden or shown. */
export async function look(state) {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  document.dispatchEvent(new window.Event('visibilitychange'));
  await flush(20);
}
