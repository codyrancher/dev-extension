/**
 * My Work's GitHub queue, as dev-api serves it (step B4b of the data-model refactor, proposed-model.md
 * step 16): what is waiting on the person, grouped by their part in it, with what a row draws.
 *
 * Until B4b the page asked GitHub for this itself, with the person's own token: five searches every
 * thirty seconds while My Work was open, the same searches again for another view, and a board-status query
 * beside them. dev-api already asked GitHub the same four questions every three minutes - the events
 * poll's sets (automation-events.mjs, watchQueries) - so the two kept separate answers to "what was I
 * asked to review", read on separate clocks with separate tokens. Now there is one answer: the poll's
 * own searches decide who is in which section, the poll's whole read of each item carries the fields
 * a row draws (`myWorkShow`, kept on the item's snapshot as `show`), and the route assembles them
 * (`myWorkQueue`). What the poll does not ask - the repository's unassigned issues and the board
 * statuses of the assigned ones - is read here as the page read it, and held five minutes.
 *
 * The pickers (a repository's collaborators, a search of GitHub's users, a repository's releases),
 * the tracker's named issues and the few live reads a page still needs (a pull request's description
 * as it is this moment, its files, its head's checks) are here too, each cached as its use allows,
 * so the page needs no GitHub token for any of them.
 *
 * Pure but for `myWorkReads`, a factory over the two calls it is given, so `node --test` reaches all
 * of it (tests/refactor-stepB4b.test.mjs). Inlined into server.mjs by gen-dev-api.mjs: every top-level
 * name starts with `myWork`/`MY_WORK` so it cannot meet one of the server's.
 */

/** The shape of GET /my-work/queue; a page that does not know it says so rather than drawing it wrong. */
export const MY_WORK_QUEUE_SHAPE = 1;

/**
 * Which fields an item's `show` was built with. An item held with an older one is read whole on the
 * next poll (`myWorkShowStale`), which is how the items held before B4b got theirs.
 */
// 2 (2026-11-27): `mergeState`, which every held row needs read once more to have.
// 3 (2026-11-27): `reviewedAt` from the person's own reviews, and `myReviewState`.
// 4 (2026-12-01): `reviews`, each reviewer's latest review, and `relatedIssue`, a "Related Issue" section's issue.
// 5 (2026-12-01): an issue's `prs`, the person's own pull requests that reference it, open or merged.
// 6 (2026-12-01): a pull request's `milestone` (and its Url and Due), and the milestone of the issue it closes.
// 7 (2026-12-01): a "Related Issue"'s milestone on `relatedIssue` (myWorkRelatedMilestones), read by the poll.
// 8 (2026-12-01): an issue's `labelColors`, each label's GitHub color.
// 9 (2026-12-01): the board status of a pull request's issue (`board` on `issue` and `relatedIssue`), and Longhorn's
// "Issue" heading read as a related issue.
// 10 (2026-12-01): Longhorn's "Issue" heading as GitHub's bodyText has it, without its #s.
// 11 (2026-12-01): an issue's `linkedPrs` (0.3.878's closedByPullRequestsReferences count), read for the held ones too.
// 12 (2026-12-01): an issue's `closingPrs`, each pull request that closes it and whether it merged, whoever wrote it
//    (rancher/dashboard#20010: closed by a bot's backport the person's fix workspace never knew of).
// 13 (2026-12-01): a pull request's `labels`, and its issue's (`labels` on `issue` and `relatedIssue`), for the
//    Workbench's views (workbench-views.mjs: a PR's card is in the view its issue is).
// 14 (2026-12-01): each of an issue's timeline pull requests says whether it names the issue under its Related Issue
//    heading (`related`), beside whether it closes it (`closes`): only those two link a PR to an issue (the person:
//    "just consider Fixes #NNN and Related Issue"), never a mention (rancher/dashboard#13946, an epic a merged PR mentioned).
// 15 (2026-12-01): `related` from every issue under the heading (myWorkRelatedIssues), not only the first.
// 16 (2026-12-01): an issue's timeline PRs by anyone that link it (a teammate's Related Issue PR), each with `mine`;
//    one linked from the issue's Development box (a ConnectedEvent) `closes` it.
// 17 (2026-12-01): `related` from the issues listed under the heading, not a sentence's (rancher/rancher#57632's epic).
// 18 (2026-12-02): `heardAt`/`heardBy`, the latest comment by someone other than the person, on a PR and an issue: what
//    wakes a card snoozed for a reason (snooze-reasons.mjs).
// 19 (2026-12-03): `heardText`, that comment in one short line, said where the card comes back from Snoozed.
// 20 (2026-12-03): a bot's comment is not heard (a CI retry note brought a snoozed card back).
// 21 (2026-12-03): a bot by GitHub's own word (the author's __typename), whatever its login (Mergify's merge-queue note).
// 22 (2026-12-03): `heardText` without headings, its paragraphs joined with " · ".
// 23 (2026-12-09): an issue's timeline PR `closes` it also when its description says so in GitHub's words
//    (myWorkClosingIssues), which GitHub links for no PR into a release branch: the bot's merged backports
//    (rancher/dashboard#19992, "Fixes #19862"); and the person's own such PR names its `issue` from it.
// 24 (2026-12-09): that only for a pull request into a branch other than its repository's default (`baseRefName`,
//    `defaultBranchRef`), and never for a line a port copied from the pull request it ports when that one closes the
//    issue itself (myWorkPortOf); the person's own PR's description names its issue only without a Related Issue;
//    each linked pull request's `closedAt`, so one linked long after it closed does not wake a snoozed card.
// 25 (2026-12-24): `changesBy`, whose change request is their latest verdict, those asked to look again included: GitHub's
//    decision stays "changes requested" until they review again (rancher/dashboard#20199, asked again and still a card).
export const MY_WORK_SHOW_VERSION = 25;

/** The four searches, in the order their sections are drawn. The poll's `workspace` set is not one. */
export const MY_WORK_SETS = ['assigned', 'requested', 'reviewed', 'authored'];

/**
 * The queue's sets after a poll's searches: each as its search gave it, or, for a search GitHub did not answer
 * (`failed`: a field it answered null, or a page it cut off), the set as it was. A search that errored is not a search
 * that found nothing: taken as one, it emptied My Work until the next poll (2026-12-01, the poll after a restart).
 */
export function myWorkMembers(previous = {}, { order = {}, failed = [] } = {}) {
  return Object.fromEntries(MY_WORK_SETS.map((set) => [set, failed.includes(set) ? (Array.isArray(previous?.[set]) ? previous[set] : []) : (order[set] || [])]));
}

/** The repository the unassigned pool is read from: `no:assignee` means nothing on its own. */
export const MY_WORK_POOL_REPO = 'rancher/dashboard';

/** The pool and the board statuses, held this long: the poll does not ask for them. */
export const MY_WORK_SIDE_MS = 5 * 60_000;

/** A side read that failed is asked again sooner than one that answered. */
export const MY_WORK_SIDE_RETRY_MS = 60_000;

/** The poll runs every three minutes; one this much older than its last answer has stopped. */
export const MY_WORK_LATE_MS = 10 * 60_000;

/** The pickers change when people join a team or a release ships: ten minutes is fresh enough. */
export const MY_WORK_PICKER_MS = 10 * 60_000;

/** The tracker's named issues: a minute, as long as a page's poll of them was. */
export const MY_WORK_TRACKED_MS = 60_000;

/** How many of each list a page shows; the pool was asked for a hundred and still is. */
export const MY_WORK_POOL_PAGE = 100;

