// The skills check before a press starts an agent (onboarding P4, design 7.3): the repository in use can be read, and
// has the skill the pressed button runs. When it fails, nothing is created and no agent starts, and the press says
// why in one sentence (S1 to S5). A saved copy still counts: agents start from it. Pure, for node tests.
import { skillsRowReason } from './skills-row.mjs';
import { DOCS_WORK_REPOS } from './docs-work.mjs';

/**
 * The skill each starting press runs, and the press's own words. `optional`: a project's own press (Start doc writes
 * Harvester's and Longhorn's docs, each with its own skill: skillsGateNeed), which stops when its skill is missing but
 * does not make a repository without it unfit for the rest.
 */
export const SKILLS_GATE_NEEDS = {
  fix:                { skill: 'my-issue-fix', press: 'Start fix', work: 'fix an issue' },
  doc:                { skill: 'my-harvester-docs', press: 'Start doc', work: 'write an issue\'s docs', optional: true },
  review:             { skill: 'my-pr-full-review', press: 'Start the review', work: 'review a pull request' },
  'review-again':     { skill: 'my-pr-review-new-commits', press: 'See the new commits', work: 'review new commits' },
  'address-feedback': { skill: 'my-pr-address-feedback', press: 'Address the feedback', work: 'address review feedback' },
  'fix-ci':           { skill: 'my-ci-triage', press: 'Fix checks with the agent', work: 'fix the checks' },
  'create-pr':        { skill: 'my-pr-create', press: 'Create the PR', work: 'open a pull request' },
};

/** The skills the product's buttons name, but the optional ones: what a repository must have (the change sheet checks them). */
export const SKILLS_GATE_ALL = [...new Set(Object.values(SKILLS_GATE_NEEDS).filter((n) => !n.optional).map((n) => n.skill))];

const SKILLS_GATE_NOTHING = 'Nothing was started.';

/** The presses that run a docs repository's own skills on its pull requests, as docs-work.mjs docsWorkPressPrompt words them. */
const SKILLS_GATE_DOCS_REVIEW = ['review', 'review-again', 'address-feedback'];

/**
 * What press `id` needs on work in `workRepo` (the pull request's or the workspace's repository): SKILLS_GATE_NEEDS,
 * but Start doc on an issue of a project Start doc knows runs that project's writing skill, and on its docs repository
 * the review presses run its review skill and Create the PR its writing skill, whose words they send there instead of
 * the code's (docs-work.mjs). Null for a press that starts no agent.
 */
export function skillsGateNeed(id, workRepo = '') {
  const need = SKILLS_GATE_NEEDS[id] || null;
  const repo = String(workRepo || '').trim().toLowerCase();
  const project = DOCS_WORK_REPOS.find((r) => r.code === repo);
  const docs = DOCS_WORK_REPOS.find((r) => r.docs === repo);

  if (need && id === 'doc' && project) {
    return { ...need, skill: project.write };
  }
  if (!need || !docs) {
    return need;
  }
  if (SKILLS_GATE_DOCS_REVIEW.includes(id)) {
    return { ...need, skill: docs.review };
  }

  return id === 'create-pr' ? { ...need, skill: docs.write } : need;
}

/**
 * Why press `id` starts nothing, or '' when it may start. `answer` is GET /skills' answer (with `repo` when dev-api
 * says it), `failure` `{ status, message }` when that read failed, `repo` the skills repository in use when known, and
 * `workRepo` the repository the press works in (skillsGateNeed).
 */
export function skillsGateRefusal(id, {
  answer = null, failure = null, repo = '', workRepo = '',
} = {}) {
  const need = skillsGateNeed(id, workRepo);

  if (!need) {
    return '';
  }
  if (failure) {
    if (Number(failure.status) === 409) {
      return `${ SKILLS_GATE_NOTHING } This Rancher has no skills repository, and your agent needs its skills to ${ need.work }.`;
    }

    return `${ SKILLS_GATE_NOTHING } ${ skillsRowReason(failure, repo) }`;
  }
  const names = new Set((answer?.skills || []).map((s) => s?.name));

  if (answer && !names.has(need.skill)) {
    const where = answer.repo || repo;

    return `${ SKILLS_GATE_NOTHING } The skills${ where ? ` in ${ where }` : '' } do not include ${ need.skill }, which ${ need.press } runs.`;
  }

  return '';
}

/** The skills of SKILLS_GATE_ALL that `answer` lacks: what the change sheet refuses a repository for. */
export function skillsGateMissing(answer) {
  const names = new Set((answer?.skills || []).map((s) => s?.name));

  return SKILLS_GATE_ALL.filter((name) => !names.has(name));
}
