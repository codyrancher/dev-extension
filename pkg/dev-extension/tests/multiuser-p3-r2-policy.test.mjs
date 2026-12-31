// Multi-user phase 3, P3.13 (R2): Q2 ValidatingAdmissionPolicy + Binding (spec.md §11) and
// the P3.13 grep test asserting no shipped code reads `dev-system/claude-credentials` or `dev-agents/agent-credential`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const code = (text) => text.split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*|#)/.test(line)).join('\n');
const ts = createRequire(import.meta.url)('typescript');
let loads = 0;

async function loadPodModule({ channel = 'release', devFetch }) {
  const stubs = {
    './channel':        { CHANNEL: channel },
    './api':            { devFetch },
    './pod-memo.mjs':   { forgetPod: () => {} },
    './fs-listing.mjs': { FIND_FORMAT: '', isWalkable: () => false, parseListing: () => ({ entries: [] }) },
  };
  const key = `__podPolicyStubs_${ ++loads }`;

  globalThis[key] = stubs;
  try {
    const js = ts.transpileModule(read('pod.ts'), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    }).outputText.replace(/^import\s*\{([^}]*)\}\s*from\s*'([^']+)';[^\n]*$/gm, (whole, names, from) => {
      assert.ok(from in stubs, `pod.ts imports ${ from }`);

      return `const {${ names.replace(/\s+as\s+/g, ': ') }} = globalThis[${ JSON.stringify(key) }][${ JSON.stringify(from) }];`;
    });

    return await import(`data:text/javascript;base64,${ Buffer.from(`${ js }\n// load ${ loads }\n`).toString('base64') }`);
  } finally {
    delete globalThis[key];
  }
}

/** Evaluate the policy's simple CEL expressions against an AdmissionRequest fixture (supports CEL `has(obj.key)`). */
function evalCel(expr, request) {
  const jsExpr = expr.replace(/has\((\w+(?:\.\w+)*)\)/g, (_, pathExpr) => {
    const parts = pathExpr.split('.');
    const key = parts.pop();

    return `(${ parts.join('.') } != null && Object.prototype.hasOwnProperty.call(${ parts.join('.') }, ${ JSON.stringify(key) }))`;
  });
  // Mimic CEL's strict field access: accessing a missing key on request throws an error.
  const strictRequest = new Proxy(request, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && !(prop in target)) {
        throw new Error(`no such key: ${ prop }`);
      }

      return Reflect.get(target, prop, receiver);
    },
  });
  const fn = new Function('request', `return (${ jsExpr });`);

  return Boolean(fn(strictRequest));
}

test('Q2 ValidatingAdmissionPolicy + Binding manifest and CEL rules guard agent-credential in dev-agents and dev-u-*', async() => {
  const mod = await loadPodModule({ devFetch: async() => null });
  const policy = mod.agentCredentialPolicyBody();
  const binding = mod.agentCredentialPolicyBindingBody();

  assert.equal(policy.apiVersion, 'admissionregistration.k8s.io/v1');
  assert.equal(policy.kind, 'ValidatingAdmissionPolicy');
  assert.equal(policy.metadata.name, mod.AGENT_CREDENTIAL_POLICY);
  assert.equal(policy.spec.failurePolicy, 'Fail');
  assert.deepEqual(policy.spec.matchConstraints.resourceRules, [{
    apiGroups:   [''],
    apiVersions: ['v1'],
    operations:  ['CREATE', 'UPDATE', 'DELETE'],
    resources:   ['secrets'],
  }]);
  assert.equal(policy.spec.matchConditions.length, 1);
  assert.equal(policy.spec.validations.length, 1);
  assert.match(policy.spec.validations[0].message, /PUT \/me\/agent-credential/);

  assert.equal(binding.apiVersion, 'admissionregistration.k8s.io/v1');
  assert.equal(binding.kind, 'ValidatingAdmissionPolicyBinding');
  assert.equal(binding.metadata.name, mod.AGENT_CREDENTIAL_POLICY);
  assert.equal(binding.spec.policyName, mod.AGENT_CREDENTIAL_POLICY);
  assert.deepEqual(binding.spec.validationActions, ['Deny']);

  const matchExpr = policy.spec.matchConditions[0].expression;
  const allowExpr = policy.spec.validations[0].expression;

  // Matched targets: agent-credential in dev-agents or any dev-u-* namespace.
  for (const [namespace, name, expectedMatch] of [
    ['dev-agents', 'agent-credential', true],
    ['dev-u-u-abc12', 'agent-credential', true],
    ['dev-u-local-u-1', 'agent-credential', true],
    ['dev-agents', 'rancher-demo', false],
    ['dev-u-u-abc12', 'claude-login', false],
    ['dev-system', 'agent-credential', false],
    ['default', 'agent-credential', false],
  ]) {
    assert.equal(evalCel(matchExpr, { namespace, name }), expectedMatch, `${ namespace }/${ name }`);
  }

  // DELETECOLLECTION requests from Kubernetes' namespace controller omit request.name; must evaluate to false without throwing.
  assert.equal(evalCel(matchExpr, { namespace: 'dev-u-u-abc12' }), false, 'DELETECOLLECTION without request.name');
  assert.equal(evalCel(matchExpr, { name: 'agent-credential' }), false, 'request without request.namespace');

  // Allowed writers: only dev-api's service account.
  assert.equal(evalCel(allowExpr, { userInfo: { username: 'system:serviceaccount:dev-system:dev-api' } }), true);
  for (const other of ['u-admin2', 'system:admin', 'system:serviceaccount:dev-agents:agent', 'system:serviceaccount:dev-system:ui-aggregator-api', '']) {
    assert.equal(evalCel(allowExpr, { userInfo: { username: other } }), false, `refuses ${ JSON.stringify(other) }`);
  }
});

