// Every sentence setup says when something goes wrong, and the rule from the cluster's own reason to it (P2's R13,
// R19). One module, so a message cannot exist without its fix line, and node tests map each reason the cluster gives
// (a pod's waiting reason, its events, a refused create, an APIService condition) to the message a person reads.
//
// A message is `{ id, what, quote, fix }`: what failed in plain words, the cluster's reason quoted as it came (never
// shortened past a line), and what to do. `what` may be '' for `stuck`, whose row's own words say it.
//
// Plain JavaScript, importing only plain modules, so the page and the tests load the same file.
import { formatSpacedDuration } from './time-format.mjs';

/** The registries setup pulls from, for the unreachable message. */
export const INSTALL_REGISTRIES = 'Docker Hub and lscr.io';

/** How long a quoted reason may be before it is cut, at a word, with an ellipsis: a pod's message can be a page. */
const QUOTE_MAX = 400;

const PULL_RATE = /toomanyrequests|rate limit|429 too many requests/i;
const PULL_MISSING = /manifest unknown|not found|pull access denied|repository does not exist|requested access to the resource is denied|unauthorized|no matching manifest/i;
const PULL_UNREACHABLE = /i\/o timeout|dial tcp|no such host|connection refused|connection reset|tls handshake timeout|context deadline exceeded|network is unreachable|client\.timeout exceeded|temporary failure in name resolution|eof$/i;
// A layer cut off partway: containerd says "failed to copy" once it is fetching layers, so the registry was reached.
const PULL_PARTWAY = /failed to copy|unexpected eof|short read/i;
const PULL_NOT_REACHED = /dial tcp|no such host|connection refused|temporary failure in name resolution|network is unreachable|tls handshake/i;
const ADMISSION = /podsecurity|violates|admission webhook|denied the request|privileged|hostpath/i;

/** How long a new try of a pull that failed outright must run before it counts as downloading: a refused one fails sooner. */
export const INSTALL_PULL_SETTLE_MS = 60_000;

/** The images setup pulls, by name without tag digest, and their size as a person reads it (install-checks.mjs measured them). */
export const INSTALL_IMAGE_SIZES = { 'node:24': '410 MB', 'lscr.io/linuxserver/chromium': '1.1 GB' };

/** An image without its digest: what the rows name. */
export function installImageName(image) {
  return String(image || '').replace(/@sha256:[0-9a-f]+$/, '');
}

/** An image's size as the rows say it, '' when it is not one setup knows. */
export function installImageSize(image) {
  return INSTALL_IMAGE_SIZES[installImageName(image)] || '';
}

/**
 * Whether a pull's failure is a download cut off partway (lap 3b's P5: "failed to copy: read tcp …: connection reset by
 * peer" after 36 minutes), which the kubelet tries again by itself, rather than a registry this node cannot reach.
 */
