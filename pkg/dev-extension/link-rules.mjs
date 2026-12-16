/**
 * How Next up connects an issue to the pull requests that do its work: the special rules, in one place (the person,
 * 2026-12-01: "how we connect issues to PRs should mostly be special rules"). Each repository says it its own way, so
 * the rules are named and listed here rather than spread through the code that applies them.
 *
 * LINK RULES - when a pull request is an issue's (the person, 2026-12-01: "just consider Fixes #NNN and Related Issue"):
 *   closes         the pull request closes it: "Fixes #n" (GitHub's closingIssuesReferences, or its Development box),
 *                  whoever wrote it - a teammate's, a bot's backport (dev-api myWorkIssueShow `closingPrs`). GitHub
 *                  links none for a pull request into a release branch, so there its description's own words count:
 *                  a closing keyword and the issue (dev-api my-work-queue.mjs myWorkClosingIssues, the person,
 *                  2026-12-09: "consider the PR message"). The bot's merged backport rancher/dashboard#19992 says
 *                  "Fixes #19862"; the master PR its first line names ("port PR #19987") is not #19862's. Only into a
 *                  branch other than the repository's default (myWorkIntoRelease): one into the default that GitHub
 *                  does not link was unlinked on purpose. Not a line a port copied from the pull request it ports
 *                  (myWorkPortOf) when that one closes the issue itself: rancher/dashboard#15104, a port of #14858,
 *                  repeats its "Fixes #14857". The person's own such pull request names its issue from it only
 *                  without a Related Issue, the repository's own convention
 *   related-issue  the pull request names it under a "Related Issue" heading (Harvester's template), or an "Issue" or
 *                  "Which issue(s) this PR fixes" one (Longhorn's); dev-api my-work-queue.mjs myWorkRelatedIssue reads
 *                  the whole description - of an open PR in the queue, and of each PR on the issue's timeline,
 *                  whoever wrote it (myWorkIssuePrs `related`): merged, the issue's code is done - a teammate's
 *                  Harvester PR counts as their "Fixes" one would
 * Nothing else: a pull request that only mentions an issue is not its (rancher/dashboard#13946, an epic, came off the
 * list because a merged PR mentioned it). The issue's timeline is where its PRs are found, not why they count.
 *
 * TRACK RULES - what an issue needs before nothing is left for the person:
 *   code           every issue: a merged pull request in a repository that is not a docs one
 *   docs           an issue labelled require/doc as well: a merged pull request in a docs repository (harvester/docs,
 *                  longhorn/website)
 *
 * BOARD RULE - with QA: an issue whose board says QA has it (a QA_COLUMNS column on any of its boards) has its code
 *   done, whoever wrote it - a teammate's fix, a bot's backport (harvester/harvester#11247: outsider987's PR and
 *   mergify's backport, Ready For Testing). The board is the team's word on where an issue is.
 *
 * A track is `new` with no pull request, `ongoing` with an open one, `done` once one is merged; a closed, unmerged one
 * counts for nothing. Next up draws a track that is not done as one card: code as the issue's card (New work) or its
 * pull request's (Development), docs as a "Docs:" card (New doc) or the docs pull request's (Documentation). The docs
 * follow the code: a New doc card only once the code's pull request is open or merged. So an issue with require/doc
 * can be on the list twice, once a track. Pure, for tests/link-rules.test.mjs.
 */

const lower = (v) => String(v || '').toLowerCase();

export const LINK_RULES = [
  { id: 'closes', says: 'The pull request closes the issue ("Fixes #n", or linked from its Development box), or, into a release branch where GitHub links none (a backport), its description says so in a line not copied from the pull request it ports' },
  { id: 'related-issue', says: 'The pull request names the issue under a "Related Issue" heading (Harvester), or an "Issue" one (Longhorn)' },
];

/** Whether one of an issue's timeline pull requests is its by the link rules: it closes it, or names it as its Related Issue. */
export function linksIssue(pr) {
  return !!(pr?.closes || pr?.related);
}

/** The repositories a docs pull request is in. */
export const DOCS_REPOS = ['harvester/docs', 'longhorn/website'];

/** The label that says an issue needs its docs as well as its code. */
export const DOCS_LABEL = 'require/doc';

/** Whether a repository is a docs one. */
export function isDocsRepo(repo) {
  return DOCS_REPOS.includes(lower(repo));
}

/**
 * The board columns that say QA has an issue, the code done: Harvester's and Longhorn's sprints (Ready For Testing,
 * Testing), and the UI Project Board's columns after Review (QA Blocked, To Test, QA Working, QA Review, Done), in each
 * of which the code is merged and QA has it, or it is finished. By name, whatever the board.
 */
export const QA_COLUMNS = ['ready for testing', 'testing', 'qa blocked', 'to test', 'qa working', 'qa review', 'done'];

/** Whether any of an issue's boards (dev-api myWorkBoardsOf: `projectStatus`, and its `boards`) has it with QA. */
export function withQa(issue) {
  const status = issue?.projectStatus;

  return [...(status?.boards || []), status].some((b) => QA_COLUMNS.includes(lower(b?.name).trim()));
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
 * `{ repo, number, url, state: 'OPEN', merged: false, mine: true }` each, from the queue's own pull requests (`mine`).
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
      repo: lower(pr.repo), number: Number(pr.number), url: pr.url || '', state: 'OPEN', merged: false, mine: true,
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

  for (const pr of [...(issue?.prs || []).filter(linksIssue), ...(issue?.closingPrs || []), ...(openByIssue.get(key) || [])]) {
    const id = `${ lower(pr?.repo) }#${ Number(pr?.number) }`;

    if (pr?.number && !seen.has(id)) {
      seen.set(id, { ...pr, repo: lower(pr.repo) });
    } else if (pr?.mine && seen.has(id)) {
      // The person's own, from their open pull requests, though the issue's links named it first.
      seen.set(id, { ...seen.get(id), mine: true });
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
  // With QA, the code is done whoever wrote it (the board rule).
  if (out.code?.state === 'new' && withQa(issue)) {
    out.code = { ...out.code, state: 'done', board: true };
  }

  return out;
}
