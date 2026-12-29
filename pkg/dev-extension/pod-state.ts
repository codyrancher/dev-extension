/**
 * Reading the agent pod over HTTP instead of shelling into it, through dev-api.
 *
 * The pod serves what it knows on a small HTTP port - agents-api, seed/agent/state-api.mjs - and
 * dev-api passes a page's reads of it through: `GET /agents-api/<route>` (server.mjs,
 * serveAgentsApi). Until step A3 of the data-model refactor the browser went to the pod itself,
 * through the apiserver's `pods/<name>:<port>/proxy`, with a token it got by exec and a service it
 * started, and replaced when it fell behind, by exec. dev-api holds the token and supervises the
 * service now (dev-api/agents-api.mjs), so a page does none of that and needs no pod's name: it
 * asks dev-api, the way it asks dev-api everything else.
 *
 * ── What this is worth ──────────────────────────────────────────────────────────────────────
 *
 * An exec is a WebSocket handshake and a forked process per command. A page with two live chats
 * opened about eighty of those a minute, for ever. A GET is neither, and the pod coalesces
 * callers behind one run of the script, so a dozen tabs asking at once cost one fork instead of
 * a dozen.
 *
 * ── When it cannot answer ───────────────────────────────────────────────────────────────────
 *
 * dev-api rolling on a release, a dev-api from before the pass-through, an agents-api that is down
 * or behind the seed, a route it does not serve: each ends in `PodStateUnavailable`, the only thing
 * this throws, with why. Until step A4b every caller took that as "ask the pod the old way" and ran
 * the same read by exec. Since A4b none does: the caller keeps what it last had and says it is not
 * current, or says the value is unavailable. A page reaching into the agent pod behind dev-api's
 * back whenever dev-api is slow is what the partition is for ending, and it hid every outage.
 *
 * The circuit breaker keeps a service that cannot answer from being asked on every tick. It is
 * short now that nothing goes round it by exec: its cooldown is how long a page shows "not
 * current" after a blip, rather than how long it pays an exec instead.
 */

import { DEV_API, devApiResponse } from './api';
import { uiAggStreamUrl, uiAggStreamAnswer } from './ui-aggregator-stream.mjs';
import { notePageStream } from './page-calls';
import { noteRancherAnswer } from './session-guard';

// The same local alias the other modules here use rather than a shared export.
type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

/**
 * Where the reads go: dev-api on the agent pod's own cluster, the local one, which is the dev-api that
 * reaches the `agents-api` Service. A workspace on another cluster has a dev-api of its own, with no
 * agent pod beside it.
 */
const PASS = `${ DEV_API }/agents-api`;

/**
 * The answer shape this browser understands.
 *
 * agents-api sends it on every reply, in the `X-State-Api` header and in the body, and dev-api
 * passes the header through. An older service answering a newer page is the one failure that
 * cannot be seen from the outside - the reply parses and is wrong - so a mismatch means this is
 * not the service this page knows how to talk to. Replacing one that has fallen behind is dev-api's;
 * until it has, what this page reads of it is unavailable.
 */
const WANT_VERSION = 3;

/**
 * How long a service that could not answer is left alone before it is tried again: long enough
 * that a page polling every second and a half does not hammer a dev-api that is being replaced,
 * short enough that a blip is not a minute of "not current" (it was 60 s while exec stood behind it).
 */
const COOLDOWN_MS = 10_000;
/**
 * The cooldown after a request that never reached dev-api (`fetch` threw: "Failed to fetch", an abort), doubling
 * with each one in a row up to UNREACHED_COOLDOWN_LONGEST_MS. That is a phone's tab making its first requests before
 * its network is back, or a request dropped while dev-api rolls - over in a second as a rule - and ten seconds of
 * refusing every read after one of them was ten seconds of a chat saying it could not read (2026-12-03). Such a
 * request costs dev-api nothing; a service that answers badly still waits the whole COOLDOWN_MS.
 */
