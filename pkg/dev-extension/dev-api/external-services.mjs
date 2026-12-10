// external-services-api, as dev-api uses it.
//
// Since step B1 of the data-model refactor dev-api does not call GitHub and does not hold its token,
// and since B2 the same is true of Jira and Confluence: external-services-api does all of it
// (ext-api/), and dev-api reaches it over the pod network through the `dev-system/external-services-api`
// Service the page installs beside dev-api's own. Every call carries a token dev-api mints for that
// service's audience (the TokenRequest API, on its own ServiceAccount), whose owner the service checks
// with a TokenReview; and the two headers that say whose token - GitHub's, Jira's, Confluence's - the
// call is made with: `x-dev-owner`, the person dev-api placed its caller as, and
// `x-dev-secret-owner`, dev-api's DEV_SECRET_OWNER, which R1 of multi-user phase 2 still sends and R2 drops.
// Since phase 2 a call that names no person is refused here, before anything is sent (I4): the service
// would have answered it with the standing owner's token. A call that carries nobody's data (the service's
// own counts, its change stream) says so with `service`, and goes with no person.
//
// The service is installed by the same page load that rolls dev-api onto this code, so there is a
// window - seconds, usually - in which dev-api is up and it is not, or is and still runs the release
// before (one with no Jira, say). A call in that window fails with a 503 that says so (`unavailable`
// on the error), and a page shows what it last had, as it does for a dev-api outage. Background work
// does not fail for it: `patient` waits out the window, and the loops ask `waiting()` before they
// record a failure. There is no fallback to calling GitHub, Jira or Confluence from here; that code
// is gone from dev-api, which is the point.
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name here is in the server's scope:
// they all start with `extServices`/`EXT_SERVICES`.

/** The Service: ext-api-install.mjs. */
export const EXT_SERVICES_URL = 'http://external-services-api.dev-system.svc:8080';
/**
 * The service this dev-api was built beside, as its `x-external-services-api` header says it: the
 * same number as EXT_HTTP_VERSION in ext-api/ext-http.mjs, and a test keeps it so.
 */
export const EXT_SERVICES_VERSION = 8;
/**
 * The oldest service that serves each outside source: GitHub since step B1 (1), Jira and Confluence
 * since B2 (2), the workspaces' credentials since B3 (3), of which dev-api only reads the counts, and
 * an issue's board status since B4b (4), the one GraphQL write a page makes (`/github/write`'s
 * `set-issue-status`), and the store's held items read for the events shadow since B4c (5, `?peek=1`,
 * which an older service would take for a page's read and answer by reading GitHub), and one GitHub
 * store per person, each with its own wanted list and change stream, since multi-user P2.5 (8). A call says
 * which it is for (`what`, GitHub's when it does not), and a service older than that is unavailable
 * for that call alone - so a B1 service a rollout has not replaced yet still answers dev-api's GitHub
 * calls, and only Jira and Confluence wait for the new one.
 */
export const EXT_SERVICES_SINCE = {
  github: 1, jira: 2, confluence: 2, credentials: 3, issueStatus: 4, githubPeek: 5, connections: 6, person: 8,
};
/** How each is named in a 503, so the page says which outside service could not be reached. */
const EXT_SERVICES_NAMES = {
  github: 'GitHub', jira: 'Jira', confluence: 'Confluence', credentials: 'the workspaces\' GitHub credentials', issueStatus: 'an issue\'s board status', githubPeek: 'the GitHub store\'s held items for the events shadow', connections: 'a credential\'s check', person: 'each person\'s own GitHub store',
};
/** The audience dev-api mints its token for, and the service reviews it against. */
export const EXT_SERVICES_AUDIENCE = 'external-services-api';
/**
 * How long a caller nobody is waiting on - the status tick, the events poll, a workspace's setup -
 * waits for the service: a rollout's window, in which the page has installed it and it is starting.
 */
