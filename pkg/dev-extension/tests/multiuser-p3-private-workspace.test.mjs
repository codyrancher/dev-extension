// Multi-user phase 3, P3.10 (designs/multi-user/phase3-plan.md 2.9; spec N3.1, N3.4): the private workspace kind. A
// record in its person's namespace and a folder in their home, and nothing else; its conversations are `h-<name>-<n>`,
// made by sessions.sh in the person's own pod and run in `/workspace/<name>/work` with no tunnel; only its person
// lists or uses one. dev-api/private-workspaces.mjs, its wiring in server.mjs, conversation-id.mjs's third base,
// sessions.sh's and agents-api's halves, and both listings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  privateWorkspaceBody, privateWorkspaceList, privateWorkspaceListPath, privateWorkspaceAsked, privateWorkspaceOwnsId, privateWorkspaceName,
  PRIVATE_WORKSPACE_HOOKS, PRIVATE_WORKSPACE_PREFIX, PRIVATE_WORKSPACE_KIND,
} from '../dev-api/private-workspaces.mjs';
import {
  parseConversationId, buildConversationId, conversationProject, conversationPrivate, isProjectConversationId, isDrawerConversationId,
  privateConversationBase, isConversationId,
} from '../conversation-id.mjs';
import { personIdOf, personIdNamespace } from '../person-id.mjs';
import { PERSON_RECORD_MOUNTS } from '../dev-api/person-record.mjs';
import { agentsListingRow } from '../dev-api/agents-listing.mjs';
import { foldConversation } from '../agent-conversations.mjs';
import { conversationRequest } from '../dev-api/workspace-setup.mjs';
import { uiAggDevApiAllowed } from '../ui-aggregator-api/dev-api-writes.mjs';
import { UI_AGG_STREAM_ROUTES } from '../ui-aggregator-api/streams.mjs';
import { execCallKey } from '../call-counter.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const server = read('dev-api/server.mjs');

function slice(name, src = server) {
  const start = src.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = src.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `no ${ name }`);

  return src.slice(start, end + 2);
}

const A = { owner: 'local---u-a', userId: 'u-a', agentPod: 'dev-agents/agent' };
const C = { owner: 'local---u-c', userId: 'u-c', agentPod: '' };

/**
 * server.mjs's private workspace functions, run against a cluster and a node folder of the test's: what they ask of
 * Kubernetes, and what they make on the node. `caller` is who personHere answers.
 */
