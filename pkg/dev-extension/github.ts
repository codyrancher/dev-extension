/**
 * What GitHub is asked for My Work, and what comes back.
 *
 * From the browser, not from a pod. A page served through Rancher's service proxy can talk to
 * api.github.com directly: it answers with `access-control-allow-origin: *`, and a request
 * carrying an Authorization header survives its CORS preflight. So there is no server of ours in
 * this path, and the token never leaves the person's own browser except to GitHub.
 *
 * GraphQL rather than the REST search API, and that is not a preference. My Work wants, per pull
 * request: the CI verdict, how many checks are failing, the issue it closes, and whether you have
 * reviewed it. Over REST that is a search, then a fetch per PR for its head commit, then a fetch
 * per commit for its checks, then a fetch per PR for its reviews - somewhere over sixty requests
 * for two lists of twenty. Here it is one.
 */
import { githubToken } from './api';
import { refreshGithub, itemOfPath, readGithubItem } from './github-store';

/**
 * The repository the unassigned search is scoped to.
 *
 * Its own constant rather than `DEFAULT_REPO` from reviews.ts, which imports this file - taking it
 * from there would close a cycle. The searches above need no repository because `assignee:@me` and
 * `author:@me` mean something on their own; `no:assignee` does not.
 */
const POOL_REPO = 'rancher/dashboard';

/**
 * Which repositories the queue is allowed to look in.
 *
 * `assignee:@me` and `author:@me` mean something across the whole of GitHub, which is the reason
 * these four searches never carried a repository - and the reason the deck filled with work from
 * repositories nobody wanted to see. A scope is a list of `owner/name`; GitHub ORs repeated
 * `repo:` qualifiers, so `repo:a/b repo:c/d` is "either of these".
 *
 * In the query rather than a filter over the results, because a filter asks GitHub for everything
 * and throws most of it away: the page size is 25 per search, so an unscoped search can fill all
 * 25 with work from elsewhere and the ones that matter never arrive at all. Scoping the query is
 * the difference between a short list and a wrong one.
 *
 * Empty means every repository, which is what it did before and the right default for somebody
 * who has not said otherwise.
 */
/**
 * Where the searches may look, and where they may not.
 *
 * `repos` is an allow-list and empty means everywhere. `without` is subtracted either way -
 * both from "everywhere" and from a list, since excluding something you also named is a
 * contradiction GitHub resolves the sensible way and we need not argue with.
 */
export function repoScope(repos: string[] | undefined, without: string[] | undefined = []): string {
  const named = (list: string[]) => list
    .map((repo) => String(repo || '').trim())
    .filter((repo) => /^[\w.-]+\/[\w.-]+$/.test(repo));

  const only = named(repos || []).map((repo) => `repo:${ repo }`);
  const not = named(without || []).map((repo) => `-repo:${ repo }`);
  const all = [...only, ...not];

  return all.length ? `${ all.join(' ') } ` : '';
}

const ENDPOINT = 'https://api.github.com/graphql';

/** How many of each list to ask for. The harness shows about this many and it fits a screen. */
const PAGE = 25;

/**
 * Issues are asked for in bulk, because they are paged five at a time on the page itself.
 *
 * Thirty-one assigned issues is an ordinary number and a person scrolls through them; asking for
 * twenty-five and drawing "1 of 4 pages" over a list that is missing the rest would be a lie the
 * page tells about its own paging.
 */
const ISSUE_PAGE = 100;

/**
 * The checks on the head commit.
 *
 * `state` is GitHub's own rollup - SUCCESS, PENDING, FAILURE, ERROR - which is what the tick or
 * the cross is. The counts are worked out here rather than asked for, because GitHub counts check
 * runs by *status* (queued, in progress, completed) and what a person wants to know is how many
 * came back red, which is a conclusion. A run with no conclusion has not finished, so it is
 * pending; a status context has no conclusion at all and reports a state instead.
 */
export interface GithubChecks {
  state: string;
  failing: number;
  pending: number;
  total: number;
}

/** What a Rerun needs: the workflow runs behind the failing checks. */
export interface GithubRun {
  id: number;
  url: string;
}

export interface GithubPr {
  /** Unique across both lists and across repositories, which the number alone is not. */
  key: string;
  number: number;
  url: string;
  title: string;
  repo: string;
  /** The PR author's GitHub login, for the reviewer table where the PR is somebody else's. */
  author: string;
  draft: boolean;
  /** Whether the review the PR is waiting on has been given, from GitHub's own decision. */
  approved: boolean;
  /**
   * GitHub's own decision, unreduced: `APPROVED`, `CHANGES_REQUESTED`, `REVIEW_REQUIRED` or ''.
   *
   * `approved` is this flattened to a boolean, which cannot tell "nobody has decided" from "the
   * change was asked for and not yet given" - and the difference is whether a pull request is
   * blocked on the reader. The queue needs the second one; see `reviewing-pushed`.
   */
  reviewDecision: string;
  /** The issue this closes, where the PR says so. Null is the ordinary case, not an error. */
  issue: { number: number; url: string } | null;
  /**
   * How big the change is, which the search that built the queue already knows.
   *
   * Here so a card wanting the fact strip does not read the pull request for three integers it
   * has already been told. Null only if GitHub did not answer with them.
   */
  stat: { files: number; added: number; removed: number } | null;
  checks: GithubChecks | null;
  /** The failing workflow runs, which is what Rerun acts on. Empty when nothing is red. */
  runs: GithubRun[];
  /** When it was opened, for age. */
  createdAt: string;
  updatedAt: string;
  /** When its head commit was pushed, for "has it changed since I reviewed" without counting comments as changes. '' if unknown. */
  pushedAt: string;
  /** When you last reviewed it, for the list of things waiting on you. '' when you never have. */
  reviewedAt: string;
  /** Who has been asked for a review: logins, and team names for a team request. */
  reviewers: string[];
  /** The description, as much of it as matters for telling whether there is one. */
  body: string;
  /**
   * Whether GitHub is currently asking *you* for a review (the `user-review-requested:@me`
   * search - you by name, not a team you happen to be in; see SEARCHES).
   * True the first time you are added, and again when a reviewer re-requests you after changes -
   * so it is the strongest "this wants me now" signal the list has. A PR you reviewed and are
   * only waiting on is false.
   */
  reviewRequested: boolean;
  /** The last comment on it, which is the other clock a person watches. */
  commentedAt: string;
}

/** One issue assigned to you, which is the other half of what a person comes to My Work for. */
/** Where an issue sits on its GitHub project board: the board's "Status" single-select field. */
export interface GithubBoardStatus {
  name: string;
  /**
   * Whether setIssueStatus moved it, on its answer only: false when the issue was already in
   * that column or past it, and the status is the one it already had.
   */
  changed?: boolean;
  /** The board's own colour for that column: GRAY, BLUE, GREEN, YELLOW, ORANGE, RED, PINK or PURPLE. */
  color: string;
  project: string;
  url: string;
}

