// What a row's button does, for every widget on My Work. One place, so every action that starts work
// asks the setup gate first, every merge asks before it is sent, and every failure comes back to the
// row that pressed it rather than to a banner at the top of the page.
import { ACTIONS, needsOf, subjectOf } from '../row-actions.mjs';
import { requireSetup } from '../setup-status';
import { requireAuthor } from '../connect';
import { skillsGateCheck } from '../skills-gate';
import {
  startPrReview, startIssueFix, startAlertFix, startDependabotReview, startCiTriage, startJiraTriage,
  mergePr, approveAndMerge, rerunFailedJobs, ensureWorkspace, closeDependabotReview, startDiscussion, alertWorkspaceName,
} from '../reviews';
import { editedTemplate, fillTemplate } from '../action-registry.mjs';
import { actionsDoc } from '../actions-store';
import { jiraWorkspaceName } from '../jira-steps.mjs';
import { markPrReady } from '../mark-ready';
import { patchPrefs } from '../prefs';
import { actionForBug, TRIAGE_ACTIONS } from '../jira';
import {
  homeStore, homeRepo, announce, confirmAction, noteWorkspace, prWork,
} from './home-data';
import { DEV_PRODUCT, BLANK_CLUSTER, WORKSPACE_ROUTE } from '../config/constants';
import { linkQuery } from '../workspace-link.mjs';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface ActionContext {
  /** The router, for the actions that go somewhere in Dev. */
  router: Json;
  /** The row's workspace, when it has one. */
  workspace?: string;
  /** A Jira row's queue, which decides its triage step. */
  cat?: Json;
  /** A Next up item's advisory group, for a fix of it. */
  group?: Json;
  /** A Next up item's rule. */
  rule?: string;
  /** The dialog on the workspace page the action lands in (workspace-link.mjs), when it has one. */
  view?: { open: string; focus?: string };
  /** Where a link action goes, when it is not the row's own URL. */
  href?: string;
  /** The placeholders' values for this row (action-registry.mjs): what the person's words for an action are filled with. */
  vars?: Record<string, string>;
}

/** The person's words for a shipped prompt (Edit actions), filled with the row's values; '' when they kept what shipped. */
export function editedPrompt(id: string, vars?: Record<string, string>): string {
  // Without the row's values the press's own module fills the edit from what it knows (reviews.ts storedPrompt).
  const template = vars ? editedTemplate(id, actionsDoc()) : '';

  return template ? fillTemplate(template, vars) : '';
}

export interface ActionResult {
  ok: boolean;
  /** The person put it off at the setup gate, or said no to the question: nothing happened. */
  cancelled?: boolean;
  error?: string;
  /** The error is about a credential, so the row offers to fix that in place. */
  credential?: 'github' | 'jira' | '';
}

/** The route of a workspace's page, opening `view` over it when one is given (workspace-link.mjs). */
export function workspaceRoute(name: string, view?: { open: string; focus?: string }) {
  const query = linkQuery(view);

  return {
    name: WORKSPACE_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER, workspace: name }, ...(query.open ? { query } : {}),
  };
}

/** Whether an error is about a token rather than about the work: what decides the row's fix button. */
export function credentialOf(message: string, service: 'github' | 'jira' = 'github'): 'github' | 'jira' | '' {
  return /\b401\b|\b403\b|token|unauthori[sz]ed|bad credentials|credential|scope|not configured/i.test(message) ? service : '';
}

function open(url: string) {
  if (url) {
    window.open(url, '_blank', 'noopener');
  }
}

/** The actions whose agent commits and pushes: the first of them confirms the author and the fork. */
const COMMITS = ['fix', 'fix-ci', 'alert-fix'];

/** Why the gate is asked, in the person's words, for each action that starts work. */
function whyOf(id: string, row: Json): string {
  const n = row?.number ? ` #${ row.number }` : (row?.key ? ` ${ row.key }` : '');

  return {
    review:            `To review${ n }, Workbench makes a workspace and starts your coding agent on it.`,
    fix:               `To fix${ n }, Workbench makes a workspace and starts your coding agent on it.`,
    'fix-ci':          `To fix the checks on${ n }, Workbench makes a workspace and starts your coding agent on it.`,
    'alert-fix':       'To fix this advisory, Workbench makes a workspace and starts your coding agent on it.',
    'bot-review':      `To review the Dependabot bump${ n }, Workbench starts your coding agent on it.`,
    'jira-triage':     `To triage${ n }, Workbench reads it from Jira and starts your coding agent on it.`,
    'start-workspace': `To make a workspace for${ n }, Workbench clones the repository with your GitHub token.`,
  }[id] || 'Workbench needs this before it can start the work.';
}

/**
 * Run action `id` on `row` (a pull request, issue, advisory, bot PR, Jira bug or Next up item).
 * Never throws: what went wrong is in the answer, for the row to show beside itself.
 */