function rig({ caller = C, records = [] } = {}) {
  const calls = [];
  const made = [];
  const owned = [];
  const k8s = async(p, init = {}) => {
    calls.push({ path: p, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
    if (init.method === 'POST') {
      return {};
    }
    if (p.includes('?labelSelector=')) {
      return { items: records };
    }
    const found = records.find((r) => p === `/api/v1/namespaces/${ r.metadata.namespace }/configmaps/${ r.metadata.name }`);

    if (!found) {
      throw Object.assign(new Error('404'), { status: 404 });
    }

    return found;
  };
  // dev-api reads the adopted pod's home read-only (N=41): anything it tries on the node is recorded and refused.
  const erofs = (dir) => Object.assign(new Error(`EROFS: read-only file system, mkdir '${ dir }'`), { code: 'EROFS' });
  const fsStub = {
    promises: {
      mkdir: async(dir, opts) => {
        made.push([dir, opts?.mode]);
        throw erofs(dir);
      },
      chown: async(dir, uid, gid) => {
        owned.push([dir, uid, gid]);
        throw erofs(dir);
      },
    },
  };
  const source = [
    slice('failure'), slice('agentRootOf'), 'const privateHooksMade = new Set();', slice('privateHooksEnsure'), slice('privateMine'), slice('privateOwn'),
    'return { privateHooksEnsure, privateMine, privateOwn };',
  ].join('\n');
  const fns = new Function(
    'fs', 'k8s', 'personHere', 'personIdOf', 'personIdNamespace', 'listingPodOf', 'privateWorkspaceBody', 'privateWorkspaceList', 'privateWorkspaceListPath',
    'PRIVATE_WORKSPACE_HOOKS', 'PRIVATE_WORKSPACE_PREFIX', 'PERSON_RECORD_UID', 'PERSON_RECORD_MOUNTS', 'AGENT_ROOT', 'console', source,
  )(
    fsStub, k8s, async() => caller, personIdOf, personIdNamespace, (p) => (p.agentPod ? '' : p.owner), privateWorkspaceBody, privateWorkspaceList,
    privateWorkspaceListPath, PRIVATE_WORKSPACE_HOOKS, PRIVATE_WORKSPACE_PREFIX, 1000, PERSON_RECORD_MOUNTS, '/agent-workspace', { error: () => {} },
  );

  return {
    ...fns, calls, made, owned,
  };
}

test('N3.1: the hooks workspace is a ConfigMap with the label in its person\'s namespace, and nothing else: no namespace, pod, AppInstance or folder', async() => {
  const r = rig();

  await r.privateHooksEnsure(C);
  await r.privateHooksEnsure(C);
  assert.deepEqual(r.calls.map((c) => `${ c.method } ${ c.path }`), ['POST /api/v1/namespaces/dev-u-u-c/configmaps'], 'one write, once, and only a ConfigMap');
  const body = r.calls[0].body;

  assert.equal(body.kind, 'ConfigMap');
  assert.deepEqual([body.metadata.namespace, body.metadata.name], ['dev-u-u-c', 'workspace-hooks']);
  assert.equal(body.metadata.labels['dev.rancher.io/kind'], 'private-workspace');
  assert.deepEqual(body.data.tree, '/workspace/hooks/work');
  // The tree is the pod's to make, as the panes' user (state-api.mjs privateTreeMade): dev-api touches no folder.
  assert.deepEqual([r.made, r.owned], [[], []]);
  // N=41: the adopted person, whose home dev-api mounts read-only, gets the record all the same.
  const a = rig({ caller: A });

  await a.privateHooksEnsure(A);
  assert.deepEqual(a.calls.map((c) => `${ c.method } ${ c.path }`), ['POST /api/v1/namespaces/dev-u-u-a/configmaps']);
  assert.deepEqual((await a.privateMine({})).workspaces, [], 'listed from the record alone (none in this cluster yet)');
  assert.equal(a.calls[1].path, privateWorkspaceListPath('u-a'));
  // Mutation: make the record in dev-system - the namespace assertions fail.
  // Mutation: the old order, the tree made in the home first - EROFS throws before the POST, and A has no record.
});

test('N=41: the pod makes a private workspace\'s tree as the panes\' user, before any pane starts in it, and takes back one root made', (t) => {
  const api = read('seed/agent/state-api.mjs');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'private-tree-'));

  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const made = (uid) => {
    const chowned = [];
    const fsWrap = { mkdirSync: fs.mkdirSync, chownSync: (dir, u, g) => chowned.push([path.relative(home, dir), u, g]) };
    const fn = new Function('fs', 'AGENT_ROOT', 'PANE_UID', 'process', `${ slice('privateTreeMade', api) }\nreturn privateTreeMade;`)(
      fsWrap, home, 1000, { getuid: () => uid },
    );

    return { fn, chowned };
  };
  // As root, as agents-api runs in the pod: both folders made, and both the panes' user's.
  const root = made(0);

  root.fn('hooks');
  assert.ok(fs.statSync(path.join(home, 'hooks/work')).isDirectory());
  assert.deepEqual(root.chowned, [['hooks', 1000, 1000], ['hooks/work', 1000, 1000]]);
  assert.equal(fs.statSync(path.join(home, 'hooks')).mode & 0o777, 0o700);
  // D's tree (N=41): `hooks` made by root before, with `work` in it. Both are handed back, nothing is lost.
  fs.writeFileSync(path.join(home, 'hooks/work/keep'), 'x');
  const again = made(0);

  again.fn('hooks');
  assert.deepEqual(again.chowned, [['hooks', 1000, 1000], ['hooks/work', 1000, 1000]]);
  assert.equal(fs.readFileSync(path.join(home, 'hooks/work/keep'), 'utf8'), 'x');
  // Not root: made as this process's user, which is the panes' own, and nothing to hand back.
  const plain = made(1000);

  plain.fn('notes');
  assert.equal(fs.statSync(path.join(home, 'notes/work')).uid, process.getuid());
  assert.deepEqual(plain.chowned, []);
  // Any other conversation has no tree.
  const none = made(0);

  none.fn('');
  assert.deepEqual(none.chowned, []);
  // Before shell.sh, whose `mkdir -p` as root left `hooks` root's: at a pane start and at a terminal.
  const start = slice('paneStart', api);

  assert.ok(start.indexOf('privateTreeMade(own)') > 0 && start.indexOf('privateTreeMade(own)') < start.indexOf('shell.sh'));
  const upgrade = slice('terminalUpgrade', api);

  assert.ok(upgrade.indexOf('privateTreeMade(ids.conversationPrivate') > 0 && upgrade.indexOf('privateTreeMade(ids.conversationPrivate') < upgrade.indexOf('openTerminal('));
  // Mutation: drop the chown - the root rows fail. Mutation: make it after shell.sh's start - the order fails.
});

