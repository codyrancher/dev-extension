// release-seed.mjs: a release does not go to the public site while the skills repository it names lays out a workspace
// shell that asks dev-api for no ticket. The public repository fell behind that way, and on every new installation git,
// gh and kubectl in a workspace were refused ("This command carries no proof").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { releaseSeedFiles, releaseSeedProblem } from '../release-seed.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = path.join(PKG, '..', '..');

/* eslint-disable no-template-curly-in-string */
const ASK = 'T=$(curl -fsS -m 5 -X POST "${CLAUDE_HARNESS_API:-http://dev-api.test}/workspaces/$NAME/proofs" 2>/dev/null | sed -n \'s/.*"ticket":"\\([A-Za-z0-9._-]*\\)".*/\\1/p\')';
const BROKER = '/bin/sh -c \'if [ -n "$DEV_TICKET" ]; then exec /seed/dev-proof run -- "$@"; fi; exec "$@"\' sh';
const WITH_TICKET = [ASK, `exec kubectl exec -i deploy/x -- /usr/bin/env DEV_TICKET="$T" ${ BROKER } /bin/bash -lc "$1"`];
/** What the public repository's shell did. */
const WITHOUT = ['exec kubectl exec -i deploy/x -- setpriv --reuid=1000 /usr/bin/env DIR="$DIR" /bin/bash -lc "$1"'];
/* eslint-enable no-template-curly-in-string */

/** A layout step that writes the two shells, with a directory of its own first on their PATH as the real one has. */
function layout({ dev = WITH_TICKET, e2e = WITH_TICKET, first = '/nowhere' } = {}) {
  const shell = (lines) => ['#!/bin/sh', `PATH=${ first }:$PATH`, 'export PATH', 'NAME=@NAME@', ...lines, ''].join('\n');

  return `import fs from 'node:fs';
const seed = JSON.parse(fs.readFileSync(process.env.DEV_SEED_FILE, 'utf8'));
const bin = process.env.DEV_ROOT + '/bin/';
if (!seed['skills/one/SKILL.md'] || process.env.SECRET_OF_THE_RELEASE) { process.exit(1); }
fs.mkdirSync(bin, { recursive: true });
for (const [name, text] of ${ JSON.stringify([['dev-shell', dev && shell(dev)], ['e2e-shell', e2e && shell(e2e)]]) }) {
  if (text) { fs.writeFileSync(bin + name, text.replace('@NAME@', process.env.DEV_PROJECT), { mode: 0o755 }); }
}
`;
}

const seed = (options) => ({ 'layout.mjs': layout(options), 'skills/one/SKILL.md': 'One.' });

/** A checkout of a skills repository, in `dir`. */
function checkout(dir, options) {
  for (const [file, text] of Object.entries({ 'seed/layout.mjs': layout(options), '.claude/skills/one/SKILL.md': 'One.', 'automations/x/script.sh': 'true' })) {
    const to = path.join(dir, 'rancher-dashboard', file);

    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, text);
  }
}

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-seed-test-'));

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  return dir;
}

test('a seed whose shells ask for a ticket and hand it to the broker passes; one that asks for none is named', () => {
  assert.equal(releaseSeedProblem(seed()), '');
  assert.match(releaseSeedProblem(seed({ dev: WITHOUT })), /^its bin\/dev-shell asks dev-api for no ticket/);
  assert.match(releaseSeedProblem(seed({ e2e: WITHOUT })), /^its bin\/e2e-shell asks dev-api for no ticket/, 'the e2e runner\'s shell as well');
});

test('asking is not enough: the ticket has to reach the broker, from the route dev-api serves', () => {
  const kept = [ASK, WITHOUT[0]];
  const elsewhere = [ASK.replace('/proofs', '/tickets'), WITH_TICKET[1]];
  const noBroker = [ASK, WITH_TICKET[1].replace('/seed/dev-proof run --', '')];

  for (const dev of [kept, elsewhere, noBroker]) {
    assert.match(releaseSeedProblem(seed({ dev })), /bin\/dev-shell asks dev-api for no ticket/);
  }
});

