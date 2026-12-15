// Multi-user phase 3's migration `agent-login` (P3.12; designs/multi-user/phase3-plan.md 2.6 and 2.10): the adopted
// person's Claude Code sign-in, from phase 2's one shared place into their own, both as agent-places.mjs names them,
// so the one place rule holds here too.
//
// - One item whenever somebody is adopted, even with no sign-in to copy: this migration's applied state is what moves
//   where their pod's sync reads and writes (agentPlaces, 2.8's rule), and Undo can take back only an item the runner
//   kept as `applied`. So apply answers `applied` for every item it accepts, and makes the new Secret when there is
//   none, since the sync only patches one.
// - Only the `claudeAiOauth` block moves, as the sync moves it (seed/claude-credentials.mjs); whatever else the new
//   Secret holds stays. The newer sign-in wins, by `expiresAt`: the old one is copied when the new place has none or an
//   older one, and the new place's is kept otherwise (`kept-newer`). A copy over a sign-in this migration did not put
//   there is `replaced`. What was copied is judged by the record kept on the new Secret (MIGRATE_P2_COPIED, pm N=26),
//   never by the reports, which age out.
// - apply refuses an old sign-in that changed since the plan (M2). The old place is never written (M5) and is named in
//   `kept`. restore writes nothing and deletes nothing (decision 14): Undo takes the migration back, agentPlaces names
//   the old place again, and the pod's sync, newest wins, catches it up from the pod's own copy.
// - drift: one /system/health line while the old place holds a sign-in newer than the new place's and not the one
//   copied, such as phase 2's daemon still pushing there, so the migration is planned again.
//
// Values appear only as 16-hex sha256 prefixes, with `expiresAt` (2.10). Inlined into server.mjs by gen-dev-api.mjs, so
// every top-level name starts with `migrateP3Login` or `MIGRATE_P3_LOGIN_`. Handed in (`deps`):
//   k8s(path, init)  the apiserver as dev-api, throwing with `status`
//   hash(text)       sha256, hex
//   adopted()        the adopted person's record, or null (person-adopt's, phase 2)
import { agentPlaces, AGENT_PLACES_OLD } from './agent-places.mjs';
import { migrateP2Copied, migrateP2CopiedNext, migrateP2Short, MIGRATE_P2_COPIED } from './migrate-p2.mjs';

const MIGRATE_P3_LOGIN_NAME = 'agent-login';
/** The one unit, and its entry in the record on the new Secret. */
const MIGRATE_P3_LOGIN_UNIT = 'login';
/** The key the sign-in file is under in both places, as the sync writes it. */
const MIGRATE_P3_LOGIN_KEY = 'credentials.json';
/** What a write of this migration's says made it (2.6). */
export const MIGRATE_P3_LOGIN_BY = `migration:${ MIGRATE_P3_LOGIN_NAME }`;
/** The /system/health line while the old place holds a newer sign-in than the one copied (2.10). */
export const MIGRATE_P3_LOGIN_DRIFT = 'agent-login: the agent\'s old Claude Code sign-in is newer than its copy: plan Finish again';

function migrateP3LoginGet(k8s, place) {
  return k8s(`/api/v1/namespaces/${ place.namespace }/secrets/${ place.name }`).catch((e) => (Number(e?.status) === 404 ? null : Promise.reject(e)));
}

/** A Secret's sign-in file as an object, {} when it has none or it does not read as one. */
function migrateP3LoginFile(secret) {
  try {
    const file = JSON.parse(Buffer.from(String(secret?.data?.[MIGRATE_P3_LOGIN_KEY] || ''), 'base64').toString('utf8'));

    return file && typeof file === 'object' && !Array.isArray(file) ? file : {};
  } catch {
    return {};
  }
}

/** A Secret's sign-in as a report shows it, `{ login, expiresAt }`, or null when it holds none. */
function migrateP3LoginSeen(hash, secret) {
  const block = migrateP3LoginFile(secret).claudeAiOauth;

  return block && typeof block === 'object' ? { login: migrateP2Short(hash, JSON.stringify(block)), expiresAt: Number(block.expiresAt) || 0 } : null;
}

