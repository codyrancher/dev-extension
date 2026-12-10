// person-docs' `recorded` as server.mjs wires it (handoffs/p2-fix-n14-c.md item 2): whether an owner has an active
// record in its trusted namespace, read from the apiserver now. A restored record, a record in a namespace inside a
// project, or no record at all is none, so that person's preferences wait; any other failure is a failure, not none.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  personRecordParse, personRecordActive, personRecordNamespaceTrusted, personRecordBody, personRecordNewPlaces,
} from '../dev-api/person-record.mjs';
import { personIdNamespace, personIdOf, PERSON_ID_RECORD } from '../person-id.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');

/** The `recorded` dependency of docsMigrationDeps, as it ships. */
function recordedSource() {
  const head = '    recorded: async(owner) => {\n';
  const start = server.indexOf(head);

  assert.ok(start > 0, 'docsMigrationDeps has `recorded`');

  return server.slice(start + '    recorded: '.length, server.indexOf('\n    },\n', start) + 6);
}

const record = (userId, state = 'active') => ({
  v: 1, userId, owner: `local---${ userId }`, displayName: userId, ...personRecordNewPlaces({ userId, usersRoot: '/var/lib/rancher/users' }), agentPod: '', moved: ['docs'], state, adoptedBy: '', finishedBy: '',
});
const namespace = (userId, extra = {}) => ({
  metadata: { name: personIdNamespace(userId), labels: { 'dev.rancher.io/kind': 'person', 'dev.rancher.io/user': userId }, ...extra },
});

function rig(objects) {
  const asked = [];
  const k8s = async(at) => {
    asked.push(at);
    if (objects[at] instanceof Error) {
      throw objects[at];
    }
    if (!objects[at]) {
      throw Object.assign(new Error('not found'), { status: 404 });
    }

    return objects[at];
  };
  const missing = (e) => (e?.status === 404 ? null : Promise.reject(e));
  // eslint-disable-next-line no-new-func
  const recorded = new Function('k8s', 'missing', 'users', 'personIdOf', 'personIdNamespace', 'PERSON_ID_RECORD', 'personRecordNamespaceTrusted', 'personRecordActive', 'personRecordParse',
    `return ${ recordedSource() };`)(k8s, missing, null, personIdOf, personIdNamespace, PERSON_ID_RECORD, personRecordNamespaceTrusted, personRecordActive, personRecordParse);

  return { recorded, asked };
}

const at = (userId) => `/api/v1/namespaces/${ personIdNamespace(userId) }`;
const recordAt = (userId) => `${ at(userId) }/configmaps/${ PERSON_ID_RECORD }`;

test('`recorded`: an active record in its own namespace is one; restored, inside a project, or none is none; another failure is not none', async() => {
  const { recorded } = rig({
    [at('u-a')]:       namespace('u-a'),
    [recordAt('u-a')]: personRecordBody(record('u-a')),
    [at('u-r')]:       namespace('u-r'),
    [recordAt('u-r')]: personRecordBody(record('u-r', 'restored')),
    [at('u-p')]:       namespace('u-p', { annotations: { 'field.cattle.io/projectId': 'local:p-x' } }),
    [recordAt('u-p')]: personRecordBody(record('u-p')),
    [at('u-n')]:       namespace('u-n'),
    [at('u-e')]:       namespace('u-e'),
    [recordAt('u-e')]: Object.assign(new Error('forbidden'), { status: 403 }),
  });

  assert.equal(await recorded('local---u-a'), true);
  assert.equal(await recorded('local---u-r'), false, 'a restored record waits');
  assert.equal(await recorded('local---u-p'), false, 'a record in a namespace inside a project is not trusted');
  assert.equal(await recorded('local---u-n'), false, 'no record');
  await assert.rejects(recorded('local---u-e'), (e) => e.status === 403, 'a read that failed is not "no record"');
});

test('`recorded`: an owner that names nobody is none, and nothing is read for it', async() => {
  const { recorded, asked } = rig({});

  assert.equal(await recorded('github_12345'), false);
  assert.equal(await recorded(''), false);
  assert.deepEqual(asked, []);
});
