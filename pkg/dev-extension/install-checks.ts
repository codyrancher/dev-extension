/**
 * The consent card's checks, run (P2's R9, R17): read-only, as the administrator, through Rancher's API, when the card
 * appears and on Check again. The sentences are install-checks.mjs's; this only reads and keeps the answer reactive.
 * Nothing here writes.
 */
import { reactive } from 'vue';
import { devFetch, clusterBase } from './api';
import { installChecksFrom, INSTALL_CHECK_TIMEOUT_MS } from './install-checks.mjs';
import { fleetTlsBlocked, fleetTlsSetting, FLEET_TLS_FIX } from './fleet-tls.mjs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

export const checksState = reactive<{ at: number; running: boolean; reads: Json; lines: Json[] }>({
  at: 0, running: false, reads: {}, lines: installChecksFrom({}),
});

/** One read: its value, null for a 404, or `{ error }` with Rancher's message when it failed or took too long. */
async function read(path: string): Promise<Json> {
  try {
    return await devFetch(path, { timeoutMs: INSTALL_CHECK_TIMEOUT_MS });
  } catch (e: Json) {
    if (Number(e?.status) === 404) {
      return null;
    }
    const message = e?.name === 'AbortError' ? 'No answer in 10 seconds.' : String(e?.message || e);

    return { error: message };
  }
}

let seq = 0;

/** Run every check again. `options` are installChecksFrom's: the leftover line, and whether size only warns. */
export async function runInstallChecks(options: Json = {}): Promise<void> {
  const mine = ++seq;
  const draw = (reads: Json) => {
    if (mine === seq) {
      checksState.reads = reads;
      checksState.lines = installChecksFrom(reads, options);
    }
  };

  checksState.running = true;
  draw({});
  const [cluster, nodeList, tlsMode, cacerts] = await Promise.all([
    read('/v1/management.cattle.io.clusters/local'),
    read(`${ clusterBase('local') }/v1/nodes`),
    read('/v1/management.cattle.io.settings/agent-tls-mode'),
    read('/v1/management.cattle.io.settings/cacerts'),
  ]);
  const nodes = nodeList && !nodeList.error ? (nodeList.data || []) : nodeList;
  // Whether Fleet's agents can trust this Rancher (fleet-tls.mjs): a setting that could not be read is said as such.
  const fleet = tlsMode?.error ? tlsMode : {
    blocked: fleetTlsBlocked(tlsMode, cacerts), mode: fleetTlsSetting(tlsMode), fix: FLEET_TLS_FIX,
  };

  draw({ cluster, nodes: nodes === null ? [] : nodes, fleet });
  const first = Array.isArray(nodes) ? nodes[0] : null;
  const summary = first ? await read(`${ clusterBase('local') }/api/v1/nodes/${ encodeURIComponent(first.metadata.name) }/proxy/stats/summary`) : null;

  draw({
    cluster, nodes: nodes === null ? [] : nodes, summary: summary || { error: 'No answer.' }, fleet,
  });
  if (mine === seq) {
    checksState.running = false;
    checksState.at = Date.now();
  }
}