/**
 * What the poll's whole read of a pull request adds for the queue, beside what its events need.
 *
 * Every field the page's own query asked for (github.ts before B4b, PR_FRAGMENT) that the poll's
 * query did not already carry: the decision, the closing issue, the size, the description's first
 * part, the reviews by author, and the head commit's checks one by one - under an alias, because the
 * poll's own `commits(last: 30)` is what its push events are read from, and a hundred checks on each
 * of thirty commits would be most of a query's budget. No backticks: this lives in a template literal.
 */
export const MY_WORK_PR_FIELDS = `
    reviewDecision mergeStateStatus changedFiles additions deletions bodyText
    repository { defaultBranchRef { name } }
    milestone { title url dueOn }
    closingIssuesReferences(first: 1) { nodes { number url milestone { title url dueOn } } }
    myWorkLabels: labels(first: 10) { nodes { name color } }
    latestReviews(first: 20) { nodes { author { login } state submittedAt } }
    latestOpinionatedReviews(first: 10) { nodes { author { login } state } }
    myWorkHead: commits(last: 1) {
      nodes {
        commit {
          committedDate
          statusCheckRollup {
            state
            contexts(first: 100) {
              totalCount
              nodes {
                __typename
                ... on CheckRun { name conclusion startedAt completedAt checkSuite { workflowRun { databaseId url } } }
                ... on StatusContext { context state createdAt }
              }
            }
          }
        }
      }
    }`;

/**
 * A milestone as the rows carry it, flat beside the rest as an issue's always was: `{ milestone, milestoneUrl,
 * milestoneDue }`, each '' when there is none (Next up draws it on every card, the person, 2026-12-01).
 */
export function myWorkMilestone(m) {
  return { milestone: String(m?.title || ''), milestoneUrl: String(m?.url || ''), milestoneDue: String(m?.dueOn || '') };
}

/**
 * And of an issue: its milestone, its labels' colors (under an alias: automation-events.mjs's own `labels` is the
 * poll's, pinned), and when it became the person's - which only the timeline records,
 * filtered to the one event type and read from the end, since the last assignment is the one that
 * counts. An issue older than the timeline has none and reads as unknown rather than as the epoch.
 * And how many open pull requests GitHub links to it (closing keywords, or the Development box), so
 * First steps never offers to start a fix that already has one (the fresh-install test, W1). The count
 * comes with an issue's next whole read: an issue held from before it reads as none.
 */
export const MY_WORK_ISSUE_FIELDS = `
    milestone { title url dueOn }
    myWorkLabels: labels(first: 10) { nodes { name color } }
    timelineItems(last: 20, itemTypes: [ASSIGNED_EVENT]) { nodes { ... on AssignedEvent { createdAt assignee { ... on User { login } } } } }
    myWorkRefs: timelineItems(last: 20, itemTypes: [CROSS_REFERENCED_EVENT, CONNECTED_EVENT]) {
      nodes {
        ... on CrossReferencedEvent { willCloseTarget source { ... on PullRequest { number url state merged closedAt baseRefName author { login } repository { nameWithOwner defaultBranchRef { name } } bodyText } } }
        ... on ConnectedEvent { subject { ... on PullRequest { number url state merged closedAt baseRefName author { login } repository { nameWithOwner defaultBranchRef { name } } bodyText } } }
      }
    }
    closedByPullRequestsReferences(first: 5, includeClosedPrs: false) { totalCount nodes { number url state merged closedAt repository { nameWithOwner } } }`;

/** One issue as the pool and the tracker draw it. */
const MY_WORK_ISSUE_ROW = `
          number title url createdAt
          repository { nameWithOwner }
          labels(first: 10) { nodes { name } }
          milestone { title url dueOn }`;

/**
 * Work nobody has picked up, in the repository this product is for, newest first: the page's own
 * search before B4b, word for word, read here and held MY_WORK_SIDE_MS.
 */
export const MY_WORK_POOL_QUERY = `query MyWorkPool($issues: Int!) {
  unassigned: search(query: "repo:${ MY_WORK_POOL_REPO } is:open is:issue no:assignee archived:false sort:created-desc", type: ISSUE, first: $issues) {
    nodes { ... on Issue { ${ MY_WORK_ISSUE_ROW } comments { totalCount } } }
  }
}`;

/**
 * Where each assigned issue sits on its project board. A query of its own, as it was in the page:
 * board fields need the read:project scope, and GitHub fails a whole query for a token without it -
 * asked separately, a missing scope costs the one column.
 */
export const MY_WORK_BOARDS_QUERY = `query MyWorkBoards($issues: Int!) {
  issues: search(query: "is:open is:issue assignee:@me archived:false", type: ISSUE, first: $issues) {
    nodes {
      ... on Issue {
        number
        repository { nameWithOwner }
        projectItems(first: 5) {
          nodes {
            project { title url }
            fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { name color } }
          }
        }
      }
    }
  }
}`;

/** Named issues of one repository, aliased into one query: the tracker's followed issues. */
export function myWorkTrackedQuery(numbers) {
  const fields = numbers.map((n) => `i${ Number(n) }: issue(number: ${ Number(n) }) { ...tracked }`).join('\n    ');

  return `fragment tracked on Issue {
  ${ MY_WORK_ISSUE_ROW } state
}
query MyWorkTracked($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    ${ fields }
  }
}`;
}

const myWorkNodes = (conn) => (Array.isArray(conn?.nodes) ? conn.nodes.filter(Boolean) : []);
const myWorkSame = (a, b) => !!a && !!b && String(a).toLowerCase() === String(b).toLowerCase();

/**
 * A comment in one short line, for the note on a card back from Snoozed: what it quotes, its code, its images, its
 * HTML comments and its links' targets left out, at most 160 characters, cut at a word.
 */
