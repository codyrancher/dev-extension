// Multi-user P1.10's NetworkPolicy builders (dev-api/network-policies.mjs), pure: what each policy admits, for two
// people A and C, and the probe's keep-or-delete decision. The wiring (reconcile loop, probe, /system/health) is
// tested where it lands, in server.mjs's step.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  NETWORK_POLICIES_LABEL, NETWORK_POLICIES_PORTS, NETWORK_POLICIES_RULES,
  networkPoliciesWanted, networkPoliciesGithubBrowser, networkPoliciesTool, networkPoliciesAgentsApi,
  networkPoliciesNamespaces, networkPoliciesSources, networkPoliciesDiffer, networkPoliciesProbe, networkPoliciesVerdict,
  networkPoliciesAdmits, networkPoliciesProblems,
} from '../dev-api/network-policies.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const NAME = 'kubernetes.io/metadata.name';

/**
 * Whether a policy admits a connection, as the NetworkPolicy API defines it: a source pod `{ namespace, labels }` or
 * an address `{ ip }`, to a destination pod `{ namespace, labels }` on a TCP port.
 */
function admits(policy, from, to, port) {
  const match = (sel, labels) => Object.entries(sel?.matchLabels || {}).every(([k, v]) => labels?.[k] === v) &&
    (sel?.matchExpressions || []).every((e) => e.operator === 'In' && e.values.includes(labels?.[e.key]));

  if (policy.metadata.namespace !== to.namespace || !match(policy.spec.podSelector, to.labels)) {
    return null; // not selected: this policy says nothing about it
  }

  return policy.spec.ingress.some((rule) => (!rule.ports || rule.ports.some((p) => p.protocol === 'TCP' && port >= p.port && port <= (p.endPort ?? p.port))) &&
    (rule.from || []).some((peer) => {
      if (peer.ipBlock) {
        return !!from.ip && peer.ipBlock.cidr === `${ from.ip }/32`;
      }
      if (!from.namespace) {
        return false;
      }
      const nsOk = peer.namespaceSelector ? match(peer.namespaceSelector, { [NAME]: from.namespace }) : from.namespace === policy.metadata.namespace;

      return nsOk && (!peer.podSelector || match(peer.podSelector, from.labels));
    }));
}

const pod = (namespace, labels = {}) => ({ namespace, labels });
const DEV_API = pod('dev-system', { app: 'dev-api' });
const AGENT = pod('dev-agents', { app: 'agent' });
const BROWSER = pod('dev-system', { app: 'github-browser' });
const APISERVER = { ip: '172.31.5.10' };
const A_WS1 = pod('dev-mu-a-ws1', { app: 'dev-mu-a-ws1' });
const A_WS2 = pod('dev-mu-a-ws2', { app: 'dev-mu-a-ws2' });
const C_WS = pod('dev-mu-c-ws', { app: 'dev-mu-c-ws' });
const C_SCRATCH = pod('mu-c-scratch', { app: 'scratch' });

const world = {
  workspaces: [
    { name: 'mu-a-ws1', namespace: 'dev-mu-a-ws1', owner: 'u-a' },
    { name: 'mu-a-ws2', namespace: 'dev-mu-a-ws2', owner: 'u-a' },
    { name: 'mu-c-ws', namespace: 'dev-mu-c-ws', owner: 'u-c' },
  ],
  tools: [
    { namespace: 'dev-mu-a-ws1-firefox', workspace: 'mu-a-ws1' },
    { namespace: 'dev-mu-c-ws-rancher', workspace: 'mu-c-ws' },
    { namespace: 'dev-mu-gone-firefox', workspace: 'mu-gone' },
  ],
  browserOwner:     'u-a',
  apiserverSources: [APISERVER.ip],
};

