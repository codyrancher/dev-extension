// A workspace's scale: the first change ui-aggregator-api makes as the caller (step C2).
//
// `/apis/<group>/<version>/namespaces/dev-<name>/workspaces/<name>/scale`, shaped like every Kubernetes
// scale subresource (an autoscaling/v1 Scale; get, patch and update), so the apiserver authorizes the
// person for that verb on `workspaces/scale` in the workspace's namespace before it forwards anything,
// and client-go's scale client knows what to send. Behind it is one call, made as the caller
// (impersonate.mjs): the workspace's Deployment's own scale subresource. So the apiserver authorizes the
// person a second time, for `deployments/scale` in apps, and a person who may not scale the Deployment
// gets the apiserver's own 403, passed through.
//
// Narrow on purpose:
//   - replicas 0 or 1, since a workspace is stopped or running and is one pod on a tree only one pod
//     may write;
//   - the body sent on is made here from `spec.replicas` (and `metadata.resourceVersion`, which makes it
//     conditional, as a PUT is), never passed through, so nothing else a body says reaches the apiserver;
//   - the Deployment is the one the workspace's namespace names, found as the page and dev-api find it;
//   - of the query, only `dryRun=All` is passed on, so a dry run stays one;
//   - an update and a patch become the same merge patch of the Deployment's scale.
//
// The field manager says who: `ui-aggregator-api:<username>`, so the Deployment's managedFields show
// which person the last scale was made for. That string is this process's claim; what the apiserver
// itself records is in its audit log (user: this account, impersonatedUser: the person), and its 403s
// name the person, since it authorized the write as them.

import {
  UI_AGG_GROUP, UI_AGG_VERSION, UI_AGG_GROUP_VERSION, UI_AGG_NAME, UI_AGG_WORKSPACES, UI_AGG_SCALE, UI_AGG_WORKSPACE_PREFIX,
} from './names.mjs';
import { uiAggStatus } from './documents.mjs';

/** A workspace's name, as dev-api's workspace routes take it. */
const UI_AGG_WORKSPACE_NAME = /^[a-z0-9][a-z0-9-]{0,40}$/;
/** The most of a request body read: a Scale is a few hundred bytes. */
export const UI_AGG_BODY_LIMIT = 64 * 1024;

const UI_AGG_SCALE_PATH = new RegExp(`^/apis/${ UI_AGG_GROUP.replace(/\./g, '\\.') }/${ UI_AGG_VERSION }/namespaces/([^/]+)/${ UI_AGG_WORKSPACES }/([^/]+)/${ UI_AGG_SCALE }/?$`);

/** The namespace and name a path addresses, when it is a workspace's scale; else null. */
export function uiAggScaleTarget(path) {
  const match = UI_AGG_SCALE_PATH.exec(String(path || ''));

  if (!match) {
    return null;
  }
  try {
    return { namespace: decodeURIComponent(match[1]), name: decodeURIComponent(match[2]) };
  } catch {
    return { namespace: match[1], name: match[2] };
  }
}

/** The field manager a scale is written with: who it was for, kept to what the apiserver takes (printable, 128 at most). */
export function uiAggFieldManager(username) {
  return `${ UI_AGG_NAME }:${ String(username || '').replace(/[^\x20-\x7e]/g, '_') }`.slice(0, 128);
}

/**
 * The change an update or a patch asks for: `{ replicas, resourceVersion }`, or a failure `{ status,
 * body }`. Only these two fields are read; everything else in the body is ignored.
 */
