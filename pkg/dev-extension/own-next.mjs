/**
 * What the person's own pull request asks of them next: one answer for the workspace window, the pull request window and
 * My Work's card, so the same pull request never reads "Merge" in one, "Read the feedback" in another and "Merge…" in the
 * third (the person, 2026-12-29). Each place gives the facts it read (action-applies.mjs), and draws the face and the
 * rows given here, in this order; what only makes sense in one of them it adds after these.
 *
 * The face does the next step, and going to look is a row under it. Where nothing is to be done now, because it waits on
 * somebody else or on its checks, there is no face, and each place offers its own way on.
 */
import { actionApplies } from './action-applies.mjs';
import { mergeRows, MERGE_ON_GITHUB } from './merge-ways.mjs';
import { plural } from './format.mjs';

/** The steps' words, by action id: the same in every place, and in Edit actions (action-registry.mjs). */
export const OWN_WORDS = {
  'send-replies':      'Send replies',
  'go-replies':        'Review replies',
  'send-rerequest':    'Send and re-request review',
  'rerequest-only':    'Re-request review only…',
  'mark-ready':        'Mark ready for review',
  'update-branch':     'Update branch on GitHub',
  'conflicts-github':  'Resolve conflicts on GitHub',
  'see-checks':        'See the failing checks',
  'rerun-ci':          'Re-run failed checks',
  'read-feedback':     'Read the feedback',
  rerequest:           'Re-request review…',
  'request-reviewers': 'Request reviewers…',
  'address-feedback':  'Address the feedback',
  'fix-ci':            'Fix checks with the agent',
  'resolve-conflicts': 'Resolve conflicts',
};

/** The steps in the order a button lists them: merging first, then the pull request's own, then the agent's. */
export const OWN_ORDER = ['merge', 'merge-commit', MERGE_ON_GITHUB.id, 'go-replies', 'send-replies', 'send-rerequest', 'rerequest-only', 'mark-ready', 'update-branch', 'conflicts-github', 'see-checks', 'rerun-ci', 'read-feedback', 'rerequest', 'request-reviewers'];
export const OWN_AGENT_ORDER = ['address-feedback', 'fix-ci', 'resolve-conflicts'];

/** A send where the replies aren't on show: the press goes to them in the pull request window, so its words end in dots. */
export function goesTo(row) {
  const label = row?.label || '';

  return ['send-replies', 'send-rerequest'].includes(row?.id) && !label.endsWith('…') ? `${ label }…` : label;
}

/** What an agent's step is without an agent to start: the same thing, looked at by the person. */
const BY_HAND = { 'address-feedback': 'read-feedback', 'fix-ci': 'see-checks', 'resolve-conflicts': 'conflicts-github' };

/** Whether the pull request is approved and out of draft: what is left then is merging it, or what keeps it from that. */
const approved = (f) => !!f.approved && !f.draft;

/** Which step comes first, by what the pull request waits on; '' when it waits on somebody else, or on its checks. */
function faceOf(f, can, merges, replies) {
  if (merges.length) {
    return merges[0].id;
  }
  if (replies) {
    return Number(f.repliesToGo) > 0 ? 'go-replies' : 'send-replies';
  }
  if (can('resolve-conflicts')) {
    return 'resolve-conflicts';
  }
  if (f.ci === 'failing') {
    return can('fix-ci') ? 'fix-ci' : 'see-checks';
  }
  if (approved(f)) {
    if (can('update-branch')) {
      return 'update-branch';
    }

    return f.ci !== 'running' && can('address-feedback') ? 'address-feedback' : '';
  }
  if (can('address-feedback') && !f.answered) {
    return 'address-feedback';
  }
  if (can('mark-ready')) {
    return 'mark-ready';
  }
  // Whoever asked for changes and got them is asked again also while somebody else is still to look.
  if (!f.draft && can('rerequest') && (!Number(f.asked) || f.answered)) {
    return f.ci === 'running' ? '' : 'rerequest';
  }
  if (!f.draft && !Number(f.asked) && can('request-reviewers')) {
    return 'request-reviewers';
  }

  return can('update-branch') ? 'update-branch' : '';
}

/**
 * The next step of an own, open pull request: `{ face, rows }`. `face` is an action id, '' when nothing is to be
 * done and the place offers its own way on; `rows` every step that applies now, the face's among them, each `{ id, label,
 * description?, disabled?, agent? }`. Null for one that is merged, closed or not read.
 *
 * `facts` are action-applies.mjs's, with `replies` and `repliesToGo` (drafted replies, and those not marked good), and
 * `praise`, the approving reviews that say something: nothing to answer, but words to read. `merges` is what the
 * repository allows (merge-ways.ts), or a function that answers it, called only when a merge is offered. `agent: false` is
 * a place with no agent to start.
 */
export function ownNext(facts = {}, { merges = {}, agent = true } = {}) {
  const f = facts || {};

  if (f.open !== true) {
    return null;
  }
  const can = (id) => actionApplies(id, f);
  const ways = can('merge') ? mergeRows(typeof merges === 'function' ? merges() : merges) : [];
  const replies = Number(f.replies) || 0;
  const toGo = Number(f.repliesToGo) || 0;
  const wait = toGo ? { disabled: true, description: toGo === 1 ? 'Mark the last one good first' : `Mark the other ${ toGo } good first` } : {};
  const row = (id, extra = {}) => ({ id, label: OWN_WORDS[id], ...extra });
  const step = faceOf(f, can, ways, replies);
  const face = agent ? step : BY_HAND[step] || step;
  const rows = [
    ...ways,
    ...(replies && toGo ? [row('go-replies', { label: `Review ${ plural(toGo, 'reply', 'replies') }` })] : []),
    ...(replies ? [row('send-replies', { label: `Send ${ plural(replies, 'reply', 'replies') }`, ...wait })] : []),
    // Asking for another look comes with the send only while the pull request can't be merged as it is.
    ...(replies && !ways.length && can('rerequest') ? [row('send-rerequest', wait), row('rerequest-only')] : []),
    ...(can('mark-ready') ? [row('mark-ready')] : []),
    ...(can('update-branch') ? [row('update-branch')] : []),
    ...(can('resolve-conflicts') ? [row('conflicts-github')] : []),
    ...(f.ci === 'failing' ? [row('see-checks')] : []),
    ...(can('restart-ci') ? [row('rerun-ci')] : []),
    ...(can('address-feedback') || Number(f.praise) > 0 ? [row('read-feedback')] : []),
    ...(can('rerequest') && (!replies || ways.length) ? [row('rerequest')] : []),
    // New reviewers, only once nothing more pressing waits: not beside a failing check or feedback.
    ...(!approved(f) && !Number(f.asked) && can('request-reviewers') && ['mark-ready', 'rerequest', 'request-reviewers', ''].includes(step) ? [row('request-reviewers')] : []),
    ...(agent ? OWN_AGENT_ORDER.filter(can).map((id) => row(id, { agent: true })) : []),
  ];

  return { face, rows };
}
