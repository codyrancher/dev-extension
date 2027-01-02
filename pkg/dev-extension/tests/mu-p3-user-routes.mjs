// Multi-user phase 3, N=44 (phase3-checks.md): every dev-api route the page and the drawer call, for a person who is not
// an administrator to be let through (`own`: moved to `p:me`, the caller's own) or kept from (`admin`: the page does not
// call it for them, or takes the refusal quietly). B lists; A decides; the test that holds it is A's, with B.
//
// One entry per method and path shape, `{x}` for a segment the page fills in. `from` is where the page makes the call:
// `file:function`, with `(hub)` for a subscription on the event socket, which dev-api judges as a GET by the
// subscriber. `now` is the route's class at 123abe878f (route-guard.mjs; a path no table serves is `p`), and `where`
// the surfaces the calls are on. Made by a scan of the page's modules (string and template literals matched against
// server.mjs's two tables, the path builders prPath and conversationPath, pod-state.ts's agents-api paths, strata's
// call(), and the socket), then read by hand.
export const MU_P3_USER_ROUTES = [
  {
    call: 'POST /system/adopt', now: 'a', where: 'Cluster setup', decision: 'admin',
    from: ['install-setup.ts:adoptInstaller', 'install-setup.ts:markSetupDone'],
  },
  {
    call: 'GET /', now: 'h', where: 'Settings and setup', decision: 'own',
    from: ['release-updates.ts:readOnce'],
  },
  {
    call: 'GET /actions', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['actions-store.ts:loadActions'],
  },
  {
    call: 'PUT /actions', now: 'a', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'admin',
    from: ['actions-store.ts:saveActions'],
  },
  {
    call: 'GET /agent-defaults/choices', now: 'p', where: 'Settings and setup', decision: 'own',
    from: ['launch-defaults.ts:readAgentChoices'],
  },
  {
    call: 'GET /agent-seed/rollout', now: 'p', where: 'Skills', decision: 'own',
    from: ['skills.ts:seedRolledOut (hub)'],
  },
  {
    call: 'GET /agents/conversations', now: 'p', where: 'Cluster setup', decision: 'own',
    // Whether anyone is using the shared browser before its pod is replaced (the Workbench's, 2026-12-15).
    from: ['api-bootstrap.ts:ensureGithubBrowserCurrent'],
  },
  {
    call: 'GET /agents-api/chat', now: 'p', where: 'drawer and conversations', decision: 'own',
    from: ['chat-conversation.ts:readChat'],
  },
  {
    call: 'GET /agents-api/commands', now: 'p', where: 'drawer and conversations', decision: 'own',
    from: ['chat-conversation.ts:runRead'],
  },
  {
    call: 'GET /agents-api/earlier', now: 'p', where: 'drawer and conversations', decision: 'own',
    from: ['chat-conversation.ts:runRead'],
  },
  {
    call: 'GET /agents-api/options', now: 'p', where: 'drawer and conversations', decision: 'own',
    from: ['chat-conversation.ts:runRead'],
  },
  {
    call: 'GET /agents-api/origins', now: 'p', where: 'drawer and conversations', decision: 'own',
    from: ['agent.ts:sessionOrigins'],
  },
  {
    call: 'GET /agents-api/project-sessions', now: 'p', where: 'drawer and conversations', decision: 'own',
    from: ['agent.ts:sessionList'],
  },
  {
    call: 'GET /agents-api/report', now: 'p', where: 'drawer and conversations', decision: 'own',
    from: ['conversations.ts:latestAgentReport'],
  },
  {
    call: 'GET /agents-api/sessions', now: 'p', where: 'drawer and conversations', decision: 'own',
    from: ['agent.ts:sessionList'],
  },
  {
    call: 'GET /agents-api/stream', now: 'p', where: 'drawer and conversations', decision: 'own',
    from: ['pod-state.ts:open'],
  },
  {
    call: 'GET /agents-api/thinking', now: 'p', where: 'drawer and conversations', decision: 'own',
    from: ['chat-conversation.ts:runRead'],
  },
  {
    call: 'GET /assistant', now: 'p', where: 'drawer and conversations', decision: 'own',
    from: ['assistant.ts:followAssistant (hub)'],
  },
  {
    call: 'PUT /automations/{x}', now: 'p', where: 'Agents (automations)', decision: 'own',
    from: ['agent-defs.ts:defsPlace'],
  },
  {
    call: 'PUT /automations/{x}/{x}', now: 'p:auto1', where: 'Agents (automations)', decision: 'own',
    from: ['agent-defs.ts:defsPlace', 'automations.ts:runPath'],
  },
  {
    call: 'GET /automations/{x}/runs', now: 'p', where: 'Agents (automations)', decision: 'own',
    from: ['agent-defs.ts:listRuns'],
  },
  {
    call: 'GET /automations/defs', now: 'p', where: 'Agents (automations)', decision: 'own',
    from: ['components/automations/AutomationsTab.vue:mounted (hub)'],
  },
  {
    call: 'GET /automations/events', now: 'p', where: 'Agents (automations)', decision: 'own',
    from: ['automations.ts:readEventNames', 'automations.ts:recentEvents', 'components/automations/EventsTab.vue:mounted (hub)', 'components/automations/SourcesTab.vue:mounted (hub)'],
  },
  {
    call: 'GET /automations/events/{x}', now: 'p', where: 'Agents (automations)', decision: 'own',
    from: ['automations.ts:readEvent'],
  },
  {
    call: 'POST /automations/events/poll', now: 'p', where: 'Agents (automations)', decision: 'own',
    from: ['automations.ts:pollNow'],
  },
  {
    call: 'PUT /automations/mutes', now: 'p', where: 'Agents (automations)', decision: 'own',
    from: ['automations.ts:setMutes'],
  },
  {
    call: 'GET /automations/status', now: 'p', where: 'Agents (automations)', decision: 'own',
    from: ['components/automations/AutomationsTab.vue:mounted (hub)'],
  },
  {
    call: 'GET /automations/team', now: 'p', where: 'Agents (automations)', decision: 'own',
    from: ['automations.ts:readTeam'],
  },
  {
    call: 'PUT /automations/team', now: 'p', where: 'Agents (automations)', decision: 'own',
    from: ['automations.ts:setTeam'],
  },
  {
    call: 'GET /browser/contexts', now: 'p:me', where: 'Tools and Ranchers; Cluster setup', decision: 'own',
    from: ['pages/Tools.vue:browserPhase', 'pages/Tools.vue:browserStarting', 'pages/Tools.vue:mounted (hub)', 'api-bootstrap.ts:ensureGithubBrowserCurrent'],
  },
  {
    call: 'DELETE /browser/contexts/{x}', now: 'p:ws1', where: 'Tools and Ranchers', decision: 'own',
    from: ['browser-contexts.ts:browserContextClose'],
  },
  {
    call: 'DELETE /browser/tabs/{x}', now: 'p:me', where: 'Tools and Ranchers', decision: 'own',
    from: ['browser-contexts.ts:browserTabClose'],
  },
  {
    call: 'GET /claude/connection', now: 'a', where: 'Settings and setup', decision: 'admin',
    from: ['claude-connect.ts:readClaudeConnection'],
  },
  {
    call: 'POST /claude/connection', now: 'a', where: 'Settings and setup', decision: 'admin',
    from: ['claude-connect.ts:saveClaudeConnection'],
  },
  {
    call: 'GET /comment-style', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['comment-style.ts:readCommentStyle'],
  },
  {
    call: 'PUT /comment-style', now: 'a', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'admin',
    // The agents alone since Settings' editor for it went.
    from: [],
  },
  {
    call: 'POST /connections/check', now: 'p', where: 'Settings and setup', decision: 'own',
    from: ['connect.ts:checkFromCluster'],
  },
  {
    call: 'GET /conversations', now: 'p:me', where: 'drawer and conversations; Settings and setup', decision: 'own',
    from: ['conversations.ts:readConversations', 'conversations.ts:conversationsCurrent', 'conversations.ts:heardConversations', 'release-updates.ts:countRunningConversations'],
  },
  {
    call: 'POST /conversations', now: 'p:me', where: 'drawer and conversations', decision: 'own',
    from: ['conversations.ts:createConversation'],
  },
  {
    call: 'DELETE /conversations/{x}', now: 'p:conv1', where: 'drawer and conversations', decision: 'own',
    from: ['agent.ts:endAgentSession'],
  },
  {
    call: 'PATCH /conversations/{x}', now: 'p:conv1', where: 'drawer and conversations', decision: 'own',
    from: ['agent.ts:renameAgentSession'],
  },
  {
    call: 'GET /conversations/{x}/chat', now: 'p:conv1', where: 'drawer and conversations', decision: 'own',
    from: ['conversations.ts:conversationSocketUrl'],
  },
  {
    call: 'POST /conversations/{x}/context', now: 'p:conv1', where: 'drawer and conversations', decision: 'own',
    from: ['agent.ts:stageSessionContext'],
  },
  {
    call: 'POST /conversations/{x}/fork', now: 'p:conv1', where: 'drawer and conversations', decision: 'own',
    from: ['agent.ts:forkAgentSession', 'conversations.ts:forkConversation'],
  },
  {
    call: 'POST /conversations/{x}/image', now: 'p:conv1', where: 'drawer and conversations', decision: 'own',
    from: ['conversations.ts:writeConversationImage'],
  },
  {
    call: 'POST /conversations/{x}/keys', now: 'p:conv1', where: 'drawer and conversations', decision: 'own',
    from: ['conversations.ts:pressConversationKeys'],
  },
  {
    call: 'POST /conversations/{x}/queue', now: 'p:conv1', where: 'drawer and conversations', decision: 'own',
    from: ['agent.ts:queueSessionPrompt'],
  },
  {
    call: 'GET /conversations/{x}/read', now: 'p:conv1', where: 'drawer and conversations', decision: 'own',
    from: ['conversations.ts:readConversationPlace'],
  },
  {
    call: 'POST /conversations/{x}/rest', now: 'p:conv1', where: 'drawer and conversations', decision: 'own',
    from: ['conversations.ts:restConversation'],
  },
  {
    call: 'GET /conversations/{x}/screen', now: 'p:conv1', where: 'drawer and conversations', decision: 'own',
    from: ['agent.ts:sessionPane'],
  },
  {
    call: 'POST /conversations/{x}/start', now: 'p:conv1', where: 'drawer and conversations', decision: 'own',
    from: ['conversations.ts:startInLine'],
  },
  {
    call: 'GET /conversations/{x}/terminal', now: 'p:conv1', where: 'drawer and conversations', decision: 'own',
    from: ['conversations.ts:conversationSocketUrl'],
  },
  {
    call: 'POST /conversations/{x}/thinking', now: 'p:conv1', where: 'drawer and conversations', decision: 'own',
    from: ['conversations.ts:setConversationThinking'],
  },
  {
    call: 'POST /conversations/{x}/type', now: 'p:conv1', where: 'drawer and conversations', decision: 'own',
    from: ['conversations.ts:typeIntoConversation'],
  },
  {
    call: 'POST /conversations/refresh', now: 'p', where: 'drawer and conversations', decision: 'own',
    from: ['conversations.ts:refreshConversations'],
  },
  {
    call: 'GET /events', now: 'p', where: 'every page: the event socket', decision: 'own',
    from: ['events.ts:endpoint'],
  },
  {
    call: 'GET /events/stream', now: 'p', where: 'every page: the event socket', decision: 'own',
    from: ['events.ts:endpoint'],
  },
  {
    call: 'GET /github/collaborators', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['github.ts:collaboratorIdentities', 'github.ts:reviewerPool'],
  },
  {
    call: 'GET /github/issues', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['github.ts:issuesByNumberRead'],
  },
  {
    call: 'GET /github/items', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    // No page's since 2026-12-27; one opened before then still calls it.
    from: ['github-store.ts:watchGithubLines (hub)'],
  },
  {
    call: 'GET /github/project-view', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['components/home/widgets/NextUpWidget.vue:importView'],
  },
  {
    call: 'GET /github/read', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs; Strata', decision: 'own',
    from: ['github.ts:githubReadNow', 'strata/api.ts:checkBackupRepo'],
  },
  {
    call: 'POST /github/refresh', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    // No page's since 2026-12-27; one opened before then still calls it.
    from: ['github-store.ts:refreshGithub'],
  },
  {
    call: 'GET /github/releases', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['github.ts:rancherReleases'],
  },
  {
    call: 'GET /github/session', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs; Settings and setup', decision: 'own',
    from: ['reviews.ts:githubBrowserSession', 'setup-status.ts:credentialMissingNow'],
  },
  {
    call: 'GET /github/signin', now: 'p:me', where: 'Settings and setup; the bell; every page: DevShell; Tools and Ranchers; My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['browser-start.ts:startPersonBrowser', 'components/connect/ConnectionsSection.vue:load', 'components/connect/ConnectionsSection.vue:readBrowserSession', 'inbox.ts:followBrowserSignin (hub)', 'pages/Tools.vue:browserPhase', 'pages/Tools.vue:browserStarting', 'pages/Tools.vue:mounted (hub)', 'pages/Tools.vue:signInBrowser', 'reviews.ts:api'],
  },
  {
    call: 'POST /github/signin/cancel', now: 'p:me', where: 'Settings and setup', decision: 'own',
    from: ['github-signin.ts:githubSigninCancel'],
  },
  {
    call: 'POST /github/signin/dismiss', now: 'p:me', where: 'Settings and setup', decision: 'own',
    from: ['github-signin.ts:githubSigninDismiss'],
  },
  {
    call: 'POST /github/signin/login', now: 'p:me', where: 'Settings and setup', decision: 'own',
    from: ['github-signin.ts:githubSigninLogin'],
  },
  {
    call: 'POST /github/signin/otp', now: 'p:me', where: 'Settings and setup', decision: 'own',
    from: ['github-signin.ts:githubSigninOtp'],
  },
  {
    call: 'POST /github/signin/signout', now: 'p:me', where: 'Settings and setup', decision: 'own',
    from: ['connect.ts:signOutBrowser'],
  },
  {
    call: 'GET /github/users', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['github.ts:searchGithubUsers'],
  },
  {
    call: 'GET /github/viewer', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['github.ts:githubLogin'],
  },
  {
    call: 'POST /github/write', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['github-store.ts:markReady', 'github-store.ts:setBoardStatus', 'github-store.ts:writeGithub'],
  },
  {
    call: 'GET /housekeeping', now: 'a', where: 'install', decision: 'admin',
    from: ['api-workspaces.ts:runHousekeepingFallback'],
  },
  {
    call: 'GET /jira/rest/{x}', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    // The agents' skills alone since 2026-12-27.
    from: [],
  },
  {
    call: 'GET /live', now: 'a', where: 'every page: load; Live dev; the sidebar, Workspaces and a workspace; the bell; Settings and setup', decision: 'admin',
    from: ['api-bootstrap.ts:probeDevApiHealth', 'components/LiveMenu.vue:workspaceTo (hub)', 'components/LiveTourRow.vue:row (hub)', 'inbox.ts:follow (hub)', 'live-feed.ts:followAsLiveTab (hub)', 'live-feed.ts:followSlot (hub)', 'release-notice.ts:look', 'release-updates.ts:watchUpdates (hub)'],
  },
  {
    call: 'GET /me', now: 'p:me', where: 'every page: load', decision: 'own',
    from: ['api.ts:personDocPlace', 'api.ts:readMe'],
  },
  {
    call: 'GET /me/agent', now: 'p:me', where: 'drawer and conversations', decision: 'own',
    from: ['agent-now.ts:readAgent', 'credential.ts:agentAdoptedHere'],
  },
  {
    call: 'GET /me/token-ends', now: 'p:me', where: 'the bell, Settings and every page', decision: 'own',
    from: ['connect.ts:readTokenEnds', 'inbox.ts:follow (hub)', 'workspace-service.ts:renewRancherToken'],
  },
  {
    call: 'PUT /me/agent-credential', now: 'p:me', where: 'drawer and conversations', decision: 'own',
    from: ['credential.ts:writeSecret'],
  },
  {
    call: 'GET /me/agent-defaults', now: 'p', where: 'Settings and setup', decision: 'own',
    from: ['launch-defaults.ts:readAgentDefaults'],
  },
  {
    call: 'PUT /me/agent-defaults', now: 'p', where: 'Settings and setup', decision: 'own',
    from: ['launch-defaults.ts:saveAgentDefaults'],
  },
  {
    call: 'POST /me/agent/{x}', now: 'p:me', where: 'drawer and conversations', decision: 'own',
    from: ['agent-now.ts:agentPress'],
  },
  {
    call: 'PATCH /me/secrets', now: 'p', where: 'Settings and setup', decision: 'own',
    from: ['api.ts:saveSecrets'],
  },
  {
    call: 'GET /me/usage', now: 'p:me', where: 'the footer\'s usage; drawer and conversations', decision: 'own',
    from: ['agent-signin.ts:signinHealthRead', 'components/UsageMeters.vue:mounted', 'components/UsageMeters.vue:mounted (hub)', 'setup-status.ts:watchHealth', 'setup-status.ts:watchHealth (hub)'],
  },
  {
    call: 'GET /my-work/dependabot', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['reviews.ts:dependabotData'],
  },
  {
    call: 'GET /my-work/dependabot/reviews', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['reviews.ts:dependabotReviews'],
  },
  {
    call: 'DELETE /my-work/dependabot/reviews/{x}', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['reviews.ts:closeDependabotReview'],
  },
  {
    call: 'PUT /my-work/dependabot/reviews/{x}', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['reviews.ts:refreshDependabotReview', 'reviews.ts:startDependabotReview'],
  },
  {
    call: 'GET /my-work/gh-asset', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['reviews.ts:ghAssetUrl'],
  },
  {
    call: 'POST /my-work/jira/{x}/apply', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['jira.ts:jiraApply'],
  },
  {
    call: 'POST /my-work/jira/{x}/attach', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    // The agents' skills alone since 2026-12-27.
    from: [],
  },
  {
    call: 'GET /my-work/jira/{x}/detail', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['jira.ts:jiraDetail'],
  },
  {
    call: 'GET /my-work/jira/{x}/options', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['jira.ts:jiraOptions'],
  },
  {
    call: 'GET /my-work/jira/{x}/recommendation', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['jira.ts:jiraProposal'],
  },
  {
    call: 'PUT /my-work/jira/{x}/recommendation', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['jira.ts:amendJiraRecommendation'],
  },
  {
    call: 'POST /my-work/jira/{x}/recommendation/dismiss', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['jira.ts:dismissJiraRecommendation'],
  },
  {
    call: 'GET /my-work/jira/{x}/run/{x}', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    // The agents' skills alone since 2026-12-27.
    from: [],
  },
  {
    call: 'GET /my-work/jira/changes', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    // The agents' skills alone since 2026-12-27.
    from: [],
  },
  {
    call: 'GET /my-work/jira/queue', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['jira.ts:jiraQueue', 'jira.ts:watchJiraQueue (hub)'],
  },
  {
    call: 'GET /my-work/pr/{x}/{x}/{x}', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['home/next-up-data.ts:readContext'],
  },
  {
    call: 'GET /my-work/pr/{x}/{x}/{x}/ci', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['reviews.ts:ciFailures'],
  },
  {
    call: 'GET /my-work/pr/{x}/{x}/{x}/ci/{x}', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['reviews.ts:ciFailureDetail'],
  },
  {
    call: 'POST /my-work/pr/{x}/{x}/{x}/ci/rerun', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['reviews.ts:rerunPrCi'],
  },
  {
    call: 'GET /my-work/pr/{x}/{x}/{x}/ci/verdict', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['reviews.ts:ciVerdict'],
  },
  {
    call: 'GET /my-work/pr/{x}/{x}/{x}/comments', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['reviews.ts:listComments'],
  },
  {
    call: 'POST /my-work/pr/{x}/{x}/{x}/comments', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['reviews.ts:addComment'],
  },
  {
    call: 'DELETE /my-work/pr/{x}/{x}/{x}/comments/{x}', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['reviews.ts:deleteComment'],
  },
  {
    call: 'PUT /my-work/pr/{x}/{x}/{x}/comments/{x}', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['reviews.ts:updateComment'],
  },
  {
    call: 'GET /my-work/pr/{x}/{x}/{x}/commits-diff', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['reviews.ts:commitsDiff'],
  },
  {
    call: 'GET /my-work/pr/{x}/{x}/{x}/file', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['reviews.ts:prFile'],
  },
  {
    call: 'DELETE /my-work/pr/{x}/{x}/{x}/reply-drafts/{x}', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['reviews.ts:discardReplyDraft'],
  },
  {
    call: 'PUT /my-work/pr/{x}/{x}/{x}/reply-drafts/{x}', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['reviews.ts:markReplyDraft', 'reviews.ts:updateReplyDraft'],
  },
  {
    call: 'POST /my-work/pr/{x}/{x}/{x}/reply-drafts/send', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['reviews.ts:sendReplyDrafts'],
  },
  {
    call: 'GET /my-work/pr/{x}/{x}/{x}/review-run', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['reviews.ts:reviewRun'],
  },
  {
    call: 'POST /my-work/pr/{x}/{x}/{x}/review-run', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['reviews.ts:setReviewRun'],
  },
  {
    call: 'GET /my-work/pr/{x}/{x}/{x}/review-scope', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['reviews.ts:reviewScope'],
  },
  {
    call: 'POST /my-work/pr/{x}/{x}/{x}/review/submit', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['reviews.ts:submitReview'],
  },
  {
    call: 'GET /my-work/pr/{x}/{x}/{x}/threads', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['reviews.ts:prThreads'],
  },
  {
    call: 'GET /my-work/pr/{x}/artifact', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['reviews.ts:artifactUrl'],
  },
  {
    call: 'GET /my-work/queue', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['github.ts:readMyWorkQueue', 'github.ts:refreshMyWorkQueue', 'github.ts:watchMyWorkQueue (hub)'],
  },
  {
    call: 'POST /my-work/queue/refresh', now: 'p', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['github.ts:refreshMyWorkQueue'],
  },
  {
    call: 'GET /prefs/{x}', now: 'p:prefs1', where: 'every page: the person\'s preferences', decision: 'own',
    from: ['prefs.ts:follow (hub)', 'prefs.ts:readPrefs'],
  },
  {
    call: 'PATCH /prefs/{x}', now: 'p:prefs1', where: 'every page: the person\'s preferences', decision: 'own',
    from: ['prefs.ts:patchPrefs'],
  },
  {
    call: 'GET /prefs/{x}/layout', now: 'p:prefs1', where: 'My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['home/layout-source.ts:watchLayout'],
  },
  {
    call: 'GET /prompts', now: 'p', where: 'Skills', decision: 'own',
    from: ['skills.ts:readPrompts'],
  },
  {
    call: 'DELETE /prompts/{x}', now: 'a', where: 'Skills', decision: 'admin',
    from: ['skills.ts:resetPromptTemplate'],
  },
  {
    call: 'PUT /prompts/{x}', now: 'a', where: 'Skills', decision: 'admin',
    // An older page's alone since the prompts moved to the action registry.
    from: [],
  },
  {
    call: 'DELETE /rancher-master', now: 'a', where: 'Tools and Ranchers', decision: 'admin',
    from: ['rancher-master.ts:removeRancherMaster'],
  },
  {
    call: 'GET /rancher-master', now: 'p', where: 'Tools and Ranchers', decision: 'own',
    from: ['rancher-master.ts:readRancherMaster'],
  },
  {
    call: 'PUT /rancher-master', now: 'a', where: 'Tools and Ranchers', decision: 'admin',
    from: ['rancher-master.ts:installRancherMaster'],
  },
  {
    call: 'GET /rancher/image', now: 'p', where: 'Tools and Ranchers', decision: 'own',
    from: ['ranchers.ts:checkRancherTag'],
  },
  {
    call: 'GET /rancher/versions', now: 'p', where: 'Tools and Ranchers', decision: 'own',
    from: ['ranchers.ts:rancherVersionsFor'],
  },
  {
    call: 'GET /registrar', now: 'p', where: 'the sidebar, Workspaces and a workspace; every page: the event socket; My Work, Next up and a workspace\'s PR tabs', decision: 'own',
    from: ['api-workspaces.ts:readRegistrarDoc', 'components/DevSidebar.vue:mounted (hub)', 'events.ts:AGGREGATED_READS (hub)', 'home/home-data.ts:workspacesSource (hub)', 'pages/WorkspaceDetail.vue:mounted (hub)', 'pages/WorkspacesPage.vue:mounted (hub)'],
  },
  {
    call: 'GET /releases', now: 'p', where: 'Releases', decision: 'own',
    from: ['pages/Releases.vue:load'],
  },
  {
    call: 'GET /secrets/asks', now: 'p', where: 'the bell', decision: 'own',
    from: ['inbox.ts:follow (hub)'],
  },
  {
    call: 'GET /skills', now: 'p', where: 'Skills', decision: 'own',
    from: ['skills.ts:listSkills'],
  },
  {
    call: 'GET /skills/{x}', now: 'p', where: 'Skills', decision: 'own',
    from: ['skills.ts:readSkill', 'skills.ts:saveSkill'],
  },
  {
    call: 'POST /skills/{x}/reset', now: 'a', where: 'Skills', decision: 'admin',
    from: ['skills.ts:resetSkill'],
  },
  {
    call: 'GET /strata/backup', now: 'p', where: 'Strata', decision: 'own',
    from: ['strata/api.ts:api.getBackup'],
  },
  {
    call: 'POST /strata/backup', now: 'p', where: 'Strata', decision: 'own',
    from: ['strata/api.ts:backupNow', 'strata/api.ts:keepLocal'],
  },
  {
    call: 'DELETE /strata/images/{x}', now: 'p', where: 'Strata', decision: 'own',
    from: ['strata/api.ts:api.deleteImage'],
  },
  {
    call: 'GET /strata/images/{x}', now: 'p', where: 'Strata', decision: 'own',
    from: ['strata/api.ts:imageSrc'],
  },
  {
    call: 'GET /strata/labels', now: 'p', where: 'Strata', decision: 'own',
    from: ['strata/api.ts:api.getLabels'],
  },
  {
    call: 'POST /strata/labels', now: 'p', where: 'Strata', decision: 'own',
    from: ['strata/api.ts:api.createLabel'],
  },
  {
    call: 'DELETE /strata/labels/{x}', now: 'p', where: 'Strata', decision: 'own',
    from: ['strata/api.ts:api.deleteLabel'],
  },
  {
    call: 'PUT /strata/labels/{x}', now: 'p', where: 'Strata', decision: 'own',
    from: ['strata/api.ts:api.updateLabel'],
  },
  {
    call: 'GET /strata/labels/{x}/line-labels', now: 'p', where: 'Strata', decision: 'own',
    from: ['strata/api.ts:api.getLineLabelsByLabel'],
  },
  {
    call: 'DELETE /strata/line-labels/{x}', now: 'p', where: 'Strata', decision: 'own',
    from: ['strata/api.ts:api.removeLineLabel'],
  },
  {
    call: 'GET /strata/notes', now: 'p', where: 'Strata', decision: 'own',
    from: ['strata/api.ts:api.getNotes'],
  },
  {
    call: 'POST /strata/notes', now: 'p', where: 'Strata', decision: 'own',
    from: ['strata/api.ts:api.createNote'],
  },
  {
    call: 'DELETE /strata/notes/{x}', now: 'p', where: 'Strata', decision: 'own',
    from: ['strata/api.ts:api.deleteNote'],
  },
  {
    call: 'GET /strata/notes/{x}', now: 'p', where: 'Strata', decision: 'own',
    from: ['strata/api.ts:api.getNote'],
  },
  {
    call: 'PUT /strata/notes/{x}', now: 'p', where: 'Strata', decision: 'own',
    from: ['strata/api.ts:api.updateNote'],
  },
  {
    call: 'POST /strata/notes/{x}/images', now: 'p', where: 'Strata', decision: 'own',
    from: ['strata/api.ts:api.uploadImage'],
  },
  {
    call: 'POST /strata/notes/{x}/labels', now: 'p', where: 'Strata', decision: 'own',
    from: ['strata/api.ts:api.addNoteLabel'],
  },
  {
    call: 'DELETE /strata/notes/{x}/labels/{x}', now: 'p', where: 'Strata', decision: 'own',
    from: ['strata/api.ts:api.removeNoteLabel'],
  },
  {
    call: 'GET /strata/notes/{x}/line-labels', now: 'p', where: 'Strata', decision: 'own',
    from: ['strata/api.ts:api.getLineLabels'],
  },
  {
    call: 'POST /strata/notes/{x}/line-labels', now: 'p', where: 'Strata', decision: 'own',
    from: ['strata/api.ts:api.addLineLabel'],
  },
  {
    call: 'POST /strata/notes/{x}/restore', now: 'p', where: 'Strata', decision: 'own',
    from: ['strata/api.ts:api.restoreNote'],
  },
  {
    call: 'GET /system/agent-pods', now: 'a', where: 'Live dev; Settings and setup', decision: 'admin',
    from: ['release-install.ts:stopAgentsBefore', 'release-updates.ts:readAgentPods'],
  },
  {
    call: 'GET /system/agent-tools', now: 'p', where: 'drawer and conversations', decision: 'own',
    from: ['agent-signin.ts:health'],
  },
  {
    call: 'GET /system/fs/file', now: 'a', where: 'drawer and conversations', decision: 'admin',
    // A chat's thumbnail (thumbFor, which the scan names by the line above it): refused quietly for anyone else, whose
    // thumbnail is read through its own pod then.
    from: ['chat-conversation.ts:queued'],
  },
  {
    call: 'GET /system/health', now: 'a', where: 'drawer and conversations; every page: load; Settings and setup', decision: 'admin',
    from: [
      'agent-signin.ts:signinHealthRead', 'api-bootstrap.ts:probeDevApiHealth', 'setup-status.ts:watchHealth (hub)',
      // The Workbench's: the connection the footer names, the shared browser's row in the footer's list (2026-12-20) and
      // its setup row (2026-12-15).
      'components/UsageMeters.vue:mounted (hub)', 'components/DevSidebar.vue:mounted (hub)', 'components/setup/ClusterSetup.vue:mounted (hub)',
    ],
  },
  {
    call: 'GET /system/stats', now: 'p', where: 'the footer\'s usage', decision: 'own',
    from: ['components/UsageMeters.vue:mounted (hub)'],
  },
  {
    call: 'GET /tools', now: 'p:me', where: 'Tools and Ranchers', decision: 'own',
    from: ['tools.ts:allTools'],
  },
  {
    call: 'GET /tools/{x}', now: 'p:ws1', where: 'the sidebar, Workspaces and a workspace; Tools and Ranchers', decision: 'own',
    from: ['components/WorkspaceTools.vue:mounted (hub)', 'tools.ts:workspaceTools'],
  },
  {
    call: 'DELETE /tools/{x}/{x}', now: 'p:tool1', where: 'Tools and Ranchers', decision: 'own',
    from: ['tools.ts:stopTool'],
  },
  {
    call: 'POST /tools/{x}/{x}', now: 'p:tool1', where: 'Tools and Ranchers', decision: 'own',
    from: ['tools.ts:startTool'],
  },
  {
    call: 'POST /tools/{x}/{x}/renew', now: 'p:tool1', where: 'Tools and Ranchers', decision: 'own',
    from: ['tools.ts:renewTool'],
  },
  {
    call: 'POST /tools/{x}/{x}/stop', now: 'a', where: 'Settings → People and WorkspaceTools (admin)', decision: 'admin',
    from: ['tools.ts:adminStopUserTool'],
  },
  {
    call: 'GET /tours', now: 'p', where: 'Live dev; every page: DevShell', decision: 'own',
    from: ['components/LiveTourRow.vue:row (hub)', 'pages/DevShell.vue:startOwn (hub)', 'tour-play.ts:listTours'],
  },
  {
    call: 'GET /tours/{x}', now: 'p', where: 'every page: DevShell', decision: 'own',
    from: ['tour-play.ts:fetchTour'],
  },
  {
    call: 'GET /vpn', now: 'p:me', where: 'Settings and setup; the bell; every page: DevShell; Tools and Ranchers', decision: 'own',
    from: ['components/connect/ConnectionsSection.vue:load', 'inbox.ts:follow (hub)', 'pages/DevShell.vue:startOwn (hub)', 'pages/Tools.vue:mounted (hub)'],
  },
  // Phase 4 routes: per-person browser (P4.1), per-person EC2 ranchers (P4.5), shared settings read (P4.7), admin-only fs (P4.8).
  {
    call: 'GET /me/browser', now: 'p:me', where: 'Settings and setup; Tools and Ranchers', decision: 'own',
    from: ['browser-start.ts:startPersonBrowser'],
  },
  {
    call: 'POST /me/browser/start', now: 'p:me', where: 'Settings and setup; Tools and Ranchers', decision: 'own',
    from: ['browser-start.ts:startPersonBrowser'],
  },
  {
    call: 'GET /me/ranchers/ec2', now: 'p:me', where: 'Tools and Ranchers', decision: 'own',
    from: ['ranchers.ts:ec2Ranchers'],
  },
  // The person's machines (designs/machines/p1-plan.md, steps B1 and B2): the caller's own, p:me, from machines-api.ts.
  {
    call: 'GET /me/machines', now: 'p:me', where: 'the footer\'s machines and the Workspaces page', decision: 'own',
    from: ['machines-api.ts:listMachines'],
  },
  {
    call: 'POST /me/machines', now: 'p:me', where: 'the footer\'s machines and the Workspaces page', decision: 'own',
    from: ['machines-api.ts:addMachine'],
  },
  {
    call: 'POST /me/machines/{x}/scan', now: 'p:me', where: 'the footer\'s machines and the Workspaces page', decision: 'own',
    from: ['machines-api.ts:scanMachine'],
  },
  {
    call: 'POST /me/machines/{x}/pin', now: 'p:me', where: 'the footer\'s machines and the Workspaces page', decision: 'own',
    from: ['machines-api.ts:pinMachine'],
  },
  {
    call: 'POST /me/machines/{x}/password', now: 'p:me', where: 'the footer\'s machines and the Workspaces page', decision: 'own',
    from: ['machines-api.ts:setMachinePassword'],
  },
  {
    call: 'POST /me/machines/{x}/check', now: 'p:me', where: 'the footer\'s machines and the Workspaces page', decision: 'own',
    from: ['machines-api.ts:checkMachine'],
  },
  {
    call: 'POST /me/machines/{x}/use-key', now: 'p:me', where: 'the footer\'s machines and the Workspaces page', decision: 'own',
    from: ['machines-api.ts:useKeyOnMachine'],
  },
  {
    call: 'DELETE /me/machines/{x}', now: 'p:me', where: 'the footer\'s machines and the Workspaces page', decision: 'own',
    from: ['machines-api.ts:removeMachine'],
  },
  {
    call: 'POST /me/machines/{x}/workspaces', now: 'p:me', where: 'the footer\'s machines and the Workspaces page', decision: 'own',
    from: ['machines-api.ts:addMachineWorkspace'],
  },
  {
    call: 'GET /me/machines/{x}/folders', now: 'p:me', where: 'the footer\'s machines and the Workspaces page', decision: 'own',
    from: ['machines-api.ts:readMachineFolders'],
  },
  {
    call: 'GET /me/machine-workspaces/{x}', now: 'p:me', where: 'a machine workspace\'s page', decision: 'own',
    from: ['machines-api.ts:readMachineWorkspace'],
  },
  {
    call: 'DELETE /me/machine-workspaces/{x}', now: 'p:me', where: 'the footer\'s machines and the Workspaces page', decision: 'own',
    from: ['machines-api.ts:removeMachineWorkspace'],
  },
  {
    call: 'POST /me/machine-workspaces/{x}/terminals', now: 'p:me', where: 'a machine workspace\'s page', decision: 'own',
    from: ['machines-api.ts:addMachineTerminal'],
  },
  {
    call: 'PATCH /me/machine-workspaces/{x}/terminals/{x}', now: 'p:me', where: 'a machine workspace\'s page', decision: 'own',
    from: ['machines-api.ts:renameMachineTerminal'],
  },
  {
    call: 'DELETE /me/machine-workspaces/{x}/terminals/{x}', now: 'p:me', where: 'a machine workspace\'s page', decision: 'own',
    from: ['machines-api.ts:removeMachineTerminal'],
  },
  {
    call: 'GET /me/machine-workspaces/{x}/terminals/{x}/terminal', now: 'p:me', where: 'a machine workspace\'s page', decision: 'own',
    from: ['machines-api.ts:machineTerminalRoute'],
  },
  {
    call: 'GET /settings', now: 'p:me', where: 'Settings and setup', decision: 'own',
    from: ['settings-source.ts:SETTINGS_PATH'],
  },
  {
    call: 'GET /system/fs', now: 'a', where: 'Files explorer', decision: 'admin',
    from: ['components/FileExplorer.vue:read'],
  },
  {
    call: 'POST /vpn/dismiss', now: 'a', where: 'Settings and setup', decision: 'admin',
    from: ['vpn.ts:vpnDismiss'],
  },
  {
    call: 'POST /vpn/login', now: 'a', where: 'Settings and setup', decision: 'admin',
    from: ['vpn.ts:vpnLogin'],
  },
  {
    call: 'POST /vpn/logout', now: 'a', where: 'Settings and setup', decision: 'admin',
    from: ['vpn.ts:vpnLogout'],
  },
  {
    call: 'GET /workspace/{x}/media', now: 'p:media1', where: 'the sidebar, Workspaces and a workspace', decision: 'own',
    from: ['api.ts:workspaceMediaBase'],
  },
  {
    call: 'GET /workspaces', now: 'p', where: 'Settings and setup', decision: 'own',
    from: ['setup-status.ts:readSources'],
  },
  {
    call: 'POST /workspaces', now: 'p', where: 'Tools and Ranchers; the sidebar, Workspaces and a workspace', decision: 'own',
    // Every page's, the Tools page's included, through askWorkspace (W5): it says what a deferred or held answer came to.
    from: ['workspace-service.ts:requestWorkspace'],
  },
  {
    call: 'DELETE /workspaces/{x}', now: 'p:ws1', where: 'Tools and Ranchers; the sidebar, Workspaces and a workspace', decision: 'own',
    from: ['tools.ts:removeWorkspaceTool', 'workspace-service.ts:deleteWorkspaceVia'],
  },
  {
    call: 'POST /workspaces/{x}/prepare', now: 'p:ws1', where: 'the sidebar, Workspaces and a workspace', decision: 'own',
    from: ['workspace-service.ts:prepareWorkspaceNow'],
  },
  {
    call: 'POST /workspaces/{x}/rancher-token', now: 'p:ws1', where: 'the sidebar, Workspaces and a workspace', decision: 'own',
    from: ['workspace-service.ts:handRancherToken'],
  },
  {
    // Its path is built from a variable (`${ path }/claim`), which the scan does not see.
    call: 'POST /workspaces/{x}/rancher-token/claim', now: 'p:ws1', where: 'the sidebar, Workspaces and a workspace', decision: 'own',
    from: ['workspace-service.ts:handRancherToken'],
  },
  {
    call: 'POST /workspaces/{x}/review/deepen', now: 'p:ws1', where: 'the sidebar, Workspaces and a workspace', decision: 'own',
    from: ['workspace-service.ts:deepenReviewVia'],
  },
  {
    call: 'PUT /workspaces/{x}/role', now: 'p:ws1', where: 'the sidebar, Workspaces and a workspace', decision: 'own',
    from: ['workspace-service.ts:setWorkspaceRoleVia'],
  },
  {
    call: 'POST /workspaces/{x}/running', now: 'p:ws1', where: 'the sidebar, Workspaces and a workspace', decision: 'own',
    from: ['workspace-service.ts:setWorkspaceRunningVia'],
  },
  // Whether there is room (designs/capacity): the caller's own line and largest workspaces, from room.ts.
  {
    call: 'GET /capacity', now: 'p', where: 'every page: the busy sheet and sign', decision: 'own',
    from: ['room.ts:readRoom', 'room.ts:watchRoom (hub)'],
  },
  {
    call: 'POST /capacity/line', now: 'p', where: 'every page: the busy sheet and sign', decision: 'own',
    from: ['room.ts:changeLine'],
  },
  {
    call: 'GET /workspaces/{x}/pause', now: 'p:ws1', where: 'the sidebar, Workspaces and a workspace', decision: 'own',
    from: ['room.ts:pauseLoses'],
  },
  {
    call: 'GET /workspaces/me/pause', now: 'p:me', where: 'every page: the busy sheet and sign', decision: 'own',
    from: ['room.ts:pauseLoses'],
  },
  {
    call: 'GET /workspaces/{x}/setup', now: 'p:ws1', where: 'the sidebar, Workspaces and a workspace', decision: 'own',
    from: ['workspace-service.ts:watchSetup (hub)'],
  },
  {
    call: 'POST /workspaces/{x}/setup/retry', now: 'p:ws1', where: 'the sidebar, Workspaces and a workspace', decision: 'own',
    from: ['workspace-service.ts:retrySetup'],
  },
  {
    call: 'PUT /workspaces/{x}/stage', now: 'p:ws1', where: 'the sidebar, Workspaces and a workspace', decision: 'own',
    from: ['workspace-status.ts:writeStage'],
  },
  {
    call: 'GET /workspaces/{x}/start', now: 'p:ws1', where: 'the sidebar, Workspaces and a workspace', decision: 'own',
    from: ['workspace-service.ts:workspaceStart'],
  },
  {
    call: 'POST /workspaces/{x}/status/refresh', now: 'p:ws1', where: 'the sidebar, Workspaces and a workspace', decision: 'own',
    from: ['workspace-status.ts:serverRefresh'],
  },
  {
    call: 'GET /workspaces/setup', now: 'p', where: 'the sidebar, Workspaces and a workspace', decision: 'own',
    from: ['workspace-service.ts:watchSetups (hub)'],
  },
  {
    call: 'GET /workspaces/status', now: 'p', where: 'the sidebar, Workspaces and a workspace; every page: the event socket', decision: 'own',
    from: ['api-workspaces.ts:readWorkspaceStatusDoc', 'components/WorkspaceRail.vue:mounted (hub)', 'events.ts:AGGREGATED_READS (hub)', 'workspace-status.ts:serverStatuses (hub)'],
  },
  // Phase 5: Access gate & Settings -> People (P5.3, P5.4).
  {
    call: 'GET /access/check', now: 'p:gate', where: 'every page: Access gate', decision: 'own',
    from: ['api-members.ts:checkAccess'],
  },
  {
    call: 'GET /people', now: 'a', where: 'Settings -> People', decision: 'admin',
    from: ['api-members.ts:listPeople'],
  },
  {
    call: 'POST /people', now: 'a', where: 'Settings -> People', decision: 'admin',
    from: ['api-members.ts:givePersonAccess'],
  },
  {
    call: 'DELETE /people/{x}', now: 'a', where: 'Settings -> People', decision: 'admin',
    from: ['api-members.ts:removePersonAccess'],
  },
  {
    call: 'DELETE /people/{x}/data', now: 'a', where: 'Settings -> People', decision: 'admin',
    from: ['api-members.ts:removePersonData'],
  },
  {
    call: 'DELETE /people/{x}/old-copies/{x}', now: 'a', where: 'Settings -> People', decision: 'admin',
    from: ['api-members.ts:removeOldCopy'],
  },
  {
    call: 'POST /people/{x}/restore', now: 'a', where: 'Settings -> People', decision: 'admin',
    from: ['api-members.ts:restorePersonAccess'],
  },
  {
    call: 'POST /people/{x}/stop-agent', now: 'a', where: 'Settings -> People', decision: 'admin',
    from: ['api-members.ts:stopPersonAgent'],
  },
  {
    call: 'DELETE /people/group', now: 'a', where: 'Settings -> People', decision: 'admin',
    from: ['api-members.ts:clearAccessGroup'],
  },
  {
    call: 'PUT /people/group', now: 'a', where: 'Settings -> People', decision: 'admin',
    from: ['api-members.ts:setAccessGroup'],
  },
  {
    call: 'GET /people/groups', now: 'a', where: 'Settings -> People', decision: 'admin',
    from: ['api-members.ts:searchRancherGroups'],
  },
  {
    call: 'GET /people/search', now: 'a', where: 'Settings -> People', decision: 'admin',
    from: ['api-members.ts:searchRancherUsers'],
  },
  {
    call: 'GET /members', now: 'p:me', where: 'Members sheet', decision: 'own',
    from: ['api-members.ts:listMembers', 'inbox.ts:follow (hub)'],
  },
  {
    call: 'GET /members/notifications', now: 'p:me', where: 'the bell', decision: 'own',
    from: ['inbox.ts:follow (hub)'],
  },
  {
    call: 'GET /members/search', now: 'p:me', where: 'Members sheet', decision: 'own',
    from: ['api-members.ts:searchMembers'],
  },
  {
    call: 'POST /members/project', now: 'p:me', where: 'Members sheet', decision: 'own',
    from: ['api-members.ts:createMemberBinding'],
  },
  {
    call: 'POST /members/notify', now: 'p:me', where: 'Members sheet', decision: 'own',
    from: ['api-members.ts:notifyMembers'],
  },
  {
    call: 'POST /workspaces/{x}/seen', now: 'p:me', where: 'Workspaces Shared with me', decision: 'own',
    from: ['api-members.ts:markWorkspaceSeen'],
  },
  // Live hooks phase 4: private hooks API open to all Workbench users (`p:me`), plus admin cluster/per-person controls (`a`).
  {
    call: 'GET /hooks/guide', now: 'p:me', where: 'Hooks guide', decision: 'own',
    from: ['dev-api/server.mjs'],
  },
  {
    call: 'GET /hooks/stock/{x}', now: 'p:me', where: 'New hook modal (stock copy)', decision: 'own',
    from: ['api-hooks.ts:getHookStockSource'],
  },
  {
    call: 'GET /me/hooks', now: 'p:me', where: 'every page: DevShell (Live Hooks)', decision: 'own',
    from: ['api-hooks.ts:listMyHooks', 'hooks/loader.ts:startHooksLoader (hub)', 'inbox.ts:follow (hub)'],
  },
  {
    call: 'GET /me/hooks/context', now: 'p:me', where: 'Hooks manager and editor (Chat blocks context budget)', decision: 'own',
    from: ['api-hooks.ts:getMyHooksContext'],
  },
  {
    call: 'GET /me/hooks/status', now: 'p:me', where: 'Hooks menu', decision: 'own',
    from: ['api-hooks.ts:getMyHooksStatus'],
  },
  {
    call: 'POST /me/hooks/workspace', now: 'p:me', where: 'Hooks menu', decision: 'own',
    from: ['api-hooks.ts:openMyHooksWorkspace'],
  },
  {
    call: 'GET /me/hooks/{x}', now: 'p:me', where: 'Hooks menu', decision: 'own',
    from: ['api-hooks.ts:getMyHook'],
  },
  {
    call: 'PUT /me/hooks/{x}', now: 'p:me', where: 'Hooks menu', decision: 'own',
    from: ['api-hooks.ts:putMyHook'],
  },
  {
    call: 'DELETE /me/hooks/{x}', now: 'p:me', where: 'Hooks menu', decision: 'own',
    from: ['api-hooks.ts:deleteMyHook'],
  },
  {
    call: 'POST /me/hooks/{x}/disable', now: 'p:me', where: 'Hooks manager and editor', decision: 'own',
    from: ['api-hooks.ts:setMyHookEnabled'],
  },
  {
    call: 'POST /me/hooks/{x}/enable', now: 'p:me', where: 'Hooks manager and editor', decision: 'own',
    from: ['api-hooks.ts:setMyHookEnabled'],
  },
  {
    call: 'GET /me/hooks/{x}/versions', now: 'p:me', where: 'Hooks menu', decision: 'own',
    from: ['api-hooks.ts:getMyHookVersions'],
  },
  {
    call: 'POST /me/hooks/{x}/restore', now: 'p:me', where: 'Hooks menu', decision: 'own',
    from: ['api-hooks.ts:restoreMyHookVersion'],
  },
  {
    call: 'POST /me/hooks/{x}/revert', now: 'p:me', where: 'Hooks editor', decision: 'own',
    from: ['dev-api/server.mjs'],
  },
  {
    call: 'POST /me/hooks/{x}/state', now: 'p:me', where: 'Hooks manager', decision: 'own',
    from: ['dev-api/server.mjs'],
  },
  {
    call: 'POST /me/hooks/{x}/status', now: 'p:me', where: 'every page: DevShell (Live Hooks)', decision: 'own',
    from: ['api-hooks.ts:reportMyHookStatus'],
  },
  {
    call: 'POST /me/hooks/{x}/storage', now: 'p:me', where: 'Hooks KV storage', decision: 'own',
    from: ['dev-api/server.mjs'],
  },
  {
    call: 'PATCH /settings', now: 'a', where: 'Hooks menu, Settings → Hooks', decision: 'admin',
    from: ['api-hooks.ts:setClusterHooksEnabled'],
  },
  {
    call: 'GET /people/hooks-summary', now: 'a', where: 'Settings → Hooks', decision: 'admin',
    from: ['api-hooks.ts:getHooksSummary'],
  },
  {
    call: 'GET /people/{x}/hooks', now: 'a', where: 'Settings → People person sheet', decision: 'admin',
    from: ['api-hooks.ts:getPersonHooks'],
  },
  {
    call: 'POST /people/{x}/hooks/disable', now: 'a', where: 'Settings → People person sheet (disable/enable all)', decision: 'admin',
    from: ['api-hooks.ts:adminSetPersonAllHooksEnabled'],
  },
  {
    call: 'POST /people/{x}/hooks/{x}/disable', now: 'a', where: 'Settings → People person sheet (disable/enable one)', decision: 'admin',
    from: ['api-hooks.ts:adminSetPersonHookEnabled'],
  },
  // Hook Primitives v1.2: hook events and session asks.
  {
    call: 'POST /me/hook-events', now: 'p:me', where: 'Live hooks (events)', decision: 'own',
    from: ['hooks/api-adapter.ts:emit'],
  },
  {
    call: 'GET /me/session-asks', now: 'p:me', where: 'Live hooks and the bell (session asks)', decision: 'own',
    from: ['hooks/api-adapter.ts:raise', 'inbox.ts:follow (hub)'],
  },
  {
    call: 'POST /me/session-asks', now: 'p:me', where: 'Live hooks (session asks)', decision: 'own',
    from: ['hooks/api-adapter.ts:watch'],
  },
  {
    call: 'DELETE /me/session-asks/{x}', now: 'p:me', where: 'Live hooks and the bell (session asks)', decision: 'own',
    from: ['hooks/api-adapter.ts:raise', 'inbox.ts:dismissInboxItem'],
  },
  {
    call: 'GET /me/hooks/repo', now: 'p:me', where: 'Tools → Hooks (repository sync)', decision: 'own',
    from: ['api-hooks.ts:readMyHooksRepo'],
  },
  {
    call: 'PUT /me/hooks/repo', now: 'p:me', where: 'Tools → Hooks (repository sync)', decision: 'own',
    from: ['api-hooks.ts:saveMyHooksRepo'],
  },
  {
    call: 'POST /me/hooks/repo/push', now: 'p:me', where: 'Tools → Hooks (repository sync)', decision: 'own',
    from: ['api-hooks.ts:pushMyHooksRepo'],
  },
  {
    call: 'POST /me/hooks/repo/pull', now: 'p:me', where: 'Tools → Hooks (repository sync)', decision: 'own',
    from: ['api-hooks.ts:pullMyHooksRepo'],
  },
];

