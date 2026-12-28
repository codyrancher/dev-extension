// A schedule's minute passed over, and events put to no automation, are lost for good: nothing asks about them again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cronDueAt, triggersOfDef } from '../dev-api/automation-rules.mjs';

const server = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../dev-api/server.mjs'), 'utf8');
const slice = (name) => {
  const at = server.indexOf(`async function ${ name }(`);

  assert.ok(at > 0, name);

  return server.slice(at, server.indexOf('\n}\n', at) + 2);
};

/** cronAutoTick at the times it is given; what it started, by the automation's name. */
function schedules() {
  const started = [];
  const auto = { cronSlot: '', state: { cron: {} } };
  let at = 0;
  const Clock = class extends Date {
    constructor(...args) {
      super(...(args.length ? args : [at]));
    }
  };
  const late = /const CRON_LATE_MS = ([\d_ *]+);/.exec(server)?.[1] || '0';
  const tick = new Function('auto', 'Date', 'triggersOfDef', 'cronDueAt', 'autoSaveState', 'newAutoRun', 'startAutoRun', `const CRON_LATE_MS = ${ late };\n${ slice('cronAutoTick') }\nreturn cronAutoTick;`)(
    auto, Clock, triggersOfDef, cronDueAt, () => {}, (def) => def, async(def) => started.push(def.name));

  return {
    started,
    look: (time, defs) => {
      at = Date.parse(time);

      return tick(defs);
    },
  };
}

const daily = (name, cron, more = {}) => ({ name, triggers: [{ type: 'cron', cron }], ...more });

test('a minute no look was in is asked about by the next one, once', async() => {
  const s = schedules();
  const defs = [daily('nine', '0 9 * * *'), daily('off', '0 9 * * *', { enabled: false }), daily('each', '* * * * *'), daily('ten', '0 10 * * *')];

  await s.look('2026-12-27T08:59:58Z', defs);
  assert.deepEqual(s.started, ['each']);
  // The tick then waited three minutes for GitHub.
  await s.look('2026-12-27T09:02:10Z', defs);
  assert.deepEqual(s.started, ['each', 'nine', 'each'], 'nine is late rather than missed, and each runs once and not three times');
  await s.look('2026-12-27T09:02:40Z', defs);
  await s.look('2026-12-27T09:03:05Z', defs);
  assert.deepEqual(s.started, ['each', 'nine', 'each', 'each'], 'and not again');
});

test('a start asks about its own minute only, and a long gap about the last quarter of an hour', async() => {
  const s = schedules();
  const defs = [daily('nine', '0 9 * * *')];

  await s.look('2026-12-27T09:01:00Z', defs);
  assert.deepEqual(s.started, []);
  await s.look('2026-12-28T09:16:00Z', defs);
  assert.deepEqual(s.started, [], 'sixteen minutes late is too late');
  await s.look('2026-12-28T09:17:00Z', defs);
  await s.look('2026-12-29T09:15:00Z', defs);
  assert.deepEqual(s.started, ['nine']);
});

test('the definitions last read stand while the apiserver does not answer, except for who must have them now', async() => {
  const auto = { defs: { at: 0, list: [], version: -1 } };
  let answers = true;
  const defs = new Function('kube', 'auto', 'k8s', 'people', 'partsPerson', 'NAMESPACE', 'AUTOMATION_RE', 'withoutReviewAction', `${ slice('automationDefs') }\nreturn automationDefs;`)(
    { list: () => null, version: () => 0 }, auto, async() => {
      if (!answers) {
        throw Object.assign(new Error('no answer'), { status: 503 });
      }

      return { items: [{ metadata: { namespace: 'ns' }, data: { 'agent.json': '{"name":"one"}' } }] };
    }, { scope: () => null }, () => null, 'ns', /^[a-z]+$/, (def) => def);

  answers = false;
  await assert.rejects(defs(), /no answer/, 'never read: nothing to stand on');
  answers = true;
  assert.deepEqual(await defs(), [{ name: 'one' }]);
  answers = false;
  auto.defs.at -= 60_000;
  assert.deepEqual(await defs(), [{ name: 'one' }]);
  await assert.rejects(defs(true), /no answer/);
});

test('a watched resource\'s type that cannot be asked about keeps what it resolved to, and one that is gone does not', async() => {
  const types = new Map();
  let fails = null;
  const resolve = new Function('resourceWatch', 'k8s', `${ slice('resolveResourceType') }\nreturn resolveResourceType;`)({ types }, async(at) => {
    if (fails) {
      throw fails;
    }

    return at === '/apis/a.io' ? { preferredVersion: { groupVersion: 'a.io/v1' } } : { resources: [{ name: 'things', singularName: 'thing', namespaced: true }] };
  });
  const later = (ms) => {
    types.get('a.io.thing').at -= ms;
  };

  assert.equal((await resolve('a.io.thing')).path, '/apis/a.io/v1/things');
  later(10 * 60_000);
  fails = Object.assign(new Error('no answer'), { status: 503 });
  assert.equal((await resolve('a.io.thing')).path, '/apis/a.io/v1/things', 'the watch goes on');
  later(60_000);
  fails = Object.assign(new Error('not found'), { status: 404 });
  const gone = await resolve('a.io.thing');

  assert.deepEqual([gone.path, gone.error], [undefined, 'not found'], 'asked again a minute later, and believed');
});