export function installPullInterrupted(reason) {
  const text = String(reason || '');

  return PULL_PARTWAY.test(text) && !PULL_NOT_REACHED.test(text) && !PULL_RATE.test(text) && !PULL_MISSING.test(text);
}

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
  return formatSpacedDuration(ms);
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
  kept: () => ({
    what: 'The notes and conversations from before are not back yet.',
    fix:  'Nothing is lost. Press Retry setup. If it repeats, copy the details and report it.',
  }),
  privileged: () => ({
    what: 'This cluster refused Workbench\'s agent pod. Nothing else has been created.',
    fix:  'Workbench\'s agent needs a privileged pod. A security policy on this cluster blocks it in the dev-agents namespace. Allow privileged pods there, then press Retry setup.',
  }),
  'create-refused': (v) => ({
    what: `Rancher refused to create ${ v.kind } ${ v.name }.`,
    fix:  'Your account could not create it. Setup needs a Rancher administrator.',
  }),
  'right-refused': (v) => ({
    what: `${ v.service } runs, but Rancher refused a right it needs.`,
    fix:  'Press Retry setup. If it repeats, copy the details and report it.',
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
    fix:  `Workbench downloads its images from ${ INSTALL_REGISTRIES }. Let this node reach them, then press Retry setup. Private registries and mirrors are not supported yet.`,
  }),
  'pull-interrupted': (v) => ({
    what: `The download of ${ installImageOf(v) }${ v.size ? ` (${ v.size })` : '' } was interrupted partway, and is being retried.`,
    fix:  'Kubernetes tries again by itself within five minutes. Over a slow link a download this large can be cut off more than once. Press Retry setup to try again now.',
  }),
  'pull-missing': (v) => ({
    what: `${ installImageOf(v) } could not be downloaded.`,
    fix:  `This is a fault in Workbench ${ v.version }, not in your cluster. Copy the details and report it.`,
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
    what: 'The API that Rancher serves for Workbench is not answering.',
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

/** The setup's row for the notes and conversations an earlier Workbench kept, by what is happening to them. */
export const INSTALL_KEPT = {
  label: 'Notes and conversations from before', running: 'Bringing them back', asks: 'Waiting for your answer', ready: 'Ready',
};

/** What an administrator is asked when nothing says whose those are, in place of the setup's heading and its line. */
export const INSTALL_WHOSE = {
  title: 'Whose notes and conversations are these?',
  text:  'An earlier Workbench left them here, and nothing says whose they are. “They\'re mine” also gives you the GitHub and Claude sign-ins left with them, so press it only if all of it is yours.',
  lost:  'Your answer did not get through. Press it again.',
};

/**
 * What the setup's last card says became of them (install-state.ts `kept`): `back` the caller's, `theirs` kept for
 * whoever set Workbench up before, `left` for the next administrator, `said` another administrator's by their own word.
 */
export function installKeptLine({ how = '', name = '' } = {}) {
  const lines = {
    back:   'Your notes and conversations from before are back.',
    theirs: name ? `${ name }'s notes and conversations are kept, and are there when ${ name.split(' ')[0] } opens Workbench.` : 'Somebody else\'s notes and conversations are kept, and are there when they open Workbench.',
    left:   'The notes and conversations from before are kept. The next administrator to open Workbench is asked if they are theirs.',
    said:   `${ name || 'Another administrator' } said the notes and conversations from before are theirs. You start with your own.`,
  };

  return lines[how] || '';
}

/** An image pull's failure from its reason: rate, missing or unreachable; null when the reason is none of them. */
export function installPullFailure(reason, vars) {
  const text = String(reason || '');

  if (PULL_RATE.test(text)) {
    return installMessage('pull-rate', { ...vars, registry: installRegistryIn(text, vars.image) }, text);
  }
  if (installPullInterrupted(text)) {
    return installMessage('pull-interrupted', { ...vars, size: installImageSize(vars.image) }, text);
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

/** What refused `name`, a running service, one of its rights, from the problems its install recorded; null when nothing did (V85). */
export function installRightRefused(problems, { service, name }) {
  const [, why] = Object.entries(problems || {}).find(([what, said]) => said && what.startsWith('rbac.') && what.split('/').pop().startsWith(name)) || [];

  return why ? installMessage('right-refused', { service }, why) : null;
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
        // Under a BackOff the message is "Back-off pulling image"; the cause is in the last Failed event that says one,
        // not the kubelet's bare "Error: ImagePullBackOff" beside it, which read as "could not reach" whatever the cause.
        const cause = [waiting.message, ...eventsFor(events, name).filter((e) => e.reason === 'Failed').map((e) => e.message)]
          .find((m) => m && !/^(?:Back-off pulling image|Error: (?:ErrImagePull|ImagePullBackOff)$)/i.test(m)) || waiting.message || reason;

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

/** The kubelet's image events by what they say: a pull started, finished, failed, or waiting out its back-off. */
function installPullEventKind(e) {
  const reason = String(e?.reason || '');
  const message = String(e?.message || '');

  if (reason === 'Pulling') {
    return 'pulling';
  }
  if (reason === 'Pulled') {
    return 'pulled';
  }
  if (reason === 'BackOff' && /^Back-off pulling image/i.test(message)) {
    return 'backoff';
  }
  if (reason === 'Failed' && /^(?:Failed to pull image|Error: (?:ErrImagePull|ImagePullBackOff))/i.test(message)) {
    return 'failed';
  }

  return '';
}

const installEventAt = (e) => Date.parse(e?.series?.lastObservedTime || e?.lastTimestamp || e?.eventTime || e?.firstTimestamp || '') || 0;

// Events carry whole seconds: in a tie the one that ends a try is the newer, since a try that failed at once starts first.
const INSTALL_PULL_RANK = {
  pulling: 0, backoff: 1, failed: 1, pulled: 2,
};

/**
 * One pod's image pull from its events: `{ kind, at, image, since, tries, cause }`, null when it has none. `kind` is
 * the newest (pulling, pulled, failed, backoff); `since` when its first try began, `tries` how many have begun, and
 * `cause` the last failure's reason. A pod's status cannot say this: while the kubelet tries again it keeps the last
 * try's ImagePullBackOff (lap 3b: "did not start" through a second 9-minute download).
 */
export function installPodPull(podName, events) {
  const mine = (events || [])
    .filter((e) => podName && e?.involvedObject?.name === podName)
    .map((e) => ({ e, kind: installPullEventKind(e), at: installEventAt(e) }))
    .filter((x) => x.kind)
    .sort((a, b) => b.at - a.at || INSTALL_PULL_RANK[b.kind] - INSTALL_PULL_RANK[a.kind]);

  if (!mine.length) {
    return null;
  }
  const pulling = mine.find((x) => x.kind === 'pulling');
  const failure = mine.find((x) => x.kind === 'failed' && /^Failed to pull image/i.test(String(x.e.message)));
  const image = (/image "([^"]+)"/.exec(String(pulling?.e.message || failure?.e.message || '')) || [])[1] || '';

  return {
    kind:  mine[0].kind,
    at:    mine[0].at,
    image,
    since: pulling ? (Date.parse(pulling.e.firstTimestamp || '') || pulling.at) : 0,
    tries: pulling ? Math.max(1, Number(pulling.e.count) || 1) : 0,
    cause: failure ? String(failure.e.message).replace(/^Failed to pull image "[^"]*":\s*/i, '') : '',
  };
}

/**
 * What a row is downloading, the one reading setup's rows, the bell and Tools share (lap 3b's P3, P4, P5): `{ image,
 * size, since, tries, pulling, interrupted }`, or null when no download is under way. `pulling` while the kubelet is
 * pulling now: after a failure that was not an interruption, only once the new try has run INSTALL_PULL_SETTLE_MS, so a
 * registry this node cannot reach stays a failure. `interrupted` quotes the last try's reason when it was cut off
 * partway; with `pulling` false the kubelet is waiting out its back-off and tries again by itself.
 */
export function installDownloadOf(pods, events, now) {
  for (const pod of pods || []) {
    const statuses = [...(pod?.status?.initContainerStatuses || []), ...(pod?.status?.containerStatuses || [])];

    if (pod?.metadata?.deletionTimestamp || (statuses.length && statuses.every((s) => s?.state?.running || s?.state?.terminated))) {
      continue;
    }
    const pull = installPodPull(pod?.metadata?.name, events);

    if (!pull || pull.kind === 'pulled') {
      continue;
    }
    const interrupted = pull.cause && installPullInterrupted(pull.cause) ? installQuote(pull.cause) : '';
    const pulling = pull.kind === 'pulling' && (!pull.cause || !!interrupted || now - pull.at >= INSTALL_PULL_SETTLE_MS);

    if (pulling || interrupted) {
      return {
        image: installImageName(pull.image), size: installImageSize(pull.image), since: pull.since, tries: pull.tries, pulling, interrupted,
      };
    }
  }

  return null;
}

/**
 * A download's line under its row, after the row's own word ("Downloading", "Download interrupted"): what, how big and
 * for how long, "node:24 (410 MB) · 6 min so far", and "trying again" once a try was cut off. Why it was cut off, and
 * what to press, is the message under the row (installRowMessage), not this line.
 */
export function installDownloadLine(download, now) {
  if (!download) {
    return '';
  }
  const what = `${ download.image }${ download.size ? ` (${ download.size })` : '' }`;
  const elapsed = download.since ? ` · ${ installDuration(now - download.since) } so far` : '';
  const again = download.pulling && download.interrupted ? ' · trying again; the last try was interrupted' : '';

  return `${ what }${ again }${ elapsed }`;
}

/** The words for a row's download (installDownloadOf): "Downloading", or "Download interrupted" while it waits to try again. */
export function installDownloadWords(download) {
  return download && !download.pulling ? 'Download interrupted' : 'Downloading';
}

/** The words after a row's label, by state: "Starting", "Taking longer than usual", "Ready"; a download's are installDownloadWords. */
export function installRowWords({ state, elapsedMs = 0, removal = false }) {
  if (state === 'ready') {
    return removal ? 'Removed' : 'Ready';
  }
  if (state === 'failed') {
    return 'Failed';
  }
  if (state === 'slow') {
    // A removal takes as long as there is to remove, which says nothing is wrong (V37): so far, and no more.
    return removal ? `Removing · ${ installDuration(elapsedMs) } so far` : 'Taking longer than usual';
  }
  if (state === 'running') {
    return removal ? 'Removing' : 'Starting';
  }

  return removal ? 'Waiting' : 'Not started';
}

/** Whether a running row is slow: past twice its typical time with no known fault, and not downloading. */
export function installRowSlow({
  state, startedAt, typicalMs, downloading = null,
}, now) {
  return state === 'running' && !downloading && startedAt > 0 && typicalMs > 0 && now - startedAt > 2 * typicalMs;
}

/** installRowSlow of an install row as install-state.ts keeps it. */
export function installRowIsSlow(row, now) {
  return installRowSlow({
    state: row?.status, startedAt: row?.startedAt, typicalMs: row?.typicalMs, downloading: row?.downloading,
  }, now);
}

/**
 * How long a slow row, or one whose download was cut off, runs before Retry setup is the page's main button (lap 6's
 * T4). Until then it is offered beside the rows rather than urged: a row slow on a busy link usually finishes by itself.
 */
export const INSTALL_RETRY_MAIN_MS = 3 * 60_000;

/** Whether Retry setup is the main button for the row it is offered for: a failure, or a row running INSTALL_RETRY_MAIN_MS. */
export function installRetryMain(row, now) {
  if (!row) {
    return false;
  }

  return row.status === 'failed' || (row.startedAt > 0 && now - row.startedAt >= INSTALL_RETRY_MAIN_MS);
}

/** A download cut off partway whose next try has not begun: the one download Retry can hurry. */
export function installRowRetrying(row) {
  return row?.status === 'running' && !!row.downloading?.interrupted && !row.downloading.pulling;
}

/**
 * What sits under a row, on setup and on Tools: its failure, its interrupted download, its stuck line, or null. A row
 * setup does not wait for (the shared browser) has a Retry of its own, so its fix names that button (lap 3b's P5).
 */
export function installRowMessage(row, now, { removal = false } = {}) {
  let message = null;

  if (row?.status === 'failed') {
    message = row.failure?.fix ? row.failure : { ...installMessage('stuck', { object: row.resourceLabel }, row.failure?.quote || row.reason || row.detail || ''), what: row.failure?.what || '' };
  } else if (installRowRetrying(row)) {
    message = installMessage('pull-interrupted', { image: row.downloading.image, size: row.downloading.size }, row.downloading.interrupted);
  } else if (installRowIsSlow(row, now) && !removal) {
    message = installMessage('stuck', { object: row.resourceLabel }, row.reason || '');
  }

  return message && row.optional && !removal ? { ...message, fix: String(message.fix || '').replace(/Retry setup/g, 'Retry the shared browser') } : message;
}

/** The shared browser is on its way (running, or failed and offered Retry): Tools says so in place of its session. */
export function installBrowserComing(row) {
  return row?.status === 'running' || row?.status === 'failed';
}

/**
 * How long the shared browser's Chromium is given to answer once its pod runs, before a read it does not answer is
 * a fault. Its row is Ready as soon as the container starts, and on a new Rancher (lap 5) Chromium first answered
 * 30 to 60 s after that, while the desktop and a new profile were made.
 */
export const INSTALL_BROWSER_ANSWER_MS = 2 * 60_000;
/**
 * How long after a page opens a read the shared browser does not answer says nothing while setup's row is still unread
 * (`pending`). A fresh load sets the row some seconds in, once setup's pass reaches it (16 to 18 s in lap 6, T2), and
 * until then a browser still downloading read as one that should be redeployed. A tab that never runs setup (a live
 * one, or not an admin's) keeps the row unread, so this is bounded.
 */
export const INSTALL_BROWSER_ROW_WAIT_MS = 60_000;

/** How often a page reads the shared browser again while it is starting. */
export const INSTALL_BROWSER_ASK_EVERY_MS = 5_000;

/** When the newest container of `pods` started running (ms, the cluster's clock), 0 when none runs. */
export function installPodsRunningSince(pods) {
  let since = 0;

  for (const pod of pods || []) {
    for (const container of pod?.status?.containerStatuses || []) {
      since = Math.max(since, Date.parse(container?.state?.running?.startedAt || '') || 0);
    }
  }

  return since;
}

/** Where setup's row has the shared browser, to notice it arriving: `downloading`, `coming` (starting or failed) or `there`. */
export function installBrowserPhase(row) {
  if (!installBrowserComing(row)) {
    return 'there';
  }

  return row.downloading ? 'downloading' : 'coming';
}

/** The row stopped downloading, or the browser is there: what was read of it before says nothing about it now. */
export function installBrowserArrived(prev, next) {
  return !!prev && prev !== next && (prev === 'downloading' || next === 'there');
}

/**
 * What a page may say from a read of the shared browser itself, its contexts or its github.com session (an answer
 * with `reachable`), beside setup's row (lap 5's R2). Tools was open as the browser arrived and showed the read it
 * took while the image downloaded, "not answering", beside Sign in: the hub sends a path only when its answer changes,
 * and every read until Chromium answered said the same.
 *   `coming`   the row is downloading, starting or failed: its words say so, and nothing of the read;
 *   `reading`  nothing read since this page saw the row arrive (`upAt`), or nothing read at all: say nothing yet;
 *   `checking` read, not answering, and setup's row not read yet (`pending`, or none) within INSTALL_BROWSER_ROW_WAIT_MS
 *              of `openedAt`: it may be downloading, so nothing is said of it until the row says (lap 6's T2);
 *   `starting` read since, not answering, within INSTALL_BROWSER_ANSWER_MS of its pod starting (`runningSince`, or
 *              `upAt` for a row without one);
 *   `up`       it answered;
 *   `down`     it did not answer, and has had its time: the read's words are a fault;
 *   `none`     the person has no browser of their own yet (the answer's `none`), so there is none to wait for.
 * `read` is `{ value, at }`, the answer and when it was asked for or arrived; `upAt` is 0 when the page never saw the
 * row arrive; `openedAt` is when the page opened, 0 for no wait.
 */
export function installBrowserReading(row, read, { upAt = 0, openedAt = 0, now }) {
  if (installBrowserComing(row)) {
    return 'coming';
  }
  if (!read?.value || read.at < upAt) {
    return 'reading';
  }
  if (read.value.reachable !== false) {
    return 'up';
  }
  if (read.value.none) {
    return 'none';
  }
  const since = row?.runningSince || upAt;

  if (since && now - since < INSTALL_BROWSER_ANSWER_MS) {
    return 'starting';
  }

  return (!row || row.status === 'pending') && openedAt && now - openedAt < INSTALL_BROWSER_ROW_WAIT_MS ? 'checking' : 'down';
}

/** What Tools says after the shared browser's state. What it is for is the card's own line, just above it. */
export const INSTALL_BROWSER_TAIL = 'Workbench works without it.';

/**
 * Tools' line for a shared browser still on its way (lap 3b's P4), from the same reading as setup's row: what it
 * downloads and for how long, or that it is starting, then `tail`. A failure or a download cut off is installRowMessage's.
 */
export function installBrowserToolsLine(row, now, tail = INSTALL_BROWSER_TAIL) {
  const download = row?.downloading;
  const end = tail ? ` ${ tail }` : '';

  if (!download?.pulling) {
    return `Your agents' browser is starting.${ end }`;
  }
  const what = `${ download.image }${ download.size ? ` (${ download.size })` : '' }`;
  const elapsed = download.since ? `, ${ installDuration(now - download.since) } so far` : '';

  return download.interrupted ? `The shared browser is downloading ${ what } again${ elapsed }; its last try was interrupted.${ end }` : `The shared browser is still downloading ${ what }${ elapsed }.${ end }`;
}

/**
 * The shared browser as setup's own row reads it, for each page that says it (lap 4's N1): Tools under the browser,
 * and Settings' GitHub browser session row, which offers no sign-in until the browser is up. `state` is '' once it is
 * up (or before the row is read), `coming` (downloading or starting), `retrying` (a download cut off, waiting to try
 * again) or `failed`; `words` are its row's own ("Downloading", "Starting", "Download interrupted", "Failed");
 * `sentence` says what it downloads and for how long, or what happened, then `tail`; `message` is the failure under
 * its row (installRowMessage), null while it is only coming. `starting`: the row is Ready and the browser has not
 * answered yet (installBrowserReading), which is said as a browser still starting (lap 5's R2).
 */
export function installBrowserAccount(row, now, { tail = INSTALL_BROWSER_TAIL, starting = false } = {}) {
  if (!installBrowserComing(row)) {
    return starting ? {
      state: 'coming', words: installRowWords({ state: 'running' }), sentence: installBrowserToolsLine(null, now, tail), message: null,
    } : {
      state: '', words: '', sentence: '', message: null,
    };
  }
  const state = row.status === 'failed' ? 'failed' : (installRowRetrying(row) ? 'retrying' : 'coming');
  const words = state !== 'failed' && row.downloading ? installDownloadWords(row.downloading) : installRowWords({ state: state === 'failed' ? 'failed' : 'running' });
  const head = { failed: 'The shared browser did not start.', retrying: 'The shared browser\'s download was interrupted, and is being retried.' }[state];

  return {
    state,
    words,
    sentence: head ? `${ head }${ tail ? ` ${ tail }` : '' }` : installBrowserToolsLine(row, now, tail),
    message:  state === 'coming' ? null : installRowMessage(row, now),
  };
}

/**
 * "Workbench is ready." and the shared browser still coming (lap 3b's P2): a time left only while its download is within
 * its usual time; past that, how long it has been downloading, and no guess at the rest.
 */
export function installBrowserLine(row, now) {
  const download = row?.downloading;
  const since = download?.since || row?.firstStartedAt || row?.startedAt || now;
  const elapsed = Math.max(0, now - since);
  const typical = row?.typicalMs || 90_000;

  if (installRowRetrying(row)) {
    return 'Workbench is ready. The shared browser\'s download was interrupted and is being retried; Workbench works without it.';
  }
  if (elapsed < typical) {
    return `Workbench is ready. The shared browser finishes downloading in the background (about ${ Math.max(1, Math.ceil((typical - elapsed) / 60_000)) } min).`;
  }

  return `Workbench is ready. The shared browser is still downloading (${ installDuration(elapsed) } so far); Workbench works without it.`;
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
    } : { title: 'Setup needs a fix', text: `${ what } Retry setup creates only what is missing.` };
  }

  return removal ? {
    title: 'Removing Workbench…', text: 'If you close this page, removal picks up where it left off the next time you open Rancher.',
  } : {
    title: 'Setting up Workbench…', text: 'If you close this page, setup picks up where it left off the next time you open Workbench.',
  };
}

/** The counter line: "5 of 8 ready · 1 failed · 1 slow · 2 downloading". */
export function installCounter({
  done, total, failed = 0, slow = 0, downloading = 0, removal = false,
}) {
  return [`${ done } of ${ total } ${ removal ? 'removed' : 'ready' }`, failed ? `${ failed } failed` : '', slow ? `${ slow } slow` : '', downloading ? `${ downloading } downloading` : ''].filter(Boolean).join(' · ');
}
