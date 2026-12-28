// An administrator says why they start, pause or delete somebody else's workspace, in a header. A phone types a curly
// quote by itself, which no header takes: the page threw, and nothing was sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routeGuardAdminReason } from '../dev-api/route-guard.mjs';
import { moduleOf } from './module-of.mjs';

const { adminReasonHeaders } = moduleOf('api-members.ts', {}, ['adminReasonHeaders']);

/** The page's three acts, and what dev-api reads as the reason of each request, by its header alone and as a whole. */
function acts() {
  const read = [];
  const service = moduleOf('workspace-service.ts', {
    adminReasonHeaders,
    ROOM_PREVIEW:       '',
    reactive:           (o) => o,
    versionedStore:     () => ({ take() {} }),
    forgetPod:          () => {},
    workspaceNamespace: (name) => `dev-${ name }`,
    devApi:             async(path, init) => {
      const headers = Object.fromEntries(new Headers(init.headers));

      read.push([`${ init.method } ${ path }`, routeGuardAdminReason({ headers }), JSON.parse(init.body || '{}').reason]);

      return {};
    },
  }, ['startWorkspaceVia', 'setWorkspaceRunningVia', 'deleteWorkspaceVia']);

  return { read, service };
}

for (const reason of ['The project ended', 'It’s stuck — sorry …', 'Voilà\nsecond line 🙂', '100% full']) {
  test(`dev-api reads ${ JSON.stringify(reason) } as it was typed`, async() => {
    const { read, service } = acts();

    await service.startWorkspaceVia('lte-issue-101', 'wait', reason);
    await service.setWorkspaceRunningVia('lte-issue-101', false, { reason });
    await service.deleteWorkspaceVia('lte-issue-101', true, reason);
    assert.deepEqual(read, [
      ['POST /workspaces/lte-issue-101/running', reason, reason], ['POST /workspaces/lte-issue-101/running', reason, reason], ['DELETE /workspaces/lte-issue-101?tree=1', reason, reason],
    ]);
  });
}

test('one\'s own workspace needs no reason, and none is sent', async() => {
  const { read, service } = acts();

  await service.setWorkspaceRunningVia('lte-issue-101', false);
  await service.deleteWorkspaceVia('lte-issue-101');
  assert.deepEqual(read.map(([, header, body]) => [header, body]), [['', undefined], ['', undefined]]);
});
