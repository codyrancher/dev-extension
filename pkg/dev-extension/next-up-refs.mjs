/**
 * What a Next up card shows about its GitHub work, beside the title (the person, 2026-12-01):
 *
 *   - its repository, as a dot in its owner's color and the repository's name;
 *   - its references: the issue on top and the pull request under it, the way "Fixes #n" points, each a link to
 *     GitHub with when it last changed;
 *   - its pull request's review: the decision (draft, approved, changes requested, review required) and each
 *     reviewer's state, as the pull request view's reviewers list draws them.
 *
 * Where a card's references come from:
 *   - an assigned issue's card: the issue;
 *   - a pull request's card (the person's own, one they review, a bot's): the pull request, and its issue - the one it
 *     closes ("Fixes #n"), else the one its "Related Issue" section names (Harvester's template);
 *   - a workspace's card, or an agent's in a workspace: the issue a fix is for and the pull request it has, or the
 *     pull request a review is of, from the workspace's identity and status;
 *   - anything else (an advisory, the pool, a Jira bug, the drawer): none.
 *
 * Pure, for tests/next-up-refs.test.mjs. The context: `statuses` (workspace statuses by name), `workspaceRows`
 * (home.workspaces by name), and `prRows` / `issueRows`, the queue's rows by `owner/name#n`, for a workspace's work.
 */
import { identityOf } from './workspace-identity.mjs';
import { agoWords } from './time-format.mjs';

export { agoWords };

const lower = (v) => String(v || '').toLowerCase();

// ── Colors ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * The categorical hues (`--dev-hue-*`) a repository's color is drawn from: not green, red or gray, which say approved,
 * changes requested and nothing, on the same card.
 */
export const REPO_HUES = ['blue', 'teal', 'mauve', 'violet', 'orange'];

/**
 * The seed the hash starts from: the one that gives the owners this team works in (the products and the team's own
 * accounts) five different hues, and the products their own: rancher blue, harvester teal, longhorn orange. Any other
 * owner still gets a hue from its name.
 */
const HUE_SEED = 'repo-hue-2965:';

/** A 32-bit FNV-1a of the text, mixed, unsigned. */
function hashOf(text) {
  let h = 0x811c9dc5;

  for (const c of String(text)) {
    h ^= c.charCodeAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x45d9f3b) >>> 0;
  h ^= h >>> 16;

  return h >>> 0;
}

/** An owner's hue: every repository of an owner shares it, as the picker groups them. */
export function ownerHue(owner) {
  return REPO_HUES[hashOf(`${ HUE_SEED }${ lower(owner) }`) % REPO_HUES.length];
}

/** A repository as a card draws it: `{ full, owner, name, hue, color }`, or null for none. */
export function repoBadge(repo) {
  const full = lower(repo);
  const [owner, name] = full.split('/');

  if (!owner || !name) {
    return null;
  }
  const hue = ownerHue(owner);

  return {
    full, owner, name, hue, color: `var(--dev-hue-${ hue })`,
  };
}

// ── References ─────────────────────────────────────────────────────────────────────────────────────

/** One reference: `{ kind, number, repo, ref, url, updatedAt }`, `kind` 'issue' or 'pr', or null without a number. */
export function githubRef(kind, repo, number, url = '', updatedAt = '') {
  const n = Number(number);

  if (!n || !repo) {
    return null;
  }

  return {
    kind, number: n, repo, ref: `${ repo }#${ n }`, url: url || `https://github.com/${ repo }/${ kind === 'pr' ? 'pull' : 'issues' }/${ n }`, updatedAt: updatedAt || '',
  };
}

/** An issue `{ number, url }` as a reference, in the repository its link names, else `repo`. */
function issueRefOf(issue, repo, updatedAt = '') {
  if (!issue?.number) {
    return null;
  }
  const at = /github\.com\/([^/]+\/[^/]+)\/issues\/(\d+)/i.exec(String(issue.url || ''));

  return githubRef('issue', at ? lower(at[1]) : repo, issue.number, issue.url || '', updatedAt);
}