/**
 * Held at the request, not by the page (N=45). These are Workbench's pages and what only they draw, and the modules whose
 * calls are theirs. Decision 17 had them here because the gate draws its `drawer` state in place of all of them for anyone
 * who is not an administrator, and the drawer imports none of them. D's N=45 disproved it: the pages draw before the shell
 * has answered whether the person is an administrator (an administrator's page is never held on a guess), and each read
 * its own data as it mounted, so a non-administrator's page called my-work/queue, workspaces/setup, workspaces/status,
 * the registrar and the aggregator's lists within seconds of each load. Every dev-api call these make goes through api.ts's
 * devFetch or a watch on events.ts's hub, and admin-hold.mjs holds both until the answer: sent on an administrator's page,
 * refused unsent on anyone else's, and sent for dev-api's guard to decide if no answer comes within ADMIN_ANSWER_WAIT_MS
 * (an administrator's page never hangs on it). multiuser-p3-page-calls.test.mjs runs every Workbench route in that window at 1440x900
 * and 390x844 and fails on any call outside the drawer's, and holds that none of these reaches dev-api any other way.
 */
export const MU_P3_HELD_AT_REQUEST = [
  // Workbench's pages and what only they draw (DevShell's RouterView, its sidebar and its footer).
  'agent-defs.ts',
  'automations.ts',
  'browser-contexts.ts',
  'components/DevSidebar.vue',
  'components/WorkspaceRail.vue',
  'components/automations/AutomationsTab.vue',
  'components/automations/EventsTab.vue',
  'components/automations/SourcesTab.vue',
  'components/connect/ConnectionsSection.vue',
  'components/home/widgets/NextUpWidget.vue',
  'home/layout-source.ts',
  'home/next-up-data.ts',
  'pages/Releases.vue',
  'pages/Tools.vue',
  'pages/WorkspaceDetail.vue',
  'pages/WorkspacesPage.vue',
  'rancher-master.ts',
  'strata/api.ts',
  'tools.ts',
  // Modules the drawer takes one pure helper from (run-action.ts's workspaceRoute, connect.ts's askState, ConnectSheet's
  // homeRepo, ConversationTab's agentLabel, api.ts's re-exports), whose calls are a page's.
  'actions-store.ts',
  'comment-style.ts',
  'github-store.ts',
  'github.ts',
  'home/home-data.ts:workspacesSource',
  'jira.ts',
  'ranchers.ts',
  'reviews.ts',
  'skills.ts',
  'workspace-service.ts',
  'workspace-status.ts:serverRefresh',
  'workspace-status.ts:serverStatuses',
  'workspace-status.ts:writeStage',
  // The registrar and the workspaces' statuses, read for the sidebar, the workspace pages and AgentEdit.
  'api-workspaces.ts:readRegistrarDoc',
  'api-workspaces.ts:readWorkspaceStatusDoc',
  // Settings' save of the cluster's defaults: Settings draws in the window too.
  'launch-defaults.ts:saveAgentDefaults',
  // The connect sheet's save, its cluster check and its browser and VPN sign-in: the sheet opens only on an ask, no drawer
  // path asks one (the drawer's requireSetup asks for 'agent' alone), and the pages that ask draw in the window.
  'api.ts:saveSecrets',
  'connect.ts:checkFromCluster',
  'connect.ts:signOutBrowser',
  'github-signin.ts',
  'vpn.ts',
  // A tour starts from What's new or Live dev's tour row; resumeTour plays only one this tab started.
  'tour-play.ts',
];

