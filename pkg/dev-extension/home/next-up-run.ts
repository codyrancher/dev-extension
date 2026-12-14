// What Next up's cards do when pressed (the PM's spec, 2026-11-27; nextup-workspace-modal.md §2): start the work,
// and Snooze or Done. Every runner takes the event that pressed it and does nothing without one
// (next-up-press.mjs), so no timer, watcher or data update can start or mark. Starts ask the setup gate first.
// None of them navigates: a start answers the conversation it began, for the workspace modal to open on. Every
// decision on a PR (merge, mark ready, send, request) is made in the workspace, by its own control.
import { ACTIONS, needsOf } from '../row-actions.mjs';
import { pressed, NOT_PRESSED } from './next-up-press.mjs';
import { requireSetup } from '../setup-status';
import { requireAuthor } from '../connect';
import {
  startPrReview, startIssueFix, startIssueDocs, startAlertFix, startDependabotReview, startCiTriage, startJiraTriage, startDiscussion, ownPrRequest,
  ensureWorkspace, alertWorkspaceName,
} from '../reviews';
import { jiraWorkspaceName } from '../jira-steps.mjs';
import { patchPrefs } from '../prefs';
import { actionForBug, TRIAGE_ACTIONS } from '../jira';
import { ANSWER_FEEDBACK_TEMPLATE } from '../review-prompt.mjs';
import { docsWorkPressPrompt } from '../docs-work.mjs';
import { homeStore, homeRepo, noteWorkspace } from './home-data';
import { credentialOf, editedPrompt } from './run-action';
import { editedTemplate } from '../action-registry.mjs';
import { actionsDoc } from '../actions-store';
import { skillsGateCheck } from '../skills-gate';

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
}

const subject = (item: Json) => (item.number ? `#${ item.number }` : (item.data?.bug?.key || item.title || 'it'));
const repoOf = (item: Json) => item.repo || homeRepo();
const fill = (template: string, values: Record<string, string | number>) => template.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => String(values[k] ?? ''));

/** What a start says at the gate, in the person's words. */
function whyOf(id: string, item: Json): string {
  const n = subject(item);

  return {
    review:              `To review ${ n }, Workbench makes a workspace and starts your coding agent on it.`,
    'review-again':      `To review the new commits on ${ n }, Workbench starts your coding agent in its workspace.`,
    fix:                 `To fix ${ n }, Workbench makes a workspace and starts your coding agent on it.`,
    doc:                 `To write the docs for ${ n }, Workbench makes a workspace on ${ item.data?.docsRepo || 'its docs repository' } and starts your coding agent on it.`,
    'fix-ci':            `To fix the checks on ${ n }, Workbench makes a workspace and starts your coding agent on it.`,
    'address-feedback':  `To address the feedback on ${ n }, Workbench starts your coding agent in its workspace.`,
    'create-pr':         'To put the work up for review, Workbench starts your coding agent in its workspace.',
    'resolve-conflicts': `To resolve the conflicts on ${ n }, Workbench starts your coding agent in its workspace.`,
    describe:            `To describe ${ n }, Workbench starts your coding agent in its workspace.`,
    'alert-fix':         'To fix this advisory, Workbench makes a workspace and starts your coding agent on it.',
    'bot-review':        `To review the Dependabot bump ${ n }, Workbench starts your coding agent on it.`,
    'jira-triage':       `To triage ${ n }, Workbench reads it from Jira and starts your coding agent on it.`,
  }[id] || 'Workbench needs this before it can start the work.';
}

