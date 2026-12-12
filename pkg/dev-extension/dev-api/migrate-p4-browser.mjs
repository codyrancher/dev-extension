// Multi-user phase 4's migration `browser-adopt` (P4.10; designs/multi-user/phase4-plan.md, 2.9; M1-M8, M12, M13):
// keeps the adopted person's `dev-system/github-browser` Deployment untouched in place (never rolled or restarted),
// records `browser: 'dev-system/github-browser'` and `browserPath` on their `dev-u-<id>/person` record, and copies
// `dev-system/dev-github-signin` and `dev-system/dev-browser-contexts` into `dev-u-<id>/github-signin` and
// `dev-u-<id>/browser-contexts` with per-unit hashes and newest-wins (M13) across Undo/re-Finish.
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `migrateP4` or `MIGRATE_P4_`.
import { personIdNamespace, PERSON_ID_RECORD } from '../person-id.mjs';
import { personBrowserAdopted, PERSON_BROWSER_ADOPTED } from './person-browser.mjs';
import { PERSON_RECORD_KEY } from './person-record.mjs';
import { migrateP2Copied, migrateP2CopiedNext, migrateP2Short, MIGRATE_P2_COPIED } from './migrate-p2.mjs';

export const MIGRATE_P4_BROWSER_NAME = 'browser-adopt';
export const MIGRATE_P4_BROWSER_BY = `migration:${ MIGRATE_P4_BROWSER_NAME }`;
export const MIGRATE_P4_BROWSER_OLD = {
  deployment: { namespace: PERSON_BROWSER_ADOPTED.namespace, name: PERSON_BROWSER_ADOPTED.name },
  signin:     { namespace: 'dev-system', name: 'dev-github-signin', key: 'signin.json' },
  contexts:   { namespace: 'dev-system', name: 'dev-browser-contexts', key: 'contexts.json' },
};
export const MIGRATE_P4_BROWSER_NEW = {
  signin:   { name: 'github-signin', key: 'signin.json' },
  contexts: { name: 'browser-contexts', key: 'contexts.json' },
};

/** Phase 4's migration registry (1 entry: `browser-adopt`), using Designer §2.2's exact label. */
export const MIGRATE_P4_REGISTRY = [
  {
    name:  MIGRATE_P4_BROWSER_NAME,
    step:  'P4.10',
    phase: 4,
    label: 'Keep the GitHub browser session with its person',
  },
];

/** Tag each entry of the runner's list with its phase (4, 3, 2, or 1). */
export function migrateP4Phased(list, phase2 = [], phase3 = []) {
  const two = new Set((phase2 || []).map((r) => r.name));
  const three = new Set((phase3 || []).map((r) => r.name));
  const four = new Set(MIGRATE_P4_REGISTRY.map((r) => r.name));

  return (Array.isArray(list) ? list : []).map((m) => ({
    ...m,
    phase: four.has(m?.name) ? 4 : three.has(m?.name) ? 3 : two.has(m?.name) ? 2 : 1,
  }));
}

/**
 * Where `person`'s browser sign-in asks and context records live.
 * Adopted person reads `dev-system/dev-github-signin` and `dev-system/dev-browser-contexts` until
 * `browser-adopt` is applied; everyone else (and the adopted person after Finish) reads `dev-u-<id>/*`.
 */
export function migrateP4BrowserPlaces(person, applied = false) {
  if (!person) {
    return null;
  }
  const ns = personIdNamespace(String(person.userId || ''));
  const legacy = personBrowserAdopted(person) && (!applied || person.record === false);

  if (!legacy && !ns) {
    return null;
  }

  return {
    legacy,
    signin: legacy
      ? { ...MIGRATE_P4_BROWSER_OLD.signin, legacy: true }
      : { namespace: ns, ...MIGRATE_P4_BROWSER_NEW.signin, legacy: false },
    contexts: legacy
      ? { ...MIGRATE_P4_BROWSER_OLD.contexts, legacy: true }
      : { namespace: ns, ...MIGRATE_P4_BROWSER_NEW.contexts, legacy: false },
  };
}

