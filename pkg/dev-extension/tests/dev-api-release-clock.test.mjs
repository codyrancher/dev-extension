// The ten minutes a release has to pass its checks count from installers that finished. A tab closed, or a phone that
// suspended it, just after the page loaded has rolled nothing: that release waits for another page, though not for good,
// since a release that broke its own page says nothing either, and holds up the one that would mend it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { AGENTS_API_RESTART_HOLD_MS } from '../dev-api/agents-api.mjs';
import { releaseVerifyNext, RELEASE_VERIFY_HELD_MS, RELEASE_VERIFY_MS, RELEASE_VERIFY_RAN_MS } from '../dev-api/release-verify.mjs';
import { releaseTrackRows } from '../release-track.mjs';
import { releaseUpdatesRollBlock } from '../release-updates.mjs';

const NOW = Date.parse('2026-12-20T12:00:00Z');
const ago = (ms) => new Date(NOW - ms).toISOString();
const LONG = RELEASE_VERIFY_MS + 60_000;
/** The services still run the release before: no page has rolled them. */
const facts = {
  labels: { 'dev-api': '0.3.899', 'external-services-api': '0.3.899', 'ui-aggregator-api': '0.3.899' }, devApi: [], aggregator: null, agents: null,
};
const next = (record) => releaseVerifyNext({
  release:  { state: 'verifying', version: '0.3.900' },
  record:   {
    version: '0.3.900', purpose: 'release', state: 'installed', from: '0.3.899', at: ago(2 * LONG), ...record,
  },
  facts,
  now:      NOW,
  versions: ['0.3.900', '0.3.899'],
});

test('a page that loaded the release and has not finished its installers is waited for past the ten minutes', () => {
  const { release, pin } = next({ loadedAt: ago(LONG), ranAt: '' });

  assert.equal(release.state, 'verifying');
  assert.equal(pin, null);
  assert.match(release.why, /has not finished its installers: leave it open, or reload one/);
  assert.equal(Date.parse(release.deadline), NOW - LONG + RELEASE_VERIFY_RAN_MS + RELEASE_VERIFY_MS, 'the longest it can take, for Settings to say');
});

test('a tab that never comes back does not keep a bad release in place', () => {
  const checking = next({ loadedAt: ago(RELEASE_VERIFY_RAN_MS + 60_000), ranAt: '' });

  assert.equal(checking.release.state, 'verifying');
  assert.match(checking.release.why, /^Checking 0\.3\.900/, 'its ten minutes have started');
  const back = next({ loadedAt: ago(RELEASE_VERIFY_RAN_MS + LONG), ranAt: '' });

  assert.equal(back.release.state, 'rolling-back');
  assert.equal(back.pin.pin, '0.3.899');
  assert.equal(next({ loadedAt: '', at: ago(RELEASE_VERIFY_RAN_MS + LONG) }).release.state, 'verifying', 'one no page has loaded is still waiting');
});

test('what the page could not do is in the reason it was taken back for', () => {
  assert.match(next({ loadedAt: ago(LONG), ranAt: ago(LONG), why: 'Agent pod failed: HTTP 500' }).pin.reason, /; its page said: Agent pod failed: HTTP 500$/);
});

test('finished installers start the ten minutes, however long before them the page loaded', () => {
  assert.equal(next({ loadedAt: ago(LONG), ranAt: ago(60_000) }).release.state, 'verifying');
  const late = next({ loadedAt: ago(2 * LONG), ranAt: ago(LONG) });

  assert.equal(late.release.state, 'rolling-back');
  assert.equal(late.pin.pin, '0.3.899');
});

test('a record an older page wrote, with `loadedAt` alone, is judged from that as before', () => {
  assert.equal(next({ loadedAt: ago(LONG) }).release.state, 'rolling-back');
  assert.equal(next({ loadedAt: ago(60_000) }).release.state, 'verifying');
  assert.equal(next({ loadedAt: '' }).release.state, 'verifying');
});

// ── V45: agents-api's restart is held for the replies it would cut, by a clock of its own ────────────────────────────

