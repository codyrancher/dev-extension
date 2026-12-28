/**
 * "No record of this message" said of a message claude had answered (2026-12-03), and what may say it now.
 *
 * What happened, from the transcript and the services' logs: a message was sent from the drawer (POST type at
 * 08:41:44.9, its user line at 08:41:45.382, answered by 08:42:10) and the drawer was closed before the read that
 * would have retired the browser's copy of it. The copy stayed in localStorage. Reopened at 08:55:45, the chat drew
 * its kept transcript (chat-cache.mjs, new in 0.3.884), which ended before that line, and reconciled the copy
 * against it before any read had joined: fourteen minutes old, nothing held mentioned it, so "not recorded · send
 * again". The push churned for the next seconds (101, 426, 101), and "send again" typed it in a second time at
 * 08:55:50.149.
 *
 * So: what the view holds may only retire a copy, never condemn one (reconcilePending), and "no record" is said only
 * by a read made for the question, over the full transcript from the send to now (sentVerdict). "Send again" asks
 * the same question first (resendPlan).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  parseEntries, promptRecords, reconcilePending, sentVerdict, storedPending, resendPlan, sentCheckWait, SENT_SLACK_MS, UNRECORDED_AFTER,
} from '../chat-state.mjs';
import { chatCacheSnapshot, chatLeanLine } from '../chat-cache.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const TEXT = 'It would be nice to copy a whole code block from the chat in one press.';
const at = (iso) => Date.parse(iso);
const line = (entry) => JSON.stringify(entry);

/** The records claude writes around a prompt sent while it is idle, in the shapes of the 2026-12-03 transcript. */
function idlePrompt(text, iso, uuid = 'u1') {
  return [
    { type: 'file-history-snapshot', messageId: uuid, snapshot: { messageId: uuid, trackedFileBackups: {} } },
    {
      parentUuid: 'p0', isSidechain: false, promptId: `prompt-${ uuid }`, type: 'user', message: { role: 'user', content: text }, uuid, timestamp: iso, origin: { kind: 'human' },
    },
    { type: 'api-request', sessionId: 's', id: `req-${ uuid }`, timestamp: iso },
    { type: 'last-prompt', lastPrompt: text, leafUuid: uuid, sessionId: 's' },
    { type: 'data-flow-records', v: 1, sessionId: 's', records: [] },
  ];
}

function reply(iso, words = 'Done.') {
  return [
    {
      type: 'assistant', timestamp: iso, uuid: `a-${ iso }`, message: {
        role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: words }],
      },
    },
    {
      type: 'system', subtype: 'turn_duration', timestamp: iso, durationMs: 1000,
    },
  ];
}

/** Lines and the byte each starts at, as a transcript on disk. */
function onDisk(entries) {
  const lines = entries.map(line);
  const starts = [];
  let off = 0;

  for (const l of lines) {
    starts.push(off);
    off += Buffer.byteLength(l) + 1;
  }

  return { lines, starts, size: off };
}

// ── The cause ──────────────────────────────────────────────────────────────────────────────────

