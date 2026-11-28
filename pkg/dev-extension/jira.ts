// Jira (the server the cluster's `jiraBase` setting names): the SURE project's inbound customer bugs for a
// team, and the states the team's triage process moves them through.
//
// Lifted from the harness (claude-harness/api-service/src/jira.ts), which is where this was
// written and proven. What changed in the move is where the token lives and who holds it: the
// harness read it from `/data/config` in a container that was one person's, and here it is
// `JIRA_TOKEN` in the same per-person secret store the GitHub token lives in, read since step B2 of
// the data-model refactor by external-services-api, which makes every Jira call for dev-api.
//
// The calls go through dev-api rather than straight from the page, and have to: Jira Server
// sends no CORS headers, so a browser fetch fails before it leaves. The harness made the same
// choice for the same reason, and put it better - "the token never leaves this container".
import { devApi } from './reviews';
import { watch } from './events';
import { JIRA_QUEUE_CATEGORIES, jiraQueueRead } from './jira-queue.mjs';
import { devSettings } from './dev-settings.mjs';

export {
  TRIAGE_ACTIONS, actionForStatus, actionForBug, jiraWorkspaceName, jiraStageOf, roleForStep
} from './jira-steps.mjs';

/** Where Jira is: the cluster's `jiraBase` setting, '' while it is unset (and nothing here reaches Jira). */
export function jiraBase(): string {
  return devSettings().jiraBase;
}

export interface JiraCategory {
  id: string;
  label: string;
  /** The saved Jira filter this queue is, from the `jiraQueue` setting. The filters are the team's, not ours. */
  filterId?: number;
  hint: string;
  /** What the next step on a bug in this state is, or null where the state does not say. */
  action: string | null;
  needsProject: boolean;
}

/**
 * The queues the team owns, in the order the process walks them: jira-queue.mjs's, which dev-api
 * builds the queue from too. Review and triage deadlines are business days, because the process
 * document is explicit that weekends do not count; `Waiting for Reporter` has none of its own.
 */
export const CATEGORIES: JiraCategory[] = JIRA_QUEUE_CATEGORIES;

export interface JiraBug {
  key: string;
  url: string;
  summary: string;
  status: string;
  priority: string | null;
  assignee: { name: string; displayName: string } | null;
  reporter: string | null;
  created: string;
  updated: string;
  affectsVersions: string[];
  fixVersions: string[];
  labels: string[];
  /** Business days since it was raised. */
  ageDays: number;
  /** Past the deadline its status carries, where its status carries one. */
  overdue: boolean;
}

export interface JiraCategoryResult extends JiraCategory {
  url: string;
  total: number;
  bugs: JiraBug[];
  error?: string;
}

export interface JiraQueue {
  login: string | null;
  dashboardUrl: string;
  configured: boolean;
  categories: JiraCategoryResult[];
  /** Why there is no queue, in a sentence naming the setting, when one is missing. */
  reason?: string;
}

/** One Jira REST call, through dev-api's `/jira/rest/...`, which external-services-api makes with the token. */
async function jira(pathAndQuery: string): Promise<Record<string, never>> {
  const { answer } = await devApi(`/jira${ pathAndQuery }`);

  return answer;
}

/**
 * Business days between then and now.
 *
 * Lifted unchanged: the deadlines in the process are business days, and counting calendar days
 * makes every bug raised on a Thursday look a day worse than it is.
 */
export function businessDaysSince(iso: string): number {
  const start = new Date(iso);

  if (Number.isNaN(start.getTime())) {
    return 0;
  }
  const cursor = new Date(start);

  cursor.setHours(0, 0, 0, 0);
  const end = new Date();

  end.setHours(0, 0, 0, 0);
  let days = 0;

  while (cursor < end) {
    cursor.setDate(cursor.getDate() + 1);
    const day = cursor.getDay();

    if (day !== 0 && day !== 6) {
      days++;
    }
  }

  return days;
}

