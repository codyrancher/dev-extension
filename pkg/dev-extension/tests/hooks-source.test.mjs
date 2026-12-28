// A hook's source as its author writes it: ordinary Vue and ordinary ES modules. Each form here was saved as valid and
// then failed in the tab, or, for the CSS, was drawn without its rule.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { evaluateHookModule, parseSfc, scopeHookCss } from '../hooks/runtime.ts';

const vue = { ref: (value) => ({ value }), computed: () => 'computed' };
const other = "export default function fmt() { return 'default'; }\nexport const helper = 'helper';";
const run = (source) => evaluateHookModule({ id: 'm', kind: 'module', source }, {
  vue, api: {}, modules: { other: { id: 'other', kind: 'module', source: other } },
}).exports;

test('a slot or a v-if inside the template does not end it', () => {
  const inner = '<Card>\n  <template #title>Title</template>\n  <template v-if="a > 1"><b>ready</b></template>\n  <p>after</p>\n</Card>';

  assert.equal(parseSfc(`<template>\n${ inner }\n</template>\n<script>export default {};</script>`).template, inner);
  assert.equal(parseSfc('<template><div><template #x/></div></template>').template, '<div><template #x/></div>');
});

test('the ES module forms an author reaches for run', () => {
  assert.deepEqual(run("import Vue, { ref } from 'vue';\nexport default { made: ref(1), whole: Boolean(Vue) };").default, { made: { value: 1 }, whole: true });
  assert.deepEqual(run("import {\n  ref,\n  computed as c,\n} from 'vue'\nimport './other'\nexport default [typeof ref, c()]").default, ['function', 'computed']);
  assert.equal(run("import fmt from './other';\nexport default fmt();").default, 'default');
  assert.deepEqual(Object.keys(run("const a = 1;\nconst b = 2;\nexport { a, b as c };")), ['a', 'c']);
  assert.equal(run("export { helper as h } from './other';").h, 'helper');
  assert.equal(run("export * from './other';").helper, 'helper');
  assert.equal(typeof run('export class Store {}').Store, 'function');
});

test('what a module exports is still a name of its own', () => {
  const { next, double } = run('export let count = 1;\nexport function next() { count += 1; return count; }\nexport const double = () => next() * 2;');

  assert.equal(next(), 2);
  assert.equal(double(), 6);
});

test('a hook from when a default import was the whole module still reads it', () => {
  assert.equal(run("import fmt from './other';\nexport default fmt.default() + fmt.helper;").default, 'defaulthelper');
});

test('rules inside @media are scoped, and its condition is left alone', () => {
  const scope = '[data-hook-scope="h"]';

  assert.equal(scopeHookCss('@media (max-width: 760px) {\n  .a { color: red }\n}', 'h'), `@media (max-width: 760px) {\n  ${ scope } .a { color: red }\n}`);
  assert.equal(scopeHookCss('@media print{.a{color:red}}', 'h'), `@media print{${ scope } .a {color:red}}`);
  assert.equal(scopeHookCss('@supports (display: grid) { .g { a: b } }', 'h'), `@supports (display: grid) { ${ scope } .g { a: b } }`);
});

test('only a rule\'s selectors are scoped: not a comma inside one, a comment, a string, a nested rule or @keyframes', () => {
  const scope = '[data-hook-scope="h"]';

  assert.equal(scopeHookCss('.a:is(.b, .c) { x: y }', 'h'), `${ scope } .a:is(.b, .c) { x: y }`);
  assert.equal(scopeHookCss('/* one, two */ .a { b: c }', 'h').trim(), `${ scope } .a { b: c }`);
  assert.equal(scopeHookCss('.a { content: "}" } .b { c: d }', 'h'), `${ scope } .a { content: "}" } ${ scope } .b { c: d }`);
  assert.equal(scopeHookCss('.a { &:hover { color: red } }', 'h'), `${ scope } .a { &:hover { color: red } }`);
  assert.equal(scopeHookCss('@keyframes spin { from { a: b } to { c: d } } .t, .u { a: b }', 'h'), `@keyframes spin { from { a: b } to { c: d } } ${ scope } .t, ${ scope } .u { a: b }`);
  assert.equal(scopeHookCss(':root { --x: 1 } @import url("a.css");', 'h'), `${ scope } { --x: 1 } @import url("a.css");`);
});
