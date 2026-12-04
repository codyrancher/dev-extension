/**
 * The Releases page's rules (2026-12-04): what GET /releases hands over, read the release console's way.
 *
 * The planning page is parsed as the console's gather-release-planning.py parses it, and each step is its
 * detect-release-step.py detector, with the spec's three changes: every step is checked every time, not only the
 * next missing one; steps 1, 5 and 6 are read from their file's history, because a release line is frozen again for
 * each patch and versions.yaml keeps only the newest patch of a line, so today's file says nothing about an older
 * release; and a pull request is the merged one into the branch the change is on, the one whose merge commit is the
 * commit when there is one, never the first one GitHub lists (which can be open). Nothing here guesses: a source
 * that did not answer makes a step Unknown, never Done or Late.
 */

import { RELEASES_DEPTH, RELEASES_FIRST, releasesText } from './dev-api/releases-read.mjs';

// The first release and the text of a fragment are dev-api's (releases-read.mjs), so the versions it asks GitHub about
// are exactly the ones this parse finds.
export { RELEASES_FIRST, releasesText };

/** The steps, in the console's two tables: Branching (1 to 4) and After GA (5 and 6). */
export const RELEASES_STEPS = [
  { id: '1', group: 'branching', name: 'Code freeze', what: 'Code freeze master and the release lines' },
  { id: '2', group: 'branching', name: 'Release branch', what: 'Create release-<line> and lift master\'s code freeze' },
  { id: '3', group: 'branching', name: 'ui-dashboard-index', what: 'Point rancher\'s ui-dashboard-index at release-<line>' },
  { id: '4m', group: 'branching', name: 'Version on master', what: 'CURRENT_RANCHER_VERSION on master' },
  { id: '4r', group: 'branching', name: 'Version on release-<line>', what: 'CURRENT_RANCHER_VERSION on release-<line>' },
  { id: '5', group: 'after', name: 'Lift freeze', what: 'Lift the code freeze and bump the milestone' },
  { id: '6', group: 'after', name: 'versions.yaml', what: 'List the released versions in ui-dynamic-content' },
];

/** The steps a release needs to be finished: a patch has no branch to cut and no version to bump. */
export const RELEASES_REQUIRED = { minor: ['1', '2', '3', '4m', '4r', '5', '6'], patch: ['1', '5', '6'] };

/** The planning page's dated rows, in the console's order (its `ACT`). */
const RELEASES_ACTIVITIES = [
  ['feature complete', 'featureComplete'],
  ['bug complete', 'bugComplete'],
  ['code freeze', 'codeFreeze'],
  ['official rc cut', 'officialRcCut'],
  ['tentative release', 'tentativeRelease'],
];

/** The milestones a release can have, in date order, with the timeline's short names. */
export const RELEASES_MILESTONES = [
  { key: 'featureComplete', short: 'FC', name: 'Feature complete' },
  { key: 'bugComplete', short: 'BC', name: 'Bug complete' },
  { key: 'codeFreeze', short: 'CF', name: 'Code freeze' },
  { key: 'officialRcCut', short: 'RC', name: 'Release candidate cut' },
  { key: 'tentativeRelease', short: 'GA', name: 'General availability' },
];

const RELEASES_VERSION_LINE = /^Rancher (v\d+\.\d+\.(?:\d+|x))\s*-\s*(.+?)\s*$/;
const RELEASES_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** How many of a release's planning notes are kept, and how long each may be. */
const RELEASES_NOTES = { count: 12, length: 300 };

// ── versions and dates ─────────────────────────────────────────────────────────────────────────

/** `v2.16.1` as [2, 16, 1]; anything else as zeros, as the console's semver() does. */
export function releasesSemver(version) {
  const parts = String(version || '').replace(/^v/, '').split('.').concat(['0', '0', '0']).slice(0, 3);

  return parts.map((p) => (/^\d+$/.test(p) ? Number(p) : 0));
}

export function releasesCompare(a, b) {
  const x = releasesSemver(a);
  const y = releasesSemver(b);

  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

export function releasesIsPatch(version) {
  return releasesSemver(version)[2] !== 0;
}

export function releasesLine(version) {
  return releasesSemver(version).slice(0, 2).join('.');
}

/** The day of an ISO time or date, as `YYYY-MM-DD` (UTC for a time, as GitHub and the registries give them). */
export function releasesDay(iso) {
  return /^\d{4}-\d{2}-\d{2}/.test(String(iso || '')) ? String(iso).slice(0, 10) : '';
}

function releasesUtc(day) {
  return Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));
}