const UNREACHED_COOLDOWN_FIRST_MS = 1_000;
const UNREACHED_COOLDOWN_LONGEST_MS = 4_000;
/**
 * How long a route that came back 404 is left before it is asked for again.
 *
 * A route, not the service: everything else it serves is fine, and the circuit stays closed. It is
 * asked again because both of the 404s it can be come right on their own - dev-api replaces an
 * agents-api started before the seed had the route, and a dev-api from before the pass-through is
 * replaced on the next release.
 */
const ROUTE_RETRY_MS = 15_000;
/** How long a 401 waits before it is asked once more: a session being renewed answers that for a moment. */
const RETRY_401_MS = 800;
/** A read that takes longer than this is not one a page can wait for. */
const READ_TIMEOUT_MS = 10_000;
/**
 * How old an answer may be before it is not worth having.
 *
 * The pod serves the last good value immediately and refreshes behind it, so a wedged script
 * gives a fast stale answer rather than a slow fresh one - which is what a caller wants, up to
 * a point. Past this the staleness is the news, and the caller says it rather than showing it.
 */
const MAX_AGE_MS = 60_000;

/** The one error this throws: the value cannot be had through dev-api now, and why. */
export class PodStateUnavailable extends Error {
  constructor(why: string) {
    super(why);
    this.name = 'PodStateUnavailable';
  }
}

interface Feed {
  /** What this page has asked the pod to watch, built from what it has actually read. */
  names: Set<string>;
  /** The last answer pushed for each name, and when it landed here. */
  pushed: Map<string, { answer: Json; at: number }>;
  /** Aborts the current connection, to reopen with a changed watch list or to give up. */
  stop: AbortController | null;
  /** A reopen already scheduled, so six components mounting at once open one connection. */
  soon: ReturnType<typeof setTimeout> | null;
  /** Consecutive failures, for the backoff. Reset by a connection that delivers anything. */
  failures: number;
  /** Whether the pod is currently pushing. Only then may a pushed answer be used. */
  live: boolean;
}

/** What this page knows about the service: one, since there is one dev-api in front of it. */
const it = {
  /** When the circuit opened; 0 while it is closed. */
  downSince: 0,
  /** How long it stays open: COOLDOWN_MS, or less after a request that never reached dev-api. */
  downFor:   COOLDOWN_MS,
  why:       '',
  /** Requests in a row that never reached dev-api, for their cooldown; any answer sets it back to 0. */
  unreached: 0,
  /**
   * Routes that came back 404, without their query strings, and until when they are left alone.
   *
   * The query string is cut off first. `/chat?id=...&off=...` differs on every poll, so keeping
   * the whole string remembered a path that would never be asked for again and grew without
   * bound while guarding nothing.
   */
  missing:   new Map<string, number>(),
  /** Whether a read has been answered since the circuit last opened: the stream waits for one. */
  heard:     false,
  /** The one connection, and what it is watching. See the stream below. */
  feed:      null as Feed | null,
};

/** The agent pod was started for what is about to be read: what it could not answer while it rested says nothing of now. */
export function podStateBack(): void {
  it.downSince = 0;
}

/** Stop asking for a while, and say why when somebody does. */
function down(why: string, ms = COOLDOWN_MS): PodStateUnavailable {
  it.downSince = Date.now();
  it.downFor = ms;
  it.why = why;
  it.heard = false;
  // A service being left alone means left alone, the stream included.
  it.feed?.stop?.abort();
  if (it.feed) {
    it.feed.live = false;
    it.feed.pushed.clear();
  }

  return new PodStateUnavailable(why);
}

/** What a 404 is remembered as: the route, without the arguments this particular read passed. */
function route(path: string): string {
  return path.split('?')[0];
}

/**
 * One read, or `PodStateUnavailable`.
 *
 * @param path A path the service serves, e.g. `/sessions`, with its query string.
 * @returns The `text` field of the service's answer.
 */
