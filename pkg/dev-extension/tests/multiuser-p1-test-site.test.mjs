// Multi-user phase 1, P1.0 (designs/multi-user/phase1-plan.md): the per-step size records every other step writes
// into, and the test chart site that puts a build on a test Rancher without publishing it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { MU_P1, MU_P1_STEPS } from './multiuser-p1-share.mjs';
import { MU_P2 } from './multiuser-p2-share.mjs';
import { MU_P3 } from './multiuser-p3-share.mjs';
import { MU_P4 } from './multiuser-p4-share.mjs';
import { MU_P5 } from './multiuser-p5-share.mjs';
import { MU_P6 } from './multiuser-p6-share.mjs';
import { LH_P2 } from './live-hooks-p2-share.mjs';
import { LH_P3 } from './live-hooks-p3-share.mjs';
import { LH_P4 } from './live-hooks-p4-share.mjs';
import { LH_P5 } from './live-hooks-p5-share.mjs';
import { AFTER_P5B_SCATTERED, AFTER_P5B_AGGREGATOR, AFTER_P5B_EXT_SCATTERED } from './after-p5b-share.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SERVICES = ['devApi', 'aggregator', 'extApi'];
const SCRIPT = path.join(here, '..', '..', '..', 'scripts', 'test-site.sh');
const YAML = path.join(here, '..', '..', '..', 'scripts', 'test-site.yaml');

test('every step of phase 1 has its own size record, and each holds three whole byte counts', () => {
  const files = fs.readdirSync(path.join(here, 'mu-p1-sizes')).filter((f) => f.endsWith('.mjs')).sort();
  const steps = Object.keys(MU_P1_STEPS).map((s) => `p1-${ s.slice(3) }.mjs`).sort();

  assert.deepEqual(files, steps, 'a file in mu-p1-sizes/ that the sum does not read, or a step with no file');
  for (const [step, sizes] of Object.entries(MU_P1_STEPS)) {
    assert.deepEqual(Object.keys(sizes).sort(), [...SERVICES].sort(), `${ step } records devApi, aggregator and extApi`);
    for (const k of SERVICES) {
      assert.ok(Number.isInteger(sizes[k]), `${ step }'s ${ k } is a whole number of bytes`);
    }
  }
});

test('the sums are what the steps add up to, and the after-Phase-5b shares carry them', () => {
  for (const k of SERVICES) {
    assert.equal(MU_P1[k], Object.values(MU_P1_STEPS).reduce((n, s) => n + s[k], 0));
  }
  // 71,900 since main's workspace start (2026-12-09) moved the base it adds phase 1 to. Phase 2's sums come after
  // phase 1's (multiuser-p2-share.test.mjs holds them), and phase 3's after those (multiuser-p3-share.mjs).
  assert.equal(AFTER_P5B_SCATTERED, 71_900 + MU_P1.devApi + MU_P2.devApi + MU_P3.devApi + MU_P4.devApi + MU_P5.devApi + MU_P6.devApi + LH_P2.devApi + LH_P3.devApi + LH_P4.devApi + LH_P5.devApi);
  assert.equal(AFTER_P5B_AGGREGATOR, 548 + MU_P1.aggregator + MU_P2.aggregator + MU_P3.aggregator + MU_P4.aggregator + MU_P5.aggregator + MU_P6.aggregator + LH_P2.aggregator + LH_P3.aggregator + LH_P4.aggregator + LH_P5.aggregator);
  assert.equal(AFTER_P5B_EXT_SCATTERED, 2_750 + MU_P1.extApi + MU_P2.extApi + MU_P3.extApi + MU_P4.extApi + MU_P5.extApi + MU_P6.extApi + LH_P2.extApi + LH_P3.extApi + LH_P4.extApi + LH_P5.extApi);
});

test('P1.0 itself changes no shipped bundle', () => {
  assert.deepEqual({ ...MU_P1_STEPS['P1.0'] }, { devApi: 0, aggregator: 0, extApi: 0 });
});

// A kubectl that answers the reads test-site.sh makes from two clusters, the test one (asked with --kubeconfig) and the
// one the shell is in (asked without), and writes every call it gets to a log, so a refusal can be shown to have
// changed nothing.
const FAKE_KUBECTL = `#!/bin/sh
echo "$*" >> "$FAKE_LOG"
case "$*" in
  *--kubeconfig*server-url*) printf %s "$FAKE_TARGET_URL" ;;
  *server-url*) [ -n "$FAKE_HERE_URL" ] || exit 1; printf %s "$FAKE_HERE_URL" ;;
  *--kubeconfig*kube-system*) printf %s target-uid ;;
  *kube-system*) printf %s "$FAKE_HERE_UID" ;;
  *"svc kubernetes"*) printf %s 10.43.0.1 ;;
  *"get svc -A"*) printf %s "$FAKE_SITE_HOLDER" ;;
  *apply*|*rollout*) ;;
  *) echo "fake kubectl: unexpected $*" >&2; exit 9 ;;
esac
`;

