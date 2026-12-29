// dev-api's own look at the admission policies (dev-api/policy-check.mjs, V94, V84): against the policies the installer
// writes, read by tests/admission-cel.mjs, behind an apiserver that answers in the words `chats` did (k3s v1.36.2, Rancher v2.15.1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  policyCheckFor, policyCheckRefused, policyCheckTries, POLICY_CHECK_EVERY_MS, POLICY_CHECK_NAMESPACE, POLICY_CHECK_POLICIES,
} from '../dev-api/policy-check.mjs';
import { WORKSPACE_NAME } from '../dev-api/workspace-setup.mjs';
import { systemHealthOf } from '../dev-api/system-health.mjs';
import { inboxItems } from '../inbox-items.mjs';
import { WORKBENCH_NAMESPACES_POLICY, WORKBENCH_PROJECT_OWNER, WORKBENCH_ROLES_POLICY, uiAggregatorAdmissionPolicies } from '../ui-aggregator-install.mjs';
import { admissionAsked, workbenchNamespacesPolicy, workbenchRolesPolicy } from './admission-cel.mjs';

const DEV_API = { username: 'system:serviceaccount:dev-system:dev-api', groups: ['system:serviceaccounts', 'system:authenticated'] };
const PROJECTS = [{ name: 'p-alex', owner: 'u-alex' }, { name: 'p-bo', owner: 'u-bo' }];
const failure = (status, message) => Object.assign(new Error(`${ status } from /x: ${ message }`), { status });

/** An apiserver with the installer's policies: `policies` and `projects` can be changed, `broken` answers a try with an error of its own. */
function rig() {
  const at = { now: 0 };
  const world = {
    policies: uiAggregatorAdmissionPolicies().map(({ body }, i) => ({ ...structuredClone(body), metadata: { ...body.metadata, uid: `uid-${ i }`, generation: 1 } })),
    projects: PROJECTS.map((p) => ({ ...p })),
    asked:    [],
    said:     [],
    broken:   () => null,
  };
  const named = (kind, name) => world.policies.find((o) => o.kind === kind && o.metadata.name === name);

  function admit(name, asked) {
    const policy = named('ValidatingAdmissionPolicy', name);

    if (!policy || !named('ValidatingAdmissionPolicyBinding', name)) {
      return;
    }
    let answer;

    try {
      answer = admissionAsked(policy, asked);
    } catch (e) {
      answer = { allowed: false, message: `expression '…' resulted in error: ${ e.message }` };
    }
    if (!answer.allowed) {
      throw failure(422, `namespaces "x" is forbidden: ValidatingAdmissionPolicy '${ name }' with binding '${ name }' denied request: ${ answer.message }`);
    }
  }
  async function k8s(path, init) {
    if (!init) {
      const [, kind] = /\/(validatingadmissionpolicies|validatingadmissionpolicybindings|projects)\?labelSelector=/.exec(path);

      if (kind === 'projects') {
        return { items: world.projects.map((p) => ({ metadata: { name: p.name, uid: p.name, labels: { 'dev.rancher.io/user': p.owner } }, status: { backingNamespace: `local-${ p.name }` } })) };
      }

      return { items: world.policies.filter((o) => `${ o.kind.toLowerCase().replace(/y$/, 'ie') }s` === kind && o.metadata.labels.app === decodeURIComponent(path.split('=')[1]).split('=')[1]) };
    }
    world.asked.push(path);
    // Without it the try would be made for real.
    assert.match(path, /\?dryRun=All$/);
    assert.equal(init.method, 'POST');
    const object = JSON.parse(init.body);
    const broken = world.broken(object, path);

    if (broken) {
      throw broken;
    }
    const request = { operation: 'CREATE', userInfo: DEV_API };

    if (object.kind === 'Namespace') {
      admit(WORKBENCH_NAMESPACES_POLICY, { object, request, namespace: null });

      return object;
    }
    const project = world.projects.find((p) => `local-${ p.name }` === object.metadata.namespace);

    admit(WORKBENCH_ROLES_POLICY, {
      object, request: { ...request, namespace: object.metadata.namespace }, namespace: { metadata: { name: object.metadata.namespace, ...(project && !project.unmarked ? { labels: { [WORKBENCH_PROJECT_OWNER]: project.owner } } : {}) } },
    });
    // Rancher's own look comes after the policies.
    throw failure(400, 'admission webhook "rancher.cattle.io.projectroletemplatebindings.management.cattle.io" denied the request: specified user not found');
  }
  const check = policyCheckFor({ k8s, namespace: 'dev-system', log: (line) => world.said.push(line), now: () => at.now });

  return {
    world, at, check, named, k8s,
    /** Two looks a minute apart, and what stands then. */
    async twice() {
      await check.look();
      at.now += 60_000;
      await check.look();

      return check.report();
    },
  };
}

