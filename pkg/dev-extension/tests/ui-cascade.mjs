// What a ui/ primitive's own styles do to the element it renders, as the cascade decides: its `<style lang="scss"
// scoped>` compiled as the build compiles it, its template rendered by Vue in jsdom, and the declarations that win
// for each property worked out from importance, specificity and order, inside the media queries that hold. Not a
// test file: bar-pulse and ui-switch-description read rules through it, so a test asserts what a person would see
// rather than which class is set.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { parse, compileScript, compileStyle, compileTemplate } from '@vue/compiler-sfc';

export const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const read = (rel) => fs.readFileSync(path.isAbsolute(rel) ? rel : path.join(PKG, rel), 'utf8');
const require = createRequire(import.meta.url);
const ts = require('typescript');

// One document for every primitive: Vue binds to the first one it sees.
if (!globalThis.document) {
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>');

  Object.assign(globalThis, { window: dom.window, document: dom.window.document, Element: dom.window.Element, SVGElement: dom.window.SVGElement });
}

const Vue = await import('vue');

/** A component's own scoped style, compiled with `scope` as its mark; nothing for a component with none. */
export function styleOf(file, scope) {
  const { descriptor } = parse(read(file), { filename: path.basename(file) });

  if (!descriptor.styles.length) {
    return '';
  }
  const out = compileStyle({
    source: descriptor.styles[0].content, filename: path.basename(file), id: scope, scoped: true, preprocessLang: 'scss',
  });

  assert.deepEqual(out.errors, [], `${ file }'s style compiles`);

  return out.code;
}

/**
 * A primitive from its .vue file (`file`, relative to the package or absolute), under its own scope mark `name`:
 * `render(props, slots)` mounts it and answers its root with the mark set, `sheet` is its compiled style in the page,
 * and `component` is what another primitive imports. `deps` answers its imports, by the path it imports.
 */
