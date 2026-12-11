/**
 * Which names this cluster's Dev uses (P2): the aggregated API's group (ui-aggregator-group.mjs) and
 * the node directory (node-folders.mjs), chosen once per page from what the cluster already has, before
 * anything is created or asked of the aggregator.
 *
 * A cluster that registered the first group keeps it, and one whose agent pod already keeps its
 * conversations somewhere keeps that; a new installation gets the neutral names from the start. Each
 * group's discovery (`/apis/<group>`) is open to every signed-in person and answered by the apiserver
 * itself, from the APIServices, whether or not the service behind one is up: 404 is "not registered".
 * Anything else is no answer, and a page with no answer keeps the first names, which are what every
 * installation made before this choice uses; install-gate.ts then installs nothing it did not install before.
 */
import { devFetch, clusterBase } from './api';
import { UI_AGG_GROUP_NEUTRAL, UI_AGG_GROUP_FIRST } from './ui-aggregator-api/names.mjs';
import { uiAggGroupFor, uiAggChooseGroup } from './ui-aggregator-group.mjs';
import { nodeRootFor, useNodeRoot } from './node-folders.mjs';
import { AGENT_NS, AGENT_OBJECT } from './pod';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

/** What was chosen, once `known`. */
export const installNames = {
  known: false, group: '', root: '', registered: false,
};

/** Whether `group` is registered here: true, false, or null for no answer. */
async function registered(group: string): Promise<boolean | null> {
  try {
    await devFetch(`${ clusterBase('local') }/apis/${ group }`, { timeoutMs: 8_000 });

    return true;
  } catch (e: Json) {
    return Number(e?.status) === 404 ? false : null;
  }
}

/** The node folder the agent pod mounts as its /workspace, '' when there is no agent pod or it cannot be read. */
async function agentPath(): Promise<string> {
  try {
    const deployment = await devFetch(`${ clusterBase('local') }/apis/apps/v1/namespaces/${ AGENT_NS }/deployments/${ AGENT_OBJECT }`, { timeoutMs: 8_000 });

    return (deployment?.spec?.template?.spec?.volumes || []).find((v: Json) => v?.name === 'workspace')?.hostPath?.path || '';
  } catch {
    return '';
  }
}

let asking: Promise<boolean> | null = null;

/** Choose, once: answers whether the names are known. A page that got no answer asks again on the next call. */
export function whenInstallNamesKnown(): Promise<boolean> {
  if (installNames.known) {
    return Promise.resolve(true);
  }
  if (!asking) {
    asking = (async() => {
      for (let attempt = 1; attempt <= 3; attempt++) {
        const [neutral, first] = await Promise.all([registered(UI_AGG_GROUP_NEUTRAL), registered(UI_AGG_GROUP_FIRST)]);

        if (neutral !== null && first !== null) {
          const group = uiAggGroupFor({ neutral, first });

          // Choose the aggregator group as soon as discovery answers, before agentPath() reads `dev-agents`
          // (which admin-hold delays until the shell answers and refuses on non-administrator pages).
          uiAggChooseGroup(group);
          const root = nodeRootFor({ agentPath: await agentPath(), group });

          useNodeRoot(root);
          Object.assign(installNames, {
            known: true, group, root, registered: neutral || first,
          });

          return true;
        }
        await new Promise((resolve) => setTimeout(resolve, 2_000 * attempt));
      }

      return false;
    })().finally(() => {
      asking = null;
    });
  }

  return asking;
}
