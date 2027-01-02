// "I'm being asked to allow things a lot" (2026-12-29): Claude Code asks about a removal it could not read for certain
// even in a chat that skips permissions. Such a command goes back to claude to be written again and nobody is asked, in a
// structured chat (claude-stream-adapter.mjs) and in a terminal's (chat-hook.mjs); what is left for the person says why it
// is asked and which line it is about. The reasons and the screen are claude 2.1.358's, taken with a stand-in for the
// model and a shell that ran nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { signinCli, signinCopy } from '../agent-signin.mjs';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { parse } from '@vue/compiler-sfc';

import {
  dialogFromState, isSentBackResult, permissionDetail, removalExtract, removalNotice, screenDialog,
} from '../chat-dialog.mjs';
import { parseClaudeTranscript } from '../chat-transcript.mjs';
import { toolGroup } from '../chat-state.mjs';
import { ClaudeStreamAdapter } from '../seed/agent/claude-stream-adapter.mjs';
import { sentBackWords } from '../seed/agent/removal-asks.mjs';
import { ADAPTER_EVENT_TYPES } from '../seed/agent/provider-adapter.mjs';
import { renderSessionTemplate } from '../seed/agent/session-render.mjs';
import { flush, makeRig } from './chat-p1-page-rig.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const VARIABLE = 'Dangerous rm operation on possibly-empty variable path: $OUT/* in `rm -rf $OUT/*` (rewrite it as "${OUT:?}"/* or use a literal path)';
const FOLDER = 'Dangerous rm operation on \'cut/*\': Claude Code can\'t follow the directory changes in this command, so it can\'t tell what that would remove';
const UNSURE = 'Claude Code can\'t be sure it read this command the way the shell will, so it can\'t rule out a dangerous removal. Read the command, and don\'t go ahead if you can\'t tell what it does.';
const UNREAD = [
  VARIABLE, FOLDER, UNSURE,
  'Dangerous rm operation on statically-unresolvable target: command substitution output',
  'This shell -c script runs rm and could not be checked',
];
const CRITICAL = 'Dangerous rm operation on critical path: /usr';

/* ── A structured chat ───────────────────────────────────────────────────────────────────────── */

/** A chat in a turn on a claude that is only its pipes. `ask(over)` is a permission claude asks for; it answers what claude got. */
async function chat(t, opts = { dangerouslySkipPermissions: true }, mode = 'bypassPermissions') {
  const proc = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), pid: 51515, kill: () => proc.emit('exit', 0, null),
  });
  const send = (o) => proc.stdout.write(`${ JSON.stringify(o) }\n`);
  const answers = new Map();
  const opened = [];
  let n = 0;

  proc.stdin.on('data', (chunk) => String(chunk).split('\n').filter(Boolean).map((line) => JSON.parse(line)).forEach((msg) => {
    if (msg.request?.subtype === 'initialize') {
      send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } });
    } else if (msg.type === 'control_response') {
      answers.set(msg.response.request_id, msg.response.response);
    } else if (msg.type === 'user') {
      send({ type: 'system', subtype: 'init', session_id: 's', model: 'm', permissionMode: mode });
    }
  }));
  const adapter = new ClaudeStreamAdapter({ id: 'conv-removals', cwd: os.tmpdir(), spawn: () => proc, exitGraceMs: 1, killGraceMs: 1, ...opts });

  adapter.on('error', () => {});
  adapter.on('event', (e) => e.type === ADAPTER_EVENT_TYPES.REQUEST_OPEN && opened.push(e.request));
  await adapter.startSession();
  t.after(() => adapter.close().catch(() => {}));
  const turn = async() => {
    adapter.sendTurn('go').catch(() => {});
    await flush();
  };

  await turn();

  return {
    adapter,
    opened,
    turn,
    endTurn: async() => {
      send({ type: 'result', subtype: 'success', session_id: 's', result: 'done' });
      await flush();
    },
    ask: async(over = {}) => {
      const id = `cr-${ ++n }`;

      send({
        type:       'control_request',
        request_id: id,
        request:    {
          subtype: 'can_use_tool', tool_name: 'Bash', input: { command: `rm -rf $OUT/* # ${ n }` }, tool_use_id: `toolu_${ n }`, decision_reason: VARIABLE, decision_reason_type: 'safetyCheck', permission_suggestions: [], ...over,
        },
      });
      await flush();

      return answers.get(id);
    },
  };
}

