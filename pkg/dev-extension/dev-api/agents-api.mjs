// agents-api: the agent pod's state service (seed/agent/state-api.mjs), as dev-api uses it.
//
// Reached over the pod network through the `dev-agents/agents-api` Service the install step makes
// (agent.ts), with the token the service checks. And kept running from here: the service is a
// process an exec starts, not something the pod's boot runs (boot.sh is hashed into the pod
// template, and changing it ends every conversation), so until now it ran only once a browser
// had started it. The process holding the lease starts it when it does not answer, takes a new
// token when the pod has minted one, and replaces it when it has fallen behind the seed - one
// exec at a time, backing off, so a pod that cannot run it is not exec'd in a loop.
//
// Since step A3 a page reaches it through dev-api too, rather than through the apiserver's pods
// proxy with a token and a start of its own: `relay` passes one of the reads named below through
// as agents-api answered it.
//
// Since step A5b a page's terminal on a conversation reaches it through dev-api as well: `upgrade`
// opens agents-api's terminal socket as dev-api, and server.mjs pipes it to the page's. Since step
// A5c an open chat's push is the same: agents-api's chat socket, piped to the page's.
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name here is in the server's
// scope: they all start with `agentsApi`/`AGENTS_API`. A Node module cannot be imported here for the
// same reason (server.mjs has its own `net` and `crypto`), so a socket is opened with the `dial`
// the server hands in, and the handshake's key is made with the global Web Crypto.
import { WS_GUID } from './ws-frame.mjs';

/** The Service: agent.ts, agentsApiServiceBody. */
export const AGENTS_API_URL = 'http://agents-api.dev-agents.svc:8111';

/**
 * A person's own pod's agents-api (multi-user phase 3, P3.4): the `agents-api` Service person-pod.mjs makes in their
 * namespace, on the adopted pod's port; AGENTS_API_URL for the adopted pod. '' for a name no namespace has.
 */
export function agentsApiUrlOf(namespace) {
  const ns = String(namespace || '');

  if (ns === 'dev-agents') {
    return AGENTS_API_URL;
  }

  return /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(ns) ? `http://agents-api.${ ns }.svc:8111` : '';
}

/**
 * One supervisor per person's pod (P3.4, plan 2.5), each with its own URL, token and backoff. `of(person, namespace)`
 * is that person's, made on first use by `make({ person, namespace, url })` (agentsApiSupervisor's deps), and made
 * again when their pod is in another namespace. Nothing here finds a pod by a conversation's id: two pods may each
 * hold an `agent-1`, so a route asks `of` for its caller's pod and resolves the id there alone.
 */
export function agentsApiPods({ make }) {
  const pods = new Map();

  function of(person, namespace) {
    const who = String(person || '');
    const url = agentsApiUrlOf(namespace);

    if (!who || !url) {
      return null;
    }
    const had = pods.get(who);

    if (had?.url === url) {
      return had.client;
    }
    const client = make({ person: who, namespace, url });

    pods.set(who, { namespace, url, client });

    return client;
  }

  return {
    of,
    each:   () => [...pods].map(([person, { namespace, client }]) => ({ person, namespace, client })),
    forget: (person) => pods.delete(String(person || '')),
    report: () => Object.fromEntries([...pods].map(([person, { namespace, client }]) => [person, { namespace, ...client.report() }])),
  };
}
/**
 * The answer shape dev-api reads, as the service's VERSION says it.
 *
 * The same number as state-api.mjs's VERSION and pod-state.ts's WANT_VERSION, and a test keeps it
 * so: a browser and dev-api wanting different versions would each replace the service the other
 * had just started.
 */
export const AGENTS_API_VERSION = 3;
export const AGENTS_API_BACKOFF_MS = 30_000;
export const AGENTS_API_BACKOFF_MAX_MS = 10 * 60_000;
/**
 * How long a caller nobody is waiting on - a workspace's setup, an automation - waits for the service
 * to serve a route it lacks: the kubelet's sync of the new seed after a rollout, and the replacement
 * that picks it up. See `patiently`.
 */
export const AGENTS_API_PATIENCE_MS = 120_000;
/** The least time between two of its asks: a replacement still binding its port is asked again this soon. */
const AGENTS_API_PATIENCE_STEP_MS = 5_000;
/** Under the service's own WAIT_MS plus a run of the script: longer is a service that is wedged. */
const AGENTS_API_READ_MS = 12_000;
/** A write: the service's own WRITE_TIMEOUT_MS, and its request timeout behind that, with room. */
export const AGENTS_API_WRITE_MS = 30_000;
/** A stream that has sent nothing for this long has stopped: the service beats every 25 s when idle. */
export const AGENTS_API_SILENT_MS = 60_000;
/** More than any frame the service sends (the whole list, once): past it the stream is not its. */
const AGENTS_API_FRAME_MAX = 8 * 1024 * 1024;

/** How long a terminal's or a chat's upgrade waits for agents-api's answer, which comes before anything is started. */
const AGENTS_API_UPGRADE_MS = 10_000;
/** More than any refusal's headers and body: past it, what answered is not the service. */
const AGENTS_API_UPGRADE_HEAD_MAX = 64 * 1024;

/** A name the Service cannot be found by: the install step has not made it, and an exec cannot. */
const AGENTS_API_NO_SERVICE = new Set(['ENOTFOUND', 'EAI_AGAIN']);

/**
 * The reads a page may make of agents-api through dev-api (`GET /agents-api/<route>`), and nothing
 * else: the ones the browser made through the apiserver's pods proxy until step A3.
 *
 * Reads only, named one by one. agents-api serves more than this - `/conversations`, which dev-api
 * folds into its own document and serves itself, and `/ready`, `/queued`, `/states`, which no page
 * reads - and a route added there is not a route a page can reach until it is added here.
 */
export const AGENTS_API_PASS_READS = ['/sessions', '/project-sessions', '/origins', '/report', '/chat', '/earlier', '/options', '/thinking', '/commands'];
/** The one stream a page follows: the watch names it reads (pod-state.ts, the feed). */
export const AGENTS_API_PASS_STREAMS = ['/stream'];

/**
 * The agents-api route a pass-through path asks for, and whether it streams; null for one that is
 * not passed through. `/agents-api/sessions` is `/sessions`; nothing else in the path is.
 *
 * @returns {{ route: string, stream: boolean } | null}
 */
export function agentsApiPassRoute(pathname) {
  const route = /^\/agents-api(\/[a-z-]+)$/.exec(String(pathname || ''))?.[1] || '';

  if (AGENTS_API_PASS_STREAMS.includes(route)) {
    return { route, stream: true };
  }

  return AGENTS_API_PASS_READS.includes(route) ? { route, stream: false } : null;
}