/** The workspace a card's start runs in: the row's, or one made for it (the same name its own kind of work takes). */
async function workspaceFor(item: Json): Promise<string> {
  if (item.workspace) {
    return item.workspace;
  }
  const store = homeStore();
  const repo = repoOf(item);
  const subj = String(item.subject || '');

  if (subj.startsWith('issue:') || item.origin === 'issue') {
    const title = item.data?.issue?.title || item.title || '';
    const name = await ensureWorkspace(store, `issue-${ item.number }`, title, repo, true, { issue: item.number });

    noteWorkspace({
      name, repo, identity: { kind: 'fix', issue: item.number }, createdAt: new Date().toISOString(), state: 'creating', title,
    });

    return name;
  }
  if (subj.startsWith('bug:') || item.origin === 'bug' || item.data?.bug?.key) {
    const key = String(item.data?.bug?.key || subj.slice('bug:'.length) || '').toUpperCase();
    const title = item.data?.bug?.summary || item.title || key;
    const name = await ensureWorkspace(store, jiraWorkspaceName(key), title, repo, true, { bug: key });

    noteWorkspace({
      name, repo, identity: { kind: 'other', bug: key }, createdAt: new Date().toISOString(), state: 'creating', title,
    });

    return name;
  }
  if (subj.startsWith('alert:') || item.origin === 'alert' || item.data?.group) {
    const group = item.data?.group || { slug: subj.slice('alert:'.length), title: item.title || '' };
    const title = group.title || item.title || '';
    const name = await ensureWorkspace(store, alertWorkspaceName(group), title, repo, true);

    noteWorkspace({
      name, repo, identity: { kind: 'other' }, createdAt: new Date().toISOString(), state: 'creating', title,
    });

    return name;
  }
  // The person's own pull request (a card that is not a review): their work on it goes where it lives, its fix
  // workspace or a developer workspace on its branch (own-pr-workspace.mjs), not a review of it.
  const own = String(item.task || '').startsWith('review-') ? null : await ownPrRequest({ number: item.number }, repo);
  const title = item.data?.pr?.title || item.title || '';
  const name = own
    ? await ensureWorkspace(store, own.name, title, repo, true, own.context, { ...(own.role ? { role: own.role } : {}), branch: own.branch, branchRepo: own.branchRepo })
    : await ensureWorkspace(store, `pr-${ item.number }`, title, repo, true, { pr: item.number });
  const identity = own ? (own.context?.issue ? { kind: 'fix', issue: own.context.issue } : { kind: 'other' }) : { kind: 'review', pr: item.number };

  noteWorkspace({
    name, repo, identity, createdAt: new Date().toISOString(), state: 'creating', title: item.title || '',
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
export async function startNextUp(id: string, item: Json, press: Event | null, vars: Record<string, string> = {}): Promise<NextUpResult> {
  if (!pressed(press)) {
    return NOT_PRESSED;
  }
  // Start doc writes in the docs repository its card carries (docs-work.mjs); a project with none never offers it.
  const docsRepo = String(item.data?.docsRepo || '');

  if (id === 'doc' && !docsRepo) {
    return { ok: false, error: `Workbench does not know where ${ repoOf(item) }'s docs are written, so nothing was started.` };
  }
  if ((ACTIONS as Record<string, { starts?: boolean }>)[id]?.starts && !(await requireSetup(needsOf(id) as never, whyOf(id, item)))) {
    return { ok: false, cancelled: true };
  }
  const store = homeStore();
  const repo = repoOf(item);
  // The skills the press runs must be there before anything is made (onboarding P4, design 7.3: S1 to S5).
  const noSkills = await skillsGateCheck(id, repo).catch(() => '');

  if (noSkills) {
    return { ok: false, error: noSkills };
  }

  // The first fix confirms who commits and where it is pushed, once, before the workspace is made (P3, 3.3). The docs
  // are committed and pushed to the docs repository, so that is the fork it makes sure of.
  if (['fix', 'fix-ci', 'alert-fix', 'doc'].includes(id) && !(await requireAuthor(id === 'doc' ? docsRepo : repo))) {
    return { ok: false, cancelled: true };
  }
  const pr = { number: item.number, title: item.data?.pr?.title || item.title || '', issue: item.data?.pr?.issue || null };

  try {
    let started: Json;

    switch (id) {
    // Each with the person's words for it where they edited it (Edit actions), else what shipped.
    case 'review':
      started = await startPrReview(store, pr, repo, item.task === 'review-unstarted' ? item.workspace : '', editedPrompt('full-review', vars));
      break;
    case 'review-again':
      return await startSkill(item, 'Review the new commits', docsWorkPressPrompt('review-new-commits', { repo, pr: item.number }) || editedPrompt('review-new-commits', vars) || `Use the my-pr-review-new-commits skill on ${ repo } PR ${ item.number }.`);
    case 'fix':
      started = await startIssueFix(store, { number: item.number, title: item.data?.issue?.title || item.title || '' }, repo, editedPrompt('fix-issue', vars));
      break;
    case 'doc':
      started = await startIssueDocs(store, { number: item.number, title: item.data?.issue?.title || item.title || '' }, repo, docsRepo, editedPrompt('doc-issue', vars));
      break;
    case 'fix-ci':
      started = await startCiTriage(store, pr, repo, item.workspace || '', editedTemplate('fix-ci', actionsDoc()), vars);
      break;
    case 'address-feedback':
      // The rail's feedback stage's own skill (workspace-rail.ts): fix what has merit, answer what does not, push. A docs
      // repository's pull request is answered by the docs review skill (docs-work.mjs).
      return await startSkill(item, 'Address feedback', docsWorkPressPrompt('address-feedback', { repo, pr: item.number }) || editedPrompt('address-feedback', vars) || fill(ANSWER_FEEDBACK_TEMPLATE, { repo, pr: item.number }));
    case 'create-pr':
      return await startSkill(item, 'Create the PR', docsWorkPressPrompt('create-pr', { repo, workspace: { name: item.workspace, repo } }) || editedPrompt('create-pr', vars) || 'Use the my-pr-create skill.');
    case 'resolve-conflicts':
      return await startSkill(item, 'Resolve conflicts', editedPrompt('resolve-conflicts', vars) || `Rebase ${ repo } PR ${ item.number }'s branch onto its base branch, resolve the conflicts, re-verify, and push. Say what you changed.`);
    case 'describe':
      return await startSkill(item, 'Describe it', editedPrompt('describe', vars) || `Use the my-pr-fill-template skill to write the description of ${ repo } PR ${ item.number }, and update it on GitHub once I have read it.`);
    case 'alert-fix':
      started = await startAlertFix(store, item.data?.group, repo, editedPrompt('alert-fix', vars));
      break;
    case 'bot-review':
      started = await startDependabotReview(store, { number: item.number }, repo, editedPrompt('bot-review', vars));
      break;
    case 'jira-triage': {
      const action = actionForBug(item.data?.bug, item.data?.cat);

      started = await startJiraTriage(store, item.data?.bug, action, undefined, editedPrompt(`jira-${ action }`, vars));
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

/**
 * A prompt or a script of the person's (Edit actions) on a card, or a shipped one Next up does not start itself: a
 * conversation of its own in the card's workspace (made for a pull request with none), behind the setup gate.
 */
export async function startNextUpPrompt(item: Json, sent: { title: string; text: string }, press: Event | null): Promise<NextUpResult> {
  if (!pressed(press)) {
    return NOT_PRESSED;
  }
  if (!(await requireSetup(['github', 'agent'], `${ sent.title } starts your coding agent in the workspace for it.`))) {
    return { ok: false, cancelled: true };
  }
  if (!item.workspace && !item.number && !item.data?.bug?.key && !item.data?.group && !/^(bug|alert):/.test(String(item.subject || ''))) {
    return { ok: false, error: `${ sent.title } needs a workspace, and this card has none.` };
  }
  try {
    return await startSkill(item, sent.title, sent.text);
  } catch (e) {
    const error = (e as Error)?.message || String(e);

    return { ok: false, error, credential: credentialOf(error) };
  }
}

/** Snooze until a time, or Done: kept in the person's preferences, so every tab agrees. */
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

/**
 * Snooze with a reason (snooze-reasons.mjs, 2026-12-02): a card snoozed for one, snoozed again or cleared, and the Edit
 * reasons modal's renames and deletions - each one save of the operations snooze-reasons.mjs builds, on a press.
 */
export async function saveSnoozeReasons(ops: Json[], press: Event | null): Promise<NextUpResult> {
  if (!pressed(press)) {
    return NOT_PRESSED;
  }
  if (!ops.length) {
    return { ok: true };
  }
  try {
    await patchPrefs(ops as Json);

    return { ok: true };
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

