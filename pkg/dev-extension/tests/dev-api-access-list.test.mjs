// Everything a person's access to Workbench consists of, and what ends each part when the access, or a role in somebody's
// workspaces, is taken away. Removed people kept their roles in other people's projects because nobody had this list
// (V91): so every place in the code that gives anybody anything is in it, and a new one fails here until it is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/*
 * `made` is where it is given, as `file function`. `access` is what ends it when somebody's access to Workbench is
 * removed, and `role` when an owner takes them out of their workspaces or makes them a viewer; `by` is what does it.
 */
const REMOVAL = 'dev-api/access-people.mjs accessPeopleRevokeWorkloads';
const SYNC = 'dev-api/project-members.mjs projectMembersSync';
const ROLES = 'dev-api/project-members.mjs projectMembersRolesTake';
const PLACES = 'dev-api/project-members.mjs projectMembersExecPlace';
const HUB = 'dev-api/server.mjs hubAskAgain';
const POD = 'dev-api/server.mjs personPodApply';
const ACCESS = [
  {
    what: 'Workbench itself: their own or their group\'s ClusterRole, asked by the aggregator for every request', made: ['dev-api/access-people.mjs accessPeopleCrbBody'],
    access: 'taken before the removal is answered; a group\'s, within a minute', by: [REMOVAL, 'dev-api/access-people.mjs accessPeopleRevocationSweep'],
  },
  {
    what:   'a role in a project, their own or another person\'s, which Rancher itself asks: commands in pods, pages of tools, start and stop',
    made:   ['dev-api/person-project.mjs personProjectBindingBody', 'api-members.ts createMemberBinding'],
    access: 'every one of Workbench\'s three roles is taken before the removal is answered, and what an earlier version left at the next look; one given by hand in Rancher stays',
    role:   'the page changes it, and Rancher asks it from then on. A command already running is not cut off by Kubernetes: it runs until its person closes it or the workspace restarts', by: [REMOVAL, ROLES],
  },
  {
    what: 'their agent\'s leave to run commands in a workspace', made: ['dev-api/person-pod.mjs personPodExecBinding'],
    access: 'taken before the removal is answered', role: 'at the next look, a minute at most', by: [REMOVAL, PLACES],
  },
  {
    what: 'a pod of their own in somebody\'s workspace, which their commands run in', made: ['dev-api/collab-exec.mjs collabExecDeployment'],
    access: 'deleted before the removal is answered', role: 'deleted at the next look, with every command in it', by: [REMOVAL, SYNC],
  },
  {
    what: 'their agent\'s pod, with the trees of the workspaces they work in, and what it may read of theirs', made: ['dev-api/person-pod.mjs personPodDeployment', 'dev-api/person-pod.mjs personPodObjects'],
    access: 'stopped: 30 seconds at most, with every conversation, terminal and chat in it', role: 'restarted without the owner\'s trees at the next look, whatever runs in it', by: [REMOVAL, POD],
  },
  {
    what: 'their browser\'s pod', made: ['dev-api/person-browser.mjs personBrowserDeployment'], access: 'stopped, as their agent\'s', by: [REMOVAL],
  },
  {
    what: 'a tool they added to a workspace of theirs', made: ['dev-api/user-tools.mjs userToolDeployment'],
    access: 'it runs on, and its page opens for nobody without a role in their project', by: [REMOVAL],
  },
  {
    what: 'their conversations in another\'s workspace, their terminals and chats: sockets to their own agent\'s pod alone', made: ['dev-api/server.mjs serveTerminal', 'dev-api/server.mjs serveChat', 'dev-api/server.mjs serveMachineTerminal', 'dev-api/server.mjs serveAgentsApi'],
    access: 'with their agent\'s pod; in the original agent, which only an administrator has, by its own gate', role: 'ended at the next look, and tried again until they are', by: [SYNC, 'dev-api/server.mjs projectMembersConversationsEnd', 'dev-api/server.mjs agentGateSweep'],
  },
  {
    what: 'their browser, driven by their agent', made: ['dev-api/server.mjs serveUpgrade'], access: 'with their browser\'s pod, and their agent\'s', by: [REMOVAL],
  },
  {
    what: 'what an open page of theirs hears', made: ['dev-api/server.mjs serveEventStream', 'dev-api/server.mjs serveEvents'],
    access: 'each thing it watches is asked about again every minute', role: 'the same', by: [HUB],
  },
  {
    what: 'a ticket for a workspace\'s command, and the session it is exchanged for', made: ['dev-api/server.mjs routes', 'dev-api/server.mjs wsSetupTicket'],
    access: 'the ticket after 10 seconds. The session is asked for its person\'s role each time it is used', role: 'the same', by: ['dev-api/server.mjs callerClass', 'ext-api/credential-service.mjs credentialService'],
  },
  {
    what: 'Rancher tokens made in their name: their agent\'s, their workspaces\', a share\'s', made: ['credential.ts mintToken', 'workspace-service.ts mintRancherToken', 'previews.ts mintShareToken'],
    access: 'nothing ends them: they are the person\'s own and may do what the person may in Rancher, which is no more of Workbench. They end after 12 hours, 90 days and 30 days', by: [REMOVAL],
  },
  {
    what: 'reading their own record, their own secrets and their own browser in their private namespace', made: ['dev-api/person-namespace.mjs personNamespaceObjects'],
    access: 'stays: nothing in it is anybody else\'s', by: [REMOVAL],
  },
];

