/**
 * A working conversation read as working from one listing to the next (2026-12-01).
 *
 * The person saw conversations flicker between working and not working, on their tabs and on every
 * workspace that takes its stage from them. Two months of turns were replayed through the rules
 * (sessions.sh's facts rebuilt from the transcripts' own timestamps and the hooks' log): 359 spells
 * of a running conversation read as not working, in 3,608 claude turns, from two facts the rules
 * could not see, and agy's turns had a third.
 *   - A prompt over about 500 characters - a skill's instructions, a pasted comment, the
 *     `<task-notification>` claude delivers when a background subagent finishes - left a state file
 *     whose first 800 bytes (all the listing carries) were not JSON, and the hook read as nothing:
 *     a turn quiet for ninety seconds was idle, and its title and cost went with its transcript.
 *   - A subagent running a test suite or a build writes nothing until the tool returns, and once the
 *     main agent had stopped to wait for it, ninety quiet seconds made the conversation idle.
 *   - agy's Stop with `fullyIdle: false` - background work still running, which agy takes up by
 *     itself - read as a turn ending: idle, then working again at agy's own TurnStart, and a stop
 *     counted that the person never saw.
 *
 * Each case replays the sequence that flickered through the same code agents-api runs, the real
 * sessions.sh and chat-hook.mjs among it, and asks for one steady answer.
 *
 * `node --test pkg/dev-extension/tests/conversation-flicker.test.mjs`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { activityBucket, AGY_AUTH_SETTLE_MS } from '../agent-activity.mjs';
import { parseStates, foldConversation, foldConversations } from '../agent-conversations.mjs';
import { agentsListingUnseen } from '../dev-api/agents-listing.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SEED = path.join(ROOT, 'seed');
const T0 = Date.parse('2026-12-01T02:00:00.000Z');
const POD = T0 - 3_600_000;
const iso = (ms) => new Date(ms).toISOString();
const TRANSCRIPT = '/workspace/.home/.claude/projects/-workspaces-lte-pr-1-dashboard/c4e94e83-4fd5-4b2f-a4fa-5b3a4caf89b4.jsonl';
/** What a workspace's first prompt looks like: a skill's instructions, well over the listing's 800 bytes. */
const LONG_PROMPT = `Use the my-pr-full-review skill to review https://github.com/rancher/dashboard/pull/19999. ${ 'Read every comment on the pull request and its issue first. '.repeat(30) }`;

/** One line of `sessions.sh states-all`, as it prints it: the state file's head cut at 800 bytes. */
function line(id, {
  alive = 'yes', wrote = -1, hook, sub, live = 0, open, main,
}) {
  const head = Buffer.from(JSON.stringify(hook)).subarray(0, 800).toString().replace(/[\n\t]/g, '');
  const cols = sub === undefined ? '' : `\t${ sub }\t${ live }${ open === undefined ? '' : `\t${ open }` }${ main === undefined ? '' : `\t${ main }` }`;

  return `${ id }\t${ alive }\t${ wrote }\t${ head }${ cols }`;
}

/** The fold over a run of listings, as agents-api makes them: each listing's states and whether its rev moved. */
function replay(id, listings) {
  const held = new Map();
  const dir = {
    id, born: iso(T0 - 7_200_000), stamped: true, title: 'Review #19999', cli: 'claude', cost: 1.5,
  };

  return listings.map(({ at, text }) => {
    const { facts } = parseStates(`${ text }\n@@end\n`);
    const { conversations, changed } = foldConversations(held, {
      dirs: [dir], facts, podStartedMs: POD, at, now: at,
    });

    return { state: conversations[0].state, changed, record: conversations[0] };
  });
}

