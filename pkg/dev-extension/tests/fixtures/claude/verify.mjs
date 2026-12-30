// What claude's screens and transcripts must read as, and the words the readers key on.
//
// The chat reads a CLI that updates itself every few days (the agent pod follows `latest`), and
// two of those updates have already changed a format it parses with nothing noticing: 2.1.328
// moved slash commands to `system/local_command` lines and dropped "Ready to submit your answers?"
// from the question dialog. These are the fixtures that would have failed, and the expectations
// they are held to:
//
//   - tests/claude-cli-contract.test.mjs runs them with the rest of the tests;
//   - scripts/chat-verify.mjs runs them on their own, and checks an installed claude binary for
//     every word in CLI_STRINGS (`--binary`), and drives a throw-away claude through the screens
//     it can draw without a login (`--live`), so an update is checked before anyone meets it.
//
// screens/ is pane text as `tmux capture-pane -p` returns it: the `*-captured.txt` and `*-2.1.332`
// files are real captures (sanitized), the rest reconstructed from the 2.1.332 binary's strings in
// the fullscreen layout. transcripts/ follows real records' shapes; nothing in either is anybody's
// conversation.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  screenDialog, paneNotices, dialogFromState, paneHasComposer,
} from '../../../chat-dialog.mjs';
import { deriveState, paneAsk } from '../../../chat-state.mjs';
import { parseClaudeTranscript } from '../../../chat-transcript.mjs';

export const FIXTURES = path.dirname(fileURLToPath(import.meta.url));

/**
 * Each screen: the dialog it is (`type`, null for none), whether it takes the keyboard, its
 * options' labels in order, how a choice is pressed, and what else the screen says. `ask` is a
 * question dialog read off the pane (paneAsk), which screenDialog leaves to it.
 */