export interface GithubIssue {
  key: string;
  number: number;
  url: string;
  title: string;
  repo: string;
  /** The labels, which is what the harness calls Area. */
  labels: string[];
  createdAt: string;
  /** The milestone's title, or '' for an issue on none. */
  milestone: string;
  /** Its page on GitHub, so the column can be a link where there is one. */
  milestoneUrl: string;
  /** When the milestone is due, or '' - a title alone does not say whether it has passed. */
  milestoneDue: string;
  /**
   * When this issue became yours, from the timeline's last ASSIGNED_EVENT naming you.
   *
   * '' when nothing says: an issue older than GitHub's timeline, or one assigned by a route
   * that logs no event. Distinct from a date, so a column can draw an em dash rather than
   * claim an issue was assigned at the epoch.
   */
  assignedAt: string;
  /** OPEN or CLOSED, where it was asked for. Absent from the assigned search, which is open-only. */
  state?: string;
  /** Null when the issue is on no board - or when the token cannot read boards; see GithubWork. */
  projectStatus: GithubBoardStatus | null;
  /** How much has been said on it, which is the cheapest signal of whether it is well specified. */
  comments?: number;
}

/**
 * One Dependabot advisory, with every alert it raised folded into it.
 *
 * GitHub reports an alert per package per manifest, so one advisory about a transitive
 * dependency arrives three times for a repository with three lockfiles. What a person acts on is
 * the advisory, and how many files it touches is a number on it rather than three rows.
 */
export interface GithubAlert {
  key: string;
  severity: string;
  summary: string;
  ghsa: string;
  cve: string;
  packages: string[];
  url: string;
  /** How many alerts, and how many distinct manifests they are in. */
  alerts: number;
  files: number;
  /** The version that fixes it, or '' when there is not one yet. */
  patched: string;
}

export interface GithubWork {
  login: string;
  /**
   * Why every issue came back without a board status, when that is the reason. Reading a
   * board's fields needs the read:project scope, which a token scoped for repositories alone
   * does not have - and that is a missing scope, not an empty board.
   */
  projectStatusError: string;
  /** Waiting on you: review requested, or reviewed by you and still open. */
  reviewing: GithubPr[];
  mine: GithubPr[];
  issues: GithubIssue[];
  /** Open issues in this repository that nobody has taken. The pool to pick the next one from. */
  unassigned: GithubIssue[];
}

/**
 * The one query.
 *
 * `latestReviews` rather than a review filtered by author, because filtering needs the login and
 * the login is in the same response: asking for the last few and picking yours out here costs one
 * round trip fewer than asking twice.
 */
const PR_FRAGMENT = `
  fragment pr on PullRequest {
    number
    title
    url
    isDraft
    createdAt
    updatedAt
    # The fact strip's three numbers, on the request that is already being made. Every card
    # wanting a stat used to read the whole pull request for them - see readArtifacts.
    # No backticks in here: this fragment lives in a template literal.
    changedFiles
    additions
    deletions
    author { login }
    repository { nameWithOwner }
    reviewDecision
    # Whether anybody has been asked to look at it. A pull request of yours that is green and
    # that nobody has been asked about is not waiting on review; it is waiting on you to ask.
    reviewRequests(first: 10) {
      nodes { requestedReviewer { __typename ... on User { login } ... on Team { name } } }
    }
    # The first part of the description, for telling a pull request that says what it does from
    # one that says nothing. Truncated here rather than fetched whole: this query asks for fifty
    # of them and only the length and the first lines are ever read.
    bodyText
    closingIssuesReferences(first: 1) { nodes { number url } }
    latestReviews(first: 20) { nodes { author { login } submittedAt } }
    comments(last: 1) { nodes { createdAt } }
    commits(last: 1) {
      nodes {
        commit {
          committedDate
          statusCheckRollup {
            state
            contexts(first: 100) {
              totalCount
              nodes {
                __typename
                ... on CheckRun {
                  # name and the timestamps are what dedupes superseded re-runs down to the
                  # latest attempt per check (see latestContexts); without them the rollup's
                  # historical runs are all counted and a re-run-to-green still reads as red.
                  name
                  conclusion
                  startedAt
                  completedAt
                  # The workflow run this check belongs to, which is what a rerun acts on: GitHub
                  # reruns a run, not a check. The databaseId, because the REST endpoint that does
                  # it takes a number and a node id is not one.
                  checkSuite { workflowRun { databaseId url } }
                }
                ... on StatusContext { context state createdAt }
              }
            }
          }
        }
      }
    }
  }

`;

/**
 * The searches, one per section of My Work, so a page can ask for the section it is showing.
 *
 * This was one query with all five searches in it, and every visit paid for all of them: 364KB
 * and about eight seconds, most of it for tables nobody had opened. They are independent - no
 * search here needs a result from another - so the only thing making them one request was that
 * they were written as one.
 *
 * `reviewing` is two searches and stays one section: GitHub asking you for a review and a pull
 * request you have already reviewed are the same table, and splitting them would mean two
 * loading states for one list.
 */
export type WorkSection = 'reviewing' | 'mine' | 'issues' | 'unassigned';

export const ALL_SECTIONS: WorkSection[] = ['reviewing', 'mine', 'issues', 'unassigned'];

