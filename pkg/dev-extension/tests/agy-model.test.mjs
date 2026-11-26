// Antigravity's model, effort and mode in the chat (2026-11-20): read from the footer agy draws and from
// `agy models`, set with its own /model, /effort and Shift+Tab. The texts are agy 1.5.13's own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  AGY_MODES, agyFooter, agyModels, agyModelId, agyModeKeys, agyModelInfo,
} from '../agy-model.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const MODELS = [
  'gemini-4-neon-high\tGemini 4 Neon (High)',
  'gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)',
  'gemini-4-neon-medium\tGemini 4 Neon (Medium)',
  'gemini-4-neon-low\tGemini 4 Neon (Low)',
  'gemini-4-carbon-medium\tGemini 4 Carbon (Medium)',
  'gemini-4-carbon-high\tGemini 4 Carbon (High)',
  'gemini-pro-orchestrator-neon\tOrchestrator (Neon)',
  'claude-opus-5-5-high\tClaude Opus 5.5 (High)',
  'gpt-oss-120b-medium\tGPT-OSS 120B (Medium)',
].join('\n');

test('the footer: mode, model and effort, and no mode named in default', () => {
  const screen = (last) => `> hello\n──────────\n>\n──────────\n${ last }\n`;

  assert.deepEqual(agyFooter(screen('? for shortcuts                                    auto · Gemini 4 Neon · medium')), { mode: 'auto', model: 'Gemini 4 Neon', effort: 'medium' });
  assert.deepEqual(agyFooter(screen('? for shortcuts                            accept-edits · Gemini 4 Carbon · high')), { mode: 'accept-edits', model: 'Gemini 4 Carbon', effort: 'high' });
  assert.deepEqual(agyFooter(screen('? for shortcuts                                           Gemini 4 Neon · medium')), { mode: 'default', model: 'Gemini 4 Neon', effort: 'medium' });
  assert.deepEqual(agyFooter(screen('                                           plan · Claude Opus 5.5 · xhigh')), { mode: 'plan', model: 'Claude Opus 5.5', effort: 'xhigh' });
  assert.equal(agyFooter('a turn said "auto · Gemini 4 Neon · medium" in passing\n\n\n\nesc to interrupt\nmore\nlines\nhere'), null, 'only the bottom of the screen');
  assert.equal(agyFooter(''), null);
});

test('agy models as families, a parenthesis an effort only when it names one', () => {
  const families = agyModels(`Fetching available models...\n${ MODELS }\n`);

  assert.deepEqual(families.map((f) => f.name), ['Gemini 4 Neon', 'Gemini 4 Carbon', 'Orchestrator (Neon)', 'Claude Opus 5.5', 'GPT-OSS 120B']);
  assert.deepEqual(families[0].efforts, ['low', 'medium', 'high', 'xhigh']);
  assert.deepEqual(families[2].efforts, [], 'Neon is not an effort');
  assert.equal(agyModelId(families[1], 'high'), 'gemini-4-carbon-high');
  assert.equal(agyModelId(families[1], 'xhigh'), 'gemini-4-carbon-medium', 'an effort it lacks falls to medium');
  assert.equal(agyModelId(families[2], 'high'), 'gemini-pro-orchestrator-neon', 'one id, whatever the effort');
  assert.equal(agyModelId(undefined, 'high'), '');
});

test('Shift+Tab round the modes, in the order agy steps through them', () => {
  assert.deepEqual(AGY_MODES, ['auto', 'plan', 'default', 'accept-edits']);
  assert.deepEqual(agyModeKeys('auto', 'plan'), ['BTab']);
  assert.deepEqual(agyModeKeys('accept-edits', 'auto'), ['BTab']);
  assert.deepEqual(agyModeKeys('plan', 'auto'), ['BTab', 'BTab', 'BTab']);
  assert.deepEqual(agyModeKeys('auto', 'auto'), []);
  assert.deepEqual(agyModeKeys('', 'plan'), [], 'no footer, nothing to step from');
});

test('what the pill draws: the footer, and a choice sent marked until the footer shows it', () => {
  const families = agyModels(MODELS);
  const footer = { mode: 'auto', model: 'Gemini 4 Neon', effort: 'medium' };
  const on = agyModelInfo({ footer, families });

  assert.equal(on.label, 'Gemini 4 Neon · medium');
  assert.equal(on.family, 'Gemini 4 Neon');
  assert.deepEqual(on.efforts, ['low', 'medium', 'high', 'xhigh']);
  assert.equal(on.mode, 'auto');
  assert.match(on.status, /^On Gemini 4 Neon, auto mode/);

  const switching = agyModelInfo({ footer, picked: { model: 'Gemini 4 Carbon' }, families });

  assert.equal(switching.label, '~Gemini 4 Carbon · medium');
  assert.deepEqual(switching.efforts, ['medium', 'high'], 'the efforts of the model being switched to');
  assert.equal(agyModelInfo({}).known, false);
});

