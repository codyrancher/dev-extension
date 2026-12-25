/**
 * Workspaces, asked for: the pure half of dev-api's one workspace service.
 *
 * Before this, a workspace was made in three places that had each drifted from the other two: the
 * dashboard (an Installation saved through Rancher's store, the Bundle rendered by the Apps Plus
 * model on save, the pod prepared by execs from the page), an automation (all of it in dev-api, in
 * a function of its own) and `POST /workspaces` (the Installation and nothing else). A conversation's
 * first message was the page's to deliver, so a workspace whose page was closed, reloaded or
 * navigated away from part-way came up with the conversation registered and nothing ever said to
 * it - which is what the person kept finding.
 *
 * Now there is one path. `POST /workspaces` takes the workspace and, if there is one, the first
 * message; it makes the Installation and registers the conversation with the message queued before
 * it answers, and from then on a record of the request - a *setup* - is carried through by dev-api
 * alone: the Bundle rendered, the namespace given what the product adds, the pod woken and waited
 * for, the pod prepared, the conversation's pane started, and the message seen taken. Each step is
 * safe to run again, so a setup interrupted by a restart, or one that failed and is retried, starts
 * again from the step it was on. The record is on the shared disk and pushed to every page as it
 * moves, so what happened to a request - where it got to and why it stopped - is never a guess.
 *
 * This file is the part that needs no cluster: the request and its checks, the record and how it
 * moves, the retry schedule, and what the pod's answers mean. The runtime is in server.mjs.
 */

import {
  identityAsked, identityIs, identityLeasedName, identitySameRepo, identityHash,
} from '../workspace-identity.mjs';
import { privateWorkspaceAsked } from './private-workspaces.mjs';
import { machinesAgentAsked, machinesChatAsked } from './machines.mjs';

/** The steps of a setup, in order. A record is on the first one it has not finished. */
export const SETUP_STEPS = ['bundle', 'namespace', 'pod', 'prepare', 'conversation', 'delivered'];

/** What each step is doing, said the way a page shows it. */
export const STEP_NOTES = {
  bundle:       'rendering the workspace',
  namespace:    'waiting for its namespace',
  pod:          'waiting for its pod to clone and install',
  prepare:      'preparing it: skills, gh, tokens, checkout',
  conversation: 'starting the conversation',
  delivered:    'waiting for the agent to take the first message',
};

/** How long after each failed attempt the next one is made. The last repeats. */
export const SETUP_RETRY_MS = [15_000, 30_000, 60_000, 120_000, 300_000, 600_000];

/** Attempts at one step before the setup stops and waits for a person to press Retry. */
export const MAX_ATTEMPTS = 8;

/** How long a finished setup is kept for a page to read, before it is forgotten. */
export const KEEP_DONE_MS = 24 * 60 * 60_000;

/** How long a failed one is kept: long enough for somebody to come back and see why. */
export const KEEP_FAILED_MS = 7 * 24 * 60 * 60_000;

/** How long the pane is given to take the queued message before it is typed in instead. */
export const DELIVERY_WAIT_MS = 120_000;

/** The longest first message accepted: a prompt, not a document. */
export const PROMPT_MAX = 64 * 1024;

/**
 * How long the setup tries to give a message it keeps (addPending), from when it was kept or Retry was pressed: past a
 * held restart's ten minutes and a rollout's window. Then the setup fails and keeps it, since only failing offers Retry.
 */
export const SETUP_PENDING_MS = 15 * 60_000;

/*
 * `said`, a sentence for the person (surprise 5 of 10011): the setup stage quotes it, and never `error`, which is what
 * the step threw, for logs and agents. Filtering `error` for raw words was always one shape short ("agents-api: it
 * does not serve that path yet (404)" was drawn), so a sentence is written as one where it is made (an error's own
 * `said`, saidError in server.mjs) and reaches the record only through setupSaid. Nothing is said on a hold, which the
 * page says from `held`, nor while a kept message is being given (its `until`), which the page says as sending.
 */

/** What a sentence for a person never has: a service's error, a status code, an errno, JSON, a path, a UUID, a UTC time. */
export const SETUP_SAID_RAW = [
  /^[\w.-]+: .*\(\d{3}\)\.?$/,
  /\(\d{3}\)/,
  /\b[\w-]+-api\b/,
  /\bE[A-Z]{4,}\b/,
  /[{}]|"\w+"\s*:/,
  /https?:\/\/|(?:^|\s)\/[\w.-]+\//,
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-/i,
  /\bUTC\b|\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/,
];

/**
 * The failures that are agents-api not able to take it yet, and soon able to (finding 6 of 10012): its restart held for
 * running replies, a route it does not serve yet, or a replacement still binding its port. Not counted as attempts,
 * since MAX_ATTEMPTS of them is a rollout of about 25 minutes; waited for from the first, for SETUP_PENDING_MS, and
 * woken when agents-api may be asked again (setupWoken).
 */
export const SETUP_AGENTS_WAITS = new Set(['held', 'lacking', 'refused']);

/** The setup's own sentences for the person; the steps' (B4's) are made in server.mjs. */
export const SETUP_SAID = {
  // A message kept for agents-api while nothing holds it (a hold is said from `held`), until it is being given.
  kept:    'Workbench is updating, so the first message waits and is sent by itself.',
  // One not given by its limit (SETUP_PENDING_MS): the setup has failed, and keeps it.
  overdue: (title) => `The first message${ title ? ` for ${ title }` : '' } was not sent, and it goes once you try again.`,
};

/** `text` if it is one sentence for a person, ending in a period, else '': the one way `said` is written. */
export function setupSaid(text) {
  const said = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '';

  if (!said || said.length > 300 || !said.endsWith('.') || /\.\s+[A-Z]/.test(said) || SETUP_SAID_RAW.some((raw) => raw.test(said))) {
    return '';
  }

  return said;
}

