// Machines (designs/machines/spec.md, revision 2; plan step B1): the person's SSH machines and the workspaces made on a
// folder of one, as dev-api keeps and answers them.
//
// A machine is a record and nothing else here: a ConfigMap `machine-<id>` in its person's `dev-u-<id>`, labeled
// `dev.rancher.io/kind=machine`, with its address, user, port, sign-in, public key and pinned host key. Its id is random
// and short and never its name, so a machine removed and added again under the same name never reuses a key, a
// password, a pin or a tmux session. A machine workspace is a ConfigMap `machine-workspace-<name>` beside it: the
// machine's id, the folder as the machine resolved it, and its terminal tabs. Not prefs, which the page may PATCH field
// by field, so a pin kept there could change without the person's confirm (spec 5.1).
//
// Only its person reaches one, as with a private workspace (private-workspaces.mjs): every record is read in the
// caller's own namespace, whoever the caller is, so another person's machine is a 404 and an administrator's lists hold
// none of anybody else's (D7). The key, the password and the connections are the person's agent pod's (agents-api,
// seed/agent/machine-ssh.mjs); this sends it the address with each call and keeps none of their secrets. A password
// passes through once, in the body of the page's own request, and is in no answer, log line or error said here.
//
// Who may call what (spec 5.4): the person's own agent pod lists the machines, reads a machine workspace and makes
// one; everything else that writes a machine is the page's alone, its terminal tabs too. A workspace's pod reaches none
// of it, with a proof or without: a member's command would act on the person's machine with their key or password.
//
// A machine's state is what its last check said, or what agents-api noticed since on its own (a master dropping, a
// retry that got through: `GET /machines/states`), whichever is newer (plan step B2, spec M11). The list reads both;
// it never connects.
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `machines` or `MACHINES_`.
import { personIdNamespace } from '../person-id.mjs';
import { ROUTE_STATUS } from './route-status.mjs';
import { machineNotEndedSaid, machineUnreachableSentence } from '../machine-words.mjs';
import { machinePathKept } from '../machine-paths.mjs';

/** The labels that list each kind of record. */
export const MACHINES_KIND = { key: 'dev.rancher.io/kind', value: 'machine' };
export const MACHINES_WORKSPACE_KIND = { key: 'dev.rancher.io/kind', value: 'machine-workspace' };
/** A machine's record is `machine-<id>`, a machine workspace's `machine-workspace-<name>`. */
export const MACHINES_PREFIX = 'machine-';
export const MACHINES_WORKSPACE_PREFIX = 'machine-workspace-';
/** A machine's states (plan section 3). `new` is not pinned; only `unreachable` is retried by itself, by agents-api. */
export const MACHINES_STATES = ['new', 'connecting', 'connected', 'key-refused', 'password-refused', 'host-key-changed', 'unreachable'];
/** Where a machine workspace's page is (the machine workspace route, plan step C1). */
export const MACHINES_PAGE = '/dashboard/dev/c/_/machine-workspaces/';
/** What a check may say a machine runs; '' for one checked before it was asked, which is not Windows. */
export const MACHINES_SYSTEMS = ['linux', 'macos', 'windows'];
/** The tools a check looks for. */
export const MACHINES_TOOLS = ['tmux', 'claude', 'agy'];

/**
 * Every machine route, and whether the person's own agent pod may call it (spec 5.4). server.mjs's table holds one
 * entry per row, each sent through machinesRight under its `op`; tests/machines-b1.test.mjs holds the two equal.
 */
export const MACHINES_ROUTES = [
  { method: 'GET', path: '/me/machines', op: 'list', agent: true },
  { method: 'POST', path: '/me/machines', op: 'add' },
  { method: 'POST', path: '/me/machines/{id}/scan', op: 'scan' },
  { method: 'POST', path: '/me/machines/{id}/pin', op: 'pin' },
  { method: 'POST', path: '/me/machines/{id}/password', op: 'password' },
  { method: 'POST', path: '/me/machines/{id}/check', op: 'check' },
  { method: 'POST', path: '/me/machines/{id}/use-key', op: 'useKey' },
  { method: 'DELETE', path: '/me/machines/{id}', op: 'remove' },
  { method: 'GET', path: '/me/machines/{id}/folders', op: 'folders' },
  { method: 'POST', path: '/me/machines/{id}/workspaces', op: 'workspaceAdd', agent: true },
  { method: 'GET', path: '/me/machine-workspaces/{name}', op: 'workspaceGet', agent: true },
  { method: 'DELETE', path: '/me/machine-workspaces/{name}', op: 'workspaceRemove' },
  { method: 'POST', path: '/me/machine-workspaces/{name}/terminals', op: 'terminalAdd' },
  { method: 'PATCH', path: '/me/machine-workspaces/{name}/terminals/{tab}', op: 'terminalRename' },
  { method: 'DELETE', path: '/me/machine-workspaces/{name}/terminals/{tab}', op: 'terminalRemove' },
  // A WebSocket (server.mjs, serveMachineTerminal); as a plain GET it is a 426 once the tab is found to be the caller's.
  { method: 'GET', path: '/me/machine-workspaces/{name}/terminals/{tab}/terminal', op: 'terminal' },
];

/**
 * Starting a chat in a machine workspace (`POST /conversations` with `machineWorkspace`, plan step B3): not a route of its
 * own, so not in MACHINES_ROUTES, but under the same rights as one the person's own agent pod may call.
 */
export const MACHINES_CHAT = { op: 'chat', agent: true };

/** What agents-api says in `X-State-Features` once it serves `/machines/*` (seed/agent/state-api.mjs, step A1). */
export const MACHINES_FEATURE = 'machines';

/** What it says once it answers `/machines/terminal-panes`, what each terminal tab's panes are running (spec T5). */
export const MACHINES_PANES_FEATURE = 'machine-panes';

