// The live slot, as dev-api serves it (docs/live-dev/plan.md, §6.1, §6.5 and Phase 1): GET /live, the record of
// which workspace holds the one `extension-live` tool, what the tool is doing and where its build is; the feed
// that keeps it current, which is the tool's own /events followed over one connection by every dev-api process
// (each pushes to the pages on its own hub, as each follows external-services-api's stream); and the rules for
// who may start the slot and hold its build.
//
// What the tool says is data from a pod that builds a branch's code, so it is read field by field, bounded,
// and nothing else of it is passed on.
//
// Inlined into server.mjs by scripts/gen-dev-api.mjs, so every top-level name starts with `liveSlot` or
// `LIVE_SLOT_`. fetch is handed in.

/** The tool kind the slot is: one for the whole cluster (tool-limits.mjs). */
export const LIVE_SLOT_KIND = 'extension-live';
/** The labels and the annotation a tool's namespace carries (server.mjs's LABEL_TOOL, LABEL_TOOL_OF, LEASE_ANNOTATION). */
export const LIVE_SLOT_TOOL_LABEL = 'dev.rancher.io/tool';
export const LIVE_SLOT_OWNER_LABEL = 'dev.rancher.io/tool-of';
export const LIVE_SLOT_LEASE = 'dev.rancher.io/lease-expires';
/** The repositories whose checkout the slot builds: it builds pkg/dev-extension, which only these have. */
export const LIVE_SLOT_REPOS = ['codyrancher/dev-extension-priv'];
/** The longest hold: long enough to measure a change in a tab, short enough that a forgotten one ends. */
export const LIVE_SLOT_HOLD_MAX_MINUTES = 30;
/** The tool pings every 15 s; three missed and the connection is taken for dead. */
export const LIVE_SLOT_SILENT_MS = 45_000;
/** How long the follower sleeps with nothing to follow, unless the tool namespaces move first. */
export const LIVE_SLOT_IDLE_MS = 30_000;
/** The longest wait between attempts while the slot is bound and its server is not answering yet. */
export const LIVE_SLOT_RETRY_MAX_MS = 10_000;
/** No status frame is anywhere near this; one that is, is not a status. */
export const LIVE_SLOT_FRAME_MAX = 256 * 1024;
/** The states the tool's build is in, and nothing else is passed on as one. */
export const LIVE_SLOT_STATES = ['starting', 'waiting', 'building', 'ok', 'failed'];

/**
 * Server-sent events out of what has arrived so far: each complete event's `data:` lines, joined and read as
 * JSON, and what is left for the next chunk. Comments (the tool's pings) and other fields are skipped, and a
 * data line that is not JSON is dropped rather than ending the stream.
 */
export function liveSlotFrames(buffer) {
  const text = String(buffer || '').replace(/\r\n/g, '\n');
  const events = text.split('\n\n');
  const rest = events.pop();
  const frames = [];

  for (const event of events) {
    const data = event.split('\n').filter((line) => line.startsWith('data:')).map((line) => line.slice(5).replace(/^ /, ''));

    if (!data.length) {
      continue;
    }
    try {
      frames.push(JSON.parse(data.join('\n')));
    } catch {
      // Not a status; the next one will be.
    }
  }

  return { frames, rest };
}

/**
 * Who holds the slot, from the tool namespaces: `{ workspace, namespace, since, expires, removing }`, or null.
 * The ceiling keeps it to one at a time; for the seconds a stopped one takes to go, the one starting wins.
 */
