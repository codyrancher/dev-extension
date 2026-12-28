// The note page with its real editor: Tiptap itself in jsdom, Strata's extensions as they ship.
import {
  Vue, stub, flush, read,
} from './sfc-mount-rig.mjs';
import {
  noteServer, openNote, pageStores, setupComponent, tsModule,
} from './notes-rig.mjs';
import * as markdown from '../dev-api/strata-markdown.mjs';

for (const name of ['MutationObserver', 'HTMLInputElement', 'HTMLLabelElement', 'DOMParser', 'Range', 'getSelection', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'innerHeight', 'innerWidth', 'XMLSerializer']) {
  globalThis[name] = typeof window[name] === 'function' && !/^[A-Z]/.test(name) ? window[name].bind(window) : window[name];
}
const box = {
  left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0,
};

window.Range.prototype.getClientRects = () => [box];
window.Range.prototype.getBoundingClientRect = () => box;
window.Element.prototype.scrollIntoView = () => {};

const PACKAGES = ['@tiptap/core', '@tiptap/vue-3', '@tiptap/pm/model', '@tiptap/pm/state', '@tiptap/pm/view', '@tiptap/starter-kit', '@tiptap/extension-task-list', '@tiptap/extension-task-item', '@tiptap/extension-list-item', '@tiptap/extension-code-block-lowlight', '@tiptap/extension-image', '@tiptap/extension-link', '@tiptap/extension-underline', '@tiptap/extension-placeholder', 'lowlight', ...new Set([...read('strata/editor/table.ts').matchAll(/from '(@[^']+)'/g)].map((m) => m[1]))];
const packages = { vue: Vue };

for (const name of PACKAGES) {
  packages[name] = await import(name);
}

/** The pictures being uploaded, each `{ resolve, reject }`, and the ids of those deleted again. */
export const uploads = [];
export const deleted = [];
let made = 0;

globalThis.URL.createObjectURL = () => `blob:https://example.test/${ ++made }`;
globalThis.URL.revokeObjectURL = () => {};

/** The note page on a note holding `content`, with its real editor. `text()` is what the page would save now. */
export async function openEditor(content) {
  const server = noteServer([{ id: 'n1', title: 'Trip', content }]);
  const stores = pageStores(server);
  const api = { uploadImage: () => new Promise((resolve, reject) => uploads.push({ resolve, reject })), deleteImage: async(id) => deleted.push(id) };
  const files = {
    ...packages, 'strata/api.ts': { imagePath: (id, thumb) => `/api/images/${ id }${ thumb ? '/thumbnail' : '' }` },
  };
  const ed = (name) => tsModule(`strata/editor/${ name }.ts`, files);
  const drawn = (names) => Object.fromEntries(names.map((name) => [`./${ name }.vue`, { default: stub(name) }]));
  const NoteEditor = setupComponent('components/strata/NoteEditor.vue', {
    ...packages,
    '../media/MediaViewer.vue':                  { default: stub('MediaViewer') },
    ...drawn(['LabelSearchInput', 'TitleBar', 'LineLabelPopover', 'ImagePickerMenu']),
    './QuickToolsBar.vue':                       { default: { emits: ['copy-note'], render() { return Vue.h('button', { 'data-testid': 'copy', onClick: () => this.$emit('copy-note') }); } } },
    './EditorToolbar.vue':                       { default: { props: ['editor'], emits: ['insert-image'], render() { return Vue.h('button', { 'data-testid': 'picture', onClick: () => this.$emit('insert-image') }); } } },
    '../../strata/editor/singleIndent':          ed('singleIndent'),
    '../../strata/editor/extensions':            ed('extensions'),
    '../../strata/editor/table':                 ed('table'),
    '../../strata/editor/lineLabelDecorations':  ed('lineLabelDecorations'),
    '../../strata/editor/lineKeys':              ed('lineKeys'),
    '../../dev-api/strata-markdown.mjs':         markdown,
    '../../strata/editor/noteDownload':          {},
    '../../strata/editor/sandBlow':              {},
    '../../strata/stores':                       { ...stores, useLineLabelsStore: () => ({ forNote: () => [], fetchForNote: async() => {} }) },
    '../../strata/api':                          {
      api, ...files['strata/api.ts'], imageSrc: (src) => src.replace(/^\/api\//, '/drawn/'), storedHtml: (html) => html.split('/drawn/').join('/api/'),
    },
    '../../strata/images':                       { prepareImage: async(file) => ({ filename: file.name }) },
    '../../strata/style':                        {},
    '../../ui':                                  Object.fromEntries(['Box', 'Divider', 'Stack', 'UiInput'].map((name) => [name, stub(name)])),
  });
  const Kept = { ...NoteEditor, name: 'NoteEditor', setup: (props, ctx) => NoteEditor.setup(props, ctx) };
  const page = await openNote(stores, server, 'n1', { NoteEditor: Kept });
  const { editor } = page.host.querySelector('.ProseMirror');

  return {
    page, server, editor,
    text: async() => {
      await flush();

      return page.editor().content;
    },
    async pick(name) {
      page.host.querySelector('[data-testid="picture"]').click();
      const input = document.querySelector('input[type="file"]');

      Object.defineProperty(input, 'files', { value: [{ name }] });
      input.onchange();
      await flush(20);
    },
  };
}