export function uiAggScaleChange(verb, contentType, text, name) {
  const type = String(contentType || '').split(';')[0].trim().toLowerCase();
  const takes = verb === 'update' ? ['application/json'] : ['application/merge-patch+json', 'application/strategic-merge-patch+json'];

  if (!takes.includes(type)) {
    return { status: 415, body: uiAggStatus(415, 'UnsupportedMediaType', `${ verb === 'update' ? 'an update' : 'a patch' } of a workspace's scale takes ${ takes.join(' or ') }, not ${ type || 'no content type' }`) };
  }
  let body;

  try {
    body = JSON.parse(String(text || ''));
  } catch {
    return { status: 400, body: uiAggStatus(400, 'BadRequest', 'the body is not JSON') };
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { status: 400, body: uiAggStatus(400, 'BadRequest', 'the body is not an object') };
  }
  if (verb === 'update' && body.metadata?.name !== undefined && body.metadata.name !== name) {
    return { status: 400, body: uiAggStatus(400, 'BadRequest', `the name of the object (${ body.metadata.name }) does not match the name on the URL (${ name })`) };
  }
  const replicas = body.spec?.replicas;

  if (replicas !== 0 && replicas !== 1) {
    return { status: 422, body: uiAggStatus(422, 'Invalid', `spec.replicas: Unsupported value: ${ JSON.stringify(replicas ?? null) }: supported values: 0, 1 (a workspace is stopped or running)`) };
  }
  const resourceVersion = body.metadata?.resourceVersion;

  return { replicas, resourceVersion: typeof resourceVersion === 'string' && resourceVersion ? resourceVersion : '' };
}

/** The apiserver's answer for the Deployment's scale, as the workspace's: a Scale named for the workspace, or the Status as it came. */
function uiAggScaleAnswer(answer, name) {
  if (answer.status >= 200 && answer.status < 300 && answer.body?.kind === 'Scale') {
    return { status: answer.status, body: { ...answer.body, metadata: { ...answer.body.metadata, name } } };
  }

  return answer;
}

/**
 * Answer one request for a workspace's scale: `{ status, body }`. `target` is uiAggScaleTarget's,
 * `query` the URL's search parameters, `text` the body as read, `identity` the front proxy's (which
 * asCaller checks again), and `asCaller` impersonate.mjs's client.
 */
export async function uiAggScale({
  method, target, query, contentType, text, identity, asCaller,
}) {
  const { namespace, name } = target;

  if (!UI_AGG_WORKSPACE_NAME.test(name) || namespace !== `${ UI_AGG_WORKSPACE_PREFIX }${ name }`) {
    return { status: 404, body: uiAggStatus(404, 'NotFound', `${ UI_AGG_WORKSPACES }.${ UI_AGG_GROUP } "${ name }" not found in ${ namespace }: a workspace called x is in the namespace ${ UI_AGG_WORKSPACE_PREFIX }x`) };
  }
  const verb = { GET: 'get', PUT: 'update', PATCH: 'patch' }[method];

  if (!verb) {
    return { status: 405, body: uiAggStatus(405, 'MethodNotAllowed', `${ method } is not supported on ${ UI_AGG_WORKSPACES }/${ UI_AGG_SCALE } in ${ UI_AGG_GROUP_VERSION }`) };
  }
  const dryRun = query?.get?.('dryRun') || '';

  if (dryRun && dryRun !== 'All') {
    return { status: 400, body: uiAggStatus(400, 'BadRequest', `dryRun=${ dryRun } is not a dry run the apiserver takes; it takes All`) };
  }
  const deployment = `/apis/apps/v1/namespaces/${ namespace }/deployments/${ namespace }/${ UI_AGG_SCALE }`;

  if (verb === 'get') {
    return uiAggScaleAnswer(await asCaller(identity, { method: 'GET', path: deployment }), name);
  }
  const change = uiAggScaleChange(verb, contentType, text, name);

  if (change.status) {
    return change;
  }
  const params = new URLSearchParams({ fieldManager: uiAggFieldManager(identity?.user?.username) });

  if (dryRun) {
    params.set('dryRun', 'All');
  }

  return uiAggScaleAnswer(await asCaller(identity, {
    method:      'PATCH',
    path:        `${ deployment }?${ params }`,
    contentType: 'application/merge-patch+json',
    body:        { ...(change.resourceVersion ? { metadata: { resourceVersion: change.resourceVersion } } : {}), spec: { replicas: change.replicas } },
    note:        `${ verb } replicas ${ change.replicas }${ dryRun ? ' (dry run)' : '' }`,
  }), name);
}
