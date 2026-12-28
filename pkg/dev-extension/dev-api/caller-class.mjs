// Who is calling dev-api, as one of five classes (multi-user phase 1, step P1.1; designs/multi-user/phase1-plan.md,
// section 2). route-guard.mjs decides by the class; nothing here refuses anything.
//
// dev-api used to know a caller only well enough to attribute it: a page through the aggregator was a person
// (caller-identity.mjs), a pod was its namespace's workspace, and everything else was nobody, served as anybody.
// The guard needs to know more than that, and to know when it does not know:
//
//   - person: the aggregator vouched for them (`x-dev-caller` beside its own token). They act as every owner name
//     their principals derive to, the way secret-stores.mjs names a person's store, and they are an administrator
//     when a SubjectAccessReview for `*` on `*` as them is allowed.
//   - agent: the address belongs to exactly one pod, and that pod is the agent Deployment's, running, in its
//     namespace, not on the host's network. Since phase 2 (P2.7) it acts as the person whose record names it, with
//     that person's names, and it is an administrator only when they are: their own SubjectAccessReview, no longer
//     `true`. With no record naming it, it acts for nobody. Since phase 3 (P3.2, 2.2) a person's own pod is one too:
//     the one running pod in `dev-u-<id>` labeled `app=agent` and `dev.rancher.io/kind=agent-pod`, made by the
//     ReplicaSet of the Deployment `agent` (person-pod.mjs), which acts as the person `<id>` while their record is
//     active and names no other pod. Any other pod in a `dev-u-` namespace is unproven, never a workspace: a workspace
//     named `u-<id>` is refused at create (decision 10), so the rule below never reads that namespace as one.
//   - workspace: the address belongs to exactly one pod in `dev-<ws>`, not on the host's network, and the
//     Installation `<ws>` exists for exactly that namespace (the rule ext-api's credential service places a
//     workspace by). It is not a person: anyone with a shell in the pod is this caller, so it acts as nobody, and a
//     person's route lets it act for somebody only on a proof (P1.6c), or as the guard's workspace mode allows.
//     What it would act as then is `asOwner`: the Installation's owner, an administrator when that owner's Rancher
//     user is; an owner that is empty or names no Rancher user counts as nobody's, which is an administrator's.
//     The proof is the session in `x-dev-proof` that seed/dev-proof's proxy adds to a command dev-shell ran: it
//     holds when it is signed with dev-proof-key, is for this pod's workspace, and names the Installation's owner as
//     it is now (as held with the placement). A proof that does not hold is no proof; why is kept for the count.
//     A tool's namespace and a preview's are not workspaces, whatever their names look like.
//   - service: this process's own pod, or another dev-api process. A write another process passed on is
//     placed again by the address it first came from, since that is the caller the write belongs to.
//   - unproven: anything else. The node's address (the kubelet, the apiserver's service proxy, any pod on the
//     host's network), an address several pods share, any other namespace.
//
// Until Workbench is set up a person, the agent and a workspace carry `finish` ('setup', or 'whose' when an
// administrator has to say first whose the data here is), so route-guard.mjs answers a person's route with what is
// unfinished rather than with anybody's data (P2.15).
//
// A pod's address outlives one request and is given to another pod when this one goes, so a placement is held
// briefly and keyed by the pod's uid as well: CALLER_CLASS_PLACED_MS for a pod that placed, less for one that did
// not, and a held placement is dropped as soon as the informer's copy says its pod is gone. Without that an
// address that passed from the agent pod to somebody else's pod would keep the agent's class for a minute.
//
// An administrator check that cannot be made (the apiserver refused the review, or could not be reached) is
// `admin: null`: the guard counts it rather than guessing either way.
//
// A person, and the agent pod for one, also carry `user` (N=42): whether they may use Workbench's API at all, which
// is an administrator, or anyone the apiserver lets `get` `devapis/proxy` in Workbench's namespace (`workbench()`'s
// attributes): Workbench's user ClusterRoles grant it. In phase 3 only the test Rancher binds anyone to those who is
// not an administrator (phase3-plan.md decision 16). The guard lets `user` through on the caller's own routes alone.
//
// Inlined into server.mjs by scripts/gen-dev-api.mjs, so every top-level name starts with `callerClass` or
// `CALLER_CLASS_`. Every read of the apiserver is handed in.
import { secretStoreOwnerName } from '../secret-stores.mjs';
import { personIdCanonical, personIdValid, PERSON_ID_NAMESPACE_PREFIX } from '../person-id.mjs';
import { admissionConfigNamespaceProvenance } from './admission-config.mjs';

