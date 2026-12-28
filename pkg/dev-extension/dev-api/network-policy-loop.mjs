// Multi-user P1.10's NetworkPolicies kept on the cluster (S11): network-policies.mjs says which there should be, and
// this writes them, on the Lease holder, every NETWORK_POLICY_LOOP_EVERY_MS. A policy that cuts somebody off is worse
// than none, so every write is probed the way its target is reached (through the apiserver's service proxy for a tool
// and the browser's desktop, from dev-api for agents-api), before the write and after it, and a policy whose target
// answered before and not after is put back at once: the policy that was there, or none. It is then not written
// again while it would be the same, and /system/health lists it.
//
// The apiserver's service proxy is how the person reaches tool pages and the live build, so its source address must
// be let in. dev-api learns it by asking the apiserver to proxy a request to dev-api's own pod and reading where that
// request came from (`sources`); until it knows, it writes agents-api's policy alone, which the proxy never reaches.
//
// By hand: `kubectl -n <ns> delete networkpolicy <name>` undoes one policy until the next tick writes it again, and
// DEV_NETWORK_POLICIES=off on dev-api removes every policy this wrote and writes none. Nothing here touches a policy
// without NETWORK_POLICIES_LABEL and the dev-api managed-by label.
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `networkPolicyLoop` or
// `NETWORK_POLICY_LOOP_`. The apiserver, the probes and the clock are handed in.
import {
  networkPoliciesWanted, networkPoliciesDiffer, networkPoliciesProbe, networkPoliciesVerdict, NETWORK_POLICIES_LABEL,
} from './network-policies.mjs';

/** How often the holder looks: the policies follow workspaces and tools, which come and go over minutes. */
export const NETWORK_POLICY_LOOP_EVERY_MS = 5 * 60_000;
/** How long one probe waits for an answer. */
export const NETWORK_POLICY_LOOP_PROBE_MS = 8_000;
/** How long after a write the target is probed again: the node's policy agent has applied it by then. */
export const NETWORK_POLICY_LOOP_SETTLE_MS = 3_000;
/** Put-back policies listed on /system/health, newest first. */
export const NETWORK_POLICY_LOOP_KEEP = 10;
/** The apiserver's source addresses remembered; a node restart can give it another. */
export const NETWORK_POLICY_LOOP_SOURCES_MAX = 8;
/** The only modes; anything else is `on`. */
export const NETWORK_POLICY_LOOP_MODES = ['on', 'off'];
/** The apiserver's own words for a backend its proxy could not reach. Any other answer, an error page too, came from the target. */
export const NETWORK_POLICY_LOOP_UNREACHED = /error trying to reach service|dial tcp|no endpoints available|connection refused|i\/o timeout|context deadline exceeded|connection reset/i;

const NETWORK_POLICY_LOOP_API = '/apis/networking.k8s.io/v1';
const NETWORK_POLICY_LOOP_MANAGED = 'app.kubernetes.io/managed-by';

/** `namespace/name`, the key a policy is held by. */
function networkPolicyLoopKey(policy) {
  return `${ policy?.metadata?.namespace || '' }/${ policy?.metadata?.name || '' }`;
}

/** Whether an answer through the apiserver's proxy is the target's (`reached`), from its status and body. */
export function networkPolicyLoopReached(status, text = '') {
  if (status < 500) {
    return { reached: true };
  }

  return NETWORK_POLICY_LOOP_UNREACHED.test(String(text || '')) ? { reached: false, error: String(text).replace(/\s+/g, ' ').trim().slice(0, 160) } : { reached: true };
}

/** An answer's body let go unread: a probe wants only whether one came. */
async function networkPolicyLoopDrop(response) {
  try {
    await response?.body?.cancel?.();
  } catch { /* nothing to let go */ }
}

/**
 * A probe made: `{ reached }`, with `error` when not. `via: direct` is a GET from dev-api to the Service, `via: proxy`
 * the same through the apiserver's service proxy, as the person's page goes. Handed `fetch`, the apiserver's address
 * and dev-api's token.
 */
