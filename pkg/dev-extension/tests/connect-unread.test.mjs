// A read of the person's saved connections that failed is not an empty store. Taken for one, a save put the commit
// author and agent credit back to their defaults and forgot the other connections' details, Remove said "Removed" and
// left the token, a refused VPN login blanked the saved one, and My Work asked a connected person to connect GitHub.
//
// connect.ts and setup-status.ts run here as they are, sliced over stubs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  connectionGroups, connectionRow, connectionMetaRead, connectionMetaWrite, connectionHint, connectionKnown, connectionAgentFacts, CONNECTIONS, CONNECTION_ORDER, CONNECTION_META_KEY, CONNECTION_ATTRIBUTION,
} from '../connections.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

/** `names`' declarations out of `file`, types stripped, made over `scope`. */
function load(file, names, scope) {
  const src = read(file);
  const parts = names.map((name) => {
    const at = src.search(new RegExp(`^(export )?(async )?function ${ name }\\(`, 'm'));

    assert.ok(at >= 0, `${ file } has ${ name }`);

    return src.slice(at, src.indexOf('\n}\n', at) + 3).replace(/^export /, '');
  });

  return new Function(...Object.keys(scope), `${ stripTypeScriptTypes(parts.join('\n')) }\nreturn { ${ names.join(', ') } };`)(...Object.values(scope));
}

const SAVED = {
  GH_TOKEN: 'token-one', FIGMA_API_KEY: 'token-two', GIT_NAME: 'Mona Lisa', GIT_EMAIL: 'mona@example.com', AGENT_ATTRIBUTION: 'none',
  [CONNECTION_META_KEY]: JSON.stringify({ github: { identity: '@octocat', checkedAt: '2026-12-01T00:00:00Z' }, figma: { identity: 'Mona', checkedAt: '2026-12-01T00:00:00Z' } }),
};

/** connect.ts's readers and writers over a store that reads as `store`, or throws while it is null. */
function connect(store, more = {}) {
  const writes = [];
  const scope = {
    readSecretStore: async() => {
      if (!store) {
        throw Object.assign(new Error('HTTP 503'), { status: 503 });
      }

      return store;
    },
    saveSecrets:           async(changes) => {
      writes.push(changes);

      return [];
    },
    readTokenEnds:         async() => null,
    forgetSecretStore:     () => {},
    announceSaved:         () => {},
    listCloudCredentials:  async() => [],
    authorNeed:            async() => ({ authorSaved: true, fork: true }),
    connectionMetaRead, connectionMetaWrite, connectionHint, connectionKnown, connectionAgentFacts, CONNECTION_ORDER, CONNECTION_META_KEY, CONNECTION_ATTRIBUTION,
    DEFS:                  CONNECTIONS,
    ...more,
  };

  return { ...load('connect.ts', ['keysSet', 'authorWith', 'saveConnection', 'removeConnection', 'requireAuthor', 'readConnectionStates', 'certEmailMissing'], scope), writes };
}

test('nothing is written from a store that could not be read: a save, a removal and the first fix\'s author', async() => {
  const away = connect(null);

  await assert.rejects(away.saveConnection('github', { GH_TOKEN: 'token-new' }, { identity: '@octocat' }, 'token-new'), /503/, 'the sheet says nothing was saved');
  await assert.rejects(away.removeConnection('github'), /503/, 'and that it could not be removed');
  assert.equal(await away.requireAuthor('octo/app'), true, 'the fix starts all the same');
  assert.deepEqual(away.writes, []);

  const there = connect(SAVED);

  await there.saveConnection('github', { GH_TOKEN: 'token-new' }, { identity: '@octocat' }, 'token-new');
  assert.deepEqual(Object.keys(there.writes[0]).sort(), ['GH_TOKEN', CONNECTION_META_KEY].sort(), 'the author and the credit stand');
  assert.equal(JSON.parse(there.writes[0][CONNECTION_META_KEY]).figma.identity, 'Mona', 'and so do the others\' details');
  await there.removeConnection('github');
  assert.equal(there.writes[1].GH_TOKEN, '');
});

