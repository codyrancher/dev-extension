/**
 * One socket for the whole page, instead of a timer in every component.
 *
 * What this replaces: the sidebar asked for the workspace list every five seconds, a rail asked
 * for a pull request's comments every two and a half, a tools strip every ten, a review pane
 * every fifteen - each on its own `setInterval`, each in every open tab, each paying for a
 * session lookup and an apiserver proxy hop to be told nothing had changed. Opening the network
 * panel on a quiet page showed a wall of 200s a second apart.
 *
 * What it is instead: one WebSocket to dev-api carrying every path the page cares about. A
 * topic *is* a GET path this API already serves, and what arrives is byte-for-byte what that
 * path returns - so there is no second implementation of any answer to keep in step, and the
 * fallback when a socket cannot be had is simply to fetch the path on a timer, which is what
 * the page did before.
 *
 * Two transports, because one of them may not be available at all. The browser reaches dev-api
 * through nginx and then the apiserver's proxy for the Service, and an upgrade does not survive
 * that chain - a websocket handshake sent down it arrives at dev-api as an ordinary GET, with
 * the `Upgrade` header gone. A chunked response does survive, so server-sent events are the
 * transport that works where the socket does not. The socket is tried first because it is the
 * better one where it works and a page may well be served straight from dev-api one day; the
 * first attempt that fails without ever opening drops to the stream for the rest of the page's
 * life. Below the transport it is one hub either way, pushing identical frames.
 *
 * That fallback is not a nicety. A shared preview is served with a certificate the browser does
 * not trust, and Chrome refuses a websocket handshake on such an origin with no interstitial and
 * no reason (see sockets.ts) - so a page that only knew how to subscribe would sit there empty.
 * Here the polling is the floor and the socket is what lifts the page off it: whenever the
 * socket is not up, every watch that was given a `fetch` is on its own timer, and the moment it
 * comes up they stop.
 *
 * Since step C5 of the data-model refactor the socket opens through ui-aggregator-api
 * (`streams/hub/proxy/events`), which carries the person to dev-api's same `/events`, and through
 * dev-api's service proxy only for an open that learned the aggregator is absent: a socket cannot say
 * why its handshake was refused, so one through the aggregator that closes without opening is followed
 * by one GET of its path (ui-aggregator-stream.mjs), and only a 404 or a 503 nobody marked sends that
 * open the other way. The event stream, the transport for a chain that carries no socket at all, is
 * reached only when no socket opened on either road. Since P1.3 it opens through the aggregator's
 * devapis/events/proxy/stream once this page's reads have found the aggregator there (devApiLoadUrl), so
 * dev-api knows who subscribes; an EventSource cannot say why it failed, so one through the aggregator
 * that fails before it opens sends the next open by the service proxy.
 */
import { countPageCall, notePageStream } from './page-calls';
import { shapeOf } from './call-counter.mjs';
import {
  DEV_API, devApiLoadUrl, readRegistrarDoc, readWorkspaceStatusDoc,
} from './api';
import { devApi } from './http';
import { backoffMs, wasStable, subscription } from './events-retry.mjs';
import {
  uiAggStreamUrl, uiAggStreamProbe, uiAggStreamGroupKnown, uiAggStreamGroupReady,
} from './ui-aggregator-stream.mjs';
import { newsOf } from './dev-api/news.mjs';
import { note } from './dev-log.mjs';
import { hubMayWatch, onAdminHold } from './admin-hold.mjs';
import { setupHeld, onSetupReleased } from './setup-hold.mjs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

type Listener = (value: Json) => void;

interface Watch {
  path: string;
  every: number;
  listeners: Set<Listener>;
  /** What the page would have fetched; also what it falls back to. */
  read: () => Promise<Json>;
  last?: Json;
  /** The last value serialized, so a poll that brings back the same answer wakes nobody. */
  text: string;
  seen: boolean;
  /** A newer value arrived while the tab was hidden and nobody has been told: see `deliver`. */
  held?: boolean;
  timer: ReturnType<typeof setInterval> | null;
  /** Reads and frames counted as they are asked for or come, and the newest of them delivered: see `ask`. */
  asked: number;
  heard: number;
}