export async function podStateText(path: string): Promise<string> {
  if (it.downSince && Date.now() - it.downSince < it.downFor) {
    throw new PodStateUnavailable(it.why);
  }
  // The cooldown is over: one more try.
  it.downSince = 0;

  const at = route(path);

  if ((it.missing.get(at) || 0) > Date.now()) {
    throw new PodStateUnavailable(`${ at } cannot be read through dev-api`);
  }
  it.missing.delete(at);

  /*
   * The stream first, where it has this answer: no request at all, for the common case of a
   * page asking the same question every few seconds and getting the same answer.
   *
   * Asking is also how the pod learns to watch it. The watch list is not declared anywhere -
   * it is whatever this page has actually read - so the first read of something goes by
   * request, and from then on it arrives on its own.
   */
  const name = feedName(path);

  if (name) {
    const pushed = fromFeed(path);

    if (pushed !== null) {
      return pushed;
    }
    watch(name);
  }

  let {
    status, version, answer, cattleAuth,
  } = await ask(path);

  /*
   * A 401 is asked once more before it is believed.
   *
   * Without a version it is not dev-api's at all: Rancher's cluster proxy refused this tab's
   * session before the request reached dev-api (`{"kind":"Status","code":401}`, measured), and the
   * chat said "Not read just now - dev-api answered 401" over a read nothing had made. A session
   * being refreshed answers that for a moment, so it is asked again after a beat; one that stays
   * refused is said for what it is. With a version it is agents-api not knowing dev-api's token,
   * which dev-api renews as it relays (agents-api.mjs) - again, a moment.
   */
  if (status === 401) {
    await new Promise((resolve) => setTimeout(resolve, RETRY_401_MS));
    ({
      status, version, answer, cattleAuth,
    } = await ask(path));
  }

  // Before the status, because the status is only meaningful from a service this page knows.
  if (version && version !== WANT_VERSION) {
    throw down(`agents-api speaks version ${ version }, this page wants ${ WANT_VERSION }`);
  }
  /*
   * A 404 is the route's problem and not the service's, whichever of the two it is.
   *
   * With a version it is agents-api saying it does not serve this route: a service started before
   * the seed had it, which dev-api replaces. Without one it is dev-api's own: a route it does not
   * pass through, or a dev-api from before the pass-through, for the minute a release takes.
   * Either way everything else is served perfectly well, so this route is left alone for a while
   * and the circuit stays closed. Taking a 404 as "nothing here" is how a whole page once went
   * back to exec for the life of the tab over one route a service was too old to have.
   */
  if (status === 404) {
    it.missing.set(at, Date.now() + ROUTE_RETRY_MS);
    throw new PodStateUnavailable(version ? `agents-api does not serve ${ at } yet` : `dev-api does not pass ${ at } through`);
  }
  if (status === 401) {
    // Still refused: the session guard asks Rancher once whether the session has ended, and the shell logs out if so.
    noteRancherAnswer({ status, cattleAuth, version });
    throw down(version
      ? 'agents-api did not accept dev-api\'s token, which dev-api is renewing: it should read again in a moment'
      : 'Rancher did not accept this tab\'s session (it may have expired): reload the page if this stays');
  }
  if (status < 200 || status >= 300) {
    throw down(`${ version ? 'agents-api' : 'dev-api' } answered ${ status }${ answer?.error ? `: ${ answer.error }` : '' }`);
  }

  const text = readAnswer(answer);

  it.heard = true;

  return text;
}

/**
 * One request, and the version its answer carries: the `X-State-Api` header dev-api passes on,
 * else the body's own. 0 is an answer with neither, which is one of dev-api's own. `cattleAuth` is
 * Rancher's `X-Api-Cattle-Auth`, `false` when Rancher itself refused the tab's session.
 */
