// Multi-user phase 3's migration `agent-credential` (P3.12; designs/multi-user/phase3-plan.md 2.7 and 2.10): the
// adopted person's agent credential, `dev-agents/agent-credential` (the Rancher token the page mints for the agent pod,
// `token`, `user` and `tokenId`), copied whole into their own place, `dev-u-<id>/agent-credential`, which agent-places
// names once this is applied. Anyone else's pod started in phase 3 with its own credential.
//
// - One item whenever somebody is adopted, even with nothing to copy: this migration's applied state is what moves
//   where their pod reads, and Undo can take back only an item the runner kept as `applied`, so apply answers
//   `applied` for every item it accepts and says what it did in `act` (as agent-login does).
// - It is the adopted person's only when its `user` is their user id. Anything else (a token minted for somebody else
//   while the one pod was shared) is left where it is: the item says `skipped: not theirs`, nothing is copied, and the
//   page mints them one in their own place the next time it opens.
// - The newest save wins, by phase 2's rule (migrate-p2.mjs migrateP2Newest) over the whole credential, against what
//   this migration last copied: the record kept on the copy itself (MIGRATE_P2_COPIED, pm N=26), carried forward by
//   every apply and left by restore, so it never ages out with the reports. The token's creation time is not in the
//   Secret (only its id is), and each place is written only while it is the person's place (the old one before Finish
//   and after an Undo, the new one between), so a change since the last copy is the later one: an old place changed
//   since is copied (`replaced` when the new place changed too), a new place changed alone is kept (`kept-newer`).
// - apply refuses a credential changed since the plan (M2). The old Secret is never written (M5) and is listed in the
//   result's `kept`. restore writes nothing: Undo takes the migration back, and agent-places names the old place again.
// - drift(newest, deps): one /system/health line while the old place no longer holds what the applied plan read there,
//   such as a tab from before R1 writing it, so the migration is planned again.
//
// Values appear only as 16-hex sha256 prefixes (2.8). Inlined into server.mjs by gen-dev-api.mjs, so every top-level
// name starts with `migrateP3Credential` or `MIGRATE_P3_CREDENTIAL_`. Everything outside is handed in (`deps`):
//   k8s(path, init)  the apiserver as dev-api, throwing with `status`
//   hash(text)       sha256, hex
//   adopted()        the adopted person's record, or null (person-adopt's, phase 2)
import {
  migrateP2Copied, migrateP2CopiedNext, migrateP2Newest, migrateP2Short, MIGRATE_P2_COPIED,
} from './migrate-p2.mjs';
import { agentPlaces, AGENT_PLACES_MIGRATIONS, AGENT_PLACES_OLD } from './agent-places.mjs';

// Its name is the new Secret's too, so it comes from agent-places.mjs, which alone names a place (the placement test).
const MIGRATE_P3_CREDENTIAL_NAME = AGENT_PLACES_MIGRATIONS.credential;
/** The one unit: the credential is judged whole, a token without its user or id is no credential. */
const MIGRATE_P3_CREDENTIAL_UNIT = 'credential';
/** What a write of this migration's says made it (2.6). */
export const MIGRATE_P3_CREDENTIAL_BY = `migration:${ MIGRATE_P3_CREDENTIAL_NAME }`;
/** The /system/health line while the old credential changed after it was copied (2.10). */
export const MIGRATE_P3_CREDENTIAL_DRIFT = 'agent-credential: the agent\'s old Rancher token changed after it was copied: plan Finish again';
const MIGRATE_P3_CREDENTIAL_DONE = ['applied'];

function migrateP3CredentialGet(k8s, place) {
  return k8s(`/api/v1/namespaces/${ place.namespace }/secrets/${ place.name }`).catch((e) => (Number(e?.status) === 404 ? null : Promise.reject(e)));
}

/** A credential's text as a copy carries it: its keys in order, as the Secret holds them (base64). '' for none. */
export function migrateP3CredentialText(secret) {
  const data = secret?.data || {};
  const keys = Object.keys(data).sort();

  return keys.length ? JSON.stringify(Object.fromEntries(keys.map((k) => [k, String(data[k])]))) : '';
}

