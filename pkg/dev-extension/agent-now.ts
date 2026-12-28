// The person's own agent as GET /me/agent answers it (multi-user phase 3, P3.11): one reactive copy for the drawer, the
// rail, the phone's conversation list and the sign-in sheet, read again every few seconds only while it is starting,
// restarting, waiting for room or waiting to restart. "Try again" and "Restart now" are POST /me/agent/start and
// /restart, whose answer is the same shape. A workspace whose conversation dev-api refused with `reason: 'downstream'`
// (decision 13) is noted here, so its body says so instead of a failed start.
//
// `?drawer-preview=agent-<state>` and `?rail-preview=restart-waiting[-many]` draw agent-start.mjs's previews: nothing is
// read, and a press does nothing.
import { reactive } from 'vue';
import { activeBase, DEV_API, devFetch } from './api';
import { agentStartPreview, agentStartView, AGENT_START_LATE_MS } from './agent-start.mjs';

/** GET /me/agent (A, P3.4). */
export interface AgentAnswer {
  pod: string;
  podName?: string;
  adopted: boolean;
  state: 'stopped' | 'starting' | 'restarting' | 'running' | 'failed' | 'no-room' | 'refused';
  reason: string;
  message: string;
  since: string;
  began?: string;
  restart: {
    pending: boolean;
    workspaces: string[];
    busy: { kind: 'conversation' | 'run'; id: string; title: string; state: string; workspace: string }[];
  };
}

/** How often a state that resolves by itself is read again. */
const AGENT_NOW_POLL_MS = 5_000;
const AGENT_NOW_MOVING = ['starting', 'restarting', 'no-room'];

function agentNowPreviewId(): string {
  if (typeof window === 'undefined') {
    return '';
  }
  const query = new URLSearchParams(window.location.search);

  return [query.get('drawer-preview') || '', query.get('rail-preview') || ''].find((id) => agentStartPreview(id)) || '';
}

/**
 * `agent` is null until read, and stays null when the read fails (the panel then draws as today). `pressing` is the
 * press in flight, `pressed` the last one (a failure after Restart now says "didn't restart"). `downstream` holds the
 * workspaces whose conversation was refused for being on another cluster.
 */
export const agentNow = reactive({
  agent:      null as AgentAnswer | null,
  known:      false,
  unread:     false,
  preview:    agentNowPreviewId(),
  pressing:   '' as '' | 'start' | 'restart',
  pressed:    '' as '' | 'start' | 'restart',
  downstream: {} as Record<string, boolean>,
  now:        Date.now(),
});

let reading: Promise<AgentAnswer | null> | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

/** Whether the agent is in a state that changes by itself, so is worth reading again soon. */
export function agentNowMoving(agent: AgentAnswer | null = agentNow.agent): boolean {
  return !!agent && (AGENT_NOW_MOVING.includes(agent.state) || !!agent.restart?.pending);
}

function agentNowTick(): void {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (!agentNow.preview && agentNowMoving() && typeof window !== 'undefined') {
    timer = setTimeout(() => {
      timer = null;
      readAgent(true);
    }, AGENT_NOW_POLL_MS);
  }
}

/** GET /me/agent, once per page and again with `force`; a preview answers its own and reads nothing. */
export async function readAgent(force = false): Promise<AgentAnswer | null> {
  agentNow.now = Date.now();
  if (agentNow.preview) {
    agentNow.agent ||= agentStartPreview(agentNow.preview) as AgentAnswer;
    agentNow.known = true;

    return agentNow.agent;
  }
  if (agentNow.known && !force) {
    return agentNow.agent;
  }
  reading ||= devFetch(`${ DEV_API }/me/agent`, { timeoutMs: 8_000 }).then((got: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
    agentNow.agent = got && typeof got === 'object' && got.state ? got as AgentAnswer : null;
    agentNow.known = true;
    agentNow.unread = false;

    return agentNow.agent;
  }, () => {
    agentNow.known = true;
    agentNow.unread = true;

    return agentNow.agent;
  }).finally(() => {
    reading = null;
    agentNowTick();
  });

  return reading;
}

/**
 * The running agent pod's name part from GET /me/agent (`<namespace>/<name>`), or null while the
 * agent is not running (multi-user phase 3, N=46).
 */
export function agentPodName(agent: { state?: string; pod?: string } | null | undefined): string | null {
  if (agent?.state !== 'running') {
    return null;
  }
  const name = String(agent.pod || '').split('/').pop() || '';

  return name || null;
}

/** The caller's running agent pod name from GET /me/agent, re-reading when not yet running. */
export async function readAgentPod(): Promise<string | null> {
  const agent = await readAgent(agentNow.agent?.state !== 'running');

  return agentPodName(agent);
}

let resolvedPodCache: { key: string; name: string } | null = null;

/**
 * Resolve the actual Kubernetes Pod name (e.g. `agent-57f95dfc68-7v72f`) for exec-based file
 * reads (`thumbFor` / `PodFileViewer`), since `GET /me/agent`'s `pod` field holds the deployment
 * identifier (`dev-agents/agent`). Prefers `agent.podName` from dev-api and falls back to listing
 * the running pod in that namespace.
 */