test('ensureAgentCredentialPolicy skips cleanly on live channel or when admissionregistration.k8s.io/v1 is unavailable', async() => {
  const liveCalls = [];
  const liveMod = await loadPodModule({ channel: 'live', devFetch: async(u) => { liveCalls.push(u); } });

  assert.equal(await liveMod.ensureAgentCredentialPolicy(), 'skipped');
  assert.deepEqual(liveCalls, []);

  // Older cluster: discovery returns 404 or lacks validatingadmissionpolicies.
  for (const disc of [Object.assign(new Error('not found'), { status: 404 }), { resources: [{ name: 'mutatingwebhookconfigurations' }] }]) {
    const calls = [];
    const mod = await loadPodModule({
      devFetch: async(url, opts = {}) => {
        calls.push(`${ opts.method || 'GET' } ${ url }`);
        if (disc instanceof Error) {
          throw disc;
        }

        return disc;
      },
    });

    assert.equal(await mod.ensureAgentCredentialPolicy(), 'unavailable');
    assert.deepEqual(calls, ['GET /k8s/clusters/local/apis/admissionregistration.k8s.io/v1']);
  }
});

test('ensureAgentCredentialPolicy creates policy and binding when absent, and is idempotent when present', async() => {
  const existing = new Set();
  const calls = [];
  const mod = await loadPodModule({
    devFetch: async(url, opts = {}) => {
      const method = opts.method || 'GET';

      calls.push(`${ method } ${ url }`);
      if (url === '/k8s/clusters/local/apis/admissionregistration.k8s.io/v1') {
        return { resources: [{ name: 'validatingadmissionpolicies' }, { name: 'validatingadmissionpolicybindings' }] };
      }
      if (method === 'GET') {
        if (existing.has(url)) {
          return { metadata: { name: mod.AGENT_CREDENTIAL_POLICY } };
        }
        throw Object.assign(new Error('not found'), { status: 404 });
      }
      if (method === 'POST') {
        existing.add(`${ url }/${ JSON.parse(opts.body).metadata.name }`);

        return {};
      }
      throw new Error(`unexpected ${ method } ${ url }`);
    },
  });

  assert.equal(await mod.ensureAgentCredentialPolicy(), 'created');
  assert.ok(calls.includes('POST /k8s/clusters/local/apis/admissionregistration.k8s.io/v1/validatingadmissionpolicies'));
  assert.ok(calls.includes('POST /k8s/clusters/local/apis/admissionregistration.k8s.io/v1/validatingadmissionpolicybindings'));

  calls.length = 0;
  assert.equal(await mod.ensureAgentCredentialPolicy(), 'present');
  assert.ok(!calls.some((c) => c.startsWith('POST ')));

  // Wired into ensureAgent() in agent.ts.
  assert.match(code(read('agent.ts')), /ensureAgentCredentialPolicy\(\)/);
});

test('P3.13 grep: no shipped page or aggregator code reads dev-system/claude-credentials or dev-agents/agent-credential', () => {
  const shippedFiles = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['node_modules', 'tests', 'dist', 'dev-api', 'seed'].includes(entry.name)) {
        continue;
      }
      const full = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        walk(full);
      } else if (/\.(ts|js|mjs|vue)$/.test(entry.name) && !entry.name.endsWith('.generated.ts')) {
        shippedFiles.push(path.relative(PKG, full));
      }
    }
  };

  walk(PKG);
  assert.ok(shippedFiles.includes('credential.ts') && shippedFiles.length > 50);

  const hits = [];

  for (const file of shippedFiles) {
    const src = code(read(file));

    if (/dev-system\/claude-credentials|dev-agents\/agent-credential/.test(src)) {
      hits.push(file);
    }
    if (file === 'credential.ts' && /\/v1\/secret\/\$\{\s*AGENT_NS\s*\}/.test(src)) {
      hits.push(`${ file } (AGENT_NS secretPath)`);
    }
  }
  assert.deepEqual(hits, [], `shipped code still references old credential/login paths: ${ hits.join(', ') }`);
});
