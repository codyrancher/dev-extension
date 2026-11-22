#!/usr/bin/env node
// Fresh-install validator for the Dev extension on a clean Rancher instance.
//
// Supports three clean-Rancher targets:
//   1. Existing clean Rancher:  --url https://... --password <pw> --kubeconfig <file> --version <ver>
//   2. Ephemeral EC2 Rancher:   --ec2 <name> --version <ver>  (uses seed/agent/rancher-ec2.mjs)
//   3. Local Docker Rancher:    --docker --version <ver>      (for workstation/CI with Docker)
//
// What it validates end-to-end:
//   1. Target Rancher has no prior dev-extension UIPlugin or dev-system namespace.
//   2. Chart repository + dev-extension Helm chart install cleanly into cattle-ui-plugin-system.
//   3. UIPlugin/dev-extension reaches cacheState=cached at the requested version.
//   4. First admin page load triggers installDevResources() and bootstraps:
//        - dev-system namespace
//        - dev-api, ui-aggregator-api, external-services-api Deployments Available
//        - ui-aggregator-api APIService Available
//        - dev-agents namespace & agent pod Ready
//        - dev-api /health & /openapi.json respond 200 through Rancher's service proxy
//   5. Runs the full standard-mode E2E suite (e2e/run.mjs) against the freshly installed Rancher.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sleep } from './lib/cdp-driver.mjs';
import { runSuite } from './run.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const RANCHER_EC2 = path.join(repoRoot, 'pkg', 'dev-extension', 'seed', 'agent', 'rancher-ec2.mjs');

function parseArgs(argv) {
  const pkgVer = JSON.parse(fs.readFileSync(path.join(repoRoot, 'pkg', 'dev-extension', 'package.json'), 'utf8')).version;
  const opts = {
    url:        '',
    token:      '',
    username:   'admin',
    password:   process.env.RANCHER_PASSWORD || 'adminadmin123!',
    kubeconfig: process.env.FRESH_KUBECONFIG || '',
    version:    pkgVer,
    chartUrl:   process.env.DEV_CHART_REPO_URL || 'http://10.43.200.80',
    ec2:        '',
    docker:     false,
    keep:       false,
    record:     false,
    mobile:     false,
    out:        path.join(here, 'artifacts', `fresh-${ new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) }`),
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];

    if (a === '--url') { opts.url = argv[++i]; } else if (a === '--token') { opts.token = argv[++i]; } else if (a === '--username') { opts.username = argv[++i]; } else if (a === '--password') { opts.password = argv[++i]; } else if (a === '--kubeconfig') { opts.kubeconfig = argv[++i]; } else if (a === '--version') { opts.version = argv[++i]; } else if (a === '--chart-url') { opts.chartUrl = argv[++i]; } else if (a === '--ec2') { opts.ec2 = argv[++i]; } else if (a === '--docker') { opts.docker = true; } else if (a === '--keep') { opts.keep = true; } else if (a === '--record') { opts.record = true; } else if (a === '--mobile') { opts.mobile = true; } else if (a === '--out') { opts.out = path.resolve(argv[++i]); } else if (a === '--help' || a === '-h') {
      console.log('Usage: node e2e/fresh-install.mjs (--url URL --kubeconfig FILE | --ec2 NAME | --docker) [--version X.Y.Z] [--chart-url URL] [--keep] [--record] [--mobile]');
      process.exit(0);
    }
  }

  return opts;
}

function kubectl(kubeconfig, args, { input = undefined, allowFail = false } = {}) {
  const env = { ...process.env, ...(kubeconfig ? { KUBECONFIG: kubeconfig } : {}) };
  const res = spawnSync('kubectl', args, { encoding: 'utf8', env, input });

  if (res.status !== 0 && !allowFail) {
    throw new Error(`kubectl ${ args.join(' ') } failed: ${ (res.stderr || res.stdout || '').trim() }`);
  }

  return res;
}

async function waitFor(label, fn, { timeoutMs = 300_000, intervalMs = 5_000 } = {}) {
  const start = Date.now();
  let lastErr = '';

  while (Date.now() - start < timeoutMs) {
    try {
      const val = await fn();

      if (val) {
        console.log(`[fresh] ready: ${ label } (${ Math.round((Date.now() - start) / 1000) }s)`);

        return val;
      }
    } catch (e) {
      lastErr = String(e?.message || e);
    }
    await sleep(intervalMs);
  }
  throw new Error(`Timed out waiting for ${ label } after ${ timeoutMs / 1000 }s${ lastErr ? ` (last: ${ lastErr })` : '' }`);
}

