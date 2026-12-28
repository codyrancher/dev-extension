// An administrator's page load compares each object of the aggregator's install with the one the cluster has, and writes
// it when they differ (api-bootstrap.ts, ensureVersioned). The apiserver answers a policy with fields nobody sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { uiAggregatorAdmissionPolicies, UI_AGG_OWNED } from '../ui-aggregator-install.mjs';

const policies = uiAggregatorAdmissionPolicies().filter((one) => one.owned === 'admissionPolicy').map((one) => one.body);

/** The policy as the apiserver keeps it. */
function live(body) {
  const kept = structuredClone(body);

  Object.assign(kept.spec.matchConstraints, { matchPolicy: 'Equivalent', namespaceSelector: {}, objectSelector: {} });
  kept.spec.matchConstraints.resourceRules.forEach((rule) => Object.assign(rule, { scope: '*' }));

  return kept;
}

test('a live admission policy reads as the one wanted, so a page load does not write it again', () => {
  assert.equal(policies.length, 2);
  for (const body of policies) {
    assert.deepEqual(UI_AGG_OWNED.admissionPolicy(live(body)), UI_AGG_OWNED.admissionPolicy(body), body.metadata.name);
  }
});

test('one somebody changed does not', () => {
  for (const body of policies) {
    for (const change of [
      (match) => match.resourceRules[0].operations.pop(), (match) => Object.assign(match.resourceRules[0], { scope: 'Cluster' }), (match) => Object.assign(match, { namespaceSelector: { matchLabels: { a: 'b' } } }),
    ]) {
      const other = live(body);

      change(other.spec.matchConstraints);
      assert.notDeepEqual(UI_AGG_OWNED.admissionPolicy(other), UI_AGG_OWNED.admissionPolicy(body));
    }
  }
});
