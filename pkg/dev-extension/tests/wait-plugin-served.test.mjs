// Lap 5's R1 (2026-12-05): GitHub Pages serves the public plugin bundles and takes a minute or more to deploy a `plugin`
// push, so a promotion pushes `charts` only once scripts/wait-plugin-served.mjs has seen the new version's files.txt and
// entry script answer 200, the script as JavaScript. Checked here with a stand-in fetch and clock: success, a script
// served as text/plain (as raw.githubusercontent.com serves it), a timeout, the command line, and the promotion block in
// CLAUDE.md running the wait between the two pushes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { waitPluginServed, waitPluginUrls, WAIT_PLUGIN_SCRIPT_TYPE } from '../../../scripts/wait-plugin-served.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = path.join(PKG, '..', '..');
const BASE = 'https://octo-org.github.io/dev-extension';
const LIST = `${ BASE }/extensions/dev-extension/9.9.9/files.txt`;
const SCRIPT = `${ BASE }/extensions/dev-extension/9.9.9/plugin/dev-extension-9.9.9.umd.min.js`;

/**
 * A stand-in for fetch and the clock: `answers(url, round)` gives `[status, content type]` (or throws), and each sleep
 * moves the clock on by what was asked.
 */
function rig(answers) {
  const asked = [];
  const slept = [];
  const said = [];
  let clock = 1_000_000;
  let round = 0;
  const fetchImpl = async(url, init) => {
    asked.push({ url, method: init?.method });
    const [status, type] = answers(url, round);

    return { status, headers: { get: (h) => (h.toLowerCase() === 'content-type' ? type : null) } };
  };

  return {
    asked,
    slept,
    said,
    run: (more = {}) => waitPluginServed({
      base:  `${ BASE }/`,
      version: '9.9.9',
      fetchImpl,
      sleep: async(ms) => {
        slept.push(ms);
        clock += ms;
        round++;
      },
      now:   () => clock,
      say:   (l) => said.push(l),
      ...more,
    }),
  };
}

test('the two addresses are the version\'s files.txt and entry script under the base the chart\'s endpoint names', () => {
  assert.deepEqual(waitPluginUrls(`${ BASE }/`, '9.9.9'), { list: LIST, script: SCRIPT });
  for (const type of ['application/javascript', 'application/javascript; charset=utf-8', 'text/javascript', 'Text/JavaScript;charset=UTF-8']) {
    assert.ok(WAIT_PLUGIN_SCRIPT_TYPE.test(type), type);
  }
  for (const type of ['', 'text/plain; charset=utf-8', 'application/octet-stream', 'text/html', 'application/javascriptx', 'application/json']) {
    assert.ok(!WAIT_PLUGIN_SCRIPT_TYPE.test(type), type);
  }
});

test('success: it waits while Pages answers 404, then answers once both are 200 with the script served as JavaScript', async() => {
  const r = rig((url, round) => (round < 3 ? [404, 'text/html; charset=utf-8'] : [200, url.endsWith('.js') ? 'application/javascript; charset=utf-8' : 'text/plain; charset=utf-8']));
  const out = await r.run();

  assert.equal(out.ok, true, out.why);
  assert.equal(out.why, `${ SCRIPT } is served as application/javascript; charset=utf-8 (30 s)`);
  assert.deepEqual(r.slept, [10_000, 10_000, 10_000]);
  assert.equal(r.asked.length, 8);
  assert.deepEqual(r.asked.slice(0, 2), [{ url: LIST, method: 'HEAD' }, { url: SCRIPT, method: 'HEAD' }]);
  // It says what it is waiting on when that changes, not on every round.
  assert.deepEqual(r.said, ['waiting for 9.9.9 at https://octo-org.github.io/dev-extension/: files.txt 404, script 404 (text/html; charset=utf-8)']);
  // A files.txt that is served while the script is not yet is still a wait.
  const half = rig((url, round) => (url.endsWith('.js') && round < 1 ? [404, 'text/html'] : [200, url.endsWith('.js') ? 'text/javascript' : 'text/plain']));

  assert.equal((await half.run()).ok, true);
  assert.deepEqual(half.slept, [10_000]);
});

