// What each conversation has cost, from claude's status line to the chat and the workspace's
// "For review" line: the status line writes it beside the hook's state file (seed/chat-hook.mjs),
// agents-api reads it, or the transcript's last `cost-state`, into each conversation's record
// (agent-conversations.mjs, seed/agent/state-api.mjs), dev-api carries it on the document's row
// (dev-api/agents-listing.mjs), and the page reads it out of the document (conversation-cost.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  costIn, liveCostOf, conversationCost, foldConversation,
} from '../agent-conversations.mjs';
import { agentsListingRow } from '../dev-api/agents-listing.mjs';
import { conversationCostIn, conversationsCostIn, chatCost } from '../conversation-cost.mjs';
import { deriveState, parseEntries } from '../chat-state.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const TRANSCRIPT = '/workspace/.home/.claude/projects/-workspaces-ws-dashboard/u1.jsonl';

const costLine = (usd, sessionId = 'u1') => JSON.stringify({
  type: 'cost-state', sessionId, totalCostUSD: usd, modelUsage: {},
});

test('a transcript\'s cost is its last cost-state line; a cut line, a quoted one and none are not a cost', () => {
  const text = [
    costLine(1.5),
    JSON.stringify({ type: 'user', message: { content: 'it said "type":"cost-state" here' } }),
    costLine(4.25),
    '{"type":"cost-state","totalCostUSD":9',
  ].join('\n');

  assert.equal(costIn(text), 4.25);
  assert.equal(costIn(JSON.stringify({ type: 'ai-title', aiTitle: 'x' })), null);
  assert.equal(costIn(costLine(-1)), null, 'nothing below nothing');
  assert.equal(costIn(''), null);
});

test('the status line\'s figure counts only for the session the conversation is on now', () => {
  const live = JSON.stringify({ usd: 7.5, sessionId: 'u1', at: '2026-11-17T20:00:00.000Z' });

  assert.equal(liveCostOf(live, TRANSCRIPT), 7.5);
  // An id handed out again, or a pane that moved to another transcript: another session's figure.
  assert.equal(liveCostOf(live, TRANSCRIPT.replace('u1', 'u2')), null);
  assert.equal(liveCostOf(live, ''), null);
  assert.equal(liveCostOf('{"usd":', TRANSCRIPT), null, 'caught mid-write');
  assert.equal(liveCostOf('', TRANSCRIPT), null);
  assert.equal(liveCostOf(JSON.stringify({ usd: -2, sessionId: 'u1' }), TRANSCRIPT), null);
});

test('a conversation\'s cost is the larger of the two figures, and null when neither is known', () => {
  assert.equal(conversationCost(7.5, 4.25), 7.5, 'the transcript is behind a session still running');
  assert.equal(conversationCost(null, 4.25), 4.25, 'no reply since the status line was set up');
  assert.equal(conversationCost(3, null), 3);
  assert.equal(conversationCost(0, null), 0, 'a session that has cost nothing has a cost');
  assert.equal(conversationCost(null, null), null);
});

test('the record carries the cost, and its rev moves when the cost does and not otherwise', () => {
  const held = new Map();
  const dir = (cost) => ({
    id: 'p-ws-1', born: '2026-11-17T00:00:00.000Z', stamped: true, title: 'Fix', cli: 'claude', cost,
  });
  const fact = {
    alive: true, resting: false, wroteAgo: 400, event: 'Stop', notification: '', at: '2026-11-17T19:00:00.000Z', transcript: TRANSCRIPT, stamp: Date.parse('2026-11-17T19:00:00.000Z'),
  };
  const first = foldConversation(held, dir(1.25), fact, { at: Date.now(), now: 1_000 });

  assert.equal(first.record.cost, 1.25);
  const same = foldConversation(held, dir(1.25), fact, { at: Date.now(), now: 2_000 });

  assert.equal(same.moved, false);
  assert.equal(same.record.rev, first.record.rev);
  const more = foldConversation(held, dir(2.5), fact, { at: Date.now(), now: 3_000 });

  assert.equal(more.moved, true, 'the stream carries a record whose rev moved, so a new cost has to move it');
  assert.ok(more.record.rev > first.record.rev);
  assert.equal(foldConversation(held, dir(undefined), fact, { at: Date.now(), now: 4_000 }).record.cost, null);
});

