// An administrator's reason for removing somebody's access, stopping their agent or deleting their data goes in a header.
// A header takes no curly quote, dash or line break: `fetch` threw, and nothing was sent (V62).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routeGuardAdminReason } from '../dev-api/route-guard.mjs';
import { moduleOf } from './module-of.mjs';

test('a reason with a curly quote in it is sent, and dev-api reads it as it was typed', async() => {
  const sent = [];
  const calls = moduleOf('api-members.ts', {
    DEV_API:  '/dev-api',
    devFetch: async(url, init) => {
      // What the browser does with them: it refuses a character a header cannot carry.
      sent.push(routeGuardAdminReason({ headers: Object.fromEntries(new Headers(init.headers)) }));
    },
  }, ['removePersonAccess', 'stopPersonAgent', 'removePersonData']);

  for (const reason of ['The project ended', 'It’s stuck — again', '100% of the disk\nis full']) {
    for (const call of Object.values(calls)) {
      await call('u-kai', reason);
    }
    assert.deepEqual(sent.splice(0), [reason, reason, reason]);
  }
});
