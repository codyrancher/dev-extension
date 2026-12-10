/**
 * The Releases page's reads (2026-12-04): GET /releases fetches what the page cannot fetch itself - the planning
 * page through external-services-api, GitHub's history and tags in two GraphQL queries, and the registries, which
 * send no CORS headers - and hands it over close to raw. Every rule (which commit froze which release, which pull
 * request did it, what is late) is the page's, in releases-model.mjs, because dev-api is near its size limit and
 * the rules are easier to test where they run. What is here only shapes the questions and trims the answers.
 */

/** How long one read of every source is kept; the page's refresh reads again at once. */
export const RELEASES_TTL_MS = 5 * 60_000;

/** How long a pull request's finished checks are trusted: a run can be started again on the same commit. */
export const RELEASES_TESTS_TTL_MS = 30 * 60_000;
/**
 * The whole image pass's time, every registry and Docker Hub together: the page waits on one answer, so a registry
 * that answers slowly costs at most this, and what the pass had not reached by then is Unknown.
 */
export const RELEASES_IMAGES_BUDGET_MS = 45_000;

/** The ConfigMap the page's dates memory is kept in: `tables` (dev-api's) and `console` (the one-time seed). */
export const RELEASES_DOC = 'dev-releases';

/** Its label, whichever of the seed and dev-api makes it first. */
export const RELEASES_DOC_LABELS = { 'dev.rancher.io/kind': 'releases' };

/** The first release the page shows (the release console's first); the dates memory keeps nothing older. */
export const RELEASES_FIRST = 'v2.15.0';

/**
 * How many commits of each file's history are read: about a year of branches-metadata.json, all of version.js. A
 * history that came back this long may not reach back far enough, and the page says Unknown rather than guess.
 */
export const RELEASES_DEPTH = { bm: 80, vj: 20, vy: 40 };

const RELEASES_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ', ndash: '\u2013', mdash: '\u2014',
};

/**
 * A fragment's text as the console's bs4 get_text(" ") gives it: a space at every tag, entities decoded, whitespace
 * collapsed. dev-api picks the versions it asks GitHub about with it and the page parses the tables with it, so every
 * version the page finds is one dev-api asked about.
 */
