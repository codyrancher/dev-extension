// Multi-user P1.10's NetworkPolicies (S11), as pure builders: what each policy is, given who owns what. dev-api's
// reconcile loop (builder A, wave 3) lists the workspaces and tool namespaces, asks networkPoliciesWanted() for the
// policies, writes the ones that differ, and after each write probes its target the way the person reaches it,
// deleting the policy again when the probe answered before and not after (networkPoliciesVerdict). Ingress only: what
// S11 closes is one person's pods reaching another's browser, tools and agent, not anyone's way out.
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `networkPolicies` or
// `NETWORK_POLICIES_`.

/** The label every policy here carries, with the rule it is. dev-api lists and deletes only what it labeled. */
export const NETWORK_POLICIES_LABEL = 'dev.rancher.io/network-policy';

/** Where the shared pieces run, and the labels their pods carry (api.ts and agent.ts make them). */
export const NETWORK_POLICIES_DEV_SYSTEM = 'dev-system';
export const NETWORK_POLICIES_AGENT_NS = 'dev-agents';
export const NETWORK_POLICIES_PODS = { devApi: 'dev-api', agent: 'agent', browser: 'github-browser', personBrowser: 'browser' };

/** agents-api on the agent pod, and the shared browser's two ports: CDP, and the desktop a person watches. */
export const NETWORK_POLICIES_PORTS = { agentsApi: 8111, browserCdp: 9222, browserDesktop: 3000 };

/** The rules, by name: each is one policy, or one per tool/workspace namespace. */
export const NETWORK_POLICIES_RULES = ['agents-api', 'github-browser', 'person-browser', 'tool', 'workspace'];

const NETWORK_POLICIES_NAME_KEY = 'kubernetes.io/metadata.name';

function networkPoliciesPods(namespace, app) {
  return {
    namespaceSelector: { matchLabels: { [NETWORK_POLICIES_NAME_KEY]: namespace } },
    podSelector:       { matchLabels: { app } },
  };
}

/** dev-api's pods, which reach everything: they serve every person's requests and probe each policy. */
export function networkPoliciesDevApi() {
  return networkPoliciesPods(NETWORK_POLICIES_DEV_SYSTEM, NETWORK_POLICIES_PODS.devApi);
}

/** The agent pod, the standing owner's in phase 1 (decision 2). */
export function networkPoliciesAgent() {
  return networkPoliciesPods(NETWORK_POLICIES_AGENT_NS, NETWORK_POLICIES_PODS.agent);
}

/** The shared browser, which opens tools' pages. */
export function networkPoliciesBrowser() {
  return networkPoliciesPods(NETWORK_POLICIES_DEV_SYSTEM, NETWORK_POLICIES_PODS.browser);
}

/**
 * Namespaces by name, or null when there are none: an `In` with no values is refused by the apiserver, and a peer
 * that matches nothing should be left out rather than written.
 */
export function networkPoliciesNamespaces(names) {
  const values = [...new Set((names || []).map((n) => String(n || '')).filter(Boolean))].sort();

  return values.length ? { namespaceSelector: { matchExpressions: [{ key: NETWORK_POLICIES_NAME_KEY, operator: 'In', values }] } } : null;
}

/**
 * The apiserver's source addresses as ipBlock peers. The person opens tool pages, the live build and the browser's
 * desktop through Rancher's service proxy, which connects from the apiserver's own address, not from a pod; without
 * these the person's own pages would stop. An address becomes a host prefix; a CIDR is kept; anything else is dropped.
 */
export function networkPoliciesSources(addresses) {
  const out = [];

  for (const raw of addresses || []) {
    const text = String(raw || '').trim();
    const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(\/(\d{1,2}))?$/.exec(text);

    if (v4 && v4.slice(1, 5).every((p) => Number(p) <= 255) && (!v4[6] || Number(v4[6]) <= 32)) {
      out.push(v4[5] ? text : `${ text }/32`);
    } else if (/^[0-9a-f:]+(\/\d{1,3})?$/i.test(text) && text.includes(':')) {
      out.push(text.includes('/') ? text : `${ text }/128`);
    }
  }

  return [...new Set(out)].sort().map((cidr) => ({ ipBlock: { cidr } }));
}

function networkPoliciesObject(namespace, name, rule, podSelector, ingress) {
  return {
    apiVersion: 'networking.k8s.io/v1',
    kind:       'NetworkPolicy',
    metadata:   { namespace, name, labels: { [NETWORK_POLICIES_LABEL]: rule, 'app.kubernetes.io/managed-by': 'dev-api' } },
    spec:       { podSelector, policyTypes: ['Ingress'], ingress },
  };
}