export const SCREENS = {
  'api-retry.txt':                         { type: null, notices: { retry: { error: 'Overloaded', inSeconds: 18, attempt: 3, of: 10 } } },
  'ask-afk-countdown-fullscreen.txt':      { type: null, ask: ['Patch the parser (Recommended)', 'Rewrite the reader', 'Leave it'], countdown: 14 },
  'ask-multi-tab2-fullscreen.txt':         { type: null, ask: ['Chat', 'Focus bar'] },
  'ask-review-fullscreen-2.1.332.txt':     { type: null, ask: 'review' },
  'ask-multi-ticked-captured-2.1.332.txt': { type: null, ask: ['Hammer', 'Saw', 'Drill'], ticked: ['Hammer'] },
  'ask-single-captured-2.1.332.txt':      { type: null, ask: ['Red', 'Green', 'Blue'] },
  'ask-two-second-captured-2.1.332.txt':  { type: null, ask: ['Circle', 'Square'] },
  'ask-review-captured-2.1.332.txt':      { type: null, ask: 'review' },
  // 2.1.339's redrawn question dialog (chat-dialog.mjs ASK_TITLE), captured from 2.1.340 at a phone's 52 columns and at 110.
  'ask-single-multi-captured-2.1.340.txt':            { type: null, composer: false, ask: ['Fix and ship', 'Repair', 'Refetch'], ticked: [] },
  'ask-single-multi-ticked-captured-2.1.340.txt':     { type: null, composer: false, ask: ['Fix and ship', 'Repair', 'Refetch'], ticked: ['Fix and ship', 'Refetch'] },
  'ask-single-multi-submit-row-captured-2.1.340.txt': { type: null, composer: false, ask: ['Fix and ship', 'Repair', 'Refetch'], ticked: ['Fix and ship', 'Refetch'] },
  'ask-multi-tab1-captured-2.1.340.txt':              { type: null, composer: false, ask: ['Branch', 'Commit', 'Push'], ticked: [] },
  'ask-two-second-captured-2.1.340.txt':              { type: null, composer: false, ask: ['Short', 'Detailed'] },
  'ask-single-captured-2.1.340.txt':                  { type: null, composer: false, ask: ['Small', 'Large'] },
  // A phone-width pane (48x24): the question's first lines and the tab strip scrolled off; the hook record makes it whole.
  'ask-narrow-scrolled-q1-captured-2.1.340.txt':      { type: null, composer: false, ask: ['Do both (Recommended)', 'Only the catalog credential', 'Neither for now'] },
  'ask-narrow-q2-captured-2.1.340.txt':               { type: null, composer: false, ask: ['I\'ll provide them', 'Finish without them'] },
  'ask-narrow-review-captured-2.1.340.txt':           { type: null, composer: false, ask: 'review', answers: [{ question: 'P1.11', answer: 'Do both (Recommended)' }, { question: 'Test accts', answer: 'Finish without them' }] },
  'ask-review-captured-2.1.340.txt':                  { type: null, composer: false, ask: 'review', answers: [{ question: 'Git', answer: 'Commit' }, { question: 'Style', answer: 'Detailed' }] },
  'ask-review-unanswered-captured-2.1.340.txt':       { type: null, composer: false, ask: 'review', answers: [{ question: 'Color', answer: '' }, { question: 'Shape', answer: '' }] },
  'ask-review-under-transcript.txt':      { type: null, ask: 'review', answers: [{ question: 'Pick a size', answer: 'Large' }, { question: 'Pick a shape', answer: 'Square' }] },
  'ask-single-fullscreen.txt':             { type: null, ask: ['Patch the parser (Recommended)', 'Rewrite the reader', 'Leave it'] },
  'auto-mode-footer-idle.txt':             { type: null },
  'blank-alt-screen-captured.txt':         { type: null },
  'compacting.txt':                        { type: null, notices: { compacting: true } },
  'config-fullscreen-2.1.332.txt':         { type: 'picker', blocking: true },
  'effort-fullscreen-2.1.332.txt':         { type: 'picker', blocking: true },
  'enterplanmode-fullscreen.txt':          { type: 'generic', blocking: true, press: 'keys', options: ['Yes, enter plan mode', 'No, start implementing now'] },
  'feature-tip-dialog.txt':                { type: 'notice', blocking: false, options: ['Learn more', 'Know this already', 'Dismiss'], reply: 'dismiss' },
  'idle-auto-fullscreen-2.1.332.txt':      { type: null, composer: true },
  'idle-titled-rule-captured-2.1.332.txt': { type: null, composer: true },
  'plan-long-captured-2.1.332.txt':        { type: 'plan', blocking: true, reply: 'feedback', scrolledPlan: true },
  'plan-approval-captured-2.1.332.txt':    { type: 'plan', blocking: true, options: ['Yes, and switch to BYPASS PERMISSIONS (no further prompts) for this session', 'Yes, manually approve edits', 'Tell Claude what to change'], reply: 'feedback', plan: 'Dummy plan (chat UI test)\n\nThere is no real work.\n\n1. After approval, reply plan test done.' },
  'idle-classic-captured.txt':             { type: null, notices: { update: 'installed' } },
  // idle-classic-captured with its update line as 2.1.337 draws a failed one.
  'auto-update-failed.txt':                { type: null, notices: { update: 'failed' } },
  'login-method-captured.txt':             { type: 'login-method', blocking: true, press: 'keys', options: ['Claude account with subscription', 'Anthropic Console account', '3rd-party platform'] },
  'login-method-fullscreen-2.1.332.txt':   { type: 'login-method', blocking: true, press: 'keys', options: ['Claude account with subscription', 'Anthropic Console account', '3rd-party platform'] },
  'login-oauth-url-captured.txt':          { type: 'picker', blocking: true, login: true },
  'mcp-elicitation-fullscreen.txt':        { type: 'elicitation', blocking: true },
  'mcp-new-server-fullscreen.txt':         { type: 'mcp-server', blocking: true, options: ['Use this MCP server', 'Use this and all future MCP servers in this project', 'Continue without using this MCP server'] },
  'model-picker-fullscreen-2.1.332.txt':   { type: 'picker', blocking: true },
  'onboarding-theme-captured.txt':         { type: 'onboarding', blocking: true },
  'perm-bash-default-mode-fullscreen.txt': { type: 'permission', blocking: true, press: 'keys', options: ['Yes', 'Yes, and don\'t ask again for yarn test commands in', 'No', 'No, and tell Claude what to do instead'], tool: 'Bash', command: 'yarn test --ci pkg/dev-extension/tests' },
  'perm-bash-manual-captured-2.1.332.txt': { type: 'permission', blocking: true, press: 'keys', options: ['Yes', 'Yes, and always allow access to /tmp from this project', 'Yes, and switch to auto mode', 'No', 'No, and tell Claude what to do instead'], tool: 'Bash', command: 'touch /tmp/cli-fix-check.txt && echo done' },
  'perm-bash-removal-captured-2.1.358.txt': { type: 'permission', blocking: true, press: 'keys', options: ['Yes', 'No', 'No, and tell Claude what to do instead'], tool: 'Bash', countdown: 117, warning: true },
  'perm-bash-safety-captured.txt':         { type: 'permission', blocking: true, press: 'keys', options: ['Yes', 'No', 'No, and tell Claude what to do instead'], tool: 'Bash', countdown: 6, warning: true, scrolled: true },
  'perm-edit-fullscreen.txt':              { type: 'permission', blocking: true, press: 'keys', options: ['Yes', 'Yes, allow all edits during this session (shift+tab)', 'No', 'No, and tell Claude what to do instead'], tool: 'Edit' },
  'perm-webfetch-fullscreen.txt':          { type: 'permission', blocking: true, press: 'keys', options: ['Yes', 'Yes, and don\'t ask again for example.com', 'No, and tell Claude what to do differently (esc)'], tool: 'WebFetch' },
  'permissions-fullscreen-2.1.332.txt':    { type: 'picker', blocking: true },
  'plan-approval-fullscreen.txt':          { type: 'plan', blocking: true, options: ['Yes, clear context (31% used) and bypass permissions', 'Yes, and bypass permissions', 'Yes, manually approve edits', 'No, refine with Ultraplan in a cloud session', 'No, keep planning'], reply: 'feedback' },
  'plan-mode-footer-idle.txt':             { type: null },
  'rate-limit-options.txt':                { type: 'rate-limit', blocking: true, options: ['Stop and wait for limit to reset', 'Add funds to continue with usage credits', 'Upgrade your plan'] },
  'reply-quoting-compacting.txt':          { type: null, composer: true, notices: { compacting: true } },
  'rewind-picker.txt':                     { type: 'rewind', blocking: true, kind: 'picker' },
  'rewind-restore-choice.txt':             { type: 'rewind', blocking: true, options: ['Restore code and conversation', 'Restore conversation', 'Restore code', 'Summarize from here', 'Never mind'] },
  'survey-session.txt':                    { type: 'survey', blocking: false, options: ['Bad', 'Fine', 'Good', 'Dismiss'], reply: 'dismiss' },
  'theme-fullscreen-2.1.332.txt':          { type: 'onboarding', blocking: true },
  'trust-folder-fullscreen.txt':           { type: 'trust', blocking: true, press: 'keys', options: ['No, exit', 'Yes, I trust this folder'] },
  'trust-fullscreen-2.1.332.txt':          { type: 'trust', blocking: true, press: 'arrows', options: ['No, exit', 'Yes, I trust this folder'] },
  'usage-limit-auto-continue.txt':         { type: null, notices: { resume: '7:20pm' } },
  'working-spinner.txt':                   { type: null },
};