test('the incident: a kept copy that ends before the line no longer condemns a copy no read has checked', () => {
  const before = [...idlePrompt('Can you write up the notes?', '2026-12-03T08:36:17.300Z', 'u0'), ...reply('2026-12-03T08:36:50.323Z')];
  const after = [...idlePrompt(TEXT, '2026-12-03T08:41:45.382Z', 'u1'), ...reply('2026-12-03T08:42:10.968Z', 'Started on it.')];
  const disk = onDisk([...before, ...after]);
  // The drawer closed before the read that brought the line: its kept copy ends where the send began.
  const sentOffset = disk.starts[before.length];
  const kept = chatCacheSnapshot({
    owner: 'o', id: 'agent-3', cli: 'claude', file: '/t.jsonl', offset: sentOffset, lines: disk.lines.slice(0, before.length),
  }, { now: at('2026-12-03T08:41:46Z') });
  const copy = {
    key: 'pending-1', text: TEXT, sentAt: at('2026-12-03T08:41:44.900Z'), sentFile: '/t.jsonl', sentOffset, queued: true,
  };

  // Reopened at 08:55:45 with the copy still in localStorage: restore() reconciles against the kept copy at once.
  const [held] = reconcilePending(storedPending([copy]), { entries: parseEntries(kept.lines), now: at('2026-12-03T08:55:45.800Z') });

  // 0.3.884 answered `failed: true` here ("not recorded · send again") with nothing read.
  assert.notEqual(held.failed, true);
  assert.equal(held.unconfirmed, true);

  // The check reads the full transcript from the byte held at the send, and finds the line.
  const fresh = parseEntries(disk.lines.slice(before.length));

  assert.equal(sentVerdict(held, {
    entries: fresh, hook: { event: 'Stop', at: '2026-12-03T08:49:51Z' }, queue: [], file: '/t.jsonl', from: sentOffset, complete: true,
  }), 'recorded');

  // And the first read that joins the kept copy retires it outright, as it always did.
  assert.deepEqual(reconcilePending([held], { entries: parseEntries(disk.lines), now: at('2026-12-03T08:55:47Z') }), []);
});

test('a copy kept as failed by an earlier version starts again as not confirmed, and is checked', () => {
  const kept = [{
    key: 'k', text: TEXT, sentAt: 1, failed: true, queued: true,
  }, { key: 'j', text: 'fine', sentAt: 2 }];
  const [was, other] = storedPending(kept);

  assert.equal(was.failed, false);
  assert.equal(was.unconfirmed, true);
  assert.equal(other, kept[1]);
  assert.deepEqual(storedPending(null), []);
  assert.deepEqual(storedPending([null, { key: 'x' }]), []);
});

// ── Not confirmed, never "no record", while reads fail ─────────────────────────────────────────

test('however long the reads fail, what the view holds never makes a copy "no record"', () => {
  const sentAt = 1_000_000;
  const stale = parseEntries(onDisk(reply('2026-12-03T08:00:00Z')).lines);
  let pending = [{ key: 'p', text: TEXT, sentAt }];

  for (const later of [UNRECORDED_AFTER - 1, UNRECORDED_AFTER + 1, 30_000, 60_000, 10 * 60_000]) {
    pending = reconcilePending(pending, { entries: stale, now: sentAt + later });
    assert.equal(pending.length, 1);
    assert.notEqual(pending[0].failed, true, `${ later } ms`);
  }
  assert.equal(pending[0].unconfirmed, true);
  // Within the wait it is still only "sending".
  assert.notEqual(reconcilePending([{ text: TEXT, sentAt }], { entries: stale, now: sentAt + 5000 })[0].unconfirmed, true);
});

test('a check whose read did not cover the send to now cannot say "unrecorded"', () => {
  const copy = {
    text: TEXT, sentAt: at('2026-12-03T08:41:44Z'), sentFile: '/t.jsonl', sentOffset: 5000,
  };
  const nothing = parseEntries(onDisk(reply('2026-12-03T08:50:00Z')).lines);

  // Stopped at the cap before the end of the file.
  assert.equal(sentVerdict(copy, {
    entries: nothing, file: '/t.jsonl', from: 5000, complete: false,
  }), 'unknown');
  // A tail of another transcript that begins after the send, with nothing older in it.
  assert.equal(sentVerdict(copy, {
    entries: nothing, file: '/other.jsonl', from: 90_000, complete: true,
  }), 'unknown');
  // A read that began after the byte held at the send.
  assert.equal(sentVerdict(copy, {
    entries: nothing, file: '/t.jsonl', from: 6000, complete: true,
  }), 'unknown');
  // No read at all.
  assert.equal(sentVerdict(copy, {
    entries: [], file: '', from: null, complete: false,
  }), 'unknown');
});