test('a turn opened by a long prompt is working while its transcript is quiet, and keeps its hook', () => {
  const hook = {
    event: 'UserPromptSubmit', at: iso(T0), sessionId: 'c4e94e83-4fd5-4b2f-a4fa-5b3a4caf89b4', transcript: TRANSCRIPT, cwd: '/workspaces/lte-pr-1/dashboard', pid: 4242, prompt: LONG_PROMPT.slice(0, 2000),
  };

  assert.throws(() => JSON.parse(Buffer.from(JSON.stringify(hook)).subarray(0, 800).toString()), 'the head the listing carries is not JSON');
  // The turn: the transcript written for its first minute, then a test suite running for four, then written again.
  const listings = [];

  for (let s = 5; s <= 400; s += 5) {
    const lastWrite = s <= 60 ? s : (s < 300 ? 60 : s);

    listings.push({ at: T0 + s * 1000, text: line('p-lte-pr-1-1', { wrote: s - lastWrite, hook }) });
  }
  const read = replay('p-lte-pr-1-1', listings);

  assert.deepEqual([...new Set(read.map((r) => r.state))], ['working'], 'never idle inside the turn');
  assert.deepEqual(read.slice(1).filter((r) => r.changed), [], 'and its rev never moves for it');
  const { record } = read.at(-1);

  assert.equal(record.event, 'UserPromptSubmit');
  assert.equal(record.at, iso(T0));
  assert.equal(record.transcript, TRANSCRIPT, 'the transcript, which its title and cost are read from');
});

test('a head cut anywhere keeps exactly the members before the cut, and never one cut in half', () => {
  const hook = {
    event: 'Notification', at: iso(T0), sessionId: 's', transcript: TRANSCRIPT, cwd: '/w', pid: 1, notification: 'permission_prompt', message: 'Claude needs your permission to use Bash', permission: { tool: 'Bash', input: { command: `echo "a","b" ${ 'x'.repeat(900) }` } },
  };
  const text = JSON.stringify(hook);
  const keys = Object.keys(hook);

  assert.ok(text.length > 800);
  for (let cut = 2; cut <= 800; cut++) {
    const fact = parseStates(`agent-1\tyes\t5\t${ text.slice(0, cut) }\n@@end\n`).facts.get('agent-1');

    for (const key of ['event', 'at', 'transcript', 'notification', 'message']) {
      // A member is whole in the head once the next one's `,"` is in it too.
      const next = text.indexOf(`,"${ keys[keys.indexOf(key) + 1] }":`);

      assert.equal(fact[key], cut >= next + 2 ? hook[key] : '', `${ key }, cut at ${ cut }`);
    }
  }
});

test('the hook writes the prompt last, so agy\'s reason and fullyIdle are whole in the listing\'s head', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flicker-hook-'));

  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, '.home'), { recursive: true });
  fs.mkdirSync(path.join(root, 'seed'));
  for (const [from, to] of [['seed/chat-hook.mjs', 'chat-hook.mjs'], ['agy-state.mjs', 'agy-state.mjs'], ['agy-listing.mjs', 'agy-listing.mjs']]) {
    fs.copyFileSync(path.join(ROOT, from), path.join(root, 'seed', to));
  }
  const run = (payload) => spawnSync(process.execPath, [path.join(root, 'seed', 'chat-hook.mjs')], {
    input: JSON.stringify(payload),
    env:   {
      ...process.env, HOME: path.join(root, '.home'), MC_SESSION: 'p-lte-pr-1-1', CLAUDE_HARNESS_API: 'http://127.0.0.1:9',
    },
    encoding: 'utf8',
  });
  const head = () => fs.readFileSync(path.join(root, 'sessions', 'p-lte-pr-1-1.state.json'), 'utf8').slice(0, 800).replace(/[\n\t]/g, '');
  const factNow = () => parseStates(`p-lte-pr-1-1\tyes\t3\t${ head() }\n@@end\n`).facts.get('p-lte-pr-1-1');

  // agy's Stop with background work still running, its last prompt a skill's instructions.
  run({
    hookEventName: 'Stop', conversationId: 'c-1', transcriptPath: '/x/transcript_full.jsonl', cwd: '/w', lastUserInput: LONG_PROMPT, terminationReason: 'NO_TOOL_CALL', fullyIdle: false,
  });
  const stop = factNow();

  assert.equal(stop.event, 'Stop');
  assert.equal(stop.reason, 'NO_TOOL_CALL');
  assert.equal(stop.fullyIdle, false);
  assert.equal(activityBucket(stop, POD, Date.now()), 'working', 'agy comes back to its background work by itself');
  const written = JSON.parse(fs.readFileSync(path.join(root, 'sessions', 'p-lte-pr-1-1.state.json'), 'utf8'));

  assert.equal(Object.keys(written).at(-1), 'prompt', 'the free text last');
  assert.equal(written.prompt, LONG_PROMPT.slice(0, 2000), 'and still whole in the file, for the chat');

  // claude's prompt, as long as the hook keeps one.
  run({
    hook_event_name: 'UserPromptSubmit', session_id: 's-1', transcript_path: TRANSCRIPT, cwd: '/w', prompt: LONG_PROMPT,
  });
  assert.equal(factNow().event, 'UserPromptSubmit');
  assert.equal(factNow().transcript, TRANSCRIPT);
});

