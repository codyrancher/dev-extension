// The drawer's Live tab (docs/live-dev/plan.md §11 and "Phase 4"): what it asks the experiment's agent, how it reads
// the build's log and the branch's changes, and what it draws of them, as plain rules the tests run without a page.
// What the tab says about the slot and what it offers to do with it (start, switch, open a live tab, reload, stop) are
// the Dev menu's own rules (live-menu.mjs), drawn by the same LiveMenu.vue; components/LivePanel.vue wires these, and
// live-tab.ts is the roads they go by.
//
// Pure: it imports only rules that are import-free themselves.
import { pickConversation, isDiscussion } from './conversation-pick.mjs';

/**
 * The Live tab's name in the drawer's strip. Not a conversation id, so no conversation's tab can take it; and not
 * a bare word either, since the strip puts the name on its elements as their id and a page answers `window[id]`
 * with the element of that id.
 */
export const LIVE_TAB = 'dev-live';

/** What a conversation Ask starts is called, and how the next Ask finds it again (dev-api's `find`). */
export const LIVE_ASK_TITLE = 'Live dev';

/** Where an Ask was made, for a new conversation's id (conversation-id.mjs): `p-<ws>_live-<n>`. */
export const LIVE_ASK_FROM = 'live';

/** The longest question Ask sends, well inside dev-api's own bound for a message. */
export const LIVE_ASK_MAX = 8000;

/** How much of the build's log the tab reads and draws: the newest lines, enough for several compiles. */
export const LIVE_LOG_LINES = 400;

/** The most of the branch's diff the workspace sends back, so a branch that rewrote a generated file stays drawable. */
export const LIVE_DIFF_MAX = 1_500_000;

/** The end of the release Job's log the Ship view draws: its outcome and the failing tests' report fit. */
export const LIVE_RELEASE_LOG_LINES = 60;

/** The tab's views, in the order the switch draws them. */
export const LIVE_VIEWS = [
  { id: 'conversation', label: 'Conversation' },
  { id: 'log', label: 'Build log' },
  { id: 'changes', label: 'Changes' },
  { id: 'ship', label: 'Ship' },
];

/**
 * The paths a live tab never runs, in a checkout of this repository: the services and the seeds, and the generated
 * files that carry them into the page (the page installs those, and a live build installs nothing). A change there
 * reaches the cluster only when the owner ships it (plan §7.4).
 */
const LIVE_SHIP_ONLY = /^pkg\/dev-extension\/(dev-api|ext-api|ui-aggregator-api|seed|agent-seed)\/|^pkg\/dev-extension\/render-core\.mjs$|\.generated\.ts$/;

const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g; // eslint-disable-line no-control-regex
/** A compile's outcome as LiveDonePlugin prints it into the log (live-tool.mjs's `finish`). */
const OUTCOME = /^\[extension-live\] #(\d+) (ok|failed)\b/;
/** A line that reads as an error, for a log with no outcome line yet (vue-cli stopped before webpack said anything). */
const ERRORISH = /\b(ERROR|Error:|SyntaxError|TypeError|ReferenceError|Module not found|Failed to compile|TS\d{4}:)/;

/** The address the person is on, as the dashboard's router names it: no `/dashboard` in front, no channel parameter. */
export function liveRouteOf(where) {
  let text = String(where || '/');

  try {
    const url = new URL(text, 'https://route.invalid');

    url.searchParams.delete('dev-channel');
    text = `${ url.pathname }${ url.search }${ url.hash }`;
  } catch (e) {
    // Not an address: drawn as it came.
  }

  return text.replace(/^\/dashboard(?=\/|$)/, '') || '/';
}

/**
 * The context line Ask sends with a question, and the tab draws beside the box: where the person is, which build
 * this tab runs, and what the slot serves when that is another build. `tab` is live-menu.mjs's liveTabOf, `release`
 * the version this bundle was built as, `record` dev-api's `/live`.
 */
