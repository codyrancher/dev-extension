// A workspace's page as each person who may open it loads it, run for real (multiuser-p3-page-rig.mjs), with every request
// it makes or holds back told apart: answered, held, refused. Not a test file: own-workspace-page.test.mjs runs it, one
// child process per scenario.
//
// Nobody without the administrator role could open their own workspace on any Rancher (V74): the page read the
// workspace's namespace from Kubernetes itself, admin-hold.mjs held that read for administrators, and a member has no
// right to it anyway. The world here is that member's. dev-api answers by its own route table and its own guard's rule
// (server.mjs, route-guard.mjs), so a route closed to them is closed here. Rancher answers what the person's role in the
// owner's project has (RIGHTS, below), and refuses them everything else of a workspace's: its namespace, its
// Installation, and a command in its pod to a viewer. An administrator's page is run in the same world, with all of it
// answered.
//
//   node --no-warnings own-workspace-rig.mjs '<scenario JSON>'
//
// Scenario, beside the page rig's own: `is` (early: made so lately that dev-api's list does not have it yet, and has it a
// second after the page has said `listedOnce`; new; setup; ready; paused; pr: a review's), `as` (owner, viewer or collaborator), `admin`, `hand` (a person's
// hand is on the page, which its writes wait for), `press` (test ids pressed in turn, each once it is drawn), `until` (what
// the page has at the end, page-rig-wait.mjs's `settled`; `runMs` is the least it runs), `joinsMs` (the
// workspace is in the owner's project only that long after Rancher first refused the page, which it does the owner too
// until then), `quiet` (dev-api's list can't be read), `server` (its pod runs and its dev server is still coming up),
// `noStart` (dev-api can't say where its start is),
// `gone` (`{ once, until }`: dev-api's list leaves it out from when the page has said the one until it has said the other),
// and `turns` (`{ once, as }`: what it is shared as changes once the page has said that; '' for no longer shared).
//
// `agent` is the person's agent: running unless it says `stopped` (at rest, or never run), `starting`, `failed`,
// `no-room` or `original` (the first agent, which this person has). One that isn't up refuses what is asked of it, as
// dev-api does, and is up `agentMs` after it was started, or after it was first asked for when it was on its way already;
// `never` keeps it from coming up. `is: 'none'` is somebody with no workspace yet, on the Workspaces page, and `signin`
// has Claude Code signed out. A press may also be `{ text }` (a button by its words), `{ label }` (one by how its
// accessible name begins) or `{ twice }` (a test id pressed twice at once).
//
// `pausedBy` (`{ by, reason }`) is the administrator who paused the workspace, and why. `seen: false` has it still marked as
// new for the person it is shared with.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { pageRoutesTables } from './mu-p3-page-routes.mjs';
import { pageRigWaits } from './page-rig-wait.mjs';
import { routeGuardParse, routeGuardRule } from '../dev-api/route-guard.mjs';
import { workspacePausedBy, workspacePausedMark } from '../workspace-paused.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const asked = JSON.parse(process.argv[2] || '{}');
const scenario = {
  is: 'ready', as: 'owner', admin: false, hand: true, press: [], joinsMs: 0, textMax: 4000, runMs: 5000, managementMs: 200, agent: 'running', agentMs: 1500, ...asked,
};
const ME = 'local---u-rigb';
const OTHER = 'local---u-alex';
const REPO = 'acme/app';
const PR = 102;
const NAME = scenario.is === 'pr' ? `lte-pr-${ PR }` : 'lte-issue-101';
const NS = `dev-${ NAME }`;
const POD = `${ NS }-0`;
const owner = scenario.as === 'owner' ? ME : OTHER;
const T0 = Date.now();
/** What it is to this person now: theirs, or what it is shared with them as; '' once it isn't any more. */
const as = () => (scenario.turns && saidAt(scenario.turns.once) ? scenario.turns.as : scenario.as);
const iso = (ago = 0) => new Date(Date.now() - ago).toISOString();

process.argv[2] = JSON.stringify({ path: `/dashboard/dev/c/_/workspaces${ scenario.is === 'none' ? '' : `/${ NAME }` }${ scenario.open ? `?open=${ scenario.open }` : '' }`, ...scenario });

/** The page rig's record, to which this one adds. */
let outside = {};

// ── The workspace ────────────────────────────────────────────────────────────────────────────────────────────────

