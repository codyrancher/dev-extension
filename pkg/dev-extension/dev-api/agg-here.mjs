// Which group the UI aggregator serves on this cluster, as dev-api needs it: the APIService's state on /system/health,
// whether an unset guard mode may enforce (route-guard.mjs's `local`), and where `preview-sources` moves a preview's
// build (migrate-p1-previews.mjs).
//
// The page hands the group in as DEV_UI_AGG_GROUP_VERSION, but only in the Deployment it creates: api.ts's `ensure`
// never rewrites one that exists, and reconcileApiMounts patches only a mount. So a dev-api made before the variable
// (the person's dates from 2026-09-05) had no group at all, said "unknown" for the APIService, could not plan
// `preview-sources`, and would have stayed in report mode after the flip. The variable is now only where to look
// first: the group is read from the apiserver's discovery, which every account may read (`system:discovery`). Nothing
// is granted for it.
//
// The aggregator's names are not imported (dev-api packs only its own and the extension's top-level modules), and the
// first group is not spelled here either, as it carries its first owner's domain: any registered group under
// AGG_HERE_PREFIX is the aggregator's, the neutral one first, as the page chooses when both are (CLAUDE.md, "The API
// group"). tests/multiuser-p1-agg-group.test.mjs holds these to the aggregator's names.
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `aggHere` or `AGG_HERE_`.

/** What both of the aggregator's groups start with, and the neutral one. */
export const AGG_HERE_PREFIX = 'ui.dev-extension.';
export const AGG_HERE_NEUTRAL = 'ui.dev-extension.internal';

const AGG_HERE_SHAPE = /^[a-z0-9.-]+\/v[0-9a-z]+$/;

/**
 * The aggregator's group-version among discovery's groups (`/apis`, an APIGroupList), or '' when none is registered.
 *
 * @param {{ groups?: { name?: string, preferredVersion?: { groupVersion?: string } }[] }} list
 */
export function aggHereOf(list) {
  const ours = (list?.groups || []).filter((g) => String(g?.name || '').startsWith(AGG_HERE_PREFIX))
    .sort((a, b) => Number(b.name === AGG_HERE_NEUTRAL) - Number(a.name === AGG_HERE_NEUTRAL));
  const groupVersion = String(ours[0]?.preferredVersion?.groupVersion || '');

  return AGG_HERE_SHAPE.test(groupVersion) ? groupVersion : '';
}

/**
 * A reader of the group: `read()` answers `{ groupVersion, status }`.
 *
 *   - `groupVersion` is `<group>/<version>`, or '' when none is registered or the apiserver could not say;
 *   - `status` is what its discovery answered: 200 served, 503 registered and down, 404 none registered, 0 no
 *     answer, and undefined when it could not be told.
 *
 * The group last found is asked first, at the start `hint` (DEV_UI_AGG_GROUP_VERSION); only when it answers 404, or
 * there is none, is the group list read. So one GET a read while the group stays, and a removal and setup again that
 * registers the other group is followed.
 *
 * @param {object} deps
 * @param {(path: string) => Promise<object>} deps.k8s the apiserver, throwing with `status`
 * @param {string} [deps.hint] the group-version the page handed in, if any
 */
export function aggHereFor({ k8s, hint = '' }) {
  let known = AGG_HERE_SHAPE.test(String(hint)) ? String(hint) : '';
  const ask = (path) => Promise.resolve().then(() => k8s(path));
  const statusOf = (groupVersion) => ask(`/apis/${ groupVersion }`).then(() => 200, (e) => Number(e?.status) || 0);

  return async function read() {
    if (known) {
      const status = await statusOf(known);

      if (status !== 404) {
        return { groupVersion: known, status };
      }
    }
    const list = await ask('/apis').catch(() => null);

    if (!list) {
      return { groupVersion: '', status: undefined };
    }
    known = aggHereOf(list);

    return known ? { groupVersion: known, status: await statusOf(known) } : { groupVersion: '', status: 404 };
  };
}
