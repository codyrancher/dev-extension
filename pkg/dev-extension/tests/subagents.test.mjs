// What the chat says about the work running beside a conversation (subagents.mjs): the rows' states,
// names, nesting, costs and activity, agy's, the strip's and panel's caps, and agents-api's reader
// following files from offsets. Numbers in the test names are the spec's criteria
// (/tmp/subagents-spec/spec.md, section 4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const m = await import(pathToFileURL(path.join(PKG, 'subagents.mjs')).href);

const T0 = Date.parse('2026-11-27T10:00:00.000Z');
const at = (s) => new Date(T0 + s * 1000).toISOString();
const asst = (s, content, extra = {}) => JSON.stringify({
  type: 'assistant', timestamp: at(s), message: {
    id: extra.id || `msg_${ s }`, model: extra.model || 'claude-opus-5-5', content, stop_reason: extra.stop || null, usage: extra.usage || { input_tokens: 10, output_tokens: 20 },
  }, ...(extra.apiError ? { isApiErrorMessage: true } : {}),
});
const user = (s, content) => JSON.stringify({ type: 'user', timestamp: at(s), message: { role: 'user', content } });
const toolUse = (id, name, input) => ({ type: 'tool_use', id, name, input });
const result = (id, text = 'ok') => ({ type: 'tool_result', tool_use_id: id, content: text });
const notification = (s, id, status, { result: said = '', toolUseId = '', usage = '' } = {}) => JSON.stringify({
  type: 'user', timestamp: at(s), origin: { kind: 'task-notification' }, message: {
    role: 'user', content: `<task-notification>\n<task-id>${ id }</task-id>\n<tool-use-id>${ toolUseId }</tool-use-id>\n<status>${ status }</status>\n<summary>Agent "x" ${ status }</summary>\n${ said ? `<result>${ said }</result>\n` : '' }${ usage ? `<usage>${ usage }</usage>\n` : '' }</task-notification>`,
  },
});
const fold = (lines) => lines.reduce((f, l) => m.foldLine(f, l), m.newFold());
const ledger = (lines) => lines.reduce((l, line) => m.ledgerLine(l, line), m.newLedger());
const one = (sub, main = [], now = T0 + 3600_000, extra = {}) => m.subagentRows({ subs: [{ id: 'a1', meta: {}, ...sub }], ledger: ledger(main), ...extra }, now)[0];

test('8: a tool call with no result reads Working, with "<Tool>: <summary>", however long since the last write', () => {
  const f = fold([user(0, 'Do the thing'), asst(10, [toolUse('t1', 'Bash', { command: 'npm test', description: 'Run the suite' })])]);
  const row = one({ fold: f }, [], T0 + 10_000 + 5 * 60_000);

  assert.equal(row.state, 'working');
  assert.equal(row.activity.label, 'Bash: Run the suite');
  assert.match(m.rowDetail(row, T0 + 10_000 + 5 * 60_000), /^Bash: Run the suite · 5m 00s$/);
});

test('9: a completed notification makes it Done in one read, with duration_ms, tool_uses and the result', () => {
  const f = fold([user(0, 'Go'), asst(10, [{ type: 'text', text: 'Finished.' }], { stop: 'end_turn' })]);
  const row = one({ fold: f }, [notification(20, 'a1', 'completed', { result: 'Wrote the report.\nMore lines.', usage: '<subagent_tokens>163044</subagent_tokens><tool_uses>84</tool_uses><duration_ms>261207</duration_ms>' })], T0 + 30_000);

  assert.equal(row.state, 'done');
  assert.equal(m.rowElapsed(row, T0 + 30_000), '4m 21s');
  assert.equal(row.toolUses, 84);
  assert.equal(row.result.summary, 'Wrote the report.');
  assert.equal(row.result.full, 'Wrote the report.\nMore lines.');
  assert.equal(row.tokens, 163044);
});

test('10: failed, killed and stopped notifications give Failed (with the error) and Stopped', () => {
  const f = fold([user(0, 'Go'), asst(10, [toolUse('t1', 'Bash', { command: 'x' })])]);

  const failed = one({ fold: f }, [notification(20, 'a1', 'failed', { result: 'Rate limited by the API.' })]);

  assert.equal(failed.state, 'failed');
  assert.equal(failed.error, 'Rate limited by the API.');
  assert.equal(m.rowDetail(failed, T0), 'Rate limited by the API.');
  assert.equal(one({ fold: f }, [notification(20, 'a1', 'killed')]).state, 'stopped');
  assert.equal(one({ fold: f }, [notification(20, 'a1', 'stopped')]).state, 'stopped');
  // A TaskStop the main agent sent, and an API error as the last line.
  const stopped = ledger([asst(15, [toolUse('s1', 'TaskStop', { task_id: 'a1' })])]);

  assert.equal(m.subagentRows({ subs: [{ id: 'a1', fold: f }], ledger: stopped }, T0 + 3600_000)[0].state, 'stopped');
  assert.equal(one({ fold: fold([asst(5, [{ type: 'text', text: 'Overloaded' }], { apiError: true })]) }).state, 'failed');
});