test('the wanted set: agents-api, the browser, one per tool namespace, each labeled with its rule, ingress only', () => {
  const wanted = networkPoliciesWanted(world);

  assert.deepEqual(wanted.map((p) => `${ p.metadata.namespace }/${ p.metadata.name }`), [
    'dev-agents/dev-agents-api', 'dev-system/dev-github-browser',
    'dev-mu-a-ws1-firefox/dev-tool', 'dev-mu-c-ws-rancher/dev-tool', 'dev-mu-gone-firefox/dev-tool',
  ]);
  for (const p of wanted) {
    assert.ok(NETWORK_POLICIES_RULES.includes(p.metadata.labels[NETWORK_POLICIES_LABEL]));
    assert.deepEqual(p.spec.policyTypes, ['Ingress'], 'nobody\'s way out is touched');
    assert.equal(p.apiVersion, 'networking.k8s.io/v1');
  }
  assert.deepEqual(networkPoliciesWanted(world), wanted, 'the same inputs give the same policies');
  assert.deepEqual(networkPoliciesWanted({ ...world, tools: [...world.tools].reverse() }), wanted, 'in a fixed order');
});

test('agents-api answers dev-api alone, on 8111; the shared browser reaches the agent pod\'s other ports, nobody else', () => {
  const p = networkPoliciesAgentsApi();

  assert.equal(admits(p, DEV_API, AGENT, NETWORK_POLICIES_PORTS.agentsApi), true);
  for (const from of [A_WS1, C_WS, C_SCRATCH, BROWSER, APISERVER]) {
    assert.equal(admits(p, from, AGENT, 8111), false, JSON.stringify(from));
  }
  assert.equal(admits(p, DEV_API, AGENT, 22), false, 'dev-api on no other port');
  for (const port of [1, 8005, 8110, 8112, 65535]) {
    assert.equal(admits(p, BROWSER, AGENT, port), true, `the browser opens a dev server the agent runs, on ${ port }`);
    for (const from of [A_WS1, C_WS, C_SCRATCH, APISERVER]) {
      assert.equal(admits(p, from, AGENT, port), false, `${ JSON.stringify(from) } on ${ port }`);
    }
  }
});

test('the browser: 9222 and 3000 from the agent pod, dev-api and its owner\'s workspaces; 3000 alone from the apiserver', () => {
  const p = networkPoliciesWanted(world)[1];

  for (const port of [9222, 3000]) {
    for (const from of [AGENT, DEV_API, A_WS1, A_WS2]) {
      assert.equal(admits(p, from, BROWSER, port), true, `${ JSON.stringify(from) } on ${ port }`);
    }
    for (const from of [C_WS, C_SCRATCH]) {
      assert.equal(admits(p, from, BROWSER, port), false, `another person's ${ JSON.stringify(from) } on ${ port }`);
    }
  }
  assert.equal(admits(p, APISERVER, BROWSER, 3000), true, 'the page shows the desktop through the service proxy');
  assert.equal(admits(p, APISERVER, BROWSER, 9222), false, 'the debugging port is never reached that way');
  assert.deepEqual(p.spec.ingress[0].from[2], { namespaceSelector: { matchExpressions: [{ key: NAME, operator: 'In', values: ['dev-mu-a-ws1', 'dev-mu-a-ws2'] }] } });
});

test('the browser with no owner workspaces and no apiserver address: no empty In, no empty rule', () => {
  const p = networkPoliciesGithubBrowser();

  assert.equal(p.spec.ingress.length, 1);
  assert.equal(p.spec.ingress[0].from.length, 2, 'the agent pod and dev-api only');
  assert.equal(JSON.stringify(p).includes('"values":[]'), false);
});

