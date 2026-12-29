// What each `?setup-gate=` preview draws (P2's R17, design 4): the rows and states a real cluster would give, built
// from the same message module, so a preview runs the same component code as the real thing and every sentence can
// be reviewed and captured without breaking a cluster. A preview changes what is drawn and nothing else.
//
// Plain JavaScript with no imports but other plain modules.
import { INSTALL_KEPT, installMessage, installPullFailure } from './install-messages.mjs';
import { INSTALL_TYPICAL_MS } from './install-phase.mjs';
import { REMOVAL_ROWS } from './install-removal.mjs';

const ROWS = [
  ['cluster', 'Cluster check', 'namespace/dev-system'],
  ['rbac', 'Permissions', 'clusterrolebinding/dev-agents-cluster-admin'],
  ['extApi', 'External services API', 'deployment/external-services-api'],
  ['devApi', 'Workbench\'s API', 'deployment/dev-api'],
  ['uiAgg', 'API that Rancher serves for Workbench', 'apiservice/v1alpha1.ui.dev-extension'],
  ['apps', 'Workspace types and templates', 'crd/appinstances.appsplus.io'],
  ['agent', 'Agent pod and its folders on the node', 'deployment/agent'],
  ['browser', 'Shared browser', 'deployment/github-browser'],
];

/** The row for what an earlier Workbench kept, in the phases that have one. */
const KEPT = ['kept', INSTALL_KEPT.label, 'deployment/dev-api'];

/** The failure each `progress-failed-<id>` preview shows, on the row it would happen on. */
export const PREVIEW_FAILURES = {
  privileged:         ['cluster', () => installMessage('privileged', {}, 'pods "agent-admission-check" is forbidden: violates PodSecurity "baseline:latest": privileged (container "agent" must not set securityContext.privileged=true), hostPath volumes (volumes "workspace", "extensions", "workspaces")')],
  'create-refused':   ['rbac', () => installMessage('create-refused', { kind: 'ClusterRoleBinding', name: 'dev-agents-cluster-admin' }, 'clusterrolebindings.rbac.authorization.k8s.io is forbidden: User "u-abc12" cannot create resource "clusterrolebindings" in API group "rbac.authorization.k8s.io" at the cluster scope')],
  'right-refused':    ['extApi', () => installMessage('right-refused', { service: 'The external services API' }, 'clusterroles.rbac.authorization.k8s.io "external-services-api-installations" is forbidden: cannot update')],
  'create-conflict':  ['rbac', () => installMessage('create-conflict', { kind: 'ClusterRole', name: 'dev-api', owner: 'Helm release my-tools' }, 'clusterroles.rbac.authorization.k8s.io "dev-api" already exists')],
  'pull-rate':        ['devApi', () => installMessage('pull-rate', {}, 'failed to pull and unpack image "docker.io/library/node:24": failed to copy: httpReadSeeker: failed open: unexpected status code https://registry-1.docker.io/v2/library/node/manifests/24: 429 Too Many Requests - Server message: toomanyrequests: You have reached your unauthenticated pull rate limit.')],
  'pull-unreachable': ['devApi', () => installMessage('pull-unreachable', { registry: 'docker.io', image: 'node:24', container: 'api' }, 'failed to pull and unpack image "docker.io/library/node:24": failed to resolve reference "docker.io/library/node:24": failed to do request: Head "https://registry-1.docker.io/v2/library/node/manifests/24": dial tcp 203.0.113.7:443: i/o timeout')],
  'pull-missing':     ['browser', () => installMessage('pull-missing', { image: 'lscr.io/linuxserver/chromium@sha256:03e5…', version: '0.3.900' }, 'rpc error: code = NotFound desc = failed to pull and unpack image: manifest unknown')],
  crash:              ['extApi', () => installMessage('crash', { service: 'External services API', pod: 'pod/external-services-api-7c9d8-x2kq' }, 'Error: listen EADDRINUSE: address already in use :::8080')],
  'pending-full':     ['agent', () => installMessage('pending-full', { service: 'The agent pod' }, '0/1 nodes are available: 1 Insufficient memory. preemption: 0/1 nodes are available: 1 No preemption victims found for incoming pod.')],
  'pending-taint':    ['agent', () => installMessage('pending-taint', { service: 'The agent pod' }, '0/1 nodes are available: 1 node(s) had untolerated taint {node.kubernetes.io/disk-pressure: }.')],
  kept:               ['kept', () => installMessage('kept', {}, 'dev-api could not make the record: persistentvolumeclaims "dev-users" not found')],
  apiservice:         ['uiAgg', () => installMessage('apiservice', {}, 'FailedDiscoveryCheck: failing or missing response from https://10.43.12.7:443/apis/ui.dev-extension/v1alpha1: Get "https://10.43.12.7:443/apis/ui.dev-extension/v1alpha1": dial tcp 10.43.12.7:443: connect: connection refused')],
};