test('11: a report or a tool call longer than 6 KB is still read whole: Done shows the first line, Working the tool', () => {
  const report = `The audit is done.\n${ 'x'.repeat(9000) }`;
  const done = one({ fold: fold([asst(10, [{ type: 'text', text: report }], { stop: 'end_turn' })]) }, [], T0 + 3600_000);

  assert.equal(done.state, 'done');
  assert.equal(m.rowDetail(done, T0 + 3600_000), 'The audit is done.');
  const big = fold([asst(10, [toolUse('t1', 'Write', { file_path: '/w/a/b/report.md', content: 'y'.repeat(12000) })])]);

  assert.equal(one({ fold: big }, [], T0 + 120_000).activity.label, 'Write: b/report.md');
  // And the page's own tail, cut at 3000 characters, still says the tool rather than "Starting".
  const cut = asst(10, [toolUse('t1', 'Bash', { description: 'Run the suite', command: 'z'.repeat(5000) })]).slice(0, 3000);

  assert.equal(fold([cut]).activity.label, 'Bash: Run the suite');
});

test('12, 13: a depth-2 agent is listed under its parent; the name is meta.name, else the description', () => {
  const rows = m.subagentRows({
    subs: [
      { id: 'p1', meta: { name: 'pm-cli', description: 'Review the CLI', spawnDepth: 1 }, fold: fold([asst(5, [toolUse('t', 'Bash', {})])]) },
      { id: 'c1', meta: { description: 'Map the files', agentType: 'Explore', spawnDepth: 2, parentAgentId: 'p1' }, fold: fold([asst(6, [toolUse('u', 'Grep', { pattern: 'x' })])]) },
    ],
  }, T0 + 60_000);

  assert.equal(rows[0].name, 'pm-cli');
  assert.equal(rows[1].name, 'Map the files');
  assert.equal(rows[1].parentId, 'p1');
  assert.equal(rows[0].children, 1);
  assert.equal(m.typeChip(rows[1]), 'Explore');
  assert.equal(m.typeChip(rows[0]), '');
  const panel = m.panelOf(rows);

  assert.deepEqual(panel[0].rows.map((r) => r.id), ['p1', 'c1'], 'the child follows its parent');
  const deeper = [...rows, { ...rows[1], id: 'g1', depth: 3, parentId: 'c1' }];

  assert.deepEqual(m.panelOf(deeper)[0].rows.map((r) => r.id), ['p1', 'c1', 'g1'], 'and what the child started follows the child');
});

test('14: cost is the usage at the model\'s list rate, counted once per message, shown as $x.xx≈; no price shows tokens', () => {
  const usage = {
    input_tokens: 1000, output_tokens: 2000, cache_read_input_tokens: 100_000, cache_creation_input_tokens: 4000,
  };
  // claude writes a message as a line per block, each with the same usage.
  const f = fold([asst(1, [{ type: 'text', text: 'a' }], { id: 'm1', usage }), asst(1, [toolUse('t', 'Read', {})], { id: 'm1', usage })]);
  const want = (1000 * 5 + 2000 * 25 + 100_000 * 0.5 + 4000 * 6.25) / 1e6;

  assert.ok(Math.abs(f.usd - want) / want < 0.01, `${ f.usd } against ${ want }`);
  assert.equal(f.tokens, 107_000);
  const row = one({ fold: f });

  assert.equal(m.costText(row), `$${ want.toFixed(2) }≈`);
  assert.match(m.tokensTitle(row), /107,000 tokens, priced at list rates/);
  const unpriced = one({ fold: fold([asst(1, [{ type: 'text', text: 'a' }], { model: 'gemini-4-pro', usage: { input_tokens: 412_000 } })]) });

  assert.equal(unpriced.usd, null);
  assert.equal(m.costText(unpriced), '412k tok');
});

