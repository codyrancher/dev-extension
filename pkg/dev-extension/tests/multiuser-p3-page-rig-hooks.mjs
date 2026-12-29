// The module hooks of multiuser-p3-page-rig.mjs: the page's own modules, loaded in node the way the build loads them.
// Registered by the rig before it imports anything of the page. Not a test file.
//
// - A `.ts` file is compiled by TypeScript's transpileModule, as the build's loader does, so an import used only as a
//   type is dropped (node's own type stripping keeps it, and the named import then fails).
// - A `.vue` file is compiled by @vue/compiler-sfc: its script (and `<script setup>`), its template as a render
//   function, its styles left out.
// - An import without an extension finds the file the way webpack's resolver does: `.ts`, `.mjs`, `.js`, `.vue`, then
//   an `index`.
// - `require()`, which the bundle's modules use beside `import` (main.ts, product.ts), is node's own, made for the
//   module.
// - The shell (`@shell/...`, `@components/...`, `@rancher/...`) and xterm are stand-ins: each exports every name the
//   package imports from it, a component for a component, a function otherwise, and the few whose answer matters are
//   the rig's (`isAdminUser` asks `globalThis.pageRig`). The shell's fetch mixin is its own file.
// - CSS is nothing, and an image is its file name. JSON is node's (the package only require()s it).
// - admin-hold.mjs also tells `globalThis.pageRigHeld` of each request it refuses, which nothing else would show.
//
// The compiled text is kept under the OS's temporary directory, by the file's text and this file's, so a second run
// compiles nothing.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { registerHooks, createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const SHELL = path.join(PKG, '..', '..', 'node_modules', '@rancher', 'shell');
const require = createRequire(import.meta.url);
const ts = require('typescript');
const sfc = require('@vue/compiler-sfc');

const OWN = crypto.createHash('sha1').update(fs.readFileSync(fileURLToPath(import.meta.url))).digest('hex').slice(0, 12);
const CACHE = path.join(os.tmpdir(), 'dev-extension-page-rig', OWN);

fs.mkdirSync(CACHE, { recursive: true });

const STUBBED = /^(@shell\/|@components\/|@rancher\/|@xterm\/)/;
// The shell files the rig runs as they are.
const SHELL_OWN = new Map([['@shell/mixins/fetch.client.js', path.join(SHELL, 'mixins', 'fetch.client.js')]]);
const SKIP_DIRS = new Set(['tests', 'dev-api', 'node_modules', 'e2e', 'seed', 'agent-seed', 'ext-api', 'ui-aggregator-api']);

/** Every name the package imports from each stand-in, read from its files once: a stand-in exports all of them. */
function importedNames() {
  const names = new Map();
  const note = (spec, name) => {
    if (!names.has(spec)) {
      names.set(spec, new Set());
    }
    if (name) {
      names.get(spec).add(name);
    }
  };
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name) || dir !== PKG) {
          walk(path.join(dir, entry.name));
        }
        continue;
      }
      if (!/\.(ts|vue|mjs|js)$/.test(entry.name)) {
        continue;
      }
      const text = fs.readFileSync(path.join(dir, entry.name), 'utf8');

      for (const m of text.matchAll(/import\s+(?:type\s+)?([^'";]*?)\s*from\s*['"]((?:@shell|@components|@rancher|@xterm)\/[^'"]+)['"]/g)) {
        const clause = m[1];
        const spec = m[2];

        note(spec, '');
        const named = /\{([^}]*)\}/.exec(clause);
        const bare = clause.replace(/\{[^}]*\}/, '').replace(/,/g, ' ').trim();

        if (bare && !bare.startsWith('*')) {
          note(spec, 'default');
        }
        for (const part of (named?.[1] || '').split(',')) {
          const name = part.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0].trim();

          if (name) {
            note(spec, name);
          }
        }
      }
    }
  };

  walk(PKG);
  // What the shell's own fetch mixin imports, and dynamic xterm imports in PodTerminal.
  note('@shell/utils/error', 'normalizeError');
  note('@xterm/xterm', 'Terminal');
  note('@xterm/addon-fit', 'FitAddon');
  note('@xterm/addon-canvas', 'CanvasAddon');

  return names;
}

const NAMES = importedNames();

