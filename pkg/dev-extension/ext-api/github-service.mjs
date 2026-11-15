// external-services-api's GitHub: the token, the client, the store, and what is read with them.
//
// Step B1 of the data-model refactor (docs/data-model/refactor-plan.md) moved all of this out of
// dev-api, which since then reaches GitHub only through this service: the GitHub store with its
// feeds, clock, ETags, revalidation and detail reads (github-store.mjs beside this says what keeps
// it current); the writes a page makes, put on the store at once; CI and Dependabot, which are
// GitHub and nothing else; and the token, read from the per-person secret stores with the same
// per-caller rule dev-api had (../secret-stores.mjs). dev-api's own reads that mix GitHub with what
// is on its disk - a pull request's detail beside its review files, the events poll, the skills
// tarball - go through the narrow calls at the end of the client: one REST call, one GraphQL query,
// one raw body. None of them, and nothing else here, ever answers with a token.
//
// A factory rather than a module of loose functions so the tests can run it whole against a fake
// GitHub: everything it touches outside itself - fetch, the secret stores, the disk, whose request
// this is - is handed in. Inlined into server.mjs by scripts/gen-ext-api.mjs, so its top-level names
// are the server's and a Node module cannot be imported here; `fs` and `path` come in the same way.
// Jira and Confluence, which step B2 moved here, are their own factories beside this one
// (jira-service.mjs, confluence-service.mjs) and borrow its `failure`.
import {
  REPO_RE, itemKey, parseItemKey, itemFileName, newItem, takeDetail, isWanted, pullPaths, checkPaths, PART_FROM, assemblePull, latestRuns, ciFromRest,
  reviewCommentFrom, writeAllowed, writeEffect, withWrites, applyToIssue, opsFor, CONFIRM_MS,
  ISSUE_QUERY, issueDetailFrom, itemSummary, itemGen, clockQuery, clockOf, clockMoved, feedMoves,
  CLOCK_POLL_MS, FEED_POLL_MS, REVALIDATE_MS, VIEWED_KEEP_MS, READ_CONCURRENCY, RETRY_MS, CLOCK_BATCH,
} from './github-store.mjs';
import { secretFromList } from '../secret-stores.mjs';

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
/** Entries one PUT /github/wanted or POST /github/mark may carry: past any real set of workspaces. */
const GH_WANTED_MAX = 5_000;

export function failure(status, message) {
  const error = new Error(message);

  error.status = status;

  return error;
}

/**
 * A path on api.github.com, or a 400. Only ever a path: it is appended to the one origin this
 * service talks to, and a `//host` or anything URL-shaped is refused rather than resolved.
 */
export function ghApiPath(asked) {
  const p = String(asked || '');

  if (!/^\/[^/\\]/.test(p) || /\s/.test(p) || p.length > 2000 || new URL(`https://api.github.com${ p }`).host !== 'api.github.com') {
    throw failure(400, 'A GitHub API path, starting with one /, is wanted.');
  }

  return p;
}

/**
 * @param {object} deps
 * @param {Function} deps.fetch the outbound fetch, counted by the server
 * @param {() => Promise<{items: object[]}>} deps.secrets the secret stores, one held LIST
 * @param {string} [deps.envOwner] this process's own DEV_SECRET_OWNER, which outranks dev-api's
 * @param {() => {owner?: string, secretOwner?: string}} deps.asking whose request is being served
 * @param {object} deps.fs node:fs
 * @param {object} deps.path node:path
 * @param {string} deps.dir where the store's items are kept on disk
 */
