// What the installer keeps current of the shared browser's Deployment, and when it may: the probes that restart its
// container once Chromium is gone and cannot be started again, the flags Chromium starts with and its requests. Until 2026-12-15 the
// Deployment was only ever created, so a cluster that had one would have kept a pod that stays Running with no Chromium.
//
// Changing either replaces the pod, which ends every workspace's browser context, so an existing Deployment is changed
// only while nobody is using the browser. Pure, for node tests; api.ts's ensureGithubBrowserCurrent reads and writes.
import { NODE_BUSY_PERCENT, NODE_BUSY_SH } from './node-busy.mjs';

/**
 * Whether Chromium answers. One that is gone refuses the connection at once. One that takes it and says nothing (curl's
 * 28) is hung on an idle machine and only starved on a full one, where a restart makes it slower still: 21 of them in
 * four hours on 2026-12-27. So silence is no miss when the node was busy (node-busy.mjs) for as long as it lasted.
 */
const SHARED_BROWSER_ASK = {
  command: ['sh', '-c', [
    NODE_BUSY_SH,
    'before=$(cpu_ticks)',
    'curl -sf -m 15 -o /dev/null http://127.0.0.1:9222/json/version; said=$?',
    `[ $said -eq 28 ] && [ "$(cpu_used "$before")" -ge ${ NODE_BUSY_PERCENT } ] && exit 0`,
    'exit $said',
  ].join('\n')],
};

/** Five minutes to start in, then a restart of the container after four misses in a row: a minute for one that is gone. */
export const SHARED_BROWSER_PROBES = {
  startupProbe: {
    exec: SHARED_BROWSER_ASK, periodSeconds: 10, timeoutSeconds: 30, successThreshold: 1, failureThreshold: 30,
  },
  livenessProbe: {
    exec: SHARED_BROWSER_ASK, periodSeconds: 15, timeoutSeconds: 30, successThreshold: 1, failureThreshold: 4,
  },
};

/** The parts of a probe that are ours, whatever the apiserver filled in beside them. */
function sharedBrowserProbeOf(probe) {
  return JSON.stringify([
    probe?.exec?.command || [], probe?.periodSeconds, probe?.timeoutSeconds, probe?.successThreshold, probe?.failureThreshold,
  ]);
}

/**
 * The Deployment as it should be, from the one in the cluster: the probes and CHROME_CLI set on the browser's container,
 * what it asks of the node when that changes (`requests`, undefined to leave it), and everything else as it stands (its
 * image above all, which an existing cluster keeps). null when it is current, or when it has no such container.
 */
export function sharedBrowserDeploymentNext(live, { name, chromeCli, requests }) {
  const containers = live?.spec?.template?.spec?.containers || [];
  const mine = containers.find((c) => c?.name === name);

  if (!mine) {
    return null;
  }
  const probes = Object.keys(SHARED_BROWSER_PROBES);
  const env = mine.env || [];
  const current = requests === undefined && env.find((e) => e?.name === 'CHROME_CLI')?.value === chromeCli &&
    probes.every((key) => sharedBrowserProbeOf(mine[key]) === sharedBrowserProbeOf(SHARED_BROWSER_PROBES[key]));

  if (current) {
    return null;
  }
  const set = { name: 'CHROME_CLI', value: chromeCli };
  const next = {
    ...mine, ...SHARED_BROWSER_PROBES, ...(requests === undefined ? {} : { resources: { requests: requests || {} } }), env: env.some((e) => e?.name === 'CHROME_CLI') ? env.map((e) => (e?.name === 'CHROME_CLI' ? set : e)) : [...env, set],
  };

  return {
    ...live,
    spec: { ...live.spec, template: { ...live.spec.template, spec: { ...live.spec.template.spec, containers: containers.map((c) => (c === mine ? next : c)) } } },
  };
}

/** A context a script asked for this recently may still be driven, whatever its conversation says. */
export const SHARED_BROWSER_QUIET_MS = 15 * 60_000;

/** How often a page asks again whether the browser is free, while its Deployment waits to be changed. */
export const SHARED_BROWSER_RETRY_MS = 5 * 60_000;

/** Two reads this far apart have to find nobody using it: one read can fall between two steps of a review. */
export const SHARED_BROWSER_CONFIRM_MS = 60_000;

/**
 * Who is using the browser, in a few words, or '' when its pod may be replaced: `browser` is dev-api's
 * GET /browser/contexts and `conversations` its listing. Anything that could not be read counts as in use, a browser
 * that did not answer too: a busy one misses a read, and what a restart would interrupt is not known. In the default
 * context only the browser's own github.com tab is nobody's: dev-api uploads a review's evidence from a tab there, and
 * people sign in there.
 */
export function sharedBrowserInUse({ browser, conversations, now }) {
  if (browser?.reachable !== true || !Array.isArray(browser.shared) || !Array.isArray(conversations)) {
    return 'who is using it could not be read';
  }
  if ((browser.others || []).length) {
    return 'a sign-in is being made in it';
  }
  const keeper = browser.shared.findIndex((t) => /^https:\/\/github\.com\/?$/.test(String(t?.url || '')));

  if (browser.shared.some((t, n) => n !== keeper)) {
    return 'a tab is open in it';
  }
  const working = new Set(conversations.filter((c) => c?.state && c.state !== 'idle').map((c) => c.workspace));
  const busy = (browser.contexts || []).find((c) => c?.live && (working.has(c.workspace) || !(now - Date.parse(c.used || '') >= SHARED_BROWSER_QUIET_MS)));

  return busy ? `${ busy.workspace } is using it` : '';
}

/**
 * What a read of it comes to: `{ replace, quietAt, waitMs }`. The pod is replaced on the second read in a row that
 * finds nobody, a minute after the first (`quietAt`, carried by the caller). One found too long ago, by a tab that
 * slept, is a first read again.
 */
export function sharedBrowserTurn({ using, quietAt, now }) {
  if (using) {
    return { replace: false, quietAt: 0, waitMs: SHARED_BROWSER_RETRY_MS };
  }
  const since = now - quietAt;

  if (!quietAt || since > 3 * SHARED_BROWSER_CONFIRM_MS) {
    return { replace: false, quietAt: now, waitMs: SHARED_BROWSER_CONFIRM_MS };
  }

  return since >= SHARED_BROWSER_CONFIRM_MS ? { replace: true, quietAt: 0, waitMs: 0 } : { replace: false, quietAt, waitMs: SHARED_BROWSER_CONFIRM_MS - since };
}
