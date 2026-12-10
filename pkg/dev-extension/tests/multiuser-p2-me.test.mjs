// Multi-user phase 2's GET /me and GET /me/owner (P2.2; designs/multi-user/phase2-plan.md 2.1 and 2.2), and the
// health fields Finish and the bell read (P2.3): server.mjs's own functions, sliced out as they ship.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { heldFor } from '../dev-api/hub-pace.mjs';
import {
  systemHealthPeople, systemHealthOf, systemHealthUnfinished, SYSTEM_HEALTH_FINISH,
} from '../dev-api/system-health.mjs';
import { personIdOf } from '../person-id.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');
const A = 'local---u-a';
const C = 'local---u-c';

function slice(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = server.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `server.mjs has no ${ name }`);

  return server.slice(start, end + 2);
}

/** A top-level `const` of server.mjs, from its line to the `});` that closes it. */
function constant(name) {
  const start = server.indexOf(`\nconst ${ name } = `) + 1;
  const end = server.indexOf('\n});\n', start);

  assert.ok(start > 0 && end > start, `server.mjs has no ${ name }`);

  return server.slice(start, end + 5);
}

function built(stubs, code, names) {
  const keys = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...keys, `${ code }\nreturn { ${ names.join(', ') } };`)(...keys.map((k) => stubs[k]));
}

/** The registry's list after Finish applied its first `k` steps, in its order, beside a phase 1 migration. */
const FINISHED_AFTER = (k) => [{ name: 'preview-sources', applied: true }, ...SYSTEM_HEALTH_FINISH.map((name, i) => ({ name, applied: i < k }))];

/**
 * GET /me over a cluster of records: `records` by owner, `agent` the record naming the agent pod (or null), `adopted`
 * whether person-adopt has applied, `nothing` whether there is nothing to adopt, `registry` the registry's list (each
 * of Finish's migrations applied when not given; null when it cannot be read).
 */
function me({
  records, agent = null, adopted = false, nothing = false, adoptSetup = false, registry = FINISHED_AFTER(5),
}) {
  const users = {
    items: [
      { metadata: { name: 'u-a' }, displayName: 'Ana' }, { metadata: { name: 'u-c' }, username: 'cyd' }, { metadata: { name: 'u-x' } },
    ],
  };

  return built({
    personOf:      async(req) => records[req.who] || null,
    personIdOf,
    failure:       (status, message) => Object.assign(new Error(message), { status }),
    meUsers:       { get: async() => users },
    meNothingHeld: { get: async() => nothing },
    migrations:    { get: async() => ({ body: { setup: adoptSetup } }) },
    people:        { adopted: async() => adopted, agent: async() => agent },
    systemHealthUnfinished,

    personFinishRegistry: { get: async() => registry },
  }, [slice('meNameOf'), slice('personMigrationsOpen'), slice('meAnswer')].join('\n'), ['meAnswer']).meAnswer;
}

const recordOf = (owner, extra = {}) => ({
  owner, userId: owner.slice('local---'.length), names: [owner], agentPod: '', moved: [], ...extra,
});

test('before Finish: the legacy person is answered legacy, anyone else finish (needed or setup), with whose the agent is', async() => {
  const legacy = recordOf(A, { legacy: true, agentPod: 'dev-agents/agent' });
  const records = { [A]: legacy, [C]: recordOf(C) };
  const meAnswer = me({ records, agent: legacy });
  const a = await meAnswer({ who: A });
  const c = await meAnswer({ who: C });

  assert.equal(a.legacy, true);
  assert.equal('finish' in a, false, 'the legacy answer never has finish');
  assert.equal('agentFor' in a, false, 'their record names the agent pod');
  assert.equal(c.finish, 'needed');
  assert.equal(c.agentFor, 'Ana', 'A\'s display name, never C\'s or an id');
  assert.equal(c.name, 'cyd', 'no display name: the username');
  assert.deepEqual(Object.keys(c).sort(), ['agentFor', 'agentPod', 'finish', 'moved', 'name', 'owner', 'userId']);
  // Nothing to adopt: the setup form.
  assert.equal((await me({ records, agent: legacy, nothing: true })({ who: C })).finish, 'setup');
  // No record names the agent pod: an empty agentFor, so the page waits.
  assert.equal((await me({ records: { [C]: recordOf(C) } })({ who: C })).agentFor, '');
});