/** What a stand-in's export is: the few the page's behavior turns on, then a component or a function by its name. */
function standIn(spec, name) {
  const component = (label) => `stubComponent(${ JSON.stringify(label) })`;
  const known = {
    isAdminUser:                        'function isAdminUser(getters) { return rig().isAdminUser(getters); }',
    ActionLocation:                     'named()',
    TabLocation:                        'named()',
    ExtensionPoint:                     'named()',
    NAMESPACE:                          '"namespace"',
    NORMAN:                             'named()',
    THEME:                              '"theme"',
    STATE:                              '{ name: "state" }',
    AGE:                                '{ name: "age" }',
    allHash:                            'async function allHash(hash) { const keys = Object.keys(hash); const values = await Promise.all(Object.values(hash)); return Object.fromEntries(keys.map((k, i) => [k, values[i]])); }',
    sortBy:                             'function sortBy(list) { return [...(list || [])]; }',
    base64Encode:                       'function base64Encode(text) { return Buffer.from(String(text)).toString("base64"); }',
    base64Decode:                       'function base64Decode(text) { return Buffer.from(String(text), "base64").toString(); }',
    normalizeError:                     'function normalizeError(e) { return e; }',
    getApplicableExtensionEnhancements: 'function getApplicableExtensionEnhancements() { return []; }',
    importTypes:                        'function importTypes() {}',
    colorForState:                      'function colorForState() { return ""; }',
    stateDisplay:                       'function stateDisplay(s) { return String(s || ""); }',
    EVENT_CONNECTED:                    '"connected"',
    EVENT_CONNECTING:                   '"connecting"',
    EVENT_DISCONNECTED:                 '"disconnected"',
    EVENT_MESSAGE:                      '"message"',
    EVENT_CONNECT_ERROR:                '"connect_error"',
    Terminal:                           'class Terminal { constructor(opts = {}) { this.options = { ...opts }; this.cols = 80; this.rows = 24; this.parser = { registerOscHandler() {} }; } loadAddon() {} open() {} onData() {} attachCustomKeyEventHandler() {} registerLinkProvider() {} focus() {} write() {} dispose() {} clearTextureAtlas() {} }',
    FitAddon:                           'class FitAddon { fit() {} proposeDimensions() { return { cols: 80, rows: 24 }; } }',
  };

  if (known[name]) {
    return known[name];
  }
  if (name === 'default') {
    if (spec === '@shell/utils/socket') {
      return 'class Socket { constructor(url) { this.url = url; this.listeners = {}; } addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); } removeEventListener(t, fn) { this.listeners[t] = (this.listeners[t] || []).filter((f) => f !== fn); } emit(t, e) { (this.listeners[t] || []).forEach((fn) => fn(e)); } connect() { this.ws = new WebSocket(this.url); this.ws.addEventListener("open", () => this.emit("connected", {})); } disconnect() { this.ws?.close(); } send() {} get socket() { return this.ws; } }';
    }
    if (/\/components\//.test(spec) || /^@components\//.test(spec)) {
      return component(spec.split('/').pop());
    }
    if (/\/(models|plugins)\//.test(spec)) {
      return 'class StandIn {}';
    }
    if (/\/mixins\//.test(spec)) {
      return '{}';
    }

    return 'named()';
  }
  if (/^[A-Z]/.test(name) && (/^@components\//.test(spec) || /\/components\//.test(spec))) {
    return component(name);
  }
  if (/^[A-Z][A-Z_]+$/.test(name)) {
    return 'named()';
  }
  if (/^use[A-Z]/.test(name)) {
    return '() => ({ value: false })';
  }
  if (/^[A-Z]/.test(name)) {
    return 'class StandIn {}';
  }

  return '() => undefined';
}

function standInModule(spec) {
  const names = [...(NAMES.get(spec) || [])];
  const lines = [
    'import { h } from "vue";',
    'const rig = () => globalThis.pageRig || {};',
    'const named = () => new Proxy({}, { get: (_, key) => (typeof key === "string" ? key : undefined) });',
    'const stubComponent = (label) => ({ name: label, inheritAttrs: false, methods: { focus() {} }, render() { return h("rig-stub", { "data-stub": label }, this.$slots.default ? this.$slots.default() : undefined); } });',
  ];

  for (const name of names) {
    if (name === 'default') {
      lines.push(`export default ${ standIn(spec, name) };`);
    } else {
      lines.push(`export const ${ name } = ${ standIn(spec, name) };`);
    }
  }
  if (!names.includes('default')) {
    lines.push('export default {};');
  }

  return lines.join('\n');
}

function findFile(base) {
  for (const ext of ['', '.ts', '.mjs', '.js', '.vue', '/index.ts', '/index.mjs', '/index.js']) {
    const file = base + ext;

    if (fs.existsSync(file) && fs.statSync(file).isFile()) {
      return file;
    }
  }

  return null;
}

function cached(file, text, make) {
  const key = crypto.createHash('sha1').update(file).update('\0').update(text).digest('hex');
  const at = path.join(CACHE, `${ key }.js`);

  try {
    return fs.readFileSync(at, 'utf8');
  } catch {
    const code = make();

    fs.writeFileSync(`${ at }.${ process.pid }`, code);
    fs.renameSync(`${ at }.${ process.pid }`, at);

    return code;
  }
}

function typescript(code, file) {
  return ts.transpileModule(code, {
    fileName:        file,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, useDefineForClassFields: false, experimentalDecorators: true,
    },
  }).outputText;
}

