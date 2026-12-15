// Multi-user P1.6a: the dev-shell lines the ai-skills-priv change brings (phase1-plan-rev1.md, P1.6a, and
// designs/multi-user/handoffs/ai-skills-priv.md), run as a workspace's bin/dev-shell runs them, with a stub kubectl
// that runs the exec here and a stub curl for dev-api.
//
// The lines below are a fixture copy of the plan's, verbatim: ai-skills-priv's rancher-dashboard/seed/layout.mjs is
// not in this repository, so what is pinned is the text that is handed over. Where the plan's text changes, change it
// here too. A test swaps `/seed/dev-proof` for a stub where it needs a broker, since the real one is python and has
// its own test (multiuser-p1-proof-broker.test.mjs).
//
// What is pinned here:
//   - setpriv runs only as root, so a pod that is not root (P1.12b) still runs the command;
//   - the ticket reaches the broker and nothing after it: not bash -lc's argv, not its environment;
//   - a mint that fails, or no broker, still runs the command;
//   - $RANCHER_TOKEN on the command line is the helper's, set and not exported.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/* eslint-disable no-template-curly-in-string */
/** The plan's lines, in the `wrapper` array of layout.mjs, for a workspace `ctx.projectName`. */
function wrapperLines(ctx, downstream = false) {
  return [
    ...(downstream ? ['T='] : [
      '# A proof that this command is its person\'s (multi-user phase 1, S21): a ticket dev-api mints for this workspace,',
      '# good for one use and ten seconds. /seed/dev-proof in the pod trades it at once and keeps what it gets out of every',
      '# environment. No ticket (an older dev-api) or no /seed/dev-proof (an older pod): the command runs as before.',
      `T=$(curl -fsS -m 5 -X POST -H 'content-type: application/json' -d "{\\"origin\\":\\"dev-shell\\",\\"conversation\\":\\"\${MC_SESSION:-}\\"}" "\${CLAUDE_HARNESS_API:-http://dev-api.dev-system.svc:8080}/workspaces/${ ctx.projectName }/proofs" 2>/dev/null | sed -n 's/.*"ticket":"\\([A-Za-z0-9._-]*\\)".*/\\1/p')`,
    ]),
    'exec kubectl $KARGS exec -i -n "$NS" "deploy/$NS" -c workspace -- \\',
    '  /bin/sh -c \'if [ "$(id -u)" = 0 ]; then exec setpriv --reuid=1000 --regid=1000 --init-groups "$@"; fi; exec "$@"\' sh \\',
    '  /usr/bin/env HOME="$WS/.home" WSD="$WS" DIR="$DIR" DEV_TICKET="$T" \\',
    '  /bin/sh -c \'if [ -n "$DEV_TICKET" ] && [ -x /seed/dev-proof ] && command -v python3 >/dev/null 2>&1; then exec /seed/dev-proof run -- "$@"; fi; unset DEV_TICKET; exec "$@"\' sh \\',
    '  /bin/bash -lc \'cd "$DIR" 2>/dev/null || cd "$WSD/dashboard" || exit 1; PATH="$WSD/bin:$WSD/.home/.local/bin:$PATH"; set -a; [ -f "$WSD/.env" ] && . "$WSD/.env"; set +a; [ -n "$DEV_PROOF_API" ] && export CLAUDE_HARNESS_API="$DEV_PROOF_API"; if [ "$#" -gt 1 ]; then exec "$@"; fi; case "$1" in *RANCHER_TOKEN*) [ -n "$DEV_PROOF" ] && RANCHER_TOKEN=$("$WSD/bin/rancher-credential-dev" token 2>/dev/null); export -n RANCHER_TOKEN 2>/dev/null ;; esac; eval "$1"\' bash "$@"',
  ];
}
/* eslint-enable no-template-curly-in-string */

// Made up, in a ticket's shape.
const TICKET = 't1.dGVzdC10aWNrZXQ.bm90LXNpZ25lZA';
const RANCHER = 'token-alice:aaaa1111';
const ROOT = process.getuid?.() === 0;

