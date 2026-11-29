// The skills check before a press starts an agent (onboarding P4, design 7.3): the repository in use can be read, and
// has the skill the pressed button runs. When it fails, nothing is created and no agent starts, and the press says
// why in one sentence (S1 to S5). A saved copy still counts: agents start from it. Pure, for node tests.
import { skillsRowReason } from './skills-row.mjs';

/** The skill each starting press runs, and the press's own words. */
export const SKILLS_GATE_NEEDS = {
  fix:                { skill: 'my-issue-fix', press: 'Start fix', work: 'fix an issue' },
  review:             { skill: 'my-pr-full-review', press: 'Start the review', work: 'review a pull request' },
  'review-again':     { skill: 'my-pr-review-new-commits', press: 'See the new commits', work: 'review new commits' },
  'address-feedback': { skill: 'my-pr-address-feedback', press: 'Address feedback', work: 'address review feedback' },
  'fix-ci':           { skill: 'my-ci-triage', press: 'Fix checks', work: 'fix the checks' },
  'create-pr':        { skill: 'my-pr-create', press: 'Create the PR', work: 'open a pull request' },
};

/** The skills the product's buttons name, every one: what a repository must have (the change sheet checks them). */
export const SKILLS_GATE_ALL = [...new Set(Object.values(SKILLS_GATE_NEEDS).map((n) => n.skill))];

const SKILLS_GATE_NOTHING = 'Nothing was started.';

/**
 * Why press `id` starts nothing, or '' when it may start. `answer` is GET /skills' answer (with `repo` when dev-api
 * says it), `failure` `{ status, message }` when that read failed, `repo` the repository in use when known.
 */
export function skillsGateRefusal(id, { answer = null, failure = null, repo = '' } = {}) {
  const need = SKILLS_GATE_NEEDS[id];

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