test('a removal Claude Code could not read goes back to claude with its reason, and nobody is asked', async(t) => {
  for (const reason of UNREAD) {
    // One of several joined commands: claude says the same reason with another type.
    for (const type of ['safetyCheck', 'subcommandResults']) {
      const c = await chat(t);
      const answer = await c.ask({ decision_reason: reason, decision_reason_type: type });

      assert.equal(answer?.behavior, 'deny', reason);
      assert.ok(answer.message.includes(reason), 'claude is told why');
      assert.match(answer.message, /rm -f "\$\{DIR:\?\}"\/\*/, 'and how to write it');
      assert.match(answer.message, /Do not remove it by another route/, 'so that the check stays what decides');
      assert.deepEqual(c.opened, [], 'no card');
      assert.deepEqual([c.adapter.state.phase, c.adapter.state.activeRequests.length], ['working', 0], 'and nothing says it waits');
    }
  }
});

test('the third in a turn is the person\'s, with its reason; so is the same command again; the next turn starts over', async(t) => {
  const c = await chat(t);

  assert.equal((await c.ask()).behavior, 'deny');
  assert.equal((await c.ask()).behavior, 'deny');
  assert.equal(await c.ask(), undefined, 'the third waits for the person');
  assert.deepEqual(c.opened.map((r) => [r.kind, r.title, r.warning]), [['permission', 'Bash', VARIABLE]]);
  assert.equal(c.adapter.state.phase, 'permission');
  await c.adapter.respondToRequest(c.opened[0].requestId, 'deny');
  await c.endTurn();
  await c.turn();
  const same = { input: { command: 'rm -rf $OUT/*' } };

  assert.equal((await c.ask(same)).behavior, 'deny', 'a new turn');
  assert.equal(await c.ask(same), undefined, 'the same command, unchanged');
  assert.equal(c.opened.length, 2);
});

test('any other question is the person\'s as before: another tool, another reason, a removal that was read, another mode', async(t) => {
  const c = await chat(t);

  for (const [over, said] of [
    [{ tool_name: 'Write', input: { file_path: '/w/a', content: 'x' } }, { warning: VARIABLE }],
    [{ decision_reason: CRITICAL }, { warning: CRITICAL }],
    [{ decision_reason: 'This command writes to a protected file' }, { warning: 'This command writes to a protected file' }],
    [{ decision_reason: 'Rule Bash(rm *) from user settings says to ask.', decision_reason_type: 'rule' }, { note: 'Rule Bash(rm *) from user settings says to ask.' }],
    [{ decision_reason: undefined, decision_reason_type: undefined }, {}],
  ]) {
    const before = c.opened.length;

    assert.equal(await c.ask(over), undefined, JSON.stringify(said));
    assert.equal(c.opened.length, before + 1);
    const { warning, note } = c.opened.at(-1);

    assert.deepEqual({ warning, note }, { warning: undefined, note: undefined, ...said }, 'the card says why');
    await c.adapter.respondToRequest(c.opened.at(-1).requestId, 'deny');
  }
  for (const mode of ['default', 'acceptEdits', 'plan']) {
    const other = await chat(t, { permissionMode: mode, allowDangerouslySkipPermissions: true }, mode);

    assert.equal(await other.ask(), undefined, mode);
    assert.equal(other.opened.length, 1, `${ mode }: asked at once`);
  }
  // Bypass when it started, and changed since: claude's own word for its mode is what counts.
  const left = await chat(t, { dangerouslySkipPermissions: true }, 'plan');

  assert.equal(await left.ask(), undefined);
  assert.equal(left.opened.length, 1);
});

test('a subagent\'s goes back too, counted by itself, and its third names it', async(t) => {
  const c = await chat(t);

  assert.equal((await c.ask()).behavior, 'deny');
  assert.equal((await c.ask()).behavior, 'deny');
  assert.equal((await c.ask({ agent_id: 'agent-a' })).behavior, 'deny', 'its first, whatever the chat had');
  assert.equal((await c.ask({ agent_id: 'agent-a' })).behavior, 'deny');
  assert.equal(await c.ask({ agent_id: 'agent-a' }), undefined);
  assert.deepEqual(c.opened.map((r) => [r.agentId, r.warning]), [['agent-a', VARIABLE]]);
});

/* ── A terminal's ────────────────────────────────────────────────────────────────────────────── */

