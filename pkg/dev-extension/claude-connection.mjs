// How new conversations connect (spec v2, 2026-12-15): the shared Claude login, or Claude Platform on AWS with an API
// key, a workspace and a region. One choice for the cluster, and it moves only new conversations: each keeps the
// connection it started on, given in its own claude's environment on every start and resume (CLAUDE_CONNECTION_ENV),
// never in the shared settings.json, whose `env` Claude Code applies to sessions already running. A conversation with
// nothing recorded started on the login. ANTHROPIC_AUTH_TOKEN rather than ANTHROPIC_API_KEY, because an interactive
// claude stops at a "use this API key?" question for the second; and never apiKeyHelper, which sends both auth
// headers, which the AWS endpoint refuses.
//
// The words Settings and the sidebar say, the shapes a field must have, and what an answer of the free
// `GET /v1/models` means. Pure, and shared by the page and dev-api (inlined by scripts/server-bundle.mjs), so every
// top-level name starts with `claudeConnection`/`CLAUDE_CONNECTION_`.
import { DEV_SETTINGS_CLAUDE_WORKSPACE, DEV_SETTINGS_CLAUDE_REGION } from './dev-settings.mjs';

/** The variables an AWS conversation's claude is started with, and a login one's never is. */
export const CLAUDE_CONNECTION_ENV = ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_CUSTOM_HEADERS'];
/**
 * What a conversation records of the connection it started on, beside its `<id>.id` in the agent pod's sessions
 * directory: `<id>.connection`, holding `aws`. No file, or anything else in it, is the Claude login.
 */
export const CLAUDE_CONNECTION_RECORD = '.connection';
/** The region a new AWS connection starts with. */
export const CLAUDE_CONNECTION_REGION = 'us-east-1';
/** The Secret in dev-system that holds the API key, beside claude-credentials, and its key. */
export const CLAUDE_CONNECTION_SECRET = 'claude-platform';
export const CLAUDE_CONNECTION_SECRET_KEY = 'apiKey';

/** What a field says when the check finds it at fault, and the state each answer is. */
export const CLAUDE_CONNECTION_WORDS = {
  key:         'AWS didn\'t accept this key',
  workspace:   'No workspace with this ID for this key',
  unreachable: (region) => `Couldn't reach AWS in ${ region }`,
  unread:      'The saved key couldn\'t be read just now: try again, or enter it again',
};
const CLAUDE_CONNECTION_STATES = {
  connected: 'Connected', key: 'Key not accepted', workspace: 'Workspace not found', unreachable: 'Can\'t reach AWS', nokey: 'No key saved', unread: 'Key couldn\'t be read',
};
/** The states that are a problem the person sees: AWS refused or could not be reached, or the key is not there to send. */
export const CLAUDE_CONNECTION_FAILED = ['key', 'workspace', 'unreachable', 'nokey', 'unread'];

/** The endpoint a region's connection uses. */
export function claudeConnectionBase(region) {
  return `https://aws-external-anthropic.${ region }.api.aws`;
}

/** The header every request carries, in Claude Code's `Name: Value` form. */
export function claudeConnectionHeaders(workspace) {
  return `anthropic-workspace-id: ${ workspace }`;
}

/**
 * The values parked by hand in the agent home's `aws-connection.pending.json` (`{ baseUrl, region, workspace, key }`),
 * as `{ workspace, region, key }` when they are a whole AWS connection, or null. The region is the file's, else the one
 * its base URL names. How the parked values are adopted with nothing to retype.
 */
export function claudeConnectionOfPending(doc) {
  const named = /^https:\/\/aws-external-anthropic\.([a-z0-9-]+)\.api\.aws\/?$/.exec(String(doc?.baseUrl || ''))?.[1] || '';
  const region = String(doc?.region || named);
  const workspace = String(doc?.workspace || '');
  const key = String(doc?.key || '');

  return DEV_SETTINGS_CLAUDE_REGION.test(region) && DEV_SETTINGS_CLAUDE_WORKSPACE.test(workspace) && /^\S{20,512}$/.test(key) ? { workspace, region, key } : null;
}

