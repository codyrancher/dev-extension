// Multi-user phase 4 Wave 0 + Wave 1 (Builder D):
// - P4.3: vpn-pod.mjs DEV_VPN_ALLOW iptables chain on tun+ and POST /allow-ips (F22.1-F22.3)
// - P4.5: seed/agent/rancher-ec2.mjs creatorId credential filter and dev.rancher.io/owner tag (F24, F35.1-F35.2)
// - P4.6: seed/agent/session-claude.md /defaults/layout cluster-default guide (F40.4-F40.5)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  VPN_ALLOW_CHAIN, vpnValidIp, vpnAllowRules, vpnControllerSource, vpnStartScript,
} from '../vpn-pod.mjs';
import {
  OWNER_TAG, buildCreateTags, recordTarget, filterPropagatedCredentials, propagatedCredentials, savedAwsNetwork,
} from '../seed/agent/rancher-ec2.mjs';
import { renderSessionTemplate, sessionTemplateValues } from '../seed/agent/session-render.mjs';

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const freePort = () => 22000 + Math.floor(Math.random() * 18000);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ── P4.3: vpn-pod.mjs DEV_VPN_ALLOW & POST /allow-ips ─────────────────────────────────────────

test('P4.3: vpnValidIp accepts strict IPv4 only and vpnAllowRules builds fail-closed DEV_VPN_ALLOW', () => {
  assert.equal(VPN_ALLOW_CHAIN, 'DEV_VPN_ALLOW');
  assert.equal(vpnValidIp('10.42.0.5'), true);
  assert.equal(vpnValidIp('192.168.1.255'), true);
  assert.equal(vpnValidIp('10.42.0.256'), false);
  assert.equal(vpnValidIp('10.42.0.5/24'), false);
  assert.equal(vpnValidIp('10.42.0.5; rm -rf /'), false);
  assert.equal(vpnValidIp(''), false);

  const empty = vpnAllowRules([]);

  assert.match(empty, /^\*filter$/m);
  assert.match(empty, /^:DEV_VPN_ALLOW - \[0:0\]$/m);
  assert.match(empty, /^-F DEV_VPN_ALLOW$/m);
  assert.doesNotMatch(empty, /-j ACCEPT/);
  assert.match(empty, /^-A DEV_VPN_ALLOW -j DROP$/m);
  assert.match(empty, /^COMMIT$/m);

  const rules = vpnAllowRules(['10.42.0.5', '10.42.0.20', '10.42.0.20', 'bad-ip', '999.0.0.1']);

  assert.deepEqual(
    rules.match(/^-A DEV_VPN_ALLOW .*$/gm),
    [
      '-A DEV_VPN_ALLOW -s 10.42.0.20/32 -j ACCEPT',
      '-A DEV_VPN_ALLOW -s 10.42.0.5/32 -j ACCEPT',
      '-A DEV_VPN_ALLOW -j DROP',
    ],
  );
  assert.match(vpnStartScript(), /apk add --no-cache openvpn iptables\b/);
});