/** Whether the person has opened what is shared with them, as dev-api keeps it: from then on it has been. */
let seen = scenario.seen !== false;

/** What is running of it: `paused` until it is started here, up again two seconds later. */
const now = { is: scenario.is, startedAt: 0 };
const up = () => ['ready', 'pr'].includes(now.is) || (!!now.startedAt && Date.now() - now.startedAt > 2000);
/** When the page first said what `source` matches, 0 while it hasn't: the world moves on by that, and not by the clock. */
const saidAt = (source) => (outside.looks || []).find((look) => new RegExp(source).test(look.text))?.at || 0;
const gone = () => !!scenario.gone && !!saidAt(scenario.gone.once) && !saidAt(scenario.gone.until);
const early = () => scenario.is === 'early' && !(saidAt(scenario.listedOnce) && Date.now() - T0 > saidAt(scenario.listedOnce) + 1000);
const listed = () => !early() && now.is !== 'none' && !gone();

// ── The person's agent ───────────────────────────────────────────────────────────────────────────────────────────

const original = scenario.agent === 'original';
const agent = { is: original ? 'running' : scenario.agent, at: 0 };

/** Its state now: one on its way, or waiting for room, is up after its time. */
function agentIs() {
  agent.at ||= Date.now();
  if (['starting', 'no-room'].includes(agent.is) && !scenario.never && Date.now() - agent.at > scenario.agentMs) {
    agent.is = 'running';
  }

  return agent.is;
}

function heard(state) {
  outside.upAt ??= state === 'running' ? Date.now() - T0 : undefined;

  return state;
}

/** What dev-api says of it. The rig prints when it first said `running`, as `upAt`. */
const agentSays = () => ({
  state: heard(agentIs()), owner: ME, pod: original ? 'dev-agents/agent' : 'dev-u-rigb/agent', adopted: original, reason: agent.is === 'failed' ? 'image' : '', message: '', since: new Date(agent.at).toISOString(), restart: { pending: false, workspaces: [], busy: [] },
});

/** What dev-api answers of a route the agent's pod answers, while it isn't up (agents-api.mjs); null once it is. */
function agentRefuses(method, route) {
  const its = route.startsWith('/agents-api/') || /^\/conversations\/[^/]+\//.test(route) || (route === '/conversations' && method === 'POST');

  return its && agentIs() !== 'running' ? [503, { error: `agents-api: its person's agent is ${ agent.is === 'stopped' ? 'stopped' : 'not answering' }`, answeredBy: 'dev-api' }] : null;
}

/** The conversations made here, and what the one that signs Claude Code in shows. */
const made = [];
let pane = 'Not logged in · Run /login\n? for shortcuts';

function counts() {
  if (up()) {
    return scenario.server ? { state: 'starting', replicas: 1, ready: 0 } : { state: 'running', replicas: 1, ready: 1 };
  }
  if (now.is === 'paused' && !now.startedAt) {
    return { state: 'stopped', replicas: 0, ready: 0 };
  }

  return { state: 'starting', replicas: now.is === 'setup' || now.startedAt ? 1 : 0, ready: 0 };
}

const identity = () => (scenario.is === 'pr' ? { kind: 'review', pr: PR, leased: true } : { kind: 'fix', issue: 101, leased: true });

/** Its Deployment, as Rancher has it. */
const deployment = (c = counts()) => ({
  metadata: { name: NS, namespace: NS, labels: LABELS, ...workspacePausedMark(scenario.pausedBy) }, spec: { replicas: c.replicas, template: { spec: { containers: [{ name: 'workspace', image: 'node:22' }] } } }, status: { readyReplicas: c.ready },
});

/** Its row in dev-api's list (reconcileRegistrar), as a person reads it. */
function row() {
  return {
    name:      NAME,
    title:     'Fix the list\'s order',
    namespace: NS,
    cluster:   'local',
    app:       'lte-workspace',
    port:      8005,
    scheme:    'https',
    preview:   false,
    createdAt: new Date(T0 - (['early', 'new'].includes(scenario.is) ? 3000 : 3_600_000)).toISOString(),
    image:     '',
    detail:    '',
    repo:      REPO,
    role:      '',
    owner,
    identity:  identity(),
    ...counts(),
    ...(workspacePausedBy(deployment()) ? { pausedBy: scenario.pausedBy } : {}),
  };
}

const setupSteps = ['install', 'pod', 'prepare', 'conversation'];

