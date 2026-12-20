// The shared browser comes back by itself (its spec of 2026-12-15): on that day Chromium ended with its last window, its
// pod stayed Running for five hours, and dev-api's start failed 57 times without the image's Wayland setting while it
// logged "started". Here: the command that starts it, run for real against stand-ins; how often it may run and when it is
// reported; health's states; the words a page draws; and the Deployment's probes and flags, new and already there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  sharedBrowserCommand, sharedBrowserAnswer, sharedBrowserPod, sharedBrowserFirst, sharedBrowserSeen, sharedBrowserMayAsk, sharedBrowserAsked, sharedBrowserService,
  SHARED_BROWSER_STARTS_MAX, SHARED_BROWSER_START_EVERY_MS, SHARED_BROWSER_SILENT_MS, SHARED_BROWSER_STEADY_MS, SHARED_BROWSER_LOOK_MS, SHARED_BROWSER_ANSWER_S, SHARED_BROWSER_EXEC_MS,
} from '../dev-api/shared-browser.mjs';
import { systemHealthOf } from '../dev-api/system-health.mjs';
import { sharedBrowserOf, sharedBrowserRow } from '../shared-browser-status.mjs';
import { browserStatus } from '../footer-status.mjs';
import {
  SHARED_BROWSER_PROBES, SHARED_BROWSER_QUIET_MS, SHARED_BROWSER_CONFIRM_MS, SHARED_BROWSER_RETRY_MS, sharedBrowserDeploymentNext, sharedBrowserInUse, sharedBrowserTurn,
} from '../shared-browser-install.mjs';
import { inboxItems } from '../inbox-items.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const NOW = Date.parse('2026-12-15T15:00:00Z');
const MIN = 60_000;

// ── The command ───────────────────────────────────────────────────────────────────────────────

/** The image's own wrapper (/usr/bin/wrapped-chromium), with `chromium` standing in for /usr/bin/chromium. */
const WRAPPER = `#!/bin/bash
BIN=chromium
if [ "\${PIXELFLUX_WAYLAND,,}" == "true" ]; then
  WAYLAND="--ozone-platform=wayland"
fi
\${BIN} \\
  --user-data-dir \\
  \${WAYLAND} \\
   "$@" > /dev/null 2>&1
`;

/**
 * Run the command in a directory of its own. `chromium` is what the stand-in does; a file `up` is CDP answering, and
 * `ps` what ps lists. Answers the output, and the arguments Chromium was started with ('' when it was not).
 */
function run({
  chromium = 'touch "$RIG/up"; sleep 1', ps = '', up = false, env = {}, curl = '',
} = {}) {
  const rig = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-browser-'));
  const bin = path.join(rig, 'bin');
  const home = path.join(rig, 'config');
  const script = (file, body) => fs.writeFileSync(file, body, { mode: 0o755 });

  fs.mkdirSync(bin);
  fs.mkdirSync(path.join(home, '.config/labwc'), { recursive: true });
  fs.mkdirSync(path.join(home, '.config/chromium'), { recursive: true });
  // A lock a dead Chromium left is a link to a process that is gone.
  fs.symlinkSync('old-pod-123', path.join(home, '.config/chromium/SingletonLock'));
  fs.writeFileSync(path.join(home, '.config/labwc/autostart'), '#!/bin/bash\nwrapped-chromium ${CHROME_CLI}\n');
  fs.writeFileSync(path.join(rig, 'ps'), ps);
  if (up) {
    fs.writeFileSync(path.join(rig, 'up'), '');
  }
  script(path.join(rig, 'wrapped-chromium'), WRAPPER);
  script(path.join(bin, 'curl'), `#!/bin/sh\n${ curl }\ntest -e ${ rig }/up\n`);
  script(path.join(bin, 'ps'), `#!/bin/sh\ncat ${ rig }/ps\n`);
  script(path.join(bin, 's6-setuidgid'), '#!/bin/sh\nshift\nexec "$@"\n');
  script(path.join(bin, 'chromium'), `#!/bin/sh\nRIG=${ rig }\necho "$@" > $RIG/args\nls -A ${ home }/.config/chromium > $RIG/profile\n${ chromium }\n`);
  const command = sharedBrowserCommand({ home, wrapper: path.join(rig, 'wrapped-chromium'), dir: path.join(rig, 'start'), answerS: 5 });
  const began = Date.now();
  const out = spawnSync('/bin/sh', ['-c', command], {
    encoding: 'utf8', timeout: 20_000, env: { PATH: `${ bin }:${ process.env.PATH }`, PIXELFLUX_WAYLAND: 'true', CHROME_CLI: 'https://github.com/ --remote-debugging-port=9222', ...env },
  }).stdout;
  const kept = (file) => (fs.existsSync(path.join(rig, file)) ? fs.readFileSync(path.join(rig, file), 'utf8').trim() : '');
  const got = { out: out.trim(), args: kept('args'), profile: kept('profile'), lock: fs.readdirSync(path.join(home, '.config/chromium')).length, ms: Date.now() - began };

  fs.rmSync(rig, { recursive: true, force: true });

  return got;
}

