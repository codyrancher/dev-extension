// One list+watch for the Kubernetes objects dev-api used to LIST on a clock (step 10 of the
// data-model refactor, DD-5 and CA-5).
//
// Six loops in dev-api listed the same workspace objects every 15 or 60 seconds: the Installations
// about sixteen times a minute, the labelled namespaces, Deployments and pods four times each, every
// `dev-terminal` ConfigMap four times, the automation definitions six. Each of those answers changes
// a few times an hour. So each kind is listed once and then watched, the way client-go's reflector
// does it, and the loops read the copy kept here instead of asking again.
//
// What a kind does, in order:
//   - LIST it, keep every object by namespace/name, and keep the List's resourceVersion (the List's,
//     never an item's: an object nobody has written for a while has a version older than the
//     apiserver's watch window, and a watch from it fails at once - see watchStageStore's history);
//   - WATCH from that version with bookmarks, and apply each event to the copy;
//   - when the watch ends, as the apiserver ends them all after `timeoutSeconds`, watch again from
//     the last version seen: a gap in the stream is not a gap in the history;
//   - when the version is too old (a 410 Gone, on the open or as an ERROR event), LIST again and say
//     what moved across the gap as events of its own, so a reader that acts on events misses nothing;
//   - when the type is not on this cluster (a 404), say so once and look again every INFORMER_ABSENT_MS: a
//     setup whose CRDs land after dev-api starts must not leave it blind to them until a restart;
//   - on any other failure, wait - doubling from INFORMER_BACKOFF_MS[0] to INFORMER_BACKOFF_MS[1] - and
//     try again; a watch refused three times running is given up for a fresh LIST.
//
// A reader asks for a kind's objects and gets null when the copy cannot be vouched for: before the
// first LIST, after a 404 (the type is not on this cluster), or when the watch has been down for
// longer than INFORMER_STALE_MS. Null is the same doubt a failed LIST always was, and every caller in
// server.mjs answers it the way it answered that: by asking the apiserver itself.
//
// Inlined into server.mjs by scripts/gen-dev-api.mjs, so every top-level name starts with
// `informer`/`INFORMER_`.

/** How long after the watch went down its copy is still taken as current. */
export const INFORMER_STALE_MS = 60_000;

/** The first and the longest wait between failed attempts. */
export const INFORMER_BACKOFF_MS = [1_000, 30_000];

/**
 * How long each watch is asked to last, picked between these at random so the kinds do not all
 * reconnect at the same moment: client-go's five to ten minutes.
 */
export const INFORMER_TIMEOUT_S = [300, 600];

/** How often a type the cluster does not have is looked for again. */
export const INFORMER_ABSENT_MS = 60_000;

/** A watch that lasted this long, or brought anything, was healthy: the next failure starts the wait over. */
export const INFORMER_HEALTHY_MS = 5_000;

/** Refusals of a watch in a row after which the version is dropped and the kind listed again. */
export const INFORMER_REFUSALS = 3;

/**
 * How long past its own timeoutSeconds a watch may stay open before it is given up as a connection
 * that died without saying so (no FIN, no RST: a node or a proxy that went away). The apiserver ends
 * every watch at timeoutSeconds, so one still open after this is not one the apiserver is serving;
 * it is resumed from its version like any drop.
 */
export const INFORMER_GRACE_S = 30;

/** An object's key in its kind's copy: `namespace/name`, or the name of a cluster-scoped one. */
export function informerKey(o) {
  const meta = o?.metadata || {};

  return meta.namespace ? `${ meta.namespace }/${ meta.name }` : String(meta.name || '');
}

/** The wait after a failure that followed a wait of `prev`: the first, then doubled, then held at the longest. */
export function informerBackoff(prev, [min, max] = INFORMER_BACKOFF_MS) {
  return prev ? Math.min(max, prev * 2) : min;
}

/**
 * A watch stream's text so far as whole events and what is left of a line still arriving. The
 * apiserver sends one JSON object per line; a line that does not parse is skipped, not fatal.
 */