export async function runAction(kind: string, id: string, row: Json, ctx: ActionContext): Promise<ActionResult> {
  const store = homeStore();
  const repo = row?.repo || homeRepo();

  if ((ACTIONS as Record<string, { starts?: boolean }>)[id]?.starts && !(await requireSetup(needsOf(id) as never, whyOf(id, row)))) {
    return { ok: false, cancelled: true };
  }
  // The skills the press runs must be there before anything is made (onboarding P4, design 7.3: S1 to S5).
  const noSkills = await skillsGateCheck(id, repo).catch(() => '');

  if (noSkills) {
    return { ok: false, error: noSkills };
  }
  // The first fix confirms who commits and where it is pushed, once, before the workspace is made (P3, 3.3).
  if (COMMITS.includes(id) && !(await requireAuthor(repo))) {
    return { ok: false, cancelled: true };
  }

  try {
    switch (id) {
    case 'open-workspace':
    case 'open-review':
    case 'go-findings':
    case 'alert-workspace':
    case 'open-checks':
      if (ctx.workspace) {
        ctx.router.push(workspaceRoute(ctx.workspace, ctx.view));
      }

      return { ok: true };
    case 'open-github':
    case 'open-advisory':
    case 'open-jira':
    case 'url':
      open(ctx.href || row?.url || '');

      return { ok: true };
    case 'copy-link':
      await navigator.clipboard.writeText(row?.url || '');
      announce('Link copied.');

      return { ok: true };
    }

    if (kind === 'next') {
      return await runNextUp(id, row, ctx, store);
    }

    switch (id) {
    case 'review': {
      const started = await startPrReview(store, row, repo, '', editedPrompt('full-review', ctx.vars));

      announce(`Reviewing #${ row.number } in ${ started.workspace }.`, started.workspace);
      break;
    }
    case 'fix': {
      const started = await startIssueFix(store, row, repo, editedPrompt('fix-issue', ctx.vars));

      if (started.board && row.projectStatus !== undefined) {
        row.projectStatus = started.board;
      }
      announce(`Fixing #${ row.number } in ${ started.workspace }.${ started.boardError ? ` Its board status could not be set to Working: ${ started.boardError }` : '' }`, started.workspace);
      break;
    }
    case 'start-workspace': {
      const { base, context } = kind === 'issue' ? { base: `issue-${ row.number }`, context: { issue: row.number } } : prWork(row);
      const name = ctx.workspace || await ensureWorkspace(store, base, row.title || '', repo, true, context);

      noteWorkspace({
        name, repo, identity: { kind: context.issue ? 'fix' : 'review', ...context }, createdAt: new Date().toISOString(), state: 'creating', title: row.title || '',
      });
      announce(`Workspace ${ name } is ready, with no agent started.`, name);
      break;
    }
    case 'rerun':
      await rerunFailedJobs(row);
      announce(`Asked GitHub to re-run #${ row.number }'s failed checks.`);
      break;
    case 'fix-ci': {
      const started = await startCiTriage(store, row, repo, '', editedTemplate('fix-ci', actionsDoc()), ctx.vars || {});

      announce(`Triaging checks on #${ row.number } in ${ started.workspace }.`, started.workspace);
      break;
    }
    case 'merge':
      if (!await confirmAction({ title: `Squash and merge #${ row.number }?`, message: row.title || '', confirmLabel: 'Squash and merge' })) {
        return { ok: false, cancelled: true };
      }
      await mergePr(row.number, repo);
      announce(`#${ row.number } merged.`);
      break;
    case 'mark-ready': {
      // The rail's three steps (mark-ready.ts): the checklist, out of draft, and the issue's board.
      const done = await markPrReady(store, {
        repo, number: row.number, issue: Number(row.issue?.number || 0), workspace: ctx.workspace || '',
      });

      if (!done.ok) {
        return { ok: false, error: done.error, credential: credentialOf(done.error) };
      }
      announce(done.notice);
      break;
    }
    case 'unfollow':
      await patchPrefs([{ op: 'remove', path: 'trackedIssues', value: row.key }]);
      break;
    case 'alert-fix': {
      const started = await startAlertFix(store, row, repo, editedPrompt('alert-fix', ctx.vars));

      announce(`Fixing ${ row.slug || 'the advisory' } in ${ started.workspace }.`, started.workspace);
      break;
    }
    case 'bot-review': {
      const started = await startDependabotReview(store, row, repo, editedPrompt('bot-review', ctx.vars));

      announce(`Reviewing Dependabot's #${ row.number } in ${ started.workspace }.`, started.workspace);
      break;
    }
    case 'bot-merge': {
      if (!await confirmAction({ title: `Approve and merge #${ row.number }?`, message: `${ row.title } - approves, squash-merges, then deletes ${ row.branch }.`, confirmLabel: 'Approve and merge' })) {
        return { ok: false, cancelled: true };
      }
      const r = await approveAndMerge(row.number, repo);
      const failed = r.steps.find((step) => !step.ok);

      if (failed) {
        return { ok: false, error: `${ failed.step }: ${ (failed as Json).note || 'failed' }` };
      }
      announce(`#${ row.number } approved and merged.`);
      break;
    }
    case 'bot-forget':
      await closeDependabotReview(row.number);
      break;
    case 'jira-triage': {
      const action = actionForBug(row, ctx.cat);
      const started = await startJiraTriage(store, row, action, undefined, editedPrompt(`jira-${ action }`, ctx.vars));

      announce(`${ TRIAGE_ACTIONS[action]?.label || 'Triage' } ${ row.key } in ${ started.workspace }.`, started.workspace);
      break;
    }
    default:
      return { ok: false, error: `Nothing here runs "${ id }".` };
    }

    return { ok: true };
  } catch (e) {
    const error = (e as Error)?.message || String(e);

    return { ok: false, error, credential: credentialOf(error, kind === 'jira' ? 'jira' : 'github') };
  }
}

