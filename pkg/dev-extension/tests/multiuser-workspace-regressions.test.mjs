// Multi-user workspace regression fixes:
// 1. Projected external-services-api ServiceAccount token in lteWorkspaceApp, seed/dev-proof, and workspace-credential.mjs,
//    plus X-Forwarded-Host on dev-proof's loopback proxy.
// 2. .env Rancher token validation guard, collaborator-readable 640 mode for tokenless .env/.kube/config,
//    and non-root-safe baseScript().
// 3. baseline-PSS-compliant startBuilder Job in workspace-tools.ts using PVCs and automountServiceAccountToken: false.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  appsFromSource, renderApp, podOf, RELEASED,
} from './multiuser-p1-templates.mjs';
import {
  baseScript, environmentScript, rootScript,
} from '../workspace-provision.mjs';
import { credentialHelperSource } from '../workspace-credential.mjs';
import { PROOF_HEADER } from '../workspace-proof.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const BROKER = path.join(PKG, 'seed', 'dev-proof');
const PYTHON = spawnSync('python3', ['--version'], { encoding: 'utf8' });
const SKIP_PYTHON = PYTHON.error || PYTHON.status !== 0 ? 'no python3 available' : false;
const APPS = appsFromSource();

async function listen(handler) {
  const srv = http.createServer(handler);

  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));

  return { url: `http://127.0.0.1:${ srv.address().port }`, close: () => new Promise((resolve) => srv.close(resolve)) };
}

test('lteWorkspaceApp keeps automountServiceAccountToken: false and mounts projected ext-api-token read-only', () => {
  for (const image of [RELEASED, '']) {
    const pod = podOf(renderApp(APPS.lteWorkspaceApp(image)));
    const main = pod.containers.find((c) => c.name === 'workspace');

    assert.equal(pod.automountServiceAccountToken, false);
    const vol = pod.volumes.find((v) => v.name === 'ext-api-token');

    assert.deepEqual(vol, {
      name:      'ext-api-token',
      projected: {
        sources: [{
          serviceAccountToken: {
            audience:          'external-services-api',
            expirationSeconds: 3600,
            path:              'token',
          },
        }],
      },
    });
    const mount = main.volumeMounts.find((m) => m.name === 'ext-api-token');

    assert.deepEqual(mount, {
      name:      'ext-api-token',
      mountPath: '/var/run/secrets/external-services-api',
      readOnly:  true,
    });
  }
});