test('15, 16: agy: KILLED is Stopped under its role; the title status and "Subagent X failed" decide; activity is never a step header or link syntax', () => {
  const tails = [
    { id: 'k1', name: 'Reviewer (stopped)', at: T0 / 1000, last: 'Created At: 2026-11-27\nRead [the spec](file:///tmp/spec.md)' },
    { id: 'r1', name: 'Runner', at: T0 / 1000, last: 'Running' },
    { id: 'c1', name: 'Closer', at: T0 / 1000, last: 'Done' },
    { id: 'f1', name: 'Fixer', at: T0 / 1000, last: '' },
  ];
  const status = [{ name: 'r1', role: 'Runner', status: 'running' }, { name: 'c1', role: 'Closer', status: 'completed' }];
  const notes = [{ text: 'Subagent Fixer failed: the build broke', detail: 'the build broke at step 3' }];
  const rows = m.subagentRows({ cli: 'agy', subs: m.agySubs(tails, status, notes) }, T0 + 10 * 60_000);
  const by = Object.fromEntries(rows.map((r) => [r.id, r]));

  assert.equal(by.k1.state, 'stopped');
  assert.equal(by.k1.name, 'Reviewer');
  assert.equal(by.r1.state, 'working');
  assert.equal(by.c1.state, 'done');
  assert.equal(by.f1.state, 'failed');
  assert.equal(by.f1.error, 'the build broke at step 3');
  const working = m.subagentRows({ cli: 'agy', subs: m.agySubs([{ ...tails[0], name: 'Reviewer' }], [{ role: 'Reviewer', status: 'running' }]) }, T0)[0];

  assert.equal(working.activity.label, 'Read the spec');
  assert.doesNotMatch(working.activity.label, /Created At|\]\(/);
});

test('17: written to again after its completion notification (resumed), it reads Working again', () => {
  const f = fold([asst(10, [{ type: 'text', text: 'Done.' }], { stop: 'end_turn' }), user(100, 'Another message'), asst(110, [toolUse('t2', 'Bash', { description: 'Again' })])]);
  const row = one({ fold: f }, [notification(20, 'a1', 'completed', { result: 'Done.' })], T0 + 120_000);

  assert.equal(row.state, 'working');
  assert.equal(row.activity.label, 'Bash: Again');
});

test('a fold made from one last line (the page\'s, before agents-api sends rows) does not keep a finished agent Working', () => {
  const f = fold([asst(10, [toolUse('t1', 'Bash', { description: 'Long ago' })])]);

  assert.equal(m.subagentRows({ subs: [{ id: 'a1', fold: f, tailOnly: true }] }, T0 + 2 * 3600_000)[0].state, 'done');
  assert.equal(m.subagentRows({ subs: [{ id: 'a1', fold: f, tailOnly: true }] }, T0 + 5 * 60_000)[0].state, 'working');
});

test('background shells and Monitors are rows too, ended by their notification, a stop, or a Monitor\'s timeout', () => {
  const main = [
    asst(1, [toolUse('b1', 'Bash', { command: 'sleep 60', description: 'Wait for the build', run_in_background: true })]),
    user(2, [result('b1', 'Command running in background with ID: bsh1. Output is being written to: /tmp/x')]),
    asst(3, [toolUse('m1', 'Monitor', { description: 'release steps', timeout_ms: 60_000 })]),
    user(4, [result('m1', 'Monitor started (task bmon1, expires in 1m)')]),
  ];
  const rows = m.subagentRows({ ledger: ledger(main) }, T0 + 30_000);

  assert.deepEqual(rows.map((r) => [r.id, r.kind, r.state, r.name]), [['bsh1', 'shell', 'working', 'Wait for the build'], ['bmon1', 'monitor', 'working', 'release steps']]);
  const later = m.subagentRows({ ledger: ledger([...main, notification(40, 'bsh1', 'completed')]) }, T0 + 120_000);

  assert.deepEqual(later.map((r) => r.state), ['done', 'done']);
  assert.equal(m.stripLine(later).text, '2 tasks · all done');
});

test('turnAt is the person\'s last prompt, not a notification or a tool result', () => {
  const l = ledger([
    JSON.stringify({ type: 'user', timestamp: at(5), origin: { kind: 'human' }, promptSource: 'typed', message: { role: 'user', content: 'Do it' } }),
    notification(9, 'a1', 'completed'),
    user(10, [result('x')]),
  ]);

  assert.equal(l.turnAt, at(5));
});

/* ── What each surface draws ───────────────────────────────────────────────────────────────── */