/** How long a pod that placed (agent or workspace) is believed by its address. */
export const CALLER_CLASS_PLACED_MS = 15_000;
/** How long an address that placed nobody stays unplaced: short, so a pod that has just started is not refused for long. */
export const CALLER_CLASS_UNPLACED_MS = 5_000;
/** How long an administrator check, and the list of Rancher users an owner is looked up in, are held. */
export const CALLER_CLASS_ADMIN_MS = 60_000;
/** How long a workbench-defaults-editor SAR check is held: short so removing the binding takes effect within 60 s (F40.5). */
export const CALLER_CLASS_DEFAULTS_MS = 30_000;
/** SubjectAccessReview attributes for `workbench-defaults-editor` (F40.4, F40.5). */
export const CALLER_CLASS_DEFAULTS_ATTRS = { verb: 'update', group: 'dev.rancher.io', resource: 'defaults' };
/** Addresses and administrator answers held at once; the oldest goes first. */
export const CALLER_CLASS_HELD_MAX = 512;
/** Shared HMAC Secret name in dev-system for downstream dev-api caller proofs (P5.6, S1 downstream). */
export const CALLER_CLASS_DOWNSTREAM_SECRET = 'dev-downstream-proof';
/** Prefix for downstream dev-api caller proofs (`d1.<payload>.<sig>`). */
export const CALLER_CLASS_DOWNSTREAM_PREFIX = 'd1';
const CALLER_CLASS_DOWNSTREAM_SHAPE = /^d1\.([A-Za-z0-9_-]{1,1600})\.([A-Za-z0-9_-]{43})$/;

/** Mint a signed downstream caller proof (`d1.<payload>.<sig>`) using the shared cluster HMAC key (P5.6). */
export function callerClassDownstreamMint({
  crypto, keys, actor = 'dev-api', cluster = '', at = Date.now(), ttlMs = 60_000,
}) {
  if (!crypto || !keys?.current) {
    throw Object.assign(new Error('No downstream proof key is available.'), { status: 503 });
  }
  const claims = {
    a: String(actor || 'dev-api'),
    ...(cluster ? { c: String(cluster) } : {}),
    x: Number(at) + Number(ttlMs),
  };
  const head = `${ CALLER_CLASS_DOWNSTREAM_PREFIX }.${ Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url') }`;
  const sig = crypto.createHmac('sha256', keys.current).update(head).digest('base64url');

  return `${ head }.${ sig }`;
}

/** Verify a signed downstream caller proof (`d1.<payload>.<sig>`) against `dev-downstream-proof` keys (P5.6). */
export function callerClassDownstreamVerify({
  crypto, keys, proof, cluster = '', at = Date.now(),
}) {
  const m = CALLER_CLASS_DOWNSTREAM_SHAPE.exec(String(proof || '').trim());

  if (!m) {
    throw Object.assign(new Error('Not a downstream caller proof.'), { status: 401 });
  }
  if (!crypto || !keys?.current) {
    throw Object.assign(new Error('No downstream proof key is loaded.'), { status: 503 });
  }
  const head = `${ CALLER_CLASS_DOWNSTREAM_PREFIX }.${ m[1] }`;
  const given = Buffer.from(m[2], 'base64url');
  const ok = [keys.current, keys.previous].filter(Boolean).some((key) => {
    const want = Buffer.from(crypto.createHmac('sha256', key).update(head).digest('base64url'), 'base64url');

    return want.length === given.length && crypto.timingSafeEqual(want, given);
  });

  if (!ok) {
    throw Object.assign(new Error('Downstream proof signature does not match.'), { status: 401 });
  }
  let claims = null;

  try {
    claims = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8'));
  } catch { /* handled below */ }
  if (!claims || typeof claims !== 'object' || !claims.a || !Number.isFinite(claims.x)) {
    throw Object.assign(new Error('Downstream proof claims are invalid.'), { status: 401 });
  }
  if (claims.x <= at) {
    throw Object.assign(new Error('Downstream proof has expired.'), { status: 401 });
  }
  if (cluster && claims.c && claims.c !== cluster) {
    throw Object.assign(new Error('Downstream proof is for another cluster.'), { status: 401 });
  }

  return claims;
}