/** Each transcript: what the chat draws, `role[/tone]: start of the text`, and the phase deriveState gives it. */
export const TRANSCRIPTS = {
  'agent-async.jsonl':                 { drawn: ['user: Please do the thing.', 'assistant: '], phase: 'working' },
  'ask-answered.jsonl':                { drawn: ['user: Please do the thing.', 'assistant: Done.'], phase: 'idle' },
  'ask-chat-about-this.jsonl':         { drawn: ['user: Please do the thing.', 'assistant: Done.'], phase: 'idle' },
  'ask-pending-multi-preview.jsonl':   { drawn: ['user: Please do the thing.', 'assistant: '], phase: 'question', question: 'AskUserQuestion' },
  'ask-pending-single.jsonl':          { drawn: ['user: Please do the thing.', 'assistant: '], phase: 'question', question: 'AskUserQuestion' },
  'enterplanmode.jsonl':               { drawn: ['user: Please do the thing.', 'assistant: '], phase: 'working' },
  'exitplanmode-pending.jsonl':        { drawn: ['user: Please do the thing.', 'assistant: '], phase: 'question', question: 'ExitPlanMode' },
  'interrupts.jsonl':                  { drawn: ['user: Please do the thing.', 'assistant: ', 'note: Interrupted'], phase: 'idle' },
  'queued-command.jsonl':              { drawn: ['user: Please do the thing.', 'assistant: ', 'user: also check the tests'], phase: 'working' },
  'todo-and-tasks.jsonl':              { drawn: ['user: Please do the thing.', 'assistant: '], phase: 'working', tools: ['TodoWrite', 'TaskCreate', 'ScheduleWakeup', 'Monitor'] },
  'usage-limit-auto-resume.jsonl':     { drawn: ['user: Please do the thing.', 'assistant: ', 'note/warning: Usage limit reached · continuing automatically at', 'note/info: Usage limit reset · continuing automatically'], phase: 'working', limit: null },
  'user-image.jsonl':                  { drawn: ['user: What is wrong here?'], phase: 'working' },
  'api-error-connection.jsonl':        { drawn: ['user: Please do the thing.', 'assistant: Partial answer', 'note/error: API Error: Connection lost mid-response.'] },
  'api-error-usage-limit.jsonl':       { drawn: ['user: Please do the thing.', 'note/error: You\'ve hit your session limit'], limit: { auto: false } },
  'attachments-visible.jsonl':         { drawn: ['user: Look at @pkg/dev-extension/chat.ts please.', 'note: Read pkg/dev-extension/chat.ts (756 lines)', 'note/info: Plan mode on', 'note/warning: Stopped: it reached the most turns it may take'] },
  'away-summary.jsonl':                { drawn: ['user: Please do the thing.', 'assistant: Done.', 'note/info: Recap: While you were away'] },
  'blocks-exotic.jsonl':               { drawn: ['user: Please do the thing.', 'assistant: Found it.'], thinking: '(Thinking redacted)', tools: ['web_search'] },
  'compact.jsonl':                     { drawn: ['user: Please do the thing.', 'assistant: Done.', 'note/info: Conversation compacted (auto, 878k tokens, 75s)', 'summary: This session is being continued', 'note/info: Compacted while idle'] },
  'hook-attachments.jsonl':            { drawn: ['user: Please do the thing.', 'note/info: Hook (PostToolUse:Bash): Lint failed on 2 files', 'note/warning: Hook failed (UserPromptSubmit), exit 126', 'note/warning: Hook timed out after 30s', 'note/warning: Hook blocked it (PreToolUse:Bash)'] },
  'local-command-system-2.1.328.jsonl': { drawn: ['note: /model sonnet', 'note: Set model to `claude-sonnet-5-5`'], pendingModel: 'claude-sonnet-5-5' },
  'local-command-user-2.1.317.jsonl':  { drawn: ['note: /model sonnet', 'note: Set model to `claude-sonnet-5-5`'], pendingModel: 'claude-sonnet-5-5' },
  'local-shell-and-effort.jsonl':      { drawn: ['note: Ran `git status` in the terminal', 'note: Output', 'note: /effort high', 'note: Set effort level to high', 'note/info: This conversation continued in another session'], pendingEffort: 'high' },
  'meta-notices.jsonl':                { drawn: ['note/quiet: "dashboard-e1", which you asked to be notified about, is idle now'] },
  'model-only-messages.jsonl':         { drawn: ['user: Coordinate the two implementers, please.', 'assistant: ', 'note/quiet: Claude received a message from pr-implementer', 'assistant: Both are on it.', 'note/quiet: Claude received a message from pr-implementer', 'assistant: Noted.', 'note/quiet: Claude received a message from reviewer', 'note/quiet: Claude received a message from dashboard-e1', 'user: Why did the chat show an <agent-message> block as mine?'], phase: 'working' },
  'model-fallback.jsonl':              { drawn: ['user: Please do the thing.', 'note/warning: Opus declined; retried with Sonnet', 'assistant: Answer'] },
  'peer-messages.jsonl':               { drawn: ['user: Please do the thing.', 'assistant: ', 'note/quiet: Claude received a message from dashboard-e1', 'note/quiet: Claude received instructions from the agent that started it', 'assistant: Done.', 'note/quiet: Claude received a message from dashboard-e1'], phase: 'working' },
  'rewind.jsonl':                      { drawn: ['user: Please do the thing.', 'note/info: Rewound', 'user: A different question after /rewind', 'assistant: Second answer'] },
  'scheduled-wakeup.jsonl':            { drawn: ['note/quiet: Woke on schedule: check CI'], phase: 'working' },
  // A subagent's ending is one line pointing at its launch row, which holds the report (subagents.mjs): not said twice.
  'task-notifications.jsonl':          { drawn: ['note/quiet: Background task completed: Wait for the pod', 'note/quiet: Monitor · watch CI: job e2e failed', 'note/quiet: Review the diff finished'] },
  'permission-denied-safety.jsonl':    { drawn: ['user: Please do the thing.', 'assistant: ', 'note/warning: Blocked by Claude Code\'s safety check, not by you', 'assistant: Done.'] },
  'tool-results-media.jsonl':          { drawn: ['user: Please do the thing.', 'assistant: '], results: ['[image]', 'Loaded tools: WebFetch'] },
  'usage-limit-waiting.jsonl':         { drawn: ['user: Please do the thing.', 'note/error: You\'ve hit your session limit', 'note/warning: Usage limit reached · continuing automatically at 7:20pm'], phase: 'idle', limit: { auto: true, resumeAt: '7:20pm' } },
  'usage-limit-resumed.jsonl':         { drawn: ['user: Please do the thing.', 'note/error: You\'ve hit your session limit', 'note/warning: Usage limit reached', 'note/info: Usage limit reset', 'assistant: '], phase: 'working', limit: null },
};