test('a connection that could not be read says so and stays in its place; one that is not set is Not connected', async() => {
  const rows = async(store, facts, opts = {}) => {
    const g = connectionGroups(await connect(store).readConnectionStates(facts), { admin: true, ...opts });

    return { shown: Object.fromEntries([...g.yours, ...g.shared, ...g.lab].map((r) => [r.id, [r.statusText, r.face?.label || '']])), fold: g.fold.map((r) => r.id) };
  };
  const away = await rows(null, { browserUnread: true }, { agentOwn: null });

  assert.deepEqual(away.shown.github, ['Could not be checked', 'Try again']);
  assert.deepEqual(away.shown.figma, ['Could not be checked', 'Try again']);
  assert.deepEqual(away.shown.agent, ['Could not be checked', 'Sign in'], 'its sign-in does not need the read');
  assert.deepEqual(away.shown.browser, ['Could not be checked', 'Try again']);
  assert.deepEqual(away.fold, ['aws'], 'only what was read and is not there');

  // dev-api's list of ends answers though the store did not: what it knows of a token says nothing of whether one is saved.
  const ends = { tokens: { figma: { state: 'refused', checkedAt: '2026-12-02T00:00:00Z', refusedAt: '2026-12-02T00:00:00Z', endsAt: '2026-12-03T00:00:00Z' } } };
  const known = await connect(null, { readTokenEnds: async() => ends }).readConnectionStates({});

  assert.equal(connectionRow('figma', known.figma).statusText, 'Could not be checked');

  const none = await rows({}, { agentClaude: { state: 'signed-out' } });

  assert.deepEqual(none.shown.agent, ['Not signed in', 'Sign in']);
  assert.ok(none.fold.includes('figma'));
});

test('the agent\'s row waits for the first word on its sign-in, with no button', async() => {
  const row = async(claude) => connectionRow('agent', (await connect(SAVED).readConnectionStates({ agentClaude: claude })).agent);
  const early = await row({});

  assert.deepEqual([early.statusText, early.face], ['Checking…', null]);
  assert.equal((await row({ state: 'signed-in', account: 'mona@example.com' })).statusText, 'Connected');
  assert.equal((await row({ state: 'signed-out' })).statusText, 'Not signed in');
  assert.deepEqual([(await row({ state: 'unknown' })).statusText, (await row({ state: 'unknown' })).face.label], ['Could not be checked', 'Sign in']);
  assert.deepEqual([(await row({ state: 'unknown', none: true })).statusText, (await row({ state: 'unknown', none: true })).face.label], ['Not signed in', 'Sign in'], 'no agent of theirs has run');
});

test('the VPN is Connected only while it is up, whatever its last login was', async() => {
  const store = { VPN_USERNAME: 'mona', VPN_PASSWORD: 'p', [CONNECTION_META_KEY]: JSON.stringify({ vpn: { identity: 'mona', checkedAt: '2026-12-01T00:00:00Z' } }) };
  const row = async(facts) => connectionRow('vpn', (await connect(store).readConnectionStates(facts)).vpn);

  assert.deepEqual([(await row({ vpnConnected: true })).statusText, (await row({ vpnConnected: true })).face.label], ['Connected', 'Edit']);
  const down = await row({ vpnConnected: false, vpnWords: 'Needs a login', passed: { vpn: { checkedAt: '2026-12-02T00:00:00Z' } } });

  assert.deepEqual([down.statusText, down.face.label], ['Needs a login', 'Log in']);
});

test('no email saved is known of an empty store, and not of one that could not be read', async() => {
  assert.equal(await connect({}).certEmailMissing(), true);
  assert.equal(await connect(null).certEmailMissing(), null);
  assert.equal(await connect({ LETSENCRYPT_EMAIL: 'mona@example.com' }).certEmailMissing(), false);
});