/**
 * A workspace tree, its bin/dev-shell made of the lines above, and stubs on PATH: kubectl runs what follows `--` here,
 * curl answers dev-api's /proofs (or fails), setpriv says it ran. `broker` puts a stub broker where the lines look.
 */
function rig(t, { broker = false, downstream = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-p16-dev-shell-'));
  const ws = path.join(dir, 'lte-alice');
  const stubs = path.join(dir, 'stubs');
  const log = path.join(dir, 'log');
  const write = (file, text) => fs.writeFileSync(file, text, { mode: 0o755 });

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const sub of ['dashboard', 'bin', '.home']) {
    fs.mkdirSync(path.join(ws, sub), { recursive: true });
  }
  fs.mkdirSync(stubs);
  fs.mkdirSync(log);
  fs.writeFileSync(path.join(ws, '.env'), 'RANCHER_URL=https://rancher.test\nHARNESS_PROJECT=lte-alice\n');
  // Each stub writes what it was given, NUL-separated, so the test reads argv as it was.
  write(path.join(stubs, 'kubectl'), `#!/bin/sh\nprintf '%s\\0' "$@" > ${ log }/kubectl\nwhile [ "$#" -gt 0 ] && [ "$1" != -- ]; do shift; done\nshift\nexec "$@"\n`);
  write(path.join(stubs, 'curl'), `#!/bin/sh\nprintf '%s\\0' "$@" > ${ log }/curl\n[ -n "$STUB_CURL_FAIL" ] && exit 22\nprintf '{"ticket":"${ TICKET }","expires":"2026-12-08T12:00:10.000Z"}'\n`);
  write(path.join(stubs, 'setpriv'), `#!/bin/sh\necho ran > ${ log }/setpriv\nwhile [ "$#" -gt 0 ] && [ "\${1#--}" != "$1" ]; do shift; done\nexec "$@"\n`);
  write(path.join(ws, 'bin', 'rancher-credential-dev'), `#!/bin/sh\n[ "$1" = token ] && [ -n "$DEV_PROOF" ] && echo '${ RANCHER }' && exit 0\nexit 1\n`);
  let lines = wrapperLines({ projectName: 'lte-alice' }, downstream);

  if (broker) {
    const stub = path.join(stubs, 'dev-proof');

    write(stub, `#!/bin/sh\n[ "$DEV_TICKET" = '${ TICKET }' ] && echo ticket-ok > ${ log }/broker\nshift; shift\nunset DEV_TICKET\nDEV_PROOF=@dev-proof-1-stub exec "$@"\n`);
    lines = lines.map((line) => line.replaceAll('/seed/dev-proof', stub));
  }
  write(path.join(ws, 'bin', 'dev-shell'), [
    '#!/bin/sh',
    'NS=dev-lte-alice',
    `WS=${ ws }`,
    'KARGS=',
    'DIR=$(pwd)',
    'case "$DIR" in',
    '  "$WS"|"$WS"/*) ;;',
    '  *) DIR=$WS/dashboard ;;',
    'esac',
    ...lines,
    '',
  ].join('\n'));
  const run = (command, env = {}) => {
    const said = spawnSync(path.join(ws, 'bin', 'dev-shell'), [command], {
      cwd: path.join(ws, 'dashboard'), encoding: 'utf8', env: { PATH: `${ stubs }:${ process.env.PATH }`, CLAUDE_HARNESS_API: 'http://dev-api.test', MC_SESSION: 'conv-1', ...env },
    });
    const argv = (name) => (fs.existsSync(path.join(log, name)) ? fs.readFileSync(path.join(log, name), 'utf8').split('\0').slice(0, -1) : null);

    return { ...said, argv, ran: (name) => fs.existsSync(path.join(log, name)) };
  };

  return { ws, run };
}