/** The issue a pull request closes (its `issue`, from closingIssuesReferences), in the repository its link names. */
export function closedIssueRef(pr, repo) {
  return issueRefOf(pr?.issue, repo);
}

/**
 * A pull request's issue: the one it closes ("Fixes #n"), else the one its "Related Issue" section names (dev-api
 * my-work-queue.mjs myWorkRelatedIssue: Harvester's template asks for one there instead).
 */
export function prIssueRef(pr, repo, issueRows = {}) {
  const ref = closedIssueRef(pr, repo) || issueRefOf(pr?.relatedIssue, repo);

  return ref ? { ...ref, updatedAt: issueRows?.[ref.ref]?.updatedAt || '' } : null;
}

/** A card's references, `{ issue, pr, prRow }`: each one githubRef or null, and the queue's row of its pull request. */
export function nextUpRefs(item, {
  statuses = {}, workspaceRows = {}, prRows = {}, issueRows = {},
} = {}) {
  const none = { issue: null, pr: null, prRow: null };

  if (!item) {
    return none;
  }
  const row = item.workspace ? workspaceRows?.[item.workspace] : null;
  const repo = lower(item.repo || row?.repo || (item.workspace ? 'rancher/dashboard' : ''));

  switch (item.origin) {
  case 'issue': {
    const issue = item.data?.issue || {};

    return { issue: githubRef('issue', repo, issue.number || item.number, issue.url || item.url, issue.updatedAt), pr: null, prRow: null };
  }
  case 'pr': {
    const pr = item.data?.pr || {};

    return { issue: prIssueRef(pr, repo, issueRows), pr: githubRef('pr', repo, item.number, item.url, pr.updatedAt), prRow: pr };
  }
  case 'bot':
    return { issue: null, pr: githubRef('pr', repo, item.number, item.url, item.data?.pr?.updatedAt), prRow: null };
  case 'docs': {
    // An issue's docs track (link-rules.mjs): the issue, and its docs pull request once one is open.
    const issue = item.data?.issue || {};
    const docs = item.data?.docsPr || null;
    const prRow = docs ? prRows?.[`${ lower(docs.repo) }#${ Number(docs.number) }`] || null : null;

    return {
      issue:  githubRef('issue', lower(issue.repo), issue.number, issue.url, issue.updatedAt),
      pr:     docs ? githubRef('pr', lower(docs.repo), docs.number, docs.url, prRow?.updatedAt) : null,
      prRow,
    };
  }
  case 'workspace':
  case 'drawer': {
    if (!item.workspace) {
      return none;
    }
    const identity = identityOf(row || { name: item.workspace });
    const status = statuses?.[item.workspace] || {};
    const number = status.pr || identity.pr || 0;
    const prRow = number ? prRows?.[`${ repo }#${ number }`] || null : null;
    const issue = identity.issue ? githubRef('issue', repo, identity.issue, '', issueRows?.[`${ repo }#${ identity.issue }`]?.updatedAt) : (prRow ? prIssueRef(prRow, repo, issueRows) : null);

    return { issue, pr: githubRef('pr', repo, number, '', prRow?.updatedAt), prRow };
  }
  default:
    return none;
  }
}

/** The references in the column's order, the issue first: what the card draws, one link each. */
export function nextUpRefList(item, context = {}) {
  const { issue, pr } = nextUpRefs(item, context);

  return [issue, pr].filter(Boolean);
}

// ── When ───────────────────────────────────────────────────────────────────────────────────────────

/**
 * A card's last change in words, `{ text, title }` or null: its pull request's ("Updated 42 days ago", under the PR in
 * the card's column), else its issue's; the title says which, with each one's date and time, one line each.
 */
export function updatedLine(refs = [], now = Date.now(), dateOf = (when) => new Date(when).toLocaleString()) {
  const dated = (refs || []).filter((r) => r?.updatedAt && !Number.isNaN(Date.parse(r.updatedAt)));

  if (!dated.length) {
    return null;
  }
  const lead = dated.find((r) => r.kind === 'pr') || dated[0];
  const name = (r) => (r.kind === 'pr' ? 'PR' : 'Issue');

  return {
    text:  `Updated ${ agoWords(lead.updatedAt, now) }`,
    title: dated.map((r) => `${ name(r) } #${ r.number } updated ${ dateOf(r.updatedAt) }`).join('\n'),
  };
}

