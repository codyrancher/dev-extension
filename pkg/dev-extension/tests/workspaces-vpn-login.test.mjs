// The VPN's prompt: until somebody has logged in, the pod's note is only that nobody has, and it was shown as the last login.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { compile, mount, read, stub, Vue } from './sfc-mount-rig.mjs';

const names = ['Box', 'Row', 'Stack', 'UiBanner', 'UiButton', 'UiField', 'UiModal', 'UiSecretInput', 'UiText'];
const VpnLogin = compile('components/VpnLogin.vue', {
  ...Object.fromEntries(names.map((n) => [n, stub(n, { slots: ['footer'] })])),
  vpnLogin: async() => ({}), vpnDismiss: async() => ({}), promptForSecret: () => {}, stamp: (s) => s, CONNECTION_VPN_CODE: { why: 'Why.' },
});

test('"Last:" is drawn for a login that ended, never for a pod nobody has logged in to', () => {
  const never = /note: '(Nobody has logged in[^']*)'/.exec(read('vpn-pod.mjs'))[1];
  const said = (status) => {
    const at = mount(() => Vue.h(VpnLogin, { status: { asks: [], ...status } }));
    const text = at.host.textContent;

    at.unmount();

    return text;
  };

  assert.doesNotMatch(said({ phase: 'need-login', note: never }), /Last:/);
  assert.match(said({ phase: 'need-login', note: 'The login ended after 24 hours.' }), /Last: The login ended after 24 hours\./);
  assert.doesNotMatch(said({ phase: 'off', note: 'The login ended after 24 hours.' }), /Last:/);
  assert.match(said({ phase: 'need-login' }), /Log in/, 'the word its card uses');
});