export function liveAskContext({
  route = '/', tab = null, release = '', record = null,
} = {}) {
  const live = tab?.active === 'live';
  const running = Number(tab?.build) || 0;
  const serving = Number(record?.build?.serving) || 0;
  const here = live ? `this tab live${ running ? ` #${ running }` : '' }` : `this tab stable${ release ? ` ${ release }` : '' }`;
  const served = serving && !(live && serving === running) ? ` · the slot serves #${ serving }` : '';

  return `route ${ liveRouteOf(route) } · ${ here }${ served }`;
}

/**
 * What Ask asks dev-api for (POST /workspaces, workspace-setup.mjs's message): the question said to the experiment's
 * conversation in the slot's workspace. `find: 'any'` is the one titled LIVE_ASK_TITLE, else the workspace's own
 * newest, else a new one by that title; `open: 'send'` types it into a running pane, and a stopped one is started with
 * it. The context line goes as the message's `context`, which the agent is given with the question and the chat does
 * not draw (the tab draws it beside the box instead). Null when there is nothing to send, or nowhere to send it.
 */
export function liveAskRequest({ workspace = '', question = '', context = '' } = {}) {
  const prompt = String(question || '').trim();
  const name = String(workspace || '').trim();

  if (!prompt || !name) {
    return null;
  }

  return {
    name,
    create:  false,
    message: {
      title:   LIVE_ASK_TITLE,
      prompt:  prompt.slice(0, LIVE_ASK_MAX),
      context: context ? `Asked from the Live tab of the Dev extension's drawer, which sends this line with the question: ${ context }.` : '',
      from:    LIVE_ASK_FROM,
      find:    'any',
      open:    'send',
    },
  };
}

/**
 * What Ship asks dev-api for (live dev, Phase 5b): the `ship` message template, which dev-api writes (the release
 * checklist: rebase, generators, tests, the version bump, the push to main, then POST /live/shipped), said to the
 * experiment's conversation the way Ask says a question, through POST /workspaces. Null with no workspace.
 */
export function liveShipRequest({ workspace = '' } = {}) {
  const name = String(workspace || '').trim();

  if (!name) {
    return null;
  }

  return {
    name,
    create:  false,
    message: {
      title: LIVE_ASK_TITLE, template: 'ship', from: LIVE_ASK_FROM, find: 'any', open: 'send',
    },
  };
}

/** How each of the Job's steps is named where the Ship view lists them. */
const LIVE_RELEASE_STEPS = {
  fetch: 'fetch the commit', build: 'install, test, build', site: 'lay out the charts site', push: 'push charts',
};

/** How each of the runner's checks after the install is named where the Ship view lists them (Phase 5c). */
const LIVE_RELEASE_CHECKS = {
  labels: 'source labels', 'dev-api': 'dev-api says it', aggregator: 'the aggregator says it', seed: 'agents-api\'s seed',
};

/**
 * The release's progress as the Ship view draws it, from /live's `release` (dev-api's release runner): `{ state,
 * tone, title, detail, steps, log, busy, checks, install, pin }`. `busy` while a release is on its way (queued,
 * waiting, building, published, and since Phase 5c installing, checking or rolling back: one release in the cluster
 * at a time), when Ship is not offered again; `tone` the dot's colour, as the tab's other dots.
 */