test('the hooks workspace is made the first time the person\'s pod starts, and before a private workspace is listed or used', () => {
  const apply = slice('personPodApply');

  assert.match(apply, /if \(start \|\| restart\) \{[\s\S]*await privateHooksEnsure\(person\)\.catch\(/);
  assert.ok(apply.indexOf('privateHooksEnsure(person)') < apply.indexOf('personPodActions('), 'before the pod is sent');
  assert.match(slice('privateMine'), /await privateHooksEnsure\(person\)/);
  assert.match(slice('privateOwn'), /await privateHooksEnsure\(person\)/);
});

test('only its person lists it: the caller\'s own namespace, never every namespace, whoever the caller is', async() => {
  const rec = (userId, name) => privateWorkspaceBody(userId, name, '2026-12-11T00:00:00Z');
  // An administrator: the list is still theirs alone, and a record of someone else's a list hands back is not.
  const r = rig({ caller: { ...A, admin: true }, records: [rec('u-a', 'hooks'), rec('u-c', 'hooks'), rec('u-a', 'notes')] });
  const { workspaces } = await r.privateMine({});

  assert.deepEqual(workspaces, [
    { name: 'hooks', tree: '/workspace/hooks/work', made: '2026-12-11T00:00:00Z' },
    { name: 'notes', tree: '/workspace/notes/work', made: '2026-12-11T00:00:00Z' },
  ]);
  const lists = r.calls.filter((c) => c.method === 'GET');

  assert.deepEqual(lists.map((c) => c.path), [`/api/v1/namespaces/dev-u-u-a/configmaps?labelSelector=${ encodeURIComponent('dev.rancher.io/kind=private-workspace') }`]);
  // Mutation: list it for an administrator (every namespace, `/api/v1/configmaps?labelSelector=`) - fails.
});

test('the list keeps only records that are what they say: own namespace, the label, named for their name', () => {
  const good = privateWorkspaceBody('u-c', 'hooks', 't');
  const renamed = { ...good, metadata: { ...good.metadata, name: 'workspace-other' } };
  const unlabeled = { ...good, metadata: { ...good.metadata, labels: {} } };
  const elsewhere = { ...good, metadata: { ...good.metadata, namespace: 'dev-u-u-a' } };

  assert.deepEqual(privateWorkspaceList([good, renamed, unlabeled, elsewhere, null], 'u-c').map((w) => w.name), ['hooks']);
  assert.deepEqual(privateWorkspaceList([good], 'not an id'), []);
  assert.equal(privateWorkspaceBody('u-c', 'Bad_Name'), null);
  assert.equal(privateWorkspaceBody('', 'hooks'), null);
  assert.equal(privateWorkspaceListPath(''), '');
  assert.deepEqual(PRIVATE_WORKSPACE_KIND, { key: 'dev.rancher.io/kind', value: 'private-workspace' });
  assert.equal(`${ PRIVATE_WORKSPACE_PREFIX }${ PRIVATE_WORKSPACE_HOOKS }`, 'workspace-hooks');
});

test('a conversation is started only in one of the caller\'s own: a name they have, asked alone', async() => {
  assert.equal(privateWorkspaceAsked({}), '');
  assert.equal(privateWorkspaceAsked({ private: '' }), '');
  assert.equal(privateWorkspaceAsked({ private: 'hooks' }), 'hooks');
  assert.throws(() => privateWorkspaceAsked({ private: '../x' }), (e) => e.status === 400);
  assert.throws(() => privateWorkspaceAsked({ private: 'hooks', workspace: 'lte-a' }), (e) => e.status === 400);
  assert.equal(privateWorkspaceName('a'.repeat(41)), '');

  const r = rig({ records: [privateWorkspaceBody('u-c', 'hooks', 't'), privateWorkspaceBody('u-a', 'notes', 't')] });

  await r.privateOwn(C, 'hooks');
  await assert.rejects(r.privateOwn(C, 'notes'), (e) => e.status === 404, 'A\'s is not C\'s to use');
  assert.ok(r.calls.filter((c) => c.method === 'GET').every((c) => c.path.startsWith('/api/v1/namespaces/dev-u-u-c/')));

  const create = slice('conversationCreate');

  assert.match(create, /const own = ask\.private \|\| '';/);
  assert.equal(conversationRequest({ private: 'hooks' }).private, 'hooks');
  assert.equal('private' in conversationRequest({}), false, 'a request that names none has the shape it had');
  assert.throws(() => conversationRequest({ private: 'hooks', workspace: 'lte-a' }), (e) => e.status === 400);
  assert.match(create, /if \(own\) \{\n\s+if \(!person\?\.owner\) \{\n\s+throw failure\(403,[^\n]+\n\s+\}\n\s+await privateOwn\(person, own\);\n\s+\}/);
  assert.ok(create.indexOf('await privateOwn(person, own)') < create.indexOf('await newConversation('));
  assert.match(create, /launch, own, machine,\n\s+\}\);/);
  assert.match(create, /const asked = !ask\.workspace && !own && !onMachine && locationSlug/);
  assert.match(server, /\['GET', \/\^\\\/me\\\/private-workspaces\$\/, async\(m, url, body, req\) => privateMine\(req\), 'p:me'\],/);
});

test('agents-api is asked for an `h-` id, and one it did not make so (an older agents-api) is ended, not kept', () => {
  const made = slice('newConversation');

  assert.match(made, /workspace, location, title, \.\.\.\(own \? \{ private: own \} : \{\}\),/);
  assert.match(made, /if \(own && !privateWorkspaceOwnsId\(own, made\.id\)\) \{\n\s+await endHeldConversation\(made\.id\)/);
  assert.ok(privateWorkspaceOwnsId('hooks', 'h-hooks-1'));
  assert.ok(privateWorkspaceOwnsId('hooks', 'h-hooks_from-here-12'));
  for (const id of ['agent-1', 'p-hooks-1', 'h-hooks-x-1', 'h-hooksx-1', 'h-hooks_-1', 'h-hooks']) {
    assert.equal(privateWorkspaceOwnsId('hooks', id), false, id);
  }
});

test('`h-hooks-1` never parses as a workspace\'s, and all three bases go both ways', () => {
  const ids = [
    ['agent-3', 'drawer', '', ''],
    ['agent_pr-1-review-4', 'drawer', '', ''],
    ['p-lte-pr-19630-1', 'project', 'lte-pr-19630', ''],
    ['p-h-hooks-2', 'project', 'h-hooks', ''],
    ['h-hooks-1', 'private', '', 'hooks'],
    ['h-hooks_shell-vue-l12-5', 'private', '', 'hooks'],
  ];

  for (const [id, kind, project, own] of ids) {
    const parsed = parseConversationId(id);

    assert.equal(parsed.kind, kind, id);
    assert.equal(conversationProject(id), project, id);
    assert.equal(conversationPrivate(id), own, id);
    assert.equal(isDrawerConversationId(id), kind === 'drawer', id);
    // And back: the base and the location make the id again.
    assert.equal(`${ parsed.base }${ parsed.location ? `_${ parsed.location }` : '' }-${ parsed.ordinal }`, id);
  }
  assert.equal(isProjectConversationId('hooks', 'h-hooks-1'), false);
  assert.equal(isProjectConversationId('h-hooks', 'h-hooks-1'), false);
  assert.equal(`${ privateConversationBase('hooks') }-1`, 'h-hooks-1');
  assert.equal(buildConversationId('lte-a', '', 1), 'p-lte-a-1');
  assert.equal(buildConversationId('', '', 2), 'agent-2');
  // A drawer or workspace id parses exactly as before: no new key on it.
  assert.deepEqual(Object.keys(parseConversationId('p-lte-a-1')), ['id', 'kind', 'base', 'project', 'location', 'line', 'ordinal']);
  for (const bad of ['h--1', 'h-Hooks-1', 'h-hooks_-1', 'x-hooks-1']) {
    assert.equal(isConversationId(bad), false, bad);
  }
  // dev-api's routes and agents-api take the third base too (and dev-api's a machine workspace's, tests/machines-b3).
  assert.match(read('dev-api/conv-route.mjs'), /export const CONV_ID_PATTERN = '\(agent\(\?:_\[a-z0-9-\]\+\)\?-\\\\d\+\|\[phm\]-/);
  assert.match(server, /^const CONVERSATION_ID = new RegExp\(`\^\$\{ CONV_ID_PATTERN \}\$`\);/m);
  assert.equal(server.match(/\|p-\[a-z0-9-\]\+\(\?:_/g), null, 'no route left that takes only a workspace\'s');
  assert.match(read('seed/agent/state-api.mjs'), /^const CONVERSATION = \/\^\(agent\(\?:_\[a-z0-9-\]\+\)\?-\\d\+\|\[phm\]-/m);
});

/** sessions.sh in a folder of its own, as tests/housekeeping.test.mjs runs it. */
function sessions(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'private-sessions-'));
  const w = path.join(dir, 'w');

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(w, 'sessions'), { recursive: true });
  const script = read('seed/agent/sessions.sh')
    .replace(/^if \[ "\$\(id -u\)" = 0 \]; then[\s\S]*?^fi$/m, '')
    .replace('SESSIONS=/workspace/sessions', `SESSIONS=${ w }/sessions`)
    .replace('AGENT_HOME=/workspace/.home', `AGENT_HOME=${ w }/.home`)
    .replace('IMAGES=/workspace/.images', `IMAGES=${ w }/.images`)
    .replace('PANES=/workspace/.panes', `PANES=${ w }/.panes`);

  fs.writeFileSync(path.join(dir, 'sessions.sh'), script, { mode: 0o755 });

  return (...args) => spawnSync('/bin/sh', [path.join(dir, 'sessions.sh'), ...args], { encoding: 'utf8' });
}

test('sessions.sh makes `h-<name>-<n>` for `private:<name>`, lists it apart, and keeps it apart from a workspace of a like name', (t) => {
  const run = sessions(t);
  const id = (...args) => run('new', ...args).stdout.trim().split('\n').pop();

  assert.equal(id('private:hooks'), 'h-hooks-1');
  assert.equal(id('private:hooks', 'from-here'), 'h-hooks_from-here-2');
  assert.equal(id('h-hooks'), 'p-h-hooks-1', 'a workspace named h-hooks is a workspace');
  assert.equal(id('hooks'), 'p-hooks-1');
  assert.equal(id(), 'agent-1');
  assert.equal(run('new', 'private:Bad').status, 2);
  assert.equal(run('new', 'private:-x').status, 2);
  const listed = (who) => run('list', who).stdout.split('\n').map((l) => l.split('\t')[0]).filter(Boolean).sort();

  assert.deepEqual(listed('private:hooks'), ['h-hooks-1', 'h-hooks_from-here-2']);
  assert.deepEqual(listed('hooks'), ['p-hooks-1']);
  assert.deepEqual(listed('h-hooks'), ['p-h-hooks-1']);
  // Mutation: base `p-` for a private one - the first assertion fails.
});

test('agents-api runs its pane in the tree, with no tunnel, everywhere it says where a pane is', async() => {
  const api = read('seed/agent/state-api.mjs');
  const ids = await import('../conversation-id.mjs');
  const privateWorkdir = new Function(`${ slice('privateWorkdir', api) }\nreturn privateWorkdir;`)();

  assert.equal(privateWorkdir(ids, 'h-hooks-1'), '/workspace/hooks/work');
  assert.equal(privateWorkdir(ids, 'agent-1'), '');
  assert.equal(privateWorkdir(ids, 'p-hooks-1'), '');
  assert.equal(privateWorkdir({ conversationProject: ids.conversationProject }, 'h-hooks-1'), '', 'an older conversation-id.mjs: the drawer\'s place');
  // The pane start, the terminal, the fork and the reads that run in its directory.
  assert.match(slice('paneStart', api), /: \[privateWorkdir\(ids, id\) \|\| '\/workspace\/conversations', '\/workspace\/\.home', 'start', \.\.\.\(cli \? \[''\] : \[\]\)\];/);
  assert.match(slice('openTerminal', api), /: \[own \|\| '\/workspace\/conversations', '\/workspace\/\.home', mode\];/);
  assert.match(api, /id, project: ids\.conversationProject\(id\), own: privateWorkdir\(ids, id\),/);
  assert.match(api, /const workdir = project \? `\/workspaces\/\$\{ project \}\/dashboard` : own \|\| '\/workspace\/conversations';/);
  assert.match(api, /privateWorkdir\(lib, out\.id\) !== own/, 'a fork stays in its private workspace');
  assert.match(slice('paneWorkdir', api), /`\$\{ AGENT_ROOT \}\/\$\{ own \? `\$\{ own \}\/work` : 'conversations' \}`/);
  // The new route asks sessions.sh with `private:<name>` (or a machine workspace's `machine:<name>`), and refuses a body that names both.
  assert.match(api, /runWrite\(\['new', place \? `machine:\$\{ place\.workspace \}` : out\.private \? `private:\$\{ out\.private \}` : out\.workspace, out\.location\]\)/);
});

test('both listings say a private workspace\'s conversation is its own kind, with no workspace', () => {
  const row = agentsListingRow({ id: 'h-hooks-1', state: 'idle' });

  assert.deepEqual([row.kind, row.workspace], ['private', '']);
  assert.equal(agentsListingRow({ id: 'agent-1' }).kind, 'drawer');
  const { record } = foldConversation(new Map(), {
    id: 'h-hooks-1', born: '2026-12-11T00:00:00.000Z', title: '', cli: 'claude',
  }, null, { at: 0, now: 0 });

  assert.deepEqual([record.kind, record.workspace], ['private', '']);
});

test('the aggregator passes a private workspace\'s conversation on, as it does a workspace\'s and the drawer\'s', () => {
  const ids = ['h-hooks-1', 'h-hooks_from-here-12', 'p-lte-a-1', 'agent-3'];

  for (const id of ids) {
    assert.ok(uiAggDevApiAllowed('PATCH', `/conversations/${ id }`), id);
    assert.ok(uiAggDevApiAllowed('DELETE', `/conversations/${ id }`), id);
    for (const verb of ['start', 'rest', 'type', 'keys', 'thinking', 'image', 'fork', 'queue', 'context']) {
      assert.ok(uiAggDevApiAllowed('POST', `/conversations/${ id }/${ verb }`), `${ id } ${ verb }`);
    }
    assert.ok(uiAggDevApiAllowed('DELETE', `/conversations/${ id }/queue`), id);
    // The page's terminal and chat sockets, with and without an ask in the path.
    for (const kind of ['terminal', 'chat']) {
      assert.match(`/conversations/${ id }/${ kind }`, UI_AGG_STREAM_ROUTES[kind].route);
      assert.match(`/conversations/${ id }/${ kind }/AbC_1-2`, UI_AGG_STREAM_ROUTES[kind].route);
    }
  }
  // Still no other base, and nothing that only looks like one.
  for (const id of ['x-hooks-1', 'h-hooks', 'h--1', 'H-hooks-1']) {
    assert.equal(uiAggDevApiAllowed('POST', `/conversations/${ id }/rest`), false, id);
    assert.doesNotMatch(`/conversations/${ id }/terminal`, UI_AGG_STREAM_ROUTES.terminal.route, id);
  }
  // Mutation: `p-` alone in dev-api-writes.mjs's `:c` - the h- writes are refused. In streams.mjs's id - its sockets.
});

test('the call counter counts a private workspace\'s pane start as one kind of call, not a row per conversation', () => {
  assert.equal(execCallKey('dev-u-u-c', ['/bin/sh', '/seed/shell.sh', 'h-hooks-1', '/workspace/hooks/work']), execCallKey('dev-u-u-c', ['/bin/sh', '/seed/shell.sh', 'h-hooks_here-7', '/workspace/hooks/work']));
  assert.match(execCallKey('dev-agents', ['/bin/sh', '/seed/shell.sh', 'h-hooks-1', '/workspace/hooks/work']), / shell\.sh <conversation>$/);
  // Mutation: `p-` alone in call-counter.mjs - the key carries the id, one row per conversation.
});
