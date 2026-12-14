// The Dev extension's in-cluster API. Written by the extension into a ConfigMap and run as a
// Deployment in dev-system (see api.ts, ensureWorkspaceApi); this file is the source, packed by
// scripts/gen-dev-api.mjs.
//
// Two jobs. One: workspaces and templates for anything that is not a browser - an action, a
// script - so a workspace can be asked for with a POST. Two: the harness's `/my-work` API, as
// far as the harness's own skills need it. The review and fix skills the harness wrote read a
// pull request, file review comments, report their progress and read CI through
// `$CLAUDE_HARNESS_API/my-work/...`; this serves those paths, so the same skills run unchanged
// from the agent pod, with this service standing where the harness API stood.
//
// GitHub is reached through external-services-api (dev-api/external-services.mjs), which since
// step B1 of the data-model refactor holds the token and the GitHub store; the review state lives
// on the disk, under /workspaces/.artifacts, beside the recordings and reports of the same pull
// request (see reviewPaths).
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { AsyncLocalStorage } from 'node:async_hooks';
import { encodeFrame, closeFrame, decodeFrames, joinFrames, handshakeResponse, channelFrame, OP_TEXT, OP_PING, OP_PONG, OP_CLOSE } from './ws-frame.mjs';
import { OPENAPI } from './openapi.mjs';
import { k8sUpsertConfigMap, k8sUpsertSecret } from './k8s-upsert.mjs';
import { CONV_ID_PATTERN, convRoute } from './conv-route.mjs';
import { terminalProtocols, terminalAsk, terminalRefusal, TERMINAL_V4 } from '../terminal-socket.mjs';
import { chatSocketAsk, chatSocketQuery, chatSocketRefusal } from '../chat-socket.mjs';
import { socketAskParams } from '../socket-ask.mjs';
import { toolPasswordValues, toolPasswordOf, TOOL_PASSWORD_SECRET } from '../tool-password.mjs';
import {
  devSettings, devSettingsFrom, devSettingsUse, devSettingsReader, devSettingsMissing, DEV_SETTINGS_HOLD_MS,
  devSettingsSkills, devSettingsSkillsDefault, DEV_SETTINGS_PLUGIN, DEV_SETTINGS_KEYS, DEV_SETTINGS_NAMESPACE, DEV_SETTINGS_MAP,
} from '../dev-settings.mjs';
import { newsOf } from './news.mjs';
import {
  HUB_LINGER_MS, vpnWatchEvery, toolsWatchEvery, hubReadIn, heldFor, SECRET_STORES_HOLD_MS, RANCHER_MASTER_HOLD_MS,
} from './hub-pace.mjs';
import {
  sweepHousekeeping, singleFlight, sweepsAreWorking, firstSweepDelay, nextSweepDelay, SWEEP_EVERY_MS, captureArtifacts, removeInside,
} from './housekeeping.mjs';
import { tokenRevokeFor, tokenRevokeEnv } from './token-revoke.mjs';
import {
  identityOf, identityRow, identityLabels, identityIs, identityBackfillLabels,
} from '../workspace-identity.mjs';
import { branchState } from './branch-state.mjs';
import { seedRollouts } from './seed-rollout.mjs';
import { byteRange } from './ranges.mjs';
import {
  GITHUB_POLL_MS, FULL_EVERY, EVENT_NAMES, makeEvent, GITHUB_LIGHT_FIELDS, GITHUB_LIGHT_QUERY, GITHUB_LIGHT_PAGE_QUERY, GITHUB_NODES_QUERY, DETAIL_BATCH, watchQueries, itemsToRead, githubRound, stageEvents, workspaceForItem,
} from './automation-events.mjs';
import {
  AUTOMATION_BURST, SCRIPT_TIMEOUT_S, SCRIPT_TIMEOUT_MAX_S, triggersOfDef, actionOf, evaluateEvent, conditionScope, fillTemplate, cronDueAt, envFile, scriptWrapper, exitNote,
} from './automation-rules.mjs';
import {
  workspaceAgents, isFixWorkspace, reviewWork, fixWork, toDerived, reconcileRecord, displayOf, activityTimes, stageInputs, STAGE_TONE,
} from '../stage-derive.mjs';
import { jiraStageOf, TRIAGE_ACTIONS } from '../jira-steps.mjs';
import {
  rendersInBrowser, RENDERED_FROM, RENDERED_INPUTS, RENDER_DEFINITION_STAMP, renderMissingValues,
  renderValuesSecretName, renderSecretValues, renderValuesHold, RENDER_VALUES_NAMESPACE,
} from '../render-core.mjs';
import {
  renderFingerprint, renderWanted, renderCandidates, renderSame, renderOwned, renderBundleBody, renderDue, renderRollGate,
} from './render-bundles.mjs';
import { startReading, startVerdict, startDecide } from '../workspace-start.mjs';
import { deepenScript, parseDeepen } from '../review-deepen.mjs';
import { stampVersion } from '../versioned-store.mjs';
import {
  seedMark, workspaceTree, rootScript, nodeScript, rootCommand, nodeCommand, baseScript, seedCheckScript, seedCurrent, seedScript, toolsCheckScript, toolsMissing, toolsScript,
  rancherTokenScript, firstWorkingTokenScript, environmentScript, checkoutScript, repoFromGitConfig, BRANCH_ANNOTATION, BRANCH_REPO_ANNOTATION,
} from '../workspace-provision.mjs';
import {
  credentialScript, credentialHelperWanted, CREDENTIAL_HELPER_LABEL, CREDENTIAL_HELPER_VALUE, CREDENTIAL_HELPER_NAME, credentialEarlyWanted, credentialLayEarly, credentialHelperSource,
  credentialProofScript,
} from '../workspace-credential.mjs';
import {
  proofMint, proofVerify, proofKeyParse, proofKeyMake, proofKeyRotate, PROOF_KEY_SECRET, PROOF_HEADER, proofReleaseMint,
} from '../workspace-proof.mjs';
import {
  personIdOf, personIdNamespace, personIdCanonical, personIdValid, PERSON_ID_TOKEN_SHAPE, PERSON_ID_STORE_SECRET, PERSON_ID_RECORD,
} from '../person-id.mjs';
import { personNamespaceTokenRead, personNamespaceTokenWrite } from './person-namespace.mjs';
import {
  reviewPrompt, reviewAgainPrompt, fixPrompt, ANSWER_FEEDBACK_TEMPLATE, expandTemplate
} from '../review-prompt.mjs';
import {
  docsWorkCodeRepoOf, docsWorkPrompt, docsWorkPressPrompt, docsWorkSkillFor,
} from '../docs-work.mjs';
import { pickConversation, isDiscussion } from '../conversation-pick.mjs';
import { agyListingDetail } from '../agy-listing.mjs';
import { locationSlug, conversationProject } from '../conversation-id.mjs';
// How long after the agent container starts a missing pane is not news: the rules' own figure,
// from the one copy of them, which agents-api runs to compute every conversation's state.
import { POD_SETTLE_MS, hookAsks } from '../agent-activity.mjs';
import {
  agentsApiSupervisor, agentsApiPassRoute, agentsApiReason, agentsApiLacking, AGENTS_API_URL, AGENTS_API_PASS_READS, AGENTS_API_PASS_STREAMS,
  agentsApiPods,
} from './agents-api.mjs';
import {
  AGENTS_LISTING_FLOOR_MS, agentsListingEmpty, agentsListingRow, agentsListingState, agentsListingApply, agentsListingDue, agentsListingRetry, agentsListingUnseen,
  agentsListingOne, agentsListingReborn, agentsListingKey, agentsListingMerge, agentsListingTurns,
} from './agents-listing.mjs';
import {
  SETUP_STEPS, WORKSPACE_NAME, DELIVERY_WAIT_MS, MESSAGE_TEMPLATES, setupRequest, resolveName, setupPlace, newSetup, addConversation, setupToStart, setupToConfirm,
  setupAdvance, setupNoted, setupFailed, setupResumed, setupDue, setupExpired, setupSummary, terminalsToRepair, terminalRepairOutcome, conversationRequest, conversationText,
  CONVERSATION_TITLE_MAX, SETUP_CLAIMANT, setupTokenClaim,
} from './workspace-setup.mjs';
import { forkTitle } from '../pane-fork.mjs';
import { withoutReviewAction } from '../automation-scripts.mjs';
import {
  VPN_NAME, VPN_CONTROL_PORT, vpnObjects, vpnRemotes, vpnProbe,
} from '../vpn-pod.mjs';
import {
  TOOL_LIMITS, TOOL_LIMITS_PER_PERSON, toolLimit, toolLimitsFrom, toolSlotCheck, toolSlotRefusal, toolStripPassword,
} from '../tool-limits.mjs';
import { FIND_FORMAT, parseListing } from '../fs-listing.mjs';
import {
  LIVE_SLOT_KIND, LIVE_SLOT_IDLE_MS, liveSlotRepos, LIVE_SLOT_WORKSPACE, LIVE_SLOT_TITLE, LIVE_SLOT_ALWAYS_EVERY_MS, LIVE_SLOT_ALWAYS_ON,
  liveSlotBinding, liveSlotUrl, liveSlotRecord, liveSlotAlwaysStep, liveSlotWaiting, liveSlotHoldRefusal, liveSlotRetry, liveSlotFollow,
} from './live-slot.mjs';
import {
  LIVE_PLUGIN_NAME, LIVE_PLUGIN_NAMESPACE, livePluginState, livePluginAction,
} from '../live-plugin.mjs';
import {
  strataInit, strataNotes, strataNote, strataCreateNote, strataUpdateNote, strataDeleteNote, strataRestoreNote,
  strataLabels, strataCreateLabel, strataUpdateLabel, strataDeleteLabel, strataAddNoteLabel, strataRemoveNoteLabel,
  strataLineLabels, strataAddLineLabel, strataLabelLines, strataRemoveLineLabel, strataAddImage, strataImage,
  strataDeleteImage, strataSearch,
} from './strata-store.mjs';
import {
  strataBackupFiles, strataBackupRun, STRATA_BACKUP_EVERY_MS, STRATA_BACKUP_RETRY_MS, strataBackupCheckRepo,
} from './strata-backup.mjs';
import { strataHtmlToMarkdown, strataMarkdownToHtml, strataNoteLines } from './strata-markdown.mjs';
import { strataTableRow } from './strata-table-row.mjs';
import {
  WORKSPACE_COST_EVENT, workspaceCosts, workspaceCostsByCli, workspaceCostOf, workspaceCostEvents,
} from './workspace-cost-events.mjs';
import { automationEventNames } from './automation-event-names.mjs';
import {
  STAGING_CHARTS, IMAGE_REGISTRIES, RANCHER_REPO, stagingVersions, stagingHeads, releasedVersions, imageExists, imageCreated, registryTags,
  registryToken,
} from './rancher-images.mjs';
import { callCounter, k8sCall, shapeOf, execCallKey } from '../call-counter.mjs';
import { callerIdentityGate } from './caller-identity.mjs';
import { callerWriteName } from './caller-writes.mjs';
import { callerClassFor, callerClassDownstreamVerify, CALLER_CLASS_DOWNSTREAM_SECRET } from './caller-class.mjs';
import { admissionConfigNamespaceProvenance, admissionConfigReconcile } from './admission-config.mjs';
import { personProjectIsExcludedNamespace } from './person-project.mjs';
import {
  ACCESS_PEOPLE_REVOKE_EVERY_MS, accessPeopleBindings, accessPeopleList, accessPeopleGrantUser, accessPeopleRevokeUser,
  accessPeopleGrantGroup, accessPeopleRevokeGroup, accessPeopleSetGroup, accessPeopleClearGroup,
  accessPeopleStopAgent, accessPeopleRemoveData, accessPeopleRemoveOldCopy, accessPeopleRevocationSweep,
  accessPeopleSearchRancherUsers, accessPeopleSearchRancherGroups, accessPeopleCheck,
  accessPeopleOwnerDisplayNames, accessPeopleResolveOwnerDisplayName,
  accessPeopleRestoreUser, accessPeopleFilterRegistrar,
} from './access-people.mjs';
import { treeVolumesEnsure, treeVolumesDelete, treeVolumesNamespacePatch } from './tree-volumes.mjs';
import {
  personScopeFor, personScopeRecords, personScopeActive, personScopeAdopted, PERSON_SCOPE_AGENT_POD,
} from './person-scope.mjs';
import {
  personDefaultsFor, personDefaultsOwn, PERSON_DEFAULTS_MAP, PERSON_DEFAULTS_KEYS, PERSON_DEFAULTS_SKILLS,
} from './person-defaults.mjs';
import { layoutStoreFor, layoutStoreCheck, LAYOUT_STORE_CLUSTER, LAYOUT_STORE_KEY } from './layout-store.mjs';
import {
  PERSON_RECORD_SELECTOR, PERSON_RECORD_KINDS, PERSON_RECORD_MOUNTS, PERSON_RECORD_AGENT_POD, personRecordParse, personRecordBody, personRecordActive, personRecordNamespaceTrusted,
  personRecordMounts, personRecordLegacyPlaces, personEnsure,
} from './person-record.mjs';
import { agentPlaces, agentPlacesAdopted } from './agent-places.mjs';
import {
  personPodObjects, personPodActions, personPodState, personPodUp, personPodBusy, personPodIdle, personPodRestart, personPodNamespace,
  personPodWaitingParse, personPodWaitingBody, personPodWaitingAdd, personPodWaitingDrop, personPodWaitingDue, personPodWaits,
  PERSON_POD_NAME, PERSON_POD_ANNOTATIONS, PERSON_POD_WAITING, PERSON_POD_KIND,
} from './person-pod.mjs';
import {
  personBrowserAdopted, personBrowserNamespace, personBrowserPlace, personBrowserPlaces, personBrowserObjects, personBrowserState, personBrowserActions,
  PERSON_BROWSER_NAME, PERSON_BROWSER_SERVICES_SRC,
} from './person-browser.mjs';
import {
  BROWSER_RELAY_PREFIX, BROWSER_RELAY_METHODS, browserRelayUrl, browserRelayCheckCaller, browserRelayActorOf, browserRelayTarget,
  browserRelayPath, browserRelayHttp, browserRelayUpgrade,
} from './browser-relay.mjs';
import {
  PROJECT_MEMBERS_SYNC_EVERY_MS, projectMembersLoadAll, projectMembersCallerRole, projectMembersSharedTreesFor, projectMembersSync,
} from './project-members.mjs';
import {
  membersListForOwner, membersSearchUsers, membersRecordNotify, membersReadSeen, membersMarkSeen, membersReadBell, membersMarkBellRead, membersReadEnded,
} from './members.mjs';
import {
  collabExecEnsure, collabExecPodFor, collabExecReconcileStaleEditBindings,
} from './collab-exec.mjs';
import { vpnAllowLoopFor, VPN_ALLOW_EVERY_MS } from './vpn-allow.mjs';
import { objectOwnerFor } from './object-owner.mjs';
import {
  privateWorkspaceBody, privateWorkspaceList, privateWorkspaceListPath, privateWorkspaceOwnsId, privateWorkspaceTree, PRIVATE_WORKSPACE_HOOKS, PRIVATE_WORKSPACE_PREFIX,
} from './private-workspaces.mjs';
import {
  HOOKS_GUIDE_VERSION, hooksGuideMarkdown, hooksGuideStock,
} from './hooks-guide.mjs';
import {
  hooksStoreCreate, hooksStoreRequireAdmin, hooksStoreRequireCaller,
} from './hooks-store.mjs';
import { hooksValidateToolYaml } from './hooks-validate.mjs';
import {
  USER_TOOL_LABEL,
  USER_TOOL_LABEL_ANNOTATION,
  USER_TOOL_OWNER_LABEL,
  USER_TOOL_OWNER_UID_LABEL,
  USER_TOOL_PORT_ANNOTATION,
  USER_TOOL_SCHEME_ANNOTATION,
  userToolAllowedForCaller,
  userToolApply,
  userToolIsKind,
  userToolLimitCheck,
} from './user-tools.mjs';
import {
  routeGuardFor, routeGuardOpenApi, ROUTE_GUARD_UNFINISHED, routeGuardAdminReason, routeGuardAdminAudit, ROUTE_GUARD_ADMIN_REASON_MESSAGE,
} from './route-guard.mjs';
import { aggHereFor } from './agg-here.mjs';
import {
  networkPolicyLoopFor, networkPolicyLoopReach, networkPolicyLoopSources, NETWORK_POLICY_LOOP_EVERY_MS, NETWORK_POLICY_LOOP_PROBE_MS,
} from './network-policy-loop.mjs';
import { treeLinksFor, treeLinksGateFor, treeLinksShared } from './tree-links.mjs';
import { prefsWritesFor, prefsWriteStored } from './prefs-writes.mjs';
import {
  reviewDocsFor, reviewDocKeyed, reviewDocAlias, reviewDocTopic,
} from './review-docs.mjs';
import { reviewSubmitFor } from './review-submit.mjs';
import {
  SYSTEM_HEALTH_HOLD_MS, SYSTEM_HEALTH_DEPLOYMENTS, systemHealthOf, systemHealthForCaller, systemHealthCli,
} from './system-health.mjs';
import { CREDENTIAL_ASK_MISSING, credentialAskAdd, credentialAskList } from './credential-asks.mjs';
import {
  assistantDoc, upsertMessage, resolveMessages, trimMessages, reviewRequestMessage, reviewRequestDone, runMessage, assistantAnswer,
  suggestionMessage, assistantCapVerdict,
} from './assistant-messages.mjs';
import { stageWriterFor, stageWriteNewer, stageWriteRouteFor } from './stage-writes.mjs';
import { informerFor, informerSoon } from './informer.mjs';
import { automationWritesFor } from './automation-writes.mjs';
import {
  automationRepoParse, automationRepoMirror, automationRepoCommit,
} from './automation-repo.mjs';
import {
  holderLeaseKeeper, holderLeaseOwnIp, HOLDER_LEASE_CALL_MS,
} from './holder-lease.mjs';
import {
  writeForwardWanted, writeForwardHeaders, writeForwardAnswerHeaders, writeForwardBusy, writeForwardServed, writeForwardBody, writeForwardSend, writeForwardCounter,
  WRITE_FORWARD_HOP, WRITE_FORWARD_FROM, WRITE_FORWARD_POD, WRITE_FORWARD_BUSY, WRITE_FORWARD_DRAIN_MS,
} from './write-forward.mjs';
import { secretFromList, secretOwnerForPerson, secretStoreOwnerName } from '../secret-stores.mjs';
import { wsTokenOwnerSources, wsTokenOwnerMayHand, wsTokenOwnerMap } from './workspace-token-owner.mjs';
import {
  RELEASE_COPY_DIR, RELEASE_COPY_KEEP, RELEASE_COPY_EVERY_MS, RELEASE_COPY_SERVICES, RELEASE_COPY_LABEL, RELEASE_COPY_VERSION,
  releaseCopyMount, releaseCopyRunning, releaseCopyOfConfigMap, releaseCopyHas, releaseCopyKeep, releaseCopySweep, releaseCopyList,
} from './release-copies.mjs';
import {
  releaseRunnerRepo, RELEASE_RUNNER_PKG, RELEASE_RUNNER_LOCK, RELEASE_RUNNER_STATE, RELEASE_RUNNER_INDEX, RELEASE_RUNNER_BACKSTOP_MS, RELEASE_RUNNER_FOLLOW_MS,
  RELEASE_RUNNER_LISTED_MS, RELEASE_RUNNER_HISTORY_MAX, releaseRunnerVersions, releaseRunnerJobName, releaseRunnerShipPrompt, releaseRunnerShippedRefusal,
  releaseRunnerTake, releaseRunnerDecide, releaseRunnerLockStale, releaseRunnerJob, releaseRunnerSteps, releaseRunnerOutcome, releaseRunnerLog,
  releaseRunnerView, releaseRunnerNote, releaseRunnerRepoUrlOf,
  releaseRunnerImageRepo, releaseRunnerImageJob, releaseRunnerImageOf, RELEASE_RUNNER_IMAGE_SECRET, RELEASE_RUNNER_IMAGE_FILES, RELEASE_RUNNER_IMAGE_NAMESPACE,
  RELEASE_RUNNER_DEADLINE_SECONDS,
} from './release-runner.mjs';
import {
  RELEASE_VERIFY_SETTLING, RELEASE_VERIFY_CHECK_MS, RELEASE_VERIFY_AGGREGATOR, RELEASE_VERIFY_RESTORE_MS, releaseVerifyRechecks,
  releaseVerifyTarget, releaseVerifyNext, releaseVerifyRestore, releaseVerifyShipRefusal, releaseVerifyOwnerRefusal, RELEASE_VERIFY_OWNER_KEYS,
} from './release-verify.mjs';
import { releaseInstallOf } from '../release-install.mjs';
import { RELEASE_PIN_NAME, releasePinOf } from '../release-pin.mjs';
import {
  RELEASE_TRACK_ROWS, releaseTrackOf, releaseTrackRelease, releaseTrackRows, releaseTrackPodReason, releaseTrackApply, releaseTrackActive,
} from '../release-track.mjs';
import {
  extServicesClient, extServicesRetry, EXT_SERVICES_AUDIENCE, EXT_SERVICES_TOKEN_SECONDS, EXT_SERVICES_URL,
} from './external-services.mjs';
import {
  MY_WORK_SETS, myWorkShow, myWorkShowStale, myWorkQueue, myWorkReads, myWorkReadsBy, myWorkQueueTokenless, myWorkReadPath, myWorkNodesRead, myWorkRelatedMilestones, myWorkMembers, myWorkIssueBoards,
} from './my-work-queue.mjs';
import { jiraQueueRead } from '../jira-queue.mjs';
import {
  SHADOW_RULES, SHADOW_TOLERANCE_MS, shadowInScope, shadowInvolved, shadowItemEvents, shadowCompare,
} from './automation-shadow.mjs';
import {
  BROWSER_CONTEXT_IDLE_MS, BROWSER_CONTEXT_TOUCH_MS, GITHUB_SESSION_COOKIES, BROWSER_CONTEXT_NAME, BROWSER_AGENT_NAME, BROWSER_TARGET_ID, githubCookieParams, githubSessionValue, browserCookieParams,
  browserContextsView, browserContextsSweepPlan, browserHomeNeeded, BROWSER_HOME_URL,
} from './browser-contexts.mjs';
import { githubLoginDriver } from './github-login.mjs';
import { reviewScopeOf } from './review-scope.mjs';
import { commentStyleOf, commentStyleProblems } from '../comment-style.mjs';
import {
  launchDefaultsOf, launchFor, launchProblem, launchModels, LAUNCH_CLIS, LAUNCH_EFFORTS, LAUNCH_MODES,
} from '../launch-options.mjs';
import {
  labPageId, labInstancesFrom, labTarget, labPagesBy,
} from './lab-status.mjs';
import {
  RELEASES_TTL_MS, RELEASES_DOC, RELEASES_DOC_LABELS, releasesAlias, releasesMinor, releasesVersionsIn, releasesQuery, releasesStep3,
  releasesTrim, releasesPrsIn, releasesTestsQuery, releasesChecksOf, releasesTablesOf, releasesPool, releasesMemoryNext, releasesStaging,
  releasesTestsWanted, releasesTestsAnswer, releasesLookup, releasesPrimeKeep, releasesGithubErrors, releasesWithin, RELEASES_IMAGES_BUDGET_MS, releasesHeldBy,
} from './releases-read.mjs';
import {
  TOURS_DOC, TOUR_MAX, CI_FLAKES_DOC, CI_FLAKES_KEY, toursStoreFor, ciFlakesStoreFor,
} from './tours-flakes.mjs';
import {
  cdpSession, evaluate, cleanAttachments, browserUploadFor,
} from './browser-upload.mjs';
import {
  VPN_DOC, VPN_DOC_KEY, VPN_ASK_MS, VPN_SECRETS, VPN_DOC_HOLD_MS, vpnMissing, sharedVpnFor,
} from './shared-vpn.mjs';
import {
  SKILLS_MAP, AI_SKILLS_REF, AI_SKILLS_ROOT, AI_SKILLS_SNAPSHOT, AI_SKILLS_CHECK_MS, SKILL_NAME, SKILL_FILE, SHIPPED_KEY,
  repoOwnsKey, seedKeyFor, untar, fnv, overrideKey, skillDescription, skillFileNames, aiSkillsUnreadable, aiSkillsStoreFor,
} from './ai-skills-store.mjs';

const PORT = Number(process.env.PORT || 8080);
const ROOT = 'https://kubernetes.default.svc';

/*
 * Every call this process makes, counted by kind a minute at a time and served on GET
 * /system/calls: the measure each step of the data-model refactor is checked against (agents/docs/
 * data-model/refactor-plan.md, step 0). Everything outbound goes through `fetch` - the apiserver,
 * the in-cluster services, the registries - so wrapping it once counts them all; execs are
 * counted in podExec and the hub's reads and frames in pump and hubPublish. GitHub is not among
 * them since step B1, nor Jira and Confluence since B2: those calls are external-services-api's,
 * counted there, and here they are `http:external-services-api.dev-system.svc`. The keys are
 * still named below so that a call made from here after all would be counted as what it is: a
 * `github:`, `jira:` or `confluence:` key here would be a regression.
 */
const outboundCalls = callCounter();
const fetchUncounted = globalThis.fetch;

function keyOfServerCall(method, url) {
  let u;

  try {
    u = new URL(url);
  } catch {
    return 'other:unparsed';
  }
  if (`${ u.protocol }//${ u.host }` === ROOT) {
    return `k8s:${ k8sCall(method, `${ u.pathname }${ u.search }`) || `${ method } ${ shapeOf(u.pathname) }` }`;
  }
  if (u.hostname === 'api.github.com') {
    return u.pathname === '/graphql' ? 'github:graphql' : `github:rest ${ method }`;
  }
  if (/(^|\.)jira\./.test(u.hostname)) {
    return 'jira:rest';
  }
  if (/(^|\.)confluence\./.test(u.hostname)) {
    return 'confluence:rest';
  }

  return `http:${ u.hostname }`;
}

globalThis.fetch = (input, init = {}) => {
  const url = typeof input === 'string' ? input : input?.url || String(input);
  const method = String(init?.method || input?.method || 'GET').toUpperCase();
  const key = keyOfServerCall(method, url);

  outboundCalls.count(key);

  return fetchUncounted(input, init).then((response) => {
    // A conditional read the far end answered from its cache: still a call, but a cheap one.
    if (response.status === 304) {
      outboundCalls.count(`${ key.split(':')[0] }:304`);
    }

    return response;
  });
};
const SA = '/var/run/secrets/kubernetes.io/serviceaccount';

/** This pod's own token, read each time: the kubelet rotates the projected file before it expires. */
function saToken() {
  return fs.readFileSync(`${ SA }/token`, 'utf8').trim();
}
const NAMESPACE = process.env.DEV_SYSTEM_NAMESPACE || 'dev-system';
const DEFAULT_REPO = process.env.DEV_REPO || 'rancher/dashboard';
/*
 * What a repository name is, in one place.
 *
 * `owner/name` and nothing else: anything else is a search qualifier somebody typed by accident,
 * and a malformed one makes GitHub reject the whole query rather than ignore the bad part. There
 * were two copies of this and now three callers, which is one copy too many for a rule that
 * decides what a workspace is for.
 */
const REPO_NAME = /^[\w.-]+\/[\w.-]+$/;

const APPS = '/apis/appsplus.io/v1alpha1/apps';
const INSTANCES = '/apis/appsplus.io/v1alpha1/appinstances';
// The App whose installations are per-workspace shares (dashboard-preview), named
// `preview-<ws>` / `storybook-<ws>`. The reconciler removes one whose workspace is gone.
const PREVIEW_APP = 'dashboard-preview';
/** The App new workspaces are made from, and the marker their names carry. See lte.ts. */
const LTE_APP = 'lte-workspace';
const LABEL_WORKSPACE = 'dev.rancher.io/workspace';
const LABEL_APP = 'dev.rancher.io/app';
const LABEL_CLUSTER = 'dev.rancher.io/cluster';
const LABEL_ROLE = 'dev.rancher.io/role';
const SECRET_KIND_LABEL = 'dev.rancher.io/kind';

// -- Kubernetes ------------------------------------------------------------------------------

async function k8s(path, init = {}) {
  const response = await fetch(`${ ROOT }${ path }`, {
    ...init,
    headers: {
      authorization:  `Bearer ${ saToken() }`,
      'content-type': init.method === 'PATCH' ? 'application/merge-patch+json' : 'application/json',
      ...(init.headers || {}),
    },
  });
  const text = await response.text();
  let body = {};
  let parsed = true;

  /*
   * Parsed after the status is checked, not before.
   *
   * It used to `JSON.parse` first, so any error response that was not JSON threw a SyntaxError
   * and the HTTP status was thrown away with it. A 404 for a type this cluster does not have came
   * back through the proxy as an error page and surfaced as `Unexpected non-whitespace character
   * after JSON at position 4` - which is how three reconcilers came to log that, every tick,
   * forever, on every downstream cluster, while the actual answer was "that type is not installed
   * here". The status is what the caller needs to tell one failure from another.
   */
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    parsed = false;
  }

  if (!response.ok) {
    const detail = body.message || (parsed ? '' : text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120));
    const error = new Error(detail ? `${ response.status } from ${ path }: ${ detail }` : `${ response.status } from ${ path }`);

    error.status = response.status;
    throw error;
  }

  if (!parsed) {
    throw new Error(`${ path } answered ${ response.status } with something that is not JSON: ${ text.slice(0, 120) }`);
  }

  return body;
}

/*
 * The Kubernetes objects dev-api reads on a clock, listed once and watched (dev-api/informer.mjs,
 * step 10): the Installations, the workspace-labelled namespaces, Deployments and pods, the tool
 * namespaces, every `dev-terminal` ConfigMap, the automation definitions and the downstream state the
 * agent pod reports. Every process watches, as each serves its pages from its own memory; what is
 * watched and what each change sets off is in watchKubernetes. Its counters are on /system/calls.
 */
const kube = informerFor({
  fetch:   (input, init) => fetch(input, init),
  root:    ROOT,
  headers: () => ({ authorization: `Bearer ${ saToken() }` }),
  log:     (line) => console.log(`[dev-api] informer: ${ line }`),
});

/** A watched kind as a List, `{ items }`, or null when the informer cannot vouch for its copy and the caller should LIST. */
function kubeList(kind) {
  const items = kube.list(kind);

  return items ? { items } : null;
}

/**
 * The Apps Plus installations, or null when there are none to be had.
 *
 * Three reconcilers want this list, and every one of them is right to do nothing when it cannot
 * be read: an empty list would read as "every workspace is gone" and tear all of them down. But
 * on a downstream cluster the type is not installed at all - Apps Plus lives on `local` - so the
 * answer will never arrive, and all three logged a failure on every tick of their loops.
 *
 * A 404 is not doubt, it is an answer: there are no installations here and there never will be.
 * It is said once per reconciler and then not asked again.
 *
 * Since step 10 the answer is the informer's copy whenever it can vouch for it (kubeList), so the
 * loops that ask on a clock no longer reach the apiserver; the LIST below is for a copy that cannot,
 * which is the moment after a start and a watch that has been down for a minute.
 */
const noInstallations = new Set();

async function installations(who) {
  if (noInstallations.has(who)) {
    return null;
  }
  const held = kubeList('instances');

  if (held) {
    return held;
  }
  if (kube.absent('instances')) {
    noInstallations.add(who);
    console.log(`[dev-api] ${ who }: this cluster has no Apps Plus installations type, so there is nothing to reconcile; not asking again.`);

    return null;
  }

  try {
    return await k8s(INSTANCES);
  } catch (e) {
    if (e.status === 404) {
      noInstallations.add(who);
      console.log(`[dev-api] ${ who }: this cluster has no Apps Plus installations type, so there is nothing to reconcile; not asking again.`);

      return null;
    }
    // Doubt rather than an answer: say so and wait for the next tick.
    console.error(`[dev-api] ${ who }: could not list installations, skipping tick:`, e.message || e);

    return null;
  }
}

/** The same call, for a response that is not JSON: a pod's log. */
/**
 * How long one exec may stay quiet before its caller gets whatever arrived.
 *
 * The same two minutes the browser's `podExecOnce` uses. The hang this guards against never
 * settles, so the deadline only decides how long a *working* exec may take.
 */
const EXEC_WAIT_MS = 120000;

/** base64url, for the bearer-token subprotocol below. */
function b64url(text) {
  return Buffer.from(text, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Run one command in a pod and hand back its stdout.
 *
 * The browser has had this for a long time (`podExecOnce`, api.ts) but it reaches the apiserver
 * through Rancher's proxy, which carries the session cookie for it. From in here there is no proxy
 * and no cookie, and the WebSocket Node exposes is the WHATWG one, which **cannot set an
 * Authorization header** - so the token goes where Kubernetes accepts it for exactly this reason,
 * as a subprotocol: `base64url.bearer.authorization.k8s.io.<base64url token>` alongside the channel
 * protocol. This is the same mechanism a browser uses against a bare apiserver, and it is why this
 * needs no dependency: adding `ws` to get a header would be a package for one call, which this file
 * has already declined once (see the CDP note).
 *
 * Every frame is a channel digit then base64. 1 is stdout, which is all any caller here wants; 2 is
 * stderr and 3 is the apiserver's own status, and a command that writes to either has nothing to
 * say to a caller that asked for output.
 *
 * It always settles. An exec the apiserver upgrades and then abandons - a pod going away, a node
 * that stopped answering - fires neither `close` nor `error`, and a promise that never settles in a
 * reconcile loop is a loop that never ticks again.
 */
function podExec(namespace, pod, container, command, waitMs = EXEC_WAIT_MS) {
  outboundCalls.count(execCallKey(namespace, command));

  return new Promise((resolve) => {
    const params = new URLSearchParams({ container, stdout: 'true', stderr: 'true', stdin: 'false', tty: 'false' });

    // Repeated, not comma-joined: this is argv, and a command with a space in an argument has to
    // arrive as that one argument.
    for (const arg of command) {
      params.append('command', arg);
    }

    const url = `${ ROOT.replace(/^http/, 'ws') }/api/v1/namespaces/${ namespace }/pods/${ pod }/exec?${ params }`;
    const decoder = new TextDecoder('utf-8');
    let out = '';
    let settled = false;
    let timer;

    const done = () => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(out + decoder.decode());
    };

    try {
      const socket = new WebSocket(url, [`base64url.bearer.authorization.k8s.io.${ b64url(saToken()) }`, 'base64.channel.k8s.io']);

      timer = setTimeout(() => {
        done();
        try {
          socket.close();
        } catch { /* already gone, which is the case this exists for */ }
      }, waitMs);

      socket.addEventListener('message', (event) => {
        const frame = String(event.data || '');

        if (!frame.startsWith('1')) {
          return;
        }

        try {
          // Streamed, because a character can straddle two frames.
          out += decoder.decode(Buffer.from(frame.slice(1), 'base64'), { stream: true });
        } catch { /* a frame that is not base64 is not output */ }
      });

      socket.addEventListener('close', done);
      socket.addEventListener('error', done);
    } catch {
      done();
    }
  });
}

/** The cluster's settings, read at most every DEV_SETTINGS_HOLD_MS; the env's DEV_* names win over the ConfigMap. */
const devSettingsRefresh = devSettingsReader({ get: (p) => k8s(p), env: process.env });

devSettingsUse(devSettingsFrom({}, process.env));

async function k8sText(path) {
  const response = await fetch(`${ ROOT }${ path }`, { headers: { authorization: `Bearer ${ saToken() }` } });
  const text = await response.text();

  if (!response.ok) {
    const error = new Error(`${ response.status } from ${ path }`);

    error.status = response.status;
    throw error;
  }

  return text;
}

async function create(path, body) {
  try {
    return await k8s(path, { method: 'POST', body: JSON.stringify(body) });
  } catch (e) {
    if (e.status === 409) {
      return null;
    }
    throw e;
  }
}

async function readDoc(name, key) {
  try {
    const map = await k8s(`/api/v1/namespaces/${ NAMESPACE }/configmaps/${ name }`);

    return JSON.parse(map.data?.[key] || 'null') ?? null;
  } catch (e) {
    if (e.status === 404) {
      return null;
    }
    throw e;
  }
}

async function writeDoc(name, key, value, labels = {}) {
  await k8sUpsertConfigMap(k8s, {
    namespace: NAMESPACE,
    name,
    data:      { [key]: JSON.stringify(value) },
    labels:    { 'dev.rancher.io/kind': 'review', ...labels },
  });
}

// -- Callers, and their credentials ---------------------------------------------------------

/**
 * The request being handled, so the credential a handler reaches for can be the caller's.
 *
 * Threaded this way rather than through every signature between the route and `githubOwner`,
 * which names the caller to external-services-api so a GitHub call is made with that person's
 * token: GitHub is called from a dozen places, several of them several calls deep, and a parameter
 * chain through all of them would be a change to everything to serve one thing. The store holds
 * the request rather than the resolved owner, so a handler that never asks for a credential never
 * pays for the lookup.
 */
const callerRequest = new AsyncLocalStorage();

/*
 * The person behind a request, when it came through the aggregator (step C3): believed only beside a
 * token of the aggregator's account minted for this service's audience, which the apiserver vouches
 * for (caller-identity.mjs). A believed person is put on the request as `devCaller`, so a handler can
 * read it from callerRequest's store. Since C4a the page's writes record it (caller-writes.mjs);
 * nothing decides by it yet (step 13, C6). A request that claims nobody is served as before.
 */
const callerIdentity = callerIdentityGate({
  hash:   (token) => crypto.createHash('sha256').update(token).digest('hex'),
  review: async(token, audience) => (await k8s('/apis/authentication.k8s.io/v1/tokenreviews', {
    method: 'POST',
    body:   JSON.stringify({ apiVersion: 'authentication.k8s.io/v1', kind: 'TokenReview', spec: { token, audiences: [audience] } }),
  })).status,
});

/*
 * Every request this process answers, counted by who sent it and what it asked - `ui-aggregator-api:
 * GET /registrar` for one the aggregator vouched for (the `via` of a believed caller), `direct:GET
 * /registrar` for everything else, `refused:GET /registrar` for a claim the gate turned down - beside
 * the outbound calls on /system/calls. Step C3's measure: the page's reads of the moved routes leave
 * `direct` for the aggregator's.
 */
const inboundCalls = callCounter();

/**
 * Whose request this is, worked out from where it came from.
 *
 * An agent calls this service from inside its own workspace's pod, over the ClusterIP, so the
 * source address of the connection is that pod's IP - and a pod is a thing the apiserver can be
 * asked about. Pod IP to pod, pod to namespace, namespace to the workspace's Installation, and
 * the Installation carries `dev.rancher.io/owner`: the person who made the workspace, recorded
 * at the one moment anything knew (see LABEL_OWNER).
 *
 * That is an identity taken from cluster state rather than from the request, which matters,
 * because the request cannot be trusted to say: nothing authenticates a caller to this service.
 * An agent cannot claim to be somebody else without being in that person's workspace.
 *
 * Empty for anything that is not a pod of a workspace - the browser's calls arrive from the
 * apiserver's own proxy - and empty for a workspace made before the label existed, both of
 * which leave the caller to the rules that were there before.
 *
 * Since multi-user phase 1 (P1.1) the pods at an address are looked up once for this and for the
 * route guard's class of the caller (`callerClass.place`, caller-class.mjs), and held by the address and
 * the pod's uid for 15 s: a pod's IP outlives one request and is reused when the pod is replaced, and a
 * placement held a minute let a new pod at an old address answer as the old one.
 */

/**
 * The workspace Installation a request came from, as the two things read off it: its owner, and
 * the repository it works in (`spec.values.repo`, empty for the default). Both empty for a caller
 * that is not a workspace's pod. The guard's class of the same caller is routeGuard.caller's.
 */
async function callerOf(req) {
  const nobody = {
    owner: '', repo: '', workspace: '', rancherUrl: '',
  };

  // A person the aggregator vouched for is a page's caller (step C3's gate), never a workspace pod's:
  // the address is the aggregator's pod, whose namespace (dev-system) would read as a workspace "system".
  if (req?.devCaller) {
    return nobody;
  }
  let ip = String(req?.socket?.remoteAddress || '').replace(/^::ffff:/, '');

  // A write another dev-api process passed on (step 12) arrives from that process's pod; the address it
  // first came from is in a header, believed only when the connection is a dev-api pod's own.
  if (req?.headers?.[WRITE_FORWARD_HOP] && req.headers[WRITE_FORWARD_FROM] && await holderPeerAt(ip)) {
    ip = String(req.headers[WRITE_FORWARD_FROM]).replace(/^::ffff:/, '');
  }

  if (!ip || ip === '127.0.0.1' || ip === '::1') {
    return nobody;
  }

  const placed = await callerClass.place(ip).catch(() => null);
  const workspace = /^dev-(.+)$/.exec(placed?.namespace || '')?.[1] || '';

  if (!workspace) {
    return nobody;
  }
  const instance = placed.instance;

  return {
    owner:      String(instance?.metadata?.labels?.['dev.rancher.io/owner'] || ''),
    repo:       String(instance?.spec?.values?.repo || '').trim(),
    workspace,
    rancherUrl: String(instance?.spec?.values?.rancherUrl || '').trim(),
  };
}

async function ownerOfCaller(req) {
  return (await callerOf(req)).owner;
}

/**
 * Whose secret store answers a request (onboarding P3, P-6): a page's own person, by the principals the
 * aggregator vouched for (secret-stores.mjs, secretOwnerForPerson), else the workspace the call came from.
 * So "as you" is true on a cluster with two people, and a person with no token of their own is asked for theirs.
 */
async function secretOwnerOf(req) {
  if (req?.devCaller) {
    return secretOwnerForPerson((await secretStores.get().catch(() => null))?.items || [], req.devCaller);
  }

  return ownerOfCaller(req);
}

/**
 * The stores themselves: one LIST, shared by every key and every caller for SECRET_STORES_HOLD_MS.
 *
 * Each key used to be a LIST of its own - the VPN's status alone was four every 30 s - for objects
 * that change when the person saves Settings. That save writes the Secret from the browser, so
 * nothing here hears of it: the hold is what bounds how long a new value takes to be used, and a
 * reader that must not miss one (the VPN login) forgets it first.
 */
const secretStores = heldFor(SECRET_STORES_HOLD_MS, () => k8s(`/api/v1/namespaces/${ NAMESPACE }/secrets?labelSelector=${ SECRET_KIND_LABEL }%3Dsecrets`));

/**
 * One key of a person's secret store (multi-user phase 2, storeOf): `caller`'s, an owner name, when it is said, else
 * the acting person's (the loop's, else the request's). Since step B2 dev-api reads none of GH_TOKEN, JIRA_TOKEN and
 * CONFLUENCE_TOKEN here but GH_TOKEN for the environment of a workspace made before step B3 (workspaceGithubToken);
 * what is left is the VPN's login and the like. A read with no person is nobody's, and finds nothing (I5).
 */
async function secretFromStores(key, caller = '') {
  const person = caller ? await people.byOwner(caller) : await personActing();

  return person?.owner ? personStoreValue(person, key) : '';
}

/** A moved store, `dev-u-<id>/secrets`, read by its name and held as the list is; per private namespace. */
const personStoresHeld = new Map();

/**
 * One key of `person`'s own store: `dev-u-<id>/secrets` once the secret-store migration has moved it, else
 * `dev-system/dev-secrets-<owner>` under the canonical name, then under any other name of theirs (I2), counted.
 */
async function personStoreValue(person, key) {
  const scope = people.scope(person);
  const decode = (secret) => (secret?.data?.[key] ? Buffer.from(secret.data[key], 'base64').toString('utf8').trim() : '');

  if (scope?.moved('secrets')) {
    if (!personStoresHeld.has(scope.namespace)) {
      personStoresHeld.set(scope.namespace, heldFor(SECRET_STORES_HOLD_MS, () => k8s(`/api/v1/namespaces/${ scope.namespace }/secrets/${ PERSON_ID_STORE_SECRET }`)
        .catch((e) => (e?.status === 404 ? null : Promise.reject(e)))));
    }

    return decode(await personStoresHeld.get(scope.namespace).get());
  }
  const items = (await secretStores.get()).items;

  for (const name of [person.owner, ...(person.names || [])]) {
    const value = secretFromList(items, key, name);

    if (value) {
      return value;
    }
  }

  return '';
}

/**
 * GH_TOKEN, for a workspace's environment and its checkout - a workspace made before step B3 only:
 * the one thing dev-api still reads it for since step B1, as nobody in particular (`githubToken('')`
 * was). Every call to GitHub is external-services-api's, and since B3 a new workspace's git and gh
 * ask it for the token themselves (wsPrepare, `helper`), so this is called only for a workspace
 * without the helper.
 *
 * TRANSITIONAL (step B3): until the step that contracts the workspaces made before B3. When that step
 * has given every workspace the helper, this goes, and with it the last read of GH_TOKEN in dev-api.
 */
async function workspaceGithubToken() {
  return secretFromStores('GH_TOKEN', '');
}

/*
 * The acting person (multi-user phase 2, P2.4; person-scope.mjs): whom each call is made for. A request's is its
 * caller's, by the guard's class of it (2.2); a loop's is the person `people.run` names. The people are their records,
 * `dev-u-<id>/person` (informer `personRecords`); before person-adopt is applied there is nobody (P2.15).
 */
const people = personScopeFor({
  storage: new AsyncLocalStorage(),
  detach:  (fn) => callerRequest.run(undefined, fn),
  records: peopleRecordsNow,
  // A function: this runs at load, above where the roots are declared, and reading them here is a TDZ error.
  mounts:  () => ({ workspaces: WORKSPACES_ROOT, agent: AGENT_ROOT }),
  log:     (line) => console.error(`[dev-api] people: ${ line }`),
});

/**
 * Every trusted person record: the records and the private namespaces (`dev.rancher.io/kind=person`), each the
 * informer's copy when it can vouch for it, else one LIST; null when either cannot be had. A record counts only in a
 * namespace in no project (person-record.mjs), so one a project owner planted in a `dev-u-*` of their own names nobody.
 */
async function peopleRecordsNow() {
  const list = async(kind, selector) => kubeList(kind) || k8s(`/api/v1/${ kind === 'personNamespaces' ? 'namespaces' : 'configmaps' }?labelSelector=${ encodeURIComponent(selector) }`)
    .catch(() => null);
  const [records, namespaces] = await Promise.all([list('personRecords', PERSON_RECORD_SELECTOR), list('personNamespaces', 'dev.rancher.io/kind=person')]);

  return records && namespaces ? personScopeRecords(records.items, namespaces.items) : null;
}

/** The person a request acts for (2.2), by the guard's class of its caller; null for a service or an unproven caller. */
async function personOf(req) {
  return req ? people.forCaller(await routeGuard.caller(req)) : null;
}

/*
 * GET /me (multi-user P2.2): the caller's record for the page and the agent guide. Before Finish it is a person's
 * route like any other and answers 409 (P2.15; the page reads /system/health's `update.finish` instead), and nobody's
 * record is made by a read (decision 15). `agentFor` names whose the agent pod is, for a caller whose record names none.
 */
const meUsers = heldFor(60_000, () => k8s('/apis/management.cattle.io/v3/users'));

/** The name a person goes by (0.3 item 8): their Rancher user's display name, else username, else id. */
async function meNameOf(userId) {
  const user = ((await meUsers.get().catch(() => null))?.items || []).find((u) => u.metadata?.name === userId);

  return String(user?.displayName || user?.username || userId || '');
}

/**
 * Whether there is nothing to adopt (design review R3-B1's setup form): no secret store, no conversation row and no
 * note. Held for a minute, and forgotten on any write: GET /me runs on every page load, and an unreadable kind counts
 * as something.
 */
const meNothingHeld = heldFor(60_000, async() => {
  const stores = (await secretStores.get().catch(() => null))?.items;
  const rows = await conversationDoc().then((doc) => Object.keys(doc?.items || {}).length, () => 1);

  if (!Array.isArray(stores) || stores.length || rows) {
    return false;
  }
  if (!fs.existsSync(path.join(STRATA_DIR, STRATA_STORES['']))) {
    return true;
  }

  return !Number((await strataDbAt(STRATA_DIR)).prepare('SELECT COUNT(*) AS n FROM notes').get().n);
});

async function meAnswer(req) {
  const caller = req ? await routeGuard.caller(req).catch(() => null) : null;

  if (caller?.class === 'person' && caller.admin === false && caller.user === false) {
    const uid = String(caller.username || '');
    const allRecs = await people.people().catch(() => []);
    const rec = (allRecs || []).find((r) => r.userId === uid) || null;

    return accessPeopleCheck({ caller, record: rec });
  }
  const person = await personOf(req);

  if (!person?.owner) {
    throw failure(403, 'GET /me answers a person, and this caller is nobody\'s.');
  }
  await personFinished();
  const userId = String(person.userId || personIdOf(person.owner) || '');
  // Since phase 3 (P3.3) everyone with a record has a pod of their own: the adopted person's is the one their record
  // names, anyone else's is `dev-u-<id>/agent`, made at its first start. `adopted` says which (decision 12).
  const own = personPodNamespace(person);
  const out = {
    owner:    person.owner,
    userId,
    name:     String(person.displayName || await meNameOf(userId)),
    agentPod: String(person.agentPod || (own ? `${ own }/${ PERSON_POD_NAME }` : '')),
    adopted:  agentPlacesAdopted(person),
    moved:    [...(person.moved || [])],
  };

  if (person.finishedBy && person.finishedBy !== person.owner) {
    out.finishedBy = { owner: person.finishedBy, name: await meNameOf(personIdOf(person.finishedBy)), setup: false };
  }
  if (!out.agentPod) {
    const agent = await people.agent();

    out.agentFor = agent && agent.owner !== person.owner ? String(agent.displayName || await meNameOf(String(agent.userId || ''))) : '';
  }

  return out;
}

/**
 * Whether person adoption is still open. Returns '' once an active adopted person record exists (or when records cannot
 * be read, which personFinished answers 503).
 */
async function personFinish() {
  const adopted = await people.adopted();

  if (adopted === null || adopted) {
    return '';
  }

  return await meNothingHeld.get().catch(() => false) ? 'setup' : 'needed';
}

/**
 * The 409 a person's route answers before Finish (design B2, design review R3-B1), as the guard words it: for a route
 * reached in the guard's report mode, a script, or a tab opened before R2; the page shows the gate's card instead.
 */
async function personUnsaved() {
  const said = await personFinish();
  const finish = ROUTE_GUARD_UNFINISHED[said] ? said : 'needed';

  // `finish` goes in the body as the guard's does (the route table's catch), so the page reads the form either way.
  return Object.assign(failure(409, ROUTE_GUARD_UNFINISHED[finish]), { finish });
}

/** Refused with personUnsaved() until an active adopted person record exists; a 503 when the records cannot be read. */
async function personFinished() {
  const adopted = await people.adopted();

  if (adopted === null) {
    throw failure(503, 'dev-api could not read the person records; ask again.');
  }
  if (!adopted) {
    throw await personUnsaved();
  }
}

/**
 * Fresh-install adoption (`POST /system/adopt`): creates the installing administrator's adopted person record
 * (`dev-u-<id>/person` with `adoptedBy: 'person-adopt'`, `agentPod: 'dev-agents/agent'`, and all kinds already
 * `moved`) when a brand-new cluster has no person records and no legacy data to migrate. Idempotent if an active
 * adopted record already exists; refuses upgraded clusters with legacy data or restored records from an Undo.
 */
async function systemAdoptFresh(req) {
  const all = await peopleRecordsNow();

  if (all === null) {
    throw failure(503, 'dev-api could not read the person records; ask again.');
  }
  if (personScopeAdopted(all)) {
    const existing = all.find((r) => personScopeActive(r) && r.adoptedBy === 'person-adopt');

    return { adopted: true, owner: existing.owner, userId: existing.userId, wrote: [] };
  }
  if (all.length > 0) {
    throw failure(409, 'Person records already exist on this cluster; fresh-install adoption only runs when there are none.');
  }
  if (!(await meNothingHeld.get().catch(() => false))) {
    throw failure(409, 'Existing Workbench data was found on this cluster; fresh-install adoption only runs on a fresh install.');
  }
  const caller = await routeGuard.caller(req);
  const userId = String(caller?.username || '');

  if (!personIdValid(userId)) {
    throw failure(400, 'Fresh-install adoption must be called by a Rancher user.');
  }
  const mounts = personRecordMounts(await k8s(`/apis/apps/v1/namespaces/${ NAMESPACE }/deployments/dev-api`), 'api');
  const displayName = await meNameOf(userId);
  const { record, wrote } = await personEnsure({
    k8s,
    fs,
    userId,
    displayName,
    adopt: {
      ...personRecordLegacyPlaces(mounts),
      agentPod:   PERSON_RECORD_AGENT_POD,
      moved:      [...PERSON_RECORD_KINDS],
      finishedBy: '',
    },
    reader: WS_PERSON_READER,
    mounts,
  });

  // Seed empty secrets Secret and prefs ConfigMap in the new person namespace so fresh-install reads answer 200
  // instead of spamming 404s before the user saves their first token or preference.
  const personNs = personIdNamespace(userId);
  const personLabels = { 'dev.rancher.io/owner': record.owner, 'dev.rancher.io/user': userId };

  await k8s(`/api/v1/namespaces/${ personNs }/secrets`, {
    method: 'POST',
    body:   JSON.stringify({
      apiVersion: 'v1',
      kind:       'Secret',
      type:       'Opaque',
      metadata:   { namespace: personNs, name: PERSON_ID_STORE_SECRET, labels: { [SECRET_KIND_LABEL]: 'secrets', ...personLabels } },
      data:       {},
    }),
  }).catch((e) => (e?.status === 409 ? null : Promise.reject(e)));
  await k8s(`/api/v1/namespaces/${ personNs }/configmaps`, {
    method: 'POST',
    body:   JSON.stringify({
      apiVersion: 'v1',
      kind:       'ConfigMap',
      metadata:   { namespace: personNs, name: 'prefs', labels: { 'dev.rancher.io/kind': 'prefs', ...personLabels } },
      data:       { 'prefs.json': '{}\n' },
    }),
  }).catch((e) => (e?.status === 409 ? null : Promise.reject(e)));

  meNothingHeld.forget();
  const deadline = Date.now() + 3_000;

  while (Date.now() < deadline && !(await people.adopted().catch(() => false))) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  return { adopted: true, owner: record.owner, userId: record.userId, wrote };
}

/** Records being made, one call per user at a time (person-record.mjs's personEnsure asks for that). */
const personMaking = new Map();

/**
 * A record for someone who has none, once person-adopt is applied: made on an administrator's first person route
 * (2.1), with its namespace, Roles and home under `/dev-users`. personEnsure never rewrites a record, and answers none
 * for one that is restored or removed: that person is refused rather than given a second home.
 */
function personMade(person) {
  const userId = String(person.userId || '');

  if (!personMaking.has(userId)) {
    personMaking.set(userId, (async() => {
      const user = ((await meUsers.get().catch(() => null))?.items || []).find((u) => u.metadata?.name === userId);
      const { record } = await personEnsure({
        k8s,
        fs,
        userId,
        displayName: String(user?.displayName || user?.username || ''),
        reader:      WS_PERSON_READER,
        mounts:      personRecordMounts(await k8s(`/apis/apps/v1/namespaces/${ NAMESPACE }/deployments/dev-api`), 'api'),
      });

      if (!record) {
        throw failure(409, 'Your Workbench record was put back by an Undo, so nothing is saved for you until Workbench\'s update is finished again.');
      }

      return record;
    })().finally(() => personMaking.delete(userId)));
  }

  return personMaking.get(userId);
}

/**
 * Whose own data a request reaches (2.1, 2.2): the caller's record, which for the agent pod is its person's. Until
 * every migration R2 needs is applied nobody's, read or write: a 409 that says what is unfinished (P2.15, N=21).
 * After it, someone with no record has one made when they may use Workbench in phase 3: an administrator, or anyone
 * the apiserver lets use Workbench's API (`user`: Workbench's user ClusterRoles, decision 16, N=42). A caller who is
 * nobody's, or neither, is refused.
 */
async function personHere(req) {
  const person = await personOf(req);

  // First, for a record too: a Finish stopped after person-adopt has records, but not yet the places R2 reads (N=21).
  await personFinished();
  if (person?.owner && person.record !== false) {
    return person;
  }
  if (!person?.owner) {
    throw failure(403, 'This is a person\'s own, and this caller is nobody\'s.');
  }
  const caller = await routeGuard.caller(req);

  if (caller?.admin !== true && caller?.user !== true) {
    throw failure(403, 'Only an administrator can use this yet.');
  }

  return personMade(person);
}

// -- A person's own agent pod (multi-user phase 3, P3.2 and P3.3) --------------------------------------------------
//
// person-pod.mjs builds it and decides what to send; this reads the cluster and sends it. POST /me/agent/start makes
// what is missing and scales it to 1, POST /me/agent/restart applies a waiting template (a new tree) though something
// runs, and the lease holder tends each running pod every minute: the seed copied again when it moves, a template
// applied once nothing runs, and the pod stopped after two hours idle. The adopted person is never acted on: their pod
// is `dev-agents/agent` (decision 4). GET /me/agent says which pod is the caller's, its state and where its person's
// credential and login are (agent-places.mjs, the one place rule).

/** Where the node keeps Workbench's folder (homes under `users/`, the shared tools under `tools/`) and the trees, off dev-api's own mounts. */
const personPodRoots = heldFor(10 * 60_000, async() => {
  const mounts = personRecordMounts(await k8s(`/apis/apps/v1/namespaces/${ NAMESPACE }/deployments/dev-api`), 'api');
  const node = (mount) => Object.keys(mounts).find((at) => mounts[at] === mount) || '';
  const users = node(PERSON_RECORD_MOUNTS.users);
  const treesRoot = node(PERSON_RECORD_MOUNTS.workspaces);

  if (!/\/users$/.test(users) || !treesRoot) {
    throw failure(503, 'dev-api cannot tell where the node keeps people\'s homes and trees, so no agent pod is made.');
  }

  return { nodeRoot: users.replace(/\/users$/, ''), treesRoot };
});

/** The trees `person`'s pod mounts: their workspaces on this cluster (decision 6; phase 6 adds what is shared with them). */
async function personPodTreesFor(person) {
  const instances = await installations('agent pods');

  if (!instances) {
    throw failure(503, 'dev-api could not read the workspaces, so it cannot say which your agent mounts.');
  }
  const names = new Set([person.owner, ...(person.names || [])].map(String).filter(Boolean));
  const own = (instances.items || []).filter((i) => i.spec?.app !== PREVIEW_APP && i.spec?.namespace === `dev-${ i.metadata?.name }` &&
    (i.metadata?.labels?.[LABEL_CLUSTER] || 'local') === 'local' && names.has(String(i.metadata?.labels?.['dev.rancher.io/owner'] || ''))).map((i) => i.metadata.name);
  const shared = projectMembersSharedTreesFor({
    userId: person.userId, memberships: projectMembersState.current, instances: instances.items || [], previewApp: PREVIEW_APP,
  });

  return [...new Set([...own, ...shared])].sort();
}

/**
 * A person's own pod's conversations, from its agents-api (2.5) as the listing last heard them (agentsListingTurns), or
 * null when they cannot be said: a list never heard, or none read for three floors. Null holds the pod as busy, so
 * nothing is restarted or stopped on a guess.
 */
async function personPodConversations(person) {
  const had = agentsHeldPods.get(String(person?.owner || ''));

  return had?.held.rev && Date.now() - had.readAt < 3 * AGENTS_LISTING_FLOOR_MS ? agentsListingTurns(had.held) : null;
}

/** Each person's terminal and chat streams to their own pod, `{ open, at }` by user id: P3.4 counts them here as it routes them. */
const personPodStreams = new Map();

/** What runs in `person`'s pod that a restart would stop (person-pod.mjs personPodBusy). */
async function personPodBusyOf(person) {
  const [conversations, runs] = await Promise.all([
    personPodConversations(person).catch(() => null),
    people.run(person, async() => autoRunNames().flatMap((name) => autoRuns(name).filter((r) => LIVE_RUN_STATES.has(r.state)))).catch(() => null),
  ]);

  return personPodBusy({ conversations, runs });
}

/** Read one object of a pod's, null when absent. dev-api may make a Role it cannot read: unreadable is taken as absent, and its create's 409 says otherwise. */
function personPodRead(at) {
  return k8s(at).catch((e) => ([404, 403].includes(e?.status) ? null : Promise.reject(e)));
}

/**
 * The adopted pod's claude and agy, copied to the node's shared tools folder (seed/agent/share-tools.sh) for a person's
 * pod to link: it never installs its own (D2). Asked before each start or restart, at most every ten minutes, since an
 * unchanged copy costs two `stat`s. A copy that did not happen is not held, so the next start asks again.
 */
const personPodTools = heldFor(10 * 60_000, async() => {
  const pod = await agentPod();
  const out = pod ? await podExec(pod.metadata.namespace, pod.metadata.name, AGENT_CONTAINER, ['/bin/sh', '/seed/share-tools.sh'], 120_000) : '';

  if (!/^(shared|kept|missing|skipped) claude/m.test(out)) {
    throw new Error(pod ? `share-tools.sh said: ${ out.trim().slice(-200) || 'nothing' }` : 'the adopted agent pod is not running');
  }

  return out.trim();
});

/**
 * Bring `person`'s pod to what it should be, as personPodActions says, and say what was sent. `tend` is the minute's
 * loop: it reads only the seed's copy and the Deployment, the rest having been made by the start.
 */
async function personPodApply(person, {
  start = false, restart = false, idle = false, busy = null, state = null, tend = false,
} = {}) {
  if (!personPodNamespace(person)) {
    return [];
  }
  if (start || restart) {
    // A pod with no shared CLI still starts: its pane says claude is missing, which beats no pod at all.
    await personPodTools.get().catch((e) => console.error(`[dev-api] agent pod of ${ person.owner }: the shared CLI was not copied: ${ e?.message || e }`));
    // Its person's hooks workspace, the first time their pod starts (plan 2.9).
    await privateHooksEnsure(person).catch((e) => console.error(`[dev-api] agent pod of ${ person.owner }: no hooks workspace: ${ e?.message || e }`));
  }
  const [roots, trees, seed] = await Promise.all([
    personPodRoots.get(), personPodTreesFor(person), k8s(`/api/v1/namespaces/${ AGENT_NAMESPACE }/configmaps/${ AGENT_SEED_MAP }`),
  ]);
  const want = personPodObjects({
    person, ...roots, trees, seed,
  });
  const read = await Promise.all(want.objects.map((o) => (tend && !['seed', 'deployment'].includes(o.key) ? true : personPodRead(`${ o.collection }/${ o.name }`))));
  const at = (key) => read[want.objects.findIndex((o) => o.key === key)];
  const have = { exists: want.objects.filter((o, i) => read[i]).map((o) => o.key), deployment: at('deployment'), seed: at('seed') };
  const actions = personPodActions({
    person, want, have, start, restart, idle, state, busy: busy || (have.deployment ? await personPodBusyOf(person) : null), version: releaseCopyState.release,
  });

  for (const action of actions) {
    await k8s(action.path, { method: action.method, body: JSON.stringify(action.body) }).catch((e) => {
      // Made meanwhile by another call: what it made is what was wanted.
      if (!(action.method === 'POST' && e?.status === 409)) {
        throw e;
      }
    });
  }
  if (actions.length) {
    console.log(`[dev-api] agent pod of ${ person.owner }: ${ actions.map((a) => a.why).join('; ') }.`);
  }

  return actions;
}

/** A pod's Deployment, its pods and their events, and the state they make (person-pod.mjs personPodState). */
async function personPodLook(namespace) {
  const [deployment, pods, events] = await Promise.all([
    personPodRead(`/apis/apps/v1/namespaces/${ namespace }/deployments/${ PERSON_POD_NAME }`),
    k8s(`/api/v1/namespaces/${ namespace }/pods?labelSelector=app%3D${ PERSON_POD_NAME }`).catch(() => null),
    k8s(`/api/v1/namespaces/${ namespace }/events?fieldSelector=${ encodeURIComponent('reason=FailedMount') }`).catch(() => null),
  ]);

  const state = personPodState({ deployment, pods: pods?.items || [], events: events?.items || [] });
  const up = personPodUp(pods?.items || []);

  // Two things (N=45): `up`, a pod to exec into and supervise, and the state's `running`, agents-api answering (Ready),
  // which the drawer shows. Only that exec starts agents-api, so the supervisor reads `up` and never waits on Ready.
  personPodRunning.set(namespace, { at: Date.now(), running: up });

  return { deployment, state, up };
}

/**
 * GET /me/agent (2.3, design review 7.2): `{ pod, adopted, state, reason, message, since, restart, places }`, the
 * caller's own pod whether the page or the pod asks.
 */
async function personAgentAnswer(req) {
  const person = await personHere(req);
  const adopted = agentPlacesAdopted(person);
  const namespace = adopted ? AGENT_NAMESPACE : personPodNamespace(person);
  const { deployment, state, up } = await personPodLook(namespace);
  let restart = { pending: false, workspaces: [], busy: [] };

  // Up and not answering yet: agents-api is started by the supervisor's exec, asked now rather than at its next read
  // (N=45). The drawer, which waits for `running`, makes no read of its own meanwhile.
  if (!adopted && up && state.state !== 'running') {
    agentsApiOwn.of(person.owner, namespace).call('/healthz').catch(() => null);
  }
  if (!adopted && deployment) {
    const want = personPodObjects({
      person, ...(await personPodRoots.get()), trees: await personPodTreesFor(person),
    });

    restart = personPodRestart({ live: deployment, want, busy: await personPodBusyOf(person) });
  }

  return {
    pod: `${ namespace }/${ PERSON_POD_NAME }`, podName: up?.metadata?.name || '', adopted, ...state, restart, places: agentPlaces(person),
  };
}

/** POST /me/agent/start and /restart: the caller's own pod, made and started, or restarted for its trees. */
async function personAgentStart(req, { restart = false } = {}) {
  const person = await personHere(req);

  if (agentPlacesAdopted(person)) {
    if (restart) {
      throw failure(409, 'Your agent is this Rancher\'s original one: it mounts every workspace already, and is never restarted for one.');
    }

    return personAgentAnswer(req);
  }
  if (noAgentPod) {
    throw failure(409, 'Agents run on the cluster Workbench is installed on, not this one.');
  }
  await personPodApply(person, { start: !restart, restart });
  if (!restart) {
    await personBrowserApply(person, { start: true }).catch((e) => console.error(`[dev-api] browser pod of ${ person.owner }: ${ e?.message || e }`));
  }

  return personAgentAnswer(req);
}

/** A person's browser Deployment, pods, and FailedMount events, as personBrowserState reads them (P4.1). */
async function personBrowserLook(namespace, name) {
  const [deployment, pods, events] = await Promise.all([
    personPodRead(`/apis/apps/v1/namespaces/${ namespace }/deployments/${ name }`),
    k8s(`/api/v1/namespaces/${ namespace }/pods?labelSelector=app%3D${ name }`).catch(() => null),
    k8s(`/api/v1/namespaces/${ namespace }/events?fieldSelector=${ encodeURIComponent('reason=FailedMount') }`).catch(() => null),
  ]);

  return { deployment, state: personBrowserState({ deployment, pods: pods?.items || [], events: events?.items || [] }) };
}

/** Bring a non-adopted person's browser pod to the desired state (`start` or `idle`). Never touches the adopted browser. */
async function personBrowserApply(person, { start = false, idle = false } = {}) {
  if (!personBrowserNamespace(person)) {
    return [];
  }
  const [roots, src] = await Promise.all([
    personPodRoots.get(),
    start ? personPodRead(`/api/v1/namespaces/${ NAMESPACE }/configmaps/${ PERSON_BROWSER_SERVICES_SRC }`) : null,
  ]);
  const want = personBrowserObjects({
    person, nodeRoot: roots.nodeRoot, services: src, apiserverSources: networkPolicySources.known(),
  });

  if (!want) {
    return [];
  }
  const read = await Promise.all(want.objects.map((o) => (idle && o.key !== 'deployment' ? true : personPodRead(`${ o.collection }/${ o.name }`))));
  const at = (key) => read[want.objects.findIndex((o) => o.key === key)];
  const have = { exists: want.objects.filter((o, i) => read[i]).map((o) => o.key), deployment: at('deployment'), services: at('services') };
  const actions = personBrowserActions({
    person, want, have, start, idle, version: releaseCopyState.release,
  });

  for (const action of actions) {
    await k8s(action.path, { method: action.method, body: JSON.stringify(action.body) }).catch((e) => {
      if (!(action.method === 'POST' && e?.status === 409)) {
        throw e;
      }
    });
  }
  if (actions.length) {
    console.log(`[dev-api] browser pod of ${ person.owner }: ${ actions.map((a) => a.why).join('; ') }.`);
  }

  return actions;
}

/** GET /me/browser (P4.1): where the caller's own GitHub browser is served and its pod state. */
async function personBrowserAnswer(req) {
  const person = await personHere(req);
  const place = personBrowserPlace(person);
  const { state } = await personBrowserLook(place.namespace, place.service);

  return {
    pod: `${ place.namespace }/${ place.service }`, namespace: place.namespace, service: place.service, adopted: place.adopted, desktopUrl: place.desktopPath, ...state,
  };
}

/** POST /me/browser/start (P4.1): start the caller's own browser pod on demand; adopted browser is untouched. */
async function personBrowserStart(req) {
  const person = await personHere(req);

  if (personBrowserAdopted(person)) {
    return personBrowserAnswer(req);
  }
  if (noAgentPod) {
    throw failure(409, 'Browsers run on the cluster Workbench is installed on, not this one.');
  }
  await personBrowserApply(person, { start: true });

  return personBrowserAnswer(req);
}

const EC2_RANCHER_CM = 'rancher-ec2';
const EC2_RANCHER_LEGACY_CM = 'dev-rancher-ec2';
const EC2_RANCHER_KEY = 'instances.json';

/** GET /me/ranchers/ec2 (P4.5, F24): the caller's own EC2 Ranchers from `dev-u-<id>/rancher-ec2`, or adopted `dev-system/dev-rancher-ec2`. */
async function personEc2RanchersGet(req) {
  const person = await personHere(req);
  const ns = personIdNamespace(String(person.userId || ''));
  let cm = ns ? await k8s(`/api/v1/namespaces/${ ns }/configmaps/${ EC2_RANCHER_CM }`).catch((e) => (e?.status === 404 ? null : Promise.reject(e))) : null;

  if (!cm && personBrowserAdopted(person)) {
    cm = await k8s(`/api/v1/namespaces/${ NAMESPACE }/configmaps/${ EC2_RANCHER_LEGACY_CM }`).catch((e) => (e?.status === 404 ? null : Promise.reject(e)));
  }
  const raw = cm?.data?.[EC2_RANCHER_KEY];

  if (typeof raw !== 'string' || !raw.trim()) {
    return { instances: [], at: '' };
  }
  try {
    const parsed = JSON.parse(raw);

    return {
      instances: Array.isArray(parsed?.instances) ? parsed.instances : [],
      at:        String(parsed?.at || ''),
    };
  } catch {
    return { instances: [], at: '' };
  }
}

/** PUT /me/ranchers/ec2 (P4.5, F24): write the caller's own EC2 Ranchers list into `dev-u-<id>/rancher-ec2`. */
async function personEc2RanchersPut(req, body) {
  const person = await personHere(req);
  const ns = personIdNamespace(String(person.userId || ''));

  if (!ns) {
    throw failure(400, 'No personal namespace for caller.');
  }
  const instances = Array.isArray(body?.instances) ? body.instances : [];
  const doc = { at: String(body?.at || new Date().toISOString()), instances };

  await k8sUpsertConfigMap(k8s, {
    namespace: ns,
    name:      EC2_RANCHER_CM,
    data:      { [EC2_RANCHER_KEY]: JSON.stringify(doc) },
    labels:    { 'dev.rancher.io/kind': 'rancher-ec2', 'dev.rancher.io/owner': String(person.owner) },
  });

  return doc;
}

const SYSTEM_FS_MAX_BYTES = 10 * 1024 * 1024;

function systemFsPath(url) {
  const raw = String(url.searchParams.get('path') || '/').trim() || '/';

  if (!raw.startsWith('/') || raw.includes('\0')) {
    throw failure(400, 'path must be an absolute path.');
  }

  return raw;
}

function systemFsQuote(s) {
  return `'${ String(s).replace(/'/g, "'\\''") }'`;
}

/** GET /system/fs (P4.8, F38, `a`): read-only directory listing from the adopted agent pod. */
async function systemFsList(url) {
  const dir = systemFsPath(url);
  const pod = await agentPod();
  const q = systemFsQuote(dir);
  const out = await podExec(
    pod.metadata.namespace,
    pod.metadata.name,
    AGENT_CONTAINER,
    ['/bin/sh', '-c', `find ${ q } -maxdepth 1 -mindepth 1 -printf '${ FIND_FORMAT }' 2>/tmp/.fs-err; echo "FS-RC $?"; head -c 400 /tmp/.fs-err 2>/dev/null; rm -f /tmp/.fs-err`],
    30_000,
  );
  const rc = /FS-RC (\d+)/.exec(out);

  if (!rc) {
    throw failure(502, `${ dir } could not be read from the agent pod.`);
  }
  const listing = parseListing(out);

  if (rc[1] !== '0' && !listing.entries.length) {
    const why = out.split('FS-RC')[1]?.split('\n').slice(1).join(' ').trim();

    throw failure(404, why || `${ dir } could not be read.`);
  }

  return { path: dir, ...listing };
}

/** GET /system/fs/file (P4.8, F38, `a`): read-only file bytes (base64) from the adopted agent pod. */
async function systemFsFile(url) {
  const file = systemFsPath(url);
  const pod = await agentPod();
  const q = systemFsQuote(file);
  const statOut = await podExec(
    pod.metadata.namespace,
    pod.metadata.name,
    AGENT_CONTAINER,
    ['/bin/sh', '-c', `if [ -d ${ q } ]; then echo "dir 0"; elif [ -f ${ q } ]; then printf "file "; stat -c %s ${ q } 2>/dev/null || wc -c < ${ q }; else echo "none 0"; fi`],
    15_000,
  );
  const [kind = 'none', sizeRaw = '0'] = statOut.trim().split(/\s+/);
  const size = Number(sizeRaw) || 0;

  if (kind === 'dir') {
    throw failure(400, `${ file } is a directory.`);
  }
  if (kind !== 'file') {
    throw failure(404, `${ file } does not exist.`);
  }
  if (size > SYSTEM_FS_MAX_BYTES) {
    throw failure(413, `File is too large to read here (${ Math.round(size / 1024 / 1024) } MB).`);
  }
  const base64 = (await podExec(
    pod.metadata.namespace,
    pod.metadata.name,
    AGENT_CONTAINER,
    ['/bin/sh', '-c', `{ base64 -w0 ${ q } 2>/dev/null || base64 ${ q } | tr -d '\\n'; }; echo`],
    30_000,
  )).trim();

  return {
    path: file, kind: 'file', size, base64,
  };
}

/**
 * PUT /me/agent-credential (P3.5, S23): `{ spec: { token, user, tokenId } }`, the Rancher token the page minted for the
 * caller's own agent, written into the place agentPlaces names for them and nowhere else: their own namespace's, or the
 * adopted person's old place until its migration is applied. The person is the proven caller, never the body, and only
 * their page writes it, not their pod or a workspace: before this route every panel wrote the one adopted pod's Secret,
 * so its panes acted as whoever opened a panel last (N=41). The data is replaced and the rest kept, so the migration's
 * record of what it copied stays on the copy. Answers the place, never the token, and never 404 or 405, which the page
 * takes for a dev-api without this route.
 */
async function personAgentCredentialPut(req, body) {
  if ((await routeGuard.caller(req))?.class !== 'person') {
    throw failure(403, 'Only your own page writes your agent\'s Rancher token.');
  }
  const person = await personHere(req);
  const { token, user = '', tokenId = '' } = body?.spec || {};

  if (typeof token !== 'string' || !/^[\x21-\x7e]{1,512}$/.test(token) || ![user, tokenId].every((v) => typeof v === 'string' && /^[\w:.@-]{0,128}$/.test(v))) {
    throw failure(422, 'spec: token (printable, at most 512), user and tokenId (names, at most 128).');
  }
  if (!user || user !== person.userId) {
    throw failure(403, `An agent's Rancher token is written only as its own person's: ${ user || 'none' } is not ${ person.userId || 'a Rancher user' }.`);
  }
  const place = agentPlaces(person)?.credential;

  if (!place) {
    throw failure(403, 'This person has no agent of their own.');
  }
  const b64 = (v) => Buffer.from(v).toString('base64');
  const data = { token: b64(token), user: b64(user), tokenId: b64(tokenId) };

  await k8sUpsertSecret(k8s, {
    namespace:       place.namespace,
    name:            place.name,
    data,
    labels:          { 'dev.rancher.io/owner': String(person.owner) },
    retryOnConflict: true,
  }).catch((e) => Promise.reject(failure(503, `Your agent's Rancher token could not be written to ${ place.namespace }/${ place.name }: ${ String(e?.message || e).slice(0, 200) }`)));

  return { place: `${ place.namespace }/${ place.name }`, user, tokenId };
}

/**
 * The conversations waiting for `person`'s pod to restart (plan 2.1 rev 1), kept in their namespace so a dev-api restart
 * keeps them, and changed by `change(list)` under the read's resourceVersion: two writers cannot both win.
 */
async function personPodWaiting(person, change = null) {
  const namespace = personPodNamespace(person);
  const at = `/api/v1/namespaces/${ namespace }/configmaps/${ PERSON_POD_WAITING }`;
  const held = namespace ? await personPodRead(at) : null;
  const list = personPodWaitingParse(held);

  if (!namespace || !change) {
    personPodWaitingIds.set(String(person?.owner || ''), new Set(list.map((w) => w.id)));

    return list;
  }
  const next = change(list);
  const body = JSON.stringify(personPodWaitingBody(namespace, next, held?.metadata?.resourceVersion));

  await (held ? k8s(at, { method: 'PUT', body }) : k8s(`/api/v1/namespaces/${ namespace }/configmaps`, { method: 'POST', body }));
  personPodWaitingIds.set(String(person?.owner || ''), new Set(next.map((w) => w.id)));

  return next;
}

/** The ids each person's waiting conversations have, by owner, as last read or written: what their list marks `waiting`. */
const personPodWaitingIds = new Map();

/** `person`'s waiting ids, read once per process and then kept by every read and write of the list. */
async function personPodWaitingOf(person) {
  const owner = String(person?.owner || '');

  if (!personPodWaitingIds.has(owner)) {
    await personPodWaiting(person).catch(() => null);
  }

  return personPodWaitingIds.get(owner) || new Set();
}

/**
 * A waiting conversation started, or its tab closed: it no longer waits. conversationCreate records one with
 * personPodWaitingAdd when personPodWaits says the pod does not mount its workspace yet.
 */
async function personPodWaitingClosed(person, id) {
  await personPodWaiting(person, (list) => personPodWaitingDrop(list, id));
}

/**
 * Start a waiting conversation in its person's pod (P3.4): made there when it was asked for, with its first message
 * queued, so this starts its pane, as that person, which opens with the message. Patient, since the pod has just come up.
 */
async function personPodConversationStart(person, entry) {
  await people.run(person, async() => {
    await conversationPaneStart(entry.id, '', { patient: true });
    conversationsRing(entry.id);
  });

  return true;
}

/** Once the pod runs with their trees, each waiting conversation is started once, and dropped as it is. */
async function personPodWaitingStart(person, { live, state }) {
  for (const entry of personPodWaitingDue(await personPodWaiting(person), { live, state })) {
    if (await personPodConversationStart(person, entry).catch(() => false)) {
      await personPodWaitingClosed(person, entry.id);
    }
  }
}

/** The last moment each running pod ran something, as this process saw it, by user id; first sight counts as now. */
const personPodSince = new Map();
const PERSON_POD_EVERY_MS = 60_000;

/**
 * The lease holder's minute (2.1's lifecycle): each person's running pod tended, the adopted person's never. A pod
 * whose busy state cannot be read is busy, so nothing is stopped or restarted on a guess.
 */
const personPodTick = singleFlight(async() => {
  if (!auto.holder || noAgentPod) {
    return;
  }
  for (const person of (await people.people().catch(() => null)) || []) {
    const namespace = personPodNamespace(person);

    if (!namespace) {
      continue;
    }
    try {
      const { deployment, state } = await personPodLook(namespace);

      if (!Number(deployment?.spec?.replicas || 0)) {
        personPodSince.delete(person.userId);
        continue;
      }
      const busy = await personPodBusyOf(person);
      const now = Date.now();
      const streams = personPodStreams.get(person.userId) || { open: 0, at: 0 };
      const since = Math.max(personPodSince.get(person.userId) || now, !busy.known || busy.items.length ? now : 0, Number(streams.at) || 0,
        Date.parse(deployment.metadata?.annotations?.[PERSON_POD_ANNOTATIONS.since] || '') || 0);

      personPodSince.set(person.userId, since);
      const idle = personPodIdle({ busy, streams: streams.open, since, now });

      await personPodApply(person, {
        busy, state, idle, tend: true,
      });
      if (idle) {
        await personBrowserApply(person, { idle: true }).catch((e) => console.log(`[dev-api] browser pod of ${ person.owner }: ${ e?.message || e }`));
      }
      await personPodWaitingStart(person, { live: deployment, state });
    } catch (e) {
      console.log(`[dev-api] agent pod of ${ person.owner }: ${ e?.message || e }`);
    }
  }
});

/**
 * Whom the code running now acts for: the request being handled, else the person the loop runs for. The request comes
 * first because the hub reads a subscriber's topic as that subscriber (callerRequest) from inside whatever loop
 * published it; `people.run` leaves any request it was started under, so a loop's person is never a request's.
 */
async function personActing() {
  const req = callerRequest.getStore();

  return req ? personOf(req) : people.acting();
}

/**
 * The owner name a request's calls are made as. A page's person by the store their names find (secretOwnerOf), so a
 * store kept under a name derived before I2 is still theirs until it is moved; anyone else's by personOf.
 */
async function personOwnerOf(req) {
  if (!req) {
    return '';
  }

  return req.devCaller ? secretOwnerOf(req) : String((await personOf(req))?.owner || '');
}

/**
 * Run `fn` as the person an owner name is; for something nobody owns, as the person the agent pod acts for, whose
 * everything unowned is until the owners migration names an owner for it (spec section 6). With neither, `fn` runs as
 * nobody, and every call it makes for a person is refused.
 */
async function personAs(owner, fn) {
  const person = owner ? await people.byOwner(owner) : await people.agent();

  return person ? people.run(person, fn) : fn();
}

/**
 * A loop that is not yet each person's own (P2.8 to P2.12 move them onto people.each) runs as the person the agent
 * pod acts for, the adopted person, so it acts for nobody new. Before Finish there is no such person, and it does not
 * run.
 */
async function personAgentLoop(fn) {
  const person = await people.agent();

  return person ? people.run(person, fn) : undefined;
}

// ── Jira and Confluence, through external-services-api ───────────────────────────────────────
//
// Jira and Confluence (the cluster's jiraBase and confluenceBase settings), lifted from the harness (api-service/src/jira.ts), which
// reached them the same way: a *Server* personal access token is a bearer token, not Jira Cloud's
// `email:token` basic auth. Neither sends CORS headers, so a browser cannot call them; the page and
// the agents ask dev-api, by the same routes as ever.
//
// Since step B2 of the data-model refactor dev-api holds neither token and calls neither service:
// external-services-api does both (ext-api/jira-service.mjs, ext-api/confluence-service.mjs), as it
// does GitHub since B1, reached with the same client. What stays here is what uses dev-api's own
// disk - the triage records, the log of what was changed, the evidence a workspace holds - and every
// route's path and answer, since the page and the skills call them. Confluence has nothing of the
// kind, so its routes are passed on whole; Jira is one REST call at a time (`jiraFetch`), which is
// what the triage code below was always written against.
//
// Whose token a call is made with is still dev-api's to say, by the rule GitHub's calls use
// (githubOwner): the owner of the workspace an agent called from, '' for a page.

/** Where Jira is, for the links an answer carries (the `jiraBase` setting); the calls themselves are external-services-api's. */
function jiraBase() {
  return devSettings().jiraBase;
}
/**
 * The most of one file that goes onto a ticket: external-services-api's JIRA_ATTACHMENT_MAX_BYTES,
 * checked here before the file is read so a recording too long to send is a 413 that says so. A
 * test keeps the two equal.
 */
const JIRA_ATTACHMENT_MAX = 256 * 1024 * 1024;

/** One call to external-services-api for Jira or Confluence (`what`), as the caller. */
async function atlassianCall(what, path, {
  method = 'GET', body, bytes, timeoutMs, owner,
} = {}) {
  return extServices.call(path, {
    what, method, body, bytes, owner: await githubOwner(owner), ...(timeoutMs ? { timeoutMs } : {}),
  });
}

/**
 * One Jira REST call, made by external-services-api with the caller's token.
 *
 * The contract it had when it called Jira itself, so the triage code below did not change with the
 * move: `pathAndQuery` is everything after the host and starts with `/rest/` (the service refuses
 * anything else), `init.body` is the JSON to send, a 2xx answers Jira's JSON (null for a 204, a
 * transition's answer), and anything else throws Jira's status with what Jira said. The service not
 * answering is the 503 that says so (external-services.mjs), marked `unavailable`.
 */
async function jiraFetch(pathAndQuery, init = {}) {
  const sent = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
  const answer = await atlassianCall('jira', '/jira/rest', {
    method: 'POST',
    body:   { method: String(init.method || 'GET').toUpperCase(), path: pathAndQuery, ...(sent !== undefined && sent !== null ? { body: sent } : {}) },
  });

  if (!(answer?.status >= 200 && answer.status < 300)) {
    const said = typeof answer?.body === 'string' ? answer.body : JSON.stringify(answer?.body ?? '');

    throw failure(answer?.status || 502, `Jira answered ${ answer?.status }: ${ said.slice(0, 300) }`);
  }

  return answer.body ?? null;
}

/**
 * For the Jira reads a route can do without - the options a field may take, the link types - where
 * Jira's refusal has always answered `fallback`. external-services-api not answering is thrown
 * instead: the route is then the 503 that says so, rather than an answer that looks like Jira had
 * nothing to offer.
 */
function jiraOr(fallback) {
  return (e) => {
    if (e?.unavailable) {
      throw e;
    }

    return fallback;
  };
}

/**
 * One Confluence read, made by external-services-api with the caller's token: the search, a page,
 * or `/confluence/rest?path=` for the rest of its API. Read-only, as it always was.
 */
async function confluenceCall(path, ask = { reason: 'A conversation tried to search Confluence, and no Confluence token is set.', renew: true }) {
  try {
    return await atlassianCall('confluence', path);
  } catch (e) {
    // No token: the person is asked on their Dev page (credential-asks.mjs), and the caller still gets the 400. A
    // caller that reads on every page load (`renew: false`) asks once, not again while its ask is still open.
    // The acting person's (P2.10): the request's, else the loop's, so a background read (Releases, the Lab) asks
    // the person it read for rather than nobody.
    const owner = await githubOwner().catch(() => '');
    const open = () => credentialAskList(credentialAsks, Date.now(), [owner]).asks.some((a) => a.service === 'confluence');

    if (CREDENTIAL_ASK_MISSING.test(String(e?.message || '')) && (ask.renew || !open())) {
      credentialAskNote({ service: 'confluence', owner, reason: ask.reason });
    }
    throw e;
  }
}

/** The integrations something found unset, newest last (credential-asks.mjs). */
let credentialAsks = [];

function credentialAskNote(ask) {
  const next = credentialAskAdd(credentialAsks, ask, Date.now());

  if (!next) {
    return false;
  }
  credentialAsks = next;
  hubPublish((p) => p === '/secrets/asks');

  return true;
}

// The lab before an agent tries it (lab-status.mjs says why): the VPN, the shared instances the Confluence page
// lists (read at most every ten minutes, credentials never kept), and whether each answers a TCP connect now. The
// page is read with the viewer's Confluence token and held per (person, page) (P2.12); with none, they are asked.
const labPage = labPagesBy({
  read: (person, pageId) => people.run(person, () => confluenceCall(`/confluence/pages/${ pageId }`, {
    reason: 'The lab status reads its page from Confluence, and no Confluence token is set for you.', renew: false,
  })),
});

/** Whether something answers at host:port within `ms`: true, false, or null for an address that names nothing. */
function labKnock(target, ms = 2_500) {
  if (!target) {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    const socket = net.connect(target);
    const done = (up) => {
      socket.destroy();
      resolve(up);
    };

    socket.setTimeout(ms, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

/**
 * GET /lab, as `person` (P2.12): `{ vpn, instances: [{ product, location, version, url, node, reachable }], page, pageError,
 * needs?, checkedAt }`; `needs: 'confluence'` when they have no Confluence token.
 */
async function labStatus(params, person) {
  const pageId = /^\d+$/.test(params?.get('page') || '') ? params.get('page') : labPageId();
  const page = pageId ? await labPage(person, pageId) : { at: Date.now(), read: { error: `No lab page is set: ${ devSettingsMissing('labPage') }` } };
  const [vpn, instances] = await Promise.all([
    vpnStatus(person).catch(() => null),
    Promise.all(labInstancesFrom(page.read?.text).map(async(i) => ({ ...i, reachable: await labKnock(labTarget(i.url)) }))),
  ]);

  return {
    vpn:       vpn ? { phase: vpn.phase, connected: vpn.phase === 'connected', note: vpn.note || '' } : null,
    instances,
    page:      page.read?.url || '',
    pageError: page.read?.error || '',
    ...(page.read?.needs ? { needs: page.read.needs } : {}),
    checkedAt: new Date().toISOString(),
  };
}

// The Releases page (releases-read.mjs says why it is shaped so): one answer for the whole page, kept for
// RELEASES_TTL_MS however many tabs ask, and read again, every cache below with it, on `?refresh`. Each reader's own
// (P2.12): read as them, so Confluence and GitHub are asked with their tokens, and one reader's answer is never another's.
const releasesHeld = releasesHeldBy((person) => heldFor(RELEASES_TTL_MS, () => people.run(person, () => releasesRead(devSettings().releasePlanning, person))));
// What a read keeps for the next one: a pull request's finished checks (`{ checks, at }`, for RELEASES_TESTS_TTL_MS),
// a version's Prime image once it is there with its date, and a staging build's date (its tag names one build for
// good). A lookup that failed is never kept. The checks are each reader's (P2.12): the planning repositories can be
// private, so what one reader's token read is never another's. The images are public registries', and shared.
const releasesTests = releasesHeldBy(() => new Map());
const releasesPrime = new Map();
const releasesStagingDates = new Map();

/** GET /releases, as `person`: the planning page, the dates memory, GitHub's history and tags, and the images. */
async function releasesGet(url, person) {
  if (!devSettings().releasePlanning) {
    throw failure(404, devSettingsMissing('releasePlanning'));
  }
  const fresh = url.searchParams.has('refresh');

  if (fresh) {
    releasesTests(person).clear();
    releasesPrime.clear();
    releasesStagingDates.clear();
  }

  return releasesHeld(person).get(fresh);
}

async function releasesRead(planning, person = null) {
  const at = new Date().toISOString();
  const doc = (key) => readDoc(RELEASES_DOC, key).then((value) => ({ ok: true, value }), (e) => ({ ok: false, error: e.message || String(e) }));
  const [memoryRead, seedRead, page] = await Promise.all([
    doc('tables'),
    doc('console'),
    confluenceCall(`/confluence/rest?path=${ encodeURIComponent(`/rest/api/content/${ planning.page }?expand=body.storage,version`) }`, { reason: 'The Releases page reads the release dates from the planning page, and no Confluence token is set.', renew: false }).then(
      (p) => ({ version: p?.version?.number || 0, storage: p?.body?.storage?.value || '' }),
      (e) => ({ error: e.message || String(e) }),
    ),
  ]);
  // Only the Lease holder writes, and a failed write is said rather than swallowed (a ConfigMap holds 1 MiB).
  const { memory, write } = releasesMemoryNext(memoryRead, page.storage ? releasesTablesOf(page.storage) : null, at);

  if (write && auto.holder) {
    await writeDoc(RELEASES_DOC, 'tables', write, RELEASES_DOC_LABELS).catch((e) => {
      memory.writeError = e.message || String(e);
    });
  }
  const seed = seedRead.ok ? seedRead.value : { releases: [], error: seedRead.error };
  const versions = [...new Set([
    ...releasesVersionsIn([page.storage, ...Object.values(memory.tables)]),
    ...(seed?.releases || []).flatMap((r) => (r.versions || []).map((v) => v.version)),
  ])].filter((v) => /^v\d+\.\d+\.\d+$/.test(v));
  const github = await graphqlPartial(releasesQuery(planning, versions)).then((b) => ({ data: releasesTrim(b.data), errors: releasesGithubErrors(b.errors) }), (e) => ({ data: null, errors: releasesGithubErrors([e]) }));
  const step3 = releasesStep3(github.data?.r);
  const d = github.data?.d || {};
  const prs = releasesPrsIn([d.m?.bm, d.m?.vj, ...Object.keys(d).filter((k) => /^r\d/.test(k)).map((k) => d[k]?.vj)], d.m?.bm?.nodes?.at(-1)?.committedDate);
  const [tests, images] = await Promise.all([releasesChecks(planning, prs, step3, releasesTests(person)), releasesImages(versions.filter((v) => github.data?.r?.[`t${ releasesAlias(v) }`]))]);

  return {
    at, planning, versions, seed, memory, confluence: page, github, step3, ...tests, images,
  };
}

/**
 * Each pull request's end-to-end checks, eight to a query, and the pull requests of the commits behind step 3. A
 * number the answer has no list for could not be read (null); one it was never asked about is not in `tests`. `kept` is
 * the reader's checks kept from their earlier reads.
 */
async function releasesChecks(planning, prs, step3, kept) {
  const now = Date.now();
  const want = releasesTestsWanted(prs, kept, now);
  const chunks = [want.slice(0, 8)];
  const read = new Map();
  const errors = [];
  let writers = {};

  for (let i = 8; i < want.length; i += 8) {
    chunks.push(want.slice(i, i + 8));
  }
  await releasesPool(chunks, 3, async(chunk) => {
    const first = chunk === chunks[0];
    const query = releasesTestsQuery(planning, chunk, first ? Object.fromEntries(Object.entries(step3).map(([m, s]) => [m, s?.oid || ''])) : {});
    const body = query === 'query{}' ? {} : await graphqlPartial(query).catch((e) => ({ errors: [e] }));

    errors.push(...(body.errors || []).map((e) => e.message || String(e)));
    for (const n of chunk) {
      read.set(n, body.data?.d?.[`p${ n }`] ? releasesChecksOf(body.data.d[`p${ n }`]) : null);
    }
    if (first) {
      writers = body.data?.r || {};
    }
  });

  return { tests: Object.fromEntries(prs.map((n) => [n, releasesTestsAnswer(kept, n, read.get(n), now)])), step3Prs: writers, testErrors: errors };
}

/**
 * The three images of every version with a rancher tag: Docker Hub's `v<line>-head` (its last push), staging's newest
 * head build of the line (named by the staging chart index, dated by its image), and the Prime GA image with its build
 * date. What could not be read is null, which the page shows as Unknown, and so is all that the pass had not reached
 * when RELEASES_IMAGES_BUDGET_MS ran out: every request below ends with it.
 */
async function releasesImages(released) {
  const minors = [...new Set(released.map(releasesMinor))];
  const hub = {};
  const errors = [];
  const budget = AbortSignal.timeout(RELEASES_IMAGES_BUDGET_MS);
  const within = releasesWithin(budget);
  // One pull token per registry and read, shared by every lookup: a token that fails fails them all, and none is kept.
  const tokens = new Map();
  const token = (host) => {
    if (!tokens.has(host)) {
      tokens.set(host, registryToken(host, RANCHER_REPO, within));
    }

    return tokens.get(host);
  };
  const [, staging, prime] = await Promise.all([
    releasesPool(minors, 4, async(m) => {
      const tag = `v${ m }-head`;
      // A 404 is no such tag; anything else that fails is Unknown (null).
      const body = await within(`https://hub.docker.com/v2/repositories/${ RANCHER_REPO }/tags/${ tag }/`, { signal: AbortSignal.timeout(15_000) }).then((a) => (a.ok ? a.json() : a.status === 404 ? {} : null)).catch(() => null);

      hub[m] = body ? { tag, exists: !!body.tag_last_pushed, date: body.tag_last_pushed || '' } : null;
    }),
    (async() => {
      const host = IMAGE_REGISTRIES['prime-staging'];

      return releasesStaging(minors, stagingHeads(await textOf(STAGING_CHARTS.latest, within)), async(t) => imageCreated(host, RANCHER_REPO, t, await token(host), within), releasesStagingDates, errors);
    })().catch((e) => {
      errors.push(`staging: ${ e.message }`);

      return {};
    }),
    releasesLookup(released, releasesPrime, async(v) => imageCreated(IMAGE_REGISTRIES.prime, RANCHER_REPO, v, await token(IMAGE_REGISTRIES.prime), within), releasesPrimeKeep, errors),
  ]);

  if (budget.aborted) {
    errors.unshift(`the image checks ran past ${ RELEASES_IMAGES_BUDGET_MS / 1000 } s`);
  }

  return {
    hub, staging, prime, errors,
  };
}

// The versions a Rancher can be made from, for a Prime build, and whether a tag is there at all.
// Here rather than in the page because neither the chart repository nor the registries send
// CORS headers. See dev-api/rancher-images.mjs.
const RANCHER_VERSIONS_TTL_MS = 10 * 60_000;
const rancherVersionsCache = new Map();

async function textOf(url, fetchImpl = fetch) {
  const answer = await fetchImpl(url, { signal: AbortSignal.timeout(20_000) });

  if (!answer.ok) {
    throw failure(502, `${ new URL(url).host } answered ${ answer.status }.`);
  }

  return answer.text();
}

async function rancherVersions(url) {
  const registry = url.searchParams.get('registry') || '';

  if (!['prime-staging', 'prime'].includes(registry)) {
    throw failure(400, '?registry= is prime-staging or prime. Community versions are the GitHub releases.');
  }
  const held = rancherVersionsCache.get(registry);

  if (held && Date.now() - held.at < RANCHER_VERSIONS_TTL_MS) {
    return held.answer;
  }
  const list = registry === 'prime-staging'
    ? stagingVersions(await textOf(STAGING_CHARTS.latest), await textOf(STAGING_CHARTS.alpha))
    : releasedVersions(await registryTags(IMAGE_REGISTRIES.prime, RANCHER_REPO).catch((e) => {
      throw failure(502, e.message);
    }));
  const answer = { registry, ...list };

  rancherVersionsCache.set(registry, { at: Date.now(), answer });

  return answer;
}

async function rancherImageCheck(url) {
  const registry = url.searchParams.get('registry') || 'community';
  const tag = (url.searchParams.get('tag') || '').trim();
  const host = IMAGE_REGISTRIES[registry];

  if (!host || !tag) {
    throw failure(400, `?registry= is one of ${ Object.keys(IMAGE_REGISTRIES).join(', ') }, and ?tag= the tag.`);
  }
  const exists = await imageExists(host, RANCHER_REPO, tag).catch((e) => {
    throw failure(502, e.message);
  });

  return { registry, host, repo: RANCHER_REPO, tag, exists };
}

function failure(status, message) {
  const error = new Error(message);

  error.status = status;

  return error;
}

// ── Jira triage: the steps the team's process runs a bug through ─────────────────────────────
//
// The harness had these (claude-harness/api-service/src/jira.ts) and this did not, so the four
// `my-jira-bug-*` skills - which every workspace already lays out, they come from the skills
// repository like the rest - had nothing to call and nothing to file their conclusion into. The
// routes are the harness's, by the same names, so the skills run here unchanged.
//
// What moved in the port is where the state lives. The harness kept recommendations and its
// change log in sqlite; this keeps them beside the review documents, under
// `.artifacts/jira-<KEY>/`, for the reason given at `reviewPaths`: one place, on the disk,
// that outlives the workspace and that a person can read.

/**
 * The team field triage sets so the bug lands on the team, and the team's value in it: the `jiraQueue` setting's
 * `teamField` and `team` (DEV_JIRA_TEAM_FIELD still wins for the field). Either unset, triage leaves the team alone.
 */
function jiraTeamField() {
  return process.env.DEV_JIRA_TEAM_FIELD || devSettings().jiraQueue?.teamField || '';
}

function jiraTeam() {
  return jiraTeamField() ? devSettings().jiraQueue?.team || '' : '';
}

/** Who a new bug is put on when an engineer has to handle it: the `jiraTriageOwner` setting, or nobody, and the step asks. */
function jiraTriageOwner() {
  return devSettings().jiraTriageOwner || { login: '', label: '' };
}
const DASHBOARD_REPO = 'rancher/dashboard';
/** The repository's own bug form with nothing filled in: where "file the issue" goes with no draft. */
const BLANK_ISSUE_URL = `https://github.com/${ DASHBOARD_REPO }/issues/new?template=bug_report.md`;

// One agent step per step of the bug-triage document, and the skill that is each one, is
// `TRIAGE_ACTIONS` in ../jira-steps.mjs, the page's table. It was copied here; since step 9 dev-api
// inlines that module (for `jiraStageOf`, a bug's stage), and two copies of one table under one name
// would not even load, so the page and the routes below now read the same one.

/** Once a bug is past triage it is being worked, so it needs an owner. */
const OWNED_STATES = ['In Triage', 'To Prioritize', 'Prioritized', 'Needs Sign Off', 'In Development', 'Eng PR Review', 'To Test', 'QA Working', 'Blocked'];
/** A fix in flight should say which release it lands in. */
const FIX_VERSION_STATES = ['In Development', 'Eng PR Review', 'To Test', 'QA Working'];
/** Deadlines from the triage document, in business days from creation. */
const REVIEW_SLA_DAYS = 3;
const TRIAGE_SLA_DAYS = 7;

/**
 * The team field, read in one place.
 *
 * Jira answers this custom field as an array of options on this instance, as a single option
 * elsewhere and as a bare string in some payloads. The harness learned that the hard way: read
 * in more than one place, a correctly tagged bug renders as "[object Object]" and is then
 * flagged as wrong.
 */
function jiraTeamOf(raw) {
  if (!raw) {
    return null;
  }
  const one = (v) => (typeof v === 'string' ? v : v?.value ?? v?.name ?? null);

  if (Array.isArray(raw)) {
    const names = raw.map(one).filter(Boolean);

    return names.length ? names.join(', ') : null;
  }

  return one(raw);
}

function jiraHasTeam(raw, want) {
  const value = jiraTeamOf(raw);

  return !!value && value.split(',').map((x) => x.trim()).includes(want);
}

/**
 * Set the team field, whichever shape this instance wants.
 *
 * Single-option or multi-option depending on configuration, and Jira rejects the wrong shape
 * outright. Try one and fall back to the other, which is cheaper and steadier than reading
 * editmeta before every write.
 */
async function setJiraTeam(key, team) {
  if (!jiraTeamField()) {
    throw failure(409, `The team field is not set: ${ devSettingsMissing('jiraQueue') }`);
  }
  const body = (value) => JSON.stringify({ fields: { [jiraTeamField()]: value } });

  try {
    await jiraFetch(`/rest/api/2/issue/${ key }`, { method: 'PUT', body: body({ value: team }) });
  } catch {
    await jiraFetch(`/rest/api/2/issue/${ key }`, { method: 'PUT', body: body([{ value: team }]) });
  }
}

/** Every key that reaches Jira or the filesystem goes through here first. */
function jiraKey(raw) {
  const key = String(raw || '').toUpperCase();

  if (!/^[A-Z]+-\d+$/.test(key)) {
    throw failure(400, `"${ raw }" is not a Jira issue key.`);
  }

  return key;
}

/** Where one bug's triage state is kept, beside the review documents. See reviewPaths. */
function jiraFile(key, name) {
  return `${ partsRoot() }/jira-${ jiraKey(key) }/${ name }`;
}

/** Business days between then and now: the deadlines in the process do not count weekends. */
function businessDaysSince(iso) {
  const start = new Date(iso);

  if (Number.isNaN(start.getTime())) {
    return 0;
  }
  const cursor = new Date(start);

  cursor.setHours(0, 0, 0, 0);
  const end = new Date();

  end.setHours(0, 0, 0, 0);
  let days = 0;

  while (cursor < end) {
    cursor.setDate(cursor.getDate() + 1);
    const day = cursor.getDay();

    if (day !== 0 && day !== 6) {
      days++;
    }
  }

  return days;
}

function jiraSla(status) {
  if (status === 'New') {
    return REVIEW_SLA_DAYS;
  }

  return status === 'In Triage' ? TRIAGE_SLA_DAYS : null;
}

/**
 * What is wrong with this ticket's own fields, in the words of the triage document.
 *
 * Not the agent's judgement and not an opinion: each of these is a line of the process that the
 * ticket's fields say has not been done, and each is a thing a person can put right in one
 * press. Lifted from the harness, which is where the wording was argued out.
 */
function jiraStateChecks(f, ageDays) {
  const status = f.status?.name || '';
  const team = jiraTeamOf(f[jiraTeamField()]);
  const out = [];

  if (jiraTeam() && !jiraHasTeam(f[jiraTeamField()], jiraTeam())) {
    out.push({
      field:   'team',
      problem: team
        ? `Rancher Team is "${ team }", not ${ jiraTeam() }. It will drop out of this team's filters - if it is genuinely another team's bug, reassign it to them; otherwise set it back to ${ jiraTeam() }.`
        : 'Rancher Team is unset. The team\'s saved filters select on this field, so nobody sees it here.',
    });
  }
  if (OWNED_STATES.includes(status) && !(f.assignee?.name || null)) {
    out.push({
      field:   'assignee',
      problem: `Nobody owns this and it is already in "${ status }". Whoever attempts the reproduction assigns it to themselves first, so two people don't reproduce the same bug.`,
    });
  }
  // Deliberately not flagged at New: the document makes assigning conditional there, so an
  // unassigned new bug is a normal state and assigning is offered as an action, not a fault.
  if (FIX_VERSION_STATES.includes(status) && !(f.fixVersions || []).length) {
    out.push({
      field:   'fixVersions',
      problem: `No fix version, but this is in "${ status }" - the release it lands in should be recorded before it moves on.`,
    });
  }
  if (!(f.versions || []).length) {
    out.push({
      field:   'affectsVersions',
      problem: 'No Affects Version, so the Rancher release the customer hit this on is unknown. The review step is meant to capture it - ask the reporter if it is still missing.',
    });
  }

  // Both deadlines run from creation, not from entering the state, so an old bug that only just
  // reached In Triage is already late. That is the point of them.
  const sla = jiraSla(status);

  if (sla !== null && ageDays > sla) {
    out.push({
      field:   'age',
      problem: status === 'New'
        ? `${ ageDays } business days old and still unreviewed - the document allows ${ sla } from creation.`
        : `${ ageDays } business days old - the document allows ${ sla } from creation to reach To Prioritize.`,
    });
  }

  return out;
}

/**
 * The field edits a recommendation may carry, parsed the same way wherever they arrive - off an
 * agent's proposal, or off the boxes in the panel that applies it.
 */
function parseJiraEdits(body) {
  const edits = {};
  const names = (v) => (Array.isArray(v) ? v.map(String).map((s) => s.trim()).filter(Boolean).slice(0, 10) : null);

  if (typeof body?.team === 'string' && body.team) {
    edits.team = body.team;
  }
  for (const [field, from] of [['fixVersions', 'fixVersions'], ['affectsVersions', 'affectsVersions'], ['labels', 'labels']]) {
    const list = names(body?.[from]);

    if (list) {
      edits[field] = list;
    }
  }
  if (typeof body?.resolution === 'string' && body.resolution) {
    edits.resolution = body.resolution;
  }
  if (Array.isArray(body?.links)) {
    const links = body.links
      .filter((l) => l && typeof l.key === 'string' && /^[A-Za-z]+-\d+$/.test(l.key))
      .slice(0, 10)
      .map((l) => ({ type: String(l.type || 'Duplicate'), key: String(l.key).toUpperCase() }));

    if (links.length) {
      edits.links = links;
    }
  }

  return edits;
}

function hasJiraEdits(edits) {
  return Object.values(edits).some((v) => (Array.isArray(v) ? v.length > 0 : v != null));
}

/**
 * Everything that is a plain field write, done before the transition. Answers one line per edit
 * for the change log: "what did I change" has to include these, not only the status.
 */
async function applyJiraEdits(key, edits) {
  const done = [];

  if (edits.team) {
    await setJiraTeam(key, edits.team);
    done.push(`Rancher Team = ${ edits.team }`);
  }

  const fields = {};

  if (edits.fixVersions) {
    fields.fixVersions = edits.fixVersions.map((name) => ({ name }));
  }
  if (edits.affectsVersions) {
    fields.versions = edits.affectsVersions.map((name) => ({ name }));
  }
  if (edits.labels) {
    fields.labels = edits.labels;
  }
  if (Object.keys(fields).length) {
    await jiraFetch(`/rest/api/2/issue/${ key }`, { method: 'PUT', body: JSON.stringify({ fields }) });
    if (edits.fixVersions) {
      done.push(`Fix Version = ${ edits.fixVersions.join(', ') }`);
    }
    if (edits.affectsVersions) {
      done.push(`Affects Version = ${ edits.affectsVersions.join(', ') }`);
    }
    if (edits.labels) {
      done.push(`labels = ${ edits.labels.join(', ') }`);
    }
  }
  if (edits.links?.length) {
    // Link-type names are per-instance ("Duplicates" here, "Duplicate" elsewhere) and Jira
    // rejects a near miss outright, so resolve what was asked for against the real list.
    const known = (await jiraFetch('/rest/api/2/issueLinkType').catch(jiraOr(null)))?.issueLinkTypes?.map((t) => t.name).filter(Boolean) || [];
    const resolveType = (want) => {
      const w = want.toLowerCase();

      return known.find((n) => n.toLowerCase() === w) || known.find((n) => n.toLowerCase().startsWith(w) || w.startsWith(n.toLowerCase())) || want;
    };

    for (const link of edits.links) {
      const type = resolveType(link.type);

      // Read as "outward <description> inward": this bug duplicates the other one, so this
      // issue is the outward side.
      await jiraFetch('/rest/api/2/issueLink', {
        method: 'POST',
        body:   JSON.stringify({ type: { name: type }, outwardIssue: { key }, inwardIssue: { key: link.key } }),
      });
      done.push(`linked ${ type } -> ${ link.key }`);
    }
  }

  return done;
}

/**
 * Move the ticket, carrying the resolution where one was asked for.
 *
 * A resolution is normally only settable on the transition screen, so it goes in the transition
 * payload; if this workflow's screen has no resolution field Jira rejects the whole POST, hence
 * the retry without it followed by a direct field write.
 */
async function transitionJira(key, status, resolution) {
  const { transitions } = await jiraFetch(`/rest/api/2/issue/${ key }/transitions`);
  const match = (transitions || []).find((t) => (t.to?.name || t.name) === status);

  if (!match) {
    throw failure(400, `"${ status }" is not a legal move for ${ key } right now.`);
  }
  const body = { transition: { id: match.id }, ...(resolution ? { fields: { resolution: { name: resolution } } } : {}) };

  try {
    await jiraFetch(`/rest/api/2/issue/${ key }/transitions`, { method: 'POST', body: JSON.stringify(body) });
  } catch (e) {
    if (!resolution) {
      throw e;
    }
    await jiraFetch(`/rest/api/2/issue/${ key }/transitions`, { method: 'POST', body: JSON.stringify({ transition: { id: match.id } }) });
    await jiraFetch(`/rest/api/2/issue/${ key }`, { method: 'PUT', body: JSON.stringify({ fields: { resolution: { name: resolution } } }) });
  }
}

/**
 * Every write this makes to Jira, kept here too.
 *
 * Jira has its own history, but it is per-issue and buried; this is "what did I change during
 * interrupt duty", which is the thing that has to be reported afterwards. One file per person, in
 * their parts (P2.10), newest last, bounded so a long rotation cannot grow without limit.
 */
function recordJiraChange(entry) {
  const file = `${ partsRoot() }/.jira/changes.json`;
  // Whose change it was (P2.10).
  const owner = String(partsPerson()?.owner || '');

  try {
    const log = readStoreDoc(file) || { changes: [] };

    log.changes = [...(log.changes || []), { ...entry, ...(owner ? { owner } : {}), at: new Date().toISOString() }].slice(-2000);
    writeStoreDoc(file, log);
  } catch (e) {
    // Never fail a Jira write because the local log misbehaved.
    console.error('[dev-api] could not record a Jira change:', e.message || e);
  }
}

function jiraChanges(days) {
  const log = readStoreDoc(`${ partsRoot() }/.jira/changes.json`) || { changes: [] };
  const since = Date.now() - days * 24 * 60 * 60 * 1000;

  return (log.changes || []).filter((c) => (Date.parse(c.at || '') || 0) >= since);
}

/** The proposal waiting on a person for this bug, if there is one. */
function pendingJiraRecommendation(key) {
  const rec = readStoreDoc(jiraFile(key, 'recommendation.json'));

  return rec && !rec.appliedAt && !rec.dismissedAt ? rec : null;
}

/**
 * GitHub prefills a new issue from query parameters, so a person lands on the form already
 * filled in and presses Submit. No token is needed, and the review-before-publish step the
 * process requires is the flow itself rather than something bolted onto it: the issue does not
 * exist until they say so.
 */
function githubIssueUrl(gh) {
  if (!gh?.title || !gh.body) {
    return null;
  }
  const q = new URLSearchParams({ title: gh.title, body: gh.body });

  if (gh.labels?.length) {
    q.set('labels', gh.labels.join(','));
  }
  const url = `https://github.com/${ DASHBOARD_REPO }/issues/new?${ q }`;

  // GitHub truncates very long URLs; the panel offers copy-to-clipboard instead.
  return url.length > 7500 ? null : url;
}

/** "rancher/dashboard#16247", "#16247" or a whole URL, as a link somebody can open. */
function existingIssueUrl(ref) {
  if (!ref) {
    return null;
  }
  const s = String(ref).trim();

  if (/^https?:\/\//i.test(s)) {
    return s;
  }
  const m = s.match(/^(?:([\w.-]+\/[\w.-]+))?#?(\d+)$/);

  return m ? `https://github.com/${ m[1] || DASHBOARD_REPO }/issues/${ m[2] }` : null;
}

/**
 * Agents name people the way the ticket displays them ("Caio Torres") and `PUT /assignee` wants
 * the username, rejecting anything else. Resolve against the list Jira will actually accept.
 *
 * The unfiltered list is capped by Jira and is alphabetical, so a display name that sorts past
 * the cut is simply absent from it - which is how "Caio Torres" came back unresolved in the
 * harness. Ask Jira to search instead: the whole string first, then the first word, since the
 * query matches a name prefix rather than any substring.
 */
async function resolveJiraAssignee(key, who) {
  if (!who) {
    return null;
  }
  const want = String(who).trim();
  const lower = want.toLowerCase();
  const search = async(q) => {
    const users = await jiraFetch(`/rest/api/2/user/assignable/search?issueKey=${ key }${ q ? `&username=${ encodeURIComponent(q) }` : '' }&maxResults=50`).catch(jiraOr([]));

    return (users || []).map((u) => ({ name: u.name, label: u.displayName || u.name }));
  };
  const pick = (list) => list.find((u) => u.name.toLowerCase() === lower)
    || list.find((u) => u.label.toLowerCase() === lower)
    || list.find((u) => u.label.toLowerCase().startsWith(lower))
    || null;

  return pick(await search(want)) || pick(await search(want.split(/\s+/)[0])) || pick(await search(''));
}

/** The workspace on this node for a bug: the newest whose labels say it is that bug's (step 17); '' for none. */
function workspaceForJira(key) {
  return workspacesWith({ bug: jiraKey(key) })[0]?.name || '';
}

/**
 * A recommendation as a reader needs it: its stored paths turned into something that can be
 * previewed, and its GitHub draft turned into the prefilled form's URL.
 */
function jiraRecommendationOut(rec, key) {
  if (!rec) {
    return null;
  }
  const workspace = workspaceForJira(key);
  const video = /\.(webm|mp4)$/i;
  const image = /\.(png|jpe?g|gif|webp)$/i;

  return {
    ...rec,
    github: rec.github
      ? { ...rec.github, url: githubIssueUrl(rec.github), existingUrl: existingIssueUrl(rec.github.existing) }
      : null,
    blankIssueUrl: BLANK_ISSUE_URL,
    attachments:   (rec.attachments || []).map((a) => ({
      path:    a.path,
      caption: a.caption || '',
      name:    a.path.split('/').pop() || a.path,
      kind:    video.test(a.path) ? 'video' : image.test(a.path) ? 'image' : 'file',
      workspace,
      url:     workspace ? `/workspace/${ workspace }/media/file?path=${ encodeURIComponent(jiraArtifactRel(a.path)) }` : null,
    })),
  };
}

/**
 * A path as the agent gave it, as the media route wants it.
 *
 * The media route resolves against `<workspace>/artifacts`, and an agent writes the same file
 * three ways: as the absolute path it sees (`/workspaces/<name>/artifacts/jira/x.webm`), as the
 * path from the checkout (`artifacts/jira/x.webm`), or as the path from the artifacts directory
 * itself. All three mean one file, so all three arrive as the third.
 *
 * Containment is not checked here on purpose: `workspaceMediaPath` resolves and checks, and a
 * second check somewhere else is the place the two disagree.
 */
function jiraArtifactRel(p) {
  return String(p || '')
    .replace(/^\/workspaces\/[^/]+\//, '')
    .replace(/^artifacts\//, '')
    .replace(/^\/+/, '');
}

/**
 * One file from a bug's workspace onto the ticket, as Jira's attachment API wants it.
 *
 * Shared by the attach route and by `apply`. `apply` uploads before it comments, and that order
 * is the reason this is a function rather than inline in the route: a comment carrying
 * `!shot.png|thumbnail!` for a file that is not on the ticket yet renders as that markup,
 * verbatim, in front of the customer.
 *
 * The file is on this pod's disk and the token is not, so the bytes go to external-services-api
 * as they are, with the name beside them, and it makes the multipart upload Jira wants (and the
 * no-check header without which Jira refuses one as XSRF).
 *
 * Answers with the filename Jira stored it under, which is what the wiki markup references.
 */
async function attachJiraFile(key, workspace, p) {
  const ws = String(workspace || workspaceForJira(key));
  const file = ws ? workspaceMediaPath(ws, jiraArtifactRel(p)) : '';

  if (!file) {
    throw failure(404, `No such file in ${ ws || 'the workspace' }: ${ p || '(none)' }`);
  }
  const name = path.basename(file);
  const size = fs.statSync(file).size;

  if (size > JIRA_ATTACHMENT_MAX) {
    throw failure(413, `${ name } is ${ size } bytes; at most ${ JIRA_ATTACHMENT_MAX } go onto a ticket from here.`);
  }
  const upstream = await atlassianCall('jira', `/jira/issues/${ jiraKey(key) }/attachments?name=${ encodeURIComponent(name) }`, {
    method: 'POST', bytes: fs.readFileSync(file), timeoutMs: 125_000,
  });

  if (!(upstream?.status >= 200 && upstream.status < 300)) {
    const said = typeof upstream?.body === 'string' ? upstream.body : JSON.stringify(upstream?.body ?? '');

    throw failure(upstream?.status || 502, `Jira answered ${ upstream?.status }: ${ said.slice(0, 200) }`);
  }
  recordJiraChange({
    key, kind: 'comment', comment: `attached ${ name }`, step: 'attachment',
  });

  return name;
}

// ── GitHub, through external-services-api ───────────────────────────────────────────────────
//
// Since step B1 dev-api does not call GitHub and does not hold its token: external-services-api
// does both (ext-api/), and everything here is a call to it (dev-api/external-services.mjs). What
// stays in dev-api is what mixes GitHub with what is on its own disk or in its own loops - a pull
// request's review files, the events poll, the status tick's linking, the skills it lays a
// workspace out from - and those keep the error handling they had: `ghRest` still throws a 502
// that names GitHub's status, `ghAnswer` still answers it, `graphqlPartial` still keeps the rate.
//
// Whose token a call is made with is still dev-api's to say, since dev-api is what can place its
// caller: the owner of the workspace an agent called from (ownerOfCaller) is sent as `x-dev-owner`,
// and '' for the calls nobody can place, as `githubToken('')` was.

/** Whose a ServiceAccount token is, from its own claims: `system:serviceaccount:<namespace>:<name>`. */
function serviceAccountOf(token) {
  try {
    return String(JSON.parse(Buffer.from(String(token).split('.')[1] || '', 'base64url').toString('utf8')).sub || '');
  } catch {
    return '';
  }
}

/**
 * dev-api's token for external-services-api, from the TokenRequest API: for that service's audience
 * only, so it is refused by the apiserver, and dev-api's own token is never sent anywhere but there.
 * An hour long; the client mints the next ten minutes before it ends.
 */
async function mintExtServicesToken() {
  const account = /^system:serviceaccount:[^:]+:(.+)$/.exec(serviceAccountOf(saToken()))?.[1] || 'dev-api';
  const minted = await k8s(`/api/v1/namespaces/${ NAMESPACE }/serviceaccounts/${ account }/token`, {
    method: 'POST',
    body:   JSON.stringify({
      apiVersion: 'authentication.k8s.io/v1', kind: 'TokenRequest', spec: { audiences: [EXT_SERVICES_AUDIENCE], expirationSeconds: EXT_SERVICES_TOKEN_SECONDS },
    }),
  });

  return { token: String(minted.status?.token || ''), expiresAt: Date.parse(minted.status?.expirationTimestamp || '') || 0 };
}

const extServices = extServicesClient({
  fetch,
  mint: mintExtServicesToken,
  log:  (line) => console.error(`[dev-api] external-services-api: ${ line }`),
});

/**
 * Whose token a call is made with (I4): `asked` when it is said, else the person the loop runs for, else the request's
 * caller. '' when there is none of them, and then the call is refused before it is sent (external-services.mjs): no
 * call goes out as nobody, to be answered with somebody's token.
 */
async function githubOwner(asked) {
  if (asked) {
    return String(asked);
  }
  const req = callerRequest.getStore();

  return req ? personOwnerOf(req) : String((await people.acting())?.owner || '');
}

/**
 * One call to external-services-api, as the caller unless `owner` says otherwise. `patient` waits
 * out a rollout's window (EXT_SERVICES_PATIENCE_MS) instead of failing in it: for the callers
 * nobody is waiting on. `what` names a call a newer service serves than GitHub's own (an issue's
 * board status, since step B4b), so an older one is the 503 that says so.
 */
async function githubCall(path, {
  method = 'GET', body, owner, patient = false, timeoutMs, what, service = false,
} = {}) {
  return extServices.call(path, {
    method, body, ...(service ? { service } : { owner: await githubOwner(owner) }), patient, ...(timeoutMs ? { timeoutMs } : {}), ...(what ? { what } : {}),
  });
}

/**
 * Whose token this is - so a page can tell the person's own threads from everyone else's. Asked of
 * external-services-api, which holds it ten minutes; kept a minute here, per owner, so the status
 * tick and the poll do not ask for it on every pass. '' when GitHub would not say; throws only when
 * the service cannot be reached.
 */
const viewerLogins = new Map();

async function githubViewer({ patient = false, owner: asked } = {}) {
  const owner = await githubOwner(asked);
  const held = viewerLogins.get(owner);

  if (held && Date.now() - held.at < 60_000 && held.login) {
    return held.login;
  }
  const login = String((await githubCall('/github/viewer', { owner, patient }))?.login || '');

  viewerLogins.set(owner, { at: Date.now(), login });

  return login;
}

/** One REST call as the caller, throwing on anything but a 2xx as it always did: a 502 naming GitHub's status. */
async function ghRest(method, apiPath, body) {
  const answer = await githubCall('/github/rest', { method: 'POST', body: { method, path: apiPath, ...(body ? { body } : {}) } });

  if (!(answer?.status >= 200 && answer.status < 300)) {
    const said = typeof answer?.body === 'string' ? answer.body : JSON.stringify(answer?.body ?? '');

    throw failure(502, `GitHub ${ method } ${ apiPath } -> ${ answer?.status }: ${ said.slice(0, 400) }`);
  }

  return answer.body ?? null;
}

/** One REST call as the acting person that answers with its status rather than throwing on one: a strata backup's. */
async function ghAnswer(method, apiPath, body) {
  const answer = await githubCall('/github/rest', {
    method: 'POST', timeoutMs: 125_000, body: { method, path: apiPath, timeoutMs: 120_000, ...(body ? { body } : {}) },
  });

  return { status: answer.status, body: answer.body };
}

/** One GraphQL query as the caller, GitHub's errors thrown as one. */
async function graphql(query, variables) {
  const answer = await githubCall('/github/graphql', { method: 'POST', body: { query, variables } });
  const body = answer?.body || {};

  if (body.errors?.length) {
    throw new Error(body.errors.map((e) => e.message).join('; '));
  }

  return body.data;
}

/**
 * A reply that can be partly an error - an id that resolves to nothing - and still be the rest. As
 * the acting person; the rate GitHub's headers gave is kept for the poll to pace itself by.
 */
async function graphqlPartial(query, variables) {
  const answer = await githubCall('/github/graphql', { method: 'POST', body: { query, variables } });
  const body = answer?.body || {};

  if (answer?.rate) {
    auto.rate = answer.rate;
  }
  if (!(answer?.status >= 200 && answer.status < 300) || (!body.data && body.errors?.length)) {
    throw new Error(`GitHub ${ answer?.status }: ${ (body.errors || []).map((e) => e.message).join('; ') || body.message || 'no answer' }`);
  }

  return body;
}

/**
 * A GET whose body is not JSON - a sha as text, a tarball, a file at a ref - as the caller: the
 * Response, or a throw whose `github` is GitHub's status when GitHub refused it.
 */
async function githubRaw(apiPath, accept, { owner } = {}) {
  return extServices.raw(`/github/raw?path=${ encodeURIComponent(apiPath) }&accept=${ encodeURIComponent(accept) }`, { owner: await githubOwner(owner), timeoutMs: 125_000 });
}

/**
 * The repository a request is about: the one `?repo=` names, else the one the calling workspace
 * works in, else the default.
 *
 * The middle step is for the skills. They ask for `$CLAUDE_HARNESS_API/my-work/pr/<n>` and its
 * sub-paths with no `?repo=`, so a review in a rancher/virtual-clusters-ui workspace was handed
 * rancher/dashboard's PR of the same number - the wrong diff, the wrong CI, the wrong files.
 */
async function repoOf(url) {
  const asked = url.searchParams.get('repo') || '';

  if (REPO_NAME.test(asked)) {
    return asked;
  }
  const own = (await callerOf(callerRequest.getStore())).repo;

  return REPO_NAME.test(own) ? own : DEFAULT_REPO;
}

// -- CI --------------------------------------------------------------------------------------
//
// A pull request's failing checks, one check's failure and its whole log: GitHub and nothing else,
// so external-services-api answers them whole since step B1 (ext-api/github-service.mjs), the log
// read and cut where it is fetched rather than passed through here. The routes pass its answers on.
// Since step B4a the failing checks come from its store, which holds each run with its id and what
// it said, rather than from three GitHub reads a call; one check's detail and log are still read.

async function ciFailures(repo, num) {
  return githubCall(`/github/ci/${ repo }/${ num }`);
}

// These two read a job's log, up to 25 MB of it, which takes longer than a JSON read is given.
async function ciFailureDetail(repo, num, checkId) {
  return githubCall(`/github/ci/${ repo }/${ num }/${ checkId }`, { timeoutMs: 125_000 });
}

async function ciFailureLog(repo, num, checkId) {
  return githubCall(`/github/ci/${ repo }/${ num }/${ checkId }/log`, { timeoutMs: 125_000 });
}

// How a comment reads on GitHub, as one stored profile (comment-style.mjs says why): kept in a ConfigMap, edited
// in Settings, read by the skills and checked against by them and by the review panel.
const COMMENT_STYLE_DOC = 'dev-comment-style';
const COMMENT_STYLE_KEY = 'style.json';
const commentStyleHeld = heldFor(5 * 60_000, () => readDoc(COMMENT_STYLE_DOC, COMMENT_STYLE_KEY));

async function commentStyle() {
  return commentStyleOf(await commentStyleHeld.get().catch(() => null));
}

// What a new conversation's CLI starts with when its creator does not say (launch-options.mjs): the CLI, and
// each CLI's model, effort and mode, kept in a ConfigMap and edited in Settings.
const AGENT_DEFAULTS_DOC = 'dev-agent-defaults';
const AGENT_DEFAULTS_KEY = 'defaults.json';
const agentDefaultsHeld = heldFor(5 * 60_000, () => readDoc(AGENT_DEFAULTS_DOC, AGENT_DEFAULTS_KEY));

async function agentDefaults() {
  return launchDefaultsOf(await agentDefaultsHeld.get().catch(() => null));
}

/**
 * PUT /me/agent-defaults: `{ cli?, claude?: {model, effort, mode}, agy?: {...} }`, merged; a value its CLI does not take
 * is a 400. With `person`, merged over their own and saved as theirs.
 */
async function agentDefaultsSave(body = {}, person = null) {
  const b = body && typeof body === 'object' ? body : {};
  const now = person ? await personDefaults.defaultsFor(person, 'agent-defaults') : await agentDefaults();

  for (const cli of LAUNCH_CLIS) {
    const problem = b[cli] && launchProblem(cli, b[cli]);

    if (problem) {
      throw failure(400, `${ cli }: ${ problem }`);
    }
  }
  if (b.cli !== undefined && b.cli !== '' && !LAUNCH_CLIS.includes(b.cli)) {
    throw failure(400, `"cli" is one of ${ LAUNCH_CLIS.join(', ') }.`);
  }
  const kept = launchDefaultsOf({
    cli: b.cli === undefined ? now.cli : b.cli, claude: { ...now.claude, ...(b.claude || {}) }, agy: { ...now.agy, ...(b.agy || {}) },
  });

  if (person) {
    await defaultsOwnWrite(person, PERSON_DEFAULTS_MAP, { [PERSON_DEFAULTS_KEYS['agent-defaults']]: JSON.stringify(kept) });
  } else {
    await writeDoc(AGENT_DEFAULTS_DOC, AGENT_DEFAULTS_KEY, kept);
    agentDefaultsHeld.put(kept);
  }
  hubPublish((path) => path === '/me/agent-defaults');

  return kept;
}

// -- Guided tours (tour-format.mjs, tours-flakes.mjs) ---------------------------------------
const { tours, tourRead, tourSave } = toursStoreFor({
  k8s, namespace: NAMESPACE, readDoc, writeDoc, failure, hubPublish,
});

/**
 * What each CLI offers to start with, read from the CLI in the agent pod: claude's model aliases from its
 * help, agy's models as `agy models` lists them, one per family with the efforts it has (its id is the
 * family's medium, or its only one: agy-session.sh puts the chosen effort into it). An unread CLI has none.
 */
async function agentChoices() {
  const read = async(cli) => {
    const got = await agentsApi(`/cli/models?cli=${ cli }`).catch(() => null);

    return got?.ok ? String(got.text || '') : '';
  };
  const [claudeHelp, agyList] = await Promise.all([read('claude'), read('agy')]);

  return {
    claude: { models: launchModels('claude', claudeHelp), efforts: LAUNCH_EFFORTS, modes: LAUNCH_MODES.claude },
    agy:    { models: launchModels('agy', agyList), efforts: LAUNCH_EFFORTS, modes: LAUNCH_MODES.agy },
  };
}

/**
 * What a new conversation starts with: what it was asked for, else the defaults for its CLI. A value its
 * CLI does not take is the creator's mistake, and a 400 before anything is made. `person` is whose defaults: the
 * acting person's, or the one named, for a conversation started later in its person's pod, by a loop that acts for
 * nobody (multi-user phase 3, P3.9).
 */
async function launchOfAsk(cli, asked = {}, person = partsPerson()) {
  // The creator's defaults (P2.11): a person's own, else the cluster's.
  const launch = launchFor(await defaultsOf('agent-defaults', person), { ...asked, ...(cli ? { cli } : {}) });
  const problem = launchProblem(launch.cli, asked);

  if (problem) {
    throw failure(400, problem);
  }

  return launch;
}

/** PUT /comment-style: the profile, every key optional; what is kept is answered. With `person`, PUT /me/comment-style. */
async function commentStyleSave(body = {}, person = null) {
  const style = commentStyleOf({ ...(person ? await personDefaults.defaultsFor(person, 'comment-style') : await commentStyle()), ...(body && typeof body === 'object' ? body : {}) });

  if (person) {
    await defaultsOwnWrite(person, PERSON_DEFAULTS_MAP, { [PERSON_DEFAULTS_KEYS['comment-style']]: JSON.stringify(style) });
  } else {
    await writeDoc(COMMENT_STYLE_DOC, COMMENT_STYLE_KEY, style);
    commentStyleHeld.put(style);
  }
  hubPublish((path) => path === '/comment-style');

  return style;
}

// The flaky tests everybody knows about, and a PR's CI as a verdict with them (ci-flakes.mjs, tours-flakes.mjs).
const {
  ciFlakes, ciFlakesWrite, ciFlakeAdd, ciFlakeSeen, ciVerdict, ciRerun,
} = ciFlakesStoreFor({
  readDoc, writeDoc, heldFor, failure, defaultRepo: DEFAULT_REPO, githubCall, ciFailures, ciFailureLog, ghWrite,
});

// -- Pull requests, comments, runs -----------------------------------------------------------

/*
 * Where a pull request's review state lives, and why it moved out of a ConfigMap.
 *
 * It was `dev-review-pr-<n>` in dev-system, one ConfigMap per pull request, holding the pending
 * comments an agent has written and not yet posted. That put a person's unposted work somewhere
 * they could not see it, edit it, or find it with anything they already use: not in the
 * workspace the agent was working in, not among the artifacts that workspace keeps, not on the
 * disk at all.
 *
 * It is a file now, and WHERE is the part worth being careful about. The obvious answer - the
 * workspace directory - is wrong on its own, and measurably: of the 60 pull requests with review
 * state on this node, 54 have no workspace any more. Pending comments outlive the workspace that
 * wrote them, nearly always, so a home inside one would have stranded or lost nine in ten.
 *
 * So the home is the artifact store, keyed by subject - the same `/workspaces/.artifacts/<subject>`
 * that recordings and reports already go to, which nothing deletes but a person - and the
 * workspace stages it as a SYMLINK to that file. One file, two names: an agent in the workspace
 * reads and writes `artifacts/review/comments.json` like any file it owns, and there is no second
 * copy to diverge from it or to decide between when the workspace goes away.
 */
// A function, not a const: WORKSPACES_ROOT is declared further down this file, and a `const`
// up here that read it would throw at import - the whole service, not this one store - the
// moment anything touched it. Caught before shipping; the lazy form cannot be ordered wrongly.
const reviewStore = () => `${ WORKSPACES_ROOT }/.artifacts`;

/*
 * A person's parts of the artifact store (2.1, multi-user P2.10): the Jira change log and each bug's triage, Dependabot's
 * reviews, the Assistant, and each pull request's review document, under their record's `artifacts`. The adopted
 * person's is `.artifacts`, where they always were; a new person's is in their home. Everything else under
 * `.artifacts` (a workspace's recordings and reports) stays where it is, and reviewStore() still names it.
 */

/**
 * The request's person, read as it is dispatched (and again after 5 s, for a hub socket's request, which lives on), so
 * partsRoot() can stay a plain synchronous path. After Finish someone with no record has no parts yet: an
 * administrator's record is made here, on their first route (2.1, personHere), and anyone else's parts are refused by
 * partsAt() rather than lent the adopted person's.
 */
async function partsPersonOf(req) {
  if (req && !(Date.now() - (req.devPersonAt || 0) < 5_000)) {
    const person = await personOf(req).catch(() => null);

    req.devPerson = person?.record === false && await people.adopted().catch(() => false) ? await personHere(req).catch((refused) => ({ ...person, refused })) : person;
    req.devPersonAt = Date.now();
    await personPodKnown(req.devPerson);
  }
}

/** The acting person: the request's (partsPersonOf), else the loop's (people.run). */
function partsPerson() {
  const req = callerRequest.getStore();

  return req ? req.devPerson : people.now();
}

/** A person's folder for `kind` (2.1): their record's, else phase 1's `fallback` (nobody's, and everyone's before Finish). */
function partsAt(kind, fallback, person = partsPerson()) {
  if (person?.refused) {
    throw person.refused;
  }

  return (person && person.record !== false && people.scope(person)?.path(kind)) || fallback;
}

/** The acting person's parts of the artifact store. */
function partsRoot() {
  return partsAt('artifacts', reviewStore());
}

/** Whether `owner` (a label's name) is `person`'s, by name or by the user it names. */
function personOwns(person, owner) {
  return !!owner && (owner === person?.owner || (!!person?.userId && personIdOf(owner) === person.userId));
}

/**
 * A workspace's owner's parts, for the review document staged into it (P2.10: only an owner works in their own
 * workspace in phase 2): the owner's record as the informer holds it, once person-adopt is applied; '' for a
 * workspace nobody owns, an owner with no record, or before Finish, where the acting person's are used.
 */
function partsRootOfWorkspace(name) {
  const owner = workspaceOwnerOf(name);
  const records = kubeList('personRecords');
  const namespaces = kubeList('personNamespaces');

  if (!owner || !records || !namespaces) {
    return '';
  }
  const all = personScopeRecords(records.items, namespaces.items);
  const record = personScopeAdopted(all) ? all.find((r) => personScopeActive(r) && personOwns(r, owner)) : null;

  return record ? people.scope(record)?.path('artifacts') || '' : '';
}

/**
 * The repository a workspace on this node works in: its Installation's (the default when it names
 * none), else its checkout's; '' when there is no such workspace or it cannot say. What decides
 * which review document is staged into a workspace, and whose an old `pr-<n>` document is.
 */
function workspaceRepoOf(name) {
  const inst = (kubeList('instances')?.items || []).find((i) => (i.metadata?.labels?.[LABEL_WORKSPACE] || i.metadata?.name) === name);

  if (inst) {
    return String(inst.spec?.values?.repo || '').trim() || DEFAULT_REPO;
  }

  return fs.existsSync(path.join(WORKSPACES_ROOT, name)) ? treeRepo(name) : '';
}

// The review documents, keyed by repository since step 14 (review-docs.mjs): a new one under
// `.artifacts/<owner>__<name>-pr-<n>/review/`, an old `pr-<n>` one read and written where it is.
const reviewDocs = reviewDocsFor({
  fs,
  path,
  root:            partsRoot,
  rootOf:          partsRootOfWorkspace,
  // P6.3 (F18.3): collaborator's own parts root when acting on another person's workspace.
  actorRoot:       () => (partsPerson() ? partsRoot() : ''),
  workspacesRoot:  () => WORKSPACES_ROOT,
  workspaceRepo:   workspaceRepoOf,
  defaultRepo:     DEFAULT_REPO,
  // The workspaces that are reviews of a number, by their labels (step 17), not the `pr-<n>$` of their names.
  workspacesForPr: (num) => [...workspaceIdentities().values()].filter((w) => w.identity.kind === 'review' && w.identity.pr === num).map((w) => w.name),
});

/*
 * The dependabot triage document: which of its pull requests have been looked at.
 *
 * On the disk with the review comments, and under a dot so the artifacts page - which lists
 * `.artifacts/*` and so never sees a dotted name - does not show it as somebody's evidence. It
 * belongs to no pull request and no workspace, so it has no subject and nothing stages it.
 */
const dependabotFile = () => `${ partsRoot() }/.dependabot/reviews.json`;

/**
 * The Assistant's messages (assistant-messages.mjs, spec step 2a): one document, written whole, in the acting
 * person's parts (P2.9), or under `root`.
 */
const assistantFile = (root = partsRoot()) => `${ root }/.assistant/messages.json`;

/**
 * Change the Assistant's messages: `change(doc)` answers `{ doc, changed }`, written and pushed to the pages watching
 * GET /assistant when it changed. Never throws: what the Assistant says is never why an event or a run went wrong.
 */
function assistantChange(change, root = undefined) {
  try {
    const { doc, changed } = change(assistantDoc(readStoreDoc(assistantFile(root))));

    if (changed) {
      writeStoreDoc(assistantFile(root), trimMessages(doc));
      hubPublish((p) => p === '/assistant');
    }
  } catch (e) {
    console.error(`[dev-api] assistant: ${ e?.message || e }`);
  }
}

/**
 * Events as the Assistant says them, for nothing: a review asked of the person by name, and that same request taken
 * back once they reviewed it or the pull request ended.
 */
function assistantFromEvents(events) {
  assistantChange((start) => {
    let doc = start;
    let changed = false;

    for (const e of events) {
      let step = null;

      if (e.name === 'pr.review-requested' && !e.payload?.self) {
        step = upsertMessage(doc, { ...reviewRequestMessage(e), owner: partsOwner() });
      } else if (reviewRequestDone(e)) {
        const why = e.name === 'pr.reviewed' ? 'You reviewed it' : `It was ${ e.name === 'pr.merged' ? 'merged' : 'closed' }`;

        step = resolveMessages(doc, (m) => m.kind === 'review-requested' && m.key === e.subject, why);
      }
      if (step) {
        doc = step.doc;
        changed = changed || step.changed;
      }
    }

    return { doc, changed };
  });
}

/**
 * Today's asks of the Assistant (spec step 2b): a ledger by UTC day, so closing an ask's tab does not undo its count;
 * each person's, so the cap is too (P2.9).
 */
const assistantAsksFile = () => `${ partsRoot() }/.assistant/asks.json`;

/** Whose a message the Assistant says is (P2.9): the acting person's. */
const partsOwner = () => String(partsPerson()?.owner || '');

/**
 * Whether one more ask may start (assistant-messages.mjs assistantCapVerdict): today's asks, each with its cost as the
 * conversations document says it (unknown while it is not), against the daily limit.
 */
async function assistantCapToday() {
  const day = new Date().toISOString().slice(0, 10);
  const ledger = readStoreDoc(assistantAsksFile());
  const asks = ledger?.day === day && Array.isArray(ledger.asks) ? ledger.asks : [];
  const items = (await conversationDoc().catch(() => null))?.items || {};

  return assistantCapVerdict(asks.map((a) => ({ cost: items[a.id]?.cost ?? null })));
}

/** An ask made: counted for today. */
function assistantAskMade(id) {
  const day = new Date().toISOString().slice(0, 10);
  const ledger = readStoreDoc(assistantAsksFile());
  const asks = ledger?.day === day && Array.isArray(ledger.asks) ? ledger.asks : [];

  writeStoreDoc(assistantAsksFile(), { day, asks: [...asks, { id, at: new Date().toISOString() }] });
}

/** An automation's run as it moves, said in the Assistant: started, waiting on the person, finished, failed. */
function assistantRunMoved(run) {
  // A suggestion's run (step 2b) says its own picks. A run that did not run says nothing (design review W4): its Last run
  // cell says it, and someone without an agent of their own has no feed to read it in.
  if (!run || run.state === AUTO_SKIPPED || /^suggest-/.test(String(run.automation || ''))) {
    return;
  }
  assistantChange((doc) => upsertMessage(doc, { ...runMessage(run), owner: partsOwner() }));
}

/**
 * Read a document out of the store. The filesystem is the only place it is kept.
 *
 * There was a ConfigMap fallback here for exactly as long as it took to move the sixty that
 * existed - 161 pending comments, written out and checked against a backup before anything was
 * deleted. A fallback that outlives its migration is a second source of truth waiting to
 * disagree with the first.
 *
 * Null for a document that is not there, which is the honest answer and the one every caller
 * already handles: a pull request nobody has reviewed has no comments rather than an error.
 */
function readStoreDoc(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) ?? null;
  } catch {
    return null;
  }
}

async function readReview(repo, num, key) {
  return reviewDocs.read(repo, num, key);
}

/**
 * One document, written whole or not at all.
 *
 * To a temporary name and renamed over the target, so a reader never sees half of it - and so a
 * symlink to it is never pointed at a file that is mid-write.
 *
 * Owned by the node user, which is who reads and writes it through the staged name. This service
 * runs as root, so without the chown the file an agent is told it owns is one it cannot write,
 * and the symlink would be a promise this does not keep. Best effort: a filesystem that refuses
 * the chown is not a reason to lose the write.
 */
function writeStoreDoc(file, value) {
  const temp = `${ file }.${ process.pid }.tmp`;

  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(temp, JSON.stringify(value));
  try {
    fs.chownSync(temp, 1000, 1000);
  } catch { /* not every filesystem allows it; the content still landed */ }
  fs.renameSync(temp, file);
}

/**
 * Write one file of `repo`'s review document for `num` where it is kept (review-docs.mjs: an old
 * `pr-<n>` document where it was found, a new one under its repository), staged in that repository's
 * workspace as a symlink, and tell whoever watches it.
 */
async function writeReview(repo, num, key, value) {
  reviewDocs.write(repo, num, key, value);
  reviewPublish(repo, num);
}

async function localComments(repo, num) {
  return (await readReview(repo, num, 'comments.json')) || [];
}

async function saveComments(repo, num, comments) {
  await writeReview(repo, num, 'comments.json', comments);
}

/*
 * Replies an agent has drafted into somebody's thread, for a person to send.
 *
 * Kept apart from comments.json on purpose. Those are findings: they are counted, approved and
 * submitted together as one review, and a reply is none of that - it goes into a thread that
 * already exists, on its own, when somebody presses Send under it. Mixed in, every reader of the
 * findings would have to know to leave replies out, and the first one that did not would post a
 * reply as a new review comment on a line.
 *
 * Not a GitHub pending review either, which is what the harness this API stands in for used.
 * GitHub allows one pending review per person per pull request, and the panel submits findings
 * as a fresh review - so a pending review opened for a reply made every later submit fail.
 */
async function replyDrafts(repo, num) {
  return (await readReview(repo, num, 'replies.json')) || [];
}

async function saveReplyDrafts(repo, num, drafts) {
  await writeReview(repo, num, 'replies.json', drafts);
}

/*
 * The drafted replies, sent together (2026-11-19). Each was sent on its own with Send it, so answering a
 * round of feedback was a notification per thread; now each is marked good in the panel (a draft's
 * `status`, 'approved' once it is) and, once every one is, they go out as ONE review: a pending review,
 * each reply added to its thread in it, then submitted - what GitHub's own "Start a review" does with
 * replies. The REST review cannot hold a reply to a thread; GraphQL's can. A review is never left
 * pending: GitHub allows one per person per pull request, and a stranded one blocks every later submit,
 * so a failure part-way deletes it and nothing has gone out. Asked to, it also asks the reviewers who
 * commented or asked for changes to review again.
 */
const REPLY_THREADS_QUERY = `
  query($owner: String!, $name: String!, $num: Int!) {
    viewer { login }
    repository(owner: $owner, name: $name) {
      pullRequest(number: $num) {
        id
        reviewThreads(first: 100) { nodes { id comments(first: 100) { nodes { databaseId } } } }
        reviews(last: 100) { nodes { databaseId url body author { login } } }
        comments(last: 100) { nodes { databaseId url body author { login } } }
      }
    }
  }`;

/*
 * Where each drafted reply goes (2026-11-26). One answering a comment in a thread goes into that
 * thread. One answering what has no thread - a review's own summary ("two things left:"), or a comment
 * under the pull request - has nowhere on GitHub to be a reply, and was refused as answering "a thread no
 * longer on the pull request" even though what it answers is right there; it goes into the review's own
 * body instead, under a quote of what it answers, as GitHub's Quote reply writes one. Only a reply to
 * something gone is refused.
 */
function replyDraftsPlan(drafts, pr) {
  const threadOf = new Map();

  for (const t of pr?.reviewThreads?.nodes || []) {
    for (const c of t.comments?.nodes || []) {
      threadOf.set(Number(c.databaseId), t.id);
    }
  }
  const said = new Map([
    ...(pr?.reviews?.nodes || []).map((r) => [Number(r.databaseId), { ...r, kind: 'review' }]),
    ...(pr?.comments?.nodes || []).map((c) => [Number(c.databaseId), { ...c, kind: 'comment' }]),
  ]);
  const inThreads = [];
  const quoted = [];
  const lost = [];

  for (const d of drafts) {
    const to = Number(d.in_reply_to);

    if (threadOf.has(to)) {
      inThreads.push({ draft: d, thread: threadOf.get(to) });
    } else if (said.has(to)) {
      quoted.push({ draft: d, to: said.get(to) });
    } else {
      lost.push(d);
    }
  }

  return { inThreads, quoted, lost };
}

/** The review's body: the person's own words first, then each answer under the start of what it answers, linked. */
function replyDraftsQuoted(body, quoted) {
  const parts = body ? [body] : [];

  for (const { draft, to } of quoted) {
    const lines = String(to.body || '').replace(/\r/g, '').split('\n').map((l) => l.trimEnd()).filter(Boolean);
    const shown = lines.slice(0, 3).map((l) => `> ${ l }`);

    if (lines.length > 3) {
      shown.push('> …');
    }
    const who = to.author?.login || 'somebody';

    parts.push([`> [${ who }'s ${ to.kind === 'review' ? 'review' : 'comment' }](${ to.url })${ shown.length ? ':' : '' }`, ...shown, '', String(draft.body || '').trim()].join('\n'));
  }

  return parts.join('\n\n');
}

/** POST /my-work/pr/{n}/reply-drafts/send: `{ rerequest?: true | 'only', body? }`. */
async function replyDraftsSend(repo, num, asked = {}) {
  const only = asked.rerequest === 'only';

  return reviewDocs.turn(repo, num, async() => {
    const drafts = await replyDrafts(repo, num);
    const unjudged = drafts.filter((d) => d.status !== 'approved');

    if (!only && !drafts.length) {
      throw failure(409, 'There are no drafted replies to send.');
    }
    if (!only && unjudged.length) {
      throw failure(409, `Mark every reply good first: ${ unjudged.length } of ${ drafts.length } ${ unjudged.length === 1 ? 'is' : 'are' } not yet.`);
    }
    const [owner, name] = repo.split('/');
    const data = await graphql(REPLY_THREADS_QUERY, { owner, name, num });
    const viewer = data.viewer?.login || '';
    let url = '';

    if (!only) {
      url = await replyDraftsReview(data, drafts, String(asked.body || '').trim());
      await saveReplyDrafts(repo, num, (await replyDrafts(repo, num)).filter((d) => !drafts.some((sent) => sent.id === d.id)));
      reviewPublish(repo, num);
    }
    let rerequested = [];
    let rerequestError = '';

    if (asked.rerequest) {
      try {
        rerequested = await replyDraftsRerequest(repo, num, viewer);
      } catch (e) {
        if (only) {
          throw e;
        }
        rerequestError = e.message || String(e);
      }
    }
    await githubCall('/github/refresh', { method: 'POST', body: { items: [{ repo, number: num }] } }).catch(() => {});

    return {
      sent: only ? 0 : drafts.length, url, rerequested, ...(rerequestError ? { rerequestError } : {}),
    };
  });
}

/** The replies as one review of the person's: started, each added to its thread, submitted; deleted if any of it fails. */
async function replyDraftsReview(data, drafts, body) {
  const pr = data.repository?.pullRequest;
  const { inThreads, quoted, lost } = replyDraftsPlan(drafts, pr);

  if (!pr?.id) {
    throw failure(404, 'GitHub has no such pull request.');
  }
  if (lost.length) {
    throw failure(409, `${ lost.length === 1 ? 'A drafted reply answers a comment' : `${ lost.length } drafted replies answer comments` } no longer on the pull request: discard ${ lost.length === 1 ? 'it' : 'them' } first.`);
  }
  let review = '';

  try {
    review = (await graphql('mutation($pr: ID!) { addPullRequestReview(input: { pullRequestId: $pr }) { pullRequestReview { id } } }', { pr: pr.id }))
      ?.addPullRequestReview?.pullRequestReview?.id || '';
  } catch (e) {
    throw failure(409, `GitHub would not start the review: ${ e.message }. A review of yours already pending on this pull request (one begun on GitHub) blocks a new one: submit or discard it there first.`);
  }
  try {
    for (const { draft, thread } of inThreads) {
      await graphql('mutation($review: ID!, $thread: ID!, $body: String!) { addPullRequestReviewThreadReply(input: { pullRequestReviewId: $review, pullRequestReviewThreadId: $thread, body: $body }) { comment { id } } }', {
        review, thread, body: draft.body,
      });
    }
    const said = replyDraftsQuoted(body, quoted);
    const done = await graphql('mutation($review: ID!, $body: String) { submitPullRequestReview(input: { pullRequestReviewId: $review, event: COMMENT, body: $body }) { pullRequestReview { url } } }', {
      review, body: said || null,
    });

    return done?.submitPullRequestReview?.pullRequestReview?.url || '';
  } catch (e) {
    await graphql('mutation($review: ID!) { deletePullRequestReview(input: { pullRequestReviewId: $review }) { clientMutationId } }', { review }).catch(() => {});
    throw failure(502, `The replies were not sent, and nothing was posted: ${ e.message || e }`);
  }
}

/** Ask for a review again from those whose last review commented or asked for changes; not the author, not the asker, not a bot. */
async function replyDraftsRerequest(repo, num, viewer) {
  const [pull, reviews] = await Promise.all([
    ghRest('GET', `/repos/${ repo }/pulls/${ num }`),
    ghRest('GET', `/repos/${ repo }/pulls/${ num }/reviews?per_page=100`),
  ]);
  const author = pull?.user?.login || '';
  const latest = new Map();

  for (const r of Array.isArray(reviews) ? reviews : []) {
    if (r?.user?.login) {
      latest.set(r.user.login, r.state);
    }
  }
  const who = [...latest].filter(([login, state]) => login !== author && login !== viewer && !/\[bot\]$/.test(login) && ['CHANGES_REQUESTED', 'COMMENTED'].includes(state)).map(([login]) => login);

  if (!who.length) {
    throw failure(409, 'Nobody has commented on or asked for changes to this pull request, so there is no review to ask for again.');
  }
  await ghWrite({
    method: 'POST', path: `/repos/${ repo }/pulls/${ num }/requested_reviewers`, body: { reviewers: who }, item: { repo, number: Number(num) },
  });

  return who;
}

/**
 * Tell whoever watches a review document that it moved: its keyed topic, and the status tick, whose
 * review stages are read from it. Every route that writes one says so here, so a page hears its own
 * write and an agent's at once; review documents' fs.watch (reviewDocWatch) catches an edit made to
 * the staged file directly. The number-only topics a tab from before step 14 watched (`/comments`,
 * `/comments/revision`, `/review-run`) were published too for one release, and went in step 21.
 */
function reviewPublish(repo, num) {
  const topic = reviewDocTopic(repo, Number(num)).toLowerCase();

  hubPublish((p) => p.toLowerCase() === topic);
  kickStatusTick();
}

/** Keyed URLs (`/my-work/pr/{owner}/{name}/{n}/...`), rewritten to their number-only route with the repository kept. */
const prKeyed = new WeakSet();

/**
 * A keyed path served by its number-only route (review-docs.mjs, reviewDocKeyed): the path is the
 * route's, `?repo=` is the path's repository whatever the query said, and the URL is remembered as
 * keyed, so prRepoOf takes the repository from it and logs nothing.
 */
function prKeyedUrl(url) {
  const keyed = reviewDocKeyed(url.pathname);

  if (keyed) {
    url.pathname = keyed.path;
    url.searchParams.set('repo', keyed.repo);
    prKeyed.add(url);
  }

  return url;
}

/** The callers of the number-only review routes (step 14's aliases), by route, rule and caller, so they can be found and moved. */
const reviewAliases = new Map();

/**
 * The repository a `/my-work/pr/{n}...` request is about. A keyed path names it. A number-only one is
 * the alias, kept for one release for the skills and older tabs that call it (reviewDocAlias: its
 * `?repo=`, the calling workspace's, the only repository with that number, the default), and logged
 * once every ten minutes per caller and rule. A number that several repositories have, none of them
 * the default, is a 409 that names the keyed path to ask instead.
 */
async function prRepoOf(url, num) {
  if (prKeyed.has(url)) {
    return url.searchParams.get('repo');
  }
  // A route that takes the keyed path as it is: the review document's, which pages watch by it.
  const keyed = reviewDocKeyed(url.pathname);

  if (keyed) {
    return keyed.repo;
  }
  const req = callerRequest.getStore();
  const seen = await callerOf(req);
  // A pod in another dev- namespace (the agent pod's own tools, in dev-agents) is no workspace.
  const caller = seen.workspace && !workspaceRepoOf(seen.workspace) ? { ...seen, workspace: '' } : seen;
  const asked = url.searchParams.get('repo') || '';
  const answer = reviewDocAlias({
    asked, caller, candidates: REPO_NAME.test(asked) || caller.workspace ? [] : reviewDocs.reposWith(num), defaultRepo: DEFAULT_REPO,
  });
  const who = req?.devCaller ? `page ${ req.devCaller.username || '' }`.trim() : caller.workspace ? `workspace ${ caller.workspace }` : `address ${ String(req?.socket?.remoteAddress || '').replace(/^::ffff:/, '') || 'none' }`;
  const route = `${ req?.method || 'GET' } ${ shapeOf(url.pathname) }`;
  const key = `${ route } ${ answer.why } ${ who }`;
  const held = reviewAliases.get(key) || {
    route, why: answer.why, who, count: 0, firstAt: new Date().toISOString(), loggedAt: 0,
  };

  held.count++;
  held.lastAt = new Date().toISOString();
  held.repo = answer.repo;
  reviewAliases.delete(key);
  reviewAliases.set(key, held);
  if (reviewAliases.size > 300) {
    reviewAliases.delete(reviewAliases.keys().next().value);
  }
  if (Date.now() - held.loggedAt > 10 * 60_000) {
    held.loggedAt = Date.now();
    console.log(`[dev-api] a number-only review route (step 14's alias, for one release): ${ route } from ${ who }, read as ${ answer.repo || answer.candidates.join(' or ') } (${ answer.why })`);
  }
  if (!answer.repo) {
    throw failure(409, `#${ num } has review documents in ${ answer.candidates.join(' and ') }: ask for /my-work/pr/<owner>/<name>/${ num }${ url.pathname.replace(/^\/my-work\/pr\/\d+/, '') } instead.`);
  }

  return answer.repo;
}

/** GET /system/calls' `reviewAliases`: who still calls the number-only review routes, newest last; review documents watched. */
function reviewAliasReport() {
  return { callers: [...reviewAliases.values()].map(({ loggedAt, ...seen }) => seen), watched: reviewWatchers.size };
}

/** review dir -> its watcher and the topic it publishes, while a page watches that document (reviewDocWatch). */
const reviewWatchers = new Map();

/**
 * Watch a review document's directory while a page watches its topic, so an agent's edit to the staged
 * file reaches the page as the routes' writes do. Made by the topic's read; closed by reviewDocUnwatch
 * once nobody watches the topic. A directory not made yet has nothing to watch: its first write
 * publishes, and the next read watches it.
 */
function reviewDocWatch(repo, num) {
  const { dir, found } = reviewDocs.home(repo, num);
  const topic = reviewDocTopic(repo, num).toLowerCase();

  if (!found || reviewWatchers.has(dir) || reviewWatchers.size >= 200) {
    return;
  }
  try {
    let soon = null;
    const watcher = fs.watch(dir, () => {
      clearTimeout(soon);
      soon = setTimeout(() => hubPublish((p) => p.toLowerCase() === topic), 200);
    });

    watcher.on('error', () => {
      watcher.close();
      reviewWatchers.delete(dir);
    });
    reviewWatchers.set(dir, { watcher, topic });
  } catch { /* the floor reads it still */ }
}

/** Close the watchers of review documents no page watches any more. */
function reviewDocUnwatch() {
  for (const [dir, { watcher, topic }] of reviewWatchers) {
    if (![...watches.values()].some((w) => w.subs.size && w.path.split('?')[0].toLowerCase() === topic)) {
      watcher.close();
      reviewWatchers.delete(dir);
    }
  }
}

// Looked at once a minute: a directory stays watched at most that long after its last page.
setInterval(reviewDocUnwatch, 60_000).unref();

/**
 * Every review thread on the pull request, with the id a reply is filed against. `resolvedBy` is who resolved it (GitHub
 * says who but not when): the walk's Yours counts a thread of the person's resolved by somebody else.
 */
async function prThreads(num, repo) {
  const [owner, name] = repo.split('/');
  const data = await graphql(`
    query($owner: String!, $name: String!, $num: Int!) {
      repository(owner: $owner, name: $name) {
        pullRequest(number: $num) {
          reviewThreads(first: 100) {
            nodes {
              id isResolved isOutdated resolvedBy { login }
              comments(first: 100) { nodes { databaseId body author { login } createdAt path line } }
            }
          }
        }
      }
    }`, { owner, name, num });

  return (data.repository?.pullRequest?.reviewThreads?.nodes || []).map((t) => {
    const all = t.comments?.nodes || [];
    const first = all[0] || {};
    const last = all[all.length - 1] || {};

    return {
      threadId:   t.id,
      resolved:   t.isResolved,
      resolvedBy: t.resolvedBy?.login || null,
      outdated:   t.isOutdated,
      path:       first.path || null,
      line:       first.line ?? null,
      commentId:  first.databaseId ?? null,
      author:     first.author?.login || null,
      body:       first.body || '',
      replies:    Math.max(all.length - 1, 0),
      lastAuthor: last.author?.login || null,
      lastBody:   last.body || '',
      lastAt:     last.createdAt || null,
    };
  });
}

// Where the agent pod's files are, as this pod sees them. The agent pod keeps its
// workspace on a hostPath; the same directory is mounted here read-only (see api.ts,
// ensureWorkspaceApi) so a recording an agent made can be looked at before it goes anywhere.
const AGENT_ROOT = process.env.AGENT_WORKSPACE_ROOT || '/agent-workspace';
const AGENT_PREFIX = '/workspace/';
// And where every workspace's /workspace is (one directory per workspace, the rancher-dev App's
// hostPath): a review runs in the PR's workspace now, so its evidence is under that one.
const WORKSPACES_ROOT = process.env.WORKSPACES_ROOT || '/dev-workspaces';

// ── This release, and a copy of its source ──────────────────────────────────────────────────
//
// Live dev's Phase 5a (agents/docs/live-dev/plan.md §9, "Phase 5a, as built"): which release this process
// runs, read once at start from its own mount, which GET / names; and a copy of each release's
// source on the workspaces disk, so a rollback has an older release's source to put back after the
// kubelet has swapped the mount to a newer one. The rules are release-copies.mjs's.
const RELEASE_ROOT = path.join(WORKSPACES_ROOT, RELEASE_COPY_DIR);
const releaseCopyIo = {
  fs, path, crypto, zlib,
};
/*
 * Read at start, before anything can move the mount: the loader has just read the same mount, and
 * DEV_API_SOURCE_SHA256 says which server it started. The keys are held until the first tick has
 * copied them, then let go.
 */
const releaseCopyState = (() => {
  const dir = process.env.DEV_API_SOURCE_DIR || '/seed';
  const state = {
    dir, release: '', verified: false, why: '', files: null, copies: {}, sweep: null, checkedAt: '',
  };

  try {
    state.files = releaseCopyMount(releaseCopyIo, dir);
    Object.assign(state, releaseCopyRunning(releaseCopyIo, state.files, process.env.DEV_API_SOURCE_SHA256 || ''));
  } catch (e) {
    state.why = `${ dir } could not be read: ${ e?.message || e }`;
  }
  if (!state.release) {
    state.files = null;
  }
  console.log(`[dev-api] release: ${ state.release || 'unknown' }${ state.verified ? '' : ` (${ state.why })` }`);

  return state;
})();

/**
 * Keep the copies: this process's own release once, by every process (it is what each runs, read off
 * its own mount), the other two services' by the holder (read from their ConfigMaps, one copy being
 * enough), and the sweep to the newest RELEASE_COPY_KEEP, the release running here kept whatever its
 * age. Quiet when there is nothing to do; a failure is said and tried again on the next tick.
 */
async function releaseCopyTick() {
  const state = releaseCopyState;
  const at = new Date().toISOString();

  state.checkedAt = at;
  if (state.files) {
    const files = state.files;

    try {
      const kept = releaseCopyKeep(releaseCopyIo, {
        root: RELEASE_ROOT, version: state.release, service: 'dev-api', files, at,
      });

      state.files = null;
      state.copies['dev-api'] = {
        version: state.release, kept: kept.kept, at, why: '',
      };
      if (kept.kept === 'copied') {
        console.log(`[dev-api] release: kept a copy of ${ state.release }'s source in ${ kept.dir }`);
      }
    } catch (e) {
      state.copies['dev-api'] = {
        version: state.release, kept: 'failed', at, why: String(e?.message || e),
      };
      console.error(`[dev-api] release: ${ state.release }'s source could not be copied: ${ e?.message || e }`);
    }
  }
  if (auto.holder) {
    for (const service of RELEASE_COPY_SERVICES.filter((name) => name !== 'dev-api')) {
      state.copies[service] = await releaseCopySibling(service, at).catch((e) => {
        console.error(`[dev-api] release: ${ service }'s source could not be copied: ${ e?.message || e }`);

        return {
          version: '', kept: 'failed', at, why: String(e?.message || e),
        };
      });
    }
  }
  try {
    state.sweep = { at, ...releaseCopySweep(releaseCopyIo, { root: RELEASE_ROOT, protect: state.release ? [state.release] : [] }) };
    if (state.sweep.removed.length) {
      console.log(`[dev-api] release: swept the copies of ${ state.sweep.removed.join(', ') }`);
    }
  } catch (e) {
    state.sweep = {
      at, kept: [], removed: [], leftovers: [], error: String(e?.message || e),
    };
    console.error(`[dev-api] release: the sweep of ${ RELEASE_ROOT } failed: ${ e?.message || e }`);
  }
}

/**
 * Copy another service's source for the release its ConfigMap carries, when that release has none
 * yet. Its labels first (PartialObjectMetadata, a few hundred bytes), so a look that finds the copy
 * there costs no read of the source; on a cluster without the service (ui-aggregator-api is on
 * `local` only) there is nothing to copy, and that is no failure.
 */
async function releaseCopySibling(service, at) {
  const url = `/api/v1/namespaces/${ NAMESPACE }/configmaps/${ service }`;
  let meta = null;

  try {
    meta = await k8s(url, { headers: { accept: 'application/json;as=PartialObjectMetadata;g=meta.k8s.io;v=v1' } });
  } catch (e) {
    if (e?.status === 404) {
      return {
        version: '', kept: 'absent', at, why: `no ${ NAMESPACE }/${ service } here`,
      };
    }
    throw e;
  }
  const label = String(meta?.metadata?.labels?.[RELEASE_COPY_LABEL] || '');

  if (RELEASE_COPY_VERSION.test(label) && releaseCopyHas(releaseCopyIo, RELEASE_ROOT, label, service)) {
    return {
      version: label, kept: 'present', at, why: '',
    };
  }
  const { version, files, why } = releaseCopyOfConfigMap(await k8s(url), service);

  if (!files) {
    return {
      version: label, kept: 'skipped', at, why,
    };
  }
  const kept = releaseCopyKeep(releaseCopyIo, {
    root: RELEASE_ROOT, version, service, files, at,
  });

  if (kept.kept === 'copied') {
    console.log(`[dev-api] release: kept a copy of ${ service } ${ version }'s source in ${ kept.dir }`);
  }

  return {
    version, kept: kept.kept, at, why: '',
  };
}

/** GET /system/releases: what this process runs, the copies on the disk, and what the last tick did. */
function releaseCopyAnswer() {
  const state = releaseCopyState;

  return {
    release:   state.release,
    verified:  state.verified,
    why:       state.why,
    mount:     state.dir,
    root:      RELEASE_ROOT,
    keep:      RELEASE_COPY_KEEP,
    pending:   !!state.files,
    checkedAt: state.checkedAt,
    last:      state.copies,
    sweep:     state.sweep,
    copies:    releaseCopyList(releaseCopyIo, RELEASE_ROOT),
  };
}

/** The seed as the extension shipped it, as the ConfigMap carries it (gzipped) or used to. */
function bakedSeed() {
  try {
    return JSON.parse(zlib.gunzipSync(Buffer.from(fs.readFileSync('/seed/seed.json.gz.b64', 'utf8'), 'base64')).toString('utf8'));
  } catch {
    return JSON.parse(fs.readFileSync('/seed/seed.json', 'utf8'));
  }
}

// ── What a workspace is laid out from: a private repository ─────────────────────────────────
//
// Skills, rules, CLAUDE.md, and the workspace's own scripts (the layout step, bin/, the git hook,
// settings). None of them are in this extension. They live in one private repository, and this
// service pulls its branch, so a commit there reaches every workspace without a release here: the
// seed's version carries the repository's commit, and the skill rollout (seed-rollout.mjs) lays the
// seed out again when it moves. The seed a workspace gets is three layers: the one file the extension
// ships (CLAUDE.dev.md, what CLAUDE.md says about this environment), the repository's files, and
// the Skills page's overrides over those. An edit saved on that page is an override until it is committed, and
// committing writes it to the repository, where it replaces the override.

const aiSkillsStore = aiSkillsStoreFor({
  k8s,
  namespace:         NAMESPACE,
  failure,
  githubRaw,
  githubOwner,
  ghRest,
  bakedSeed,
  skillOverridesFor: (person) => personDefaults.skillOverridesFor(person),
  defaultsPerson,
  routeGuardCaller:  (req) => routeGuard.caller(req),
  peopleAgent:       (userId) => people.agent(userId),
});
const {
  aiSkillsDefaultRefresh, aiSkillsRepo, aiSkillsRepoOrRefuse, aiSkillsSnapshot, saveAiSkillsSnapshot,
  aiSkillsCommit, aiSkillsFiles, aiSkillsRead, shippedSeed, skillOverrides, agentSeedSkills, agentSeed,
  seedVersion, listSkills, readSkill, writeConfigValue, writeSkillOverride, commitSkill, saveSkill, dropSkillOverride,
} = aiSkillsStore;

/*
 * A person's own defaults over the cluster's, over what shipped (multi-user P2.11, person-defaults.mjs): the cluster
 * documents are read as they always were, and a person's own, `dev-u-<id>/defaults` and `dev-u-<id>/skills`, once
 * their record has `docs` in `moved`.
 */
const personDefaults = personDefaultsFor({
  cluster: async(kind) => Promise.resolve().then(() => ({
    'comment-style':  () => commentStyleHeld.get(),
    'agent-defaults': () => agentDefaultsHeld.get(),
    actions:          () => actionsDocRead(),
    prompts:          () => promptOverrides(),
  })[kind]()).catch(() => null),
  clusterSkills: () => skillOverrides(),
  own:           (namespace, name) => personDefaultsMap(namespace, name).get(),
});

/** A person's own maps, held a few seconds (seedVersion is asked on every preparation) and forgotten on their write. */
const personDefaultsMaps = new Map();

function personDefaultsMap(namespace, name) {
  const key = `${ namespace }/${ name }`;

  if (!personDefaultsMaps.has(key)) {
    personDefaultsMaps.set(key, heldFor(5_000, () => k8s(`/api/v1/namespaces/${ namespace }/configmaps/${ name }`).catch((e) => (e?.status === 404 ? null : Promise.reject(e)))));
  }

  return personDefaultsMaps.get(key);
}

/** Whose own defaults apply: a person with a record, else nobody (the cluster's), as a refused or unknown caller is. */
function defaultsPerson(person = partsPerson()) {
  return person && !person.refused && person.record !== false ? person : null;
}

/** The acting person's value of a default; a failed read of their own is the cluster's, so a launch or a prompt goes on. */
function defaultsOf(kind, person = partsPerson()) {
  return personDefaults.defaultsFor(defaultsPerson(person), kind).catch(() => personDefaults.defaultsFor(null, kind));
}

/** The person a workspace is laid out for (P2.11): its owner's, whose own skills its seed carries. */
async function workspacePersonOf(name) {
  const owner = workspaceOwnerOf(name);

  return defaultsPerson(owner ? await people.byOwner(owner) : null);
}

// ── The spec ─────────────────────────────────────────────────────────────────────
//
// This API is used by agents, and an agent given a URL and a sentence invents the rest. So the
// routes describe themselves. There was no OpenAPI document here before this one - nothing in the
// repository matched `openapi` or `swagger` - so it starts with the routes an agent needs today,
// and the others get described as they are touched rather than in one unverifiable sweep.
//
// Served, not generated at build time, because it has to agree with `routes` in this same file:
// a spec kept somewhere else is a spec that drifts the first time a path changes.


/** The spec as served: each operation with its route class (S3, route-guard.mjs), worked out on the first ask. */
let openApiClassed = null;

/** The edited prompt templates, by the action's key: what a button sends before the variables go in. */
async function promptOverrides() {
  try {
    const map = await k8s(`/api/v1/namespaces/${ NAMESPACE }/configmaps/${ SKILLS_MAP }`);
    const out = {};

    for (const [key, value] of Object.entries(map.data || {})) {
      const m = /^prompt__([A-Za-z0-9-]+)$/.exec(key);

      if (m) {
        out[m[1]] = value;
      }
    }

    return out;
  } catch (e) {
    if (e.status === 404) {
      return {};
    }
    throw e;
  }
}

/**
 * The person's action buttons (action-registry.mjs): per context the actions on its button, the shipped actions they
 * edited and their own. One document in its own ConfigMap, read by every page and by the prompts dev-api sends itself.
 */
const ACTIONS_MAP = process.env.DEV_ACTIONS_MAP || 'dev-actions';
const ACTIONS_KEY = 'actions.json';

async function actionsDocRead() {
  try {
    const map = await k8s(`/api/v1/namespaces/${ NAMESPACE }/configmaps/${ ACTIONS_MAP }`);
    const doc = JSON.parse(map.data?.[ACTIONS_KEY] || '{}');

    return doc && typeof doc === 'object' && !Array.isArray(doc) ? doc : {};
  } catch (e) {
    if (e.status === 404 || e instanceof SyntaxError) {
      return {};
    }
    throw e;
  }
}

async function actionsDocWrite(doc) {
  await k8sUpsertConfigMap(k8s, {
    namespace: NAMESPACE,
    name:      ACTIONS_MAP,
    data:      { [ACTIONS_KEY]: JSON.stringify(doc) },
    labels:    { 'dev.rancher.io/kind': 'actions' },
  });
}

/** `person`'s words for a shipped prompt dev-api sends itself, when they edited it and kept it a prompt; else ''. */
async function actionsEditedBody(id, person) {
  const edit = (await defaultsOf('actions', person))?.edited?.[id];

  return edit && typeof edit.body === 'string' && edit.body.trim() && (!edit.kind || edit.kind === 'prompt') ? edit.body : '';
}



/**
 * The workspace a PR's review ran in, from its run record. Remembered as the record is read or
 * written, because the callers that want it are synchronous; a PR whose run has not been read
 * yet answers null, and its evidence is then found by looking in every workspace instead.
 */
const reviewProjects = new Map();

function reviewWorkspace(num) {
  return reviewProjects.get(Number(num)) || null;
}

function rememberReviewWorkspace(num, run) {
  if (run?.project) {
    reviewProjects.set(Number(num), run.project);
  }
}

const ARTIFACT_TYPES = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.webm': 'video/webm', '.mp4': 'video/mp4', '.mov': 'video/quicktime',
  '.log': 'text/plain', '.txt': 'text/plain', '.json': 'application/json', '.md': 'text/markdown',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.flac': 'audio/flac',
  '.pdf': 'application/pdf', '.bmp': 'image/bmp', '.ico': 'image/x-icon', '.mkv': 'video/x-matroska',
};

// Source and prose an agent leaves beside its recordings: the script that drove the browser, a
// PR body, a patch. Served as plain text whatever they are - an `.html` or `.svg` from this tree
// opened in a tab is on the dashboard's own origin, and must be read there, not run.
for (const ext of ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.cts', '.tsx', '.vue', '.css', '.scss', '.html', '.htm', '.xml',
  '.yaml', '.yml', '.toml', '.ini', '.cfg', '.conf', '.env', '.sh', '.bash', '.zsh', '.py', '.go', '.rb', '.rs', '.java', '.sql',
  '.diff', '.patch', '.csv', '.tsv', '.out', '.err', '.map', '.lock', '.markdown', '.mdx', '.har', '.ndjson', '.jsonl']) {
  ARTIFACT_TYPES[ext] = 'text/plain';
}

function extOf(name) {
  const dot = name.lastIndexOf('.');

  return dot === -1 ? '' : name.slice(dot).toLowerCase();
}

function attachmentKind(name) {
  const type = ARTIFACT_TYPES[extOf(name)] || '';

  return type.startsWith('image/') ? 'image' : type.startsWith('video/') ? 'video' : 'file';
}

/**
 * A path an agent wrote (`/workspaces/<name>/artifacts/x.webm`, or relative to it) as a file
 * here, or null. Looked for in the PR's own workspace first, then in any workspace, then in the
 * agent pod's directory, which is where a review ran before workspaces were the harness's
 * containers.
 *
 * Both spellings of the root are stripped: a workspace's tree is at `/workspaces/<name>` now,
 * and evidence recorded when it was `/workspace` is still worth finding.
 */
function artifactFile(given, num = null) {
  const rel = String(given || '')
    .replace(/^\/?workspaces\/[^/]+\//, '')
    .replace(/^\/?workspace\//, '')
    .replace(/^\/+/, '');

  if (!rel || rel.split('/').includes('..')) {
    return null;
  }

  const roots = [];
  const own = num ? reviewWorkspace(num) : null;

  if (own) {
    roots.push(`${ WORKSPACES_ROOT }/${ own }`);
  }
  try {
    for (const name of fs.readdirSync(WORKSPACES_ROOT)) {
      if (name !== own) {
        roots.push(`${ WORKSPACES_ROOT }/${ name }`);
      }
    }
  } catch { /* no workspaces mounted */ }
  roots.push(AGENT_ROOT);

  for (const root of roots) {
    const full = `${ root }/${ rel }`;

    try {
      if (fs.statSync(full).isFile()) {
        return full;
      }
    } catch { /* not there */ }
  }

  return null;
}

// ---------------------------------------------------------------------------
// A comment's evidence, uploaded to GitHub for real.
//
// A screenshot or a recording cannot go up with an API token: `user-attachments`
// is a browser flow - a CSRF token that only the classic comment box renders, a
// policy call, a POST to the bucket it names, then a confirm. The one thing here
// holding a github.com session is the shared browser in `dev-system`, which
// a person signs in once (see the Conversations page). So this pod reads the file
// off the mounted workspace and runs GitHub's own flow *inside a page of that
// browser*, where the cookies already are.
//
// Over raw CDP rather than playwright, which is not installed here and would be
// most of a gigabyte to add for one call. Node 24's global WebSocket drives a
// single tab well enough, and the page-side half is the same script the
// `my-pr-create` skill runs (the skills repository's rancher-dashboard/.claude/skills/my-pr-create/upload-github-assets.mjs)
// - keep the two in step.

const GITHUB_BROWSER_CDP = process.env.GITHUB_BROWSER_CDP || 'http://github-browser.dev-system.svc.cluster.local:9222';

// GitHub rejects the policy request when the extension and the content type disagree, so every
// extension we upload needs an entry here.
const UPLOAD_TYPES = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.webm': 'video/webm', '.mp4': 'video/mp4', '.mov': 'video/quicktime',
};

/**
 * Chromium's CDP refuses a Host header that is not localhost or an IP: its anti DNS-rebinding
 * guard. Each person's browser is reached by service name across the cluster, so resolve it first.
 */
async function cdpBase(person = null) {
  const raw = (person ? personBrowserPlace(person)?.cdpUrl : '') || GITHUB_BROWSER_CDP;
  const parsed = new URL(raw);

  if (parsed.hostname !== 'localhost' && !/^[0-9.]+$/.test(parsed.hostname)) {
    const { lookup } = await import('node:dns/promises');

    parsed.hostname = (await lookup(parsed.hostname)).address;
  }

  return parsed.origin;
}

/**
 * Whether `person`'s GitHub browser is signed in to GitHub, asked without loading a page.
 */
async function githubBrowserSession(person = null) {
  const base = await cdpBase(person);
  const info = await fetch(`${ base }/json/version`, { signal: AbortSignal.timeout(5000) })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);

  if (!info?.webSocketDebuggerUrl) {
    return { signedIn: false, reachable: false, detail: 'Your agents\' browser is not answering.' };
  }

  const session = cdpSession(info.webSocketDebuggerUrl);

  try {
    const { cookies } = await session.send('Storage.getCookies', {});
    const mine = (cookies || []).filter((c) => String(c.domain || '').endsWith('github.com'));
    const named = new Set(mine.map((c) => c.name));
    // GitHub's own word first: it sets `logged_in=no` on a visit its session no longer stands behind, while a
    // `user_session` cookie can outlive the session it names.
    const loggedIn = mine.find((c) => c.name === 'logged_in');
    const signedIn = loggedIn ? loggedIn.value === 'yes' : named.has('user_session');
    // Whose session it is, for Settings' row (onboarding P3): GitHub names the login in `dotcom_user`.
    const login = signedIn ? String(mine.find((c) => c.name === 'dotcom_user')?.value || '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 39) : '';

    return {
      signedIn,
      login,
      reachable: true,
      detail:    signedIn ? '' : 'Your agents\' browser is signed out of github.com. Sign in when Workbench asks; recordings are uploaded through its session.',
    };
  } catch (e) {
    return { signedIn: false, reachable: true, detail: `Your agents' browser could not be asked: ${ e?.message || e }` };
  } finally {
    session.close?.();
  }
}

/**
 * Sign `person`'s GitHub browser out of github.com (never touches another person's browser).
 */
async function githubBrowserSignOut(person = null) {
  const base = await cdpBase(person);
  const info = await fetch(`${ base }/json/version`, { signal: AbortSignal.timeout(5000) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);

  if (!info?.webSocketDebuggerUrl) {
    throw failure(503, 'Your agents\' browser is not answering.');
  }
  const session = cdpSession(info.webSocketDebuggerUrl);

  try {
    const { cookies } = await session.send('Storage.getCookies', {});
    const gone = (cookies || []).filter((c) => String(c.domain || '').endsWith('github.com') && GITHUB_SESSION_COOKIES.includes(c.name));

    if (gone.length) {
      await session.send('Storage.setCookies', {
        cookies: gone.map((c) => ({
          name: c.name, value: '', domain: c.domain, path: c.path || '/', secure: !!c.secure, httpOnly: !!c.httpOnly, sameSite: c.sameSite, expires: 1,
        })),
      });
    }
    hubPublish((p) => p === '/github/signin');

    return { signedOut: true, cookies: gone.length };
  } finally {
    session.close?.();
  }
}

/*
 * Each person's GitHub browser sign-in asks (P4.2 / R2 P4.11): kept in `dev-u-<id>/github-signin`.
 */
const GITHUB_SIGNIN_ASK_MS = 12 * 60 * 60_000;

async function browserDocRead(place) {
  if (!place) {
    return null;
  }
  const cm = await k8s(`/api/v1/namespaces/${ place.namespace }/configmaps/${ place.name }`).catch((e) => (e?.status === 404 ? null : Promise.reject(e)));
  const raw = cm?.data?.[place.key];

  if (typeof raw !== 'string' || !raw.trim()) {
    return null;
  }
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function browserDocWrite(place, value, owner = '') {
  if (!place) {
    return;
  }
  await k8sUpsertConfigMap(k8s, {
    namespace: place.namespace,
    name:      place.name,
    data:      { [place.key]: JSON.stringify(value) },
    labels:    owner ? { 'dev.rancher.io/owner': owner } : {},
  });
}

async function githubSigninAsks(person = null) {
  const places = personBrowserPlaces(person);
  const doc = (places ? await browserDocRead(places.signin).catch(() => null) : null) || {};

  return (Array.isArray(doc.asks) ? doc.asks : []).filter((a) => Date.now() - (Date.parse(a.at) || 0) < GITHUB_SIGNIN_ASK_MS);
}

/** Write `person`'s asks and tell their pages watching /github/signin. */
async function githubSigninWrite(asks, person = null) {
  const places = personBrowserPlaces(person);

  if (places) {
    await browserDocWrite(places.signin, { asks }, String(person.owner || ''));
  }
  hubPublish((p) => p === '/github/signin');
}

/** Ask `person` to sign their GitHub browser in: one ask per asker, the newest kept. */
async function githubSigninAsk(who, reason = '', person = null) {
  const asks = await githubSigninAsks(person);

  await githubSigninWrite([...asks.filter((a) => a.who !== who), { who, reason: String(reason || '').slice(0, 200), at: new Date().toISOString() }], person);
}

/** GET /github/signin: whether `person`'s browser is signed in, and who is waiting for it to be. Signed in, the asks go. */
async function githubSigninStatus(person = null) {
  const [session, asks] = await Promise.all([githubBrowserSession(person), githubSigninAsks(person)]);

  if (session.signedIn && asks.length) {
    await githubSigninWrite([], person).catch(() => {});

    return { ...session, asks: [] };
  }

  return { ...session, asks };
}

/**
 * Whether `person`'s browser is really signed in to GitHub: github.com loaded in its default context.
 */
async function githubSessionVerify(person = null) {
  const base = await cdpBase(person);
  const opened = await fetch(`${ base }/json/new?${ encodeURIComponent('https://github.com/') }`, { method: 'PUT', signal: AbortSignal.timeout(5000) })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);

  if (!opened?.webSocketDebuggerUrl) {
    return null;
  }
  const session = cdpSession(opened.webSocketDebuggerUrl);

  try {
    const until = Date.now() + 20_000;

    while (Date.now() < until) {
      const seen = await evaluate(session, () => ({
        ready: document.readyState, host: location.hostname, user: document.querySelector('meta[name="user-login"]')?.content || '',
      })).catch(() => null);

      if (seen?.ready === 'complete' && seen.host === 'github.com') {
        return seen.user;
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }

    return null;
  } finally {
    session.close();
    await fetch(`${ base }/json/close/${ opened.id }`).catch(() => {});
  }
}

/** POST /github/signin/request: an agent that needs its actor's browser signed in, waiting up to ?wait= seconds. */
async function githubSigninRequest(req, body = {}, waitSeconds = 0) {
  const person = await personHere(req);
  const caller = await callerOf(req);
  const who = caller.workspace || String(body.from || '').slice(0, 80) || 'something on the cluster';
  const user = await githubSessionVerify(person).catch(() => null);

  if (user || (user === null && (await githubBrowserSession(person)).signedIn)) {
    await browserContextsGithubSync(person).catch(() => {});

    return { signedIn: true, note: 'Your agents\' browser is signed in to GitHub: uploads go up as you.' };
  }
  await githubSigninAsk(who, body.reason, person);
  const until = Date.now() + Math.min(Math.max(Number(waitSeconds) || 0, 0), 600) * 1000;

  while (Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    if ((await githubBrowserSession(person)).signedIn) {
      await githubSigninWrite([], person).catch(() => {});

      return { signedIn: true, note: 'Signed in: your agents\' browser is signed in to GitHub again.' };
    }
  }

  return { signedIn: false, waiting: true, note: 'Your agents\' browser is signed out of GitHub. You have been asked to sign in on Workbench; ask again (or pass ?wait=) once you have.' };
}

/** Who an upload is for, from where its file is: a workspace's tree, else an upload. */
function githubSigninWho(file) {
  return (/\/workspaces\/([a-z0-9][a-z0-9-]*)\//.exec(String(file || '')) || [])[1] || 'an evidence upload';
}

/*
 * Per-person GitHub browser sign-in drivers (P4.2): each person's sign-in attempt targets their own
 * browser pod (`dev-u-<id>/browser` or adopted `dev-system/github-browser`) so two people never collide.
 */
const githubLoginDrivers = new Map();

function githubLoginFor(person) {
  const key = String(person?.owner || 'default');
  let driver = githubLoginDrivers.get(key);

  if (!driver) {
    driver = githubLoginDriver({
      base:       () => cdpBase(person),
      connect:    cdpSession,
      onSignedIn: async() => {
        await browserContextsGithubSync(person).catch((e) => console.error('[dev-api] copying the GitHub sign-in into the workspaces\' browser contexts failed:', e.message || e));
        await githubSigninWrite([], person).catch(() => {});
      },
    });
    githubLoginDrivers.set(key, driver);
  }

  return driver;
}

// ---------------------------------------------------------------------------
// Per-person workspace browser contexts (P4.2 / R2 P4.11): filed in `dev-u-<id>/browser-contexts`.

/** One ask per person+workspace at a time: two agents of one review asking at once must not make two contexts. */
const browserContextAsks = new Map();
/** When each of the default context's tabs was first seen, for the sweep (browserContextsSweepPlan). */
let browserTabsFirstSeen = {};

async function browserContextRecords(person = null) {
  const places = personBrowserPlaces(person);
  const doc = (places ? await browserDocRead(places.contexts).catch(() => null) : null) || {};

  return doc.contexts && typeof doc.contexts === 'object' ? doc.contexts : {};
}

async function browserContextsWrite(contexts, person = null) {
  const places = personBrowserPlaces(person);

  if (places) {
    await browserDocWrite(places.contexts, { contexts }, String(person.owner || ''));
  }
  hubPublish((p) => p === '/browser/contexts');
}

/** A CDP session on `person`'s browser pod itself (not a tab), or a 503 saying it is not answering. */
async function browserSession(person = null) {
  const base = await cdpBase(person);
  const info = await fetch(`${ base }/json/version`, { signal: AbortSignal.timeout(5000) })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);

  if (!info?.webSocketDebuggerUrl) {
    throw Object.assign(new Error('Your agents\' browser is not answering.'), { status: 503 });
  }

  return cdpSession(info.webSocketDebuggerUrl);
}

/** The person's GitHub session into a context, unless it already holds that one. */
async function browserContextGithub(session, browserContextId, defaultCookies) {
  const github = githubCookieParams(defaultCookies, { session: true });
  const want = githubSessionValue(defaultCookies);

  if (!github.length || !want) {
    return false;
  }
  const { cookies } = await session.send('Storage.getCookies', { browserContextId });

  if (githubSessionValue(cookies) === want) {
    return false;
  }
  await session.send('Storage.setCookies', { cookies: github, browserContextId });

  return true;
}

/**
 * POST /browser/contexts/{workspace}[/{agent}]: the workspace's context in the actor's own browser pod.
 */
async function browserContextFor(req, workspace, agent = '') {
  if (!BROWSER_CONTEXT_NAME.test(workspace)) {
    throw Object.assign(new Error(`${ workspace } is not a workspace's name.`), { status: 400 });
  }
  if (agent && !BROWSER_AGENT_NAME.test(agent)) {
    throw Object.assign(new Error(`${ agent } is not an agent's label: a-z, 0-9 and -, 40 at most.`), { status: 400 });
  }
  const person = await personHere(req);
  const caller = await callerOf(req);

  if (caller.workspace && caller.workspace !== workspace) {
    throw Object.assign(new Error(`A workspace uses its own browser context: ${ caller.workspace } asked for ${ workspace }'s.`), { status: 403 });
  }
  const key = agent ? `${ workspace }/${ agent }` : workspace;
  const lockKey = `${ person.owner }:${ workspace }`;
  // One ask at a time for the actor's workspace and all its agents.
  const before = browserContextAsks.get(lockKey) || Promise.resolve();
  const ask = before.catch(() => {}).then(() => browserContextEnsure(key, agent ? workspace : '', person));

  browserContextAsks.set(lockKey, ask);
  try {
    return { ...(await ask), workspace, agent };
  } finally {
    if (browserContextAsks.get(lockKey) === ask) {
      browserContextAsks.delete(lockKey);
    }
  }
}

async function browserContextEnsure(workspace, startFrom = '', person = null) {
  const session = await browserSession(person);

  try {
    const records = await browserContextRecords(person);
    const { browserContextIds = [] } = await session.send('Target.getBrowserContexts');
    const now = new Date().toISOString();
    let record = records[workspace];
    const made = !record || !browserContextIds.includes(record.id);

    if (made) {
      const { browserContextId } = await session.send('Target.createBrowserContext', {});

      record = { id: browserContextId, created: now, used: now };
      const base = startFrom ? records[startFrom] : null;

      if (base && browserContextIds.includes(base.id)) {
        const { cookies: theirs } = await session.send('Storage.getCookies', { browserContextId: base.id });

        if (theirs?.length) {
          await session.send('Storage.setCookies', { cookies: browserCookieParams(theirs), browserContextId }).catch(() => {});
        }
      }
    }
    const { cookies } = await session.send('Storage.getCookies', {});
    const github = await browserContextGithub(session, record.id, cookies);

    if (made || Date.now() - (Date.parse(record.used) || 0) >= BROWSER_CONTEXT_TOUCH_MS) {
      record = { ...record, used: now };
      await browserContextsWrite({ ...(await browserContextRecords(person)), [workspace]: record }, person);
    }

    return {
      workspace, id: record.id, created: record.created, used: record.used, made, github,
    };
  } finally {
    session.close();
  }
}

/**
 * A home tab in the default context, opened first when closing `closing` (or disposing a context) would
 * leave the browser no window: Chromium quits then, and nothing here could start it again (2026-11-20).
 */
async function browserKeepWindow(session, closing = []) {
  const [{ browserContextIds = [] }, { targetInfos = [] }] = await Promise.all([
    session.send('Target.getBrowserContexts'),
    session.send('Target.getTargets'),
  ]);

  if (browserHomeNeeded({ contextIds: browserContextIds, targets: targetInfos, closing })) {
    await session.send('Target.createTarget', { url: BROWSER_HOME_URL });
  }
}

/** GET /browser/contexts: each workspace's context and its tabs in the caller's own browser pod. */
async function browserContextsList(person = null) {
  const records = await browserContextRecords(person);
  let session = null;

  try {
    session = await browserSession(person);
    const [{ browserContextIds = [] }, { targetInfos = [] }] = await Promise.all([
      session.send('Target.getBrowserContexts'),
      session.send('Target.getTargets'),
    ]);

    return {
      reachable: true, idleMs: BROWSER_CONTEXT_IDLE_MS, ...browserContextsView({ records, contextIds: browserContextIds, targets: targetInfos }),
    };
  } catch (e) {
    return {
      reachable: false, detail: e.message || String(e), idleMs: BROWSER_CONTEXT_IDLE_MS, ...browserContextsView({ records }),
    };
  } finally {
    session?.close();
  }
}

/** DELETE /browser/contexts/{workspace}[/{agent}]: its context disposed in the caller's own browser pod. */
async function browserContextClose(workspace, person = null) {
  const records = await browserContextRecords(person);
  const record = records[workspace];

  if (!record) {
    return { closed: false, note: `${ workspace } has no browser context.` };
  }
  const session = await browserSession(person);

  try {
    await browserKeepWindow(session);
    await session.send('Target.disposeBrowserContext', { browserContextId: record.id }).catch(() => {});
  } finally {
    session.close();
  }
  const { [workspace]: gone, ...rest } = await browserContextRecords(person);

  await browserContextsWrite(rest, person);

  return { closed: true };
}

/** DELETE /browser/tabs/{targetId}: one tab in the caller's own browser pod; 403 if not in their browser (F21.2). */
async function browserTabClose(targetId, person = null) {
  if (!BROWSER_TARGET_ID.test(targetId)) {
    throw Object.assign(new Error(`${ targetId } is not a tab's id.`), { status: 400 });
  }
  const session = await browserSession(person);

  try {
    const { targetInfos = [] } = await session.send('Target.getTargets');

    if (!targetInfos.some((t) => t?.targetId === targetId)) {
      throw failure(403, 'Not yours.');
    }
    await browserKeepWindow(session, [targetId]);
    await session.send('Target.closeTarget', { targetId });
  } finally {
    session.close();
  }
  hubPublish((p) => p === '/browser/contexts');

  return { closed: true };
}

/** After a sign-in: the new session into every workspace's context in `person`'s browser pod. */
async function browserContextsGithubSync(person = null) {
  const records = await browserContextRecords(person);
  const session = await browserSession(person);

  try {
    const { browserContextIds = [] } = await session.send('Target.getBrowserContexts');
    const { cookies } = await session.send('Storage.getCookies', {});

    for (const record of Object.values(records)) {
      if (browserContextIds.includes(record.id)) {
        await browserContextGithub(session, record.id, cookies).catch(() => {});
      }
    }
  } finally {
    session.close();
  }
}

/*
 * The shared browser's Chromium started again when it is not answering and its pod is up (2026-11-20).
 * The image starts Chromium once, from the desktop's autostart, and nothing starts it again: a crash, or its
 * last window closed, and every workspace was without a browser until somebody noticed (it was down from
 * 15:28 until restarted by hand). The sweep that finds it not answering runs that autostart again, as the
 * desktop's user in the desktop's session; the profile, and the GitHub sign-in with it, is on disk. A
 * Chromium that is there and not answering is left alone: starting a second one on its profile breaks it.
 */
const BROWSER_RELAUNCH = [
  'if ps -eo args | grep -q "[c]hromium.*--remote-debugging-port"; then echo running; exit 0; fi',
  'cd /config && s6-setuidgid abc env -i HOME=/config USER=abc LANG=en_US.UTF-8 XDG_RUNTIME_DIR=/config/.XDG WAYLAND_DISPLAY=wayland-0 DISPLAY=:1 PATH="$PATH" CHROME_CLI="$CHROME_CLI" setsid sh -c "nohup bash /config/.config/labwc/autostart > /tmp/chromium-relaunch.log 2>&1 &"',
  'echo started',
].join('\n');

async function browserRelaunch() {
  const pods = await k8s(`/api/v1/namespaces/${ NAMESPACE }/pods?labelSelector=app%3Dgithub-browser`).catch(() => null);
  const pod = (pods?.items || []).find((p) => p.status?.phase === 'Running' && !p.metadata?.deletionTimestamp);

  if (!pod) {
    return 'its pod is not running';
  }

  return (await podExec(NAMESPACE, pod.metadata.name, 'github-browser', ['/bin/sh', '-c', BROWSER_RELAUNCH], 30_000)).trim() || 'no answer';
}

/** The lease holder's sweep: idle workspaces' contexts disposed, lost ones forgotten, old strays in the default context closed. */
async function browserContextsSweep() {
  if (!auto.holder) {
    return;
  }
  const adopted = await people.agent().catch(() => null);
  const records = await browserContextRecords(adopted);
  let session;

  try {
    session = await browserSession();
  } catch (e) {
    if (e.status === 503) {
      console.log(`[dev-api] the shared browser is not answering; starting its Chromium again: ${ await browserRelaunch().catch((x) => `could not: ${ x.message || x }`) }`);

      return;
    }
    throw e;
  }

  try {
    const [{ browserContextIds = [] }, { targetInfos = [] }] = await Promise.all([
      session.send('Target.getBrowserContexts'),
      session.send('Target.getTargets'),
    ]);
    const plan = browserContextsSweepPlan({
      records, contextIds: browserContextIds, targets: targetInfos, firstSeen: browserTabsFirstSeen,
    });

    browserTabsFirstSeen = plan.firstSeen;
    // Every sweep, not only one that closes something: a home window closed by hand leaves the browser
    // one window-close (an agent's own) from quitting.
    await browserKeepWindow(session, plan.closeTabs);
    for (const workspace of plan.dispose) {
      await session.send('Target.disposeBrowserContext', { browserContextId: records[workspace].id }).catch(() => {});
    }
    for (const targetId of plan.closeTabs) {
      await session.send('Target.closeTarget', { targetId }).catch(() => {});
    }
    if (plan.dispose.length || plan.forget.length) {
      const gone = new Set([...plan.dispose, ...plan.forget]);

      await browserContextsWrite(Object.fromEntries(Object.entries(await browserContextRecords(adopted)).filter(([workspace]) => !gone.has(workspace))), adopted);
    }
    if (plan.dispose.length || plan.closeTabs.length) {
      console.log(`[dev-api] browser sweep: closed ${ plan.dispose.length } idle workspace context(s) (${ plan.dispose.join(', ') || 'none' }) and ${ plan.closeTabs.length } stray tab(s)`);
      hubPublish((p) => p === '/browser/contexts');
    }
  } finally {
    session.close();
  }
}

const { fetchGithubAsset, uploadToGithub } = browserUploadFor({
  cdpBase, githubSigninAsk, githubSigninWho, uploadTypes: UPLOAD_TYPES, extOf, failure,
});

function decorate(c) {
  return {
    ...c,
    level:       c.path ? 'line' : 'pr',
    attachments: (c.attachments || []).map((a) => ({
      ...a,
      name:  a.path.split('/').pop(),
      kind:  attachmentKind(a.path),
      found: !!artifactFile(a.path, c.pr),
    })),
  };
}

// ── The GitHub store, followed ──────────────────────────────────────────────────────────────
//
// The store itself - every issue and pull request a workspace is about or a page has asked for,
// kept current by the event feeds, the clock, ETags and revalidation - is external-services-api's
// since step B1 (ext-api/github-service.mjs). dev-api does the two things only it can: it says who
// wants what, since it knows the workspaces and runs the events poll (`githubWanted`), and it tells
// the pages, since they are subscribed to its hub (`followGithub`). Each frame of the service's
// change stream is a publish of the topics the moved item answers on, and a workspace whose item
// moved has its stage derived again now: what ghStoreChanged did while the store was in here.

/** How often the lease holder works out who wants what, and says it when it changed. */
const GITHUB_WANTED_MS = 15_000;
/** Said again this often even when nothing changed: a service that restarted has forgotten it. */
const GITHUB_WANTED_AGAIN_MS = 60_000;

/** What the stream last said of each item - its rev and workspaces - to tell what moved across a gap. */
const githubHeld = new Map();
const githubFollow = {
  gen: '', rev: 0, at: 0, frames: 0, wantedAt: 0, wantedText: '', wantedError: '', wantedItems: 0,
};

/**
 * The topics an item answers on: the list and its own path. Until step 14 a pull request's change was
 * also published to the number-only GET /my-work/pr/{n}, which nothing watched and which, matched on
 * the number alone, would have told a watcher of another repository's pull request of the same
 * number; pages compose that detail from this item's frame and its review document's (pr-frames.mjs).
 */
function githubTopics(line) {
  return (pathname) => pathname === '/github/items' || pathname === `/github/items/${ line.repo }/${ line.number }`;
}

/** The stages of an item's workspaces, derived again now rather than on the status tick's next pass. */
function githubMoved(line) {
  const workspaces = Array.isArray(line.workspaces) ? line.workspaces : [];

  for (const name of workspaces) {
    workspaceMoved(name);
  }
  if (workspaces.length) {
    kickStatusTick();
  }
}

function githubKeep(line) {
  githubHeld.set(line.key, { rev: line.rev, gen: line.gen, workspaces: Array.isArray(line.workspaces) ? line.workspaces : [] });
}

/** One frame of external-services-api's change stream, told to the pages and the status tick. */
function githubFrame(frame) {
  githubFollow.gen = String(frame?.gen || githubFollow.gen);
  githubFollow.rev = Number(frame?.rev) || 0;
  githubFollow.at = Date.now();
  githubFollow.frames++;

  if (frame?.kind === 'full') {
    // A new connection. What moved while there was none is told now, and every GitHub topic is
    // read again, since nothing says which of them the gap touched.
    const listed = new Set();

    for (const line of Array.isArray(frame.items) ? frame.items : []) {
      const before = githubHeld.get(line.key);

      listed.add(line.key);
      if (before && (before.rev !== line.rev || before.gen !== line.gen)) {
        githubMoved(line);
      }
      githubKeep(line);
    }
    for (const key of [...githubHeld.keys()]) {
      if (!listed.has(key)) {
        githubHeld.delete(key);
      }
    }
    hubPublish((pathname) => pathname === '/github/items' || pathname.startsWith('/github/items/'));
    // A service that has just started knows nothing of who wants what: said now, not in a minute.
    githubFollow.wantedText = '';
    kickGithubWanted();

    return;
  }
  if (frame?.kind === 'item' && frame.item?.key) {
    githubKeep(frame.item);
    hubPublish(githubTopics(frame.item));
    if (frame.moved) {
      githubMoved(frame.item);
    }

    return;
  }
  if (frame?.kind === 'list') {
    for (const line of Array.isArray(frame.items) ? frame.items : []) {
      githubKeep(line);
    }
    for (const key of Array.isArray(frame.gone) ? frame.gone : []) {
      githubHeld.delete(key);
    }
    hubPublish((pathname) => pathname === '/github/items');

    return;
  }
  if (frame?.kind === 'concerns') {
    // A review asked of the person, or something assigned to them: the events poll, which finds
    // their work, looks now rather than in up to three minutes.
    auto.pollNext = 0;
  }
}

/**
 * external-services-api's change stream, followed for as long as this process runs, by every
 * process: each serves its own pages. A stream that ends is opened again soon after one that had
 * been up, and after a doubling wait while each attempt fails (extServicesRetry); the hub's floors
 * read the topics through the service meanwhile, so a page is at most a floor behind. `owner`'s
 * store's stream since P2.5, until `signal` stops it (followGithubAll); with none, the service's own.
 */
async function followGithub(owner = '', signal = null) {
  let retryMs = 0;
  let said = '';

  while (!signal?.aborted) {
    const opened = Date.now();
    // The events shadow (step B4c) takes each frame too, after the pages have been told: of the agent pod's person's
    // store alone, which holds the events poll's items.
    const shadowed = !owner || owner === String((await people.agent().catch(() => null))?.owner || '');
    const why = await extServices.follow('/github/stream', shadowed ? (frame) => {
      githubFrame(frame);
      shadowFrame(frame);
    } : githubFrame, { signal, owner });
    const lasted = Date.now() - opened;

    if (signal?.aborted) {
      return;
    }
    // Once external-services-api has announced per-person streams (v8+), an ownerless stream always answers 400; exit
    // quietly so followGithubAll opens per-person streams on its next pass without logging a retry loop.
    if (!owner && extServices.speaks('person')) {
      return;
    }
    retryMs = extServicesRetry(retryMs, lasted);
    // Said once per spell: a service that is down is one line, not one per attempt.
    if (why !== said || lasted >= 60_000) {
      console.log(`[dev-api] external-services-api's change stream${ owner ? ` for ${ owner }` : '' } ended after ${ Math.round(lasted / 1000) }s: ${ why }. Opening it again in ${ Math.round(retryMs / 1000) }s.`);
      said = why;
    }
    await new Promise((resolve) => setTimeout(resolve, retryMs));
  }
}

/** How often the streams are matched to the people (followGithubAll). */
const GITHUB_STREAMS_MS = 15_000;
/** The streams followed now, by owner ('' for a service's own, before P2.5), each with what stops it. */
const githubStreams = new Map();

/**
 * One change stream per person's store (P2.5), matched to the people every GITHUB_STREAMS_MS: one opened for a person
 * who has none, one stopped for an owner who has gone. A service older than 8 keeps one store, followed as before
 * with no person; so is one not heard from yet, whose first answer says which it is.
 */
async function followGithubAll() {
  for (;;) {
    const owners = extServices.speaks('person') ? (await githubStores().catch(() => null))?.owners : [''];

    // Unreadable people or Installations: the streams stay as they are.
    for (const owner of owners ? [...githubStreams.keys()].filter((o) => !owners.includes(o)) : []) {
      githubStreams.get(owner).abort();
      githubStreams.delete(owner);
    }
    for (const owner of (owners || []).filter((o) => !githubStreams.has(o))) {
      const stop = new AbortController();

      githubStreams.set(owner, stop);
      followGithub(owner, stop.signal).catch((e) => console.error('[dev-api] a GitHub change stream stopped:', e.message || e)).finally(() => {
        if (githubStreams.get(owner) === stop) {
          githubStreams.delete(owner);
        }
      });
    }
    await new Promise((resolve) => setTimeout(resolve, GITHUB_STREAMS_MS));
  }
}

/**
 * Whose GitHub stores there are, and whose a workspace's items go to (P2.5): every person's, a workspace's owner's (by
 * their record, under the canonical name), and one nobody owns the agent pod's person's. Before Finish: nobody's.
 */
async function githubStores() {
  if (!await people.adopted()) {
    return { agent: '', owners: [], whose: () => '' };
  }
  const agent = String((await people.agent())?.owner || '');
  const instances = (kubeList('instances') || await k8s(INSTANCES))?.items || [];
  const byWorkspace = new Map();

  for (const i of instances) {
    const label = String(i.metadata?.labels?.['dev.rancher.io/owner'] || '');

    byWorkspace.set(String(i.metadata?.name || ''), label ? String((await people.byOwner(label))?.owner || label) : agent);
  }
  const owners = new Set([...((await people.people()) || []).map((p) => p.owner), ...byWorkspace.values()].filter(Boolean));

  return { agent, owners: [...owners], whose: (workspace) => byWorkspace.get(workspace) || agent };
}

/**
 * The wanted list said to each person's store (P2.5): their own workspaces' items, and the events poll's watch to the
 * agent pod's person's, whose poll it is. Every person is told, an empty list too, so a store lets go of what its person
 * no longer wants. A service older than 8 keeps one store, and has the whole list as the loop's person, as before.
 */
async function githubWantedSay(items, watch) {
  if (!extServices.speaks('person')) {
    return githubCall('/github/wanted', { method: 'PUT', body: { items, watch } });
  }
  const stores = await githubStores();

  await Promise.all(stores.owners.map((owner) => githubCall('/github/wanted', {
    method: 'PUT', owner, body: { items: items.filter((item) => stores.whose(item.workspace) === owner), watch: owner === stores.agent ? watch : [] },
  })));
}

/**
 * Who wants what, said to the store (PUT /github/wanted): every workspace's pull request or issue,
 * and a fix's pull request once its branch has become one, one entry per workspace; and the events
 * poll's part for the person in each item it watches. By the lease holder, which runs the poll and
 * the status tick these come from; when it changed, and at least every minute.
 */
async function githubWanted() {
  if (!auto.holder) {
    return;
  }
  const { list, failed } = await workspacesForStatus();

  // Without the Installations a workspace with no tree yet looks gone, and its items would be let go.
  if (failed) {
    return;
  }
  const items = [];

  for (const w of list) {
    const n = identityOf(w);

    if (n.bug) {
      continue;
    }
    if (n.pr) {
      items.push({
        repo: w.repo, number: n.pr, kind: 'pr', workspace: w.name,
      });
    }
    if (n.issue) {
      items.push({
        repo: w.repo, number: n.issue, kind: 'issue', workspace: w.name,
      });
    }
    const linked = Number(wsStatus.inputs[w.name]?.pr) || 0;

    if (linked && linked !== n.pr) {
      items.push({
        repo: w.repo, number: linked, kind: 'pr', workspace: w.name,
      });
    }
  }
  const watch = Object.values(auto.state?.github?.items || {})
    .filter((s) => s?.repo && Number(s?.number) > 0)
    // The kind since step B4c, when the store holds these too: it saves it a query to find out.
    .map((s) => ({
      repo: s.repo, number: Number(s.number), ...(s.kind ? { kind: s.kind } : {}), roles: s.roles || {},
    }));
  const text = JSON.stringify({ items, watch });

  if (text === githubFollow.wantedText && Date.now() - githubFollow.wantedAt < GITHUB_WANTED_AGAIN_MS) {
    return;
  }
  try {
    // To each person's store, their part (P2.5); to the one store of an older service, all of it.
    await githubWantedSay(items, watch);
    Object.assign(githubFollow, {
      wantedText: text, wantedAt: Date.now(), wantedError: '', wantedItems: items.length,
    });
  } catch (e) {
    githubFollow.wantedError = String(e?.message || e).slice(0, 300);
  }
}

const githubWantedOnce = singleFlight(githubWanted);

function kickGithubWanted() {
  personAgentLoop(githubWantedOnce).catch((e) => console.error('[dev-api] saying who wants what to the GitHub store failed:', e.message || e));
}

/**
 * POST /github/write: a page's change to GitHub, made by external-services-api and put on the store
 * there before any read - see ghWrite in ext-api/github-service.mjs. As the caller.
 */
async function ghWrite(body) {
  const answer = await githubCall('/github/write', { method: 'POST', body, timeoutMs: 125_000, ...(body?.action === 'set-issue-status' ? { what: 'issueStatus' } : {}) });

  myWorkWritten(body, answer);

  return answer;
}

/** GET /system/external-services-api: what dev-api sees of the service, and what the service counts. */
async function externalServicesStatus(url) {
  const minutes = Math.max(1, Math.min(Number(url.searchParams.get('minutes')) || 5, 30));
  const iso = (ms) => (ms ? new Date(ms).toISOString() : '');

  return {
    ...extServices.report(),
    store: {
      gen:         githubFollow.gen,
      rev:         githubFollow.rev,
      frameAt:     iso(githubFollow.at),
      frames:      githubFollow.frames,
      items:       githubHeld.size,
      wantedAt:    iso(githubFollow.wantedAt),
      wantedItems: githubFollow.wantedItems,
      wantedError: githubFollow.wantedError,
    },
    // The service's own /system/calls: where the `github:*` calls are counted since step B1, and
    // the `jira:*` and `confluence:*` since B2.
    calls:       await githubCall(`/system/calls?minutes=${ minutes }`, { service: true }).catch((e) => ({ error: String(e?.message || e) })),
    // Since B3, the workspaces' credential requests it answered and refused: which workspace, as
    // whose, when. Never a token.
    credentials: await extServices.call('/system/credentials', { service: true, what: 'credentials' }).catch((e) => ({ error: String(e?.message || e) })),
  };
}

let statusKick = null;

/** Derive the workspaces' statuses soon - a moment, so a burst of changes is one pass. */
function kickStatusTick() {
  if (statusKick) {
    return;
  }
  statusKick = setTimeout(async() => {
    statusKick = null;
    // A pass already under way took its inputs before this change; run one more after it.
    if (await workspaceStatusTick().catch(() => null) === false) {
      setTimeout(kickStatusTick, 1_000);
    }
  }, 300);
}

async function prDetail(repo, num) {
  // From the store, which external-services-api holds and reads through when it holds nothing.
  const item = await githubCall(`/github/items/${ repo }/${ num }?kind=pr`);

  if (item.kind !== 'pr' || !item.detail) {
    throw failure(404, `${ repo }#${ num } is not a pull request.`);
  }

  return {
    ...item.detail,
    localComments: (await localComments(repo, num)).map(decorate),
    replyDrafts:   await replyDrafts(repo, num),
    run:           await readReview(repo, num, 'run.json'),
    viewer:        await githubViewer(),
  };
}

/*
 * GET /my-work/pr/{n}: the pull request whole, as prDetail has it, with its `rev` - the store's item and the review
 * document's together - and, since 2026-11-20, two ways to ask for less. It was fetched 477 times across 40
 * conversations at about 120 KB a time, most of it the files' patches, by agents that wanted the threads or the
 * head. `?fields=meta,threads` answers those parts alone; `?since=<rev>` answers `{ unchanged: true, rev }`
 * when nothing in either has moved, so a copy kept on the agent's side is refreshed for nothing.
 */
const PR_CONTEXT_FIELDS = ['meta', 'commits', 'files', 'reviewComments', 'discussion', 'reviews', 'threads', 'localComments', 'replyDrafts', 'run', 'viewer'];

async function prContext(repo, num, params) {
  const fields = String(params?.get('fields') || '').split(',').map((f) => f.trim()).filter(Boolean);
  const unknown = fields.filter((f) => !PR_CONTEXT_FIELDS.includes(f));

  if (unknown.length) {
    throw failure(400, `No such field: ${ unknown.join(', ') }. The fields are ${ PR_CONTEXT_FIELDS.join(', ') }.`);
  }
  const item = await githubCall(`/github/items/${ repo }/${ num }?kind=pr`);

  if (item.kind !== 'pr' || !item.detail) {
    throw failure(404, `${ repo }#${ num } is not a pull request.`);
  }
  const rev = `${ item.rev || 0 }.${ reviewDocs.doc(repo, num).rev }`;

  if (params?.get('since') === rev) {
    return { unchanged: true, rev };
  }
  const want = (field) => !fields.length || fields.includes(field);
  const out = { rev };

  for (const [field, value] of Object.entries(item.detail)) {
    if (want(field)) {
      out[field] = value;
    }
  }
  if (want('localComments')) {
    out.localComments = (await localComments(repo, num)).map(decorate);
  }
  if (want('replyDrafts')) {
    out.replyDrafts = await replyDrafts(repo, num);
  }
  if (want('run')) {
    out.run = await readReview(repo, num, 'run.json');
  }
  if (want('viewer')) {
    out.viewer = await githubViewer();
  }

  return out;
}

/**
 * GET /my-work/pr/{owner}/{name}/{n}/review: the review document whole - its findings dressed for a
 * reader, the drafted replies, the run, the submission in flight and the last one made, and its `rev`.
 * What a page composes with the item's frame; a topic, pushed by every write (reviewPublish).
 */
function reviewDocAnswer(repo, num) {
  reviewDocWatch(repo, num);

  return reviewDocs.doc(repo, num, decorate);
}

/**
 * POST /my-work/pr/{owner}/{name}/{n}/review/submit: the approved findings posted as one review and
 * stamped, exactly once (review-submit.mjs). GitHub through external-services-api as the caller; the
 * review itself through /github/write, so the store has it at once; the evidence uploaded here.
 */
const reviewSubmit = reviewSubmitFor({
  docs:     reviewDocs,
  hash:     (text) => crypto.createHash('sha256').update(text).digest('hex'),
  files:    (repo, num) => ghRest('GET', `/repos/${ repo }/pulls/${ num }/files?per_page=100`),
  reviews:  (repo, num, page) => ghRest('GET', `/repos/${ repo }/pulls/${ num }/reviews?per_page=100&page=${ page }`),
  post:     async(repo, num, body) => (await ghWrite({
    method: 'POST', path: `/repos/${ repo }/pulls/${ num }/reviews`, body, item: { repo, number: Number(num) },
  }))?.answer,
  evidence: (a, num) => ({ name: String(a.path).split('/').pop(), kind: attachmentKind(a.path), file: artifactFile(a.path, num) }),
  readText: (file, max) => {
    const size = fs.statSync(file).size;
    const fd = fs.openSync(file, 'r');

    try {
      const take = Math.min(size, max);
      const buf = Buffer.alloc(take);

      fs.readSync(fd, buf, 0, take, size - take);

      return buf.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  },
  upload:   async(file, repo, num) => (await uploadToGithub(file, `https://github.com/${ repo }/pull/${ num }`)).href,
});

const RUN_STATES = ['starting', 'waiting-for-sidecars', 'running', 'idle', 'complete', 'failed', 'cancelled'];

// -- Dependabot ------------------------------------------------------------------------------
//
// A repository's open alerts grouped with the pull requests that fix them, and what a review of
// one of those needs: GitHub and nothing else, answered whole by external-services-api since B1.

async function fetchDependabot(repo) {
  try {
    return await githubCall(`/github/dependabot/${ repo }`);
  } catch (e) {
    // When GitHub is not connected yet (no token for this person), return an empty unconnected payload instead of 503.
    if (e?.status === 503 && !e?.unavailable && /No GitHub token/i.test(String(e?.message || ''))) {
      return {
        groups:    [],
        prs:       [],
        url:       `https://github.com/${ repo }/security/dependabot`,
        repo,
        connected: false,
      };
    }
    throw e;
  }
}

async function dependabotReviewContext(repo, num) {
  return githubCall(`/github/dependabot/${ repo }/${ num }/review-context`);
}

// -- Workspaces, for callers with no browser -------------------------------------------------

async function apps() {
  const list = await k8s(APPS);

  return (list.items || []).map((app) => ({
    id: app.metadata.name, label: app.metadata.name, description: app.spec?.description || '', values: app.spec?.values || {},
  }));
}

// -- Tools: leased, rendered here, swept here ------------------------------------------------
//
// A leased (`lte-`) workspace runs nothing. Everything that costs something while it is up is a
// tool with a pod of its own: a dev server, a storybook, a Rancher to test against. A tool is
// started when it is wanted, carries a lease, and goes when the lease runs out, when whoever
// asked for it releases it, or when the workspace it belongs to is deleted.
//
// Rendering happens *here* rather than in the browser, and that is the reason this code is in
// dev-api at all. Apps Plus renders an Installation from a model that only exists in a loaded
// dashboard; agents start tools while nobody has a dashboard open, so an AppInstance would be a
// record with nothing behind it until somebody happened to look. The App is still the
// definition - these read it out of Apps Plus and substitute its values - but the objects are
// applied by the one process that is always running, which is also the one that can sweep them.

const LABEL_TOOL = 'dev.rancher.io/tool';
const LABEL_TOOL_OF = 'dev.rancher.io/tool-of';
const LEASE_ANNOTATION = 'dev.rancher.io/lease-expires';
const LEASE_MINUTES_ANNOTATION = 'dev.rancher.io/lease-minutes';
const DEFAULT_LEASE_MINUTES = 90;
// Nothing gets a lease longer than a working day in one go. A tool that is genuinely needed for
// longer is renewed, which costs one command and means somebody said so twice.
const MAX_LEASE_MINUTES = 8 * 60;

/**
 * The Apps the pod-backed tools are rendered from. `browser` has no pod; see below. `extension-live` is the
 * live build of this extension (live dev, Phase 1): one for the cluster, started by the owner only (startTool).
 */
const TOOL_APPS = {
  'dev-server': 'lte-dev-server', storybook: 'lte-storybook', rancher: 'lte-rancher', firefox: 'lte-firefox', e2e: 'lte-e2e', [LIVE_SLOT_KIND]: 'lte-extension-live',
};
const TOOL_KINDS = [...Object.keys(TOOL_APPS), 'browser', 'rancher-master'];
/** Where each tool answers, which is also what its Service publishes. */
const TOOL_PORTS = {
  'dev-server': 8005, storybook: 6006, rancher: 443, firefox: 3000, [LIVE_SLOT_KIND]: 80,
};
const TOOL_SCHEMES = {
  'dev-server': 'https', storybook: 'http', rancher: 'https', firefox: 'http', [LIVE_SLOT_KIND]: 'http',
};
/**
 * Where a tool is driven, when that is somewhere other than where it is read.
 *
 * Firefox is the only one so far: port 3000 is the desktop a person watches and 9223 is
 * WebDriver BiDi, which is what an agent talks to. The browser tool's equivalent is CDP, and it
 * is not here because the shared Chromium is not a pod with a Service of its own.
 */
const TOOL_DRIVE_PORTS = { firefox: 9223 };
/**
 * The tools that serve nothing and are run in instead, by the container a command is run in: the e2e runner,
 * whose state says how to exec into it (e2e-shell does) rather than an address no Service answers.
 */
const TOOL_EXEC_CONTAINERS = { e2e: 'e2e' };
/**
 * The browser tool is the shared Chromium, and it is not leased.
 *
 * It was a CDP *browser context* per workspace - its own cookies, its own window - which is a
 * real thing in Chromium and a thing no client here can use: Playwright's `connectOverCDP`
 * surfaces only the default context, and a page opened in any other one turns up inside that
 * same default context's `pages()`. So the isolation was invisible to the tooling that was
 * supposed to benefit from it, while the contexts accumulated and their pages appeared in every
 * other workspace's list. One shared browser, one shared set of logins - which is what the
 * GitHub and Rancher sessions want anyway - and no lease, because a browser nobody is driving
 * costs nothing to leave running.
 */

function toolNs(workspace, kind) {
  return `dev-${ workspace }-${ kind }`;
}

/** Every Kubernetes kind a tool template may hold, and where it lives. */
const RESOURCES = {
  Namespace:  '/api/v1/namespaces',
  ConfigMap:  '/api/v1/namespaces/{ns}/configmaps',
  Secret:     '/api/v1/namespaces/{ns}/secrets',
  Service:    '/api/v1/namespaces/{ns}/services',
  Deployment: '/apis/apps/v1/namespaces/{ns}/deployments',
};

/**
 * Apps Plus's substitution, over an object rather than over text.
 *
 * The rule it follows is Apps Plus's own: `${name}` is replaced for the exact names the App
 * declares plus the built-ins, and anything else is left as written (which is what the Apps
 * Plus UI warns about, and it is right to). One addition: a string that is *nothing but* a
 * placeholder takes the value's own type, so a port declared as a number stays a number - the
 * apiserver refuses a Service port that arrives as "8005".
 */
function substitute(node, values) {
  if (typeof node === 'string') {
    const whole = /^\$\{([A-Za-z0-9_]+)\}$/.exec(node);

    if (whole && whole[1] in values) {
      return values[whole[1]];
    }

    return node.replace(/\$\{([A-Za-z0-9_]+)\}/g, (all, key) => (key in values ? String(values[key]) : all));
  }
  if (Array.isArray(node)) {
    return node.map((item) => substitute(item, values));
  }
  if (node && typeof node === 'object') {
    const out = {};

    for (const [key, value] of Object.entries(node)) {
      out[String(substitute(key, values))] = substitute(value, values);
    }

    return out;
  }

  return node;
}

/**
 * A tool's Service as ClusterIP whatever its template says (multi-user P1.10, S12): a NodePort put the tool on every
 * node's address, where no NetworkPolicy of its namespace is in the way. The type is said rather than left out and
 * the ports carry no `nodePort`, so the merge patch over a Service that was NodePort replaces its ports and changes
 * its type in one write. The person reaches it through Rancher's service proxy, as before.
 */
function toolClusterIp(object) {
  if (object?.kind !== 'Service') {
    return object;
  }
  const spec = object.spec || {};

  return {
    ...object,
    spec: {
      ...spec, type: 'ClusterIP', ports: (spec.ports || []).map(({ nodePort, ...port }) => port),
    },
  };
}

/** Create it, or bring what is there up to what was asked for. */
async function applyObject(object) {
  const base = RESOURCES[object.kind];

  if (!base) {
    throw failure(500, `A tool template holds a ${ object.kind }, which this renderer does not apply.`);
  }
  const namespace = object.metadata?.namespace || '';
  const path = base.replace('{ns}', namespace);
  const made = await create(path, object);

  if (made) {
    return made;
  }

  // 409: it is already there. A merge patch rather than a replace, so a field somebody else
  // owns on it (a Service's clusterIP, say) is not taken away.
  return k8s(`${ path }/${ object.metadata.name }`, { method: 'PATCH', body: JSON.stringify(object) });
}

/** When a lease of this many minutes runs out. */
function leaseUntil(minutes) {
  const span = Math.min(Math.max(Number(minutes) || DEFAULT_LEASE_MINUTES, 5), MAX_LEASE_MINUTES);

  return { minutes: span, expires: new Date(Date.now() + span * 60_000).toISOString() };
}

/**
 * The shared browser, as a tool: where it is, in a form that can be connected to.
 *
 * `cdpBase()` resolves the service name to its address, and that is the whole value of this
 * answer. Chromium refuses a CDP request whose Host header is neither localhost nor an IP - its
 * guard against DNS rebinding - so the service name every other part of this product passes
 * around is the one string a client cannot use. An agent handed it got a 500 from every call.
 */
async function browserTool(workspace) {
  const url = await cdpBase().catch(() => GITHUB_BROWSER_CDP);

  return {
    kind:    'browser',
    workspace,
    running: true,
    ready:   true,
    shared:  true,
    url,
    cdp:     url,
    detail:  'the shared browser, always available',
  };
}

// -- rancher-master --------------------------------------------------------------------------
//
// rancher/dashboard's master in front of a sidebar Rancher, one for every workspace. The pod is
// the `rancher-master` App on that Rancher's cluster, which this API cannot reach (it has no way
// into a downstream cluster); the browser installs it and writes down here where it put it. What
// it is serving comes from the pod itself, at `/.rancher-master.json` on its public address -
// which is also how an agent's `tools url rancher-master` gets an answer without a browser open.

const RANCHER_MASTER_DOC = 'dev-rancher-master';
/** Commit lines by sha. A commit never changes, so nothing here expires. */
const masterCommits = new Map();

async function masterCommit(sha) {
  if (!masterCommits.has(sha)) {
    const c = await ghRest('GET', `/repos/rancher/dashboard/commits/${ encodeURIComponent(sha) }`).catch(() => null);

    if (!c) {
      return {};
    }
    masterCommits.set(sha, { message: String(c.commit?.message || '').split('\n')[0].slice(0, 200), date: c.commit?.committer?.date || '' });
  }

  return masterCommits.get(sha);
}

/** Its status page: https once the certificate is there, plain http until then. */
async function masterStatus(host) {
  for (const scheme of ['https', 'http']) {
    const answer = await fetch(`${ scheme }://${ host }/.rancher-master.json`, { signal: AbortSignal.timeout(6000) }).catch(() => null);

    if (answer?.ok) {
      return answer.json();
    }
  }

  return null;
}

/**
 * Where rancher-master is and what it is serving, held for RANCHER_MASTER_HOLD_MS: every
 * workspace's /tools answer includes it, and each read was a ConfigMap GET and a fetch to its host.
 * Forgotten when the Tools page moves it (PUT and DELETE /rancher-master); GET /rancher-master
 * reads it fresh.
 */
const rancherMasterHeld = heldFor(RANCHER_MASTER_HOLD_MS, () => rancherMasterNow());

function rancherMaster() {
  return rancherMasterHeld.get();
}

async function rancherMasterNow() {
  const where = await readDoc(RANCHER_MASTER_DOC, 'state');

  if (!where?.host) {
    return { installed: false, url: '', host: '', cluster: '', rancher: '', rancherUrl: '', status: null, detail: 'Not installed. Put it in front of a Rancher from the Tools page.' };
  }
  const status = await masterStatus(where.host).catch(() => null);

  if (status) {
    // The first line of each kept commit, for choosing one to go back to by what it was.
    status.builds = await Promise.all((status.builds || []).map(async(b) => ({ ...b, ...(await masterCommit(b.sha)) })));
  }

  return {
    installed: true,
    ...where,
    status,
    // A kept build for one browser (2026-11-20): opening this with a commit from status.builds sets a cookie that
    // serves that build to that browser context alone, beside a PR's; with no commit it goes back to the one served.
    pick:      where.host ? `https://${ where.host }/.pick?sha=` : '',
    detail:    status ? '' : `Not answering at ${ where.host } yet: the pod is starting, or fetching its first build.`,
  };
}

/** As a tool: shared, never leased, and "started" by being there. */
async function rancherMasterTool(workspace) {
  const m = await rancherMaster();

  if (!m.installed) {
    return { kind: 'rancher-master', workspace, running: false, shared: true, detail: m.detail };
  }
  const s = m.status;
  const held = s ? (s.pin ? `held on ${ s.pin }` : (s.paused ? 'updates paused' : 'following master')) : '';

  return {
    kind:    'rancher-master',
    workspace,
    running: true,
    ready:   !!s?.current,
    shared:  true,
    url:     m.url,
    build:   s?.current || '',
    head:    s?.head || '',
    paused:  !!s?.paused,
    pin:     s?.pin || '',
    rancher: m.rancherUrl,
    detail:  s ? `serving master at ${ s.current || 'nothing yet' }${ s.head && !s.head.startsWith(s.current || '-') ? ` (master is at ${ s.head.slice(0, 7) })` : '' }, ${ held }` : m.detail,
  };
}

/**
 * What a pod-backed tool is doing, and where it answers.
 *
 * Its namespace from the informer's copy of the tool namespaces, so a workspace's `/tools` read costs
 * nothing for the tools it is not running, which is most of them: that was a namespace GET per kind
 * per read. `fresh` - a start or a renew, answering about a namespace it has just written - asks the
 * apiserver, since the watch may not have brought it yet; the informer's event then publishes /tools.
 */
async function podTool(workspace, kind, fresh = false) {
  const namespace = toolNs(workspace, kind);
  const held = fresh ? undefined : kube.get('toolNamespaces', namespace);
  const ns = held !== undefined ? held : await k8s(`/api/v1/namespaces/${ namespace }`).catch((e) => {
    if (e.status === 404) {
      return null;
    }
    throw e;
  });

  if (!ns) {
    return { kind, workspace, running: false };
  }

  // The Service is not read: since P1.10 it is ClusterIP, and its address is the predictable `url` below.
  const [deployment, pods, admin] = await Promise.all([
    k8s(`/apis/apps/v1/namespaces/${ namespace }/deployments/${ namespace }`).catch(() => null),
    k8s(`/api/v1/namespaces/${ namespace }/pods`).catch(() => ({ items: [] })),
    // A Rancher tool's login: the password made for it as it started (tool-password.mjs), read from its own Secret.
    kind === 'rancher' ? k8s(`/api/v1/namespaces/${ namespace }/secrets/${ TOOL_PASSWORD_SECRET }`).catch(() => null) : null,
  ]);

  const pod = (pods.items || [])[0] || null;
  const isUserTool = userToolIsKind(kind) || ns.metadata?.labels?.[USER_TOOL_LABEL] === 'true';
  const port = TOOL_PORTS[kind] || Number(ns.metadata?.annotations?.[USER_TOOL_PORT_ANNOTATION] || 0);
  const scheme = TOOL_SCHEMES[kind] || ns.metadata?.annotations?.[USER_TOOL_SCHEME_ANNOTATION] || 'http';
  const ready = (deployment?.status?.readyReplicas || 0) > 0;

  if (TOOL_EXEC_CONTAINERS[kind]) {
    return {
      kind,
      workspace,
      running:  true,
      ready,
      expires:  ns.metadata?.annotations?.[LEASE_ANNOTATION] || '',
      minutes:  Number(ns.metadata?.annotations?.[LEASE_MINUTES_ANNOTATION] || 0),
      since:    ns.metadata?.creationTimestamp || '',
      removing: !!ns.metadata?.deletionTimestamp,
      namespace,
      url:      '',
      exec:     { namespace, deployment: namespace, container: TOOL_EXEC_CONTAINERS[kind] },
      detail:   podTrouble(pod, deployment, ready),
    };
  }

  return {
    kind,
    workspace,
    running:  true,
    ready,
    expires:  ns.metadata?.annotations?.[LEASE_ANNOTATION] || '',
    minutes:  Number(ns.metadata?.annotations?.[LEASE_MINUTES_ANNOTATION] || 0),
    since:    ns.metadata?.creationTimestamp || '',
    removing: !!ns.metadata?.deletionTimestamp,
    namespace,
    port,
    scheme,
    // How something inside the cluster reaches it - an agent's curl, the shared browser. The
    // Service and the namespace have the same name, which is what makes this predictable.
    url:      `${ scheme }://${ namespace }.${ namespace }.svc:${ port }`,
    /*
     * And where it is DRIVEN, when that is not where it is read.
     *
     * Firefox is the one so far: `url` above is the desktop a person watches, and this is the
     * WebDriver BiDi socket an agent talks to. Without it the tool would tell an agent only
     * about the half it cannot automate - and since Firefox has no CDP and no /json endpoints,
     * there would be nothing to discover the other half from.
     */
    ...(TOOL_DRIVE_PORTS[kind] ? {
      bidi:     `ws://${ namespace }.${ namespace }.svc:${ TOOL_DRIVE_PORTS[kind] }/session`,
      bidiPort: TOOL_DRIVE_PORTS[kind],
    } : {}),
    // And how a person reaches it: this Rancher's service proxy, which is the only way in to
    // the host cluster from outside. The page puts the Rancher's own address in front.
    proxy:    `/k8s/clusters/local/api/v1/namespaces/${ namespace }/services/${ scheme }:${ namespace }:${ port }/proxy/`,
    ...(kind === 'rancher' ? { login: { username: 'admin', password: toolPasswordOf(admin), secret: `${ namespace }/${ TOOL_PASSWORD_SECRET }` } } : {}),
    ...(isUserTool ? {
      userTool: true,
      label:    ns.metadata?.annotations?.[USER_TOOL_LABEL_ANNOTATION] || kind,
      owner:    ns.metadata?.labels?.[USER_TOOL_OWNER_LABEL] || '',
      ownerUid: ns.metadata?.labels?.[USER_TOOL_OWNER_UID_LABEL] || '',
    } : {}),
    detail:   podTrouble(pod, deployment, ready),
  };
}

/** Why a tool is not answering yet, in a few words, or ''. */
function podTrouble(pod, deployment, ready) {
  if (ready) {
    return '';
  }
  if (!pod) {
    return deployment ? 'no pod yet' : 'starting';
  }
  for (const status of pod.status?.containerStatuses || []) {
    const waiting = status.state?.waiting;

    if (waiting?.reason && FAILED_REASONS.includes(waiting.reason)) {
      return `${ waiting.reason }: ${ waiting.message || 'the container will not start' }`;
    }
    if (waiting?.reason) {
      return waiting.reason;
    }
  }

  return pod.status?.phase === 'Running' ? 'starting up' : (pod.status?.phase || 'starting');
}

/**
 * The tail of a tool's log.
 *
 * Read here rather than by the workspace's own `kubectl`: a tool has a namespace of its own, and
 * the workspace's ServiceAccount is bound to `edit` in *its* namespace and nowhere else. Giving
 * it rights in every tool namespace would mean this API granting privileges it would then have
 * to hold, for a read it can simply do itself.
 */
async function toolLogs(workspace, kind, tail = 60, req = null) {
  if (userToolIsKind(kind) && req) {
    await userToolRequireOwner(workspace, req);
  }
  if (kind === 'rancher-master') {
    return { kind, workspace, log: 'rancher-master runs on a sidebar Rancher\'s cluster, which this API cannot read logs from. Its state is at <its url>/../.rancher-master.json.' };
  }
  if (kind === 'browser') {
    return { kind, workspace, log: 'The browser tool is a context on the shared browser; it has no pod and no log of its own.' };
  }
  const namespace = toolNs(workspace, kind);
  const pods = await k8s(`/api/v1/namespaces/${ namespace }/pods`).catch(() => ({ items: [] }));
  const pod = (pods.items || [])[0];

  if (!pod) {
    return { kind, workspace, log: `The ${ kind } tool is not attached to ${ workspace }.` };
  }

  const lines = Math.min(Math.max(Number(tail) || 60, 1), 2000);
  // The live build's pod has two containers, and a pod log of more than one must name which: the build's is the one worth reading.
  const container = kind === LIVE_SLOT_KIND ? '&container=build' : '';
  const log = await k8sText(`/api/v1/namespaces/${ namespace }/pods/${ pod.metadata.name }/log?tailLines=${ lines }${ container }`).catch((e) => `could not read the log: ${ e.message }`);

  return { kind, workspace, pod: pod.metadata.name, log };
}

async function toolState(workspace, kind, req = null) {
  if (kind === 'rancher-master') {
    return rancherMasterTool(workspace);
  }
  if (userToolIsKind(kind)) {
    const state = await podTool(workspace, kind);

    if (req) {
      const caller = await routeGuard.caller(req).catch(() => null);
      const inst = await installationNamed(workspace).catch(() => null);
      const role = caller && inst ? projectMembersCallerRole({ caller, workspace: inst, memberships: projectMembersState.current }) : 'owner';

      if (role !== 'owner' && !(caller?.class === 'workspace' && caller?.workspace === workspace)) {
        const ownerName = await userToolOwnerDisplayName(state.ownerUid || '', state.owner || String(inst?.metadata?.labels?.['dev.rancher.io/owner'] || ''));

        return state.running ? {
          kind,
          workspace,
          running:        true,
          ready:          state.ready,
          label:          state.label || kind,
          ownerName,
          proxy:          state.proxy,
          userTool:       true,
          memberOpenOnly: true,
        } : {
          kind,
          workspace,
          running:        false,
          userTool:       true,
          memberOpenOnly: true,
        };
      }
    }

    return state;
  }

  return kind === 'browser' ? browserTool(workspace) : podTool(workspace, kind);
}

async function userToolOwnerDisplayName(ownerUid, fallbackOwner = '') {
  const name = ownerUid ? await meNameOf(ownerUid).catch(() => '') : '';

  return String(name || fallbackOwner || ownerUid || '').trim();
}

/** Enforce workspace-owner-only access for user-tool mutations & logs (`D11`, `T-9`). */
async function userToolRequireOwner(workspace, req) {
  const inst = await installationNamed(workspace).catch(() => null) || await k8s(`${ INSTANCES }/${ workspace }`).catch(() => null);

  if (!inst) {
    throw failure(404, `There is no workspace called ${ workspace } to attach a tool to.`);
  }
  const [caller, person] = await Promise.all([
    routeGuard.caller(req).catch(() => null),
    personOf(req).catch(() => null),
  ]);
  const wsOwner = String(inst.metadata?.labels?.['dev.rancher.io/owner'] || '');
  const callerOwner = String(person?.owner || '');
  const isWorkspaceAgent = caller?.class === 'workspace' && caller?.workspace === workspace;
  const role = caller ? projectMembersCallerRole({ caller, workspace: inst, memberships: projectMembersState.current }) : '';

  if (!isWorkspaceAgent && role !== 'owner' && (!wsOwner || wsOwner !== callerOwner)) {
    throw failure(403, 'Only the workspace owner can manage their own user tools.');
  }
  let userId = String(person?.userId || personIdOf(callerOwner) || '');

  if (!userId && wsOwner) {
    const rec = await people.byOwner(wsOwner).catch(() => null);

    userId = String(rec?.userId || personIdOf(wsOwner) || '');
  }

  return {
    inst,
    caller: {
      admin:  caller?.admin === true,
      userId,
      owner:  callerOwner || wsOwner || userId,
      name:   String(person?.displayName || person?.name || callerOwner || userId),
    },
  };
}

async function userToolRunningListForUser(userId) {
  const uid = String(userId || '').trim();

  if (!uid) {
    return [];
  }
  const namespaces = kubeList('toolNamespaces') || await k8s(`/api/v1/namespaces?labelSelector=${ encodeURIComponent(LABEL_TOOL) }`).catch(() => ({ items: [] }));
  const out = [];

  for (const ns of namespaces?.items || []) {
    if (ns?.metadata?.deletionTimestamp) {
      continue;
    }
    const labels = ns?.metadata?.labels || {};
    const kind = String(labels[LABEL_TOOL] || '');
    const ws = String(labels[LABEL_TOOL_OF] || '');

    if ((labels[USER_TOOL_LABEL] === 'true' || userToolIsKind(kind)) && labels[USER_TOOL_OWNER_UID_LABEL] === uid && ws) {
      out.push({ toolKind: kind, workspace: ws, namespace: ns.metadata.name });
    }
  }

  return out;
}

async function userToolsForWorkspace(workspace, inst, role, caller) {
  const wsOwner = String(inst?.metadata?.labels?.['dev.rancher.io/owner'] || '');
  const isWorkspaceAgent = caller?.class === 'workspace' && caller?.workspace === workspace;
  const isOwner = role === 'owner' || isWorkspaceAgent;
  const namespaces = kubeList('toolNamespaces') || await k8s(`/api/v1/namespaces?labelSelector=${ encodeURIComponent(LABEL_TOOL) }`).catch(() => ({ items: [] }));
  const runningNs = (namespaces?.items || []).filter((ns) => !ns?.metadata?.deletionTimestamp && ns?.metadata?.labels?.[LABEL_TOOL_OF] === workspace && (ns?.metadata?.labels?.[USER_TOOL_LABEL] === 'true' || userToolIsKind(ns?.metadata?.labels?.[LABEL_TOOL])));

  if (!isOwner) {
    const out = [];

    for (const ns of runningNs) {
      const kind = String(ns.metadata?.labels?.[LABEL_TOOL] || '');
      const state = await podTool(workspace, kind).catch(() => null);

      if (!state?.running) {
        continue;
      }
      const ownerName = await userToolOwnerDisplayName(state.ownerUid || '', state.owner || wsOwner);

      out.push({
        kind,
        workspace,
        running:        true,
        ready:          state.ready,
        label:          state.label || kind,
        ownerName,
        proxy:          state.proxy,
        userTool:       true,
        memberOpenOnly: true,
        ...(caller?.admin === true ? { adminCanStop: true } : {}),
      });
    }

    return out;
  }

  const ownerRec = wsOwner ? await people.byOwner(wsOwner).catch(() => null) : null;
  const ownerUid = String(ownerRec?.userId || personIdOf(wsOwner) || '');
  const defs = ownerUid ? await hooksStore.listToolHooks(ownerUid).catch(() => []) : [];
  const seen = new Set();
  const out = [];

  for (const def of defs) {
    const kind = String(def.meta?.toolKind || `u-${ def.id }`);

    seen.add(kind);
    const state = await podTool(workspace, kind).catch(() => ({ kind, workspace, running: false }));

    out.push({
      ...state,
      kind,
      workspace,
      userTool:      true,
      hookId:        def.id,
      label:         String(def.meta?.title || state.label || kind),
      what:          String(def.meta?.what || ''),
      image:         String(def.meta?.image || ''),
      port:          state.port || Number(def.meta?.port || 0),
      scheme:        state.scheme || String(def.meta?.scheme || 'http'),
      enabled:       def.meta?.enabled !== false && !def.meta?.adminDisabled,
      adminDisabled: Boolean(def.meta?.adminDisabled),
    });
  }
  for (const ns of runningNs) {
    const kind = String(ns.metadata?.labels?.[LABEL_TOOL] || '');

    if (!kind || seen.has(kind)) {
      continue;
    }
    const state = await podTool(workspace, kind).catch(() => null);

    if (state?.running) {
      out.push({ ...state, userTool: true });
    }
  }

  return out;
}

async function startUserTool(workspace, kind, body = {}, req = null) {
  const { inst, caller } = await userToolRequireOwner(workspace, req);
  const settings = await devSettingsRefresh();
  const access = userToolAllowedForCaller(caller, settings);

  if (!access.allowed) {
    throw failure(403, access.reason);
  }
  const defs = await hooksStore.listToolHooks(caller.userId);
  const hook = defs.find((d) => String(d.meta?.toolKind || `u-${ d.id }`) === kind);

  if (!hook) {
    throw failure(404, `No tool hook defining ${ kind } was found.`);
  }
  if (hook.meta?.adminDisabled || hook.meta?.enabled === false) {
    throw failure(403, `Tool hook "${ hook.meta?.title || kind }" is turned off.`);
  }
  const checked = hooksValidateToolYaml(hook.source, {
    allowedImages: settings.hooksToolsImages,
    limits:        settings.hooksToolsLimits,
  });

  if (!checked.ok) {
    throw Object.assign(failure(422, checked.errors[0]), { errors: checked.errors, fields: checked.fields });
  }
  if (!inst.metadata?.uid) {
    throw failure(409, `The workspace ${ workspace } has no uid yet, so a tool made now could not be owned by it. Try again in a moment.`);
  }

  return inToolTurn('user-tools', async() => {
    const namespaces = kubeList('toolNamespaces') || await k8s(`/api/v1/namespaces?labelSelector=${ encodeURIComponent(LABEL_TOOL) }`).catch(() => ({ items: [] }));
    const limitCheck = userToolLimitCheck(caller.userId, workspace, kind, namespaces?.items || [], settings.hooksToolsLimits?.maxRunning);

    if (limitCheck.refused) {
      throw Object.assign(failure(409, limitCheck.message), { reason: 'per-person' });
    }
    const ownerRec = await people.byOwner(caller.owner).catch(() => null);
    let projectId = String(inst?.spec?.values?.projectId || ownerRec?.projectId || '');

    if (!projectId) {
      const wsNs = await k8s(`/api/v1/namespaces/dev-${ workspace }`).catch(() => null);

      projectId = String(wsNs?.metadata?.annotations?.['field.cattle.io/projectId'] || '');
    }
    const maxLeaseMin = Math.max(5, Math.round((settings.hooksToolsLimits?.maxLeaseHours || 8) * 60));
    const requestedMin = Number(body?.minutes) || checked.spec.lease || 90;
    const lease = leaseUntil(Math.min(Math.max(requestedMin, 5), maxLeaseMin));

    await userToolApply({
      k8s,
      caller,
      workspace,
      kind,
      spec:           checked.spec,
      owner:          caller.owner,
      ownerUid:       caller.userId,
      projectId,
      lease,
      appInstanceUid: inst.metadata.uid,
    });
    toolsMoved(workspace);
    console.log(`[dev-api] started user tool ${ kind } for ${ workspace } (owner=${ caller.owner } uid=${ caller.userId }), leased for ${ lease.minutes } minutes`);

    return {
      ...(await podTool(workspace, kind, true)),
      ...lease,
      userTool: true,
      label:    checked.spec.label,
    };
  });
}

async function adminStopUserTool(workspace, kind, req, body = {}) {
  if (!userToolIsKind(kind)) {
    throw failure(400, `Admin stop with reason is for user tools (u-<name>); got "${ kind }".`);
  }
  const adminCaller = await hooksAdminCallerOf(req);
  const reason = routeGuardAdminReason(req, body);

  if (!reason) {
    throw failure(400, 'A reason is required to stop a person\'s running tool.');
  }
  const nsName = toolNs(workspace, kind);
  const ns = await k8s(`/api/v1/namespaces/${ nsName }`).catch((e) => (e?.status === 404 ? null : Promise.reject(e)));
  let ownerUid = String(ns?.metadata?.labels?.[USER_TOOL_OWNER_UID_LABEL] || '');
  const toolLabel = String(ns?.metadata?.annotations?.[USER_TOOL_LABEL_ANNOTATION] || kind);

  if (!ownerUid) {
    const inst = await installationNamed(workspace).catch(() => null);
    const wsOwner = String(inst?.metadata?.labels?.['dev.rancher.io/owner'] || '');
    const rec = wsOwner ? await people.byOwner(wsOwner).catch(() => null) : null;

    ownerUid = String(rec?.userId || personIdOf(wsOwner) || '');
  }
  await stopTool(workspace, kind);
  let notice = null;

  if (ownerUid) {
    const recorded = await hooksStore.recordToolStopped(adminCaller, ownerUid, {
      toolKind: kind,
      toolLabel,
      workspace,
      reason,
      audit:    (entry) => console.log(`[dev-api] admin-audit ${ JSON.stringify(routeGuardAdminAudit(entry)) }`),
    });

    notice = recorded.notice;
    hooksPublishChange();
  }

  return {
    ok:        true,
    workspace,
    kind,
    running:   false,
    reason,
    notice,
  };
}

/**
 * Starts of a kind with a ceiling run one after another, so two asks that arrive together cannot
 * both count two holders and both take the third place. dev-api is one process, so a chain of
 * promises per kind is the whole of the lock.
 */
const toolStartTurns = new Map();

function inToolTurn(kind, fn) {
  const run = (toolStartTurns.get(kind) || Promise.resolve()).then(fn, fn);

  toolStartTurns.set(kind, run.catch(() => null));

  return run;
}

/** Who holds a kind now: its namespaces that exist and are not already on their way out, with workspace owner. */
async function toolHolders(kind) {
  const [list, instances] = await Promise.all([
    k8s(`/api/v1/namespaces?labelSelector=${ encodeURIComponent(`${ LABEL_TOOL }=${ kind }`) }`),
    Promise.resolve(kubeList('instances')).then((l) => l || k8s(INSTANCES).catch(() => ({ items: [] }))),
  ]);
  const ownerByWs = new Map((instances?.items || []).map((i) => [String(i.metadata?.name || ''), String(i.metadata?.labels?.['dev.rancher.io/owner'] || '')]));

  return (list.items || [])
    .filter((ns) => !ns.metadata?.deletionTimestamp)
    .map((ns) => {
      const workspace = ns.metadata?.labels?.[LABEL_TOOL_OF] || '';

      return { workspace, owner: ownerByWs.get(workspace) || '', expires: ns.metadata?.annotations?.[LEASE_ANNOTATION] || '' };
    });
}

async function toolsOf(workspace) {
  const tools = await Promise.all(TOOL_KINDS.map((kind) => toolState(workspace, kind).catch((e) => ({ kind, workspace, error: e.message }))));

  // The live slot is one for the cluster and the owner's to start, so a workspace lists it only while it holds
  // it: `tools` in every other workspace would otherwise offer an agent a tool it can never start.
  return tools.filter((tool) => tool.kind !== LIVE_SLOT_KIND || tool.running);
}

/** A workspace's tools moved (every workspace's, with none named): its watched /tools path reads now, and /live. */
function toolsMoved(workspace = '') {
  hubPublish((p) => (workspace ? p === `/tools/${ workspace }` : p.startsWith('/tools/')));
  liveSlotMoved();
}

/**
 * Start a tool, or renew the one that is already there.
 *
 * Idempotent on purpose: an agent that asks twice, or a page whose button was pressed twice,
 * should get the tool and a fresh lease rather than an error about a namespace that exists.
 */
async function startTool(workspace, kind, body = {}, req = null) {
  if (userToolIsKind(kind)) {
    return startUserTool(workspace, kind, body, req);
  }
  if (!TOOL_KINDS.includes(kind)) {
    throw failure(400, `There is no ${ kind } tool. There is ${ TOOL_KINDS.join(', ') }.`);
  }

  const instance = await k8s(`${ INSTANCES }/${ workspace }`).catch(() => null);

  if (!instance) {
    throw failure(404, `There is no workspace called ${ workspace } to attach a tool to.`);
  }
  if (kind === 'browser') {
    // Nothing to create: the shared browser is already there, and saying where it is is the
    // whole of "starting" it.
    return browserTool(workspace);
  }
  if (kind === 'rancher-master') {
    // The same, for the one master everybody shares: it is there or it is not, and a workspace
    // cannot make one - installing it is the Tools page's.
    return rancherMasterTool(workspace);
  }

  const appId = TOOL_APPS[kind];
  const app = await k8s(`${ APPS }/${ appId }`).catch(() => null);

  if (!app) {
    throw failure(503, `The ${ appId } App is not in Apps Plus yet. Open Workbench once and it will be created.`);
  }

  // What makes a tool impossible to orphan, and it is not a sweep.
  //
  // The tool's namespace is *owned* by the workspace's Installation: an ownerReference from one
  // cluster-scoped object to another, which Kubernetes' garbage collector enforces. Delete the
  // workspace by any means - this API, the page, `kubectl`, a Fleet teardown, a cascade nobody
  // wrote - and the apiserver removes the namespace and everything in it. No code of ours has to
  // remember, which is the point: the sweep below is now a backstop for leases rather than the
  // thing standing between a deleted workspace and a dev server that runs all weekend.
  //
  // It is also why a tool cannot be created without one. The uid is the workspace that exists
  // *now*: a workspace deleted and made again under the same name is a different uid, so any
  // namespace still carrying the old one is collected rather than adopted - which is the other
  // half of the orphan problem, the one that used to leave a new workspace sharing a tool with
  // the ghost of the last.
  if (!instance.metadata?.uid) {
    throw failure(409, `The workspace ${ workspace } has no uid yet, so a tool made now could not be owned by it. Try again in a moment.`);
  }

  const owner = {
    apiVersion:         'appsplus.io/v1alpha1',
    kind:               'AppInstance',
    name:               workspace,
    uid:                instance.metadata.uid,
    // Not a controller and not blocking: this API does not manage the Installation, and a
    // workspace's own teardown must not wait on a namespace draining.
    controller:         false,
    blockOwnerDeletion: false,
  };

  const configuredLimits = typeof toolLimitsFrom === 'function' ? toolLimitsFrom(typeof devSettings === 'function' ? devSettings()?.toolLimits : null) : null;

  if (toolLimit(kind, configuredLimits?.cluster) || configuredLimits?.perPerson?.[kind]) {
    return inToolTurn(kind, async() => {
      const wsOwner = String(instance.metadata?.labels?.['dev.rancher.io/owner'] || (req && typeof personOf === 'function' ? (await personOf(req).catch(() => null))?.owner : '') || '');
      const holders = await toolHolders(kind);
      const check = typeof toolSlotCheck === 'function'
        ? toolSlotCheck(kind, workspace, holders, Date.now(), {
          owner: wsOwner, perPersonLimits: configuredLimits?.perPerson, clusterLimits: configuredLimits?.cluster,
        })
        : (() => {
          const message = toolSlotRefusal(kind, workspace, holders);

          return { refused: !!message, reason: message ? 'cluster' : '', message };
        })();

      if (check.refused) {
        throw Object.assign(failure(409, check.message), { reason: check.reason });
      }

      return renderTool(workspace, kind, app, owner, body).finally(() => toolsMoved(workspace)).then(async(tool) => {
        if (kind === LIVE_SLOT_KIND) {
          await liveSlotPluginKeep({ binding: { workspace, namespace: toolNs(workspace, kind), removing: false } });
        }

        return tool;
      });
    });
  }

  // Published whether it all applied or not: a namespace made before a failure is a tool too.
  return renderTool(workspace, kind, app, owner, body).finally(() => toolsMoved(workspace));
}

/** Apply a tool's templates for one workspace, with its lease and its owner on the namespace. */
async function renderTool(workspace, kind, app, owner, body) {
  const appId = TOOL_APPS[kind];
  const namespace = toolNs(workspace, kind);
  const lease = leaseUntil(body.minutes);
  // A Rancher tool's admin password is made here, one for each tool, and kept in its Secret (tool-password.mjs).
  const values = toolPasswordValues(kind, {
    ...(app.spec?.values || {}),
    ...(body.values || {}),
    workspace,
    namespace,
    install:  `${ workspace }-${ kind }`,
    app:      appId,
    instance: `${ workspace }-${ kind }`,
  }, (n) => crypto.randomBytes(n));

  for (const t of app.spec?.templates || []) {
    let object;

    try {
      object = JSON.parse(t.content);
    } catch {
      throw failure(500, `The ${ appId } App's ${ t.name } is not JSON, so dev-api cannot render it. Tool templates are written as JSON for exactly this reason.`);
    }

    const rendered = substitute(object, values);

    // The lease and the owner both ride on the namespace: it is the object the sweep reads, the
    // one the garbage collector follows, and the one whose deletion takes the whole tool with it.
    if (rendered.kind === 'Namespace') {
      rendered.metadata.annotations = {
        ...(rendered.metadata.annotations || {}),
        [LEASE_ANNOTATION]:         lease.expires,
        [LEASE_MINUTES_ANNOTATION]: String(lease.minutes),
      };
      rendered.metadata.ownerReferences = [owner];
    }

    // The guard that keeps the guarantee true as this grows: a tool is a namespace and things
    // inside it, and a namespace with no owner is a tool nothing will ever collect. A template
    // that produced one would be a leak that only showed up as a node running out of memory a
    // week later, so it is refused here instead.
    if (rendered.kind === 'Namespace' && !rendered.metadata.ownerReferences?.length) {
      throw failure(500, `The ${ appId } App's ${ t.name } would create a namespace owned by nothing, which is a tool that could outlive its workspace. Refusing.`);
    }

    await applyObject(toolClusterIp(rendered));
  }

  console.log(`[dev-api] started the ${ kind } tool for ${ workspace }, leased for ${ lease.minutes } minutes`);

  return { ...(await podTool(workspace, kind, true)), ...lease };
}

async function renewTool(workspace, kind, minutes, req = null) {
  let effectiveMinutes = minutes;

  if (userToolIsKind(kind)) {
    if (req) {
      await userToolRequireOwner(workspace, req);
    }
    const settings = await devSettingsRefresh();
    const maxLeaseMin = Math.max(5, Math.round((settings.hooksToolsLimits?.maxLeaseHours || 8) * 60));

    effectiveMinutes = Math.min(Math.max(Number(minutes) || 90, 5), maxLeaseMin);
  }
  const lease = leaseUntil(effectiveMinutes);

  if (kind === 'browser') {
    return browserTool(workspace);
  }
  if (kind === 'rancher-master') {
    return rancherMasterTool(workspace);
  }

  await k8s(`/api/v1/namespaces/${ toolNs(workspace, kind) }`, {
    method: 'PATCH',
    body:   JSON.stringify({ metadata: { annotations: { [LEASE_ANNOTATION]: lease.expires, [LEASE_MINUTES_ANNOTATION]: String(lease.minutes) } } }),
  });
  toolsMoved(workspace);

  return { ...(await podTool(workspace, kind, true)), ...lease };
}

async function stopTool(workspace, kind, req = null) {
  if (userToolIsKind(kind) && req) {
    await userToolRequireOwner(workspace, req);
  }
  if (kind === 'rancher-master') {
    return { ...(await rancherMasterTool(workspace)), detail: 'rancher-master is shared and not leased; nothing is released' };
  }
  if (kind === 'browser') {
    // It is shared and it is not leased, so there is nothing here that releasing could free.
    // Answered rather than refused, so a skill that tidies up after itself is not made to
    // special-case one of the four.
    return { ...(await browserTool(workspace)), detail: 'the shared browser is not released; it costs nothing when nobody is driving it' };
  }

  await k8s(`/api/v1/namespaces/${ toolNs(workspace, kind) }`, { method: 'DELETE' }).catch((e) => {
    if (e.status !== 404) {
      throw e;
    }
  });
  toolsMoved(workspace);
  console.log(`[dev-api] released the ${ kind } tool for ${ workspace }`);
  if (kind === LIVE_SLOT_KIND) {
    await liveSlotPluginKeep({ gone: toolNs(workspace, kind) });
  }

  return { kind, workspace, running: false };
}

/**
 * The sweep: expired leases, and tools whose workspace has gone.
 *
 * This is what makes the arrangement worth having. An agent is told to release a tool when it
 * is done and mostly does, but a conversation that ended mid-task, a pane that was closed or a
 * person who walked away all leave a dev server compiling for nobody - which is the single most
 * expensive idle thing on this node. The lease means the worst case is the rest of an hour and
 * a half rather than the rest of the week.
 */
async function reapTools() {
  const instances = await installations('tools');

  if (!instances) {
    return;
  }

  const live = new Set((instances.items || []).map((i) => i.metadata?.name).filter(Boolean));

  const namespaces = kubeList('toolNamespaces') || await k8s(`/api/v1/namespaces?labelSelector=${ encodeURIComponent(LABEL_TOOL) }`).catch(() => null);
  const now = Date.now();
  let liveGone = '';

  for (const ns of namespaces?.items || []) {
    if (ns.metadata?.deletionTimestamp) {
      continue;
    }
    const kind = ns.metadata?.labels?.[LABEL_TOOL];
    const owner = ns.metadata?.labels?.[LABEL_TOOL_OF] || '';
    const ownerName = ns.metadata?.labels?.[USER_TOOL_OWNER_LABEL] || '';
    const ownerUid = ns.metadata?.ownerReferences?.[0]?.uid || ns.metadata?.labels?.[USER_TOOL_OWNER_UID_LABEL] || '';
    const expires = Date.parse(ns.metadata?.annotations?.[LEASE_ANNOTATION] || '');
    const orphaned = !!owner && !live.has(owner);
    // The live build's lease never runs out (always on); a workspace deleted under it still takes it.
    const expired = kind !== LIVE_SLOT_KIND && Number.isFinite(expires) && expires < now;

    if (!orphaned && !expired) {
      continue;
    }

    await k8s(`/api/v1/namespaces/${ ns.metadata.name }`, { method: 'DELETE' })
      .then(() => console.log(`[dev-api] released the ${ kind } tool for ${ owner }${ ownerName || ownerUid ? ` (owner=${ ownerName || owner } uid=${ ownerUid })` : '' }: ${ orphaned ? 'its workspace is gone' : 'its lease ran out' }`))
      .catch((e) => {
        if (e.status !== 404) {
          console.error(`[dev-api] tools: namespace ${ ns.metadata.name }:`, e.message || e);
        }
      });
    if (owner) {
      toolsMoved(owner);
    }
    if (kind === LIVE_SLOT_KIND) {
      liveGone = ns.metadata.name;
    }
  }
  // The live UIPlugin goes with its tool, and one left with no slot at all (a stop dev-api never saw) goes too.
  await liveSlotPluginKeep({ gone: liveGone });
}

// -- NetworkPolicies (multi-user P1.10, S11) --------------------------------------------------------------------
//
// network-policy-loop.mjs writes network-policies.mjs's policies on the Lease holder, probing each before and after,
// and puts back one that cut its target off. DEV_NETWORK_POLICIES=off removes them all; /system/health lists what
// was put back.

/** Where the apiserver's proxied requests come from, read off one it proxies to this pod (GET /system/network-source). */
const networkPolicySources = networkPolicyLoopSources({
  ask: (n) => (process.env.HOSTNAME
    ? k8s(`/api/v1/namespaces/${ NAMESPACE }/pods/${ process.env.HOSTNAME }:${ PORT }/proxy/system/network-source?n=${ n }`, { signal: AbortSignal.timeout(NETWORK_POLICY_LOOP_PROBE_MS) })
    : Promise.reject(new Error('this pod does not know its name'))),
  nonce: () => crypto.randomBytes(12).toString('hex'),
});

/**
 * Each person's own namespace their pod is made in (phase 3), from every active record whether or not Finish is
 * applied now: a pod started before an Undo still runs, and its agents-api keeps its policy. The adopted person's is
 * `dev-agents`. Records that cannot be read stop the tick, as installations do, rather than delete every one.
 */
async function networkPolicyPersonNamespaces() {
  const records = await peopleRecordsNow();

  if (!records) {
    throw new Error('the person records could not be read');
  }

  return records.filter(personScopeActive).map(personPodNamespace).filter(Boolean);
}

/**
 * What the policies are made from. A workspace is an Installation in its own `dev-<name>` namespace, previews aside
 * (caller-class.mjs's rule). Installations that cannot be read stop the tick: with no owners, every tool would be cut
 * off from its own workspace, which no probe through the apiserver would see.
 */
async function networkPolicyInputs() {
  const instances = await installations('network policies');

  if (!instances) {
    throw new Error('the installations could not be read');
  }
  const namespaces = kubeList('toolNamespaces') || await k8s(`/api/v1/namespaces?labelSelector=${ encodeURIComponent(LABEL_TOOL) }`);

  return {
    workspaces: (instances.items || []).filter((i) => i.spec?.app !== PREVIEW_APP && i.spec?.namespace === `dev-${ i.metadata?.name }`).map((i) => ({
      name: i.metadata.name, namespace: i.spec.namespace, owner: String(i.metadata?.labels?.['dev.rancher.io/owner'] || ''),
    })),
    tools: (namespaces?.items || []).filter((ns) => !ns.metadata?.deletionTimestamp).map((ns) => {
      const kind = ns.metadata?.labels?.[LABEL_TOOL] || '';

      return {
        namespace: ns.metadata.name,
        workspace: ns.metadata?.labels?.[LABEL_TOOL_OF] || '',
        kind,
        port:      TOOL_PORTS[kind] || Number(ns.metadata?.annotations?.[USER_TOOL_PORT_ANNOTATION] || 0),
        scheme:    TOOL_SCHEMES[kind] || ns.metadata?.annotations?.[USER_TOOL_SCHEME_ANNOTATION] || 'http',
      };
    }),
    apiserverSources:  await networkPolicySources.learn(),
    personNamespaces:  await networkPolicyPersonNamespaces(),
    includeWorkspaces: true,
  };
}

const networkPolicyLoop = networkPolicyLoopFor({
  k8s,
  reach:  networkPolicyLoopReach({ fetch, root: ROOT, token: saToken }),
  inputs: networkPolicyInputs,
  mode:   () => String(process.env.DEV_NETWORK_POLICIES || '').trim() || 'on',
  holder: () => auto.holder,
  log:    (line) => console.error(`[dev-api] network policies: ${ line }`),
});

// -- The live slot (live dev, Phase 1) --------------------------------------------------------
//
// One `extension-live` tool for the whole cluster builds this extension from a dev-extension-priv workspace and
// serves its last good build (lte.ts, extensionLiveToolApp). GET /live says who holds it, what the tool is doing
// and where its build is. The build's state comes from the tool's own /events, followed over one connection by
// every process, as each follows external-services-api's stream, so each process pushes /live to the pages on
// its own hub. Nothing is followed while nothing holds the slot. The pieces are live-slot.mjs's.

/** This process's view of the slot's build: the namespace it follows, the last status it said, the connection. */
const liveSlotHeld = {
  namespace: '', status: null, open: false, since: '', frames: 0, ended: '', wake: null, stop: null,
};

/** Who holds the slot, from the informer's copy; undefined while it has none, so the caller may LIST. */
function liveSlotNow() {
  const listed = kubeList('toolNamespaces');

  return listed ? liveSlotBinding(listed.items) : undefined;
}

async function liveSlotBound() {
  const now = liveSlotNow();

  if (now !== undefined) {
    return now;
  }
  const list = await k8s(`/api/v1/namespaces?labelSelector=${ encodeURIComponent(`${ LABEL_TOOL }=${ LIVE_SLOT_KIND }`) }`).catch(() => null);

  return list ? liveSlotBinding(list.items) : null;
}

/** The tool's server, inside the cluster. */
function liveSlotServer(binding) {
  return liveSlotUrl(binding.namespace, TOOL_PORTS[LIVE_SLOT_KIND]);
}

/** Wait `ms`, or until the tool namespaces move (liveSlotMoved), whichever is first. */
function liveSlotWait(ms) {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      liveSlotHeld.wake = null;
      resolve();
    };
    const timer = setTimeout(done, ms);

    liveSlotHeld.wake = done;
  });
}

/**
 * The tool namespaces moved: /live is read again, the follower looks again, and a connection to a tool that is
 * no longer the slot's (stopped, going, or another workspace's) is closed.
 */
function liveSlotMoved() {
  const now = liveSlotNow();

  if (liveSlotHeld.stop && (!now || now.removing || now.namespace !== liveSlotHeld.namespace)) {
    liveSlotHeld.stop.abort();
  }
  liveSlotHeld.wake?.();
  hubPublish((p) => p === '/live');
  liveAlwaysSoon();
}

/** A status the followed tool said. */
function liveSlotFrame(namespace, frame) {
  if (namespace !== liveSlotHeld.namespace) {
    return;
  }
  liveSlotHeld.status = frame;
  liveSlotHeld.frames++;
  hubPublish((p) => p === '/live');
}

/** The tool's /events, followed for as long as this process runs and the slot is held. */
async function followLiveSlot() {
  let retryMs = 0;

  for (;;) {
    const binding = liveSlotNow();

    if (!binding || binding.removing) {
      if (liveSlotHeld.namespace) {
        Object.assign(liveSlotHeld, {
          namespace: '', status: null, open: false, since: '', frames: 0, ended: '',
        });
        hubPublish((p) => p === '/live');
      }
      retryMs = 0;
      await liveSlotWait(LIVE_SLOT_IDLE_MS);
      continue;
    }
    if (binding.namespace !== liveSlotHeld.namespace) {
      Object.assign(liveSlotHeld, {
        namespace: binding.namespace, status: null, frames: 0, ended: '',
      });
    }
    const stop = new AbortController();
    const opened = Date.now();

    Object.assign(liveSlotHeld, { stop, open: true, since: new Date(opened).toISOString() });
    const why = await liveSlotFollow({
      url: `${ liveSlotServer(binding) }/events`, get: fetch, signal: stop.signal, onFrame: (frame) => liveSlotFrame(binding.namespace, frame),
    });

    Object.assign(liveSlotHeld, { stop: null, open: false, ended: why });
    hubPublish((p) => p === '/live');
    retryMs = liveSlotRetry(retryMs, Date.now() - opened);
    await liveSlotWait(retryMs);
  }
}

/** GET /live. A process that has not heard the tool yet asks its /status once, so the answer is never blank. */
async function liveSlotAnswer() {
  const binding = await liveSlotBound();
  const tool = binding ? await podTool(binding.workspace, LIVE_SLOT_KIND).catch(() => null) : null;
  let status = binding && liveSlotHeld.namespace === binding.namespace ? liveSlotHeld.status : null;

  if (binding && !status && tool?.ready) {
    status = await fetch(`${ liveSlotServer(binding) }/status`, { signal: AbortSignal.timeout(3000) })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
  }

  return {
    ...liveSlotRecord({
      binding, tool, status, following: liveSlotHeld.namespace === binding?.namespace ? liveSlotHeld : null,
    }),
    plugin: binding ? livePluginState(await liveSlotPluginRead(), binding) : '',
    // Live dev Phase 5b: the release runner's record, whether or not anything holds the slot.
    release: await releaseRunnerAnswer(),
    // Multi-user P2.4: with nothing bound, what the keeper waits on when it has nobody to act for ('' otherwise).
    waiting: binding ? '' : await liveAlwaysWaiting(await k8s(`${ INSTANCES }/${ LIVE_SLOT_WORKSPACE }`).catch(() => null)),
  };
}

/**
 * POST /live/hold/<minutes>: keep serving the build served now while an agent measures it (0 lets go). From the
 * slot's own workspace or a page; passed to the holder like any write. The lease is made to outlast the hold.
 */
async function liveSlotHold(minutes, req) {
  const refused = liveSlotHoldRefusal(minutes);

  if (refused) {
    throw failure(400, refused);
  }
  const binding = await liveSlotBound();

  if (!binding || binding.removing) {
    throw failure(409, `Nothing holds the live slot yet: dev-api is starting it on ${ LIVE_SLOT_WORKSPACE }. Try again in a minute.`);
  }
  const caller = req?.devCaller ? '' : (await callerOf(req)).workspace;

  if (caller && caller !== binding.workspace) {
    throw failure(403, `The live slot is ${ binding.workspace }'s; hold it from there.`);
  }
  const answer = await fetch(`${ liveSlotServer(binding) }/hold/${ minutes }`, { method: 'POST', signal: AbortSignal.timeout(5000) })
    .catch((e) => {
      throw failure(503, `The live build's server is not answering: ${ e.message || e }`);
    });
  const said = await answer.json().catch(() => null);

  if (!answer.ok) {
    throw failure(answer.status === 409 || answer.status === 400 ? answer.status : 502, String(said?.error || `the live build's server answered ${ answer.status }`));
  }
  if (minutes && !(Date.parse(binding.expires || '') >= Date.now() + (minutes + 5) * 60_000)) {
    await renewTool(binding.workspace, LIVE_SLOT_KIND, minutes + 5);
  }
  liveSlotFrame(binding.namespace, said);

  return liveSlotAnswer();
}

// -- Always on (the owner's word, 2026-11-16) ----------------------------------------------------
//
// Nobody starts, stops, switches or leases the live build any more. The Lease holder keeps it running on lte-live, a
// checkout of this extension's repository of its own: made from main when it is not there (as the Create Workspace
// dialog makes one), the slot moved there off any other workspace, and started when nothing holds it. Once a minute,
// and a few seconds after the tool namespaces move. What to do is live-slot.mjs's liveSlotAlwaysStep; a step that
// fails is said once and tried again on the next look. The build itself goes back to its last commit, then to main,
// when it stays broken (live-tool.mjs's build script).

const liveAlwaysHeld = { running: false, said: '', soon: null };

/** Say what the keeper did, once a change: the same line every minute would be a log of nothing. */
function liveAlwaysSay(line) {
  if (line !== liveAlwaysHeld.said) {
    liveAlwaysHeld.said = line;
    console.log(`[dev-api] live build: ${ line }`);
  }
}

/**
 * Whom the live build acts for (multi-user P2.4, section 9 item 18): `lte-live`'s owner when that is a person with a
 * record, else the person the agent pod acts for; null with neither, and it waits.
 */
async function liveAlwaysPerson(instance) {
  const owner = String(instance?.metadata?.labels?.['dev.rancher.io/owner'] || '');
  const labeled = owner ? await people.byOwner(owner) : null;

  return labeled && labeled.record !== false ? labeled : people.agent();
}

/** `/live`'s `waiting`: '' while there is someone to act for, or nobody can tell; else what it waits on. */
async function liveAlwaysWaiting(instance) {
  if (await liveAlwaysPerson(instance)) {
    return '';
  }

  return await people.people() ? liveSlotWaiting(null, { setup: await personFinish() === 'setup' }) : '';
}

/** One look: the next step towards the build running on lte-live, on the Lease holder only. */
async function liveAlwaysTick() {
  if (!auto.holder || liveAlwaysHeld.running) {
    return;
  }
  liveAlwaysHeld.running = true;
  try {
    const got = await k8s(`${ INSTANCES }/${ LIVE_SLOT_WORKSPACE }`).catch((e) => (e.status === 404 ? null : undefined));
    const instance = got && {
      deleting: !!got.metadata?.deletionTimestamp || wsDeletingNames().has(LIVE_SLOT_WORKSPACE), uid: got.metadata?.uid || '',
    };
    const step = liveSlotAlwaysStep({ instance: got === undefined ? undefined : instance || null, binding: await liveSlotBound() });
    const person = ['make-workspace', 'move', 'start'].includes(step.act) ? await liveAlwaysPerson(got) : null;

    if (person === null && step.act !== 'none' && step.act !== 'wait') {
      // Nobody to make it or start it for: it waits, and says on what (/live's `waiting`).
      liveAlwaysSay(`waiting: ${ await liveAlwaysWaiting(got) || 'the people could not be read' }`);

      return;
    }
    await people.run(person, async() => {
      if (step.act === 'make-workspace') {
        await workspaceRequest({
          name: LIVE_SLOT_WORKSPACE, repo: liveSlotRepos()[0], title: LIVE_SLOT_TITLE, role: 'other',
        }, null);
      } else if (step.act === 'move') {
        await stopTool(step.from, LIVE_SLOT_KIND);
      } else if (step.act === 'start') {
        await startTool(LIVE_SLOT_WORKSPACE, LIVE_SLOT_KIND, {}, null);
      }
    });
    liveAlwaysSay(step.why);
  } catch (e) {
    liveAlwaysSay(`could not keep it running (${ e.message || e }); trying again in a minute`);
  } finally {
    liveAlwaysHeld.running = false;
  }
}

/** A look a few seconds from now: the tool namespaces moved, so a step may be due. */
function liveAlwaysSoon() {
  if (liveAlwaysHeld.soon || !auto.holder) {
    return;
  }
  liveAlwaysHeld.soon = setTimeout(() => {
    liveAlwaysHeld.soon = null;
    liveAlwaysTick().catch(() => {});
  }, 5_000);
}

// -- The live UIPlugin (live dev, Phase 3) -----------------------------------------------------
//
// Decision A: a person's tab creates UIPlugin `dev-extension-live` (live-feed.ts), once the slot serves a build.
// dev-api never creates it. It patches it to a new binding and deletes it when the slot goes - a stop, the
// lease's sweep, a workspace deleted - by name, with the Role the page installs in cattle-ui-plugin-system (get,
// patch and delete on that one name). What to do is live-plugin.mjs's livePluginAction.

/** The live UIPlugin as the apiserver has it: the object, null when there is none, undefined when it could not be read. */
async function liveSlotPluginRead() {
  return k8s(`/apis/catalog.cattle.io/v1/namespaces/${ LIVE_PLUGIN_NAMESPACE }/uiplugins/${ LIVE_PLUGIN_NAME }`).catch((e) => (e.status === 404 ? null : undefined));
}

/**
 * Bring the live UIPlugin in line with the slot: delete it when nothing holds the slot, or when `gone` (a tool
 * namespace just deleted, which the informer may still show) is the slot's; patch its endpoint and version to the
 * slot's tool when it points elsewhere. `binding` is the slot as the caller knows it, for a start whose namespace
 * the informer has not seen yet. On the Lease holder only, the one writer (step 12): a start and a stop are writes,
 * which are passed to the holder anyway, and the sweep runs in every process.
 */
async function liveSlotPluginKeep({ gone = '', binding: known } = {}) {
  if (!auto.holder) {
    return;
  }
  const plugin = await liveSlotPluginRead();

  if (!plugin) {
    return;
  }
  const binding = known !== undefined ? known : await liveSlotBound();
  const action = livePluginAction({ binding, plugin, gone });
  const path = `/apis/catalog.cattle.io/v1/namespaces/${ LIVE_PLUGIN_NAMESPACE }/uiplugins/${ LIVE_PLUGIN_NAME }`;

  if (action.act === 'none') {
    return;
  }
  await k8s(path, action.act === 'delete' ? { method: 'DELETE' } : { method: 'PATCH', body: JSON.stringify(action.patch) })
    .then(() => {
      console.log(`[dev-api] live UIPlugin ${ action.act === 'delete' ? 'deleted' : 'moved' }: ${ action.why }`);
      hubPublish((p) => p === '/live');
    })
    .catch((e) => {
      if (e.status !== 404) {
        console.error(`[dev-api] live UIPlugin: could not ${ action.act } it (${ action.why }):`, e.message || e);
      }
    });
}

// -- After the install (live dev, Phase 5c) ------------------------------------------------------
//
// An open admin tab installs a `ready` release as the person and records it in ConfigMap dev-system/dev-release
// (release-install.mjs); the holder reads that record, then checks that each piece took the release: the three source
// ConfigMaps' labels, every Ready dev-api's GET /, the aggregator's /status.release and agents-api's seed. Each check
// goes into the release record, so the Live tab's Ship view draws it. Checks still failing ten minutes after the first
// page of the release loaded write the pin to the last good release, and an admin tab upgrades back to it as the
// person: dev-api makes no catalog call. And every process puts its own source back from its copy when the pin names
// its release and its successor never became Ready (plan §9). The rules are release-verify.mjs's.

const RELEASE_VERIFY_RECORD = `/api/v1/namespaces/${ NAMESPACE }/configmaps/${ RELEASE_PIN_NAME }`;
const RELEASE_VERIFY_META = { headers: { accept: 'application/json;as=PartialObjectMetadata;g=meta.k8s.io;v=v1' } };
/** The verify look's own timer (the runner's is for the Job), and which restore this process has made. */
const releaseVerifyHeld = { timer: null, restored: '' };

/** Look again in `ms`, as the runner does: one look at a time, through releaseRunnerPass. */
function releaseVerifyKick(ms = 0) {
  clearTimeout(releaseVerifyHeld.timer);
  releaseVerifyHeld.timer = setTimeout(() => releaseRunnerPass().catch((e) => console.error('[dev-api] release runner:', e.message || e)), ms);
}

/** dev-release as the apiserver has it: the ConfigMap, null when there is none, undefined when it could not be read. */
function releaseVerifyRead() {
  return k8s(RELEASE_VERIFY_RECORD).catch((e) => (e.status === 404 ? null : undefined));
}

/** Write the pin's keys into dev-release, beside the install record, with the resourceVersion read; a conflict is read again. */
async function releaseVerifyPinWrite({ pin, reason, at }) {
  for (let i = 0; i < 4; i++) {
    const configMap = await releaseVerifyRead();

    if (configMap === undefined) {
      throw new Error(`${ RELEASE_PIN_NAME } could not be read`);
    }
    const data = {
      ...(configMap?.data || {}), pin, reason, at,
    };

    try {
      await (configMap
        ? k8s(RELEASE_VERIFY_RECORD, { method: 'PUT', body: JSON.stringify({ ...configMap, data }) })
        : k8s(`/api/v1/namespaces/${ NAMESPACE }/configmaps`, {
          method: 'POST',
          body:   JSON.stringify({
            apiVersion: 'v1', kind: 'ConfigMap', metadata: { namespace: NAMESPACE, name: RELEASE_PIN_NAME }, data,
          }),
        }));

      return;
    } catch (e) {
      if (e.status !== 409) {
        throw e;
      }
    }
  }
  throw new Error(`${ RELEASE_PIN_NAME } kept moving while the pin was written`);
}

/** Whether a pod is Ready and not on its way out. */
function releaseVerifyPodReady(pod) {
  return !pod?.metadata?.deletionTimestamp && (pod?.status?.conditions || []).some((c) => c.type === 'Ready' && c.status === 'True');
}

/** What the four checks look at, read now: labels, each dev-api pod's GET /, the aggregator's /status, agents-api's seed. */
async function releaseVerifyFacts() {
  const labelOf = (path) => k8s(path, RELEASE_VERIFY_META).then((m) => String(m?.metadata?.labels?.[RELEASE_COPY_LABEL] || ''), () => '');
  const labels = {};

  for (const service of RELEASE_COPY_SERVICES) {
    labels[service] = await labelOf(`/api/v1/namespaces/${ NAMESPACE }/configmaps/${ service }`);
  }
  const pods = await k8s(`/api/v1/namespaces/${ NAMESPACE }/pods?labelSelector=app%3Ddev-api`).catch(() => null);
  const devApi = [];

  for (const pod of pods?.items || []) {
    const ready = releaseVerifyPodReady(pod);
    const said = ready && pod.status?.podIP
      ? await fetch(`http://${ pod.status.podIP }:${ PORT }/`, { signal: AbortSignal.timeout(3000) }).then((r) => r.json()).catch(() => null)
      : null;

    devApi.push({ pod: pod.metadata.name, ready, release: String(said?.release || '') });
  }
  const aggregator = await k8s(RELEASE_VERIFY_AGGREGATOR).then(
    (s) => ({ ready: !!s?.ready, release: String(s?.release || ''), error: '' }),
    (e) => ({ ready: false, release: '', error: String(e?.message || e).slice(0, 160) }),
  );
  const agents = await agentsApiStatus().catch(() => null);

  return {
    labels,
    devApi,
    aggregator,
    seed: {
      ok: !!agents?.ok, seed: String(agents?.seed || ''), error: String(agents?.lastError || '').slice(0, 160), label: await labelOf(`/api/v1/namespaces/${ AGENT_NAMESPACE }/configmaps/agent`),
    },
  };
}

/**
 * The holder's look at a release between `ready` and settled, after the runner's own: the install record, the checks
 * once it is installed, the pin when they fail, and the pin cleared when the next release passes them.
 */
async function releaseVerifyLook() {
  const state = releaseRunnerLoad();
  const release = state.release;

  if (!release || !(RELEASE_VERIFY_SETTLING.includes(release.state) || releaseVerifyRechecks(release))) {
    return;
  }
  const configMap = await releaseVerifyRead();

  if (configMap === undefined) {
    releaseVerifyKick(RELEASE_VERIFY_CHECK_MS);

    return;
  }
  const record = releaseInstallOf(configMap);
  const pin = releasePinOf(configMap);
  const target = releaseVerifyTarget(release);
  const installed = !!record && record.version === target.version && record.purpose === target.purpose && record.state === 'installed';
  const now = Date.now();

  state.pin = pin.state === 'pin' ? { pin: pin.pin, reason: pin.reason, at: pin.at } : null;
  const next = releaseVerifyNext({
    release, record, facts: installed ? await releaseVerifyFacts() : null, pin: state.pin?.pin || '', now, good: state.good?.version || '', versions: (await releaseRunnerIndex()).versions, mine: releaseCopyState.release,
  });

  Object.assign(release, next.release);
  if (next.pin) {
    await releaseVerifyPinWrite(next.pin).then(() => {
      state.pin = { ...next.pin };
    }, (e) => {
      Object.assign(release, { state: 'unverified', rollback: null, why: `${ next.pin.reason }. The pin to ${ next.pin.pin } could not be written (${ String(e?.message || e).slice(0, 160) }): install ${ next.pin.pin } with scripts/install-local.sh.` });
    });
  }
  if (next.clearPin) {
    await releaseVerifyPinWrite({ pin: '', reason: `cleared: ${ release.version } passed its checks`, at: new Date(now).toISOString() }).then(() => {
      state.pin = null;
    }, (e) => console.error(`[dev-api] release runner: the pin could not be cleared: ${ e.message || e }`));
  }
  if (next.good) {
    state.good = { version: next.good, at: new Date(now).toISOString() };
  }
  if (next.said) {
    console.log(`[dev-api] release runner: ${ next.said }`);
  }
  releaseRunnerSave(state);
  if (next.again) {
    releaseVerifyKick(next.again);
  }
}

/**
 * Every process, every minute: put dev-api's own source back from this process's copy when the pin names the release
 * it runs and its successor never became Ready (release-verify.mjs releaseVerifyRestore). Written straight to the
 * apiserver, so Rancher's 1 MiB proxy limit does not apply; the successor's pod picks it up when it next starts.
 */
async function releaseVerifyRestoreLook() {
  const mine = releaseCopyState.release;

  if (!mine || !releaseCopyState.verified) {
    return;
  }
  const configMap = await releaseVerifyRead();
  const pin = releasePinOf(configMap || null);

  if (pin.state !== 'pin' || pin.pin !== mine) {
    return;
  }
  const url = `/api/v1/namespaces/${ NAMESPACE }/configmaps/dev-api`;
  const [source, own, pods] = await Promise.all([
    k8s(url),
    k8s(`/api/v1/namespaces/${ NAMESPACE }/pods/${ AUTO_HOST }`),
    k8s(`/api/v1/namespaces/${ NAMESPACE }/pods?labelSelector=app%3Ddev-api`),
  ]);
  const hash = own?.metadata?.labels?.['pod-template-hash'] || '';

  // Which pods are this one's successors is told by the template: without its own, this process cannot tell.
  if (!hash) {
    return;
  }
  const label = String(source?.metadata?.labels?.[RELEASE_COPY_LABEL] || '');
  const copy = releaseCopyList(releaseCopyIo, RELEASE_ROOT).find((c) => c.version === mine)?.services?.['dev-api'];
  const decision = releaseVerifyRestore({
    pin:         pin.pin,
    mine,
    verified:    releaseCopyState.verified,
    label,
    othersReady: (pods?.items || []).filter((p) => p.metadata?.name !== AUTO_HOST && p.metadata?.labels?.['pod-template-hash'] !== hash && releaseVerifyPodReady(p)).length,
    copyIntact:  !!copy?.intact,
  });
  const key = `${ mine } over ${ label } at ${ source?.metadata?.resourceVersion }`;

  if (decision.act !== 'restore' || releaseVerifyHeld.restored === key) {
    return;
  }
  releaseVerifyHeld.restored = key;
  const dir = path.join(RELEASE_ROOT, mine, 'dev-api');
  const data = Object.fromEntries(copy.files.map((f) => [f.name, fs.readFileSync(path.join(dir, f.name), 'utf8')]));

  await k8s(url, { method: 'PUT', body: JSON.stringify({ ...source, metadata: { ...source.metadata, labels: { ...(source.metadata.labels || {}), [RELEASE_COPY_LABEL]: mine } }, data }) });
  console.log(`[dev-api] release: ${ decision.why }: put ${ mine }'s own source back from ${ dir }`);
}

// -- Updates with no release runner (onboarding P5) ---------------------------------------------
//
// A Rancher that installed Dev from a chart site has no release runner (no `extensionRepo`), so nothing above looks at
// an update an administrator pressed. The holder does here, with the same rules: the install record the press wrote,
// the four checks once a page of the new version has loaded, the pin to the last good version when they still fail
// after ten minutes, and the pin cleared when a later version passes. What the runner keeps on its disk is kept in
// dev-release beside the record instead (release-track.mjs), where an administrator's page reads it through Rancher
// and draws it in plain words. dev-api still makes no catalog call: the page installs, as the person.

/** One look at a time, on the holder, while the owner's runner is off. */
const releaseTrackHeld = { running: false };

/** Each row's pod's own reason, for a person's sentence and the quote under it (release-track.mjs's rows). */
async function releaseTrackReasons() {
  const reasons = {};

  for (const row of RELEASE_TRACK_ROWS) {
    const namespace = row.namespace === 'dev-agents' ? AGENT_NAMESPACE : NAMESPACE;
    const pods = await k8s(`/api/v1/namespaces/${ namespace }/pods?labelSelector=${ encodeURIComponent(`app=${ row.app }`) }`).catch(() => null);

    reasons[row.id] = releaseTrackPodReason(pods?.items || []);
  }

  return reasons;
}

async function releaseTrackLook() {
  if (!auto.holder || releaseRunnerRepo() || releaseTrackHeld.running) {
    return;
  }
  releaseTrackHeld.running = true;
  try {
    const configMap = await releaseVerifyRead();

    if (!configMap || !releaseTrackActive(configMap)) {
      return;
    }
    const record = releaseInstallOf(configMap);
    const track = releaseTrackOf(configMap);
    const pin = releasePinOf(configMap);
    const release = releaseTrackRelease({ record, verify: track.verify });

    if (!release) {
      return;
    }
    const target = releaseVerifyTarget(release);
    const installed = !!record && record.version === target.version && record.purpose === target.purpose && record.state === 'installed';
    const facts = installed ? { ...(await releaseVerifyFacts()), reasons: await releaseTrackReasons() } : null;
    const now = Date.now();
    const next = releaseVerifyNext({
      release, record, facts, pin: pin.state === 'pin' ? pin.pin : '', now, good: track.good, versions: track.listed, mine: releaseCopyState.release,
    });
    const rows = facts ? releaseTrackRows(target.version, facts, track.verify && release.cycle === track.verify.cycle && (release.rollbackCycle || '') === (track.verify.rollbackCycle || '') ? track.verify.rows : {}, now) : null;
    const data = releaseTrackApply({
      data: configMap.data || {}, release, next, rows, record, now,
    });

    if (data) {
      // A conflict is a page writing beside it (a claim, a press): the next look reads it again.
      await k8s(RELEASE_VERIFY_RECORD, { method: 'PUT', body: JSON.stringify({ ...configMap, data }) }).catch((e) => {
        if (e.status !== 409) {
          throw e;
        }
      });
    }
    if (next.said) {
      console.log(`[dev-api] updates: ${ next.said }`);
    }
  } finally {
    releaseTrackHeld.running = false;
  }
}

/**
 * Where a release's chart points Rancher for the plugin (P5, from P2): the in-cluster repository's address as its
 * Service says (releaseRunnerRepoUrlOf), read on the holder while the runner is on, so the Job never assumes one.
 */
async function releaseRunnerRepoUrlLook() {
  if (!auto.holder || !releaseRunnerRepo()) {
    return;
  }
  const service = await k8s(`/api/v1/namespaces/${ NAMESPACE }/services/dev-extension-repo`).catch(() => null);

  releaseRunnerHeld.repoUrl = releaseRunnerRepoUrlOf(service, process.env.DEV_RELEASE_REPO_URL || '');
}

/** Ship's check (POST /workspaces with the ship template): the experiment's checkout must be able to commit. */
async function releaseVerifyShipCheck(workspace) {
  const small = (file) => {
    try {
      const seen = fs.lstatSync(file);

      return seen.isFile() && seen.size <= 64 * 1024 ? fs.readFileSync(file, 'utf8') : '';
    } catch {
      return '';
    }
  };
  const tree = path.join(WORKSPACES_ROOT, workspace);
  // The shipper's store (P2.12): the workspace owner's, whose agent pushes and whom the release Job then acts for.
  const shipper = workspaceOwnerOf(workspace) || '';
  const refusal = releaseVerifyShipRefusal({
    workspace, local: small(path.join(tree, 'dashboard', '.git', 'config')), global: small(path.join(tree, '.home', '.gitconfig')), storeHas: !!(await secretFromStores('GIT_EMAIL', shipper).catch(() => '')),
  });

  if (refusal) {
    throw failure(409, refusal);
  }
  // And the shipper's own values this release reads, which the release before it carried in code.
  const store = {};

  for (const key of [...RELEASE_VERIFY_OWNER_KEYS, 'VPN_USERNAME', 'VPN_REMOTE']) {
    store[key] = !!(await secretFromStores(key, shipper).catch(() => ''));
  }
  const owner = releaseVerifyOwnerRefusal(store);

  if (owner) {
    throw failure(409, owner);
  }
}

// -- The release runner (live dev, Phase 5b) ---------------------------------------------------
//
// The owner's Ship has the experiment's agent push `main` with a version bump and then say so: POST /live/shipped
// {sha}, from the pod of the workspace that holds the live slot, passed to the Lease holder like any write. The
// holder takes the release lock and makes Job `dev-release-<v>` in that workspace's namespace, as its own account,
// which fetches the sha, tests and builds it, lays out the charts site with scripts/release-site.sh and pushes
// `charts`. It installs nothing: that is install-local.sh's until Phase 5c. GET /live carries the runner's record as
// `release`, the Job's steps and the end of its log included. The rules are release-runner.mjs's; what is kept is
// two small files beside the source copies, `lock.json` and `runner.json`, so a holder that takes over mid-release
// follows the same Job.

const RELEASE_RUNNER_LOCK_FILE = path.join(RELEASE_ROOT, RELEASE_RUNNER_LOCK);
const RELEASE_RUNNER_STATE_FILE = path.join(RELEASE_ROOT, RELEASE_RUNNER_STATE);

/** This process's runner: the look running and whether another was asked for meanwhile, its timer, the index as last read, the Job's logs by step. */
const releaseRunnerHeld = {
  running: null, again: false, timer: null, index: null, indexAt: 0, logs: {}, logsFor: '', saved: '', repoUrl: '',
};

function releaseRunnerRead(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function releaseRunnerLoad() {
  const state = releaseRunnerRead(RELEASE_RUNNER_STATE_FILE);

  return state && typeof state === 'object' && Array.isArray(state.shipped) ? state : {
    shipped: [], release: null, history: [], main: null,
  };
}

/** The runner's record, written whole by a rename and pushed to the pages that follow /live; nothing when nothing moved. */
function releaseRunnerSave(state) {
  const text = JSON.stringify(state);

  if (text === releaseRunnerHeld.saved) {
    return;
  }
  fs.mkdirSync(RELEASE_ROOT, { recursive: true });
  const tmp = `${ RELEASE_RUNNER_STATE_FILE }.${ process.pid }.tmp`;

  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, RELEASE_RUNNER_STATE_FILE);
  releaseRunnerHeld.saved = text;
  hubPublish((p) => p === '/live');
}

/** The release lock: an exclusive create, so of two processes, or two looks, only one ever holds it. */
function releaseRunnerLockTake(lock) {
  fs.mkdirSync(RELEASE_ROOT, { recursive: true });
  try {
    fs.writeFileSync(RELEASE_RUNNER_LOCK_FILE, JSON.stringify(lock), { flag: 'wx' });

    return true;
  } catch (e) {
    if (e.code === 'EEXIST') {
      return false;
    }
    throw e;
  }
}

/** The versions dev-extension-repo's index lists, newest first; held five minutes unless `fresh`. */
async function releaseRunnerIndex({ fresh = false } = {}) {
  if (!fresh && releaseRunnerHeld.index && Date.now() - releaseRunnerHeld.indexAt < 5 * 60_000) {
    return releaseRunnerHeld.index;
  }
  const index = await fetch(RELEASE_RUNNER_INDEX, { signal: AbortSignal.timeout(5000) })
    .then(async(r) => {
      if (!r.ok) {
        throw new Error(`it answered ${ r.status }`);
      }
      const versions = releaseRunnerVersions(await r.text());

      return { versions, newest: versions[0] || '', error: '' };
    })
    .catch((e) => ({ versions: [], newest: '', error: String(e?.message || e).slice(0, 200) }));

  Object.assign(releaseRunnerHeld, { index, indexAt: Date.now() });

  return index;
}

/** The version pkg/dev-extension/package.json names at `ref`, from GitHub through external-services-api, as `owner` (the shipper). */
async function releaseRunnerVersionAt(ref, owner = '') {
  if (!releaseRunnerRepo()) {
    throw failure(409, devSettingsMissing('extensionRepo'));
  }
  const resp = await githubRaw(`/repos/${ releaseRunnerRepo() }/contents/pkg/${ RELEASE_RUNNER_PKG }/package.json?ref=${ encodeURIComponent(ref) }`, 'application/vnd.github.raw', { owner });

  return String(JSON.parse(await resp.text())?.version || '');
}

/** Look again in `ms`: a pass already waiting is replaced, so there is one timer. */
function releaseRunnerKick(ms = 0) {
  clearTimeout(releaseRunnerHeld.timer);
  releaseRunnerHeld.timer = setTimeout(() => releaseRunnerPass().catch((e) => console.error('[dev-api] release runner:', e.message || e)), ms);
}

/** One look, on the Lease holder only and one at a time: a look asked for while one runs runs after it. */
function releaseRunnerPass() {
  if (!auto.holder) {
    return Promise.resolve();
  }
  if (releaseRunnerHeld.running) {
    releaseRunnerHeld.again = true;

    return releaseRunnerHeld.running;
  }
  releaseRunnerHeld.running = releaseRunnerLook().then(() => releaseVerifyLook()).finally(() => {
    releaseRunnerHeld.running = null;
    if (releaseRunnerHeld.again) {
      releaseRunnerHeld.again = false;
      releaseRunnerKick();
    }
  });

  return releaseRunnerHeld.running;
}

/** A release taken up: the one before it goes to the history, in a line. */
function releaseRunnerBegin(state, release) {
  const last = state.release;

  if (last?.version) {
    state.history = [...(state.history || []), {
      version: last.version, sha: last.sha, state: last.state, why: last.why, at: last.finishedAt || last.startedAt || '',
    }].slice(-RELEASE_RUNNER_HISTORY_MAX);
  }
  state.release = release;
}

async function releaseRunnerLook() {
  const state = releaseRunnerLoad();
  const lock = releaseRunnerRead(RELEASE_RUNNER_LOCK_FILE);
  const now = new Date().toISOString();

  if (lock) {
    await releaseRunnerFollow(state, lock);
    releaseRunnerSave(state);

    return;
  }
  // Pushed and not listed yet: dev-extension-repo is read until it lists the version, for a few minutes.
  if (state.release?.state === 'published' && !state.release.listGaveUp) {
    const index = await releaseRunnerIndex({ fresh: true });

    if (index.versions.includes(state.release.version)) {
      Object.assign(state.release, { state: 'ready', listedAt: now, why: `dev-extension-repo lists ${ state.release.version }. It needs an admin page: an open one installs it as you, else the next one to load.` });
      // Phase 5c: the hand-off is followed from here (releaseVerifyLook).
      releaseVerifyKick(1_000);
    } else if (Date.now() - Date.parse(state.release.finishedAt || now) > RELEASE_RUNNER_LISTED_MS) {
      Object.assign(state.release, { listGaveUp: true, why: `charts was pushed, but dev-extension-repo has not listed ${ state.release.version } in ${ RELEASE_RUNNER_LISTED_MS / 60_000 } minutes: its sync may be stuck.` });
    } else {
      releaseRunnerKick(5_000);
    }
    releaseRunnerSave(state);
  }
  if (!state.shipped.some((e) => e.state === 'pending')) {
    return;
  }
  // The backstop's read of main's head, while a shipped sha waits: shown beside it, never a reason to build. As the
  // person who shipped the newest waiting one (P2.12), as every read of a release is.
  const waiting = state.shipped.filter((e) => e.state === 'pending').pop();
  const head = !releaseRunnerRepo() ? '' : await githubRaw(`/repos/${ releaseRunnerRepo() }/commits/main`, 'application/vnd.github.sha', { owner: waiting?.owner }).then((r) => r.text()).catch(() => '');

  if (/^[0-9a-f]{40}$/.test(head.trim()) && state.main?.sha !== head.trim()) {
    state.main = { sha: head.trim(), at: now };
  }
  const decision = releaseRunnerDecide({ state, index: await releaseRunnerIndex({ fresh: true }) });
  const entry = decision.entry;

  if (decision.act === 'read') {
    try {
      entry.version = await releaseRunnerVersionAt(entry.sha, entry.owner);
      entry.why = '';
      releaseRunnerKick();
    } catch (e) {
      entry.tries = (entry.tries || 0) + 1;
      entry.why = `GitHub did not give its package.json (${ String(e?.message || e).slice(0, 160) }); asked again`;
      // A push GitHub has not caught up with is seconds; past two minutes the backstop asks.
      releaseRunnerKick(entry.tries < 8 ? 15_000 : RELEASE_RUNNER_BACKSTOP_MS);
    }
  } else if (decision.act === 'drop' || decision.act === 'skip') {
    Object.assign(entry, { state: decision.act === 'drop' ? 'dropped' : 'skipped', why: decision.why });
    releaseRunnerBegin(state, {
      state: entry.state, version: entry.version, sha: entry.sha, workspace: entry.workspace, why: decision.why, finishedAt: now,
    });
    console.log(`[dev-api] release runner: ${ entry.sha.slice(0, 12) } ${ entry.state }: ${ decision.why }`);
  } else if (decision.act === 'wait') {
    entry.why = decision.why;
    releaseRunnerKick(30_000);
  } else if (decision.act === 'start') {
    await releaseRunnerStart(state, entry);
    releaseRunnerKick(RELEASE_RUNNER_FOLLOW_MS);
  }
  releaseRunnerSave(state);
}

/** Take the lock and make the Job; a Job that cannot be made lets the lock go again and says why. */
async function releaseRunnerStart(state, entry) {
  const namespace = `dev-${ entry.workspace }`;
  // `owner`: the person the Ship's proof named (P1.6c), recorded when it was shipped. GitHub and the commit's name are theirs.
  const lock = {
    version: entry.version, sha: entry.sha, workspace: entry.workspace, namespace, job: releaseRunnerJobName(entry.version), by: AUTO_HOST, at: new Date().toISOString(), owner: entry.owner || '',
  };

  if (!releaseRunnerLockTake(lock)) {
    return;
  }
  entry.state = 'started';
  entry.why = '';
  releaseRunnerBegin(state, {
    state: 'building', version: lock.version, sha: lock.sha, workspace: lock.workspace, namespace, job: lock.job, step: 'fetch', steps: [], why: 'the Job is being made', startedAt: lock.at, log: '',
  });
  Object.assign(releaseRunnerHeld, { logs: {}, logsFor: '' });
  try {
    // The workspace image first, when there is a packages token: followed by releaseRunnerFollow, which makes the
    // release Job once it is published.
    const imageJob = await releaseRunnerImageStart(lock);

    if (imageJob) {
      releaseRunnerLockWrite({ ...lock, image: { job: imageJob, state: 'publishing' } });
      Object.assign(state.release, { step: 'image', why: 'the workspace image is being published' });

      return;
    }
    await releaseRunnerMakeJob(state, lock, '');
  } catch (e) {
    fs.rmSync(RELEASE_RUNNER_LOCK_FILE, { force: true });
    Object.assign(state.release, { state: 'failed', why: `The Job could not be made: ${ String(e?.message || e).slice(0, 300) }. Nothing was published.`, finishedAt: new Date().toISOString() });
  }
}

/**
 * The release Job's proof (R1; handoffs/r1-release-proof.md): external-services-api enforces the proof on git, so
 * `fetch` and `push` carry one, for the workspace's owner now, naming the Job and ending at its deadline. '' with no
 * key or no Installation, and then enforce refuses the Job, as it did 0.3.909's.
 */
async function releaseRunnerProof(lock) {
  const instance = wsProofKeys ? await k8s(`${ INSTANCES }/${ lock.workspace }`).catch(() => null) : null;

  if (!instance) {
    return '';
  }
  try {
    return proofReleaseMint({
      crypto, keys: wsProofKeys, workspace: lock.workspace, person: String(instance.metadata?.labels?.['dev.rancher.io/owner'] || ''), job: lock.job, seconds: RELEASE_RUNNER_DEADLINE_SECONDS,
    }).proof;
  } catch {
    return '';
  }
}

/** The release Job, made in the workspace's namespace; `image` is the published workspace image, or ''. */
async function releaseRunnerMakeJob(state, lock, image) {
  const job = releaseRunnerJob({
    version:   lock.version,
    sha:       lock.sha,
    workspace: lock.workspace,
    repoUrl:   releaseRunnerHeld.repoUrl || undefined,
    helper:    credentialHelperSource({ service: EXT_SERVICES_URL }),
    gitName:   await secretFromStores('GIT_NAME', lock.owner || '').catch(() => ''),
    gitEmail:  await secretFromStores('GIT_EMAIL', lock.owner || '').catch(() => ''),
    image,
    proof:     await releaseRunnerProof(lock),
  });
  const at = `/apis/batch/v1/namespaces/${ lock.namespace }/jobs`;

  await k8s(at, { method: 'POST', body: JSON.stringify(job) }).catch(async(e) => {
    if (e.status !== 409) {
      throw e;
    }
    // One of this name from before (a branch's test of the same version, a failed try): Jobs are not replaced, so a
    // finished one is deleted first. One still running is not this runner's to stop.
    const old = await k8s(`${ at }/${ lock.job }`);

    if (old?.status?.active) {
      throw failure(409, `${ lock.job } is still running in ${ lock.namespace }, and no lock says whose`);
    }
    await k8s(`${ at }/${ lock.job }?propagationPolicy=Background`, { method: 'DELETE' }).catch(() => {});
    for (let i = 0; i < 30 && await k8s(`${ at }/${ lock.job }`).then(() => true, () => false); i++) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }

    return k8s(at, { method: 'POST', body: JSON.stringify(job) });
  });
  state.release.why = 'the Job is starting';
  console.log(`[dev-api] release runner: ${ lock.version } from ${ lock.sha.slice(0, 12) }: Job ${ lock.job } in ${ lock.namespace }${ image ? `, naming ${ image }` : '' }`);
}

/**
 * Read the locked release's Job: its pod's steps, each step's log (a finished step's once more, then kept), and its
 * outcome. Finished, the lock is let go and the record says how it ended; gone, likewise, once the lock is old enough
 * that the Job should have been there.
 */
async function releaseRunnerFollow(state, lock) {
  const job = await k8s(`/apis/batch/v1/namespaces/${ lock.namespace }/jobs/${ lock.job }`).catch((e) => (e.status === 404 ? null : undefined));

  if (state.release?.job !== lock.job || state.release?.sha !== lock.sha) {
    releaseRunnerBegin(state, {
      state: 'building', version: lock.version, sha: lock.sha, workspace: lock.workspace, namespace: lock.namespace, job: lock.job, step: '', steps: [], why: '', startedAt: lock.at, log: '',
    });
  }
  if (lock.image?.state === 'publishing') {
    await releaseRunnerImageFollow(state, lock);

    return;
  }
  if (job === undefined) {
    releaseRunnerKick(RELEASE_RUNNER_FOLLOW_MS * 3);

    return;
  }
  if (!job) {
    if (!releaseRunnerLockStale(lock)) {
      releaseRunnerKick(RELEASE_RUNNER_FOLLOW_MS);

      return;
    }
    fs.rmSync(RELEASE_RUNNER_LOCK_FILE, { force: true });
    Object.assign(state.release, { state: 'failed', why: `Job ${ lock.job } is gone from ${ lock.namespace } (the workspace deleted, or the Job by hand): nothing was published.`, finishedAt: new Date().toISOString() });

    return;
  }
  const pods = await k8s(`/api/v1/namespaces/${ lock.namespace }/pods?labelSelector=${ encodeURIComponent(`job-name=${ lock.job }`) }`).catch(() => null);
  const pod = (pods?.items || []).sort((a, b) => String(b.metadata?.creationTimestamp).localeCompare(String(a.metadata?.creationTimestamp)))[0] || null;
  const steps = releaseRunnerSteps(pod);

  if (pod && releaseRunnerHeld.logsFor !== pod.metadata.name) {
    Object.assign(releaseRunnerHeld, { logs: {}, logsFor: pod.metadata.name });
  }
  for (const step of steps) {
    if (!pod || step.state === 'waiting' || releaseRunnerHeld.logs[step.name]?.final) {
      continue;
    }
    const text = await k8sText(`/api/v1/namespaces/${ lock.namespace }/pods/${ pod.metadata.name }/log?container=${ step.name }&tailLines=400`).catch(() => null);

    if (text !== null) {
      releaseRunnerHeld.logs[step.name] = { text, final: step.state !== 'running' };
    }
  }
  const log = releaseRunnerLog(Object.fromEntries(Object.entries(releaseRunnerHeld.logs).map(([name, l]) => [name, l.text])));
  const { outcome, why } = releaseRunnerOutcome(job, steps, log.text);
  const current = steps.find((s) => s.state === 'running') || [...steps].reverse().find((s) => s.state !== 'waiting');

  Object.assign(state.release, {
    steps, step: current?.name || '', log: log.text, logCut: log.cut,
  });
  if (outcome === 'running') {
    Object.assign(state.release, { state: 'building', why: current ? `${ current.name }: ${ current.state }` : 'waiting for its pod' });
    releaseRunnerKick(RELEASE_RUNNER_FOLLOW_MS);

    return;
  }
  fs.rmSync(RELEASE_RUNNER_LOCK_FILE, { force: true });
  Object.assign(state.release, { state: outcome === 'succeeded' ? 'published' : 'failed', why: outcome === 'succeeded' ? 'charts is pushed; waiting for dev-extension-repo to list it' : why, finishedAt: new Date().toISOString() });
  console.log(`[dev-api] release runner: ${ lock.version } ${ state.release.state }${ why ? `: ${ why }` : '' }`);
  releaseRunnerKick(outcome === 'succeeded' ? 5_000 : 0);
}

/** GET /live's `release`, in every process: the holder's record off the disk, the lock, and the index as last read. */
async function releaseRunnerAnswer() {
  return releaseRunnerView({ state: releaseRunnerLoad(), lock: releaseRunnerRead(RELEASE_RUNNER_LOCK_FILE), index: await releaseRunnerIndex() });
}

/**
 * POST /live/shipped {sha}: the experiment's agent has pushed main (the `ship` template's last step). Taken from the
 * slot's own workspace only, then looked at once or twice, so the answer says what the runner will do with it.
 */
async function releaseRunnerShipped(body, req) {
  const sha = String(body?.sha || '').trim().toLowerCase();
  const workspace = req?.devCaller ? '' : (await callerOf(req)).workspace;
  const refused = releaseRunnerShippedRefusal({ sha, binding: await liveSlotBound(), callerWorkspace: workspace });

  if (refused) {
    throw failure(refused.status, refused.message);
  }
  const taken = releaseRunnerTake(releaseRunnerLoad(), { sha, workspace, at: new Date().toISOString() });

  // Whose release it is (F44.1): `lte-live`'s `dev.rancher.io/owner` label (verified administrator), so two
  // administrators with different GIT_NAME/GIT_EMAIL always author releases as `lte-live`'s owner. Falls back
  // to the command proof's actor only if `lte-live` has no owner label.
  if (taken.added) {
    const slotInstance = await installationNamed(workspace).catch(() => null);
    const slotOwner = String(slotInstance?.metadata?.labels?.['dev.rancher.io/owner'] || '');
    const slotUserId = slotOwner ? personIdOf(slotOwner) : '';
    const slotOwnerOk = !!slotUserId && await callerClass.adminOf({ user: slotUserId, groups: ['system:authenticated', 'system:cattle:authenticated'] }).catch(() => false) === true;

    taken.entry.owner = slotOwnerOk ? slotOwner : String((await personOf(req))?.owner || '');
  }

  try {
    if (!body?.fullTests && String(RELEASE_ROOT).startsWith('/dev-workspaces/') && fs.existsSync(RELEASE_RUNNER_YARN_CACHE)) {
      const cacheDir = path.join(RELEASE_RUNNER_YARN_CACHE, '.release-cache');

      fs.mkdirSync(cacheDir, { recursive: true });
      fs.writeFileSync(path.join(cacheDir, `tested-${ sha }`), `${ new Date().toISOString() }\n`);
    }
  } catch {}
  releaseRunnerSave(taken.state);
  console.log(`[dev-api] release runner: ${ workspace } shipped ${ sha.slice(0, 12) }${ taken.added ? '' : ' (again)' }`);
  const until = Date.now() + 20_000;

  for (let i = 0; i < 3 && Date.now() < until; i++) {
    await Promise.race([releaseRunnerPass(), new Promise((resolve) => setTimeout(resolve, Math.max(0, until - Date.now())))]);
    const entry = releaseRunnerLoad().shipped.find((e) => e.sha === sha);

    if (!entry || entry.state !== 'pending' || entry.why) {
      break;
    }
  }
  const release = await releaseRunnerAnswer();

  return { release, note: releaseRunnerNote(release, sha) };
}

// -- The workspace image (multi-user P1.12b's publication; decision 8 a, D13, spec N5) -------------------------
//
// Published before the release Job by a Job in dev-system (release-runner.mjs, releaseRunnerImageJob), which alone
// reads the packages token, from its Secret. dev-api only looks whether that Secret is there, by its metadata.

/**
 * The image Job made, by name, or '' when there is none to make: no packages token, no extensionRepo, a sha not on
 * main (the package is public; the release Job refuses such a sha anyway, at its end), or a source from before the
 * image's two files. Each '' is said in the log.
 */
async function releaseRunnerImageStart(lock) {
  const say = (why) => {
    console.log(`[dev-api] release runner: ${ lock.version }: no workspace image is published: ${ why }`);

    return '';
  };
  const secret = await k8s(`/api/v1/namespaces/${ RELEASE_RUNNER_IMAGE_NAMESPACE }/secrets/${ RELEASE_RUNNER_IMAGE_SECRET }`, { headers: { accept: 'application/json;as=PartialObjectMetadata;g=meta.k8s.io;v=v1' } }).catch((e) => (e.status === 404 ? null : Promise.reject(e)));

  if (!secret) {
    return say(`dev-system has no ${ RELEASE_RUNNER_IMAGE_SECRET } Secret`);
  }
  const repo = releaseRunnerRepo();

  if (!releaseRunnerImageRepo(repo)) {
    return say('extensionRepo names no owner a package can be under');
  }
  const compare = await githubRaw(`/repos/${ repo }/compare/main...${ lock.sha }`, 'application/vnd.github+json', { owner: lock.owner }).then((r) => r.json()).catch(() => null);

  if (!['behind', 'identical'].includes(compare?.status)) {
    return say(`${ lock.sha.slice(0, 12) } is not on main (${ compare?.status || 'GitHub did not say' })`);
  }
  const files = {};

  for (const [key, file] of Object.entries(RELEASE_RUNNER_IMAGE_FILES)) {
    const text = await githubRaw(`/repos/${ repo }/contents/${ file }?ref=${ lock.sha }`, 'application/vnd.github.raw', { owner: lock.owner }).then((r) => r.text()).catch(() => null);

    if (text === null) {
      return say(`${ lock.sha.slice(0, 12) } has no ${ file }`);
    }
    files[key] = text;
  }
  const job = releaseRunnerImageJob({
    version: lock.version, sha: lock.sha, namespace: RELEASE_RUNNER_IMAGE_NAMESPACE, image: releaseRunnerImageRepo(repo),
  });
  const name = job.metadata.name;
  const jobs = `/apis/batch/v1/namespaces/${ RELEASE_RUNNER_IMAGE_NAMESPACE }/jobs`;
  const maps = `/api/v1/namespaces/${ RELEASE_RUNNER_IMAGE_NAMESPACE }/configmaps`;
  const old = await k8s(`${ jobs }/${ name }`).catch(() => null);

  if (old?.status?.active) {
    throw failure(409, `${ name } is still running in ${ RELEASE_RUNNER_IMAGE_NAMESPACE }, and no lock says whose`);
  }
  if (old) {
    await k8s(`${ jobs }/${ name }?propagationPolicy=Background`, { method: 'DELETE' }).catch(() => {});
    for (let i = 0; i < 30 && await k8s(`${ jobs }/${ name }`).then(() => true, () => false); i++) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  await k8s(`${ maps }/${ name }`, { method: 'DELETE' }).catch(() => {});
  const made = await k8s(jobs, { method: 'POST', body: JSON.stringify(job) });

  // Its files, owned by the Job so they go with it; its pod waits for them to mount.
  await k8s(maps, {
    method: 'POST',
    body:   JSON.stringify({
      apiVersion: 'v1',
      kind:       'ConfigMap',
      metadata:   {
        name, namespace: RELEASE_RUNNER_IMAGE_NAMESPACE, labels: job.metadata.labels, ownerReferences: [{ apiVersion: 'batch/v1', kind: 'Job', name, uid: made.metadata.uid }],
      },
      data: files,
    }),
  });
  console.log(`[dev-api] release runner: ${ lock.version }: publishing the workspace image from ${ lock.sha.slice(0, 12) }: Job ${ name } in ${ RELEASE_RUNNER_IMAGE_NAMESPACE }`);

  return name;
}

/**
 * The image Job, followed: running, look again; failed, the release fails with its reason and nothing is published;
 * done, the image it names goes into the lock and the release Job is made with it.
 */
async function releaseRunnerImageFollow(state, lock) {
  const name = lock.image.job;
  const job = await k8s(`/apis/batch/v1/namespaces/${ RELEASE_RUNNER_IMAGE_NAMESPACE }/jobs/${ name }`).catch((e) => (e.status === 404 ? null : undefined));

  Object.assign(state.release, { step: 'image', steps: [] });
  if (job === undefined) {
    releaseRunnerKick(RELEASE_RUNNER_FOLLOW_MS * 3);

    return;
  }
  const failedJob = !job || Number(job.status?.failed) > 0 || (job.status?.conditions || []).some((c) => c.type === 'Failed' && c.status === 'True');

  if (!failedJob && !(Number(job.status?.succeeded) > 0)) {
    state.release.why = 'image: publishing the workspace image';
    releaseRunnerKick(5_000);

    return;
  }
  const pods = await k8s(`/api/v1/namespaces/${ RELEASE_RUNNER_IMAGE_NAMESPACE }/pods?labelSelector=${ encodeURIComponent(`job-name=${ name }`) }`).catch(() => null);
  const pod = (pods?.items || [])[0];
  const log = pod ? await k8sText(`/api/v1/namespaces/${ RELEASE_RUNNER_IMAGE_NAMESPACE }/pods/${ pod.metadata.name }/log?container=image&tailLines=200`).catch(() => '') : '';
  const image = failedJob ? null : releaseRunnerImageOf(log);

  state.release.log = String(log || '').split('\n').filter((l) => l.startsWith('[release] ')).slice(-20).join('\n');
  if (!image) {
    const why = (String(log || '').match(/^\[release\] FAILED: (.*)$/m) || [])[1] || (job ? 'its Job ended without naming an image' : 'its Job is gone');

    fs.rmSync(RELEASE_RUNNER_LOCK_FILE, { force: true });
    Object.assign(state.release, { state: 'failed', why: `The workspace image could not be published: ${ why.slice(0, 300) }`, finishedAt: new Date().toISOString() });
    console.log(`[dev-api] release runner: ${ lock.version } failed: the workspace image: ${ why }`);

    return;
  }
  const next = { ...lock, at: new Date().toISOString(), image: { ...lock.image, state: 'published', ref: image.ref, pushed: image.pushed } };

  releaseRunnerLockWrite(next);
  state.release.image = { ref: image.ref, pushed: image.pushed };
  try {
    await releaseRunnerMakeJob(state, next, image.ref);
  } catch (e) {
    fs.rmSync(RELEASE_RUNNER_LOCK_FILE, { force: true });
    Object.assign(state.release, { state: 'failed', why: `The Job could not be made: ${ String(e?.message || e).slice(0, 300) }. Nothing was published.`, finishedAt: new Date().toISOString() });

    return;
  }
  releaseRunnerKick(RELEASE_RUNNER_FOLLOW_MS);
}

/** The lock rewritten whole by a rename, once it is held: the image phase adds what it published. */
function releaseRunnerLockWrite(lock) {
  const tmp = `${ RELEASE_RUNNER_LOCK_FILE }.${ process.pid }.tmp`;

  fs.writeFileSync(tmp, JSON.stringify(lock));
  fs.renameSync(tmp, RELEASE_RUNNER_LOCK_FILE);
}

// -- HTTP ------------------------------------------------------------------------------------

/**
 * A body, or the one range of it the request asked for (ranges.mjs), with `Accept-Ranges` either
 * way: what a video player needs before it will seek. `read(start, end)` writes those bytes,
 * inclusive, and ends the response.
 */
function sendBytes(req, res, headers, size, read) {
  const all = { ...headers, 'accept-ranges': 'bytes' };
  const range = byteRange(req.headers.range, size);

  if (range === 'unsatisfiable') {
    res.writeHead(416, { ...all, 'content-range': `bytes */${ size }` });

    return res.end();
  }
  if (range) {
    res.writeHead(206, { ...all, 'content-length': range.end - range.start + 1, 'content-range': `bytes ${ range.start }-${ range.end }/${ size }` });

    return read(range.start, range.end);
  }
  res.writeHead(200, { ...all, 'content-length': size });

  return size > 0 ? read(0, size - 1) : res.end();
}

function send(res, status, body) {
  const text = JSON.stringify(body);

  res.writeHead(status, {
    'content-type': 'application/json', 'content-length': Buffer.byteLength(text), 'access-control-allow-origin': '*',
  });
  res.end(text);
}

function readBody(req) {
  // A route of ROUTES_TEXT's takes any body that is not said to be JSON as `{ text }`.
  const parse = (text) => (req.devText && !/json/i.test(String(req.headers?.['content-type'] || '')) ? { text } : (text ? JSON.parse(text) : {}));

  // A write read to be passed on, then served here once this process took the lease (holderWrite).
  if (req.devBody) {
    return new Promise((resolve, reject) => {
      try {
        resolve(parse(req.devBody.toString('utf8')));
      } catch {
        reject(new Error('The body is not JSON.'));
      }
    });
  }

  return new Promise((resolve, reject) => {
    let body = '';

    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      try {
        resolve(parse(body));
      } catch {
        reject(new Error('The body is not JSON.'));
      }
    });
    req.on('error', reject);
  });
}

/** The handlers whose body is text (P2.11: a layout is YAML, sent as `curl --data-binary` sends a file). */
const ROUTES_TEXT = new WeakSet();

function routeText(handler) {
  ROUTES_TEXT.add(handler);

  return handler;
}

// -- Conversations ---------------------------------------------------------------------------
//
// What the browser could only ask while a tab was open, asked here instead. Every read of a
// conversation's state used to be an exec issued BY THE BROWSER (conversations.ts, through
// podExecOnce), so with no tab open nothing observed anything: an agent could finish at four in
// the morning and the only record of it was a hook file nobody would read until somebody loaded
// a page.
//
// Which conversations exist and what each is doing is agents-api's to say (seed/agent/state-api.mjs,
// reached over HTTP: agents-api.mjs): it lists them in the agent pod, the only place a pane's
// liveness can be asked, and computes each one's state with the one copy of the rules. This keeps
// what only a watcher that never stops can: the history. Each conversation's counters, the `gone`
// it leaves when it ends, and what it last said, in the `dev-conversations` document.
//
// agents-api's change stream brings a state change within a few seconds; the hook's doorbell
// asks for a list read after it rang; and the whole list is read every minute whatever the stream
// is doing (AGENTS_LISTING_FLOOR_MS). The agent pod's /workspace is mounted read-only at AGENT_ROOT,
// and read on demand for a conversation's own event log and for what it last said.

// The agent pod, which lives in `dev-agents` as `agent` (pod.ts); `AGENT_NAMESPACE`/`AGENT_APP` in the
// environment override both.
const AGENT_NAMESPACE = process.env.AGENT_NAMESPACE || 'dev-agents';
const AGENT_APP = process.env.AGENT_APP || 'agent';
const AGENT_CONTAINER = process.env.AGENT_CONTAINER || 'agent';
/** Where the agent pod's conversations are, as this pod sees them. See AGENT_ROOT. */
const AGENT_SESSIONS = `${ AGENT_ROOT }/sessions`;

const CONVERSATIONS_DOC = process.env.DEV_CONVERSATIONS_MAP || 'dev-conversations';
const CONVERSATIONS_KEY = 'conversations.json';
const CONVERSATION_LABELS = { 'dev.rancher.io/kind': 'conversations' };

/**
 * Past this with no listing at all, the loop has stopped and the states are history: two and a half
 * floors, since the floor reads whether or not the stream is bringing anything.
 */
const STALE_MS = 150_000;

/**
 * How long a conversation is kept after its directory has gone.
 *
 * Not dropped the moment it disappears, because disappearing is itself the news: a reader waiting
 * for a conversation to move, and told nothing, waits for ever. `sessions.sh end` removes
 * the directory as well as the session, so this is the only record that it ever existed.
 */
const GONE_TTL_MS = 6 * 3600_000;

/** Entries kept, oldest change dropped first. Five times anything observed; see the doc. */
const ITEM_CAP = 400;
const SAID_MAX = 500;
/** Several turns of transcript. A transcript itself runs to many megabytes. */
const TAIL_BYTES = 128 * 1024;

/** The states that mean it has stopped and the work is a person's again. */
const SETTLED = new Set(['input', 'idle', 'finished']);
const QUESTION_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode']);
/**
 * What a conversation is called: `agent-<n>` or `p-<workspace>-<n>`, each of which may carry
 * where it was started between the base and the ordinal - `p-lte-pr-19630_shell-dialog-vue-l193-2`.
 *
 * The boundary is `_` because a workspace name contains dashes, so `p-foo-bar-2` would
 * otherwise be both "workspace foo at bar" and "workspace foo-bar"; workspace names are
 * Kubernetes object names, so `_` cannot occur in one. conversation-id.mjs is where this is
 * explained and tested. It is spelled again here because this file is one self-contained
 * script in a ConfigMap and can import nothing from the bundle - so when one changes, both do.
 */
// `h-` is a private workspace's (multi-user phase 3, conversation-id.mjs); every route below takes the same three bases.
const CONVERSATION_ID = new RegExp(`^${ CONV_ID_PATTERN }$`);

/** agents-api's list as last heard, by id (agentsListingApply): what a listing folds into the document. */
let agentsHeld = agentsListingEmpty();
/** When this process last asked agents-api for the whole list, answered or not: the floor's clock. */
let listingReadAt = 0;
/** What the next listing reads; see `listingTick`. `pods`: a person's own pod's asks, the same three, by owner (P3.4). */
const listingWants = {
  read: false, fresh: false, ones: new Set(), pods: new Map(),
};
/**
 * Each person's own pod's list as last heard (P3.4, plan 2.5), `{ namespace, held, readAt }` by owner, folded in beside
 * the adopted pod's (agentsHeld). A stopped pod's stays as it was last heard, and lists as resting (agentsListingMerge).
 */
const agentsHeldPods = new Map();
/** The agent pod's name, which the document carries, looked up once for each container agents-api reports. */
let agentPodSeen = { name: '', startedAt: '' };
/** What this process knows about its own looking. In memory: a write per tick to say "nothing
 * happened" is the cost this design exists to avoid, and what a client wants from this is whether
 * THIS process is still looking, which only this process knows. */
let watch = { at: 0, ms: 0, ok: true, detail: '', first: true };
/** One listing at a time, whoever asked. See `once`. */
let ticking = null;
/** The one listing owed after the one in flight, when something asked during it. See `once`. */
let tickingAgain = null;
let noAgentPod = false;
/** A short memo, so a dozen browser tabs polling do not each cost an apiserver read. */
let memo = { at: 0, doc: null };
/**
 * Whether the memo is this process's own document: set by the first listing it folds while holding
 * the lease, which reads the ConfigMap once, and cleared when the lease goes. While it is set the
 * process is the document's one writer (listingTick is lease-gated since step 10), so the memo is
 * the document and nothing reads it back.
 */
let listingDocHeld = false;

const freshDoc = () => ({
  v: 1, epoch: `${ Date.now().toString(36) }${ Math.random().toString(36).slice(2, 6) }`, at: '', pod: '', items: {},
});

/**
 * The document, read rather than cached between ticks - by a process that is not its writer. Since
 * step 10 only the lease holder folds the listing (listingWork), and it keeps the document in memory
 * once it has read it (listingDocHeld); what follows is why the fold stays idempotent all the same.
 *
 * Two watchers exist for a few seconds of every publish: the dev-api Deployment has replicas 1 and
 * no `strategy`, so Kubernetes defaults to RollingUpdate with maxSurge 1, and `ensure` in api.ts is
 * create-if-missing so `strategy: Recreate` cannot be retrofitted to a cluster that already has
 * one. `writeDoc` is a merge-patch with no precondition, so the answer is not to serialise but to
 * be idempotent: both watchers read the same base, both compute the same fold from the same inputs
 * (see `foldOne`), and the clobber is harmless. Caching the document in a module variable is what
 * would make it harmful.
 *
 * A tick passes `true` and reads through the memo. Everything else - the hub's read of
 * `/conversations`, the status tick, a page's GET - is answered from it for as long as the listing
 * floor, because this process is the document's writer: every listing reads it through and every
 * write sets the memo, so between the two the ConfigMap holds what the memo holds. It was two
 * seconds, which was a read of the apiserver for each of the hub's reads of the topic (every five
 * seconds) once every page watched it (step A3): twelve GETs a minute to learn nothing.
 */
async function conversationDoc(force = false) {
  if (!force && memo.doc && ((listingDocHeld && auto.holder) || Date.now() - memo.at < AGENTS_LISTING_FLOOR_MS)) {
    return memo.doc;
  }
  const held = await readDoc(CONVERSATIONS_DOC, CONVERSATIONS_KEY).catch(() => null);
  const doc = held?.items ? held : freshDoc();

  memo = { at: Date.now(), doc };

  return doc;
}

async function writeConversations(doc, changed) {
  // Owners stamped meanwhile (conversationOwnersSet), over a fold that read the document before they were.
  ({ doc, changed } = conversationOwnersMerge(doc, changed));
  memo = { at: Date.now(), doc };
  if (!changed) {
    return;
  }

  await writeDoc(CONVERSATIONS_DOC, CONVERSATIONS_KEY, doc, CONVERSATION_LABELS);
  /*
   * A conversation that started or stopped moves its workspace's stage and dot: the status tick
   * runs now rather than up to 15 s later, and whoever watches the list hears it now rather than
   * on the topic's next 5 s read. Neither did, so an edge the listing caught still reached the
   * page late.
   */
  kickStatusTick();
  hubPublish((p) => p === '/conversations');
}

/**
 * Owners for conversation rows (multi-user phase 2): conversationCreate's stamp and the owners migration's map, merged
 * into the held document and written once. Only the lease holder writes the document, and every write is passed to
 * it, so a process that is not the holder (the lease moved during a run) refuses rather than writing beside it.
 *
 * Each owner is held for CONVERSATION_OWNERS_HOLD_MS and merged into every write of the document meanwhile
 * (writeConversations): a row the listing has not folded in yet gets it when it is, and a fold that read the document
 * before the stamp and writes it back does not take it off again.
 */
const CONVERSATION_OWNERS_HOLD_MS = 10 * 60_000;
const conversationOwnersWaiting = new Map();

function conversationOwnersMerge(held, changed) {
  const now = Date.now();
  let items = null;

  for (const [id, { owner, was, at }] of conversationOwnersWaiting) {
    const row = (items || held?.items || {})[id];

    if (now - at > CONVERSATION_OWNERS_HOLD_MS) {
      conversationOwnersWaiting.delete(id);
    } else if (row && String(row.owner || '') !== owner) {
      items = items || { ...(held.items || {}) };
      items[id] = conversationOwned(row, owner, was);
    }
  }

  return items ? { doc: { ...held, items }, changed: true } : { doc: held, changed };
}

/**
 * A row given `owner`, or with its owner taken off for '' (the owners migration's restore); `was`, the name the owners
 * migration's stamp replaced, is kept beside it for its restore.
 */
function conversationOwned(row, owner, was = '') {
  const rest = { ...row };

  delete rest.owner;
  delete rest.ownerWas;

  return owner ? { ...rest, owner, ...(was ? { ownerWas: was } : {}) } : rest;
}

async function conversationOwnersSet(owners, was = {}) {
  if (!auto.holder) {
    throw failure(503, 'This dev-api process does not hold the lease, so it does not write conversation owners.');
  }
  for (const [id, owner] of Object.entries(owners || {})) {
    conversationOwnersWaiting.set(id, { owner: String(owner || ''), was: String(was[id] || ''), at: Date.now() });
  }
  await writeConversations(await conversationDoc(!listingDocHeld), false);
}

/**
 * Whose each conversation row is (2.6, pm S12): its stamped `owner`; else a workspace's row is its workspace's owner,
 * and a drawer row the agent pod's person's (nobody's before Finish). The list and the guard's `conv` kind
 * both read it. Answers a function of a row, with the Installations and the agent pod's person read once.
 */
async function conversationOwnersOf() {
  const instances = (kubeList('instances') || await k8s(INSTANCES).catch(() => null))?.items || [];
  const byName = new Map(instances.map((i) => [String(i.metadata?.name || ''), String(i.metadata?.labels?.['dev.rancher.io/owner'] || '')]));
  const agentOwner = String((await people.agent().catch(() => null))?.owner || '');

  return (row) => String(row?.owner || (row?.workspace ? byName.get(row.workspace) || '' : agentOwner));
}

/**
 * The running agent pod, or null. `Running` rather than `Ready`: this pod has no probes.
 *
 * Only in its own namespace. It was looked for in Extension Studio's as well while the pod moved out
 * of it; Studio and its namespace were removed on 2026-11-12, so that was a 404 on every lookup, and
 * step 21 of the data-model refactor took it out.
 */
async function agentPod() {
  let missing = false;
  const pods = await k8s(`/api/v1/namespaces/${ AGENT_NAMESPACE }/pods?labelSelector=app%3D${ AGENT_APP }`).catch((e) => {
    if (e.status === 404) {
      missing = true;
    } else {
      watch = { ...watch, ok: false, detail: `the agent pod could not be looked up: ${ e.message || e }` };
    }

    return null;
  });
  const running = (pods?.items || []).find((pod) => pod.status?.phase === 'Running' && !pod.metadata?.deletionTimestamp);

  if (running) {
    return running;
  }

  /*
   * No such namespace, said once.
   *
   * dev-api runs on every cluster a workspace can land on and the agent pod is only ever on
   * `local`, so downstream this is the normal and permanent answer. The three reconcilers above
   * each learned the expensive way that a failure logged every tick, forever, on every downstream
   * cluster is worse than no feature; see `installations`.
   */
  if (missing) {
    noAgentPod = true;
    console.log(`[dev-api] conversations: ${ AGENT_NAMESPACE } is not on this cluster, so there is no agent pod to watch; not asking again.`);
  }

  return null;
}

/*
 * agents-api: the agent pod's state service, over the pod network (see agents-api.mjs).
 *
 * Read by any process, started and replaced only by the one holding the automations lease, so the
 * two dev-api pods of a rollout do not both exec into the agent pod. Its calls are counted with
 * every other fetch, as `http:agents-api.dev-agents.svc`, and its execs as `exec:agents
 * state-api.sh <verb>`: while it is up there should be none.
 */
const agentsApiClient = agentsApiSupervisor({
  url:    process.env.AGENTS_API_URL || AGENTS_API_URL,
  fetch:  (...args) => fetch(...args),
  // A terminal's socket (serveTerminal) or a chat's (serveChat), counted with the rest of what this process calls.
  dial:   (options, kind = 'terminal') => {
    outboundCalls.count(`ws:agents-api ${ kind }`);

    return net.connect(options);
  },
  holder: () => auto.holder,
  log:    (line) => console.log(`[dev-api] agents-api: ${ line }`),
  exec:   async(verb) => {
    const pod = await agentPod();

    if (!pod) {
      throw new Error('the agent pod is not running');
    }

    // `sh`, not the script itself: the seed is a ConfigMap mount with no exec bit.
    return { pod: pod.metadata.name, out: await podExec(pod.metadata.namespace, pod.metadata.name, AGENT_CONTAINER, ['/bin/sh', '/seed/state-api.sh', verb], 20_000) };
  },
});

/**
 * One read of agents-api: the body of its answer, or a 503 that says why there is none. In the pod of whoever the code
 * running now acts for (agentsApiHere): a conversation id means one thing in one pod (P3.4, plan 2.5).
 */
function agentsApi(path, init) {
  return agentsApiHere().call(path, init);
}

/** The running agent pod in a person's own namespace, by the labels its Deployment gives it, or null. */
async function agentPodIn(namespace) {
  const selector = encodeURIComponent(`app=${ AGENT_APP },${ PERSON_POD_KIND.key }=${ PERSON_POD_KIND.value }`);
  const pods = await k8s(`/api/v1/namespaces/${ namespace }/pods?labelSelector=${ selector }`).catch((e) => (e?.status === 404 ? null : Promise.reject(e)));

  return (pods?.items || []).find((pod) => pod.status?.phase === 'Running' && !pod.metadata?.deletionTimestamp) || null;
}

/**
 * The running pod `person` works in (P3.4 / R2 P3.13, plan 2.5), or null: their own `dev-u-<id>/agent`, or the adopted
 * pod only for the person adopted from before (and for a system call with no person).
 */
async function agentPodOf(person) {
  const namespace = agentPodNamespaceOf(person);

  return namespace ? agentPodIn(namespace) : !person || agentPlacesAdopted(person) ? agentPod() : null;
}

/**
 * The namespace of `person`'s own pod, or '' for the adopted pod: theirs once they have a record (P3.3), and the adopted
 * pod for the person adopted from before, and for everyone before Finish, as phase 2 ran them all there.
 */
function agentPodNamespaceOf(person) {
  return person && person.record !== false ? personPodNamespace(person) : '';
}

/**
 * Whether each person's pod is up, by namespace, as personPodLook last saw it (P3.4): a supervisor neither execs into
 * nor asks a pod that is not (agents-api.mjs `running`). Looked at again, in the background, once it is 5 s old,
 * so a start somebody asked for is seen while `patiently` waits for it. One this process has not looked at yet is not
 * up (`guess`) until it has: a dev-api just started once called every pod up, at 0 too (N=45). personPodKnown looks
 * first for a request.
 */
const personPodRunning = new Map();

function personPodRunningNow(namespace) {
  const held = personPodRunning.get(namespace);

  if (!held || Date.now() - held.at > 5_000) {
    personPodRunning.set(namespace, held ? { ...held, at: Date.now() } : { at: Date.now(), running: false, guess: true });
    personPodLook(namespace).catch(() => null);
  }

  return personPodRunning.get(namespace).running;
}

/** `person`'s pod looked at, if this process has not yet, before a request of theirs reads it (N=45): one look at a time. */
const personPodLooking = new Map();

async function personPodKnown(person) {
  const namespace = agentPodNamespaceOf(person);
  const seen = namespace && personPodRunning.get(namespace);

  if (namespace && (!seen || seen.guess)) {
    if (!personPodLooking.has(namespace)) {
      personPodLooking.set(namespace, personPodLook(namespace).catch(() => null).finally(() => personPodLooking.delete(namespace)));
    }
    await personPodLooking.get(namespace);
  }
}

/** Each person's own pod's agents-api: its own URL, token and backoff (agents-api.mjs agentsApiPods). */
const agentsApiOwn = agentsApiPods({
  make: ({ person, namespace, url }) => agentsApiSupervisor({
    url,
    fetch:   (...args) => fetch(...args),
    dial:    (options, kind = 'terminal') => {
      outboundCalls.count(`ws:agents-api ${ kind }`);

      return net.connect(options);
    },
    holder:  () => auto.holder,
    log:     (line) => console.log(`[dev-api] agents-api (${ namespace }): ${ line }`),
    running: () => personPodRunningNow(namespace),
    exec:    async(verb) => {
      const pod = await agentPodIn(namespace);

      if (!pod) {
        throw new Error(`${ person }'s agent pod is not running`);
      }

      return { pod: pod.metadata.name, out: await podExec(namespace, pod.metadata.name, AGENT_CONTAINER, ['/bin/sh', '/seed/state-api.sh', verb], 20_000) };
    },
  }),
});

/**
 * The agents-api `person`'s conversations are in: their own pod's, or the adopted pod's (agentsApiClient) only for the
 * person adopted from before (and for a system call with no person). A route resolves a conversation id here alone
 * (plan 2.5): two pods may each hold an `agent-1`.
 */
function agentsApiFor(person) {
  // A person refused a record (partsPersonOf) is nobody's here, and never lent the adopted pod for want of one (N=44).
  if (person?.refused) {
    throw person.refused;
  }
  const namespace = agentPodNamespaceOf(person);

  if (namespace) {
    return agentsApiOwn.of(person.owner, namespace);
  }
  if (person && !agentPlacesAdopted(person)) {
    throw failure(409, 'Your agent has no pod of its own yet.');
  }

  return agentsApiClient;
}

/** The agents-api of the person the code running now acts for: the request's, else the loop's (partsPerson). */
function agentsApiHere() {
  return agentsApiFor(partsPerson());
}

/**
 * A request's person's agents-api, for a socket or a pass-through, which no route's dispatch reads the person for. Read
 * as a route reads it: someone with no record yet has one made first (N=44), so their first read is of their own pod.
 */
async function agentsApiOf(req) {
  await partsPersonOf(req);
  const person = req.devPerson;

  if (person?.refused) {
    throw person.refused;
  }
  if (!agentPodNamespaceOf(person) && !agentPlacesAdopted(person)) {
    throw failure(409, 'Your agent has no pod of its own yet.');
  }

  return agentsApiFor(person);
}

/**
 * A terminal or chat opened to `person`'s own pod, counted for its idle stop (person-pod.mjs personPodIdle): open now,
 * and when the last one opened or closed. The answer closes it, once.
 */
function personPodStream(person) {
  const userId = agentPodNamespaceOf(person) ? String(person.userId || '') : '';
  let open = !!userId;
  const move = (by) => {
    const held = personPodStreams.get(userId) || { open: 0, at: 0 };

    personPodStreams.set(userId, { open: Math.max(0, held.open + by), at: Date.now() });
  };

  if (open) {
    move(1);
  }

  return () => {
    if (open) {
      open = false;
      move(-1);
    }
  };
}

/**
 * /system/agents-api: the client's own account, after a fresh read when its last answer is over half
 * a minute old, and what the listing holds of its list.
 *
 * Nothing else looks after the service: the listing reads `/conversations` at least every minute in
 * the process holding the lease (see `listingTick`), and that read starts the service, replaces it or
 * learns its token as it needs to; any other call learns the token when it is refused one.
 */
async function agentsApiStatus() {
  const answered = Date.parse(agentsApiClient.report().answeredAt) || 0;

  if (Date.now() - answered > AGENTS_LISTING_FLOOR_MS / 2) {
    await agentsApiClient.call('/conversations').catch(() => {});
  }

  return {
    ...agentsApiClient.report(),
    terminals: { open: terminalsOpen.size, ...terminalTally },
    chats:     { open: chatsOpen.size, ...chatTally },
    listing: {
      rev:           agentsHeld.rev,
      at:            agentsHeld.at,
      podStartedAt:  agentsHeld.podStartedAt,
      conversations: agentsHeld.conversations.size,
      orphans:       agentsHeld.orphans,
      readAt:        listingReadAt ? new Date(listingReadAt).toISOString() : '',
    },
  };
}

/**
 * A page's read of agents-api, passed through: `GET /agents-api/<route>`, for the reads and the one
 * stream named in agents-api.mjs (AGENTS_API_PASS_READS, AGENTS_API_PASS_STREAMS), and 404 for any
 * other route. The browser read these through the apiserver's pods proxy until step A3, with a
 * token it got by exec and a service it started and replaced by exec; dev-api holds the token and
 * supervises the service, so a page needs neither.
 *
 * Who may ask is whoever reaches this service, the same audience as every other route here: the
 * apiserver's service proxy lets a person through, and nothing here asks who they are. The pods
 * proxy this replaces asked the apiserver for `pods/proxy` on the agent pod, which is the gate exec
 * has. Step C, the aggregated API, is where a caller's identity reaches dev-api and this can ask.
 *
 * The answer is agents-api's: its status, its body and its `X-State-Api` version, which the page
 * reads before the status. dev-api's own answers carry no version - this 404, and a 502 when
 * agents-api did not answer - so a page can tell "this service does not serve that route" from
 * "nothing here passes it". A stream goes out as it arrives, nothing held, and ends when the page
 * goes: agents-api runs a watcher's reads for as long as its connection is open.
 */
async function serveAgentsApi(res, url, req) {
  const pass = agentsApiPassRoute(url.pathname);

  if (!pass) {
    return send(res, 404, { error: 'That agents-api route is not passed through.' });
  }

  const gone = new AbortController();

  res.on('close', () => gone.abort());

  // The caller's own pod's (P3.4): a conversation a route names is resolved there alone.
  const own = await agentsApiOf(req).catch((e) => e);

  if (own instanceof Error) {
    return send(res, own.status || 500, { error: own.message });
  }
  const answer = await own.relay(`${ pass.route }${ url.search || '' }`, { stream: pass.stream, signal: gone.signal });

  if (!answer.status) {
    return send(res, 502, { error: `agents-api did not answer (${ answer.code || answer.error || 'no response' })` });
  }

  const headers = {
    'content-type':                answer.type || (pass.stream ? 'text/event-stream' : 'application/json'),
    'cache-control':               'no-store',
    'access-control-allow-origin': '*',
    ...(answer.version ? { 'x-state-api': String(answer.version) } : {}),
  };

  if (!pass.stream || !answer.body) {
    const text = answer.text ?? '';

    res.writeHead(answer.status, { ...headers, 'content-length': Buffer.byteLength(text) });
    res.end(text);

    return;
  }
  // nginx buffers a proxied response by default, which would hold every frame back; see serveEventStream.
  res.writeHead(answer.status, { ...headers, connection: 'keep-alive', 'x-accel-buffering': 'no' });
  Readable.fromWeb(answer.body).on('error', () => res.destroy()).pipe(res);
}

/*
 * A conversation's terminal (refactor step A5b): `GET /conversations/{id}/terminal` as a WebSocket,
 * passed through to agents-api's `/conversations/terminal`, which attaches the conversation's pane
 * under a PTY in the agent pod. The page opened the apiserver's exec subresource into that pod until
 * then; now it opens this, through the same service proxy as every other dev-api route, and nothing
 * of the agent pod is the page's to address.
 *
 * Bytes, not frames. Once both handshakes are done the two sockets are piped to each other as they
 * are: the page's frames are masked, which is what agents-api expects of a client, and agents-api's
 * are not, which is what the page expects of a server, so neither is decoded or re-encoded here, and
 * a keystroke costs this process one read and one write. Nagle is off on both sides, and either side
 * closing ends the other.
 *
 * A refusal is said rather than dropped: the page's upgrade is answered, a Status goes on channel 3,
 * and the socket closes with a code and a reason (terminal-socket.mjs, terminalRefusal) - so the page
 * can show why, and asks again by itself where waiting will mend it: agents-api down, or started
 * before this route (which the supervisor replaces once, as for any route it lacks).
 *
 * Who may open one is whoever reaches this service, the same audience as every other route here. The
 * exec it replaces asked the apiserver for `pods/exec` on the agent pod. Since step C5 the page opens it
 * through ui-aggregator-api, where the apiserver authorizes the person for `get streams/proxy` named
 * `terminal` first, and the gate here checks the claim the aggregator carries (upgradeCaller); C6 is
 * where a socket that claims nobody is refused.
 */
const terminalsOpen = new Set();
const terminalTally = { opened: 0, refused: 0, last: null };

function terminalAccept(input) {
  return crypto.createHash('sha1').update(input).digest('base64');
}

async function serveTerminal(req, socket, head, id, url, segment = '') {
  socket.setNoDelay(true);
  socket.on('error', () => {});
  const key = String(req.headers['sec-websocket-key'] || '');

  if (!key || String(req.headers.upgrade || '').toLowerCase() !== 'websocket') {
    socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');

    return;
  }
  const protocols = terminalProtocols(req.headers['sec-websocket-protocol']);
  // The ask is the path's last segment when the page sent it (socket-ask.mjs): an upgrade's query does not reach here through the proxy.
  const params = socketAskParams(url, segment);
  const ask = params ? terminalAsk(params) : { bad: 'The ask in the path is not one.' };

  if (ask.bad) {
    refuseTerminal(socket, key, protocols[0], { status: 400, error: ask.bad });

    return;
  }
  const query = new URLSearchParams({
    id, mode: ask.mode, cols: String(ask.cols), rows: String(ask.rows),
  });
  // In the caller's own pod (P3.4), and counted while open, so their pod is not stopped under it.
  const person = await personOf(req).catch(() => null);

  await personPodKnown(person);
  const up = await agentsApiFor(person).upgrade(`/conversations/terminal?${ query }`, { protocols });

  // The page went while agents-api was being asked: nothing to pass through to.
  if (socket.destroyed) {
    up.socket?.destroy();

    return;
  }
  if (up.status !== 101) {
    refuseTerminal(socket, key, protocols[0], {
      status: up.status, error: up.status ? up.error || agentsApiReason(up) : up.code || up.error || '', lacking: agentsApiLacking(up),
    });

    return;
  }
  socket.write(handshakeResponse(key, terminalAccept, { 'Sec-WebSocket-Protocol': up.protocol }));
  if (up.head?.length) {
    socket.write(up.head);
  }
  if (head?.length) {
    up.socket.write(head);
  }
  socket.on('close', personPodStream(person));
  relayTerminal(id, socket, up.socket);
}

/** The page's upgrade answered, then why there is no terminal: a Status on channel 3 and a close with its code. */
function refuseTerminal(socket, key, protocol, answer) {
  const refusal = terminalRefusal(answer);

  terminalTally.refused++;
  terminalTally.last = { at: new Date().toISOString(), code: refusal.code, reason: refusal.reason };
  try {
    socket.write(handshakeResponse(key, terminalAccept, { 'Sec-WebSocket-Protocol': protocol || '' }));
    socket.write(channelFrame(protocol === TERMINAL_V4, 3, JSON.stringify(refusal.status)));
    socket.end(closeFrame(refusal.code, refusal.reason));
  } catch {
    socket.destroy();
  }
  setTimeout(() => socket.destroy(), 2_000).unref?.();
}

/** The two sockets piped to each other until either closes, which ends the other. */
function relayTerminal(id, page, upstream) {
  const open = { id, at: Date.now() };
  const over = (other) => () => {
    terminalsOpen.delete(open);
    other.end();
    setTimeout(() => other.destroy(), 2_000).unref?.();
  };

  terminalsOpen.add(open);
  terminalTally.opened++;
  upstream.setNoDelay(true);
  upstream.on('error', () => {});
  page.pipe(upstream);
  upstream.pipe(page);
  page.on('close', over(upstream));
  upstream.on('close', over(page));
}

/*
 * An open chat, pushed (refactor step A5c): `GET /conversations/{id}/chat` as a WebSocket, passed
 * through to agents-api's `/conversations/chat`, which runs the chat's read when what it reads has
 * changed and sends it (chat-socket.mjs says what goes over the socket). The page polled
 * `/agents-api/chat` every 1.5 seconds until then, and this process relayed each poll: about forty
 * requests a minute in from the page and forty out to agents-api, per open chat. Now each is one
 * socket for as long as the chat is open and in front of somebody.
 *
 * Passed through as a terminal is (serveTerminal): the ask checked and rebuilt, the page's socket
 * answered once agents-api has answered dev-api's, and then bytes piped both ways, never decoded
 * here. A refusal is said rather than dropped - a `refused` frame and a close with a code - and the
 * page reads the chat by asking (`/agents-api/chat`) until it opens the push again.
 */
const chatsOpen = new Set();
const chatTally = { opened: 0, refused: 0, last: null };

async function serveChat(req, socket, head, id, url, segment = '') {
  socket.setNoDelay(true);
  socket.on('error', () => {});
  const key = String(req.headers['sec-websocket-key'] || '');

  if (!key || String(req.headers.upgrade || '').toLowerCase() !== 'websocket') {
    socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');

    return;
  }
  // As a terminal's: the ask is the path's last segment, or the query of a caller that reached this directly.
  const params = socketAskParams(url, segment);
  const ask = params ? chatSocketAsk(params) : { bad: 'The ask in the path is not one.' };

  if (ask.bad) {
    refuseChat(socket, key, { status: 400, error: ask.bad });

    return;
  }
  const person = await personOf(req).catch(() => null);

  await personPodKnown(person);
  const up = await agentsApiFor(person).upgrade(`/conversations/chat?id=${ encodeURIComponent(id) }&${ chatSocketQuery(ask) }`, { kind: 'chat' });

  // The page went while agents-api was being asked: nothing to pass through to.
  if (socket.destroyed) {
    up.socket?.destroy();

    return;
  }
  if (up.status !== 101) {
    refuseChat(socket, key, {
      status: up.status, error: up.status ? up.error || agentsApiReason(up) : up.code || up.error || '', lacking: agentsApiLacking(up),
    });

    return;
  }
  socket.write(handshakeResponse(key, terminalAccept));
  if (up.head?.length) {
    socket.write(up.head);
  }
  if (head?.length) {
    up.socket.write(head);
  }
  socket.on('close', personPodStream(person));
  relayChat(id, socket, up.socket);
}

/** The page's upgrade answered, then why there is no push: a `refused` frame and a close with its code. */
function refuseChat(socket, key, answer) {
  const refusal = chatSocketRefusal(answer);

  chatTally.refused++;
  chatTally.last = { at: new Date().toISOString(), code: refusal.code, reason: refusal.reason };
  try {
    socket.write(handshakeResponse(key, terminalAccept));
    socket.write(encodeFrame(OP_TEXT, JSON.stringify(refusal.frame)));
    socket.end(closeFrame(refusal.code, refusal.reason));
  } catch {
    socket.destroy();
  }
  setTimeout(() => socket.destroy(), 2_000).unref?.();
}

/** The two sockets piped to each other until either closes, which ends the other. */
function relayChat(id, page, upstream) {
  const open = { id, at: Date.now() };
  const over = (other) => () => {
    chatsOpen.delete(open);
    other.end();
    setTimeout(() => other.destroy(), 2_000).unref?.();
  };

  chatsOpen.add(open);
  chatTally.opened++;
  upstream.setNoDelay(true);
  upstream.on('error', () => {});
  page.pipe(upstream);
  upstream.pipe(page);
  page.on('close', over(upstream));
  upstream.on('close', over(page));
}

/**
 * One listing: agents-api's list folded into the document.
 *
 * What it reads depends on who asked. `read` (the floor, a reconnect) asks agents-api for its list;
 * `fresh` (a page that has just changed something, a hook too old to say which conversation it
 * rang for) asks for one read after this ask, since the list agents-api last made may predate the
 * state file the hook has just written; `one` (the hook's doorbell) asks for that one conversation,
 * read after the ring; a stream frame asks for none of them, having brought what moved with it.
 * Single-flighted by `once`, so an ask made while a listing runs is answered by the one after it,
 * which reads whatever the asks made meanwhile wanted.
 */
function listingTick({
  read = true, fresh = false, one = '', pod = '',
} = {}) {
  // A person's own pod's ask (P3.4) reads that pod alone; the adopted pod's floor reads every running pod.
  const wants = pod ? listingWants.pods.get(pod) || { read: false, fresh: false, ones: new Set() } : listingWants;

  if (pod) {
    listingWants.pods.set(pod, wants);
  }
  wants.read = wants.read || read;
  wants.fresh = wants.fresh || fresh;
  if (one) {
    wants.ones.add(one);
  }

  return once(listingWork);
}

/** The pod a listing ask is for: '' for the adopted pod, else the owner of `person`'s own (P3.4). */
function listingPodOf(person) {
  return agentPodNamespaceOf(person) ? String(person.owner || '') : '';
}

/** The list `person`'s conversations are in, as last heard: their own pod's, else the adopted pod's (P3.4). */
function agentsHeldFor(person) {
  const pod = listingPodOf(person);

  return pod ? agentsHeldPods.get(pod)?.held || agentsListingEmpty() : agentsHeld;
}

/** A conversation's row as `person` names it (P3.4, plan 2.5): their own pod's, else the adopted pod's, by its id. */
async function conversationRowFor(person, id) {
  return (await conversationDoc())?.items?.[agentsListingKey(id, listingPodOf(person))] || null;
}

/**
 * The row the guard judges a conversation route by (P3.4): in the caller's own pod an id is theirs whether or not its
 * row is listed yet, since the route reaches no other pod; elsewhere the adopted pod's row by its id, as in phase 2.
 */
async function conversationGuardRow(person, id) {
  const pod = listingPodOf(person);
  const own = await conversationRowFor(person, id);

  if (own) {
    return pod ? { ...own, owner: pod } : own;
  }
  // P6.3 (F26.3): look up another person's conversation in the shared listing so its real owner is known to the guard.
  const doc = await conversationDoc().catch(() => null);
  const items = Object.values(doc?.items || {});
  const found = items.find((c) => c?.id === id && c?.owner);

  if (found) {
    return found;
  }

  return pod ? { owner: pod } : null;
}

/** Where a pod's /workspace is, as this pod sees it: the adopted pod's (AGENT_ROOT), or a person's home (P3.4). */
function agentRootOf(pod = '') {
  return pod ? `${ PERSON_RECORD_MOUNTS.users }/${ personIdOf(pod) }` : AGENT_ROOT;
}

// -- Private workspaces (multi-user phase 3, P3.10; private-workspaces.mjs) ----------------------------------------

/** The people whose hooks workspace this process has made or found, so each start asks the cluster once. */
const privateHooksMade = new Set();

/**
 * `person`'s hooks workspace (plan 2.9): its record in their namespace, made when missing. Asked when their pod starts,
 * and before their private workspaces are listed or used, so the adopted person, whose pod nobody starts, has one too.
 * The record only: its tree is made by the pod, as the panes' user, when a conversation first starts in it
 * (state-api.mjs privateTreeMade), since dev-api reads the adopted pod's home read-only (N=41: EROFS, and no record).
 */
async function privateHooksEnsure(person) {
  const userId = String(person?.userId || personIdOf(person?.owner) || '');
  const body = privateWorkspaceBody(userId, PRIVATE_WORKSPACE_HOOKS);

  if (!body || privateHooksMade.has(userId)) {
    return;
  }
  await k8s(`/api/v1/namespaces/${ body.metadata.namespace }/configmaps`, { method: 'POST', body: JSON.stringify(body) })
    .catch((e) => (e?.status === 409 ? null : Promise.reject(e)));
  privateHooksMade.add(userId);
}

/** GET /me/private-workspaces: the caller's own, from their own namespace, whoever the caller is. */
async function privateMine(req) {
  const person = await personHere(req);
  const userId = String(person.userId || personIdOf(person.owner) || '');

  await privateHooksEnsure(person).catch((e) => console.error(`[dev-api] ${ person.owner }: no hooks workspace: ${ e?.message || e }`));
  const listed = await k8s(privateWorkspaceListPath(userId));

  return { workspaces: privateWorkspaceList(listed?.items, userId) };
}

/** That `person` has private workspace `name`, or a 404: a conversation is started only in one of the caller's own. */
async function privateOwn(person, name) {
  const userId = String(person?.userId || personIdOf(person?.owner) || '');

  await privateHooksEnsure(person).catch((e) => console.error(`[dev-api] ${ person?.owner }: no hooks workspace: ${ e?.message || e }`));
  const record = await k8s(`/api/v1/namespaces/${ personIdNamespace(userId) }/configmaps/${ PRIVATE_WORKSPACE_PREFIX }${ name }`)
    .catch((e) => (e?.status === 404 ? null : Promise.reject(e)));

  if (!privateWorkspaceList(record ? [record] : [], userId).length) {
    throw failure(404, `You have no private workspace called ${ name }.`);
  }
}

/**
 * Each person's own pod's list (P3.4, plan 2.5): every person's with the adopted pod's floor, and one pod's on its own
 * doorbell, each into its own held list. A stopped pod is never asked: personPodTick says which run, and its supervisor
 * asks nothing while one does not. A read that fails leaves the last list held.
 */
async function personPodListings(read, pods) {
  const asked = new Map(pods);

  if (read) {
    for (const person of (await people.people().catch(() => null)) || []) {
      const namespace = agentPodNamespaceOf(person);

      if (namespace && personPodRunning.get(namespace)?.running === true && !asked.has(person.owner)) {
        asked.set(person.owner, { read: true, fresh: false, ones: new Set() });
      }
    }
  }
  for (const [owner, wants] of asked) {
    const person = await people.byOwner(owner).catch(() => null);
    const namespace = agentPodNamespaceOf(person);

    if (!namespace) {
      continue;
    }
    const client = agentsApiOwn.of(owner, namespace);
    const had = agentsHeldPods.get(owner) || { namespace, held: agentsListingEmpty(), readAt: 0 };
    let fresh = wants.fresh || (!had.held.rev && wants.ones.size > 0);

    for (const id of wants.read || fresh ? [] : wants.ones) {
      const one = await client.call(`/conversations/one?id=${ encodeURIComponent(id) }`).catch(() => null);

      if (!one?.ok) {
        fresh = true;
        break;
      }
      had.held = agentsListingOne(had.held, one).held;
    }
    if (wants.read || fresh) {
      const answer = await client.call(fresh ? '/conversations/now' : '/conversations').catch(() => null);

      if (answer?.ok) {
        had.held = agentsListingApply(had.held, { ...answer, full: true }).held;
        had.readAt = Date.now();
      }
    }
    agentsHeldPods.set(owner, { ...had, namespace });
  }
}

/** Every pod's list as one, for the fold (agents-listing.mjs agentsListingMerge): the adopted pod's, then each person's. */
function listingPods() {
  return [
    {
      owner: '', held: agentsHeld, running: true, adopted: true,
    },
    ...[...agentsHeldPods].map(([owner, { namespace, held }]) => ({ owner, held, running: !personPodDown(namespace) })),
  ];
}

/**
 * Whether a person's own pod's list is unheard by this process (P3.4): '' when it is held, `stopped` when the pod is
 * known to be stopped, else `unknown`. Their rows are then not gone: nobody has said so.
 */
function listingUnheard(pod) {
  if (agentsHeldPods.get(pod)?.held.rev) {
    return '';
  }

  return personPodDown(personIdNamespace(personIdOf(pod))) ? 'stopped' : 'unknown';
}

/** Whether a person's pod was seen not up: one not looked at yet is not known to be (N=45's `guess`). */
function personPodDown(namespace) {
  const seen = personPodRunning.get(namespace);

  return !!seen && !seen.guess && seen.running === false;
}

/**
 * One conversation from agents-api, read after the doorbell rang: its answer, or null when it cannot
 * be had that way - a service older than the route (whose 404 the lease holder's ask replaces it
 * for), a read that failed, no list yet - and the caller reads the whole list after the ring instead.
 */
async function agentsOne(id) {
  const answer = await agentsApiClient.call(`/conversations/one?id=${ encodeURIComponent(id) }`).catch(() => null);

  return answer?.ok ? answer : null;
}

async function listingWork() {
  /*
   * Lease-gated (step 10): the listing folds into a document with one writer, the process holding
   * the automations lease, which reads it once and then keeps it in memory. Two processes listing
   * during a roll each re-read and merge-patched the whole document on every listing to stay
   * idempotent; another process answers /conversations from the ConfigMap the holder writes, and
   * keeps what agents-api's stream says meanwhile, for when the lease comes to it.
   */
  if (noAgentPod || !auto.holder) {
    return;
  }
  const started = Date.now();
  let { read, fresh } = listingWants;
  const ones = [...listingWants.ones];
  const pods = listingWants.pods;

  listingWants.read = false;
  listingWants.fresh = false;
  listingWants.ones.clear();
  listingWants.pods = new Map();
  await personPodListings(read, pods);

  // The doorbell's conversations, each on its own, unless the whole list is being read anyway.
  if (!read && !fresh && ones.length) {
    for (const id of ones) {
      const one = agentsHeld.rev ? await agentsOne(id) : null;

      if (!one) {
        fresh = true;
        break;
      }
      agentsHeld = agentsListingOne(agentsHeld, one).held;
    }
  }

  if (read || fresh) {
    listingReadAt = started;
    let answer;

    try {
      answer = await agentsApiClient.call(fresh ? '/conversations/now' : '/conversations').catch((e) => {
        // A service started before the seed had the route: its list is still the newest there is.
        // The lease holder's ask replaces it (agentsApiDecision), once its backoff allows an exec.
        if (fresh && e.upstream === 404) {
          return agentsApiClient.call('/conversations');
        }
        throw e;
      });
    } catch (e) {
      return listingFailed(String(e?.message || e), started);
    }
    /*
     * Not "no conversations", and nothing is marked gone on it: agents-api answers `ok: false` when
     * its own listing failed or has not run yet, with the last list it had, which is not the truth.
     * The document stands as the last good list left it. There is no exec to fall back on here:
     * that was the second copy of this question, and the supervisor restarts a service that has
     * stopped answering.
     */
    if (!answer?.ok) {
      return listingFailed(`agents-api has no list to give (${ answer?.error || 'it did not say why' })`, started);
    }
    agentsHeld = agentsListingApply(agentsHeld, { ...answer, full: true }).held;
  }

  // A frame that arrived before any list did: there is nothing to fold yet.
  if (!agentsHeld.rev) {
    return;
  }
  await absorb(agentsListingMerge(listingPods()), await agentPodNamed(agentsHeld.podStartedAt), Date.parse(agentsHeld.podStartedAt) || 0, started, listingUnheard);
}

/** A listing that could not read the list: noted, the document left as it is. */
async function listingFailed(detail, started) {
  // Which failure it is: no agent pod on this cluster at all (said once, and nothing is asked again),
  // no pod running, or a pod whose service is not answering, which the lease holder starts again.
  const pod = await agentPod().catch(() => null);

  if (noAgentPod) {
    return;
  }
  note(pod ? `${ detail }; keeping the last snapshot` : 'the agent pod is not running, so the conversations could not be listed', started);
}

/** The agent pod's name, looked up once for each container agents-api reports; '' while it cannot be. */
async function agentPodNamed(startedAt) {
  if (!agentPodSeen.name || agentPodSeen.startedAt !== startedAt) {
    const pod = await agentPod().catch(() => null);

    agentPodSeen = { name: pod?.metadata?.name || '', startedAt };
  }

  return agentPodSeen.name;
}

/**
 * One frame of agents-api's change stream: what moved, folded in now rather than at the next read.
 *
 * A frame that is not `ok` says agents-api's own listing is failing; that is noted and nothing it
 * held is taken back, the same doubt a failed read is. The next good frame folds in even when
 * nothing in it moved, so the note does not outlast the failure by up to a floor.
 */
function agentsFrame(frame) {
  if (noAgentPod) {
    return;
  }
  if (frame?.ok === false) {
    note(`agents-api's listing is failing (${ frame.error || 'it did not say why' }); keeping the last snapshot`, Date.now());

    return;
  }
  const taken = agentsListingApply(agentsHeld, frame);

  agentsHeld = taken.held;
  if (taken.moved || !watch.ok) {
    listingTick({ read: false }).catch((e) => console.error('[dev-api] conversation listing failed:', e.message || e));
  }
}

/**
 * agents-api's change stream, followed for as long as this process runs.
 *
 * Each connection starts with a read: it brings the list up to date across the gap, and it is the
 * call that supervises, so a service that is down is started (by the lease holder) and a token the
 * pod has minted since is learned before the stream is asked for. A stream that ends is opened
 * again soon after one that had been up, and after a doubling wait when each attempt fails; the
 * floor's reads go on meanwhile.
 */
async function followAgents() {
  let retryMs = 0;
  let said = '';

  // Asked once, and patiently: a process from before agents-api said which seed it runs (2026-11-15)
  // answers 404, which is what has the supervisor replace it, as for any route it has outgrown. Not
  // waited for: the listing below goes on meanwhile.
  agentsApiClient.patiently('/seed', () => agentsApiClient.call('/seed'))
    .catch((e) => console.error('[dev-api] agents-api\'s seed could not be asked for:', e.message || e));

  for (;;) {
    await listingTick().catch((e) => console.error('[dev-api] conversation listing failed:', e.message || e));
    if (noAgentPod) {
      return;
    }
    const opened = Date.now();
    const why = await agentsApiClient.follow('/conversations/stream', agentsFrame);
    const lasted = Date.now() - opened;

    retryMs = agentsListingRetry(retryMs, lasted);
    // Said once per spell: a service that is down is one line, not one per attempt.
    if (why !== said || lasted >= AGENTS_LISTING_FLOOR_MS) {
      console.log(`[dev-api] agents-api's change stream ended after ${ Math.round(lasted / 1000) }s: ${ why }. Opening it again in ${ Math.round(retryMs / 1000) }s.`);
      said = why;
    }
    await new Promise((resolve) => setTimeout(resolve, retryMs));
  }
}

/** The floor: the whole list when nothing has read it for a minute, stream or no stream. */
function listingFloor() {
  if (!noAgentPod && agentsListingDue(listingReadAt, Date.now())) {
    listingTick().catch((e) => console.error('[dev-api] conversation listing failed:', e.message || e));
  }
}

/**
 * Fold one observation in, and move a counter where something moved.
 *
 * `stops` and `asks` are the whole of the contract with a client: it holds what they were when it
 * handed work over and compares. So they must move exactly once per turn boundary and never for
 * the clock - `changedAt` and `wroteAgo` change on every tick, and a counter that moved with them
 * would be one no client could ever match.
 *
 * Derived from the stored values rather than incremented in memory, and keyed on the hook's own
 * `at`: two watchers folding the same observation onto the same base reach the same answer, which
 * is what makes the merge-patch clobber during a rollout harmless. The same property is what makes
 * a tick that re-reads an unchanged state file a no-op.
 */
function foldOne(before, seen, state, now) {
  if (!before || before.state === 'gone') {
    return {
      ...seen,
      state,
      was:       '',
      // Adopted, not announced: a conversation seen for the first time has a history this watcher
      // did not observe, and counting it would mean installing this feature credited every
      // conversation in the cluster with a stop it never saw.
      stops:     0,
      asks:      0,
      bornAt:    now,
      changedAt: now,
      hookAt:    seen.at,
    };
  }

  const moved = before.state !== state || before.hookAt !== seen.at || before.alive !== seen.alive;

  if (!moved) {
    return { ...before, ...seen, state, hookAt: seen.at };
  }

  const ended = SETTLED.has(state) && state !== 'input';
  const wasEnded = SETTLED.has(before.state) && before.state !== 'input';

  return {
    ...before,
    ...seen,
    state,
    was:       before.state,
    stops:     before.stops + (ended && !wasEnded ? 1 : 0),
    asks:      before.asks + (state === 'input' && before.state !== 'input' ? 1 : 0),
    changedAt: now,
    hookAt:    seen.at,
  };
}

/**
 * Fold agents-api's list in: `records` is every conversation it holds, each a directory under the
 * agent pod's sessions, with the state it computed. A conversation the document holds that is not
 * among them has ended - its directory gone, as `sessions.sh end` leaves it - and so is `gone`.
 *
 * Since P3.4 the records are every pod's (agentsListingMerge), each under its `key`: its id in the adopted pod and
 * `<id>@<owner>` in a person's own. `unheard(owner)` says a person's pod has no list held here yet ('' when it has):
 * its rows are not gone, and rest when its pod is known to be stopped.
 */
async function absorb(records, pod, podStartedMs, started, unheard = () => '') {
  // Read from the ConfigMap the first time this process folds as the holder, and from memory after.
  const doc = await conversationDoc(!listingDocHeld);

  listingDocHeld = true;
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const items = { ...(doc.items || {}) };
  const seen = new Set();
  const rows = [];
  const ended = [];
  let changed = false;

  for (const record of records) {
    const row = agentsListingRow(record);

    if (!row) {
      continue;
    }
    const key = String(record.key || row.id);
    // The person whose own pod holds it, '' in the adopted pod (agentsListingKey).
    const own = key === row.id ? '' : key.slice(key.indexOf('@') + 1);

    seen.add(key);
    rows.push({ row, key });
    /*
     * The id ended and was handed out again since this row was written: a new conversation, which
     * inherits nothing from the row - not its counters, not its hook stamp - and is adopted, not
     * announced (foldOne with nothing before it). Its `bornAt` moves, which is how a client holding
     * the old one's counters learns they are not this one's.
     */
    const reborn = agentsListingReborn(items[key], record);
    const before = reborn ? null : items[key] || null;
    const state = agentsListingState(record);

    // Doubt rather than news: agents-api has never had a believable state for it - a state file
    // caught mid-rename, a pane whose absence cannot yet be believed. Nothing moves, so nothing
    // anybody put aside comes back on a publish.
    if (!state) {
      continue;
    }

    const gap = watch.first && before && before.hookAt && before.hookAt !== row.at ? hookGap(row.id, before.hookAt, row.at, record.stamped ? row.born : '', `${ agentRootOf(own) }/sessions`) : null;
    // And the firing that ends the gap, where the state shows no edge for the fold to count it by.
    const unseen = agentsListingUnseen(before, row, state);
    const base = gap || unseen.stops || unseen.asks ? {
      ...before,
      stops: before.stops + (gap?.stops || 0) + unseen.stops,
      asks:  before.asks + (gap?.asks || 0) + unseen.asks,
    } : before;
    const next = foldOne(base, row, state, now);

    if (SETTLED.has(state) && (!before || before.state !== state)) {
      // What it last said, read once, here: the browser reading it costs up to five execs, and the
      // transcript is on this mount already.
      Object.assign(next, detailOf(row, agentRootOf(own), `${ agentRootOf(own) }/sessions`));
    }
    changed = changed || !before || next.stops !== before.stops || next.asks !== before.asks ||
      next.state !== before.state || next.alive !== before.alive || next.born !== before.born ||
      // What it was started with, written just after it was made: the chat's pill waits on it.
      JSON.stringify(next.launch || null) !== JSON.stringify(before.launch || null);
    items[key] = next;
  }

  for (const [id, held] of Object.entries(items)) {
    if (held.state === 'gone') {
      if (nowMs - Date.parse(held.changedAt || '') > GONE_TTL_MS) {
        delete items[id];
        changed = true;
      }
      continue;
    }
    if (seen.has(id)) {
      continue;
    }
    // A person's own pod whose list this process has not heard: nothing says it ended. A stopped pod's rest (P3.4).
    const quiet = id.includes('@') ? unheard(id.slice(id.indexOf('@') + 1)) : '';

    if (quiet) {
      if (quiet === 'stopped' && held.alive) {
        items[id] = {
          ...held, alive: false, resting: true, state: held.state === 'none' ? 'none' : 'idle', changedAt: now,
        };
        changed = true;
      }
      continue;
    }
    /*
     * Its directory has gone, which `end` does deliberately - it is what `new` allocates against.
     * News, and it gets an entry of its own rather than simply disappearing: a client holding a card
     * until this conversation moved would otherwise hold it until somebody noticed. The counters
     * stop here; a reused id gets a new `bornAt` and starts again.
     *
     * `end` leaves the hook's state file behind, and agents-api lists such a file as an orphan, not
     * a conversation, so an ended conversation lands here even though its state file is still there.
     */
    items[id] = {
      ...held, state: 'gone', was: held.state, alive: false, changedAt: now, said: '', question: null,
    };
    ended.push(id);
    changed = true;
  }

  // The ceiling, enforced on write. A dropped entry is rediscovered by the next listing with fresh
  // counters, which releases anything held against it - the safe direction.
  const ids = Object.keys(items);

  if (ids.length > ITEM_CAP) {
    for (const id of ids.sort((a, b) => Date.parse(items[a].changedAt || '') - Date.parse(items[b].changedAt || '')).slice(0, ids.length - ITEM_CAP)) {
      delete items[id];
    }
    changed = true;
  }

  watch = {
    at: nowMs, ms: nowMs - started, ok: true, detail: '', first: false,
  };
  await writeConversations({
    ...doc, at: now, pod: pod || doc.pod || '', startedAt: podStartedMs, items,
  }, changed);

  if (ended.length) {
    console.log(`[dev-api] ${ ended.length } conversation(s) gone: ${ ended.slice(0, 12).join(' ') }${ ended.length > 12 ? ' ...' : '' }`);
  }
  for (const { key } of rows) {
    const next = items[key];
    const before = (doc.items || {})[key];
    const again = !!before && !!next && before.bornAt !== next.bornAt && before.state !== 'gone';

    if (next && (!before || before.state !== next.state || again)) {
      console.log(`[dev-api] conversation ${ key }: ${ again ? 'reused, new' : before?.state || 'new' } -> ${ next.state }${ next.note ? ` (${ next.note })` : '' } (stops ${ next.stops }, asks ${ next.asks })`);
    }
  }
}

/**
 * The hook firings a conversation recorded between the last one this watcher saw and the one it is
 * looking at now.
 *
 * For the gap a restart leaves. dev-api is replaced by every publish and the roll takes up to a
 * minute; a turn that both begins and ends inside that minute leaves the document saying `idle`
 * before and the listing saying `idle` after, so the fold sees no transition and the person who was
 * away for all of it is told nothing happened. The hook's own log is the record that survives - it
 * appends every firing to `<id>.events.jsonl` for exactly this kind of question, trimmed at 512
 * KiB - and this pod has that volume mounted already, so reading it costs nothing.
 *
 * Only the two firings that are worth a count: a Stop (the turn ended) and a Notification that is
 * not an idle prompt (it is waiting). Strictly between the two timestamps: the firing that
 * produced the state being folded in is counted by the fold's edge, or by `agentsListingUnseen`
 * where there is no edge (idle before and idle after), and not twice.
 *
 * Once per conversation, on the first tick of a process, and only where the hook has moved since.
 * Zero when the file cannot be read, which includes the case where this pod is on a different node
 * from the agent pod: recovering nothing is the right failure, because these are events that are
 * already over and inventing one is worse than missing one.
 *
 * `bornAt` is the conversation's stamped generation, when it has one: the log of a reused id runs
 * on from the previous conversation's (`sessions.sh end` leaves it, on purpose), and a firing from
 * before it is that conversation's, not this one's.
 */
function hookGap(id, fromAt, toAt, bornAt = '', sessions = AGENT_SESSIONS) {
  // Nothing from before the conversation's generation: a reused id's log starts with the last one's.
  const from = Math.max(Date.parse(fromAt || '') || 0, Date.parse(bornAt || '') || 0);
  const to = Date.parse(toAt || '') || 0;

  if (!from || !to || to <= from) {
    return null;
  }

  const out = { stops: 0, asks: 0 };

  try {
    const lines = fs.readFileSync(`${ sessions }/${ id }.events.jsonl`, 'utf8').split('\n');

    // Backwards, and stopped at the first one old enough: the file holds up to five hundred lines
    // and only its tail can be newer than what the document already recorded.
    for (let n = lines.length - 1; n >= 0; n--) {
      if (!lines[n].trim()) {
        continue;
      }
      let event;

      try {
        event = JSON.parse(lines[n]);
      } catch {
        continue;
      }
      const at = Date.parse(event.at || '') || 0;

      if (at <= from) {
        break;
      }
      if (at >= to) {
        continue;
      }
      // A turn that ended on an API error (a usage limit) ends with StopFailure instead of Stop. Not
      // agy's Stop with background work still running, which it takes up by itself and the listing
      // reads as working (agent-activity.mjs): no turn the person waits on ended there.
      if ((event.event === 'Stop' && !(event.cli === 'agy' && event.fullyIdle === false && !/^(ERROR|USER_CANCELED)$/.test(String(event.reason || '')))) || event.event === 'StopFailure') {
        out.stops++;
      }
      if (hookAsks(event)) {
        out.asks++;
      }
    }
  } catch {
    return null;
  }

  return out.stops || out.asks ? out : null;
}

/**
 * The same file, as the sequence a person can read. See GET /conversations/{id}/events. `bornAt`
 * is the generation of the conversation that holds the id now: a reused id's log starts with the
 * previous conversation's firings, which are not this one's.
 */
function hookEvents(id, limit, bornAt = '', sessions = AGENT_SESSIONS) {
  const want = Math.min(Math.max(1, limit || 50), 200);
  const born = Date.parse(bornAt || '') || 0;

  try {
    const lines = fs.readFileSync(`${ sessions }/${ id }.events.jsonl`, 'utf8').split('\n');
    const out = [];

    for (let n = lines.length - 1; n >= 0 && out.length < want; n--) {
      if (!lines[n].trim()) {
        continue;
      }
      try {
        const event = JSON.parse(lines[n]);

        if (born && !((Date.parse(event.at || '') || 0) >= born)) {
          break;
        }
        out.push({
          event:        String(event.event || ''),
          at:           String(event.at || ''),
          notification: String(event.notification || ''),
          message:      String(event.message || '').slice(0, 500),
          reason:       String(event.reason || ''),
          prompt:       String(event.prompt || '').slice(0, 300),
        });
      } catch { /* a line cut mid-write */ }
    }

    return { mount: true, events: out };
  } catch {
    return { mount: false, events: [] };
  }
}

/**
 * The two things a stopped conversation's card needs that the state file does not carry: what
 * claude last said, and what it is actually asking.
 *
 * Read off the mount, once, when the conversation enters a settled state - not per tick. The hook
 * writes the transcript's absolute path in the pod's own spelling, so `/workspace/...` there is
 * `/agent-workspace/...` here, which also means this never has to guess which project directory it
 * is under: a drawer conversation's is `-workspace-conversations` and a workspace's is
 * `-workspaces-<name>-dashboard`, and `ai_title_of` in sessions.sh only knows the first.
 *
 * The last 128 KiB - several turns - because a transcript runs to many megabytes, and the first
 * line of that is dropped because it was cut in the middle.
 */
function detailOf(row, root = AGENT_ROOT, sessions = AGENT_SESSIONS) {
  const local = row.transcript.startsWith(AGENT_PREFIX) ? `${ root }/${ row.transcript.slice(AGENT_PREFIX.length) }` : '';
  const detail = { said: '', question: null };

  if (!local) {
    return hookAsk(row, detail, sessions);
  }

  const entries = [];

  for (const line of tailLines(local)) {
    try {
      entries.push(JSON.parse(line));
    } catch { /* a line cut mid-write */ }
  }

  // Antigravity's steps: its last reply and the ask_question it waits on (agy-listing.mjs).
  if (entries.some((e) => typeof e?.step_index === 'number' && typeof e?.source === 'string')) {
    return agyListingDetail(entries, SAID_MAX);
  }
  const blocksOf = (e) => {
    const content = e?.message?.content;

    if (typeof content === 'string') {
      return [{ type: 'text', text: content }];
    }

    return Array.isArray(content) ? content : [];
  };
  const answered = new Set();

  // Backwards, and the same rule `pendingQuestion` uses in chat-state.mjs: a question tool with no
  // result yet is pending. A side chain is a subagent's and is not what the conversation waits on.
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];

    if (entry.type === 'user') {
      for (const block of blocksOf(entry)) {
        if (block.type === 'tool_result') {
          answered.add(block.tool_use_id);
        }
      }
      continue;
    }
    if (entry.type !== 'assistant' || entry.isSidechain) {
      continue;
    }
    if (!detail.question) {
      for (const block of blocksOf(entry)) {
        if (block.type !== 'tool_use' || answered.has(block.id)) {
          continue;
        }
        detail.question = QUESTION_TOOLS.has(block.name) ? {
          tool:    block.name,
          header:  String(block.input?.questions?.[0]?.header || (block.name === 'ExitPlanMode' ? 'A plan to approve' : '')).slice(0, 120),
          options: (block.input?.questions?.[0]?.options || []).slice(0, 4).map((o) => String(o?.label || o).slice(0, 80)),
        } : null;
        break;
      }
    }
    if (!detail.said) {
      const text = blocksOf(entry).filter((b) => b.type === 'text').map((b) => String(b.text || '')).join('\n').trim();

      // Not a tag: `latestAgentReport` skips these too - the CLI's own furniture reads as the
      // agent's last word and it is not.
      if (text && !/^</.test(text)) {
        detail.said = text.slice(0, SAID_MAX);
      }
    }
    if (detail.said && detail.question) {
      break;
    }
  }

  return hookAsk(row, detail, sessions);
}

/**
 * The question the conversation waits on, from its hook state when the transcript has none: since
 * Claude Code 2.1.339 a question tool's call reaches the transcript only with its answer, and without
 * this Next up called every waiting question "Permission to give". A subagent's is not the conversation's.
 */
function hookAsk(row, detail, sessions = AGENT_SESSIONS) {
  if (detail.question || !/^[\w.-]+$/.test(String(row?.id || ''))) {
    return detail;
  }
  try {
    const hook = JSON.parse(fs.readFileSync(`${ sessions }/${ row.id }.state.json`, 'utf8'));
    const asked = hook?.permission;
    const up = hook?.event === 'PermissionRequest' || (hook?.event === 'Notification' && hook?.notification === 'permission_prompt');

    if (up && asked && QUESTION_TOOLS.has(asked.tool) && !asked.agent) {
      detail.question = {
        tool:    asked.tool,
        header:  String(asked.input?.questions?.[0]?.header || (asked.tool === 'ExitPlanMode' ? 'A plan to approve' : '')).slice(0, 120),
        options: (asked.input?.questions?.[0]?.options || []).slice(0, 4).map((o) => String(o?.label || o).slice(0, 80)),
      };
    }
  } catch { /* no state file, or one caught mid-write */ }

  return detail;
}

/** The tail of a file as lines, without the first one, which was cut in the middle. */
function tailLines(file, bytes = TAIL_BYTES) {
  let fd = 0;

  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const take = Math.min(size, bytes);
    const buffer = Buffer.alloc(take);

    fs.readSync(fd, buffer, 0, take, size - take);
    const lines = buffer.toString('utf8').split('\n');

    return take < size ? lines.slice(1) : lines;
  } catch {
    return [];
  } finally {
    if (fd) {
      try {
        fs.closeSync(fd);
      } catch { /* already closed */ }
    }
  }
}

/**
 * One listing at a time, whoever asked: the floor, the doorbell, a stream frame.
 *
 * Every one of them writes the same key, and `writeDoc` is a merge-patch with no precondition - so
 * one that read the document before another's write and wrote after it would silently undo a
 * transition. Serialising them inside this process costs nothing and removes the only race this
 * design can actually prevent. The overlap between two processes cannot be prevented, which is
 * what the idempotent fold is for.
 */
function once(work) {
  /*
   * Asked while a listing is running: one more after it, and the answer is that one.
   *
   * Handing back the listing in flight lost edges. A Stop hook rings the doorbell the moment
   * claude stops; if a listing had already read the list before the hook wrote its state file, the
   * doorbell was answered with that stale read and the stop waited for the stream or the floor.
   * The hub's own `watch.again` does the same thing for the same reason. However many ask during
   * one listing, they share the one after it.
   */
  if (ticking) {
    if (!tickingAgain) {
      tickingAgain = ticking.catch(() => {}).then(() => {
        tickingAgain = null;

        return once(work);
      });
    }

    return tickingAgain;
  }
  ticking = work().finally(() => {
    ticking = null;
  });

  return ticking;
}

function note(detail, started) {
  watch = {
    at: Date.now(), ms: Date.now() - started, ok: false, detail, first: watch.first,
  };
  console.error(`[dev-api] conversations: ${ detail }`);
}

/**
 * The freshness a consumer needs, and the two halves of it that must not be confused.
 *
 * `stale` is about the loop: `at` is stamped by every tick whatever happened, so this is "nothing
 * is looking any more", and a client releases everything it was holding on it.
 *
 * `ok`/`detail` are about the last listing only. A read of agents-api that failed, or an answer
 * from it that was not `ok`, changes nothing - the states stand as the listing before it left them,
 * old rather than wrong, with `watchedAt` saying how old. A client must NOT release the cards it is
 * holding on `ok: false`: a busy pod with several working agents is exactly when a read is most
 * likely to time out, and that is the moment releasing everything would be most wrong.
 *
 * `podSettled` is whether the agent container has been up for POD_SETTLE_MS, the window in which
 * a pane that is not there is not yet news; agents-api says when it started.
 *
 * `at: ''` is "has not looked yet", the few seconds after a publish, and is not stale: the counters
 * were read back from the document and are correct.
 */
function freshness() {
  const doc = memo.doc || freshDoc();
  const started = Date.parse(agentsHeld.podStartedAt) || Number(doc.startedAt) || 0;

  return {
    epoch:      doc.epoch || '',
    pod:        doc.pod || '',
    podSettled: !started || Date.now() - started > POD_SETTLE_MS,
    watchedAt:  watch.at ? new Date(watch.at).toISOString() : '',
    ageMs:      watch.at ? Date.now() - watch.at : -1,
    stale:      !!watch.at && Date.now() - watch.at > STALE_MS,
    ok:         watch.ok,
    detail:     watch.detail,
  };
}

/**
 * GET /conversations. For a request, the rows the guard lets its caller read (2.5): their own by conversationOwner,
 * and for an administrator also those nobody owns. Without one (dev-api's own refresh), every row.
 */
async function conversationsAnswer(url, req) {
  const doc = await conversationDoc();
  const workspace = url.searchParams.get('workspace') || '';
  const states = (url.searchParams.get('state') || '').split(',').filter(Boolean);
  const caller = req ? await routeGuard.caller(req).catch(() => null) : null;
  const person = req ? await personOf(req).catch(() => null) : null;
  const mine = new Set([person?.owner, ...(person?.names || [])].filter(Boolean));
  const ownerOf = req ? await conversationOwnersOf() : null;
  const pod = listingPodOf(person);
  // One waiting for its pod's restart is listed so in its owner's list alone (P3.4, plan 2.1).
  const waiting = pod ? await personPodWaitingOf(person) : new Set();
  const memberships = projectMembersState.current;
  const homeDir = person?.userId ? `${ PERSON_RECORD_MOUNTS.users }/${ person.userId }` : '';
  const endedMap = homeDir ? membersReadEnded({ fs, path, homeDir }) : {};
  const wsInstances = memberships ? (kube.list('instances') || []) : [];
  const wsByName = new Map(wsInstances.map((i) => [String(i.metadata?.labels?.[LABEL_WORKSPACE] || i.metadata?.name || ''), i]));
  const [usersRes, records] = req ? await Promise.all([
    meUsers.get().catch(() => null),
    people.people().catch(() => []),
  ]) : [null, []];
  const users = Array.isArray(usersRes) ? usersRes : (usersRes?.items || []);
  const ownerNames = req ? accessPeopleOwnerDisplayNames({ users, records: records || [] }) : new Map();
  const seenIds = new Set();
  const conversations = Object.entries(doc.items || {})
    .map(([key, c]) => {
      const base = waiting.has(c.id) && key === agentsListingKey(c.id, pod) ? { ...c, state: 'waiting' } : c;
      const rowOwner = ownerOf ? ownerOf(base) : String(base.owner || '');
      const withOwner = rowOwner && base.owner !== rowOwner ? { ...base, owner: rowOwner } : base;

      if (mine.has(rowOwner) && endedMap[withOwner.id]) {
        return { ...withOwner, readOnly: true, endedByShare: endedMap[withOwner.id] };
      }

      return withOwner;
    })
    .filter((c) => {
      if (!ownerOf) {
        return true;
      }
      const rowOwner = ownerOf(c);

      if (mine.has(rowOwner) || (!rowOwner && caller?.admin === true)) {
        return true;
      }
      // P6.3 (F26.3, F26.4): include shared workspace conversations as read-only; never another person's drawer conversations.
      if (!c.workspace || isDrawerConversationId(c.id) || !caller || !memberships) {
        return false;
      }
      const inst = wsByName.get(c.workspace);
      const role = inst ? projectMembersCallerRole({ caller, workspace: inst, memberships }) : 'none';

      return role === 'owner' || role === 'collaborator' || role === 'viewer';
    })
    .map((c) => {
      seenIds.add(c.id);
      const rowOwner = ownerOf ? ownerOf(c) : String(c.owner || '');

      if (ownerOf && rowOwner && !mine.has(rowOwner)) {
        return {
          ...c,
          readOnly:         true,
          owner:            rowOwner,
          ownerDisplayName: accessPeopleResolveOwnerDisplayName(rowOwner, { users, map: ownerNames }),
        };
      }

      return c;
    });

  // P6.3 (N2.8): include preserved ended-by-share transcripts from B's home even after their live pane is gone.
  if (person?.owner && endedMap && typeof endedMap === 'object') {
    for (const [id, meta] of Object.entries(endedMap)) {
      if (!id || seenIds.has(id) || !meta || typeof meta !== 'object') {
        continue;
      }
      conversations.push({
        id,
        workspace:    String(meta.workspace || ''),
        owner:        person.owner,
        state:        'ended',
        readOnly:     true,
        changedAt:    String(meta.at || ''),
        endedByShare: meta,
      });
    }
  }
  const filtered = conversations
    .filter((c) => !workspace || c.workspace === workspace)
    .filter((c) => !states.length || states.includes(c.state))
    .sort((a, b) => String(b.changedAt).localeCompare(String(a.changedAt)));

  return { conversations: filtered, ...freshness() };
}

/**
 * `df` on one path, bounded.
 *
 * Its own small helper rather than a general command runner, because this is the only command
 * this file needs to shell out for on a read and a general one would invite more. Killed if it
 * does not answer: `df` blocks indefinitely on a mount whose backing store has gone away, and a
 * resource bar is not worth holding a request open for.
 */
function df(path) {
  return new Promise((resolve, reject) => {
    const child = spawn('df', ['-B1', path], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    let done = false;
    const finish = (fn, v) => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        fn(v);
      }
    };
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch { /* already gone */ }
      finish(reject, new Error('df did not answer'));
    }, 5_000);

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (c) => {
      if (out.length < 8192) {
        out += c;
      }
    });
    child.on('error', (e) => finish(reject, e));
    child.on('close', () => finish(resolve, out));
  });
}

// -- Strata ----------------------------------------------------------------------------------
//
// The notes the Strata page keeps: notes, labels, labelled lines and pictures, in one SQLite file
// per person. The queries are in strata-store.mjs; this is where the file lives and
// how a request reaches it. Opened on the first call rather than at start, so a dev-api nobody
// takes notes on never loads `node:sqlite`, which Node still calls experimental.
//
// Each person's are in their record's `notes` folder (multi-user P2.8): the adopted person's where they always were,
// STRATA_DIR, so their ids are unchanged (M11); anyone else's in their own home. Before person-adopt nobody's are
// read (personHere).
const STRATA_DIR = `${ WORKSPACES_ROOT }/.strata`;
const strataOpening = new Map();

/*
 * Two stores: the person's, and `test`, a file of its own that a tester's browser asks for with
 * `?store=test` (the page adds it when that browser's localStorage says `strata.store=test`). Test
 * notes then never appear on the person's page and are never backed up; the backup reads the
 * person's store alone.
 */
const STRATA_STORES = { '': 'strata.db', test: 'strata-test.db' };

function strataStoreOf(url) {
  const asked = url?.searchParams?.get('store') || '';

  if (!(asked in STRATA_STORES)) {
    throw failure(400, `There is no "${ asked }" store; there is the person's, and test.`);
  }

  return asked;
}

/** The database in a notes folder, held by folder and store: one person's handle is never another's. */
function strataDbAt(dir, store = '') {
  const key = `${ dir }\0${ store }`;

  if (!strataOpening.has(key)) {
    strataOpening.set(key, (async() => {
      const { DatabaseSync } = await import('node:sqlite');

      fs.mkdirSync(dir, { recursive: true });
      const db = new DatabaseSync(path.join(dir, STRATA_STORES[store]));

      strataInit(db);

      return db;
    })().catch((e) => {
      strataOpening.delete(key);
      throw e;
    }));
  }

  return strataOpening.get(key);
}

/** The notes a request reaches, `{ dir, person }`: the caller's own folder (personHere). */
async function strataPlaceOf(req) {
  const person = await personHere(req);
  const dir = people.scope(person)?.path('notes');

  if (!dir) {
    throw failure(503, 'Your record names no notes folder this dev-api can reach.');
  }

  return { dir, person };
}

/** A request's database: the caller's own, in the store it asks for; a write is any method but GET. */
async function strataDb(req, url) {
  const store = strataStoreOf(url);

  return strataDbAt((await strataPlaceOf(req)).dir, store);
}

/** A route handler with the caller's database open: `fn(db, match, url, body)`. */
const withStrata = (fn) => async(m, url, body, req) => fn(await strataDb(req, url), m, url, body);

/*
 * Notes in Markdown, for whatever is not the editor - the agents, mostly. A write may send
 * `markdown` instead of `content` and it is turned into the editor's HTML; a read with
 * `?format=markdown` gets each note's `markdown` beside its `content`. strata-markdown.mjs says
 * what survives the trip.
 */
function strataWithMarkdown(url, notes) {
  if (url.searchParams.get('format') !== 'markdown') {
    return notes;
  }
  const add = (note) => ({ ...note, markdown: strataHtmlToMarkdown(note.content) });

  return Array.isArray(notes) ? notes.map(add) : add(notes);
}

function strataFromMarkdown(body) {
  return typeof body?.markdown === 'string' && body.content === undefined ? { ...body, content: strataMarkdownToHtml(body.markdown) } : body;
}

/**
 * PUT /strata/notes/{id}/table-row (strata-table-row.mjs): one row of a table in the note, found by its
 * key column, for an automation that keeps a table in the person's notes - the page never writes
 * through it. The note is written only when the row changed.
 */
function strataPutTableRow(db, id, body) {
  const cells = body?.cells;

  if (!cells || typeof cells !== 'object' || Array.isArray(cells) || !Object.values(cells).every((v) => typeof v === 'string')) {
    throw failure(400, '`cells` is each column\'s value, by its heading, as a string of inline Markdown.');
  }
  const key = String(body?.key || '');

  if (!key || !(key in cells)) {
    throw failure(400, '`key` names the column, one of `cells`, whose value finds the row.');
  }
  const note = strataNote(db, id);
  const out = strataTableRow(note.content, { key, cells });

  if (!out) {
    throw failure(409, `The note has no table whose header names ${ Object.keys(cells).filter((c) => c !== key).join(', ') || key }.`);
  }
  const changed = out.html !== note.content;

  return { row: out.row, changed, note: changed ? strataUpdateNote(db, id, { content: out.html }) : note };
}

/** A note's lines as a label sees them: each with its `line_key`, its text, and the labels on it now. */
function strataLinesOf(db, id) {
  const note = strataNote(db, id);
  const labels = new Map(strataLabels(db).map((l) => [l.id, l.name]));
  const filed = strataLineLabels(db, id);

  return {
    note_id: id,
    title:   note.title,
    lines:   strataNoteLines(note.content).map((line) => ({
      ...line,
      labels: filed.filter((ll) => ll.line_key === line.line_key).map((ll) => ({ id: ll.id, label_id: ll.label_id, name: labels.get(ll.label_id) || '' })),
    })),
  };
}

/*
 * The daily backup of each person's notes, to the private GitHub repository they chose on the Notes page; none until
 * then. STRATA_BACKUP_REPO stands for a choice only for the adopted person, whose notes it was set for. What is
 * written and how is in strata-backup.mjs; this is when, as whom (the person, with their own token, P2.8), and what is
 * remembered about the last one (backup.json beside the database, written whole or not at all), which the page shows.
 *
 * Checked every quarter of an hour by the process holding the automations lease, for each person, so two pods in a
 * rollout do not both commit; run when a day has passed since the last check, or an hour since
 * one that failed. Nothing happens until somebody has a note or a label, so nobody gets an empty
 * repository for opening the page once.
 */
const STRATA_BACKUP_NAME = 'backup.json';
const STRATA_BACKUP_TICK_MS = 15 * 60_000;
// The backup running for each notes folder, so a person's asked backup joins their scheduled one and nobody else's.
const strataBackingUp = new Map();

function strataBackupState(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, STRATA_BACKUP_NAME), 'utf8'));
  } catch {
    return {};
  }
}

/** backup.json, written beside and renamed over, so a reader never sees half of it. */
function strataBackupWrite(dir, state) {
  const at = path.join(dir, STRATA_BACKUP_NAME);
  const next = `${ at }.${ process.pid }.tmp`;

  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(next, `${ JSON.stringify(state, null, 2) }\n`);
  fs.renameSync(next, at);
}

/** Whether STRATA_BACKUP_REPO is this person's choice: the adopted person's alone. */
function strataBackupEnvFor(person) {
  return person?.adoptedBy === 'person-adopt';
}

/** A git blob id, as GitHub would name the same bytes. */
function gitBlobSha(bytes) {
  return crypto.createHash('sha1').update(`blob ${ bytes.length }\0`).update(bytes).digest('hex');
}

/**
 * Where the notes go: the repository chosen now, else the one chosen before (or STRATA_BACKUP_REPO), else none. There
 * is no default: `<login>/strata` was taken for a new Rancher before anyone chose, and was the repository the person's
 * other Rancher backs up to (the fresh-install test, W3). Notes kept on this Rancher only (`local`) go nowhere.
 */
function strataBackupRepo({ dir, person }, login, chosen = '') {
  const pick = String(chosen || '').trim();

  if (pick) {
    return pick.includes('/') ? pick : (login ? `${ login }/${ pick }` : '');
  }
  const state = strataBackupState(dir);

  return state.local ? '' : (state.repo || '').trim() || (strataBackupEnvFor(person) ? (process.env.STRATA_BACKUP_REPO || '').trim() : '');
}

/**
 * This Rancher's id in its backups: its cluster's kube-system namespace uid, read once; '' when it cannot be read. One
 * for everyone, since it says which Rancher a backup came from, not whose notes it holds.
 */
let strataRancherIdHeld = '';

async function strataRancherId() {
  if (!strataRancherIdHeld) {
    strataRancherIdHeld = String((await k8s('/api/v1/namespaces/kube-system').catch(() => null))?.metadata?.uid || '');
  }

  return strataRancherIdHeld;
}

/** Keep a person's notes on this Rancher only: no repository, and no backup until one is chosen. */
function strataBackupLocal(dir) {
  strataBackupWrite(dir, {
    ...strataBackupState(dir), local: true, repo: '', result: 'local', error: '', checkedAt: new Date().toISOString(),
  });
}

/**
 * Back up one person's notes now (`place`, strataPlaceOf's), or join their backup already running, as them: their
 * token, their repository. Resolves with what their backup.json says after.
 */
function strataBackupNow(place, reason = 'scheduled', chosenRepo = '') {
  const { dir, person } = place;

  if (strataBackingUp.has(dir)) {
    return strataBackingUp.get(dir);
  }
  strataBackingUp.set(dir, people.run(person, async() => {
    const before = strataBackupState(dir);
    const at = new Date().toISOString();
    let next;

    try {
      const rancher = await strataRancherId();
      const backup = strataBackupFiles(await strataDbAt(dir), { rancher });
      const login = chosenRepo || backup.live || before.backedUpAt ? await githubViewer() : '';
      const repo = strataBackupRepo(place, login, chosenRepo);

      // Another Rancher's backup is never written over (W3): checked whenever this Rancher has not backed up there
      // before, which is a repository just chosen, empty or not.
      if (repo && !(before.repo === repo && before.backedUpAt)) {
        const refusal = await strataBackupCheckRepo({ gh: ghAnswer, repo, rancher });

        if (refusal) {
          throw failure(409, refusal);
        }
      }
      // Nothing to back up, unless there was before: then emptying it is a change to commit.
      if (!backup.live && !before.backedUpAt) {
        next = {
          ...before, ...(repo ? { repo, local: false } : {}), checkedAt: at, result: repo ? 'empty' : 'unset', error: ''
        };
      } else {
        if (!repo) {
          throw failure(409, 'No repository is chosen for the notes backup.');
        }
        const result = await strataBackupRun({
          files:   backup.files,
          gh:      ghAnswer,
          hash:    gitBlobSha,
          repo,
          login,
          message: `Back up ${ backup.notes } note${ backup.notes === 1 ? '' : 's' }, ${ backup.labels } label${ backup.labels === 1 ? '' : 's' } and ${ backup.images } picture${ backup.images === 1 ? '' : 's' }`,
        });

        next = {
          ...before,
          repo,
          local:     false,
          checkedAt: at,
          error:     '',
          result:    result.changed ? 'committed' : 'unchanged',
          ...(result.changed ? {
            backedUpAt: at, commit: result.commit, changedFiles: result.uploaded.length + result.removed.length
          } : {}),
          notes:  backup.notes,
          labels: backup.labels,
          images: backup.images,
        };
        console.log(`[dev-api] strata backup (${ reason }): ${ next.result }${ result.changed ? ` ${ result.commit.slice(0, 7) } to ${ repo }` : '' }`);
      }
    } catch (e) {
      next = {
        ...before, checkedAt: at, result: 'failed', error: e.message || String(e)
      };
      console.error(`[dev-api] strata backup (${ reason }${ person?.owner ? `, ${ person.owner }` : '' }) failed:`, next.error);
    }
    strataBackupWrite(dir, next);

    return next;
  }).finally(() => {
    strataBackingUp.delete(dir);
  }));

  return strataBackingUp.get(dir);
}

/** One person's quarter-hourly check: whether their backup is due. */
async function strataBackupDue(person) {
  const dir = people.scope(person)?.path('notes') || '';

  if (!dir || strataBackingUp.has(dir) || !fs.existsSync(path.join(dir, STRATA_STORES[''])) || !fs.existsSync(path.join(dir, STRATA_BACKUP_NAME))) {
    return;
  }
  const state = strataBackupState(dir);
  const last = Date.parse(state.checkedAt || '') || 0;

  // Kept on this Rancher only, or no repository chosen yet: nothing is due (W3).
  if (state.local || !strataBackupRepo({ dir, person }, '')) {
    return;
  }
  // Nothing to back up is looked at again every tick - it costs one local read - so the first
  // note is backed up the day it is written rather than a day after an empty check.
  const wait = state.result === 'empty' ? 0 : state.result === 'failed' ? STRATA_BACKUP_RETRY_MS : STRATA_BACKUP_EVERY_MS;

  if (Date.now() - last >= wait) {
    await strataBackupNow({ dir, person }, 'scheduled');
  }
}

/** The quarter-hourly check, for each person in turn, on the one process that may make their backups. */
let strataTicking = false;

async function strataBackupTick() {
  if (!auto.holder || strataTicking) {
    return;
  }
  strataTicking = true;
  try {
    await people.each(strataBackupDue);
  } finally {
    strataTicking = false;
  }
}

/** What the page shows about a person's backups (`place`): the last one, where to, when the next is due. */
async function strataBackupAnswer(url, place) {
  const state = strataBackupState(place.dir);
  const last = Date.parse(state.checkedAt || '') || 0;
  const login = await githubViewer().catch(() => '');
  // The repository chosen, or '' for none chosen yet and for notes kept here (`local`): never one guessed for them.
  const repo = strataBackupRepo(place, login);
  let repos;

  if (url?.searchParams?.get('repos') === '1' && login) {
    const res = await ghAnswer('GET', '/user/repos?visibility=private&sort=updated&per_page=100').catch(() => null);

    repos = Array.isArray(res?.body) ? res.body.map((r) => r.full_name).filter(Boolean) : [];
  }

  return {
    ...state,
    repo,
    local:   !!state.local,
    login,
    ...(repos ? { repos } : {}),
    running: strataBackingUp.has(place.dir),
    dueAt:   new Date((last || Date.now()) + (state.result === 'failed' ? STRATA_BACKUP_RETRY_MS : last && state.result !== 'empty' ? STRATA_BACKUP_EVERY_MS : 0)).toISOString(),
  };
}

/** Forget an automation's runs and their output on the disk: its route, and its removal (C4b). */
function dropAutoRuns(name) {
  for (const run of autoRuns(name)) {
    if (RUN_ID_RE.test(run.id || '')) {
      fs.rmSync(autoPath('runs', run.id), { recursive: true, force: true });
    }
  }
  fs.rmSync(autoPath('runs', `${ name }.json`), { force: true });
}

/*
 * The routes C4b adds for an automation's definition, which the page used to write through Steve:
 * saved and removed here, naming who wrote it (automation-writes.mjs), and the definitions held here
 * forgotten so the change counts from the next event.
 */
const automationWrites = automationWritesFor({
  k8s,
  namespace:  NAMESPACE,
  failure,
  callerName: callerWriteName,
  dropRuns:   dropAutoRuns,
  forget:     () => {
    auto.defs.at = 0;
  },
  // Only the adopted person's definitions reach the skills repository (P2.9, decision 4), with their token.
  commitSave:   (name, def, who, scope) => (autoAdopted(scope?.person) ? commitAutomationChange({ name, def }) : null),
  commitRemove: (name, scope) => (autoAdopted(scope?.person) ? commitAutomationChange({ name, remove: true }) : null),
});

/**
 * An owner-named automation route's work, as that owner (P2.9): their scope and their state. Someone with no record gets
 * 2.2's 409, since the write would land in dev-system, which is everyone's.
 */
async function autoAs(owner, fn) {
  const person = await people.byOwner(owner);

  if (!person || person.record === false) {
    throw await personUnsaved();
  }

  return people.run(person, async() => {
    autoFresh();

    return fn(people.scope(person));
  });
}

let lastSyncedAutomationsSha = '';

async function commitAutomationChange({ name, def, remove = false }) {
  const result = await automationRepoCommit({
    gh:     ghRest,
    hash:   gitBlobSha,
    repo:   aiSkillsRepoOrRefuse(),
    branch: AI_SKILLS_REF,
    root:   AI_SKILLS_ROOT,
    name,
    def,
    remove,
  });

  if (result?.committed) {
    lastSyncedAutomationsSha = result.sha;
    aiSkillsFiles(true).catch(() => {});
  }

  return result;
}

/** Sync automations from the skills repository into cluster ConfigMaps when main moves. */
async function syncAutomationsFromRepo() {
  // Into the adopted person's definitions alone, as them (P2.9, decision 4): after automation-defs, a definition the
  // repository lacks goes from their namespace, and dev-system's copies stay as they were (pm S10). With nobody to
  // mirror into (the records unread, or no one's before Finish) it waits, rather than write dev-system's as nobody.
  const person = (await people.people().catch(() => null))?.find(autoAdopted);

  if (!person) {
    return;
  }
  // The repository as their token reads it (P2.12). Workbench's own, read because theirs could not be, is not theirs.
  const fresh = await aiSkillsFiles(false, person);

  if (!fresh?.automations?.hasDir || fresh.sha === lastSyncedAutomationsSha || fresh.source === 'built-in') {
    return;
  }
  const plan = await people.run(person, async() => automationRepoMirror({
    repoDefs: fresh.automations.defs, held: await automationDefs(true), writes: automationWrites, scope: people.scope(person),
  }));

  lastSyncedAutomationsSha = fresh.sha;
  if (plan.upsert.length || plan.remove.length) {
    hubPublish((p) => p === '/automations/defs');
    console.log(`[dev-api] automations synced from ${ aiSkillsRepo() }@${ fresh.sha.slice(0, 12) }: ${ plan.upsert.length } updated, ${ plan.remove.length } removed`);
  }
}

/** An Installation by name: the informer's copy when it can say, else the apiserver; null when there is none. */
async function installationNamed(name) {
  const held = kube.get('instances', name);

  return held !== undefined ? held : k8s(`${ INSTANCES }/${ encodeURIComponent(name) }`).catch(() => null);
}

/*
 * Who each caller is, whose each named object is, and what each route lets each caller do (multi-user phase 1,
 * P1.1: caller-class.mjs, object-owner.mjs, route-guard.mjs). Decided before every route, every socket and every
 * hub subscription, and counted on /system/calls as `guard`; refused once the mode enforces, which
 * DEV_API_CALLER_PROOF or devApiCallerProof sets, and route-guard.mjs's default when neither does. dev-api's
 * ClusterRole lets it create SubjectAccessReviews and read Rancher's users; until a page has written that, every
 * administrator check is unknown, and counted as such.
 *
 * Every route in `routes` carries its class last (route-guard.mjs has the grammar): `h` the health check, `p` a
 * person's (with `:<kind><group>` when it names an object), `a` an administrator's, `w` a workspace's or the agent's
 * pod's, `s` another dev-api's. tests/multiuser-p1-route-classes.test.mjs fails for a route without one.
 */
const callerClass = callerClassFor({
  pods: async(ip) => (await k8s(`/api/v1/pods?fieldSelector=${ encodeURIComponent(`status.podIP=${ ip },status.phase!=Succeeded,status.phase!=Failed`) }&limit=5`)).items || [],
  instance: installationNamed,
  tool:     (namespace) => !!kube.get('toolNamespaces', namespace),
  // Only a pod the informer watches can be seen to go; any other is held for its 15 s.
  gone:     (placed) => {
    const held = placed.watched ? kube.get('wsPods', `${ placed.namespace }/${ placed.pod }`) : undefined;

    return held === undefined ? undefined : !held || held.metadata?.uid !== placed.uid;
  },
  peer:     holderPeerAt,
  users:    async() => (await k8s('/apis/management.cattle.io/v3/users')).items || [],
  review:   async(spec) => (await k8s('/apis/authorization.k8s.io/v1/subjectaccessreviews', {
    method: 'POST', body: JSON.stringify({ apiVersion: 'authorization.k8s.io/v1', kind: 'SubjectAccessReview', spec }),
  })).status,
  // The agent pod is the person's whose record names it (P2.7), and nobody's before person-adopt.
  agentPerson:    (placement) => people.agent(String(placement?.userId || '')),
  // Before person-adopt, what a person's route answers instead (P2.15): every caller carries it to the guard.
  finish:         personFinish,
  // A workspace command's proof (P1.6c): signed with dev-proof-key (wsProofKeys, read every minute), for the pod's
  // workspace and its owner now. ext-api's revocations of a replayed ticket's session are its own; a rotation ends
  // every session here too.
  verify:         ({ proof, workspace, owner }) => proofVerify({
    crypto, keys: wsProofKeys, proof, workspace, owner,
  }),
  verifyDownstream: ({ proof }) => callerClassDownstreamVerify({
    crypto, keys: wsDownstreamProofKeys, proof,
  }),
  namespaceObj:   (ns) => k8s(`/api/v1/namespaces/${ ns }`).catch(() => null),
  agentNamespace: AGENT_NAMESPACE,
  agentApp:       AGENT_APP,
  previewApp:     PREVIEW_APP,
  // Using Workbench's API (N=42): a read of dev-api through the aggregator, which Workbench's user ClusterRoles grant.
  workbench:      async() => {
    const group = String((await aggHere()).groupVersion || '').split('/')[0];

    return group ? {
      verb: 'get', group, resource: 'devapis', subresource: 'proxy', namespace: NAMESPACE,
    } : null;
  },
});

const routeGuard = routeGuardFor({
  classify: (req) => callerClass.of({
    person: req.devCaller || null, ip: req.socket?.remoteAddress, hop: req.headers?.[WRITE_FORWARD_HOP], from: req.headers?.[WRITE_FORWARD_FROM], proof: req.headers?.[PROOF_HEADER],
  }),
  // A conversation by conversationOwner (2.6): its row's stamp, else its workspace's, else the agent pod's person's.
  // Since P3.4 an id names a conversation in the caller's own pod, if they have one, which is theirs (plan 2.5).
  objectOf:  objectOwnerFor({
    instance: installationNamed, row: async(id, caller) => conversationGuardRow(caller ? await people.forCaller(caller).catch(() => null) : null, id), agent: async() => (await people.agent())?.owner || '',
  }),
  shareRoleOf: async(caller, object) => {
    if (!object?.workspace || !projectMembersState.current) {
      return '';
    }
    const inst = await installationNamed(object.workspace).catch(() => null);

    if (!inst) {
      return '';
    }

    return projectMembersCallerRole({ caller, workspace: inst, memberships: projectMembersState.current });
  },
  defaultsEditor: callerClass.defaultsOf,
  tables:    () => [handlerRoutes, routes],
  setting:   () => devSettings().devApiCallerProof,
  // A workspace's pod on a person's route without a proof that holds (rev1, Edit 5; P1.6c): its owner and counted in
  // compat and report, nobody in enforce.
  workspaceSetting: () => devSettings().devApiWorkspaceProof,
  // Whether the aggregator serves this cluster's pages, where an unset mode enforces once P1.4 ships: a 503 is an
  // APIService that is there and down, which is no reason to stop guarding.
  local:     async() => [200, 503].includes((await aggHere()).status),
  shape:     shapeOf,
  log:       (line) => console.error(`[dev-api] guard: ${ line }`),
  audit:     (entry) => console.log(`[dev-api] admin-audit ${ JSON.stringify(entry) }`),
});

const migrationHash = (text) => crypto.createHash('sha256').update(text).digest('hex');
const WS_PERSON_READER = { namespace: NAMESPACE, name: 'external-services-api' };

/*
 * node_modules by hard links from the owner's template, done here rather than in the pod (tree-links.mjs, P1.9a),
 * since dev-api mounts every tree and the template and a pod will soon mount only its own tree; and the gate a
 * workspace pod rolls through when its template changes (render-bundles.mjs calls it).
 */
function treeLinksRun(argv, { uid } = {}) {
  return new Promise((resolve) => {
    const child = spawn(argv[0], argv.slice(1), { stdio: ['ignore', 'ignore', 'pipe'], ...(process.getuid?.() === 0 && uid ? { uid, gid: uid } : {}) });
    let stderr = '';

    child.stderr.on('data', (d) => {
      stderr = `${ stderr }${ d }`.slice(-2000);
    });
    child.on('error', (e) => resolve({ code: 1, stderr: String(e?.message || e) }));
    child.on('close', (code) => resolve({ code: code ?? 1, stderr }));
  });
}

/** A tree's owner, its Installation's label ('' for none), and the standing person's: the links' (the relink's, the owner only). */
async function treeLinksOwner(workspace) {
  return String((await installationNamed(workspace))?.metadata?.labels?.['dev.rancher.io/owner'] || '');
}

/** Whose `.shared` itself is: the agent pod's person's, by the record naming it (P2.7), adopted where it always was. */
async function treeLinksStanding() {
  return String((await people.agent())?.owner || '');
}

const treeLinks = treeLinksFor({
  fs,
  path,
  root:     WORKSPACES_ROOT,
  run:      treeLinksRun,
  owner:    treeLinksOwner,
  standing: treeLinksStanding,
});

/** Whether an image is on the node a workspace's pod runs on; when it is not, a Job there pulls it, once. */
async function treeLinksImageReady(workspace, image) {
  const pod = ((await k8s(`/api/v1/namespaces/dev-${ workspace }/pods?labelSelector=${ encodeURIComponent(`${ LABEL_WORKSPACE }=${ workspace }`) }`)).items || [])[0];
  const node = String(pod?.spec?.nodeName || '');

  if (!node) {
    return true;
  }
  // A node dev-api may not read is asked of the pre-pull Job instead, which answers the same question by pulling.
  const names = ((await k8s(`/api/v1/nodes/${ node }`).catch(() => null))?.status?.images || []).flatMap((i) => i.names || []);

  if (names.includes(image) || names.some((n) => image.includes('@') && n.endsWith(`@${ image.split('@')[1] }`))) {
    return true;
  }
  const name = `dev-prepull-${ crypto.createHash('sha1').update(`${ node } ${ image }`).digest('hex').slice(0, 10) }`;
  const jobs = `/apis/batch/v1/namespaces/${ NAMESPACE }/jobs`;
  const job = await k8s(`${ jobs }/${ name }`).catch((e) => (e?.status === 404 ? null : Promise.reject(e)));

  if (job?.status?.succeeded) {
    await k8s(`${ jobs }/${ name }?propagationPolicy=Background`, { method: 'DELETE' }).catch(() => {});

    return true;
  }
  if (!job) {
    await k8s(jobs, {
      method: 'POST',
      body:   JSON.stringify({
        apiVersion: 'batch/v1',
        kind:       'Job',
        metadata:   { name, namespace: NAMESPACE, labels: { 'dev.rancher.io/kind': 'prepull' } },
        spec:       {
          backoffLimit:            2,
          ttlSecondsAfterFinished: 3600,
          template:                {
            spec: {
              nodeName:                     node,
              restartPolicy:                'Never',
              automountServiceAccountToken: false,
              securityContext:              { runAsNonRoot: true, runAsUser: 1000, seccompProfile: { type: 'RuntimeDefault' } },
              containers:                   [{
                name: 'pull', image, command: ['true'], securityContext: { allowPrivilegeEscalation: false, capabilities: { drop: ['ALL'] } },
              }],
            },
          },
        },
      }),
    });
  }

  return false;
}

/** Whether nothing works in a workspace: no conversation open on it, and no command exec-ed into its pod. The roll gate's and the relink's. */
async function treeLinksIdle(workspace) {
  const working = Object.values((await conversationDoc())?.items || {}).filter((row) => row?.workspace === workspace && row.alive && !row.resting);

  if (working.length) {
    return { idle: false, why: `${ working.length } conversation${ working.length === 1 ? '' : 's' } open on it` };
  }
  const target = await wsPodReady(workspace, () => {}, 0, { wake: false }).catch(() => null);
  // Every command exec-ed into the pod is a child of nothing there; PID 1 and this probe are two of them.
  const said = target ? String(await podExec(target.namespace, target.pod, 'workspace', ['/bin/sh', '-c', 'n=0; for s in /proc/[0-9]*/status; do grep -q "^PPid:[[:space:]]*0$" "$s" 2>/dev/null && n=$((n+1)); done; echo $((n-2))'])) : '0';
  const busy = Number(said.trim().split('\n').pop()) || 0;

  return busy > 0 ? { idle: false, why: `${ busy } command${ busy === 1 ? '' : 's' } running in its pod` } : { idle: true };
}

const treeLinksGate = treeLinksGateFor({
  idle:       treeLinksIdle,
  devShell: (workspace) => {
    try {
      return fs.readFileSync(path.join(WORKSPACES_ROOT, workspace, 'bin', 'dev-shell'), { encoding: 'utf8', flag: fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW });
    } catch (e) {
      return e?.code === 'ENOENT' ? null : '';
    }
  },
  relayout:   (workspace) => workspacePrepare(workspace, true),
  imageReady: treeLinksImageReady,
});

/*
 * A person's own defaults written (multi-user P2.11): `PUT /me/<kind>`, the prompts' and the skills' keys, into
 * `dev-u-<id>/defaults` (whole documents, as the cluster's are saved) and `dev-u-<id>/skills` (a key each, laid over the
 * cluster's) once their record has `docs` moved. The old routes stay the administrator's, and mean everyone's default.
 */
async function defaultsOwnWrite(person, name, data) {
  const namespace = personIdNamespace(person.userId);

  await k8sUpsertConfigMap(k8s, {
    namespace,
    name,
    data,
    labels: { 'dev.rancher.io/kind': name, 'dev.rancher.io/owner': person.owner },
  });
  personDefaultsMap(namespace, name).forget();
}

/** Where a `/me/` default is written: the caller's own place; a 409 until person-docs has moved theirs there. */
async function defaultsWhere(req) {
  const person = await personHere(req);

  if (personDefaultsOwn(person)) {
    return person;
  }
  throw await personUnsaved();
}

/** A PUT of the actions' body: `{ actions }`, at most 256 KB. */
function actionsChecked(body) {
  const doc = body?.actions;

  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    throw failure(400, 'Send { actions: { contexts, edited, custom } }.');
  }
  if (JSON.stringify(doc).length > 256 * 1024) {
    throw failure(413, 'The actions are over 256 KB.');
  }

  return doc;
}

/** PUT|DELETE /me/prompts/<key>: the person's own template, or none (`template` null), and the cluster's shows again. */
async function promptMine(req, key, template) {
  if (template !== null && !template.trim()) {
    throw failure(400, 'The prompt is empty.');
  }
  await defaultsOwnWrite(await defaultsWhere(req), PERSON_DEFAULTS_SKILLS, { [`prompt__${ key }`]: template });

  return { ok: true };
}

/**
 * PUT /me/skills/<name> (`{ path?, content }`) and POST /me/skills/<name>/reset (`content` null): the person's own copy
 * of one file of a skill. Text that is what everyone has (the cluster's edit, else what shipped) is no copy at all.
 * Committing stays on /skills/<name>. Their workspaces take it at the next rollout, nobody else's.
 */
async function skillMine(req, name, path, content) {
  if (!SKILL_NAME.test(name)) {
    throw failure(400, 'Not a skill name.');
  }
  if (path !== 'SKILL.md' && !SKILL_FILE.test(path)) {
    throw failure(400, `${ path } is not a file of a skill.`);
  }
  if (content !== null && !content.trim()) {
    throw failure(400, `${ path === 'SKILL.md' ? 'The skill' : path } is empty.`);
  }
  const person = await defaultsWhere(req);
  const cluster = await skillOverrides();
  const everyone = (path === 'SKILL.md' ? cluster.skills[name] : cluster.files[`${ name }/${ path }`]) ?? (await aiSkillsFiles(false, person)).files[`skills/${ name }/${ path }`] ?? '';

  await defaultsOwnWrite(person, PERSON_DEFAULTS_SKILLS, { [overrideKey(name, path)]: content === null || content === everyone ? null : content });
  kickSeedRollout();
  const { skills, files } = await personDefaults.skillOverridesFor(person);

  return {
    ok: true, overridden: path === 'SKILL.md' ? name in skills : `${ name }/${ path }` in files, commit: null, version: await seedVersion(person),
  };
}

/*
 * PATCH /me/secrets (P2.11, pm B2): the caller's own secret store, `{ data: { KEY: value | null } }`, a null or '' value
 * taking the key out. Only a person on the page sends it: the agent pod and a workspace's command, proven or not,
 * would be writing somebody's credentials. It writes where the store is read from (personStoreValue): `dev-u-<id>`
 * once the store is moved, else their store here, and answers the key names, never a value.
 */
const SECRET_KEY = /^[-._a-zA-Z0-9]{1,253}$/;

async function secretsMine(req, body) {
  if ((await routeGuard.caller(req))?.class !== 'person') {
    throw failure(403, 'Only you, on the page, change your own secrets.');
  }
  const data = body?.data;

  if (!data || typeof data !== 'object' || Array.isArray(data) || !Object.keys(data).length) {
    throw failure(400, 'Send { data: { KEY: value or null } }.');
  }
  for (const [key, value] of Object.entries(data)) {
    if (!SECRET_KEY.test(key) || (value !== null && typeof value !== 'string')) {
      throw failure(400, `${ SECRET_KEY.test(key) ? key : 'A key' } is not a secret's key and text, or null.`);
    }
  }
  if (JSON.stringify(data).length > 256 * 1024) {
    throw failure(413, 'The secrets are over 256 KB.');
  }
  const person = await personHere(req);
  const scope = people.scope(person);
  const units = Object.fromEntries(Object.entries(data).map(([key, value]) => [key, value ? Buffer.from(value, 'utf8').toString('base64') : null]));
  let stores;

  if (scope.moved('secrets')) {
    stores = [{ namespace: scope.namespace, name: PERSON_ID_STORE_SECRET }];
  } else {
    // Under their canonical name, or the first other name of theirs a store is under; a key taken out from every one.
    const have = new Set(((await secretStores.get(true)).items || []).map((st) => st.metadata?.name));
    const named = [person.owner, ...(person.names || [])].map((n) => `dev-secrets-${ secretStoreOwnerName(n) }`);
    const into = named.find((n) => have.has(n)) || named[0];

    stores = [into, ...named.filter((n) => n !== into && have.has(n))].map((name) => ({ namespace: NAMESPACE, name }));
  }
  for (const [i, { namespace, name }] of stores.entries()) {
    const put = i ? Object.fromEntries(Object.entries(units).filter(([, v]) => v === null)) : units;

    if (!Object.keys(put).length) {
      continue;
    }
    if (i) {
      await k8s(`/api/v1/namespaces/${ namespace }/secrets/${ name }`, { method: 'PATCH', body: JSON.stringify({ data: put }) });
    } else {
      await k8sUpsertSecret(k8s, {
        namespace,
        name,
        data:   put,
        labels: { [SECRET_KIND_LABEL]: 'secrets', 'dev.rancher.io/owner': person.owner },
      });
    }
  }
  secretStores.forget();
  personStoresHeld.get(scope.namespace)?.forget();
  meNothingHeld.forget();

  return { changed: Object.keys(data), at: new Date().toISOString() };
}

/*
 * My Work's layout per person (P2.11, layout-store.mjs): `/prefs/<owner>/layout` answers `{ layout, source }` and is a hub
 * topic, PUT takes the YAML whole (or `{ layout }` as JSON), DELETE goes back to the cluster's or the default. The guard
 * holds `<owner>` to the caller, as for the rest of `/prefs/<owner>`.
 */
const layoutStore = layoutStoreFor({
  read:   (namespace, name) => k8s(`/api/v1/namespaces/${ namespace }/configmaps/${ name }`).then((c) => c?.data || {}, (e) => (e?.status === 404 ? null : Promise.reject(e))),
  write:  (namespace, name, data, { owner }) => k8sUpsertConfigMap(k8s, {
    namespace, name, data, ...(owner ? { labels: { 'dev.rancher.io/owner': owner } } : {}),
  }),
  remove: (namespace, name) => k8s(`/api/v1/namespaces/${ namespace }/configmaps/${ name }`, { method: 'DELETE' }).catch((e) => (e?.status === 404 ? null : Promise.reject(e))),
});

/** A layout route's write, as the person the path names (a refusal carries the store's status), told to the page's watch. */
async function layoutChange(owner, change) {
  const answer = await change(await prefsScopeOf(owner));

  hubPublish((p) => p === `/prefs/${ owner }/layout`);

  return answer;
}

/** Live Hooks Phase 2 store (LH2.1, LH2.2, LH5.0): ConfigMaps in `dev-u-<uid>` + `<home>/hooks/` history & mirrors. */
const hooksStore = hooksStoreCreate({
  k8s,
  hooksRootFor: (person) => (person?.userId ? `${ PERSON_RECORD_MOUNTS.users }/${ person.userId }/hooks` : ''),
  toolPolicy:   async(person) => {
    const s = await devSettingsRefresh();
    const access = userToolAllowedForCaller(person, s);

    return {
      ...access,
      allowedImages: s.hooksToolsImages,
      limits:        s.hooksToolsLimits,
    };
  },
  onToolDeleted: async(person, toolKind) => {
    const running = await userToolRunningListForUser(person.userId);

    for (const item of running) {
      if (item.toolKind === toolKind) {
        await stopTool(item.workspace, item.toolKind).catch(() => null);
      }
    }
  },
  runningToolsForUser: (userId) => userToolRunningListForUser(userId),
  isHooksEnabled:      async() => (await devSettingsRefresh()).hooksEnabled !== false,
});

/** Resolve the authenticated Workbench caller for `/me/hooks*` and `/hooks/*` (Phase 4: any Workbench user). */
async function hooksCallerOf(req) {
  const [caller, person] = await Promise.all([
    routeGuard.caller(req),
    personHere(req),
  ]);
  const userId = String(person.userId || personIdOf(person.owner) || '');
  const displayName = String(
    person.displayName ||
    person.name ||
    (userId ? await meNameOf(userId) : '') ||
    caller?.username ||
    person.owner ||
    userId,
  ).trim();

  return {
    admin: caller?.admin === true,
    userId,
    owner: String(person.owner || userId),
    name:  displayName,
  };
}

/** Resolve an administrator caller for `/people/hooks-summary` and `/people/:id/hooks*` (Phase 4). */
async function hooksAdminCallerOf(req) {
  const caller = await hooksCallerOf(req);

  hooksStoreRequireAdmin(caller);

  return caller;
}

/** GET /people/hooks-summary (LH4.0): cluster counts only (`{ peopleWithHooks, totalHooks }`). */
async function hooksAdminSummaryNow(req) {
  const [caller, recs] = await Promise.all([
    hooksAdminCallerOf(req),
    people.people().catch(() => []),
  ]);

  return hooksStore.adminSummary(caller, (recs || []).map((r) => r.userId));
}

function hooksPublishChange() {
  hubPublish((p) => p === '/me/hooks' || p === '/me/hooks/status' || p === '/me/hooks/context');
}

/** POST /me/hooks/workspace (LH2.2, LH4.0): ensure private `hooks` workspace, sync `HOOKS.md`, and open `h-hooks-*`. */
async function hooksWorkspaceOpen(req, body = {}) {
  const caller = await hooksCallerOf(req);

  hooksStoreRequireCaller(caller);
  await privateHooksEnsure(caller);
  const synced = await hooksStore.syncWorkspaceFiles(caller);
  const tree = privateWorkspaceTree(PRIVATE_WORKSPACE_HOOKS);
  let conversation = null;

  if (body?.createConversation !== false && body?.open !== false) {
    conversation = await conversationCreate({
      ...(body && typeof body === 'object' ? body : {}),
      workspace: '',
      private:   PRIVATE_WORKSPACE_HOOKS,
      title:     String(body?.title || 'Your hooks'),
    }, req);
  }

  return {
    workspace:      PRIVATE_WORKSPACE_HOOKS,
    tree,
    conversationId: conversation?.id || '',
    conversation,
    synced,
  };
}

const CLUSTER_SETTINGS_ALLOWED = new Set([...Object.keys(DEV_SETTINGS_KEYS), 'toolLimits', 'hooksEnabled']);

/** GET /defaults/layout (P4.6): cluster default My Work layout (`dev-system/dev-my-work`). */
async function defaultsLayoutRead() {
  const cm = await k8s(`/api/v1/namespaces/${ LAYOUT_STORE_CLUSTER.namespace }/configmaps/${ LAYOUT_STORE_CLUSTER.name }`).catch((e) => (e?.status === 404 ? null : Promise.reject(e)));
  const raw = cm?.data?.[LAYOUT_STORE_KEY];
  const layout = typeof raw === 'string' && raw.trim() ? raw : '';

  return { layout, source: layout ? 'cluster' : 'default' };
}

/** PUT /defaults/layout (P4.6, `a:defaults`): write `dev-system/dev-my-work` and publish layout updates. */
async function defaultsLayoutWrite(text, readme) {
  const why = layoutStoreCheck(text);

  if (why) {
    throw failure(400, why);
  }
  const data = { [LAYOUT_STORE_KEY]: text, ...(typeof readme === 'string' ? { README: readme } : {}) };

  await k8sUpsertConfigMap(k8s, {
    namespace: LAYOUT_STORE_CLUSTER.namespace,
    name:      LAYOUT_STORE_CLUSTER.name,
    data,
  });
  hubPublish((p) => p === '/defaults/layout' || /^\/prefs\/[^/]+\/layout$/.test(p));

  return { layout: text, source: 'cluster' };
}

/** DELETE /defaults/layout (P4.6, `a:defaults`): remove `dev-system/dev-my-work` and publish layout updates. */
async function defaultsLayoutDelete() {
  await k8s(`/api/v1/namespaces/${ LAYOUT_STORE_CLUSTER.namespace }/configmaps/${ LAYOUT_STORE_CLUSTER.name }`, { method: 'DELETE' }).catch((e) => (e?.status === 404 ? null : Promise.reject(e)));
  hubPublish((p) => p === '/defaults/layout' || /^\/prefs\/[^/]+\/layout$/.test(p));

  return { layout: '', source: 'default' };
}

/** GET /settings (P4.7): non-secret cluster settings readable by every Workbench user. */
async function clusterSettingsRead() {
  return devSettingsRefresh();
}

/** PATCH /settings (P4.7, `a`): merge validated non-secret keys into `dev-system/dev-settings` and publish. */
async function clusterSettingsPatch(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw failure(400, 'Send a JSON object of setting keys.');
  }
  const entries = Object.entries(body);

  if (!entries.length) {
    throw failure(400, 'No setting keys were given.');
  }
  const data = {};

  for (const [key, value] of entries) {
    if (!CLUSTER_SETTINGS_ALLOWED.has(key)) {
      throw failure(400, `Unknown setting key: ${ key }.`);
    }
    if (value === null || value === undefined || value === '') {
      data[key] = '';
    } else if (Array.isArray(value)) {
      data[key] = key === 'hooksToolsUsers' || key === 'hooksToolsImages' ? JSON.stringify(value) : value.map(String).join(',');
    } else if (typeof value === 'object') {
      data[key] = JSON.stringify(value);
    } else {
      const text = String(value).trim();

      data[key] = key === 'jiraBase' || key === 'confluenceBase' ? text.replace(/\/+$/, '') : text;
    }
  }
  await k8sUpsertConfigMap(k8s, {
    namespace: DEV_SETTINGS_NAMESPACE,
    name:      DEV_SETTINGS_MAP,
    data,
  });
  const next = await devSettingsRefresh(true);

  hubPublish((p) => p === '/settings');

  return next;
}

/** The person scope an owner name in a path is (P2.11): their record's, so its `moved` says where their documents are. */
async function prefsScopeOf(owner) {
  return people.scope(await people.byOwner(owner));
}

/*
 * Step 13: a person's preferences written by key (PATCH /prefs/<owner>, prefs-writes.mjs), each write
 * told to the hub so the person's other tabs have it without asking, and who wrote them recorded
 * (caller-writes.mjs). C4a's whole-field PUT went in step 21, a release after. Since P2.11 both go where the
 * owner's record says (`prefsScopeOf`).
 */
const prefsWrites = prefsWritesFor({
  k8s, namespace: NAMESPACE, failure, publish: (owner) => hubPublish((p) => p === `/prefs/${ owner }`), scopeOf: prefsScopeOf,
});

const routes = [
  /*
   * The health check, and nothing else.
   *
   * This is what the readiness probe GETs, and it used to answer with the list of Apps Plus
   * templates - so the probe depended on another product's CRDs being installed on this cluster.
   * On a downstream cluster they are not: Apps Plus lives on `local`, `apps()` got HTML back from
   * the apiserver, the route threw, and the probe failed every ten seconds forever. The pod ran
   * perfectly and was never Ready, so nothing could route to it and a workspace there waited on a
   * service that was up the whole time.
   *
   * A readiness probe answers one question: is this process able to serve. Templates moved to
   * /templates, which is where the only caller was already looking.
   *
   * Since live dev's Phase 5a it also names the release this process runs (releaseCopyState, read
   * off its own mount at start), so a release can be checked by asking it: '' when that cannot be
   * vouched for. The probe reads the status only, so the field costs it nothing.
   */
  ['GET', /^\/$/, async() => ({ api: 'ok', release: releaseCopyState.release }), 'h'],
  // What is running and what needs a person's attention, for every page's status chip (system-health.mjs). An
  // administrator's, not a person's (multi-user R2, P2.15): before Finish GET /me answers the gate's 409, and the page
  // learns what is unfinished here, so the guard must not answer it 409 too. Only an administrator read it before.
  // The shared read, with `cli` the caller's own pod's (P3.7): their reading as last held, never a fresh exec.
  ['GET', /^\/system\/health$/, async(m, url, body, req) => systemHealthForCaller(await systemHealth.get(), (await planUsageFor(await personOf(req).catch(() => null), { read: false })).value), 'a'],
  // The apiserver's proxied request back to this pod (network-policy-loop.mjs): its source address is what the
  // NetworkPolicies let in for the person's tool pages. Only a nonce this process is waiting on is recorded.
  ['GET', /^\/system\/network-source$/, async(m, url, body, req) => {
    networkPolicySources.seen(url.searchParams.get('n'), req?.socket?.remoteAddress);

    return { ok: true };
  }, 'h'],
  // How the agent pod's install of Claude Code is going (agents-api's /tools, seed/agent/agent-tools.mjs): what the
  // sign-in shows while it waits out a first boot's install rather than failing its pane's start (lap 6's T1).
  ['GET', /^\/system\/agent-tools$/, async() => {
    const { version, ...tools } = (await agentsApi('/tools')) || {};

    return { at: new Date().toISOString(), ...tools };
  }, 'p:me'],
  // -- Conversations -------------------------------------------------------------------------
  //
  // What every claude in the agent pod is doing, and how many times each has stopped
  // and asked. Watched here (reconcileConversations) rather than read by a browser, which is the
  // whole of the change: every read of this used to be an exec issued BY a tab, so with no tab
  // open nothing observed anything - and the two moments worth knowing about, "it finished" and
  // "it is asking you something", are by definition moments when nobody is watching.
  //
  // A snapshot and two counters rather than a log. `stops` and `asks` are what a client compares
  // against what it last acted on; what they cannot say is which way the news went, and that is
  // paid where it is cheapest - the card comes back either way, and what it is about is read off
  // the conversation when the card is drawn. The sequence, when somebody wants it, is the hook's
  // own events.jsonl: see /conversations/{id}/events.
  /*
   * What the machine has left, in the two numbers worth a bar.
   *
   * The same two sources the harness read, deliberately: `/proc/meminfo` for
   * memory and `df -B1` for the disk, reported as totals and used bytes so the browser does the
   * same arithmetic it did there. A pod shares the node's `/proc`, so the memory here is the
   * node's - which is the machine a person is actually watching when they wonder whether to
   * prune something.
   *
   * The disk is the workspaces mount rather than this container's root: `/dev-workspaces` is the
   * node hostPath every workspace's checkout lives on, so it is the one that fills up, and it is
   * what `/data` was for the harness.
   *
   * Zeroes rather than an error when a source cannot be read. A bar that cannot be drawn is a
   * missing bar; it is not worth failing a page over, and `ok` says which happened.
   */
  // What this process has been calling, a minute at a time: see `outboundCalls`. And since step 11 its
  // renders, counted since the start rather than by the minute, so one render can be counted exactly.
  ['GET', /^\/system\/calls$/, async(m, url) => {
    const minutes = Number(url.searchParams.get('minutes')) || 5;

    return { ...outboundCalls.report(minutes), inbound: inboundCalls.report(minutes), callers: callerIdentity.report(), informer: kube.report(), renders: renderReport(), lease: holderLease.report(), forwarded: writeForwards.report(), reviewAliases: reviewAliasReport(), identity: identityBackfillReport(), guard: routeGuard.report(), borrowed: people.report() };
  }, 'a'],
  // Fresh-install adoption: creates the installing admin's adopted person record on an empty cluster.
  ['POST', /^\/system\/adopt$/, async(m, url, body, req) => systemAdoptFresh(req), 'a'],
  // Whether dev-api can reach agents-api, and what it last did to keep it running.
  ['GET', /^\/system\/agents-api$/, async() => agentsApiStatus(), 'a'],
  // People & access API (multi-user phase 5, P5.3).
  ['GET', /^\/access$/, async() => accessPeopleListNow(), 'a'],
  ['GET', /^\/people$/, async() => accessPeopleListNow(), 'a'],
  ['GET', /^\/people\/search$/, async(m, url) => accessPeopleSearchUsersNow(url), 'a'],
  ['GET', /^\/people\/groups$/, async(m, url) => accessPeopleSearchGroupsNow(url), 'a'],
  ['GET', /^\/people\/hooks-summary$/, async(m, url, body, req) => hooksAdminSummaryNow(req), 'a'],
  ['PUT', /^\/people\/group$/, async(m, url, body) => accessPeopleSetGroup({
    k8s,
    groupId:          String(body?.groupId || body?.id || ''),
    displayName:      String(body?.displayName || body?.name || ''),
    hash:             migrationHash,
    sweepRevocations: () => accessPeopleSweepRun(),
  }), 'a'],
  ['DELETE', /^\/people\/group$/, async() => accessPeopleClearGroup({
    k8s,
    sweepRevocations: () => accessPeopleSweepRun(),
  }), 'a'],
  ['POST', /^\/people$/, async(m, url, body, req) => accessPeopleGrantUserNow(body?.userId, body?.displayName, req), 'a'],
  ['DELETE', /^\/people\/([a-z0-9][a-z0-9._-]{0,120})$/, async(m, url, body, req) => accessPeopleRevokeUserNow(m[1], body, req), 'a'],
  ['POST', /^\/people\/([a-z0-9][a-z0-9._-]{0,120})\/restore$/, async(m, url, body, req) => accessPeopleGrantUserNow(m[1], body?.displayName, req, accessPeopleRestoreUser), 'a'],
  ['POST', /^\/people\/([a-z0-9][a-z0-9._-]{0,120})\/stop-agent$/, async(m, url, body, req) => {
    const [caller, recs] = await Promise.all([routeGuard.caller(req).catch(() => null), people.people().catch(() => [])]);

    return accessPeopleStopAgent({
      k8s,
      userId:      m[1],
      actorUserId: String(caller?.username || ''),
      reason:      routeGuardAdminReason(req, body),
      record:      (recs || []).find((r) => r.userId === m[1]) || null,
      audit:       (entry) => console.log(`[dev-api] admin-audit ${ JSON.stringify(routeGuardAdminAudit(entry)) }`),
    });
  }, 'a'],
  ['DELETE', /^\/people\/([a-z0-9][a-z0-9._-]{0,120})\/data$/, async(m, url, body, req) => {
    const [caller, recs] = await Promise.all([routeGuard.caller(req).catch(() => null), people.people().catch(() => [])]);

    return accessPeopleRemoveData({
      k8s,
      userId:      m[1],
      actorUserId: String(caller?.username || ''),
      reason:      routeGuardAdminReason(req, body),
      record:      (recs || []).find((r) => r.userId === m[1]) || null,
      isAdmin:     async(uid) => (await callerClass.adminOf({ user: uid, groups: ['system:authenticated', 'system:cattle:authenticated'] }).catch(() => false)) === true,
      instances:   async() => (await k8s(`${ INSTANCES }?labelSelector=${ LABEL_WORKSPACE }`).catch(() => ({ items: [] })))?.items || [],
      audit:       (entry) => console.log(`[dev-api] admin-audit ${ JSON.stringify(routeGuardAdminAudit(entry)) }`),
    });
  }, 'a'],
  ['DELETE', /^\/people\/([a-z0-9][a-z0-9._-]{0,120})\/old-copies\/([a-z0-9-]{1,40})$/, async(m) => accessPeopleRemoveOldCopy({
    k8s, userId: m[1], kind: m[2],
  }), 'a'],
  ['GET', /^\/people\/([a-z0-9][a-z0-9._-]{0,120})\/hooks$/, async(m, url, body, req) => hooksStore.adminListForPerson(await hooksAdminCallerOf(req), m[1]), 'a'],
  ['POST', /^\/people\/([a-z0-9][a-z0-9._-]{0,120})\/hooks\/(disable|enable)$/, async(m, url, body, req) => {
    const res = await hooksStore.adminSetAllEnabled(await hooksAdminCallerOf(req), m[1], m[2] === 'enable', {
      reason: routeGuardAdminReason(req, body),
      audit:  (entry) => console.log(`[dev-api] admin-audit ${ JSON.stringify(routeGuardAdminAudit(entry)) }`),
    });

    hooksPublishChange();

    return res;
  }, 'a'],
  ['POST', /^\/people\/([a-z0-9][a-z0-9._-]{0,120})\/hooks\/([a-z0-9][a-z0-9-]{0,62})\/(disable|enable)$/, async(m, url, body, req) => {
    const res = await hooksStore.adminSetHookEnabled(await hooksAdminCallerOf(req), m[1], m[2], m[3] === 'enable', {
      reason: routeGuardAdminReason(req, body),
      audit:  (entry) => console.log(`[dev-api] admin-audit ${ JSON.stringify(routeGuardAdminAudit(entry)) }`),
    });

    hooksPublishChange();

    return res;
  }, 'a'],
  ['POST', /^\/access\/users$/, async(m, url, body, req) => accessPeopleGrantUserNow(body?.userId, body?.displayName, req), 'a'],
  ['DELETE', /^\/access\/users\/([a-z0-9][a-z0-9._-]{0,120})$/, async(m, url, body, req) => accessPeopleRevokeUserNow(m[1], body, req), 'a'],
  ['POST', /^\/access\/groups$/, async(m, url, body) => accessPeopleGrantGroup({
    k8s,
    groupId:     String(body?.groupId || body?.id || ''),
    displayName: String(body?.displayName || body?.name || ''),
    hash:        migrationHash,
  }), 'a'],
  ['DELETE', /^\/access\/groups\/([^\/]{1,200})$/, async(m) => accessPeopleRevokeGroup({
    k8s,
    groupId:          decodeURIComponent(m[1]),
    hash:             migrationHash,
    sweepRevocations: () => accessPeopleSweepRun(),
  }), 'a'],
  ['GET', /^\/access\/rancher-users$/, async(m, url) => accessPeopleSearchUsersNow(url), 'a'],
  ['GET', /^\/access\/rancher-groups$/, async(m, url) => accessPeopleSearchGroupsNow(url), 'a'],
  ['GET', /^\/access\/check$/, async(m, url, body, req) => {
    const [caller, allRecs, bindings] = await Promise.all([
      routeGuard.caller(req).catch(() => null),
      people.people().catch(() => []),
      accessPeopleBindings(k8s).catch(() => ({ groupBindings: [] })),
    ]);
    const uid = String(caller?.username || '');
    const rec = (allRecs || []).find((r) => r.userId === uid) || null;

    return accessPeopleCheck({ caller, record: rec, groupName: bindings?.groupBindings?.[0]?.name || '' });
  }, 'p:gate'],
  ['GET', /^\/system\/fs$/, async(m, url) => systemFsList(url), 'a'],
  ['GET', /^\/system\/fs\/file$/, async(m, url) => systemFsFile(url), 'a'],
  ['GET', /^\/system\/agent-pods$/, () => systemAgentPods(), 'a'],
  // Multi-user P2.2: the caller's own record (GET /me/owner, its owner alone as text, is served before this table).
  ['GET', /^\/me$/, async(m, url, body, req) => meAnswer(req), 'p:me'],
  // The caller's own agent pod (multi-user phase 3): which, its state, and where its credential and login are.
  ['GET', /^\/me\/agent$/, async(m, url, body, req) => personAgentAnswer(req), 'p:me'],
  ['GET', /^\/me\/private-workspaces$/, async(m, url, body, req) => privateMine(req), 'p:me'],
  // Live Hooks (LH2.1, LH2.2, LH4.0): per-person `/me/hooks*` and `/hooks/*` routes for all Workbench users.
  ['GET', /^\/me\/hooks$/, async(m, url, body, req) => hooksStore.list(await hooksCallerOf(req)), 'p:me'],
  ['GET', /^\/me\/hooks\/status$/, async(m, url, body, req) => hooksStore.statusSummary(await hooksCallerOf(req)), 'p:me'],
  ['GET', /^\/me\/hooks\/context$/, async(m, url, body, req) => {
    const [caller, settings] = await Promise.all([
      hooksCallerOf(req),
      devSettingsRefresh(),
    ]);

    return hooksStore.context(caller, { hooksEnabled: settings.hooksEnabled !== false });
  }, 'p:me'],
  ['POST', /^\/me\/hooks\/workspace$/, async(m, url, body, req) => hooksWorkspaceOpen(req, body || {}), 'p:me'],
  ['GET', /^\/me\/hooks\/([a-z0-9][a-z0-9-]{0,62})$/, async(m, url, body, req) => hooksStore.get(await hooksCallerOf(req), m[1]), 'p:me'],
  ['PUT', /^\/me\/hooks\/([a-z0-9][a-z0-9-]{0,62})$/, async(m, url, body, req) => {
    const res = await hooksStore.put(await hooksCallerOf(req), m[1], body || {});

    hooksPublishChange();

    return res;
  }, 'p:me'],
  ['DELETE', /^\/me\/hooks\/([a-z0-9][a-z0-9-]{0,62})$/, async(m, url, body, req) => {
    const res = await hooksStore.remove(await hooksCallerOf(req), m[1]);

    hooksPublishChange();

    return res;
  }, 'p:me'],
  ['POST', /^\/me\/hooks\/([a-z0-9][a-z0-9-]{0,62})\/enable$/, async(m, url, body, req) => {
    const res = await hooksStore.setEnabled(await hooksCallerOf(req), m[1], true);

    hooksPublishChange();

    return res;
  }, 'p:me'],
  ['POST', /^\/me\/hooks\/([a-z0-9][a-z0-9-]{0,62})\/disable$/, async(m, url, body, req) => {
    const res = await hooksStore.setEnabled(await hooksCallerOf(req), m[1], false);

    hooksPublishChange();

    return res;
  }, 'p:me'],
  ['POST', /^\/me\/hooks\/([a-z0-9][a-z0-9-]{0,62})\/state$/, async(m, url, body, req) => {
    const res = await hooksStore.setEnabled(await hooksCallerOf(req), m[1], body?.enabled !== false);

    hooksPublishChange();

    return res;
  }, 'p:me'],
  ['GET', /^\/me\/hooks\/([a-z0-9][a-z0-9-]{0,62})\/versions$/, async(m, url, body, req) => hooksStore.versions(await hooksCallerOf(req), m[1]), 'p:me'],
  ['POST', /^\/me\/hooks\/([a-z0-9][a-z0-9-]{0,62})\/restore$/, async(m, url, body, req) => {
    const res = await hooksStore.restore(await hooksCallerOf(req), m[1], body?.version);

    hooksPublishChange();

    return res;
  }, 'p:me'],
  ['POST', /^\/me\/hooks\/([a-z0-9][a-z0-9-]{0,62})\/revert$/, async(m, url, body, req) => {
    const res = await hooksStore.restore(await hooksCallerOf(req), m[1], body?.version);

    hooksPublishChange();

    return res;
  }, 'p:me'],
  ['POST', /^\/me\/hooks\/([a-z0-9][a-z0-9-]{0,62})\/status$/, async(m, url, body, req) => {
    const res = await hooksStore.reportStatus(await hooksCallerOf(req), m[1], body || {});

    hooksPublishChange();

    return res;
  }, 'p:me'],
  ['POST', /^\/me\/hooks\/([a-z0-9][a-z0-9-]{0,62})\/storage$/, async(m, url, body, req) => hooksStore.storage(await hooksCallerOf(req), m[1], body || {}), 'p:me'],
  ['GET', /^\/hooks\/guide$/, async(m, url, body, req) => {
    await hooksCallerOf(req);

    return { version: HOOKS_GUIDE_VERSION, markdown: hooksGuideMarkdown() };
  }, 'p:me'],
  ['GET', /^\/hooks\/stock\/([a-z0-9:_-]+(?:\/[a-z0-9:_-]+)*)$/, async(m, url, body, req) => {
    await hooksCallerOf(req);
    const info = hooksGuideStock(m[1]);

    if (!info.ok) {
      throw failure(404, info.error);
    }

    return info;
  }, 'p:me'],
  ['POST', /^\/me\/agent\/start$/, async(m, url, body, req) => personAgentStart(req), 'p:me'],
  ['POST', /^\/me\/agent\/restart$/, async(m, url, body, req) => personAgentStart(req, { restart: true }), 'p:me'],
  ['GET', /^\/me\/browser$/, async(m, url, body, req) => personBrowserAnswer(req), 'p:me'],
  ['POST', /^\/me\/browser\/start$/, async(m, url, body, req) => personBrowserStart(req), 'p:me'],
  ['GET', /^\/me\/ranchers\/ec2$/, async(m, url, body, req) => personEc2RanchersGet(req), 'p:me'],
  ['PUT', /^\/me\/ranchers\/ec2$/, async(m, url, body, req) => personEc2RanchersPut(req, body || {}), 'p:me'],
  ['GET', /^\/defaults\/layout$/, async() => defaultsLayoutRead(), 'p:me'],
  ['PUT', /^\/defaults\/layout$/, routeText(async(m, url, body) => defaultsLayoutWrite(typeof body?.text === 'string' ? body.text : body?.layout, body?.readme)), 'a:defaults'],
  ['DELETE', /^\/defaults\/layout$/, async() => defaultsLayoutDelete(), 'a:defaults'],
  ['GET', /^\/settings$/, async() => clusterSettingsRead(), 'p:me'],
  ['PATCH', /^\/settings$/, async(m, url, body) => clusterSettingsPatch(body), 'a'],
  ['PUT', /^\/me\/agent-credential$/, async(m, url, body, req) => personAgentCredentialPut(req, body), 'p:me'],
  // Multi-user P6.4: project members list (+ legacy stock roles N2.10), non-admin user search fallback (Q2a),
  // immediate sync/notify audit & bell items, and unread share bell reader.
  ['GET', /^\/members$/, async(m, url, body, req) => {
    const person = await personHere(req);
    const memberships = projectMembersState.current || await projectMembersLoadAll({ k8s, records: await people.people().catch(() => []) });

    projectMembersState.current = memberships;
    const [usersRes, records, convDoc] = await Promise.all([
      meUsers.get().catch(() => null),
      people.people().catch(() => []),
      conversationDoc().catch(() => ({ items: {} })),
    ]);
    const users = Array.isArray(usersRes) ? usersRes : (usersRes?.items || []);
    const ownWs = new Set(
      (kube.list('instances') || [])
        .filter((i) => String(i.metadata?.labels?.['dev.rancher.io/owner'] || '') === person.owner && i.spec?.app !== PREVIEW_APP)
        .map((i) => String(i.metadata?.labels?.[LABEL_WORKSPACE] || i.metadata?.name || '')),
    );
    const activeConvsByUser = new Map();

    for (const c of Object.values(convDoc?.items || {})) {
      if (!c?.workspace || !ownWs.has(c.workspace) || c.state === 'ended') {
        continue;
      }
      const ownerRec = (records || []).find((r) => r.owner === c.owner);

      if (ownerRec?.userId) {
        activeConvsByUser.set(ownerRec.userId, (activeConvsByUser.get(ownerRec.userId) || 0) + 1);
      }
    }

    return membersListForOwner({
      ownerUserId: person.userId, memberships, users, records: records || [], activeConvsByUser,
    });
  }, 'p:me'],
  ['GET', /^\/members\/search$/, async(m, url, body, req) => {
    const person = await personHere(req);
    const [usersRes, records] = await Promise.all([
      meUsers.get().catch(() => null),
      people.people().catch(() => []),
    ]);
    const users = Array.isArray(usersRes) ? usersRes : (usersRes?.items || []);

    return membersSearchUsers({
      users, records: records || [], callerUserId: person.userId, query: url.searchParams.get('q') || '', limit: Number(url.searchParams.get('limit')) || 25,
    });
  }, 'p:me'],
  ['POST', /^\/members\/notify$/, async(m, url, body, req) => {
    const person = await personHere(req);
    const synced = await projectMembersSyncRun();
    const memberUserId = String(body?.memberUserId || '').trim();
    const action = String(body?.action || '').trim();
    let notice = null;

    if (memberUserId && (action === 'added' || action === 'changed' || action === 'removed')) {
      const alreadyRevoked = (synced?.revocations || []).some((r) => r.member === memberUserId && r.owner === person.owner);

      if (!alreadyRevoked) {
        const ownerName = await meNameOf(person.userId).catch(() => person.owner);
        const memberHomeDir = `${ PERSON_RECORD_MOUNTS.users }/${ memberUserId }`;

        notice = membersRecordNotify({
          fs,
          path,
          memberHomeDir,
          owner:        person.owner,
          ownerName,
          memberUserId,
          action,
          fromRole:     String(body?.fromRole || ''),
          toRole:       String(body?.toRole || ''),
          endedCount:   Number(body?.endedCount) || 0,
        });
        console.log(`[dev-api] share-audit ${ JSON.stringify(notice.audit) }`);
      }
    }
    hubPublish((p) => p === '/registrar');

    return { ok: true, synced, ...(notice ? { notice: notice.item } : {}) };
  }, 'p:me'],
  ['GET', /^\/members\/notifications$/, async(m, url, body, req) => {
    const person = await personHere(req);
    const homeDir = person?.userId ? `${ PERSON_RECORD_MOUNTS.users }/${ person.userId }` : '';

    return membersReadBell({ fs, path, homeDir });
  }, 'p:me'],
  ['POST', /^\/members\/notifications\/read$/, async(m, url, body, req) => {
    const person = await personHere(req);
    const homeDir = person?.userId ? `${ PERSON_RECORD_MOUNTS.users }/${ person.userId }` : '';

    return membersMarkBellRead({
      fs, path, homeDir, ids: Array.isArray(body?.ids) ? body.ids : [],
    });
  }, 'p:me'],
  // Multi-user P6.3 (F20.2): create a share stamped with the acting caller as owner; refuse absent AppInstances and Viewers.
  ['POST', /^\/share$/, async(m, url, body, req) => {
    const workspace = String(body?.workspace || '').trim();

    if (!workspace || !/^[a-z0-9][a-z0-9-]{0,60}$/.test(workspace)) {
      throw failure(400, 'Say which workspace to share: {"workspace": "<name>"}.');
    }
    const inst = await installationNamed(workspace);

    if (!inst || inst.spec?.app === PREVIEW_APP || inst.metadata?.deletionTimestamp) {
      throw failure(404, `There is no workspace AppInstance for ${ workspace }.`);
    }
    const [caller, person] = await Promise.all([
      routeGuard.caller(req).catch(() => null),
      personHere(req),
    ]);
    const role = projectMembersCallerRole({
      caller, workspace: inst, memberships: projectMembersState.current,
    });

    if (role !== 'owner' && role !== 'collaborator') {
      throw failure(403, 'Only the workspace owner or a collaborator can create a share.');
    }
    const kind = String(body?.kind || 'dashboard').trim();
    const name = String(body?.name || kind).trim();

    return {
      ok:        true,
      workspace,
      name,
      kind,
      owner:     person.owner,
      url:       `/share/${ workspace }/${ name }.tar.gz`,
    };
  }, 'p:me'],
  /*
   * A new proof key (P1.6a): the current one becomes the previous, so a ticket or session signed a moment ago still
   * holds. ext-api reads its mount every 30 s, and the kubelet updates the mount within about a minute; until both
   * have, a ticket signed with the new key is refused at redeem, and commands run without credentials and say so.
   */
  ['POST', /^\/system\/proof-key\/rotate$/, async() => {
    const secret = await k8s(WS_PROOF_KEY_PATH);
    const written = await k8s(WS_PROOF_KEY_PATH, {
      method: 'PUT', body: JSON.stringify({ ...secret, data: proofKeyRotate(crypto, secret.data || {}) }),
    });

    wsProofKeys = proofKeyParse(written?.data || {}) || wsProofKeys;

    return { rotated: true, at: new Date().toISOString() };
  }, 'a'],
  // Live dev Phase 5a: this release, and the copies of each release's source kept for a rollback.
  ['GET', /^\/system\/releases$/, async() => releaseCopyAnswer(), 'a'],
  ['GET', /^\/system\/external-services-api$/, async(m, url) => externalServicesStatus(url), 'a'],
  ['GET', /^\/system\/stats$/, async() => {
    let memTotal = 0;
    let memUsed = 0;

    try {
      const meminfo = fs.readFileSync('/proc/meminfo', 'utf8');
      const kb = (name) => Number(new RegExp(`${ name }:\\s+(\\d+)`).exec(meminfo)?.[1] || 0) * 1024;

      memTotal = kb('MemTotal');
      // MemAvailable, not MemFree: free excludes the page cache, which the kernel hands back the
      // moment anything wants it, so a healthy machine reads as nearly full.
      memUsed = Math.max(0, memTotal - kb('MemAvailable'));
    } catch { /* no /proc, or a kernel that does not report it */ }

    let diskTotal = 0;
    let diskUsed = 0;

    try {
      const row = (await df(WORKSPACES_ROOT)).trim().split('\n')[1] || '';
      const parts = row.split(/\s+/);

      diskTotal = Number(parts[1]) || 0;
      diskUsed = Number(parts[2]) || 0;
    } catch { /* df is missing, or the mount is not there */ }

    return {
      memTotal, memUsed, diskTotal, diskUsed, ok: !!(memTotal || diskTotal),
    };
  }, 'p'],
  /*
   * How much of the plan's weekly allowance is gone: the bar above the machine's two.
   *
   * Read in the agent pod (seed plan-usage.mjs), where the login is, so the token never leaves it;
   * this keeps only the numbers. At most every five minutes - the number moves slowly and each read
   * is a request to Anthropic - and shared, since the hub reads this once for every tab. A read that
   * fails keeps the last numbers it had, marked with when they are from, rather than drawing an
   * empty bar: an hour-old 40% is still more use than nothing.
   */
  ['GET', /^\/system\/usage$/, async(m, url, body, req) => {
    const { value, staleSince } = await planUsageFor(await personOf(req).catch(() => null));

    return { ...(value || { claude: null, agy: null, at: '', ok: false }), ...(staleSince ? { staleSince } : {}) };
  }, 'p'],
  // The same, in the shape the per-person meters read (multi-user phase 3, P3.7).
  ['GET', /^\/me\/usage$/, async(m, url, body, req) => {
    const { value, staleSince } = await planUsageFor(await personOf(req).catch(() => null));

    // `cli` as /system/health says it, which only an administrator reads: the drawer's sign-in reads it here (N=44).
    return {
      claude: value?.claude || null, ...(value?.agy ? { agy: value.agy } : {}), staleSince, cli: systemHealthCli(value),
    };
  }, 'p:me'],
  /*
   * The conversations as agents-api computes them, passed through with its version: the list the
   * document below is folded from, with the orphans the document leaves out.
   */
  ['GET', /^\/agents\/conversations$/, async(m, url) => {
    const workspace = url.searchParams.get('workspace') || '';

    return agentsApi(workspace ? `/conversations?workspace=${ encodeURIComponent(workspace) }` : '/conversations');
  }, 'p'],
  ['GET', /^\/conversations$/, async(m, url, body, req) => conversationsAnswer(url, req), 'p:me'],
  // The Assistant's feed (assistant-messages.mjs): what dev-api said to the person, and the agents asking them now.
  // The caller's own (P2.9): their messages, and the conversations of theirs asking them.
  ['GET', /^\/assistant$/, async() => assistantAnswer(readStoreDoc(assistantFile()), Object.values((await conversationDoc()).items || {}).filter((c) => autoTakes(c.owner))), 'p:me'],
  // An ask's picks, posted by its agent from the agent pod (step 2b): checked, kept as one Idea per ask, pushed.
  ['POST', /^\/assistant\/messages$/, async(m, url, body) => {
    const { message, error } = suggestionMessage(body || {}, url.searchParams.get('conversation') || '');

    if (error) {
      throw failure(400, error);
    }
    assistantChange((doc) => upsertMessage(doc, { ...message, owner: partsOwner() }));

    return { ok: true, key: message.key, picks: message.picks.length };
  }, 'p'],
  ['GET', convRoute(), async(m) => {
    const held = await conversationRowFor(partsPerson(), m[1]);

    if (!held) {
      throw failure(404, `No conversation called ${ m[1] }.`);
    }

    return { conversation: held, ...freshness() };
  }, 'p:conv1'],
  // The sequence, read off the hook's own log rather than from a log of our own. The id pattern
  // is spelled out rather than `[^/]+` because this one interpolates into a path.
  ['GET', convRoute('/events'), async(m, url) => {
    const person = partsPerson();
    const held = agentsHeldFor(person).conversations.get(m[1]);

    return { id: m[1], ...hookEvents(m[1], Number(url.searchParams.get('limit') || 50), held?.stamped ? held.born : '', `${ agentRootOf(listingPodOf(person)) }/sessions`) };
  }, 'p:conv1'],
  // Look now: a list agents-api reads after this ask, not one it made a moment before. Two callers:
  // the hook's doorbell, rung right after it wrote the state file of a turn that started or stopped, and a
  // page that has just set an agent working - without it the card it put aside comes back at the
  // counters it was put aside at, on top of somebody who has just dealt with it. At most one
  // listing in flight however many press it.
  ['POST', /^\/conversations\/refresh$/, async(m, url, body, req) => {
    await listingTick({ fresh: true, pod: listingPodOf(partsPerson()) });

    // The caller's own, as GET /conversations answers them.
    return conversationsAnswer(new URL('http://dev-api/conversations'), req);
  }, 'p:me'],
  // The hook's doorbell: the same look, answered before it is done. The hook runs inside claude's
  // turn - on UserPromptSubmit claude waits for it before the turn starts - and a refresh answers
  // only after agents-api's fresh read, about two seconds, so a hook asking that held every prompt
  // for its whole one-second timeout. A hook that names its conversation (`?id=`) has that one
  // conversation read, which takes milliseconds rather than a run over every state file in the pod;
  // one that does not, a hook older than the parameter, has the whole list read as before.
  ['POST', /^\/conversations\/ring$/, async(m, url, body, req) => {
    const id = url.searchParams.get('id') || '';
    // The pod that rang (P3.4): a person's own pod is classified as theirs.
    const pod = listingPodOf(await personOf(req).catch(() => null));

    listingTick(CONVERSATION_ID.test(id) ? { read: false, one: id, pod } : { fresh: true, pod })
      .catch((e) => console.error('[dev-api] conversation listing failed:', e.message || e));

    return { rung: true };
  }, 'w'],
  /*
   * A conversation's lifecycle, as the page asks for it (refactor step A4b): make one, rename it,
   * end it, queue a message for it or take one back out, give it context, start its pane, fork it,
   * and read what its pane shows. Until A4b the page did each of these by exec in the agent pod;
   * now each is one call here, made through the helpers dev-api's own workspace service uses (and
   * so through agents-api), and each write rings the listing so the document moves at once rather
   * than at the next read. The id pattern is spelled out, as for /events, because it reaches a
   * path in the agent pod.
   */
  ['POST', /^\/conversations$/, async(m, url, body, req) => conversationCreate(body, req), 'p:me'],
  ['PATCH', convRoute(), async(m, url, body) => conversationRename(m[1], body), 'p:conv1'],
  ['DELETE', convRoute(), async(m) => conversationEnd(m[1]), 'p:conv1'],
  ['POST', convRoute('/queue'), async(m, url, body) => conversationQueue(m[1], body), 'p:conv1'],
  ['DELETE', convRoute('/queue'), async(m, url, body) => conversationUnqueue(m[1], body), 'p:conv1'],
  ['POST', convRoute('/context'), async(m, url, body) => conversationContext(m[1], body), 'p:conv1'],
  ['POST', convRoute('/start'), async(m, url, body) => conversationStart(m[1], body), 'p:conv1'],
  ['POST', convRoute('/rest'), async(m) => conversationRest(m[1]), 'p:conv1'],
  ['POST', convRoute('/fork'), async(m, url, body) => conversationFork(m[1], body), 'p:conv1'],
  ['GET', convRoute('/screen'), async(m, url) => conversationScreen(m[1], url.searchParams.get('lines')), 'p:conv1'],
  /*
   * A conversation's pane, as the page uses it (refactor step A5a): typed into, its keys pressed,
   * the chat's reads in its place and the thinking setting, each one call through agents-api where
   * the page exec'd. An image is the imperative route in the handler below, since its body is bytes.
   */
  ['POST', convRoute('/type'), async(m, url, body) => conversationType(m[1], body), 'p:conv1'],
  ['POST', convRoute('/keys'), async(m, url, body) => conversationKeys(m[1], body), 'p:conv1'],
  ['GET', convRoute('/read'), async(m, url) => conversationRead(m[1], url), 'p:conv1'],
  ['POST', convRoute('/thinking'), async(m, url, body) => conversationThinking(m[1], body), 'p:conv1'],
  /*
   * A conversation's terminal is a WebSocket (serveTerminal, step A5b), served from the upgrade. A
   * plain GET of it is one whose Upgrade was dropped on the way, and says so where a browser's
   * failed handshake shows the status.
   */
  ['GET', convRoute('/terminal(?:/[A-Za-z0-9_-]+)?'), async() => {
    throw failure(426, 'A conversation\'s terminal is a WebSocket: open it with an Upgrade. If one was sent, something between the page and dev-api dropped it.');
  }, 'p:conv1'],
  // Its chat's push is one too (serveChat, step A5c); `/agents-api/chat` is the same read, asked for.
  ['GET', convRoute('/chat(?:/[A-Za-z0-9_-]+)?'), async() => {
    throw failure(426, 'A conversation\'s chat is pushed on a WebSocket: open it with an Upgrade, or read it with GET /agents-api/chat.');
  }, 'p:conv1'],
  ['GET', /^\/templates$/, async() => ({ templates: await apps() }), 'p'],
  // What a workspace is laid out from: the extension's own files, with the skills, rules and
  // CLAUDE.md from the skills repository over them. Served because an exec command is URL
  // arguments and this is most of a megabyte.
  // For the calling workspace's owner (P2.11): their own skills are in it, and nobody else's.
  ['GET', /^\/agent-seed$/, async() => agentSeed(defaultsPerson()), 'w'],
  ['GET', /^\/agent-seed\/version$/, async() => ({ version: await seedVersion(defaultsPerson()) }), 'w'],
  ['GET', /^\/agent-seed\/skills$/, async(m, url, body, req) => agentSeedSkills(req), 'w'],
  // Where the rollout of the last seed that moved is: pushed as each workspace is prepared.
  ['GET', /^\/agent-seed\/rollout$/, async() => seedRolloutAnswer(String(defaultsPerson()?.owner || '')), 'p'],
  // Which repository and where it came from (Settings → Skills); `?check=1` reads it again now.
  ['GET', /^\/skills$/, async(m, url) => {
    const person = defaultsPerson();

    if (url?.searchParams?.get('check')) {
      await devSettingsRefresh(true);
      await aiSkillsDefaultRefresh();
    }
    // As the caller's token reads it (P2.12): `built-in` when it cannot read the repository (design S11).
    const read = await aiSkillsFiles(!!url?.searchParams?.get('check'), person);

    return {
      skills: await listSkills(person), version: await seedVersion(person), ...devSettingsSkills(devSettings(), aiSkillsStore.defaultRepo()), default: aiSkillsStore.defaultRepo(), failure: read.failure || '',
      ...(read.source === 'built-in' ? { source: 'built-in' } : {}),
    };
  }, 'p'],
  ['GET', /^\/actions$/, async() => ({ actions: await defaultsOf('actions') }), 'p'],
  ['PUT', /^\/actions$/, async(m, url, body) => {
    await actionsDocWrite(actionsChecked(body));

    return { ok: true };
  }, 'a:defaults'],
  ['GET', /^\/prompts$/, async() => ({ prompts: await defaultsOf('prompts') }), 'p'],
  // A key is a skill's name or an action's method name, and the methods are camelCase
  // (`reviewAgain`), so a lowercase-only pattern answered every action's save with a 404.
  ['PUT', /^\/prompts\/([A-Za-z0-9-]+)$/, async(m, url, body) => {
    const template = String(body?.template || '');

    if (!template.trim()) {
      throw failure(400, 'The prompt is empty.');
    }
    await writeConfigValue(`prompt__${ m[1] }`, template);

    return { ok: true };
  }, 'a'],
  ['DELETE', /^\/prompts\/([A-Za-z0-9-]+)$/, async(m) => {
    await writeConfigValue(`prompt__${ m[1] }`, null).catch(() => {});

    return { ok: true };
  }, 'a'],
  // The caller's own defaults (P2.11): the page's Settings, Skills and actions, over everyone's, which the routes above set.
  ['PUT', /^\/me\/comment-style$/, async(m, url, body, req) => commentStyleSave(body || {}, await defaultsWhere(req)), 'p'],
  ['GET', /^\/me\/agent-defaults$/, async() => defaultsOf('agent-defaults'), 'p'],
  ['PUT', /^\/me\/agent-defaults$/, async(m, url, body, req) => agentDefaultsSave(body || {}, await defaultsWhere(req)), 'p'],
  ['PUT', /^\/me\/actions$/, async(m, url, body, req) => {
    const doc = actionsChecked(body);

    await defaultsOwnWrite(await defaultsWhere(req), PERSON_DEFAULTS_MAP, { [PERSON_DEFAULTS_KEYS.actions]: JSON.stringify(doc) });

    return { ok: true };
  }, 'p'],
  ['PUT', /^\/me\/prompts\/([A-Za-z0-9-]+)$/, async(m, url, body, req) => promptMine(req, m[1], String(body?.template || '')), 'p'],
  ['DELETE', /^\/me\/prompts\/([A-Za-z0-9-]+)$/, async(m, url, body, req) => promptMine(req, m[1], null), 'p'],
  ['PUT', /^\/me\/skills\/([a-z0-9-]+)$/, async(m, url, body, req) => skillMine(req, m[1], String(body?.path || 'SKILL.md'), String(body?.content || '')), 'p'],
  ['POST', /^\/me\/skills\/([a-z0-9-]+)\/reset$/, async(m, url, body, req) => skillMine(req, m[1], String(body?.path || url.searchParams.get('path') || 'SKILL.md'), null), 'p'],
  ['PATCH', /^\/me\/secrets$/, async(m, url, body, req) => secretsMine(req, body), 'p'],
  /*
   * Who is calling, as far as this service can tell.
   *
   * It is a diagnostic and an answer to a design question at once: the per-person secret store
   * only works if dev-api knows whose request this is, and the question was whether the caller
   * can simply be inferred. Nothing guesses here - it reports what actually arrived.
   *
   * `headers` names only the headers that could carry an identity, and never their values, with
   * `authorization` reduced to whether one is there. `resolved` is the real test: if a bearer
   * token did arrive, it is handed to the apiserver's SelfSubjectReview, which answers with the
   * user that token belongs to. A null there means the token could not be resolved; an absent
   * one means no token reached this service at all, which is the case worth knowing about.
   */
  ['GET', /^\/whoami$/, async(m, url, body, req) => {
    const headers = req?.headers || {};
    // The headers an apiserver's front proxy, an aggregated API server, or an auth proxy would
    // add. A plain Service proxy adds none of them, which is the thing being measured.
    const carriers = ['x-remote-user', 'x-remote-group', 'x-forwarded-user', 'x-forwarded-email', 'x-auth-request-user', 'impersonate-user'];
    const seen = {};

    for (const name of carriers) {
      if (headers[name]) {
        seen[name] = String(headers[name]);
      }
    }

    const bearer = /^Bearer\s+(.+)$/i.exec(String(headers.authorization || ''))?.[1];
    let resolved = null;

    if (bearer) {
      // Asked as the caller, not as this service: the point is what their token proves.
      resolved = await fetch(`${ ROOT }/apis/authentication.k8s.io/v1/selfsubjectreviews`, {
        method:  'POST',
        headers: { authorization: `Bearer ${ bearer }`, 'content-type': 'application/json' },
        body:    JSON.stringify({ apiVersion: 'authentication.k8s.io/v1', kind: 'SelfSubjectReview' }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((r) => r?.status?.userInfo?.username || null)
        .catch(() => null);
    }

    const stores = await k8s(`/api/v1/namespaces/${ NAMESPACE }/secrets?labelSelector=${ SECRET_KIND_LABEL }%3Dsecrets`)
      .then((list) => (list.items || []).map((secret) => secret.metadata?.name).filter(Boolean))
      .catch(() => []);

    return {
      headers:       seen,
      authorization: bearer ? 'bearer' : (headers.authorization ? 'other' : 'absent'),
      resolved,
      // Who this service believes is calling, from the pod the connection came from rather
      // than from anything the request claims. '' for the browser, whose calls arrive from the
      // apiserver's own proxy, and for a workspace made before the owner label existed.
      caller:        await ownerOfCaller(req),
      from:          String(req?.socket?.remoteAddress || '').replace(/^::ffff:/, ''),
      stores,
    };
  }, 'p'],
  ['GET', /^\/openapi.json$/, async() => (openApiClassed ||= routeGuardOpenApi(OPENAPI, [handlerRoutes, routes])), 'p'],
  ['GET', /^\/skills\/([a-z0-9-]+)$/, async(m) => readSkill(m[1], defaultsPerson()), 'p'],
  ['PUT', /^\/skills\/([a-z0-9-]+)$/, async(m, url, body) => {
    const saved = await saveSkill(m[1], body);

    kickSeedRollout();

    return saved;
  }, 'a:defaults'],
  ['POST', /^\/skills\/([a-z0-9-]+)\/reset$/, async(m, url, body) => {
    if (!SKILL_NAME.test(m[1])) {
      throw failure(400, 'Not a skill name.');
    }
    const path = String(body?.path || url.searchParams.get('path') || 'SKILL.md');

    if (path !== 'SKILL.md' && !SKILL_FILE.test(path)) {
      throw failure(400, `${ path } is not a file of a skill.`);
    }
    await dropSkillOverride(m[1], path);
    kickSeedRollout();

    return { ok: true, version: await seedVersion(defaultsPerson()) };
  }, 'a:defaults'],
  // One piece of a comment's evidence, on GitHub's CDN and ready to embed. The review panel asks
  // for this as it submits, so a screenshot or a recording lands in the comment itself rather
  // than as a sentence naming a path nobody reading the PR can reach.
  ['POST', /^\/my-work\/pr\/(\d+)\/upload$/, async(m, url, body) => {
    const num = Number(m[1]);
    const file = artifactFile(body?.path, num);

    if (!file) {
      throw new Error(`No such file in the agent workspace: ${ body?.path }`);
    }

    const repo = typeof body?.repo === 'string' && body.repo.includes('/') ? body.repo : await prRepoOf(url, num);
    const { href, cached } = await uploadToGithub(file, `https://github.com/${ repo }/pull/${ num }`);

    return {
      href, cached, name: path.basename(file), kind: attachmentKind(file),
    };
  }, 'p'],
  // Ask for a run of an automation from inside the cluster - the "On an API call" trigger
  // (agent-defs.ts). The run starts here and now, as every automation's does; `note` rides along
  // into its record. The path is the old one, kept for the scripts that already call it.
  ['POST', /^\/agents\/([a-z0-9-]+)\/trigger$/, async(m, url, body) => {
    const answer = await requestAutoRun(m[1], { note: body?.note }, 'api');

    return { queued: true, run: answer.run };
  }, 'p'],
  /*
   * The Automations page: the events log and the runs (see the Automations section below).
   *
   * Fixed paths first, so that no automation's name can be read as one of them; the editor
   * refuses those names anyway.
   */
  ['GET', /^\/automations\/events$/, async(m, url) => automationEventsAnswer(url), 'p'],
  ['GET', /^\/automations\/events\/shadow$/, async(m, url) => shadowAnswer(url), 'p'],
  ['GET', /^\/automations\/events\/([a-z]{2}-[0-9a-f]{12})$/, async(m) => {
    autoFresh();
    const event = auto.events.find((e) => e.id === m[1]);

    if (!event) {
      throw failure(404, 'That event is no longer in the log.');
    }

    return { event: { ...event, muted: autoMuted(event) } };
  }, 'p'],
  // Read GitHub now rather than at the end of the three minutes. Recorded by whichever process
  // holds the lease, so the answer may be "asked"; the log shows the result.
  ['POST', /^\/automations\/events\/poll$/, async() => {
    autoFresh();
    if (auto.holder) {
      await pollGithubEvents(true);

      return { polled: true, github: auto.state.status.github };
    }
    auto.pollNext = 0;

    return { polled: false };
  }, 'p'],
  ['PUT', /^\/automations\/mutes$/, async(m, url, body, req) => {
    // The caller's own (P2.9): refused before Finish, so nobody's lands in anybody's (2.2).
    await personHere(req);
    const list = Array.isArray(body?.workspaces) ? body.workspaces : [];
    const mutes = [...new Set(list.filter((w) => typeof w === 'string' && /^[a-z0-9][a-z0-9-]{0,120}$/.test(w)))].sort();
    const state = autoReadJson(autoPath('state.json'), null) || freshAutoState();

    state.mutes = mutes;
    autoWriteJson(autoPath('state.json'), state);
    if (auto.state) {
      auto.state.mutes = mutes;
    }

    return { mutes };
  }, 'p'],
  ['GET', /^\/vpn$/, async(m, url, body, req) => {
    const caller = await routeGuard.caller(req);

    if (caller?.admin !== true) {
      return { phase: 'unavailable', adminOnly: true, asks: [] };
    }

    return vpnStatus(await personOf(req));
  }, 'p:me'],
  ['POST', /^\/vpn\/request$/, async(m, url, body, req) => vpnRequest(req, body || {}, url.searchParams.get('wait')), 'a'],
  ['POST', /^\/vpn\/login$/, async(m, url, body, req) => vpnLogin(req, body || {}), 'a'],
  ['POST', /^\/vpn\/logout$/, async() => {
    try {
      return await vpnControl('POST', '/logout');
    } finally {
      vpnChanged();
    }
  }, 'a'],
  ['POST', /^\/vpn\/dismiss$/, async() => {
    const doc = await vpnDoc();

    await vpnWriteDoc({ ...doc, dismissedAt: new Date().toISOString() });

    return { dismissed: true };
  }, 'a'],
  ['GET', /^\/automations\/team$/, async() => {
    autoFresh();

    return { team: auto.state.team || [] };
  }, 'p'],
  ['PUT', /^\/automations\/team$/, async(m, url, body, req) => {
    await personHere(req);
    const list = Array.isArray(body?.team) ? body.team : [];
    const team = [...new Set(list.map((w) => String(w || '').trim().replace(/^@/, '')).filter((w) => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(w)))].sort((a, b) => a.localeCompare(b));
    const state = autoReadJson(autoPath('state.json'), null) || freshAutoState();

    state.team = team;
    autoWriteJson(autoPath('state.json'), state);
    if (auto.state) {
      auto.state.team = team;
    }

    return { team };
  }, 'p'],
  ['GET', /^\/automations\/status$/, async() => automationStatusAnswer(), 'p'],
  // The definitions dev-api runs, from the informer's copy and pushed when one is saved or removed:
  // what the Automations page listed through Steve every 15 s.
  ['GET', /^\/automations\/defs$/, async() => ({ defs: await automationDefs() }), 'p'],
  // Every workspace's status - stage, what it needs, title, links, the agent - as dev-api derives
  // it (the Workspace statuses section). The dashboard reads this instead of GitHub.
  ['GET', /^\/workspaces\/status$/, async() => {
    freshWorkspaceStatuses();

    return workspaceStatusDoc();
  }, 'p'],
  ['POST', /^\/workspaces\/([a-z0-9][a-z0-9-]{0,120})\/status\/refresh$/, async(m) => refreshWorkspaceStatus(m[1]), 'p:ws1'],
  ['GET', /^\/automations\/runs\/(r[0-9a-z]{10,24})$/, async(m) => automationRunAnswer(m[1]), 'p'],
  ['POST', /^\/automations\/runs\/(r[0-9a-z]{10,24})\/stop$/, async(m) => stopAutoRun(m[1]), 'p'],
  ['GET', /^\/automations\/([a-z0-9-]+)\/runs$/, async(m) => {
    const runs = autoRuns(m[1]);

    // Runs from before the history moved to the disk were kept in a ConfigMap beside the definition: phase 1's person's.
    return { runs: runs.length || !autoAdopted(partsPerson()) ? runs.slice().reverse() : ((await readDoc(`dev-agent-runs-${ m[1] }`, 'runs.json').catch(() => null)) || []).slice().reverse() };
  }, 'p'],
  ['POST', /^\/automations\/([a-z0-9-]+)\/run$/, async(m, url, body, req) => {
    await personHere(req);

    return requestAutoRun(m[1], body || {});
  }, 'p'],
  ['DELETE', /^\/automations\/([a-z0-9-]+)\/runs$/, async(m) => {
    dropAutoRuns(m[1]);

    return { ok: true };
  }, 'p'],
  // An automation's definition, written by dev-api since C4b (automation-writes.mjs). After the
  // routes above, so /automations/mutes and /automations/team stay theirs.
  // The caller's own (P2.9): in their scope, and refused for someone whose write would land in dev-system (2.2).
  ['PUT', /^\/automations\/([a-z0-9-]+)$/, async(m, url, body, req) => automationWrites.save(m[1], body, req, { scope: people.scope(await personHere(req)) }), 'p'],
  ['DELETE', /^\/automations\/([a-z0-9-]+)$/, async(m, url, body, req) => automationWrites.remove(m[1], { scope: people.scope(await personHere(req)) }), 'p'],
  // Named by its owner (P2.9, F29.1): the guard lets only them through (p:auto1), and the work is done as them.
  ['PUT', /^\/automations\/([a-z0-9][a-z0-9.-]{0,200})\/([a-z0-9-]+)$/, async(m, url, body, req) => autoAs(m[1], (scope) => automationWrites.save(m[2], body, req, { scope })), 'p:auto1'],
  ['DELETE', /^\/automations\/([a-z0-9][a-z0-9.-]{0,200})\/([a-z0-9-]+)$/, async(m) => autoAs(m[1], (scope) => automationWrites.remove(m[2], { scope })), 'p:auto1'],
  ['POST', /^\/automations\/([a-z0-9][a-z0-9.-]{0,200})\/([a-z0-9-]+)\/run$/, async(m, url, body) => autoAs(m[1], () => requestAutoRun(m[2], body || {})), 'p:auto1'],
  ['DELETE', /^\/automations\/([a-z0-9][a-z0-9.-]{0,200})\/([a-z0-9-]+)\/runs$/, async(m) => autoAs(m[1], () => {
    dropAutoRuns(m[2]);

    return { ok: true };
  }), 'p:auto1'],
  /*
   * The workspace projection this process writes, served rather than read from its ConfigMap.
   *
   * The sidebar has always read it - straight from `/v1/configmaps/dev-system/dev-workspaces`
   * through Steve, every five seconds, in every tab. Here it is as a path, so it can be watched
   * on the event socket instead of fetched on a timer. Same document, same shape, no projection
   * of its own to drift.
   */
  ['GET', /^\/registrar$/, async(m, url, body, req) => registrarAnswerFor(req), 'p'],
  // The workspaces on another cluster, for the agent pod's registrar-state.sh, which reported them by
  // LISTing every Installation itself every 15 s. A 503 while the informer cannot vouch for its copy:
  // the script then lists them itself, as before.
  ['GET', /^\/registrar\/downstream$/, async() => registrarDownstream(), 'p'],
  // What a page reads before it considers doing this work itself. See housekeeping.mjs.
  ['GET', /^\/housekeeping$/, async() => ({
    housekeeping: !noInstallations.has(HOUSEKEEPER) && sweepsAreWorking(lastHousekeeping) && await canWriteWorkspaces(),
    everyMs:      SWEEP_EVERY_MS,
    last:         lastHousekeeping,
    keeps:        wsKeeps,
  }), 'a'],
  ['GET', /^\/workspaces$/, async(m, url, body, req) => {
    const [caller, person] = await Promise.all([
      routeGuard.caller(req).catch(() => null),
      personOf(req).catch(() => null),
    ]);
    // S32 & P5.4: default to caller's own workspaces (`scope=mine`), even for admins; `scope=all` is admin-only;
    // P6.3: `scope=shared` returns workspaces in other people's projects where caller is collaborator or viewer (excluding private, N3.2).
    const scope = url.searchParams.get('scope') || 'mine';
    const scopeAll = scope === 'all' && caller?.admin === true;
    const scopeShared = scope === 'shared';
    const mine = new Set([person?.owner, ...(caller?.names || [])].filter(Boolean));
    // The informer's Installations that carry the label, as the LIST with that selector answered.
    const held = kube.list('instances')?.filter((i) => i.metadata?.labels?.[LABEL_WORKSPACE]);
    const list = held ? { items: held } : await k8s(`${ INSTANCES }?labelSelector=${ LABEL_WORKSPACE }`);
    const [usersRes, records] = await Promise.all([
      meUsers.get().catch(() => null),
      people.people().catch(() => []),
    ]);
    const users = Array.isArray(usersRes) ? usersRes : (usersRes?.items || []);
    const ownerNames = accessPeopleOwnerDisplayNames({ users, records: records || [] });
    const memberships = scopeShared
      ? (projectMembersState.current || await projectMembersLoadAll({ k8s, records: records || [] }).catch(() => null))
      : projectMembersState.current;
    const homeDir = person?.userId ? `${ PERSON_RECORD_MOUNTS.users }/${ person.userId }` : '';
    const seenMap = scopeShared && homeDir ? membersReadSeen({ fs, path, homeDir }) : {};

    return {
      workspaces: (list.items || [])
        .filter((instance) => {
          if (scopeAll) {
            return true;
          }
          const wsOwner = String(instance.metadata?.labels?.['dev.rancher.io/owner'] || '');

          if (scopeShared) {
            if (!wsOwner || mine.has(wsOwner) || instance.spec?.app === PREVIEW_APP || instance.metadata?.deletionTimestamp) {
              return false;
            }
            const role = projectMembersCallerRole({ caller, workspace: instance, memberships });

            return role === 'collaborator' || role === 'viewer';
          }

          return wsOwner ? mine.has(wsOwner) : caller?.admin === true;
        })
        .map((instance) => {
          const wsName = instance.metadata.labels[LABEL_WORKSPACE];
          const owner = String(instance.metadata.labels['dev.rancher.io/owner'] || '');
          const shareRole = scopeShared ? projectMembersCallerRole({ caller, workspace: instance, memberships }) : '';
          const entry = scopeShared && owner ? (memberships?.byOwner?.get(owner) || memberships?.byOwnerUserId?.get(owner)) : null;

          return {
            name:             wsName,
            namespace:        instance.spec?.namespace || `dev-${ wsName }`,
            app:              instance.spec?.app || '',
            cluster:          instance.metadata.labels[LABEL_CLUSTER] || 'local',
            // Which repository it is for, so a caller that can now choose one can also read back
            // what it got. Resolved the same way workspaceFromInstance resolves it, because a
            // second answer to "which repository is this workspace for" is how the pages came to
            // ask GitHub about the wrong one.
            repo:             String(instance.spec?.values?.repo || '') || DEFAULT_REPO,
            createdAt:        instance.metadata.creationTimestamp,
            // Who made it (LABEL_OWNER), so a page can tell a person's first workspace from anybody's (setup-status).
            owner,
            ownerDisplayName: accessPeopleResolveOwnerDisplayName(owner, { users, map: ownerNames }),
            ...(scopeShared ? {
              shareRole,
              ownerRemoved: entry?.ownerState === 'removed',
              unseen:       !seenMap[wsName],
            } : {}),
          };
        }),
    };
  }, 'p'],
  // Step 17: the workspaces that are one piece of work, by their identity labels (workspacesForAnswer).
  ['GET', /^\/workspaces\/for$/, async(m, url, body, req) => workspacesForAnswer(url, req), 'p'],
  /*
   * The one way a workspace is made, has work started in it, or is removed - for the pages, the
   * automations and an agent alike. See "Workspaces: the one service" below, and setupRequest in
   * workspace-setup.mjs for the body: `{name, repo?, title?, app?, rancherUrl?, role?, context?,
   * create?, message?: {prompt, title?, conversation?, from?, context?, cli?, find?, open?}}`.
   *
   * Answers once the Installation exists and the conversation is registered with its message
   * queued; the setup that carries the rest is `GET /workspaces/{name}/setup`, pushed as it moves.
   */
  ['POST', /^\/workspaces$/, async(m, url, body, req) => workspaceRequest(body, req, { wait: Number(url.searchParams.get('wait')) || 0 }), 'p'],
  // Step 13: a person's preferences by key, the page's one write of them, recorded with who wrote them;
  // and the document as it stands, which is what a page watching /prefs/<owner> on the hub is sent
  // (prefs-writes.mjs). C4a's whole-field PUT, kept one release for tabs on an older one, went in step 21.
  ['PATCH', /^\/prefs\/([a-z0-9][a-z0-9.-]{0,200})$/, async(m, url, body, req) => prefsWrites.patch(m[1], body, req), 'p:prefs1'],
  ['GET', /^\/prefs\/([a-z0-9][a-z0-9.-]{0,200})$/, async(m) => prefsWrites.read(m[1]), 'p:prefs1'],
  ['GET', /^\/prefs\/([a-z0-9][a-z0-9.-]{0,200})\/layout$/, async(m) => layoutStore.read(await prefsScopeOf(m[1])), 'p:prefs1'],
  ['PUT', /^\/prefs\/([a-z0-9][a-z0-9.-]{0,200})\/layout$/, routeText(async(m, url, body) => layoutChange(m[1], (person) => layoutStore.write(person, typeof body?.text === 'string' ? body.text : body?.layout))), 'p:prefs1'],
  ['DELETE', /^\/prefs\/([a-z0-9][a-z0-9.-]{0,200})\/layout$/, async(m) => layoutChange(m[1], (person) => layoutStore.remove(person)), 'p:prefs1'],
  // A stage held by hand, or let go: the one write of a manual stage since step 9 (stage-writes.mjs).
  ['PUT', /^\/workspaces\/([a-z0-9][a-z0-9-]{0,120})\/stage$/, async(m, url, body, req) => stageChoose(m[1], body, req), 'p:ws1'],
  ['GET', /^\/workspaces\/setup$/, async(m, url, body, req) => {
    wsSetupLoad();
    const [caller, person] = await Promise.all([
      routeGuard.caller(req).catch(() => null),
      personOf(req).catch(() => null),
    ]);
    const scopeAll = url.searchParams.get('scope') === 'all' && caller?.admin === true;
    const mine = new Set([person?.owner, ...(caller?.names || [])].filter(Boolean));
    const held = kube.list('instances') || [];
    const ownerByWs = new Map(held.map((i) => [String(i.metadata?.labels?.[LABEL_WORKSPACE] || i.metadata?.name || ''), String(i.metadata?.labels?.['dev.rancher.io/owner'] || '')]));

    return {
      setups: [...wsSetup.records.values()]
        .filter((r) => {
          if (scopeAll) {
            return true;
          }
          const wsOwner = ownerByWs.get(String(r?.name || '')) || '';

          return wsOwner ? mine.has(wsOwner) : caller?.admin === true;
        })
        .map(setupSummary)
        .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))),
    };
  }, 'p'],
  ['GET', /^\/workspaces\/([a-z0-9][a-z0-9-]{0,40})\/setup$/, async(m) => {
    wsSetupLoad();

    return { name: m[1], setup: setupSummary(wsSetup.records.get(m[1])) };
  }, 'p:ws1'],
  // Try a stopped or waiting setup again now, from the step it is on.
  ['POST', /^\/workspaces\/([a-z0-9][a-z0-9-]{0,40})\/setup\/retry$/, async(m) => {
    wsSetupLoad();
    const record = wsSetup.records.get(m[1]);

    if (!record) {
      throw failure(404, `${ m[1] } has no setup to retry.`);
    }
    if (record.state !== 'done') {
      setupResumed(record);
      wsSetupSave(record);
      wsSetupKick(m[1]);
    }

    return { name: m[1], setup: setupSummary(record) };
  }, 'p:ws1'],
  /*
   * A Rancher token a dashboard minted for a setup waiting on one (`needs: 'rancher-token'`). Kept in
   * memory for the setup's next attempt, written only into the workspace's own .env, never logged.
   * Only from a dashboard: a workspace's own pod has no business handing another one a token.
   */
  ['POST', /^\/workspaces\/([a-z0-9][a-z0-9-]{0,40})\/rancher-token$/, async(m, url, body, req) => {
    if ((await callerOf(req).catch(() => ({}))).workspace) {
      throw failure(403, 'A token is handed over by a dashboard, not from inside a workspace.');
    }
    // Only by the person whose workspace it is (onboarding P3, criterion 22): a workspace never runs on another's token.
    const owned = await k8s(`${ INSTANCES }/${ m[1] }`).catch(() => null);

    if (!wsTokenOwnerMayHand(owned?.metadata?.labels?.['dev.rancher.io/owner'], await secretOwnerOf(req).catch(() => ''))) {
      throw failure(403, 'Only the person whose workspace it is hands it a Rancher token.');
    }
    const token = String(body?.token || '');

    if (!/^[A-Za-z0-9_-]+:[A-Za-z0-9]+$/.test(token)) {
      throw failure(400, 'Send {"token": "<name>:<secret>", "rancher": "<the Rancher it was minted on>"}.');
    }
    const rancher = String(body?.rancher || '').replace(/\/+$/, '');

    wsSetup.tokens.set(m[1], { token, at: Date.now(), rancher: /^https?:\/\/[^'\s]+$/.test(rancher) ? rancher : '' });
    // Kept in the person's own namespace (multi-user P1.6a), where the Rancher helper fetches it under a proof: only
    // for the owner the aggregator vouched for, since where a call came from proves nobody.
    const owner = String(owned?.metadata?.labels?.['dev.rancher.io/owner'] || '');

    if (owner && req.devCaller && owner === await secretOwnerOf(req).catch(() => '')) {
      const userId = await wsPersonId(owner);

      if (userId) {
        await personNamespaceTokenWrite({
          k8s, userId, owner, token, rancher: /^https?:\/\/[^'\s]+$/.test(rancher) ? rancher : '', reader: WS_PERSON_READER,
        }).catch((e) => console.log(`[dev-api] keeping ${ owner }'s workspace token failed: ${ e?.status || '' } ${ String(e?.message || e).slice(0, 160) }`));
      }
    }
    wsSetupLoad();
    const record = wsSetup.records.get(m[1]);

    if (record && record.state === 'waiting') {
      setupResumed(record);
      wsSetupSave(record);
      wsSetupKick(m[1]);
    }

    return { name: m[1], taken: true, setup: setupSummary(record) };
  }, 'p:ws1'],
  /*
   * Claim the mint of the Rancher token a setup is waiting on (step 11): `{"by": "<the tab>"}`. Every
   * open tab hears the wait, and only the one holding the claim mints, so a wait costs one token
   * however many tabs are open (workspace-setup.mjs, setupTokenClaim). A 200 either way, `{claimed,
   * retryInMs, why}`: losing is an answer, not a failure, and a 404 is a dev-api from before the claim.
   */
  ['POST', /^\/workspaces\/([a-z0-9][a-z0-9-]{0,40})\/rancher-token\/claim$/, async(m, url, body, req) => {
    if ((await callerOf(req).catch(() => ({}))).workspace) {
      throw failure(403, 'A token is minted by a dashboard, not from inside a workspace.');
    }
    // Somebody else's tab never mints for this workspace: losing the claim is the answer, so it waits for its own person.
    const claimed = await k8s(`${ INSTANCES }/${ m[1] }`).catch(() => null);

    if (!wsTokenOwnerMayHand(claimed?.metadata?.labels?.['dev.rancher.io/owner'], await secretOwnerOf(req).catch(() => ''))) {
      return {
        name: m[1], claimed: false, retryInMs: 10 * 60_000, why: 'Only the person whose workspace it is mints its Rancher token.',
      };
    }
    const by = String(body?.by || '');

    if (!SETUP_CLAIMANT.test(by)) {
      throw failure(400, 'Send {"by": "<the name this dashboard gives itself>"}.');
    }
    wsSetupLoad();
    const record = wsSetup.records.get(m[1]);
    const { changed, ...answer } = setupTokenClaim(record, by);

    // On the shared disk, so another process in a roll sees the claim; the rev is not moved, as no page needs it.
    if (changed) {
      wsSetupSave(record);
    }

    // The owner, so the page describes the token it mints as that person's workspace token (P1.6a).
    return { name: m[1], ...answer, owner: String(claimed?.metadata?.labels?.['dev.rancher.io/owner'] || '') };
  }, 'p:ws1'],
  /*
   * Deprecated, and taken out in the release after this one. It held off the idle stop, which is gone
   * (designs/workspace-start); a page of the release before still says it every five minutes, so it is
   * answered and nothing is done.
   */
  ['POST', /^\/workspaces\/([a-z0-9][a-z0-9-]{0,40})\/presence$/, async() => ({}), 'p:ws1'],
  // Multi-user P6.4: record that caller has seen a shared workspace, clearing its unseen pulse indicator.
  ['POST', /^\/workspaces\/([a-z0-9][a-z0-9-]{0,40})\/seen$/, async(m, url, body, req) => {
    const person = await personHere(req);
    const homeDir = person?.userId ? `${ PERSON_RECORD_MOUNTS.users }/${ person.userId }` : '';

    return { ok: true, ...membersMarkSeen({ fs, path, homeDir, workspace: m[1] }) };
  }, 'p:ws1'],
  // Prepare a workspace for a page that is opening it; cheap when it already is. `?force=1` redoes it.
  ['POST', /^\/workspaces\/([a-z0-9][a-z0-9-]{0,40})\/prepare$/, async(m, url) => workspacePrepare(m[1], url.searchParams.get('force') === '1'), 'p:ws1'],
  // The Review tab's deepening, run here under a setup proof: the page never holds one (r1-release-proof.md section 3).
  ['POST', /^\/workspaces\/([a-z0-9][a-z0-9-]{0,40})\/review\/deepen$/, async(m) => workspaceReviewDeepen(m[1]), 'p:ws1'],
  // node_modules linked from the owner's template of the lockfile's hash, and the template made from a tree's own
  // install (tree-links.mjs, P1.9a): asked by that workspace's pod alone, which will not see the template itself.
  ['POST', /^\/workspaces\/([a-z0-9][a-z0-9-]{0,40})\/node-modules$/, async(m, url) => treeLinks.install(m[1], url.searchParams.get('hash')), 'w:ws1'],
  ['POST', /^\/workspaces\/([a-z0-9][a-z0-9-]{0,40})\/node-modules\/template$/, async(m, url) => treeLinks.template(m[1], url.searchParams.get('hash')), 'w:ws1'],
  /*
   * A ticket for one command in this workspace (multi-user P1.6a, rev1 section 2a): `{"origin": "dev-shell"|"page",
   * "conversation"?}`, answered `{ ticket, expires }`, good once for ten seconds. Minted for dev-shell in the agent
   * pod or for the page as a person, in the name of the workspace's owner as it is now; never for the workspace's
   * own pod, whose bare shell is what the proof is there to tell apart. Never logged: it is a credential while it lasts.
   */
  ['POST', /^\/workspaces\/([a-z0-9][a-z0-9-]{0,40})\/proofs$/, async(m, url, body, req) => {
    const origin = String(body?.origin || '');
    const caller = await routeGuard.caller(req);
    const wants = { 'dev-shell': 'agent', page: 'person' }[origin];

    if (!wants) {
      throw failure(400, 'Send {"origin": "dev-shell" or "page"}: dev-api mints the setup tickets itself.');
    }
    if (caller.class !== wants) {
      throw failure(403, `A ${ origin } ticket is minted for ${ wants === 'agent' ? 'dev-shell in the agent pod' : 'a person\'s page' }, not for this caller.`);
    }
    const inst = await k8s(`${ INSTANCES }/${ m[1] }`).catch(() => null);
    const owner = String(inst?.metadata?.labels?.['dev.rancher.io/owner'] || '');
    const memberships = projectMembersState.current || (owner ? await projectMembersLoadAll({ k8s, records: await people.people().catch(() => []) }).catch(() => null) : null);
    const role = owner
      ? projectMembersCallerRole({ caller, workspace: inst || { name: m[1], owner }, memberships })
      : (caller.admin === true ? 'owner' : 'none');

    if (role !== 'owner' && role !== 'collaborator') {
      throw failure(403, 'no such workspace here, or not yours');
    }
    if (!wsProofKeys) {
      throw failure(503, 'No proof key is here yet; the command runs without one. Ask again in a minute.');
    }
    const actorOwner = role === 'collaborator' ? String((caller.names || [])[0] || owner) : owner;
    const minted = proofMint({
      crypto, keys: wsProofKeys, workspace: m[1], person: actorOwner, origin, conversation: String(body?.conversation || ''),
    });

    if (role === 'collaborator') {
      const actorUid = String(caller.userId || caller.username || '');
      const ns = `dev-${ m[1] }`;

      if (actorUid) {
        await collabExecEnsure({
          k8s, workspace: m[1], namespace: ns, userId: actorUid, owner,
        }).catch(() => null);
        const [execTarget, gitName, gitEmail] = await Promise.all([
          collabExecPodFor({ k8s, workspace: m[1], namespace: ns, userId: actorUid }).catch(() => null),
          secretFromStores('GIT_NAME', actorOwner).catch(() => ''),
          secretFromStores('GIT_EMAIL', actorOwner).catch(() => ''),
        ]);

        if (execTarget) {
          return {
            ...minted,
            execDeploy:  execTarget.execDeploy,
            execPod:     execTarget.execDeploy,
            execPodName: execTarget.execPod,
            actorUid:    execTarget.uid,
            umask:       '002',
            actor:       { userId: actorUid, owner: actorOwner },
            gitName:     String(gitName || ''),
            gitEmail:    String(gitEmail || ''),
          };
        }
      }
    }

    return minted;
  }, 'p:ws1'],
  // Start or stop one: `{"running": true|false}`, and `"manual": true` for a person's Restart (wsStartAsked).
  ['POST', /^\/workspaces\/([a-z0-9][a-z0-9-]{0,40})\/running$/, async(m, url, body, req) => {
    await wsRequireAdminReasonIfOther(m[1], req, body, `POST /workspaces/${ m[1] }/running`);

    return wsStartAsked(m[1], body?.running !== false, body?.manual === true);
  }, 'p:ws1'],
  // Where a local workspace's start is, for its page to draw while it has no running pod (wsStartAnswer).
  ['GET', /^\/workspaces\/([a-z0-9][a-z0-9-]{0,40})\/start$/, async(m) => wsStartAnswer(m[1]), 'p:ws1'],
  // Which nav group it is in: `{"role": "review"}`.
  ['PUT', /^\/workspaces\/([a-z0-9][a-z0-9-]{0,40})\/role$/, async(m, url, body) => workspaceRole(m[1], String(body?.role || '')), 'p:ws1'],
  /*
   * Remove a workspace: its conversations, tools, Installation, shares, bindings and Rancher token, and
   * with `?tree=1` its tree on the node (its artifacts kept under .artifacts first). Without `tree`, the
   * tree stays, listed as a workspace with nothing running, until somebody deletes it from the page -
   * what an agent giving back a workspace it borrowed wants.
   */
  ['DELETE', /^\/workspaces\/([a-z0-9][a-z0-9-]{0,40})$/, async(m, url, body, req) => {
    await wsRequireAdminReasonIfOther(m[1], req, body, `DELETE /workspaces/${ m[1] }`);

    return workspaceDelete(m[1], { tree: url.searchParams.get('tree') === '1' });
  }, 'p:ws1'],

  // -- Tools ---------------------------------------------------------------------------------
  //
  // What a leased workspace attaches when it needs it. Reachable by an agent from inside the
  // cluster (`$CLAUDE_HARNESS_API/tools/...`, which is what `bin/tools` calls) and by the page.
  ['GET', /^\/tools$/, async(m, url, body, req) => {
    const [namespaces, instances, person, callerInfo] = await Promise.all([
      Promise.resolve(kubeList('toolNamespaces')).then((l) => l || k8s(`/api/v1/namespaces?labelSelector=${ encodeURIComponent(LABEL_TOOL) }`).catch(() => ({ items: [] }))),
      Promise.resolve(kubeList('instances')).then((l) => l || k8s(INSTANCES).catch(() => ({ items: [] }))),
      personOf(req).catch(() => null),
      routeGuard.caller(req).catch(() => null),
    ]);
    const ownerByWs = new Map((instances?.items || []).map((i) => [String(i.metadata?.name || ''), String(i.metadata?.labels?.['dev.rancher.io/owner'] || '')]));
    const callerOwner = String(person?.owner || '');
    const isAdmin = callerInfo?.admin === true;
    const configured = toolLimitsFrom(devSettings()?.toolLimits);
    const activeByKind = {};
    const tools = [];

    for (const ns of namespaces.items || []) {
      const kind = ns.metadata?.labels?.[LABEL_TOOL];
      const ws = ns.metadata?.labels?.[LABEL_TOOL_OF];

      if (!kind || !ws) {
        continue;
      }
      if (!ns.metadata?.deletionTimestamp) {
        activeByKind[kind] = (activeByKind[kind] || 0) + 1;
      }
      const wsOwner = ownerByWs.get(ws) || '';
      const wsInst = (instances?.items || []).find((i) => String(i.metadata?.name || '') === ws);
      const wsRole = wsOwner && wsOwner !== callerOwner && projectMembersState.current
        ? projectMembersCallerRole({ caller: callerInfo, workspace: wsInst || { name: ws, owner: wsOwner }, memberships: projectMembersState.current })
        : '';

      // F23.1 & P6.3: filter to caller's own workspaces, shared workspaces (collaborator/viewer), or unowned for admins.
      if (wsOwner ? (wsOwner !== callerOwner && wsRole !== 'collaborator' && wsRole !== 'viewer') : !isAdmin) {
        continue;
      }
      // F23.2: strip `login.password` from every item in `GET /tools`; `GET /tools/:ws/rancher` keeps it.
      const item = await podTool(ws, kind).catch(() => ({ kind, workspace: ws, running: true }));

      if ((userToolIsKind(kind) || item.userTool) && wsOwner && wsOwner !== callerOwner) {
        const ownerName = await userToolOwnerDisplayName(item.ownerUid || '', item.owner || wsOwner);

        tools.push({
          kind,
          workspace:      ws,
          running:        true,
          ready:          Boolean(item.ready),
          label:          item.label || kind,
          ownerName,
          proxy:          item.proxy || '',
          userTool:       true,
          memberOpenOnly: true,
          ...(isAdmin ? { adminCanStop: true } : {}),
        });
      } else {
        tools.push(toolStripPassword(item));
      }
    }

    const clusterFull = Object.fromEntries(
      Object.keys(configured.cluster).map((k) => [k, (activeByKind[k] || 0) >= configured.cluster[k]]),
    );

    return {
      tools,
      limits:      { perPerson: configured.perPerson, cluster: configured.cluster },
      clusterFull,
    };
  }, 'p:me'],
  ['GET', /^\/tools\/([a-z0-9-]+)$/, async(m, url, body, req) => {
    const [list, caller, inst] = await Promise.all([
      toolsOf(m[1]),
      req ? routeGuard.caller(req).catch(() => null) : Promise.resolve(null),
      installationNamed(m[1]).catch(() => null),
    ]);
    const role = caller && inst ? projectMembersCallerRole({ caller, workspace: inst, memberships: projectMembersState.current }) : 'owner';
    const userTools = await userToolsForWorkspace(m[1], inst, role, caller);
    const allTools = [...(list || []), ...userTools];

    return {
      workspace: m[1],
      tools:     role === 'viewer' ? allTools.map((item) => toolStripPassword(item)) : allTools,
    };
  }, 'p:ws1'],
  // Fresh, and kept for the /tools reads: the Tools page changes pause and pin on the master's own
  // cluster, out of dev-api's sight, and reads this back to see them take effect.
  ['GET', /^\/rancher-master$/, async() => rancherMasterHeld.get(true), 'p'],
  ['PUT', /^\/rancher-master$/, async(m, url, body) => {
    const host = String(body?.host || '');

    if (!/^[a-z0-9.-]+$/.test(host)) {
      throw failure(400, 'Send the host it is served on, and where: {host, url, cluster, rancher, rancherUrl}.');
    }
    await writeDoc(RANCHER_MASTER_DOC, 'state', {
      host, url: String(body.url || `https://${ host }/dashboard/`), cluster: String(body.cluster || ''), rancher: String(body.rancher || ''), rancherUrl: String(body.rancherUrl || ''), since: new Date().toISOString(),
    });
    rancherMasterHeld.forget();
    toolsMoved();

    return rancherMaster();
  }, 'a'],
  ['DELETE', /^\/rancher-master$/, async() => {
    await writeDoc(RANCHER_MASTER_DOC, 'state', null);
    rancherMasterHeld.forget();
    toolsMoved();

    return { installed: false };
  }, 'a'],
  ['GET', /^\/tools\/([a-z0-9-]+)\/([a-z0-9-]+)$/, async(m, url, body, req) => toolState(m[1], m[2], req), 'p:tool1'],
  // The live build is always on (liveAlwaysTick keeps it): no route starts or stops it.
  ['POST', /^\/tools\/([a-z0-9-]+)\/([a-z0-9-]+)$/, async(m, url, body, req) => {
    if (m[2] === LIVE_SLOT_KIND) {
      throw failure(409, LIVE_SLOT_ALWAYS_ON);
    }

    return startTool(m[1], m[2], body, req);
  }, 'p:tool1'],
  ['POST', /^\/tools\/([a-z0-9-]+)\/([a-z0-9-]+)\/renew$/, async(m, url, body, req) => renewTool(m[1], m[2], body?.minutes, req), 'p:tool1'],
  ['POST', /^\/tools\/([a-z0-9-]+)\/([a-z0-9-]+)\/stop$/, async(m, url, body, req) => adminStopUserTool(m[1], m[2], req, body || {}), 'a'],
  ['GET', /^\/tools\/([a-z0-9-]+)\/([a-z0-9-]+)\/logs$/, async(m, url, body, req) => toolLogs(m[1], m[2], url.searchParams.get('tail'), req), 'p:tool1'],
  ['DELETE', /^\/tools\/([a-z0-9-]+)\/([a-z0-9-]+)$/, async(m, url, body, req) => {
    if (m[2] === LIVE_SLOT_KIND) {
      throw failure(409, LIVE_SLOT_ALWAYS_ON);
    }

    return stopTool(m[1], m[2], req);
  }, 'p:tool1'],
  // The live slot (live dev, Phase 1): who holds it, the tool, and its build; and a hold on the build served now.
  // An administrator's for the reason /system/health is: the page's probe reads it first, before Finish too (P2.15).
  ['GET', /^\/live$/, async() => liveSlotAnswer(), 'a'],
  ['POST', /^\/live\/hold\/(\d{1,3})$/, async(m, url, body, req) => liveSlotHold(Number(m[1]), req), 'a'],
  // Live dev Phase 5b: an experiment's Ship pushed main; the release runner builds and publishes it.
  ['POST', /^\/live\/shipped$/, async(m, url, body, req) => releaseRunnerShipped(body, req), 'w'],

  // The harness's /my-work API, as far as its skills need it.
  ['GET', /^\/rancher\/versions$/, (m, url) => rancherVersions(url), 'p'],
  ['GET', /^\/rancher\/image$/, (m, url) => rancherImageCheck(url), 'p'],
  // Confluence, passed on whole to external-services-api since step B2: the query as it came, so the
  // search's words, space, type, limit and CQL are read there, where the answer is made.
  ['GET', /^\/confluence\/search$/, (m, url) => confluenceCall(`/confluence/search${ url.search }`), 'p'],
  ['GET', /^\/confluence\/pages\/(\d+)$/, (m) => confluenceCall(`/confluence/pages/${ m[1] }`), 'p'],
  /*
   * A pull request and its review, by number. Every route under /my-work/pr/{n} is served at
   * /my-work/pr/{owner}/{name}/{n} too (step 14: prKeyedUrl), which names the repository; the
   * number-only form is the alias the skills still call, resolved and logged by prRepoOf.
   */
  ['GET', /^\/my-work\/pr\/(\d+)$/, async(m, url) => prContext(await prRepoOf(url, m[1]), Number(m[1]), url.searchParams), 'p'],
  /*
   * The GitHub store, which is external-services-api's since step B1 (ext-api/github-service.mjs):
   * the issues and pull requests the workspaces are about, and any a page has asked for lately,
   * held there and kept current. The list carries a line per item; an item's own path carries all
   * of it. Passed through as the service answers; both are watchable here, and pushed as its change
   * stream says they move (followGithub).
   */
  ['GET', /^\/github\/items$/, async() => githubCall('/github/items'), 'p'],
  ['GET', /^\/github\/items\/([\w.-]+)\/([\w.-]+)\/(\d+)$/, async(m) => githubCall(`/github/items/${ m[1] }/${ m[2] }/${ m[3] }`), 'p'],
  ['GET', /^\/github\/status$/, async() => githubCall('/github/status'), 'p'],
  // A page's change to GitHub, made by external-services-api and put on the store before any read.
  ['POST', /^\/github\/write$/, async(m, url, body) => ghWrite(body), 'p'],
  // A page that has just changed something on GitHub says so, and is answered once it is read.
  ['POST', /^\/github\/refresh$/, async(m, url, body) => {
    const refs = (Array.isArray(body?.items) ? body.items : [])
      .filter((r) => REPO_NAME.test(String(r?.repo || '')) && Number(r?.number) > 0)
      .slice(0, 20)
      .map((r) => ({ repo: String(r.repo), number: Number(r.number) }));

    if (!refs.length) {
      throw failure(400, 'Say which: {"items": [{"repo": "owner/name", "number": 1}]}.');
    }

    return githubCall('/github/refresh', { method: 'POST', body: { items: refs } });
  }, 'p'],
  // Whether evidence can be uploaded at all, before a review is submitted rather than after.
  ['GET', /^\/github\/session$/, () => githubBrowserSession(), 'p'],
  // Integrations something found unset, for the person's page to prompt (credential-asks.mjs). An agent asks for one
  // itself with { service, reason }; the person is its workspace's owner, as the store a call is answered from is.
  // The caller's own asks (2.5): by every name their record knows, so an ask made under an older name is still theirs.
  ['GET', /^\/secrets\/asks$/, async(m, url, body, req) => {
    const person = await personOf(req).catch(() => null);

    return credentialAskList(credentialAsks, Date.now(), [person?.owner, ...(person?.names || [])].filter(Boolean));
  }, 'p'],
  ['POST', /^\/secrets\/asks$/, async(m, url, body) => {
    const asked = credentialAskNote({
      service: body?.service, owner: await githubOwner().catch(() => ''), reason: body?.reason, from: body?.from,
    });

    if (!asked) {
      throw failure(400, 'service is one of confluence, figma, jira, vpn');
    }

    return { asked: true, note: 'The person is asked on their Workbench page; their token is used from the next call.' };
  }, 'p'],
  ['GET', /^\/github\/signin$/, async(m, url, body, req) => githubSigninStatus(await personHere(req)), 'p:me'],
  ['POST', /^\/github\/signin\/request$/, async(m, url, body, req) => githubSigninRequest(req, body || {}, url.searchParams.get('wait')), 'p:me'],
  ['POST', /^\/github\/signin\/dismiss$/, async(m, url, body, req) => {
    await githubSigninWrite([], await personHere(req));

    return { dismissed: true };
  }, 'p:me'],
  ['POST', /^\/github\/signin\/login$/, async(m, url, body, req) => githubLoginFor(await personHere(req)).start(body || {}), 'p:me'],
  ['POST', /^\/github\/signin\/otp$/, async(m, url, body, req) => githubLoginFor(await personHere(req)).otp(body || {}), 'p:me'],
  ['POST', /^\/github\/signin\/cancel$/, async(m, url, body, req) => githubLoginFor(await personHere(req)).cancel(), 'p:me'],
  ['POST', /^\/github\/signin\/signout$/, async(m, url, body, req) => githubBrowserSignOut(await personHere(req)), 'p:me'],
  // A credential checked with its provider before the page saves it (onboarding P3, P-5): external-services-api
  // asks the provider from the cluster, and the answer is what it meant, never the value or the provider's words.
  ['POST', /^\/connections\/check$/, async(m, url, body) => extServices.call('/connections/check', {
    what: 'connections', method: 'POST', body: { id: String(body?.id || ''), value: String(body?.value || ''), base: String(body?.base || ''), username: String(body?.username || '') }, owner: await githubOwner(), timeoutMs: 20_000,
  }), 'p'],
  ['GET', /^\/browser\/contexts$/, async(m, url, body, req) => browserContextsList(await personHere(req)), 'p:me'],
  ['POST', /^\/browser\/contexts\/([a-z0-9-]+)(?:\/([a-z0-9-]+))?$/, async(m, url, body, req) => browserContextFor(req, m[1], m[2] || ''), 'p:ws1'],
  ['DELETE', /^\/browser\/contexts\/([a-z0-9-]+)(?:\/([a-z0-9-]+))?$/, async(m, url, body, req) => browserContextClose(m[2] ? `${ m[1] }/${ m[2] }` : m[1], await personHere(req)), 'p:ws1'],
  ['DELETE', /^\/browser\/tabs\/([A-Za-z0-9]+)$/, async(m, url, body, req) => browserTabClose(m[1], await personHere(req)), 'p:me'],
  /*
   * The GitHub reads a page made itself, with the person's token, until step B4b: whose token it is,
   * the pickers (a repository's collaborators, a search of GitHub's users, a repository's releases),
   * the tracker's named issues, and the few live reads a review or a merge makes. Through
   * external-services-api, as the caller; the pickers held ten minutes and the issues one
   * (myWorkReads), the live reads not at all. The page needs no GitHub token for any of them.
   */
  ['GET', /^\/github\/viewer$/, async() => ({ login: await githubViewer() }), 'p'],
  ['GET', /^\/github\/read$/, async(m, url) => githubReadFor(url), 'p'],
  ['GET', /^\/github\/collaborators$/, async(m, url) => {
    const repo = myWorkRepoParam(url);

    return { repo, collaborators: await myWorkSides(partsPerson()).collaborators(repo) };
  }, 'p'],
  ['GET', /^\/github\/users$/, async(m, url) => {
    const q = String(url.searchParams.get('q') || '').trim().replace(/^@/, '');
    const limit = Math.min(Math.max(Math.floor(Number(url.searchParams.get('limit')) || 8), 1), 30);

    // Two characters at least, and only what a login can hold: anything else finds nobody worth offering.
    return { q, users: q.length >= 2 && /^[A-Za-z0-9-]+$/.test(q) ? await myWorkSides(partsPerson()).users(q, limit) : [] };
  }, 'p'],
  ['GET', /^\/github\/releases$/, async(m, url) => {
    const repo = myWorkRepoParam(url);
    const limit = Math.min(Math.max(Math.floor(Number(url.searchParams.get('limit')) || 30), 1), 100);

    return { repo, releases: await myWorkSides(partsPerson()).releases(repo, limit) };
  }, 'p'],
  ['GET', /^\/github\/issues$/, async(m, url) => githubIssuesFor(url), 'p'],
  ['GET', /^\/github\/project-view$/, async(m, url) => githubProjectView(String(url.searchParams.get('url') || '')), 'p'],
  // My Work's queues, served here since step B4b: GitHub's from the events poll, Jira's held a minute.
  ['GET', /^\/my-work\/queue$/, async() => myWorkQueueAnswer(), 'p'],
  ['POST', /^\/my-work\/queue\/refresh$/, async() => myWorkQueueRefresh(), 'p'],
  ['GET', /^\/my-work\/jira\/queue$/, async(m, url) => myWorkJiraQueue(url.searchParams.get('fresh') === '1'), 'p'],
  ['GET', /^\/my-work\/pr\/(\d+)\/comments$/, async(m, url) => (await localComments(await prRepoOf(url, m[1]), Number(m[1]))).map(decorate), 'p'],
  ['POST', /^\/my-work\/pr\/(\d+)\/comments$/, async(m, url, body) => {
    const num = Number(m[1]);
    const repo = await prRepoOf(url, num);
    const prLevel = body.level === 'pr' || !body.path;

    if (typeof body.body !== 'string' || !body.body.trim()) {
      throw failure(400, 'body is required');
    }

    return reviewDocs.turn(repo, num, async() => {
      const comments = await localComments(repo, num);
      const id = comments.reduce((max, c) => Math.max(max, c.id), 0) + 1;
      const now = new Date().toISOString();
      const created = {
        id,
        pr:           num,
        path:         prLevel ? '' : String(body.path),
        line:         prLevel || !Number.isFinite(body.line) ? null : body.line,
        start_line:   prLevel || !Number.isFinite(body.startLine) ? null : body.startLine,
        side:         body.side === 'LEFT' ? 'LEFT' : 'RIGHT',
        body:         body.body.trim(),
        status:       'pending',
        author:       typeof body.author === 'string' ? body.author.slice(0, 40) : 'agent',
        attachments:  cleanAttachments(body.attachments),
        created_at:   now,
        updated_at:   now,
        submitted_at: null,
      };

      comments.push(created);
      await saveComments(repo, num, comments);

      return decorate(created);
    });
  }, 'p'],
  ['PUT', /^\/my-work\/pr\/(\d+)\/comments\/(\d+)$/, async(m, url, body, req) => {
    const num = Number(m[1]);
    const repo = await prRepoOf(url, num);

    return reviewDocs.turn(repo, num, async() => {
      const comments = await localComments(repo, num);
      const existing = comments.find((c) => c.id === Number(m[2]));

      if (!existing) {
        throw failure(404, 'comment not found');
      }

      if (typeof body.body === 'string' && body.body.trim()) {
        existing.body = body.body.trim();
      }
      // 'skipped': set aside by "Ship it without comments", kept here and never posted; 'pending' restores it.
      if (body.status === 'approved' || body.status === 'pending' || body.status === 'skipped') {
        existing.status = body.status;
      }
      if (Number.isFinite(body.line)) {
        existing.line = body.line;
      }
      if (typeof body.path === 'string') {
        existing.path = body.path;
      }
      if (body.submitted_at !== undefined) {
        existing.submitted_at = body.submitted_at;
        // Who submitted it with their review, when known (C4a); unsubmitted, or by someone unknown, names no one.
        const by = body.submitted_at ? callerWriteName(req) : '';

        if (by) {
          existing.submitted_by = by;
        } else {
          delete existing.submitted_by;
        }
      }
      // A list replaces the evidence; an empty list detaches it all; nothing leaves it alone.
      if (body.attachments !== undefined) {
        existing.attachments = cleanAttachments(body.attachments);
      }
      existing.updated_at = new Date().toISOString();
      await saveComments(repo, num, comments);

      return decorate(existing);
    });
  }, 'p'],
  ['DELETE', /^\/my-work\/pr\/(\d+)\/comments\/(\d+)$/, async(m, url) => {
    const num = Number(m[1]);
    const repo = await prRepoOf(url, num);

    await reviewDocs.turn(repo, num, async() => saveComments(repo, num, (await localComments(repo, num)).filter((c) => c.id !== Number(m[2]))));

    return { ok: true };
  }, 'p'],
  ['GET', /^\/my-work\/pr\/(\d+)\/threads$/, async(m, url) => ({ threads: await prThreads(Number(m[1]), await prRepoOf(url, m[1])) }), 'p'],
  ['POST', /^\/my-work\/pr\/(\d+)\/reply-draft$/, async(m, url, body) => {
    const num = Number(m[1]);
    const repo = await prRepoOf(url, num);
    const text = typeof body?.body === 'string' ? body.body.trim() : '';
    let commentId = Number(body?.commentId) || 0;
    const threadId = typeof body?.threadId === 'string' ? body.threadId : '';

    if (!text) {
      throw failure(400, 'body is required');
    }
    if (!commentId && !threadId) {
      throw failure(400, 'commentId or threadId is required: GET /my-work/pr/<n>/threads lists both.');
    }
    if (!commentId) {
      commentId = (await prThreads(num, repo)).find((t) => t.threadId === threadId)?.commentId || 0;
      if (!commentId) {
        throw failure(404, `There is no review thread ${ threadId } on #${ num }.`);
      }
    }

    return reviewDocs.turn(repo, num, async() => {
      const drafts = await replyDrafts(repo, num);
      const created = {
        id:          drafts.reduce((max, d) => Math.max(max, d.id), 0) + 1,
        pr:          num,
        in_reply_to: commentId,
        body:        text.slice(0, 60000),
        author:      typeof body.author === 'string' ? body.author.slice(0, 40) : 'agent',
        created_at:  new Date().toISOString(),
      };

      drafts.push(created);
      await saveReplyDrafts(repo, num, drafts);

      return { ok: true, ...created, note: 'Drafted. It shows under that thread in the workspace panel, where the person sends, edits or discards it. Nothing has been posted.' };
    });
  }, 'p'],
  ['GET', /^\/my-work\/pr\/(\d+)\/reply-drafts$/, async(m, url) => replyDrafts(await prRepoOf(url, m[1]), Number(m[1])), 'p'],
  // Whether another review has anything new to read (review-scope.mjs): what the review buttons ask first.
  ['GET', /^\/my-work\/pr\/(\d+)\/review-scope$/, async(m, url) => {
    const num = Number(m[1]);
    const detail = await prDetail(await prRepoOf(url, num), num);

    return reviewScopeOf(detail, detail.run, detail.viewer);
  }, 'p'],
  ['PUT', /^\/my-work\/pr\/(\d+)\/reply-drafts\/(\d+)$/, async(m, url, body, req) => {
    const num = Number(m[1]);
    const repo = await prRepoOf(url, num);
    // An agent's rewording (a workspace's call) is words the person has not seen: unjudged again.
    const agent = !!(await callerOf(req)).workspace;

    return reviewDocs.turn(repo, num, async() => {
      const drafts = await replyDrafts(repo, num);
      const draft = drafts.find((d) => d.id === Number(m[2]));

      if (!draft) {
        throw failure(404, 'no such draft');
      }
      if (typeof body?.body === 'string' && body.body.trim()) {
        const text = body.body.trim().slice(0, 60000);

        if (agent && text !== draft.body) {
          draft.status = 'pending';
        }
        draft.body = text;
      }
      // Marked good, or not, from the panel: what has to be true of every one before they are sent.
      if (body?.status === 'approved' || body?.status === 'pending') {
        draft.status = body.status;
      }
      await saveReplyDrafts(repo, num, drafts);

      return draft;
    });
  }, 'p'],
  ['POST', /^\/my-work\/pr\/(\d+)\/reply-drafts\/send$/, async(m, url, body) => {
    const num = Number(m[1]);

    return replyDraftsSend(await prRepoOf(url, num), num, body || {});
  }, 'p'],
  ['DELETE', /^\/my-work\/pr\/(\d+)\/reply-drafts\/(\d+)$/, async(m, url) => {
    const num = Number(m[1]);
    const repo = await prRepoOf(url, num);

    await reviewDocs.turn(repo, num, async() => saveReplyDrafts(repo, num, (await replyDrafts(repo, num)).filter((d) => d.id !== Number(m[2]))));

    return { ok: true };
  }, 'p'],
  // A file as it is at a ref - the PR head - for expanding the context between hunks.
  ['GET', /^\/my-work\/pr\/(\d+)\/file$/, async(m, url) => {
    const filePath = url.searchParams.get('path') || '';
    const ref = url.searchParams.get('ref') || '';

    if (!filePath || !ref) {
      throw failure(400, 'path and ref are required');
    }

    const response = await githubRaw(`/repos/${ await prRepoOf(url, m[1]) }/contents/${ encodeURI(filePath) }?ref=${ encodeURIComponent(ref) }`, 'application/vnd.github.raw').catch((e) => {
      throw e.github ? failure(502, `GitHub contents -> ${ e.github }`) : e;
    });

    return { content: await response.text() };
  }, 'p'],
  // The files a subset of the PR's commits changed. A contiguous run is one compare; anything
  // else is each commit's own patch, labelled, since line numbers differ per commit.
  ['GET', /^\/my-work\/pr\/(\d+)\/commits-diff$/, async(m, url) => {
    const repo = await prRepoOf(url, m[1]);
    const num = Number(m[1]);
    const shas = (url.searchParams.get('shas') || '').split(',').map((sha) => sha.trim()).filter(Boolean);

    if (!shas.length) {
      throw failure(400, 'shas is required');
    }

    const order = ((await ghRest('GET', `/repos/${ repo }/pulls/${ num }/commits?per_page=100`)) || []).map((c) => c.sha);
    const idxs = shas.map((sha) => order.indexOf(sha)).filter((i) => i >= 0).sort((a, b) => a - b);

    if (!idxs.length) {
      throw failure(400, 'none of those commits are in this PR');
    }

    const asFile = (f) => ({
      path: f.filename, status: f.status, additions: f.additions, deletions: f.deletions, patch: f.patch || '',
    });

    if (idxs[idxs.length - 1] - idxs[0] === idxs.length - 1) {
      const meta = await ghRest('GET', `/repos/${ repo }/pulls/${ num }`);
      const base = idxs[0] === 0 ? meta.base?.sha : order[idxs[0] - 1];
      const cmp = await ghRest('GET', `/repos/${ repo }/compare/${ base }...${ order[idxs[idxs.length - 1]] }`);

      return { combined: true, files: (cmp.files || []).map(asFile) };
    }

    const perCommit = await Promise.all(idxs.map((i) => ghRest('GET', `/repos/${ repo }/commits/${ order[i] }`)));
    const byFile = new Map();

    perCommit.forEach((commit, n) => {
      const sha = order[idxs[n]].slice(0, 7);

      for (const f of commit.files || []) {
        const cur = byFile.get(f.filename) || {
          path: f.filename, status: f.status, additions: 0, deletions: 0, patch: '',
        };

        cur.additions += f.additions || 0;
        cur.deletions += f.deletions || 0;
        if (f.patch) {
          cur.patch += `${ cur.patch ? '\n' : '' }@@ -0,0 +0,0 @@ -- ${ sha } --\n${ f.patch }`;
        }
        byFile.set(f.filename, cur);
      }
    });

    return { combined: false, files: [...byFile.values()].sort((a, b) => a.path.localeCompare(b.path)) };
  }, 'p'],
  // -- Jira triage -----------------------------------------------------------------------------
  //
  // The four `my-jira-bug-*` skills call these by the harness's own names. See the triage
  // helpers above for what moved in the port.
  ['GET', /^\/my-work\/jira\/([A-Za-z]+-\d+)\/detail$/, async(m) => {
    const key = jiraKey(m[1]);
    const issue = await jiraFetch(`/rest/api/2/issue/${ key }?fields=summary,status,assignee,reporter,priority,created,updated,description,comment,attachment,versions,fixVersions,labels,components,resolution,issuelinks${ jiraTeamField() ? `,${ jiraTeamField() }` : '' }`);
    const f = issue.fields || {};
    const ageDays = businessDaysSince(f.created || '');

    return {
      key:             issue.key,
      url:             `${ jiraBase() }/browse/${ issue.key }`,
      summary:         f.summary || '',
      status:          f.status?.name || 'Unknown',
      priority:        f.priority?.name || null,
      assignee:        f.assignee?.displayName || f.assignee?.name || null,
      reporter:        f.reporter?.displayName || f.reporter?.name || null,
      created:         f.created || '',
      updated:         f.updated || '',
      description:     f.description || '',
      labels:          f.labels || [],
      components:      (f.components || []).map((c) => c.name),
      affectsVersions: (f.versions || []).map((v) => v.name),
      fixVersions:     (f.fixVersions || []).map((v) => v.name),
      resolution:      f.resolution?.name || null,
      links:           (f.issuelinks || []).map((l) => ({
        type:    l.type?.outward || l.type?.name || 'relates to',
        key:     l.outwardIssue?.key || l.inwardIssue?.key || '',
        summary: l.outwardIssue?.fields?.summary || l.inwardIssue?.fields?.summary || '',
      })).filter((l) => l.key),
      team:        jiraTeamOf(f[jiraTeamField()]),
      ageDays,
      checks:      jiraStateChecks(f, ageDays),
      comments:    (f.comment?.comments || []).map((c) => ({
        id: c.id, author: c.author?.displayName || c.author?.name || 'unknown', created: c.created || '', updated: c.updated || '', body: c.body || '',
      })),
      // Served through here: Jira needs the token, and a browser has no way to attach
      // one to an <img>.
      attachments: (f.attachment || []).map((a) => ({
        id: a.id, filename: a.filename, mimeType: a.mimeType || '', size: a.size || 0, created: a.created || '', author: a.author?.displayName || a.author?.name || '', url: `/jira-attachment/${ a.id }/${ encodeURIComponent(a.filename) }`,
      })),
    };
  }, 'p'],
  /*
   * What this ticket's fields may be set to, so a choice offered is a choice Jira will take
   * rather than a free-text box that fails on submit. Jira knows all of it: editmeta carries the
   * allowed values, and the transitions endpoint carries the legal moves from where it stands.
   */
  ['GET', /^\/my-work\/jira\/([A-Za-z]+-\d+)\/options$/, async(m) => {
    const key = jiraKey(m[1]);
    const [editmeta, transitions, users, resolutions, linkTypes] = await Promise.all([
      jiraFetch(`/rest/api/2/issue/${ key }/editmeta`).catch(jiraOr(null)),
      jiraFetch(`/rest/api/2/issue/${ key }/transitions`).catch(jiraOr(null)),
      jiraFetch(`/rest/api/2/user/assignable/search?issueKey=${ key }&maxResults=50`).catch(jiraOr([])),
      jiraFetch('/rest/api/2/resolution').catch(jiraOr([])),
      jiraFetch('/rest/api/2/issueLinkType').catch(jiraOr(null)),
    ]);
    const fields = editmeta?.fields || {};
    const allowed = (id) => (fields[id]?.allowedValues || []).map((v) => v.value || v.name).filter(Boolean);

    return {
      key,
      transitions:     (transitions?.transitions || []).map((t) => ({ id: t.id, name: t.to?.name || t.name })),
      teams:           jiraTeamField() ? allowed(jiraTeamField()) : [],
      fixVersions:     allowed('fixVersions'),
      affectsVersions: allowed('versions'),
      labels:          allowed('labels'),
      resolutions:     (Array.isArray(resolutions) ? resolutions : []).map((r) => r.name).filter(Boolean),
      linkTypes:       (linkTypes?.issueLinkTypes || []).map((t) => t.name).filter(Boolean),
      assignees:       (users || []).map((u) => ({ name: u.name, label: u.displayName || u.name })),
      defaults:        { assignee: jiraTriageOwner().login, assigneeLabel: jiraTriageOwner().label, team: jiraTeam() },
    };
  }, 'p'],
  /*
   * Filed by the triage agent when it is done. One pending recommendation per bug: a re-run
   * supersedes the previous proposal rather than stacking behind it.
   */
  ['POST', /^\/my-work\/jira\/([A-Za-z]+-\d+)\/recommendation$/, async(m, url, body) => {
    const key = jiraKey(m[1]);
    const gh = body?.githubIssue;
    const github = gh && (typeof gh.title === 'string' || typeof gh.existing === 'string')
      ? {
        title:       gh.title ? String(gh.title).slice(0, 250) : '',
        body:        gh.body ? String(gh.body).slice(0, 20000) : '',
        existing:    gh.existing ? String(gh.existing).slice(0, 200) : '',
        labels:      Array.isArray(gh.labels) ? gh.labels.map(String).slice(0, 8) : ['kind/bug'],
        attachments: Array.isArray(gh.attachments) ? gh.attachments.map(String).slice(0, 10) : [],
      }
      : null;
    const attachments = Array.isArray(body?.attachments)
      ? body.attachments.filter((a) => a && typeof a.path === 'string').slice(0, 20).map((a) => ({ path: String(a.path), caption: String(a.caption || '') }))
      : [];
    const edits = parseJiraEdits(body);

    // `reason` counts: it is what Apply posts as the comment, so a nudge with no move is a
    // recommendation in its own right.
    if (!body?.toStatus && !String(body?.reason || '').trim() && !body?.comment && !body?.assignee && !hasJiraEdits(edits)) {
      throw failure(400, 'A recommendation needs at least one of reason, toStatus, assignee, comment, team, fixVersions, affectsVersions, labels, resolution or links.');
    }
    // Filing is dev-api's own write, and an agent's conclusion is not lost because Jira, or
    // external-services-api, could not say where the ticket stood: the status is left null, as it
    // was when Jira was down.
    const issue = await jiraFetch(`/rest/api/2/issue/${ key }?fields=status`).catch(() => null);
    const recommendation = {
      key,
      action:     typeof body.action === 'string' ? body.action : 'review',
      fromStatus: issue?.fields?.status?.name || null,
      toStatus:   typeof body.toStatus === 'string' ? body.toStatus : null,
      assignee:   typeof body.assignee === 'string' ? body.assignee : null,
      comment:    typeof body.comment === 'string' ? body.comment : null,
      reason:     typeof body.reason === 'string' ? body.reason : null,
      fields:     hasJiraEdits(edits) ? edits : {},
      attachments,
      github,
      createdAt:  new Date().toISOString(),
      appliedAt:  null,
      dismissedAt: null,
    };

    writeStoreDoc(jiraFile(key, 'recommendation.json'), recommendation);

    return { ok: true, recommendation: jiraRecommendationOut(recommendation, key) };
  }, 'p'],
  /*
   * The pending proposal, what the ticket says today, and the moves this bug's workflow allows -
   * so a panel can show each proposed edit as a before and after, drop the ones already true,
   * and never offer an illegal transition.
   */
  ['GET', /^\/my-work\/jira\/([A-Za-z]+-\d+)\/recommendation$/, async(m) => {
    const key = jiraKey(m[1]);
    const [issue, transitions] = await Promise.all([
      jiraFetch(`/rest/api/2/issue/${ key }?fields=status,assignee,versions,fixVersions,labels,resolution,issuelinks${ jiraTeamField() ? `,${ jiraTeamField() }` : '' }`),
      jiraFetch(`/rest/api/2/issue/${ key }/transitions`).catch(jiraOr(null)),
    ]);
    const f = issue?.fields || {};
    const assignee = f.assignee?.name || null;
    const team = jiraTeamOf(f[jiraTeamField()]);
    const rec = jiraRecommendationOut(pendingJiraRecommendation(key), key);

    if (rec?.assignee) {
      const who = await resolveJiraAssignee(key, rec.assignee).catch(jiraOr(null));

      if (who) {
        rec.assignee = who.name;
        rec.assigneeLabel = who.label;
      }
    }
    // The three edits a new bug needs, offered together - each dropped once the ticket has it,
    // so nothing is re-applied pointlessly.
    const isNew = (f.status?.name || '') === 'New';

    return {
      key,
      current: {
        status:          f.status?.name || null,
        assignee:        f.assignee?.displayName || assignee,
        assigneeName:    assignee,
        team,
        fixVersions:     (f.fixVersions || []).map((v) => v.name),
        affectsVersions: (f.versions || []).map((v) => v.name),
        labels:          f.labels || [],
        resolution:      f.resolution?.name || null,
        links:           (f.issuelinks || []).map((l) => `${ l.type?.outward || l.type?.name } ${ l.outwardIssue?.key || l.inwardIssue?.key }`),
      },
      recommendation: rec,
      transitions:    (transitions?.transitions || []).map((t) => ({ id: t.id, name: t.to?.name || t.name })),
      extras:         {
        assignee:      isNew && jiraTriageOwner().login && assignee !== jiraTriageOwner().login ? jiraTriageOwner().login : null,
        assigneeLabel: jiraTriageOwner().label,
        team:          isNew && jiraTeam() && team !== jiraTeam() ? jiraTeam() : null,
      },
      // Who the bug belongs to between steps: a reproduce pass borrows it and hands it straight
      // back, so a panel uses this to leave the assignee alone on the way to To Prioritize.
      owner: { name: jiraTriageOwner().login, label: jiraTriageOwner().label },
    };
  }, 'p'],
  /*
   * Attach a GitHub issue to the recommendation that is already pending rather than filing a new
   * one. Filing supersedes, which would throw away the comment and the attachments somebody is
   * part-way through reading - so an agent that concluded first and drafted second needs this.
   */
  ['POST', /^\/my-work\/jira\/([A-Za-z]+-\d+)\/recommendation\/github$/, async(m, url, body) => {
    const key = jiraKey(m[1]);

    if (typeof body?.title !== 'string' && typeof body?.existing !== 'string') {
      throw failure(400, 'Send {title, body, labels} for a draft, or {existing} for an issue that already covers it.');
    }
    const rec = pendingJiraRecommendation(key);

    if (!rec) {
      throw failure(404, `There is no pending recommendation for ${ key }.`);
    }
    rec.github = {
      title:       body.title ? String(body.title).slice(0, 250) : '',
      body:        body.body ? String(body.body).slice(0, 20000) : '',
      existing:    body.existing ? String(body.existing).slice(0, 200) : '',
      labels:      Array.isArray(body.labels) ? body.labels.map(String).slice(0, 8) : ['kind/bug'],
      attachments: Array.isArray(body.attachments) ? body.attachments.map(String).slice(0, 10) : [],
    };
    writeStoreDoc(jiraFile(key, 'recommendation.json'), rec);

    return { ok: true, recommendation: jiraRecommendationOut(rec, key) };
  }, 'p'],
  /*
   * Correct what the agent concluded, in place.
   *
   * `POST .../recommendation` supersedes: it stamps a new `createdAt` and takes the
   * attachments, the GitHub draft and the field edits from the body, so using it to fix a
   * sentence would throw away the evidence somebody is part-way through reading. This touches
   * the two pieces of prose and nothing else - the reasoning, and the comment the reporter will
   * get - because those are the parts a person reads and disagrees with.
   *
   * It is not an audit trail: the point is to put right what is about to be applied, not to
   * keep a record of the agent having been wrong. `editedAt` says that it happened.
   */
  ['PUT', /^\/my-work\/jira\/([A-Za-z]+-\d+)\/recommendation$/, async(m, url, body) => {
    const key = jiraKey(m[1]);
    const rec = pendingJiraRecommendation(key);

    if (!rec) {
      throw failure(404, `There is no pending recommendation for ${ key }.`);
    }
    if (typeof body?.reason !== 'string' && typeof body?.comment !== 'string') {
      throw failure(400, 'Send `reason`, `comment`, or both.');
    }
    if (typeof body.reason === 'string') {
      rec.reason = body.reason.slice(0, 20000);
    }
    if (typeof body.comment === 'string') {
      rec.comment = body.comment.slice(0, 20000);
    }
    rec.editedAt = new Date().toISOString();
    writeStoreDoc(jiraFile(key, 'recommendation.json'), rec);

    return { recommendation: jiraRecommendationOut(rec, key) };
  }, 'p'],
  ['POST', /^\/my-work\/jira\/([A-Za-z]+-\d+)\/recommendation\/dismiss$/, async(m) => {
    const key = jiraKey(m[1]);
    const rec = pendingJiraRecommendation(key);

    if (!rec) {
      throw failure(404, `There is no pending recommendation for ${ key }.`);
    }
    rec.dismissedAt = new Date().toISOString();
    writeStoreDoc(jiraFile(key, 'recommendation.json'), rec);

    return { ok: true };
  }, 'p'],
  /*
   * The one path that writes to the customer's ticket.
   *
   * The order matters and is the harness's: the legality of the move is checked first, the
   * comment and the fields go next so the bug is already owned, versioned and linked when it
   * lands in the new state, and the transition goes last so a failed move never leaves a comment
   * promising something that did not happen.
   */
  ['POST', /^\/my-work\/jira\/([A-Za-z]+-\d+)\/apply$/, async(m, url, body) => {
    const key = jiraKey(m[1]);
    const toStatus = typeof body?.toStatus === 'string' && body.toStatus ? body.toStatus : null;
    const comment = typeof body?.comment === 'string' ? body.comment.trim() : '';
    const assignee = typeof body?.assignee === 'string' && body.assignee ? body.assignee : null;
    const unassign = body?.assignee === '';
    const edits = parseJiraEdits(body);
    const rec = pendingJiraRecommendation(key);
    const before = await jiraFetch(`/rest/api/2/issue/${ key }?fields=status,summary`).catch(jiraOr(null));

    if (toStatus) {
      const { transitions } = await jiraFetch(`/rest/api/2/issue/${ key }/transitions`);

      if (!(transitions || []).some((t) => (t.to?.name || t.name) === toStatus)) {
        throw failure(400, `"${ toStatus }" is not a legal move for ${ key } right now.`);
      }
    }
    /*
     * The evidence, before the comment that embeds it.
     *
     * Jira's wiki markup references an attachment by filename, so a comment that lands first
     * shows `!shot.png|thumbnail!` as text until the file arrives - and if the upload then
     * fails, for ever. Uploading first costs nothing when the comment is refused afterwards:
     * an attachment on a ticket with no comment about it is untidy, where a comment pointing at
     * a file that is not there is wrong in front of a customer.
     *
     * One at a time and in the order they were staged, because that is the order the comment
     * names them in.
     */
    const staged = Array.isArray(body?.attachments)
      ? body.attachments.filter((a) => typeof a === 'string' && a).slice(0, 20)
      : [];
    const attached = [];

    for (const file of staged) {
      attached.push(await attachJiraFile(key, body?.workspace, file));
    }
    if (comment) {
      await jiraFetch(`/rest/api/2/issue/${ key }/comment`, { method: 'POST', body: JSON.stringify({ body: comment }) });
    }
    if (assignee || unassign) {
      await jiraFetch(`/rest/api/2/issue/${ key }/assignee`, { method: 'PUT', body: JSON.stringify({ name: assignee }) });
    }
    // The resolution rides along with the transition rather than being set here.
    const applied = await applyJiraEdits(key, { ...edits, resolution: null });

    if (toStatus) {
      await transitionJira(key, toStatus, edits.resolution);
    }
    if (edits.resolution) {
      applied.push(`resolution = ${ edits.resolution }`);
    }
    if (attached.length) {
      applied.unshift(`attached ${ attached.join(', ') }`);
    }
    if (rec && body?.recommendation !== false) {
      rec.appliedAt = new Date().toISOString();
      writeStoreDoc(jiraFile(key, 'recommendation.json'), rec);
    }
    recordJiraChange({
      key,
      summary:    before?.fields?.summary || null,
      kind:       toStatus ? 'transition' : (assignee || unassign ? 'assign' : (applied.length ? 'fields' : 'comment')),
      fromStatus: before?.fields?.status?.name || rec?.fromStatus || null,
      toStatus,
      comment:    comment || null,
      assignee,
      details:    applied,
      step:       rec?.action || null,
    });

    return {
      ok: true, status: toStatus, details: applied, attached,
    };
  }, 'p'],
  /*
   * Attach one file from the bug's workspace to the ticket. One at a time on purpose: each is a
   * deliberate decision about what a customer sees, and a reproduction video of their own
   * cluster is exactly the thing to think twice about.
   */
  ['POST', /^\/my-work\/jira\/([A-Za-z]+-\d+)\/attach$/, async(m, url, body) => {
    const key = jiraKey(m[1]);

    return { ok: true, filename: await attachJiraFile(key, body?.workspace, body?.path) };
  }, 'p'],
  /*
   * The phase of a triage agent, for the conversation that is running it: the same states, the
   * same reporting route and the same cancel as a PR review's run.
   */
  ['GET', /^\/my-work\/jira\/([A-Za-z]+-\d+)\/run\/([a-z]+)$/, async(m) => {
    const key = jiraKey(m[1]);

    if (!TRIAGE_ACTIONS[m[2]]) {
      throw failure(404, `"${ m[2] }" is not a triage step.`);
    }

    return { run: readStoreDoc(jiraFile(key, `run-${ m[2] }.json`)) };
  }, 'p'],
  ['POST', /^\/my-work\/jira\/([A-Za-z]+-\d+)\/run\/([a-z]+)$/, async(m, url, body) => {
    const key = jiraKey(m[1]);
    const action = m[2];

    if (!TRIAGE_ACTIONS[action]) {
      throw failure(404, `"${ action }" is not a triage step.`);
    }
    const state = String(body?.state || '');

    if (!RUN_STATES.includes(state)) {
      throw failure(400, `bad state; one of ${ RUN_STATES.join(', ') }`);
    }
    const previous = readStoreDoc(jiraFile(key, `run-${ action }.json`)) || {};
    const run = {
      key,
      action,
      workspace: typeof body.workspace === 'string' ? body.workspace : (previous.workspace || workspaceForJira(key) || null),
      state,
      note:      typeof body.note === 'string' ? body.note.slice(0, 400) : '',
      startedAt: previous.startedAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    writeStoreDoc(jiraFile(key, `run-${ action }.json`), run);

    return { run };
  }, 'p'],
  /*
   * What was actually done to Jira, newest first. "What did I change during interrupt duty" is
   * the thing that has to be reported at the end of a rotation, and Jira's own history is
   * per-issue and buried.
   */
  ['GET', /^\/my-work\/jira\/changes$/, (m, url) => {
    const days = Math.min(Math.max(Number(url.searchParams.get('days')) || 30, 1), 365);

    return { days, changes: jiraChanges(days).slice().reverse() };
  }, 'p'],
  /*
   * Start a fresh rotation. This clears only what was recorded here - nothing in Jira is undone,
   * and the report is worth taking first if it is wanted.
   */
  ['DELETE', /^\/my-work\/jira\/changes$/, () => {
    const file = `${ partsRoot() }/.jira/changes.json`;
    const cleared = (readStoreDoc(file)?.changes || []).length;

    writeStoreDoc(file, { changes: [] });

    return { ok: true, cleared };
  }, 'p'],
  ['GET', /^\/my-work\/pr\/(\d+)\/review-run$/, async(m, url) => {
    const run = await readReview(await prRepoOf(url, m[1]), Number(m[1]), 'run.json');

    rememberReviewWorkspace(m[1], run);

    return { run };
  }, 'p'],
  ['POST', /^\/my-work\/pr\/(\d+)\/review-run$/, async(m, url, body, req) => {
    const num = Number(m[1]);
    const repo = await prRepoOf(url, num);
    const state = String(body.state || '');

    if (!RUN_STATES.includes(state)) {
      throw failure(400, `bad state; one of ${ RUN_STATES.join(', ') }`);
    }

    return reviewDocs.turn(repo, num, async() => {
      const previous = (await readReview(repo, num, 'run.json')) || {};
      // The repository rides in the record since step 14, so an old document's owner is its own word.
      const run = {
        pr:        num,
        repo,
        project:   typeof body.project === 'string' ? body.project : (previous.project || null),
        state,
        note:      typeof body.note === 'string' ? body.note.slice(0, 400) : '',
        startedAt: previous.startedAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        // Who moved the review along, when the page's request came through the aggregator (C4a), and whose review
        // it is (P2.10): the acting person, whose parts hold it.
        ...(callerWriteName(req) ? { by: callerWriteName(req) } : {}),
        ...(req?.devPerson?.owner ? { owner: req.devPerson.owner } : {}),
      };

      await writeReview(repo, num, 'run.json', run);
      rememberReviewWorkspace(num, run);

      return { run };
    });
  }, 'p'],
  /*
   * The review document whole, and its submission (step 14): see reviewDocAnswer and reviewSubmit.
   * Named by the repository as the page names it - the handler serves every keyed path by its
   * number-only route (prKeyedUrl), and the hub reads a page's topic as it was asked for - and by the
   * number alone as the alias.
   */
  ['GET', /^\/my-work\/pr\/(?:(?!\d+\/)[\w.-]+\/[\w.-]+\/)?(\d+)\/review$/, async(m, url) => reviewDocAnswer(await prRepoOf(url, m[1]), Number(m[1])), 'p'],
  ['POST', /^\/my-work\/pr\/(?:(?!\d+\/)[\w.-]+\/[\w.-]+\/)?(\d+)\/review\/submit$/, async(m, url, body, req) => {
    const num = Number(m[1]);
    const repo = await prRepoOf(url, num);

    try {
      const done = await reviewSubmit.submit({
        repo, num, event: String(body?.event || 'COMMENT'), note: body?.note, by: callerWriteName(req), key: body?.key,
      });

      return { ...done, review: reviewDocs.doc(repo, num, decorate) };
    } finally {
      // One publish for the whole submission, whatever came of it: the stamps, or the pending record.
      reviewPublish(repo, num);
    }
  }, 'p'],
  ['POST', /^\/workspaces\/([a-z0-9][a-z0-9-]{0,120})\/address-feedback$/, async(m, url, body, req) => {
    const number = Number(body?.pr || url.searchParams.get('pr') || 0);

    if (!(number > 0)) {
      throw failure(400, 'Say which pull request: ?pr=<number>.');
    }

    return addressFeedbackOnce(m[1], await repoOf(url), number, req);
  }, 'p:ws1'],
  ['POST', /^\/my-work\/pr\/(\d+)\/review$/, async(m, url, body) => {
    try {
      return await reviewOnce(Number(m[1]), await prRepoOf(url, m[1]), String(body?.title || url.searchParams.get('title') || '').slice(0, 300), url.searchParams.get('start') !== '0');
    } catch (e) {
      throw failure(e.status || 500, e.message || String(e));
    }
  }, 'p'],
  ['POST', /^\/my-work\/pr\/(\d+)\/review-again$/, async(m, url) => {
    try {
      return await reviewAgainOnce(Number(m[1]), await prRepoOf(url, m[1]), url.searchParams.get('head') || '', url.searchParams.get('start') !== '0');
    } catch (e) {
      throw failure(e.status || 500, e.message || String(e));
    }
  }, 'p'],
  ['GET', /^\/my-work\/pr\/(\d+)\/ci$/, async(m, url) => ciFailures(await prRepoOf(url, m[1]), Number(m[1])), 'p'],
  ['GET', /^\/my-work\/pr\/(\d+)\/ci\/verdict$/, async(m, url) => ciVerdict(await prRepoOf(url, m[1]), Number(m[1])), 'p'],
  ['POST', /^\/my-work\/pr\/(\d+)\/ci\/rerun$/, async(m, url, body) => ciRerun(await prRepoOf(url, m[1]), Number(m[1]), body || {}), 'p'],
  ['GET', /^\/ci\/flakes$/, async() => ({ flakes: await ciFlakes() }), 'p'],
  ['GET', /^\/comment-style$/, async() => defaultsOf('comment-style'), 'p'],
  ['GET', /^\/lab$/, async(m, url, body, req) => labStatus(url.searchParams, await personOf(req)), 'p'],
  ['GET', /^\/releases$/, async(m, url, body, req) => releasesGet(url, await personOf(req)), 'p'],
  ['PUT', /^\/comment-style$/, async(m, url, body) => commentStyleSave(body || {}), 'a:defaults'],
  ['GET', /^\/agent-defaults\/choices$/, async() => agentChoices(), 'p'],
  ['GET', /^\/tours$/, async() => tours(), 'p'],
  ['GET', /^\/tours\/([a-z0-9][a-z0-9-]{0,63})$/, async(m) => tourRead(m[1]), 'p'],
  ['PUT', /^\/tours\/([a-z0-9][a-z0-9-]{0,63})$/, async(m, url, body) => tourSave(m[1], body), 'a:defaults'],
  ['POST', /^\/comment-style\/check$/, async(m, url, body) => ({ problems: commentStyleProblems(String(body?.body || ''), await defaultsOf('comment-style'), { review: !!body?.review }) }), 'p'],
  ['POST', /^\/ci\/flakes$/, async(m, url, body) => ciFlakeAdd(body || {}), 'p'],
  ['DELETE', /^\/ci\/flakes\/([a-z0-9-]+)$/, async(m) => ({ flakes: await ciFlakesWrite((await ciFlakes()).filter((f) => f.id !== m[1])) }), 'p'],
  ['POST', /^\/ci\/flakes\/([a-z0-9-]+)\/seen$/, async(m, url, body) => ciFlakeSeen(m[1], body || {}), 'p'],
  ['GET', /^\/my-work\/pr\/(\d+)\/ci\/(\d+)$/, async(m, url) => ciFailureDetail(await prRepoOf(url, m[1]), Number(m[1]), Number(m[2])), 'p'],
  ['GET', /^\/my-work\/pr\/(\d+)\/ci\/(\d+)\/log$/, async(m, url) => ciFailureLog(await prRepoOf(url, m[1]), Number(m[1]), Number(m[2])), 'p'],
  ['GET', /^\/my-work\/dependabot$/, async(m, url) => fetchDependabot(await repoOf(url)), 'p'],
  ['GET', /^\/my-work\/dependabot\/pr\/(\d+)\/review-context$/, async(m, url) => dependabotReviewContext(await repoOf(url), Number(m[1])), 'p'],
  ['GET', /^\/my-work\/dependabot\/reviews$/, () => ({ reviews: readStoreDoc(dependabotFile()) || {} }), 'p'],
  ['PUT', /^\/my-work\/dependabot\/reviews\/(\d+)$/, async(m, url, body, req) => {
    const all = readStoreDoc(dependabotFile()) || {};

    // Whose look it was (P2.10), beside what they said: the map is in their parts already.
    all[m[1]] = {
      ...(all[m[1]] || {}), ...body, pr: Number(m[1]), ...(req?.devPerson?.owner ? { owner: req.devPerson.owner } : {}), updatedAt: new Date().toISOString(),
    };
    writeStoreDoc(dependabotFile(), all);

    return { review: all[m[1]] };
  }, 'p'],
  ['DELETE', /^\/my-work\/dependabot\/reviews\/(\d+)$/, async(m) => {
    const all = readStoreDoc(dependabotFile()) || {};

    delete all[m[1]];
    writeStoreDoc(dependabotFile(), all);

    return { ok: true };
  }, 'p'],

  // Strata: the same paths and answers as Strata's own server, under /strata.
  ['GET', /^\/strata\/notes$/, withStrata((db, m, url) => strataWithMarkdown(url, strataNotes(db))), 'p'],
  ['POST', /^\/strata\/notes$/, withStrata((db, m, url, body) => strataCreateNote(db, strataFromMarkdown(body))), 'p'],
  ['GET', /^\/strata\/notes\/([\w-]+)$/, withStrata((db, m, url) => strataWithMarkdown(url, strataNote(db, m[1]))), 'p'],
  ['PUT', /^\/strata\/notes\/([\w-]+)$/, withStrata((db, m, url, body) => strataUpdateNote(db, m[1], strataFromMarkdown(body))), 'p'],
  ['PUT', /^\/strata\/notes\/([\w-]+)\/table-row$/, withStrata((db, m, url, body) => strataPutTableRow(db, m[1], body)), 'p'],
  ['GET', /^\/strata\/notes\/([\w-]+)\/lines$/, withStrata((db, m) => strataLinesOf(db, m[1])), 'p'],
  ['DELETE', /^\/strata\/notes\/([\w-]+)$/, withStrata((db, m) => strataDeleteNote(db, m[1])), 'p'],
  ['POST', /^\/strata\/notes\/([\w-]+)\/restore$/, withStrata((db, m) => strataRestoreNote(db, m[1])), 'p'],
  ['POST', /^\/strata\/notes\/([\w-]+)\/labels$/, withStrata((db, m, url, body) => strataAddNoteLabel(db, m[1], body.label_id)), 'p'],
  ['DELETE', /^\/strata\/notes\/([\w-]+)\/labels\/([\w-]+)$/, withStrata((db, m) => strataRemoveNoteLabel(db, m[1], m[2])), 'p'],
  ['GET', /^\/strata\/notes\/([\w-]+)\/line-labels$/, withStrata((db, m) => strataLineLabels(db, m[1])), 'p'],
  ['POST', /^\/strata\/notes\/([\w-]+)\/line-labels$/, withStrata((db, m, url, body) => strataAddLineLabel(db, m[1], body)), 'p'],
  ['POST', /^\/strata\/notes\/([\w-]+)\/images$/, withStrata((db, m, url, body) => strataAddImage(db, m[1], body)), 'p'],
  ['GET', /^\/strata\/labels$/, withStrata((db) => strataLabels(db)), 'p'],
  ['POST', /^\/strata\/labels$/, withStrata((db, m, url, body) => strataCreateLabel(db, body)), 'p'],
  ['PUT', /^\/strata\/labels\/([\w-]+)$/, withStrata((db, m, url, body) => strataUpdateLabel(db, m[1], body)), 'p'],
  ['DELETE', /^\/strata\/labels\/([\w-]+)$/, withStrata((db, m) => strataDeleteLabel(db, m[1])), 'p'],
  ['GET', /^\/strata\/labels\/([\w-]+)\/line-labels$/, withStrata((db, m) => strataLabelLines(db, m[1])), 'p'],
  ['DELETE', /^\/strata\/line-labels\/([\w-]+)$/, withStrata((db, m) => strataRemoveLineLabel(db, m[1])), 'p'],
  ['DELETE', /^\/strata\/images\/([\w-]+)$/, withStrata((db, m) => strataDeleteImage(db, m[1])), 'p'],
  ['GET', /^\/strata\/backup$/, async(m, url, body, req) => strataBackupAnswer(url, await strataPlaceOf(req)), 'p'],
  ['POST', /^\/strata\/backup$/, async(m, url, body, req) => {
    const place = await strataPlaceOf(req);

    if (body?.local === true) {
      strataBackupLocal(place.dir);
    } else {
      await strataBackupNow(place, 'asked', body?.repo || '');
    }

    return strataBackupAnswer(null, place);
  }, 'p'],
  ['GET', /^\/strata\/search$/, withStrata((db, m, url) => strataWithMarkdown(url, strataSearch(db, url.searchParams.get('q') || '', url.searchParams.get('labels') || ''))), 'p'],
];

/*
 * The routes the handler serves itself before the table, and the sockets, with their classes: the guard looks a
 * path up here first, then in `routes`, as the handler takes them. Objects rather than `routes`' tuples, since they
 * are not dispatched from here and nothing that reads the route table should take them for routes. Each pattern is the handler's own, letter for
 * letter (tests/multiuser-p1-route-classes.test.mjs). The handler's few tests that are not a pattern - `/jira/`,
 * `/confluence/rest/`, `/my-work/gh-asset` and a review's artifact - name no object and are `p` as any path no
 * route serves is.
 */
const handlerRoutes = [
  { method: 'GET', pattern: /^\/events\/stream\/?$/, cls: 'p:me' },
  { method: 'GET', pattern: /^\/agents-api\/([a-z-]+)$/, cls: 'p:me' },
  { method: 'GET', pattern: /^\/share\/([a-z0-9][a-z0-9-]*)\/([a-z0-9][a-z0-9-]*)\.tar\.gz$/, cls: 'p:share1' },
  { method: 'GET', pattern: /^\/workspace\/(set\/)?([a-z0-9][a-z0-9-]*)\/media$/, cls: 'p:media1' },
  { method: 'GET', pattern: /^\/strata\/images\/([\w-]+)(\/thumbnail)?$/, cls: 'p' },
  { method: 'GET', pattern: /^\/jira-attachment\/(\d+)(?:\/.*)?$/, cls: 'p' },
  { method: 'GET', pattern: /^\/me\/owner$/, cls: 'p:me' },
  { method: 'GET', pattern: /^\/workspace\/(set\/)?([a-z0-9][a-z0-9-]*)\/media\/file$/, cls: 'p:media1' },
  { method: 'POST', pattern: convRoute('/image'), cls: 'p:conv1' },
  // Proof-checked CDP relay to the caller's own GitHub browser pod (P4.2, F31.5).
  { method: 'GET', pattern: /^\/browser\/cdp(?:\/.*)?$/, cls: 'p:me' },
  { method: 'PUT', pattern: /^\/browser\/cdp(?:\/.*)?$/, cls: 'p:me' },
  { method: 'POST', pattern: /^\/browser\/cdp(?:\/.*)?$/, cls: 'p:me' },
  { method: 'DELETE', pattern: /^\/browser\/cdp(?:\/.*)?$/, cls: 'p:me' },
  // The sockets (server.on('upgrade')): an upgrade is a GET.
  { method: 'GET', pattern: /^\/events\/?$/, cls: 'p:me' },
  { method: 'GET', pattern: convRoute('/terminal(?:/([A-Za-z0-9_-]+))?'), cls: 'p:conv1' },
  { method: 'GET', pattern: convRoute('/chat(?:/([A-Za-z0-9_-]+))?'), cls: 'p:conv1' },
];

// ── Workspace teardown reconciler ────────────────────────────────────────────
//
// Deleting a workspace is several requests, and it used to run every one of them in the browser.
// A workspace is a Fleet deployment: an Installation (appsplus AppInstance) renders to a `Bundle`,
// which Fleet turns into a `BundleDeployment` that owns Helm release `apps-plus-<name>` and the
// `dev-<name>` namespace. A UI delete could drop the Bundle and leave the BundleDeployment behind
// - orphaned, finalizer still set - and the orphan keeps reinstalling the release, so the
// namespace reappears within seconds and the workspace looks undeletable (this was "delete isn't
// stable" and workspaces that "keep coming back"). It could also leave this extension's own bits:
// the credentials RoleBinding in dev-system, and a namespace stranded when the Installation was
// gone before its Bundle could take it.
//
// This loop finishes teardown here instead, on an interval, so it no longer depends on whoever
// pressed delete staying on the page. It only ever touches a workspace whose Installation is
// already gone; anything with a live Installation is healthy or mid-delete and is Apps Plus's to
// handle. The node tree (gigabytes of checkout) is not here: this pod mounts /dev-workspaces
// read-only, and it is pruned where it lives, from the agent pod.
const WS_SA = 'dev-workspace';
const CREDS_BINDING_RE = new RegExp(`^creds-${ WS_SA }-dev-(.+)$`);
const APPS_PLUS_PREFIX = 'apps-plus-';
const BUNDLES = '/apis/fleet.cattle.io/v1alpha1/bundles';
const BUNDLE_DEPLOYMENTS = '/apis/fleet.cattle.io/v1alpha1/bundledeployments';

async function reconcileTeardown() {
  const instances = await installations('reconcile');

  if (!instances) {
    return;
  }

  const live = new Set((instances.items || []).map((i) => i.metadata?.name).filter(Boolean));

  // The Fleet layer, read before anything is removed. `apps-plus-<name>` Bundles say which
  // workspaces Fleet still means to deploy; the BundleDeployments are what actually reinstall
  // them. A namespace is only removed directly when there is no BundleDeployment left to bring
  // it back.
  const bundles = await k8s(BUNDLES).catch(() => null);
  const bundled = new Set((bundles?.items || [])
    .map((b) => b.metadata?.name || '')
    .filter((n) => n.startsWith(APPS_PLUS_PREFIX))
    .map((n) => n.slice(APPS_PLUS_PREFIX.length)));

  const deployments = await k8s(BUNDLE_DEPLOYMENTS).catch(() => null);
  const bdByWorkspace = new Map();

  for (const bd of deployments?.items || []) {
    const name = bd.metadata?.name || '';

    if (name.startsWith(APPS_PLUS_PREFIX)) {
      bdByWorkspace.set(name.slice(APPS_PLUS_PREFIX.length), bd);
    }
  }

  // 1) Orphaned BundleDeployments: the Installation is gone and so is the Bundle, but the
  //    BundleDeployment is still there reinstalling the workspace. Delete it - the Fleet agent
  //    releases its finalizer, uninstalls Helm and removes the namespace in ~15s. A BundleDeployment
  //    whose Bundle still exists is left alone: deleting it would only have Fleet's Bundle
  //    controller recreate it, and it means Apps Plus's own teardown is still in flight.
  for (const [name, bd] of bdByWorkspace) {
    if (live.has(name) || bundled.has(name) || bd.metadata?.deletionTimestamp) {
      continue;
    }

    const bdNs = bd.metadata?.namespace;

    await k8s(`/apis/fleet.cattle.io/v1alpha1/namespaces/${ bdNs }/bundledeployments/${ bd.metadata.name }`, { method: 'DELETE' })
      .then(() => console.log(`[dev-api] reconciled orphaned BundleDeployment ${ bdNs }/${ bd.metadata.name } (workspace ${ name })`))
      .catch((e) => {
        if (e.status !== 404) {
          console.error(`[dev-api] reconcile: bundledeployment ${ bd.metadata?.name }:`, e.message || e);
        }
      });
  }

  // 2) Namespaces still labelled for a workspace whose Installation is gone and which has no
  //    BundleDeployment to recreate it - a true remnant nothing will bring back.
  const namespaces = kubeList('wsNamespaces') || await k8s(`/api/v1/namespaces?labelSelector=${ encodeURIComponent(LABEL_WORKSPACE) }`).catch(() => null);

  for (const ns of namespaces?.items || []) {
    const name = ns.metadata?.labels?.[LABEL_WORKSPACE];

    if (!name || live.has(name) || bdByWorkspace.has(name) || ns.metadata?.deletionTimestamp) {
      continue;
    }

    const nsName = ns.metadata.name;

    try {
      if (nsName === `dev-${ name }`) {
        // This product's own namespace, whose Bundle is gone and will not take it.
        await k8s(`/api/v1/namespaces/${ nsName }`, { method: 'DELETE' });
      } else {
        // A workspace label stranded on a shared namespace (a workspace once mapped onto
        // `default`): drop the label, never delete the namespace.
        await k8s(`/api/v1/namespaces/${ nsName }`, { method: 'PATCH', body: JSON.stringify({ metadata: { labels: { [LABEL_WORKSPACE]: null, [LABEL_APP]: null, [LABEL_CLUSTER]: null } } }) });
      }
      console.log(`[dev-api] reconciled teardown of workspace ${ name } (namespace ${ nsName })`);
    } catch (e) {
      if (e.status !== 404) {
        console.error(`[dev-api] reconcile: namespace ${ nsName }:`, e.message || e);
      }
    }
  }

  // 3) Credentials bindings left in dev-system by a workspace that is fully gone - no Installation,
  //    and no BundleDeployment that will make one again.
  const bindings = await k8s(`/apis/rbac.authorization.k8s.io/v1/namespaces/${ NAMESPACE }/rolebindings`).catch(() => null);

  for (const rb of bindings?.items || []) {
    const match = CREDS_BINDING_RE.exec(rb.metadata?.name || '');

    if (!match || live.has(match[1]) || bdByWorkspace.has(match[1]) || rb.metadata?.deletionTimestamp) {
      continue;
    }

    await k8s(`/apis/rbac.authorization.k8s.io/v1/namespaces/${ NAMESPACE }/rolebindings/${ rb.metadata.name }`, { method: 'DELETE' }).catch((e) => {
      if (e.status !== 404) {
        console.error(`[dev-api] reconcile: binding ${ rb.metadata.name }:`, e.message || e);
      }
    });
  }

  // 4) Abandoned previews. A share is a separate installation of the dashboard-preview App, one
  //    per workspace, named `preview-<ws>` / `storybook-<ws>` (see previews.ts). deleteWorkspace
  //    removes them now, but a workspace torn down another way - kubectl, a delete that failed
  //    part way, or one from before that cascade existed - leaves the preview standing as an
  //    installation nothing else owns, which is what fills the Apps list with dead rows. Remove
  //    any whose workspace installation is gone; deleting the installation takes its Bundle and
  //    namespace with it, and steps 1-3 above collect whatever Fleet leaves behind.
  // The same Installations as above: it was a second LIST of them, a moment after the first.
  for (const inst of instances.items || []) {
    if (inst.spec?.app !== PREVIEW_APP) {
      continue;
    }
    const name = inst.metadata?.name || '';
    const base = name.replace(/^(?:preview|storybook)-/, '');

    if (base === name || live.has(base) || inst.metadata?.deletionTimestamp) {
      continue;
    }
    // A grace window, so a preview is never taken in the moments before its workspace's own
    // installation appears - though in practice the workspace is always created first.
    const created = Date.parse(inst.metadata?.creationTimestamp || '');

    if (Number.isFinite(created) && Date.now() - created < 10 * 60 * 1000) {
      continue;
    }

    await k8s(`${ INSTANCES }/${ name }`, { method: 'DELETE' })
      .then(() => console.log(`[dev-api] reconciled abandoned preview ${ name } (workspace ${ base } gone)`))
      .catch((e) => {
        if (e.status !== 404) {
          console.error(`[dev-api] reconcile: preview ${ name }:`, e.message || e);
        }
      });
  }
}

// ── Workspace registrar + finishing deletes ──────────────────────────────────
//
// Two jobs the browser used to own, moved here so they no longer need a tab open:
//   - project the local AppInstances into one ConfigMap the sidebar reads, instead of the browser
//     fanning three Steve reads out to every cluster (which flaps on a downstream one);
//   - finish a delete - clear the cleanup finalizer once the Bundle is gone - which otherwise left
//     a workspace Terminating forever when the tab that pressed delete went away.
// The AppInstance stays the source of truth; the registrar is only a projection of it.
const REGISTRAR = 'dev-workspaces';
const DOWNSTREAM_STATE = 'dev-workspaces-downstream';
const CLEANUP_FINALIZER = 'appsplus.io/cleanup';
const PORT_ANNOTATION = 'dev.rancher.io/port';
const SCHEME_ANNOTATION = 'dev.rancher.io/scheme';
const TITLE_ANNOTATION = 'dev.rancher.io/title';
const PREVIEW_ANNOTATION = 'dev.rancher.io/preview';
const DEFAULT_WORKSPACE_PORT = 8005;
const DEFAULT_WORKSPACE_SCHEME = 'http';
// Container waiting reasons that are a failure, not a stage of starting (mirror api.ts).
const FAILED_REASONS = ['CrashLoopBackOff', 'ImagePullBackOff', 'ErrImagePull', 'InvalidImageName', 'CreateContainerConfigError', 'CreateContainerError'];

// The derivations below are ports of the browser's (api.ts stateOf/podDetail/replicaFailure/
// workspaceFrom/workspaceFromInstance), so a workspace reads the same whether the sidebar got it
// from the registrar or a page read it live.
function podDetail(pod) {
  if (!pod) return '';
  if (pod.metadata?.deletionTimestamp) return 'Terminating';
  const st = pod.status?.containerStatuses?.[0];
  const waiting = st?.state?.waiting;

  if (waiting?.reason) return `${ waiting.reason }${ st.restartCount ? `, restarted ${ st.restartCount } times` : '' }`;
  if (pod.status?.phase === 'Pending') return 'Waiting to be scheduled';
  if (st?.state?.running && !st.ready) return st.restartCount ? `Starting up, restarted ${ st.restartCount } times` : 'Starting up';

  return '';
}

function replicaFailure(deployment) {
  const c = (deployment?.status?.conditions || []).find((e) => e.type === 'ReplicaFailure' && e.status === 'True');

  return c?.message || '';
}

function stateOf(namespace, deployment, pod) {
  if (namespace?.metadata?.deletionTimestamp) return 'removing';
  if (!deployment) return 'creating';
  if ((deployment.spec?.replicas ?? 0) === 0) return 'stopped';
  if ((deployment.status?.readyReplicas ?? 0) > 0) return 'running';
  if (!pod && replicaFailure(deployment)) return 'error';
  const reason = pod?.status?.containerStatuses?.[0]?.state?.waiting?.reason || '';

  return FAILED_REASONS.some((f) => reason.includes(f)) ? 'error' : 'starting';
}

function workspaceFromLocal(ns, deployment, pod) {
  const a = ns.metadata?.annotations || {};
  const labels = ns.metadata?.labels || {};

  return {
    name:      labels[LABEL_WORKSPACE],
    title:     a[TITLE_ANNOTATION] || '',
    namespace: ns.metadata.name,
    cluster:   labels[LABEL_CLUSTER] || 'local',
    app:       labels[LABEL_APP] || '',
    port:      Number(a[PORT_ANNOTATION]) || DEFAULT_WORKSPACE_PORT,
    scheme:    a[SCHEME_ANNOTATION] === 'https' ? 'https' : DEFAULT_WORKSPACE_SCHEME,
    preview:   a[PREVIEW_ANNOTATION] === 'true',
    state:     stateOf(ns, deployment, pod),
    createdAt: ns.metadata.creationTimestamp || '',
    image:     deployment?.spec?.template?.spec?.containers?.[0]?.image || '',
    replicas:  deployment?.spec?.replicas ?? 0,
    ready:     deployment?.status?.readyReplicas ?? 0,
    detail:    podDetail(pod) || (pod ? '' : replicaFailure(deployment)),
  };
}

function workspaceFromInstance(inst) {
  const labels = inst.metadata?.labels || {};
  const values = inst.spec?.values || {};
  const name = labels[LABEL_WORKSPACE] || inst.metadata?.name || '';

  return {
    name,
    title:     '',
    namespace: inst.spec?.namespace || `dev-${ name }`,
    cluster:   labels[LABEL_CLUSTER] || 'local',
    app:       labels[LABEL_APP] || '',
    // Which repository this workspace is for. The App's own value, which defaults to
    // rancher/dashboard and is overridable per workspace - a pull request in another
    // repository is a workspace with another `repo`, and until this was carried the pages
    // asked GitHub about rancher/dashboard whatever the workspace said and got a 404.
    repo:      String(values.repo || '') || DEFAULT_REPO,
    port:      Number(values.port) || DEFAULT_WORKSPACE_PORT,
    scheme:    values.scheme === 'https' ? 'https' : DEFAULT_WORKSPACE_SCHEME,
    preview:   inst.spec?.app === PREVIEW_APP,
    state:     'starting',
    createdAt: inst.metadata?.creationTimestamp || '',
    image:     '',
    replicas:  0,
    ready:     0,
    detail:    'coming up',
  };
}

/**
 * Every workspace tree on this node: the thing that says a workspace exists.
 *
 * A directory under /workspaces IS the workspace. Everything else about one - its namespace, its
 * Installation, its pod - is machinery that can be absent, late, or left behind, and for a long
 * time the sidebar was built out of that machinery instead: a list of Installations, enriched
 * with namespaces. So a workspace could be listed with nothing on disk behind it, and a tree
 * could sit on the disk for weeks with nothing listing it - 25 of them, at one point, which
 * nobody saw because nothing was looking at the disk.
 *
 * Dotted names are not workspaces. `.artifacts`, `.shared` and `.store` are this node's own,
 * and `safeName` in the extension refuses a leading dot for exactly that reason.
 */
function workspaceDirs() {
  try {
    return fs.readdirSync(WORKSPACES_ROOT, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => e.name);
  } catch {
    // The mount is missing or unreadable. An empty list here would delete every workspace from
    // the sidebar, so the caller is told nothing rather than told "none" - see reconcileRegistrar.
    return null;
  }
}

/**
 * The repository a workspace's tree is a checkout of, from its `.git/config`: '' when it has none
 * on GitHub to read. For a tree with no Installation to say, which used to be rancher/dashboard
 * whatever was cloned - and so a deleted review of another repository's #18 came back as
 * rancher/dashboard's #18. Read, never followed: the tree is the workspace's to write, so a link
 * or an oversized file in place of the config is no answer.
 */
function treeRepo(name) {
  try {
    const file = path.join(WORKSPACES_ROOT, name, 'dashboard', '.git', 'config');
    const seen = fs.lstatSync(file);

    if (!seen.isFile() || seen.size > 64 * 1024) {
      return '';
    }
    const repo = repoFromGitConfig(fs.readFileSync(file, 'utf8'));

    return REPO_NAME.test(repo) ? repo : '';
  } catch {
    return '';
  }
}

/**
 * A workspace that is only a directory: no namespace, no Installation, nothing running.
 *
 * Which is a real state and not an error. It is what a workspace is after its cluster objects
 * are gone but its checkout, its artifacts and its conversations are not - and what the Apps
 * Plus side looks like while a cluster is unreachable. Listing it is the honest answer: the work
 * is on the disk, and a person can open it, read it, or delete it for good.
 */
function workspaceFromDirectory(name) {
  return {
    name,
    title:     '',
    namespace: `dev-${ name }`,
    cluster:   'local',
    app:       '',
    port:      DEFAULT_WORKSPACE_PORT,
    scheme:    DEFAULT_WORKSPACE_SCHEME,
    preview:   false,
    state:     'stopped',
    createdAt: statCreated(name),
    image:     '',
    replicas:  0,
    ready:     0,
    detail:    'on disk; nothing running',
  };
}

/** When the tree was made, which is the closest thing a directory has to a creation time. */
function statCreated(name) {
  try {
    return new Date(fs.statSync(`${ WORKSPACES_ROOT }/${ name }`).mtime).toISOString();
  } catch {
    return '';
  }
}

// Index labelled objects by workspace name (last wins, as listWorkspaces' own map build does).
function byWorkspace(list) {
  const map = new Map();

  for (const item of list?.items || []) {
    const ws = item.metadata?.labels?.[LABEL_WORKSPACE];

    if (ws) map.set(ws, item);
  }

  return map;
}

/**
 * The workspace list as last built: `{rev, changedAt, checkedAt, workspaces}`, served on /registrar
 * from here and pushed when `workspaces` changes.
 *
 * It was rewritten into the ConfigMap with a fresh `at` on every 15 s tick whether anything had
 * changed or not, and that `at` made every write news: the hub pushed /registrar four times a
 * minute, and every open tab answered each push with its whole sidebar sweep. Now the ConfigMap is
 * written only when the list changes, `checkedAt` (which news.mjs ignores) says how recently it was
 * looked at, and the frame carries the rows so a page has nothing to read back.
 */
let registrarDoc = null;

/** The list as /registrar answers it: from memory, else the ConfigMap as last written. */
async function registrarAnswer() {
  if (registrarDoc) {
    const { rev, changedAt, checkedAt, workspaces } = registrarDoc;

    return { rev, changedAt, checkedAt, workspaces };
  }
  const doc = await readDoc(REGISTRAR, 'workspaces.json').catch(() => null);

  return doc ? { rev: 0, changedAt: doc.changedAt || doc.at || '', checkedAt: doc.at || '', workspaces: doc.workspaces || [] } : { rev: 0, changedAt: '', checkedAt: '', workspaces: [] };
}

/** Keep the list built this tick: written and pushed only if it differs from the last one. */
async function keepRegistrar(workspaces) {
  const now = new Date().toISOString();
  const text = JSON.stringify(workspaces);

  if (!registrarDoc) {
    // The first tick after a start: the ConfigMap may already say exactly this, and rewriting it
    // would push a change that is not one.
    const stored = await readDoc(REGISTRAR, 'workspaces.json').catch(() => null);

    if (stored && JSON.stringify(stored.workspaces || []) === text) {
      registrarDoc = {
        rev: 1, changedAt: stored.changedAt || stored.at || now, checkedAt: now, workspaces, text,
      };

      return;
    }
  }
  if (registrarDoc && registrarDoc.text === text) {
    registrarDoc.checkedAt = now;

    return;
  }
  registrarDoc = {
    rev: (registrarDoc?.rev || 0) + 1, changedAt: now, checkedAt: now, workspaces, text,
  };
  // `at` too, for a page of an older version still reading the ConfigMap for its staleness.
  await writeDoc(REGISTRAR, 'workspaces.json', { at: now, changedAt: now, workspaces }, { 'dev.rancher.io/kind': 'registrar' });
  hubPublish((p) => p === '/registrar');
}

async function reconcileRegistrar(instances) {
  // Local objects only; a downstream workspace's Deployment/pod live on its own cluster and are
  // reported into DOWNSTREAM_STATE by the agent pod instead (it alone can reach them). The
  // informer's copies, each LISTed instead only when that copy cannot be vouched for.
  const [deps, pods, nss] = await Promise.all([
    kubeList('wsDeployments') || k8s(`/apis/apps/v1/deployments?labelSelector=${ encodeURIComponent(LABEL_WORKSPACE) }`).catch(() => null),
    kubeList('wsPods') || k8s(`/api/v1/pods?labelSelector=${ encodeURIComponent(LABEL_WORKSPACE) }`).catch(() => null),
    kubeList('wsNamespaces') || k8s(`/api/v1/namespaces?labelSelector=${ encodeURIComponent(LABEL_WORKSPACE) }`).catch(() => null),
  ]);

  // These three reads DECIDE each local workspace's state. If any failed, a workspace whose objects
  // we could not read falls to workspaceFromInstance ('starting') - wrong. Skip the tick: the list
  // stands as it was, its `checkedAt` ages, and a page says "as of" rather than drawing a guess.
  if (!deps || !pods || !nss) {
    console.error('[dev-api] reconcileRegistrar: a local list read failed, leaving registrar unchanged this tick');

    return;
  }
  // Not awaited: a namespace's objects written again must not hold the list back.
  repairTerminals(nss.items).catch((e) => console.error('[dev-api] repairing terminal scripts failed:', e.message || e));
  const depBy = byWorkspace(deps);
  const podBy = byWorkspace(pods);
  const nsBy = byWorkspace(nss);
  const downstream = (await downstreamState().catch(() => null)) || {};
  const workspaces = [];

  /*
   * What exists is what is on the disk, plus what is on its way there.
   *
   * The disk comes first and is the reason a workspace is listed at all: a tree under
   * /workspaces IS the workspace, and its namespace and Installation are machinery that may be
   * absent, late, or left behind. An Installation with no tree yet is kept too, because the
   * tree is made by the pod a minute or so after the Installation is - and a workspace that
   * vanished from the sidebar for the first minute of its life would be a worse bug than the
   * one this fixes.
   *
   * A directory listing that FAILED is not an empty disk: `workspaceDirs` answers null for that,
   * and the registrar is left alone this tick for the same reason the three reads above do it.
   */
  const dirs = workspaceDirs();

  if (!dirs) {
    console.error('[dev-api] reconcileRegistrar: the workspaces disk could not be read, leaving registrar unchanged this tick');

    return;
  }

  const instBy = new Map();

  for (const inst of instances.items || []) {
    const name = inst.metadata?.labels?.[LABEL_WORKSPACE];

    if (name) {
      instBy.set(name, inst);
    }
  }

  // A workspace being removed is gone from the list the moment it is asked for, whatever of it is
  // still on its way out - see wsTeardown.
  const removing = wsDeletingNames();

  for (const name of [...new Set([...dirs, ...instBy.keys()])]) {
    if (removing.has(name)) {
      continue;
    }
    const inst = instBy.get(name) || null;
    const labels = inst?.metadata?.labels || {};
    const cluster = labels[LABEL_CLUSTER] || 'local';
    let ws;

    if (!inst && !nsBy.has(name)) {
      // A tree and nothing else. Listed, because the work in it is still there to open.
      ws = workspaceFromDirectory(name);
    } else if (cluster === 'local' && nsBy.has(name)) {
      ws = workspaceFromLocal(nsBy.get(name), depBy.get(name), podBy.get(name));
    } else {
      ws = workspaceFromInstance(inst);
      if (cluster !== 'local') {
        const ds = downstream[name];

        if (ds?.state) {
          ws.state = ds.state;
          ws.detail = ds.detail || ws.detail;
          ws.replicas = ds.replicas ?? ws.replicas;
          ws.ready = ds.ready ?? ws.ready;
        }
      }
    }
    if (inst?.metadata?.deletionTimestamp) ws.state = 'removing';
    ws.role = labels[LABEL_ROLE] || '';
    // Whose it is (P2.13's own-only lists): the owners step's label; '' for one nobody owns, which every list keeps.
    ws.owner = String(labels['dev.rancher.io/owner'] || '');
    /*
     * What it is for (step 17), from its Installation's labels, so the page groups it and finds it by
     * them rather than by its name: the kind, the pull request, issue or bug, and whether it is leased.
     * A tree with no Installation is read by its name, which is all it has; an Installation with no
     * labels (until the backfill's next run) is `other` (step 21). A preview is nobody's piece of work.
     */
    ws.identity = identityRow(inst?.spec?.app === PREVIEW_APP ? {
      kind: 'other', leased: false, labelled: true,
    } : identityOf(inst || { name }));
    /*
     * Which repository the workspace is for, from its Installation, whichever branch above
     * built the row.
     *
     * `workspaceFromInstance` reads it; the other two cannot - a local workspace's row is built
     * from its namespace, Deployment and pod, and a directory's from the disk, and the value
     * lives on the Installation. So a local workspace for a pull request in another repository
     * was published with no `repo`, every page read `rancher/dashboard`, and GitHub answered
     * 404 for a number that is somebody else's. `lte-pr-1202` is
     * harvester/harvester-ui-extension and had no rail at all because of it.
     *
     * A tree whose Installation is gone reads it off its own checkout (treeRepo). Otherwise it
     * fell to rancher/dashboard too: lte-pr-18, deleted, left a tree of
     * rancher/longhorn-ui-extension behind, and the sidebar listed it as rancher/dashboard#18,
     * "More no dapper", Merged in 2019.
     */
    const repo = String(inst?.spec?.values?.repo || '').trim() || (inst ? '' : treeRepo(name));

    if (repo) {
      ws.repo = repo;
    }
    workspaces.push(ws);
  }
  workspaces.sort((a, b) => a.name.localeCompare(b.name));

  await keepRegistrar(workspaces);
}

/**
 * Every workspace an Installation puts on a cluster other than `local`, `{ workspaces: [{ name,
 * cluster }] }`: what registrar-state.sh reads its downstream Deployments for. The names and the rule
 * are the script's own (a workspace label and a cluster label, a share or a preview left out).
 */
function registrarDownstream() {
  const held = kube.list('instances');

  if (!held) {
    throw failure(503, 'dev-api is not watching the Installations just now; list them instead.');
  }
  const workspaces = [];

  for (const inst of held) {
    const name = inst.metadata?.labels?.[LABEL_WORKSPACE] || '';
    const cluster = inst.metadata?.labels?.[LABEL_CLUSTER] || '';

    if (name && cluster && cluster !== 'local' && !/^(preview|storybook)-/.test(name)) {
      workspaces.push({ name, cluster });
    }
  }

  return { workspaces: workspaces.sort((a, b) => a.name.localeCompare(b.name)) };
}

/** What the agent pod last reported of the downstream workspaces: the watched ConfigMap, else read. */
async function downstreamState() {
  const held = kube.list('downstream');

  if (held) {
    try {
      return JSON.parse(held[0]?.data?.['state.json'] || '{}') || {};
    } catch {
      return {};
    }
  }

  return readDoc(DOWNSTREAM_STATE, 'state.json');
}

/*
 * A workspace's terminal scripts, put back where its namespace lost them (terminalsToRepair).
 *
 * wsFinishNamespace writes them on every setup and every start; this is for a namespace that lost
 * them in between, which a re-render onto a changed App does, or a person deleting the ConfigMap, and
 * for one whose map lacks a file a release added (multi-user's dev-proof), so a running workspace gets
 * it without waiting for its next start. A seed without that file is tried again when the seed changes (the
 * `agentSeed` watch), or after the gap. Run
 * a few seconds after the informer sees a `dev-terminal` deleted, and on the registrar's clock against
 * the namespaces it has just read, both from the informer's copies (a LIST only when it cannot vouch
 * for them). It was every tab's sweep that checked, with a GET per workspace, then a LIST a reconcile.
 */
const TERMINAL_REPAIR_GAP_MS = 10 * 60_000;
/**
 * namespace -> when it was last repaired, so one that cannot be is not tried on every tick. Cleared
 * when the informer sees the ConfigMap arrive, so a repair that worked does not hold back the next.
 */
const terminalRepairs = new Map();

const repairTerminals = singleFlight(async(namespaces) => {
  const terminals = kubeList('terminals') || await k8s(`/api/v1/configmaps?fieldSelector=${ encodeURIComponent(`metadata.name=${ WS_TERMINAL_MAP }`) }`).catch(() => null);

  // A list that did not arrive says nothing is missing, not that everything is.
  if (!terminals) {
    return;
  }
  const names = terminalsToRepair(namespaces, terminals.items, {
    label: LABEL_WORKSPACE, removing: wsDeletingNames(), tried: terminalRepairs, gapMs: TERMINAL_REPAIR_GAP_MS, files: WS_TERMINAL_FILES,
  });

  for (const name of names) {
    const had = terminals.items.find((cm) => cm?.metadata?.namespace === `dev-${ name }`);
    const lacked = had ? WS_TERMINAL_FILES.filter((f) => typeof had.data?.[f] !== 'string') : [...WS_TERMINAL_FILES];

    terminalRepairs.set(`dev-${ name }`, Date.now());
    await wsFinishNamespace(name, '', () => {})
      .then((seedLacks) => console.log(`[dev-api] ${ terminalRepairOutcome(`dev-${ name }`, {
        map: WS_TERMINAL_MAP, had: !!had, lacked, seedLacks,
      }).line }`))
      .catch((e) => console.error(`[dev-api] dev-${ name }: its terminal scripts could not be written again:`, e.message || e));
  }
});

// The server-side half of releaseWhenEmpty (appinstance.js): an Installation with the cleanup
// finalizer stays Terminating until its Bundles are deleted and the finalizer cleared.
//
// Every Installation, not only workspaces: shares, previews and rancher-master are deleted the same
// way, and this is the only thing that finishes them now. apps-plus-api did it until 2026-11-12, but
// it ran in Extension Studio's namespace on Studio's service account, and Studio is gone. A Bundle
// belongs to the Installation its `appsplus.io/instance` label names (`appsplus.io/install` on older
// ones), or failing both, the one its `apps-plus-<name>` says.
//
// Except a cluster-provisioning instance: that is left to the browser, whose teardown also removes
// the downstream cluster - releasing it here would leave that cluster behind.
async function finishDeletes(instances, bundles) {
  // A failed Bundle read arrives as null. Treating that as "no bundles" would clear a workspace's
  // cleanup finalizer while its Bundle (and the running release) still exist - the one thing the
  // finalizer exists to prevent. On any doubt, do nothing this tick, exactly as the instance read.
  if (!bundles) return;

  const bundlesBy = new Map();

  for (const b of bundles?.items || []) {
    const n = b.metadata?.name || '';
    const labels = b.metadata?.labels || {};
    const owner = labels['appsplus.io/instance'] || labels['appsplus.io/install'] || (n.startsWith(APPS_PLUS_PREFIX) ? n.slice(APPS_PLUS_PREFIX.length) : '');

    if (owner) {
      if (!bundlesBy.has(owner)) bundlesBy.set(owner, []);
      bundlesBy.get(owner).push(b);
    }
  }

  for (const inst of instances.items || []) {
    const meta = inst.metadata || {};
    const name = meta.name;

    if (!name || !meta.deletionTimestamp) continue;
    if (!(meta.finalizers || []).includes(CLEANUP_FINALIZER)) continue;
    if (inst.spec?.provisionCluster?.enabled) continue;

    let remaining = false;

    for (const b of bundlesBy.get(name) || []) {
      remaining = true;
      if (!b.metadata?.deletionTimestamp) {
        await k8s(`/apis/fleet.cattle.io/v1alpha1/namespaces/${ b.metadata.namespace }/bundles/${ b.metadata.name }`, { method: 'DELETE' })
          .catch((e) => {
            if (e.status !== 404) console.error(`[dev-api] finishDeletes: bundle ${ b.metadata.name }:`, e.message || e);
          });
      }
    }
    if (remaining) continue; // wait for the Bundle to be gone before releasing the finalizer

    const left = (meta.finalizers || []).filter((f) => f !== CLEANUP_FINALIZER);

    await k8s(`${ INSTANCES }/${ meta.name }`, { method: 'PATCH', body: JSON.stringify({ metadata: { finalizers: left } }) })
      .then(() => console.log(`[dev-api] finished delete of ${ name } (cleanup finalizer cleared)`))
      .catch((e) => {
        if (e.status !== 404) console.error(`[dev-api] finishDeletes: clear finalizer ${ name }:`, e.message || e);
      });
  }
}

// The fast loop: finish deletes and refresh the registrar. Separate from reconcileTeardown so the
// nav stays fresh and deletes finish promptly without running the heavier orphan sweep as often.
// Since step 10 it reads the informer's copies, runs on its clock for the disk (a tree has no watch)
// and a few hundred milliseconds after any watched change (registrarSoon), and lists the Bundles only
// when an Installation is waiting on them: that LIST was four a minute for a delete a day.
async function reconcileWorkspaces() {
  const instances = await installations('reconcileWorkspaces');

  if (!instances) {
    return;
  }
  const finishing = (instances.items || []).some((i) => i.metadata?.deletionTimestamp && (i.metadata.finalizers || []).includes(CLEANUP_FINALIZER) && !i.spec?.provisionCluster?.enabled);
  const bundles = finishing ? await k8s(BUNDLES).catch(() => null) : { items: [] };

  await finishDeletes(instances, bundles).catch((e) => console.error('[dev-api] finishDeletes failed:', e.message || e));
  await reconcileRegistrar(instances).catch((e) => console.error('[dev-api] reconcileRegistrar failed:', e.message || e));
}

/** The registrar rebuilt from the informer's copies a moment after a watched change: a burst of them is one rebuild. */
const registrarSoon = informerSoon(() => reconcileWorkspaces().catch((e) => console.error('[dev-api] reconcileWorkspaces failed:', e.message || e)), 500);

/** A lost `dev-terminal` put back a few seconds after the watch saw it go: long enough for its namespace's own deletion to show. */
const terminalsSoon = informerSoon(async() => {
  const namespaces = kube.list('wsNamespaces');

  if (namespaces) {
    await repairTerminals(namespaces).catch((e) => console.error('[dev-api] repairing terminal scripts failed:', e.message || e));
  }
}, 3_000);

/** Each workspace's Installation as its status depends on it, to tell a change that matters from a status write. */
const instanceSeen = new Map();

function instanceIdentity(inst) {
  const labels = inst?.metadata?.labels || {};

  return [labels[LABEL_ROLE] || '', String(inst?.spec?.values?.repo || ''), inst?.metadata?.uid || '', inst?.metadata?.deletionTimestamp ? 'removing' : ''].join('|');
}

/**
 * An Installation moved. Its workspace's status is derived again now (workspaceMoved, and the tick
 * kicked) when what the status reads of it changed - made, removed, another repository, another role,
 * made again under its name - rather than on the status tick's next pass; and the registrar is rebuilt.
 */
function instanceChanged(type, inst, prev) {
  // Any of them may now differ from what it was rendered from (step 11): the check finds which.
  rendersSoon();
  if (type === 'SYNCED') {
    instanceSeen.clear();
    for (const held of kube.list('instances') || []) {
      if (held.metadata?.labels?.[LABEL_WORKSPACE]) {
        instanceSeen.set(held.metadata.labels[LABEL_WORKSPACE], instanceIdentity(held));
      }
    }
    registrarSoon();

    return;
  }
  const name = inst?.metadata?.labels?.[LABEL_WORKSPACE] || prev?.metadata?.labels?.[LABEL_WORKSPACE] || '';
  const identity = type === 'DELETED' ? '' : instanceIdentity(inst);

  if (name && instanceSeen.get(name) !== identity) {
    if (identity) {
      instanceSeen.set(name, identity);
    } else {
      instanceSeen.delete(name);
    }
    workspaceMoved(name);
    kickStatusTick();
  }
  registrarSoon();
}

/**
 * What dev-api watches, and what each change sets off. Started once, at listen; each kind is listed,
 * then watched for as long as the process runs (informer.mjs). Every reader of these kinds reads the
 * copies (kubeList) and LISTs only when a copy cannot be vouched for.
 */
function watchKubernetes() {
  const label = (key) => `labelSelector=${ encodeURIComponent(key) }`;
  const named = (name) => `fieldSelector=${ encodeURIComponent(`metadata.name=${ name }`) }`;

  kube.add('instances', { path: INSTANCES, onChange: instanceChanged });
  kube.add('wsNamespaces', { path: '/api/v1/namespaces', query: label(LABEL_WORKSPACE), onChange: () => registrarSoon() });
  kube.add('wsDeployments', { path: '/apis/apps/v1/deployments', query: label(LABEL_WORKSPACE), onChange: () => registrarSoon() });
  kube.add('wsPods', { path: '/api/v1/pods', query: label(LABEL_WORKSPACE), onChange: () => registrarSoon() });
  kube.add('downstream', { path: `/api/v1/namespaces/${ NAMESPACE }/configmaps`, query: named(DOWNSTREAM_STATE), onChange: () => registrarSoon() });
  kube.add('terminals', {
    path:     '/api/v1/configmaps',
    query:    named(WS_TERMINAL_MAP),
    onChange: (type, cm) => {
      if (type === 'ADDED') {
        terminalRepairs.delete(cm?.metadata?.namespace);
      } else if (type === 'DELETED') {
        terminalsSoon();
      }
    },
  });
  // The agent pod's seed, which a repair copies the terminal files from. A release writes it after dev-api has started,
  // so a namespace tried before then is held without the new file (terminalRepairOutcome): its change ends every hold.
  kube.add('agentSeed', {
    path:     `/api/v1/namespaces/${ AGENT_NAMESPACE }/configmaps`,
    query:    named(AGENT_SEED_MAP),
    onChange: () => {
      terminalRepairs.clear();
      terminalsSoon();
    },
  });
  kube.add('toolNamespaces', {
    path:     '/api/v1/namespaces',
    query:    label(LABEL_TOOL),
    onChange: (type, ns, prev) => toolsMoved(type === 'SYNCED' ? '' : ns?.metadata?.labels?.[LABEL_TOOL_OF] || prev?.metadata?.labels?.[LABEL_TOOL_OF] || ''),
  });
  // Every person's (P2.9): dev-system's, and each moved person's namespace; automationDefs takes the acting person's.
  kube.add('agentDefs', { path: '/api/v1/configmaps', query: label('dev.rancher.io/kind=agent'), onChange: () => hubPublish((p) => p === '/automations/defs') });
  // The Apps, since step 11: an App's definition changing is what renders its Installations again.
  kube.add('apps', { path: APPS, onChange: () => rendersSoon() });
}

/**
 * The people (multi-user phase 2, 2.1): each one's record, `dev-u-<id>/person`, read by whom a call acts for, and the
 * private namespaces a record is trusted in (person-record.mjs, personRecordsFrom). Watched beside watchKubernetes'
 * kinds, which are the loops'; these are read by the acting person (peopleRecordsNow).
 */
function watchPeople() {
  const label = (key) => `labelSelector=${ encodeURIComponent(key) }`;

  kube.add('personRecords', { path: '/api/v1/configmaps', query: label(PERSON_RECORD_SELECTOR) });
  kube.add('personNamespaces', { path: '/api/v1/namespaces', query: label('dev.rancher.io/kind=person') });
}

// ── Workspace media (Review tab) ──────────────────────────────────────────────
const MEDIA_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.webm', '.mp4', '.mov']);

/** A workspace's artifacts tree on the node, as this pod sees it (read-only mount). */
function workspaceArtifactsRoot(ws) {
  /*
   * A kept set, asked for as `set:<workspace>`.
   *
   * Artifacts are hardlinked into `.artifacts/<workspace>` before a workspace's tree is
   * deleted (housekeeping.mjs, captureArtifacts), so what the work produced outlives the
   * workspace that produced it. Those sets are served through this same route, which is what
   * gives them the containment check, the content types and the range handling already here -
   * a second file route for the same files would be the place the two disagree.
   *
   * `set:<name>` is the internal spelling; on the wire it is a path segment
   * (`/workspace/set/<name>/media`), because a colon in a URL is percent-escaped by the client
   * and `url.pathname` does not decode it - so a route matching a colon would never fire.
   *
   * The set's own name still goes through the same check as a workspace's.
   */
  const kept = /^set:(.+)$/.exec(String(ws || ''));

  if (kept) {
    return /^[a-z0-9][a-z0-9-]*$/.test(kept[1]) ? path.join(WORKSPACES_ROOT, '.artifacts', kept[1]) : '';
  }

  if (!/^[a-z0-9][a-z0-9-]*$/.test(ws)) {
    return '';
  }

  return path.join(WORKSPACES_ROOT, ws, 'artifacts');
}

/**
 * Everything under a workspace's artifacts, newest first, with its path and type.
 *
 * `mediaOnly` because there are two callers with different needs. The review panel wants the
 * images and the recordings, which is what it can show. A card wants whatever the agent actually
 * left there - a log, a JSON report, a diff - because `wants` is no longer a closed list of
 * fourteen names and a card can surface anything in this tree. Filtering to media by default
 * would make the wider case the surprising one, so the filter is the caller's to ask for.
 */
function listWorkspaceMedia(ws, mediaOnly = false) {
  const root = workspaceArtifactsRoot(ws);

  if (!root) {
    return [];
  }

  const found = [];
  const walk = (dir, rel) => {
    if (found.length >= 300) {
      return;
    }

    let entries = [];

    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      const relPath = rel ? `${ rel }/${ entry.name }` : entry.name;

      if (entry.isDirectory()) {
        walk(abs, relPath);
      } else if (!mediaOnly || MEDIA_EXTS.has(extOf(entry.name))) {
        let stat = { size: 0, mtimeMs: 0 };

        try {
          stat = fs.statSync(abs);
        } catch { /* raced deletion */ }

        found.push({
          path: relPath, name: entry.name, type: ARTIFACT_TYPES[extOf(entry.name)] || 'application/octet-stream', size: stat.size, mtimeMs: stat.mtimeMs,
        });
      }
    }
  };

  walk(root, '');

  return found.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/** How many files one walk of an artifacts tree will stat before it says the rest is uncounted. */
const ARTIFACT_WALK_MAX = 20000;

/**
 * Every file under one directory of a workspace's artifacts, however deep, as `{ path, name,
 * type, size, mtimeMs }` with `path` relative to the artifacts root. `deep` false keeps to the
 * directory's own files, which is what the root's group is: its subdirectories are groups of
 * their own. Only regular files - a link is not followed out of the tree.
 */
function walkArtifacts(root, rel, deep, each) {
  let seen = 0;
  const walk = (dir, at) => {
    let entries = [];

    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (seen >= ARTIFACT_WALK_MAX) {
        return;
      }
      const abs = path.join(dir, entry.name);
      const relPath = at ? `${ at }/${ entry.name }` : entry.name;

      if (entry.isDirectory()) {
        if (deep) {
          walk(abs, relPath);
        }
      } else if (entry.isFile()) {
        let stat;

        try {
          stat = fs.statSync(abs);
        } catch {
          continue; // raced deletion
        }
        seen++;
        each({
          path: relPath, name: entry.name, type: ARTIFACT_TYPES[extOf(entry.name)] || 'application/octet-stream', size: stat.size, mtimeMs: stat.mtimeMs,
        });
      }
    }
  };

  walk(rel ? path.join(root, rel) : root, rel);

  return seen >= ARTIFACT_WALK_MAX;
}

/** The whole-tree answer is asked for by every open workspace page once a minute; kept a few seconds. */
const artifactGroupCache = new Map();

/**
 * A workspace's artifacts as the directory it is: one group per top-level directory, and one
 * for the files that sit loose beside them (`dir: ''`). Each group says how many files it holds
 * in all, how large they are together and when the newest was written, and carries its newest
 * `per` files - enough to draw the group, without a recording's six thousand frames costing a
 * megabyte of JSON on every poll. The rest of a group is read a page at a time (pageArtifacts).
 */
function groupArtifacts(ws, per = 12) {
  const root = workspaceArtifactsRoot(ws);

  if (!root) {
    return { groups: [], total: 0, truncated: false };
  }
  const key = `${ ws }:${ per }`;
  const hit = artifactGroupCache.get(key);

  if (hit && Date.now() - hit.at < 5000) {
    return hit.value;
  }
  const groups = new Map();
  const truncated = walkArtifacts(root, '', true, (file) => {
    const slash = file.path.indexOf('/');
    const dir = slash === -1 ? '' : file.path.slice(0, slash);
    let group = groups.get(dir);

    if (!group) {
      group = {
        dir, count: 0, size: 0, mtimeMs: 0, files: [],
      };
      groups.set(dir, group);
    }
    group.count++;
    group.size += file.size;
    group.mtimeMs = Math.max(group.mtimeMs, file.mtimeMs);
    group.files.push(file);
    // Only the newest are kept, trimmed as the walk goes so a directory of frames is never held whole.
    if (group.files.length > per * 8) {
      group.files = group.files.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, per);
    }
  });
  const list = [...groups.values()].map((g) => ({ ...g, files: g.files.sort((a, b) => b.mtimeMs - a.mtimeMs || a.path.localeCompare(b.path)).slice(0, per) }))
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  const value = { groups: list, total: list.reduce((n, g) => n + g.count, 0), truncated };

  artifactGroupCache.set(key, { at: Date.now(), value });
  if (artifactGroupCache.size > 200) {
    artifactGroupCache.delete(artifactGroupCache.keys().next().value);
  }

  return value;
}

/** One group's files, newest first, a page at a time. `dir` is a top-level directory, or '' for the loose files. */
function pageArtifacts(ws, dir, offset = 0, limit = 48) {
  const root = workspaceArtifactsRoot(ws);

  if (!root || dir.includes('/') || dir === '.' || dir === '..') {
    return { files: [], count: 0 };
  }
  const files = [];

  walkArtifacts(root, dir, !!dir, (file) => files.push(file));
  files.sort((a, b) => b.mtimeMs - a.mtimeMs || a.path.localeCompare(b.path));

  return { files: files.slice(offset, offset + limit), count: files.length };
}

/**
 * Resolve one artifact's absolute path, or '' if it escapes the tree or is gone.
 *
 * The extension-only check went with the lister's: a card can now list anything an agent left
 * here, and a listing of files that cannot be fetched is a listing of dead links. What stays is
 * the only check that was ever load-bearing - the resolved path has to be inside the workspace's
 * own artifacts directory, so `../../etc/passwd` resolves out and is refused. The type is still
 * reported from the extension (see ARTIFACT_TYPES), with a byte stream as the fallback.
 */
function workspaceMediaPath(ws, rel) {
  const root = workspaceArtifactsRoot(ws);

  if (!root) {
    return '';
  }

  const file = path.resolve(root, rel);

  if (file !== root && !file.startsWith(root + path.sep)) {
    return '';
  }

  try {
    return fs.statSync(file).isFile() ? file : '';
  } catch {
    return '';
  }
}

// ── The event socket ────────────────────────────────────────────────────────────────────────
//
// One WebSocket per page, carrying everything the page used to poll for.
//
// The browser was asking for the same dozen things on a dozen timers - the sidebar every five
// seconds, a workspace's status every fifteen, a pull request's comments every two and a half -
// and every tab asked separately, each request paying for a Rancher session lookup, an
// apiserver proxy hop and a full answer that was almost always the answer it already had. The
// network panel was a wall of 200s saying "still the same".
//
// So the asking moved here. A page subscribes to the paths it cares about; this process reads
// each one ONCE however many pages are watching, and sends a path's answer only when it has
// actually changed. Nothing is read at all while nobody is watching it, which is the part a
// timer in a component can never manage.
//
// Deliberately not a new API: a topic IS a GET path this server already serves, and what is
// pushed is byte-for-byte what that path returns. So there is one implementation of every
// answer, the fallback when a socket cannot be opened is just fetching the path, and nothing
// has to be kept in step.

/**
 * What a page may watch, and how often this process looks.
 *
 * An allowlist rather than "any GET route": a watch turns one request into a loop that runs
 * until the page closes, and that is not something to hand out to a path nobody has thought
 * about. The cadence beside each is the one the browser used to use, so nothing gets fresher
 * or staler than it was - the win here is the asking, not the interval.
 *
 * A cadence may instead be a function of the path's last answer (hub-pace.mjs): a path its routes
 * publish is read often only while it is moving by itself, and otherwise on a slow floor.
 */
const WATCHABLE = [
  // Pushed when the list changes (keepRegistrar); the read is only a floor.
  [/^\/registrar$/, 60_000],
  // Slow on purpose: memory and a disk move, but not in a way anybody watches second by second,
  // and `df` is a syscall per mount. Ten seconds is well under the rate either number changes
  // meaningfully, and the hub only pushes when it actually has.
  [/^\/system\/stats$/, 10_000],
  // The plan's usage: dev-api reads it at most every five minutes whoever asks, so this is only
  // how soon a new number reaches the sidebar.
  [/^\/system\/usage$/, 60_000],
  // Read by every page's status chip; one reading shared by every tab, pushed when it changes.
  [/^\/system\/health$/, 30_000],
  // Pushed as each workspace is prepared; the floor is for another replica's.
  [/^\/agent-seed\/rollout$/, 30_000],
  [/^\/workspaces$/, 5_000],
  [/^\/conversations$/, 5_000],
  // The Assistant's feed: pushed by every message written (assistantChange); the floor is for the agents asking, read
  // live from the conversations document.
  [/^\/assistant$/, 5_000],
  // Published by start, stop, renew and the reaper (toolsMoved); read often only while a leased
  // tool is coming up or going, which nothing announces.
  [/^\/tools\/[a-z0-9-]+$/, toolsWatchEvery],
  // The live slot: pushed by every status the tool says and by the tool namespaces moving (liveSlotMoved), so
  // the floor is only for a change neither announced.
  [/^\/live$/, 30_000],
  // A person's preferences: pushed by every PATCH (step 13), so the floor is only for a change that came
  // another way (a hand edit, a write the other pod made in a roll), and is as late as a tab's
  // copy of them used to be allowed to get.
  [/^\/prefs\/[a-z0-9][a-z0-9.-]{0,200}$/, 300_000],
  // My Work's layout (P2.11): published on its writes; a cluster layout written by kubectl is seen within this.
  [/^\/prefs\/[a-z0-9][a-z0-9.-]{0,200}\/layout$/, 5_000],
  // A pull request's review document, by its repository (step 14): pushed by every route that writes
  // it and by its directory's watch (reviewPublish, reviewDocWatch), so the floor is only for an edit
  // neither saw. The number-only `/comments`, `/comments/revision` and `/review-run` topics a tab from
  // before step 14 watched went in step 21, a release after; GET /my-work/pr/{n} is no topic since
  // step 14, since no page watched it.
  [/^\/my-work\/pr\/[\w.-]+\/[\w.-]+\/\d+\/review$/, 15_000],
  [/^\/my-work\/jira\/changes$/, 30_000],
  // The Automations page. In memory or a small file each, so a few seconds costs nothing.
  [/^\/automations\/events$/, 3_000],
  [/^\/automations\/status$/, 3_000],
  // Pushed by the informer when a definition is saved or removed; the minute is only the floor.
  [/^\/automations\/defs$/, 60_000],
  // The VPN: whether it is up, and whether something is waiting for the person to log in.
  // Published by its routes (vpnChanged); read often only while the pod is moving through a login.
  [/^\/vpn$/, (status) => vpnWatchEvery(status, sharedVpn.isLoggingIn())],
  // Read often while somebody is waiting for a sign-in, so the prompt goes as soon as the browser is signed in.
  [/^\/github\/signin$/, (status) => (status?.asks?.length ? 10_000 : 60_000)],
  // Pushed by every ask (credentialAskNote); the floor is only for another dev-api process's.
  [/^\/secrets\/asks$/, 60_000],
  [/^\/browser\/contexts$/, 15_000],
  [/^\/workspaces\/status$/, 3_000],
  [/^\/automations\/runs\/r[0-9a-z]{10,24}$/, 2_000],
  // The GitHub store. Pushed the moment an item moves (hubPublish); the minute is only the floor
  // for a change that somehow did not say so.
  [/^\/github\/items$/, 60_000],
  [/^\/github\/items\/[\w.-]+\/[\w.-]+\/\d+$/, 60_000],
  [/^\/github\/status$/, 10_000],
  // My Work's queues (step B4b). The GitHub one is pushed when the events poll or a side read moves
  // it (myWorkQueuePublish); the minute is the floor, and how soon a late poll is said. The Jira one
  // is read again when its minute's hold has run out, while a page watches it.
  [/^\/my-work\/queue$/, 60_000],
  [/^\/my-work\/jira\/queue$/, 60_000],
  // Workspace setups: pushed as each one moves (wsSetupPublish); the floor is for another replica's.
  [/^\/workspaces\/setup$/, 15_000],
  [/^\/workspaces\/[a-z0-9-]+\/setup$/, 15_000],
  // Cluster settings: pushed by PATCH /settings so open tabs react live (e.g. hooksEnabled).
  [/^\/settings$/, 30_000],
  // Live Hooks: pushed by hook writes, status reports, and admin disable/enable actions.
  [/^\/me\/hooks$/, 15_000],
  [/^\/me\/hooks\/status$/, 15_000],
];

/** How often a page may ask for the same path, at most, whatever it says it wants. */
const WATCH_FLOOR_MS = 2_000;

/** Silence this long and a page should assume the socket is dead; the server pings at half. */
const PING_MS = 25_000;

/** What one page is allowed to watch at once - a bound on what a bug in the browser can do. */
const MAX_TOPICS = 64;

/** path -> the one loop reading it, shared by every page watching it. */
const watches = new Map();

function watchableEvery(pathname) {
  for (const [pattern, every] of WATCHABLE) {
    if (pattern.test(pathname)) {
      return every;
    }
  }

  return 0;
}

/**
 * Run a GET route exactly as the HTTP handler would, for a watch rather than a request.
 *
 * The subscribing request stands in for the caller - it is the same person, and it is what
 * `callerRequest` is read for - so a handler that resolves a credential of the caller's
 * resolves the same one it would have through HTTP.
 */
async function runGet(target, req) {
  const url = new URL(target, 'http://dev-api');

  for (const [method, pattern, handler] of routes) {
    const m = pattern.exec(url.pathname);

    if (m && method === 'GET') {
      await partsPersonOf(req);

      return callerRequest.run(req, () => handler(m, url, {}, req));
    }
  }

  throw Object.assign(new Error('No such path.'), { status: 404 });
}

/**
 * Read one watched path and tell whoever is listening, if the answer moved.
 *
 * Comparing the serialized answer is the whole change-detection scheme. It is not clever and it
 * does not need to be: these answers are kilobytes, the comparison is a string compare, and it
 * is the only test that cannot disagree with what the page would have received from a fetch.
 *
 * A read that overruns its own interval does not stack up behind itself - `reading` holds the
 * next tick off - because a slow answer getting slower is the one way a loop like this takes a
 * process down.
 */
async function pump(watch) {
  if (watch.reading) {
    return;
  }
  watch.reading = true;
  watch.stale = false;
  // This read is the next one: the timer it may have come early for is set again when it is done.
  clearTimeout(watch.timer);
  outboundCalls.count(`hub:read ${ shapeOf(watch.path) }`);
  try {
    const value = await runGet(watch.path, watch.req);
    const text = JSON.stringify(value ?? null);
    const news = newsOf(value);

    watch.value = value;
    if (news !== watch.news) {
      watch.news = news;
      watch.text = text;
      watch.error = '';
      watch.rev++;
      outboundCalls.count(`hub:frame ${ shapeOf(watch.path) }`, watch.subs.size);
      for (const client of watch.subs) {
        client.send(`{"t":${ JSON.stringify(watch.path) },"r":${ watch.rev },"d":${ text }}`);
      }
    }
  } catch (e) {
    const error = String(e?.message || e);

    // Said once per spell of failing, not once per tick: a path that has been broken for ten
    // minutes should not be ten minutes of identical frames.
    if (error !== watch.error) {
      watch.error = error;
      for (const client of watch.subs) {
        client.send(JSON.stringify({ t: watch.path, e: error }));
      }
    }
  } finally {
    watch.reading = false;
    watch.readAt = Date.now();
    // Told to read again while it was reading: what it just sent may predate the change.
    if (watch.again) {
      watch.again = false;
      if (watches.get(watch.key) === watch && watch.subs.size) {
        setImmediate(() => pump(watch));
      } else {
        watch.stale = true;
      }
    } else {
      scheduleWatch(watch);
    }
  }
}

/** How long a loop waits before its next read: its cadence, or what that makes of its last answer. */
function watchDelay(watch) {
  const every = typeof watch.every === 'function' ? watch.every(watch.value) : watch.every;

  return Math.max(Number(every) || 0, WATCH_FLOOR_MS);
}

/**
 * Set a loop's next read, `delay` from now. A timeout rather than an interval, because the delay
 * can change with every answer and every read (a publish too) starts the floor again. One timer per
 * loop, and none while no page is watching.
 */
function scheduleWatch(watch, delay = watchDelay(watch)) {
  clearTimeout(watch.timer);
  watch.timer = null;
  if (watches.get(watch.key) === watch && watch.subs.size) {
    watch.timer = setTimeout(() => pump(watch), delay);
  }
}

/**
 * Read the watched paths `test` picks now, rather than on their next tick: something has just
 * changed what they answer. This is what makes a watch a push - the interval beside each path in
 * WATCHABLE is then only how stale a change nobody announced can get.
 */
function hubPublish(test) {
  for (const watch of watches.values()) {
    if (!test(watch.path.split('?')[0], watch.path)) {
      continue;
    }
    outboundCalls.count(`hub:publish ${ shapeOf(watch.path) }`);
    if (!watch.subs.size) {
      // Lingering, with nobody to tell: the read waits for a page to come back (join).
      watch.stale = true;
    } else if (watch.reading) {
      watch.again = true;
    } else {
      pump(watch);
    }
  }
}

async function registrarAnswerFor(req) {
  const doc = await registrarAnswer();

  if (!req) {
    return doc;
  }
  const [caller, person] = await Promise.all([
    routeGuard.caller(req).catch(() => null),
    personOf(req).catch(() => null),
  ]);

  if (caller?.admin === true) {
    return doc;
  }
  const [usersRes, records] = await Promise.all([
    meUsers.get().catch(() => null),
    people.people().catch(() => []),
  ]);
  const users = Array.isArray(usersRes) ? usersRes : (usersRes?.items || []);
  const memberships = projectMembersState.current || await projectMembersLoadAll({ k8s, records: records || [] }).catch(() => null);
  const ownerNames = accessPeopleOwnerDisplayNames({ users, records: records || [] });

  return accessPeopleFilterRegistrar(doc, {
    caller, person, memberships, ownerNames, users, records: records || [],
  });
}

/**
 * The topics whose answer is the same for everyone (multi-user phase 2, 2.5): one watch each, keyed by the empty
 * owner. Every other topic is keyed by its subscriber's person, so two people never share a loop's answer and each
 * loop reads with its own person's request. `/vpn` and `/agent-seed/rollout` are per person (pm B3), and so is
 * `/system/health` since its `cli` is the caller's own pod's (multi-user phase 3, P3.7). `/registrar` is per person
 * so non-admins never receive another user's or unowned workspaces (N=56 Blocker 3a).
 */
const HUB_SHARED = new Set(['/system/stats', '/live', '/settings']);

/** The key a client's subscription to `path` is filed under: its person's owner name, or '' for a shared topic. */
function hubKey(client, path) {
  return `${ HUB_SHARED.has(new URL(path, 'http://dev-api').pathname) ? '' : client.owner }\u0000${ path }`;
}

/**
 * Whom a hub client's watches are keyed by: its person's canonical owner name (a page's by the principals the
 * aggregator vouched for, the agent pod's by the record that names it), else its caller's owner as before phase 2.
 */
async function hubOwnerOf(req) {
  return String((await personOf(req).catch(() => null))?.owner || await ownerOfCaller(req) || '');
}

/**
 * A page's subscription to `path`, checked first as a GET by the subscriber (route-guard.mjs, multi-user phase 1):
 * counted beside the join in report mode; in enforce mode the join waits for the answer, and a refusal is said for
 * that path alone. Held as asked meanwhile, so a subscription the page has dropped is not joined after it.
 */
function joinGuarded(client, path) {
  const asked = routeGuard.topic(client.req, path);

  if (!routeGuard.enforcing()) {
    return join(client, path);
  }
  const key = hubKey(client, path);

  client.asking = client.asking || new Set();
  client.asking.add(key);
  asked.then((refused) => {
    if (client.alive && client.asking.delete(key)) {
      return refused ? client.send(JSON.stringify({ t: path, e: refused.body.error })) : join(client, path);
    }
  });
}

/** Start watching `path` for `client`, joining the loop if one is already running. */
function join(client, path) {
  const every = watchableEvery(new URL(path, 'http://dev-api').pathname);

  if (!every) {
    client.send(JSON.stringify({ t: path, e: 'That path is not watchable.' }));

    return;
  }

  const key = hubKey(client, path);
  let watch = watches.get(key);

  if (!watch) {
    watch = {
      path, key, every, subs: new Set(), rev: 0, text: '', news: '', error: '', reading: false, req: client.req, value: undefined, readAt: 0, stale: false, timer: null, linger: null,
    };
    watches.set(key, watch);
    watch.subs.add(client);
    client.topics.add(key);
    pump(watch);

    return;
  }

  const returning = !watch.subs.size;

  if (watch.text) {
    // Whatever the loop last read, now, so a page that has just subscribed is not blank until
    // the next tick. It is the same frame the loop would have sent.
    client.send(`{"t":${ JSON.stringify(watch.path) },"r":${ watch.rev },"d":${ watch.text }}`);
  }
  watch.subs.add(client);
  client.topics.add(key);

  if (returning) {
    // Back to a lingering loop: it reads when its floor falls due, or at once if a change was
    // published while nobody was watching. A read still on its way schedules itself.
    clearTimeout(watch.linger);
    watch.linger = null;
    watch.req = client.req;
    if (watch.reading) {
      watch.again = watch.again || watch.stale;
    } else {
      scheduleWatch(watch, hubReadIn({ readAt: watch.readAt, every: watchDelay(watch), stale: watch.stale }, Date.now()));
    }
  }
}

/**
 * Stop watching. A loop whose last page has gone stops reading but is kept for HUB_LINGER_MS, so
 * the page that comes straight back after a navigation finds its answer still there; then it goes.
 */
function leave(client, key) {
  const watch = watches.get(key);

  if (!watch) {
    return;
  }
  watch.subs.delete(client);
  client.topics.delete(key);

  if (!watch.subs.size) {
    clearTimeout(watch.timer);
    watch.timer = null;
    clearTimeout(watch.linger);
    watch.linger = setTimeout(() => {
      if (!watch.subs.size && watches.get(key) === watch) {
        clearTimeout(watch.timer);
        watches.delete(key);
      }
    }, HUB_LINGER_MS);
  }
}

/**
 * The same hub over a plain HTTP response, for the chain that will not carry an upgrade.
 *
 * The browser reaches this service through nginx and then the apiserver's proxy for the
 * Service, and an upgrade does not make it through: a websocket handshake sent down that path
 * arrives here as an ordinary GET, which is to say the `Upgrade` header is gone by the time
 * this process sees it. A chunked response, on the other hand, goes through both without
 * complaint - it is how a followed log gets out - so server-sent events are the transport that
 * works where the socket does not.
 *
 * Everything below the transport is the one hub: the same watches, shared the same way, pushing
 * the same frames. The only thing that differs is that a page cannot talk back on an event
 * stream, so the subscription comes in the query string and changing it means reopening - which
 * is fine, because a page's set of paths changes when you navigate and not otherwise.
 */
function serveEventStream(req, res, url) {
  res.writeHead(200, {
    'content-type':                'text/event-stream',
    'cache-control':               'no-cache, no-transform',
    connection:                    'keep-alive',
    // nginx buffers a proxied response by default, which for a stream means the page hears
    // nothing until the buffer fills - minutes of apparent silence on a live feed.
    'x-accel-buffering':           'no',
    'access-control-allow-origin': '*',
  });

  const client = {
    req,
    owner: '',
    topics: new Set(),
    alive: true,
    send(text) {
      if (client.alive) {
        try {
          res.write(`data: ${ text }\n\n`);
        } catch {
          // The close handler below is about to tidy this client up.
        }
      }
    },
  };

  const shut = () => {
    if (!client.alive) {
      return;
    }
    client.alive = false;
    clearInterval(beat);
    for (const key of [...client.topics]) {
      leave(client, key);
    }
    try {
      res.end();
    } catch {
      // Already finished.
    }
  };

  const beat = setInterval(() => client.send('{"beat":1}'), PING_MS / 2);

  req.on('close', shut);
  req.on('error', shut);
  res.on('error', shut);

  // A first byte now, so every proxy on the way commits to the response rather than holding the
  // headers back waiting to see whether this is really a stream.
  res.write(': open\n\n');

  hubOwnerOf(req).then((owner) => {
    if (!client.alive) {
      return;
    }
    client.owner = owner || '';
    client.send(JSON.stringify({ hello: 1, every: PING_MS }));
    for (const path of url.searchParams.getAll('sub').slice(0, MAX_TOPICS)) {
      if (path.startsWith('/')) {
        joinGuarded(client, path);
      }
    }
  }).catch(shut);
}

/**
 * The handshake, by hand, because this server has no node_modules to find a library in.
 *
 * It is the whole of RFC 6455 section 4.2.2 that matters: the key the client sent, concatenated
 * with the protocol's magic string, SHA-1'd, base64'd, sent back. A client that does not get
 * that header back refuses the connection, which is the point of it.
 */
function acceptWebSocket(req, socket) {
  const key = String(req.headers['sec-websocket-key'] || '');

  if (!key || String(req.headers.upgrade || '').toLowerCase() !== 'websocket') {
    socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');

    return false;
  }

  socket.write(handshakeResponse(key, (input) => crypto.createHash('sha1').update(input).digest('base64')));

  return true;
}

/**
 * One page's socket: what it is watching, and the plumbing that keeps it honest.
 *
 * `/events` and nothing else - a socket is not a second way into this API, it is a cheaper way
 * to ask the same questions - and the only message it takes is the full list of paths the page
 * wants. Full, not incremental, so a page that reconnects says what it wants in one frame and
 * does not have to remember what it had already said.
 */
async function serveEvents(req, socket, head) {
  /*
   * Who is asking, before a single frame is read.
   *
   * Two callers must never share one loop's answer, and the key a subscription is filed under
   * includes the owner - so a `sub` that arrived before this resolved would be filed under the
   * wrong one. Since multi-user phase 2 a page resolves to its person, so two people's pages
   * never share a loop but the topics in HUB_SHARED; anything inside the cluster resolves to
   * its own person and gets its own loop.
   *
   * The socket is still paused here - nothing reads it until the `data` handler below goes on -
   * so nothing is missed while this is in flight.
   */
  const owner = await hubOwnerOf(req).catch(() => '');

  if (!acceptWebSocket(req, socket)) {
    return;
  }

  socket.setNoDelay(true);

  const client = {
    req,
    owner,
    topics: new Set(),
    alive: true,
    send(text) {
      if (client.alive) {
        try {
          socket.write(encodeFrame(OP_TEXT, text));
        } catch {
          // A socket that has gone while we were writing to it is a socket that has gone; the
          // close handler is about to run and clean this client up.
        }
      }
    },
    // A pong carries the ping's payload straight back, so it cannot go through `send`.
    pong(payload) {
      if (client.alive) {
        try {
          socket.write(encodeFrame(OP_PONG, payload));
        } catch {
          shut();
        }
      }
    },
  };

  let buffer = head?.length ? Buffer.from(head) : Buffer.alloc(0);
  const joining = { opcode: 0, parts: [] };

  const shut = () => {
    if (!client.alive) {
      return;
    }
    client.alive = false;
    clearInterval(ping);
    for (const key of [...client.topics]) {
      leave(client, key);
    }
    try {
      socket.destroy();
    } catch {
      // Already gone.
    }
  };

  /*
   * A beat, as a message rather than a protocol ping.
   *
   * A browser answers a ping frame in its plumbing and never tells the page, so a page cannot
   * use one to tell a quiet socket from a dead one - and a socket through two proxies dies
   * quietly more often than it closes. A text frame it can see does both jobs: it keeps the
   * hop open and it is what the page's watchdog counts the silence from.
   */
  const ping = setInterval(() => {
    client.send('{"beat":1}');
  }, PING_MS / 2);

  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);

    let frames;

    try {
      ({ frames, rest: buffer } = decodeFrames(buffer));
    } catch (e) {
      try {
        socket.write(closeFrame(1009, String(e.message || e)));
      } catch {
        // Nothing to say it to.
      }

      return shut();
    }

    const { messages, control } = joinFrames(frames, joining);

    for (const frame of control) {
      if (frame.opcode === OP_PING) {
        client.pong(frame.payload);
      } else if (frame.opcode === OP_CLOSE) {
        return shut();
      }
    }

    for (const message of messages) {
      let asked;

      try {
        asked = JSON.parse(message.payload.toString('utf8'));
      } catch {
        continue;
      }

      if (!Array.isArray(asked?.sub)) {
        continue;
      }

      const wanted = new Set(asked.sub.filter((p) => typeof p === 'string' && p.startsWith('/')).slice(0, MAX_TOPICS)
        .map((p) => hubKey(client, p)));

      for (const key of [...client.topics]) {
        if (!wanted.has(key)) {
          leave(client, key);
        }
      }
      for (const key of [...(client.asking || [])]) {
        if (!wanted.has(key)) {
          client.asking.delete(key);
        }
      }
      for (const key of wanted) {
        if (!client.topics.has(key)) {
          joinGuarded(client, key.split('\u0000')[1]);
        }
      }
    }
  });

  socket.on('error', shut);
  socket.on('close', shut);
  client.send(JSON.stringify({ hello: 1, every: PING_MS }));
}

// ── Automations: the events log, and what runs on it ───────────────────────────────────────
//
// The Automations page has two halves and this is both of their back ends.
//
// **Events.** Two sources, recorded here whether or not anybody has a page open: a workspace's
// stage moving (recorded as this process writes the store, stageWritten) and the GitHub
// issues and pull requests the token's owner is assigned (a poll every three minutes - GitHub has
// no push channel for that; see automation-events.mjs). Each is a diff against what was kept
// last time, written to `events.jsonl` on the workspaces disk, the newest AUTO_EVENTS_KEEP of them.
//
// **Automations.** The definitions agent-defs.ts writes (`dev-agent-<name>` ConfigMaps). Every
// event is put to each of them as it is recorded (automation-rules.mjs), and what each said is
// kept ON the event: ran, or which constraint stopped it. A run is an agent conversation in the
// agent pod or a script run there as the pane user, started from here, so a closed dashboard
// misses nothing; its record and its output are on the same disk, under `runs/`.
//
// One process does the recording. The Deployment rolls with a surge, so for a few seconds of
// every publish there are two, and two pollers would record everything twice: the lease (a
// Kubernetes Lease since step 12, holderLease below) says which one it is, and the other serves what
// is on the disk and passes its writes to the holder. The disk is the truth; a process that takes the
// lease reads it before doing anything.

const AUTO_DIR = `${ WORKSPACES_ROOT }/.automations`;
/** The same directory, as the agent pod mounts it: the paths a script and a prompt are given. */
const AUTO_DIR_IN_AGENT = '/workspaces/.automations';
const AUTO_EVENTS_KEEP = 2000;
const AUTO_RUNS_KEEP = 100;
const AUTO_TICK_MS = 5_000;
const AUTO_OUTPUT_MAX = 256 * 1024;
const STAGES_MAP = 'dev-workspace-stages';
const RUN_ID_RE = /^r[0-9a-z]{10,24}$/;
const AUTOMATION_RE = /^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$/;
const AUTO_HOST = process.env.HOSTNAME || `dev-api-${ process.pid }`;
const LIVE_RUN_STATES = new Set(['requested', 'starting', 'running', 'waiting']);

/*
 * What the automations keep, per person since multi-user P2.9: their events, state (the poll's, the Team, the mutes,
 * the schedules), definitions, runs and poll, in the folder their record names for `automations` (the adopted
 * person's is `.automations`, adopted in place), held once per folder. `auto` is the acting person's (partsPerson:
 * the request's, else the loop's), so the code below acts for whoever it runs for; the lease and the stage store's
 * read are this process's, shared (AUTO_SHARED).
 */
const AUTO_SHARED = new Set(['holder', 'stagesAt', 'stageFeed', 'stagesCaught']);
const autoPeople = new Map();

/** A person's automations folder; `.automations` for nobody's, and for everyone before Finish. */
function autoOf(person = partsPerson()) {
  const dir = partsAt('automations', AUTO_DIR, person);

  if (!autoPeople.has(dir)) {
    // Made as it is first used: the log is appended to (autoAppend makes only nobody's), and a home starts empty.
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch { /* a place this process does not mount: its reads find nothing */ }
    autoPeople.set(dir, {
      dir,
      loadedAt: 0,
      diskMark: '',
      appended: 0,
      events:   [],
      ids:      new Set(),
      state:    null,
      defs:     { at: 0, list: [], version: -1 },
      cronSlot: '',
      polling:  false,
      pollNext: 0,
      pollFrom: 0,
      // From one, so a restart - every publish is one - reads what moved rather than everything.
      polls:    1,
    });
  }

  return autoPeople.get(dir);
}

const auto = new Proxy({
  holder:    false,
  stagesAt:  0,
  // What fed the tick the stage store's watch. Nothing does since step 10 took the watch away (dev-api
  // writes the store and records each write's events as it makes it, stageWritten), so `live` stays
  // false and the tick reads the store once a minute when nothing has. Since step 12 another replica
  // passes its stage writes to the holder, so that read is a backstop for a write the holder made in the
  // instant it lost the lease. Kept in this shape because B4c pins the tick that reads it byte for byte
  // until its switch.
  stageFeed: {
    live: false, error: '', pending: undefined, since: ''
  },
  // The read of the stage store a process makes as it takes the lease (holderTook), which its own
  // first stage write waits for (writeDerivedStages).
  stagesCaught: null,
}, {
  get: (shared, key) => (AUTO_SHARED.has(key) ? shared : autoOf())[key],
  set: (shared, key, value) => {
    (AUTO_SHARED.has(key) ? shared : autoOf())[key] = value;

    return true;
  },
});

/** Whether `person`'s automations are phase 1's: the adopted person's, or nobody's. */
function autoAdopted(person) {
  return !person || person.adoptedBy === 'person-adopt';
}

/** Whether a workspace's events and items are `person`'s (P2.9): their own; one nobody owns, the adopted person's. */
function autoTakes(owner, person = partsPerson()) {
  return !person || personOwns(person, owner) || (!owner && autoAdopted(person));
}

/**
 * Workspace events (a stage moved, a cost) told to each person whose workspace it is (autoTakes), each a copy in their
 * own log; nobody's, as phase 1 did, when the people cannot be read or there are none.
 */
async function autoRecordEach(events) {
  if (!events.length) {
    return;
  }
  const each = async() => {
    autoFresh();
    await recordAutoEvents(events.filter((e) => autoTakes(workspaceOwnerOf(e.workspace))).map((e) => ({ ...e })));
  };

  (await people.each(each))?.length || await people.run(null, each);
}

/**
 * The automations tick for each person in turn: their poll, schedules, resource triggers and runs (P2.9). One round at
 * a time, so a person's tick never waits on another's.
 */
const autoRound = singleFlight(async() => {
  const tick = async() => {
    autoFresh();
    await automationTick();
  };

  (await people.each(tick))?.length || await people.run(null, tick);
});

/**
 * A run that did not run (design review W4): kept with this state, which the page says as "didn't run" in the idle tone,
 * and said nowhere else (assistantRunMoved). Each reason below is its note, after that word.
 */
const AUTO_SKIPPED = 'skipped';

/**
 * Why a run was not started without its person's Rancher credential (N=17, F29.2), by the status of
 * rancher-credential.sh's unattended form. A run never falls back to the agent pod's ServiceAccount, which is
 * cluster-admin and nobody, so without the person's own credential it does not run at all. Opening the agent drawer
 * mints a new one.
 */
const AUTO_NO_CREDENTIAL = {
  3:    'Your agent has no Rancher credential from you. Open the agent drawer (Ctrl+Shift+`) on any Workbench page, then run it again.',
  4:    'The Rancher credential in your agent is someone else\'s. Open the agent drawer (Ctrl+Shift+`) on any Workbench page, then run it again.',
  6:    'Your Rancher credential in your agent has expired. Open the agent drawer (Ctrl+Shift+`) on any Workbench page, then run it again.',
  7:    'Your agent is still installing its tools. Run it again in a minute.',
  else: 'Your agent couldn\'t be given your Rancher credential. Open the agent drawer (Ctrl+Shift+`) on any Workbench page, then run it again.',
};

/**
 * The run's person's Rancher credential, written into the agent pod's home before an automation runs there, as shell.sh
 * writes it before a pane starts, but strict: '' once it is written and theirs, else the line the run is kept with.
 */
async function autoCredential(pod, userId) {
  if (!userId) {
    return AUTO_NO_CREDENTIAL.else;
  }
  const said = await podExec(pod.metadata.namespace, pod.metadata.name, AGENT_CONTAINER, [
    '/bin/sh', '-c', '/bin/sh /seed/rancher-credential.sh /workspace/.home "$1" 2>/dev/null; echo "credential=$?"', 'credential', userId,
  ], 30_000).catch(() => '');
  const lines = String(said).trim().split('\n').map((line) => line.trim());
  const code = /^credential=(\d+)$/.exec(lines.pop() || '')?.[1];

  // Written only when the script says it checked this person. A 0 without that is a pod's script from before the user
  // id, which ignores it and writes whatever the Secret holds, someone else's included: not run, never theirs.
  if (code === '0') {
    return lines.pop() === `checked ${ userId }` ? '' : AUTO_NO_CREDENTIAL.else;
  }

  return AUTO_NO_CREDENTIAL[code] || AUTO_NO_CREDENTIAL.else;
}

function freshAutoState() {
  return {
    github: {
      items: {}, baselined: false, polledAt: '', login: ''
    },
    stages: null,
    mutes:  [],
    team:   [],
    cron:   {},
    status: { github: {}, workspace: {} },
  };
}

const autoPath = (...parts) => path.join(autoOf().dir, ...parts);

function autoReadJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

/** Write whole or not at all: a reader never sees half a file. */
function autoWriteJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${ file }.${ process.pid }.tmp`;

  fs.writeFileSync(tmp, JSON.stringify(value));
  fs.renameSync(tmp, file);
}

/** What the disk holds, as one string that changes when it does: for a process that is not the writer. */
function autoDiskMark() {
  const stamp = (f) => {
    try {
      const s = fs.statSync(f);

      return `${ s.size }:${ s.mtimeMs }`;
    } catch {
      return '-';
    }
  };

  return `${ stamp(autoPath('events.jsonl')) }|${ stamp(autoPath('state.json')) }`;
}

function autoLoad() {
  let lines = [];

  try {
    lines = fs.readFileSync(autoPath('events.jsonl'), 'utf8').split('\n');
  } catch { /* no log yet */ }
  const events = [];

  for (const line of lines.slice(-(AUTO_EVENTS_KEEP + 1))) {
    if (!line) {
      continue;
    }
    try {
      events.push(JSON.parse(line));
    } catch { /* a line cut by a crash mid-append */ }
  }
  auto.events = events.slice(-AUTO_EVENTS_KEEP);
  auto.ids = new Set(auto.events.map((e) => e.id));
  const held = autoReadJson(autoPath('state.json'), {});
  const blank = freshAutoState();

  auto.state = {
    ...blank,
    ...held,
    github: { ...blank.github, ...(held.github || {}) },
    mutes:  Array.isArray(held.mutes) ? held.mutes.filter((m) => typeof m === 'string') : [],
    team:   Array.isArray(held.team) ? held.team.filter((m) => typeof m === 'string') : [],
    cron:   held.cron && typeof held.cron === 'object' ? held.cron : {},
    status: { ...blank.status, ...(held.status || {}) },
  };
  auto.loadedAt = Date.now();
  auto.diskMark = autoDiskMark();
}

/** A process that is not recording reads the disk again when it has moved, at most every two seconds. */
function autoFresh() {
  if (!auto.state) {
    autoLoad();

    return;
  }
  if (auto.holder || Date.now() - auto.loadedAt < 2_000) {
    return;
  }
  const mark = autoDiskMark();

  if (mark !== auto.diskMark) {
    autoLoad();
  } else {
    auto.loadedAt = Date.now();
  }
}

function autoSaveState() {
  autoWriteJson(autoPath('state.json'), auto.state);
}

/**
 * Whether this process records. Since step 12 the Lease's keeper says (holderLease below), on a clock of
 * its own, and the automations tick only asks: a tick held up by a slow GitHub poll can no longer let the
 * lease lapse under the process that is running it.
 */
function autoLease() {
  return auto.holder;
}

// ── The lease holder, and writes made where it is (step 12) ────────────────────────────────────
//
// One process does what must happen once: records events and runs automations, derives statuses,
// carries setups and removals, renders, restarts a stalled start, folds the conversation listing, rolls the
// seed out, backs Strata up. Which one is a coordination.k8s.io Lease, `dev-system/dev-api-holder`
// (holder-lease.mjs), in place of the `lease.json` that two processes in a roll could each read as
// theirs. A write that lands on the other process is passed to the holder (write-forward.mjs,
// holderWrite), so the single-writer rule holds through the overlap too.

/**
 * The keeper: renewed every 15 s, valid 45 s, `<pod>@<pod IP>` as its holder; a holder whose identity
 * carries no address is found by its pod.
 */
const holderLease = holderLeaseKeeper({
  call: (method, apiPath, body) => k8s(apiPath, {
    method, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(HOLDER_LEASE_CALL_MS),
  }),
  namespace: NAMESPACE,
  pod:       AUTO_HOST,
  ip:        holderLeaseOwnIp(os.networkInterfaces()),
  resolve: async(pod) => String((await k8s(`/api/v1/namespaces/${ NAMESPACE }/pods/${ encodeURIComponent(pod) }`, { signal: AbortSignal.timeout(HOLDER_LEASE_CALL_MS) }))?.status?.podIP || ''),
  onTake:  holderTook,
  onLose:  holderLost,
  log:     (line) => console.log(`[dev-api] lease: ${ line }`),
});

/** This process has the lease: it reads what the last holder left on the disk, then starts the holder's work. */
function holderTook() {
  // Every person's copy is read again from the disk as it is next used (P2.9); nobody's (`.automations`) now.
  autoPeople.clear();
  autoLoad();
  loadWorkspaceStatuses();
  console.log(`[dev-api] automations: recording events as ${ AUTO_HOST }`);
  auto.holder = true;
  // A stage the last holder wrote in the instant it lost the lease, and did not record, is recorded now,
  // before this process's own first stage write diffs from the baseline it loaded: so the stage.changed
  // events stay one chain across the hand-over. The ids are the store's, so one already recorded is not again.
  auto.stagesCaught = readStagesMap()
    .then((text) => (auto.holder ? takeStages(text) : undefined))
    .catch((e) => console.error('[dev-api] automations: the stage store could not be read on taking the lease:', e.message || e));
  // The conversation listing is the holder's too: one now, rather than at the floor's next minute.
  listingTick().catch((e) => console.error('[dev-api] conversation listing failed:', e.message || e));
  // And rendering: whatever moved while another process held the lease is rendered now.
  rendersSoon();
}

/**
 * This process no longer has the lease, and its holder-only work stops now rather than at each loop's
 * next tick: every loop and write that is the holder's reads `auto.holder` first, the held conversation
 * document is forgotten (a holder that gets the lease back reads it again), and the resource watches end.
 */
function holderLost(why) {
  auto.holder = false;
  listingDocHeld = false;
  stopEveryResourceWatch();
  console.log(`[dev-api] automations: no longer recording (${ why })`);
}

/** The keeper's clock: a renewal every 15 s while this process holds the Lease, a look every 5 s while it does not. */
function holderLeaseClock() {
  holderLease.attempt()
    .catch((e) => console.error('[dev-api] lease: the look failed:', e.message || e))
    .finally(() => setTimeout(holderLeaseClock, holderLease.nextMs()));
}

/** dev-api's own pods' addresses, believed for ten seconds: the one source a passed-on write's first address is taken from. */
const holderPeers = new Map();

async function holderPeerAt(ip) {
  const held = holderPeers.get(ip);

  if (held && Date.now() - held.at < 10_000) {
    return held.peer;
  }
  const pods = await k8s(`/api/v1/namespaces/${ NAMESPACE }/pods?labelSelector=app%3Ddev-api&fieldSelector=status.podIP%3D${ encodeURIComponent(ip) }`).catch(() => null);
  const peer = !!pods?.items?.length;

  holderPeers.set(ip, { at: Date.now(), peer });

  return peer;
}

/** Writes passed on, by route and the holder's status, and those refused: on /system/calls as `forwarded`. */
const writeForwards = writeForwardCounter();

/**
 * A write the holder makes (writeForwardWanted), arriving at this process. False when this process holds
 * the lease and serves it. Otherwise it is answered here and true: passed to the holder at the Lease's
 * address with the caller's headers, method, path, query and body, and the holder's answer handed back;
 * or a 503 that says when to send it again, with nothing written. A write passed on once is never passed
 * on again. A holder that cannot be reached, or that has let go meanwhile, sends this process back to the
 * Lease once: it may now hold it itself (the old holder let go for a stop) and then serves the write.
 */
async function holderWrite(req, res, url) {
  let target = await holderLease.target();

  if (target?.self) {
    return false;
  }
  const route = `${ req.method } ${ shapeOf(url.pathname) }`;
  const busy = (why, kind, holder) => {
    const answer = writeForwardBusy(why, { kind, holder });

    res.writeHead(answer.status, { 'content-type': 'application/json', 'access-control-allow-origin': '*', ...answer.headers });
    res.end(JSON.stringify(answer.body));

    return true;
  };

  if (req.headers[WRITE_FORWARD_HOP]) {
    writeForwards.refused(route, 'hop');

    return busy(`This dev-api process does not hold the lease, and ${ req.headers[WRITE_FORWARD_HOP] } passed this write on already.`, 'not-holder', target?.pod || '');
  }
  let body;

  try {
    body = await writeForwardBody(req);
  } catch (e) {
    send(res, e.code === 'TOO_LARGE' ? 413 : 400, { error: e.message || String(e) });

    return true;
  }
  const tried = new Set();
  let looked = false;

  while (!target?.self) {
    if (!target?.ip || tried.has(target.pod)) {
      // Nobody to send it to, or only a process already tried: one fresh look at the Lease, then give up.
      if (looked) {
        break;
      }
      looked = true;
      target = await holderLease.target({ fresh: true });
      continue;
    }
    tried.add(target.pod);
    try {
      const answer = await writeForwardSend({
        request: http.request, ip: target.ip, port: PORT, method: req.method, path: `${ url.pathname }${ url.search }`,
        headers: writeForwardHeaders(req.headers, { pod: AUTO_HOST, from: req.socket?.remoteAddress, length: body.length }), body,
      });

      if (answer.headers[WRITE_FORWARD_BUSY] !== 'not-holder') {
        writeForwards.forwarded(route, answer.status, target.pod);
        res.writeHead(answer.status, writeForwardAnswerHeaders(answer.headers, AUTO_HOST));
        res.end(answer.body);

        return true;
      }
    } catch (e) {
      if (e.reached) {
        writeForwards.forwarded(route, 502, target.pod);
        send(res, 502, { error: `${ target.pod }, which holds the lease, was sent ${ route } and did not answer (${ e.message || e }); the change may or may not have been made, so it is not sent again.` });

        return true;
      }
    }
    // Not reached, or it let go meanwhile: the Lease again, which may now be this process's to take.
    looked = true;
    target = await holderLease.target({ fresh: true });
  }
  if (target?.self) {
    req.devBody = body;

    return false;
  }
  writeForwards.unreachable(route, target?.pod || '');

  return busy(target ? `${ target.pod }, which holds the lease, could not be reached.` : 'No dev-api process holds the lease just now: it is changing hands.', 'unreachable', target?.pod || '');
}

function autoAppend(events) {
  const fresh = events.filter((e) => !auto.ids.has(e.id));

  if (!fresh.length) {
    return [];
  }
  fs.mkdirSync(AUTO_DIR, { recursive: true });
  fs.appendFileSync(autoPath('events.jsonl'), `${ fresh.map((e) => JSON.stringify(e)).join('\n') }\n`);
  for (const e of fresh) {
    auto.events.push(e);
    auto.ids.add(e.id);
  }
  if (auto.events.length > AUTO_EVENTS_KEEP) {
    for (const gone of auto.events.splice(0, auto.events.length - AUTO_EVENTS_KEEP)) {
      auto.ids.delete(gone.id);
    }
  }
  // The file is appended to and cut back to what is in memory now and then, rather than
  // rewritten on every event.
  auto.appended += fresh.length;
  if (auto.appended > AUTO_EVENTS_KEEP / 2) {
    const tmp = autoPath(`events.jsonl.${ process.pid }.tmp`);

    fs.writeFileSync(tmp, `${ auto.events.map((e) => JSON.stringify(e)).join('\n') }\n`);
    fs.renameSync(tmp, autoPath('events.jsonl'));
    auto.appended = 0;
  }
  auto.diskMark = autoDiskMark();

  return fresh;
}

const autoMuted = (event) => !!event.workspace && auto.state.mutes.includes(event.workspace);

/**
 * The definitions, as agent-defs.ts writes them: the informer's copy of their ConfigMaps, parsed again
 * only when it has moved (its version); a LIST, ten seconds old at most, while it cannot vouch for it.
 */
async function automationDefs(force = false) {
  const held = kube.list('agentDefs');
  const version = kube.version('agentDefs');

  if (held && auto.defs.version === version && auto.defs.at) {
    return auto.defs.list;
  }
  if (!held && !force && Date.now() - auto.defs.at < 10_000) {
    return auto.defs.list;
  }
  const list = held ? { items: held } : await k8s('/api/v1/configmaps?labelSelector=dev.rancher.io%2Fkind%3Dagent');
  // The acting person's (P2.9): their namespace once automation-defs moved them, else dev-system's.
  const scope = people.scope(partsPerson());
  const at = scope?.moved('automations') ? scope.namespace : NAMESPACE;
  const defs = (list.items || []).filter((cm) => cm.metadata?.namespace === at).map((cm) => {
    try {
      const def = JSON.parse(cm.data?.['agent.json'] || '');

      return def?.name && AUTOMATION_RE.test(def.name) ? withoutReviewAction(def) : null;
    } catch {
      return null;
    }
  }).filter(Boolean);

  auto.defs = { at: Date.now(), list: defs, version: held ? version : -1 };

  return defs;
}

/**
 * One event's constraints, run in a context of their own with a time limit.
 *
 * A `vm` context is not a sandbox and is not used as one: the definitions are ConfigMaps in
 * dev-system, which only somebody who could already replace this service's own code can write,
 * and they hold the prompts and scripts that run with far more than this. What the context is for
 * is mistakes - a loop that never ends, or a constraint that assigns to something - which must not
 * stop the recording. Nothing that arrives over HTTP is ever run here; the editor tries
 * constraints in the browser.
 */
function conditionChecker(event) {
  const context = vm.createContext(conditionScope(event, auto.state.github.login));

  return (line) => vm.runInContext(`(${ line }\n)`, context, { timeout: 50 });
}

// ── Runs ─────────────────────────────────────────────────────────────────────────────────

function autoRuns(name) {
  const runs = autoReadJson(autoPath('runs', `${ name }.json`), []);

  return Array.isArray(runs) ? runs : [];
}

function autoSaveRuns(name, runs) {
  const keep = runs.slice(-AUTO_RUNS_KEEP);

  for (const old of runs.slice(0, Math.max(0, runs.length - AUTO_RUNS_KEEP))) {
    if (RUN_ID_RE.test(old.id || '')) {
      fs.rmSync(autoPath('runs', old.id), { recursive: true, force: true });
    }
  }
  autoWriteJson(autoPath('runs', `${ name }.json`), keep);
}

function autoRunNames() {
  try {
    return fs.readdirSync(autoPath('runs')).map((f) => /^([a-z0-9-]+)\.json$/.exec(f)?.[1]).filter(Boolean);
  } catch {
    return [];
  }
}

function findAutoRun(id) {
  for (const name of autoRunNames()) {
    const run = autoRuns(name).find((r) => r.id === id);

    if (run) {
      return run;
    }
  }

  return null;
}

function updateAutoRun(name, id, changes) {
  const runs = autoRuns(name);
  const at = runs.findIndex((r) => r.id === id);

  if (at < 0) {
    return null;
  }
  runs[at] = { ...runs[at], ...changes };
  autoSaveRuns(name, runs);
  assistantRunMoved(runs[at]);

  return runs[at];
}

function eventBrief(event) {
  return event ? {
    id: event.id, source: event.source, name: event.name, subject: event.subject, title: event.title, url: event.url, workspace: event.workspace || '',
  } : null;
}

function newAutoRun(def, trigger, event = null, context = null, note = '') {
  const run = {
    id:           `r${ Date.now().toString(36) }${ crypto.randomBytes(3).toString('hex') }`,
    automation:   def.name,
    // Whose it is (I1), as an Assistant message is stamped: the acting person's, whose folder it is kept in.
    owner:        partsOwner(),
    kind:         actionOf(def),
    trigger,
    event:        eventBrief(event),
    context:      context || null,
    state:        'starting',
    startedAt:    new Date().toISOString(),
    endedAt:      '',
    exitCode:     null,
    conversation: '',
    result:       '',
    note,
    ...(actionOf(def) === 'script' ? { timeoutSec: Math.max(5, Math.min(SCRIPT_TIMEOUT_MAX_S, Number(def.timeoutSec) || SCRIPT_TIMEOUT_S)) } : {}),
  };

  autoSaveRuns(def.name, [...autoRuns(def.name), run]);

  return run;
}

function chownTree(dir, uid, gid) {
  try {
    fs.chownSync(dir, uid, gid);
    for (const f of fs.readdirSync(dir)) {
      fs.chownSync(path.join(dir, f), uid, gid);
    }
  } catch { /* not root: the files are already this user's */ }
}

/** The values a run is told about what started it, as the placeholders a prompt can use. */
function runVars(def, run, event, context, there) {
  return {
    ...(context || {}),
    automation: def.name,
    run:        { id: run.id, dir: there, trigger: run.trigger },
    event:      { ...(event || {}), file: `${ there }/event.json`, json: JSON.stringify(event || {}, null, 2) },
    payload:    event?.payload || context || {},
  };
}

/**
 * Start a run: its directory on the shared disk, then the agent pod.
 *
 * A script is written beside a wrapper (scriptWrapper) and started detached as the pane user, so
 * it does not die with the exec, and records its own exit; settleAutoRuns picks that up. An
 * agent is a drawer conversation made the way the drawer makes one - agents-api's `new` with a
 * title, the prompt queued, the pane started detached - so it shows up in the drawer like any other.
 * Neither starts until the agent pod holds its person's Rancher credential (autoCredential).
 */
/**
 * Where `person`'s automations folder is in the pod their runs go to (P3.4): the adopted pod's shared folder, or its
 * place in their own pod's home, which is where dev-api keeps it for them (autoPath) under the users mount.
 */
function autoDirInPod(person) {
  const home = agentRootOf(listingPodOf(person));
  const dir = autoPath();

  return listingPodOf(person) && dir.startsWith(`${ home }/`) ? `${ AGENT_PREFIX }${ dir.slice(home.length + 1) }` : AUTO_DIR_IN_AGENT;
}

/** How long a run waits for its person's own pod to start (P3.4): the start's own timeout, after which it fails. */
const AUTO_POD_WAIT_MS = 5 * 60_000;

/**
 * The running pod a run of `person`'s goes to (P3.4, plan 2.5): their own, started first when it is stopped and waited
 * for, else the adopted pod. Null when it did not come up.
 */
async function autoPodFor(person) {
  if (!agentPodNamespaceOf(person)) {
    return agentPod();
  }
  let pod = await agentPodOf(person);

  if (!pod) {
    await personPodApply(person, { start: true });
  }
  for (const until = Date.now() + AUTO_POD_WAIT_MS; !pod && Date.now() < until;) {
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    pod = await agentPodOf(person);
  }

  return pod;
}

async function startAutoRun(def, run, event = null, context = null) {
  const dir = autoPath('runs', run.id);
  const there = `${ autoDirInPod(partsPerson()) }/runs/${ run.id }`;

  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'event.json'), JSON.stringify(event || {
      source: 'manual', name: run.trigger, at: run.startedAt, payload: context || {},
    }, null, 2));
    const pod = await autoPodFor(partsPerson());

    if (!pod) {
      throw new Error('The agent pod is not running, so there is nowhere to run this.');
    }
    const ns = pod.metadata.namespace;
    const name = pod.metadata.name;
    // As the person, or not at all: a script's kubectl and ~/.rancher/env, and an agent's pane, are theirs (F29.2).
    const person = partsPerson();
    const missing = await autoCredential(pod, String(person?.userId || '') || await wsPersonId(String(person?.owner || '')));

    if (missing) {
      updateAutoRun(def.name, run.id, { state: AUTO_SKIPPED, note: missing, endedAt: new Date().toISOString() });

      return;
    }

    if (actionOf(def) === 'script') {
      fs.writeFileSync(path.join(dir, 'script'), String(def.script || '').replace(/\r\n/g, '\n'));
      fs.writeFileSync(path.join(dir, 'env'), envFile({
        AUTOMATION:      def.name,
        RUN_ID:          run.id,
        RUN_DIR:         there,
        TRIGGER:         run.trigger,
        EVENT_FILE:      `${ there }/event.json`,
        EVENT_ID:        event?.id || '',
        EVENT_SOURCE:    event?.source || '',
        EVENT_NAME:      event?.name || '',
        EVENT_SUBJECT:   event?.subject || '',
        EVENT_TITLE:     event?.title || '',
        EVENT_URL:       event?.url || '',
        EVENT_ACTOR:     event?.actor || '',
        EVENT_WORKSPACE: event?.workspace || '',
        // The person's team (PUT /automations/team), space-separated logins.
        TEAM:            (auto.state.team || []).join(' '),
        DEV_API:         `http://dev-api.${ NAMESPACE }.svc:${ PORT }`,
      }));
      fs.writeFileSync(path.join(dir, 'run.sh'), scriptWrapper(there, def.timeoutSec));
      chownTree(dir, 1000, 1000);
      // The kubeconfig autoCredential wrote, named, and the in-cluster address taken away, so a kubectl that cannot
      // read it fails rather than falling back to the pod's ServiceAccount.
      const out = await podExec(ns, name, AGENT_CONTAINER, [
        '/bin/sh', '-c', 'setsid nohup env -u KUBERNETES_SERVICE_HOST -u KUBERNETES_SERVICE_PORT KUBECONFIG=/workspace/.home/.kube/config setpriv --reuid=1000 --regid=1000 --init-groups /bin/sh "$1/run.sh" </dev/null >/dev/null 2>&1 & echo STARTED', 'start', there,
      ], 30_000);

      if (!out.includes('STARTED')) {
        throw new Error('The agent pod did not say it started the script.');
      }
      updateAutoRun(def.name, run.id, { state: 'running', note: '' });

      return;
    }

    const prompt = fillTemplate(def.prompt, runVars(def, run, event, context, there));

    fs.writeFileSync(path.join(dir, 'prompt'), prompt);
    chownTree(dir, 1000, 1000);
    // Made, named, given its prompt, marked as the API's and its pane started, all by agents-api;
    // the start waits out a rollout's window, since nobody is watching this run to press it again.
    const { id } = await newConversation({ location: `auto-${ def.name }`, title: `${ def.name } · ${ event ? event.subject : run.trigger }` });

    updateAutoRun(def.name, run.id, { conversation: id, note: 'starting the conversation' });
    await queueFirstMessage(id, prompt);
    await markOrigin(id, 'api');
    await conversationPaneStart(id, '', { patient: true });
    updateAutoRun(def.name, run.id, { state: 'running', note: '' });
  } catch (e) {
    updateAutoRun(def.name, run.id, { state: 'failed', note: String(e?.message || e).slice(0, 300), endedAt: new Date().toISOString() });
  }
}

/** The last line a script printed, as the one-line result its row shows. */
function lastLine(file) {
  try {
    const fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const buf = Buffer.alloc(Math.min(size, 4096));

    fs.readSync(fd, buf, 0, buf.length, Math.max(0, size - buf.length));
    fs.closeSync(fd);

    return buf.toString('utf8').split('\n').map((l) => l.trim()).filter(Boolean).pop()?.slice(0, 300) || '';
  } catch {
    return '';
  }
}

/** Finished runs: a script's exit status on the disk, an agent's conversation settled. */
async function settleAutoRuns() {
  let doc = null;

  for (const name of autoRunNames()) {
    for (const run of autoRuns(name).filter((r) => LIVE_RUN_STATES.has(r.state))) {
      const age = Date.now() - (Date.parse(run.startedAt) || Date.now());
      const dir = autoPath('runs', run.id);

      if (run.kind === 'script') {
        let code = NaN;
        let ended = '';

        try {
          code = parseInt(fs.readFileSync(path.join(dir, 'exit'), 'utf8').trim(), 10);
          ended = fs.statSync(path.join(dir, 'exit')).mtime.toISOString();
        } catch { /* still running */ }
        if (Number.isFinite(code)) {
          updateAutoRun(name, run.id, {
            state: code === 0 ? 'done' : 'failed', exitCode: code, endedAt: ended || new Date().toISOString(), note: exitNote(code), result: lastLine(path.join(dir, 'output.log')),
          });
        } else if (run.state === 'starting' && age > 3 * 60_000) {
          updateAutoRun(name, run.id, { state: 'failed', note: 'never started', endedAt: new Date().toISOString() });
        } else if (age > (Math.min(SCRIPT_TIMEOUT_MAX_S, Number(run.timeoutSec) || SCRIPT_TIMEOUT_MAX_S) + 300) * 1000) {
          updateAutoRun(name, run.id, { state: 'failed', note: 'no exit status: the run was lost', endedAt: new Date().toISOString() });
        }
        continue;
      }

      if (!run.conversation) {
        if (age > 5 * 60_000) {
          updateAutoRun(name, run.id, { state: 'failed', note: run.note || 'never started', endedAt: new Date().toISOString() });
        }
        continue;
      }
      doc = doc || await conversationDoc().catch(() => null);
      // Under its key: an agent run's conversation is in its person's own pod since P3.4 (agentsListingKey).
      const item = doc?.items?.[agentsListingKey(run.conversation, listingPodOf(partsPerson()))];

      if (!item) {
        if (age > 10 * 60_000) {
          updateAutoRun(name, run.id, { state: 'failed', note: 'the conversation never appeared', endedAt: new Date().toISOString() });
        }
        continue;
      }
      const said = () => detailOf({ transcript: String(item.transcript || '') }).said;

      if (item.state === 'gone') {
        updateAutoRun(name, run.id, { state: 'done', note: 'the conversation was ended', endedAt: new Date().toISOString() });
      } else if (item.state === 'input') {
        if (run.state !== 'waiting') {
          updateAutoRun(name, run.id, { state: 'waiting', note: 'asking a question', result: said() });
        }
      } else if (['idle', 'finished'].includes(item.state) && (item.stops > 0 || age > 5 * 60_000)) {
        updateAutoRun(name, run.id, { state: 'done', note: '', result: said(), endedAt: new Date().toISOString() });
      } else if (item.state === 'working' && run.state === 'waiting') {
        updateAutoRun(name, run.id, { state: 'running', note: '' });
      }
    }
  }
}

// ── Recording ───────────────────────────────────────────────────────────────────────────

/**
 * Record events, and put each to every automation as it is: what each said is kept on the event,
 * and the runs it calls for are recorded before the event is, so the event can name them.
 */
async function recordAutoEvents(events) {
  if (!events.length) {
    return;
  }
  const dirs = workspaceDirs() || [];

  for (const e of events) {
    if (e.source === 'github' && !e.workspace) {
      e.workspace = workspaceForItem(e.payload?.kind, e.payload?.repo, e.payload?.number, dirs, auto.state.stages || {});
    }
  }
  const fresh = events.filter((e) => !auto.ids.has(e.id));

  if (!fresh.length) {
    return;
  }
  const defs = await automationDefs().catch(() => []);
  const starts = [];
  const burst = new Map();

  for (const event of fresh) {
    const check = conditionChecker(event);

    event.matches = [];
    for (const def of defs) {
      const verdict = evaluateEvent(def, event, { muted: autoMuted(event), check });

      if (!verdict) {
        continue;
      }
      if (verdict.outcome === 'run') {
        const n = burst.get(def.name) || 0;

        if (n >= AUTOMATION_BURST) {
          verdict.outcome = 'throttled';
          verdict.reason = `${ AUTOMATION_BURST } runs had already started from this batch of events.`;
        } else {
          burst.set(def.name, n + 1);
          const run = newAutoRun(def, 'event', event);

          verdict.runId = run.id;
          starts.push([def, run, event]);
        }
      }
      event.matches.push(verdict);
    }
  }
  autoAppend(fresh);
  assistantFromEvents(fresh);
  for (const [def, run, event] of starts) {
    startAutoRun(def, run, event).catch(() => {});
  }
}

/**
 * The four sets' light reads: every item each holds, a hundred a page. Which sets an item is in is
 * kept beside it, because that is how a review request or a review is known before the item's
 * whole is read.
 */
async function lightGithubRead(me) {
  const queries = watchQueries(me);
  // The four searches in one query, or - when together they pass GitHub's ten seconds and it answers a 5xx - each
  // alone, all at once: the same first pages, in four answers. 2026-12-02: each took 4 to 7 s alone and the four
  // together 10.7 s, a 502 every poll, so My Work stood still. A search that fails alone too keeps its set.
  let first;

  try {
    first = (await graphqlPartial(GITHUB_LIGHT_QUERY, queries)).data || {};
  } catch (e) {
    if (!/^GitHub (5\d\d|undefined)\b/.test(String(e?.message || ''))) {
      throw e;
    }
    const sets = Object.keys(queries);
    const one = `query($q: String!) { page: search(query: $q, type: ISSUE, first: 100) { issueCount pageInfo { hasNextPage endCursor } nodes { ${ GITHUB_LIGHT_FIELDS } } } }`;
    const each = await Promise.all(sets.map((set) => graphqlPartial(one, { q: queries[set] }).then((answer) => answer?.data?.page || null, () => null)));

    first = Object.fromEntries(sets.map((set, i) => [set, each[i]]));
  }
  const nodes = new Map();
  const hints = {};
  const counts = {};
  // Each set's items in the order its search gave them: My Work's sections since step B4b, which
  // are these four searches and draw in their order.
  const order = {};
  // The searches GitHub did not answer (a field null, a page cut off): their sets stand as they were (myWorkMembers).
  const failed = [];

  for (const set of Object.keys(queries)) {
    let page = first[set];
    let pages = 1;

    if (!page) {
      failed.push(set);
    }

    counts[set] = page?.issueCount ?? 0;
    order[set] = [];
    for (;;) {
      for (const node of page?.nodes || []) {
        if (!node?.id) {
          continue;
        }
        nodes.set(node.id, node);
        if (!hints[node.id]?.[set]) {
          order[set].push(node.id);
        }
        hints[node.id] = { ...(hints[node.id] || {}), [set]: true };
      }
      // Five pages is five hundred items in one set, which is past anything one person is part of
      // and short of the search API's own thousand.
      if (!page?.pageInfo?.hasNextPage || pages >= 5) {
        break;
      }
      page = (await graphqlPartial(GITHUB_LIGHT_PAGE_QUERY, { q: queries[set], after: page.pageInfo.endCursor })).data?.page;
      pages++;
      if (!page) {
        failed.push(set);
      }
    }
  }

  // The workspaces' own pull requests and issues, whatever the person's part in them: a review
  // workspace for a PR nobody asked them about is still one whose stage has to move.
  const seen = new Set([...nodes.values()].map((n) => `${ n.repository?.nameWithOwner }#${ n.number }`));
  const extra = workspaceItems().filter((x) => !seen.has(`${ x.repo }#${ x.number }`));

  if (extra.length) {
    const query = `query { ${ extra.map((x, i) => {
      const [owner, name] = x.repo.split('/');

      return `w${ i }: repository(owner: ${ JSON.stringify(owner) }, name: ${ JSON.stringify(name) }) { issueOrPullRequest(number: ${ Number(x.number) }) { ${ GITHUB_LIGHT_FIELDS } } }`;
    }).join('\n') } }`;
    const data = (await graphqlPartial(query, {}).catch(() => null))?.data || {};

    for (const key of Object.keys(data)) {
      const node = data[key]?.issueOrPullRequest;

      if (node?.id) {
        nodes.set(node.id, node);
        hints[node.id] = { ...(hints[node.id] || {}), workspace: true };
      }
    }
  }
  counts.workspaces = extra.length;

  return {
    nodes: [...nodes.values()], hints, counts, order, failed,
  };
}

/**
 * The issues and pull requests the person is part of, read and diffed. Every three minutes, or now
 * when asked. The light read says which items moved; only those are read whole, in batches, and
 * every FULL_EVERY polls all of them are, for comment edits and the like that move no clock.
 */
async function pollGithubEvents(force = false) {
  // A poll that has been going for ten minutes is one whose request never came back; the timeouts
  // below should make that impossible, and this makes sure it cannot stop polling for good.
  if (auto.polling && Date.now() - auto.pollFrom > 10 * 60_000) {
    auto.polling = false;
  }
  if (auto.polling || (!force && Date.now() < auto.pollNext)) {
    return;
  }
  auto.polling = true;
  auto.pollFrom = Date.now();
  const status = auto.state.status.github = { ...(auto.state.status.github || {}), polling: true };
  let waitOut = false;

  try {
    const me = await githubViewer();

    if (!me) {
      throw new Error('No GitHub token, or GitHub would not say whose it is.');
    }
    let held = auto.state.github;

    if (held.login && held.login.toLowerCase() !== me.toLowerCase()) {
      // Another person's token: their work is a new baseline, not a burst of changes.
      held = freshAutoState().github;
    }
    const now = new Date().toISOString();
    const light = await lightGithubRead(me);
    const full = auto.polls % FULL_EVERY === 0;
    // Also every item held without what My Work's queue draws of it (step B4b): read whole once.
    const ids = itemsToRead(held.items, light.nodes, { full, reread: myWorkShowStale });
    // What actually moved, as opposed to what a full poll, or one filling in the queue's fields, reads
    // anyway: those workspaces' pull requests are read again for their stage. Neither is a reason to.
    const moved = new Set(itemsToRead(held.items, light.nodes));
    const nodes = [];
    const gone = [];
    let unread = 0;

    auto.polls++;
    for (let i = 0; i < ids.length; i += DETAIL_BATCH) {
      const batch = ids.slice(i, i + DETAIL_BATCH);
      // A batch GitHub could not answer is read again smaller (myWorkNodesRead), rather than taken for one with nothing in it.
      const answer = await myWorkNodesRead((part) => graphqlPartial(GITHUB_NODES_QUERY, { ids: part }), batch);
      const found = answer.nodes;
      // Gone only when GitHub says so. An item that errored for any other reason - a timeout on
      // one node, a field it would not resolve - is left as it was and read again next time.
      const notFound = answer.notFound;

      unread += answer.unread;

      batch.forEach((id, at) => {
        if (found[at]?.id) {
          nodes.push(found[at]);
        } else if (notFound.has(at)) {
          gone.push(id);
        }
      });
    }
    const marks = [];

    for (const node of nodes) {
      if (moved.has(node.id)) {
        // Read again by the store, which holds it if anybody wants it (external-services-api).
        marks.push({ repo: node.repository?.nameWithOwner || '', number: node.number });
        for (const name of workspacesAbout(node.repository?.nameWithOwner, node.__typename === 'PullRequest' ? 'pr' : 'issue', node.number, node.headRefName || '')) {
          workspaceMoved(name);
        }
      }
    }
    if (marks.length) {
      await githubCall('/github/mark', { method: 'POST', body: { items: marks, why: 'events-poll' } }).catch(() => {});
    }
    const hints = Object.fromEntries(Object.entries(light.hints).map(([id, h]) => [id, { requested: !!h.requested, reviewed: !!h.reviewed, workspace: !!h.workspace }]));
    const round = githubRound(held, nodes, {
      me, now, gone, hints
    });

    // What My Work's queue draws of each item read whole, kept beside what its diff keeps; an item
    // not read this poll keeps what it had (githubRound carries it as it was).
    for (const node of nodes) {
      if (round.items[node.id]) {
        round.items[node.id] = { ...round.items[node.id], show: myWorkShow(node, me) };
      }
    }
    // A "Related Issue"'s milestone, for the pull requests read now: GitHub does not link one, so it is read by its url.
    await myWorkRelatedMilestones(round.items, nodes.map((n) => n.id), (query) => graphqlPartial(query, {}));
    // And the board status of each one's issue, on its own: board fields need a scope the rest does not.
    await myWorkIssueBoards(round.items, nodes.map((n) => n.id), (query) => graphqlPartial(query, {}));
    auto.state.github = {
      items: round.items, baselined: round.baselined, sets: round.sets, polledAt: now, login: me, members: myWorkMembers(held.members, light),
    };
    if (light.failed.length) {
      console.log(`[dev-api] GitHub did not answer the ${ light.failed.join(', ') } search; My Work keeps what it last found.`);
    }
    await recordAutoEvents(round.events);
    auto.state.status.github = {
      ok: true, error: '', at: now, items: Object.keys(round.items).length, counts: light.counts, read: ids.length, unread, full, found: round.events.length, login: me, rate: auto.rate, kept: light.failed,
    };
  } catch (e) {
    if (e?.unavailable && extServices.waiting()) {
      // external-services-api not answering yet - a rollout's window, in which the page that rolled
      // dev-api is starting it - is waited out: the last round stands, nothing is recorded as
      // failing, and the poll looks again in seconds rather than minutes. Past the window it is a
      // failure like any other (step A5a's lesson: an owner's automations must not fail in a rollout).
      waitOut = true;
      auto.state.status.github = { ...status, polling: false, waiting: String(e.message).slice(0, 300) };
    } else {
      // `waiting: ''`: a failure is the latest word, over any wait before it (myWorkPollState).
      auto.state.status.github = {
        ...status, polling: false, ok: false, error: String(e?.message || e).slice(0, 300), waiting: '', at: new Date().toISOString(),
      };
    }
  } finally {
    auto.polling = false;
    // Short of requests: wait for the window to reset rather than spend the last of them here,
    // where the dashboard's own reads would find the token empty.
    const resetAt = auto.rate?.remaining < 200 ? Date.parse(auto.rate.resetAt) || 0 : 0;

    auto.pollNext = waitOut ? Date.now() + GITHUB_WAIT_RETRY_MS : Math.max(Date.now() + GITHUB_POLL_MS, resetAt);
    auto.state.status.github.next = new Date(auto.pollNext).toISOString();
    delete auto.state.status.github.polling;
    autoSaveState();
    // My Work's queue is this poll's answer: its pages are told now. The hub sends only what moved.
    myWorkQueuePublish();
  }
}

// ── My Work's queues ────────────────────────────────────────────────────────────────────────
//
// Step B4b of the data-model refactor (proposed-model.md, step 16): My Work reads the
// person's GitHub queue from here rather than asking GitHub itself with the person's token, and
// My Work's Jira queue is assembled here once a minute for every page rather than by each page.
//
// The GitHub queue is the events poll's answer (pollGithubEvents above): its four searches decide who
// is in which section, and its whole read of each item carries what a row draws. So the queue and
// the automations agree on what "asked to review" means, and a page is pushed the queue when the poll
// moves it rather than reading it on a timer. What the poll does not ask - the unassigned pool and the
// board statuses - is read as the page read it, held five minutes (my-work-queue.mjs, myWorkReads),
// with the pickers and the few live reads a page still needs. One person per cluster, as the code has
// always described itself (refactor-plan.md, the owner's open questions): one watch set, one queue.

/**
 * The side reads and the pickers, through external-services-api, each person's own with their token (P2.9): the pool,
 * the boards and every held answer; a side read that moves a queue pushes it.
 */
const myWorkSides = myWorkReadsBy((person) => myWorkReads({
  graphql: (query, variables) => people.run(person, () => graphqlPartial(query, variables)),
  rest:    (apiPath) => people.run(person, () => ghRest('GET', apiPath)),
  changed: () => myWorkQueuePublish(),
}));

/** Tell every page watching My Work's GitHub queue to read it again; the hub sends only what moved. */
function myWorkQueuePublish() {
  hubPublish((pathname) => pathname === '/my-work/queue');
}

/**
 * GET /github/project-view?url=: a GitHub project view's name and filter, as the person reads it, for the Workbench's
 * saved views (workbench-views.mjs, 2026-12-01). A project's own link is its title and no filter.
 */
async function githubProjectView(link) {
  const m = /github\.com\/(orgs|users)\/([\w.-]+)\/projects\/(\d+)(?:\/views\/(\d+))?/i.exec(link);

  if (!m) {
    throw Object.assign(new Error('A GitHub project view\'s link: https://github.com/orgs/<org>/projects/<n>/views/<n>'), { status: 400 });
  }
  const who = m[1].toLowerCase() === 'orgs' ? 'organization' : 'user';
  const data = await graphql(`query($login: String!, $number: Int!, $view: Int!, $one: Boolean!) { ${ who }(login: $login) { projectV2(number: $number) { title url view(number: $view) @include(if: $one) { name filter } } } }`, {
    login: m[2], number: Number(m[3]), view: Number(m[4]) || 1, one: !!m[4],
  });
  const project = data?.[who]?.projectV2;

  if (!project) {
    throw Object.assign(new Error(`No project ${ m[3] } you can read at ${ m[2] }.`), { status: 404 });
  }

  return { name: String(project.view?.name || project.title || ''), filter: String(project.view?.filter || ''), project: { title: String(project.title || ''), url: String(project.url || '') } };
}

/**
 * GET /my-work/queue: the caller's poll's snapshot as My Work's sections (myWorkQueue), from any process (P2.9). Someone
 * whose poll found no GitHub token gets the usual answer, empty, with the reason the page offers Connect GitHub for.
 */
async function myWorkQueueAnswer() {
  autoFresh();
  if (/no github token/i.test(String(auto.state?.status?.github?.error || ''))) {
    return myWorkQueueTokenless();
  }
  const { pool, boards } = await myWorkSides(partsPerson()).sides();

  return myWorkQueue({ github: auto.state?.github, status: auto.state?.status?.github, pool, boards });
}

/**
 * POST /my-work/queue/refresh: a page's Refresh. The poll reads GitHub now (the lease holder's; any
 * other process asks it, as POST /automations/events/poll does) and the side reads are read again.
 */
async function myWorkQueueRefresh() {
  autoFresh();
  if (auto.holder) {
    await pollGithubEvents(true);
  } else {
    auto.pollNext = 0;
  }
  await myWorkSides(partsPerson()).sides({ force: true });
  myWorkQueuePublish();

  return myWorkQueueAnswer();
}

/**
 * A page changed something on GitHub (POST /github/write): the poll looks again within seconds rather
 * than in up to three minutes, so a merged pull request leaves My Work as soon as GitHub says so. A
 * board status the write set is shown at once.
 */
function myWorkWritten(body, answer) {
  // Not while the poll is waiting out a short rate limit: that wait is the dashboard's own reads' margin.
  if (!(auto.rate?.remaining < 200)) {
    auto.pollNext = Math.min(auto.pollNext, Date.now() + MY_WORK_WRITE_POLL_MS);
  }
  if (body?.action === 'set-issue-status' && answer?.answer) {
    myWorkSides(partsPerson()).boardMoved(String(body.item?.repo || ''), Number(body.item?.number), answer.answer);
  }
}

/** How soon after a page's write the poll looks: long enough for GitHub's search to have it. */
const MY_WORK_WRITE_POLL_MS = 5_000;

/** The Jira queue, held a minute per person (P2.10): one read of myself and the five filters, with their token. */
const JIRA_QUEUE_HOLD_MS = 60_000;
const jiraQueueHeld = new Map();

/**
 * GET /my-work/jira/queue: `myself` and one search per filter (jira-queue.mjs), through
 * external-services-api as the caller, held JIRA_QUEUE_HOLD_MS for each person's pages; `?fresh=1` reads it again
 * now. A read that fails is thrown, not held, so the page keeps the queue it drew and says why.
 */
async function myWorkJiraQueue(fresh = false) {
  const owner = await githubOwner();

  if (!jiraQueueHeld.has(owner)) {
    jiraQueueHeld.set(owner, { at: 0, answer: null, flight: null });
  }
  const held = jiraQueueHeld.get(owner);

  if (!fresh && held.answer && Date.now() - held.at < JIRA_QUEUE_HOLD_MS) {
    return held.answer;
  }
  held.flight ||= jiraQueueRead({
    jira: (pathAndQuery) => jiraFetch(pathAndQuery), base: jiraBase(), daysSince: businessDaysSince, queue: devSettings().jiraQueue,
  })
    .then((answer) => {
      Object.assign(held, { at: Date.now(), answer });

      return answer;
    })
    .finally(() => {
      held.flight = null;
    });

  return held.flight;
}

/** `?repo=owner/name`, or the 400 that says what is wanted. */
function myWorkRepoParam(url, fallback = '') {
  const repo = url.searchParams.get('repo') || fallback;

  if (!REPO_NAME.test(repo)) {
    throw failure(400, '?repo=owner/name is wanted.');
  }

  return repo;
}

/** GET /github/read?path=: one of the few GitHub reads a page makes live (myWorkReadPath), as the caller. */
async function githubReadFor(url) {
  const apiPath = myWorkReadPath(url.searchParams.get('path'));

  if (!apiPath) {
    throw failure(403, 'dev-api reads only a pull request, its files, and a commit\'s check runs and status for a page: ?path=/repos/owner/name/pulls/1.');
  }

  return ghRest('GET', apiPath);
}

/** GET /github/issues?repo=&numbers=: named issues of one repository, as the tracker draws them. */
async function githubIssuesFor(url) {
  const repo = myWorkRepoParam(url);
  const numbers = [...new Set(String(url.searchParams.get('numbers') || '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 100);

  const issues = numbers.length ? await myWorkSides(partsPerson()).tracked(repo, numbers) : [];

  // The followed issues the caller's own token cannot read (P2.9, design 2.8): said as a count, never named.
  return { repo, issues, unreadable: numbers.length - issues.length };
}

/** What is kept of the stage store: the fields an event names, not everything a record holds. */
function slimStages(stages) {
  const out = {};

  for (const [ws, rec] of Object.entries(stages || {})) {
    if (rec && typeof rec === 'object' && rec.stage) {
      out[ws] = {
        stage: rec.stage, stageLabel: rec.stageLabel || '', manual: !!rec.manual, pr: Number(rec.pr) || 0, repo: rec.repo || '', round: Number(rec.round) || 0, at: rec.at || '',
      };
    }
  }

  return out;
}

async function takeStages(text) {
  let read;

  try {
    read = JSON.parse(text || '{}') || {};
  } catch {
    return;
  }
  // A read queued before a write this process made and recorded (stageWritten) is not news: per
  // workspace, the newer record stands, so it is neither diffed backwards nor put back in the copy.
  const after = stageWriteNewer(wsStatus.stored, read);

  wsStatus.stored = after;
  await autoStagesMoved(after);
}

/**
 * The stage store moved: diffed against phase 1's baseline, nobody's (`.automations`), whichever person's tick or
 * request it came in, and each person told of their own workspaces' moves (P2.9, autoRecordEach).
 */
function autoStagesMoved(stages) {
  return people.run(null, async() => {
    autoFresh();
    const events = stageEvents(auto.state.stages, stages, new Date().toISOString());

    auto.state.stages = slimStages(stages);
    auto.stagesAt = Date.now();
    await autoRecordEach(events);
    autoSaveState();
  });
}

async function readStagesMap() {
  try {
    return (await k8s(`/api/v1/namespaces/${ NAMESPACE }/configmaps/${ STAGES_MAP }`)).data?.['stages.json'] ?? '{}';
  } catch (e) {
    if (e.status === 404) {
      return '{}';
    }
    throw e;
  }
}

/** How often the Lease holder looks for a workspace whose cost moved. */
const WORKSPACE_COST_TICK_MS = 20_000;

/**
 * `workspace.cost-update` (workspace-cost-events.mjs): what each workspace's conversations have cost,
 * recorded as an event when it moved, by the Lease holder. Read from the conversation document it keeps
 * once this process has folded a listing into it, and with the statuses derived, so no event says a
 * cost or a link older than what is known. What was last said is the automations' state, so a restart
 * says nothing again; a pass says at most what one batch may start runs for.
 */
async function workspaceCostTick() {
  if (!auto.holder || !auto.state || !listingDocHeld || !memo.doc?.items || !wsStatus.loadedAt) {
    return;
  }
  const { list, failed } = await workspacesForStatus();

  if (failed || !list.length) {
    return;
  }
  const costs = workspaceCostsByCli(Object.values(memo.doc.items));
  const rows = list.map((ws) => workspaceCostOf(ws, wsStatus.statuses[ws.name], costs.get(ws.name) || 0));
  const before = JSON.stringify(auto.state.costs || {});
  const { events, held } = workspaceCostEvents(auto.state.costs || {}, rows, new Date().toISOString(), { limit: AUTOMATION_BURST });

  auto.state.costs = held;
  await autoRecordEach(events);
  if (JSON.stringify(held) !== before) {
    autoSaveState();
  }
}

/** Schedules, in the zone each was written in (the editor saves it with the definition). */
async function cronAutoTick(defs) {
  const now = new Date();
  const slot = now.toISOString().slice(0, 16);

  if (auto.cronSlot === slot) {
    return;
  }
  auto.cronSlot = slot;
  for (const def of defs) {
    if (def.enabled === false || auto.state.cron[def.name] === slot) {
      continue;
    }
    const due = triggersOfDef(def).some((t) => t.type === 'cron' && t.cron && cronDueAt(t.cron, now, def.tz || 'UTC'));

    if (!due) {
      continue;
    }
    auto.state.cron[def.name] = slot;
    autoSaveState();
    startAutoRun(def, newAutoRun(def, 'cron')).catch(() => {});
  }
}

const automationTick = singleFlight(async() => {
  if (!autoLease()) {
    if (resourceWatch.loops.size) {
      stopResourceWatches();
    }

    return;
  }
  const feed = auto.stageFeed;
  // Each step on its own: a stage store that cannot be read must not also stop the GitHub poll,
  // the schedules and the runs being seen to finish.
  const step = (what, work) => work().catch((e) => console.error(`[dev-api] automations: ${ what } failed:`, e.message || e));

  await step('reading the stages', async() => {
    if (feed.pending !== undefined) {
      const text = feed.pending;

      feed.pending = undefined;
      await takeStages(text);
    } else if (!feed.live && Date.now() - auto.stagesAt > 60_000) {
      auto.stagesAt = Date.now(); // tried, so a failing read waits its minute like a good one
      await takeStages(await readStagesMap());
    }
  });
  auto.state.status.workspace = {
    live: feed.live, error: feed.live ? '' : feed.error, since: feed.since, at: auto.stagesAt ? new Date(auto.stagesAt).toISOString() : '',
  };
  await step('the GitHub poll', () => pollGithubEvents());
  await step('the schedules', async() => cronAutoTick(await automationDefs().catch(() => [])));
  await step('the resource watches', async() => resourceTick(await automationDefs().catch(() => [])));
  await step('settling runs', () => settleAutoRuns());
});

// ── What the page reads ────────────────────────────────────────────────────────────────

function eventSummary(e) {
  return {
    id:        e.id,
    source:    e.source,
    name:      e.name,
    at:        e.at,
    subject:   e.subject,
    title:     e.title,
    url:       e.url,
    actor:     e.actor,
    workspace: e.workspace || '',
    self:      !!e.payload?.self,
    muted:     autoMuted(e),
    matches:   e.matches || [],
  };
}

function automationEventsAnswer(url) {
  autoFresh();
  const limit = Math.max(1, Math.min(AUTO_EVENTS_KEEP, Number(url.searchParams.get('limit')) || 300));
  const full = url.searchParams.get('full') === '1';
  const events = auto.events.slice(-limit).reverse().map((e) => (full ? { ...e, muted: autoMuted(e) } : eventSummary(e)));

  return {
    events,
    total:   auto.events.length,
    mutes:   auto.state.mutes,
    names:   automationEventNames({ ...EVENT_NAMES, workspace: [...EVENT_NAMES.workspace, WORKSPACE_COST_EVENT] }, auto.events),
    sources: {
      github:     { every: GITHUB_POLL_MS, ...(auto.state.status.github || {}) },
      workspace:  auto.state.status.workspace || {},
      kubernetes: auto.state.status.resources || { watches: [], unresolved: [] },
    },
    recorder: holderLease.holderPod(),
  };
}

/** Every automation's recent runs, and the events that reached it without running it. */
function automationStatusAnswer() {
  autoFresh();
  const runs = {};

  for (const name of autoRunNames()) {
    runs[name] = autoRuns(name).slice(-12).reverse();
  }
  const attempts = {};

  for (let i = auto.events.length - 1; i >= 0; i--) {
    const e = auto.events[i];

    for (const m of e.matches || []) {
      if (m.outcome === 'run') {
        continue;
      }
      const list = attempts[m.automation] = attempts[m.automation] || [];

      if (list.length < 50) {
        list.push({
          at: e.at, event: eventSummary(e), outcome: m.outcome, reason: m.reason || '', condition: m.condition || '',
        });
      }
    }
  }

  return { runs, attempts, team: auto.state.team || [] };
}

// ── The events shadow (step B4c) ──────────────────────────────────────────────────────────────
//
// Step 20 of the data-model refactor makes the automations' GitHub events from the store's own
// changes rather than from the events poll's second read of every item that moved
// (automation-shadow.mjs says how, rule by rule). The owner's automations run on those events, so
// first they are made in shadow: by the lease holder, beside the poll, from external-services-api's
// change stream, into `events-shadow.jsonl` next to `events.jsonl` and cut back the same way, and
// never put to an automation - nothing here evaluates, records into the real log or starts a run.
// GET /automations/events/shadow compares the two logs. The poll, its reads, its snapshot and what
// it records and fires are as they were; the switch is a later step, taken once the comparison has
// agreed on the owner's real traffic.
//
// The shadow keeps its own snapshot of each item it covers (`shadow-state.json`), as of its last
// read, so a restart diffs what moved while it was down rather than nothing or everything; and the
// time it saw each of the poll's events land, which is what the latency is measured against.

/** How often the lease holder looks for what moved across a gap, and saves what it keeps. */
const SHADOW_TICK_MS = 5_000;
/** How many held items are read from the service at once. */
const SHADOW_READS = 3;
/** How long the shadow waits before asking again a service that is down or older than it. */
const SHADOW_WAIT_MS = 30_000;

const shadow = {
  holder:    false,
  state:     null,
  events:    [],
  ids:       new Set(),
  appended:  0,
  // Every held item's line, from the stream, in every process: a new lease holder knows what is held.
  lines:     new Map(),
  full:      false,
  resync:    false,
  queue:     new Set(),
  waitUntil: 0,
  waiting:   '',
  noted:     false,
  dirty:     false,
  savedAt:   0,
  peeks:     0,
  notHeld:   0,
  errors:    0,
  lastError: '',
};

function shadowBlank(login = '') {
  return {
    version: 1, login, baselined: false, since: '', baseKeys: [], items: {}, pollSeen: {},
  };
}

/** The shadow's log and state as the disk has them: the holder's at its start, anyone else's per read. */
function shadowRead() {
  let lines = [];

  try {
    lines = fs.readFileSync(autoPath('events-shadow.jsonl'), 'utf8').split('\n');
  } catch { /* no log yet */ }
  const events = [];

  for (const line of lines.slice(-(AUTO_EVENTS_KEEP + 1))) {
    try {
      if (line) {
        events.push(JSON.parse(line));
      }
    } catch { /* a line cut by a crash mid-append */ }
  }
  const held = autoReadJson(autoPath('shadow-state.json'), null);

  return { events: events.slice(-AUTO_EVENTS_KEEP), state: held?.version === 1 ? { ...shadowBlank(), ...held } : shadowBlank() };
}

function shadowSave() {
  try {
    autoWriteJson(autoPath('shadow-state.json'), shadow.state);
    shadow.dirty = false;
    shadow.savedAt = Date.now();
  } catch (e) {
    shadow.lastError = `saving: ${ String(e?.message || e).slice(0, 300) }`;
  }
}

/** The shadow's log, kept as events.jsonl is and apart from it: nothing written here is evaluated. */
function shadowAppend(events) {
  const fresh = events.filter((e) => !shadow.ids.has(e.id));

  if (!fresh.length) {
    return;
  }
  fs.mkdirSync(AUTO_DIR, { recursive: true });
  fs.appendFileSync(autoPath('events-shadow.jsonl'), `${ fresh.map((e) => JSON.stringify(e)).join('\n') }\n`);
  for (const e of fresh) {
    shadow.events.push(e);
    shadow.ids.add(e.id);
  }
  for (const gone of shadow.events.splice(0, Math.max(0, shadow.events.length - AUTO_EVENTS_KEEP))) {
    shadow.ids.delete(gone.id);
  }
  shadow.appended += fresh.length;
  if (shadow.appended > AUTO_EVENTS_KEEP / 2) {
    const tmp = autoPath(`events-shadow.jsonl.${ process.pid }.tmp`);

    fs.writeFileSync(tmp, `${ shadow.events.map((e) => JSON.stringify(e)).join('\n') }\n`);
    fs.renameSync(tmp, autoPath('events-shadow.jsonl'));
    shadow.appended = 0;
  }
}

/**
 * One frame of the store's change stream, as the shadow takes it: beside githubFrame, which is as it
 * was. An item that moved is queued for a read; a gap (a new connection) or a moved list is looked
 * over at the next tick.
 */
function shadowFrame(frame) {
  try {
    const keep = (line, why = '') => {
      if (line?.key) {
        shadow.lines.set(line.key, {
          key: line.key, repo: line.repo, number: line.number, rev: line.rev, gen: line.gen, watch: line.watch || {}, workspaces: line.workspaces || [], why: why || shadow.lines.get(line.key)?.why || '',
        });
      }
    };

    if (frame?.kind === 'full') {
      shadow.lines.clear();
      (frame.items || []).forEach((line) => keep(line));
      shadow.full = true;
      shadow.resync = true;
    } else if (frame?.kind === 'item' && frame.item?.key) {
      keep(frame.item, frame.why);
      if (frame.moved) {
        shadow.queue.add(frame.item.key);
      }
    } else if (frame?.kind === 'list') {
      (frame.items || []).forEach((line) => keep(line));
      (frame.gone || []).forEach((key) => shadow.lines.delete(key));
      shadow.resync = true;
    }
    if (shadow.holder && shadow.state?.baselined && shadow.queue.size) {
      shadowDrain().catch(() => {});
    }
  } catch (e) {
    shadow.lastError = `frame: ${ String(e?.message || e).slice(0, 300) }`;
  }
}

/**
 * When each of the poll's GitHub events landed in its log, as the holder saw it at its next look:
 * the time the poll's side of the comparison is measured from. The first look in a process finds
 * what an earlier one recorded at a time nobody noted; those keep 0, and their `at` stands in.
 */
function shadowNotePoll() {
  const seen = shadow.state.pollSeen;
  const now = Date.now();

  for (let i = auto.events.length - 1; i >= 0; i--) {
    const e = auto.events[i];

    if (e.source !== 'github') {
      continue;
    }
    if (e.id in seen) {
      break;
    }
    seen[e.id] = shadow.noted ? now : 0;
    shadow.dirty = true;
  }
  shadow.noted = true;
  if (Object.keys(seen).length > AUTO_EVENTS_KEEP * 1.5) {
    for (const id of Object.keys(seen).filter((k) => !auto.ids.has(k))) {
      delete seen[id];
    }
  }
}

/** One held item read from the service and diffed against what the shadow kept of it. */
async function shadowItem(key) {
  const st = shadow.state;
  const line = shadow.lines.get(key);
  const before = st.items[key] || null;

  // What the poll does not cover, the shadow does not either: no snapshot, no events.
  if (!line || (!before && !shadowInScope(line))) {
    return;
  }
  let answer;

  try {
    answer = await githubCall(`/github/items/${ line.repo }/${ line.number }?peek=1`, { what: 'githubPeek' });
    shadow.peeks++;
    shadow.waiting = '';
  } catch (e) {
    if (e?.status === 404) {
      shadow.notHeld++;
    } else if (e?.unavailable) {
      shadow.waiting = String(e.message || e).slice(0, 300);
      shadow.waitUntil = Date.now() + SHADOW_WAIT_MS;
      shadow.queue.add(key);
    } else {
      shadow.errors++;
      shadow.lastError = `${ key }: ${ String(e?.message || e).slice(0, 300) }`;
    }

    return;
  }
  if (!answer?.detail || !['pr', 'issue'].includes(answer.kind)) {
    return;
  }
  const now = new Date().toISOString();
  const base = st.baseKeys.indexOf(key);
  const { snapshot, events } = shadowItemEvents(before, { ...answer, line }, { me: st.login, now, quiet: !before && base >= 0 });

  if (base >= 0) {
    st.baseKeys.splice(base, 1);
  }
  if (shadowInvolved(snapshot, line)) {
    st.items[key] = snapshot;
  } else {
    delete st.items[key];
  }
  shadow.dirty = true;
  if (events.length) {
    const dirs = workspaceDirs() || [];

    shadowAppend(events.map((e) => ({
      ...e, workspace: workspaceForItem(e.payload?.kind, e.payload?.repo, e.payload?.number, dirs, auto.state.stages || {}), seenAt: now, via: line.why,
    })));
  }
}

const shadowDrain = singleFlight(async() => {
  while (auto.holder && shadow.holder && shadow.state?.baselined && shadow.queue.size && Date.now() >= shadow.waitUntil) {
    const keys = [...shadow.queue].slice(0, SHADOW_READS);

    keys.forEach((key) => shadow.queue.delete(key));
    await Promise.all(keys.map((key) => shadowItem(key)));
  }
});

/**
 * The lease holder's pass. The first time ever, everything held or watched is the baseline - read
 * quietly, as the poll's first round is - so the release that starts the shadow is not a burst of
 * events. After a gap, what moved is read and what is no longer held is forgotten.
 */
const shadowTick = singleFlight(async() => {
  if (!auto.holder) {
    shadow.holder = false;

    return;
  }
  if (!shadow.holder) {
    const { events, state } = shadowRead();

    Object.assign(shadow, {
      holder: true, events, ids: new Set(events.map((e) => e.id)), state, appended: 0, resync: true, noted: false,
    });
  }
  shadowNotePoll();
  const login = String(auto.state?.github?.login || '');
  const watched = Object.values(auto.state?.github?.items || {}).filter((s) => s?.repo && s.number).map((s) => `${ s.repo }#${ Number(s.number) }`);

  if (shadow.full && login && auto.state.github.baselined) {
    if (shadow.state.login && shadow.state.login.toLowerCase() !== login.toLowerCase()) {
      // Another person's token, as the poll takes it: their work is a new baseline.
      shadow.state = { ...shadowBlank(login), pollSeen: shadow.state.pollSeen };
    }
    const st = shadow.state;

    if (!st.baselined) {
      Object.assign(st, {
        login, baselined: true, since: new Date().toISOString(), baseKeys: [...new Set([...shadow.lines.keys(), ...watched])],
      });
      shadow.resync = true;
      shadow.dirty = true;
    }
    if (shadow.resync) {
      shadow.resync = false;
      for (const [key, line] of shadow.lines) {
        const kept = st.items[key];

        if (kept ? kept.rev !== line.rev || kept.gen !== line.gen : shadowInScope(line)) {
          shadow.queue.add(key);
        }
      }
      const still = new Set([...shadow.lines.keys(), ...watched]);

      for (const key of Object.keys(st.items).filter((k) => !shadow.lines.has(k))) {
        delete st.items[key];
        shadow.dirty = true;
      }
      st.baseKeys = st.baseKeys.filter((key) => still.has(key));
    }
    await shadowDrain();
  }
  if (shadow.dirty && Date.now() - shadow.savedAt >= SHADOW_TICK_MS) {
    shadowSave();
  }
});

/**
 * GET /automations/events/shadow: the shadow against the poll over a window (shadowCompare), with how
 * the shadow is doing and its rules. `?hours=` (24, at most 336) back from now, or `?since=`; never
 * before the shadow's baseline. `?tolerance=` in seconds (900). `?events=n` adds its newest n events.
 */
function shadowAnswer(url) {
  autoFresh();
  const { events, state } = shadow.holder && shadow.state ? shadow : shadowRead();
  const now = Date.now();
  const hours = Math.max(1, Math.min(24 * 14, Number(url.searchParams.get('hours')) || 24));
  const since = Date.parse(state.since || '') || 0;
  const from = Math.max(Date.parse(url.searchParams.get('since') || '') || now - hours * 3600_000, since);
  const toleranceS = Math.max(30, Math.min(7200, Number(url.searchParams.get('tolerance')) || SHADOW_TOLERANCE_MS / 1000));
  const items = Object.values(state.items || {});

  return {
    shadow: {
      recorder:   holderLease.holderPod(),
      baselined:  !!state.baselined,
      since:      state.since || '',
      login:      state.login || '',
      items:      items.length,
      // Lists at a page's length, whose newer entries the store does not read (SHADOW_PAGE).
      capped:     items.filter((s) => s.talkFull || s.threadsFull || s.reviewsFull).map((s) => s.key),
      unread:     (state.baseKeys || []).length,
      kept:       events.length,
      newest:     events[events.length - 1]?.seenAt || '',
      // This process's own counters: the lease holder's are the ones that move.
      holder:     shadow.holder,
      queued:     shadow.queue.size,
      peeks:      shadow.peeks,
      notHeld:    shadow.notHeld,
      errors:     shadow.errors,
      lastError:  shadow.lastError,
      waiting:    shadow.waiting,
    },
    rules:  SHADOW_RULES,
    report: shadowCompare({
      poll: auto.events, shadow: events, from, to: now, toleranceMs: toleranceS * 1000, seen: state.pollSeen || {},
    }),
    events: events.slice(-Math.max(0, Math.min(200, Number(url.searchParams.get('events')) || 0))).reverse(),
  };
}

/** The tail of a run's output, and what it was given. */
function automationRunAnswer(id) {
  const run = findAutoRun(id);

  if (!run) {
    throw failure(404, `There is no run ${ id }.`);
  }
  const dir = autoPath('runs', id);
  const read = (file, max) => {
    try {
      const fd = fs.openSync(path.join(dir, file), 'r');
      const size = fs.fstatSync(fd).size;
      const buf = Buffer.alloc(Math.min(size, max));

      fs.readSync(fd, buf, 0, buf.length, Math.max(0, size - buf.length));
      fs.closeSync(fd);

      return { text: buf.toString('utf8'), size, cut: size > max };
    } catch {
      return { text: '', size: 0, cut: false };
    }
  };
  const output = read('output.log', AUTO_OUTPUT_MAX);

  return {
    run,
    output:    output.text,
    size:      output.size,
    truncated: output.cut,
    prompt:    read('prompt', 32 * 1024).text,
    script:    read('script', 64 * 1024).text,
    event:     read('event.json', 64 * 1024).text,
  };
}

/** A manual, API or resource run, or a replay of one recorded event. */
async function requestAutoRun(name, body = {}, fallbackTrigger = 'manual') {
  const def = (await automationDefs(true)).find((d) => d.name === name);

  if (!def) {
    throw failure(404, `There is no automation called ${ name }.`);
  }
  autoFresh();
  const event = typeof body.eventId === 'string' ? auto.events.find((e) => e.id === body.eventId) || null : null;

  if (body.eventId && !event) {
    throw failure(404, 'That event is no longer in the log.');
  }
  const trigger = event ? 'event' : (['manual', 'api', 'resource'].includes(body.trigger) ? body.trigger : fallbackTrigger);
  const context = body.context && typeof body.context === 'object' && !Array.isArray(body.context)
    ? Object.fromEntries(Object.entries(body.context).slice(0, 20).map(([k, v]) => [String(k).slice(0, 40), String(v ?? '').slice(0, 500)]))
    : null;
  const note = typeof body.note === 'string' ? body.note.slice(0, 200) : '';

  const run = newAutoRun(def, trigger, event, context, event ? 'replayed by hand' : note);

  startAutoRun(def, run, event, context).catch(() => {});

  return { run };
}

async function stopAutoRun(id) {
  const run = findAutoRun(id);

  if (!run || run.kind !== 'script' || !LIVE_RUN_STATES.has(run.state)) {
    throw failure(409, 'That is not a script that is running.');
  }
  // In the pod it was started in: its person's (P3.4), never started for this.
  const pod = await agentPodOf(partsPerson());

  if (pod) {
    // The run's directory is built inside the shell from the id rather than passed whole, so this
    // shell's own command line never contains the path pkill is looking for.
    await podExec(pod.metadata.namespace, pod.metadata.name, AGENT_CONTAINER, [
      '/bin/sh', '-c', 'P="$1/runs/$2/"; pkill -TERM -f "$P"; sleep 2; pkill -KILL -f "$P"; echo ok', 'stop', autoDirInPod(partsPerson()), id,
    ], 20_000);
  }

  return { run: updateAutoRun(run.automation, id, { state: 'failed', note: 'stopped', endedAt: new Date().toISOString() }) };
}

// ── Workspace statuses: every workspace's stage, worked out here ───────────────────────────
//
// What stage a workspace is at - Agent review, Your pass, In review, Merged - used to be worked
// out by whichever dashboard happened to be open: each read every workspace's pull request from
// GitHub on a timer of its own, derived the stage and wrote it to the stage store. So a stage only
// moved while somebody was looking, and every open tab was another set of GitHub reads.
//
// It is worked out here now, with the same code (../stage-derive.mjs), and the dashboard reads
// the answer (`/workspaces/status`). The inputs are things this service has anyway:
//
//   - the pull request, read from GitHub only when it has moved - which the events poll already
//     knows, from the light read it makes every three minutes (pollGithubEvents marks the
//     workspace) - or when a page has just changed it and asks, or on a slow fallback;
//   - the agent's state, from the conversation watcher;
//   - the review's own comments and run record, on this disk;
//   - whether a fix's branch has commits, from its checkout on this disk.
//
// Everything but the first is free, so a status is re-derived every STATUS_TICK_MS and the stage
// store is written only when a stage changes, recording the `stage.changed` event as it is written.
//
// A SURE bug's status is worked out here too since step 9 (it was each tab's, from its own Jira
// reads): its Jira ticket's position, read once per bug every BUG_READ_EVERY_MS for every view.

const STATUS_TICK_MS = 15_000;
/** A pull request nothing has said moved is still read again this often, in case something was missed. */
const STATUS_GITHUB_EVERY_MS = 15 * 60_000;
/** Pull requests read from GitHub per tick at most, so a fresh start spreads its reads out. */
const STATUS_READS_PER_TICK = 8;
/** After a read fails, how long before that workspace is tried again. */
const STATUS_RETRY_MS = 2 * 60_000;
/** How often a bug's ticket is read, as each tab used to read it: Jira has no events poll here. */
const BUG_READ_EVERY_MS = 5 * 60_000;
/** How soon a read that met external-services-api not answering - a rollout's window - is tried again. */
const GITHUB_WAIT_RETRY_MS = 10_000;

const LINKED_PR_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      title
      timelineItems(itemTypes: [CROSS_REFERENCED_EVENT, CONNECTED_EVENT], last: 50) {
        nodes {
          ... on CrossReferencedEvent { source { ... on PullRequest { number state headRefName } } }
          ... on ConnectedEvent { subject { ... on PullRequest { number state headRefName } } }
        }
      }
    }
  }
}`;

const BRANCH_PR_QUERY = `query($owner: String!, $name: String!, $branch: String!) {
  repository(owner: $owner, name: $name) { pullRequests(headRefName: $branch, last: 20) { nodes { number state author { login } } } }
}`;

/** Four ticks without a pass and the statuses are said to be behind, rather than shown as current. */
const STATUS_STALE_MS = 4 * STATUS_TICK_MS;

const wsStatus = {
  /** name -> the status the dashboard is served, each with its `rev`, `gen` and `error`. */
  statuses:  {},
  /** name -> what the status is derived from: the PR's stage inputs, when read, and the rest. */
  inputs:    {},
  /** The stage store as last read, whole, for the reconciliation. */
  stored:    null,
  loadedAt:  0,
  diskMark:  '',
  /** When the statuses last changed. */
  at:        '',
  /** When they were last derived: a heartbeat, so not news to the hub (news.mjs). */
  checkedAt: '',
  /** The process that derived them. */
  holder:    '',
  /** Why the last pass could not derive them; '' when it did. */
  error:     '',
};

const statusPath = () => autoPath('statuses.json');
const statusInputsPath = () => autoPath('status-inputs.json');
const statusMetaPath = () => autoPath('status-meta.json');

function loadWorkspaceStatuses() {
  wsStatus.statuses = autoReadJson(statusPath(), {}) || {};
  wsStatus.inputs = autoReadJson(statusInputsPath(), {}) || {};
  loadStatusMeta();
  wsStatus.loadedAt = Date.now();
  try {
    wsStatus.diskMark = String(fs.statSync(statusPath()).mtimeMs);
  } catch {
    wsStatus.diskMark = '';
  }
}

function loadStatusMeta() {
  const meta = autoReadJson(statusMetaPath(), {}) || {};

  for (const key of ['at', 'checkedAt', 'holder', 'error']) {
    wsStatus[key] = String(meta[key] || '');
  }
}

/** A process that is not deriving reads what the one that is wrote, when it has moved. */
function freshWorkspaceStatuses() {
  if (auto.holder && wsStatus.loadedAt) {
    return;
  }
  if (Date.now() - wsStatus.loadedAt < 2_000) {
    return;
  }
  let mark = '';

  try {
    mark = String(fs.statSync(statusPath()).mtimeMs);
  } catch { /* none yet */ }
  if (mark !== wsStatus.diskMark || !wsStatus.loadedAt) {
    loadWorkspaceStatuses();
  } else {
    // Every pass says when it ran, whether or not a status moved: how this one tells behind from quiet.
    loadStatusMeta();
    wsStatus.loadedAt = Date.now();
  }
}

/**
 * GET /workspaces/status: the statuses, and how far to trust them. `error` is the document's own -
 * the last pass failed, or none has run for STATUS_STALE_MS - and a page says "as of `checkedAt`"
 * when it is set rather than working the stages out itself. Judged here, on every read the hub's
 * floor makes, because `checkedAt` is not news and a page holding an old one may just be idle.
 *
 * `stages` (step 9) is the stored stage of every workspace the statuses do not cover - one that has
 * been deleted, whose issue My Work's tracker still places by it - so a page reads every stage from
 * here and none from the store. Only the process deriving holds the store; another one leaves
 * `stages` out rather than saying the store is empty, and a page keeps what it had.
 */
function workspaceStatusDoc() {
  const checked = Date.parse(wsStatus.checkedAt) || 0;
  const late = checked && Date.now() - checked > STATUS_STALE_MS ? 'dev-api has stopped working these out' : '';
  const stages = storedStagesDoc();

  return {
    at:        wsStatus.at,
    checkedAt: wsStatus.checkedAt,
    holder:    wsStatus.holder,
    error:     wsStatus.error || late,
    statuses:  wsStatus.statuses,
    ...(stages ? { stages } : {}),
  };
}

/** The stored stage and round of each workspace that has no status, from the copy of the store this process holds. */
function storedStagesDoc() {
  if (!auto.holder || !wsStatus.stored) {
    return null;
  }
  const out = {};

  for (const [name, rec] of Object.entries(wsStatus.stored)) {
    if (rec?.stage && !wsStatus.statuses[name]) {
      out[name] = { stage: rec.stage, round: Number(rec.round) || 1 };
    }
  }

  return out;
}

/**
 * A pass over the statuses is done, or could not be: record when, by whom and why not, beside the
 * statuses for a process that is not deriving. A change or a new error is pushed now.
 */
function statusPassDone(error, changed = false) {
  const now = new Date().toISOString();
  const was = wsStatus.error;

  wsStatus.holder = AUTO_HOST;
  wsStatus.error = error;
  if (!error) {
    wsStatus.checkedAt = now;
  }
  if (changed) {
    wsStatus.at = now;
  }
  autoWriteJson(statusMetaPath(), {
    at: wsStatus.at, checkedAt: wsStatus.checkedAt, holder: wsStatus.holder, error: wsStatus.error,
  });
  if (changed || error !== was) {
    hubPublish((pathname) => pathname === '/workspaces/status');
  }
}

/** `repo#number` of every item the events poll is watching. */
function watchedGithubItems() {
  return new Set(Object.values(auto.state?.github?.items || {}).map((s) => `${ s.repo }#${ s.number }`));
}

/**
 * The workspaces an issue or pull request is the work of: a review workspace named for the PR, a
 * fix named for the issue, a fix whose PR it is, and a fix whose branch a new PR comes from.
 */
function workspacesAbout(repo, kind, number, branch = '') {
  const out = [];

  for (const [name, i] of Object.entries(wsStatus.inputs)) {
    if (i.repo && repo && i.repo !== repo) {
      continue;
    }
    // What the tick last saw it is for (step 17); the name for inputs kept without it (an older process's, a gone workspace's).
    const n = identityOf({ name, identity: i.identity });

    if ((kind === 'pr' && (n.pr === number || i.pr === number)) || (kind === 'issue' && n.issue === number) ||
      (kind === 'pr' && n.issue && new RegExp(`^issue-${ n.issue }(-|$)`).test(branch))) {
      out.push(name);
    }
  }

  return out;
}

/** The pull requests and issues workspaces are about, for the events poll to watch whatever role the person has. */
function workspaceItems() {
  const out = [];

  for (const [name, i] of Object.entries(wsStatus.inputs)) {
    const n = identityOf({ name, identity: i.identity });
    const repo = i.repo || DEFAULT_REPO;

    // The acting person's poll reads their own workspaces' (P2.9).
    if (!REPO_NAME.test(repo) || !autoTakes(workspaceOwnerOf(name))) {
      continue;
    }
    if (n.pr) {
      out.push({ repo, number: n.pr });
    } else if (i.pr) {
      out.push({ repo, number: i.pr });
    }
    if (n.issue) {
      out.push({ repo, number: n.issue });
    }
  }

  return out.slice(0, 60);
}

/** Say a workspace's pull request has moved, so the next tick reads it again. */
function workspaceMoved(name) {
  if (!name) {
    return;
  }
  const i = wsStatus.inputs[name] = wsStatus.inputs[name] || {};

  i.fresh = true;
  i.retryAt = 0;
}

/**
 * Every workspace there is, with what its status needs: its repository and its role - the same
 * set the sidebar lists (reconcileRegistrar): Installations labelled as a workspace, and trees.
 * A share, a preview or a Rancher of one's own is an Installation too, and named for an issue as
 * often as not (`share-issue-19351-colors`), which is not the same thing as being the work on it;
 * those come back as `others`, so a stage stored under one of their names can be taken away.
 *
 * `gen` is the Installation's uid, '' for a tree alone: a workspace deleted and made again under its
 * name is another one. `failed` when the Installations could not be listed, which is doubt rather
 * than a cluster without them - the list is then only the trees, and nothing should be dropped for
 * being missing from it.
 */
async function workspacesForStatus() {
  const list = new Map();
  const others = new Set();
  const instances = await installations('workspaceStatuses');

  for (const inst of instances?.items || []) {
    const name = inst.metadata?.labels?.[LABEL_WORKSPACE];

    if (!name || inst.spec?.app === PREVIEW_APP) {
      others.add(inst.metadata?.name || '');
      continue;
    }
    const ws = workspaceFromInstance(inst);

    // What it is for, from its labels (step 17): every reader of the status reads this, never the name.
    // Its owner too (multi-user P2.4): its reads are made as them.
    list.set(name, {
      name, repo: ws.repo || DEFAULT_REPO, role: String(inst.metadata?.labels?.[LABEL_ROLE] || ''), gen: String(inst.metadata?.uid || ''), identity: identityOf(inst),
      owner: String(inst.metadata?.labels?.['dev.rancher.io/owner'] || ''),
    });
  }
  // A workspace that is only its tree - its cluster objects gone or not there yet - is still work, and
  // its name is all that says what it is for.
  for (const name of workspaceDirs() || []) {
    if (!list.has(name) && !others.has(name)) {
      list.set(name, {
        name, repo: treeRepo(name) || DEFAULT_REPO, role: '', gen: '', identity: identityOf({ name }),
      });
    }
  }

  return { list: [...list.values()], others, failed: !instances && !noInstallations.has('workspaceStatuses') };
}

/** The busiest of each workspace's conversations, as the watcher last saw them: the page's own reading too (stage-derive.mjs). */
async function agentsByWorkspace() {
  const doc = await conversationDoc().catch(() => null);

  return workspaceAgents(Object.values(doc?.items || {}));
}

/** A fix's pull request: the one from its `issue-<n>` branch, else none yet. Also the issue's title. */
async function linkedPullRequestOf(repo, issue) {
  const [owner, name] = repo.split('/');
  const data = (await graphqlPartial(LINKED_PR_QUERY, { owner, name, number: issue })).data;
  const nodes = data?.repository?.issue?.timelineItems?.nodes || [];
  const branch = `issue-${ issue }`;
  const mine = nodes
    .map((node) => node?.source || node?.subject)
    .filter((pr) => pr?.number && (pr.headRefName === branch || String(pr.headRefName || '').startsWith(`${ branch }-`)));

  return { pr: ((mine.find((pr) => pr.state === 'OPEN') || mine[mine.length - 1])?.number) || 0, title: String(data?.repository?.issue?.title || '') };
}

/** A developer workspace with no issue: the person's own pull request from its checkout's branch. */
async function branchPullRequestOf(repo, branch) {
  if (!branch || ['HEAD', 'master', 'main'].includes(branch)) {
    return 0;
  }
  const [owner, name] = repo.split('/');
  const me = await githubViewer();
  const nodes = (await graphqlPartial(BRANCH_PR_QUERY, { owner, name, branch })).data?.repository?.pullRequests?.nodes || [];
  const mine = nodes.filter((pr) => pr?.number && pr.author?.login === me);

  return ((mine.find((pr) => pr.state === 'OPEN') || mine[mine.length - 1])?.number) || 0;
}

/** Read a workspace's GitHub inputs: which pull request is its, and that pull request's detail. */
async function readWorkspaceGithub(w, i) {
  const { pr, issue } = identityOf(w);

  // Which pull request a fix's is, asked of GitHub only while there is none yet and on the slow
  // fallback after: the store pushes every change to the pull request itself, and asking which it
  // is on each of those would be a GraphQL read per comment.
  const relink = !i.pr || !i.linkAt || Date.now() - i.linkAt > STATUS_GITHUB_EVERY_MS;

  if (pr) {
    i.pr = pr;
  } else if (issue && relink) {
    const linked = await linkedPullRequestOf(w.repo, issue);

    i.pr = linked.pr;
    i.issueTitle = linked.title || i.issueTitle || '';
    i.linkAt = Date.now();
  } else if (!issue && relink) {
    i.pr = await branchPullRequestOf(w.repo, i.branch || '');
    i.linkAt = Date.now();
  }
  // From the store, which holds it current: no GitHub read here unless it holds nothing yet.
  i.detail = i.pr ? stageInputs(await prDetail(w.repo, i.pr)) : null;
  i.detailAt = Date.now();
  i.fresh = false;
  i.error = '';
}

/**
 * The review's own comments and run record, which are on this disk and move without GitHub: the
 * workspace's repository's document since step 14, never another repository's of the same number.
 */
async function refreshLocalInputs(i, repo) {
  if (!i.detail || !i.pr) {
    return;
  }
  i.detail.localComments = (await localComments(repo, i.pr).catch(() => [])).map((c) => ({ submitted_at: c.submitted_at || null }));
  i.detail.run = await readReview(repo, i.pr, 'run.json').catch(() => i.detail.run);
}

/**
 * What a review's or a fix's inputs say its work is: `{ kind, pr, work, derived }`, where `derived` is
 * the stage as the store reconciles it; null for a review whose pull request has not been read yet,
 * which has nothing to say. The status tick derives with it, and so does a stage held by hand, whose
 * `basis` is this derivation at the moment of the choice.
 */
function workspaceWork(w, i, agent) {
  const { pr: named } = identityOf(w);
  const isReview = named > 0;

  if (isReview && !i.detail) {
    return null;
  }
  const pr = isReview ? named : (i.pr || 0);
  const kind = isReview ? 'review' : 'fix';
  const work = isReview ? reviewWork(i.detail, agent) : fixWork(pr ? i.detail : null, agent, !!i.coded);

  return {
    kind, pr, work, derived: toDerived(kind, work, pr, w.repo),
  };
}

/** One workspace's status from its inputs; the record to store when its stage has to change. */
function deriveWorkspaceStatus(w, i, agent, stored, now) {
  const is = identityOf(w);
  const { pr: named, issue, bug } = is;
  const links = [];

  if (issue) {
    links.push({ label: `Issue #${ issue }`, url: `https://github.com/${ w.repo }/issues/${ issue }` });
  }
  // Before a fix's test, because a bug's workspace can carry the `developer` role - a fix step runs
  // where the reproduction ran - and would then be drawn with a fix's stages over a ticket.
  if (bug) {
    return deriveBugStatus(w, i, agent, stored, now, bug);
  }
  const isReview = named > 0;
  const isFix = isFixWorkspace(is, w.role);

  if (!isReview && !isFix) {
    return { status: { kind: 'other', links, agent }, write: null };
  }
  // A pull request workspace with no read yet has nothing to say; the last status stands.
  const at = workspaceWork(w, i, agent);

  if (!at) {
    return null;
  }
  const { kind, pr, work } = at;

  if (pr) {
    links.push({ label: `PR #${ pr }`, url: i.detail?.meta?.url || `https://github.com/${ w.repo }/pull/${ pr }` });
  }
  const { record, write } = reconcileRecord(stored?.[w.name], at.derived, { now, fallbackRepo: DEFAULT_REPO });

  return {
    status: {
      ...displayOf(record, work),
      kind,
      pr,
      title:       i.detail?.meta?.title || i.issueTitle || '',
      links,
      agent,
      manual:      !!record.manual,
      pushedSince: !!work.pushedSince,
      // Whether its checkout has commits made in it (branch-state.mjs): First steps counts a fix done on that, never
      // on a pull request that was open before the workspace (the fresh-install test, W1).
      committed:   !!i.coded,
      ...activityTimes(i.detail),
      readAt:      i.detailAt || 0,
      error:       i.error || '',
    },
    write: write ? record : null,
  };
}

/**
 * A SURE bug's status: its Jira ticket's position (jiraStageOf), with the ticket's own status as the
 * stage's word, since a row says which of the statuses that reach a position this one is. Each tab
 * used to read every bug's ticket itself and keep the answer to itself, so two tabs could show two
 * stages and no automation heard a bug move (CO-12); it is one read per bug here now, stored like any
 * stage. Nothing reconciles it against a guess and nobody holds it by hand: it is Jira's fact, moved
 * in Jira. A ticket not read yet shows what the name says and no stage; one that cannot be read
 * keeps the last reading, with the error beside it.
 */
function deriveBugStatus(w, i, agent, stored, now, bug) {
  const shown = {
    kind: 'jira', bug, pr: 0, links: [{ label: bug, url: `${ jiraBase() }/browse/${ bug }` }], agent, reviewed: false, round: 1, manual: false, readAt: i.detailAt || 0,
  };
  const ticket = i.ticket;

  if (!ticket) {
    return {
      status: {
        ...shown, title: bug, stage: '', stageLabel: '', label: '', tone: 'muted',
      },
      write: null,
    };
  }
  const stage = jiraStageOf(ticket.status, ticket.resolution);
  const derived = {
    kind: 'bug', stage, stageLabel: ticket.status, soft: false, round: 1, reviewed: false, pr: 0, repo: w.repo,
  };
  const { record, write } = reconcileRecord(stored?.[w.name], derived, { now, fallbackRepo: DEFAULT_REPO });

  return {
    status: {
      ...shown,
      title:      ticket.summary || bug,
      stage,
      stageLabel: ticket.status,
      // Overdue is the deadline the triage process puts on this status, said rather than left to the colour.
      label:      ticket.overdue ? 'past its deadline' : '',
      tone:       ticket.overdue ? 'attention' : (STAGE_TONE[stage] || 'muted'),
    },
    write: write ? record : null,
  };
}

/** A bug's ticket, as much of it as its status needs, kept with the workspace's inputs between reads. */
async function readWorkspaceTicket(bug, i) {
  const f = (await jiraFetch(`/rest/api/2/issue/${ jiraKey(bug) }?fields=summary,status,resolution,created`))?.fields || {};
  const status = f.status?.name || 'Unknown';
  const sla = jiraSla(status);

  i.ticket = {
    status, resolution: f.resolution?.name || null, summary: f.summary || '', overdue: sla !== null && businessDaysSince(f.created || '') > sla,
  };
  i.detailAt = Date.now();
  i.fresh = false;
  i.error = '';
}

/** The stage store's one writer (dev-api/stage-writes.mjs): the status tick's writes and a page's choices. */
const stageWrite = stageWriterFor({ k8s, namespace: NAMESPACE, map: STAGES_MAP });

/**
 * Write the stages that changed, onto whatever the store holds now. A record that moved since this
 * tick read the store (`seen`) - a stage set by hand, or one that appeared - is left as it is, and the
 * next tick reconciles against it. The write carries the version it read, so of two writers at once
 * one is refused and merges onto the other's. Answers the store as written (nothing when it could
 * not be written), for a page's write; the status tick ignores it.
 */
async function writeDerivedStages(changes, seen) {
  // Just after taking the lease, the store's last holder's writes are taken first (holderTook).
  await auto.stagesCaught;
  const written = await stageWrite(changes, seen);

  if (!written) {
    return undefined;
  }
  wsStatus.stored = written.merged;
  await stageWritten(written.merged).catch((e) => console.error('[dev-api] automations: the stage events could not be recorded:', e.message || e));

  return written.merged;
}

/**
 * A write of the store this process made, told to the automations as it is made (step 9): the
 * `stage.changed` events since the stages they last took, a manual choice's as much as a derived
 * one's. The diff is takeStages' (stageEvents over the same baseline), so the ids are the ones a read
 * of the store would make, and a read finds nothing new when it reaches the write. Only the process
 * that records events does this; another one's write reaches that process through its read once a
 * minute (automationTick), now the store's watch has gone (step 10).
 */
async function stageWritten(merged) {
  if (!auto.holder) {
    return;
  }
  await autoStagesMoved(merged);
}

/** Every workspace's status, re-derived; GitHub read only for the pull requests that need it. */
const workspaceStatusTick = singleFlight(async() => {
  if (!auto.holder) {
    return;
  }
  const { list: found, others, failed } = await workspacesForStatus();

  // A list that is only the trees would drop every other workspace's status from a document pages
  // take as whole; the last one stands, and says why it is behind.
  if (failed) {
    statusPassDone('the workspaces could not be listed');

    return;
  }
  // The ones somebody is waiting on first, so a refresh is not queued behind a fresh start's reads.
  const list = found.sort((a, b) => Number(!!wsStatus.inputs[b.name]?.fresh) - Number(!!wsStatus.inputs[a.name]?.fresh));
  const agents = await agentsByWorkspace();
  let stored = wsStatus.stored;

  if (!stored) {
    try {
      stored = JSON.parse(await readStagesMap() || '{}') || {};
    } catch {
      // Nothing is derived against a store this cannot see.
      statusPassDone('the stage store could not be read');

      return;
    }
  }
  const watched = watchedGithubItems();
  const now = new Date().toISOString();
  const nowMs = Date.now();
  const next = {};
  const changes = {};
  let reads = 0;

  wsStatus.stored = stored;
  for (const w of list) {
    // Another workspace under the same name - deleted and made again - starts from nothing: neither
    // its predecessor's inputs nor its status stand for it. One kept from before gens is this one.
    const sameGen = (held) => !!held && (held.gen === undefined || held.gen === w.gen);
    const i = wsStatus.inputs[w.name] = sameGen(wsStatus.inputs[w.name]) ? wsStatus.inputs[w.name] : { fresh: true };
    const prev = sameGen(wsStatus.statuses[w.name]) ? wsStatus.statuses[w.name] : null;
    const state = branchState(WORKSPACES_ROOT, w.name, { fs, path });
    const is = identityOf(w);
    const { pr, bug } = is;
    const hasGithub = !bug && (pr > 0 || isFixWorkspace(is, w.role));

    i.gen = w.gen;
    i.repo = w.repo;
    // Kept with the inputs, which a process that is not deriving reads from the disk, so what a
    // workspace is for is read where the inputs are (workspacesAbout, a stage held by hand).
    i.identity = identityRow(is);
    i.branch = state.branch || i.branch || '';
    if (typeof state.coded === 'boolean') {
      i.coded = state.coded;
    }
    // A pull request the events poll watches is read when that poll says it moved; one it does not
    // is read on the fallback, four times as often. A bug's ticket has no poll: it is read on a clock.
    const every = bug ? BUG_READ_EVERY_MS : i.pr && watched.has(`${ w.repo }#${ i.pr }`) ? STATUS_GITHUB_EVERY_MS * 4 : STATUS_GITHUB_EVERY_MS;
    const due = (hasGithub || !!bug) && (i.fresh || !i.detailAt || nowMs - i.detailAt > every) && nowMs >= (i.retryAt || 0);

    if (due && reads < STATUS_READS_PER_TICK) {
      reads++;
      try {
        // As the workspace's owner, or for one nobody owns the person the agent pod acts for (multi-user P2.4).
        await personAs(w.owner, () => (bug ? readWorkspaceTicket(bug, i) : readWorkspaceGithub(w, i)));
      } catch (e) {
        // external-services-api not answering yet is waited out: the inputs read last stand,
        // nothing is marked failing, and it is asked again on a near tick (see pollGithubEvents).
        // It makes Jira's reads as well as GitHub's, so a bug's ticket waits the same way.
        if (e?.unavailable && extServices.waiting()) {
          i.retryAt = nowMs + GITHUB_WAIT_RETRY_MS;
        } else {
          i.error = String(e?.message || e).slice(0, 200);
          i.retryAt = nowMs + STATUS_RETRY_MS;
        }
      }
    }
    await refreshLocalInputs(i, w.repo);
    const derived = deriveWorkspaceStatus(w, i, agents[w.name] || 'none', stored, now);

    // Versioned against what was served (versioned-store.mjs): the same rev while nothing moves.
    if (!derived) {
      if (prev) {
        next[w.name] = stampVersion(wsStatus.statuses[w.name], { ...prev, agent: agents[w.name] || 'none', error: i.error || '' }, w.gen, nowMs);
      }
      continue;
    }
    next[w.name] = stampVersion(wsStatus.statuses[w.name], { ...derived.status, error: i.error || '' }, w.gen, nowMs);
    if (derived.write) {
      changes[w.name] = derived.write;
    }
  }
  // A stage under the name of something that is not a workspace - 0.3.687 wrote four, for shares
  // named for an issue - is taken away. Only those names: a workspace that has gone keeps its stage.
  for (const name of others) {
    if (name && stored[name]) {
      changes[name] = null;
    }
  }
  // Inputs of workspaces that are gone go with them.
  for (const name of Object.keys(wsStatus.inputs)) {
    if (!list.some((w) => w.name === name)) {
      delete wsStatus.inputs[name];
    }
  }
  if (Object.keys(changes).length) {
    await writeDerivedStages(changes, stored).catch((e) => console.error('[dev-api] statuses: the stages could not be written:', e.message || e));
  }
  const changed = JSON.stringify(next) !== JSON.stringify(wsStatus.statuses);

  wsStatus.statuses = next;
  if (changed) {
    autoWriteJson(statusPath(), next);
  }
  autoWriteJson(statusInputsPath(), wsStatus.inputs);
  statusPassDone('', changed);
});

/** One workspace now: its pull request read again (a bug's ticket), for a page that has just changed something. */
async function refreshWorkspaceStatus(name) {
  workspaceMoved(name);

  return statusTickNow(name);
}

/**
 * The status tick, run now rather than on its clock, answering one workspace's status. Not on a
 * process that is not deriving: it answers the status it has, and the one deriving reaches the same
 * answer on its own next tick.
 */
async function statusTickNow(name) {
  if (!auto.holder) {
    return { status: wsStatus.statuses[name] || null, refreshed: false };
  }
  // A tick already running took its list before this was asked: wait it out and run one more.
  for (let tries = 0; tries < 20; tries++) {
    if (await workspaceStatusTick() !== false) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }

  return { status: wsStatus.statuses[name] || null, refreshed: !wsStatus.inputs[name]?.fresh };
}

/**
 * What holding a workspace's stage by hand needs to know about it: its kind, as its status says; its
 * derivation now, from the inputs the status was derived from (what the person was looking at when
 * they chose, so a fact read later is one they had not seen); its stored record; its repository. A
 * process that is not deriving reads the inputs and statuses the one deriving keeps on the disk.
 */
async function stageChoiceInputs(name) {
  freshWorkspaceStatuses();
  const status = wsStatus.statuses[name];

  if (!status) {
    return { kind: '' };
  }
  const i = wsStatus.inputs[name] || {};
  const repo = i.repo || DEFAULT_REPO;
  const agent = (await agentsByWorkspace().catch(() => ({})))[name] || status.agent || 'none';
  let stored = wsStatus.stored;

  if (!stored) {
    // Only for what a hold keeps of the record before it (its round, its pull request); the write
    // itself merges onto the store as it is then, so a read that fails here costs nothing more.
    try {
      stored = JSON.parse(await readStagesMap() || '{}') || {};
    } catch {
      stored = {};
    }
  }

  return {
    kind: status.kind || '', derived: ['review', 'fix'].includes(status.kind) ? workspaceWork({ name, repo, identity: i.identity }, i, agent)?.derived || null : null, prev: stored[name] || null, repo,
  };
}

/**
 * PUT /workspaces/<name>/stage: the one write of a stage held by hand (dev-api/stage-writes.mjs). It
 * is merged into the store like the tick's own writes, records its `stage.changed`, then runs the
 * tick without reading GitHub again and answers the status that tick derived.
 */
const stageChoose = stageWriteRouteFor({
  inputs: stageChoiceInputs,
  write:  (records) => writeDerivedStages(records),
  tick:   statusTickNow,
  failure,
});

// ── Resource triggers: watched here, not in a dashboard ────────────────────────────────────
//
// An automation can start when a Kubernetes resource changes: `management.cattle.io.cluster`,
// `pod`, `catalog.cattle.io.app`, with a filter over the resource and an event (created, updated,
// deleted). That used to be a dashboard's poll, through the person's own Rancher session, so it
// stopped when the last page closed. It is a watch here: the type is resolved through the
// apiserver's discovery, listed once, then watched; what was seen is kept on the disk, so a
// restart compares against it and fires for what changed while nothing was looking, rather than
// silently taking the new state as its baseline.
//
// Each change that fires an automation is recorded in the events log (source `kubernetes`), with
// the run it started, so the Events tab shows it like any other.
//
// The first time a trigger looks at a type nothing fires: that look is the baseline, or saving an
// automation that watches pods would open a conversation per pod.

const RESOURCE_WATCH_LIMIT = 4000;
/** How many runs one automation may start from resource changes in RESOURCE_BURST_MS. */
const RESOURCE_BURST = 3;
const RESOURCE_BURST_MS = 20_000;

/** steve type -> { at, path, namespaced } | { at, error }: everyone's, since a type resolves the same for anybody. */
const resourceWatchTypes = new Map();

/**
 * The resource watches of `person` (multi-user phase 3, P3.9): their own, kept with their automations (autoOf), so a
 * change is matched against their automations and runs in their scope, as their schedules do, and one person's tick
 * never stops another's watches. Until phase 3 there was one set, the adopted person's.
 */
function resourceWatchOf(person = partsPerson()) {
  const held = autoOf(person);

  held.resources = held.resources || {
    /** pathKey -> { abort, live, error, since } */
    loops:  new Map(),
    /** Kept on the disk: pathKey -> { id -> { rv, n, ns } }, and triggerKey -> { id -> matched }. */
    seen:   null,
    dirty:  false,
    /** automation -> start times, for the burst limit. */
    starts: new Map(),
  };

  return held.resources;
}

/** The acting person's resource watches (resourceWatchOf), and the types everyone shares. */
const resourceWatch = new Proxy({}, {
  get: (none, key) => (key === 'types' ? resourceWatchTypes : resourceWatchOf()[key]),
  set: (none, key, value) => {
    resourceWatchOf()[key] = value;

    return true;
  },
});

const resourceSeenPath = () => autoPath('resource-watch.json');

function resourceSeen() {
  if (!resourceWatch.seen) {
    const held = autoReadJson(resourceSeenPath(), {}) || {};

    resourceWatch.seen = { paths: held.paths || {}, triggers: held.triggers || {} };
  }

  return resourceWatch.seen;
}

/**
 * A steve type's API path, from the apiserver's discovery: `pod` is core v1's pods,
 * `management.cattle.io.cluster` is that group's preferred version's clusters. Remembered for ten
 * minutes, and a type that does not resolve is remembered as not resolving for as long.
 */
async function resolveResourceType(type) {
  const held = resourceWatch.types.get(type);

  if (held && Date.now() - held.at < 10 * 60_000) {
    return held;
  }
  const answer = await (async() => {
    const dot = type.lastIndexOf('.');
    const group = dot > 0 ? type.slice(0, dot) : '';
    const singular = (dot > 0 ? type.slice(dot + 1) : type).toLowerCase();
    const base = group ? await k8s(`/apis/${ group }`).then((g) => `/apis/${ g.preferredVersion?.groupVersion || g.versions?.[0]?.groupVersion }`) : '/api/v1';
    const list = await k8s(base);
    const found = (list.resources || []).find((r) => !r.name.includes('/') && ((r.singularName || '').toLowerCase() === singular || String(r.kind || '').toLowerCase() === singular));

    if (!found) {
      return { at: Date.now(), error: `${ type } is not a resource this cluster has.` };
    }

    return { at: Date.now(), path: `${ base }/${ found.name }`, base, resource: found.name, namespaced: !!found.namespaced };
  })().catch((e) => ({ at: Date.now(), error: String(e?.message || e) }));

  resourceWatch.types.set(type, answer);

  return answer;
}

/** Where one trigger's resources are listed: cluster-wide, or in its namespace. */
function resourceListPath(t, namespace) {
  return namespace && t.namespaced ? `${ t.base }/namespaces/${ namespace }/${ t.resource }` : t.path;
}

/**
 * A filter, as a function of the resource and the event. The person's own JavaScript from the
 * definition - an expression, or a body when it says `return` - run in a context of its own with
 * a time limit, the way event constraints are (see conditionChecker). A filter that throws
 * matches nothing: a mistake in it should start no runs, not all of them.
 */
function resourceFilter(src) {
  const text = String(src || '').trim();

  if (!text) {
    return () => true;
  }
  const body = /\breturn\b/.test(text) ? text : `return (${ text });`;
  let script;

  try {
    script = new vm.Script(`(function(resource, event, r) {\n${ body }\n})(resource, event, resource)`);
  } catch {
    return () => false;
  }

  return (resource, event) => {
    try {
      return !!script.runInNewContext({ resource: JSON.parse(JSON.stringify(resource)), event }, { timeout: 250 });
    } catch {
      return false;
    }
  };
}

const resourceId = (o) => (o?.metadata?.namespace ? `${ o.metadata.namespace }/${ o.metadata.name }` : String(o?.metadata?.name || ''));

/** The resource triggers of every definition, with what each listens to resolved. */
async function resourceTriggers(defs) {
  const out = [];

  for (const def of defs) {
    for (const [index, t] of triggersOfDef(def).entries()) {
      const spec = t.type === 'resource' ? t.resource : null;

      if (!spec?.type) {
        continue;
      }
      const resolved = await resolveResourceType(spec.type);

      out.push({
        def, spec, key: `${ def.name }#${ index }`, resolved, filter: resourceFilter(spec.filter), pathKey: resolved.path ? resourceListPath(resolved, (spec.namespace || '').trim()) : '',
      });
    }
  }

  return out;
}

/** Start the runs a change calls for, and record it as an event with what it started. */
function fireResourceChange(trigger, change, resource) {
  const { def, spec } = trigger;
  const id = resourceId(resource) || change.id;
  const now = new Date().toISOString();
  const event = makeEvent({
    source:  'kubernetes',
    name:    `${ spec.type }.${ change.event }`,
    at:      now,
    subject: id,
    title:   `${ spec.type } ${ id } ${ change.event }`,
    payload: {
      type: spec.type, event: change.event, name: resource?.metadata?.name || '', namespace: resource?.metadata?.namespace || '', resource: trimResource(resource),
    },
    key: `${ spec.type }|${ id }|${ resource?.metadata?.resourceVersion || now }|${ change.event }|${ def.name }`,
  });
  const recent = (resourceWatch.starts.get(def.name) || []).filter((at) => Date.now() - at < RESOURCE_BURST_MS);
  const match = { automation: def.name, outcome: 'run', reason: '' };

  if (def.enabled === false) {
    match.outcome = 'disabled';
    match.reason = 'The automation is disabled.';
  } else if (recent.length >= RESOURCE_BURST) {
    // Said rather than swallowed: a filter that matches forty things at once is one to narrow.
    match.outcome = 'throttled';
    match.reason = `${ RESOURCE_BURST } runs had already started from changes in the last ${ RESOURCE_BURST_MS / 1000 } seconds.`;
  }
  event.matches = [match];
  const context = {
    type: spec.type, event: change.event, name: event.payload.name, namespace: event.payload.namespace,
  };
  let run = null;

  if (match.outcome === 'run') {
    run = newAutoRun(def, 'resource', event, context);
    match.runId = run.id;
    recent.push(Date.now());
    resourceWatch.starts.set(def.name, recent);
  }
  autoAppend([event]);
  if (run) {
    startAutoRun(def, run, event, context).catch(() => {});
  }
}

/** What of a resource an event carries: enough to read, not a whole Secret or a huge status. */
function trimResource(o) {
  if (!o) {
    return null;
  }
  const text = JSON.stringify({
    apiVersion: o.apiVersion, kind: o.kind, metadata: { name: o.metadata?.name, namespace: o.metadata?.namespace, labels: o.metadata?.labels, uid: o.metadata?.uid }, spec: o.spec, status: o.status,
  });

  return text.length > 16_000 ? { kind: o.kind, metadata: { name: o.metadata?.name, namespace: o.metadata?.namespace }, truncated: true } : JSON.parse(text);
}

/**
 * One change to one resource, put to every trigger watching its path. `edge` is the difference
 * between "while it matches" and "when it starts matching": a resource that already matched is
 * not fired for again until it has stopped.
 */
function resourceChanged(pathKey, change, resource) {
  const seen = resourceSeen();

  for (const trigger of resourceWatch.loops.get(pathKey)?.triggers || []) {
    const matched = seen.triggers[trigger.key] = seen.triggers[trigger.key] || {};
    const was = matched[change.id];
    const filter = trigger.filter;
    const now = change.event !== 'deleted' && filter(resource, change.event);
    const listens = trigger.spec.event === 'any' || !trigger.spec.event || trigger.spec.event === change.event;

    if (change.event === 'deleted') {
      delete matched[change.id];
      if (listens && filter(resource, 'deleted')) {
        fireResourceChange(trigger, change, resource);
      }
      continue;
    }
    matched[change.id] = now;
    if (listens && now && !(trigger.spec.edge && was)) {
      fireResourceChange(trigger, change, resource);
    }
  }
  resourceWatch.dirty = true;
}

/** A trigger that has never looked at its path takes what is there as its baseline, quietly. */
function baselineTriggers(pathKey, objects) {
  const seen = resourceSeen();

  for (const trigger of resourceWatch.loops.get(pathKey)?.triggers || []) {
    if (seen.triggers[trigger.key]) {
      continue;
    }
    const filter = trigger.filter;

    seen.triggers[trigger.key] = Object.fromEntries([...objects.entries()].map(([id, o]) => [id, filter(o, 'updated')]));
    resourceWatch.dirty = true;
  }
}

/**
 * One path, listed then watched, for as long as a trigger wants it. A list is compared with what
 * was seen before it - the last list, or the disk's after a restart - so what changed while the
 * watch was down still fires; the first list of a path is its baseline.
 */
async function watchResourcePath(pathKey, loop) {
  let wait = 1_000;

  while (!loop.abort.signal.aborted) {
    try {
      const list = await k8s(`${ pathKey }?limit=${ RESOURCE_WATCH_LIMIT }`);
      const objects = new Map((list.items || []).map((o) => [resourceId(o), o]));
      const seen = resourceSeen();
      const before = seen.paths[pathKey];
      const now = Object.fromEntries([...objects.entries()].map(([id, o]) => [id, { rv: o.metadata?.resourceVersion || '', n: o.metadata?.name, ns: o.metadata?.namespace }]));

      if (before) {
        for (const [id, o] of objects) {
          if (!before[id]) {
            resourceChanged(pathKey, { id, event: 'created' }, o);
          } else if (before[id].rv !== now[id].rv) {
            resourceChanged(pathKey, { id, event: 'updated' }, o);
          }
        }
        for (const [id, was] of Object.entries(before)) {
          if (!objects.has(id)) {
            resourceChanged(pathKey, { id, event: 'deleted' }, { metadata: { name: was.n, namespace: was.ns } });
          }
        }
      }
      baselineTriggers(pathKey, objects);
      seen.paths[pathKey] = now;
      resourceWatch.dirty = true;
      loop.live = true;
      loop.error = '';
      loop.since = new Date().toISOString();
      wait = 1_000;

      const response = await fetch(`${ ROOT }${ pathKey }?watch=1&timeoutSeconds=900&resourceVersion=${ list.metadata?.resourceVersion || '' }`, {
        headers: { authorization: `Bearer ${ saToken() }` }, signal: loop.abort.signal,
      });

      if (!response.ok || !response.body) {
        throw new Error(`the watch answered ${ response.status }`);
      }
      const decoder = new TextDecoder();
      const reader = response.body.getReader();
      let buffer = '';

      for (;;) {
        const { done, value } = await reader.read();

        if (done) {
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        let nl;

        while ((nl = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, nl);

          buffer = buffer.slice(nl + 1);
          let change;

          try {
            change = JSON.parse(line);
          } catch {
            continue;
          }
          if (change.type === 'ERROR') {
            throw new Error(change.object?.message || 'the watch expired');
          }
          const o = change.object;
          const id = resourceId(o);

          if (!id || change.type === 'BOOKMARK') {
            continue;
          }
          const paths = seen.paths[pathKey] = seen.paths[pathKey] || {};
          const event = change.type === 'ADDED' ? 'created' : change.type === 'DELETED' ? 'deleted' : 'updated';

          // An ADDED for something already seen at this version is the watch restating it.
          if (event === 'created' && paths[id]?.rv === o.metadata?.resourceVersion) {
            continue;
          }
          if (event === 'deleted') {
            delete paths[id];
          } else {
            paths[id] = { rv: o.metadata?.resourceVersion || '', n: o.metadata?.name, ns: o.metadata?.namespace };
          }
          resourceChanged(pathKey, { id, event }, o);
        }
      }
    } catch (e) {
      if (loop.abort.signal.aborted) {
        break;
      }
      loop.error = String(e?.message || e).slice(0, 200);
      wait = Math.min(60_000, wait * 2);
    }
    loop.live = false;
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
}

/** The watches every resource trigger wants: started, kept, and stopped when nothing wants them. */
async function resourceTick(defs) {
  // The acting person's watches, for their own automations (P3.9; resourceWatchOf).
  const triggers = await resourceTriggers(defs);
  const wanted = new Map();

  for (const t of triggers.filter((x) => x.pathKey)) {
    wanted.set(t.pathKey, [...(wanted.get(t.pathKey) || []), t]);
  }
  for (const [pathKey, loop] of resourceWatch.loops) {
    if (!wanted.has(pathKey)) {
      loop.abort.abort();
      resourceWatch.loops.delete(pathKey);
    }
  }
  for (const [pathKey, list] of wanted) {
    const loop = resourceWatch.loops.get(pathKey);

    if (loop) {
      loop.triggers = list;
      continue;
    }
    const fresh = {
      abort: new AbortController(), triggers: list, live: false, error: '', since: '',
    };

    resourceWatch.loops.set(pathKey, fresh);
    watchResourcePath(pathKey, fresh).catch(() => {});
  }
  // A trigger whose automation is gone, or that watches something else now, forgets what it saw.
  const seen = resourceSeen();
  const keys = new Set(triggers.map((t) => t.key));

  for (const key of Object.keys(seen.triggers)) {
    if (!keys.has(key)) {
      delete seen.triggers[key];
      resourceWatch.dirty = true;
    }
  }
  for (const key of Object.keys(seen.paths)) {
    if (!wanted.has(key)) {
      delete seen.paths[key];
      resourceWatch.dirty = true;
    }
  }
  if (resourceWatch.dirty) {
    resourceWatch.dirty = false;
    autoWriteJson(resourceSeenPath(), seen);
  }
  auto.state.status.resources = {
    watches: [...resourceWatch.loops.entries()].map(([path, l]) => ({
      path, live: l.live, error: l.error, since: l.since, automations: [...new Set(l.triggers.map((t) => t.def.name))],
    })),
    unresolved: triggers.filter((t) => !t.pathKey).map((t) => ({ automation: t.def.name, type: t.spec.type, error: t.resolved.error })),
  };
}

/** A process giving up the lease stops its watches; the next holder starts its own. */
function stopResourceWatches() {
  for (const loop of resourceWatch.loops.values()) {
    loop.abort.abort();
  }
  resourceWatch.loops.clear();
  resourceWatch.seen = null;
}

/** Everyone's watches stopped, whoever is acting: the lease is the process's, and the watches are each person's. */
function stopEveryResourceWatch() {
  for (const held of autoPeople.values()) {
    for (const loop of held.resources?.loops?.values() || []) {
      loop.abort.abort();
    }
    if (held.resources) {
      held.resources.loops.clear();
      held.resources.seen = null;
    }
  }
}

// ── Workspaces: the one service that makes them, starts work in them, prepares and removes them ──
//
// Everything that makes a workspace, starts a conversation in one with its first message, starts or
// stops one, or deletes one, comes here: the dashboard's buttons, the automations, an agent's
// `POST /workspaces`. See workspace-setup.mjs for why there is one path, and what a setup is.
//
// `POST /workspaces` answers once the Installation exists and the conversation is registered with
// its message queued - a second or two - and the rest is a setup, carried through here whether or
// not anything is still listening: the Bundle rendered (../render-core.mjs, what the Apps Plus
// model renders with on save), the namespace given what the product adds beside the App's objects,
// the pod woken and waited for until it has cloned and installed, the pod prepared
// (../workspace-provision.mjs's scripts, what workspace-tools.ts used to run from the page), the
// conversation's pane started in the agent pod, and its first message seen taken - typed in, if
// the pane started without reading its queue. Each step can be run again, so a setup stopped by a
// restart, or retried after a failure, picks up at the step it was on. The record is on the shared
// disk, and pushed to every page watching `/workspaces/setup` or `/workspaces/{name}/setup`.
//
// The one thing only a dashboard has is a session to mint a Rancher token with. A workspace keeps a
// token that works; a new one is given one of the person's own that already works, from another
// of their workspaces; failing both, the setup waits (`needs: 'rancher-token'`), and the one dashboard
// that claims the mint (POST /workspaces/{name}/rancher-token/claim, step 11) mints one and hands it
// over (POST /workspaces/{name}/rancher-token).

const WS_TERMINAL_MAP = 'dev-terminal';
/** The agent pod's ConfigMap in AGENT_NAMESPACE: its seed, which the page writes on each release, holds WS_TERMINAL_FILES. */
const AGENT_SEED_MAP = 'agent';
const WS_TERMINAL_FILES = ['shell.sh', 'terminal-tools.sh', 'claude-session.sh', 'claude-credentials.mjs', 'claude-defaults.mjs', 'tmux.conf', 'session-claude.md', 'dev-proof'];
/** How long a pod is given to come up, clone and install, in one attempt. */
const WS_POD_WAIT_MS = 20 * 60_000;
const WS_EXEC_MS = 180_000;
/** How long a pull request's checkout is waited for: a clone still landing reads as pending too. */
const WS_CHECKOUT_TRIES = 5;
const WS_CHECKOUT_RETRY_MS = 15_000;
const FLEET_CLUSTERS = '/apis/fleet.cattle.io/v1alpha1/clusters';
const DEV_API_FOR_PODS = `http://dev-api.${ NAMESPACE }.svc:${ PORT }`;
const WS_SETUP_DIR = path.join(WORKSPACES_ROOT, '.workspace-setup');
const WS_SETUP_TICK_MS = 5_000;
/** Setups carried at once by the tick. A request from a page is started whatever this says. */
const WS_SETUP_CONCURRENCY = 4;
/** A token a dashboard handed over is used for this long, then forgotten. */
const WS_TOKEN_KEEP_MS = 10 * 60_000;

/**
 * What a conversation nothing has been said in is called: openConversation's name for the same thing.
 * A workspace an automation makes for a pull request whose author is off the team gets one of
 * these, not a `Review #<n>` - an open conversation of that name is one a later review leaves alone.
 */
const QUIET_CONVERSATION_TITLE = 'Conversation';

/** How long an automation's route waits for its setup to settle before answering that it is still going. */
const WS_AUTOMATION_WAIT_MS = 8 * 60_000;

/** A step that cannot go on until a dashboard gives it something: a Rancher token. */
class NeedsDashboard extends Error {}

/** A failure no retry could change: the setup stops at once. */
function finalFailure(message) {
  const error = new Error(message);

  error.final = true;

  return error;
}

const wsSetup = {
  /** name -> its setup record, as on the disk. */
  records: new Map(),
  /** name -> the mtime of its file when last read or written here. */
  mtimes:  new Map(),
  /** name -> the run carrying it, while one is. */
  running: new Map(),
  /** Names asked for again while a run was going: run once more when it ends. */
  again:   new Set(),
  /** name -> { token, at }: a Rancher token a dashboard minted for it. Never written down. */
  tokens:  new Map(),
  /** name -> the tail of the requests for it, one at a time. */
  locks:   new Map(),
  /** name -> what its pod was last fully prepared for, so a page opening it does not redo it. */
  prepared: new Map(),
  /** name -> when a token a dashboard handed over did not work: not asked for again for an hour. */
  tokenFailed: new Map(),
};

function wsSetupFile(name) {
  return path.join(WS_SETUP_DIR, `${ name }.json`);
}

/** Read what the disk has that this process does not: another replica's writes, or a boot. */
function wsSetupLoad() {
  let entries;

  try {
    entries = fs.readdirSync(WS_SETUP_DIR);
  } catch {
    return;
  }
  const seen = new Set();

  for (const entry of entries) {
    const name = entry.endsWith('.json') ? entry.slice(0, -5) : '';

    if (!WORKSPACE_NAME.test(name)) {
      continue;
    }
    seen.add(name);
    if (wsSetup.running.has(name)) {
      continue;
    }
    try {
      const at = fs.statSync(wsSetupFile(name)).mtimeMs;

      if (wsSetup.mtimes.get(name) === at && wsSetup.records.has(name)) {
        continue;
      }
      const record = JSON.parse(fs.readFileSync(wsSetupFile(name), 'utf8'));

      // The directory is on the node's shared disk, so what is read back is checked before an id
      // goes anywhere near a shell: a conversation that is not one is dropped.
      if (record && Array.isArray(record.conversations)) {
        record.conversations = record.conversations.filter((c) => CONVERSATION_ID.test(String(c?.id || '')) && ['', 'agy'].includes(c.cli || ''));
      }
      if (record?.name === name && SETUP_STEPS.includes(record.step)) {
        wsSetup.records.set(name, record);
        wsSetup.mtimes.set(name, at);
      }
    } catch { /* half-written by another replica: next tick */ }
  }
  for (const name of [...wsSetup.records.keys()]) {
    if (!seen.has(name) && !wsSetup.running.has(name)) {
      wsSetup.records.delete(name);
      wsSetup.mtimes.delete(name);
    }
  }
}

function wsSetupPublish(name) {
  hubPublish((p) => p === '/workspaces/setup' || p === `/workspaces/${ name }/setup`);
}

function wsSetupSave(record) {
  wsSetup.records.set(record.name, record);
  try {
    fs.mkdirSync(WS_SETUP_DIR, { recursive: true });
    const file = wsSetupFile(record.name);
    const tmp = `${ file }.${ process.pid }.tmp`;

    fs.writeFileSync(tmp, JSON.stringify(record));
    fs.renameSync(tmp, file);
    wsSetup.mtimes.set(record.name, fs.statSync(file).mtimeMs);
  } catch (e) {
    console.error(`[dev-api] workspace setup ${ record.name }: could not be saved:`, e.message || e);
  }
  wsSetupPublish(record.name);
}

function wsSetupForget(name) {
  wsSetup.records.delete(name);
  wsSetup.mtimes.delete(name);
  try {
    fs.rmSync(wsSetupFile(name), { force: true });
  } catch { /* gone already */ }
  wsSetupPublish(name);
}

/** One request at a time per workspace: two presses of one button make one conversation. */
function wsLocked(name, fn) {
  const before = wsSetup.locks.get(name) || Promise.resolve();
  const mine = before.catch(() => {}).then(fn);
  const tail = mine.catch(() => {});

  wsSetup.locks.set(name, tail);
  tail.then(() => {
    if (wsSetup.locks.get(name) === tail) {
      wsSetup.locks.delete(name);
    }
  });

  return mine;
}

// -- The agent pod: conversations, their queues and their panes ------------------------------

/*
 * A conversation's lifecycle is agents-api's (refactor step A4): it makes one, names it, ends it,
 * stages its context, queues its first message and marks who started it, and says whether its pane
 * is running, as `POST /conversations/<verb>` and `GET /conversations/pane` (seed/agent/state-api.mjs).
 * Each runs the sessions.sh verb this file ran by exec, as the same user, and agents-api takes them
 * one at a time per conversation. A route the service does not serve is replaced once (the
 * supervised restart, agents-api.mjs) and is then a 503 that says so: none of these is done by exec
 * any more, and since step A5a nor is the pane itself: starting it (shell.sh) and typing into it
 * (pane-send.mjs) are agents-api's `POST /conversations/start` and `/conversations/type`.
 */

/**
 * One of agents-api's lifecycle writes: the body of its answer, or a thrown error with its status.
 * `opts.timeoutMs` for the one write that can take longer than the client's bound: a fork's copy.
 */
function agentsApiWrite(path, payload, opts) {
  return agentsApiHere().write(path, payload, opts);
}

/**
 * A new conversation, its id allocated in the agent pod and its title written: `{ id, title }`. With
 * `launch` (launchOfAsk) what its CLI starts with goes beside it, for every start of its pane; one that
 * could not be written leaves the CLI's own defaults, which is said and is not a reason to fail.
 */
async function newConversation({
  workspace = '', location = '', title = '', launch = null, own = '',
} = {}) {
  // `private` only when asked: an agents-api from before it ignores the field, which the id below catches.
  const made = await agentsApiWrite('/conversations/new', {
    workspace, location, title, ...(own ? { private: own } : {}),
  });

  if (!CONVERSATION_ID.test(String(made?.id || ''))) {
    throw new Error(`The agent pod answered "${ String(made?.id || '').slice(0, 80) }" when asked for a conversation.`);
  }
  if (own && !privateWorkspaceOwnsId(own, made.id)) {
    await endHeldConversation(made.id).catch(() => false);
    throw failure(503, `The agent pod made ${ made.id } for private workspace ${ own }: its agents-api is older than this Workbench, so ask again once it has been replaced.`);
  }
  if (made.error) {
    console.error(`[dev-api] conversation ${ made.id }: ${ made.error }`);
  }
  // Only one that says something: claude on its own settings is what a pane with no launch starts as.
  if (launch && (launch.cli === 'agy' || launch.model || launch.effort || launch.mode)) {
    await agentsApiWrite('/conversations/launch', { id: made.id, ...launch })
      .catch((e) => console.error(`[dev-api] conversation ${ made.id }: what it starts with was not written: ${ e.message || e }`));
  }

  return { id: made.id, title: made.title || '' };
}

/**
 * A workspace's conversations, oldest first, as sessions.sh lists them: [{ id, title }].
 *
 * A message is routed by title, and these are the titles the page shows (sessions.sh's: a rename,
 * else claude's own for a drawer conversation only), where agents-api's `/conversations` gives a
 * workspace's conversations claude's titles as well. And it must include one made a moment ago by
 * the request before this one, so it is a list read after this ask (`/project-sessions/now`), never
 * the cached `/project-sessions`.
 */
async function conversationsIn(workspace) {
  const own = new RegExp(`^p-${ workspace }(_[a-z0-9-]+)?-\\d+$`);
  const listed = await agentsApi(`/project-sessions/now?project=${ encodeURIComponent(workspace) }`);

  if (!listed?.ok) {
    throw new Error(`${ workspace }'s conversations could not be listed: ${ listed?.error || 'agents-api did not say why' }.`);
  }

  return String(listed.text || '').split('\n')
    .map((line) => line.split('\t'))
    .filter(([id]) => CONVERSATION_ID.test(id || '') && own.test(id))
    .map(([id, title]) => ({ id, title: String(title || '').trim() }));
}

function inAgent(pod, argv, timeoutMs = 30_000) {
  return podExec(pod.metadata.namespace, pod.metadata.name, AGENT_CONTAINER, argv, timeoutMs).then(String);
}

/**
 * What agents-api says about a conversation's pane: `{ alive, agent, queued }` - whether its tmux
 * session is running, whether the agent is what is running in it rather than the shell it drops to,
 * and whether a message is still waiting for it to start. Throws when it cannot say.
 */
async function paneOf(id) {
  if (!CONVERSATION_ID.test(id)) {
    throw new Error(`"${ String(id).slice(0, 60) }" is not a conversation id.`);
  }
  const pane = await agentsApi(`/conversations/pane?id=${ encodeURIComponent(id) }`);

  if (!pane?.ok) {
    throw new Error(`Whether ${ id }'s pane is running could not be told: ${ pane?.error || 'agents-api did not say why' }.`);
  }

  return { alive: !!pane.alive, agent: !!pane.agent, queued: !!pane.queued };
}

/** Whether a conversation's pane is running: a tmux session is what a person is attached to. */
async function paneAlive(id) {
  return (await paneOf(id)).alive;
}

/** Context the agent is given with the first thing said, and the chat does not draw (chat-hook.mjs). */
async function stageContext(id, text) {
  const staged = await agentsApiWrite('/conversations/context', { id, text });

  if (!staged?.ok) {
    throw new Error('The conversation\'s context could not be written into the agent pod.');
  }
}

/**
 * A message for the conversation's pane to open with: claude-session.sh hands what is queued to
 * claude when the pane starts. Appended after anything already waiting, so a second message sent
 * before the pane starts is said after the first rather than instead of it; the answer is all that
 * is waiting now, which is what to type in if the pane started without reading it.
 */
async function queueFirstMessage(id, text) {
  const queued = await agentsApiWrite('/conversations/queue', { id, text });

  if (!queued?.ok) {
    throw new Error('The first message could not be queued in the agent pod.');
  }

  return typeof queued.queued === 'string' && queued.queued ? queued.queued : text;
}

/**
 * What was typed into a pane instead of waiting for it, out of its queue so a restart does not say
 * it again. Only that: a message queued after it stays waiting.
 */
async function unqueueMessage(id, text) {
  await agentsApiWrite('/conversations/unqueue', { id, text });
}

/** Who started a conversation, `panel` or `api`, beside it in the agent pod (markSessionOrigin in agent.ts). */
async function markOrigin(id, by) {
  const marked = await agentsApiWrite('/conversations/origin', { id, by });

  if (!marked?.ok) {
    throw new Error(`Who started ${ id } could not be written into the agent pod.`);
  }
}

/** What each end of pane-send.mjs's script means, said the way a page shows it, in plain words. agents-api says the word. */
const PANE_SEND_FAILURE = {
  NOAGENT:  'its agent isn\'t running, so nothing was sent',
  NOBUFFER: 'the message couldn\'t be handed to the agent',
  NOPANE:   'it stopped while the message was being sent',
  STUCK:    'the message is still in the agent\'s message box, unsent',
  NOTTYPED: 'the agent didn\'t take the message; it may have been tidying up the conversation',
};

/**
 * Type a message into a running pane, the way a person would: agents-api's `/conversations/type`,
 * which runs pane-send.mjs's script and answers with its last word - SENT, or NOAGENT (the pane is at
 * the shell the agent drops to, which would run the message), NOPANE, NOBUFFER, STUCK or NOTTYPED.
 * One request: whether the agent is in the pane is asked inside that script, not by a read first.
 * `patient` is for a caller nobody is waiting on: see paneWrite.
 */
async function typeIntoPane(id, text, { patient = false } = {}) {
  if (!CONVERSATION_ID.test(id)) {
    throw new Error(`"${ String(id).slice(0, 60) }" is not a conversation id.`);
  }
  const typed = await paneWrite('/conversations/type', { id, text }, {}, patient);

  return String(typed?.said || '');
}

/**
 * One of agents-api's pane writes. `patient` is for a caller nobody is waiting on - a workspace's
 * setup, an automation - which waits out the window after a rollout in which the running service
 * does not serve the route yet (agentsApiClient.patiently, two minutes at most) rather than failing
 * a run that nobody would see fail until they went to look. A page's call is not patient: a person is
 * waiting on it, and is told at once, with the 503 that says why.
 */
function paneWrite(route, payload, opts, patient) {
  const write = () => agentsApiWrite(route, payload, opts);

  return patient ? agentsApiHere().patiently(route, write) : write();
}

/**
 * How long dev-api waits for a pane to start: agents-api's own bound on `shell.sh start` (50 s, the
 * exec's 60 less the answer's way back) and its request timeout behind that.
 */
const PANE_START_WAIT_MS = 60_000;

/**
 * The status a pane that did not start is answered with: 503 when agents-api said the pod is still installing the
 * pane's tools (shell.sh's start gave up waiting on the one install, which carries on: lap 6's T1), for the page to wait
 * out and start again; else 502.
 */
function paneStartStatus(e) {
  return e?.upstream === 503 && /still being installed/.test(String(e?.message || '')) ? 503 : 502;
}

/**
 * A conversation's pane, started detached in the workspace's checkout with its commands tunnelled
 * into the workspace's pod: claude reads what is queued. agents-api's `/conversations/start`, which
 * runs `shell.sh` with the arguments this exec'd it with; the places are derived from the id there,
 * so the workspace is checked to be the id's here. `patient` for the setup: see paneWrite.
 */
async function wsStartPane(workspace, id, cli = '', { patient = false } = {}) {
  if (!CONVERSATION_ID.test(id) || !['', 'agy'].includes(cli) || conversationProject(id) !== workspace) {
    throw new Error(`"${ String(id).slice(0, 60) }" is not a conversation to start.`);
  }
  await paneWrite('/conversations/start', { id, cli }, { timeoutMs: PANE_START_WAIT_MS }, patient);
}

/** Whether a queued first message has been read: taken, waiting (still queued) or nopane. */
async function firstMessageState(id) {
  const pane = await paneOf(id);

  return !pane.alive ? 'nopane' : pane.queued ? 'waiting' : 'taken';
}

/**
 * The conversation a message goes to: found, or registered, with the message queued or typed.
 *
 * Found by id, by title, or - `find: 'any'` - as the workspace's newest; registered when none is
 * found (or `find: 'none'`). A found one whose pane is running is typed into (`open: 'send'`), left
 * alone (`'leave'`) or stepped round with a new one (`'new'`). A running one waiting on the person's
 * answer is never typed into: the message would land as the answer.
 */
async function wsConversation(workspace, message) {
  const listed = message.find === 'none' && !message.conversation ? [] : await conversationsIn(workspace);
  let chosen = null;

  if (message.conversation) {
    chosen = listed.find((c) => c.id === message.conversation);
    if (!chosen) {
      throw failure(404, `${ workspace } has no conversation ${ message.conversation }.`);
    }
  } else if (message.find !== 'none') {
    const own = listed.filter((c) => !isDiscussion(c.title));

    // `any`: the one of that title, else the workspace's own work on this pull request - a Fix, a
    // Review, a Feedback - else its newest (conversation-pick.mjs, what the rail's buttons pick).
    chosen = (message.title && listed.find((c) => c.title === message.title)) || (message.find === 'any' ? pickConversation(own, { pr: message.pr || 0 }) : null) || null;
  }

  /*
   * The one a new conversation would be - `newTitle`, "Review #9: new commits" - when there is one
   * already: two conversations of one title in a workspace are the same conversation twice. Looked
   * for when the conversation asked for is not there (a review closed since), and when an open one
   * is stepped round (`open: 'new'`). lte-pr-1255 got two "Review #1255: new commits" from one push
   * and one re-request arriving in the same poll: its review had been closed, so each request made
   * the beside-conversation, and neither looked for the other's.
   */
  const beside = (exclude) => (message.newTitle && message.find !== 'none' && !message.conversation
    ? listed.find((c) => c.title === message.newTitle && c.id !== exclude) || null
    : null);
  let stepped = false;

  if (!chosen) {
    chosen = beside('');
    stepped = !!chosen;
  } else if (message.open === 'new' && await paneAlive(chosen.id)) {
    chosen = beside(chosen.id);
    stepped = true;
  }

  if (chosen && await paneAlive(chosen.id)) {
    const title = chosen.title || chosen.id;

    if (message.open === 'leave' && !stepped) {
      return { ...chosen, reused: true, delivery: 'left' };
    }
    // Typed into: the conversation asked for, with `open: 'send'`, or the one beside it that a
    // new one would only have duplicated.
    if (message.open === 'send' || stepped) {
      if (!message.prompt) {
        return { ...chosen, reused: true, delivery: 'none' };
      }
      const state = (await conversationDoc(true).catch(() => null))?.items?.[chosen.id]?.state || '';

      if (state === 'input') {
        throw failure(409, `${ title } is waiting on your answer, so nothing was typed into it. Answer it first, then ask again.`);
      }
      if (message.context) {
        await stageContext(chosen.id, message.context);
      }
      /*
       * Not typed while agents-api does not serve typing yet - the window after a rollout, before the
       * kubelet has synced its seed - but queued below, as for a pane that stopped: the setup types it
       * in once it is seen waiting (WS_STEPS.delivered), and waits out that window, where this request,
       * which an automation's run is waiting on, would only have failed.
       */
      const said = await typeIntoPane(chosen.id, message.prompt).catch((e) => (e?.notYet === 'lacking' ? 'NOTYET' : Promise.reject(e)));

      if (said === 'SENT') {
        return { ...chosen, reused: true, delivery: 'typed' };
      }
      if (said !== 'NOPANE' && said !== 'NOTYET') {
        throw new Error(`The message could not be sent to ${ title }: ${ PANE_SEND_FAILURE[said] || said || 'the agent did not answer' }.`);
      }
      // It stopped as it was typed into, or cannot be typed into yet: queued below, and started or typed in by the setup.
    } else {
      chosen = null;
    }
  }

  /*
   * Queued, after anything already waiting for it: `queued` is the whole of what its pane will open
   * with, which the setup types in if the pane starts without reading it (WS_STEPS.delivered).
   */
  if (chosen) {
    if (message.context) {
      await stageContext(chosen.id, message.context);
    }
    const queued = message.prompt ? await queueFirstMessage(chosen.id, message.prompt) : '';

    return {
      ...chosen, reused: true, delivery: message.prompt ? 'queued' : 'none', ...(queued ? { queued } : {}),
    };
  }

  // Made and named in one request: agents-api allocates the id and writes the title.
  const launch = await launchOfAsk(message.cli, message.launch);
  const { id, title } = await newConversation({
    workspace, location: locationSlug(message.from), title: message.newTitle || message.title || '', launch,
  });

  if (message.context) {
    await stageContext(id, message.context);
  }
  const queued = message.prompt ? await queueFirstMessage(id, message.prompt) : '';

  return {
    id, title, ...(launch.cli ? { cli: launch.cli } : {}), reused: false, delivery: message.prompt ? 'queued' : 'none', ...(queued ? { queued } : {}),
  };
}

// -- A conversation's lifecycle, for the page (refactor step A4b) ---------------------------
//
// What the routes beside `/conversations` do (POST /conversations, PATCH and DELETE
// /conversations/{id}, and its queue, context, start, fork and screen). The page did each of these
// by exec in the agent pod until A4b. Each is one of the helpers above, the ones dev-api's own
// workspace service uses - agents-api's routes, and nothing else - so the page and dev-api change a
// conversation the same way. Starting a pane joined them in step A5a.

/** A fork's copy: a transcript can be tens of megabytes. Over agents-api's own bound for it, so its answer arrives. */
const CONVERSATION_FORK_MS = 150_000;

/**
 * The document moved now, after a write from the page, rather than at the next listing: the one
 * conversation read after the write, or for an end the whole list, since a conversation that has
 * gone has nothing of its own left to read. Not waited for, as the hook's doorbell is not. Only the
 * writes the document shows - a conversation made, renamed, ended or started - ring: a queued
 * message or a staged context changes nothing in it.
 */
function conversationsRing(id, { ended = false } = {}) {
  const pod = listingPodOf(partsPerson());

  listingTick(ended ? { fresh: true, pod } : { read: false, one: id, pod })
    .catch((e) => console.error('[dev-api] conversation listing failed:', e.message || e));
}

/**
 * agents-api's list of the conversation's workspace, read again before a write answers.
 *
 * The page re-reads that list (`/agents-api/project-sessions`) the moment a create, rename, end or
 * fork comes back, and agents-api answers it from a cache up to two and a half seconds old - so,
 * measured on 0.3.768, a renamed tab kept its old name and an ended one stayed on the strip until the
 * rail's next tick, each re-read showing the list from before the write. `/project-sessions/now`
 * runs the list after this request and puts the answer in that same cache. Awaited, since the point
 * is to be done before the page asks; a failure only leaves the page the cached list it would have
 * had anyway. A drawer conversation has no workspace list to freshen.
 */
async function conversationsListFresh(id) {
  const workspace = conversationProject(id);

  if (workspace) {
    await agentsApi(`/project-sessions/now?project=${ encodeURIComponent(workspace) }`).catch(() => null);
  }
}

/** The CLI a request names, checked: '' leaves it to the pane's own record, which says claude when it has none. */
function conversationCli(body) {
  const cli = body?.cli == null ? '' : String(body.cli);

  if (!['', 'claude', 'agy'].includes(cli)) {
    throw failure(400, '"cli" is "", "claude" or "agy".');
  }

  return cli;
}

/**
 * A conversation's pane, started detached, so its agent begins without anybody attached: a
 * workspace's in that workspace's checkout with its commands tunnelled into the workspace's pod
 * (wsStartPane), the drawer's in the directory every drawer conversation shares. `cli` is the
 * program to hold one that has never run; '' leaves it to the pane's own record. `patient` for an
 * automation's: see paneWrite.
 */
async function conversationPaneStart(id, cli = '', { patient = false } = {}) {
  const workspace = conversationProject(id);

  if (workspace) {
    await wsStartPane(workspace, id, cli === 'agy' ? 'agy' : '', { patient });

    return;
  }
  if (!CONVERSATION_ID.test(id) || !['', 'claude', 'agy'].includes(cli)) {
    throw new Error(`"${ String(id).slice(0, 60) }" is not a conversation to start.`);
  }
  // agents-api leaves shell.sh's tunnel argument empty for the drawer's, which have none.
  await paneWrite('/conversations/start', { id, cli }, { timeoutMs: PANE_START_WAIT_MS }, patient);
}

/**
 * A workspace made as ready as it can be now for a pane the page is starting in it: started if it
 * was stopped, and prepared if its pod is up (free when it was lately). The pod is not waited for,
 * and nothing here stops the pane starting - the strip's + always started it regardless, and a
 * workspace still coming up is prepared by whatever opens it next. Says whether it was prepared.
 */
async function conversationPrepare(workspace) {
  const target = await wsPodReady(workspace, () => {}, 0).catch(() => null);

  if (!target) {
    return false;
  }

  return wsPrepareOnce(target, workspace, {}, () => {}, { strict: false }).then(() => true, (e) => {
    console.error(`[dev-api] workspace ${ workspace }: not prepared for a new pane: ${ e.message || e }`);

    return false;
  });
}

/**
 * `POST /conversations`: a new conversation, a workspace's or the drawer's, with what the page's
 * buttons give one, and its pane started when asked (see conversationRequest).
 *
 * agents-api allocates the id and writes the title; the context is staged and the first message
 * queued, appended after anything already waiting; who started a drawer conversation is marked. One
 * made and then refused its context or its message is ended again, so that asking again makes one
 * conversation and not two. One whose pane would not start is kept - it is there, with what it was
 * given, and opening it starts it - and the error says so.
 */
async function conversationCreate(body, req) {
  const ask = conversationRequest(body);
  // A private workspace's (P3.10, plan 2.9): in the caller's own pod, in its tree there, and theirs alone.
  const own = ask.private || '';

  if (ask.workspace && wsDeletingNames().has(ask.workspace)) {
    throw failure(409, `${ ask.workspace } is being deleted, so nothing is started in it.`);
  }
  // Whose it is, stamped on its row (2.6). Until phase 6 nobody starts one in a workspace that is somebody else's, so
  // a workspace's row is its workspace owner's (pm S12); one nobody owns (lte-live, rancher-master) is its starter's.
  const person = req ? await personOf(req) : null;
  const names = new Set([person?.owner, ...(person?.names || [])].filter(Boolean));

  if (own) {
    if (!person?.owner) {
      throw failure(403, 'A private workspace is a person\'s own, and this caller is nobody\'s.');
    }
    await privateOwn(person, own);
  }
  if (ask.workspace && req) {
    const instance = await installationNamed(ask.workspace);
    const owner = String(instance?.metadata?.labels?.['dev.rancher.io/owner'] || '');

    if (owner && !names.has(owner)) {
      const caller = await routeGuard.caller(req).catch(() => null);
      const role = projectMembersCallerRole({
        caller, workspace: instance || { name: ask.workspace, owner }, memberships: projectMembersState.current,
      });

      if (role !== 'collaborator') {
        throw failure(403, 'This workspace isn\'t yours.');
      }
    }
    // One nobody owns (lte-live, rancher-master) is an administrator's to start in: the guard lets a person who is not
    // one this far for their own drawer and private workspaces (N=42).
    if (!owner && (await routeGuard.caller(req))?.admin !== true) {
      throw failure(403, 'This workspace is nobody\'s, so only an administrator starts a conversation in it.');
    }
    // Decision 13: a workspace on another cluster is the adopted pod's until phase 5, which mounts it; anyone else's pod
    // cannot reach it, and it never runs in the adopted pod as them.
    if (person && !agentPlacesAdopted(person) && (instance?.metadata?.labels?.[LABEL_CLUSTER] || 'local') !== 'local') {
      throw Object.assign(failure(409, `${ ask.workspace } is on another cluster, where your agent can't run until a later Workbench update.`), { reason: 'downstream' });
    }
  }
  // An ask of the Assistant's (spec step 2b) is held to the day's limit on asks, here where every one is made.
  const asked = !ask.workspace && !own && locationSlug(ask.from) === 'assistant';

  if (asked) {
    const cap = await assistantCapToday();

    if (!cap.ok) {
      throw failure(429, cap.why);
    }
  }
  const launch = await launchOfAsk(ask.cli, ask.launch);
  // A workspace the caller's running pod does not mount yet (plan 2.1 rev 1): made, kept waiting with its first
  // message, and started once the pod has restarted with its tree, never now.
  const waits = !!ask.workspace && await conversationWaits(person);
  const { id, title } = await newConversation({
    workspace: ask.workspace, location: locationSlug(ask.from), title: ask.title, launch, own,
  });

  if (asked) {
    assistantAskMade(id);
  }
  let queued = '';

  try {
    if (ask.context.trim()) {
      await stageContext(id, ask.context);
    }
    queued = ask.prompt.trim() ? await queueFirstMessage(id, ask.prompt) : '';
  } catch (e) {
    await endHeldConversation(id).catch(() => false);
    conversationsRing(id, { ended: true });
    throw e;
  }
  if (ask.by) {
    await markOrigin(id, ask.by).catch((e) => console.error(`[dev-api] conversation ${ id }: who started it was not written: ${ e.message || e }`));
  }
  const waiting = waits && waits(ask.workspace);

  if (waiting) {
    await personPodWaiting(person, (list) => personPodWaitingAdd(list, {
      id, workspace: ask.workspace, message: ask.prompt, at: new Date().toISOString(),
    }));
    // Restarted now if nothing of theirs runs; else by the minute's tend, once nothing does (decision 6).
    personPodApply(person).catch((e) => console.error(`[dev-api] agent pod of ${ person.owner }: ${ e?.message || e }`));
  }
  const prepared = ask.start && !waiting && ask.prepare && ask.workspace ? await conversationPrepare(ask.workspace) : undefined;

  if (ask.start && !waiting) {
    await conversationPaneStart(id, launch.cli).catch((e) => {
      conversationsRing(id);
      throw failure(paneStartStatus(e), `${ id } was made, but its pane did not start: ${ e.message || e }`);
    });
  }
  conversationsRing(id);
  await conversationsListFresh(id);
  // A row of the adopted pod's (the stamp is keyed by id there); one in a person's own pod is theirs as it is listed.
  if (person?.owner && !agentPodNamespaceOf(person)) {
    await conversationOwnersSet({ [id]: person.owner }).catch((e) => console.error(`[dev-api] conversation ${ id }: its owner was not written: ${ e.message || e }`));
  }

  return {
    id,
    title,
    workspace: ask.workspace,
    ...(own ? { private: own } : {}),
    cli:       launch.cli,
    ...Object.fromEntries(['model', 'effort', 'mode'].filter((k) => launch[k]).map((k) => [k, launch[k]])),
    started:   ask.start && !waiting,
    ...(waiting ? { waiting: true } : {}),
    ...(prepared === undefined ? {} : { prepared }),
    ...(queued ? { queued } : {}),
  };
}

/**
 * Whether a conversation `person` asks for waits for their pod (plan 2.1 rev 1): a test of a workspace name, given only
 * when their own pod runs (personPodWaits on its live Deployment). A pod that is stopped starts with every tree of theirs
 * (personPodApply recomputes them), so nothing waits for it; the adopted pod mounts every workspace.
 */
async function conversationWaits(person) {
  const namespace = agentPodNamespaceOf(person);

  if (!namespace) {
    return null;
  }
  const { deployment, state } = await personPodLook(namespace);

  return state.state === 'running' ? (workspace) => personPodWaits(deployment, workspace) : null;
}

/** `PATCH /conversations/{id}`: its title, `{ title }`. '' takes the name off, and the id's label shows again. */
async function conversationRename(id, body) {
  const title = conversationText(body, 'title', CONVERSATION_TITLE_MAX).replace(/\s+/g, ' ').trim();
  const named = await agentsApiWrite('/conversations/rename', { id, title });

  conversationsRing(id);
  await conversationsListFresh(id);

  return { id, title: typeof named?.title === 'string' ? named.title : title };
}

/**
 * `POST /conversations/{id}/rest`: its agent stopped and the conversation kept (agents-api's `/conversations/rest`,
 * `sessions.sh rest`), as rest-idle rests an idle one. A tab's "Stop the agent", and its "Close".
 */
async function conversationRest(id) {
  await agentsApiWrite('/conversations/rest', { id });
  await conversationUnwait(id);
  conversationsRing(id);
  await conversationsListFresh(id);

  return { id, resting: true };
}

/** A conversation's tab closed: if it waited for its person's pod, it waits no more, and is never started (plan 2.1). */
async function conversationUnwait(id) {
  const person = partsPerson();

  if (listingPodOf(person) && (await personPodWaitingOf(person)).has(id)) {
    await personPodWaitingClosed(person, id);
  }
}

/** `DELETE /conversations/{id}`: its pane, its directory and what was waiting for it, as housekeeping ends one. */
async function conversationEnd(id) {
  if (!(await endHeldConversation(id))) {
    throw failure(502, `${ id } could not be ended: agents-api did not say it was.`);
  }
  await conversationUnwait(id);
  conversationsRing(id, { ended: true });
  await conversationsListFresh(id);

  return { id, ended: true };
}

/**
 * `POST /conversations/{id}/queue`: `{ text }`, for its pane to open with, appended after whatever is
 * already waiting rather than written over it; the answer is all that is waiting now.
 */
async function conversationQueue(id, body) {
  const text = conversationText(body, 'text');

  if (!text.trim()) {
    throw failure(400, 'There is nothing to queue: send {"text": "..."}.');
  }

  return { id, queued: await queueFirstMessage(id, text) };
}

/** `DELETE /conversations/{id}/queue`: `{ text }`, typed in instead, out of the queue, and only that; no text is all of it. */
async function conversationUnqueue(id, body) {
  await unqueueMessage(id, conversationText(body, 'text'));

  return { id, unqueued: true };
}

/** `POST /conversations/{id}/context`: `{ text }`, given to the agent with the next thing said, and not drawn by the chat. */
async function conversationContext(id, body) {
  const text = conversationText(body, 'text');

  if (!text.trim()) {
    throw failure(400, 'There is no context: send {"text": "..."}.');
  }
  await stageContext(id, text);

  return { id, staged: true };
}

/** `POST /conversations/{id}/start`: its pane, started detached; `{ cli }` for one that has never run. */
async function conversationStart(id, body) {
  const cli = conversationCli(body);

  await conversationPaneStart(id, cli).catch((e) => {
    throw failure(paneStartStatus(e), `${ id }'s pane did not start: ${ e.message || e }`);
  });
  conversationsRing(id);

  return { id, started: true };
}

/**
 * `POST /conversations/{id}/fork`: a second conversation beside it - in its workspace, or the
 * drawer - that opens with its turns behind it.
 *
 * Three steps, in the order pane-fork.mjs explains: agents-api's `new` allocates the fork's id,
 * agents-api's `fork` copies the history under a uuid of its own and claims it for the new pane,
 * and only then is the pane started, on the CLI the original is held with. A fork whose history
 * could not be copied is not a fork, so what the first step made is ended again. `{ title, cli, by }`
 * are optional: "Fork of <its title>", the CLI the listing says holds it, and the drawer's panel.
 */
async function conversationFork(id, body) {
  const held = agentsHeldFor(partsPerson()).conversations.get(id) || null;
  const cli = conversationCli(body) || (held?.cli === 'agy' ? 'agy' : '');
  const by = body?.by === 'api' ? 'api' : 'panel';
  const workspace = conversationProject(id);
  const title = conversationText(body, 'title', CONVERSATION_TITLE_MAX).replace(/\s+/g, ' ').trim() || forkTitle(held?.title || '');
  const made = await newConversation({ workspace, location: 'fork', title });

  if (!workspace) {
    await markOrigin(made.id, by).catch((e) => console.error(`[dev-api] conversation ${ made.id }: who started it was not written: ${ e.message || e }`));
  }
  try {
    await agentsApiWrite('/conversations/fork', { id: made.id, source: id, cli: cli === 'agy' ? 'agy' : 'claude' }, { timeoutMs: CONVERSATION_FORK_MS });
  } catch (e) {
    await endHeldConversation(made.id).catch(() => false);
    conversationsRing(made.id, { ended: true });
    throw e;
  }
  // The drawer's pane is told claude outright: a conversation that has never run has no pane record
  // for shell.sh to read it off, and the drawer has no tunnel argument to leave it after.
  await conversationPaneStart(made.id, cli === 'agy' ? 'agy' : workspace ? '' : 'claude').catch((e) => {
    conversationsRing(made.id);
    throw failure(paneStartStatus(e), `${ made.id } has ${ id }'s history, but its pane did not start: ${ e.message || e }`);
  });
  conversationsRing(made.id);
  await conversationsListFresh(made.id);

  return {
    id: made.id, title: made.title, source: id, workspace, cli: cli === 'agy' ? 'agy' : '',
  };
}

/** `GET /conversations/{id}/screen?lines=`: what its pane shows, as printable text, from agents-api. */
async function conversationScreen(id, lines) {
  const n = Math.min(400, Math.max(4, Math.trunc(Number(lines)) || 60));
  const answer = await agentsApi(`/conversations/screen?id=${ encodeURIComponent(id) }&lines=${ n }`);

  if (!answer?.ok) {
    throw failure(502, `What ${ id }'s pane shows could not be read: ${ answer?.error || 'agents-api did not say why' }.`);
  }

  return { id, running: !!answer.running, text: String(answer.text || '') };
}

// -- A conversation's pane, for the page (refactor step A5a) ---------------------------------
//
// Typing into it, pressing its keys, writing an image where it can be attached, the chat's reads
// in its place and the thinking setting: what the page did by exec in the agent pod until A5a, each
// now one request here and one to agents-api, which runs what the exec ran. Typing is the one a
// person waits on, so its route reads nothing first - not the document, not the pane - and hands
// the text straight on.

/** `POST /conversations/{id}/type`: `{ text }` typed in and entered. `said` is SENT, or why not: see PANE_SEND_FAILURE. */
async function conversationType(id, body) {
  const text = conversationText(body, 'text');

  if (!text.trim()) {
    throw failure(400, 'There is nothing to type: send {"text": "..."}.');
  }

  return { id, said: await typeIntoPane(id, text) };
}

/** `POST /conversations/{id}/keys`: `{ keys }` pressed in its pane, each a name tmux knows (Escape, Enter) or a literal string. */
async function conversationKeys(id, body) {
  if (!Array.isArray(body?.keys)) {
    throw failure(400, 'There are no keys: send {"keys": ["Escape"]}.');
  }
  const pressed = await agentsApiWrite('/conversations/keys', body.literal === true ? { id, keys: body.keys, literal: true } : { id, keys: body.keys });

  return { id, sent: Number(pressed?.sent) || 0 };
}

/** What `GET /conversations/{id}/read` passes on to agents-api (its PANE_READS), and the bound it waits for one. */
const CONVERSATION_READS = ['screen', 'mcp', 'files', 'command', 'ready', 'models'];
const CONVERSATION_READ_MS = 65_000;

/**
 * `GET /conversations/{id}/read?what=`: one of the chat's reads in its pane's place, `{ id, what,
 * text }` - the pane as it is, the MCP servers, the checkout's files, a command's file (`&path=`),
 * or whether a pane just started can take a message (`&wait=` seconds, with `ready`).
 */
async function conversationRead(id, url) {
  const what = url.searchParams.get('what') || '';

  if (!CONVERSATION_READS.includes(what)) {
    throw failure(400, `"what" is one of ${ CONVERSATION_READS.join(', ') }.`);
  }
  const query = new URLSearchParams({ id, what });

  for (const extra of ['path', 'wait']) {
    if (url.searchParams.get(extra)) {
      query.set(extra, url.searchParams.get(extra));
    }
  }
  const answer = await agentsApi(`/conversations/read?${ query }`, { timeoutMs: CONVERSATION_READ_MS });

  if (!answer?.ok) {
    throw failure(502, `${ id }'s ${ what } could not be read: ${ answer?.error || 'agents-api did not say why' }.`);
  }

  return {
    id, what, text: String(answer.text || ''), ...(what === 'ready' ? { ready: !!answer.ready } : {}),
  };
}

/** `POST /conversations/{id}/thinking`: `{ on }`, whether claude thinks before answering. Every pane's setting, read at its next turn. */
async function conversationThinking(id, body) {
  if (typeof body?.on !== 'boolean') {
    throw failure(400, '"on" is true or false.');
  }
  const set = await agentsApiWrite('/conversations/thinking', { id, on: body.on });

  return { id, on: !!set?.on };
}

/**
 * The most one image may be, in bytes: agents-api's IMAGE_MAX. The page reaches this through
 * Rancher's proxy, which refuses a body over 1 MiB, so this is what fits under it, sent as bytes
 * rather than as base64, which would cost a third of it.
 */
const CONVERSATION_IMAGE_MAX = 1_000_000;

/** `POST /conversations/{id}/image?name=&offset=&final=`: image or chunked attachment bytes written where its pane can attach it. */
async function conversationImage(id, name, bytes, { offset = null, final = null } = {}) {
  if (!bytes.length) {
    throw failure(400, 'There is no image: send its bytes as the body.');
  }
  const params = new URLSearchParams({ id, name: String(name || '') });

  if (offset !== null && offset !== '') {
    params.set('offset', String(offset));
  }
  if (final !== null && final !== '') {
    params.set('final', String(final));
  }
  const written = await agentsApiWrite(`/conversations/image?${ params }`, {}, { bytes });

  return { id, path: String(written?.path || ''), bytes: Number(written?.bytes) || 0 };
}

/** A request's body as bytes, up to `max`; past that a 413 that says the limit, once the rest has been drained. */
function readBytes(req, max) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size <= max) {
        chunks.push(chunk);
      }
    });
    req.on('end', () => (size > max ? reject(failure(413, `The body is over ${ max } bytes, the most one image may be.`)) : resolve(Buffer.concat(chunks))));
    req.on('error', reject);
  });
}

// -- What each workspace is for (step 17, CO-10) --------------------------------------------------
//
// A workspace's kind, the pull request, issue or bug it is for, its repository and whether it is leased
// are labels on its Installation (workspace-identity.mjs), stamped by wsMakeInstallation and given to the
// Installations made before step 17 once, by identityBackfill. Every reader here asks these rather than
// the name, which three rules used to read three ways.

/**
 * Every workspace with what it is for, as `{ name, identity, repo, createdAt }`: each workspace
 * Installation of `instances` (a preview is no piece of work) by its labels (`other` while it has none,
 * since step 21); then each tree with no Installation, by its name, the one record it has, and its
 * checkout's repository ('' when that does not say).
 */
function workspacePlaces(instances) {
  const out = new Map();
  const previews = new Set();

  for (const inst of instances || []) {
    const name = inst.metadata?.labels?.[LABEL_WORKSPACE];

    if (!name) {
      continue;
    }
    if (inst.spec?.app === PREVIEW_APP) {
      previews.add(name);
      continue;
    }
    out.set(name, {
      name, identity: identityOf(inst), repo: String(inst.spec?.values?.repo || '').trim() || DEFAULT_REPO, createdAt: inst.metadata?.creationTimestamp || '',
    });
  }
  for (const name of workspaceDirs() || []) {
    if (!out.has(name) && !previews.has(name)) {
      out.set(name, {
        name, identity: identityOf({ name }), repo: treeRepo(name), createdAt: '',
      });
    }
  }

  return [...out.values()];
}

/** The same, synchronously, by name, from the informer's copy; with no current copy, the trees alone. */
function workspaceIdentities() {
  return new Map(workspacePlaces(kube.list('instances')).map((w) => [w.name, w]));
}

/**
 * One workspace's identity: its Installation's labels, from the informer's copy, else (a tree alone) its
 * name. Asked once per tree by housekeeping's sweep, so it reads no disk.
 */
function workspaceIdentity(name) {
  const inst = (kube.list('instances') || []).find((i) => i.metadata?.labels?.[LABEL_WORKSPACE] === name && i.spec?.app !== PREVIEW_APP);

  return identityOf(inst || { name });
}

/** What the skills are laid out for in a workspace, `{ issue, pr }`, from what it is for. */
function identityContext(identity) {
  return { issue: identity.issue || null, pr: identity.pr || null };
}

/**
 * The workspaces that are the work asked about (`{ repo, pr }`, `{ repo, issue }` or `{ bug }`), newest
 * first. What `GET /workspaces/for` answers, and how the review documents and the Jira routes find theirs.
 */
function workspacesWith(want) {
  return [...workspaceIdentities().values()]
    .filter((w) => identityIs(w.identity, w.repo, want))
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')) || a.name.localeCompare(b.name));
}

/**
 * `GET /workspaces/for?repo=&pr=` (or `&issue=`, or `&bug=`): the workspaces that are that work, by their
 * labels, newest first - the question every page and skill used to answer by guessing a name, which
 * missed a leased workspace whose name had no room for its prefix and found another repository's
 * workspace of the same number. `repo` is rancher/dashboard when not given, and a bug's is compared only
 * when it is. An empty list is an answer, not a 404.
 */
async function workspacesForAnswer(url, req = null) {
  const q = url.searchParams;
  const repo = String(q.get('repo') || '').trim();
  const pr = Number(q.get('pr')) || 0;
  const issue = Number(q.get('issue')) || 0;
  const bug = String(q.get('bug') || '').trim().toUpperCase();

  if (repo && !REPO_NAME.test(repo)) {
    throw failure(400, `"${ repo.slice(0, 80) }" is not a repository. Name one as owner/name.`);
  }
  if ([pr, issue, bug].filter(Boolean).length !== 1) {
    throw failure(400, 'Ask for one piece of work: ?pr=, ?issue= or ?bug=, with ?repo= (rancher/dashboard when absent).');
  }
  const want = { repo, pr, issue, bug };
  const caller = req ? await routeGuard.caller(req).catch(() => null) : null;
  const person = req ? await personOf(req).catch(() => null) : null;
  const scopeAll = q.get('scope') === 'all' && caller?.admin === true;
  const mine = new Set([person?.owner, ...(caller?.names || [])].filter(Boolean));
  const held = kube.list('instances') || [];
  const ownerByWs = new Map(held.map((i) => [String(i.metadata?.labels?.[LABEL_WORKSPACE] || i.metadata?.name || ''), String(i.metadata?.labels?.['dev.rancher.io/owner'] || '')]));

  return {
    repo:       repo || (bug ? '' : DEFAULT_REPO),
    pr,
    issue,
    bug,
    workspaces: workspacesWith(want)
      .filter((w) => {
        if (!req || scopeAll) {
          return true;
        }
        const wsOwner = ownerByWs.get(w.name) || '';

        return wsOwner ? mine.has(wsOwner) : caller?.admin === true;
      })
      .map((w) => ({
        name: w.name, repo: w.repo || '', createdAt: w.createdAt, ...identityRow(w.identity),
      })),
  };
}

// -- The workspace's own objects -------------------------------------------------------------

/**
 * `owner`'s own workspace Installations, newest first: their last Rancher. Only theirs since multi-user phase 2 (I5):
 * the newest of everyone's named whoever made it last as the owner of a workspace made by nobody in particular.
 */
function ownWorkspaces(instances, owner) {
  return (instances || [])
    .filter((i) => i.metadata?.labels?.[LABEL_WORKSPACE] && i.spec?.app === LTE_APP && owner && i.metadata?.labels?.['dev.rancher.io/owner'] === owner)
    .sort((a, b) => String(b.metadata?.creationTimestamp || '').localeCompare(String(a.metadata?.creationTimestamp || '')));
}

/** The Installation: the workspace itself. Its Bundle is the next step's. */
async function wsMakeInstallation(name, asked, owner, instances) {
  const app = asked.app || LTE_APP;
  const known = await apps();

  if (!known.some((a) => a.id === app)) {
    throw failure(400, `There is no Apps Plus app called ${ app }. There is ${ known.map((a) => a.id).join(', ') || 'none' }.`);
  }
  const recent = ownWorkspaces(instances, owner)[0];
  const rancherUrl = asked.rancherUrl || String(recent?.spec?.values?.rancherUrl || '');
  const who = String(owner || '');
  const labels = {
    [LABEL_WORKSPACE]: name,
    [LABEL_APP]:       app,
    [LABEL_CLUSTER]:   'local',
    ...(who ? { 'dev.rancher.io/owner': who } : {}),
    ...(asked.role ? { [LABEL_ROLE]: asked.role } : {}),
    // Step B3: its git and gh ask external-services-api for GitHub's token; none is written into
    // it. Said here, where the workspace is made, because this is the one moment that knows it is
    // new: a workspace made before B3 has no label and is provisioned as it always was.
    [CREDENTIAL_HELPER_LABEL]: CREDENTIAL_HELPER_VALUE,
    // Step 17: what it is for - its kind, its pull request, issue or bug, its repository, whether it
    // is leased - from what the request says it is for (its context, else the name it asked for,
    // not a name of its own setupPlace gave it), so nothing reads it out of the name again.
    ...identityLabels({
      name: asked.name || name, app, repo: asked.repo || DEFAULT_REPO, context: asked.context,
    }),
  };
  // Live dev, Phase 0b: the helper its pod's first clone needs, in its tree before anything can render
  // that pod (workspace-credential.mjs, credentialLayEarly). A tree laid out for an Installation that
  // was then refused is taken away again, so the name asked for next time starts from nothing.
  const early = credentialEarlyWanted({ app, labels }) ? await wsCredentialsEarly(name) : '';

  try {
    await create(INSTANCES, {
      apiVersion: 'appsplus.io/v1alpha1',
      kind:       'AppInstance',
      metadata:   {
        name,
        labels,
        // The branch it is checked out on, when it is made for one (setupRequest `branch`): its checkout reads it.
        ...(asked.branch ? { annotations: { [BRANCH_ANNOTATION]: asked.branch, [BRANCH_REPO_ANNOTATION]: asked.branchRepo || '' } } : {}),
        // So a delete waits for the Bundle to go, and finishDeletes lets it go once it has.
        finalizers: [CLEANUP_FINALIZER],
      },
      spec: {
        app,
        namespace:        `dev-${ name }`,
        targets:          [{ clusterName: 'local' }],
        /*
         * The repository is written only when it is not the default, the rule the page followed: an
         * ordinary dashboard workspace's values stay what omission already said.
         */
        values:           {
          ...(rancherUrl ? { rancherUrl } : {}), ...(asked.repo && asked.repo !== DEFAULT_REPO ? { repo: asked.repo } : {}), hostCluster: 'local',
        },
        provisionCluster: { enabled: false },
      },
    });
  } catch (e) {
    if (early === 'laid') {
      await removeInside(housekeepingDeps, WORKSPACES_ROOT, name).catch(() => false);
    }
    throw e;
  }

  return k8s(`${ INSTANCES }/${ name }`);
}

/**
 * A new workspace's credential helper and the ~/.gitconfig naming it, written into its tree before its
 * Installation is made, so the App's clone of a private repository asks for a token rather than being
 * refused (workspace-credential.mjs). Answers what credentialLayEarly did, or '' when it failed: the
 * workspace is still made, as it was before Phase 0b, and prepare lays the helper out later.
 */
async function wsCredentialsEarly(name) {
  try {
    const laid = await credentialLayEarly({
      fs, path, root: WORKSPACES_ROOT, workspace: name, service: EXT_SERVICES_URL,
    });

    console.log(`[dev-api] workspace ${ name }: ${ laid === 'laid' ? 'its credential helper is laid out for its first clone' : 'it has a tree already, so its credential helper waits for prepare' }`);

    return laid;
  } catch (e) {
    console.log(`[dev-api] workspace ${ name }: its credential helper could not be laid out before its pod (${ String(e?.message || e).slice(0, 160) }); a private repository's clone will be refused`);

    return '';
  }
}

// -- Rendering: dev-api is the one renderer of every Installation that does not provision a cluster --
//
// Step 11 (CO-11, DD-4b). dev-api rendered a workspace's Bundle once, when it made the workspace, and
// every open tab rendered it again through the Apps Plus model, because nothing stamped what dev-api had
// rendered from. Now a render stamps the Installation with the fingerprint of what it read
// (RENDERED_INPUTS, render-bundles.mjs) and with the App definition it read (RENDERED_FROM, which every
// release's browser compares), and the render check renders again exactly when that fingerprint moves:
// an App's definition changed, or an Installation's spec did. It is driven by the informer's
// Installation and App events and runs on the lease holder; nothing polls. The browser renders only the
// Installations that provision a cluster (render-core.mjs, rendersInBrowser), as finishDeletes releases
// by the same rule. A render writes only a Bundle that differs, so one whose Bundle a page's own save
// or the share skill already wrote is a stamp and nothing more.

/** How long a changed Installation is left before it is rendered: a page's save through the Apps Plus model, or the share skill, writes its own Bundle within it. */
const RENDER_SETTLE_MS = 5_000;
/** How long after a failed or waiting render it is tried again, when nothing about it has moved meanwhile. */
const RENDER_RETRY_MS = 60_000;
/** A values Secret as metadata alone (P1.7): its uid and resourceVersion are the fingerprint's, its data is not. */
const RENDER_VALUES_META = 'application/json;as=PartialObjectMetadata;g=meta.k8s.io;v=v1';
const FLEET_BUNDLES = (namespace) => `/apis/fleet.cattle.io/v1alpha1/namespaces/${ namespace }/bundles`;

/** What has been rendered since the start, for GET /system/calls: counts by result, and the latest twenty. */
const renderState = {
  seen: new Map(), counts: {}, last: [], timer: null,
};

function renderNoted(name, why, result, detail = '') {
  renderState.counts[result] = (renderState.counts[result] || 0) + 1;
  renderState.last.push({
    name, why, result, at: new Date().toISOString(), ...(detail ? { detail: String(detail).slice(0, 200) } : {}),
  });
  if (renderState.last.length > 20) {
    renderState.last.shift();
  }
  outboundCalls.count(`render:${ why } ${ result }`);
}

/** Fleet's clusters, `name -> its workspace`; null when they cannot be read, and then only `local` is known (render-bundles.mjs). */
async function renderFleet() {
  const list = await k8s(FLEET_CLUSTERS).catch(() => null);

  return list ? new Map((list.items || []).map((c) => [c.metadata?.name, c.metadata?.namespace])) : null;
}

/**
 * A render that wrote nothing and waits: noted, and for the setup a failure its step tries again, unless `goOn`: a
 * workspace whose pod is there already, which the setup carries on with as it is (R1: lte-pr-20073's setup retried its
 * bundle step for an hour while its pod's new image could not reach the node). Its stamp is left, so the render check
 * rolls the pod once the gate lets it.
 */
function renderWaiting(name, why, detail, { goOn = false } = {}) {
  renderNoted(name, why, 'waiting', detail);
  if (why === 'setup' && !goOn) {
    throw new Error(detail);
  }

  return 'waiting';
}

/**
 * Render one Installation into its Bundles, the ones the Apps Plus model would write, and stamp it.
 * `why` is `setup` (the workspace's own setup, whose failures are final where nothing could change
 * them) or `changed` (the render check). Unless `force`, an Installation whose stamp is its current
 * fingerprint is left as it is. One at a time per Installation, and read fresh inside that turn, so the
 * setup's render and the check's never write one Bundle twice. Answers `wrote` (a Bundle created,
 * replaced or removed), `stamped` (the Bundles already said it), `current`, `browser`, `gone`, or
 * `waiting`: nothing written and nothing stamped, for a values Secret not written yet (P1.7) or a pod the
 * tree-links gate will not restart yet (P1.9a). The setup's own render throws for the Secret, so its step is
 * tried again, and goes on past the gate with the pod already there (R1); the render check asks again after
 * RENDER_RETRY_MS.
 */
function wsRenderBundle(name, { why = 'setup', force = false, fleetOf } = {}) {
  return wsLocked(`render:${ name }`, async() => {
    const instance = await k8s(`${ INSTANCES }/${ name }`).catch((e) => (e.status === 404 ? null : Promise.reject(e)));

    if (!instance || instance.metadata?.deletionTimestamp) {
      if (why === 'setup') {
        throw finalFailure(`${ name } has no Installation any more: it was deleted.`);
      }

      return 'gone';
    }
    if (rendersInBrowser(instance)) {
      return 'browser';
    }
    const app = await k8s(`${ APPS }/${ instance.spec?.app }`).catch((e) => (e.status === 404 ? null : Promise.reject(e)));

    if (!app) {
      throw finalFailure(`There is no Apps Plus App called ${ instance.spec?.app } to render ${ name } from.`);
    }
    // P1.7: the credentials an Installation names a values Secret for are read from it, never from spec.values.
    // One that names a Secret not written yet (the page writes it just after the Installation) waits for it: a
    // render without it would deploy the App's defaults in place of the credentials.
    const valuesName = renderValuesSecretName(instance);
    const secret = valuesName ? await k8s(`/api/v1/namespaces/${ RENDER_VALUES_NAMESPACE }/secrets/${ valuesName }`).catch((e) => (e.status === 404 ? null : Promise.reject(e))) : null;
    const hold = renderValuesHold(instance, secret);

    if (hold) {
      return renderWaiting(name, why, `${ name } is not rendered yet: ${ hold }`);
    }
    const missing = renderMissingValues(app, instance, valuesName ? renderSecretValues(secret) : undefined);

    if (missing.length) {
      throw finalFailure(`${ name } is not rendered: its App asks for ${ missing.join(', ') }, which neither the App, the Installation nor its values Secret gives.`);
    }
    const fp = renderFingerprint(app, instance, secret);
    const stamps = instance.metadata?.annotations || {};

    if (!force && stamps[RENDERED_INPUTS] === fp) {
      return 'current';
    }
    const fleet = fleetOf === undefined ? await renderFleet() : fleetOf;
    const wanted = renderWanted(app, instance, fleet, secret);
    const bundleName = `${ APPS_PLUS_PREFIX }${ name }`;
    let wrote = 0;

    // The workspaces it targets first and the rest after, so a retarget makes the new Bundle before the
    // old one goes, as the model's syncBundle writes and then prunes.
    const candidates = renderCandidates(fleet);
    const namespaces = [...new Set([...wanted.map((w) => w.namespace), ...candidates])];
    const helds = new Map();
    let gated = null;

    // Every Bundle read and every restart asked about first, and written after (P1.9a): a workspace whose pod may
    // not restart yet gets none of the render, and keeps its stamp, so it is asked again.
    for (const namespace of namespaces) {
      const held = await k8s(`${ FLEET_BUNDLES(namespace) }/${ bundleName }`).catch((e) => (e.status === 404 ? null : Promise.reject(e)));
      const want = wanted.find((w) => w.namespace === namespace);

      helds.set(namespace, held);
      if (!gated && want && held && !renderSame(held, want.spec)) {
        const gate = await renderRollGate(treeLinksGate, app, instance, held, want.spec);

        gated = gate.roll ? null : gate;
      }
    }
    if (gated) {
      // A setup goes on with the pod there is when every target has its Bundle; one still to make has no pod yet.
      return renderWaiting(name, why, `${ name } waits to restart its pod: ${ gated.why || gated.waiting }`, { goOn: wanted.every((w) => helds.get(w.namespace)) });
    }
    for (const namespace of namespaces) {
      const url = `${ FLEET_BUNDLES(namespace) }/${ bundleName }`;
      const want = wanted.find((w) => w.namespace === namespace);
      let held = helds.get(namespace);

      if (want && !held) {
        // Made meanwhile by whoever made the Installation: then it is compared like any other, and a first render
        // restarts nothing, so the gate is not asked.
        held = await k8s(FLEET_BUNDLES(namespace), { method: 'POST', body: JSON.stringify(renderBundleBody(bundleName, instance, namespace, want.spec)) })
          .then(() => null, (e) => (e.status === 409 ? k8s(url) : Promise.reject(e)));
        wrote += held ? 0 : 1;
      }
      if (want && held && !renderSame(held, want.spec)) {
        await k8s(url, { method: 'PUT', body: JSON.stringify({ ...held, spec: { ...held.spec, ...want.spec } }) });
        wrote++;
      } else if (!want && held && !held.metadata?.deletionTimestamp && renderOwned(held, instance)) {
        // A workspace it no longer targets, as the model's pruneBundles.
        await k8s(url, { method: 'DELETE' }).catch((e) => (e.status === 404 ? null : Promise.reject(e)));
        wrote++;
      }
    }
    const definition = app.metadata?.annotations?.[RENDER_DEFINITION_STAMP] || '';
    const stamp = { [RENDERED_INPUTS]: fp, ...(definition ? { [RENDERED_FROM]: definition } : {}) };

    if (Object.entries(stamp).some(([key, value]) => stamps[key] !== value)) {
      await k8s(`${ INSTANCES }/${ name }`, { method: 'PATCH', body: JSON.stringify({ metadata: { annotations: stamp } }) });
    }
    const result = wrote ? 'wrote' : 'stamped';

    renderNoted(name, why, result);
    if (wrote) {
      console.log(`[dev-api] rendered ${ name } (${ why }): ${ wrote } Bundle write${ wrote === 1 ? '' : 's' }`);
    }

    return result;
  });
}

/**
 * The values Secret an Installation names, as the fingerprint needs it (its uid and resourceVersion), by one
 * metadata GET: null when it names none or there is none. Not watched, so dev-api's role watches no Secrets and
 * holds none: a Secret written after its Installation is found by the check the Installation's own event sets off
 * (RENDER_SETTLE_MS later) or by the retry of a render that waited for it, and one changed alone by the next check.
 */
async function renderValuesMeta(instance) {
  const name = renderValuesSecretName(instance);

  if (!name) {
    return null;
  }

  return k8s(`/api/v1/namespaces/${ RENDER_VALUES_NAMESPACE }/secrets/${ name }`, { headers: { accept: RENDER_VALUES_META } }).catch((e) => (e.status === 404 ? null : Promise.reject(e)));
}

/**
 * Every Installation dev-api renders whose fingerprint is not the one it carries, rendered once its
 * change has settled (render-bundles.mjs, renderDue). From the informer's copies, so finding nothing to
 * do costs nothing; the Apps LISTed only while their copy cannot be vouched for. The lease holder's: the
 * one process that carries setups renders.
 */
const renderCheck = singleFlight(async() => {
  if (!auto.holder) {
    return;
  }
  const instances = kube.list('instances');
  const apps = kube.list('apps') || (await k8s(APPS).catch(() => null))?.items;

  if (!instances || !apps) {
    return;
  }
  const byName = new Map(apps.map((a) => [a.metadata?.name, a]));
  const now = Date.now();
  const names = new Set();
  let next = Infinity;
  let fleet;

  for (const instance of instances) {
    const name = instance.metadata?.name || '';
    const app = byName.get(instance.spec?.app);

    // No App is nothing to render from (the setup says so for its own); the page shows it as needing attention.
    if (!name || !app || rendersInBrowser(instance) || instance.metadata?.deletionTimestamp) {
      continue;
    }
    const fp = renderFingerprint(app, instance, await renderValuesMeta(instance));

    if (instance.metadata?.annotations?.[RENDERED_INPUTS] === fp) {
      continue;
    }
    names.add(name);
    const { seen, render } = renderDue(renderState.seen.get(name), fp, now, RENDER_SETTLE_MS);

    renderState.seen.set(name, seen);
    if (!render) {
      next = Math.min(next, seen.due);
      continue;
    }
    if (fleet === undefined) {
      fleet = await renderFleet();
    }
    try {
      if (await wsRenderBundle(name, { why: 'changed', fleetOf: fleet }) === 'waiting') {
        seen.due = Date.now() + RENDER_RETRY_MS;
        next = Math.min(next, seen.due);
      } else {
        renderState.seen.delete(name);
      }
    } catch (e) {
      // Held back for a value nobody gives waits for the next change; anything else is tried again later.
      seen.due = e.final ? Infinity : Date.now() + RENDER_RETRY_MS;
      next = Math.min(next, seen.due);
      renderNoted(name, 'changed', e.final ? 'held' : 'failed', e.message || e);
      console.error(`[dev-api] rendering ${ name }:`, e.message || e);
    }
  }
  for (const name of [...renderState.seen.keys()]) {
    if (!names.has(name)) {
      renderState.seen.delete(name);
    }
  }
  clearTimeout(renderState.timer);
  if (next < Infinity) {
    renderState.timer = setTimeout(() => rendersSoon(), Math.max(50, next - Date.now() + 50));
    renderState.timer.unref?.();
  }
});

/** The render check a moment after an Installation or an App moved: a burst of them is one check. */
const rendersSoon = informerSoon(() => renderCheck().catch((e) => console.error('[dev-api] the render check failed:', e.message || e)), 1_000);

/** What GET /system/calls says of the renders: counts by result since the start, the latest, and what is waiting to settle. */
function renderReport() {
  return {
    counts:  { ...renderState.counts },
    last:    renderState.last.slice(),
    waiting: [...renderState.seen].map(([name, seen]) => ({ name, due: Number.isFinite(seen.due) ? new Date(seen.due).toISOString() : null })),
  };
}

// -- Step 17's one backfill: identity labels on the Installations made before it -------------------
//
// Every workspace Installation made since step 17 carries its identity labels (wsMakeInstallation). The
// ones made before are given them once, by the lease holder, from what their names and specs say: the
// reading every page used until now, so nothing a page shows moves. Each is one JSON merge patch whose
// body is `{ metadata: { labels } }` and nothing else, carrying only keys the Installation does not
// have (identityBackfillLabels): its spec, its annotations and its other labels are not in the body,
// so they cannot change.
//
// It moves no render, so no Bundle is written and no pod restarts: step 11's fingerprint
// (render-bundles.mjs, renderFingerprint) hashes the App's name and spec and the Installation's name and
// spec and nothing else, so the render check finds every patched Installation's stamp still current;
// render-core reads only the spec and the name, so even a render for another reason renders the same
// Bundle. Nor does it move a status: what the status tick watches an Installation for (instanceIdentity)
// is its role, repository, uid and deletion. The registrar's rows change once, from `labelled: false`.
//
// Recorded on the shared disk (`.automations/identity-labels.json`) once it has labelled every one it
// found, so a later holder or a restart does not run it again; a run that could not label one tries again
// a minute later, and finds the ones it did already labelled.
//
// Version 2 (step 21) runs it once more, because step 21 stopped reading an unlabelled Installation's
// name (workspace-identity.mjs, identityOf): one an older dev-api made in a roll or a rollback after
// version 1 recorded `done` carries no labels, and would now read as `other`. A record of version 1 is
// not this version's, so the holder runs again, patches only what lacks a label, and records version 2.

const IDENTITY_BACKFILL_VERSION = 2;
const IDENTITY_BACKFILL_EVERY_MS = 60_000;
const identityBackfillState = { done: null, last: null };

function identityBackfillFile() {
  return autoPath('identity-labels.json');
}

/** The backfill, on the lease holder, once: what it did, or null when it could not run yet (not the holder, or no current copy). */
async function identityBackfill() {
  if (identityBackfillState.done || !auto.holder) {
    return identityBackfillState.done;
  }
  const kept = autoReadJson(identityBackfillFile(), null);

  if (kept?.version === IDENTITY_BACKFILL_VERSION && kept.done) {
    identityBackfillState.done = kept;

    return kept;
  }
  // From the informer's copy, which the patches below move one by one; without a current copy, next time.
  const items = kube.list('instances');

  if (!items) {
    return null;
  }
  const counts = {
    workspaces: 0, labelled: 0, already: 0, failed: 0, removing: 0, previews: 0,
  };
  const labelled = [];
  const failed = [];

  for (const inst of items) {
    // A Rancher, a share and rancher-master carry no workspace label: they are no workspace.
    if (!inst.metadata?.labels?.[LABEL_WORKSPACE]) {
      continue;
    }
    if (inst.spec?.app === PREVIEW_APP) {
      counts.previews++;
      continue;
    }
    if (inst.metadata?.deletionTimestamp) {
      counts.removing++;
      continue;
    }
    counts.workspaces++;
    const add = identityBackfillLabels(inst, DEFAULT_REPO);

    if (!add) {
      counts.already++;
      continue;
    }
    // A holder that lost the lease mid-way stops; whoever has it now starts again from the copy.
    if (!auto.holder) {
      return null;
    }
    const name = inst.metadata.name;

    try {
      await k8s(`${ INSTANCES }/${ encodeURIComponent(name) }`, { method: 'PATCH', body: JSON.stringify({ metadata: { labels: add } }) });
      counts.labelled++;
      labelled.push(name);
    } catch (e) {
      counts.failed++;
      failed.push({ name, error: String(e.message || e).slice(0, 200) });
    }
  }
  const record = {
    version: IDENTITY_BACKFILL_VERSION, ranAt: new Date().toISOString(), by: AUTO_HOST, counts, labelled, failed, done: !counts.failed,
  };

  try {
    autoWriteJson(identityBackfillFile(), record);
  } catch (e) {
    // Not recorded is run again; it finds every one it labelled already labelled.
    record.done = false;
    console.error('[dev-api] identity labels: the backfill\'s record could not be written:', e.message || e);
  }
  identityBackfillState.last = record;
  if (record.done) {
    identityBackfillState.done = record;
  }
  console.log(`[dev-api] identity labels: ${ counts.labelled } of ${ counts.workspaces } workspace Installations labelled, ${ counts.already } already were, ${ counts.failed } failed (${ counts.previews } previews and ${ counts.removing } being removed left alone)${ record.done ? '; recorded, not run again' : '; tried again in a minute' }`);

  return record;
}

/** The backfill's clock: a minute apart until it has run, then never again in this process. */
function identityBackfillClock() {
  identityBackfill()
    .catch((e) => console.error('[dev-api] identity labels: the backfill failed:', e.message || e))
    .finally(() => {
      if (!identityBackfillState.done) {
        setTimeout(identityBackfillClock, IDENTITY_BACKFILL_EVERY_MS);
      }
    });
}

/** What GET /system/calls says of the backfill: its record, from this process or the disk; null before it has run anywhere. */
function identityBackfillReport() {
  return identityBackfillState.done || identityBackfillState.last || autoReadJson(identityBackfillFile(), null);
}

/**
 * What the product adds once Fleet has made the namespace: the pod's ServiceAccount and what it
 * may do (its own namespace only), the terminal scripts, and the title. Written on every setup, not
 * only the first: the terminal scripts are this release's, and a namespace a re-render recreated has
 * lost all of it. The account no longer gets the shared Claude login in dev-system (multi-user P1.8,
 * S9): workspace pods run no claude, and the `grants` migration removes the bindings made before.
 *
 * Answers the terminal files the agent pod's seed did not hold, which this could not write (repairTerminals).
 */
async function wsFinishNamespace(name, title, say) {
  const namespace = `dev-${ name }`;

  for (let i = 0; !(await k8s(`/api/v1/namespaces/${ namespace }`).catch(() => null)); i++) {
    if (i >= 90) {
      throw new Error(`Its namespace ${ namespace } has not appeared: Fleet has not applied the workspace's Bundle. When Fleet's agent cannot trust this Rancher's certificate (a public one with agent-tls-mode Strict and cacerts empty), no workspace starts: set agent-tls-mode to System Store in Rancher's Global Settings.`);
    }
    if (i === 0) {
      say('waiting for Fleet to make its namespace');
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  await create(`/api/v1/namespaces/${ namespace }/serviceaccounts`, { apiVersion: 'v1', kind: 'ServiceAccount', metadata: { namespace, name: WS_SA } });
  // S31: workspace pods never hold ClusterRole/edit in their namespace; remove any stale binding from earlier releases.
  const staleRb = await k8s(`/apis/rbac.authorization.k8s.io/v1/namespaces/${ namespace }/rolebindings/${ WS_SA }`).catch(() => null);

  if (staleRb?.roleRef?.kind === 'ClusterRole' && staleRb?.roleRef?.name === 'edit') {
    await k8s(`/apis/rbac.authorization.k8s.io/v1/namespaces/${ namespace }/rolebindings/${ WS_SA }`, { method: 'DELETE' }).catch(() => null);
  }
  // The agent pod's own copy of the terminal scripts, which is the one this release keeps.
  const seed = (await k8s(`/api/v1/namespaces/${ AGENT_NAMESPACE }/configmaps/${ AGENT_SEED_MAP }`).catch(() => null))?.data || {};
  const data = Object.fromEntries(WS_TERMINAL_FILES.filter((f) => seed[f]).map((f) => [f, seed[f]]));

  if (Object.keys(data).length) {
    const url = `/api/v1/namespaces/${ namespace }/configmaps/${ WS_TERMINAL_MAP }`;
    const held = await k8s(url).catch(() => null);

    if (!held) {
      await create(`/api/v1/namespaces/${ namespace }/configmaps`, { apiVersion: 'v1', kind: 'ConfigMap', metadata: { namespace, name: WS_TERMINAL_MAP }, data });
    } else if (WS_TERMINAL_FILES.some((f) => data[f] && held.data?.[f] !== data[f])) {
      await k8s(url, { method: 'PATCH', body: JSON.stringify({ data }) });
    }
  }
  const trimmed = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  const inst = await k8s(`${ INSTANCES }/${ name }`).catch(() => null);
  const projectId = String(inst?.spec?.values?.projectId || '');
  const nsPatch = treeVolumesNamespacePatch({ workspace: name, namespace, projectId, baseline: true });

  if (trimmed) {
    nsPatch.metadata.annotations = { ...(nsPatch.metadata.annotations || {}), [TITLE_ANNOTATION]: trimmed };
  }
  await k8s(`/api/v1/namespaces/${ namespace }`, { method: 'PATCH', body: JSON.stringify(nsPatch) }).catch(() => {});
  if (!personProjectIsExcludedNamespace(namespace)) {
    await treeVolumesEnsure({ k8s, workspace: name, namespace }).catch((e) => console.error(`[dev-api] workspace ${ name }: tree volumes could not be ensured:`, e.message || e));
  }

  return WS_TERMINAL_FILES.filter((f) => !seed[f]);
}

/** How long a new workspace's pod may sit up and not Ready, with a checkout, before it is gone on with. */
const WS_INSTALL_GRACE_MS = 10 * 60_000;

/**
 * The workspace's pod, woken if it was stopped (`wake`), and waited for.
 *
 * `ready` - for a workspace just made - waits until the App's probe says the checkout is cloned and
 * installed (`.install-done`): a conversation that starts while the pod is still cloning opens on an
 * empty tree. One whose install failed would never be Ready, so a pod that has been up that long
 * with a checkout in it is gone on with after WS_INSTALL_GRACE_MS. Otherwise - a workspace that has
 * been up before, whose tree is on the node - Running is enough.
 */
async function wsPodReady(name, say, waitMs = WS_POD_WAIT_MS, { wanted = () => true, wake = true, ready = false } = {}) {
  const namespace = `dev-${ name }`;
  const deploymentUrl = `/apis/apps/v1/namespaces/${ namespace }/deployments/${ namespace }`;
  const deployment = await k8s(deploymentUrl).catch(() => null);

  if (wake && deployment && Number(deployment.spec?.replicas) === 0) {
    say('it was stopped; starting it');
    await k8s(deploymentUrl, { method: 'PATCH', body: JSON.stringify({ spec: { replicas: 1 } }) });
  }
  const until = Date.now() + waitMs;
  let upSince = 0;

  for (;;) {
    const pods = await k8s(`/api/v1/namespaces/${ namespace }/pods?labelSelector=${ encodeURIComponent(`${ LABEL_WORKSPACE }=${ name }`) }`).catch(() => null);
    const pod = (pods?.items || []).find((p) => p.status?.phase === 'Running' && !p.metadata?.deletionTimestamp && (p.spec?.containers || []).some((c) => c.name === 'workspace'));

    if (pod) {
      const statuses = pod.status?.containerStatuses || [];
      const target = { namespace, pod: pod.metadata.name, restarts: statuses.reduce((n, c) => n + (c.restartCount || 0), 0) };

      if (!ready || statuses.find((c) => c.name === 'workspace')?.ready) {
        return target;
      }
      if (!upSince) {
        upSince = Date.now();
        say('its pod is up; cloning and installing');
      } else if (Date.now() - upSince > WS_INSTALL_GRACE_MS) {
        const head = String(await inWorkspacePod(target, name, 'git -C $WS/dashboard rev-parse -q --verify HEAD >/dev/null 2>&1 && echo HEAD-OK').catch(() => ''));

        if (head.includes('HEAD-OK')) {
          say('its install has not finished; going on with the checkout');

          return target;
        }
      }
    }
    if (Date.now() >= until) {
      break;
    }
    if (!wanted()) {
      throw finalFailure('Stopped: the workspace was deleted.');
    }
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }

  throw new Error(upSince
    ? `Its pod is up but had not finished cloning and installing after ${ Math.round(waitMs / 60_000) } minutes.`
    : `Its pod did not start within ${ Math.round(waitMs / 60_000) } minutes.`);
}

/**
 * The key dev-api signs the command proof's tickets with (workspace-proof.mjs; multi-user P1.6a, rev1 section 2a):
 * the Secret dev-system/dev-proof-key, made here when it is missing and read again every minute, so a rotation made
 * by another replica reaches this one. ext-api mounts the same Secret to check them. Never logged.
 */
let wsProofKeys = null;
let wsDownstreamProofKeys = null;
const WS_PROOF_KEY_PATH = `/api/v1/namespaces/${ NAMESPACE }/secrets/${ PROOF_KEY_SECRET }`;
const WS_DOWNSTREAM_KEY_PATH = `/api/v1/namespaces/${ NAMESPACE }/secrets/${ CALLER_CLASS_DOWNSTREAM_SECRET }`;

async function proofKeyEnsure() {
  let secret = await k8s(WS_PROOF_KEY_PATH).catch((e) => (e?.status === 404 ? null : Promise.reject(e)));

  if (!secret) {
    secret = await k8s(`/api/v1/namespaces/${ NAMESPACE }/secrets`, {
      method: 'POST',
      body:   JSON.stringify({
        apiVersion: 'v1',
        kind:       'Secret',
        type:       'Opaque',
        metadata:   { name: PROOF_KEY_SECRET, namespace: NAMESPACE, labels: { 'app.kubernetes.io/part-of': 'dev-extension' } },
        data:       { current: proofKeyMake(crypto) },
      }),
    }).catch((e) => (e?.status === 409 ? k8s(WS_PROOF_KEY_PATH) : Promise.reject(e)));
  }
  wsProofKeys = proofKeyParse(secret?.data || {}) || wsProofKeys;
  const dsSecret = await k8s(WS_DOWNSTREAM_KEY_PATH).catch(() => null);

  if (dsSecret) {
    wsDownstreamProofKeys = proofKeyParse(dsSecret?.data || {}) || wsDownstreamProofKeys;
  }

  return wsProofKeys;
}

/** A setup ticket for `workspace`'s owner now, minted at the last moment: it is good for ten seconds. '' without a key. */
async function wsSetupTicket(workspace) {
  if (!wsProofKeys) {
    return '';
  }
  const owner = String((await k8s(`${ INSTANCES }/${ workspace }`).catch(() => null))?.metadata?.labels?.['dev.rancher.io/owner'] || '');

  try {
    return proofMint({
      crypto, keys: wsProofKeys, workspace, person: owner, origin: 'setup',
    }).ticket;
  } catch {
    return '';
  }
}

/**
 * One preparation script in the workspace's pod, as root or as the pane's user. With `proof`, it runs under the
 * proof broker with a setup ticket (credentialProofScript), so the Rancher and GitHub helpers answer it; the ticket
 * is minted right before the exec, and the wrapped script is never logged.
 */
async function inWorkspacePod(target, workspace, script, asNode = false, { proof = false } = {}) {
  const file = `/tmp/.dev-${ Date.now().toString(36) }${ crypto.randomBytes(3).toString('hex') }.sh`;
  const tree = workspaceTree(workspace);
  const body = proof ? credentialProofScript(script, await wsSetupTicket(workspace)) : script;
  const encoded = Buffer.from(asNode ? nodeScript(tree, body) : rootScript(tree, body), 'utf8').toString('base64');

  return podExec(target.namespace, target.pod, 'workspace', asNode ? nodeCommand(encoded, file) : rootCommand(encoded, file), WS_EXEC_MS);
}

/**
 * POST /workspaces/<name>/review/deepen: more of the checkout's default branch, until it meets the branch's history
 * (review-deepen.mjs). A dev-api step under a setup proof, as wsPrepare's checkout is, so a private repository's fetch
 * is answered under GitHub proof enforce; the page asked it from its own exec, which carries no proof and never will
 * (r1-release-proof.md section 3). The script and its directory are dev-api's own: the page sends neither.
 */
async function workspaceReviewDeepen(workspace) {
  const target = await wsPodReady(workspace, () => {}, 0, { wake: false }).catch(() => null);

  if (!target) {
    throw failure(409, `${ workspace } has no pod that is up yet.`);
  }
  const out = String(await inWorkspacePod(target, workspace, deepenScript({ dir: `${ workspaceTree(workspace) }/dashboard` }), true, { proof: true }));

  return { name: workspace, outcome: parseDeepen(out) || 'failed' };
}

/** The Rancher user an owner name stands for (person-id.mjs), '' for none. */
async function wsPersonId(owner) {
  return personIdOf(owner) || personIdOf(owner, await k8s('/apis/management.cattle.io/v3/users').catch(() => null)) || '';
}

/**
 * A Rancher token that works, and the Rancher it answers on: the workspace's own, else one a
 * dashboard minted and handed over for it, else one of the person's other workspaces'. Each is tried
 * on the pod's own Rancher, the workspace's `rancherUrl` and the Rancher the dashboard is on.
 * `handed` says a dashboard's token was among them, so one that does not work is said, not waited on.
 */
/** Whether a tree's own .env still holds a Rancher token, one the rancher-tokens migration has not moved yet. */
function wsTreeRancherToken(workspace) {
  try {
    return /^RANCHER_TOKEN=\S+$/m.test(fs.readFileSync(path.join(WORKSPACES_ROOT, workspace, '.env'), 'utf8'));
  } catch {
    return false;
  }
}

async function wsRancherToken(target, workspace, host) {
  // The person's own kept token first (multi-user P1.6a): the helper fetches it from ext-api under the setup proof, so
  // it is in no exec's arguments; dev-api reads only where it was minted, as one more Rancher to try it on.
  const owner = String((await k8s(`${ INSTANCES }/${ workspace }`).catch(() => null))?.metadata?.labels?.['dev.rancher.io/owner'] || '');
  const userId = owner ? await wsPersonId(owner) : '';
  const kept = userId ? await personNamespaceTokenRead({ k8s, userId }).catch(() => null) : null;

  // A tree whose .env still holds its token is prepared as before phase 1 until the rancher-tokens migration moves it,
  // so `kept` (the helper's way, with no token in .env) is only for a tree that holds none.
  if (kept && !wsTreeRancherToken(workspace)) {
    const said = String(await inWorkspacePod(target, workspace, firstWorkingTokenScript([], [host, kept.rancher], { helper: true }), false, { proof: true })).trim().split('\n').pop() || '';
    const [token = '', answered = ''] = said.split(' ');

    if (PERSON_ID_TOKEN_SHAPE.test(token)) {
      return {
        token, host: answered, handed: false, kept: true,
      };
    }
  }
  const own = String(await inWorkspacePod(target, workspace, rancherTokenScript(host, { helper: true }), false, { proof: true })).trim();

  if (own) {
    return { token: own, host: '', handed: false };
  }
  const held = wsSetup.tokens.get(workspace);
  const handed = held && Date.now() - held.at < WS_TOKEN_KEEP_MS ? held : null;
  const found = handed ? [{ token: handed.token, at: Infinity }] : [];
  // Only the same person's other workspaces (onboarding P3, criterion 22): never a token minted for somebody else.
  const owners = wsTokenOwnerMap(await k8s(INSTANCES).catch(() => null));

  for (const dir of wsTokenOwnerSources(workspace, workspaceDirs() || [], owners)) {
    try {
      const file = path.join(WORKSPACES_ROOT, dir, '.env');
      const token = /^RANCHER_TOKEN=(\S+)$/m.exec(fs.readFileSync(file, 'utf8'))?.[1] || '';

      if (/^[A-Za-z0-9_-]+:[A-Za-z0-9]+$/.test(token)) {
        found.push({ token, at: fs.statSync(file).mtimeMs });
      }
    } catch { /* no .env in that tree */ }
  }
  const tokens = [...new Set(found.sort((a, b) => b.at - a.at).map((t) => t.token))].slice(0, 8);

  if (!tokens.length) {
    return { token: '', host: '', handed: !!handed };
  }
  const said = String(await inWorkspacePod(target, workspace, firstWorkingTokenScript(tokens, [host, handed?.rancher || ''], { helper: true }), false, { proof: true })).trim().split('\n').pop() || '';
  const [token = '', answered = ''] = said.split(' ');
  const works = /^[A-Za-z0-9_-]+:[A-Za-z0-9]+$/.test(token) ? token : '';

  // No tree holds a token any more, so one that works is kept for its person, where the helper finds it next time,
  // in place of a kept one that no longer answers.
  if (works && userId && works !== kept?.token) {
    await personNamespaceTokenWrite({
      k8s, userId, owner, token: works, rancher: answered || handed?.rancher || '', reader: WS_PERSON_READER,
    }).catch((e) => console.log(`[dev-api] keeping ${ owner }'s workspace token failed: ${ e?.status || '' } ${ String(e?.message || e).slice(0, 160) }`));
  }

  return { token: works, host: answered, handed: !!handed };
}

/**
 * Whether a workspace's git and gh get GitHub's token from external-services-api (step B3) rather
 * than from its environment: its Installation's label, or the helper already in its tree, which dev-api
 * sees on the shared disk (workspace-credential.mjs, credentialHelperWanted, says what is decided when
 * neither can be read).
 */
function wsCredentialHelper(workspace, instance) {
  const tree = path.join(WORKSPACES_ROOT, workspace);

  return credentialHelperWanted({
    labels:    instance ? instance.metadata?.labels || {} : null,
    hasHelper: fs.existsSync(path.join(tree, 'bin', CREDENTIAL_HELPER_NAME)),
    hasEnv:    fs.existsSync(path.join(tree, '.env')),
  });
}

/**
 * Everything a skill needs in the workspace's pod - what workspace-tools.ts's ensureWorkspaceReady
 * did from the page: directories and packages, the skills laid out for its issue or pull request,
 * gh and jq, a Rancher token and the environment, and the checkout set up (a pull request's head
 * fetched from the workspace's own repository). `checkout: false` leaves a developer's branch as it
 * is; `seed: false` the skills it was laid out with.
 *
 * GitHub's credentials are one of two things (step B3). A workspace made since B3 gets the credential
 * helper and the gh wrapper (credentialScript) and no token anywhere in it; one made before gets what
 * it always got - GH_TOKEN in its .env, gh's hosts.yml, git's credential store - from the same
 * scripts, unchanged, until the step that contracts it.
 */
async function wsPrepare(target, workspace, { context = null, rancherUrl = '' } = {}, say = () => {}, { checkout = true, seed = true, strict = true } = {}) {
  const step = async(what, script, marker, asNode = false, opts = {}) => {
    const out = String(await inWorkspacePod(target, workspace, script, asNode, opts));

    if (!out.includes(marker)) {
      throw new Error(`${ what } failed: ${ out.trim().slice(-200) || 'no answer from the pod' }`);
    }

    return out;
  };
  const instance = await k8s(`${ INSTANCES }/${ workspace }`).catch(() => null);
  // What it is for, from its labels (step 17): the skills' issue or pull request, and whether it is leased.
  const identity = identityOf(instance?.metadata ? instance : { name: workspace });
  const ctx = context || identityContext(identity);
  const host = rancherUrl || String(instance?.spec?.values?.rancherUrl || '');
  const helper = wsCredentialHelper(workspace, instance);

  say('preparing the pod');
  await step('Preparing the pod', baseScript(), 'BASE-OK');
  const version = seedMark(await seedVersion(await workspacePersonOf(workspace)), ctx, workspace);

  if (seed && !seedCurrent(String(await inWorkspacePod(target, workspace, seedCheckScript(), true)), version)) {
    say('laying out the skills');
    await step('Laying out the skills', seedScript({
      workspace, issue: String(ctx.issue || ''), pr: String(ctx.pr || ''), cluster: 'local', version, devApi: DEV_API_FOR_PODS,
    }), 'SEED-OK', true);
  }
  const missing = toolsMissing(String(await inWorkspacePod(target, workspace, helper ? toolsCheckScript({ helper }) : toolsCheckScript(), true)));

  if (missing.length) {
    say('installing gh and jq');
    await step('Installing gh and jq', helper ? toolsScript(missing, { helper }) : toolsScript(missing), 'TOOLS-OK', true);
  }
  // The Rancher helper always (multi-user P1.6a): no tree holds a Rancher token, so kubectl asks it, under the proof
  // a dev-shell command carries. GitHub's helper as before, only where the workspace has it.
  say('laying out the credential helper');
  await step('Laying out the credential helper', credentialScript({ service: EXT_SERVICES_URL, github: !!helper }), 'CREDENTIAL-OK', true);
  const found = await wsRancherToken(target, workspace, host);
  const rancher = found.token;

  if (!rancher) {
    const why = `does not answer on this workspace's Rancher (${ host || 'its App\'s default' }) or the dashboard's own`;

    // Not asked for again for an hour: a dashboard would only mint another that does not work either.
    if (found.handed) {
      wsSetup.tokens.delete(workspace);
      wsSetup.tokenFailed.set(workspace, Date.now());
      throw new Error(`The Rancher token a dashboard handed over ${ why }.`);
    }
    if (Date.now() - (wsSetup.tokenFailed.get(workspace) || 0) < 60 * 60_000) {
      throw new Error(`No Rancher token works here, and the one a dashboard handed over within the hour ${ why }.`);
    }
    throw new NeedsDashboard('No Rancher token of yours works from here, and minting one takes a dashboard: the next one you open gives it one.');
  }
  wsSetup.tokenFailed.delete(workspace);
  wsSetup.tokens.delete(workspace);
  // TRANSITIONAL (step B3): until the contract step, GH_TOKEN goes into the environment of a workspace
  // made before B3, the one thing dev-api still reads it for. A workspace with the helper gets none.
  // The login names the fork the checkout pushes to: asked of external-services-api as the person
  // the helper answers a workspace with - its owner - so the two agree; a setup started in a
  // rollout's window waits for the service rather than fails on it.
  const github = helper ? '' : await workspaceGithubToken();
  const login = helper
    ? await githubViewer({ patient: true, owner: String(instance?.metadata?.labels?.['dev.rancher.io/owner'] || '') })
    : await githubViewer({ patient: true });

  say('writing its environment');
  await step('Writing the environment', environmentScript({
    workspace,
    // No token in it (spec 2.7.12) once the person's token is kept: the script asks the helper, under this step's proof,
    // only to check one answers. Before that (no kept token, or a tree the migration has not reached) the helper has
    // nothing to give, so .env keeps the token as it did before phase 1.
    rancher:       found.kept ? '' : rancher,
    rancherHelper: !!found.kept,
    github,
    login,
    ...(helper ? { helper } : {}),
    // The Rancher the token answered on, as the fallback the environment files it under.
    browser:    found.host || host,
    // A leased workspace drives the shared browser; an all-in-one one has its own beside it.
    browserCdp: identity.leased ? `${ await cdpBase() }` : 'http://localhost:9222',
    githubCdp:  browserRelayUrl(DEV_API_FOR_PODS),
    devApi:     DEV_API_FOR_PODS,
  }), 'ENV-OK', false, { proof: true });
  if (!checkout) {
    return;
  }
  // The commit author is the Installation owner's (onboarding P3, 3.3; multi-user P2.4): what they confirmed before
  // their first fix, from their own store, never the standing owner's. A workspace nobody owns commits as nobody until
  // the owners migration names its owner, and the person it is prepared for (wsPrepareOnce: the agent pod's) is asked.
  const ownerLabel = String(instance?.metadata?.labels?.['dev.rancher.io/owner'] || '');
  const name = ownerLabel ? await secretFromStores('GIT_NAME', ownerLabel).catch(() => '') : '';
  const email = ownerLabel ? await secretFromStores('GIT_EMAIL', ownerLabel).catch(() => '') : '';
  const authorOwner = ownerLabel || String(people.now()?.owner || '');

  // A fix nobody confirmed an author for (one an agent started, from no page): the person is asked on their Dev page,
  // once, with the same confirmation as the first Start fix; the checkout carries on and commits wait for it.
  if (authorOwner && (!name || !email)) {
    credentialAskNote({
      service: 'author', owner: authorOwner, reason: `${ workspace } will commit and push: confirm who commits and where it is pushed.`, from: workspace,
    });
  }
  // The pull request is fetched from the repository the Installation names: rancher/dashboard's
  // pull/<n> is somebody else's work for any other one. With none named, the script reads it off
  // the clone, which the pod made from the same value.
  const repo = String(instance?.spec?.values?.repo || '').trim();
  // A workspace made for a branch keeps it in its annotations (wsMakeInstallation), which the script reads.
  const script = checkoutScript({
    name, email, fork: String(login ?? ''), github, pr: ctx.pr || 0, repo, annotations: instance?.metadata?.annotations,
  });

  say('setting up the checkout');
  let out = String(await inWorkspacePod(target, workspace, script, true, { proof: true }));

  // Not strict - a page opening the workspace - a clone or a pull request still landing is left for
  // next time, and the workspace is not remembered as prepared, so next time does it.
  if (!strict && (out.includes('CHECKOUT-PENDING') || out.includes('NO-CHECKOUT'))) {
    return;
  }

  /*
   * The pull request's head, landed. The script prints CHECKOUT-OK last whatever happened above
   * it, so a fetch that failed went by as a success: lte-pr-857 asked rancher/dashboard for
   * rancher/security-ui-exts's #857, stayed on main, and the run said "Made". CHECKOUT-PENDING is
   * also a clone still landing, so it is asked again for a minute before it is believed.
   */
  for (let tries = 1; (out.includes('CHECKOUT-PENDING') || out.includes('NO-CHECKOUT')) && tries < WS_CHECKOUT_TRIES; tries++) {
    say(ctx.pr ? 'waiting for the pull request to check out' : 'waiting for the clone');
    await new Promise((resolve) => setTimeout(resolve, WS_CHECKOUT_RETRY_MS));
    // Under the proof as the first try is: its fetch asks the credential service, which enforces it (R1).
    out = String(await inWorkspacePod(target, workspace, script, true, { proof: true }));
  }

  if (!out.includes('CHECKOUT-OK') && !out.includes('NO-CHECKOUT')) {
    throw new Error(`Setting up the checkout failed: ${ out.trim().slice(-200) }`);
  }
  if (out.includes('CHECKOUT-PENDING') || out.includes('NO-CHECKOUT')) {
    const why = out.split('\n').map((line) => line.trim()).filter((line) => line && !/^(CHECKOUT-|NO-CHECKOUT)/.test(line)).slice(-2).join(' ');

    throw new Error(ctx.pr
      ? `Pull request #${ ctx.pr }'s head did not check out, so the tree is not the change: ${ why.slice(-240) || 'git said nothing' }.`
      : `The checkout is not there yet: ${ why.slice(-240) || 'the clone has not landed' }.`);
  }
  wsSetup.prepared.set(workspace, { key: `${ target.pod }:${ target.restarts }:${ version }`, at: Date.now() });
}

// -- The steps ---------------------------------------------------------------------------------

const WS_STEPS = {
  // Forced: a setup checks the Bundle is there whatever the stamp says, and writes it only when it differs.
  async bundle(record) {
    await wsRenderBundle(record.name, { why: 'setup', force: true });
  },

  async namespace(record, say) {
    await wsFinishNamespace(record.name, record.title, say);
  },

  async pod(record, say) {
    await wsPodReady(record.name, say, WS_POD_WAIT_MS, { wanted: () => wsSetup.records.get(record.name) === record, ready: record.created });
  },

  async prepare(record, say) {
    await wsPrepareOnce(await wsPodReady(record.name, say, 60_000), record.name, record, say, { fresh: record.created });
  },

  // Until there are none left: a request that comes in while one starts adds to the list.
  async conversation(record, say) {
    for (let c = setupToStart(record)[0]; c; c = setupToStart(record)[0]) {
      say(`starting ${ c.title || c.id }`);
      // Nobody is watching a setup: a rollout's window is waited out rather than failed (paneWrite).
      await wsStartPane(record.name, c.id, c.cli, { patient: true });
      c.startedAt = new Date().toISOString();
    }
  },

  /*
   * The first message, seen taken: the queue file read and gone, with the pane running. A pane that
   * is running and has not read it - started before the message was queued, by a page or by hand -
   * never will, because claude reads the queue only when it starts; the message is typed into it
   * instead, and the queue file removed so a later restart does not say it twice.
   */
  async delivered(record, say) {
    const pending = setupToConfirm(record);

    if (!pending.length) {
      return;
    }
    const until = Date.now() + DELIVERY_WAIT_MS;

    for (const c of pending) {
      const name = c.title || c.id;
      let restarts = 0;

      say(`waiting for ${ name } to take its first message`);
      for (;;) {
        const state = await firstMessageState(c.id);

        if (state === 'taken') {
          c.takenAt = new Date().toISOString();
          break;
        }
        if (state === 'nopane') {
          // Its pane went before it read the queue: started again, it reads it as it starts.
          if (++restarts > 3) {
            throw new Error(`${ name }'s pane will not stay up, so its first message is still waiting.`);
          }
          await wsStartPane(record.name, c.id, c.cli, { patient: true });
        } else if (Date.now() >= until) {
          say(`${ name } started without reading its first message; typing it in`);
          const said = await typeIntoPane(c.id, c.prompt || '', { patient: true });

          if (said !== 'SENT') {
            throw new Error(`${ name } never took its first message, and sending it again failed: ${ PANE_SEND_FAILURE[said] || said || 'the agent did not answer' }.`);
          }
          await unqueueMessage(c.id, c.prompt || '').catch(() => {});
          c.delivery = 'typed';
          c.takenAt = new Date().toISOString();
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }
      c.prompt = '';
    }
  },
};

/** Carry one setup from the step it is on, until it is done, waiting, or due again later. */
async function wsSetupRun(name) {
  const record = wsSetup.records.get(name);

  while (record && setupDue(record) && wsSetup.records.get(name) === record) {
    const step = record.step;
    const say = (note) => {
      if (wsSetup.records.get(name) === record && setupNoted(record, note)) {
        wsSetupSave(record);
      }
    };

    try {
      await WS_STEPS[step](record, say);
      if (wsSetup.records.get(name) !== record) {
        return;
      }
      // A request that came in while the step ran may have taken the setup back to starting its
      // conversations; the step it ran is then not the one it is on, and is not what moves it.
      if (record.step === step) {
        setupAdvance(record, step);
      }
      if (record.state === 'done') {
        console.log(`[dev-api] workspace ${ name }: ${ record.note }`);
      }
    } catch (e) {
      if (wsSetup.records.get(name) !== record) {
        return;
      }
      setupFailed(record, e, Date.now(), { needs: e instanceof NeedsDashboard ? 'rancher-token' : '', final: !!e.final });
      console.log(`[dev-api] workspace ${ name }: ${ step } failed (${ record.state }${ record.retryAt ? `, again at ${ new Date(record.retryAt).toISOString() }` : '' }): ${ record.error }`);
    }
    wsSetupSave(record);
    workspaceMoved(name);
  }
}

/** Start carrying a setup now, here, if this process is the one that carries them. */
function wsSetupKick(name) {
  if (!auto.holder) {
    return;
  }
  if (wsSetup.running.has(name)) {
    wsSetup.again.add(name);

    return;
  }
  const run = wsSetupRun(name)
    .catch((e) => console.error(`[dev-api] workspace ${ name }: setup run failed:`, e.message || e))
    .finally(() => {
      wsSetup.running.delete(name);
      if (wsSetup.again.delete(name)) {
        wsSetupKick(name);
      }
    });

  wsSetup.running.set(name, run);
}

/** Every setup that is due, carried; finished ones forgotten once they have been kept long enough. */
const wsSetupTick = singleFlight(async() => {
  if (!auto.holder) {
    return;
  }
  wsSetupLoad();
  const now = Date.now();

  for (const record of [...wsSetup.records.values()]) {
    if (setupExpired(record, now)) {
      wsSetupForget(record.name);
      continue;
    }
    if (setupDue(record, now) && !wsSetup.running.has(record.name) && wsSetup.running.size < WS_SETUP_CONCURRENCY) {
      wsSetupKick(record.name);
    }
  }
});

/**
 * A setup, settled: done, failed, or waiting on something only a person can give. For the routes an
 * automation's script calls, which say in one line how it went. Null after `timeoutMs`.
 */
async function wsSetupSettled(name, timeoutMs = WS_POD_WAIT_MS + 10 * 60_000) {
  const until = Date.now() + timeoutMs;

  for (;;) {
    const record = wsSetup.records.get(name);

    if (!record) {
      return null;
    }
    if (record.state === 'done' || record.state === 'failed' || record.state === 'waiting') {
      return record;
    }
    if (Date.now() >= until) {
      return null;
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

// -- The routes' work -------------------------------------------------------------------------

/**
 * The repository a `doc` message's issue is in, for a workspace of `repo`; a 400 when the workspace is no docs
 * repository's that Start doc knows, or no issue is named. Asked before a new workspace is made and again for the words.
 */
function docMessageCheck(repo, issue, workspace) {
  const code = docsWorkCodeRepoOf(repo);

  if (!code) {
    throw failure(400, `A "doc" message is for a workspace of a docs repository Start doc knows, and ${ workspace } is one of ${ repo }.`);
  }
  if (!(issue > 0)) {
    throw failure(400, `A "doc" message is about an issue of ${ code }: send "issue".`);
  }

  return code;
}

/**
 * The words of a named first message, for the pull request it is about: the review, the review of
 * the new commits, and the address-the-feedback prompt with the person's edit of it if there is one
 * (Settings → prompts, `answerFeedback`) - or, for a fix, the issue it is about: My Work's "Start
 * fix". Written here so a script names the message rather than carrying a copy that goes stale.
 */
async function templatePrompt(template, {
  repo, pr, issue, workspace,
}) {
  if (template === 'ship') {
    // Live dev Phase 5b: the Live tab's Ship, for an experiment, with the two versions its bump is above as read now.
    if (!releaseRunnerRepo()) {
      throw failure(409, `Nothing is shipped from here: ${ devSettingsMissing('extensionRepo') }`);
    }
    if (repo !== releaseRunnerRepo()) {
      throw failure(400, `A "ship" message is for a checkout of ${ releaseRunnerRepo() }, and ${ workspace } is one of ${ repo }.`);
    }
    // Phase 5c: a checkout that cannot commit stops Ship here, said in the Live tab, rather than at the agent's step 6.
    await releaseVerifyShipCheck(workspace);
    const [main, index] = await Promise.all([releaseRunnerVersionAt('main', workspaceOwnerOf(workspace) || '').catch(() => ''), releaseRunnerIndex({ fresh: true })]);

    return releaseRunnerShipPrompt({ workspace, main, newest: index.newest });
  }
  // The person's edit of the action (action-registry.mjs's ids), filled with what is known here; else what shipped. The
  // person is whom the action is for (P2.11): the workspace's owner, else whoever asks.
  const person = workspace && workspaceOwnerOf(workspace) ? await workspacePersonOf(workspace) : defaultsPerson();
  const vars = {
    repo, workspace, pr: pr > 0 ? `#${ pr }` : '', prNumber: pr > 0 ? String(pr) : '', issue: issue > 0 ? `#${ issue }` : '', issueNumber: issue > 0 ? String(issue) : '',
    subject: pr > 0 ? `${ repo } PR #${ pr }` : `${ repo } issue #${ issue }`, context: pr > 0 ? `$CLAUDE_HARNESS_API/my-work/pr/${ pr }` : '', contextClause: pr > 0 ? ` - its context: $CLAUDE_HARNESS_API/my-work/pr/${ pr }.` : '.',
  };

  if (template === 'fix') {
    if (!(issue > 0)) {
      throw failure(400, 'A "fix" message is about an issue: send "issue", or name the workspace for one.');
    }
    const edited = await actionsEditedBody('fix-issue', person);

    return edited ? expandTemplate(edited, vars) : fixPrompt(issue, repo);
  }
  if (template === 'doc') {
    // My Work's "Start doc" (docs-work.mjs): the workspace is a checkout of the docs repository, and the issue is
    // one of the repository whose docs it holds, so the words name that one.
    const code = docMessageCheck(repo, issue, workspace);
    const edited = await actionsEditedBody('doc-issue', person);

    return edited ? expandTemplate(edited, {
      ...vars, repo: code, issueUrl: `https://github.com/${ code }/issues/${ issue }`, subject: `${ code } issue #${ issue }`, docsSkill: docsWorkSkillFor(code),
    }) : docsWorkPrompt(issue, code);
  }
  if (!(pr > 0)) {
    throw failure(400, `A "${ template }" message is about a pull request: send "pr", or name the workspace for one.`);
  }
  // A docs repository's pull request is reviewed and answered by the docs skills, whatever the code's words are.
  const docsWords = docsWorkPressPrompt({ review: 'full-review', 'review-again': 'review-new-commits', 'address-feedback': 'address-feedback' }[template], { repo, pr });

  if (docsWords) {
    return docsWords;
  }
  if (template === 'review' || template === 'review-again') {
    const edited = await actionsEditedBody(template === 'review' ? 'full-review' : 'review-new-commits', person);

    if (edited) {
      return expandTemplate(edited, vars);
    }

    return template === 'review' ? reviewPrompt(pr, repo) : reviewAgainPrompt(pr, repo);
  }
  const edited = await actionsEditedBody('address-feedback', person) || (await defaultsOf('prompts', person))?.answerFeedback || ANSWER_FEEDBACK_TEMPLATE;

  return expandTemplate(edited, vars);
}

/** Messages sent once (`message.once`): key -> where it went. Kept a month, on the shared disk. */
const WS_ONCE_FILE = path.join(WORKSPACES_ROOT, '.workspace-once.json');
const WS_ONCE_KEEP_MS = 30 * 24 * 60 * 60_000;

function wsOnceRead() {
  try {
    const held = JSON.parse(fs.readFileSync(WS_ONCE_FILE, 'utf8'));

    return held && typeof held === 'object' ? held : {};
  } catch {
    return {};
  }
}

function wsOnceWrite(key, value) {
  const now = Date.now();
  const held = Object.fromEntries(Object.entries(wsOnceRead()).filter(([, v]) => now - (Date.parse(v?.at || '') || 0) < WS_ONCE_KEEP_MS));

  held[key] = { ...value, at: new Date(now).toISOString() };
  try {
    const tmp = `${ WS_ONCE_FILE }.${ process.pid }.tmp`;

    fs.writeFileSync(tmp, JSON.stringify(held));
    fs.renameSync(tmp, WS_ONCE_FILE);
  } catch (e) {
    console.error('[dev-api] workspace: a sent-once key could not be kept:', e.message || e);
  }
}

/**
 * One sentence on what a request did, for the run's row of a script that made it: where the message
 * went, and - when the request waited (`?wait=`) - how the setup ended.
 */
function requestNote(name, conversation, record, settled) {
  const said = conversation ? (conversation.title || conversation.id) : '';

  if (conversation?.delivery === 'left') {
    return `${ said } is already open in ${ name }; it was left as it is.`;
  }
  if (conversation?.delivery === 'typed') {
    return `Sent to ${ said } in ${ name }.`;
  }
  const quiet = !conversation || conversation.delivery === 'none';
  const what = !conversation ? name
    : quiet ? `${ said } in ${ name }, with nothing said to it,`
      : `${ said } in ${ name }`;

  if (!settled || !record) {
    return quiet
      ? `${ what } is there; dev-api is setting the workspace up, and its page shows how far it has got.`
      : `${ what } has its message queued; dev-api starts it once the workspace is ready, and its page shows how far it has got.`;
  }
  if (record.state === 'done') {
    return quiet ? `${ what } is ready.` : `${ what } ${ conversation.reused ? 'was resumed with the message' : 'took its first message' }.`;
  }
  if (record.state === 'waiting') {
    return `${ what } is waiting: ${ record.error } It goes on by itself once that is given.`;
  }

  return `${ what } is not started: setting the workspace up stopped at "${ record.step }": ${ record.error } Retry it from the workspace's page.`;
}

/**
 * `POST /workspaces`: the workspace, made if it is not there, and the conversation with its first
 * message, registered - then the setup that carries the rest. See setupRequest for the body.
 */
async function workspaceRequest(body, req, { wait = 0, person = '' } = {}) {
  const asked = setupRequest(body);
  const once = asked.message?.once ? wsOnceRead()[asked.message.once] : null;

  // Sent before under this key: said where, and nothing is made or sent.
  if (once) {
    return {
      ...once, already: true, note: `Already sent, on ${ String(once.at).slice(0, 16).replace('T', ' ') }, to ${ once.title || once.conversation } in ${ once.name }.`,
    };
  }
  const instances = (await installations('workspaces'))?.items || [];
  const names = new Set([
    ...instances.map((i) => i.metadata?.labels?.[LABEL_WORKSPACE]).filter(Boolean),
    ...(workspaceDirs() || []),
  ]);
  const app = asked.app || LTE_APP;
  // Step 17: the name it resolves to, unless that is another repository's workspace of the same
  // number - then the work's own workspace, found by its labels, or a name of its own (setupPlace).
  const place = setupPlace(asked, resolveName(asked.name, app, names), workspacePlaces(instances), names, DEFAULT_REPO);
  const name = place.name;

  if (place.why !== 'asked') {
    console.log(`[dev-api] workspace ${ asked.name } of ${ asked.repo }: ${ place.why === 'found' ? 'its own workspace is' : 'the name is another repository\'s, so it is made as' } ${ name }`);
  }

  return wsLocked(name, async() => {
    // Asked again here, one request at a time: two requests with one key - a push and a re-request
    // in the same poll, each running the automation - both passed the check above before either had
    // written the key, and lte-pr-1255 got its new commits reviewed twice side by side.
    const sentBefore = asked.message?.once ? wsOnceRead()[asked.message.once] : null;

    if (sentBefore) {
      return { sentBefore };
    }
    // What another replica wrote, during a roll, before this one decides anything from it.
    wsSetupLoad();
    let instance = await k8s(`${ INSTANCES }/${ name }`).catch((e) => (e.status === 404 ? null : Promise.reject(e)));
    let created = false;

    if (instance?.metadata?.deletionTimestamp || wsDeletingNames().has(name)) {
      throw failure(409, `${ name } is being deleted. Ask again once it has gone.`);
    }
    if (!instance) {
      if (!asked.create) {
        throw failure(404, `There is no workspace called ${ name }.`);
      }
      // A `doc` message that cannot be written is refused before anything is made, not after its workspace is.
      if (asked.message?.template === 'doc') {
        docMessageCheck(String(asked.repo || DEFAULT_REPO), Number(asked.message.issue) || identityOf({ name }).issue, name);
      }
      // The person who made it, by their own principals when the page asked (P3, P-6): its pushes and its token are theirs.
      // Without a request, the person said for it, else whom the code runs for: the route's caller, the loop's person
      // (multi-user P2.4). A workspace is never made as nobody, to be given the newest workspace's owner (I5).
      const owner = req ? await secretOwnerOf(req).catch(() => '') : String(person || (await personActing())?.owner || '');

      if (!owner) {
        throw Object.assign(failure(409, `No person: a workspace is made only for someone, and ${ req ? 'this caller is nobody\'s' : 'nothing here names one' }.`), { noPerson: true });
      }
      instance = await wsMakeInstallation(name, { ...asked, app }, owner, instances);
      created = true;
    } else {
      // F17.4 & P6.3 (F18.5): if a workspace with this name already belongs to another person, refuse creation (409);
      // for stage actions (`create: false`), allow active collaborators (routing into caller's own conversation) and refuse Viewers (403).
      const existingOwner = String(instance.metadata?.labels?.['dev.rancher.io/owner'] || '');
      const callerOwner = req ? await secretOwnerOf(req).catch(() => '') : String(person || (await personActing())?.owner || '');

      if (existingOwner && callerOwner && existingOwner !== callerOwner) {
        if (asked.create !== false) {
          throw failure(409, 'That workspace name is taken.');
        }
        const caller = req ? await routeGuard.caller(req).catch(() => null) : null;
        const role = caller ? projectMembersCallerRole({ caller, workspace: instance, memberships: projectMembersState.current }) : 'none';

        if (role !== 'collaborator') {
          throw failure(403, 'You cannot run stage actions in this workspace.');
        }
      }
      if (asked.role && instance.metadata?.labels?.[LABEL_ROLE] !== asked.role) {
        await workspaceRole(name, asked.role).catch(() => {});
      }
    }

    // The setup first: a workspace just made is carried through whatever happens to the message,
    // so a conversation that cannot be registered (the agent pod restarting) does not leave an
    // Installation with nothing rendering it.
    const before = wsSetup.records.get(name);
    // A setup still going takes the new conversation on; otherwise a fresh one, carrying anything
    // an earlier one never got said.
    const live = before && (before.state === 'working' || before.state === 'waiting');
    const record = live ? before : newSetup(asked, { name, created, context: identityContext(identityOf(instance || { name })) });
    const by = callerWriteName(req);

    // Who asked for it last, when the page's request came through the aggregator (C4a).
    if (by) {
      record.by = by;
    }

    if (!live && before) {
      for (const c of setupToConfirm(before)) {
        record.conversations.push(c);
      }
    }
    if (live && asked.title && !record.title) {
      record.title = asked.title;
    }
    wsSetupSave(record);
    wsSetupKick(name);
    workspaceMoved(name);

    const repo = String(instance?.spec?.values?.repo || asked.repo || DEFAULT_REPO);
    // What the workspace is for, from its labels (step 17): the number a template is about when the message names none.
    const identity = identityOf(instance || { name });
    const message = asked.message?.template
      ? {
        ...asked.message,
        prompt: await templatePrompt(asked.message.template, {
          repo, pr: asked.message.pr || identity.pr, issue: asked.message.issue || identity.issue, workspace: name,
        }),
      }
      : asked.message;
    const conversation = message ? await wsConversation(name, message) : null;

    if (conversation) {
      addConversation(record, conversation, message);
      wsSetupSave(record);
      wsSetupKick(name);
    }
    console.log(`[dev-api] workspace ${ name }: ${ created ? 'made' : 'asked for' }${ conversation ? `, ${ conversation.title || conversation.id } ${ conversation.delivery }` : '' }`);

    const pr = message?.pr || identity.pr;
    const issue = message?.issue || identity.issue;

    // Starting assessment on an issue (from automations or workspace creation): move its project
    // board status forward to Working / In Progress (no-op if already there or beyond). Never for a
    // `doc`: its issue is in another repository than the workspace's, and its code moved its board.
    if (issue > 0 && message?.template !== 'doc' && (created || message?.template === 'fix')) {
      ghWrite({ action: 'set-issue-status', item: { repo, number: issue }, wanted: ['working', 'in progress'] }).catch(() => {});
    }

    // A review started is a review starting, on the record the review stage reads, until the
    // agent's own skill reports where it is.
    if (message?.template === 'review' && pr && (conversation.delivery === 'queued' || conversation.delivery === 'typed')) {
      const previous = (await readReview(repo, pr, 'run.json').catch(() => null)) || {};

      await writeReview(repo, pr, 'run.json', {
        pr, repo, project: name, state: 'starting', note: 'started; dev-api is setting up the workspace', startedAt: previous.startedAt || new Date().toISOString(), updatedAt: new Date().toISOString(),
      }).catch(() => {});
      rememberReviewWorkspace(pr, { project: name });
    }
    if (message?.once && conversation && conversation.delivery !== 'left') {
      wsOnceWrite(message.once, { name, conversation: conversation.id, title: conversation.title || '' });
    }

    return { name, created, conversation, record, repo, instance };
  }).then(async({
    name, created, conversation, record, repo, instance, sentBefore,
  }) => {
    if (sentBefore) {
      return {
        ...sentBefore, already: true, note: `Already sent, on ${ String(sentBefore.at).slice(0, 16).replace('T', ' ') }, to ${ sentBefore.title || sentBefore.conversation } in ${ sentBefore.name }.`,
      };
    }
    // Out of the lock: waiting for the setup must not hold back the next request for this workspace.
    const settled = wait > 0 ? await wsSetupSettled(name, Math.min(wait, 1500) * 1000) : null;
    const now = settled || wsSetup.records.get(name) || record;

    return {
      name,
      namespace:    `dev-${ name }`,
      created,
      app:          instance?.spec?.app || asked.app || LTE_APP,
      repo,
      conversation: conversation ? {
        id: conversation.id, title: conversation.title || '', ...(conversation.cli ? { cli: conversation.cli } : {}), reused: !!conversation.reused, delivery: conversation.delivery,
      } : null,
      setup:        setupSummary(now),
      waiting:      now?.state === 'waiting' || undefined,
      note:         requestNote(name, conversation, now, !!settled),
    };
  });
}

/**
 * Prepare a workspace's pod, one preparation per tree at a time - a setup, a page opening it and a +
 * pressed in the same second would otherwise fetch, check out and install over each other - and
 * not at all when it was fully prepared within the hour for the same pod, container restarts and
 * skills (the page's ready stamp, held here). `fresh` and `force` always prepare.
 */
function wsPrepareOnce(target, name, opts, say, { fresh = false, force = false, strict = true } = {}) {
  return wsLocked(`${ name }\u0000prepare`, async() => {
    const key = `${ target.pod }:${ target.restarts }:${ seedMark(await seedVersion(await workspacePersonOf(name)), opts.context || identityContext(workspaceIdentity(name)), name) }`;
    const held = wsSetup.prepared.get(name);

    if (!fresh && !force && held?.key === key && Date.now() - held.at < 60 * 60_000) {
      return { skipped: true };
    }
    // As the workspace's owner (multi-user P2.4): its author and its token are theirs, never the newest workspace's.
    await personAs(workspaceOwnerOf(name), () => wsPrepare(target, name, opts, say, { strict }));

    return { skipped: false };
  });
}

/** A workspace's owner label, from the informer's copy; '' for one nobody owns or the informer does not have. */
function workspaceOwnerOf(name) {
  const inst = (kubeList('instances')?.items || []).find((i) => (i.metadata?.labels?.[LABEL_WORKSPACE] || i.metadata?.name) === name);

  return String(inst?.metadata?.labels?.['dev.rancher.io/owner'] || '');
}

/**
 * Prepare a workspace now, for a page opening it, or for a + about to start a pane in it. Its pod
 * need only be up; a checkout still landing is left for the next time rather than failed, as the
 * page always did.
 */
async function workspacePrepare(name, force = false) {
  // Not woken: a page opening a stopped workspace starts it itself, or does not.
  const target = await wsPodReady(name, () => {}, 0, { wake: false }).catch(() => null);

  if (!target) {
    throw failure(409, `${ name } has no pod that is up yet.`);
  }
  const { skipped } = await wsPrepareOnce(target, name, {}, () => {}, { force, strict: false });

  return { name, prepared: true, skipped };
}

/*
 * The skill rollout: when the seed's version moves, every running workspace is prepared again, once,
 * by the lease holder (seed-rollout.mjs says why it is no longer each tab's). The version last rolled
 * out is kept in SEED_ROLLOUT_FILE, which is also what a process that is not the holder answers
 * /agent-seed/rollout from. A save is rolled out at once (kickSeedRollout); a commit to the skills
 * repository, or a save another process served, within SEED_ROLLOUT_EVERY_MS. Since P2.11 there is one per
 * workspace owner, by the name their record goes by, and the file keeps each under `owners`.
 */
const SEED_ROLLOUT_FILE = path.join(WORKSPACES_ROOT, '.seed-rollout.json');
const SEED_ROLLOUT_EVERY_MS = 60_000;

function readSeedRollouts() {
  try {
    const owners = JSON.parse(fs.readFileSync(SEED_ROLLOUT_FILE, 'utf8'))?.owners;

    return owners && typeof owners === 'object' ? owners : {};
  } catch {
    return {};
  }
}

function readSeedRollout(owner = '') {
  return readSeedRollouts()[owner] || null;
}

function seedRolloutRunning() {
  return (registrarDoc?.workspaces || []).filter((w) => (w.cluster || 'local') === 'local' && !w.preview && w.state === 'running');
}

/** Whose rollout each running workspace is in, read as a check starts. */
let seedRolloutOwners = new Map();

const skillRollout = seedRollouts({
  owners: async() => {
    seedRolloutOwners = new Map(await Promise.all(seedRolloutRunning().map(async(w) => [w.name, String((await people.byOwner(w.owner).catch(() => null))?.owner || '')])));

    return [...seedRolloutOwners.values()];
  },
  version: async(owner) => seedVersion(defaultsPerson(owner ? await people.byOwner(owner) : null)),
  running: (owner) => seedRolloutRunning().filter((w) => seedRolloutOwners.get(w.name) === owner).map((w) => w.name),
  prepare: async(name) => {
    const { skipped } = await workspacePrepare(name);

    console.log(`[dev-api] skill rollout: ${ name } ${ skipped ? 'already had this seed' : 'prepared' }`);
  },
  load: readSeedRollout,
  save: (owner, record) => {
    try {
      fs.writeFileSync(SEED_ROLLOUT_FILE, JSON.stringify({ owners: { ...readSeedRollouts(), [owner]: record } }));
    } catch (e) {
      console.error('[dev-api] skill rollout: its record could not be written:', e.message || e);
    }
  },
  publish: () => hubPublish((p) => p === '/agent-seed/rollout'),
  log:     (line) => console.log(`[dev-api] skill rollout: ${ line }`),
});

/** The last reason a check failed, so a seed that cannot be read (no GitHub token) is said once, not every minute. */
let seedRolloutError = '';

/** Compare and, when the seed moved, roll it out: the lease holder only, so it happens once. */
function kickSeedRollout() {
  if (auto.holder) {
    skillRollout.check().then(() => {
      seedRolloutError = '';
    }, (e) => {
      if (String(e?.message || e) !== seedRolloutError) {
        seedRolloutError = String(e?.message || e);
        console.error('[dev-api] skill rollout: the seed\'s version could not be read:', seedRolloutError);
      }
    });
    // Only with a skills repository set, and a failure said once until it changes: unset is quiet (P2's R20 found
    // this line every minute on a fresh install).
    if (aiSkillsRepo()) {
      syncAutomationsFromRepo().then(() => {
        automationsSyncError = '';
      }, (e) => {
        if (String(e?.message || e) !== automationsSyncError) {
          automationsSyncError = String(e?.message || e);
          console.error('[dev-api] automations sync failed:', automationsSyncError);
        }
      });
    }
  }
}

/** The last reason the automations sync failed, said once. */
let automationsSyncError = '';

/** Where the rollout is: this process's own if it holds the lease, else what the holder wrote. */
function seedRolloutAnswer(owner = '') {
  return auto.holder ? skillRollout.answer(owner) : (readSeedRollout(owner) || skillRollout.answer(owner));
}

/** Which nav group a workspace is in, on its Installation. */
async function workspaceRole(name, role) {
  if (!/^[a-z][a-z0-9-]{0,30}$/.test(role)) {
    throw failure(400, `"${ String(role).slice(0, 40) }" is not a role.`);
  }
  await k8s(`${ INSTANCES }/${ name }`, { method: 'PATCH', body: JSON.stringify({ metadata: { labels: { [LABEL_ROLE]: role } } }) })
    .catch((e) => Promise.reject(e.status === 404 ? failure(404, `There is no workspace called ${ name }.`) : e));

  return { name, role };
}

/** Start or stop a workspace: its pod. Starting writes the product's objects again, as setup does. */
async function workspaceRunning(name, running) {
  const namespace = `dev-${ name }`;
  const url = `/apis/apps/v1/namespaces/${ namespace }/deployments/${ namespace }`;

  if (!(await k8s(url).catch(() => null))) {
    throw failure(404, `${ name } has no Deployment to ${ running ? 'start' : 'stop' }.`);
  }
  if (running) {
    await wsFinishNamespace(name, '', () => {}).catch((e) => console.error(`[dev-api] workspace ${ name }: its objects could not be written on start:`, e.message || e));
  }
  await k8s(url, { method: 'PATCH', body: JSON.stringify({ spec: { replicas: running ? 1 : 0 } }) });
  workspaceMoved(name);
  kickStatusTick();

  return { name, running };
}

// ── A workspace's start (designs/workspace-start, 2026-12-09) ───────────────────────────────────
//
// From a start until the workspace container runs, the page draws where the start is (GET
// /workspaces/<name>/start), and the lease holder restarts a start that stalls, once (wsStartTick).
// workspace-start.mjs reads the pod and decides; what is here is the reads, each start's record and
// the restart. The record is in memory: dev-api runs one replica, a start lasts seconds to minutes, and
// a start nobody told dev-api about (a rollout, a node restart, this process starting) gets its record
// when it is first seen, so a lost record costs only the time already waited.

/** How often the lease holder looks at the starts: half START_CONFIRM_MS, so the two reads that agree are 10 s apart. */
const WS_START_TICK_MS = 5_000;

/** The longest a restart waits for the Deployment to have taken its pod away before it asks for one again. */
const WS_START_SETTLE_MS = 30_000;

/** Each local workspace's start: name -> { startedAt, manual, restarted, due } (workspace-start.mjs, startDecide). */
const wsStarts = new Map();

/** The workspaces whose restart is between its two writes: a read that finds no replicas then must not end the record. */
const wsStartRestarting = new Set();

/**
 * Restarts whose second write failed, by their record: the Deployment's generation once the restart
 * wrote 0. The workspace is left with no pod and no person asked for that, so the next look writes 1
 * again (wsStartFinish).
 */
const wsStartUnfinished = new WeakMap();

/**
 * The lease holder's look at every start, every WS_START_TICK_MS: the starts it has a record of, and
 * every local workspace the registrar says wants a pod and has none ready. A start found past its
 * step's limit by two reads 10 s apart is restarted, once (startDecide). Nothing it reads is thrown out
 * of it.
 */
const wsStartTick = singleFlight(async() => {
  if (!auto.holder) {
    return;
  }
  const rows = new Map((await registrarAnswer()).workspaces.map((w) => [w.name, w]));
  const names = new Set(wsStarts.keys());

  for (const row of rows.values()) {
    if (wsStartLocal(row) && row.replicas > 0 && !(row.ready > 0)) {
      names.add(row.name);
    }
  }
  for (const name of names) {
    if (!wsStartLocal(rows.get(name))) {
      wsStarts.delete(name);
      continue;
    }
    if (wsStartRestarting.has(name)) {
      continue;
    }
    try {
      const held = wsStarts.get(name);
      const { generation, reading } = await wsStartRead(name, held?.startedAt || 0, false);

      // Asked for, stopped or restarted while it read: the next look reads it again.
      if (wsStarts.get(name) !== held || wsStartRestarting.has(name)) {
        continue;
      }
      if (wsStartUnfinishedNow(name, held, reading, generation)) {
        await wsStartFinish(name, held);
        continue;
      }
      const now = Date.now();
      const record = wsStartKeep(name, held, reading, now);

      if (!record || reading.stopped || reading.running) {
        continue;
      }
      const decided = startDecide(startVerdict(reading, record, now), record, now);

      wsStarts.set(name, decided.record);
      if (decided.restart) {
        wsStartRestart(name, decided.record);
      }
    } catch (e) {
      console.error(`[dev-api] reading ${ name }'s start:`, e.message || e);
    }
  }
});

/** A registrar row whose pod this process can read: local, and not a preview. */
function wsStartLocal(row) {
  return !!row && !row.preview && (row.cluster || 'local') === 'local';
}

/**
 * Where a workspace's start is now: whether it has a Deployment, its generation, and startReading's
 * answer from its replica count, its newest pod, that pod's events and, with `logs`, the workspace container's last
 * three lines when a container keeps stopping. Events are read only for a pod that is there and not
 * running yet, so a running workspace costs two reads.
 */
async function wsStartRead(name, startedAt = 0, logs = true) {
  const namespace = `dev-${ name }`;
  const [deployment, pods] = await Promise.all([
    k8s(`/apis/apps/v1/namespaces/${ namespace }/deployments/${ namespace }`).catch((e) => (e.status === 404 ? null : Promise.reject(e))),
    k8s(`/api/v1/namespaces/${ namespace }/pods?labelSelector=${ encodeURIComponent(`${ LABEL_WORKSPACE }=${ name }`) }`),
  ]);
  const replicas = Number(deployment?.spec?.replicas) || 0;
  // The Deployment's own pods: a release Job's in lte-live's namespace carries the workspace label too.
  const selector = Object.entries(deployment?.spec?.selector?.matchLabels || {});
  const own = (pods?.items || []).filter((p) => selector.every(([key, value]) => p.metadata?.labels?.[key] === value));
  // The newest; on a tie, one that is not on its way out.
  const pod = own.sort((a, b) => String(b.metadata?.creationTimestamp || '').localeCompare(String(a.metadata?.creationTimestamp || ''))
    || (a.metadata?.deletionTimestamp ? 1 : 0) - (b.metadata?.deletionTimestamp ? 1 : 0))[0] || null;
  const read = (events = [], logTail = '') => startReading({
    replicas, pod, events, startedAt, logTail, now: Date.now(),
  });
  let reading = read();

  const generation = Number(deployment?.metadata?.generation) || 0;

  if (reading.stopped || reading.running || !pod || pod.metadata?.deletionTimestamp) {
    return { deployment: !!deployment, generation, reading };
  }
  const podName = pod.metadata.name;
  const events = (await k8s(`/api/v1/namespaces/${ namespace }/events?fieldSelector=${ encodeURIComponent(`involvedObject.name=${ podName }`) }`).catch(() => null))?.items || [];

  reading = read(events);
  if (logs && reading.problem?.cause === 'crash') {
    const names = (pod.spec?.containers || []).map((c) => c.name);
    const log = `/api/v1/namespaces/${ namespace }/pods/${ podName }/log?container=${ names.includes('workspace') ? 'workspace' : names[0] }&tailLines=3`;
    // The run that stopped says why; a container that has not stopped yet has only its current one.
    const tail = await k8sText(`${ log }&previous=true`).catch(() => k8sText(log)).catch(() => '');

    reading = read(events, tail);
  }

  return { deployment: !!deployment, generation, reading };
}

/**
 * The record a start keeps after a read: none once the workspace runs or is stopped, and a new one,
 * timed from now, for a start nobody asked dev-api for (a rollout, a node restart). `held` is the
 * record the read was made with: a record replaced while it read (a start or a stop asked for, a
 * restart made) is newer than the read and is left alone, as is one whose restart is half done, or
 * `unfinished` (its second write failed: wsStartUnfinishedNow). Answers the record to judge the read
 * by, or null.
 */
function wsStartKeep(name, held, reading, now = Date.now(), unfinished = false) {
  const current = wsStarts.get(name);

  if (current !== held || wsStartRestarting.has(name)) {
    return current || null;
  }
  if (!unfinished && (reading.stopped || reading.running)) {
    wsStarts.delete(name);

    return held || null;
  }
  if (held) {
    return held;
  }
  const record = {
    startedAt: now, manual: false, restarted: null, due: null,
  };

  wsStarts.set(name, record);

  return record;
}

/** GET /workspaces/<name>/start: where a local workspace's start is, for its page to draw. Every field is there; one that does not apply is '' or null. */
async function wsStartAnswer(name) {
  const row = (await registrarAnswer()).workspaces.find((w) => w.name === name) || null;
  const answer = (verdict, record = null) => ({
    name,
    state:        verdict.state,
    step:         verdict.step || '',
    since:        verdict.since || null,
    images:       verdict.images || null,
    cause:        verdict.cause || '',
    quote:        verdict.quote || '',
    restarted:    record?.restarted || null,
    runningSince: verdict.runningSince || null,
    startedAt:    record?.startedAt || null,
  });

  if (row && !wsStartLocal(row)) {
    return answer({ state: 'unknown' });
  }
  const held = wsStarts.get(name);
  const { deployment, generation, reading } = await wsStartRead(name, held?.startedAt || 0);

  if (!deployment) {
    wsStarts.delete(name);
    if (!row) {
      throw failure(404, `There is no workspace called ${ name }.`);
    }

    // A tree with nothing made for it is stopped; one being made or removed has its setup or removal to say where it is.
    return answer({ state: row.state === 'stopped' ? 'stopped' : 'unknown' });
  }
  const now = Date.now();
  const unfinished = wsStartUnfinishedNow(name, held, reading, generation);
  const record = wsStartKeep(name, held, reading, now, unfinished);
  // Between a restart's two writes the Deployment wants no pod for a moment (longer when the second
  // failed, until the next look makes it): still this start, at its first step.
  const shown = reading.stopped && (unfinished || wsStartRestarting.has(name)) ? {
    step: 'pod', since: record?.restarted?.at || now, images: null, problem: null, quote: '',
  } : reading;
  const verdict = startVerdict(shown, record || {}, now);

  return answer(verdict, verdict.state === 'stopped' ? null : record);
}

/**
 * Start or stop, as a person's page asks: a start begins its record, and `manual` (the page's
 * Restart, a stop then a start) leaves nothing to restart automatically; a stop ends it. Kept once
 * the Deployment is written, so no read in between finds it stopped and ends the new record.
 */
/** F18.6: when an administrator acts on another person's workspace, require a non-empty reason and emit a structured audit line. */
async function wsRequireAdminReasonIfOther(name, req, body, action) {
  const caller = req ? await routeGuard.caller(req).catch(() => null) : null;

  if (!caller || caller.admin !== true) {
    return;
  }
  const inst = await k8s(`${ INSTANCES }/${ name }`).catch(() => null);
  const targetOwner = String(inst?.metadata?.labels?.['dev.rancher.io/owner'] || '');

  if (!targetOwner || (caller.names || []).includes(targetOwner)) {
    return;
  }
  if (projectMembersCallerRole({ caller, workspace: inst || { name, owner: targetOwner }, memberships: projectMembersState.current }) === 'collaborator') {
    return;
  }
  const reason = routeGuardAdminReason(req, body);

  if (!reason) {
    throw failure(400, ROUTE_GUARD_ADMIN_REASON_MESSAGE);
  }
  console.log(`[dev-api] admin-audit ${ JSON.stringify(routeGuardAdminAudit({
    actor: caller.username || (caller.names || [])[0] || caller.class, targetOwner, action, resource: name, reason,
  })) }`);
}

/** Shared handlers for `/people*` and `/access*` routes (P5.3). */
async function accessPeopleListNow() {
  const [usersRes, instances, records] = await Promise.all([
    meUsers.get().catch(() => null),
    k8s(`${ INSTANCES }?labelSelector=${ LABEL_WORKSPACE }`).then((l) => l?.items || []).catch(() => []),
    people.people().catch(() => []),
  ]);
  const users = Array.isArray(usersRes) ? usersRes : (usersRes?.items || []);

  return accessPeopleList({
    k8s,
    users,
    records:   records || [],
    instances,
    isAdmin:   async(uid) => (await callerClass.adminOf({ user: uid, groups: ['system:authenticated', 'system:cattle:authenticated'] }).catch(() => false)) === true,
  });
}

async function accessPeopleGrantUserNow(userId, displayName, req, fn = accessPeopleGrantUser) {
  const [caller, usersRes] = await Promise.all([
    req ? routeGuard.caller(req).catch(() => null) : null,
    !String(displayName || '').trim() ? meUsers.get().catch(() => null) : null,
  ]);
  const users = Array.isArray(usersRes) ? usersRes : (usersRes?.items || []);

  return fn({
    k8s,
    userId:       String(userId || ''),
    displayName:  String(displayName || ''),
    users,
    actorUserId:  String(caller?.username || ''),
    ensurePerson: async({ userId: uid }) => personMade({ userId: uid }).catch(() => null),
  });
}

async function accessPeopleRevokeUserNow(userId, body, req) {
  const caller = await routeGuard.caller(req).catch(() => null);
  const usersRes = await meUsers.get().catch(() => null);
  const users = Array.isArray(usersRes) ? usersRes : (usersRes?.items || []);
  const isAdmin = async(uid) => (await callerClass.adminOf({ user: uid, groups: ['system:authenticated', 'system:cattle:authenticated'] }).catch(() => false)) === true;

  return accessPeopleRevokeUser({
    k8s,
    userId,
    actorUserId: String(caller?.username || ''),
    reason:      routeGuardAdminReason(req, body),
    isAdmin,
    adminCount:  async() => {
      let n = 0;

      for (const u of users) {
        if (u?.metadata?.name && await isAdmin(u.metadata.name)) {
          n += 1;
        }
      }

      return n;
    },
    instances:   async() => (await k8s(`${ INSTANCES }?labelSelector=${ LABEL_WORKSPACE }`).catch(() => ({ items: [] })))?.items || [],
  });
}

async function accessPeopleSearchUsersNow(url) {
  const usersRes = await meUsers.get().catch(() => null);

  return accessPeopleSearchRancherUsers({
    users: Array.isArray(usersRes) ? usersRes : (usersRes?.items || []),
    query: url.searchParams.get('q') || '',
    limit: Number(url.searchParams.get('limit')) || 25,
  });
}

async function accessPeopleSearchGroupsNow(url) {
  const list = await k8s('/apis/management.cattle.io/v3/groups').catch(() => ({ items: [] }));

  return accessPeopleSearchRancherGroups({
    groups: list?.items || [],
    query:  url.searchParams.get('q') || '',
    limit:  Number(url.searchParams.get('limit')) || 25,
  });
}

/** S18 revocation sweep: scale down workloads of any user who no longer has Workbench access. */
async function accessPeopleSweepRun() {
  const [records, instances, bindings] = await Promise.all([
    people.people().catch(() => []),
    k8s(`${ INSTANCES }?labelSelector=${ LABEL_WORKSPACE }`).then((l) => l?.items || []).catch(() => []),
    accessPeopleBindings(k8s).catch(() => ({ userBindings: [], groupBindings: [] })),
  ]);
  const directSet = new Set((bindings.userBindings || []).map((b) => b.userId));
  const hasGroup = (bindings.groupBindings || []).length > 0;

  return accessPeopleRevocationSweep({
    k8s,
    records:   records || [],
    instances,
    hasAccess: async(uid) => {
      if (directSet.has(uid)) {
        return true;
      }
      const subject = { user: uid, groups: ['system:authenticated', 'system:cattle:authenticated'] };

      if ((await callerClass.adminOf(subject).catch(() => false)) === true) {
        return true;
      }
      if (hasGroup) {
        const res = await k8s('/apis/authorization.k8s.io/v1/subjectaccessreviews', {
          method: 'POST',
          body:   JSON.stringify({
            apiVersion: 'authorization.k8s.io/v1',
            kind:       'SubjectAccessReview',
            spec:       { user: uid, resourceAttributes: { namespace: NAMESPACE, verb: 'get', group: 'ui.dev-extension.rancher.io', resource: 'devapis', subresource: 'proxy' } },
          }),
        }).catch(() => null);

        if (res?.status?.allowed === true) {
          return true;
        }
      }

      return false;
    },
    log: (line) => console.log(`[dev-api] access-revoke: ${ line }`),
  });
}

/** P6.1 + P6.2: cached project memberships, 60 s sync + immediate trigger, and S31 stale edit RoleBinding cleanup. */
const projectMembersState = { current: null };

const projectMembersSyncRun = singleFlight(async() => {
  const [records, instances, usersRes] = await Promise.all([
    people.people().catch(() => []),
    k8s(`${ INSTANCES }?labelSelector=${ LABEL_WORKSPACE }`).then((l) => l?.items || []).catch(() => []),
    meUsers.get().catch(() => null),
  ]);
  const users = Array.isArray(usersRes) ? usersRes : (usersRes?.items || []);
  const displayNames = accessPeopleOwnerDisplayNames({ users, records: records || [] });
  const memberships = await projectMembersLoadAll({ k8s, records: records || [] });
  const prevMemberships = projectMembersState.current;

  projectMembersState.current = memberships;

  return projectMembersSync({
    k8s,
    fs,
    path,
    memberships,
    prevMemberships,
    instances,
    previewApp:        PREVIEW_APP,
    displayNameOf:     (uid, owner) => displayNames.get(uid) || displayNames.get(owner) || owner || uid,
    homeOf:            (uid) => `${ PERSON_RECORD_MOUNTS.users }/${ uid }`,
    listConversations: async(uid, wsNames) => {
      const rec = (records || []).find((r) => r.userId === uid);
      const had = rec ? agentsHeldPods.get(String(rec.owner || '')) : null;
      const wsSet = new Set(wsNames);

      return (had?.held?.conversations || [])
        .filter((c) => c?.id && wsSet.has(String(c.workspace || '')))
        .map((c) => ({ id: String(c.id), workspace: String(c.workspace || '') }));
    },
    endConversation: async(uid, cid) => {
      const rec = (records || []).find((r) => r.userId === uid);

      if (!rec) {
        return false;
      }
      const ns = personPodNamespace(rec);
      const client = ns ? agentsApiOwn.of(rec.owner, ns) : agentsApiClient;
      const res = await client.call('/conversations/end', { method: 'POST', body: JSON.stringify({ id: cid }) }).catch(() => null);

      return res !== null;
    },
    audit: (entry) => console.log(`[dev-api] share-audit ${ JSON.stringify(entry) }`),
    log:   (line) => console.log(`[dev-api] project-members: ${ line }`),
  });
});

async function admissionConfigReconcileRun() {
  return admissionConfigReconcile({
    k8s,
    namespace:     NAMESPACE,
    liveWorkspace: LIVE_SLOT_WORKSPACE,
    instancesPath: INSTANCES,
  });
}

async function collabExecReconcileEditRun() {
  const nsList = await k8s(`/api/v1/namespaces?labelSelector=${ encodeURIComponent(LABEL_WORKSPACE) }`).catch(() => ({ items: [] }));

  return collabExecReconcileStaleEditBindings({
    k8s,
    namespaces: nsList?.items || [],
    log:        (line) => console.log(`[dev-api] collab-exec: ${ line }`),
  });
}

async function wsStartAsked(name, running, manual = false) {
  if (running) {
    const nsObj = await k8s(`/api/v1/namespaces/dev-${ name }`).catch(() => null);

    if (nsObj && !personProjectIsExcludedNamespace(`dev-${ name }`) && !admissionConfigNamespaceProvenance(nsObj, name) && nsObj.metadata?.labels?.[LABEL_WORKSPACE] !== name) {
      throw failure(409, `Namespace dev-${ name } is not managed by Workbench and cannot be started.`);
    }
  }
  // Theirs stands over a restart still to finish, whichever they asked for.
  wsStartUnfinished.delete(wsStarts.get(name));
  const answer = await workspaceRunning(name, running);

  if (running) {
    wsStarts.set(name, {
      startedAt: Date.now(), manual, restarted: null, due: null,
    });
  } else {
    wsStarts.delete(name);
  }

  return answer;
}

/**
 * Whether `held`'s restart is still to finish: its second write failed, the Deployment is at the 0 the
 * restart wrote with nothing written to it since (its generation), and the record is still the
 * workspace's (a person's Stop or Start replaces it). Anything else and the restart is no longer
 * dev-api's to finish, so it is forgotten.
 */
function wsStartUnfinishedNow(name, held, reading, generation) {
  if (!wsStartUnfinished.has(held)) {
    return false;
  }
  if (wsStarts.get(name) === held && reading.stopped && wsStartUnfinished.get(held) === generation) {
    return true;
  }
  wsStartUnfinished.delete(held);

  return false;
}

/** One write of a restart: the Deployment's `spec.replicas` and nothing else, not through workspaceRunning, which writes the workspace's objects again (pm W9). */
function wsStartScale(name, replicas) {
  return k8s(`/apis/apps/v1/namespaces/dev-${ name }/deployments/dev-${ name }`, { method: 'PATCH', body: JSON.stringify({ spec: { replicas } }) });
}

/** A restart's second write, made again on a later look after it failed. A failure again is logged, and the next look tries again. */
async function wsStartFinish(name, record) {
  try {
    await wsStartScale(name, 1);
  } catch (e) {
    console.error(`[dev-api] restarting ${ name }, writing 1 again:`, e.message || e);

    return;
  }
  wsStartUnfinished.delete(record);
  if (wsStarts.get(name) === record) {
    wsStarts.set(name, { ...record, startedAt: Date.now() });
  }
  console.log(`[dev-api] restarted ${ name }: ${ record.restarted?.step } took too long (its second write failed once, and was made again)`);
  workspaceMoved(name);
  kickStatusTick();
}

/**
 * The one automatic restart: the Deployment to 0, then, once it has taken its pod away (or after
 * WS_START_SETTLE_MS), back to 1. Two writes made at once can reach the controller as one, which
 * changes nothing. A record replaced meanwhile is a person's Stop or Start, and theirs stands: the
 * second write is not made. A second write that fails is made again by the next look
 * (wsStartUnfinished), so a restart never leaves a workspace stopped.
 */
async function wsStartRestart(name, record) {
  const url = `/apis/apps/v1/namespaces/dev-${ name }/deployments/dev-${ name }`;
  let generation = null;

  wsStartRestarting.add(name);
  try {
    generation = Number((await wsStartScale(name, 0))?.metadata?.generation) || 0;

    for (const until = Date.now() + WS_START_SETTLE_MS; Date.now() < until;) {
      const seen = await k8s(url).catch(() => null);

      if (seen && (Number(seen.status?.observedGeneration) || 0) >= generation && !(Number(seen.status?.replicas) > 0)) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    if (wsStarts.get(name) !== record) {
      return;
    }
    await wsStartScale(name, 1);
    wsStarts.set(name, { ...record, startedAt: Date.now() });
    console.log(`[dev-api] restarted ${ name }: ${ record.restarted?.step } took too long`);
  } catch (e) {
    const unfinished = generation !== null && wsStarts.get(name) === record;

    if (unfinished) {
      wsStartUnfinished.set(record, generation);
    }
    console.error(`[dev-api] restarting ${ name }:`, e.message || e, ...(unfinished ? ['(it has no pod now: the next look writes 1 again)'] : []));
  } finally {
    wsStartRestarting.delete(name);
    workspaceMoved(name);
    kickStatusTick();
  }
}

/*
 * Workspaces being removed, so that a removed workspace stays removed.
 *
 * Deleting one used to take the tree straight after asking for the Installation to go, while the
 * workspace's pod was still running on it - and the pod, on its way out, wrote into its hostPath
 * again. A stub tree came back, the registrar listed the tree as a workspace (a tree IS a workspace
 * to it), and the row the delete had just taken off the nav came back; a second delete, with the
 * pod gone by then, was what finally removed it.
 *
 * Now a delete that takes the tree is written down here first. The registrar leaves the name out
 * from that moment, the tree is removed only once nothing is left that could write to it - the
 * Installation, the namespace and every pod of the workspace gone - and once more a minute later if
 * anything made it again. The record is on the shared disk, so a teardown a restart interrupted is
 * finished by the next process. A new workspace of the same name is refused until it is done.
 */
const WS_DELETING_FILE = path.join(WORKSPACES_ROOT, '.workspace-deleting.json');
/** How long a removed workspace's pod is waited for before its tree is taken anyway. */
const WS_DELETE_WAIT_MS = 10 * 60_000;
/** How long after its tree went a removed workspace is still kept out of the list and watched. */
const WS_DELETE_GRACE_MS = 90_000;
const WS_DELETE_TICK_MS = 15_000;
const wsTeardowns = new Map();

function wsDeletingRead() {
  try {
    const held = JSON.parse(fs.readFileSync(WS_DELETING_FILE, 'utf8'));

    return held && typeof held === 'object' && !Array.isArray(held) ? held : {};
  } catch {
    return {};
  }
}

function wsDeletingWrite(all) {
  try {
    const tmp = `${ WS_DELETING_FILE }.${ process.pid }.tmp`;

    fs.writeFileSync(tmp, JSON.stringify(all));
    fs.renameSync(tmp, WS_DELETING_FILE);
  } catch (e) {
    console.error('[dev-api] workspace removal could not be written down:', e.message || e);
  }
}

/** The workspaces being removed now: what the registrar leaves out, and what a create is refused for. */
function wsDeletingNames() {
  return new Set(Object.keys(wsDeletingRead()).filter((name) => WORKSPACE_NAME.test(name)));
}

function wsDeletingMark(name, fields) {
  const all = wsDeletingRead();

  all[name] = { ...(all[name] || {}), ...fields, updatedAt: new Date().toISOString() };
  wsDeletingWrite(all);
}

function wsDeletingDrop(name) {
  const all = wsDeletingRead();

  delete all[name];
  wsDeletingWrite(all);
}

/** The list redrawn now, rather than on the registrar's next tick. */
function wsListMoved(name) {
  workspaceMoved(name);
  kickStatusTick();
  reconcileWorkspaces().catch(() => {}).finally(() => hubPublish((p) => p === '/workspaces' || p === '/registrar'));
}

/**
 * Take a removed workspace's tree once nothing can write to it: the Installation gone (its Bundle
 * takes the namespace), a namespace it left behind deleted here, and no pod of it left anywhere.
 */
async function wsTeardown(name) {
  const namespace = `dev-${ name }`;
  const until = Date.now() + WS_DELETE_WAIT_MS;

  for (;;) {
    const [inst, ns, pods] = await Promise.all([
      k8s(`${ INSTANCES }/${ name }`).catch((e) => (e.status === 404 ? null : undefined)),
      k8s(`/api/v1/namespaces/${ namespace }`).catch((e) => (e.status === 404 ? null : undefined)),
      k8s(`/api/v1/pods?labelSelector=${ encodeURIComponent(`${ LABEL_WORKSPACE }=${ name }`) }`).catch(() => null),
    ]);
    // Only a namespace that says it is this workspace's is anything to wait for, or to delete.
    const ours = ns && ns.metadata?.labels?.[LABEL_WORKSPACE] === name;
    const running = pods ? (pods.items || []).length : 1;

    if (inst === null && ours && !ns.metadata?.deletionTimestamp) {
      await k8s(`/api/v1/namespaces/${ namespace }`, { method: 'DELETE' }).catch(() => null);
    }
    if (inst === null && (ns === null || (ns && !ours)) && running === 0) {
      break;
    }
    if (Date.now() > until) {
      wsDeletingMark(name, { error: `its pod had not gone after ${ WS_DELETE_WAIT_MS / 60_000 } minutes; the tree was taken anyway` });
      break;
    }
    wsDeletingMark(name, { step: 'waiting for its pod to stop' });
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }
  wsDeletingMark(name, { step: 'removing its tree' });
  for (let i = 0; i < 3 && fs.existsSync(path.join(WORKSPACES_ROOT, name)); i++) {
    await removeTree(name);
  }
  wsDeletingMark(name, { step: 'done', doneAt: Date.now() });
  console.log(`[dev-api] workspace ${ name }: removed`);
}

function wsTeardownKick(name) {
  if (wsTeardowns.has(name)) {
    return;
  }
  wsTeardowns.set(name, wsTeardown(name)
    .catch((e) => {
      console.error(`[dev-api] workspace ${ name }: removing it failed:`, e.message || e);
      wsDeletingMark(name, { error: String(e?.message || e).slice(0, 300), retryAt: Date.now() + 60_000 });
    })
    .finally(() => wsTeardowns.delete(name)));
}

/**
 * Removals carried on and finished: one a restart interrupted is started again, and one done long
 * enough ago is let go - its tree taken once more first if something made it again.
 */
const wsDeleteTick = singleFlight(async() => {
  if (!auto.holder) {
    return;
  }
  const now = Date.now();

  for (const [name, entry] of Object.entries(wsDeletingRead())) {
    if (!WORKSPACE_NAME.test(name) || wsTeardowns.has(name)) {
      continue;
    }
    if (entry.step !== 'done') {
      if ((entry.retryAt || 0) <= now) {
        wsTeardownKick(name);
      }
      continue;
    }
    if (now - (entry.doneAt || 0) < WS_DELETE_GRACE_MS) {
      continue;
    }
    if (fs.existsSync(path.join(WORKSPACES_ROOT, name))) {
      console.log(`[dev-api] workspace ${ name }: its tree came back after it was removed; removing it again`);
      await removeTree(name, 'again');
    }
    wsDeletingDrop(name);
    wsListMoved(name);
  }
});

// -- What a removed workspace leaves: its artifacts kept, its Rancher token deleted (step 21) --------

/**
 * The Rancher tokens a workspace holds: its tree's `.env` (what its setup wrote, with the Rancher the
 * token answers on), and one a dashboard handed over for its setup that the setup has not used yet.
 */
function wsTokensHeld(name) {
  const held = [];

  try {
    // Never through a link: a tree is whatever last ran in it (see housekeeping.mjs).
    const env = tokenRevokeEnv(fs.readFileSync(path.join(WORKSPACES_ROOT, name, '.env'), { encoding: 'utf8', flag: fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW }));

    if (env) {
      held.push(env);
    }
  } catch { /* no .env: a workspace whose setup never wrote one holds no token there */ }
  const handed = wsSetup.tokens.get(name);

  if (handed?.token && !held.some((h) => h.token === handed.token)) {
    held.push({ token: handed.token, rancher: handed.rancher || '' });
  }

  return held;
}

/**
 * The other workspaces on this node that hold a token. A new workspace is given the newest working
 * token of another tree (wsRancherToken), so one token is often in several. A disk that cannot be read
 * is said as a holder, so nothing is deleted on a guess.
 */
function wsTokenHolders(name, token) {
  const dirs = workspaceDirs();

  if (!dirs) {
    return ['the workspaces disk, which could not be read'];
  }
  const trees = dirs.filter((dir) => dir !== name && wsTokensHeld(dir).some((h) => h.token === token));
  const handed = [...wsSetup.tokens].filter(([other, h]) => other !== name && h?.token === token).map(([other]) => other);

  return [...new Set([...trees, ...handed])];
}

/** token-revoke.mjs, over this node's trees and the informer's Installations. */
const tokenRevoke = tokenRevokeFor({
  held:    wsTokensHeld,
  holders: wsTokenHolders,
  // A token a person keeps in their own namespace (P1.6a) is theirs, never a removed workspace's to revoke.
  kept:    async(token) => ((await k8s(`/api/v1/secrets?labelSelector=${ encodeURIComponent('dev.rancher.io/kind=workspace-token') }`)).items || [])
    .some((st) => Buffer.from(st.data?.token || '', 'base64').toString('utf8').trim() === token),
  // Gone only when the copy can say so (null, not undefined) and no tree of it is left.
  gone:    (workspace) => kube.get('instances', workspace) === null && !fs.existsSync(path.join(WORKSPACES_ROOT, workspace)),
  fetch:   (...args) => fetch(...args),
  log:     (line) => console.log(`[dev-api] ${ line }`),
});

/**
 * The last removals, newest last, with what became of their artifacts and tokens: `keeps` on GET
 * /housekeeping, which is how a check sees that a deleted workspace's artifacts were kept once.
 */
const wsKeeps = [];

function wsKept(entry) {
  wsKeeps.push({ at: new Date().toISOString(), ...entry, tokens: (entry.tokens || []).map(({ token, result }) => ({ token, result })) });
  wsKeeps.splice(0, Math.max(0, wsKeeps.length - 50));
}

/**
 * Remove a workspace, all of it: its conversations (in the agent pod, which nothing else takes),
 * its tools, its Installation (whose Bundle takes the namespace), its shares, the credentials
 * binding in dev-system, a namespace left with no Installation to take it, the Rancher token minted
 * for it (step 21, token-revoke.mjs), and - `tree` - its tree on the node, its artifacts kept first
 * under .artifacts. Each part on its own: one that is already gone, or will not go, does not keep
 * the rest. 404 only when there is nothing of it at all.
 *
 * With `tree` it is gone from the list as this answers, and stays gone: the tree is taken once the
 * workspace's pod has stopped (wsTeardown), not while it can still write to it.
 */
async function workspaceDelete(name, { tree = false } = {}) {
  const namespace = `dev-${ name }`;
  const instance = await k8s(`${ INSTANCES }/${ name }`).catch(() => null);
  const hasTree = (workspaceDirs() || []).includes(name);
  // Only a namespace that says it is this workspace's: `dev-system` and `dev-agents` are named the
  // same way and are not anybody's workspace, so a DELETE of "system" must find nothing to remove.
  const held = await k8s(`/api/v1/namespaces/${ namespace }`).catch(() => null);
  const hasNamespace = held?.metadata?.labels?.[LABEL_WORKSPACE] === name;

  if (instance && instance.metadata?.labels?.[LABEL_WORKSPACE] !== name) {
    throw failure(400, `${ name } is an Installation, not a workspace; it is not removed here.`);
  }

  if (!instance && !hasTree && !hasNamespace) {
    throw failure(404, `No workspace called ${ name }.`);
  }
  // Off the list first, so nothing that happens on the way out can put it back.
  if (tree) {
    wsDeletingMark(name, { at: new Date().toISOString(), step: 'started', tree: true });
    wsListMoved(name);
  }
  // Its Rancher token, read before the handed one is forgotten below and while the tree is surely
  // there, and deleted beside the rest. Never thrown: Rancher's answer does not hold the delete up.
  const revoking = tokenRevoke.revoke(name, wsTokensHeld(name)).catch(() => []);

  // A setup carrying it stops at its next step: the record it holds is no longer the one here.
  wsSetupForget(name);
  wsSetup.tokens.delete(name);
  wsSetup.prepared.delete(name);
  const gone = [];

  await heldConversations().then(async(ids) => {
    for (const id of (ids || []).filter((held) => conversationProject(held) === name)) {
      if (await endHeldConversation(id).catch(() => false)) {
        gone.push(id);
      }
    }
  }).catch(() => null);
  await Promise.all(TOOL_KINDS.map((kind) => stopTool(name, kind).catch(() => null)));
  if (instance) {
    if (!(instance.metadata?.finalizers || []).includes(CLEANUP_FINALIZER)) {
      await k8s(`${ INSTANCES }/${ name }`, { method: 'PATCH', body: JSON.stringify({ metadata: { finalizers: [...(instance.metadata?.finalizers || []), CLEANUP_FINALIZER] } }) }).catch(() => null);
    }
    await k8s(`${ INSTANCES }/${ name }`, { method: 'DELETE' }).catch((e) => (e.status === 404 ? null : Promise.reject(e)));
  }
  for (const share of [`preview-${ name }`.slice(0, 40), `storybook-${ name }`.slice(0, 40)]) {
    const held = await k8s(`${ INSTANCES }/${ share }`).catch(() => null);

    if (held && held.spec?.app === PREVIEW_APP) {
      await k8s(`${ INSTANCES }/${ share }`, { method: 'DELETE' }).catch(() => null);
    }
  }
  await k8s(`/apis/rbac.authorization.k8s.io/v1/namespaces/${ NAMESPACE }/rolebindings/creds-${ WS_SA }-${ namespace }`, { method: 'DELETE' }).catch(() => null);
  await treeVolumesDelete({ k8s, workspace: name, namespace }).catch(() => null);
  if (!instance && hasNamespace) {
    await k8s(`/api/v1/namespaces/${ namespace }`, { method: 'DELETE' }).catch(() => null);
  }
  const tokens = await revoking;

  wsKept({ name, by: 'delete', tokens });
  if (tree) {
    wsTeardownKick(name);
  }
  wsListMoved(name);

  return {
    name,
    deleted:       true,
    removing:      tree || undefined,
    conversations: gone.length,
    tokens:        tokens.map(({ token, result }) => ({ token, result })),
    tree:          tree ? (hasTree ? 'removing' : 'none') : hasTree ? 'kept' : 'none',
    note:          tree
      ? 'Removed from the list. Its tree goes once its pod has stopped; its artifacts are kept under .artifacts.'
      : hasTree ? 'Tools released. The tree and its artifacts stay on the disk until the workspace is deleted from the page.' : 'Removed.',
  };
}

/**
 * A workspace's tree, off the node: the Rancher token its `.env` holds deleted (step 21; once already
 * by its DELETE, so normally nothing is asked), its artifacts kept under .artifacts by housekeeping.mjs's
 * captureArtifacts, the one keeper, and then the rest, from here: this pod mounts the same hostPath the
 * agent pod does, and the sweep has always removed trees from here the same way. A capture that fails
 * is said and the tree goes anyway, because a person asked for this delete (the sweep, which nobody
 * asked, keeps the tree instead). The name is checked, since this ends in `rm -rf`.
 */
async function removeTree(name, by = 'tree') {
  if (!WORKSPACE_NAME.test(name)) {
    return false;
  }
  const tokens = await tokenRevoke.revoke(name).catch(() => []);
  const artifacts = await captureArtifacts(housekeepingDeps, name).catch(() => false);

  if (!artifacts) {
    console.error(`[dev-api] workspace ${ name }: its artifacts could not be kept; its tree goes anyway, as its delete asked`);
  }
  await removeInside(housekeepingDeps, WORKSPACES_ROOT, name);
  const gone = !fs.existsSync(path.join(WORKSPACES_ROOT, name));

  wsKept({
    name, by, artifacts: artifacts || 'failed', tokens, tree: gone ? 'gone' : 'left',
  });

  return gone;
}

// -- What the automations ask for ------------------------------------------------------------

/**
 * What the automations ask for, as the same requests their scripts send to `POST /workspaces`
 * (automation-scripts.mjs). These routes - review, review-again, address-feedback - came first and
 * are kept for anything that still calls them; they are nothing but those requests now.
 */
const WS_AUTOMATION_WAIT_S = WS_AUTOMATION_WAIT_MS / 1000;

/** A review, or for an author off the team (`start` false) the workspace with a quiet conversation in it. */
function reviewRequest(number, repo, title, start) {
  return {
    name:    `pr-${ number }`,
    repo,
    title:   title || `Review #${ number }`,
    context: { pr: number },
    message: start
      ? {
        title: `Review #${ number }`, template: 'review', pr: number, from: `pr-${ number }-review`, open: 'leave',
      }
      : { title: QUIET_CONVERSATION_TITLE, prompt: '', find: 'any' },
  };
}

async function reviewHere(number, repo, title = '', start = true) {
  const answer = await workspaceRequest(reviewRequest(number, repo, title, start), null, { wait: WS_AUTOMATION_WAIT_S });

  return {
    pr: number, repo, workspace: answer.name, conversation: answer.conversation?.id, created: answer.created, started: start, already: answer.conversation?.delivery === 'left', waiting: answer.waiting, setup: answer.setup, note: answer.note,
  };
}

const reviewFlights = new Map();

function reviewOnce(number, repo, title, start = true) {
  const key = `${ repo }#${ number }`;

  if (!reviewFlights.has(key)) {
    reviewFlights.set(key, reviewHere(number, repo, title, start).finally(() => reviewFlights.delete(key)));
  }

  return reviewFlights.get(key);
}

/*
 * Review the new commits: into the review's own conversation if it has stopped - it reviews with
 * everything it already knows - else, beside an open one, a conversation of its own. Once per head
 * commit: a push and a re-request arriving in one poll start one pass.
 */
const reviewAgainFlights = new Map();

async function reviewAgainHere(number, repo, head = '', start = true) {
  const answer = await workspaceRequest({
    name:    `pr-${ number }`,
    repo,
    title:   `Review #${ number }`,
    context: { pr: number },
    message: start
      ? {
        // Where the workspace's button sends it: its own work on this PR, typed in or resumed. See
        // REVIEW_NEW_COMMITS_SCRIPT for why not a "new commits" conversation beside an open review.
        newTitle: `Review #${ number }`, template: 'review-again', pr: number, from: `pr-${ number }-again`, find: 'any', open: 'send', ...(head ? { once: `review-again:${ repo }#${ number }@${ head }` } : {}),
      }
      : { title: QUIET_CONVERSATION_TITLE, prompt: '', find: 'any' },
  }, null, { wait: WS_AUTOMATION_WAIT_S });

  return {
    pr: number, repo, head, workspace: answer.name, conversation: answer.conversation?.id || answer.conversation, created: answer.created, started: start, already: !!answer.already, waiting: answer.waiting, setup: answer.setup, note: answer.note,
  };
}

function reviewAgainOnce(number, repo, head, start = true) {
  const key = `${ repo }#${ number }`;

  if (!reviewAgainFlights.has(key)) {
    reviewAgainFlights.set(key, reviewAgainHere(number, repo, head, start).finally(() => reviewAgainFlights.delete(key)));
  }

  return reviewAgainFlights.get(key);
}

/**
 * Address the feedback: the prompt (the person's edit of it) into the workspace's own work on the
 * pull request - typed in if it is running, resumed with it if it stopped - or a new "Feedback on #N".
 * A conversation waiting on the person's answer is not typed into: the prompt would land as the answer.
 */
const feedbackFlights = new Map();

async function addressFeedbackHere(workspace, repo, number, req = null) {
  try {
    const answer = await workspaceRequest({
      name:    workspace,
      repo,
      create:  false,
      message: {
        template: 'address-feedback', pr: number, find: 'any', newTitle: `Feedback on #${ number }`, from: `pr-${ number }-feedback`,
      },
    }, req, { wait: WS_AUTOMATION_WAIT_S });

    return {
      workspace, pr: number, repo, conversation: answer.conversation?.id, waiting: answer.waiting, setup: answer.setup, note: answer.note,
    };
  } catch (e) {
    if (e.status === 409 && /waiting on your answer/.test(e.message)) {
      return {
        workspace, pr: number, repo, skipped: true, note: e.message,
      };
    }
    throw e;
  }
}

function addressFeedbackOnce(workspace, repo, number, req = null) {
  if (!feedbackFlights.has(workspace)) {
    feedbackFlights.set(workspace, addressFeedbackHere(workspace, repo, number, req).finally(() => feedbackFlights.delete(workspace)));
  }

  return feedbackFlights.get(workspace);
}

// ── The shared VPN ───────────────────────────────────────────────────────────────────────
//
// One OpenVPN pod in dev-system (vpn-pod.mjs) on the node's network, which puts a lab's range on
// the node's routes: every pod reaches it with nothing configured. The lab wants a password and a
// one-time code and ends each session after a day, so a
// login is the person's: a workspace or an agent *asks* (POST /vpn/request), the ask is kept here,
// and every Dev page shows a login prompt while one is waiting and the tunnel is down. The person's
// profile's server, username, password, CA and TLS key are in their secret store (Settings → Connections);
// a login sends them, with the code, to the pod's controller for that one session.

const sharedVpn = sharedVpnFor({
  k8s,
  namespace:          NAMESPACE,
  applyObject,
  readDoc,
  writeDoc,
  heldFor,
  failure,
  hubPublish,
  secretFromStores,
  forgetSecretStores: () => secretStores.forget(),
  callerOf,
  personOf,
  secretOwnerOf,
  onConnected:        () => vpnAllowLoop.tick(true).catch(() => {}),
});
const {
  labAnswers, vpnToken, ensureVpnPod, vpnControl, vpnSecrets, vpnDoc, vpnWriteDoc, vpnChanged, vpnStatus, vpnRequest, vpnLogin,
} = sharedVpn;

/** Admin pod IP allowlist pushed to `dev-vpn`'s `POST /allow-ips` on the Lease holder (P4.3). */
const vpnAllowLoop = vpnAllowLoopFor({
  inputs: async() => {
    const [podsRes, instRes, toolRes, records] = await Promise.all([
      k8s('/api/v1/pods?fieldSelector=status.phase%3DRunning'),
      installations('vpn allow'),
      Promise.resolve(kubeList('toolNamespaces') || k8s(`/api/v1/namespaces?labelSelector=${ encodeURIComponent(LABEL_TOOL) }`)).catch(() => null),
      peopleRecordsNow().catch(() => []),
    ]);
    const adminOwners = new Set();
    const adminUsers = new Set();

    for (const rec of (records || []).filter(personScopeActive)) {
      const userId = String(rec.userId || '');

      if (!userId) {
        continue;
      }
      const isAdmin = await callerClass.adminOf({ user: userId, groups: ['system:authenticated', 'system:cattle:authenticated'] });

      if (isAdmin === true) {
        adminUsers.add(userId);
        if (rec.owner) {
          adminOwners.add(String(rec.owner));
        }
      }
    }

    return {
      pods:           podsRes?.items || [],
      instances:      instRes?.items || [],
      toolNamespaces: toolRes?.items || [],
      adminOwners,
      adminUsers,
      devSystem:      NAMESPACE,
      agentNamespace: AGENT_NAMESPACE,
      agentApp:       AGENT_APP,
    };
  },
  push:   async(ips) => {
    await vpnControl('POST', '/allow-ips', { ips }, 5_000).catch(() => null);
  },
  holder: () => auto.holder,
  log:    (line) => console.error(`[dev-api] ${ line }`),
});

const server = http.createServer(async(req, res) => {
  const url = new URL(req.url, 'http://dev-api');

  // Which process answered, on every answer (step 12): two serve for the seconds of a roll.
  res.setHeader(WRITE_FORWARD_POD, AUTO_HOST);
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE', 'access-control-allow-headers': 'content-type' });
    res.end();

    return;
  }

  // Who is calling, when a request says (callerIdentity): a claim the gate cannot prove is answered
  // with why and goes no further; a request that claims nobody is served as it always was.
  const vouched = await callerIdentity.check(req.headers);
  const shape = `${ req.method } ${ shapeOf(url.pathname) }`;

  if (!vouched.ok) {
    inboundCalls.count(`refused:${ shape }`);

    // Marked as the gate's (C4a), so the aggregator knows no handler ran and the write never happened.
    return send(res, vouched.status, { error: vouched.reason, callerRefused: true });
  }
  req.devCaller = vouched.caller;
  inboundCalls.count(`${ vouched.caller?.via || 'direct' }:${ shape }`);
  // Every write a person made through the aggregator, with who (C4a); the records name them too.
  if (vouched.caller && req.method !== 'GET') {
    console.log(`[dev-api] ${ vouched.caller.username } via ${ vouched.caller.via }: ${ req.method } ${ url.pathname }`);
  }
  // A write can make something to adopt, so GET /me's held 'setup' is read again after one (pm round 3 S4).
  if (req.method !== 'GET') {
    meNothingHeld.forget();
  }

  // A write the lease holder makes, on a process that does not hold it (step 12): passed to the holder,
  // or refused with when to send it again (holderWrite). Before every route, the imperative ones too.
  if (writeForwardWanted(req.method, url.pathname) && await holderWrite(req, res, url)) {
    return;
  }
  // A pull request named by its repository (step 14): served by its number-only route, below.
  prKeyedUrl(url);

  // Whether this caller may use this route (route-guard.mjs, multi-user phase 1): decided beside the request and
  // counted on /system/calls; only in enforce mode does the request wait for the answer, and stop at a refusal.
  const guarded = routeGuard.check(req, req.method, url.pathname);
  const refused = routeGuard.enforcing() ? await guarded : null;

  if (refused) {
    inboundCalls.count(`guarded:${ shape }`);

    return send(res, refused.status, refused.body);
  }

  // The event stream: a response that never ends, so it cannot go through `send`.
  const eventStream = /^\/events\/stream\/?$/.exec(url.pathname);

  if (eventStream && req.method === 'GET') {
    return serveEventStream(req, res, url);
  }

  // A page's read of agents-api, passed through as agents-api answered it: see serveAgentsApi.
  const agentsApiPath = /^\/agents-api\/([a-z-]+)$/.exec(url.pathname);

  if (agentsApiPath && req.method === 'GET') {
    return serveAgentsApi(res, url, req);
  }

  // One piece of evidence, as bytes rather than JSON: the file an agent attached to a comment,
  // read off the agent's workspace so it can be looked at before anything uploads it anywhere.
  const artifact = /^\/my-work\/pr\/\d+\/artifact$/.test(url.pathname) && req.method === 'GET';

  if (artifact) {
    const file = artifactFile(url.searchParams.get('path'), Number(url.pathname.split('/')[3]));

    if (!file) {
      return send(res, 404, { error: 'No such file in the agent workspace.' });
    }

    const type = ARTIFACT_TYPES[extOf(file)] || 'application/octet-stream';

    // In ranges, so a recording attached to a comment can be scrubbed: see sendBytes.
    sendBytes(req, res, { 'content-type': type, 'access-control-allow-origin': '*', 'cache-control': 'private, max-age=60' }, fs.statSync(file).size, (start, end) => fs.createReadStream(file, { start, end }).pipe(res));

    return;
  }

  // A workspace's built site, as a tarball: what a preview hosted on another cluster fetches
  // (previews.ts, shareWorkspace) through this Rancher's proxy with a token of the person's,
  // because nothing on that cluster can reach this node's disk any other way. Any directory
  // under `share/` is served, not only the Share tab's dashboard and storybook: a rancher-share
  // (the my-rancher-share skill) packs a shell build and extension builds under a name of its
  // own, and one workspace may hold several. It is a build once it has a page or a plugin list.
  const share = /^\/share\/([a-z0-9][a-z0-9-]*)\/([a-z0-9][a-z0-9-]*)\.tar\.gz$/.exec(url.pathname);

  if (share && req.method === 'GET') {
    const dir = path.join(WORKSPACES_ROOT, share[1], 'share', share[2]);

    if (!['index.html', 'uiplugins.json', 'dashboard/index.html'].some((f) => fs.existsSync(path.join(dir, f)))) {
      return send(res, 404, { error: 'No build there yet.' });
    }

    /*
     * `?base=` - the build the fetcher is actually asking for, and the fix for a share that
     * came up loading its scripts from an address that answers 401.
     *
     * A dashboard build is routed for where it will be served: `/dashboard/` on a public name,
     * the proxy path behind this Rancher. The share pod fetches this URL as it starts, and
     * `shareWorkspace` starts the build and deploys without waiting for it - so the pod fetched
     * whatever was in the directory, which is the PREVIOUS build, routed for the other base. Its
     * init loop then stopped retrying, because its only test was whether an index.html had
     * arrived, and a stale one had.
     *
     * So the directory is not enough to answer with: the status file says which base the build
     * in it was routed for (workspace-tools.ts, buildShare) and this refuses to serve one routed
     * for anything else. The pod's loop keeps retrying every fifteen seconds and picks the right
     * build up the moment it lands - no waiting in the browser, and no orchestration to get
     * wrong. 409 rather than 404, because the distinction is "not this one yet" rather than
     * "nothing here", and the pod's log then says which.
     *
     * Absent, nothing is checked, and that is deliberate: a rancher-share packs a shell build
     * under a name of its own (the my-rancher-share skill) with no status file and no base to
     * speak of, and those fetches must keep working exactly as they did.
     */
    const wantBase = url.searchParams.get('base') || '';

    if (wantBase) {
      const statusFile = path.join(WORKSPACES_ROOT, share[1], '.share', `${ share[2] }.status`);
      const status = (() => {
        try {
          return fs.readFileSync(statusFile, 'utf8').trim().split(/\s+/);
        } catch {
          return [];
        }
      })();
      const [state = '', , , , builtBase = ''] = status;

      if (state !== 'ok') {
        return send(res, 409, { error: `The build is ${ state || 'not started' }, not ready.`, state, base: builtBase });
      }
      if (builtBase && builtBase !== wantBase) {
        return send(res, 409, { error: `That build is routed for ${ builtBase }, not ${ wantBase }.`, state, base: builtBase });
      }
    }
    res.writeHead(200, { 'content-type': 'application/gzip', 'access-control-allow-origin': '*', 'cache-control': 'no-store' });
    const tar = spawn('tar', ['-czf', '-', '-C', dir, '.']);

    tar.stdout.pipe(res);
    tar.on('error', () => res.end());
    req.on('close', () => tar.kill());

    return;
  }

  // Proof-checked CDP HTTP relay to the caller's own GitHub browser pod (P4.2, F31.5).
  const wantsCdp = /^\/browser\/cdp(?:\/.*)?$/.exec(url.pathname);

  if (wantsCdp && BROWSER_RELAY_METHODS.includes(req.method)) {
    const caller = await routeGuard.caller(req).catch(() => null);
    const check = browserRelayCheckCaller(caller);

    if (!check.ok) {
      return send(res, check.status, { error: check.error });
    }
    const upstreamPath = browserRelayPath(url.pathname, url.search);

    if (!upstreamPath) {
      return send(res, 400, { error: 'Unsupported CDP path.' });
    }
    // P6.3 (F21.1): resolve the proof's actor browser pod so a collaborator in A's workspace hits B's browser.
    const actor = browserRelayActorOf(caller);
    const allPeople = actor ? await people.people().catch(() => []) : [];
    const actorRec = actor ? (allPeople || []).find((p) => p?.owner === actor || p?.userId === actor) : null;
    const person = actorRec || await personHere(req).catch(() => null);
    const target = browserRelayTarget(person);

    if (!target) {
      return send(res, 404, { error: 'No browser pod for caller.' });
    }
    try {
      const { lookup } = await import('node:dns/promises');

      await browserRelayHttp({
        req, res, target, upstreamPath, lookup, httpModule: http,
      });
    } catch (e) {
      if (!res.headersSent) {
        return send(res, 503, { error: `Your agents' browser is not reachable: ${ e?.message || e }` });
      }
    }

    return;
  }

  // The media an agent produced for a workspace - its repro and demo videos, its before/after
  // screenshots - listed and served from the workspace's own artifacts tree. The Review tab shows
  // these; a workspace pod cannot serve its own files and the browser cannot read the node disk,
  // so this pod, which has the tree mounted, serves them.
  // `/workspace/set/<name>/media` is a kept set; see workspaceArtifactsRoot.
  const mediaList = /^\/workspace\/(set\/)?([a-z0-9][a-z0-9-]*)\/media$/.exec(url.pathname);
  const mediaListName = mediaList ? `${ mediaList[1] ? 'set:' : '' }${ mediaList[2] }` : '';

  if (mediaList && req.method === 'GET') {
    const count = (name, fallback, max) => Math.min(max, Math.max(0, parseInt(url.searchParams.get(name) || '', 10) || fallback));

    // The directory as a directory: `?groups=<n>` is every top-level directory with its newest
    // n files, and `?dir=<name>&offset=&limit=` is one of them a page at a time.
    if (url.searchParams.has('groups')) {
      return send(res, 200, groupArtifacts(mediaListName, count('groups', 12, 48) || 12));
    }
    if (url.searchParams.has('dir')) {
      return send(res, 200, pageArtifacts(mediaListName, url.searchParams.get('dir') || '', count('offset', 0, ARTIFACT_WALK_MAX), count('limit', 48, 500) || 48));
    }

    // `?media=1` keeps the old answer for the review panel; everything else gets the whole tree.
    return send(res, 200, { files: listWorkspaceMedia(mediaListName, url.searchParams.get('media') === '1') });
  }

  // An image or a recording attached to a GitHub comment. The browser cannot fetch those
  // itself: `github.com/user-attachments/assets/…` redirects to a signed URL behind the
  // person's GitHub session, which a cross-site <img> does not carry. Fetched here with the
  // token and streamed back; `?meta=1` answers with the type alone, for choosing <img> or
  // <video> before anything is loaded. Only GitHub's own asset hosts.
  /*
   * Jira, proxied. `/jira/rest/...` is forwarded to the jiraBase server with the token attached - since
   * step B2 by external-services-api, which holds the token (jiraFetch).
   *
   * The path after `/jira` is passed through whole, so this is Jira's own API rather than a
   * hand-written subset that would need extending for every new call. The service refuses
   * anything that is not a `/rest/` path on Jira's own host, so it cannot be used to fetch
   * arbitrary hosts.
   *
   * GET, PUT and POST, because triage both reads and writes: moving a bug to In Triage is a
   * POST to its transitions and PUT to its fields. DELETE is not forwarded - nothing the team
   * does to a bug removes it. Run as the caller (callerRequest), so an agent's call is made with
   * its workspace owner's token, as every route in the table is.
   */
  if (url.pathname.startsWith('/jira/') && ['GET', 'PUT', 'POST'].includes(req.method)) {
    const rest = url.pathname.slice('/jira'.length) + (url.search || '');
    const body = req.method === 'GET' ? undefined : await readBody(req);

    try {
      return send(res, 200, { answer: await callerRequest.run(req, () => jiraFetch(rest, { method: req.method, ...(body ? { body } : {}) })) });
    } catch (e) {
      return send(res, e.status || 502, { error: e.message || String(e) });
    }
  }

  /*
   * A Jira attachment's bytes, fetched with the token so an <img>, a player or a download in the
   * page works. This is customer data - a HAR of their cluster, a screenshot of their console -
   * and it is the same arrangement as the GitHub asset route above: Jira wants a bearer
   * token, and a cross-site <img> carries none.
   */
  // Confluence's own API, for what search and pages do not cover. GET only, and the path is
  // external-services-api's to check since step B2: it holds the token (confluenceCall).
  if (url.pathname.startsWith('/confluence/rest/') && req.method === 'GET') {
    try {
      const asked = url.pathname.slice('/confluence'.length) + (url.search || '');

      return send(res, 200, { answer: await callerRequest.run(req, () => confluenceCall(`/confluence/rest?path=${ encodeURIComponent(asked) }`)) });
    } catch (e) {
      return send(res, e.status || 502, { error: e.message || String(e) });
    }
  }

  // A Strata picture's bytes, for an <img>. An id names one picture for good, so it is cached for a
  // year; the sandbox is because this answers on the dashboard's own origin.
  const strataPicture = /^\/strata\/images\/([\w-]+)(\/thumbnail)?$/.exec(url.pathname);

  if (strataPicture && req.method === 'GET') {
    try {
      const picture = strataImage(await strataDb(req, url), strataPicture[1], !!strataPicture[2]);

      if (!picture) {
        return send(res, 404, { error: 'No such picture.' });
      }
      res.writeHead(200, {
        'content-type':            picture.type,
        'content-length':          picture.bytes.length,
        'cache-control':           'private, max-age=31536000, immutable',
        'content-security-policy': "default-src 'none'; sandbox",
        'x-content-type-options':  'nosniff',
      });
      res.end(picture.bytes);
    } catch (e) {
      send(res, e.status || 500, { error: e.message || String(e) });
    }

    return;
  }

  // GET /me/owner (multi-user P2.2): the caller's owner name alone, as text, so the agent guide needs no jq.
  const meOwner = /^\/me\/owner$/.exec(url.pathname);

  if (meOwner && req.method === 'GET') {
    try {
      const text = `${ (await meAnswer(req)).owner }\n`;

      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'content-length': Buffer.byteLength(text) });

      return res.end(text);
    } catch (e) {
      return send(res, e.status || 500, { error: e.message });
    }
  }

  const jiraAsset = /^\/jira-attachment\/(\d+)(?:\/.*)?$/.exec(url.pathname);

  if (jiraAsset && req.method === 'GET') {
    try {
      // Fetched by external-services-api with the token since step B2, and typed there as Jira's
      // record of the attachment says; held whole here so the page gets a length, as it always did.
      const upstream = await extServices.raw(`/jira/attachments/${ jiraAsset[1] }`, { what: 'jira', owner: await personOwnerOf(req), timeoutMs: 125_000 });
      const body = Buffer.from(await upstream.arrayBuffer());

      res.writeHead(200, {
        'content-type':                upstream.headers.get('content-type') || 'application/octet-stream',
        'content-length':              body.length,
        'access-control-allow-origin': '*',
        'cache-control':               'private, max-age=300',
      });
      res.end(body);
    } catch (e) {
      return send(res, e.status || 502, { error: `Jira attachment: ${ e.message || e }` });
    }

    return;
  }

  if (url.pathname === '/my-work/gh-asset' && req.method === 'GET') {
    const asset = url.searchParams.get('url') || '';

    if (!/^https:\/\/(github\.com\/user-attachments\/assets\/|github\.com\/[^/]+\/[^/]+\/assets\/|private-user-images\.githubusercontent\.com\/|user-images\.githubusercontent\.com\/|github\.com\/user-attachments\/files\/)/.test(asset)) {
      return send(res, 400, { error: 'Not a GitHub asset URL.' });
    }
    try {
      const got = await fetchGithubAsset(asset);

      if (url.searchParams.get('meta')) {
        return send(res, 200, { type: got.type, size: got.body?.length || got.tooBig || 0, tooBig: !!got.tooBig });
      }
      if (!got.body) {
        return send(res, 413, { error: 'The attachment is too large to show here; open it on GitHub.' });
      }
      // In ranges: the before-and-after recordings of a pull request are GitHub attachments, and
      // sent whole every time they could be played but not scrubbed. See sendBytes.
      sendBytes(req, res, {
        'content-type':                got.type || 'application/octet-stream',
        'access-control-allow-origin': '*',
        'cache-control':               'private, max-age=3600',
      }, got.body.length, (start, end) => res.end(got.body.subarray(start, end + 1)));
    } catch (e) {
      return send(res, e.status || 502, { error: `GitHub asset: ${ e.message }` });
    }

    return;
  }

  const mediaFile = /^\/workspace\/(set\/)?([a-z0-9][a-z0-9-]*)\/media\/file$/.exec(url.pathname);

  if (mediaFile && req.method === 'GET') {
    const file = workspaceMediaPath(`${ mediaFile[1] ? 'set:' : '' }${ mediaFile[2] }`, url.searchParams.get('path') || '');

    if (!file) {
      return send(res, 404, { error: 'No such media in the workspace.' });
    }

    const type = ARTIFACT_TYPES[extOf(file)] || 'application/octet-stream';
    const { size } = fs.statSync(file);
    const headers = {
      'content-type':                /^text\/|json$/.test(type) ? `${ type }; charset=utf-8` : type,
      'access-control-allow-origin': '*',
      'cache-control':               'private, max-age=60',
      'x-content-type-options':      'nosniff',
    };

    // A player seeking, or a thumbnail that wants the first screenful of a log rather than the log.
    sendBytes(req, res, headers, size, (start, end) => fs.createReadStream(file, { start, end }).pipe(res));

    return;
  }

  // An image for a conversation's pane is its bytes, not JSON: see conversationImage.
  const conversationImageTo = convRoute('/image').exec(url.pathname);

  if (conversationImageTo && req.method === 'POST') {
    try {
      return send(res, 200, await conversationImage(
        conversationImageTo[1],
        url.searchParams.get('name'),
        await readBytes(req, CONVERSATION_IMAGE_MAX),
        { offset: url.searchParams.get('offset'), final: url.searchParams.get('final') },
      ));
    } catch (e) {
      return send(res, e.status || 500, { error: e.message });
    }
  }

  try {
    for (const [method, pattern, handler] of routes) {
      const m = pattern.exec(url.pathname);

      if (m && req.method === method) {
        // A PATCH carries a body as a PUT does, and so may a DELETE: taking a message back out of a
        // conversation's queue names the message. A DELETE with none reads as {}.
        req.devText = ROUTES_TEXT.has(handler);
        const body = method === 'GET' ? {} : await readBody(req);

        // `req` last and unused by almost everything: only /whoami needs the request itself,
        // and threading it through is cheaper than a second dispatch for one route. The same
        // request is put in the async store so a credential fetched deep inside a handler can
        // be the caller's own - see callerRequest and ownerOfCaller.
        await partsPersonOf(req);
        const answer = await callerRequest.run(req, () => handler(m, url, body, req));

        // A write the holder makes says which process made it, and whether it came passed on (step 12).
        return send(res, 200, writeForwardWanted(method, url.pathname) ? writeForwardServed(answer, { pod: AUTO_HOST, holder: auto.holder, hop: req.headers[WRITE_FORWARD_HOP] }) : answer);
      }
    }

    return send(res, 404, { error: 'No such path.' });
  } catch (e) {
    return send(res, e.status || 500, { error: e.message, ...(e.status === 409 && e.finish ? { finish: e.finish } : {}), ...(e.status === 409 && e.reason ? { reason: e.reason } : {}) });
  }
});

/*
 * The event socket, on the same port and the same server.
 *
 * Not a second listener: it has to come through the same address the page already reaches this
 * service on - the apiserver's proxy for that Service - because that is the only route the
 * browser has, and the proxy carries an upgrade through to whatever is behind it.
 *
 * But not its query: an upgrade's query string is dropped on that route, so a socket added here takes
 * what it is asked for in its path (socket-ask.mjs), as the terminal and the chat do - `/<ask>` after
 * the route, the query in base64url - and still reads a query, for a caller that reaches it directly.
 *
 * Since step C5 the page's sockets come through ui-aggregator-api instead (its streams.mjs pipes each to
 * the same route here, the ask still in the path), with the service proxy as the fallback while the
 * aggregator is absent; the gate below sees the person on the first and nobody on the second.
 */
/**
 * Who is opening a socket, when it says (step C5): the gate every request meets (callerIdentity), since
 * the page's streams now come through ui-aggregator-api with its token and the person. A claim the gate
 * cannot prove is answered with why, marked as the gate's so the aggregator knows nothing was opened,
 * and the socket goes no further; a socket that claims nobody is served as it always was. Counted with
 * the other requests on /system/calls, without the ask in the path.
 */
async function upgradeCaller(req, socket, url) {
  const vouched = await callerIdentity.check(req.headers);
  const shape = `GET ${ shapeOf(url.pathname.replace(/\/(terminal|chat)\/[^/]+$/, '/$1')) }`;

  if (!vouched.ok) {
    const text = JSON.stringify({ error: vouched.reason, callerRefused: true });

    inboundCalls.count(`refused:${ shape }`);
    socket.end(`HTTP/1.1 ${ vouched.status } Refused\r\ncontent-type: application/json\r\ncontent-length: ${ Buffer.byteLength(text) }\r\nconnection: close\r\n\r\n${ text }`);

    return false;
  }
  req.devCaller = vouched.caller;
  inboundCalls.count(`${ vouched.caller?.via || 'direct' }:${ shape }`);

  return true;
}

/**
 * The route guard on a socket (route-guard.mjs, multi-user phase 1): `/events` and a conversation's terminal and chat
 * are checked as the GETs they are, after the gate above has put the person on the request. Counted only, in report
 * mode; in enforce mode a refusal is answered as the HTTP routes answer it, and nothing is opened.
 */
async function upgradeGuarded(req, socket, url) {
  const guarded = routeGuard.check(req, 'GET', url.pathname);
  const refused = routeGuard.enforcing() ? await guarded : null;

  if (refused) {
    const text = JSON.stringify(refused.body);

    inboundCalls.count(`guarded:GET ${ shapeOf(url.pathname.replace(/\/(terminal|chat)\/[^/]+$/, '/$1')) }`);
    socket.end(`HTTP/1.1 ${ refused.status } Refused\r\ncontent-type: application/json\r\ncontent-length: ${ Buffer.byteLength(text) }\r\nconnection: close\r\n\r\n${ text }`);

    return false;
  }

  return true;
}

server.on('upgrade', async(req, socket, head) => {
  const url = new URL(req.url, 'http://dev-api');

  // Unread until a route takes it (Node hands the socket over with nothing reading it), so nothing is
  // missed while the gate asks; an error meanwhile is the caller gone.
  socket.on('error', () => {});
  if (!(await upgradeCaller(req, socket, url))) {
    return;
  }
  const wantsEvents = /^\/events\/?$/.exec(url.pathname);
  const wantsTerminal = convRoute('/terminal(?:/([A-Za-z0-9_-]+))?').exec(url.pathname);
  const wantsChat = convRoute('/chat(?:/([A-Za-z0-9_-]+))?').exec(url.pathname);
  const wantsCdpWs = /^\/browser\/cdp(?:\/.*)?$/.exec(url.pathname);

  if (!(await upgradeGuarded(req, socket, url))) {
    return;
  }
  if (wantsEvents) {
    serveEvents(req, socket, head).catch(() => socket.destroy());
  } else if (wantsTerminal) {
    serveTerminal(req, socket, head, wantsTerminal[1], url, wantsTerminal[2]).catch(() => socket.destroy());
  } else if (wantsChat) {
    serveChat(req, socket, head, wantsChat[1], url, wantsChat[2]).catch(() => socket.destroy());
  } else if (wantsCdpWs) {
    const caller = await routeGuard.caller(req).catch(() => null);
    const check = browserRelayCheckCaller(caller);

    if (!check.ok) {
      const text = JSON.stringify({ error: check.error });

      socket.end(`HTTP/1.1 ${ check.status } Refused\r\ncontent-type: application/json\r\ncontent-length: ${ Buffer.byteLength(text) }\r\nconnection: close\r\n\r\n${ text }`);

      return;
    }
    const upstreamPath = browserRelayPath(url.pathname, url.search);
    // P6.3 (F21.1): resolve the proof's actor browser pod so a collaborator in A's workspace hits B's browser.
    const actor = browserRelayActorOf(caller);
    const allPeople = actor ? await people.people().catch(() => []) : [];
    const actorRec = actor ? (allPeople || []).find((p) => p?.owner === actor || p?.userId === actor) : null;
    const person = actorRec || await personHere(req).catch(() => null);
    const target = browserRelayTarget(person);

    if (!upstreamPath || !target) {
      socket.end('HTTP/1.1 404 Not Found\r\n\r\n');

      return;
    }
    const { lookup } = await import('node:dns/promises');

    browserRelayUpgrade({
      req, socket, head, target, upstreamPath, lookup, netModule: net,
    }).catch(() => socket.destroy());
  } else {
    socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
  }
});

// -- Housekeeping ----------------------------------------------------------------------------
//
// What each open page used to do over an exec on every refresh. The decisions are in
// housekeeping.mjs, with their tests; this is only what they run against.

const HOUSEKEEPER = 'housekeeping';
let lastHousekeeping = null;

/** The mount can be read-only on a Deployment nobody has reconciled, and then a page should do it. */
async function canWriteWorkspaces() {
  return fs.promises.access(WORKSPACES_ROOT, fs.constants.W_OK).then(() => true, () => false);
}

/** A command's exit code, without a shell and without holding up this process's event loop. */
function runForHousekeeping(cmd, args) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: 'ignore' });
    const timer = setTimeout(() => child.kill('SIGKILL'), 30 * 60_000);

    child.on('error', () => {
      clearTimeout(timer);
      resolve(1);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(code ?? 1);
    });
  });
}

/**
 * One of sessions.sh's housekeeping verbs in every running agent pod by exec (P3.4, plan 2.5), each pod's stdout one
 * after another, with nothing for a pod that did not answer or none to ask. A conversation's own lifecycle is
 * agents-api's, not this.
 */
async function askAgentSessions(...args) {
  const outs = await Promise.all((await agentPodsRunning()).map((pod) => podExec(pod.metadata.namespace, pod.metadata.name, AGENT_CONTAINER, ['/bin/sh', '/seed/sessions.sh', ...args], 30_000).catch(() => '')));

  return outs.join('\n');
}

/**
 * The agent pods running now (P3.4, plan 2.5): the adopted pod, then each person's own that personPodTick last saw
 * running. A stopped pod is never exec'd, so one that is stopping is not started again by a loop.
 */
async function agentPodsRunning() {
  const pods = [await agentPod().catch(() => null)];

  for (const person of (await people.people().catch(() => null)) || []) {
    const namespace = agentPodNamespaceOf(person);

    if (namespace && personPodRunning.get(namespace)?.running === true) {
      pods.push(await agentPodIn(namespace).catch(() => null));
    }
  }

  return pods.filter(Boolean);
}

/**
 * How often the plan's usage is asked for, and what was last heard, by person (multi-user phase 3, P3.7, plan 2.6):
 * each person's in their own namespace's `plan-usage`, read back after a restart. The adopted person's too: a reading
 * is a cache of what their pod's CLI says, not something they made, so no migration moves it (2.8) and it has no old
 * place to keep. `dev-system/dev-plan-usage`, phase 2's one shared reading, is neither written nor read now.
 */
const PLAN_USAGE_MAP = 'plan-usage';
const PLAN_USAGE_KEY = 'usage.json';
const PLAN_USAGE_EVERY_MS = 5 * 60_000;
const planUsages = new Map();

/**
 * The aggregator's group and version, whose discovery answers whether its APIService is Available: the one the page
 * handed in (DEV_UI_AGG_GROUP_VERSION) while it answers, else the one discovery lists (agg-here.mjs), since a
 * Deployment made before that variable never gets it. When neither can be told, the APIService's state is unknown,
 * never guessed.
 */
const aggHere = aggHereFor({ k8s, hint: process.env.DEV_UI_AGG_GROUP_VERSION || '' });

/**
 * GET /system/health, read for everybody at most every SYSTEM_HEALTH_HOLD_MS. Each read that fails is
 * passed as undefined, which the document says is unknown rather than down. The usage is the last one
 * held, never a fresh exec: this is read every half minute and the CLI's own /usage is not.
 */
async function readSystemHealth() {
  const maybe = (promise) => promise.catch(() => undefined);
  const [systemDeployments, pods, apiServiceStatus, agentDeployment, agentPods, stores, credentials, apps, instances] = await Promise.all([
    // Every Deployment in dev-system: the services' state, and which mount a person's store (S24).
    maybe(k8s(`/apis/apps/v1/namespaces/${ NAMESPACE }/deployments`).then((l) => l.items || [])),
    maybe(k8s(`/api/v1/namespaces/${ NAMESPACE }/pods`).then((l) => l.items || [])),
    aggHere().then((here) => here.status, () => undefined),
    k8s(`/apis/apps/v1/namespaces/${ AGENT_NAMESPACE }/deployments/${ AGENT_APP }`).catch((e) => (e?.status === 404 ? null : undefined)),
    maybe(k8s(`/api/v1/namespaces/${ AGENT_NAMESPACE }/pods?labelSelector=app%3D${ AGENT_APP }`).then((l) => l.items || [])),
    maybe(secretStores.get().then((l) => l.items || [])),
    // A command proof used twice (P1.6a), from external-services-api's count.
    maybe(extServices.call('/system/credentials', { service: true, what: 'credentials' })),
    // The workspace App and the Installations (N5.1), from the informer's copy when it can vouch for it.
    maybe(Promise.resolve(kubeList('apps') || k8s(APPS)).then((l) => l.items || [])),
    maybe(Promise.resolve(kubeList('instances') || k8s(INSTANCES)).then((l) => l.items || [])),
  ]);

  return systemHealthOf({
    at:          new Date().toISOString(),
    release:     releaseCopyState.release,
    deployments: systemDeployments && systemDeployments.filter((d) => SYSTEM_HEALTH_DEPLOYMENTS.some((s) => s.id === d.metadata?.name)),
    systemDeployments,
    pods,
    apiServiceStatus,
    agentDeployment,
    agentPods,
    stores,
    // Nobody's: GET /system/health puts the caller's own `cli` in (systemHealthForCaller).
    usage:   null,
    callers: routeGuard.recent(),
    rolls:   treeLinksGate.report(),
    network: networkPolicyLoop.report(),
    persons: await maybe(healthPersonsHeld.get()),
    credentials,
    apps,
    instances,
    workspaceApp: LTE_APP,
  });
}

/**
 * Multi-user phase 2's health inputs (systemHealthPeople): the registry's `applied`, whether there is anything to
 * adopt, each person's store as external-services-api may read it (a SubjectAccessReview as its ServiceAccount, on
 * the store a read would use), and each migration's drift lines (a module's `drift(deps)`). The env line is read from
 * the Deployments systemHealth already has.
 */
async function healthPersons() {
  const everyone = (await people.people().catch(() => null)) || [];
  const reader = `system:serviceaccount:${ NAMESPACE }:external-services-api`;
  const persons = await Promise.all(everyone.map(async(person) => {
    // The record's own `moved`, not the scope's: that counts a borrowed read, and this is no call made for them.
    const moved = (person.moved || []).includes('secrets');
    // Asked as ext-api reads it (person-store.mjs storeOf): a moved store by name, the old ones by the one LIST of
    // dev-system's stores, which is all its Role there grants (ext-api-install.mjs). A `get` there is refused while the
    // read works, and said a working store was unreadable after every Undo (N=25).
    const attributes = moved ? { verb: 'get', namespace: personIdNamespace(String(person.userId || '')), name: PERSON_ID_STORE_SECRET } : { verb: 'list', namespace: NAMESPACE };
    const review = await k8s('/apis/authorization.k8s.io/v1/subjectaccessreviews', {
      method: 'POST',
      body:   JSON.stringify({
        apiVersion: 'authorization.k8s.io/v1', kind: 'SubjectAccessReview', spec: { user: reader, resourceAttributes: { resource: 'secrets', ...attributes } },
      }),
    }).catch(() => null);

    return { owner: person.owner, name: String(person.displayName || await meNameOf(String(person.userId || ''))), storeReadable: !!review?.status?.allowed };
  }));

  return {
    migrations: null, nothingToAdopt: false, people: persons, drift: [],
  };
}

/** Held a minute: health is read every half minute, and this is a SubjectAccessReview per person. */
const healthPersonsHeld = heldFor(60_000, healthPersons);

/**
 * GET /system/agent-pods (P3.12, Go back's sheet): each person's agent pod phase 3 made, and the adopted one,
 * `[{ owner, userId, name, pod, state, running, adopted, version }]`. `state` is GET /me/agent's, `running` how many
 * conversations and runs a stop would cut off (personPodBusy's), `version` the Workbench release that made the pod,
 * '' for the adopted one, which no phase 3 release made. A pod that cannot be read fails the answer rather than going
 * missing from a list that is read to stop every pod.
 */
async function systemAgentPods() {
  if (noAgentPod) {
    return [];
  }
  const everyone = (await people.people()) || [];
  const rows = everyone.some(agentPlacesAdopted) ? everyone : [{ agentPod: `${ AGENT_NAMESPACE }/${ PERSON_POD_NAME }`, owner: '', userId: '' }, ...everyone];
  const pods = await Promise.all(rows.map(async(person) => {
    const adopted = agentPlacesAdopted(person) || !person.owner;
    const namespace = adopted ? AGENT_NAMESPACE : personPodNamespace(person);
    const { deployment, state } = namespace ? await personPodLook(namespace) : {};

    if (!deployment) {
      return null;
    }
    const busy = person.owner && Number(deployment.spec?.replicas || 0) ? await personPodBusyOf(person) : null;
    const userId = String(person.userId || '');

    return {
      owner:   String(person.owner || ''),
      userId,
      name:    userId ? String(person.displayName || await meNameOf(userId).catch(() => '')) : '',
      pod:     `${ namespace }/${ PERSON_POD_NAME }`,
      state:   String(state?.state || ''),
      running: busy?.items?.length || 0,
      adopted,
      version: adopted ? '' : String(deployment.metadata?.annotations?.[PERSON_POD_ANNOTATIONS.version] || ''),
    };
  }));

  return pods.filter(Boolean);
}

const systemHealth = heldFor(SYSTEM_HEALTH_HOLD_MS, readSystemHealth);

/**
 * `person`'s plan usage as last read in their own pod: `{ value, staleSince }`. Read again there at most every five
 * minutes when `read` (the meters' routes; health never execs), and never while their pod is stopped, when the last
 * reading is served with `staleSince`, the time it was taken. No person, no reading: nobody is answered another's.
 */
async function planUsageFor(person, { read = true } = {}) {
  const owner = String(person?.owner || '');

  if (!owner) {
    return { value: null, staleSince: '' };
  }
  if (!planUsages.has(owner)) {
    planUsages.set(owner, {
      at: 0, value: null, reading: null, loaded: false,
    });
  }
  const held = planUsages.get(owner);

  if (!held.loaded) {
    held.loaded = true;
    const saved = await planUsageLoad(person).catch(() => null);

    if (saved && (saved.claude?.week || saved.agy?.week)) {
      held.value = saved;
      held.at = Date.parse(saved.at || '') || 0;
    }
  }
  const namespace = agentPodNamespaceOf(person);
  const stopped = !!namespace && !personPodRunningNow(namespace);

  if (read && !stopped && Date.now() - held.at > PLAN_USAGE_EVERY_MS && !held.reading) {
    held.reading = readPlanUsage(person, held).finally(() => {
      held.at = Date.now();
      held.reading = null;
    });
  }
  if (read && !held.value && held.reading) {
    await held.reading;
  }

  return { value: held.value, staleSince: stopped && held.value ? String(held.value.at || '') : '' };
}

/** The reading kept in `person`'s namespace, or null. */
async function planUsageLoad(person) {
  const namespace = personIdNamespace(String(person?.userId || ''));
  const map = namespace ? await k8s(`/api/v1/namespaces/${ namespace }/configmaps/${ PLAN_USAGE_MAP }`).catch((e) => (e?.status === 404 ? null : Promise.reject(e))) : null;

  return JSON.parse(map?.data?.[PLAN_USAGE_KEY] || 'null');
}

/** Keep `value` in `person`'s namespace, labeled theirs; a person with no namespace keeps it in memory only. */
async function planUsageSave(person, value) {
  const namespace = personIdNamespace(String(person?.userId || ''));

  if (!namespace) {
    return;
  }
  await k8sUpsertConfigMap(k8s, {
    namespace,
    name:   PLAN_USAGE_MAP,
    data:   { [PLAN_USAGE_KEY]: JSON.stringify(value) },
    labels: { 'dev.rancher.io/owner': String(person.owner || '') },
    method: 'PUT',
  });
}

/**
 * The plan's usage, read in `person`'s pod by its seed script, kept in `held` when it cannot be read again.
 *
 * As the pane user's HOME, since the login is that home's. The last line of stdout is the answer;
 * a seed older than the script, or an exec cut off, gives none and changes nothing.
 */
async function readPlanUsage(person, held) {
  const pod = await agentPodOf(person).catch(() => null);

  if (!pod) {
    return;
  }
  let fresh = null;

  try {
    const out = await podExec(pod.metadata.namespace, pod.metadata.name, AGENT_CONTAINER, ['/bin/sh', '-c', 'HOME=/workspace/.home exec node /seed/plan-usage.mjs'], 30_000);

    fresh = JSON.parse(String(out || '').trim().split('\n').pop() || 'null');
  } catch {
    fresh = null;
  }
  if (!fresh?.claude) {
    return;
  }
  const before = held.value?.claude;
  const beforeAgy = held.value?.agy;
  // Numbers that are no longer current beat no numbers: the bar stays, and says how old it is.
  const claude = fresh.claude.week || !before?.week
    ? fresh.claude
    : { ...before, error: fresh.claude.error || 'could not be read', staleSince: held.value.at };
  const agy = !fresh.agy
    ? (beforeAgy || null)
    : (fresh.agy.week || !beforeAgy?.week
      ? fresh.agy
      : { ...beforeAgy, error: fresh.agy.error || 'could not be read', staleSince: held.value.at });

  held.value = {
    claude,
    ...(agy ? { agy } : {}),
    at: (fresh.claude.week || fresh.agy?.week) ? fresh.at : (held.value?.at || ''),
    ok: !!(claude.week || agy?.week),
  };
  if (held.value.ok) {
    planUsageSave(person, held.value).catch(() => {});
  }
}

/**
 * Every workspace conversation the agent pod holds in any form, from agents-api (`sessions.sh ids`
 * there); null when it cannot say, which is not "none": a listing cut off must end nothing.
 */
async function heldConversations() {
  const held = await agentsApi('/conversations/held').catch(() => null);

  return held?.ok && Array.isArray(held.ids) ? held.ids.filter((id) => CONVERSATION_ID.test(id)) : null;
}

/** End one, as the page's close does: through agents-api, which takes it in its turn. */
async function endHeldConversation(id) {
  return !!(await agentsApiWrite('/conversations/end', { id }))?.ok;
}

/** Screenshots whose conversation has ended, and loose ones no conversation still mentions. See sessions.sh. */
async function sweepConversationImages() {
  const swept = [...(await askAgentSessions('sweep-images')).matchAll(/^SWEPT (\d+) (\d+)$/gm)];

  return swept.length ? { owned: agentPodsSum(swept, 1), loose: agentPodsSum(swept, 2) } : null;
}

async function reapTerminalClients() {
  const reaped = [...(await askAgentSessions('reap-clients')).matchAll(/^REAPED (\d+) (\d+)$/gm)];

  return reaped.length ? { stuck: agentPodsSum(reaped, 1), idle: agentPodsSum(reaped, 2) } : null;
}

/** Each pod's count of one kind, added up: one report line per pod (askAgentSessions). */
function agentPodsSum(lines, group) {
  return lines.reduce((n, line) => n + Number(line[group]), 0);
}

/**
 * Close the idle conversations. What counts as idle is seed/agent/rest-idle.mjs's to decide, because
 * only the agent pod can see the processes. Often, unlike the sweep, because a close that comes
 * late only costs memory and one that is always late costs it for everybody.
 */
const REST_EVERY_MS = 5 * 60_000;
const restIdle = singleFlight(async() => {
  // In every running pod, each its own (P3.4); one that does not answer leaves the others closed.
  for (const pod of await agentPodsRunning()) {
    const out = await podExec(pod.metadata.namespace, pod.metadata.name, AGENT_CONTAINER, ['/bin/sh', '/seed/sessions.sh', 'rest-idle'], 60_000)
      .catch((e) => (console.error(`[dev-api] closing idle conversations in ${ pod.metadata.namespace } failed:`, e.message || e), ''));
    const rested = out.split('\n').filter((line) => line.startsWith('RESTED '));

    if (rested.length) {
      console.log(`[dev-api] closed idle conversations in ${ pod.metadata.namespace }:`, rested.map((line) => line.slice(7).trim()).join(' '));
    }
  }
});

/**
 * What housekeeping.mjs works with here: the sweep, and removeTree, which keeps a deleted workspace's
 * artifacts with the same capture (step 21), so every kept set is one copy with one tag.
 */
const housekeepingDeps = {
  fs,
  path,
  root:      WORKSPACES_ROOT,
  // What a tree's artifacts are about, from its Installation's labels (step 17); a tree alone by its name.
  numbersIn: (name) => {
    const { issue, pr } = workspaceIdentity(name);

    return { issue, pr };
  },
  run:       runForHousekeeping,
  now:       Date.now,
};

const sweepOnce = singleFlight(async() => {
  const report = await sweepHousekeeping({
    ...housekeepingDeps,
    listInstances: () => installations(HOUSEKEEPER),
    // From memory, with `at` as when it was last checked: housekeeping trusts a recent one, and the
    // ConfigMap is now written only when the list changes.
    readRegistrar: async() => (registrarDoc ? { at: registrarDoc.checkedAt, workspaces: registrarDoc.workspaces } : readDoc(REGISTRAR, 'workspaces.json')),
    readNamespace: (name) => k8s(`/api/v1/namespaces/dev-${ name }`),
    readInstance:  (name) => k8s(`${ INSTANCES }/${ name }`),
    projectOf:     conversationProject,
    listConversations: heldConversations,
    endConversation:   endHeldConversation,
    reapClients:       reapTerminalClients,
    sweepImages:       sweepConversationImages,
    // A gone workspace's tree takes the Rancher token minted for it along (step 21).
    revokeToken:       async(name) => ({ tokens: (await tokenRevoke.revoke(name)).map(({ token, result }) => ({ token, result })) }),
  });

  lastHousekeeping = report;
  if (report.tagged || report.trees.length || report.tokens.some((t) => t.tokens?.length) || report.templates.length || report.conversations.length || report.clients.stuck || report.clients.idle || report.images?.owned || report.images?.loose || report.errors.length) {
    console.log('[dev-api] housekeeping:', JSON.stringify(report));
  }

  return report;
});

/** A chain of timeouts rather than an interval, so the gap is new each time and starts at the end. */
function scheduleHousekeeping(delay) {
  setTimeout(() => {
    sweepOnce()
      .catch((e) => console.error('[dev-api] housekeeping failed:', e.message || e))
      .finally(() => scheduleHousekeeping(nextSweepDelay()));
  }, delay);
}

server.listen(PORT, () => {
  console.log(`[dev-api] listening on :${ PORT }`);
  // Every timer and watch started below runs as the person the agent pod acts for (multi-user P2.4), read each time it
  // acts: the adopted person, and nobody before Finish. Requests are handled in a context of their own, as their caller.
  people.agentLoops();

  // The command proof's key (P1.6a), made if missing, and read again each minute for a rotation another replica made.
  const proofKey = () => proofKeyEnsure().catch((e) => console.error(`[dev-api] the proof key could not be read: ${ e?.status || '' } ${ String(e?.message || '').slice(0, 120) }`));

  proofKey();
  setInterval(proofKey, 60_000);

  // The caches and templates every tree shares, made and given to the trees' user here rather than by each
  // workspace pod as root (tree-links.mjs, P1.9a).
  const shared = treeLinksShared({ fs, path, root: WORKSPACES_ROOT });

  for (const { dir, why } of shared.failed) {
    console.error(`[dev-api] ${ dir } could not be made for the trees: ${ why }`);
  }

  // The cluster's settings (dev-system/dev-settings), read now and kept current, so a loop below that needs one
  // (the live build's extensionRepo, the skills' skillsRepo) finds it set or knows it is not.
  devSettingsRefresh().catch(() => {});
  setInterval(() => devSettingsRefresh().catch(() => {}), DEV_SETTINGS_HOLD_MS);
  aiSkillsDefaultRefresh().catch(() => {});
  setInterval(() => aiSkillsDefaultRefresh().catch(() => {}), DEV_SETTINGS_HOLD_MS);

  // The objects the loops below read, listed and then watched (step 10): started first, so the first
  // ticks find a copy to read rather than each LISTing for themselves.
  watchKubernetes();
  watchPeople();
  scheduleHousekeeping(firstSweepDelay());
  setInterval(() => restIdle().catch((e) => console.error('[dev-api] closing idle conversations failed:', e.message || e)), REST_EVERY_MS);

  // Finish workspace teardowns the browser did not, and keep finishing them. A minute apart, and
  // first a few seconds after boot rather than at the same instant everything else starts.
  const tick = () => reconcileTeardown().catch((e) => console.error('[dev-api] reconcile tick failed:', e.message || e));

  setTimeout(tick, 10_000);
  setInterval(tick, 60_000);

  // The fast loop: project the registrar the sidebar reads and finish deletes, more often than the
  // heavier orphan sweep above so the nav stays fresh and a delete completes within a few seconds.
  // Since step 10 a watched change rebuilds the registrar at once (registrarSoon) and this reads the
  // informer's copies; its clock is for the disk, where a tree comes and goes with no event.
  const fast = () => reconcileWorkspaces().catch((e) => console.error('[dev-api] reconcileWorkspaces tick failed:', e.message || e));

  setTimeout(fast, 3_000);
  setInterval(fast, 15_000);

  // Leases. A minute is the resolution a lease is worth: the tools it ends have been running
  // for an hour and a half, and a sweep that ran more often would only read the same namespaces
  // more often.
  const tools = () => reapTools().catch((e) => console.error('[dev-api] tool sweep failed:', e.message || e));

  setTimeout(tools, 20_000);
  setInterval(tools, 60_000);

  // The NetworkPolicies (P1.10), on the holder: first once the Lease has settled and the informer has the tools.
  setTimeout(() => networkPolicyLoop.tick(), 45_000);
  setInterval(() => networkPolicyLoop.tick(), NETWORK_POLICY_LOOP_EVERY_MS);
  // Each person's own agent pod, tended by the lease holder (P3.2).
  setInterval(() => personPodTick().catch((e) => console.error('[dev-api] agent pods:', e?.message || e)), PERSON_POD_EVERY_MS);
  // VPN admin-only pod IP allowlist, pushed by the lease holder (P4.3).
  setInterval(() => vpnAllowLoop.tick().catch((e) => console.error('[dev-api] vpn allow:', e?.message || e)), VPN_ALLOW_EVERY_MS);
  // S18 access revocation loop (60 s interval, lease holder only, P5.3).
  setInterval(() => {
    if (auto.holder) {
      accessPeopleSweepRun().catch((e) => console.error('[dev-api] access revoke:', e?.message || e));
    }
  }, ACCESS_PEOPLE_REVOKE_EVERY_MS);
  // P6.1 project membership sync (60 s interval) + P6.2 S31 stale edit RoleBinding cleanup + S29 admission admins & live provenance.
  setTimeout(() => {
    if (auto.holder) {
      admissionConfigReconcileRun().catch((e) => console.error('[dev-api] admission-config reconcile:', e?.message || e));
      collabExecReconcileEditRun().catch((e) => console.error('[dev-api] collab-exec edit reconcile:', e?.message || e));
      projectMembersSyncRun().catch((e) => console.error('[dev-api] project-members sync:', e?.message || e));
    }
  }, 15_000);
  setInterval(() => {
    if (auto.holder) {
      admissionConfigReconcileRun().catch((e) => console.error('[dev-api] admission-config reconcile:', e?.message || e));
      projectMembersSyncRun().catch((e) => console.error('[dev-api] project-members sync:', e?.message || e));
      collabExecReconcileEditRun().catch((e) => console.error('[dev-api] collab-exec edit reconcile:', e?.message || e));
    }
  }, PROJECT_MEMBERS_SYNC_EVERY_MS);

  // The shared browser's contexts: an idle workspace's closed with its tabs, and old strays in the default one.
  setInterval(() => browserContextsSweep().catch((e) => console.error('[dev-api] browser sweep failed:', e.message || e)), 5 * 60_000);

  // The live build, always on: kept running on lte-live by the Lease holder (liveAlwaysTick).
  setTimeout(() => liveAlwaysTick().catch(() => {}), 25_000);
  setInterval(() => liveAlwaysTick().catch(() => {}), LIVE_SLOT_ALWAYS_EVERY_MS);

  // Workspace starts, by the lease holder: a start that stalls is restarted once (wsStartTick).
  setInterval(() => wsStartTick().catch((e) => console.error('[dev-api] workspace start tick failed:', e.message || e)), WS_START_TICK_MS);

  // The conversations in the agent pod: what finished, and what is asking, while no page was open.
  // agents-api's change stream, opened after a first read of its list, and the floor's read of the
  // whole list every minute whatever the stream is doing; the clock looks four times a minute so a
  // doorbell's read puts the next one back. Staggered off the loops above the way they are off each
  // other. Every read supervises agents-api: the lease holder starts it when it does not answer.
  setTimeout(() => followAgents().catch((e) => console.error('[dev-api] agents-api\'s change stream stopped:', e.message || e)), 5_000);
  setInterval(listingFloor, AGENTS_LISTING_FLOOR_MS / 4);

  // The lease (step 12): looked at first two seconds in, once the informer has its copies, then on the
  // keeper's own clock - renewed every 15 s by the holder, looked at every 5 s by any other process.
  setTimeout(holderLeaseClock, 2_000);
  // Step 17's backfill of identity labels, on the holder, once: first a little after the lease is taken.
  setTimeout(identityBackfillClock, 15_000);
  // Automations: the events log and its runs. Ticked in every process, for each person in turn (autoRound); recorded by the one holding
  // the lease, which it gives back on the way out so a rollout hands over in a look rather than in
  // the Lease's 45 s.
  setTimeout(() => autoRound().catch(() => {}), 8_000);
  // Workspace statuses: derived by the same process, once the lease is taken.
  setTimeout(() => workspaceStatusTick().catch(() => {}), 12_000);
  setInterval(() => workspaceStatusTick().catch((e) => console.error('[dev-api] workspace statuses tick failed:', e.message || e)), STATUS_TICK_MS);
  setInterval(() => autoRound().catch((e) => console.error('[dev-api] automations tick failed:', e.message || e)), AUTO_TICK_MS);
  // The events shadow (step B4c): the store's changes as events, by the same lease holder, never fired.
  setInterval(() => shadowTick().catch((e) => console.error('[dev-api] events shadow tick failed:', e.message || e)), SHADOW_TICK_MS);
  // The GitHub store is external-services-api's since step B1: every process follows its change
  // stream, to push what moved to the pages on its own hub, and the one holding the lease says who
  // wants what. See followGithubAll: one stream per person since P2.5.
  // Probe external-services-api's version before followGithubAll starts so a v8+ service is known immediately and
  // dev-api does not open an ownerless /github/stream that answers 400 on boot.
  setTimeout(() => extServices.call('/', { service: true }).catch(() => {}), 2_000);
  setTimeout(() => followGithubAll().catch((e) => console.error('[dev-api] external-services-api\'s change streams stopped:', e.message || e)), 4_000);
  // Live dev Phase 5a: this release's source kept on the disk, a few seconds in, then the other two services'
  // once the Lease is settled, and again on a slow clock for a release of theirs that came after this start.
  setTimeout(() => releaseCopyTick().catch((e) => console.error('[dev-api] release tick failed:', e.message || e)), 5_000);
  setTimeout(() => releaseCopyTick().catch((e) => console.error('[dev-api] release tick failed:', e.message || e)), 90_000);
  setInterval(() => releaseCopyTick().catch((e) => console.error('[dev-api] release tick failed:', e.message || e)), RELEASE_COPY_EVERY_MS);
  // The live slot's build, followed by every process while the slot is held (followLiveSlot); idle otherwise.
  setTimeout(() => followLiveSlot().catch((e) => console.error('[dev-api] the live slot\'s follower stopped:', e.message || e)), 6_000);
  // Live dev Phase 5b: the release runner, on the holder: a release a restart interrupted is followed again soon after
  // the Lease is taken, and the backstop looks at what an experiment shipped every few minutes.
  setTimeout(releaseRunnerKick, 20_000);
  setInterval(releaseRunnerKick, RELEASE_RUNNER_BACKSTOP_MS);
  // Onboarding P5: an update pressed on a Rancher with no runner, checked and rolled back the same way.
  setInterval(() => releaseTrackLook().catch((e) => console.error('[dev-api] updates look failed:', e.message || e)), RELEASE_VERIFY_CHECK_MS);
  setTimeout(() => releaseRunnerRepoUrlLook().catch(() => {}), 20_000);
  setInterval(() => releaseRunnerRepoUrlLook().catch(() => {}), RELEASE_RUNNER_BACKSTOP_MS);
  // Live dev Phase 5c: every process looks whether the pin names its release while its successor never became Ready.
  setInterval(() => releaseVerifyRestoreLook().catch((e) => console.error('[dev-api] release restore look failed:', e.message || e)), RELEASE_VERIFY_RESTORE_MS);
  setTimeout(kickGithubWanted, 10_000);
  setInterval(kickGithubWanted, GITHUB_WANTED_MS);
  // Workspace setups: anything a restart interrupted is picked up where it was, then every few seconds.
  setTimeout(() => wsSetupTick().catch(() => {}), 3_000);
  // Removals a restart interrupted are finished, and finished ones let go.
  setInterval(() => wsDeleteTick().catch((e) => console.error('[dev-api] workspace removal tick failed:', e.message || e)), WS_DELETE_TICK_MS);
  setInterval(() => wsSetupTick().catch((e) => console.error('[dev-api] workspace setup tick failed:', e.message || e)), WS_SETUP_TICK_MS);
  // Strata's daily backup, checked by the same process that holds the lease. See strataBackupTick.
  // The skill rollout, by the same process: first soon after it has the lease, then on a minute.
  setTimeout(kickSeedRollout, 15_000);
  setInterval(kickSeedRollout, SEED_ROLLOUT_EVERY_MS);
  setTimeout(() => strataBackupTick().catch(() => {}), 5 * 60_000);
  setInterval(() => strataBackupTick().catch((e) => console.error('[dev-api] strata backup tick failed:', e.message || e)), STRATA_BACKUP_TICK_MS);
  // What each workspace's chat has cost, as `workspace.cost-update` when it moves (workspaceCostTick).
  setInterval(() => workspaceCostTick().catch((e) => console.error('[dev-api] workspace cost events failed:', e.message || e)), WORKSPACE_COST_TICK_MS);
  // A stop (every release rolls this pod): the holder's work ends and the Lease is let go at once, so the
  // new pod takes it at its next look rather than 45 s later. Then this process keeps answering for
  // WRITE_FORWARD_DRAIN_MS while its endpoint leaves the Service, as ui-aggregator-api does: a write that
  // still lands here is passed to the new holder, or refused with when to send it again, never made here.
  process.once('SIGTERM', () => {
    holderLease.release()
      .catch((e) => console.error('[dev-api] lease: letting it go failed:', e.message || e))
      .finally(() => setTimeout(() => process.exit(0), WRITE_FORWARD_DRAIN_MS));
  });

});