/**
 * The words the readers key on, as the CLI writes them. An update that drops one of these has
 * changed something the chat reads; `scripts/chat-verify.mjs --binary` looks for each in a claude
 * binary. Words built at runtime ("Do you want to " + "make this edit to") are listed by the part
 * that is literal.
 */
export const CLI_STRINGS = [
  // The question dialog (chat-dialog.mjs: paneAsk, questionStep, countdownFrom).
  // 'Review your answers', 'Chat about this' and 'Some questions are unanswered' went in 2.1.339; the readers
  // still know them for an older claude, and these are what the current one draws.
  'Submit answers', 'Type something', 'Type something else', 'Not answered', 'Space to toggle', 'auto-continue in', 'any key to stay',
  // Permission prompts and the safety check (screenDialog, permission).
  'Do you want to proceed?', 'make this edit to', 'will automatically block this request in', 'can\'t be sure it read this command', 'No, and tell Claude what to do differently',
  // Dialogs that send no Notification.
  'Quick safety check', 'Yes, I trust this folder', 'Select login method:', 'Paste code here', 'What do you want to do?', 'New MCP server found in', 'requests your input',
  'Restore code and conversation', 'Choose the text style', 'How is Claude doing this session?', 'Would you like to proceed?', 'Ready to code?',
  // What only the screen says (paneNotices).
  'Usage limit reached', 'ontinuing automatically', 'Compacting conversation', 'will retry in', 'Update installed', 'Auto-update failed',
  // Transcript records (chat-transcript.mjs, chat-state.mjs).
  'local_command', 'isApiErrorMessage', 'away_summary', 'compact_boundary', 'task-notification', 'queued_command', 'hook_system_message', 'hook_non_blocking_error',
  'hook_cancelled', 'auto-continuation', 'cross-session-message', 'cutUuid', 'continued-in', 'turn_duration', 'stop_hook_summary', 'queue-operation', 'Monitor event',
  'Another Claude session sent a message', 'Cross-session idle notice', 'bash-input',
  // Hooks and notification types (chat-hook.mjs, agent-activity.mjs).
  'PermissionRequest', 'StopFailure', 'permission_prompt', 'idle_prompt', 'quota_auto_resume_fired', 'elicitation_dialog', 'agent_needs_input', 'worker_permission_prompt',
  // The environment the pane sets (claude-session.sh).
  'CLAUDE_AFK_TIMEOUT_MS',
];

