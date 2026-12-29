// external-services-api's GitHub: the token, the client, the store, and what is read with them.
//
// Step B1 of the data-model refactor (agents/docs/data-model/refactor-plan.md) moved all of this out of
// dev-api, which since then reaches GitHub only through this service: the GitHub store with its
// feeds, clock, ETags, revalidation and detail reads (github-store.mjs beside this says what keeps
// it current); the writes a page makes, put on the store at once; CI and Dependabot, which are
// GitHub and nothing else; and the token, read from the store of the one person each call names (multi-user
// phase 2, S18: `store`, which server.mjs reads by name). dev-api's own reads that mix GitHub with what
// is on its disk - a pull request's detail beside its review files, the events poll, the skills
// tarball - go through the narrow calls at the end of the client: one REST call, one GraphQL query,
// one raw body. None of them, and nothing else here, ever answers with a token.
//
// A factory rather than a module of loose functions so the tests can run it whole against a fake
// GitHub: everything it touches outside itself - fetch, the person's store, the disk, whose request
// this is - is handed in. Since multi-user phase 2 there is one per person, each in that person's
// folder (person-store.mjs, extPersonGithub). Inlined into server.mjs by scripts/gen-ext-api.mjs, so
// its top-level names are the server's and a Node module cannot be imported here; `fs` and `path`
// come in the same way.
// Jira and Confluence, which step B2 moved here, are their own factories beside this one
// (jira-service.mjs, confluence-service.mjs) and borrow its `failure`.
import {
  REPO_RE, itemKey, parseItemKey, itemFileName, newItem, takeDetail, isWanted, pullPaths, checkPaths, PART_FROM, assemblePull,
  reviewCommentFrom, writeAllowed, writeEffect, withWrites, applyToIssue, opsFor, CONFIRM_MS,
  ISSUE_QUERY, issueDetailFrom, itemSummary, itemGen, clockQuery, clockOf, clockParts, clockFieldsRefused, feedMoves,
  CLOCK_POLL_MS, FEED_POLL_MS, REVALIDATE_MS, VIEWED_KEEP_MS, READ_CONCURRENCY, RETRY_MS, CLOCK_BATCH, CLOCK_ACCEPT,
  PULL_PARTS, PUSH_PARTS, partsUnion, isFullRead, partShape, partCurrent, partPage, partFull, partJoin, PART_PAGES_MAX, metaCounts, metaParts, writeParts, itemOpen,
  CI_BAD_CONCLUSIONS, ciJobId, ciFromParts, GH_THREADS_QUERY, threadsFrom,
} from './github-store.mjs';
import { latestRuns, ciFromRest } from '../ci-runs.mjs';

/**
 * The shape of the GitHub half of what this service answers and streams, as every stream frame
 * carries it. Step B1 made it 1 and B2 did not change it. The service's own version - the
 * `x-external-services-api` header, which dev-api's client reads - is ext-http.mjs's
 * EXT_HTTP_VERSION, which moved to 2 when Jira and Confluence arrived beside this.
 */
export const GH_SERVICE_VERSION = 1;

/** A REST call nobody waits on longer than this; a strata backup's tree write is the slowest. */
const GH_CALL_MAX_MS = 120_000;
/** The most of a raw body passed on: the skills tarball is a few hundred kilobytes. */
export const GH_RAW_MAX_BYTES = 64 * 1024 * 1024;
/** How long a token GitHub refused is not sent again by anything that repeats. */
export const GH_REFUSED_MS = 5 * 60_000;
/** The open alerts read of one repository: past any that is looked after, and an end to one that is not. */
const GH_ALERTS_MAX = 1_000;
/** Entries one PUT /github/wanted or POST /github/mark may carry: past any real set of workspaces. */
const GH_WANTED_MAX = 5_000;

/**
 * The board columns a fix moves its issue to, in the order they are tried: what the page's
 * `setIssueStatus` asked for before step B4b, when it called GitHub itself with the person's token.
 */
export const GH_ISSUE_STATUS_WANTED = ['working', 'in progress'];

/**
 * What setting an issue's board Status needs: the project, the item, the Status field and its
 * options, and where the issue is now. Moved here from the page in step B4b, word for word.
 */
export const GH_ISSUE_STATUS_QUERY = `
  query IssueStatusFields($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) {
      issue(number: $number) {
        projectItems(first: 10) {
          nodes {
            id
            fieldValueByName(name: "Status") {
              ... on ProjectV2ItemFieldSingleSelectValue { optionId name color }
            }
            project {
              id
              title
              url
              field(name: "Status") {
                ... on ProjectV2SingleSelectField { id options { id name color } }
              }
            }
          }
        }
      }
    }
  }
`;

export const GH_SET_ISSUE_STATUS = `
  mutation SetIssueStatus($projectId: ID!, $itemId: ID!, $fieldId: ID!, $optionId: String!) {
    updateProjectV2ItemFieldValue(input: {
      projectId: $projectId, itemId: $itemId, fieldId: $fieldId,
      value: { singleSelectOptionId: $optionId }
    }) { projectV2Item { id } }
  }
`;

/**
 * Where an issue's board Status should go, from its project items (GH_ISSUE_STATUS_QUERY's), to the
 * first of `wanted` its board offers - matched on the name, case-insensitive, because a board names
 * its "working" column whatever it likes. Forward only: a board's options are its columns in order,
 * so an issue already at or past the one wanted (Review, QA, Done) stays where it is, and one with no
 * Status counts as before every column. Answers `{status, write}` - the status it ends up with
 * (`changed` says whether this moves it) and the mutation's variables, null when nothing moves - or
 * null when no board of its has a Status field offering any of `wanted`, which is not an error.
 */
export function ghIssueStatusMove(items, wanted = GH_ISSUE_STATUS_WANTED) {
  const targets = wanted.map((name) => String(name).toLowerCase());

  for (const item of items || []) {
    const field = item?.project?.field;
    const options = field?.options || [];
    const at = options.findIndex((candidate) => targets.includes(String(candidate.name).toLowerCase()));

    if (!field?.id || at < 0) {
      continue;
    }
    const option = options[at];
    const project = { project: item.project.title || '', url: item.project.url || '' };
    const now = item.fieldValueByName;
    const nowAt = now?.optionId ? options.findIndex((candidate) => candidate.id === now.optionId) : -1;

    if (nowAt >= at) {
      return {
        status: {
          name: now.name || options[nowAt].name, color: now.color || options[nowAt].color || 'GRAY', ...project, changed: false,
        },
        write: null,
      };
    }

    return {
      status: {
        name: option.name, color: option.color || 'GRAY', ...project, changed: true,
      },
      write: {
        projectId: item.project.id, itemId: item.id, fieldId: field.id, optionId: option.id,
      },
    };
  }

  return null;
}

export function failure(status, message) {
  const error = new Error(message);

  error.status = status;

  return error;
}

/**
 * A path on api.github.com, or a 400. Only ever a path: it is appended to the one origin this
 * service talks to, and a `//host`, anything URL-shaped and a part that is `.` or `..` are refused
 * rather than resolved.
 */