/** The P2 PM's run: the shared browser refused a download (429 from ghcr.io, where lscr.io redirects) while rows still start. */
const PREVIEW_BROWSER_RATE = 'failed to pull and unpack image "lscr.io/linuxserver/chromium@sha256:03e51eb010a4": failed to resolve reference: unexpected status from HEAD request to https://ghcr.io/v2/linuxserver/chromium/manifests/sha256:03e51eb010a4: 429 Too Many Requests';

/** The shared browser's registry not reachable from the node. */
const PREVIEW_BROWSER_UNREACHABLE = 'failed to pull and unpack image "lscr.io/linuxserver/chromium@sha256:03e51eb010a4": failed to resolve reference: dial tcp: lookup lscr.io: no such host';

/** Lap 3b's reset: the shared browser's 1.1 GB download cut off partway, 36 minutes in, over an 8 Mbit/s link. */
const PREVIEW_RESET = 'failed to pull and unpack image "lscr.io/linuxserver/chromium@sha256:03e51eb010a4": failed to copy: read tcp 10.42.0.15:56474->203.0.113.9:443: read: connection reset by peer';

/** A row's download as install-messages.mjs installDownloadOf reads it: `node`, `browser`, `again` (pulling after a reset) or `interrupted`. */
function previewDownload(kind, now, minutes) {
  const node = kind === 'node';

  return {
    image:       node ? 'node:24' : 'lscr.io/linuxserver/chromium',
    size:        node ? '410 MB' : '1.1 GB',
    since:       now - minutes * 60_000,
    tries:       kind === 'again' ? 3 : 1,
    pulling:     kind !== 'interrupted',
    interrupted: ['again', 'interrupted'].includes(kind) ? PREVIEW_RESET : '',
  };
}

/** The phases where rows download over a slow link (lap 3b): what the browser's row does in each, and for how long. */
const PREVIEW_SLOW_LINK = {
  downloading:                 ['browser', 6],
  'browser-interrupted':       ['interrupted', 36],
  'ready-browser-long':        ['browser', 22],
  'ready-browser-again':       ['again', 47],
  'ready-browser-interrupted': ['interrupted', 36],
};

/**
 * Setup rows as they would stand: `phase` is `progress`, `slow`, `failed-<id>`, `browser-failed` (the browser failed
 * while blocking rows still start), `downloading` (node:24 and the browser six minutes into a slow download),
 * `browser-interrupted` (the browser's download cut off while node:24 still downloads), `whose` (every row ready, and
 * the question whose the notes from before are), `whose-lost` (that, after an answer that did not get through), `whose-slow` (that, beside a slow step), `ready`,
 * `ready-kept-<how>`, `ready-browser(-failed)`,
 * or `ready-browser-long`, `-again` and `-interrupted` (setup done, the browser 22 or 47 minutes into its download, or cut off).
 */