async function ask(path: string): Promise<{ status: number; version: number; answer: Json; cattleAuth: string | null }> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), READ_TIMEOUT_MS);

  try {
    // Through ui-aggregator-api from this page's first read (P1.3), so dev-api knows who asks: not the byte helper's
    // road, which waited for another read to find the aggregator, and a drawer or a rail that read only this went by
    // the service proxy all its life. Not devFetch, for the two headers read below, which the aggregator passes back.
    const resp = await devApiResponse(`${ PASS }${ path }`, {
      headers: { accept: 'application/json' },
      signal:  stop.signal,
    });
    const answer = await resp.json().catch(() => null);

    it.unreached = 0;

    return {
      status: resp.status, version: Number(resp.headers.get('x-state-api')) || Number(answer?.version) || 0, answer, cattleAuth: resp.headers.get('x-api-cattle-auth'),
    };
  } catch (e) {
    it.unreached++;
    throw down(`dev-api could not be reached: ${ (e as Error)?.message || e }`, Math.min(UNREACHED_COOLDOWN_LONGEST_MS, UNREACHED_COOLDOWN_FIRST_MS * 2 ** (it.unreached - 1)));
  } finally {
    clearTimeout(timer);
  }
}

function readAnswer(answer: Json): string {
  if (!answer || typeof answer !== 'object') {
    throw down('agents-api answered something that is not an answer');
  }
  if (!answer.ok) {
    // The service is up and saying it has nothing good - a script that has been failing for
    // longer than it is willing to paper over - and its error says why.
    throw new PodStateUnavailable(String(answer.error || 'agents-api has no answer'));
  }

  const age = Number(answer.age);

  if (Number.isFinite(age) && age > MAX_AGE_MS) {
    throw new PodStateUnavailable(`agents-api's answer is ${ Math.round(age / 1000) }s old`);
  }

  return String(answer.text ?? '');
}

/* ── One connection instead of a request each ───────────────────────────────────────────────
 *
 * Every read above is a question whose answer usually has not changed. A page with a chat and a
 * workspace rail open asks the same few of them for ever, and pays a request each time to be
 * told what it already knew. The pod can do that polling itself - once, however many tabs are
 * watching - and say something only when an answer moves.
 *
 * So this opens one stream, `/stream` through dev-api, which pipes it on as it arrives, and lets
 * it fill a cache that `podStateText` reads first.
 *
 * It is a layer, deliberately, and not a rewrite. No caller changes, no component subscribes to
 * anything: a read that the stream has an answer for returns without touching the network, and
 * a read it does not falls through to exactly the request it made before. A stream refused, a
 * proxy that will not hold the connection open, a stream that dies at three in the morning - all
 * of them land back on the request path that already works.
 *
 * The watch list builds itself from what the page actually reads. Nothing has to be declared,
 * and a page that stops reading something keeps watching it until the tab goes - which costs
 * one script run per tick in the pod and saves working out when a component is really finished.
 *
 * Since step C5 of the data-model refactor the stream opens through ui-aggregator-api
 * (`streams/agents/proxy/agents-api/stream`, the same route and query after it), which carries the
 * person to dev-api; dev-api's service proxy is used only when that answers 404 or 503 and nobody
 * marked it, the aggregator absent (ui-aggregator-stream.mjs). An event stream is a fetch, so its
 * answer is read directly: no second request is needed to learn why.
 */

/** How long a reopen waits for other names to join it. */
const FEED_SETTLE_MS = 300;
/** A connection that has delivered nothing for this long is replaced. */
const FEED_SILENCE_MS = 90_000;
const FEED_RETRY_MS = 5_000;
const FEED_RETRY_MAX_MS = 60_000;

/**
 * The watch name for a path, or '' for a read that cannot be streamed.
 *
 * `/chat` is the deliberate absence. It is a cursor read - the browser tells the pod where it
 * got to and the answer depends on that - so it is not one answer that changes, it is a
 * different question every time. Pushing it means the pod tracking each watcher's offsets, which
 * is a different and larger thing than this: the chat's own socket since step A5c
 * (chat-socket.mjs), with `/chat` as what a chat reads while it has none.
 *
 * What each conversation is DOING is not here either: that is dev-api's `/conversations`, pushed
 * on the page's own socket, and this page no longer reads `/states` at all.
 */