/**
 * The owner names a person acts as. The canonical one, `local---<user id>` (I2), comes first: it is the name every
 * new record is written under, and the one a caller is answered as. The names their other principals derive to come
 * after it, so a label written under an older derivation (a GitHub principal's, before I2) still matches its own
 * person until the owners migration rewrites it.
 */
export function callerClassNames(person) {
  const username = String(person?.username || '');
  const canonical = personIdCanonical(username) || (username ? secretStoreOwnerName(`local://${ username }`) : '');
  const legacy = (Array.isArray(person?.extra?.principalid) ? person.extra.principalid : []).map((p) => secretStoreOwnerName(String(p)));

  return [...new Set([...(canonical ? [canonical] : []), ...legacy])];
}

/**
 * The Rancher user an owner name stands for: `local---<id>` is user `<id>`, and any other name is the user one of
 * whose principals derives to it. '' when no user does, null when the users could not be read.
 */
export function callerClassOwnerUser(owner, users) {
  const name = String(owner || '');

  if (!name) {
    return '';
  }
  if (!Array.isArray(users)) {
    return null;
  }
  const local = /^local---(.+)$/.exec(name)?.[1] || '';
  const found = users.find((u) => (local && u?.metadata?.name === local) ||
    (Array.isArray(u?.principalIds) && u.principalIds.some((p) => secretStoreOwnerName(String(p)) === name)));

  return found ? String(found.metadata?.name || '') : '';
}

/** Whether a pod still holds its address: not finished, and not on its way out. */
function callerClassLive(pod) {
  return !['Succeeded', 'Failed'].includes(pod?.status?.phase) && !pod?.metadata?.deletionTimestamp;
}

/**
 * The class the pods holding an address prove, with what it was decided from. `instance` is the Installation
 * named for the namespace (null when there is none), `tool` whether the namespace is a tool's.
 */
export function callerClassPlace(pods, {
  instance = null, tool = false, namespaceObj = null, clusterId = '', agentNamespace = 'dev-agents', agentApp = 'agent', previewApp = 'dashboard-preview',
} = {}) {
  const live = (pods || []).filter(callerClassLive);
  const pod = live[0];
  const namespace = String(pod?.metadata?.namespace || '');
  const seen = {
    namespace, pod: String(pod?.metadata?.name || ''), uid: live.length === 1 ? String(pod?.metadata?.uid || '') : '', instance,
  };
  const unproven = (why) => ({ ...seen, class: 'unproven', why });

  if (!live.length) {
    return unproven('no pod has this address');
  }
  if (live.length > 1) {
    return unproven(`${ live.length } pods share this address`);
  }
  if (pod.spec?.hostNetwork) {
    return unproven('a pod on the host\'s network');
  }
  if (namespace === agentNamespace) {
    return pod.metadata?.labels?.app === agentApp && pod.status?.phase === 'Running' ? { ...seen, class: 'agent', why: '' } : unproven(`not the agent pod in ${ namespace }`);
  }
  if (namespace.startsWith(PERSON_ID_NAMESPACE_PREFIX)) {
    return callerClassPersonPod(pod, namespace.slice(PERSON_ID_NAMESPACE_PREFIX.length), { agentApp, seen, unproven });
  }
  const workspace = /^dev-(.+)$/.exec(namespace)?.[1] || '';

  if (!workspace || tool || /^dev-preview-/.test(namespace) || instance?.spec?.app === previewApp) {
    return unproven(`${ namespace } is not a workspace's namespace`);
  }
  if (!instance || instance.metadata?.deletionTimestamp) {
    return unproven(`no Installation ${ workspace } for ${ namespace }`);
  }
  const placedIn = String(instance.spec?.namespace || '');

  if (placedIn && placedIn !== namespace) {
    return unproven(`the Installation ${ workspace } is for ${ placedIn }`);
  }
  if (clusterId && Array.isArray(instance.spec?.targets) && instance.spec.targets.length > 0) {
    const hits = instance.spec.targets.some((t) => t?.clusterName === clusterId || t?.clusterId === clusterId);

    if (!hits) {
      return unproven(`the Installation ${ workspace } does not target cluster ${ clusterId }`);
    }
  }
  if (namespaceObj && !admissionConfigNamespaceProvenance(namespaceObj, workspace)) {
    return unproven(`${ namespace } lacks Workbench provenance`);
  }

  return {
    ...seen, class: 'workspace', why: '', workspace, owner: String(instance.metadata?.labels?.['dev.rancher.io/owner'] || ''),
  };
}

