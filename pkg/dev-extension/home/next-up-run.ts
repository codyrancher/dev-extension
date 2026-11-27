// What Next up's rows and its context modal do when pressed (the PM's spec, 2026-11-27). Every runner takes
// the event that pressed it and does nothing without one (next-up-press.mjs), so no timer, watcher or data
// update can write, start, send or mark. Starts ask the setup gate first; every write to GitHub asks first,
// naming its subject. None of them navigates: a start answers the conversation it began, for the page to
// show over My Work.
import { ACTIONS, needsOf } from '../row-actions.mjs';
import { pressed, NOT_PRESSED } from './next-up-press.mjs';
import { requireSetup } from './setup-gate';
import {
  startPrReview, startIssueFix, startAlertFix, startDependabotReview, startCiTriage, startJiraTriage, startDiscussion,
  mergePr, approveAndMerge, ensureWorkspace, sendReplyDrafts, submitReview, devApi, markReplyDraft,
} from '../reviews';
import { requestReviewers } from '../github';
import { markPrReady } from '../mark-ready';
import { patchPrefs } from '../prefs';
import { actionForBug, TRIAGE_ACTIONS } from '../jira';
import { ANSWER_FEEDBACK_TEMPLATE } from '../review-prompt.mjs';
import { homeStore, homeRepo, confirmAction, noteWorkspace } from './home-data';
import { credentialOf } from './run-action';
// ── a stuck agent's fix (fixStuckNextUp, below) ──
import { workspaceRoute } from './run-action';
import { startConversationPane } from '../conversations';
import { openSetupPrompt } from '../setup-prompt';
import { focusConversation } from '../chat-focus';
// ── end of a stuck agent's fix ──

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface NextUpResult {
  ok: boolean;
  cancelled?: boolean;
  error?: string;
  credential?: 'github' | 'jira' | '';
  /** What happened, for the toast. */
  message?: string;
  /** Where a start runs, for "Started in … · working" and the toast's Open it. */
  workspace?: string;
  conversation?: string;
  /** A route the caller goes to once it has put away what it drew (a stuck agent's terminal). */
  navigate?: Json;
}

const subject = (item: Json) => (item.number ? `#${ item.number }` : (item.data?.bug?.key || item.title || 'it'));
const repoOf = (item: Json) => item.repo || homeRepo();
const fill = (template: string, values: Record<string, string | number>) => template.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => String(values[k] ?? ''));

/** What a start says at the gate, in the person's words. */
function whyOf(id: string, item: Json): string {
  const n = subject(item);

  return {
    review:              `To review ${ n }, Dev makes a workspace and starts your coding agent on it.`,
    'review-again':      `To review the new commits on ${ n }, Dev starts your coding agent in its workspace.`,
    fix:                 `To fix ${ n }, Dev makes a workspace and starts your coding agent on it.`,
    'fix-ci':            `To fix CI on ${ n }, Dev makes a workspace and starts your coding agent on it.`,
    'address-feedback':  `To address the feedback on ${ n }, Dev starts your coding agent in its workspace.`,
    'create-pr':         'To put the work up for review, Dev starts your coding agent in its workspace.',
    'resolve-conflicts': `To resolve the conflicts on ${ n }, Dev starts your coding agent in its workspace.`,
    describe:            `To describe ${ n }, Dev starts your coding agent in its workspace.`,
    'alert-fix':         'To fix this advisory, Dev makes a workspace and starts your coding agent on it.',
    'bot-review':        `To review the Dependabot bump ${ n }, Dev starts your coding agent on it.`,
    'jira-triage':       `To triage ${ n }, Dev reads it from Jira and starts your coding agent on it.`,
  }[id] || 'Dev needs this before it can start the work.';
}

