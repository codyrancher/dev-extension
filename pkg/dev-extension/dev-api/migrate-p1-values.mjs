// Multi-user P1.7's migration, `appinstance-values`: no credential in an Installation's spec.values (spec S14).
//
// An AppInstance is cluster-scoped, and anybody who may read Installations reads its spec.values: a preview's
// `sourceToken` (a 30-day Rancher token), a Rancher's `adminPassword`, `agentToken`, `githubClientSecret` and
// `cloudCredentials`.
// Since P1.7 those go into the Secret dev-system/dev-values-<name>, which the Installation names by its
// `dev.rancher.io/values-secret` annotation, and the renderers read it (render-core.mjs). This moves the ones made
// before: chosen by key (RENDER_VALUES_KEYS), not by name.
//
// M1 to M7, as the other migrations. `plan` reads and writes nothing; its report names each Installation by uid, the
// keys it moves and a short hash of each value, and never a value. `apply` checks the Installation is the one
// planned with the same values, checks that rendering it from the Secret is exactly rendering it from its spec (the
// same values merged, the same templates out, so no Bundle and no pod changes), writes the Secret, reads it back
// and compares by hash, then annotates the Installation and removes the keys in one JSON patch that tests each value
// first. `restore` puts the values back from the Secret and, when the plan named the Secret, takes the name off and
// deletes the Secret.
//
// Ship it only with the render that reads the Secret (dev-api's wsRenderBundle and the page's model): a renderer that
// does not would render an applied Installation from the App's defaults.
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `migrateP1Values` or
// `MIGRATE_P1_VALUES_`. Everything outside is handed in (`deps`: `k8s`, and `hash`, sha256 as hex).

import {
  mergeAppValues, renderAppTemplates, renderSecretValues, renderValuesSecretName,
  RENDER_VALUES_ANNOTATION, RENDER_VALUES_PREFIX, RENDER_VALUES_NAMESPACE, RENDER_VALUES_KEYS,
} from '../render-core.mjs';

const MIGRATE_P1_VALUES_INSTANCES = '/apis/appsplus.io/v1alpha1/appinstances';
const MIGRATE_P1_VALUES_APPS = '/apis/appsplus.io/v1alpha1/apps';
const MIGRATE_P1_VALUES_SECRETS = `/api/v1/namespaces/${ RENDER_VALUES_NAMESPACE }/secrets`;
/** The values Secret's labels, as the page and the aggregator write it (handoffs/p1-7-b.md). */
const MIGRATE_P1_VALUES_KIND = ['dev.rancher.io/kind', 'values'];
const MIGRATE_P1_VALUES_OWNER = 'dev.rancher.io/owner';

/** A value's short hash, for the report: enough to tell two values apart, nothing to read one from. */
function migrateP1ValuesHash(deps, value) {
  return deps.hash(String(value)).slice(0, 16);
}

/** The credential keys an Installation still holds in its spec.values, sorted. */
function migrateP1ValuesKeys(instance) {
  const values = instance?.spec?.values || {};

  return RENDER_VALUES_KEYS.filter((key) => Object.prototype.hasOwnProperty.call(values, key)).sort();
}

async function migrateP1ValuesGet(deps, path) {
  try {
    return await deps.k8s(path);
  } catch (e) {
    if (e?.status === 404) {
      return null;
    }
    throw e;
  }
}