/** Next up's verbs, on a queue item rather than a list row. Snooze and Done are kept in the preferences. */
async function runNextUp(id: string, item: Json, ctx: ActionContext, store: Json): Promise<ActionResult> {
  const subject = subjectOf(item);
  const repo = subject.repo || homeRepo();

  switch (id) {
  case 'review': {
    const started = await startPrReview(store, { number: subject.pr, title: item.title }, repo, '', editedPrompt('full-review', ctx.vars));

    announce(`Reviewing ${ item.what } in ${ started.workspace }.`, started.workspace);
    break;
  }
  case 'fix': {
    if (subject.alert && ctx.group) {
      const started = await startAlertFix(store, ctx.group, repo);

      announce(`Fixing ${ subject.alert } in ${ started.workspace }.`, started.workspace);
      break;
    }
    const started = await startIssueFix(store, { number: subject.issue, title: item.title }, repo, editedPrompt('fix-issue', ctx.vars));

    announce(`Fixing ${ item.what } in ${ started.workspace }.`, started.workspace);
    break;
  }
  case 'fix-ci': {
    const started = await startCiTriage(store, { number: subject.pr, title: item.title }, repo, '', editedTemplate('fix-ci', actionsDoc()), ctx.vars || {});

    announce(`Triaging checks on ${ item.what } in ${ started.workspace }.`, started.workspace);
    break;
  }
  case 'merge': {
    if (!await confirmAction({ title: `Squash and merge ${ item.what }?`, message: item.title || '', confirmLabel: 'Squash and merge' })) {
      return { ok: false, cancelled: true };
    }
    if (String(item.key || '').startsWith('bot:')) {
      const r = await approveAndMerge(subject.pr, repo);
      const failed = r.steps.find((step) => !step.ok);

      if (failed) {
        return { ok: false, error: `${ failed.step }: ${ (failed as Json).note || 'failed' }` };
      }
    } else {
      await mergePr(subject.pr, repo);
    }
    announce(`${ item.what } merged.`);
    break;
  }
  case 'snooze':
    await patchPrefs([{ op: 'set', path: `focus.snoozed.${ item.key }`, value: new Date(Date.now() + 24 * 3600 * 1000).toISOString() }]);
    announce(`${ item.what } comes back tomorrow.`);
    break;
  case 'done':
    await patchPrefs([{ op: 'set', path: `focus.done.${ item.key }`, value: new Date().toISOString() }]);
    announce(`${ item.what } is off your list.`);
    break;
  default:
    return { ok: false, error: `Nothing here runs "${ id }".` };
  }

  return { ok: true };
}

/** The workspace a row's prompt runs in: its own, or the one its kind of work is made in. */
async function workspaceForRow(kind: string, row: Json, ctx: ActionContext, repo: string): Promise<string> {
  if (ctx.workspace) {
    return ctx.workspace;
  }
  const store = homeStore();

  if (kind === 'issue') {
    return ensureWorkspace(store, `issue-${ row.number }`, row.title || '', repo, true, { issue: row.number });
  }
  if (kind === 'jira') {
    return ensureWorkspace(store, jiraWorkspaceName(String(row.key || '')), row.summary || row.key || '', repo, true, { bug: String(row.key || '').toUpperCase() });
  }
  if (kind === 'advisory') {
    return ensureWorkspace(store, alertWorkspaceName(row), row.title || '', repo, true);
  }
  const { base, context } = prWork(row);

  return ensureWorkspace(store, base, row.title || '', repo, true, context);
}

/**
 * A prompt or a script of the person's (Edit actions), or a shipped one this row does not press itself: a conversation
 * of its own in the row's workspace (made for it when there is none), started with the words. Behind the setup gate,
 * as every start is; never throws.
 */
export async function runPromptAction(kind: string, row: Json, ctx: ActionContext, sent: { title: string; text: string }): Promise<ActionResult> {
  const repo = row?.repo || homeRepo();

  if (!(await requireSetup(['github', 'agent'], `${ sent.title } starts your coding agent in the workspace for it.`))) {
    return { ok: false, cancelled: true };
  }
  try {
    const workspace = await workspaceForRow(kind, row, ctx, repo);

    await startDiscussion(workspace, sent.title, '', { label: 'my-work-action' }, sent.text);
    announce(`${ sent.title }: started in ${ workspace }.`, workspace);

    return { ok: true };
  } catch (e) {
    const error = (e as Error)?.message || String(e);

    return { ok: false, error, credential: credentialOf(error, kind === 'jira' ? 'jira' : 'github') };
  }
}