function migrateP4CmGet(k8s, namespace, name) {
  return k8s(`/api/v1/namespaces/${ namespace }/configmaps/${ name }`).catch((e) => (Number(e?.status) === 404 ? null : Promise.reject(e)));
}

function migrateP4DepGet(k8s, namespace, name) {
  return k8s(`/apis/apps/v1/namespaces/${ namespace }/deployments/${ name }`).catch((e) => (Number(e?.status) === 404 ? null : Promise.reject(e)));
}

function migrateP4ParseJson(cm, key) {
  const raw = cm?.data?.[key];

  if (typeof raw !== 'string' || !raw.trim()) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw);

    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/** Summarize a `signin.json` ConfigMap into `{ hash, count, newestAt }` without leaking raw values. */
function migrateP4SigninSeen(hash, cm) {
  const doc = migrateP4ParseJson(cm, MIGRATE_P4_BROWSER_OLD.signin.key);
  const asks = Array.isArray(doc?.asks) ? doc.asks : [];

  if (!doc) {
    return null;
  }
  const newestAt = asks.reduce((max, a) => Math.max(max, Date.parse(a?.at || '') || 0), 0);

  return { hash: migrateP2Short(hash, JSON.stringify({ asks })), count: asks.length, newestAt };
}

/** Summarize a `contexts.json` ConfigMap into `{ hash, count, newestAt }` without leaking raw values. */
function migrateP4ContextsSeen(hash, cm) {
  const doc = migrateP4ParseJson(cm, MIGRATE_P4_BROWSER_OLD.contexts.key);
  const contexts = doc?.contexts && typeof doc.contexts === 'object' && !Array.isArray(doc.contexts) ? doc.contexts : null;

  if (!contexts) {
    return null;
  }
  const entries = Object.values(contexts);
  const newestAt = entries.reduce((max, r) => Math.max(max, Date.parse(r?.used || r?.created || '') || 0), 0);

  return { hash: migrateP2Short(hash, JSON.stringify({ contexts })), count: entries.length, newestAt };
}

async function migrateP4BrowserWhere(deps) {
  const person = await deps.adopted();
  const ns = person ? personIdNamespace(String(person.userId || '')) : '';

  return person && ns ? { person, ns } : null;
}

/** Plan: read `dev-system/github-browser`, old asks/contexts, and targets; write nothing. */
async function migrateP4BrowserPlan(deps) {
  const where = await migrateP4BrowserWhere(deps);

  if (!where) {
    return { items: [], counts: { signinAsks: 0, browserContexts: 0 }, notes: ['Nobody is adopted, so there is no GitHub browser to adopt.'] };
  }
  const [dep, oldSignin, oldContexts, newSignin, newContexts] = await Promise.all([
    migrateP4DepGet(deps.k8s, MIGRATE_P4_BROWSER_OLD.deployment.namespace, MIGRATE_P4_BROWSER_OLD.deployment.name),
    migrateP4CmGet(deps.k8s, MIGRATE_P4_BROWSER_OLD.signin.namespace, MIGRATE_P4_BROWSER_OLD.signin.name),
    migrateP4CmGet(deps.k8s, MIGRATE_P4_BROWSER_OLD.contexts.namespace, MIGRATE_P4_BROWSER_OLD.contexts.name),
    migrateP4CmGet(deps.k8s, where.ns, MIGRATE_P4_BROWSER_NEW.signin.name),
    migrateP4CmGet(deps.k8s, where.ns, MIGRATE_P4_BROWSER_NEW.contexts.name),
  ]);
  const fromSignin = migrateP4SigninSeen(deps.hash, oldSignin);
  const fromContexts = migrateP4ContextsSeen(deps.hash, oldContexts);
  const signinAsks = fromSignin?.count || 0;
  const browserContexts = fromContexts?.count || 0;
  const sources = [dep?.metadata?.uid, oldSignin?.metadata?.uid, oldContexts?.metadata?.uid].filter(Boolean).map(String);

  return {
    items: [{
      id:            MIGRATE_P4_BROWSER_NAME,
      kind:          'browser',
      person:        migrateP2Short(deps.hash, where.person.owner),
      deploymentUid: String(dep?.metadata?.uid || ''),
      browser:       `${ PERSON_BROWSER_ADOPTED.namespace }/${ PERSON_BROWSER_ADOPTED.name }`,
      browserPath:   String(deps.browserPath || ''),
      sources,
      from:          { signin: fromSignin, contexts: fromContexts },
      to:            { signin: migrateP4SigninSeen(deps.hash, newSignin), contexts: migrateP4ContextsSeen(deps.hash, newContexts) },
      counts:        { signinAsks, browserContexts },
    }],
    counts: { signinAsks, browserContexts },
    notes:  [
      'dev-system/github-browser stays running in place untouched; its sign-in asks and browser contexts are copied into its person\'s private namespace.',
    ],
  };
}