/**
 * The paths a page reads through ui-aggregator-api since step C3, so their poll floor does too: the
 * same document (dev-api's, as the frame carries it), read as the person, with dev-api's route as the
 * fallback while the aggregator is not there to ask. The frames themselves stay on dev-api's socket
 * until streams move (C5).
 */
const AGGREGATED_READS: Record<string, () => Promise<Json>> = {
  '/registrar':         () => readRegistrarDoc(),
  '/workspaces/status': () => readWorkspaceStatusDoc(),
};

/** Nothing heard for this long and the socket is dead however open it claims to be. */
const SILENCE_MS = 70_000;
const WATCHDOG_MS = 15_000;

const watches = new Map<string, Watch>();

/** One of dev-api's paths, fetched - the same call the socket's frames are made of. */
export function readPath(path: string): Promise<Json> {
  return devApi(path);
}

let socket: WebSocket | null = null;
let stream: EventSource | null = null;
/** Which transport is being tried. The socket first; the stream once the socket has failed. */
let transport: 'ws' | 'sse' = 'ws';
let up = false;
let attempts = 0;
let openedAt = 0;
let heardAt = 0;
let sent = '';
let retry: ReturnType<typeof setTimeout> | null = null;
let watchdog: ReturnType<typeof setInterval> | null = null;
let pendingSub = false;
/**
 * Which road the socket opens on (C5): ui-aggregator-api's, every time, unless the open before this one
 * learned it is absent; then dev-api's service proxy for this one open, and `roadWhy` says why.
 */
let road: 'ui-aggregator-api' | 'dev-api' = 'ui-aggregator-api';
let roadWhy = '';
/** Asking why a socket through the aggregator did not open: nothing else is opened meanwhile. */
let probing = false;
/** Waiting to learn the aggregator's group before a socket on its road (connect), and the address the last socket was opened at. */
let waitingGroup = false;
let socketUrl = '';
/** The next event stream opens by dev-api's service proxy: the one before it, through the aggregator, failed before it opened. */
let streamAround = false;

/** Whether the page is in front of someone. A hidden tab polls nothing; the socket stays. */
function visible(): boolean {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden';
}

/**
 * Hand a value to everyone watching, if it is news.
 *
 * The socket only ever sends a path that changed, so this is about the fallback: polling that
 * brings back the same answer should cost a string compare and nothing else. It is the same
 * test the server makes, for the same reason.
 */
function deliver(watch: Watch, value: Json) {
  // `newsOf`, not a plain stringify: `/conversations` carries an age that moves on every read, so
  // comparing the whole answer notified every listener on every tick of a quiet cluster. dev-api
  // drops the same fields deciding what to push, and the two halves disagreeing is its own bug.
  const text = newsOf(value);

  watch.last = value;
  if (watch.seen && text === watch.text) {
    return;
  }
  /*
   * A hidden tab keeps the latest and tells nobody.
   *
   * What listens is the page reacting - a sidebar sweep on a registrar frame, a rail re-reading its
   * agents on a status - and in a tab nobody can see that is work for no one: each background tab
   * cost about as much as the one in front. The value is kept (`last`), and handed over once on
   * coming back, newest only (the visibilitychange below). The first value is still delivered, so a
   * page opened in the background has something to draw.
   */
  if (watch.seen && !visible()) {
    watch.held = true;

    return;
  }
  watch.held = false;
  watch.text = text;
  watch.seen = true;
  for (const listener of [...watch.listeners]) {
    try {
      listener(value);
    } catch (e) {
      note(`events: a ${ watch.path } listener threw: ${ (e as Error)?.message || e }`);
    }
  }
}