/** setup-status.ts's readSources over `keys`: a list, or an error to throw. */
function sourcesRig(first, me = { known: true, finish: '', record: { owner: 'u' } }) {
  const src = read('setup-status.ts');
  const at = src.indexOf('function readSources(): Promise<void> {');
  const sources = { keys: null, github: null, workspaces: null, owner: '', read: false };
  const rig = { keys: first, sources, lastRead: () => 0 };
  const made = new Function('sources', 'rig', 'meNow', `
    let reading = null; let lastRead = 0;
    const currentOwner = async() => 'u';
    const setSecretKeys = async() => { if (rig.keys instanceof Error) { throw rig.keys; } return rig.keys; };
    const secretValue = async() => 'token-one';
    const checkSavedGithubToken = async() => ({ login: 'octocat' });
    const installState = { devApiReachable: false, admin: true };
    ${ stripTypeScriptTypes(src.slice(at, src.indexOf('\n}\n', at) + 3)) }
    return { readSources, lastRead: () => lastRead };`)(sources, rig, me);

  return Object.assign(rig, made);
}

const failing = (status) => Object.assign(new Error(`HTTP ${ status }`), { status });

test('setup says nothing until the store was read once, and a later failure changes nothing it said', async() => {
  const rig = sourcesRig(failing(503));

  await rig.readSources();
  assert.deepEqual([rig.sources.read, rig.sources.keys, rig.lastRead()], [false, null, 0], 'not read, and due again');
  rig.keys = ['GH_TOKEN'];
  await rig.readSources();
  assert.deepEqual([rig.sources.read, rig.sources.keys, rig.sources.github.login], [true, ['GH_TOKEN'], 'octocat']);
  rig.keys = failing(500);
  await rig.readSources();
  assert.deepEqual([rig.sources.keys, rig.sources.github.login], [['GH_TOKEN'], 'octocat'], 'still connected');
});

test('a person with no place for a store has nothing saved, which is an answer; not while GET /me is unread', async() => {
  const nowhere = sourcesRig(failing(409), { known: true, finish: '', record: null });

  await nowhere.readSources();
  assert.deepEqual([nowhere.sources.read, nowhere.sources.keys], [true, []]);
  const unread = sourcesRig(failing(409), { known: false, finish: '', record: null });

  await unread.readSources();
  assert.equal(unread.sources.read, false);
  // Before Workbench is up there is no store to read, and setup is what the page has to say.
  assert.match(read('setup-status.ts'), /read: {7}sources\.read \|\| \['needs-consent', 'bootstrapping', 'needs-admin'\]\.includes\(installState\.phase\),/);
});

test('a refused VPN login never blanks what was saved: unread, nothing is written, and the sheet says so', () => {
  const sheet = read('components/connect/ConnectSheet.vue');

  assert.match(sheet, /const before = await readSecretStore\(\);\n/);
  assert.match(sheet, /this\.fail\('Workbench could not check it\. Nothing was saved\. Try again\.', 'error'\);/);
});

test('who draws the sheet follows the pages as they come and go: a page\'s, or the panel\'s own', async() => {
  const { ref, computed } = await import('vue');
  const src = read('connect.ts');
  const at = src.indexOf('const hosts = ');
  const { registerAskHost, askHosted } = new Function('ref', `${ stripTypeScriptTypes(src.slice(at, src.indexOf('\n}\n', src.indexOf('export function askHosted')) + 3)).replace(/^export /gm, '') }\nreturn { registerAskHost, askHosted };`)(ref);
  const panelDraws = computed(() => !askHosted());

  assert.equal(panelDraws.value, true, 'a Rancher page');
  const stop = registerAskHost();

  assert.equal(panelDraws.value, false, 'a Workbench page: its shell draws it');
  stop();
  assert.equal(panelDraws.value, true, 'and back');
});
