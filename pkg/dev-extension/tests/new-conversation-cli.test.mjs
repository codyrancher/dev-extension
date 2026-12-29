// A conversation opens with the CLI it was made with, not Settings' default (2026-12-09: Claude Code picked from the
// new-conversation menu opened Antigravity, because the terminal fell back to prefs.cli and passed shell.sh an explicit
// `agy`, which overrides the conversation's own launch).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

test('the terminal takes a conversation\'s CLI from its launch, never from the preference', () => {
  const term = read('components/PodTerminal.vue');

  assert.doesNotMatch(term, /readPrefs/, 'Settings\' default CLI is not what an existing conversation runs');
  assert.match(term, /const record = \(heard\?\.conversations \|\| \[\]\)\.find\(\(c\) => c\?\.id === this\.session\);/);
  assert.match(term, /const record = await this\.readListing\(\);\n\n\s+this\.prefCli = conversationLaunch\(this\.session, record\)\?\.cli === 'agy' \? 'agy' : '';/);
  assert.match(term, /return this\.mode \|\| named \|\| this\.prefCli \|\| 'claude';/, 'claude, when nothing says, lets shell.sh read the pane\'s own record');
});

test('shell.sh: only an explicit agy overrides the launch; claude lets the launch decide', () => {
  const shell = read('seed/shell.sh');

  assert.match(shell, /if \[ "\$MODE" = agy \]; then\n\s+CLI=agy/);
  assert.match(shell, /\[ -z "\$CLI" \] && CLI=\$L_CLI/);
});

test('each new-conversation menu hands its pick to dev-api, which records it as the launch', () => {
  for (const file of ['components/AgentPanel.vue', 'components/GlobalConversations.vue']) {
    // A press hands its event over in the pick's place, which is no pick.
    assert.match(read(file), /const picked = typeof cli === 'string' \? cli : '';[\s\S]{0,1500}startAgentSession\('panel', '', \{ \.\.\.launch, cli: picked \}\)/, file);
  }
  assert.match(read('dev-api/server.mjs'), /const cli = LAUNCH_CLIS\.includes\(ask\.cli\) \? ask\.cli : \(d\.cli \|\| 'claude'\);|launchFor\(await defaultsOf\('agent-defaults', person\), \{ \.\.\.asked, \.\.\.\(cli \? \{ cli \} : \{\}\) \}\)/);
});