/** The workspace a PR's start runs in: the row's, or one made for it (the same name a review or a fix would take). */
async function workspaceFor(item: Json): Promise<string> {
  if (item.workspace) {
    return item.workspace;
  }
  const name = await ensureWorkspace(homeStore(), `pr-${ item.number }`, item.data?.pr?.title || item.title || '', repoOf(item), true, { pr: item.number });

  noteWorkspace({
    name, repo: repoOf(item), identity: { kind: 'review', pr: item.number }, createdAt: new Date().toISOString(), state: 'creating', title: item.title || '',
  });

  return name;
}

/** A skill started in a workspace's own new conversation, which the page then shows over My Work. */
async function startSkill(item: Json, title: string, prompt: string): Promise<NextUpResult> {
  const workspace = await workspaceFor(item);
  const conversation = await startDiscussion(workspace, title, '', { label: 'my-work-next-up' }, prompt);

  return {
    ok: true, workspace, conversation: conversation?.id || '', message: `${ title }: started in ${ workspace }.`,
  };
}

/**
 * A start: the agent or the workspace a row's primary begins, one press, behind the gate. Answers where it
 * runs, so the row can say "Started in … · working" and the toast can open the conversation over My Work.
 */
export async function startNextUp(id: string, item: Json, press: Event | null): Promise<NextUpResult> {
  if (!pressed(press)) {
    return NOT_PRESSED;
  }
  if ((ACTIONS as Record<string, { starts?: boolean }>)[id]?.starts && !(await requireSetup(needsOf(id) as never, whyOf(id, item)))) {
    return { ok: false, cancelled: true };
  }
  const store = homeStore();
  const repo = repoOf(item);
  const pr = { number: item.number, title: item.data?.pr?.title || item.title || '', issue: item.data?.pr?.issue || null };

  try {
    let started: Json;

    switch (id) {
    case 'review':
      started = await startPrReview(store, pr, repo, item.task === 'review-unstarted' ? item.workspace : '');
      break;
    case 'review-again':
      if (!item.workspace) {
        started = await startPrReview(store, pr, repo);
        break;
      }

      return await startSkill(item, 'Review the new commits', `Use the my-pr-review-new-commits skill on ${ repo } PR ${ item.number }.`);
    case 'fix':
      started = await startIssueFix(store, { number: item.number, title: item.data?.issue?.title || item.title || '' }, repo);
      break;
    case 'fix-ci':
      started = await startCiTriage(store, pr, repo, item.workspace || '');
      break;
    case 'address-feedback':
      // The rail's feedback stage's own skill (workspace-rail.ts): fix what has merit, answer what does not, push.
      return await startSkill(item, 'Address feedback', fill(ANSWER_FEEDBACK_TEMPLATE, { repo, pr: item.number }));
    case 'create-pr':
      return await startSkill(item, 'Create the PR', 'Use the my-pr-create skill.');
    case 'resolve-conflicts':
      return await startSkill(item, 'Resolve conflicts', `Rebase ${ repo } PR ${ item.number }'s branch onto its base branch, resolve the conflicts, re-verify, and push. Say what you changed.`);
    case 'describe':
      return await startSkill(item, 'Describe it', `Use the my-pr-fill-template skill to write the description of ${ repo } PR ${ item.number }, and update it on GitHub once I have read it.`);
    case 'alert-fix':
      started = await startAlertFix(store, item.data?.group, repo);
      break;
    case 'bot-review':
      started = await startDependabotReview(store, { number: item.number }, repo);
      break;
    case 'jira-triage': {
      const action = actionForBug(item.data?.bug, item.data?.cat);

      started = await startJiraTriage(store, item.data?.bug, action);
      started.label = TRIAGE_ACTIONS[action]?.label || 'Triage';
      break;
    }
    default:
      return { ok: false, error: `Nothing here starts "${ id }".` };
    }

    return {
      ok: true, workspace: started?.workspace || '', conversation: started?.conversation?.id || '', message: `${ started?.label || ACTIONS[id as keyof typeof ACTIONS]?.label || 'Started' } ${ subject(item) }: started in ${ started?.workspace }.`,
    };
  } catch (e) {
    const error = (e as Error)?.message || String(e);

    return { ok: false, error, credential: credentialOf(error, id === 'jira-triage' ? 'jira' : 'github') };
  }
}

