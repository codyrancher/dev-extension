// The replay of a recorded claude session through ClaudeStreamAdapter, offline: Builder D's reference-clients spike
// (designs/chat-one-interface/spikes/reference-clients.md, section 4), for P1's adapter. The recording's `out` lines
// are the adapter's stdout. Where the recording shows the host writing (a user turn, an answer to a card, a Stop, an
// end of input), the replay makes the adapter do the same through its own methods, so its writes can be compared with
// the recorded ones. tests/claude-replay-corpus.test.mjs runs it over tests/fixtures/claude/stream.
import { EventEmitter } from 'node:events';
import fs from 'node:fs';

/*
 * Every frame claude can write (Agent SDK 0.3.353 sdk.d.ts) and what P1's adapter does with it. `handled`: shown or
 * acted on. `ignored: why`: not shown, on purpose. `gap: severity: what the person misses`: dropped today, a known gap,
 * listed by the test as one. A frame in no class fails, so a CLI that starts saying something new is caught the day it
 * does.
 */
export const COVERAGE = {
  'assistant':                        'handled',
  'assistant/subagent':               'handled: a subagent\'s own frames make its row (state.subagents), not the main turn',
  'user':                             'handled',
  'user/replay':                      'handled',
  'user/subagent':                    'handled: as assistant/subagent',
  'user/local-command':               'gap: medium: a slash command\'s output (/compact, /cost) is not shown',
  'user/synthetic':                   'handled: a compact\'s summary; ignored: claude\'s other notes to itself (the interrupt marker)',
  'result':                           'handled',
  'stream_event:message_start':       'handled',
  'stream_event:content_block_start': 'handled',
  'stream_event:content_block_delta': 'handled',
  'stream_event:content_block_stop':  'ignored: the assistant message settles the block',
  'stream_event:message_delta':       'ignored: the stop reason comes again on the result',
  'stream_event:message_stop':        'ignored: as message_delta',
  'control_request':                  'handled',
  'control_response':                 'ignored: claude\'s answers to the host\'s requests (the Stop\'s interrupt)',
  'control_cancel_request':           'handled',
  'keep_alive':                       'ignored: transport heartbeat',
  'system/init':                      'handled',
  'system/status':                    'handled: the mode claude changes itself (a plan approved, set_permission_mode)',
  'system/compact_boundary':          'ignored: the summary after it marks the place',
  'command_lifecycle':                'handled: what claude does with a message sent while its turn runs',
  'system/api_retry':                 'gap: medium: retries (overload, 5xx, up to minutes) look like a hung turn',
  'system/hook_started':              'ignored: hooks are the chat-hook doorbell, not chat content',
  'system/hook_progress':             'ignored: as hook_started',
  'system/hook_response':             'ignored: as hook_started',
  'system/thinking_tokens':           'gap: low: redacted thinking shows nothing while it runs',
  'system/task_started':              'handled: a subagent\'s row starts; a background command\'s gets its id',
  'system/task_progress':             'ignored: a subagent\'s own frames say what it is doing',
  'system/task_updated':              'ignored: task_notification says the same end, with its usage',
  'system/task_notification':         'handled: a subagent\'s or a background command\'s end, with its usage',
  'system/background_tasks_changed':  'ignored: task_started and task_notification say it task by task',
  'system/permission_denied':         'gap: low: an auto-denied tool is not said',
  'system/local_command_output':      'gap: medium: as user/local-command',
  'system/notification':              'gap: low: claude\'s own banners are dropped',
  'system/informational':             'gap: low: as notification',
  'system/model_refusal_fallback':    'gap: medium: a refusal retried on another model is not said',
  'system/model_refusal_no_fallback': 'gap: medium: a refusal ends the turn with no reason shown',
  'system/session_state_changed':     'ignored: the adapter keeps its own phase',
  'system/session_writes_lost':       'gap: high: a transcript claude could not save (disk full) is not said',
  'system/commands_changed':          'ignored: the page has no slash-command menu',
  'system/files_persisted':           'ignored: cloud sessions only',
  'system/memory_recall':             'ignored: informational',
  'system/plugin_install':            'ignored: headless plugin installs',
  'system/mirror_error':              'ignored: SessionStore mirrors only',
  'system/elicitation_complete':      'ignored: the end of an MCP server\'s page to open, which is declined (_askForm)',
  'system/control_request_progress':  'ignored: side questions only',
  'system/worker_shutting_down':      'ignored: bridge workers only',
  'tool_progress':                    'gap: low: no elapsed time on a long tool',
  'tool_use_summary':                 'ignored: summaries of tool runs',
  'auth_status':                      'gap: medium: sign-in trouble shows only as a failed turn',
  'rate_limit_event':                 'gap: low: no warning before a usage limit',
  'prompt_suggestion':                'ignored: opt-in, not asked for',
  'conversation_reset':               'gap: medium: /clear leaves the old turns on the page',
  'active_goal':                      'ignored: not used',
};