/** The adopted person and both places, or null when nobody is adopted. The target is theirs whatever is applied now. */
async function migrateP3LoginWhere(deps) {
  const person = await deps.adopted();
  const target = person ? agentPlaces(person, () => true)?.login : null;

  return target ? { person, target } : null;
}

/** The plan: reads both places and writes nothing. */
async function migrateP3LoginPlan(deps) {
  const where = await migrateP3LoginWhere(deps);

  if (!where) {
    return { items: [], counts: { logins: 0 }, notes: ['Nobody is adopted, so there is no sign-in to move.'] };
  }
  const [old, target] = await Promise.all([migrateP3LoginGet(deps.k8s, AGENT_PLACES_OLD.login), migrateP3LoginGet(deps.k8s, where.target)]);
  const from = migrateP3LoginSeen(deps.hash, old);

  return {
    items: [{
      id:      MIGRATE_P3_LOGIN_NAME,
      kind:    MIGRATE_P3_LOGIN_UNIT,
      person:  migrateP2Short(deps.hash, where.person.owner),
      sources: old?.metadata?.uid ? [String(old.metadata.uid)] : [],
      from,
      to:      migrateP3LoginSeen(deps.hash, target),
    }],
    counts: { logins: from ? 1 : 0 },
    notes:  [
      from ? 'The old sign-in stays where it is, unread once this is applied.' : 'The old place holds no sign-in, so nothing is copied; the agent keeps its sign-in in its person\'s own place from now on.',
    ],
  };
}

async function migrateP3LoginApply(item, deps) {
  const short = (v) => migrateP2Short(deps.hash, v);
  const where = await migrateP3LoginWhere(deps);

  if (!where || short(where.person.owner) !== item.person) {
    return { state: 'failed', why: 'The adopted person is not the one planned: plan again.' };
  }
  const old = await migrateP3LoginGet(deps.k8s, AGENT_PLACES_OLD.login);
  const from = migrateP3LoginSeen(deps.hash, old);

  // M2: a sign-in refreshed or replaced since the plan is a new plan's, never written from this one.
  if (JSON.stringify(from) !== JSON.stringify(item.from ?? null)) {
    return { state: 'failed', why: 'The agent\'s Claude Code sign-in changed since the plan: plan again.' };
  }
  const target = await migrateP3LoginGet(deps.k8s, where.target);
  const to = migrateP3LoginSeen(deps.hash, target);
  const copied = migrateP2Copied(target?.metadata);
  let act = 'kept-newer';

  if (!from) {
    act = 'nothing';
  } else if (!to) {
    act = 'copy';
  } else if (to.login === from.login) {
    act = 'already';
  } else if (from.expiresAt > to.expiresAt) {
    act = to.login === copied[MIGRATE_P3_LOGIN_UNIT] ? 'copy' : 'replaced';
  }
  const record = JSON.stringify(migrateP2CopiedNext(copied, from ? { [MIGRATE_P3_LOGIN_UNIT]: { act, source: from.login } } : {}));
  const write = act === 'copy' || act === 'replaced';

  if (!target || write || record !== JSON.stringify(copied)) {
    const at = `/api/v1/namespaces/${ where.target.namespace }/secrets`;
    const meta = target?.metadata || {};
    const file = { ...migrateP3LoginFile(target), claudeAiOauth: migrateP3LoginFile(old).claudeAiOauth };
    const body = {
      apiVersion: 'v1',
      kind:       'Secret',
      type:       'Opaque',
      metadata:   {
        ...(target ? { resourceVersion: meta.resourceVersion } : {}),
        namespace:   where.target.namespace,
        name:        where.target.name,
        labels:      { ...(meta.labels || {}), 'dev.rancher.io/owner': String(where.person.owner) },
        annotations: { ...(meta.annotations || {}), ...(write ? { 'dev.rancher.io/written-by': MIGRATE_P3_LOGIN_BY } : {}), [MIGRATE_P2_COPIED]: record },
      },
      data: { ...(target?.data || {}), ...(write ? { [MIGRATE_P3_LOGIN_KEY]: Buffer.from(JSON.stringify(file)).toString('base64') } : {}) },
    };

    await deps.k8s(target ? `${ at }/${ where.target.name }` : at, { method: target ? 'PUT' : 'POST', body: JSON.stringify(body) });
    const back = await migrateP3LoginGet(deps.k8s, where.target);

    if (!back || JSON.stringify(migrateP2Copied(back.metadata)) !== record || (write && migrateP3LoginSeen(deps.hash, back)?.login !== from.login)) {
      return { state: 'failed', why: 'The agent\'s Claude Code sign-in did not read back as written.' };
    }
  }
  const both = { target: to, source: from };

  return {
    state: 'applied',
    act,
    wrote: write ? { [MIGRATE_P3_LOGIN_UNIT]: from.login } : {},
    ...(act === 'kept-newer' ? { keptNewer: { [MIGRATE_P3_LOGIN_UNIT]: both } } : {}),
    ...(act === 'replaced' ? { replaced: { [MIGRATE_P3_LOGIN_UNIT]: both } } : {}),
    kept:  old?.metadata?.uid ? [`Secret uid ${ old.metadata.uid }`] : [],
  };
}