test('dev-api carries the cost on the document\'s row, and anything that is not a cost as null', () => {
  const record = (cost) => ({
    id: 'p-ws-1', state: 'idle', born: '', alive: true, wroteAgo: 3, cost,
  });

  assert.equal(agentsListingRow(record(12.5)).cost, 12.5);
  assert.equal(agentsListingRow(record(0)).cost, 0);
  for (const cost of [null, undefined, 'x', -1, '']) {
    assert.equal(agentsListingRow(record(cost)).cost, null, String(cost));
  }
});

test('the page: one conversation\'s cost, a workspace\'s total over the ones it has, and what a chat shows', () => {
  const answer = {
    conversations: [
      { id: 'p-ws-1', workspace: 'ws', cost: 10.5 },
      { id: 'p-ws-2', workspace: 'ws', cost: 2.25 },
      { id: 'p-ws-3', workspace: 'ws', cost: null },
      { id: 'p-ws-4', workspace: 'ws' },
      { id: 'p-other-1', workspace: 'other', cost: 99 },
    ],
  };

  assert.equal(conversationCostIn(answer, 'p-ws-1'), 10.5);
  assert.equal(conversationCostIn(answer, 'p-ws-3'), null);
  assert.equal(conversationCostIn(answer, 'p-ws-4'), null, 'a dev-api older than the field');
  assert.equal(conversationCostIn(answer, 'p-nope-1'), null);
  assert.equal(conversationCostIn(null, 'p-ws-1'), null);
  // Over the ids it is given - the rail's tabs - and only the ones with a figure counted as known.
  assert.deepEqual(conversationsCostIn(answer, ['p-ws-1', 'p-ws-2', 'p-ws-3', 'p-ws-4']), { usd: 12.75, known: 2 });
  assert.deepEqual(conversationsCostIn(answer, []), { usd: 0, known: 0 });

  assert.equal(chatCost(10.5, 4), 10.5);
  assert.equal(chatCost(null, 4), 4, 'the transcript\'s figure until the document has one');
  assert.equal(chatCost(null, undefined), null);
  assert.equal(chatCost(0, 0), null, 'nothing to say');
});

function listen(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler);

    s.listen(0, '127.0.0.1', () => resolve(s));
  });
}

