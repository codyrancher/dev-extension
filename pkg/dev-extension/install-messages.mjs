// Every sentence setup says when something goes wrong, and the rule from the cluster's own reason to it (P2's R13,
// R19). One module, so a message cannot exist without its fix line, and node tests map each reason the cluster gives
// (a pod's waiting reason, its events, a refused create, an APIService condition) to the message a person reads.
//
// A message is `{ id, what, quote, fix }`: what failed in plain words, the cluster's reason quoted as it came (never
// shortened past a line), and what to do. `what` may be '' for `stuck`, whose row's own words say it.
//
// Plain JavaScript with no imports, so the page and the tests load the same file.

/** The registries setup pulls from, for the unreachable message. */
export const INSTALL_REGISTRIES = 'Docker Hub and lscr.io';

/** How long a quoted reason may be before it is cut, at a word, with an ellipsis: a pod's message can be a page. */
const QUOTE_MAX = 400;

const PULL_RATE = /toomanyrequests|rate limit|429 too many requests/i;
const PULL_MISSING = /manifest unknown|not found|pull access denied|repository does not exist|requested access to the resource is denied|unauthorized|no matching manifest/i;
const PULL_UNREACHABLE = /i\/o timeout|dial tcp|no such host|connection refused|connection reset|tls handshake timeout|context deadline exceeded|network is unreachable|client\.timeout exceeded|temporary failure in name resolution|eof$/i;
const ADMISSION = /podsecurity|violates|admission webhook|denied the request|privileged|hostpath/i;

/** A reason as it is quoted: one line, trimmed, cut at a word past QUOTE_MAX. */
export function installQuote(reason) {
  const text = String(reason || '').replace(/\s+/g, ' ').trim();

  if (text.length <= QUOTE_MAX) {
    return text;
  }
  const cut = text.slice(0, QUOTE_MAX);

  return `${ cut.slice(0, Math.max(cut.lastIndexOf(' '), QUOTE_MAX - 40)) }…`;
}

/** The registry an image is pulled from, as a person knows it: docker.io for a bare name. */
export function installRegistryOf(image) {
  const parts = String(image || '').split('/');

  return parts.length > 1 && (parts[0].includes('.') || parts[0].includes(':') || parts[0] === 'localhost') ? parts[0] : 'docker.io';
}

/**
 * The registry a pull's reason names, else the image's: a 429 for lscr.io's image is answered by ghcr.io, where it
 * redirects, and the reason says so ("…https://ghcr.io/v2/…: 429 Too Many Requests").
 */
