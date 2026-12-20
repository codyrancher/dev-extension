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
// seed/agent/machines.mjs); this sends it the address with each call and keeps none of their secrets. A password
// passes through once, in the body of the page's own request, and is in no answer, log line or error said here.
//
// Who may call what (spec 5.4): the person's own agent pod lists the machines, reads a machine workspace and makes
// one; everything else that writes a machine is the page's alone. A workspace's pod reaches none of it, with a proof or
// without: a member's command would act on the person's machine with their key or password.
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `machines` or `MACHINES_`.
import { personIdNamespace } from '../person-id.mjs';
import { ROUTE_STATUS } from './route-status.mjs';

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
  { method: 'POST', path: '/me/machines/{id}/workspaces', op: 'workspaceAdd', agent: true },
  { method: 'GET', path: '/me/machine-workspaces/{name}', op: 'workspaceGet', agent: true },
  { method: 'DELETE', path: '/me/machine-workspaces/{name}', op: 'workspaceRemove' },
];

/** Random and short: ten of [a-z0-9], so `wb-<id>-<tab>` and the pod's control socket path stay short. */
const MACHINES_ID = /^[a-z0-9]{10}$/;
/** What the person calls the machine: a word the agent can match their words against. */
const MACHINES_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
/** A host name or IPv4 address, or an IPv6 address; never a leading `-`, which ssh would read as an option. */
const MACHINES_HOST = /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*|[0-9A-Fa-f]{0,4}(?::[0-9A-Fa-f]{0,4}){2,7})$/;
/** A POSIX user name, which ssh takes as the login; never a leading `-`. */
const MACHINES_USER = /^[A-Za-z_][A-Za-z0-9_.-]{0,31}$/;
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
 * (`~` or `~/...`). The machine resolves it; this only refuses what no folder can be.
 */