test('a repository that lays out no shell says what is missing', () => {
  assert.match(releaseSeedProblem({}), /has no rancher-dashboard\/seed\/layout\.mjs/);
  assert.match(releaseSeedProblem(seed({ e2e: null })), /writes no bin\/e2e-shell/);
  assert.match(releaseSeedProblem({ ...seed(), 'layout.mjs': 'throw new Error("no root");' }), /layout step failed: [\s\S]*no root/);
});

test('it runs the repository\'s code with none of the release\'s environment, and never the kubectl the shell puts first', (t) => {
  const first = tmp(t);
  const ran = path.join(first, 'ran');

  for (const name of ['kubectl', 'curl']) {
    fs.writeFileSync(path.join(first, name), `#!/bin/sh\necho ${ name } >> ${ ran }\n`, { mode: 0o755 });
  }
  process.env.SECRET_OF_THE_RELEASE = 'x';
  t.after(() => delete process.env.SECRET_OF_THE_RELEASE);
  assert.equal(releaseSeedProblem(seed({ first })), '');
  assert.equal(fs.existsSync(ran), false);
});

test('a checkout is read as dev-api reads the repository', (t) => {
  const dir = tmp(t);

  checkout(dir);
  assert.deepEqual(Object.keys(releaseSeedFiles(dir)).sort(), ['layout.mjs', 'skills/one/SKILL.md']);
  assert.deepEqual(releaseSeedFiles(path.join(dir, 'nothing')), {});
});

test('promote-release.mjs refuses a release whose skills repository is behind it, and goes on with one that is not', async(t) => {
  const top = tmp(t);
  const bin = path.join(top, 'bin');
  // The owner's cluster: 9.9.9 is verified, and its plugin is not there, which is as far as a promotion gets here.
  const server = http.createServer((req, res) => {
    res.statusCode = req.url === '/live' ? 200 : 404;
    res.end(JSON.stringify({ release: { version: '9.9.9', state: 'verified' } }));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const here = `http://127.0.0.1:${ server.address().port }`;

  fs.mkdirSync(bin);
  // git clones the repository `REPO_AT` names, into its last argument; any other call is refused.
  fs.writeFileSync(path.join(bin, 'git'), '#!/bin/sh\ncase " $* " in *" clone "*"https://github.com/octo-org/ai-skills.git "*) ;; *) exit 1 ;; esac\n[ -n "$REPO_AT" ] || exit 128\nfor last; do :; done\ncp -r "$REPO_AT/." "$last"\n', { mode: 0o755 });
  checkout(path.join(top, 'behind'), { dev: WITHOUT, e2e: WITHOUT });
  checkout(path.join(top, 'current'));

  const promote = (at) => new Promise((resolve) => {
    const child = spawn(process.execPath, [
      path.join(REPO, 'scripts', 'promote-release.mjs'), '--version', '9.9.9', '--live', here, '--from', here,
      '--site', path.join(top, 'out', 'a'), '--plugin-site', path.join(top, 'out', 'b'), '--url', 'https://catalog.example.org', '--plugin-url', 'https://bundles.example.org',
      '--skills-repo', 'octo-org/ai-skills',
    ], { env: { PATH: `${ bin }:${ process.env.PATH }`, REPO_AT: at }, stdio: 'ignore' });

    child.on('close', () => resolve(JSON.parse(fs.readFileSync(path.join(top, 'out', 'promotion.json'), 'utf8'))));
  });

  fs.mkdirSync(path.join(top, 'out'));
  const behind = await promote(path.join(top, 'behind'));

  assert.equal(behind.state, 'refused');
  assert.match(behind.why, /octo-org\/ai-skills is behind this release: its bin\/dev-shell asks dev-api for no ticket/);
  const unread = await promote('');

  assert.equal(unread.state, 'refused');
  assert.match(unread.why, /could not be read without signing in/);
  const current = await promote(path.join(top, 'current'));

  assert.equal(current.state, 'failed', 'past the check, and stopped by the missing plugin');
  assert.match(current.why, /has no plugin for 9\.9\.9/);
});