export function networkPolicyLoopReach({
  fetch: fetchFn, root, token, timeoutMs = NETWORK_POLICY_LOOP_PROBE_MS,
}) {
  return async(probe) => {
    if (!probe) {
      return null;
    }
    try {
      if (probe.via === 'direct') {
        await networkPolicyLoopDrop(await fetchFn(`http://${ probe.service }.${ probe.namespace }.svc:${ probe.port }${ probe.path || '/' }`, { signal: AbortSignal.timeout(timeoutMs) }));

        return { reached: true };
      }
      const service = `${ probe.scheme ? `${ probe.scheme }:` : '' }${ probe.service }:${ probe.port }`;
      const response = await fetchFn(`${ root }/api/v1/namespaces/${ probe.namespace }/services/${ service }/proxy${ probe.path || '/' }`, {
        headers: { authorization: `Bearer ${ typeof token === 'function' ? token() : token }` }, signal: AbortSignal.timeout(timeoutMs),
      });
      const text = response.status < 500 ? '' : await response.text().catch(() => '');

      if (response.status < 500) {
        await networkPolicyLoopDrop(response);
      }

      return networkPolicyLoopReached(response.status, text);
    } catch (e) {
      return { reached: false, error: String(e?.message || e).slice(0, 160) };
    }
  };
}

/**
 * The apiserver's source address toward dev-api's pod, learned by having it proxy a request here: `ask(nonce)` makes
 * that request (to the route that calls `seen`), and `seen(nonce, address)` is the route's half. Answers every
 * address learned so far, newest last.
 */
export function networkPolicyLoopSources({
  ask, nonce, timeoutMs = NETWORK_POLICY_LOOP_PROBE_MS, setTimer = setTimeout,
}) {
  const waiting = new Map();
  let known = [];

  function seen(n, address) {
    const done = waiting.get(String(n || ''));

    if (done) {
      done(String(address || '').replace(/^::ffff:/, ''));
    }

    return !!done;
  }

  async function learn() {
    const n = nonce();
    const heard = new Promise((resolve) => {
      waiting.set(n, resolve);
      setTimer(() => resolve(''), timeoutMs)?.unref?.();
    });

    try {
      await Promise.resolve().then(() => ask(n)).catch(() => null);
      const address = await heard;

      if (address) {
        known = [...known.filter((a) => a !== address), address].slice(-NETWORK_POLICY_LOOP_SOURCES_MAX);
      }
    } finally {
      waiting.delete(n);
    }

    return [...known];
  }

  return { learn, seen, known: () => [...known] };
}

/**
 * The loop. Handed in: `k8s(path, init)`, `reach(probe)` (networkPolicyLoopReach), `inputs()` (`{ workspaces, tools,
 * browserOwner, apiserverSources }`, a tool as `{ namespace, workspace, kind, port, scheme }`), `mode()` (`on` or
 * `off`), `holder()`, `sleep(ms)`, `now()` and `log(line)`.
 */