/** The people a re-request goes to: the reviewers of the PR as the row knows them. */
function reviewersOf(item: Json, given: string[] = []): string {
  const who = [...new Set([...given, ...(item.data?.pr?.reviewers || [])].filter(Boolean))];

  return who.length ? who.map((w) => `@${ w }`).join(', ') : 'its reviewers';
}

/**
 * A decision made in its source (the footer of the context modal): each asks first, naming the subject,
 * and answers what happened for the toast. `how` carries the choice (a verdict, a send, flakes only).
 */
export async function decideNextUp(id: string, item: Json, press: Event | null, how: Json = {}): Promise<NextUpResult> {
  if (!pressed(press)) {
    return NOT_PRESSED;
  }
  const repo = repoOf(item);
  const n = subject(item);
  // A card's in-place confirm (resolve-in-card.md §2) is the second press itself: no dialog after it.
  const ask = (title: string, message: string, confirmLabel: string) => (how.confirmed ? Promise.resolve(true) : confirmAction({ title, message, confirmLabel }));

  if (!await requireSetup(['github'] as never, `This is done on GitHub as you, on ${ n }.`)) {
    return { ok: false, cancelled: true };
  }
  try {
    switch (id) {
    case 'merge':
      if (!await ask(`Squash and merge ${ n }?`, item.data?.pr?.title || item.title || '', 'Squash and merge')) {
        return { ok: false, cancelled: true };
      }
      await mergePr(item.number, repo);

      return { ok: true, message: `${ n } squashed and merged.` };
    case 'bot-merge': {
      if (!await ask(`Approve and merge ${ n }?`, `${ item.title } - approves, squash-merges, then deletes its branch.`, 'Approve and merge')) {
        return { ok: false, cancelled: true };
      }
      const r = await approveAndMerge(item.number, repo);
      const failed = r.steps.find((step) => !step.ok);

      return failed ? { ok: false, error: `${ failed.step }: ${ (failed as Json).note || 'failed' }` } : { ok: true, message: `${ n } approved and merged.` };
    }
    case 'rerun': {
      const flakesOnly = !!how.flakesOnly;
      const done = await devApi(`/my-work/pr/${ repo }/${ Number(item.number) }/ci/rerun`, { method: 'POST', body: JSON.stringify(flakesOnly ? { flakesOnly: true } : {}) });
      const runs = (done?.rerun || []).length;

      return runs ? { ok: true, message: `Asked GitHub to run ${ runs } run${ runs === 1 ? '' : 's' } of ${ n } again${ flakesOnly ? ' (known flakes only)' : '' }.` } : { ok: false, error: flakesOnly ? 'No failing check is a known flake.' : 'Nothing failing to rerun.' };
    }
    case 'rerequest':
      if (!await ask(`Re-request review on ${ n }?`, `This asks ${ reviewersOf(item, how.reviewers) } to review ${ n } again, on GitHub as you.`, 'Re-request review')) {
        return { ok: false, cancelled: true };
      }
      await sendReplyDrafts(item.number, repo, { rerequest: 'only' });

      return { ok: true, message: `Review asked of ${ reviewersOf(item, how.reviewers) } again on ${ n }.` };
    case 'send-replies': {
      const count = Number(how.count) || (item.data?.drafts || []).length;
      const rerequest = how.rerequest ? ` and ask ${ reviewersOf(item, how.reviewers) } to review again` : '';

      if (!await ask(`Send ${ count } repl${ count === 1 ? 'y' : 'ies' } on ${ n }?`, `They go to GitHub as one review of yours${ rerequest }. There is no unsending them.`, rerequest ? 'Send and re-request' : 'Send')) {
        return { ok: false, cancelled: true };
      }
      const done = await sendReplyDrafts(item.number, repo, how.rerequest ? { rerequest: true } : {});

      return { ok: true, message: `${ done.sent } repl${ done.sent === 1 ? 'y' : 'ies' } sent on ${ n }${ done.rerequested?.length ? `; review asked of ${ done.rerequested.join(', ') } again` : '' }.` };
    }
    case 'post-review': {
      const event = (['COMMENT', 'REQUEST_CHANGES', 'APPROVE'].includes(how.event) ? how.event : 'COMMENT') as 'COMMENT' | 'REQUEST_CHANGES' | 'APPROVE';
      const verb = { COMMENT: 'Post the comments', REQUEST_CHANGES: 'Ask for changes', APPROVE: 'Approve with the comments' }[event];

      if (!await ask(`${ verb } on ${ n }?`, 'Every finding marked good goes to GitHub as one review of yours. There is no unposting it.', verb)) {
        return { ok: false, cancelled: true };
      }
      const r = await submitReview(item.number, repo, event, '');

      return { ok: true, message: `Review posted on ${ n }: ${ r.posted } comment${ r.posted === 1 ? '' : 's' }.` };
    }
    // Resolve in the card: reviewers chosen on the card's chips, asked one by one as the picker asks them.
    case 'request-reviewers': {
      const logins: string[] = (how.logins || []).filter(Boolean);
      const names = logins.map((who) => `@${ who }`).join(', ');

      if (!logins.length) {
        return { ok: false, error: 'Choose someone to ask first.' };
      }
      if (!await ask(`Request ${ names } on ${ n }?`, `GitHub tells ${ logins.length === 1 ? 'them' : 'each of them' } at once; there is no taking it back from here.`, 'Request')) {
        return { ok: false, cancelled: true };
      }
      const { asked, refused } = await requestReviewers(repo, item.number, logins);
      const said = Object.entries(refused).map(([who, why]) => `@${ who }: ${ why }`).join('; ');

      return asked.length
        ? { ok: true, message: `Asked ${ asked.map((who) => `@${ who }`).join(', ') } to review ${ n }${ said ? `; GitHub refused ${ said }` : '' }.` }
        : { ok: false, error: said || 'GitHub asked nobody.' };
    }
    // end: resolve in the card
    case 'mark-ready': {
      if (!await ask(`Mark ${ n } ready for review?`, 'Dev ticks its checklist, takes it out of draft and moves its issue to Review, on GitHub as you.', 'Mark ready')) {
        return { ok: false, cancelled: true };
      }
      const done = await markPrReady(homeStore(), {
        repo, number: item.number, issue: Number(item.data?.pr?.issue?.number || 0), workspace: item.workspace || '',
      });

      return done.ok ? { ok: true, message: done.notice || `${ n } is ready for review.` } : { ok: false, error: done.error, credential: credentialOf(done.error) };
    }
    default:
      return { ok: false, error: `Nothing here decides "${ id }".` };
    }
  } catch (e) {
    const error = (e as Error)?.message || String(e);

    return { ok: false, error, credential: credentialOf(error) };
  }
}