export function machinesFolderAsked(folder) {
  const text = String(folder ?? '');

  // A control character would end the line it is sent on, or hide what it names.
  if (!text || text.length > 1024 || /[\x00-\x1f\x7f]/.test(text) || !/^(?:\/|~$|~\/)/.test(text)) {
    throw machinesFail(400, 'A folder is a path from / or from ~/, such as ~/home-server.');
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
      id, name: asked.name, host: asked.host, port: String(asked.port), user: asked.user, signIn: asked.signIn, publicKey, pinned: '', check: '', made: at,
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

/** What a check said about each tool: its version, false where it was not found, null before any check. */
function machinesTools(raw) {
  const tools = raw && typeof raw === 'object' ? raw : null;

  return Object.fromEntries(MACHINES_TOOLS.map((tool) => {
    const value = tools?.[tool];

    if (!tools) {
      return [tool, null];
    }

    return [tool, typeof value === 'string' && value && !/^not found$/i.test(value) ? value.slice(0, 120) : false];
  }));
}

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
    pinned:    pinned && MACHINES_FINGERPRINT.test(String(pinned.fingerprint || '')) ? { type: String(pinned.type || ''), key: String(pinned.key || ''), fingerprint: String(pinned.fingerprint) } : null,
    check:     machinesJson(d.check),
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

/**
 * A machine's state now (plan section 3): `new` until its host key is pinned, then what its last check said, and
 * `connecting` before the first. A GET never connects: a refusal is the person's to try again (R5).
 */
export function machinesState(machine) {
  if (!machine?.pinned) {
    return { state: 'new', detail: {} };
  }
  const check = machine.check;

  return check && MACHINES_STATES.includes(check.state) && check.state !== 'new'
    ? { state: check.state, detail: machinesDetail(check.detail) }
    : { state: 'connecting', detail: {} };
}

/** A machine workspace as it is answered. */
function machinesWorkspaceView(w) {
  return {
    name: w.name, machine: w.machine, folder: w.folder, made: w.made, url: machinesWorkspaceUrl(w.name),
  };
}

/** A machine as it is answered: no secret of any kind, and the pinned host key by its type and fingerprint alone. */
function machinesView(machine, workspaces = []) {
  const { state, detail } = machinesState(machine);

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
    tools:     machinesTools(machine.check?.tools),
    workspaces: workspaces.filter((w) => w.machine === machine.id).map(({
      name, folder, made,
    }) => ({
      name, folder, made, url: machinesWorkspaceUrl(name),
    })),
  };
}

/**
 * `userId`'s machines, by name, each with its workspaces, from the two lists of ConfigMaps. Only records in their own
 * namespace with their kind's label, named for what they hold.
 */
export function machinesList(items, workspaceItems, userId) {
  const workspaces = machinesWorkspaceList(workspaceItems, userId);

  return machinesOwnRecords(items, userId, MACHINES_KIND).map(machinesRecord).filter(Boolean)
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    .map((machine) => machinesView(machine, workspaces));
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
  const route = MACHINES_ROUTES.find((r) => r.op === op);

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

  async function records(who, kind) {
    const listPath = machinesListPath(who.userId, kind);

    return listPath ? (await k8s(listPath))?.items || [] : [];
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

  /** The caller's machine workspace `name`, or a 404. */
  async function workspaceOf(who, name) {
    const own = machinesWorkspaceName(name);
    const at = own && machinesRecordPath(who.userId, `${ MACHINES_WORKSPACE_PREFIX }${ own }`);
    const found = at ? await k8s(at).catch(absent) : null;
    const workspace = found ? machinesWorkspaceList([found], who.userId)[0] : null;

    if (!workspace) {
      throw machinesFail(404, `You have no machine workspace called ${ String(name ?? '').slice(0, 40) }.`);
    }

    return workspace;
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

  async function workspacesOf(who, machine) {
    return machinesWorkspaceList(await records(who, MACHINES_WORKSPACE_KIND), who.userId).filter((w) => w.machine === machine.id);
  }

  function view(machine, workspaces = []) {
    return machinesView(machine, workspaces);
  }

  return {
    async list(who) {
      const [items, workspaceItems] = await Promise.all([records(who, MACHINES_KIND), records(who, MACHINES_WORKSPACE_KIND)]);

      return { machines: machinesList(items, workspaceItems, who.userId) };
    },

    async add(who, body) {
      const asked = machinesAsked(body);
      const id = machinesId(randomId());

      if (!id || !personIdNamespace(String(who.userId || ''))) {
        throw machinesFail(500, 'No machine id could be made.');
      }
      let publicKey = '';

      if (asked.signIn === 'key') {
        publicKey = String((await who.agents().write('/machines/key', { id, name: asked.name }))?.publicKey || '');
        // One line, an OpenSSH public key: anything else would be a line the person cannot paste into authorized_keys.
        if (!/^ssh-[a-z0-9-]+ [A-Za-z0-9+/=]+ \S+$/.test(publicKey) || publicKey.length > 2000) {
          throw machinesFail(502, 'The agent pod made no key that reads as a public key.');
        }
      }
      const record = machinesBody(who.userId, id, asked, { publicKey, at: now() });

      await k8s(`/api/v1/namespaces/${ record.metadata.namespace }/configmaps`, { method: 'POST', body: JSON.stringify(record) });

      return machinesAnswer(201, { machine: view(machinesRecord(record)) });
    },

    async scan(who, id) {
      const machine = await machineOf(who, id);
      const offered = await who.agents().write('/machines/scan', { id: machine.id, host: machine.host, port: machine.port });

      if (!MACHINES_FINGERPRINT.test(String(offered?.fingerprint || '')) || !offered?.type || !offered?.key) {
        throw machinesFail(502, `${ machine.host } offered no host key the agent pod could read.`);
      }

      return { type: String(offered.type), fingerprint: String(offered.fingerprint) };
    },

    /** Pins what the machine offers now, only when it is what the person confirmed (M4); else 409, and nothing pinned. */
    async pin(who, id, body) {
      const machine = await machineOf(who, id);
      const confirmed = String(body?.fingerprint ?? '');
      const offered = await who.agents().write('/machines/scan', { id: machine.id, host: machine.host, port: machine.port });

      if (!MACHINES_FINGERPRINT.test(String(offered?.fingerprint || '')) || !offered?.type || !offered?.key) {
        throw machinesFail(502, `${ machine.host } offered no host key the agent pod could read.`);
      }
      if (offered.fingerprint !== confirmed) {
        throw machinesFail(409, `${ machine.name } now offers ${ offered.fingerprint }, not the fingerprint you confirmed: compare them again before you trust it.`);
      }
      const pinned = { type: String(offered.type), key: String(offered.key), fingerprint: String(offered.fingerprint) };

      await who.agents().write('/machines/pin', {
        id: machine.id, host: machine.host, port: machine.port, type: pinned.type, key: pinned.key,
      });
      // A new pin is a new machine as far as signing in goes: what the last check said was about the old key.
      await patch(who, machine, { pinned: JSON.stringify({ ...pinned, at: now() }), check: '' });

      return { machine: view({ ...machine, pinned, check: null }, await workspacesOf(who, machine)) };
    },

    /**
     * The password, to the pod's two copies and no further. Nothing of it is said here: an error from agents-api is
     * answered with the password taken out of its words, and none of it is logged.
     */
    async password(who, id, body) {
      const machine = await machineOf(who, id);
      const password = body?.password;

      pinnedFirst(machine);
      if (machine.signIn !== 'password') {
        throw machinesFail(409, `${ machine.name } signs in with a key, not a password.`);
      }
      // A line break would end the askpass helper's answer early; a password is one line.
      if (typeof password !== 'string' || !password || password.length > 4096 || /[\r\n\0]/.test(password)) {
        throw machinesFail(400, 'A password is one line of up to 4096 characters.');
      }
      try {
        await who.agents().write('/machines/password', { id: machine.id, password });
      } catch (e) {
        throw machinesFail(Number(e?.status) || 502, String(e?.message || 'The agent pod did not keep the password.').split(password).join('[password]'));
      }

      return machinesAnswer(204, {});
    },

    async check(who, id) {
      const machine = await machineOf(who, id);

      pinnedFirst(machine);
      const said = await who.agents().write('/machines/check', where(machine));

      if (!MACHINES_STATES.includes(said?.state) || said.state === 'new') {
        throw machinesFail(502, `The agent pod's check of ${ machine.name } answered no state Workbench knows.`);
      }
      const check = {
        state: said.state, detail: machinesDetail(said.detail), tools: machinesTools(said.tools), at: now(),
      };

      await patch(who, machine, { check: JSON.stringify(check) });

      return check;
    },

    /** "Use a key instead" (R4): the key made if it is not, its line appended on the machine, then tried alone. */
    async useKey(who, id) {
      const machine = await machineOf(who, id);

      pinnedFirst(machine);
      if (machine.signIn !== 'password') {
        throw machinesFail(409, `${ machine.name } already signs in with a key.`);
      }
      const publicKey = String((await who.agents().write('/machines/key', { id: machine.id, name: machine.name }))?.publicKey || '');

      if (!/^ssh-[a-z0-9-]+ [A-Za-z0-9+/=]+ \S+$/.test(publicKey) || publicKey.length > 2000) {
        throw machinesFail(502, 'The agent pod made no key that reads as a public key.');
      }
      // Kept whether the machine takes it or not: the card names the line that was appended (M-P5).
      await patch(who, machine, { publicKey });
      const tried = await who.agents().write('/machines/use-key', {
        id: machine.id, host: machine.host, port: machine.port, user: machine.user,
      });
      const accepted = tried?.accepted === true;

      if (accepted) {
        await patch(who, machine, { signIn: 'key', check: '' });
      }

      return { signIn: accepted ? 'key' : 'password', accepted };
    },

    /**
     * Remove (M9): agents-api stops what runs there by its exact recorded names and deletes the key and the password,
     * then the workspaces' records and the machine's go. authorized_keys is the person's to edit: the answer names the
     * line by its comment.
     */
    async remove(who, id) {
      const machine = await machineOf(who, id);
      const workspaces = await workspacesOf(who, machine);

      await who.agents().write('/machines/remove', {
        id:            machine.id,
        terminals:     workspaces.flatMap((w) => w.terminals.map((t) => `wb-${ machine.id }-${ t.tab }`)),
        // A machine chat's id (`m-<workspace>`) comes with P1b's chats (plan step B3); until then there are none.
        conversations: [],
      });
      for (const w of workspaces) {
        await k8s(machinesRecordPath(who.userId, `${ MACHINES_WORKSPACE_PREFIX }${ w.name }`), { method: 'DELETE' }).catch(absent);
      }
      await k8s(machinesRecordPath(who.userId, `${ MACHINES_PREFIX }${ machine.id }`), { method: 'DELETE' }).catch(absent);

      return { removed: true, authorizedKeysComment: machine.publicKey ? machine.publicKey.split(' ').pop() : '' };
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
      const { state } = machinesState(machine);

      if (state !== 'connected') {
        throw machinesFail(409, `${ machine.name } is ${ state }, not connected: its card in the footer's list says what to do.`, { state });
      }
      let resolved;

      try {
        resolved = String((await who.agents().write('/machines/folder', { ...where(machine), folder }))?.folder || '');
      } catch (e) {
        // agents-api's own refusal of a folder that is not there, or not a directory (its 422).
        if (e?.status === 422 || e?.answer?.missing === true) {
          throw machinesFail(400, `No folder ${ folder } on ${ machine.name }.`);
        }
        throw e;
      }
      if (!resolved.startsWith('/') || /[\x00-\x1f\x7f]/.test(resolved)) {
        throw machinesFail(400, `No folder ${ folder } on ${ machine.name }.`);
      }
      const record = machinesWorkspaceBody(who.userId, name, machine.id, resolved, now());

      await k8s(`/api/v1/namespaces/${ record.metadata.namespace }/configmaps`, { method: 'POST', body: JSON.stringify(record) })
        .catch((e) => Promise.reject(e?.status === 409 ? machinesFail(409, `You already have a machine workspace called ${ name }.`) : e));

      return machinesAnswer(201, { workspace: machinesWorkspaceView(machinesWorkspaceRecord(record)) });
    },

    async workspaceGet(who, name) {
      const workspace = await workspaceOf(who, name);
      const machine = await machineOf(who, workspace.machine).catch((e) => (e?.status === 404 ? null : Promise.reject(e)));
      const { state, detail } = machine ? machinesState(machine) : { state: '', detail: {} };

      return {
        workspace: machinesWorkspaceView(workspace),
        machine:   machine ? {
          id: machine.id, name: machine.name, state, detail, tools: machinesTools(machine.check?.tools), signIn: machine.signIn,
        } : null,
        terminals: workspace.terminals,
      };
    },

    /**
     * Remove a machine workspace (W6): its terminals' tmux sessions ended by their exact names, then its record. The
     * folder and the CLIs' transcripts on the machine stay as they were.
     */
    async workspaceRemove(who, name) {
      const workspace = await workspaceOf(who, name);
      const machine = await machineOf(who, workspace.machine).catch((e) => (e?.status === 404 ? null : Promise.reject(e)));

      for (const t of machine ? workspace.terminals : []) {
        await who.agents().write('/machines/terminal-end', { id: machine.id, session: `wb-${ machine.id }-${ t.tab }` });
      }
      await k8s(machinesRecordPath(who.userId, `${ MACHINES_WORKSPACE_PREFIX }${ workspace.name }`), { method: 'DELETE' }).catch(absent);

      return { removed: true };
    },
  };
}