const SEARCHES: Record<WorkSection, (scope: string) => string> = {
  /*
   * `user-review-requested`, not `review-requested`.
   *
   * `review-requested:@me` is "you, or any team you are in", and being in a team that gets
   * attached to everything made this table a list of other people's work: 35 pull requests
   * against 7 actually addressed to this person, measured on the same token. The 28 were
   * repositories nobody here reviews, and they pushed the ones that were asked for off the
   * first page of a table that can only show so many.
   *
   * It is also what the rest of the product already believed. `reviewRequested` is documented
   * as GitHub asking for you by name, and priority.ts scores `reviewing-asked` above everything
   * else on the strength of that - so a team request was being ranked as the strongest personal
   * claim in the deck. A team's queue is a real thing to want, but it is a different list with
   * a different name, not this one silently.
   */
  /*
   * `-author:@me` on both. GitHub counts review comments you leave on your own pull request as a
   * review by you, so `reviewed-by:@me` returned your own work here, beside - and ahead of - the
   * pull requests other people are waiting on you for. Yours are the next table down.
   */
  reviewing: (scope) => `
    reviewing: search(query: "${ scope }is:open is:pr user-review-requested:@me -author:@me archived:false", type: ISSUE, first: $page) {
      nodes { ...pr }
    }
    reviewed: search(query: "${ scope }is:open is:pr reviewed-by:@me -author:@me archived:false", type: ISSUE, first: $page) {
      nodes { ...pr }
    }`,
  mine: (scope) => `
    mine: search(query: "${ scope }is:open is:pr author:@me archived:false", type: ISSUE, first: $page) {
      nodes { ...pr }
    }`,
  unassigned: () => `
    # Work nobody has picked up, in the repository this product is for.
    #
    # Scoped to the repository, unlike the searches above: assignee:@me means something across
    # all of GitHub and no:assignee means nothing. Newest first, because an issue nobody has
    # taken in two years is not a thing anybody is about to take now.
    #
    # No backticks anywhere in this query. It is a JavaScript template literal, so one ends the
    # string, and the error it produces names a line thirty lines further down.
    unassigned: search(query: "repo:${ POOL_REPO } is:open is:issue no:assignee archived:false sort:created-desc", type: ISSUE, first: $issues) {
      nodes {
        ... on Issue {
          number
          title
          url
          createdAt
          repository { nameWithOwner }
          labels(first: 10) { nodes { name } }
          comments { totalCount }
          milestone { title url dueOn }
        }
      }
    }`,
  issues: (scope) => `
    issues: search(query: "${ scope }is:open is:issue assignee:@me archived:false", type: ISSUE, first: $issues) {
      nodes {
        ... on Issue {
          number
          title
          url
          createdAt
          repository { nameWithOwner }
          labels(first: 10) { nodes { name } }
          milestone { title url dueOn }
          # When it became yours, which the issue itself does not record - only the timeline
          # does. Filtered to the one event type, so this is a short list however long the
          # issue's history is, and read from the end because the last time you were assigned
          # is the one that counts: an issue assigned, unassigned and assigned again became
          # yours on the third event, not the first.
          #
          # last, not first, for the same reason. An issue that pre-dates GitHub's timeline, or
          # that was assigned at creation by a route that logs no event, has none of these and
          # reads as unknown rather than as the epoch; see issueFrom.
          timelineItems(last: 20, itemTypes: [ASSIGNED_EVENT]) {
            nodes {
              ... on AssignedEvent {
                createdAt
                assignee { ... on User { login } }
              }
            }
          }
        }
      }
    }`,
};

/** Which sections need the `pr` fragment, and which need the issue page size. */
const PR_SECTIONS = new Set<WorkSection>(['reviewing', 'mine']);
const ISSUE_SECTIONS = new Set<WorkSection>(['unassigned', 'issues']);

/**
 * The query for one set of sections.
 *
 * The fragment and both variables are conditional, and have to be: GraphQL rejects a query that
 * declares a variable it never uses or defines a fragment it never spreads, so asking for the
 * issues alone with `$page` still declared is not a slower query, it is an error.
 */
function queryFor(scope: string, sections: WorkSection[]): string {
  const wantsPr = sections.some((s) => PR_SECTIONS.has(s));
  const vars = [wantsPr ? '$page: Int!' : '', sections.some((s) => ISSUE_SECTIONS.has(s)) ? '$issues: Int!' : '']
    .filter(Boolean).join(', ');

  return `${ wantsPr ? PR_FRAGMENT : '' }
  query MyWork${ vars ? `(${ vars })` : '' } {
    viewer { login }
${ sections.map((s) => SEARCHES[s](scope)).join('\n') }
  }
`;
}

interface Json { [key: string]: any }

/**
 * The head commit's checks, one entry per name: its most recent attempt.
 *
 * GitHub's statusCheckRollup lists every check run on the commit, superseded ones included - a
 * re-run adds a new CheckRun beside the old one, and a status context that was posted red and
 * then green keeps both. So a PR whose checks are now all green still carries its old red runs
 * here, and counting the raw list reports failures that no longer exist (thirteen red on a PR the
 * checks UI shows entirely green). The list is reduced to the latest attempt of each named check,
 * by the timestamp GitHub gives it, before anything is counted.
 */
function latestContexts(node: Json): Json[] {
  const contexts: Json[] = node.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes || [];
  const latest = new Map<string, { at: string; context: Json }>();

  for (const context of contexts) {
    const name = context.name || context.context || '';
    const at = context.completedAt || context.startedAt || context.createdAt || '';
    const seen = latest.get(name);

    if (!seen || at >= seen.at) {
      latest.set(name, { at, context });
    }
  }

  return [...latest.values()].map((entry) => entry.context);
}

/** The checks on one PR, or null where GitHub has nothing to say about it. */
function checksOf(node: Json): GithubChecks | null {
  const rollup = node.commits?.nodes?.[0]?.commit?.statusCheckRollup;

  if (!rollup) {
    return null;
  }

  const contexts = latestContexts(node);
  let failing = 0;
  let pending = 0;

  for (const context of contexts) {
    // A check run reports a conclusion once it has one; until then it is still running. A status
    // context has no conclusion and reports a state instead, where PENDING means the same thing.
    const outcome = context.__typename === 'CheckRun' ? context.conclusion : context.state;

    if (!outcome || outcome === 'PENDING') {
      pending += 1;
    } else if (outcome === 'FAILURE' || outcome === 'ERROR' || outcome === 'TIMED_OUT' || outcome === 'CANCELLED') {
      failing += 1;
    }
  }

  // Derived from the deduped counts, not from rollup.state: GitHub's own rollup verdict lags for
  // status contexts re-posted green after a red, so a PR whose every latest check is green can
  // read FAILURE there for a while. The counts are the truth the checks UI shows.
  const state = failing ? 'FAILURE' : pending ? 'PENDING' : 'SUCCESS';

  return {
    state, failing, pending, total: contexts.length
  };
}

/**
 * The workflow runs behind a PR's failing checks, deduplicated.
 *
 * One rerun covers every failing job in a run, so a PR with four red jobs in one workflow is one
 * button and not four. A PR whose failures are in two workflows is two runs, and rerunning is
 * both.
 */
function failedRuns(node: Json): GithubRun[] {
  const runs = new Map<number, GithubRun>();

  for (const context of latestContexts(node)) {
    const failed = context.__typename === 'CheckRun' &&
      ['FAILURE', 'TIMED_OUT', 'CANCELLED', 'STARTUP_FAILURE'].includes(context.conclusion);
    const run = context.checkSuite?.workflowRun;

    if (failed && run?.databaseId) {
      runs.set(run.databaseId, { id: run.databaseId, url: run.url });
    }
  }

  return [...runs.values()];
}