export function liveSlotBinding(namespaces) {
  const held = (Array.isArray(namespaces) ? namespaces : [])
    .filter((ns) => ns?.metadata?.labels?.[LIVE_SLOT_TOOL_LABEL] === LIVE_SLOT_KIND && ns.metadata.labels[LIVE_SLOT_OWNER_LABEL]);
  const ns = held.find((n) => !n.metadata.deletionTimestamp) || held[0];

  if (!ns) {
    return null;
  }

  return {
    workspace: String(ns.metadata.labels[LIVE_SLOT_OWNER_LABEL]),
    namespace: String(ns.metadata.name || ''),
    since:     String(ns.metadata.creationTimestamp || ''),
    expires:   String(ns.metadata.annotations?.[LIVE_SLOT_LEASE] || ''),
    removing:  !!ns.metadata.deletionTimestamp,
  };
}

/** Where the tool's server answers inside the cluster: its Service is named after its namespace. */
export function liveSlotUrl(namespace, port = 80) {
  return `http://${ namespace }.${ namespace }.svc:${ port }`;
}

const liveSlotText = (value, max) => String(value ?? '').slice(0, max);
const liveSlotCount = (value) => (Number.isFinite(Number(value)) && Number(value) >= 0 ? Math.floor(Number(value)) : 0);
const liveSlotWhen = (value) => (Number.isFinite(Date.parse(value || '')) ? new Date(Date.parse(value)).toISOString() : '');

/** The build, out of what the tool said: the fields a page and `live` read, typed and bounded. */
export function liveSlotBuild(status) {
  if (!status || typeof status !== 'object') {
    return null;
  }
  const hold = status.hold && liveSlotCount(status.hold.build) ? { build: liveSlotCount(status.hold.build), until: liveSlotWhen(status.hold.until) } : null;

  return {
    state:     LIVE_SLOT_STATES.includes(status.state) ? status.state : 'starting',
    build:     liveSlotCount(status.build),
    current:   liveSlotCount(status.current),
    serving:   liveSlotCount(status.serving),
    startedAt: liveSlotWhen(status.startedAt),
    at:        liveSlotWhen(status.at),
    ms:        liveSlotCount(status.ms),
    warnings:  liveSlotCount(status.warnings),
    errors:    (Array.isArray(status.errors) ? status.errors : []).slice(0, 5).map((e) => ({ message: liveSlotText(e?.message, 2000), file: liveSlotText(e?.file, 300) })),
    why:       liveSlotText(status.why, 500),
    sha:       /^[0-9a-f]{7,40}$/.test(String(status.sha || '')) ? String(status.sha) : '',
    dirty:     typeof status.dirty === 'boolean' ? status.dirty : null,
    hold,
    builds:    (Array.isArray(status.builds) ? status.builds : []).map(liveSlotCount).filter(Boolean).slice(-20),
  };
}

/**
 * GET /live: the binding, the tool's state (server.mjs's podTool) and the build. `state` is the one word a page
 * shows: off with nothing bound, stopping while the tool goes, starting until the build first says where it is,
 * then the build's own. Nothing in it moves by itself, so the hub pushes it only when something did.
 */
export function liveSlotRecord({
  binding = null, tool = null, status = null, following = null,
} = {}) {
  const build = binding ? liveSlotBuild(status) : null;
  let state = 'off';

  if (binding) {
    state = binding.removing ? 'stopping' : (build?.state || 'starting');
  }

  return {
    kind:  LIVE_SLOT_KIND,
    state,
    limit: 1,
    bound: binding,
    tool:  tool ? {
      running:   !!tool.running,
      ready:     !!tool.ready,
      detail:    String(tool.detail || ''),
      namespace: String(tool.namespace || binding?.namespace || ''),
      url:       String(tool.url || ''),
      proxy:     String(tool.proxy || ''),
      entry:     tool.proxy ? `${ tool.proxy }entry.js` : '',
    } : null,
    build,
    following: binding && following ? {
      open: !!following.open, since: String(following.since || ''), frames: liveSlotCount(following.frames), ended: String(following.ended || ''),
    } : null,
  };
}

