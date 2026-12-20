// A component compiled and mounted in jsdom, for the footer status tests (2026-12-20): the SFC's own script and
// template, its imports replaced by what the test hands it. The window is jsdom's, set before Vue loads, and the
// globals stay for the file's tests.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { parse, compileTemplate } from '@vue/compiler-sfc';

export const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://example.test/', pretendToBeVisual: true });

globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.Element = dom.window.Element;
globalThis.Node = dom.window.Node;
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.SVGElement = dom.window.SVGElement;
globalThis.localStorage = dom.window.localStorage;
globalThis.sessionStorage = dom.window.sessionStorage;

export const Vue = await import('vue');

/** The component in `file`, its imports' names bound to `deps` (a name it imports and `deps` lacks fails here). */
export function compile(file, deps, source = read(file)) {
  const { descriptor } = parse(source, { filename: path.basename(file) });
  const imports = descriptor.script.content.match(/^import[\s\S]*?from '[^']+';$/gm) || [];
  const names = imports.flatMap((line) => {
    const inner = /\{([\s\S]*)\}/.exec(line);
    const head = /^import\s+(\w+)/.exec(line);

    return [
      ...(head && head[1] !== 'type' ? [head[1]] : []),
      ...(inner ? inner[1].split(',').map((n) => n.trim().split(/\s+as\s+/).pop()).filter(Boolean) : []),
    ];
  });

  for (const name of names) {
    assert.ok(name in deps, `${ file } imports ${ name }, which the test does not give it`);
  }
  const script = descriptor.script.content.replace(/^import[\s\S]*?from '[^']+';$/gm, '').replace('export default', 'return');
  const component = new Function(...Object.keys(deps), script)(...Object.values(deps));
  const { code, errors } = compileTemplate({
    source: descriptor.template.content, filename: path.basename(file), id: path.basename(file), compilerOptions: { mode: 'function' },
  });

  assert.deepEqual(errors, []);
  component.render = new Function('Vue', code)(Vue);

  return component;
}

/** A stub that draws its default slot in a div carrying its attributes, and its other slots after it. */
export function stub(name, { tag = 'div', slots = [] } = {}) {
  return {
    name,
    inheritAttrs: false,
    render() {
      return Vue.h(tag, { 'data-stub': name, ...this.$attrs }, [
        ...slots.map((slot) => this.$slots[slot]?.()).flat().filter(Boolean),
        ...(this.$slots.default?.() || []),
      ]);
    },
  };
}

/** Mount `render` on a fresh host; `unmount` takes it and everything it teleported away. */
export function mount(render, { directives = ['clean-tooltip'] } = {}) {
  const host = document.createElement('div');

  document.body.appendChild(host);
  const app = Vue.createApp({ render });

  for (const name of directives) {
    app.directive(name, {});
  }
  const vm = app.mount(host);

  return {
    host,
    vm,
    unmount() {
      app.unmount();
      host.remove();
    },
  };
}

/** Every microtask Vue has queued, and the ones they queue. */
export async function flush(times = 4) {
  for (let i = 0; i < times; i++) {
    await Vue.nextTick();
    await Promise.resolve();
  }
}

export function key(target, name, init = {}) {
  const event = new window.KeyboardEvent('keydown', {
    key: name, bubbles: true, cancelable: true, ...init,
  });

  target.dispatchEvent(event);

  return event;
}

/** A pointer arriving or leaving: jsdom has no PointerEvent, so an Event with the pointer's type on it. */
export function pointer(target, type, pointerType = 'mouse') {
  const event = new window.Event(type, { bubbles: false });

  Object.defineProperty(event, 'pointerType', { value: pointerType });
  target.dispatchEvent(event);
}

export function click(target, detail = 1) {
  target.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, detail }));
}

export function press(target) {
  target.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
}