test('the policies as they are installed hold, and nothing of it is made', async() => {
  const { world, check, twice } = rig();

  assert.deepEqual(check.report(), { state: 'unknown', reason: 'not asked yet' });
  await check.look();
  assert.deepEqual(check.report(), { state: 'ready', reason: '' });
  assert.equal(world.asked.length, 6, 'two namespaces, one binding from elsewhere, one per project, and one Workbench role');
  assert.deepEqual([await twice(), world.said], [{ state: 'ready', reason: '' }, []]);
  assert.deepEqual(POLICY_CHECK_POLICIES, { namespaces: WORKBENCH_NAMESPACES_POLICY, roles: WORKBENCH_ROLES_POLICY });
});

test('each rule of each policy has a try that only it refuses', async() => {
  for (const name of [WORKBENCH_NAMESPACES_POLICY, WORKBENCH_ROLES_POLICY]) {
    const rules = rig().named('ValidatingAdmissionPolicy', name).spec.validations.length;

    assert.ok(rules >= 1);
    for (let i = 0; i < rules; i++) {
      const { named, twice } = rig();

      named('ValidatingAdmissionPolicy', name).spec.validations[i].expression = 'true';
      const { state, reason } = await twice();

      assert.equal(state, 'down', `${ name }, rule ${ i }`);
      assert.match(reason, new RegExp(`^${ name } does not refuse [^;]+$`), 'and no other is blamed');
    }
  }
  // A cluster that kept the namespaces policy from before this check: the apiserver did not take the new one (V84).
  const { named, twice } = rig();

  named('ValidatingAdmissionPolicy', WORKBENCH_NAMESPACES_POLICY).spec.validations[0].expression = '!variables.isWorkbenchNs || variables.isAllowedActor';
  assert.deepEqual(await twice(), { state: 'down', reason: `${ WORKBENCH_NAMESPACES_POLICY } does not refuse a namespace named like Workbench's` });
});

test('V94: a policy that does not know a project is said, with the project', async() => {
  const { world, twice } = rig();

  world.projects[1].unmarked = true;
  const reason = `${ WORKBENCH_ROLES_POLICY } does not refuse Rancher's own roles in project p-bo`;

  assert.deepEqual(await twice(), { state: 'down', reason });
  world.projects[0].unmarked = true;
  assert.equal((await twice()).reason, reason.replace('p-bo', 'p-alex, p-bo'));
});

test('a policy or a binding somebody deleted is said once, as not there', async() => {
  for (const [i, name] of [WORKBENCH_ROLES_POLICY, WORKBENCH_ROLES_POLICY, WORKBENCH_NAMESPACES_POLICY, WORKBENCH_NAMESPACES_POLICY].entries()) {
    const { world, twice } = rig();

    world.policies.splice(i, 1);
    assert.deepEqual(await twice(), { state: 'down', reason: `${ name } is not on the cluster` });
    assert.deepEqual(world.said, [`${ name } is not on the cluster`]);
    await twice();
    assert.equal(world.said.length, 1, 'said when it is found, not each minute');
  }
});

test('a policy that refuses what Workbench needs is said too', async() => {
  for (const [policy, name, needs] of [
    [workbenchNamespacesPolicy, WORKBENCH_NAMESPACES_POLICY, /refuses Workbench's own namespaces$/], [workbenchRolesPolicy, WORKBENCH_ROLES_POLICY, /refuses Workbench's roles in project p-alex$/],
  ]) {
    const { named, twice } = rig();

    // A field that is not there: under `failurePolicy: Fail` the apiserver refuses everybody.
    named('ValidatingAdmissionPolicy', name).spec.validations = [{ ...policy.spec.validations[0], expression: 'object.notThere == true' }];
    const { state, reason } = await twice();

    assert.equal(state, 'down');
    assert.match(reason, needs);
  }
});