/** Copy one JSON ConfigMap with M13 newest-wins and `MIGRATE_P2_COPIED` tracking; never writes `old`. */
async function migrateP4CopyDoc({
  k8s, hash, unit, person, ns, name, key, oldCm, seenFn,
}) {
  const from = seenFn(hash, oldCm);
  const target = await migrateP4CmGet(k8s, ns, name);
  const to = seenFn(hash, target);
  const copied = migrateP2Copied(target?.metadata);
  let act = 'kept-newer';

  if (!from) {
    act = 'nothing';
  } else if (!to) {
    act = 'copy';
  } else if (to.hash === from.hash) {
    act = 'already';
  } else if (from.newestAt >= to.newestAt) {
    act = to.hash === copied[unit] ? 'copy' : 'replaced';
  }
  const record = JSON.stringify(migrateP2CopiedNext(copied, from ? { [unit]: { act, source: from.hash } } : {}));
  const write = act === 'copy' || act === 'replaced';

  if (!target || write || record !== JSON.stringify(copied)) {
    const at = `/api/v1/namespaces/${ ns }/configmaps`;
    const meta = target?.metadata || {};
    const emptyDefault = unit === 'signin' ? JSON.stringify({ asks: [] }) : JSON.stringify({ contexts: {} });
    const body = {
      apiVersion: 'v1',
      kind:       'ConfigMap',
      metadata:   {
        ...(target ? { resourceVersion: meta.resourceVersion } : {}),
        namespace:   ns,
        name,
        labels:      { ...(meta.labels || {}), 'dev.rancher.io/owner': String(person.owner) },
        annotations: {
          ...(meta.annotations || {}),
          ...(write ? { 'dev.rancher.io/written-by': MIGRATE_P4_BROWSER_BY } : {}),
          [MIGRATE_P2_COPIED]: record,
        },
      },
      data: {
        ...(target?.data || {}),
        ...(write ? { [key]: oldCm.data[key] } : (!target ? { [key]: emptyDefault } : {})),
      },
    };

    await k8s(target ? `${ at }/${ name }` : at, { method: target ? 'PUT' : 'POST', body: JSON.stringify(body) });
    const back = await migrateP4CmGet(k8s, ns, name);

    if (!back || JSON.stringify(migrateP2Copied(back.metadata)) !== record || (write && seenFn(hash, back)?.hash !== from.hash)) {
      return { ok: false, why: `${ ns }/${ name } did not read back as written.` };
    }
  }

  return {
    ok: true, act, from, to, write,
  };
}

