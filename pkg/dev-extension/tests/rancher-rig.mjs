// Rancher's own components in jsdom, from the installed @rancher/shell: compiled with everything they import, so a test
// of something Workbench puts inside one sees what Rancher really draws, a slot it does not have included. `styles` holds
// the styles of what was loaded, for a capture.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { parse, compileScript, compileTemplate } from '@vue/compiler-sfc';
import { PKG, Vue } from './sfc-mount-rig.mjs';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const yaml = require('js-yaml');

for (const name of ['requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle', 'MutationObserver']) {
  globalThis[name] ??= typeof window[name] === 'function' && !window[name].prototype ? window[name].bind(window) : window[name];
}

export const SHELL = path.dirname(require.resolve('@rancher/shell/package.json'));
export const styles = [];

const catalog = JSON.parse(fs.readFileSync(path.join(PKG, 'ui/catalog.json'), 'utf8'));
const library = { ...catalog.layout, ...catalog.base };
const modules = new Map();
/** Packages that cannot run here: the browser's tab order, which jsdom does not lay out. */
const given = { 'focus-trap': { createFocusTrap: () => ({ activate() {}, deactivate() {} }) } };

/** The file `spec` names from a file in `dir`, or '' for a package. */
function fileOf(spec, dir) {
  const at = spec.startsWith('@shell/') ? path.join(SHELL, spec.slice(7)) :
    spec.startsWith('@components/') ? path.join(SHELL, 'rancher-components', spec.slice(12)) :
      spec.startsWith('.') ? path.resolve(dir, spec) : '';

  return at && [at, ...['.vue', '.ts', '.js', '.mjs', '/index.ts', '/index.js', '/index.vue'].map((end) => at + end)]
    .find((file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile()) || at;
}

function run(file, code) {
  const { outputText } = ts.transpileModule(code, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  });
  const module = { exports: {} };

  modules.set(file, module);
  // eslint-disable-next-line no-new-func
  new Function('require', 'module', 'exports', outputText)((spec) => load(spec, path.dirname(file)), module, module.exports);

  return module.exports;
}

function component(file) {
  const { descriptor } = parse(fs.readFileSync(file, 'utf8'), { filename: file });
  const id = `data-v-${ Buffer.from(file).toString('hex').slice(-12) }`;
  const scoped = descriptor.styles.some((style) => style.scoped);
  const script = compileScript(descriptor, { id, genDefaultAs: '_component', inlineTemplate: false });
  const { code } = compileTemplate({
    source: descriptor.template.content, filename: file, id, scoped, compilerOptions: { bindingMetadata: script.bindings, scopeId: scoped ? id : undefined },
  });

  descriptor.styles.forEach(({ content, lang, scoped: own }) => styles.push({ file, id, content, lang, scoped: !!own }));

  return run(file, `${ script.content }\n${ code.replace('export function render', 'function _render') }\n_component.render = _render;${ scoped ? `\n_component.__scopeId = '${ id }';` : '' }\nexport default _component;`);
}

/** A module as webpack would give it to the file in `dir`: Rancher's, Workbench's or a package. */
export function load(spec, dir = PKG) {
  if (spec in given) {
    return given[spec];
  }
  const file = fileOf(spec, dir);

  if (!file) {
    return require(require.resolve(spec, { paths: [SHELL, PKG] }));
  }
  // The library's index is every component it has: only those asked for are compiled.
  if (file === path.join(PKG, 'ui/index.ts')) {
    return new Proxy({}, { get: (_, name) => (library[name] ? load(`./${ library[name].source }`).default : undefined) });
  }
  if (modules.has(file)) {
    return modules.get(file).exports;
  }
  if (/\.(s?css|svg|png)$/.test(file)) {
    return {};
  }
  if (/\.(ya?ml|json)$/.test(file)) {
    return { __esModule: true, default: yaml.load(fs.readFileSync(file, 'utf8')) };
  }

  return file.endsWith('.vue') ? component(file) : run(file, fs.readFileSync(file, 'utf8'));
}

/** Rancher's words with Workbench's over them, by its own translator. `getters` are more of the store's. */
export function rancherStore({ getters = {}, modules: more = {}, dispatch = async() => [] } = {}) {
  const { createStore } = load('vuex');
  const i18n = load('@shell/store/i18n');
  const state = i18n.state();

  state.selected = 'en-us';
  load('lodash/merge')(state.translations['en-us'], load('./l10n/en-us.yaml').default);
  const store = createStore({
    getters,
    modules: {
      i18n: { namespaced: true, state, getters: i18n.getters },
      ...more,
    },
  });

  store.dispatch = dispatch;

  return store;
}

/** Mount `Component` as Rancher's app does: its store, its `t`, its directives and the place its dialogs go. */
export function mountRancher(Component, { store, props = {}, route = { params: {} } }) {
  const host = document.createElement('div');
  const modals = document.createElement('div');

  modals.id = 'modals';
  document.body.append(host, modals);
  const app = Vue.createApp({ render: () => Vue.h(Component, props) });
  const { stringFor } = load('@shell/plugins/i18n');

  app.use(store);
  Object.assign(app.config.globalProperties, { $route: route, t: (key, args, raw) => stringFor(store, key, args, raw) });
  app.directive('clean-html', load('@shell/directives/clean-html').default);
  app.directive('focus', load('@shell/directives/focus').default);
  app.directive('clean-tooltip', {});
  app.directive('stripped-aria-label', {});
  app.mount(host);

  return {
    modals,
    unmount() {
      app.unmount();
      host.remove();
      modals.remove();
    },
  };
}