export const EXT_SERVICES_PATIENCE_MS = 120_000;
/** The least time between two of a patient caller's asks. */
const EXT_SERVICES_PATIENCE_STEP_MS = 5_000;
/** A stream that has sent nothing for this long has stopped: the service beats every 25 s when idle. */
export const EXT_SERVICES_SILENT_MS = 60_000;
/** How long a minted token is asked for, and how long before its end another is minted. */
export const EXT_SERVICES_TOKEN_SECONDS = 3600;
const EXT_SERVICES_TOKEN_MARGIN_MS = 10 * 60_000;
/** More than any frame the service sends (the whole list, once): past it the stream is not its. */
const EXT_SERVICES_FRAME_MAX = 8 * 1024 * 1024;

/** The first wait before the stream is opened again, and the most it doubles to while it keeps failing. */
export const EXT_SERVICES_RETRY_MS = 2_000;
export const EXT_SERVICES_RETRY_MAX_MS = 60_000;

/**
 * How long to wait before opening the stream again, after one that lasted `lastedMs`. One that stayed
 * up a minute was a working stream that ended - the service rolled - so the next is opened soon; one
 * that ended sooner is failing, and each wait doubles. The ceiling is a minute rather than agents-
 * api's five because the usual failure is a rollout's window, which is seconds, and pages wait on
 * the stream for their pushes.
 */
export function extServicesRetry(previousMs, lastedMs) {
  if (lastedMs >= EXT_SERVICES_SILENT_MS || !previousMs) {
    return EXT_SERVICES_RETRY_MS;
  }

  return Math.min(previousMs * 2, EXT_SERVICES_RETRY_MAX_MS);
}

/**
 * The refusal of a call that names no person (multi-user I4), made before any token is minted or any
 * request sent: `noPerson` on it, a 409, since the call is one a person has to be named for.
 */
export function extServicesNoPerson(what = 'github') {
  return Object.assign(new Error(`No person: ${ EXT_SERVICES_NAMES[what] || what } runs only for someone, and this call names nobody.`), {
    status: 409, noPerson: true,
  });
}

/**
 * The 503 a call answers while the service cannot be reached, marked so the loops can tell it from
 * the outside service's own; `what` names the one it was for.
 */
export function extServicesUnavailable(reason, what = 'github') {
  return Object.assign(new Error(`external-services-api is not answering (${ reason }), so ${ EXT_SERVICES_NAMES[what] || what } cannot be reached from dev-api; trying again.`), {
    status: 503, unavailable: true,
  });
}

/**
 * Server-sent events: `data: <json>` and a blank line per frame; `: open` and `: beat` comments say
 * only that it is still there.
 *
 * @returns {{ frames: object[], rest: string }}
 */