/** Apply: stamp `browser` + `browserPath` on `dev-u-<id>/person` and copy asks + contexts; never touch `dev-system/*`. */
async function migrateP4BrowserApply(item, deps) {
  const where = await migrateP4BrowserWhere(deps);

  if (!where || migrateP2Short(deps.hash, where.person.owner) !== item.person) {
    return { state: 'failed', why: 'The adopted person is not the one planned: plan again.' };
  }
  const [oldSignin, oldContexts] = await Promise.all([
    migrateP4CmGet(deps.k8s, MIGRATE_P4_BROWSER_OLD.signin.namespace, MIGRATE_P4_BROWSER_OLD.signin.name),
    migrateP4CmGet(deps.k8s, MIGRATE_P4_BROWSER_OLD.contexts.namespace, MIGRATE_P4_BROWSER_OLD.contexts.name),
  ]);
  const fromNow = { signin: migrateP4SigninSeen(deps.hash, oldSignin), contexts: migrateP4ContextsSeen(deps.hash, oldContexts) };

  // M2: refuse if old asks or contexts changed between plan and apply.
  if (JSON.stringify(fromNow) !== JSON.stringify(item.from || { signin: null, contexts: null })) {
    return { state: 'failed', why: 'The GitHub browser asks or contexts changed since the plan: plan again.' };
  }

  // Record `browser` and `browserPath` on `dev-u-<id>/person` without rolling `dev-system/github-browser`.
  const personCm = await migrateP4CmGet(deps.k8s, where.ns, PERSON_ID_RECORD);

  if (!personCm) {
    return { state: 'failed', why: `Person record ${ where.ns }/${ PERSON_ID_RECORD } is missing.` };
  }
  const parsed = migrateP4ParseJson(personCm, PERSON_RECORD_KEY);

  if (!parsed) {
    return { state: 'failed', why: `Person record ${ where.ns }/${ PERSON_ID_RECORD } could not be parsed.` };
  }
  const wantBrowser = `${ PERSON_BROWSER_ADOPTED.namespace }/${ PERSON_BROWSER_ADOPTED.name }`;
  const wantPath = String(item.browserPath || deps.browserPath || parsed.browserPath || '');

  if (parsed.browser !== wantBrowser || (wantPath && parsed.browserPath !== wantPath)) {
    const nextRecord = { ...parsed, browser: wantBrowser, ...(wantPath ? { browserPath: wantPath } : {}) };
    const nextCm = {
      ...personCm,
      metadata: {
        ...personCm.metadata,
        annotations: { ...(personCm.metadata?.annotations || {}), 'dev.rancher.io/written-by': MIGRATE_P4_BROWSER_BY },
      },
      data: { ...(personCm.data || {}), [PERSON_RECORD_KEY]: `${ JSON.stringify(nextRecord, null, 2) }\n` },
    };

    await deps.k8s(`/api/v1/namespaces/${ where.ns }/configmaps/${ PERSON_ID_RECORD }`, { method: 'PUT', body: JSON.stringify(nextCm) });
  }

  const signinRes = await migrateP4CopyDoc({
    k8s: deps.k8s, hash: deps.hash, unit: 'signin', person: where.person, ns: where.ns, name: MIGRATE_P4_BROWSER_NEW.signin.name, key: MIGRATE_P4_BROWSER_NEW.signin.key, oldCm: oldSignin, seenFn: migrateP4SigninSeen,
  });

  if (!signinRes.ok) {
    return { state: 'failed', why: signinRes.why };
  }
  const contextsRes = await migrateP4CopyDoc({
    k8s: deps.k8s, hash: deps.hash, unit: 'contexts', person: where.person, ns: where.ns, name: MIGRATE_P4_BROWSER_NEW.contexts.name, key: MIGRATE_P4_BROWSER_NEW.contexts.key, oldCm: oldContexts, seenFn: migrateP4ContextsSeen,
  });

  if (!contextsRes.ok) {
    return { state: 'failed', why: contextsRes.why };
  }
  const wrote = {};
  const keptNewer = {};
  const replaced = {};

  for (const [unit, r] of [['signin', signinRes], ['contexts', contextsRes]]) {
    if (r.write && r.from) {
      wrote[unit] = r.from.hash;
    }
    if (r.act === 'kept-newer') {
      keptNewer[unit] = { target: r.to, source: r.from };
    }
    if (r.act === 'replaced') {
      replaced[unit] = { target: r.to, source: r.from };
    }
  }

  return {
    state: 'applied',
    wrote,
    ...(Object.keys(keptNewer).length ? { keptNewer } : {}),
    ...(Object.keys(replaced).length ? { replaced } : {}),
    kept:  [oldSignin?.metadata?.uid ? `ConfigMap uid ${ oldSignin.metadata.uid }` : '', oldContexts?.metadata?.uid ? `ConfigMap uid ${ oldContexts.metadata.uid }` : ''].filter(Boolean),
  };
}