test('the start keeps the image\'s Wayland setting, clears a stale lock, keeps Chromium alive without windows, and says started once CDP answers', () => {
  const got = run();

  assert.equal(got.out, 'started');
  assert.match(got.args, /--ozone-platform=wayland/, 'the setting env -i used to drop');
  assert.match(got.args, /https:\/\/github\.com\/ --remote-debugging-port=9222 --keep-alive-for-test$/, 'the Deployment\'s flags, and the one it lacks');
  assert.equal(got.profile, '', 'the lock was gone before Chromium looked');
  assert.doesNotMatch(run({ env: { PIXELFLUX_WAYLAND: '' } }).args, /ozone/, 'an image that runs X is left to X');
  assert.equal(run({ env: { CHROME_CLI: '--keep-alive-for-test --remote-debugging-port=9222' } }).args.match(/--keep-alive-for-test/g).length, 1, 'once, when the Deployment has it');
});

test('a Chromium that quits is a failure in its own words, not "started"', () => {
  const got = run({ chromium: 'echo "[7:7:1215/100300.1:ERROR:ozone_platform_x11.cc(245)] Missing X server or \\$DISPLAY" >&2; exit 1' });

  assert.match(got.out, /^failed: .*Missing X server or \$DISPLAY$/);
  assert.deepEqual(sharedBrowserAnswer(got.out), { said: 'failed', why: 'Missing X server or $DISPLAY' });
  assert.equal(run({ chromium: 'exit 1' }).out, 'failed:');
  assert.match(sharedBrowserAnswer('failed: ').why, /said nothing/);
  assert.match(sharedBrowserAnswer('').why, /pod did not answer/, 'an exec that came back empty');
});

test('review 1: a Chromium without the debugging port is never joined by a second one, and its lock is not touched', () => {
  // The desktop menu's "Chromium" runs the wrapper without CHROME_CLI: a main process and its children, no port anywhere.
  const menu = run({ ps: 'Sl   /usr/lib/chromium/chromium --user-data-dir --ozone-platform=wayland\nS    /usr/lib/chromium/chromium --type=zygote\n' });

  assert.deepEqual([menu.out, menu.args, menu.lock], ['portless', '', 1]);
  const ending = run({ ps: 'S    /usr/lib/chromium/chromium --type=renderer\n' });

  assert.deepEqual([ending.out, ending.args, ending.lock], ['running', '', 1], 'children left by one that is ending are waited for, not reported');
  const seen = sharedBrowserAsked(sharedBrowserSeen(sharedBrowserFirst(), false, NOW), sharedBrowserAnswer('portless'), NOW);

  assert.deepEqual([seen.state, seen.why, seen.starts], ['failed', 'a Chromium without the debugging port is running', 0]);
  assert.ok(sharedBrowserMayAsk(seen, NOW + MIN), 'asked again each minute, so ours starts once that one is closed');
});