test('a tool: its owner\'s workspaces, the shared pieces, the apiserver and its own pods; not another person', () => {
  const [, , aTool, cTool, orphan] = networkPoliciesWanted(world);
  const aFirefox = pod('dev-mu-a-ws1-firefox', { app: 'firefox' });
  const cRancher = pod('dev-mu-c-ws-rancher', { app: 'rancher' });

  for (const from of [A_WS1, A_WS2, AGENT, DEV_API, BROWSER, APISERVER, pod('dev-mu-a-ws1-firefox', { app: 'proxy' })]) {
    assert.equal(admits(aTool, from, aFirefox, 3000), true, JSON.stringify(from));
  }
  for (const from of [C_WS, C_SCRATCH, pod('dev-mu-c-ws-rancher', { app: 'rancher' })]) {
    assert.equal(admits(aTool, from, aFirefox, 3000), false, JSON.stringify(from));
  }
  assert.equal(admits(cTool, C_WS, cRancher, 443), true);
  assert.equal(admits(cTool, A_WS1, cRancher, 443), false);
  assert.equal(admits(orphan, A_WS1, pod('dev-mu-gone-firefox', { app: 'firefox' }), 3000), false, 'a gone workspace\'s tool has no owner');
  assert.equal(admits(orphan, DEV_API, pod('dev-mu-gone-firefox', { app: 'firefox' }), 3000), true);
  assert.equal(networkPoliciesTool({ namespace: 'dev-x-y' }).spec.ingress[0].ports, undefined, 'every port the tool serves');
});

test('names and addresses: deduplicated and sorted; anything that is not an address is dropped', () => {
  assert.equal(networkPoliciesNamespaces([]), null);
  assert.equal(networkPoliciesNamespaces(['', null]), null);
  assert.deepEqual(networkPoliciesNamespaces(['b', 'a', 'b']).namespaceSelector.matchExpressions[0].values, ['a', 'b']);
  assert.deepEqual(networkPoliciesSources(['10.0.0.1', '10.0.0.1', '10.42.0.0/16', 'fd00::1', 'nonsense', '300.1.1.1', '10.2.3.4/40', '']).map((p) => p.ipBlock.cidr),
    ['10.0.0.1/32', '10.42.0.0/16', 'fd00::1/128']);
});

test('differ looks at the rule and the spec, not at what the apiserver adds', () => {
  const want = networkPoliciesAgentsApi();
  const have = {
    ...structuredClone(want),
    metadata: {
      ...want.metadata, uid: 'x', resourceVersion: '9', labels: { ...want.metadata.labels, other: 'y' },
    },
  };

  assert.equal(networkPoliciesDiffer(have, want), false);
  have.spec.ingress[0].ports[0].port = 8112;
  assert.equal(networkPoliciesDiffer(have, want), true);
  assert.equal(networkPoliciesDiffer(null, want), true);
});

test('each rule is probed the way it is reached', () => {
  const [agents, browser, tool] = networkPoliciesWanted(world);

  assert.deepEqual(networkPoliciesProbe(agents), {
    via: 'direct', namespace: 'dev-agents', service: 'agents-api', port: 8111, path: '/',
  });
  assert.deepEqual(networkPoliciesProbe(browser), {
    via: 'proxy', namespace: 'dev-system', service: 'github-browser', port: 3000, path: '/',
  });
  assert.equal(networkPoliciesProbe(tool), null, 'a tool\'s Service and port are the caller\'s to name');
  assert.deepEqual(networkPoliciesProbe(tool, { service: 'firefox', port: 3000 }), {
    via: 'proxy', namespace: 'dev-mu-a-ws1-firefox', service: 'firefox', port: 3000, path: '/',
  });
  assert.equal(networkPoliciesProbe({ metadata: { labels: {} } }), null);
});

test('a policy is deleted again only when its target answered before it and not after', () => {
  assert.deepEqual(networkPoliciesVerdict({ before: { reached: true }, after: { reached: true } }), { keep: true, why: '' });
  const cut = networkPoliciesVerdict({ before: { reached: true }, after: { reached: false, error: 'connect ETIMEDOUT' } });

  assert.equal(cut.keep, false);
  assert.match(cut.why, /answered before the policy and not after \(connect ETIMEDOUT\)/);
  assert.equal(networkPoliciesVerdict({ before: { reached: false }, after: { reached: false } }).keep, true, 'already down');
  assert.equal(networkPoliciesVerdict({ before: { reached: false }, after: { reached: true } }).keep, true);
  assert.equal(networkPoliciesVerdict({}).keep, true);
});

