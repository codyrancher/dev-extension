// The agent pod starting again brings back the panes that ran, and leaves a chat at rest at rest: on one pod 20 of the 25
// panes on record were resting, so each restart started 20 agents nobody had asked for. boot.sh may not change (a new
// hash ends every conversation), so the real loops of both boot scripts run here, with the real shell.sh, and a tmux
// that writes down what it is asked to start.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

function pod(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'boot-resting-'));
  const agent = `${ dir }/agent`;
  const home = `${ agent }/.home`;
  const write = (file, text = '') => {
    fs.mkdirSync(path.dirname(`${ dir }/${ file }`), { recursive: true });
    fs.writeFileSync(`${ dir }/${ file }`, text, { mode: 0o755 });
  };
  const here = (text) => text.replace(/\/seed\/(?!pod-kubeconfig)/g, `${ dir }/seed/`).replaceAll('/workspaces/', `${ dir }/workspaces/`).replaceAll('__PATH_SEPARATOR__', '__');

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  write('seed/shell.sh', here(read('seed/shell.sh')));
  write('seed/terminal-tools.sh', '#!/bin/sh\n');
  write('seed/claude-credentials.mjs');
  write('bin/tmux', `#!/bin/sh\nfor a in "$@"; do case "$a" in mc-*) echo "$a" >> ${ dir }/started ;; esac; done\n[ "$1" != has-session ]\n`);
  write('bin/setpriv', '#!/bin/sh\nwhile [ "$#" -gt 0 ] && [ "${1#--}" != "$1" ]; do shift; done\nexec "$@"\n');
  write('bin/setsid', '#!/bin/sh\n');
  write('agent/.home/.local/bin/claude', '#!/bin/sh\n');
  fs.mkdirSync(`${ agent }/sessions`);
  fs.mkdirSync(`${ dir }/workspaces`);
  const env = { PATH: `${ dir }/bin:${ process.env.PATH }`, HOME: `${ dir }/nobody`, WORKSPACE: agent, AGENT_HOME: home, CLAUDE_HARNESS_API: 'http://127.0.0.1:9' };
  const sh = (...args) => {
    const { status, stderr, stdout } = spawnSync('/bin/sh', args, { encoding: 'utf8', env, timeout: 60_000 });

    assert.equal(status, 0, stderr);

    return stdout;
  };

  return {
    dir, agent, write,
    has:     (file) => fs.existsSync(`${ dir }/${ file }`),
    /** A pane on record, as shell.sh writes it. */
    record:  (id, workdir = `${ agent }/conversations`) => write(`agent/.panes/${ id }`, `${ [id, workdir, home, 'start', '', 'claude'].join('\n') }\n`),
    start:   (id) => sh(`${ dir }/seed/shell.sh`, id, `${ agent }/conversations`, home, 'start', '', 'claude'),
    /** The boot script's own loop, to its end; what it wrote to its log. */
    boot(script) {
      const text = read(script);
      const end = text.indexOf(') >"$WORKSPACE/.panes.log" 2>&1 &');

      write('loop.sh', `SEED=${ dir }/seed\n${ here(text.slice(text.lastIndexOf('\n(\n', end), text.indexOf('\n', end))).replace(/sleep (2|"\$\{PERSON_BOOT_STAGGER:-2\}")/, 'sleep 0') }\nwait\n`);
      sh(`${ dir }/loop.sh`);

      return fs.readFileSync(`${ agent }/.panes.log`, 'utf8');
    },
    started: () => {
      const got = fs.existsSync(`${ dir }/started`) ? fs.readFileSync(`${ dir }/started`, 'utf8').split('\n').filter(Boolean) : [];

      fs.rmSync(`${ dir }/started`, { force: true });

      return [...new Set(got)];
    },
  };
}

for (const script of ['seed/agent/boot.sh', 'seed/agent/person-boot.sh']) {
  test(`${ path.basename(script) }: a chat at rest is left so, and one that ran, or has a message waiting, comes back`, (t) => {
    const p = pod(t);

    ['agent-1', 'agent-2', 'agent-3'].forEach((id) => p.record(id));
    // As rest-idle.mjs and `sessions.sh rest` leave one, in this release and every one before it.
    p.write('agent/sessions/agent-2.resting', '2026-12-01T00:00:00Z\n');
    p.write('agent/sessions/agent-3.resting', '2026-12-01T00:00:00Z\n');
    p.write('agent/.queue/agent-3', 'Go on.');
    const log = p.boot(script);

    assert.deepEqual(p.started(), ['mc-agent-1', 'mc-agent-3'], log);
    assert.match(log, /not restoring agent-2: it is resting\n/);
    assert.deepEqual([p.has('agent/sessions/agent-2.resting'), p.has('agent/.panes/agent-2')], [true, true], 'still at rest, and on record');
    p.boot(script);
    assert.deepEqual(p.started(), ['mc-agent-1', 'mc-agent-3'], 'and at the next one');

    // Opened, or said something to, it starts: agents-api and the page run the same start, and find the mark there.
    p.start('agent-2');
    assert.deepEqual([p.started(), p.has('agent/sessions/agent-2.resting')], [['mc-agent-2'], false]);
    p.boot(script);
    assert.ok(p.started().includes('mc-agent-2'), 'running again, so it comes back');
  });
}

test('a pane of a workspace that has gone is not brought back, and its folder is not made again', (t) => {
  const p = pod(t);

  p.record('p-gone-1', `${ p.dir }/workspaces/gone/dashboard`);
  assert.match(p.boot('seed/agent/boot.sh'), /not restoring p-gone-1: \S+ is gone/);
  assert.deepEqual([p.started(), p.has('workspaces/gone')], [[], false]);
});