const many = (n, state = 'working') => Array.from({ length: n }, (_, i) => ({
  id: `a${ i }`, kind: 'agent', name: ['Fix Claude CLI conversation gaps', 'PM review of the Pull request view'][i] || `Task ${ i }`, state, startedAt: at(i), endedAt: state === 'done' ? at(100 + i) : '', type: i % 3 ? 'general-purpose' : 'Explore', parentId: '', depth: 1, activity: null, result: null,
}));

test('the status line says it once: waiting or working, done, failed, needs you, and the first two names', () => {
  assert.equal(m.stripLine([...many(7), ...many(17, 'done').map((r) => ({ ...r, id: `d${ r.id }` }))], true).text, 'Waiting on 7 subagents · 17 done · Fix Claude CLI co…, PM review of the…');
  assert.equal(m.stripLine(many(3)).text, '3 subagents working · Fix Claude CLI co…, PM review of the…');
  assert.equal(m.stripLine(many(24, 'done')).text, '24 subagents · all done');
  assert.equal(m.stripLine([...many(2), { ...many(1, 'failed')[0], id: 'f' }, { ...many(1, 'waiting')[0], id: 'w', name: 'Asker' }], false).text, '3 subagents working · 1 failed · 1 needs you · Asker, Fix Claude CLI co…');
  assert.equal(m.stripLine(many(2)).live, 2);
});

test('4, 5: the opened list is urgent first, then working longest first, then done newest first; what ended before the turn is the panel\'s', () => {
  const rows = [
    ...many(3).map((r, i) => ({ ...r, id: `w${ i }`, startedAt: at(10 - i) })),
    ...many(2, 'done').map((r, i) => ({ ...r, id: `d${ i }`, endedAt: at(200 + i) })),
    { ...many(1, 'waiting')[0], id: 'q' },
  ];

  assert.deepEqual(m.stripList(rows).map((r) => r.id), ['q', 'w2', 'w1', 'w0', 'd1', 'd0']);
  assert.deepEqual(m.stripList(rows, at(300)).map((r) => r.id), ['q', 'w2', 'w1', 'w0']);
});

test('19, 20: the panel goes Needs you, Working (longest first), Done (newest first, 5 then "Show N more"), Stopped, Earlier; a filter keeps Explore', () => {
  const rows = [
    ...many(3).map((r, i) => ({ ...r, id: `w${ i }`, startedAt: at(10 - i) })),
    ...many(12, 'done').map((r, i) => ({ ...r, id: `d${ i }`, endedAt: at(200 + i) })),
    { ...many(1, 'failed')[0], id: 'f', endedAt: at(260) },
    { ...many(1, 'stopped')[0], id: 's', endedAt: at(300) },
  ];
  const panel = m.panelOf(rows);

  assert.deepEqual(panel.map((s) => s.key), ['needs', 'working', 'done', 'stopped']);
  assert.deepEqual(panel[1].rows.map((r) => r.id), ['w2', 'w1', 'w0']);
  assert.deepEqual(panel[2].rows.map((r) => r.id), ['d11', 'd10', 'd9', 'd8', 'd7']);
  assert.equal(panel[2].hidden, 7);
  assert.equal(panel[3].folded, true);
  assert.ok(rows.length > m.FILTER_FROM);
  const explore = m.panelOf(rows, { filter: 'explore' }).flatMap((s) => s.rows);

  assert.ok(explore.length > 0 && explore.every((r) => r.type === 'Explore'));
  const earlier = m.panelOf(rows, { turnAt: at(250) });

  assert.equal(earlier.find((s) => s.key === 'earlier').rows.length, 12, 'what ended before the turn folds into Earlier');
  assert.equal(earlier.find((s) => s.key === 'working').rows.length, 3, 'what is still going never does');
});

test('29: ten ending at once are one announcement', () => {
  const before = Object.fromEntries(many(10).map((r) => [r.id, 'working']));

  assert.equal(m.endedSince(before, many(10, 'done')), '10 subagents finished');
  assert.equal(m.endedSince(before, [{ ...many(1, 'done')[0] }]), 'Fix Claude CLI conversation gaps finished');
  assert.equal(m.endedSince({ a0: 'done' }, many(1, 'done')), '', 'what had already ended is not news');
});

test('every state has a word and an icon, and Done is not drawn in a livelier tone than Working', () => {
  for (const state of m.STATES) {
    assert.ok(m.STATE_WORD[state] && m.STATE_LOOK[state].icon, state);
  }
  assert.equal(m.STATE_LOOK.done.tone, 'muted');
  assert.equal(m.STATE_LOOK.working.tone, 'working');
});

