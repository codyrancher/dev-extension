// What the page does while ui-aggregator-api is away for a moment and dev-api takes no caller it cannot name.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  uiAggDevApiReadOr, uiAggDevApiWriteOr, uiAggReadRoad, uiAggWriteOr,
} from '../ui-aggregator-write.mjs';

const OLD_TAB = 'This tab is old.';
const away = () => Object.assign(new Error('HTTP 503'), { status: 503 });
const unproven = () => Object.assign(new Error(OLD_TAB), { status: 401, unproven: true });
const failing = (make) => async() => {
  throw make();
};

/** A write whose aggregator answers each of `answers` in turn: an error to throw, or what it answered. */
function write(answers, refused = unproven) {
  const seen = { asked: 0, waits: [] };

  return {
    seen,
    made: uiAggDevApiWriteOr({
      method:        'POST',
      route:         '/strata/notes',
      viaAggregator: async() => {
        const next = answers[Math.min(seen.asked++, answers.length - 1)];

        if (next instanceof Error) {
          throw next;
        }

        return next;
      },
      viaFallback: failing(refused),
      wait:        async(ms) => seen.waits.push(ms),
    }),
  };
}

test('a write that finds the aggregator away, and dev-api refusing the other road, is held and made once it is back', async() => {
  const { made, seen } = write([away(), away(), { id: 'n1' }]);

  assert.deepEqual(await made, { id: 'n1' });
  assert.deepEqual(seen, { asked: 3, waits: [1000, 2000] });

  let asked = 0;

  assert.equal(await uiAggWriteOr({
    action:        'scale',
    name:          'one',
    viaAggregator: async() => {
      if (!asked++) {
        throw away();
      }
    },
    viaFallback: failing(unproven),
    wait:        async() => {},
  }), 'ui-aggregator-api');
});

test('still away after that, it says so, as a service that is not answering and never as an old tab', async() => {
  const { made, seen } = write([away()]);

  await assert.rejects(made, (e) => e.status === 503 && /restarting/.test(e.message) && e.message !== OLD_TAB);
  assert.equal(seen.asked, 4);
});

test('any other refusal is shown at once: no aggregator here at all, or a 401 dev-api gave for its own reason', async() => {
  const none = write([Object.assign(new Error('HTTP 404'), { status: 404 })]);

  await assert.rejects(none.made, (e) => e.status === 401 && e.message === OLD_TAB);
  const other = write([away()], () => Object.assign(new Error('Bad credentials'), { status: 401 }));

  await assert.rejects(other.made, (e) => e.status === 401 && e.message === 'Bad credentials');
  assert.deepEqual([none.seen.waits, other.seen.waits], [[], []]);
});

test('a read says it at once, with no wait', async() => {
  Object.assign(uiAggReadRoad, { state: 'aggregator', why: '' });
  await assert.rejects(uiAggDevApiReadOr({ route: '/registrar', viaAggregator: failing(away), viaFallback: failing(unproven) }), (e) => e.status === 503 && /restarting/.test(e.message));
});