test('P4.3: vpn controller installs DEV_VPN_ALLOW fail-closed on startup and updates via POST /allow-ips', async() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vpn-allow-'));
  const control = freePort();
  const restoreLog = path.join(dir, 'restore.log');
  const iptablesLog = path.join(dir, 'iptables.log');
  const hooksFile = path.join(dir, 'hooks.txt');

  // Fake iptables-restore records every ruleset fed to stdin.
  fs.writeFileSync(path.join(dir, 'iptables-restore'), `#!/usr/bin/env node
const fs = require('node:fs');
const input = fs.readFileSync(0, 'utf8');
fs.appendFileSync(${ JSON.stringify(restoreLog) }, '---\\n' + input);
`, { mode: 0o755 });

  // Fake iptables tracks -I FORWARD rules so -C succeeds once installed.
  fs.writeFileSync(path.join(dir, 'iptables'), `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${ JSON.stringify(iptablesLog) }, args.join(' ') + '\\n');
const hooks = fs.existsSync(${ JSON.stringify(hooksFile) }) ? fs.readFileSync(${ JSON.stringify(hooksFile) }, 'utf8').split('\\n').filter(Boolean) : [];
if (args[0] === '-C') {
  const rule = args.slice(2).join(' ');
  process.exit(hooks.includes(rule) ? 0 : 1);
}
if (args[0] === '-I') {
  const rule = args.slice(3).join(' ');
  hooks.push(rule);
  fs.writeFileSync(${ JSON.stringify(hooksFile) }, hooks.join('\\n') + '\\n');
}
`, { mode: 0o755 });

  const ctlFile = path.join(dir, 'controller.mjs');

  fs.writeFileSync(ctlFile, vpnControllerSource());
  execFileSync(process.execPath, ['--check', ctlFile]);

  const proc = spawn(process.execPath, [ctlFile], {
    env: {
      ...process.env,
      VPN_TOKEN:            'FAKE-vpn-tok',
      VPN_RUN_DIR:          path.join(dir, 'run'),
      VPN_CONTROL_PORT:     String(control),
      VPN_IPTABLES:         path.join(dir, 'iptables'),
      VPN_IPTABLES_RESTORE: path.join(dir, 'iptables-restore'),
    },
    stdio: 'ignore',
  });

  try {
    for (let i = 0; i < 50; i++) {
      if (await fetch(`http://127.0.0.1:${ control }/healthz`).then((r) => r.ok, () => false)) {
        break;
      }
      await wait(100);
    }
    const call = (method, p, body, token = 'FAKE-vpn-tok') => fetch(`http://127.0.0.1:${ control }${ p }`, {
      method,
      headers: { authorization: `Bearer ${ token }`, 'content-type': 'application/json' },
      body:    body !== undefined ? JSON.stringify(body) : undefined,
    }).then(async(r) => ({ status: r.status, body: await r.json() }));

    // Startup installed fail-closed DEV_VPN_ALLOW and FORWARD hooks before any login.
    const startupRestore = fs.readFileSync(restoreLog, 'utf8');

    assert.match(startupRestore, /-A DEV_VPN_ALLOW -j DROP/);
    assert.doesNotMatch(startupRestore, /-j ACCEPT/);
    const startupHooks = fs.readFileSync(hooksFile, 'utf8');

    assert.match(startupHooks, /-i tun\+ -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT/);
    assert.match(startupHooks, /-o tun\+ -j DEV_VPN_ALLOW/);

    // Auth and input validation.
    assert.equal((await call('POST', '/allow-ips', { ips: ['10.42.0.5'] }, 'wrong')).status, 401);
    assert.equal((await call('POST', '/allow-ips', { ips: '10.42.0.5' })).status, 400);

    // Push admin pod IPs; non-admin IPs are absent and invalid entries are dropped.
    const pushed = await call('POST', '/allow-ips', { ips: ['10.42.0.10', '10.42.0.5', '10.42.0.10', 'invalid'] });

    assert.equal(pushed.status, 200);
    assert.equal(pushed.body.ok, true);
    assert.equal(pushed.body.applied, true);
    assert.deepEqual(pushed.body.ips, ['10.42.0.10', '10.42.0.5']);
    assert.equal(pushed.body.count, 2);

    const status = await call('GET', '/status');

    assert.equal(status.status, 200);
    assert.equal(status.body.allow.count, 2);
    assert.equal(status.body.allow.applied, true);

    const restores = fs.readFileSync(restoreLog, 'utf8').split('---\n').filter(Boolean);

    assert.equal(restores.length, 2);
    assert.match(restores[1], /-A DEV_VPN_ALLOW -s 10\.42\.0\.5\/32 -j ACCEPT/);
    assert.match(restores[1], /-A DEV_VPN_ALLOW -s 10\.42\.0\.10\/32 -j ACCEPT/);
    assert.doesNotMatch(restores[1], /10\.42\.0\.99/);
    assert.match(restores[1], /-A DEV_VPN_ALLOW -j DROP/);

    // Empty push reverts to fail-closed.
    const cleared = await call('POST', '/allow-ips', { ips: [] });

    assert.equal(cleared.status, 200);
    assert.equal(cleared.body.count, 0);
    const finalRestores = fs.readFileSync(restoreLog, 'utf8').split('---\n').filter(Boolean);

    assert.doesNotMatch(finalRestores[2], /-j ACCEPT/);
    assert.match(finalRestores[2], /-A DEV_VPN_ALLOW -j DROP/);
  } finally {
    proc.kill('SIGTERM');
  }
});

// ── P4.5: seed/agent/rancher-ec2.mjs owner & creatorId ────────────────────────────────────────

test('P4.5: buildCreateTags stamps dev.rancher.io/owner and recordTarget isolates non-adopted records', () => {
  assert.equal(OWNER_TAG, 'dev.rancher.io/owner');
  const tagged = buildCreateTags('demo-box', 'local---u-aaaaa');

  assert.equal(tagged['TagSpecification.1.Tag.1.Key'], 'Name');
  assert.equal(tagged['TagSpecification.1.Tag.1.Value'], 'demo-box');
  assert.equal(tagged['TagSpecification.1.Tag.2.Key'], 'dev.rancher.io/rancher');
  assert.equal(tagged['TagSpecification.1.Tag.2.Value'], 'demo-box');
  assert.equal(tagged['TagSpecification.1.Tag.3.Key'], 'dev.rancher.io/owner');
  assert.equal(tagged['TagSpecification.1.Tag.3.Value'], 'local---u-aaaaa');

  const untagged = buildCreateTags('demo-box', '');

  assert.equal(untagged['TagSpecification.1.Tag.3.Key'], undefined);

  assert.deepEqual(recordTarget({ userId: 'u-bbbbb', adopted: false }), { namespace: 'dev-u-u-bbbbb', configMap: 'rancher-ec2' });
  assert.deepEqual(recordTarget({ userId: 'u-aaaaa', adopted: true }), { namespace: 'dev-system', configMap: 'dev-rancher-ec2' });
  assert.deepEqual(recordTarget({ userId: '../bad', adopted: false }), { namespace: 'dev-system', configMap: 'dev-rancher-ec2' });
  assert.deepEqual(recordTarget(null), { namespace: 'dev-system', configMap: 'dev-rancher-ec2' });
});