export function previewSetupRows(phase, now = Date.now()) {
  const failed = phase.startsWith('failed-') ? PREVIEW_FAILURES[phase.slice(7)] : null;
  const slowLink = PREVIEW_SLOW_LINK[phase];
  const kept = /^(whose|failed-kept|ready-kept)/.test(phase);
  const readyUpTo = kept && phase !== 'whose-slow' ? 8 : {
    progress: 3, 'browser-failed': 3, slow: 5, ready: 8, 'ready-browser': 7, 'ready-browser-failed': 7, 'ready-browser-long': 7, 'ready-browser-again': 7, 'ready-browser-interrupted': 7,
  }[phase] ?? 5;

  return [...ROWS, ...(kept ? [KEPT] : [])].map(([id, label, resourceLabel], n) => {
    const typicalMs = INSTALL_TYPICAL_MS[id] || 60_000;
    const row = {
      id, label, resourceLabel, href: '#', typicalMs, optional: id === 'browser', failure: null, doing: '', reason: '', downloading: null,
      status: 'pending', startedAt: 0, tookMs: 0,
    };

    if (failed && failed[0] === id) {
      return { ...row, status: 'failed', failure: failed[1]() };
    }
    if (slowLink && id === 'browser') {
      return {
        ...row, status: 'running', startedAt: now - slowLink[1] * 60_000, firstStartedAt: now - slowLink[1] * 60_000, downloading: previewDownload(slowLink[0], now, slowLink[1]),
      };
    }
    if (slowLink && n < readyUpTo && readyUpTo === 7) {
      return { ...row, status: 'ready', tookMs: Math.round(typicalMs * 0.8) };
    }
    if (slowLink) {
      // Every service waits on node:24 at once; the namespaces, permissions and types do not.
      return ['cluster', 'rbac', 'apps'].includes(id) ? { ...row, status: 'ready', tookMs: Math.round(typicalMs * 0.8) } : {
        ...row, status: 'running', startedAt: now - 6 * 60_000, downloading: previewDownload('node', now, 6),
      };
    }
    if (n < readyUpTo) {
      return { ...row, status: 'ready', tookMs: Math.round(typicalMs * 0.8) };
    }
    if (id === 'kept') {
      return phase.startsWith('whose') ? { ...row, said: INSTALL_KEPT.asks } : { ...row, status: 'ready', said: INSTALL_KEPT.ready };
    }
    if (phase === 'ready-browser-failed' && id === 'browser') {
      return { ...row, status: 'failed', failure: installPullFailure(PREVIEW_BROWSER_UNREACHABLE, { image: 'lscr.io/linuxserver/chromium@sha256:03e51eb010a4', container: 'github-browser' }) };
    }
    if (phase === 'browser-failed' && id === 'browser') {
      return {
        ...row, status: 'failed', failure: installPullFailure(PREVIEW_BROWSER_RATE, { image: 'lscr.io/linuxserver/chromium@sha256:03e51eb010a4', container: 'github-browser' }),
      };
    }
    if (n === readyUpTo || (['progress', 'browser-failed'].includes(phase) && n < 7) || id === 'browser') {
      const slow = /slow$/.test(phase) && n === readyUpTo;

      const minutes = typicalMs * 0.5 / 60_000;

      return {
        ...row,
        status:      'running',
        startedAt:   now - (slow ? typicalMs * 2.4 : typicalMs * 0.5),
        downloading: slow ? null : (id === 'browser' ? previewDownload('browser', now, minutes) : (n === readyUpTo ? previewDownload('node', now, minutes) : null)),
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

/** What `removed-left` could not delete or end (removalUnfinished). */
export const PREVIEW_REMOVAL_LEFT = { machineKeysLeft: ['/var/lib/rancher/dev-extension/users/u-abc12/.machines'], machinesLeft: ['home-server'] };

/** Every preview id the gate draws, for visual-parity. */
export const SETUP_PREVIEWS = [
  'consent', 'checks-running', 'checks-local', 'checks-nodes', 'checks-size', 'checks-size-warn', 'checks-arch', 'checks-unreadable', 'checks-leftover', 'checks-leftover-terminating', 'checks-leftover-folders', 'checks-leftover-newer',
  'progress', 'progress-slow', 'progress-interrupted', 'progress-browser-failed', 'progress-downloading', 'progress-browser-interrupted', ...Object.keys(PREVIEW_FAILURES).map((id) => `progress-failed-${ id }`),
  'progress-whose', 'progress-whose-lost', 'progress-whose-slow', 'ready-kept-back', 'ready-kept-theirs', 'ready-kept-left', 'ready-kept-said', 'down-whose',
  'ready', 'ready-browser', 'ready-browser-failed', 'ready-browser-long', 'ready-browser-again', 'ready-browser-interrupted', 'down', 'removing', 'removing-stuck', 'removed', 'removed-reinstall', 'removed-left', 'notice', 'remove-review',
  'ready-setup',
];

/**
 * Tools' shared browser for `?browser-preview=` (lap 3b's P4, P5): `downloading` (22 minutes in), `downloading-again`
 * (its third try after a reset), `interrupted` (cut off, waiting to try again) or `failed` (lscr.io unreachable); null
 * for anything else, and the page draws what it read. A preview changes what is drawn and nothing else.
 */
export function previewBrowserRow(search, now = Date.now()) {
  const id = new URLSearchParams(String(search || '')).get('browser-preview') || '';
  const phase = { downloading: 'ready-browser-long', 'downloading-again': 'ready-browser-again', interrupted: 'ready-browser-interrupted', failed: 'ready-browser-failed' }[id];

  return phase ? previewSetupRows(phase, now).find((r) => r.id === 'browser') : null;
}

/** How long `?browser-preview=arriving` downloads before the shared browser is there. */
export const PREVIEW_ARRIVES_MS = 20_000;

/**
 * `?browser-preview=arriving` (lap 5's R2): the shared browser 22 minutes into its download until PREVIEW_ARRIVES_MS
 * after `origin` (when the page first drew it), then Ready with its pod started at that moment, so a capture can watch
 * Tools and Settings read it again as it arrives, against reads it answers itself. Null for any other preview.
 */
export function previewArrivingRow(search, now, origin) {
  if (new URLSearchParams(String(search || '')).get('browser-preview') !== 'arriving') {
    return null;
  }
  const at = origin + PREVIEW_ARRIVES_MS;
  const row = previewSetupRows('ready-browser-long', origin).find((r) => r.id === 'browser');

  return now < at ? row : {
    ...row, status: 'ready', startedAt: 0, downloading: null, tookMs: at - row.firstStartedAt, runningSince: at,
  };
}