function run(args, env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'test-site-'));
  const bin = path.join(dir, 'bin');
  const log = path.join(dir, 'kubectl.log');
  const kubeconfig = path.join(dir, 'kubeconfig');

  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'kubectl'), FAKE_KUBECTL, { mode: 0o755 });
  fs.writeFileSync(kubeconfig, 'apiVersion: v1\n');
  fs.writeFileSync(log, '');
  const out = spawnSync('bash', [SCRIPT, ...args.map((a) => (a === '$K' ? kubeconfig : a))], {
    encoding: 'utf8',
    env:      {
      PATH: `${ bin }:${ process.env.PATH }`, HOME: dir, FAKE_LOG: log, FAKE_HERE_UID: 'here-uid', FAKE_SITE_HOLDER: '', ...env,
    },
  });
  const calls = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);

  fs.rmSync(dir, { recursive: true, force: true });

  return { status: out.status, err: out.stderr, calls };
}

const TEST = 'https://test.example.com';
const OWN = 'https://own.example.com';
const writes = (calls) => calls.filter((c) => /\b(apply|exec|patch|create|delete|rollout)\b/.test(c));

test('test-site.sh refuses an https chart site, and a test Rancher that is not https, before it reads any cluster', () => {
  const https = run(['$K', TEST, 'setup'], { REPO_URL: 'https://site.example.com', RANCHER_URL: OWN, FAKE_TARGET_URL: TEST });

  assert.equal(https.status, 1);
  assert.match(https.err, /refused: REPO_URL https:\/\/site\.example\.com is an https site/);
  assert.deepEqual(https.calls, []);

  const plain = run(['$K', 'http://test.example.com', 'setup'], { RANCHER_URL: OWN, FAKE_TARGET_URL: 'http://test.example.com' });

  assert.equal(plain.status, 1);
  assert.match(plain.err, /refused: the test Rancher's address must be https:\/\//);
  assert.deepEqual(plain.calls, []);
});

test("test-site.sh refuses the owner's Rancher, by RANCHER_URL, by this cluster's server-url and by cluster, and writes nothing", () => {
  const byEnv = run(['$K', OWN, 'setup'], { RANCHER_URL: `${ OWN }/`, FAKE_TARGET_URL: 'https://OWN.example.com' });

  assert.equal(byEnv.status, 1);
  assert.match(byEnv.err, /is the owner's own Rancher/);
  assert.deepEqual(writes(byEnv.calls), []);

  // No RANCHER_URL and no ~/.rancher/env: the server-url of the cluster this shell is in is the owner's.
  const byCluster = run(['$K', OWN, 'setup'], { FAKE_HERE_URL: OWN, FAKE_TARGET_URL: OWN });

  assert.equal(byCluster.status, 1);
  assert.match(byCluster.err, /is the owner's own Rancher/);
  assert.deepEqual(writes(byCluster.calls), []);

  const sameCluster = run(['$K', TEST, 'setup'], { RANCHER_URL: OWN, FAKE_TARGET_URL: TEST, FAKE_HERE_UID: 'target-uid' });

  assert.equal(sameCluster.status, 1);
  assert.match(sameCluster.err, /reaches the cluster this shell is in/);
  assert.deepEqual(writes(sameCluster.calls), []);

  const unknown = run(['$K', TEST, 'setup'], { FAKE_TARGET_URL: TEST });

  assert.equal(unknown.status, 1);
  assert.match(unknown.err, /cannot tell which Rancher is the owner's/);
  assert.deepEqual(writes(unknown.calls), []);
});

test("test-site.sh refuses a kubeconfig whose Rancher is not the address given, and a site address that is taken", () => {
  const other = run(['$K', TEST, 'setup'], { RANCHER_URL: OWN, FAKE_TARGET_URL: 'https://elsewhere.example.com' });

  assert.equal(other.status, 1);
  assert.match(other.err, /says its server-url is https:\/\/elsewhere\.example\.com, not https:\/\/test\.example\.com/);
  assert.deepEqual(writes(other.calls), []);

  const taken = run(['$K', TEST, 'setup'], { RANCHER_URL: OWN, FAKE_TARGET_URL: TEST, FAKE_SITE_HOLDER: 'kube-system/other ' });

  assert.equal(taken.status, 1);
  assert.match(taken.err, /10\.43\.200\.81 is already kube-system\/other/);
  assert.deepEqual(writes(taken.calls), []);
});

test('test-site.sh applies the site to a test Rancher that passes every check', () => {
  const ok = run(['$K', TEST, 'setup'], { RANCHER_URL: OWN, FAKE_TARGET_URL: `${ TEST }/`, FAKE_SITE_HOLDER: 'wb-test-site/test-site ' });

  assert.equal(ok.status, 0, ok.err);
  assert.ok(ok.calls.some((c) => /--kubeconfig \S+ apply -f \S+scripts\/test-site\.yaml$/.test(c)), ok.calls.join('\n'));
  assert.ok(writes(ok.calls).every((c) => c.includes('--kubeconfig')), 'every write goes to the test Rancher');
});

test('test-site.sh never runs publish-local.sh or install-local.sh, and the site is http on its fixed address', () => {
  const code = fs.readFileSync(SCRIPT, 'utf8').split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');

  assert.doesNotMatch(code, /publish-local|install-local/);
  assert.match(code, /release-site\.sh/);
  const yaml = fs.readFileSync(YAML, 'utf8').split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');

  assert.match(yaml, /clusterIP: 10\.43\.200\.81\n/);
  assert.match(yaml, /url: http:\/\/10\.43\.200\.81\n/);
  assert.doesNotMatch(yaml, /https:\/\//);
});
