// The person's own agent as GET /me/agent answers it (multi-user phase 3, P3.11): one reactive copy for the drawer, the
// rail, the phone's conversation list and the sign-in sheet, read again every few seconds only while it is starting,
// restarting, waiting for room or waiting to restart. "Try again" and "Restart now" are POST /me/agent/start and
// /restart, whose answer is the same shape. A workspace whose conversation dev-api refused with `reason: 'downstream'`
// (decision 13) is noted here, so its body says so instead of a failed start.
//
// `?drawer-preview=agent-<state>` and `?rail-preview=restart-waiting[-many]` draw agent-start.mjs's previews: nothing is
// read, and a press does nothing.
import { reactive } from 'vue';
import { DEV_API, devFetch } from './api';
import { agentStartPreview } from './agent-start.mjs';

/** GET /me/agent (A, P3.4). */
export interface AgentAnswer {
  pod: string;
  adopted: boolean;
  state: 'stopped' | 'starting' | 'restarting' | 'running' | 'failed' | 'no-room';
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
 * "Try again" (`start`) or "Restart now" (`restart`). A call that does not answer at all is the page's own failure,
 * "Workbench's services aren't answering"; any other refusal is read again rather than guessed at.
 */
export async function agentPress(kind: 'start' | 'restart'): Promise<void> {
  if (agentNow.preview || agentNow.pressing) {
    return;
  }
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
    agentNow.pressed = kind;
    agentNow.pressing = '';
    agentNow.now = Date.now();
    agentNowTick();
  }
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