const networkPoliciesTcp = (...ports) => ports.map((port) => ({ protocol: 'TCP', port }));

/**
 * agents-api answers dev-api alone: every page and workspace reaches a conversation through dev-api. The shared
 * browser, the same owner's in phase 1, still reaches the agent pod's other ports, because a review opens a dev server
 * the agent runs there (https://<agent pod ip>:8005) in that browser; it is kept off 8111 like everyone else.
 *
 * A person's own pod (phase 3, `dev-u-<id>`, person-pod.mjs) gets the same rule in its namespace without the browser's:
 * nothing but dev-api reaches it at all, as the plan's 2.1 has it.
 */
export function networkPoliciesAgentsApi(namespace = NETWORK_POLICIES_AGENT_NS) {
  const agentsApi = NETWORK_POLICIES_PORTS.agentsApi;
  const browser = namespace === NETWORK_POLICIES_AGENT_NS ?
    [{ from: [networkPoliciesBrowser()], ports: [{ protocol: 'TCP', port: 1, endPort: agentsApi - 1 }, { protocol: 'TCP', port: agentsApi + 1, endPort: 65535 }] }] :
    [];

  return networkPoliciesObject(namespace, 'dev-agents-api', 'agents-api', { matchLabels: { app: NETWORK_POLICIES_PODS.agent } }, [
    { from: [networkPoliciesDevApi()], ports: networkPoliciesTcp(agentsApi) },
    ...browser,
  ]);
}

/**
 * The adopted browser (`dev-system/github-browser`): CDP (9222) and the desktop (3000) from dev-api alone,
 * and the desktop alone from the apiserver (phase 4 R2, P4.11: closes phase 1's S11 workspace-pod exception;
 * all CDP goes through dev-api's proof-checked relay). Nobody else's pod reaches either port.
 */
export function networkPoliciesGithubBrowser({ apiserverSources = [] } = {}) {
  const sources = networkPoliciesSources(apiserverSources);
  const ingress = [{
    from:  [networkPoliciesDevApi()],
    ports: networkPoliciesTcp(NETWORK_POLICIES_PORTS.browserCdp, NETWORK_POLICIES_PORTS.browserDesktop),
  }];

  if (sources.length) {
    ingress.push({ from: sources, ports: networkPoliciesTcp(NETWORK_POLICIES_PORTS.browserDesktop) });
  }

  return networkPoliciesObject(NETWORK_POLICIES_DEV_SYSTEM, 'dev-github-browser', 'github-browser', { matchLabels: { app: NETWORK_POLICIES_PODS.browser } }, ingress);
}

/**
 * A person's own GitHub browser pod (`dev-u-<id>/browser`, phase 4 P4.1): admits only dev-api on 9222 and 3000,
 * and apiserverSources on 3000 (for the KasmVNC desktop proxy). Never admits any workspace, agent, or other person's pod.
 */
export function networkPoliciesPersonBrowser(namespace, { apiserverSources = [] } = {}) {
  const sources = networkPoliciesSources(apiserverSources);
  const ingress = [{
    from:  [networkPoliciesDevApi()],
    ports: networkPoliciesTcp(NETWORK_POLICIES_PORTS.browserCdp, NETWORK_POLICIES_PORTS.browserDesktop),
  }];

  if (sources.length) {
    ingress.push({ from: sources, ports: networkPoliciesTcp(NETWORK_POLICIES_PORTS.browserDesktop) });
  }

  return networkPoliciesObject(String(namespace), 'dev-browser', 'person-browser', { matchLabels: { app: NETWORK_POLICIES_PODS.personBrowser } }, ingress);
}

/**
 * A tool's namespace (`dev-<ws>-<kind>`): every port, from its owner's workspace namespaces and the owner's other tool
 * namespaces, the agent pod, dev-api, the shared browser, the apiserver, and the tool's own other pods (a tool may be
 * more than one pod, as Rancher's is). The owner's tools reach each other because that is how they are used: an e2e
 * runner drives the dev server and the Rancher tool by their Service names, and a dev server's API proxy talks to the
 * Rancher tool it is pointed at.
 *
 * A personal tool (`scope: personal`, `dev-u-<uid>-<kind>`) leaves the shared browser out (2026-12-23): it is one person's,
 * it may hold their sign-ins, and it is never opened in the shared browser. Its page comes through the apiserver, an
 * agent through its Service.
 */