/**
 * A pod in a person's namespace `dev-u-<id>` (phase 3, 2.2): the agent for `<id>` when it is their pod, made as
 * person-pod.mjs makes it, and unproven otherwise. Its controller is the Deployment's ReplicaSet, which the Deployment
 * names `agent-<pod-template-hash>`, and the pod carries that hash.
 */
function callerClassPersonPod(pod, userId, { agentApp, seen, unproven }) {
  const labels = pod.metadata?.labels || {};
  const owner = (pod.metadata?.ownerReferences || []).find((o) => o?.controller === true);
  const hash = String(labels['pod-template-hash'] || '');

  if (!personIdValid(userId)) {
    return unproven(`dev-u-${ userId } is not a person's namespace`);
  }
  if (labels.app !== agentApp || labels['dev.rancher.io/kind'] !== 'agent-pod') {
    return unproven(`not the agent pod in dev-u-${ userId }`);
  }
  if (owner?.kind !== 'ReplicaSet' || !hash || owner.name !== `${ agentApp }-${ hash }`) {
    return unproven(`not made by the Deployment ${ agentApp } in dev-u-${ userId }`);
  }
  if (pod.status?.phase !== 'Running') {
    return unproven(`the agent pod in dev-u-${ userId } is not running`);
  }

  return { ...seen, class: 'agent', why: '', userId };
}

/** `read` once more when it fails: one answer lost, right after a restart, refuses nobody. */
const callerClassTwice = async(read) => {
  try {
    return await read();
  } catch {
    return read();
  }
};

/**
 * The classifier. Handed in: `pods(ip)` (the pods whose status.podIP is the address), `instance(name)` (an
 * Installation or null), `tool(namespace)` (whether it is a tool's), `gone(placement)` (true once the informer's
 * copy no longer holds that pod, undefined when it cannot say), `peer(ip)` (a dev-api pod's address), `users()`
 * (management.cattle.io users), `groups(user)` (the names of the Rancher groups a user was last seen in), `review(spec)` (a SubjectAccessReview's status), `agentPerson(placement)` (the record that names
 * the agent pod, or for a person's own pod (`placement.userId`) that person's active record; null for none), `finish()` (what is unfinished: 'setup', 'whose', or '' once Workbench
 * is set up, or when that cannot be told) and `verify({ proof, workspace, owner })` (a workspace command's proof: its
 * claims, or a throw saying why not), and `workbench()` (the resource attributes of using Workbench's API, or null
 * while the aggregator's group is not known).
 */