test('words: link syntax, markup and step headers never reach a row', () => {
  assert.equal(m.plainLine('Created At: 2026\n**Read** [the spec](x.md) and `run` it'), 'Read the spec and run it');
  assert.equal(m.elapsedText(65_000), '1m 05s');
  assert.equal(m.elapsedText(3 * 3600_000 + 4 * 60_000), '3h 04m');
  assert.equal(m.launchRow([{ id: 'a9', launchId: 'toolu_x' }], { name: 'Agent', id: 'toolu_x' }).id, 'a9');
  assert.equal(m.launchRow([{ id: 'a9f3c2d1e0b4a5c6d', launchId: '' }], { name: 'Agent', id: 'toolu_y', result: 'agentId: a9f3c2d1e0b4a5c6d (internal)' }).id, 'a9f3c2d1e0b4a5c6d');
  assert.equal(m.launchRow([{ id: 'a9' }], { name: 'Bash', id: 'toolu_x' }), null);
});

/* ── agents-api's reader ───────────────────────────────────────────────────────────────────── */

function fixtureDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subagents-'));
  const main = path.join(dir, 'sess.jsonl');

  fs.mkdirSync(path.join(dir, 'sess', 'subagents'), { recursive: true });

  return { dir, main, sub: (id) => path.join(dir, 'sess', 'subagents', `agent-${ id }.jsonl`), meta: (id) => path.join(dir, 'sess', 'subagents', `agent-${ id }.meta.json`) };
}

function spyIo() {
  const reads = [];

  return {
    reads,
    io: {
      stat: async(p) => {
        try {
          const st = fs.statSync(p);

          return { size: st.size, mtimeMs: st.mtimeMs };
        } catch {
          return null;
        }
      },
      read: async(p, from, length) => {
        reads.push({ p, from, length });
        const fd = fs.openSync(p, 'r');

        try {
          const buf = Buffer.alloc(length);
          const n = fs.readSync(fd, buf, 0, length, from);

          return buf.subarray(0, n).toString('utf8');
        } finally {
          fs.closeSync(fd);
        }
      },
      list: async(d) => fs.readdirSync(d),
    },
  };
}

test('33: the reader follows each file from its offset: a tick reads what was appended, at most 64 KB a subagent, never a whole file again', async() => {
  const f = fixtureDir();
  // Two messages in turn, so each line is a message of its own and is counted.
  const filler = ['fa', 'fb'].map((id) => `${ asst(1, [{ type: 'text', text: 'x'.repeat(2000) }], { id, usage: { input_tokens: 1, output_tokens: 1 } }) }\n`).join('');
  const big = Buffer.from(filler.repeat(Math.ceil(24 * 1024 * 1024 / filler.length)));

  fs.writeFileSync(f.main, `${ JSON.stringify({ type: 'user', timestamp: at(0), origin: { kind: 'human' }, message: { role: 'user', content: 'Start' } }) }\n`);
  fs.writeFileSync(f.sub('big'), Buffer.concat([big, Buffer.from(`${ asst(50, [toolUse('t9', 'Bash', { description: 'Still going' })]) }\n`)]));
  fs.writeFileSync(f.meta('big'), JSON.stringify({ name: 'pm-big', agentType: 'general-purpose', spawnDepth: 1, toolUseId: 'toolu_big' }));
  for (let i = 0; i < 23; i++) {
    fs.writeFileSync(f.sub(`s${ i }`), `${ user(0, 'go') }\n${ asst(5, [{ type: 'text', text: 'ok' }], { stop: 'end_turn' }) }\n`);
  }
  const { io, reads } = spyIo();
  const queued = [];
  const reader = m.subagentReader(io, { later: (fn) => queued.push(fn) });

  let rows = await reader.rows(f.main, { now: T0 + 60_000 });

  assert.equal(rows.length, 24);
  const big1 = rows.find((r) => r.id === 'big');

  assert.equal(big1.name, 'pm-big');
  assert.equal(big1.state, 'working');
  assert.equal(big1.activity.label, 'Bash: Still going');
  const firstBig = reads.filter((r) => r.p === f.sub('big'));

  assert.ok(firstBig.every((r) => r.length <= 65_536), 'no read of the big file over 64 KB');
  assert.ok(firstBig.reduce((n, r) => n + r.length, 0) <= 65_536 + 4096, 'its tail and its first line, nothing more');

  // Nothing appended: the next tick reads nothing of any subagent.
  reads.length = 0;
  rows = await reader.rows(f.main, { now: T0 + 61_000 });
  assert.equal(reads.length, 0, 'no file reads on an unchanged tick');
  assert.equal(reads.filter((r) => r.p.includes('/subagents/agent-') && r.p.endsWith('.jsonl')).length, 0);

  // Appended: only the new bytes.
  const more = `${ user(60, [result('t9')]) }\n${ asst(61, [{ type: 'text', text: 'All done.' }], { stop: 'end_turn' }) }\n`;

  fs.appendFileSync(f.sub('big'), more);
  reads.length = 0;
  rows = await reader.rows(f.main, { now: T0 + 62_000 });
  const tick = reads.filter((r) => r.p === f.sub('big'));

  assert.equal(tick.length, 1);
  assert.equal(tick[0].length, Buffer.byteLength(more));
  assert.equal(rows.find((r) => r.id === 'big').activity.label, 'All done.');

  // The bytes before the tail are counted afterwards, a megabyte a slice, between reads.
  while (queued.length) {
    await queued.shift()();
  }
  rows = await reader.rows(f.main, { now: T0 + 3600_000 });
  assert.ok(rows.find((r) => r.id === 'big').tokens > 20_000, 'the backfill counted the history\'s tokens');
  fs.rmSync(f.dir, { recursive: true, force: true });
});