export function frameKey(f) {
  if (f.type === 'system') {
    return `system/${ f.subtype || '' }`;
  }
  if (f.type === 'stream_event') {
    return `stream_event:${ f.event?.type || '' }`;
  }
  if ((f.type === 'assistant' || f.type === 'user') && f.parent_tool_use_id) {
    return `${ f.type }/subagent`;
  }
  if (f.type === 'user' && JSON.stringify(f.message?.content || '').includes('<local-command-stdout>')) {
    return 'user/local-command';
  }
  if (f.type === 'user' && f.isReplay) {
    return 'user/replay';
  }
  if (f.type === 'user' && (f.isSynthetic || typeof f.message?.content === 'string')) {
    return 'user/synthetic';
  }

  return f.type;
}

/** A host write by kind. A recorded SIGINT is the host's Stop, which the adapter now sends as the interrupt request. */
const hostKey = (f) => {
  if (f.type === 'control_request') {
    return `control_request/${ f.request?.subtype }`;
  }
  if (f.type === 'control_response') {
    return `control_response/${ f.response?.response?.behavior || f.response?.subtype }`;
  }

  return f.type;
};

/** What the page draws from an adapter snapshot: chat-conversation.ts reads these. */
export const view = (s) => ({
  phase:     s.phase,
  error:     s.error || '',
  errorCode: s.errorCode || '',
  mode:      s.mode || '',
  turns:     (s.turns || []).map((t) => ({
    role:      t.role,
    status:    t.status || '',
    text:      t.text || '',
    thought:   t.thought ? `<${ t.thought.length } chars>` : '',
    toolCalls: (t.toolCalls || []).map((c) => ({ title: c.title, status: c.status, output: c.rawOutput ? `<${ String(c.rawOutput).length } chars>` : '' })),
  })),
  requests: (s.activeRequests || []).map((r) => ({ kind: r.kind, title: r.title })),
  queued:   (s.queuedFollowUps || []).length,
  // The subagent rows, once a chat has one: what the list says of each, in claude's own times.
  ...(s.subagents ? {
    subagents: s.subagents.rows.map((r) => ({
      id: r.id, launchId: r.launchId, name: r.name, type: r.type, state: r.state, startedAt: r.startedAt, endedAt: r.endedAt, toolUses: r.toolUses, tokens: r.tokens, result: r.result?.summary || '',
    })),
  } : {}),
});

/** claude's process as the adapter sees it: what it writes kept, its signals kept, its stdout and exit the test's. */
export class FakeTransport extends EventEmitter {
  constructor() {
    super();
    this.pid = 4242;
    this.writes = [];
    this.started = [];
    this.signals = [];
    this.stdout = new EventEmitter();
    this.stderr = new EventEmitter();
    const self = this;

    this.stdin = {
      destroyed: false,
      on() {},
      write(line, cb) {
        for (const l of String(line).split('\n').filter(Boolean)) {
          const f = JSON.parse(l);

          // The start's initialize, answered as claude does (claude-stream-adapter.mjs, _answered). D's recordings came
          // before it and hold none, so it is kept apart from the writes they are compared with.
          if (f.type === 'control_request' && f.request?.subtype === 'initialize') {
            self.started.push(f);
            setImmediate(() => self.stdout.emit('data', `${ JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: f.request_id, response: {} } }) }\n`));
            continue;
          }
          self.writes.push(f);
        }
        cb?.();

        return true;
      },
      end() {
        this.destroyed = true;
      },
    };
  }

  kill(sig) {
    this.signals.push(sig);
  }
}

/**
 * One recording through `Adapter` (ClaudeStreamAdapter). Answers what the page would show (`view`, the one just before
 * the host ended its input, as a close would), the adapter's events and writes, the signals it sent, and the checks
 * that hold whatever a golden says (`problems`), with the frames no class covers.
 */