test('a genuinely undelivered message is "unrecorded" once a complete read from the send has nothing', () => {
  const copy = {
    text: TEXT, sentAt: at('2026-12-03T08:41:44Z'), sentFile: '/t.jsonl', sentOffset: 5000,
  };
  const nothing = parseEntries(onDisk(reply('2026-12-03T08:42:30Z')).lines);

  assert.equal(sentVerdict(copy, {
    entries: nothing, hook: { event: 'Stop', at: '2026-12-03T08:42:31Z' }, queue: [], file: '/t.jsonl', from: 5000, complete: true,
  }), 'unrecorded');
  // From the start of a transcript that is not the one it was sent into: all of it was read.
  assert.equal(sentVerdict(copy, {
    entries: nothing, file: '/new.jsonl', from: 0, complete: true,
  }), 'unrecorded');
  // A tail read back past the send, by date.
  const older = parseEntries(onDisk(reply('2026-12-03T08:30:00Z')).lines);

  assert.equal(sentVerdict({ text: TEXT, sentAt: copy.sentAt }, {
    entries: older, file: '/t.jsonl', from: 70_000, complete: true,
  }), 'unrecorded');
  // But not while claude is busy or has a queue, where a message can wait unrecorded (agy writes none).
  assert.equal(sentVerdict(copy, {
    entries: nothing, file: '/t.jsonl', from: 5000, complete: true, busy: true,
  }), 'queued');
  assert.equal(sentVerdict(copy, {
    entries: nothing, file: '/t.jsonl', from: 5000, complete: true, queuedCount: 1,
  }), 'queued');
});

test('the check finds a message in each channel claude records one in', () => {
  const sentAt = at('2026-12-03T08:41:44Z');
  const copy = {
    text: TEXT, sentAt, sentFile: '/t.jsonl', sentOffset: 100,
  };
  const read = (more) => ({
    entries: [], hook: null, queue: [], file: '/t.jsonl', from: 100, complete: true, ...more,
  });

  // The user line.
  assert.equal(sentVerdict(copy, read({ entries: parseEntries(onDisk(idlePrompt(TEXT, '2026-12-03T08:41:45Z')).lines) })), 'recorded');
  // The submit hook.
  assert.equal(sentVerdict(copy, read({ hook: { event: 'UserPromptSubmit', prompt: TEXT, at: '2026-12-03T08:41:45Z' } })), 'recorded');
  // The live queue.
  assert.equal(sentVerdict(copy, read({ queue: [TEXT] })), 'recorded');
  // A paste the CLI wrapped on its way to the transcript.
  assert.equal(sentVerdict(copy, read({ entries: [{ type: 'user', timestamp: '2026-12-03T08:41:45Z', message: { role: 'user', content: `<pasted_content>${ TEXT }</pasted_content>` } }] })), 'recorded');
  // agy's own record, inside its envelope.
  assert.equal(sentVerdict(copy, read({
    entries: [{
      step_index: 3, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: '2026-12-03T08:41:45Z', content: `<USER_REQUEST>\n${ TEXT }\n</USER_REQUEST>`,
    }],
  })), 'recorded');
});

test('the hook is dated by the pod, so a submit from well before the send is not this one', () => {
  const sentAt = at('2026-12-03T08:41:44Z');
  const copy = {
    text: TEXT, sentAt, sentFile: '/t.jsonl', sentOffset: 100,
  };
  const old = new Date(sentAt - SENT_SLACK_MS - 1000).toISOString();

  assert.equal(sentVerdict(copy, {
    entries: [], hook: { event: 'UserPromptSubmit', prompt: TEXT, at: old }, file: '/t.jsonl', from: 100, complete: true,
  }), 'unrecorded');
});

test('a prompt recorded after the send that nobody else is waiting on is this one, reshaped (reconcile\'s second pass)', () => {
  const sentAt = at('2026-12-03T08:41:44Z');
  const copy = {
    text: `${ TEXT } /workspace/.images/agent-3/shot.png`, sentAt, sentFile: '/t.jsonl', sentOffset: 100,
  };
  const reshaped = parseEntries(onDisk(idlePrompt('[Image #1] something the CLI wrote instead', '2026-12-03T08:41:46Z')).lines);
  const read = {
    entries: reshaped, file: '/t.jsonl', from: 100, complete: true,
  };

  assert.equal(sentVerdict(copy, read), 'recorded');
  // Unless another copy still waiting is the one that line is for.
  assert.equal(sentVerdict(copy, read, ['[Image #1] something the CLI wrote instead']), 'unrecorded');
  // Another agent's message or a task's notice is never the person's.
  const notice = parseEntries(onDisk(idlePrompt('<task-notification><task-id>x</task-id></task-notification>', '2026-12-03T08:41:46Z')).lines);

  assert.equal(sentVerdict(copy, { ...read, entries: notice }), 'unrecorded');
});