test('review 8: the wait is by the clock, so a port that accepts and stalls is a slow start, well inside the exec\'s limit', () => {
  const got = run({ curl: 'sleep 2', chromium: `echo "Sl /usr/lib/chromium/chromium --remote-debugging-port=9222" > "$RIG/ps"; sleep 1` });

  assert.equal(got.out, 'slow');
  assert.ok(got.ms < 12_000, `5 s of waiting took ${ got.ms } ms; by rounds it was 17 s`);
  // curl's own 3 s, for the ask before, the last round's and its second of sleep.
  assert.ok((3 + SHARED_BROWSER_ANSWER_S + 1 + 3) * 1000 < SHARED_BROWSER_EXEC_MS - 15_000);
  assert.match(sharedBrowserCommand(), /curl -sf -m 3 /);
  const seen = sharedBrowserAsked(sharedBrowserSeen(sharedBrowserFirst(), false, NOW), sharedBrowserAnswer('slow'), NOW);

  assert.deepEqual([seen.state, seen.why, seen.starts], ['starting', 'Chromium was started and is slow to answer', 1]);
});

test('a Chromium that answers or is running is left alone: nothing started, and its lock not touched', () => {
  const silent = run({ ps: 'Sl   /usr/lib/chromium/chromium --remote-debugging-port=9222\n' });

  assert.deepEqual([silent.out, silent.args, silent.lock], ['running', '', 1]);
  const up = run({ up: true });

  assert.deepEqual([up.out, up.args, up.lock], ['answering', '', 1]);
  assert.equal(run({ ps: 'Z    [chromium] --remote-debugging-port <defunct>\n' }).out, 'started', 'a dead one not yet reaped is not running');
});

// ── How often, and when it is reported ────────────────────────────────────────────────────────

const failed = (why = 'x') => ({ said: 'failed', why });
const ask = (seen, said, at) => sharedBrowserAsked(seen, typeof said === 'string' ? sharedBrowserAnswer(said) : said, at);

/**
 * dev-api's own loop on a clock of its own: a look every 15 s, and at most one ask a minute. `answers(t)` is CDP,
 * `pod(t)` what the pod says ('' to be asked), `start(t)` what a start comes to. Answers every state it went through.
 */
function simulate({
  minutes, answers, pod = () => '', start = () => 'failed: x', from = sharedBrowserFirst(),
}) {
  const asks = [];
  const states = [];
  let seen = from;

  for (let t = 0; t <= minutes * MIN; t += SHARED_BROWSER_LOOK_MS) {
    const up = answers(t);

    seen = sharedBrowserSeen(seen, up, NOW + t);
    if (!up && sharedBrowserMayAsk(seen, NOW + t)) {
      const said = pod(t);

      if (!said && seen.starts < SHARED_BROWSER_STARTS_MAX) {
        asks.push(t);
      }
      seen = ask(seen, said ? { said, why: '' } : seen.starts < SHARED_BROWSER_STARTS_MAX ? start(t) : { said: 'waiting' }, NOW + t);
    }
    states.push({ t, state: seen.state, why: seen.why });
  }

  return { seen, asks, states, failedAt: states.find((s) => s.state === 'failed')?.t };
}

test('one start a minute, then it stops after three and is reported', () => {
  const { asks, failedAt, seen } = simulate({ minutes: 24 * 60, answers: () => false, start: () => 'failed: Missing X server' });

  assert.deepEqual(asks, [0, MIN, 2 * MIN], 'no start every five minutes for hours');
  assert.equal(failedAt, 2 * MIN);
  assert.equal(seen.why, 'could not start it in 3 tries: Missing X server');
  let one = ask(sharedBrowserSeen(sharedBrowserFirst(), false, NOW), failed('Missing X server'), NOW);

  assert.ok(!sharedBrowserMayAsk(one, NOW + SHARED_BROWSER_START_EVERY_MS - 1));
  assert.deepEqual([one.state, one.why], ['starting', 'starting it again, the last start failed: Missing X server']);
  one = sharedBrowserSeen(one, true, NOW + MIN);
  assert.deepEqual([one.state, one.why], ['answering', '']);
});