export function extServicesFrames(buffer) {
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

/**
 * The client. `call(path, options)` answers the JSON of a 2xx or throws the service's own error with
 * its status; `raw` hands back a 2xx Response for a body that is not JSON; `follow` holds the change
 * stream open. A call the service could not take - not reachable, not the service answering, the
 * token refused or not mintable yet, a release too old for what it is for - throws
 * `extServicesUnavailable`. `options.what` says what a call is for (EXT_SERVICES_SINCE), and
 * `options.bytes` sends a body that is not JSON - a file for a Jira ticket - as it is.
 *
 * @param {{ url?: string, fetch: Function, mint: () => Promise<{ token: string, expiresAt: number }>,
 *   secretOwner?: string | (() => Promise<string>), now?: () => number, sleep?: (ms: number) => Promise<void>,
 *   log?: (line: string) => void }} deps
 *   `mint` asks the apiserver for a token for EXT_SERVICES_AUDIENCE; `secretOwner` is R1's standing person (DEV_SECRET_OWNER,
 *   else the legacy record's), or a function answering it per call.
 */
export function extServicesClient({
  url = EXT_SERVICES_URL, fetch: fetchFn, mint, secretOwner = '', now = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), log = () => {},
}) {
  const held = {
    token:      '',
    expiresAt:  0,
    minting:    null,
    reachable:  false,
    version:    0,
    answeredAt: 0,
    downSince:  0,
    lastError:  '',
    errorAt:    0,
    calls:      0,
    refused:    0,
    stream:     {
      open: false, since: 0, frames: 0, frameAt: 0, ended: '', endedAt: 0,
    },
    // Streams open now: one per person since P2.5, so one ending does not mark the others closed.
    streams:    0,
  };

  function down(reason, what) {
    if (!held.downSince) {
      held.downSince = now();
    }
    held.reachable = false;
    held.lastError = reason;
    held.errorAt = now();

    return extServicesUnavailable(reason, what);
  }

  function up(version) {
    held.reachable = true;
    held.version = version;
    held.answeredAt = now();
    held.downSince = 0;
  }

  /** dev-api's token for the service, minted again ten minutes before the last one ends. */
  async function bearer(what) {
    if (held.token && held.expiresAt - now() > EXT_SERVICES_TOKEN_MARGIN_MS) {
      return held.token;
    }
    held.minting ||= Promise.resolve().then(mint).then((minted) => {
      held.token = String(minted?.token || '');
      held.expiresAt = Number(minted?.expiresAt) || 0;

      return held.token;
    }).finally(() => {
      held.minting = null;
    });
    try {
      const token = await held.minting;

      if (!token) {
        throw new Error('the apiserver minted no token');
      }

      return token;
    } catch (e) {
      throw down(`dev-api could not mint its token for it: ${ String(e?.message || e).slice(0, 200) }`, what);
    }
  }

  /**
   * One request, as a Response the service answered; anything else is `extServicesUnavailable`. `owner` is the
   * person it is for, and one with none is refused unless it is the `service`'s own.
   */
  async function request(path, {
    method = 'GET', body, bytes, owner, timeoutMs = 60_000, accept = 'application/json', signal, what = 'github', service = false,
  } = {}) {
    const person = String(owner || '');

    if (!service && !person) {
      held.refused++;
      throw extServicesNoPerson(what);
    }
    const token = await bearer(what);
    let resp;

    held.calls++;
    try {
      resp = await fetchFn(`${ url }${ path }`, {
        method,
        headers: {
          authorization: `Bearer ${ token }`,
          accept,
          ...(service ? {} : { 'x-dev-owner': person, 'x-dev-secret-owner': String((typeof secretOwner === 'function' ? await secretOwner() : secretOwner) || '') }),
          ...(bytes !== undefined ? { 'content-type': 'application/octet-stream' } : body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        body:   bytes !== undefined ? bytes : body !== undefined ? JSON.stringify(body) : undefined,
        signal: signal || AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      const cause = e?.cause || e;

      throw down(`${ cause?.code || cause?.name || 'it failed' }: ${ String(cause?.message || e?.message || e).slice(0, 160) }`, what);
    }
    const version = Number(resp.headers.get('x-external-services-api')) || 0;

    if (!version) {
      await resp.body?.cancel().catch(() => {});

      throw down(`something that is not the service answered ${ resp.status }`, what);
    }
    /*
     * An older service than this call needs: the page that rolled dev-api is installing the newer
     * one, so for this call it is the same window as no service at all. Only for this call, though:
     * the service is up and serving what its release has, so it is not marked down - that would
     * have the GitHub loops wait out a window that is not theirs - and only noted.
     */
    const needs = EXT_SERVICES_SINCE[what] || EXT_SERVICES_VERSION;

    if (version < needs) {
      await resp.body?.cancel().catch(() => {});
      const reason = `it speaks version ${ version }, and ${ EXT_SERVICES_NAMES[what] || what } is served from version ${ needs }`;

      held.lastError = reason;
      held.errorAt = now();
      throw extServicesUnavailable(reason, what);
    }
    // Refused - dev-api itself, by the service's caller check (`x-caller-refused`), not GitHub's own
    // 401 or 403 passed on. A token it will not take is dropped, so the next call mints another. A
    // 403 is an account it does not allow, which waiting does not mend, but it is a wiring fault
    // rather than GitHub's answer, so it is reported the same way and the loops keep their last
    // good state.
    if (resp.headers.get('x-caller-refused')) {
      const answer = await resp.json().catch(() => ({}));

      held.token = '';
      held.expiresAt = 0;
      throw down(`it refused dev-api (${ resp.status }: ${ String(answer.error || '').slice(0, 160) })`, what);
    }
    up(version);

    return resp;
  }

  /** `request`, again every few seconds while the service cannot be reached, for up to EXT_SERVICES_PATIENCE_MS. */
  async function patiently(fn, patient) {
    const started = now();

    for (;;) {
      try {
        return await fn();
      } catch (e) {
        if (!patient || !e?.unavailable || now() - started >= EXT_SERVICES_PATIENCE_MS) {
          throw e;
        }
        await sleep(EXT_SERVICES_PATIENCE_STEP_MS);
      }
    }
  }

  /** The JSON of a 2xx, or the service's own error - GitHub's refusal, no token - with its status. */
  async function call(path, options = {}) {
    return patiently(async() => {
      const resp = await request(path, options);
      const answer = await resp.json().catch(() => null);

      if (!resp.ok) {
        throw Object.assign(new Error(String(answer?.error || `external-services-api answered ${ resp.status }`)), { status: resp.status, answer });
      }

      return answer;
    }, options.patient);
  }

  /** A body that is not JSON: the Response when the service passed GitHub's on, else its error. */
  async function raw(path, options = {}) {
    return patiently(async() => {
      const resp = await request(path, { ...options, accept: '*/*' });

      if (!resp.ok) {
        const answer = await resp.json().catch(() => ({}));

        throw Object.assign(new Error(String(answer?.error || `external-services-api answered ${ resp.status }`)), { status: resp.status, github: Number(answer?.status) || 0 });
      }

      return resp;
    }, options.patient);
  }

  /**
   * Follow the change stream: `onFrame` with each frame until the service closes it, nothing
   * arrives for `silentMs`, or `signal` aborts. Resolves with why it ended and never throws. With
   * `owner`, that person's store's stream (P2.5); without, the service's own, as before.
   */
  async function follow(path, onFrame, { signal, silentMs = EXT_SERVICES_SILENT_MS, owner = '' } = {}) {
    const stop = new AbortController();
    const halt = () => stop.abort();
    const stream = held.stream;
    let opened = false;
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
        const resp = await request(path, {
          accept: 'text/event-stream', signal: stop.signal, ...(owner ? { owner, what: 'person' } : { service: true }),
        });

        if (!resp.ok || !resp.body) {
          await resp.body?.cancel().catch(() => {});

          return `it answered ${ resp.status }`;
        }
        opened = true;
        held.streams++;
        Object.assign(stream, { open: true, since: now(), frames: 0 });
        const decoder = new TextDecoder();
        let buffer = '';

        for await (const chunk of resp.body) {
          quiet();
          buffer += decoder.decode(chunk, { stream: true });
          if (buffer.length > EXT_SERVICES_FRAME_MAX) {
            return `a frame ran past ${ EXT_SERVICES_FRAME_MAX } bytes`;
          }
          const { frames, rest } = extServicesFrames(buffer);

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

        return `it failed (${ e?.unavailable ? e.message : (e?.cause?.code || e?.message || e) })`;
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
      stop.abort();
      held.streams -= opened ? 1 : 0;
      Object.assign(stream, { open: held.streams > 0, endedAt: now() });
    }
  }

  /** Whether the service last heard from serves `what` (EXT_SERVICES_SINCE); false until it has answered once. */
  function speaks(what) {
    return held.version >= (EXT_SERVICES_SINCE[what] || EXT_SERVICES_VERSION);
  }

  /**
   * Whether the service is in a window worth waiting out: unreachable for less than the patience.
   * A loop that fails in it says nothing and tries again soon; past it, the failure is reported.
   */
  function waiting() {
    return !!held.downSince && now() - held.downSince < EXT_SERVICES_PATIENCE_MS;
  }

  /** What GET /system/external-services-api says. Never the token. */
  function report() {
    const iso = (ms) => (ms ? new Date(ms).toISOString() : '');

    return {
      url,
      reachable:      held.reachable,
      version:        held.version,
      wantVersion:    EXT_SERVICES_VERSION,
      since:          EXT_SERVICES_SINCE,
      hasToken:       !!held.token,
      tokenExpiresAt: iso(held.expiresAt),
      answeredAt:     iso(held.answeredAt),
      downSince:      iso(held.downSince),
      lastError:      held.lastError,
      errorAt:        iso(held.errorAt),
      calls:          held.calls,
      noPerson:       held.refused,
      stream:         {
        open: held.stream.open, since: iso(held.stream.open && held.stream.since), frames: held.stream.frames, frameAt: iso(held.stream.frameAt), ended: held.stream.ended, endedAt: iso(held.stream.endedAt),
      },
    };
  }

  return {
    call, raw, follow, waiting, report, held, speaks,
  };
}