/** A's workspace with every tool it uses together, a second workspace of A's with one, and C's with the same kinds. */
const tooled = {
  ...world,
  tools: [
    { namespace: 'dev-mu-a-ws1-e2e', workspace: 'mu-a-ws1' },
    { namespace: 'dev-mu-a-ws1-dev-server', workspace: 'mu-a-ws1' },
    { namespace: 'dev-mu-a-ws1-rancher', workspace: 'mu-a-ws1' },
    { namespace: 'dev-mu-a-ws2-storybook', workspace: 'mu-a-ws2' },
    { namespace: 'dev-mu-c-ws-e2e', workspace: 'mu-c-ws' },
    { namespace: 'dev-mu-c-ws-rancher', workspace: 'mu-c-ws' },
    { namespace: 'dev-mu-gone-e2e', workspace: 'mu-gone' },
  ],
};

test('a tool admits its owner\'s other tools, of every workspace of theirs, and no one else\'s', () => {
  const wanted = networkPoliciesWanted(tooled);
  const of = (namespace) => wanted.find((p) => p.metadata.namespace === namespace);
  const aE2e = pod('dev-mu-a-ws1-e2e', { app: 'e2e' });
  const aDev = pod('dev-mu-a-ws1-dev-server', { app: 'dev-server' });
  const aRancher = pod('dev-mu-a-ws1-rancher', { app: 'rancher' });
  const aStorybook = pod('dev-mu-a-ws2-storybook', { app: 'storybook' });
  const cE2e = pod('dev-mu-c-ws-e2e', { app: 'e2e' });
  const cRancher = pod('dev-mu-c-ws-rancher', { app: 'rancher' });
  const goneE2e = pod('dev-mu-gone-e2e', { app: 'e2e' });

  assert.equal(admits(of('dev-mu-a-ws1-dev-server'), aE2e, aDev, 8005), true, 'the e2e runner drives the dev server');
  assert.equal(admits(of('dev-mu-a-ws1-rancher'), aE2e, aRancher, 443), true, 'the e2e runner drives the Rancher tool');
  assert.equal(admits(of('dev-mu-a-ws1-rancher'), aDev, aRancher, 443), true, 'the dev server\'s API proxy reaches its Rancher');
  assert.equal(admits(of('dev-mu-a-ws1-dev-server'), aStorybook, aDev, 8005), true, 'a tool of another workspace of the same owner');
  assert.equal(admits(of('dev-mu-a-ws2-storybook'), aRancher, aStorybook, 6006), true);
  for (const [target, at, port] of [['dev-mu-a-ws1-dev-server', aDev, 8005], ['dev-mu-a-ws1-rancher', aRancher, 443]]) {
    for (const from of [cE2e, cRancher, C_WS, C_SCRATCH, goneE2e]) {
      assert.equal(admits(of(target), from, at, port), false, `${ from.namespace } into ${ target }`);
    }
  }
  assert.equal(admits(of('dev-mu-c-ws-rancher'), aE2e, cRancher, 443), false, 'nor A\'s into C\'s');
  assert.equal(admits(of('dev-mu-c-ws-rancher'), cE2e, cRancher, 443), true);
  assert.equal(admits(of('dev-mu-gone-e2e'), aDev, goneE2e, 80), false, 'a gone workspace\'s tool has no owner\'s tools either');
  assert.deepEqual(of('dev-mu-a-ws1-rancher').spec.ingress[0].from[1].namespaceSelector.matchExpressions[0].values,
    ['dev-mu-a-ws1', 'dev-mu-a-ws1-dev-server', 'dev-mu-a-ws1-e2e', 'dev-mu-a-ws2', 'dev-mu-a-ws2-storybook'], 'one In, sorted, without the tool\'s own namespace');
});

