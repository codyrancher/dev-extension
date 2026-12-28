// room.ts and its sheet, for the tests about a busy or a full Rancher: the module's own code, over a made-up dev-api
// that records what it is asked, and the pieces of components/room mounted in jsdom.
import fs from 'node:fs';
import ts from 'typescript';

import { Vue, compile, stub, PKG } from './sfc-mount-rig.mjs';
import * as words from '../room-words.mjs';
import * as previews from '../room-previews.mjs';

/** room.ts, with `answer(path, init)` for a dev-api. `asked` is every call, `push(doc)` a frame of its stream. */
export function roomModule(answer = () => ({})) {
  const asked = [];
  let hear = null;
  const code = ts.transpileModule(fs.readFileSync(`${ PKG }/room.ts`, 'utf8'), { compilerOptions: { module: 'commonjs', target: 'es2022' } }).outputText;
  const deps = {
    vue:                   Vue,
    './events':            { nudge: () => {}, watch: (path, onValue, { read }) => { hear = { onValue, read }; return () => { hear = null; }; } },
    './http':              { devApi: async(path, init = {}) => { asked.push(`${ init.method || 'GET' } ${ path }${ init.body ? ` ${ init.body }` : '' }`); return answer(path, init); } },
    './room-words.mjs':    words,
    './room-previews.mjs': previews,
    './workspace-service': { setWorkspaceRunningVia: (name, running, how) => deps['./http'].devApi(`/workspaces/${ name }/running`, { method: 'POST', body: JSON.stringify({ running, ...how }) }) },
  };
  const exports = {};

  new Function('require', 'exports', code)((name) => deps[name], exports);

  return { ...exports, asked, push: (doc) => hear?.onValue(doc), read: () => hear?.read(), watched: () => !!hear };
}

/** A button of UiSplitButton's shape: its face, then a button for each caret row. */
const SetupAction = {
  props: ['face', 'menu', 'about', 'busy', 'bare', 'variant', 'testid'],
  emits: ['pick'],
  render() {
    return Vue.h('div', { 'data-action': '' }, [this.face, ...this.menu].map((row) => Vue.h('button', { 'data-id': row.id, disabled: this.busy, onClick: () => this.$emit('pick', row.id) }, row.label)));
  },
};

const UiDialog = {
  props: ['title', 'message', 'confirmLabel', 'input', 'inputLabel', 'placeholder', 'danger'],
  emits: ['confirm', 'cancel'],
  render() {
    return Vue.h('div', { role: 'alertdialog' }, [this.title, this.message, Vue.h('button', { 'data-id': 'yes', onClick: () => this.$emit('confirm', '') }), Vue.h('button', { 'data-id': 'no', onClick: () => this.$emit('cancel') })]);
  },
};

const UiButton = {
  props: ['variant', 'size', 'busy', 'block', 'disabled'],
  render() {
    return Vue.h('button', { disabled: this.busy || this.disabled, 'data-variant': this.variant }, this.$slots.default?.());
  },
};

const UiDisclosure = {
  props: ['open'],
  emits: ['update:open'],
  render() {
    return Vue.h('div', [Vue.h('button', { 'data-id': 'disclose', onClick: () => this.$emit('update:open', !this.open) }), this.open ? this.$slots.default?.() : null]);
  },
};

const UiModal = {
  props: ['title', 'width', 'testid'],
  emits: ['close'],
  render() {
    return Vue.h('div', { role: 'dialog' }, [Vue.h('h1', this.title), this.$slots.default?.(), Vue.h('footer', this.$slots.footer?.())]);
  },
};

/** The components of components/room over `module` (roomModule's), `narrow` as a phone draws them. */
export function roomPieces(module, { narrow = false } = {}) {
  const ask = {
    data: () => ({ asking: null }),
    methods: {
      askText(question) {
        return new Promise((resolve) => {
          this.asking = { question, answer: (ok, text = '') => { this.asking = null; resolve(ok ? text : null); } };
        });
      },
    },
  };
  const ui = Object.fromEntries(['Divider', 'Row', 'Spacer', 'Stack', 'UiActionSheet', 'UiBanner', 'UiIcon', 'UiLink', 'UiLinkAction', 'UiList', 'UiProgressBar', 'UiSkeleton', 'UiStatusLine', 'UiText', 'UiWorking'].map((name) => [name, stub(name)]));
  const shared = {
    ...ui, ...words, ...module, SetupAction, UiDialog, UiButton, UiDisclosure, UiModal, ask,
    UiListRow:    stub('UiListRow', { slots: ['lead', 'title', 'meta', 'actions', 'detail'] }),
    UiNavItem:    stub('UiNavItem', { tag: 'button', slots: ['name', 'detail', 'trail'] }),
    NarrowMixin:  { computed: { narrow: () => narrow } },
    subscribeNow: () => () => {},
    BLANK_CLUSTER: '_', DEV_PRODUCT: 'dev', WORKSPACE_ROUTE: 'ws',
  };
  const RoomAction = compile('components/room/RoomAction.vue', shared);
  const RoomLine = compile('components/room/RoomLine.vue', { ...shared, RoomAction });
  const RoomUser = compile('components/room/RoomUser.vue', shared);

  return { RoomAction, RoomLine, RoomUser, RoomSheet: compile('components/room/RoomSheet.vue', { ...shared, RoomLine, RoomUser }) };
}

/** What pages/WorkspacesPage.vue takes of a Rancher's room, over `module`: with none given, one with room. */
export function workspacesRoom(module = roomModule(), started = async() => ({})) {
  return { ...words, ...module, RoomAction: roomPieces(module).RoomAction, startWorkspaceVia: started };
}