/**
 * Why a start of the slot is refused, as `{ status, message }`, or null when it may go ahead.
 *
 * Only the owner binds it (decision 3), and dev-api knows the owner as a person ui-aggregator-api vouched for:
 * a page's write through it carries one. An agent's call comes from its workspace's pod, and is refused by
 * name; anything else (dev-api's service proxy, which says nobody) is refused too, since nothing says who it is.
 * And it builds pkg/dev-extension, so a workspace of another repository is told so rather than left building
 * nothing.
 */
export function liveSlotStartRefusal({
  fromPage = false, callerWorkspace = '', workspace = '', repo = '',
} = {}) {
  if (callerWorkspace) {
    return { status: 403, message: `The live slot is started by the owner, from the dashboard; an agent never starts it (this came from ${ callerWorkspace }). Read it with \`live\` and wait on it with \`live wait\`.` };
  }
  if (!fromPage) {
    return { status: 403, message: 'The live slot is started from the owner\'s dashboard, through ui-aggregator-api, which says who is asking; this request came another way.' };
  }
  if (!LIVE_SLOT_REPOS.includes(String(repo || '').trim())) {
    return { status: 409, message: `extension-live builds pkg/dev-extension, and ${ workspace } is a checkout of ${ repo || 'rancher/dashboard' }: start it on a workspace of ${ LIVE_SLOT_REPOS[0] }.` };
  }

  return null;
}

/** Why a hold of `minutes` is refused, or '': whole minutes, 0 (let go) to LIVE_SLOT_HOLD_MAX_MINUTES. */
export function liveSlotHoldRefusal(minutes) {
  return Number.isInteger(minutes) && minutes >= 0 && minutes <= LIVE_SLOT_HOLD_MAX_MINUTES
    ? ''
    : `A hold is 0 to ${ LIVE_SLOT_HOLD_MAX_MINUTES } whole minutes: POST /live/hold/10 keeps the build served now for ten, /live/hold/0 lets go.`;
}

/** How long to wait before following again: soon after a connection that had been up, else doubling to the most. */
export function liveSlotRetry(previousMs, lastedMs) {
  if (lastedMs >= 60_000) {
    return 1_000;
  }

  return Math.min(Math.max(previousMs * 2, 1_000), LIVE_SLOT_RETRY_MAX_MS);
}

/**
 * Follow the tool's /events: `onFrame` with each status until the tool closes it, nothing arrives for
 * `silentMs`, or `signal` aborts. Resolves with why it ended and never throws. `get` is fetch.
 */
export async function liveSlotFollow({
  url, get, onFrame, signal, silentMs = LIVE_SLOT_SILENT_MS,
}) {
  const stop = new AbortController();
  const halt = () => stop.abort();
  let silent = false;
  let timer = null;
  const quiet = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      silent = true;
      stop.abort();
    }, silentMs);
  };

  signal?.addEventListener('abort', halt);
  try {
    quiet();
    const resp = await get(url, { headers: { accept: 'text/event-stream' }, signal: stop.signal });

    if (!resp.ok || !resp.body) {
      await resp.body?.cancel().catch(() => {});

      return `it answered ${ resp.status }`;
    }
    const decoder = new TextDecoder();
    let buffer = '';

    for await (const chunk of resp.body) {
      quiet();
      buffer += decoder.decode(chunk, { stream: true });
      if (buffer.length > LIVE_SLOT_FRAME_MAX) {
        return `a frame ran past ${ LIVE_SLOT_FRAME_MAX } bytes`;
      }
      const { frames, rest } = liveSlotFrames(buffer);

      buffer = rest;
      for (const frame of frames) {
        try {
          onFrame(frame);
        } catch {
          // One frame that could not be taken is not a reason to drop the connection.
        }
      }
    }

    return 'the tool closed it';
  } catch (e) {
    if (silent) {
      return `nothing arrived for ${ Math.round(silentMs / 1000) }s`;
    }
    if (signal?.aborted) {
      return 'it was stopped';
    }

    return `it failed (${ e?.cause?.code || e?.message || e })`;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', halt);
    stop.abort();
  }
}
