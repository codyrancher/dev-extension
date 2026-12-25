/**
 * The person's machines, as the page reaches them: dev-api's `/me/machines` and `/me/machine-workspaces` routes
 * (dev-api/machines.mjs, designs/machines/p1-plan.md section 3), and the socket a machine workspace's terminal tab opens.
 *
 * A machine is a computer the person reaches over SSH. dev-api keeps its record and agents-api in their own pod holds
 * its key or password; nothing secret comes back from any of these, and the password goes one way, in setMachinePassword.
 */
import { DEV_API, devFetch } from './api';
import type { Json } from './api';
import { socketAskSegment } from './socket-ask.mjs';
import { uiAggStreamUrl } from './ui-aggregator-stream.mjs';
import { conversationMachine } from './conversation-id.mjs';

export type MachineState = 'new' | 'connecting' | 'connected' | 'key-refused' | 'password-refused' | 'host-key-changed' | 'unreachable';

/** A tool on the machine: its version, false where it was not found, null before the first check. */
export type MachineTool = string | false | null;

export interface MachineWorkspaceRef {
  name: string;
  folder: string;
  made: string;
  url: string;
}

export interface Machine {
  id: string;
  name: string;
  host: string;
  port: number;
  user: string;
  signIn: 'key' | 'password';
  /** The line to add to authorized_keys, for a key machine: `ssh-ed25519 … workbench-<id>`. */
  publicKey?: string;
  pinned: { type: string; fingerprint: string } | null;
  /** What it runs, `linux`, `macos` or `windows`, as its last check or its SSH server said; '' for neither yet. */
  os: string;
  state: MachineState;
  /** What the state needs said: `prompt` (a sign-in prompt), `reason` (timed out, not found, refused), `offered` (a changed host key). */
  detail: Json;
  tools: { tmux: MachineTool; claude: MachineTool; agy: MachineTool };
  made: string;
  workspaces: MachineWorkspaceRef[];
}

export interface MachineTerminalTab {
  tab: string;
  title: string;
  made: string;
}

export interface MachineWorkspace {
  workspace: { name: string; machine: string; folder: string; made: string; url: string };
  machine: { id: string; name: string; state: MachineState | ''; detail: Json; tools: Machine['tools'] | null; signIn: string } | null;
  terminals: MachineTerminalTab[];
}

/**
 * The machines in a `GET /me/machines` answer, as the page's watch of that path hears it too (events.ts), in the order
 * they were added: the footer's order. Anything else is no machines.
 */
export function machinesIn(doc: Json): Machine[] {
  const machines: Machine[] = Array.isArray(doc?.machines) ? doc.machines.filter((m: Json) => m && typeof m.id === 'string' && typeof m.name === 'string') : [];

  return [...machines].sort((a, b) => String(a.made || '').localeCompare(String(b.made || '')) || a.name.localeCompare(b.name));
}

/** The caller's machines, in the order they were added (the footer's), each with its workspaces. */
export async function listMachines(): Promise<Machine[]> {
  return machinesIn(await devFetch(`${ DEV_API }/me/machines`, { timeoutMs: 10_000 }));
}

/**
 * A machine workspace's page, as a router location: dev-api answers its address (`url`, dev-api/machines.mjs's
 * MACHINES_PAGE) and this is the same path under the dashboard's own base.
 */
export function machineWorkspacePath(name: string): string {
  return `/dev/c/_/machine-workspaces/${ encodeURIComponent(name) }`;
}

/**
 * Where a machine workspace's chat opens (spec C11): its workspace's page at that chat's tab, with the query a pod
 * workspace's link takes (`?open=conversation&focus=<id>`, workspace-link.mjs). Read from the id itself, so every
 * place that holds only an id opens it there rather than in the drawer. null for an id of any other kind.
 */
export function machineConversationRoute(id: string): { path: string; query: { open: 'conversation'; focus: string } } | null {
  const name = conversationMachine(id);

  return name ? { path: machineWorkspacePath(name), query: { open: 'conversation', focus: id } } : null;
}

/** Add one, state `new`: `{ name, host, port?, user, signIn }`. A key machine's answer has its `publicKey`. */
export async function addMachine(asked: { name: string; host: string; port?: number; user: string; signIn: 'key' | 'password' }): Promise<Machine> {
  return (await devFetch(`${ DEV_API }/me/machines`, { method: 'POST', body: JSON.stringify(asked), timeoutMs: 30_000 }))?.machine;
}

/** The host key the machine offers now, for the person to compare. Waits as long as dev-api does (MACHINES_AGENT_MS). */
export function scanMachine(id: string): Promise<{ type: string; fingerprint: string; os?: string }> {
  return devFetch(`${ DEV_API }/me/machines/${ encodeURIComponent(id) }/scan`, { method: 'POST', body: JSON.stringify({}), timeoutMs: 45_000 });
}

/** Pin the key the person confirmed, which dev-api scans for again first. A 409 is the machine offering another one now. */
export async function pinMachine(id: string, fingerprint: string): Promise<Machine> {
  return (await devFetch(`${ DEV_API }/me/machines/${ encodeURIComponent(id) }/pin`, { method: 'POST', body: JSON.stringify({ fingerprint }), timeoutMs: 60_000 }))?.machine;
}

/** Hand a machine's password to the person's agent pod: one that has never connected signs in with it from then on. It is in no answer. */
export async function setMachinePassword(id: string, password: string): Promise<void> {
  await devFetch(`${ DEV_API }/me/machines/${ encodeURIComponent(id) }/password`, { method: 'POST', body: JSON.stringify({ password }), timeoutMs: 30_000 });
}