/** Nothing of a step's to say any more; a kept message that is waiting for its turn, unheld, still is. */
function setupSaidCleared(record) {
  record.said = record.pending?.length && !record.held && !record.pending.some((p) => p.until) ? setupSaid(SETUP_SAID.kept) : '';
}

/** The workspace names Kubernetes and the rest of the product accept. */
export const WORKSPACE_NAME = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;
const SETUP_REPO = /^[\w.-]+\/[\w.-]+$/;

/** How an existing conversation is chosen for the message. */
const SETUP_FINDS = ['title', 'any', 'none'];
/** What is done when the chosen conversation's pane is running. */
const SETUP_OPENS = ['send', 'leave', 'new'];
const SETUP_CLIS = ['', 'agy'];
/**
 * The first messages dev-api writes itself, from the prompts the person can edit: what the review,
 * review-the-new-commits and address-the-feedback buttons say, and My Work's "Start fix" and "Start
 * doc". A script names one rather than carrying a copy of the words, which would go stale the first
 * time the prompt is edited. And live dev's Ship (Phase 5b): the release checklist, for an
 * experiment's conversation (dev-api/release-runner.mjs).
 */
export const MESSAGE_TEMPLATES = ['review', 'review-again', 'address-feedback', 'fix', 'doc', 'ship'];

function setupBad(message) {
  const error = new Error(message);

  error.status = 400;

  return error;
}

function setupText(value, max) {
  return String(value ?? '').replace(/\r\n/g, '\n').slice(0, max);
}

