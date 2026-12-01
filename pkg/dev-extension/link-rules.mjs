/**
 * How Next up connects an issue to the pull requests that do its work: the special rules, in one place (the person,
 * 2026-12-01: "how we connect issues to PRs should mostly be special rules"). Each repository says it its own way, so
 * the rules are named and listed here rather than spread through the code that applies them.
 *
 * LINK RULES - when a pull request is an issue's:
 *   closes         the pull request closes it: "Fixes #n" (GitHub's closingIssuesReferences, or its Development box)
 *   related-issue  the pull request names it under a "Related Issue" heading (Harvester's template; dev-api
 *                  my-work-queue.mjs myWorkRelatedIssue reads the whole description)
 *   timeline       one of the person's own pull requests references it, open or merged: GitHub's cross-reference on
 *                  the issue's timeline, whatever the template calls it (dev-api myWorkIssuePrs)
 *
 * TRACK RULES - what an issue needs before nothing is left for the person:
 *   code           every issue: a merged pull request in a repository that is not a docs one
 *   docs           an issue labelled require/doc as well: a merged pull request in a docs repository (harvester/docs)
 *
 * A track is `new` with no pull request, `ongoing` with an open one, `done` once one is merged; a closed, unmerged one
 * counts for nothing. Next up draws a track that is not done as one card: code as the issue's card (New work) or its
 * pull request's (Development), docs as a "Docs:" card (New doc) or the docs pull request's (Documentation). The docs
 * follow the code: a New doc card only once the code's pull request is open or merged. So an issue with require/doc
 * can be on the list twice, once a track. Pure, for tests/link-rules.test.mjs.
 */

const lower = (v) => String(v || '').toLowerCase();

export const LINK_RULES = [
  { id: 'closes', says: 'The pull request closes the issue ("Fixes #n", or linked from its Development box)' },
  { id: 'related-issue', says: 'The pull request names the issue under a "Related Issue" heading' },
  { id: 'timeline', says: 'One of your pull requests references the issue, open or merged' },
];

/** The repositories a docs pull request is in. */
export const DOCS_REPOS = ['harvester/docs'];

/** The label that says an issue needs its docs as well as its code. */
export const DOCS_LABEL = 'require/doc';

/** Whether a repository is a docs one. */
export function isDocsRepo(repo) {
  return DOCS_REPOS.includes(lower(repo));
}

export const TRACK_RULES = [
  {
    id: 'code', says: 'Every issue needs its code: a merged pull request outside the docs repositories', applies: () => true, holds: (repo) => !isDocsRepo(repo),
  },
  {
    id: 'docs', says: `An issue labelled ${ DOCS_LABEL } needs its docs too: a merged pull request in ${ DOCS_REPOS.join(', ') }`, applies: (issue) => (issue?.labels || []).some((l) => lower(l) === DOCS_LABEL), holds: isDocsRepo,
  },
];

/**
 * The pull requests the person's open ones say are an issue's (the closes and related-issue rules), by `owner/name#n`:
 * `{ repo, number, url, state: 'OPEN', merged: false }` each, from the queue's own pull requests (`mine`).
 */
export function openPrsByIssue(mine = []) {
  const out = new Map();

  for (const pr of mine || []) {
    const issue = pr?.issue?.number ? pr.issue : pr?.relatedIssue;

    if (!issue?.number) {
      continue;
    }
    const at = /github\.com\/([^/]+\/[^/]+)\/issues\/(\d+)/i.exec(String(issue.url || ''));
    const key = at ? `${ lower(at[1]) }#${ Number(at[2]) }` : `${ lower(pr.repo) }#${ Number(issue.number) }`;

    out.set(key, [...(out.get(key) || []), {
      repo: lower(pr.repo), number: Number(pr.number), url: pr.url || '', state: 'OPEN', merged: false,
    }]);
  }

  return out;
}

/** A track's state from its pull requests: `done` once one is merged, `ongoing` with an open one, else `new`. */
export function trackState(prs = []) {
  if (prs.some((p) => p?.merged)) {
    return 'done';
  }

  return prs.some((p) => lower(p?.state) === 'open') ? 'ongoing' : 'new';
}

/**
 * An assigned issue's tracks: `{ code, docs }`, each `{ state, prs }` (the docs one null when the issue does not need
 * docs). Its pull requests are the timeline's (`issue.prs`, the queue's) and the open ones that say they are its
 * (`openByIssue`, openPrsByIssue), each in the track its repository holds.
 */
export function issueTracks(issue, openByIssue = new Map()) {
  const key = `${ lower(issue?.repo) }#${ Number(issue?.number) }`;
  const seen = new Map();

  for (const pr of [...(issue?.prs || []), ...(openByIssue.get(key) || [])]) {
    const id = `${ lower(pr?.repo) }#${ Number(pr?.number) }`;

    if (pr?.number && !seen.has(id)) {
      seen.set(id, { ...pr, repo: lower(pr.repo) });
    }
  }
  const prs = [...seen.values()];
  const out = { code: null, docs: null };

  for (const rule of TRACK_RULES) {
    if (rule.applies(issue)) {
      const held = prs.filter((p) => rule.holds(p.repo));

      out[rule.id] = { state: trackState(held), prs: held };
    }
  }

  return out;
}