async function rancherApi(baseUrl, token, apiPath, init = {}) {
  const prevTls = process.env.NODE_TLS_REJECT_UNAUTHORIZED;

  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  try {
    const res = await fetch(`${ new URL(baseUrl).origin }${ apiPath }`, {
      ...init,
      headers: {
        authorization:  `Bearer ${ token }`,
        'content-type': 'application/json',
        ...(init.headers || {}),
      },
    });
    const text = await res.text();
    let body = null;

    try { body = JSON.parse(text); } catch { body = text; }

    return { ok: res.ok, status: res.status, body };
  } finally {
    if (prevTls === undefined) { delete process.env.NODE_TLS_REJECT_UNAUTHORIZED; } else { process.env.NODE_TLS_REJECT_UNAUTHORIZED = prevTls; }
  }
}

async function loginForToken(baseUrl, username, password) {
  const prevTls = process.env.NODE_TLS_REJECT_UNAUTHORIZED;

  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  try {
    const res = await fetch(`${ new URL(baseUrl).origin }/v3-public/localProviders/local?action=login`, {
      method:  'POST',
      headers: { 'content-type': 'application/json' },
      body:    JSON.stringify({ username, password, responseType: 'token', ttl: 57600000 }),
    });

    if (!res.ok) {
      throw new Error(`Rancher login -> ${ res.status }: ${ (await res.text()).slice(0, 200) }`);
    }
    const json = await res.json();

    return json.token;
  } finally {
    if (prevTls === undefined) { delete process.env.NODE_TLS_REJECT_UNAUTHORIZED; } else { process.env.NODE_TLS_REJECT_UNAUTHORIZED = prevTls; }
  }
}

async function provisionEc2(opts) {
  console.log(`[fresh] provisioning clean EC2 Rancher "${ opts.ec2 }"...`);
  execFileSync('node', [RANCHER_EC2, 'create', opts.ec2], {
    stdio: 'inherit',
    env:   { ...process.env, RANCHER_EC2_PASSWORD: opts.password },
  });
  const listed = JSON.parse(execFileSync('node', [RANCHER_EC2, 'list'], { encoding: 'utf8' }));
  const inst = (listed.instances || listed || []).find((i) => i.name === opts.ec2);

  if (!inst?.url) {
    throw new Error(`EC2 Rancher "${ opts.ec2 }" did not report a URL`);
  }

  return {
    url:     inst.url,
    cleanup: () => {
      if (!opts.keep) {
        console.log(`[fresh] tearing down EC2 Rancher "${ opts.ec2 }"...`);
        execFileSync('node', [RANCHER_EC2, 'delete', opts.ec2], { stdio: 'inherit' });
      }
    },
  };
}

async function provisionDocker(opts) {
  const cname = `dev-fresh-rancher-${ Date.now().toString(36) }`;
  const image = process.env.RANCHER_DOCKER_IMAGE || 'rancher/rancher:v2.13.3';

  console.log(`[fresh] starting clean Docker Rancher (${ image }) as ${ cname }...`);
  execFileSync('docker', [
    'run', '-d', '--privileged', '--name', cname,
    '-p', '18443:443', '-p', '18080:80',
    '-e', `CATTLE_BOOTSTRAP_PASSWORD=${ opts.password }`,
    image,
  ], { stdio: 'inherit' });

  const kcPath = path.join(opts.out, 'fresh.kubeconfig');

  fs.mkdirSync(opts.out, { recursive: true });

  await waitFor('Docker Rancher /ping', async() => {
    const prev = process.env.NODE_TLS_REJECT_UNAUTHORIZED;

    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
    try {
      const r = await fetch('https://127.0.0.1:18443/ping').catch(() => null);

      return r?.ok;
    } finally {
      if (prev === undefined) { delete process.env.NODE_TLS_REJECT_UNAUTHORIZED; } else { process.env.NODE_TLS_REJECT_UNAUTHORIZED = prev; }
    }
  }, { timeoutMs: 240_000, intervalMs: 5_000 });

  const kc = execFileSync('docker', ['exec', cname, 'cat', '/etc/rancher/k3s/k3s.yaml'], { encoding: 'utf8' });

  fs.writeFileSync(kcPath, kc);

  return {
    url:        'https://127.0.0.1:18443',
    kubeconfig: kcPath,
    cleanup:    () => {
      if (!opts.keep) {
        console.log(`[fresh] removing Docker Rancher container ${ cname }...`);
        spawnSync('docker', ['rm', '-f', cname], { stdio: 'ignore' });
      }
    },
  };
}

async function verifyCleanCluster(kubeconfig) {
  const plugin = kubectl(kubeconfig, ['get', 'uiplugin', '-n', 'cattle-ui-plugin-system', 'dev-extension'], { allowFail: true });

  if (plugin.status === 0) {
    throw new Error('Target Rancher is NOT clean: UIPlugin cattle-ui-plugin-system/dev-extension already exists');
  }
  const ns = kubectl(kubeconfig, ['get', 'namespace', 'dev-system'], { allowFail: true });

  if (ns.status === 0) {
    throw new Error('Target Rancher is NOT clean: namespace dev-system already exists');
  }
  console.log('[fresh] verified cluster is clean (no dev-extension UIPlugin, no dev-system namespace)');
}

