// The first share of somebody who has no Rancher project yet: an administrator who set Workbench up, or a person whose
// access came by a group. Rancher was asked to bind a role in the project `local:`, and refused (V74).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { moduleOf } from './module-of.mjs';

/** createMemberBinding over a dev-api that answers `made` for the caller's project; `sent` is every request. */
function sharing(made) {
  const sent = [];
  const { createMemberBinding } = moduleOf('api-members.ts', {
    DEV_API:  '/dev-api',
    devFetch: async(url, init) => {
      sent.push([init.method, url, JSON.parse(init.body)]);
      if (url === '/dev-api/members/project') {
        if (made instanceof Error) {
          throw made;
        }

        return { projectId: made };
      }

      return {};
    },
  }, ['createMemberBinding']);

  return { sent, share: (projectId) => createMemberBinding({ projectId, userId: 'u-kai', roleTemplateName: 'workbench-viewer' }) };
}

const bound = (projectId) => ['POST', '/v3/projectroletemplatebindings', {
  type: 'projectRoleTemplateBinding', projectId, roleTemplateId: 'workbench-viewer', userId: 'u-kai',
}];

test('somebody without a project is given one before Rancher is asked to share it', async() => {
  for (const made of ['p-dana', 'local:p-dana']) {
    const { sent, share } = sharing(made);

    await share('');
    assert.deepEqual(sent, [['POST', '/dev-api/members/project', {}], bound('local:p-dana')]);
  }
});

test('a project that is there is not asked for', async() => {
  const { sent, share } = sharing('p-another');

  await share('p-dana');
  await share('local:p-dana');
  assert.deepEqual(sent, [bound('local:p-dana'), bound('local:p-dana')]);
});

test('when no project could be made, the reason is told and nothing is shared', async() => {
  const { sent, share } = sharing(new Error('Rancher did not make the project'));

  await assert.rejects(share(''), /did not make the project/);
  assert.equal(sent.length, 1);
});