/**
 * Read a path and deliver the answer, unless something newer was heard while it was on its way: a frame, or the answer
 * to a later read. With the socket up nothing would put the newer one back until the next change. `again` reads once
 * more instead of giving up, for a page that has just changed something the frame may be from before.
 */
function ask(watch: Watch, again = false) {
  const n = ++watch.asked;

  watch.read().then((value) => {
    if (n > watch.heard) {
      watch.heard = n;
      deliver(watch, value);
    } else if (again) {
      ask(watch);
    }
  }).catch(() => {});
}

/** The fallback: ask for the path the way the page used to, on the cadence it used to. */
function startPolling(watch: Watch) {
  if (watch.timer || setupHeld()) {
    return;
  }

  const tick = () => {
    if (visible()) {
      ask(watch);
    }
  };

  watch.timer = setInterval(tick, watch.every);
  tick();
}

function stopPolling(watch: Watch) {
  if (watch.timer) {
    clearInterval(watch.timer);
    watch.timer = null;
  }
}

function pollAll() {
  for (const watch of watches.values()) {
    startPolling(watch);
  }
}

/**
 * What the hub is asked for: every watched path on an administrator's page, and only the person's own until the page
 * knows it is one, or until the wait for that answer lapses (admin-hold.mjs, N=45). A watch of anything else polls
 * meanwhile, and devFetch holds its read.
 */
function hubPaths(): string[] {
  return [...watches.keys()].filter(hubMayWatch);
}

// Once the shell has answered, or the wait for it lapsed, the subscription follows: the rest on an administrator's
// page, or after a lapse; the person's own again after a no.
onAdminHold(() => sendSubscription());

// Once Cluster Setup finishes, start polling and connect fresh through ui-aggregator-api for any held watches.
onSetupReleased(() => {
  if (!watches.size) {
    return;
  }
  road = 'ui-aggregator-api';
  roadWhy = '';
  streamAround = false;
  if (!up) {
    pollAll();
    connect();
  }
});

/**
 * Tell the server what this page wants, once per turn of the event loop.
 *
 * A page that mounts six components registers six watches in one tick; sending six frames that
 * each restate the whole set would be silly, so the send is deferred to a microtask and the
 * last one wins.
 */
function sendSubscription() {
  if (pendingSub || !up) {
    return;
  }
  pendingSub = true;
  Promise.resolve().then(() => {
    pendingSub = false;
    if (!up) {
      return;
    }

    const next = subscription(hubPaths(), sent);

    if (!next.changed) {
      return;
    }
    sent = next.sent;

    if (socket) {
      try {
        socket.send(next.frame);
      } catch {
        // The close handler will pick this up and reconnect.
      }

      return;
    }

    // An event stream carries its subscription in its URL, so changing it means another one.
    // Reconnecting is the whole cost, and a page changes which paths it wants when you
    // navigate rather than continuously.
    if (stream) {
      try {
        stream.close();
      } catch {
        // Already closed.
      }
      stream = null;
      up = false;
      if (watchdog) {
        clearInterval(watchdog);
        watchdog = null;
      }
      openedAt = 0;
      connect();
    }
  });
}

function onFrame(text: string) {
  heardAt = Date.now();

  let message: Json;

  try {
    message = JSON.parse(text);
  } catch {
    return;
  }

  if (!message?.t) {
    return;
  }

  const watch = watches.get(message.t);

  if (!watch) {
    return;
  }
  countPageCall(`push:${ shapeOf(String(message.t)) }`);

  if (message.e) {
    // A path the server cannot answer. Say it once, and let this watch fetch for itself - the
    // socket may be fine and only this one path broken.
    note(`events: ${ message.t } - ${ message.e }`);
    startPolling(watch);

    return;
  }
  stopPolling(watch);
  watch.heard = ++watch.asked;
  deliver(watch, message.d);
}

function scheduleReconnect() {
  if (retry || !watches.size) {
    return;
  }
  attempts += 1;

  const wait = backoffMs(attempts);

  retry = setTimeout(() => {
    retry = null;
    connect();
  }, wait);
}

