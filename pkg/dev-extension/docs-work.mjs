/**
 * Start doc (My Work, 2026-12-04): the docs counterpart of Start fix. An issue that needs its docs (require/doc,
 * link-rules.mjs) and whose repository is listed here gets Start doc on its "Docs to write" card: a workspace on the
 * docs repository whose agent writes the docs to that project's conventions and opens them as a draft pull request.
 * Every other project keeps Open the issue until its docs repository and skills are known (the person: Harvester in
 * the first version, Longhorn the same day).
 *
 * The docs workspace is for no issue of its own repository, since the issue it writes for is in another one: it is
 * made with no context, so its identity is `other`, and with the developer role, so its stage follows the pull request
 * its branch opens there (stage-derive.mjs isFixWorkspace). Its name is what ties it to the issue.
 *
 * Pure: the page bundles it and dev-api inlines it at top level, so every name here starts with `docsWork` or
 * `DOCS_WORK_`.
 */
import { identityLeasedName, identitySameRepo } from './workspace-identity.mjs';

/**
 * Where each project's docs are written: the issue's repository, the docs repository its docs pull request is in, the
 * name its docs workspaces are asked for (`<name>-<issue>`: an issue number can be in both projects, and Harvester's
 * kept the name it had), the skill that writes them and the skill that reviews and answers the reviews of that
 * repository's pull requests.
 */
export const DOCS_WORK_REPOS = [
  {
    code: 'harvester/harvester', docs: 'harvester/docs', name: 'doc', write: 'my-harvester-docs', review: 'my-harvester-docs-review',
  },
  {
    code: 'longhorn/longhorn', docs: 'longhorn/website', name: 'doc-longhorn', write: 'my-longhorn-docs', review: 'my-longhorn-docs-review',
  },
];

/** The row of DOCS_WORK_REPOS whose `field` is `repo`, case ignored, or undefined. */
function docsWorkRow(field, repo) {
  const want = String(repo || '').trim().toLowerCase();

  return DOCS_WORK_REPOS.find((r) => r[field] === want);
}

/** The docs repository an issue of `repo` has its docs written in, or '' when Start doc does not know one. */
export function docsWorkRepoFor(repo) {
  return docsWorkRow('code', repo)?.docs || '';
}

/** The repository whose issues a docs repository holds the docs of, or '' for a repository that is no docs one here. */
export function docsWorkCodeRepoOf(docsRepo) {
  return docsWorkRow('docs', docsRepo)?.code || '';
}

/** The skill that writes the docs of an issue of `repo`, or '' when Start doc does not know the project. */
export function docsWorkSkillFor(repo) {
  return docsWorkRow('code', repo)?.write || '';
}

/**
 * What a docs conversation opens with: Start doc's words (reviews.ts startIssueDocs) and dev-api's `doc` message, as the
 * template the person can edit (Edit actions, `doc-issue`). `repo` and `issue` are the issue's, not the workspace's,
 * which is a checkout of the docs repository, and `docsSkill` is its project's writing skill (docsWorkSkillFor). Prose,
 * never a /slash command, which a running pane swallows.
 */
export const DOCS_WORK_PROMPT = 'Use the {{ docsSkill }} skill to write the docs for {{ repo }} issue {{ issue }} ({{ issueUrl }}) in this workspace\'s checkout of its docs repository, and open them as a draft pull request.';

/** DOCS_WORK_PROMPT for one issue of `repo`, as it shipped. */
export function docsWorkPrompt(number, repo) {
  const values = {
    repo: String(repo || ''), issue: `#${ Number(number) }`, issueUrl: `https://github.com/${ repo }/issues/${ Number(number) }`, docsSkill: docsWorkSkillFor(repo),
  };

  return DOCS_WORK_PROMPT.replace(/\{\{\s*(\w+)\s*\}\}/g, (whole, name) => values[name] ?? whole);
}

/** The name an issue's docs workspace in `docsRepo` is asked for (dev-api puts its leased prefix in front). */
export function docsWorkName(number, docsRepo) {
  return `${ docsWorkRow('docs', docsRepo)?.name || 'doc' }-${ Number(number) }`;
}