test('the self-check names a tool policy that shuts out its owner\'s tools or lets another person\'s in, which the probe cannot see', () => {
  const wanted = networkPoliciesWanted(tooled);

  assert.deepEqual(networkPoliciesProblems(wanted, tooled), [], 'what is wanted passes its own check');

  // The policy as phase 1 first wrote it: the owner's workspaces, not their tools.
  const workspacesOnly = wanted.map((p) => (p.metadata.namespace === 'dev-mu-a-ws1-dev-server' ?
    networkPoliciesTool({ namespace: 'dev-mu-a-ws1-dev-server', ownerNamespaces: ['dev-mu-a-ws1', 'dev-mu-a-ws2'], apiserverSources: [APISERVER.ip] }) : p));

  assert.deepEqual(networkPoliciesProblems(workspacesOnly, tooled), [
    'dev-mu-a-ws1-dev-server shuts out its owner\'s dev-mu-a-ws1-e2e, dev-mu-a-ws1-rancher, dev-mu-a-ws2-storybook',
  ]);
  const lets = wanted.map((p) => (p.metadata.namespace === 'dev-mu-a-ws1-rancher' ?
    networkPoliciesTool({ namespace: 'dev-mu-a-ws1-rancher', ownerNamespaces: ['dev-mu-a-ws1', 'dev-mu-a-ws2', 'dev-mu-c-ws'], toolNamespaces: ['dev-mu-a-ws1-e2e', 'dev-mu-a-ws1-dev-server', 'dev-mu-a-ws2-storybook', 'dev-mu-c-ws-e2e'] }) : p));

  assert.deepEqual(networkPoliciesProblems(lets, tooled), ['dev-mu-a-ws1-rancher lets in another person\'s dev-mu-c-ws, dev-mu-c-ws-e2e']);
  // The probe cannot see it: through the apiserver, both reach the tool.
  assert.equal(admits(workspacesOnly.find((p) => p.metadata.namespace === 'dev-mu-a-ws1-dev-server'), APISERVER, pod('dev-mu-a-ws1-dev-server', { app: 'dev-server' }), 8005), true);
  // And wanted, given a builder that leaves the owner's tools out, writes nothing and says which.
  assert.throws(() => networkPoliciesWanted({ ...tooled, tool: ({ toolNamespaces, ...rest }) => networkPoliciesTool(rest) }),
    /^Error: no policy was written, because 6 tool policies would cut off its owner .*dev-mu-a-ws1-dev-server shuts out its owner's dev-mu-a-ws1-e2e, dev-mu-a-ws1-rancher/);
  // A namespace selector is read the way the apiserver reads it, matchLabels and matchExpressions both.
  assert.equal(networkPoliciesAdmits({ metadata: { namespace: 'x' }, spec: { ingress: [{ from: [{ namespaceSelector: { matchLabels: { [NAME]: 'y' } } }] }] } }, { namespace: 'y' }), true);
  assert.equal(networkPoliciesAdmits({ metadata: { namespace: 'x' }, spec: { ingress: [{ from: [{ podSelector: {} }] }] } }, { namespace: 'y' }), false, 'a bare podSelector is the policy\'s own namespace');
  assert.equal(networkPoliciesAdmits({ metadata: { namespace: 'x' }, spec: { ingress: [{ from: [{ ipBlock: { cidr: '10.0.0.0/8' } }] }] } }, { namespace: 'x' }), false);
});

test('the module follows the inlining rules: one prefix, only local named imports, no import.meta', () => {
  const src = fs.readFileSync(path.join(here, '..', 'dev-api', 'network-policies.mjs'), 'utf8');

  assert.doesNotMatch(src, /^import /m);
  assert.doesNotMatch(src, /import\.meta|__dirname|__filename/);
  for (const m of src.matchAll(/^(?:export )?(?:const|function|async function) (\w+)/gm)) {
    assert.match(m[1], /^(networkPolicies|NETWORK_POLICIES_)/, m[1]);
  }
});
