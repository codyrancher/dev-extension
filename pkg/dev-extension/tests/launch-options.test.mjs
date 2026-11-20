// What a conversation's CLI starts with (2026-11-20): the CLI, its model, effort and mode, from what its creator
// asked for or Settings' defaults, kept beside it and passed as the CLI's own flags every time its pane starts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  launchOptionsOf, launchProblem, launchDefaultsOf, launchFor, launchModels, agyFamilies, agyFamilyId, LAUNCH_MODES,
} from '../launch-options.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

test('each field is one its CLI takes, or the CLI\'s own default', () => {
  assert.deepEqual(launchOptionsOf('claude', { model: 'opus[1m]', effort: 'xhigh', mode: 'plan' }), { model: 'opus[1m]', effort: 'xhigh', mode: 'plan' });
  assert.deepEqual(launchOptionsOf('agy', { model: 'gemini-4-neon-medium', effort: 'low', mode: 'acceptEdits' }), { model: 'gemini-4-neon-medium', effort: 'low', mode: '' }, 'acceptEdits is claude\'s spelling');
  assert.deepEqual(launchOptionsOf('claude', { model: 'opus; rm -rf /', effort: 'huge' }), { model: '', effort: '', mode: '' });
  assert.equal(launchProblem('agy', { mode: 'accept-edits' }), '');
  assert.match(launchProblem('agy', { mode: 'acceptEdits' }), /"mode" for agy is one of auto, accept-edits, plan/);
  assert.match(launchProblem('claude', { model: 'a b' }), /"model" is an alias/);
  assert.match(launchProblem('claude', { cli: 'gemini' }), /"cli" is one of claude, agy/);
  assert.equal(launchProblem('claude', { model: '', effort: '' }), '', 'unset is always fine');
});

test('a new conversation: what was asked, else Settings\' default for its CLI; an asked-for \'\' is the CLI\'s own', () => {
  const defaults = { cli: 'agy', claude: { model: 'opus', effort: 'high' }, agy: { model: 'gemini-4-carbon-medium', mode: 'plan' } };

  assert.deepEqual(launchFor(defaults, {}), { cli: 'agy', model: 'gemini-4-carbon-medium', effort: '', mode: 'plan' }, 'the default CLI, with its defaults');
  assert.deepEqual(launchFor(defaults, { cli: 'claude' }), { cli: 'claude', model: 'opus', effort: 'high', mode: '' });
  assert.deepEqual(launchFor(defaults, { cli: 'claude', model: 'sonnet', effort: '' }), { cli: 'claude', model: 'sonnet', effort: '', mode: '' });
  assert.deepEqual(launchFor(null, {}), { cli: 'claude', model: '', effort: '', mode: '' }, 'nothing set: claude on its own settings');
  assert.deepEqual(launchDefaultsOf({ cli: 'x', claude: { mode: 'auto' } }).claude, { model: '', effort: '', mode: 'auto' });
  assert.deepEqual(LAUNCH_MODES.claude, ['acceptEdits', 'auto', 'bypassPermissions', 'manual', 'dontAsk', 'plan'], 'claude --help\'s --permission-mode choices');
});

test('what each CLI offers: claude\'s aliases from its help, agy\'s families with their efforts', () => {
  const help = [
    'Options:',
    '  --model <model>                       Model for the current session. Use an',
    '                                        alias for the latest model (e.g.',
    '                                        \'fable\', \'opus\', or \'sonnet\') or a',
    '                                        model\'s full name (e.g. \'claude-opus-5-5\').',
    '  --effort <level>                      Effort level',
  ].join('\n');

  assert.deepEqual(launchModels('claude', help).map((m) => m.value), ['fable', 'opus', 'sonnet']);
  const list = 'gemini-4-neon-high\tGemini 4 Neon (High)\ngemini-4-neon-medium\tGemini 4 Neon (Medium)\ngemini-pro-orchestrator\tOrchestrator (Carbon)\n';

  assert.deepEqual(launchModels('agy', list), [
    { value: 'gemini-4-neon-medium', label: 'Gemini 4 Neon', efforts: ['medium', 'high'] },
    { value: 'gemini-pro-orchestrator', label: 'Orchestrator (Carbon)', efforts: [] },
  ]);
  assert.equal(agyFamilyId(agyFamilies(list)[0], 'high'), 'gemini-4-neon-high');
});