function setup() {
  if (!['early', 'new', 'setup'].includes(scenario.is)) {
    return null;
  }

  return {
    name:          NAME,
    repo:          REPO,
    title:         'Fix the list\'s order',
    created:       true,
    conversations: [],
    step:          scenario.is === 'setup' ? 'prepare' : 'install',
    steps:         setupSteps,
    state:         'working',
    note:          'Setting it up',
    error:         '',
    needs:         '',
    attempts:      0,
    retryAt:       null,
    done:          {},
    requestedAt:   iso(3000),
    updatedAt:     iso(1000),
    finishedAt:    null,
    rev:           1,
    gen:           'g1',
  };
}

function start() {
  const state = up() ? 'running' : counts().state;

  return {
    name: NAME, state, step: state === 'starting' ? 'schedule' : '', since: null, images: null, cause: '', quote: '', restarted: null, runningSince: null, startedAt: null,
  };
}

const status = () => ({
  name: NAME, agent: 'idle', label: '', tone: 'muted', title: 'Fix the list\'s order', links: [], kind: scenario.is === 'pr' ? 'review' : 'fix', stage: scenario.is === 'pr' ? 'review' : 'assess', stageLabel: '', round: 1, pr: scenario.is === 'pr' ? PR : 0, rev: 1, gen: 'g1', readAt: Date.now(),
});

const conversations = () => (['early', 'new', 'none'].includes(scenario.is) ? made : [{
  id: `p-${ NAME }-1`, title: 'The fix', state: 'idle', cli: 'claude', by: 'panel', workspace: NAME, owner, updatedAt: iso(60_000),
}, ...made]);

const tools = () => ({
  workspace: NAME,
  note:      '',
  tools:     [
    {
      kind: 'dev-server', workspace: NAME, running: true, ready: true, expires: '', minutes: 0, since: iso(60_000), namespace: `${ NS }-dev-server`, detail: '', port: 8005, scheme: 'https', url: `https://${ NS }-dev-server.${ NS }-dev-server.svc:8005`,
    },
    {
      kind: 'storybook', workspace: NAME, running: true, ready: true, expires: '', minutes: 0, since: iso(60_000), namespace: `${ NS }-storybook`, detail: '', port: 6006, scheme: 'http', url: `http://${ NS }-storybook.${ NS }-storybook.svc:6006`, proxy: `/k8s/clusters/local/api/v1/namespaces/${ NS }-storybook/services/http:${ NS }-storybook:6006/proxy/`,
    },
    // Its namespace is in no project, since its pod is privileged: Rancher refuses its page to all but administrators.
    {
      kind: 'rancher', workspace: NAME, running: true, ready: true, expires: '', minutes: 0, since: iso(60_000), namespace: `${ NS }-rancher`, detail: '', port: 80, scheme: 'http', url: `http://${ NS }-rancher.${ NS }-rancher.svc:80`, proxy: `/k8s/clusters/local/api/v1/namespaces/${ NS }-rancher/services/http:${ NS }-rancher:80/proxy/dashboard/`,
    },
  ],
});

const pull = () => ({
  key: `${ REPO }#${ PR }`, repo: REPO, number: PR, kind: 'pr', rev: 1, gen: 'g1', checkedAt: iso(), changedAt: iso(60_000), error: '',
  detail: {
    meta:           {
      number: PR, title: 'Sort the list by name', state: 'OPEN', draft: false, author: 'alex', url: `https://github.com/${ REPO }/pull/${ PR }`, headRefName: 'sort', baseRefName: 'main', headSha: 'a1b2c3d', body: 'Sorts it.',
    },
    reviews:        [],
    reviewComments: [],
    discussion:     [],
    checks:         { total: 1, passed: 1, failed: 0, pending: 0 },
  },
});

// ── dev-api ──────────────────────────────────────────────────────────────────────────────────────────────────────

const ROUTES = pageRoutesTables(fs.readFileSync(path.join(here, '..', 'dev-api', 'server.mjs'), 'utf8'));
const caller = {
  class: 'person', admin: scenario.admin, user: true, username: 'u-rigb', userId: 'u-rigb', names: [ME],
};

/** The object a route names, as object-owner.mjs finds it: whose it is, and the workspace it belongs to. */
function objectOf(kind, id) {
  if (kind === 'prefs') {
    return { exists: true, owner: id };
  }
  const of = String(id || '').includes(NAME);

  return of ? { exists: true, owner, workspace: NAME } : { exists: true, owner: ME };
}