test('review 2: a browser that never starts is reported though its probes restart the container before each third try', () => {
  // A container lives about two minutes (its startup probe), then waits out the kubelet's back-off, 10 s to 5 minutes.
  const spans = [];

  for (let at = 0, wait = 10_000; at < 180 * MIN; wait = Math.min(wait * 2, 5 * MIN)) {
    spans.push([at, at + 125_000]);
    at += 125_000 + wait;
  }
  const runs = (t) => spans.find(([a, b]) => t >= a && t < b);
  const pod = (t) => (!runs(t) ? 'no-pod' : t - runs(t)[0] < 2 * MIN ? 'booting' : '');
  const { failedAt, states } = simulate({ minutes: 180, answers: () => false, pod });

  assert.ok(failedAt <= SHARED_BROWSER_SILENT_MS + SHARED_BROWSER_LOOK_MS, `reported at ${ failedAt / MIN } minutes`);
  assert.ok(states.filter((s) => s.t >= failedAt).every((s) => s.state === 'failed'), 'and it stays reported through every restart');
  assert.ok(new Set(states.filter((s) => s.t >= failedAt).map((s) => s.why)).size <= 2, 'in the same words, not a new item each minute');
  assert.equal(sharedBrowserService(simulate({ minutes: 10, answers: () => false, pod }).seen).state, 'down', 'which is what rings the bell');
});

test('review 3: a Chromium that answers and quits keeps the pace and the stop; only two steady minutes forget them', () => {
  // Each start answers for ten seconds: the 40 starts in 10 minutes of the review.
  let upUntil = -1;
  const { asks, seen } = simulate({
    minutes: 30,
    answers: (t) => t < upUntil,
    start:   (t) => {
      upUntil = t + 10_000;

      return 'started';
    },
  });

  assert.equal(asks.length, 3);
  assert.ok(asks.every((t, i) => !i || t - asks[i - 1] >= MIN));
  assert.deepEqual([seen.state, seen.why], ['failed', 'could not start it in 3 tries: Chromium answered, then quit']);

  const once = sharedBrowserSeen(sharedBrowserFirst(), false, NOW);
  const up = ask(once, 'started', NOW);

  assert.equal(up.starts, 1);
  assert.equal(sharedBrowserSeen(up, true, NOW + SHARED_BROWSER_STEADY_MS - 1).starts, 1);
  const steady = sharedBrowserSeen(up, true, NOW + SHARED_BROWSER_STEADY_MS);

  assert.deepEqual([steady.starts, steady.downMs, steady.state], [0, 0, 'answering']);
  assert.ok(sharedBrowserMayAsk(sharedBrowserSeen(steady, false, NOW + 5 * MIN), NOW + 5 * MIN), 'the next time it goes, at once');
});

test('a running but silent Chromium is never counted as a start, and is reported for a restart after five minutes', () => {
  const { failedAt, seen } = simulate({ minutes: 10, answers: () => false, start: () => 'running' });

  assert.deepEqual([failedAt, seen.starts], [SHARED_BROWSER_SILENT_MS, 0]);
  assert.match(seen.why, /running but has not answered for 5 minutes; its pod needs a restart/);
});

// ── Its pod, before anything is run in it ─────────────────────────────────────────────────────

const podOf = (state, more = {}) => ({ metadata: { name: 'github-browser-1' }, status: { phase: 'Pending', containerStatuses: [{ name: 'github-browser', restartCount: 0, state, ...more }] } });
const running = (agoMs) => ({ ...podOf({ running: { startedAt: new Date(NOW - agoMs).toISOString() } }), status: { ...podOf({ running: { startedAt: new Date(NOW - agoMs).toISOString() } }).status, phase: 'Running' } });