export function liveReleaseView(release) {
  const r = release && typeof release === 'object' ? release : {};
  const state = String(r.state || 'idle');
  const short = (sha) => String(sha || '').slice(0, 12);
  const version = String(r.version || '');
  const pending = r.pending || null;
  let title = 'Nothing shipped yet';
  let tone = 'off';

  if (state === 'queued') {
    title = `Shipped ${ short(pending?.sha) }: reading its version`;
    tone = 'busy';
  } else if (state === 'waiting') {
    title = `${ pending?.version || 'A release' } from ${ short(pending?.sha) } waits`;
    tone = 'busy';
  } else if (state === 'building') {
    title = `Building ${ version }${ r.step ? ` · ${ LIVE_RELEASE_STEPS[r.step] || r.step }` : '' }`;
    tone = 'busy';
  } else if (state === 'published') {
    title = `${ version } published`;
    tone = 'busy';
  } else if (state === 'ready') {
    title = `${ version } ready: an admin page installs it`;
    tone = 'busy';
  } else if (state === 'installing') {
    title = `Installing ${ version }`;
    tone = 'busy';
  } else if (state === 'verifying') {
    title = `${ version } installed · checking`;
    tone = 'busy';
  } else if (state === 'verified') {
    title = `${ version } is in: every check passed`;
    tone = 'ok';
  } else if (state === 'rolling-back') {
    title = `${ version } failed its checks: rolling back to ${ r.rollback?.to || 'the last good release' }`;
    tone = 'failed';
  } else if (state === 'rolled-back') {
    title = `Rolled back to ${ r.rollback?.to || 'the last good release' }`;
    tone = 'failed';
  } else if (state === 'unverified') {
    title = `${ version } failed its checks: nothing to roll back to`;
    tone = 'failed';
  } else if (state === 'install-failed') {
    title = `${ version } was not installed`;
    tone = 'failed';
  } else if (state === 'rollback-failed') {
    title = `The rollback to ${ r.rollback?.to || 'the last good release' } failed`;
    tone = 'failed';
  } else if (state === 'superseded') {
    title = `${ version } was overtaken by a later release`;
    tone = 'off';
  } else if (state === 'failed') {
    title = `${ version } failed: nothing was published`;
    tone = 'failed';
  } else if (state === 'skipped' || state === 'dropped') {
    title = `Nothing published${ version ? ` for ${ version }` : '' }`;
    tone = 'off';
  }
  const detail = ['queued', 'waiting'].includes(state) ? String(pending?.why || '') : String(r.why || '');
  const lines = String(r.log || '').split('\n');
  const install = r.install && typeof r.install === 'object' ? r.install : null;

  return {
    state,
    tone,
    title,
    detail,
    sha:   short(['queued', 'waiting'].includes(state) ? pending?.sha : r.sha),
    job:   String(r.job || ''),
    where: r.namespace ? `${ r.job } in ${ r.namespace }` : '',
    steps: (Array.isArray(r.steps) ? r.steps : []).map((step) => ({ name: step.name, state: step.state, label: LIVE_RELEASE_STEPS[step.name] || step.name })),
    log:   ['building', 'failed', 'published', 'ready'].includes(state) ? lines.slice(-LIVE_RELEASE_LOG_LINES).join('\n') : '',
    busy:  ['queued', 'waiting', 'building', 'published', 'ready', 'installing', 'verifying', 'rolling-back'].includes(state),
    // Phase 5c: who installs it and how far it got, the checks after the install, and the pin as the runner last read it.
    install: install ? `${ install.purpose === 'rollback' ? 'Upgrade back to' : 'Install of' } ${ install.version }: ${ install.state }${ install.by ? ` by ${ install.by }` : '' }${ install.loadedAt ? `; first loaded ${ install.loadedAt }` : '' }` : '',
    checks:  (Array.isArray(r.checks) ? r.checks : []).map((c) => ({
      name: String(c.name), ok: !!c.ok, label: LIVE_RELEASE_CHECKS[c.name] || String(c.name), said: String(c.said || ''),
    })),
    pin: r.pin?.pin ? `Pinned to ${ r.pin.pin }${ r.pin.reason ? `: ${ r.pin.reason }` : '' }` : '',
  };
}

/**
 * The conversation an Ask would reach, as the tab can tell before asking: the one titled LIVE_ASK_TITLE, else the
 * workspace's own newest (conversation-pick.mjs, as dev-api picks for `find: 'any'`). `list` is the workspace's
 * conversations, oldest first. Null when it has none: the first Ask makes one.
 */