// ── Resolve in the card: drafted replies marked good (or not) from the card, dev-api's draft mark only ──
/**
 * Mark drafted replies good (`approved`) or take the mark off (`pending`, the outcome's Undo): each a
 * dev-api write that posts nothing to GitHub. On a press only, like every runner here.
 */
export async function markDraftsNextUp(item: Json, ids: number[], status: 'approved' | 'pending', press: Event | null): Promise<NextUpResult> {
  if (!pressed(press)) {
    return NOT_PRESSED;
  }
  const marked: number[] = [];

  try {
    for (const id of ids) {
      await markReplyDraft(item.number, id, status, repoOf(item));
      marked.push(id);
    }
    const count = `${ marked.length } repl${ marked.length === 1 ? 'y' : 'ies' }`;

    return { ok: true, message: status === 'approved' ? `${ count } marked good on ${ subject(item) }.` : `${ count } unmarked on ${ subject(item) }.` };
  } catch (e) {
    return { ok: false, error: `${ marked.length ? `${ marked.length } marked, then: ` : '' }${ (e as Error)?.message || String(e) }` };
  }
}
// ── end: drafts marked from the card ──

/** Snooze until a time, or Done: Focus's own marks, so the deck and Next up stay in step. */
export async function markNextUp(item: Json, mark: { snoozeUntil?: string; done?: boolean }, press: Event | null): Promise<NextUpResult> {
  if (!pressed(press)) {
    return NOT_PRESSED;
  }
  try {
    if (mark.done) {
      await patchPrefs([{ op: 'set', path: `focus.done.${ item.key }`, value: new Date().toISOString() }]);

      return { ok: true, message: `${ item.title } is off your list until it changes.` };
    }
    await patchPrefs([{ op: 'set', path: `focus.snoozed.${ item.key }`, value: mark.snoozeUntil }]);

    return { ok: true, message: `${ item.title } is snoozed.` };
  } catch (e) {
    return { ok: false, error: (e as Error)?.message || String(e) };
  }
}