test('review 6: a browser still being downloaded or first started is never reported, however long it takes', () => {
  const pulling = sharedBrowserPod([podOf({ waiting: { reason: 'ContainerCreating' } })], NOW);

  assert.deepEqual([pulling.said, pulling.why], ['installing', 'its image is downloading, or its pod is starting']);
  assert.deepEqual([sharedBrowserPod([podOf({ waiting: { reason: 'ImagePullBackOff' } })], NOW)].map((p) => [p.said, p.why]), [['installing', 'its pod has not started yet: ImagePullBackOff']], 'the setup row says when a pull has failed');
  const { states, seen } = simulate({ minutes: 40, answers: () => false, pod: () => 'installing' });

  assert.ok(states.every((s) => s.state === 'starting'));
  assert.equal(seen.downMs, 0, 'and its time is not counted against the start that follows');

  const installing = ask(sharedBrowserSeen(sharedBrowserFirst(), false, NOW), pulling, NOW);

  assert.equal(sharedBrowserService(installing).state, 'starting');
  assert.equal(sharedBrowserService(ask(installing, { said: 'absent' }, NOW)).state, 'unknown', 'one that is not installed is not drawn at all');
  // A page that reads the download itself rings no bell either, whatever health says.
  const health = { services: [{ id: 'shared-browser', label: 'Shared browser', state: 'down', reason: 'x' }] };
  const row = { id: 'browser', label: 'Shared browser', status: 'running', resourceLabel: 'deployment/github-browser' };
  const bell = (one) => inboxItems({ install: { checked: true, phase: 'ready', devApiReachable: true, steps: [one] }, health, now: NOW }).map((i) => i.id);

  assert.deepEqual(bell({ ...row, downloading: { pulling: true } }), []);
  assert.deepEqual(bell(row), ['shared-browser'], 'a pod that only never gets Ready does');
});

test('its pod: booting for two minutes, asked after that, and time without one counts once its container has run', () => {
  assert.deepEqual([sharedBrowserPod([running(MIN)], NOW).said, sharedBrowserPod([running(2 * MIN)], NOW).said], ['booting', '']);
  assert.equal(sharedBrowserPod([running(2 * MIN)], NOW).name, 'github-browser-1');
  assert.equal(sharedBrowserPod([], NOW).said, 'no-pod');
  assert.equal(sharedBrowserPod([podOf({ waiting: { reason: 'CrashLoopBackOff' } }, { restartCount: 4 })], NOW).said, 'no-pod');
  const unscheduled = podOf({});

  unscheduled.status.conditions = [{ type: 'PodScheduled', status: 'False' }];
  assert.equal(sharedBrowserPod([unscheduled], NOW).said, 'no-pod', 'a node without room is not a download');
  assert.equal(sharedBrowserPod([{ ...running(9 * MIN), metadata: { name: 'old', deletionTimestamp: 'x' } }, podOf({ waiting: { reason: 'ContainerCreating' } })], NOW).said, 'installing', 'the one that replaces it');
  assert.match(simulate({ minutes: 6, answers: () => false, pod: () => 'no-pod' }).seen.why, /its pod has not run for 5 minutes/);
});

