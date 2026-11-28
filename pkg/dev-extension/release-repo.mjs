// The rule release-repo.ts reads the installed release's ClusterRepo by (P2's R3), here so node tests run it. Plain
// JavaScript with no imports; every top-level name starts with `releaseRepo`.

/** The chart this extension is. */
export const RELEASE_REPO_CHART = 'dev-extension';

/**
 * The ClusterRepo's name: from the release's catalog App (`app`), its label then its annotation; else the first of
 * `listing` (`[{ name, index }]`, each a ClusterRepo and its `?link=index`) whose index lists the chart; '' when none.
 */
export function releaseRepoOf(app, listing = []) {
  const labels = app?.metadata?.labels || {};
  const annotations = { ...(app?.spec?.chart?.metadata?.annotations || {}), ...(app?.metadata?.annotations || {}) };
  const named = labels['catalog.cattle.io/cluster-repo-name'] || annotations['catalog.cattle.io/ui-source-repo'] || '';

  if (named) {
    return String(named);
  }
  const lists = (listing || []).find((r) => (r?.index?.entries?.[RELEASE_REPO_CHART] || []).length > 0);

  return lists ? String(lists.name) : '';
}