/** The plan, from the Installations as listed: each one holding a credential key, by uid. Pure. */
export function migrateP1ValuesClassify(instances, deps) {
  const items = [];
  const left = [];

  for (const instance of instances || []) {
    const keys = migrateP1ValuesKeys(instance);
    const name = String(instance?.metadata?.name || '');

    if (!keys.length) {
      continue;
    }
    if (instance.metadata?.deletionTimestamp) {
      left.push({ name, why: 'it is being deleted, and its values go with it' });
      continue;
    }
    const secret = `${ RENDER_VALUES_PREFIX }${ name }`;
    const named = instance.metadata?.annotations?.[RENDER_VALUES_ANNOTATION];

    if (named && named !== secret) {
      left.push({ name, why: `it names ${ named } as its values Secret, which is not its own` });
      continue;
    }
    items.push({
      id:      String(instance.metadata?.uid || ''),
      name,
      app:     String(instance.spec?.app || ''),
      keys,
      hashes:  Object.fromEntries(keys.map((key) => [key, migrateP1ValuesHash(deps, instance.spec.values[key])])),
      secret,
      // Named already (a preview made since P1.7 that still had an old key): restore leaves the name and the Secret.
      named:   named === secret,
      renders: instance.spec?.provisionCluster?.enabled ? 'browser' : 'dev-api',
      what:    `${ keys.join(', ') } move from Installation ${ name }'s spec.values into ${ RENDER_VALUES_NAMESPACE }/${ secret }, which it names; it renders the same, so nothing restarts.`,
    });
  }
  items.sort((a, b) => a.name.localeCompare(b.name));
  left.sort((a, b) => a.name.localeCompare(b.name));

  return {
    items,
    counts: { installations: items.length, keys: items.reduce((n, item) => n + item.keys.length, 0), left: left.length },
    notes:  { left, values: 'No value is in this report: each key has the first 16 hex of its sha256.' },
  };
}

async function migrateP1ValuesPlan(deps) {
  return migrateP1ValuesClassify((await deps.k8s(MIGRATE_P1_VALUES_INSTANCES))?.items || [], deps);
}

function migrateP1ValuesResult(item, state, why = '') {
  return { id: item.id, state, ...(why ? { why } : {}) };
}

/**
 * Whether rendering `after` with the Secret's values once written (`next`) is exactly rendering `before` as it renders
 * now (`now`, its Secret's values if it names one already): the same values merged, which the cluster template a
 * Rancher renders reads too, and the same templates out.
 */
function migrateP1ValuesSameRender(app, before, now, after, next) {
  const canonical = (values) => JSON.stringify(Object.keys(values).sort().map((key) => [key, values[key]]));

  return canonical(mergeAppValues(app, before, now)) === canonical(mergeAppValues(app, after, next)) &&
    JSON.stringify(renderAppTemplates(app, before, now)) === JSON.stringify(renderAppTemplates(app, after, next));
}

/** The Installation as it is once applied: the annotation on, the keys out of spec.values. */
function migrateP1ValuesMoved(instance, item) {
  const values = { ...(instance.spec?.values || {}) };

  for (const key of item.keys) {
    delete values[key];
  }

  return {
    ...instance,
    metadata: { ...instance.metadata, annotations: { ...(instance.metadata?.annotations || {}), [RENDER_VALUES_ANNOTATION]: item.secret } },
    spec:     { ...instance.spec, values },
  };
}

/** The values Secret as the page and the aggregator write it: labelled, owned by the Installation. */
function migrateP1ValuesSecretBody(instance, item, data) {
  const owner = instance.metadata?.labels?.[MIGRATE_P1_VALUES_OWNER];

  return {
    apiVersion: 'v1',
    kind:       'Secret',
    type:       'Opaque',
    metadata:   {
      name:            item.secret,
      namespace:       RENDER_VALUES_NAMESPACE,
      labels:          { [MIGRATE_P1_VALUES_KIND[0]]: MIGRATE_P1_VALUES_KIND[1], ...(owner ? { [MIGRATE_P1_VALUES_OWNER]: owner } : {}) },
      ownerReferences: [{
        apiVersion: 'appsplus.io/v1alpha1', kind: 'AppInstance', name: item.name, uid: item.id,
      }],
    },
    data,
  };
}

/** Whether a Secret of that name is this Installation's: owned by it, and labelled as a values Secret. */
function migrateP1ValuesOurs(secret, item) {
  return secret?.metadata?.labels?.[MIGRATE_P1_VALUES_KIND[0]] === MIGRATE_P1_VALUES_KIND[1] &&
    (secret.metadata.ownerReferences || []).some((o) => o?.kind === 'AppInstance' && o?.name === item.name && o?.uid === item.id);
}

/** A JSON patch, with the content type that says so (dev-api's k8s sends a merge patch otherwise). */
function migrateP1ValuesPatch(deps, path, ops) {
  return deps.k8s(path, { method: 'PATCH', headers: { 'content-type': 'application/json-patch+json' }, body: JSON.stringify(ops) });
}