function dropped() {
  const everOpened = openedAt > 0;
  const tried = road;
  const triedUrl = transport === 'ws' ? socketUrl : '';

  up = false;
  socket = null;
  stream = null;
  sent = '';
  if (watchdog) {
    clearInterval(watchdog);
    watchdog = null;
  }
  // A fallback lasts one open: the next one tries the aggregator again.
  road = 'ui-aggregator-api';
  roadWhy = '';

  // A socket through the aggregator that never opened: ask why before deciding anything (C5). Not
  // for one closed because nothing is watched any more (idle), which needs no answer.
  if (!everOpened && transport === 'ws' && tried === 'ui-aggregator-api' && watches.size) {
    openedAt = 0;
    pollAll();
    probing = true;
    uiAggStreamProbe(triedUrl).then(notOpened);

    return;
  }

  /*
   * A transport that never opened at all is a transport this chain does not carry, so try the
   * other one rather than the same one again every thirty seconds for ever. One that opened and
   * died young is a different fault - something dropping a connection it accepted - and the
   * answer to that is to wait longer, not to change transport.
   */
  if (!everOpened && transport === 'ws') {
    transport = 'sse';
    note('events: no websocket through this path, using the event stream');
    attempts = 0;
  } else if (everOpened && !wasStable(openedAt, Date.now())) {
    note(`events: the ${ transport === 'ws' ? 'socket' : 'stream' } opened and closed again straight away`);
  }
  openedAt = 0;
  // Back to timers while there is nothing pushing, so a page is never frozen waiting for one.
  pollAll();
  scheduleReconnect();
}

/**
 * What the GET after a socket through the aggregator that never opened said (ui-aggregator-stream.mjs).
 * Absent: the same socket by dev-api's service proxy, now. The person refused (403): theirs, not routed
 * around; the poll floor carries the page and the socket is asked for again later. Anything else (426,
 * the aggregator is there; a network error) is the rule from before C5: a socket that never opened is a
 * transport this chain does not carry, so the event stream.
 */
function notOpened(why: { absent: boolean, status: number, why: string }) {
  probing = false;
  if (socket || stream || !watches.size) {
    return;
  }
  notePageStream({
    stream: 'hub', path: why.absent ? 'dev-api' : 'ui-aggregator-api', status: why.status, why: why.why, at: new Date().toISOString(),
  });
  if (why.absent) {
    road = 'dev-api';
    roadWhy = why.why;
    connect();

    return;
  }
  if (why.status !== 403) {
    transport = 'sse';
    note(`events: no websocket through ui-aggregator-api (${ why.why }), using the event stream`);
    attempts = 0;
  }
  scheduleReconnect();
}

/** Where dev-api is listening for each transport, and for the socket, on which road (C5). */
function endpoint(): string {
  if (transport === 'sse') {
    const paths = hubPaths().map((path) => `sub=${ encodeURIComponent(path) }`).join('&');
    const url = `${ DEV_API }/events/stream${ paths ? `?${ paths }` : '' }`;

    return streamAround ? url : devApiLoadUrl(url);
  }

  const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws';

  return uiAggStreamUrl('hub', '/events', road, `${ scheme }://${ window.location.host }`);
}

/**
 * The silence watchdog, armed once something is open.
 *
 * Both transports send a beat, so silence means the same thing on either: whatever is in the
 * middle has stopped passing bytes without telling anybody. Closing is what starts the
 * reconnect.
 */
function armWatchdog() {
  watchdog = setInterval(() => {
    if (up && Date.now() - heardAt > SILENCE_MS) {
      note('events: nothing heard for a minute, reconnecting');
      try {
        socket?.close();
        stream?.close();
      } finally {
        if (!socket) {
          dropped();
        }
      }
    }
  }, WATCHDOG_MS);
}

function opened() {
  up = true;
  openedAt = Date.now();
  heardAt = Date.now();
  sent = '';
  // The timers stop only once a path has actually arrived (see onFrame): until then the page
  // keeps fetching, so switching over costs nothing if this turns out to be useless.
  armWatchdog();
}