/**
 * The whole queue, from dev-api (GET /my-work/jira/queue): `myself` and one search per filter, read
 * there once a minute for every page since step B4b rather than by each page. Five searches rather
 * than one big one, because the filters *are* the buckets - the team maintains them in Jira - and a
 * filter that fails takes only its own row.
 *
 * A dev-api older than the route answers 404, and then the page assembles it itself as it did
 * before, through dev-api's Jira passthrough and the same jira-queue.mjs, so the tab works while a
 * rollout has not reached dev-api yet. A 5xx - dev-api, or external-services-api behind it, not
 * answering - is thrown, so the tab keeps the queue it has and says why (MyWork.vue).
 */
export async function jiraQueue(fresh = false): Promise<JiraQueue> {
  try {
    // `fresh`: a person's Refresh, which reads Jira now rather than take the minute-old answer.
    return await devApi(`/my-work/jira/queue${ fresh ? '?fresh=1' : '' }`);
  } catch (e) {
    if (Number((e as { status?: number })?.status) !== 404) {
      throw e;
    }
  }

  return jiraQueueRead({
    jira, base: jiraBase(), daysSince: businessDaysSince, queue: devSettings().jiraQueue,
  }) as Promise<JiraQueue>;
}

/** Hear the Jira queue each time dev-api reads it with something new, pushed on the page's socket. */
export function watchJiraQueue(onQueue: (queue: JiraQueue) => void): () => void {
  return watch('/my-work/jira/queue', (value: JiraQueue) => {
    if (value && Array.isArray(value.categories)) {
      onQueue(value);
    }
  }, { every: 60_000 });
}

/** A comment on the ticket, an attachment, the fields, and what the process says is missing. */
export interface JiraStateCheck {
  field: 'status' | 'assignee' | 'team' | 'fixVersions' | 'affectsVersions' | 'age';
  problem: string;
}

export interface JiraComment {
  id: string;
  author: string;
  created: string;
  updated: string;
  body: string;
}

export interface JiraAttachment {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  created: string;
  author: string;
  /** On dev-api, because Jira wants a bearer token no browser can attach to an <img>. */
  url: string;
}

export interface JiraDetail {
  key: string;
  url: string;
  summary: string;
  status: string;
  priority: string | null;
  assignee: string | null;
  reporter: string | null;
  created: string;
  updated: string;
  description: string;
  labels: string[];
  components: string[];
  affectsVersions: string[];
  fixVersions: string[];
  resolution: string | null;
  links: { type: string; key: string; summary: string }[];
  team: string | null;
  ageDays: number;
  checks: JiraStateCheck[];
  comments: JiraComment[];
  attachments: JiraAttachment[];
}

/** The field edits a recommendation may carry, each a separate yes or no. */
export interface JiraFieldEdits {
  team?: string | null;
  fixVersions?: string[] | null;
  affectsVersions?: string[] | null;
  labels?: string[] | null;
  resolution?: string | null;
  links?: { type: string; key: string }[] | null;
}

export interface JiraRecommendation {
  key: string;
  action: string;
  fromStatus: string | null;
  toStatus: string | null;
  assignee: string | null;
  assigneeLabel?: string;
  comment: string | null;
  reason: string | null;
  fields: JiraFieldEdits;
  attachments: { path: string; caption: string; name: string; kind: 'image' | 'video' | 'file'; workspace: string; url: string | null }[];
  github: { title: string; body: string; existing: string; labels: string[]; url: string | null; existingUrl: string | null } | null;
  blankIssueUrl: string;
  createdAt: string;
  /** When a person last corrected its prose, if they have: see amendJiraRecommendation. */
  editedAt?: string | null;
  appliedAt: string | null;
  dismissedAt: string | null;
}

export interface JiraProposal {
  key: string;
  current: {
    status: string | null;
    assignee: string | null;
    assigneeName: string | null;
    team: string | null;
    fixVersions: string[];
    affectsVersions: string[];
    labels: string[];
    resolution: string | null;
    links: string[];
  };
  recommendation: JiraRecommendation | null;
  transitions: { id: string; name: string }[];
  extras: { assignee: string | null; assigneeLabel: string; team: string | null };
  owner: { name: string; label: string };
}

/** How far a triage step has got, in the same states a review run uses. */
export interface JiraRun {
  key: string;
  action: string;
  workspace: string | null;
  state: 'starting' | 'waiting-for-sidecars' | 'running' | 'idle' | 'complete' | 'failed' | 'cancelled';
  note: string;
  startedAt: string;
  updatedAt: string;
}

