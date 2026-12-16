// The shared browser kept up: whether its Chromium answers, the command that starts it again, how often that may be
// tried, and what GET /system/health says of it meanwhile.
//
// On 2026-12-15 Chromium ended with its last window at 10:00 UTC and nobody was told for five hours, while dev-api
// started it again 57 times. Each start dropped the image's PIXELFLUX_WAYLAND, so Chromium looked for an X server that
// image does not run and quit within a second, and "started" was logged without asking CDP. So the command here keeps
// the image's setting, answers "started" only once CDP does, and says Chromium's own reason otherwise; and after three
// starts, or five minutes without an answer, it is reported rather than repeated.
//
// The pure half; server.mjs's sharedBrowserLook asks CDP, runs the command and publishes. Inlined into server.mjs by
// scripts/gen-dev-api.mjs: every top-level name starts with `sharedBrowser` or `SHARED_BROWSER_`.
import { serviceReadinessReason } from '../service-readiness.mjs';

/** How often the browser is asked whether it answers. */
export const SHARED_BROWSER_LOOK_MS = 15_000;

/** At most one start in this long. */
export const SHARED_BROWSER_START_EVERY_MS = 60_000;

/** This many starts without it staying up, and it is reported instead of started again. */
export const SHARED_BROWSER_STARTS_MAX = 3;

/** This long without an answer, whatever its pod did meanwhile, and it is reported. */
export const SHARED_BROWSER_SILENT_MS = 5 * 60_000;

/** It has to answer for this long before its starts and its silence are forgotten: one answer is not staying up. */
export const SHARED_BROWSER_STEADY_MS = 2 * 60_000;

/** A container younger than this is still starting its own Chromium, and a second one would break the profile. */
export const SHARED_BROWSER_BOOT_MS = 2 * 60_000;

/** How long a start waits for CDP, by the clock, and how long the exec that runs it may take in all. */
export const SHARED_BROWSER_ANSWER_S = 20;
export const SHARED_BROWSER_EXEC_MS = 50_000;

/**
 * The command that starts Chromium again, run as root in the browser's container. Its last line is the answer:
 * `answering` (it was up after all), `running` (a Chromium is there and silent), `portless` (one is there without the
 * debugging port, opened from the desktop's menu), `started` (CDP answers), `slow` (started, and not answering yet) or
 * `failed: <why>`. Any Chromium there at all is left alone, its lock too: a second one on its profile, which holds the
 * GitHub sign-in, breaks it.
 *
 * It runs the desktop's own autostart as the desktop's user, in the desktop's session, with a copy of the image's
 * wrapper that keeps the first of what Chromium says, which the wrapper throws away. `--keep-alive-for-test` is added
 * where the Deployment does not have it yet, so closing the last window no longer ends Chromium.
 */