function closed() {
  if (wasStable(openedAt, Date.now())) {
    attempts = 0;
  }
  dropped();
}

/**
 * Open the event stream.
 *
 * The subscription is in the URL, because a page cannot talk back on one - so a change of paths
 * means closing this and opening another, which `sendSubscription` does.
 */
function connectStream() {
  const url = endpoint();
  const on = url.startsWith(DEV_API) ? 'dev-api' : 'ui-aggregator-api';
  let open = false;

  try {
    stream = new EventSource(url);
  } catch {
    stream = null;
    scheduleReconnect();

    return;
  }
  sent = subscription(hubPaths(), '').sent;
  stream.onopen = () => {
    open = true;
    streamAround = false;
    notePageStream({
      stream: 'hub', path: on, status: 200, why: '', at: new Date().toISOString(),
    });
    opened();
  };
  stream.onmessage = (event: MessageEvent) => {
    heardAt = Date.now();
    if (typeof event.data === 'string') {
      onFrame(event.data);
    }
  };
  stream.onerror = () => {
    /*
     * EventSource reconnects by itself, which is the one thing it must not do here: its own
     * retry has no jitter and no cap, and it would race the backoff below. So it is closed and
     * reopened on our terms.
     */
    try {
      stream?.close();
    } catch {
      // Already closed.
    }
    streamAround = !open && on === 'ui-aggregator-api';
    closed();
  };
}

function connect() {
  if (socket || stream || probing || waitingGroup || !watches.size || setupHeld() || typeof window === 'undefined') {
    return;
  }
  if (transport === 'ws' && typeof WebSocket === 'undefined') {
    transport = 'sse';
  }
  if (transport === 'sse') {
    if (typeof EventSource === 'undefined') {
      return;
    }

    return connectStream();
  }
  /*
   * The aggregator's address names the group the cluster serves it as, which the page learns from the cluster
   * (install-names.ts). A socket opened before that went to the first group, refused unseen by a cluster that
   * serves the neutral one; the GET after it, by then at the right group, was answered 426, and the page took
   * the event stream: a 426 on every load (phase3-checks.md, U1's dry run). So the socket waits for the group
   * as a read does, a few seconds at most, and takes dev-api's road for this open, as a read does, without it.
   */
  if (road === 'ui-aggregator-api' && !uiAggStreamGroupKnown()) {
    waitingGroup = true;
    uiAggStreamGroupReady().then((known: boolean) => {
      waitingGroup = false;
      if (!known) {
        road = 'dev-api';
        roadWhy = 'the page does not know yet which group ui-aggregator-api is served as';
      }
      connect();
    });

    return;
  }

  socketUrl = endpoint();
  try {
    socket = new WebSocket(socketUrl);
  } catch {
    socket = null;
    transport = 'sse';
    scheduleReconnect();

    return;
  }

  const on = road;
  const because = roadWhy;

  socket.onopen = () => {
    notePageStream({
      stream: 'hub', path: on, status: 101, why: because, at: new Date().toISOString(),
    });
    opened();
    sendSubscription();
  };

  socket.onmessage = (event: MessageEvent) => {
    if (typeof event.data === 'string') {
      onFrame(event.data);
    }
  };

  socket.onerror = () => {
    // `onclose` always follows, and doing the work twice would double the backoff.
  };

  socket.onclose = closed;
}

/** Shut everything down once the last watch has gone, so a page with none holds no socket. */
function idle() {
  if (watches.size) {
    return;
  }
  if (retry) {
    clearTimeout(retry);
    retry = null;
  }
  if (watchdog) {
    clearInterval(watchdog);
    watchdog = null;
  }
  up = false;
  attempts = 0;
  sent = '';
  try {
    socket?.close();
    stream?.close();
  } catch {
    // Already gone.
  }
  socket = null;
  stream = null;
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    // What arrived while hidden, newest only, now that someone can see it.
    if (visible()) {
      for (const watch of watches.values()) {
        if (watch.held) {
          deliver(watch, watch.last);
        }
      }
    }
    if (visible() && !up && !setupHeld()) {
      // Back in front of someone with no socket: fetch now rather than at the end of an
      // interval that has been running against a hidden tab.
      for (const watch of watches.values()) {
        ask(watch);
      }
    }
  });
}