/** A pane's own claude, to its hook. Its payload has no reason in it, and `permission_suggestions` only without a rule. */
function pane(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-hook-removal-'));
  const env = {
    ...process.env, HOME: path.join(home, '.home'), MC_SESSION: 'p-ws-1', MC_LOOP_PID: '4242', MC_PROC_DIR: home, CLAUDE_HARNESS_API: 'http://127.0.0.1:9',
  };
  const state = path.join(home, 'sessions', 'p-ws-1.state.json');

  fs.mkdirSync(env.HOME, { recursive: true });
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));

  return (command, over = {}, more = {}) => {
    fs.rmSync(state, { force: true });
    const r = spawnSync(process.execPath, [path.join(PKG, 'seed/chat-hook.mjs')], {
      input: JSON.stringify({
        hook_event_name: 'PermissionRequest', session_id: 's', prompt_id: 'turn-1', permission_mode: 'bypassPermissions', tool_name: 'Bash', tool_input: { command }, permission_suggestions: [], ...over,
      }),
      env:      { ...env, ...more },
      encoding: 'utf8',
    });

    assert.equal(r.status, 0, r.stderr);

    return { said: r.stdout && JSON.parse(r.stdout).hookSpecificOutput, waits: fs.existsSync(state) };
  };
}

test('a terminal chat\'s goes back by its hook, and is not kept as waiting; the third in the turn is asked as before', (t) => {
  const ask = pane(t);
  const first = ask('cd art && rm -f cut/*');

  assert.deepEqual([first.said.hookEventName, first.said.decision.behavior, first.waits], ['PermissionRequest', 'deny', false]);
  assert.match(first.said.decision.message, /could not read it for certain\.\nSend it again in a form this check can read/);
  assert.deepEqual(ask('cd art && rm -f cut/*'), { said: '', waits: true }, 'the same again');
  assert.equal(ask('rm -rf $OUT/*').said.decision.behavior, 'deny');
  assert.deepEqual(ask('rm -rf $OUT/a'), { said: '', waits: true }, 'the third');
  assert.equal(ask('rm -rf $OUT/a', { agent_id: 'agent-a' }).said.decision.behavior, 'deny', 'a subagent has its own');
  assert.equal(ask('rm -rf $OUT/a', { prompt_id: 'turn-2' }).said.decision.behavior, 'deny', 'and so has the next turn');
});

test('a terminal chat\'s hook decides nothing else: a rule\'s ask, a removal that reads plainly, another tool or mode, a structured chat', (t) => {
  const ask = pane(t);
  const asked = { said: '', waits: true };

  assert.deepEqual(ask('cd art && rm -f cut/*', { permission_suggestions: undefined }), asked, 'a rule of the person\'s that asks');
  assert.deepEqual(ask('rm -rf /usr'), asked, 'nothing in it to write another way');
  assert.deepEqual(ask('cd art && docker run --rm $IMAGE'), asked, 'no removal in it');
  assert.deepEqual(ask('rm -f $A/*', { tool_name: 'Write' }), asked);
  assert.deepEqual(ask('rm -f $A/*', { permission_mode: 'plan' }), asked);
  assert.deepEqual(ask('rm -f $A/*', {}, { MC_LOOP_PID: '' }), asked, 'its adapter answers for a structured chat');
});

/* ── The card (Q91) ──────────────────────────────────────────────────────────────────────────── */

const LONG = `cd /w\n${ 'echo a line of a long command\n'.repeat(300) }rm -f a.tmp\nrm -rf $OUT/*`;

test('Q91: removalNotice maps all seven known safety checks to plain English and keeps unknown checks verbatim', () => {
  assert.deepEqual(removalNotice(VARIABLE), {
    isDelete: true,
    heading:  'Allow this delete?',
    sentence: 'If $OUT is empty, this deletes the wrong files.',
    raw:      VARIABLE,
  });
  assert.equal(
    removalNotice('Dangerous rm operation on possibly-empty variable path: $A/$B/* in `rm -rf $A/$B/*`').sentence,
    'If $A or $B is empty, this deletes the wrong files.',
  );
  assert.equal(
    removalNotice('Dangerous rm operation on possibly-empty variable path: /*').sentence,
    'Part of the path may be empty, and then this deletes the wrong files.',
  );
  assert.equal(
    removalNotice('Dangerous rm operation on statically-unresolvable target: command substitution output').sentence,
    'What this deletes is only known when it runs.',
  );
  assert.equal(
    removalNotice('Dangerous rm operation detected: the target is the output of a command substitution').sentence,
    'What this deletes is only known when it runs.',
  );
  assert.equal(removalNotice(FOLDER).sentence, "This changes folders first, so it can't be checked where it deletes.");
  assert.equal(removalNotice('This shell -c script runs rm and could not be checked').sentence, "This deletes from inside a script, which can't be checked.");
  assert.equal(removalNotice('This command could not be checked for dangerous rm operations').sentence, "It can't be checked what this command deletes.");
  assert.equal(removalNotice(UNSURE).sentence, "It can't be checked what this command deletes.");
  assert.equal(removalNotice(CRITICAL).sentence, 'This deletes /usr, and much more than this chat needs it.');
  assert.equal(
    removalNotice("Dangerous rm operation on working directory or its ancestor: '/w'").sentence,
    'This deletes /w, and this chat works in it.',
  );
  assert.deepEqual(removalNotice('This command writes to a protected file'), {
    isDelete: false,
    heading:  'Allow this command?',
    sentence: 'This command writes to a protected file',
    raw:      'This command writes to a protected file',
  });
});