/**
 * The issue a docs workspace (`{ name, repo }`) writes for, as `{ repo, number }` with the issue's own repository, or
 * null for any other workspace. Its name is all that ties it to the issue: it is made with no context of its own.
 */
export function docsWorkIssueOf(workspace) {
  const row = docsWorkRow('docs', workspace?.repo);
  const number = Number(/-(\d+)$/.exec(String(workspace?.name || ''))?.[1]) || 0;
  const asked = row ? docsWorkName(number, row.docs) : '';

  return row && number > 0 && [asked, identityLeasedName(asked)].includes(workspace.name) ? { repo: row.code, number } : null;
}

/**
 * Whether `found`, GitHub's answer for the person's repository named like `repo`, is their fork of it. For a docs
 * repository the name does not say so: `docs` is a common name (a fork of another project's docs, or their own site),
 * and the agent would push the docs there. So it counts only with `repo` as its parent or source; when it does not,
 * the fork Start doc makes gets another name, which the skill finds among `repo`'s forks. Any other repository keeps
 * the name check it always had.
 */
export function docsWorkForkFound(found, repo) {
  const want = String(repo || '').trim().toLowerCase();

  if (!found?.full_name) {
    return false;
  }

  return !docsWorkRow('docs', want) || [found.parent?.full_name, found.source?.full_name].some((r) => String(r || '').toLowerCase() === want);
}

/**
 * What a press on a docs repository's work sends instead of the code's words, by action id, or '' where the code's
 * words stand (another action, another repository, no pull request): a review is that project's docs review skill's
 * mode B, a pending review the person submits; the feedback is its mode C, which applies the suggestions, pushes to the
 * person's fork and drafts the replies; opening the pull request is its writing skill's draft step. The code's skills
 * (my-pr-full-review, my-pr-address-feedback, my-pr-create) run the dashboard's tests and lint, push to `origin`, which
 * in a docs workspace is the docs repository itself, and open the pull request on rancher/dashboard.
 *
 * @param {string} id
 * @param {{ repo?: string, pr?: number, workspace?: { name?: string, repo?: string } | null }} [at]
 */
export function docsWorkPressPrompt(id, { repo = '', pr = 0, workspace = null } = {}) {
  const docs = docsWorkRow('docs', repo);
  const n = Number(pr) || 0;

  if (!docs) {
    return '';
  }
  const subject = `${ docs.docs } PR #${ n }`;
  const pending = `file the findings as pending comments through $CLAUDE_HARNESS_API/my-work/pr/${ docs.docs }/${ n }/comments and leave the review for me to submit.`;

  if (id === 'create-pr') {
    const issue = docsWorkIssueOf(workspace);

    return issue ? `Use the ${ docs.write } skill to open the docs in this workspace for ${ issue.repo } issue #${ issue.number } as a draft pull request on ${ docs.docs }, from its checks before pushing to the Deploy Preview.` : '';
  }
  if (!(n > 0)) {
    return '';
  }

  return {
    'full-review':        `Use the ${ docs.review } skill in mode B to review ${ subject }: ${ pending }`,
    'review-new-commits': `Use the ${ docs.review } skill in mode B on ${ subject } again, on what changed since your last review: ${ pending }`,
    'address-feedback':   `Use the ${ docs.review } skill in mode C to address the review feedback on ${ subject }: apply the suggestions, fix the same pattern across the page, push to my fork, and draft the replies for me to send. Report what you changed and what you drafted.`,
  }[id] || '';
}

/**
 * The workspace writing an issue's docs, among `workspaces` (`{ name, repo }` rows), or null: the name Start doc asks
 * for, as dev-api makes it, in the issue's docs repository.
 */
export function docsWorkspaceOf(workspaces, issue) {
  const docs = docsWorkRepoFor(issue?.repo);

  if (!docs || !(Number(issue?.number) > 0)) {
    return null;
  }
  const asked = docsWorkName(issue.number, docs);
  const names = new Set([asked, identityLeasedName(asked)]);

  return (workspaces || []).find((w) => names.has(w?.name) && identitySameRepo(w.repo, docs)) || null;
}
