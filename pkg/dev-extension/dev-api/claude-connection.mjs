// dev-api's half of how new conversations connect (claude-connection.mjs has the words and the shapes): the free
// check against Claude Platform on AWS, the counts the card shows, and the one script dev-api runs in the agent pod.
//
// That script adopts the values parked by hand in the agent home (`aws-connection.pending.json`, mode 600): it reads
// them where they are, writes the key into the Secret itself as the agent pod's own account, and answers only the
// workspace and the region, so the key never crosses an exec stream or a command line. `forget` deletes the file once
// dev-api has kept the rest. Nothing here writes the shared settings.json.
//
// Inlined into server.mjs by scripts/gen-dev-api.mjs, so every top-level name starts with `claudeConnection`/
// `CLAUDE_CONNECTION_`.
import { DEV_SETTINGS_NAMESPACE, DEV_SETTINGS_CLAUDE_WORKSPACE, DEV_SETTINGS_CLAUDE_REGION } from '../dev-settings.mjs';
import {
  CLAUDE_CONNECTION_SECRET, CLAUDE_CONNECTION_SECRET_KEY, claudeConnectionBase, claudeConnectionAnswer, claudeConnectionOfPending,
} from '../claude-connection.mjs';

/** Where the parked values are, in the agent pod. */
export const CLAUDE_CONNECTION_PENDING = '/workspace/.home/.claude/aws-connection.pending.json';
/** GET and POST /claude/connection, as server.mjs's OPENAPI names them. */
export const CLAUDE_CONNECTION_SPEC = {
  get: {
    operationId: 'readClaudeConnection',
    summary:     'How new conversations connect: the Claude login or Claude Platform on AWS.',
    description: [
      '`via` is the choice (login or aws), `workspace` and `region` the saved AWS values, `keySaved` whether the',
      'Secret holds a key (never the key), `state` the free GET /v1/models check of those values (connected, key,',
      'workspace, unreachable; \'\' with no key), and `counts` how many conversations are on each connection, each',
      'keeping the one it started on (null when the agent pod cannot say). Adopts the parked values once.',
    ].join('\n'),
    responses: { 200: { description: '`{ via, workspace, region, keySaved, state, checkedAt, counts }`' } },
  },
  post: {
    operationId: 'saveClaudeConnection',
    summary:     'Choose how new conversations connect, checked with AWS before anything is kept.',
    description: [
      'Body `{ via: "login" }`, or `{ via: "aws", key?, workspace, region }`: a key left out keeps the saved one. AWS is',
      'asked with the free GET /v1/models and nothing is saved unless it answers; `{ ok: false, field, message }` says',
      'which field is at fault. `{ ok: true, ...GET /claude/connection }` once kept. Running conversations keep theirs.',
    ].join('\n'),
    responses: { 200: { description: '`{ ok, field?, message?, state? }` and the view' }, 400: { description: '`via` is neither.' } },
  },
};
/** How long a check's answer is kept: the call is free, and the state moves only when somebody changes something. */
export const CLAUDE_CONNECTION_CHECK_MS = 5 * 60_000;

/**
 * The script, for `node -e <script> <adopt|forget> <file>`, in CommonJS because that is what `-e` runs. Prints one line
 * of JSON: `{ adopted, workspace, region }` or `{ adopted: false, why }` for adopt, `{ ok }` for forget. The key is
 * read and written inside it and never printed.
 */
export function claudeConnectionScript() {
  return [
    `const DEV_SETTINGS_CLAUDE_WORKSPACE = ${ DEV_SETTINGS_CLAUDE_WORKSPACE };`,
    `const DEV_SETTINGS_CLAUDE_REGION = ${ DEV_SETTINGS_CLAUDE_REGION };`,
    `const SECRET = ${ JSON.stringify(`/api/v1/namespaces/${ DEV_SETTINGS_NAMESPACE }/secrets`) };`,
    `const NAME = ${ JSON.stringify(CLAUDE_CONNECTION_SECRET) };`,
    `const KEY = ${ JSON.stringify(CLAUDE_CONNECTION_SECRET_KEY) };`,
    claudeConnectionOfPending.toString(),
    CLAUDE_CONNECTION_AGENT,
  ].join('\n');
}