function prFrom(node: Json, login: string, reviewRequested = false): GithubPr {
  const repo = node.repository?.nameWithOwner || '';
  const mine = (node.latestReviews?.nodes || []).find((review: Json) => review.author?.login === login);

  return {
    key:             `${ repo }#${ node.number }`,
    number:          node.number,
    url:             node.url,
    title:           node.title,
    repo,
    author:          node.author?.login || '',
    draft:           !!node.isDraft,
    stat:            node.changedFiles === undefined || node.changedFiles === null
      ? null
      : { files: node.changedFiles || 0, added: node.additions || 0, removed: node.deletions || 0 },
    approved:        node.reviewDecision === 'APPROVED',
    reviewDecision:  node.reviewDecision || '',
    issue:           node.closingIssuesReferences?.nodes?.[0] || null,
    checks:          checksOf(node),
    runs:            failedRuns(node),
    createdAt:       node.createdAt || '',
    updatedAt:       node.updatedAt || '',
    pushedAt:        node.commits?.nodes?.[0]?.commit?.committedDate || '',
    reviewedAt:      mine?.submittedAt || '',
    reviewRequested,
    commentedAt:     node.comments?.nodes?.[0]?.createdAt || '',
    reviewers:       (node.reviewRequests?.nodes || [])
      .map((row: Json) => row.requestedReviewer?.login || row.requestedReviewer?.name || '')
      .filter(Boolean),
    // Enough to tell a description from the absence of one. A thousand characters is well past
    // any threshold anything here applies, and keeps fifty of these out of the way.
    body:            String(node.bodyText || '').slice(0, 1000),
  };
}

/**
 * One issue. `login` is the viewer, and is only read to find when the issue became theirs.
 *
 * Passed rather than closed over because this is also the pool's mapper, where there is no
 * assignee to date - and passed explicitly at each call site rather than handed to `.map`, which
 * would give it the index as a login and quietly date every issue to nothing.
 */
function issueFrom(node: Json, login = ''): GithubIssue {
  const repo = node.repository?.nameWithOwner || '';
  // The last time this issue was assigned to this person. GitHub returns the filtered timeline
  // oldest-first, so the last match is the most recent - see the note on the query.
  const mine = (node.timelineItems?.nodes || [])
    .filter((event: Json) => event?.assignee?.login && event.assignee.login === login);

  return {
    key:       `${ repo }#${ node.number }`,
    number:    node.number,
    url:       node.url,
    title:     node.title,
    repo,
    labels:        (node.labels?.nodes || []).map((label: Json) => label.name),
    createdAt:     node.createdAt || '',
    milestone:     node.milestone?.title || '',
    milestoneUrl:  node.milestone?.url || '',
    milestoneDue:  node.milestone?.dueOn || '',
    state:         node.state || undefined,
    assignedAt:    mine.length ? (mine[mine.length - 1].createdAt || '') : '',
    projectStatus: null,
    comments:      node.comments?.totalCount ?? undefined,
  };
}

/**
 * The board status of each assigned issue, by issue key.
 *
 * A query of its own rather than fields on the main one, because board fields sit behind the
 * read:project scope and GitHub fails a whole query for a token without it - assigned issues,
 * review queue and all. Asked separately, a missing scope costs the one column. An issue can be
 * on more than one board; the first with a status set is the one worth showing.
 */
const STATUS_QUERY_FOR = (scope: string) => `
  query IssueStatuses($issues: Int!) {
    issues: search(query: "${ scope }is:open is:issue assignee:@me archived:false", type: ISSUE, first: $issues) {
      nodes {
        ... on Issue {
          number
          repository { nameWithOwner }
          projectItems(first: 5) {
            nodes {
              project { title url }
              fieldValueByName(name: "Status") {
                ... on ProjectV2ItemFieldSingleSelectValue { name color }
              }
            }
          }
        }
      }
    }
  }
`;

async function issueStatuses(repos?: string[], without?: string[]): Promise<Map<string, GithubBoardStatus>> {
  const data = await graphql(STATUS_QUERY_FOR(repoScope(repos, without)), { issues: ISSUE_PAGE });
  const found = new Map<string, GithubBoardStatus>();

  for (const node of data.issues?.nodes || []) {
    if (!node?.number) {
      continue;
    }

    for (const item of node.projectItems?.nodes || []) {
      const value = item?.fieldValueByName;

      if (value?.name) {
        found.set(`${ node.repository?.nameWithOwner || '' }#${ node.number }`, {
          name:    value.name,
          color:   value.color || 'GRAY',
          project: item.project?.title || '',
          url:     item.project?.url || '',
        });
        break;
      }
    }
  }

  return found;
}

/**
 * Move an issue's board Status to the first of `wanted` its board actually offers.
 *
 * The read side (issueStatuses) only names the status; setting it needs the ids a
 * `updateProjectV2ItemFieldValue` mutation takes - the project, the item, the Status field and
 * the option to set - so this fetches them for the one issue and then writes. Matching is on the
 * option name, case-insensitive, because a board names its "working" column whatever it likes.
 *
 * Forward only. A board's Status options are its columns, in the board's own order, so an issue
 * already in a column at or past the one wanted - Review, QA, Done - is left where it is: starting
 * a fix on an issue whose fix is in review should not drag it back to Working. An issue with no
 * Status yet counts as before every column.
 *
 * Returns the status the issue ends up with (`changed` says whether this moved it), or null when
 * the issue is on no board with a Status field, or none of `wanted` is one of that field's
 * options - both ordinary outcomes, not errors. Writing a project field needs the token's
 * `project` scope; a token without it makes the mutation throw, and the caller decides what that
 * costs (startIssueFix: nothing, the fix still starts, and the error is handed back to say).
 */
const ISSUE_STATUS_FIELDS_QUERY = `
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

const SET_ISSUE_STATUS_MUTATION = `
  mutation SetIssueStatus($projectId: ID!, $itemId: ID!, $fieldId: ID!, $optionId: String!) {
    updateProjectV2ItemFieldValue(input: {
      projectId: $projectId, itemId: $itemId, fieldId: $fieldId,
      value: { singleSelectOptionId: $optionId }
    }) { projectV2Item { id } }
  }
`;

export async function setIssueStatus(repo: string, number: number, wanted: string[] = ['working', 'in progress']): Promise<GithubBoardStatus | null> {
  const targets = wanted.map((name) => name.toLowerCase());
  const data = await graphql(ISSUE_STATUS_FIELDS_QUERY, { ...splitRepo(repo), number });
  const items: Json[] = data.repository?.issue?.projectItems?.nodes || [];

  for (const item of items) {
    const field = item.project?.field;
    const options: Json[] = field?.options || [];
    const at = options.findIndex((candidate: Json) => targets.includes(String(candidate.name).toLowerCase()));

    if (!field?.id || at < 0) {
      continue;
    }
    const option = options[at];
    const project = { project: item.project.title || '', url: item.project.url || '' };
    const now = item.fieldValueByName;
    const nowAt = now?.optionId ? options.findIndex((candidate: Json) => candidate.id === now.optionId) : -1;

    if (nowAt >= at) {
      return {
        name: now.name || options[nowAt].name, color: now.color || options[nowAt].color || 'GRAY', ...project, changed: false,
      };
    }

    await graphql(SET_ISSUE_STATUS_MUTATION, {
      projectId: item.project.id, itemId: item.id, fieldId: field.id, optionId: option.id,
    });

    return {
      name: option.name, color: option.color || 'GRAY', ...project, changed: true,
    };
  }

  return null;
}

/**
 * Ask GitHub to run the failed jobs again.
 *
 * `rerun-failed-jobs` rather than `rerun`, which is the difference between running the two that
 * went red and running all fifty again. It is a REST call because there is no mutation for it,
 * and it answers 201 with no body.
 */
export async function rerunFailed(repo: string, run: GithubRun): Promise<void> {
  const token = await githubToken();
  const response = await fetch(`https://api.github.com/repos/${ repo }/actions/runs/${ run.id }/rerun-failed-jobs`, {
    method:  'POST',
    headers: { authorization: `Bearer ${ token }`, accept: 'application/vnd.github+json' },
  });

  if (!response.ok) {
    const body = await response.json().catch(() => ({}));

    throw new Error(body.message || `GitHub answered ${ response.status }.`);
  }
}