function releasesDayOf(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Days from `a` to `b`, both `YYYY-MM-DD`. */
export function releasesDaysBetween(a, b) {
  return Math.round((releasesUtc(b) - releasesUtc(a)) / 86_400_000);
}

export function releasesAddDays(day, n) {
  return releasesDayOf(releasesUtc(day) + n * 86_400_000);
}

/** The day `n` business days (Monday to Friday; the page knows no holidays) after `day`. */
export function releasesAddBusinessDays(day, n) {
  let at = releasesUtc(day);

  for (let left = n; left > 0;) {
    at += 86_400_000;
    if (![0, 6].includes(new Date(at).getUTCDay())) {
      left--;
    }
  }

  return releasesDayOf(at);
}

/** `2026-11-24` as `Nov 24`. */
export function releasesShort(day) {
  return day ? `${ RELEASES_MONTHS[Number(day.slice(5, 7)) - 1] } ${ Number(day.slice(8, 10)) }` : '';
}

/** Business days after `a` up to and including `b`. */
export function releasesBusinessDaysBetween(a, b) {
  let count = 0;

  for (let at = releasesUtc(a) + 86_400_000; at <= releasesUtc(b); at += 86_400_000) {
    count += [0, 6].includes(new Date(at).getUTCDay()) ? 0 : 1;
  }

  return count;
}

// ── the planning page ──────────────────────────────────────────────────────────────────────────

/**
 * The notes cell's items, in the order the page has them, as the console keeps them: an item that holds a list is a
 * heading over it ("Dates of note"), and one ending in a colon is a label, so neither is a note. A date in a note is a
 * `<time>` element with no text of its own, so it is written in as its short date ("Charts QA Sign Off: Dec 10").
 */
function releasesNotesOf(cell) {
  const open = [];
  const notes = [];

  for (const m of String(cell || '').matchAll(/<(\/?)li\b[^>]*>/gi)) {
    if (!m[1]) {
      open.push(m.index + m[0].length);
      continue;
    }
    const from = open.pop();
    const inner = from === undefined ? '' : cell.slice(from, m.index);
    const text = releasesText(inner.replace(/<time\b[^>]*\bdatetime="(\d{4}-\d{2}-\d{2})"[^>]*?(?:\/>|>[\s\S]*?<\/time>)/gi, (whole, day) => ` ${ releasesShort(day) } `));

    if (text && !/<ul\b/i.test(inner) && !text.endsWith(':')) {
      notes.push({ from, text });
    }
  }

  return notes.sort((a, b) => a.from - b.from).slice(0, RELEASES_NOTES.count).map((n) => n.text.slice(0, RELEASES_NOTES.length));
}

/**
 * One planning table as a release, or null for a table that is not one: `{ version, line, label, month, dates,
 * versions: [{ version, category }], notes }`. The release is the first version the product cell names and the notes
 * are the last cell's items, as in the console. `year` is the heading's above it; a table read on its own (from the
 * dates memory) takes its year from its dates.
 */
export function releasesFromTable(html, year = '') {
  const rows = [...String(html || '').matchAll(/<tr\b[\s\S]*?<\/tr>/gi)].map((m) => m[0]);

  if (!rows.some((r) => releasesText(r).includes('Code Freeze'))) {
    return null;
  }
  const head = rows.findIndex((r) => releasesText(r).includes('Product') && releasesText(r).includes('Release Activity'));
  const cells = head >= 0 && rows[head + 1] ? [...rows[head + 1].matchAll(/<t[dh]\b[\s\S]*?<\/t[dh]>/gi)].map((m) => m[0]) : [];
  const cell = cells[0] || '';
  const versions = [...cell.matchAll(/<p\b[\s\S]*?<\/p>/gi)]
    .map((p) => RELEASES_VERSION_LINE.exec(releasesText(p[0])))
    .filter(Boolean)
    .map((m) => ({ version: m[1], category: m[2].trim() }));
  const dates = {};

  for (const row of rows) {
    const text = releasesText(row).toLowerCase();

    for (const [words, key] of RELEASES_ACTIVITIES) {
      const time = text.includes(words) && !dates[key] ? /<time\b[^>]*\bdatetime="(\d{4}-\d{2}-\d{2})"/i.exec(row) : null;

      if (time) {
        dates[key] = time[1];
      }
    }
  }
  const version = versions[0]?.version || '';

  if (!/^v\d+\.\d+\.\d+$/.test(version)) {
    return null;
  }
  const month = releasesText(rows[0]);
  const yearOf = year || (dates.tentativeRelease || dates.codeFreeze || '').slice(0, 4);

  return {
    version,
    line:     releasesLine(version),
    label:    versions[0].category,
    month:    yearOf && !month.includes(yearOf) ? `${ month } ${ yearOf }`.trim() : month,
    dates,
    versions: versions.filter((v) => /^v\d+\.\d+\.\d+$/.test(v.version)),
    notes:    cells.length > 1 ? releasesNotesOf(cells.at(-1)) : [],
  };
}

/** Every release the planning page's storage format lists, each table's year from the heading above it. */
export function releasesFromStorage(storage) {
  const out = [];
  let year = '';

  for (const m of String(storage || '').matchAll(/<(h[1-3])\b[^>]*>([\s\S]*?)<\/\1>|<table\b[\s\S]*?<\/table>/gi)) {
    if (m[1]) {
      year = /\b(20\d{2})\b/.exec(releasesText(m[2]))?.[1] || year;
    } else {
      const release = releasesFromTable(m[0], year);

      if (release) {
        out.push(release);
      }
    }
  }

  return out;
}

/**
 * Every release the page knows, oldest first: the planning page's, then each table the dates memory kept that the
 * page has dropped, then the console's seed for what neither has. Those two are marked `earlier` ("from an earlier
 * read"), with `left`, the day the page was first read without them, when the memory knows it.
 */
export function releasesKnown(answer) {
  const out = new Map();

  for (const r of releasesFromStorage(answer?.confluence?.storage)) {
    out.set(r.version, { ...r, source: 'page', earlier: false, left: '' });
  }
  for (const [version, html] of Object.entries(answer?.memory?.tables || {})) {
    const r = out.has(version) ? null : releasesFromTable(html);

    if (r) {
      out.set(r.version, {
        ...r, source: 'memory', earlier: true, left: releasesDay(answer.memory.left?.[version]),
      });
    }
  }
  for (const r of answer?.seed?.releases || []) {
    if (!out.has(r.version) && /^v\d+\.\d+\.\d+$/.test(r.version || '')) {
      out.set(r.version, {
        version:  r.version,
        line:     releasesLine(r.version),
        label:    r.label || '',
        month:    r.month || '',
        dates:    { ...r.dates },
        versions: (r.versions || []).filter((v) => /^v\d+\.\d+\.\d+$/.test(v.version)),
        // The console's parse dropped a note's dates, and one that ends on what joined them ("American Thanksgiving: &")
        // says nothing without them.
        notes:    (r.notes || []).filter((n) => typeof n === 'string' && !/[&:]\s*$/.test(n)).slice(0, RELEASES_NOTES.count).map((n) => n.slice(0, RELEASES_NOTES.length)),
        source:   'console',
        earlier:  true,
        left:     '',
      });
    }
  }

  return [...out.values()].filter((r) => releasesCompare(r.version, RELEASES_FIRST) >= 0).sort((a, b) => releasesCompare(a.version, b.version));
}

// ── ui-dynamic-content's versions.yaml ─────────────────────────────────────────────────────────

/** versions.yaml's two lists and the oldest line it serves (its "Only Rancher versions X.Y and newer" note). */
export function releasesVersionsYaml(text) {
  const lists = { community: [], prime: [] };
  const min = /only rancher versions (\d+)\.(\d+) and newer/i.exec(String(text || ''));
  let current = '';

  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    const head = /^(community|prime)\s*:\s*$/.exec(line);

    if (head) {
      current = head[1];
    } else if (current && line.startsWith('-')) {
      lists[current].push(line.replace(/^[-\s]+/, '').trim());
    }
  }

  return { lists, min: min ? [Number(min[1]), Number(min[2])] : null };
}

