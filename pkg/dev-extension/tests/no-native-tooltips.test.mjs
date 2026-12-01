/**
 * No browser tooltips: every hover text in the extension is Workbench's own (`v-clean-tooltip`), never a
 * native `title` attribute or an SVG `<title>` (the person, 2026-12-01). A `title` reaches the page three
 * ways, and each is closed here: written on a native element, passed to a component that does not take
 * it as a prop (so it falls through onto the component's root), or set from script on an element.
 * Components that take `title` as a heading (Section, DevModal) are fine: it is a prop there.
 *
 * `node --test pkg/dev-extension/tests/*.test.mjs`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'tests', 'dist', 'dist-pkg', '.cache'].includes(entry.name)) {
      continue;
    }
    const full = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      walk(full, out);
    } else {
      out.push(full);
    }
  }

  return out;
}

const files = walk(ROOT);
const vue = files.filter((f) => f.endsWith('.vue'));
const rel = (f) => path.relative(ROOT, f);

/** The text from `open` to its matching close, from index `at` (which is at `open`). */
function balanced(text, at, open = '{', close = '}') {
  let depth = 0;

  for (let i = at; i < text.length; i++) {
    if (text[i] === open) {
      depth++;
    } else if (text[i] === close && --depth === 0) {
      return text.slice(at + 1, i);
    }
  }

  return '';
}

/** Whether a component file declares a `title` prop: an options-API `props` block, or `defineProps<{ … }>`. */
function takesTitle(text) {
  const blocks = [];

  for (const m of text.matchAll(/\n {2}props: \{\n/g)) {
    blocks.push(balanced(text, m.index + m[0].indexOf('{')));
  }
  for (const m of text.matchAll(/defineProps<\{/g)) {
    blocks.push(balanced(text, m.index + m[0].length - 1));
  }

  return blocks.some((b) => /(^|\n)\s*title\??\s*:/.test(b));
}

/** Component names the templates use, to their files: each .vue by its own name, and ui/base/index.ts's aliases. */
const byName = new Map(vue.map((f) => [path.basename(f, '.vue'), f]));
const index = fs.readFileSync(path.join(ROOT, 'ui', 'base', 'index.ts'), 'utf8');

for (const [, name, from] of index.matchAll(/export \{ default as (\w+) \} from '([^']+)'/g)) {
  byName.set(name, path.join(ROOT, 'ui', 'base', `${ from }`));
}

const NATIVE = new Set('a abbr article aside b button code dd div dl dt em figure footer form h1 h2 h3 h4 h5 h6 header i img input label li main nav ol p pre section select small span strong sub sup svg table tbody td textarea th thead tr ul router-link component'.split(' '));

/** Every element in a template given a `title`, as `{ tag, file }`. */
function titled() {
  const out = [];

  for (const file of vue) {
    const text = fs.readFileSync(file, 'utf8');
    const start = text.indexOf('<template>');
    const end = text.lastIndexOf('</template>');

    if (start < 0 || end < 0) {
      continue;
    }
    for (const m of text.slice(start, end).matchAll(/<([A-Za-z][\w-]*)((?:[^<>"']|"[^"]*"|'[^']*')*)>/g)) {
      if (/(^|\s)(:|v-bind:)?title=/.test(m[2])) {
        out.push({ tag: m[1], file });
      }
    }
  }

  return out;
}

test('no native element is given a title; an iframe\'s is its name, not a tooltip', () => {
  const found = titled().filter(({ tag }) => NATIVE.has(tag)).map(({ tag, file }) => `<${ tag }> in ${ rel(file) }`);

  assert.deepEqual(found, [], 'use v-clean-tooltip instead');
});

test('every component given a title takes it as a prop, so it never falls through onto its root', () => {
  const memo = new Map();
  const found = [];

  for (const { tag, file } of titled()) {
    if (NATIVE.has(tag) || tag === 'iframe') {
      continue;
    }
    const source = byName.get(tag);

    if (!source) {
      continue; // Rancher's own components, resolved at runtime: none is given a title today.
    }
    if (!memo.has(source)) {
      memo.set(source, takesTitle(fs.readFileSync(source, 'utf8')));
    }
    if (!memo.get(source)) {
      found.push(`<${ tag }> in ${ rel(file) }`);
    }
  }

  assert.deepEqual(found, [], 'give the component a title prop drawn with v-clean-tooltip, as ui/base/UiText.vue does');
});

test('no SVG <title> and no title set from script', () => {
  const svgTitles = vue.filter((f) => /<title[\s>]/.test(fs.readFileSync(f, 'utf8').replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')))
    .map(rel);
  const scripted = files.filter((f) => /\.(m?js|ts|vue)$/.test(f) && !/\.generated\./.test(f))
    // An element's, by the names elements go by here; a data object's `title` (live-menu.mjs's view) is not one.
    .filter((f) => /\b(button|btn|el|element|node|link|anchor|span|div|icon|img|svg|target|wrap)\.title\s*=[^=]|setAttribute\(\s*['"]title['"]/.test(fs.readFileSync(f, 'utf8').replace(/\/\/.*$/gm, '')))
    .map(rel);

  assert.deepEqual(svgTitles, []);
  assert.deepEqual(scripted, [], 'a button built in script gets the tooltip directive\'s own hook (md-popout.mjs)');
});

test('calmer tooltips: nothing bound on a screen that cannot hover, and an update with the same text does nothing', async() => {
  const { calmTooltips, sameTip } = await import('../ui/tooltip-calm.mjs');
  const calls = [];
  const directive = {
    mounted(el, b) {
      calls.push(['mounted', b.value]); el.__tooltipOptions__ = { content: b.value };
    },
    updated(el, b) {
      calls.push(['updated', b.value]);
    },
  };
  let touch = true;

  calmTooltips(directive, () => touch);
  calmTooltips(directive, () => touch); // once only
  const phone = {};

  directive.mounted(phone, { value: 'Open' });
  directive.updated(phone, { value: 'Open', oldValue: 'Open' });
  assert.deepEqual(calls, [], 'a tap is not a hover: a phone gets no tooltip at all');

  touch = false;
  const desk = {};

  directive.mounted(desk, { value: 'Open' });
  directive.updated(desk, { value: 'Open', oldValue: 'Open' });
  directive.updated(desk, { value: { content: 'Open', placement: 'top' }, oldValue: { content: 'Open', placement: 'top' } });
  directive.updated(desk, { value: 'Close', oldValue: 'Open' });
  assert.deepEqual(calls, [['mounted', 'Open'], ['updated', 'Close']], 'a render that changes nothing leaves a shown tooltip alone');
  assert.equal(sameTip(undefined, null), true);
});

test('the shell calms the app\'s tooltip before anything under it binds one, and no text box carries a tooltip', () => {
  const shell = fs.readFileSync(path.join(ROOT, 'ui', 'layout', 'AppShell.vue'), 'utf8');

  assert.match(shell, /created\(\) \{\n[^}]*calmAppTooltips\(this\.\$\?\.appContext\?\.directives\);/);
  // A field is focused while typed in, and a focused field's tooltip was rebuilt on every keystroke.
  const boxes = titled().filter(({ tag }) => ['UiTextarea', 'UiInput', 'textarea', 'input'].includes(tag)).map(({ tag, file }) => `<${ tag }> in ${ rel(file) }`);

  assert.deepEqual(boxes, []);
});
