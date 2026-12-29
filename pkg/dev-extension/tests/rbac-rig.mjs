// An apiserver in memory that lets an account do what RBAC lets it: dev-api by its ClusterRole's rules, evaluated from
// api-bootstrap.ts as written, and any other account by the Roles and bindings dev-api made here (`can`).
//
// It applies RBAC's escalation check: a Role is made only by an account holding every right it grants (or `escalate`),
// and a binding only to such a Role (or with `bind`). dev-api holds neither verb.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const RBAC = '/apis/rbac.authorization.k8s.io/v1';
const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** dev-api's ClusterRole's rules, evaluated from api-bootstrap.ts as written. */
export function devApiRules() {
  const api = fs.readFileSync(path.join(PKG, 'api-bootstrap.ts'), 'utf8');
  const ensure = api.slice(api.indexOf('export async function ensureWorkspaceApi('));
  const role = ensure.slice(
    ensure.indexOf("await ensureApiRules('rbac.authorization.k8s.io.clusterroles', API_NAME, {"),
    ensure.indexOf("await ensureApi('rbac.authorization.k8s.io.clusterrolebindings', null, API_NAME, {")
  );
  const rules = role.slice(role.indexOf('rules:') + 'rules:'.length, role.lastIndexOf('],') + 1);

  // eslint-disable-next-line no-new-func
  return new Function('API_NAME', `return ${ rules };`)('dev-api');
}

/** The part of Kubernetes' `edit` ClusterRole that matters here: dev-api holds it cluster-wide through `dev-api-edit`. */
export const EDIT = [
  { apiGroups: [''], resources: ['configmaps', 'secrets', 'serviceaccounts', 'services', 'services/proxy'], verbs: ['create', 'delete', 'deletecollection', 'patch', 'update'] },
  { apiGroups: [''], resources: ['secrets', 'services/proxy'], verbs: ['get', 'list', 'watch'] },
  { apiGroups: [''], resources: ['configmaps', 'serviceaccounts', 'services', 'namespaces', 'pods'], verbs: ['get', 'list', 'watch'] },
];

const allows = (rules, {
  group, resource, verb, name
}) => rules.some((r) => (r.apiGroups.includes(group) || r.apiGroups.includes('*')) &&
  (r.resources.includes(resource) || r.resources.includes('*')) && (r.verbs.includes(verb) || r.verbs.includes('*')) &&
  (!r.resourceNames?.length || (name !== undefined && r.resourceNames.includes(name))));

/** Whether `holder` holds every right `role` grants: the apiserver's check on a Role or binding without escalate/bind. */
export const covers = (holder, role) => role.every((r) => r.apiGroups.every((group) => r.resources.every((resource) => r.verbs.every((verb) => (r.resourceNames?.length ? r.resourceNames : [undefined]).every((name) => allows(holder, {
  group, resource, verb, name
}))))));

/** The request a path and method are, as RBAC sees them: a create names nothing, so `resourceNames` cannot match it. */
function attributes(at, method) {
  const m = /^\/apis?\/(?:([^/]+)\/)?v\d\w*\/(?:namespaces\/([^/]+)\/)?([^/]+)(?:\/([^/]+))?$/.exec(at);
  const group = at.startsWith('/api/') ? '' : m[1];
  const [resource, name] = !m[3] && m[2] ? ['namespaces', m[2]] : [m[3], m[4]];
  const verb = {
    GET: name ? 'get' : 'list', POST: 'create', PUT: 'update', PATCH: 'patch', DELETE: 'delete'
  }[method];

  return {
    group, resource, verb, name: method === 'POST' ? undefined : name, ns: m[2] || ''
  };
}

/** A Role as the apiserver answers it: its fields in an order of its own, not the one they were sent in. */
const answered = ({ rules, ...object }) => structuredClone(rules ? { rules: rules.map((r) => Object.fromEntries(Object.entries(r).reverse())), ...object } : object);

/** The apiserver, asked by an account with `rules`, and in a namespace `within[namespace]` as well; `refused` is what it refused. */
export function cluster(rules, within = {}) {
  const objects = new Map();
  const refused = [];
  const deny = (why) => Object.assign(new Error(why), { status: 403 });
  const k8s = async(url, init = {}) => {
    const [at, query = ''] = url.split('?');
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    const request = attributes(at, method);

    if (!allows(rules, request) && !allows(within[request.ns] || [], request)) {
      refused.push(`${ request.verb } ${ request.resource }${ request.name ? `/${ request.name }` : '' }`);
      throw deny(`${ request.resource } is forbidden: cannot ${ request.verb }`);
    }
    const where = method === 'POST' ? `${ at }/${ body.metadata?.name }` : at;

    if (body && request.resource === 'roles' && !allows(rules, { ...request, verb: 'escalate', name: body.metadata.name }) && !covers(rules, body.rules)) {
      refused.push(`escalate roles/${ body.metadata.name }`);
      throw deny('attempting to grant RBAC permissions not currently held');
    }
    if (body && request.resource === 'rolebindings') {
      const role = objects.get(`${ RBAC }/namespaces/${ body.metadata.namespace }/roles/${ body.roleRef.name }`);

      if (!allows(rules, {
        group: 'rbac.authorization.k8s.io', resource: 'roles', verb: 'bind', name: body.roleRef.name
      }) && !covers(rules, role?.rules || [{ apiGroups: ['*'], resources: ['*'], verbs: ['*'] }])) {
        refused.push(`bind roles/${ body.roleRef.name }`);
        throw deny('attempting to grant RBAC permissions not currently held');
      }
    }
    if (request.verb === 'list') {
      const labels = decodeURIComponent(query.replace('labelSelector=', '')).split(',').filter(Boolean).map((s) => s.split('='));

      return {
        items: [...objects].filter(([path, o]) => attributes(path, 'GET').resource === request.resource && (!/\/namespaces\/./.test(at) || path.startsWith(`${ at }/`)) &&
          labels.every(([k, v]) => o.metadata.labels?.[k] === v)).map(([, o]) => answered(o)),
      };
    }
    if (method !== 'POST' && !objects.has(where)) {
      throw Object.assign(new Error('not found'), { status: 404 });
    }
    if (method === 'GET') {
      return answered(objects.get(where));
    }
    if (method === 'DELETE') {
      objects.delete(where);

      return {};
    }
    if (method === 'POST' && objects.has(where)) {
      throw Object.assign(new Error('exists'), { status: 409 });
    }
    objects.set(where, { ...body, metadata: { ...body.metadata, resourceVersion: String(objects.size + 1) } });

    return answered(objects.get(where));
  };
  /** Whether the ServiceAccount `name` of `from` may do `ask` in `ns`, by the Roles bound there. */
  const can = ({ from, name = 'agent' }, ns, ask) => [...objects.values()].some((o) => o.kind === 'RoleBinding' && o.metadata.namespace === ns &&
    o.subjects.some((s) => s.kind === 'ServiceAccount' && s.namespace === from && s.name === name) &&
    allows(objects.get(`${ RBAC }/namespaces/${ ns }/roles/${ o.roleRef.name }`)?.rules || [], ask));

  return {
    k8s, objects, refused, can
  };
}