/** A pane's command that is the shell itself rather than something run in it; a login shell may say `-bash`. */
const MACHINES_SHELLS = new Set(['sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'mksh', 'tcsh', 'csh', 'ash']);

/**
 * Whether a terminal tab has something other than its shell running (spec T5, so Close asks first): `commands` is
 * each of its tmux panes' current command, as agents-api reads them, by the program's name (any arguments or path
 * after or before it are not the name). null when that says nothing: no tmux on the machine, no such session, or an
 * answer that is not a list.
 */
export function machinesRunning(commands) {
  if (!Array.isArray(commands) || !commands.length) {
    return null;
  }

  return commands.some((command) => !MACHINES_SHELLS.has(String(command).trim().split(/\s+/)[0].split('/').pop().replace(/^-/, '')));
}

/**
 * How long dev-api waits on each of agents-api's machine writes: the time agents-api gives the route
 * (seed/agent/state-api.mjs's table) and 5 s more, so a machine that is slow to answer over SSH is agents-api's
 * `unreachable` rather than a 503 from here. A route it gives no time of its own is under agents-api.mjs's default.
 */
export const MACHINES_AGENT_MS = {
  '/machines/scan':         35_000,
  '/machines/check':        45_000,
  '/machines/use-key':      55_000,
  '/machines/folder':       45_000,
  '/machines/remove':       55_000,
  '/machines/terminal-end': 45_000,
};

/**
 * How long a check that began counts as running: dev-api waits no longer than this on agents-api's answer, so a check
 * whose process went away before it wrote one is no longer `connecting` after it (designs/machines/checks.md, N2).
 */
const MACHINES_CHECKING_MS = MACHINES_AGENT_MS['/machines/check'] + 5_000;

/** How many terminal tabs one machine workspace keeps: each is a tmux session on the person's machine, kept running. */
export const MACHINES_TERMINALS_MAX = 40;

/** Random and short: ten of [a-z0-9], so `wb-<id>-<tab>` and the pod's control socket path stay short. */
const MACHINES_ID = /^[a-z0-9]{10}$/;
/** What the person calls the machine: a word the agent can match their words against. */
const MACHINES_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
/** A host name or IPv4 address, or an IPv6 address; never a leading `-`, which ssh would read as an option. */
const MACHINES_HOST = /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*|[0-9A-Fa-f]{0,4}(?::[0-9A-Fa-f]{0,4}){2,7})$/;
/** A user name, which ssh takes as the login; never a leading `-`. Windows has names with a space, and `corp\dev` or `dev@corp.example`. */
const MACHINES_USER = /^[A-Za-z_](?:[A-Za-z0-9_. @\\-]{0,62}[A-Za-z0-9_.-])?$/;
/** A machine workspace's name, as a workspace's: a Kubernetes name that also fits the conversation id's `m-<name>`. */
const MACHINES_WORKSPACE_NAME = /^[a-z0-9]([-a-z0-9]{0,38}[a-z0-9])?$/;
/** What ssh-keygen -lf prints for a key. */
const MACHINES_FINGERPRINT = /^SHA256:[A-Za-z0-9+/]{43}=?$/;
/** A terminal tab's id. */
const MACHINES_TAB = /^[a-z0-9]{1,16}$/;

function machinesFail(status, message, extra = {}) {
  return Object.assign(new Error(message), { status }, extra);
}

/** `body` with the status the route answers it with (route-status.mjs). */
function machinesAnswer(status, body) {
  return Object.assign(body, { [ROUTE_STATUS]: status });
}

/** A record's JSON field, or null for none or one that does not read. */
function machinesJson(text) {
  try {
    const value = JSON.parse(String(text || ''));

    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

/** The id, or '' for one that is not a machine's. */
export function machinesId(id) {
  const text = String(id ?? '');

  return MACHINES_ID.test(text) ? text : '';
}

/** The name, or '' for one that is not a machine workspace's. */
export function machinesWorkspaceName(name) {
  const text = String(name ?? '');

  return MACHINES_WORKSPACE_NAME.test(text) ? text : '';
}

/**
 * The machine workspace a `POST /conversations` body asks for (`machineWorkspace`), '' for none; a 400 for a name that
 * is not one, or for a body that names a workspace or a private workspace beside it (plan section 3).
 */
export function machinesChatAsked(body) {
  const asked = body && typeof body === 'object' ? body.machineWorkspace : undefined;

  if (asked === undefined || asked === null || asked === '') {
    return '';
  }
  const name = typeof asked === 'string' ? machinesWorkspaceName(asked) : '';

  if (!name) {
    throw machinesFail(400, `"${ String(asked).slice(0, 60) }" is not a machine workspace's name.`);
  }
  if (body.workspace || body.private) {
    throw machinesFail(400, 'A conversation is a workspace\'s, a private workspace\'s or a machine workspace\'s: only one of them.');
  }

  return name;
}

/** Whose agent that body asks for on the machine (`machineAgent`): `workbench`, `machine`, or '' for its CLI's own. */
export function machinesAgentAsked(body) {
  const asked = body?.machineAgent ?? '';

  if (!['', 'workbench', 'machine'].includes(asked) || (asked && !machinesChatAsked(body))) {
    throw machinesFail(400, '"machineAgent" is "workbench" or "machine", with a machineWorkspace.');
  }

  return asked;
}

/**
 * Whether `id` is a chat of machine workspace `name` as agents-api makes one: `m-<name>[_<location>]-<n>`. Asked by
 * name, never by prefix: `m-lab-` is also the start of workspace `lab-2`'s ids.
 */
export function machinesOwnsId(name, id) {
  const text = String(id || '');
  const base = `m-${ name }`;

  return !!machinesWorkspaceName(name) && text.startsWith(base) && /^(_[a-z0-9]([a-z0-9-]*[a-z0-9])?)?-\d+$/.test(text.slice(base.length));
}

/** A machine workspace's page. */
export function machinesWorkspaceUrl(name) {
  return `${ MACHINES_PAGE }${ name }`;
}

/**
 * What `POST /me/machines` asks for, checked: `{ name, host, port, user, signIn }`, the port 22 unless given. A 400
 * that says which field is not what it should be.
 */
export function machinesAsked(body) {
  const asked = body && typeof body === 'object' ? body : {};
  const name = String(asked.name ?? '').trim();
  const host = String(asked.host ?? '').trim();
  const user = String(asked.user ?? '').trim();
  const port = asked.port === undefined || asked.port === null || asked.port === '' ? 22 : Number(asked.port);

  if (!MACHINES_NAME.test(name)) {
    throw machinesFail(400, 'A machine\'s name is up to 63 letters, digits, dots, dashes and underscores, starting with a letter or digit.');
  }
  if (!MACHINES_HOST.test(host) || host.length > 253) {
    throw machinesFail(400, `"${ host.slice(0, 80) }" is not a host name or an address.`);
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw machinesFail(400, 'The port is a number from 1 to 65535.');
  }
  if (!MACHINES_USER.test(user)) {
    throw machinesFail(400, `"${ user.slice(0, 40) }" is not a user name on a machine.`);
  }
  if (asked.signIn !== 'key' && asked.signIn !== 'password') {
    throw machinesFail(400, 'signIn is `key` or `password`.');
  }

  return {
    name, host, port, user, signIn: asked.signIn,
  };
}

/**
 * The folder a machine workspace is asked for, as the person or the agent wrote it: absolute, or from the user's home
 * (`~` or `~/...`), or as Windows writes either, which is kept as `/c/...` (machine-paths.mjs). The machine resolves
 * it; this only refuses what no folder can be.
 */
export function machinesFolderAsked(folder) {
  const text = machinePathKept(String(folder ?? ''));

  // A control character would end the line it is sent on, or hide what it names.
  if (!text || text.length > 1024 || /[\x00-\x1f\x7f]/.test(text) || !/^(?:\/|~$|~\/)/.test(text)) {
    throw machinesFail(400, 'A folder is a path from / or from ~/, such as ~/home-server, or on Windows from a drive, such as C:\\Users.');
  }

  return text;
}

/** The machine record for `userId`, or null for a user or an id that is not one. */
export function machinesBody(userId, id, asked, { publicKey = '', at = new Date().toISOString() } = {}) {
  const namespace = personIdNamespace(String(userId || ''));

  if (!namespace || !machinesId(id)) {
    return null;
  }

  return {
    apiVersion: 'v1',
    kind:       'ConfigMap',
    metadata:   {
      namespace,
      name:   `${ MACHINES_PREFIX }${ id }`,
      labels: { [MACHINES_KIND.key]: MACHINES_KIND.value, 'app.kubernetes.io/managed-by': 'dev-api' },
    },
    data: {
      id, name: asked.name, host: asked.host, port: String(asked.port), user: asked.user, signIn: asked.signIn, publicKey, pinned: '', check: '', adding: 'true', made: at,
    },
  };
}

/** The machine workspace record of `name` for `userId`, on machine `machine`, at `folder` as the machine resolved it. */
export function machinesWorkspaceBody(userId, name, machine, folder, at = new Date().toISOString()) {
  const namespace = personIdNamespace(String(userId || ''));

  if (!namespace || !machinesWorkspaceName(name) || !machinesId(machine)) {
    return null;
  }

  return {
    apiVersion: 'v1',
    kind:       'ConfigMap',
    metadata:   {
      namespace,
      name:   `${ MACHINES_WORKSPACE_PREFIX }${ name }`,
      labels: { [MACHINES_WORKSPACE_KIND.key]: MACHINES_WORKSPACE_KIND.value, 'app.kubernetes.io/managed-by': 'dev-api' },
    },
    data: {
      name, machine, folder, made: at, terminals: '[]',
    },
  };
}

/** Where `userId`'s records of `kind` are listed: their own namespace, by the label. '' for someone with no namespace. */
export function machinesListPath(userId, kind = MACHINES_KIND) {
  const namespace = personIdNamespace(String(userId || ''));

  return namespace ? `/api/v1/namespaces/${ namespace }/configmaps?labelSelector=${ encodeURIComponent(`${ kind.key }=${ kind.value }`) }` : '';
}

/** Where one record of `userId`'s is: `machine-<id>` or `machine-workspace-<name>`. '' for someone with no namespace. */
export function machinesRecordPath(userId, record) {
  const namespace = personIdNamespace(String(userId || ''));

  return namespace ? `/api/v1/namespaces/${ namespace }/configmaps/${ record }` : '';
}

/** Only records in `userId`'s own namespace, with `kind`'s label: anything else in a list is nobody's here. */
function machinesOwnRecords(items, userId, kind) {
  const namespace = personIdNamespace(String(userId || ''));

  return namespace ? (items || []).filter((c) => c?.metadata?.namespace === namespace && c.metadata.labels?.[kind.key] === kind.value) : [];
}

/**
 * What a check said about each tool: its version, false where it looked and did not find it, and null where it did not
 * look: before any check, and after one that never signed in (agents-api's NO_TOOLS), which the card must not say is
 * "Not found".
 */
function machinesTools(raw) {
  return Object.fromEntries(MACHINES_TOOLS.map((tool) => {
    const value = raw?.[tool];

    if (value === false) {
      return [tool, false];
    }
    if (typeof value !== 'string') {
      return [tool, null];
    }

    return [tool, value && !/^not found$/i.test(value) ? value.slice(0, 120) : false];
  }));
}

/** What a check, or a scan, said the machine runs. */
const machinesOs = (raw) => (MACHINES_SYSTEMS.includes(raw?.os) ? raw.os : '');
/** What a machine runs: its last check's word, or until there is one, its SSH server's when its key was read. */
const machinesRuns = (machine) => machinesOs(machine.check) || machinesOs(machine.pinned);

/** A state's detail as agents-api gave it, kept to a few short plain values: what failed, the fingerprints, the prompt. */
function machinesDetail(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }

  return Object.fromEntries(Object.entries(raw).filter(([key, value]) => /^[A-Za-z]{1,32}$/.test(key) && ['string', 'number', 'boolean'].includes(typeof value))
    .slice(0, 12).map(([key, value]) => [key, typeof value === 'string' ? value.slice(0, 300) : value]));
}

/**
 * A record as a machine: `{ id, name, host, port, user, signIn, publicKey?, pinned, check, made }`, or null for one
 * that is not a machine's (named for an id it does not hold).
 */
function machinesRecord(c) {
  const d = c?.data || {};
  const id = machinesId(d.id);

  if (!id || c.metadata?.name !== `${ MACHINES_PREFIX }${ id }`) {
    return null;
  }
  const pinned = machinesJson(d.pinned);

  return {
    id,
    name:      String(d.name || ''),
    host:      String(d.host || ''),
    port:      Number(d.port) || 22,
    user:      String(d.user || ''),
    signIn:    d.signIn === 'password' ? 'password' : 'key',
    publicKey: String(d.publicKey || ''),
    pinned:    pinned && MACHINES_FINGERPRINT.test(String(pinned.fingerprint || '')) ? {
      type: String(pinned.type || ''), key: String(pinned.key || ''), fingerprint: String(pinned.fingerprint), at: String(pinned.at || ''), os: machinesOs(pinned),
    } : null,
    check:     machinesJson(d.check),
    // When a check began that has not answered yet, or ''.
    checking:  String(d.checking || ''),
    // Until it first signs in: how it signs in is still being found out, and a refusal is a step of adding it.
    adding:    d.adding === 'true',
    made:      String(d.made || ''),
  };
}

/** A record as a machine workspace: `{ name, machine, folder, made, terminals }`, or null for one that is not one. */
function machinesWorkspaceRecord(c) {
  const d = c?.data || {};
  const name = machinesWorkspaceName(d.name);
  const terminals = machinesJson(d.terminals);

  if (!name || c.metadata?.name !== `${ MACHINES_WORKSPACE_PREFIX }${ name }` || !machinesId(d.machine)) {
    return null;
  }

  return {
    name,
    machine:   d.machine,
    folder:    String(d.folder || ''),
    made:      String(d.made || ''),
    terminals: (Array.isArray(terminals) ? terminals : []).filter((t) => MACHINES_TAB.test(String(t?.tab || '')))
      .map((t) => ({ tab: String(t.tab), title: String(t.title || '').slice(0, 80), made: String(t.made || '') })),
  };
}

/** When `text` was, in ms, or 0 for none. */
const machinesWhen = (text) => Date.parse(String(text || '')) || 0;

/**
 * A machine's state now (plan section 3) at `at`: `new` until its host key is pinned, then what its last check said.
 * Before the first, `connecting` only while a check is running; with none running it is still `new`, pin kept, so
 * the card's Finish adding goes on at the sign-in rather than the machine waiting on a check nothing will start
 * (an add sheet closed after the pin, or Use a key instead's record before its check). `live` is what agents-api says of it now (`GET /machines/states`, `{ state, detail,
 * since }`), which is used when it began after that check and after the pin: a state about an older key or an older
 * check is not this machine's now. A GET never connects: a refusal is the person's to try again (R5).
 *
 * A machine still being added that refused a sign-in is `new`, with the refusal's detail (the methods it takes): Add a
 * machine tries the key first, as ssh does, so every machine that wants a password refuses once before it is asked for,
 * and that is not a problem for the footer to turn red over.
 */
export function machinesState(machine, live = null, at = Date.now()) {
  const said = machinesStateSaid(machine, live, at);

  return machine?.adding && /^(key|password)-refused$/.test(said.state) ? { state: 'new', detail: said.detail } : said;
}

function machinesStateSaid(machine, live, at) {
  if (!machine?.pinned) {
    return { state: 'new', detail: {} };
  }
  const check = machine.check;
  const known = check && MACHINES_STATES.includes(check.state) && check.state !== 'new';
  const since = machinesWhen(live?.since);

  if (MACHINES_STATES.includes(live?.state) && live.state !== 'new' && since > Math.max(known ? machinesWhen(check.at) : 0, machinesWhen(machine.pinned.at))) {
    return { state: live.state, detail: machinesDetail(live.detail) };
  }

  if (known) {
    return { state: check.state, detail: machinesDetail(check.detail) };
  }

  return { state: at - machinesWhen(machine.checking) < MACHINES_CHECKING_MS ? 'connecting' : 'new', detail: {} };
}

/** The CLIs a machine chat runs: all `signedOut` may name. */
const MACHINES_CLIS = ['claude', 'agy'];

/**
 * The CLIs agents-api says are signed out on the machine: the last chat turn there ended for want of their sign-in (C3).
 * That is not a connection state, so the check's newer-than rule does not apply; a turn that goes through clears it.
 */
export function machinesSignedOut(live) {
  const said = Array.isArray(live?.signedOut) ? live.signedOut : [];

  return MACHINES_CLIS.filter((cli) => said.includes(cli));
}

/** A machine workspace as it is answered. */
function machinesWorkspaceView(w) {
  return {
    name: w.name, machine: w.machine, folder: w.folder, made: w.made, url: machinesWorkspaceUrl(w.name),
  };
}

/** A machine as it is answered: no secret of any kind, and the pinned host key by its type and fingerprint alone. */
function machinesView(machine, workspaces = [], live = null, at = Date.now()) {
  const { state, detail } = machinesState(machine, live, at);

  return {
    id:        machine.id,
    name:      machine.name,
    host:      machine.host,
    port:      machine.port,
    user:      machine.user,
    signIn:    machine.signIn,
    ...(machine.publicKey ? { publicKey: machine.publicKey } : {}),
    pinned:    machine.pinned ? { type: machine.pinned.type, fingerprint: machine.pinned.fingerprint } : null,
    state,
    detail,
    os:        machinesRuns(machine),
    tools:     machinesTools(machine.check?.tools),
    signedOut: machinesSignedOut(live),
    // When it was added: the footer lists machines in that order (designs/machines/screens-s1.md, section 2).
    made:      machine.made,
    workspaces: workspaces.filter((w) => w.machine === machine.id).map(({
      name, folder, made,
    }) => ({
      name, folder, made, url: machinesWorkspaceUrl(name),
    })),
  };
}

/** Whether `items` holds a record of `userId`'s machines at all: the states are asked for only then. */
function machinesAny(items, userId) {
  return machinesOwnRecords(items, userId, MACHINES_KIND).some((c) => machinesRecord(c));
}

/**
 * `userId`'s machines, by name, each with its workspaces, from the two lists of ConfigMaps. Only records in their own
 * namespace with their kind's label, named for what they hold. `states` is agents-api's, by machine id.
 */
export function machinesList(items, workspaceItems, userId, states = {}, at = Date.now()) {
  const workspaces = machinesWorkspaceList(workspaceItems, userId);
  const live = states && typeof states === 'object' ? states : {};

  return machinesOwnRecords(items, userId, MACHINES_KIND).map(machinesRecord).filter(Boolean)
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    .map((machine) => machinesView(machine, workspaces, Object.hasOwn(live, machine.id) ? live[machine.id] : null, at));
}

/**
 * Whether `machines`, as answered, are all that is on record, going by every ConfigMap in the person's namespace (`items`).
 * One that does not read, as a newer version's or one edited by hand, is on record all the same: its name or its label
 * is enough. False when `items` is no list.
 */
export function machinesWhole(items, machines) {
  const listed = new Set(machines.map((m) => `${ MACHINES_PREFIX }${ m.id }`));

  return Array.isArray(items) && items.every((c) => {
    const name = String(c?.metadata?.name || '');
    const machine = c?.metadata?.labels?.[MACHINES_KIND.key] === MACHINES_KIND.value || (name.startsWith(MACHINES_PREFIX) && machinesId(name.slice(MACHINES_PREFIX.length)));

    return !!name && (!machine || listed.has(name));
  });
}

/** `userId`'s machine workspaces, by name, `[{ name, machine, folder, made, terminals }]`. */
export function machinesWorkspaceList(items, userId) {
  return machinesOwnRecords(items, userId, MACHINES_WORKSPACE_KIND).map(machinesWorkspaceRecord).filter(Boolean)
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * Whether a caller of class `callerClass` may call route `op` (spec 5.4, W2): the page always; the person's own agent
 * pod for the three routes marked `agent`; nobody else, a workspace's pod least of all. A 403 otherwise.
 */
export function machinesRight(callerClass, op) {
  const route = op === MACHINES_CHAT.op ? MACHINES_CHAT : MACHINES_ROUTES.find((r) => r.op === op);

  if (!route) {
    throw machinesFail(404, 'No such path.');
  }
  if (callerClass === 'person' || (callerClass === 'agent' && route.agent)) {
    return route;
  }
  if (callerClass === 'agent') {
    throw machinesFail(403, 'Adding, removing and signing in to a machine are the person\'s own, from the footer\'s list beside the Ranchers.');
  }
  if (callerClass === 'workspace') {
    throw machinesFail(403, 'A workspace\'s pod cannot reach the person\'s machines: they are signed in to with the person\'s own key or password.');
  }
  throw machinesFail(403, 'Only the person, on their page or from their own agent pod, reaches their machines.');
}

/**
 * The routes, over a cluster and the caller's agents-api handed in. Each takes `who`, `{ userId, agents }`: whose
 * namespace the records are read in, and their own pod's agents-api client (`agents()`, its `write(path, body)`).
 * `k8s(path, init)` is server.mjs's; `randomId()` makes a machine's id.
 */
export function machinesService({ k8s, randomId, now = () => new Date().toISOString() }) {
  const absent = (e) => (e?.status === 404 ? null : Promise.reject(e));
  /** One of agents-api's machine writes, waited on as long as MACHINES_AGENT_MS says. */
  const agent = (who, route, body) => who.agents().write(route, body, MACHINES_AGENT_MS[route] ? { timeoutMs: MACHINES_AGENT_MS[route] } : undefined);

  async function records(who, kind) {
    const listPath = machinesListPath(who.userId, kind);

    return listPath ? (await k8s(listPath))?.items || [] : [];
  }

  /** The name and labels of every ConfigMap in the caller's namespace, whatever they hold; not a list when that is not the answer. */
  async function everyRecord(who) {
    const listPath = machinesListPath(who.userId).split('?')[0];

    return listPath ? (await k8s(listPath, { headers: { accept: 'application/json;as=PartialObjectMetadataList;g=meta.k8s.io;v=v1' } }))?.items : null;
  }

  /** The caller's machine `id`, or a 404 that says nothing of anyone else's. */
  async function machineOf(who, id) {
    const own = machinesId(id);
    const at = own && machinesRecordPath(who.userId, `${ MACHINES_PREFIX }${ own }`);
    const found = at ? await k8s(at).catch(absent) : null;
    const machine = found && machinesOwnRecords([found], who.userId, MACHINES_KIND).length ? machinesRecord(found) : null;

    if (!machine) {
      throw machinesFail(404, `You have no machine ${ String(id ?? '').slice(0, 63) }.`);
    }

    return machine;
  }

  /** The caller's machine workspace `name` with the record it was read from (`raw`, for its resourceVersion), or a 404. */
  async function workspaceRawOf(who, name) {
    const own = machinesWorkspaceName(name);
    const at = own && machinesRecordPath(who.userId, `${ MACHINES_WORKSPACE_PREFIX }${ own }`);
    const raw = at ? await k8s(at).catch(absent) : null;
    const workspace = raw ? machinesWorkspaceList([raw], who.userId)[0] : null;

    if (!workspace) {
      throw machinesFail(404, `You have no machine workspace called ${ String(name ?? '').slice(0, 40) }.`);
    }

    return { raw, workspace };
  }

  /** The caller's machine workspace `name`, or a 404. */
  const workspaceOf = async(who, name) => (await workspaceRawOf(who, name)).workspace;
  /** The chats of these machine workspaces in the caller's own pod's list (`who.conversations()`, their ids). */
  const chatsOf = (who, names) => (who.conversations?.() || []).filter((id) => names.some((name) => machinesOwnsId(name, id)));

  /**
   * Its chats ended by agents-api's own end (M9, W6), resting ones too, so nothing in the person's conversations names
   * a workspace or a machine that is gone. One that will not end does not keep what is being removed: the answer names
   * it, for the shell's notice to try again (machine-notice.mjs). The pages are told of the ones that went.
   */
  async function endChats(who, chats) {
    const ended = await Promise.all(chats.map((id) => agent(who, '/conversations/end', { id }).then((said) => said?.ok === true, () => false)));
    const kept = chats.filter((id, i) => !ended[i]);

    who.ended?.(chats.filter((id, i) => ended[i]));

    return kept.length ? { notEnded: kept, said: machineNotEndedSaid(kept.length) } : {};
  }

  /** The record's data changed by `data`, as a merge patch (server.mjs's k8s sends a PATCH as one). */
  function patch(who, machine, data) {
    return k8s(machinesRecordPath(who.userId, `${ MACHINES_PREFIX }${ machine.id }`), { method: 'PATCH', body: JSON.stringify({ data }) });
  }

  /** What agents-api needs of a machine with every call: where it is and how it signs in. */
  const where = (machine) => ({
    id: machine.id, host: machine.host, port: machine.port, user: machine.user, signIn: machine.signIn,
  });

  /** Nothing is sent to a machine before its host key is pinned (M3), not a key and not a password. */
  function pinnedFirst(machine) {
    if (!machine.pinned) {
      throw machinesFail(409, `Confirm ${ machine.name }'s fingerprint first: nothing is sent to a machine before its host key is pinned.`);
    }
  }

  /** The key's line for authorized_keys, the same however often it is asked; anything else could not be pasted there. */
  async function keyLineOf(who, id, name) {
    const publicKey = String((await agent(who, '/machines/key', { id, name }))?.publicKey || '');

    if (!/^ssh-[a-z0-9-]+ [A-Za-z0-9+/=]+ \S+$/.test(publicKey) || publicKey.length > 2000) {
      throw machinesFail(502, 'The agent pod made no key that reads as a public key.');
    }

    return publicKey;
  }

  /**
   * `folder` as a connected machine has it: `{ folder, folders }`, its absolute path and, with `list`, the names of the
   * folders in it. A 409 for one that is not connected, a 400 for a folder it does not have.
   */
  async function folderOn(who, machine, folder, list = false) {
    const { state } = machinesState(machine);
    const none = () => machinesFail(400, `No folder ${ folder } on ${ machine.name }.`);
    let said;

    if (state !== 'connected') {
      throw machinesFail(409, `${ machine.name } is ${ state }, not connected: its card in the footer's list says what to do.`, { state });
    }
    try {
      said = await agent(who, '/machines/folder', { ...where(machine), folder, ...(list ? { list } : {}) });
    } catch (e) {
      // agents-api's own refusal of a folder that is not there, or not a directory (its 422).
      throw e?.status === 422 || e?.answer?.missing === true ? none() : e;
    }
    const resolved = String(said?.folder || '');

    if (!resolved.startsWith('/') || /[\x00-\x1f\x7f]/.test(resolved)) {
      throw none();
    }

    return { folder: resolved, folders: (Array.isArray(said.folders) ? said.folders : []).map(String).filter((name) => name && !/[\x00-\x1f\x7f/]/.test(name)) };
  }

  async function workspacesOf(who, machine) {
    return machinesWorkspaceList(await records(who, MACHINES_WORKSPACE_KIND), who.userId).filter((w) => w.machine === machine.id);
  }

  /**
   * What agents-api says of each machine now, by id, or {} when it cannot say: a list answers from the records then,
   * as before the overlay, rather than failing. Asked for briefly, since the footer reads the list every few seconds.
   * Only of an agents-api that says it has machines (its `X-State-Features`): one without the route answers 404, which
   * agents-api.mjs takes as a stale process to restart, and a list read every few seconds would keep restarting it.
   */
  async function statesOf(who) {
    const client = who.agents();

    if (!client.hasFeature?.(MACHINES_FEATURE)) {
      return {};
    }
    try {
      const said = await client.call('/machines/states', { timeoutMs: 3_000 });

      return said?.states && typeof said.states === 'object' ? said.states : {};
    } catch {
      return {};
    }
  }

  /**
   * Each of `terminals`' tmux panes' commands, by session (agents-api's /machines/terminal-panes, spec T5): only of a
   * connected machine, which agents-api asks over a connection it already holds, and only of an agents-api that says
   * it can (an older one's 404 would read as a stale process to restart, every few seconds a page watches). {} when it
   * cannot say, so the page reads as before rather than failing.
   */
  async function panesOf(who, machine, state, terminals) {
    if (state !== 'connected' || !terminals.length || !who.agents().hasFeature?.(MACHINES_PANES_FEATURE)) {
      return {};
    }
    try {
      const said = await agent(who, '/machines/terminal-panes', { id: machine.id, sessions: terminals.map((t) => `wb-${ machine.id }-${ t.tab }`) });

      return said?.panes || {};
    } catch {
      return {};
    }
  }

  /**
   * The host key `machine` offers now (agents-api's /machines/scan). One the agent pod could not reach (its 422 with
   * `unreachable`) is a 502 in section 1's words, "No answer from home.lan: timed out.", which Add a machine says as
   * it is: the page's error carries a message and its status, not the pod's `why`.
   */
  async function offeredBy(who, machine) {
    let offered;

    try {
      offered = await agent(who, '/machines/scan', { id: machine.id, host: machine.host, port: machine.port });
    } catch (e) {
      if (e?.answer?.unreachable === true) {
        throw machinesFail(502, machineUnreachableSentence({ ...machine, detail: { why: String(e.answer.why || '') } }));
      }
      throw e;
    }
    if (!MACHINES_FINGERPRINT.test(String(offered?.fingerprint || '')) || !offered?.type || !offered?.key) {
      throw machinesFail(502, `${ machine.host } offered no host key the agent pod could read.`);
    }

    return offered;
  }

  /**
   * The workspace's terminal tabs changed by `change(terminals, raw)`, which answers the new list and anything to say
   * back; written only over the record it read (its resourceVersion), and read again when another write got in first,
   * so two tabs opened at once are both kept.
   */
  async function terminalsChanged(who, name, change) {
    for (let tries = 0; ; tries++) {
      const { raw, workspace } = await workspaceRawOf(who, name);
      const { terminals, data = {}, answer } = await change(workspace, raw);

      try {
        await k8s(machinesRecordPath(who.userId, `${ MACHINES_WORKSPACE_PREFIX }${ workspace.name }`), {
          method: 'PATCH',
          body:   JSON.stringify({ metadata: { resourceVersion: raw.metadata?.resourceVersion }, data: { ...data, terminals: JSON.stringify(terminals) } }),
        });

        return answer;
      } catch (e) {
        if (e?.status !== 409 || tries >= 4) {
          throw e;
        }
      }
    }
  }

  /** A terminal tab's title as given: one line, short; '' for none. */
  const titled = (title) => String(title ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 80);

  /** The caller's tab `tab` of workspace `workspace`, or a 404. */
  function tabOf(workspace, tab) {
    const found = workspace.terminals.find((t) => t.tab === String(tab ?? ''));

    if (!found) {
      throw machinesFail(404, `${ workspace.name } has no terminal ${ String(tab ?? '').slice(0, 16) }.`);
    }

    return found;
  }

  function view(machine, workspaces = []) {
    return machinesView(machine, workspaces);
  }

  return {
    /** With `whole`, it says too whether that is every machine on record: agents-api asks before it deletes a key (machine-ssh.mjs, tidy). */
    async list(who, whole = false) {
      const [items, workspaceItems, every] = await Promise.all([records(who, MACHINES_KIND), records(who, MACHINES_WORKSPACE_KIND), whole ? everyRecord(who) : null]);
      // A person with no machine has nothing for agents-api to say: their pod is not asked.
      const states = machinesAny(items, who.userId) ? await statesOf(who) : {};

      const machines = machinesList(items, workspaceItems, who.userId, states, machinesWhen(now()));

      return { machines, ...(whole ? { whole: machinesWhole(every, machines) } : {}) };
    },

    async add(who, body) {
      const asked = machinesAsked(body);
      const id = machinesId(randomId());

      if (!id || !personIdNamespace(String(who.userId || ''))) {
        throw machinesFail(500, 'No machine id could be made.');
      }
      // Its name is what the person, the footer and the agent call it by: two of one name could not be told apart.
      const taken = machinesOwnRecords(await records(who, MACHINES_KIND), who.userId, MACHINES_KIND).some((c) => machinesRecord(c)?.name === asked.name);

      if (taken) {
        throw machinesFail(409, `You already have a machine called ${ asked.name }.`);
      }
      const publicKey = asked.signIn === 'key' ? await keyLineOf(who, id, asked.name) : '';
      const record = machinesBody(who.userId, id, asked, { publicKey, at: now() });

      await k8s(`/api/v1/namespaces/${ record.metadata.namespace }/configmaps`, { method: 'POST', body: JSON.stringify(record) });

      return machinesAnswer(201, { machine: view(machinesRecord(record)) });
    },

    async scan(who, id) {
      const offered = await offeredBy(who, await machineOf(who, id));

      return { type: String(offered.type), fingerprint: String(offered.fingerprint), os: machinesOs(offered) };
    },

    /** Pins what the machine offers now, only when it is what the person confirmed (M4); else 409, and nothing pinned. */
    async pin(who, id, body) {
      const machine = await machineOf(who, id);
      const confirmed = String(body?.fingerprint ?? '');
      const offered = await offeredBy(who, machine);

      if (offered.fingerprint !== confirmed) {
        throw machinesFail(409, `${ machine.name } now offers ${ offered.fingerprint }, not the fingerprint you confirmed: compare them again before you trust it.`);
      }
      const os = machinesOs(offered);
      const pinned = {
        type: String(offered.type), key: String(offered.key), fingerprint: String(offered.fingerprint), ...(os ? { os } : {}),
      };

      await agent(who, '/machines/pin', {
        id: machine.id, host: machine.host, port: machine.port, type: pinned.type, key: pinned.key,
      });
      // A new pin is a new machine as far as signing in goes: what the last check said was about the old key.
      await patch(who, machine, { pinned: JSON.stringify({ ...pinned, at: now() }), check: '' });

      return { machine: view({ ...machine, pinned, check: null }, await workspacesOf(who, machine)) };
    },

    /**
     * The password, to the pod's two copies and no further. Nothing of it is said here: an error from agents-api is
     * answered with the password taken out of its words, and none of it is logged. A machine still being added that
     * was tried with the key signs in with the password from here on; its key line, never taken there, goes from the
     * record, so nothing says the machine refused a key the person never gave it.
     */
    async password(who, id, body) {
      const machine = await machineOf(who, id);
      const password = body?.password;

      pinnedFirst(machine);
      if (machine.signIn !== 'password' && !machine.adding) {
        throw machinesFail(409, `${ machine.name } signs in with a key, not a password.`);
      }
      // A line break would end the askpass helper's answer early; a password is one line.
      if (typeof password !== 'string' || !password || password.length > 4096 || /[\r\n\0]/.test(password)) {
        throw machinesFail(400, 'A password is one line of up to 4096 characters.');
      }
      try {
        await agent(who, '/machines/password', { id: machine.id, password });
      } catch (e) {
        throw machinesFail(Number(e?.status) || 502, String(e?.message || 'The agent pod did not keep the password.').split(password).join('[password]'));
      }
      if (machine.signIn !== 'password') {
        await patch(who, machine, { signIn: 'password', publicKey: '', check: '' });
      }

      return machinesAnswer(204, {});
    },

    /** Connect once. `{ signIn: 'key' }` takes a machine still being added back to the key from a password it was given. */
    async check(who, id, body) {
      let machine = await machineOf(who, id);

      pinnedFirst(machine);
      if (body?.signIn === 'key' && machine.signIn !== 'key') {
        if (!machine.adding) {
          throw machinesFail(409, `${ machine.name } signs in with a password: "Use a key instead" on its card moves it to a key.`);
        }
        machine = { ...machine, signIn: 'key', publicKey: await keyLineOf(who, machine.id, machine.name) };
        await patch(who, machine, { signIn: 'key', publicKey: machine.publicKey, check: '' });
      }
      // Recorded, so every reader (another tab, another dev-api) says `connecting` for as long as this one runs.
      await patch(who, machine, { checking: now() });
      let check;

      try {
        const said = await agent(who, '/machines/check', where(machine));

        if (!MACHINES_STATES.includes(said?.state) || said.state === 'new') {
          throw machinesFail(502, `The agent pod's check of ${ machine.name } answered no state Workbench knows.`);
        }
        check = {
          state: said.state, detail: machinesDetail(said.detail), tools: machinesTools(said.tools), os: machinesOs(said), at: now(),
        };
      } catch (e) {
        await patch(who, machine, { checking: '' }).catch(() => {});
        throw e;
      }
      await patch(who, machine, { check: JSON.stringify(check), checking: '', ...(check.state === 'connected' ? { adding: '' } : {}) });

      return check;
    },

    /** "Use a key instead" (R4): the key made if it is not, its line appended on the machine, then tried alone. */
    async useKey(who, id) {
      const machine = await machineOf(who, id);

      pinnedFirst(machine);
      if (machine.signIn !== 'password') {
        throw machinesFail(409, `${ machine.name } already signs in with a key.`);
      }
      const publicKey = await keyLineOf(who, machine.id, machine.name);

      // Kept whether the machine takes it or not: the card names the line that was appended (M-P5).
      await patch(who, machine, { publicKey });
      const tried = await agent(who, '/machines/use-key', {
        id: machine.id, host: machine.host, port: machine.port, user: machine.user,
      });
      const accepted = tried?.accepted === true;

      // Its key alone just signed in, which is what a check would find: the record says so, with the tools the last
      // check saw, rather than leaving the machine with no check for nothing to start (it would read as not set up).
      if (accepted) {
        await patch(who, machine, {
          signIn: 'key', check: JSON.stringify({ state: 'connected', detail: {}, tools: machinesTools(machine.check?.tools), os: machinesOs(machine.check), at: now() }),
        });
      }

      // With the line, so a refusal can name the one to take out of authorized_keys again.
      return { signIn: accepted ? 'key' : 'password', accepted, publicKey };
    },

    /**
     * Remove (M9): its workspaces' chats end, agents-api stops what runs there by its exact recorded names and deletes
     * the key and the password, then the workspaces' records and the machine's go. authorized_keys is the person's to
     * edit: the answer names the line by its comment, and any chat that would not end.
     */
    async remove(who, id) {
      const machine = await machineOf(who, id);
      const workspaces = await workspacesOf(who, machine);
      const chats = chatsOf(who, workspaces.map((w) => w.name));
      // Before the machine goes: ending a chat stops its CLI there, over the connection the removal closes.
      const notEnded = await endChats(who, chats);

      await agent(who, '/machines/remove', {
        id:            machine.id,
        terminals:     workspaces.flatMap((w) => w.terminals.map((t) => `wb-${ machine.id }-${ t.tab }`)),
        conversations: chats,
      });
      for (const w of workspaces) {
        await k8s(machinesRecordPath(who.userId, `${ MACHINES_WORKSPACE_PREFIX }${ w.name }`), { method: 'DELETE' }).catch(absent);
      }
      await k8s(machinesRecordPath(who.userId, `${ MACHINES_PREFIX }${ machine.id }`), { method: 'DELETE' }).catch(absent);

      return { removed: true, authorizedKeysComment: machine.publicKey ? machine.publicKey.split(' ').pop() : '', ...notEnded };
    },

    /**
     * A folder of a connected machine and the folders in it, for the page's Open a folder (VS Code's, over SSH):
     * `{ folder, folders }`, the home unless one is asked for. Only their names: no file and nothing in one.
     */
    async folders(who, id, folder) {
      const machine = await machineOf(who, id);

      return folderOn(who, machine, machinesFolderAsked(folder || '~'), true);
    },

    /**
     * A workspace on a folder of the machine (R3, spec 5.4): a name not taken, a machine that is connected, and a
     * folder the machine has, which it resolves to an absolute path.
     */
    async workspaceAdd(who, id, body) {
      const machine = await machineOf(who, id);
      const name = machinesWorkspaceName(body?.name);
      const folder = machinesFolderAsked(body?.folder);

      if (!name) {
        throw machinesFail(400, `"${ String(body?.name ?? '').slice(0, 60) }" is not a workspace name: up to 40 lower-case letters, digits and dashes.`);
      }
      const taken = await k8s(machinesRecordPath(who.userId, `${ MACHINES_WORKSPACE_PREFIX }${ name }`)).catch(absent);

      if (taken) {
        throw machinesFail(409, `You already have a machine workspace called ${ name }.`);
      }
      const { folder: resolved } = await folderOn(who, machine, folder);
      const record = machinesWorkspaceBody(who.userId, name, machine.id, resolved, now());

      await k8s(`/api/v1/namespaces/${ record.metadata.namespace }/configmaps`, { method: 'POST', body: JSON.stringify(record) })
        .catch((e) => Promise.reject(e?.status === 409 ? machinesFail(409, `You already have a machine workspace called ${ name }.`) : e));

      return machinesAnswer(201, { workspace: machinesWorkspaceView(machinesWorkspaceRecord(record)) });
    },

    /**
     * Where a chat of machine workspace `name` runs, as agents-api is told it on `/conversations/new` (plan section 3):
     * `{ id, workspace, folder }`, read in the caller's own namespace, so another person's workspace is a 404. Made
     * whatever the machine's state: agents-api holds a chat that cannot reach its machine until it can.
     *
     * `cli` runs there as the machine has it (`agent` `machine`, all agy can be), or is Workbench's own claude working
     * there (`workbench`, claude's when none is asked): then with the machine's `name`, which its files are kept under.
     */
    async chatPlace(who, name, { cli = 'claude', agent: asked = '' } = {}) {
      const workspace = await workspaceOf(who, name);
      const machine = await machineOf(who, workspace.machine).catch((e) => (e?.status === 404 ? null : Promise.reject(e)));

      if (!machine) {
        throw machinesFail(409, `The machine ${ workspace.name } was on has been removed, so nothing can run there.`);
      }

      const ours = asked ? asked === 'workbench' : cli !== 'agy';

      if (ours && cli === 'agy') {
        throw machinesFail(400, 'Workbench\'s own agent on a machine is Claude: Antigravity runs as the machine has it.');
      }
      if (!ours && machinesRuns(machine) === 'windows') {
        throw machinesFail(400, `${ machine.name } is a Windows machine, where only Workbench's Claude works for now.`);
      }

      return { id: machine.id, workspace: workspace.name, folder: workspace.folder, ...(ours ? { name: machine.name, agent: 'workbench' } : {}) };
    },

    async workspaceGet(who, name) {
      const workspace = await workspaceOf(who, name);
      const machine = await machineOf(who, workspace.machine).catch((e) => (e?.status === 404 ? null : Promise.reject(e)));
      const states = machine ? await statesOf(who) : {};
      const live = machine && Object.hasOwn(states, machine.id) ? states[machine.id] : null;
      const { state, detail } = machine ? machinesState(machine, live) : { state: '', detail: {} };
      const panes = machine ? await panesOf(who, machine, state, workspace.terminals) : {};

      return {
        workspace: machinesWorkspaceView(workspace),
        machine:   machine ? {
          id: machine.id, name: machine.name, state, detail, os: machinesRuns(machine), tools: machinesTools(machine.check?.tools), signedOut: machinesSignedOut(live), signIn: machine.signIn,
        } : null,
        // `running` only where agents-api said (T5): a tab it said nothing of closes as it did before.
        terminals: workspace.terminals.map((t) => {
          const running = machine ? machinesRunning(panes[`wb-${ machine.id }-${ t.tab }`]) : null;

          return running === null ? t : { ...t, running };
        }),
      };
    },

    /**
     * Remove a machine workspace (W6): its chats end, its terminals' tmux sessions end by their exact names, then its
     * record goes. The folder and the CLIs' transcripts on the machine stay as they were.
     */
    async workspaceRemove(who, name) {
      const workspace = await workspaceOf(who, name);
      const machine = await machineOf(who, workspace.machine).catch((e) => (e?.status === 404 ? null : Promise.reject(e)));
      // Its chats first: ending one stops its CLI on the machine and keeps its transcript there (W6).
      const notEnded = await endChats(who, chatsOf(who, [workspace.name]));

      for (const t of machine ? workspace.terminals : []) {
        await agent(who, '/machines/terminal-end', { id: machine.id, session: `wb-${ machine.id }-${ t.tab }` });
      }
      await k8s(machinesRecordPath(who.userId, `${ MACHINES_WORKSPACE_PREFIX }${ workspace.name }`), { method: 'DELETE' }).catch(absent);

      return { removed: true, ...notEnded };
    },

    /**
     * A terminal tab (T1, T6): kept in the workspace's record, so every browser and every reload has the same tabs.
     * Titled `Terminal <n>`, numbered in the order they were made, unless the person titled it. Nothing connects here:
     * the tab's socket does, and agents-api's session `wb-<machine id>-<tab>` is made when it first opens.
     */
    async terminalAdd(who, name, body) {
      const title = titled(body?.title);
      const tab = machinesId(randomId());

      if (!tab) {
        throw machinesFail(500, 'No terminal id could be made.');
      }
      const terminal = await terminalsChanged(who, name, (workspace, raw) => {
        if (workspace.terminals.length >= MACHINES_TERMINALS_MAX) {
          throw machinesFail(409, `${ MACHINES_TERMINALS_MAX } terminals are open. Close one to open another.`);
        }
        const n = Math.max(Number(raw.data?.terminalsMade) || 0, workspace.terminals.length) + 1;
        const made = { tab, title: title || `Terminal ${ n }`, made: now() };

        return { terminals: [...workspace.terminals, made], data: { terminalsMade: String(n) }, answer: made };
      });

      return machinesAnswer(201, { terminal });
    },

    /** A tab's new title, for every browser (its caret's Rename). */
    async terminalRename(who, name, tab, body) {
      const title = titled(body?.title);

      if (!title) {
        throw machinesFail(400, 'A terminal\'s title is up to 80 characters on one line.');
      }

      return terminalsChanged(who, name, (workspace) => {
        const was = tabOf(workspace, tab);
        const renamed = { ...was, title };

        return { terminals: workspace.terminals.map((t) => (t.tab === was.tab ? renamed : t)), answer: { terminal: renamed } };
      });
    },

    /** Closing a tab (T5): its tmux session ended by its exact name, then the tab gone from the record. */
    async terminalRemove(who, name, tab) {
      const { workspace } = await workspaceRawOf(who, name);
      const closing = tabOf(workspace, tab);
      const machine = await machineOf(who, workspace.machine).catch((e) => (e?.status === 404 ? null : Promise.reject(e)));

      if (machine) {
        await agent(who, '/machines/terminal-end', { id: machine.id, session: `wb-${ machine.id }-${ closing.tab }` });
      }

      return terminalsChanged(who, name, (current) => ({ terminals: current.terminals.filter((t) => t.tab !== closing.tab), answer: { removed: true } }));
    },

    /**
     * Where a tab's socket goes (server.mjs, serveMachineTerminal): the machine, the tmux session and the folder,
     * once the workspace, the tab and the machine are all the caller's. As a plain GET, a 426 after the same checks.
     */
    async terminal(who, name, tab, upgrade = false) {
      const workspace = await workspaceOf(who, name);
      const open = tabOf(workspace, tab);
      const machine = await machineOf(who, workspace.machine);

      if (upgrade !== true) {
        throw machinesFail(426, 'A machine terminal is a WebSocket: open it with an Upgrade.');
      }

      return { machine: machine.id, session: `wb-${ machine.id }-${ open.tab }`, folder: workspace.folder };
    },
  };
}