/**
 * What is wrong with each field before anything is asked, as `{ key, workspace, region }` ('' for a good one). The key
 * may be left empty while one is saved, which keeps it.
 */
export function claudeConnectionProblems({ key = '', workspace = '', region = '' } = {}, { keySaved = false } = {}) {
  const k = String(key || '');

  return {
    key:       !k && !keySaved ? 'Enter the API key' : (k && !/^\S{20,512}$/.test(k) ? 'This doesn\'t look like an API key' : ''),
    workspace: DEV_SETTINGS_CLAUDE_WORKSPACE.test(String(workspace || '')) ? '' : 'Enter a workspace ID that starts with wrkspc_',
    region:    DEV_SETTINGS_CLAUDE_REGION.test(String(region || '')) ? '' : 'Enter a region, such as us-east-1',
  };
}

/**
 * What an answer of `GET /v1/models` means: `connected` (it listed the models), `key` (401, or 403), `workspace` (400
 * about the workspace id), or `unreachable` (no answer, or anything else). `status` 0 is no answer.
 */
export function claudeConnectionAnswer(status, text = '') {
  if (status >= 200 && status < 300) {
    return 'connected';
  }
  if (status === 401 || status === 403) {
    return 'key';
  }
  if (status === 400 && /workspace/i.test(String(text || ''))) {
    return 'workspace';
  }

  return 'unreachable';
}

/** The field a failed check puts its sentence under, and the sentence; `unread`, the saved key, under the key. */
export function claudeConnectionFieldError(state, region) {
  if (state === 'key' || state === 'workspace') {
    return { field: state, message: CLAUDE_CONNECTION_WORDS[state] };
  }
  if (state === 'unread') {
    return { field: 'key', message: CLAUDE_CONNECTION_WORDS.unread };
  }

  return state === 'unreachable' ? { field: 'region', message: CLAUDE_CONNECTION_WORDS.unreachable(region) } : null;
}

/** A state as the card says it; 'Not checked yet' before the first check. */
export function claudeConnectionStateText(state) {
  return CLAUDE_CONNECTION_STATES[state] || 'Not checked yet';
}

/** A workspace id cut to its first few characters, as the row shows it. */
export function claudeConnectionShort(workspace) {
  const id = String(workspace || '');

  return id.length > 14 ? `${ id.slice(0, 14) }…` : id;
}

/** The row's line on AWS: "Claude Platform on AWS · wrkspc_01CFUeo… · us-east-1". */
export function claudeConnectionLine({ workspace = '', region = '' } = {}) {
  return ['Claude Platform on AWS', claudeConnectionShort(workspace), region].filter(Boolean).join(' · ');
}

/**
 * What the footer and the drawer name Claude by: on AWS its only line, on the login the limit's label. Not "login",
 * which read as a sign-in to do while it was signed in (the person, 2026-12-20); the tooltip says which connection.
 */
export function claudeConnectionMeterName(via) {
  return via === 'aws' ? 'Claude on AWS' : 'Claude';
}

/** That name's tooltip: which connection new conversations use. */
export function claudeConnectionMeterTitle(via) {
  return via === 'aws' ? 'New conversations use Claude Platform on AWS' : 'New conversations use your Claude plan';
}

/**
 * Its link's accessible name: the name, then the tooltip's words, "Claude: new conversations use your Claude plan". The
 * phone's drawer shows the name, so what a person sees is what they can say to speech input (label in name); the footer
 * shows Claude's mark alone, named by it as Antigravity's mark is by its name.
 */
export function claudeConnectionMeterLabel(via) {
  const title = claudeConnectionMeterTitle(via);

  return `${ claudeConnectionMeterName(via) }: ${ title.charAt(0).toLowerCase() }${ title.slice(1) }`;
}

/** The card's note under the choice: how many conversations the agent pod holds on each connection; '' when unknown. */
export function claudeConnectionCountsNote(counts) {
  if (!counts) {
    return 'Conversations keep the connection they started with.';
  }
  const n = (v) => Math.max(0, Number(v) || 0);

  return `Conversations keep the connection they started with: ${ n(counts.login) } on the Claude login, ${ n(counts.aws) } on AWS.`;
}