export function sharedBrowserCommand({ home = '/config', wrapper = '/usr/bin/wrapped-chromium', dir = '/tmp/dev-browser-start', answerS = SHARED_BROWSER_ANSWER_S } = {}) {
  return [
    'up() { curl -sf -m 3 -o /dev/null http://127.0.0.1:9222/json/version; }',
    'all() { ps -C chromium -o stat= -o args= | grep -v "^Z"; }',
    'there() { [ -n "$(all)" ]; }',
    'if up; then echo answering; exit 0; fi',
    // A main process (no --type=) and no port anywhere: not ours. Children alone are one that is ending.
    'if there; then if all | grep -q -- --remote-debugging-port || ! all | grep -qv -- --type=; then echo running; else echo portless; fi; exit 0; fi',
    `rm -rf ${ dir } ${ home }/.config/chromium/Singleton*; mkdir -p ${ dir }; chmod 777 ${ dir }`,
    `sed "s#> */dev/null 2>&1#2>\\&1 | { head -c 65536 > ${ dir }/out; cat > /dev/null; }#" ${ wrapper } > ${ dir }/wrapped-chromium`,
    `if [ -s ${ dir }/wrapped-chromium ]; then chmod 755 ${ dir }/wrapped-chromium; else rm -f ${ dir }/wrapped-chromium; fi`,
    'case " $CHROME_CLI " in *" --keep-alive-for-test "*) ;; *) CHROME_CLI="$CHROME_CLI --keep-alive-for-test" ;; esac',
    `cd ${ home } && s6-setuidgid abc env -i HOME=${ home } USER=abc LANG=en_US.UTF-8 XDG_RUNTIME_DIR=${ home }/.XDG WAYLAND_DISPLAY=wayland-0 DISPLAY=:1 PIXELFLUX_WAYLAND="$PIXELFLUX_WAYLAND" PATH="${ dir }:$PATH" CHROME_CLI="$CHROME_CLI" setsid sh -c "nohup bash ${ home }/.config/labwc/autostart > /dev/null 2>&1 &"`,
    // By the clock, not by rounds: a port that accepts and stalls makes each round as long as curl's own limit.
    't0=$(date +%s)',
    `while t=$(($(date +%s)-t0)); [ $t -lt ${ answerS } ]; do sleep 1; if up; then echo started; exit 0; fi; if [ $t -ge 3 ] && ! there; then break; fi; done`,
    'if there; then echo slow; exit 0; fi',
    `echo "failed: $(grep -E "ERROR|FATAL|rror:" ${ dir }/out 2>/dev/null | tail -n 1 | cut -c1-300)"`,
  ].join('\n');
}

/** What the command answered, read: `{ said, why }`. Anything that is not one of its words is a failure. */
export function sharedBrowserAnswer(out) {
  const last = String(out || '').trim().split('\n').pop().trim();

  if (['answering', 'running', 'portless', 'started', 'slow'].includes(last)) {
    return { said: last, why: '' };
  }
  // Chromium's own prefix, "[123:456:1215/144812.1:ERROR:file.cc(12)] ", says nothing to a person.
  const why = last.replace(/^failed:\s*/, '').replace(/^\[[^\]]*\]\s*/, '').slice(0, 200);

  return { said: 'failed', why: why || (last ? 'Chromium ended and said nothing' : 'its pod did not answer the command') };
}

/**
 * What its pod says, before anything is run in it: `{ said, why, name }`, with `said` empty once its container has run
 * long enough to be asked. `installing` is a container that never ran in this pod, which is a download or a first start
 * and the setup page's row to judge; `booting` and `no-pod` are time without a browser, and count as such.
 */
export function sharedBrowserPod(pods, now) {
  const live = (pods || []).filter((p) => !p?.metadata?.deletionTimestamp && !['Failed', 'Succeeded'].includes(p?.status?.phase));
  const pod = live.find((p) => p.status?.phase === 'Running') || live[0];
  const c = (pod?.status?.containerStatuses || []).find((one) => one.name === 'github-browser');
  const startedAt = Date.parse(c?.state?.running?.startedAt || '');
  const said = (word, why = '') => ({ said: word, why, name: pod?.metadata?.name || '' });

  if (startedAt) {
    return said(now - startedAt < SHARED_BROWSER_BOOT_MS ? 'booting' : '');
  }
  const unscheduled = (pod?.status?.conditions || []).some((one) => one.type === 'PodScheduled' && one.status === 'False');

  if (!pod || unscheduled || c?.restartCount || c?.lastState?.terminated || c?.state?.terminated) {
    return said('no-pod');
  }
  const why = serviceReadinessReason([pod]);

  return said('installing', why ? `its pod has not started yet: ${ why }` : 'its image is downloading, or its pod is starting');
}

/**
 * What is known of the browser: `state` is `unknown` (not asked yet, or not installed), `answering`, `starting` (not
 * answering, being started or waited for) or `failed` (not answering, and reported). `why` is what follows "Not
 * answering" on a page. `starts` and `downMs` (how long it has not answered, in all) add up until it has answered
 * steadily, so neither a restart of its container nor a Chromium that answers and quits begins them again. `askedAt` is
 * when its pod was last asked, `said` and `last` what that answered and why the last start came to nothing, `upAt`
 * since when it answers, and `at` the last look.
 */
