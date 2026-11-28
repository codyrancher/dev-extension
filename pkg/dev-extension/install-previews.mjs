// What each `?setup-gate=` preview draws (P2's R17, design 4): the rows and states a real cluster would give, built
// from the same message module, so a preview runs the same component code as the real thing and every sentence can
// be reviewed and captured without breaking a cluster. A preview changes what is drawn and nothing else.
//
// Plain JavaScript with no imports but other plain modules.
import { installMessage, installPullFailure } from './install-messages.mjs';
import { INSTALL_TYPICAL_MS } from './install-phase.mjs';
import { REMOVAL_ROWS } from './install-removal.mjs';

const ROWS = [
  ['cluster', 'Cluster check', 'namespace/dev-system'],
  ['rbac', 'Permissions', 'clusterrolebinding/dev-agents-cluster-admin'],
  ['extApi', 'External services API', 'deployment/external-services-api'],
  ['devApi', 'Dev\'s API', 'deployment/dev-api'],
  ['uiAgg', 'API that Rancher serves for Dev', 'apiservice/v1alpha1.ui.dev-extension'],
  ['apps', 'Workspace types and templates', 'crd/appinstances.appsplus.io'],
  ['agent', 'Agent pod and its folders on the node', 'deployment/agent'],
  ['browser', 'Shared browser', 'deployment/github-browser'],
];

/** The failure each `progress-failed-<id>` preview shows, on the row it would happen on. */
export const PREVIEW_FAILURES = {
  privileged:         ['cluster', () => installMessage('privileged', {}, 'pods "agent-admission-check" is forbidden: violates PodSecurity "baseline:latest": privileged (container "agent" must not set securityContext.privileged=true), hostPath volumes (volumes "workspace", "extensions", "workspaces")')],
  'create-refused':   ['rbac', () => installMessage('create-refused', { kind: 'ClusterRoleBinding', name: 'dev-agents-cluster-admin' }, 'clusterrolebindings.rbac.authorization.k8s.io is forbidden: User "u-abc12" cannot create resource "clusterrolebindings" in API group "rbac.authorization.k8s.io" at the cluster scope')],
  'create-conflict':  ['rbac', () => installMessage('create-conflict', { kind: 'ClusterRole', name: 'dev-api', owner: 'Helm release my-tools' }, 'clusterroles.rbac.authorization.k8s.io "dev-api" already exists')],
  'pull-rate':        ['devApi', () => installMessage('pull-rate', {}, 'failed to pull and unpack image "docker.io/library/node:24": failed to copy: httpReadSeeker: failed open: unexpected status code https://registry-1.docker.io/v2/library/node/manifests/24: 429 Too Many Requests - Server message: toomanyrequests: You have reached your unauthenticated pull rate limit.')],
  'pull-unreachable': ['devApi', () => installMessage('pull-unreachable', { registry: 'docker.io', image: 'node:24', container: 'api' }, 'failed to pull and unpack image "docker.io/library/node:24": failed to resolve reference "docker.io/library/node:24": failed to do request: Head "https://registry-1.docker.io/v2/library/node/manifests/24": dial tcp 203.0.113.7:443: i/o timeout')],
  'pull-missing':     ['browser', () => installMessage('pull-missing', { image: 'lscr.io/linuxserver/chromium@sha256:03e5…', version: '0.3.900' }, 'rpc error: code = NotFound desc = failed to pull and unpack image: manifest unknown')],
  crash:              ['extApi', () => installMessage('crash', { service: 'External services API', pod: 'pod/external-services-api-7c9d8-x2kq' }, 'Error: listen EADDRINUSE: address already in use :::8080')],
  'pending-full':     ['agent', () => installMessage('pending-full', { service: 'The agent pod' }, '0/1 nodes are available: 1 Insufficient memory. preemption: 0/1 nodes are available: 1 No preemption victims found for incoming pod.')],
  'pending-taint':    ['agent', () => installMessage('pending-taint', { service: 'The agent pod' }, '0/1 nodes are available: 1 node(s) had untolerated taint {node.kubernetes.io/disk-pressure: }.')],
  apiservice:         ['uiAgg', () => installMessage('apiservice', {}, 'FailedDiscoveryCheck: failing or missing response from https://10.43.12.7:443/apis/ui.dev-extension/v1alpha1: Get "https://10.43.12.7:443/apis/ui.dev-extension/v1alpha1": dial tcp 10.43.12.7:443: connect: connection refused')],
};

