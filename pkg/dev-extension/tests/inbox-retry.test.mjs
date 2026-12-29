// Try again in the bell. A row that is fixed leaves the list by itself, so "Done" was only ever read on one that was
// not: Workbench's service still down, with "Done" on its button.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { reactive } from '@vue/runtime-core';
import * as items from '../inbox-items.mjs';
import * as state from '../inbox-state.mjs';

const ts = createRequire(import.meta.url)('typescript');

let made = 0;

/** inbox.ts, with what it imports taken from `given` by name; a name not given is a function that answers nothing. */
async function inbox(given) {
  const js = ts.transpileModule(fs.readFileSync(new URL('../inbox.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
    .replace(/^import\s*\{([^}]*)\}\s*from\s*'[^']+';$/gm, (whole, names) => names.split(',').map((n) => n.trim()).filter(Boolean).map((n) => {
      const [name, local = name] = n.split(/\s+as\s+/);

      return `const ${ local } = globalThis.__inboxGiven.${ name } ?? (() => undefined);`;
    }).join('\n'));

  assert.doesNotMatch(js, /^import\b/m, 'every import is given');
  globalThis.__inboxGiven = given;

  // Its number makes each a module of its own: the same text again would be the first one, with what that was given.
  return import(`data:text/javascript;base64,${ Buffer.from(`${ js }\n// ${ ++made }`).toString('base64') }`);
}

test('Try again says Done only when the row it is on is gone, and otherwise that it is still broken', async() => {
  const install = { checked: true, phase: 'ready', devApiReachable: false, admin: true, steps: [] };
  let back = false;
  const bell = await inbox({
    ...items,
    ...state,
    reactive,
    installState:       install,
    probeDevApiHealth:  async() => {
      install.devApiReachable = back;
    },
    releaseNotice:      {},
    meNow:              { record: null },
    updates:            {},
    updatesView:        () => null,
    ANNOUNCEMENTS:      [],
    OUR_VERSION:        '0.0.1',
    subscribeNow:       () => () => {},
  });
  const row = { id: 'dev-api', action: { id: 'retry', label: 'Try again' } };

  bell.inboxState.ready = true;
  await assert.rejects(bell.runInboxAction(row), /^Error: Still not working\. This goes away by itself once it does\.$/);
  assert.ok(bell.inboxState.view.shown.some((one) => one.id === 'dev-api'), 'the row is still there to say it on');

  back = true;
  assert.equal(await bell.runInboxAction(row), true);
  assert.ok(!bell.inboxState.view.shown.some((one) => one.id === 'dev-api'));
});

test('an item whose own word after a press is another than "Still not working" says that one', async() => {
  const rules = { id: 'service-policies', group: 'blocking', title: 'The rules.', fp: 'one', action: { id: 'retry', label: 'Try again' } };
  let listed = [];
  const bell = await inbox({
    ...items, ...state, reactive, inboxItems: () => listed, installState: { steps: [] }, releaseNotice: {}, meNow: { record: null }, updates: {}, updatesView: () => null, ANNOUNCEMENTS: [], OUR_VERSION: '0.0.2', subscribeNow: () => () => {},
  });

  bell.inboxState.ready = true;
  listed = [{ ...rules, retried: 'Tried again.' }];
  await assert.rejects(bell.runInboxAction(rules), /^Error: Tried again\.$/);
  // Refused again in that same press: the item that is listed now has no such word, whatever the one pressed had.
  listed = [rules];
  await assert.rejects(bell.runInboxAction({ ...rules, retried: 'Tried again.' }), /^Error: Still not working\./);
  listed = [];
  assert.equal(await bell.runInboxAction(rules), true);
});