test('the chat offers it: the pill and the menu are both CLIs\', agy\'s set through its own commands', () => {
  const pane = fs.readFileSync(path.join(PKG, 'components/ChatPane.vue'), 'utf8');
  const chat = fs.readFileSync(path.join(PKG, 'chat-conversation.ts'), 'utf8');
  const api = fs.readFileSync(path.join(PKG, 'seed/agent/state-api.mjs'), 'utf8');

  assert.match(pane, /<UiChip\n\s+v-if="options\.read \|\| modelInfo\.known"[\s\S]{0,450}@click="toggleMenu\('model'\)"/);
  assert.match(pane, /v-for="value in modelChoices"/);
  assert.match(pane, /v-for="value in agyModes"/);
  assert.match(chat, /kind === 'model' \? `\/model \$\{ agyModelId\(family/);
  assert.match(chat, /await keys\(\.\.\.keysFor\)/);
  assert.match(api, /models: async\(\) => \(\{ ms: 40_000, argv: \['\/bin\/sh', '-c', 'PATH="\$HOME\/\.local\/bin:\$PATH" agy models 2>&1'\] \}\)/);
});

test('a workspace\'s Antigravity tab chats as Antigravity: the pane\'s own command names its CLI (2026-11-20)', () => {
  const chat = fs.readFileSync(path.join(PKG, 'chat-conversation.ts'), 'utf8');
  const term = fs.readFileSync(path.join(PKG, 'components/PodTerminal.vue'), 'utf8');

  assert.match(chat, /const named = shellAt\.value >= 0 \? argv\.value\[shellAt\.value \+ 4\] : '';\n\n\s+return named === 'agy' \|\| \(named !== 'claude' && from\.value\.mode === 'agy'\) \? 'agy' : 'claude';/);
  assert.match(term, /return this\.mode \|\| named \|\| this\.prefCli \|\| 'claude';/);
});

test('agy\'s state file is JSON whatever wrote it: the pid is the shell\'s, not a lone $ (2026-11-20)', () => {
  const session = fs.readFileSync(path.join(PKG, 'seed/agy-session.sh'), 'utf8');
  const sessions = fs.readFileSync(path.join(PKG, 'seed/agent/sessions.sh'), 'utf8');

  assert.match(session, /"\$\(pwd\)" "\$\$" > "\$STATE\.tmp"/);
  assert.match(sessions, /> "\$SESSIONS\/\.\$ID\.launch\.\$\$"\n\s+mv -f "\$SESSIONS\/\.\$ID\.launch\.\$\$" "\$SESSIONS\/\$ID\.launch"/);
});

test('a pane\'s Antigravity conversation is the one its agy holds open, followed for the pane\'s life (2026-11-20)', async() => {
  const { execFileSync } = await import('node:child_process');
  const session = fs.readFileSync(path.join(PKG, 'seed/agy-session.sh'), 'utf8');
  const fnMatch = /open_conversation\(\) \{[\s\S]*?\n\}/.exec(session)?.[0];

  assert.ok(fnMatch, 'agy-session.sh defines open_conversation');
  const runOpen = (text) => {
    const body = fnMatch.replace('fds=$(ls -l "/proc/$1/fd" 2>/dev/null) || return 0', 'fds=$1');

    return execFileSync('bash', ['-c', `${ body }\nopen_conversation "$1"`, 'x', text]).toString().trim();
  };
  const listing = [
    'lr-x------ 1 node node 64 Nov 20 19:40 3 -> /workspace/.home/.gemini/antigravity-cli/log/cli-20261120_173249.log',
    'lrwx------ 1 node node 64 Nov 20 19:40 9 -> /workspace/.home/.gemini/antigravity-cli/conversations/921b15e3-ba12-4bfb-a5bd-11b67d97a760.db',
    'lrwx------ 1 node node 64 Nov 20 19:40 10 -> /workspace/.home/.gemini/antigravity-cli/conversations/921b15e3-ba12-4bfb-a5bd-11b67d97a760.db-wal',
  ].join('\n');
  const withSubagent = [
    'lrwx------ 1 node node 64 Nov 26 02:08 12 -> /workspace/.home/.gemini/antigravity-cli/conversations/078dd4dd-5bf2-462c-8283-8db8257aa7b2.db',
    'lrwx------ 1 node node 64 Nov 26 02:08 20 -> /workspace/.home/.gemini/antigravity-cli/presence/5e4ae061-0f24-4e9a-bb0e-6a4f1eeb1521.lock',
  ].join('\n');

  assert.equal(runOpen(listing), '921b15e3-ba12-4bfb-a5bd-11b67d97a760', 'its conversation database, not the -wal beside it');
  assert.equal(runOpen('l 1 -> /workspace/.home/.gemini/antigravity-cli/presence/55dfa032-ec61-449d-af08-9e19b48d3293.lock'), '55dfa032-ec61-449d-af08-9e19b48d3293');
  assert.equal(runOpen(withSubagent), '5e4ae061-0f24-4e9a-bb0e-6a4f1eeb1521', 'prefers the top-level presence lock over a subagent conversation db on an earlier fd');
  assert.equal(runOpen('l 1 -> /workspace/.home/.gemini/antigravity-cli/crashes/crash_1.log'), '', 'nothing held: nothing recorded');
  assert.match(session, /while kill -0 "\$MAIN" 2>\/dev\/null; do\n\s+pid=\$\(pgrep -P "\$MAIN" -x agy/);
  assert.doesNotMatch(session, /own_conversation|BRAIN_BEFORE|seq 1 150/, 'no guess from what appeared in the brain, and no five-minute limit');
});

test('chat-hook ignores Antigravity subagent hooks so they cannot overwrite the pane id or state', async() => {
  const { execFileSync } = await import('node:child_process');
  const os = await import('node:os');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-subagent-hook-'));
  const home = path.join(root, '.home');
  const sessions = path.join(root, 'sessions');
  const presence = path.join(home, '.gemini', 'antigravity-cli', 'presence');
  const parentId = '5e4ae061-0f24-4e9a-bb0e-6a4f1eeb1521';
  const subagentId = '078dd4dd-5bf2-462c-8283-8db8257aa7b2';

  try {
    fs.mkdirSync(presence, { recursive: true });
    fs.mkdirSync(sessions, { recursive: true });
    fs.writeFileSync(path.join(presence, `${ parentId }.lock`), '');
    fs.writeFileSync(path.join(sessions, 'agent-1.id'), `${ parentId }\n`);
    fs.writeFileSync(path.join(sessions, 'agent-1.state.json'), JSON.stringify({ event: 'UserPromptSubmit', sessionId: parentId }));

    const fire = (arg, payload) => execFileSync(process.execPath, [path.join(PKG, 'seed/chat-hook.mjs'), arg], {
      input: JSON.stringify(payload),
      env:   { ...process.env, HOME: home, MC_SESSION: 'agent-1', CLAUDE_HARNESS_API: 'http://127.0.0.1:1' },
    }).toString();

    // Subagent has no presence lock -> ignored, stdout still '{}' for agy.
    assert.equal(fire('SessionStart', { hookEventName: 'SessionStart', conversationId: subagentId, cwd: '/workspace/conversations' }), '{}');
    assert.equal(fire('Stop', { hookEventName: 'Stop', conversationId: subagentId, cwd: '/workspace/conversations' }), '{}');
    assert.equal(fs.readFileSync(path.join(sessions, 'agent-1.id'), 'utf8').trim(), parentId, 'subagent SessionStart does not overwrite <pane>.id');
    assert.equal(JSON.parse(fs.readFileSync(path.join(sessions, 'agent-1.state.json'), 'utf8')).sessionId, parentId, 'subagent Stop does not overwrite <pane>.state.json');

    // Parent conversation with a presence lock still updates normally (e.g. after /clear to a new locked id).
    const nextParentId = '921b15e3-ba12-4bfb-a5bd-11b67d97a760';

    fs.writeFileSync(path.join(presence, `${ nextParentId }.lock`), '');
    assert.equal(fire('SessionStart', { hookEventName: 'SessionStart', conversationId: nextParentId, cwd: '/workspace/conversations' }), '{}');
    assert.equal(fs.readFileSync(path.join(sessions, 'agent-1.id'), 'utf8').trim(), nextParentId, 'top-level SessionStart with a presence lock updates <pane>.id');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a chat is drawn as the CLI its pane runs, whatever its command named (2026-11-20)', () => {
  const chat = fs.readFileSync(path.join(PKG, 'chat-conversation.ts'), 'utf8');
  const listing = fs.readFileSync(path.join(PKG, 'dev-api/agents-listing.mjs'), 'utf8');
  const reviews = fs.readFileSync(path.join(PKG, 'reviews.ts'), 'utf8');

  // A discussion opened its chat with a command naming claude for a conversation made on the default CLI, agy.
  assert.match(listing, /cli:\s+record\.cli === 'agy' \|\| record\.cli === 'claude' \? record\.cli : '',/, 'the document carries the pane\'s own');
  assert.match(chat, /const listed = \(heardList\.value\?\.conversations \|\| \[\]\)\.find\(\(c: any\) => c\?\.id === paneId\.value\)\?\.cli;\n\n\s+if \(listed === 'agy' \|\| listed === 'claude'\) \{\n\s+return listed;/, 'and the chat takes it first');
  assert.match(chat, /watch\(\[paneId, cli\], \(\[now, nowCli\], \[before, beforeCli\]\) => \{\n\s+if \(now === before\) \{\n\s+if \(nowCli !== beforeCli\) \{\n\s+readAgain\(now\);/, 'learned late, it reads again');
  assert.match(reviews, /return conversationHandle\(answer\.name, c\.id, c\.title, c\.cli \|\| cli\);/, 'a discussion\'s handle names what dev-api made');
});