/** Which list or lists a version goes in, from its label; a parenthesis is a note, never a list. */
export function releasesTargetLists(category) {
  const c = String(category || '').replace(/\([^)]*\)/g, ' ').toLowerCase();

  if (c.includes('prime') && c.includes('community')) {
    return ['community', 'prime'];
  }

  return c.includes('prime') ? ['prime'] : ['community'];
}

// ── the facts GET /releases gathered ───────────────────────────────────────────────────────────

/**
 * GET /releases's answer in the shape the steps read. A part that is `null` here did not answer: what is read from
 * it is Unknown. So is a version dev-api did not ask about (`tag` answers undefined), and `complete` says whether a
 * history reached the file's first commit, which a step needs before it may say a change never happened.
 */
export function releasesFacts(answer) {
  const data = answer?.github?.data || null;
  const d = data?.d || null;
  const r = data?.r || null;
  const alias = (text) => String(text).replace(/\W/g, '_');
  const repos = answer?.planning || {};
  const asked = Array.isArray(answer?.versions) ? new Set(answer.versions) : null;
  const errorPaths = (answer?.github?.errors || []).map((e) => (e && typeof e === 'object' ? e.path || '' : '')).filter(Boolean);
  // GitHub answers a field it could not resolve with null and an error at its path, so a null there is not "none": a
  // fact is lost when an error is at it or above it (or, with `inside`, anywhere in it).
  const lost = (path, inside = false) => errorPaths.some((p) => p === path || path.startsWith(`${ p }.`) || (inside && p.startsWith(`${ path }.`)));

  return {
    repos,
    // Oldest first, as the transitions are read.
    bm:       d?.m?.bm?.nodes ? [...d.m.bm.nodes].reverse() : null,
    complete: {
      bm: (d?.m?.bm?.nodes?.length ?? RELEASES_DEPTH.bm) < RELEASES_DEPTH.bm,
      vy: (data?.u?.m?.vy?.nodes?.length ?? RELEASES_DEPTH.vy) < RELEASES_DEPTH.vy,
      vj: (history) => (history?.length ?? RELEASES_DEPTH.vj) < RELEASES_DEPTH.vj,
    },
    versionJs(branch) {
      if (!d) {
        return undefined;
      }
      const key = branch === 'master' ? 'm' : `r${ alias(branch.replace(/^release-/, '')) }`;

      // null: the branch is not there (GitHub answered null for it); undefined: it was not asked about, or could not be
      // read, by an error at it or inside it, or with its history missing.
      if (!(key in d) || lost(`d.${ key }.vj`, true)) {
        return undefined;
      }

      return d[key] === null && branch !== 'master' ? null : d[key]?.vj?.nodes || undefined;
    },
    vy:       data?.u?.m?.vy?.nodes ? [...data.u.m.vy.nodes].reverse() : null,
    branches: d?.refs && !lost('d.refs', true) ? new Set(d.refs.nodes.map((n) => n.name)) : null,
    rancherBranches: r?.refs && !lost('r.refs', true) ? new Set(r.refs.nodes.map((n) => `release/${ n.name }`)) : null,
    tag(repo, version) {
      const where = repo === 'rancher' ? r : d;
      const key = `t${ alias(version) }`;

      return where && (!asked || asked.has(version)) && !lost(`${ repo === 'rancher' ? 'r' : 'd' }.${ key }`, true) ? where[key] || null : undefined;
    },
    step3(line) {
      const lostLine = lost(`r.s${ alias(line) }`) || lost(`r.f${ alias(line) }`);

      return answer?.step3 && line in answer.step3 && !lostLine ? answer.step3[line] : undefined;
    },
    step3Prs(line) {
      return answer?.step3Prs?.[`c${ alias(line) }`]?.associatedPullRequests?.nodes || [];
    },
    tests:  answer?.tests || {},
    images: answer?.images || {},
  };
}

