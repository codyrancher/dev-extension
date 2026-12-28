// A running tool of the person's own on the Tools page: its button's caret, as SMenu draws one, where a row with
// `divider` is a line and nothing that can be pressed. Stop was one, so a tool could not be stopped from its row.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parse } from '@vue/compiler-sfc';

import { PKG, compile, read } from './sfc-mount-rig.mjs';

const names = [...read('pages/Tools.vue').matchAll(/^import ([\s\S]*?) from '[^']+';$/gm)].flatMap((m) => m[1].match(/\w+/g));
const Tools = compile('pages/Tools.vue', Object.fromEntries(names.map((name) => [name, {}])));
const rows = (row) => Tools.methods.userToolRowOptions.call({ isLeaseEndingSoon: Tools.methods.isLeaseEndingSoon }, row);
const pressed = (row) => rows(row).filter((option) => !option.divider).map((option) => option.id);

test('a running tool can be stopped from its row, whatever its face is', () => {
  const soon = new Date(Date.now() + 5 * 60_000).toISOString();

  assert.deepEqual(pressed({ ready: false }), ['logs', 'stop']);
  assert.deepEqual(pressed({ ready: true, expires: soon }), ['renew', 'open', 'logs', 'stop']);
  assert.deepEqual(pressed({ ready: true, expires: '' }), ['open', 'renew', 'logs', 'stop']);
  assert.deepEqual(rows({ ready: true }).filter((option) => option.divider), [{ divider: true }], 'Stop is set apart by a line of its own');
});

test('every component a page or a part of one draws is one it registers: an unregistered one is an empty element, which was the confirm of a personal tool\'s Stop', () => {
  const missing = fs.readdirSync(PKG, { recursive: true }).filter((file) => file.endsWith('.vue') && !file.includes('node_modules')).flatMap((file) => {
    const { descriptor: { script, template } } = parse(read(file));
    const list = /\n {2}components:\s*\{([\s\S]*?)\}/.exec(script?.content || '');

    if (!list || !template) {
      return [];
    }
    // Vue's own and the router's, which every app has, and the component itself.
    const known = new Set(['Teleport', 'Transition', 'TransitionGroup', 'KeepAlive', 'RouterView', /\n {2}name:\s*'(\w+)'/.exec(script.content)?.[1], ...list[1].match(/\w+/g)]);

    return [...new Set([...template.content.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<([A-Z]\w+)/g)].map((m) => m[1]))].filter((name) => !known.has(name)).map((name) => `${ file }: ${ name }`);
  });

  assert.deepEqual(missing, []);
});