/** What gives a service of Workbench's its own rights, passes one service's word to another, or is only asked by dry run (policy-check.mjs): no person has it. */
const SERVICES = [
  'api-bootstrap.ts ensureWorkspaceApi', 'certs.ts ensureCertController', 'ext-api-install.mjs extApiObjects', 'pod.ts clusterRoleBindingBody', 'ui-aggregator-install.mjs uiAggregatorObjects',
  'dev-api/policy-check.mjs policyCheckTries', 'dev-api/server.mjs mintExtServicesToken', 'dev-api/server.mjs releaseRunnerProof', 'ext-api/ext-http.mjs extHttpHandler', 'live-tool.mjs server', 'install-previews.mjs PREVIEW_FAILURES',
];

/** How anybody is given anything here: bound to a role, handed a token or a ticket, or answered on a connection that stays open. */
const GIVES = [
  /kind: *'\w*(?:RoleBinding|RoleTemplateBinding)'/, /\broleTemplateId:/, /devFetch\('\/v3\/tokens?', \{$/, /\/serviceaccounts\/\$\{ \w+ \}\/token`/, /\bproof(?:Release)?Mint\(\{/, /\bcallerClassDownstreamMint\(\{/,
  /\b(?:passSocket|browserRelayUpgrade)\(\{/, /'content-type': *.*'text\/event-stream'/, /\(!acceptWebSocket\(/,
];
/** The pods made for one person: every Deployment dev-api makes. */
const PODS = /^ +kind: +'Deployment',/;

/** Every place of the sources that matches, as `file function`. */
function places() {
  const files = fs.readdirSync(PKG).filter((f) => /\.(?:mjs|ts)$/.test(f) && !/generated|\.d\.ts$/.test(f)).concat(['dev-api', 'ext-api'].flatMap((dir) => fs.readdirSync(path.join(PKG, dir)).filter((f) => f.endsWith('.mjs')).map((f) => `${ dir }/${ f }`)));
  const found = new Set();

  for (const file of files) {
    let within = '';

    for (const text of fs.readFileSync(path.join(PKG, file), 'utf8').split('\n')) {
      within = /^(?:export )?(?:async )?(?:function|const|let) (\w+)/.exec(text)?.[1] || within;
      if (!/^\s*(?:\/\/|\*)|^(?:export )?(?:async )?function/.test(text) && (GIVES.some((re) => re.test(text)) || (file.startsWith('dev-api/') && PODS.test(text)))) {
        found.add(`${ file } ${ within }`);
      }
    }
  }

  return [...found].sort();
}

test('every place that gives somebody something is in the list, with what ends it', () => {
  assert.deepEqual(places(), [...ACCESS.flatMap((a) => a.made), ...SERVICES].sort());
});

test('what is said to end each is there', () => {
  for (const { what, access, by } of ACCESS) {
    assert.ok(what && access && by.length, what);
    for (const at of by) {
      const [file, name] = at.split(' ');

      assert.match(fs.readFileSync(path.join(PKG, file), 'utf8'), new RegExp(`^(?:export )?(?:async )?(?:function|const) ${ name }\\b`, 'm'), at);
    }
  }
});