/**
 * Where a non-administrator's page calls nothing of the administrators': a call made here passes the test whatever its
 * route admits. A file, or `file:function`. Those above are held at the request; each of the rest holds a check the
 * scanner cannot see at the call (a computed, a watcher, a role set from the check), and says which. None depends on the
 * gate drawing in place of a page (N=45), and each call is held at the request as well.
 */
export const MU_P3_ADMIN_SURFACES = [
  // startLiveFeed starts followSlot and followAsLiveTab only through whenAdmin, isAdminUser once management loads (decision 5).
  'live-feed.ts',
  // Its /live watch starts in the `admin` watcher, a computed of isAdminUser; DevShell draws it in the Workbench menu.
  'components/LiveMenu.vue',
  // Its /live and /tours watches start in the `admin` watcher, a computed of isAdminUser.
  'components/LiveTourRow.vue',
  // Reads the repo, the record and the migrations only in `updates.role === 'admin'`, the role watchUpdates sets from whenAdminKnown.
  'release-updates.ts:tick',
  // Its version actions (go back: /system/agent-pods) are drawn for `role === 'admin'` only (release-updates.mjs updatesView).
  'release-updates.ts:runVersionAction',
  // An install runs from live-feed's releaseHandOff (an administrator's tab) or an administrator's version action.
  'release-install.ts',
  // Its /live watch starts only when \`liveHere\`, which holds isAdminUser, turns true.
  'components/WorkspaceTools.vue',
  // Go back's agent pods: read only by runVersionAction's go-back, above.
  'release-updates.ts:readAgentPods',
  // A workspace's media: the list is read through devFetch (workspace-rail.ts, JiraTriage), and each file's URL, which the
  // browser loads as a src, is built from that list's entries, so a page refused the list has none.
  'api.ts:workspaceMediaBase',
  // A table, not a call: each read in it runs for a watch of its path, and each such watch is listed at its own site.
  'events.ts:AGGREGATED_READS',
  // Finish opens from an administrator's control only: the drawer's waiting line offers its face to an administrator
  // (AgentPanel's \`admin\`, finishFromPanel), ClusterSetup's card offers it on the administrator's form (finishAdmin; the
  // other form's face is Try again), and the update road's version action is an administrator's (runVersionAction).
  // Live Hooks Phase 5 (T-9): admin-only stop of a person's running user tool, invoked only from PersonSheet / admin WorkspaceTools.
  'tools.ts:adminStopUserTool',
  // P4.8: FileExplorer.vue checks `this.install.admin === false` before calling GET /system/fs.
  'components/FileExplorer.vue:read',
  // P5.3: People & access helpers in api-members.ts are only called from Settings -> People (rendered only for administrators).
  'api-members.ts:listPeople', 'api-members.ts:searchRancherUsers', 'api-members.ts:searchRancherGroups', 'api-members.ts:givePersonAccess',
  'api-members.ts:removePersonAccess', 'api-members.ts:restorePersonAccess', 'api-members.ts:stopPersonAgent', 'api-members.ts:removePersonData',
  'api-members.ts:removeOldCopy', 'api-members.ts:setAccessGroup', 'api-members.ts:clearAccessGroup',
  // Live hooks phase 4: admin cluster/per-person hook controls are only called from admin-only Settings sections / H7.
  'api-hooks.ts:setClusterHooksEnabled', 'api-hooks.ts:getHooksSummary', 'api-hooks.ts:getPersonHooks',
  'api-hooks.ts:adminSetPersonHookEnabled', 'api-hooks.ts:adminSetPersonAllHooksEnabled',
  // Fresh-install adoption: run by admin-only Cluster Setup once all rows are Ready, and by an administrator's probe.
  'install-setup.ts:adoptInstaller', 'install-setup.ts:markSetupDone',
  // How new conversations connect: ClaudeConnection.vue, its only caller, is drawn in Settings → Agent CLI for an
  // administrator only (Settings' isAdmin), as the choice and its key are this Rancher's (2026-12-15).
  'claude-connect.ts:readClaudeConnection', 'claude-connect.ts:saveClaudeConnection',
  ...MU_P3_HELD_AT_REQUEST,
];

/** What the scan finds that is not a call to dev-api: a mount path, a CLI's own command, text to replace. */
export const MU_P3_NOT_CALLS = [
  // WORKSPACES_MOUNT and WORKSPACES_ROOT, '/workspaces' on a pod's disk, and the trees under it.
  'agent.ts:deploymentSpec', 'api-bootstrap.ts:ensureWorkspaceApi', 'config/constants.ts:workspaceRoot', 'lte.ts:treeVolumes', 'workspace-provision.mjs:workspaceTree', 'workspace-tools.ts:startBuilder',
  // Claude Code's own /skills command, in the command menu's list.
  'agent-clis.mjs:AGY_COMMANDS',
  // The images' old address, turned back into Strata's own path in a note's HTML; nothing loads it.
  'strata/api.ts:storedHtml',
  // Builders with the path's tail in a parameter: their calls are listed under their callers (pod-state.ts's agents-api
  // paths, strata's call(), prefs.ts's owner).
  'pod-state.ts:ask', 'pod-state.ts:open', 'strata/api.ts:strataPath', 'prefs.ts:patchPrefs',
];