test('dev-proof uses projected ext-api token without calling apiserver and sets X-Forwarded-Host on loopback proxy', { skip: SKIP_PYTHON }, async(t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-reg-proof-'));
  const extTokenFile = path.join(dir, 'ext-token');
  const projectedToken = 'projected-ext-api-token-value';
  const ticket = 't1.dGVzdC10aWNrZXQ.bm90LXNpZ25lZA';
  const session = 's1.dGVzdC1zZXNzaW9u.bm90LXNpZ25lZA';

  fs.writeFileSync(extTokenFile, `${ projectedToken }\n`);

  let apiserverCalls = 0;
  let extAuth = '';
  let seenForwardedHost = '';

  const apiserver = await listen((req, res) => {
    apiserverCalls++;
    res.writeHead(500);
    res.end('should not be called');
  });
  const service = await listen((req, res) => {
    req.resume();
    req.on('end', () => {
      extAuth = req.headers.authorization || '';
      if (req.url === '/credentials/proofs/redeem') {
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end(`${ session }\n`);

        return;
      }
      res.writeHead(404);
      res.end('{}');
    });
  });
  const devApi = await listen((req, res) => {
    req.resume();
    req.on('end', () => {
      assert.equal(req.headers[PROOF_HEADER], session);
      seenForwardedHost = String(req.headers['x-forwarded-host'] || '');
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('ok\n');
    });
  });

  t.after(async() => {
    await apiserver.close();
    await service.close();
    await devApi.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const out = await new Promise((resolve, reject) => {
    const child = spawn('python3', [BROKER, 'run', '--', '/bin/sh', '-c', 'echo "$DEV_PROOF_API"; curl -fsS -H "X-Forwarded-Host: evil.example" "$DEV_PROOF_API/browser/cdp/json/version"'], {
      env: {
        PATH:                process.env.PATH,
        DEV_TICKET:          ticket,
        DEV_PROOF_SERVICE:   service.url,
        DEV_PROOF_APISERVER: apiserver.url,
        DEV_PROOF_SA:        path.join(dir, 'missing-sa'),
        DEV_PROOF_EXT_TOKEN: extTokenFile,
        DEV_PROOF_DEV_API:   devApi.url,
      },
    });
    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (c) => {
      stdout += c;
    });
    child.stderr.on('data', (c) => {
      stderr += c;
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });

  assert.equal(out.code, 0, out.stderr);
  assert.equal(apiserverCalls, 0, 'projected token skips apiserver TokenRequest');
  assert.equal(extAuth, `Bearer ${ projectedToken }`);
  const proxyUrl = out.stdout.split('\n')[0].trim();

  assert.match(proxyUrl, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(seenForwardedHost, new URL(proxyUrl).host, 'X-Forwarded-Host matches 127.0.0.1:<proxy_port>');
});

test('workspace-credential.mjs uses projected ext-api token directly without calling apiserver TokenRequest', async(t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-reg-cred-'));
  const extTokenFile = path.join(dir, 'ext-token');
  const helperPath = path.join(dir, 'git-credential-dev');
  const projectedToken = 'projected-cred-token-value';

  fs.writeFileSync(extTokenFile, `${ projectedToken }\n`);

  let apiserverCalls = 0;
  let extAuth = '';

  const apiserver = await listen((req, res) => {
    apiserverCalls++;
    res.writeHead(500);
    res.end('should not be called');
  });
  const service = await listen((req, res) => {
    req.resume();
    req.on('end', () => {
      extAuth = req.headers.authorization || '';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"workspace":"lte-alice","owner":"alice"}\n');
    });
  });

  t.after(async() => {
    await apiserver.close();
    await service.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  fs.writeFileSync(helperPath, credentialHelperSource({
    service: service.url, apiserver: apiserver.url, sa: path.join(dir, 'missing-sa'),
  }), { mode: 0o755 });

  const out = await new Promise((resolve, reject) => {
    const child = spawn(helperPath, ['whoami'], {
      env: { PATH: process.env.PATH, DEV_PROOF_EXT_TOKEN: extTokenFile },
    });
    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (c) => {
      stdout += c;
    });
    child.stderr.on('data', (c) => {
      stderr += c;
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });

  assert.equal(out.code, 0, out.stderr);
  assert.equal(apiserverCalls, 0);
  assert.equal(extAuth, `Bearer ${ projectedToken }`);
  assert.match(out.stdout, /"workspace":"lte-alice"/);
});

test('environmentScript guards invalid rancher tokens and sets mode 640 only for tokenless workspaces', () => {
  const baseArgs = {
    workspace: 'lte-alice', github: '', login: '', browser: '', browserCdp: 'http://cdp', githubCdp: 'http://gh-cdp', devApi: 'http://dev-api',
  };
  const bad = environmentScript({ ...baseArgs, rancher: 'error: something broke\nINJECTED=1' });

  assert.match(bad, /^RANCHER_TOKEN=$/m, 'invalid rancher token is treated as empty');
  assert.doesNotMatch(bad, /INJECTED=1/);
  assert.match(bad, /chmod 600 \$WS\/\.env/);

  const tokenless = environmentScript({ ...baseArgs, helper: true, rancherHelper: true });

  assert.match(tokenless, /chmod 640 \$WS\/\.env/);
  assert.match(tokenless, /chmod 640 \$WS\/\.kube\/config/);
});

test('baseScript gates apt-get and chown on uid 0, sets HOME=$WS/.home for git config, and succeeds as non-root', (t) => {
  const script = baseScript();

  assert.match(script, /\[ "\$\(id -u\)" = 0 \] && \{ ! command -v ffmpeg/);
  assert.match(script, /HOME=\$WS\/\.home git config --global --add safe\.directory \$WS\/dashboard/);
  assert.match(script, /if \[ "\$\(id -u\)" = 0 \]; then chown -R node:node/);

  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-reg-base-'));

  t.after(() => fs.rmSync(ws, { recursive: true, force: true }));
  // An exec's own umask is 022.
  const out = execFileSync('bash', ['-c', `umask 022\n${ rootScript(ws, script) }`], { encoding: 'utf8', env: { PATH: process.env.PATH } });

  assert.match(out, /BASE-OK/);
  assert.ok(fs.existsSync(path.join(ws, '.home', '.gitconfig')));
  const theGroups = (name) => !!(fs.statSync(path.join(ws, name)).mode & 0o020);

  assert.deepEqual(['.claude', '.queue', 'artifacts', 'artifacts/a11y'].filter((name) => !theGroups(name)), [], 'a collaborator writes in all of them (V104)');
  assert.deepEqual(['.kube', '.home/.gitconfig', '.home/.config/gh'].filter(theGroups), [], 'and in none of the owner\'s own settings');
});

test('a pod that was up before its /seed gets tmux and kubectl once /seed is there, and one that has them installs nothing', async(t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-reg-tools-'));
  const bin = path.join(dir, 'bin');
  const asked = path.join(dir, 'asked');
  const stub = (name, body = 'exit 0') => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${ body }\n`, { mode: 0o755 });

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const made of [bin, path.join(dir, 'seed'), path.join(dir, 'ws')]) {
    fs.mkdirSync(made);
  }
  // Root in a pod with neither, and nothing of the machine this runs on: its own /seed holds the real installer.
  for (const name of ['mkdir', 'rm', 'git', 'setsid', 'env', 'seq', 'sh']) {
    fs.symlinkSync(execFileSync('sh', ['-c', `command -v ${ name }`], { encoding: 'utf8' }).trim(), path.join(bin, name));
  }
  stub('id', 'echo 0');
  stub('sleep', `exec ${ execFileSync('sh', ['-c', 'command -v sleep'], { encoding: 'utf8' }).trim() } 0.05`);
  ['chown', 'ffmpeg', 'lsof'].forEach((name) => stub(name));
  const script = rootScript(path.join(dir, 'ws'), baseScript().replaceAll('/seed/', `${ dir }/seed/`));
  const prepare = () => assert.match(execFileSync('/bin/bash', ['-c', script], { encoding: 'utf8', env: { PATH: bin } }), /BASE-OK/);
  const until = async(what) => {
    for (let i = 0; i < 100 && !what(); i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };

  prepare();
  const installer = path.join(dir, 'seed', 'terminal-tools.sh');

  fs.writeFileSync(`${ installer }.tmp`, `echo "$TOOLS_NO_CLAUDE $HOME_DIR" >> ${ asked }\n`);
  fs.renameSync(`${ installer }.tmp`, installer);
  await until(() => fs.existsSync(asked));
  assert.equal(fs.readFileSync(asked, 'utf8'), `1 ${ dir }/ws/.home\n`, 'the pod\'s own way of installing them, once');
  ['tmux', 'kubectl'].forEach((name) => stub(name));
  prepare();
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(fs.readFileSync(asked, 'utf8').split('\n').length, 2);
});

test('startBuilder Job in workspace-tools.ts uses PVCs via treeVolumes with zero hostPath and automountServiceAccountToken: false', () => {
  const src = fs.readFileSync(path.join(PKG, 'workspace-tools.ts'), 'utf8');
  const start = src.indexOf('async function startBuilder(');
  const body = src.slice(start, src.indexOf('\n}\n', start) + 2);

  assert.match(body, /treeVolumes\(workspace\)/);
  assert.match(body, /automountServiceAccountToken:\s*false/);
  assert.doesNotMatch(body, /hostPath/);
});