/** Undo Done: the done mark taken away, on a press. */
export async function undoDoneNextUp(item: Json, press: Event | null): Promise<NextUpResult> {
  if (!pressed(press)) {
    return NOT_PRESSED;
  }
  await patchPrefs([{ op: 'delete', path: `focus.done.${ item.key }` }]).catch(() => {});

  return { ok: true };
}

/** Unsnooze: the snooze mark taken away. */
export async function unsnoozeNextUp(item: Json, press: Event | null): Promise<NextUpResult> {
  if (!pressed(press)) {
    return NOT_PRESSED;
  }
  await patchPrefs([{ op: 'delete', path: `focus.snoozed.${ item.key }` }]).catch(() => {});

  return { ok: true };
}

// ── A stuck agent's fix (decision-sources.md §2.3), for the card and the sheet alike ──

/**
 * A stuck agent's fix, its id from next-up-views.mjs stuckFix:
 * - `sign-in` opens the setup prompt's agent step, the sign-in the setup page offers;
 * - `restart` starts the conversation's pane again, once a confirmation naming the agent is answered yes;
 * - `terminal` opens its terminal: the drawer's opens here, and a workspace's is its page's conversation
 *   window, a navigation, answered as `navigate` for the caller to take after it has closed what it drew.
 */
export async function fixStuckNextUp(id: string, item: Json, press: Event | null): Promise<NextUpResult> {
  if (!pressed(press)) {
    return NOT_PRESSED;
  }
  const conversation = String(item.conversation || '');
  const where = item.workspace || 'the drawer';

  try {
    switch (id) {
    case 'sign-in': {
      const done = await openSetupPrompt('agent', `The agent in ${ where } stopped at a sign-in. Sign the coding agent in, then restart it.`);

      return done ? { ok: true, message: 'Signed in. Restart the agent to carry on.' } : { ok: false, cancelled: true };
    }
    case 'restart':
      if (!conversation) {
        return { ok: false, error: 'There is no conversation here to restart.' };
      }
      if (!await confirmAction({
        title: `Restart the agent in ${ where }?`, message: `"${ String(item.title || '').replace(/^#\d+\s+/, '') }" starts again in ${ where }, from its conversation.`, confirmLabel: 'Restart the agent',
      })) {
        return { ok: false, cancelled: true };
      }
      await startConversationPane(conversation);

      return { ok: true, message: `Restarted the agent in ${ where }.`, conversation };
    case 'terminal': {
      if (item.workspace) {
        return { ok: true, navigate: workspaceRoute(item.workspace, { open: 'conversation', focus: conversation }) };
      }
      const { openAgentPanel } = await import('../overlay');

      await openAgentPanel(conversation);
      focusConversation(conversation);

      return { ok: true };
    }
    default:
      return { ok: false, error: `Nothing here fixes "${ id }".` };
    }
  } catch (e) {
    return { ok: false, error: (e as Error)?.message || String(e) };
  }
}
// ── end of a stuck agent's fix ──