export function networkPoliciesTool({
  namespace, ownerNamespaces = [], toolNamespaces = [], apiserverSources = [], scope = 'workspace',
}) {
  const own = String(namespace);
  const owners = networkPoliciesNamespaces([...ownerNamespaces, ...toolNamespaces].filter((n) => String(n || '') !== own));

  return networkPoliciesObject(own, 'dev-tool', 'tool', {}, [{
    from: [
      { podSelector: {} },
      ...(owners ? [owners] : []),
      networkPoliciesAgent(),
      networkPoliciesDevApi(),
      ...(scope === 'personal' ? [] : [networkPoliciesBrowser()]),
      ...networkPoliciesSources(apiserverSources),
    ],
  }]);
}

/**
 * Every policy dev-api should hold.
 *
 * - `workspaces`: `{ name, namespace, owner }`, the AppInstances on this cluster (owner '' when unowned).
 * - `tools`: `{ namespace, workspace, scope }`, the tool namespaces (`scope` 'personal' for a personal tool's).
 * - `browserOwner`: whose the shared browser is (the standing owner in phase 1).
 * - `apiserverSources`: the apiserver's source addresses.
 * - `personNamespaces`: each person's own namespace their pod is made in (phase 3), for agents-api's rule there.
 *
 * A person's workspace namespaces are those of every workspace they own, and their tool namespaces those of every
 * tool of those workspaces, so a workspace or a tool reaches its owner's other workspaces' and tools' tools, as it
 * does today, and no one else's. A tool whose workspace is gone is reached by nothing but the shared pieces and the
 * apiserver until housekeeping removes it, and reaches no other tool.
 *
 * Throws, writing nothing, when networkPoliciesProblems finds a tool policy that shuts its owner out or lets another
 * person in: the loop's probe goes through the apiserver, which every tool policy admits by address, so a policy that
 * cut the owner's own pods off would otherwise be written and kept. `tool` builds a tool's policy, and is handed in
 * only by a test, to give the check a wrong one.
 */
/**
 * A workspace's namespace (`dev-<ws>`, S30): Ingress only, blocking cross-owner pod-to-pod traffic between `dev-*`
 * namespaces while preserving all DNS/egress and required traffic to `dev-system` (`dev-api`, `external-services-api`).
 * Admits same-namespace pods, the owner's own workspace/tool/agent namespaces, `dev-api`, and the apiserver proxy.
 */
export function networkPoliciesWorkspace({
  namespace, ownerNamespaces = [], toolNamespaces = [], agentNamespace = '', apiserverSources = [],
}) {
  const own = String(namespace);
  const peerNs = [...ownerNamespaces, ...toolNamespaces, ...(agentNamespace ? [agentNamespace] : [])].filter((n) => String(n || '') && String(n) !== own);
  const owners = networkPoliciesNamespaces(peerNs);

  return networkPoliciesObject(own, 'dev-workspace', 'workspace', {}, [{
    from: [
      { podSelector: {} },
      ...(owners ? [owners] : []),
      ...(agentNamespace ? [] : [networkPoliciesAgent()]),
      networkPoliciesDevApi(),
      ...networkPoliciesSources(apiserverSources),
    ],
  }]);
}

export function networkPoliciesWanted({
  workspaces = [], tools = [], apiserverSources = [], personNamespaces = [], includeWorkspaces = false, tool = networkPoliciesTool,
} = {}) {
  const { byOwner, toolsByOwner, ownerOf } = networkPoliciesOwners(workspaces, tools);
  const personNs = [...new Set(personNamespaces.map(String).filter((n) => n && n !== NETWORK_POLICIES_AGENT_NS))].sort();
  const personNsSet = new Set(personNs);
  const wanted = [
    networkPoliciesAgentsApi(),
    networkPoliciesGithubBrowser({ apiserverSources }),
    // Each person's own pod's (phase 3) and browser pod's (phase 4), in the namespace their pods live in.
    ...personNs.map(networkPoliciesAgentsApi),
    ...personNs.map((ns) => networkPoliciesPersonBrowser(ns, { apiserverSources })),
  ];

  for (const t of [...tools].sort((a, b) => String(a?.namespace).localeCompare(String(b?.namespace)))) {
    const owner = ownerOf.get(String(t?.workspace || ''));
    const known = owner !== undefined;

    wanted.push(tool({
      namespace: t.namespace, ownerNamespaces: known ? byOwner.get(owner) || [] : [], toolNamespaces: known ? toolsByOwner.get(owner) || [] : [], apiserverSources, scope: t.scope,
    }));
  }
  if (includeWorkspaces) {
    for (const w of [...workspaces].sort((a, b) => String(a?.namespace).localeCompare(String(b?.namespace)))) {
      const ns = String(w?.namespace || '');
      const owner = String(w?.owner || '');

      if (!ns) {
        continue;
      }
      const uid = /^local---(.+)$/.exec(owner)?.[1] || '';
      const userAgentNs = uid && personNsSet.has(`dev-u-${ uid }`) ? `dev-u-${ uid }` : '';

      wanted.push(networkPoliciesWorkspace({
        namespace:       ns,
        ownerNamespaces: owner ? byOwner.get(owner) || [] : [],
        toolNamespaces:  owner ? toolsByOwner.get(owner) || [] : [],
        agentNamespace:  userAgentNs,
        apiserverSources,
      }));
    }
  }
  const problems = networkPoliciesProblems(wanted, { workspaces, tools });

  if (problems.length) {
    throw new Error(`no policy was written, because ${ problems.length === 1 ? 'a tool policy' : `${ problems.length } tool policies` } would cut off its owner or let another person in: ${ problems.join('; ') }`);
  }

  return wanted;
}

