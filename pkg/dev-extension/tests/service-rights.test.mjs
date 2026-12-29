// What dev-api and ui-aggregator-api ask of the apiserver, as their source names it, against the rules their installers
// write. A call added without its right is refused on every Rancher, and a caller that takes the refusal for "none" says
// nothing (V85). external-services-api is run whole in ext-api-rights.test.mjs. Not seen here: an address put together from
// an argument, a watch (informer.mjs), and a rule's resourceNames.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { LIVE_PLUGIN_RULES } from '../live-plugin.mjs';
import { uiAggregatorObjects } from '../ui-aggregator-install.mjs';
import { read } from './sfc-mount-rig.mjs';
import { devApiRules, EDIT, RBAC } from './rbac-rig.mjs';

const VERBS = { POST: 'create', PUT: 'update', PATCH: 'patch', DELETE: 'delete' };

/** The rest of a call from `at`: to the parenthesis that closes it, or the end of the statement. */
function restOf(source, at) {
  let depth = 0;

  for (let i = at; i < source.length; i++) {
    depth += '([{'.includes(source[i]) ? 1 : ')]}'.includes(source[i]) ? -1 : 0;
    if (depth < 0 || (!depth && source[i] === ';')) {
      return source.slice(at, i);
    }
  }

  return source.slice(at);
}

/** Every request `source` names by its address: `verb group/resource`. */
function requestsOf(source) {
  const code = source.replace(/^\s*(\/\/|\*|\/\*).*$/gm, '');
  const bases = { RBAC, ...Object.fromEntries([...code.matchAll(/const (\w+) = '(\/apis?\/[^']*)'/g)].map((m) => [m[1], m[2]])) };
  const flat = code.replace(/\$\{\s*(\w+)\s*\}/g, (all, name) => bases[name] || all);

  return [...flat.matchAll(/[`'](\/apis?\/(?:\$\{[^}]*\}|[^`'$\n])+)[`']/g)].flatMap((m) => {
    const at = m[1].replace(/\$\{[^}]*\}/g, 'x').split('?')[0];
    const [, group = '', namespace, resource = 'namespaces', name, sub] = /^\/api(?:s\/([^/]+))?\/v\d\w*(?:\/namespaces\/([^/]+))?(?:\/([^/]+))?(?:\/([^/]+))?(?:\/([^/]+))?/.exec(at) || [];
    const method = /\bmethod:\s*'(\w+)'/.exec(restOf(flat, m.index + m[0].length))?.[1];
    const named = resource === 'namespaces' ? namespace : name;

    // Discovery, which anybody may read; a kind its caller names (k8s-upsert.mjs); an address only begun here.
    return /^\/apis\/x/.test(at) || resource === 'x' || (group && resource === 'namespaces') ? [] : [`${ VERBS[method] || (named ? 'get' : 'list') } ${ group }/${ resource }${ sub ? `/${ sub }` : '' }`];
  });
}

/** The requests of the service in `files` that `rules` do not allow, each with its file. */
function refusedOf(files, rules) {
  const may = (verb, group, resource) => rules.some((r) => r.apiGroups.includes(group) && r.resources.includes(resource) && r.verbs.includes(verb));
  const asked = files.flatMap((f) => requestsOf(read(f)).map((request) => [request, f]));
  const refused = asked.filter(([request]) => {
    const [, verb, group, resource] = /^(\w+) ([^/]*)\/(.+)$/.exec(request);

    return !may(verb, group, resource);
  });

  return { asked: new Set(asked.map(([request]) => request)).size, refused: refused.map((r) => r.join(' in ')) };
}

const DEV_API = [...devApiRules(), ...EDIT, ...LIVE_PLUGIN_RULES,
  // The rest of Kubernetes' `edit` (rbac-rig.mjs has its part) that dev-api relies on through `dev-api-edit`.
  { apiGroups: [''], resources: ['persistentvolumeclaims', 'pods/proxy', 'events'], verbs: ['get', 'list'] },
  { apiGroups: ['batch', 'coordination.k8s.io'], resources: ['jobs', 'leases'], verbs: ['get', 'list'] },
  { apiGroups: ['apps'], resources: ['deployments'], verbs: ['delete'] },
];

test('dev-api names no request its rules do not allow', () => {
  const files = fs.readdirSync(new URL('../dev-api/', import.meta.url)).filter((f) => f.endsWith('.mjs')).map((f) => `dev-api/${ f }`);
  const { asked, refused } = refusedOf(files, DEV_API);

  assert.ok(asked > 50, `${ asked } kinds of request`);
  assert.deepEqual(refused, []);
});

test('nor does ui-aggregator-api, where it asks as itself and not as the person', () => {
  const { role, clusterRole } = uiAggregatorObjects({ namespace: 'dev-system' });
  // `extension-apiserver-authentication-reader`, Kubernetes' own Role, which the installer binds it to.
  const rules = [...role.rules, ...clusterRole.rules, { apiGroups: [''], resources: ['configmaps'], verbs: ['get'] }];
  const { asked, refused } = refusedOf(['ui-aggregator-api/aggregator.mjs', 'ui-aggregator-api/dev-api.mjs'], rules);

  assert.ok(asked >= 4, `${ asked } kinds of request`);
  assert.deepEqual(refused, []);
});

test('a request is read with its verb, and one without a right is found', () => {
  assert.deepEqual(requestsOf(`
    const USERS = '/apis/management.cattle.io/v3/users';
    k8s(USERS); k8s(\`\${ USERS }/\${ f(id) }\`).catch(() => null);
    k8s(\`/api/v1/namespaces/\${ ns }/pods/\${ pod }/exec?x=1\`, { method: 'POST' }); k8s('/api/v1/namespaces/dev-system', { method: 'DELETE' });
  `), ['list management.cattle.io/users', 'get management.cattle.io/users', 'create /pods/exec', 'delete /namespaces']);
  const without = DEV_API.filter((r) => !r.resources.includes('projectroletemplatebindings'));

  assert.match(refusedOf(['dev-api/project-members.mjs'], without).refused.join('\n'), /list management\.cattle\.io\/projectroletemplatebindings in dev-api/);
});
