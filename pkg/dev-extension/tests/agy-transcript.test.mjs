/**
 * agy's transcript as the chat draws it (agent-clis.mjs, parseAgyTranscript), against real agy 1.5.x
 * steps (tests/fixtures/agy/transcripts, sanitized): the system messages it hands its agent, failed
 * tools, background tasks, images, compactions, a subagent's own transcript, and the tool vocabulary.
 *
 * `node --test pkg/dev-extension/tests/agy-transcript.test.mjs`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseAgyTranscript, agyTailText, agyStepCostUsd } from '../agent-clis.mjs';
import { canonicalTool } from '../chat-format.mjs';
import { agyStepCostUsd as podStepCostUsd, costIn, liveCostOf } from '../agent-conversations.mjs';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'agy', 'transcripts');
/** A fixture's lines as agy writes them, without the note line. */
const lines = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8').split('\n').filter((l) => l && !l.includes('"_fixture_note"'));
const step = (o) => JSON.stringify({
  source: 'MODEL', status: 'DONE', created_at: '2026-11-24T13:00:00Z', ...o,
});

test('a batched step\'s results fold into their calls, and the reminder after them is not drawn', () => {
  const messages = parseAgyTranscript(lines('01-turn-multicall-reminder.jsonl'));

  assert.deepEqual(messages.map((m) => m.role), ['note', 'user', 'assistant']);
  assert.equal(messages[0].text, 'Model: Gemini 4 Neon (Medium)', 'the switch agy told its model about');
  assert.match(messages[1].text, /^After the claude agent is done/);
  assert.doesNotMatch(messages[1].text, /USER_SETTINGS_CHANGE|ADDITIONAL_METADATA/);
  const tools = messages[2].tools;

  assert.deepEqual(tools.map((t) => t.name), ['read_file', 'run_command', 'run_command', 'run_command']);
  assert.match(tools[0].result, /^Showing lines 1-179 of 179/);
  assert.match(tools[1].result, /^Command exited with code 0\./);
  assert.equal(tools[2].result !== undefined, true);
  assert.equal(new Set(messages.map((m) => m.key)).size, messages.length, 'keys are unique');
});

test('a failed tool reads as failed: an ERROR step, and either spelling of a non-zero exit', () => {
  const failed = parseAgyTranscript(lines('08-errors-checkpoint.jsonl'));
  const read = failed.find((m) => m.tools.length).tools[0];

  assert.equal(read.resultIsError, true, 'a read of a file that is not there');
  assert.match(read.result, /file does not exist/);
  const view = parseAgyTranscript(lines('07-tool-call-shapes.jsonl')).flatMap((m) => m.tools).find((t) => t.name === 'view_file');

  assert.equal(view.resultIsError, true);
  const old = parseAgyTranscript([
    step({ step_index: 1, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: { CommandLine: 'false' } }] }),
    step({ step_index: 2, type: 'GENERIC', content: 'Created At: x\n\nThe command exited with code 1.\nOutput:\n' }),
  ]);

  assert.equal(old[0].tools[0].resultIsError, true, 'the older "The command exited with code 1"');
});