test('after Finish: neither legacy nor finish; finishedBy names who finished it, by name', async() => {
  // The rig's registry has each of Finish's migrations applied: Finish ran to its end.
  const adoptedA = recordOf(A, { agentPod: 'dev-agents/agent', moved: ['prefs'], finishedBy: C });
  const records = { [A]: adoptedA, [C]: recordOf(C) };
  const meAnswer = me({
    records, agent: adoptedA, adopted: true, adoptSetup: true,
  });
  const a = await meAnswer({ who: A });

  assert.equal('legacy' in a || 'finish' in a, false);
  assert.deepEqual(a.finishedBy, { owner: C, name: 'cyd', setup: true });
  assert.deepEqual(a.moved, ['prefs']);
  const c = await meAnswer({ who: C });

  assert.equal('finish' in c, false);
  assert.equal(c.agentFor, 'Ana');
  // Somebody who finished it themselves is told nothing.
  assert.equal('finishedBy' in await me({ records: { [A]: { ...adoptedA, finishedBy: A } }, agent: adoptedA, adopted: true })({ who: A }), false);
  // Nobody's caller is refused.
  assert.equal((await meAnswer({ who: 'nobody' }).catch((e) => e)).status, 403);
});

test('N=21, R4-M3: a Finish stopped after any of its first four steps keeps `finish`, and after all five it goes, as /system/health says', async() => {
  // After person-adopt A's record is adopted, not legacy: the card is told by `finish` alone.
  const adoptedA = recordOf(A, { agentPod: 'dev-agents/agent' });
  const records = { [A]: adoptedA, [C]: recordOf(C) };

  for (let k = 1; k <= 5; k++) {
    for (const nothing of [false, true]) {
      const meAnswer = me({
        records, agent: adoptedA, adopted: true, nothing, registry: FINISHED_AFTER(k),
      });
      const health = systemHealthPeople({ migrations: FINISHED_AFTER(k), nothingToAdopt: nothing }).update.finish;

      for (const who of [A, C]) {
        const answer = await meAnswer({ who });

        // One rule over one list: GET /me's `finish` is /system/health's `update.finish`, step by step.
        assert.equal(answer.finish || '', health, `after step ${ k }, ${ who }`);
        if (k === 5) {
          assert.equal('finish' in answer, false, `after step 5, ${ who }`);
        } else {
          assert.equal(answer.finish, nothing ? 'setup' : 'needed', `after step ${ k }, ${ who }`);
        }
        assert.equal('legacy' in answer, false);
      }
    }
  }
  // A registry that cannot be read is not finished: the card stays though /system/health cannot say.
  assert.equal((await me({
    records, agent: adoptedA, adopted: true, registry: null,
  })({ who: C })).finish, 'needed');
  assert.equal(systemHealthUnfinished(null), null);
  // The scan: meAnswer asks the registry through systemHealthUnfinished, the rule `update.finish` is read by; health's
  // input reads the same held list; a migration call forgets both.
  assert.match(slice('personMigrationsOpen'), /systemHealthUnfinished\(await personFinishRegistry\.get\(\)\) !== false/);
  assert.match(slice('meAnswer'), /\} else if \(!await people\.adopted\(\) \|\| await personMigrationsOpen\(\)\) \{/);
  assert.match(slice('healthPersons'), /const list = await personFinishRegistry\.get\(\);/);
  assert.match(slice('migrationAnswered'), /personFinishRegistry\.forget\(\);\n {2}healthPersonsHeld\.forget\(\);\n {2}systemHealth\.forget\(\);/);
  assert.match(fs.readFileSync(path.join(PKG, 'dev-api', 'system-health.mjs'), 'utf8'), /const open = systemHealthUnfinished\(migrations\) === true;/);
  // Mutations: meAnswer back to person-adopt alone (`!await people.adopted()`), and steps 1 to 4 lose `finish`; GET /me
  // or the health reading its own list (one without automation-defs), and step 4 has them disagree.
});

