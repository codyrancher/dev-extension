// Every write site in the page's code, and where each goes: the table step C4 of the data-model refactor
// keeps (tests/refactor-stepC4.test.mjs holds the page to it), kept here so live dev Phase 2's test can hold
// the same sites to the entry gate's rule that a live build installs and reconciles nothing
// (tests/livedev-phase2.test.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pkg = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(pkg, file), 'utf8');

/**
 * The page's own code: what the browser runs. Not the services (dev-api, ext-api, ui-aggregator-api,
 * the seeds, certs/control.mjs, which runs in the cluster's certificate pod), not the files that run in
 * a pod (vpn-pod.mjs, workspace-credential.mjs, automation-scripts.mjs), and not the call counter.
 */
export function pageFiles() {
  const skipDirs = new Set(['node_modules', 'dev-api', 'ext-api', 'ui-aggregator-api', 'seed', 'agent-seed', 'tests', 'builder', 'certs', 'assets', 'l10n', 'design', 'cards']);
  const skipFiles = new Set(['vpn-pod.mjs', 'workspace-credential.mjs', 'automation-scripts.mjs', 'call-counter.mjs', 'page-calls.ts', 'lte.ts']);
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(path.join(pkg, dir), { withFileTypes: true })) {
      const rel = dir ? `${ dir }/${ entry.name }` : entry.name;

      if (entry.isDirectory()) {
        if (!skipDirs.has(entry.name)) {
          walk(rel);
        }
      } else if (/\.(ts|mjs|js|vue)$/.test(entry.name) && !/\.generated\.ts$|\.d\.ts$|config\.js$/.test(entry.name) && !skipFiles.has(entry.name)) {
        out.push(rel);
      }
    }
  };

  walk('');

  return out.sort();
}

