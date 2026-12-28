// Settings' Rancher card when the cloud credentials could not be read: that is not having none, which is what it said.
import test from 'node:test';
import assert from 'node:assert/strict';

import { compile, read } from './sfc-mount-rig.mjs';

const names = [...read('pages/Settings.vue').matchAll(/^import ([\s\S]*?) from '[^']+';$/gm)].flatMap((m) => m[1].match(/\w+/g));

test('cloud credentials that could not be read are not none', async() => {
  let fail = true;
  const quiet = Object.fromEntries(['setSecretKeys', 'readPrefs', 'readTeam', 'readMe', 'readAgentDefaults', 'readAgentChoices'].map((name) => [name, async() => ({})]));
  const Settings = compile('pages/Settings.vue', {
    ...Object.fromEntries(names.map((name) => [name, {}])), ...quiet,
    readTeam:             async() => [],
    devSettings:          () => ({}),
    listCloudCredentials: async() => {
      if (fail) {
        throw new Error('away');
      }

      return [{ id: 'c-1', name: 'one', propagate: true }, { id: 'c-2', name: 'two' }];
    },
  });
  const page = { credsSaved: [], credentials: [], $nextTick: () => {}, applyFocusTarget() {} };

  await Settings.methods.refresh.call(page);
  assert.equal(Settings.computed.credsMeta.call(page), 'Your cloud credentials could not be read. Reload the page to try again.');
  fail = false;
  await Settings.methods.refresh.call(page);
  assert.equal(Settings.computed.credsMeta.call(page), '1 of 2 of your cloud credentials go into your new Ranchers');
});