export async function replay(file, Adapter, opts = {}) {
  const rec = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const start = rec.find((r) => r.k === 'start');
  const outs = rec.filter((x) => x.k === 'out' && x.f).map((x) => x.f);
  const unknown = [...new Set(outs.map(frameKey).filter((key) => !COVERAGE[key]))];
  const gaps = [...new Set(outs.map(frameKey).filter((key) => COVERAGE[key]?.startsWith('gap:')))];
  const transport = new FakeTransport();
  const sessionId = start.argv.includes('--resume') ? start.argv[start.argv.indexOf('--resume') + 1] : '';
  const adapter = new Adapter({
    id: 'replay', transport, sessionId, home: '/nonexistent', stopGraceMs: 60_000, ...opts,
  });
  const events = [];

  adapter.on('error', () => {});
  adapter.on('event', (e) => events.push(e));
  await adapter.startSession({ transport, sessionId, home: '/nonexistent' });
  const pending = [];
  let atEof = null;
  const tick = () => new Promise((r) => setImmediate(r));

  for (const r of rec) {
    if (r.k === 'in' && r.f?.type === 'user' && !r.f.isReplay) {
      const text = (r.f.message?.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');

      pending.push(adapter.sendTurn(text).catch((e) => ({ rejected: e.message })));
    } else if (r.k === 'in' && r.f?.type === 'control_response') {
      const id = r.f.response?.request_id;
      const res = r.f.response?.response || {};
      const req = adapter.state.activeRequests.find((q) => q.requestId === id);

      if (req && res.behavior === 'allow' && res.updatedInput?.answers) {
        pending.push(adapter.respondToUserInput(id, res.updatedInput.answers).catch(() => {}));
      } else if (req) {
        pending.push(adapter.respondToRequest(id, res.behavior === 'allow' ? 'allow' : 'deny').catch(() => {}));
      }
    } else if ((r.k === 'in' && r.f?.request?.subtype === 'interrupt') || (r.k === 'sig' && r.sig === 'SIGINT')) {
      // The host's Stop, either way it was recorded: the adapter's own.
      pending.push(adapter.interruptTurn());
    } else if (r.k === 'eof') {
      atEof = view(adapter.snapshot());
      pending.push(adapter.close('replay').catch(() => {}));
    } else if (r.k === 'out' && r.f) {
      transport.stdout.emit('data', `${ JSON.stringify(r.f) }\n`);
    } else if (r.k === 'exit') {
      transport.emit('exit', r.code, r.signal);
    }
    await tick();
  }
  await Promise.race([Promise.allSettled(pending), new Promise((r) => setTimeout(r, 200))]);

  const got = atEof || view(adapter.snapshot());
  const problems = [];
  const stopped = rec.some((x) => (x.k === 'in' && x.f?.request?.subtype === 'interrupt') || (x.k === 'sig' && x.sig === 'SIGINT'));

  // The chat shows only main-thread text: a subagent's words are not the answer.
  for (const f of outs.filter((x) => x.type === 'assistant' && x.parent_tool_use_id)) {
    for (const b of (f.message?.content || []).filter((x) => x.type === 'text' && x.text)) {
      if (got.turns.some((t) => t.role === 'assistant' && t.text.includes(b.text.slice(0, 40)))) {
        problems.push(`gap: subagent text shown as the main answer: "${ b.text.slice(0, 60) }"`);
      }
    }
  }
  // A turn that is over (ended, stopped, or its CLI gone) leaves no tool running and no empty turn "working".
  if (got.phase !== 'working') {
    const empty = got.turns.filter((t) => t.role === 'assistant' && t.status === 'working' && !t.text && !t.toolCalls.length);

    if (empty.length) {
      problems.push(`${ empty.length } empty assistant turn(s) left "working"`);
    }
    for (const t of got.turns) {
      for (const c of t.toolCalls.filter((x) => x.status === 'in_progress' || x.status === 'pending')) {
        problems.push(`tool call "${ c.title }" left ${ c.status } after the turn ended`);
      }
    }
  }
  // An error result is said by its code, and never in claude's diagnostics (`errors[]`).
  for (const f of outs.filter((x) => x.type === 'result' && x.is_error && !/^aborted/.test(x.terminal_reason || ''))) {
    if (!got.errorCode || got.errorCode === 'failed') {
      problems.push(`error result ${ f.subtype } has no code of its own ("${ got.errorCode }")`);
    }
    for (const said of f.errors || []) {
      if (JSON.stringify(got).includes(said.slice(0, 30))) {
        problems.push(`claude's diagnostic "${ said.slice(0, 60) }" reached the page`);
      }
    }
  }
  // A Stop claude accepted ends its turn as stopped: no turn in error, no error said, its tools stopped and not failed.
  if (stopped) {
    if (got.turns.some((t) => t.status === 'error')) {
      problems.push('a turn stopped by a Stop is shown as an error');
    }
    if (events.some((e) => e.type === 'error' && !e.failure)) {
      problems.push('a Stop raised an error');
    }
    if (got.turns.some((t) => t.status === 'cancelled' && t.toolCalls.some((c) => c.status === 'error'))) {
      problems.push('a stopped turn\'s tool is shown as failed');
    }
  }
  // The adapter's writes match the host's recorded writes, frame kind by frame kind (a recorded SIGINT is a Stop).
  const recordedIn = rec.filter((x) => (x.k === 'in' && x.f && !x.f.raw) || (x.k === 'sig' && x.sig === 'SIGINT'))
    .map((x) => (x.k === 'sig' ? 'control_request/interrupt' : hostKey(x.f)));
  const wrote = transport.writes.map(hostKey);

  if (JSON.stringify(recordedIn) !== JSON.stringify(wrote)) {
    problems.push(`adapter wrote [${ wrote.join(', ') }], the recording has [${ recordedIn.join(', ') }]`);
  }
  adapter.removeAllListeners();

  return {
    view: got, problems, unknown, gaps, events, writes: transport.writes, signals: transport.signals,
  };
}
