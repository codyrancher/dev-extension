// A workspace inside a sentence is its title, in quotes: a title is often a sentence itself. On the Tools page's line about
// a tool an administrator stopped, and where My Work asks before it deletes a workspace and says that it did.
import test from 'node:test';
import assert from 'node:assert/strict';

import { deleteQuestionWith } from '../workspace-holds.mjs';
import { identityQuoted, identityTitle } from '../workspace-identity.mjs';
import {
  Vue, compile, flush, mount, read, stub,
} from './sfc-mount-rig.mjs';

const names = (file) => [...read(file).matchAll(/^import ([\s\S]*?) from '[^']+';$/gm)].flatMap((m) => m[1].match(/\w+/g));
const blanks = (file) => Object.fromEntries(names(file).map((name) => [name, {}]));
const text = (el) => el.textContent.replace(/\s+/g, ' ').trim();

test('Tools: the line about a tool an administrator stopped quotes the workspace\'s title', async() => {
  const file = 'pages/Tools.vue';
  const { methods } = compile(file, {
    ...blanks(file), identityQuoted, workspaceTitle: identityTitle, knownStatus: (name) => (name === 'lte-issue-1' ? { title: 'Menu stays open' } : null),
  });
  const source = read(file);
  const from = source.indexOf('<UiStatusLine\n              v-if="latestAdminStopFor(hook)"');
  const line = source.slice(from, source.indexOf('</UiStatusLine>', from) + '</UiStatusLine>'.length);

  assert.ok(from > 0);
  const Line = compile(file, { ...blanks(file) }, `<script>\nexport default {};\n</script>\n<template>\n${ line }\n</template>`);
  const said = async(workspace, personal = false) => {
    const page = mount(() => Vue.h({
      ...Line,
      components: { UiStatusLine: stub('UiStatusLine') },
      data:       () => ({ hook: { id: 'notes' } }),
      methods:    {
        ...methods, isPersonalTool: () => personal, formatStopTime: () => '', latestAdminStopFor: () => ({ by: 'Alex', workspace, reason: 'It was in the way.' }),
      },
    }));

    await flush();
    const answer = text(page.host);

    page.unmount();

    return answer;
  };

  assert.equal(await said('lte-issue-1'), 'Alex stopped the one running for “Menu stays open”: “It was in the way.”');
  assert.equal(await said('lte-issue-2'), 'Alex stopped the one running for “issue-2”: “It was in the way.”');
  assert.equal(await said('', true), 'Alex stopped it: “It was in the way.”');
});

test('My Work: a merged pull request\'s workspace is asked about, and said to be deleted, by its title', async() => {
  const file = 'components/home/widgets/NextUpWidget.vue';
  const home = { workspaces: [{ name: 'lte-issue-7', title: '' }, { name: 'lte-pr-9', title: 'Load a page at a time' }] };
  const asker = 'components/home/DeleteWorkspace.vue';
  const holdsAsked = [];
  const { methods: { remove } } = compile(asker, {
    UiDialog: {}, ask: {}, deleteQuestionWith, deleteWorkspace: async() => {}, devApiSaid: () => false,
    // Loaded on the press, which a test has no bundler for.
    workspaceTools: {
      workspaceHolds: async(...args) => {
        holdsAsked.push(args);

        return { known: true };
      },
    },
  }, read(asker).replace("await import('../../workspace-tools')", 'workspaceTools'));
  const { methods } = compile(file, {
    ...blanks(file), home, identityQuoted, identityTitle, taskDone: () => {}, defineAsyncComponent: () => ({}), reactive: Vue.reactive,
  });
  const said = async(workspace) => {
    const at = [];
    const dialog = {
      askQuestion: async(question) => {
        at.push(question.title);

        return true;
      },
    };

    await methods.deleteWorkspaceOf.call({
      errors:     {},
      data:       { statuses: { 'lte-issue-7': { title: 'Menu stays open' } } },
      $refs:      { remover: { remove: (...args) => remove.apply(dialog, args) } },
      settle:     (item, words) => at.push(words),
      clear:      () => {},
      notice:     (words) => at.push(words),
      focusAfter: () => {},
    }, { key: 'k', workspace, repo: 'acme/app', number: 7 });

    return at;
  };

  assert.deepEqual(await said('lte-issue-7'), ['Delete the workspace “Menu stays open”?', '✓ Deleted Menu stays open', 'The workspace “Menu stays open” is deleted.']);
  assert.deepEqual(await said('lte-pr-9'), ['Delete the workspace “Load a page at a time”?', '✓ Deleted Load a page at a time', 'The workspace “Load a page at a time” is deleted.']);
  assert.deepEqual(holdsAsked[0], ['lte-issue-7', { repo: 'acme/app', pr: 7 }], 'what it holds is read by its name');
});
