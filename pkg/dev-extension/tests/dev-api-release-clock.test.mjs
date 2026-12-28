// The ten minutes a release has to pass its checks count from installers that finished. A tab closed, or a phone that
// suspended it, just after the page loaded has rolled nothing: that release waits for another page, though not for good,
// since a release that broke its own page says nothing either, and holds up the one that would mend it.
import test from 'node:test';
import assert from 'node:assert/strict';

import { releaseVerifyNext, RELEASE_VERIFY_MS, RELEASE_VERIFY_RAN_MS } from '../dev-api/release-verify.mjs';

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
