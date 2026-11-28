// claude's output as the chat reads it, pinned to fixtures, so a CLI update that changes a format
// fails here rather than in somebody's conversation.
//
// The expectations are tests/fixtures/claude/verify.mjs's, which scripts/chat-verify.mjs also runs
// on its own - against the fixtures, an installed binary's strings, and a throw-away claude.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  FIXTURES, SCREENS, TRANSCRIPTS, CLI_STRINGS, verifyScreens, verifyTranscripts, unpinnedStrings,
} from './fixtures/claude/verify.mjs';
import { chatHookAsks } from '../chat-state.mjs';
import { canonicalTool } from '../chat-format.mjs';
import { hookAsks } from '../agent-activity.mjs';
import { scanText, compileIdentifiers, loadDigests } from './personal-data-guard.mjs';

test('every screen claude draws reads as the dialog it is (tests/fixtures/claude/screens)', () => {
  assert.deepEqual(verifyScreens(), []);
  assert.ok(Object.keys(SCREENS).length >= 36);
});

test('every transcript record the chat draws is drawn as it should be (tests/fixtures/claude/transcripts)', () => {
  assert.deepEqual(verifyTranscripts(), []);
  assert.ok(Object.keys(TRANSCRIPTS).length >= 32);
});

test('every word the readers key on is in a fixture or the code that reads it, so nothing keyed on is unpinned', () => {
  assert.deepEqual(unpinnedStrings(), []);
  assert.equal(new Set(CLI_STRINGS).size, CLI_STRINGS.length);
});

test('the fixtures hold nobody\'s data: no login, no address, no token', () => {
  const all = ['screens', 'transcripts', 'hooks'].flatMap((d) => fs.readdirSync(path.join(FIXTURES, d)).map((f) => fs.readFileSync(path.join(FIXTURES, d, f), 'utf8'))).join('\n');

  assert.deepEqual(scanText(all, { compiled: compileIdentifiers(loadDigests()) }).map((h) => `line ${ h.line }: ${ h.rule }`), []);
  assert.doesNotMatch(all, /[\w.-]+@[\w-]+\.(com|dev|io)|sk-ant-|ghp_|oauth\/authorize\?(?!REDACTED)/);
});

test('the chat and the conversation listing agree on which hook firings ask the person', () => {
  const types = ['permission_prompt', 'idle_prompt', 'auth_success', 'elicitation_dialog', 'agent_needs_input', 'agent_completed', 'elicitation_url_dialog',
    'worker_permission_prompt', 'push_notification', 'computer_use_enter', 'computer_use_exit', 'quota_auto_resume_fired', 'quota_auto_resume_stale',
    'quota_auto_resume_disabled', 'model_refusal_fallback', 'auth_storage_failure', 'plugin_notification', ''];
  const firings = [...types.map((notification) => ({ event: 'Notification', notification })), { event: 'PermissionRequest' }, { event: 'Elicitation' }, { event: 'AgyWaiting' }, { event: 'Stop' }, null];

  for (const hook of firings) {
    assert.equal(chatHookAsks(hook), hookAsks(hook), JSON.stringify(hook));
  }
  // News is not an ask; the asks are.
  assert.equal(hookAsks({ event: 'Notification', notification: 'quota_auto_resume_fired' }), false);
  assert.equal(hookAsks({ event: 'Notification', notification: 'auth_success' }), false);
  assert.equal(hookAsks({ event: 'Notification', notification: 'permission_prompt' }), true);
  assert.equal(hookAsks({ event: 'PermissionRequest' }), true);
});

test('claude\'s tools in the corpus read as what they do, not as a bare TOOL row', () => {
  const row = (name, input) => {
    const c = canonicalTool({ name, input });

    return `${ c.label } ${ c.summary }`;
  };

  assert.equal(row('ScheduleWakeup', { delaySeconds: 270, reason: 'check CI' }), 'WAIT 270s · check CI');
  assert.equal(row('Monitor', { description: 'watch CI' }), 'WAIT waiting · watch CI');
  assert.equal(row('WebFetch', { url: 'https://example.com' }), 'READ https://example.com');
  assert.equal(row('WebSearch', { query: 'tmux send-keys' }), 'SEARCH tmux send-keys');
  assert.equal(row('ToolSearch', { query: 'select:WebFetch' }), 'FIND select:WebFetch');
  assert.equal(row('mcp__figma__get_figma_data', { fileKey: 'k' }), 'TOOL figma · get_figma_data · k');
  assert.match(row('TaskStop', { task_id: 'b1' }), /^TASK /);
  assert.match(row('SendMessage', { to: 'x', message: 'hi' }), /^AGENT /);
});
