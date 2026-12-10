// Multi-user P1.3's migration, `preview-sources`: a preview on another cluster fetches its workspace's build from
// `spec.values.sourceUrl` on every start (apps.ts, the dashboard-preview template), with a token minted for the
// person. The previews made before P1.3 name dev-api's service proxy there, which reaches dev-api as nobody, so once
// P1.4 refuses callers it cannot prove they would fetch a 401. Each is moved to the same route through
// ui-aggregator-api's devapis/share/proxy, where the same token reaches dev-api as the person (previews.ts,
// shareTarballUrl, builds new ones that way).
//
// M1 to M7, as the other migrations: `plan` reads and writes nothing, and its report names each AppInstance by name and
// uid, the field, what it holds and what it will hold (the URL carries no secret; the token is another value, never
// read here); `apply` acts on one planned item and checks first that the field still holds what the plan saw; an item
// already moved answers `already`; `restore` puts one back. Each write is read back before it is called done. The
// runner (migrate-p1.mjs, P1.2) stores the report, pins it by its hash and calls these one item at a time.
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `migrateP1Previews` or
// `MIGRATE_P1_PREVIEWS_`. Everything outside is handed in (`deps`, below).

/**
 * @typedef {object} MigrateP1PreviewsDeps
 * @property {(path: string, init?: object) => Promise<object>} k8s the apiserver, throwing with `status`; a PATCH is a merge patch
 * @property {() => Promise<{items: object[]}>} instances the AppInstances
 * @property {string} groupVersion ui-aggregator-api's `<group>/<version>` on this cluster, '' when none is registered (agg-here.mjs)
 */

/** The app a preview is (apps.ts PREVIEW_APP). */
const MIGRATE_P1_PREVIEWS_APP = 'dashboard-preview';

/** dev-api's share route on the local cluster's service proxy, the form previews.ts wrote before P1.3. */
const MIGRATE_P1_PREVIEWS_FROM = '/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy/share/';

/** The field, as the report names it. */
const MIGRATE_P1_PREVIEWS_FIELD = 'spec.values.sourceUrl';

/**
 * `url` in the aggregator's form, or '' when it is not a share URL on the service proxy (another cluster's, one
 * already moved, `none`). Only the path segment changes: the Rancher's address before it and the route and query after
 * it are kept, so the build and the `?base=` it was routed for are the same.
 */
export function migrateP1PreviewsTo(url, groupVersion) {
  const text = String(url || '');
  const at = text.indexOf(MIGRATE_P1_PREVIEWS_FROM);

  if (at < 0 || !/^[a-z0-9.-]+\/v[0-9a-z]+$/.test(String(groupVersion || ''))) {
    return '';
  }

  return `${ text.slice(0, at) }/k8s/clusters/local/apis/${ groupVersion }/namespaces/dev-system/devapis/share/proxy/${ text.slice(at + MIGRATE_P1_PREVIEWS_FROM.length) }`;
}

function migrateP1PreviewsResult(item, state, why = '') {
  return { id: item.id, state, ...(why ? { why } : {}) };
}

function migrateP1PreviewsPath(name) {
  return `/apis/appsplus.io/v1alpha1/appinstances/${ encodeURIComponent(name) }`;
}

async function migrateP1PreviewsPlan(deps) {
  const items = [];
  const left = [];
  let previews = 0;

  for (const instance of (await deps.instances())?.items || []) {
    if (instance?.spec?.app !== MIGRATE_P1_PREVIEWS_APP) {
      continue;
    }
    previews++;
    const name = String(instance.metadata?.name || '');
    const from = String(instance.spec?.values?.sourceUrl || '');
    const to = migrateP1PreviewsTo(from, deps.groupVersion);

    if (!to) {
      // A preview on its own cluster reads the build from the node (`none`), and one made since P1.3 is already moved.
      if (from.includes(MIGRATE_P1_PREVIEWS_FROM)) {
        left.push({ name, why: `dev-api does not know ui-aggregator-api's group here (${ deps.groupVersion || 'unset' })` });
      }
      continue;
    }
    items.push({
      id:    `preview:${ name }`,
      kind:  'preview',
      name,
      uid:   String(instance.metadata?.uid || ''),
      path:  MIGRATE_P1_PREVIEWS_FIELD,
      from,
      to,
      will:  `${ name }'s ${ MIGRATE_P1_PREVIEWS_FIELD } names ui-aggregator-api's devapis/share/proxy instead of dev-api's service proxy; its pod fetches the build that way from its next start.`,
    });
  }

  return {
    items,
    counts: {
      previews, moved: items.length, left: left.length,
    },
    notes: { left },
  };
}

/**
 * Write `value` to the field when it holds `expect`, and read it back. Answers `already` when it holds `value`,
 * `skipped` when it holds neither, or names another object than the plan's, `done` once written and read back.
 */
async function migrateP1PreviewsMove(item, deps, expect, value) {
  const now = await deps.k8s(migrateP1PreviewsPath(item.name)).catch(() => null);

  if (!now || String(now.metadata?.uid || '') !== item.uid) {
    return ['skipped', 'the AppInstance is gone, or is another one of the same name'];
  }
  const held = String(now.spec?.values?.sourceUrl || '');

  if (held === value) {
    return ['already', ''];
  }
  if (held !== expect) {
    return ['skipped', 'the field changed since the plan'];
  }
  await deps.k8s(migrateP1PreviewsPath(item.name), {
    method: 'PATCH',
    body:   JSON.stringify({ metadata: { uid: item.uid }, spec: { values: { sourceUrl: value } } }),
  });
  const back = await deps.k8s(migrateP1PreviewsPath(item.name));

  return String(back?.spec?.values?.sourceUrl || '') === value ? ['done', ''] : ['failed', 'the field did not read back as written'];
}

async function migrateP1PreviewsApply(item, deps) {
  try {
    const [state, why] = await migrateP1PreviewsMove(item, deps, item.from, item.to);

    return migrateP1PreviewsResult(item, state === 'done' ? 'applied' : state, why);
  } catch (e) {
    return migrateP1PreviewsResult(item, 'failed', String(e?.message || e).slice(0, 200));
  }
}

async function migrateP1PreviewsRestore(item, deps) {
  try {
    const [state, why] = await migrateP1PreviewsMove(item, deps, item.to, item.from);

    return migrateP1PreviewsResult(item, state === 'done' ? 'restored' : state === 'already' ? 'nothing' : state, state === 'already' ? 'it already names the service proxy' : why);
  } catch (e) {
    return migrateP1PreviewsResult(item, 'failed', `putting it back failed: ${ String(e?.message || e).slice(0, 200) }`);
  }
}

/** `preview-sources`: the previews on other clusters fetch their builds through ui-aggregator-api. */
export const MIGRATE_P1_PREVIEWS = {
  name:    'preview-sources',
  label:   'Previews on other clusters fetch their builds as the person who made them',
  count:   (report) => ({ previews: (report?.items || []).length }),
  title:   'Previews on other clusters fetch their builds as the person',
  plan:    migrateP1PreviewsPlan,
  apply:   migrateP1PreviewsApply,
  restore: migrateP1PreviewsRestore,
};