/** Undo (M7): writes nothing to old places and deletes nothing; clearing the applied marker switches reads back. */
async function migrateP4BrowserRestore() {
  return { state: 'restored' };
}

/** Verify (M12): person record names `dev-system/github-browser` and target ConfigMaps exist with state >= planned. */
async function migrateP4BrowserVerify(item, deps) {
  const where = await migrateP4BrowserWhere(deps);

  if (!where) {
    return { ok: false, why: 'nobody is adopted' };
  }
  const [personCm, newSignin, newContexts] = await Promise.all([
    migrateP4CmGet(deps.k8s, where.ns, PERSON_ID_RECORD),
    migrateP4CmGet(deps.k8s, where.ns, MIGRATE_P4_BROWSER_NEW.signin.name),
    migrateP4CmGet(deps.k8s, where.ns, MIGRATE_P4_BROWSER_NEW.contexts.name),
  ]);
  const parsed = migrateP4ParseJson(personCm, PERSON_RECORD_KEY);

  if (parsed?.browser !== `${ PERSON_BROWSER_ADOPTED.namespace }/${ PERSON_BROWSER_ADOPTED.name }`) {
    return { ok: false, why: 'person record does not name dev-system/github-browser' };
  }
  if (!newSignin || !newContexts) {
    return { ok: false, why: 'target browser ConfigMaps are missing from the adopted person\'s namespace' };
  }
  const signinThere = migrateP4SigninSeen(deps.hash, newSignin);
  const contextsThere = migrateP4ContextsSeen(deps.hash, newContexts);

  if (item.from?.signin && (!signinThere || signinThere.newestAt < item.from.signin.newestAt)) {
    return { ok: false, why: 'github-signin holds older asks than planned' };
  }
  if (item.from?.contexts && (!contextsThere || contextsThere.newestAt < item.from.contexts.newestAt)) {
    return { ok: false, why: 'browser-contexts holds older records than planned' };
  }

  return { ok: true };
}

/** M8 counts for `signinAsks` and `browserContexts` across all `persons`. */
export async function migrateP4BrowserCounts({ k8s, persons, applied = false }) {
  const signinAsks = [];
  const browserContexts = [];

  for (const person of persons || []) {
    const places = migrateP4BrowserPlaces(person, applied);

    if (!places) {
      continue;
    }
    const [signinCm, contextsCm] = await Promise.all([
      migrateP4CmGet(k8s, places.signin.namespace, places.signin.name),
      migrateP4CmGet(k8s, places.contexts.namespace, places.contexts.name),
    ]);
    const asks = Array.isArray(migrateP4ParseJson(signinCm, places.signin.key)?.asks) ? migrateP4ParseJson(signinCm, places.signin.key).asks : [];
    const contexts = migrateP4ParseJson(contextsCm, places.contexts.key)?.contexts || {};

    if (asks.length) {
      signinAsks.push({ owner: person.owner, value: JSON.stringify(asks) });
    }
    if (Object.keys(contexts).length) {
      browserContexts.push({ owner: person.owner, value: JSON.stringify(contexts) });
    }
  }

  return { signinAsks, browserContexts };
}

/** `browser-adopt`, as migrate-p1.mjs's runner takes one; server.mjs adds `deps`. */
export const MIGRATE_P4_BROWSER = {
  name:    MIGRATE_P4_BROWSER_NAME,
  title:   'Keep the adopted person\'s GitHub browser session in place and move its asks and contexts into their private namespace',
  label:   'Keep the GitHub browser session with its person',
  plan:    migrateP4BrowserPlan,
  apply:   migrateP4BrowserApply,
  restore: migrateP4BrowserRestore,
  verify:  migrateP4BrowserVerify,
  count:   (report) => ({
    signinAsks:      (report?.items || []).reduce((sum, item) => sum + (item.counts?.signinAsks || 0), 0),
    browserContexts: (report?.items || []).reduce((sum, item) => sum + (item.counts?.browserContexts || 0), 0),
  }),
};