// ── Review ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * Each reviewer state as the pull request view's reviewers list draws it (components/pr/Reviewers.vue STATES): its
 * icon, its tone and its words.
 */
export const REVIEWER_STATES = {
  changes:   { icon: 'icon-error', tone: 'error', label: 'requested changes' },
  approved:  { icon: 'icon-checkmark', tone: 'done', label: 'approved' },
  // A clock for who is waited on: a hollow circle read as an unticked radio button (the design review, 2026-12-01).
  // Muted, not amber: on a Workbench card amber means "yours", and these are other people's turns (the person is never
  // in the list: the review row leaves them out).
  again:     { icon: 'icon-history', tone: 'muted', label: 'was asked to look again' },
  awaiting:  { icon: 'icon-history', tone: 'muted', label: 'has not reviewed yet' },
  commented: { icon: 'icon-comment', tone: 'muted', label: 'commented' },
  dismissed: { icon: 'icon-dot-open', tone: 'muted', label: 'had their review dismissed' },
};

const REVIEWER_ORDER = ['changes', 'approved', 'again', 'awaiting', 'commented', 'dismissed'];
const VERDICT = {
  APPROVED: 'approved', CHANGES_REQUESTED: 'changes', COMMENTED: 'commented', DISMISSED: 'dismissed',
};

/**
 * A reviewer as the card names them: "you" for the person, "Copilot" for GitHub's reviewer bot, a bot without its
 * "[bot]", anyone else by login.
 */
export function reviewerName(login, me = '') {
  const who = String(login || '');

  if (me && lower(who) === lower(me)) {
    return 'you';
  }
  if (/^copilot(-pull-request-reviewer)?(\[bot\])?$/i.test(who)) {
    return 'Copilot';
  }

  return who.replace(/\[bot\]$/i, '');
}

/**
 * Whether a change request on a pull request is still its author's to answer: one stands, and whoever made it is not
 * asked to look again. GitHub's decision alone does not say: it stays "changes requested" until they review again
 * (rancher/dashboard#20199). True while the queue's row does not say whose it is (`changesBy`, a row read before that).
 */
export function changesStand(pr) {
  const asked = new Set((pr?.reviewers || []).map(lower));
  const by = pr?.changesBy || [];

  return pr?.reviewDecision === 'CHANGES_REQUESTED' && (!by.length || by.some((who) => !asked.has(lower(who))));
}

/**
 * A pull request's reviewers, `{ login, name, state, avatar, title }` each: everyone with a review (their latest) and
 * everyone asked who has none, the author left out. Asked again after a review is `again`. Changes first, then
 * approvals, then whoever is being waited on, then comments. `me` is the person, named "you".
 */
export function prReviewers(pr, { me = '' } = {}) {
  const author = lower(pr?.author);
  const asked = new Set((pr?.reviewers || []).map(lower));
  const people = new Map();

  for (const r of pr?.reviews || []) {
    const who = String(r?.login || '');

    if (who && lower(who) !== author && VERDICT[r.state]) {
      people.set(lower(who), { login: who, state: asked.has(lower(who)) ? 'again' : VERDICT[r.state] });
    }
  }
  const changesBy = new Set((pr?.changesBy || []).map(lower));

  for (const who of pr?.reviewers || []) {
    if (who && !people.has(lower(who)) && lower(who) !== author) {
      people.set(lower(who), { login: who, state: changesBy.has(lower(who)) ? 'again' : 'awaiting' });
    }
  }

  return [...people.values()]
    .sort((a, b) => REVIEWER_ORDER.indexOf(a.state) - REVIEWER_ORDER.indexOf(b.state) || a.login.localeCompare(b.login))
    .map((p) => {
      const name = reviewerName(p.login, me);

      return {
        ...p, name, avatar: /\//.test(p.login) ? '' : `https://github.com/${ encodeURIComponent(p.login) }.png?size=40`, title: `${ name === 'you' ? 'You' : `@${ p.login }` } ${ REVIEWER_STATES[p.state].label }`,
      };
    });
}

