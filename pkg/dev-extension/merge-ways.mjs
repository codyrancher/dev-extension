/**
 * The two ways a pull request is merged from Workbench, squashed or with a merge commit, and every word said about them:
 * the row, the question, the notice, and why GitHub did not. One table for the workspace window, the pull request window
 * and My Work, so the question always names the way that is sent (the person, 2026-12-29: "squash and merge and merge as
 * options everywhere we have merge. And squash and merge should be the default option").
 *
 * Each way is an action of its own (action-registry.mjs): `merge` has always squashed, so it stays the squashing one in
 * every button a person edited, and `merge-commit` is the other. A bot's pull request is approved on the way.
 */
import { plural } from './format.mjs';

/** The ways, by action id. `method` is GitHub's `merge_method`; `other` the way to use instead when GitHub refuses this one. */
const WAYS = {
  merge: {
    method: 'squash', bot: false, label: 'Squash and merge', description: 'All its commits go in as one', asks: 'All its commits go in as one.', done: 'squashed and merged', refused: 'doesn\'t allow squashing', other: 'Merge',
  },
  'merge-commit': {
    method: 'merge', bot: false, label: 'Merge', description: 'Keeps every commit, and adds a merge commit', asks: 'Every commit is kept, and a merge commit is added.', done: 'merged', refused: 'doesn\'t allow merge commits', other: 'Squash and merge',
  },
  'bot-merge': {
    method: 'squash', bot: true, label: 'Approve, squash and merge', description: 'Approves it, and all its commits go in as one', asks: 'You approve it, all its commits go in as one, and its branch is deleted.', done: 'approved, squashed and merged', refused: 'doesn\'t allow squashing', other: 'Merge',
  },
  'bot-merge-commit': {
    method: 'merge', bot: true, label: 'Approve and merge', description: 'Approves it, keeps every commit, and adds a merge commit', asks: 'You approve it, every commit is kept with a merge commit, and its branch is deleted.', done: 'approved and merged', refused: 'doesn\'t allow merge commits', other: 'Squash and merge',
  },
};

/** Where a repository allows neither: only rebasing is left, which GitHub's own page does. */
export const MERGE_ON_GITHUB = Object.freeze({ id: 'merge-github', label: 'Merge on GitHub' });

/** What an action merges with, `{ id, method, bot, label, description }`, or null for an action that is no merge. */
export function mergeWay(id) {
  const way = Object.hasOwn(WAYS, id) ? WAYS[id] : null;

  return way && {
    id, method: way.method, bot: way.bot, label: way.label, description: way.description,
  };
}

/**
 * The rows a merge is offered as, squashing first. `allowed` is what the repository says (merge-ways.ts `allowedMerges`):
 * a way it does not allow is left out, one it did not say is offered, and with neither allowed it is GitHub's page.
 */
export function mergeRows(allowed = {}, { bot = false } = {}) {
  const rows = Object.keys(WAYS).filter((id) => WAYS[id].bot === bot && allowed?.[WAYS[id].method] !== false).map((id) => ({ id, label: WAYS[id].label, description: WAYS[id].description }));

  return rows.length ? rows : [{ ...MERGE_ON_GITHUB }];
}

/**
 * The question before a merge, by the action's id: the pull request's title, and under it (`note`) what is done to its
 * commits. `replies`: drafted replies the merge leaves unsent.
 */
export function mergeQuestion(id, { number = 0, title = '', replies = 0 } = {}) {
  const way = WAYS[id];
  const unsent = replies ? `${ plural(replies, 'reply', 'replies') } you drafted ${ replies === 1 ? 'is' : 'are' } not sent.` : '';

  const does = [way.asks, unsent].filter(Boolean).join(' ');

  return {
    title: `${ way.label } #${ number }?`, message: title || does, note: title ? does : '', confirmLabel: way.label,
  };
}

/** What is said once it is merged. `workspace`: it has one, which stays; `branchKept`: GitHub did not delete a bot's branch. */
export function mergeNotice(id, { number = 0, workspace = false, branchKept = false } = {}) {
  return [`#${ number } is ${ WAYS[id].done }.`, branchKept ? 'GitHub didn\'t delete its branch.' : '', workspace ? 'Its workspace stays until you delete it.' : ''].filter(Boolean).join(' ');
}

/** Why Workbench did not send the merge itself: the checks, or a head the person has not seen. */
export const MERGE_HELD = {
  failing: (number) => `#${ number } isn't merged: a check is failing. Fix it or run it again first.`,
  running: (number) => `#${ number } isn't merged: its checks are still running. Merge it when they pass.`,
  moved:   (number) => `#${ number } has new commits, so it isn't merged. Look at them, then merge again.`,
  twice:   (number) => `#${ number } is already being merged.`,
  merged:  (number) => `#${ number } is merged already.`,
  closed:  (number) => `#${ number } is closed, so it can't be merged.`,
};

/** GitHub's own sentence in an error dev-api passed on ("GitHub PUT ... answered 405: {"message": ...}"), or ''. */
function githubSaid(error) {
  const found = /"message"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(String(error?.message || ''));

  return found ? found[1].replace(/\\(.)/g, '$1').trim() : '';
}

/** The method GitHub's refusal says the repository does not allow, 'squash' or 'merge', or '' for any other refusal. */
export function refusedMethod(error) {
  const said = githubSaid(error);

  return /squash merges? (are|is) not allowed/i.test(said) ? 'squash' : (/merge commits? (are|is) not allowed/i.test(said) ? 'merge' : '');
}

/**
 * Why GitHub did not merge, as one sentence and what to do now. `id` is the way that was sent, `approved` that a bot's
 * pull request was approved before the refusal. Without an answer it may be merged all the same, and that is what is said.
 */
export function mergeRefused(id, error, { number = 0, approved = false } = {}) {
  const said = githubSaid(error);
  const status = Number(error?.status) || 0;
  const refused = refusedMethod(error);
  let why = '';

  if (refused) {
    const way = Object.values(WAYS).find((one) => one.method === refused);

    why = `this repository ${ way.refused }. Use ${ mergeWay(id)?.bot ? Object.values(WAYS).find((one) => one.bot && one.method !== refused).label : way.other } instead.`;
  } else if (status === 409 || /head branch was modified/i.test(said)) {
    return approved ? `#${ number } is approved, but not merged: it has new commits. Look at them, then merge again.` : MERGE_HELD.moved(number);
  } else if (status === 403 && /\btoken\b/i.test(said)) {
    why = 'your GitHub token may not merge here. Change it in Settings.';
  } else if (status === 403 || status === 404) {
    why = 'you can\'t merge in this repository. Ask somebody who can.';
  } else if (said) {
    why = /[.!?]$/.test(said) ? said : `${ said }.`;
  } else {
    return `${ approved ? `#${ number } is approved. ` : '' }GitHub's answer didn't arrive, so #${ number } may be merged. Look at it on GitHub before you merge again.`;
  }

  return approved ? `#${ number } is approved, but not merged: ${ why }` : `GitHub didn't merge #${ number }: ${ why }`;
}