test('agy stopping for its background work and taking it up again is one spell of working, and no stop', () => {
  const agy = (event, at, over = {}) => ({
    event, at: iso(at), sessionId: 'c-1', transcript: '/workspace/.home/.gemini/antigravity-cli/brain/c-1/.system_generated/logs/transcript_full.jsonl', cwd: '/w', pid: 7, cli: 'agy', ...over,
  });
  // agent-8, 2026-11-30 23:38:43 to 23:41:24: three Stops with background work running, each taken up again
  // by agy's own TurnStart 42 s, 5 s and 1 s later. The document counted two stops nobody saw.
  const steps = [
    [0, agy('TurnStart', T0)], [30, agy('PostInvocation', T0 + 30_000)],
    [40, agy('Stop', T0 + 40_000, { reason: 'NO_TOOL_CALL', fullyIdle: false })],
    [82, agy('TurnStart', T0 + 82_000)], [100, agy('Stop', T0 + 100_000, { reason: 'NO_TOOL_CALL', fullyIdle: false })],
    [105, agy('TurnStart', T0 + 105_000)],
  ];
  const listings = [];

  for (let s = 1; s <= 130; s += 1) {
    const hook = steps.filter(([at]) => at <= s).at(-1)[1];

    // agy writes its transcript as the hook fires and not between: quiet for as long as the gap.
    listings.push({ at: T0 + s * 1000, text: line('agent-8', { wrote: s - (Date.parse(hook.at) - T0) / 1000, hook }) });
  }
  const read = replay('agent-8', listings);

  assert.deepEqual([...new Set(read.map((r) => r.state))], ['working']);
  // dev-api's count: no edge into idle, and no Stop counted without one.
  let before = { state: 'working', hookAt: iso(T0), stops: 0 };

  for (const { record } of read) {
    assert.deepEqual(agentsListingUnseen(before, record, record.state), { stops: 0, asks: 0 });
    before = { ...before, state: record.state, hookAt: record.at };
  }
});

test('agy\'s background Stop is a turn ending once it has waited longer than agy ever has, after an error, and when fully idle', () => {
  const stop = (ago, over) => ({
    alive: true, event: 'Stop', notification: '', at: iso(T0 - ago * 1000), wroteAgo: ago, reason: 'NO_TOOL_CALL', fullyIdle: false, ...over,
  });

  assert.equal(activityBucket(stop(30), POD, T0), 'working');
  assert.equal(activityBucket(stop(599), POD, T0), 'working');
  assert.equal(activityBucket(stop(601), POD, T0), 'idle', 'ten minutes, twice the longest measured');
  assert.equal(activityBucket(stop(30, { reason: 'ERROR' }), POD, T0), 'idle', 'a quota: agy does not take it up');
  assert.equal(activityBucket(stop(30, { reason: 'USER_CANCELED' }), POD, T0), 'idle', 'an Esc');
  assert.equal(activityBucket(stop(30, { fullyIdle: undefined }), POD, T0), 'idle', 'fully idle, and claude\'s Stop, which carries none');
});