/** dev-api's own decision on `method route` for this person; null when it answers. */
function guarded(method, route, where) {
  const found = ROUTES.find((r) => r.method === method && r.re.test(route));
  const parsed = routeGuardParse(found?.cls) || routeGuardParse('p');
  const object = parsed.object ? objectOf(parsed.object, new RegExp(found.source).exec(route)[parsed.group]) : null;
  const decision = routeGuardRule(caller, parsed, object, {
    method, pathname: route, shareRole: object?.owner === OTHER && as() !== 'owner' ? as() : '',
  });

  if (!decision.pass) {
    return [decision.status, { ...decision.body, answeredBy: 'dev-api' }];
  }

  return found || /[?&]/.test(where) ? null : [404, { error: `No such path: ${ route }`, answeredBy: 'dev-api' }];
}

const listedAs = () => (as() === 'owner' ? [row()] : as() ? [{ ...row(), shareRole: as(), ownerDisplayName: 'Alex Chen', ownerRemoved: false }] : []);

/** The rows of `GET /workspaces`, which say nothing of how a workspace is: no state, no counts, no title, no identity. */
function plainRows() {
  return listedAs().map(({ name, namespace, app, cluster, repo, createdAt, owner: whose, shareRole }) => ({
    name, namespace, app, cluster, repo, createdAt, owner: whose, ownerDisplayName: 'Alex Chen', ...(shareRole ? { shareRole, ownerRemoved: false, seen } : {}),
  }));
}

/** What dev-api says at `route` to a person its guard let in. */
function devApi(method, route, where) {
  const shared = /[?&]scope=shared/.test(where);

  if (scenario.noStart && route === `/workspaces/${ NAME }/start`) {
    return { status: 502, error: 'It could not be read.' };
  }
  if (scenario.quiet && route === '/registrar') {
    return { rev: 0, changedAt: '', checkedAt: '', workspaces: [] };
  }
  if (method !== 'GET') {
    if (route === '/me/agent/start') {
      Object.assign(agent, { is: agentIs() === 'running' ? 'running' : 'starting', at: Date.now() });

      return agentSays();
    }
    if (/^\/conversations\/[^/]+\/(?:type|keys)$/.test(route)) {
      pane = route.endsWith('/type') ? 'Select login method:\n1. Claude account' : 'Use the url below:\nhttps://claude.ai/oauth/authorize?code=true&client_id=abc\nPaste code here if prompted >';

      return { said: 'SENT' };
    }
    if (route === `/workspaces/${ NAME }/running`) {
      now.startedAt = Date.now();

      return { name: NAME, running: true };
    }
    if (route === '/conversations') {
      const id = `p-${ NAME }-${ made.length + 2 }`;

      if (scenario.agent !== 'running') {
        made.push({
          id, title: 'Another', state: 'idle', cli: 'claude', by: 'panel', workspace: NAME, owner, updatedAt: iso(),
        });
      }

      return { id };
    }
    if (route === `/workspaces/${ NAME }/seen`) {
      seen = true;
    }

    return {};
  }
  if (/^\/conversations\/[^/]+\/read$/.test(route)) {
    return { ready: true, text: pane };
  }

  return {
    '/me':                             () => ({ owner: ME, userId: 'u-rigb', name: 'Sam Lee', agentPod: original ? 'dev-agents/agent' : 'dev-u-rigb/agent', adopted: original, moved: ['login', 'credential', 'prefs', 'conversations'] }),
    '/me/agent':                       agentSays,
    '/me/usage':                       () => (scenario.signin ? { cli: { claude: { state: 'signed-out' } } } : {}),
    '/access/check':                   () => ({ authenticated: true, allowed: true, access: true, admin: scenario.admin, userId: 'u-rigb', owner: ME, removed: false }),
    '/registrar':                      () => ({ rev: 1, changedAt: iso(), checkedAt: iso(), workspaces: listed() ? listedAs() : [] }),
    '/workspaces':                     () => ({ workspaces: (shared ? as() !== 'owner' : as() === 'owner') ? plainRows() : [] }),
    '/workspaces/status':              () => ({ at: iso(), checkedAt: iso(), holder: 'dev-api', error: '', statuses: listed() ? { [NAME]: status() } : {} }),
    '/workspaces/setup':               () => ({ setups: setup() ? [setup()] : [] }),
    [`/workspaces/${ NAME }/setup`]:   () => ({ name: NAME, setup: setup() }),
    [`/workspaces/${ NAME }/start`]:   start,
    [`/tools/${ NAME }`]:              tools,
    '/tools':                          () => ({ tools: [] }),
    '/capacity':                       () => ({ level: 'ok', line: [] }),
    '/conversations':                  () => ({ ok: true, watchedAt: iso(), conversations: conversations() }),
    '/agents-api/sessions':            () => ({ ok: true, version: 3, text: conversations().map((c) => `${ c.id }\t${ c.title }`).join('\n') }),
    '/agents-api/project-sessions':    () => ({ ok: true, version: 3, text: conversations().map((c) => `${ c.id }\t${ c.title }`).join('\n') }),
    '/strata/labels':                  () => [],
    '/strata/notes':                   () => [],
    '/skills':                         () => ({ skills: [] }),
    [`/github/items/${ REPO }/${ PR }`]: pull,
    [`/workspace/${ NAME }/media`]:    () => ({ files: [], groups: [], total: 0 }),
  }[route]?.() ?? (route.startsWith('/agents-api/') ? { ok: true, version: 3, text: '' } : {});
}

