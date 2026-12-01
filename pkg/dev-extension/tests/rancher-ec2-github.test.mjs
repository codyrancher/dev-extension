// /seed/rancher-ec2.mjs `configure` and GitHub login on Rancher 2.16 (fresh install test, 2026-12-01): 2.16.0 has no
// `github` AuthConfig until one is made, so `PUT /v3/githubConfigs/github` answered 404 and configure stopped before the
// cloud credentials. enableGithubLogin makes it the way 2.16's own UI does, only when it is missing. Checked here: the
// requests on each version's answers, in order and in shape. Checked by hand against fresh-1201 (2.16.0), changing
// nothing: the read answered 404 and the create below was accepted with `?dryRun=All`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { enableGithubLogin } from '../seed/agent/rancher-ec2.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const GH = { allowed: ['github_org://1', 'github_user://2'], clientId: 'client-id', clientSecret: 'client-secret' };
const PUT = {
  name: 'github', type: 'githubConfig', enabled: true, accessMode: 'restricted', allowedPrincipalIds: GH.allowed, clientId: 'client-id', clientSecret: 'client-secret', hostname: 'github.com', tls: true,
};
const CREATE = {
  apiVersion: 'management.cattle.io/v3', kind: 'AuthConfig', metadata: { name: 'github' }, type: 'githubConfig', enabled: false,
};

/** A Rancher that answers each `method path` from `answers` (a status), recording every request. */
function rancher(answers) {
  const sent = [];
  const call = async(p, method = 'GET', body = null) => {
    sent.push({ method, path: p, body });
    const status = answers[`${ method } ${ p }`] ?? 200;

    if (status >= 400) {
      throw Object.assign(new Error(`${ method } ${ p } -> ${ status }`), { status });
    }

    return {};
  };

  return { call, sent };
}

test('2.16: no github AuthConfig, so it is created disabled through the local cluster API, then configured through v3', async() => {
  const { call, sent } = rancher({ 'GET /v3/githubConfigs/github': 404 });

  assert.equal(await enableGithubLogin(call, GH), 'created');
  assert.deepEqual(sent, [
    { method: 'GET', path: '/v3/githubConfigs/github', body: null },
    { method: 'POST', path: '/k8s/clusters/local/apis/management.cattle.io/v3/authconfigs', body: CREATE },
    { method: 'PUT', path: '/v3/githubConfigs/github', body: PUT },
  ]);
});

test('2.15 and older: the AuthConfig is there, so the one PUT it always sent, and nothing created', async() => {
  const { call, sent } = rancher({});

  assert.equal(await enableGithubLogin(call, GH), 'updated');
  assert.deepEqual(sent.map((s) => `${ s.method } ${ s.path }`), ['GET /v3/githubConfigs/github', 'PUT /v3/githubConfigs/github']);
  assert.deepEqual(sent[1].body, PUT);
});

test('a create that finds it made meanwhile (409) goes on to the PUT; any other failure stops before it', async() => {
  const raced = rancher({ 'GET /v3/githubConfigs/github': 404, 'POST /k8s/clusters/local/apis/management.cattle.io/v3/authconfigs': 409 });

  assert.equal(await enableGithubLogin(raced.call, GH), 'created');
  assert.equal(raced.sent.at(-1).method, 'PUT');

  const refused = rancher({ 'GET /v3/githubConfigs/github': 404, 'POST /k8s/clusters/local/apis/management.cattle.io/v3/authconfigs': 403 });

  await assert.rejects(enableGithubLogin(refused.call, GH), { status: 403 });
  assert.ok(!refused.sent.some((s) => s.method === 'PUT'), 'no PUT after a refused create');

  const down = rancher({ 'GET /v3/githubConfigs/github': 503 });

  await assert.rejects(enableGithubLogin(down.call, GH), { status: 503 });
  assert.deepEqual(down.sent.map((s) => s.method), ['GET'], 'an unreadable config is neither created nor written');
});

test('configure reports a GitHub failure and still copies the cloud credentials, and the script only runs as a command', () => {
  const src = fs.readFileSync(path.join(PKG, 'seed', 'agent', 'rancher-ec2.mjs'), 'utf8');
  const configure = src.slice(src.indexOf('async function configure('), src.indexOf('function propagatedCredentials('));

  assert.match(configure, /try \{\n\s+const how = await enableGithubLogin\(\(path, method = 'GET', body = null\) => api\(url, token, path, method, body\), gh\);/);
  assert.match(configure, /done\.push\(`github login FAILED: /);
  assert.ok(configure.indexOf('github login FAILED') < configure.indexOf('propagatedCredentials()'), 'the credentials come after, whatever GitHub answered');
  assert.doesNotMatch(configure, /api\(url, token, '\/v3\/githubConfigs\/github', 'PUT'/, 'every GitHub write goes through enableGithubLogin');
  assert.match(src, /throw Object\.assign\(new Error\(`\$\{ method \} \$\{ path \} -> \$\{ r\.status \}: \$\{ text\.slice\(0, 200\) \}`\), \{ status: r\.status \}\);/);
  assert.match(src, /realpathSync\(process\.argv\[1\] \|\| ''\) === realpathSync\(fileURLToPath\(import\.meta\.url\)\)/, 'a ConfigMap path is a symlink; both sides are resolved');
});