export function ghApiPath(asked) {
  const p = String(asked || '');

  if (!/^\/[^/\\]/.test(p) || /\s/.test(p) || p.length > 2000 || /[/\\](?:\.|%2e){1,2}(?=[/\\]|$)/i.test(p.split(/[?#]/)[0]) || new URL(`https://api.github.com${ p }`).host !== 'api.github.com') {
    throw failure(400, 'A GitHub API path, starting with one /, is wanted.');
  }

  return p;
}

/** One key of a person's store (a Secret's `{ data }`, base64), '' when it holds none. */
export function ghSecretValue(store, key) {
  const value = store?.data?.[key];

  return value ? Buffer.from(value, 'base64').toString('utf8').trim() : '';
}

/** How long a token read from a store is used before the store is asked again: a Settings save is seen within it. */
const PERSON_TOKEN_HOLD_MS = 60_000;

/**
 * One store key (GH_TOKEN, JIRA_TOKEN, CONFLUENCE_TOKEN) of the person a call names (`x-dev-owner`), read from that
 * person's store by name (multi-user phase 2, S18). A call naming nobody gets '' and no store is read. Held per person,
 * because one holding for everybody would hand the first caller's token to the second, which would act as the wrong
 * person and look like it worked.
 *
 * @param {object} deps
 * @param {string} deps.key the store's data key
 * @param {(owner: string, fresh?: boolean) => Promise<object|null>} deps.store the person's secret store, read by
 *   name (`fresh`: not one held more than seconds)
 * @param {() => Error} deps.none the refusal of a call whose person has no token
 * @param {() => {owner?: string}} [deps.asking] whose request is being served
 */
export function personToken({
  key, store, none, asking = () => ({}), now = () => Date.now(),
}) {
  const held = new Map();

  /** The token of `owner`, else of the person being served; `fresh` for one saved since the last read. */
  async function token(owner, fresh = false) {
    const caller = String(owner || asking().owner || '');

    if (!caller) {
      return '';
    }
    const kept = held.get(caller);

    if (!fresh && kept?.token && now() - kept.at < PERSON_TOKEN_HOLD_MS) {
      return kept.token;
    }
    // Not in the held store: a token saved a moment ago is looked for in a fresh read, so the first calls after
    // connecting are made with it rather than answered that there is none (2026-12-01b, N1, N7).
    const value = (!fresh && ghSecretValue(await store(caller), key)) || ghSecretValue(await store(caller, true), key);

    held.set(caller, { at: now(), token: value });

    return value;
  }

  /**
   * One call made by `send(token)`, or `none()` when there is no token. One the provider refuses is looked for again,
   * and the call made once more with a newer one: the token held can be a minute older than the one just saved.
   */
  async function call(send) {
    const first = await token();

    if (!first) {
      throw none();
    }
    const response = await send(first);
    const newer = response.status === 401 ? await token('', true).catch(() => '') : '';

    if (!newer || newer === first) {
      return response;
    }
    await response.body?.cancel?.().catch?.(() => {});

    return send(newer);
  }

  /** Every token held now: what the HTTP layer makes sure no answer carries. */
  function values() {
    return [...held.values()].map((kept) => kept.token).filter((value) => value && value.length >= 8);
  }

  return { token, call, values };
}

/**
 * @param {object} deps
 * @param {Function} deps.fetch the outbound fetch, counted by the server; only the `fetch` below calls it
 * @param {(owner: string, fresh?: boolean) => Promise<object|null>} deps.store the person's secret store, read by
 *   name (`fresh`: not one held more than seconds)
 * @param {() => {owner?: string}} deps.asking whose request is being served
 * @param {object} deps.fs node:fs
 * @param {object} deps.path node:path
 * @param {string} deps.dir where the store's items are kept on disk
 */
export function githubService({
  fetch: send, store, asking = () => ({}), fs, path, dir,
}) {
  // ── A refused token ───────────────────────────────────────────────────────────────────────
  //
  // After several calls with a bad token GitHub turns away every call of that user for a while, those with a good token
  // too. So one it answered 401 to is not sent again for GH_REFUSED_MS by any read, whoever asks: the loops, a page, or
  // dev-api's own loops through the narrow calls. They get the same 401 from here.

  /** The token GitHub last refused, as the header it was sent in, and until when no read sends it. */
  let refused = { as: '', until: 0 };

  /** A change is a person's press and does not repeat, so it is always sent. */
  const ghChanges = (url, init) => (url.endsWith('/graphql') ? /^\{"query":"(?:\\n|\s)*mutation\b/.test(init.body) : (init.method || 'GET') !== 'GET');

  /** Every call to GitHub here: its answer, or the refusal this token had already. */
  async function fetch(url, init) {
    const as = init.headers.authorization;
    let status = 0;

    if (refused.as === as) {
      if (Date.now() < refused.until && !ghChanges(url, init)) {
        return new Response(JSON.stringify({ message: 'Bad credentials' }), { status: 401 });
      }
      // One call finds out whether it is still refused, and the others wait for its answer.
      refused.until = Date.now() + GH_REFUSED_MS;
    }
    try {
      const response = await send(url, init);

      // After a redirect it is another host that answers, a job's log or a tarball, and nothing about the token.
      status = response.redirected ? 0 : response.status;

      return response;
    } finally {
      if (status === 401) {
        refused = { as, until: Date.now() + GH_REFUSED_MS };
      } else if (!status || status === 403 || status === 429 || status >= 500) {
        // Says nothing of the token: one refused before is asked about again sooner.
        refused.until = refused.as === as ? Date.now() + RETRY_MS : refused.until;
      } else if (refused.as) {
        ghAccepted();
      }
    }
  }

  /** GitHub takes the person's token, new or as it was: what waited is asked at the next tick, not at its own next turn. */
  function ghAccepted() {
    refused = { as: '', until: 0 };
    ghStore.clock.nextAt = 0;
    ghStore.feeds.forEach((feed) => {
      feed.nextAt = 0;
    });
    ghStore.items.forEach((item) => {
      item.retryAt = 0;
    });
  }

  // ── The token ─────────────────────────────────────────────────────────────────────────────

  /** The person being served is `x-dev-owner`'s, or the store's own for its loops, which server.mjs runs as them. */
  const ghTokens = personToken({
    key: 'GH_TOKEN', store, asking, none: () => failure(503, 'No GitHub token is set. Add one in Workbench\'s Settings.'),
  });

  /** Whose token this is - so a page can tell the person's own threads from everyone else's. Per person. */
  const ghViewers = new Map();

  async function githubViewer() {
    const key = String(asking().owner || '');
    const held = ghViewers.get(key);
    const token = await ghTokens.token().catch(() => '');

    // The login of the token it was read with: one saved since may be another account's.
    if (held && Date.now() - held.at < held.keep && (!token || token === held.token)) {
      return held.login;
    }
    let login = '';
    let keep = 0;

    try {
      login = (await ghRest('GET', '/user'))?.login || '';
      keep = login ? 10 * 60_000 : 0;
    } catch (e) {
      // No token, or GitHub would not say: ''. Turned away for asking too much (403, 429), it is asked a minute later: every
      // five seconds would keep it turning this person away.
      keep = [403, 429].includes(e?.github) ? 60_000 : 0;
    }
    ghViewers.set(key, { at: Date.now(), login, token, keep });

    return login;
  }

  // ── The disk ──────────────────────────────────────────────────────────────────────────────

  function ghReadDoc(file) {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8')) ?? null;
    } catch {
      return null;
    }
  }

  /**
   * Whole or not at all: to a temporary name, renamed over the target. The name is this write's own,
   * not only this process's: in a rollout an older dev-api still running the store writes the same
   * files from the same disk, and both run as pid 1 in their containers.
   */
  function ghWriteDoc(file, value) {
    const temp = `${ file }.${ process.pid }.${ Math.random().toString(36).slice(2) }.tmp`;

    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(temp, JSON.stringify(value));
    fs.renameSync(temp, file);
  }

  /** One run at a time; a call while one runs joins it. */
  function ghSingleFlight(fn) {
    let running = null;

    return () => {
      running ||= Promise.resolve().then(fn).finally(() => {
        running = null;
      });

      return running;
    };
  }

  // ── The change stream ─────────────────────────────────────────────────────────────────────
  //
  // What dev-api follows (GET /github/stream), as it follows agents-api's conversations: a `full`
  // frame with every held item's line when it connects, then a frame per move - `item` when one
  // item moved (`moved`, its detail changed) or failed (`moved: false`), `list` when the set or an
  // item's roles did, `concerns` when a feed shows something asked of the person. Every frame
  // carries the store's `rev` and this process's `gen`, since a restart starts the revs again.

  /** Who follows the stream: how each is sent a frame, and told it has ended. */
  const ghStreamSubs = new Map();

  function ghStreamSend(frame) {
    const out = {
      version: GH_SERVICE_VERSION, gen: ghStore.gen, rev: ghStore.rev, at: new Date().toISOString(), ...frame,
    };

    for (const send of ghStreamSubs.keys()) {
      try {
        send(out);
      } catch { /* a subscriber that has gone is taken off by its own close */ }
    }
  }

  /** Follow the stream: `send` hears the full frame now and every frame after, `ended` that no more will come; the answer stops it. */
  function ghStreamOpen(send, ended = () => {}) {
    ghStoreLoad();
    send({
      version: GH_SERVICE_VERSION, gen: ghStore.gen, at: new Date().toISOString(), kind: 'full', ...ghStoreList(),
    });
    ghStreamSubs.set(send, ended);

    return () => ghStreamSubs.delete(send);
  }

  // ── The client ────────────────────────────────────────────────────────────────────────────

  /** One call to GitHub as the person being served, given up after `timeoutMs`: one that never answers would hold whatever waits on it for good. */
  async function ghFetch(apiPath, {
    method = 'GET', body = null, accept = 'application/vnd.github+json', headers = {}, timeoutMs = 60_000,
  } = {}) {
    const response = await ghTokens.call((token) => fetch(`https://api.github.com${ apiPath }`, {
      method,
      signal:  AbortSignal.timeout(timeoutMs),
      headers: {
        authorization: `Bearer ${ token }`, accept, 'user-agent': 'dev-extension', ...(body === null ? {} : { 'content-type': 'application/json' }), ...headers,
      },
      ...(body === null ? {} : { body: JSON.stringify(body) }),
    }));

    noteRate(response, apiPath);

    return response;
  }

  /**
   * What the rate limits say, kept for GET /github/status, and until when a limit that is spent holds the loops: they
   * stop asking rather than being refused, which GitHub counts against a token too. A secondary limit says how long.
   */
  function noteRate(response, apiPath) {
    // Search and the like have small limits of their own, which say nothing about the store's reads.
    const which = { graphql: 'graphql', core: 'rest' }[response.headers.get('x-ratelimit-resource') || (apiPath === '/graphql' ? 'graphql' : 'core')];
    const rate = rateOf(response);
    const wait = [403, 429].includes(response.status) ? Number(response.headers.get('retry-after')) * 1000 : 0;

    if (!which) {
      return;
    }
    if (rate) {
      ghStore[which === 'graphql' ? 'headerRate' : 'restRate'] = rate;
    }
    if (wait) {
      ghStore.holdUntil[which] = Date.now() + wait;
    } else if (rate?.remaining === 0) {
      ghStore.holdUntil[which] = Date.parse(rate.resetAt);
    }
  }

  /** A reply's rate limit, null when it says none. */
  function rateOf(response) {
    const [remaining, reset] = ['remaining', 'reset'].map((name) => Number(response.headers.get(`x-ratelimit-${ name }`) ?? NaN));

    return reset >= 0 && remaining >= 0 ? { remaining, resetAt: new Date(reset * 1000).toISOString() } : null;
  }

  async function ghRest(method, apiPath, body) {
    return (await ghRestPage(method, apiPath, body)).body;
  }

  /** One REST answer and the path of the page after it, '' for none. */
  async function ghRestPage(method, apiPath, body) {
    const response = await ghFetch(apiPath, { method, body: body || null });
    const text = await response.text();

    if (!response.ok) {
      throw Object.assign(failure(502, `GitHub ${ method } ${ apiPath } -> ${ response.status }: ${ text.slice(0, 400) }`), { github: response.status });
    }

    return { body: text ? JSON.parse(text) : null, next: /<https:\/\/api\.github\.com([^>]+)>;\s*rel="next"/.exec(response.headers.get('link') || '')?.[1] || '' };
  }

  /*
   * One GET, revalidated: what the GitHub store reads every REST resource with.
   *
   * `held` is what the last read of this path kept - its ETag and the part it was mapped to. With
   * an ETag, GitHub answers 304 and no body when nothing has changed, which costs nothing against
   * the rate limit; the store then keeps the part it already has. Per RESOURCE, which a timestamp
   * could not be: a check run finishing does not move a pull request's `updated_at`, so a read
   * keyed on it would have shown stale CI for as long as nothing else changed.
   *
   * Answers `{ status: 304 }` when unchanged, else `{ status: 200, etag, body }`. Throws on
   * anything else, with GitHub's own words.
   */
  async function ghConditional(apiPath, held) {
    const response = await ghFetch(apiPath, { headers: held?.etag ? { 'if-none-match': held.etag } : {} });

    if (response.status === 304 && held) {
      return { status: 304 };
    }
    const text = await response.text();

    if (!response.ok) {
      throw failure(response.status === 404 ? 404 : 502, `GitHub GET ${ apiPath } -> ${ response.status }: ${ text.slice(0, 400) }`);
    }

    return {
      status: 200, etag: response.headers.get('etag') || '', body: text ? JSON.parse(text) : null, poll: Number(response.headers.get('x-poll-interval')) || 0,
    };
  }

  /** A query's data, or its errors thrown: for one that has no use for part of an answer. */
  async function graphql(query, variables) {
    const body = await graphqlPartial(query, variables);

    if (body.errors?.length) {
      throw new Error(body.errors.map((e) => e.message).join('; '));
    }

    return body.data;
  }

  /**
   * A reply that can be partly an error - an id that resolves to nothing - and still be the rest.
   * `accept` asks for a preview's fields (the clock's, CLOCK_ACCEPT).
   */
  async function graphqlPartial(query, variables, accept) {
    const response = await ghFetch('/graphql', { method: 'POST', body: { query, variables }, accept });
    const body = await response.json().catch(() => ({}));

    if (!response.ok || !body.data) {
      const why = (body.errors || []).map((e) => e.message).join('; ') || body.message || 'no answer';

      throw failure(502, response.ok ? why : `GitHub ${ response.status }: ${ why }`);
    }

    return body;
  }

  // -- CI --------------------------------------------------------------------------------------
  //
  // A pull request's failing checks are served from the store since step B4a (ghStoreCi, with the
  // store below), which holds each run with its id and what it said; one check's annotations and
  // log are read when asked, as they always were, since nothing else holds them.

  /**
   * How much of a job's log is kept, in characters.
   *
   * Named rather than written twice because two answers have to agree about it: the excerpt below
   * marks a line by its position in the retained tail, and the dialog that opens the whole log has
   * to number the same lines the same way. A second read of a *finished* job's log retains the same
   * tail only while both reads keep the same amount of it, so this is the one place it is decided.
   */
  const LOG_TAIL_BYTES = 256_000;

  async function jobLogTail(repo, jobId, keepBytes = LOG_TAIL_BYTES, capBytes = 25_000_000) {
    const response = await ghFetch(`/repos/${ repo }/actions/jobs/${ jobId }/logs`, { timeoutMs: GH_CALL_MAX_MS });

    if (!response.ok || !response.body) {
      throw failure(502, response.status === 410 ? 'GitHub no longer keeps that job\'s log.' : `GitHub would not give that job's log: it answered ${ response.status }.`);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let tail = '';
    let read = 0;

    for (;;) {
      const { done, value } = await reader.read();

      if (done) {
        break;
      }
      read += value.length;
      tail += decoder.decode(value, { stream: true });
      if (tail.length > keepBytes) {
        tail = tail.slice(-keepBytes);
      }
      if (read > capBytes) {
        try {
          await reader.cancel();
        } catch { /* ignore */ }
        break;
      }
    }

    return tail;
  }

  const FAILURE_RE = /(^|\s)(✕|✗|×|●|FAIL\b|AssertionError|Assertion(Error)?:|Error:|Expected\b.*Received\b|Timed out|expected .* to |\bat .+:\d+:\d+\))/i;
  const ANSI_RE = new RegExp(String.fromCharCode(27) + '\\[[0-9;]*m', 'g');

  /**
   * A job log as lines, with the two things GitHub puts in front of every one of them taken off.
   *
   * Every line of an Actions log is prefixed `2026-10-03T12:11:09.1234567Z `, and most of what a
   * test runner prints is wrapped in ANSI colour besides - so 29 characters of a 120-character
   * terminal are a timestamp nobody reads and the rest draws as mojibake anywhere but a terminal.
   *
   * Both come off here rather than in each caller, because the excerpt and the whole log have to be
   * numbered the same way: the card marks a line by its position in this array and the dialog that
   * opens the whole log has to agree about which line that is.
   */
  function cleanLines(log) {
    return String(log || '').split('\n')
      .map((l) => l.replace(/\r$/, '').replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z\s?/, '').replace(ANSI_RE, ''));
  }

  /** Which of these lines the matcher hit, 1-based, capped so a 4,000-line log stays a JSON reply. */
  function failureHits(lines, cap = 500) {
    const hits = [];

    for (let i = 0; i < lines.length && hits.length < cap; i++) {
      if (FAILURE_RE.test(lines[i])) {
        hits.push(i + 1);
      }
    }

    return hits;
  }

  /**
   * Blank lines off both ends, and where what is left actually starts.
   *
   * `.trim()` on the joined text did the first half of this and lost the second, which was harmless
   * only for as long as nobody numbered the result: the card draws these lines with the log's own
   * line numbers, so a window that silently begins two lines later than it claims puts every number
   * - and the whole-log dialog's scroll position - two lines out.
   */
  function trimEnds(lines, from) {
    let a = 0;
    let b = lines.length;

    while (a < b && !lines[a].trim()) {
      a++;
    }
    while (b > a && !lines[b - 1].trim()) {
      b--;
    }

    return { lines: lines.slice(a, b), at: from + a + 1 };
  }

  /**
   * The failure and its neighbourhood, out of a log that is mostly installs and passes.
   *
   * `at`, `hits` and `lines` are what make this readable on a card rather than only by an agent,
   * and all three are additive - `text` and `matched` are what they were, because the harness's own
   * skills read this route too.
   *
   *   - `at` is where the window starts in the retained log, 1-based, so the lines can carry the
   *     log's own numbers instead of 1..n of a slice nobody can locate again.
   *   - `hits` are the lines inside the window the matcher fired on. The card marks those rows; a
   *     window with no marks in it is a window of context with the point somewhere off screen.
   *   - `lines` is how long the whole log is, so the card can say how much of it this is.
   *
   * **The window is contiguous now.** It used to keep the first hundred lines and the last twenty
   * with a `...` between them, which was fine while the lines were anonymous and is not once they
   * are numbered: everything after the elision would be numbered as though nothing had been cut.
   * A window only exceeds 120 lines when the matches are spread over a hundred of them - a suite
   * with several failures - and the first failure in full is the better first look of the two. The
   * rest is one press away on the whole log.
   */
  function failureExcerpt(log, maxLines = 120) {
    const clean = cleanLines(log);
    let first = -1;
    let last = -1;

    clean.forEach((line, i) => {
      if (FAILURE_RE.test(line)) {
        if (first === -1) {
          first = i;
        }
        last = i;
      }
    });

    if (first === -1) {
      const from = Math.max(0, clean.length - 40);
      const tail = trimEnds(clean.slice(from), from);

      return {
        text: tail.lines.join('\n'), matched: false, at: tail.at, hits: [], lines: clean.length,
      };
    }

    const start = Math.max(0, first - 4);
    const end = Math.min(clean.length, Math.max(last + 6, start + 20));
    const kept = trimEnds(clean.slice(start, Math.min(end, start + maxLines)), start);

    return {
      text: kept.lines.join('\n'), matched: true, at: kept.at, hits: failureHits(kept.lines), lines: clean.length,
    };
  }

  async function ciFailureDetail(repo, num, checkId) {
    const run = await ghRest('GET', `/repos/${ repo }/check-runs/${ checkId }`);
    const raw = await ghRest('GET', `/repos/${ repo }/check-runs/${ checkId }/annotations?per_page=50`).catch(() => []);
    const annotations = (Array.isArray(raw) ? raw : []).map((a) => ({
      path: a.path, line: a.start_line, endLine: a.end_line, level: a.annotation_level, message: a.message, title: a.title || null,
    })).filter((a) => !/^Process completed with exit code|^The job|^This job/i.test(a.message || ''));

    annotations.sort((a, b) => (a.level === 'failure' ? 0 : 1) - (b.level === 'failure' ? 0 : 1));

    const jobId = ciJobId(run.details_url || run.html_url);
    let log = null;
    let logError = '';

    if (jobId) {
      const tail = await jobLogTail(repo, jobId).catch((e) => {
        logError = String(e?.message || e);

        return '';
      });

      if (tail) {
        log = { ...failureExcerpt(tail), jobId };
      }
    }

    return {
      pr:    num,
      check: {
        id: run.id, name: run.name, conclusion: run.conclusion, url: run.html_url, title: run.output?.title || null, summary: run.output?.summary || null,
      },
      annotations,
      log,
      ...(logError ? { logError } : {}),
    };
  }

  /**
   * The whole of the log the excerpt came out of.
   *
   * The pull request view shows the failure and the twenty lines around it; this is the second
   * look, behind a press. A route of its own rather than a flag on the detail call, because of what
   * it costs: a quarter of a megabyte of text where the detail call is made for every red check a
   * view draws.
   *
   * Numbered the same way as the excerpt - same tail, same cleaning, same `LOG_TAIL_BYTES` - so the
   * line the excerpt marked is the line this opens on. `truncated` says the job printed more than is
   * kept, in which case line 1 here is wherever the retained tail happens to begin rather than the
   * start of the job.
   */
  async function ciFailureLog(repo, num, checkId) {
    const run = await ghRest('GET', `/repos/${ repo }/check-runs/${ checkId }`);
    const jobId = ciJobId(run.details_url || run.html_url);
    const about = {
      pr: num, check: checkId, name: run.name || null, url: run.html_url || null,
    };

    // A check that is not an Actions job - a status context posted by a bot, a required review -
    // has no log anywhere to fetch. Said rather than 404'd: the caller asked a reasonable question.
    if (!jobId) {
      return {
        ...about, jobId: null, text: '', lines: 0, hits: [], truncated: false,
      };
    }

    const tail = await jobLogTail(repo, jobId);
    const lines = cleanLines(tail);

    return {
      ...about,
      jobId,
      text:      lines.join('\n'),
      lines:     lines.length,
      hits:      failureHits(lines),
      truncated: tail.length >= LOG_TAIL_BYTES,
    };
  }

  // -- Dependabot ------------------------------------------------------------------------------

  const SEVERITY_ORDER = ['critical', 'high', 'medium', 'low', 'unknown'];
  const BOT_TITLE_RE = /bump\s+(\S+)\s+from\s+(\S+)\s+to\s+(\S+)(?:\s+in\s+(\/\S*))?/i;

  function slugFor(title) {
    return title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'advisory';
  }

  function ciFromNode(node) {
    const rollup = node.commits?.nodes?.[0]?.commit?.statusCheckRollup;

    if (!rollup) {
      return null;
    }

    const contexts = rollup.contexts?.nodes || [];
    let pending = 0;
    let failing = 0;

    for (const c of contexts) {
      if (c.__typename === 'CheckRun') {
        if (!c.conclusion) {
          pending++;
        } else if (['FAILURE', 'TIMED_OUT', 'STARTUP_FAILURE'].includes(c.conclusion)) {
          failing++;
        }
      } else if (c.state === 'PENDING') {
        pending++;
      } else if (['FAILURE', 'ERROR'].includes(c.state)) {
        failing++;
      }
    }

    return { pending, failing, total: rollup.contexts?.totalCount || contexts.length, failingUrl: null };
  }

  async function openDependabotPrs(repo) {
    const data = await graphql(`
      query($search: String!) {
        search(query: $search, type: ISSUE, first: 60) {
          nodes {
            ... on PullRequest {
              number url title bodyText isDraft updatedAt headRefName mergeable mergeStateStatus reviewDecision
              milestone { title url dueOn }
              commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: 100) { totalCount nodes { __typename ... on CheckRun { conclusion } ... on StatusContext { state } } } } } } }
            }
          }
        }
      }`, { search: `repo:${ repo } is:pr is:open author:app/dependabot` });

    return (data?.search?.nodes || []).filter(Boolean).map((n) => {
      const m = String(n.title || '').match(BOT_TITLE_RE);
      const pkg = m?.[1] || null;
      const branch = n.headRefName || '';

      return {
        number:      n.number,
        url:         n.url,
        title:       n.title,
        body:        n.bodyText || '',
        packageName: pkg,
        fromVersion: m?.[2] || null,
        toVersion:   m?.[3] || null,
        ecosystem:   branch.includes('/npm_and_yarn/') ? 'npm' : (branch.includes('/github_actions/') ? 'github-actions' : 'unknown'),
        branch,
        draft:       !!n.isDraft,
        updatedAt:   n.updatedAt || '',
        approved:    n.reviewDecision === 'APPROVED',
        mergeable:   n.mergeable === 'MERGEABLE' ? true : (n.mergeable === 'CONFLICTING' ? false : null),
        // BEHIND, among others: a bump that waits for its base branch is not one to merge.
        mergeState:  n.mergeStateStatus || '',
        ci:          ciFromNode(n),
        // Its milestone, flat as the queue's rows carry one: Next up draws it on every card (2026-12-01).
        milestone:    n.milestone?.title || '',
        milestoneUrl: n.milestone?.url || '',
        milestoneDue: n.milestone?.dueOn || '',
      };
    });
  }

  /** Every open alert, a page of 100 at a time. */
  async function openDependabotAlerts(repo) {
    const alerts = [];

    for (let at = `/repos/${ repo }/dependabot/alerts?state=open&per_page=100`; at && alerts.length < GH_ALERTS_MAX;) {
      const page = await ghRestPage('GET', at);

      alerts.push(...(Array.isArray(page.body) ? page.body : []));
      at = page.next;
    }

    return alerts;
  }

  async function fetchDependabot(repo) {
    const [alerts, prs] = await Promise.all([openDependabotAlerts(repo), openDependabotPrs(repo)]);
    const byTitle = new Map();

    for (const a of alerts) {
      const title = a.security_advisory?.summary || a.security_advisory?.ghsa_id || 'Unknown advisory';
      let group = byTitle.get(title);

      if (!group) {
        group = {
          title,
          slug:           slugFor(title),
          severity:       'unknown',
          ghsaId:         a.security_advisory?.ghsa_id || null,
          cveId:          a.security_advisory?.cve_id || null,
          description:    a.security_advisory?.description || '',
          packages:       [],
          manifests:      [],
          alerts:         [],
          prs:            [],
          patchedVersion: null,
          url:            a.html_url || `https://github.com/${ repo }/security/dependabot`,
        };
        byTitle.set(title, group);
      }

      const severity = String(a.security_vulnerability?.severity || 'unknown').toLowerCase();

      if (SEVERITY_ORDER.indexOf(severity) < SEVERITY_ORDER.indexOf(group.severity)) {
        group.severity = severity;
      }

      const packageName = a.dependency?.package?.name || 'unknown';
      const manifest = a.dependency?.manifest_path || '';

      if (!group.manifests.includes(manifest)) {
        group.manifests.push(manifest);
      }
      if (!group.packages.includes(packageName)) {
        group.packages.push(packageName);
      }

      const patched = a.security_vulnerability?.first_patched_version?.identifier || null;

      group.alerts.push({
        number: a.number, packageName, manifest, ecosystem: a.dependency?.package?.ecosystem || 'unknown', patchedVersion: patched, url: a.html_url,
      });
      group.patchedVersion = group.patchedVersion || patched;

      const pr = prs.find((p) => (group.ghsaId && p.body.includes(group.ghsaId)) || p.packageName === packageName);

      if (pr && !group.prs.some((p) => p.number === pr.number)) {
        group.prs.push({ number: pr.number, url: pr.url, title: pr.title });
      }
    }

    const groups = [...byTitle.values()].sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) || a.title.localeCompare(b.title));

    return { groups, prs: prs.map(({ body, ...rest }) => rest), url: `https://github.com/${ repo }/security/dependabot`, repo };
  }

  async function dependabotReviewContext(repo, num) {
    const [meta, files, prs] = await Promise.all([
      ghRest('GET', `/repos/${ repo }/pulls/${ num }`),
      ghRest('GET', `/repos/${ repo }/pulls/${ num }/files?per_page=100`).catch(() => []),
      openDependabotPrs(repo).catch(() => []),
    ]);
    const headSha = meta.head?.sha;
    const [checkRuns, statuses] = headSha ? await Promise.all([
      ghRest('GET', `/repos/${ repo }/commits/${ headSha }/check-runs?per_page=100`).catch(() => null),
      ghRest('GET', `/repos/${ repo }/commits/${ headSha }/status`).catch(() => null),
    ]) : [null, null];
    const self = prs.find((p) => p.number === num) || null;
    const failingChecks = latestRuns(checkRuns)
      .filter((r) => CI_BAD_CONCLUSIONS.includes(String(r.conclusion || '').toLowerCase()))
      .map((r) => ({
        name: r.name, conclusion: r.conclusion, url: r.html_url, title: r.output?.title || null, summary: (r.output?.summary || '').slice(0, 600) || null,
      }));

    return {
      pr: {
        number:         num,
        url:            meta.html_url,
        title:          meta.title,
        body:           String(meta.body || '').slice(0, 40_000),
        author:         meta.user?.login || null,
        state:          meta.state,
        draft:          !!meta.draft,
        labels:         (meta.labels || []).map((l) => l.name),
        mergeable:      meta.mergeable,
        mergeableState: meta.mergeable_state || null,
        additions:      meta.additions,
        deletions:      meta.deletions,
        changedFiles:   meta.changed_files,
        branch:         meta.head?.ref || '',
        files:          (Array.isArray(files) ? files : []).map((f) => ({
          path: f.filename, status: f.status, additions: f.additions, deletions: f.deletions,
        })),
      },
      ci:   { ...(ciFromRest(checkRuns, statuses) || { pending: 0, failing: 0, total: 0, failingUrl: null }), failingChecks },
      bump: self ? {
        packageName: self.packageName, ecosystem: self.ecosystem, fromVersion: self.fromVersion, toVersion: self.toVersion,
      } : null,
    };
  }

  // ── The GitHub store ─────────────────────────────────────────────────────────────────────────
  //
  // What it is and what keeps it current: github-store.mjs. Here are the items in memory, their
  // files on the shared disk, the loops that read GitHub, and the telling - the change stream that
  // carries a moved item to dev-api, whose hub pushes it to the pages watching it and whose status
  // tick derives the stages of the workspaces it belongs to again on the spot.
  //
  // Moved here from dev-api in step B1, behaviour intact. dev-api ran the loops in the process
  // holding its automations lease, so that a rollout's two processes did not both read GitHub. This
  // service runs one replica and nothing else reads GitHub with its token, so every process runs
  // them: the two that overlap while a release rolls do so for the second or two between the new
  // one being Ready and the old one taking its SIGTERM, and the files they write are whole-or-nothing.
  // What the store holds is still decided by dev-api, which knows the workspaces (PUT /github/wanted).
  //
  // Since step B4a a read is of the parts that moved, not of all of them: every mark carries the
  // parts it names (github-store.mjs says which, for each thing that moves an item), the marks on an
  // item are put together until it is read, and a read asks for those parts and whatever its meta
  // says moved with them. An open item is read whole once an hour; a closed one never is.

  const GH_STORE_DIR = dir;
  const GH_STORE_TICK_MS = 5_000;
  /** How often who wants what is worked out again: the workspace list, and the items each is about. */
  const GH_WANTED_MS = 15_000;
  /**
   * A read the clock or the feed asked for that found nothing new is tried once more this much
   * later, for the same parts: GitHub's REST answers can trail what its clock and feed already say.
   */
  const GH_RECHECK_MS = 15_000;
  /**
   * How long a pull request's failing checks are answered from the store while some of them are
   * still running, before /github/ci reads the two check resources again. A run finishing while
   * another has already failed moves no rollup, so the clock does not see it.
   */
  const GH_CI_FRESH_MS = 15_000;
  /**
   * A mark from outside this process, by its reason, to the parts it reads. dev-api's events poll
   * marks what its own light read saw move - `updatedAt`, the head or the checks, which this
   * process's clock reads every twenty seconds too - so meta, and whatever meta says moved with it.
   * A reason not here is read whole.
   */
  const GH_MARK_PARTS = { 'events-poll': ['meta'] };
  /** Short of GraphQL points: the clock slows to this, so the last of them are not spent here. */
  const GH_CLOCK_SLOW_MS = 2 * 60_000;

  const ghStore = {
    /** Whether the loops run: until stop(), which SIGTERM and the tests call. */
    running:      true,
    /** This process's start: the gen of its change stream, whose revs start again with it. */
    gen:          new Date().toISOString(),
    /** What dev-api last said is wanted (PUT /github/wanted): { at, items, watch }, null until it has. */
    wanted:       null,
    /** The GraphQL rate as the response headers say it, from every query made here. */
    headerRate:   null,
    items:        new Map(),
    /** Moves whenever any item does, or the set does: the list's own revision. */
    rev:          0,
    loaded:       false,
    /** repo -> its event feed: { etag, newest, nextAt, at, error, moved } */
    feeds:        new Map(),
    clock:        { at: 0, nextAt: 0, error: '', items: 0 },
    /** When the last revalidation was marked, and how many items it has marked. */
    revalidateAt: 0,
    revalidated:  0,
    /**
     * Why the clock is asked without the fields step B4a added ('' while it asks for them): GitHub
     * refused them once, and a clock that reads less is better than one that reads nothing.
     */
    clockPlain:   '',
    wantedAt:     0,
    restRate:     null,
    graphRate:    null,
    /** Until when a spent limit holds the loops' calls of each kind (noteRate). */
    holdUntil:    { rest: 0, graphql: 0 },
    reads:        0,
    /** Reads by what asked for them, and parts read by name, since this process started (B4a). */
    readsBy:      {},
    partReads:    {},
    changes:      0,
    draining:     0,
    /** The last few changes, newest first, for GET /github/status. */
    log:          [],
  };

  function ghStoreLoad() {
    if (ghStore.loaded) {
      return;
    }
    ghStore.loaded = true;
    ghStore.revalidateAt = Date.now();
    let names = [];

    try {
      names = fs.readdirSync(GH_STORE_DIR);
    } catch {
      return;
    }
    for (const name of names) {
      const doc = name.endsWith('.json') ? ghReadDoc(`${ GH_STORE_DIR }/${ name }`) : null;
      const ref = parseItemKey(doc?.key);

      if (!ref || !doc.detail) {
        continue;
      }
      // An item saved before items had a gen keeps 0, which is the same on every load and replica.
      // Its clock, the one its kept detail is known to show (since step B4a), is where the first
      // clock read after a restart starts from: what moved while nothing was reading is read, and no
      // more. A file from before B4a has none, so its item is read whole once. Its last whole read
      // was its last read before B4a, when every read was whole. The pending review's comments and
      // the issue's own read come back too: a read of other parts is assembled with them.
      const item = Object.assign(newItem(ref.repo, ref.number), {
        kind: doc.kind || '', rev: Number(doc.rev) || 1, born: Number(doc.born) || 0, hash: doc.hash || '', detail: doc.detail, parts: doc.parts || {}, readAt: Number(doc.readAt) || 0, changedAt: Number(doc.changedAt) || 0,
      }, {
        pending: Array.isArray(doc.pending) ? doc.pending : [], issueRead: doc.issueRead || null, fullAt: Number(doc.fullAt ?? doc.readAt) || 0, clock: doc.clock || null, readClock: doc.clock || null,
      });

      item.savedClock = JSON.stringify(doc.clock || null);

      // Who wants it is worked out on the first tick; until then it is kept as if a page had asked.
      item.roles.viewedUntil = Date.now() + VIEWED_KEEP_MS;
      ghStore.items.set(item.key, item);
      ghStore.rev = Math.max(ghStore.rev, item.rev);
    }
  }

  function ghStoreSave(item) {
    try {
      ghWriteDoc(`${ GH_STORE_DIR }/${ itemFileName(item.key) }`, {
        key: item.key, repo: item.repo, number: item.number, kind: item.kind, rev: item.rev, born: item.born, hash: item.hash, detail: item.detail, parts: item.parts, pending: item.pending, issueRead: item.issueRead, readAt: item.readAt, fullAt: item.fullAt || 0, changedAt: item.changedAt, clock: item.readClock || null,
      });
      item.savedClock = JSON.stringify(item.readClock || null);
    } catch (e) {
      console.error(`[external-services-api] github store: ${ item.key } could not be saved:`, e.message || e);
    }
  }

  function ghStoreForget(item) {
    ghStore.items.delete(item.key);
    try {
      fs.unlinkSync(`${ GH_STORE_DIR }/${ itemFileName(item.key) }`);
    } catch { /* never saved */ }
  }

  function ghStoreItem(repo, number) {
    ghStoreLoad();
    const key = itemKey(repo, number);
    let item = ghStore.items.get(key);

    if (!item) {
      item = newItem(repo, number);
      ghStore.items.set(key, item);
    }

    return item;
  }

  /**
   * Say an item wants reading, and which of its parts (all of them unless said). The first reason
   * given is the one kept, since it only says why; the parts of every mark are kept, together, until
   * a read takes them.
   */
  function ghStoreMark(item, why, parts = PULL_PARTS) {
    if (!item.dirty) {
      item.dirty = why;
    }
    item.want = partsUnion(item.want || [], parts);
    setImmediate(ghStoreDrain);
  }

  /**
   * The list moved - an item's roles, an item gone - without any item's own revision moving. `items`
   * are those whose line changed and `gone` the keys let go, for the stream; dev-api re-reads the list.
   */
  function ghStoreListMoved(items = [], gone = []) {
    ghStore.rev++;
    ghStreamSend({ kind: 'list', items: items.map((item) => itemSummary(item, Date.now())), gone });
  }

  /**
   * Who wants what. Every workspace is about its pull request or issue, and a fix about the pull
   * request its branch became; the events poll says which the person is part of and how. An item
   * nobody wants any more - its workspace gone, no page asking - is let go, file and all.
   *
   * dev-api knows the workspaces and runs the events poll, so it says (PUT /github/wanted): `items`,
   * one entry per workspace and the item it is about, and `watch`, the poll's roles per item. Until it
   * has said anything - this process just started, or the dev-api beside it predates this service -
   * nothing is let go, as dev-api's own pass did when it could not list the Installations.
   *
   * Since step B4c an item the poll watches is held for that alone (isWanted), so the store reads
   * what the poll reads and its changes can be diffed into the automations' events beside the poll's.
   */
  async function ghStoreWanted() {
    const asked = ghStore.wanted;

    if (!asked) {
      return;
    }
    const now = Date.now();
    const wanted = new Map();
    const add = (repo, number, kind, ws) => {
      if (!REPO_RE.test(repo || '') || !(number > 0)) {
        return;
      }
      const key = itemKey(repo, number);
      const held = wanted.get(key) || {
        repo, number, kind, workspaces: new Set(),
      };

      held.workspaces.add(ws);
      wanted.set(key, held);
    };

    for (const want of asked.items) {
      add(want.repo, want.number, want.kind, want.workspace);
    }
    for (const want of wanted.values()) {
      const item = ghStoreItem(want.repo, want.number);

      if (!item.detail && !item.kind) {
        item.kind = want.kind;
      }
    }
    const watch = new Map(asked.watch.map((s) => [itemKey(s.repo, s.number), s.roles || {}]));

    for (const s of asked.watch) {
      if (Object.keys(ghWatchRoles(s.roles)).length) {
        const item = ghStoreItem(s.repo, s.number);

        // The poll knows what it is, which saves the store a clock query to find out.
        if (!item.detail && !item.kind && s.kind) {
          item.kind = s.kind;
        }
      }
    }
    let moved = false;
    const touched = [];
    const gone = [];

    for (const item of [...ghStore.items.values()]) {
      const workspaces = [...(wanted.get(item.key)?.workspaces || [])].sort();
      const w = watch.get(item.key) || {};
      const roles = { workspaces, watch: ghWatchRoles(w), viewedUntil: item.roles.viewedUntil };

      if (JSON.stringify(roles) !== JSON.stringify(item.roles)) {
        item.roles = roles;
        moved = true;
        touched.push(item);
      }
      if (!isWanted(item, now)) {
        ghStoreForget(item);
        moved = true;
        gone.push(item.key);
        continue;
      }
      if (!item.detail && !item.dirty) {
        ghStoreMark(item, 'new');
      }
    }
    if (moved) {
      ghStoreListMoved(touched.filter((item) => !gone.includes(item.key)), gone);
    }
  }

  /** The poll's roles in an item as the store's line names them: only those that are on. */
  function ghWatchRoles(w) {
    return Object.fromEntries(Object.entries({
      assigned: !!w?.assignee, requested: !!w?.requested, reviewed: !!w?.reviewer, authored: !!w?.author,
    }).filter(([, on]) => on));
  }

  /**
   * PUT /github/wanted: dev-api's word on who wants what, taken whole and acted on at the next tick.
   * Entries that are not an `owner/name` and a number are dropped rather than refused, so one bad
   * workspace name does not cost every other its item.
   */
  function ghStoreAsked(body) {
    const items = (Array.isArray(body?.items) ? body.items : []).slice(0, GH_WANTED_MAX)
      .map((w) => ({
        repo: String(w?.repo || ''), number: Number(w?.number) || 0, kind: ['pr', 'issue'].includes(w?.kind) ? w.kind : '', workspace: String(w?.workspace || ''),
      }))
      .filter((w) => REPO_RE.test(w.repo) && w.number > 0 && w.workspace);
    const watch = (Array.isArray(body?.watch) ? body.watch : []).slice(0, GH_WANTED_MAX)
      .map((s) => ({
        repo: String(s?.repo || ''), number: Number(s?.number) || 0, kind: ['pr', 'issue'].includes(s?.kind) ? s.kind : '', roles: s?.roles && typeof s.roles === 'object' ? s.roles : {},
      }))
      .filter((s) => REPO_RE.test(s.repo) && s.number > 0);

    ghStore.wanted = { at: Date.now(), items, watch };
    // Acted on at the next tick rather than in this request: the tick is single-flight, and a pass
    // running beside it would let go of items the other is reading.
    ghStore.wantedAt = 0;

    return { items: items.length, watch: watch.length, held: ghStore.items.size };
  }

  /**
   * POST /github/mark: items something else has seen move - dev-api's events poll - read again. Only
   * those held: an item nobody wants is not taken on because a search mentioned it.
   */
  function ghStoreMarkAsked(body) {
    const why = /^[a-z-]{1,24}$/.test(String(body?.why || '')) ? body.why : 'asked';
    let marked = 0;

    for (const ref of (Array.isArray(body?.items) ? body.items : []).slice(0, GH_WANTED_MAX)) {
      const held = ghStore.items.get(itemKey(String(ref?.repo || ''), Number(ref?.number) || 0));

      if (held) {
        ghStoreMark(held, why, GH_MARK_PARTS[why] || PULL_PARTS);
        marked++;
      }
    }

    return { marked };
  }

  /**
   * The clock query for these items, with the fields step B4a added unless GitHub has refused them.
   * A refusal is GitHub's whole answer (a field it does not know fails the query, not the field), so
   * the query is asked again without them, and from then on for the life of this process, with the
   * reason in GET /github/status.
   */
  async function ghClockAsk(refs) {
    if (!ghStore.clockPlain) {
      try {
        return await graphqlPartial(clockQuery(refs), {}, CLOCK_ACCEPT);
      } catch (e) {
        if (!clockFieldsRefused(e?.message)) {
          throw e;
        }
        ghStore.clockPlain = String(e.message).slice(0, 300);
        console.error(`[external-services-api] github store: GitHub refused the clock's mergeability fields, so the clock reads without them: ${ ghStore.clockPlain }`);
      }
    }

    return graphqlPartial(clockQuery(refs, { merge: false }), {});
  }

  /** What an item is, when nothing has said: one clock read answers it. */
  async function ghStoreKindOf(item) {
    const answer = await ghClockAsk([item]);
    const clock = clockOf(answer.data?.c0?.issueOrPullRequest);

    if (!clock) {
      throw failure(404, `${ item.key } is not an issue or a pull request this token can see.`);
    }
    item.kind = clock.kind;
    item.clock = clock;
  }

  /**
   * A pull request's parts, each revalidated with its ETag: those `want` names, and whatever a meta
   * read that changed says moved with them (metaParts). An item with no meta held yet is read whole.
   * Answers whether the detail changed and which parts were asked for.
   *
   * Meta goes first, with the rest asked for alongside it, because what it says decides what else
   * is read; the checks come last, because which commit they are read for is meta's head.
   */
  async function readPullItem(item, want = PULL_PARTS) {
    const { repo, number } = item;
    const paths = pullPaths(repo, number);
    const parts = { ...item.parts };
    const missed = [];
    const asked = new Set(!parts.meta || isFullRead(want) ? PULL_PARTS : want);
    const readPart = async(name, apiPath, optional) => {
      const had = parts[name];
      // A part held in an older shape is read without its ETag: a 304 would keep the old shape.
      const held = had?.path === apiPath && partCurrent(name, had) ? had : null;
      // A list's pages after its first, each with its own ETag: a new comment moves the last page and not the first.
      const etags = held ? [held.etag, ...(held.more || [])] : [];
      const read = [];

      try {
        do {
          const at = read.length;
          const got = await ghConditional(at ? `${ apiPath }&page=${ at + 1 }` : apiPath, etags[at] ? { etag: etags[at] } : null);

          read.push(got.status === 304 ? { etag: etags[at], value: partPage(held.value, at) } : { etag: got.etag, value: PART_FROM[name](got.body), body: got.body });
        } while (partFull(read.at(-1).value) && read.length < PART_PAGES_MAX);
        if (read.length !== Math.max(etags.length, 1) || read.some((page) => 'body' in page)) {
          const more = read.slice(1).map((page) => page.etag);

          parts[name] = {
            path: apiPath, etag: read[0].etag, shape: partShape(name), value: partJoin(read.map((page) => page.value)), ...(more.length ? { more } : {}), ...(name === 'meta' ? { counts: metaCounts(read[0].body) } : {}),
          };
        }
      } catch (e) {
        // A part that would not read this time is kept as it was and read again soon. The pull
        // request itself is not optional: without it there is nothing to show.
        if (!optional) {
          throw e;
        }
        missed.push(['checkRuns', 'statuses'].includes(name) ? 'checks' : name);
      }
    };
    const others = ['files', 'comments', 'discussion', 'reviews', 'commits'];
    const before = parts.meta;

    await Promise.all([
      ...(asked.has('meta') ? [readPart('meta', paths.meta, false)] : []),
      ...others.filter((name) => asked.has(name)).map((name) => readPart(name, paths[name], true)),
    ]);
    // What meta says moved that nothing named: a push to a fork, a new base, a comment the feed has
    // not delivered yet. Read now, in the same read, so the change lands whole.
    if (parts.meta !== before) {
      const more = metaParts(before, parts.meta).filter((name) => !asked.has(name));

      more.forEach((name) => asked.add(name));
      await Promise.all(more.filter((name) => others.includes(name)).map((name) => readPart(name, paths[name], true)));
    }
    const sha = parts.meta?.value?.headSha;

    if (sha) {
      const checks = checkPaths(repo, sha);

      // A new head reads its checks whatever was asked: the ones held are another commit's.
      if (asked.has('checks') || parts.checkRuns?.path !== checks.checkRuns || parts.statuses?.path !== checks.statuses) {
        asked.add('checks');
        await Promise.all([readPart('checkRuns', checks.checkRuns, true), readPart('statuses', checks.statuses, true)]);
        item.checksAt = Date.now();
      }
    } else {
      delete parts.checkRuns;
      delete parts.statuses;
    }
    // The review threads, with the comments: a reply moves both, and a thread resolved or reopened
    // marks the comments (EVENT_PARTS) though their REST answer is the same. Only while the pull
    // request is open, since a closed one waits on nobody, and only through GraphQL, which has them.
    const open = ['OPEN', 'DRAFT'].includes(parts.meta?.value?.state || '');

    if (open && (asked.has('comments') || !parts.threads)) {
      const [owner, name] = repo.split('/');
      const threads = await graphql(GH_THREADS_QUERY, { owner, name, number: Number(number) }).then(threadsFrom).catch(() => null);

      // A read that failed keeps what was held, as a REST part that would not read does.
      if (threads) {
        parts.threads = { path: 'graphql:reviewThreads', value: threads };
      } else {
        missed.push('comments');
      }
    }
    item.parts = parts;

    // The comments of the token owner's own unsubmitted review, which only the review gives: read
    // with the reviews or the comments, and kept as they were by a read of neither.
    if (asked.has('reviews') || asked.has('comments') || !Array.isArray(item.pending)) {
      const reviews = (parts.reviews?.value || []).filter((r) => r.state === 'PENDING');

      await Promise.all(reviews.map((r) => ghConditional(`/repos/${ repo }/pulls/${ number }/reviews/${ r.id }/comments?per_page=100`, null))).then((got) => {
        item.pending = got.flatMap((one) => one.body || []);
      }, () => missed.push('reviews'));
    }

    return { changed: ghStoreTakePull(item), parts: partsUnion([...asked]), missed };
  }

  /**
   * A pull request's detail from its parts, with the writes made here that the parts do not show yet
   * put back on it (see withWrites): what a read takes, and what a write takes before any read.
   */
  function ghStoreTakePull(item, now = Date.now()) {
    const values = Object.fromEntries(Object.entries(item.parts || {}).map(([name, part]) => [name, part.value]));
    const { values: shown, held } = withWrites(values, ghHeld(item), now);

    ghKeepHeld(item, held);

    return takeDetail(item, 'pr', assemblePull(item.repo, shown, item.pending || []), now);
  }

  /** The same for an issue: its last read, and the writes it does not show yet. */
  function ghStoreTakeIssue(item, now = Date.now()) {
    const read = item.issueRead;
    const { held } = withWrites({ meta: read.meta, discussion: read.comments || [] }, ghHeld(item), now);

    ghKeepHeld(item, held);

    return takeDetail(item, 'issue', held.length ? applyToIssue(read, held.map((h) => h.op)) : read, now);
  }

  async function readIssueItem(item) {
    const [owner, name] = item.repo.split('/');
    const issue = (await graphqlPartial(ISSUE_QUERY, { owner, name, number: item.number })).data?.repository?.issue;

    if (!issue) {
      throw failure(404, `${ item.key } is not an issue this token can see.`);
    }

    item.issueRead = issueDetailFrom(item.repo, issue);

    return ghStoreTakeIssue(item);
  }

  /**
   * Read an item now: the parts its marks named, all of them when nothing did. One read at a time
   * per item: a second asker waits on the first. A mark that arrives while it reads is kept, so what
   * moved during the read is read again after it.
   */
  function ghStoreRead(item) {
    if (item.inflight) {
      return item.inflight;
    }
    const why = item.dirty || 'asked';
    const want = item.want || PULL_PARTS;

    item.dirty = '';
    item.want = null;
    item.inflight = (async() => {
      try {
        // The clock this read is known to show: the one it began under. What moved after it is
        // marked by the tick that saw it, and read after this.
        let clockAtRead = item.clock;

        if (!item.kind) {
          await ghStoreKindOf(item);
          clockAtRead = item.clock;
        }
        const done = item.kind === 'issue' ? { changed: await readIssueItem(item), parts: ['issue'] } : await readPullItem(item, want);

        ghStoreCountRead(why, done.parts);
        if (item.kind === 'issue' || isFullRead(done.parts)) {
          item.fullAt = Date.now();
        }
        item.readClock = clockAtRead || item.readClock || null;
        // Once more, and no more than once: a part this token may not read would never be read.
        if (done.missed?.length && why !== 'recheck') {
          item.recheckAt = Date.now() + GH_RECHECK_MS;
          item.recheckParts = partsUnion(item.recheckParts || [], done.missed);
        }
        if (done.changed) {
          ghStoreChanged(item, why, done.parts);
        } else {
          if (['clock', 'feed', 'refresh'].includes(why)) {
            // GitHub's REST answers can trail what its clock or feed already said; look once more,
            // at the same parts.
            item.recheckAt = Date.now() + GH_RECHECK_MS;
            item.recheckParts = partsUnion(item.recheckParts || [], item.kind === 'issue' ? PULL_PARTS : done.parts);
          }
          // Nothing to show, but the clock it shows moved: kept, so a restart does not read it again.
          if (item.detail && JSON.stringify(item.readClock) !== item.savedClock) {
            ghStoreSave(item);
          }
        }
      } catch (e) {
        const before = item.error;

        item.error = String(e?.message || e).slice(0, 300);
        item.retryAt = Date.now() + RETRY_MS;
        item.dirty = item.dirty || why;
        item.want = partsUnion(item.want || [], want);
        // A pull request's number that answers 404 may be an issue's: found out again next time.
        if (e?.status === 404 && !item.detail) {
          item.kind = '';
        }
        if (item.error !== before) {
          // The list's line and the item's own topic say what failed; its rev has not moved.
          ghStore.rev++;
          ghStreamSend({
            kind: 'item', item: itemSummary(item, Date.now()), why: 'error', moved: false,
          });
        }
        throw e;
      } finally {
        item.inflight = null;
      }

      return item;
    })();

    return item.inflight;
  }

  /** A read done, counted by what asked for it and by the parts it read, for GET /github/status. */
  function ghStoreCountRead(why, parts) {
    ghStore.reads++;
    ghStore.readsBy[why] = (ghStore.readsBy[why] || 0) + 1;
    for (const name of parts) {
      ghStore.partReads[name] = (ghStore.partReads[name] || 0) + 1;
    }
  }

  /** The reads that are due, a few at a time, the ones a person is waiting on first. */
  function ghStoreDrain() {
    const now = Date.now();

    // With no requests left the marks wait for the tick after the limit resets, and nothing is asked to be refused.
    if (!ghStore.running || now < ghStore.holdUntil.rest) {
      return;
    }
    // What a person just did comes first: their write confirmed, or what a page asked to be read now.
    const rank = (item) => (['refresh', 'write', 'confirm'].includes(item.dirty) ? 0 : item.roles.workspaces.length ? 1 : 2);
    const due = [...ghStore.items.values()]
      .filter((item) => item.dirty && !item.inflight && (item.retryAt || 0) <= now)
      .sort((a, b) => rank(a) - rank(b));

    while (ghStore.draining < READ_CONCURRENCY && due.length) {
      const item = due.shift();

      ghStore.draining++;
      ghStoreRead(item).catch(() => {}).finally(() => {
        ghStore.draining--;
        setImmediate(ghStoreDrain);
      });
    }
  }

  /**
   * An item moved: kept, and told to the change stream, from which dev-api pushes it to whoever
   * watches it and derives its workspaces' stages again now.
   */
  function ghStoreChanged(item, why, parts = []) {
    ghStore.rev++;
    ghStore.changes++;
    ghStore.log.unshift({
      key: item.key, rev: item.rev, why, parts, at: new Date().toISOString(),
    });
    ghStore.log.length = Math.min(ghStore.log.length, 30);
    ghStoreSave(item);
    ghStreamSend({
      kind: 'item', item: itemSummary(item, Date.now()), why, moved: true,
    });
  }

  /** Every held item's clock, in one query a batch; an item whose clock moved has what moved read. */
  async function ghStoreClockTick() {
    const now = Date.now();

    if (now < Math.max(ghStore.clock.nextAt, ghStore.holdUntil.graphql)) {
      return;
    }
    const short = ghStore.headerRate?.remaining < 500;

    ghStore.clock.nextAt = now + (short ? GH_CLOCK_SLOW_MS : CLOCK_POLL_MS);
    const held = [...ghStore.items.values()].filter((item) => isWanted(item, now));

    try {
      for (let i = 0; i < held.length; i += CLOCK_BATCH) {
        const batch = held.slice(i, i + CLOCK_BATCH);
        const data = (await ghClockAsk(batch)).data || {};

        if (data.rateLimit) {
          ghStore.graphRate = data.rateLimit;
        }
        batch.forEach((item, at) => {
          const clock = clockOf(data[`c${ at }`]?.issueOrPullRequest);

          if (!clock) {
            return;
          }
          if (!item.kind) {
            item.kind = clock.kind;
          }
          const parts = clockParts(item.clock, clock);

          // An item's first clock moves nothing: it is read whole because nothing says what it
          // showed before, not because GitHub said something moved, so no recheck follows it.
          if (parts.length) {
            ghStoreMark(item, item.clock ? 'clock' : 'clock-first', parts);
          }
          item.clock = clock;
        });
      }
      ghStore.clock = {
        ...ghStore.clock, at: now, error: '', items: held.length,
      };
    } catch (e) {
      ghStore.clock.error = String(e?.message || e).slice(0, 300);
    }
  }

  /**
   * Each held repository's event feed. A minute apart at most (GitHub may ask for longer), with its
   * ETag, so a repository where nothing happened costs nothing. What it names that is held is read.
   */
  async function ghStoreFeedTick(me) {
    const now = Date.now();
    const byRepo = new Map();

    for (const item of ghStore.items.values()) {
      if (isWanted(item, now)) {
        byRepo.set(item.repo, [...(byRepo.get(item.repo) || []), item]);
      }
    }
    for (const repo of [...ghStore.feeds.keys()]) {
      if (!byRepo.has(repo)) {
        ghStore.feeds.delete(repo);
      }
    }
    for (const [repo, items] of byRepo) {
      const feed = ghStore.feeds.get(repo) || {
        etag: '', newest: '', nextAt: 0, at: 0, error: '', moved: 0,
      };

      ghStore.feeds.set(repo, feed);
      if (now < Math.max(feed.nextAt, ghStore.holdUntil.rest)) {
        continue;
      }
      feed.nextAt = now + FEED_POLL_MS;
      try {
        const got = await ghConditional(`/repos/${ repo }/events?per_page=100`, feed.etag ? { etag: feed.etag } : null);

        feed.at = now;
        feed.error = '';
        if (got.status === 304) {
          continue;
        }
        feed.etag = got.etag;
        if (got.poll) {
          feed.nextAt = now + Math.max(FEED_POLL_MS, got.poll * 1000);
        }
        const moves = feedMoves(Array.isArray(got.body) ? got.body : [], { after: feed.newest, me });

        feed.newest = moves.newest;
        for (const item of items) {
          const meta = item.detail?.meta || {};
          const pushed = item.kind === 'pr' && meta.headRef && moves.branches.has(meta.headRef) && (!meta.headRepo || meta.headRepo === repo);

          const named = moves.numbers.get(item.number);

          if (named || pushed) {
            feed.moved++;
            ghStoreMark(item, 'feed', partsUnion(named?.parts || [], pushed ? PUSH_PARTS : []));
          }
        }
        // A review asked of the person, or something assigned to them: dev-api's events poll,
        // which finds their work, looks now rather than in up to three minutes. Only from a feed
        // that was read before step B4c (a repository with a workspace's or a page's item): one
        // read for the watch set alone would wake the poll more often, and B4c is a shadow, which
        // must change neither when the poll looks nor, so, what it records.
        if (moves.concerns && items.some((item) => item.roles.workspaces.length || item.roles.viewedUntil > now)) {
          ghStreamSend({ kind: 'concerns', repo });
        }
      } catch (e) {
        feed.error = String(e?.message || e).slice(0, 300);
        feed.nextAt = now + FEED_POLL_MS * 3;
      }
    }
  }

  const ghStoreTick = ghSingleFlight(async() => {
    if (!ghStore.running) {
      return;
    }
    ghStoreLoad();
    const now = Date.now();

    if (now - ghStore.wantedAt > GH_WANTED_MS) {
      ghStore.wantedAt = now;
      await ghStoreWanted();
    }
    // Each open item whole, an hour after it was last read whole; a closed or merged one never.
    // Per item rather than all at once, so the reads spread over the hour as the items' own did.
    for (const item of ghStore.items.values()) {
      if (item.detail && !item.dirty && isWanted(item, now) && itemOpen(item) && now - (item.fullAt || 0) > REVALIDATE_MS) {
        ghStore.revalidateAt = now;
        ghStore.revalidated++;
        ghStoreMark(item, 'revalidate');
      }
    }
    for (const item of ghStore.items.values()) {
      if (item.recheckAt && item.recheckAt <= now) {
        const parts = item.recheckParts || PULL_PARTS;

        item.recheckAt = 0;
        item.recheckParts = null;
        ghStoreMark(item, 'recheck', parts);
      }
    }
    const me = await githubViewer().catch(() => '');

    await Promise.all([ghStoreClockTick(), ghStoreFeedTick(me)]);
    ghStoreDrain();
  });

  /**
   * An item for a page: what is held, else read now. Being asked keeps it held for a while, and the
   * loops keep it current for as long as it is. A process not running the loops reads through when
   * what it holds is more than half a minute old, since nothing else will.
   */
  async function ghStoreDetail(repo, number, kind = '') {
    const item = ghStoreItem(repo, number);
    const now = Date.now();
    const listed = isWanted(item, now);

    item.roles.viewedUntil = now + VIEWED_KEEP_MS;
    if (!item.kind && kind) {
      item.kind = kind;
    }
    if (!listed) {
      ghStoreListMoved();
    }
    if (item.detail && (ghStore.running || now - item.readAt < 30_000)) {
      return item;
    }
    await ghStoreRead(item);

    return item;
  }

  /**
   * GET /github/ci/{o}/{r}/{n}: a pull request's failing checks, from the store since step B4a. It
   * read the pull request and both check resources on every call before - three REST calls for each
   * red check a view draws and each look an agent's ci-triage takes - for
   * runs the store already held without their ids.
   *
   * A pull request nothing holds is read whole and held from then on, like a page's read of it, so a
   * second look is free. Two cases read the checks first: checks held in their shape from before B4a
   * (no ids), once; and checks still running, at most every GH_CI_FRESH_MS, because a run that fails
   * after another already has moves no rollup and the clock would not see it.
   */
  async function ghStoreCi(repo, num) {
    const item = await ghStoreDetail(repo, num, 'pr');

    if (item.kind !== 'pr') {
      throw failure(404, `${ item.key } is an issue, not a pull request: it has no checks.`);
    }
    const held = () => item.parts || {};
    const old = () => !['checkRuns', 'statuses'].every((name) => partCurrent(name, held()[name]));
    const running = (ciFromRest(held().checkRuns?.value, held().statuses?.value)?.pending || 0) > 0;

    if (held().meta?.value?.headSha && (old() || (running && Date.now() - (item.checksAt || 0) > GH_CI_FRESH_MS))) {
      // A read under way may not be of the checks; this one is, and begins after it.
      if (item.inflight) {
        await item.inflight.catch(() => {});
      }
      item.dirty = item.dirty || 'ci';
      item.want = partsUnion(item.want || [], ['checks']);
      await ghStoreRead(item).catch(() => {});
      // Checks still running and held are an answer; checks without their ids are not.
      if (old()) {
        throw failure(502, `The checks of ${ item.key } could not be read: ${ item.error || 'GitHub did not answer' }`);
      }
    }
    const answer = ciFromParts(num, held());

    if (!answer.sha) {
      throw new Error('No head sha on the PR');
    }

    return answer;
  }

  // ── Writes, made here and put on the store at once ────────────────────────────────────────────
  //
  // A page's change to GitHub - a review, a reply, a comment edited or removed, a merge, reviewers,
  // a pull request marked ready - is made by dev-api (POST /github/write), so its answer goes into
  // the store before any read could: the item's revision moves and every page watching it is pushed
  // the change in the same second, its workspace's stage with it. GitHub's reads trail its writes
  // by seconds, so the write is held over the reads that follow until they show it (withWrites in
  // github-store.mjs), and the item is read again at CONFIRM_MS to take what GitHub settled on.

  /** Writes made here and held over reads that do not show them yet: item key -> [{ op, at }]. */
  const ghHeldWrites = new Map();

  function ghHeld(item) {
    return ghHeldWrites.get(item.key) || [];
  }

  function ghKeepHeld(item, held) {
    if (held.length) {
      ghHeldWrites.set(item.key, held);
    } else {
      ghHeldWrites.delete(item.key);
    }
  }

  /** One write to GitHub's REST API, with GitHub's own status on a refusal so a page can tell one from another. */
  async function ghRestWrite(method, apiPath, body) {
    const response = await ghFetch(apiPath, { method, body: body || null });
    const text = await response.text();

    if (!response.ok) {
      throw failure(response.status >= 400 && response.status < 500 ? response.status : 502, `GitHub ${ method } ${ apiPath } answered ${ response.status }: ${ text.slice(0, 300) }`);
    }

    return text ? JSON.parse(text) : null;
  }

  /**
   * Put a write's effect on its item now: what it fetches to finish (a review's inline comments, read
   * fresh by their review's id), the edits held, the detail taken and pushed, and confirming reads
   * scheduled. An item never read here is read first, and the write goes over that. The confirming
   * reads are of the parts the write touched (writeParts), since step B4a.
   */
  async function ghWriteApply(effect, what, apiPath = '') {
    if (!effect.item) {
      return null;
    }
    const item = ghStoreItem(effect.item.repo, effect.item.number);
    let ops = effect.ops;

    item.roles.viewedUntil = Math.max(item.roles.viewedUntil, Date.now() + VIEWED_KEEP_MS);
    for (const f of effect.fetch) {
      const got = await ghRest('GET', f.path).catch(() => null);

      if (Array.isArray(got) && got.length) {
        const review = /\/reviews\/(\d+)\/comments/.exec(f.path)?.[1];

        ops = ops.filter((op) => !(review && String(op.add?.id || '').startsWith(`posted-${ review }-`)));
        ops.push(...got.map((c) => ({ part: f.part, add: reviewCommentFrom(c, false) })));
      }
    }
    // A read under way began before the write; what it brings back must not be the last word.
    if (item.inflight) {
      await item.inflight.catch(() => {});
    }
    if (!item.kind || (item.kind === 'pr' && !item.parts?.meta) || (item.kind === 'issue' && !item.issueRead)) {
      item.dirty = 'write';
      item.want = PULL_PARTS;
      await ghStoreRead(item).catch(() => {});
    }
    const now = Date.now();

    ghKeepHeld(item, [...ghHeld(item), ...opsFor(item.kind || 'pr', ops).map((op) => ({ op, at: now }))]);
    const changed = item.kind === 'issue' && item.issueRead ? ghStoreTakeIssue(item, now) : (item.parts ? ghStoreTakePull(item, now) : false);

    if (changed) {
      ghStoreChanged(item, 'write');
    }
    console.log(`[external-services-api] github: ${ what } -> ${ item.key }${ changed ? ` rev ${ item.rev }` : ' (nothing to show until GitHub reads say so)' }`);
    const confirm = writeParts(apiPath, effect.ops);

    for (const ms of CONFIRM_MS) {
      setTimeout(() => ghStoreMark(item, 'confirm', confirm), ms).unref?.();
    }

    return { key: item.key, rev: item.rev, changed };
  }

  /**
   * Move an issue's board Status forward to the first of `wanted` its board offers (ghIssueStatusMove),
   * as the caller: the page's own GraphQL before step B4b, made here so the page needs no token.
   * Answers the status it ends up with, or null for an issue on no board that offers any of them.
   * Nothing of the store moves: a board's Status is not part of an issue as the store holds it.
   */
  async function ghSetIssueStatus(asked, wanted) {
    const [owner, name] = asked.repo.split('/');

    const said = (e) => (e.status === 503 ? e : failure(502, `GitHub would not ${ e.what } the board status of ${ asked.repo }#${ asked.number }: ${ String(e?.message || e).slice(0, 300) }`));
    const items = await graphql(GH_ISSUE_STATUS_QUERY, { owner, name, number: asked.number })
      .then((data) => data?.repository?.issue?.projectItems?.nodes || [])
      .catch((e) => {
        throw said(Object.assign(e, { what: 'read' }));
      });
    const move = ghIssueStatusMove(items, wanted);

    if (move?.write) {
      await graphql(GH_SET_ISSUE_STATUS, move.write).catch((e) => {
        throw said(Object.assign(e, { what: 'set' }));
      });
      console.log(`[external-services-api] github: board status -> ${ asked.repo }#${ asked.number } ${ move.status.name }`);
    }

    return move ? move.status : null;
  }

  /**
   * POST /github/write: a page's change to GitHub, made here. `{method, path, body, item?}` for a REST
   * write on the allowed list (GITHUB_WRITES), where `item` {repo, number} names the pull request or
   * issue when the path does not; `{action: 'mark-ready', item}`; or, since step B4b,
   * `{action: 'set-issue-status', item, wanted?}`, the one GraphQL mutation a page makes. Answers
   * `{answer, item}`: GitHub's own answer (the board status, for the last), and the store item's
   * revision after the write went on it (null for a board status, which the store does not hold).
   */
  async function ghWrite(body) {
    const asked = body?.item && REPO_RE.test(String(body.item.repo || '')) && Number(body.item.number) > 0
      ? { repo: String(body.item.repo), number: Number(body.item.number) }
      : null;

    if (body?.action === 'set-issue-status') {
      if (!asked) {
        throw failure(400, 'Say which issue: {"action": "set-issue-status", "item": {"repo": "owner/name", "number": 1}, "wanted": ["working", "in progress"]}.');
      }
      const wanted = Array.isArray(body.wanted) && body.wanted.length
        ? body.wanted.map((w) => String(w).slice(0, 100)).slice(0, 10)
        : GH_ISSUE_STATUS_WANTED;

      return { answer: await ghSetIssueStatus(asked, wanted), item: null };
    }

    if (body?.action === 'mark-ready') {
      if (!asked) {
        throw failure(400, 'Say which pull request: {"action": "mark-ready", "item": {"repo": "owner/name", "number": 1}}.');
      }
      const [owner, name] = asked.repo.split('/');
      const pr = (await graphql('query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { id isDraft } } }', { owner, name, number: asked.number }))?.repository?.pullRequest;

      if (!pr?.id) {
        throw failure(404, `PR #${ asked.number } was not found in ${ asked.repo }.`);
      }
      if (pr.isDraft) {
        await graphql('mutation MarkReady($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } } }', { id: pr.id });
      }

      return { answer: { isDraft: false }, item: await ghWriteApply({ item: asked, ops: [{ part: 'meta', merge: { draft: false, state: 'OPEN' } }], fetch: [] }, 'mark ready', '') };
    }
    const method = String(body?.method || '').toUpperCase();
    const apiPath = String(body?.path || '');

    if (!writeAllowed(method, apiPath)) {
      throw failure(403, `dev-api does not make that change on GitHub: ${ method } ${ apiPath.slice(0, 120) }.`);
    }
    const answer = await ghRestWrite(method, apiPath, body?.body);

    return { answer, item: await ghWriteApply(writeEffect(method, apiPath, body?.body, answer, asked), `${ method } ${ apiPath }`, apiPath) };
  }

  /** Read these again now and wait for it: a page has just changed them on GitHub. */
  async function ghStoreRefresh(refs) {
    return Promise.all(refs.map(async({ repo, number }) => {
      const item = ghStoreItem(repo, number);
      const before = item.rev;

      item.roles.viewedUntil = Math.max(item.roles.viewedUntil, Date.now() + VIEWED_KEEP_MS);
      // A read already under way began before the change; this one has to begin after it.
      if (item.inflight) {
        await item.inflight.catch(() => {});
      }
      item.dirty = 'refresh';
      item.want = PULL_PARTS;
      item.retryAt = 0;
      await ghStoreRead(item).catch(() => {});

      return {
        key: item.key, rev: item.rev, changed: item.rev !== before, error: item.error || '',
      };
    }));
  }

  /** GET /github/items: one line per held item. */
  function ghStoreList() {
    ghStoreLoad();
    const now = Date.now();

    return {
      rev:   ghStore.rev,
      items: [...ghStore.items.values()]
        .filter((item) => isWanted(item, now))
        .sort((a, b) => a.key.localeCompare(b.key))
        .map((item) => itemSummary(item, now)),
    };
  }

  /**
   * GET /github/items/{owner}/{name}/{num}?peek=1 (step B4c): what is held, as it is held, for
   * dev-api's events shadow, which reads an item each time the stream says it moved. Unlike a page's
   * read it neither reads GitHub nor keeps the item held longer, so the shadow changes nothing about
   * what the store holds; it leaves out the files' patches and the comments' hunks, which no event
   * reads and which are most of a pull request. A 404 when nothing is held.
   */
  function ghStorePeek(repo, number) {
    ghStoreLoad();
    const item = ghStore.items.get(itemKey(repo, number));

    if (!item?.detail || !isWanted(item, Date.now())) {
      throw failure(404, `${ itemKey(repo, number) } is not held.`);
    }
    const answer = ghStoreAnswer(item);

    if (item.kind !== 'pr') {
      return answer;
    }
    const d = item.detail;

    return {
      ...answer,
      detail: {
        ...d, files: [], reviewComments: (d.reviewComments || []).map((c) => ({ ...c, diffHunk: '' })),
      },
    };
  }

  /** GET /github/items/{owner}/{name}/{num}: the whole of one item. */
  function ghStoreAnswer(item) {
    return {
      key:       item.key,
      repo:      item.repo,
      number:    item.number,
      kind:      item.kind,
      rev:       item.rev,
      gen:       itemGen(item),
      checkedAt: item.readAt ? new Date(item.readAt).toISOString() : null,
      changedAt: item.changedAt ? new Date(item.changedAt).toISOString() : null,
      error:     item.error || '',
      detail:    item.detail,
    };
  }

  /**
   * GET /github/status: what the loops are doing, for a person wondering why something is stale.
   * Since step B4a it also says what each read was for and which parts were read (`readsBy`,
   * `partReads`, and `parts` on each `recent` change and `waiting` item), whether the clock reads
   * mergeability (`clock.fields`), and how many items are open and so revalidated (`revalidate`).
   */
  function ghStoreStatus() {
    ghStoreLoad();
    const now = Date.now();
    const iso = (ms) => (ms ? new Date(ms).toISOString() : null);
    const held = [...ghStore.items.values()].filter((item) => isWanted(item, now));

    return {
      running:  !!ghStore.running,
      rev:      ghStore.rev,
      items:    held.length,
      reading:  [...ghStore.items.values()].filter((item) => item.inflight).map((item) => item.key),
      waiting:  [...ghStore.items.values()].filter((item) => item.dirty).map((item) => ({
        key: item.key, why: item.dirty, parts: item.want || PULL_PARTS, retryAt: iso(item.retryAt),
      })),
      failing:   [...ghStore.items.values()].filter((item) => item.error).map((item) => ({ key: item.key, error: item.error })),
      reads:     ghStore.reads,
      readsBy:   ghStore.readsBy,
      partReads: ghStore.partReads,
      changes:   ghStore.changes,
      clock:     {
        every: CLOCK_POLL_MS, at: iso(ghStore.clock.at), next: iso(ghStore.clock.nextAt), error: ghStore.clock.error, items: ghStore.clock.items, fields: ghStore.clockPlain ? 'plain' : 'mergeability', plainBecause: ghStore.clockPlain || '',
      },
      feeds: Object.fromEntries([...ghStore.feeds.entries()].map(([repo, f]) => [repo, {
        at: iso(f.at), next: iso(f.nextAt), error: f.error, newest: f.newest, moved: f.moved,
      }])),
      revalidated: iso(ghStore.revalidateAt),
      revalidate:  {
        every: REVALIDATE_MS, open: held.filter((item) => item.detail && itemOpen(item)).length, closed: held.filter((item) => item.detail && !itemOpen(item)).length, marked: ghStore.revalidated,
      },
      rate:        {
        rest: ghStore.restRate, graphql: ghStore.graphRate || ghStore.headerRate || null, heldUntil: iso(Math.max(...Object.values(ghStore.holdUntil).filter((at) => at > now), 0)),
      },
      recent:      ghStore.log,
      // What dev-api last said is wanted, and when: a store holding nothing new is one nobody told.
      wanted:      ghStore.wanted ? { at: iso(ghStore.wanted.at), items: ghStore.wanted.items.length, watch: ghStore.wanted.watch.length } : null,
    };
  }

  // ── The narrow calls dev-api makes ────────────────────────────────────────────────────────
  //
  // What dev-api still composes itself, because the other half of the answer is on its own disk or
  // in its own loops: a pull request's review threads beside its review files, the events poll's
  // searches, the skills repository it lays workspaces out from, a strata backup, a file at a ref.
  // Each is one GitHub call made here with the caller's token, answered as GitHub answered it, so
  // dev-api keeps the error handling it had and the token stays here.

  /**
   * POST /github/rest: one REST call, `{method, path, body?, accept?, timeoutMs?}`. Answers
   * `{status, etag, poll, body}` whatever GitHub's status was - the caller decides what a 404 means,
   * as it did when it made the call itself.
   */
  async function ghRestAnswer(asked) {
    const method = String(asked?.method || 'GET').toUpperCase();
    const apiPath = ghApiPath(asked?.path);

    if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      throw failure(400, `${ method } is not a method this passes to GitHub.`);
    }
    const response = await ghFetch(apiPath, {
      method,
      body:      asked?.body ?? null,
      accept:    /^application\/(vnd\.github[\w.+-]*|json)$/.test(String(asked?.accept || '')) ? asked.accept : undefined,
      timeoutMs: Math.min(Number(asked?.timeoutMs) || 60_000, GH_CALL_MAX_MS),
    });
    const text = await response.text();
    let parsed = text;

    try {
      parsed = text ? JSON.parse(text) : null;
    } catch { /* left as text */ }

    return {
      status: response.status, etag: response.headers.get('etag') || '', poll: Number(response.headers.get('x-poll-interval')) || 0, body: parsed,
    };
  }

  /**
   * POST /github/graphql: one query, `{query, variables}`, answered `{status, body, rate}` - GitHub's
   * whole body, errors and partial data both, since the events poll reads a reply that is partly an
   * error, and the rate the headers gave, which the poll paces itself by.
   */
  async function ghGraphqlAnswer(asked) {
    const query = String(asked?.query || '');

    if (!query || query.length > 200_000) {
      throw failure(400, 'A GraphQL query is wanted.');
    }
    const response = await ghFetch('/graphql', { method: 'POST', body: { query, variables: asked?.variables || {} } });

    return { status: response.status, body: await response.json().catch(() => ({})), rate: rateOf(response) };
  }

  /**
   * GET /github/raw: one GET whose body is not JSON - a commit's sha as text, a tarball, a file at a
   * ref - with `accept` passed on. Answers GitHub's Response for the server to stream; redirects are
   * followed, as fetch follows them.
   */
  async function ghRaw(asked) {
    return ghFetch(ghApiPath(asked?.path), {
      accept:    /^application\/(vnd\.github[\w.+-]*|json|octet-stream)$/.test(String(asked?.accept || '')) ? asked.accept : undefined,
      timeoutMs: GH_CALL_MAX_MS,
    });
  }

  // ── Running ───────────────────────────────────────────────────────────────────────────────

  const ghTimers = [];

  /** The loops: the store's tick, first a few seconds after start, then every GH_STORE_TICK_MS. */
  function start() {
    ghStore.running = true;
    ghTimers.push(setTimeout(() => ghStoreTick().catch(() => {}), 5_000));
    ghTimers.push(setInterval(() => ghStoreTick().catch((e) => console.error('[external-services-api] github store tick failed:', e.message || e)), GH_STORE_TICK_MS));
  }

  function stop() {
    ghStore.running = false;
    ghTimers.splice(0).forEach((timer) => clearTimeout(timer));
    ghStreamSubs.forEach((ended) => ended());
  }

  return {
    state:      ghStore,
    start,
    stop,
    tick:       ghStoreTick,
    tokens:     ghTokens.values,
    // The token itself, for the one route that hands it out: a workspace's credential helper (step
    // B3, credential-service.mjs), with the workspace's owner named. Held in the same cache as every
    // other call's, so `tokens` above has it and no other answer can carry it.
    token:      ghTokens.token,
    list:       ghStoreList,
    detail:     async(repo, number, kind) => ghStoreAnswer(await ghStoreDetail(repo, number, kind)),
    peek:       ghStorePeek,
    status:     ghStoreStatus,
    write:      ghWrite,
    refresh:    ghStoreRefresh,
    wanted:     ghStoreAsked,
    mark:       ghStoreMarkAsked,
    stream:     ghStreamOpen,
    viewer:     githubViewer,
    rest:       ghRestAnswer,
    graphql:    ghGraphqlAnswer,
    raw:        ghRaw,
    ci:         ghStoreCi,
    ciDetail:   ciFailureDetail,
    ciLog:      ciFailureLog,
    dependabot: fetchDependabot,
    dependabotContext: dependabotReviewContext,
  };
}