export function informerLines(buffer) {
  const events = [];
  let rest = buffer;
  let nl;

  while ((nl = rest.indexOf('\n')) >= 0) {
    const line = rest.slice(0, nl).trim();

    rest = rest.slice(nl + 1);
    if (!line) {
      continue;
    }
    try {
      events.push(JSON.parse(line));
    } catch { /* half a line from a broken connection, or not JSON: not an event */ }
  }

  return { events, rest };
}

/**
 * What moved between two copies of a kind, as the events a watch would have brought: what is new
 * ADDED, what has another resourceVersion MODIFIED, what is gone DELETED (with the object as last seen).
 */
export function informerDiff(before, after) {
  const out = [];

  for (const [key, o] of after) {
    const was = before.get(key);

    if (!was) {
      out.push({ type: 'ADDED', object: o, prev: null });
    } else if (was.metadata?.resourceVersion !== o.metadata?.resourceVersion) {
      out.push({ type: 'MODIFIED', object: o, prev: was });
    }
  }
  for (const [key, was] of before) {
    if (!after.has(key)) {
      out.push({ type: 'DELETED', object: was, prev: was });
    }
  }

  return out;
}

/** Whether a watch's ERROR (or a refused open's Status) says the version is gone rather than something else. */
export function informerExpired(status) {
  return Number(status?.code) === 410 || /too old resource version|expired/i.test(String(status?.message || status?.reason || ''));
}

/** An object as the copy keeps it: without managedFields, which is most of an object and read by nobody here. */
function informerKept(o) {
  if (o?.metadata?.managedFields) {
    const metadata = { ...o.metadata };

    delete metadata.managedFields;

    return { ...o, metadata };
  }

  return o;
}

/**
 * The informer: `add(kind, { path, query, onChange })` lists and watches a kind until `stop()`.
 *
 * `fetch` is the process's (server.mjs counts every call it makes, so a LIST here is `k8s:list x`
 * and each watch opened `k8s:watch x` on /system/calls); `root` and `headers` say where the
 * apiserver is and who is asking. `onChange(type, object, prev)` hears every ADDED, MODIFIED and
 * DELETED, and `SYNCED` after each LIST; it is called after the copy has moved, and a throw from it
 * is logged and does not stop the watch.
 *
 * @returns {{ add, list, get, current, absent, version, report, stop }}
 */