export async function resolveAgentPodName(): Promise<string | null> {
  const agent = await readAgent(agentNow.agent?.state !== 'running');

  if (!agent || agent.state !== 'running') {
    return null;
  }
  if (agent.podName) {
    return agent.podName;
  }
  const parts = String(agent.pod || '').split('/');
  const ns = parts.length > 1 ? parts[0] : 'dev-agents';
  const label = parts[parts.length - 1] || 'agent';
  const key = `${ ns }/${ label }`;

  if (resolvedPodCache && resolvedPodCache.key === key && resolvedPodCache.name) {
    return resolvedPodCache.name;
  }
  try {
    const list = await devFetch(`${ activeBase() }/v1/pods/${ encodeURIComponent(ns) }`, { timeoutMs: 8000 });
    const items = Array.isArray(list?.data) ? list.data : Array.isArray(list?.items) ? list.items : [];
    const matched = items.filter((p: any) => p?.metadata?.labels?.app === label && !p?.metadata?.deletionTimestamp);
    const hit = matched.find((p: any) => p?.status?.phase === 'Running') || matched[0];
    const name = String(hit?.metadata?.name || '');

    if (name) {
      resolvedPodCache = { key, name };

      return name;
    }
  } catch {
    // Non-admin or transient error.
  }

  return null;
}

/** The press on its way, which a second one waits for: opening the drawer starts a stopped agent, and so does what is asked of it. */
let press: Promise<void> | null = null;

/**
 * "Try again" (`start`) or "Restart now" (`restart`). A call that does not answer at all is the page's own failure,
 * "Workbench's services aren't answering"; any other refusal is read again rather than guessed at.
 */
export function agentPress(kind: 'start' | 'restart'): Promise<void> {
  if (!agentNow.preview) {
    press ||= (async() => {
      agentNow.pressing = kind;
      try {
        const got = await devFetch(`${ DEV_API }/me/agent/${ kind }`, { method: 'POST', timeoutMs: 15_000 });

        if (got && typeof got === 'object' && got.state) {
          agentNow.agent = got as AgentAnswer;
        }
      } catch (e: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
        if (!e?.status || e.status >= 500) {
          agentNow.agent = {
            ...(agentNow.agent || {} as AgentAnswer), state: 'failed', reason: 'unreachable', message: String(e?.message || ''), since: new Date().toISOString(),
          };
        } else {
          await readAgent(true);
        }
      } finally {
        press = null;
        agentNow.pressed = kind;
        agentNow.pressing = '';
        agentNow.now = Date.now();
        agentNowTick();
      }
    })();
  }

  return press || Promise.resolve();
}

/**
 * Opening the drawer or a conversation starts a stopped agent (review 5.2): never the adopted person's, which is never
 * stopped, and never in a preview.
 */
export async function agentWake(): Promise<void> {
  const agent = await readAgent();

  if (agent && agent.state === 'stopped' && !agent.adopted) {
    await agentPress('start');
  }
}

/** A conversation start refused for a workspace on another cluster (decision 13): noted, and true; anything else false. */
export function agentNoteDownstream(workspace: string, e: any): boolean { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (e?.status === 409 && e?.reason === 'downstream' && workspace) {
    agentNow.downstream[workspace] = true;

    return true;
  }

  return false;
}

/** A call the agent's pod did not answer: dev-api's 502, 503 or 504 for it, while the pod is not up or is being replaced. */
export function agentNotAnswering(e: any): boolean { // eslint-disable-line @typescript-eslint/no-explicit-any
  return [502, 503, 504].includes(Number(e?.status));
}

/** How often a press that waits for the agent asks again. */
const AGENT_UP_EVERY_MS = 3_000;

/**
 * Make what needs the agent's pod, a new conversation, once the pod answers. U1's dry run (phase3-checks.md): the first
 * New conversation, with no pod yet, was refused 503 and drew no tab and no words. While GET /me/agent says the agent is
 * starting, restarting or waiting for room, every place that draws it says so (agent-start.mjs) and the press waits,
 * asked again every few seconds; a stopped or failed agent is started first, since New conversation is another way to
 * try (design review of phase 3, 4.2). It gives up with words a person can read when the start fails, when it takes
 * longer than AGENT_START_LATE_MS, and with the call's own when the pod does not answer and GET /me/agent says it runs.
 * `again: false` is a read nobody pressed for: it leaves a failed agent to its Try again.
 */
export async function whenAgentUp<T>(make: () => Promise<T>, { everyMs = AGENT_UP_EVERY_MS, maxMs = AGENT_START_LATE_MS, again = true } = {}): Promise<T> {
  const until = Date.now() + maxMs;
  const moving = (agent: AgentAnswer | null) => !!agent && AGENT_NOW_MOVING.includes(agent.state);
  let pressed = false;
  const down = (agent: AgentAnswer | null) => !!agent && !agent.adopted && !pressed && (agent.state === 'stopped' || (again && agent.state === 'failed'));

  if (agentNow.preview) {
    return make();
  }
  for (;;) {
    // A failed one is asked about again too, as it may have come up since, and one they could not open: they may again.
    let agent = await readAgent(moving(agentNow.agent) || ['failed', 'refused'].includes(agentNow.agent?.state || ''));

    if (down(agent)) {
      pressed = true;
      await agentPress('start');
      agent = agentNow.agent;
    }
    if (agent?.state === 'failed') {
      throw new Error(agentStartView(agent, { pressed: 'start' })?.text || 'Your agent didn\'t start.');
    }
    if (!moving(agent)) {
      try {
        return await make();
      } catch (e: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
        const now = agentNotAnswering(e) ? await readAgent(true) : null;

        // Gone to rest since this page read it: started, as one that was known to be stopped.
        if (down(now)) {
          continue;
        }
        if (!moving(now)) {
          throw e;
        }
      }
    }
    if (Date.now() + everyMs > until) {
      throw new Error(agentStartView({ state: 'failed', reason: 'timeout' })?.text || 'Your agent didn\'t start.');
    }
    await new Promise((resolve) => setTimeout(resolve, everyMs));
  }
}