test('P4.5: filterPropagatedCredentials / propagatedCredentials filter strictly by creatorId and fail closed', () => {
  const items = [
    {
      metadata: {
        name:        'cc-a-prop',
        annotations: {
          'dev.rancher.io/propagate-to-instances': 'true',
          'field.cattle.io/creatorId':             'u-aaaaa',
          'field.cattle.io/name':                  'A AWS',
        },
      },
      data: { 'amazonec2credentialConfig-accessKey': 'RkFLRS1B' },
    },
    {
      metadata: {
        name:        'cc-b-prop',
        annotations: {
          'dev.rancher.io/propagate-to-instances': 'true',
          'field.cattle.io/creatorId':             'u-bbbbb',
          'field.cattle.io/name':                  'B AWS',
        },
      },
      data: { 'amazonec2credentialConfig-accessKey': 'RkFLRS1C' },
    },
    {
      metadata: {
        name:        'cc-a-noprop',
        annotations: {
          'field.cattle.io/creatorId': 'u-aaaaa',
          'field.cattle.io/name':      'A Private',
        },
      },
      data: { 'amazonec2credentialConfig-accessKey': 'RkFLRS1BMg==' },
    },
    {
      metadata: {
        name:        'cc-no-creator',
        annotations: {
          'dev.rancher.io/propagate-to-instances': 'true',
          'field.cattle.io/name':                  'Orphan',
        },
      },
      data: {},
    },
  ];

  const forA = filterPropagatedCredentials(items, 'u-aaaaa');

  assert.deepEqual(forA.map((c) => c.name), ['cc-a-prop']);
  assert.equal(forA[0].annotations['field.cattle.io/name'], 'A AWS');
  assert.equal(forA[0].annotations['dev.rancher.io/propagate-to-instances'], undefined);

  const forB = propagatedCredentials({ creatorId: 'u-bbbbb', items });

  assert.deepEqual(forB.map((c) => c.name), ['cc-b-prop']);

  // Empty creatorId fails closed: never leaks any user's credentials.
  assert.deepEqual(filterPropagatedCredentials(items, ''), []);
  assert.deepEqual(propagatedCredentials({ creatorId: '', items }), []);
  assert.deepEqual(propagatedCredentials({ creatorId: '' }), []);
});

test('P4.5: savedAwsNetwork returns {} when unset without falling back to another store', () => {
  const prev = process.env.CLAUDE_HARNESS_API;

  process.env.CLAUDE_HARNESS_API = 'http://127.0.0.1:1';
  try {
    assert.deepEqual(savedAwsNetwork(), {});
  } finally {
    if (prev === undefined) {
      delete process.env.CLAUDE_HARNESS_API;
    } else {
      process.env.CLAUDE_HARNESS_API = prev;
    }
  }
});

// ── P4.6: seed/agent/session-claude.md /defaults/layout ───────────────────────────────────────

test('P4.6: session-claude.md uses dev-api /defaults/layout and forbids kubectl writes or can-i for dev-my-work', () => {
  const guide = renderSessionTemplate(fs.readFileSync(path.join(PKG, 'seed/agent/session-claude.md'), 'utf8'), sessionTemplateValues());
  const start = guide.indexOf('## Changing My Work');
  const end = guide.indexOf('\n## ', start + 3);
  const section = guide.slice(start, end);

  assert.ok(section.includes('curl -s "$API/defaults/layout"'));
  assert.ok(section.includes('curl -s -X PUT "$API/defaults/layout" --data-binary @/tmp/layout.yaml'));
  assert.ok(section.includes('curl -s -X DELETE "$API/defaults/layout"'));
  assert.ok(section.includes('workbench-defaults-editor'));
  assert.match(
    section.replace(/\s+/g, ' '),
    /On a `403` answer, write nothing else and answer only "You cannot change My Work's layout on this Rancher: it is shared, and only someone who can edit Workbench's settings can change it\."/,
  );

  // Per-person layout commands remain intact and jq-free.
  assert.ok(section.includes('curl -s -X PUT "$API/prefs/$(curl -s $API/me/owner)/layout" --data-binary @/tmp/layout.yaml'));
  assert.ok(section.includes('curl -s -X DELETE "$API/prefs/$(curl -s $API/me/owner)/layout"'));
  assert.doesNotMatch(section, /\| *jq\b|<owner>/);

  // F40.4: no kubectl write or can-i for dev-my-work anywhere in the guide.
  assert.doesNotMatch(guide, /kubectl\s+auth\s+can-i[^\n]*dev-my-work/);
  assert.doesNotMatch(guide, /kubectl[^\n]*(create|apply|delete|patch|replace)[^\n]*dev-my-work/);
});
