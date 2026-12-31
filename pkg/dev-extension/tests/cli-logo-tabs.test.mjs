// Claude & Antigravity (AGY) logos on all conversation tabs, overflow pickers, mobile lists,
// and seed /sessions + /project-sessions listings for structured chats without tmux pane files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cliMark } from '../agent-clis.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

/** Extract and run conversationCliOf / conversationClisIn directly from conversations.ts. */
function loadConversationCliHelpers() {
  const src = read('conversations.ts');
  const start = src.indexOf('export function conversationCliOf');
  const end = src.indexOf('export async function conversationStatesById', start);

  assert.ok(start > 0 && end > start, 'conversations.ts exports conversationCliOf and conversationClisIn');
  const js = src.slice(start, end)
    .replace(/export function /g, 'function ')
    .replace(/:\s*any\b/g, '')
    .replace(/:\s*Json\b/g, '')
    .replace(/:\s*string\b/g, '')
    .replace(/:\s*Map<string, string>/g, '')
    .replace(/<string, string>/g, '')
    .replace(/\s+as\s+Json\[\]/g, '');

  // eslint-disable-next-line no-new-func
  return new Function(`${ js }\nreturn { conversationCliOf, conversationClisIn };`)();
}

test('AC-1: conversationCliOf & conversationClisIn resolve claude and agy from cli, launch.cli, and adapter', () => {
  const { conversationCliOf, conversationClisIn } = loadConversationCliHelpers();

  assert.equal(conversationCliOf({ cli: 'agy' }), 'agy');
  assert.equal(conversationCliOf({ cli: 'claude' }), 'claude');
  assert.equal(conversationCliOf({ launch: { cli: 'agy' } }), 'agy');
  assert.equal(conversationCliOf({ launch: { cli: 'claude' } }), 'claude');
  assert.equal(conversationCliOf({ adapter: 'acp' }), 'agy');
  assert.equal(conversationCliOf({ adapter: 'stream-json' }), 'claude');
  assert.equal(conversationCliOf({ adapter: 'pty' }), '');
  assert.equal(conversationCliOf({}), '');

  assert.deepEqual(cliMark(conversationCliOf({ adapter: 'acp' })), cliMark('agy'));
  assert.deepEqual(cliMark(conversationCliOf({ adapter: 'stream-json' })), cliMark('claude'));

  const answer = {
    conversations: [
      { id: 'agent-3', workspace: '', cli: 'agy' },
      { id: 'p-lte-bob-1', workspace: 'lte-bob', adapter: 'stream-json' },
      { id: 'p-lte-bob-6', workspace: 'lte-bob', launch: { cli: 'agy' } },
      { id: 'p-lte-other-1', workspace: 'lte-other', cli: 'claude' },
      { id: 'agent-9', workspace: '' },
    ],
  };

  assert.deepEqual(Object.fromEntries(conversationClisIn(answer)), {
    'agent-3':       'agy',
    'p-lte-bob-1':   'claude',
    'p-lte-bob-6':   'agy',
    'p-lte-other-1': 'claude',
  });
  assert.deepEqual(Object.fromEntries(conversationClisIn(answer, 'lte-bob')), {
    'p-lte-bob-1': 'claude',
    'p-lte-bob-6': 'agy',
  });
});

test('AC-2: agent.ts backfills empty session.cli from conversationsHeard in agentSessions and projectSessions', () => {
  const agent = read('agent.ts');

  assert.match(agent, /conversationClisIn,\s*conversationsHeard,\s*heardConversations/);
  const agentFn = agent.slice(agent.indexOf('export async function agentSessions'), agent.indexOf('export function isProjectSession'));

  assert.match(agentFn, /const clis = conversationsHeard\.answer \? conversationClisIn\(conversationsHeard\.answer\) : null;/);
  assert.match(agentFn, /const cli = session\.cli \|\| clis\?\.get\(session\.id\) \|\| '';/);

  const projectFn = agent.slice(agent.indexOf('export async function projectSessions'), agent.indexOf('export async function startProjectSession'));

  assert.match(projectFn, /conversationsHeard\.answer \? Promise\.resolve\(conversationsHeard\.answer\) : heardConversations\(\)\.catch\(\(\) => null\)/);
  assert.match(projectFn, /const clis = answer \? conversationClisIn\(answer, name\) : null;/);
  assert.match(projectFn, /const cli = session\.cli \|\| clis\?\.get\(session\.id\) \|\| '';/);
});