/**
 * A pull request's state as badges, `{ label, tone, title }` each, said from where the person stands (`me`), because
 * GitHub's "Review required" means two things to them (the person, 2026-12-01):
 *
 *   - someone else's pull request (in amber, the person's turn; orange is an agent asking, 2026-12-01): "Your review needed" when they are asked and have not reviewed, "Re-review
 *     requested" when they are asked again after a review, "You reviewed" when they have and nobody asked again (it waits
 *     to be asked again), then GitHub's verdict only when it is one (approved, changes requested);
 *   - their own: a draft, then GitHub's decision, its "Review required" said as "Waiting for review", and so are changes
 *     requested by reviewers who are all asked to look again (changesStand); with nobody asked it waits on them, "Nobody asked".
 */
export function prDecision(pr, { me = '' } = {}) {
  if (!pr) {
    return [];
  }
  const out = pr.draft ? [{ label: 'Draft', tone: 'muted', title: 'A draft pull request' }] : [];
  const verdicts = {
    APPROVED:          { label: 'Approved', tone: 'done', title: 'Approved: enough reviewers approved it' },
    CHANGES_REQUESTED: { label: 'Changes requested', tone: 'error', title: 'A reviewer asked for changes' },
  };
  const own = !me || lower(pr.author) === lower(me);

  if (!own) {
    const asked = !!pr.reviewRequested || (pr.reviewers || []).some((r) => lower(r) === lower(me));
    const mine = String(pr.myReviewState || (pr.reviews || []).find((r) => lower(r?.login) === lower(me))?.state || '');
    const said = {
      APPROVED: 'You approved it', CHANGES_REQUESTED: 'You asked for changes', COMMENTED: 'You commented', DISMISSED: 'Your review was dismissed',
    }[mine] || 'You reviewed it';
    let yours = null;

    if (asked && !mine) {
      yours = { label: 'Your review needed', tone: 'attention', title: 'You are asked to review it and have not yet' };
    } else if (asked) {
      yours = { label: 'Re-review requested', tone: 'attention', title: `${ said }, and you are asked to look again` };
    } else if (mine) {
      yours = { label: 'You reviewed', tone: 'waiting', title: `${ said }; it waits until you are asked to look again` };
    }

    return [...out, ...(yours ? [yours] : []), ...(verdicts[pr.reviewDecision] ? [verdicts[pr.reviewDecision]] : [])];
  }
  if (!pr.draft && pr.reviewDecision === 'CHANGES_REQUESTED' && !changesStand(pr)) {
    return [{ label: 'Waiting for review', tone: 'waiting', title: 'Changes were requested, and whoever asked for them is asked to look again' }];
  }
  if (!pr.draft && pr.reviewDecision === 'REVIEW_REQUIRED' && pr.reviewers?.length === 0) {
    return [{ label: 'Nobody asked', tone: 'attention', title: 'It needs a review, and nobody is asked for one now' }];
  }
  // A draft is not waiting for review (the design review, 2026-12-01: "Draft" beside "Waiting for review" said two states).
  const decision = {
    ...verdicts, ...(pr.draft ? {} : { REVIEW_REQUIRED: { label: 'Waiting for review', tone: 'waiting', title: 'Waiting for the reviewers it needs' } }),
  }[pr.reviewDecision];

  return decision ? [...out, decision] : out;
}

/**
 * The line a docs card draws above its review: the issue's code pull requests and where each stands (the person,
 * 2026-12-01: "for docs PR, we can have the status of the actual CODE PR there ... it could even be merged"). From
 * the code track (link-rules.mjs issueTracks), the merged ones first, then the open ones; a closed, unmerged one is not
 * said. Each `{ repo, number, url, text, badges }`: "Merged", or an open one said as its own card says it (prDecision
 * on the queue's row: Draft, Approved, Changes requested, Waiting for review), else "Open". `[]` when the issue has no
 * code pull request yet; null without a code track (no issue to read it from). With none of the person's and the
 * board saying QA has it (link-rules.mjs withQa), one entry with no link: "With QA".
 */
