// The shares an agent made, for the Static site sheet. A list that could not be read came back empty, so somebody who
// may not read it was told that nothing is shared yet.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const source = stripTypeScriptTypes(readFileSync(new URL('../previews.ts', import.meta.url), 'utf8'));
const body = /export (async function agentShares\([\s\S]*?\n\})\n/.exec(source)[1];
const agentShares = new Function('APP_INSTANCE', 'RANCHER_SHARE_APP', 'LABEL_CLUSTER', `return ${ body };`)('appinstance', 'rancher-share', 'cluster');
const share = (name, app = 'rancher-share') => ({ metadata: { name }, spec: { app, values: { host: `${ name }.example.com` } } });

test('a list that cannot be read is not an empty one', async() => {
  const refused = { dispatch: async() => { throw new Error('Unknown schema for type: appinstance'); } };

  await assert.rejects(agentShares(refused, 'lte-issue-14'), /Unknown schema/);
});

test('a list that was read is the workspace\'s own shares, and none when it has none', async() => {
  const store = { dispatch: async() => [share('share-lte-issue-14-storybook'), share('share-lte-issue-149-drawer'), share('share-lte-issue-14-other', 'lte-workspace')] };

  assert.deepEqual((await agentShares(store, 'lte-issue-14')).map((s) => [s.suffix, s.url]), [['storybook', 'https://share-lte-issue-14-storybook.example.com']]);
  assert.deepEqual(await agentShares(store, 'lte-issue-15'), []);
});