// ── A message typed while claude was mid-turn ─────────────────────────────────────────────────

test('a message typed mid-turn and absorbed as an attachment is recorded, by the view and by the check', () => {
  const sentAt = at('2026-12-03T08:44:00Z');
  const midTurn = [
    { type: 'queue-operation', operation: 'enqueue', timestamp: '2026-12-03T08:44:00.500Z', content: TEXT },
    {
      type: 'attachment', timestamp: '2026-12-03T08:44:05Z', attachment: { type: 'queued_command', prompt: TEXT, origin: { kind: 'human' } },
    },
    { type: 'queue-operation', operation: 'remove', timestamp: '2026-12-03T08:44:05Z', content: TEXT },
  ];
  const entries = parseEntries(onDisk(midTurn).lines);

  assert.deepEqual(reconcilePending([{ key: 'p', text: TEXT, sentAt }], { entries, busy: true, now: sentAt + 6000 }), []);
  // The attachment alone (the enqueue fell before the byte the check read from) is still the record.
  assert.equal(sentVerdict({
    text: TEXT, sentAt, sentFile: '/t.jsonl', sentOffset: 10,
  }, {
    entries: entries.slice(1), file: '/t.jsonl', from: 10, complete: true,
  }), 'recorded');
  // Another session's message absorbed the same way is not.
  const peer = [{
    type: 'attachment', timestamp: '2026-12-03T08:44:05Z', attachment: { type: 'queued_command', prompt: TEXT, origin: { kind: 'peer' } },
  }];

  assert.equal(sentVerdict({
    text: TEXT, sentAt, sentFile: '/t.jsonl', sentOffset: 10,
  }, {
    entries: peer, file: '/t.jsonl', from: 10, complete: true,
  }), 'unrecorded');
  // While claude is busy the view holds it as queued, never as missing.
  const [queued] = reconcilePending([{ key: 'p', text: 'something else entirely, typed mid-turn', sentAt }], { entries: [], busy: true, now: sentAt + 60_000 });

  assert.equal(queued.inQueue, true);
  assert.notEqual(queued.failed, true);
  assert.notEqual(queued.unconfirmed, true);
});

test('a copy the check found missing stays missing through a later turn, until a record retires it', () => {
  const sentAt = 1_000_000;
  const failed = [{
    key: 'p', text: TEXT, sentAt, failed: true,
  }];

  assert.equal(reconcilePending(failed, { busy: true, now: sentAt + 90_000 }), failed);
  assert.deepEqual(reconcilePending(failed, { entries: parseEntries(onDisk(idlePrompt(TEXT, new Date(sentAt + 95_000).toISOString())).lines), now: sentAt + 96_000 }), []);
});

// ── The kept copy keeps the evidence ───────────────────────────────────────────────────────────