test('an error the model made, and a compaction, are drawn: an error note and a summary', () => {
  const messages = parseAgyTranscript(lines('08-errors-checkpoint.jsonl'));
  const error = messages.find((m) => m.role === 'note');
  const summary = messages.find((m) => m.role === 'summary');

  assert.match(error.text, /^Error: model output error: model output must contain/);
  assert.equal(error.tone, 'error');
  assert.match(summary.text, /^Conversation compacted\n\n/);
  assert.match(summary.text, /# User Requests/);
});

test('the events agy hands its agent are notes: a task finishing or cancelled, a timer, a command still running', () => {
  const messages = parseAgyTranscript(lines('05-system-messages-task-timer.jsonl'));

  assert.deepEqual(messages.map((m) => m.role), ['note', 'note', 'note', 'note']);
  assert.equal(messages[0].text, 'Background task finished: 00000000-0000-4000-8000-000000000018/task-9 · exit 0');
  assert.match(messages[0].detail, /^Command exited with code 0\./);
  assert.equal(messages[1].text, 'Background task canceled: 00000000-0000-4000-8000-000000000019/task-158');
  assert.match(messages[2].text, /^Still running after 5m: export PATH=/);
  assert.match(messages[3].text, /^Woke on schedule: Check CI status of PR #19878/);
  for (const m of messages) {
    assert.equal(m.tone, 'info');
  }
});

test('a backgrounded call runs until its task\'s message says how it ended', () => {
  const [call, running] = lines('04-background-run-command.jsonl');
  const id = JSON.parse(running).content.match(/task id: (\S+)/)[1];
  const open = parseAgyTranscript([call, running]);

  assert.equal(open[0].tools[0].result, undefined, 'the row\'s "…" while it runs');
  assert.equal(open[0].running, true);
  const finished = step({
    step_index: 30, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: `The following is a <SYSTEM_MESSAGE> not actually sent by the user.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=t sender=${ id } priority=MESSAGE_PRIORITY_HIGH content=Task id "${ id }" finished with result:\nCommand exited with code 2.\n\nCommand output:\nboom\n</SYSTEM_MESSAGE>`,
  });
  const done = parseAgyTranscript([call, running, finished]);

  assert.match(done[0].tools[0].result, /^Tool is running as a background task[\s\S]*Command exited with code 2/);
  assert.equal(done[0].tools[0].resultIsError, true);
  assert.equal(done[0].running, false);
  assert.match(done[1].text, /^Background task finished: Run the PR's unit tests in a worktree|^Background task finished: .+ · exit 2$/);
  assert.equal(done[1].tone, 'warning');
  // A timer resolves when it fires, and a restart stops whatever is left.
  const schedule = lines('07-tool-call-shapes.jsonl').filter((l) => l.includes('"step_index":12,') || l.includes('"step_index":13,'));
  const timer = parseAgyTranscript(schedule);

  assert.equal(timer[0].tools[0].result, undefined);
  const restart = step({ step_index: 40, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: '<SYSTEM_MESSAGE>\n[Message] timestamp=t sender=system priority=MESSAGE_PRIORITY_LOW content=[Notice] All your subagents and background tasks have been stopped due to server restart.\n</SYSTEM_MESSAGE>' });
  const stopped = parseAgyTranscript([...schedule, restart]);

  assert.equal(stopped[0].tools[0].result.endsWith('Stopped by a server restart.'), true);
  assert.equal(stopped[1].tone, 'warning');
});

test('subagents: a report names its role, a failure is an error, and a subagent\'s view opens with its task', () => {
  const tools = lines('07-tool-call-shapes.jsonl').slice(0, 2);
  const report = lines('06-system-messages-subagents.jsonl')[2].replace('000000000022', '000000000023');
  const messages = parseAgyTranscript([...tools, report]);

  assert.equal(messages[1].text, 'Report from Acceptance Verify Pass');
  assert.match(messages[1].detail, /^No new component or template block/);
  const failed = parseAgyTranscript([lines('06-system-messages-subagents.jsonl')[0]]);

  assert.equal(failed[0].tone, 'error');
  assert.match(failed[0].text, /^Subagent Ingress\/apps\/modal bug recorder failed: RESOURCE_EXHAUSTED \(code 429\)/);
  const view = parseAgyTranscript(lines('11-subagent-transcript-head.jsonl'));

  assert.equal(view[0].role, 'user');
  assert.match(view[0].text, /^Use the `my-pr-comment-refinement` skill/);
  assert.equal(view[1].role, 'assistant');
});

test('images the agent read are kept beside their call, for the page to load', () => {
  const messages = parseAgyTranscript(lines('09-media-image-read.jsonl'));
  const call = messages[0].tools[0];

  assert.deepEqual(call.media, [{ path: '/workspace/.home/.gemini/antigravity-cli/brain/00000000-0000-4000-8000-000000000027/.system_generated/logs/media/step_2_media_0.jpg', mime: 'image/jpeg' }]);
  assert.equal(call.result, 'Showing binary file of type image/png');
});

test('an answered question reads as the question and its answer; a checklist as a checklist', () => {
  const asked = parseAgyTranscript(lines('03-ask-question-answered.jsonl'))[0].tools[0];

  assert.match(asked.result, /^How should automations sync with owner\/ai-skills-priv\?\n→ \(Recommended\) Auto-commit/);
  const steps = parseAgyTranscript(lines('07-tool-call-shapes.jsonl')).flatMap((m) => m.tools).find((t) => t.name === 'update_steps');

  assert.equal(steps.result, '✓ Inspect full PR diff and code\n✓ Audit all paths for edge cases\n✓ Fix edge cases and add tests\n✓ Run tests, lint, and type-check');
  const skipped = parseAgyTranscript([
    step({ step_index: 1, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'ask_question', args: { questions: [{ question: 'Q?', options: ['a'] }] } }] }),
    step({ step_index: 2, type: 'GENERIC', content: 'Created At: x\nA1: User Skipped' }),
  ]);

  assert.equal(skipped[0].tools[0].result, 'Q?\n→ (skipped)');
});

test('the tool vocabulary: every agy tool in the data gets its kind and a useful line', () => {
  const tools = parseAgyTranscript(lines('07-tool-call-shapes.jsonl')).flatMap((m) => m.tools).map(canonicalTool);
  const by = Object.fromEntries(tools.map((t) => [t.name, `${ t.label } ${ t.summary }`]));

  assert.equal(by.invoke_subagent, 'AGENT Acceptance Verify Pass');
  assert.equal(by.manage_subagents, 'AGENT list subagents');
  assert.match(by.send_message, /^AGENT message to 00000000 · I walked through all 5 screenshots/);
  assert.match(by.define_subagent, /^AGENT define repro-recorder · Reproduces rancher\/dashboard bugs/);
  assert.equal(by.manage_task, 'TASK status task-158', 'it was "PLAN the plan · status"');
  assert.equal(by.schedule, 'WAIT 90s · Check if the Claude agent (p-lte-issue-13537_issue-13537-fix-1) has finished its work on PR #19878.');
  assert.equal(by.update_steps, 'PLAN 4/4 steps');
  assert.equal(by.view_file, 'READ /tmp/d-ex2.png');
  const ask = canonicalTool(parseAgyTranscript(lines('02-ask-question-pending.jsonl')).flatMap((m) => m.tools).at(-1));

  assert.equal(`${ ask.label } ${ ask.summary }`, 'ASK Which comment or description would you like the screenshot added to?');
});

test('a step written twice is read once, and a thinking-only step is kept', () => {
  const call = step({ step_index: 1, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: { CommandLine: 'a' } }, { name: 'run_command', args: { CommandLine: 'b' } }] });
  const first = step({ step_index: 2, type: 'GENERIC', content: 'Created At: x\nCommand exited with code 0.\n\nCommand output:\nA' });
  const messages = parseAgyTranscript([call, first, first]);

  assert.equal(messages[0].tools[1].result, undefined, 'the duplicate is not the second call\'s answer');
  const thought = parseAgyTranscript([step({ step_index: 3, type: 'PLANNER_RESPONSE', thinking: 'Weighing it up.' })]);

  assert.equal(thought[0].thinking, 'Weighing it up.');
});