function feedName(path: string): string {
  const [at, query] = path.split('?');
  const params = new URLSearchParams(query || '');
  const project = params.get('project') || '';

  if (at === '/sessions') {
    return 'sessions';
  }
  if (at === '/project-sessions') {
    return project ? `sessions:${ project }` : '';
  }
  if (at === '/report') {
    return params.get('workdir') ? `report:${ params.get('workdir') }` : '';
  }

  return '';
}

function feedOf(): Feed {
  if (!it.feed) {
    it.feed = {
      names: new Set(), pushed: new Map(), stop: null, soon: null, failures: 0, live: false,
    };
  }

  return it.feed;
}

/** Ask for this name from now on, reopening the connection once the rush has settled. */
function watch(name: string): void {
  const feed = feedOf();

  if (feed.names.has(name)) {
    return;
  }
  feed.names.add(name);
  if (feed.soon) {
    clearTimeout(feed.soon);
  }
  feed.soon = setTimeout(() => {
    feed.soon = null;
    open().catch(() => {});
  }, FEED_SETTLE_MS);
}

async function open(): Promise<void> {
  const feed = feedOf();

  // Nothing to watch: a page that has been reset (resetPodState), whose old timers end here.
  if (!feed.names.size) {
    return;
  }
  /*
   * Not while the circuit is open, and not before a read has been answered: a page whose every read
   * is failing has nothing a stream could carry, and it is not the stream's place to find out
   * that the service is back. Looked at again later rather than returning for good: a plain return
   * left the stream dead for the life of the tab after any one blip, because nothing else reopens a
   * name already on the list. A read closes the circuit, and the stream follows it.
   */
  if (it.downSince || !it.heard) {
    if (feed.soon) {
      clearTimeout(feed.soon);
    }
    feed.soon = setTimeout(() => {
      feed.soon = null;
      open().catch(() => {});
    }, FEED_RETRY_MS);

    return;
  }
  feed.stop?.abort();

  const names = [...feed.names];
  const stop = new AbortController();

  feed.stop = stop;

  let resp;
  const watching = `/stream?watch=${ encodeURIComponent(names.join(',')) }`;
  const init = { headers: { accept: 'text/event-stream' }, signal: stop.signal };

  try {
    resp = await fetch(uiAggStreamUrl('agents', `/agents-api${ watching }`), init);
    const road = await uiAggStreamAnswer(resp);

    if (road.absent) {
      resp = await fetch(`${ PASS }${ watching }`, init);
    }
    notePageStream({
      stream: 'agents', path: road.absent ? 'dev-api' : 'ui-aggregator-api', status: resp.status, why: resp.ok && !road.absent ? '' : road.why, at: new Date().toISOString(),
    });
  } catch {
    return retry(stop);
  }

  // Refused, or a service of another vintage, whose pushed answers this page cannot read: the
  // request path still works, so this is not news and not a reason to doubt the service.
  if (!resp.ok || !resp.body || Number(resp.headers.get('x-state-api')) !== WANT_VERSION) {
    await resp.body?.cancel().catch(() => {});

    return retry(stop);
  }

  feed.live = true;
  feed.failures = 0;

  const reader = resp.body.getReader();
  const decode = new TextDecoder();
  let buffer = '';
  let heard = Date.now();
  const quiet = setInterval(() => {
    // The pod beats every 25s, so silence for well past that is a connection that is not there
    // any more even though nothing said so.
    if (Date.now() - heard > FEED_SILENCE_MS) {
      stop.abort();
    }
  }, 15_000);

  try {
    for (;;) {
      const { done, value } = await reader.read();

      if (done) {
        break;
      }
      heard = Date.now();
      buffer += decode.decode(value, { stream: true });

      const chunks = buffer.split('\n\n');

      buffer = chunks.pop() || '';
      for (const chunk of chunks) {
        for (const line of chunk.split('\n')) {
          if (!line.startsWith('data:')) {
            continue; // `: open` and `: beat` are comments, and keeping the socket warm is their job.
          }
          let answer;

          try {
            answer = JSON.parse(line.slice(5).trim());
          } catch {
            continue;
          }
          if (answer?.name && !answer.unknown) {
            feed.pushed.set(answer.name, { answer, at: Date.now() });
          }
          if (answer?.name && answer.unknown) {
            // This pod does not know that name; stop pretending the stream covers it.
            feed.pushed.delete(answer.name);
          }
        }
      }
    }
  } catch { /* aborted, or the connection broke; both are the same from here */ } finally {
    clearInterval(quiet);
  }

  return retry(stop);
}