export function liveConversationOf(list) {
  const own = (Array.isArray(list) ? list : []).filter((c) => c && c.id && !isDiscussion(c.title));

  return own.find((c) => c.title === LIVE_ASK_TITLE) || pickConversation(own) || null;
}

/**
 * What moves the tab's reads: the slot's binding and its newest compile. A save is a new build number, a compile's
 * end a new state, and a held build a new `serving`; anything else /live says leaves the log and the diff as they were.
 */
export function liveStamp(record) {
  const bound = record?.bound;

  if (!bound || bound.removing || !bound.workspace) {
    return '';
  }
  const build = record.build || {};

  return `${ bound.workspace }|${ Number(build.build) || 0 }|${ build.state || record.state || '' }|${ Number(build.serving) || 0 }`;
}

/**
 * The same for the branch's changes, which move with a save and not with a compile's end: the binding and the
 * newest build's number, so one save is one read of the diff and not one when it starts building and one when done.
 */
export function liveSaveStamp(record) {
  const bound = record?.bound;

  if (!bound || bound.removing || !bound.workspace) {
    return '';
  }

  return `${ bound.workspace }|${ Number(record.build?.build) || 0 }`;
}

/**
 * The build's log, ready to draw: the newest LIVE_LOG_LINES lines without colour codes, each `{ n, text, error,
 * first }`. The first error is the newest compile's: LiveDonePlugin prints `[extension-live] #n failed ...` and then
 * each error on a line, so when the newest outcome in the log is a failure, the line after it is the first error and
 * the lines up to the next tool line are errors. An older failure fixed since is history, and nothing in it is marked.
 * With no outcome in the log yet, the first line that reads as an error is marked.
 */
export function liveLogView(log) {
  const all = String(log || '').replace(ANSI, '').replace(/\r/g, '').split('\n');

  while (all.length && !all[all.length - 1].trim()) {
    all.pop();
  }
  const cut = Math.max(0, all.length - LIVE_LOG_LINES);
  const lines = all.slice(cut).map((text, i) => ({
    n: cut + i + 1, text, error: false, first: false,
  }));
  let outcome = -1;

  for (let i = lines.length - 1; i >= 0 && outcome < 0; i--) {
    if (OUTCOME.test(lines[i].text)) {
      outcome = i;
    }
  }
  let first = -1;

  if (outcome >= 0 && OUTCOME.exec(lines[outcome].text)[2] === 'failed') {
    lines[outcome].error = true;
    for (let i = outcome + 1; i < lines.length && !lines[i].text.startsWith('[extension-live]'); i++) {
      lines[i].error = true;
      first = first < 0 ? i : first;
    }
    first = first < 0 ? outcome : first;
  } else if (outcome < 0) {
    first = lines.findIndex((line) => ERRORISH.test(line.text));
    if (first >= 0) {
      lines[first].error = true;
    }
  }
  if (first >= 0) {
    lines[first].first = true;
  }

  return { lines, first, cut };
}

/**
 * The newest compile's first error as /live says it, in a line, for the top of the Build log view: '' when the
 * newest compile did not fail.
 */
export function liveFirstError(record) {
  const build = record?.build;
  const first = build?.state === 'failed' && Array.isArray(build.errors) ? build.errors[0] : null;

  if (!first) {
    return '';
  }

  return `#${ Number(build.build) || 0 } failed: ${ first.file ? `${ first.file }: ` : '' }${ String(first.message || '').split('\n')[0] }`;
}

/**
 * The script that reads the branch's changes in the workspace's pod (workspace-tools.ts readInWorkspace, the road the
 * Review tab reads its diff by): everything on the branch since it left `origin/main`, committed or not, and the files
 * git does not know yet. Generated files are named and not drawn: one is most of a megabyte of text that says nothing
 * a reader wants, and the source it is generated from is in the diff. The diff is cut at LIVE_DIFF_MAX.
 */