export function informerFor({
  fetch, root, headers = {}, log = () => {}, now = Date.now, random = Math.random,
  staleMs = INFORMER_STALE_MS, backoffMs = INFORMER_BACKOFF_MS, timeoutS = INFORMER_TIMEOUT_S, healthyMs = INFORMER_HEALTHY_MS, graceS = INFORMER_GRACE_S,
  absentMs = INFORMER_ABSENT_MS,
}) {
  const kinds = new Map();
  const halt = new AbortController();

  /** A wait that `stop()` cuts short. */
  function sleep(ms) {
    return new Promise((resolve) => {
      if (halt.signal.aborted) {
        resolve();

        return;
      }
      const timer = setTimeout(done, ms);

      function done() {
        clearTimeout(timer);
        halt.signal.removeEventListener('abort', done);
        resolve();
      }
      halt.signal.addEventListener('abort', done);
    });
  }

  function url(k, extra) {
    const query = [k.query, extra].filter(Boolean).join('&');

    return `${ root }${ k.path }${ query ? `?${ query }` : '' }`;
  }

  function changed(k, type, object, prev) {
    k.version++;
    try {
      k.onChange(type, object, prev);
    } catch (e) {
      log(`${ k.name }: a change could not be taken: ${ e?.message || e }`);
    }
  }

  async function listOnce(k) {
    const hdrs = typeof headers === 'function' ? headers() : headers;
    const response = await fetch(url(k, ''), { headers: hdrs, signal: halt.signal });
    const text = await response.text();

    if (!response.ok) {
      throw Object.assign(new Error(`the LIST answered ${ response.status }`), { status: response.status });
    }
    const body = JSON.parse(text);
    const after = new Map((body.items || []).map((o) => [informerKey(o), informerKept(o)]));
    const moved = k.synced ? informerDiff(k.items, after) : [];

    k.items = after;
    k.rv = String(body.metadata?.resourceVersion || '');
    k.relists += k.synced ? 1 : 0;
    k.lists++;
    k.synced = true;
    k.absent = false;
    k.upAt = now();
    k.since = k.since || new Date(k.upAt).toISOString();
    k.error = '';
    for (const m of moved) {
      changed(k, m.type, m.object, m.prev);
    }
    changed(k, 'SYNCED', null, null);
  }

  /** One watch, from `k.rv`, until it ends. Answers whether it brought anything. */
  async function watchOnce(k) {
    const [low, high] = timeoutS;
    const seconds = Math.round(low + (high - low) * random());
    const stop = new AbortController();
    const halted = () => stop.abort();
    const overdue = setTimeout(() => stop.abort(), (seconds + graceS) * 1000);

    halt.signal.addEventListener('abort', halted);
    try {
      return await watchStream(k, seconds, stop.signal);
    } finally {
      clearTimeout(overdue);
      halt.signal.removeEventListener('abort', halted);
    }
  }

  async function watchStream(k, seconds, signal) {
    const hdrs = typeof headers === 'function' ? headers() : headers;
    const response = await fetch(url(k, `watch=1&allowWatchBookmarks=true&resourceVersion=${ encodeURIComponent(k.rv) }&timeoutSeconds=${ seconds }`), { headers: hdrs, signal });

    if (response.status === 410) {
      await response.body?.cancel?.().catch(() => {});
      k.gone++;
      k.rv = '';

      return false;
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel?.().catch(() => {});
      throw Object.assign(new Error(`the watch answered ${ response.status }`), { status: response.status || 500 });
    }
    k.open = true;
    k.watches++;
    k.refusals = 0;
    k.upAt = now();
    const decoder = new TextDecoder();
    let buffer = '';
    let heard = false;

    try {
      for await (const chunk of response.body) {
        const { events, rest } = informerLines(buffer + decoder.decode(chunk, { stream: true }));

        buffer = rest;
        for (const event of events) {
          k.upAt = now();
          if (event.type === 'ERROR') {
            if (informerExpired(event.object)) {
              k.gone++;
              k.rv = '';

              return heard;
            }
            throw Object.assign(new Error(event.object?.message || 'the watch said ERROR'), { status: Number(event.object?.code) || 500 });
          }
          const object = event.object ? informerKept(event.object) : null;
          const rv = String(object?.metadata?.resourceVersion || '');

          if (rv) {
            k.rv = rv;
          }
          heard = true;
          if (event.type === 'BOOKMARK') {
            k.bookmarks++;
            continue;
          }
          const key = informerKey(object);
          const prev = k.items.get(key) || null;

          if (event.type === 'DELETED') {
            k.items.delete(key);
          } else if (event.type === 'ADDED' || event.type === 'MODIFIED') {
            // The same version again (a relist and a watch that overlap): nothing moved.
            if (prev && prev.metadata?.resourceVersion === rv) {
              continue;
            }
            k.items.set(key, object);
          } else {
            continue;
          }
          k.events++;
          changed(k, event.type, object, prev);
        }
      }
    } finally {
      k.open = false;
      k.upAt = now();
    }
    // The apiserver closed it, as it closes every watch after timeoutSeconds: watched again from k.rv.
    k.reconnects++;

    return heard;
  }

  async function run(k) {
    let wait = 0;

    while (!halt.signal.aborted) {
      if (wait) {
        await sleep(wait);
        if (halt.signal.aborted) {
          break;
        }
      }
      if (!k.rv) {
        try {
          await listOnce(k);
          wait = 0;
        } catch (e) {
          if (halt.signal.aborted) {
            break;
          }
          if (e.status === 404) {
            // Not doubt but an answer: the type is not on this cluster (Apps Plus lives on `local`).
            if (!k.absent) {
              log(`${ k.name }: this cluster has no such type; looking for it again every ${ Math.round(absentMs / 1000) }s`);
            }
            k.absent = true;
            k.error = 'this cluster has no such type';
            wait = absentMs;
            continue;
          }
          k.errors++;
          k.error = String(e?.message || e).slice(0, 200);
          wait = informerBackoff(wait, backoffMs);
        }
        continue;
      }
      const opened = now();
      let heard = false;

      try {
        heard = await watchOnce(k);
        // A watch that ended at once with nothing in it - a 410 on a version just listed, a server
        // closing every watch it is asked for - waits like a failure, so it cannot become a tight loop
        // of LISTs; one that ran, as the apiserver's timeout ends them, is watched again at once.
        wait = heard || now() - opened >= healthyMs ? 0 : informerBackoff(wait, backoffMs);
      } catch (e) {
        if (halt.signal.aborted) {
          break;
        }
        k.errors++;
        k.error = String(e?.message || e).slice(0, 200);
        if (e.status) {
          // Refused, by the apiserver or in an ERROR: watched again from the same version, and listed
          // afresh when that keeps failing - a version the apiserver dislikes for a reason it does not
          // say is not one to keep trying.
          k.refusals++;
          if (k.refusals >= INFORMER_REFUSALS) {
            k.refusals = 0;
            k.rv = '';
          }
        } else {
          // The connection dropped: resumed from the last version seen, which is what it is for.
          k.drops++;
        }
        wait = heard || now() - opened >= healthyMs ? backoffMs[0] : informerBackoff(wait, backoffMs);
      }
    }
  }

  function add(name, { path, query = '', onChange = () => {} }) {
    const k = {
      name, path, query, onChange, items: new Map(), rv: '', synced: false, absent: false, open: false, upAt: 0, since: '', error: '', version: 0,
      lists: 0, relists: 0, gone: 0, watches: 0, reconnects: 0, drops: 0, refusals: 0, errors: 0, events: 0, bookmarks: 0,
    };

    kinds.set(name, k);
    k.done = run(k).catch((e) => log(`${ name }: the watch stopped: ${ e?.message || e }`));

    return k;
  }

  /** Whether a kind's copy can be answered from: listed, and watched now or lately. */
  function current(name) {
    const k = kinds.get(name);

    return !!k && k.synced && !k.absent && (k.open || now() - k.upAt < staleMs);
  }

  /** A kind's objects, or null when its copy cannot be vouched for. */
  function list(name) {
    return current(name) ? [...kinds.get(name).items.values()] : null;
  }

  /** One object by key: the object, null when the copy says there is none, undefined when it cannot say. */
  function get(name, key) {
    return current(name) ? kinds.get(name).items.get(key) || null : undefined;
  }

  function report() {
    const out = {};

    for (const [name, k] of kinds) {
      out[name] = {
        current: current(name), synced: k.synced, open: k.open, absent: k.absent, items: k.items.size, since: k.since,
        upAt:    k.upAt ? new Date(k.upAt).toISOString() : '', lists: k.lists, relists: k.relists, gone: k.gone, watches: k.watches,
        reconnects: k.reconnects, drops: k.drops, errors: k.errors, events: k.events, bookmarks: k.bookmarks, error: k.error,
      };
    }

    return out;
  }

  return {
    add,
    list,
    get,
    current,
    absent:  (name) => !!kinds.get(name)?.absent,
    version: (name) => kinds.get(name)?.version || 0,
    report,
    stop:    () => halt.abort(),
    kinds,
  };
}

/**
 * `fn`, run soon after it is asked for: asks within `ms` of each other are one run, and an ask made
 * while it runs is one more run after it, so the last change is never the one left out.
 */
export function informerSoon(fn, ms) {
  let timer = null;
  let running = false;
  let again = false;

  async function fire() {
    timer = null;
    if (running) {
      again = true;

      return;
    }
    running = true;
    try {
      await fn();
    } catch { /* the caller's own logging says why */ } finally {
      running = false;
      if (again) {
        again = false;
        kick();
      }
    }
  }

  function kick() {
    if (!timer) {
      timer = setTimeout(fire, ms);
    }
  }

  return kick;
}
