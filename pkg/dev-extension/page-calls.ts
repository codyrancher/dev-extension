/**
 * What this page calls, counted by kind: `window.__devCalls.report(5)` gives the last five whole
 * minutes, `window.__devCalls.writes()` the latest changes and the path each took (step C2; since C4a
 * every write to dev-api, and the stage store's and preferences' writes), and
 * `window.__devCalls.reads()` the latest reads moved behind ui-aggregator-api and the path that
 * served each (step C3), and `window.__devCalls.streams()` the latest streams opened and the road each
 * took (step C5), and `window.__devCalls.prefs(path)` what this tab has heard of the person's
 * preferences (step 13), and `window.__devCalls.pin()` the release pin this load read (live dev
 * Phase 5a). The browser half of the data-model refactor's measure (agents/docs/data-model/refactor-plan.md,
 * step 0); dev-api's half is GET /system/calls.
 *
 * Counted where the requests leave the page rather than at each call site - fifteen-odd places
 * fetch, and more open sockets - so nothing is missed and nothing has to remember to count. `fetch`
 * is nearly all the extension's own; `xhr:` is mostly Rancher's (its store uses XHR) and is kept
 * apart for that reason. Only counting: every call goes through unchanged.
 */
import { callCounter, browserCallKey } from './call-counter.mjs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const counter = callCounter();

/** Count one call; events.ts counts each pushed frame through this. */
export function countPageCall(key: string, n = 1): void {
  counter.count(key, n);
}

/**
 * One change the page made, and which path made it (ui-aggregator-write.mjs). For a stop (C2) `action`
 * is `stop` and `name` the workspace; for a write to dev-api (C4a) `action` is its method and its
 * route's shape (a start is POST /workspaces/{name}/running) and `name` the route itself. `path` is
 * the road it took: `ui-aggregator-api`, `dev-api` (its service proxy, the fallback), or `steve` for
 * the stage store and preferences written as before C4a, while dev-api's routes for them are absent.
 * Since C4b also each Kubernetes write the aggregator makes as the person (`action` its verb and
 * resource, `delete installations`, `name` the object), `steve` when it was made as before because the
 * aggregator was not there to ask; and an automation's definition (`PUT /automations/{name}`), `steve`
 * while dev-api's route for it is absent.
 */
export interface PageWrite {
  action: string;
  name: string;
  path: 'ui-aggregator-api' | 'dev-api' | 'steve';
  status: number;
  why: string;
  at: string;
}

/**
 * How many of the latest changes (and, since C3, reads) are kept: enough to read back the last few.
 * Fifty since C4a, when every write to dev-api began to be noted, so a check made a minute after its
 * write still finds it among a busy page's others.
 */
const WRITES_KEPT = 50;
const writes: PageWrite[] = [];

/**
 * Note a change and the path it took, since step C2 moved the first one behind ui-aggregator-api with
 * dev-api as its fallback: `window.__devCalls.writes()` lists the latest, so a check can tell that a
 * stop went through the aggregator and the fallback was not used. Counted too, as `write:<action> via
 * <path>`, so a report shows how often each path is taken.
 */
export function notePageWrite(write: PageWrite): void {
  writes.push(write);
  if (writes.length > WRITES_KEPT) {
    writes.shift();
  }
  counter.count(`write:${ write.action } via ${ write.path }`);
}

/** One read moved behind ui-aggregator-api, and which path served it (ui-aggregator-read.mjs). */
export interface PageRead {
  resource: string;
  path: 'ui-aggregator-api' | 'dev-api';
  status: number;
  why: string;
  at: string;
}

const reads: PageRead[] = [];

/**
 * Note a read and the path that served it, since step C3 moved the workspace list and the statuses
 * behind ui-aggregator-api with dev-api's service proxy as the fallback: `window.__devCalls.reads()`
 * lists the latest, so a check can tell the sidebar's rows came through the aggregator. Counted too,
 * as `read:<resource> via <path>`, beside the request's own `k8s:list <resource>` or `dev-api:GET`.
 */
export function notePageRead(read: PageRead): void {
  reads.push(read);
  if (reads.length > WRITES_KEPT) {
    reads.shift();
  }
  counter.count(`read:${ read.resource } via ${ read.path }`);
}

/** One stream opened (or refused) and the road it took (ui-aggregator-stream.mjs). */
export interface PageStream {
  /** hub, chat, terminal or agents. */
  stream: string;
  path: 'ui-aggregator-api' | 'dev-api';
  /** 101 for a socket that opened, an event stream's HTTP status, or what the road answered when it did not. */
  status: number;
  why: string;
  at: string;
}

const streams: PageStream[] = [];

/**
 * Note a stream and the road it took, since step C5 moved the page's streams behind ui-aggregator-api
 * with dev-api's service proxy as the fallback while it is absent: `window.__devCalls.streams()` lists
 * the latest, so a check can tell the hub, a chat and a terminal opened through the aggregator. A socket
 * is noted when it opens (101), and when its open is refused and the page has asked why (the status the
 * road answered: a 404 or a 503 is the fallback's cue, `path: 'dev-api'`). Counted too, as
 * `stream:<kind> via <path>`, beside the socket's own `socket:` count.
 */
export function notePageStream(stream: PageStream): void {
  streams.push(stream);
  if (streams.length > WRITES_KEPT) {
    streams.shift();
  }
  counter.count(`stream:${ stream.stream } via ${ stream.path }`);
}

/**
 * What `window.__devCalls.prefs(path?)` answers: prefs.ts says how many pushes of the person's
 * preferences this tab has heard and, for a path, whether this tab's copy has it - never its value
 * (step 13), so a check of two tabs can tell the second one heard the first one's change.
 */