export function codePrs(tracks, { prRows = {}, me = '' } = {}) {
  if (!tracks?.code) {
    return null;
  }
  const prs = (tracks.code.prs || []).filter((p) => p?.merged || lower(p?.state) === 'open');

  if (!prs.length && tracks.code.board) {
    return [{
      repo: '', number: 0, url: '', text: '', badges: [{ label: 'With QA', tone: 'done', title: 'The board says QA has it: the code is done' }],
    }];
  }

  return [...prs].sort((a, b) => Number(!!b.merged) - Number(!!a.merged)).map((p) => {
    const repo = lower(p.repo);
    const said = p.merged ? [{ label: 'Merged', tone: 'done', title: 'Merged: the code is in' }] : prDecision(prRows[`${ repo }#${ Number(p.number) }`], { me });

    return {
      repo,
      number: Number(p.number),
      url:    p.url || `https://github.com/${ repo }/pull/${ Number(p.number) }`,
      text:   `${ repo.split('/')[1] || repo } #${ Number(p.number) }`,
      badges: said.length ? said : [{ label: 'Open', tone: 'default', title: 'Open' }],
    };
  });
}

// ── Milestone ──────────────────────────────────────────────────────────────────────────────────────

/** A row's milestone (the queue's flat `milestone`, `milestoneUrl`, `milestoneDue`) as `{ title, url, due }`, or null. */
function milestoneFrom(row) {
  return row?.milestone ? { title: String(row.milestone), url: String(row.milestoneUrl || ''), due: String(row.milestoneDue || '') } : null;
}

/**
 * A card's milestone, drawn on every card that is GitHub's or Jira's work (the person, 2026-12-01: "one detail we need
 * to always see is the milestone ... an important piece of data"): `{ title, url, due, none }`, `title` '' when it has
 * none (the card says `none`), or null for a card that is neither (an agent's, a workspace's without a pull request).
 * The plan's first: the issue's own (an issue's or a docs card's, or the assigned issue a card's references name),
 * then the issue its pull request closes or names under "Related Issue", then the pull request's own. A Jira bug's is its first fix version.
 */
export function nextUpMilestone(item, context = {}) {
  if (item?.origin === 'bug') {
    const version = String((item.data?.bug?.fixVersions || [])[0] || '');

    return {
      title: version, url: '', due: '', none: 'No fix version',
    };
  }
  const { issue, pr, prRow } = nextUpRefs(item, context);

  if (!issue && !pr) {
    return null;
  }
  const row = prRow || item?.data?.pr || null;
  const found = milestoneFrom(item?.data?.issue) || milestoneFrom(issue ? context.issueRows?.[issue.ref] : null) || milestoneFrom(row?.issue) || milestoneFrom(row?.relatedIssue) || milestoneFrom(row);

  return { ...(found || { title: '', url: '', due: '' }), none: 'No milestone' };
}

/**
 * When a milestone is due, in words and a tone, or null without a date: "overdue" (error), "due today", "due tomorrow",
 * "due in 5 days" within two weeks (attention), else "due Jan 22" (muted), with the year when it is not this one.
 * GitHub keeps a due date as a day, so days are counted in UTC.
 */
export function milestoneDue(due, now = Date.now()) {
  const at = Date.parse(due || '');

  if (Number.isNaN(at)) {
    return null;
  }
  const day = (t) => Math.floor(t / 86_400_000);
  const days = day(at) - day(now);

  if (days < 0) {
    return { text: 'overdue', tone: 'error' };
  }
  if (days <= 14) {
    return { text: days === 0 ? 'due today' : days === 1 ? 'due tomorrow' : `due in ${ days } days`, tone: 'attention' };
  }
  const sameYear = new Date(at).getUTCFullYear() === new Date(now).getUTCFullYear();

  return { text: `due ${ new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC', ...(sameYear ? {} : { year: 'numeric' }) }) }`, tone: 'muted' };
}