/** Back to the old place: nothing is written. Undo takes this migration back, and agent-places names the old place. */
async function migrateP3LoginRestore() {
  return { state: 'restored' };
}

/** The new place is there, holding a sign-in at least as new as the one planned (M12). */
async function migrateP3LoginVerify(item, deps) {
  const where = await migrateP3LoginWhere(deps);
  const target = where ? await migrateP3LoginGet(deps.k8s, where.target) : null;
  const there = migrateP3LoginSeen(deps.hash, target);

  if (!target) {
    return { ok: false, why: 'the agent\'s Claude Code sign-in has no place of its person\'s own' };
  }

  return !item.from || (there && there.expiresAt >= item.from.expiresAt) ? { ok: true } : { ok: false, why: 'its person\'s own place holds an older sign-in than the one copied' };
}

/** /system/health's line while an applied copy's old place holds a newer sign-in than the new place, not the one copied. */
async function migrateP3LoginDrift(newest, deps) {
  const applied = (newest?.report?.items || []).some((item) => newest.results?.[item.id]?.state === 'applied');
  const where = applied ? await migrateP3LoginWhere(deps) : null;

  if (!where) {
    return [];
  }
  const [old, target] = await Promise.all([migrateP3LoginGet(deps.k8s, AGENT_PLACES_OLD.login), migrateP3LoginGet(deps.k8s, where.target)]);
  const from = migrateP3LoginSeen(deps.hash, old);

  return from && from.login !== migrateP2Copied(target?.metadata)[MIGRATE_P3_LOGIN_UNIT] && from.expiresAt > (migrateP3LoginSeen(deps.hash, target)?.expiresAt || 0) ? [MIGRATE_P3_LOGIN_DRIFT] : [];
}

/** `agent-login`, as migrate-p1.mjs's runner takes one; server.mjs adds `deps`. */
export const MIGRATE_P3_LOGIN = {
  name:    MIGRATE_P3_LOGIN_NAME,
  title:   'The adopted person\'s Claude Code sign-in into their private namespace',
  label:   'Move the agent\'s Claude Code sign-in to its person\'s own place',
  plan:    migrateP3LoginPlan,
  apply:   migrateP3LoginApply,
  restore: migrateP3LoginRestore,
  verify:  migrateP3LoginVerify,
  drift:   migrateP3LoginDrift,
  // M8's word for the sheet (FINISH_UPDATE_COUNT_WORDS' `agentLogin`): the sign-in that moves, or none.
  count:   (report) => ({ agentLogin: (report?.items || []).filter((item) => item.from).length }),
};