/** A key in a JSON patch path: `~` and `/` escaped. */
function migrateP1ValuesPointer(key) {
  return key.replace(/~/g, '~0').replace(/\//g, '~1');
}

async function migrateP1ValuesApply(item, deps) {
  const path = `${ MIGRATE_P1_VALUES_INSTANCES }/${ encodeURIComponent(item.name) }`;
  const secretPath = `${ MIGRATE_P1_VALUES_SECRETS }/${ encodeURIComponent(item.secret) }`;

  try {
    const instance = await migrateP1ValuesGet(deps, path);

    if (!instance || String(instance.metadata?.uid || '') !== item.id) {
      return migrateP1ValuesResult(item, 'skipped', 'the Installation is gone, or is another one of the same name');
    }
    const held = migrateP1ValuesKeys(instance).filter((key) => item.keys.includes(key));
    const existing = await migrateP1ValuesGet(deps, secretPath);
    const kept = existing ? renderSecretValues(existing) : {};

    if (!held.length) {
      const done = renderValuesSecretName(instance) === item.secret && item.keys.every((key) => key in kept && migrateP1ValuesHash(deps, kept[key]) === item.hashes[key]);

      return done ? migrateP1ValuesResult(item, 'already') : migrateP1ValuesResult(item, 'skipped', 'its values changed since the plan');
    }
    if (held.length !== item.keys.length || item.keys.some((key) => migrateP1ValuesHash(deps, instance.spec.values[key]) !== item.hashes[key])) {
      return migrateP1ValuesResult(item, 'skipped', 'its values changed since the plan');
    }
    if (existing && !migrateP1ValuesOurs(existing, item)) {
      return migrateP1ValuesResult(item, 'skipped', `${ RENDER_VALUES_NAMESPACE }/${ item.secret } exists and is not this Installation's values Secret`);
    }
    if (item.keys.some((key) => key in kept && kept[key] !== String(instance.spec.values[key]))) {
      return migrateP1ValuesResult(item, 'skipped', 'its values Secret holds other values for these keys');
    }
    const moving = Object.fromEntries(item.keys.map((key) => [key, String(instance.spec.values[key])]));
    const after = migrateP1ValuesMoved(instance, item);
    const app = await migrateP1ValuesGet(deps, `${ MIGRATE_P1_VALUES_APPS }/${ encodeURIComponent(item.app) }`);

    if (!app) {
      return migrateP1ValuesResult(item, 'skipped', `there is no App ${ item.app } to check its render against`);
    }
    if (!migrateP1ValuesSameRender(app, instance, renderValuesSecretName(instance) ? kept : {}, after, { ...kept, ...moving })) {
      return migrateP1ValuesResult(item, 'skipped', 'it would not render the same from the Secret');
    }
    // The Secret first, read back and compared, so the Installation never names values that are not there.
    const data = { ...(existing?.data || {}), ...Object.fromEntries(Object.entries(moving).map(([key, value]) => [key, Buffer.from(value, 'utf8').toString('base64')])) };
    const body = migrateP1ValuesSecretBody(instance, item, data);

    if (existing) {
      const metadata = { ...body.metadata, labels: { ...(existing.metadata?.labels || {}), ...body.metadata.labels }, resourceVersion: existing.metadata?.resourceVersion };

      await deps.k8s(secretPath, { method: 'PUT', body: JSON.stringify({ ...body, metadata }) });
    } else {
      await deps.k8s(MIGRATE_P1_VALUES_SECRETS, { method: 'POST', body: JSON.stringify(body) });
    }
    const written = renderSecretValues(await deps.k8s(secretPath));

    if (item.keys.some((key) => migrateP1ValuesHash(deps, written[key] ?? '') !== item.hashes[key])) {
      return migrateP1ValuesResult(item, 'failed', 'the Secret did not read back with the values written; the Installation is unchanged');
    }
    const annotations = instance.metadata?.annotations;

    await migrateP1ValuesPatch(deps, path, [
      { op: 'test', path: '/metadata/uid', value: item.id },
      ...item.keys.map((key) => ({ op: 'test', path: `/spec/values/${ migrateP1ValuesPointer(key) }`, value: instance.spec.values[key] })),
      annotations ?
        { op: 'add', path: `/metadata/annotations/${ migrateP1ValuesPointer(RENDER_VALUES_ANNOTATION) }`, value: item.secret } :
        { op: 'add', path: '/metadata/annotations', value: { [RENDER_VALUES_ANNOTATION]: item.secret } },
      ...item.keys.map((key) => ({ op: 'remove', path: `/spec/values/${ migrateP1ValuesPointer(key) }` })),
    ]);
    const back = await deps.k8s(path);

    return migrateP1ValuesKeys(back).some((key) => item.keys.includes(key)) || renderValuesSecretName(back) !== item.secret ?
      migrateP1ValuesResult(item, 'failed', 'the Installation did not read back moved') :
      migrateP1ValuesResult(item, 'applied');
  } catch (e) {
    return migrateP1ValuesResult(item, 'failed', String(e?.message || e).slice(0, 200));
  }
}

async function migrateP1ValuesRestore(item, deps) {
  const path = `${ MIGRATE_P1_VALUES_INSTANCES }/${ encodeURIComponent(item.name) }`;
  const secretPath = `${ MIGRATE_P1_VALUES_SECRETS }/${ encodeURIComponent(item.secret) }`;

  try {
    const instance = await migrateP1ValuesGet(deps, path);

    if (!instance || String(instance.metadata?.uid || '') !== item.id) {
      return migrateP1ValuesResult(item, 'nothing', 'the Installation is gone, or is another one of the same name');
    }
    if (item.keys.every((key) => migrateP1ValuesKeys(instance).includes(key))) {
      return migrateP1ValuesResult(item, 'nothing', 'its values are in its spec already');
    }
    const secret = await migrateP1ValuesGet(deps, secretPath);
    const values = secret ? renderSecretValues(secret) : {};

    if (item.keys.some((key) => !(key in values) || migrateP1ValuesHash(deps, values[key]) !== item.hashes[key])) {
      return migrateP1ValuesResult(item, 'failed', 'its values Secret no longer holds the values the plan moved');
    }
    const spec = instance.spec?.values;
    // The name comes off only when the plan put it on: one named before renders its other values from the Secret.
    const unname = !item.named && instance.metadata?.annotations?.[RENDER_VALUES_ANNOTATION];

    await migrateP1ValuesPatch(deps, path, [
      { op: 'test', path: '/metadata/uid', value: item.id },
      ...(spec ? item.keys.map((key) => ({ op: 'add', path: `/spec/values/${ migrateP1ValuesPointer(key) }`, value: values[key] })) :
        [{ op: 'add', path: '/spec/values', value: Object.fromEntries(item.keys.map((key) => [key, values[key]])) }]),
      ...(unname ? [{ op: 'remove', path: `/metadata/annotations/${ migrateP1ValuesPointer(RENDER_VALUES_ANNOTATION) }` }] : []),
    ]);
    // The Secret goes when the plan made it: nothing named it before, and it holds only what the plan moved there.
    const others = Object.keys(secret?.data || {}).filter((key) => !item.keys.includes(key));

    if (!item.named && !others.length && migrateP1ValuesOurs(secret, item)) {
      await deps.k8s(secretPath, { method: 'DELETE' }).catch((e) => (e?.status === 404 ? null : Promise.reject(e)));
    }
    const back = await deps.k8s(path);

    return item.keys.every((key) => migrateP1ValuesKeys(back).includes(key)) ? migrateP1ValuesResult(item, 'restored') : migrateP1ValuesResult(item, 'failed', 'the Installation did not read back with its values');
  } catch (e) {
    return migrateP1ValuesResult(item, 'failed', `putting it back failed: ${ String(e?.message || e).slice(0, 200) }`);
  }
}

/** `appinstance-values`: every credential an Installation held in its spec.values is in the Secret it names. */
export const MIGRATE_P1_VALUES = {
  name:    'appinstance-values',
  label:   'Workspace credentials move out of their settings',
  count:   (report) => ({ workspaces: (report?.items || []).length }),
  title:   'Credentials move out of Installations into the Secrets they name',
  plan:    migrateP1ValuesPlan,
  apply:   migrateP1ValuesApply,
  restore: migrateP1ValuesRestore,
};