test('the reader picks up notifications appended to the main transcript, and the meta\'s parent', async() => {
  const f = fixtureDir();

  fs.writeFileSync(f.main, `${ asst(1, [toolUse('toolu_a', 'Agent', { description: 'Audit', name: 'auditor', subagent_type: 'general-purpose' })]) }\n${ user(2, [result('toolu_a', 'Async agent launched successfully. agentId: a0d1e2f3a4b5c6d7e (internal ID)')]) }\n`);
  fs.writeFileSync(f.sub('a0d1e2f3a4b5c6d7e'), `${ user(2, 'Audit') }\n${ asst(3, [toolUse('t', 'Read', { file_path: '/a/b/c.md' })]) }\n`);
  fs.writeFileSync(f.sub('b1c2d3e4f5a6b7c8d'), `${ user(4, 'Map') }\n${ asst(5, [toolUse('u', 'Grep', { pattern: 'x' })]) }\n`);
  fs.writeFileSync(f.meta('b1c2d3e4f5a6b7c8d'), JSON.stringify({ description: 'Map it', agentType: 'Explore', spawnDepth: 2, parentAgentId: 'a0d1e2f3a4b5c6d7e' }));
  const { io } = spyIo();
  const reader = m.subagentReader(io, { later: () => {} });
  let rows = await reader.rows(f.main, { now: T0 + 10_000 });

  assert.equal(rows.find((r) => r.id === 'a0d1e2f3a4b5c6d7e').name, 'auditor', 'named by its Agent call when it has no meta');
  assert.equal(rows.find((r) => r.id === 'a0d1e2f3a4b5c6d7e').launchId, 'toolu_a');
  assert.equal(rows.find((r) => r.id === 'b1c2d3e4f5a6b7c8d').parentId, 'a0d1e2f3a4b5c6d7e');
  fs.appendFileSync(f.main, `${ notification(20, 'a0d1e2f3a4b5c6d7e', 'completed', { result: 'Audit finished.', toolUseId: 'toolu_a', usage: '<tool_uses>3</tool_uses><duration_ms>18000</duration_ms>' }) }\n`);
  rows = await reader.rows(f.main, { now: T0 + 30_000 });
  assert.equal(rows.find((r) => r.id === 'a0d1e2f3a4b5c6d7e').state, 'done');
  assert.equal(rows.find((r) => r.id === 'a0d1e2f3a4b5c6d7e').result.summary, 'Audit finished.');
  fs.rmSync(f.dir, { recursive: true, force: true });
});

test('a row made from one last line claims no cost of its own: only what a notification counted', () => {
  const f = fold([asst(10, [{ type: 'text', text: 'x' }], { usage: { input_tokens: 5000, output_tokens: 5000 } })]);

  assert.equal(m.subagentRows({ subs: [{ id: 'a1', fold: f, tailOnly: true }] }, T0 + 60_000)[0].usd, null);
  assert.equal(m.subagentRows({ subs: [{ id: 'a1', fold: f, tailOnly: true }] }, T0 + 60_000)[0].tokens, 0);
  assert.equal(m.subagentRows({ subs: [{ id: 'a1', fold: f, tailOnly: true }], ledger: ledger([notification(20, 'a1', 'completed', { usage: '<subagent_tokens>9000</subagent_tokens>' })]) }, T0 + 60_000)[0].tokens, 9000);
});