let prefsProbe: ((path?: string) => Any) | null = null;

export function setPrefsProbe(probe: (path?: string) => Any): void {
  prefsProbe = probe;
}

/**
 * What `window.__devCalls.prFrames()` answers: reviews.ts says, for each pull request the page holds
 * as pushed frames (pr-frames.mjs, step 14), its findings and drafted replies as counts and when its
 * composed state last changed - never a finding's words - so a check can see a push land with nothing
 * opened on the page.
 */
let prFramesProbe: (() => Any) | null = null;

export function setPrFramesProbe(probe: () => Any): void {
  prFramesProbe = probe;
}

/**
 * What `window.__devCalls.pin()` answers: api.ts says what this load read of the release pin (release-pin.mjs), this
 * tab's release, whether the pin keeps it from installing, and which installers it kept from writing (Phase 5a), so a
 * check can see a pinned load write nothing without opening Settings.
 */
let releasePinProbe: (() => Any) | null = null;

export function setReleasePinProbe(probe: () => Any): void {
  releasePinProbe = probe;
}

/**
 * What `window.__devCalls.install()` answers: release-install.ts says what this tab did about the runner's releases
 * (Phase 5c: the claim it took or lost, each upgrade attempt, what it recorded and what it told the person), so a
 * check can see which of two tabs upgraded without reading the page.
 */
let releaseInstallProbe: (() => Any) | null = null;

export function setReleaseInstallProbe(probe: () => Any): void {
  releaseInstallProbe = probe;
}

/**
 * What `window.__devCalls.finish()` answers: finish-update.ts says how this tab's Finish run stands and each call of it
 * that failed or answered unclearly, with why (N=27), so a stop can be told from one call that failed through the proxy.
 */
let finishProbe: (() => Any) | null = null;

export function setFinishProbe(probe: () => Any): void {
  finishProbe = probe;
}

/** What kind of socket a URL opens. */
function socketKind(url: string): string {
  if (/\/exec\?/.test(url)) {
    return 'exec';
  }
  // The page's streams through ui-aggregator-api, since step C5: `ui-aggregator-api hub`, `... chat`, `... terminal`.
  const aggregated = /\/namespaces\/dev-system\/streams\/([a-z]+)\/proxy\//.exec(url);

  if (aggregated) {
    return `ui-aggregator-api ${ aggregated[1] }`;
  }
  // A conversation's terminal, through dev-api since step A5b: the exec it replaced counted as `exec`.
  if (/\/services\/https?:dev-api:\d+\/proxy\/conversations\/[^/?]+\/terminal\b/.test(url)) {
    return 'dev-api terminal';
  }
  // An open chat's push, since step A5c: what was `dev-api:GET /agents-api/chat` forty times a minute.
  if (/\/services\/https?:dev-api:\d+\/proxy\/conversations\/[^/?]+\/chat\b/.test(url)) {
    return 'dev-api chat';
  }
  if (/\/services\/https?:dev-api:\d+\/proxy/.test(url)) {
    return 'dev-api events';
  }
  if (/\/v1\/subscribe/.test(url)) {
    return 'steve subscribe';
  }
  if (/:8111\/proxy/.test(url)) {
    return 'state-api';
  }

  return 'other';
}

/** Wrap fetch, XHR, WebSocket and EventSource once, at load. */
export function countPageCalls(): void {
  const w = window as Any;

  if (typeof window === 'undefined' || w.__devCalls) {
    return;
  }
  const origin = window.location.origin;
  const fetchUncounted = window.fetch.bind(window);

  window.fetch = ((input: Any, init?: Any) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;

    counter.count(browserCallKey(init?.method || input?.method || 'GET', String(url || ''), origin));

    return fetchUncounted(input, init);
  }) as typeof window.fetch;

  const open = XMLHttpRequest.prototype.open;

  XMLHttpRequest.prototype.open = function(this: XMLHttpRequest, method: string, url: string | URL, ...rest: Any[]) {
    counter.count(`xhr:${ browserCallKey(method, String(url), origin) }`);

    return (open as Any).call(this, method, url, ...rest);
  } as Any;

  const SocketUncounted = window.WebSocket;

  w.WebSocket = class extends SocketUncounted {
    constructor(url: string | URL, protocols?: string | string[]) {
      counter.count(`socket:${ socketKind(String(url)) }`);
      super(url, protocols);
    }
  };

  if (window.EventSource) {
    const StreamUncounted = window.EventSource;

    w.EventSource = class extends StreamUncounted {
      constructor(url: string | URL, init?: EventSourceInit) {
        counter.count(`socket:${ socketKind(String(url)) } (sse)`);
        super(url, init);
      }
    };
  }

  w.__devCalls = { report: (minutes = 5) => counter.report(minutes), writes: () => writes.slice(), reads: () => reads.slice(), streams: () => streams.slice() };
  // Step 13: what this tab has heard of the person's preferences (setPrefsProbe).
  w.__devCalls.prefs = (path?: string) => prefsProbe?.(path) ?? null;
  // Step 14: the pull requests this tab holds as pushed frames, as counts (setPrFramesProbe).
  w.__devCalls.prFrames = () => prFramesProbe?.() ?? null;
  // Live dev Phase 5a: the release pin as this load read it, and the installers it held back (setReleasePinProbe).
  w.__devCalls.pin = () => releasePinProbe?.() ?? null;
  // Live dev Phase 5c: what this tab did about the runner's releases (setReleaseInstallProbe).
  w.__devCalls.install = () => releaseInstallProbe?.() ?? null;
  // Multi-user phase 2, N=27: this tab's Finish run and the calls of it that failed (setFinishProbe).
  w.__devCalls.finish = () => finishProbe?.() ?? null;
}