/**
 * Both lists, and who you are.
 *
 * The two searches behind `reviewing` are one list to a person: a pull request stops being
 * review-requested the moment you review it, and one you have reviewed and are waiting on is
 * still yours to watch. GitHub has no single query for the union, so it is two and a merge.
 */
export async function myWork(repos?: string[], without?: string[], sections: WorkSection[] = ALL_SECTIONS): Promise<GithubWork> {
  // `graphql` checks this too; it is checked here as well so a page with no token fails before
  // the statuses query below is started rather than after it has been left to reject on its own.
  if (!await githubToken()) {
    throw new Error('No GitHub token is set. Add one in Settings.');
  }

  /*
   * The board statuses, started now rather than after the search below has been read.
   *
   * These were two serial round trips to GitHub: this query, and then `issueStatuses`. The second
   * needs nothing from the first - it is annotating issues by key, and it runs its own search - so
   * the only thing making it second was the `await`. Measured on a cold deck: nine GraphQL calls
   * totalling 12.5s, at the head of a chain that is already four deep.
   *
   * Its rejection is handled where it is awaited, below. The idle `catch` here is only so a
   * failure that lands before then is not an unhandled rejection.
   */
  //
  // Only when the assigned issues are being asked for: it is the one section the board status
  // annotates, and on a page showing only the pull requests it was a second GraphQL round trip
  // whose answer nothing read.
  const statusesSoon = sections.includes('issues') ? issueStatuses(repos, without) : null;

  statusesSoon?.catch(() => undefined);

  // Through the same `graphql` the rest of this file uses - the token, the 401 that is worth
  // naming, and the GraphQL error that arrives as a 200 with an errors array are all one piece
  // of handling, and this call had its own copy of all three.
  const data = await graphql(queryFor(repoScope(repos, without), sections), {
    // Only the variables the query declares; GraphQL rejects one it does not.
    ...(sections.some((s) => PR_SECTIONS.has(s)) ? { page: PAGE } : {}),
    ...(sections.some((s) => ISSUE_SECTIONS.has(s)) ? { issues: ISSUE_PAGE } : {}),
  });

  const login = data.viewer?.login || '';
  const seen = new Set<string>();
  const reviewing: GithubPr[] = [];

  // Two searches, tagged by which one a PR came from. `reviewing` is `user-review-requested:@me` -
  // GitHub is asking you now - and `reviewed` is `reviewed-by:@me` still open, which you are only
  // waiting on. A PR in both is a re-review (you reviewed it, then were requested again); the
  // request wins, so it is listed first and carries reviewRequested: true.
  for (const [node, requested] of [
    ...(data.reviewing?.nodes || []).map((n: Json) => [n, true] as const),
    ...(data.reviewed?.nodes || []).map((n: Json) => [n, false] as const),
  ]) {
    const pr = prFrom(node, login, requested);

    // And here as well, for a cached response from before the searches said so.
    if (login && pr.author === login) {
      continue;
    }
    if (!seen.has(pr.key)) {
      seen.add(pr.key);
      reviewing.push(pr);
    }
  }

  const issues: GithubIssue[] = (data.issues?.nodes || []).map((node: Json) => issueFrom(node, login));
  let projectStatusError = '';

  try {
    const statuses = await statusesSoon;

    issues.forEach((issue) => {
      issue.projectStatus = statuses?.get(issue.key) || null;
    });
  } catch (e: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
    projectStatusError = /read:project/.test(String(e?.message))
      ? 'The GitHub token needs the read:project scope to show board status.'
      : `Board status unavailable: ${ String(e?.message || e).slice(0, 200) }`;
  }

  return {
    login,
    reviewing,
    mine: (data.mine?.nodes || []).map((node: Json) => prFrom(node, login)),
    issues,
    unassigned: (data.unassigned?.nodes || []).map((node: Json) => issueFrom(node)),
    projectStatusError,
  };
}

// ── One pull request ────────────────────────────────────────────────────────────────────────

/** What a workspace's PR tab shows about the PR it is for. */
export interface GithubPrDetail {
  number: number;
  title: string;
  url: string;
  repo: string;
  /** OPEN, MERGED, CLOSED, or DRAFT for an open draft. */
  state: string;
  headRef: string;
  baseRef: string;
  changedFiles: number;
  additions: number;
  deletions: number;
  reviewDecision: string;
  approvedBy: string[];
  checks: GithubChecks | null;
  updatedAt: string;
  body: string;
}

const PR_QUERY = `
  query PullRequest($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) {
      pullRequest(number: $number) {
        number title url state isDraft updatedAt bodyText
        headRefName baseRefName changedFiles additions deletions reviewDecision
        latestOpinionatedReviews(first: 20) { nodes { state author { login } } }
        commits(last: 1) {
          nodes {
            commit {
              statusCheckRollup {
                state
                contexts(first: 100) {
                  totalCount
                  nodes {
                    __typename
                    ... on CheckRun { conclusion checkSuite { workflowRun { databaseId url } } }
                    ... on StatusContext { state }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
`;

const LINKED_PR_QUERY = `
  query LinkedPullRequest($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) {
      issue(number: $number) {
        timelineItems(itemTypes: [CROSS_REFERENCED_EVENT, CONNECTED_EVENT], last: 50) {
          nodes {
            ... on CrossReferencedEvent { source { ... on PullRequest { number state headRefName } } }
            ... on ConnectedEvent { subject { ... on PullRequest { number state headRefName } } }
          }
        }
      }
    }
  }
`;

const BRANCH_PR_QUERY = `
  query BranchPullRequest($owner: String!, $name: String!, $branch: String!) {
    viewer { login }
    repository(owner: $owner, name: $name) {
      pullRequests(headRefName: $branch, last: 20) {
        nodes { number state author { login } }
      }
    }
  }
`;

/**
 * The viewer's own pull request from a branch of this name, or 0. For a workspace that is not
 * named for an issue, where linkedPullRequest has nothing to start from. The open one when there
 * is one, else the latest.
 */