async function runHook(args, payload) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cost-hook-'));
  const rang = [];
  const fake = await listen((req, res) => {
    rang.push(`${ req.method } ${ req.url }`);
    res.end('{}');
  });
  let out = '';

  // Beside the modules it reads, as in /seed.
  fs.mkdirSync(path.join(home, 'seed'));
  for (const file of ['seed/chat-hook.mjs', 'agent-conversations.mjs', 'agent-activity.mjs', 'conversation-id.mjs']) {
    fs.copyFileSync(path.join(PKG, file), path.join(home, 'seed', path.basename(file)));
  }
  try {
    await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(home, 'seed/chat-hook.mjs'), ...args], {
        env: {
          ...process.env, HOME: path.join(home, '.home'), MC_SESSION: 'p-ws-1', CLAUDE_HARNESS_API: `http://127.0.0.1:${ fake.address().port }`,
        },
        stdio: ['pipe', 'pipe', 'ignore'],
      });

      child.stdout.on('data', (chunk) => {
        out += chunk;
      });
      child.on('error', reject);
      child.on('exit', resolve);
      // One that ends without reading it closes it first: what it did is what is checked.
      child.stdin.on('error', () => {});
      child.stdin.end(JSON.stringify(payload));
    });
    const sessions = path.join(home, 'sessions');

    return {
      out, rang, files: fs.existsSync(sessions) ? fs.readdirSync(sessions).sort() : [], cost: fs.existsSync(path.join(sessions, 'p-ws-1.cost.json')) ? JSON.parse(fs.readFileSync(path.join(sessions, 'p-ws-1.cost.json'), 'utf8')) : null,
    };
  } finally {
    fake.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test('the status line writes the session\'s cost beside the state file, prints nothing, and is no hook firing', async() => {
  const status = await runHook(['status'], { session_id: 'u1', cost: { total_cost_usd: 3.75, total_duration_ms: 9 } });

  assert.equal(status.out, '', 'whatever it printed would be drawn under the prompt');
  assert.deepEqual(status.files, ['p-ws-1.cost.json'], 'no state file and no event log: nothing happened as far as the chat is concerned');
  assert.equal(status.cost.usd, 3.75);
  assert.equal(status.cost.sessionId, 'u1');
  assert.deepEqual(status.rang, [], 'no doorbell: the listing finds it on its own read');

  const nothing = await runHook(['status'], { session_id: 'u1' });

  assert.deepEqual(nothing.files, [], 'no cost in the payload, no file');

  // And a hook firing leaves the cost alone, as it always left everything but its own two files.
  const stop = await runHook([], { hook_event_name: 'Stop', session_id: 'u1' });

  assert.deepEqual(stop.files, ['p-ws-1.events.jsonl', 'p-ws-1.state.json']);
});

test('the seed: the status line is registered unless somebody set their own, and a reused id starts with no cost', () => {
  const defaults = read('seed/claude-defaults.mjs');

  assert.match(defaults, /const STATUS_LINE = 'node \/seed\/chat-hook\.mjs status';/);
  assert.match(defaults, /\} else if \(!settings\.statusLine && !missingScript\(STATUS_LINE\)\) \{\n\s+settings\.statusLine = \{ type: 'command', command: STATUS_LINE \};/);
  assert.match(defaults, /if \(settings\.statusLine\?\.command === STATUS_LINE && missingScript\(STATUS_LINE\)\) \{\n\s+delete settings\.statusLine;/);
  assert.match(read('seed/agent/sessions.sh'), /rm -f "\$QUEUE_DIR\/\$id" "\$QUEUE_DIR\/\.\$id\.said" "\$SESSIONS\/\$id\.context\.md" "\$SESSIONS\/\$id\.by" "\$SESSIONS\/\$id\.cost\.json"/);
});

test('agents-api: each identity read takes the status line\'s file and the transcript\'s last cost-state', () => {
  const api = read('seed/agent/state-api.mjs');

  assert.match(api, /transcript \? readSmall\(`\$\{ SESSIONS_DIR \}\/\$\{ id \}\.cost\.json`\) : ''/);
  assert.match(api, /cost: {4}lib\.conversationCost\(lib\.liveCostOf\(live, transcript\), recorded\),/);
  // The search back goes on until it has both, the cost being the CLI's flush and not always near the title.
  assert.match(api, /end > 0 && \(!title \|\| cost === null\) && stat\.size - end < TITLE_SCAN_MAX/);
  assert.match(api, /Object\.assign\(held, \{ size: stat\.size, title: title \|\| held\.title, cost: cost \?\? held\.cost \}\);/);
});

test('a chat\'s cost never goes down, and is never that of the last chat to have its id (2026-12-24, $10.87 on a new one)', () => {
  const source = read('chat-conversation.ts');
  const from = source.indexOf("  let costFloorPane = '';");
  const body = source.slice(from, source.indexOf('\n  });\n', from) + 7).replace('computed<number | null>', 'computed').replace(/\(c: any\)/g, '(c)');
  const heardList = { value: null };
  const paneId = { value: 'agent-6' };
  const state = { value: { cost: null } };
  const cost = new Function('computed', 'chatCost', 'conversationCostIn', 'heardList', 'paneId', 'state', `${ body }\nreturn sessionCost;`)((f) => f, chatCost, conversationCostIn, heardList, paneId, state);
  const hear = (row) => {
    heardList.value = { conversations: [{ id: 'agent-6', ...row }] };

    return cost();
  };

  assert.equal(cost(), null, 'nothing heard yet');
  assert.equal(hear({ state: 'gone', born: '2026-12-15T10:00:00.000Z', cost: 10.87 }), null, 'the ended one\'s, still in the document');
  assert.equal(hear({ state: 'idle', born: '2026-12-15T10:00:00.000Z', cost: 10.87 }), 10.87);
  assert.equal(hear({ state: 'idle', born: '2026-12-15T10:00:00.000Z', cost: null }), 10.87, 'the same chat keeps its highest');
  assert.equal(hear({ state: 'idle', born: '2026-12-24T19:38:39.487Z', cost: null }), null, 'another chat under the id starts at none');
  assert.equal(hear({ state: 'idle', born: '2026-12-24T19:38:39.487Z', cost: 0.2 }), 0.2);
});

test('the page: the chat line and the sidebar\'s workspace card read the document\'s cost', () => {
  const pane = read('components/ChatPane.vue');

  // The cost beside the model chip in the composer (2026-11-27, "move the price to be adjacent to the model
  // selector"), with its thousands, and named for what it is.
  const composer = pane.slice(pane.indexOf("@click=\"toggleMenu('model')\""), pane.indexOf('data-testid="chat-send"'));

  assert.match(composer, /<UiText\n\s*v-if="sessionCost"\n\s*size="xs"\n\s*tone="muted"\n\s*tabular\n\s*nowrap\n\s*title="Cost of this conversation so far"/);
  assert.match(pane, /toLocaleString\('en-US', \{ style: 'currency', currency: 'USD' \}\)/);
  assert.doesNotMatch(pane.slice(pane.indexOf('data-testid="chat-status-row"'), pane.indexOf('My messages\n')), /sessionCost/, 'not in the status row');
  assert.doesNotMatch(pane, /state\.cost\.totalCostUSD\.toFixed/);
  assert.match(read('chat-conversation.ts'), /const listed = row && row\.state !== 'gone';[\s\S]*?const raw = chatCost\(\n\s+listed \? conversationCostIn\(heardList\.value, paneId\.value\) : null,\n\s+state\.value\?\.cost\?\.totalCostUSD,/);

  // Not on the workspace page any more (2026-11-26): the "For review" row was clutter.
  const rail = read('components/WorkspaceRail.vue');

  assert.doesNotMatch(rail, /dev-for-review-cost|chatCost/);
});

test('a workspace\'s cost is the sum of the conversations the document lists for it', async() => {
  const { workspaceCostIn } = await import('../conversation-cost.mjs');
  const answer = {
    conversations: [
      { id: 'p-a-1', workspace: 'a', cost: 1.25 },
      { id: 'p-a-2', workspace: 'a', cost: null },
      { id: 'p-a-3', workspace: 'a', cost: 0.75 },
      { id: 'p-b-1', workspace: 'b', cost: 9 },
      { id: 'agent-1', cost: 4 },
    ],
  };

  assert.deepEqual(workspaceCostIn(answer, 'a'), { usd: 2, known: 2 });
  assert.deepEqual(workspaceCostIn(answer, 'c'), { usd: 0, known: 0 });
  assert.deepEqual(workspaceCostIn(null, 'a'), { usd: 0, known: 0 });
});

test('Antigravity (agy) transcript cost estimation, liveCostOf brain path matching, and chat-hook integration', async() => {
  const agyTranscript = [
    JSON.stringify({
      type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-medium', input_tokens: 1_000_000, cache_read_tokens: 0, output_tokens: 100_000,
    }),
    JSON.stringify({
      type: 'PLANNER_RESPONSE', model: 'claude-opus-5-5-medium', input_tokens: 100_000, cache_read_tokens: 1_000_000, output_tokens: 10_000,
    }),
  ].join('\n');

  // gemini-4-neon: 1.25 + 1.00 = 2.25; claude-opus-5-5: 0.50 + 0.50 + 0.25 = 1.25 -> 3.50 total
  assert.equal(costIn(agyTranscript), 3.5);
  const derived = deriveState({ entries: parseEntries(agyTranscript.split('\n')), alive: true });

  assert.equal(derived.cost?.totalCostUSD, 3.5, 'chat-state derives estimated USD directly from agy transcript lines');
  assert.equal(
    liveCostOf(JSON.stringify({ usd: 3.5, sessionId: '5e4ae061-0f24-4e9a-bb0e-6a4f1eeb1521' }), '/workspace/.home/.gemini/antigravity-cli/brain/5e4ae061-0f24-4e9a-bb0e-6a4f1eeb1521/.system_generated/logs/transcript.jsonl'),
    3.5,
  );

  // Run chat-hook.mjs with an agy Stop payload pointing at a real temp transcript.
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-hook-cost-'));
  const transcriptPath = path.join(tmpDir, 'transcript.jsonl');

  try {
    fs.writeFileSync(transcriptPath, `${ agyTranscript }\n`);
    const res = await runHook(['Stop'], {
      hookEventName:  'Stop',
      conversationId: 'agy-conv-1',
      transcriptPath,
      cwd:            '/workspace/conversations',
    });

    assert.equal(res.out, '{}', 'agy hooks receive a JSON object on stdout');
    assert.equal(res.cost?.usd, 3.5);
    assert.equal(res.cost?.sessionId, 'agy-conv-1');
    assert.equal(res.cost?.estimated, true);
    assert.equal(res.rang.length, 1, 'Stop rings dev-api for the pane');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