test('a subagent quiet in the middle of its turn keeps the conversation working after the main agent stops', () => {
  const stop = { event: 'Stop', at: iso(T0), sessionId: 's', transcript: TRANSCRIPT, cwd: '/w', pid: 1 };
  // The main agent stopped to wait for its subagent, which writes for a minute and then runs a five-minute
  // test suite. sessions.sh: the subagent's write as `sub`, and once it is quiet past the window, `open`.
  const listings = [];

  for (let s = 5; s <= 420; s += 5) {
    const lastWrite = s <= 60 ? s : (s < 360 ? 60 : s);
    const quiet = s - lastWrite;

    listings.push({ at: T0 + s * 1000, text: line('agent-3', { wrote: quiet, hook: stop, sub: quiet, live: 1, open: quiet > 90 ? quiet : -1 }) });
  }
  const read = replay('agent-3', listings);

  assert.deepEqual([...new Set(read.map((r) => r.state))], ['working']);
  assert.deepEqual([...new Set(read.map((r) => r.record.subagents))], [1], 'and its count of subagents holds still');
  assert.deepEqual(read.slice(1).filter((r) => r.changed), []);
});

test('a question the main agent asked reads input while its subagent goes on writing, until the main agent moves', () => {
  // agent-3, 2026-12-01 02:57:06: an AskUserQuestion's permission prompt (its state file 1,773 bytes, so cut),
  // with a background subagent writing every few seconds. The document read working, idle at 97 s, working.
  const ask = {
    event: 'Notification', at: iso(T0), sessionId: 's', transcript: TRANSCRIPT, cwd: '/w', pid: 1, notification: 'permission_prompt', message: 'Claude needs your permission', permission: { tool: 'AskUserQuestion', input: { questions: [{ question: 'Which of these?'.repeat(60) }] }, toolUseId: 't', agent: '', agentId: '' },
  };
  const listings = [];

  for (let s = 2; s <= 300; s += 2) {
    // The main agent's tool call went in 6 s before the prompt; the subagent writes in bursts, quiet a minute at a time.
    const sub = s % 120 < 60 ? 0 : s % 120 - 60;
    // Answered at 240 s: the main transcript moves again.
    const main = s < 240 ? s + 6 : 0;

    listings.push({ at: T0 + s * 1000, text: line('agent-3', { wrote: Math.min(sub, main), hook: ask, sub, live: 1, open: -1, main }) });
  }
  const read = replay('agent-3', listings);

  assert.deepEqual([...new Set(read.filter((_, i) => (i + 1) * 2 < 240).map((r) => r.state))], ['input']);
  assert.deepEqual([...new Set(read.filter((_, i) => (i + 1) * 2 >= 240).map((r) => r.state))], ['working'], 'answered: the main agent is at work again');
  assert.equal(read.filter((r, i) => i && r.changed).length, 1, 'one change, at the answer');
});

test('an open subagent counts for ten minutes, and not across a restart of claude', () => {
  const base = {
    alive: true, notification: '', wroteAgo: 200, subAgo: 200,
  };

  assert.equal(activityBucket({ ...base, event: 'Stop', at: iso(T0 - 300_000), subOpenAgo: 200 }, POD, T0), 'working');
  assert.equal(activityBucket({ ...base, event: 'Stop', at: iso(T0 - 300_000), subOpenAgo: 601 }, POD, T0), 'idle', 'killed, or quieter than any tool call runs');
  assert.equal(activityBucket({ ...base, event: 'Stop', at: iso(T0 - 300_000), subOpenAgo: -1 }, POD, T0), 'idle', 'its turn over');
  assert.equal(activityBucket({ ...base, event: 'SessionStart', at: iso(T0 - 100_000), subOpenAgo: 200 }, POD, T0), 'idle', 'claude restarted since it last wrote: it is gone');
  assert.equal(activityBucket({ ...base, event: 'SessionStart', at: iso(T0 - 300_000), subOpenAgo: 200 }, POD, T0), 'working', 'started after this claude did');
  assert.equal(activityBucket({
    ...base, event: 'Notification', notification: 'permission_prompt', at: iso(T0 - 2_000), wroteAgo: 2, subOpenAgo: 200,
  }, POD, T0), 'input', 'a question still outranks it');
});

/**
 * The real sessions.sh against a pod laid out in a temporary directory, its fixed places moved there and its
 * root check taken out (housekeeping.test.mjs's imagePod), with a tmux that says every pane is there.
 */