function setupNumber(value) {
  const n = Number(value);

  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * A request to `POST /workspaces`, checked and put in one shape, or a 400 saying what is wrong.
 *
 *   name        the workspace (required). A leased App's prefix is added when it is not there and
 *               no workspace has the plain name - see resolveName.
 *   repo        owner/name the checkout is of; the App's own default when absent.
 *   title       what the workspace is about, shown beside its name.
 *   app         the Apps Plus App; the leased one when absent.
 *   rancherUrl  the Rancher its tools point at; the person's last choice when absent.
 *   role        which nav group it belongs to (`dev.rancher.io/role`).
 *   context     { issue, pr, bug } the work is for: the skills are laid out for it and the
 *               workspace's labels say it (step 17). What the name asks for when absent.
 *   create      false to refuse rather than make a workspace that is not there.
 *   message     the first message, below, or nothing for a workspace with no conversation started.
 *
 * The message:
 *   prompt        what is said. '' registers a conversation and says nothing to it.
 *   title         the conversation's name, and how an existing one is found (`find: 'title'`).
 *   conversation  an existing conversation to say it to, by id; overrides `find`.
 *   from          where it was started (conversation-id.mjs's origin), which goes into a new id.
 *   context       context the agent is given and the chat does not show (the hook's).
 *   cli           '' for claude, 'agy' for Antigravity.
 *   model, effort, mode   what a new conversation's CLI starts with (launch-options.mjs); each one
 *                 not named is Settings' default for that CLI, and '' is the CLI's own.
 *   find          'title' (default): the conversation of this title, else a new one. 'any': that,
 *                 else the newest the workspace has, else a new one. 'none': always a new one.
 *   open          when the found conversation's pane is running: 'send' (default) types the message
 *                 into it, 'leave' leaves it alone and says nothing, 'new' starts one beside it.
 *   template      instead of `prompt`: one of MESSAGE_TEMPLATES, which dev-api writes for `pr` -
 *                 or, for `fix`, for `issue`, and for `doc`, for `issue` of the repository whose
 *                 docs the workspace's repository holds (docs-work.mjs).
 *   pr            the pull request a template is about; the workspace's own, from its name, if not.
 *   issue         the issue a `fix` or a `doc` is about; a `fix`'s is the workspace's own if not.
 *   newTitle      what a conversation made new is called, when that differs from the one looked for
 *                 (`Review #9: new commits` beside an open `Review #9`).
 *   once          a key the message is sent once for: a second request with it says where the first
 *                 went and does nothing - the same commits asked for twice start one pass.
 */
export function setupRequest(body) {
  const b = body && typeof body === 'object' ? body : {};
  const name = String(b.name || '').trim();

  if (!name) {
    throw setupBad('Name the workspace: {"name": "lte-issue-123", ...}.');
  }
  if (name.length > 40 || !WORKSPACE_NAME.test(name)) {
    throw setupBad(`"${ name.slice(0, 60) }" is not a workspace name: lowercase letters, digits and dashes, 40 at most, starting and ending with a letter or digit.`);
  }
  // A workspace's namespace is `dev-<name>`, and each person's own is `dev-u-<id>` (multi-user phase 3, decision 10):
  // a workspace `u-<id>` would be put in theirs.
  if (name.startsWith('u-')) {
    throw setupBad(`"${ name }" starts with "u-", which is kept for people's own namespaces. Choose another name.`);
  }
  const repo = String(b.repo || '').trim();

  if (repo && !SETUP_REPO.test(repo)) {
    throw setupBad(`"${ repo.slice(0, 80) }" is not a repository. Name one as owner/name.`);
  }
  const rancherUrl = String(b.rancherUrl || '').trim().replace(/\/+$/, '');

  if (rancherUrl && !/^https?:\/\/[^\s'"]+$/.test(rancherUrl)) {
    throw setupBad(`"${ rancherUrl.slice(0, 80) }" is not a Rancher URL.`);
  }
  const app = String(b.app || b.template || '').trim();

  if (app && !WORKSPACE_NAME.test(app)) {
    throw setupBad(`"${ app.slice(0, 60) }" is not an App name.`);
  }
  const role = String(b.role || '').trim();

  if (role && !/^[a-z][a-z0-9-]{0,30}$/.test(role)) {
    throw setupBad(`"${ role.slice(0, 40) }" is not a role.`);
  }
  // The branch a new workspace is checked out on, and the repository it is in (2026-12-01): the person's own pull
  // request worked on where it lives, so a push updates it. Strict, since the checkout script names it.
  const branch = String(b.branch || '').trim();
  const branchRepo = String(b.branchRepo || '').trim();

  if (branch && (!/^[A-Za-z0-9._/-]{1,200}$/.test(branch) || /^[-./]|\.\.|\/\/|[./]$|\.lock$/.test(branch))) {
    throw setupBad(`"${ branch.slice(0, 60) }" is not a branch name.`);
  }
  if (branchRepo && !SETUP_REPO.test(branchRepo)) {
    throw setupBad(`"${ branchRepo.slice(0, 80) }" is not a repository. Name one as owner/name.`);
  }
  if (b.cluster && b.cluster !== 'local') {
    throw setupBad('Workspaces are made on the local cluster; every one runs there now.');
  }
  const bug = b.context && typeof b.context === 'object' ? String(b.context.bug || '').trim().toUpperCase() : '';

  if (bug && !/^[A-Z][A-Z0-9]*-\d+$/.test(bug)) {
    throw setupBad(`"${ bug.slice(0, 40) }" is not a Jira key.`);
  }
  // Step 17: a bug's key may ride here too, beside the numbers; it is what the workspace's labels say it is for.
  const context = b.context && typeof b.context === 'object'
    ? { issue: setupNumber(b.context.issue), pr: setupNumber(b.context.pr), ...(bug ? { bug } : {}) }
    : null;

  return {
    name,
    repo,
    title:   setupText(b.title, 120).replace(/\s+/g, ' ').trim(),
    app,
    rancherUrl,
    role,
    context,
    ...(branch ? { branch, branchRepo } : {}),
    create:  b.create !== false,
    message: b.message == null ? null : messageRequest(b.message),
  };
}

/** The `message` part of a request. See setupRequest. */
export function messageRequest(m) {
  if (typeof m !== 'object') {
    throw setupBad('"message" is an object: {"prompt": "...", "title": "..."}.');
  }
  const prompt = setupText(m.prompt, PROMPT_MAX + 1);

  if (prompt.length > PROMPT_MAX) {
    throw setupBad(`The message is longer than ${ PROMPT_MAX } characters.`);
  }
  const find = m.find == null ? 'title' : String(m.find);
  const open = m.open == null ? 'send' : String(m.open);
  const cli = m.cli == null ? '' : String(m.cli);

  if (!SETUP_FINDS.includes(find)) {
    throw setupBad(`"find" is one of ${ SETUP_FINDS.join(', ') }.`);
  }
  if (!SETUP_OPENS.includes(open)) {
    throw setupBad(`"open" is one of ${ SETUP_OPENS.join(', ') }.`);
  }
  if (!SETUP_CLIS.includes(cli)) {
    throw setupBad('"cli" is "" (claude) or "agy".');
  }
  const conversation = String(m.conversation || '').trim();

  if (conversation && !/^[a-z0-9_-]{1,120}$/.test(conversation)) {
    throw setupBad(`"${ conversation.slice(0, 60) }" is not a conversation id.`);
  }
  const template = m.template == null ? '' : String(m.template);

  if (template && !MESSAGE_TEMPLATES.includes(template)) {
    throw setupBad(`"template" is one of ${ MESSAGE_TEMPLATES.join(', ') }.`);
  }
  if (template && prompt) {
    throw setupBad('Send a "prompt" or name a "template", not both.');
  }
  const once = setupText(m.once, 201);

  if (once && !/^[\w.#@:/-]{1,200}$/.test(once)) {
    throw setupBad('"once" is a key of up to 200 letters, digits and . # @ : / - _');
  }

  return {
    prompt,
    launch:  launchAsked(m),
    title:   setupText(m.title, 120).replace(/\s+/g, ' ').trim(),
    conversation,
    from:    m.from && (typeof m.from === 'string' || typeof m.from === 'object') ? m.from : '',
    context: setupText(m.context, PROMPT_MAX),
    cli,
    find,
    open,
    template,
    pr:       setupNumber(m.pr),
    issue:    setupNumber(m.issue),
    newTitle: setupText(m.newTitle, 120).replace(/\s+/g, ' ').trim(),
    once,
  };
}

/** What a conversation may be held with: '' leaves it to the pane's own record, which says claude when it has none. */
const CONVERSATION_CLIS = ['', 'claude', 'agy'];
/** sessions.sh keeps the first 200 characters of a title, so a longer one is refused rather than cut where nobody sees. */
export const CONVERSATION_TITLE_MAX = 200;

/**
 * One text field of a page's conversation request: a string, '' when it is absent, and a 400 rather
 * than a quiet cut when it is longer than `max` - a message or a context cut short says something
 * other than what was asked.
 */
export function conversationText(body, name, max = PROMPT_MAX) {
  const value = body?.[name];

  if (value == null) {
    return '';
  }
  if (typeof value !== 'string') {
    throw setupBad(`"${ name }" is a string.`);
  }
  if (value.length > max) {
    throw setupBad(`"${ name }" is longer than ${ max } characters.`);
  }

  return value.replace(/\r\n/g, '\n');
}

/**
 * The launch options a request names - model, effort, mode - and only those it names, as strings. Whether
 * each is one its CLI takes is decided with the CLI, which may be Settings' default (launch-options.mjs).
 */
function launchAsked(b) {
  const out = {};

  for (const key of ['model', 'effort', 'mode']) {
    if (b[key] != null) {
      if (typeof b[key] !== 'string' || b[key].length > 80) {
        throw setupBad(`"${ key }" is a string of up to 80 characters.`);
      }
      out[key] = b[key];
    }
  }

  return out;
}

/**
 * A request to `POST /conversations`, checked and put in one shape, or a 400 saying what is wrong.
 *
 * The page's own way to make a conversation (refactor step A4b), beside `POST /workspaces`, which
 * makes one as part of starting work in a workspace and routes it by title. This one routes nothing:
 * it makes a new conversation, a workspace's (`workspace`) or the drawer's (none), with what the
 * page's buttons give one - a title, where it was started, context the agent is given quietly, a
 * first message - and, when asked, starts its pane (`start`), the workspace prepared first
 * (`prepare`). `by` is who started a drawer conversation, which decides whether the drawer lists it.
 * `private` is one of the caller's private workspaces (multi-user phase 3), and `machineWorkspace` one of their machine
 * workspaces (designs/machines/p1-plan.md, B3), each only when one is named; `machineAgent`, whose agent works there.
 */
export function conversationRequest(body) {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const workspace = String(b.workspace ?? '').trim();

  if (workspace && (workspace.length > 40 || !WORKSPACE_NAME.test(workspace))) {
    throw setupBad(`"${ workspace.slice(0, 60) }" is not a workspace name.`);
  }
  const cli = b.cli == null ? '' : String(b.cli);

  if (!CONVERSATION_CLIS.includes(cli)) {
    throw setupBad('"cli" is "", "claude" or "agy".');
  }
  const by = b.by == null ? '' : String(b.by);

  if (by && !['panel', 'api'].includes(by)) {
    throw setupBad('"by" is "panel" or "api".');
  }

  const own = privateWorkspaceAsked(b);
  const onMachine = machinesChatAsked(b);
  const machineAgent = machinesAgentAsked(b);

  return {
    workspace,
    ...(own ? { private: own } : {}),
    ...(onMachine ? { machineWorkspace: onMachine } : {}),
    ...(machineAgent ? { machineAgent } : {}),
    title:   conversationText(b, 'title', CONVERSATION_TITLE_MAX).replace(/\s+/g, ' ').trim(),
    from:    b.from && (typeof b.from === 'string' || typeof b.from === 'object') ? b.from : '',
    context: conversationText(b, 'context'),
    prompt:  conversationText(b, 'prompt'),
    cli,
    launch:  launchAsked(b),
    by,
    start:   b.start === true,
    prepare: b.prepare === true,
  };
}

/**
 * The name a request ends up with, given the workspaces there are.
 *
 * Work that has a workspace keeps it, whichever kind it is: a request for `pr-123` when `pr-123`
 * exists is that one. Otherwise a leased App's workspace wears its prefix (`lte-pr-123`) when it fits
 * (workspace-identity.mjs, identityLeasedName, which the Create Workspace dialog names by too).
 */
export function resolveName(asked, app, names) {
  return names.has(asked) ? asked : identityLeasedName(asked, app);
}

/**
 * A name of its own for work whose resolved name is another repository's workspace: the name and the
 * repository's name after it (`lte-pr-222-virtual-clusters-ui`), else its owner's too, else - with no
 * room left, or every one taken - a short hash of the repository in place of both. Within a workspace
 * name's 40 characters, and never one in `taken`.
 */
export function setupDistinctName(name, repo, taken) {
  const slug = (text) => String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const [owner, short] = String(repo || '').split('/');
  const room = 40 - name.length - 1;

  for (const part of [slug(short), slug(`${ owner }-${ short }`)]) {
    const suffix = part.slice(0, Math.max(0, room)).replace(/-+$/, '');
    const candidate = `${ name }-${ suffix }`;

    if (suffix && WORKSPACE_NAME.test(candidate) && !taken.has(candidate)) {
      return candidate;
    }
  }
  const hash = identityHash(String(repo || '').toLowerCase()).slice(0, 6);

  return `${ name.slice(0, 40 - hash.length - 1).replace(/-+$/, '') }-${ hash }`;
}

/**
 * Where a request goes (step 17; CO-10, CO-5 in part): the workspace its name resolves to, unless that
 * one is another repository's.
 *
 * A pull request's or an issue's number is one only in its repository, so rancher/dashboard's #222 and
 * another repository's #222 are two pieces of work. Before this, a request for the second while the
 * first's `lte-pr-222` existed went to that workspace: the review was typed into a checkout of the wrong
 * repository, and its document was the wrong one too.
 *
 * `asked` is setupRequest's; `name` what resolveName gave; `workspaces` every workspace there is, as
 * `{ name, repo, identity, createdAt }`, `repo` '' where it is not known (a tree whose checkout does not
 * say). Answers `{ name, why }`, or throws a 409:
 *
 * - `asked`: the name's workspace, when the request names no repository, the workspace's is the one
 *   asked for or not known, or it is a bug's (a Jira key is one anywhere) - as before - or when there
 *   is no workspace of that name and nothing else is this work.
 * - `found`: a workspace whose labels say it is this review or this fix, under another name.
 * - `distinct`: a new name for a review or a fix whose resolved name is another repository's, which its
 *   labels find again next time (setupDistinctName). Chosen over a refusal because the automations ask
 *   for reviews by number: a refusal would leave every review of the second repository's #222 unstarted
 *   for as long as the first's workspace stands, with nothing a person could press to get one.
 * - a 409 for the rest: a request that may not make a workspace (`create: false`), and a workspace that
 *   is no pull request's or issue's, whose name is the only thing that says which one is meant.
 */
export function setupPlace(asked, name, workspaces, taken, defaultRepo) {
  const want = identityAsked(asked.name, asked.context);
  const repo = asked.repo || defaultRepo;
  const at = workspaces.find((w) => w.name === name);

  if (at && (!asked.repo || !at.repo || identitySameRepo(at.repo, asked.repo) || want.kind === 'bug')) {
    return { name, why: 'asked' };
  }
  if (want.kind === 'review' || want.kind === 'fix') {
    const found = workspaces
      .filter((w) => w.name !== name && identityIs(w.identity, w.repo, { repo, pr: want.pr, issue: want.issue }))
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))[0];

    if (found) {
      return { name: found.name, why: 'found' };
    }
    if (!at) {
      return { name, why: 'asked' };
    }
    if (asked.create) {
      return { name: setupDistinctName(name, repo, taken), why: 'distinct' };
    }
  } else if (!at) {
    return { name, why: 'asked' };
  }
  const error = new Error(`${ name } is a workspace of ${ at.repo }, not ${ asked.repo }. ${ asked.create
    ? 'Its name is all that says which workspace is meant, so name one of its own for ' + asked.repo + '.'
    : 'Nothing was made or sent: ask for the workspace of ' + asked.repo + ' by its own name.' }`);

  error.status = 409;
  throw error;
}

/**
 * A new setup: the request and the workspace it resolved to. Its conversations are added with
 * addConversation as they are registered.
 */
export function newSetup(request, {
  name, created, context = null, now = Date.now(),
}) {
  const at = new Date(now).toISOString();

  return {
    name,
    repo:          request.repo,
    app:           request.app,
    title:         request.title,
    role:          request.role,
    rancherUrl:    request.rancherUrl,
    // What the work is for, as its labels say when the request did not (step 17).
    context:       request.context || context || { issue: null, pr: null },
    created:       !!created,
    conversations: [],
    step:          SETUP_STEPS[0],
    state:         'working',
    note:          STEP_NOTES[SETUP_STEPS[0]],
    error:         '',
    said:          '',
    needs:         '',
    attempts:      0,
    retryAt:       0,
    done:          {},
    requestedAt:   at,
    updatedAt:     at,
    finishedAt:    null,
    rev:           1,
  };
}

/**
 * A conversation the setup is to start and see its first message taken by.
 *
 * `delivery` is how the message stands: 'queued' (in the queue file, for the pane's first start),
 * 'typed' (already typed into a running pane), 'left' (an open conversation left alone) or 'none'
 * (nothing to say). The prompt is kept so the message can be typed in if the pane never reads its
 * queue; it never leaves dev-api except to the pane.
 *
 * Added to a setup that is still going, it joins it: a second button pressed while the first
 * workspace is still coming up is not lost. Added to one already past starting its conversations,
 * it takes the setup back to that step - the workspace is up and prepared, so that is all that is
 * left to do.
 */
export function addConversation(record, conversation, message = {}, now = Date.now()) {
  const entry = {
    id:        conversation.id,
    title:     conversation.title || '',
    reused:    !!conversation.reused,
    delivery:  conversation.delivery || 'none',
    // All that is waiting for its pane, which is more than this message when one was queued before it.
    prompt:    conversation.delivery === 'queued' ? String(conversation.queued || message.prompt || '') : '',
    cli:       message.cli || '',
    startedAt: null,
    takenAt:   conversation.delivery === 'queued' ? null : new Date(now).toISOString(),
  };
  const list = (record.conversations || []).filter((c) => c.id !== entry.id);

  record.conversations = [...list, entry];
  setupBackToConversations(record);

  return setupTouch(record, now);
}

/** A setup with a conversation to see to: taken back to that step if it is past it, and going again if it had stopped. */
function setupBackToConversations(record) {
  if (!setupStepBefore(record.step, 'conversation') || record.state === 'done') {
    record.step = 'conversation';
    record.note = STEP_NOTES.conversation;
  }
  if (record.state === 'done' || record.state === 'failed') {
    record.state = 'working';
    record.finishedAt = null;
    record.attempts = 0;
    record.retryAt = 0;
    record.error = '';
    delete record.agentsWait;
    setupSaidCleared(record);
  }
}

/**
 * A message its request could not give a conversation yet (W5): agents-api did not do it and should soon be able to
 * (its restart held for structured turns, or a route it does not serve yet), after the workspace was made or found.
 * The request answers with it on the setup instead of a 503 for a workspace it made, and the setup sends it at its
 * `conversation` step, waiting the hold out with `held` on the record. `made` is the conversation the request made
 * before it was refused (`{ id, title, cli, adapter, staged }`), so the step gives the message to that one rather
 * than making a second. Taken back to that step, as addConversation does.
 */
export function addPending(record, message, made = null, now = Date.now()) {
  record.pending = [...(record.pending || []), { message, made: made || null, at: new Date(now).toISOString() }];
  setupBackToConversations(record);
  // A problem already said stays said.
  if (!record.said) {
    setupSaidCleared(record);
  }

  return setupTouch(record, now);
}

/**
 * A kept message (addPending) the setup is giving now, until its limit: SETUP_PENDING_MS after `at`, which is `until`
 * on the page's summary meanwhile, with nothing said (the page says it is sending). Answers how long is left, which may
 * be none: it is tried once all the same.
 */
export function setupGiving(record, p, now = Date.now()) {
  const from = Date.parse(p.at);
  const left = Math.max(0, (Number.isFinite(from) ? from : now) + SETUP_PENDING_MS - now);

  p.until = new Date(now + left).toISOString();
  record.said = '';
  setupTouch(record, now);

  return left;
}

/**
 * The conversations whose panes the setup has yet to start: the ones with a message waiting. One with
 * nothing to say is left for a person to open - a claude started with no prompt writes no transcript,
 * and the agent pod's idle sweep cannot close what it cannot read.
 */
export function setupToStart(record) {
  return (record.conversations || []).filter((c) => c.delivery === 'queued' && !c.startedAt);
}

/** The conversations whose first message the setup has yet to see taken. */
export function setupToConfirm(record) {
  return (record.conversations || []).filter((c) => c.delivery === 'queued' && !c.takenAt);
}

/** The step after this one, or '' after the last. */
export function setupStepAfter(step) {
  const at = SETUP_STEPS.indexOf(step);

  return at >= 0 && at < SETUP_STEPS.length - 1 ? SETUP_STEPS[at + 1] : '';
}

/** Whether `step` comes before `other`. An unknown step comes first. */
export function setupStepBefore(step, other) {
  return SETUP_STEPS.indexOf(step) < SETUP_STEPS.indexOf(other);
}

function setupTouch(record, now) {
  record.updatedAt = new Date(now).toISOString();
  record.rev = (record.rev || 0) + 1;

  return record;
}

/** A step finished: the record moves on to the next, or is done after the last. */
export function setupAdvance(record, step, now = Date.now()) {
  record.done = { ...(record.done || {}), [step]: new Date(now).toISOString() };
  record.attempts = 0;
  record.retryAt = 0;
  record.error = '';
  record.needs = '';
  delete record.held;
  delete record.agentsWait;
  setupSaidCleared(record);
  setupClaimLet(record);
  const next = setupStepAfter(step);

  if (next) {
    record.step = next;
    record.state = 'working';
    record.note = STEP_NOTES[next];
  } else {
    record.state = 'done';
    record.note = setupFinishedNote(record);
    record.finishedAt = new Date(now).toISOString();
  }

  return setupTouch(record, now);
}

/** Said of a finished setup. */
export function setupFinishedNote(record) {
  const list = record.conversations || [];

  if (!list.length) {
    return 'ready';
  }
  const said = list.map((c) => {
    const name = c.title || c.id;

    return {
      queued: `${ name } took its first message`,
      typed:  `the message was typed into ${ name }`,
      left:   `${ name } was already running and was left as it is`,
    }[c.delivery] || `${ name } is there to talk in`;
  });

  return `ready; ${ said.join('; ') }`;
}

/** A progress note within a step, without moving it. */
export function setupNoted(record, note, now = Date.now()) {
  if (record.note === note) {
    return false;
  }
  record.note = note;
  setupTouch(record, now);

  return true;
}

/**
 * A patient step waiting on a restart of agents-api that is held for running replies (CC-5), or no longer waiting.
 * `hold` is `{ busy, until, note }` from the 503: `busy` the replies waited for (null when they cannot be listed),
 * `until` the latest it waits, and `note` its words for agents (UP-0), the record's note meanwhile. The record keeps
 * `held: { busy, until }`; once the wait is over the note is the step's own again. Says whether anything changed.
 */
export function setupOnHold(record, hold, now = Date.now()) {
  if (!hold) {
    if (!record.held) {
      return false;
    }
    delete record.held;
    record.note = STEP_NOTES[record.step] || record.note;
    setupSaidCleared(record);
    setupTouch(record, now);

    return true;
  }
  const held = setupHeldOf(hold);
  const note = String(hold.note || record.note || '');

  if (record.held?.busy === held.busy && record.held?.until === held.until && record.note === note && !record.said) {
    return false;
  }
  record.held = held;
  record.note = note;
  record.said = '';
  setupTouch(record, now);

  return true;
}

/** A hold's facts as the record keeps them: `busy` a count or null (not counted), `until` an ISO time. */
function setupHeldOf(facts) {
  return { busy: Number.isInteger(facts.busy) ? facts.busy : null, until: String(facts.until || '') };
}

/**
 * A step failed. It is tried again on the schedule, until MAX_ATTEMPTS, and then the setup stops
 * and waits for somebody to retry it. `needs` names what would unblock it - 'rancher-token' is
 * waited for without counting against the attempts, since what it waits on is a dashboard opening.
 * `final` stops it at once: there is nothing a retry could change.
 */
export function setupFailed(record, error, now = Date.now(), { needs = '', final = false } = {}) {
  record.error = String(error?.message || error || 'it failed').replace(/\s+/g, ' ').trim().slice(0, 400);
  // The step's sentence for the person, if it made one; none on a hold.
  record.said = error?.notYet === 'held' ? '' : setupSaid(error?.said);
  record.needs = needs;
  // Failed on a held restart, it waits on it (CC-5); failed for anything else, it does not.
  if (error?.notYet === 'held') {
    record.held = setupHeldOf(error);
  } else {
    delete record.held;
  }
  // Waiting on agents-api (SETUP_AGENTS_WAITS) since its first such failure in a row; anything else ends the wait.
  const waits = !needs && !final && SETUP_AGENTS_WAITS.has(error?.notYet);

  if (waits) {
    record.agentsWait = record.agentsWait || now;
  } else {
    delete record.agentsWait;
  }
  // Waiting again for the same thing is the same wait, and keeps its claim; anything else ends it.
  if (needs !== 'rancher-token') {
    setupClaimLet(record);
  }
  if (needs) {
    record.state = 'waiting';
    record.retryAt = now + SETUP_RETRY_MS[2];
  } else if (waits && now - record.agentsWait < SETUP_PENDING_MS) {
    // Not an attempt: tried again soon, and at once when agents-api may be asked (setupWoken).
    record.state = 'working';
    record.retryAt = now + SETUP_RETRY_MS[0];
  } else {
    record.attempts = (record.attempts || 0) + 1;
    if (final || waits || record.attempts >= MAX_ATTEMPTS) {
      record.state = 'failed';
      record.retryAt = 0;
      record.finishedAt = new Date(now).toISOString();
    } else {
      record.state = 'working';
      record.retryAt = now + SETUP_RETRY_MS[Math.min(record.attempts - 1, SETUP_RETRY_MS.length - 1)];
    }
  }

  return setupTouch(record, now);
}

/**
 * agents-api may be asked again (its held restart is over, an exec ran, or it answers after failing): a setup waiting
 * on it (SETUP_AGENTS_WAITS) goes on now, rather than at its retry time, and is no longer held. Says whether it changed.
 */
export function setupWoken(record, now = Date.now()) {
  if (!record?.agentsWait || record.state !== 'working' || (!record.retryAt && !record.held)) {
    return false;
  }
  record.retryAt = 0;
  if (record.held) {
    delete record.held;
    record.note = STEP_NOTES[record.step] || record.note;
    setupSaidCleared(record);
  }
  setupTouch(record, now);

  return true;
}

/** Back to work on the step it stopped at, now: a person pressed Retry, or a token arrived. */
export function setupResumed(record, now = Date.now()) {
  record.state = 'working';
  record.attempts = 0;
  record.retryAt = 0;
  record.needs = '';
  delete record.held;
  delete record.agentsWait;
  // A kept message is tried for as long again, from now (SETUP_PENDING_MS), and the page's slow note counts from now.
  for (const p of record.pending || []) {
    p.at = new Date(now).toISOString();
  }
  setupSaidCleared(record);
  setupClaimLet(record);
  record.finishedAt = null;
  record.note = STEP_NOTES[record.step] || record.note;

  return setupTouch(record, now);
}

/*
 * Who mints the Rancher token a waiting setup needs (step 11, CO-11).
 *
 * Minting takes a signed-in session, so a setup that needs a token waits (`needs: 'rancher-token'`)
 * and a dashboard mints one and hands it over. Every open tab hears the wait at once, and each used to
 * mint its own non-expiring token: three tabs, three tokens, two of them never used. So a tab claims the
 * mint first (`POST /workspaces/<name>/rancher-token/claim`) and mints only when it holds the claim.
 * One claimant wins; the same claimant asking again is told it holds it, and nothing moves; a claim
 * lapses after SETUP_TOKEN_CLAIM_MS, so a tab that closed or failed mid-mint leaves the next one to
 * it. The claim belongs to the wait: the token arriving, a retry, a step finishing or a failure of
 * another kind ends the wait and lets the claim go (setupClaimLet), so a later wait starts unclaimed.
 */

/** How long a claim stands without a token arriving: far longer than a mint and a hand-over take. */
export const SETUP_TOKEN_CLAIM_MS = 60_000;

/** A claimant, as a tab names itself: letters, digits, `-` and `_`. */
export const SETUP_CLAIMANT = /^[A-Za-z0-9_-]{6,80}$/;

/** No claim on the record any more. */
export function setupClaimLet(record) {
  delete record.claimedBy;
  delete record.claimedAt;
}

/**
 * Claim a waiting setup's token mint for `by`. Answers `{ claimed, retryInMs, why?, changed }`:
 * `claimed` for the one claimant that holds it now, `retryInMs` how long until the claim lapses (when
 * another holds it, how long to wait before asking again), and `changed` when the record took a new
 * claim and must be kept. A setup that is not waiting on a token is claimed by nobody.
 */
export function setupTokenClaim(record, by, now = Date.now()) {
  if (!record || record.state !== 'waiting' || record.needs !== 'rancher-token') {
    return { claimed: false, retryInMs: 0, why: record ? 'it is not waiting for a Rancher token' : 'there is no setup', changed: false };
  }
  const left = record.claimedBy ? SETUP_TOKEN_CLAIM_MS - (now - (record.claimedAt || 0)) : 0;

  if (left > 0 && record.claimedBy !== by) {
    return { claimed: false, retryInMs: left, why: 'another dashboard is minting it', changed: false };
  }
  if (left > 0) {
    return { claimed: true, retryInMs: left, changed: false };
  }
  record.claimedBy = by;
  record.claimedAt = now;

  return { claimed: true, retryInMs: SETUP_TOKEN_CLAIM_MS, changed: true };
}

/** Whether the runner should take this record now. */
export function setupDue(record, now = Date.now()) {
  return (record.state === 'working' || record.state === 'waiting') && (record.retryAt || 0) <= now;
}

/** Whether a record has been finished long enough to be forgotten. */
export function setupExpired(record, now = Date.now()) {
  const at = Date.parse(record.finishedAt || '');

  if (!Number.isFinite(at)) {
    return false;
  }

  return now - at > (record.state === 'failed' ? KEEP_FAILED_MS : KEEP_DONE_MS);
}

/** What a page is told about a setup: everything but the prompts, which only the panes need. */
export function setupSummary(record) {
  if (!record) {
    return null;
  }

  return {
    name:         record.name,
    repo:         record.repo || '',
    title:        record.title || '',
    created:      !!record.created,
    conversations: (record.conversations || []).map(({ prompt, ...c }) => c),
    // Messages waiting for agents-api (addPending): what they are for and which CLI takes them (when it is known: the
    // page names the person's default otherwise), never what they say.
    ...(record.pending?.length ? {
      pending: record.pending.map(({
        message, made, at, until,
      }) => ({
        title: String(made?.title || message?.newTitle || message?.title || ''),
        ...(made?.id ? { id: made.id } : {}),
        ...(made?.cli || message?.cli ? { cli: String(made?.cli || message.cli) } : {}),
        // When the setup began trying to give it: kept, or Retry pressed since. It fails at SETUP_PENDING_MS after.
        at,
        // While the setup is giving it: until when it tries, its limit.
        ...(until ? { until } : {}),
      })),
    } : {}),
    step:         record.step,
    steps:        SETUP_STEPS,
    state:        record.state,
    note:         record.note || '',
    error:        record.error || '',
    // For the person, where `error` is for logs and agents: '' when there is nothing to say. Guarded again, since a
    // record is read back from the node's shared disk.
    said:         setupSaid(record.said),
    needs:        record.needs || '',
    // A restart of agents-api it waits on (CC-5): what the page says, in the person's own time.
    ...(record.held ? { held: record.held } : {}),
    attempts:     record.attempts || 0,
    retryAt:      record.retryAt ? new Date(record.retryAt).toISOString() : null,
    done:         record.done || {},
    requestedAt:  record.requestedAt,
    updatedAt:    record.updatedAt,
    finishedAt:   record.finishedAt || null,
    rev:          record.rev || 0,
    // Its gen (versioned-store.mjs): a setup made again for the same workspace starts at rev 1.
    gen:          record.requestedAt || '',
    // Who asked for it last, when the page's request came through ui-aggregator-api (C4a).
    ...(record.by ? { by: record.by } : {}),
  };
}

/**
 * The agent pod's answer about one conversation's first message (deliveryScript in server.mjs):
 *   'taken'   the queue file is gone and the pane is running - claude read it.
 *   'waiting' the queue file is still there and the pane is running - claude has not started yet,
 *             or started without reading it.
 *   'nopane'  there is no pane.
 */
export function deliveryOf(out) {
  const said = String(out || '').trim().split('\n').pop() || '';

  if (said === 'TAKEN') {
    return 'taken';
  }
  if (said === 'QUEUED') {
    return 'waiting';
  }

  return 'nopane';
}

/**
 * The workspaces whose namespace has lost its terminal scripts: a namespace labelled for a workspace
 * (`dev-<name>`, as wsFinishNamespace writes into) with no `dev-terminal` ConfigMap in it, or with one
 * that lacks a file of `files` (WS_TERMINAL_FILES). The second is an upgrade that added a file, such as
 * multi-user's `dev-proof`: the running pod gets it in its /seed from the kubelet once the map has it,
 * without a restart, where it used to wait for the workspace's next start.
 *
 * A re-render onto a changed App recreates the namespace and takes the ConfigMap, the ServiceAccount
 * and its bindings with it, and the pod then boots with an empty /seed. Left out: a namespace on its
 * way out, a workspace being removed, and one tried within `gapMs` - a seed with nothing to write
 * would otherwise be tried again on every reconcile.
 *
 * @param namespaces The labelled namespaces' items.
 * @param terminals  The `dev-terminal` ConfigMaps' items, from every namespace.
 * @param opts.label    The label naming a namespace's workspace.
 * @param opts.removing Names of workspaces being removed.
 * @param opts.tried    namespace -> when it was last repaired.
 * @param opts.files    The files a map should hold; a map lacking one is repaired too. A map with more is
 *                      left alone, since the repair's merge patch would not take a file away.
 */
export function terminalsToRepair(namespaces, terminals, {
  label, removing = new Set(), tried = new Map(), now = Date.now(), gapMs = 10 * 60_000, files = [], expected = null,
} = {}) {
  const held = new Set((terminals || []).filter((cm) => files.every((f) => (
    typeof cm?.data?.[f] === 'string' && (!expected || !expected[f] || cm.data[f] === expected[f])
  ))).map((cm) => cm?.metadata?.namespace).filter(Boolean));
  const out = [];

  for (const ns of namespaces || []) {
    const meta = ns?.metadata || {};
    const name = meta.labels?.[label] || '';

    if (!WORKSPACE_NAME.test(name) || meta.name !== `dev-${ name }` || held.has(meta.name)) {
      continue;
    }
    if (meta.deletionTimestamp || ns.status?.phase === 'Terminating' || removing.has(name)) {
      continue;
    }
    if (now - (tried.get(meta.name) || 0) < gapMs) {
      continue;
    }
    out.push(name);
  }

  return out;
}

/**
 * What one repair of a namespace's terminal map came to, for its log line: `waits` names the files it lacked that
 * the agent pod's seed lacks too (`seedLacks`, as wsFinishNamespace answers it), which no write can give it.
 *
 * A release that adds a file starts dev-api before the page writes the new seed into the agent pod's ConfigMap
 * (main.ts installs the services first), and the first sweep can reach a namespace in those seconds. It used to say
 * "written again" having written nothing new, and the namespace waited out the whole gap: issue-18062 and lte-3d-print,
 * first by name, went without dev-proof for ten minutes after 0.3.896 while the other 19 got it. The hold now ends
 * when the seed changes (server.mjs, the `agentSeed` watch), and the line says what it waits for.
 *
 * @param namespace The workspace's namespace.
 * @param opts.map       The map's name (WS_TERMINAL_MAP).
 * @param opts.had       Whether the namespace had a map at all.
 * @param opts.lacked    The files it lacked: every one of them when it had no map.
 * @param opts.seedLacks The files the agent pod's seed did not hold.
 */
export function terminalRepairOutcome(namespace, {
  map, had, lacked = [], seedLacks = [],
}) {
  const waits = lacked.filter((f) => seedLacks.includes(f));

  if (waits.length) {
    return { waits, line: `${ namespace }'s ${ map } lacks ${ waits.join(', ') }, which the agent pod's seed does not hold yet: it is written again when the seed changes` };
  }

  return { waits, line: `${ namespace } ${ had ? `had a ${ map } without ${ lacked.join(', ') }` : `had no ${ map }` }: its terminal scripts and ServiceAccount are written again` };
}