export function releasesText(html) {
  return String(html || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, e) => {
      if (e[0] === '#') {
        return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
      }

      return RELEASES_ENTITIES[e.toLowerCase()] ?? whole;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

function releasesSemverOf(version) {
  return String(version).replace(/^v/, '').split('.').map(Number);
}

function releasesOlder(a, b) {
  const x = releasesSemverOf(a);
  const y = releasesSemverOf(b);

  return (x[0] - y[0] || x[1] - y[1] || x[2] - y[2]) < 0;
}

const RELEASES_PRS = 'associatedPullRequests(first:5){nodes{number url state baseRefName mergeCommit{oid}}}';

/** A GraphQL alias for a version or a line: `v2.16.0` is `v2_16_0`. */
export function releasesAlias(text) {
  return String(text).replace(/\W/g, '_');
}

/** The minor of `v2.16.1`: `2.16`. */
export function releasesMinor(version) {
  return String(version).replace(/^v/, '').split('.').slice(0, 2).join('.');
}

function releasesHistory(alias, path, first) {
  return `${ alias }:history(path:"${ path }",first:${ first }){nodes{oid committedDate file(path:"${ path }"){object{...on Blob{text}}} ${ RELEASES_PRS }}}`;
}

function releasesRepo(alias, repo, body) {
  const [owner, name] = repo.split('/');

  return `${ alias }:repository(owner:"${ owner }",name:"${ name }"){${ body }}`;
}

/** Every Rancher version the planning tables name, in the order first met, read from their text as the page reads it. */
export function releasesVersionsIn(texts) {
  const seen = new Set();

  for (const text of texts) {
    for (const m of releasesText(text).matchAll(/Rancher (v\d+\.\d+\.\d+)\b/g)) {
      seen.add(m[1]);
    }
  }

  return [...seen];
}

/**
 * The first query: the histories steps 1, 2, 4, 5 and 6 are read from, the release branches, the tags of every
 * version on both repositories, and step 3's setting on each minor's rancher branch (its text and blame, which
 * releasesStep3 trims to the one line). `repos` is the releasePlanning setting, whose names are checked there.
 */
export function releasesQuery(repos, versions) {
  const good = versions.filter((v) => /^v\d+\.\d+\.\d+$/.test(v));
  const minors = [...new Set(good.filter((v) => v.endsWith('.0')).map(releasesMinor))];
  const tags = good.map((v) => `t${ releasesAlias(v) }:release(tagName:"${ v }"){isPrerelease publishedAt url}`).join(' ');
  const releaseLines = minors.map((m) => `r${ releasesAlias(m) }:object(expression:"release-${ m }"){...on Commit{${ releasesHistory('vj', 'shell/config/version.js', RELEASES_DEPTH.vj) }}}`).join(' ');
  const settings = minors.map((m) => `s${ releasesAlias(m) }:object(expression:"release/v${ m }"){...on Commit{blame(path:"pkg/settings/setting.go"){ranges{startingLine endingLine commit{oid}}}}} f${ releasesAlias(m) }:object(expression:"release/v${ m }:pkg/settings/setting.go"){...on Blob{text}}`).join(' ');

  return `query{${ [
    releasesRepo('d', repos.dashboard, `m:object(expression:"master"){...on Commit{${ releasesHistory('bm', 'branches-metadata.json', RELEASES_DEPTH.bm) } ${ releasesHistory('vj', 'shell/config/version.js', RELEASES_DEPTH.vj) }}} ${ releaseLines } refs(refPrefix:"refs/heads/",query:"release-",first:100){nodes{name}} ${ tags }`),
    releasesRepo('r', repos.rancher, `refs(refPrefix:"refs/heads/release/",first:100){nodes{name}} ${ settings } ${ tags }`),
    releasesRepo('u', repos.dynamicContent, `m:object(expression:"main"){...on Commit{${ releasesHistory('vy', 'rancher/versions.yaml', RELEASES_DEPTH.vy) }}}`),
  ].join(' ') }}`;
}

/**
 * Step 3's setting on each minor's rancher branch, from the first query's `s<minor>` (blame) and `f<minor>` (the
 * file): the `UIDashboardIndex =` line and the commit that last wrote it, in place of 40 KB of file and blame.
 */
export function releasesStep3(rancher) {
  const out = {};

  for (const key of Object.keys(rancher || {}).filter((k) => /^f\d+_\d+$/.test(k))) {
    const lines = String(rancher[key]?.text || '').split('\n');
    const at = lines.findIndex((l) => /^\s*UIDashboardIndex\s*=/.test(l)) + 1;
    const range = (rancher[`s${ key.slice(1) }`]?.blame?.ranges || []).find((r) => r.startingLine <= at && at <= r.endingLine);

    out[key.slice(1).replace('_', '.')] = rancher[key] ? { line: at ? lines[at - 1].trim() : '', oid: range?.commit?.oid || '' } : null;
    delete rancher[key];
    delete rancher[`s${ key.slice(1) }`];
  }

  return out;
}

/**
 * The first answer made small enough to hand on: each branches-metadata.json read is cut to each line's milestone
 * (80 copies of a 5 KB file are most of the answer, and the milestone is all a step reads), and every other file's
 * text is lifted out of its wrapper. A commit whose file did not parse keeps `branches: null`: the page cannot tell
 * what that commit changed, so a step that turns on it is Unknown.
 */
export function releasesTrim(data) {
  for (const commit of data?.d?.m?.bm?.nodes || []) {
    try {
      commit.branches = Object.fromEntries(Object.entries(JSON.parse(commit.file.object.text).branches).map(([name, b]) => [name, b?.milestone || null]));
    } catch {
      commit.branches = null;
    }
    delete commit.file;
  }
  const others = [data?.d?.m?.vj, data?.u?.m?.vy, ...Object.keys(data?.d || {}).filter((k) => /^r\d/.test(k)).map((k) => data.d[k]?.vj)];

  for (const commit of others.flatMap((h) => h?.nodes || [])) {
    commit.text = commit.file?.object?.text ?? null;
    delete commit.file;
  }

  return data;
}

/**
 * The merged pull requests a dashboard history names, from commits no older than `since` (the oldest
 * branches-metadata.json commit read): the ones whose tests a step may show.
 */
export function releasesPrsIn(histories, since = '') {
  const prs = new Set();

  for (const commit of histories.flatMap((h) => h?.nodes || []).filter((c) => !since || c.committedDate >= since)) {
    for (const pr of commit.associatedPullRequests?.nodes || []) {
      if (pr.state === 'MERGED') {
        prs.add(pr.number);
      }
    }
  }

  return [...prs];
}

const RELEASES_CHECKS = '{nodes{...on CheckRun{name status conclusion detailsUrl checkSuite{workflowRun{runAttempt}}}}}';

/**
 * The second query: the end-to-end checks on each pull request's last commit (the release console's "tests"), and
 * the pull requests of each commit that wrote step 3's line. A commit can carry more than GitHub's 100 checks to a
 * page (one of v2.15.1's has 134, its e2e ones past the hundredth), so both ends are asked for: up to 200 checks.
 */
export function releasesTestsQuery(repos, prs, commits) {
  const checks = prs.map((n) => `p${ n }:pullRequest(number:${ n }){commits(last:1){nodes{commit{statusCheckRollup{f:contexts(first:100)${ RELEASES_CHECKS } l:contexts(last:100)${ RELEASES_CHECKS }}}}}}`).join(' ');
  const writers = Object.entries(commits).filter(([, oid]) => /^[0-9a-f]{40}$/.test(oid)).map(([minor, oid]) => `c${ releasesAlias(minor) }:object(oid:"${ oid }"){...on Commit{${ RELEASES_PRS }}}`).join(' ');

  return `query{${ [
    checks && releasesRepo('d', repos.dashboard, checks),
    writers && releasesRepo('r', repos.rancher, writers),
  ].filter(Boolean).join(' ') }}`;
}

/**
 * A pull request's end-to-end checks from the second query, each once (the two ends overlap when there are fewer
 * than 200): the console reads `e2e-test*` and nothing else.
 */
export function releasesChecksOf(pr) {
  const rollup = pr?.commits?.nodes?.[0]?.commit?.statusCheckRollup;
  const seen = new Set();

  return [...(rollup?.f?.nodes || []), ...(rollup?.l?.nodes || [])]
    .filter((c) => /^e2e-test/.test(c?.name || '') && !seen.has(c.detailsUrl || c.name) && seen.add(c.detailsUrl || c.name))
    .map((c) => ({
      name: c.name, status: c.status, conclusion: c.conclusion || '', url: c.detailsUrl || '', attempt: c.checkSuite?.workflowRun?.runAttempt || 1,
    }));
}

/**
 * The planning page's tables that carry dates, by the first version each names: what the dates memory keeps, so a
 * release the page drops still has its dates. Each table is kept whole; the page parses it as it parses the page.
 */
export function releasesTablesOf(storage) {
  const out = {};

  for (const part of String(storage || '').split('</table>')) {
    const at = part.lastIndexOf('<table');
    const table = at < 0 ? '' : `${ part.slice(at) }</table>`;
    const key = /Code Freeze/i.test(table) && releasesVersionsIn([table])[0];

    if (key) {
      out[key] = table;
    }
  }

  return out;
}

/** `work` over `items`, `size` at a time. */
export async function releasesPool(items, size, work) {
  let next = 0;

  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async() => {
    while (next < items.length) {
      await work(items[next++]);
    }
  }));
}

