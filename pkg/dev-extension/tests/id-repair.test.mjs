// Surprise 9's repair (seed/id-repair.mjs): id files that name a session another conversation's also names are put
// back from the conversation's own hook record, and only from that; what nothing decides is left as it is and said.
// The two cases the verifier found are the fixtures, with neutral names and sessions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { applyIdRepairs, hookSession, planIdRepairs } from '../seed/id-repair.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'seed', 'id-repair.mjs');
const S = (n) => `${ String(n).repeat(8) }-0000-4000-8000-00000000000${ n }`;

/** A sessions folder: `convs` is `{ id: { id, adapter, events: [session...], state } }`. */
function sessionsDir(t, convs) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'id-repair-'));

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [id, c] of Object.entries(convs)) {
    fs.writeFileSync(path.join(dir, `${ id }.id`), `${ c.id }\n`, { mode: 0o644 });
    if (c.adapter) {
      fs.writeFileSync(path.join(dir, `${ id }.adapter`), `${ c.adapter }\n`);
    }
    if (c.events) {
      fs.writeFileSync(path.join(dir, `${ id }.events.jsonl`), `${ c.events.map((sid, i) => JSON.stringify({ event: i ? 'Stop' : 'SessionStart', sessionId: sid })).join('\n') }\na line cut in ha`);
    }
    if (c.state) {
      fs.writeFileSync(path.join(dir, `${ id }.state.json`), `${ JSON.stringify({ event: 'Stop', sessionId: c.state }) }\n`);
    }
  }

  return dir;
}

const idOf = (dir, id) => fs.readFileSync(path.join(dir, `${ id }.id`), 'utf8');

test('a pane whose id is a structured conversation\'s is given back the session its own hook saw', (t) => {
  // agent-46 and agent-40's shape: the tmux pane's hook named its own session, and its id file holds the structured
  // conversation's.
  const dir = sessionsDir(t, {
    'p-fake-46': { id: S(6), events: [S(9), S(9)] },
    'p-fake-40': { id: S(6), adapter: 'stream-json' },
    'p-fake-41': { id: S(1), events: [S(1)] },
  });
  const plan = planIdRepairs(dir);

  assert.deepEqual(plan.repairs.map((r) => [r.id, r.was, r.now]), [['p-fake-46', S(6), S(9)]]);
  assert.deepEqual(plan.undecided, []);
  applyIdRepairs(dir, plan.repairs, new Date('2026-12-20T00:00:00Z'));
  assert.equal(idOf(dir, 'p-fake-46'), `${ S(9) }\n`);
  assert.equal(idOf(dir, 'p-fake-40'), `${ S(6) }\n`, 'the structured one is its CLI\'s, untouched');
  assert.equal(idOf(dir, 'p-fake-41'), `${ S(1) }\n`, 'one nothing else names is not looked at');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'p-fake-46.id.repair.json'), 'utf8')), { ...plan.repairs[0], at: '2026-12-20T00:00:00.000Z' });
  assert.equal(fs.statSync(path.join(dir, 'p-fake-46.id')).mode & 0o777, 0o644, 'its mode kept');
  assert.deepEqual(planIdRepairs(dir), { repairs: [], undecided: [] }, 'and run again, there is nothing to do');
});

test('two panes: the one whose hook saw the session keeps it, the other gets its own; the state file decides too', (t) => {
  // agent-43 and agent-44's shape: both tmux. One's newest event is past what the log kept, so its state file decides.
  const dir = sessionsDir(t, {
    'p-fake-43': { id: S(4), state: S(3) },
    'p-fake-44': { id: S(4), events: [S(2), S(4)] },
  });

  assert.equal(hookSession(dir, 'p-fake-44'), S(4), 'the newest event, past a line cut in half');
  assert.deepEqual(planIdRepairs(dir).repairs.map((r) => [r.id, r.now]), [['p-fake-43', S(3)]]);
});

test('what nothing decides is left alone, and said: no hook record, a record another names, two owners', (t) => {
  const dir = sessionsDir(t, {
    'p-fake-50': { id: S(5) },
    'p-fake-51': { id: S(5), events: [S(5)] },
    'p-fake-60': { id: S(7), events: [S(8)] },
    'p-fake-61': { id: S(7), events: [S(7)] },
    'p-fake-62': { id: S(8), events: [S(8)] },
    'p-fake-70': { id: S(2), adapter: 'acp' },
    'p-fake-71': { id: S(2), events: [S(2)] },
  });
  const plan = planIdRepairs(dir);

  assert.deepEqual(plan.repairs, []);
  assert.deepEqual(plan.undecided.map((u) => [u.session, u.ids]), [[S(5), ['p-fake-50', 'p-fake-51']], [S(7), ['p-fake-60', 'p-fake-61']], [S(2), ['p-fake-70', 'p-fake-71']]]);
  assert.match(plan.undecided[0].why, /p-fake-50: no hook record/);
  assert.match(plan.undecided[1].why, /p-fake-60: its hook names .*, which p-fake-62 names too/);
  assert.match(plan.undecided[2].why, /p-fake-70 and p-fake-71 each have it as their own/);
});

test('the command says what it would do and changes nothing; with --apply it repairs', (t) => {
  const dir = sessionsDir(t, { 'p-fake-46': { id: S(6), events: [S(9)] }, 'p-fake-40': { id: S(6), adapter: 'acp' } });
  const dry = spawnSync(process.execPath, [SCRIPT, dir], { encoding: 'utf8' });

  assert.equal(dry.status, 0, dry.stderr);
  assert.deepEqual(dry.stdout.trim().split('\n').map((l) => Object.keys(JSON.parse(l))[0]), ['would repair', 'dir']);
  assert.equal(idOf(dir, 'p-fake-46'), `${ S(6) }\n`, 'nothing written');
  assert.equal(fs.existsSync(path.join(dir, 'p-fake-46.id.repair.json')), false);

  const wet = spawnSync(process.execPath, [SCRIPT, '--apply', dir], { encoding: 'utf8' });

  assert.equal(wet.status, 0, wet.stderr);
  assert.equal(JSON.parse(wet.stdout.trim().split('\n').at(-1)).applied, true);
  assert.equal(idOf(dir, 'p-fake-46'), `${ S(9) }\n`);
});