export function myWorkExcerpt(body) {
  // A heading, or a line that is bold and nothing else, is a template's label ("Title"), not what was said; paragraphs
  // are joined with " · " so two of them do not run together (the design review's fifth round).
  const text = String(body || '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/```[\s\S]*?```/g, ' [code] ')
    .split(/\n\s*\n/)
    .map((para) => para.split('\n').filter((line) => !/^\s*>/.test(line) && !/^\s*#+\s/.test(line) && !/^\s*(\*\*|__)[^*_]+(\*\*|__)\s*:?\s*$/.test(line)).join(' ').trim())
    .filter(Boolean)
    .join(' · ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' [image] ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\*\*|__|[`*]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  return text.length > 160 ? `${ text.slice(0, 160).replace(/\s+\S*$/, '') }…` : text;
}

/**
 * A bot: GitHub says so (the author is a Bot), else stage-derive.mjs isBot's rule by login (the page's), with Copilot and
 * Mergify. Its comments are CI and tooling notes, never a person moving the work, so they wake no snoozed card (a
 * github-actions "Auto-Retry Failed Run" and a Mergify merge-queue note did).
 */
const myWorkBot = (author) => author?.__typename === 'Bot' || /\[bot\]$|-bot$/i.test(author?.login || '') || /^(github-actions|dependabot|codecov|renovate|copilot|mergify)/i.test(author?.login || '');

/** The latest comment by a person other than the person, its time, author, link and words ('' each for none): what wakes a card snoozed for a reason (snooze-reasons.mjs). */
const myWorkHeard = (node, me) => {
  const last = myWorkNodes(node?.comments).filter((c) => c?.createdAt && !myWorkSame(c.author?.login, me) && !myWorkBot(c.author)).pop();

  return {
    heardAt: String(last?.createdAt || ''), heardBy: String(last?.author?.login || ''), heardUrl: String(last?.url || ''), heardText: myWorkExcerpt(last?.body),
  };
};

/**
 * The head commit's checks, one per name: its latest attempt. GitHub's rollup lists superseded runs
 * beside their re-runs, so counting the raw list reports failures that no longer exist.
 */
function myWorkLatestContexts(rollup) {
  const latest = new Map();

  for (const context of myWorkNodes(rollup?.contexts)) {
    const name = context.name || context.context || '';
    const at = context.completedAt || context.startedAt || context.createdAt || '';
    const seen = latest.get(name);

    if (!seen || at >= seen.at) {
      latest.set(name, { at, context });
    }
  }

  return [...latest.values()].map((entry) => entry.context);
}

/** How a check run, or a status, that did not pass ended. STARTUP_FAILURE is a workflow file GitHub could not start. */
const MY_WORK_FAILED = ['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'STARTUP_FAILURE'];

/**
 * `{state, failing, pending, total}` of a head commit's rollup, or null where GitHub has none. The
 * state is worked out from the deduplicated counts, not taken from the rollup, whose verdict lags
 * for a status re-posted green after a red - the page's rule before B4b, kept.
 */
export function myWorkChecks(rollup) {
  if (!rollup) {
    return null;
  }
  const contexts = myWorkLatestContexts(rollup);
  let failing = 0;
  let pending = 0;

  for (const context of contexts) {
    const outcome = context.__typename === 'CheckRun' ? context.conclusion : context.state;

    // ACTION_REQUIRED is a run that waits for somebody to approve it, so nothing has been checked yet.
    if (!outcome || outcome === 'PENDING' || outcome === 'ACTION_REQUIRED') {
      pending += 1;
    } else if (MY_WORK_FAILED.includes(outcome)) {
      failing += 1;
    }
  }

  return {
    state: failing ? 'FAILURE' : pending ? 'PENDING' : 'SUCCESS', failing, pending, total: contexts.length,
  };
}

/** The workflow runs behind the failing checks, once each: one rerun covers every failed job in a run. */
export function myWorkRuns(rollup) {
  const runs = new Map();

  for (const context of myWorkLatestContexts(rollup)) {
    const failed = context.__typename === 'CheckRun' && MY_WORK_FAILED.includes(context.conclusion);
    const run = context.checkSuite?.workflowRun;

    if (failed && run?.databaseId) {
      runs.set(run.databaseId, { id: run.databaseId, url: run.url });
    }
  }

  return [...runs.values()];
}

/**
 * The person's own review of a pull request: `{ submittedAt, state }`, '' when they never submitted one.
 * Read from its reviews (the poll's own `reviews(last: 20)`), not `latestReviews` alone, which leaves out a reviewer
 * asked again after their review (rancher/security-ui-exts#867: approved, re-requested, and taken for never reviewed).
 * Not a read of its own: `reviews(last: 100)` on every PR of a batch made GitHub time the poll out (504, 0.3.864). `submittedAt` is
 * their last review of any kind; `state` the last that took a side (APPROVED, CHANGES_REQUESTED or
 * DISMISSED), else COMMENTED, as GitHub's own decision counts it. A pending review is not submitted.
 */
/**
 * The issue a pull request's "Related Issue" section names, `{ number, url }`, or null: Harvester's PR template asks for
 * one there instead of a "Fixes #n" (harvester/harvester-ui-extension#1216: "Related Issue" then
 * "harvester/harvester#12118"). Read from the whole description, as the section often starts past what `body` keeps:
 * a link to an issue, an `owner/name#n`, or a `#n` of the pull request's own repository, on the heading's line or the
 * next three.
 */
export function myWorkRelatedIssue(text, repo = '') {
  const lines = String(text || '').split(/\r?\n/);
  // Harvester's "Related Issue", and Longhorn's "### Issue" and "Which issue(s) this PR fixes" (2026-12-01).
  // A line that is only the heading: GitHub's bodyText drops the #s, so "### Issue" arrives as "Issue".
  const at = lines.findIndex((l) => /^\s*#*\s*related issues?\b/i.test(l) || /^\s*#*\s*(?:issues?|which issues?(?:\(s\))? this pr fixes)\s*:?\s*$/i.test(l));

  if (at < 0) {
    return null;
  }
  const near = lines.slice(at, at + 4).join('\n').replace(/^\s*#*\s*(?:related issues?(\(s\))?|issues?|which issues?(?:\(s\))? this pr fixes)\s*:?/i, '');
  const link = /https?:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)/i.exec(near);

  if (link) {
    return { number: Number(link[2]), url: `https://github.com/${ link[1] }/issues/${ link[2] }` };
  }
  const named = /(?:^|[\s(])([\w.-]+\/[\w.-]+)#(\d+)\b/.exec(near);

  if (named) {
    return { number: Number(named[2]), url: `https://github.com/${ named[1] }/issues/${ named[2] }` };
  }
  const own = /(?:^|[\s(])#(\d+)\b/.exec(near);

  return own && repo ? { number: Number(own[1]), url: `https://github.com/${ repo }/issues/${ own[1] }` } : null;
}

/**
 * Every issue a description lists under its Related Issue heading (Harvester's "Related Issue(s)", Longhorn's and
 * rancher/rancher's "Issue", "Which issue(s) this PR fixes"), in order, once each: a link, `owner/name#n`, or `#n` in
 * `repo`. Read from the heading to the template's next heading, at most 8 lines (2026-12-01: a PR that names two issues
 * names both). Listed, not mentioned: a line counts when it is only references once its bullet and a label are taken
 * off ("- `flag`: <link>", "#5, #6", "Issue longhorn/longhorn#1"); a sentence under the heading does not
 * (rancher/rancher#57632's "Part of the epic <link>." named the epic, which the PR is not the fix of).
 */
export function myWorkRelatedIssues(text, repo = '') {
  const lines = String(text || '').split(/\r?\n/);
  const at = lines.findIndex((l) => /^\s*#*\s*\**\s*related issues?\b/i.test(l) || /^\s*#*\s*(?:issues?|which issues?(?:\(s\))? this pr fixes)\s*:?\s*$/i.test(l));

  if (at < 0) {
    return [];
  }
  const next = /^\s*#*\s*\**\s*(?:problem|solution|test plan|what this pr does|special notes|additional (?:documentation|context)|occurred changes|areas or cases|screenshots?|checklist|technical notes)\b/i;
  const section = [lines[at].replace(/^\s*#*\s*\**\s*(?:related issues?(\(s\))?|issues?|which issues?(?:\(s\))? this pr fixes)\s*\**\s*:?/i, '')];

  for (const line of lines.slice(at + 1, at + 9)) {
    if (next.test(line)) {
      break;
    }
    section.push(line);
  }
  const found = new Map();
  const add = (owner, n) => {
    const url = `https://github.com/${ owner }/issues/${ Number(n) }`;

    if (!found.has(url.toLowerCase())) {
      found.set(url.toLowerCase(), { number: Number(n), url });
    }
  };
  const ref = /https?:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)|(?:^|[\s(,])([\w.-]+\/[\w.-]+)#(\d+)\b|(?:^|[\s(,])#(\d+)\b/g;

  // A list line: its bullet, a short label before a colon, and a leading word (Issue, Fixes, Related to) taken off.
  const listed = (line) => line.replace(/^\s*(?:[-*+]|\d+\.)\s+/, '')
    .replace(/^[^:]{0,60}:\s*(?=https?:\/\/github\.com|[\w.-]+\/[\w.-]+#\d|#\d)/, '')
    .replace(/^\s*(?:issues?|fixes|closes|resolves|related(?:\s+to)?)\b\s*:?\s*/i, '');

  for (const line of section) {
    const text = listed(line);

    // Only references, commas and "and" left: a list of issues; any other word: a sentence, which names no issue.
    if (!text.trim() || text.replace(ref, ' ').replace(/[\s,;&.]+|\band\b/gi, '') !== '') {
      continue;
    }
    for (const m of text.matchAll(ref)) {
      if (m[1]) {
        add(m[1], m[2]);
      } else if (m[3]) {
        add(m[3], m[4]);
      } else if (m[5] && repo) {
        add(repo, m[5]);
      }
    }
  }

  return [...found.values()];
}

/**
 * The issues a description closes in GitHub's words, `{ number, url }` each, in order, once each: close, closes,
 * closed, fix, fixes, fixed, resolve, resolves or resolved, in any case, an optional colon, then `#n` in `repo`,
 * `owner/name#n`, or the issue's link, each with its own keyword. GitHub links these only for a pull request into the
 * default branch; one into a release branch (every backport) is linked by its description here. A reference without a
 * keyword closes nothing, so the port bot's "automated request to port PR #n" names no issue.
 */
export function myWorkClosingIssues(text, repo = '') {
  const found = new Map();
  const keyword = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?[ \t]+(?:https?:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)|([\w.-]+\/[\w.-]+)#(\d+)|#(\d+))\b/gi;

  for (const m of String(text || '').matchAll(keyword)) {
    const owner = m[1] || m[3] || (m[5] ? repo : '');
    const url = `https://github.com/${ owner }/issues/${ Number(m[2] || m[4] || m[5]) }`;

    if (owner) {
      found.set(url.toLowerCase(), { number: Number(m[2] || m[4] || m[5]), url });
    }
  }

  return [...found.values()];
}

/**
 * Whether a pull request is into a branch other than its repository's default (a release branch: every backport), the
 * one case GitHub links no issue to on purpose; false when either branch is unknown.
 */
export function myWorkIntoRelease(pr) {
  const base = String(pr?.baseRefName || '');
  const main = String(pr?.repository?.defaultBranchRef?.name || '');

  return !!base && !!main && base !== main;
}

/**
 * The pull requests a description says it ports, `owner/name#n` lowercase each: the port bot's "automated request to
 * port PR #n" and Mergify's "automatic backport of pull request #n", `#n` in `repo`.
 */
export function myWorkPortOf(text, repo = '') {
  const port = /\b(?:port PR|backport of pull request)[ \t]+([\w.-]+\/[\w.-]+)?#(\d+)\b/gi;

  return [...String(text || '').matchAll(port)].filter((m) => m[1] || repo).map((m) => `${ String(m[1] || repo).toLowerCase() }#${ Number(m[2]) }`);
}

export function myWorkMyReview(node, me = '') {
  if (!me) {
    return null;
  }
  const own = [...myWorkNodes(node?.reviews), ...myWorkNodes(node?.latestReviews)]
    .filter((r) => myWorkSame(r?.author?.login, me) && r.submittedAt && r.state !== 'PENDING')
    .sort((a, b) => (Date.parse(a.submittedAt) || 0) - (Date.parse(b.submittedAt) || 0));

  if (!own.length) {
    return null;
  }
  const sided = own.filter((r) => ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(r.state));

  return { submittedAt: own[own.length - 1].submittedAt, state: (sided[sided.length - 1] || own[own.length - 1]).state || '' };
}

/**
 * What a row draws of one item that the poll's snapshot does not already keep, from the poll's whole
 * read of it (`node`) as `me`. Kept on the snapshot as `show` and carried until the item is read again.
 */
export function myWorkShow(node, me = '') {
  if (node?.__typename === 'PullRequest') {
    const rollup = myWorkNodes(node.myWorkHead)[0]?.commit?.statusCheckRollup || null;
    const commits = myWorkNodes(node.commits).map((c) => c.commit).filter(Boolean);
    const talk = myWorkNodes(node.comments);
    const mine = myWorkMyReview(node, me);
    const closing = myWorkNodes(node.closingIssuesReferences)[0];
    const related = myWorkRelatedIssue(node.bodyText, node.repository?.nameWithOwner || '');
    // The issue the person's own pull request's description closes (myWorkClosingIssues), where GitHub links none (one
    // into a release branch) and its repository's own Related Issue names none, so its card says which issue it is.
    const described = !related && myWorkIntoRelease(node) && myWorkSame(node.author?.login, me) ? myWorkClosingIssues(node.bodyText, node.repository?.nameWithOwner || '')[0] : null;

    return {
      v:              MY_WORK_SHOW_VERSION,
      author:         String(node.author?.login || ''),
      createdAt:      String(node.createdAt || ''),
      reviewDecision: String(node.reviewDecision || ''),
      // Whether it can merge as it stands: DIRTY is a conflict with the base, BEHIND is stale (Next up).
      mergeState:     String(node.mergeStateStatus || ''),
      // The issue it closes, with that issue's milestone: the plan's, which a pull request often does not repeat.
      issue:          closing ? { number: Number(closing.number), url: String(closing.url || ''), ...myWorkMilestone(closing.milestone) } : (described ? { ...described, described: true, ...myWorkMilestone(null) } : null),
      // Its own labels (the Workbench's views); its issue's come with its board (myWorkIssueBoards).
      labels:         myWorkNodes(node.myWorkLabels).map((l) => String(l?.name || '')).filter(Boolean),
      ...myWorkMilestone(node.milestone),
      stat:           node.changedFiles === undefined || node.changedFiles === null
        ? null
        : { files: node.changedFiles || 0, added: node.additions || 0, removed: node.deletions || 0 },
      checks:         myWorkChecks(rollup),
      runs:           myWorkRuns(rollup),
      // When its head was committed, for "pushed since my review" without counting comments.
      pushedAt:       String(myWorkNodes(node.myWorkHead)[0]?.commit?.committedDate || commits[commits.length - 1]?.committedDate || ''),
      reviewedAt:     String(mine?.submittedAt || ''),
      myReviewState:  String(mine?.state || ''),
      commentedAt:    String(talk[talk.length - 1]?.createdAt || ''),
      ...myWorkHeard(node, me),
      reviewers:      myWorkNodes(node.reviewRequests).map((r) => String(r.requestedReviewer?.login || r.requestedReviewer?.name || '')).filter(Boolean),
      // Each reviewer's latest review (Next up's reviewers): who approved, who asked for changes, who commented.
      reviews:        myWorkNodes(node.latestReviews).map((r) => ({ login: String(r.author?.login || ''), state: String(r.state || ''), at: String(r.submittedAt || '') })).filter((r) => r.login),
      // Whose change request stands, asked again or not: `reviews` leaves out a reviewer who is asked now.
      changesBy:      myWorkNodes(node.latestOpinionatedReviews).filter((r) => r.state === 'CHANGES_REQUESTED').map((r) => String(r.author?.login || '')).filter(Boolean),
      relatedIssue:   related,
      // Enough to tell a description from the absence of one, which is all anything reads of it.
      body:           String(node.bodyText || '').slice(0, 1000),
    };
  }
  const assigned = myWorkNodes(node?.timelineItems).filter((e) => myWorkSame(e?.assignee?.login, me));

  return {
    v:            MY_WORK_SHOW_VERSION,
    prs:          myWorkIssuePrs(node, me),
    createdAt:    String(node?.createdAt || ''),
    labels:       myWorkNodes(node?.labels).slice(0, 10).map((l) => String(l.name || '')).filter(Boolean),
    // Each label's GitHub color (hex, no #), for Next up's label pills (2026-12-01).
    labelColors:  Object.fromEntries(myWorkNodes(node?.myWorkLabels).filter((l) => l.name).map((l) => [String(l.name), String(l.color || '')])),
    milestone:    String(node?.milestone?.title || ''),
    milestoneUrl: String(node?.milestone?.url || ''),
    milestoneDue: String(node?.milestone?.dueOn || ''),
    ...myWorkHeard(node, me),
    assignedAt:   assigned.length ? String(assigned[assigned.length - 1].createdAt || '') : '',
    linkedPrs:    Number(node?.closedByPullRequestsReferences?.totalCount) || 0,
    // The pull requests that close it, open or merged, whoever wrote them (link-rules.mjs "closes").
    closingPrs:   myWorkNodes(node?.closedByPullRequestsReferences).filter((p) => Number(p?.number) > 0).map((p) => ({
      repo: String(p.repository?.nameWithOwner || '').toLowerCase(), number: Number(p.number), url: String(p.url || ''), state: String(p.state || ''), merged: !!p.merged, closedAt: String(p.closedAt || ''),
    })),
  };
}

/**
 * The person's own pull requests that reference an issue, `{ repo, number, url, state, merged, closes }` each, open or
 * merged: GitHub's cross-references on the issue's timeline (and a pull request linked from its Development box),
 * whatever the repository's template calls the link - "Fixes #n", Harvester's "Related Issue", a plain link. Read from
 * the issue's side because a merged pull request is no longer in the person's open ones, while its issue can stay open
 * (Harvester's QA closes it after testing): harvester/harvester#12135 and harvester-ui-extension#1263.
 */
export function myWorkIssuePrs(node, me = '') {
  const seen = new Map();
  const target = String(node?.url || '').toLowerCase();
  const closesHere = (pr) => !!target && myWorkClosingIssues(pr?.bodyText, String(pr?.repository?.nameWithOwner || '')).some((i) => i.url.toLowerCase() === target);
  // The pull requests on this timeline that close the issue themselves, by GitHub's link or their own words: a port's
  // copy of one's closing line (port-pr.yaml leaves its link form; Mergify and older ports copy it whole) is theirs.
  const originals = new Set(myWorkNodes(node?.myWorkRefs).map((ref) => [ref, ref?.source || ref?.subject])
    .filter(([ref, pr]) => pr?.number && (ref.willCloseTarget || ref.subject || closesHere(pr)))
    .map(([, pr]) => `${ String(pr.repository?.nameWithOwner || '').toLowerCase() }#${ Number(pr.number) }`));

  for (const ref of myWorkNodes(node?.myWorkRefs)) {
    const pr = ref?.source || ref?.subject;
    const repo = String(pr?.repository?.nameWithOwner || '');

    if (!pr?.number || !repo) {
      continue;
    }
    const key = `${ repo.toLowerCase() }#${ Number(pr.number) }`;
    const was = seen.get(key);

    // Whether it names this issue under its Related Issue heading (Harvester's, Longhorn's), among however many it names.
    const named = myWorkRelatedIssues(pr.bodyText, repo).some((i) => i.url.toLowerCase() === target);
    // "Fixes #n" (GitHub's willCloseTarget), linked from the issue's Development box (a ConnectedEvent's subject), or
    // closed by its description's own words where GitHub links nothing (a pull request into a release branch), unless
    // those words are the ported pull request's, which closes the issue itself.
    const described = myWorkIntoRelease(pr) && closesHere(pr) && !myWorkPortOf(pr.bodyText, repo).some((k) => originals.has(k));
    const closes = !!ref.willCloseTarget || !!ref.subject || described || !!was?.closes;
    const mine = !!me && myWorkSame(pr.author?.login, me);

    // The person's own PRs, and anyone's that is the issue's by the link rules (a teammate's Related Issue PR counts
    // the moment it merges); somebody else's mention is not kept.
    if (!mine && !closes && !(target && named) && !was) {
      continue;
    }

    seen.set(key, {
      repo,
      number:   Number(pr.number),
      url:      String(pr.url || ''),
      state:    String(pr.state || ''),
      merged:   !!pr.merged,
      // When it closed or merged ('' while open), so one linked long after does not wake a snoozed card (snooze-reasons.mjs).
      closedAt: String(pr.closedAt || ''),
      closes,
      related:  (!!target && named) || !!was?.related,
      mine:     mine || !!was?.mine,
    });
  }

  return [...seen.values()];
}

/** At most this many "Related Issue" milestones read in one query: a poll reads a handful of pull requests again. */
export const MY_WORK_RELATED_MAX = 40;

/**
 * The milestone of the issue each pull request read this poll names under "Related Issue" (Harvester's template, which
 * GitHub does not link, so the pull request's query cannot reach it), put on its show's `relatedIssue` flat as an
 * issue row's: Next up draws the plan's milestone on every card (the person, 2026-12-01). One query by url
 * (`resource`), an alias each, for the pull requests in `ids` only; `read(query)` is the poll's graphqlPartial. A read
 * that fails leaves the shows as they were, and the issue's milestone is read again with its pull request.
 */
export async function myWorkRelatedMilestones(items, ids, read) {
  const urls = [...new Set(ids.map((id) => items[id]?.show?.relatedIssue?.url).filter((u) => /^https:\/\/github\.com\/[^/]+\/[^/]+\/issues\/\d+$/.test(u || '')))].slice(0, MY_WORK_RELATED_MAX);

  if (!urls.length) {
    return;
  }
  let data;

  try {
    data = (await read(`query { ${ urls.map((u, i) => `r${ i }: resource(url: ${ JSON.stringify(u) }) { ... on Issue { milestone { title url dueOn } } }`).join(' ') } }`))?.data;
  } catch {
    return;
  }
  const byUrl = Object.fromEntries(urls.map((u, i) => [u, data?.[`r${ i }`]]));

  for (const id of ids) {
    const show = items[id]?.show;
    const answer = byUrl[show?.relatedIssue?.url];

    if (answer) {
      items[id] = { ...items[id], show: { ...show, relatedIssue: { ...show.relatedIssue, ...myWorkMilestone(answer.milestone) } } };
    }
  }
}

/** How many items a batch the poll could not read whole is read again in: about a quarter of its DETAIL_BATCH. */
export const MY_WORK_NODES_RETRY = 7;

/**
 * One batch of the poll's whole reads, as `{ nodes, notFound, unread }`: `nodes` in the batch's order, null where
 * nothing came back (left as it was, and read again next poll); `notFound` the indexes GitHub said do not exist;
 * `unread` how many came back with nothing. `read(ids)` is the query's call (graphqlPartial).
 *
 * A batch GitHub could not answer - a 5xx, or a 2xx with no nodes, which is what a reply cut off mid-body parses to
 * (external-services-api reads a body that is not JSON as {}) - is read again once in chunks of MY_WORK_NODES_RETRY.
 * Twenty-five pull requests heavy with reviews took GitHub ~29s and came back cut off, every poll, so their `show`
 * stayed stale after 0.3.865 while the poll said ok; in sevens each answered in ~5s. The query is not made heavier.
 */
export async function myWorkNodesRead(read, ids, { chunk = MY_WORK_NODES_RETRY } = {}) {
  const none = (part) => ({ nodes: part.map(() => null), notFound: new Set() });
  const once = async(part) => {
    let answer;

    try {
      answer = await read(part);
    } catch (e) {
      // GitHub timed out or failed on its side: worth reading smaller. Anything else (no token, refused) is the poll's error.
      if (/^GitHub (5\d\d|undefined)\b/.test(String(e?.message || ''))) {
        return null;
      }
      throw e;
    }
    const nodes = answer?.data?.nodes;

    if (!Array.isArray(nodes) || nodes.length !== part.length) {
      return null;
    }

    return { nodes, notFound: new Set((answer.errors || []).filter((e) => e?.type === 'NOT_FOUND' && e.path?.[0] === 'nodes').map((e) => e.path[1])) };
  };
  const whole = await once(ids);
  const parts = [];

  if (whole) {
    parts.push([0, whole]);
  } else if (ids.length <= chunk) {
    parts.push([0, none(ids)]);
  } else {
    for (let i = 0; i < ids.length; i += chunk) {
      const part = ids.slice(i, i + chunk);

      parts.push([i, (await once(part)) || none(part)]);
    }
  }
  const out = { nodes: [], notFound: new Set(), unread: 0 };

  for (const [at, got] of parts) {
    got.nodes.forEach((node) => {
      out.nodes.push(node);
    });
    got.notFound.forEach((i) => out.notFound.add(at + i));
  }
  out.unread = out.nodes.filter((node, i) => !node && !out.notFound.has(i)).length;

  return out;
}

/** Whether a held item has to be read whole again for what a row draws: none kept, or an older shape. */
export function myWorkShowStale(held) {
  return held?.show?.v !== MY_WORK_SHOW_VERSION;
}

/** One issue of the pool or the tracker, in the shape the assigned issues are drawn in. */
export function myWorkIssueOf(node) {
  const repo = String(node?.repository?.nameWithOwner || '');

  return {
    key:           `${ repo }#${ node.number }`,
    number:        Number(node.number),
    url:           String(node.url || ''),
    title:         String(node.title || ''),
    repo,
    labels:        myWorkNodes(node.labels).map((l) => String(l.name || '')),
    createdAt:     String(node.createdAt || ''),
    milestone:     String(node.milestone?.title || ''),
    milestoneUrl:  String(node.milestone?.url || ''),
    milestoneDue:  String(node.milestone?.dueOn || ''),
    ...(node.state ? { state: String(node.state) } : {}),
    // Nobody's to date: these are not the person's, or not yet.
    assignedAt:    '',
    projectStatus: null,
    ...(node.comments && Number.isFinite(node.comments.totalCount) ? { comments: node.comments.totalCount } : {}),
  };
}

/**
 * The board status of each assigned issue, by `owner/name#n`: the first board with a Status set, and `boards` every
 * board's `{ project, name }` - an issue on two boards (a triage board and its team's sprint) is where either says,
 * which Next up's with-QA rule reads (link-rules.mjs, 2026-12-01).
 */
export function myWorkBoardsOf(data) {
  const found = {};

  for (const node of myWorkNodes(data?.issues)) {
    const board = myWorkBoardOf(node?.projectItems);

    if (node?.number && board) {
      found[`${ node.repository?.nameWithOwner || '' }#${ node.number }`] = board;
    }
  }

  return found;
}

/** An issue's board status from its `projectItems`: the first with a Status, and `boards` each `{ project, name, color, url }`; or null. */
export function myWorkBoardOf(projectItems) {
  const set = myWorkNodes(projectItems).filter((item) => item?.fieldValueByName?.name);
  const of = (i) => ({
    project: String(i.project?.title || ''), name: String(i.fieldValueByName.name), color: String(i.fieldValueByName.color || 'GRAY'), url: String(i.project?.url || ''),
  });

  return set.length ? { ...of(set[0]), boards: set.map(of) } : null;
}

/**
 * The board status of the issue each pull request read this poll is for - the one it closes, or names under Related
 * Issue - put on its show's `issue` and `relatedIssue` as `board` (myWorkBoardOf): the person's reviews and their own
 * pull requests, whose issues are often not theirs and so not in the boards read (2026-12-01). A query of its own, as
 * the boards read is: board fields need the read:project scope, and a token without it fails only this. Every issue,
 * MY_WORK_RELATED_MAX a query and at most MY_WORK_BOARD_READS queries (2026-12-09: the person's own pull requests'
 * descriptions name 72): GitHub's and Related Issue's first, the ones only a description names after them. A query
 * that fails leaves its issues' shows as they were.
 */
const MY_WORK_ISSUE_KEYS = ['issue', 'relatedIssue'];

/** At most this many board queries in a poll, MY_WORK_RELATED_MAX issues each. */
export const MY_WORK_BOARD_READS = 4;

export async function myWorkIssueBoards(items, ids, read) {
  const shows = ids.map((id) => items[id]?.show);
  const urls = [...new Set([
    ...shows.flatMap((show) => [show?.issue?.described ? '' : show?.issue?.url, show?.relatedIssue?.url]),
    ...shows.map((show) => (show?.issue?.described ? show.issue.url : '')),
  ].filter((u) => /^https:\/\/github\.com\/[^/]+\/[^/]+\/issues\/\d+$/.test(u || '')))].slice(0, MY_WORK_RELATED_MAX * MY_WORK_BOARD_READS);
  const byUrl = {};

  for (let at = 0; at < urls.length; at += MY_WORK_RELATED_MAX) {
    const part = urls.slice(at, at + MY_WORK_RELATED_MAX);

    try {
      const data = (await read(`query { ${ part.map((u, i) => `b${ i }: resource(url: ${ JSON.stringify(u) }) { ... on Issue { labels(first: 10) { nodes { name } } projectItems(first: 5) { nodes { project { title url } fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { name color } } } } } }`).join(' ') } }`))?.data;

      part.forEach((u, i) => {
        byUrl[u] = data?.[`b${ i }`];
      });
    } catch { /* its issues' shows keep what they had */ }
  }

  for (const id of ids) {
    const show = items[id]?.show;

    for (const key of MY_WORK_ISSUE_KEYS) {
      const answer = byUrl[show?.[key]?.url];

      if (answer) {
        // Its board, and its labels (the Workbench's views: a pull request's card is in the view its issue is).
        items[id] = { ...items[id], show: { ...items[id].show, [key]: { ...items[id].show[key], board: myWorkBoardOf(answer.projectItems), labels: myWorkNodes(answer.labels).map((l) => String(l?.name || '')).filter(Boolean) } } };
      }
    }
  }
}

/** Why the board statuses could not be read, as the page said it: a missing scope by name. */
export function myWorkBoardsError(message) {
  return /read:project/.test(String(message))
    ? 'The GitHub token needs the read:project scope to show board status.'
    : `Board status unavailable: ${ String(message || '').slice(0, 200) }`;
}

/**
 * Where the poll stands, as a word and a reason, from its status record (`auto.state.status.github`)
 * and when it last answered. `ok`; `late` (no answer for MY_WORK_LATE_MS); `failing` (its last try
 * failed, and what it says is what it last read); `waiting` (external-services-api is not answering
 * in a rollout's window); `never` (nothing read since B4b: no sets yet). Times are left out of the
 * reason on purpose: the hub pushes a path when its answer moves, and a clock in it would move it on
 * every read.
 */
export function myWorkPollState(status, polledAt, members, now = Date.now()) {
  const said = String(status?.error || status?.waiting || '').slice(0, 300);

  if (!members) {
    return { state: 'never', reason: said || 'dev-api has not read your GitHub work yet; it does within seconds of starting.' };
  }
  // `waiting` is cleared by the poll's next answer or failure, so while it is set it is the latest word.
  if (status?.waiting) {
    return { state: 'waiting', reason: String(status.waiting).slice(0, 300) };
  }
  if (status && status.ok === false) {
    return { state: 'failing', reason: said || 'GitHub could not be read.' };
  }
  const at = Date.parse(polledAt || '') || 0;

  if (!at || now - at > MY_WORK_LATE_MS) {
    return { state: 'late', reason: 'dev-api\'s GitHub poll has not answered for over ten minutes.' };
  }

  return { state: 'ok', reason: '' };
}

/**
 * GET /my-work/queue: the four searches' items, grouped as My Work draws them, with what each row
 * shows. `github` is the poll's snapshot (`auto.state.github`: items by id, `members` in each set's
 * search order, `polledAt`, `login`), `status` its status record; `pool` and `boards` the side reads
 * as `myWorkReads` holds them.
 *
 * - `reviewing`: asked to review (`requested`) then reviewed and still open (`reviewed`), each once,
 *   the request first, none of the person's own; `reviewRequested` says which search it came from.
 * - `assignedPrs`: the pull requests of `assigned` that are not the person's own, for My Work.
 * - `mine`: `authored`. `issues`: the issues of `assigned`, each with its board status.
 * - `unassigned`: the pool. `counts`: what each search said it held, for comparing with GitHub.
 * - `missing`: members drawn without their row fields (an item the poll has not read whole yet), or
 *   not drawn at all (one it could not read) - never silently fewer rows.
 */
export function myWorkQueue({
  github, status, pool = {}, boards = {}, now = Date.now(),
}) {
  const items = github?.items || {};
  const members = github?.members && typeof github.members === 'object' ? github.members : null;
  const login = String(github?.login || status?.login || '');
  let missing = 0;
  const held = (id) => {
    const s = items[id];

    if (!s) {
      missing++;

      return null;
    }
    if (myWorkShowStale(s)) {
      missing++;
    }

    return s;
  };
  const prRow = (s, requested) => {
    const show = s.show || {};

    return {
      key:            `${ s.repo }#${ s.number }`,
      number:         s.number,
      url:            s.url,
      title:          s.title,
      repo:           s.repo,
      author:         show.author || '',
      draft:          !!s.draft,
      stat:           show.stat ?? null,
      approved:       show.reviewDecision === 'APPROVED',
      reviewDecision: show.reviewDecision || '',
      mergeState:     show.mergeState || '',
      issue:          show.issue ?? null,
      checks:         show.checks ?? null,
      runs:           show.runs || [],
      createdAt:      show.createdAt || '',
      updatedAt:      s.updatedAt || '',
      pushedAt:       show.pushedAt || '',
      reviewedAt:     show.reviewedAt || '',
      myReviewState:  show.myReviewState || '',
      // Whether this row's show is of the current shape: only then are its empty reviewedAt and myReviewState a
      // "never reviewed" (Next up's start), rather than not read yet.
      fresh:          !myWorkShowStale(s),
      reviewRequested: requested,
      commentedAt:    show.commentedAt || '',
      heardAt:        show.heardAt || '',
      heardBy:        show.heardBy || '',
      heardUrl:       show.heardUrl || '',
      heardText:      show.heardText || '',
      reviewers:      show.reviewers || [],
      reviews:        show.reviews || [],
      changesBy:      show.changesBy || [],
      relatedIssue:   show.relatedIssue ?? null,
      labels:         show.labels || [],
      milestone:      show.milestone || '',
      milestoneUrl:   show.milestoneUrl || '',
      milestoneDue:   show.milestoneDue || '',
      body:           show.body || '',
    };
  };
  const ids = (set) => (Array.isArray(members?.[set]) ? members[set] : []);
  const seen = new Set();
  const reviewing = [];

  for (const [set, requested] of [['requested', true], ['reviewed', false]]) {
    for (const id of ids(set)) {
      if (seen.has(id)) {
        continue;
      }
      seen.add(id);
      const s = held(id);

      if (s && s.kind === 'pr' && !(login && myWorkSame(s.show?.author, login))) {
        reviewing.push(prRow(s, requested));
      }
    }
  }
  // Pull requests assigned to the person, not their own: My Work's "PRs assigned to me" reads them
  // beside `reviewing`. A list of their own, so what reads `reviewing` is as it was. The assigned
  // set's members not read are counted once, with the issues below.
  const assignedPrs = ids('assigned').map((id) => items[id])
    .filter((s) => s && s.kind === 'pr' && !(login && myWorkSame(s.show?.author, login)))
    .map((s) => ({ ...prRow(s, false), assigned: true }));
  const mine = ids('authored').map(held).filter((s) => s && s.kind === 'pr').map((s) => prRow(s, false));
  const issues = ids('assigned').map((id) => items[id]).filter((s) => s && s.kind === 'issue').map((s) => {
    if (myWorkShowStale(s)) {
      missing++;
    }
    const show = s.show || {};
    const key = `${ s.repo }#${ s.number }`;

    return {
      key,
      number:        s.number,
      url:           s.url,
      title:         s.title,
      repo:          s.repo,
      labels:        show.labels || s.labels || [],
      labelColors:   show.labelColors || {},
      createdAt:     show.createdAt || '',
      milestone:     show.milestone || '',
      milestoneUrl:  show.milestoneUrl || '',
      milestoneDue:  show.milestoneDue || '',
      assignedAt:    show.assignedAt || '',
      linkedPrs:     Number(show.linkedPrs) || 0,
      closingPrs:    show.closingPrs || [],
      projectStatus: boards.map?.[key] || null,
      // When anything last moved on it (Next up's "updated").
      updatedAt:     s.updatedAt || '',
      heardAt:       show.heardAt || '',
      heardBy:       show.heardBy || '',
      heardUrl:      show.heardUrl || '',
      heardText:     show.heardText || '',
      // The person's own pull requests that reference it, open or merged (myWorkIssuePrs).
      prs:           show.prs || [],
    };
  });

  missing += ids('assigned').filter((id) => !items[id]).length;

  return {
    shape:              MY_WORK_QUEUE_SHAPE,
    login,
    // When the poll last answered: not news (news.mjs), so it is carried and never pushed for itself.
    checkedAt:          github?.polledAt || null,
    poll:               myWorkPollState(status, github?.polledAt, members, now),
    counts:             Object.fromEntries(MY_WORK_SETS.map((set) => [set, Number(status?.counts?.[set] ?? ids(set).length) || 0])),
    reviewing,
    mine,
    issues,
    assignedPrs,
    unassigned:         Array.isArray(pool.list) ? pool.list : [],
    unassignedError:    pool.error || '',
    projectStatusError: boards.error || '',
    missing,
  };
}

/**
 * The reads a page used to make of GitHub with its own token, made here through external-services-api
 * and held as long as each one's use allows. `graphql(query, variables)` answers GitHub's whole body
 * (dev-api's `graphqlPartial`, as nobody in particular - the same person the poll reads as);
 * `rest(path)` answers a GET's JSON or throws (`ghRest`, as the caller). `changed` is told when a side
 * read brings something new, so the queue's topic is pushed.
 *
 * Every cache is one entry per question; an answer in flight is shared by whoever asks meanwhile.
 */
export function myWorkReads({
  graphql, rest, now = () => Date.now(), changed = () => {},
}) {
  const side = { pool: { at: 0, list: null, error: '', text: '' }, boards: { at: 0, map: null, error: '', text: '' } };
  const flights = new Map();
  const held = new Map();

  /** One answer per key at a time. */
  function once(key, fn) {
    if (!flights.has(key)) {
      flights.set(key, Promise.resolve().then(fn).finally(() => flights.delete(key)));
    }

    return flights.get(key);
  }

  /** A cached read: the answer while it is younger than `ttl`, else asked again. Failures are not held. */
  async function cached(key, ttl, fn) {
    const hit = held.get(key);

    if (hit && now() - hit.at < ttl) {
      return hit.value;
    }
    const value = await once(key, fn);

    held.set(key, { at: now(), value });
    // A long tail of one-off searches is not worth keeping: the oldest go past a couple of hundred.
    if (held.size > 200) {
      held.delete(held.keys().next().value);
    }

    return value;
  }

  async function readSide(name) {
    const entry = side[name];

    try {
      const body = await graphql(name === 'pool' ? MY_WORK_POOL_QUERY : MY_WORK_BOARDS_QUERY, { issues: MY_WORK_POOL_PAGE });

      if (body?.errors?.length) {
        throw new Error(body.errors.map((e) => e.message).join(' '));
      }
      if (name === 'pool') {
        entry.list = myWorkNodes(body?.data?.unassigned).filter((n) => n?.number).map(myWorkIssueOf);
      } else {
        entry.map = myWorkBoardsOf(body?.data);
      }
      entry.error = '';
    } catch (e) {
      entry.error = name === 'boards' ? myWorkBoardsError(e?.message || e) : `The unassigned issues could not be read: ${ String(e?.message || e).slice(0, 200) }`;
    }
    entry.at = now();
    const text = JSON.stringify([entry.list, entry.map, entry.error]);

    if (text !== entry.text) {
      entry.text = text;
      changed(name);
    }
  }

  /**
   * The pool and the boards for an answer now. Never read: read first, so a first answer is whole.
   * Stale (MY_WORK_SIDE_MS, or MY_WORK_SIDE_RETRY_MS after a failure): what is held, and read again
   * behind it - `changed` says when it lands. `force`: read again and wait, for a page's Refresh.
   */
  async function sides({ force = false } = {}) {
    const due = (entry) => force || !entry.at || now() - entry.at > (entry.error ? MY_WORK_SIDE_RETRY_MS : MY_WORK_SIDE_MS);
    const waits = [];

    for (const name of ['pool', 'boards']) {
      const entry = side[name];

      if (!due(entry)) {
        continue;
      }
      const reading = once(`side:${ name }`, () => readSide(name));

      if (force || !entry.at) {
        waits.push(reading);
      } else {
        reading.catch(() => {});
      }
    }
    await Promise.all(waits);

    return { pool: { list: side.pool.list, error: side.pool.error }, boards: { map: side.boards.map, error: side.boards.error } };
  }

  /** A board status written from here (a fix started): shown now, not at the next read. */
  function boardMoved(repo, number, status) {
    if (!status) {
      return;
    }
    side.boards.map = { ...(side.boards.map || {}), [`${ repo }#${ Number(number) }`]: status };
    side.boards.text = '';
    changed('boards');
  }

  const identity = (row, from) => ({ login: String(row?.login || ''), avatar: String(row?.avatar_url || ''), from });

  return {
    sides,
    boardMoved,
    /** Collaborators with push: the people GitHub will let be asked for a review. One page of a hundred. */
    collaborators: (repo) => cached(`collaborators:${ repo }`, MY_WORK_PICKER_MS, async() => {
      const rows = await rest(`/repos/${ repo }/collaborators?permission=push&per_page=100`);

      return (Array.isArray(rows) ? rows : []).map((r) => identity(r, 'collaborator')).filter((i) => i.login);
    }),
    /** Anyone on GitHub whose login has `q` in it. */
    users: (q, limit) => cached(`users:${ q.toLowerCase() }:${ limit }`, MY_WORK_PICKER_MS, async() => {
      const found = await rest(`/search/users?q=${ encodeURIComponent(`${ q } in:login`) }&per_page=${ limit }`);

      return (Array.isArray(found?.items) ? found.items : []).map((r) => identity(r, 'search')).filter((i) => i.login);
    }),
    /** A repository's releases, newest first, drafts left out. */
    releases: (repo, limit) => cached(`releases:${ repo }:${ limit }`, MY_WORK_PICKER_MS, async() => {
      const rows = await rest(`/repos/${ repo }/releases?per_page=${ limit }`);

      return (Array.isArray(rows) ? rows : [])
        .filter((row) => !row?.draft && row?.tag_name)
        .map((row) => ({ tag: String(row.tag_name), prerelease: !!row.prerelease, at: String(row.published_at || '') }));
    }),
    /** Named issues of one repository; one that resolves to nothing (deleted, unseen) is left out. */
    tracked: (repo, numbers) => cached(`tracked:${ repo }:${ numbers.join(',') }`, MY_WORK_TRACKED_MS, async() => {
      const [owner, name] = repo.split('/');
      const body = await graphql(myWorkTrackedQuery(numbers), { owner, name });

      if (!body?.data && body?.errors?.length) {
        throw new Error(body.errors.map((e) => e.message).join(' '));
      }

      return numbers.map((n) => body?.data?.repository?.[`i${ n }`]).filter(Boolean).map(myWorkIssueOf);
    }),
  };
}

/**
 * The GitHub GETs a page may have dev-api make live for it (GET /github/read?path=), and nothing else:
 * a pull request (its description as it is now, before a box in it is ticked; its head before a
 * merge), its files (a review's anchors), its reviews (what an approval said, on the Approved stage), and
 * a commit's check runs and combined status (a merge's last look). Answers the path to read, or '' when it
 * is not one of them.
 *
 * And, for the pull request view (2026-11-26), what GitHub's own page shows that the store does not
 * keep: the pull request's events (asked to review, marked ready, force-pushed, assigned, milestoned),
 * its review comments with the review each was written in, and a second page of check runs.
 *
 * And a repository's strata.json, for the Notes backup sheet's warning about another Rancher's notes.
 */
export function myWorkReadPath(asked) {
  const p = String(asked || '');
  const repo = '[\\w.-]+\\/[\\w.-]+';
  const paged = '(\\?per_page=\\d{1,3}(&page=\\d{1,2})?)?';
  const allowed = [
    new RegExp(`^\\/repos\\/${ repo }\\/pulls\\/\\d+$`),
    new RegExp(`^\\/repos\\/${ repo }\\/pulls\\/\\d+\\/files(\\?per_page=\\d{1,3})?$`),
    new RegExp(`^\\/repos\\/${ repo }\\/pulls\\/\\d+\\/reviews(\\?per_page=\\d{1,3})?$`),
    new RegExp(`^\\/repos\\/${ repo }\\/pulls\\/\\d+\\/comments${ paged }$`),
    new RegExp(`^\\/repos\\/${ repo }\\/issues\\/\\d+\\/events${ paged }$`),
    new RegExp(`^\\/repos\\/${ repo }\\/commits\\/[0-9a-f]{7,40}\\/check-runs${ paged }$`),
    new RegExp(`^\\/repos\\/${ repo }\\/commits\\/[0-9a-f]{7,40}\\/status$`),
    // The first fix's confirmation (onboarding P3, 3.3): the person's own profile, for the author it proposes, and
    // whether they have a fork of the repository, by its name under their login.
    /^\/user$/,
    new RegExp(`^\\/repos\\/${ repo }$`),
    // First steps' pasted link (onboarding P4, 1.4): the issue or pull request, for its kind and whether it is open.
    new RegExp(`^\\/repos\\/${ repo }\\/issues\\/\\d+$`),
    // The Notes backup sheet (the fresh-install test, N3): whose notes a repository holds, before a backup goes there.
    new RegExp(`^\\/repos\\/${ repo }\\/contents\\/strata\\.json$`),
  ];

  return p.length < 300 && !p.includes('..') && allowed.some((re) => re.test(p)) ? p : '';
}

/**
 * The side reads and the pickers, one `myWorkReads` per person (multi-user P2.9): `make(person)` makes a person's on
 * their first read, with calls that read as them, and `of(person)` answers it. So the pool, the boards and every held
 * answer are each person's own: a private issue one person's token read, or the collaborators of a repository only
 * they can list, are never another's answer from the cache. With no person there is no token to read with, so
 * nothing private is held under ''.
 */
export function myWorkReadsBy(make) {
  const each = new Map();

  return (person) => {
    const key = String(person?.owner || '');

    if (!each.has(key)) {
      each.set(key, make(person));
    }

    return each.get(key);
  };
}

/** Why a person with no GitHub token has an empty queue: the page reads it as its Connect GitHub line (pm B6). */
export const MY_WORK_NO_TOKEN = 'No GitHub token is set for you.';

/**
 * The queue of a person with no GitHub token: the usual answer, every list empty, with MY_WORK_NO_TOKEN as its
 * reason. Never an answer of another shape, which the page would call unavailable rather than offer Connect GitHub.
 */
export function myWorkQueueTokenless(now = Date.now()) {
  return myWorkQueue({ github: {}, status: { ok: false, error: MY_WORK_NO_TOKEN }, now });
}