test('5: an agent resumed by a message counts its time from the resume, not from the day it started', () => {
  const f = fold([user(0, 'Start'), asst(10, [{ type: 'text', text: 'Done.' }], { stop: 'end_turn' }), user(80_000, 'One more thing'), asst(80_010, [toolUse('t', 'Bash', { description: 'Again' })])]);
  const row = one({ fold: f }, [], T0 + 80_070_000);

  assert.equal(row.state, 'working');
  assert.equal(row.runFrom, at(80_000));
  assert.equal(m.rowElapsed(row, T0 + 80_070_000), '1m 10s');
  // A tool's result is not a resume.
  assert.equal(fold([user(0, 'go'), asst(5, [toolUse('t', 'Read', {})]), user(6, [result('t')])]).resumedAt, '');
});

test('4: what a backfill counted is kept, so a later first sight counts only what was added since', async() => {
  const f = fixtureDir();
  const filler = ['fa', 'fb'].map((id) => `${ asst(1, [{ type: 'text', text: 'x'.repeat(2000) }], { id, usage: { input_tokens: 1, output_tokens: 1 } }) }\n`).join('');

  fs.writeFileSync(f.main, `${ user(0, 'Start') }\n`);
  fs.writeFileSync(f.sub('big'), filler.repeat(1500));
  let store = null;
  const saved = [];
  const run = async(now) => {
    const { io, reads } = spyIo();
    const queued = [];
    const pendingSaves = [];
    const save = (v) => {
      const p = (async() => {
        store = JSON.parse(JSON.stringify(v));
        saved.push(1);
      })();

      pendingSaves.push(p);

      return p;
    };
    const reader = m.subagentReader({ ...io, load: async() => store, save }, { later: (fn) => queued.push(fn), backfillChunk: 1 << 20 });

    await reader.rows(f.main, { now });
    while (queued.length) {
      await queued.shift()();
    }
    await Promise.all(pendingSaves);

    return { rows: await reader.rows(f.main, { now }), reads };
  };
  const first = await run(T0);
  const tokens = first.rows[0].tokens;

  assert.ok(saved.length >= 1, 'kept once the backfill finished');
  assert.ok(tokens > 2000);
  // More is written, and a new reader (a restart, or the conversation dropped from the eight) looks again.
  fs.appendFileSync(f.sub('big'), filler.repeat(100));
  const second = await run(T0 + 1000);
  const fromZero = second.reads.filter((r) => r.p === f.sub('big') && r.from === 0 && r.length > 4096);

  assert.equal(fromZero.length, 0, 'the kept part is not read again');
  assert.ok(second.rows[0].tokens >= tokens, 'and the totals carry on from it');
  fs.rmSync(f.dir, { recursive: true, force: true });
});

