// What a workspace's chat costs, as an automation event: `workspace.cost-update`, from the workspace
// source, recorded by dev-api's Lease holder (server.mjs, workspaceCostTick).
//
// The rail says what a workspace's conversations have cost ("Chats $31.21", conversation-cost.mjs).
// The owner wants what follows from it to be an automation of their own rather than something
// dev-api does (2026-11-18): a Strata table of every workspace's cost, to begin with. So dev-api
// only says when a cost moved, with everything such an automation needs - the workspace, its role,
// its issue and pull request, and the cost - and the Automations page runs whatever listens.
//
// Kept out of automation-events.mjs, whose bytes step B4c pins until its switch: the name is offered
// beside its EVENT_NAMES (server.mjs's events answer, AgentEdit.vue) and the event is made with its
// makeEvent. Pure, so `node --test` loads it; local imports only, for gen-dev-api.mjs to inline.
import { makeEvent } from './automation-events.mjs';
import { roleOf, ROLES } from '../workspace-roles.mjs';

/** The event's name, on the workspace source. */
export const WORKSPACE_COST_EVENT = 'workspace.cost-update';

/**
 * How often one workspace's cost is said, at most, while it keeps moving: every reply moves it, and
 * the events log keeps the newest 2,000 events of every kind, which a cost said each minute would
 * wash out in hours. A move inside the window is said when the window ends.
 */
export const WORKSPACE_COST_EVERY_MS = 5 * 60_000;

/** Each workspace's chat cost as the rail adds it: its conversations still there with a figure, summed. */
export function workspaceCosts(items) {
  const out = new Map();

  for (const c of items || []) {
    if (c?.workspace && c.state !== 'gone' && typeof c.cost === 'number' && c.cost >= 0) {
      out.set(c.workspace, (out.get(c.workspace) || 0) + c.cost);
    }
  }

  return out;
}

/** Each workspace's chat cost broken down by CLI: `{ total, claude, agy }`. */
export function workspaceCostsByCli(items) {
  const out = new Map();

  for (const c of items || []) {
    if (c?.workspace && c.state !== 'gone' && typeof c.cost === 'number' && c.cost >= 0) {
      const prev = out.get(c.workspace) || { total: 0, claude: 0, agy: 0 };

      prev.total += c.cost;
      if (c.cli === 'agy') {
        prev.agy += c.cost;
      } else {
        prev.claude += c.cost;
      }
      out.set(c.workspace, prev);
    }
  }

  return out;
}

/**
 * What the event says about one workspace: its name and page, its role's name, its issue (a GitHub
 * issue or a Jira ticket) and pull request as `{ label, url }` when it has them, and its cost, in
 * dollars (`usd`, to the cent) and as the rail writes it (`cost`), plus per-CLI figures (`claude`,
 * `agy`).
 *
 * @param {{ name: string, role?: string, identity?: object }} workspace As workspacesForStatus lists it.
 * @param {{ links?: { label: string, url: string }[] } | undefined} status Its workspace status.
 * @param {number | { total?: number, claude?: number, agy?: number } | undefined} usdOrSplit Total USD or per-CLI breakdown.
 */
export function workspaceCostOf(workspace, status, usdOrSplit) {
  const links = (Array.isArray(status?.links) ? status.links : []).filter((l) => /^https?:\/\//.test(String(l?.url || '')));
  const pr = links.find((l) => /^PR\b/.test(String(l.label || ''))) || null;
  const issue = links.find((l) => l !== pr) || null;
  const link = (l) => (l ? { label: String(l.label), url: String(l.url) } : null);
  const split = usdOrSplit && typeof usdOrSplit === 'object';
  const round = (n) => Math.round((Number(n) || 0) * 100) / 100;
  const cents = round(split ? usdOrSplit.total : usdOrSplit);
  const claudeCents = round(split ? usdOrSplit.claude : usdOrSplit);
  const agyCents = round(split ? usdOrSplit.agy : 0);

  return {
    workspace: String(workspace.name),
    page:      `/dashboard/dev/c/_/workspaces/${ encodeURIComponent(workspace.name) }`,
    role:      ROLES.find((r) => r.id === roleOf(workspace))?.label || 'Other',
    issue:     link(issue),
    pr:        link(pr),
    usd:       cents,
    cost:      `$${ cents.toFixed(2) }`,
    claudeUsd: claudeCents,
    claude:    `$${ claudeCents.toFixed(2) }`,
    agyUsd:    agyCents,
    agy:       `$${ agyCents.toFixed(2) }`,
  };
}

/**
 * The events to record, and what is held after them: one for a workspace seen for the first time -
 * which is how a new listener, and a new Strata table, learns every workspace there is - and one for
 * a cost that moved since it was last said, once `every` has passed. `held` maps a workspace to
 * `{ cost, at }` as last said; one no longer listed keeps nothing, and if it comes back it is said
 * again.
 *
 * At most `limit` at a time, those waiting longest first (a workspace never said before them all):
 * an automation starts AUTOMATION_BURST runs from one batch of events and throttles the rest, so the
 * first pass's fifty would fill three rows of a table. The others stay due, for the next pass.
 */
export function workspaceCostEvents(held, rows, now, { every = WORKSPACE_COST_EVERY_MS, limit = Infinity } = {}) {
  const events = [];
  const next = {};
  const at = Date.parse(now);
  const due = [];

  for (const row of rows || []) {
    const was = held?.[row.workspace];

    if (was) {
      next[row.workspace] = was;
    }
    if (!was || (was.cost !== row.cost && at - Date.parse(was.at) >= every)) {
      due.push({ row, was, since: was ? Date.parse(was.at) : -Infinity });
    }
  }
  due.sort((a, b) => a.since - b.since);
  for (const { row, was } of due.slice(0, limit)) {
    events.push(makeEvent({
      source:    'workspace',
      name:      WORKSPACE_COST_EVENT,
      at:        now,
      subject:   row.workspace,
      title:     was ? `${ was.cost } → ${ row.cost }` : row.cost,
      url:       row.page,
      workspace: row.workspace,
      payload:   { ...row, previous: was?.cost || '' },
      key:       `${ row.workspace }|${ row.cost }|${ now }`,
    }));
    next[row.workspace] = { cost: row.cost, at: now };
  }

  return { events, held: next };
}