function statesPod(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flicker-states-'));
  const w = path.join(dir, 'w');
  const bin = path.join(dir, 'bin');

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'tmux'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const script = fs.readFileSync(path.join(SEED, 'agent', 'sessions.sh'), 'utf8')
    .replace(/^if \[ "\$\(id -u\)" = 0 \]; then[\s\S]*?^fi$/m, '')
    .replace('SESSIONS=/workspace/sessions', `SESSIONS=${ w }/sessions`)
    .replace('AGENT_HOME=/workspace/.home', `AGENT_HOME=${ w }/.home`)
    .replace('IMAGES=/workspace/.images', `IMAGES=${ w }/.images`);

  fs.writeFileSync(path.join(dir, 'sessions.sh'), script, { mode: 0o755 });
  const put = (rel, text, secondsAgo = 0) => {
    const file = path.join(w, rel);

    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    const when = new Date(Date.now() - secondsAgo * 1000);

    fs.utimesSync(file, when, when);

    return file;
  };
  const state = (id) => {
    const out = spawnSync('/bin/sh', [path.join(dir, 'sessions.sh'), 'state', id], { encoding: 'utf8', env: { ...process.env, PATH: `${ bin }:${ process.env.PATH }` } });

    return { raw: out.stdout, ...parseStates(out.stdout) };
  };

  return { w, put, state };
}

const assistant = (stop, ts, content = 'tool_use') => JSON.stringify({
  parentUuid: 'p', isSidechain: true, agentId: 'a1', message: { model: 'claude-opus-5-5', id: 'm', type: 'message', role: 'assistant', content: [{ type: content }], stop_reason: stop }, type: 'assistant', uuid: 'u', timestamp: ts,
});
const result = (ts) => JSON.stringify({
  parentUuid: 'p', isSidechain: true, agentId: 'a1', type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: 'ok' }] }, uuid: 'u2', timestamp: ts, toolUseResult: { stdout: 'ok' },
});

test('sessions.sh reports a quiet subagent still in its turn, and the listing reads the conversation as working', (t) => {
  const pod = statesPod(t);
  const transcript = path.join(pod.w, '.home/.claude/projects/-workspace-conversations/main-1.jsonl');
  const subs = `${ transcript.slice(0, -'.jsonl'.length) }/subagents`;
  const ago = (s) => new Date(Date.now() - s * 1000).toISOString();

  // The main agent stopped to wait (its last line the end of a turn, so its own mtime says nothing).
  pod.put('.home/.claude/projects/-workspace-conversations/main-1.jsonl', `${ JSON.stringify({ type: 'system', subtype: 'turn_duration', timestamp: ago(240) }) }\n`, 240);
  pod.put('sessions/agent-1.state.json', `${ JSON.stringify({ event: 'Stop', at: ago(240), sessionId: 'main-1', transcript, cwd: '/w', pid: 1 }) }\n`);
  fs.mkdirSync(path.join(pod.w, 'sessions', 'agent-1'));

  // Its subagent ran a command 200 s ago and has said nothing since.
  pod.put('.home/.claude/projects/-workspace-conversations/main-1/subagents/agent-a1.jsonl', `${ result(ago(260)) }\n${ assistant('tool_use', ago(200)) }\n`, 200);
  let read = pod.state('agent-1');
  let fact = read.facts.get('agent-1');

  assert.ok(read.complete);
  assert.ok(fact.subOpenAgo >= 199 && fact.subOpenAgo <= 202, `the 7th column: ${ JSON.stringify(read.raw) }`);
  assert.equal(fact.mainAgo, -1, 'the 8th: the main transcript alone, whose turn is over');
  assert.ok(fact.wroteAgo >= 199 && fact.wroteAgo <= 202, 'where the 3rd counts the subagent in');
  assert.equal(fact.subLive, 1, 'counted among the subagents working');
  assert.equal(activityBucket(fact, POD, Date.now()), 'working');

  // A result the model has yet to answer is the same.
  pod.put('.home/.claude/projects/-workspace-conversations/main-1/subagents/agent-a1.jsonl', `${ assistant('tool_use', ago(260)) }\n${ result(ago(200)) }\n`, 200);
  assert.equal(activityBucket(pod.state('agent-1').facts.get('agent-1'), POD, Date.now()), 'working');

  // Its turn over: the end of the turn is the end.
  pod.put('.home/.claude/projects/-workspace-conversations/main-1/subagents/agent-a1.jsonl', `${ result(ago(260)) }\n${ assistant('end_turn', ago(200), 'text') }\n`, 200);
  read = pod.state('agent-1');
  fact = read.facts.get('agent-1');
  assert.equal(fact.subOpenAgo, undefined, `-1 for none: ${ JSON.stringify(read.raw) }`);
  assert.equal(fact.subLive, 0);
  assert.equal(activityBucket(fact, POD, Date.now()), 'idle');

  // And one open but quiet for longer than a tool call runs is not looked at.
  pod.put('.home/.claude/projects/-workspace-conversations/main-1/subagents/agent-a1.jsonl', `${ assistant('tool_use', ago(700)) }\n`, 700);
  assert.equal(activityBucket(pod.state('agent-1').facts.get('agent-1'), POD, Date.now()), 'idle');
  // Nor a subagent's file with nothing in it yet.
  pod.put('.home/.claude/projects/-workspace-conversations/main-1/subagents/agent-a1.jsonl', '', 200);
  assert.equal(pod.state('agent-1').facts.get('agent-1').subOpenAgo, undefined);
});