export function liveDiffScript() {
  return [
    'cd "$WS/dashboard" 2>/dev/null || { echo "@@NOREPO"; exit 0; }',
    'base=$(git merge-base origin/main HEAD 2>/dev/null)',
    '[ -n "$base" ] || { echo "@@NOBASE"; exit 0; }',
    'echo "@@BRANCH $(git rev-parse --abbrev-ref HEAD 2>/dev/null)"',
    'echo "@@BASE $base"',
    'echo "@@AHEAD $(git rev-list --count "$base"..HEAD 2>/dev/null)"',
    'echo "@@BEHIND $(git rev-list --count HEAD..origin/main 2>/dev/null)"',
    'echo "@@GENERATED"',
    'git -c core.quotepath=off diff --name-only "$base" -- \'*.generated.ts\' 2>/dev/null',
    'echo "@@DIFF"',
    '{',
    '  git -c core.quotepath=off diff --no-color --no-ext-diff "$base" -- . \':(exclude)*.generated.ts\' 2>/dev/null',
    '  git ls-files -z --others --exclude-standard 2>/dev/null | head -z -n 40 | while IFS= read -r -d \'\' f; do',
    '    git -c core.quotepath=off diff --no-color --no-index /dev/null "$f" 2>/dev/null',
    '  done',
    // One byte past the bound, so the reader can tell a diff that was cut from one that only reached it.
    `} | head -c ${ LIVE_DIFF_MAX + 1 }`,
    'echo',
    'echo "@@END"',
  ].join('\n');
}

/**
 * What liveDiffScript printed: `{ missing, branch, base, ahead, behind, generated, truncated, diff }`. `missing` says
 * why there is nothing to draw (no checkout, no origin/main to measure from); `diff` is git's unified diff, which
 * workspace-diff.mjs splits into files.
 */
export function liveDiffOf(out) {
  const text = String(out || '');
  const answer = {
    missing: '', branch: '', base: '', ahead: 0, behind: 0, generated: [], truncated: false, diff: '',
  };

  if (text.includes('@@NOREPO')) {
    answer.missing = 'There is no checkout in the workspace yet: it is cloned when the workspace starts.';

    return answer;
  }
  if (text.includes('@@NOBASE')) {
    answer.missing = 'The checkout has no origin/main to measure the branch from.';

    return answer;
  }
  if (!text.includes('@@DIFF')) {
    answer.missing = 'The workspace did not answer the read.';

    return answer;
  }
  const field = (name) => (new RegExp(`^@@${ name } (.*)$`, 'm').exec(text)?.[1] || '').trim();

  answer.branch = field('BRANCH');
  answer.base = field('BASE');
  answer.ahead = Number(field('AHEAD')) || 0;
  answer.behind = Number(field('BEHIND')) || 0;
  const generatedAt = text.indexOf('@@GENERATED');
  const diffAt = text.indexOf('@@DIFF');
  const endAt = text.lastIndexOf('@@END');

  answer.generated = text.slice(generatedAt + '@@GENERATED'.length, diffAt).split('\n').map((line) => line.trim()).filter(Boolean);
  let diff = text.slice(diffAt + '@@DIFF'.length + 1, endAt > diffAt ? endAt : undefined).replace(/\n$/, '');

  // Measured in bytes, as head cut it. A cut diff ends part way through a file, so that file is dropped whole rather
  // than drawn with a hunk that stops in the middle.
  if (new TextEncoder().encode(diff).length > LIVE_DIFF_MAX) {
    answer.truncated = true;
    diff = diff.slice(0, Math.max(0, diff.lastIndexOf('\ndiff --git ')));
  }
  answer.diff = diff;

  return answer;
}

/** Which of the changed paths a live tab never runs: they change only when the owner ships. */
export function liveShipOnly(paths) {
  return (Array.isArray(paths) ? paths : []).filter((p) => LIVE_SHIP_ONLY.test(String(p || '')));
}