test('what an answer says: refused by the policy, let through by it, or nothing', () => {
  const policy = WORKBENCH_ROLES_POLICY;
  const said = (status, message) => policyCheckRefused(failure(status, message), policy);

  assert.equal(said(422, `The projectroletemplatebindings "policy-check" is invalid: : ValidatingAdmissionPolicy '${ policy }' with binding '${ policy }' denied request: This is a Workbench project`), true);
  assert.equal(policyCheckRefused(null, policy), false);
  assert.equal(said(400, 'admission webhook "rancher.cattle.io.projectroletemplatebindings.management.cattle.io" denied the request: duplicate prtb not allowed'), false);
  assert.equal(said(400, 'admission webhook "check.example.io" does not support dry run'), false);
  assert.equal(said(409, 'namespaces "dev-policy-check" already exists'), false);
  for (const nothing of [
    said(422, 'ValidatingAdmissionPolicy \'theirs.example.io\' with binding \'theirs\' denied request: no'),
    said(403, 'projectroletemplatebindings.management.cattle.io is forbidden: User "system:serviceaccount:dev-system:dev-api" cannot create resource'),
    said(500, 'failed calling webhook "mutate.example.io": connection refused'),
    policyCheckRefused(new Error('The operation was aborted due to timeout'), policy),
  ]) {
    assert.equal(nothing, null);
  }
});

test('no evidence is no finding: what stood before stands, and it is asked again', async() => {
  const { world, at, check, twice } = rig();

  world.broken = () => failure(403, 'forbidden: User "x" cannot create resource');
  assert.deepEqual(await twice(), { state: 'unknown', reason: 'could not be asked: 403 from /x: forbidden: User "x" cannot create resource' });
  world.broken = () => null;
  at.now += 60_000;
  await check.look();
  assert.equal(check.report().state, 'ready', 'asked at the next look');

  // Found, then not answered: it still stands.
  world.projects[0].unmarked = true;
  world.projects.push({ name: 'p-cam', owner: 'u-cam' });
  const found = await twice();

  assert.equal(found.state, 'down');
  world.broken = () => failure(500, 'etcdserver: request timed out');
  assert.deepEqual(await twice(), found);
});

test('it asks again when a policy, a binding or a project changed, and every ten minutes; one bad look is no finding', async() => {
  const { world, at, check } = rig();
  const asks = async() => {
    const before = world.asked.length;

    at.now += 60_000;
    await check.look();

    return world.asked.length > before;
  };

  assert.equal(await asks(), true);
  assert.equal(await asks(), false);
  world.policies[0].metadata.generation++;
  assert.deepEqual([await asks(), await asks()], [true, false], 'a policy written again');
  world.policies[3].metadata.uid = 'uid-new';
  assert.deepEqual([await asks(), await asks()], [true, false], 'a binding made again');
  world.projects.push({ name: 'p-cam', owner: 'u-cam' });
  assert.deepEqual([await asks(), await asks()], [true, false], 'a project made since');
  at.now += POLICY_CHECK_EVERY_MS;
  assert.equal(await asks(), true);

  // An update writes the policies one after the other: seen once, it is asked about each minute and not said.
  const [gone] = world.policies.splice(0, 1);

  assert.equal(await asks(), true);
  assert.deepEqual([check.report().state, world.said], ['ready', []]);
  world.policies.unshift(gone);
  assert.deepEqual([await asks(), check.report().state], [true, 'ready']);
  world.policies.shift();
  await asks();
  await asks();
  assert.equal(check.report().state, 'down');
  world.policies.unshift(gone);
  await asks();
  assert.equal(check.report().state, 'ready', 'and it is over at the first look that finds it right');
});

test('a Kubernetes without such policies has none that hold; a failed read of them says nothing', async() => {
  const lists = async(status) => {
    const { k8s } = rig();
    const check = policyCheckFor({
      namespace: 'dev-system', log: () => {}, k8s: (path, init) => (/\/validatingadmission/.test(path) ? Promise.reject(failure(status, 'x')) : k8s(path, init)),
    });

    for (let i = 0; i < 2; i++) {
      await check.look().catch(() => null);
    }

    return check.report().state;
  };

  // The rig's tries are still refused by its policies, so what is missing is told by the lists alone.
  assert.equal(await lists(503), 'unknown');
  assert.equal(await lists(404), 'ready');
});