const REPLIES = { since: ago(0), busy: 5, until: ago(-AGENTS_API_RESTART_HOLD_MS) };
/** Everything of the release is in but the seed, which agents-api takes once it restarts. `more` is what else is so. */
const waiting = (seed, more = {}) => ({
  labels: Object.fromEntries(Object.keys(facts.labels).map((name) => [name, '0.3.900'])), devApi: [{ pod: 'dev-api-1', ready: true, release: '0.3.900' }], aggregator: { ready: true, release: '0.3.900' }, seed: { ok: true, seed: 'stale 1 2', sum: { loaded: 'b2', held: 'b2' }, ...seed }, ...more,
});
/** Every look at the release from its installers' end, `every` ms apart: what `factsAt` finds, till it settles. */
function looks(factsAt, every = 15_000) {
  let release = { state: 'verifying', version: '0.3.900' };
  const seen = [];

  for (let ms = every; ms < 60 * 60_000; ms += every) {
    const step = releaseVerifyNext({
      release, record: { version: '0.3.900', purpose: 'release', state: 'installed', from: '0.3.899', loadedAt: ago(0), ranAt: ago(0) }, facts: factsAt(ms), now: NOW + ms, versions: ['0.3.900', '0.3.899'],
    });

    release = { ...release, ...step.release };
    seen.push(release);
    if (release.state !== 'verifying') {
      return { release, seen, ms };
    }
  }

  return { release, seen, ms: Infinity };
}

test('a reply that runs for the whole hold does not take a healthy release back: held, restarting, then verified', () => {
  // As 0.3.1070 went: the hold begins 49 s after the checks, runs its ten minutes, and agents-api is a minute coming back.
  const holds = 49_000;
  const ends = holds + AGENTS_API_RESTART_HOLD_MS;
  const { release, seen } = looks((ms) => waiting(ms < holds ? {} : ms < ends ? { held: REPLIES } : ms < ends + 60_000 ? { ok: false } : { seed: 'abc' }));

  assert.ok(ends > RELEASE_VERIFY_MS, 'the hold ends after the checks\' own ten minutes');
  assert.equal(release.state, 'verified');
  assert.match(seen[10].why, /^Waiting for 5 replies to finish before the chat service restarts\. Checking 0\.3\.900: 3 of 4 pass/);
  assert.equal(seen.some((r) => /failed/.test(r.why)), false);
});

test('one that never comes back is still taken back, and the reason says how long it was given', () => {
  const { release, ms } = looks((at) => waiting(at < AGENTS_API_RESTART_HOLD_MS ? { held: REPLIES } : {}));

  assert.equal(release.state, 'rolling-back');
  assert.equal(ms, RELEASE_VERIFY_MS + RELEASE_VERIFY_HELD_MS);
  assert.match(release.rollback.reason, /failed its checks within 25 minutes: seed/);
  assert.equal(release.held, false, 'the release gone back to has a clock of its own');
});

test('a hold gives no time to a release whose other checks fail, and takes none away for one look that found a service busy', () => {
  const broken = looks(() => waiting({ held: REPLIES }, { aggregator: { ready: false } }));

  assert.deepEqual([broken.release.state, broken.ms], ['rolling-back', RELEASE_VERIFY_MS]);
  const blip = looks((ms) => waiting(ms < 12 * 60_000 ? { held: REPLIES } : { seed: 'abc' }, ms === 11 * 60_000 ? { devApi: [] } : {}));

  assert.equal(blip.release.state, 'verified');
});

test('where there is no runner, the update\'s row says what it waits for, and is not called late', () => {
  const verify = (held) => ({ version: '0.3.900', rows: releaseTrackRows('0.3.900', waiting({ held }), {}, NOW) });
  const agent = (held) => releaseUpdatesRollBlock({ verify: verify(held), record: { loadedAt: ago(5 * 60_000) }, version: '0.3.900', now: NOW }).rows.find((r) => r.id === 'agent');

  assert.deepEqual([agent(REPLIES).status, agent(REPLIES).words], ['running', 'Waiting for 5 replies to finish before the chat service restarts · 5 min']);
  assert.match(agent({ ...REPLIES, busy: null }).words, /^Waiting for any running replies to finish/);
  assert.match(agent({ ...REPLIES, busy: 1 }).words, /^Waiting for 1 reply to finish/);
  assert.equal(agent(null).status, 'slow');
});

test('dev-api tells the checks of the hold', () => {
  const server = fs.readFileSync(new URL('../dev-api/server.mjs', import.meta.url), 'utf8');

  assert.match(server.slice(server.indexOf('async function releaseVerifyFacts()')).split('\n}')[0], /held: agents\?\.restartHeld \|\| null/);
});