const label = (m) => `${ m.role }${ m.tone ? `/${ m.tone }` : '' }: ${ (m.text || '').replace(/\n/g, ' ') }`;

/** Every screen fixture against its expectation; the failures, as sentences. */
export function verifyScreens(dir = path.join(FIXTURES, 'screens')) {
  const failures = [];

  for (const [file, want] of Object.entries(SCREENS)) {
    const text = fs.readFileSync(path.join(dir, file), 'utf8');
    const got = screenDialog(text, 0);
    const fail = (why) => failures.push(`${ file }: ${ why }`);

    if (want.composer !== undefined && paneHasComposer(text) !== want.composer) {
      fail(`composer ${ paneHasComposer(text) ? 'found' : 'not found' }, expected ${ want.composer ? 'one' : 'none' }`);
    }
    if ((got?.type || null) !== want.type) {
      fail(`read as ${ got?.type || 'no dialog' }, expected ${ want.type || 'no dialog' }`);
      continue;
    }
    if (want.blocking !== undefined && got.blocking !== want.blocking) {
      fail(`blocking ${ got.blocking }, expected ${ want.blocking }`);
    }
    if (want.kind && got.kind !== want.kind) {
      fail(`kind ${ got.kind }, expected ${ want.kind }`);
    }
    if (want.press && got.press !== want.press) {
      fail(`pressed by ${ got.press }, expected ${ want.press }`);
    }
    if (want.reply && got.reply !== want.reply) {
      fail(`a typed message would ${ got.reply || 'be refused' }, expected ${ want.reply }`);
    }
    if (want.options) {
      const labels = got.options.map((o) => o.label);

      if (JSON.stringify(labels) !== JSON.stringify(want.options)) {
        fail(`options ${ JSON.stringify(labels) }, expected ${ JSON.stringify(want.options) }`);
      }
    }
    if (want.tool && got.detail?.tool !== want.tool) {
      fail(`about tool ${ got.detail?.tool || 'none' }, expected ${ want.tool }`);
    }
    if (want.command && !String(got.detail?.command || '').includes(want.command)) {
      fail(`command ${ JSON.stringify(got.detail?.command) } lacks ${ JSON.stringify(want.command) }`);
    }
    if (want.scrolledPlan !== undefined && !!got.detail?.scrolled !== want.scrolledPlan) {
      fail(`plan ${ got.detail?.scrolled ? 'said' : 'not said' } to be scrolled`);
    }
    if (want.scrolledPlan && /[↑↓]/.test(got.prompt)) {
      fail('the scroll bar\'s arrow is in the plan text');
    }
    if (want.plan !== undefined && got.prompt !== want.plan) {
      fail(`plan read as ${ JSON.stringify(got.prompt) }, expected ${ JSON.stringify(want.plan) }`);
    }
    if (want.reply === 'feedback' && !got.options.some((o) => o.input)) {
      fail('no feedback row that takes words');
    }
    if (want.warning && !got.warning) {
      fail('lost the safety check\'s warning');
    }
    if (want.scrolled && !got.detail?.scrolled) {
      fail('did not say the command is scrolled out of view');
    }
    if (want.countdown !== undefined && !want.ask && got.countdown?.seconds !== want.countdown) {
      fail(`countdown ${ got.countdown?.seconds }, expected ${ want.countdown }`);
    }
    if (want.ask) {
      const ask = paneAsk(text, 0);

      if (want.answers && JSON.stringify(ask?.answers) !== JSON.stringify(want.answers)) {
        fail(`review answers ${ JSON.stringify(ask?.answers) }, expected ${ JSON.stringify(want.answers) }`);
      }
      if (want.ask === 'review' ? !ask?.review : JSON.stringify(ask?.options.map((o) => o.label)) !== JSON.stringify(want.ask)) {
        fail(`question read as ${ JSON.stringify(ask && (ask.review ? 'review' : ask.options.map((o) => o.label))) }, expected ${ JSON.stringify(want.ask) }`);
      }
      if (want.ticked && JSON.stringify(ask?.options.filter((o) => o.selected).map((o) => o.label)) !== JSON.stringify(want.ticked)) {
        fail(`ticked ${ JSON.stringify(ask?.options.filter((o) => o.selected).map((o) => o.label)) }, expected ${ JSON.stringify(want.ticked) }`);
      }
      if (want.countdown !== undefined && ask?.countdown?.seconds !== want.countdown) {
        fail(`question countdown ${ ask?.countdown?.seconds }, expected ${ want.countdown }`);
      }
    }
    if (want.notices) {
      const n = paneNotices(text);

      for (const [k, v] of Object.entries(want.notices)) {
        const ok = k === 'retry' ? JSON.stringify(n.retry) === JSON.stringify(v) : k === 'resume' ? n.resume?.at === v : k === 'update' ? n.update === v : !!n[k] === !!v;

        if (!ok) {
          fail(`notice ${ k } read as ${ JSON.stringify(n[k]) }, expected ${ JSON.stringify(v) }`);
        }
      }
    }
  }
  for (const file of fs.readdirSync(dir)) {
    if (!SCREENS[file]) {
      failures.push(`${ file }: a screen with no expectation; add it to SCREENS`);
    }
  }

  return failures;
}