/**
 * The pull request that made a commit, merged into `branch`: the one whose merge commit it is, else any merged into
 * `branch` (a pull request merged without squashing lists its own commit, not its merge). Never an open one. With
 * none, the change was pushed: `applied`. A step that cannot tell which commit made the change says
 * `{ repo, state: 'unknown' }` instead.
 */
export function releasesPrFor(commit, branch, repo) {
  const merged = (commit?.associatedPullRequests?.nodes || []).filter((p) => p.state === 'MERGED' && p.baseRefName === branch);
  const pr = merged.find((p) => p.mergeCommit?.oid === commit.oid) || merged[0];

  return pr ? {
    repo, number: pr.number, url: pr.url, state: 'merged'
  } : { repo, state: 'applied' };
}

/**
 * A pull request's end-to-end checks as the console says them: pass, fail, pending or none, and its run attempt. A
 * pull request whose checks could not be read, or were never asked for, is `unknown`, never "none".
 */
export function releasesTestsOf(checks) {
  if (!Array.isArray(checks)) {
    return { status: 'unknown', attempt: 0, url: '' };
  }
  if (!checks.length) {
    return { status: 'none', attempt: 0, url: '' };
  }
  const failed = ['FAILURE', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'STALE'];
  const status = checks.some((c) => c.status !== 'COMPLETED') ? 'pending' : checks.some((c) => failed.includes(c.conclusion)) ? 'fail' : 'pass';

  return { status, attempt: checks[0].attempt || 1, url: checks[0].url || '' };
}

// ── the steps ──────────────────────────────────────────────────────────────────────────────────

function releasesWhenMissing(due, today, why) {
  if (!due) {
    return { state: 'waiting', reason: why || 'Waits for its date.' };
  }

  return today > due ? { state: 'late', due, reason: why } : { state: 'waiting', due, reason: why };
}

const releasesRaised = (a, b) => releasesCompare(a, b) > 0;