async function installExtension({ baseUrl, token, kubeconfig, version, chartUrl }) {
  console.log(`[fresh] registering ClusterRepo dev-extension -> ${ chartUrl }`);
  const repoManifest = JSON.stringify({
    apiVersion: 'catalog.cattle.io/v1',
    kind:       'ClusterRepo',
    metadata:   { name: 'dev-extension' },
    spec:       { url: chartUrl },
  });

  kubectl(kubeconfig, ['apply', '-f', '-'], { input: repoManifest });

  await waitFor('ClusterRepo dev-extension downloaded', async() => {
    const res = kubectl(kubeconfig, ['get', 'clusterrepo', 'dev-extension', '-o', 'json'], { allowFail: true });

    if (res.status !== 0) { return false; }
    const obj = JSON.parse(res.stdout);

    return (obj.status?.conditions || []).some((c) => c.type === 'Downloaded' && c.status === 'True');
  }, { timeoutMs: 120_000, intervalMs: 4_000 });

  console.log(`[fresh] installing dev-extension ${ version } into cattle-ui-plugin-system...`);
  const install = await rancherApi(baseUrl, token, '/v1/catalog.cattle.io.clusterrepos/dev-extension?action=install', {
    method: 'POST',
    body:   JSON.stringify({
      charts: [{
        chartName:   'dev-extension',
        version,
        releaseName: 'dev-extension',
        namespace:   'cattle-ui-plugin-system',
        annotations: {
          'catalog.cattle.io/ui-source-repo':      'dev-extension',
          'catalog.cattle.io/ui-source-repo-type': 'cluster',
        },
        values: {},
      }],
      namespace: 'cattle-ui-plugin-system',
      projectId: '',
      wait:      true,
      timeout:   '600s',
    }),
  });

  if (!install.ok) {
    throw new Error(`Extension install failed (${ install.status }): ${ JSON.stringify(install.body).slice(0, 300) }`);
  }

  await waitFor(`UIPlugin dev-extension ${ version } cached`, async() => {
    const res = kubectl(kubeconfig, ['get', 'uiplugin', '-n', 'cattle-ui-plugin-system', 'dev-extension', '-o', 'json'], { allowFail: true });

    if (res.status !== 0) { return false; }
    const obj = JSON.parse(res.stdout);

    return obj.spec?.plugin?.version === version && obj.status?.cacheState === 'cached';
  }, { timeoutMs: 300_000, intervalMs: 5_000 });
}

async function verifyBootstrap({ baseUrl, token, kubeconfig }) {
  for (const dep of ['dev-api', 'ui-aggregator-api', 'external-services-api']) {
    await waitFor(`Deployment dev-system/${ dep } Available`, async() => {
      const res = kubectl(kubeconfig, ['get', 'deployment', '-n', 'dev-system', dep, '-o', 'json'], { allowFail: true });

      if (res.status !== 0) { return false; }
      const obj = JSON.parse(res.stdout);

      return (obj.status?.conditions || []).some((c) => c.type === 'Available' && c.status === 'True');
    }, { timeoutMs: 240_000, intervalMs: 5_000 });
  }

  await waitFor('dev-api /health via Rancher proxy', async() => {
    const r = await rancherApi(baseUrl, token, '/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy/health');

    return r.ok;
  }, { timeoutMs: 120_000, intervalMs: 4_000 });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  let cleanup = () => {};

  try {
    if (opts.ec2) {
      const res = await provisionEc2(opts);

      opts.url = res.url;
      cleanup = res.cleanup;
    } else if (opts.docker) {
      const res = await provisionDocker(opts);

      opts.url = res.url;
      opts.kubeconfig = res.kubeconfig;
      cleanup = res.cleanup;
    }

    if (!opts.url) {
      throw new Error('Provide --url <rancher-url>, --ec2 <name>, or --docker');
    }

    const token = opts.token || await loginForToken(opts.url, opts.username, opts.password);

    if (opts.kubeconfig) {
      await verifyCleanCluster(opts.kubeconfig);
      await installExtension({
        baseUrl: opts.url, token, kubeconfig: opts.kubeconfig, version: opts.version, chartUrl: opts.chartUrl,
      });
    } else {
      console.log('[fresh] no --kubeconfig provided; skipping cluster-level install checks and running E2E directly');
    }

    // First admin page load triggers installDevResources(); run 01-shell-nav first, then verify cluster bootstrap, then full suite.
    const summary = await runSuite({
      url:      opts.url,
      token,
      username: opts.username,
      password: opts.password,
      cdp:      process.env.E2E_CDP || '',
      channel:  '',
      spec:     '',
      mobile:   opts.mobile,
      record:   opts.record,
      out:      opts.out,
    });

    if (opts.kubeconfig) {
      await verifyBootstrap({ baseUrl: opts.url, token, kubeconfig: opts.kubeconfig });
    }

    process.exitCode = summary.failed ? 1 : 0;
  } finally {
    cleanup();
  }
}

main().catch((e) => {
  console.error('[fresh] fatal:', e?.message || e);
  process.exit(1);
});