export function callerClassFor({
  pods, instance, tool = () => false, namespaceObj = null, clusterId = '', gone = () => undefined, peer = async() => false, users = async() => null, groups = async() => [], review, agentPerson = async() => null,
  finish = async() => '', verify = null, verifyDownstream = null, workbench = async() => null,
  agentNamespace = 'dev-agents', agentApp = 'agent', previewApp = 'dashboard-preview', now = () => Date.now(),
}) {
  const placed = new Map();
  const admins = new Map();
  const userGroups = new Map();
  const counts = {
    placements: 0, held: 0, dropped: 0, reviews: 0, reviewsFailed: 0, usersFailed: 0, proofs: 0, proofsRefused: 0,
  };
  let userList = { at: -Infinity, value: null, pending: null };

  function keep(map, key, value) {
    if (map.size >= CALLER_CLASS_HELD_MAX) {
      map.delete(map.keys().next().value);
    }
    map.set(key, value);
  }

  /** The pods at an address and what they prove, held by address and the pod's uid. */
  async function place(ip) {
    const held = placed.get(ip);

    if (held && held.until > now()) {
      if (held.placement.uid && gone(held.placement) === true) {
        counts.dropped += 1;
        placed.delete(ip);
      } else {
        counts.held += 1;

        return held.placement;
      }
    }
    counts.placements += 1;
    let found;

    try {
      found = await pods(ip);
    } catch (e) {
      // Not held: the next request asks again.
      return {
        namespace: '', pod: '', uid: '', instance: null, class: 'unproven', why: `the pods could not be read: ${ String(e?.message || e).slice(0, 120) }`,
      };
    }
    const first = (found || []).find(callerClassLive);
    const namespace = String(first?.metadata?.namespace || '');
    const workspace = namespace === agentNamespace || namespace.startsWith(PERSON_ID_NAMESPACE_PREFIX) ? '' : /^dev-(.+)$/.exec(namespace)?.[1] || '';
    const named = workspace ? await Promise.resolve(instance(workspace)).catch(() => null) : null;
    const nsObj = workspace && namespaceObj ? await Promise.resolve(namespaceObj(namespace)).catch(() => null) : null;
    const placement = callerClassPlace(found, {
      instance: named || null, tool: !!(namespace && tool(namespace)), namespaceObj: nsObj, clusterId, agentNamespace, agentApp, previewApp,
    });

    placement.watched = !!first?.metadata?.labels?.['dev.rancher.io/workspace'];
    keep(placed, ip, { placement, until: now() + (placement.class === 'unproven' ? CALLER_CLASS_UNPLACED_MS : CALLER_CLASS_PLACED_MS) });

    return placement;
  }

  /** Every held placement of a pod that is gone, now: the informer saw it deleted. */
  function forget(uid) {
    for (const [ip, held] of placed) {
      if (uid && held.placement.uid === uid) {
        counts.dropped += 1;
        placed.delete(ip);
      }
    }
  }

  /** The Rancher users, held for CALLER_CLASS_ADMIN_MS; null when they cannot be read. */
  async function userRows() {
    if (now() - userList.at < CALLER_CLASS_ADMIN_MS) {
      return userList.value;
    }
    if (!userList.pending) {
      userList.pending = Promise.resolve().then(() => users())
        .then((list) => (Array.isArray(list) ? list : null), () => {
          counts.usersFailed += 1;

          return null;
        })
        .then((value) => {
          userList = { at: now(), value, pending: null };

          return value;
        });
    }

    return userList.pending;
  }

  /** The Rancher user an owner name stands for: '' for none, null when that cannot be told. */
  async function ownerUser(owner) {
    return owner ? callerClassOwnerUser(owner, await userRows()) : '';
  }

  /** Whether a user is an administrator: allowed `*` on `*`. null when the apiserver would not say. */
  async function adminOf(subject) {
    const key = JSON.stringify([subject.user, [...(subject.groups || [])].sort()]);
    const held = admins.get(key);

    if (held && held.until > now()) {
      return held.admin;
    }
    let admin;

    try {
      counts.reviews += 1;
      admin = (await callerClassTwice(() => review({ ...subject, resourceAttributes: { verb: '*', group: '*', resource: '*' } })))?.allowed === true;
    } catch {
      counts.reviewsFailed += 1;
      admin = null;
    }
    // An answer that could not be had is asked again soon rather than held for the minute.
    keep(admins, key, { admin, until: now() + (admin === null ? CALLER_CLASS_UNPLACED_MS : CALLER_CLASS_ADMIN_MS) });

    return admin;
  }

  /**
   * Whether a user may use Workbench's API (N=42): an administrator (`admin`, as adminOf answered), or allowed what
   * Workbench's user ClusterRoles grant. null when either cannot be told, as while the aggregator's group is unknown.
   */
  async function userOf(subject, admin) {
    if (admin !== false) {
      return admin;
    }
    const key = `user ${ JSON.stringify([subject.user, [...(subject.groups || [])].sort()]) }`;
    const held = admins.get(key);

    if (held && held.until > now()) {
      return held.admin;
    }
    let user;

    try {
      const attributes = await workbench();

      counts.reviews += attributes ? 1 : 0;
      user = attributes ? (await review({ ...subject, resourceAttributes: attributes }))?.allowed === true : null;
    } catch {
      counts.reviewsFailed += 1;
      user = null;
    }
    // A no is asked again soon as well: somebody given access waits on it, and a grant to a group says so to no other process.
    keep(admins, key, { admin: user, until: now() + (user ? CALLER_CLASS_ADMIN_MS : CALLER_CLASS_UNPLACED_MS) });

    return user;
  }

  /**
   * Whether a user may edit cluster defaults (F40.4, F40.5): an administrator, or allowed `update` on
   * `dev.rancher.io/defaults` (`workbench-defaults-editor` ClusterRole). Cached 30 s per user so revocation
   * takes effect within 60 s. Asked lazily by route-guard.mjs only on `a:defaults` routes.
   */
  async function defaultsOf(subject, admin = false) {
    if (admin !== false) {
      return admin;
    }
    if (!subject?.user) {
      return false;
    }
    const key = `defaults ${ JSON.stringify([subject.user, [...(subject.groups || [])].sort()]) }`;
    const held = admins.get(key);

    if (held && held.until > now()) {
      return held.admin;
    }
    let allowed;

    try {
      counts.reviews += 1;
      allowed = (await review({ ...subject, resourceAttributes: CALLER_CLASS_DEFAULTS_ATTRS }))?.allowed === true;
    } catch {
      counts.reviewsFailed += 1;
      allowed = null;
    }
    keep(admins, key, { admin: allowed, until: now() + (allowed === null ? CALLER_CLASS_UNPLACED_MS : CALLER_CLASS_DEFAULTS_MS) });

    return allowed;
  }

  /** Whether a classified caller may edit cluster defaults (`a:defaults`). */
  async function defaultsFor(caller) {
    if (!caller || caller.admin === true || caller.class === 'service') {
      return true;
    }
    if (caller.admin === null) {
      return null;
    }
    if (typeof caller.defaultsEditor === 'boolean' || caller.defaultsEditor === null) {
      return caller.defaultsEditor;
    }
    if (caller.subject) {
      return defaultsOf(caller.subject, caller.admin);
    }
    const owner = caller.person || (caller.names || [])[0] || '';
    const user = caller.username || (owner ? await ownerUser(owner) : '');

    return user === null ? null : user ? defaultsOf({ user, groups: ['system:authenticated', 'system:cattle:authenticated'] }, false) : false;
  }

  /** `{ finish }` while something is unfinished, else nothing: a caller after Finish is as it always was. */
  async function unfinished() {
    const left = String(await Promise.resolve().then(finish).catch(() => '') || '');

    return left ? { finish: left } : {};
  }

  /**
   * The agent pod's caller (P2.7): the person its record names, under every name they go by (callerClassNames, from
   * their Rancher user's principals), an administrator by their own review. A record whose owner names no Rancher
   * user keeps its names and is no administrator. With no record it is nobody's, and `finish` says why. A person's own
   * pod (phase 3) is the same for the record of its namespace's person.
   */
  async function agentCaller(placement) {
    let record;

    try {
      record = await agentPerson(placement);
    } catch (e) {
      return {
        ...placement, names: [], admin: null, person: '', why: `the person records could not be read: ${ String(e?.message || e).slice(0, 120) }`,
      };
    }
    // A person's own pod is theirs alone (2.2), and the adopted pod in dev-agents is only for the record that names it (R2, P3.13).
    if (placement.userId && String(record?.userId || '') !== placement.userId) {
      record = null;
    } else if (!placement.userId && record && !record.legacy && record.agentPod !== undefined && String(record.agentPod) !== `${ placement.namespace }/${ agentApp }`) {
      record = null;
    }
    if (!record?.owner) {
      return {
        ...placement, names: [], admin: false, person: '', why: placement.userId ? `no active person record for ${ placement.userId }` : 'no person record names the agent pod', finish: '', ...(await unfinished()),
      };
    }
    const owner = String(record.owner);
    const rows = await userRows();
    const user = String(record.userId || '') && Array.isArray(rows) && rows.some((u) => u?.metadata?.name === record.userId) ? String(record.userId) : await ownerUser(owner);
    const row = Array.isArray(rows) ? rows.find((u) => u?.metadata?.name === user) : null;
    const rights = await rightsOf(user);

    return {
      ...placement,
      names:  [...new Set([...(user ? callerClassNames({ username: user, extra: { principalid: row?.principalIds || [] } }) : []), owner])],
      admin:  rights.admin,
      user:   rights.user,
      person: owner,
      ...(await unfinished()),
    };
  }

  /** A person the aggregator vouched for. */
  async function person(who) {
    const extra = who?.extra && typeof who.extra === 'object' ? who.extra : {};
    const subject = { user: String(who?.username || ''), groups: who?.groups || [], extra, ...(who?.uid ? { uid: who.uid } : {}) };
    const admin = await adminOf(subject);

    return {
      class: 'person', why: '', names: callerClassNames(who), username: String(who?.username || ''), namespace: '',
      admin, user: await userOf(subject, admin), subject,
      ...(await unfinished()),
    };
  }

  /** The groups Rancher last saw a user in, as `groups` answered; null when they could not be read, which is asked again soon. */
  async function groupsOf(user) {
    const held = userGroups.get(user);

    if (held && held.until > now()) {
      return held.groups;
    }
    const found = await callerClassTwice(() => groups(user)).then((list) => list || [], () => null);

    keep(userGroups, user, { groups: found, until: now() + (found ? CALLER_CLASS_ADMIN_MS : CALLER_CLASS_UNPLACED_MS) });

    return found;
  }

  /**
   * What a Rancher user who is not the one calling may do: an administrator, or allowed Workbench's API, each null when
   * it could not be told. They are judged with their Rancher groups, since either right may be given to one: while those
   * cannot be read a yes stands, and a no may only be a right nobody could see. `nobody` answers for no user.
   */
  async function rightsOf(user, nobody = false) {
    if (!user) {
      return user === null ? { admin: null, user: null } : { admin: nobody, user: nobody };
    }
    const theirs = await groupsOf(user);
    const subject = { user, groups: ['system:authenticated', 'system:cattle:authenticated', ...(theirs || [])] };
    const told = (answer) => (theirs || answer ? answer : null);
    const admin = await adminOf(subject);

    return { admin: told(admin), user: told(await userOf(subject, admin)) };
  }

  /** Every held answer let go: who may do what was just changed. */
  function forgetRights() {
    admins.clear();
    userGroups.clear();
  }

  /** Whether a workspace command's proof holds for this placement: its claims, or why not. */
  async function proven(placement, proof) {
    if (!proof) {
      return { claims: null, why: '' };
    }
    try {
      if (!verify) {
        throw new Error('this dev-api checks no proofs');
      }
      const claims = await verify({ proof, workspace: placement.workspace, owner: placement.owner || '' });

      counts.proofs += 1;

      return { claims, why: '' };
    } catch (e) {
      counts.proofsRefused += 1;

      return { claims: null, why: String(e?.message || e).slice(0, 160) };
    }
  }

  /**
   * A workspace's pod: nobody, with the owner it may act as where the guard allows it without a proof. With a proof
   * that holds it is the person the proof names, who is that owner (the proof holds only while they are), so it acts
   * with the owner's names and rights and nothing more.
   */
  async function workspaceCaller(placement, proof = '') {
    const owner = placement.owner || '';
    // Nobody's workspace, or one whose owner label names nobody (written under an older derivation), is an
    // administrator's: that is the spec's "an unowned record counts as an administrator's".
    const ownerRights = await rightsOf(owner ? await ownerUser(owner) : '', true);
    const asOwner = {
      names: owner ? [owner] : [],
      admin: ownerRights.admin,
      user:  ownerRights.user,
    };
    const { claims, why } = await proven(placement, proof);
    let asActor = asOwner;

    if (claims && claims.p && claims.p !== owner) {
      const actorOwner = String(claims.p);
      const actorUser = await ownerUser(actorOwner);
      const actorRights = await rightsOf(actorUser);
      const rows = actorUser ? await userRows() : null;
      const actorRow = Array.isArray(rows) ? rows.find((u) => u?.metadata?.name === actorUser) : null;

      asActor = {
        names: [...new Set([...(actorUser ? callerClassNames({ username: actorUser, extra: { principalid: actorRow?.principalIds || [] } }) : []), actorOwner])],
        admin: actorRights.admin,
        user:  actorRights.user,
      };
    }

    return {
      ...placement,
      proof:   claims ? { person: String(claims.p || ''), origin: String(claims.o || ''), ...(claims.c ? { conversation: String(claims.c) } : {}) } : null,
      ...(why ? { proofRefused: why } : {}),
      names:   claims ? asActor.names : [],
      admin:   claims ? asActor.admin : false,
      user:    claims ? asActor.user : false,
      asOwner,
      ...(await unfinished()),
    };
  }

  /**
   * The caller of one request: `person` (the aggregator's, or null), the connection's address, the two headers a
   * passed-on write carries (`hop`, `from`), and a workspace command's `proof`, which only a workspace's pod is
   * asked about.
   */
  async function of({
    person: who = null, ip: address = '', hop = '', from = '', proof = '',
  } = {}) {
    if (who) {
      return person(who);
    }
    let ip = String(address || '').replace(/^::ffff:/, '');
    let forwarded = false;

    if (hop && from && await peer(ip)) {
      ip = String(from).replace(/^::ffff:/, '');
      forwarded = true;
    }
    if (!ip || ip === '127.0.0.1' || ip === '::1') {
      return {
        class: 'service', why: forwarded ? 'passed on from this pod' : 'this pod', names: [], admin: true, namespace: '', ip,
      };
    }
    if (await peer(ip)) {
      return {
        class: 'service', why: 'a dev-api pod', names: [], admin: true, namespace: '', ip,
      };
    }
    const rawProof = String(proof || '').trim();

    if (verifyDownstream && rawProof.startsWith(`${ CALLER_CLASS_DOWNSTREAM_PREFIX }.`)) {
      try {
        const claims = await verifyDownstream({ proof: rawProof });

        counts.proofs += 1;

        return {
          class: 'service', why: 'downstream proof', actor: String(claims?.a || 'dev-api'), names: [], admin: true, namespace: '', ip, forwarded,
        };
      } catch (e) {
        counts.proofsRefused += 1;

        return {
          class: 'unproven', why: `downstream proof refused: ${ String(e?.message || e).slice(0, 120) }`, names: [], admin: false, namespace: '', ip, forwarded,
        };
      }
    }
    const placement = await place(ip);

    if (placement.class === 'agent') {
      return { ...(await agentCaller(placement)), ip, forwarded };
    }
    if (placement.class === 'workspace') {
      return { ...(await workspaceCaller(placement, String(proof || '').trim())), ip, forwarded };
    }

    return {
      ...placement, ip, forwarded, names: [], admin: false,
    };
  }

  function report() {
    return {
      ...counts, addresses: placed.size, admins: admins.size, users: Array.isArray(userList.value) ? userList.value.length : null,
    };
  }

  return {
    of, place, forget, ownerUser, rightsOf, forgetRights, defaultsOf: defaultsFor, report,
  };
}