/**
 * The dates memory after a read: `memory` to answer with, and `write`, what to keep in place of the stored one, or
 * null to write nothing. A memory that could not be read is never written over (one failed read would otherwise put
 * today's page alone in place of everything kept). Each table is kept by its first version, `left` says when the page
 * was first read without it, and nothing older than RELEASES_FIRST is kept, since the page shows none of it.
 *
 * @param {{ ok: boolean, value?: object, error?: string }} read The stored memory, or why it could not be read.
 * @param {object | null} tables This read's tables (releasesTablesOf), or null when the page could not be read.
 * @param {string} at When, as an ISO time.
 */
export function releasesMemoryNext(read, tables, at) {
  if (!read.ok) {
    return {
      memory: {
        tables: {}, on: [], left: {}, error: read.error || 'it could not be read',
      },
      write: null,
    };
  }
  const memory = read.value || { tables: {}, on: [], left: {} };

  if (!tables) {
    return { memory, write: null };
  }
  const on = Object.keys(tables);
  const keep = (v) => !releasesOlder(v, RELEASES_FIRST);
  const all = { ...memory.tables, ...tables };
  const next = {
    tables: Object.fromEntries(Object.entries(all).filter(([v]) => keep(v))),
    on,
    left:   Object.fromEntries([
      ...Object.entries(memory.left || {}).filter(([v]) => !on.includes(v)),
      ...(memory.on || []).filter((v) => !on.includes(v) && !memory.left?.[v]).map((v) => [v, at]),
    ].filter(([v]) => keep(v) && v in all)),
  };

  return { memory: next, write: JSON.stringify(next) === JSON.stringify(memory) ? null : next };
}

/**
 * Staging's image of each line: the newest head build the staging chart index names (`heads`, rancher-images.mjs's
 * stagingHeads), dated by its image in the registry (`date(tag)`, imageCreated). `dates` keeps a tag's date once
 * read, since a tag names one build for good; a lookup that fails, or finds no image or no date, is not kept, so the
 * next read asks again. A line is `{ tag, exists, date }`, or null when it could not be read (Unknown); the first
 * failure's message goes to `errors`, as Prime's does, so the page says why.
 */
