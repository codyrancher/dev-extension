// One GitHub browser pod per person (multi-user phase 4, P4.1; designs/multi-user/phase4-plan.md, 2.1):
// pure builders and lifecycle rules. The adopted person keeps `dev-system/github-browser` untouched and never
// idle-stopped; every other person gets Deployment `dev-u-<id>/browser`, Service `dev-u-<id>/browser`,
// ConfigMap `dev-u-<id>/browser-services`, and NetworkPolicy `dev-u-<id>/dev-browser` (started on demand or with
// their agent pod, scaled to 0 when their agent pod idles).
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `personBrowser` or
// `PERSON_BROWSER_`.
import { personIdNamespace } from '../person-id.mjs';
import { agentPlacesAdopted } from './agent-places.mjs';
import { networkPoliciesPersonBrowser } from './network-policies.mjs';

/** Deployment, Service, and container name in `dev-u-<id>`. */
export const PERSON_BROWSER_NAME = 'browser';
/** The adopted person's shared browser in `dev-system`, untouched in place. */
export const PERSON_BROWSER_ADOPTED = { namespace: 'dev-system', name: 'github-browser' };
/** Source ConfigMap in `dev-system` and its per-person copy in `dev-u-<id>`. */
export const PERSON_BROWSER_SERVICES_SRC = 'github-browser-services';
export const PERSON_BROWSER_SERVICES_CM = 'browser-services';
/** Pinned Chromium image (matches api.ts GITHUB_BROWSER_IMAGE). */
export const PERSON_BROWSER_IMAGE = 'lscr.io/linuxserver/chromium@sha256:03e51eb010a4c3ff93ae0440c5b5d22ff5ae0a3c2898e292cf4d0bcd1ef9088e';
export const PERSON_BROWSER_CHROME_CLI = 'https://github.com/ --no-first-run --start-maximized --disable-infobars --disable-session-crashed-bubble --hide-crash-restore-bubble --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling --allow-insecure-localhost --ignore-certificate-errors --remote-debugging-port=9222 --allow-running-insecure-content';
export const PERSON_BROWSER_PORTS = { http: 3000, cdp: 9222 };
export const PERSON_BROWSER_KIND = { key: 'dev.rancher.io/kind', value: 'browser-pod' };
export const PERSON_BROWSER_ANNOTATIONS = {
  since:   'dev.rancher.io/since',
  version: 'dev.rancher.io/version',
};
export const PERSON_BROWSER_TIMEOUT_MS = 5 * 60_000;
const PERSON_BROWSER_MANAGED = { 'app.kubernetes.io/managed-by': 'dev-api' };
const PERSON_BROWSER_REASONS = {
  ErrImagePull: 'image', ImagePullBackOff: 'image', InvalidImageName: 'image', CrashLoopBackOff: 'crashed', RunContainerError: 'crashed', CreateContainerError: 'crashed', CreateContainerConfigError: 'missing',
};

/** Whether `person` uses the adopted `dev-system/github-browser` Deployment rather than a per-person pod. */
export function personBrowserAdopted(person) {
  return !!person && (agentPlacesAdopted(person) || String(person.browser || '') === `${ PERSON_BROWSER_ADOPTED.namespace }/${ PERSON_BROWSER_ADOPTED.name }`);
}

/** The namespace `person`'s own browser pod lives in, or '' for the adopted person or a non-user. */
export function personBrowserNamespace(person) {
  return !person || personBrowserAdopted(person) ? '' : personIdNamespace(String(person.userId || ''));
}

/** Where `person`'s browser sign-in asks and context records live (`dev-u-<id>/*`). */
export function personBrowserPlaces(person) {
  if (!person) {
    return null;
  }
  const ns = personIdNamespace(String(person.userId || ''));

  if (!ns) {
    return null;
  }

  return {
    legacy:   false,
    signin:   { namespace: ns, name: 'github-signin', key: 'signin.json', legacy: false },
    contexts: { namespace: ns, name: 'browser-contexts', key: 'contexts.json', legacy: false },
  };
}

/** Where `person`'s browser is served: `{ namespace, service, adopted, cdpUrl, desktopPath }`, or null. */
export function personBrowserPlace(person) {
  if (!person) {
    return null;
  }
  const adopted = personBrowserAdopted(person);
  const namespace = adopted ? PERSON_BROWSER_ADOPTED.namespace : personIdNamespace(String(person.userId || ''));

  if (!namespace) {
    return null;
  }
  const service = adopted ? PERSON_BROWSER_ADOPTED.name : PERSON_BROWSER_NAME;

  return {
    namespace,
    service,
    adopted,
    cdpUrl:      `http://${ service }.${ namespace }.svc.cluster.local:${ PERSON_BROWSER_PORTS.cdp }`,
    desktopPath: `/api/v1/namespaces/${ namespace }/services/http:${ service }:${ PERSON_BROWSER_PORTS.http }/proxy/`,
  };
}