// ── Rancher and Kubernetes ───────────────────────────────────────────────────────────────────────────────────────

const LABELS = { 'dev.rancher.io/workspace': NAME, 'dev.rancher.io/app': 'lte-workspace', 'dev.rancher.io/owner': owner };

function objects() {
  const c = counts();
  const there = !['early', 'new', 'none'].includes(scenario.is);

  return {
    namespace: there ? { metadata: { name: NS, labels: LABELS, annotations: { 'dev.rancher.io/title': 'Fix the list\'s order', 'dev.rancher.io/port': '8005', 'dev.rancher.io/scheme': 'https' }, creationTimestamp: iso(3_600_000) } } : null,
    deployment: there ? deployment(c) : null,
    pod:       there && c.replicas ? {
      metadata: { name: POD, namespace: NS, labels: { ...LABELS, app: NS }, creationTimestamp: iso(60_000) }, spec: {}, status: { phase: 'Running', startTime: iso(60_000), containerStatuses: [{ name: 'workspace', ready: c.ready > 0, restartCount: 0 }] },
    } : null,
    // Where each collaborator's commands go, beside the workspace's own (dev-api/collab-exec.mjs): this person's, and Kai's.
    theirs: there ? [...(as() === 'collaborator' ? [['u-rigb', MY_POD]] : []), ['u-kai', `${ NAME }-u-00000001-x`]].map(([userId, name]) => ({
      metadata: { name, namespace: NS, labels: { ...LABELS, app: name.slice(0, -2), 'dev.rancher.io/kind': 'collab-exec', 'dev.rancher.io/user': userId }, creationTimestamp: iso(60_000) }, spec: {}, status: { phase: 'Running', startTime: iso(60_000) },
    })) : [],
    instance:  listed() ? { metadata: { name: NAME, labels: LABELS, creationTimestamp: iso(3_600_000) }, spec: { app: 'lte-workspace', namespace: NS, values: { repo: REPO } } } : null,
  };
}

const forbidden = (what) => [403, {
  kind: 'Status', status: 'Failure', reason: 'Forbidden', code: 403, message: `${ what } is forbidden: User "u-rigb" cannot read it`,
}];
/** What only an administrator reads of Kubernetes, and what everybody signed in does. */
const OPEN = /^\/v3\/(?:users|clusters|tokens|token)\b|^\/v1\/uiplugins|^\/v1\/management\.cattle\.io\.(?:settings?|users?)\b|\/dev-u-u-rigb\//;

/**
 * What the page asks for in a workspace's namespace that Workbench's project roles have, once the namespace is in the
 * owner's project: its pods, their logs and its services for each of them, and a command in one pod for all but a viewer.
 * What else the page asks for there is refused.
 */
const RIGHTS = [
  new RegExp(`^/v1/pods/${ NS }$`), new RegExp(`^/v1/services/${ NS }(?:/|$)`), new RegExp(`^/api/v1/namespaces/${ NS }/pods/[^/]+/log$`),
];
/** A collaborator's go into a pod of their own, and into the owner's no more (V98). */
const MY_POD = `${ NAME }-u-1a2b3c4d-x`;
const command = () => new RegExp(`^/api/v1/namespaces/${ NS }/pods/${ as() === 'collaborator' ? MY_POD : POD }/exec$`);
let refusedAt = 0;
/** Counted from the first refusal: a page that draws late, on a busy computer, still meets one. */
const joined = () => !scenario.joinsMs || Date.now() - (refusedAt ||= Date.now()) >= scenario.joinsMs;
const mayIn = (at) => !!as() && (RIGHTS.some((re) => re.test(at)) || (as() !== 'viewer' && command().test(at))) && joined();