test('Q91: removalExtract and permissionDetail enforce all 7 line rules and keep the whole command untruncated', async() => {
  const mod = await makeRig({ adapter: 'stream-json', cliName: 'claude' });
  const of = (over, command = LONG) => mod.dialogFromAdapterRequests([{
    requestId: 'r1', kind: 'permission', title: 'Bash', prompt: 'Bash', options: [], toolCall: { toolCallId: 't1', title: 'Bash', rawInput: { command } }, ...over,
  }], 'claude');
  const card = of({ warning: VARIABLE });

  assert.deepEqual([card.warning, card.detail.removal], [VARIABLE, 'rm -rf $OUT/*']);
  // Rule 7: whole command is NOT cut at 6,000 characters.
  assert.equal(card.detail.command, LONG, 'safety-check command stays untruncated');
  assert.ok(card.detail.command.length > 6000);
  // Rule 1: short command (<= 4 lines & <= 300 chars) has removalShort: true, no separate removal line.
  assert.deepEqual(removalExtract('rm -rf $OUT/*', VARIABLE), { short: true, lines: '', more: 0, none: false });
  assert.equal(of({ warning: VARIABLE }, 'rm -rf $OUT/*').detail.removalShort, true);
  assert.equal(of({ warning: VARIABLE }, 'rm -rf $OUT/*').detail.removal, undefined);
  assert.equal(of({}).detail.removal, undefined, 'and nothing without a warning');
  assert.equal(of({ note: 'This command requires approval' }).note, 'This command requires approval');

  // Rule 2 & 5: reason naming nothing shows first 3 deletes and counts remaining without appending '…'.
  const five = `${ 'echo pad\n'.repeat(10) }rm -f a\nrm -f b\nrm -f c\nrm -f d\nrm -f e\nrm -f f\nrm -f g`;
  const fiveRes = removalExtract(five, UNSURE);

  assert.deepEqual(fiveRes, { short: false, lines: 'rm -f a\nrm -f b\nrm -f c', more: 4, none: false });

  // Rule 3: delete is NEVER cut mid-command (even past 240 chars); at most 80 chars before it; '…' only where context is omitted.
  const longDelete = `rm -rf ${ Array.from({ length: 20 }, (_, i) => `/tmp/folder-number-${ i }-with-a-long-name`).join(' ') }`;
  const oneLine = `${ 'echo one; '.repeat(60) }${ longDelete } && ${ 'echo two; '.repeat(60) }`;
  const extractedLong = removalExtract(oneLine, UNSURE).lines;

  assert.ok(extractedLong.startsWith('…'), 'ellipsis before when leading text is trimmed');
  assert.ok(extractedLong.endsWith('…'), 'ellipsis after when trailing command is trimmed');
  assert.ok(extractedLong.includes(longDelete), 'the delete command itself is never cut');
  assert.ok(!extractedLong.includes('echo two'), 'stops at && boundary');

  // Rule 4: backslash continuations stay together as one logical delete, and xargs rm at EOL matches.
  const multiLine = `${ 'echo setup\n'.repeat(10) }rm -rf \\\n  /tmp/first \\\n  /tmp/second\nfind /tmp -name '*.tmp' | xargs rm`;
  const multiRes = removalExtract(multiLine, UNSURE);

  assert.equal(multiRes.lines, "rm -rf \\\n  /tmp/first \\\n  /tmp/second\nfind /tmp -name '*.tmp' | xargs rm");
  assert.equal(multiRes.more, 0);

  // Rule 6: none found sets none: true so the fold opens automatically.
  const noRm = `${ 'echo hello\n'.repeat(10) }python3 cleanup.py`;

  assert.deepEqual(removalExtract(noRm, UNSURE), { short: false, lines: '', more: 0, none: true });

  // Rule 7: upstream truncation count propagates through permissionDetail.
  assert.equal(permissionDetail('Bash', { command: LONG }, VARIABLE, 2100).truncatedChars, 2100);
});

