// A running tool of the person's own on the Tools page: its button's caret, as SMenu draws one, where a row with
// `divider` is a line and nothing that can be pressed. Stop was one, so a tool could not be stopped from its row.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parse } from '@vue/compiler-sfc';

import { PKG, compile, read } from './sfc-mount-rig.mjs';

const names = [...read('pages/Tools.vue').matchAll(/^import ([\s\S]*?) from '[^']+';$/gm)].flatMap((m) => m[1].match(/\w+/g));
const Tools = compile('pages/Tools.vue', {
  ...Object.fromEntries(names.map((name) => [name, {}])),
  // tools.ts's, which needs the page's build: its `noRoom` before its `problem`.
  toolComing: (tool) => (tool.noRoom ? 'There is no room for it right now.' : tool.problem || 'Starting…'),
});
const rows = (row) => Tools.methods.userToolRowOptions.call({ isLeaseEndingSoon: Tools.methods.isLeaseEndingSoon }, row);
const pressed = (row) => rows(row).filter((option) => !option.divider).map((option) => option.id);

test('a running tool can be stopped from its row, whatever its face is', () => {
  const soon = new Date(Date.now() + 5 * 60_000).toISOString();

  assert.deepEqual(pressed({ ready: false }), ['logs', 'stop']);
  assert.deepEqual(pressed({ ready: true, expires: soon }), ['renew', 'open', 'logs', 'stop']);
  assert.deepEqual(pressed({ ready: true, expires: '' }), ['open', 'renew', 'logs', 'stop']);
  assert.deepEqual(rows({ ready: true }).filter((option) => option.divider), [{ divider: true }], 'Stop is set apart by a line of its own');
});

test('a personal tool that keeps failing says so and why on its card, with Q94 tones and button faces (V111, Q94)', () => {
  const mkPage = (inst, line = null) => ({
    ...Tools.methods,
    userToolBadge:        () => null,
    toolLine:             () => line,
    hooksState:           { adminOffBy: '' },
    userToolsAccess:      { allowed: true },
    allowedUserToolImages: [],
    busy:                 '',
    atUserToolCeiling:    false,
    runningUserTools:     inst ? [{ kind: 'u-notes', personal: true, ...inst }] : [],
  });
  const hook = { id: 'notes', scope: 'personal' };
  const drawn = (inst, line = null) => {
    const { label, tone, lineState, why } = mkPage(inst, line).personalToolRuntimeBadge(hook);

    return { label, tone, lineState, why };
  };
  const crashProblem = 'It keeps stopping as it starts. Its last line: “Error: no port”';
  const tooLongProblem = 'It can\'t start: “env.SCRIPT” is too long. Put its text under “files” and update it.';

  assert.deepEqual(drawn({ ready: false, problem: crashProblem }), {
    label: 'Failing', tone: 'error', lineState: 'error', why: crashProblem,
  });
  assert.deepEqual(drawn({ ready: false, noRoom: true }), {
    label: 'Waiting for room', tone: 'waiting', lineState: 'waiting', why: 'There is no room for it right now. It starts by itself when there is.',
  });
  assert.deepEqual(drawn({ ready: false }), { label: 'Starting', tone: 'muted', lineState: undefined, why: undefined });
  assert.deepEqual(drawn({ ready: true }), { label: 'Running', tone: 'done', lineState: undefined, why: undefined });
  assert.deepEqual(drawn({ ready: false, problem: crashProblem, removing: true }), { label: 'Stopping', tone: 'muted', lineState: undefined, why: undefined });
  assert.deepEqual(drawn(null), { label: 'Stopped', tone: 'idle', lineState: undefined, why: undefined });

  // Q94 button face follows the state: "It keeps stopping" -> Logs; too long / missing / image -> Edit; "Waiting for room" -> Stop; Stop stays in the caret.
  const crashPage = mkPage({ ready: false, problem: crashProblem });

  assert.deepEqual(crashPage.userToolSectionFace(hook), { id: 'logs', label: 'Logs', disabled: false });
  assert.deepEqual(crashPage.userToolSectionOptions(hook).map((o) => o.id), ['logs', 'stop', 'edit', 'turn-off']);

  const editPage = mkPage({ ready: false, problem: tooLongProblem });

  assert.deepEqual(editPage.userToolSectionFace(hook), { id: 'edit', label: 'Edit', disabled: false });
  assert.deepEqual(editPage.userToolSectionOptions(hook).map((o) => o.id), ['edit', 'stop', 'logs', 'turn-off']);

  const roomPage = mkPage({ ready: false, noRoom: true });

  assert.deepEqual(roomPage.userToolSectionFace(hook), { id: 'stop', label: 'Stop', disabled: false });
  assert.deepEqual(roomPage.userToolSectionOptions(hook).map((o) => o.id), ['stop', 'logs', 'edit', 'turn-off']);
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