test('sessions.sh hands over the head of a long prompt\'s state file, and the listing still reads it', (t) => {
  const pod = statesPod(t);
  const transcript = pod.put('.home/.claude/projects/-workspace-conversations/main-2.jsonl', `${ JSON.stringify({ type: 'assistant', message: { stop_reason: 'tool_use' }, timestamp: new Date(Date.now() - 150_000).toISOString() }) }\n`, 150);

  pod.put('sessions/agent-2.state.json', `${ JSON.stringify({
    event: 'UserPromptSubmit', at: new Date(Date.now() - 160_000).toISOString(), sessionId: 'main-2', transcript, cwd: '/w', pid: 1, prompt: LONG_PROMPT.slice(0, 2000),
  }) }\n`);
  fs.mkdirSync(path.join(pod.w, 'sessions', 'agent-2'));
  const fact = pod.state('agent-2').facts.get('agent-2');

  assert.equal(fact.event, 'UserPromptSubmit');
  assert.equal(fact.transcript, transcript);
  assert.ok(fact.wroteAgo >= 149, 'quiet past the window: a test suite running');
  assert.equal(activityBucket(fact, POD, Date.now()), 'working');
});

test('the fold\'s guarantees hold for the new facts: rev only goes up, a reused id inherits nothing', () => {
  const held = new Map();
  const dir = (born) => ({
    id: 'agent-5', born, stamped: true, title: 't', cli: 'claude', cost: null,
  });
  const open = {
    alive: true, resting: false, wroteAgo: 200, subAgo: 200, subLive: 1, subOpenAgo: 200, event: 'Stop', notification: '', message: '', reason: '', at: iso(T0 - 300_000), transcript: TRANSCRIPT, stamp: T0 - 300_000,
  };
  const first = foldConversation(held, dir(iso(T0 - 3_600_000)), open, { podStartedMs: POD, at: T0, now: T0 });
  const again = foldConversation(held, dir(iso(T0 - 3_600_000)), open, { podStartedMs: POD, at: T0 + 2000, now: T0 + 2000 });

  assert.equal(first.record.state, 'working');
  assert.equal(again.moved, false);
  assert.equal(again.record.rev, first.record.rev);
  // The id ended and was handed out again since: the open subagent was the last holder's.
  const reused = foldConversation(held, dir(iso(T0 + 1000)), open, { podStartedMs: POD, at: T0 + 4000, now: T0 + 4000 });

  assert.ok(reused.record.rev > first.record.rev);
  assert.equal(reused.record.state, 'none', 'none of the last holder\'s hook or subagents: factsOfGeneration keeps only its pane');
  assert.equal(reused.record.subagents, 0);
});