/** The literal `CURRENT_RANCHER_VERSION = 'X.Y'` in version.js, as [X, Y], or null. */
function releasesDocsVersion(text) {
  const m = /CURRENT_RANCHER_VERSION\s*=\s*['"](\d+)\.(\d+)['"]/.exec(String(text || ''));

  return m ? [Number(m[1]), Number(m[2])] : null;
}

/**
 * Every step of a release, required or not, each `{ id, state, pr, tests, reason, due }`: `state` is done, waiting,
 * late, partial or unknown. `today` is `YYYY-MM-DD`.
 */
export function releasesStepsOf(release, facts, today) {
  const v = release.version;
  const line = releasesLine(v);
  const patch = releasesIsPatch(v);
  const [major, minor] = releasesSemver(v);
  const ga = release.dates?.tentativeRelease || '';
  const cf = release.dates?.codeFreeze || '';
  const dash = facts.repos.dashboard;
  const own = `release-${ line }`;
  const rancherTag = facts.tag('rancher', v);
  const tagged = rancherTag && !rancherTag.isPrerelease ? releasesDay(rancherTag.publishedAt) : '';
  // Steps 5 and 6 are due two business days after the later of the planned GA and the rancher tag (Marcelo,
  // 2026-12-04): a release that slipped is not blamed twice, its GA diamond already says so. `since` names that day.
  const releaseDay = tagged ? (ga > tagged ? ga : tagged) : '';
  const since = releaseDay ? { day: releaseDay, what: releaseDay === tagged ? 'tag' : 'GA' } : null;
  const afterGa = releaseDay ? releasesAddBusinessDays(releaseDay, 2) : '';
  // The earliest steps 5 and 6 can be due: two business days after the release day, or after GA when the tag is not known.
  const lastDue = afterGa || (ga ? releasesAddBusinessDays(ga, 2) : '');
  const untagged = rancherTag === undefined ? { state: 'unknown', due: lastDue, reason: 'The rancher tags could not be read.' } : { state: 'waiting', reason: 'Waits for the release.' };
  const steps = {};
  const bm = facts.bm;
  const at = (c) => c?.branches || {};
  const parsed = (c) => !!c?.branches;
  const unknownPr = (repo) => ({ repo, state: 'unknown' });
  // Whether the history read reaches back to `day`: the file's whole history, or a first commit read on or before it.
  const bmReaches = (day) => facts.complete.bm || !day || releasesDay(bm?.[0]?.committedDate) <= day;
  // The commit at `i` made a change only if the commit before it is known not to have: a first commit read (of a
  // history that does not reach the file's first) or one after a file that did not parse could be later than the change.
  const bmPr = (i, branch) => ((i === 0 && !facts.complete.bm) || (i > 0 && !parsed(bm[i - 1])) ? unknownPr(dash) : releasesPrFor(bm[i], branch, dash));
  const latest = bm ? bm.at(-1)?.branches || null : null;
  let freezeAt = -1;

  // Step 1: the commit that froze this release's line (and master, for a minor) at this version.
  if (bm) {
    const frozen = (c) => at(c)[own]?.version === v && at(c)[own]?.codeFreeze === true && (patch || at(c).master?.codeFreeze === true);

    freezeAt = bm.findIndex((c, i) => frozen(c) && !(i > 0 && frozen(bm[i - 1])));
  }

  // Step 2 (a minor): master moved past the release and unfrozen (or the next minor already cut), and the branch.
  if (!patch) {
    const reopened = latest && releasesRaised(latest.master?.version, v) && (latest.master?.codeFreeze === false || !!latest[`release-${ major }.${ minor + 1 }`]);

    if (!bm || !latest || !facts.branches) {
      steps['2'] = { state: 'unknown', due: ga, reason: 'branches-metadata.json or the release branches could not be read.' };
    } else if (!reopened) {
      steps['2'] = releasesWhenMissing(ga, today, `Master is not reopened past ${ v } yet.`);
    } else {
      const i = bm.findIndex((c, k) => k > freezeAt && releasesRaised(at(c).master?.version, v) && at(c).master?.codeFreeze === false);
      const pr = i >= 0 ? bmPr(i, 'master') : facts.complete.bm ? { repo: dash, state: 'applied' } : unknownPr(dash);

      steps['2'] = facts.branches.has(own) ? { state: 'done', pr } : { state: 'partial', pr, reason: `Master is reopened for ${ latest.master.version }, but the ${ own } branch does not exist.` };
    }
  }

  // Step 5: after the freeze, the line unfrozen and bumped past the release in one commit.
  if (!bm || !latest) {
    steps['5'] = { state: 'unknown', due: lastDue, reason: 'branches-metadata.json could not be read.' };
  } else {
    const i = bm.findIndex((c, k) => k > freezeAt && releasesRaised(at(c)[own]?.version, v) && at(c)[own]?.codeFreeze === false);
    const now = latest[own];

    if (i >= 0) {
      steps['5'] = { state: 'done', pr: bmPr(i, 'master') };
    } else if (freezeAt >= 0 && now?.version === v && now.codeFreeze === false) {
      steps['5'] = { state: 'partial', reason: `The freeze on ${ own } is lifted, but its milestone is not bumped past ${ v }.` };
    } else if (freezeAt >= 0 && releasesRaised(now?.version, v) && now.codeFreeze === true) {
      steps['5'] = { state: 'partial', reason: `${ own }'s milestone is bumped to ${ now.version }, but its code freeze is still on.` };
    } else if (freezeAt < 0 && !bmReaches(cf || ga)) {
      steps['5'] = { state: 'unknown', due: lastDue, reason: 'The history read does not reach back to its code freeze.' };
    } else {
      steps['5'] = releaseDay ? { ...releasesWhenMissing(afterGa, today, `${ own } is not lifted and bumped past ${ v }.`), since } : untagged;
    }
  }

  if (!bm) {
    steps['1'] = { state: 'unknown', due: cf, reason: 'branches-metadata.json could not be read.' };
  } else if (freezeAt >= 0) {
    steps['1'] = { state: 'done', pr: bmPr(freezeAt, 'master') };
  } else if (steps['2']?.state === 'done' || steps['5'].state === 'done') {
    // Steps 2 and 5 lift the freeze on purpose: either one done means the freeze happened, by a commit not read.
    steps['1'] = { state: 'done', pr: unknownPr(dash), reason: `Shown by step ${ steps['2']?.state === 'done' ? 2 : 5 }.` };
  } else if (!bmReaches(cf)) {
    steps['1'] = { state: 'unknown', due: cf, reason: 'The history read does not reach back to its code freeze.' };
  } else if (bm.some((c) => !parsed(c))) {
    steps['1'] = { state: 'unknown', due: cf, reason: 'A branches-metadata.json commit in the history read did not parse, and the freeze may be in it.' };
  } else {
    steps['1'] = releasesWhenMissing(cf, today, `${ own } is not frozen at ${ v }${ patch ? '' : ', with master' }.`);
  }

  if (!patch) {
    // Step 3: rancher's ui-dashboard-index on release/v<line>.
    const s3 = facts.step3(line);

    if (s3 === undefined) {
      steps['3'] = { state: 'unknown', due: ga, reason: `rancher's release/v${ line } could not be read.` };
    } else if (s3?.line?.includes(`dashboard/release-${ line }/index.html`)) {
      steps['3'] = { state: 'done', pr: releasesPrFor({ oid: s3.oid, associatedPullRequests: { nodes: facts.step3Prs(line) } }, `release/v${ line }`, facts.repos.rancher) };
    } else {
      steps['3'] = releasesWhenMissing(ga, today, s3 ? `ui-dashboard-index on release/v${ line } does not point at release-${ line }.` : `rancher has no release/v${ line } branch yet.`);
    }

    // Steps 4: CURRENT_RANCHER_VERSION at this line or above, up-only, on master and on the release branch. The pull
    // request is the newest commit that wrote this line's literal, when the history read reaches the one before it.
    for (const [id, branch] of [['4m', 'master'], ['4r', own]]) {
      const history = facts.versionJs(branch);
      const value = releasesDocsVersion(history?.[0]?.text);
      const literal = new RegExp(`CURRENT_RANCHER_VERSION\\s*=\\s*['"]${ line.replace('.', '\\.') }['"]`);

      if (history === undefined) {
        steps[id] = { state: 'unknown', due: ga, reason: `version.js on ${ branch } could not be read.` };
      } else if (value && (value[0] > major || (value[0] === major && value[1] >= minor))) {
        const set = history.findIndex((c, i) => literal.test(c.text || '') && !literal.test(history[i + 1]?.text || ''));
        const reached = facts.complete.vj(history);
        const pr = set >= 0 && (set < history.length - 1 || reached) ? releasesPrFor(history[set], branch, dash) : reached ? { repo: dash, state: 'applied' } : unknownPr(dash);

        steps[id] = { state: 'done', pr };
      } else {
        steps[id] = releasesWhenMissing(ga, today, history ? `version.js on ${ branch } is not at ${ line } yet.` : `There is no ${ branch } branch yet.`);
      }
    }
  }

  // Step 6: every released version in its list or lists, at some point of versions.yaml's history.
  if (!facts.vy) {
    steps['6'] = { state: 'unknown', due: lastDue, reason: 'versions.yaml could not be read.' };
  } else if (release.versions.some((x) => facts.tag('rancher', x.version) === undefined)) {
    steps['6'] = { state: 'unknown', due: lastDue, reason: 'The rancher tags could not be read.' };
  } else {
    const files = facts.vy.map((c) => ({ c, ...releasesVersionsYaml(c.text) }));
    const min = files.at(-1)?.min;
    const released = release.versions.filter((x) => facts.tag('rancher', x.version));
    const needed = released.filter((x) => !min || releasesCompare(`v${ min.join('.') }.0`, `${ releasesLine(x.version) }.0`.replace(/^/, 'v')) <= 0);
    const missing = [];
    let satisfied = 0;

    for (const x of needed) {
      const value = x.version.replace(/^v/, '');

      for (const list of releasesTargetLists(x.category)) {
        if (files.some((f) => f.lists[list].includes(value))) {
          satisfied++;
        } else {
          missing.push(`${ value } (${ list })`);
        }
      }
    }
    // The pull request is the one that finished the step: the first commit by which every pair had been listed (or,
    // while some are missing, the newest that listed one). versions.yaml keeps only each line's newest patch, so a
    // pair counts once any commit listed it.
    const wanted = needed.flatMap((x) => releasesTargetLists(x.category).map((list) => [list, x.version.replace(/^v/, '')]));
    const seen = new Set();
    let finished = null;
    let latestListed = null;

    for (const f of files) {
      const before = seen.size;

      for (const [list, value] of wanted) {
        if (f.lists[list].includes(value)) {
          seen.add(`${ list } ${ value }`);
        }
      }
      latestListed = seen.size > before ? f : latestListed;
      finished = finished || (wanted.length && seen.size === wanted.length ? f : null);
    }
    const by = finished || latestListed;
    // A pair first seen in the oldest commit read may have been listed earlier, by a commit not read.
    const firstRead = by && by === files[0] && !facts.complete.vy;
    const pr = by && !firstRead ? releasesPrFor(by.c, 'main', facts.repos.dynamicContent) : firstRead ? unknownPr(facts.repos.dynamicContent) : { repo: facts.repos.dynamicContent, state: 'applied' };
    // versions.yaml drops a line's older patches, so a pair missing from a history that starts after the release may
    // have been listed and dropped before it.
    const reaches = facts.complete.vy || !releaseDay || releasesDay(files[0]?.c?.committedDate) <= releaseDay;

    if (!released.length) {
      steps['6'] = releaseDay ? { ...releasesWhenMissing(afterGa, today, 'No version of it has a rancher tag.'), since } : untagged;
    } else if (!missing.length) {
      steps['6'] = { state: 'done', pr };
    } else if (!reaches) {
      steps['6'] = { state: 'unknown', due: lastDue, reason: `The versions.yaml history read starts after the release, so ${ missing.join(', ') } may have been listed before it.` };
    } else if (satisfied) {
      steps['6'] = { state: 'partial', pr, reason: `versions.yaml does not list ${ missing.join(', ') }.` };
    } else {
      steps['6'] = releaseDay ? { ...releasesWhenMissing(afterGa, today, `versions.yaml does not list ${ missing.join(', ') }.`), since } : untagged;
    }
  }

  return RELEASES_STEPS
    .filter((s) => RELEASES_REQUIRED[patch ? 'patch' : 'minor'].includes(s.id))
    .map((s) => {
      const step = steps[s.id];
      const pr = step.pr || null;

      return {
        ...s,
        number: s.id.replace(/[mr]$/, ''),
        name:   s.name.replace('<line>', line),
        what:   s.what.replace(/<line>/g, line),
        ...step,
        pr,
        tests: pr?.number && pr.repo === dash ? releasesTestsOf(facts.tests[pr.number]) : null,
      };
    });
}

// ── versions, milestones and the release's status ──────────────────────────────────────────────

/** An image is fresh when its newest push is no older than 24 hours before the release (the console's regDot). */
function releasesFresh(date, releasedAt) {
  return Date.parse(date) >= Date.parse(releasedAt) - 24 * 3_600_000;
}

/**
 * Each version the release ships, with its tags and three images, and `problems`: what fails once the release day
 * has passed. A Prime image is asked of a version whose label names Prime and a Docker Hub one of a version whose
 * label names Community (Marcelo, 2026-12-04); an image still being read is Unknown, never a problem.
 */
export function releasesVersionsOf(release, facts, today) {
  const ga = release.dates?.tentativeRelease || '';
  const due = !!ga && today > ga;
  const images = facts.images || {};

  return release.versions.map((x) => {
    const line = releasesLine(x.version);
    const rancher = facts.tag('rancher', x.version);
    const dashboard = facts.tag('dashboard', x.version);
    const releasedAt = rancher?.publishedAt || '';
    const lists = releasesTargetLists(x.category);
    const wantsPrime = lists.includes('prime');
    // Docker Hub carries only the community head build, which stops once a line is Prime only (Marcelo, 2026-12-04).
    const wantsHub = lists.includes('community');
    const image = (name, read, date) => {
      if (!releasedAt) {
        return { name, state: rancher === undefined ? 'unknown' : 'waiting', date: '' };
      }
      if (read === undefined || read === null || read.exists === null || (read.exists === true && !date)) {
        return { name, state: 'unknown', date: '', tag: read?.tag || '' };
      }
      if (read.exists === false || !date) {
        return {
          name, state: 'missing', date: '', tag: read.tag || '',
        };
      }

      return {
        name, state: releasesFresh(date, releasedAt) ? 'fresh' : 'stale', date, tag: read.tag || '',
      };
    };
    const hub = wantsHub ? image('Docker Hub', images.hub?.[line], images.hub?.[line]?.date) : { name: 'Docker Hub', state: 'skipped', date: '' };
    const staging = image('Staging', images.staging?.[line], images.staging?.[line]?.date);
    const prime = wantsPrime ? image('Prime', images.prime?.[x.version], images.prime?.[x.version]?.created) : { name: 'Prime', state: 'skipped', date: '' };
    const problems = [];

    if (due && rancher === null) {
      problems.push({ kind: 'tag', repo: 'rancher', text: `${ x.version } has no rancher tag.` });
    }
    if (due && dashboard === null) {
      problems.push({ kind: 'tag', repo: 'dashboard', text: `${ x.version } has no dashboard tag.` });
    }
    for (const img of due ? [hub, staging, prime] : []) {
      const word = img.name === 'Staging' ? 'staging' : img.name;

      if (img.state === 'missing' && img.name === 'Staging' && img.tag) {
        // The staging chart index names the line's newest build; that build's image is not in the registry.
        problems.push({ kind: 'image', image: img.name, text: `${ x.version }'s newest staging build, ${ img.tag }, has no image in the staging registry.` });
      } else if (img.state === 'missing') {
        problems.push({ kind: 'image', image: img.name, text: `${ x.version } has no ${ word } image.` });
      } else if (img.state === 'stale') {
        problems.push({ kind: 'image', image: img.name, text: `${ x.version }'s ${ word } image was last pushed more than a day before the release.` });
      }
    }
    // What the version's checks could not read, once the release is due: before its GA nothing about it can be wrong.
    const unknown = due && (rancher === undefined || dashboard === undefined || [hub, staging, prime].some((img) => img.state === 'unknown'));

    return {
      version: x.version, category: x.category, line, rancher, dashboard, releasedAt, hub, staging, prime, problems, unknown,
    };
  });
}

/**
 * The release's dated milestones, each `{ key, short, name, date, state, proof }`: passed, upcoming, late or
 * unknown. Code freeze is passed with step 1 and GA with the tags; feature complete, bug complete and the RC cut
 * have no proof among the console's facts, so they are passed once their day is over (and `checked: false` says so).
 * GA is Unknown when a tag could not be read, never Late.
 */
export function releasesMilestonesOf(release, steps, facts, today) {
  const step1 = steps.find((s) => s.id === '1');
  const rancher = facts.tag('rancher', release.version);
  const dashboard = facts.tag('dashboard', release.version);
  const released = !!rancher && !rancher.isPrerelease;
  const tagged = released && !!dashboard;
  const unread = rancher === undefined || (released && dashboard === undefined);

  return RELEASES_MILESTONES.filter((m) => release.dates?.[m.key]).map((m) => {
    const date = release.dates[m.key];
    let state = date < today ? 'passed' : 'upcoming';
    let proof = null;
    let checked = false;

    if (m.key === 'codeFreeze') {
      checked = true;
      proof = step1?.state === 'done' ? step1.pr : null;
      state = step1?.state === 'done' ? 'passed' : step1?.state === 'unknown' && date < today ? 'unknown' : date < today ? 'late' : 'upcoming';
    } else if (m.key === 'tentativeRelease') {
      checked = true;
      proof = rancher || dashboard ? { rancher, dashboard } : null;
      state = tagged ? 'passed' : date >= today ? 'upcoming' : unread ? 'unknown' : 'late';
    }

    return {
      ...m, date, state, proof, checked, lateBy: state === 'late' ? releasesDaysBetween(date, today) : 0,
    };
  });
}

/**
 * Whether a step that could not be read matters yet: once its day has passed (or when it has none). One not due yet
 * cannot be late, so it does not make the release Unknown.
 */
export function releasesUnknownDue(step, today) {
  return step.state === 'unknown' && (!step.due || today > step.due);
}

/**
 * The release's status, the chips' words: done (every required step done), planned (none of its dates has come),
 * behind (something is late), at-risk (a step is partial or a version check fails), unknown (nothing known is wrong,
 * but something could not be read, so it cannot be called on track) or on-track.
 */
export function releasesStatusOf(release, steps, milestones, versions, today) {
  const first = Object.values(release.dates || {}).filter(Boolean).sort()[0] || '';

  if (steps.every((s) => s.state === 'done')) {
    return 'done';
  }
  if (!first || today < first) {
    return 'planned';
  }
  if (steps.some((s) => s.state === 'late') || milestones.some((m) => m.state === 'late')) {
    return 'behind';
  }
  if (steps.some((s) => s.state === 'partial') || versions.some((x) => x.problems.length)) {
    return 'at-risk';
  }
  if (steps.some((s) => releasesUnknownDue(s, today)) || milestones.some((m) => m.state === 'unknown') || versions.some((x) => x.unknown)) {
    return 'unknown';
  }

  return 'on-track';
}

/**
 * The active release: the earliest in version order that is not finished (the console's rule). A release whose
 * status could not be read and whose GA has passed is not taken for unfinished: with GitHub down every release is
 * Unknown, and the page then opens on the one whose GA is still to come rather than the oldest it knows.
 */
export function releasesActiveOf(checked, today = '') {
  return checked.find((c) => c.status !== 'done' && !(c.status === 'unknown' && (c.release.dates?.tentativeRelease || '') < today)) || null;
}

/** Everything the page says about one release. */
export function releasesCheck(release, facts, today) {
  const steps = releasesStepsOf(release, facts, today);
  const milestones = releasesMilestonesOf(release, steps, facts, today);
  const versions = releasesVersionsOf(release, facts, today);
  const status = releasesStatusOf(release, steps, milestones, versions, today);

  return {
    release, steps, milestones, versions, status, attention: releasesAttentionOf(release, steps, milestones, versions, status, facts, today),
  };
}

/** Every known release, checked, oldest first. */
export function releasesCheckAll(answer, today) {
  const facts = releasesFacts(answer);

  return releasesKnown(answer).map((r) => releasesCheck(r, facts, today));
}

// ── what needs attention ───────────────────────────────────────────────────────────────────────

const RELEASES_FILES = {
  1:    (repos) => `https://github.com/${ repos.dashboard }/blob/master/branches-metadata.json`,
  2:    (repos) => `https://github.com/${ repos.dashboard }/blob/master/branches-metadata.json`,
  3:    (repos, line) => `https://github.com/${ repos.rancher }/blob/release/v${ line }/pkg/settings/setting.go`,
  '4m': (repos) => `https://github.com/${ repos.dashboard }/blob/master/shell/config/version.js`,
  '4r': (repos, line) => `https://github.com/${ repos.dashboard }/blob/release-${ line }/shell/config/version.js`,
  5:    (repos) => `https://github.com/${ repos.dashboard }/blob/master/branches-metadata.json`,
  6:    (repos) => `https://github.com/${ repos.dynamicContent }/blob/main/rancher/versions.yaml`,
};

/** Where a step's evidence is: its pull request, else the file it changes. */
export function releasesStepHref(step, repos, line) {
  return step.pr?.url || RELEASES_FILES[step.id]?.(repos, line) || '';
}

/** Where a version's tag is, or the repository's releases when there is none. */
export function releasesTagHref(repos, repo, version) {
  return `https://github.com/${ repo === 'rancher' ? repos.rancher : repos.dashboard }/releases${ version ? `/tag/${ version }` : '' }`;
}

/** Docker Hub's page for a line's head tag. */
export function releasesHubHref(line) {
  return `https://hub.docker.com/r/rancher/rancher/tags?name=v${ line }-head`;
}

/**
 * The failed checks, one line each with its link (`{ text, href, step }`, `step` the id of the step it is about), late
 * first, and the one sentence the panel leads with: the first of them, else "Every step is done.", what could not be
 * read once it is due, or "Nothing is due yet.". `step` is the step the sentence is about, so the panel says it once.
 */
export function releasesAttentionOf(release, steps, milestones, versions, status, facts, today) {
  const repos = facts.repos;
  const line = releasesLine(release.version);
  const lines = [];
  const ga = milestones.find((m) => m.key === 'tentativeRelease');

  for (const s of steps.filter((x) => x.state === 'late')) {
    // Say the day it was due and what that day counts from: GA is drawn right above, and steps 5 and 6 may count from a
    // later tag.
    const when = s.since
      ? `was due ${ releasesShort(s.due) }, 2 business days after ${ s.since.what === 'tag' ? `the ${ releasesShort(s.since.day) } tag` : `its GA, ${ releasesShort(s.since.day) }` }`
      : `was due ${ releasesShort(s.due) }, its ${ s.id === '1' ? 'code freeze' : 'GA' }`;

    lines.push({ text: `Step ${ s.number || s.id } (${ s.name }) ${ when }: ${ s.reason }`, href: releasesStepHref(s, repos, line), step: s.id });
  }
  if (ga?.state === 'late') {
    const rancher = facts.tag('rancher', release.version);

    lines.push({
      text: `${ release.version } is ${ ga.lateBy } day${ ga.lateBy === 1 ? '' : 's' } past its GA, ${ releasesShort(ga.date) }, without ${ rancher && !rancher.isPrerelease ? 'a dashboard tag' : 'a rancher release tag' }.`,
      href: releasesTagHref(repos, rancher && !rancher.isPrerelease ? 'dashboard' : 'rancher', ''),
    });
  }
  for (const s of steps.filter((x) => x.state === 'partial')) {
    lines.push({ text: `Step ${ s.number || s.id } (${ s.name }) is partly done: ${ s.reason }`, href: releasesStepHref(s, repos, line), step: s.id });
  }
  for (const x of versions) {
    for (const p of x.problems) {
      const href = p.kind === 'tag' ? releasesTagHref(repos, p.repo, '') : p.image === 'Docker Hub' ? releasesHubHref(x.line) : '';

      lines.push({ text: p.text, href });
    }
  }
  // What could not be read leads only once it is due: before then it cannot be late.
  const unknownStep = steps.find((s) => releasesUnknownDue(s, today));
  const unknownVersion = versions.find((x) => x.unknown);
  let sentence = lines[0]?.text || '';
  let step = lines[0]?.step || '';

  if (!sentence && status === 'done') {
    sentence = 'Every step is done.';
  } else if (!sentence && unknownStep) {
    sentence = `Step ${ unknownStep.number || unknownStep.id } (${ unknownStep.name }) could not be checked: ${ unknownStep.reason }`;
    step = unknownStep.id;
  } else if (!sentence && ga?.state === 'unknown') {
    sentence = `Whether ${ release.version } is tagged could not be read, so its GA could not be checked.`;
  } else if (!sentence && unknownVersion) {
    sentence = `Some of ${ unknownVersion.version }'s tags or images could not be read.`;
  } else if (!sentence) {
    sentence = 'Nothing is due yet.';
  }

  return { sentence, lines, step };
}