/** The flags a session script builds from MC_MODEL, MC_EFFORT and MC_MODE: its LAUNCH block, run by bash. */
function flags(script, env) {
  const text = read(`seed/${ script }`);
  const from = text.indexOf('LAUNCH=(--dangerously-skip-permissions)');
  const lines = text.slice(from).split('\n');
  const block = lines.slice(0, lines.findIndex((l, i) => i > 0 && /^\S/.test(l) && !/^(\[|if|fi|elif|else|AGY_MODEL|LAUNCH|  )/.test(l))).join('\n');

  return execFileSync('bash', ['-c', `${ block }\nprintf '%s\\n' "\${LAUNCH[@]}"`], { env: { PATH: process.env.PATH, ...env } }).toString().trim().split('\n');
}

test('claude: the model and effort as flags, and a mode in place of skipping every permission', () => {
  assert.deepEqual(flags('claude-session.sh', {}), ['--dangerously-skip-permissions'], 'nothing asked: what every pane ran');
  assert.deepEqual(flags('claude-session.sh', { MC_MODEL: 'sonnet', MC_EFFORT: 'low', MC_MODE: 'plan' }), [
    '--allow-dangerously-skip-permissions', '--permission-mode', 'plan', '--model', 'sonnet', '--effort', 'low',
  ]);
  assert.deepEqual(flags('claude-session.sh', { MC_MODE: 'bypassPermissions' }), ['--dangerously-skip-permissions']);
  assert.equal((read('seed/claude-session.sh').match(/claude --dangerously-skip-permissions/g) || []).length, 0, 'every launch takes them');
});

test('agy: --flag=value, and the effort folded into the model\'s id (agy 1.5.13 drops both when given apart)', () => {
  assert.deepEqual(flags('agy-session.sh', { MC_MODEL: 'gemini-4-carbon-medium', MC_EFFORT: 'high', MC_MODE: 'plan' }), [
    '--dangerously-skip-permissions', '--model=gemini-4-carbon-high', '--mode', 'plan',
  ]);
  assert.deepEqual(flags('agy-session.sh', { MC_EFFORT: 'low' }), ['--dangerously-skip-permissions', '--effort=low']);
  assert.deepEqual(flags('agy-session.sh', { MC_MODEL: 'gemini-pro-orchestrator', MC_EFFORT: 'high' }), ['--dangerously-skip-permissions', '--model=gemini-pro-orchestrator'], 'an id with no effort in it keeps its own');
});

test('kept beside the conversation by dev-api when it is made, read back by shell.sh on every start', () => {
  const server = read('dev-api/server.mjs');
  const shell = read('seed/shell.sh');
  const sessions = read('seed/agent/sessions.sh');

  assert.match(server, /const launch = await launchOfAsk\(ask\.cli, ask\.launch\);/);
  assert.match(server, /const launch = await launchOfAsk\(message\.cli, message\.launch\);/, 'a workspace message too');
  assert.match(server, /await agentsApiWrite\('\/conversations\/launch', \{ id: made\.id, \.\.\.launch \}\)/);
  assert.match(sessions, /case "\$v" in \*\[!A-Za-z0-9\._:\\\[\\\]-\]\*\) echo "not a launch value: \$v"/, 'checked before it can reach a command line');
  assert.match(sessions, /rm -f "\$SESSIONS\/\$ID\.resting" "\$SESSIONS\/\$ID\.launch"/, 'gone with the conversation');
  assert.match(sessions, /"\$SESSIONS\/\$id\.cost\.json" "\$SESSIONS\/\$id\.launch"/, 'and a reused id does not inherit one');
  assert.match(shell, /\[ -z "\$CLI" \] && CLI=\$L_CLI/, 'the CLI it was made for when nothing else says');
  assert.match(shell, /PANE_ENV="\$PANE_ENV \$\{pair%%=\*\}='\$\{pair#\*=\}'"/);
});