/** Per-person copy of `github-browser-services` (`cdp-proxy`, `stream-keepalive`). */
export function personBrowserServicesConfigMap(namespace, source) {
  const data = {};

  for (const key of ['cdp-proxy', 'stream-keepalive']) {
    if (typeof source?.data?.[key] === 'string') {
      data[key] = source.data[key];
    }
  }

  return {
    apiVersion: 'v1',
    kind:       'ConfigMap',
    metadata:   { namespace, name: PERSON_BROWSER_SERVICES_CM, labels: { app: PERSON_BROWSER_NAME, ...PERSON_BROWSER_MANAGED } },
    data,
  };
}

/** Unprivileged per-person Chromium Deployment in `dev-u-<id>`, mounting `<nodeRoot>/users/<userId>/browser`. */
export function personBrowserDeployment({ userId, nodeRoot, replicas = 0 }) {
  const namespace = personIdNamespace(String(userId || ''));
  const labels = { app: PERSON_BROWSER_NAME, [PERSON_BROWSER_KIND.key]: PERSON_BROWSER_KIND.value };

  return {
    apiVersion: 'apps/v1',
    kind:       'Deployment',
    metadata:   {
      namespace,
      name:   PERSON_BROWSER_NAME,
      labels: { ...labels, ...PERSON_BROWSER_MANAGED },
    },
    spec: {
      replicas,
      selector: { matchLabels: { app: PERSON_BROWSER_NAME } },
      // Recreate: two Chromiums on one profile hostPath corrupt the profile.
      strategy: { type: 'Recreate' },
      template: {
        metadata: { labels },
        spec:     {
          hostNetwork: false,
          containers:  [{
            name:            PERSON_BROWSER_NAME,
            image:           PERSON_BROWSER_IMAGE,
            imagePullPolicy: 'IfNotPresent',
            securityContext: { privileged: false, allowPrivilegeEscalation: false },
            env:             [
              { name: 'PUID', value: '1000' },
              { name: 'PGID', value: '1000' },
              { name: 'CUSTOM_PORT', value: String(PERSON_BROWSER_PORTS.http) },
              { name: 'TITLE', value: 'GitHub' },
              { name: 'NODE_IP', valueFrom: { fieldRef: { apiVersion: 'v1', fieldPath: 'status.hostIP' } } },
              { name: 'CHROME_CLI', value: PERSON_BROWSER_CHROME_CLI },
            ],
            volumeMounts: [
              { name: 'config', mountPath: '/config' },
              { name: 'dshm', mountPath: '/dev/shm' },
              { name: 'services', mountPath: '/custom-services.d/cdp-proxy', subPath: 'cdp-proxy' },
              { name: 'services', mountPath: '/custom-services.d/stream-keepalive', subPath: 'stream-keepalive' },
            ],
          }],
          volumes: [
            { name: 'config', hostPath: { path: `${ nodeRoot }/users/${ userId }/browser`, type: 'DirectoryOrCreate' } },
            { name: 'dshm', emptyDir: { medium: 'Memory' } },
            { name: 'services', configMap: { name: PERSON_BROWSER_SERVICES_CM, defaultMode: 0o755 } },
          ],
        },
      },
    },
  };
}

/** Everything a non-adopted person's browser pod needs, or null for the adopted person. */
export function personBrowserObjects({
  person, nodeRoot, services = null, apiserverSources = [],
}) {
  const namespace = personBrowserNamespace(person);

  if (!namespace) {
    return null;
  }
  const userId = String(person.userId);
  const core = `/api/v1/namespaces/${ namespace }`;
  const objects = [
    { key: 'services', collection: `${ core }/configmaps`, body: personBrowserServicesConfigMap(namespace, services) },
    {
      key: 'service', collection: `${ core }/services`, body: {
        apiVersion: 'v1',
        kind:       'Service',
        metadata:   { namespace, name: PERSON_BROWSER_NAME, labels: { app: PERSON_BROWSER_NAME, ...PERSON_BROWSER_MANAGED } },
        spec:       {
          selector: { app: PERSON_BROWSER_NAME },
          ports:    [
            { name: 'http', port: PERSON_BROWSER_PORTS.http, targetPort: PERSON_BROWSER_PORTS.http, protocol: 'TCP' },
            { name: 'cdp', port: PERSON_BROWSER_PORTS.cdp, targetPort: PERSON_BROWSER_PORTS.cdp, protocol: 'TCP' },
          ],
        },
      },
    },
    { key: 'policy', collection: `/apis/networking.k8s.io/v1/namespaces/${ namespace }/networkpolicies`, body: networkPoliciesPersonBrowser(namespace, { apiserverSources }) },
    { key: 'deployment', collection: `/apis/apps/v1/namespaces/${ namespace }/deployments`, body: personBrowserDeployment({ userId, nodeRoot, replicas: 0 }) },
  ];

  return { namespace, objects: objects.map((o) => ({ ...o, name: o.body.metadata.name })) };
}