export async function branchPullRequest(repo: string, branch: string): Promise<number> {
  if (!branch || ['HEAD', 'master', 'main'].includes(branch)) {
    return 0;
  }
  const data = await graphql(BRANCH_PR_QUERY, { ...splitRepo(repo), branch });
  const login = data.viewer?.login;
  const mine: Json[] = (data.repository?.pullRequests?.nodes || []).filter((pr: Json) => pr?.number && pr.author?.login === login);

  return (mine.find((pr) => pr.state === 'OPEN') || mine[mine.length - 1])?.number || 0;
}

/** How many times a query whose answer arrives cut short is asked again. */
const CUT_SHORT_RETRIES = 2;

async function graphql(query: string, variables: Record<string, unknown>): Promise<Json> {
  const token = await githubToken();

  if (!token) {
    throw new Error('No GitHub token is set. Add one in Settings.');
  }
  // A query is safe to ask twice; a mutation may already have happened.
  const retries = /^\s*mutation\b/.test(query) ? 0 : CUT_SHORT_RETRIES;
  let body: Json;

  for (let attempt = 0; ; attempt++) {
    const response = await fetch(ENDPOINT, {
      method:  'POST',
      headers: { authorization: `Bearer ${ token }`, 'content-type': 'application/json' },
      body:    JSON.stringify({ query, variables }),
    });

    if (!response.ok) {
      throw new Error(response.status === 401
        ? 'GitHub rejected the token. It may have expired, or it may not have the repo scope.'
        : `GitHub answered ${ response.status }.`);
    }

    // Read as text and parsed here, not `response.json()`: GitHub now and then ends a 200 partway
    // through the body - My Work's query, about 400 KB, came back as its first 219 KB - and
    // `json()` turned that into "Unterminated string in JSON at position 219170" on the page.
    // Asked again, the same query answers whole.
    const text = await response.text();

    try {
      body = JSON.parse(text);
      break;
    } catch {
      if (attempt >= retries) {
        throw new Error(`GitHub's answer stopped partway (${ text.length.toLocaleString() } characters in)${ retries ? `, ${ retries + 1 } times running` : '' }. Reload to ask again.`);
      }
    }
  }

  if (body.errors?.length) {
    throw new Error(body.errors.map((error: Json) => error.message).join(' '));
  }

  return body.data;
}

function splitRepo(repo: string): { owner: string; name: string } {
  const [owner, name] = repo.split('/');

  if (!owner || !name) {
    throw new Error(`"${ repo }" is not an owner/name repository.`);
  }

  return { owner, name };
}

/** One PR, by number, in one repository. */
export async function pullRequest(repo: string, number: number): Promise<GithubPrDetail> {
  const data = await graphql(PR_QUERY, { ...splitRepo(repo), number });
  const pr = data.repository?.pullRequest;

  if (!pr) {
    throw new Error(`There is no pull request #${ number } in ${ repo }.`);
  }

  const opinions: Json[] = pr.latestOpinionatedReviews?.nodes || [];

  return {
    number:         pr.number,
    title:          pr.title,
    url:            pr.url,
    repo,
    state:          pr.isDraft && pr.state === 'OPEN' ? 'DRAFT' : pr.state,
    headRef:        pr.headRefName,
    baseRef:        pr.baseRefName,
    changedFiles:   pr.changedFiles,
    additions:      pr.additions,
    deletions:      pr.deletions,
    reviewDecision: pr.reviewDecision || '',
    approvedBy:     opinions.filter((r) => r.state === 'APPROVED').map((r) => r.author?.login).filter(Boolean),
    checks:         checksOf(pr),
    updatedAt:      pr.updatedAt,
    body:           (pr.bodyText || '').slice(0, 2000),
  };
}

/**
 * The PR that references an issue, when there is one.
 *
 * An open one first, then whichever was linked last: the workspace for an issue is about the
 * fix in flight, and a merged PR from a year ago is not that.
 */
export async function linkedPullRequest(repo: string, issue: number): Promise<number> {
  const data = await graphql(LINKED_PR_QUERY, { ...splitRepo(repo), number: issue });
  const nodes: Json[] = data.repository?.issue?.timelineItems?.nodes || [];
  // The many PRs GitHub's timeline mixes together - the one that fixes this issue, and every other
  // PR that merely mentions it in passing - are told apart by the head branch. A fix workspace for
  // `issue-<n>` pushes a branch named for it (`issue-<n>` or `issue-<n>-<slug>`), so the PR from
  // that branch is this workspace's; a "related to #<n>" from a stranger's branch is not. Matching
  // the branch is the known-correct signal, where the timeline's own reference type is not: a real
  // fix PR shows up as a CROSS_REFERENCED_EVENT exactly like a passing mention does. Returns 0 when
  // nothing matches, which is a fix that has no PR yet - not a fix wearing some other PR's state.
  const branch = `issue-${ issue }`;
  const mine = nodes
    .map((node) => node.source || node.subject)
    .filter((pr) => pr?.number && (pr.headRefName === branch || String(pr.headRefName || '').startsWith(`${ branch }-`)));
  const open = mine.find((pr) => pr.state === 'OPEN');

  return (open || mine[mine.length - 1])?.number || 0;
}

/**
 * The REST calls behind the stages of a pull request that happen by hand.
 *
 * Straight to api.github.com with the person's own token, the way the rest of this file reaches
 * GitHub: it answers with `access-control-allow-origin: *`, so a browser can.
 */