/** The `user` a credential was minted for, decoded; '' for none. */
export function migrateP3CredentialUser(secret) {
  return secret?.data?.user ? Buffer.from(String(secret.data.user), 'base64').toString('utf8').trim() : '';
}

/** The adopted person and both places, or null when nobody is adopted. The target is theirs whatever is applied now. */
async function migrateP3CredentialWhere(deps) {
  const person = await deps.adopted();
  const target = person ? agentPlaces(person, () => true)?.credential : null;

  return target ? { person, source: AGENT_PLACES_OLD.credential, target } : null;
}

/** The plan: reads and writes nothing. One item while somebody is adopted, whatever the old place holds. */
async function migrateP3CredentialPlan(deps) {
  const short = (v) => migrateP2Short(deps.hash, v);
  const where = await migrateP3CredentialWhere(deps);

  if (!where) {
    return { items: [], counts: { credentials: 0 }, notes: ['Nobody is adopted, so there is no agent credential to move.'] };
  }
  const secret = await migrateP3CredentialGet(deps.k8s, where.source);
  const text = migrateP3CredentialText(secret);
  const user = migrateP3CredentialUser(secret);
  const skipped = !text ? 'nothing there' : user !== String(where.person.userId || '') ? 'not theirs' : '';
  const old = `${ where.source.namespace }/${ where.source.name }`;
  const said = {
    'not theirs':    `skipped: not theirs. ${ old } was minted for ${ user ? `user ${ short(user) }` : 'nobody' }, not the adopted person, so it stays where it is.`,
    'nothing there': `${ old } holds no credential, so there is nothing to copy.`,
    '':              'The old credential stays where it is, unread once this is applied.',
  };

  return {
    items: [{
      id:      MIGRATE_P3_CREDENTIAL_NAME,
      kind:    MIGRATE_P3_CREDENTIAL_UNIT,
      person:  short(where.person.owner),
      user:    user ? short(user) : '',
      sources: secret?.metadata?.uid ? [String(secret.metadata.uid)] : [],
      from:    text ? short(text) : '',
      ...(skipped ? { skipped } : {}),
    }],
    counts: { credentials: skipped ? 0 : 1 },
    notes:  [said[skipped]],
  };
}

async function migrateP3CredentialApply(item, deps) {
  const short = (v) => migrateP2Short(deps.hash, v);
  const where = await migrateP3CredentialWhere(deps);

  if (!where || short(where.person.owner) !== item.person) {
    return { state: 'failed', why: 'The adopted person is not the one planned: plan again.' };
  }
  const secret = await migrateP3CredentialGet(deps.k8s, where.source);
  const text = migrateP3CredentialText(secret);
  const user = migrateP3CredentialUser(secret);

  // M2: a credential changed since the plan is a new plan's, never written from this one.
  if ((text ? short(text) : '') !== item.from || (user ? short(user) : '') !== item.user) {
    return { state: 'failed', why: 'The agent credential changed since the plan: plan again.' };
  }
  const kept = secret?.metadata?.uid ? [`Secret uid ${ secret.metadata.uid }`] : [];

  // Every accepted item is `applied`, the one state Undo can take back (migrate-p1.mjs migrateP1Restorable): it is this
  // migration's applied state that moves where the pod reads, so one with nothing copied moves it too. `act` says what.
  if (item.skipped) {
    return {
      state: 'applied', act: 'skipped', skipped: item.skipped, wrote: {}, kept,
    };
  }
  const target = await migrateP3CredentialGet(deps.k8s, where.target);
  const there = migrateP3CredentialText(target);
  const copied = migrateP2Copied(target?.metadata);
  const act = migrateP2Newest({ source: item.from, copied: copied[MIGRATE_P3_CREDENTIAL_UNIT] || '', target: there ? short(there) : '' });
  const record = JSON.stringify(migrateP2CopiedNext(copied, { [MIGRATE_P3_CREDENTIAL_UNIT]: { act, source: item.from } }));
  const write = act === 'copy' || act === 'replaced';

  if (write || record !== JSON.stringify(copied)) {
    const at = `/api/v1/namespaces/${ where.target.namespace }/secrets`;
    const meta = target?.metadata || {};
    const body = {
      apiVersion: 'v1',
      kind:       'Secret',
      type:       'Opaque',
      metadata:   {
        ...(target ? { resourceVersion: meta.resourceVersion } : {}),
        namespace:   where.target.namespace,
        name:        where.target.name,
        labels:      { ...(meta.labels || {}), 'dev.rancher.io/owner': String(where.person.owner) },
        annotations: { ...(meta.annotations || {}), ...(write ? { 'dev.rancher.io/written-by': MIGRATE_P3_CREDENTIAL_BY } : {}), [MIGRATE_P2_COPIED]: record },
      },
      data: write ? { ...secret.data } : { ...(target?.data || {}) },
    };

    await deps.k8s(target ? `${ at }/${ where.target.name }` : at, { method: target ? 'PUT' : 'POST', body: JSON.stringify(body) });
    const back = await migrateP3CredentialGet(deps.k8s, where.target);

    if (JSON.stringify(migrateP2Copied(back?.metadata)) !== record || (write && short(migrateP3CredentialText(back)) !== item.from)) {
      return { state: 'failed', why: 'The agent credential did not read back as written.' };
    }
  }
  const both = { target: there ? short(there) : '', source: item.from };

  return {
    state: 'applied',
    act,
    wrote: write ? { [MIGRATE_P3_CREDENTIAL_UNIT]: item.from } : {},
    ...(act === 'kept-newer' ? { keptNewer: { [MIGRATE_P3_CREDENTIAL_UNIT]: both } } : {}),
    ...(act === 'replaced' ? { replaced: { [MIGRATE_P3_CREDENTIAL_UNIT]: both } } : {}),
    kept,
  };
}