/**
 * S30 invariant check: verify cross-owner isolation holds even if owner A deletes every NetworkPolicy in A's own
 * project namespaces, and verify every workspace policy blocks other owners while keeping Ingress-only egress open.
 */
export function networkPoliciesVerifyS30(policies, { workspaces = [], tools = [] } = {}) {
  const { byOwner, toolsByOwner } = networkPoliciesOwners(workspaces, tools);
  const everyone = [...new Set([...byOwner.keys(), ...toolsByOwner.keys()])].filter(Boolean);
  const problems = [...networkPoliciesProblems(policies, { workspaces, tools })];

  for (const w of workspaces || []) {
    const ns = String(w?.namespace || '');
    const owner = String(w?.owner || '');
    const policy = (policies || []).find((p) => p?.metadata?.namespace === ns && p?.metadata?.labels?.[NETWORK_POLICIES_LABEL] === 'workspace');

    if (!ns || !owner || !policy) {
      continue;
    }
    if ((policy.spec?.policyTypes || []).includes('Egress')) {
      problems.push(`${ ns } must not restrict Egress (DNS and dev-system traffic must remain open)`);
    }
    const others = everyone
      .filter((o) => o !== owner)
      .flatMap((o) => [...(byOwner.get(o) || []), ...(toolsByOwner.get(o) || [])])
      .filter((otherNs) => otherNs && networkPoliciesAdmits(policy, { namespace: otherNs, labels: {} }));

    if (others.length) {
      problems.push(`${ ns } lets in another person's ${ others.join(', ') }`);
    }
  }

  return problems;
}

/** Each owner's workspace namespaces and tool namespaces, and each workspace's owner. A tool of no workspace has none. */
function networkPoliciesOwners(workspaces, tools) {
  const byOwner = new Map();
  const toolsByOwner = new Map();
  const ownerOf = new Map();

  for (const w of workspaces) {
    const owner = String(w?.owner || '');

    ownerOf.set(String(w?.name || ''), owner);
    byOwner.set(owner, [...(byOwner.get(owner) || []), String(w?.namespace || '')]);
  }
  for (const t of tools) {
    const owner = ownerOf.get(String(t?.workspace || ''));

    if (owner !== undefined) {
      toolsByOwner.set(owner, [...(toolsByOwner.get(owner) || []), String(t?.namespace || '')]);
    }
  }

  return { byOwner, toolsByOwner, ownerOf };
}

/**
 * Whether a policy lets a pod `{ namespace, labels }` in on some port, as the NetworkPolicy API reads the peers this
 * module writes: a namespaceSelector by labels or an `In` on the name label, a podSelector by labels (in the policy's
 * own namespace when there is no namespaceSelector). A namespace carries its own name label, as the apiserver sets it.
 */
export function networkPoliciesAdmits(policy, from) {
  const match = (sel, labels) => Object.entries(sel?.matchLabels || {}).every(([k, v]) => labels?.[k] === v) &&
    (sel?.matchExpressions || []).every((e) => e.operator === 'In' && (e.values || []).includes(labels?.[e.key]));
  const nsLabels = { [NETWORK_POLICIES_NAME_KEY]: String(from?.namespace || '') };

  return (policy?.spec?.ingress || []).some((rule) => (rule.from || []).some((peer) => {
    if (peer.ipBlock || !from?.namespace) {
      return false;
    }
    const inNamespace = peer.namespaceSelector ? match(peer.namespaceSelector, nsLabels) : from.namespace === policy.metadata?.namespace;

    return inNamespace && (!peer.podSelector || match(peer.podSelector, from.labels || {}));
  }));
}