function vueModule(text, file) {
  const { descriptor, errors } = sfc.parse(text, { filename: file });

  if (errors.length) {
    throw new Error(`${ file }: ${ errors[0].message }`);
  }
  const id = crypto.createHash('sha1').update(file).digest('hex').slice(0, 8);
  const lang = descriptor.script?.lang || descriptor.scriptSetup?.lang || 'js';
  let code = 'const _sfc_main = {};';
  let bindings;

  if (descriptor.script || descriptor.scriptSetup) {
    const script = sfc.compileScript(descriptor, {
      id, genDefaultAs: '_sfc_main', inlineTemplate: !!descriptor.scriptSetup, isProd: true,
    });

    code = script.content;
    bindings = script.bindings;
  }
  if (descriptor.template && !descriptor.scriptSetup) {
    const template = sfc.compileTemplate({
      source: descriptor.template.content, filename: file, id, isProd: true, compilerOptions: { bindingMetadata: bindings, isTS: lang === 'ts' },
    });

    if (template.errors.length) {
      throw new Error(`${ file }: ${ template.errors[0].message || template.errors[0] }`);
    }
    code += `\n${ template.code.replace('export function render(', 'function _sfc_render(') }\n_sfc_main.render = _sfc_render;`;
  }
  code += `\n_sfc_main.__file = ${ JSON.stringify(path.relative(PKG, file)) };\nexport default _sfc_main;`;

  return lang === 'ts' ? typescript(code, `${ file }.ts`) : code;
}

const lexer = await import('es-module-lexer');

lexer.initSync();

/** A package file as the hooks compile it, before the require shim. */
function compiled(file) {
  const text = fs.readFileSync(file, 'utf8');

  if (file.endsWith('.vue')) {
    return cached(file, text, () => vueModule(text, file));
  }
  if (file.endsWith('.ts')) {
    return cached(file, text, () => typescript(text, file));
  }

  return text;
}

const exportsKnown = new Map();

/** The names a package module exports, its `export *` included; null when one of them cannot be read. */
function exportsOf(file) {
  if (exportsKnown.has(file)) {
    return exportsKnown.get(file);
  }
  exportsKnown.set(file, null);
  let names = null;

  try {
    const code = compiled(file);
    const [imports, exported] = lexer.parse(code);

    names = new Set(exported.map((e) => e.n));
    for (const imp of imports) {
      if (/^export\s*\*\s*from/.test(code.slice(imp.ss, imp.se)) && imp.n?.startsWith('.')) {
        const target = findFile(path.resolve(path.dirname(file), imp.n));
        const more = target ? exportsOf(target) : null;

        if (!more) {
          names = null;
          break;
        }
        more.forEach((n) => n !== 'default' && names.add(n));
      }
    }
  } catch {
    names = null;
  }
  exportsKnown.set(file, names);

  return names;
}

/**
 * A named import of a package module that the module does not export is undefined, as webpack makes it (with a
 * warning), where node refuses to link: kept out of the import and declared undefined. Each is noted for the rig.
 */
function webpackImports(code, file) {
  let imports;

  try {
    [imports] = lexer.parse(code);
  } catch {
    return code;
  }
  let fixed = code;

  for (const imp of [...imports].reverse()) {
    if (imp.d !== -1 || !imp.n?.startsWith('.')) {
      continue;
    }
    const statement = fixed.slice(imp.ss, imp.se);
    const clause = /^import\s[^'"]*?\{([^}]*)\}/.exec(statement);
    const target = clause ? findFile(path.resolve(path.dirname(file), imp.n.split('?')[0])) : null;
    const names = target && target.startsWith(PKG) ? exportsOf(target) : null;

    if (!names) {
      continue;
    }
    const parts = clause[1].replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '').split(',').map((p) => p.trim()).filter(Boolean);
    const missing = parts.filter((p) => !names.has(p.replace(/^type\s+/, '').split(/\s+as\s+/)[0].trim()));

    if (!missing.length) {
      continue;
    }
    const kept = parts.filter((p) => !missing.includes(p));
    const locals = missing.map((p) => (p.split(/\s+as\s+/)[1] || p).trim());

    (globalThis.pageRigMissingImports ||= []).push(...missing.map((p) => `${ path.relative(PKG, file) }: ${ p } from ${ imp.n }`));
    fixed = `${ fixed.slice(0, imp.ss) }${ statement.replace(`{${ clause[1] }}`, `{ ${ kept.join(', ') } }`) }\n${ locals.map((l) => `const ${ l } = undefined;`).join(' ') }${ fixed.slice(imp.se) }`;
  }

  return fixed;
}