const CLAUDE_CONNECTION_AGENT = String.raw`
const fs = require('fs');
const https = require('https');
const [mode, file] = process.argv.slice(1);
const say = (o) => { console.log(JSON.stringify(o)); process.exit(0); };
const SA = '/var/run/secrets/kubernetes.io/serviceaccount';
function kube(method, path, body) {
  return new Promise((resolve) => {
    let req;
    try {
      req = https.request({
        host: process.env.KUBERNETES_SERVICE_HOST, port: process.env.KUBERNETES_SERVICE_PORT || 443, path, method, timeout: 15000,
        ca: fs.readFileSync(SA + '/ca.crt'),
        headers: { authorization: 'Bearer ' + fs.readFileSync(SA + '/token', 'utf8').trim(), 'content-type': method === 'PATCH' ? 'application/merge-patch+json' : 'application/json' },
      }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    } catch (e) { resolve(0); return; }
    req.on('error', () => resolve(0));
    req.on('timeout', () => req.destroy());
    req.end(body ? JSON.stringify(body) : undefined);
  });
}
(async () => {
  if (mode === 'forget') {
    try { fs.unlinkSync(file); } catch (e) { if (e.code !== 'ENOENT') say({ ok: false, why: e.code || 'unlink' }); }
    say({ ok: true });
  }
  if (mode !== 'adopt') say({ adopted: false, why: 'mode' });
  let doc;
  try { doc = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { say({ adopted: false, why: e.code === 'ENOENT' ? 'none' : 'unreadable' }); }
  const held = claudeConnectionOfPending(doc);
  if (!held) say({ adopted: false, why: 'incomplete' });
  const data = { [KEY]: Buffer.from(held.key, 'utf8').toString('base64') };
  let status = await kube('POST', SECRET, { apiVersion: 'v1', kind: 'Secret', metadata: { name: NAME }, type: 'Opaque', data });
  if (status === 409) status = await kube('PATCH', SECRET + '/' + NAME, { data });
  if (status < 200 || status >= 300) say({ adopted: false, why: 'secret ' + status });
  say({ adopted: true, workspace: held.workspace, region: held.region });
})();
`;

/**
 * Ask AWS whether a key and a workspace work, with the free `GET /v1/models`: `connected`, `key`, `workspace` or
 * `unreachable` (claudeConnectionAnswer). One auth header only, the Bearer one claude itself sends with
 * ANTHROPIC_AUTH_TOKEN. The key goes to that endpoint and nowhere else, and no error carries it.
 */
export async function claudeConnectionCheck({ key, workspace, region }, fetchFn = fetch) {
  try {
    const res = await fetchFn(`${ claudeConnectionBase(region) }/v1/models`, {
      headers: { authorization: `Bearer ${ key }`, 'anthropic-workspace-id': workspace, 'anthropic-version': '2023-06-01' },
      signal:  AbortSignal.timeout(15_000),
    });
    const text = res.ok ? '' : await res.text().catch(() => '');

    return claudeConnectionAnswer(res.status, text);
  } catch {
    return 'unreachable';
  }
}

/**
 * How many of the agent pod's Claude Code conversations are on each connection: `ids` are the ones it holds,
 * `record(id)` a conversation's `<id>.connection` and `cli(id)` the first line of its `<id>.launch` ('' when there is
 * none). Antigravity's are on neither; anything not recorded as AWS is the login.
 */
export function claudeConnectionCounts(ids, record, cli) {
  const out = { login: 0, aws: 0 };

  for (const id of ids || []) {
    if (String(cli(id) || '').trim() === 'agy') {
      continue;
    }
    out[String(record(id) || '').trim() === 'aws' ? 'aws' : 'login']++;
  }

  return out;
}
