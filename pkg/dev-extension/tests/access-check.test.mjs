// What the access gate asks (api-members.ts checkAccess). Without the role Kubernetes refuses the request itself, so a
// removal, who did it and why are read from the person's own record, which they may still read (V60).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as record from '../me-record.mjs';
import { moduleOf } from './module-of.mjs';

const refused = (status) => Object.assign(new Error('no'), { status });
const person = (fields) => ({ data: { 'person.json': JSON.stringify({ userId: 'u-kai', ...fields }) } });
const REMOVED = person({ state: 'removed', removedByName: 'Alex Chen', removedReason: 'The project ended' });

/** checkAccess over what each read answers; `asked` is what it read. */
function check(answers, userId = 'u-kai') {
  const asked = [];
  const { checkAccess } = moduleOf('api-members.ts', {
    ...record,
    DEV_API:         '/dev-api',
    DEFAULT_CLUSTER: 'local',
    clusterBase:     (cluster) => `/k8s/clusters/${ cluster }`,
    currentUserId:   async() => userId,
    devFetch:        async(url) => {
      asked.push(url);
      const answer = url === '/dev-api/access/check' ? answers.check : answers.record;

      if (answer instanceof Error) {
        throw answer;
      }

      return answer;
    },
  }, ['checkAccess']);

  return checkAccess().then((said) => ({ said, asked }));
}

test('a removal is told by the person\'s own record, when dev-api is not even asked and when it answers', async() => {
  for (const answer of [refused(403), { allowed: false, removed: true, groupName: '' }]) {
    const { said, asked } = await check({ check: answer, record: REMOVED });

    assert.deepEqual(asked, ['/dev-api/access/check', '/k8s/clusters/local/v1/configmaps/dev-u-u-kai/person']);
    assert.deepEqual(said, {
      allowed: false, removed: true, removedBy: 'Alex Chen', removedReason: 'The project ended', groupName: '',
    });
  }
});

test('somebody whose record says no removal was not removed', async() => {
  const { said } = await check({ check: refused(403), record: person({ state: 'active' }) });

  assert.equal(said.removed, false);
});

test('a record that can\'t be read says nothing about a removal, and dev-api\'s own answer stands', async() => {
  for (const status of [403, 404, 503, 0]) {
    const { said } = await check({ check: refused(403), record: refused(status) });

    assert.deepEqual(said, { allowed: false, groupName: '' }, `left out, not false (${ status })`);
  }
  assert.equal((await check({ check: { allowed: false, removed: true, groupName: 'devs' }, record: refused(503) })).said.removed, true);
  assert.deepEqual((await check({ check: refused(403), record: REMOVED }, '')).asked, ['/dev-api/access/check'], 'no name, nothing to read');
});

test('nothing more is read for somebody who has access, or when the check itself did not answer', async() => {
  for (const answer of [{ allowed: true, groupName: 'devs' }, refused(503), refused(0)]) {
    const { said, asked } = await check({ check: answer, record: REMOVED });

    assert.deepEqual([said, asked.length], [{ allowed: answer.allowed === true }, 1]);
  }
});