test('agy startup authenticating pulse is held in doubt for AGY_AUTH_SETTLE_MS before becoming input', () => {
  assert.equal(AGY_AUTH_SETTLE_MS, 5_000);
  const auth = (agoMs, over = {}) => ({
    alive: true, resting: false, event: 'AgyWaiting', notification: 'agent_needs_input', agyWaiting: 'auth', at: iso(T0 - agoMs), wroteAgo: agoMs / 1000, ...over,
  });

  // activityBucket: auth wait under 5 s (or missing timestamp) returns '' (doubt); >= 5 s returns 'input'.
  assert.equal(activityBucket(auth(0), POD, T0), '');
  assert.equal(activityBucket(auth(300), POD, T0), '');
  assert.equal(activityBucket(auth(4_999), POD, T0), '');
  assert.equal(activityBucket(auth(300, { at: '' }), POD, T0), '');
  assert.equal(activityBucket(auth(5_000), POD, T0), 'input');

  // Non-auth AgyWaiting transitions to input immediately at 0 ms.
  for (const kind of ['review', 'permission', 'question', '']) {
    assert.equal(activityBucket(auth(0, { agyWaiting: kind }), POD, T0), 'input', `non-auth wait (${ kind || 'empty' }) is immediate`);
  }

  // parseStates preserves agyWaiting from the state file head.
  const authHook = {
    event: 'AgyWaiting', at: iso(T0), sessionId: '', notification: 'agent_needs_input', agyWaiting: 'auth', message: 'Antigravity needs you to sign in', cli: 'agy',
  };
  const parsed = parseStates(`${ line('p-lte-pr-1-1', { wrote: 1, hook: authHook }) }\n@@end\n`).facts.get('p-lte-pr-1-1');

  assert.equal(parsed.agyWaiting, 'auth');

  // foldConversation: a 300 ms auth pulse on an idle agy pane never flickers to input or moves rev.
  const held = new Map();
  const dir = {
    id: 'p-lte-pr-1-1', born: iso(T0 - 300_000), stamped: true, title: 'Review', cli: 'agy', cost: 0.1,
  };
  const idleFact = {
    alive: true, resting: false, wroteAgo: 200, event: 'AgyIdle', notification: '', at: iso(T0 - 200_000), stamp: T0 - 200_000,
  };
  const initial = foldConversation(held, dir, idleFact, { podStartedMs: POD, at: T0 - 1_000, now: T0 - 1_000 });

  assert.equal(initial.record.state, 'idle');

  const pulse = foldConversation(held, dir, parsed, { podStartedMs: POD, at: T0 + 300, now: T0 + 300 });

  assert.equal(pulse.record.state, 'idle', 'keeps prior idle state during 300 ms auth pulse');
  assert.equal(pulse.moved, false);
  assert.equal(pulse.record.rev, initial.record.rev);

  const cleared = foldConversation(held, dir, {
    alive: true, resting: false, wroteAgo: 200, event: 'AgyIdle', notification: '', at: iso(T0 + 300), stamp: T0 + 300,
  }, { podStartedMs: POD, at: T0 + 600, now: T0 + 600 });

  assert.equal(cleared.record.state, 'idle');

  // A genuinely stuck auth wait promotes to input at >= 5000 ms.
  const stuck = foldConversation(held, dir, parsed, { podStartedMs: POD, at: T0 + 5_000, now: T0 + 5_000 });

  assert.equal(stuck.record.state, 'input');
  assert.equal(stuck.moved, true);

  // Without prior state, an unsettled auth pulse stays '' (never 'input').
  const freshHeld = new Map();
  const freshPulse = foldConversation(freshHeld, dir, parsed, { podStartedMs: POD, at: T0 + 300, now: T0 + 300 });

  assert.equal(freshPulse.record.state, '');

  // If transcript asking is true, input still wins even while auth is settling.
  const askingPulse = foldConversation(new Map(), { ...dir, asking: true }, parsed, { podStartedMs: POD, at: T0 + 300, now: T0 + 300 });

  assert.equal(askingPulse.record.state, 'input');

  // Non-auth AgyWaiting in foldConversation promotes immediately at 0 ms.
  for (const kind of ['review', 'permission', 'question']) {
    const nonAuth = foldConversation(new Map(), dir, { ...parsed, agyWaiting: kind }, { podStartedMs: POD, at: T0, now: T0 });

    assert.equal(nonAuth.record.state, 'input', `foldConversation promotes ${ kind } immediately`);
  }
});