/** Back to the old place: nothing is written. Undo takes this migration back, and agent-places names the old place. */
async function migrateP3CredentialRestore() {
  return { state: 'restored' };
}

/** The copy is there, its record naming what was copied (M12); an item with nothing to copy has nothing to check. */
async function migrateP3CredentialVerify(item, deps) {
  if (item.skipped) {
    return { ok: true };
  }
  const where = await migrateP3CredentialWhere(deps);
  const target = where ? await migrateP3CredentialGet(deps.k8s, where.target) : null;

  if (!migrateP3CredentialText(target)) {
    return { ok: false, why: 'the agent credential is not in its person\'s own place' };
  }

  return migrateP2Copied(target.metadata)[MIGRATE_P3_CREDENTIAL_UNIT] === item.from ? { ok: true } : { ok: false, why: 'the copy\'s record names another credential' };
}

/** /system/health's line while an applied copy's old place holds something other than what was copied. */
async function migrateP3CredentialDrift(newest, deps) {
  const done = (newest?.report?.items || []).filter((item) => MIGRATE_P3_CREDENTIAL_DONE.includes(newest.results?.[item.id]?.state));

  if (!done.length) {
    return [];
  }
  const text = migrateP3CredentialText(await migrateP3CredentialGet(deps.k8s, AGENT_PLACES_OLD.credential));
  const now = text ? migrateP2Short(deps.hash, text) : '';

  // Any change counts, an item that copied nothing included: a credential written there since is read by nobody.
  return done.some((item) => now !== item.from) ? [MIGRATE_P3_CREDENTIAL_DRIFT] : [];
}

/** The migration, as migrate-p1.mjs's runner takes one; server.mjs adds `deps`. */
export const MIGRATE_P3_CREDENTIAL = {
  name:    MIGRATE_P3_CREDENTIAL_NAME,
  title:   'The adopted person\'s agent credential into their private namespace',
  label:   'Move the agent\'s Rancher token to its person\'s own place',
  plan:    migrateP3CredentialPlan,
  apply:   migrateP3CredentialApply,
  restore: migrateP3CredentialRestore,
  verify:  migrateP3CredentialVerify,
  drift:   migrateP3CredentialDrift,
  // M8's word for the sheet (FINISH_UPDATE_COUNT_WORDS' `agentCredential`): one token, or none to move.
  count:   (report) => ({ agentCredential: (report?.items || []).filter((item) => item.from && !item.skipped).length }),
};