test('agy rows have their times, cost and activity: from the parent\'s calls and notes in the page, and each transcript in agents-api', async() => {
  // The page: started when invoke_subagent ran (by id or role), ended when it reported.
  const tails = [{ id: 'c0ffee00-1111', name: 'Reviewer', at: T0 / 1000 + 300, last: 'Done' }];
  const notes = [{ text: 'Report from Reviewer', detail: 'All good.\nMore.', at: at(300) }];
  const row = m.subagentRows({ cli: 'agy', subs: m.agySubs(tails, [], notes, { Reviewer: at(60) }) }, T0 + 600_000)[0];

  assert.equal(row.state, 'done');
  assert.equal(row.startedAt, at(60));
  assert.equal(m.rowElapsed(row, T0 + 600_000), '4m 00s');
  assert.equal(row.result.summary, 'All good.');
  assert.equal(m.launchRow([row], { name: 'invoke_subagent', id: 'call-1', result: '{"conversationId": "c0ffee00-1111"}' }).id, 'c0ffee00-1111');

  // agents-api: each subagent's own transcript, followed like claude's.
  const step = (s, extra) => JSON.stringify({ step_index: s, created_at: at(s), ...extra });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-'));
  const parent = path.join(dir, 'parent-uuid');
  const kid = path.join(dir, 'c0ffee00-1111');

  fs.mkdirSync(path.join(parent, '.system_generated', 'logs'), { recursive: true });
  fs.mkdirSync(path.join(parent, '.system_generated', 'subagents'), { recursive: true });
  fs.mkdirSync(path.join(kid, '.system_generated', 'logs'), { recursive: true });
  fs.writeFileSync(path.join(parent, '.system_generated', 'logs', 'transcript_full.jsonl'), `${ step(0, { type: 'USER_INPUT', content: 'go' }) }\n`);
  fs.writeFileSync(path.join(parent, '.system_generated', 'subagents', 'c0ffee00-1111.json'), JSON.stringify({ conversationId: 'c0ffee00-1111', subagentDescriptor: { typeName: 'self', role: 'Reviewer' }, state: 'SUBAGENT_STATE_ALIVE' }));
  fs.writeFileSync(path.join(kid, '.system_generated', 'logs', 'transcript.jsonl'), [
    step(10, { type: 'SYSTEM_MESSAGE', content: 'task' }),
    step(20, { type: 'PLANNER_RESPONSE', model: 'gemini-4', input_tokens: 1000, cache_read_tokens: 9000, output_tokens: 100, tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm test' } }] }),
    step(30, { type: 'GENERIC', content: 'Created At: 2026-11-27\nok' }),
  ].join('\n') + '\n');
  const { io } = spyIo();
  const reader = m.subagentReader(io, { agyCost: (e) => (e.output_tokens || 0) / 1e4, later: () => {} });
  const [sent] = await reader.rows(path.join(parent, '.system_generated', 'logs', 'transcript_full.jsonl'), { cli: 'agy', now: T0 + 40_000 });

  assert.equal(sent.name, 'Reviewer');
  assert.equal(sent.startedAt, at(10));
  assert.equal(sent.tokens, 10_100);
  assert.equal(sent.usd, 0.01);
  assert.equal(sent.toolUses, 1);
  assert.equal(sent.activity.label, 'Run: npm test');
  assert.equal(m.costText(sent), '$0.01≈');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('5: a resume older than the follower\'s window is found by the backfill; until then the time runs from the window, not the first start', async() => {
  const f = fixtureDir();
  const work = (s) => `${ asst(s, [{ type: 'text', text: 'w'.repeat(1500) }], { id: `m${ s }` }) }\n`;
  let body = `${ user(0, 'Start') }\n${ asst(10, [{ type: 'text', text: 'Done.' }], { stop: 'end_turn' }) }\n`;

  // Resumed a day later by a message, then a long stretch of work past the 64 KB the follower reads.
  body += `${ user(86_400, '<agent-message from="pm">One more thing</agent-message>') }\n`;
  for (let i = 1; i <= 120; i++) {
    body += work(86_400 + i * 10);
  }
  body += `${ asst(86_400 + 1300, [toolUse('t9', 'Bash', { description: 'Still at it' })]) }\n`;
  fs.writeFileSync(f.main, `${ user(0, 'go') }\n`);
  fs.writeFileSync(f.sub('res'), body);
  const { io } = spyIo();
  const queued = [];
  const reader = m.subagentReader(io, { later: (fn) => queued.push(fn) });
  const now = T0 + (86_400 + 1360) * 1000;
  let [row] = await reader.rows(f.main, { now });

  assert.equal(row.state, 'working');
  assert.ok(row.runFrom > at(86_400) && row.runFrom <= at(86_400 + 1300), `from the window while the history is unread, not the first start: ${ row.runFrom }`);
  assert.notEqual(m.rowElapsed(row, now).slice(-1), 'h');
  while (queued.length) {
    await queued.shift()();
  }
  [row] = await reader.rows(f.main, { now });
  assert.equal(row.runFrom, at(86_400), 'from the resume, once the backfill has read it');
  assert.equal(m.rowElapsed(row, now), '22m 40s');
  // A tool's result and a meta line are not resumes; the first prompt is not one either.
  assert.equal(fold([user(0, 'go'), asst(1, [toolUse('t', 'Read', {})]), user(2, [result('t')])]).resumedAt, '');
  assert.equal(fold([JSON.stringify({ type: 'user', isMeta: true, timestamp: at(5), message: { content: 'caveat' } })]).resumedAt, '');
  fs.rmSync(f.dir, { recursive: true, force: true });
});

test('5: working again after its completion notice, a row made from only a tail counts from that notice', () => {
  const f = fold([asst(90_000, [toolUse('t', 'Bash', { description: 'Again' })])]);
  const row = m.subagentRows({ subs: [{ id: 'a1', fold: f, tailOnly: true }], ledger: ledger([asst(0, [toolUse('toolu_a', 'Agent', { description: 'x' })]), notification(600, 'a1', 'completed')]) }, T0 + 90_060_000)[0];

  assert.equal(row.state, 'working');
  assert.equal(row.runFrom, at(600));
});