/**
 * What a set of tool policies gets wrong, against the rule rather than against how networkPoliciesTool builds it:
 * every namespace of a tool's owner (their workspaces and those workspaces' tools) gets in, and no workspace or tool
 * namespace of anyone else's does. One line per policy that is wrong, naming the namespaces; empty when none is.
 */
export function networkPoliciesProblems(policies, { workspaces = [], tools = [] } = {}) {
  const { byOwner, toolsByOwner, ownerOf } = networkPoliciesOwners(workspaces, tools);
  const everyone = [...new Set([...byOwner.keys(), ...toolsByOwner.keys()])];
  const problems = [];

  for (const t of tools) {
    const owner = ownerOf.get(String(t?.workspace || ''));
    const policy = (policies || []).find((p) => p?.metadata?.namespace === t?.namespace && p?.metadata?.labels?.[NETWORK_POLICIES_LABEL] === 'tool');

    if (owner === undefined || !policy) {
      continue;
    }
    const mine = (o) => [...(byOwner.get(o) || []), ...(toolsByOwner.get(o) || [])].filter((n) => n && n !== t.namespace);
    const shut = mine(owner).filter((n) => !networkPoliciesAdmits(policy, { namespace: n, labels: {} }));
    const others = everyone.filter((o) => o !== owner).flatMap(mine).filter((n) => networkPoliciesAdmits(policy, { namespace: n, labels: {} }));

    if (shut.length || others.length) {
      problems.push(`${ t.namespace }${ shut.length ? ` shuts out its owner's ${ shut.join(', ') }` : '' }${ shut.length && others.length ? ' and' : '' }${ others.length ? ` lets in another person's ${ others.join(', ') }` : '' }`);
    }
  }

  return problems;
}

/** Whether a policy on the cluster differs from the wanted one in anything this module decides. */
export function networkPoliciesDiffer(have, want) {
  const pick = (p) => JSON.stringify({ labels: p?.metadata?.labels?.[NETWORK_POLICIES_LABEL] || '', spec: p?.spec || null });

  return pick(have) !== pick(want);
}

/**
 * How to check a policy did not cut the person off, the way they reach its target: through the apiserver's service
 * proxy for the browser's desktop and a tool (a tool's Service and port are the caller's to name), and from dev-api
 * itself for agents-api, which only dev-api may reach.
 */
export function networkPoliciesProbe(policy, { service = '', port = 0, path = '/' } = {}) {
  const rule = policy?.metadata?.labels?.[NETWORK_POLICIES_LABEL];

  if (rule === 'agents-api') {
    return {
      via: 'direct', namespace: String(policy.metadata?.namespace || NETWORK_POLICIES_AGENT_NS), service: 'agents-api', port: NETWORK_POLICIES_PORTS.agentsApi, path: '/',
    };
  }
  if (rule === 'github-browser') {
    return { via: 'proxy', namespace: NETWORK_POLICIES_DEV_SYSTEM, service: NETWORK_POLICIES_PODS.browser, port: NETWORK_POLICIES_PORTS.browserDesktop, path: '/' };
  }
  if (rule === 'person-browser') {
    return { via: 'proxy', namespace: String(policy.metadata?.namespace || ''), service: NETWORK_POLICIES_PODS.personBrowser, port: NETWORK_POLICIES_PORTS.browserDesktop, path: '/' };
  }
  if (rule === 'tool' && service && port) {
    return { via: 'proxy', namespace: policy.metadata.namespace, service: String(service), port: Number(port), path };
  }

  return null;
}

/**
 * Keep a policy, or delete it again. A probe result is `{ reached }`: any HTTP answer is reached, a refused or timed
 * out connection is not. Only a target that answered before the policy and not after is taken as the policy's doing;
 * one that did not answer before was already down, and deleting the policy would not bring it back.
 */
export function networkPoliciesVerdict({ before, after }) {
  if (before?.reached && !after?.reached) {
    return { keep: false, why: `its target answered before the policy and not after (${ after?.error || 'no answer' }), so it was deleted again` };
  }
  if (!before?.reached) {
    return { keep: true, why: 'its target did not answer before the policy either' };
  }

  return { keep: true, why: '' };
}