/** What a command in the workspace's pod prints: the branch and one change, whatever it asks of the two. */
function printed(call) {
  const command = new URL(call.where, 'https://rancher.example.test').searchParams.getAll('command').join(' ');
  const script = Buffer.from(/echo (\S+) \| base64 -d/.exec(command)?.[1] || '', 'base64').toString();
  const sha = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';

  if (script.includes('@@STAT')) {
    return `@@BRANCH sort\n@@COMMITS\n${ sha }\tSort by name\tSam Lee\t${ iso(60_000) }\n@@STAT\n 1 file changed, 1 insertion(+)\n@@FILES\nlist.js\n@@END\n`;
  }
  if (script.includes('DEFAULTBASE')) {
    const mark = /echo "(\S*?)DIFF"/.exec(script)[1];

    return `${ mark }BASEREF origin/main\n${ mark }BRANCH sort\n${ mark }HEAD ${ sha }\n${ mark }DEFAULTBASE ${ sha }\n${ mark }BASE ${ sha }\n${ mark }UNTRACKED 0\n${ mark }COMMITS\n${ mark }DIFF\ndiff --git a/list.js b/list.js\nindex 1111111..2222222 100644\n--- a/list.js\n+++ b/list.js\n@@ -1 +1,2 @@\n const list = [];\n+list.sort();\n${ mark }END\n`;
  }

  return '';
}

function rancher(method, call) {
  const at = call.where.replace(/^\/k8s\/clusters\/local/, '').split('?')[0];

  if (!/^\/(?:v1|v3|api|apis)\//.test(at) || OPEN.test(at) || call.kind === 'discovery' || call.kind === 'aggregator') {
    return null;
  }
  if (!scenario.admin && !mayIn(at)) {
    return forbidden(at);
  }
  const it = objects();
  const list = (one) => [200, { data: one ? [one] : [] }];

  if (at === `/v1/namespaces/${ NS }`) {
    return it.namespace ? [200, it.namespace] : [404, { message: 'not found' }];
  }
  if (at === `/v1/apps.deployments/${ NS }`) {
    return list(it.deployment);
  }
  if (at === `/v1/pods/${ NS }`) {
    return [200, { data: [...(it.pod ? [it.pod] : []), ...it.theirs] }];
  }
  if (at === `/v1/services/${ NS }/${ NS }`) {
    return it.namespace ? [200, { metadata: { name: NS, namespace: NS }, spec: { ports: [{ name: 'http', port: 8005 }] } }] : [404, { message: 'not found' }];
  }
  if (new RegExp(`^/v1/appsplus\\.io\\.appinstances/${ NAME }$`).test(at)) {
    return it.instance ? [200, it.instance] : [404, { message: 'not found' }];
  }

  return null;
}

/** Press what `is` finds: the shell's button is a stand-in, which draws the words and hears no click. */
function pressDrawn(window, is) {
  const drawn = [window.document.querySelector('#app')._vnode];

  for (const node of drawn) {
    if (node?.component && node.props?.onClick && is(node)) {
      [node.props.onClick].flat().forEach((fn) => fn({}));

      return true;
    }
    drawn.push(...[node?.component?.subTree, node?.suspense?.activeBranch, ...(Array.isArray(node?.children) ? node.children : [])].filter(Boolean));
  }

  return false;
}

// ── What the page rig asks of it ─────────────────────────────────────────────────────────────────────────────────