test('a terminal\'s card has them too, and its own words are not taken from the command', () => {
  const text = fs.readFileSync(path.join(PKG, 'tests/fixtures/claude/screens/perm-bash-removal-captured-2.1.358.txt'), 'utf8');
  const seen = screenDialog(text, Date.now());

  assert.deepEqual([seen.header, seen.detail.command.split('\n').at(-1).replace(/^│\s*/, '')], ['Safety check', 'rm -rf $OUT/*'], 'the command without the reason');
  assert.equal(seen.warning.replace(/^│\s*/, ''), VARIABLE);
  const hook = { event: 'PermissionRequest', at: new Date().toISOString(), permission: { tool: 'Bash', input: { command: LONG }, toolUseId: 't1' } };
  const card = dialogFromState({ phase: 'waiting', entries: [] }, text, {}, { entries: [], hook, now: Date.now() });

  assert.equal(card.detail.removal, 'rm -rf $OUT/*');
  // Words a command can have, one of them at the start of its line.
  const within = screenDialog(text.replaceAll('echo one', 'echo "could not be checked, a dangerous removal"').replaceAll('echo two', 'Claude Code can\'t be sure'), Date.now());

  assert.match(within.detail.command, /a dangerous removal[\s\S]*can't be sure[\s\S]*rm -rf/, 'the whole command');
  assert.equal(within.warning.replace(/^│\s*/, ''), VARIABLE);
});

test('Q91: ChatQuestion renders safety-check elements in designer order, screen-reader delete label, and Q92 sent-back row is muted', () => {
  const qSrc = fs.readFileSync(path.join(PKG, 'components/chat/ChatQuestion.vue'), 'utf8');

  // Screen reader announces "asks to delete files" for delete safety checks, not "asks to run Bash".
  assert.match(qSrc, /if \(safetyNotice\.value\?\.isDelete\) \{\s*return `\$\{ who \} asks to delete files`;/);

  // Designer element order inside the safety-check template branch.
  const idx = (testid) => qSrc.indexOf(`data-testid="${ testid }"`);

  assert.ok(idx('chat-dialog-safety-heading') > 0);
  assert.ok(idx('chat-dialog-subagent') > idx('chat-dialog-safety-heading'));
  assert.ok(idx('chat-dialog-safety-reason') > idx('chat-dialog-subagent'));
  assert.ok(idx('chat-dialog-removal') > idx('chat-dialog-safety-reason'));
  assert.ok(idx('chat-dialog-removal-more') > idx('chat-dialog-removal'));
  assert.ok(idx('chat-dialog-removal-none') > idx('chat-dialog-removal-more'));
  assert.ok(idx('chat-dialog-description') > idx('chat-dialog-removal-none'));
  assert.ok(idx('chat-dialog-whole') > idx('chat-dialog-description'));
  assert.ok(idx('chat-dialog-truncated') > idx('chat-dialog-whole'));
  assert.ok(idx('chat-dialog-claude-says') > idx('chat-dialog-truncated'));

  // Q92: sent-back command result is not an error in transcript parsing, toolGroup, or ChatToolRow.
  const sentMsg = sentBackWords(VARIABLE);

  assert.equal(isSentBackResult(sentMsg), true);
  assert.equal(isSentBackResult('Permission denied'), false);

  const rawTranscript = [
    JSON.stringify({ type: 'assistant', uuid: 'a1', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu-1', name: 'Bash', input: { command: 'rm -rf $OUT/*' } }] } }),
    JSON.stringify({ type: 'user', uuid: 'u1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-1', is_error: true, content: sentMsg }] } }),
  ];
  const parsed = parseClaudeTranscript(rawTranscript);
  const call = parsed[0].tools[0];

  assert.equal(call.sentBack, true, 'transcript marks sent-back tool call');
  assert.equal(call.resultIsError, false, 'sent-back tool call is not marked as an error');
  assert.equal(toolGroup([call]).failed, 0, 'toolGroup does not count sent-back call as a failure');

  const rowSrc = fs.readFileSync(path.join(PKG, 'components/chat/ChatToolRow.vue'), 'utf8');

  assert.match(rowSrc, /Sent back to Claude to write it more clearly/);
  assert.match(rowSrc, /const own = ref\(!!props\.toolIo && !props\.call\.sentBack\);/, 'sent-back row starts closed even when toolIo is on');
});

test('Q91: mounted ChatQuestion omits terminal prompt ("Do you want to proceed?") on a safety-check card and announces delete to screen readers', async() => {
  const { createRequire } = await import('node:module');
  const { JSDOM } = await import('jsdom');
  const { compileScript } = await import('@vue/compiler-sfc');
  const ts = createRequire(import.meta.url)('typescript');
  const dom = new JSDOM('<!doctype html><html><body></body></html>');
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevEl = globalThis.Element;
  const prevSvg = globalThis.SVGElement;

  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.Element = dom.window.Element;
  globalThis.SVGElement = dom.window.SVGElement;
  try {
    const Vue = await import('vue');
    const primitive = (name) => ({
      name,
      inheritAttrs: false,
      setup(_, { attrs, slots }) {
        return () => Vue.h('div', { ...attrs, 'data-ui': name }, [
          ...(slots.summary ? slots.summary() : []),
          ...(slots.default ? slots.default() : []),
        ]);
      },
    });
    const { descriptor } = parse(fs.readFileSync(path.join(PKG, 'components/chat/ChatQuestion.vue'), 'utf8'), { filename: 'ChatQuestion.vue', sourceMap: false });
    const script = compileScript(descriptor, {
      id: 'q91-prompt-guard', inlineTemplate: true, isProd: true, genDefaultAs: '_sfc_main',
    });
    let code = ts.transpileModule(`${ script.content }\nexport default _sfc_main;`, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    }).outputText;

    code = code.replace(/^import\s+([\s\S]*?)\s+from\s+["']([^"']+)["'];?$/gm, (_, what, from) => `const ${ what.replace(/\s+as\s+/g, ': ') } = __dep(${ JSON.stringify(from) });`)
      .replace('export default _sfc_main;', 'return _sfc_main;');
    const deps = {
      vue:                     Vue,
      '../../ui':              new Proxy({}, { get: (_, name) => primitive(String(name)) }),
      '../../now':             { useNow: () => Vue.ref(0) },
      '../../connect':         { askState: { open: false }, askedByItself: new Set() },
      '../../agent-signin.mjs': { signinCli, signinCopy },
      '../../agent-signin':    { askAgentSignin: async() => {}, signinAsk: { open: false } },
      '../../chat':            { renderMarkdown: (t) => `<p>${ t }</p>` },
      '../../chat-dialog.mjs': { removalExtract, removalNotice },
    };
    // eslint-disable-next-line no-new-func
    const ChatQuestion = new Function('__dep', code)((from) => deps[from]);
    const host = document.createElement('div');

    document.body.appendChild(host);
    const app = Vue.createApp({
      render: () => Vue.h(ChatQuestion, {
        agent:  'Claude',
        dialog: {
          id:      'perm-1',
          kind:    'options',
          type:    'permission',
          header:  'Safety check',
          prompt:  'Do you want to proceed?',
          warning: VARIABLE,
          url:     '',
          detail:  permissionDetail('Bash', { command: 'rm -rf $OUT/*', description: 'Clean build output' }, VARIABLE),
          options: [{ key: '1', label: 'Yes' }, { key: '2', label: 'No', action: 'deny', input: true }],
        },
      }),
    });

    app.mount(host);
    const card = host.querySelector('[data-testid="chat-dialog"]');

    assert.equal(card.getAttribute('aria-label'), 'Claude asks to delete files');
    assert.ok(card.textContent.includes('Allow this delete?'));
    assert.ok(card.textContent.includes('If $OUT is empty, this deletes the wrong files.'));
    assert.equal(card.textContent.includes('Do you want to proceed?'), false, 'terminal prompt must not fall through into UiCode on safety-check card');
    app.unmount();
    host.remove();
  } finally {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
    globalThis.Element = prevEl;
    globalThis.SVGElement = prevSvg;
  }
});

test('what a chat is told at its start says how to write a removal, its braces kept', () => {
  assert.match(renderSessionTemplate(fs.readFileSync(path.join(PKG, 'seed/agent/session-claude.md'), 'utf8')), /by its full path, or guard its variables \(`rm -f "\$\{DIR:\?\}"\/\*`\)/);
});
