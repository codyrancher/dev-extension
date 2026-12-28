// Automations: what runs by itself, and what sets it off.
//
// An automation is an action - an agent conversation (a prompt, usually a skill), a script, or a
// review of a pull request as My Work's Review button does it - and what starts it: a person pressing Run, a schedule, a call to the in-cluster API, a resource
// changing, or an event from the Automations page's log (a workspace's stage moving, something
// happening on an assigned GitHub issue or PR). An agent run is an ordinary conversation in the
// agents drawer; a script runs in the agent pod as the pane user, with the event on stdin.
//
// Definitions are ConfigMaps in dev-system, one per automation (`dev-agent-<name>`: the name is
// from when these were only agents), so every dashboard sees the same ones. Since step C4b of the
// data-model refactor dev-api writes them too (`PUT`/`DELETE /automations/<name>`, through
// ui-aggregator-api with the person, who it names on the ConfigMap), and the page writes them
// through Steve only while that route is not there. dev-api runs them:
// it records the events, puts each to every automation, keeps the schedules and starts the runs,
// so nothing waits for a dashboard to be open (dev-api/automation-rules.mjs and the Automations
// and Resource triggers sections of dev-api/server.mjs).

import {
  devFetch, clusterBase, DEV_SYSTEM_NAMESPACE, currentOwner, readMe, notMovedYet,
} from './api';
import { meRecordPlace } from './me-record.mjs';
import { devApi } from './http';
import { notePageWrite } from './page-calls';
import { withoutReviewAction } from './automation-scripts.mjs';
import type { RoomLine } from './room';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

export type TriggerType = 'manual' | 'cron' | 'api' | 'resource' | 'event';

export interface Trigger {
  type: TriggerType;
  /** Five-field cron, in the zone the definition saves as `tz`. */
  cron?: string;
  resource?: ResourceTrigger;
  event?: EventTrigger;
}

/** An event from the Automations log: which source, which names, and the constraints. */
export interface EventTrigger {
  /** `github`, `workspace`, or '' for either. */
  source: string;
  /** Event names, `*` a wildcard: `pr.commented`, `pr.*`, `*.closed`. None is every name. */
  names: string[];
  /** Only these repositories (`rancher/dashboard`, `rancher/*`). None is all of them. */
  repos?: string[];
  /** Only work by these people: the issue's or pull request's author. None is everybody. */
  authors?: string[];
  /** One JavaScript expression per line, over `event`/`e`, `payload`/`p` and `me`; all must hold. */
  condition?: string;
}

export interface ResourceTrigger {
  /** A steve type: `management.cattle.io.cluster`, `pod`, `catalog.cattle.io.app`. */
  type: string;
  namespace?: string;
  event: 'any' | 'created' | 'updated' | 'deleted';
  /**
   * Which of them, as a JavaScript expression over `resource` (alias `r`) and `event`. Empty
   * means all of them. `r.spec.displayName === 'prod'`, `r.status.conditions.some(c => c.type
   * === 'Ready' && c.status !== 'True')`, `!r.metadata.name.startsWith('helm-operation-')`.
   */
  filter?: string;
  /** Only when the filter starts matching, rather than on every change while it matches. */
  edge?: boolean;
}