export function installRegistryIn(reason, image) {
  const text = String(reason || '');
  // A registry's API URL first (where a redirect really went), then a quoted image reference; never a docs link.
  const host = (/https?:\/\/([a-z0-9.-]+\.[a-z]{2,})(?::\d+)?\/v2\//i.exec(text) || /"([a-z0-9.-]+\.[a-z]{2,})\/[^"\s]+"/i.exec(text) || [])[1];

  if (!host) {
    return installRegistryOf(image);
  }

  return /(^|\.)docker\.io$/i.test(host) ? 'docker.io' : host.toLowerCase();
}

/** A registry as a person knows it: Docker Hub by its name, every other by its host. */
export function installRegistryName(registry) {
  return !registry || registry === 'docker.io' ? 'Docker Hub' : registry;
}

/** `48 s`, `1 min 12 s`, `4 min`: an elapsed time as the rows say it. */
export function installDuration(ms) {
  const s = Math.max(0, Math.round(Number(ms || 0) / 1000));

  if (s < 60) {
    return `${ s } s`;
  }
  const m = Math.floor(s / 60);
  const rest = s % 60;

  return m >= 10 || !rest ? `${ m } min` : `${ m } min ${ rest } s`;
}

/** `90 s`, `3 min`: a typical time, rounder than an elapsed one. */
export function installTypical(ms) {
  const s = Math.round(Number(ms || 0) / 1000);

  return s <= 120 ? `${ s } s` : `${ Math.round(s / 60) } min`;
}

/** An image as a person reads it, without its digest, and the container it is for when there is one. */
function installImageOf({ image = '', container = '' }) {
  const name = String(image).replace(/@sha256:[0-9a-f]+$/, '');

  return container ? `${ name }, the image of the ${ container } container` : name;
}

/**
 * The message for each failure, by id. `v` fills the angle brackets: `kind`, `name`, `owner`, `registry`, `image`,
 * `version`, `service`, `pod`, `container`, `object`.
 */
export const INSTALL_FAILURES = {
  privileged: () => ({
    what: 'This cluster refused Dev\'s agent pod. Nothing else has been created.',
    fix:  'Dev\'s agent needs a privileged pod. A security policy on this cluster blocks it in the dev-agents namespace. Allow privileged pods there, then press Retry setup.',
  }),
  'create-refused': (v) => ({
    what: `Rancher refused to create ${ v.kind } ${ v.name }.`,
    fix:  'Your account could not create it. Setup needs a Rancher administrator.',
  }),
  'create-conflict': (v) => ({
    what: `Rancher refused to create ${ v.kind } ${ v.name }.`,
    fix:  `Something else on this cluster already uses that name: ${ v.owner || 'another owner' }.`,
  }),
  'pull-rate': (v) => ({
    what: `${ installRegistryName(v.registry) } is limiting downloads from this cluster's address.`,
    fix:  'This clears by itself, usually within an hour. Press Retry setup then.',
  }),
  'pull-unreachable': (v) => ({
    what: `This cluster could not reach ${ v.registry } to download ${ installImageOf(v) }.`,
    fix:  `Dev downloads its images from ${ INSTALL_REGISTRIES }. Let this node reach them, then press Retry setup. Private registries and mirrors are not supported yet.`,
  }),
  'pull-missing': (v) => ({
    what: `${ installImageOf(v) } could not be downloaded.`,
    fix:  `This is a fault in Dev ${ v.version }, not in your cluster. Copy the details and report it.`,
  }),
  crash: (v) => ({
    what: `${ v.service } starts and stops.`,
    fix:  `Press Retry setup. If it repeats, open ${ v.pod } in Rancher to read its logs.`,
  }),
  'pending-full': (v) => ({
    what: `${ v.service } can't be placed on the node.`,
    fix:  'The node is full. Free memory or use a larger node, then press Retry setup.',
  }),
  'pending-taint': (v) => ({
    what: `${ v.service } can't be placed on the node.`,
    fix:  'The node refuses ordinary pods. Remove the taint, then press Retry setup.',
  }),
  apiservice: () => ({
    what: 'The API that Rancher serves for Dev is not answering.',
    fix:  'Press Retry setup. While it is in this state, namespaces on this cluster cannot finish deleting; Remove what was created takes it away safely.',
  }),
  stuck: (v) => ({
    what: '',
    fix:  `It may still finish. Open ${ v.object } to see what it is waiting for, or press Retry setup.`,
  }),
};

/** One message, filled in: `{ id, what, quote, fix }`. */
export function installMessage(id, vars = {}, reason = '') {
  const make = INSTALL_FAILURES[id];

  if (!make) {
    throw new Error(`no install message ${ id }`);
  }

  return { id, ...make(vars), quote: installQuote(reason) };
}

/** An image pull's failure from its reason: rate, missing or unreachable; null when the reason is none of them. */
export function installPullFailure(reason, vars) {
  const text = String(reason || '');

  if (PULL_RATE.test(text)) {
    return installMessage('pull-rate', { ...vars, registry: installRegistryIn(text, vars.image) }, text);
  }
  if (PULL_UNREACHABLE.test(text)) {
    return installMessage('pull-unreachable', { ...vars, registry: installRegistryOf(vars.image) }, text);
  }
  if (PULL_MISSING.test(text)) {
    return installMessage('pull-missing', vars, text);
  }

  return null;
}

/** A refused create, from the error the API answered with: `{ status, message }`. */
export function installCreateFailure(error, { kind, name, owner = '' }) {
  const status = Number(error?.status || 0);
  const text = String(error?.message || error || '');

  if (status === 409 || /already exists|conflict/i.test(text)) {
    return installMessage('create-conflict', { kind, name, owner }, text);
  }
  if (kind === 'Pod' && ADMISSION.test(text)) {
    return installMessage('privileged', {}, text);
  }

  return installMessage('create-refused', { kind, name }, text);
}

/** The newest event of each pod, reason and message, by pod name: what a pull's real cause is under a BackOff. */
function eventsFor(events, pod) {
  return (events || [])
    .filter((e) => e?.involvedObject?.name === pod)
    .sort((a, b) => String(b.lastTimestamp || b.eventTime || '').localeCompare(String(a.lastTimestamp || a.eventTime || '')));
}

/**
 * A Deployment's failure from its pods and their events, or null while nothing in them is a fault. `vars` carries
 * `service` (the row's words for it), `version` and `object`; `logLine` is the last line a crashing container wrote.
 */
export function installPodFailure({ pods = [], events = [], logLine = '' } = {}, vars = {}) {
  for (const pod of pods) {
    const name = pod?.metadata?.name || '';
    const statuses = [...(pod?.status?.initContainerStatuses || []), ...(pod?.status?.containerStatuses || [])];

    for (const s of statuses) {
      const waiting = s?.state?.waiting || {};
      const reason = String(waiting.reason || '');

      if (/ErrImagePull|ImagePullBackOff|InvalidImageName/.test(reason)) {
        const image = s.image || '';
        // Under a BackOff the message is "Back-off pulling image"; the cause is in the last Failed event.
        const cause = [waiting.message, ...eventsFor(events, name).filter((e) => e.reason === 'Failed').map((e) => e.message)]
          .find((m) => m && !/^Back-off pulling image/i.test(m)) || waiting.message || reason;

        const at = {
          ...vars, image, pod: name, container: s.name || '',
        };

        return installPullFailure(cause, at) || installMessage('pull-unreachable', { ...at, registry: installRegistryOf(image) }, cause);
      }
      if (reason === 'CrashLoopBackOff' || (s?.restartCount >= 3 && s?.lastState?.terminated)) {
        const last = s?.lastState?.terminated || {};
        const quote = logLine || last.message || `${ last.reason || reason }${ last.exitCode !== undefined ? ` (exit ${ last.exitCode })` : '' }`;

        return installMessage('crash', { ...vars, pod: `pod/${ name }` }, quote);
      }
    }
    const scheduled = (pod?.status?.conditions || []).find((c) => c.type === 'PodScheduled');

    if (scheduled?.status === 'False' && scheduled.reason === 'Unschedulable') {
      const text = String(scheduled.message || '');

      return installMessage(/taint/i.test(text) && !/insufficient/i.test(text) ? 'pending-taint' : 'pending-full', vars, text);
    }
  }

  return null;
}

/** The APIService's failure from its Available condition, or null while it is available or still unread. */
export function installApiServiceFailure(apiService) {
  const available = (apiService?.status?.conditions || []).find((c) => c.type === 'Available');

  if (!available || available.status === 'True') {
    return null;
  }

  return installMessage('apiservice', {}, `${ available.reason || 'Unavailable' }: ${ available.message || '' }`.replace(/: $/, ''));
}

/** The words after a row's label, by state, with its times: "Starting · 48 s, usually 90 s". */
export function installRowWords({ state, elapsedMs = 0, typicalMs = 0, tookMs = 0, removal = false }) {
  if (state === 'ready') {
    return tookMs >= 1000 ? `${ removal ? 'Removed' : 'Ready' } · took ${ installDuration(tookMs) }` : (removal ? 'Removed' : 'Ready');
  }
  if (state === 'failed') {
    return 'Failed';
  }
  if (state === 'slow') {
    return `Taking longer than usual · ${ installDuration(elapsedMs) }, usually ${ installTypical(typicalMs) }`;
  }
  if (state === 'running') {
    return `${ removal ? 'Removing' : 'Starting' } · ${ installDuration(elapsedMs) }${ typicalMs ? `, usually ${ installTypical(typicalMs) }` : '' }`;
  }

  return removal ? 'Waiting' : 'Not started';
}

/** Whether a running row is slow: past twice its typical time with no known fault. */
export function installRowSlow({ state, startedAt, typicalMs }, now) {
  return state === 'running' && startedAt > 0 && typicalMs > 0 && now - startedAt > 2 * typicalMs;
}

/**
 * The heading and paragraph over the rows, from how many are slow and failed: "Setup needs a fix" once one has
 * failed, "Setting up Dev…" otherwise (a slow row alone does not change the heading).
 */
export function installHeading({ failed = 0, slow = 0, removal = false }) {
  if (failed) {
    const what = `${ failed === 1 ? 'One step failed' : `${ failed } steps failed` }${ slow ? ` and ${ slow === 1 ? 'one is' : `${ slow } are` } taking longer than usual` : '' }.`;

    return removal ? {
      title: 'Removal needs a fix', text: `${ failed === 1 ? 'One step is stuck' : `${ failed } steps are stuck` }. Retry removal is safe to press any number of times.`,
    } : { title: 'Setup needs a fix', text: `${ what } Nothing is lost: Retry setup only creates what is missing.` };
  }

  return removal ? {
    title: 'Removing Dev…', text: 'Removal runs from this page. If you close it, it picks up where it left off the next time you open Rancher.',
  } : {
    title: 'Setting up Dev…', text: 'Setup runs from this page. If you close it, it picks up where it left off the next time you open Dev.',
  };
}

/** The counter line: "5 of 8 ready · 1 failed · 1 slow". */
export function installCounter({ done, total, failed = 0, slow = 0, removal = false }) {
  return [`${ done } of ${ total } ${ removal ? 'removed' : 'ready' }`, failed ? `${ failed } failed` : '', slow ? `${ slow } slow` : ''].filter(Boolean).join(' · ');
}
