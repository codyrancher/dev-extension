// Antigravity's folder in the home, made by agents-api before agy ever ran there (V106): agents-api runs as root in the pod
// and agy as the panes' user, which keeps its own files in it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const api = fs.readFileSync(new URL('../seed/agent/state-api.mjs', import.meta.url), 'utf8');
const cut = (name) => {
  const at = api.indexOf(`\nfunction ${ name }(`);

  assert.ok(at > 0, name);

  return api.slice(at, api.indexOf('\n}\n', at) + 2);
};

/** ensureAgyTrust as `uid`, over a home of the test's: whose each file and folder is in the end. */
function trusted(home, uid) {
  const owners = {};
  const own = (file, user) => {
    owners[path.relative(home, file).replace(/\.\d+\.\w+\.tmp$/, '')] = user;
  };
  const as = {
    ...fs, chownSync: own, lchownSync: own,
  };

  new Function('fs', 'process', 'crypto', 'PANE_UID', `${ ['ensureAgyTrust', 'writeOwned', 'chatDir'].map(cut).join('') }\nreturn ensureAgyTrust;`)( // eslint-disable-line no-new-func
    as, { getuid: () => uid, pid: 1 }, { randomBytes: () => Buffer.from('abcd') }, 1000,
  )('/workspace/conversations', home);

  return owners;
}

test('the first Antigravity chat in a home makes its folder the panes\' user\'s, and one root made before is handed back', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-home-'));
  const cli = '.gemini/antigravity-cli';

  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  assert.deepEqual(trusted(home, 0), {
    '.gemini': 1000, [cli]: 1000, [`${ cli }/settings.json`]: 1000, [`${ cli }/onboarding.json`]: 1000,
  });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, cli, 'settings.json'), 'utf8')).trustedWorkspaces, ['/workspace/conversations']);
  // Everything is there, so nothing is written, as in a home 0.3.1074 left with folders of root's.
  assert.deepEqual(trusted(home, 0), { '.gemini': 1000, [cli]: 1000 });
  assert.deepEqual(trusted(home, 1000), {}, 'not root: made as this process\'s own, with nothing to hand over');
});
