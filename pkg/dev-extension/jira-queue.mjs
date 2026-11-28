/**
 * My Work's Jira queue: the SURE bugs a team owns, by the saved filters the team keeps. Which filters, and the
 * team's dashboard, are the cluster's `jiraQueue` setting (dev-settings.mjs); with none set there is no queue.
 *
 * One definition for both ends since step B4b of the data-model refactor. dev-api assembles the queue
 * (GET /my-work/jira/queue, held sixty seconds and shared by every page, pushed on the hub when it
 * changes) from `myself` and one search per filter, which external-services-api makes with the token;
 * the page reads that, and assembles it itself through dev-api's `/jira/rest/...` only when it meets
 * a dev-api older than the route. Both build it with `jiraQueueFrom`, so the two cannot disagree about
 * what a row says.
 *
 * Pure. Inlined into dev-api by gen-dev-api.mjs, so every top-level name starts with `jiraQueue`/
 * `JIRA_QUEUE`; the business-day count is passed in (`daysSince`), since each end already has one.
 */
import { devSettingsMissing } from './dev-settings.mjs';

/** Jira's own dashboard for this queue, for the "open it where it lives" link: '' when the setting names none. */
export function jiraQueueDashboard(queue) {
  return queue?.dashboard ? `/secure/Dashboard.jspa?selectPageId=${ queue.dashboard }` : '';
}

/** The fields a row needs, named so Jira does not send the whole issue for each of two hundred. */
export const JIRA_QUEUE_FIELDS = 'summary,status,assignee,reporter,created,updated,priority,versions,fixVersions,labels';

/** Review and triage deadlines, in business days; `Waiting for Reporter` has none of its own. */
const JIRA_QUEUE_REVIEW_SLA = 3;
const JIRA_QUEUE_TRIAGE_SLA = 5;

/**
 * The queues a team owns, in the order the process walks them. The filters are the team's, not ours: each
 * category's `filterId` is the `jiraQueue` setting's (jiraQueueCategories), and a category it names none for is left out.
 */
export const JIRA_QUEUE_CATEGORIES = [
  {
    id: 'new', label: 'New Bugs',
    hint: 'Unresolved UI team bugs still in New - review within 3 business days',
    action: 'review', needsProject: false,
  },
  {
    id: 'review', label: 'To Review',
    hint: 'In Triage: reviewed, waiting on an engineer to reproduce',
    action: 'reproduce', needsProject: true,
  },
  {
    id: 'waiting', label: 'Waiting for Reporter',
    hint: 'Parked on the reporter - watch for the ones going stale',
    action: 'unstick', needsProject: false,
  },
  {
    id: 'todo', label: 'To Do',
    hint: 'To Prioritize / Prioritized / Needs Sign Off, minus backend-blocked',
    action: 'fix', needsProject: true,
  },
  {
    // Mixed statuses, so each row gets the step its own state is waiting on.
    id: 'all', label: 'All Team Bugs',
    hint: 'Every unresolved UI team bug',
    action: null, needsProject: true,
  },
];

/** The categories the `jiraQueue` setting names a saved filter for, each with its filter. */
export function jiraQueueCategories(queue) {
  return JIRA_QUEUE_CATEGORIES
    .filter((cat) => Number(queue?.filters?.[cat.id]) > 0)
    .map((cat) => ({ ...cat, filterId: Number(queue.filters[cat.id]) }));
}

/** One filter's search, as the REST path after the host. */
export function jiraQueueSearchPath(cat) {
  return `/rest/api/2/search?jql=${ encodeURIComponent(`filter = ${ cat.filterId }`) }&maxResults=200&fields=${ JIRA_QUEUE_FIELDS }`;
}

/** One bug as a row draws it. */
export function jiraQueueBug(issue, { base, daysSince }) {
  const f = issue?.fields || {};
  const status = f.status?.name || 'Unknown';
  const created = f.created || '';
  const ageDays = daysSince(created);
  const sla = status === 'New' ? JIRA_QUEUE_REVIEW_SLA : status === 'In Triage' ? JIRA_QUEUE_TRIAGE_SLA : null;

  return {
    key:             issue.key,
    url:             `${ base }/browse/${ issue.key }`,
    summary:         f.summary || '',
    status,
    priority:        f.priority?.name || null,
    assignee:        f.assignee ? { name: f.assignee.name, displayName: f.assignee.displayName || f.assignee.name } : null,
    reporter:        f.reporter?.name || null,
    created,
    updated:         f.updated || '',
    affectsVersions: (f.versions || []).map((v) => v.name),
    fixVersions:     (f.fixVersions || []).map((v) => v.name),
    labels:          f.labels || [],
    ageDays,
    overdue:         sla !== null && ageDays > sla,
  };
}

/**
 * The whole queue from what Jira said: `myself` (null when there is no token, or Jira refused it) and
 * one answer per category, each `{search}` or `{error}` - a filter that fails takes only its own row.
 *
 * @param {{ myself: any, results?: any[], base: string, daysSince: Function, queue?: any }} args
 */
export function jiraQueueFrom({
  myself, results, base, daysSince, queue = null,
}) {
  const dashboardUrl = base && jiraQueueDashboard(queue) ? `${ base }${ jiraQueueDashboard(queue) }` : '';

  if (!myself) {
    return {
      login: null, dashboardUrl, configured: false, categories: [],
    };
  }

  return {
    login:      myself.name || null,
    dashboardUrl,
    configured: true,
    categories: jiraQueueCategories(queue).map((cat, i) => {
      const url = `${ base }/issues/?filter=${ cat.filterId }`;
      const got = results?.[i] || {};

      if (got.error !== undefined) {
        return {
          ...cat, url, total: 0, bugs: [], error: String(got.error),
        };
      }
      const issues = got.search?.issues || [];

      return {
        ...cat, url, total: got.search?.total ?? issues.length, bugs: issues.map((issue) => jiraQueueBug(issue, { base, daysSince })),
      };
    }),
  };
}

/**
 * Read the queue through `jira(pathAndQuery)`, which answers Jira's JSON or throws with its `status`.
 * A refusal of `myself` (4xx) is "not configured"; anything else there - 5xx, the service not
 * answering - is thrown, so the caller keeps what it had and says why rather than drawing no queue.
 *
 * @param {{ jira: Function, base: string, daysSince: Function, queue?: any }} args
 */
export async function jiraQueueRead({
  jira, base, daysSince, queue = null,
}) {
  if (!base) {
    return {
      login: null, dashboardUrl: '', configured: false, categories: [], reason: `Jira is not connected: ${ devSettingsMissing('jiraBase') }`,
    };
  }
  if (!jiraQueueCategories(queue).length) {
    return {
      login: null, dashboardUrl: '', configured: false, categories: [], reason: `No Jira queues are set: ${ devSettingsMissing('jiraQueue') }`,
    };
  }
  const myself = await jira('/rest/api/2/myself').catch((e) => {
    if (e?.unavailable || !(Number(e?.status) >= 400 && Number(e?.status) < 500)) {
      throw e;
    }

    return null;
  });
  const results = myself
    ? await Promise.all(jiraQueueCategories(queue).map((cat) => jira(jiraQueueSearchPath(cat))
      .then((search) => ({ search }))
      .catch((e) => ({ error: String(e?.message || e) }))))
    : [];

  return jiraQueueFrom({
    myself, results, base, daysSince, queue,
  });
}
