/**
 * Which ClusterRepo this extension was installed from (P2's R3): Dev does not depend on its name. A person who adds
 * the chart repository as `dev` or `my-extensions` gets the same product, so updates and the removal page read the
 * name from the installed release rather than assuming `dev-extension`.
 *
 * In order: the label Rancher puts on the release's catalog App (`catalog.cattle.io/cluster-repo-name`), the
 * `catalog.cattle.io/ui-source-repo` annotation install-local.sh's body sets, then the first ClusterRepo whose index
 * lists the chart, and last the name install-local.sh uses. Read only.
 */
import { devFetch, clusterBase } from './api';
import { RELEASE_INSTALL_REPO, RELEASE_INSTALL_CHART, RELEASE_INSTALL_NAMESPACE } from './release-install.mjs';
import { releaseRepoOf } from './release-repo.mjs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

let found: Promise<string> | null = null;

/** The ClusterRepo's name, asked once per page; a failed answer is asked again next time. */
export function findChartRepo(): Promise<string> {
  if (!found) {
    found = (async() => {
      const app = await devFetch(`${ clusterBase('local') }/v1/catalog.cattle.io.apps/${ RELEASE_INSTALL_NAMESPACE }/${ RELEASE_INSTALL_CHART }`, { timeoutMs: 10_000 }).catch(() => null);
      const fromApp = releaseRepoOf(app, []);

      if (fromApp) {
        return fromApp;
      }
      const repos = await devFetch(`${ clusterBase('local') }/v1/catalog.cattle.io.clusterrepos`, { timeoutMs: 10_000 }).then((r: Json) => r?.data || []).catch(() => []);
      const listing: Json[] = [];

      for (const repo of repos) {
        const index = await devFetch(`${ clusterBase('local') }/v1/catalog.cattle.io.clusterrepos/${ repo.metadata.name }?link=index`, { timeoutMs: 10_000 }).catch(() => null);

        listing.push({ name: repo.metadata.name, index });
      }

      return releaseRepoOf(null, listing) || RELEASE_INSTALL_REPO;
    })().catch((e) => {
      found = null;
      throw e;
    });
  }

  return found;
}
