/**
 * A new conversation's model and effort, drawn from what it was started with (2026-12-01).
 *
 * The person: "when conversations first start there's lag in showing which model/effort is being
 * used. That should be instant." Everything a conversation starts with is known when it is made:
 * dev-api decides it (launch-options.mjs, what was asked for, else Settings' defaults), answers it to
 * the page that asked, and writes it beside the conversation as `<id>.launch`, which shell.sh passes
 * as the CLI's own flags. The pill waited instead for the CLI's word: claude's first reply (or showed
 * claude's settings, which the flags override), agy's footer once its pane had drawn one.
 *
 * Now the pill draws the launch from the first frame, marked `~` as anything not yet confirmed is, and
 * the CLI's own report replaces it. The page has it from the answer that made the conversation (live at
 * once); agents-api reads the file into each conversation's record and dev-api carries it in the
 * document, so a conversation made anywhere has it too (once shipped).
 *
 * `node --test pkg/dev-extension/tests/model-pill-launch.test.mjs`.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { modelInfo } from '../chat-model.mjs';
import { agyModelInfo, agyModels } from '../agy-model.mjs';
import { launchOfFile, foldConversation } from '../agent-conversations.mjs';
import { agentsListingRow } from '../dev-api/agents-listing.mjs';
import { DIE_WITH_PARENT } from './die-with-parent.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

// ── claude ───────────────────────────────────────────────────────────────────────────────────

const OPTIONS = { model: 'sonnet', effort: 'medium', modelSource: 'settings.json' };
const LAUNCH = {
  cli: 'claude', model: 'opus', effort: 'xhigh', mode: 'bypassPermissions',
};

test('claude: before anything is read, the pill is what the conversation was started with, over settings', () => {
  const first = modelInfo({ state: { phase: 'starting' }, options: OPTIONS, launch: LAUNCH });

  assert.equal(first.id, 'opus');
  assert.equal(first.source, 'launch');
  assert.equal(first.effort, 'xhigh');
  assert.equal(first.effortSource, 'launch');
  assert.equal(first.label, '~opus · ~xhigh', 'marked as anything not yet confirmed by a reply is');
  assert.equal(first.spelled, 'opus · xhigh (as started)');
  assert.match(first.title, /^Started on opus\. No reply read yet\. Effort xhigh, as it was started/);
  // Nor does it wait on claude's settings being read: nothing read, still known.
  assert.equal(modelInfo({ state: {}, options: {}, launch: LAUNCH }).label, '~opus · ~xhigh');
});

test('claude: its own word replaces the launch - the model line, a reply, a /model', () => {
  const identity = modelInfo({ state: { phase: 'working', model: 'claude-opus-5-5', modelFrom: 'identity' }, options: OPTIONS, launch: LAUNCH });

  assert.equal(identity.id, 'claude-opus-5-5');
  assert.equal(identity.effort, 'xhigh', 'the effort still the launch\'s until a reply records one');
  const replied = modelInfo({
    state: {
      phase: 'working', model: 'claude-opus-5-5', modelFrom: 'reply', effort: 'high', effortSeen: true,
    },
    options: OPTIONS,
    launch:  LAUNCH,
  });

  assert.equal(replied.label, 'Opus 5.5 · high', 'the reply wins where it differs');
  assert.equal(replied.source, 'running');
  const moved = modelInfo({
    state: {
      phase: 'working', model: 'claude-opus-5-5', modelFrom: 'reply', effort: 'high', effortSeen: true, pendingModel: 'haiku',
    },
    options: OPTIONS,
    launch:  LAUNCH,
  });

  assert.equal(moved.id, 'haiku');
  assert.equal(moved.source, 'pending');
});

test('claude: a launch left to the CLI\'s default shows the default settings give, and nothing else is invented', () => {
  const blank = modelInfo({
    state: {}, options: OPTIONS, launch: {
      cli: 'claude', model: '', effort: '', mode: '',
    },
  });

  assert.equal(blank.id, 'sonnet');
  assert.equal(blank.source, 'configured');
  assert.equal(blank.effortSource, 'configured');
  const effortOnly = modelInfo({
    state: {}, options: OPTIONS, launch: {
      cli: 'claude', model: '', effort: 'max', mode: '',
    },
  });

  assert.equal(effortOnly.effort, 'max', '--effort over settings');
  assert.equal(modelInfo({ state: {}, options: {}, launch: null }).known, false, 'nothing said, nothing drawn');
});

// ── agy ──────────────────────────────────────────────────────────────────────────────────────

const FAMILIES = agyModels('gemini-4-neon-low\tGemini 4 Neon (Low)\ngemini-4-neon-medium\tGemini 4 Neon (Medium)\ngemini-4-neon-high\tGemini 4 Neon (High)\ngpt-oss-120b\tGPT-OSS 120B\n');
const AGY = {
  cli: 'agy', model: 'gemini-4-neon-medium', effort: 'high', mode: 'plan',
};

test('agy: until its footer is drawn, the pill is what it was started with, by its family\'s name', () => {
  const first = agyModelInfo({ launch: AGY, families: FAMILIES });

  assert.equal(first.label, '~Gemini 4 Neon · ~high');
  assert.equal(first.source, 'launch');
  assert.equal(first.mode, 'plan');
  assert.deepEqual(first.efforts, ['low', 'medium', 'high']);
  assert.match(first.status, /^Started on Gemini 4 Neon, plan mode\. Antigravity's footer has not shown yet\.$/);
  // Before `agy models` has been read: the id, without the effort it ends in.
  assert.equal(agyModelInfo({ launch: AGY }).label, '~gemini-4-neon · ~high');
  assert.equal(agyModelInfo({ launch: { ...AGY, effort: '' } }).label, '~gemini-4-neon · ~medium');
  assert.equal(agyModelInfo({ launch: { ...AGY, model: 'gpt-oss-120b', effort: '' }, families: FAMILIES }).label, '~GPT-OSS 120B');
});

test('agy: the footer replaces the launch the moment it is drawn, and a launch with no model waits for it', () => {
  const footer = { mode: 'default', model: 'Gemini 4 Neon', effort: 'medium' };
  const drawn = agyModelInfo({ launch: AGY, families: FAMILIES, footer });

  assert.equal(drawn.label, 'Gemini 4 Neon · medium', 'agy\'s own word, where it differs');
  assert.equal(drawn.source, 'running');
  assert.equal(agyModelInfo({ launch: { ...AGY, model: '' }, families: FAMILIES }).known, false, 'agy\'s own default: only its footer can say');
});

// ── The launch, carried: agents-api's record, dev-api's row ──────────────────────────────────

test('the launch file is read as sessions.sh writes it, and nothing else is', () => {
  assert.deepEqual(launchOfFile('agy\ngemini-4-neon-medium\nhigh\n\n'), {
    cli: 'agy', model: 'gemini-4-neon-medium', effort: 'high', mode: '',
  });
  assert.deepEqual(launchOfFile('claude\nopus[1m]\nxhigh\nbypassPermissions\n').model, 'opus[1m]');
  assert.equal(launchOfFile('\n\n\n\n'), null, 'says nothing');
  assert.equal(launchOfFile(''), null);
  assert.equal(launchOfFile('codex\nx\n\n\n'), null, 'not a CLI of ours');
  assert.equal(launchOfFile('claude\n$(reboot)\n\n\n'), null, 'not a value sessions.sh writes');
});

test('the fold carries the launch on the record, and moves the rev once when it appears', () => {
  const held = new Map();
  const dir = {
    id: 'agent-4', born: '2026-12-01T02:00:00.000Z', stamped: true, title: 't', cli: 'claude', cost: null,
  };
  const fact = {
    alive: true, resting: false, wroteAgo: -1, event: 'SessionStart', notification: '', message: '', reason: '', at: '2026-12-01T02:00:01.000Z', transcript: '', stamp: Date.parse('2026-12-01T02:00:01.000Z'),
  };
  const when = (s) => ({ podStartedMs: 1, at: Date.parse('2026-12-01T02:00:00.000Z') + s * 1000, now: Date.parse('2026-12-01T02:00:00.000Z') + s * 1000 });
  const bare = foldConversation(held, dir, fact, when(1));

  assert.equal(bare.record.launch, undefined, 'none written yet: no field');
  const launched = foldConversation(held, { ...dir, launch: LAUNCH }, fact, when(2));

  assert.equal(launched.moved, true);
  assert.ok(launched.record.rev > bare.record.rev);
  assert.deepEqual(launched.record.launch, LAUNCH);
  assert.equal(foldConversation(held, { ...dir, launch: LAUNCH }, fact, when(3)).moved, false);
});

test('dev-api\'s row carries the launch, checked, and the document is written when it appears', () => {
  assert.deepEqual(agentsListingRow({ id: 'agent-4', launch: LAUNCH }).launch, LAUNCH);
  assert.equal('launch' in agentsListingRow({ id: 'agent-4' }), false);
  assert.equal('launch' in agentsListingRow({ id: 'agent-4', launch: { ...LAUNCH, model: 'a b' } }), false);
  assert.match(read('dev-api/server.mjs'), /JSON\.stringify\(next\.launch \|\| null\) !== JSON\.stringify\(before\.launch \|\| null\)/);
});

// ── The page ─────────────────────────────────────────────────────────────────────────────────

test('the page keeps what it was answered when it made a conversation, and the pill draws it for that pane\'s CLI only', () => {
  const conversations = read('conversations.ts');
  const chat = read('chat-conversation.ts');

  assert.match(conversations, /if \(LAUNCH_CLIS\.includes\(made\.cli\)\) \{\n\s+launchesMade\.set\(made\.id, \{\n\s+cli: made\.cli, \.\.\.launchOptionsOf\(made\.cli, made\), adapter: adapterOf\(made\.adapter\), at: Date\.now\(\),\n\s+\}\);/);
  assert.match(conversations, /export async function endConversation\(workspace: string, id: string\): Promise<void> \{\n\s+launchesMade\.delete\(id\);/);
  // The document's record first, this tab's own second, and not for a reused id born after it.
  assert.match(conversations, /const listed = record\?\.launch;/);
  assert.match(conversations, /Date\.parse\(record\?\.born \|\| ''\) > made\.at \+ 120_000/);
  assert.match(chat, /return made && \(!made\.cli \|\| made\.cli === cli\.value\) \? made : null;/);
  assert.match(chat, /footer: agyNow\.value, picked: agyPicked\.value, families: agyFamilies\.value, launch: launch\.value,/);
  assert.match(chat, /state: state\.value, options: options\.value, picked: picked\.value, launch: launch\.value,/);
});

// ── agents-api for real: `<id>.launch` into /conversations ───────────────────────────────────

const PORT = 26000 + (process.pid % 2000);
const STATE_TOKEN = 'e'.repeat(64);
let tmp;
let child;

function writeFile(file, text, mode = 0o644) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  fs.chmodSync(file, mode);
}

async function ask(url) {
  const resp = await fetch(`http://127.0.0.1:${ PORT }${ url }`, { headers: { 'x-state-token': STATE_TOKEN } });

  return resp.json();
}

before(async() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pill-launch-'));
  const seed = path.join(tmp, 'seed');
  const root = path.join(tmp, 'workspace');
  const nowS = Math.floor(Date.now() / 1000);
  const born = new Date(Date.now() - 60_000).toISOString();
  const line = (id) => [id, 'yes', '-1', JSON.stringify({ event: 'SessionStart', at: new Date().toISOString() })].join('\t');

  fs.mkdirSync(seed, { recursive: true });
  fs.copyFileSync(path.join(PKG, 'seed/agent/state-api.mjs'), path.join(seed, 'state-api.mjs'));
  for (const shared of ['agent-conversations.mjs', 'agent-activity.mjs', 'conversation-id.mjs']) {
    fs.copyFileSync(path.join(PKG, shared), path.join(seed, shared));
  }
  writeFile(path.join(seed, 'sessions.sh'), `#!/bin/sh\nprintf '%s\\n' '${ line('agent-1') }' '${ line('agent-2') }' '${ line('agent-3') }' '@@end'\n`, 0o755);
  for (const id of ['agent-1', 'agent-2', 'agent-3']) {
    writeFile(path.join(root, 'sessions', id, '.born'), `${ born }\n`);
  }
  writeFile(path.join(root, 'sessions', 'agent-1.launch'), 'agy\ngemini-4-neon-medium\nhigh\n\n');
  // agent-2: nothing to say, so no file. agent-3: the last holder's, from before this generation.
  writeFile(path.join(root, 'sessions', 'agent-3.launch'), 'claude\nopus\nmax\n\n');
  const old = new Date(Date.now() - 3_600_000);

  fs.utimesSync(path.join(root, 'sessions', 'agent-3.launch'), old, old);
  writeFile(path.join(tmp, 'proc/1/stat'), `1 (boot sh) S ${ Array.from({ length: 18 }, () => '0').join(' ') } 0 0 0\n`);
  writeFile(path.join(tmp, 'proc/stat'), `cpu 1 2 3\nbtime ${ nowS - 3600 }\n`);
  writeFile(path.join(tmp, 'token'), STATE_TOKEN, 0o600);

  child = spawn(process.execPath, [...DIE_WITH_PARENT, path.join(seed, 'state-api.mjs')], {
    env: {
      ...process.env,
      STATE_API_PORT:       String(PORT),
      STATE_API_SEED:       seed,
      STATE_API_TOKEN_FILE: path.join(tmp, 'token'),
      STATE_API_AGENT_ROOT: root,
      STATE_API_PROC:       path.join(tmp, 'proc'),
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i++) {
    try {
      await ask('/healthz');
      break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
});

after(() => {
  child?.kill('SIGKILL');
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('agents-api lists each conversation with what it was started with, and not the last holder\'s', async() => {
  const got = await ask('/conversations');
  const of = (id) => got.conversations.find((c) => c.id === id);

  assert.equal(got.ok, true, got.error);
  assert.deepEqual(of('agent-1').launch, {
    cli: 'agy', model: 'gemini-4-neon-medium', effort: 'high', mode: '',
  });
  assert.equal(of('agent-2').launch, undefined);
  assert.equal(of('agent-3').launch, undefined, 'written before its generation was stamped');
});
