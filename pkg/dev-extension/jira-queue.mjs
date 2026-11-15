/**
 * My Work's Jira queue: the SURE bugs the Rancher UI team owns, by the saved filters the team keeps.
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

/** Jira's own dashboard for this queue, for the "open it where it lives" link. */
export const JIRA_QUEUE_DASHBOARD = '/secure/Dashboard.jspa?selectPageId=57330';

/** The fields a row needs, named so Jira does not send the whole issue for each of two hundred. */
export const JIRA_QUEUE_FIELDS = 'summary,status,assignee,reporter,created,updated,priority,versions,fixVersions,labels';

/** Review and triage deadlines, in business days; `Waiting for Reporter` has none of its own. */
const JIRA_QUEUE_REVIEW_SLA = 3;
const JIRA_QUEUE_TRIAGE_SLA = 5;

/** The queues the team owns, in the order the process walks them. The filters are the team's, not ours. */
export const JIRA_QUEUE_CATEGORIES = [
  {
    id: 'new', label: 'New Bugs', filterId: 124181,
    hint: 'Unresolved UI team bugs still in New - review within 3 business days',
    action: 'review', needsProject: false,
  },
  {
    id: 'review', label: 'To Review', filterId: 124180,
    hint: 'In Triage: reviewed, waiting on an engineer to reproduce',
    action: 'reproduce', needsProject: true,
  },
  {
    id: 'waiting', label: 'Waiting for Reporter', filterId: 146480,
    hint: 'Parked on the reporter - watch for the ones going stale',
    action: 'unstick', needsProject: false,
  },
  {
    id: 'todo', label: 'To Do', filterId: 143481,
    hint: 'To Prioritize / Prioritized / Needs Sign Off, minus backend-blocked',
    action: 'fix', needsProject: true,
  },
  {
    // Mixed statuses, so each row gets the step its own state is waiting on.
    id: 'all', label: 'All Team Bugs', filterId: 124380,
    hint: 'Every unresolved UI team bug',
    action: null, needsProject: true,
  },
];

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
 */
export function jiraQueueFrom({
  myself, results, base, daysSince,
}) {
  const dashboardUrl = `${ base }${ JIRA_QUEUE_DASHBOARD }`;

  if (!myself) {
    return {
      login: null, dashboardUrl, configured: false, categories: [],
    };
  }

  return {
    login:      myself.name || null,
    dashboardUrl,
    configured: true,
    categories: JIRA_QUEUE_CATEGORIES.map((cat, i) => {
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
 */
export async function jiraQueueRead({ jira, base, daysSince }) {
  const myself = await jira('/rest/api/2/myself').catch((e) => {
    if (e?.unavailable || !(Number(e?.status) >= 400 && Number(e?.status) < 500)) {
      throw e;
    }

    return null;
  });
  const results = myself
    ? await Promise.all(JIRA_QUEUE_CATEGORIES.map((cat) => jira(jiraQueueSearchPath(cat))
      .then((search) => ({ search }))
      .catch((e) => ({ error: String(e?.message || e) }))))
    : [];

  return jiraQueueFrom({
    myself, results, base, daysSince,
  });
}