test('a script served as anything but JavaScript stops the wait at once: a browser will not run it, and waiting does not change it', async() => {
  const r = rig(() => [200, 'text/plain; charset=utf-8']);
  const out = await r.run();

  assert.equal(out.ok, false);
  assert.equal(out.why, `${ SCRIPT } is served as "text/plain; charset=utf-8", which a browser will not run as a script`);
  assert.deepEqual(r.slept, []);
  const untyped = rig((url) => [200, url.endsWith('.js') ? '' : 'text/plain']);

  assert.match((await untyped.run()).why, /is served as "no content type"/);
});

test('timeout: it gives up after the time it was given, says what each last answered, and never sleeps past it', async() => {
  const r = rig(() => [404, 'text/html; charset=utf-8']);
  const out = await r.run();

  assert.equal(out.ok, false);
  assert.equal(out.why, 'gave up after 600 s: files.txt 404, script 404 (text/html; charset=utf-8)');
  assert.equal(r.slept.reduce((a, b) => a + b, 0), 600_000);
  assert.equal(r.slept.length, 60);
  assert.equal(r.said.length, 1);
  // A host that does not answer at all is waited on the same way, and named as such.
  const down = rig(() => {
    throw new Error('getaddrinfo ENOTFOUND octo-org.github.io');
  });
  const short = await down.run({ timeoutMs: 25_000 });

  assert.equal(short.ok, false);
  assert.equal(short.why, 'gave up after 25 s: files.txt no answer (getaddrinfo ENOTFOUND octo-org.github.io), script no answer (getaddrinfo ENOTFOUND octo-org.github.io)');
  assert.deepEqual(down.slept, [10_000, 10_000, 5_000]);
});

test('the command line takes an https base and a version, and refuses anything else before asking anything', () => {
  const run = (...args) => spawnSync(process.execPath, [path.join(REPO, 'scripts', 'wait-plugin-served.mjs'), ...args], { encoding: 'utf8' });

  for (const args of [
    [],
    ['--base', 'http://octo-org.github.io/dev-extension', '--version', '9.9.9'],
    ['--base', BASE],
    ['--base', BASE, '--version', 'latest'],
    ['--base', BASE, '--version', '9.9.9', '--package', '../x'],
    ['--base', BASE, '--version', '9.9.9', '--timeout', '0'],
  ]) {
    const out = run(...args);

    assert.equal(out.status, 2, args.join(' '));
    assert.match(out.stderr, /^usage: wait-plugin-served\.mjs --base <https plugin base> --version <v>/);
  }
});

test('the promotion block pushes `plugin`, waits until Pages serves the version, and only then pushes `charts`', () => {
  const guide = fs.readFileSync(path.join(PKG, 'CLAUDE.md'), 'utf8');
  // `set -e` first, so that a wait that gives up stops the block before `charts`.
  const block = /\n```bash\ncd \/workspaces\/lte-live\/dashboard && \/workspaces\/lte-live\/bin\/dev-shell '\nset -e\nV=<version>\n[\s\S]*?\n'\n```/.exec(guide)?.[0] || '';
  const at = (s) => block.indexOf(s);

  assert.ok(block, 'the promotion block');
  assert.ok(block.includes('PAGES=https://$(printf %s "${PUB%/*}" | tr "[:upper:]" "[:lower:]").github.io/${PUB#*/}\n'), 'the owner lowercased, as releasePromotePagesBase does');
  // The charts promoted before Pages name the raw `plugin` branch, which serves the same tree: accepted there.
  assert.ok(block.includes('--plugin-base "$PAGES" --legacy-plugin-base "$RAW/plugin" --allow-site "$RAW/charts" --allow-site "$PAGES" --allow-site "$RAW/plugin"'));
  assert.ok(at('plugin:plugin\n') > 0);
  assert.ok(at('node scripts/wait-plugin-served.mjs --base "$PAGES" --version "$V"\n') > at('plugin:plugin\n'));
  assert.ok(at('charts:charts\n') > at('node scripts/wait-plugin-served.mjs'));
});