export function sharedBrowserFirst() {
  return {
    state: 'unknown', why: '', starts: 0, downMs: 0, askedAt: 0, said: '', last: '', upAt: 0, at: 0,
  };
}

/** Not answering: `failed` after three starts or five minutes, and `starting` until then or while it is installed. */
function sharedBrowserDown(seen) {
  const { said, last, starts } = seen;

  if (said === 'absent') {
    return { ...seen, state: 'unknown', why: '' };
  }
  if (said === 'installing') {
    return { ...seen, state: 'starting', why: last };
  }
  if (said === 'portless') {
    return { ...seen, state: 'failed', why: 'a Chromium without the debugging port is running' };
  }
  const minutes = `${ SHARED_BROWSER_SILENT_MS / 60_000 } minutes`;

  if (starts >= SHARED_BROWSER_STARTS_MAX) {
    return { ...seen, state: 'failed', why: `could not start it in ${ starts } tries: ${ last }` };
  }
  if (seen.downMs >= SHARED_BROWSER_SILENT_MS) {
    // Said once: a pod that restarts changes what it answers every minute, and the bell would take each for news.
    const kept = seen.state === 'failed' && / for \d+ minutes/.test(seen.why);
    const why = {
      running: `Chromium is running but has not answered for ${ minutes }; its pod needs a restart`, 'no-pod': `its pod has not run for ${ minutes }`, booting: `its pod keeps restarting, with no answer for ${ minutes }`,
    }[said] || `no answer for ${ minutes }${ last ? `: ${ last }` : '' }`;

    return { ...seen, state: 'failed', why: kept ? seen.why : why };
  }
  const why = {
    running: 'Chromium is running, waiting for it to answer', slow: 'Chromium was started and is slow to answer', 'no-pod': 'its pod is not running, waiting for it', booting: 'its pod is starting', failed: `starting it again, the last start failed: ${ last }`,
  }[said] || 'starting it again';

  return { ...seen, state: 'starting', why };
}

/** After a look: what it was, counted on; forgotten only once it has answered for SHARED_BROWSER_STEADY_MS. */
export function sharedBrowserSeen(was, answers, now) {
  if (answers) {
    const upAt = was.state === 'answering' ? was.upAt : now;
    const kept = (was.starts || was.downMs) && now - upAt < SHARED_BROWSER_STEADY_MS ? was : sharedBrowserFirst();

    return {
      ...kept, state: 'answering', why: '', upAt, at: now,
    };
  }
  const counts = was.at && was.state !== 'answering' && !['installing', 'absent'].includes(was.said);

  return sharedBrowserDown({
    ...was, said: was.state === 'answering' ? '' : was.said, downMs: was.downMs + (counts ? now - was.at : 0), at: now,
  });
}

/** Whether its pod may be asked now, and Chromium started: at most once a minute. */
export function sharedBrowserMayAsk(was, now) {
  return now - was.askedAt >= SHARED_BROWSER_START_EVERY_MS;
}

/** After its pod was asked, with what it or the command answered: a start counts whatever came of it. */
export function sharedBrowserAsked(was, { said, why }, now) {
  const started = ['started', 'slow', 'failed'].includes(said);
  const last = { started: 'Chromium answered, then quit', slow: 'Chromium was started and did not answer' }[said] || why || was.last;
  const next = {
    ...was, askedAt: now, said, last, starts: was.starts + (started ? 1 : 0),
  };

  return said === 'answering' || said === 'started' ? {
    ...next, state: 'answering', why: '', upAt: now,
  } : sharedBrowserDown(next);
}

/** The browser's line in GET /system/health's `services`, in the states the others use. */
export function sharedBrowserService(seen) {
  const state = { answering: 'ready', starting: 'starting', failed: 'down' }[seen?.state] || 'unknown';

  return {
    id: 'shared-browser', label: 'Shared browser', state, reason: state === 'unknown' ? 'not asked yet' : seen.why,
  };
}