export function networkPolicyLoopFor({
  k8s, reach, inputs, mode = () => 'on', holder = () => true, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => Date.now(), log = () => {},
}) {
  const state = {
    at: '', mode: 'on', held: 0, written: 0, removed: 0, waiting: '', failed: '', rolledBack: [],
  };
  // What was put back, by policy, with the spec it would have had: not written again while it would be the same.
  const blocked = new Map();
  let running = false;

  const collection = (namespace) => `${ NETWORK_POLICY_LOOP_API }/namespaces/${ namespace }/networkpolicies`;
  const ours = (p) => !!p?.metadata?.labels?.[NETWORK_POLICIES_LABEL] && p.metadata.labels[NETWORK_POLICY_LOOP_MANAGED] === 'dev-api';

  async function remove(policy) {
    await k8s(`${ collection(policy.metadata.namespace) }/${ policy.metadata.name }`, { method: 'DELETE' }).catch((e) => {
      if (e?.status !== 404) {
        throw e;
      }
    });
    state.removed += 1;
  }

  /** Write `want` over `old` (or make it), and answer what the apiserver holds now. */
  async function write(want, old) {
    if (!old) {
      return k8s(collection(want.metadata.namespace), { method: 'POST', body: JSON.stringify(want) });
    }

    return k8s(`${ collection(want.metadata.namespace) }/${ want.metadata.name }`, {
      method: 'PUT',
      body:   JSON.stringify({ ...want, metadata: { ...want.metadata, resourceVersion: old.metadata?.resourceVersion } }),
    });
  }

  /** The policy that was there before a write, put back over what the write made. */
  function restoreOf(old, made) {
    return {
      apiVersion: 'networking.k8s.io/v1',
      kind:       'NetworkPolicy',
      metadata:   {
        namespace: old.metadata.namespace, name: old.metadata.name, labels: { ...(old.metadata.labels || {}) }, resourceVersion: made?.metadata?.resourceVersion,
      },
      spec: old.spec,
    };
  }

  async function one(want, old, tool) {
    const key = networkPolicyLoopKey(want);

    if (old && !networkPoliciesDiffer(old, want)) {
      state.held += 1;
      blocked.delete(key);

      return;
    }
    const spec = JSON.stringify(want.spec);

    if (blocked.get(key) === spec) {
      return;
    }
    const probe = networkPoliciesProbe(want, tool ? { service: tool.namespace, port: tool.port } : {});

    if (probe && tool?.scheme) {
      probe.scheme = tool.scheme;
    }
    const before = await reach(probe);
    const made = await write(want, old);

    state.written += 1;
    if (!probe) {
      return;
    }
    await sleep(NETWORK_POLICY_LOOP_SETTLE_MS);
    const after = await reach(probe);
    const verdict = networkPoliciesVerdict({ before, after });

    if (verdict.keep) {
      return;
    }
    if (old) {
      await k8s(`${ collection(want.metadata.namespace) }/${ want.metadata.name }`, { method: 'PUT', body: JSON.stringify(restoreOf(old, made)) });
    } else {
      await remove(want);
    }
    blocked.set(key, spec);
    state.rolledBack = [{ policy: key, why: verdict.why, at: new Date(now()).toISOString() }, ...state.rolledBack.filter((r) => r.policy !== key)].slice(0, NETWORK_POLICY_LOOP_KEEP);
    log(`${ key }: ${ old ? 'put back as it was' : 'removed' }: ${ verdict.why }`);
  }

  async function tick() {
    if (running || !holder()) {
      return state;
    }
    running = true;
    let partly = '';

    try {
      const listed = await k8s(`${ NETWORK_POLICY_LOOP_API }/networkpolicies?labelSelector=${ encodeURIComponent(NETWORK_POLICIES_LABEL) }`);
      const have = new Map((listed?.items || []).filter(ours).map((p) => [networkPolicyLoopKey(p), p]));

      state.mode = NETWORK_POLICY_LOOP_MODES.includes(mode()) ? mode() : 'on';
      state.held = 0;
      state.waiting = '';
      if (state.mode === 'off') {
        for (const p of have.values()) {
          await remove(p);
        }
        blocked.clear();
        state.rolledBack = [];
      } else {
        const got = await inputs();
        const sources = got.apiserverSources || [];
        const tools = (got.tools || []).filter((t) => t?.namespace);
        let wanted = networkPoliciesWanted({ ...got, tools, apiserverSources: sources });

        // Without the proxy's address every tool page and the browser's desktop would be cut off; agents-api's policy
        // is the one the proxy never needed.
        if (!sources.length) {
          wanted = wanted.filter((p) => p.metadata.labels[NETWORK_POLICIES_LABEL] === 'agents-api');
          state.waiting = 'the apiserver\'s address toward pods is not known yet, so only agents-api\'s policy is written';
        }
        const failed = [];

        for (const want of wanted) {
          // One policy the apiserver refuses (a namespace being deleted, a name somebody else took) is that one's.
          // A 404 is a namespace that is gone, or not made yet: nothing there to guard.
          await one(want, have.get(networkPolicyLoopKey(want)), tools.find((t) => t.namespace === want.metadata.namespace))
            .catch((e) => (e?.status === 404 ? null : failed.push(`${ networkPolicyLoopKey(want) }: ${ String(e?.message || e).slice(0, 120) }`)));
        }
        if (failed.length) {
          partly = `${ failed.length } could not be written: ${ failed.join('; ') }`.slice(0, 400);
          log(partly);
        }
        // One of ours that is no longer wanted: a rule a release dropped. A tool's goes with its namespace anyway.
        if (sources.length) {
          const keys = new Set(wanted.map(networkPolicyLoopKey));

          for (const [key, p] of have) {
            if (!keys.has(key)) {
              await remove(p);
            }
          }
        }
      }
      state.failed = partly;
    } catch (e) {
      state.failed = String(e?.message || e).slice(0, 200);
      log(`could not keep the policies: ${ state.failed }`);
    } finally {
      state.at = new Date(now()).toISOString();
      running = false;
    }

    return state;
  }

  function report() {
    return { ...state, rolledBack: state.rolledBack.map((r) => ({ ...r })) };
  }

  return { tick, report };
}