/**
 * Watch a dev-api path, by socket where there is one and by fetching where there is not.
 *
 * `read` is what to call when there is no socket. It defaults to fetching the same path, which
 * is what the page did before and what the server is pushing - so most callers pass only the
 * path and the cadence. Pass one where the page read the value some other way.
 *
 * Returns the unwatch - call it from `beforeUnmount`, the way the `clearInterval` it replaces
 * was called.
 */
export function watch(path: string, onValue: Listener, opts: { every?: number; read?: () => Promise<Json> } = {}): () => void {
  let entry = watches.get(path);
  const created = !entry;

  if (!entry) {
    entry = {
      path,
      every:     Math.max(1_000, opts.every || 10_000),
      listeners: new Set(),
      read:      opts.read || AGGREGATED_READS[path] || (() => readPath(path)),
      seen:      false,
      text:      '',
      timer:     null,
      asked:     0,
      heard:     0,
    };
    watches.set(path, entry);
  }
  entry.listeners.add(onValue);

  // Whatever was last heard, now, so a second component watching the same path is not blank
  // until the next change.
  if (entry.seen) {
    const value = entry.last;

    Promise.resolve().then(() => {
      if (entry.listeners.has(onValue)) {
        onValue(value);
      }
    });
  }

  if (setupHeld()) {
    // Registered and waiting: onSetupReleased starts polling and connects once Cluster Setup finishes.
  } else if (up) {
    sendSubscription();
    // A path the socket's subscription still names, because the page that watched it let go in this same navigation
    // and the next one asked before the subscription went out: the hub never saw it leave, so it sends nothing until
    // the answer changes, and this watcher would be blank till then (the machine page's machines, C11). Read it once.
    if (created && sent.split('\n').includes(path)) {
      ask(entry);
    }
  } else {
    startPolling(entry);
    connect();
  }

  return () => {
    const held = watches.get(path);

    if (!held) {
      return;
    }
    held.listeners.delete(onValue);
    if (!held.listeners.size) {
      stopPolling(held);
      watches.delete(path);
      sendSubscription();
      idle();
    }
  };
}

/**
 * Whether a watched path is arriving by push now: the socket is up and a frame of it has come, so
 * what was last delivered is current until the next one says otherwise. Polling is not this - a
 * poll that fails says nothing to the listeners - so a caller that must know its value is current
 * asks for itself when this is false.
 */
export function pushed(path: string): boolean {
  const held = watches.get(path);

  return up && !!held?.seen && !held.timer;
}

/**
 * Whether the page's socket is up, so a path just watched will arrive as a frame: what lets a reader
 * that has just subscribed wait for its first frame rather than read the path beside it (pr-frames.mjs).
 */
export function socketUp(): boolean {
  return up;
}

/** For a page that has just changed something and does not want to wait for the next read. */
export function nudge(path: string, opts: { force?: boolean } = {}): void {
  const held = watches.get(path);

  if (!held || setupHeld()) {
    return;
  }
  /*
   * `force` is for a listener that declined a value it was handed.
   *
   * A hidden tab's listener returns without acting, but the hub has already recorded that text
   * as delivered - so an unforced re-read on return brings back the same bytes, compares equal,
   * and notifies nobody: the change is consumed by a listener that did nothing with it, and the
   * panel sits on what it knew before the tab went away. Forgetting the text makes the next
   * value news again, so it lands exactly once, on return.
   */
  if (opts.force) {
    held.seen = false;
    held.text = '';
  }
  ask(held, true);
}
