// /seed/rancher-ec2.mjs's RANCHER_EC2_LIMIT (2026-12-03): a test Rancher on a slow link, for a validation run that has
// to see what Rancher v2.16 does over one (its go-git clone of a catalog has two minutes for the whole of it). Checked
// here: the user-data without it is byte for byte what it was before the option existed, and with it the image is
// pulled first, the primary interface is held to the rate both ways before Rancher starts, and nothing but a tc rate
// reaches the script.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import { userData, rancherEc2Limit } from '../seed/agent/rancher-ec2.mjs';

const IMAGE = 'rancher/rancher:v2.16.0';
const PRIME = { host: 'registry.rancher.com', user: 'u', password: 'p' };
const script = (...args) => Buffer.from(userData(...args), 'base64').toString('utf8');
const sha = (b64) => crypto.createHash('sha256').update(b64).digest('hex');

test('without RANCHER_EC2_LIMIT the user-data is exactly what it was before the option', () => {
  // The digests of the user-data the script wrote before RANCHER_EC2_LIMIT, for these inputs.
  assert.equal(sha(userData(IMAGE, 'pw-123')), 'a07ea4b5735ea673b6ea1c66d1c24a3f39085bc29bee72bad530c383d9b6c1b8');
  assert.equal(sha(userData(`registry.rancher.com/${ IMAGE }`, 'pw-123', PRIME)), '11314cf28f7b4edd63d6d3648271be364bc8eab54853dd266c20ff32592f472f');
  assert.equal(userData(IMAGE, 'pw-123', '', ''), userData(IMAGE, 'pw-123'));
  assert.doesNotMatch(script(IMAGE, 'pw-123'), /\btc |docker pull|ifb/);
});

test('with a limit, the image is pulled at full speed, then a token bucket holds the primary interface both ways before Rancher starts', () => {
  const text = script(`registry.rancher.com/${ IMAGE }`, 'pw-123', PRIME, '8mbit');
  const at = (needle) => {
    const i = text.indexOf(needle);

    assert.ok(i >= 0, needle);

    return i;
  };

  // In order: the registry login, the pull, the limit, then Rancher.
  assert.ok(at('docker login registry.rancher.com') < at(`docker pull registry.rancher.com/${ IMAGE }\n`));
  assert.ok(at('docker pull') < at('tc qdisc replace dev "$IF" root tbf rate 8mbit'));
  assert.ok(at('/var/log/rancher-limit') < at('docker run -d --name rancher'));
  // The primary interface is the default route's, shaped out and, through ifb0, in; a policer where there is no ifb.
  assert.match(text, /\nIF=\$\(ip -o route show default \| awk '\{ print \$5; exit \}'\)\n/);
  assert.match(text, /\ntc qdisc add dev "\$IF" handle ffff: ingress\n/);
  assert.match(text, /\n {2}tc qdisc replace dev ifb0 root tbf rate 8mbit burst 64kb latency 400ms\n/);
  assert.match(text, /\n {2}tc filter add dev "\$IF" parent ffff: protocol all u32 match u32 0 0 action mirred egress redirect dev ifb0\n/);
  assert.match(text, /\nelse\n {2}tc filter add dev "\$IF" parent ffff: protocol all u32 match u32 0 0 police rate 8mbit burst 64kb drop flowid :1\n/);
  // set -e stops the script at a tc that fails, so Rancher never runs on a link that was meant to be slow and is not.
  assert.match(text, /^#!\/bin\/bash\nset -eux\n/);
  // Everything before the pull is the user-data without a limit.
  const plain = script(`registry.rancher.com/${ IMAGE }`, 'pw-123', PRIME);

  assert.equal(text.slice(0, at('docker pull')), plain.slice(0, plain.indexOf('docker run -d')));
  assert.equal(text.slice(at('docker run -d')), plain.slice(plain.indexOf('docker run -d')));
});

test('RANCHER_EC2_LIMIT is a tc rate in kbit or mbit and nothing else, since it is written into a shell script', () => {
  assert.equal(rancherEc2Limit(), '');
  assert.equal(rancherEc2Limit(''), '');
  assert.equal(rancherEc2Limit('8mbit'), '8mbit');
  assert.equal(rancherEc2Limit(' 512KBIT '), '512kbit');
  for (const bad of ['8', '8mb', '0mbit', '8 mbit', '8mbit; reboot', '$(id)mbit', '1.5mbit', '10gbit', '1234567kbit']) {
    assert.throws(() => rancherEc2Limit(bad), /RANCHER_EC2_LIMIT is a rate such as 8mbit or 512kbit/, bad);
  }
});