test('the name refused to everybody is one no workspace can have', () => {
  const [first] = policyCheckTries('dev-system', []);

  assert.equal(first.body.metadata.name, POLICY_CHECK_NAMESPACE);
  assert.ok(POLICY_CHECK_NAMESPACE.startsWith('dev-'));
  assert.ok(!WORKSPACE_NAME.test(POLICY_CHECK_NAMESPACE.slice('dev-'.length)));
  assert.equal(policyCheckTries('dev-system', []).length, 3, 'with nobody\'s project, what needs none');
});

test('dev-api asks after the projects are marked, and /system/health and the bell say what it found', () => {
  const server = fs.readFileSync(new URL('../dev-api/server.mjs', import.meta.url), 'utf8');

  assert.ok(/personProjectsMark\(\{ k8s \}\)\.catch\([^\n]+\n {4}\.then\(policyCheck\.look\)\.catch\(/.test(server), 'asked after the marks');
  assert.ok(/\n {4}policies: +policyCheck\.report\(\),\n/.test(server), 'handed to the health');

  const row = (policies) => systemHealthOf({ policies }).services.find((s) => s.id === 'policies');
  const down = { state: 'down', reason: `${ WORKBENCH_ROLES_POLICY } is not on the cluster` };

  assert.deepEqual(row(down), { id: 'policies', label: 'Access policies', ...down });
  assert.equal(row(undefined).state, 'unknown');
  assert.equal(systemHealthOf({ policies: down }).attention - systemHealthOf({ policies: { state: 'ready', reason: '' } }).attention, 1);

  const bell = (policies, install = {}) => inboxItems({ health: { services: [row(policies)] }, install: { phase: 'ready', checked: true, devApiReachable: true, admin: true, ...install } }).filter((i) => i.id.startsWith('service-'));
  // What `chats` answered to 0.3.1074's first rule for this (V84), as the page keeps it.
  const rule = "request.operation != 'CREATE' || !(variables.role in ['workbench-viewer', 'workbench-collaborator', 'workbench-owner']) || request.namespace in [variables.pid, variables.rawPid.replace(':', '-')]";
  const [, kept] = /\? null : why\.slice\(0, (\d+)\)/.exec(fs.readFileSync(new URL('../api-bootstrap.ts', import.meta.url), 'utf8'));
  const why = `ValidatingAdmissionPolicy.admissionregistration.k8s.io "${ WORKBENCH_ROLES_POLICY }" is invalid: spec.validations[1].expression: Invalid value: "${ rule }": compilation failed: ERROR: <input>:1:185: expected type 'dyn' but found 'string'`.slice(0, Number(kept));
  const problems = { [`admissionregistration.k8s.io.validatingadmissionpolicies/${ WORKBENCH_ROLES_POLICY }`]: why };

  assert.deepEqual(bell(down).map((i) => [i.id, i.group, i.details, i.action.id]), [['service-policies', 'blocking', down.reason, 'retry']]);
  for (const quiet of [{ state: 'ready', reason: '' }, { state: 'unknown', reason: 'not asked yet' }]) {
    assert.deepEqual(bell(quiet), []);
  }
  // The policy from before passes every try, and the page that wrote the new one was refused (V84).
  assert.deepEqual(bell({ state: 'ready', reason: '' }, { problems }).map((i) => i.details), [`${ WORKBENCH_ROLES_POLICY }: ${ why }`]);
  assert.match(why, /expected type 'dyn' but found 'string'$/, 'with what is wrong');
  // After Try again (Q68): dev-api's word is up to a minute old, and the apiserver's refusal of this very press is not.
  assert.match(bell(down)[0].retried, /^Tried again\. If it worked,/);
  assert.equal(bell(down, { problems })[0].retried, undefined);
  assert.deepEqual(bell(down, { admin: false, problems }), [], 'an administrator\'s to fix, and theirs to read');
  // Another object's refusal, and a read that failed, are none of it.
  assert.deepEqual(bell(undefined, { problems: { 'configmaps/x': 'is invalid', [`admissionregistration.k8s.io.validatingadmissionpolicies/${ WORKBENCH_ROLES_POLICY }`]: 'Failed to fetch' } }), []);
  assert.deepEqual(bell(down, { setupDoneAt: Date.now() }), [], 'not while the setup that writes them has just ended');
});