/**
 * What to do about one answer, before anything in it is believed.
 *
 * `answer` is `{ status, version, code }`: the HTTP status (0 when nothing answered, with the
 * error's `code`) and the version the service put on it - every answer carries one, a 401 and a
 * 404 included, and it is read first because a status means nothing from a service of another
 * vintage.
 *
 *   use      the answer is good
 *   start    nothing is listening (the connection was refused), or the token is not the pod's (a 401:
 *            the pod restarted and minted another). `state-api.sh start` starts it, or just says the
 *            token when it runs. Never for an answer that did not come in time or a connection that
 *            broke: something took that connection, so an exec finds it running and only adds to what
 *            it is slow under (49 of them in four hours on a full machine, 2026-12-27).
 *   restart  it is older than this dev-api reads, or does not serve the path asked for (a 404 from
 *            the right version: a service started before the seed had the route; or a 405, which
 *            is how one from before the writes answered every POST). Replaced once the kubelet
 *            has synced the new seed, which the backoff waits out.
 *   token    as start, for a process that does not hold the lease: it asks for the token with
 *            `state-api.sh status` and starts nothing.
 *   wait     nothing to do now: the answer is not usable and an exec would not help, or this
 *            process may not exec again before `retryAt`.
 *
 * @returns {'use'|'start'|'restart'|'token'|'wait'}
 */
/** Whether agents-api said its seed is older than the one mounted (its `X-State-Seed` header). */
export function agentsApiSeedStale(seed) {
  return /^stale /.test(String(seed || ''));
}

export function agentsApiDecision(answer, {
  want = AGENTS_API_VERSION, holder = true, now = Date.now(), retryAt = 0,
} = {}) {
  const status = Number(answer?.status) || 0;
  const version = Number(answer?.version) || 0;
  let wanted;

  if (status && version > want) {
    // Newer than this process knows: its answers cannot be read, and a restart runs the same seed.
    return 'wait';
  } else if (status && version && version < want) {
    wanted = 'restart';
  } else if (status >= 200 && status < 300) {
    return version === want ? 'use' : 'wait';
  } else if (status === 401) {
    wanted = holder ? 'start' : 'token';
  } else if ((status === 404 || status === 405) && version === want) {
    wanted = 'restart';
  } else if (!status && answer?.code === 'ECONNREFUSED') {
    wanted = 'start';
  } else {
    return 'wait';
  }

  // Replacing or starting the service is the lease holder's; any process may learn the token.
  if (!holder && wanted !== 'token') {
    return 'wait';
  }

  return now < retryAt ? 'wait' : wanted;
}

/** How long after this exec the next may run: doubling from AGENTS_API_BACKOFF_MS to the cap. */
export function agentsApiBackoff(previousMs) {
  return Math.min(Math.max(AGENTS_API_BACKOFF_MS, (Number(previousMs) || 0) * 2), AGENTS_API_BACKOFF_MAX_MS);
}

/**
 * How long a restart waits for the structured turns it would cut (chat-one-interface, open question 1). A structured
 * agent is a child of agents-api, so replacing the process ends its turn, until P4 makes a turn outlive it. A
 * seed-changing install waits this long at most, so a turn that never ends cannot keep the new seed out for good.
 */
export const AGENTS_API_RESTART_HOLD_MS = 10 * 60_000;

/**
 * How often a held restart counts its turns again on its own (W3), so the restart follows the last turn's end, or the
 * hold's, by about this much. Before, it was looked at only on an answer that came after its retryAt, which put the
 * restart tens of seconds after the turn ended, and nothing looked at the ten minutes at all.
 */
export const AGENTS_API_HOLD_LOOK_MS = 2_000;

/**
 * How long a caller that nobody waits on and that has no retry of its own (an automation's run) is patient for: a
 * hold's whole length and a rollout's window after it, so a restart held for structured turns is waited out rather than
 * failing what it had half done (W5).
 */
export const AGENTS_API_HOLD_PATIENCE_MS = AGENTS_API_RESTART_HOLD_MS + AGENTS_API_PATIENCE_MS;

/**
 * How many turns a restart of agents-api would cut, from its listing's records: the structured ones (`acp`,
 * `stream-json`) working or asking. A tmux pane is not counted, since it outlives the restart. Null when the list
 * cannot be said, which holds the restart as a busy one does.
 */
export function agentsApiStructuredBusy(records) {
  if (!records) {
    return null;
  }
  let busy = 0;

  for (const record of records) {
    if ((record?.adapter === 'acp' || record?.adapter === 'stream-json') && (record.state === 'working' || record.state === 'input')) {
      busy++;
    }
  }

  return busy;
}

/**
 * Whether a restart waits now: while `busy` (agentsApiStructuredBusy) is anything but 0, unreadable included, until
 * `holdMs` after `since`, the first time this restart waited (0: it has not yet).
 */
export function agentsApiRestartWaits({
  busy, since = 0, now = Date.now(), holdMs = AGENTS_API_RESTART_HOLD_MS,
}) {
  if (busy === 0) {
    return false;
  }

  return !since || now - since < holdMs;
}

/** The latest a restart held since `since` waits (CC-5's `until`): an ISO time in UTC. */
export function agentsApiHeldUntil(since, holdMs = AGENTS_API_RESTART_HOLD_MS) {
  return new Date(since + holdMs).toISOString();
}

/**
 * A held restart's 503 in words (UP-0), for logs, scripts and agents: the replies it waits for, `busy` (null when they
 * cannot be listed), and `until` as a UTC clock time, since it cannot know the reader's zone.
 */
export function agentsApiHeldWords(busy, until) {
  const replies = busy === null ? 'any running replies' : `${ busy } ${ busy === 1 ? 'reply' : 'replies' }`;

  return `Workbench is updating. It waits for ${ replies } to finish first, until ${ String(until).slice(11, 16) } UTC at the latest.`;
}

/** The token `state-api.sh` prints on every verb, or ''. */
export function agentsApiTokenOf(output) {
  return /^token ([0-9a-f]{16,})$/m.exec(String(output || ''))?.[1] || '';
}

/** Why an answer could not be used, in words for the log and for /system/agents-api. */
export function agentsApiReason(answer, want = AGENTS_API_VERSION) {
  const status = Number(answer?.status) || 0;
  const version = Number(answer?.version) || 0;

  if (!status) {
    return AGENTS_API_NO_SERVICE.has(answer?.code) ?
      `there is no agents-api Service to reach (${ answer.code }): a page has not loaded this extension since it was added` :
      `it did not answer (${ answer?.code || answer?.error || 'no response' })`;
  }
  if (version && version !== want) {
    return `it speaks version ${ version } and this dev-api reads ${ want }`;
  }
  if (status === 401) {
    return 'it does not know this token (401)';
  }
  if (status === 404) {
    return 'it does not serve that path yet (404)';
  }
  if (status === 405) {
    return 'it serves no writes yet (405)';
  }
  if (answer?.body && answer.body.ok === false) {
    return String(answer.body.error || 'it has no answer');
  }

  return `it answered ${ status }`;
}