/** `{ state, reason, message, since }` for a browser Deployment and its pods. */
export function personBrowserState({
  deployment, pods = [], events = [], now = Date.now(),
}) {
  const annotations = deployment?.metadata?.annotations || {};
  const since = String(annotations[PERSON_BROWSER_ANNOTATIONS.since] || deployment?.metadata?.creationTimestamp || '');
  const out = (state, reason = '', message = '') => ({
    state, reason, message: String(message || ''), since: state === 'stopped' ? '' : since,
  });

  if (!deployment || !Number(deployment.spec?.replicas ?? 1)) {
    return out('stopped');
  }
  const live = (pods || []).filter((p) => !p?.metadata?.deletionTimestamp);

  if (live.some((p) => p.status?.phase === 'Running' && (!(p.status?.conditions || []).length || (p.status?.conditions || []).some((c) => c?.type === 'Ready' && c.status === 'True')))) {
    return out('running');
  }
  for (const pod of live) {
    const unscheduled = (pod.status?.conditions || []).find((c) => c.type === 'PodScheduled' && c.status === 'False' && c.reason === 'Unschedulable');

    if (unscheduled) {
      return /Insufficient |Too many pods/.test(String(unscheduled.message || '')) ? out('no-room', '', unscheduled.message) : out('failed', 'unschedulable', unscheduled.message);
    }
    const waiting = (pod.status?.containerStatuses || []).map((c) => c?.state?.waiting).find((w) => PERSON_BROWSER_REASONS[w?.reason]);

    if (waiting) {
      return out('failed', PERSON_BROWSER_REASONS[waiting.reason], `${ waiting.reason }${ waiting.message ? `: ${ waiting.message }` : '' }`);
    }
    const mount = (events || []).find((e) => e?.reason === 'FailedMount' && e.involvedObject?.name === pod.metadata?.name);

    if (mount) {
      return out('failed', 'missing', mount.message);
    }
    if (pod.status?.phase === 'Failed') {
      return out('failed', 'crashed', pod.status.message || pod.status.reason);
    }
  }
  const began = Date.parse(since);

  return Number.isFinite(began) && now - began >= PERSON_BROWSER_TIMEOUT_MS ? out('failed', 'timeout') : out('starting');
}

/**
 * Actions to bring a non-adopted person's browser pod to the desired state (`start` or `idle`).
 * Never returns actions for the adopted person.
 */
export function personBrowserActions({
  person, want, have = {}, start = false, idle = false, version = '', now = Date.now(),
}) {
  if (!want || !personBrowserNamespace(person)) {
    return [];
  }
  const actions = [];
  const exists = new Set(have.exists || []);
  const stamp = new Date(now).toISOString();

  if (start) {
    for (const o of want.objects) {
      if (o.key === 'deployment') {
        if (!have.deployment) {
          const body = {
            ...o.body,
            metadata: {
              ...o.body.metadata,
              annotations: {
                [PERSON_BROWSER_ANNOTATIONS.since]: stamp,
                ...(version ? { [PERSON_BROWSER_ANNOTATIONS.version]: String(version) } : {}),
              },
            },
            spec: { ...o.body.spec, replicas: 1 },
          };

          actions.push({ method: 'POST', path: o.collection, body, why: 'create browser deployment' });
        } else if (!Number(have.deployment.spec?.replicas || 0)) {
          actions.push({
            method: 'PATCH',
            path:   `${ o.collection }/${ o.name }`,
            body:   { metadata: { annotations: { [PERSON_BROWSER_ANNOTATIONS.since]: stamp } }, spec: { replicas: 1 } },
            why:    'scale browser to 1',
          });
        }
      } else if (!exists.has(o.key)) {
        actions.push({ method: 'POST', path: o.collection, body: o.body, why: `create browser ${ o.key }` });
      } else if (o.key === 'services' && have.services && JSON.stringify(have.services.data || {}) !== JSON.stringify(o.body.data || {})) {
        actions.push({ method: 'PATCH', path: `${ o.collection }/${ o.name }`, body: { data: o.body.data }, why: 'update browser services' });
      }
    }

    return actions;
  }
  if (idle && have.deployment && Number(have.deployment.spec?.replicas || 0) > 0) {
    const dep = want.objects.find((o) => o.key === 'deployment');

    if (dep) {
      actions.push({ method: 'PATCH', path: `${ dep.collection }/${ dep.name }`, body: { spec: { replicas: 0 } }, why: 'idle stop browser' });
    }
  }

  return actions;
}
