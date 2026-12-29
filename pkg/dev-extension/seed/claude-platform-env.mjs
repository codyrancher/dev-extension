// How one conversation connects, for claude-session.sh, at every start and resume (spec v2, 2026-12-15).
//
//   node claude-platform-env.mjs <record> <fresh>
//
// Each conversation keeps the connection it started on. <record> is `sessions/<id>.connection`, beside
// the conversation's `.id`: `aws` when it started on Claude Platform on AWS, and anything else or no file
// is the Claude login, which is what every conversation from before this was. Only a fresh start (<fresh>
// 1: no transcript recorded yet) reads the cluster's choice, and writes `aws` when that is what it says,
// so moving the choice later moves no conversation that has begun.
//
// It prints, one per line, for the session script to read through a pipe:
//   login                                   the login: none of the three variables
//   aws, base URL, header, API key          Claude Platform on AWS
//   stop, why                               an AWS conversation that cannot have its connection now
//
// The key is read from the Secret by kubectl as this pod (KUBECONFIG=/seed/pod-kubeconfig where the seed has it, as
// claude-credentials.mjs does: since multi-user phase 3 a pane has no apiserver address to fall back on, and kubectl
// with no config then asked localhost:8080, so every new conversation stopped at "how new conversations connect could
// not be read"; 2026-12-16), and leaves only on stdout, which the caller reads through a pipe: never
// an argument, a file or a log line. Nothing here writes settings.json, which every conversation shares.
// The regexes and the URL are dev-settings.mjs's and claude-connection.mjs's, which /seed does not hold;
// tests/claude-session-connection.test.mjs holds them equal.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const CPE_NAMESPACE = 'dev-system';
const CPE_SETTINGS = 'dev-settings';
const CPE_SECRET = 'claude-platform';
const CPE_SECRET_KEY = 'apiKey';
const CPE_WORKSPACE = /^wrkspc_[A-Za-z0-9]{6,64}$/;
const CPE_REGION = /^[a-z]{2}(-[a-z]+)+-\d{1,2}$/;
const CPE_KEY = /^\S{20,512}$/;
const CPE_WHERE = 'Settings → Agent CLI';
// claude-credentials.mjs's POD_KUBECONFIG: the pod's own ServiceAccount by name.
const CPE_POD_KUBECONFIG = '/seed/pod-kubeconfig';
// agent-signin.mjs's SIGNIN_TITLE: the conversation the page signs the Claude login in with. It is the login's whatever
// the cluster's choice, since a claude started on AWS would never say it is signed out and the sign-in could not start.
const CPE_SIGNIN_TITLE = 'Claude Code sign-in';

/**
 * kubectl as this pod: the trimmed output, '' for a resource that is not there, or a throw for anything else; a throw
 * marked `refused` when the cluster said this pod may not read it, and `starting` when kubectl is not there to run yet.
 */
function cpeKubectl(args) {
  try {
    return execFileSync('kubectl', args, {
      encoding: 'utf8',
      stdio:    ['ignore', 'pipe', 'pipe'],
      env:      { ...process.env, KUBECONFIG: fs.existsSync(CPE_POD_KUBECONFIG) ? CPE_POD_KUBECONFIG : '/dev/null' },
      timeout:  20_000,
    }).trim();
  } catch (e) {
    const said = String(e.stderr || '');

    if (/NotFound|not found/.test(said)) {
      return '';
    }
    throw Object.assign(new Error(String(e.stderr || e.message || e).split('\n')[0].slice(0, 160)), {
      refused: /\((Forbidden|Unauthorized)\)/.test(said), starting: ['ENOENT', 'EACCES'].includes(e.code),
    });
  }
}

/**
 * The cluster's `claudeConnection`: `{ via, workspace, region }`, with each value '' when it is not a valid one. A pod
 * the cluster will not let read it is the login: since multi-user phase 3 a person's own agent pod (`dev-u-<id>`) has
 * no right in dev-system, so the choice and its key reach only the adopted pod, and a person's own conversations start
 * on their own login rather than not at all.
 */