export async function releasesStaging(minors, heads, date, dates, errors = []) {
  const out = {};

  await releasesPool(minors, 4, async(m) => {
    const head = heads.get(m);

    if (!head) {
      out[m] = { tag: '', exists: false, date: '' };

      return;
    }
    if (!dates.has(head.tag)) {
      const got = await date(head.tag).catch((e) => {
        if (!errors.length) {
          errors.push(`staging: ${ e.message || String(e) }`);
        }

        return null;
      });

      if (got?.exists === false) {
        out[m] = { tag: head.tag, exists: false, date: '' };

        return;
      }
      if (got?.created) {
        dates.set(head.tag, got.created);
      }
    }
    out[m] = dates.has(head.tag) ? { tag: head.tag, exists: true, date: dates.get(head.tag) } : null;
  });

  return out;
}

/**
 * The pull requests whose checks to ask for: those with none kept, or kept longer than RELEASES_TESTS_TTL_MS. `kept`
 * maps a number to `{ checks, at }`.
 */
export function releasesTestsWanted(prs, kept, now) {
  return prs.filter((n) => !(kept.get(n) && now - kept.get(n).at < RELEASES_TESTS_TTL_MS));
}

/**
 * Whether a pull request's checks are kept: only a list that has some and none still running. An empty list (no
 * e2e checks yet) and a failed read (null) are asked again on the next read.
 */
export function releasesTestsKeep(checks) {
  return Array.isArray(checks) && checks.length > 0 && checks.every((c) => c.status === 'COMPLETED');
}

/**
 * A pull request's checks as this read answers them: the list just read when there is one, kept when it is final
 * (an expired kept list is replaced or dropped, never preferred to it), else what an earlier read kept, else null.
 * `read` is undefined for a number not asked this time and null for a read that failed.
 */
export function releasesTestsAnswer(kept, n, read, now) {
  if (Array.isArray(read)) {
    if (releasesTestsKeep(read)) {
      kept.set(n, { checks: read, at: now });
    } else {
      kept.delete(n);
    }

    return read;
  }

  return kept.get(n)?.checks ?? null;
}

/**
 * A Prime image is kept once it is there with its build date: one whose date could not be read is asked again.
 */
export function releasesPrimeKeep(got) {
  return got?.exists === true && !!got.created;
}

/** What a reader with no GitHub token is told first (multi-user P2.12): the page words it, with Connect GitHub. */
export const RELEASES_NO_TOKEN = 'No GitHub token is set.';

/**
 * GitHub's errors as the page reads them: each message with the field it failed on (`r.tv2_16_1`, the dotted path of
 * its aliases), so the page makes that fact Unknown rather than reading the missing field as "none". Since GitHub is
 * read with the reader's own token, a reader without one gets RELEASES_NO_TOKEN first, once, in place of each way
 * external-services-api says it.
 */
export function releasesGithubErrors(errors) {
  const all = (errors || []).map((e) => ({ message: e?.message || String(e), path: Array.isArray(e?.path) ? e.path.join('.') : '' }));
  const others = all.filter((e) => !/no github token/i.test(e.message));

  return others.length < all.length ? [{ message: RELEASES_NO_TOKEN, path: '' }, ...others] : all;
}

/**
 * `fetchImpl` that also ends when `signal` does: a request still running when the pass's budget runs out fails, and
 * so does every one made after, at once.
 */
export function releasesWithin(signal, fetchImpl = fetch) {
  return (url, init = {}) => fetchImpl(url, { ...init, signal: init.signal ? AbortSignal.any([init.signal, signal]) : signal });
}

/**
 * `ask` for each key not in `kept`, `size` at a time: what `keep` accepts is kept for the next read, and a lookup that
 * throws answers null (Unknown) and is not kept. The first failure's message goes to `errors`.
 */
export async function releasesLookup(keys, kept, ask, keep, errors = [], size = 6) {
  const out = {};

  await releasesPool(keys, size, async(k) => {
    if (kept.has(k)) {
      out[k] = kept.get(k);

      return;
    }
    const got = await ask(k).catch((e) => {
      if (!errors.length) {
        errors.push(e.message || String(e));
      }

      return null;
    });

    if (got !== null && keep(got)) {
      kept.set(k, got);
    }
    out[k] = got;
  });

  return out;
}

/**
 * One answer held per reader (multi-user P2.12): `make(person)` makes a person's hold (server.mjs's `heldFor` over a
 * read made with their tokens) on their first read, and `of(person)` answers it. One reader's answer, read with what
 * their tokens can see, is never another's; with no person there is no token to read with, so nothing private is
 * held under ''.
 */
export function releasesHeldBy(make) {
  const each = new Map();

  return (person) => {
    const key = String(person?.owner || '');

    if (!each.has(key)) {
      each.set(key, make(person));
    }

    return each.get(key);
  };
}