test('the pane\'s own "continue" after a dropped wakeup is a note, not the person', () => {
  const wakeup = lines('05-system-messages-task-timer.jsonl')[3];
  const at = JSON.parse(wakeup).created_at;
  const nudge = JSON.stringify({
    step_index: 229, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: new Date(Date.parse(at) + 75_000).toISOString(), content: '<USER_REQUEST>\ncontinue\n</USER_REQUEST>',
  });
  const messages = parseAgyTranscript([wakeup, nudge]);

  assert.deepEqual(messages.map((m) => m.role), ['note', 'note']);
  assert.match(messages[1].text, /^Continue \(sent automatically/);
  // Typed straight after, it is the person's.
  const typed = parseAgyTranscript([wakeup, nudge.replace(/"created_at":"[^"]+"/, `"created_at":"${ at }"`)]);

  assert.equal(typed[1].role, 'user');
});

test('a subagent\'s last line is its reply or call, never a tool\'s envelope, and a line cut short is still read', () => {
  const generic = lines('07-tool-call-shapes.jsonl')[1];

  assert.match(agyTailText(generic, () => ''), /^ran: Created the following subagent:/, 'it was "Created At: 2026-..."');
  const reply = lines('07-tool-call-shapes.jsonl')[2];

  assert.match(agyTailText(reply.slice(0, 400), () => ''), /^I have launched the Phase 4 Developer subagent/);
  assert.match(agyTailText(lines('07-tool-call-shapes.jsonl')[8].slice(0, 300), () => 'x'), /^manage_task: x$/);
});

test('cost: the page and the pod price a step the same, from the same table', () => {
  // Two copies: agent-conversations.mjs runs in the agent pod and is kept out of the page (refactor-stepA3).
  const pricing = (file) => {
    const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', file), 'utf8');
    const from = src.indexOf('const AGY_MODEL_RATES = [');

    assert.ok(from > 0, file);

    return src.slice(from, src.indexOf('\n}\n', src.indexOf('export function agyStepCostUsd(', from)));
  };

  assert.equal(pricing('agent-clis.mjs'), pricing('agent-conversations.mjs'), 'change a price in both');
  const priced = { type: 'PLANNER_RESPONSE', model: 'gemini-4-flash', input_tokens: 1_000_000, cache_read_tokens: 1_000_000, output_tokens: 1_000_000 };

  assert.ok(agyStepCostUsd(priced) > 0);
  assert.equal(agyStepCostUsd(priced), podStepCostUsd(priced));
});

test('cost: a compaction is a model call too, and the hook\'s transcript_full path is the same session', () => {
  const checkpoint = JSON.parse(lines('08-errors-checkpoint.jsonl')[3]);

  assert.ok(agyStepCostUsd(checkpoint) > 0);
  assert.ok(costIn(lines('08-errors-checkpoint.jsonl').join('\n')) > costIn(lines('08-errors-checkpoint.jsonl').filter((l) => !l.includes('CHECKPOINT')).join('\n')));
  const live = JSON.stringify({ usd: 1.5, sessionId: 'abc', source: 'agy' });

  assert.equal(liveCostOf(live, '/workspace/.home/.gemini/antigravity-cli/brain/abc/.system_generated/logs/transcript_full.jsonl'), 1.5);
  assert.equal(liveCostOf(live, '/workspace/.home/.gemini/antigravity-cli/brain/abc/.system_generated/logs/transcript.jsonl'), 1.5);
});
