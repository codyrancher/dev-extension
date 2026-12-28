// A member's role is changed by a new binding and the old one's removal, since Rancher does not change a binding's role.
// A removal that failed was passed over: the page said "Changed", and a collaborator made a viewer still was one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { moduleOf } from './module-of.mjs';

const refusal = (status, message) => Object.assign(new Error(message), { status });

/** patchMemberBinding over a Rancher that answers each method with `answers[method]`, an error or a value; `sent` is the order. */
function changing(answers) {
  const sent = [];
  const { patchMemberBinding } = moduleOf('api-members.ts', {
    DEV_API:  '/dev-api',
    devFetch: async(url, init) => {
      sent.push(init.method);
      if (answers[init.method] instanceof Error) {
        throw answers[init.method];
      }

      return answers[init.method] || {};
    },
  }, ['patchMemberBinding']);

  return {
    sent,
    change: () => patchMemberBinding({
      projectId: 'local:p-dana', backingNamespace: 'local-p-dana', bindingName: 'b-old', userId: 'u-kai', roleTemplateName: 'workbench-viewer',
    }),
  };
}

const FIXED = refusal(400, 'roleTemplateName: field is immutable');

test('the new binding is made before the old one goes, so nobody is without access in between', async() => {
  const { sent, change } = changing({ PATCH: FIXED, POST: { id: 'b-new' } });

  assert.deepEqual(await change(), { id: 'b-new' });
  assert.deepEqual(sent, ['PATCH', 'POST', 'DELETE']);
});

test('an old binding that could not be deleted is told, not passed over', async() => {
  const { change } = changing({ PATCH: FIXED, DELETE: refusal(403, 'not allowed') });

  await assert.rejects(change(), /not allowed/);
});

test('an old binding that is gone already is no failure', async() => {
  const { change } = changing({ PATCH: FIXED, POST: { id: 'b-new' }, DELETE: refusal(404, 'not found') });

  assert.deepEqual(await change(), { id: 'b-new' });
});

test('a refusal of the change itself makes no binding', async() => {
  const { sent, change } = changing({ PATCH: refusal(403, 'not yours') });

  await assert.rejects(change(), /not yours/);
  assert.deepEqual(sent, ['PATCH']);
});