/** A connection that ended, for whatever reason, tried again later and never urgently. */
function retry(stop: AbortController): void {
  const feed = feedOf();

  if (feed.stop !== stop) {
    return; // Something already opened a newer one; this is the old connection finishing.
  }
  feed.live = false;
  feed.stop = null;
  feed.pushed.clear();
  feed.failures += 1;

  const wait = Math.min(FEED_RETRY_MS * (2 ** (feed.failures - 1)), FEED_RETRY_MAX_MS);

  if (feed.soon) {
    clearTimeout(feed.soon);
  }
  feed.soon = setTimeout(() => {
    feed.soon = null;
    open().catch(() => {});
  }, wait);
}

/**
 * The pushed answer for this read, if the stream is carrying it.
 *
 * `age` is not checked the way a requested answer's is, and that is the one real difference.
 * A request's age says how long the pod has been unable to produce anything new, which past a
 * minute is worth saying rather than showing. A pushed answer is old precisely because nothing has
 * changed - the pod re-runs the script every couple of seconds and stays silent - so age here
 * means the opposite thing. What still has to hold is `ok`, which the pod turns off once a
 * script has been failing for longer than it is willing to paper over.
 */
function fromFeed(path: string): string | null {
  const feed = it.feed;
  const name = feedName(path);

  if (!feed || !feed.live || !name) {
    return null;
  }
  const held = feed.pushed.get(name);

  if (!held || !held.answer?.ok) {
    return null;
  }

  return String(held.answer.text ?? '');
}

/**
 * Let go of the conversation lists the feed holds, because this page has just changed one.
 *
 * A create, rename, end or fork through dev-api answers after dev-api has had agents-api read the
 * workspace's list again, so a request made now gets the list with the change in it - but a read
 * answered from the feed gets the one pushed before the change, until the stream's next frame. The
 * rail re-lists when a conversation's pane comes or goes, which often lands just after a write, and
 * that re-list put a renamed tab's old title back for ten seconds (measured on 0.3.771). The next
 * read of each goes by request, and the stream fills them in again as it would anyway.
 */
export function forgetPushedLists(): void {
  const feed = it.feed;

  if (!feed) {
    return;
  }
  for (const name of [...feed.pushed.keys()]) {
    if (name === 'sessions' || name.startsWith('sessions:')) {
      feed.pushed.delete(name);
    }
  }
}

/** Tests, and a page that wants to start again from nothing. */
export function resetPodState(): void {
  const feed = it.feed;
  const stop = feed?.stop;

  // Cleared first: `retry` only reopens a connection that is still the current one.
  if (feed) {
    feed.stop = null;
  }
  stop?.abort();
  if (feed?.soon) {
    clearTimeout(feed.soon);
  }
  Object.assign(it, {
    downSince: 0, downFor: COOLDOWN_MS, why: '', unreached: 0, missing: new Map(), heard: false, feed: null,
  });
}

/** What the stream is carrying, for the record and for anything that wants to say so. */
export function podFeedState(): { live: boolean; watching: number; holding: number } {
  const feed = it.feed;

  return { live: !!feed?.live, watching: feed?.names.size || 0, holding: feed?.pushed.size || 0 };
}