test('dev-api: every process looks, only the lease holder starts and never past the third, and "started" is logged from the command\'s answer', () => {
  const server = read('dev-api/server.mjs');

  assert.match(server, /if \(pod\.said \|\| !auto\.holder \|\| sharedBrowserHeld\.seen\.starts >= SHARED_BROWSER_STARTS_MAX\) \{\n\s+return/);
  assert.match(server, /starting its Chromium again: \$\{ answer\.said \}/);
  assert.match(server, /if \(!answers && sharedBrowserMayAsk\(sharedBrowserHeld\.seen, Date\.now\(\)\)\) \{/);
  assert.match(server, /^ {2}sharedBrowserClock\(\);$/m);
  assert.match(server, /browser: +sharedBrowserHeld\.seen,/);
  assert.doesNotMatch(server, /BROWSER_RELAUNCH|browserRelaunch/);
});

// ── What is said of it ────────────────────────────────────────────────────────────────────────

const healthOf = (browser) => systemHealthOf({ deployments: [], pods: [], browser });
const down = { ...sharedBrowserFirst(), state: 'failed', why: 'could not start it in 3 tries: Missing X server' };
const starting = { ...sharedBrowserFirst(), state: 'starting', why: 'starting it again' };
const up = { ...sharedBrowserFirst(), state: 'answering' };

test('health has the browser\'s three states, counts only a reported one, and says unknown before the first look', () => {
  assert.deepEqual([up, starting, down].map((b) => sharedBrowserService(b).state), ['ready', 'starting', 'down']);
  assert.equal(sharedBrowserOf(healthOf(down)).reason, 'could not start it in 3 tries: Missing X server');
  assert.equal(healthOf(down).attention, healthOf(up).attention + 1);
  assert.equal(healthOf(starting).attention, healthOf(up).attention);
  assert.equal(sharedBrowserService(undefined).state, 'unknown');
  assert.equal(sharedBrowserOf(healthOf(undefined)), null);
});

test('the footer, the setup page\'s row and the bell say it', () => {
  // The footer's list (2026-12-20, footer-status.mjs): no word while it answers, its soft green disc says so.
  assert.deepEqual([up, starting, down].map((b) => browserStatus(healthOf(b)).word), ['', 'Starting', 'Not answering']);
  assert.deepEqual([up, starting, down].map((b) => browserStatus(healthOf(b)).tone), ['done', 'waiting', 'error']);
  assert.equal(browserStatus(healthOf(down)).detail, 'could not start it in 3 tries: Missing X server', 'why, as the row\'s detail line');
  assert.equal(browserStatus(null), null, 'nothing before dev-api has said');
  assert.doesNotMatch(read('pages/DevShell.vue'), /SharedBrowserStatus/, 'one item for it and the Ranchers, drawn by the sidebar');

  const row = { id: 'browser', status: 'ready', resourceLabel: 'deployment/github-browser', startedAt: 5 };

  assert.equal(sharedBrowserRow(row, healthOf(up)).said, 'Ready · answering');
  assert.deepEqual([sharedBrowserRow(row, healthOf(starting)).status, sharedBrowserRow(row, healthOf(starting)).said], ['running', 'Not answering · starting it again']);
  assert.equal(sharedBrowserRow(row, healthOf(down)).status, 'failed');
  assert.equal(sharedBrowserRow(row, healthOf(down)).failure.what, 'Workbench could not start it in 3 tries: Missing X server.');
  const coming = { ...row, status: 'running', downloading: { pulling: true } };

  assert.equal(sharedBrowserRow({ ...row, status: 'running' }, healthOf(down)).status, 'failed', 'a pod its probes never let be Ready');
  assert.match(sharedBrowserRow(row, healthOf({ ...down, why: 'a Chromium without the debugging port is running' })).failure.fix, /^Close that Chromium/);

  assert.equal(sharedBrowserRow(coming, healthOf(down)), coming, 'a download keeps the install\'s own words');
  assert.equal(sharedBrowserRow({ id: 'agent', status: 'ready' }, healthOf(down)).status, 'ready');

  const install = (steps = []) => ({ checked: true, phase: 'ready', devApiReachable: true, steps });
  const health = { services: [sharedBrowserService(down)] };
  const [item] = inboxItems({ install: install(), health, now: NOW });

  assert.deepEqual([item.id, item.group, item.action.id], ['shared-browser', 'blocking', 'setup']);
  assert.ok(item.title.length <= 120, `${ item.title.length }`);
  assert.deepEqual(inboxItems({ install: install(), health: { services: [sharedBrowserService(starting)] }, now: NOW }), [], 'not while it is being started');
  assert.deepEqual(inboxItems({ install: install([{ id: 'browser', label: 'Shared browser', status: 'failed' }]), health, now: NOW }).map((i) => i.id), ['setup-browser'], 'once, when its row failed too');
});

// ── The Deployment ────────────────────────────────────────────────────────────────────────────

const CLI = /const GITHUB_BROWSER_CHROME_CLI = '([^']+)'/.exec(read('api-bootstrap.ts'))[1];
const want = { name: 'github-browser', chromeCli: CLI };
const old = () => ({
  metadata: { name: 'github-browser', resourceVersion: '7', labels: { app: 'github-browser' } },
  spec:     {
    replicas: 1,
    strategy: { type: 'Recreate' },
    template: {
      spec: {
        containers: [{
          name: 'github-browser', image: 'an-older-image', env: [{ name: 'PUID', value: '1000' }, { name: 'CHROME_CLI', value: 'https://github.com/ --remote-debugging-port=9222' }], volumeMounts: [{ name: 'config', mountPath: '/config' }],
        }],
      },
    },
  },
});