/**
 * Whether a write certainly did not run, so that asking again cannot do it twice: refused at the
 * token (401, which the service checks before anything else), at a path it does not serve (a 404
 * from this version, or the 405 one from before the writes answered every POST with), or never
 * delivered (nothing listening, no such name). A write that timed out or lost its connection may
 * well have run - a conversation made, a message queued - and is not asked again.
 */
export function agentsApiUnsent(answer, want = AGENTS_API_VERSION) {
  const status = Number(answer?.status) || 0;

  if (!status) {
    return ['ECONNREFUSED', ...AGENTS_API_NO_SERVICE].includes(answer?.code);
  }

  return status === 401 || ((status === 404 || status === 405) && Number(answer?.version) === want);
}

/**
 * Whether an answer says the service is up and does not serve the path: a 404 from the version this
 * dev-api reads, or the 405 one from before the writes answered every POST with. It ran nothing. It
 * was started from a seed older than the route, which the kubelet has not synced into the pod yet or
 * a replacement has not picked up.
 */
export function agentsApiLacking(answer, want = AGENTS_API_VERSION) {
  const status = Number(answer?.status) || 0;

  return (status === 404 || status === 405) && Number(answer?.version) === want;
}

/**
 * Why a caller that can wait should ask again, or '' when it should not. 'lacking' is
 * agentsApiLacking; 'refused' is nothing listening, which is the moment between a replacement's start
 * and its server binding the port (state-api.sh waits for the supervisor, not the port). Neither ran
 * anything. A refusal of the request itself, a timeout or a dropped connection, any of which may have
 * run it, is ''. The supervisor adds 'held', a restart that waits for structured turns (plan 8.2).
 */
export function agentsApiNotYet(answer, want = AGENTS_API_VERSION) {
  if (agentsApiLacking(answer, want)) {
    return 'lacking';
  }

  return !Number(answer?.status) && answer?.code === 'ECONNREFUSED' ? 'refused' : '';
}

/**
 * A write's own refusal, as opposed to the service failing: a 4xx or 5xx from this version with an
 * error in its body. What sessions.sh said goes back to the caller with its status, and the
 * service is not counted as down for it.
 */
export function agentsApiRefusal(answer, want = AGENTS_API_VERSION) {
  const status = Number(answer?.status) || 0;

  return status >= 400 && ![401, 404, 405].includes(status) && Number(answer?.version) === want && typeof answer?.body?.error === 'string' && !!answer.body.error;
}

/**
 * The frames in what a stream has sent so far, and the part after the last whole one.
 *
 * Server-sent events as the service writes them: `data: <json>` and a blank line per frame, and
 * `: open` and `: beat` comments, which say only that it is still there.
 *
 * @returns {{ frames: object[], rest: string }}
 */
export function agentsApiFrames(buffer) {
  const chunks = String(buffer || '').split(/\r?\n\r?\n/);
  const rest = chunks.pop();
  const frames = [];

  for (const chunk of chunks) {
    const data = chunk.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).replace(/^ /, '')).join('\n');

    if (!data) {
      continue;
    }
    try {
      frames.push(JSON.parse(data));
    } catch { /* not a frame of its: skipped, and the stream goes on */ }
  }

  return { frames, rest };
}

