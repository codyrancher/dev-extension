// A workspace conversation's Stop and Close (the fresh-install test of 2026-12-01, W6): "Stop the agent" rests it and
// keeps its tab, Close rests it too and asks first while its agent runs, and a closed conversation is listed as
// "1 closed conversation · Open" rather than the workspace saying none was ever started. Nothing here ends one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

import {
  closedPreviewOf, closedOf, closedLine, closeQuestion, stopQuestion,
} from '../conversation-close.mjs';
import { uiAggDevApiAllowed } from '../ui-aggregator-api/dev-api-writes.mjs';
import { prefsPatchPath } from '../prefs-patch.mjs';
import { prefsFromStored } from '../prefs-of.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

test('closed and open, from the person\'s marks: the strip keeps its order, the closed list is newest first', () => {
  const list = [{ id: 'p-ws-1', title: 'Fix #1' }, { id: 'p-ws-2', title: 'Review' }, { id: 'p-ws-3', title: 'Other' }];
  const marks = { 'p-ws-1': '2026-12-01T10:00:00Z', 'p-ws-3': '2026-12-01T11:00:00Z' };

  assert.deepEqual(closedOf(list, marks).open.map((c) => c.id), ['p-ws-2']);
  assert.deepEqual(closedOf(list, marks).closed.map((c) => c.id), ['p-ws-3', 'p-ws-1']);
  assert.deepEqual(closedOf(list, {}).closed, []);
  assert.deepEqual(closedOf(list, null).open.length, 3);
  assert.deepEqual(closedOf(list, {}, { preview: true }).open, [], 'the preview draws every one closed');
  assert.equal(closedPreviewOf('?closed-preview=1&dev-channel=live'), true);
  assert.equal(closedPreviewOf('?dev-channel=live'), false);
  assert.equal(closedLine(1), '1 closed conversation');
  assert.equal(closedLine(3), '3 closed conversations');
});

test('Close asks only while its agent runs, and says the history is kept; Stop asks only mid-turn', () => {
  assert.equal(closeQuestion({ title: 'Fix #19512' }, { alive: false }), null, 'nothing would stop');
  const asked = closeQuestion({ title: 'Fix #19512' }, { alive: true, agent: 'idle' });

  assert.equal(asked.title, 'Close Fix #19512?');
  assert.match(asked.message, /Its agent stops and the tab closes\. Everything said in it is kept, and you can open it again/);
  assert.equal(asked.confirmLabel, 'Close conversation');
  assert.match(closeQuestion({}, { alive: true, agent: 'working' }).message, /^Its agent is working and stops where it is\./);
  assert.equal(closeQuestion({}, { alive: true }).title, 'Close this conversation?');
  assert.equal(stopQuestion({}, { agent: 'idle' }), null);
  assert.equal(stopQuestion({}, { agent: 'working' }).confirmLabel, 'Stop the agent');
});