/** A line that writes: a method in a request, a GitHub or Strata helper's method, or a store model saved or removed. */
export const WRITE_SITE = /method:\s*'(POST|PUT|PATCH|DELETE)'|(?<!includes)\(\s*'(POST|PUT|PATCH|DELETE)'\s*,|,\s*'(POST|PUT|PATCH|DELETE)'\s*[,)]|\b(?:instance|bundle|existing|app|created|super)\.(?:save|remove)\(|backupNow: \(\) => devFetch/;
export const ENCLOSING = [/^(?:export )?(?:async )?function\*? (\w+)/, /^\s*(?:async\s+)?(\w+)\s*\([^)]*\)\s*(?::\s*[^{=]+)?\{\s*$/, /^\s*(\w+):\s*(?:async\s*)?\(/, /^(?:export )?const (\w+) = (?:async\s*)?\(/, /^\s*const (\w+) = async\(/];
// The roads a C4b write is handed (uiAggKubeWriteOr's options) are arguments, not functions of their
// own: a site in one is its enclosing function's.
export const NOT_A_NAME = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'viaAggregator', 'viaSteve']);

/** Every write site in the page, by `file:enclosing function`, with how many there are in each. */
export function pageWriteSites() {
  const sites = {};

  for (const file of pageFiles()) {
    const lines = read(file).split('\n');

    lines.forEach((line, i) => {
      if (!WRITE_SITE.test(line) || /^\s*(\/\/|\*|\/\*)/.test(line)) {
        return;
      }
      let name = '';

      for (let j = i; j >= 0 && !name; j--) {
        for (const pattern of ENCLOSING) {
          const m = pattern.exec(lines[j]);

          if (m && !NOT_A_NAME.has(m[1])) {
            name = m[1];
            break;
          }
        }
      }
      const key = `${ file }:${ name || '?' }`;

      sites[key] = (sites[key] || 0) + 1;
    });
  }

  return sites;
}

/*
 * Where each of the page's write sites goes. Allowed: `install` (the install step, which stays in the
 * browser by the owner's decision), `aggregator` (a resource of ui-aggregator-api's, made there as the
 * person: C2's scale and C4b's writes), and `dev-api` (a write to dev-api, which devFetch sends through
 * the aggregator's devapis/proxy). Every other site is a named exception, with its reason in EXCEPTIONS.
 * A site in two of these is listed with both. Since C4b nothing is left to move (the plan's "C4b, as
 * built" has the decision for each write C4b planned).
 */
export const EXCEPTIONS = {
  'norman':       'Rancher\'s token API, minted with the person\'s session: the partition\'s one exception',
  'fallback':     'the write as the page made it before C4a or C4b, taken only while the aggregator (or dev-api\'s route for it) is not there to ask',
  'reconciler':   'the browser\'s reconcilers of the Installations that provision a cluster (every Rancher), which step 11 left to the browser because only the Apps Plus model writes a provisioning cluster and tears it down; dev-api renders and releases every other',
  'apps-plus':    'an Apps Plus store model\'s save, which is an install and its render together (the model\'s reconcile writes the Fleet Bundle, and for a Rancher the provisioning Cluster) of an App\'s arbitrary manifests or an Installation\'s arbitrary values: no narrow body exists. Since step 11 dev-api renders every Installation that provisions no cluster again on its own events, so such a save\'s render is a person\'s own, which dev-api then finds already made and only stamps',
  'downstream':   'a write on a downstream cluster, which the local aggregator cannot reach',
  'trusted-code': 'a Job with a host mount of the node\'s workspaces, tuned with the build: as an aggregator resource its pod template would join the cluster\'s trust base and every tuning would roll the process, for a write Rancher already makes as the person',
  // The onboarding work (install-onboarding 3.3a and 3.6): choices only an administrator can make, which Rancher authorizes as them.
  // P2: removing Dev (install-remove.ts).
  'removal':      'removing Dev, pressed by an administrator after typing the word shown (P2, R25 to R29): deletes of Dev\'s own objects in a safe order, the removal\'s record on the extension\'s UIPlugin, a short-lived pod that deletes Dev\'s folders on the node, Dev\'s Rancher tokens and the extension\'s uninstall, all as that administrator through Rancher; it must work while Dev\'s services are being deleted, so no aggregator route can carry it',
  // Onboarding P3's AWS ask: Rancher checks a key with AWS only through a cloud credential of its own.
  'rancher-credential': 'Rancher\'s cloud credential API as the person: made to check an AWS key through Rancher\'s own signing proxy, and deleted again when AWS refuses it or the person does not keep it, so nothing unchecked stays',
  // P2's design section 3: a provisioned Rancher's own admin password.
  'admin-choice': 'an administrator\'s choice made as that administrator through the apiserver: until multi-user R2 whose GitHub token answers calls nobody can place, and since onboarding P3 the Jira or Confluence address in dev-system/dev-settings, asked of an administrator at its first use. No release orders it by version and no aggregator route could authorize it more narrowly than the apiserver already does',
  // Multi-user phase 6 (N2.4): project-scoped sharing through Rancher's own Norman principal search & PRTB APIs.
  'project-members': 'a workspace owner\'s ProjectRoleTemplateBinding writes and Norman principal search run directly as that person through Rancher so Rancher enforces their own project-owner RBAC (Phase 6, N2.4)',
};
export const SITES = {
  // Edit actions' Save: the action buttons' one document, and the edits kept before it let go.
  'actions-store.ts:saveActions':                     ['dev-api'],
  'agent-defs.ts:deleteAgent':                        ['dev-api'],
  'agent-defs.ts:deleteAgentViaSteve':                ['fallback', 'dev-api'],
  'agent-defs.ts:runAutomation':                      ['dev-api'],
  'agent-defs.ts:saveAgent':                          ['dev-api'],
  'agent-defs.ts:saveAgentViaSteve':                  ['fallback'],
  // Multi-user P3.11: the caller's own agent started or restarted (POST /me/agent/start, /me/agent/restart).
  'agent-now.ts:agentPress':                          ['dev-api'],
  'agent.ts:endAgentSession':                         ['dev-api'],
  'agent.ts:forkAgentSession':                        ['dev-api'],
  'agent.ts:queueSessionPrompt':                      ['dev-api'],
  'agent.ts:renameAgentSession':                      ['dev-api'],
  'agent.ts:stageSessionContext':                     ['dev-api'],
  'api-bootstrap.ts:ensure':                          ['install'],
  'api-bootstrap.ts:ensureGithubBrowser':             ['install'],
  'api-bootstrap.ts:ensureGithubBrowserCurrent':      ['install'],
  'api-bootstrap.ts:ensureRules':                     ['install'],
  'api-bootstrap.ts:ensureTemplate':                  ['install'],
  'api-bootstrap.ts:ensureSourceConfigMap':           ['install'],
  'api-bootstrap.ts:ensureVersioned':                 ['install'],
  'api-bootstrap.ts:reconcileApiMounts':              ['install'],
  'api-bootstrap.ts:rollDeployment':                  ['install'],
  // The overload release: what our pods ask of the node (service-requests.mjs), in the roll above or, later, when there is room.
  'api-bootstrap.ts:patchContainer':                  ['install'],
  'agent.ts:ensureAgentRequests':                     ['install'],
  // Multi-user R2 (P2.15, pm B4): DEV_SECRET_OWNER taken off dev-api's Deployment, ordered by version.
  'api-bootstrap.ts:dropSecretOwnerEnv':              ['install'],
  // Since multi-user P2.13 dev-api's PATCH /me/secrets, and saveSecretsViaSteve on a dev-api without it; since P3.5 no aggregator road.
  'api.ts:saveSecrets':                               ['dev-api', 'fallback'],
  'api.ts:saveSecretsViaSteve':                       ['fallback'],
  'api.ts:setCloudCredentialPropagate':               ['aggregator'],
  'api.ts:setCloudCredentialPropagateViaSteve':       ['fallback'],
  'api.ts:writeInstanceValues':                       ['aggregator'],
  'api.ts:writeInstanceValuesViaSteve':               ['fallback'],
  'apps-plus.ts:ensureAppsPlusCrds':                  ['install'],
  'install-readiness.ts:kickWaitingPods':             ['install'],
  // The fresh-install test, C4: setup's fleet check's Set it for me, agent-tls-mode as the administrator who pressed it.
  'install-checks.ts:setAgentTlsModeSystemStore':     ['admin-choice'],
  'install-remove.ts:clearRecord':                    ['removal'],
  'install-remove.ts:del':                            ['removal'],
  'api-members.ts:givePersonAccess':                  ['dev-api'],
  'api-members.ts:removePersonAccess':                ['dev-api'],
  'api-members.ts:restorePersonAccess':               ['dev-api'],
  'api-members.ts:stopPersonAgent':                   ['dev-api'],
  'api-members.ts:removePersonData':                  ['dev-api'],
  'api-members.ts:removeOldCopy':                     ['dev-api'],
  'api-members.ts:setAccessGroup':                    ['dev-api'],
  'api-members.ts:clearAccessGroup':                  ['dev-api'],
  // Multi-user phase 6: project-scoped sharing (N2.4) and member/seen notifications.
  'api-members.ts:notifyMembers':                     ['dev-api'],
  'api-members.ts:markWorkspaceSeen':                 ['dev-api'],
  'api-members.ts:searchMembers':                     ['project-members'],
  'api-members.ts:createMemberBinding':               ['project-members'],
  'api-members.ts:deleteMemberBinding':               ['project-members'],
  'api-members.ts:patchMemberBinding':                ['project-members'],
  // Machines (designs/machines/p1-plan.md, steps B1 and B2): the person's own, through devFetch.
  'machines-api.ts:addMachine':                       ['dev-api'],
  'machines-api.ts:scanMachine':                      ['dev-api'],
  'machines-api.ts:pinMachine':                       ['dev-api'],
  'machines-api.ts:setMachinePassword':               ['dev-api'],
  'machines-api.ts:checkMachine':                     ['dev-api'],
  'machines-api.ts:useKeyOnMachine':                  ['dev-api'],
  'machines-api.ts:removeMachine':                    ['dev-api'],
  'machines-api.ts:addMachineWorkspace':              ['dev-api'],
  'machines-api.ts:removeMachineWorkspace':           ['dev-api'],
  'machines-api.ts:addMachineTerminal':               ['dev-api'],
  'machines-api.ts:renameMachineTerminal':            ['dev-api'],
  'machines-api.ts:removeMachineTerminal':            ['dev-api'],
  // Live hooks phase 2: private hooks CRUD, enable/disable, restore, status, workspace, and cluster toggle.
  'api-hooks.ts:putMyHook':                           ['dev-api'],
  'api-hooks.ts:deleteMyHook':                        ['dev-api'],
  'api-hooks.ts:setMyHookEnabled':                    ['dev-api'],
  'api-hooks.ts:restoreMyHookVersion':                ['dev-api'],
  'api-hooks.ts:reportMyHookStatus':                  ['dev-api'],
  'api-hooks.ts:openMyHooksWorkspace':                ['dev-api'],
  'api-hooks.ts:setClusterHooksEnabled':              ['dev-api'],
  'install-remove.ts:extension':                      ['removal'],
  'install-remove.ts:folders':                        ['removal'],
  'install-remove.ts:record':                         ['removal'],
  'install-remove.ts:tokens':                         ['removal'],
  'install-setup.ts:ensureNamespace':                 ['install'],
  'install-setup.ts:markSetupDone':                   ['install'],
  'install-setup.ts:patchMarker':                     ['install'],
  'install-setup.ts:runClusterCheck':                 ['install'],
  'apps.ts:createWorkspaceInstance':                  ['apps-plus'],
  'apps.ts:deleteInstance':                           ['aggregator', 'fallback'],
  'apps.ts:deleteWorkspaceInstance':                  ['aggregator', 'fallback'],
  'apps.ts:ensureCleanupFinalizer':                   ['fallback'],
  'apps.ts:ensureDefaultApp':                         ['install'],
  'apps.ts:removeInstallation':                       ['aggregator'],
  'apps.ts:stampRendered':                            ['reconciler'],
  'automations.ts:pollNow':                           ['dev-api'],
  'automations.ts:setMutes':                          ['dev-api'],
  'automations.ts:setTeam':                           ['dev-api'],
  'automations.ts:stopRun':                           ['dev-api'],
  'certs.ts:ensureCertController':                    ['install'],
  'certs.ts:ensureOn':                                ['install'],
  'components/BuilderPanel.vue:createApp':            ['apps-plus'],
  'components/BuilderPanel.vue:save':                 ['apps-plus'],
  // Multi-user P4.9: start the caller's own browser pod (POST /me/browser/start) before GitHub sign-in.
  'components/GithubSignin.vue:ensureBrowserReady':       ['dev-api'],
  // Hook Primitives v1.2: start the caller's own browser pod before signing into a hook's session.
  'components/SessionSigninModal.vue:ensureBrowserReady': ['dev-api'],
  // Onboarding P3's asks: a check from the cluster and the browser's sign-out through dev-api, the fork through
  // dev-api's GitHub writes, an address only an administrator sets, and a token Dev made revoked as its person.
  'claude-connect.ts:saveClaudeConnection':          ['dev-api'],
  'connect.ts:checkAws':                              ['rancher-credential'],
  'connect.ts:checkFromCluster':                      ['dev-api'],
  'connect.ts:forgetAwsCredential':                   ['rancher-credential'],
  'connect.ts:confirmAuthor':                         ['dev-api'],
  // The first fix's fork, made without an ask since 2026-11-30 (one GitHub ask, the token's), by the same dev-api write.
  'connect.ts:requireAuthor':                         ['dev-api'],
  'connect.ts:revokeMadeToken':                       ['norman'],
  'connect.ts:saveClusterSetting':                    ['admin-choice'],
  'connect.ts:signOutBrowser':                        ['dev-api'],
  'conversations.ts:createConversation':              ['dev-api'],
  'conversations.ts:forkConversation':                ['dev-api'],
  'conversations.ts:pressConversationKeys':           ['dev-api'],
  'conversations.ts:refreshConversations':            ['dev-api'],
  // A tab's Stop the agent and Close (W6, 2026-12-01): POST /conversations/{id}/rest.
  'conversations.ts:restConversation':                ['dev-api'],
  'conversations.ts:setConversationThinking':         ['dev-api'],
  'conversations.ts:startConversationPane':           ['dev-api'],
  'conversations.ts:typeIntoConversation':            ['dev-api'],
  'conversations.ts:writeConversationImage':          ['dev-api'],
  'credential.ts:mintToken':                          ['norman'],
  'credential.ts:revokeOthers':                       ['norman'],
  // Since multi-user P3.13 (R2) dev-api's PUT /me/agent-credential is the sole writer.
  'credential.ts:writeSecret':                        ['dev-api'],
  'ensure.ts:replaceIfStale':                         ['install'],
  'github-store.ts:markReady':                        ['dev-api'],
  'github-store.ts:refreshGithub':                    ['dev-api'],
  'github-store.ts:setBoardStatus':                   ['dev-api'],
  'github-store.ts:writeGithub':                      ['dev-api'],
  'github.ts:assignToMe':                             ['dev-api'],
  'github.ts:describePr':                             ['dev-api'],
  'github.ts:refreshMyWorkQueue':                     ['dev-api'],
  'github.ts:removeReviewers':                        ['dev-api'],
  'github.ts:requestReviewers':                       ['dev-api'],
  'github.ts:rerunFailed':                            ['dev-api'],
  // Hook Primitives v1.2: hook events and session asks (POST /me/hook-events, POST/DELETE /me/session-asks).
  'api-hooks.ts:pullMyHooksRepo':                     ['dev-api'],
  'api-hooks.ts:pushMyHooksRepo':                     ['dev-api'],
  'api-hooks.ts:saveMyHooksRepo':                     ['dev-api'],
  'hooks/api-adapter.ts:clear':                       ['dev-api'],
  'hooks/api-adapter.ts:emit':                        ['dev-api'],
  'hooks/api-adapter.ts:raiseSessionAsk':             ['dev-api'],
  'inbox.ts:dismissInboxItem':                        ['dev-api'],
  'jira.ts:amendJiraRecommendation':                  ['dev-api'],
  'jira.ts:attachToJira':                             ['dev-api'],
  'jira.ts:dismissJiraRecommendation':                ['dev-api'],
  'jira.ts:jiraApply':                                ['dev-api'],
  // Live dev Phase 3, decision A: the live UIPlugin, created by a person's tab through Steve, never by dev-api.
  'live-feed.ts:createLivePlugin':                    ['install'],
  'models/appsplus.io.app.js:save':                   ['apps-plus'],
  'models/appsplus.io.appinstance.js:applyClusterDocument': ['reconciler'],
  'models/appsplus.io.appinstance.js:pruneBundles':   ['reconciler'],
  'models/appsplus.io.appinstance.js:save':           ['apps-plus'],
  'models/appsplus.io.appinstance.js:writeBundle':    ['reconciler'],
  'pod.ts:createIfAbsent':                            ['install'],
  'pod.ts:ensureAgentCredentialPolicy':               ['install'],
  'prefs.ts:patchPrefs':                              ['dev-api'],
  'previews.ts:mintShareToken':                       ['norman'],
  'previews.ts:rebuildPreview':                       ['downstream'],
  'previews.ts:retargetPreview':                      ['apps-plus'],
  'rancher-master.ts:controlRancherMaster':           ['downstream'],
  'rancher-master.ts:installRancherMaster':           ['apps-plus', 'dev-api'],
  'rancher-master.ts:removeRancherMaster':            ['dev-api'],
  'ranchers.ts:createRancherInstance':                ['apps-plus'],
  'ranchers.ts:deleteRancherInstance':                ['aggregator', 'fallback'],
  'ranchers.ts:ensureRancherHosts':                   ['reconciler'],
  'ranchers.ts:storeAgentBearer':                     ['aggregator'],
  'ranchers.ts:storeAgentBearerViaSteve':             ['fallback'],
  // Live dev Phase 5c: the install hand-off, as the person through Steve: the claim and its record, the ClusterRepo's
  // refresh and the catalog's upgrade, install-local.sh's loop in the page (decisions 5 and 9).
  'release-install.ts:askUpgrade':                    ['install'],
  'release-install.ts:refreshChartRepo':              ['install'],
  // Multi-user P3.12: going back scales the agents phase 3 started to 0 before the upgrade.
  'release-install.ts:stopAgentsBefore':              ['install'],
  'release-install.ts:writeReleaseRecord':            ['install'],
  'reviews.ts:addComment':                            ['dev-api'],
  'reviews.ts:approveAndMerge':                       ['dev-api'],
  'reviews.ts:approvePr':                             ['dev-api'],
  'reviews.ts:approveWithNothing':                    ['dev-api'],
  'reviews.ts:closeDependabotReview':                 ['dev-api'],
  'reviews.ts:commentOnPr':                           ['dev-api'],
  'reviews.ts:deleteComment':                         ['dev-api'],
  'reviews.ts:deleteReviewComment':                   ['dev-api'],
  'reviews.ts:discardReplyDraft':                     ['dev-api'],
  'reviews.ts:editReviewComment':                     ['dev-api'],
  'reviews.ts:mergePr':                               ['dev-api'],
  'reviews.ts:refreshDependabotReview':               ['dev-api'],
  'reviews.ts:replyToComment':                        ['dev-api'],
  'reviews.ts:setReviewRun':                          ['dev-api'],
  'reviews.ts:startDependabotReview':                 ['dev-api'],
  'reviews.ts:startJiraTriage':                       ['dev-api'],
  'reviews.ts:submitReview':                          ['dev-api'],
  'reviews.ts:updateComment':                         ['dev-api'],
  'reviews.ts:updateReplyDraft':                      ['dev-api'],
  'reviews.ts:markReplyDraft':                        ['dev-api'],
  'reviews.ts:sendReplyDrafts':                       ['dev-api'],
  'reviews.ts:rerunPrCi':                             ['dev-api'],
  'comment-style.ts:saveCommentStyle':                ['dev-api'],
  'launch-defaults.ts:saveAgentDefaults':             ['dev-api'],
  'skills.ts:resetPromptTemplate':                    ['dev-api'],
  // Multi-user P4.7: cluster settings patched through dev-api (PATCH /settings).
  'settings-source.ts:patchDevSettings':              ['dev-api'],
  'skills.ts:resetSkill':                             ['dev-api'],
  'skills.ts:savePromptTemplate':                     ['dev-api'],
  'skills.ts:saveSkill':                              ['dev-api'],
  'strata/api.ts:addLineLabel':                       ['dev-api'],
  'strata/api.ts:addNoteLabel':                       ['dev-api'],
  'strata/api.ts:backupNow':                          ['dev-api'],
  'strata/api.ts:keepLocal':                          ['dev-api'],
  'strata/api.ts:createLabel':                        ['dev-api'],
  'strata/api.ts:createNote':                         ['dev-api'],
  'strata/api.ts:deleteImage':                        ['dev-api'],
  'strata/api.ts:deleteLabel':                        ['dev-api'],
  'strata/api.ts:deleteNote':                         ['dev-api'],
  'strata/api.ts:removeLineLabel':                    ['dev-api'],
  'strata/api.ts:removeNoteLabel':                    ['dev-api'],
  'strata/api.ts:restoreNote':                        ['dev-api'],
  'strata/api.ts:updateLabel':                        ['dev-api'],
  'strata/api.ts:updateNote':                         ['dev-api'],
  'strata/api.ts:uploadImage':                        ['dev-api'],
  'tools.ts:adminStopUserTool':                       ['dev-api'],
  'tools.ts:removeWorkspaceTool':                     ['dev-api'],
  'tools.ts:renewTool':                               ['dev-api'],
  'tools.ts:startTool':                               ['dev-api'],
  'tools.ts:stopTool':                                ['dev-api'],
  'ui-aggregator.ts:scaleWorkspace':                  ['aggregator'],
  'vpn.ts:vpnDismiss':                                ['dev-api'],
  'github-signin.ts:githubSigninDismiss':             ['dev-api'],
  'github-signin.ts:githubSigninLogin':               ['dev-api'],
  'github-signin.ts:githubSigninOtp':                 ['dev-api'],
  'github-signin.ts:githubSigninCancel':              ['dev-api'],
  'browser-contexts.ts:browserContextClose':          ['dev-api'],
  'browser-contexts.ts:browserTabClose':              ['dev-api'],
  'api-hooks.ts:adminSetPersonHookEnabled':           ['dev-api'],
  'api-hooks.ts:adminSetPersonAllHooksEnabled':       ['dev-api'],
  'vpn.ts:vpnLogin':                                  ['dev-api'],
  'vpn.ts:vpnLogout':                                 ['dev-api'],
  'workspace-service.ts:deepenReviewVia':             ['dev-api'],
  'workspace-service.ts:deleteWorkspaceVia':          ['dev-api'],
  'workspace-service.ts:handRancherToken':            ['dev-api'],
  'workspace-service.ts:mintRancherToken':            ['norman', 'dev-api'],
  'workspace-service.ts:prepareWorkspaceNow':         ['dev-api'],
  'workspace-service.ts:requestWorkspace':            ['dev-api'],
  'workspace-service.ts:retrySetup':                  ['dev-api'],
  'workspace-service.ts:setWorkspaceRoleVia':         ['dev-api'],
  'workspace-service.ts:setWorkspaceRunningVia':      ['dev-api'],
  'workspace-status.ts:serverRefresh':                ['dev-api'],
  'workspace-status.ts:writeStage':                   ['dev-api'],
  'workspace-tools.ts:startBuilder':                  ['trusted-code'],
};
