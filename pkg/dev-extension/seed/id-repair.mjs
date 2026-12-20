#!/usr/bin/env node
// Surprise 9's repair: id files (`<sessions>/<id>.id`, which transcript a conversation is) that the pane loop's watcher
// wrote over with another conversation's session. Only where two or more id files name one session, and only from a
// record that knows: the conversation's own hook events (chat-hook.mjs), each of which carries the session its CLI is
// on. Where nothing decides, nothing is changed, and it says so. A structured conversation's id is its CLI's own
// (provider-adapter.mjs, writeSessionId), so it is never the one changed.
//
//   node id-repair.mjs [--apply] [<sessions dir>]    the agent pod's /workspace/sessions by default
//
// Without --apply it only says what it would do, one JSON line each. With it, each id file it repairs is written
// whole (its owner and mode kept), with `<id>.id.repair.json` beside it saying what it was, what it is now and why.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const STRUCTURED = new Set(['acp', 'stream-json']);

const readTrimmed = (file) => {
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    return '';
  }
};

/** The session the hook last saw this conversation's CLI on: its newest event that names one, else its state file's. */
export function hookSession(dir, id) {
  const events = readTrimmed(path.join(dir, `${ id }.events.jsonl`)).split('\n').reverse();

  for (const line of [...events, readTrimmed(path.join(dir, `${ id }.state.json`))]) {
    try {
      const sid = String(JSON.parse(line).sessionId || '').trim();

      if (sid) {
        return sid;
      }
    } catch { /* a line cut in half, or none */ }
  }

  return '';
}

/**
 * What a repair would do in `dir`. `repairs`: `{ id, was, now, why }`, each decided by the conversation's own hook
 * record. `undecided`: `{ session, ids, why }`, the conversations sharing a session that nothing here can tell apart.
 */
export function planIdRepairs(dir) {
  const named = new Map();

  for (const name of fs.readdirSync(dir)) {
    const id = /^(.+)\.id$/.exec(name)?.[1];
    const sid = id ? readTrimmed(path.join(dir, name)) : '';

    if (sid) {
      named.set(id, sid);
    }
  }
  const bySession = new Map();

  for (const [id, sid] of named) {
    bySession.set(sid, [...(bySession.get(sid) || []), id]);
  }
  const repairs = [];
  const undecided = [];

  for (const [session, ids] of [...bySession].filter(([, list]) => list.length > 1)) {
    const left = [];
    const owners = [];

    for (const id of ids.sort()) {
      const own = hookSession(dir, id);
      const takenBy = own ? [...named].find(([other, sid]) => other !== id && sid === own)?.[0] : '';

      if (own === session || STRUCTURED.has(readTrimmed(path.join(dir, `${ id }.adapter`)))) {
        owners.push(id);
      } else if (own && !takenBy) {
        repairs.push({
          id, was: session, now: own, why: `its hook last saw its CLI on ${ own }; ${ session } is also named by ${ ids.filter((x) => x !== id).join(', ') }`,
        });
      } else {
        left.push(`${ id }: ${ own ? `its hook names ${ own }, which ${ takenBy } names too` : 'no hook record, and not a structured conversation' }`);
      }
    }
    if (owners.length > 1) {
      left.push(`${ owners.join(' and ') } each have it as their own`);
    }
    if (left.length) {
      undecided.push({ session, ids, why: left.join('; ') });
    }
  }

  return { repairs, undecided };
}

/** Writes the repairs `planIdRepairs` decided: each id file whole, its owner and mode kept, and its record beside it. */
export function applyIdRepairs(dir, repairs, now = new Date()) {
  for (const r of repairs) {
    const file = path.join(dir, `${ r.id }.id`);
    const stat = fs.statSync(file);

    for (const [target, text] of [[`${ file }.repair.json`, `${ JSON.stringify({ ...r, at: now.toISOString() }) }\n`], [file, `${ r.now }\n`]]) {
      const tmp = `${ target }.${ process.pid }.tmp`;

      fs.writeFileSync(tmp, text, { mode: stat.mode & 0o777 });
      if (process.getuid?.() === 0) {
        fs.chownSync(tmp, stat.uid, stat.gid);
      }
      fs.renameSync(tmp, target);
    }
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const dir = args.find((a) => !a.startsWith('--')) || '/workspace/sessions';
  const plan = planIdRepairs(dir);

  for (const r of plan.repairs) {
    console.log(JSON.stringify({ [apply ? 'repaired' : 'would repair']: r.id, ...r }));
  }
  for (const u of plan.undecided) {
    console.log(JSON.stringify({ 'left alone': u.ids, ...u }));
  }
  if (apply) {
    applyIdRepairs(dir, plan.repairs);
  }
  console.log(JSON.stringify({ dir, repairs: plan.repairs.length, undecided: plan.undecided.length, applied: apply }));
}