/** The P2 PM's run: the shared browser refused a download (429 from ghcr.io, where lscr.io redirects) while rows still start. */
const PREVIEW_BROWSER_RATE = 'failed to pull and unpack image "lscr.io/linuxserver/chromium@sha256:03e51eb010a4": failed to resolve reference: unexpected status from HEAD request to https://ghcr.io/v2/linuxserver/chromium/manifests/sha256:03e51eb010a4: 429 Too Many Requests';

/**
 * Setup rows as they would stand: `phase` is `progress`, `slow`, `failed-<id>`, `browser-failed` (the browser failed
 * while blocking rows still start), `ready` or `ready-browser(-failed)`.
 */
export function previewSetupRows(phase, now = Date.now()) {
  const failed = phase.startsWith('failed-') ? PREVIEW_FAILURES[phase.slice(7)] : null;
  const readyUpTo = {
    progress: 3, 'browser-failed': 3, slow: 5, ready: 8, 'ready-browser': 7, 'ready-browser-failed': 7,
  }[phase] ?? 5;

  return ROWS.map(([id, label, resourceLabel], n) => {
    const typicalMs = INSTALL_TYPICAL_MS[id] || 60_000;
    const row = {
      id, label, resourceLabel, href: '#', typicalMs, optional: id === 'browser', failure: null, doing: '', reason: '',
      status: 'pending', startedAt: 0, tookMs: 0,
    };

    if (failed && failed[0] === id) {
      return { ...row, status: 'failed', failure: failed[1]() };
    }
    if (n < readyUpTo) {
      return { ...row, status: 'ready', tookMs: Math.round(typicalMs * 0.8) };
    }
    if (phase === 'ready-browser-failed' && id === 'browser') {
      return { ...row, status: 'failed', failure: PREVIEW_FAILURES['pull-unreachable'][1]() };
    }
    if (phase === 'browser-failed' && id === 'browser') {
      return {
        ...row, status: 'failed', failure: installPullFailure(PREVIEW_BROWSER_RATE, { image: 'lscr.io/linuxserver/chromium@sha256:03e51eb010a4', container: 'github-browser' }),
      };
    }
    if (n === readyUpTo || (['progress', 'browser-failed'].includes(phase) && n < 7) || id === 'browser') {
      const slow = phase === 'slow' && n === readyUpTo;

      return {
        ...row, status: 'running', startedAt: now - (slow ? typicalMs * 2.4 : typicalMs * 0.5), doing: id === 'browser' ? 'Downloading lscr.io/linuxserver/chromium' : (n === readyUpTo ? 'Downloading node:24' : ''),
      };
    }

    return row;
  });
}

/** Removal rows as they would stand: `removing`, `removing-stuck`, `removed`. */
export function previewRemovalRows(phase, now = Date.now()) {
  const upTo = { removing: 3, 'removing-stuck': 4, removed: 10 }[phase] ?? 3;

  return REMOVAL_ROWS.filter((r) => r.id !== 'clouds').map((r, n) => {
    if (n < upTo) {
      return {
        ...r, status: 'ready', tookMs: 4000, words: '',
      };
    }
    if (n === upTo) {
      return phase === 'removing-stuck' ? {
        ...r,
        status:  'failed',
        failure: {
          id: 'namespace-held', what: 'The dev-system namespace is still deleting.', quote: 'held by Pod dev-system/dev-api-57b458c677-lrqf9 (finalizers)', fix: 'It may still finish. Open namespace/dev-system to see what holds it, or press Retry removal.',
        },
      } : { ...r, status: 'running', startedAt: now - 12_000 };
    }

    return { ...r, status: 'pending' };
  });
}

/** Every preview id the gate draws, for visual-parity. */
export const SETUP_PREVIEWS = [
  'consent', 'checks-running', 'checks-local', 'checks-nodes', 'checks-size', 'checks-size-warn', 'checks-arch', 'checks-unreadable', 'checks-leftover', 'checks-leftover-terminating', 'checks-leftover-folders', 'checks-leftover-newer',
  'progress', 'progress-slow', 'progress-interrupted', 'progress-browser-failed', ...Object.keys(PREVIEW_FAILURES).map((id) => `progress-failed-${ id }`),
  'ready', 'ready-browser', 'ready-browser-failed', 'not-set-up', 'no-access', 'down', 'removing', 'removing-stuck', 'removed', 'removed-reinstall', 'notice', 'remove-review',
];