test('the Deployment the installer writes has the probes and keeps Chromium alive without windows', () => {
  const { livenessProbe, startupProbe } = SHARED_BROWSER_PROBES;

  assert.match(CLI, / --keep-alive-for-test$/);
  assert.deepEqual(livenessProbe.exec.command, ['curl', '-sf', '-m', '5', '-o', '/dev/null', 'http://127.0.0.1:9222/json/version']);
  assert.deepEqual([livenessProbe.periodSeconds, livenessProbe.failureThreshold], [30, 4]);
  assert.ok(livenessProbe.timeoutSeconds > 5, 'curl gives up before the probe does');
  assert.equal(startupProbe.periodSeconds * startupProbe.failureThreshold, 120, 'two minutes to start in');
  assert.match(read('api-bootstrap.ts'), /image: GITHUB_BROWSER_IMAGE,[\s\S]{0,1200}\.\.\.SHARED_BROWSER_PROBES,\n\s+ports: \[/);
});

test('an existing Deployment gets the probes and the flags once, and keeps everything else', () => {
  const was = old();
  const next = sharedBrowserDeploymentNext(was, want);
  const container = next.spec.template.spec.containers[0];

  assert.deepEqual(container.livenessProbe, SHARED_BROWSER_PROBES.livenessProbe);
  assert.deepEqual(container.startupProbe, SHARED_BROWSER_PROBES.startupProbe);
  assert.deepEqual(container.env, [{ name: 'PUID', value: '1000' }, { name: 'CHROME_CLI', value: CLI }]);
  assert.equal(container.image, 'an-older-image', 'the image it has');
  assert.deepEqual([next.spec.strategy, next.metadata, container.volumeMounts], [was.spec.strategy, was.metadata, was.spec.template.spec.containers[0].volumeMounts]);
  assert.deepEqual(was, old(), 'what was read is not changed');
  // As the apiserver answers it, with defaults of its own beside ours.
  container.livenessProbe = { ...container.livenessProbe, terminationGracePeriodSeconds: 30 };
  assert.equal(sharedBrowserDeploymentNext(next, want), null, 'current: never written again');
  assert.equal(sharedBrowserDeploymentNext(null, want), null);
});

test('its pod is replaced only while nobody is using the browser; what could not be read counts as in use', () => {
  const ago = (ms) => new Date(NOW - ms).toISOString();
  const home = { url: 'https://github.com/' };
  const context = (used, more = {}) => ({ reachable: true, others: [], shared: [home], contexts: [{ workspace: 'lte-pr-1', live: true, used }], ...more });
  const idle = [{ workspace: 'lte-pr-1', state: 'idle' }];
  const using = (browser, conversations = idle) => sharedBrowserInUse({ browser, conversations, now: NOW });

  assert.equal(using(context(ago(SHARED_BROWSER_QUIET_MS))), '');
  assert.equal(using(context(ago(MIN))), 'lte-pr-1 is using it');
  assert.equal(using(context(ago(60 * MIN)), [{ workspace: 'lte-pr-1', state: 'working' }]), 'lte-pr-1 is using it', 'a review still running, whenever it last connected');
  assert.equal(using(context(ago(60 * MIN)), [{ workspace: 'lte-pr-2', state: 'working' }]), '');
  assert.match(using(context(ago(60 * MIN), { others: [{ id: 'A', tabs: [] }] })), /sign-in/);

  // Review 4: a working review, its context used 30 s ago, and one read that failed came back as free.
  assert.match(using(context(ago(30_000), { reachable: false }), [{ workspace: 'lte-pr-1', state: 'working' }]), /could not be read/);
  assert.match(using({ reachable: false, contexts: [], shared: [], others: [] }), /could not be read/);
  assert.match(using(null), /could not be read/);
  assert.match(using(context(ago(60 * MIN)), null), /could not be read/);

  // Review 5: dev-api's upload, a script that fell back to the default context, and a person signing in.
  const tabs = (...urls) => using(context(ago(60 * MIN), { shared: urls.map((url) => ({ url })) }));

  assert.equal(tabs('https://github.com/', 'https://github.com/rancher/dashboard/pull/1'), 'a tab is open in it');
  assert.equal(tabs('https://github.com/', 'about:blank'), 'a tab is open in it');
  assert.equal(tabs('https://github.com/', 'https://github.com/'), 'a tab is open in it', 'one of them is the keeper');
  assert.equal(tabs('https://github.com/login'), 'a tab is open in it');
  assert.equal(tabs('https://github.com/'), '');
  assert.equal(tabs(), '');
});

test('review 4: two reads in a row, a minute apart, both have to find it idle', () => {
  const first = sharedBrowserTurn({ using: '', quietAt: 0, now: NOW });

  assert.deepEqual(first, { replace: false, quietAt: NOW, waitMs: SHARED_BROWSER_CONFIRM_MS });
  assert.equal(SHARED_BROWSER_CONFIRM_MS, MIN);
  assert.deepEqual(sharedBrowserTurn({ using: '', quietAt: NOW, now: NOW + 20_000 }), { replace: false, quietAt: NOW, waitMs: 40_000 }, 'a Retry setup in between is not the second read');
  assert.equal(sharedBrowserTurn({ using: '', quietAt: NOW, now: NOW + MIN }).replace, true);
  const busy = sharedBrowserTurn({ using: 'lte-pr-1 is using it', quietAt: NOW, now: NOW + MIN });

  assert.deepEqual(busy, { replace: false, quietAt: 0, waitMs: SHARED_BROWSER_RETRY_MS });
  assert.equal(sharedBrowserTurn({ using: '', quietAt: busy.quietAt, now: NOW + 6 * MIN }).replace, false, 'begun again after a busy one');
  assert.equal(sharedBrowserTurn({ using: '', quietAt: NOW, now: NOW + 30 * MIN }).replace, false, 'and by a tab that slept');

  const body = read('api-bootstrap.ts').split('async function ensureGithubBrowserCurrent(')[1].split('\n}\n')[0];

  assert.match(body, /laterThan\(stamped, OUR_VERSION\) && !pinnedHere\(\)/, 'a later release\'s is left alone');
  assert.match(body, /githubBrowserQuietAt = turn\.quietAt;\n\s+if \(!turn\.replace\) \{[\s\S]*?return;\n {2}\}\n {2}try \{\n\s+await devFetch\(path, \{ method: 'PUT'/, 'nothing between the second read and the write');
});

test('review 7: every agent is told what ends it, and that disconnecting does not', () => {
  const note = read('agent-seed/CLAUDE.dev.md');

  assert.match(note, /Never send CDP `Browser\.close`, and never close its `github\.com` tab or its last window\./);
  assert.match(note, /Playwright's `browser\.close\(\)` on a browser from `connectOverCDP` only disconnects/);
  assert.doesNotMatch(note, /Never call `browser\.close\(\)`/);
});