/** Every transcript fixture against its expectation. */
export function verifyTranscripts(dir = path.join(FIXTURES, 'transcripts')) {
  const failures = [];

  for (const [file, want] of Object.entries(TRANSCRIPTS)) {
    const lines = fs.readFileSync(path.join(dir, file), 'utf8').split('\n').filter(Boolean);
    const drawn = parseClaudeTranscript(lines);
    const labels = drawn.map(label);
    const fail = (why) => failures.push(`${ file }: ${ why }`);

    if (labels.length !== want.drawn.length || !want.drawn.every((w, i) => labels[i].startsWith(w))) {
      fail(`drawn as ${ JSON.stringify(labels.map((l) => l.slice(0, 70))) }, expected ${ JSON.stringify(want.drawn) }`);
    }
    if (want.thinking && !drawn.some((m) => m.thinking === want.thinking)) {
      fail(`no thinking reading ${ want.thinking }`);
    }
    if (want.tools && JSON.stringify(drawn.flatMap((m) => m.tools.map((t) => t.name))) !== JSON.stringify(want.tools)) {
      fail(`tools ${ JSON.stringify(drawn.flatMap((m) => m.tools.map((t) => t.name))) }`);
    }
    if (want.results && JSON.stringify(drawn.flatMap((m) => m.tools.map((t) => t.result))) !== JSON.stringify(want.results)) {
      fail(`results ${ JSON.stringify(drawn.flatMap((m) => m.tools.map((t) => t.result))) }`);
    }
    if (want.detail && !drawn.some((m) => String(m.detail || '').includes(want.detail))) {
      fail(`no note carries ${ want.detail }`);
    }
    const entries = lines.map((l) => JSON.parse(l));
    const last = Date.parse(entries[entries.length - 1].timestamp || '') || Date.parse('2026-11-25T10:10:00Z');
    const state = deriveState({
      entries, hook: null, attached: true, alive: true, paneText: '', now: last + 5000,
    });

    if (want.phase && state.phase !== want.phase) {
      fail(`phase ${ state.phase }, expected ${ want.phase }`);
    }
    if (want.question && state.question?.tool !== want.question) {
      fail(`pending question ${ state.question?.tool || 'none' }, expected ${ want.question }`);
    }
    if (want.pendingModel !== undefined && state.pendingModel !== want.pendingModel) {
      fail(`pending model ${ state.pendingModel }, expected ${ want.pendingModel }`);
    }
    if (want.pendingEffort !== undefined && state.pendingEffort !== want.pendingEffort) {
      fail(`pending effort ${ state.pendingEffort }, expected ${ want.pendingEffort }`);
    }
    if (want.limit === null && state.limit) {
      fail(`still at a usage limit: ${ JSON.stringify(state.limit) }`);
    }
    if (want.limit) {
      for (const [k, v] of Object.entries(want.limit)) {
        if (state.limit?.[k] !== v) {
          fail(`limit.${ k } is ${ JSON.stringify(state.limit?.[k]) }, expected ${ JSON.stringify(v) }`);
        }
      }
    }
  }
  for (const file of fs.readdirSync(dir)) {
    if (!TRANSCRIPTS[file]) {
      failures.push(`${ file }: a transcript with no expectation; add it to TRANSCRIPTS`);
    }
  }

  return failures;
}