test('the browser\'s lean kept copy keeps every record that is evidence of a prompt landing', () => {
  const evidence = [
    ...idlePrompt(TEXT, '2026-12-03T08:41:45Z'),
    { type: 'queue-operation', operation: 'enqueue', timestamp: '2026-12-03T08:44:00Z', content: 'typed while busy' },
    {
      type: 'attachment', timestamp: '2026-12-03T08:44:05Z', attachment: { type: 'queued_command', prompt: 'typed while busy', origin: { kind: 'human' } },
    },
    { type: 'queue-operation', operation: 'dequeue', timestamp: '2026-12-03T08:45:00Z' },
    {
      type: 'user', timestamp: '2026-12-03T08:46:00Z', message: { role: 'user', content: [{ type: 'text', text: 'with a picture' }, { type: 'image', source: { type: 'base64', data: 'x'.repeat(200_000) } }] },
    },
    {
      step_index: 1, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: '2026-12-03T08:47:00Z', content: '<USER_REQUEST>\nagy words\n</USER_REQUEST>',
    },
    ...reply('2026-12-03T08:48:00Z'),
  ];
  const disk = onDisk(evidence);
  const snap = chatCacheSnapshot({
    owner: 'o', id: 'agent-3', file: '/t.jsonl', offset: disk.size, lines: disk.lines,
  });
  const full = promptRecords(parseEntries(disk.lines), null, [], 0);
  const kept = promptRecords(parseEntries(snap.lines), null, [], 0);

  assert.equal(full.length, 5);
  assert.deepEqual(kept, full);
  for (const shape of ['queue-operation', 'attachment', 'user']) {
    assert.ok(snap.lines.some((l) => JSON.parse(l).type === shape), shape);
  }
  // What it drops is the CLI's bookkeeping, none of it evidence.
  for (const dropped of ['api-request', 'file-history-snapshot', 'data-flow-records']) {
    assert.equal(chatLeanLine(line({ type: dropped, timestamp: '2026-12-03T08:41:45Z' })), null, dropped);
  }
});

// ── Send again asks first ──────────────────────────────────────────────────────────────────────

test('send again sends only what the conversation, asked again, still has no record of', () => {
  assert.deepEqual(resendPlan('unrecorded', 'Claude'), { send: true, copy: null, note: '' });
  for (const verdict of ['recorded', 'queued', 'unknown', undefined]) {
    const plan = resendPlan(verdict, 'Claude');

    assert.equal(plan.send, false, String(verdict));
    assert.ok(plan.note.length > 20, String(verdict));
  }
  assert.equal(resendPlan('recorded', 'Claude').copy, 'retire');
  assert.match(resendPlan('recorded', 'Claude').note, /Claude already has that message/);
  assert.equal(resendPlan('unknown').copy, 'unconfirmed');
});

test('the chat\'s send again asks the conversation before it types anything, and only a check sets failed', () => {
  const src = fs.readFileSync(path.join(here, '..', 'chat-conversation.ts'), 'utf8');
  const body = (name) => {
    const start = src.indexOf(`async function ${ name }(`);
    const next = src.indexOf('\n  }\n', start);

    assert.ok(start > 0 && next > start, name);

    return src.slice(start, next);
  };
  const resend = body('resend');

  assert.ok(resend.indexOf('askSent(') > 0, 'resend asks');
  assert.ok(resend.indexOf('resendPlan(') > resend.indexOf('askSent('), 'and decides on the answer');
  assert.ok(resend.indexOf('await send(copy.text)') > resend.indexOf('if (!plan.send)'), 'and sends only past the refusal');
  // The refusal is said where a read does not wipe it: every good read clears `error`, and the read after the check
  // is usually the one that draws the message, so a note in `error` was gone before anybody could see it (live, 2026-12-03).
  assert.match(resend, /sayNotice\(plan\.note\)/);
  assert.doesNotMatch(resend, /error\.value = plan\.note/);
  assert.equal((src.match(/notice\.value = /g) || []).length, 2, 'notice is set by sayNotice alone');
  // The one place in the chat that marks a copy failed is the check's answer (`options.failed` is the model menu's).
  assert.equal((src.replace(/options\.value, failed: true/g, '').match(/failed: true/g) || []).length, 1);
  assert.match(src.slice(src.indexOf('function settleCopy'), src.indexOf('function checkUnconfirmed')), /verdict === 'unrecorded'[\s\S]*failed: true/);
  // And the check reads the conversation for the purpose, never what the view holds.
  const reads = body('readSent');

  assert.match(reads, /readChat\(/);
  assert.doesNotMatch(reads, /entries\.value|lines\.value/);
});

test('a check that could not read is tried again after a wait that grows, to half a minute', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 9].map(sentCheckWait), [5000, 10_000, 20_000, 30_000, 30_000, 30_000]);
});
