// What a row's button does, for every widget on My Work. One place, so every action that starts work
// asks the setup gate first, every merge asks before it is sent, and every failure comes back to the
// row that pressed it rather than to a banner at the top of the page.
import { ACTIONS, needsOf } from '../row-actions.mjs';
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
import { roomToolNotice } from '../room-words.mjs';
import { mergeQuestion, mergeNotice } from '../merge-ways.mjs';
import type { RoomLine } from '../room';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface ActionContext {
  /** The router, for the actions that go somewhere in Dev. */
  router: Json;
  /** The row's workspace, when it has one. */
  workspace?: string;
  /** A Jira row's queue, which decides its triage step. */
  cat?: Json;
  /** The dialog on the workspace page the action lands in (workspace-link.mjs), when it has one. */
  view?: { open: string; focus?: string };
  /** How many replies the person drafted on the pull request and has not sent: a merge says that it leaves them. */
  replies?: number;
  /** Told when the question is answered yes and the write is on its way, for a button that says so. */
  onSend?: () => void;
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
  /** What it started waits in line and starts by itself (room.ts): the row says its place, and nothing opens. */
  line?: RoomLine | null;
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

/** What a press that threw comes to. The Rancher picker closed without a choice is the person's no: nothing went wrong. */
export function startFailure(e: unknown, service: 'github' | 'jira' = 'github'): ActionResult {
  if ((e as Error)?.name === 'RancherPickCancelled') {
    return { ok: false, cancelled: true };
  }
  const error = (e as Error)?.message || String(e);

  return { ok: false, error, credential: credentialOf(error, service) };
}

function open(url: string) {
  if (url) {
    window.open(url, '_blank', 'noopener');
  }
}

/**
 * What a start came to, for its row: `words` and the workspace it is in, or, in line, its place and no workspace to open.
 * `tail` is what else has to be said either way.
 */
function startedAs(started: { workspace: string; line?: RoomLine | null }, words: string, tail = ''): ActionResult {
  const line = started.line || null;

  announce(line ? `${ roomToolNotice(line.what, line) }${ tail }` : `${ words } in ${ started.workspace }.${ tail }`, line ? '' : started.workspace);

  return { ok: true, ...(line ? { line } : {}) };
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
 * Run action `id` on `row` (a pull request, issue, advisory, bot PR or Jira bug).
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
    case 'merge-github':
    case 'open-advisory':
    case 'open-jira':
      open(ctx.href || row?.url || '');

      return { ok: true };
    case 'copy-link':
      await navigator.clipboard.writeText(row?.url || '');
      announce('Link copied.');

      return { ok: true };
    }

    switch (id) {
    case 'review': {
      return startedAs(await startPrReview(store, row, repo, '', editedPrompt('full-review', ctx.vars)), `Reviewing #${ row.number }`);
    }
    case 'fix': {
      const started = await startIssueFix(store, row, repo, editedPrompt('fix-issue', ctx.vars));

      if (started.board && row.projectStatus !== undefined) {
        row.projectStatus = started.board;
      }

      return startedAs(started, `Fixing #${ row.number }`, started.boardError ? ` Its board status could not be set to Working: ${ started.boardError }` : '');
    }
    case 'start-workspace': {
      const { base, context } = kind === 'issue' ? { base: `issue-${ row.number }`, context: { issue: row.number } } : prWork(row);
      const asked: { line?: RoomLine | null } = {};
      const name = ctx.workspace || await ensureWorkspace(store, base, row.title || '', repo, true, context, {}, (answer) => {
        asked.line = answer.line;
      });

      noteWorkspace({
        name, repo, identity: { kind: context.issue ? 'fix' : 'review', ...context }, createdAt: new Date().toISOString(), state: asked.line ? 'in-line' : 'creating', title: row.title || '',
      });
      if (asked.line) {
        return startedAs({ workspace: name, line: asked.line }, '');
      }
      announce(`Workspace ${ name } is ready, with no agent started.`, name);
      break;
    }
    case 'rerun':
      await rerunFailedJobs(row);
      announce(`Asked GitHub to re-run #${ row.number }'s failed checks.`);
      break;
    case 'fix-ci': {
      return startedAs(await startCiTriage(store, row, repo, '', editedTemplate('fix-ci', actionsDoc()), ctx.vars || {}), `Triaging checks on #${ row.number }`);
    }
    case 'merge':
    case 'merge-commit':
      if (!await confirmAction(mergeQuestion(id, { number: row.number, title: row.title || '', replies: ctx.replies || 0 }))) {
        return { ok: false, cancelled: true };
      }
      ctx.onSend?.();
      await mergePr(row.number, repo, id);
      announce(mergeNotice(id, { number: row.number, workspace: !!ctx.workspace }));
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
      return startedAs(await startAlertFix(store, row, repo, editedPrompt('alert-fix', ctx.vars)), `Fixing ${ row.slug || 'the advisory' }`);
    }
    case 'bot-review': {
      return startedAs(await startDependabotReview(store, row, repo, editedPrompt('bot-review', ctx.vars)), `Reviewing Dependabot's #${ row.number }`);
    }
    case 'bot-merge':
    case 'bot-merge-commit': {
      if (!await confirmAction(mergeQuestion(id, { number: row.number, title: row.title || '' }))) {
        return { ok: false, cancelled: true };
      }
      ctx.onSend?.();
      const { steps } = await approveAndMerge(row.number, repo, id);

      announce(mergeNotice(id, { number: row.number, branchKept: steps.some((step) => step.step === 'delete-branch' && !step.ok) }));
      break;
    }
    case 'bot-forget':
      await closeDependabotReview(row.number);
      break;
    case 'jira-triage': {
      const action = actionForBug(row, ctx.cat);

      return startedAs(await startJiraTriage(store, row, action, undefined, editedPrompt(`jira-${ action }`, ctx.vars)), `${ TRIAGE_ACTIONS[action]?.label || 'Triage' } ${ row.key }`);
    }
    default:
      return { ok: false, error: `Nothing here runs "${ id }".` };
    }

    return { ok: true };
  } catch (e) {
    return startFailure(e, kind === 'jira' ? 'jira' : 'github');
  }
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
    const asked: { line?: RoomLine | null } = {};

    await startDiscussion(workspace, sent.title, '', { label: 'my-work-action' }, sent.text, (answer) => {
      asked.line = answer.line;
    });

    return startedAs({ workspace, line: asked.line }, `${ sent.title }: started`);
  } catch (e) {
    return startFailure(e, kind === 'jira' ? 'jira' : 'github');
  }
}