/** Bytes as base64, with what a browser has: the handshake's key and the answer it must come back with. */
function agentsApiBase64(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

/**
 * The client: `call(path)` answers the body of a usable reply or throws, supervising on the way;
 * `relay(path)` hands back the reply itself, for a page's read dev-api passes through; `upgrade(path)`
 * opens one of its WebSockets, for a page's terminal dev-api passes through.
 *
 * @param {{ url?: string, want?: number, fetch: Function, exec: (verb: string) => Promise<{ out: string, pod?: string }>,
 *   holder?: () => boolean, log?: (line: string) => void, now?: () => number, readMs?: number,
 *   dial?: (options: { host: string, port: number }, kind: string) => import('node:net').Socket }} deps
 *   `exec` runs `sh /seed/state-api.sh <verb>` in the agent pod and hands back its stdout. `dial`
 *   opens a TCP socket (net.connect), for `upgrade`, told which kind of socket it is for. `running` is false while
 *   the pod is stopped (P3.4): then nothing is exec'd or asked, and every call is refused at once. `busy` says how
 *   many structured turns a restart would cut now (agentsApiStructuredBusy, null when it cannot be said): a restart
 *   waits for them, up to AGENTS_API_RESTART_HOLD_MS. `onAskable` is told when what a caller that gave up waits on may
 *   be over: a held restart ended, an exec ran, or the service answers again after failing (finding 6 of 10012: the
 *   setups waiting on it go on then, not at their retry time).
 */
export function agentsApiSupervisor({
  url = AGENTS_API_URL, want = AGENTS_API_VERSION, fetch: fetchFn, exec, holder = () => true,
  log = () => {}, now = () => Date.now(), readMs = AGENTS_API_READ_MS, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  dial = null, running = () => true, busy = () => 0, timer = (fn, ms) => setTimeout(fn, ms).unref?.(), onAskable = () => {},
}) {
  const held = {
    token:      '',
    version:    0,
    reachable:  false,
    ok:         false,
    answeredAt: 0,
    retryAt:    0,
    backoffMs:  0,
    running:    null,
    lastStart:  null,
    lastError:  '',
    errorAt:    0,
    // The service process this dev-api started, by pid, and whether the next answer names it.
    ours:       0,
    claiming:   false,
    pid:        0,
    // The stream `follow` holds open, as /system/agents-api reports it.
    stream:     {
      open: false, since: 0, frames: 0, frameAt: 0, ended: '', endedAt: 0,
    },
    // The routes `patiently` callers are waiting for, by path, and since when: one spell each.
    waiting:    new Map(),
    // A restart waiting for structured turns: `{ since, busy, pid }`, `pid` the process it would replace.
    restartHeld: null,
    // Whether the held restart's own next look (lookHold) is set.
    holdLook:    false,
    // Patient callers asleep on a held restart (patiently), woken when it is over rather than at their next retryAt.
    holdSleepers: new Set(),
    // The last answer's `X-State-Features`, space- or comma-separated (`adapter-at-birth`).
    features:    '',
    // Whether the last answer was a 401: no token is held, or not this process's.
    refused:     false,
  };

  /** Whether the process that answered last says it does `name` (agents-api's X-State-Features). */
  function hasFeature(name) {
    return String(held.features).split(/[\s,]+/).includes(name);
  }

  /**
   * A stopped pod is its person's to start (POST /me/agent/start, or an automation that starts it first): an exec
   * would start the service in no pod, and a read would only wait out its timeout. `notYet` lets a patient caller
   * wait for the start it asked for.
   */
  const stopped = () => running() === false;
  const STOPPED = 'its person\'s agent is stopped';

  function refuseStopped() {
    return Object.assign(new Error(`agents-api: ${ STOPPED }`), {
      status: 503, upstream: 0, stopped: true, notYet: 'stopped',
    });
  }

  async function ask(path, init = {}, timeoutMs = readMs) {
    try {
      const resp = await fetchFn(`${ url }${ path }`, {
        ...init,
        headers: { accept: 'application/json', ...(held.token ? { 'x-state-token': held.token } : {}), ...(init.headers || {}) },
        signal:  AbortSignal.timeout(timeoutMs),
      });
      const body = await resp.json().catch(() => null);

      return {
        status:   resp.status,
        version:  Number(resp.headers.get('x-state-api')) || Number(body?.version) || 0,
        body,
        seed:     resp.headers.get('x-state-seed') || '',
        features: resp.headers.get('x-state-features') || '',
      };
    } catch (e) {
      const cause = e?.cause || e;

      return {
        status: 0, version: 0, body: null, code: String(cause?.code || cause?.name || ''), error: String(cause?.message || e),
      };
    }
  }

  function heard(answer) {
    held.reachable = answer.status > 0;
    if (answer.version) {
      held.version = answer.version;
    }
    if (answer.status) {
      held.answeredAt = now();
      held.refused = answer.status === 401;
    }
    held.seed = answer.seed || held.seed || '';
    // What the process that answered does beyond its VERSION (`X-State-Features`): none said is none, an older one.
    if (answer.status && typeof answer.features === 'string') {
      held.features = answer.features;
    }
    /*
     * A process running a seed the mount has moved on from: replaced, by the lease holder, in the
     * background and within the backoff, so whatever it has not loaded yet comes from the seed that
     * is there (agents-api's seedImport, and the stranded process of 2026-11-15). Only on the
     * service's own word (`X-State-Seed: stale ...`): an answer that says nothing is not a reason.
     */
    if (agentsApiSeedStale(answer.seed) && answer.version === want && holder() && !held.running && now() >= held.retryAt) {
      // Said once: while the restart waits for structured turns, the wait says it began and how it ended.
      if (!held.restartHeld) {
        log(`it is running seed ${ String(answer.seed).split(' ')[1] || '?' } and ${ String(answer.seed).split(' ')[2] || 'another' } is mounted; running state-api.sh restart`);
      }
      supervise('restart', true);
    }
  }

  /**
   * Whether a restart waits for the structured turns it would cut (agentsApiRestartWaits), said once when it begins
   * and once when it ends. A hold that ends is followed by the restart, so it is dropped here.
   */
  async function restartWaits() {
    let count = await Promise.resolve().then(busy).catch(() => null);
    const had = held.restartHeld;

    /*
     * Not counted for want of the token alone (checks.md, 0.3.10045): a dev-api pod whose first answer was a stale seed's
     * 401 lists nothing, and the restart it held was the one exec that would say the token, so the hold ran its ten
     * minutes with no chat listed or made, and cut whatever was running at the end. `status` says the token and changes
     * nothing; the turns are then counted from agents-api's own list, and held for as a listed count is. A hold already
     * at its bound restarts anyway, and the restart says the token.
     */
    if (!Number.isInteger(count) && held.refused && agentsApiRestartWaits({ busy: null, since: had?.since || 0, now: now() })) {
      log('its turns cannot be counted without its token; running state-api.sh status');
      if (await ran('status', '')) {
        // One not `ok` carries the last list agents-api had, which is not the truth (listingWork).
        const { body } = await ask('/conversations');

        count = body?.ok ? agentsApiStructuredBusy(body.conversations) : null;
      }
    }
    const turns = Number.isInteger(count) ? count : null;
    const turnsSaid = turns === null ? 'its conversations cannot be listed' : `${ turns } structured turn${ turns === 1 ? '' : 's' } running`;

    if (agentsApiRestartWaits({ busy: turns, since: had?.since || 0, now: now() })) {
      if (!had) {
        log(`holding the agents-api restart: ${ turnsSaid }`);
      }
      held.restartHeld = { since: had?.since || now(), busy: turns, pid: had?.pid || held.pid };

      return true;
    }
    if (had) {
      log(turns === 0
        ? `the structured turns ended after ${ Math.round((now() - had.since) / 1000) }s of holding; restarting it`
        : `restarting it anyway after ${ Math.round(AGENTS_API_RESTART_HOLD_MS / 60_000) } minutes of holding: ${ turnsSaid }`);
    }
    held.restartHeld = null;

    return false;
  }

  /** The held restart's next look, AGENTS_API_HOLD_LOOK_MS from now: one set at a time. */
  function armHoldLook() {
    if (held.holdLook || !held.restartHeld) {
      return;
    }
    held.holdLook = true;
    timer(() => {
      held.holdLook = false;
      lookHold().catch((e) => log(`looking at the held restart failed: ${ e?.message || e }`));
    }, AGENTS_API_HOLD_LOOK_MS);
  }

  /**
   * A held restart's own look (W3): its turns counted again, and the restart run once none is left or the hold is over,
   * within AGENTS_API_HOLD_LOOK_MS of either, with nothing asking. Only the lease holder's, of a running pod: a hold
   * replaced meanwhile, or ended, is not looked at again.
   */
  async function lookHold() {
    const had = held.restartHeld;

    if (!had || !holder() || stopped()) {
      return;
    }
    if (held.running) {
      await held.running.catch(() => {});
      armHoldLook();

      return;
    }
    const count = await Promise.resolve().then(busy).catch(() => null);
    const turns = Number.isInteger(count) ? count : null;

    if (held.restartHeld !== had) {
      return;
    }
    if (agentsApiRestartWaits({ busy: turns, since: had.since, now: now() })) {
      had.busy = turns;
      armHoldLook();

      return;
    }
    // supervise counts them once more and says how the hold ended; a turn begun meanwhile holds it again.
    await supervise('restart', true);
  }

  /**
   * Whether `answer` is one that waits on a held restart (plan 8.2): it asks for a restart (an older VERSION, a route
   * this VERSION lacks) while one is held, so a call never gets around the hold.
   */
  function meetsHold(answer) {
    return !!held.restartHeld && agentsApiDecision(answer, { want, holder: holder(), now: now() }) === 'restart';
  }

  /**
   * The 503 a call or a write meets while the restart it asks for is held (CC-5): `busy`, the replies it waits for
   * (null when they cannot be listed), `until`, the latest it waits, and `retryAfter`, the seconds to the hold's next
   * look. Its words are for logs, scripts and agents (agentsApiHeldWords); a page writes its own from the facts.
   */
  function heldError(answer) {
    const { since, busy: turns } = held.restartHeld;
    const until = agentsApiHeldUntil(since);

    return Object.assign(new Error(agentsApiHeldWords(turns, until)), {
      status:     503,
      upstream:   answer.status,
      notYet:     'held',
      busy:       turns,
      until,
      retryAfter: Math.min(AGENTS_API_BACKOFF_MS / 1000, Math.max(1, Math.ceil((held.retryAt - now()) / 1000))),
    });
  }

  /**
   * One exec, shared by every caller that wants one meanwhile. The backoff starts with it.
   *
   * Not doubled for a service that lacks the route asked for (`lacking`). That one is healthy and
   * waiting for the kubelet to sync the seed, which a minute or two settles; the doubling is for a pod
   * that cannot run it at all. Doubled, a caller waiting out a rollout (`patiently`) would see its
   * replacements at 0, 30 and 90 seconds of its two minutes; held to the base, at 0, 30, 60 and 90,
   * so a seed that lands in that time is picked up within about half a minute of landing.
   */
  function supervise(decision, lacking = false) {
    if (!held.running && !stopped()) {
      const verb = decision === 'token' ? 'status' : decision;

      held.running = (async() => {
        // Only a restart replaces a running process: a start finds none, and the token's `status` changes nothing.
        if (verb === 'restart' && await restartWaits()) {
          // No exec, so no backoff of one: looked at again on the first answer after the base wait, and on its own
          // every few seconds (lookHold), whether or not anything asks.
          held.retryAt = now() + AGENTS_API_BACKOFF_MS;
          armHoldLook();

          return;
        }
        // Gone while its restart waited (its pod restarted): there is nothing left to wait for.
        if (verb === 'start' && held.restartHeld) {
          log('it stopped answering while its restart was held, so it is started and the hold is over');
          held.restartHeld = null;
        }
        held.backoffMs = lacking ? AGENTS_API_BACKOFF_MS : agentsApiBackoff(held.backoffMs);
        held.retryAt = now() + held.backoffMs;
        await ran(verb, ` Next exec no sooner than ${ Math.round(held.backoffMs / 1000) }s from now.`);
      })().finally(() => {
        held.running = null;
        // An exec ran (a restart the hold let go, or a start): whoever slept on the hold asks again now.
        if (!held.restartHeld) {
          holdOver();
        }
      });
    }

    return held.running;
  }

  /** `sh /seed/state-api.sh <verb>`, what it said kept for /system/agents-api and logged with `next`: the token it printed, or ''. */
  async function ran(verb, next) {
    const at = new Date(now()).toISOString();

    try {
      const { out, pod } = await exec(verb);
      const said = String(out || '').split('\n').find((line) => line.trim() && !line.startsWith('token ')) || '';
      const token = agentsApiTokenOf(out);

      if (token) {
        held.token = token;
      }
      // `started` only when this exec made the process: `already running` is somebody else's.
      held.claiming = verb !== 'status' && /\bstarted\b/.test(said);
      held.lastStart = {
        at, verb, pod: pod || '', ok: !!token, said: said.slice(0, 200),
      };
      log(`${ verb }${ pod ? ` in ${ pod }` : '' }: ${ said || 'it printed nothing' }${ token ? '' : '; no token, so nothing changes' }.${ next }`);

      return token;
    } catch (e) {
      held.lastStart = {
        at, verb, pod: '', ok: false, said: String(e?.message || e).slice(0, 200),
      };
      log(`${ verb } could not run: ${ e?.message || e }`);

      return '';
    }
  }

  /** The hold is over: every patient caller asleep on it asks again now (W3), not up to the base wait later. */
  function holdOver() {
    for (const wake of held.holdSleepers) {
      wake();
    }
    held.holdSleepers.clear();
    askable();
  }

  /** Whoever gave up waiting on it is told it may be asked again (onAskable), which never fails the caller here. */
  function askable() {
    try {
      onAskable();
    } catch (e) {
      log(`telling its waiters failed: ${ e?.message || e }`);
    }
  }

  /** `sleep(ms)`, or less once the hold is over. */
  async function sleepOnHold(ms) {
    let wake;
    const over = new Promise((resolve) => {
      wake = resolve;
    });

    held.holdSleepers.add(wake);
    try {
      await Promise.race([sleep(ms), over]);
    } finally {
      held.holdSleepers.delete(wake);
    }
  }

  function failed(answer) {
    const reason = agentsApiReason(answer, want);

    held.ok = false;
    // Said once per spell: a pod that has been unreachable for an hour is one line, not sixty.
    if (reason !== held.lastError) {
      log(`${ url } cannot be used: ${ reason }`);
    }
    held.lastError = reason;
    held.errorAt = now();

    return reason;
  }

  /** A usable answer, whoever asked: the service is working again. */
  function fine(answer) {
    const again = !held.ok && !!held.lastError;

    if (again) {
      log(`answering again, version ${ answer.version }`);
    }
    held.ok = true;
    held.lastError = '';
    // Working again: the next failure waits out what is left of this backoff and no more.
    held.backoffMs = 0;
    if (again) {
      askable();
    }
  }

  function used(answer) {
    fine(answer);
    held.pid = Number(answer.body?.service?.pid || answer.body?.pid) || 0;
    if (held.claiming && held.pid) {
      held.ours = held.pid;
      held.claiming = false;
    }
    // A held restart is of one process: replaced meanwhile (by hand, or by the lease's next holder), it needs none.
    if (held.restartHeld && held.pid) {
      if (!held.restartHeld.pid) {
        held.restartHeld.pid = held.pid;
      } else if (held.restartHeld.pid !== held.pid) {
        log(`it was replaced meanwhile (pid ${ held.pid }), so the held restart is not needed`);
        held.restartHeld = null;
        holdOver();
      }
    }

    return answer.body;
  }

  /**
   * The body of a usable answer to `path`, or a thrown 503 that says why. `init.timeoutMs` is for the
   * one kind of read that waits on purpose (a pane coming up, `claude mcp list`'s health checks).
   */
  async function call(path, { timeoutMs = readMs, ...init } = {}) {
    if (stopped()) {
      throw refuseStopped();
    }
    if (held.running) {
      await held.running;
    }

    let answer = await ask(path, init, timeoutMs);

    heard(answer);

    const decision = agentsApiDecision(answer, {
      want, holder: holder(), now: now(), retryAt: held.retryAt,
    });

    if (decision === 'use') {
      return used(answer);
    }
    // An exec another caller started while this one was asking is this one's too; else its own.
    if (held.running || decision !== 'wait') {
      // A held restart says it began and how it ended (restartWaits), not again on every call that meets it.
      if (!held.running && !meetsHold(answer)) {
        log(`${ agentsApiReason(answer, want) }; running state-api.sh ${ decision === 'token' ? 'status' : decision }`);
      }
      await (held.running || supervise(decision, agentsApiLacking(answer, want)));
      answer = await ask(path, init, timeoutMs);
      heard(answer);
      // One exec per call at most: whatever this says, the next one waits for the backoff.
      if (agentsApiDecision(answer, { want, holder: holder(), retryAt: Infinity }) === 'use') {
        return used(answer);
      }
    }
    if (meetsHold(answer)) {
      failed(answer);
      throw heldError(answer);
    }

    const error = new Error(`agents-api: ${ failed(answer) }`);

    error.status = 503;
    // What agents-api itself answered, 0 for nothing: a caller can tell a route it lacks from an outage.
    error.upstream = answer.status;
    error.notYet = agentsApiNotYet(answer, want);
    throw error;
  }

  /**
   * One of the service's writes (`POST <path>` with `payload` as JSON): the body of its answer, or
   * a thrown error.
   *
   * Supervised as `call` is, with one difference that matters: it is asked again after the exec
   * only when it certainly did not run the first time (agentsApiUnsent). A write that timed out may
   * have made a conversation, and making it again would make a second one; that comes back as a
   * 503 that says so. A refusal of the write's own - a bad id, no such conversation - comes back
   * with the status the service gave it and what the script said (`error.status`, `error.message`),
   * and says nothing about whether the service is working. `bytes` is sent as the body instead of
   * `payload`, for an image, whose name and conversation are then in `path`'s query.
   */
  async function write(path, payload = {}, { timeoutMs = AGENTS_API_WRITE_MS, bytes = null } = {}) {
    if (stopped()) {
      throw refuseStopped();
    }
    if (held.running) {
      await held.running;
    }

    const init = bytes
      ? { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: bytes }
      : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) };
    let answer = await ask(path, init, timeoutMs);

    heard(answer);

    let decision = agentsApiDecision(answer, {
      want, holder: holder(), now: now(), retryAt: held.retryAt,
    });

    if (decision !== 'use' && agentsApiUnsent(answer, want) && (held.running || decision !== 'wait')) {
      if (!held.running && !meetsHold(answer)) {
        log(`${ agentsApiReason(answer, want) } (a write to ${ path }); running state-api.sh ${ decision === 'token' ? 'status' : decision }`);
      }
      await (held.running || supervise(decision, agentsApiLacking(answer, want)));
      answer = await ask(path, init, timeoutMs);
      heard(answer);
      decision = agentsApiDecision(answer, { want, holder: holder(), retryAt: Infinity });
    }
    // Working, and nothing more: a write's answer does not say which process gave it, as a read's does.
    if (decision === 'use') {
      fine(answer);

      return answer.body;
    }
    if (agentsApiRefusal(answer, want)) {
      fine(answer);
      const error = new Error(answer.body.error);

      error.status = answer.status;
      error.upstream = answer.status;
      // What else it said: a start that did not attach says what runs and where its first message is (A2, CC-2).
      error.answer = answer.body;
      throw error;
    }

    // Only one that certainly did not run: an older process that answered may have done it, and is not asked again.
    if (agentsApiUnsent(answer, want) && meetsHold(answer)) {
      failed(answer);
      throw heldError(answer);
    }

    const said = failed(answer);
    const error = new Error(`agents-api: ${ said }${ answer.status || agentsApiUnsent(answer, want) ? '' : '; it may have done it' }`);

    error.status = 503;
    error.upstream = answer.status;
    error.notYet = agentsApiNotYet(answer, want);
    throw error;
  }

  /**
   * `fn` - one of this client's calls or writes - for a caller nobody is waiting on, a workspace's
   * setup or an automation, asked again while the service certainly did not do it and should soon be
   * able to (agentsApiNotYet, or a restart held for structured turns), for up to `boundMs`; then the
   * error it last gave. Anything else it throws - a refusal of the request, a timeout, which may have
   * done it - is thrown at once.
   *
   * A rollout is the case: the new dev-api asks for a route the running service was started without,
   * and the new seed takes the kubelet up to a minute or so to put in the pod. Each ask is made when
   * the supervisor may replace the service again (`retryAt`), since an ask before then is refused
   * without a replacement; a refused connection, a replacement still binding its port, is asked again
   * sooner. Said once per route for each spell, and again when it is over.
   */
  async function patiently(what, fn, { boundMs = AGENTS_API_PATIENCE_MS, onHold = null } = {}) {
    const until = now() + boundMs;
    let holding = false;
    // `onHold(error)` while it waits on a held restart, `onHold(null)` once it is not (CC-5: the setup record's `held`).
    const hold = (e) => {
      if (onHold && (e || holding)) {
        holding = !!e;
        onHold(e);
      }
    };
    const over = (said) => {
      if (held.waiting.has(what)) {
        log(`${ said } after ${ Math.round((now() - held.waiting.get(what)) / 1000) }s of waiting`);
        held.waiting.delete(what);
      }
    };

    for (;;) {
      try {
        const answer = await fn();

        over(`serves ${ what } now`);
        hold(null);

        return answer;
      } catch (e) {
        const left = until - now();

        // Given up on, a hold is still a hold; anything else is not.
        hold(e?.notYet === 'held' ? e : null);

        // Its restart held for structured turns (plan 8.2) is waited out as a route it lacks is, to the hold's next look.
        const untilRetry = e?.notYet === 'lacking' || e?.notYet === 'held';

        if (!e?.notYet || left <= 0) {
          over(e?.notYet === 'lacking' ? `still does not serve ${ what }; giving up` : e?.notYet === 'held' ? `still holding its restart before ${ what }; giving up` : e?.notYet ? `still not answering ${ what }; giving up` : `answered ${ what } (${ e?.message || e })`);
          throw e;
        }
        if (!held.waiting.has(what)) {
          held.waiting.set(what, now());
          log(e.notYet === 'lacking' ? `does not serve ${ what } yet; waiting for it (seed not synced?)` : e.notYet === 'held' ? `holds its restart for structured turns; waiting to ask ${ what }` : e.notYet === 'stopped' ? `is stopped; waiting for it to start to ask ${ what }` : `is not answering ${ what }; waiting for it (being replaced?)`);
        }
        const wait = Math.min(left, untilRetry ? Math.max(AGENTS_API_PATIENCE_STEP_MS, held.retryAt - now() + 1_000) : AGENTS_API_PATIENCE_STEP_MS);

        await (e.notYet === 'held' ? sleepOnHold(wait) : sleep(wait));
      }
    }
  }

  /**
   * One request made as dev-api, for a page whose read it passes through (`GET /agents-api/<route>`).
   *
   * The token is added on the way; the service's answer comes back as it was sent: `{ status,
   * version, type, text }`, or for a stream `{ status, version, type, body }` with the body unread,
   * for the caller to pipe without holding any of it. `status` 0 is nothing answering, with the
   * error's `code`. Never throws.
   *
   * Supervised as `call` is, because a page's read is as good a sign as any that the service is
   * down, has minted another token or is behind the seed: the exec runs (the lease holder's, within
   * the backoff), and the request is made once more. Whatever that second answer is goes back, 404
   * and all - the page reads its version before its status, which is what lets a 404 from this
   * service mean "not this route" and dev-api's own 404 mean "not passed through".
   */
  async function relay(path, { stream = false, signal } = {}) {
    if (stopped()) {
      return {
        status: 0, version: 0, code: 'stopped', error: STOPPED,
      };
    }
    if (held.running) {
      await held.running;
    }

    let answer = await relayOnce(path, stream, signal);

    heard(answer);

    const decision = agentsApiDecision(answer, {
      want, holder: holder(), now: now(), retryAt: held.retryAt,
    });

    if (decision !== 'use' && (held.running || decision !== 'wait')) {
      await answer.body?.cancel().catch(() => {});
      if (!held.running) {
        log(`${ agentsApiReason(answer, want) } (a page's ${ path.split('?')[0] }); running state-api.sh ${ decision === 'token' ? 'status' : decision }`);
      }
      await (held.running || supervise(decision, agentsApiLacking(answer, want)));
      answer = await relayOnce(path, stream, signal);
      heard(answer);
    }
    if (agentsApiDecision(answer, { want, holder: false, retryAt: Infinity }) === 'use') {
      fine(answer);
    }

    return answer;
  }

  async function relayOnce(path, stream, signal) {
    // A read is bounded as dev-api's own are; a stream is not, and ends when the page goes.
    const limits = [stream ? null : AbortSignal.timeout(readMs), signal].filter(Boolean);

    try {
      const resp = await fetchFn(`${ url }${ path }`, {
        headers: { accept: stream ? 'text/event-stream' : 'application/json', ...(held.token ? { 'x-state-token': held.token } : {}) },
        signal:  limits.length > 1 ? AbortSignal.any(limits) : limits[0],
      });
      const version = Number(resp.headers.get('x-state-api')) || 0;
      const type = resp.headers.get('content-type') || '';
      const seed = resp.headers.get('x-state-seed') || '';
      const features = resp.headers.get('x-state-features') || '';

      if (stream) {
        return {
          status: resp.status, version, type, body: resp.body, seed, features,
        };
      }

      const text = await resp.text();
      let said = 0;

      // The header is on every answer the service sends; the body's own is for one that lost it.
      if (!version) {
        try {
          said = Number(JSON.parse(text)?.version) || 0;
        } catch { /* not JSON: no version, which is what the caller is told */ }
      }

      return {
        status: resp.status, version: version || said, type, text, seed, features,
      };
    } catch (e) {
      const cause = e?.cause || e;

      return {
        status: 0, version: 0, code: String(cause?.code || cause?.name || ''), error: String(cause?.message || e),
      };
    }
  }

  /**
   * One of the service's WebSockets, opened as dev-api with the token added: since step A5b, a
   * conversation's terminal, and since A5c its chat's push, which dev-api pipes to the page's socket.
   * `protocols` are the subprotocols to offer - the page's, so the service answers with the one the
   * page will speak. `kind` is which of the two, for the log and for what `dial` counts.
   *
   * The answer is `{ status: 101, version, protocol, socket, head }`, the socket paused and `head`
   * whatever arrived behind the 101, for the caller to pipe without losing a byte. Or it is the
   * refusal, as `relay` gives one: `{ status, version, body, error }`, status 0 for nothing
   * answering with the error's `code`. Never throws.
   *
   * Supervised as `relay` is: a service that is down, holds another token or does not serve the route
   * is started, asked for its token or replaced (the lease holder's, within the backoff), and asked
   * once more. Whatever that second answer is goes back for the caller to say to the page.
   */
  async function upgrade(path, { protocols = [], timeoutMs = AGENTS_API_UPGRADE_MS, kind = 'terminal' } = {}) {
    if (stopped()) {
      return {
        status: 0, version: 0, code: 'stopped', error: STOPPED,
      };
    }
    if (held.running) {
      await held.running;
    }

    let answer = await upgradeOnce(path, protocols, timeoutMs, kind);

    heard(answer);
    if (answer.status !== 101) {
      const decision = agentsApiDecision(answer, {
        want, holder: holder(), now: now(), retryAt: held.retryAt,
      });

      if (held.running || decision !== 'wait') {
        if (!held.running) {
          log(`${ agentsApiReason(answer, want) } (a ${ kind }); running state-api.sh ${ decision === 'token' ? 'status' : decision }`);
        }
        await (held.running || supervise(decision, agentsApiLacking(answer, want)));
        answer = await upgradeOnce(path, protocols, timeoutMs, kind);
        heard(answer);
      }
    }
    if (answer.status === 101) {
      fine(answer);
    }

    return answer;
  }

  /**
   * The upgrade itself: the request written by hand on a socket of `dial`'s, and the answer's
   * head read back. A 101 must carry the accept the key makes, or it is not this service's.
   */
  async function upgradeOnce(path, protocols, timeoutMs, kind) {
    if (!dial) {
      return {
        status: 0, version: 0, code: 'ENOCONNECT', error: 'this dev-api has no way to open a socket',
      };
    }

    const target = new URL(url);
    const key = agentsApiBase64(globalThis.crypto.getRandomValues(new Uint8Array(16)));
    const accept = agentsApiBase64(await globalThis.crypto.subtle.digest('SHA-1', new TextEncoder().encode(key + WS_GUID)));
    const request = [
      `GET ${ path } HTTP/1.1`,
      `Host: ${ target.host }`,
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Key: ${ key }`,
      'Sec-WebSocket-Version: 13',
      ...(protocols.length ? [`Sec-WebSocket-Protocol: ${ protocols.join(', ') }`] : []),
      ...(held.token ? [`X-State-Token: ${ held.token }`] : []),
      '', '',
    ].join('\r\n');

    return new Promise((resolve) => {
      let socket = null;
      let got = Buffer.alloc(0);
      let settled = false;
      const done = (answer) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        socket?.removeListener('data', take);
        if (answer.status !== 101) {
          socket?.destroy();
        }
        resolve(answer);
      };
      const refusal = (head, rest) => {
        let body = null;

        try {
          body = JSON.parse(rest.toString('utf8'));
        } catch { /* not the service's JSON: the status and the version header still say enough */ }

        return {
          status: head.status, version: head.version || Number(body?.version) || 0, features: head.features, body, error: typeof body?.error === 'string' ? body.error : '',
        };
      };
      const headOf = () => {
        const end = got.indexOf('\r\n\r\n');

        if (end < 0) {
          return null;
        }
        const lines = got.subarray(0, end).toString('latin1').split('\r\n');
        const headers = {};

        for (const line of lines.slice(1)) {
          const colon = line.indexOf(':');

          if (colon > 0) {
            headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
          }
        }

        return {
          status:   Number(/^HTTP\/1\.[01] (\d{3})/.exec(lines[0])?.[1]) || 0,
          version:  Number(headers['x-state-api']) || 0,
          seed:     headers['x-state-seed'] || '',
          features: headers['x-state-features'] || '',
          headers,
          rest:     got.subarray(end + 4),
        };
      };
      const take = (chunk) => {
        got = Buffer.concat([got, chunk]);
        const head = headOf();

        if (!head) {
          if (got.length > AGENTS_API_UPGRADE_HEAD_MAX) {
            done({
              status: 0, version: 0, code: 'EPROTO', error: 'what answered sent headers with no end',
            });
          }

          return;
        }
        if (head.status === 101) {
          if (head.headers['sec-websocket-accept'] !== accept) {
            done({
              status: 502, version: head.version, body: null, error: 'what answered the upgrade did not answer its key',
            });

            return;
          }
          socket.pause();
          done({
            status: 101, version: head.version, features: head.features, protocol: head.headers['sec-websocket-protocol'] || '', socket, head: head.rest,
          });

          return;
        }
        // A refusal, read to the end of the body it says it has (agents-api always says).
        const length = Number(head.headers['content-length']);

        if (Number.isFinite(length) && head.rest.length < length && got.length <= AGENTS_API_UPGRADE_HEAD_MAX) {
          return;
        }
        done(refusal(head, head.rest));
      };
      const timer = setTimeout(() => done({
        status: 0, version: 0, code: 'TimeoutError', error: `no answer in ${ timeoutMs / 1000 }s`,
      }), timeoutMs);

      try {
        socket = dial({ host: target.hostname, port: Number(target.port) || 80 }, kind);
      } catch (e) {
        done({
          status: 0, version: 0, code: String(e?.code || ''), error: String(e?.message || e),
        });

        return;
      }
      socket.on('data', take);
      socket.on('error', (e) => done({
        status: 0, version: 0, code: String(e?.code || ''), error: String(e?.message || e),
      }));
      // Closed after a refusal with no length: what arrived is the whole of it.
      socket.on('close', () => {
        const head = headOf();

        done(head && head.status !== 101 ? refusal(head, head.rest) : {
          status: 0, version: 0, code: 'ECONNRESET', error: 'it closed the connection without answering',
        });
      });
      socket.on('connect', () => {
        socket.setNoDelay?.(true);
        socket.write(request);
      });
    });
  }

  /**
   * Follow one of the service's streams: `onFrame` with each frame, until the service closes it,
   * nothing arrives for `silentMs`, or `signal` aborts. Resolves with why it ended and never throws.
   *
   * It does not supervise. A stream refused - no token yet, a service that is down or too old - is
   * reported, and the `call` its caller makes before opening the next one starts the service,
   * replaces it or learns the token, as any read does.
   */
  async function follow(path, onFrame, { signal, silentMs = AGENTS_API_SILENT_MS } = {}) {
    if (stopped()) {
      return STOPPED;
    }
    const stop = new AbortController();
    const halt = () => stop.abort();
    const stream = held.stream;
    let silent = false;
    let timer = null;
    const quiet = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        silent = true;
        stop.abort();
      }, silentMs);
    };

    const run = async() => {
      try {
        quiet();
        const resp = await fetchFn(`${ url }${ path }`, {
          headers: { accept: 'text/event-stream', ...(held.token ? { 'x-state-token': held.token } : {}) },
          signal:  stop.signal,
        });
        const answer = { status: resp.status, version: Number(resp.headers.get('x-state-api')) || 0 };

        heard(answer);
        if (agentsApiDecision(answer, { want, holder: false, retryAt: Infinity }) !== 'use' || !resp.body) {
          await resp.body?.cancel().catch(() => {});

          return `it was refused: ${ agentsApiReason(answer, want) }`;
        }

        Object.assign(stream, { open: true, since: now(), frames: 0 });
        const decoder = new TextDecoder();
        let buffer = '';

        for await (const chunk of resp.body) {
          quiet();
          buffer += decoder.decode(chunk, { stream: true });
          if (buffer.length > AGENTS_API_FRAME_MAX) {
            return `a frame ran past ${ AGENTS_API_FRAME_MAX } bytes`;
          }
          const { frames, rest } = agentsApiFrames(buffer);

          buffer = rest;
          for (const frame of frames) {
            stream.frames++;
            stream.frameAt = now();
            try {
              onFrame(frame);
            } catch (e) {
              log(`a frame from ${ path } could not be taken: ${ e?.message || e }`);
            }
          }
        }

        return 'the service closed it';
      } catch (e) {
        if (silent) {
          return `nothing arrived for ${ Math.round(silentMs / 1000) }s`;
        }
        if (signal?.aborted) {
          return 'it was stopped';
        }
        const cause = e?.cause || e;

        return `it failed (${ cause?.code || cause?.message || e?.message || e })`;
      }
    };

    signal?.addEventListener('abort', halt);
    try {
      const why = await run();

      stream.ended = why;

      return why;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', halt);
      // Whatever ended it, the connection goes with it: a return from inside the loop leaves it open.
      stop.abort();
      Object.assign(stream, { open: false, endedAt: now() });
    }
  }

  /** What /system/agents-api says. */
  function report() {
    return {
      url,
      running:     !stopped(),
      reachable:   held.reachable,
      ok:          held.ok,
      version:     held.version,
      wantVersion: want,
      seed:        held.seed || '',
      features:    held.features || '',
      startedBy:   held.ours && held.pid === held.ours ? 'dev-api' : 'unknown',
      pid:         held.pid,
      holder:      !!holder(),
      hasToken:    !!held.token,
      answeredAt:  held.answeredAt ? new Date(held.answeredAt).toISOString() : '',
      lastStart:   held.lastStart,
      lastError:   held.lastError,
      errorAt:     held.errorAt ? new Date(held.errorAt).toISOString() : '',
      retryAt:     held.retryAt > now() ? new Date(held.retryAt).toISOString() : '',
      restartHeld: held.restartHeld ? {
        since: new Date(held.restartHeld.since).toISOString(), busy: held.restartHeld.busy, until: agentsApiHeldUntil(held.restartHeld.since),
      } : null,
      stream:      {
        open:    held.stream.open,
        since:   held.stream.open && held.stream.since ? new Date(held.stream.since).toISOString() : '',
        frames:  held.stream.frames,
        frameAt: held.stream.frameAt ? new Date(held.stream.frameAt).toISOString() : '',
        ended:   held.stream.ended,
        endedAt: held.stream.endedAt ? new Date(held.stream.endedAt).toISOString() : '',
      },
    };
  }

  return {
    call, write, relay, upgrade, follow, patiently, report, held, hasFeature,
  };
}
