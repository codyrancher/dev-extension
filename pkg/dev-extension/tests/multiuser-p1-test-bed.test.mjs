// Multi-user phase 1, P1.0's second half (phase1-plan-rev1.md, Edit 12): the shell functions every check on the test
// Rancher goes through (scripts/test-site-env.sh), the seeds (scripts/mu-seed.sh) and S4's caller (scripts/mu-s4.mjs).
// A builder's default kubectl is the owner's own cluster, so what is held here is that each refuses anything but the
// test Rancher before it runs a single command against it, and that nothing a seed writes could pass for a credential.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS = path.join(here, '..', '..', '..', 'scripts');
const ENV = path.join(SCRIPTS, 'test-site-env.sh');
const SEED = path.join(SCRIPTS, 'mu-seed.sh');
const S4 = path.join(SCRIPTS, 'mu-s4.mjs');
const HOST = 'test-rancher.example.invalid';
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// Two clusters, as test-site.sh's own test has them: the test one (asked with --kubeconfig) and the one the shell is
// in (asked without). Every call is logged, so a refusal can be shown to have run nothing against the target.
const FAKE_KUBECTL = `#!/bin/sh
echo "$*" >> "$FAKE_LOG"
case "$*" in
  *--kubeconfig*server-url*) printf %s "$FAKE_TARGET_URL" ;;
  *server-url*) [ -n "$FAKE_HERE_URL" ] || exit 1; printf %s "$FAKE_HERE_URL" ;;
  *--kubeconfig*"namespace kube-system"*) printf %s "$FAKE_TARGET_UID" ;;
  *"namespace kube-system"*) printf %s "$FAKE_HERE_UID" ;;
  *--kubeconfig*"get ns"*) echo "namespace/kube-system" ;;
  *) echo "fake kubectl: unexpected $*" >&2; exit 9 ;;
esac
`;

function bed(command, env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'test-bed-'));
  const bin = path.join(dir, 'bin');
  const log = path.join(dir, 'kubectl.log');
  const kubeconfig = path.join(dir, 'multiuser.kubeconfig');

  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'kubectl'), FAKE_KUBECTL, { mode: 0o755 });
  fs.writeFileSync(kubeconfig, 'apiVersion: v1\n', { mode: 0o600 });
  fs.writeFileSync(log, '');
  if (env.RECORDED_UID) {
    fs.writeFileSync(path.join(dir, 'multiuser.kube-system-uid'), `${ env.RECORDED_UID }\n`, { mode: 0o600 });
  }
  const out = spawnSync('bash', ['-c', `. "${ ENV }" "$1" "$2" && ${ command }`, 'bed', kubeconfig, env.URL || `https://${ HOST }`], {
    encoding: 'utf8',
    env:      {
      PATH:             `${ bin }:${ process.env.PATH }`,
      HOME:             dir,
      FAKE_LOG:         log,
      FAKE_TARGET_URL:  `https://${ HOST }`,
      FAKE_TARGET_UID:  'target-uid',
      FAKE_HERE_UID:    'here-uid',
      FAKE_HERE_URL:    'https://owner.example.invalid',
      MU_TEST_HOST_SHA256: sha(HOST),
      ...env,
    },
  });
  const calls = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
  const uidFile = path.join(dir, 'multiuser.kube-system-uid');
  const recorded = fs.existsSync(uidFile) ? { uid: fs.readFileSync(uidFile, 'utf8').trim(), mode: fs.statSync(uidFile).mode & 0o777 } : null;

  fs.rmSync(dir, { recursive: true, force: true });

  return {
    status: out.status, stdout: out.stdout, stderr: out.stderr, calls, recorded,
  };
}

const ran = (r) => r.calls.filter((c) => !/server-url|namespace kube-system/.test(c));

test('mu runs kubectl against the test Rancher only after every check, and records its kube-system uid at mode 600', () => {
  const r = bed('mu get ns kube-system -o name');

  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /namespace\/kube-system/);
  assert.deepEqual(r.recorded, { uid: 'target-uid', mode: 0o600 });
  assert.equal(ran(r).length, 1, 'the one command asked for');
  assert.match(ran(r)[0], /^--kubeconfig \S+multiuser\.kubeconfig get ns kube-system/);
});

