// A person's own browser, opened from their page (V75): its desktop is served by the apiserver's proxy, which asks what
// they may do in their own namespace. Their Role there names it, and a Role made by an earlier release is put right
// before the address is answered, so nobody has to do anything after an update.
//
// server.mjs's personBrowserAnswer sliced out, over person-namespace.mjs and person-browser.mjs as they are.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { personBrowserPlace } from '../dev-api/person-browser.mjs';
import { personNamespaceEnsure, personNamespaceObjects } from '../dev-api/person-namespace.mjs';

const SERVER = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dev-api', 'server.mjs'), 'utf8');
const READER = { namespace: 'dev-system', name: 'external-services-api' };
const ANN = { userId: 'u-ann', owner: 'local---u-ann', agentPod: 'dev-u-u-ann/agent' };
const ROLE = '/apis/rbac.authorization.k8s.io/v1/namespaces/dev-u-u-ann/roles/person-reader';

/** GET /me/browser for `person`, whose namespace stands as an earlier release made it. */
function page(person) {
  const { userId, owner } = person;
  const own = personNamespaceObjects({ userId, owner, reader: READER });
  const objects = new Map([['/api/v1/namespaces/dev-u-u-ann', own.namespace]]);
  const it = { objects, writes: [], reads: 0, said: [], fails: false };

  for (const [plural, body] of [['roles', own.role], ['rolebindings', own.roleBinding], ['roles', own.personRole], ['rolebindings', own.personRoleBinding]]) {
    objects.set(`/apis/rbac.authorization.k8s.io/v1/namespaces/dev-u-u-ann/${ plural }/${ body.metadata.name }`, structuredClone(body));
  }
  objects.get(ROLE).rules = own.personRole.rules.filter((r) => r.resources[0] !== 'services/proxy');
  const free = {
    personHere:         async() => person,
    agentGate:          { enter: async() => {} },
    personBrowserPlace,
    personNamespaceEnsure,
    WS_PERSON_READER:   READER,
    personBrowserLook:  async() => ({ state: { state: 'running' } }),
    k8s:                async(at, { method = 'GET', body = '' } = {}) => {
      if (it.fails) {
        throw Object.assign(new Error('timed out'), { status: 504 });
      }
      it.reads += 1;
      if (method !== 'GET') {
        it.writes.push(`${ method } ${ at }`);
        objects.set(at, JSON.parse(body));
      }

      return objects.get(at) || Promise.reject(Object.assign(new Error('none'), { status: 404 }));
    },
    console: { error: (line) => it.said.push(line) },
  };
  const start = SERVER.indexOf('const personRolesRight = new Set();');

  it.get = new Function(...Object.keys(free), `${ SERVER.slice(start, SERVER.indexOf('\n}\n', start) + 2) }\nreturn personBrowserAnswer;`)(...Object.values(free)); // eslint-disable-line no-new-func

  return it;
}

test('the first ask after an update puts their Role right before the address is answered, once', async() => {
  const p = page(ANN);
  const { desktopUrl } = await p.get({});

  assert.equal(desktopUrl, '/api/v1/namespaces/dev-u-u-ann/services/http:browser:3000/proxy/');
  assert.deepEqual(p.writes, [`PUT ${ ROLE }`]);
  assert.deepEqual(p.objects.get(ROLE).rules.at(-1), {
    apiGroups: [''], resourceNames: ['http:browser:3000'], resources: ['services/proxy'], verbs: ['get', 'create'],
  });
  const { reads } = p;

  await p.get({});
  assert.equal(p.reads, reads, 'a page that asks every few seconds asks Rancher for it no more');
});

test('when the Role can\'t be put right the page still gets its answer, and the next ask tries again', async() => {
  const p = page(ANN);

  p.fails = true;
  assert.equal((await p.get({})).state, 'running');
  assert.match(p.said[0], /local---u-ann may not be able to open their browser's desktop: timed out/);
  p.fails = false;
  await p.get({});
  assert.deepEqual(p.writes, [`PUT ${ ROLE }`]);
});

test('the first agent\'s browser is dev-system\'s, where nobody is given anything', async() => {
  const p = page({ ...ANN, agentPod: 'dev-agents/agent', adoptedBy: 'person-adopt' });

  assert.equal((await p.get({})).adopted, true);
  assert.equal(p.reads, 0);
});
