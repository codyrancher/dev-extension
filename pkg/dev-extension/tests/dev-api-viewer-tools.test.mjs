// A viewer of a workspace is shown what runs in it and given no way in: its service proxy answers them 403, so an Open
// link built from it could only fail. The two real routes, as the owner, a collaborator and a viewer.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { toolStripPassword, toolLimitsFrom } from '../tool-limits.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(root, 'dev-api/server.mjs'), 'utf8');
const OWNER = 'local---user-a';
const ns = (kind, user) => ({ metadata: { name: `dev-lte-one-${ kind }`, labels: { tool: kind, of: 'lte-one', ...(user ? { user: 'true' } : {}) } } });
const NAMESPACES = { items: [ns('rancher'), ns('u-notes', true)] };
const INSTANCE = { metadata: { name: 'lte-one', labels: { 'dev.rancher.io/owner': OWNER } } };

const fnOf = (head) => server.slice(server.indexOf(head), server.indexOf('\n}\n', server.indexOf(head)) + 2);

/** The handler of the route whose table entry starts with `entry`, over `scope`. */
function handler(entry, scope) {
  const at = server.indexOf(entry);
  const from = server.indexOf('async(m, url, body, req) =>', at);
  const code = server.slice(from, server.indexOf('\n  }, \'p:', from) + 4);

  assert.ok(at > 0, `${ entry } is a route`);

  return new Function('scope', `with (scope) { ${ ['function viewerTool(', 'async function toolNamespacesNow(', 'async function workspaceRoleOf('].map(fnOf).join('\n') } return (${ code }); }`)(scope); // eslint-disable-line no-new-func
}

function scopeFor(role, unread = {}) {
  const tool = (kind) => ({
    kind, workspace: 'lte-one', running: true, ready: true, proxy: `/k8s/proxy/${ kind }/`, login: { username: 'admin', password: 'FAKE' }, userTool: kind.startsWith('u-'),
  });

  return new Proxy({
    kubeList:                    (key) => (key === 'instances' ? { items: [INSTANCE] } : NAMESPACES),
    personOf:                    async() => ({ owner: role === 'owner' ? OWNER : 'local---user-b' }),
    routeGuard:                  { caller: async() => ({ admin: false }) },
    toolLimitsFrom,
    toolStripPassword,
    devSettings:                 () => ({}),
    LABEL_TOOL:                  'tool',
    LABEL_TOOL_OF:               'of',
    userToolIsPersonalNamespace: () => false,
    userToolIsKind:              (kind) => kind.startsWith('u-'),
    userToolOwnerDisplayName:    async() => 'Fake Owner',
    projectMembersState:         { current: {} },
    projectMembersCallerRole:    () => role,
    installationRead:            async() => INSTANCE,
    failure:                     (status, message) => Object.assign(new Error(message), { status }),
    podTool:                     async(ws, kind) => tool(kind),
    toolsOf:                     async() => [tool('rancher')],
    userToolsForWorkspace:       async() => [tool('u-notes')],
    // Nothing waits for room here: tests/capacity*.test.mjs hold what a waiting tool answers.
    capacity:                    { who: async() => null, toolsOf: () => [], toolAnswer: (t) => t, toolWaits: async() => null, slowedNote: () => '' },
    ...unread,
  }, { has: (t, k) => k in t });
}

for (const [entry, m] of [["['GET', /^\\/tools$/", []], ["['GET', /^\\/tools\\/([a-z0-9-]+)$/", ['', 'lte-one']]]) {
  test(`${ entry.slice(9, -1) }: a viewer sees each tool with no proxy to open; the owner and a collaborator keep it`, async() => {
    for (const [role, open] of [['owner', true], ['collaborator', true], ['viewer', false]]) {
      const { tools } = await handler(entry, scopeFor(role))(m, null, null, {});

      assert.deepEqual(tools.map((t) => t.kind), ['rancher', 'u-notes'], `${ role } sees what runs`);
      assert.deepEqual(tools.map((t) => !!t.proxy), [open, open], role);
    }
  });
}

test('who can\'t be told is not answered as the owner, with the Rancher tool\'s password', async() => {
  const no = () => Promise.reject(new Error('timed out'));

  for (const unread of [{ routeGuard: { caller: no } }, { installationRead: no }]) {
    await assert.rejects(handler("['GET', /^\\/tools\\/([a-z0-9-]+)$/", scopeFor('viewer', unread))(['', 'lte-one'], null, null, {}), { status: 503 });
  }
});
