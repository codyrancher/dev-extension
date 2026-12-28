// When a page may say that Workbench's service is away (service-away.mjs), from the reads and pushes page-calls.ts notes.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

import { serviceAway, serviceHeard, serviceRead } from '../service-away.mjs';
import { countPageCall, notePageRead } from '../page-calls.ts';

const T0 = 1_000_000;
const S = 1000;

/** Two routes failing every five seconds from `from` until `to`, in seconds. */
function outage(from, to, status = 503) {
  for (let at = from; at <= to; at += 5) {
    serviceRead('GET /usage', status, T0 + (at * S));
    serviceRead('GET /my-work', status, T0 + (at * S));
  }
}

beforeEach(() => serviceHeard());

test('a release: nothing for ten seconds, then a restart, and after two minutes no longer called one', () => {
  outage(0, 5);
  assert.equal(serviceAway(T0 + (9 * S)), '');
  outage(10, 100);
  assert.equal(serviceAway(T0 + (100 * S)), 'restarting');
  outage(105, 120);
  assert.equal(serviceAway(T0 + (120 * S)), 'silent');
});

test('one answer, or one push, and it is back', () => {
  outage(0, 30);
  serviceRead('GET /me', 200, T0 + (31 * S));
  assert.equal(serviceAway(T0 + (31 * S)), '');
  outage(0, 30);
  countPageCall('push:/tours');
  assert.equal(serviceAway(T0 + (31 * S)), '');
});

test('one route failing on its own is that route\'s trouble, and so is a refusal or this browser\'s own network', () => {
  for (let at = 0; at <= 60; at += 5) {
    serviceRead('GET /my-work', 502, T0 + (at * S));
  }
  assert.equal(serviceAway(T0 + (60 * S)), '');
  for (const status of [0, 401, 404, 500]) {
    serviceHeard();
    outage(0, 60, status);
    assert.equal(serviceAway(T0 + (60 * S)), '', String(status));
  }
});

test('a tab that read nothing while hidden does not come back saying it has been away all that time', () => {
  outage(0, 10);
  assert.equal(serviceAway(T0 + (600 * S)), '', 'nothing asked since');
  outage(600, 605);
  assert.equal(serviceAway(T0 + (605 * S)), '', 'counted from the first failure since');
});

test('page-calls notes dev-api\'s own routes here, and not what the aggregator answers itself', () => {
  const now = Date.now();

  outageNow(now);
  notePageRead({
    resource: 'workspaces', path: 'ui-aggregator-api', status: 200, why: '', at: '',
  });
  assert.equal(serviceAway(now + (15 * S)), 'restarting');
  notePageRead({
    resource: 'GET /me', path: 'ui-aggregator-api', status: 200, why: '', at: '',
  });
  assert.equal(serviceAway(now + (15 * S)), '');

  function outageNow() {
    for (const resource of ['GET /usage', 'GET /tours']) {
      notePageRead({
        resource, path: 'dev-api', status: 503, why: '', at: '',
      });
    }
  }
});