test('the rail: Stop the agent in a running tab\'s menu, Close rests and is kept, and the closed ones can be opened again', () => {
  const rail = read('components/WorkspaceRail.vue');
  const tab = read('components/tabbed/ConversationTab.vue');
  const close = rail.slice(rail.indexOf('    async closeLive('), rail.indexOf('    agentRunning('));

  assert.match(tab, /stop: \{\n\s+id: 'stop', label: 'Stop the agent', icon: 'icon-pause'/);
  assert.match(tab, /emits: \['rename', 'popout', 'close', 'fork', 'stop'\]/);
  assert.match(rail, /:actions="tabActions\(byTab\(tab\.name\)\)"\n\s+keeps-on-close/);
  assert.match(rail, /@stop="stopLive\(byTab\(tab\.name\)\)"/);
  assert.match(rail, /return this\.agentRunning\(conversation\) \? \['stop', 'popout', 'fork'\] : \['popout', 'fork'\];/);
  assert.match(close, /if \(question && !await this\.askQuestion\(question\)\) \{\n\s+return;/, 'asked first');
  assert.match(close, /await restConversation\(conversation\.id\);/, 'rested');
  assert.doesNotMatch(close, /endConversation/, 'never ended');
  assert.match(close, /await patchPrefs\(\[\{ op: 'set', path: `closedConversations\.\$\{ conversation\.id \}`, value: at \}\]\);/);
  assert.match(close, /this\.closedMarks = before;\n\s+this\.noteError\(e\);/, 'a close that could not be kept is undone and said');
  assert.match(rail, /await patchPrefs\(\[\{ op: 'delete', path: `closedConversations\.\$\{ target \}` \}\]\);\n\s+this\.showConversation\(target\);/, 'opened again');
  assert.match(rail, /if \(this\.closedMarks\[conversation\.id\]\) \{\n\s+await this\.reopenClosed\(conversation\.id\);/, 'a message sent into a closed one brings it back');
  assert.match(rail, /testid="dev-conversation-reopen"/);
  assert.match(rail, /\{\{ closedWords \}\} · Open/);
  assert.match(rail, /\? `\$\{ this\.closedWords \}\. Everything said in \$\{ this\.closedConversations\.length === 1 \? 'it' : 'them' \} is kept\.`/);
  assert.match(rail, /\{ id: 'close', label: 'Close', icon: 'icon-close'/, 'the phone row says Close, not End');
});

test('the rest route, end to end in the page\'s terms: dev-api, its spec, the aggregator, and the person\'s preference', () => {
  const server = read('dev-api/server.mjs');

  assert.match(server, /\['POST', \/\^\\\/conversations\\\/\(agent\(\?:_\[a-z0-9-\]\+\)\?-\\d\+\|\[ph\]-\[a-z0-9-\]\+\(\?:_\[a-z0-9-\]\+\)\?-\\d\+\)\\\/rest\$\/, async\(m\) => conversationRest\(m\[1\]\), 'p:conv1'\],/);
  assert.match(server, /'\/conversations\/\{id\}\/rest': \{/);
  assert.match(server, /await agentsApiWrite\('\/conversations\/rest', \{ id \}\);/);
  assert.ok(uiAggDevApiAllowed('POST', '/conversations/p-lte-issue-19512-1/rest'), 'the aggregator forwards it');
  assert.ok(prefsPatchPath('closedConversations.p-lte-issue-19512-1'), 'a preference dev-api takes');
  assert.deepEqual(prefsFromStored({ closedConversations: { 'p-ws-1': '2026-12-01T10:00:00Z', bad: 3 } }).closedConversations, { 'p-ws-1': '2026-12-01T10:00:00Z' });
  assert.equal(prefsFromStored({ closedConversations: 'x' }).closedConversations, undefined);
  assert.match(read('seed/agent/state-api.mjs'), /\['\/conversations\/rest', aboutOne\(\{\}, async\(\{ id \}\) => \{\n\s+const done = await runWrite\(\['rest', id\]\);/);
  assert.match(read('conversations.ts'), /export async function restConversation\(id: string\): Promise<void> \{\n\s+await conversationApi\(conversationPath\(id, '\/rest'\), \{ method: 'POST'/);
});

test('sessions.sh rest: the mark first, then the pane; the directory, the id and the record stay; nothing to rest is said', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rest-'));
  const bin = path.join(root, 'bin');
  const sessions = path.join(root, 'sessions');
  const log = path.join(root, 'tmux.log');

  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(bin);
  fs.mkdirSync(path.join(sessions, 'p-ws-1'), { recursive: true });
  fs.writeFileSync(path.join(sessions, 'p-ws-1.id'), 'uuid\n');
  // A tmux that has the session, and records what it was asked.
  fs.writeFileSync(path.join(bin, 'tmux'), `#!/bin/sh\necho "$@" >> ${ log }\n[ -f ${ sessions }/p-ws-1.resting ] && [ "$1" = kill-session ] && echo marked-first >> ${ log }\nexit 0\n`, { mode: 0o755 });
  const script = read('seed/agent/sessions.sh')
    .replace(/^if \[ "\$\(id -u\)" = 0 \]; then\n[\s\S]*?\nfi\n/m, '')
    .replace('SESSIONS=/workspace/sessions', `SESSIONS=${ sessions }`);
  const file = path.join(root, 'sessions.sh');

  fs.writeFileSync(file, script);
  const run = (...args) => execFileSync('/bin/sh', [file, ...args], { env: { ...process.env, PATH: `${ bin }:${ process.env.PATH }` }, encoding: 'utf8' });

  assert.equal(run('rest', 'p-ws-1').trim(), 'ok');
  assert.match(fs.readFileSync(log, 'utf8'), /has-session -t mc-p-ws-1\nkill-session -t mc-p-ws-1\nmarked-first/);
  assert.match(fs.readFileSync(path.join(sessions, 'p-ws-1.resting'), 'utf8'), /^\d{4}-\d\d-\d\dT/);
  assert.ok(fs.existsSync(path.join(sessions, 'p-ws-1')), 'its directory stays');
  assert.equal(fs.readFileSync(path.join(sessions, 'p-ws-1.id'), 'utf8'), 'uuid\n', 'and the transcript it resumes');
  assert.throws(() => run('rest', 'p-ws-9'), (e) => e.status === 1 && /There is no conversation p-ws-9/.test(e.stderr), 'no such conversation: a 409, not a 500');
  assert.throws(() => run('rest', '../x'), (e) => e.status === 2);
});