test('AC-3 & AC-4: ConversationTab always shows CliMark when mark is known (including waiting); tabs & overflow pickers pass cliOf', () => {
  const tab = read('components/tabbed/ConversationTab.vue');

  assert.match(tab, /<CliMark\n\s+v-if="mark"\n\s+:mark="mark"\n\s+:size="13"\n\s+:status="shown && shown !== 'none' \? label : ''"\n\s+\/>/);
  assert.doesNotMatch(tab, /v-if="mark && shown !== 'waiting'"/);

  const panel = read('components/AgentPanel.vue');

  assert.match(panel, /cliOf\(s\) \{[\s\S]*?conversationClisIn\(conversationsHeard\?\.answer\)/);
  assert.match(panel, /mark: cliMark\(this\.cliOf\(s\)\)/);
  assert.match(panel, /:cli="cliOf\(byId\(tab\.name\)\)"/);

  const rail = read('components/WorkspaceRail.vue');

  assert.match(rail, /cliOf\(c\) \{[\s\S]*?conversationCliOf\(this\.convRows\[c\?\.id\]\)/);
  assert.match(rail, /mark: cliMark\(this\.cliOf\(c\)\)/);
  assert.match(rail, /:cli="cliOf\(byTab\(tab\.name\)\)"/);
});

test('AC-5: mobile conversation rows in GlobalConversations and WorkspaceRail render CliMark', () => {
  const globalConv = read('components/GlobalConversations.vue');

  assert.match(globalConv, /<CliMark\n\s+v-if="cliMark\(cliOf\(s\)\)"\n\s+:mark="cliMark\(cliOf\(s\)\)"\n\s+:size="13"\n\s+:status="s\.state && s\.state !== 'none' \? agentLabel\(s\.state\) : ''"\n\s+\/>\n\s+<UiDot\n\s+v-else\n\s+:tone="stateTone\(s\.state\)"\n\s+\/>/);

  const rail = read('components/WorkspaceRail.vue');
  const phoneStart = rail.indexOf('testid="dev-conversation-row-phone"');
  const phoneSlice = rail.slice(phoneStart, rail.indexOf('</SplitButton>', phoneStart));

  assert.match(phoneSlice, /<CliMark\n\s+v-if="cliMark\(cliOf\(c\)\)"\n\s+:mark="cliMark\(cliOf\(c\)\)"\n\s+:size="13"\n\s+untitled\n\s+\/>/);
});

test('AC-6: sessions.sh list and state-api.mjs who(id) resolve CLI from .launch and .adapter when no .panes file exists', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-logo-tabs-'));

  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(`${ root }/sessions`, { recursive: true });
  fs.mkdirSync(`${ root }/.panes`, { recursive: true });
  fs.mkdirSync(`${ root }/bin`, { recursive: true });

  // Structured chats: directories under sessions/ with .launch or .adapter, and NO .panes/<id>.
  fs.mkdirSync(`${ root }/sessions/agent-1`, { recursive: true });
  fs.writeFileSync(`${ root }/sessions/agent-1.launch`, 'agy\n');
  fs.mkdirSync(`${ root }/sessions/agent-2`, { recursive: true });
  fs.writeFileSync(`${ root }/sessions/agent-2.adapter`, 'acp\n');
  fs.mkdirSync(`${ root }/sessions/agent-3`, { recursive: true });
  fs.writeFileSync(`${ root }/sessions/agent-3.adapter`, 'stream-json\n');
  fs.mkdirSync(`${ root }/sessions/agent-4`, { recursive: true });
  fs.writeFileSync(`${ root }/sessions/agent-4.launch`, 'bogus\n');
  fs.writeFileSync(`${ root }/sessions/agent-4.adapter`, 'stream-json\n');
  fs.mkdirSync(`${ root }/sessions/p-lte-bob-1`, { recursive: true });
  fs.writeFileSync(`${ root }/sessions/p-lte-bob-1.launch`, 'claude\n');
  // Legacy tmux pane file takes precedence.
  fs.mkdirSync(`${ root }/sessions/agent-5`, { recursive: true });
  fs.writeFileSync(`${ root }/.panes/agent-5`, '1\n2\n3\n4\n5\nclaude\n');

  fs.writeFileSync(`${ root }/sessions.sh`, read('seed/agent/sessions.sh').split('/workspace/').join(`${ root }/`));

  const done = spawnSync('/bin/sh', [`${ root }/sessions.sh`, 'list'], { encoding: 'utf8', env: { PATH: process.env.PATH, LC_ALL: 'C' } });

  assert.equal(done.status, 0, done.stderr);
  const byId = Object.fromEntries(done.stdout.trim().split('\n').filter(Boolean).map((line) => {
    const [id, _title, cli] = line.split('\t');

    return [id, cli || ''];
  }));

  assert.equal(byId['agent-1'], 'agy', '.launch agy');
  assert.equal(byId['agent-2'], 'agy', '.adapter acp -> agy');
  assert.equal(byId['agent-3'], 'claude', '.adapter stream-json -> claude');
  assert.equal(byId['agent-4'], 'claude', 'invalid .launch falls back to .adapter');
  assert.equal(byId['agent-5'], 'claude', 'legacy .panes line 6');

  const projDone = spawnSync('/bin/sh', [`${ root }/sessions.sh`, 'list', 'lte-bob'], { encoding: 'utf8', env: { PATH: process.env.PATH, LC_ALL: 'C' } });

  assert.equal(projDone.status, 0, projDone.stderr);
  const projById = Object.fromEntries(projDone.stdout.trim().split('\n').filter(Boolean).map((line) => {
    const [id, _title, cli] = line.split('\t');

    return [id, cli || ''];
  }));

  assert.equal(projById['p-lte-bob-1'], 'claude', 'project session .launch claude');

  // Verify state-api.mjs mirrors the same .launch / .adapter fallback.
  const stateApi = read('seed/agent/state-api.mjs');

  assert.match(stateApi, /\$\{ SESSIONS_DIR \}\/\$\{ id \}\.launch/);
  assert.match(stateApi, /\$\{ SESSIONS_DIR \}\/\$\{ id \}\.adapter/);
  assert.match(stateApi, /adapterName === 'acp' \? 'agy' : adapterName === 'stream-json' \? 'claude' : ''/);
});