const REQUIRE_SHIM = 'import { createRequire as __rigCreateRequire } from "node:module"; const require = __rigCreateRequire(import.meta.url);\n';

const HELD_AT = [
  ['    throw Object.assign(new Error(ADMIN_ONLY_MESSAGE)', '    globalThis.pageRigHeld?.(method, url);\n'],
  ['  return false;\n}\n', '  globalThis.pageRigHeld?.(\'GET\', path, \'hub\');\n'],
];

/** admin-hold.mjs, telling the rig what it refuses: both of its refusals must be there to be told of. */
function tellsHeld(code) {
  return HELD_AT.reduce((text, [at, tell]) => {
    if (text.split(at).length !== 2) {
      throw new Error(`the page rig no longer finds where admin-hold.mjs refuses: ${ at.trim() }`);
    }

    return text.replace(at, () => tell + at);
  }, code);
}

function withRequire(code) {
  return /\brequire\s*\(/.test(code) && !/\bconst require\b/.test(code) ? REQUIRE_SHIM + code : code;
}

const PKG_URL = pathToFileURL(path.join(PKG, 'index.ts')).href;

registerHooks({
  resolve(specifier, context, next) {
    if (SHELL_OWN.has(specifier)) {
      return { url: pathToFileURL(SHELL_OWN.get(specifier)).href, shortCircuit: true };
    }
    if (STUBBED.test(specifier)) {
      return { url: `rig-stub:${ specifier }`, shortCircuit: true };
    }
    const parent = context.parentURL || '';

    if (parent.startsWith('rig-stub:')) {
      return next(specifier, { ...context, parentURL: PKG_URL });
    }
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && parent.startsWith('file:')) {
      const from = fileURLToPath(parent);

      if (from.startsWith(PKG)) {
        const file = findFile(path.resolve(path.dirname(from), specifier.split('?')[0]));

        if (file) {
          const query = specifier.includes('?') ? `?${ specifier.split('?')[1] }` : '';

          return { url: pathToFileURL(file).href + query, shortCircuit: true };
        }
      }
    }

    try {
      return next(specifier, context);
    } catch (e) {
      // A package's file named without its extension (`lodash/head`), which webpack finds and node's ESM resolver does
      // not: found the way require() finds it.
      if (!/^[@a-z]/i.test(specifier) || !parent.startsWith('file:') || !/MODULE_NOT_FOUND|UNSUPPORTED_DIR_IMPORT/.test(String(e?.code))) {
        throw e;
      }

      return { url: pathToFileURL(createRequire(fileURLToPath(parent)).resolve(specifier)).href, shortCircuit: true };
    }
  },

  load(url, context, next) {
    if (url.startsWith('rig-stub:')) {
      return { format: 'module', source: standInModule(url.slice('rig-stub:'.length)), shortCircuit: true };
    }
    if (!url.startsWith('file:')) {
      return next(url, context);
    }
    const file = fileURLToPath(url.split('?')[0]);

    if (/\.(css|scss|sass|less)$/.test(file)) {
      return { format: 'module', source: 'export default "";', shortCircuit: true };
    }
    if (/\.(svg|png|jpe?g|gif|webp|woff2?|ttf|ico|txt|md|ya?ml)$/.test(file)) {
      const value = JSON.stringify(path.basename(file));

      return { format: 'module', source: `const value = ${ value }; export default value; export { value as "module.exports" };`, shortCircuit: true };
    }
    if (!file.startsWith(PKG) || file.includes(`${ path.sep }node_modules${ path.sep }`)) {
      return next(url, context);
    }
    if (/\.(vue|ts|mjs|js)$/.test(file)) {
      const code = file === path.join(PKG, 'admin-hold.mjs') ? tellsHeld(compiled(file)) : compiled(file);

      return { format: 'module', source: withRequire(webpackImports(code, file)), shortCircuit: true };
    }

    return next(url, context);
  },
});