export interface AgentDef {
  name: string;
  description: string;
  /** What it does: an agent conversation (the default) or a script. */
  action?: 'agent' | 'script';
  /** What the conversation opens with; a skill invocation (`/my-pr-full-review ...`) or prose. */
  prompt: string;
  /** The script, for a script automation: bash unless it starts with `#!`. */
  script?: string;
  /** How long a script may run, in seconds. */
  timeoutSec?: number;
  /** The zone the schedule is written in: the browser's, saved with it. */
  tz?: string;
  /** What sets it off: by hand always, and any of a schedule, an API call, a resource change. */
  triggers: Trigger[];
  /** Definitions before 0.3.17 had one trigger and a workspace to run in; read, never written. */
  trigger?: Trigger;
  workspace?: { mode: 'existing' | 'new'; name?: string; app?: string; prefix?: string };
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

/** One run, as dev-api records it. */
export interface AgentRun {
  id: string;
  automation?: string;
  /** From before the history moved to dev-api. */
  agent?: string;
  kind?: 'agent' | 'script' | 'review';
  /** A review's pull request. */
  pr?: { repo: string; number: number; title: string } | null;
  /** A review's workspace, once a dashboard has started it. */
  workspace?: string;
  trigger: string;
  /** The event that started it, when one did. */
  event?: { id: string; source: string; name: string; subject: string; title: string; url: string; workspace: string } | null;
  /** What a resource trigger or an API call said about why. */
  context?: Record<string, string> | null;
  /** The drawer conversation an agent run is. */
  conversation: string;
  state: 'requested' | 'starting' | 'running' | 'waiting' | 'done' | 'failed' | 'skipped';
  /** While it waits for room. */
  line?: RoomLine | null;
  startedAt: string;
  endedAt?: string;
  exitCode?: number | null;
  /** An agent's last word, or a script's last line. */
  result?: string;
  note?: string;
}

const BASE = clusterBase('local');
const KIND_LABEL = 'dev.rancher.io/kind';
const AGENT_LABEL = 'dev.rancher.io/agent';

const defName = (name: string) => `dev-agent-${ name }`;

/** What sets an agent off: its list, or the one trigger a definition from before 0.3.17 had. */
export function triggersOf(def: Pick<AgentDef, 'triggers' | 'trigger'>): Trigger[] {
  if (def.triggers?.length) {
    return def.triggers;
  }

  return def.trigger ? [def.trigger] : [{ type: 'manual' }];
}

/**
 * The filter, as a function of the resource and the event.
 *
 * An expression by default (`r.spec.displayName === 'prod'`), a body when it says `return`.
 * It is the person's own JavaScript, run in their own browser over data their own Rancher
 * gave them - the same trust as the prompt beside it, which drives an agent with their
 * credentials. A filter that throws matches nothing rather than everything: a mistake in it
 * should start no conversations, not all of them.
 */
export function compileFilter(src?: string): (resource: Json, event: string) => boolean {
  const text = (src || '').trim();

  if (!text) {
    return () => true;
  }
  const body = /\breturn\b/.test(text) ? text : `return (${ text });`;

  try {
    // eslint-disable-next-line no-new-func
    const fn = new Function('resource', 'event', 'r', body) as (resource: Json, event: string, r: Json) => unknown;

    return (resource, event) => {
      try {
        return !!fn(resource, event, resource);
      } catch {
        return false;
      }
    };
  } catch {
    return () => false;
  }
}

/** Why a filter will not compile, for the editor to say so before it is saved. */
export function filterError(src?: string): string {
  const text = (src || '').trim();

  if (!text) {
    return '';
  }
  try {
    // eslint-disable-next-line no-new-func
    new Function('resource', 'event', 'r', /\breturn\b/.test(text) ? text : `return (${ text });`);

    return '';
  } catch (e: Json) {
    return e?.message || String(e);
  }
}

/** The placeholders a prompt may carry, filled from what set the run off. */
export const PROMPT_KEYS = ['name', 'namespace', 'type', 'event'];

/** The skill a prompt invokes, when it starts with one. */
export function skillOf(prompt: string): string {
  return /^\s*\/([a-z0-9-]+)/i.exec(prompt || '')?.[1] || '';
}

/**
 * Words the API's own paths use under /automations, which no automation can be called. `team` since
 * C4b: dev-api's `PUT /automations/team` is the team, so a definition called that could never be
 * saved through `PUT /automations/<name>`, and dev-api refuses it. `defs` since step 10, which is the
 * list of them (`GET /automations/defs`).
 */
const RESERVED = new Set(['events', 'status', 'runs', 'mutes', 'team', 'defs']);

export function validName(name: string): boolean {
  return /^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$/.test(name) && !RESERVED.has(name);
}

// ── Definitions ─────────────────────────────────────────────────────────────────────────────

/** A saved definition as the page reads it: its triggers in today's shape, and no review action. */
function defOf(def: Json): AgentDef | null {
  if (!def?.name) {
    return null;
  }
  def.triggers = triggersOf(def);

  // One saved when a review was an action of its own reads as the script that does it now.
  return withoutReviewAction(def);
}

function parseDef(cm: Json): AgentDef | null {
  try {
    return defOf(JSON.parse(cm?.data?.['agent.json'] || ''));
  } catch {
    return null;
  }
}

/**
 * The definitions dev-api runs, as a topic since step 10: pushed when one is saved or removed, from
 * dev-api's watch of their ConfigMaps. It replaced the Automations page's Steve list every 15 s.
 */
export const DEFS_PATH = '/automations/defs';

/** The topic's answer, `{ defs }`, as the page lists definitions; null when it is not one. */
export function defsOf(answer: Json): AgentDef[] | null {
  if (!Array.isArray(answer?.defs)) {
    return null;
  }

  return (answer.defs as Json[])
    .map((def) => defOf({ ...def }))
    .filter((d): d is AgentDef => !!d)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Where the person's definitions are read: their own namespace once Finish moved them (GET /me's `moved` has
 * `automations`), as `automation-<name>`. Since multi-user R2 there is no other place: before then this answers 409.
 */
async function defsPlace(): Promise<{ namespace: string; name: (name: string) => string }> {
  const namespace = meRecordPlace(await readMe(), await currentOwner(), 'automations');

  if (!namespace) {
    throw notMovedYet();
  }

  return { namespace, name: (name: string) => `automation-${ name }` };
}

/**
 * An automation's route by its owner, `/automations/<owner>/<name><rest>` (P2.13), handed to `send`; the route without
 * the owner only when dev-api answers that it has no such route (a 404 or 405 from a dev-api before phase 2).
 */
async function byOwner<T>(name: string, rest: string, send: (path: string) => Promise<T>): Promise<T> {
  const owner = await currentOwner();

  try {
    return await send(owner ? `/automations/${ owner }/${ name }${ rest }` : `/automations/${ name }${ rest }`);
  } catch (e: Json) {
    if (!owner || (e?.status !== 404 && e?.status !== 405)) {
      throw e;
    }

    return send(`/automations/${ name }${ rest }`);
  }
}

/** Every definition, read through Steve: the page's first read, and its read after a save or a removal. */
export async function listAgents(): Promise<AgentDef[]> {
  // A failed read throws, here and below: "none" offered an empty form that was saved over the one there.
  const { namespace } = await defsPlace();
  const cms = await devFetch(`${ BASE }/v1/configmaps/${ namespace }?labelSelector=${ KIND_LABEL }%3Dagent`);

  return ((cms?.data || []) as Json[])
    .filter((cm) => cm.metadata?.labels?.[KIND_LABEL] === 'agent')
    .map(parseDef)
    .filter((d): d is AgentDef => !!d)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** One definition, or null when there is none by that name. */
export async function getAgent(name: string): Promise<AgentDef | null> {
  const place = await defsPlace();
  const cm = await devFetch(`${ BASE }/v1/configmaps/${ place.namespace }/${ place.name(name) }`).catch((e: Json) => {
    if (Number(e?.status) === 404) {
      return null;
    }
    throw e;
  });

  return cm ? parseDef(cm) : null;
}

/**
 * A write dev-api makes since C4b, or the same through Steve while dev-api's route is not there: a 404
 * from it is an older dev-api, which has no such route, and a 503 is none to reach by either road
 * (devFetch tried both). Anything else is dev-api's answer, and is shown.
 */
async function viaDevApiOrSteve(action: string, name: string, viaDevApi: () => Promise<unknown>, viaSteve: () => Promise<void>): Promise<void> {
  try {
    await viaDevApi();

    return;
  } catch (e: Json) {
    if (![404, 503].includes(Number(e?.status))) {
      throw e;
    }
    notePageWrite({
      action, name, path: 'steve', status: Number(e.status), why: `dev-api's ${ action } answered ${ e.status }: ${ e?.message || e }`, at: new Date().toISOString(),
    });
  }
  await viaSteve();
}

export async function saveAgent(def: AgentDef): Promise<void> {
  if (!validName(def.name)) {
    throw new Error('An agent\'s name is lowercase letters, digits and dashes, up to 40 characters.');
  }
  await viaDevApiOrSteve('PUT /automations/{name}', def.name, () => byOwner(def.name, '', (path) => devApi(path, { method: 'PUT', body: JSON.stringify(def) })), () => saveAgentViaSteve(def));
}

/** The definition written through Steve, as before C4b. */
async function saveAgentViaSteve(def: AgentDef): Promise<void> {
  const url = `${ BASE }/v1/configmaps/${ DEV_SYSTEM_NAMESPACE }/${ defName(def.name) }`;
  const existing = await devFetch(url).catch(() => null);
  const now = new Date().toISOString();
  const body = { ...def, createdAt: def.createdAt || now, updatedAt: now };
  const data = { 'agent.json': JSON.stringify(body) };

  if (existing) {
    await devFetch(url, { method: 'PUT', body: JSON.stringify({ ...existing, data }) });

    return;
  }
  await devFetch(`${ BASE }/v1/configmaps`, {
    method: 'POST',
    body:   JSON.stringify({
      apiVersion: 'v1',
      kind:       'ConfigMap',
      metadata:   {
        namespace: DEV_SYSTEM_NAMESPACE, name: defName(def.name), labels: { [KIND_LABEL]: 'agent', [AGENT_LABEL]: def.name },
      },
      data,
    }),
  });
}

/** Remove an automation: its definition and what was kept beside it, and its runs. dev-api's since C4b. */
export async function deleteAgent(name: string): Promise<void> {
  await viaDevApiOrSteve('DELETE /automations/{name}', name, () => byOwner(name, '', (path) => devApi(path, { method: 'DELETE' })), () => deleteAgentViaSteve(name));
}

/** The same through Steve, as before C4b; the runs were already dev-api's. */
async function deleteAgentViaSteve(name: string): Promise<void> {
  await devFetch(`${ BASE }/v1/configmaps/${ DEV_SYSTEM_NAMESPACE }/${ defName(name) }`, { method: 'DELETE' }).catch(() => null);
  await devFetch(`${ BASE }/v1/configmaps/${ DEV_SYSTEM_NAMESPACE }/dev-agent-runs-${ name }`, { method: 'DELETE' }).catch(() => null);
  await devFetch(`${ BASE }/v1/configmaps/${ DEV_SYSTEM_NAMESPACE }/dev-agent-watch-${ name }`, { method: 'DELETE' }).catch(() => null);
  await byOwner(name, '/runs', (path) => devApi(path, { method: 'DELETE' })).catch(() => null);
}

// ── Runs ────────────────────────────────────────────────────────────────────────────────────
//
// dev-api keeps them, beside each run's output, and starts them; see its Automations section.

export async function listRuns(name: string): Promise<AgentRun[]> {
  const answer = await devApi(`/automations/${ name }/runs`);

  return Array.isArray(answer?.runs) ? answer.runs : [];
}

/** Run an automation now: by hand, for an API call or a resource, or on one recorded event. */
export async function runAutomation(name: string, body: { trigger?: string; context?: Record<string, string>; note?: string; eventId?: string } = {}): Promise<AgentRun> {
  const answer = await byOwner(name, '/run', (path) => devApi(path, { method: 'POST', body: JSON.stringify(body) }));

  return answer?.run;
}

// ── Cron ────────────────────────────────────────────────────────────────────────────────────

export function cronValid(expr: string): boolean {
  const f = (expr || '').trim().split(/\s+/);

  return f.length === 5 && f.every((x) => /^[\d*,/-]+$/.test(x));
}

/** A few schedules in words, for the form. */
export const CRON_PRESETS = [
  { label: 'Every hour', cron: '0 * * * *' },
  { label: 'Every day at 09:00', cron: '0 9 * * *' },
  { label: 'Weekdays at 09:00', cron: '0 9 * * 1-5' },
  { label: 'Every Monday at 09:00', cron: '0 9 * * 1' },
];