globalThis.pageRigWorld = {
  ready({ window, out }) {
    outside = Object.assign(out, { name: NAME, held: [], looks: [], links: [], buttons: [] });
    window.CSS = { escape: String };
    globalThis.CSS = window.CSS;
    globalThis.pageRigHeld = (method, url, via = 'fetch') => {
      out.held.push({
        at: Date.now() - T0, method, where: String(url).replace(/^[a-z]+:\/\/[^/]+/i, ''), via, stack: String(new Error().stack || '').split('\n').slice(2, 14).filter((l) => !l.includes('/tests/')).map((l) => l.replace(/^\s*at\s+/, '').replace(/\(?file:\/\/.*\/pkg\/dev-extension\//, '(')),
      });
    };
    if (scenario.hand) {
      Object.defineProperty(window.navigator, 'userActivation', { value: { hasBeenActive: true, isActive: true }, configurable: true });
    }
    // What the page said on the way, not only at the end: a sentence that flashes by is one a person reads.
    setInterval(() => {
      const text = String(window.document.body.textContent || '').replace(/\s+/g, ' ').trim();

      if (out.looks.at(-1)?.text !== text) {
        out.looks.push({ at: Date.now() - T0, text });
      }
    }, 100);
  },

  answer(method, call) {
    if (call.kind === 'dev-api') {
      const said = guarded(method, call.route, call.where) || agentRefuses(method, call.route) || [200, devApi(method, call.route, call.where)];

      return said[1]?.status === 502 ? [502, { ...said[1], answeredBy: 'dev-api' }] : said;
    }

    return rancher(method, call);
  },

  // A command in a pod.
  socket(call) {
    if (call.kind !== 'k8s') {
      return 0;
    }
    if (!scenario.admin && !mayIn(call.where.replace(/^\/k8s\/clusters\/local/, '').split('?')[0])) {
      return 403;
    }
    const says = printed(call);

    return says ? { says } : 'ends';
  },

  /** A path's value as the hub sends it on a subscription, or its refusal; the list again each time a row of it moved. */
  pushed(paths, send) {
    for (const at of paths) {
      const route = at.split('?')[0];
      const refused = guarded('GET', route, at);

      send(JSON.stringify(refused ? { t: at, e: refused[1].error } : { t: at, d: devApi('GET', route, at) }));
      if (route === '/registrar') {
        let was = JSON.stringify(devApi('GET', route, at).workspaces);

        setInterval(() => {
          const d = devApi('GET', route, at);

          if (JSON.stringify(d.workspaces) !== was) {
            was = JSON.stringify(d.workspaces);
            send(JSON.stringify({ t: at, d }));
          }
        }, 200);
      }
    }
  },

  schema: (type) => (scenario.admin || !/^(?:appsplus\.io|catalog\.cattle\.io)\./.test(type) ? undefined : null),

  dispatch(type, payload, record) {
    if (!/\/(?:find|findAll|findMatching)$/.test(type)) {
      return undefined;
    }
    const of = payload?.type || '';
    const { entry } = record('store', 'GET', `/v1/${ of }${ payload?.id ? `/${ payload.id }` : '' }`);
    const [status, body] = rancher('GET', { kind: 'steve', where: entry.where }) || [payload?.id ? 404 : 200, { data: [] }];

    entry.status = status;
    if (status >= 400) {
      throw Object.assign(new Error(body.message), { status, _status: status });
    }

    return payload?.id ? body : body.data;
  },

  async done({ window }) {
    const { found, settled } = pageRigWaits({ window, out: outside });

    for (const step of scenario.press) {
      const testid = step.twice || step;
      const is = (node) => (step.text ? node.el?.textContent?.trim() === step.text : String(node.props['aria-label'] || '').startsWith(step.label));
      const press = () => {
        const button = step.text ? null : window.document.querySelector(step.label ? `[aria-label^="${ step.label }"]` : `[data-testid="${ testid }"]`);

        if (!button || button.disabled) {
          return !button && !!(step.text || step.label) && pressDrawn(window, is);
        }
        button.click();
        if (step.twice) {
          button.click();
        }

        return true;
      };

      if (await found(press, `nothing to press: ${ step.text || step.label || testid }`)) {
        await settled();
      }
    }
    if (!scenario.quiet) {
      await found(() => !early(), 'never came: what the page says before dev-api\'s list has it');
    }
    await settled(scenario.until);
    const all = (selector, of) => [...new Set([...window.document.querySelectorAll(selector)].map(of).filter(Boolean))];

    // What the browser itself would load or go to, which is no request of the page's, and what there is to press.
    outside.links = all('[src], [href]', (el) => el.getAttribute('src') || el.getAttribute('href'));
    outside.buttons = all('[data-testid]', (el) => el.getAttribute('data-testid'));
    outside.menu = all('[data-testid^="action-"], [data-testid="edit-actions"]', (el) => el.getAttribute('data-testid'));
    outside.address = window.location.search;
  },
};

await import('./multiuser-p3-page-rig.mjs');