/** The words of CLI_STRINGS that a CLI binary's text no longer has. */
export function missingStrings(binaryText) {
  return CLI_STRINGS.filter((s) => !binaryText.includes(s));
}

/** The words of CLI_STRINGS that no fixture shows: a word keyed on with nothing pinning it. */
export function unpinnedStrings() {
  // Whitespace folded: a narrow pane wraps "Would you like to / proceed?".
  const all = ['screens', 'transcripts', 'hooks'].flatMap((d) => fs.readdirSync(path.join(FIXTURES, d)).map((f) => fs.readFileSync(path.join(FIXTURES, d, f), 'utf8'))).join('\n').replace(/\s+/g, ' ');
  const product = ['chat-dialog.mjs', 'chat-state.mjs', 'chat-transcript.mjs', 'agent-activity.mjs', 'seed/claude-session.sh', 'seed/chat-hook.mjs']
    .map((f) => fs.readFileSync(path.join(FIXTURES, '../../..', f), 'utf8')).join('\n');

  return CLI_STRINGS.filter((s) => !all.includes(s) && !product.includes(s));
}

/** A state's dialog for a screen, the way the chat builds it. */
export function dialogFor(text, phase = 'waiting') {
  return dialogFromState({ phase }, text, {}, { now: 0 });
}