export function githubService({
  fetch, secrets, envOwner = '', asking = () => ({}), fs, path, dir,
}) {
  // ── The token ─────────────────────────────────────────────────────────────────────────────

  /** One entry per caller and standing owner: '' is the calls nobody can place. */
  const ghTokens = new Map();

  /**
   * Whose store answers a call nobody can place: this process's own DEV_SECRET_OWNER, else the one
   * dev-api last named. dev-api is where an owner sets it (the stores' refusal says so), and it
   * sends it on every call, so the loops here use what it last said.
   */
  function ghStandingOwner() {
    return String(envOwner || asking().secretOwner || ghStore.secretOwner || '').trim();
  }

  /**
   * The GitHub token, cached for a minute, per caller.
   *
   * Per caller because there is more than one answer: an agent calling from its own workspace gets
   * the token of whoever made that workspace, which dev-api works out from where the call came from
   * and names (`x-dev-owner`). A single cache would hand the first caller's token to the second,
   * which is the one failure here that is worse than refusing - it would act on GitHub as the
   * wrong person. `asked` '' is the store's own reads, which are nobody's in particular.
   */
  async function githubToken(asked) {
    const caller = asked ?? String(asking().owner || '');
    const standing = ghStandingOwner();
    const key = `${ caller }\u0000${ standing }`;
    const held = ghTokens.get(key);

    if (held && Date.now() - held.at < 60_000 && held.token) {
      return held.token;
    }

    const token = secretFromList((await secrets()).items, 'GH_TOKEN', caller, standing);

    ghTokens.set(key, { at: Date.now(), token });

    return token;
  }

  /** Every token held now: what the HTTP layer makes sure no answer carries. */
  function ghTokenValues() {
    return [...ghTokens.values()].map((held) => held.token).filter((token) => token && token.length >= 8);
  }

  /** Whose token this is - so a page can tell the person's own threads from everyone else's. Per owner. */
  const ghViewers = new Map();

  async function githubViewer() {
    const key = `${ String(asking().owner || '') }\u0000${ ghStandingOwner() }`;
    const held = ghViewers.get(key);

    if (held && Date.now() - held.at < 10 * 60_000 && held.login) {
      return held.login;
    }
    let login = '';

    try {
      login = (await ghRest('GET', '/user'))?.login || '';
    } catch { /* no token, or GitHub would not say: '' as before */ }
    ghViewers.set(key, { at: Date.now(), login });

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

  const ghStreamSubs = new Set();

  function ghStreamSend(frame) {
    const out = {
      version: GH_SERVICE_VERSION, gen: ghStore.gen, rev: ghStore.rev, at: new Date().toISOString(), ...frame,
    };

    for (const send of ghStreamSubs) {
      try {
        send(out);
      } catch { /* a subscriber that has gone is taken off by its own close */ }
    }
  }

  /** Follow the stream: `send` hears the full frame now and every frame after; the answer stops it. */
  function ghStreamOpen(send) {
    ghStoreLoad();
    send({
      version: GH_SERVICE_VERSION, gen: ghStore.gen, at: new Date().toISOString(), kind: 'full', ...ghStoreList(),
    });
    ghStreamSubs.add(send);

    return () => ghStreamSubs.delete(send);
  }

  // ── The client ────────────────────────────────────────────────────────────────────────────

  async function ghRest(method, apiPath, body) {
    const token = await githubToken();

    if (!token) {
      throw failure(503, 'No GitHub token is set. Add one in the Dev extension\'s Settings.');
    }

    const response = await fetch(`https://api.github.com${ apiPath }`, {
      method,
      // A GitHub call that never answers must not hold whatever is waiting on it for good.
      signal:  AbortSignal.timeout(60_000),
      headers: {
        authorization: `Bearer ${ token }`,
        accept:        'application/vnd.github+json',
        'user-agent':  'dev-extension',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();

    if (!response.ok) {
      throw failure(502, `GitHub ${ method } ${ apiPath } -> ${ response.status }: ${ text.slice(0, 400) }`);
    }

    return text ? JSON.parse(text) : null;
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
    const token = await githubToken('');

    if (!token) {
      throw failure(503, 'No GitHub token is set. Add one in the Dev extension\'s Settings.');
    }
    const response = await fetch(`https://api.github.com${ apiPath }`, {
      signal:  AbortSignal.timeout(60_000),
      headers: {
        authorization: `Bearer ${ token }`,
        accept:        'application/vnd.github+json',
        'user-agent':  'dev-extension',
        ...(held?.etag ? { 'if-none-match': held.etag } : {}),
      },
    });

    noteRestRate(response);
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

  /** What the REST rate limit says, kept for GET /github/status: the store's reads come out of it. */
  function noteRestRate(response) {
    const remaining = Number(response.headers.get('x-ratelimit-remaining'));
    const reset = Number(response.headers.get('x-ratelimit-reset'));

    if (Number.isFinite(remaining) && reset && response.headers.get('x-ratelimit-resource') !== 'graphql') {
      ghStore.restRate = { remaining, resetAt: new Date(reset * 1000).toISOString() };
    }
  }

  async function graphql(query, variables) {
    const token = await githubToken();
    const response = await fetch('https://api.github.com/graphql', {
      method:  'POST',
      headers: { authorization: `Bearer ${ token }`, 'content-type': 'application/json', 'user-agent': 'dev-extension' },
      body:    JSON.stringify({ query, variables }),
      signal:  AbortSignal.timeout(60_000),
    });
    const body = await response.json();

    if (body.errors?.length) {
      throw new Error(body.errors.map((e) => e.message).join('; '));
    }

    return body.data;
  }

  /** A reply that can be partly an error - an id that resolves to nothing - and still be the rest. */
  async function graphqlPartial(query, variables) {
    const token = await githubToken('');

    if (!token) {
      throw new Error('No GitHub token is set. Add one in the Dev extension\'s Settings.');
    }
    const response = await fetch('https://api.github.com/graphql', {
      method:  'POST',
      headers: { authorization: `Bearer ${ token }`, 'content-type': 'application/json', 'user-agent': 'dev-extension' },
      body:    JSON.stringify({ query, variables }),
      // A request that never answers would hold the clock for good.
      signal:  AbortSignal.timeout(60_000),
    });
    const remaining = Number(response.headers.get('x-ratelimit-remaining'));
    const reset = Number(response.headers.get('x-ratelimit-reset'));

    if (Number.isFinite(remaining) && reset) {
      ghStore.headerRate = { remaining, resetAt: new Date(reset * 1000).toISOString() };
    }
    const body = await response.json().catch(() => ({}));

    if (!response.ok || (!body.data && body.errors?.length)) {
      throw new Error(`GitHub ${ response.status }: ${ (body.errors || []).map((e) => e.message).join('; ') || body.message || 'no answer' }`);
    }

    return body;
  }

  // -- CI --------------------------------------------------------------------------------------

  const BAD_CONCLUSIONS = ['failure', 'timed_out', 'startup_failure', 'action_required', 'cancelled'];

  function jobIdFrom(url) {
    const m = String(url || '').match(/\/job\/(\d+)/);

    return m ? Number(m[1]) : null;
  }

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
    const token = await githubToken();
    const response = await fetch(`https://api.github.com/repos/${ repo }/actions/jobs/${ jobId }/logs`, {
      headers: { authorization: `Bearer ${ token }`, 'user-agent': 'dev-extension' }, redirect: 'follow',
    });

    if (!response.ok || !response.body) {
      return '';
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

  async function ciFailures(repo, num) {
    const meta = await ghRest('GET', `/repos/${ repo }/pulls/${ num }`);
    const sha = meta.head?.sha;

    if (!sha) {
      throw new Error('No head sha on the PR');
    }

    const [checkRuns, statuses] = await Promise.all([
      ghRest('GET', `/repos/${ repo }/commits/${ sha }/check-runs?per_page=100`).catch(() => null),
      ghRest('GET', `/repos/${ repo }/commits/${ sha }/status`).catch(() => null),
    ]);
    const checks = latestRuns(checkRuns)
      .filter((r) => BAD_CONCLUSIONS.includes(String(r.conclusion || '').toLowerCase()))
      .map((r) => ({
        id:          r.id,
        kind:        'check',
        name:        r.name,
        conclusion:  r.conclusion,
        url:         r.html_url,
        title:       r.output?.title || null,
        summary:     (r.output?.summary || '').slice(0, 600) || null,
        annotations: r.output?.annotations_count || 0,
        jobId:       jobIdFrom(r.details_url || r.html_url),
      }));

    for (const st of statuses?.statuses || []) {
      if (['failure', 'error'].includes(String(st.state || '').toLowerCase())) {
        checks.push({
          id: st.id, kind: 'status', name: st.context, conclusion: st.state, url: st.target_url, title: st.description || null, summary: null, annotations: 0, jobId: null,
        });
      }
    }

    return { pr: num, sha, checks };
  }

  async function ciFailureDetail(repo, num, checkId) {
    const run = await ghRest('GET', `/repos/${ repo }/check-runs/${ checkId }`);
    const raw = await ghRest('GET', `/repos/${ repo }/check-runs/${ checkId }/annotations?per_page=50`).catch(() => []);
    const annotations = (Array.isArray(raw) ? raw : []).map((a) => ({
      path: a.path, line: a.start_line, endLine: a.end_line, level: a.annotation_level, message: a.message, title: a.title || null,
    })).filter((a) => !/^Process completed with exit code|^The job|^This job/i.test(a.message || ''));

    annotations.sort((a, b) => (a.level === 'failure' ? 0 : 1) - (b.level === 'failure' ? 0 : 1));

    const jobId = jobIdFrom(run.details_url || run.html_url);
    let log = null;

    if (jobId) {
      const tail = await jobLogTail(repo, jobId).catch(() => '');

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
    };
  }

  /**
   * The whole of the log the excerpt came out of.
   *
   * The card shows the failure and the twenty lines around it; this is the second look, behind a
   * press. A route of its own rather than a flag on the detail call, because of what it costs: a
   * quarter of a megabyte of text where the detail call is made for every red card the deck draws
   * and prefetched for the two either side of it.
   *
   * Numbered the same way as the excerpt - same tail, same cleaning, same `LOG_TAIL_BYTES` - so the
   * line the card marked is the line this opens on. `truncated` says the job printed more than is
   * kept, in which case line 1 here is wherever the retained tail happens to begin rather than the
   * start of the job.
   */
  async function ciFailureLog(repo, num, checkId) {
    const run = await ghRest('GET', `/repos/${ repo }/check-runs/${ checkId }`);
    const jobId = jobIdFrom(run.details_url || run.html_url);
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

    const tail = await jobLogTail(repo, jobId).catch(() => '');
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
              number url title bodyText isDraft updatedAt headRefName mergeable reviewDecision
              commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: 100) { totalCount nodes { __typename ... on CheckRun { conclusion } ... on StatusContext { state } } } } } } }
            }
          }
        }
      }`, { search: `repo:${ repo } is:pr is:open author:app/dependabot` }).catch(() => null);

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
        ci:          ciFromNode(n),
      };
    });
  }

  async function fetchDependabot(repo) {
    const [alerts, prs] = await Promise.all([
      ghRest('GET', `/repos/${ repo }/dependabot/alerts?state=open&per_page=100`),
      openDependabotPrs(repo),
    ]);
    const byTitle = new Map();

    for (const a of Array.isArray(alerts) ? alerts : []) {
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
      .filter((r) => BAD_CONCLUSIONS.includes(String(r.conclusion || '').toLowerCase()))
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

  const GH_STORE_DIR = dir;
  const GH_STORE_TICK_MS = 5_000;
  /** How often who wants what is worked out again: the workspace list, and the items each is about. */
  const GH_WANTED_MS = 15_000;
  /** A read the clock or the feed asked for that found nothing new is tried once more this much later. */
  const GH_RECHECK_MS = 15_000;
  /** Short of GraphQL points: the clock slows to this, so the last of them are not spent here. */
  const GH_CLOCK_SLOW_MS = 2 * 60_000;

  const ghStore = {
    /** Whether the loops run: until stop(), which SIGTERM and the tests call. */
    running:      true,
    /** This process's start: the gen of its change stream, whose revs start again with it. */
    gen:          new Date().toISOString(),
    /** What dev-api last said is wanted (PUT /github/wanted): { at, items, watch }, null until it has. */
    wanted:       null,
    /** The standing owner dev-api last named (its DEV_SECRET_OWNER), for the loops' own reads. */
    secretOwner:  '',
    /** The GraphQL rate as the response headers say it, from every query made here. */
    headerRate:   null,
    items:        new Map(),
    /** Moves whenever any item does, or the set does: the list's own revision. */
    rev:          0,
    loaded:       false,
    /** repo -> its event feed: { etag, newest, nextAt, at, error, moved } */
    feeds:        new Map(),
    clock:        { at: 0, nextAt: 0, error: '', items: 0 },
    revalidateAt: 0,
    wantedAt:     0,
    restRate:     null,
    graphRate:    null,
    reads:        0,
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
      const item = Object.assign(newItem(ref.repo, ref.number), {
        kind: doc.kind || '', rev: Number(doc.rev) || 1, born: Number(doc.born) || 0, hash: doc.hash || '', detail: doc.detail, parts: doc.parts || {}, readAt: Number(doc.readAt) || 0, changedAt: Number(doc.changedAt) || 0,
      });

      // Who wants it is worked out on the first tick; until then it is kept as if a page had asked.
      item.roles.viewedUntil = Date.now() + VIEWED_KEEP_MS;
      ghStore.items.set(item.key, item);
      ghStore.rev = Math.max(ghStore.rev, item.rev);
    }
  }

  function ghStoreSave(item) {
    try {
      ghWriteDoc(`${ GH_STORE_DIR }/${ itemFileName(item.key) }`, {
        key: item.key, repo: item.repo, number: item.number, kind: item.kind, rev: item.rev, born: item.born, hash: item.hash, detail: item.detail, parts: item.parts, pending: item.pending, issueRead: item.issueRead, readAt: item.readAt, changedAt: item.changedAt,
      });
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

  /** Say an item wants reading. The first reason given is the one kept; it only says why. */
  function ghStoreMark(item, why) {
    if (!item.dirty) {
      item.dirty = why;
    }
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
    let moved = false;
    const touched = [];
    const gone = [];

    for (const item of [...ghStore.items.values()]) {
      const workspaces = [...(wanted.get(item.key)?.workspaces || [])].sort();
      const w = watch.get(item.key) || {};
      const roles = {
        workspaces,
        watch: Object.fromEntries(Object.entries({
          assigned: !!w.assignee, requested: !!w.requested, reviewed: !!w.reviewer, authored: !!w.author,
        }).filter(([, on]) => on)),
        viewedUntil: item.roles.viewedUntil,
      };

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
      .map((s) => ({ repo: String(s?.repo || ''), number: Number(s?.number) || 0, roles: s?.roles && typeof s.roles === 'object' ? s.roles : {} }))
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
        ghStoreMark(held, why);
        marked++;
      }
    }

    return { marked };
  }

  /** What an item is, when nothing has said: one clock read answers it. */
  async function ghStoreKindOf(item) {
    const answer = await graphqlPartial(clockQuery([item]), {});
    const clock = clockOf(answer.data?.c0?.issueOrPullRequest);

    if (!clock) {
      throw failure(404, `${ item.key } is not an issue or a pull request this token can see.`);
    }
    item.kind = clock.kind;
    item.clock = clock;
  }

  /** A pull request's resources, each revalidated with its ETag; true when the detail changed. */
  async function readPullItem(item) {
    const { repo, number } = item;
    const paths = pullPaths(repo, number);
    const parts = { ...item.parts };
    const readPart = async(name, apiPath, optional) => {
      const held = parts[name]?.path === apiPath ? parts[name] : null;

      try {
        const got = await ghConditional(apiPath, held);

        if (got.status !== 304) {
          parts[name] = { path: apiPath, etag: got.etag, value: PART_FROM[name](got.body) };
        }
      } catch (e) {
        // A part that would not read this time is kept as it was and read again next time. The
        // pull request itself is not optional: without it there is nothing to show.
        if (!optional) {
          throw e;
        }
      }
    };

    await Promise.all([
      readPart('meta', paths.meta, false),
      ...['files', 'comments', 'discussion', 'reviews', 'commits'].map((name) => readPart(name, paths[name], true)),
    ]);
    const sha = parts.meta?.value?.headSha;

    if (sha) {
      const checks = checkPaths(repo, sha);

      await Promise.all([readPart('checkRuns', checks.checkRuns, true), readPart('statuses', checks.statuses, true)]);
    } else {
      delete parts.checkRuns;
      delete parts.statuses;
    }
    item.parts = parts;
    const values = Object.fromEntries(Object.entries(parts).map(([name, part]) => [name, part.value]));

    // The comments of the token owner's own unsubmitted review, which only the review gives.
    item.pending = (await Promise.all((values.reviews || [])
      .filter((r) => r.state === 'PENDING')
      .map((r) => ghConditional(`/repos/${ repo }/pulls/${ number }/reviews/${ r.id }/comments?per_page=100`, null).then((got) => got.body || []).catch(() => [])))).flat();

    return ghStoreTakePull(item);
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
   * Read an item now. One read at a time per item: a second asker waits on the first. A mark that
   * arrives while it reads is kept, so what moved during the read is read again after it.
   */
  function ghStoreRead(item) {
    if (item.inflight) {
      return item.inflight;
    }
    const why = item.dirty || 'asked';

    item.dirty = '';
    item.inflight = (async() => {
      try {
        if (!item.kind) {
          await ghStoreKindOf(item);
        }
        const changed = item.kind === 'issue' ? await readIssueItem(item) : await readPullItem(item);

        ghStore.reads++;
        if (changed) {
          ghStoreChanged(item, why);
        } else if (['clock', 'feed', 'refresh'].includes(why)) {
          // GitHub's REST answers can trail what its clock or feed already said; look once more.
          item.recheckAt = Date.now() + GH_RECHECK_MS;
        }
      } catch (e) {
        const before = item.error;

        item.error = String(e?.message || e).slice(0, 300);
        item.retryAt = Date.now() + RETRY_MS;
        item.dirty = item.dirty || why;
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

  /** The reads that are due, a few at a time, the ones a person is waiting on first. */
  function ghStoreDrain() {
    if (!ghStore.running) {
      return;
    }
    const now = Date.now();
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
  function ghStoreChanged(item, why) {
    ghStore.rev++;
    ghStore.changes++;
    ghStore.log.unshift({ key: item.key, rev: item.rev, why, at: new Date().toISOString() });
    ghStore.log.length = Math.min(ghStore.log.length, 30);
    ghStoreSave(item);
    ghStreamSend({
      kind: 'item', item: itemSummary(item, Date.now()), why, moved: true,
    });
  }

  /** Every held item's clock, in one query a batch; an item whose clock moved is read. */
  async function ghStoreClockTick() {
    const now = Date.now();

    if (now < ghStore.clock.nextAt) {
      return;
    }
    const short = ghStore.headerRate?.remaining < 500;

    ghStore.clock.nextAt = now + (short ? GH_CLOCK_SLOW_MS : CLOCK_POLL_MS);
    const held = [...ghStore.items.values()].filter((item) => isWanted(item, now));

    try {
      for (let i = 0; i < held.length; i += CLOCK_BATCH) {
        const batch = held.slice(i, i + CLOCK_BATCH);
        const data = (await graphqlPartial(clockQuery(batch), {})).data || {};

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
          if (clockMoved(item.clock, clock)) {
            ghStoreMark(item, 'clock');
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
      if (now < feed.nextAt) {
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

          if (moves.numbers.has(item.number) || pushed) {
            feed.moved++;
            ghStoreMark(item, 'feed');
          }
        }
        // A review asked of the person, or something assigned to them: dev-api's events poll,
        // which finds their work, looks now rather than in up to three minutes.
        if (moves.concerns) {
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
    if (now - ghStore.revalidateAt > REVALIDATE_MS) {
      ghStore.revalidateAt = now;
      for (const item of ghStore.items.values()) {
        ghStoreMark(item, 'revalidate');
      }
    }
    for (const item of ghStore.items.values()) {
      if (item.recheckAt && item.recheckAt <= now) {
        item.recheckAt = 0;
        ghStoreMark(item, 'recheck');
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
    const token = await githubToken();

    if (!token) {
      throw failure(503, 'No GitHub token is set. Add one in the Dev extension\'s Settings.');
    }
    const response = await fetch(`https://api.github.com${ apiPath }`, {
      method,
      signal:  AbortSignal.timeout(60_000),
      headers: {
        authorization: `Bearer ${ token }`, accept: 'application/vnd.github+json', 'user-agent': 'dev-extension', ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();

    noteRestRate(response);
    if (!response.ok) {
      throw failure(response.status >= 400 && response.status < 500 ? response.status : 502, `GitHub ${ method } ${ apiPath } answered ${ response.status }: ${ text.slice(0, 300) }`);
    }

    return text ? JSON.parse(text) : null;
  }

  /**
   * Put a write's effect on its item now: what it fetches to finish (a review's inline comments, read
   * fresh by their review's id), the edits held, the detail taken and pushed, and confirming reads
   * scheduled. An item never read here is read first, and the write goes over that.
   */
  async function ghWriteApply(effect, what) {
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
    if (!item.kind || (item.kind === 'pr' && !item.parts) || (item.kind === 'issue' && !item.issueRead)) {
      item.dirty = 'write';
      await ghStoreRead(item).catch(() => {});
    }
    const now = Date.now();

    ghKeepHeld(item, [...ghHeld(item), ...opsFor(item.kind || 'pr', ops).map((op) => ({ op, at: now }))]);
    const changed = item.kind === 'issue' && item.issueRead ? ghStoreTakeIssue(item, now) : (item.parts ? ghStoreTakePull(item, now) : false);

    if (changed) {
      ghStoreChanged(item, 'write');
    }
    console.log(`[external-services-api] github: ${ what } -> ${ item.key }${ changed ? ` rev ${ item.rev }` : ' (nothing to show until GitHub reads say so)' }`);
    for (const ms of CONFIRM_MS) {
      setTimeout(() => ghStoreMark(item, 'confirm'), ms).unref?.();
    }

    return { key: item.key, rev: item.rev, changed };
  }

  /**
   * POST /github/write: a page's change to GitHub, made here. `{method, path, body, item?}` for a REST
   * write on the allowed list (GITHUB_WRITES), where `item` {repo, number} names the pull request or
   * issue when the path does not; or `{action: 'mark-ready', item}`. Answers `{answer, item}`: GitHub's
   * own answer, and the store item's revision after the write went on it.
   */
  async function ghWrite(body) {
    const asked = body?.item && REPO_RE.test(String(body.item.repo || '')) && Number(body.item.number) > 0
      ? { repo: String(body.item.repo), number: Number(body.item.number) }
      : null;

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

      return { answer: { isDraft: false }, item: await ghWriteApply({ item: asked, ops: [{ part: 'meta', merge: { draft: false, state: 'OPEN' } }], fetch: [] }, 'mark ready') };
    }
    const method = String(body?.method || '').toUpperCase();
    const apiPath = String(body?.path || '');

    if (!writeAllowed(method, apiPath)) {
      throw failure(403, `dev-api does not make that change on GitHub: ${ method } ${ apiPath.slice(0, 120) }.`);
    }
    const answer = await ghRestWrite(method, apiPath, body?.body);

    return { answer, item: await ghWriteApply(writeEffect(method, apiPath, body?.body, answer, asked), `${ method } ${ apiPath }`) };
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

  /** GET /github/status: what the loops are doing, for a person wondering why something is stale. */
  function ghStoreStatus() {
    ghStoreLoad();
    const now = Date.now();
    const iso = (ms) => (ms ? new Date(ms).toISOString() : null);

    return {
      running:  !!ghStore.running,
      rev:      ghStore.rev,
      items:    [...ghStore.items.values()].filter((item) => isWanted(item, now)).length,
      reading:  [...ghStore.items.values()].filter((item) => item.inflight).map((item) => item.key),
      waiting:  [...ghStore.items.values()].filter((item) => item.dirty).map((item) => ({ key: item.key, why: item.dirty, retryAt: iso(item.retryAt) })),
      failing:  [...ghStore.items.values()].filter((item) => item.error).map((item) => ({ key: item.key, error: item.error })),
      reads:    ghStore.reads,
      changes:  ghStore.changes,
      clock:    {
        every: CLOCK_POLL_MS, at: iso(ghStore.clock.at), next: iso(ghStore.clock.nextAt), error: ghStore.clock.error, items: ghStore.clock.items,
      },
      feeds: Object.fromEntries([...ghStore.feeds.entries()].map(([repo, f]) => [repo, {
        at: iso(f.at), next: iso(f.nextAt), error: f.error, newest: f.newest, moved: f.moved,
      }])),
      revalidated: iso(ghStore.revalidateAt),
      rate:        { rest: ghStore.restRate, graphql: ghStore.graphRate || ghStore.headerRate || null },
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
    const token = await githubToken();

    if (!token) {
      throw failure(503, 'No GitHub token is set. Add one in the Dev extension\'s Settings.');
    }
    const body = asked?.body;
    const response = await fetch(`https://api.github.com${ apiPath }`, {
      method,
      signal:  AbortSignal.timeout(Math.min(Number(asked?.timeoutMs) || 60_000, GH_CALL_MAX_MS)),
      headers: {
        authorization: `Bearer ${ token }`,
        accept:        /^application\/(vnd\.github[\w.+-]*|json)$/.test(String(asked?.accept || '')) ? asked.accept : 'application/vnd.github+json',
        'user-agent':  'dev-extension',
        ...(body !== undefined && body !== null ? { 'content-type': 'application/json' } : {}),
      },
      body: body !== undefined && body !== null ? JSON.stringify(body) : undefined,
    });

    noteRestRate(response);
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
    const token = await githubToken();

    if (!token) {
      throw failure(503, 'No GitHub token is set. Add one in the Dev extension\'s Settings.');
    }
    const response = await fetch('https://api.github.com/graphql', {
      method:  'POST',
      headers: { authorization: `Bearer ${ token }`, 'content-type': 'application/json', 'user-agent': 'dev-extension' },
      body:    JSON.stringify({ query, variables: asked?.variables || {} }),
      signal:  AbortSignal.timeout(60_000),
    });
    const remaining = Number(response.headers.get('x-ratelimit-remaining'));
    const reset = Number(response.headers.get('x-ratelimit-reset'));
    let rate = null;

    if (Number.isFinite(remaining) && reset) {
      rate = { remaining, resetAt: new Date(reset * 1000).toISOString() };
      ghStore.headerRate = rate;
    }

    return { status: response.status, body: await response.json().catch(() => ({})), rate };
  }

  /**
   * GET /github/raw: one GET whose body is not JSON - a commit's sha as text, a tarball, a file at a
   * ref - with `accept` passed on. Answers GitHub's Response for the server to stream; redirects are
   * followed, as fetch follows them.
   */
  async function ghRaw(asked) {
    const apiPath = ghApiPath(asked?.path);
    const token = await githubToken();

    if (!token) {
      throw failure(503, 'No GitHub token is set. Add one in the Dev extension\'s Settings.');
    }

    return fetch(`https://api.github.com${ apiPath }`, {
      redirect: 'follow',
      signal:   AbortSignal.timeout(GH_CALL_MAX_MS),
      headers:  {
        authorization: `Bearer ${ token }`,
        accept:        /^application\/(vnd\.github[\w.+-]*|json|octet-stream)$/.test(String(asked?.accept || '')) ? asked.accept : 'application/vnd.github+json',
        'user-agent':  'dev-extension',
      },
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
  }

  /** What dev-api sent with a request: its standing owner, kept for the loops' own reads. */
  function heard({ secretOwner } = {}) {
    if (typeof secretOwner === 'string') {
      ghStore.secretOwner = secretOwner;
    }
  }

  return {
    state:      ghStore,
    start,
    stop,
    heard,
    tick:       ghStoreTick,
    tokens:     ghTokenValues,
    // The token itself, for the one route that hands it out: a workspace's credential helper (step
    // B3, credential-service.mjs), with the workspace's owner named. Held in the same cache as every
    // other call's, so `tokens` above has it and no other answer can carry it.
    token:      githubToken,
    list:       ghStoreList,
    detail:     async(repo, number, kind) => ghStoreAnswer(await ghStoreDetail(repo, number, kind)),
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
    ci:         ciFailures,
    ciDetail:   ciFailureDetail,
    ciLog:      ciFailureLog,
    dependabot: fetchDependabot,
    dependabotContext: dependabotReviewContext,
  };
}