export function primitive(file, name, deps = {}) {
  const scope = `data-v-${ name }`;
  const { descriptor } = parse(read(file), { filename: path.basename(file) });
  const script = compileScript(descriptor, { id: name, genDefaultAs: '_sfc_main' });
  const code = ts.transpileModule(`${ script.content }\nexport default _sfc_main;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText.replace(/^import\s+([\s\S]*?)\s+from\s+["']([^"']+)["'];?$/gm, (_, what, from) => `const ${ what.replace(/\s+as\s+/g, ': ') } = __dep(${ JSON.stringify(from) });`)
    .replace('export default _sfc_main;', 'return _sfc_main;');
  // eslint-disable-next-line no-new-func
  const component = new Function('__dep', code)((from) => {
    assert.ok(from in deps, `${ file } imports ${ from }`);

    return deps[from];
  });
  const template = compileTemplate({
    source: descriptor.template.content, filename: path.basename(file), id: name, scoped: true, compilerOptions: { mode: 'function', scopeId: scope },
  });

  // eslint-disable-next-line no-new-func
  component.render = new Function('Vue', template.code)(Vue);
  component.__scopeId = scope;
  const style = document.createElement('style');

  style.textContent = styleOf(file, scope);
  document.head.appendChild(style);

  return {
    component,
    sheet: style.sheet,
    scope,
    render(props = {}, slots = undefined) {
      const host = document.createElement('div');

      document.body.appendChild(host);
      const app = Vue.createApp({ render: () => Vue.h(component, props, slots) });

      app.directive('clean-tooltip', {});
      app.mount(host);

      return host.firstElementChild;
    },
  };
}

/** The two specificities' sum, or which is the greater, as `Array.sort` asks. */
const plus = (a, b) => a.map((n, i) => n + b[i]);
const bySpecificity = (a, b) => b[0] - a[0] || b[1] - a[1] || b[2] - a[2];

/**
 * How specific a compiled selector is: ids, then classes, attributes and pseudo-classes, then types. `:is(...)`,
 * `:not(...)` and `:has(...)` count as the most specific of their own list, and `:where(...)` as nothing.
 */
export function specificity(selector) {
  let inner = [0, 0, 0];
  let flat = selector;

  for (let m; (m = flat.match(/:(is|not|has|where)\(/));) {
    let end = m.index + m[0].length;

    for (let depth = 1; depth; end++) {
      depth += flat[end] === '(' ? 1 : flat[end] === ')' ? -1 : 0;
    }
    if (m[1] !== 'where') {
      inner = plus(inner, selectors(flat.slice(m.index + m[0].length, end - 1)).map(specificity).sort(bySpecificity)[0]);
    }
    flat = flat.slice(0, m.index) + flat.slice(end);
  }

  return plus(inner, [
    (flat.match(/#[\w-]+/g) || []).length,
    (flat.match(/\.[\w-]+|\[[^\]]*\]|:(?!:)[\w-]+/g) || []).length,
    (flat.replace(/\[[^\]]*\]|\([^)]*\)/g, '').match(/(?:^|[\s>+~])[a-z][\w-]*/gi) || []).length,
  ]);
}

/** Whether a media query holds for `env` (`width`, `reducedMotion`, `hover`); one it does not know is a failure. */
function holds(media, env) {
  return media.split(/\s+and\s+/).every((part) => {
    const [, feature, value] = part.match(/^\(([\w-]+):\s*([\w-]+)\)$/) || [];

    if (feature === 'max-width') {
      return env.width <= parseInt(value, 10);
    }
    if (feature === 'min-width') {
      return env.width >= parseInt(value, 10);
    }
    if (feature === 'prefers-reduced-motion') {
      return env.reducedMotion === (value === 'reduce');
    }
    if (feature === 'hover') {
      return env.hover === (value === 'hover');
    }
    throw new Error(`a media query this rig does not read: ${ media }`);
  });
}

/** Whether declaration `a` beats `b`: important first, then specificity, then the later one. */
function outranks(a, b) {
  return ((Number(a.important) - Number(b.important)) || (a.specific[0] - b.specific[0]) || (a.specific[1] - b.specific[1]) || (a.specific[2] - b.specific[2]) || (a.order - b.order)) > 0;
}

/** A selector list's selectors, split at its own commas and not at those inside `:has(...)` or `:not(...)`. */
function selectors(list) {
  const out = [''];
  let depth = 0;

  for (const ch of list) {
    depth += ch === '(' ? 1 : ch === ')' ? -1 : 0;
    if (ch === ',' && !depth) {
      out.push('');
    } else {
      out[out.length - 1] += ch;
    }
  }

  return out.map((sel) => sel.trim());
}

/** Shorthands that set a longhand this rig is asked about. */
const LONGHAND = { background: 'background-color', padding: 'padding-inline-start' };

/**
 * What wins for each property on `el` from `sheet`: `{ value, important }` by property name. `background` counts as
 * `background-color`; `padding` as its start side when it has one value or two. `env.pseudo` lists the states jsdom
 * cannot put an element in (`hover`, `focus-visible`) that it is in.
 */
export function computed(el, sheet, env) {
  const won = {};
  const pseudo = env.pseudo || [];
  let order = 0;

  el.setAttribute('data-pseudo', pseudo.join(' '));
  const visit = (rules) => {
    for (const rule of rules) {
      if (rule.media) {
        if (holds(rule.media.mediaText, env)) {
          visit(rule.cssRules);
        }
        continue;
      }
      if (!rule.selectorText || !rule.style) {
        continue;
      }
      const specific = selectors(rule.selectorText).filter((sel) => el.matches(sel.replace(/:(hover|focus-visible)(?![\w-])/g, '[data-pseudo~="$1"]'))).map(specificity).sort(bySpecificity)[0];

      order++;
      if (!specific) {
        continue;
      }
      for (let i = 0; i < rule.style.length; i++) {
        const prop = rule.style[i];
        let value = rule.style.getPropertyValue(prop).trim();
        let name = prop;

        if (prop === 'padding') {
          const parts = value.split(/\s+(?![^(]*\))/);

          name = 'padding-inline-start';
          value = parts.length === 4 ? parts[3] : parts[parts.length > 1 ? 1 : 0];
        } else if (LONGHAND[prop]) {
          name = LONGHAND[prop];
        }
        const entry = {
          value, important: rule.style.getPropertyPriority(prop) === 'important', specific, order,
        };

        if (!won[name] || outranks(entry, won[name])) {
          won[name] = entry;
        }
      }
    }
  };

  visit(sheet.cssRules);

  return won;
}