test('a read of /me makes no record: meAnswer writes nothing (decision 15)', () => {
  assert.doesNotMatch(slice('meAnswer'), /personEnsure|method: '(?:POST|PUT|PATCH)'|k8s\(/);
});

test('GET /me/owner is the owner alone, as text; both routes are a person\'s (class p)', () => {
  const at = server.indexOf('const meOwner = /^\\/me\\/owner$/.exec(url.pathname);');
  const handler = server.slice(at, server.indexOf('\n  }\n', at));

  assert.ok(at > 0);
  assert.match(handler, /const text = `\$\{ \(await meAnswer\(req\)\)\.owner \}\\n`;/);
  assert.match(handler, /'content-type': 'text\/plain; charset=utf-8'/);
  assert.match(server, /\['GET', \/\^\\\/me\$\/, async\(m, url, body, req\) => meAnswer\(req\), 'p'\],/);
  assert.match(server, /\{ method: 'GET', pattern: \/\^\\\/me\\\/owner\$\/, cls: 'p' \}/);
});

test('nothing to adopt is read once for two GET /me, and again after a write (pm round 3 S4)', async() => {
  const strata = fs.mkdtempSync(path.join(os.tmpdir(), 'me-'));
  let reads = 0;
  const { meNothingHeld } = built({
    heldFor,
    secretStores:    { get: async() => (reads++, { items: [] }) },
    conversationDoc: async() => ({ items: {} }),
    fs,
    path,
    STRATA_DIR:      strata,
    STRATA_STORES:   { '': 'notes.db' },
    strataDbAt:      null,
  }, constant('meNothingHeld'), ['meNothingHeld']);

  assert.equal(await meNothingHeld.get(), true);
  assert.equal(await meNothingHeld.get(), true);
  assert.equal(reads, 1);
  // The request handler forgets it on any write, before the route runs.
  const head = server.slice(server.indexOf('const server = http.createServer('), server.indexOf('const guarded = routeGuard.check(req, req.method, url.pathname);'));

  assert.match(head, /if \(req\.method !== 'GET'\) \{\n {4}meNothingHeld\.forget\(\);\n {2}\}/);
  meNothingHeld.forget();
  fs.writeFileSync(path.join(strata, 'notes.db'), '');
  assert.equal(await meNothingHeld.get().catch(() => 'read again'), 'read again', 'a notes database now: it is read');
  assert.equal(reads, 2);
});

test('the health fields: update.finish, each person\'s store readable, secretOwner, drift; each raises attention', () => {
  const open = FINISHED_AFTER(4);
  const done = FINISHED_AFTER(5);

  assert.deepEqual(systemHealthPeople({ migrations: open }).update, { finish: 'needed' });
  assert.deepEqual(systemHealthPeople({ migrations: open, nothingToAdopt: true }).update, { finish: 'setup' });
  assert.deepEqual(systemHealthPeople({ migrations: done, nothingToAdopt: true }).update, { finish: '' });
  assert.deepEqual(systemHealthPeople({ migrations: null }).update, { finish: '' }, 'unreadable: nothing claimed');
  // A phase 1 migration is not Finish's to apply: unapplied, it leaves `update.finish` alone.
  assert.deepEqual(systemHealthPeople({ migrations: [...done, { name: 'tree-relink', applied: false }] }).update, { finish: '' });
  const persons = {
    migrations: done, people: [{ owner: A, name: 'Ana', storeReadable: true }, { owner: C, name: 'cyd', storeReadable: false }], secretOwner: true, drift: ['person-docs: changed'],
  };
  const block = systemHealthPeople(persons);

  assert.deepEqual(block.people.map((p) => p.storeReadable), [true, false]);
  assert.deepEqual(block.env, { secretOwner: true });
  const quiet = systemHealthOf({ persons: { migrations: done } });
  const loud = systemHealthOf({ persons });

  assert.equal(loud.attention - quiet.attention, 2, 'C\'s store and the drift line');
  assert.deepEqual(loud.people, block.people);
  assert.deepEqual(loud.update, { finish: '' });
});

test('dev-api checks ext-api\'s read of each store where that person reads it, without counting a borrowed read', () => {
  const persons = slice('healthPersons');

  assert.match(persons, /user: reader, resourceAttributes: \{ verb: 'get', resource: 'secrets', \.\.\.attributes \}/);
  assert.match(persons, /const reader = `system:serviceaccount:\$\{ NAMESPACE \}:external-services-api`;/);
  assert.match(persons, /\(person\.moved \|\| \[\]\)\.includes\('secrets'\)/);
  assert.doesNotMatch(persons, /people\.scope\(/);
});