function cpeSettings() {
  let text = '';

  try {
    text = cpeKubectl(['-n', CPE_NAMESPACE, 'get', 'configmap', CPE_SETTINGS, '-o', 'jsonpath={.data.claudeConnection}']);
  } catch (e) {
    if (e.refused) {
      return { via: 'login', workspace: '', region: '' };
    }
    throw e;
  }
  let value = {};

  try {
    value = text ? JSON.parse(text) : {};
  } catch {
    value = {};
  }
  const workspace = CPE_WORKSPACE.test(String(value?.workspace || '')) ? value.workspace : '';
  const region = CPE_REGION.test(String(value?.region || '')) ? value.region : '';

  return { via: value?.via === 'aws' && workspace && region ? 'aws' : 'login', workspace, region };
}

function cpeKey() {
  const encoded = cpeKubectl(['-n', CPE_NAMESPACE, 'get', 'secret', CPE_SECRET, '-o', `jsonpath={.data.${ CPE_SECRET_KEY }}`]);
  const key = encoded ? Buffer.from(encoded, 'base64').toString('utf8').trim() : '';

  return CPE_KEY.test(key) ? key : '';
}

/** Whether this is the sign-in's conversation, by the title the pod keeps for it (`<id>/.title`, beside `<id>.connection`). */
function cpeSignin(record) {
  try {
    return fs.readFileSync(path.join(record.replace(/\.connection$/, ''), '.title'), 'utf8').trim() === CPE_SIGNIN_TITLE;
  } catch {
    return false;
  }
}

function cpeRecorded(record) {
  try {
    return fs.readFileSync(record, 'utf8').trim() === 'aws';
  } catch {
    return false;
  }
}

function cpeRecord(record) {
  const tmp = `${ record }.${ process.pid }.tmp`;

  fs.writeFileSync(tmp, 'aws\n');
  fs.renameSync(tmp, record);
}

function cpeSay(lines) {
  process.stdout.write(`${ lines.join('\n') }\n`);
}

/** The stop for what could not be read: in kubectl's words, or that the pod's tools are still being laid out (V102). */
function cpeUnread(what, e) {
  return cpeSay(['stop', e.starting ? 'your agent is still starting. Try again in a moment' : `${ what } (${ e.message })`]);
}

function cpeMain([record, fresh]) {
  if (!record) {
    return cpeSay(['login']);
  }
  let aws = cpeRecorded(record);
  let settings = null;

  if (!aws && fresh === '1' && !cpeSignin(record)) {
    try {
      settings = cpeSettings();
    } catch (e) {
      return cpeUnread('how new conversations connect could not be read', e);
    }
    if (settings.via === 'aws') {
      // Unrecorded, it would resume on the login next time: so a start that cannot keep it does not start.
      try {
        cpeRecord(record);
      } catch (e) {
        return cpeSay(['stop', `it started on Claude Platform on AWS, and which connection it started on could not be kept (${ String(e.code || e.message) })`]);
      }
      aws = true;
    }
  }
  if (!aws) {
    return cpeSay(['login']);
  }
  try {
    settings = settings || cpeSettings();
  } catch (e) {
    return cpeUnread('it started on Claude Platform on AWS, and its workspace and region could not be read', e);
  }
  if (!settings.workspace || !settings.region) {
    return cpeSay(['stop', `it started on Claude Platform on AWS, and its workspace ID or region is no longer set (${ CPE_WHERE })`]);
  }
  let key = '';

  try {
    key = cpeKey();
  } catch (e) {
    return cpeUnread('it started on Claude Platform on AWS, and its API key could not be read', e);
  }
  if (!key) {
    return cpeSay(['stop', `it started on Claude Platform on AWS, and its API key is no longer saved (${ CPE_WHERE })`]);
  }

  return cpeSay(['aws', `https://aws-external-anthropic.${ settings.region }.api.aws`, `anthropic-workspace-id: ${ settings.workspace }`, key]);
}

cpeMain(process.argv.slice(2));