async function rest(method: string, path: string, body?: unknown, cache?: RequestCache): Promise<Json> {
  const token = await githubToken();

  if (!token) {
    throw new Error('No GitHub token is set. Add one in Settings.');
  }
  const response = await fetch(`https://api.github.com${ path }`, {
    method,
    headers: {
      authorization: `Bearer ${ token }`,
      accept:        'application/vnd.github+json',
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    ...(cache ? { cache } : {}),
  });

  if (!response.ok) {
    const said = await response.text().catch(() => '');
    const why = (() => {
      try {
        return JSON.parse(said).message || said;
      } catch {
        return said;
      }
    })();

    throw new Error(`GitHub answered ${ response.status }: ${ String(why).slice(0, 200) }`);
  }
  const answer = response.status === 204 ? {} : await response.json();

  // A change: dev-api's store reads the item again before this returns. See github-store.ts.
  if (method !== 'GET') {
    const item = itemOfPath(path);

    if (item) {
      await refreshGithub([item]);
    }
  }

  return answer;
}

/** Put the issue in your name, which is what taking a piece of work means to everybody else. */
export async function assignToMe(repo: string, issue: number, login: string): Promise<void> {
  await rest('POST', `/repos/${ repo }/issues/${ issue }/assignees`, { assignees: [login] });
}

/**
 * Ask people to review it.
 *
 * This used to be left to GitHub's own UI on purpose. It is here now because "nobody has been
 * asked" turned out to be the state a pull request of yours dies in most quietly, and a card that
 * can name the people who already know the change but cannot ask them is a card that has done
 * the hard half and left the easy one.
 *
 * A login that is not a collaborator is refused by GitHub for the whole call, so each is sent on
 * its own and what failed is reported by name rather than losing the ones that would have worked.
 */
/**
 * Everyone this repository could be asked to review, for the picker beside the suggestions.
 *
 * The suggestions are people who have already touched the pull request - commented on the
 * diff, reviewed it before, been asked on another of yours. That is a good list and it is
 * empty on exactly the pull request that needs it most: a new one nobody has looked at yet,
 * where there is nobody to suggest and, until now, no way to name anybody either.
 *
 * Collaborators with push are the right pool: GitHub refuses a review request from anyone
 * without it, so offering a name that cannot be asked would be offering an error. One page of
 * a hundred, which is every team this is used by; a repository larger than that still takes a
 * typed name, because the field is free text and this only fills the suggestions under it.
 */
export async function reviewerPool(repo: string): Promise<string[]> {
  const rows = await rest('GET', `/repos/${ repo }/collaborators?permission=push&per_page=100`).catch(() => null);

  if (!Array.isArray(rows)) {
    return [];
  }

  return rows.map((r: Json) => String(r?.login || '')).filter(Boolean).sort((a, b) => a.localeCompare(b));
}

/** A GitHub account, as the login pickers show one. */
export interface GithubIdentity {
  login: string;
  avatar: string;
  /** Where it came from: one of the repository's collaborators, or a search of all of GitHub. */
  from: 'collaborator' | 'search';
}

const identityOf = (row: Json, from: GithubIdentity['from']): GithubIdentity => ({ login: String(row?.login || ''), avatar: String(row?.avatar_url || ''), from });
let collaboratorCache: { repo: string; at: number; list: Promise<GithubIdentity[]> } | null = null;

/**
 * The people a team is most likely made of: the repository's collaborators with push, read once
 * per page for ten minutes. The login pickers offer these first, as you type.
 */
export function collaboratorIdentities(repo = POOL_REPO): Promise<GithubIdentity[]> {
  if (!collaboratorCache || collaboratorCache.repo !== repo || Date.now() - collaboratorCache.at > 10 * 60_000) {
    collaboratorCache = {
      repo,
      at:   Date.now(),
      list: rest('GET', `/repos/${ repo }/collaborators?permission=push&per_page=100`)
        .then((rows: Json) => (Array.isArray(rows) ? rows.map((r: Json) => identityOf(r, 'collaborator')).filter((i) => i.login) : []))
        .catch(() => []),
    };
  }

  return collaboratorCache.list;
}

/** Anyone on GitHub whose login has `query` in it, for a name the collaborators do not cover. */
export async function searchGithubUsers(query: string, limit = 8): Promise<GithubIdentity[]> {
  const q = query.trim().replace(/^@/, '');

  if (q.length < 2 || !/^[A-Za-z0-9-]+$/.test(q)) {
    return [];
  }
  const found = await rest('GET', `/search/users?q=${ encodeURIComponent(`${ q } in:login`) }&per_page=${ limit }`).catch(() => null);

  return Array.isArray(found?.items) ? found.items.map((r: Json) => identityOf(r, 'search')).filter((i: GithubIdentity) => i.login) : [];
}

export async function requestReviewers(repo: string, pr: number, logins: string[]): Promise<{ asked: string[]; refused: Record<string, string> }> {
  const asked: string[] = [];
  const refused: Record<string, string> = {};

  for (const login of logins) {
    try {
      await rest('POST', `/repos/${ repo }/pulls/${ pr }/requested_reviewers`, { reviewers: [login] });
      asked.push(login);
    } catch (e) {
      refused[login] = (e as Error)?.message || String(e);
    }
  }

  return { asked, refused };
}

/** One released Rancher server version, as a tag anyone can pull. */
export interface RancherRelease {
  /** The image tag: `v2.12.3`. */
  tag: string;
  /** An alpha, rc or patch candidate. Offered, but not as a default. */
  prerelease: boolean;
  at: string;
}

/**
 * The Rancher server versions there are, newest first.
 *
 * Asked of GitHub's releases rather than of a registry's tag list, and that is not a detail:
 * `rancher/rancher` on Docker Hub has 25,308 tags - every rc, every per-commit `vX.Y-<sha>-head`
 * - with no ordering the API will honour, so a list built from it is unusable. GitHub's releases
 * are the versions that were actually released, in order, each already saying whether it is a
 * prerelease. The same tags exist in the Prime registries, which publish the same builds under
 * the same names, so one list serves both.
 *
 * A tag not in the list can still be typed: `head`, a `vX.Y-head` floating tag, a build nobody
 * released. The list is a convenience, never the limit.
 */
export async function rancherReleases(limit = 30): Promise<RancherRelease[]> {
  const rows = await rest('GET', `/repos/rancher/rancher/releases?per_page=${ Math.min(100, Math.max(1, limit)) }`).catch(() => null);

  if (!Array.isArray(rows)) {
    return [];
  }

  return rows
    .filter((row: Json) => !row?.draft && row?.tag_name)
    .map((row: Json) => ({ tag: String(row.tag_name), prerelease: !!row.prerelease, at: String(row.published_at || '') }));
}

/** A version offered in the create form: the tag, and why it is on the list. */
export interface RancherVersion {
  tag: string;
  note: string;
}

/**
 * The versions a Rancher can be built from: the floating tags first, then the releases.
 *
 * A release list alone is not the answer, and the form that offered one was wrong in the way
 * that matters most here - the newest thing is not a release. `head` is the line being
 * developed on main and is published as a plain tag; older branched lines get a `vX.Y-head`
 * alias that moves with the branch (see remuda's `backendImageForBranch`, which works the same
 * thing out for a dashboard branch). Neither appears among the releases, and both are what
 * somebody testing a change actually wants.
 *
 * The `vX.Y-head` ones are derived from the releases rather than guessed: the minor versions
 * that have actually shipped are the lines that exist, newest three, which is as far back as
 * anybody builds. A tag not on the list can still be typed - this is a convenience, and the
 * field stays free text.
 */
export async function rancherVersions(): Promise<RancherVersion[]> {
  const releases = await rancherReleases(60).catch(() => [] as RancherRelease[]);
  const minors: string[] = [];

  for (const release of releases) {
    const minor = /^v?(\d+\.\d+)\./.exec(release.tag)?.[1];

    if (minor && !minors.includes(minor)) {
      minors.push(minor);
    }
  }

  return [
    { tag: 'head', note: 'the line being developed on main' },
    ...minors.slice(0, 3).map((minor) => ({ tag: `v${ minor }-head`, note: `the ${ minor } branch as it is now` })),
    ...releases.map((release) => ({ tag: release.tag, note: release.prerelease ? 'prerelease' : '' })),
  ];
}

/**
 * Take a review request back.
 *
 * One call for the lot, unlike requestReviewers: a DELETE either removes every login named or
 * fails, and there is no per-login refusal to report - GitHub ignores a login that is not
 * currently requested rather than erroring on it. Somebody who has already reviewed is no longer
 * a requested reviewer, so removing them is that same no-op; their review stays, which is right.
 */
export async function removeReviewers(repo: string, pr: number, logins: string[]): Promise<void> {
  if (!logins.length) {
    return;
  }
  await rest('DELETE', `/repos/${ repo }/pulls/${ pr }/requested_reviewers`, { reviewers: logins });
}

/** Say what it does, after the fact. The title and the description, either or both. */
export async function describePr(repo: string, pr: number, changes: { title?: string; body?: string }): Promise<void> {
  await rest('PATCH', `/repos/${ repo }/pulls/${ pr }`, changes);
}

/**
 * A pull request's description as GitHub has it this moment.
 *
 * What a ticked box is written against, so an edit made elsewhere since the page read it - an agent
 * working through the checklist, say - is not put back. One call, where the whole detail is half a
 * dozen; and `no-cache`, because GitHub marks the answer good for sixty seconds and the browser
 * would otherwise hand back its own copy from before the last write.
 */
export async function prBodyNow(repo: string, pr: number): Promise<string> {
  const pull = await rest('GET', `/repos/${ repo }/pulls/${ pr }`, undefined, 'no-cache');

  return String(pull?.body || '');
}

let loginSoon: Promise<string> | null = null;

/**
 * The GitHub login this dashboard acts as, asked once a page.
 *
 * What decides whether a pull request is yours, which decides what a review of it may say:
 * GitHub refuses an approval, or a request for changes, on your own.
 */
export function githubLogin(): Promise<string> {
  loginSoon = loginSoon || rest('GET', '/user').then((user: Json) => String(user?.login || '')).catch(() => {
    loginSoon = null;

    return '';
  });

  return loginSoon;
}

/**
 * Take a draft PR out of draft. The person's own act - the skills never do it - and the one
 * thing GitHub's UI is otherwise needed for at the draft stage.
 */
export async function markReadyForReview(repo: string, number: number): Promise<void> {
  const data = await graphql(`
    query PullRequestId($owner: String!, $name: String!, $number: Int!) {
      repository(owner: $owner, name: $name) { pullRequest(number: $number) { id isDraft } }
    }
  `, { ...splitRepo(repo), number });
  const pr = data.repository?.pullRequest;

  if (!pr?.id) {
    throw new Error(`PR #${ number } was not found in ${ repo }.`);
  }
  if (!pr.isDraft) {
    return;
  }
  await graphql(`
    mutation MarkReady($id: ID!) {
      markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } }
    }
  `, { id: pr.id });
  await refreshGithub([{ repo, number }]);
}

/**
 * An issue's title and text, for judging a fix against what was asked - and the four facts
 * beside it that decide whether to start at all.
 *
 * The labels, the age, how much has been said, and whether somebody already has it. This asked
 * for `title body url` only, so the card about one issue was its prose and nothing else while
 * the card that *browses* issues showed all four for thirty of them at once. They are in the
 * same selection set as the body, so they cost no extra round trip.
 */
/**
 * Named issues, in the shape the assigned-issues table already draws.
 *
 * For the Issue tracker's followed issues: ones GitHub will never hand over from
 * `assignee:@me`, because they are somebody else's or nobody's. Aliased into one query rather
 * than one request per issue - a person following a dozen should cost a dozen fields, not a
 * dozen round trips.
 *
 * No `timelineItems`: `assignedAt` is when an issue became *yours*, and these are not. The
 * column reads as an em dash, which is the truth rather than a gap.
 *
 * An issue that has been deleted, or that this token cannot see, comes back as null from
 * GitHub and is dropped. A key that no longer resolves is not an error worth a banner - the
 * issue is gone, and the row with it.
 */
export async function issuesByNumber(repo: string, numbers: number[]): Promise<GithubIssue[]> {
  const wanted = [...new Set(numbers.filter((n) => Number.isInteger(n) && n > 0))];

  if (!wanted.length) {
    return [];
  }
  const fields = wanted.map((n) => `i${ n }: issue(number: ${ n }) { ...tracked }`).join('\n          ');
  const data = await graphql(`
    fragment tracked on Issue {
      number title url createdAt state
      repository { nameWithOwner }
      labels(first: 10) { nodes { name } }
      milestone { title url dueOn }
    }

    query TrackedIssues($owner: String!, $name: String!) {
      repository(owner: $owner, name: $name) {
        ${ fields }
      }
    }
  `, splitRepo(repo));

  return wanted
    .map((n) => data.repository?.[`i${ n }`])
    .filter(Boolean)
    .map((node: Json) => issueFrom(node));
}

export async function issueBody(repo: string, number: number): Promise<{
  title: string;
  body: string;
  url: string;
  labels: string[];
  comments: number;
  /**
   * And what was actually said, which is where an issue's evidence usually is.
   *
   * This returned `comments` - the count - and nothing else, so the Focus card that asks you to
   * commit a workspace to one issue printed "2 comments" in its header and had no way to open
   * them. On #13888 that withheld the entire content of the issue: its body is "There is clearly a
   * margin error. Check the screenshot." and the screenshot is in MSpencer87's reply. Same
   * selection set as the body, so it is one round trip either way.
   *
   * Twenty, newest last, which is how a thread reads. A long thread is a different problem and not
   * this card's.
   */
  comments_list: { author: string; body: string; at: string }[];
  createdAt: string;
  /** Every assignee. Who counts as "somebody else" is the caller's business; see readArtifacts. */
  assignees: string[];
}> {
  // From dev-api's GitHub store, which holds the issues the workspaces are about and keeps them
  // current; one it does not hold yet is read once and kept while it is asked about.
  const item = await readGithubItem(repo, number);

  if (item.kind !== 'issue' || !item.detail) {
    throw new Error(`${ repo }#${ number } is not an issue.`);
  }
  const meta = item.detail.meta || {};
  const comments: Json[] = item.detail.comments || [];

  return {
    title:         meta.title || '',
    body:          meta.body || '',
    url:           meta.url || '',
    labels:        meta.labels || [],
    comments:      Number(item.detail.commentCount || 0),
    comments_list: comments.slice(-20).map((one: Json) => ({
      author: String(one?.author || 'somebody'),
      body:   String(one?.body || ''),
      at:     String(one?.createdAt || ''),
    })).filter((one: { body: string }) => one.body),
    createdAt: meta.createdAt || '',
    assignees: meta.assignees || [],
  };
}