/** What a command prints of itself: its argv, and whether DEV_TICKET is in its environment. */
const SELF = 'printf "argv:"; tr "\\0" " " < /proc/$$/cmdline; echo; printf "env-ticket:%s\\n" "$(env | grep -c "^DEV_TICKET=")"; echo "proof:${DEV_PROOF:-none}"';

test('setpriv runs only as root: the lines say so, and a pod that is not root runs the command without it', (t) => {
  for (const line of wrapperLines({ projectName: 'lte-alice' }).filter((l) => l.includes('setpriv'))) {
    assert.match(line, /if \[ "\$\(id -u\)" = 0 \]; then exec setpriv /, 'never unconditional');
  }
  const { run } = rig(t);
  const said = run('echo hello');

  assert.equal(said.status, 0, said.stderr);
  assert.equal(said.stdout, 'hello\n');
  assert.equal(said.ran('setpriv'), ROOT, ROOT ? 'as root it drops to 1000' : 'as 1000 there is nothing to drop');
});

test('the ticket reaches the broker and nothing after it: not bash -lc\'s argv, not its environment', (t) => {
  const { run } = rig(t, { broker: true });
  const said = run(SELF);

  assert.equal(said.status, 0, said.stderr);
  assert.ok(said.ran('broker'), 'the broker was handed the ticket dev-api minted');
  assert.match(said.stdout, /^argv:\/bin\/bash -lc .* bash printf/m, 'what printed is the bash -lc the lines start');
  assert.ok(!said.stdout.includes(TICKET.split('.')[1]), 'no piece of the ticket in its argv or anywhere it printed');
  assert.match(said.stdout, /^env-ticket:0$/m);
  assert.match(said.stdout, /^proof:@dev-proof-1-stub$/m, 'the command has the broker\'s socket');
  // dev-api was asked for this workspace, from dev-shell, with the conversation.
  const curl = said.argv('curl');

  assert.equal(curl.at(-1), 'http://dev-api.test/workspaces/lte-alice/proofs');
  assert.equal(curl[curl.indexOf('-d') + 1], '{"origin":"dev-shell","conversation":"conv-1"}');
  // The exec carries it as far as the broker, as the plan says: for the ten seconds it is good for.
  assert.ok(said.argv('kubectl').includes(`DEV_TICKET=${ TICKET }`));
});

test('no broker in the pod: the ticket is dropped and the command runs as before', (t) => {
  const { run } = rig(t);
  const said = run(SELF);

  assert.equal(said.status, 0, said.stderr);
  assert.match(said.stdout, /^env-ticket:0$/m);
  assert.match(said.stdout, /^proof:none$/m);
  assert.ok(!said.stdout.includes(TICKET.split('.')[1]));
});

test('a mint that fails still runs the command, with no ticket', (t) => {
  const { run } = rig(t, { broker: true });
  const said = run('echo still-ran; echo "proof:${DEV_PROOF:-none}"', { STUB_CURL_FAIL: '1' });

  assert.equal(said.status, 0, said.stderr);
  assert.equal(said.stdout, 'still-ran\nproof:none\n');
  assert.ok(!said.ran('broker'), 'no ticket, no broker');
  assert.ok(said.argv('kubectl').includes('DEV_TICKET='));

  // A downstream workspace asks for none at all.
  const far = rig(t, { downstream: true, broker: true });
  const ran = far.run('echo far');

  assert.equal(ran.stdout, 'far\n');
  assert.equal(ran.ran('curl'), false);
});

test('$RANCHER_TOKEN on a command line is the helper\'s, set for the line and exported to nothing', (t) => {
  const { run } = rig(t, { broker: true });
  const said = run('[ "$RANCHER_TOKEN" = "token-alice:aaaa1111" ] && echo set; echo "exported:$(env | grep -c "^RANCHER_TOKEN=")"');

  assert.equal(said.status, 0, said.stderr);
  assert.equal(said.stdout, 'set\nexported:0\n');
  // Without a broker the helper gives nothing, and the line runs with it empty.
  const bare = rig(t).run('echo "[${RANCHER_TOKEN:-}]"');

  assert.equal(bare.stdout, '[]\n');
});