export async function jiraDetail(key: string): Promise<JiraDetail> {
  return devApi(`/my-work/jira/${ encodeURIComponent(key) }/detail`);
}

/** The proposal waiting on a person, what the ticket says today, and the moves it allows. */
export async function jiraProposal(key: string): Promise<JiraProposal> {
  return devApi(`/my-work/jira/${ encodeURIComponent(key) }/recommendation`);
}

export async function jiraRun(key: string, action: string): Promise<JiraRun | null> {
  return (await devApi(`/my-work/jira/${ encodeURIComponent(key) }/run/${ encodeURIComponent(action) }`))?.run || null;
}

/**
 * Write to the ticket: the evidence, the comment, the fields, then the move.
 *
 * The one call here that changes something a customer sees, which is why it is a person pressing
 * a button and never a poll. `recommendation: false` applies without marking the pending
 * proposal as taken - for a correction made with no proposal behind it.
 *
 * `attachments` are paths under the workspace's artifacts, uploaded before anything else is
 * written. They go through the apply rather than one at a time, because a comment embedding one
 * (`!shot.png|thumbnail!`) that lands before the file renders as that markup in front of the
 * customer - see the route's own note.
 */
export async function jiraApply(key: string, change: {
  toStatus?: string | null;
  comment?: string;
  assignee?: string | null;
  recommendation?: boolean;
  attachments?: string[];
  workspace?: string;
} & JiraFieldEdits): Promise<{ ok: boolean; status: string | null; details: string[]; attached?: string[] }> {
  return devApi(`/my-work/jira/${ encodeURIComponent(key) }/apply`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(change),
  });
}

/**
 * Put right what the agent concluded, without superseding it.
 *
 * The two pieces of prose only - the reasoning and the comment the reporter will get. Filing a
 * recommendation again (`POST`) replaces the whole thing and takes the attachments and the
 * GitHub draft from the body, so a person fixing a sentence would lose the evidence they were
 * reading. See the route's own note.
 */
export async function amendJiraRecommendation(key: string, prose: { reason?: string; comment?: string }): Promise<JiraRecommendation> {
  return (await devApi(`/my-work/jira/${ encodeURIComponent(key) }/recommendation`, { method: 'PUT', body: JSON.stringify(prose) })).recommendation;
}

export async function dismissJiraRecommendation(key: string): Promise<void> {
  await devApi(`/my-work/jira/${ encodeURIComponent(key) }/recommendation/dismiss`, { method: 'POST' });
}

/** Everything written to Jira from here, newest first: what a rotation has to report. */
export async function jiraChanges(days = 30): Promise<{ days: number; changes: Record<string, never>[] }> {
  return devApi(`/my-work/jira/changes?days=${ days }`);
}

/** What this ticket's fields may be set to, and the moves its own workflow allows. */
export interface JiraOptions {
  key: string;
  transitions: { id: string; name: string }[];
  teams: string[];
  fixVersions: string[];
  affectsVersions: string[];
  labels: string[];
  resolutions: string[];
  linkTypes: string[];
  assignees: { name: string; label: string }[];
  defaults: { assignee: string; assigneeLabel: string; team: string };
}

export async function jiraOptions(key: string): Promise<JiraOptions> {
  return devApi(`/my-work/jira/${ encodeURIComponent(key) }/options`);
}

/**
 * How a comment points at an attachment, in Jira's own wiki markup.
 *
 * An image is shown where it is named; anything else - a recording, a HAR, a log - is a link,
 * because Jira will not play a video inline and a bare `!name!` for one renders as a broken
 * image. The reference is by FILENAME, which is why the upload answers with the name Jira
 * stored it under rather than with the path it came from.
 */
export function jiraEmbed(filename: string, kind = ''): string {
  const image = kind === 'image' || /\.(png|jpe?g|gif|webp)$/i.test(filename);

  return image ? `!${ filename }|thumbnail!` : `[^${ filename }]`;
}

/** Put one file from the bug's workspace onto the ticket. One at a time, deliberately. */
export async function attachToJira(key: string, path: string, workspace = ''): Promise<{ ok: boolean; filename: string }> {
  return devApi(`/my-work/jira/${ encodeURIComponent(key) }/attach`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path, workspace }),
  });
}