/**
 * Connect once and say how it went: `{ state, detail, tools, at }`. `signIn` `key` takes one that has never connected
 * back to its key from a password it was given.
 */
export function checkMachine(id: string, signIn: 'key' | '' = ''): Promise<{ state: MachineState; detail: Json; tools: Machine['tools']; os: string; at: string }> {
  return devFetch(`${ DEV_API }/me/machines/${ encodeURIComponent(id) }/check`, { method: 'POST', body: JSON.stringify(signIn ? { signIn } : {}), timeoutMs: 60_000 });
}

/** A folder of a connected machine as it resolved it, and the names of the folders in it. */
export function readMachineFolders(id: string, folder: string): Promise<{ folder: string; folders: string[] }> {
  return devFetch(`${ DEV_API }/me/machines/${ encodeURIComponent(id) }/folders?folder=${ encodeURIComponent(folder) }`, { timeoutMs: 45_000 });
}

/** On a password machine, add the key to authorized_keys and try it alone: `{ signIn, accepted, publicKey }`. */
export function useKeyOnMachine(id: string): Promise<{ signIn: 'key' | 'password'; accepted: boolean; publicKey: string }> {
  return devFetch(`${ DEV_API }/me/machines/${ encodeURIComponent(id) }/use-key`, { method: 'POST', body: JSON.stringify({}), timeoutMs: 60_000 });
}

/** What a removal could not end: chats that stay in the person's conversations, by id, and the sentence that says so. */
export interface NotEnded {
  notEnded?: string[];
  said?: string;
}

/** Remove one and its workspaces: `{ removed, authorizedKeysComment }`, the comment of the line to take out by hand. */
export function removeMachine(id: string): Promise<{ removed: boolean; authorizedKeysComment?: string } & NotEnded> {
  return devFetch(`${ DEV_API }/me/machines/${ encodeURIComponent(id) }`, { method: 'DELETE', timeoutMs: 60_000 });
}

/** Make a workspace on a folder of a connected machine. */
export async function addMachineWorkspace(id: string, asked: { name: string; folder: string }): Promise<MachineWorkspaceRef & { machine: string }> {
  return (await devFetch(`${ DEV_API }/me/machines/${ encodeURIComponent(id) }/workspaces`, { method: 'POST', body: JSON.stringify(asked), timeoutMs: 60_000 }))?.workspace;
}

/** One machine workspace, its machine as it is now and its terminal tabs. */
export function readMachineWorkspace(name: string): Promise<MachineWorkspace> {
  return devFetch(`${ DEV_API }/me/machine-workspaces/${ encodeURIComponent(name) }`, { timeoutMs: 10_000 });
}

/** Remove a machine workspace: its chats and terminals stop, the folder stays. */
export function removeMachineWorkspace(name: string): Promise<{ removed: boolean } & NotEnded> {
  return devFetch(`${ DEV_API }/me/machine-workspaces/${ encodeURIComponent(name) }`, { method: 'DELETE', timeoutMs: 60_000 });
}

/** Open a terminal tab, `Terminal <n>` unless titled. */
export async function addMachineTerminal(name: string, title = ''): Promise<MachineTerminalTab> {
  return (await devFetch(`${ DEV_API }/me/machine-workspaces/${ encodeURIComponent(name) }/terminals`, { method: 'POST', body: JSON.stringify(title ? { title } : {}), timeoutMs: 30_000 }))?.terminal;
}

/** Retitle a terminal tab for every browser. */
export async function renameMachineTerminal(name: string, tab: string, title: string): Promise<MachineTerminalTab> {
  return (await devFetch(`${ DEV_API }/me/machine-workspaces/${ encodeURIComponent(name) }/terminals/${ encodeURIComponent(tab) }`, { method: 'PATCH', body: JSON.stringify({ title }), timeoutMs: 10_000 }))?.terminal;
}

/** Close a terminal tab: its tmux session on the machine ends. */
export function removeMachineTerminal(name: string, tab: string): Promise<{ removed: boolean }> {
  return devFetch(`${ DEV_API }/me/machine-workspaces/${ encodeURIComponent(name) }/terminals/${ encodeURIComponent(tab) }`, { method: 'DELETE', timeoutMs: 30_000 });
}

/** dev-api's route for a terminal tab's socket, with its size as the path's last segment (socket-ask.mjs). */
export function machineTerminalRoute(name: string, tab: string, size: { cols?: number; rows?: number } = {}): string {
  const query = new URLSearchParams();
  const cols = Math.floor(Number(size.cols) || 0);
  const rows = Math.floor(Number(size.rows) || 0);

  if (cols > 0 && rows > 0) {
    query.set('cols', String(cols));
    query.set('rows', String(rows));
  }
  const ask = socketAskSegment(query.toString());

  return `/me/machine-workspaces/${ encodeURIComponent(name) }/terminals/${ encodeURIComponent(tab) }/terminal${ ask ? `/${ ask }` : '' }`;
}

/**
 * The WebSocket a terminal tab opens: the `machine-terminal` stream through ui-aggregator-api, or dev-api's service
 * proxy (`road: 'dev-api'`) for an open that learned the aggregator is absent, as a conversation's terminal does. It
 * speaks a conversation terminal's protocol (terminal-socket.mjs).
 */
export function machineTerminalUrl(name: string, tab: string, size: { cols?: number; rows?: number } = {}, road: 'ui-aggregator-api' | 'dev-api' = 'ui-aggregator-api'): string {
  return uiAggStreamUrl('machine-terminal', machineTerminalRoute(name, tab, size), road, window.location.origin.replace(/^http/, 'ws'));
}