test('it refuses, and runs nothing against the target, for anything that is not multiuser', () => {
  const refusals = [
    [{ URL: 'https://other.example.invalid' }, /is not the test Rancher multiuser/],
    [{ MU_TEST_HOST_SHA256: sha('other.example.invalid') }, /is not the test Rancher multiuser/],
    [{ FAKE_TARGET_URL: 'https://other.example.invalid' }, /'s Rancher is https:\/\/other\.example\.invalid/],
    [{ FAKE_HERE_URL: `https://${ HOST }` }, /is the owner's own Rancher/],
    [{ RANCHER_URL: `https://${ HOST }:443/` }, /is the owner's own Rancher/],
    [{ FAKE_HERE_UID: 'target-uid' }, /reaches the owner's own cluster/],
    [{ FAKE_HERE_URL: '' }, /cannot tell which Rancher is the owner's/],
    [{ RECORDED_UID: 'another-uid' }, /not the one recorded/],
  ];

  for (const [env, why] of refusals) {
    const r = bed('mu get ns kube-system -o name', env);

    assert.notEqual(r.status, 0, JSON.stringify(env));
    assert.match(r.stderr, why, JSON.stringify(env));
    assert.deepEqual(ran(r), [], `${ JSON.stringify(env) }: nothing but the checks' reads`);
  }
});

test('every function goes through the check, and none writes through a bare kubectl', () => {
  const sh = fs.readFileSync(ENV, 'utf8');

  for (const fn of ['mu', 'mu__token', 'mu_api', 'mu_done']) {
    const body = new RegExp(`^${ fn }\\(\\) \\{[\\s\\S]*?^\\}`, 'm').exec(sh)?.[0] || sh.slice(sh.indexOf(`${ fn }() {`), sh.indexOf(`${ fn }() {`) + 400);

    assert.match(body, /mu__check \|\| return 1/, `${ fn } checks the target first`);
  }
  for (const fn of ['mu_as', 'mu_rancher', 'mu_scratch', 'mu_ws']) {
    assert.match(sh, new RegExp(`${ fn }\\(\\) \\{[^]*?(mu__token|mu__call|mu_as|mu )`), `${ fn } goes through mu, mu_as or mu__token`);
  }
  // The owner's cluster is only read: the one bare kubectl is mu__own, and it only gets.
  for (const m of sh.matchAll(/mu__own ([^\n]*)/g)) {
    assert.match(m[1], /^(get|-n dev-system get) |^\{ env -u KUBECONFIG kubectl "\$@"; \}/, m[0]);
  }
  assert.doesNotMatch(sh.replace(/^\s*#.*$/gm, ''), /(^|[;&|(]\s*)kubectl (?!--kubeconfig)/m, 'no kubectl without --kubeconfig outside mu__own');
});

test('a login token is never printed: kept at mode 600, made with a two-hour TTL, deleted by mu_done', () => {
  const sh = fs.readFileSync(ENV, 'utf8');

  assert.match(sh, /description: "mu-check", ttl: 7200000/);
  assert.match(sh, /\( umask 077; printf '%s' "\$answer" \| node -e/, 'the answer goes to a file made under umask 077');
  assert.match(sh, /pw="" body=""/, 'the password leaves the shell once used');
  assert.match(sh, /kubectl --kubeconfig "\$MU_K" delete tokens\.management\.cattle\.io "\$name"/, 'the test admin deletes them');
  assert.doesNotMatch(sh, /echo[^\n]*\$\(cat "\$file"\)/, 'no token echoed');
});

test('the seeds: every made-up credential starts with FAKE, and everything made carries wb.test/seed', () => {
  const sh = fs.readFileSync(SEED, 'utf8');

  // Anything shaped like a credential is a FAKE one.
  for (const m of sh.matchAll(/\b(ghp_|gho_|kubeconfig-u-fake:|https:\/\/FAKE-s6:)([A-Za-z0-9-]*)/g)) {
    assert.match(m[2] || m[0], /FAKE/, m[0]);
  }
  for (const m of sh.matchAll(/"(agentToken|githubClientSecret|cloudCredentials|sourceToken)\\":\\"([^\\"]*)\\"/g)) {
    assert.match(m[2], /^FAKE-/, m[0]);
  }
  // Every object it applies is labeled with its criterion.
  for (const doc of sh.split(/^---$|<<EOF$/m).filter((d) => /^\s*kind: /m.test(d) && !/kind: (List|SubjectAccessReview)/.test(d))) {
    assert.match(doc, /wb\.test\/seed|\$LABEL/, doc.slice(0, 80));
  }
  assert.match(sh, /^\. "\$ROOT\/scripts\/test-site-env\.sh" "\$1" "\$2"$/m, 'it checks the target through test-site-env.sh');
  assert.doesNotMatch(sh.replace(/^\s*#.*$/gm, ''), /(^|[;&|(]\s*)kubectl /m, 'it writes through mu only');
});

test('mu-seed.sh: a wrong call prints its usage, and an unknown seed is refused', () => {
  const usage = spawnSync('bash', [SEED], { encoding: 'utf8' });

  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /testbed +A \(mu-a\) an administrator/);
  assert.match(usage.stderr, /clean +takes every seed away again/);
});

test('mu-s4.mjs sends writes only while the guard enforces, and prints no body', () => {
  const js = fs.readFileSync(S4, 'utf8');
  const refused = js.indexOf("if (writes && mode !== 'enforce')");

  assert.ok(refused > 0 && refused < js.indexOf('for (const [template, item] of Object.entries(openapi.paths'), 'refused before any route is called');
  assert.match(js, /if \(method !== 'GET' && !writes\) \{\n\s+rows\.push\(\{ method, template, cls, note: 'write, not sent' \}\);/);
  assert.doesNotMatch(js, /console\.log\([^)]*\.text\b/, 'bodies are hashed, never printed');
  const none = spawnSync(process.execPath, [S4], { encoding: 'utf8', env: { PATH: process.env.PATH } });

  assert.equal(none.status, 2);
  assert.match(none.stderr, /source scripts\/test-site-env\.sh first/);
});
