// VPN admin-only routing allowlist (multi-user phase 4, P4.3; designs/multi-user/phase4-plan.md, 2.2):
// computes the pod IPs allowed to forward through `dev-vpn`'s `DEV_VPN_ALLOW` iptables chain on `tun+`,
// and pushes changes to `dev-vpn`'s `POST /allow-ips` control endpoint from the Lease holder.
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `vpnAllow` or `VPN_ALLOW_`.
import { PERSON_ID_NAMESPACE_PREFIX } from '../person-id.mjs';

/** How often the lease holder pushes the allowlist to dev-vpn. */
export const VPN_ALLOW_EVERY_MS = 15_000;
/** System services in `dev-system` that always keep lab access (dev-api and ext-api). */
export const VPN_ALLOW_SYSTEM_APPS = ['dev-api', 'external-services-api'];

const VPN_ALLOW_IP = /^(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9a-f:]+)$/i;

function vpnAllowLivePod(pod) {
  const ip = String(pod?.status?.podIP || '').trim();

  if (!ip || !VPN_ALLOW_IP.test(ip) || pod?.spec?.hostNetwork) {
    return '';
  }
  if (pod?.status?.phase !== 'Running' || pod?.metadata?.deletionTimestamp) {
    return '';
  }

  return ip;
}

/**
 * Compute sorted, deduplicated pod IPs allowed through `dev-vpn`'s `tun+` interface:
 * - `dev-api` and `external-services-api` pods in `devSystem`
 * - the adopted agent pod in `agentNamespace` (`app=agent`)
 * - pods in `dev-u-<userId>` where `userId` is in `adminUsers`
 * - workspace pods (`dev-<ws>`) and tool pods (`toolNamespaces` or `dev.rancher.io/workspace`)
 *   whose workspace owner is in `adminOwners` (or unowned `''`)
 *
 * Non-admin agent/browser/workspace/tool pods and all unmanaged/scratch pods are excluded.
 */
export function vpnAllowIps({
  pods = [], instances = [], toolNamespaces = [], adminOwners = new Set(), adminUsers = new Set(),
  devSystem = 'dev-system', agentNamespace = 'dev-agents', agentApp = 'agent',
} = {}) {
  const owners = adminOwners instanceof Set ? adminOwners : new Set(adminOwners || []);
  const users = adminUsers instanceof Set ? adminUsers : new Set(adminUsers || []);
  const wsOwner = new Map();

  for (const inst of instances || []) {
    const name = String(inst?.metadata?.name || '');

    if (name && !inst?.metadata?.deletionTimestamp) {
      wsOwner.set(name, String(inst?.metadata?.labels?.['dev.rancher.io/owner'] || ''));
    }
  }
  const toolWs = new Map();

  for (const ns of toolNamespaces || []) {
    const name = String(ns?.metadata?.name || '');
    const ws = String(ns?.metadata?.labels?.['dev.rancher.io/tool-of'] || '');

    if (name && ws) {
      toolWs.set(name, ws);
    }
  }
  const isAdminWs = (ws) => {
    if (!ws || !wsOwner.has(ws)) {
      return false;
    }
    const owner = wsOwner.get(ws);

    return !owner || owners.has(owner);
  };
  const allowed = new Set();

  for (const pod of pods || []) {
    const ip = vpnAllowLivePod(pod);

    if (!ip) {
      continue;
    }
    const ns = String(pod?.metadata?.namespace || '');
    const labels = pod?.metadata?.labels || {};
    const app = String(labels.app || labels['app.kubernetes.io/name'] || '');

    if (ns === devSystem && VPN_ALLOW_SYSTEM_APPS.includes(app)) {
      allowed.add(ip);
      continue;
    }
    if (ns === agentNamespace && app === agentApp) {
      allowed.add(ip);
      continue;
    }
    if (ns.startsWith(PERSON_ID_NAMESPACE_PREFIX)) {
      if (users.has(ns.slice(PERSON_ID_NAMESPACE_PREFIX.length))) {
        allowed.add(ip);
      }
      continue;
    }
    if (toolWs.has(ns)) {
      if (isAdminWs(toolWs.get(ns))) {
        allowed.add(ip);
      }
      continue;
    }
    const wsMatch = /^dev-(.+)$/.exec(ns);

    if (wsMatch && isAdminWs(wsMatch[1])) {
      allowed.add(ip);
    }
  }

  return [...allowed].sort();
}

/**
 * Lease-holder loop that computes allowed pod IPs and pushes them to `dev-vpn` on change or periodic tick.
 */
export function vpnAllowLoopFor({
  inputs, push, holder = () => true, now = () => Date.now(), log = () => {},
}) {
  let lastKey = '';
  let lastIps = [];
  let at = '';
  let error = '';
  let pushes = 0;
  let running = false;

  async function tick(force = false) {
    if (running || !holder()) {
      return report();
    }
    running = true;
    try {
      const got = await inputs();
      const ips = vpnAllowIps(got);
      const key = JSON.stringify(ips);

      // A push the VPN pod did not take (false) is made again at the next look: it is often only just starting.
      if ((force || key !== lastKey) && await push(ips) !== false) {
        lastKey = key;
        lastIps = ips;
        pushes += 1;
      }
      at = new Date(now()).toISOString();
      error = '';
    } catch (e) {
      error = String(e?.message || e).slice(0, 200);
      log(`vpn allow-ips push failed: ${ error }`);
    } finally {
      running = false;
    }

    return report();
  }

  function report() {
    return {
      count: lastIps.length, ips: [...lastIps], at, error, pushes,
    };
  }

  return { tick, report };
}
