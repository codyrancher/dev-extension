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
import { terminalProtocols, terminalAsk, terminalRefusal, TERMINAL_V4 } from '../terminal-socket.mjs';
import { chatSocketAsk, chatSocketQuery, chatSocketRefusal } from '../chat-socket.mjs';
import { socketAskParams } from '../socket-ask.mjs';
import { toolPasswordValues, toolPasswordOf, TOOL_PASSWORD_SECRET } from '../tool-password.mjs';
import {
  devSettings, devSettingsFrom, devSettingsUse, devSettingsReader, devSettingsMissing, DEV_SETTINGS_HOLD_MS,
  devSettingsSkills, devSettingsSkillsDefault, DEV_SETTINGS_PLUGIN,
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
import { seedRollout } from './seed-rollout.mjs';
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
import { idleStops, IDLE_STOP_MS, IDLE_VIEW_MS } from './idle-stop.mjs';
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
  proofMint, proofVerify, proofKeyParse, proofKeyMake, proofKeyRotate, PROOF_KEY_SECRET, PROOF_HEADER,
} from '../workspace-proof.mjs';
import { personIdOf, PERSON_ID_TOKEN_SHAPE } from '../person-id.mjs';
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
} from './agents-api.mjs';
import {
  AGENTS_LISTING_FLOOR_MS, agentsListingEmpty, agentsListingRow, agentsListingState, agentsListingApply, agentsListingDue, agentsListingRetry, agentsListingUnseen,
  agentsListingOne, agentsListingReborn,
} from './agents-listing.mjs';
import {
  SETUP_STEPS, WORKSPACE_NAME, DELIVERY_WAIT_MS, MESSAGE_TEMPLATES, setupRequest, resolveName, setupPlace, newSetup, addConversation, setupToStart, setupToConfirm,
  setupAdvance, setupNoted, setupFailed, setupResumed, setupDue, setupExpired, setupSummary, terminalsToRepair, conversationRequest, conversationText,
  CONVERSATION_TITLE_MAX, SETUP_CLAIMANT, setupTokenClaim,
} from './workspace-setup.mjs';
import { forkTitle } from '../pane-fork.mjs';
import { withoutReviewAction } from '../automation-scripts.mjs';
import {
  VPN_NAME, VPN_CONTROL_PORT, vpnObjects, vpnRemotes, vpnProbe,
} from '../vpn-pod.mjs';
import { TOOL_LIMITS, toolLimit, toolSlotRefusal } from '../tool-limits.mjs';
import {
  LIVE_SLOT_KIND, LIVE_SLOT_IDLE_MS, liveSlotRepos, LIVE_SLOT_WORKSPACE, LIVE_SLOT_TITLE, LIVE_SLOT_ALWAYS_EVERY_MS, LIVE_SLOT_ALWAYS_ON,
  liveSlotBinding, liveSlotUrl, liveSlotRecord, liveSlotAlwaysStep, liveSlotHoldRefusal, liveSlotRetry, liveSlotFollow,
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
import { callerClassFor } from './caller-class.mjs';
import { objectOwnerFor } from './object-owner.mjs';
import { routeGuardFor, routeGuardOpenApi } from './route-guard.mjs';
import { migrateP1For, migrateP1Counts, MIGRATE_P1_CONFIGMAP } from './migrate-p1.mjs';
import { MIGRATE_P1_PREVIEWS } from './migrate-p1-previews.mjs';
import { MIGRATE_P1_TOKENS } from './migrate-p1-tokens.mjs';
import { MIGRATE_P1_GRANTS } from './migrate-p1-grants.mjs';
import { MIGRATE_P1_VALUES } from './migrate-p1-values.mjs';
import {
  networkPolicyLoopFor, networkPolicyLoopReach, networkPolicyLoopSources, NETWORK_POLICY_LOOP_EVERY_MS, NETWORK_POLICY_LOOP_PROBE_MS,
} from './network-policy-loop.mjs';
import { secretOwnerStateOf } from './secret-owner-state.mjs';
import { treeLinksFor, treeLinksGateFor, treeLinksShared, TREE_LINKS_RELINK } from './tree-links.mjs';
import { prefsWritesFor } from './prefs-writes.mjs';
import {
  reviewDocsFor, reviewDocKeyed, reviewDocAlias, reviewDocTopic,
} from './review-docs.mjs';
import { reviewSubmitFor } from './review-submit.mjs';
import { SYSTEM_HEALTH_HOLD_MS, SYSTEM_HEALTH_DEPLOYMENTS, systemHealthOf } from './system-health.mjs';
import { CREDENTIAL_ASK_MISSING, credentialAskAdd, credentialAskList } from './credential-asks.mjs';
import {
  assistantDoc, upsertMessage, resolveMessages, trimMessages, reviewRequestMessage, reviewRequestDone, runMessage, assistantAnswer,
  suggestionMessage, assistantCapVerdict,
} from './assistant-messages.mjs';
import { stageWriterFor, stageWriteNewer, stageWriteRouteFor } from './stage-writes.mjs';
import { informerFor, informerSoon } from './informer.mjs';
import { automationWritesFor } from './automation-writes.mjs';
import {
  automationRepoParse, automationRepoPlanSync, automationRepoCommit,
} from './automation-repo.mjs';
import {
  holderLeaseKeeper, holderLeaseOwnIp, HOLDER_LEASE_CALL_MS,
} from './holder-lease.mjs';
import {
  writeForwardWanted, writeForwardHeaders, writeForwardAnswerHeaders, writeForwardBusy, writeForwardServed, writeForwardBody, writeForwardSend, writeForwardCounter,
  WRITE_FORWARD_HOP, WRITE_FORWARD_FROM, WRITE_FORWARD_POD, WRITE_FORWARD_BUSY, WRITE_FORWARD_DRAIN_MS,
} from './write-forward.mjs';
import { secretFromList, secretOwnerForPerson } from '../secret-stores.mjs';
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
  MY_WORK_SETS, myWorkShow, myWorkShowStale, myWorkQueue, myWorkReads, myWorkReadPath, myWorkNodesRead, myWorkRelatedMilestones, myWorkMembers, myWorkIssueBoards,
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
  labPageId, LAB_PAGE_TTL_MS, labInstancesFrom, labTarget,
} from './lab-status.mjs';
import {
  RELEASES_TTL_MS, RELEASES_DOC, RELEASES_DOC_LABELS, releasesAlias, releasesMinor, releasesVersionsIn, releasesQuery, releasesStep3,
  releasesTrim, releasesPrsIn, releasesTestsQuery, releasesChecksOf, releasesTablesOf, releasesPool, releasesMemoryNext, releasesStaging,
  releasesTestsWanted, releasesTestsAnswer, releasesLookup, releasesPrimeKeep, releasesGithubErrors, releasesWithin, RELEASES_IMAGES_BUDGET_MS,
} from './releases-read.mjs';
import {
  CI_FLAKES_SEED, ciAssertionText, ciFlakeMatch, ciFlakeInvalid, ciRunOf, ciVerdictOf,
} from './ci-flakes.mjs';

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
const TOKEN = fs.readFileSync(`${ SA }/token`, 'utf8').trim();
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
      authorization:  `Bearer ${ TOKEN }`,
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
  headers: { authorization: `Bearer ${ TOKEN }` },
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
      const socket = new WebSocket(url, [`base64url.bearer.authorization.k8s.io.${ b64url(TOKEN) }`, 'base64.channel.k8s.io']);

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
  const response = await fetch(`${ ROOT }${ path }`, { headers: { authorization: `Bearer ${ TOKEN }` } });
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
  const path = `/api/v1/namespaces/${ NAMESPACE }/configmaps/${ name }`;
  const data = { [key]: JSON.stringify(value) };

  try {
    await k8s(path, { method: 'PATCH', body: JSON.stringify({ data }) });
  } catch (e) {
    if (e.status !== 404) {
      throw e;
    }

    await k8s(`/api/v1/namespaces/${ NAMESPACE }/configmaps`, {
      method: 'POST',
      body:   JSON.stringify({
        apiVersion: 'v1', kind: 'ConfigMap', metadata: { namespace: NAMESPACE, name, labels: { 'dev.rancher.io/kind': 'review', ...labels } }, data,
      }),
    });
  }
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
 * One key out of the per-person secret stores in dev-system.
 *
 * There is one store per person, and this service has no idea which person is calling. It
 * cannot have one on the path it is reached by: the browser reaches it through Kubernetes'
 * service proxy, which authenticates the user at the apiserver and then opens its own
 * connection - the caller's bearer token is not forwarded, and the only header this server has
 * ever read is `range`. An agent reaches it from inside the cluster with no user at all.
 *
 * So while there is exactly one store the answer is unambiguous, and that is the situation this
 * was written for - "this harness is one person's". With two it is a coin toss, and a coin toss
 * between two people's credentials is the wrong kind of quiet: it would act as the wrong person
 * and look like it worked.
 *
 * `DEV_SECRET_OWNER` names the store to use when there is more than one, and without it a second
 * store is refused rather than guessed at. That is the honest state of per-user identity here:
 * not solved, but no longer silent. Solving it needs an identity the caller can prove, which
 * needs a path that carries one.
 */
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
 * The rule is secret-stores.mjs's, which external-services-api reads GH_TOKEN, JIRA_TOKEN and
 * CONFLUENCE_TOKEN by. Since step B2 dev-api reads none of those three here but GH_TOKEN for the
 * environment of a workspace made before step B3 (workspaceGithubToken); what is left is the VPN's
 * login and the like.
 */
async function secretFromStores(key, caller = '') {
  return secretFromList((await secretStores.get()).items, key, caller, process.env.DEV_SECRET_OWNER || '');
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
    const open = () => credentialAskList(credentialAsks, Date.now()).asks.some((a) => a.service === 'confluence');

    if (CREDENTIAL_ASK_MISSING.test(String(e?.message || '')) && (ask.renew || !open())) {
      credentialAskNote({ service: 'confluence', owner: await ownerOfCaller(callerRequest.getStore()).catch(() => ''), reason: ask.reason });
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
// lists (read at most every ten minutes, credentials never kept), and whether each answers a TCP connect now.
const labPages = new Map();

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

/** GET /lab: `{ vpn, instances: [{ product, location, version, url, node, reachable }], page, pageError, checkedAt }`. */
async function labStatus(params) {
  const pageId = /^\d+$/.test(params?.get('page') || '') ? params.get('page') : labPageId();
  let page = pageId ? labPages.get(pageId) : { at: Date.now(), read: { error: `No lab page is set: ${ devSettingsMissing('labPage') }` } };

  if (!page || Date.now() - page.at > LAB_PAGE_TTL_MS) {
    page = { at: Date.now(), read: await confluenceCall(`/confluence/pages/${ pageId }`).catch((e) => ({ error: e.message || String(e) })) };
    labPages.set(pageId, page);
  }
  const [vpn, instances] = await Promise.all([
    vpnStatus().catch(() => null),
    Promise.all(labInstancesFrom(page.read?.text).map(async(i) => ({ ...i, reachable: await labKnock(labTarget(i.url)) }))),
  ]);

  return {
    vpn:       vpn ? { phase: vpn.phase, connected: vpn.phase === 'connected', note: vpn.note || '' } : null,
    instances,
    page:      page.read?.url || '',
    pageError: page.read?.error || '',
    checkedAt: new Date().toISOString(),
  };
}

// The Releases page (releases-read.mjs says why it is shaped so): one answer for the whole page, kept for
// RELEASES_TTL_MS however many tabs ask, and read again, every cache below with it, on `?refresh`.
const releasesHeld = heldFor(RELEASES_TTL_MS, () => releasesRead(devSettings().releasePlanning));
// What a read keeps for the next one: a pull request's finished checks (`{ checks, at }`, for RELEASES_TESTS_TTL_MS),
// a version's Prime image once it is there with its date, and a staging build's date (its tag names one build for
// good). A lookup that failed is never kept.
const releasesTests = new Map();
const releasesPrime = new Map();
const releasesStagingDates = new Map();

/** GET /releases: the planning page, the dates memory, GitHub's history and tags, and the images. */
async function releasesGet(url) {
  if (!devSettings().releasePlanning) {
    throw failure(404, devSettingsMissing('releasePlanning'));
  }
  const fresh = url.searchParams.has('refresh');

  if (fresh) {
    releasesTests.clear();
    releasesPrime.clear();
    releasesStagingDates.clear();
  }

  return releasesHeld.get(fresh);
}

async function releasesRead(planning) {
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
  const [tests, images] = await Promise.all([releasesChecks(planning, prs, step3), releasesImages(versions.filter((v) => github.data?.r?.[`t${ releasesAlias(v) }`]))]);

  return {
    at, planning, versions, seed, memory, confluence: page, github, step3, ...tests, images,
  };
}

/**
 * Each pull request's end-to-end checks, eight to a query, and the pull requests of the commits behind step 3. A
 * number the answer has no list for could not be read (null); one it was never asked about is not in `tests`.
 */
async function releasesChecks(planning, prs, step3) {
  const now = Date.now();
  const want = releasesTestsWanted(prs, releasesTests, now);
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

  return { tests: Object.fromEntries(prs.map((n) => [n, releasesTestsAnswer(releasesTests, n, read.get(n), now)])), step3Prs: writers, testErrors: errors };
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
  return `${ reviewStore() }/jira-${ jiraKey(key) }/${ name }`;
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
 * interrupt duty", which is the thing that has to be reported afterwards. One file for the lot,
 * newest last, bounded so a long rotation cannot grow without limit.
 */
function recordJiraChange(entry) {
  const file = `${ reviewStore() }/.jira/changes.json`;

  try {
    const log = readStoreDoc(file) || { changes: [] };

    log.changes = [...(log.changes || []), { ...entry, at: new Date().toISOString() }].slice(-2000);
    writeStoreDoc(file, log);
  } catch (e) {
    // Never fail a Jira write because the local log misbehaved.
    console.error('[dev-api] could not record a Jira change:', e.message || e);
  }
}

function jiraChanges(days) {
  const log = readStoreDoc(`${ reviewStore() }/.jira/changes.json`) || { changes: [] };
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
  const account = /^system:serviceaccount:[^:]+:(.+)$/.exec(serviceAccountOf(TOKEN))?.[1] || 'dev-api';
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
  mint:        mintExtServicesToken,
  secretOwner: process.env.DEV_SECRET_OWNER || '',
  log:         (line) => console.error(`[dev-api] external-services-api: ${ line }`),
});

/** Whose GitHub token a call is made with: `asked` when it is said ('' for nobody's), else the caller's. */
async function githubOwner(asked) {
  return asked ?? await secretOwnerOf(callerRequest.getStore());
}

/**
 * One call to external-services-api, as the caller unless `owner` says otherwise. `patient` waits
 * out a rollout's window (EXT_SERVICES_PATIENCE_MS) instead of failing in it: for the callers
 * nobody is waiting on. `what` names a call a newer service serves than GitHub's own (an issue's
 * board status, since step B4b), so an older one is the 503 that says so.
 */
async function githubCall(path, {
  method = 'GET', body, owner, patient = false, timeoutMs, what,
} = {}) {
  return extServices.call(path, {
    method, body, owner: await githubOwner(owner), patient, ...(timeoutMs ? { timeoutMs } : {}), ...(what ? { what } : {}),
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

/** One REST call as nobody in particular that answers with its status rather than throwing on one: a strata backup's. */
async function ghAnswer(method, apiPath, body) {
  const answer = await githubCall('/github/rest', {
    method: 'POST', owner: '', timeoutMs: 125_000, body: { method, path: apiPath, timeoutMs: 120_000, ...(body ? { body } : {}) },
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
 * nobody in particular; the rate GitHub's headers gave is kept for the poll to pace itself by.
 */
async function graphqlPartial(query, variables) {
  const answer = await githubCall('/github/graphql', { method: 'POST', owner: '', body: { query, variables } });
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

/** PUT /agent-defaults: `{ cli?, claude?: {model, effort, mode}, agy?: {...} }`, merged; a value its CLI does not take is a 400. */
async function agentDefaultsSave(body = {}) {
  const b = body && typeof body === 'object' ? body : {};
  const now = await agentDefaults();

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

  await writeDoc(AGENT_DEFAULTS_DOC, AGENT_DEFAULTS_KEY, kept);
  agentDefaultsHeld.put(kept);
  hubPublish((path) => path === '/agent-defaults');

  return kept;
}

// -- Guided tours (tour-format.mjs) ---------------------------------------------------------
// The Rancher's tours, one key each in one ConfigMap. An agent saves one (the my-guided-tour skill; it reaches dev-api
// with no credential, as for Strata) and the page plays it: the page reads a tour whole (readTour) before playing, so
// this keeps only what can be stored and found again.
const TOURS_DOC = 'dev-tours';
const TOUR_MAX = 96 * 1024;

/** GET /tours: what is there to play, newest saved first. */
async function tours() {
  let map;

  try {
    map = await k8s(`/api/v1/namespaces/${ NAMESPACE }/configmaps/${ TOURS_DOC }`);
  } catch (e) {
    if (e.status === 404) {
      return [];
    }
    throw e;
  }

  return Object.values(map.data || {}).map((v) => {
    try {
      return JSON.parse(v);
    } catch (e) {
      return null;
    }
  }).filter((t) => t?.id).map((t) => ({
    id: t.id, title: t.title, summary: t.summary || '', channel: t.channel || 'any', about: t.about || null, steps: (t.steps || []).length, saved: t.saved || null,
  })).sort((a, b) => String(b.saved?.at || '').localeCompare(String(a.saved?.at || '')));
}

async function tourRead(id) {
  const tour = await readDoc(TOURS_DOC, `${ id }.json`);

  if (!tour) {
    throw failure(404, `No tour ${ id } on this Rancher.`);
  }

  return tour;
}

/** PUT /tours/<id>: a tour of that id saved, or replaced. */
async function tourSave(id, body) {
  const size = JSON.stringify(body ?? null).length;

  if (!body || typeof body !== 'object' || body.id !== id || body.format !== 1 || !Array.isArray(body.steps) || !body.steps.length) {
    throw failure(400, 'A tour is { format: 1, id: the one in the path, title, steps: [...] }.');
  }
  if (size > TOUR_MAX) {
    throw failure(400, `The tour is ${ size } bytes; at most ${ TOUR_MAX }.`);
  }
  const kept = { ...body, saved: { at: new Date().toISOString() } };

  await writeDoc(TOURS_DOC, `${ id }.json`, kept, { 'dev.rancher.io/kind': 'tours' });
  hubPublish((path) => path === '/tours' || path === `/tours/${ id }`);

  return { id, saved: kept.saved };
}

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
 * CLI does not take is the creator's mistake, and a 400 before anything is made.
 */
async function launchOfAsk(cli, asked = {}) {
  const launch = launchFor(await agentDefaults(), { ...asked, ...(cli ? { cli } : {}) });
  const problem = launchProblem(launch.cli, asked);

  if (problem) {
    throw failure(400, problem);
  }

  return launch;
}

/** PUT /comment-style: the profile, every key optional; what is kept is answered. */
async function commentStyleSave(body = {}) {
  const style = commentStyleOf({ ...(await commentStyle()), ...(body && typeof body === 'object' ? body : {}) });

  await writeDoc(COMMENT_STYLE_DOC, COMMENT_STYLE_KEY, style);
  commentStyleHeld.put(style);
  hubPublish((path) => path === '/comment-style');

  return style;
}

// The flaky tests everybody knows about, and a PR's CI as a verdict with them (ci-flakes.mjs says why). The
// registry is a ConfigMap, seeded with what the skills' known-flakes.json held.
const CI_FLAKES_DOC = 'dev-ci-flakes';
const CI_FLAKES_KEY = 'flakes.json';
const ciFlakesHeld = heldFor(5 * 60_000, () => readDoc(CI_FLAKES_DOC, CI_FLAKES_KEY));
/** A finished job's failing assertions: its log does not change, so it is read once. */
const ciAssertions = new Map();

async function ciFlakes() {
  const doc = await ciFlakesHeld.get().catch(() => null);

  return Array.isArray(doc?.flakes) ? doc.flakes : CI_FLAKES_SEED;
}

async function ciFlakesWrite(flakes) {
  await writeDoc(CI_FLAKES_DOC, CI_FLAKES_KEY, { flakes });
  ciFlakesHeld.put({ flakes });

  return flakes;
}

/** POST /ci/flakes: `{ job, assertion, note }`, two regular expressions and why it is not the PR's. */
async function ciFlakeAdd(body = {}) {
  const invalid = ciFlakeInvalid(body);

  if (invalid) {
    throw failure(400, invalid);
  }
  const flakes = await ciFlakes();
  const id = String(body.id || body.note || body.job).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'flake';
  const entry = {
    id:        flakes.some((f) => f.id === id) ? `${ id }-${ Date.now().toString(36) }` : id,
    job:       String(body.job),
    assertion: String(body.assertion),
    note:      String(body.note || ''),
    reruns:      0,
    lastRerunAt: '',
    lastPr:      '',
  };

  await ciFlakesWrite([...flakes, entry]);

  return entry;
}

/** POST /ci/flakes/{id}/seen: `{ repo, pr }`, counted each time it is rerun, so the registry says how flaky. */
async function ciFlakeSeen(id, body = {}) {
  const flakes = await ciFlakes();
  const flake = flakes.find((f) => f.id === id);

  if (!flake) {
    throw failure(404, `No known flake is called ${ id }.`);
  }
  const at = new Date().toISOString();
  const pr = body.pr ? `${ body.repo || DEFAULT_REPO }#${ Number(body.pr) }` : '';

  await ciFlakesWrite(flakes.map((f) => (f.id === id ? {
    ...f, reruns: (Number(f.reruns) || 0) + 1, lastRerunAt: at, lastPr: pr || f.lastPr,
  } : f)));

  return { id, reruns: (Number(flake.reruns) || 0) + 1 };
}

/**
 * GET /my-work/pr/{n}/ci/verdict: green, pending, failing or none, and each red check with its failing
 * assertion (from its job's log) and the known flake it is, if it is one.
 */
async function ciVerdict(repo, num) {
  const [item, red, flakes] = await Promise.all([
    githubCall(`/github/items/${ repo }/${ num }?kind=pr`),
    ciFailures(repo, num),
    ciFlakes(),
  ]);
  const failing = await Promise.all((red?.checks || []).map(async(check) => {
    let assertion = check.jobId ? ciAssertions.get(check.jobId) : undefined;

    if (assertion === undefined && check.jobId) {
      assertion = ciAssertionText((await ciFailureLog(repo, num, check.id).catch(() => null))?.text);
      if (ciAssertions.size > 500) {
        ciAssertions.delete(ciAssertions.keys().next().value);
      }
      ciAssertions.set(check.jobId, assertion);
    }
    const flake = ciFlakeMatch(flakes, check.name, assertion || '');

    return {
      id: check.id, name: check.name, url: check.url, jobId: check.jobId || null, run: ciRunOf(check.url), assertion: assertion || '', flake: flake ? { id: flake.id, note: flake.note } : null,
    };
  }));

  return {
    pr: num, sha: red?.sha || item?.detail?.meta?.headSha || '', ...ciVerdictOf(item?.detail?.meta?.ci, failing), failing,
  };
}

/** POST /my-work/pr/{n}/ci/rerun: `{ flakesOnly? }` - the failed jobs of each run behind a red check, run again. */
async function ciRerun(repo, num, body = {}) {
  const verdict = await ciVerdict(repo, num);
  const chosen = verdict.failing.filter((f) => f.run && (!body.flakesOnly || f.flake));
  const runs = [...new Set(chosen.map((f) => f.run))];

  for (const run of runs) {
    await ghWrite({
      method: 'POST', path: `/repos/${ repo }/actions/runs/${ run }/rerun-failed-jobs`, body: {}, item: { repo, number: Number(num) },
    });
  }
  for (const id of new Set(chosen.map((f) => f.flake?.id).filter(Boolean))) {
    await ciFlakeSeen(id, { repo, pr: num }).catch(() => {});
  }

  return { rerun: runs, checks: chosen.map((f) => f.name), flakes: chosen.filter((f) => f.flake).length };
}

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
  root:            reviewStore,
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
const dependabotFile = () => `${ reviewStore() }/.dependabot/reviews.json`;

/** The Assistant's messages (assistant-messages.mjs, spec step 2a): one document, written whole. */
const assistantFile = () => `${ reviewStore() }/.assistant/messages.json`;

/**
 * Change the Assistant's messages: `change(doc)` answers `{ doc, changed }`, written and pushed to the pages watching
 * GET /assistant when it changed. Never throws: what the Assistant says is never why an event or a run went wrong.
 */
function assistantChange(change) {
  try {
    const { doc, changed } = change(assistantDoc(readStoreDoc(assistantFile())));

    if (changed) {
      writeStoreDoc(assistantFile(), trimMessages(doc));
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
        step = upsertMessage(doc, reviewRequestMessage(e));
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

/** Today's asks of the Assistant (spec step 2b): a ledger by UTC day, so closing an ask's tab does not undo its count. */
const assistantAsksFile = () => `${ reviewStore() }/.assistant/asks.json`;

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
  // A suggestion's run (step 2b) says its own picks.
  if (!run || /^suggest-/.test(String(run.automation || ''))) {
    return;
  }
  assistantChange((doc) => upsertMessage(doc, runMessage(run)));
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

/** Every review thread on the pull request, with the id a reply is filed against. */
async function prThreads(num, repo) {
  const [owner, name] = repo.split('/');
  const data = await graphql(`
    query($owner: String!, $name: String!, $num: Int!) {
      repository(owner: $owner, name: $name) {
        pullRequest(number: $num) {
          reviewThreads(first: 100) {
            nodes {
              id isResolved isOutdated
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

const SKILLS_MAP = process.env.DEV_SKILLS_MAP || 'dev-skills';
/** The default the published chart put on Dev's UIPlugin (dev-settings.mjs), read with the settings; '' for none. */
let aiSkillsDefaultRepo = '';
/** Why the last read of the repository failed while a saved copy was used instead; '' when it did not. */
let aiSkillsFailure = '';

async function aiSkillsDefaultRefresh() {
  const plugin = await k8s(`/apis/catalog.cattle.io/v1/namespaces/${ DEV_SETTINGS_PLUGIN.namespace }/uiplugins/${ DEV_SETTINGS_PLUGIN.name }`).catch((e) => (e.status === 404 ? null : undefined));

  if (plugin !== undefined) {
    aiSkillsDefaultRepo = devSettingsSkillsDefault(plugin);
  }
}

/** The skills repository in use: the cluster's choice (DEV_AI_SKILLS_REPO, then `skillsRepo`), else the default. */
function aiSkillsRepo() {
  return devSettingsSkills(devSettings(), aiSkillsDefaultRepo).repo;
}

/** The repository, or a 409 that names the setting: there is no default repository of skills. */
function aiSkillsRepoOrRefuse() {
  if (!aiSkillsRepo()) {
    throw failure(409, `No skills repository is set: ${ devSettingsMissing('skillsRepo') }`);
  }

  return aiSkillsRepo();
}
const AI_SKILLS_REF = process.env.DEV_AI_SKILLS_REF || 'main';
const AI_SKILLS_ROOT = process.env.DEV_AI_SKILLS_ROOT || 'rancher-dashboard';
const AI_SKILLS_SNAPSHOT = 'dev-ai-skills';
const AI_SKILLS_CHECK_MS = 60_000;
const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,60}$/;

/** The one seed key this extension ships. Every other key is the repository's. */
const SHIPPED_KEY = 'CLAUDE.dev.md';

/** The seed keys the repository owns. The extension's own seed must not carry any of these. */
function repoOwnsKey(key) {
  return key !== SHIPPED_KEY;
}

/** Where a path in the repository lands in the seed, or null for a file that is not the seed's. */
function seedKeyFor(repoPath) {
  if (!repoPath.startsWith(`${ AI_SKILLS_ROOT }/`)) {
    return null;
  }
  const rel = repoPath.slice(AI_SKILLS_ROOT.length + 1);

  if (rel.startsWith('.claude/skills/') || rel.startsWith('.claude/rules/')) {
    return rel.slice('.claude/'.length);
  }

  // The workspace's scripts, under seed/ there and at the seed's root here: seed/bin/x is bin/x.
  if (rel.startsWith('seed/')) {
    const key = rel.slice('seed/'.length);

    return key && key !== SHIPPED_KEY ? key : null;
  }

  return rel === 'CLAUDE.md' ? rel : null;
}

/**
 * A GitHub tarball as { path: text }, paths without the "<owner>-<repo>-<sha>/" GitHub puts first.
 * POSIX tar: 512-byte headers, ustar's name prefix, and the pax records GitHub uses for long paths.
 */
function untar(tgz) {
  const buf = zlib.gunzipSync(tgz);
  const text = (b, start, length) => {
    const field = b.subarray(start, start + length);
    const nul = field.indexOf(0);

    return field.subarray(0, nul < 0 ? length : nul).toString('utf8');
  };
  const files = {};
  let offset = 0;
  let paxPath = null;

  while (offset + 512 <= buf.length) {
    const header = buf.subarray(offset, offset + 512);

    if (header.every((b) => b === 0)) {
      break;
    }
    const size = parseInt(text(header, 124, 12).trim() || '0', 8);
    const type = header[156] ? String.fromCharCode(header[156]) : '0';
    const prefix = text(header, 257, 5) === 'ustar' ? text(header, 345, 155) : '';
    const body = buf.subarray(offset + 512, offset + 512 + size);

    offset += 512 + Math.ceil(size / 512) * 512;

    if (type === 'x') {
      paxPath = (/(?:^|\n)\d+ path=([^\n]*)\n/.exec(body.toString('utf8')) || [])[1] || null;
      continue;
    }
    if (type !== '0') {
      paxPath = null;
      continue;
    }
    const name = paxPath || (prefix ? `${ prefix }/${ text(header, 0, 100) }` : text(header, 0, 100));

    paxPath = null;
    files[name.replace(/^[^/]+\//, '')] = body.toString('utf8');
  }

  return files;
}

let aiSkills = null; // { sha, files, automations, checkedAt }
let aiSkillsInFlight = null;

async function aiSkillsSnapshot() {
  try {
    const map = await k8s(`/api/v1/namespaces/${ NAMESPACE }/configmaps/${ AI_SKILLS_SNAPSHOT }`);
    const snapshot = JSON.parse(zlib.gunzipSync(Buffer.from(map.data['snapshot.json.gz.b64'], 'base64')).toString('utf8'));

    // A copy kept by a release that still shipped the scripts itself has no layout step in it,
    // and one of this extension's own keys; a copy from before automations moved here has no
    // `automations` field. Fetch fresh in either case.
    return snapshot?.files?.['layout.mjs'] && !(SHIPPED_KEY in snapshot.files) && snapshot.automations ? snapshot : null;
  } catch {
    return null;
  }
}

async function saveAiSkillsSnapshot(snapshot) {
  const data = { 'snapshot.json.gz.b64': zlib.gzipSync(Buffer.from(JSON.stringify(snapshot))).toString('base64') };
  const p = `/api/v1/namespaces/${ NAMESPACE }/configmaps/${ AI_SKILLS_SNAPSHOT }`;

  try {
    await k8s(p, { method: 'PATCH', body: JSON.stringify({ data }) });
  } catch (e) {
    if (e.status !== 404) {
      throw e;
    }
    await k8s(`/api/v1/namespaces/${ NAMESPACE }/configmaps`, {
      method: 'POST',
      body:   JSON.stringify({
        apiVersion: 'v1', kind: 'ConfigMap', metadata: { namespace: NAMESPACE, name: AI_SKILLS_SNAPSHOT, labels: { 'dev.rancher.io/kind': 'ai-skills' } }, data,
      }),
    });
  }
}

/**
 * The repository's files at the branch's current commit. Checked at most once a minute, and only
 * downloaded when the commit moved. The last good copy is kept in a ConfigMap so a restart while
 * GitHub is unreachable still serves skills; with no copy at all this throws rather than serve a
 * seed without skills, because laying that out would empty every workspace's .claude.
 */
async function aiSkillsFiles(force = false) {
  if (!force && aiSkills && Date.now() - aiSkills.checkedAt < AI_SKILLS_CHECK_MS) {
    return aiSkills;
  }
  if (aiSkillsInFlight) {
    return aiSkillsInFlight;
  }
  aiSkillsInFlight = (async() => {
    try {
      aiSkillsRepoOrRefuse();
      // Through external-services-api, which holds the token: the skills may live in a private
      // repository, so without one this fails as before, with the service's "no token" 503.
      const head = await githubRaw(`/repos/${ aiSkillsRepo() }/commits/${ encodeURIComponent(AI_SKILLS_REF) }`, 'application/vnd.github.sha').catch((e) => {
        throw e.github ? failure(502, `GitHub could not resolve ${ aiSkillsRepo() }@${ AI_SKILLS_REF }: ${ e.github }`) : e;
      });
      const sha = (await head.text()).trim();

      if (!aiSkills) {
        aiSkills = await aiSkillsSnapshot();
      }
      if (aiSkills?.sha === sha) {
        aiSkills.checkedAt = Date.now();

        return aiSkills;
      }
      const tarball = await githubRaw(`/repos/${ aiSkillsRepo() }/tarball/${ sha }`, 'application/vnd.github+json').catch((e) => {
        throw e.github ? failure(502, `GitHub would not send ${ aiSkillsRepo() }@${ sha.slice(0, 12) }: ${ e.github }`) : e;
      });
      const tarFiles = untar(Buffer.from(await tarball.arrayBuffer()));
      const files = {};

      for (const [repoPath, content] of Object.entries(tarFiles)) {
        const key = seedKeyFor(repoPath);

        if (key) {
          files[key] = content;
        }
      }
      const automations = automationRepoParse(tarFiles, AI_SKILLS_ROOT);

      if (!Object.keys(files).some((k) => /^skills\/[^/]+\/SKILL\.md$/.test(k))) {
        throw failure(502, `${ aiSkillsRepo() }@${ sha.slice(0, 12) } has no skills under ${ AI_SKILLS_ROOT }/.claude/skills.`);
      }
      // The step that lays a workspace out is one of the repository's files now. A seed without
      // it cannot be laid out at all, so a commit that lost it is refused like one with no skills.
      if (!files['layout.mjs']) {
        throw failure(502, `${ aiSkillsRepo() }@${ sha.slice(0, 12) } has no ${ AI_SKILLS_ROOT }/seed/layout.mjs.`);
      }
      aiSkills = {
        sha, files, automations, checkedAt: Date.now(),
      };
      aiSkillsFailure = '';
      await saveAiSkillsSnapshot({ sha, files, automations }).catch((e) => console.error('[dev-api] could not keep the ai-skills snapshot:', e.message || e));
      console.log(`[dev-api] skills from ${ aiSkillsRepo() }@${ sha.slice(0, 12) }: ${ Object.keys(files).length } files, ${ Object.keys(automations.defs).length } automations`);

      return aiSkills;
    } catch (e) {
      const last = aiSkills || await aiSkillsSnapshot();

      if (last) {
        aiSkillsFailure = String(e.message || e);
        console.error(`[dev-api] keeping skills from ${ last.sha.slice(0, 12) }: ${ e.message || e }`);
        aiSkills = { ...last, checkedAt: Date.now() };

        return aiSkills;
      }
      throw e.status ? e : failure(503, `The skills could not be fetched from ${ aiSkillsRepo() }: ${ e.message || e }`);
    } finally {
      aiSkillsInFlight = null;
    }
  })();

  return aiSkillsInFlight;
}

/** What the extension itself ships, without anything the repository owns. */
function shippedSeed() {
  const seed = bakedSeed();

  for (const key of Object.keys(seed)) {
    if (repoOwnsKey(key)) {
      delete seed[key];
    }
  }

  return seed;
}

function fnv(text) {
  let h = 2166136261;

  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }

  return (h >>> 0).toString(16);
}

let bakedVersion = '';

/**
 * A file of a skill that is not its SKILL.md: a script, a template, a manifest.
 *
 * A skill is a directory, and a third of them carry something beside the prose - `share.sh`,
 * `a11y-probe.mjs`, `rancher-share-app.yaml` - that the SKILL.md tells the agent to run. Editing
 * the prose and not the script it names is editing half the skill.
 *
 * Flat names only: no directory separators, and nothing that could climb out of the skill's own
 * folder. Everything in the repository is flat, and a ConfigMap key cannot hold a slash anyway.
 */
const SKILL_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Where one file's override is kept. SKILL.md keeps the key it has always had. */
function overrideKey(name, path) {
  return path === 'SKILL.md' ? `skill__${ name }` : `file__${ name }__${ path }`;
}

/** The overrides: SKILL.md text by skill, other files by `<skill>/<file>`, and the ConfigMap's version. */
async function skillOverrides() {
  try {
    const map = await k8s(`/api/v1/namespaces/${ NAMESPACE }/configmaps/${ SKILLS_MAP }`);
    const skills = {};
    const files = {};

    for (const [key, value] of Object.entries(map.data || {})) {
      const skill = /^skill__([a-z0-9-]+)$/.exec(key);
      const file = /^file__([a-z0-9-]+)__(.+)$/.exec(key);

      if (skill) {
        skills[skill[1]] = value;
      } else if (file && SKILL_FILE.test(file[2])) {
        files[`${ file[1] }/${ file[2] }`] = value;
      }
    }

    return { skills, files, version: map.metadata?.resourceVersion || '' };
  } catch (e) {
    if (e.status === 404) {
      return { skills: {}, files: {}, version: '' };
    }
    throw e;
  }
}

/** The seed the workspaces are laid out from: what shipped, the repository's files, then the edited skills. */
async function agentSeed() {
  const seed = { ...shippedSeed(), ...(await aiSkillsFiles()).files };
  const { skills, files } = await skillOverrides();

  for (const [name, content] of Object.entries(skills)) {
    seed[`skills/${ name }/SKILL.md`] = content;
  }
  for (const [path, content] of Object.entries(files)) {
    seed[`skills/${ path }`] = content;
  }

  return seed;
}

/** What the seed is now, for a workspace to compare its own copy against: shipped hash, repository commit, overrides. */
async function seedVersion() {
  if (!bakedVersion) {
    bakedVersion = fnv(JSON.stringify(shippedSeed()));
  }
  const { sha } = await aiSkillsFiles();
  const { version } = await skillOverrides();

  return `${ bakedVersion }+${ sha.slice(0, 12) }${ version ? `+${ version }` : '' }`;
}

function skillDescription(text) {
  const front = /^---\n([\s\S]*?)\n---/.exec(text || '');
  const line = front && /^description:\s*(.+)$/m.exec(front[1]);

  return line ? line[1].trim().slice(0, 300) : '';
}

async function listSkills() {
  const seed = (await aiSkillsFiles()).files;
  const { skills, files } = await skillOverrides();
  const names = Object.keys(seed).map((key) => /^skills\/([a-z0-9-]+)\/SKILL\.md$/.exec(key)?.[1]).filter(Boolean);

  for (const name of Object.keys(skills)) {
    if (!names.includes(name)) {
      names.push(name);
    }
  }

  return names.sort().map((name) => ({
    name,
    description: skillDescription(skills[name] ?? seed[`skills/${ name }/SKILL.md`]),
    overridden:  name in skills || Object.keys(files).some((path) => path.startsWith(`${ name }/`)),
    // How many files the skill carries beside its prose, so the list can say so without
    // reading every skill.
    files:       skillFileNames(name, seed, files).length,
  }));
}

/** The names of one skill's supporting files: what the repository ships, plus anything edited here. */
function skillFileNames(name, seed, overrides) {
  const found = new Set();

  for (const key of Object.keys(seed)) {
    const m = new RegExp(`^skills/${ name }/(.+)$`).exec(key);

    if (m && m[1] !== 'SKILL.md' && SKILL_FILE.test(m[1])) {
      found.add(m[1]);
    }
  }
  for (const key of Object.keys(overrides)) {
    const m = new RegExp(`^${ name }/(.+)$`).exec(key);

    if (m && m[1] !== 'SKILL.md') {
      found.add(m[1]);
    }
  }

  return [...found].sort();
}

async function readSkill(name) {
  if (!SKILL_NAME.test(name)) {
    throw failure(400, 'Not a skill name.');
  }
  const seed = (await aiSkillsFiles()).files;
  const baked = seed[`skills/${ name }/SKILL.md`] || '';
  const { skills, files } = await skillOverrides();

  if (!baked && !(name in skills)) {
    throw failure(404, `There is no skill called ${ name }.`);
  }

  return {
    name,
    content:    skills[name] ?? baked,
    baked,
    overridden: name in skills,
    // The scripts and manifests the prose tells the agent to run, each with the same three
    // facts as the prose itself: what it is now, what shipped, and whether those differ.
    files:      skillFileNames(name, seed, files).map((path) => ({
      path,
      content:    files[`${ name }/${ path }`] ?? seed[`skills/${ name }/${ path }`] ?? '',
      baked:      seed[`skills/${ name }/${ path }`] || '',
      overridden: `${ name }/${ path }` in files,
    })),
  };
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

const OPENAPI = {
  openapi: '3.1.0',
  info:    {
    title:       'Dev extension API',
    version:     '1',
    description: 'Workspaces and the harness my-work routes. Served by the dev-api Deployment in dev-system. Writes are made by the process holding its lease and carry `servedBy`; for the seconds that changes hands (a release) a write may be answered 503 with `Retry-After` and `retryInMs`, and nothing was written: send it again. Each operation\'s `x-dev-class` says who may call it (h anyone, p a person, a an administrator, w a workspace\'s or the agent\'s pod, s dev-api; `:<kind><n>` names the object). The header `x-dev-proof` is reserved for a workspace command\'s proof.',
  },
  paths: {
    /*
     * Workspaces, described because an agent can now take one and give it back.
     *
     * `tools` has had a rule and a CLI for a long time; a workspace had a POST nobody had
     * written down and no way to undo it. An agent given a URL and a sentence invents the rest,
     * which is the note at the top of this spec - so the pair is described rather than half of
     * it.
     */
    '/events': {
      get: {
        operationId: 'eventSocket',
        summary:     'Watch paths on a websocket: the same hub as /events/stream, where an upgrade survives the path in.',
        description: [
          'Send `{"sub": ["/a", "/b"]}` - the whole set, so a reconnect is one frame - and each',
          'path whose answer has changed arrives as `{"t": path, "r": revision, "d": answer}`,',
          'carrying exactly what a GET of that path returns. A beat every twelve seconds tells a',
          'quiet socket from a dead one. Use `/events/stream` where an upgrade does not get',
          'through, which through an apiserver service proxy it may not.',
        ].join(' '),
        responses: { 101: { description: 'The socket.' } },
      },
    },
    '/events/stream': {
      get: {
        operationId: 'eventStream',
        summary:     'Watch paths as server-sent events: the transport for a chain that will not carry a websocket.',
        description: [
          'Pass each path to watch as a repeated `sub` query parameter. The answer is a stream',
          'of `data:` frames, one per path whose answer has changed, each carrying exactly what',
          'a GET of that path returns - plus a beat every twelve seconds so a reader can tell a',
          'quiet stream from a dead one. `/events` is the same thing over a websocket.',
        ].join(' '),
        responses: { 200: { description: 'The stream, until the reader goes away.' } },
      },
    },
    '/housekeeping': {
      get: {
        operationId: 'readHousekeeping',
        summary:     'Whether this service tidies the node, and what its last sweep did.',
        description: [
          'About every ten minutes this removes trees whose workspace is gone, keeps the newest',
          'three node_modules templates and tags untagged artifacts. `housekeeping` is what a page',
          'reads to decide it need not do any of that itself: false on a cluster with no Apps',
          'Plus, when the workspaces mount cannot be written, or when the last sweep could not run.',
          '',
          '`last` is the last sweep: `skipped` names what stopped it, `installations` or `disk`',
          'stopping everything and `registrar` stopping only the removal of trees. `kept` is the',
          'trees it asked about and left, `tokens` what became of the Rancher tokens of the trees it took,',
          '`errors` what failed.',
          '',
          '`keeps` is this process\'s last fifty removals of a deleted workspace, newest last: its DELETE',
          '(`by: delete`, with its Rancher token) and its tree (`by: tree`, or `again`), with `artifacts`',
          '`kept`, `none` or `failed` and each token\'s `result`: `deleted`, `gone`, `shared`, `kept` or',
          '`failed`.',
        ].join('\n'),
        responses: { 200: { description: 'The flag, the cadence, the last sweep (null before the first) and the last removals.' } },
      },
    },
    '/registrar': {
      get: {
        operationId: 'readRegistrar',
        summary:     'The workspace projection this service keeps, as the sidebar draws it.',
        description: [
          'Every workspace with its role, its state and what it is for, as `{rev, changedAt,',
          'checkedAt, workspaces}`: `rev` moves when the list changes, `changedAt` is when it last',
          'did, `checkedAt` when it was last looked at (every 15 s while this process is well). Served',
          'from memory and pushed on the event socket when the list changes; the `dev-workspaces`',
          'ConfigMap holds the same list, written only when it changes.',
        ].join(' '),
        responses: { 200: { description: 'The list, with when it changed and when it was checked.' } },
      },
    },
    '/registrar/downstream': {
      get: {
        operationId: 'readDownstreamWorkspaces',
        summary:     'The workspaces whose Installation puts them on a cluster other than `local`: `{workspaces: [{name, cluster}]}`.',
        description: 'From the Installations this service watches (step 10), for the agent pod\'s registrar-state.sh, which reports their Deployments\' state into the registrar and skips its loop when there are none. A share or a preview is left out. 503 while the watch cannot vouch for its copy; the script then lists the Installations itself.',
        responses:   { 200: { description: 'The workspaces.' }, 503: { description: 'Not watching the Installations just now.' } },
      },
    },
    '/workspaces': {
      get: {
        operationId: 'listWorkspaces',
        summary:     'Every workspace, with its namespace, its App, which cluster it is on and which repository it is for.',
        responses:   { 200: { description: 'The workspaces.' } },
      },
      post: {
        operationId: 'createWorkspace',
        summary:     'Make a workspace, or start work in one: the one way either is done, for a page, an automation or an agent.',
        description: [
          'Answers once the workspace\'s Installation exists and - when `message` is given - its',
          'conversation is registered with the message queued. Everything after that is a *setup*',
          'dev-api carries through on its own, whether or not the caller is still there: the',
          'workspace rendered, its pod woken and waited for until it has cloned and installed, the',
          'pod prepared (skills, gh, tokens, checkout), the conversation\'s pane started, and the',
          'message seen taken - typed in if the pane started without reading it. Read it, or watch',
          'it on the event socket, at `/workspaces/{name}/setup`.',
          '',
          'A workspace that already exists is used as it is: the request then only starts the',
          'conversation. Work that has a `pr-<n>` workspace keeps it; otherwise a leased workspace',
          'wears its kind in its name (`lte-` is added when it fits), and the answer says the name it',
          'ended up with. Since step 17 a workspace is labelled with what it is for (kind, pr, issue,',
          'bug, repo, leased: see `GET /workspaces/for`). A review or a fix whose name is another',
          'repository\'s workspace goes to its own: the one its labels find, else one made under a',
          'name of its own (`lte-pr-222-<repository>`). Any other request whose name is another',
          'repository\'s workspace, and one with `create: false`, is a 409 that says whose it is.',
          '',
          '`repo` is what the workspace clones and what every page about it asks GitHub about.',
          `It defaults to ${ DEFAULT_REPO }. The tree is called \`dashboard\` whatever the repository is;`,
          'read `git remote -v` and pass `gh -R owner/name` explicitly.',
          '',
          'The message: `prompt` is what is said (empty registers a conversation and says nothing).',
          '`title` names the conversation and is how an existing one is found; `conversation` names',
          'one by id instead. `find` is `title` (default), `any` (else the newest) or `none` (always a',
          'new one). `open` is what happens when the found one is running: `send` (default) types the',
          'message in, `leave` leaves it alone, `new` starts one beside it. A running conversation',
          'waiting on an answer is never typed into (409).',
          '',
          '`?wait=<seconds>` (at most 1500) answers once the setup has settled - done, waiting or',
          'failed - and `note` then says how it ended: what an automation\'s script prints.',
        ].join('\n'),
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type:       'object',
                required:   ['name'],
                properties: {
                  name:       { type: 'string', description: 'Lowercase letters, numbers and dashes, 40 characters or fewer.' },
                  app:        { type: 'string', description: `The Apps Plus app to make it from. Defaults to ${ LTE_APP }.` },
                  repo:       { type: 'string', description: `owner/name. Defaults to ${ DEFAULT_REPO }.` },
                  title:      { type: 'string', description: 'What it is about, shown beside its name.' },
                  rancherUrl: { type: 'string', description: 'The Rancher its tools point at. Defaults to the one the newest workspace uses.' },
                  role:       { type: 'string', description: 'Which nav group it belongs in.' },
                  context:    { type: 'object', description: '{issue, pr, bug} the work is for: the skills are laid out for it and the workspace is labelled with it. Read off the name by default.' },
                  create:     { type: 'boolean', description: 'false: refuse (404) rather than make one that is not there.' },
                  message:    {
                    type:       'object',
                    properties: {
                      prompt:       { type: 'string' },
                      title:        { type: 'string' },
                      conversation: { type: 'string' },
                      from:         { type: 'string', description: 'Where it was started; goes into a new conversation\'s id.' },
                      context:      { type: 'string', description: 'Context the agent gets with the first message and the chat does not show.' },
                      cli:          { type: 'string', enum: ['', 'agy'] },
                      find:         { type: 'string', enum: ['title', 'any', 'none'] },
                      open:         { type: 'string', enum: ['send', 'leave', 'new'] },
                      template:     { type: 'string', enum: MESSAGE_TEMPLATES, description: 'Instead of prompt: a first message dev-api writes for `pr` (for `fix`, `issue`; for `doc`, `issue` of the repository whose docs the workspace\'s holds), with the person\'s edits; `ship` is live dev\'s release checklist, for an experiment.' },
                      pr:           { type: 'integer', description: 'The pull request a template is about; the workspace\'s own by default.' },
                      issue:        { type: 'integer', description: 'The issue a `fix` or a `doc` is about; a `fix`\'s is the workspace\'s own by default.' },
                      newTitle:     { type: 'string', description: 'What a conversation made new is called, when it differs from `title`.' },
                      once:         { type: 'string', description: 'Sent once for this key: a repeat says where the first went and does nothing.' },
                    },
                  },
                },
              },
            },
          },
        },
        responses: {
          200: { description: '{name, created, app, repo, conversation: {id, title, cli?, reused, delivery}, setup}. `cli` is what a new conversation was made with.' },
          400: { description: 'Something in the request is not what it says.' },
          404: { description: '`create: false`, or a `conversation` the workspace does not have.' },
          409: { description: 'The workspace is being deleted, the conversation is waiting on an answer, or the name is another repository\'s workspace and none can be made in its place.' },
        },
      },
    },
    '/workspaces/for': {
      get: {
        operationId: 'workspacesFor',
        summary:     'The workspaces that are one piece of work - a review of a pull request, the fix of an issue, a Jira bug - by their labels, newest first.',
        description: [
          'Read from the labels every workspace carries since step 17 of the data-model refactor',
          '(`dev.rancher.io/kind`, `/pr`, `/issue`, `/bug`, `/repo`, `/leased`), not from names: a',
          'leased workspace whose name had no room for `lte-` is found, and another repository\'s',
          'workspace of the same number is not. Ask for one of `pr`, `issue` or `bug`. A pull request\'s',
          `and an issue's number is one in \`repo\` (${ DEFAULT_REPO } when absent); a Jira key is one`,
          'anywhere, and its repository is compared only when `repo` is given. An empty list is the',
          'answer for work with no workspace.',
        ].join('\n'),
        parameters: [
          { name: 'repo', in: 'query', schema: { type: 'string' }, description: `owner/name. Defaults to ${ DEFAULT_REPO }.` },
          { name: 'pr', in: 'query', schema: { type: 'integer' }, description: 'A pull request: its review workspaces.' },
          { name: 'issue', in: 'query', schema: { type: 'integer' }, description: 'An issue: its fix workspaces.' },
          { name: 'bug', in: 'query', schema: { type: 'string' }, description: 'A Jira key, e.g. SURE-12345: its workspaces.' },
        ],
        responses: {
          200: { description: '{repo, pr, issue, bug, workspaces: [{name, repo, createdAt, kind, pr?, issue?, bug?, leased, labelled?}]}; `labelled: false` for a tree read off its name.' },
          400: { description: 'Not exactly one of pr, issue and bug, or a repository that is not owner/name.' },
        },
      },
    },
    '/workspaces/setup': {
      get: {
        operationId: 'listWorkspaceSetups',
        summary:     'Every setup dev-api holds: what is being made or started, where each got to, and why any stopped.',
        responses:   { 200: { description: '{setups: [...]}, newest first.' } },
      },
    },
    '/workspaces/{name}/setup': {
      get: {
        operationId: 'getWorkspaceSetup',
        summary:     'One workspace\'s setup: its step, state (working, waiting, failed, done), note, error and conversations.',
        responses:   { 200: { description: '{name, setup} - setup is null when there is none.' } },
      },
    },
    '/workspaces/{name}/setup/retry': {
      post: {
        operationId: 'retryWorkspaceSetup',
        summary:     'Try a stopped or waiting setup again now, from the step it stopped at.',
        responses:   { 200: { description: 'The setup.' }, 404: { description: 'No setup.' } },
      },
    },
    '/workspaces/{name}/rancher-token': {
      post: {
        operationId: 'giveWorkspaceRancherToken',
        summary:     'A dashboard\'s Rancher token for a setup waiting on one. Refused from inside a workspace.',
        responses:   { 200: { description: 'Taken; a waiting setup goes on.' } },
      },
    },
    '/workspaces/{name}/rancher-token/claim': {
      post: {
        operationId: 'claimWorkspaceRancherToken',
        summary:     'Claim the mint of the Rancher token a setup waits on, `{"by": "<tab>"}`: only the holder mints, so a wait costs one token.',
        description: 'One claimant holds it until the token arrives or a minute passes; the holder asking again is told it holds it. Answers `{name, claimed, retryInMs, why}` with a 200 whoever wins. Refused from inside a workspace.',
        responses:   { 200: { description: '{name, claimed, retryInMs, why}.' }, 400: { description: 'No `by`.' } },
      },
    },
    '/workspaces/{name}/presence': {
      post: {
        operationId: 'sayWorkspaceShown',
        summary:     'A page is showing this workspace: it is not stopped for idleness for the next twelve minutes.',
        responses:   { 200: { description: '{name, forMs}.' } },
      },
    },
    '/workspaces/{name}/proofs': {
      post: {
        operationId: 'mintProof',
        summary:     'A ticket for one command in this workspace: `{"origin": "dev-shell"|"page", "conversation"?}`.',
        description: 'Good once, for ten seconds, in the name of the workspace\'s owner. `dev-shell` is minted for the agent pod and `page` for a person; never for the workspace\'s own pod. /seed/dev-proof trades it at external-services-api before the command starts. 503 while no proof key is here: the command runs without one.',
        responses:   { 200: { description: '`{ ticket, expires }`.' }, 400: { description: 'No origin, or `setup`, which dev-api mints itself.' }, 403: { description: 'Not this caller\'s to mint.' } },
      },
    },
    '/workspaces/{name}/node-modules': {
      post: {
        operationId: 'linkNodeModules',
        summary:     'node_modules for the tree, linked from its owner\'s template of `?hash=` (the first twelve hex of yarn.lock\'s sha1).',
        description: 'Only the workspace\'s own pod asks. `linked`, `copied` (a link failed), `none` (no template), `exists` (the tree has node_modules) or `refused`.',
        responses:   { 200: { description: '`{ state, why? }`.' } },
      },
    },
    '/workspaces/{name}/node-modules/template': {
      post: {
        operationId: 'keepNodeModulesTemplate',
        summary:     'The owner\'s template of `?hash=`, linked from the tree\'s own install, when there is none.',
        responses:   { 200: { description: '`{ state: made|exists|none|refused|failed, why? }`.' } },
      },
    },
    '/workspaces/{name}/prepare': {
      post: {
        operationId: 'prepareWorkspace',
        summary:     'Prepare its pod - skills, gh, tokens, checkout - unless it already is for this pod and these skills. `?force=1` redoes it.',
        responses:   { 200: { description: '{prepared, skipped}.' }, 409: { description: 'Its pod is not up.' } },
      },
    },
    '/workspaces/{name}/running': {
      post: {
        operationId: 'setWorkspaceRunning',
        summary:     'Start or stop its pod: `{"running": true|false}`.',
        responses:   { 200: { description: '{name, running}.' }, 404: { description: 'No such workspace.' } },
      },
    },
    '/workspaces/{name}/role': {
      put: {
        operationId: 'setWorkspaceRole',
        summary:     'Which nav group it is in: `{"role": "review"}`.',
        responses:   { 200: { description: '{name, role}.' } },
      },
    },
    '/workspaces/{name}/stage': {
      put: {
        operationId: 'holdWorkspaceStage',
        summary:     'Hold its stage by hand, `{"stage": "review"}`, or let it go, `{"stage": null}`.',
        description: 'The one write of a manual stage (step 9): merged into the stage store as this workspace\'s record, never replacing the store. A held stage keeps `basis`, the hard derivation it was chosen against, and stands until a hard derivation other than that one comes; letting go stores what the rules say now. Runs the status tick and answers the status; records `by` when ui-aggregator-api named the caller, and the `stage.changed` event. A bug\'s stage is its Jira ticket\'s and is not held here.',
        responses:   {
          200: { description: '{record, status, refreshed}.' }, 400: { description: 'Not a stage of its kind.' }, 404: { description: 'No status for it.' }, 409: { description: 'Not a review or a fix, or not written.' },
        },
      },
    },
    '/workspaces/{name}': {
      delete: {
        operationId: 'deleteWorkspace',
        summary:     'Remove a workspace and release everything it holds.',
        description: [
          'Its conversations, its tools (a dev server stops now, not through the teardown), its',
          'Installation (whose Bundle takes the namespace), its shares and its credentials binding,',
          'and the Rancher token minted for it, deleted by the token itself: only the one it holds, and',
          'only when no other workspace holds it too (`tokens`, each `deleted`, `gone`, `shared`, `kept`',
          'or `failed`; a failure does not stop the delete).',
          'With `?tree=1` its tree on the node goes too, its artifacts kept under .artifacts first;',
          'without it the tree stays, listed as a workspace with nothing running, until somebody',
          'deletes it from the page - what an agent giving back a workspace it borrowed wants.',
        ].join('\n'),
        responses: { 200: { description: '{deleted, conversations, tree, tokens}.' }, 404: { description: 'Nothing of that name.' } },
      },
    },
    /*
     * Tools. The most-used routes in this API and the least described, which is the wrong way
     * round: `bin/tools` inside a workspace calls exactly these, and so does the Tools page.
     */
    '/tools': {
      get: {
        operationId: 'listTools',
        summary:     'Every tool running anywhere, with its workspace, lease and address.',
        responses:   { 200: { description: 'The tools.' } },
      },
    },
    '/rancher-master': {
      get: {
        operationId: 'rancherMaster',
        summary:     'rancher/dashboard master, in front of a Rancher: where it is and which build it serves.',
        description: [
          'One for every workspace. Open `url` to try something against master instead of building',
          'master yourself. `status.current` is the commit being served, `status.head` is master now',
          '(its build lands about 15 minutes after the push), and `status.paused` / `status.pin` say',
          'whether a person has held it on an earlier build. Signing in is that Rancher\'s own.',
        ].join('\n'),
        responses: { 200: { description: 'Where it is, or `installed: false`.' } },
      },
    },
    '/tools/{workspace}': {
      get: {
        operationId: 'workspaceTools',
        summary:     'All four kinds for one workspace, running or not.',
        description: [
          'Always four entries, because "not running" is an answer: a page offering to start one',
          'needs to know it is not there. The shared browser is always present and is not leased.',
        ].join('\n'),
        responses: { 200: { description: 'The tools for that workspace.' } },
      },
    },
    '/tools/{workspace}/{kind}': {
      get: {
        operationId: 'toolState',
        summary:     'One tool: whether it is there, whether it answers, and when its lease ends.',
        responses:   { 200: { description: 'The tool.' } },
      },
      post: {
        operationId: 'startTool',
        summary:     'Start a tool, or renew the one already there.',
        description: [
          'Idempotent on purpose: asking twice gets the tool and a fresh lease rather than an',
          'error about a namespace that exists.',
          '',
          'Three of the four kinds are per workspace and can be started freely. `browser` is one',
          'Chromium every workspace drives - two agents in it at once are in each other\'s tabs,',
          'so take a context of your own rather than the default one.',
        ].join('\n'),
        responses: { 200: { description: 'The tool, with its lease.' } },
      },
      delete: {
        operationId: 'stopTool',
        summary:     'Release a tool now rather than at the end of its lease.',
        responses:   { 200: { description: 'Released. The shared browser answers without releasing anything.' } },
      },
    },
    '/tools/{workspace}/{kind}/renew': {
      post: {
        operationId: 'renewTool',
        summary:     'Extend the lease on a tool that is already running.',
        responses:   { 200: { description: 'The tool, with the new lease.' } },
      },
    },
    '/tools/{workspace}/{kind}/logs': {
      get: {
        operationId: 'toolLogs',
        summary:     'What the tool\'s pod has printed. `?tail=` to bound it.',
        responses:   { 200: { description: 'The log.' } },
      },
    },
    /*
     * The live slot (live dev, Phase 1; always on since 2026-11-16): the one `extension-live` tool, which builds
     * this extension from lte-live's checkout and serves its last good build. `bin/live` reads these.
     */
    '/live': {
      get: {
        operationId: 'liveSlot',
        summary:     'Who holds the live slot, what its tool is doing, and where its build is.',
        description: [
          '`state` is off (nothing holds it), starting, waiting (for the workspace\'s install, or the load gate),',
          'building, ok, failed (the build before it is still served), or stopping. `build` is the tool\'s own',
          'status: `build` the last attempt, `current` the newest good build, `serving` what its entry serves (a',
          'held build while a hold lasts), `startedAt` when the last attempt started, `ms` how long it took, the',
          'first `errors`, and the commit (`sha`, `dirty`). Pushed on the hub as the tool reports each build.',
          'It is always on: dev-api keeps it running on lte-live (made from main when it is not there), and POST and',
          'DELETE /tools/{workspace}/extension-live are refused. `plugin` is the live UIPlugin while the slot is held:',
          'absent (a person\'s tab creates it once a build is served), present, stale (dev-api moves it), unknown.',
          '`release` is the release runner\'s (Phase 5b), held or not: `state` idle, queued or waiting (a shipped sha',
          'in `pending`), building (the Job\'s `steps` and the end of its `log`), published, ready (the charts index',
          'lists it), failed (`why`), skipped or dropped; `index.newest` is the newest version the charts index lists.',
        ].join('\n'),
        responses: { 200: { description: 'The slot, or `state: off`.' } },
      },
    },
    '/live/shipped': {
      post: {
        operationId: 'liveShipped',
        summary:     'Ship pushed main: build and publish this commit as a release.',
        description: [
          'The `ship` message template\'s last step, `{"sha": "<the commit pushed to main>"}`, from the pod of the',
          'workspace that holds the live slot (any other caller is refused). dev-api\'s release runner reads the',
          'version the commit names and, when it is newer than the charts index\'s newest, builds it in Job',
          'dev-release-<version> in that workspace\'s namespace: the tests, build-pkg, the charts site, and a push of',
          '`charts` only if the commit is on main. It installs nothing. The answer is `release` (as on GET /live) and',
          '`note`, a sentence on what the runner will do.',
        ].join('\n'),
        responses: { 200: { description: '{ release, note }' }, 400: { description: 'Not a whole sha.' }, 403: { description: 'Not from the slot\'s workspace.' }, 409: { description: 'Nothing holds the slot.' } },
      },
    },
    '/live/hold/{minutes}': {
      post: {
        operationId: 'liveSlotHold',
        summary:     'Keep serving the build served now while you measure it: 1 to 30 minutes, 0 lets go.',
        description: 'From the slot\'s own workspace, or a page. The tool\'s lease is made to outlast the hold.',
        responses:   { 200: { description: 'The slot, with `build.hold`.' }, 409: { description: 'Nothing holds the slot.' } },
      },
    },
    '/skills': {
      get: {
        operationId: 'listSkills',
        summary:     'Every skill the agents run on, which are overridden here, and the repository: {skills, version, repo, source, failure}.',
        description: [
          'Read from the skills repository and cached; an override is a copy kept in this',
          'cluster that wins over the repository\'s. See skills.ts. `source` is chosen (skillsRepo) or default (the',
          'published chart\'s); `failure` is why the last read failed while a saved copy is used. ?check=1 reads it now.',
        ].join('\n'),
        responses: { 200: { description: 'The skills.' } },
      },
    },
    '/actions': {
      get: {
        operationId: 'readActions',
        summary:     'The action buttons as the person set them: per context the actions on its button, the shipped actions edited, and their own.',
        responses:   { 200: { description: '{ actions: { contexts, edited, custom } }' } },
      },
      put: {
        operationId: 'saveActions',
        summary:     'Keep the action buttons, whole.',
        description: 'Takes `{ actions }`, the whole document; what a page saves from Edit actions. Every page and every prompt dev-api sends reads it from then on.',
        responses:   { 200: { description: '{ ok }' }, 400: { description: 'Not a document.' }, 413: { description: 'Over 256 KB.' } },
      },
    },
    '/prompts': {
      get: {
        operationId: 'readPrompts',
        summary:     'The prompt templates the cards and the rail send, with any local edits.',
        responses:   { 200: { description: 'The prompts.' } },
      },
    },
    '/system/migrations': {
      get: {
        operationId: 'listMigrations',
        summary:     'Multi-user phase 1\'s migrations: each one\'s step, whether this release has it, its newest plan and its items\' states.',
        description: 'Administrators. A migration this release does not have yet is listed with its step and `ready: false`. The reports are kept in the ConfigMap `configMap`.',
        responses:   { 200: { description: '`{ migrations: [{ name, step, title, ready, running, planned }], configMap }`.' } },
      },
    },
    '/system/migrations/{name}': {
      get: {
        operationId: 'readMigration',
        summary:     'One migration with its newest plan whole: every item, and each item\'s result.',
        responses:   { 200: { description: 'The state, and `report`: `{ hash, at, report: { items, counts, notes }, results }`.' }, 404: { description: 'No such migration.' } },
      },
    },
    '/system/migrations/{name}/plan': {
      post: {
        operationId: 'planMigration',
        summary:     'Read what the migration would change, write nothing but the report, and answer it with its hash.',
        description: 'Each object by uid and each file by path, what it will become, and the counts. Planning again with nothing changed answers the same hash and writes nothing.',
        responses:   { 200: { description: '`{ name, hash, at, report }`.' }, 409: { description: 'This release does not have it, or it is running.' } },
      },
    },
    '/system/migrations/{name}/apply': {
      post: {
        operationId: 'applyMigration',
        summary:     'Apply the newest plan, named by its hash: `{"hash": "<hash>"}`.',
        description: 'Starts at once and answers what it started; GET /system/migrations/{name} shows each item as it lands. Items already applied are skipped, so applying again does nothing.',
        responses:   { 200: { description: '`{ name, hash, started, skipped }`.' }, 409: { description: 'No plan, a hash that is not the newest plan\'s, or it is running.' } },
      },
    },
    '/system/migrations/{name}/restore': {
      post: {
        operationId: 'restoreMigration',
        summary:     'Put items back: `{"ids": ["<item id>", ...]}`. Only an item this runner applied is put back.',
        responses:   { 200: { description: '`{ name, started, left }`.' }, 400: { description: 'No ids.' }, 409: { description: 'Nothing here applied any of them.' } },
      },
    },
    '/system/counts': {
      get: {
        operationId: 'readSystemCounts',
        summary:     'How many of each kind of thing there is, to compare before and after a migration (spec M8).',
        description: 'Workspaces, conversation folders and rows, notes, labels, line labels, automations and their runs, Assistant messages, review documents, each secret store\'s key names and a hash of each value, and each preference document\'s fields. `hash` is the whole snapshot\'s; `unread` lists the kinds that could not be read.',
        responses:   { 200: { description: '`{ counts, unread, hash }`.' } },
      },
    },
    '/system/network-source': {
      get: {
        operationId: 'networkSource',
        summary:     'dev-api\'s own: the apiserver proxies it here so dev-api learns the apiserver\'s address toward pods (NetworkPolicies, P1.10).',
        description: 'Answers `{ ok: true }` to anyone, and records the caller\'s address only for a request dev-api itself is waiting on.',
        responses:   { 200: { description: '`{ ok: true }`' } },
      },
    },
    '/system/proof-key/rotate': {
      post: {
        operationId: 'rotateProofKey',
        summary:     'A new key for the command proof; the current one becomes the previous, so what was just signed still holds.',
        description: 'For an incident (a ticket used twice). external-services-api reads the key again within 30 s of the kubelet updating its mount, which takes up to about a minute; until then a ticket signed with the new key is refused, and commands run without credentials and say so.',
        responses:   { 200: { description: '`{ rotated: true, at }`. Never a key.' } },
      },
    },
    '/system/secret-owner': {
      get: {
        operationId: 'readSecretOwner',
        summary:     'Which secret stores hold a GitHub token, by name, and which one DEV_SECRET_OWNER names.',
        responses:   { 200: { description: '`{ holders, owner }`. No value is ever in it.' } },
      },
    },
    '/system/calls': {
      get: {
        operationId: 'readSystemCalls',
        summary:     'What this process has been calling, a minute at a time.',
        description: [
          'Every outbound call counted by kind - `k8s:list pods`, `github:graphql`, `exec:agents',
          'sessions.sh new`, `hub:read /workspaces/status` - over the last `minutes` whole',
          'minutes (default 5, at most 30). `perMinute` is each kind\'s rate, `groups` the same summed by',
          'the part before the colon, `covered` how many minutes the figures are over. The measure the',
          'data-model refactor checks each step against. `inbound` is the same for the requests this',
          'process answered, by who sent them: `ui-aggregator-api:` for a request the aggregator vouched',
          'for with its token (step C3), `direct:` for every other, `refused:` for a caller claim it could',
          'not prove. `callers` is that gate: whose claims are believed, how many were, the last refusal.',
          '`informer` (step 10) is each watched kind\'s copy: whether it is `current` and its watch `open`, how',
          'many `items`, and since the start how many `lists` (`relists` of them), `gone` (410s), `watches`',
          'opened, `reconnects` (watches the apiserver ended), `drops`, `errors`, `events` and `bookmarks`.',
          '`renders` (step 11) is the Installations rendered since the start: `counts` by result (`wrote` a',
          'Bundle, `stamped` only, `held` for a value nobody gives, `failed`), the latest twenty with the',
          'Installation and why (`setup` or `changed`), and what is `waiting` for its change to settle.',
          '`lease` (step 12) is the `dev-system/dev-api-holder` Lease as this process sees it: whether it `holds`',
          'it, the `holder` (pod, address), the Lease `object` (its holderIdentity, renewTime, leaseTransitions),',
          'and since the start `took`, `lost` (`transitions` both), `acquired`, `renewed`, `takeovers`,',
          '`renewFailures`, `conflicts` (409s), `released`, `lastError` and `lastLoss`. `forwarded` is the writes',
          'this process passed to the holder, by route and the holder\'s status; `unreachable`, the ones answered',
          '503 because no holder could be reached, by route; `refused`, by route and why (`hop`: passed on already).',
          '`guard` (multi-user phase 1) is the route guard: its `mode` (`report` or `enforce`), every caller `seen` by',
          'class, `wouldRefuse` keyed `<class> <route> <from>` with `n`, `status`, `why`, `first` and `last`, the',
          '`last` twenty one by one, and how many were `enforced` and how many it `failed` to decide.',
          '`workspaceCompat` counts the calls a workspace\'s pod made on a person\'s route without a proof, which',
          'passed as its owner: its `mode` (`compat`, `report` or `enforce`), the `count`, and the `calls` by route and workspace.',
        ].join('\n'),
        parameters:  [{ name: 'minutes', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 30 } }],
        responses:   { 200: { description: 'The rates.' } },
      },
    },
    '/system/agents-api': {
      get: {
        operationId: 'readAgentsApi',
        summary:     'Whether dev-api can reach agents-api, the agent pod\'s state service, and what it last did to keep it running.',
        description: [
          'agents-api is reached at `url` (the `dev-agents/agents-api` Service) with a token the pod',
          'mints. The conversation listing reads it at least every minute; when a read finds it not',
          'answering or not knowing the token, the process holding the automations lease runs',
          '`state-api.sh start` in the agent pod, and `restart` when it is older than `wantVersion` or',
          'does not serve the path asked for, backing off from 30 s to 10 min between execs. `reachable`',
          'is whether anything answered, `ok` whether the answer was usable; `startedBy` is `dev-api`',
          'while the process answering is the one this dev-api started, else `unknown`; `lastStart` is',
          'the last exec (`verb`, `pod`, what it `said`), `lastError` why the last read was not usable,',
          '`retryAt` when the next exec may run. `stream` is the change stream the listing follows',
          '(`open`, `since`, `frames` on this connection, `frameAt`, why the last one `ended`), and',
          '`listing` what it holds of the list: its `rev` and `at`, how many `conversations` and',
          '`orphans` (state files whose conversation has ended, which the document does not carry), and',
          'when the whole list was last read (`readAt`). Read again first when the last answer is more',
          'than half a minute old.',
        ].join('\n'),
        responses: { 200: { description: '{ url, reachable, ok, version, wantVersion, startedBy, pid, holder, hasToken, answeredAt, lastStart, lastError, errorAt, retryAt, stream, listing }' } },
      },
    },
    '/system/releases': {
      get: {
        operationId: 'readReleases',
        summary:     'The release this process runs, and the copies of each release\'s source kept for a rollback.',
        description: [
          'Live dev Phase 5a. `release` is what GET / names: the `version` key of this process\'s source mount, read',
          'at start, `verified` when the mount still held the server the loader started (else `why`). `copies` is',
          'what is under `root` (`/dev-workspaces/.release`), newest release first: for each of dev-api,',
          'external-services-api and ui-aggregator-api that has one, when it was copied (`at`), each key\'s `bytes`',
          'and `sha256` as on the disk now, and `intact`, whether that is still what was copied. Every process',
          'copies its own release\'s keys off its mount once; the Lease holder copies the other two services\'',
          'sources from their ConfigMaps. The newest `keep` releases are kept, and the one running here. `last` is',
          'what the last look did for each service (`copied`, `present`, `absent`, `skipped` or `failed`, and why),',
          '`sweep` what the last sweep kept and removed, `pending` whether this process\'s own copy is still to make.',
        ].join('\n'),
        responses: { 200: { description: '{ release, verified, why, mount, root, keep, pending, checkedAt, last, sweep, copies }' } },
      },
    },
    '/system/external-services-api': {
      get: {
        operationId: 'readExternalServicesApi',
        summary:     'Whether dev-api can reach external-services-api, which holds the GitHub token and store, and what that service counts.',
        description: [
          'Since step B1 every GitHub call is external-services-api\'s (the `dev-system/external-services-api`',
          'Service); dev-api calls it with a token it mints for that service\'s audience. `reachable` is',
          'whether it answered last, `downSince` when it stopped, `lastError` why; `hasToken` and',
          '`tokenExpiresAt` are dev-api\'s token for it (never the token). `stream` is its change stream,',
          'which dev-api follows to push GitHub changes to pages; `store` what dev-api last heard on it',
          '(`gen`, `rev`, `items`) and when it last said who wants what (`wantedAt`). `calls` is the',
          'service\'s own GET /system/calls for `minutes` (default 5): where the `github:*` calls are counted.',
          '`credentials` (step B3) is its GET /system/credentials: how many requests from workspaces\' git and',
          'gh it answered and refused, and the last of each (workspace, owner, route, when); never a token.',
        ].join('\n'),
        parameters:  [{ name: 'minutes', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 30 } }],
        responses:   { 200: { description: 'What dev-api sees of the service, and its call counts.' } },
      },
    },
    '/system/stats': {
      get: {
        operationId: 'readSystemStats',
        summary:     'Memory and disk on the node this runs on.',
        description: [
          'The two numbers behind the resource bars, from the same sources the harness at',
          'the harness used: `/proc/meminfo` for memory (MemTotal less MemAvailable, so the',
          'page cache is not counted as used) and `df -B1` for the disk.',
          '',
          'The disk is the workspaces mount, which is the node hostPath every checkout lives on -',
          'the one that actually fills up. Memory is the node\'s, since a pod shares its /proc.',
          '',
          'A source that cannot be read reports zero rather than failing: `ok` is false when',
          'neither could be read at all.',
        ].join('\n'),
        responses: { 200: { description: 'Totals and used bytes.' } },
      },
    },
    '/system/health': {
      get: {
        operationId: 'readSystemHealth',
        summary:     'What is running and what needs attention: the status chip\'s source.',
        description: [
          '`services`: dev-api, external-services-api and ui-aggregator-api by their Deployments and pods,',
          'the aggregator\'s APIService (from its discovery: while it is unavailable no namespace finishes',
          'deleting) and the agent pod, each `{ id, label, state, reason }` with `state` ready, starting, down,',
          'missing or unknown (could not be read). `github`: how many secret stores hold GH_TOKEN (`holding`),',
          'whether DEV_SECRET_OWNER names one (`named`), and `conflict` when two hold it and nobody is named, which',
          'makes every such call 409; never a store\'s name. `cli`: whether the shared Claude login is',
          'signed in and Antigravity installed, from the last /system/usage read. `callers`: the route guard\'s',
          'refusals, and `warn` while report mode is set where enforcing is the default. `proofs`: command tickets',
          'redeemed and `reused`, with `warn` once one was used twice. `rolls`: the workspaces waiting to restart',
          'onto a new pod template, and why. `storeMounts`: the dev-system Deployments that read a person\'s secret',
          'store (S24), by name, with `warn` while any does. `network`: the NetworkPolicies kept, and `rolledBack`',
          'with `warn` for one put back because it cut its target off. `images`: the workspaces whose Installation',
          'names an image other than the workspace App\'s (`released`), as `outside`, with `warn` while any does (N5.1).',
          '`attention` counts what a person should act on. Never a value from a store. Read at most every 15 seconds',
          'for everyone.',
        ].join('\n'),
        responses: { 200: { description: '`{ at, release, services, github, cli, callers, proofs, storeMounts, network, images, rolls, attention }`' } },
      },
    },
    '/system/agent-tools': {
      get: {
        operationId: 'readAgentTools',
        summary:     'Whether the agent pod can run Claude Code yet, and how far its install has got.',
        description: [
          'agents-api\'s `/tools`, read in the agent pod: `ready` when a `claude` a pane can run is there (in the panes\'',
          'home or on the PATH), `installing` while the pod\'s one install holds its lock, `step` (apt, claude, npm, agy,',
          'kubectl, done or failed; \'\' when none has run), `bytes` of `total` for Claude Code\'s download so far (the',
          'compressed one when `compressed`; -1 bytes when there is none), `since` and `stepSince` in epoch ms, and',
          '`error`, the last failure. A first boot over a slow link takes minutes; a pane started meanwhile is a 503 that',
          'says it is still being installed. 503 when agents-api cannot be read.',
        ].join('\n'),
        responses: { 200: { description: '`{ at, ok, ready, installing, step, since, stepSince, bytes, total, compressed, claudeVersion, attempt, error }`' } },
      },
    },
    '/assistant/messages': {
      post: {
        operationId: 'assistantPostPicks',
        summary:     'An ask\'s picks, posted by its agent: kept as one Idea for that ask and pushed to the Assistant.',
        description: [
          'From the agent pod, as the ask\'s staged instructions say (assistant-prompts.mjs ANSWER_FORMAT). `?conversation=` is',
          'the asking conversation (its pane\'s $MC_SESSION). Body `{ kind: "suggestion", ask, plan, picks: [{ ref: "owner/repo#n",',
          'title, why, effort, next }], followups: [...] }`: at most 5 picks and 3 follow-ups, words only - a pick\'s button is the',
          'Workbench card\'s own. 400 says what is wrong.',
        ].join('\n'),
        responses:   { 200: { description: '`{ ok, key, picks }`.' }, 400: { description: 'What is wrong with the body.' } },
      },
    },
    '/assistant': {
      get: {
        operationId: 'assistantFeed',
        summary:     'What the Assistant says to the person: its messages, and the agents asking them now.',
        description: [
          'Each message is about one thing (`key`), with why: a review asked of the person by name (the events poll),',
          'an automation\'s run as it moves, an agent stopped on a question (read live from the conversations document).',
          'Written by dev-api\'s own code, so none of it costs an agent run. Levels: asking, needs, fyi, idea; the most',
          'pressing first, then the newest. `resolvedAt` marks one done elsewhere. Watchable: pushed when it moves.',
        ].join('\n'),
        responses:   { 200: { description: '`{ messages: [{ id, key, fp, kind, level, title, text, why, url, subject, source, conversation, workspace, state, result, at, updatedAt, resolvedAt? }], at }`.' } },
      },
    },
    '/system/usage': {
      get: {
        operationId: 'readPlanUsage',
        summary:     'How much of the Claude plan\'s weekly allowance is used.',
        description: [
          'What the CLI\'s own `/usage` reports, read in the agent pod with the shared Claude login',
          '(the token stays there) at most every five minutes: `claude.week` is the weekly limit',
          'across models as `{ percent, resetsAt }`, with the five-hour session and the per-model',
          'weekly limits beside it where the plan has them. A read that fails keeps the last numbers,',
          'with `error` and `staleSince` saying so.',
        ].join('\n'),
        responses: { 200: { description: 'The plan\'s windows, and when they were read.' } },
      },
    },
    '/conversations': {
      get: {
        operationId: 'readConversations',
        summary:     'Every conversation in the agent pod, and what it is doing.',
        description: [
          'Written by this process from agents-api\'s list (its change stream, the hook\'s doorbell and',
          'a read every minute), not by a browser. So this is also the answer to "what finished while',
          'nothing was open". A conversation that has ended is `gone`, kept six hours.',
          '',
          '`stops` and `asks` are how many times each conversation has ended a turn and asked for',
          'something, ever. Store them, compare them, and you know how many you missed. They say how',
          'many and never what; for that, read /conversations/{id}/events.',
          '',
          '`cost` is what each conversation\'s session has cost so far in US dollars, as its status',
          'line last said or its transcript last recorded; null when neither has.',
          '',
          '`stale: true` means the loop has stopped and the states are history. `ok: false` means the',
          'last listing failed - agents-api did not answer, or had no list - so every state is as the',
          'listing before it left them: old rather than wrong, and `watchedAt` says how old.',
        ].join('\n'),
        parameters: [
          { name: 'workspace', in: 'query', schema: { type: 'string' }, description: 'Only that workspace\'s conversations.' },
          { name: 'state', in: 'query', schema: { type: 'string' }, description: 'Comma separated: working, input, idle, finished, none, gone.' },
        ],
        responses: { 200: { description: 'The conversations, newest change first, and the watcher\'s own freshness.' } },
      },
      post: {
        operationId: 'createConversation',
        summary:     'Make a conversation: a workspace\'s, or the drawer\'s.',
        description: [
          'agents-api allocates the id (`p-<workspace>-<n>`, or `agent-<n>` with no `workspace`) and writes',
          'the title. Every field is optional: `workspace`, `title`, `from` (where it was started: a label,',
          'or `{ path, line, label }`, which the id carries), `context` (given to the agent with the first',
          'thing said, and not drawn by the chat), `prompt` (queued for its pane to open with), `cli`',
          '(`claude` or `agy`, for its pane), `model`, `effort` and `mode` (what that CLI starts with, every',
          'time its pane starts; each not named is GET /agent-defaults\' for the CLI, and \'\' the CLI\'s own),',
          '`by` (`panel` or `api`: whether the drawer lists it), `start`',
          '(start its pane detached now) and `prepare` (with `start`: start a stopped workspace and prepare',
          'it if its pod is up, never waiting for the pod; `prepared` says whether it was).',
          '',
          'One refused its context or its message is ended again, so asking again makes one conversation.',
          'One whose pane did not start is kept, and the 502 says so. Unlike POST /workspaces this routes',
          'nothing by title: it always makes a new conversation.',
        ].join('\n'),
        responses:   {
          200: { description: '`{ id, title, workspace, cli, model, effort, mode, started, prepared?, queued? }`; `queued` is all that is waiting for its pane.' },
          400: { description: 'A field that is not what it should be.' },
          409: { description: 'The workspace is being deleted.' },
          502: { description: 'It was made, but its pane did not start.' },
          503: { description: 'agents-api could not be reached; see /system/agents-api.' },
        },
      },
    },
    '/agents/conversations': {
      get: {
        operationId: 'readAgentConversations',
        summary:     'Every conversation as agents-api computes it: who it is and what it is doing.',
        description: [
          'agents-api\'s `/conversations`, passed through with its `version`. One entry per',
          'conversation directory in the agent pod: `id`, `kind`, `workspace`, `title` (a rename,',
          'else claude\'s own title, else the id\'s label), `cli`, `born` (when the directory was',
          'made: a reused id has a new one), `state` (working, input, idle, finished, none, or \'\'',
          'when nothing believable has been seen yet), `cost` (US dollars its session has cost, or',
          'null) and `rev`, which moves when the state, title, cost or `born` does - plus the facts',
          'the state came from (`alive`, `resting`, `wroteAgo`, `event`,',
          '`notification`, `at`, ...). `orphans` are hook state files whose conversation has ended.',
          '`ok: false` means the list is the last one there was, not the truth; `rev` is the list\'s.',
          'A 503 says why agents-api could not be read; see /system/agents-api.',
        ].join('\n'),
        parameters: [{ name: 'workspace', in: 'query', schema: { type: 'string' }, description: 'Only that workspace\'s conversations.' }],
        responses:  { 200: { description: '{ version, ok, at, age, rev, podStartedAt, service, conversations, orphans }' }, 503: { description: 'agents-api could not be read.' } },
      },
    },
    '/agents-api/{route}': {
      parameters: [{
        name: 'route', in: 'path', required: true, schema: { type: 'string', enum: [...AGENTS_API_PASS_READS, ...AGENTS_API_PASS_STREAMS].map((r) => r.slice(1)) }, description: 'The agents-api route: a read the page makes, or `stream`.',
      }],
      get: {
        operationId: 'readAgentsApiPassThrough',
        summary:     'One of the agent pod\'s reads, passed through to agents-api as it answered it.',
        description: [
          'What the page reads of the agent pod: the conversations\' titles (`sessions`,',
          '`project-sessions?project=`), who started each (`origins`), a workspace\'s last report',
          '(`report?workdir=`), an open chat (`chat`, `earlier`) and what its menus offer (`options`,',
          '`thinking`, `commands`), and `stream?watch=`, the same reads pushed as they change',
          '(server-sent events, passed on as they arrive). The query string goes through unchanged.',
          '',
          'agents-api\'s status and body come back as they were, with its version in `X-State-Api`;',
          'read the version before the status. A 404 with a version is agents-api not serving that',
          'route; a 404 without one is a route this does not pass through, and a 502 without one',
          'is agents-api not answering (see /system/agents-api). Read only, and the same audience as',
          'every other route here: it does not know who is asking (step C will).',
        ].join('\n'),
        responses: {
          200: { description: 'agents-api\'s answer: `{ version, ok, text, age, stale, error }`, or an event stream.' },
          404: { description: 'Not passed through (no version), or not served by agents-api (with one).' },
          502: { description: 'agents-api did not answer.' },
        },
      },
    },
    '/conversations/{id}/events': {
      parameters: [{
        name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: '`agent-<n>` or `p-<workspace>-<n>`, either of which may carry where it was started: `p-<workspace>_<where>-<n>`.',
      }],
      get: {
        operationId: 'readConversationEvents',
        summary:     'One conversation\'s hook firings, newest first.',
        description: 'Read off the hook\'s own log in the agent pod\'s volume, which it already keeps and already trims. `mount: false` means this API cannot see that volume.',
        responses:   { 200: { description: 'The firings.' } },
      },
    },
    '/conversations/refresh': {
      post: {
        operationId: 'refreshConversations',
        summary:     'Run one listing now rather than waiting for the stream or the next read.',
        description: 'For a caller that has just started or ended a conversation and wants the snapshot after it: agents-api is asked for a list read after this request (its `/conversations/now`). One listing in flight at a time, however many callers press it.',
        responses:   { 200: { description: 'The snapshot, after the listing.' } },
      },
    },
    '/conversations/ring': {
      post: {
        operationId: 'ringConversations',
        summary:     'The claude hook\'s doorbell: start a listing and answer at once.',
        description: 'Rung by the hook when a turn starts and when one settles, not waited for: the hook runs inside the turn, and claude waits for it on UserPromptSubmit before the turn begins. With `?id=<conversation>` agents-api reads that one conversation after the ring (its `/conversations/one`) and dev-api folds it in; without, the same whole listing as /conversations/refresh.',
        parameters:  [{
          name: 'id', in: 'query', required: false, schema: { type: 'string' }, description: 'The conversation the hook fired for (its `MC_SESSION`).',
        }],
        responses:   { 200: { description: '`{ rung: true }`, before the listing has run.' } },
      },
    },
    '/conversations/{id}/queue': {
      parameters: [{
        name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: '`agent-<n>` or `p-<workspace>-<n>`, either of which may carry where it was started: `p-<workspace>_<where>-<n>`.',
      }],
      post: {
        operationId: 'queueConversationMessage',
        summary:     'Queue `{ text }` for its pane to open with, after whatever is already waiting.',
        description: 'Appended under the queue\'s lock with a line between messages, so a second message sent before the pane starts is said after the first rather than instead of it. The pane reads them all as its first prompt when it starts; a pane already running does not read the queue (type into it instead).',
        responses:   { 200: { description: '`{ id, queued }`: all that is waiting now.' }, 400: { description: 'No text.' }, 409: { description: 'There is no such conversation.' } },
      },
      delete: {
        operationId: 'unqueueConversationMessage',
        summary:     'Take `{ text }` back out of its queue, and only that: it was typed in instead. With no text, everything waiting goes.',
        responses:   { 200: { description: '`{ id, unqueued: true }`' } },
      },
    },
    '/conversations/{id}/context': {
      parameters: [{
        name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: '`agent-<n>` or `p-<workspace>-<n>`, either of which may carry where it was started: `p-<workspace>_<where>-<n>`.',
      }],
      post: {
        operationId: 'stageConversationContext',
        summary:     'Give it `{ text }` as context with the next thing said; the agent reads it and the chat does not draw it.',
        responses:   { 200: { description: '`{ id, staged: true }`' }, 400: { description: 'No text.' }, 409: { description: 'There is no such conversation.' } },
      },
    },
    '/conversations/{id}/start': {
      parameters: [{
        name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: '`agent-<n>` or `p-<workspace>-<n>`, either of which may carry where it was started: `p-<workspace>_<where>-<n>`.',
      }],
      post: {
        operationId: 'startConversationPane',
        summary:     'Start its pane detached, so its agent runs (and reads what is queued) with nobody attached.',
        description: '`{ cli }` (`claude` or `agy`) for a conversation that has never run; otherwise its pane\'s own record says. A workspace\'s pane runs in the workspace\'s checkout with its commands tunnelled into the workspace\'s pod.',
        responses:   { 200: { description: '`{ id, started: true }`' }, 400: { description: 'Not a CLI.' }, 502: { description: 'The pane did not start.' }, 503: { description: 'The agent pod is still installing the pane\'s tools (GET /system/agent-tools says how far): start it again when that is done.' } },
      },
    },
    '/conversations/{id}/rest': {
      parameters: [{
        name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: '`agent-<n>` or `p-<workspace>-<n>`, either of which may carry where it was started: `p-<workspace>_<where>-<n>`.',
      }],
      post: {
        operationId: 'restConversation',
        summary:     'Stop its agent and keep the conversation, as an idle one is rested: the listing says `resting`, and the next start or message resumes it.',
        responses:   { 200: { description: '`{ id, resting: true }`' }, 409: { description: 'There is no such conversation.' } },
      },
    },
    '/conversations/{id}/fork': {
      parameters: [{
        name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: '`agent-<n>` or `p-<workspace>-<n>`, either of which may carry where it was started: `p-<workspace>_<where>-<n>`.',
      }],
      post: {
        operationId: 'forkConversation',
        summary:     'Fork it: a new conversation beside it that opens with its history, its pane started.',
        description: 'Made in the same workspace (or the drawer), its transcript copied under a new id in the agent pod, then its pane started on the CLI the original is held with. `{ title, cli, by }` are optional. A conversation that has said nothing yet has no history to fork (409), and the conversation made for a fork that failed is ended again.',
        responses:   {
          200: { description: '`{ id, title, source, workspace, cli }`: the fork.' },
          409: { description: 'Nothing to fork: it has not said anything yet, or its transcript is gone.' },
          502: { description: 'The fork has the history, but its pane did not start.' },
        },
      },
    },
    '/conversations/{id}/screen': {
      parameters: [{
        name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: '`agent-<n>` or `p-<workspace>-<n>`, either of which may carry where it was started: `p-<workspace>_<where>-<n>`.',
      }],
      get: {
        operationId: 'readConversationScreen',
        summary:     'What its pane shows now, as printable text: the last `?lines=` lines (4 to 400, 60 by default).',
        description: 'Read off tmux in the agent pod by agents-api. `running: false` is a conversation with no pane, which shows nothing.',
        responses:   { 200: { description: '`{ id, running, text }`' }, 502: { description: 'The pane could not be read.' } },
      },
    },
    '/conversations/{id}/type': {
      parameters: [{
        name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: '`agent-<n>` or `p-<workspace>-<n>`, either of which may carry where it was started: `p-<workspace>_<where>-<n>`.',
      }],
      post: {
        operationId: 'typeIntoConversation',
        summary:     'Type `{ text }` into its running pane and enter it, as a person at the terminal would.',
        description: [
          'Pasted and entered by agents-api, which checks that it was taken. `said` is `SENT` when it was;',
          'otherwise why not, and nothing was entered: `NOAGENT` (the pane is at a shell, not the agent),',
          '`NOPANE` (not running: start it, or queue the message), `NOBUFFER`, `STUCK` (sitting in its',
          'prompt box unsent) or `NOTTYPED` (never taken). Nothing is read first: a conversation waiting on',
          'an answer takes this as its answer.',
        ].join('\n'),
        responses:   { 200: { description: '`{ id, said }`' }, 400: { description: 'No text.' }, 503: { description: 'agents-api could not be reached.' } },
      },
    },
    '/conversations/{id}/keys': {
      parameters: [{
        name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: '`agent-<n>` or `p-<workspace>-<n>`, either of which may carry where it was started: `p-<workspace>_<where>-<n>`.',
      }],
      post: {
        operationId: 'pressConversationKeys',
        summary:     'Press `{ keys }` in its pane: names tmux knows (`Escape`, `Enter`, `Left`) or literal strings, up to 16; `literal: true` types each as text.',
        responses:   { 200: { description: '`{ id, sent }`' }, 400: { description: 'Not a list of keys.' }, 409: { description: 'It has no pane running.' } },
      },
    },
    '/conversations/{id}/image': {
      parameters: [{
        name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: '`agent-<n>` or `p-<workspace>-<n>`, either of which may carry where it was started: `p-<workspace>_<where>-<n>`.',
      }],
      post: {
        operationId: 'attachConversationImage',
        summary:     'Write an image where its pane can attach it: the body is the image\'s bytes, `?name=` its file name.',
        description: 'Up to 1,000,000 bytes, as `application/octet-stream`: the page reaches this through Rancher\'s proxy, which refuses a body over 1 MiB. Written as `.images/<id>/<name>` in the agent pod, which ending the conversation removes; `path` is that file as the pane names it, to put in the message. `name` is a file name with an extension and no directory.',
        parameters:  [{
          name: 'name', in: 'query', required: true, schema: { type: 'string' }, description: 'e.g. `2026-11-14T12-00-00-000Z.png`.',
        }],
        responses:   {
          200: { description: '`{ id, path, bytes }`' }, 400: { description: 'No bytes, or not a file name.' }, 409: { description: 'There is no such conversation.' }, 413: { description: 'Over 1,000,000 bytes.' },
        },
      },
    },
    '/conversations/{id}/read': {
      parameters: [{
        name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: '`agent-<n>` or `p-<workspace>-<n>`, either of which may carry where it was started: `p-<workspace>_<where>-<n>`.',
      }],
      get: {
        operationId: 'readConversationPlace',
        summary:     'One of the chat\'s reads in its pane\'s place, as the pane\'s user: `?what=` screen, mcp, files, command, ready or models (`agy models`).',
        description: [
          '`screen`: its pane as it is, the last 60 lines, box drawing and all. `mcp`: `claude mcp list` in its',
          'directory (seconds: it checks each server). `files`: its checkout\'s files, 4000 at most. `command`:',
          'the first 40 lines of a command\'s or skill\'s file, `&path=` as the commands read names it. `ready`:',
          'whether a pane just started can take a message, waiting up to `&wait=` seconds (30 at most), with `ready`.',
        ].join('\n'),
        parameters: [
          { name: 'what', in: 'query', required: true, schema: { type: 'string', enum: ['screen', 'mcp', 'files', 'command', 'ready', 'models'] } },
          { name: 'path', in: 'query', required: false, schema: { type: 'string' } },
          { name: 'wait', in: 'query', required: false, schema: { type: 'integer' } },
        ],
        responses: { 200: { description: '`{ id, what, text, ready? }`' }, 400: { description: 'Not one of the reads.' }, 502: { description: 'It could not be read.' } },
      },
    },
    '/conversations/{id}/thinking': {
      parameters: [{
        name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: '`agent-<n>` or `p-<workspace>-<n>`, either of which may carry where it was started: `p-<workspace>_<where>-<n>`.',
      }],
      post: {
        operationId: 'setConversationThinking',
        summary:     'Whether claude thinks before answering, `{ on }`: the panes\' settings.json, which every conversation reads at its next turn.',
        responses:   { 200: { description: '`{ id, on }`' }, 400: { description: '`on` is not true or false.' } },
      },
    },
    '/conversations/{id}/terminal': {
      parameters: [{
        name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: '`agent-<n>` or `p-<workspace>-<n>`, either of which may carry where it was started: `p-<workspace>_<where>-<n>`.',
      }],
      get: {
        operationId: 'openConversationTerminal',
        summary:     'Its terminal, on a websocket: the pane attached under a PTY in the agent pod, framed as the exec subresource frames a TTY.',
        description: [
          'Ask for subprotocol `base64.channel.k8s.io` (or `v4.channel.k8s.io`). Channel 0 is what is typed, 1 what is',
          'printed, 4 a resize as `{"Width":120,"Height":40}`, and 3 a Kubernetes Status when it ends: `Success`, or a',
          '`Failure` with the exit code in `details.causes`. Closing the socket ends the attached tmux client; the pane',
          'goes on. A refusal opens the socket, sends a `Failure` on channel 3 and closes with 4000 + the HTTP status',
          'agents-api refused with (4429 too many terminals, 4400 a bad ask, 4501 no PTY in the pod) or 4503 when it did',
          'not answer; a Status with `details.retryAfterSeconds` is one to ask again after (agents-api down, or not',
          'serving this yet). 1012 is agents-api restarting. A plain GET is a 426. Through the apiserver\'s service proxy',
          'an upgrade\'s query is dropped, so the query below goes in the path instead, base64url and unpadded, as',
          '`/conversations/{id}/terminal/<ask>`; the query is read when there is no such segment.',
        ].join('\n'),
        parameters: [
          {
            name: 'mode', in: 'query', required: false, schema: { type: 'string', enum: ['claude', 'agy', 'shell'] }, description: 'How the pane is attached: the agent (the default) or a plain shell.',
          },
          { name: 'cols', in: 'query', required: false, schema: { type: 'integer' }, description: 'The size to start at, 80x24 when not given; a resize changes it.' },
          { name: 'rows', in: 'query', required: false, schema: { type: 'integer' } },
        ],
        responses: { 101: { description: 'The socket.' }, 426: { description: 'Not asked as a websocket.' } },
      },
    },
    '/conversations/{id}/chat': {
      parameters: [{
        name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: '`agent-<n>` or `p-<workspace>-<n>`, either of which may carry where it was started: `p-<workspace>_<where>-<n>`.',
      }],
      get: {
        operationId: 'followConversationChat',
        summary:     'Its chat, pushed on a websocket: the read `GET /agents-api/chat` answers, sent by agents-api whenever the transcript, the hook\'s state file or the pane changes.',
        description: [
          'JSON text frames. From the server: `{ kind: "read", n, text, off, soff, sub, asked }` (one read, `text`',
          'framed with the nonce `n` as `/agents-api/chat`\'s is, asked from `off` and, for the subagent `sub`, `soff`),',
          '`{ kind: "same", asked }`, `{ kind: "error", error, asked }`, `{ kind: "beat" }` (at least every 25 s), and',
          '`{ kind: "refused", status, error, retryAfterSeconds }` before a refusal\'s close. From the client: `{ ask, sub }`',
          'reads now, following `sub` (\'\' for the main conversation), and `{ ask, resync: { off, soff, sub } }` reads from',
          'those offsets; each is answered by a frame whose `asked` is at least its `ask`. Each read is from where the last',
          'one sent ended, and a client adds only a read whose `off` is where it is. A refusal opens the socket, sends',
          '`refused` and closes with 4000 + the HTTP status (4429 too many chats in the agent pod, 4400 a bad ask) or',
          '4503 when agents-api did not answer; 1012 is agents-api restarting. A plain GET is a 426. Through the',
          'apiserver\'s service proxy an upgrade\'s query is dropped, so the query below goes in the path instead,',
          'base64url and unpadded, as `/conversations/{id}/chat/<ask>`; the query is read when there is no such segment.',
        ].join('\n'),
        parameters: [
          { name: 'off', in: 'query', required: false, schema: { type: 'integer' }, description: 'Bytes of the transcript already held; 0 for the last megabyte.' },
          { name: 'soff', in: 'query', required: false, schema: { type: 'integer' }, description: 'The same, for the subagent followed.' },
          { name: 'sub', in: 'query', required: false, schema: { type: 'string' }, description: 'The subagent to follow, or none for the main conversation.' },
          { name: 'proj', in: 'query', required: true, schema: { type: 'string' }, description: 'claude\'s directory name for the working directory.' },
          { name: 'home', in: 'query', required: true, schema: { type: 'string' }, description: 'The pane\'s HOME.' },
          { name: 'cli', in: 'query', required: false, schema: { type: 'string', enum: ['claude', 'agy'] } },
        ],
        responses: { 101: { description: 'The socket.' }, 426: { description: 'Not asked as a websocket.' } },
      },
    },
    '/prefs/{owner}': {
      patch: {
        operationId: 'patchPrefs',
        summary:     'A person\'s preferences changed by key: {ops: [{op: set|delete|add|remove, path, value?}]}, applied to what is stored.',
        description: [
          'Since step 13 the page\'s one write of them. A path is a field (defaultRancher, cli, seenSince, trackedIssues) or a map\'s',
          '<field>.<key> (seen, focus.snoozed, focus.done); add and remove are a list\'s. Applied under the version read, again on a 409;',
          'the other fields and keys stay as stored. Published on the hub as /prefs/{owner}. The last writer ui-aggregator-api named is kept',
          'in the ConfigMap\'s dev.rancher.io/written-by annotation.',
        ].join('\n'),
        responses:   { 200: { description: '{prefs, tries}: the whole document as written, and the reads it took.' }, 400: { description: 'An operation this does not apply.' }, 409: { description: 'Moved under three writes in a row.' } },
      },
      get: {
        operationId: 'readPrefs',
        summary:     'A person\'s preferences as stored: {prefs}. Watchable on the hub, pushed by every PATCH.',
        responses:   { 200: { description: '{prefs}: {} when there are none.' } },
      },
    },
    /*
     * The GitHub store: one copy of every issue and pull request a workspace is about, or a page
     * has asked for lately, kept current by the repositories' event feeds and a clock read every
     * twenty seconds. Read these rather than GitHub: they are what every page is shown. Held by
     * external-services-api since step B1 and passed through here as it answers.
     */
    '/github/items': {
      get: {
        operationId: 'githubItems',
        summary:     'Every held issue and pull request, a line each.',
        description: [
          'A line per item: its state, title, checks, approvals and who is asked, and `workspaces`',
          '(the workspaces it is the work of), `watch` (the person\'s part in it) and `viewed`',
          '(a page asked for it lately). `rev` moves whenever any item does; each line\'s `rev` when',
          'that item does. Watchable: pushed the moment anything in it moves.',
        ].join('\n'),
        responses: { 200: { description: '{ rev, items: [{ key, repo, number, kind, rev, title, url, state, draft, ci, approved, reviewers, workspaces, watch, viewed, changedAt, checkedAt, error }] }' } },
      },
    },
    '/github/items/{owner}/{name}/{num}': {
      parameters: [
        { name: 'owner', in: 'path', required: true, schema: { type: 'string' } },
        { name: 'name', in: 'path', required: true, schema: { type: 'string' } },
        { name: 'num', in: 'path', required: true, schema: { type: 'integer' }, description: 'The issue or pull request number.' },
      ],
      get: {
        operationId: 'githubItem',
        summary:     'One issue or pull request, whole, from the store - read from GitHub first if it is not held.',
        description: [
          'A pull request\'s `detail` is { meta, commits, files, reviewComments, discussion, reviews } -',
          'the GitHub half of GET /my-work/pr/{num}. An issue\'s is { meta, comments, commentCount }.',
          'Asking keeps the item held, and current, for half an hour. Watchable: pushed as it moves.',
        ].join('\n'),
        responses: { 200: { description: '{ key, repo, number, kind, rev, checkedAt, changedAt, error, detail }' } },
      },
    },
    '/github/write': {
      post: {
        operationId: 'writeGithub',
        summary:     'A change to GitHub made here, and put on the store before any read: a review, a reply, a comment edited or removed, a merge, reviewers, a re-run.',
        description: [
          '`{method, path, body?, item?}` for one of the REST writes a page makes (GITHUB_WRITES in',
          'ext-api/github-store.mjs) - `item` {repo, number} names the pull request or issue when the path',
          'does not - or `{action: "mark-ready", item}`, or `{action: "set-issue-status", item, wanted?}`',
          '(since step B4b: an issue\'s board Status moved forward to the first of `wanted` its board offers,',
          'by default Working or In Progress; the answer is the status it ends up with, null for an issue on no',
          'such board, and 503 while external-services-api is older than version 4). GitHub\'s answer goes onto the item at once and',
          'is pushed to every page watching it; the write is held over reads that trail it, and the item',
          'is read again over the next half minute. Answers `{answer, item}`: GitHub\'s own answer and the',
          'item\'s revision. A refusal is GitHub\'s status and words.',
        ].join('\n'),
        responses: { 200: { description: '{answer, item: {key, rev, changed}}.' }, 403: { description: 'Not a write made here.' } },
      },
    },
    '/github/refresh': {
      post: {
        operationId: 'githubRefresh',
        summary:     'Read these items from GitHub now, and answer once they are read.',
        description: [
          'For whoever has just changed one on GitHub - posted a review, merged, asked a reviewer -',
          'so every page watching it hears the change now rather than on the next clock read. Body:',
          '`{"items": [{"repo": "owner/name", "number": 1}]}`, twenty at most.',
        ].join('\n'),
        responses: { 200: { description: '{ items: [{ key, rev, changed, error }] }' } },
      },
    },
    '/github/status': {
      get: {
        operationId: 'githubStoreStatus',
        summary:     'What the store\'s loops are doing: the clock, each event feed, reads waiting and failing, the rate limits.',
        responses:   { 200: { description: '{ running, rev, items, reading, waiting, failing, reads, changes, clock, feeds, revalidated, rate, recent }' } },
      },
    },
    /*
     * The three CI routes, described because the third one is new and the other two are what it
     * is reached through: an agent - or a card - that has a pull request number and nothing else
     * has to get from "it is red" to a check id to a job's log, and that is three calls in order.
     */
    '/my-work/pr/{num}/ci': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' }, description: 'The pull request number.',
      }, {
        name: 'repo', in: 'query', schema: { type: 'string' }, description: 'owner/name. Defaults to rancher/dashboard.',
      }],
      get: {
        operationId: 'ciFailures',
        summary:     'Every failing check on the head commit, with what each one said about itself.',
        description: [
          'Failures only: a passing check has nothing to report and forty of them said at length is',
          'noise. `id` is what the two routes below take. `jobId` is the Actions job behind the',
          'check where there is one, and a check with one has a log to read; a `status` context -',
          'posted by a bot rather than run as a job - has neither a job nor a log.',
        ].join('\n'),
        responses: { 200: { description: '{ pr, sha, checks: [{ id, kind, name, conclusion, url, title, summary, annotations, jobId }] }' } },
      },
    },
    '/my-work/pr/{num}/ci/{checkId}': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' }, description: 'The pull request number.',
      }, {
        name: 'checkId', in: 'path', required: true, schema: { type: 'integer' }, description: "A check run's id, as /ci lists it.",
      }, {
        name: 'repo', in: 'query', schema: { type: 'string' }, description: 'owner/name. Defaults to rancher/dashboard.',
      }],
      get: {
        operationId: 'ciFailureDetail',
        summary:     'What one failing check actually printed: its annotations, and the failure out of its log.',
        description: [
          'The log is not returned whole - a CI log is megabytes of installs and passes - but as the',
          'window around the first thing that looks like a failure. In `log`:',
          '',
          '  text      the window, timestamps and ANSI colour already stripped',
          '  at        where the window starts in the retained log, 1-based',
          '  hits      lines of `text`, 1-based, that look like the failure itself',
          '  lines     how long the whole retained log is, so `text` can be placed in it',
          '  matched   false where nothing looked like a failure and `text` is the last lines instead',
          '',
          '`annotations` is GitHub\'s own idea of where it broke - a path, a line and a message -',
          'with the "Process completed with exit code 1" rows dropped, and the failures sorted first.',
          'Null `log` means the check is not an Actions job, in which case `summary` is all there is.',
        ].join('\n'),
        responses: { 200: { description: '{ pr, check, annotations, log }' } },
      },
    },
    '/my-work/pr/{num}/ci/{checkId}/log': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' }, description: 'The pull request number.',
      }, {
        name: 'checkId', in: 'path', required: true, schema: { type: 'integer' }, description: "A check run's id, as /ci lists it.",
      }, {
        name: 'repo', in: 'query', schema: { type: 'string' }, description: 'owner/name. Defaults to rancher/dashboard.',
      }],
      get: {
        operationId: 'ciFailureLog',
        summary:     "The whole of the job's log, cleaned and numbered the same way the excerpt is.",
        description: [
          'For reading past the excerpt. Up to a quarter of a megabyte - the *end* of the log, which',
          'is where a failure is - so ask for it when somebody is going to read it, not for every',
          'failing check on a page. The line numbers agree with the `at` and `hits` of the excerpt',
          'above, which is what lets a reader open this on the line they were already looking at.',
          '`truncated` says the job printed more than is kept, so line 1 is wherever the kept tail',
          'begins rather than the start of the job. `jobId` is null, and the text empty, for a check',
          'that is not an Actions job.',
        ].join('\n'),
        responses: { 200: { description: '{ pr, check, name, url, jobId, text, lines, hits, truncated }' } },
      },
    },
    /*
     * The rest of what is served, described because the spec is the contract and a route that
     * is not in it is a route an agent has to be told about by hand - which is the same as not
     * having it. The ones here are the least glamorous and the most called: the my-work routes
     * the harness's own review and fix skills run on, the skills and prompts an agent edits,
     * and the handful of reads a page opens with.
     */
    '/': {
      get: {
        operationId: 'health',
        summary:     'Whether this API is up, and the release it runs: `{ api: "ok", release }`.',
        description: '`release` is read off this process\'s own source mount at start, and is \'\' when the mount has moved on since then, so it never names a release the process does not run. The readiness probe reads the status only.',
        responses:   { 200: { description: 'Up.' } },
      },
    },
    '/whoami': {
      get: {
        operationId: 'whoami',
        summary:     'Who this service can tell is calling, and from what.',
        description: [
          'A diagnostic for the per-person credential store. `headers` names the identity-bearing',
          'headers that actually arrived and never their values; `authorization` says only whether',
          'one was there. `resolved` is the username the apiserver returns for that bearer token,',
          'through SelfSubjectReview, or null when there was nothing to resolve - which is what a',
          'request through the plain Service proxy looks like, because the proxy authenticates the',
          'caller to the apiserver and then opens its own connection to this service.',
          '`caller` is who this service believes is calling, taken from cluster state rather than from',
          'the request: the connection\'s source address resolves to a pod, the pod to a namespace, the',
          'namespace to a workspace, and the workspace\'s Installation carries the person who made it.',
          'It is empty for the browser, whose calls arrive from the apiserver\'s own proxy.',
          '`stores` lists the per-person secret stores that exist, and `owner` whether one has been',
          'named for this Deployment.',
        ].join('\n'),
        responses: { 200: { description: '{ headers, authorization, resolved, owner, stores }' } },
      },
    },
    '/openapi.json': {
      get: {
        operationId: 'spec',
        summary:     'This document.',
        responses:   { 200: { description: 'The OpenAPI document.' } },
      },
    },
    '/templates': {
      get: {
        operationId: 'listTemplates',
        summary:     'The Apps a workspace can be made from.',
        responses:   { 200: { description: '{ templates }' } },
      },
    },
    '/conversations/{id}': {
      parameters: [{
        name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: "A conversation's id: `agent-<n>`, or `p-<workspace>-<n>`; either may carry where it was started, as `_<where>` before the ordinal.",
      }],
      get: {
        operationId: 'conversation',
        summary:     'One conversation: what it is doing, what it last said, and what it is waiting on.',
        responses:   { 200: { description: 'The conversation.' }, 404: { description: 'No conversation of that id.' } },
      },
      patch: {
        operationId: 'renameConversation',
        summary:     'Rename it: `{ title }`, kept beside it in the agent pod; \'\' takes the name off.',
        responses:   { 200: { description: '`{ id, title }`' }, 400: { description: 'Not a title.' }, 409: { description: 'There is no such conversation.' } },
      },
      delete: {
        operationId: 'endConversation',
        summary:     'End it: its pane, its directory and anything waiting for it. Its transcript is kept.',
        responses:   { 200: { description: '`{ id, ended: true }`' }, 409: { description: 'There is no such conversation.' } },
      },
    },
    '/agent-seed': {
      get: {
        operationId: 'agentSeed',
        summary:     'The files a workspace is laid out from.',
        responses:   { 200: { description: 'The seed, path to contents.' } },
      },
    },
    '/agent-seed/version': {
      get: {
        operationId: 'agentSeedVersion',
        summary:     "The seed's version, which moves when any skill or script is saved.",
        description: 'Cheap enough to poll: it is how a workspace knows its copies are stale.',
        responses:   { 200: { description: '{ version }' } },
      },
    },
    '/agent-seed/rollout': {
      get: {
        operationId: 'agentSeedRollout',
        summary:     'Where laying the last seed that moved out in every running workspace has got to.',
        description: 'dev-api prepares each running workspace once when the seed\'s version moves (a skill saved here, or a commit to the skills repository). Answers `{ rolled, running, version, current, total, done, failed, startedAt, endedAt }`: `rolled` is the version last laid out everywhere, `version` the one being laid out while `running`. Watchable.',
        responses:   { 200: { description: 'The rollout.' } },
      },
    },
    '/skills/{name}': {
      parameters: [{
        name: 'name', in: 'path', required: true, schema: { type: 'string' },
      }, {
        name: 'path', in: 'query', schema: { type: 'string' }, description: "A file of the skill; defaults to SKILL.md.",
      }],
      get: {
        operationId: 'readSkill',
        summary:     'One skill as it stands, override included.',
        responses:   { 200: { description: 'The skill.' }, 404: { description: 'No skill of that name.' } },
      },
      put: {
        operationId: 'saveSkill',
        summary:     'Save an override for one skill.',
        description: 'The seed is not edited; an override is stored beside it and wins. The answer carries the new seed version, which is what tells every workspace to take a fresh copy.',
        responses:   { 200: { description: '{ ok, version }' }, 400: { description: 'Not a skill name, or not a file of a skill.' } },
      },
    },
    '/skills/{name}/reset': {
      parameters: [{
        name: 'name', in: 'path', required: true, schema: { type: 'string' },
      }],
      post: {
        operationId: 'resetSkill',
        summary:     'Drop the override and go back to the seed\'s own copy.',
        description: 'Takes `{ path }` for one file of the skill, defaulting to SKILL.md.',
        responses:   { 200: { description: '{ ok, version }' }, 400: { description: 'Not a skill name, or not a file of a skill.' } },
      },
    },
    '/prompts/{name}': {
      parameters: [{
        name: 'name', in: 'path', required: true, schema: { type: 'string' },
      }],
      put: {
        operationId: 'savePrompt',
        summary:     'Override one prompt template.',
        description: 'Takes `{ template }`. An empty one is refused rather than stored, because a prompt that is there and empty reads as a prompt that was meant to be empty.',
        responses:   { 200: { description: '{ ok }' }, 400: { description: 'The prompt is empty.' } },
      },
      delete: {
        operationId: 'dropPrompt',
        summary:     "Remove the override, leaving the built-in prompt.",
        responses:   { 200: { description: '{ ok }' } },
      },
    },
    '/agents/{name}/trigger': {
      parameters: [{
        name: 'name', in: 'path', required: true, schema: { type: 'string' },
      }],
      post: {
        operationId: 'triggerAgent',
        summary:     'Start a run of an automation.',
        description: 'An automation\'s "On an API call" trigger. The run starts at once, here; `note` rides along into its record.',
        responses:   { 200: { description: 'The run as recorded.' } },
      },
    },
    '/agents/{name}/runs': {
      parameters: [{
        name: 'name', in: 'path', required: true, schema: { type: 'string' },
      }],
      get: {
        operationId: 'agentRuns',
        summary:     "That agent's runs, newest first.",
        responses:   { 200: { description: '{ runs }' } },
      },
    },
    '/automations/events': {
      get: {
        operationId: 'automationEvents',
        summary:     'The events log, newest first: workspace stage changes and the assigned GitHub issues and PRs.',
        description: 'Each event has source, name, at, subject, title, url, actor, workspace and `matches` - what every automation that listens to it did with it: `run` (with `runId`), `blocked` (with the constraint that was false), `error`, `disabled`, `muted` or `throttled`. `?limit=` (default 300), `?full=1` adds each payload. Also the mutes, how each source is doing, and `names`: by source, every event name it can send, with any name recorded that the list lacks.',
        responses:   { 200: { description: '{ events, total, mutes, names, sources }' } },
      },
    },
    '/automations/events/shadow': {
      get: {
        operationId: 'automationEventsShadow',
        summary:     'The events shadow (refactor step B4c): the GitHub events the store\'s own changes say happened, made beside the poll\'s and never put to an automation, compared with the poll\'s.',
        description: 'Events are paired by name and subject within `?tolerance=` seconds (900) of when each side saw its change; `?hours=` (24, at most 336) or `?since=` sets the window, which never starts before the shadow\'s baseline. `report`: `totals` (poll, shadow, matched, onlyPoll, expected - those the rules leave on the poll - and onlyShadow), `latency` in seconds (the shadow\'s less the poll\'s; negative is the shadow first), `byName`, `facts` (the payload fields automations read, compared on each pair) and the newest unmatched of each side. `shadow`: its baseline, items, counters and what it is waiting for; `rules`: per event whether the store makes all of it or part, and what it cannot see. `?events=n` adds the newest n shadow events.',
        parameters:  [
          { name: 'hours', in: 'query', schema: { type: 'integer' } }, { name: 'since', in: 'query', schema: { type: 'string' } },
          { name: 'tolerance', in: 'query', schema: { type: 'integer' } }, { name: 'events', in: 'query', schema: { type: 'integer' } },
        ],
        responses:   { 200: { description: '{ shadow, rules, report, events }' } },
      },
    },
    '/automations/events/{eventId}': {
      parameters: [{
        name: 'eventId', in: 'path', required: true, schema: { type: 'string' },
      }],
      get: {
        operationId: 'automationEvent',
        summary:     'One event, with its payload.',
        responses:   { 200: { description: '{ event }' }, 404: { description: 'No longer in the log.' } },
      },
    },
    '/automations/events/poll': {
      post: {
        operationId: 'pollAutomationEvents',
        summary:     'Read the assigned GitHub issues and PRs now rather than at the end of the three minutes.',
        responses:   { 200: { description: '{ polled, github }' } },
      },
    },
    '/vpn': {
      get: {
        operationId: 'vpnStatus',
        summary:     'The shared VPN into a lab (the person\'s profile: VPN_REMOTE and the routes its server pushes), on the node\'s routes so every pod reaches the lab while it is up: phase (connected, connecting, need-login, failed, down, starting, off), since, the asks waiting for a login, and whether the secret store holds what a login needs.',
        responses:   { 200: { description: '{ phase, note, since, configured, missing, asks }' } },
      },
    },
    '/vpn/request': {
      post: {
        operationId: 'vpnRequest',
        summary:     'Ask for the VPN: { reason }. Up: { connected: true } - the lab is reachable from every pod, nothing to configure. Down: the person is asked to log in on the dashboard and this answers { connected: false, waiting: true }; ?wait=<seconds, up to 600> holds the answer until they have.',
        responses:   { 200: { description: '{ connected, waiting, note }' } },
      },
    },
    '/vpn/login': {
      post: {
        operationId: 'vpnLogin',
        summary:     'The person\'s login: { otp }. The server, username, password and profile come from their secret store (VPN_REMOTE, VPN_USERNAME, VPN_PASSWORD, VPN_CA, VPN_TLS_AUTH). Answers the VPN\'s state once it settles.',
        responses:   { 200: { description: '{ phase, note, since }' } },
      },
    },
    '/vpn/logout': {
      post: { operationId: 'vpnLogout', summary: 'End the VPN session now.', responses: { 200: { description: '{ phase }' } } },
    },
    '/secrets/asks': {
      get:  { operationId: 'credentialAsks', summary: 'Integrations something found unset, for the person\'s Workbench page to prompt for once: { asks: [{ service, owner, reason, from, at }] }, each kept a day. owner is whose workspace asked, \'\' for a call nobody can place, which is kept all the same while Workbench has one person.', responses: { 200: { description: 'The asks.' } } },
      post: { operationId: 'credentialAsk', summary: 'Ask the person for an integration\'s token, as an agent that needs it (a design review needing Figma): body { service: confluence|figma|jira|vpn, reason?, from? }. Their Workbench page opens that integration\'s prompt.', responses: { 200: { description: '{ asked, note }' }, 400: { description: 'An unknown service.' } } },
    },
    '/github/signin': {
      get: { operationId: 'githubSigninStatus', summary: 'Whether the shared browser is signed in to GitHub, as whom, and who is waiting for it to be: { signedIn, login, reachable, detail, asks: [{ who, reason, at }] }. Signed in, the asks are cleared.', responses: { 200: { description: 'The sign-in and its asks.' } } },
    },
    '/github/signin/request': {
      post: { operationId: 'githubSigninRequest', summary: 'Ask the person to sign the shared browser in to GitHub, as an agent whose evidence cannot be uploaded: every Workbench page shows them a prompt. Body { reason?, from? }; ?wait= up to 600 seconds for it.', responses: { 200: { description: '{ signedIn, waiting?, note }' } } },
    },
    '/github/signin/dismiss': {
      post: { operationId: 'githubSigninDismiss', summary: 'Not now: the sign-in prompt goes until something asks again.', responses: { 200: { description: '{ dismissed }' } } },
    },
    '/github/signin/login': {
      post: { operationId: 'githubSigninLogin', summary: 'Sign the shared browser in to GitHub: body { login, password }, typed into GitHub\'s own form in a context of its own and never kept. Answers { state: done, user } | { state: otp, kind: app|sms|device, id } | { state: mobile, number, id } | { state: error, error }.', responses: { 200: { description: 'Where the sign-in stands.' } } },
    },
    '/github/signin/otp': {
      post: { operationId: 'githubSigninOtp', summary: 'The one-time code for the sign-in started with /github/signin/login: body { id, code }. No code asks how a GitHub Mobile approval stands. A sign-in GitHub accepted is copied into the shared browser and every workspace\'s context, and the asks are cleared.', responses: { 200: { description: 'Where the sign-in stands, as /github/signin/login answers.' } } },
    },
    '/github/signin/cancel': {
      post: { operationId: 'githubSigninCancel', summary: 'Throw away the sign-in being made.', responses: { 200: { description: '{ state: cancelled }' } } },
    },
    '/github/project-view': {
      get: { operationId: 'githubProjectView', summary: 'A GitHub project view\'s name and filter, ?url=<its link>, for the Workbench\'s saved views: { name, filter, project: { title, url } }.', responses: { 200: { description: 'The view.' }, 400: { description: 'Not a project view\'s link.' } } },
    },
    '/github/signin/signout': {
      post: { operationId: 'githubSigninSignout', summary: 'Sign the shared browser out of github.com for everyone on this Rancher: its session cookies are dropped. GitHub\'s own session list keeps it until it is ended there.', responses: { 200: { description: '{ signedOut, cookies }' } } },
    },
    '/connections/check': {
      post: { operationId: 'connectionCheck', summary: 'Check a credential with its provider before the page saves it, from the cluster (external-services-api, version 6): body { id, value, base, username }, id one of github, jira, confluence, figma, registry, jira-address, confluence-address. Answers { state: ok|refused|expired|unreachable|not-found, identity, version, host, expiresAt }, never the value or the provider\'s words.', responses: { 200: { description: 'What the check meant.' } } },
    },
    '/browser/contexts': {
      get: { operationId: 'browserContexts', summary: 'The shared browser\'s contexts: each workspace\'s { workspace, id, created, used, live, closes, tabs: [{ id, title, url }] }, the contexts nobody filed (others), and the default context\'s tabs (shared). An idle workspace\'s context is closed with its tabs.', responses: { 200: { description: '{ reachable, idleMs, contexts, others, shared }' } } },
    },
    '/browser/contexts/{workspace}': {
      post: { operationId: 'browserContextFor', summary: 'The workspace\'s own context in the shared browser, made if it has none, with the person\'s GitHub session copied in: what a browser script drives instead of the default context. A workspace may ask only for its own.', responses: { 200: { description: '{ workspace, id, created, used, made, github }' } } },
      delete: { operationId: 'browserContextClose', summary: 'Close the workspace\'s context and every tab in it.', responses: { 200: { description: '{ closed }' } } },
    },
    '/browser/contexts/{workspace}/{agent}': {
      post: { operationId: 'browserAgentContextFor', summary: 'One agent\'s own context inside its workspace\'s, by the label it drives the page under (`BROWSER_AGENT`, browser-lease.sh\'s `<who>`): made, if it has none, with the workspace context\'s cookies, so it is signed in as that is. The passes of a review drive the page at once rather than taking turns.', responses: { 200: { description: '{ workspace, agent, id, created, used, made, github }' } } },
      delete: { operationId: 'browserAgentContextClose', summary: 'Close an agent\'s context and every tab in it.', responses: { 200: { description: '{ closed }' } } },
    },
    '/browser/tabs/{targetId}': {
      delete: { operationId: 'browserTabClose', summary: 'Close one tab of the shared browser.', responses: { 200: { description: '{ closed }' } } },
    },
    '/vpn/dismiss': {
      post: { operationId: 'vpnDismiss', summary: 'Not now: the login prompt stays down until something asks again.', responses: { 200: { description: '{ dismissed }' } } },
    },
    '/automations/team': {
      get: {
        operationId: 'automationTeam',
        summary:     'The GitHub logins of the person\'s team. Every script run has them in $TEAM, space-separated: the review and feedback scripts start the agent only for these, and otherwise make the workspace and leave the rest.',
        responses:   { 200: { description: '{ team }' } },
      },
      put: {
        operationId: 'setAutomationTeam',
        summary:     'Replace the team: { team: [login] }. Empty is nobody set, which the scripts read as everyone.',
        responses:   { 200: { description: '{ team }' } },
      },
    },
    '/automations/mutes': {
      put: {
        operationId: 'setAutomationMutes',
        summary:     'The workspaces whose events are muted: still recorded, hidden by default, and they start no automation.',
        responses:   { 200: { description: '{ mutes }' } },
      },
    },
    '/automations/defs': {
      get: {
        operationId: 'automationDefinitions',
        summary:     'The automations\' definitions this service runs, `{defs}`, from its watch of their ConfigMaps.',
        description: 'Each is the `agent.json` of a `dev-agent-<name>` ConfigMap labelled `dev.rancher.io/kind=agent`, as saved by PUT /automations/{name}. Watchable on the event socket: pushed when one is saved or removed.',
        responses:   { 200: { description: '{ defs }' } },
      },
    },
    '/automations/status': {
      get: {
        operationId: 'automationStatus',
        summary:     'Every automation\'s recent runs, and the recent events that reached it without running it, with the reason.',
        responses:   { 200: { description: '{ runs, attempts }' } },
      },
    },
    '/automations/runs/{runId}': {
      parameters: [{
        name: 'runId', in: 'path', required: true, schema: { type: 'string' },
      }],
      get: {
        operationId: 'automationRun',
        summary:     'One run: its record, the tail of its output, and the prompt, script and event it was given.',
        responses:   { 200: { description: '{ run, output, size, truncated, prompt, script, event }' } },
      },
    },
    '/automations/runs/{runId}/stop': {
      parameters: [{
        name: 'runId', in: 'path', required: true, schema: { type: 'string' },
      }],
      post: {
        operationId: 'stopAutomationRun',
        summary:     'Stop a script that is running.',
        responses:   { 200: { description: '{ run }' }, 409: { description: 'Not a running script.' } },
      },
    },
    '/workspaces/status': {
      get: {
        operationId: 'workspaceStatuses',
        summary:     'Every workspace\'s status as dev-api derives it: stage, what it needs, title, links, the agent\'s state.',
        description: 'Derived here, with the same code the dashboard used (stage-derive.mjs), from the pull request - read from GitHub only when the events poll says it moved - the agent\'s state, the review\'s own comments and the checkout; a SURE bug\'s from its Jira ticket (jiraStageOf), read every five minutes. Writing the stage store when a stage changes is this service\'s alone (step 9), and a status says `manual` when its stage is held by hand. Each status carries `rev` (moves when it changes), `gen` (the Installation uid: a workspace made again under the same name is another) and `error` (why its last read failed). `at` is when the statuses last changed, `checkedAt` when they were last derived and by `holder`, and `error` why they are behind; a page shows "as of" then rather than deriving them itself. `stages` is the stored `{stage, round}` of each workspace that has no status (one deleted), from the process deriving.',
        responses:   { 200: { description: '{ at, checkedAt, holder, error, statuses, stages }' } },
      },
    },
    '/workspaces/{workspace}/status/refresh': {
      parameters: [{
        name: 'workspace', in: 'path', required: true, schema: { type: 'string' },
      }],
      post: {
        operationId: 'refreshWorkspaceStatus',
        summary:     'Read one workspace\'s pull request again now, for a page that has just changed it.',
        responses:   { 200: { description: '{ status, refreshed }' } },
      },
    },
    '/workspaces/{workspace}/address-feedback': {
      post: {
        operationId: 'addressFeedback',
        summary:     'Address the review feedback in a developer workspace: its "Address the feedback" button, for scripts. ?pr=<number>&repo=owner/name.',
        description: 'Sends the my-pr-address-feedback prompt (the edited one, if the prompt was edited) into the workspace\'s own conversation - the fix\'s, or the one named for the PR: typed in if its pane is up, queued and resumed if it stopped, or a new "Feedback on #N" when it has none. A conversation waiting on the person\'s answer is not typed into ({ skipped: true }). Refreshes the workspace\'s tokens first; its branch and skills are left as they are. note is one sentence on what happened.',
        responses:   { 200: { description: '{ workspace, pr, repo, conversation, started, resumed, skipped, note }' } },
      },
    },
    '/my-work/pr/{num}/review': {
      post: {
        operationId: 'reviewPullRequest',
        summary:     'Review a pull request: My Work\'s Review button, for scripts (the review automation is one). ?repo=owner/name; body { title } names a new workspace.',
        description: 'Makes the pr-<number> workspace if it is not there, prepares it, and starts the my-pr-full-review skill in its "Review #N" conversation. A review conversation that is open is left alone ({ already: true }). When only a dashboard can start it - a new workspace needs a Rancher token and none of yours works from here - it is queued for the next open dashboard ({ waiting: true }) rather than failed. note is one sentence on what happened.',
        responses:   { 200: { description: '{ pr, repo, workspace, conversation, created, already, waiting, note }' } },
      },
    },
    '/my-work/pr/{num}/review-again': {
      post: {
        operationId: 'reviewNewCommits',
        summary:     'Review the new commits on a pull request reviewed before: the workspace\'s "Review the new commits" button, for scripts. ?repo=owner/name&head=<sha>.',
        description: 'Sends the my-pr-review-new-commits prompt to the PR\'s review conversation if it is not open (resuming it), or to a new "Review #N: new commits" conversation beside an open one - never into an open one. Makes the review workspace if it has gone. Once per head commit: asking again for the same head answers { already: true } and where it went.',
        responses:   { 200: { description: '{ pr, repo, head, workspace, conversation, title, resumed, created, already }' } },
      },
    },
    '/strata/notes': {
      get: {
        operationId: 'strataNotes',
        summary:     'Every Strata note that is not deleted, newest first, each with its label ids and its content as HTML; ?format=markdown adds markdown.',
        responses:   { 200: { description: '[note]' } },
      },
      post: {
        operationId: 'strataCreateNote',
        summary:     'Make a note: { title, markdown } (or content as the editor\'s HTML), id optional - one that exists is overwritten. Each Markdown line is a paragraph; no headings or strikethrough.',
        responses:   { 200: { description: 'note' } },
      },
    },
    '/strata/notes/{noteId}': {
      get: { operationId: 'strataNote', summary: 'One note, deleted or not. ?format=markdown adds its markdown.', responses: { 200: { description: 'note' } } },
      put: {
        operationId: 'strataUpdateNote',
        summary:     'Change a note\'s title, content (HTML) or markdown (replaces the whole text), sort_order, pinned or pin_order.',
        responses:   { 200: { description: 'note' } },
      },
      delete: { operationId: 'strataDeleteNote', summary: 'Delete a note; it keeps its labels and lines for a restore.', responses: { 200: { description: '{ id, deleted }' } } },
    },
    '/strata/notes/{noteId}/table-row': {
      put: {
        operationId: 'strataPutTableRow',
        summary:     'Write one row of a table in the note: { key, cells }, each cell inline Markdown by its heading.',
        description: [
          'For automations that keep a table in the person\'s notes. The table is the first whose header names',
          'every column of `cells` but `key` (any case); one with no `key` column gets it first. The row is the',
          'one whose `key` cell reads as `cells[key]` does, else the first empty row, else a new one at the end.',
          'Only the named cells are written; the rest of the note stays as it was.',
        ].join('\n'),
        responses: { 200: { description: '{ row: updated | filled | added, changed, note }' }, 400: { description: 'No `cells`, or no `key` among them.' }, 404: { description: 'No such note.' }, 409: { description: 'No table with those headings.' } },
      },
    },
    '/strata/notes/{noteId}/lines': {
      get: {
        operationId: 'strataNoteLines',
        summary:     'A note\'s lines as a line label names them: line_key, line_number, text, kind (paragraph, item, task-open, task-done, quote, code), depth, and the labels on each.',
        responses:   { 200: { description: '{ note_id, title, lines }' } },
      },
    },
    '/strata/notes/{noteId}/restore': {
      post: { operationId: 'strataRestoreNote', summary: 'Bring a deleted note back.', responses: { 200: { description: 'note' } } },
    },
    '/strata/notes/{noteId}/labels': {
      post: { operationId: 'strataAddNoteLabel', summary: 'Put a label ({ label_id }) on a note.', responses: { 200: { description: '{ note_id, label_id }' } } },
    },
    '/strata/notes/{noteId}/labels/{labelId}': {
      delete: { operationId: 'strataRemoveNoteLabel', summary: 'Take a label off a note.', responses: { 200: { description: '{ removed }' } } },
    },
    '/strata/notes/{noteId}/line-labels': {
      get: { operationId: 'strataLineLabels', summary: 'The labelled lines of one note.', responses: { 200: { description: '[lineLabel]' } } },
      post: {
        operationId: 'strataAddLineLabel',
        summary:     'Label one line of a note: { line_key (a child-index path such as p:0.2.1), label_id, line_text, line_number }.',
        responses:   { 200: { description: 'lineLabel' } },
      },
    },
    '/strata/notes/{noteId}/images': {
      post: {
        operationId: 'strataAddImage',
        summary:     'Keep a picture for a note: { filename, mimetype, data, thumbnail, width, height }, the bytes as base64. SVG is refused.',
        responses:   { 200: { description: '{ id, filename, width, height }' } },
      },
    },
    '/strata/labels': {
      get: { operationId: 'strataLabels', summary: 'Every label, by name.', responses: { 200: { description: '[label]' } } },
      post: { operationId: 'strataCreateLabel', summary: 'Make a label: { id?, name, color, parent_id }.', responses: { 200: { description: 'label' } } },
    },
    '/strata/labels/{labelId}': {
      put: { operationId: 'strataUpdateLabel', summary: 'Change a label\'s name, color, parent_id, pinned or pin_order.', responses: { 200: { description: 'label' } } },
      delete: { operationId: 'strataDeleteLabel', summary: 'Delete a label, its uses on notes and lines; its children lose their parent.', responses: { 200: { description: '{ id, deleted }' } } },
    },
    '/strata/labels/{labelId}/line-labels': {
      get: { operationId: 'strataLabelLines', summary: 'Every line given this label, on notes that are not deleted, with note_title.', responses: { 200: { description: '[lineLabel]' } } },
    },
    '/strata/line-labels/{lineLabelId}': {
      delete: { operationId: 'strataRemoveLineLabel', summary: 'Take a label off a line.', responses: { 200: { description: '{ removed }' } } },
    },
    '/strata/images/{imageId}': {
      get: { operationId: 'strataImage', summary: 'A picture\'s bytes.', responses: { 200: { description: 'the picture' } } },
      delete: { operationId: 'strataDeleteImage', summary: 'Delete a picture.', responses: { 200: { description: '{ id, deleted }' } } },
    },
    '/strata/images/{imageId}/thumbnail': {
      get: { operationId: 'strataThumbnail', summary: 'A picture\'s 200px thumbnail.', responses: { 200: { description: 'the thumbnail' } } },
    },
    '/strata/backup': {
      get: {
        operationId: 'strataBackup',
        summary:     'The last backup of the notes to GitHub: repo (\'\' until one is chosen), local, checkedAt, backedUpAt, commit, result, error, dueAt.',
        responses:   { 200: { description: '{ repo, local, checkedAt, backedUpAt, commit, result, error, running, dueAt }' } },
      },
      post: {
        operationId: 'strataBackupNow',
        summary:     'Back the notes up now, to {repo} or the one chosen (private, made if missing; refused when it holds another Rancher\'s notes), committing only what changed; {local:true} keeps them here.',
        responses:   { 200: { description: 'the same as GET, after the run' } },
      },
    },
    '/strata/search': {
      get: {
        operationId: 'strataSearch',
        summary:     'Notes with every word of q in the title, text or a label name; labels filters with + (and), , (or), -Name (not), *none (unlabelled).',
        responses:   { 200: { description: '[note]' } },
      },
    },
    '/automations/{name}': {
      parameters: [{
        name: 'name', in: 'path', required: true, schema: { type: 'string' },
      }],
      put: {
        operationId: 'saveAutomation',
        summary:     'Save an automation\'s definition (dev-agent-<name>): the body is the definition, kept as sent with createdAt kept and updatedAt now.',
        description: 'The page\'s writes since C4b. The last writer ui-aggregator-api named is kept in the ConfigMap\'s dev.rancher.io/written-by annotation.',
        responses:   { 200: { description: '{ automation }: as saved.' } },
      },
      delete: {
        operationId: 'deleteAutomation',
        summary:     'Remove an automation: its definition, what was kept beside it, and its runs.',
        responses:   { 200: { description: '{ ok }' } },
      },
    },
    '/automations/{name}/runs': {
      parameters: [{
        name: 'name', in: 'path', required: true, schema: { type: 'string' },
      }],
      get: {
        operationId: 'automationRuns',
        summary:     'That automation\'s runs, newest first.',
        responses:   { 200: { description: '{ runs }' } },
      },
      delete: {
        operationId: 'deleteAutomationRuns',
        summary:     'Forget that automation\'s runs and their output.',
        responses:   { 200: { description: '{ ok }' } },
      },
    },
    '/automations/{name}/run': {
      parameters: [{
        name: 'name', in: 'path', required: true, schema: { type: 'string' },
      }],
      post: {
        operationId: 'runAutomation',
        summary:     'Run an automation now.',
        description: 'Body: `{ trigger?, context?, note?, eventId? }`. With `eventId` it runs on that recorded event, as if it had just happened - constraints are not checked; this is by hand.',
        responses:   { 200: { description: '{ run }' } },
      },
    },
    '/github/session': {
      get: {
        operationId: 'githubBrowserSession',
        summary:     'Whether evidence can be uploaded to GitHub at all.',
        description: 'Asked before a review is submitted rather than after, so a review with a screenshot in it fails while there is still something to do about it.',
        responses:   { 200: { description: 'The session.' } },
      },
    },
    '/github/viewer': {
      get: {
        operationId: 'githubViewer',
        summary:     'Whose GitHub token the caller\'s calls are made with.',
        description: 'The login only, never the token: what decides whether a pull request is the caller\'s own. Held a minute.',
        responses:   { 200: { description: '`{ login }`, \'\' when GitHub would not say.' } },
      },
    },
    '/github/read': {
      get: {
        operationId: 'githubRead',
        summary:     'One of the few GitHub reads a page makes live: a pull request, its files, a commit\'s check runs or status.',
        description: '`?path=/repos/owner/name/pulls/1`, `.../pulls/1/files?per_page=100`, `.../commits/<sha>/check-runs?per_page=100` or `.../commits/<sha>/status`, read now as the caller and answered as GitHub answered it. Anything else is a 403. For a description as it is this moment, a review\'s anchors and a merge\'s last look at CI.',
        responses:   { 200: { description: 'GitHub\'s JSON.' }, 403: { description: 'Not one of those reads.' } },
      },
    },
    '/github/collaborators': {
      get: {
        operationId: 'githubCollaborators',
        summary:     'A repository\'s collaborators with push: the people a review can be asked of.',
        description: '`?repo=owner/name`. One page of a hundred, held ten minutes.',
        responses:   { 200: { description: '`{ repo, collaborators: [{ login, avatar, from }] }`.' } },
      },
    },
    '/github/users': {
      get: {
        operationId: 'githubUsers',
        summary:     'GitHub accounts whose login has `q` in it, for a login picker.',
        description: '`?q=` two characters or more of a login, `&limit=` up to 30 (default 8). Held ten minutes per question.',
        responses:   { 200: { description: '`{ q, users: [{ login, avatar, from }] }`.' } },
      },
    },
    '/github/releases': {
      get: {
        operationId: 'githubReleases',
        summary:     'A repository\'s releases, newest first, drafts left out.',
        description: '`?repo=owner/name&limit=` up to 100 (default 30). Held ten minutes. The create form\'s Rancher versions are rancher/rancher\'s.',
        responses:   { 200: { description: '`{ repo, releases: [{ tag, prerelease, at }] }`.' } },
      },
    },
    '/github/issues': {
      get: {
        operationId: 'githubIssues',
        summary:     'Named issues of one repository, as My Work\'s tracker draws them.',
        description: '`?repo=owner/name&numbers=1,2,3` (a hundred at most). One that is deleted or cannot be seen is left out. Held a minute.',
        responses:   { 200: { description: '`{ repo, issues: [{ key, number, url, title, repo, labels, createdAt, milestone, milestoneUrl, milestoneDue, state, assignedAt, projectStatus }] }`.' } },
      },
    },
    '/my-work/queue': {
      get: {
        operationId: 'myWorkQueue',
        summary:     'What is waiting on the person on GitHub, grouped as My Work draws it.',
        description: [
          'The events poll\'s four searches (asked to review, reviewed and still open, written, assigned),',
          'read every three minutes and sooner when an event feed or a write says something moved, with',
          'what each row draws: `reviewing` (asked, then reviewed; `reviewRequested` says which), `mine`,',
          '`issues` (with their board status) and `unassigned` (rancher/dashboard\'s open issues nobody has),',
          'the last two held five minutes. `poll` says whether the answer is current: `ok`, `late`, `failing`,',
          '`waiting` or `never`, with why. `counts` is what each search said it held; `missing` is rows drawn',
          'without their fields or not at all. Watchable: pushed when it moves.',
        ].join('\n'),
        responses:   { 200: { description: '`{ shape, login, checkedAt, poll: { state, reason }, counts, reviewing, mine, issues, unassigned, unassignedError, projectStatusError, missing }`.' } },
      },
    },
    '/my-work/queue/refresh': {
      post: {
        operationId: 'myWorkQueueRefresh',
        summary:     'Read GitHub for the queue now, and answer it.',
        description: 'The poll runs now (on the process that records events; another asks it to), and the unassigned issues and board statuses are read again.',
        responses:   { 200: { description: 'The queue, as GET /my-work/queue.' } },
      },
    },
    '/my-work/pr/{num}': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' },
      }, {
        name: 'repo', in: 'query', schema: { type: 'string' }, description: 'owner/name. Defaults to rancher/dashboard.',
      }, {
        name: 'fields', in: 'query', schema: { type: 'string' }, description: 'Comma-separated parts to answer with, of meta, commits, files, reviewComments, discussion, reviews, threads, localComments, replyDrafts, run, viewer. The files (with their patches) are most of a whole answer: leave them out unless you need the diff.',
      }, {
        name: 'since', in: 'query', schema: { type: 'string' }, description: 'The `rev` of a copy you hold: answered `{ unchanged: true, rev }` when nothing has moved since.',
      }],
      get: {
        operationId: 'prDetail',
        summary:     'A pull request with everything on it: its state, its files, its checks and its reviews, and its `rev`.',
        description: 'From the store, which reads GitHub when it holds nothing. About 120 KB whole on a large PR, most of it the patches: ask for the `fields` you need, and refresh a kept copy with `since`. `harness pr <n> [fields...]` in a workspace does both.',
        responses:   { 200: { description: 'The pull request.' } },
      },
    },
    '/my-work/pr/{num}/comments': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' },
      }],
      get: {
        operationId: 'listPrComments',
        summary:     'The review comments drafted against this PR, decorated with what they point at.',
        description: 'These are this product\'s own drafts, in a file on the node, not GitHub\'s - a review is written here and submitted in one go.',
        responses:   { 200: { description: 'The comments.' } },
      },
      post: {
        operationId: 'addPrComment',
        summary:     'Draft a comment on a line of the diff.',
        responses:   { 200: { description: 'The comment as stored.' } },
      },
    },
    '/my-work/pr/{num}/threads': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' },
      }],
      get: {
        operationId: 'listPrThreads',
        summary:     'Every review thread on the PR on GitHub: `commentId` is what a reply is drafted against.',
        responses:   { 200: { description: '`{ threads: [{ threadId, commentId, path, line, author, body, replies, lastAuthor, lastBody, lastAt, resolved, outdated }] }`.' } },
      },
    },
    '/my-work/pr/{num}/reply-draft': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' },
      }],
      post: {
        operationId: 'draftThreadReply',
        summary:     'Draft a reply inside an existing review thread, for the person to send.',
        description: [
          'Send `{ commentId, body }` (or `threadId` in place of `commentId`). Nothing is posted: the',
          'draft shows under that thread in the workspace panel, where the person sends it, edits',
          'it or throws it away. One draft per call; draft again to add another.',
        ].join('\n'),
        responses:   { 200: { description: 'The draft as stored.' }, 404: { description: 'No such thread.' } },
      },
    },
    '/my-work/pr/{num}/reply-drafts': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' },
      }],
      get: {
        operationId: 'listReplyDrafts',
        summary:     'The replies drafted into threads on this PR and not sent yet.',
        responses:   { 200: { description: '`[{ id, in_reply_to, body, author, created_at }]`.' } },
      },
    },
    '/my-work/pr/{num}/ci/verdict': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' },
      }],
      get: {
        operationId: 'ciVerdict',
        summary:     'The PR\'s CI as a verdict: `state` green | pending | failing | none, `flakesOnly` when every red check is a known flake, and each red check with its failing assertion (from its job\'s log) and the known flake it matches.',
        responses:   { 200: { description: '`{ pr, sha, state, flakesOnly, pending, total, failing: [{ id, name, url, jobId, run, assertion, flake: { id, note } | null }] }`' } },
      },
    },
    '/my-work/pr/{num}/ci/rerun': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' },
      }],
      post: {
        operationId: 'ciRerun',
        summary:     'Run the failed jobs of each run behind a red check again; `{ flakesOnly: true }` only those that are known flakes, each counted as seen.',
        responses:   { 200: { description: '`{ rerun: [runId], checks: [name], flakes }`' } },
      },
    },
    '/lab': {
      get: { operationId: 'labStatus', summary: 'The lab before you try it: the VPN\'s state, the shared instances the Confluence page lists (the labPage setting; product, location, version, url, node - never their credentials; `?page=` another page), and whether each answers a TCP connect now. When the VPN is down, `tools vpn` asks the person to log in.', responses: { 200: { description: '{ vpn: { phase, connected, note }, instances: [{ product, location, version, url, node, reachable }], page, pageError, checkedAt }' } } },
    },
    '/releases': {
      get: { operationId: 'releasesGet', summary: 'The Releases page\'s sources in one answer, kept five minutes (`?refresh` reads again): the planning page (the releasePlanning setting) and the dates memory, which keeps every dated table the page has had; the dashboard\'s branches-metadata.json, version.js and ui-dynamic-content\'s versions.yaml histories with their pull requests, the release branches, every version\'s tags and step 3\'s setting; each step pull request\'s e2e-test checks; and the Docker Hub, staging (the staging chart index\'s newest head build of each line, dated in the registry) and Prime images. `?refresh` also drops what earlier reads kept. Writes only the dates memory (dev-system/dev-releases), and never after a failed read of it; 404 while the setting is unset.', responses: { 200: { description: '{ at, planning, versions, seed: { releases } | { releases: [], error }, memory: { tables, on, left, error?, writeError? }, confluence: { version, storage } | { error }, github: { data, errors }, step3, step3Prs, tests, testErrors, images: { hub, staging, prime, errors } }' } } },
    },

    '/agent-defaults': {
      get: { operationId: 'agentDefaults', summary: 'What a new conversation\'s CLI starts with when its creator does not say: `{ cli, claude: { model, effort, mode }, agy: { ... } }`, \'\' for the CLI\'s own default. POST /conversations and a workspace message take `model`, `effort` and `mode` to start one otherwise.', responses: { 200: { description: 'The defaults.' } } },
      put: { operationId: 'agentDefaultsSave', summary: 'Change the defaults: `{ cli?, claude?, agy? }`, each CLI\'s fields merged. A value the CLI does not take is a 400.', responses: { 200: { description: 'The defaults kept.' }, 400: { description: 'A value its CLI does not take.' } } },
    },
    '/agent-defaults/choices': {
      get: { operationId: 'agentChoices', summary: 'What each CLI offers to start with, read from it in the agent pod: `{ claude: { models: [{ value, label, efforts }], efforts, modes }, agy: { ... } }`. agy\'s models are one per family, each with the efforts it has.', responses: { 200: { description: 'The choices.' } } },
    },
    '/tours': {
      get: { operationId: 'tours', summary: 'The guided tours on this Rancher, newest saved first: `[{ id, title, summary, channel, about, steps, saved }]`.', responses: { 200: { description: 'The tours.' } } },
    },
    '/tours/{tourId}': {
      get: { operationId: 'tourRead', summary: 'One guided tour, as saved (tour-format.mjs).', responses: { 200: { description: 'The tour.' }, 404: { description: 'No tour of that id.' } } },
      put: { operationId: 'tourSave', summary: 'Save a guided tour (the my-guided-tour skill; tour-format.mjs): `{ format: 1, id, title, steps }`, the id the path\'s, at most 96 KB. It replaces a tour of that id.', responses: { 200: { description: '`{ id, saved: { at } }`.' }, 400: { description: 'Not a tour, or too big.' } } },
    },
    '/comment-style': {
      get: { operationId: 'commentStyle', summary: 'How a comment or reply should read on GitHub, as the person set it: `{ maxSentences, maxChars, noShas, noClassNames, noAgreeing, noCommands, noEmDash, videoOwnLine }` (a limit of 0 is none).', responses: { 200: { description: 'The profile.' } } },
      put: { operationId: 'commentStyleSave', summary: 'Change the profile; every key is optional.', responses: { 200: { description: 'The profile kept.' } } },
    },
    '/comment-style/check': {
      post: { operationId: 'commentStyleCheck', summary: 'Check a body against the profile before it is posted or drafted: `{ body, review? }` (`review` for a review finding, which may carry a suggestion block). Answers each problem with the text that tripped it.', responses: { 200: { description: '{ problems: [string] }' } } },
    },
    '/ci/flakes': {
      get: { operationId: 'ciFlakes', summary: 'The known flaky tests: `{ flakes: [{ id, job, assertion, note, reruns, lastRerunAt, lastPr }] }`, `job` and `assertion` regular expressions matched against a red check\'s name and its job log\'s failing assertion.', responses: { 200: { description: 'The registry.' } } },
      post: { operationId: 'ciFlakeAdd', summary: 'Add a known flake once triage has shown a failure is not the PR\'s: `{ job, assertion, note }`.', responses: { 200: { description: 'The entry.' }, 400: { description: 'A pattern that does not compile.' } } },
    },
    '/ci/flakes/{id}': {
      delete: { operationId: 'ciFlakeRemove', summary: 'Take a flake off the registry (fixed, or never one).', responses: { 200: { description: '{ flakes }' } } },
    },
    '/ci/flakes/{id}/seen': {
      post: { operationId: 'ciFlakeSeen', summary: 'Count a rerun of this flake: `{ repo, pr }`.', responses: { 200: { description: '{ id, reruns }' } } },
    },
    '/my-work/pr/{num}/review-scope': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' },
      }],
      get: {
        operationId: 'reviewScope',
        summary:     'Whether another review has anything new to read: commits (by committer date) or anybody else\'s comments or reviews since the later of the last completed review run\'s start and the caller\'s own last review. What the review buttons ask before starting an agent.',
        responses:   { 200: { description: '`{ unchanged, since, by: run | review, commits, comments, reviews, head }`' } },
      },
    },
    '/my-work/pr/{num}/reply-drafts/send': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' },
      }],
      post: {
        operationId: 'sendReplyDrafts',
        summary:     'Every drafted reply, each marked good, posted as one review of the caller\'s (`{ body? }` its note); `rerequest: true` also asks the reviewers who commented or asked for changes to review again, `rerequest: "only"` does just that. A review is never left pending: a failure deletes it.',
        responses:   { 200: { description: '`{ sent, url, rerequested, rerequestError? }`' }, 409: { description: 'A reply not marked good, a thread gone, or a review of the caller\'s already pending.' } },
      },
    },
    '/my-work/pr/{num}/reply-drafts/{commentId}': {
      parameters: [
        { name: 'num', in: 'path', required: true, schema: { type: 'integer' } },
        { name: 'commentId', in: 'path', required: true, schema: { type: 'integer' }, description: 'The draft\'s id, as the list gives it.' },
      ],
      put: {
        operationId: 'amendReplyDraft',
        summary:     'Change a drafted reply\'s wording, `{ body }` (an agent\'s change makes it unjudged again), or mark it good or not, `{ status: approved | pending }`.',
        responses:   { 200: { description: 'The draft.' }, 404: { description: 'No such draft.' } },
      },
      delete: {
        operationId: 'discardReplyDraft',
        summary:     'Throw a drafted reply away. The panel does this after sending one.',
        responses:   { 200: { description: 'Gone.' } },
      },
    },
    '/my-work/pr/{num}/comments/{commentId}': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' },
      }, {
        name: 'commentId', in: 'path', required: true, schema: { type: 'integer' }, description: "The comment's id, as the list gives it.",
      }],
      put: {
        operationId: 'editPrComment',
        summary:     'Change a drafted comment.',
        responses:   { 200: { description: 'The comment as stored.' }, 404: { description: 'No comment of that id.' } },
      },
      delete: {
        operationId: 'dropPrComment',
        summary:     'Delete a drafted comment.',
        responses:   { 200: { description: '{ ok }' } },
      },
    },
    '/my-work/pr/{num}/file': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' },
      }, {
        name: 'path', in: 'query', required: true, schema: { type: 'string' }, description: 'A path in the pull request.',
      }, {
        name: 'repo', in: 'query', schema: { type: 'string' },
      }],
      get: {
        operationId: 'prFile',
        summary:     'One file of the pull request, at its head.',
        description: 'For reading around a diff hunk: the patch alone is a few lines of context, and a comment usually needs more.',
        responses:   { 200: { description: 'The file.' } },
      },
    },
    '/my-work/pr/{num}/commits-diff': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' },
      }, {
        name: 'repo', in: 'query', schema: { type: 'string' },
      }],
      get: {
        operationId: 'prCommitsDiff',
        summary:     'What changed between two points of the pull request.',
        description: 'What a second pass over a PR needs: the changes since the review, rather than the whole diff again.',
        responses:   { 200: { description: 'The diff.' } },
      },
    },
    '/my-work/pr/{num}/review-run': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' },
      }],
      get: {
        operationId: 'reviewRun',
        summary:     'The state of the review being written for this PR.',
        responses:   { 200: { description: 'The run.' } },
      },
      post: {
        operationId: 'saveReviewRun',
        summary:     'Record where the review has got to.',
        description: 'How a skill reports its progress through a review that outlives any one turn.',
        responses:   { 200: { description: 'The run as stored.' } },
      },
    },
    '/my-work/pr/{num}/upload': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' },
      }],
      post: {
        operationId: 'uploadEvidence',
        summary:     "One piece of a comment's evidence, on GitHub's CDN and ready to embed.",
        description: 'Takes `{ path }` - a file in the agent workspace - and answers `{ href, cached, name, kind }`. A review\'s submit uploads its evidence itself; this is for attaching a file to something else.',
        responses:   { 200: { description: 'The uploaded file.' }, 500: { description: 'No such file in the agent workspace.' } },
      },
    },
    '/my-work/pr/{owner}/{name}/{num}/review': {
      get: {
        operationId: 'reviewDocument',
        summary:     'The review of owner/name#num whole: `{ repo, number, home, comments, replyDrafts, run, submit, rev }`.',
        description: 'Watchable. Every /my-work/pr/{num}/... path is served as /my-work/pr/{owner}/{name}/{num}/... too, which names the repository; the number-only form is an alias for one release, read as the calling workspace\'s repository (or the only one with that number) and logged.',
        responses:   { 200: { description: 'The review document.' } },
      },
    },
    '/my-work/pr/{owner}/{name}/{num}/review/submit': {
      post: {
        operationId: 'submitReview',
        summary:     'Post the approved findings as one review and stamp them, once: `{ event, note, key? }`.',
        description: 'event is COMMENT, APPROVE or REQUEST_CHANGES. The idempotency key (a hash of the findings sent) goes into the review body as `<!-- dev-review: key -->` and into submit.json before anything is posted; a retry after a failure looks for a review carrying it on GitHub before posting again. A 409 when nothing is left or a finding is not approved; `already` when it was found posted.',
        responses:   { 200: { description: '{ url, posted, moved, reviewId, key, already, review }' } },
      },
    },
    '/my-work/jira/{key}/detail': {
      parameters: [{
        name: 'key', in: 'path', required: true, schema: { type: 'string' }, description: 'A Jira issue key, e.g. SURE-12345.',
      }],
      get: {
        operationId: 'jiraDetail',
        summary:     'The whole ticket: the report as the customer wrote it, every comment, and the attachments.',
        description: 'The attachments are where the HAR files and screenshots that decide a reproduction live; each carries a `url` on this service, because Jira wants a token no browser can attach.',
        responses:   { 200: { description: 'The ticket.' } },
      },
    },
    '/my-work/jira/{key}/options': {
      parameters: [{
        name: 'key', in: 'path', required: true, schema: { type: 'string' },
      }],
      get: {
        operationId: 'jiraOptions',
        summary:     "What this ticket's fields may be set to, and the moves its workflow allows.",
        responses:   { 200: { description: 'The choices.' } },
      },
    },
    '/my-work/jira/{key}/recommendation': {
      parameters: [{
        name: 'key', in: 'path', required: true, schema: { type: 'string' },
      }],
      get: {
        operationId: 'jiraRecommendation',
        summary:     'The proposal waiting on a person, what the ticket says today, and the legal moves.',
        responses:   { 200: { description: 'The recommendation and the ticket it is about.' } },
      },
      post: {
        operationId: 'saveJiraRecommendation',
        summary:     'What a triage step concluded, for a person to approve.',
        description: 'Send `reason` - your conclusion, which the panel posts to the ticket verbatim as the comment the reporter reads - and whichever of `toStatus`, `assignee`, `team`, `fixVersions`, `affectsVersions`, `labels`, `resolution` or `links` it calls for, plus `attachments` (`[{path, caption}]`, paths in your workspace) for the evidence. `githubIssue` carries either a draft (`{title, body, labels}`) or `{existing}` where an issue already covers it. One pending recommendation per bug: filing again supersedes the last.',
        responses:   { 200: { description: 'The recommendation as stored.' }, 400: { description: 'Nothing in it to apply.' } },
      },
      put: {
        operationId: 'amendJiraRecommendation',
        summary:     'Correct the prose of the proposal that is pending.',
        description: 'Send `reason`, the conclusion that Apply posts as the comment (`comment` is still accepted, and posted only where there is no reason). Only those two change; `post` supersedes the whole recommendation and would drop the attachments and the GitHub draft with it. For a person putting right what is about to be applied, which is why it keeps the same `createdAt`.',
        responses:   { 200: { description: 'The recommendation as stored.' }, 400: { description: 'Neither reason nor comment was sent.' }, 404: { description: 'Nothing pending for that bug.' } },
      },
    },
    '/my-work/jira/{key}/recommendation/github': {
      parameters: [{
        name: 'key', in: 'path', required: true, schema: { type: 'string' },
      }],
      post: {
        operationId: 'attachJiraGithubIssue',
        summary:     'Add the GitHub issue to the recommendation that is already pending.',
        description: 'For a step that concluded first and drafted second: filing a recommendation again supersedes, which would throw away the comment and the attachments somebody is part-way through reading. Copy nothing from Jira into the draft.',
        responses:   { 200: { description: 'The recommendation.' }, 404: { description: 'Nothing pending for that bug.' } },
      },
    },
    '/my-work/jira/{key}/recommendation/dismiss': {
      parameters: [{
        name: 'key', in: 'path', required: true, schema: { type: 'string' },
      }],
      post: {
        operationId: 'dismissJiraRecommendation',
        summary:     'Put the pending proposal aside without applying it.',
        description: 'Nothing is written to Jira. The next step that runs files a fresh one.',
        responses:   { 200: { description: 'Dismissed.' }, 404: { description: 'Nothing pending for that bug.' } },
      },
    },
    '/my-work/jira/{key}/apply': {
      parameters: [{
        name: 'key', in: 'path', required: true, schema: { type: 'string' },
      }],
      post: {
        operationId: 'applyJira',
        summary:     'Write to the ticket: the evidence, the comment, the fields, then the move.',
        description: 'The one route here that changes a customer-visible ticket. `attachments` is a list of paths under the workspace\'s artifacts, uploaded FIRST so a comment embedding one (`!shot.png|thumbnail!`) never lands before the file it names; the transition goes LAST, so a failed move never leaves a comment promising something that did not happen.',
        responses:   { 200: { description: 'What was changed.' }, 400: { description: 'That move is not legal from where it stands.' } },
      },
    },
    '/my-work/jira/{key}/attach': {
      parameters: [{
        name: 'key', in: 'path', required: true, schema: { type: 'string' },
      }],
      post: {
        operationId: 'attachToJira',
        summary:     'Put one file from the bug\'s workspace onto the ticket.',
        description: 'Takes `{ path }` - a file under the workspace\'s artifacts. One at a time on purpose: a reproduction video shows a customer their own cluster.',
        responses:   { 200: { description: 'The attachment.' }, 404: { description: 'No such file.' } },
      },
    },
    '/my-work/jira/{key}/run/{action}': {
      parameters: [
        {
          name: 'key', in: 'path', required: true, schema: { type: 'string' },
        },
        {
          name: 'action', in: 'path', required: true, schema: { type: 'string', enum: ['review', 'reproduce', 'unstick', 'fix'] },
        },
      ],
      get: {
        operationId: 'jiraRun',
        summary:     'Where this triage step has got to.',
        responses:   { 200: { description: 'The run.' } },
      },
      post: {
        operationId: 'saveJiraRun',
        summary:     'Report where this triage step has got to.',
        description: 'The same states as a review run, so a step that outlives a turn can be picked up where it stopped.',
        responses:   { 200: { description: 'The run as stored.' } },
      },
    },
    '/rancher/versions': {
      get: {
        operationId: 'rancherVersions',
        summary:     'The Rancher server tags a Prime build can be made from.',
        description: '`?registry=prime-staging` is the newest head build of each line (newest main first) then the newest alphas and RCs, from the staging chart repository; `?registry=prime` is the released `vX.Y.Z` tags on registry.rancher.com. Staging has no floating `head` tag: every build is `vX.Y.Z-<sha>-head`.',
        responses:   { 200: { description: '`{ registry, default, versions: [{ tag, note }] }`.' } },
      },
    },
    '/rancher/image': {
      get: {
        operationId: 'rancherImage',
        summary:     'Whether a rancher/rancher tag is there to pull.',
        description: '`?registry=` community, prime-staging or prime, and `?tag=`. Asked of the registry anonymously, the way a node pulls. 502 when the registry would not say.',
        responses:   { 200: { description: '`{ registry, host, repo, tag, exists }`.' } },
      },
    },
    '/confluence/search': {
      get: {
        operationId: 'confluenceSearch',
        summary:     'Search the Confluence server the confluenceBase setting names.',
        description: '`?q=` words to find, `&space=` a space key, `&type=blogpost` for blog posts, `&limit=` up to 50 (default 10); or `?cql=` for anything else. Each result has the `id` that `/confluence/pages/{id}` reads. 400 until somebody sets CONFLUENCE_TOKEN in Settings; 503 while external-services-api, which makes the call, is not answering.',
        responses:   { 200: { description: '`{ cql, total, results: [{ id, title, space, updated, url }] }`.' } },
      },
    },
    '/confluence/pages/{pageId}': {
      parameters: [{
        name: 'pageId', in: 'path', required: true, schema: { type: 'integer' }, description: "The page's id, from a search or the page's URL.",
      }],
      get: {
        operationId: 'confluencePage',
        summary:     'One Confluence page, as text.',
        description: 'Headings, lists, tables and code kept as plain text. Cut at 200,000 characters, and `truncated` says when.',
        responses:   { 200: { description: '`{ id, title, space, version, updated, url, ancestors, text, truncated }`.' } },
      },
    },
    '/jira-attachment/{attachmentId}/{name}': {
      parameters: [
        {
          name: 'attachmentId', in: 'path', required: true, schema: { type: 'integer' }, description: "The attachment's id, as `detail` gives it.",
        },
        {
          name: 'name', in: 'path', required: false, schema: { type: 'string' }, description: 'The filename, for the sake of what downloads it.',
        },
      ],
      get: {
        operationId: 'jiraAttachment',
        summary:     "One Jira attachment's bytes.",
        description: 'The reporter\'s screenshots, HARs and logs. Fetched through here with the token (external-services-api holds it), because Jira wants a bearer token and a browser has no way to attach one to an <img>. 503 while external-services-api is not answering.',
        responses:   { 200: { description: 'The file.' } },
      },
    },
    '/my-work/jira/queue': {
      get: {
        operationId: 'jiraQueue',
        summary:     'The SURE bugs the UI team owns, by the team\'s saved filters.',
        description: '`myself` and one search per filter (New, To Review, Waiting for Reporter, To Do, All), held a minute and shared; `?fresh=1` reads them again now. `configured` is false when there is no Jira token or Jira refused it; a filter that fails carries its own `error`. 503 while external-services-api is not answering. Watchable.',
        responses:   { 200: { description: '`{ login, dashboardUrl, configured, categories: [{ id, label, filterId, hint, action, needsProject, url, total, bugs, error? }] }`.' } },
      },
    },
    '/my-work/jira/changes': {
      get: {
        operationId: 'jiraChanges',
        summary:     'Every write made to Jira from here, newest first.',
        description: "What was done during a rotation, which Jira's own per-issue history cannot answer. `?days=` bounds it.",
        responses:   { 200: { description: 'The log.' } },
      },
      delete: {
        operationId: 'clearJiraChanges',
        summary:     'Start a fresh rotation.',
        description: 'Clears only what was recorded here. Nothing in Jira is undone.',
        responses:   { 200: { description: 'How many lines were cleared.' } },
      },
    },
    '/my-work/dependabot': {
      parameters: [{
        name: 'repo', in: 'query', schema: { type: 'string' },
      }],
      get: {
        operationId: 'dependabotPrs',
        summary: 'The open Dependabot pull requests.',
        responses: { 200: { description: 'The pull requests.' } },
      },
    },
    '/my-work/dependabot/pr/{num}/review-context': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' },
      }, {
        name: 'repo', in: 'query', schema: { type: 'string' },
      }],
      get: {
        operationId: 'dependabotContext',
        summary:     'What is needed to judge one Dependabot bump: the versions, the changelog and what depends on it.',
        responses:   { 200: { description: 'The context.' } },
      },
    },
    '/my-work/dependabot/reviews': {
      get: {
        operationId: 'dependabotReviews',
        summary:     'Every verdict recorded against a Dependabot PR, by number.',
        responses:   { 200: { description: '{ reviews }' } },
      },
    },
    '/my-work/dependabot/reviews/{num}': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' },
      }],
      put: {
        operationId: 'saveDependabotReview',
        summary:     'Record a verdict on one Dependabot PR.',
        responses:   { 200: { description: 'The verdict as stored.' } },
      },
      delete: {
        operationId: 'dropDependabotReview',
        summary:     'Forget the verdict, so the PR is judged again.',
        responses:   { 200: { description: '{ ok }' } },
      },
    },
    '/workspace/{name}/media/file': {
      parameters: [{
        name: 'name', in: 'path', required: true, schema: { type: 'string' }, description: 'A workspace, or `set/<name>` for the artifacts kept from a deleted one.',
      }, {
        name: 'path', in: 'query', required: true, schema: { type: 'string' }, description: 'A path as the listing gives it.',
      }],
      get: {
        operationId: 'artifactFile',
        summary:     'One artifact, as itself.',
        description: 'Served with its own content type and with `Range` honoured, so a recording can be scrubbed rather than downloaded whole. This is the URL the listing is turned into; it is given a path of its own here because a route described only inside another route\'s prose is a route nothing can be written against.',
        responses:   { 200: { description: 'The file.' }, 206: { description: 'The range asked for.' }, 404: { description: 'No such file.' } },
      },
    },
    '/share/{workspace}/{name}.tar.gz': {
      parameters: [{
        name: 'workspace', in: 'path', required: true, schema: { type: 'string' },
      }, {
        name: 'name', in: 'path', required: true, schema: { type: 'string' },
      }],
      get: {
        operationId: 'shareTarball',
        summary:     'A workspace share, as a tarball.',
        responses:   { 200: { description: 'The archive.' }, 404: { description: 'No such share.' } },
      },
    },
    '/workspace/{name}/media': {
      parameters: [{
        name: 'name', in: 'path', required: true, schema: { type: 'string' },
      }],
      get: {
        operationId: 'listArtifacts',
        summary:     "Everything under a workspace's artifacts directory, newest first.",
        description: "What an agent left behind: recordings, screenshots, logs, reports. `?media=1` returns only the images and videos, which is what the review panel asks for. `?groups=<n>` answers with the directory as a directory instead - `{ groups: [{ dir, count, size, mtimeMs, files }], total, truncated }`, one group per top-level directory (`dir: ''` for the loose files) carrying its newest n files - and `?dir=<name>&offset=&limit=` with one group a page at a time, `{ files, count }`. One file is fetched from the same path plus `/file?path=<its path>`, and a `Range` is honoured.",
        responses:   { 200: { description: '{ files: [{ path, name, type, size, mtimeMs }] }' } },
      },
    },
  },
};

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
  const data = { [ACTIONS_KEY]: JSON.stringify(doc) };

  try {
    await k8s(`/api/v1/namespaces/${ NAMESPACE }/configmaps/${ ACTIONS_MAP }`, { method: 'PATCH', body: JSON.stringify({ data }) });
  } catch (e) {
    if (e.status !== 404) {
      throw e;
    }
    await k8s(`/api/v1/namespaces/${ NAMESPACE }/configmaps`, {
      method: 'POST',
      body:   JSON.stringify({
        apiVersion: 'v1', kind: 'ConfigMap', metadata: { namespace: NAMESPACE, name: ACTIONS_MAP, labels: { 'dev.rancher.io/kind': 'actions' } }, data,
      }),
    });
  }
}

/** The person's words for a shipped prompt dev-api sends itself, when they edited it and kept it a prompt; else ''. */
async function actionsEditedBody(id) {
  const edit = (await actionsDocRead().catch(() => ({})))?.edited?.[id];

  return edit && typeof edit.body === 'string' && edit.body.trim() && (!edit.kind || edit.kind === 'prompt') ? edit.body : '';
}

async function writeConfigValue(key, value) {
  const p = `/api/v1/namespaces/${ NAMESPACE }/configmaps/${ SKILLS_MAP }`;

  try {
    await k8s(p, { method: 'PATCH', body: JSON.stringify({ data: { [key]: value } }) });
  } catch (e) {
    if (e.status !== 404 || value === null) {
      throw e;
    }
    await k8s(`/api/v1/namespaces/${ NAMESPACE }/configmaps`, {
      method: 'POST',
      body:   JSON.stringify({
        apiVersion: 'v1', kind: 'ConfigMap', metadata: { namespace: NAMESPACE, name: SKILLS_MAP, labels: { 'dev.rancher.io/kind': 'skills' } }, data: { [key]: value },
      }),
    });
  }
}

async function writeSkillOverride(name, content, path = 'SKILL.md') {
  const p = `/api/v1/namespaces/${ NAMESPACE }/configmaps/${ SKILLS_MAP }`;
  const data = { [overrideKey(name, path)]: content };

  try {
    await k8s(p, { method: 'PATCH', body: JSON.stringify({ data }) });
  } catch (e) {
    if (e.status !== 404) {
      throw e;
    }
    await k8s(`/api/v1/namespaces/${ NAMESPACE }/configmaps`, {
      method: 'POST',
      body:   JSON.stringify({
        apiVersion: 'v1', kind: 'ConfigMap', metadata: { namespace: NAMESPACE, name: SKILLS_MAP, labels: { 'dev.rancher.io/kind': 'skills' } }, data,
      }),
    });
  }
}

/** The file committed to the skills repository, on the branch every workspace is laid out from. */
async function commitSkill(name, content, message, path = 'SKILL.md') {
  const filePath = `${ AI_SKILLS_ROOT }/.claude/skills/${ name }/${ path }`;
  let sha = '';

  aiSkillsRepoOrRefuse();

  try {
    const current = await ghRest('GET', `/repos/${ aiSkillsRepo() }/contents/${ filePath }?ref=${ encodeURIComponent(AI_SKILLS_REF) }`);

    sha = current.sha || '';
    if (Buffer.from(current.content || '', 'base64').toString('utf8') === content) {
      return { committed: false, url: current.html_url || '' };
    }
  } catch (e) {
    if (e.status !== 502 || !/-> 404/.test(e.message)) {
      throw e;
    }
  }
  const result = await ghRest('PUT', `/repos/${ aiSkillsRepo() }/contents/${ filePath }`, {
    message: message || `Skill ${ name }: ${ path === 'SKILL.md' ? 'updated' : `${ path } updated` } from Workbench`,
    content: Buffer.from(content, 'utf8').toString('base64'),
    branch:  AI_SKILLS_REF,
    ...(sha ? { sha } : {}),
  });

  return { committed: true, url: result.commit?.html_url || result.content?.html_url || '' };
}

/**
 * Save one file of a skill: the override for every workspace, and - when asked - the commit to
 * the repo. Saving the shipped text back drops the override rather than keeping a copy of it.
 *
 * `path` is SKILL.md unless something says otherwise, which is what keeps every caller written
 * before a skill had more than prose in it working unchanged.
 */
async function saveSkill(name, body) {
  if (!SKILL_NAME.test(name)) {
    throw failure(400, 'Not a skill name.');
  }
  const path = String(body?.path || 'SKILL.md');

  if (path !== 'SKILL.md' && !SKILL_FILE.test(path)) {
    throw failure(400, `${ path } is not a file of a skill.`);
  }
  const content = String(body?.content || '');

  if (!content.trim()) {
    throw failure(400, `${ path === 'SKILL.md' ? 'The skill' : path } is empty.`);
  }
  const key = `skills/${ name }/${ path }`;
  const baked = (await aiSkillsFiles()).files[key] || '';

  if (content === baked) {
    await dropSkillOverride(name, path);
  } else {
    await writeSkillOverride(name, content, path);
  }
  const commit = body?.commit ? await commitSkill(name, content, String(body?.message || ''), path) : null;

  // Committed, the repository has the text, so the override is a copy of it: pull the new commit
  // and let the override go, or the page keeps calling a committed skill "edited".
  if (commit) {
    const fresh = await aiSkillsFiles(true).catch(() => null);

    if (fresh?.files[key] === content) {
      await dropSkillOverride(name, path);
    }
  }

  const { skills, files } = await skillOverrides();

  return {
    ok:         true,
    overridden: path === 'SKILL.md' ? name in skills : `${ name }/${ path }` in files,
    commit,
    version:    await seedVersion(),
  };
}

async function dropSkillOverride(name, path = 'SKILL.md') {
  try {
    await k8s(`/api/v1/namespaces/${ NAMESPACE }/configmaps/${ SKILLS_MAP }`, { method: 'PATCH', body: JSON.stringify({ data: { [overrideKey(name, path)]: null } }) });
  } catch (e) {
    if (e.status !== 404) {
      throw e;
    }
  }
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
 * Uploads already done, so submitting a review twice does not send the bytes again.
 *
 * Keyed by what makes a file that file - its path, size and mtime - rather than by the comment
 * it hangs off, because the same recording is routinely attached to more than one comment.
 */
const uploadCache = new Map();

/**
 * Chromium's CDP refuses a Host header that is not localhost or an IP: its anti DNS-rebinding
 * guard. The shared browser is reached by service name across the cluster, so resolve it first.
 */
async function cdpBase() {
  const parsed = new URL(GITHUB_BROWSER_CDP);

  if (parsed.hostname !== 'localhost' && !/^[0-9.]+$/.test(parsed.hostname)) {
    const { lookup } = await import('node:dns/promises');

    parsed.hostname = (await lookup(parsed.hostname)).address;
  }

  return parsed.origin;
}

/**
 * Whether the shared browser is signed in to GitHub, asked without loading a page.
 *
 * The only thing that knew was the upload itself: it opens the pull request, waits sixty
 * seconds for GitHub's uploader to appear, and calls its absence a signed-out browser. True,
 * and far too late - by then a person has been through the submit dialog, and the answer comes
 * back as "nothing was submitted" after a minute per image.
 *
 * Cookies answer it in one call and no navigation. GitHub sets `logged_in=yes` on a signed-in
 * browser and `user_session` with it; either alone is enough to be worth trying, and neither
 * present is a browser that will not be able to upload. `Storage.getCookies` on the browser
 * target reads the whole jar, so nothing has to be open on github.com for this to work.
 *
 * Deliberately not a verdict on whether the session is still VALID - an expired cookie is still
 * a cookie. It is the cheap, certain half: a definite no before the work starts, rather than a
 * promise of yes.
 */
async function githubBrowserSession() {
  const base = await cdpBase();
  const info = await fetch(`${ base }/json/version`, { signal: AbortSignal.timeout(5000) })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);

  if (!info?.webSocketDebuggerUrl) {
    return { signedIn: false, reachable: false, detail: 'The shared browser is not answering.' };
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
      detail:    signedIn ? '' : 'The shared browser is signed out of github.com. Sign in when Workbench asks; recordings are uploaded through its session.',
    };
  } catch (e) {
    return { signedIn: false, reachable: true, detail: `The shared browser could not be asked: ${ e?.message || e }` };
  } finally {
    session.close?.();
  }
}

/**
 * Sign the shared browser out of github.com, for everyone on this Rancher (onboarding P3, decision D5): its
 * session cookies in the default context are set to have expired, which the browser drops. Workspaces' own
 * contexts keep the copy they were given until they are closed. GitHub's session list keeps the session until
 * the person ends it there, which is why the page links github.com/settings/sessions.
 */
async function githubBrowserSignOut() {
  const base = await cdpBase();
  const info = await fetch(`${ base }/json/version`, { signal: AbortSignal.timeout(5000) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);

  if (!info?.webSocketDebuggerUrl) {
    throw failure(503, 'The shared browser is not answering.');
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
 * The shared browser's GitHub sign-in, asked for. When an agent finds the browser signed out - an evidence
 * upload that met GitHub's visitor page, or `tools github` - it is written down here, as the VPN's login
 * is (vpnRequest), and every Dev page shows the person a prompt to sign in until the browser is signed in
 * again: an upload that fails into a transcript nobody is reading waits for nobody. Asks are kept in a
 * ConfigMap so a restart or a second dev-api has them, and forgotten after a while or once it is signed in.
 */
const GITHUB_SIGNIN_DOC = 'dev-github-signin';
const GITHUB_SIGNIN_KEY = 'signin.json';
const GITHUB_SIGNIN_ASK_MS = 12 * 60 * 60_000;
const githubSigninHeld = heldFor(5 * 60_000, () => readDoc(GITHUB_SIGNIN_DOC, GITHUB_SIGNIN_KEY));

async function githubSigninAsks() {
  const doc = (await githubSigninHeld.get().catch(() => null)) || {};

  return (Array.isArray(doc.asks) ? doc.asks : []).filter((a) => Date.now() - (Date.parse(a.at) || 0) < GITHUB_SIGNIN_ASK_MS);
}

/** Write the asks, keep them, and tell the pages watching /github/signin. */
async function githubSigninWrite(asks) {
  await writeDoc(GITHUB_SIGNIN_DOC, GITHUB_SIGNIN_KEY, { asks });
  githubSigninHeld.put({ asks });
  hubPublish((p) => p === '/github/signin');
}

/** Ask the person to sign the shared browser in to GitHub: one ask per asker, the newest kept. */
async function githubSigninAsk(who, reason = '') {
  const asks = await githubSigninAsks();

  await githubSigninWrite([...asks.filter((a) => a.who !== who), { who, reason: String(reason || '').slice(0, 200), at: new Date().toISOString() }]);
}

/** GET /github/signin: whether the shared browser is signed in, and who is waiting for it to be. Signed in, the asks go. */
async function githubSigninStatus() {
  const [session, asks] = await Promise.all([githubBrowserSession(), githubSigninAsks()]);

  if (session.signedIn && asks.length) {
    await githubSigninWrite([]).catch(() => {});

    return { ...session, asks: [] };
  }

  return { ...session, asks };
}

/**
 * Whether the shared browser is really signed in to GitHub: github.com loaded in its default context, and the
 * login GitHub says it is serving ('' for nobody; null when the page could not be read). The cookies alone
 * cannot tell a session GitHub has ended from a live one, and since every workspace browses in a context of
 * its own, their page loads no longer bring the default context's cookies up to date; this one does.
 */
async function githubSessionVerify() {
  const base = await cdpBase();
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

/** POST /github/signin/request: an agent that needs the browser signed in, waiting up to ?wait= seconds for it. */
async function githubSigninRequest(req, body = {}, waitSeconds = 0) {
  const caller = await callerOf(req);
  const who = caller.workspace || String(body.from || '').slice(0, 80) || 'something on the cluster';
  // An agent found GitHub signed out in its own context: whether the browser's session really is, asked of
  // GitHub, and if it is not, the workspaces' contexts given the session that stands.
  const user = await githubSessionVerify().catch(() => null);

  if (user || (user === null && (await githubBrowserSession()).signedIn)) {
    await browserContextsGithubSync().catch(() => {});

    return { signedIn: true, note: 'The shared browser is signed in to GitHub: uploads go up as the person.' };
  }
  await githubSigninAsk(who, body.reason);
  const until = Date.now() + Math.min(Math.max(Number(waitSeconds) || 0, 0), 600) * 1000;

  while (Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    if ((await githubBrowserSession()).signedIn) {
      await githubSigninWrite([]).catch(() => {});

      return { signedIn: true, note: 'The person signed in: the shared browser is signed in to GitHub again.' };
    }
  }

  return { signedIn: false, waiting: true, note: 'The shared browser is signed out of GitHub. The person has been asked to sign in on the dashboard; ask again (or pass ?wait=) once they have.' };
}

/** Who an upload is for, from where its file is: a workspace's tree, else an upload. */
function githubSigninWho(file) {
  return (/\/workspaces\/([a-z0-9][a-z0-9-]*)\//.exec(String(file || '')) || [])[1] || 'an evidence upload';
}

/*
 * Signing the shared browser in from the prompt: the username and password, then the code, typed into
 * GitHub's own form by github-login.mjs in a context of its own. A sign-in GitHub accepted is copied into
 * the default context there, and here into every workspace's context, and the asks are cleared, which
 * closes the prompt on every page. One at a time, held by the process that serves writes (every POST
 * is passed to the lease holder), so the code reaches the attempt the password started.
 */
const githubLogin = githubLoginDriver({
  base:       cdpBase,
  connect:    cdpSession,
  onSignedIn: async() => {
    await browserContextsGithubSync().catch((e) => console.error('[dev-api] copying the GitHub sign-in into the workspaces\' browser contexts failed:', e.message || e));
    await githubSigninWrite([]).catch(() => {});
  },
});

// ---------------------------------------------------------------------------
// A browser context per workspace (browser-contexts.mjs says why). Filed in a ConfigMap by workspace, so a
// restart of dev-api finds them again; a context the browser no longer has (it restarted) is made again on
// the next ask. Each ask copies the person's GitHub session in when the context's is not the same one.

const BROWSER_CONTEXTS_DOC = 'dev-browser-contexts';
const BROWSER_CONTEXTS_KEY = 'contexts.json';
const browserContextsHeld = heldFor(5 * 60_000, () => readDoc(BROWSER_CONTEXTS_DOC, BROWSER_CONTEXTS_KEY));
/** One ask per workspace at a time: two agents of one review asking at once must not make two contexts. */
const browserContextAsks = new Map();
/** When each of the default context's tabs was first seen, for the sweep (browserContextsSweepPlan). */
let browserTabsFirstSeen = {};

async function browserContextRecords() {
  const doc = (await browserContextsHeld.get().catch(() => null)) || {};

  return doc.contexts && typeof doc.contexts === 'object' ? doc.contexts : {};
}

async function browserContextsWrite(contexts) {
  await writeDoc(BROWSER_CONTEXTS_DOC, BROWSER_CONTEXTS_KEY, { contexts });
  browserContextsHeld.put({ contexts });
  hubPublish((p) => p === '/browser/contexts');
}

/** A CDP session on the shared browser itself (not a tab), or a 503 saying it is not answering. */
async function browserSession() {
  const base = await cdpBase();
  const info = await fetch(`${ base }/json/version`, { signal: AbortSignal.timeout(5000) })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);

  if (!info?.webSocketDebuggerUrl) {
    throw Object.assign(new Error('The shared browser is not answering.'), { status: 503 });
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
 * POST /browser/contexts/{workspace}[/{agent}]: the workspace's context, or one of its agents' own, made if it
 * has none (or the browser lost it), its GitHub session brought up to date, and its last use written down.
 * What every browser script in a workspace asks first (cdp.mjs's workspaceContext), so a context is in use for
 * as long as scripts are. An agent's is started with its workspace's cookies, so it is signed in as that is.
 */
async function browserContextFor(req, workspace, agent = '') {
  if (!BROWSER_CONTEXT_NAME.test(workspace)) {
    throw Object.assign(new Error(`${ workspace } is not a workspace's name.`), { status: 400 });
  }
  if (agent && !BROWSER_AGENT_NAME.test(agent)) {
    throw Object.assign(new Error(`${ agent } is not an agent's label: a-z, 0-9 and -, 40 at most.`), { status: 400 });
  }
  const caller = await callerOf(req);

  if (caller.workspace && caller.workspace !== workspace) {
    throw Object.assign(new Error(`A workspace uses its own browser context: ${ caller.workspace } asked for ${ workspace }'s.`), { status: 403 });
  }
  const key = agent ? `${ workspace }/${ agent }` : workspace;
  // One ask at a time for the workspace and all its agents: an agent's context is started from the workspace's.
  const before = browserContextAsks.get(workspace) || Promise.resolve();
  const ask = before.catch(() => {}).then(() => browserContextEnsure(key, agent ? workspace : ''));

  browserContextAsks.set(workspace, ask);
  try {
    return { ...(await ask), workspace, agent };
  } finally {
    if (browserContextAsks.get(workspace) === ask) {
      browserContextAsks.delete(workspace);
    }
  }
}

async function browserContextEnsure(workspace, startFrom = '') {
  const session = await browserSession();

  try {
    const records = await browserContextRecords();
    const { browserContextIds = [] } = await session.send('Target.getBrowserContexts');
    const now = new Date().toISOString();
    let record = records[workspace];
    const made = !record || !browserContextIds.includes(record.id);

    if (made) {
      const { browserContextId } = await session.send('Target.createBrowserContext', {});

      record = { id: browserContextId, created: now, used: now };
      // An agent's context begins as its workspace's is: the Rancher it signed in to, and the rest.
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
      await browserContextsWrite({ ...(await browserContextRecords()), [workspace]: record });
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

/** GET /browser/contexts: each workspace's context and its tabs, the contexts nobody filed, and the default context's tabs. */
async function browserContextsList() {
  const records = await browserContextRecords();
  let session = null;

  try {
    session = await browserSession();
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

/** DELETE /browser/contexts/{workspace}[/{agent}]: its context disposed, every tab in it closed, and forgotten. */
async function browserContextClose(workspace) {
  const records = await browserContextRecords();
  const record = records[workspace];

  if (!record) {
    return { closed: false, note: `${ workspace } has no browser context.` };
  }
  const session = await browserSession();

  try {
    await browserKeepWindow(session);
    await session.send('Target.disposeBrowserContext', { browserContextId: record.id }).catch(() => {});
  } finally {
    session.close();
  }
  const { [workspace]: gone, ...rest } = await browserContextRecords();

  await browserContextsWrite(rest);

  return { closed: true };
}

/** DELETE /browser/tabs/{targetId}: one tab, whoever's it is. */
async function browserTabClose(targetId) {
  if (!BROWSER_TARGET_ID.test(targetId)) {
    throw Object.assign(new Error(`${ targetId } is not a tab's id.`), { status: 400 });
  }
  const session = await browserSession();

  try {
    await browserKeepWindow(session, [targetId]);
    await session.send('Target.closeTarget', { targetId });
  } finally {
    session.close();
  }
  hubPublish((p) => p === '/browser/contexts');

  return { closed: true };
}

/** After a sign-in: the new session into every workspace's context. */
async function browserContextsGithubSync() {
  const records = await browserContextRecords();
  const session = await browserSession();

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
  const records = await browserContextRecords();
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

      await browserContextsWrite(Object.fromEntries(Object.entries(await browserContextRecords()).filter(([workspace]) => !gone.has(workspace))));
    }
    if (plan.dispose.length || plan.closeTabs.length) {
      console.log(`[dev-api] browser sweep: closed ${ plan.dispose.length } idle workspace context(s) (${ plan.dispose.join(', ') || 'none' }) and ${ plan.closeTabs.length } stray tab(s)`);
      hubPublish((p) => p === '/browser/contexts');
    }
  } finally {
    session.close();
  }
}

/** One CDP session on one target: send a command, wait for its id to come back. */
function cdpSession(wsUrl) {
  const socket = new WebSocket(wsUrl);
  const pending = new Map();
  let seq = 0;

  const ready = new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', () => reject(new Error('The shared GitHub browser refused a CDP connection.')), { once: true });
  });

  const listeners = new Map();

  socket.addEventListener('message', (event) => {
    let msg;

    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }
    const waiter = msg.id && pending.get(msg.id);

    if (waiter) {
      pending.delete(msg.id);
      msg.error ? waiter.reject(new Error(msg.error.message || 'CDP error')) : waiter.resolve(msg.result);

      return;
    }
    // An event rather than a reply: whoever asked for this method hears it.
    for (const fn of listeners.get(msg.method) || []) {
      try {
        fn(msg.params || {});
      } catch { /* a listener's own fault, not the socket's */ }
    }
  });

  return {
    /** Hear a CDP event - `Network.responseReceived` and friends. */
    on(method, fn) {
      listeners.set(method, [...(listeners.get(method) || []), fn]);
    },
    async send(method, params = {}) {
      await ready;
      const id = ++seq;

      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        socket.send(JSON.stringify({ id, method, params }));
        setTimeout(() => {
          if (pending.delete(id)) {
            reject(new Error(`${ method } timed out against the shared GitHub browser.`));
          }
        }, 120_000);
      });
    },
    close() {
      try {
        socket.close();
      } catch { /* already gone */ }
    },
  };
}

/** Evaluate an async function in the page and return its value, surfacing a thrown Error. */
async function evaluate(session, fn, arg) {
  const result = await session.send('Runtime.evaluate', {
    expression:    `(${ fn.toString() })(${ JSON.stringify(arg) })`,
    awaitPromise:  true,
    returnByValue: true,
  });

  if (result.exceptionDetails) {
    const thrown = result.exceptionDetails.exception;

    throw new Error(thrown?.description || thrown?.value || result.exceptionDetails.text || 'The page threw.');
  }

  return result.result?.value;
}

/**
 * The page-side half. Runs in the shared browser on a PR page, where the classic comment box has
 * rendered the one CSRF token `/upload/policies/assets` accepts - the generic per-form
 * `authenticity_token` is rejected with an HTML error page, which is why this asks for
 * `input.js-data-upload-policy-url-csrf` by name.
 */
const UPLOAD_IN_PAGE = async({ b64, name, ct }) => {
  const token = document.querySelector('input.js-data-upload-policy-url-csrf')?.value;

  if (!token) {
    throw new Error('no js-data-upload-policy-url-csrf token on the page - is the shared browser signed in to GitHub?');
  }

  const repoId = document.querySelector('file-attachment[data-upload-repository-id]')?.getAttribute('data-upload-repository-id')
    || document.querySelector('meta[name="octolytics-dimension-repository_id"]')?.content;
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const polForm = new FormData();

  polForm.append('name', name);
  polForm.append('size', String(bytes.length));
  polForm.append('content_type', ct);
  polForm.append('repository_id', String(repoId));
  polForm.append('authenticity_token', token);

  const polResp = await fetch('/upload/policies/assets', { method: 'POST', headers: { Accept: 'application/json' }, body: polForm });

  if (!polResp.ok) {
    throw new Error(`policy ${ polResp.status }: ${ (await polResp.text()).slice(0, 300) }`);
  }
  const pol = await polResp.json();
  const form = new FormData();

  for (const [k, v] of Object.entries(pol.form)) {
    form.append(k, String(v));
  }
  form.append('file', new Blob([bytes], { type: ct }), name);

  const upResp = await fetch(pol.upload_url, { method: 'POST', body: form, mode: 'cors' });

  if (!upResp.ok) {
    throw new Error(`upload ${ upResp.status }: ${ (await upResp.text()).slice(0, 200) }`);
  }

  // Without the confirm the asset stays unconfirmed and its href 404s later, once the comment
  // carrying it is already public.
  if (pol.asset_upload_url) {
    const body = new FormData();

    body.append('authenticity_token', pol.asset_upload_authenticity_token);

    const confirm = await fetch(pol.asset_upload_url, { method: 'PUT', headers: { Accept: 'application/json' }, body });

    if (!confirm.ok) {
      throw new Error(`confirm ${ confirm.status }`);
    }
  }

  return pol.asset.href;
};

const assetCache = new Map();

const ASSET_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/**
 * One attachment OUT of `user-attachments`.
 *
 * On a public repository the asset is a redirect to a signed S3 URL that anyone may follow, so
 * this pod fetches it itself - as a browser, since GitHub answers 404 to a bare client. What
 * that cannot reach (a private repository, an asset only a session may see) falls back to the
 * shared signed-in browser, the same one the upload uses; there the bytes come back over CDP,
 * so only small ones (8 MB) - a big recording is meant to be opened on GitHub.
 */
async function fetchGithubAsset(assetUrl) {
  const kept = assetCache.get(assetUrl);

  if (kept && Date.now() - kept.at < 10 * 60_000) {
    return kept.value;
  }

  try {
    const direct = await fetch(assetUrl, {
      redirect: 'follow',
      headers:  { 'user-agent': ASSET_UA, accept: 'image/avif,image/webp,image/*,video/*,*/*' },
    });
    const type = direct.headers.get('content-type') || '';

    // A 404 comes back as GitHub's own HTML page, which is not the attachment.
    if (direct.ok && !/text\/html/.test(type)) {
      const value = { type: type || 'application/octet-stream', body: Buffer.from(await direct.arrayBuffer()) };

      assetCache.set(assetUrl, { at: Date.now(), value });

      return value;
    }
    await direct.body?.cancel?.();
  } catch { /* the browser below is the other way */ }

  const base = await cdpBase();
  const opened = await fetch(`${ base }/json/new?${ encodeURIComponent('https://github.com/') }`, { method: 'PUT' })
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`the shared GitHub browser would not open a tab (${ r.status })`))));
  const session = cdpSession(opened.webSocketDebuggerUrl);

  try {
    // The page cannot fetch it: the asset redirects to a signed URL on another origin that
    // sends no CORS headers, so a page-side `fetch` fails whatever its credentials. The
    // browser's own network has no such rule - so the tab is navigated to the asset and the
    // response body is read out of the network log, redirects and cookies included.
    await session.send('Network.enable');
    await session.send('Page.enable');

    let main = '';
    let status = 0;
    let type = '';
    let landed = '';
    const finished = new Promise((resolve) => {
      session.on('Network.responseReceived', (p) => {
        if (p.type === 'Document' || p.requestId === main) {
          main = p.requestId;
          status = p.response?.status || 0;
          type = p.response?.mimeType || '';
          landed = p.response?.url || '';
          // A recording never finishes loading here: Chrome plays it in a media document, which drops this
          // request and asks for the file again in ranges, so neither event below comes for it, and every
          // recording GitHub serves only to a signed-in browser (a drafted reply's, not posted yet) waited out
          // the minute and failed. Where it landed is a signed address, read below without the browser.
          if (status < 400 && /^(video|audio)\//.test(type)) {
            resolve(-3);
          }
        }
      });
      session.on('Network.loadingFinished', (p) => {
        if (p.requestId === main) {
          resolve(p.encodedDataLength || 0);
        }
      });
      session.on('Network.loadingFailed', (p) => {
        if (p.requestId === main) {
          resolve(-1);
        }
      });
      setTimeout(() => resolve(-2), 60_000);
    });

    await session.send('Page.navigate', { url: assetUrl });
    const size = await finished;

    if (size === -2) {
      throw failure(504, 'the shared browser did not finish loading the attachment');
    }
    if (size === -1 || (status && status >= 400)) {
      throw failure(502, `GitHub asset -> ${ status || 'load failed' }`);
    }
    if (size === -3) {
      const signed = await fetch(landed, { headers: { 'user-agent': ASSET_UA } });
      const length = Number(signed.headers.get('content-length')) || 0;

      if (!signed.ok) {
        await signed.body?.cancel?.();
        throw failure(502, `GitHub asset -> ${ signed.status }`);
      }
      if (length > 8 * 1024 * 1024) {
        await signed.body?.cancel?.();
      }
      const value = length > 8 * 1024 * 1024 ? { type, body: null, tooBig: length } : { type, body: Buffer.from(await signed.arrayBuffer()) };

      assetCache.set(assetUrl, { at: Date.now(), value });

      return value;
    }
    if (size > 8 * 1024 * 1024) {
      const value = { type, body: null, tooBig: size };

      assetCache.set(assetUrl, { at: Date.now(), value });

      return value;
    }
    const got = await session.send('Network.getResponseBody', { requestId: main });
    const value = { type, body: Buffer.from(got.body || '', got.base64Encoded ? 'base64' : 'utf8') };

    assetCache.set(assetUrl, { at: Date.now(), value });

    return value;
  } finally {
    session.close();
    await fetch(`${ base }/json/close/${ opened.id }`).catch(() => {});
  }
}

/**
 * One file to `user-attachments`, through the shared browser, as the `user-attachments` href.
 *
 * `hostUrl` is any page of the repo that still renders the classic uploader - the PR's own page.
 * The viewport is forced because the shared browser's display can be 1x1 when nobody is watching
 * it, and GitHub then serves a mobile layout with no uploader at all.
 */
async function uploadToGithub(file, hostUrl) {
  const stat = fs.statSync(file);
  const key = `${ file }:${ stat.size }:${ stat.mtimeMs }`;

  if (uploadCache.has(key)) {
    return { href: uploadCache.get(key), cached: true };
  }

  const name = path.basename(file);
  const ct = UPLOAD_TYPES[extOf(file)];

  if (!ct) {
    throw new Error(`${ name } is not an image or a recording, so it cannot be uploaded.`);
  }

  const base = await cdpBase();
  const opened = await fetch(`${ base }/json/new?${ encodeURIComponent(hostUrl) }`, { method: 'PUT' })
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`the shared GitHub browser would not open a tab (${ r.status })`))));
  const session = cdpSession(opened.webSocketDebuggerUrl);

  try {
    await session.send('Page.enable');
    await session.send('Runtime.enable');
    await session.send('Emulation.setDeviceMetricsOverride', {
      width: 1280, height: 800, deviceScaleFactor: 1, mobile: false,
    });
    // Opening the tab already navigated it; this is the wait for the uploader to exist, which is
    // also the wait for the login to be there.
    const deadline = Date.now() + 60_000;

    for (;;) {
      const page = await evaluate(session, () => ({
        ready:     !!document.querySelector('input.js-data-upload-policy-url-csrf'),
        loaded:    location.hostname === 'github.com' && document.readyState === 'complete',
        signedOut: !document.querySelector('meta[name="user-login"]')?.content,
      }));

      if (page.ready) {
        break;
      }
      /*
       * Signed out says so as soon as the page is in, rather than after the minute's wait.
       *
       * GitHub names the person it is serving in `meta[name="user-login"]`, empty for nobody. A pull
       * request is public, so signed out it renders the visitor's page - marketing header, no comment
       * box, no sign-in form - and the check below for a form missed it: on 2026-11-18 a review would
       * not submit because the shared browser had lost its session, and this said it was signed in.
       */
      if (page.loaded && page.signedOut) {
        await githubSigninAsk(githubSigninWho(file), `uploading ${ name }`).catch(() => {});
        throw new Error(`The shared GitHub browser is signed out of GitHub, so ${ name } could not be uploaded and nothing was submitted. Open it from the Tools page (Open the GitHub browser), sign in, and submit again.`);
      }
      if (Date.now() > deadline) {
        /*
         * What the page actually was, rather than a guess at why.
         *
         * This used to say "the shared browser is probably signed out of GitHub - sign in",
         * and when it was wrong it was expensively wrong: it sent somebody to sign in to a
         * browser that was already signed in as themselves, and said nothing about the page it
         * had been looking at for a minute. One guess, stated as the likely cause, with none of
         * the evidence that would have ruled it out.
         *
         * So the tab is asked what it is showing. The title, the address it ended on (a
         * redirect to /login is the signed-out case saying so itself), and whether a sign-in
         * form is on the page - which separates "not signed in" from "signed in, and this page
         * has no uploader" without anybody having to guess between them.
         */
        const seen = await evaluate(session, () => ({
          title: document.title,
          url:   location.href,
          login: !!document.querySelector('form[action^="/session"], input[name="login"]'),
          notFound: /404|not found/i.test(document.title),
        })).catch(() => null);
        const where = seen ? `it ended on ${ seen.url } ("${ seen.title }")` : 'and the page could not be read';

        if (seen?.login) {
          await githubSigninAsk(githubSigninWho(file), `uploading ${ name }`).catch(() => {});
        }
        const why = !seen ? ''
          : seen.login ? ' That is a sign-in page: the shared browser is signed out of GitHub, so open it from the Tools page (Open the GitHub browser) and sign in.'
            : seen.notFound ? ' That is a 404: the pull request is not where this looked for it, which usually means the workspace is pointed at the wrong repository.'
              : ' The browser is signed in and the page loaded, so this is a page GitHub no longer gives the classic uploader - the upload needs another way in.';

        throw new Error(`GitHub's uploader never appeared on ${ hostUrl } after 60s - ${ where }.${ why }`);
      }
      await new Promise((r) => setTimeout(r, 1000));
    }

    const href = await evaluate(session, UPLOAD_IN_PAGE, { b64: fs.readFileSync(file).toString('base64'), name, ct });

    if (!href) {
      throw new Error(`GitHub accepted ${ name } but returned no href.`);
    }
    uploadCache.set(key, href);

    return { href, cached: false };
  } finally {
    session.close();
    await fetch(`${ base }/json/close/${ opened.id }`).catch(() => null);
  }
}

function cleanAttachments(list) {
  if (!Array.isArray(list)) {
    return [];
  }

  return list
    .filter((a) => a && typeof a.path === 'string' && a.path.trim())
    .map((a) => ({ path: a.path.trim().slice(0, 400), caption: typeof a.caption === 'string' ? a.caption.slice(0, 400) : '' }));
}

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
 * read the topics through the service meanwhile, so a page is at most a floor behind.
 */
async function followGithub() {
  let retryMs = 0;
  let said = '';

  for (;;) {
    const opened = Date.now();
    // The events shadow (step B4c) takes each frame too, after the pages have been told.
    const why = await extServices.follow('/github/stream', (frame) => {
      githubFrame(frame);
      shadowFrame(frame);
    });
    const lasted = Date.now() - opened;

    retryMs = extServicesRetry(retryMs, lasted);
    // Said once per spell: a service that is down is one line, not one per attempt.
    if (why !== said || lasted >= 60_000) {
      console.log(`[dev-api] external-services-api's change stream ended after ${ Math.round(lasted / 1000) }s: ${ why }. Opening it again in ${ Math.round(retryMs / 1000) }s.`);
      said = why;
    }
    await new Promise((resolve) => setTimeout(resolve, retryMs));
  }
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
    await githubCall('/github/wanted', { method: 'PUT', owner: '', body: { items, watch } });
    Object.assign(githubFollow, {
      wantedText: text, wantedAt: Date.now(), wantedError: '', wantedItems: items.length,
    });
  } catch (e) {
    githubFollow.wantedError = String(e?.message || e).slice(0, 300);
  }
}

const githubWantedOnce = singleFlight(githubWanted);

function kickGithubWanted() {
  githubWantedOnce().catch((e) => console.error('[dev-api] saying who wants what to the GitHub store failed:', e.message || e));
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
    calls:       await githubCall(`/system/calls?minutes=${ minutes }`, { owner: '' }).catch((e) => ({ error: String(e?.message || e) })),
    // Since B3, the workspaces' credential requests it answered and refused: which workspace, as
    // whose, when. Never a token.
    credentials: await extServices.call('/system/credentials', { owner: '', what: 'credentials' }).catch((e) => ({ error: String(e?.message || e) })),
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
  return githubCall(`/github/dependabot/${ repo }`);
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
  const port = TOOL_PORTS[kind];
  const scheme = TOOL_SCHEMES[kind];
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
async function toolLogs(workspace, kind, tail = 60) {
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

async function toolState(workspace, kind) {
  if (kind === 'rancher-master') {
    return rancherMasterTool(workspace);
  }

  return kind === 'browser' ? browserTool(workspace) : podTool(workspace, kind);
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

/** Who holds a kind now: its namespaces that exist and are not already on their way out. */
async function toolHolders(kind) {
  const list = await k8s(`/api/v1/namespaces?labelSelector=${ encodeURIComponent(`${ LABEL_TOOL }=${ kind }`) }`);

  return (list.items || [])
    .filter((ns) => !ns.metadata?.deletionTimestamp)
    .map((ns) => ({ workspace: ns.metadata?.labels?.[LABEL_TOOL_OF] || '', expires: ns.metadata?.annotations?.[LEASE_ANNOTATION] || '' }));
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

  if (toolLimit(kind)) {
    return inToolTurn(kind, async() => {
      const refusal = toolSlotRefusal(kind, workspace, await toolHolders(kind));

      if (refusal) {
        throw failure(409, refusal);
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

async function renewTool(workspace, kind, minutes) {
  const lease = leaseUntil(minutes);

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

async function stopTool(workspace, kind) {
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
    const expires = Date.parse(ns.metadata?.annotations?.[LEASE_ANNOTATION] || '');
    const orphaned = !!owner && !live.has(owner);
    // The live build's lease never runs out (always on); a workspace deleted under it still takes it.
    const expired = kind !== LIVE_SLOT_KIND && Number.isFinite(expires) && expires < now;

    if (!orphaned && !expired) {
      continue;
    }

    await k8s(`/api/v1/namespaces/${ ns.metadata.name }`, { method: 'DELETE' })
      .then(() => console.log(`[dev-api] released the ${ kind } tool for ${ owner }: ${ orphaned ? 'its workspace is gone' : 'its lease ran out' }`))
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
        namespace: ns.metadata.name, workspace: ns.metadata?.labels?.[LABEL_TOOL_OF] || '', kind, port: TOOL_PORTS[kind] || 0, scheme: TOOL_SCHEMES[kind] || 'http',
      };
    }),
    // The shared browser is the standing owner's in phase 1, as the agent pod is (agentStandingOwner).
    browserOwner:     String(await agentStandingOwner().catch(() => '') || '').replace(/^dev-secrets-/, ''),
    apiserverSources: await networkPolicySources.learn(),
  };
}

const networkPolicyLoop = networkPolicyLoopFor({
  k8s,
  reach:  networkPolicyLoopReach({ fetch, root: ROOT, token: TOKEN }),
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

    if (step.act === 'make-workspace') {
      await workspaceRequest({
        name: LIVE_SLOT_WORKSPACE, repo: liveSlotRepos()[0], title: LIVE_SLOT_TITLE, role: 'other',
      }, null);
    } else if (step.act === 'move') {
      await stopTool(step.from, LIVE_SLOT_KIND);
    } else if (step.act === 'start') {
      await startTool(LIVE_SLOT_WORKSPACE, LIVE_SLOT_KIND, {}, null);
    }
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
  const refusal = releaseVerifyShipRefusal({
    workspace, local: small(path.join(tree, 'dashboard', '.git', 'config')), global: small(path.join(tree, '.home', '.gitconfig')), storeHas: !!(await secretFromStores('GIT_EMAIL').catch(() => '')),
  });

  if (refusal) {
    throw failure(409, refusal);
  }
  // And the shipper's own values this release reads, which the release before it carried in code.
  const store = {};

  for (const key of [...RELEASE_VERIFY_OWNER_KEYS, 'VPN_USERNAME', 'VPN_REMOTE']) {
    store[key] = !!(await secretFromStores(key).catch(() => ''));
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

/** The version pkg/dev-extension/package.json names at `ref`, from GitHub through external-services-api, as nobody in particular. */
async function releaseRunnerVersionAt(ref) {
  if (!releaseRunnerRepo()) {
    throw failure(409, devSettingsMissing('extensionRepo'));
  }
  const resp = await githubRaw(`/repos/${ releaseRunnerRepo() }/contents/pkg/${ RELEASE_RUNNER_PKG }/package.json?ref=${ encodeURIComponent(ref) }`, 'application/vnd.github.raw', { owner: '' });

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
  // The backstop's read of main's head, while a shipped sha waits: shown beside it, never a reason to build.
  const head = !releaseRunnerRepo() ? '' : await githubRaw(`/repos/${ releaseRunnerRepo() }/commits/main`, 'application/vnd.github.sha', { owner: '' }).then((r) => r.text()).catch(() => '');

  if (/^[0-9a-f]{40}$/.test(head.trim()) && state.main?.sha !== head.trim()) {
    state.main = { sha: head.trim(), at: now };
  }
  const decision = releaseRunnerDecide({ state, index: await releaseRunnerIndex({ fresh: true }) });
  const entry = decision.entry;

  if (decision.act === 'read') {
    try {
      entry.version = await releaseRunnerVersionAt(entry.sha);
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
  const lock = {
    version: entry.version, sha: entry.sha, workspace: entry.workspace, namespace, job: releaseRunnerJobName(entry.version), by: AUTO_HOST, at: new Date().toISOString(),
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

/** The release Job, made in the workspace's namespace; `image` is the published workspace image, or ''. */
async function releaseRunnerMakeJob(state, lock, image) {
  const job = releaseRunnerJob({
    version:   lock.version,
    sha:       lock.sha,
    workspace: lock.workspace,
    repoUrl:   releaseRunnerHeld.repoUrl || undefined,
    helper:    credentialHelperSource({ service: EXT_SERVICES_URL }),
    gitName:   await secretFromStores('GIT_NAME').catch(() => ''),
    gitEmail:  await secretFromStores('GIT_EMAIL').catch(() => ''),
    image,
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
  const compare = await githubRaw(`/repos/${ repo }/compare/main...${ lock.sha }`, 'application/vnd.github+json', { owner: '' }).then((r) => r.json()).catch(() => null);

  if (!['behind', 'identical'].includes(compare?.status)) {
    return say(`${ lock.sha.slice(0, 12) } is not on main (${ compare?.status || 'GitHub did not say' })`);
  }
  const files = {};

  for (const [key, file] of Object.entries(RELEASE_RUNNER_IMAGE_FILES)) {
    const text = await githubRaw(`/repos/${ repo }/contents/${ file }?ref=${ lock.sha }`, 'application/vnd.github.raw', { owner: '' }).then((r) => r.text()).catch(() => null);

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
  // A write read to be passed on, then served here once this process took the lease (holderWrite).
  if (req.devBody) {
    return new Promise((resolve, reject) => {
      try {
        resolve(req.devBody.length ? JSON.parse(req.devBody.toString('utf8')) : {});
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
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(new Error('The body is not JSON.'));
      }
    });
    req.on('error', reject);
  });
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
const CONVERSATION_ID = /^(agent(?:_[a-z0-9-]+)?-\d+|p-[a-z0-9-]+(?:_[a-z0-9-]+)?-\d+)$/;

/** agents-api's list as last heard, by id (agentsListingApply): what a listing folds into the document. */
let agentsHeld = agentsListingEmpty();
/** When this process last asked agents-api for the whole list, answered or not: the floor's clock. */
let listingReadAt = 0;
/** What the next listing reads; see `listingTick`. */
const listingWants = { read: false, fresh: false, ones: new Set() };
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

/** One read of agents-api: the body of its answer, or a 503 that says why there is none. */
function agentsApi(path, init) {
  return agentsApiClient.call(path, init);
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
    await agentsApi('/conversations').catch(() => {});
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
async function serveAgentsApi(res, url) {
  const pass = agentsApiPassRoute(url.pathname);

  if (!pass) {
    return send(res, 404, { error: 'That agents-api route is not passed through.' });
  }

  const gone = new AbortController();

  res.on('close', () => gone.abort());

  const answer = await agentsApiClient.relay(`${ pass.route }${ url.search || '' }`, { stream: pass.stream, signal: gone.signal });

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
  const up = await agentsApiClient.upgrade(`/conversations/terminal?${ query }`, { protocols });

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
  const up = await agentsApiClient.upgrade(`/conversations/chat?id=${ encodeURIComponent(id) }&${ chatSocketQuery(ask) }`, { kind: 'chat' });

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
function listingTick({ read = true, fresh = false, one = '' } = {}) {
  listingWants.read = listingWants.read || read;
  listingWants.fresh = listingWants.fresh || fresh;
  if (one) {
    listingWants.ones.add(one);
  }

  return once(listingWork);
}

/**
 * One conversation from agents-api, read after the doorbell rang: its answer, or null when it cannot
 * be had that way - a service older than the route (whose 404 the lease holder's ask replaces it
 * for), a read that failed, no list yet - and the caller reads the whole list after the ring instead.
 */
async function agentsOne(id) {
  const answer = await agentsApi(`/conversations/one?id=${ encodeURIComponent(id) }`).catch(() => null);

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

  listingWants.read = false;
  listingWants.fresh = false;
  listingWants.ones.clear();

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
      answer = await agentsApi(fresh ? '/conversations/now' : '/conversations').catch((e) => {
        // A service started before the seed had the route: its list is still the newest there is.
        // The lease holder's ask replaces it (agentsApiDecision), once its backoff allows an exec.
        if (fresh && e.upstream === 404) {
          return agentsApi('/conversations');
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
  await absorb([...agentsHeld.conversations.values()], await agentPodNamed(agentsHeld.podStartedAt), Date.parse(agentsHeld.podStartedAt) || 0, started);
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
 */
async function absorb(records, pod, podStartedMs, started) {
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
    seen.add(row.id);
    rows.push(row);
    /*
     * The id ended and was handed out again since this row was written: a new conversation, which
     * inherits nothing from the row - not its counters, not its hook stamp - and is adopted, not
     * announced (foldOne with nothing before it). Its `bornAt` moves, which is how a client holding
     * the old one's counters learns they are not this one's.
     */
    const reborn = agentsListingReborn(items[row.id], record);
    const before = reborn ? null : items[row.id] || null;
    const state = agentsListingState(record);

    // Doubt rather than news: agents-api has never had a believable state for it - a state file
    // caught mid-rename, a pane whose absence cannot yet be believed. Nothing moves, so nothing
    // anybody put aside comes back on a publish.
    if (!state) {
      continue;
    }

    const gap = watch.first && before && before.hookAt && before.hookAt !== row.at ? hookGap(row.id, before.hookAt, row.at, record.stamped ? row.born : '') : null;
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
      Object.assign(next, detailOf(row));
    }
    changed = changed || !before || next.stops !== before.stops || next.asks !== before.asks ||
      next.state !== before.state || next.alive !== before.alive || next.born !== before.born ||
      // What it was started with, written just after it was made: the chat's pill waits on it.
      JSON.stringify(next.launch || null) !== JSON.stringify(before.launch || null);
    items[row.id] = next;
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
  for (const row of rows) {
    const next = items[row.id];
    const before = (doc.items || {})[row.id];
    const again = !!before && !!next && before.bornAt !== next.bornAt && before.state !== 'gone';

    if (next && (!before || before.state !== next.state || again)) {
      console.log(`[dev-api] conversation ${ row.id }: ${ again ? 'reused, new' : before?.state || 'new' } -> ${ next.state }${ next.note ? ` (${ next.note })` : '' } (stops ${ next.stops }, asks ${ next.asks })`);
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
function hookGap(id, fromAt, toAt, bornAt = '') {
  // Nothing from before the conversation's generation: a reused id's log starts with the last one's.
  const from = Math.max(Date.parse(fromAt || '') || 0, Date.parse(bornAt || '') || 0);
  const to = Date.parse(toAt || '') || 0;

  if (!from || !to || to <= from) {
    return null;
  }

  const out = { stops: 0, asks: 0 };

  try {
    const lines = fs.readFileSync(`${ AGENT_SESSIONS }/${ id }.events.jsonl`, 'utf8').split('\n');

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
function hookEvents(id, limit, bornAt = '') {
  const want = Math.min(Math.max(1, limit || 50), 200);
  const born = Date.parse(bornAt || '') || 0;

  try {
    const lines = fs.readFileSync(`${ AGENT_SESSIONS }/${ id }.events.jsonl`, 'utf8').split('\n');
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
function detailOf(row) {
  const local = row.transcript.startsWith(AGENT_PREFIX) ? `${ AGENT_ROOT }/${ row.transcript.slice(AGENT_PREFIX.length) }` : '';
  const detail = { said: '', question: null };

  if (!local) {
    return hookAsk(row, detail);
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

  return hookAsk(row, detail);
}

/**
 * The question the conversation waits on, from its hook state when the transcript has none: since
 * Claude Code 2.1.339 a question tool's call reaches the transcript only with its answer, and without
 * this Next up called every waiting question "Permission to give". A subagent's is not the conversation's.
 */
function hookAsk(row, detail) {
  if (detail.question || !/^[\w.-]+$/.test(String(row?.id || ''))) {
    return detail;
  }
  try {
    const hook = JSON.parse(fs.readFileSync(`${ AGENT_SESSIONS }/${ row.id }.state.json`, 'utf8'));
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

async function conversationsAnswer(url) {
  const doc = await conversationDoc();
  const workspace = url.searchParams.get('workspace') || '';
  const states = (url.searchParams.get('state') || '').split(',').filter(Boolean);
  const conversations = Object.values(doc.items || {})
    .filter((c) => !workspace || c.workspace === workspace)
    .filter((c) => !states.length || states.includes(c.state))
    .sort((a, b) => String(b.changedAt).localeCompare(String(a.changedAt)));

  return { conversations, ...freshness() };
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
// on the workspaces disk. The queries are in strata-store.mjs; this is where the file lives and
// how a request reaches it. Opened on the first call rather than at start, so a dev-api nobody
// takes notes on never loads `node:sqlite`, which Node still calls experimental.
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

function strataDb(store = '') {
  if (!strataOpening.has(store)) {
    strataOpening.set(store, (async() => {
      const { DatabaseSync } = await import('node:sqlite');

      fs.mkdirSync(STRATA_DIR, { recursive: true });
      const db = new DatabaseSync(path.join(STRATA_DIR, STRATA_STORES[store]));

      strataInit(db);

      return db;
    })().catch((e) => {
      strataOpening.delete(store);
      throw e;
    }));
  }

  return strataOpening.get(store);
}

/** A route handler with the database open: `fn(db, match, url, body)`. */
const withStrata = (fn) => async(m, url, body) => fn(await strataDb(strataStoreOf(url)), m, url, body);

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
 * The daily backup, to the private GitHub repository the person chose on the Notes page, or
 * STRATA_BACKUP_REPO; none until then. What is written and how is in strata-backup.mjs; this is when, as whom, and
 * what is remembered about the last one (backup.json beside the database), which the page shows.
 *
 * Checked every quarter of an hour by the process holding the automations lease, so two pods in a
 * rollout do not both commit; run when a day has passed since the last check, or an hour since
 * one that failed. Nothing happens until somebody has a note or a label, so nobody gets an empty
 * repository for opening the page once.
 */
const STRATA_BACKUP_FILE = path.join(STRATA_DIR, 'backup.json');
const STRATA_BACKUP_TICK_MS = 15 * 60_000;
let strataBackingUp = null;

function strataBackupState() {
  try {
    return JSON.parse(fs.readFileSync(STRATA_BACKUP_FILE, 'utf8'));
  } catch {
    return {};
  }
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
function strataBackupRepo(login, chosen = '') {
  const pick = String(chosen || '').trim();

  if (pick) {
    return pick.includes('/') ? pick : (login ? `${ login }/${ pick }` : '');
  }
  const state = strataBackupState();

  return state.local ? '' : (state.repo || '').trim() || (process.env.STRATA_BACKUP_REPO || '').trim();
}

/** This Rancher's id in its backups: its cluster's kube-system namespace uid, read once; '' when it cannot be read. */
let strataRancherIdHeld = '';

async function strataRancherId() {
  if (!strataRancherIdHeld) {
    strataRancherIdHeld = String((await k8s('/api/v1/namespaces/kube-system').catch(() => null))?.metadata?.uid || '');
  }

  return strataRancherIdHeld;
}

/** Keep the notes on this Rancher only: no repository, and no backup until one is chosen. */
function strataBackupLocal() {
  const next = {
    ...strataBackupState(), local: true, repo: '', result: 'local', error: '', checkedAt: new Date().toISOString(),
  };

  fs.mkdirSync(STRATA_DIR, { recursive: true });
  fs.writeFileSync(STRATA_BACKUP_FILE, `${ JSON.stringify(next, null, 2) }\n`);
}

/** Back up now, or join the backup already running. Resolves with what backup.json says after. */
function strataBackupNow(reason = 'scheduled', chosenRepo = '') {
  strataBackingUp ||= (async() => {
    const before = strataBackupState();
    const at = new Date().toISOString();
    let next;

    try {
      const rancher = await strataRancherId();
      const backup = strataBackupFiles(await strataDb(), { rancher });
      const login = chosenRepo || backup.live || before.backedUpAt ? await githubViewer() : '';
      const repo = strataBackupRepo(login, chosenRepo);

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
      console.error(`[dev-api] strata backup (${ reason }) failed:`, next.error);
    }
    fs.mkdirSync(STRATA_DIR, { recursive: true });
    fs.writeFileSync(STRATA_BACKUP_FILE, `${ JSON.stringify(next, null, 2) }\n`);

    return next;
  })().finally(() => {
    strataBackingUp = null;
  });

  return strataBackingUp;
}

/** The quarter-hourly check: whether today's backup is due, on the one process that may make it. */
async function strataBackupTick() {
  if (!auto.holder || strataBackingUp || !fs.existsSync(path.join(STRATA_DIR, 'strata.db')) || !fs.existsSync(STRATA_BACKUP_FILE)) {
    return;
  }
  const state = strataBackupState();
  const last = Date.parse(state.checkedAt || '') || 0;

  // Kept on this Rancher only, or no repository chosen yet: nothing is due (W3).
  if (state.local || !strataBackupRepo('')) {
    return;
  }
  // Nothing to back up is looked at again every tick - it costs one local read - so the first
  // note is backed up the day it is written rather than a day after an empty check.
  const wait = state.result === 'empty' ? 0 : state.result === 'failed' ? STRATA_BACKUP_RETRY_MS : STRATA_BACKUP_EVERY_MS;

  if (Date.now() - last >= wait) {
    await strataBackupNow('scheduled');
  }
}

/** What the page shows about backups: the last one, where to, when the next is due. */
async function strataBackupAnswer(url = null) {
  const state = strataBackupState();
  const last = Date.parse(state.checkedAt || '') || 0;
  const login = await githubViewer().catch(() => '');
  // The repository chosen, or '' for none chosen yet and for notes kept here (`local`): never one guessed for them.
  const repo = strataBackupRepo(login);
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
    running: !!strataBackingUp,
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
  commitSave:   (name, def) => commitAutomationChange({ name, def }),
  commitRemove: (name) => commitAutomationChange({ name, remove: true }),
});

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
  const fresh = await aiSkillsFiles();

  if (!fresh?.automations?.hasDir || fresh.sha === lastSyncedAutomationsSha) {
    return;
  }
  const clusterDefs = await automationDefs(true);
  const plan = automationRepoPlanSync(fresh.automations.defs, clusterDefs, { freshInstall: clusterDefs.length === 0 });

  for (const { name, def } of plan.upsert) {
    await automationWrites.save(name, def, null, { localOnly: true, who: 'ai-skills' });
  }
  for (const name of plan.remove) {
    await automationWrites.remove(name, { localOnly: true });
  }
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

/**
 * Whom the agent pod acts as in phase 1: DEV_SECRET_OWNER, or the one secret store when there is one, the same
 * answer secretFromList gives a call nobody can place. Phase 2 names each person's agent pod and this goes (I5).
 */
async function agentStandingOwner() {
  if (process.env.DEV_SECRET_OWNER) {
    return process.env.DEV_SECRET_OWNER;
  }
  const stores = (await secretStores.get().catch(() => null))?.items || [];

  return stores.length === 1 ? String(stores[0].metadata?.name || '') : '';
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
  standingOwner:  agentStandingOwner,
  // A workspace command's proof (P1.6c): signed with dev-proof-key (wsProofKeys, read every minute), for the pod's
  // workspace and its owner now. ext-api's revocations of a replayed ticket's session are its own; a rotation ends
  // every session here too.
  verify:         ({ proof, workspace, owner }) => proofVerify({
    crypto, keys: wsProofKeys, proof, workspace, owner,
  }),
  agentNamespace: AGENT_NAMESPACE,
  agentApp:       AGENT_APP,
  previewApp:     PREVIEW_APP,
});

const routeGuard = routeGuardFor({
  classify: (req) => callerClass.of({
    person: req.devCaller || null, ip: req.socket?.remoteAddress, hop: req.headers?.[WRITE_FORWARD_HOP], from: req.headers?.[WRITE_FORWARD_FROM], proof: req.headers?.[PROOF_HEADER],
  }),
  objectOf:  objectOwnerFor({ instance: installationNamed }),
  ownerUser: (owner) => callerClass.ownerUser(owner),
  tables:    () => [handlerRoutes, routes],
  setting:   () => devSettings().devApiCallerProof,
  // A workspace's pod on a person's route without a proof that holds (rev1, Edit 5; P1.6c): its owner and counted in
  // compat and report, nobody in enforce.
  workspaceSetting: () => devSettings().devApiWorkspaceProof,
  // Whether the aggregator serves this cluster's pages, where an unset mode enforces once P1.4 ships: a 503 is an
  // APIService that is there and down, which is no reason to stop guarding.
  local:     async() => !!UI_AGG_HEALTH_GROUP && k8s(`/apis/${ UI_AGG_HEALTH_GROUP }`).then(() => true, (e) => Number(e?.status) === 503),
  shape:     shapeOf,
  log:       (line) => console.error(`[dev-api] guard: ${ line }`),
});

/*
 * Multi-user phase 1's migrations (migrate-p1.mjs, P1.2): each planned, read, applied by its plan's hash and put
 * back item by item, with the reports and results in dev-system/dev-migrations. Each migration's own module is
 * handed what it reads and writes here; a step that brings one adds its line below.
 */
const WS_PERSON_READER = { namespace: NAMESPACE, name: 'external-services-api' };
const migrateP1TokenDeps = () => ({
  root:      WORKSPACES_ROOT,
  fs,
  path,
  k8s,
  instances: () => k8s(INSTANCES),
  apps:      () => k8s(APPS),
  users:     () => k8s('/apis/management.cattle.io/v3/users'),
  hash:      (text) => crypto.createHash('sha256').update(text).digest('hex'),
  inPod:     async(workspace, script, { asNode, proof = false } = {}) => inWorkspacePod(await wsPodReady(workspace, () => {}, 0, { wake: false }), workspace, script, asNode, { proof }),
  works:     async({ token, rancher, workspace }) => {
    const target = await wsPodReady(workspace, () => {}, 0, { wake: false }).catch(() => null);
    const said = target ? String(await inWorkspacePod(target, workspace, firstWorkingTokenScript([token], [rancher])).catch(() => '')) : '';

    return said.trim().split('\n').pop().startsWith(`${ token } `);
  },
  prepare: async(workspace) => {
    await workspacePrepare(workspace, true);
  },
  reader:  WS_PERSON_READER,
  service: EXT_SERVICES_URL,
});
const migrations = migrateP1For({
  migrations: [
    { ...MIGRATE_P1_PREVIEWS, deps: () => ({ k8s, instances: () => k8s(INSTANCES), groupVersion: UI_AGG_HEALTH_GROUP }) },
    ...MIGRATE_P1_TOKENS.map((m) => ({ ...m, deps: migrateP1TokenDeps })),
    // P1.8: wsFinishNamespace no longer makes the bindings it removes, so an applied item stays applied.
    { ...MIGRATE_P1_GRANTS, deps: () => ({ k8s }) },
    // P1.7: the renderer reads the values Secret an Installation names (wsRenderBundle, renderCheck), so a moved
    // Installation renders from its Secret and not from the App's defaults.
    { ...MIGRATE_P1_VALUES, deps: () => ({ k8s, hash: (text) => crypto.createHash('sha256').update(text).digest('hex') }) },
    // P1.9a's relink (S7): a tree's or template's node_modules linked into another person's becomes its own, a tree's
    // while nothing works in it. Whose each is comes from its place, so it is not handed the standing person.
    {
      ...TREE_LINKS_RELINK,
      deps: () => ({
        fs, path, root: WORKSPACES_ROOT, run: treeLinksRun, owner: treeLinksOwner, idle: treeLinksIdle, hash: (text) => crypto.createHash('sha256').update(text).digest('hex'),
      }),
    },
  ],
  read: async() => (await k8s(`/api/v1/namespaces/${ NAMESPACE }/configmaps/${ MIGRATE_P1_CONFIGMAP }`).catch((e) => {
    if (e?.status === 404) {
      return null;
    }
    throw e;
  }))?.data || {},
  write: (name, value) => writeDoc(MIGRATE_P1_CONFIGMAP, name, value, { 'dev.rancher.io/kind': 'migrations' }),
  hash:  (text) => crypto.createHash('sha256').update(text).digest('hex'),
  log:   (line) => console.error(`[dev-api] migrations: ${ line }`),
});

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

async function treeLinksStanding() {
  return String(await agentStandingOwner() || '').replace(/^dev-secrets-/, '');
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

/** A runner's answer as a route's: the body, or its refusal thrown with its status. */
function migrationAnswered({ status, body }) {
  if (status >= 400) {
    throw Object.assign(new Error(body?.error || `migration refused (${ status })`), { status });
  }

  return body;
}

/**
 * The M8 snapshot (P1.2, GET /system/counts): each kind read fresh, never from a cache that a count taken after a
 * migration would be compared against, and nothing made that is not there (the notes database is counted only if
 * it exists). A kind that could not be read is null, and listed in `unread`.
 */
async function systemCounts() {
  const maybe = (load) => Promise.resolve().then(load).catch(() => null);
  const dirs = (dir) => fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  const strata = await maybe(async() => {
    if (!fs.existsSync(path.join(STRATA_DIR, STRATA_STORES['']))) {
      return { notes: [], labels: [], lineLabels: [] };
    }
    const db = await strataDb();
    const all = (table) => Number(db.prepare(`SELECT COUNT(*) AS n FROM ${ table }`).get().n);

    return { notes: all('notes'), labels: all('labels'), lineLabels: all('line_labels') };
  });
  const [workspaces, rows, automations, stores, prefs] = await Promise.all([
    maybe(async() => (await k8s(`${ INSTANCES }?labelSelector=${ encodeURIComponent(LABEL_WORKSPACE) }`)).items || []),
    maybe(async() => Object.keys((await conversationDoc(true))?.items || {})),
    maybe(() => automationDefs(true)),
    maybe(async() => (await secretStores.get(true)).items || []),
    maybe(async() => {
      const names = ((await k8s(`/api/v1/namespaces/${ NAMESPACE }/configmaps`, { headers: { accept: 'application/json;as=PartialObjectMetadataList;g=meta.k8s.io;v=v1' } })).items || [])
        .map((c) => String(c.metadata?.name || '')).filter((n) => n.startsWith('dev-prefs-'));

      return Promise.all(names.map(async(name) => ({ name, fields: (await prefsWrites.read(name.slice('dev-prefs-'.length)))?.prefs || {} })));
    }),
  ]);

  return migrateP1Counts({
    workspaces,
    conversationFolders: await maybe(() => dirs(path.join(AGENT_ROOT, '.home', '.claude', 'projects'))),
    conversationRows:    rows,
    notes:               strata?.notes ?? null,
    labels:              strata?.labels ?? null,
    lineLabels:          strata?.lineLabels ?? null,
    automations,
    automationRuns:      await maybe(() => autoRunNames().flatMap((name) => autoRuns(name))),
    assistantMessages:   await maybe(() => assistantDoc(readStoreDoc(assistantFile())).messages),
    reviewDocuments:     await maybe(() => dirs(reviewStore()).filter((name) => /^(?:[\w.-]+__[\w.-]+-)?pr-\d+$/.test(name) && fs.existsSync(path.join(reviewStore(), name, 'review')))),
    stores:              stores && stores.map((st) => ({ name: String(st.metadata?.name || ''), data: st.data || {} })),
    prefs,
  }, (text) => crypto.createHash('sha256').update(text).digest('hex'));
}

/*
 * Step 13: a person's preferences written by key (PATCH /prefs/<owner>, prefs-writes.mjs), each write
 * told to the hub so the person's other tabs have it without asking, and who wrote them recorded
 * (caller-writes.mjs). C4a's whole-field PUT went in step 21, a release after.
 */
const prefsWrites = prefsWritesFor({
  k8s, namespace: NAMESPACE, failure, publish: (owner) => hubPublish((p) => p === `/prefs/${ owner }`),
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
  // What is running and what needs a person's attention, for every page's status chip (system-health.mjs).
  ['GET', /^\/system\/health$/, async() => systemHealth.get(), 'p'],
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
  }, 'p'],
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

    return { ...outboundCalls.report(minutes), inbound: inboundCalls.report(minutes), callers: callerIdentity.report(), informer: kube.report(), renders: renderReport(), lease: holderLease.report(), forwarded: writeForwards.report(), reviewAliases: reviewAliasReport(), identity: identityBackfillReport(), guard: routeGuard.report() };
  }, 'a'],
  // Whether dev-api can reach agents-api, and what it last did to keep it running.
  ['GET', /^\/system\/agents-api$/, async() => agentsApiStatus(), 'a'],
  // Multi-user phase 1 (P1.2): the migrations, each planned, applied by its plan's hash and put back by item, and the
  // M8 counts to compare before and after one.
  ['GET', /^\/system\/migrations$/, async() => ({ migrations: await migrations.list(), configMap: `${ NAMESPACE }/${ MIGRATE_P1_CONFIGMAP }` }), 'a'],
  ['GET', /^\/system\/migrations\/([a-z0-9-]{1,60})$/, async(m) => migrationAnswered(await migrations.get(m[1])), 'a'],
  ['POST', /^\/system\/migrations\/([a-z0-9-]{1,60})\/plan$/, async(m) => migrationAnswered(await migrations.plan(m[1])), 'a'],
  ['POST', /^\/system\/migrations\/([a-z0-9-]{1,60})\/apply$/, async(m, url, body) => migrationAnswered(await migrations.apply(m[1], body || {})), 'a'],
  ['POST', /^\/system\/migrations\/([a-z0-9-]{1,60})\/restore$/, async(m, url, body) => migrationAnswered(await migrations.restore(m[1], body || {})), 'a'],
  ['GET', /^\/system\/counts$/, async() => systemCounts(), 'a'],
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
  // Which stores hold a GitHub token, by name, and which answers the calls nobody can place (P1.13, S22): the page
  // asked Steve for every Secret in dev-system to find out.
  ['GET', /^\/system\/secret-owner$/, async() => secretOwnerStateOf((await secretStores.get()).items || [], process.env.DEV_SECRET_OWNER || ''), 'a'],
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
  ['GET', /^\/system\/usage$/, async() => {
    if (!planUsage.loaded) {
      planUsage.loaded = true;
      const saved = await readDoc(PLAN_USAGE_DOC, PLAN_USAGE_KEY).catch(() => null);

      if (saved && (saved.claude?.week || saved.agy?.week)) {
        planUsage.value = saved;
        const savedAt = Date.parse(saved.at || '') || 0;

        if (savedAt > 0) {
          planUsage.at = savedAt;
        }
      }
    }
    if (Date.now() - planUsage.at > PLAN_USAGE_EVERY_MS && !planUsage.reading) {
      planUsage.reading = readPlanUsage().finally(() => {
        planUsage.at = Date.now();
        planUsage.reading = null;
      });
    }
    if (!planUsage.value && planUsage.reading) {
      await planUsage.reading;
    }

    return planUsage.value || { claude: null, agy: null, at: '', ok: false };
  }, 'p'],
  /*
   * The conversations as agents-api computes them, passed through with its version: the list the
   * document below is folded from, with the orphans the document leaves out.
   */
  ['GET', /^\/agents\/conversations$/, async(m, url) => {
    const workspace = url.searchParams.get('workspace') || '';

    return agentsApi(workspace ? `/conversations?workspace=${ encodeURIComponent(workspace) }` : '/conversations');
  }, 'p'],
  ['GET', /^\/conversations$/, async(m, url) => conversationsAnswer(url), 'p'],
  // The Assistant's feed (assistant-messages.mjs): what dev-api said to the person, and the agents asking them now.
  ['GET', /^\/assistant$/, async() => assistantAnswer(readStoreDoc(assistantFile()), Object.values((await conversationDoc()).items || {})), 'p'],
  // An ask's picks, posted by its agent from the agent pod (step 2b): checked, kept as one Idea per ask, pushed.
  ['POST', /^\/assistant\/messages$/, async(m, url, body) => {
    const { message, error } = suggestionMessage(body || {}, url.searchParams.get('conversation') || '');

    if (error) {
      throw failure(400, error);
    }
    assistantChange((doc) => upsertMessage(doc, message));

    return { ok: true, key: message.key, picks: message.picks.length };
  }, 'p'],
  ['GET', /^\/conversations\/(agent(?:_[a-z0-9-]+)?-\d+|p-[a-z0-9-]+(?:_[a-z0-9-]+)?-\d+)$/, async(m) => {
    const held = (await conversationDoc()).items?.[m[1]];

    if (!held) {
      throw failure(404, `No conversation called ${ m[1] }.`);
    }

    return { conversation: held, ...freshness() };
  }, 'p:conv1'],
  // The sequence, read off the hook's own log rather than from a log of our own. The id pattern
  // is spelled out rather than `[^/]+` because this one interpolates into a path.
  ['GET', /^\/conversations\/(agent(?:_[a-z0-9-]+)?-\d+|p-[a-z0-9-]+(?:_[a-z0-9-]+)?-\d+)\/events$/, async(m, url) => {
    const held = agentsHeld.conversations.get(m[1]);

    return { id: m[1], ...hookEvents(m[1], Number(url.searchParams.get('limit') || 50), held?.stamped ? held.born : '') };
  }, 'p:conv1'],
  // Look now: a list agents-api reads after this ask, not one it made a moment before. Two callers:
  // the hook's doorbell, rung right after it wrote the state file of a turn that started or stopped, and a
  // page that has just set an agent working - without it the card it put aside comes back at the
  // counters it was put aside at, on top of somebody who has just dealt with it. At most one
  // listing in flight however many press it.
  ['POST', /^\/conversations\/refresh$/, async() => {
    await listingTick({ fresh: true });

    return conversationsAnswer(new URL('http://dev-api/conversations'));
  }, 'p'],
  // The hook's doorbell: the same look, answered before it is done. The hook runs inside claude's
  // turn - on UserPromptSubmit claude waits for it before the turn starts - and a refresh answers
  // only after agents-api's fresh read, about two seconds, so a hook asking that held every prompt
  // for its whole one-second timeout. A hook that names its conversation (`?id=`) has that one
  // conversation read, which takes milliseconds rather than a run over every state file in the pod;
  // one that does not, a hook older than the parameter, has the whole list read as before.
  ['POST', /^\/conversations\/ring$/, async(m, url) => {
    const id = url.searchParams.get('id') || '';

    listingTick(CONVERSATION_ID.test(id) ? { read: false, one: id } : { fresh: true })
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
  ['POST', /^\/conversations$/, async(m, url, body) => conversationCreate(body), 'p'],
  ['PATCH', /^\/conversations\/(agent(?:_[a-z0-9-]+)?-\d+|p-[a-z0-9-]+(?:_[a-z0-9-]+)?-\d+)$/, async(m, url, body) => conversationRename(m[1], body), 'p:conv1'],
  ['DELETE', /^\/conversations\/(agent(?:_[a-z0-9-]+)?-\d+|p-[a-z0-9-]+(?:_[a-z0-9-]+)?-\d+)$/, async(m) => conversationEnd(m[1]), 'p:conv1'],
  ['POST', /^\/conversations\/(agent(?:_[a-z0-9-]+)?-\d+|p-[a-z0-9-]+(?:_[a-z0-9-]+)?-\d+)\/queue$/, async(m, url, body) => conversationQueue(m[1], body), 'p:conv1'],
  ['DELETE', /^\/conversations\/(agent(?:_[a-z0-9-]+)?-\d+|p-[a-z0-9-]+(?:_[a-z0-9-]+)?-\d+)\/queue$/, async(m, url, body) => conversationUnqueue(m[1], body), 'p:conv1'],
  ['POST', /^\/conversations\/(agent(?:_[a-z0-9-]+)?-\d+|p-[a-z0-9-]+(?:_[a-z0-9-]+)?-\d+)\/context$/, async(m, url, body) => conversationContext(m[1], body), 'p:conv1'],
  ['POST', /^\/conversations\/(agent(?:_[a-z0-9-]+)?-\d+|p-[a-z0-9-]+(?:_[a-z0-9-]+)?-\d+)\/start$/, async(m, url, body) => conversationStart(m[1], body), 'p:conv1'],
  ['POST', /^\/conversations\/(agent(?:_[a-z0-9-]+)?-\d+|p-[a-z0-9-]+(?:_[a-z0-9-]+)?-\d+)\/rest$/, async(m) => conversationRest(m[1]), 'p:conv1'],
  ['POST', /^\/conversations\/(agent(?:_[a-z0-9-]+)?-\d+|p-[a-z0-9-]+(?:_[a-z0-9-]+)?-\d+)\/fork$/, async(m, url, body) => conversationFork(m[1], body), 'p:conv1'],
  ['GET', /^\/conversations\/(agent(?:_[a-z0-9-]+)?-\d+|p-[a-z0-9-]+(?:_[a-z0-9-]+)?-\d+)\/screen$/, async(m, url) => conversationScreen(m[1], url.searchParams.get('lines')), 'p:conv1'],
  /*
   * A conversation's pane, as the page uses it (refactor step A5a): typed into, its keys pressed,
   * the chat's reads in its place and the thinking setting, each one call through agents-api where
   * the page exec'd. An image is the imperative route in the handler below, since its body is bytes.
   */
  ['POST', /^\/conversations\/(agent(?:_[a-z0-9-]+)?-\d+|p-[a-z0-9-]+(?:_[a-z0-9-]+)?-\d+)\/type$/, async(m, url, body) => conversationType(m[1], body), 'p:conv1'],
  ['POST', /^\/conversations\/(agent(?:_[a-z0-9-]+)?-\d+|p-[a-z0-9-]+(?:_[a-z0-9-]+)?-\d+)\/keys$/, async(m, url, body) => conversationKeys(m[1], body), 'p:conv1'],
  ['GET', /^\/conversations\/(agent(?:_[a-z0-9-]+)?-\d+|p-[a-z0-9-]+(?:_[a-z0-9-]+)?-\d+)\/read$/, async(m, url) => conversationRead(m[1], url), 'p:conv1'],
  ['POST', /^\/conversations\/(agent(?:_[a-z0-9-]+)?-\d+|p-[a-z0-9-]+(?:_[a-z0-9-]+)?-\d+)\/thinking$/, async(m, url, body) => conversationThinking(m[1], body), 'p:conv1'],
  /*
   * A conversation's terminal is a WebSocket (serveTerminal, step A5b), served from the upgrade. A
   * plain GET of it is one whose Upgrade was dropped on the way, and says so where a browser's
   * failed handshake shows the status.
   */
  ['GET', /^\/conversations\/(agent(?:_[a-z0-9-]+)?-\d+|p-[a-z0-9-]+(?:_[a-z0-9-]+)?-\d+)\/terminal(?:\/[A-Za-z0-9_-]+)?$/, async() => {
    throw failure(426, 'A conversation\'s terminal is a WebSocket: open it with an Upgrade. If one was sent, something between the page and dev-api dropped it.');
  }, 'p:conv1'],
  // Its chat's push is one too (serveChat, step A5c); `/agents-api/chat` is the same read, asked for.
  ['GET', /^\/conversations\/(agent(?:_[a-z0-9-]+)?-\d+|p-[a-z0-9-]+(?:_[a-z0-9-]+)?-\d+)\/chat(?:\/[A-Za-z0-9_-]+)?$/, async() => {
    throw failure(426, 'A conversation\'s chat is pushed on a WebSocket: open it with an Upgrade, or read it with GET /agents-api/chat.');
  }, 'p:conv1'],
  ['GET', /^\/templates$/, async() => ({ templates: await apps() }), 'p'],
  // What a workspace is laid out from: the extension's own files, with the skills, rules and
  // CLAUDE.md from the skills repository over them. Served because an exec command is URL
  // arguments and this is most of a megabyte.
  ['GET', /^\/agent-seed$/, async() => agentSeed(), 'w'],
  ['GET', /^\/agent-seed\/version$/, async() => ({ version: await seedVersion() }), 'w'],
  // Where the rollout of the last seed that moved is: pushed as each workspace is prepared.
  ['GET', /^\/agent-seed\/rollout$/, async() => seedRolloutAnswer(), 'p'],
  // Which repository and where it came from (Settings → Skills); `?check=1` reads it again now.
  ['GET', /^\/skills$/, async(m, url) => {
    if (url?.searchParams?.get('check')) {
      await devSettingsRefresh(true);
      await aiSkillsDefaultRefresh();
      await aiSkillsFiles(true);
    }

    return {
      skills: await listSkills(), version: await seedVersion(), ...devSettingsSkills(devSettings(), aiSkillsDefaultRepo), default: aiSkillsDefaultRepo, failure: aiSkillsFailure,
    };
  }, 'p'],
  ['GET', /^\/actions$/, async() => ({ actions: await actionsDocRead() }), 'p'],
  ['PUT', /^\/actions$/, async(m, url, body) => {
    const doc = body?.actions;

    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
      throw failure(400, 'Send { actions: { contexts, edited, custom } }.');
    }
    if (JSON.stringify(doc).length > 256 * 1024) {
      throw failure(413, 'The actions are over 256 KB.');
    }
    await actionsDocWrite(doc);

    return { ok: true };
  }, 'a'],
  ['GET', /^\/prompts$/, async() => ({ prompts: await promptOverrides() }), 'p'],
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
      owner:         (process.env.DEV_SECRET_OWNER || '').trim(),
      stores,
    };
  }, 'p'],
  ['GET', /^\/openapi.json$/, async() => (openApiClassed ||= routeGuardOpenApi(OPENAPI, [handlerRoutes, routes])), 'p'],
  ['GET', /^\/skills\/([a-z0-9-]+)$/, async(m) => readSkill(m[1]), 'p'],
  ['PUT', /^\/skills\/([a-z0-9-]+)$/, async(m, url, body) => {
    const saved = await saveSkill(m[1], body);

    kickSeedRollout();

    return saved;
  }, 'a'],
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

    return { ok: true, version: await seedVersion() };
  }, 'a'],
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
  ['GET', /^\/agents\/([a-z0-9-]+)\/runs$/, async(m) => ({ runs: autoRuns(m[1]) }), 'p'],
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
  ['PUT', /^\/automations\/mutes$/, async(m, url, body) => {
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
  ['GET', /^\/vpn$/, async() => vpnStatus(), 'p'],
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
  ['PUT', /^\/automations\/team$/, async(m, url, body) => {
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

    // Runs from before the history moved to the disk were kept in a ConfigMap beside the definition.
    return { runs: runs.length ? runs.slice().reverse() : ((await readDoc(`dev-agent-runs-${ m[1] }`, 'runs.json').catch(() => null)) || []).slice().reverse() };
  }, 'p'],
  ['POST', /^\/automations\/([a-z0-9-]+)\/run$/, async(m, url, body) => requestAutoRun(m[1], body || {}), 'p'],
  ['DELETE', /^\/automations\/([a-z0-9-]+)\/runs$/, async(m) => {
    dropAutoRuns(m[1]);

    return { ok: true };
  }, 'p'],
  // An automation's definition, written by dev-api since C4b (automation-writes.mjs). After the
  // routes above, so /automations/mutes and /automations/team stay theirs.
  ['PUT', /^\/automations\/([a-z0-9-]+)$/, async(m, url, body, req) => automationWrites.save(m[1], body, req), 'p'],
  ['DELETE', /^\/automations\/([a-z0-9-]+)$/, async(m) => automationWrites.remove(m[1]), 'p'],
  /*
   * The workspace projection this process writes, served rather than read from its ConfigMap.
   *
   * The sidebar has always read it - straight from `/v1/configmaps/dev-system/dev-workspaces`
   * through Steve, every five seconds, in every tab. Here it is as a path, so it can be watched
   * on the event socket instead of fetched on a timer. Same document, same shape, no projection
   * of its own to drift.
   */
  ['GET', /^\/registrar$/, async() => registrarAnswer(), 'p'],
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
  ['GET', /^\/workspaces$/, async() => {
    // The informer's Installations that carry the label, as the LIST with that selector answered.
    const held = kube.list('instances')?.filter((i) => i.metadata?.labels?.[LABEL_WORKSPACE]);
    const list = held ? { items: held } : await k8s(`${ INSTANCES }?labelSelector=${ LABEL_WORKSPACE }`);

    return {
      workspaces: (list.items || []).map((instance) => ({
        name:      instance.metadata.labels[LABEL_WORKSPACE],
        namespace: instance.spec?.namespace || `dev-${ instance.metadata.labels[LABEL_WORKSPACE] }`,
        app:       instance.spec?.app || '',
        cluster:   instance.metadata.labels[LABEL_CLUSTER] || 'local',
        // Which repository it is for, so a caller that can now choose one can also read back
        // what it got. Resolved the same way workspaceFromInstance resolves it, because a
        // second answer to "which repository is this workspace for" is how the pages came to
        // ask GitHub about the wrong one.
        repo:      String(instance.spec?.values?.repo || '') || DEFAULT_REPO,
        createdAt: instance.metadata.creationTimestamp,
        // Who made it (LABEL_OWNER), so a page can tell a person's first workspace from anybody's (setup-status).
        owner:     String(instance.metadata.labels['dev.rancher.io/owner'] || ''),
      })),
    };
  }, 'p'],
  // Step 17: the workspaces that are one piece of work, by their identity labels (workspacesForAnswer).
  ['GET', /^\/workspaces\/for$/, async(m, url) => workspacesForAnswer(url), 'p'],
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
  // A stage held by hand, or let go: the one write of a manual stage since step 9 (stage-writes.mjs).
  ['PUT', /^\/workspaces\/([a-z0-9][a-z0-9-]{0,120})\/stage$/, async(m, url, body, req) => stageChoose(m[1], body, req), 'p:ws1'],
  ['GET', /^\/workspaces\/setup$/, async() => {
    wsSetupLoad();

    return { setups: [...wsSetup.records.values()].map(setupSummary).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))) };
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
  // A page is showing this workspace (step 11): it is not stopped for idleness while one says so (idle-stop.mjs).
  ['POST', /^\/workspaces\/([a-z0-9][a-z0-9-]{0,40})\/presence$/, async(m) => {
    wsIdle.viewed.set(m[1], Date.now());

    return { name: m[1], forMs: IDLE_VIEW_MS };
  }, 'p:ws1'],
  // Prepare a workspace for a page that is opening it; cheap when it already is. `?force=1` redoes it.
  ['POST', /^\/workspaces\/([a-z0-9][a-z0-9-]{0,40})\/prepare$/, async(m, url) => workspacePrepare(m[1], url.searchParams.get('force') === '1'), 'p:ws1'],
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
    const owner = String((await k8s(`${ INSTANCES }/${ m[1] }`).catch(() => null))?.metadata?.labels?.['dev.rancher.io/owner'] || '');

    if (!(owner ? (caller.names || []).includes(owner) : caller.admin === true)) {
      throw failure(403, 'no such workspace here, or not yours');
    }
    if (!wsProofKeys) {
      throw failure(503, 'No proof key is here yet; the command runs without one. Ask again in a minute.');
    }

    return proofMint({
      crypto, keys: wsProofKeys, workspace: m[1], person: owner, origin, conversation: String(body?.conversation || ''),
    });
  }, 'p:ws1'],
  // Start or stop one: `{"running": true|false}`.
  ['POST', /^\/workspaces\/([a-z0-9][a-z0-9-]{0,40})\/running$/, async(m, url, body) => workspaceRunning(m[1], body?.running !== false), 'p:ws1'],
  // Which nav group it is in: `{"role": "review"}`.
  ['PUT', /^\/workspaces\/([a-z0-9][a-z0-9-]{0,40})\/role$/, async(m, url, body) => workspaceRole(m[1], String(body?.role || '')), 'p:ws1'],
  /*
   * Remove a workspace: its conversations, tools, Installation, shares, bindings and Rancher token, and
   * with `?tree=1` its tree on the node (its artifacts kept under .artifacts first). Without `tree`, the
   * tree stays, listed as a workspace with nothing running, until somebody deletes it from the page -
   * what an agent giving back a workspace it borrowed wants.
   */
  ['DELETE', /^\/workspaces\/([a-z0-9][a-z0-9-]{0,40})$/, async(m, url) => workspaceDelete(m[1], { tree: url.searchParams.get('tree') === '1' }), 'p:ws1'],

  // -- Tools ---------------------------------------------------------------------------------
  //
  // What a leased workspace attaches when it needs it. Reachable by an agent from inside the
  // cluster (`$CLAUDE_HARNESS_API/tools/...`, which is what `bin/tools` calls) and by the page.
  ['GET', /^\/tools$/, async() => {
    const namespaces = kubeList('toolNamespaces') || await k8s(`/api/v1/namespaces?labelSelector=${ encodeURIComponent(LABEL_TOOL) }`).catch(() => ({ items: [] }));
    const tools = [];

    for (const ns of namespaces.items || []) {
      const kind = ns.metadata?.labels?.[LABEL_TOOL];
      const owner = ns.metadata?.labels?.[LABEL_TOOL_OF];

      if (kind && owner) {
        tools.push(await podTool(owner, kind).catch(() => ({ kind, workspace: owner, running: true })));
      }
    }

    // The shared browser belongs to every workspace at once, so it is not listed here: there is
    // nothing per-workspace about it to report. `GET /tools/<workspace>` includes it.
    return { tools, limits: TOOL_LIMITS };
  }, 'p'],
  ['GET', /^\/tools\/([a-z0-9-]+)$/, async(m) => ({ workspace: m[1], tools: await toolsOf(m[1]) }), 'p:ws1'],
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
  ['GET', /^\/tools\/([a-z0-9-]+)\/([a-z0-9-]+)$/, async(m) => toolState(m[1], m[2]), 'p:tool1'],
  // The live build is always on (liveAlwaysTick keeps it): no route starts or stops it.
  ['POST', /^\/tools\/([a-z0-9-]+)\/([a-z0-9-]+)$/, async(m, url, body, req) => {
    if (m[2] === LIVE_SLOT_KIND) {
      throw failure(409, LIVE_SLOT_ALWAYS_ON);
    }

    return startTool(m[1], m[2], body, req);
  }, 'p:tool1'],
  ['POST', /^\/tools\/([a-z0-9-]+)\/([a-z0-9-]+)\/renew$/, async(m, url, body) => renewTool(m[1], m[2], body?.minutes), 'p:tool1'],
  ['GET', /^\/tools\/([a-z0-9-]+)\/([a-z0-9-]+)\/logs$/, async(m, url) => toolLogs(m[1], m[2], url.searchParams.get('tail')), 'p:tool1'],
  ['DELETE', /^\/tools\/([a-z0-9-]+)\/([a-z0-9-]+)$/, async(m) => {
    if (m[2] === LIVE_SLOT_KIND) {
      throw failure(409, LIVE_SLOT_ALWAYS_ON);
    }

    return stopTool(m[1], m[2]);
  }, 'p:tool1'],
  // The live slot (live dev, Phase 1): who holds it, the tool, and its build; and a hold on the build served now.
  ['GET', /^\/live$/, async() => liveSlotAnswer(), 'p'],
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
  ['GET', /^\/secrets\/asks$/, async() => credentialAskList(credentialAsks, Date.now()), 'p'],
  ['POST', /^\/secrets\/asks$/, async(m, url, body, req) => {
    const asked = credentialAskNote({
      service: body?.service, owner: await ownerOfCaller(req).catch(() => ''), reason: body?.reason, from: body?.from,
    });

    if (!asked) {
      throw failure(400, 'service is one of confluence, figma, jira, vpn');
    }

    return { asked: true, note: 'The person is asked on their Workbench page; their token is used from the next call.' };
  }, 'p'],
  ['GET', /^\/github\/signin$/, async() => githubSigninStatus(), 'p'],
  ['POST', /^\/github\/signin\/request$/, async(m, url, body, req) => githubSigninRequest(req, body || {}, url.searchParams.get('wait')), 'a'],
  ['POST', /^\/github\/signin\/dismiss$/, async() => {
    await githubSigninWrite([]);

    return { dismissed: true };
  }, 'a'],
  ['POST', /^\/github\/signin\/login$/, async(m, url, body) => githubLogin.start(body || {}), 'a'],
  ['POST', /^\/github\/signin\/otp$/, async(m, url, body) => githubLogin.otp(body || {}), 'a'],
  ['POST', /^\/github\/signin\/cancel$/, async() => githubLogin.cancel(), 'a'],
  ['POST', /^\/github\/signin\/signout$/, async() => githubBrowserSignOut(), 'a'],
  // A credential checked with its provider before the page saves it (onboarding P3, P-5): external-services-api
  // asks the provider from the cluster, and the answer is what it meant, never the value or the provider's words.
  ['POST', /^\/connections\/check$/, async(m, url, body) => extServices.call('/connections/check', {
    what: 'connections', method: 'POST', body: { id: String(body?.id || ''), value: String(body?.value || ''), base: String(body?.base || ''), username: String(body?.username || '') }, owner: '', timeoutMs: 20_000,
  }), 'p'],
  ['GET', /^\/browser\/contexts$/, async() => browserContextsList(), 'p'],
  ['POST', /^\/browser\/contexts\/([a-z0-9-]+)(?:\/([a-z0-9-]+))?$/, async(m, url, body, req) => browserContextFor(req, m[1], m[2] || ''), 'p:ws1'],
  ['DELETE', /^\/browser\/contexts\/([a-z0-9-]+)(?:\/([a-z0-9-]+))?$/, async(m) => browserContextClose(m[2] ? `${ m[1] }/${ m[2] }` : m[1]), 'p:ws1'],
  ['DELETE', /^\/browser\/tabs\/([A-Za-z0-9]+)$/, async(m) => browserTabClose(m[1]), 'p'],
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

    return { repo, collaborators: await myWorkSide.collaborators(repo) };
  }, 'p'],
  ['GET', /^\/github\/users$/, async(m, url) => {
    const q = String(url.searchParams.get('q') || '').trim().replace(/^@/, '');
    const limit = Math.min(Math.max(Math.floor(Number(url.searchParams.get('limit')) || 8), 1), 30);

    // Two characters at least, and only what a login can hold: anything else finds nobody worth offering.
    return { q, users: q.length >= 2 && /^[A-Za-z0-9-]+$/.test(q) ? await myWorkSide.users(q, limit) : [] };
  }, 'p'],
  ['GET', /^\/github\/releases$/, async(m, url) => {
    const repo = myWorkRepoParam(url);
    const limit = Math.min(Math.max(Math.floor(Number(url.searchParams.get('limit')) || 30), 1), 100);

    return { repo, releases: await myWorkSide.releases(repo, limit) };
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
    const file = `${ reviewStore() }/.jira/changes.json`;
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
        // Who moved the review along, when the page's request came through the aggregator (C4a).
        ...(callerWriteName(req) ? { by: callerWriteName(req) } : {}),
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
  ['POST', /^\/workspaces\/([a-z0-9][a-z0-9-]{0,120})\/address-feedback$/, async(m, url, body) => {
    const number = Number(body?.pr || url.searchParams.get('pr') || 0);

    if (!(number > 0)) {
      throw failure(400, 'Say which pull request: ?pr=<number>.');
    }

    return addressFeedbackOnce(m[1], await repoOf(url), number);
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
  ['GET', /^\/comment-style$/, async() => commentStyle(), 'p'],
  ['GET', /^\/lab$/, async(m, url) => labStatus(url.searchParams), 'p'],
  ['GET', /^\/releases$/, async(m, url) => releasesGet(url), 'p'],
  ['PUT', /^\/comment-style$/, async(m, url, body) => commentStyleSave(body || {}), 'a'],
  ['GET', /^\/agent-defaults$/, async() => agentDefaults(), 'p'],
  ['PUT', /^\/agent-defaults$/, async(m, url, body) => agentDefaultsSave(body || {}), 'a'],
  ['GET', /^\/agent-defaults\/choices$/, async() => agentChoices(), 'p'],
  ['GET', /^\/tours$/, async() => tours(), 'p'],
  ['GET', /^\/tours\/([a-z0-9][a-z0-9-]{0,63})$/, async(m) => tourRead(m[1]), 'p'],
  ['PUT', /^\/tours\/([a-z0-9][a-z0-9-]{0,63})$/, async(m, url, body) => tourSave(m[1], body), 'a'],
  ['POST', /^\/comment-style\/check$/, async(m, url, body) => ({ problems: commentStyleProblems(String(body?.body || ''), await commentStyle(), { review: !!body?.review }) }), 'p'],
  ['POST', /^\/ci\/flakes$/, async(m, url, body) => ciFlakeAdd(body || {}), 'p'],
  ['DELETE', /^\/ci\/flakes\/([a-z0-9-]+)$/, async(m) => ({ flakes: await ciFlakesWrite((await ciFlakes()).filter((f) => f.id !== m[1])) }), 'p'],
  ['POST', /^\/ci\/flakes\/([a-z0-9-]+)\/seen$/, async(m, url, body) => ciFlakeSeen(m[1], body || {}), 'p'],
  ['GET', /^\/my-work\/pr\/(\d+)\/ci\/(\d+)$/, async(m, url) => ciFailureDetail(await prRepoOf(url, m[1]), Number(m[1]), Number(m[2])), 'p'],
  ['GET', /^\/my-work\/pr\/(\d+)\/ci\/(\d+)\/log$/, async(m, url) => ciFailureLog(await prRepoOf(url, m[1]), Number(m[1]), Number(m[2])), 'p'],
  ['GET', /^\/my-work\/dependabot$/, async(m, url) => fetchDependabot(await repoOf(url)), 'p'],
  ['GET', /^\/my-work\/dependabot\/pr\/(\d+)\/review-context$/, async(m, url) => dependabotReviewContext(await repoOf(url), Number(m[1])), 'p'],
  ['GET', /^\/my-work\/dependabot\/reviews$/, () => ({ reviews: readStoreDoc(dependabotFile()) || {} }), 'p'],
  ['PUT', /^\/my-work\/dependabot\/reviews\/(\d+)$/, async(m, url, body) => {
    const all = readStoreDoc(dependabotFile()) || {};

    all[m[1]] = { ...(all[m[1]] || {}), ...body, pr: Number(m[1]), updatedAt: new Date().toISOString() };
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
  ['GET', /^\/strata\/backup$/, (m, url) => strataBackupAnswer(url), 'p'],
  ['POST', /^\/strata\/backup$/, async(m, url, body) => {
    if (body?.local === true) {
      strataBackupLocal();
    } else {
      await strataBackupNow('asked', body?.repo || '');
    }

    return strataBackupAnswer();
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
  { method: 'GET', pattern: /^\/events\/stream\/?$/, cls: 'p' },
  { method: 'GET', pattern: /^\/agents-api\/([a-z-]+)$/, cls: 'p' },
  { method: 'GET', pattern: /^\/share\/([a-z0-9][a-z0-9-]*)\/([a-z0-9][a-z0-9-]*)\.tar\.gz$/, cls: 'p:share1' },
  { method: 'GET', pattern: /^\/workspace\/(set\/)?([a-z0-9][a-z0-9-]*)\/media$/, cls: 'p:media1' },
  { method: 'GET', pattern: /^\/strata\/images\/([\w-]+)(\/thumbnail)?$/, cls: 'p' },
  { method: 'GET', pattern: /^\/jira-attachment\/(\d+)(?:\/.*)?$/, cls: 'p' },
  { method: 'GET', pattern: /^\/workspace\/(set\/)?([a-z0-9][a-z0-9-]*)\/media\/file$/, cls: 'p:media1' },
  { method: 'POST', pattern: /^\/conversations\/(agent(?:_[a-z0-9-]+)?-\d+|p-[a-z0-9-]+(?:_[a-z0-9-]+)?-\d+)\/image$/, cls: 'p:conv1' },
  // The sockets (server.on('upgrade')): an upgrade is a GET.
  { method: 'GET', pattern: /^\/events\/?$/, cls: 'p' },
  { method: 'GET', pattern: /^\/conversations\/(agent(?:_[a-z0-9-]+)?-\d+|p-[a-z0-9-]+(?:_[a-z0-9-]+)?-\d+)\/terminal(?:\/([A-Za-z0-9_-]+))?$/, cls: 'p:conv1' },
  { method: 'GET', pattern: /^\/conversations\/(agent(?:_[a-z0-9-]+)?-\d+|p-[a-z0-9-]+(?:_[a-z0-9-]+)?-\d+)\/chat(?:\/([A-Za-z0-9_-]+))?$/, cls: 'p:conv1' },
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
 * it without waiting for its next start. A seed without that file is tried again after the gap. Run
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
    const lacked = had ? WS_TERMINAL_FILES.filter((f) => typeof had.data?.[f] !== 'string').join(', ') : '';

    terminalRepairs.set(`dev-${ name }`, Date.now());
    await wsFinishNamespace(name, '', () => {})
      .then(() => console.log(`[dev-api] dev-${ name } ${ lacked ? `had a ${ WS_TERMINAL_MAP } without ${ lacked }` : `had no ${ WS_TERMINAL_MAP }` }: its terminal scripts and ServiceAccount are written again`))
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
  kube.add('toolNamespaces', {
    path:     '/api/v1/namespaces',
    query:    label(LABEL_TOOL),
    onChange: (type, ns, prev) => toolsMoved(type === 'SYNCED' ? '' : ns?.metadata?.labels?.[LABEL_TOOL_OF] || prev?.metadata?.labels?.[LABEL_TOOL_OF] || ''),
  });
  kube.add('agentDefs', { path: `/api/v1/namespaces/${ NAMESPACE }/configmaps`, query: label('dev.rancher.io/kind=agent'), onChange: () => hubPublish((p) => p === '/automations/defs') });
  // The Apps, since step 11: an App's definition changing is what renders its Installations again.
  kube.add('apps', { path: APPS, onChange: () => rendersSoon() });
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
  [/^\/vpn$/, (status) => vpnWatchEvery(status, vpnLoggingIn > 0)],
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
  const key = `${ client.owner }\u0000${ path }`;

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

  const key = `${ client.owner }\u0000${ path }`;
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

  ownerOfCaller(req).then((owner) => {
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
   * wrong one. A browser coming through the apiserver's proxy has no pod behind it and
   * resolves to the empty owner, which is every page and is exactly what makes sharing the
   * read safe; anything inside the cluster resolves to itself and gets its own loop.
   *
   * The socket is still paused here - nothing reads it until the `data` handler below goes on -
   * so nothing is missed while this is in flight.
   */
  const owner = await ownerOfCaller(req).catch(() => '');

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
        .map((p) => `${ client.owner }\u0000${ p }`));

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

const auto = {
  holder:    false,
  loadedAt:  0,
  diskMark:  '',
  appended:  0,
  events:    [],
  ids:       new Set(),
  state:     null,
  defs:      { at: 0, list: [], version: -1 },
  cronSlot:  '',
  stagesAt:  0,
  polling:   false,
  pollNext:  0,
  pollFrom:  0,
  // From one, so a restart - every publish is one - reads what moved rather than everything.
  polls:     1,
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
};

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

const autoPath = (...parts) => path.join(AUTO_DIR, ...parts);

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
// carries setups and removals, renders, stops idle workspaces, folds the conversation listing, rolls the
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
  if (resourceWatch.loops.size) {
    stopResourceWatches();
  }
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
  const list = held ? { items: held } : await k8s(`/api/v1/namespaces/${ NAMESPACE }/configmaps?labelSelector=dev.rancher.io%2Fkind%3Dagent`);
  const defs = (list.items || []).map((cm) => {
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
 */
async function startAutoRun(def, run, event = null, context = null) {
  const dir = autoPath('runs', run.id);
  const there = `${ AUTO_DIR_IN_AGENT }/runs/${ run.id }`;

  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'event.json'), JSON.stringify(event || {
      source: 'manual', name: run.trigger, at: run.startedAt, payload: context || {},
    }, null, 2));
    const pod = await agentPod();

    if (!pod) {
      throw new Error('The agent pod is not running, so there is nowhere to run this.');
    }
    const ns = pod.metadata.namespace;
    const name = pod.metadata.name;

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
      const out = await podExec(ns, name, AGENT_CONTAINER, [
        '/bin/sh', '-c', 'setsid nohup setpriv --reuid=1000 --regid=1000 --init-groups /bin/sh "$1/run.sh" </dev/null >/dev/null 2>&1 & echo STARTED', 'start', there,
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
      const item = doc?.items?.[run.conversation];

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
      await githubCall('/github/mark', { method: 'POST', owner: '', body: { items: marks, why: 'events-poll' } }).catch(() => {});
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

/** The side reads and the pickers, through external-services-api; a side read that moves the queue pushes it. */
const myWorkSide = myWorkReads({
  graphql: (query, variables) => graphqlPartial(query, variables),
  rest:    (apiPath) => ghRest('GET', apiPath),
  changed: () => myWorkQueuePublish(),
});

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

/** GET /my-work/queue: the poll's snapshot as My Work's sections (myWorkQueue), from any process. */
async function myWorkQueueAnswer() {
  autoFresh();
  const { pool, boards } = await myWorkSide.sides();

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
  await myWorkSide.sides({ force: true });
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
    myWorkSide.boardMoved(String(body.item?.repo || ''), Number(body.item?.number), answer.answer);
  }
}

/** How soon after a page's write the poll looks: long enough for GitHub's search to have it. */
const MY_WORK_WRITE_POLL_MS = 5_000;

/** The Jira queue, held a minute and shared: what one read of myself and the five filters said. */
const JIRA_QUEUE_HOLD_MS = 60_000;
const jiraQueueHeld = { at: 0, answer: null, flight: null };

/**
 * GET /my-work/jira/queue: `myself` and one search per filter (jira-queue.mjs), through
 * external-services-api, held JIRA_QUEUE_HOLD_MS for every page; `?fresh=1` reads it again now. A
 * read that fails is thrown, not held, so the page keeps the queue it drew and says why.
 */
async function myWorkJiraQueue(fresh = false) {
  if (!fresh && jiraQueueHeld.answer && Date.now() - jiraQueueHeld.at < JIRA_QUEUE_HOLD_MS) {
    return jiraQueueHeld.answer;
  }
  jiraQueueHeld.flight ||= jiraQueueRead({
    jira: (pathAndQuery) => jiraFetch(pathAndQuery), base: jiraBase(), daysSince: businessDaysSince, queue: devSettings().jiraQueue,
  })
    .then((answer) => {
      Object.assign(jiraQueueHeld, { at: Date.now(), answer });

      return answer;
    })
    .finally(() => {
      jiraQueueHeld.flight = null;
    });

  return jiraQueueHeld.flight;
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

  return { repo, issues: numbers.length ? await myWorkSide.tracked(repo, numbers) : [] };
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
  const events = stageEvents(auto.state.stages, after, new Date().toISOString());

  wsStatus.stored = after;
  auto.state.stages = slimStages(after);
  auto.stagesAt = Date.now();
  await recordAutoEvents(events);
  autoSaveState();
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
  if (events.length) {
    await recordAutoEvents(events);
  }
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
    answer = await githubCall(`/github/items/${ line.repo }/${ line.number }?peek=1`, { owner: '', what: 'githubPeek' });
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
  const pod = await agentPod();

  if (pod) {
    // The run's directory is built inside the shell from the id rather than passed whole, so this
    // shell's own command line never contains the path pkill is looking for.
    await podExec(pod.metadata.namespace, pod.metadata.name, AGENT_CONTAINER, [
      '/bin/sh', '-c', 'P="/workspaces/.automations/runs/$1/"; pkill -TERM -f "$P"; sleep 2; pkill -KILL -f "$P"; echo ok', 'stop', id,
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

    if (!REPO_NAME.test(repo)) {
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
    list.set(name, {
      name, repo: ws.repo || DEFAULT_REPO, role: String(inst.metadata?.labels?.[LABEL_ROLE] || ''), gen: String(inst.metadata?.uid || ''), identity: identityOf(inst),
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
  if (!auto.holder || !auto.state) {
    return;
  }
  const events = stageEvents(auto.state.stages, merged, new Date().toISOString());

  auto.state.stages = slimStages(merged);
  auto.stagesAt = Date.now();
  await recordAutoEvents(events);
  autoSaveState();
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
        await (bug ? readWorkspaceTicket(bug, i) : readWorkspaceGithub(w, i));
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

const resourceWatch = {
  /** pathKey -> { abort, live, error, since } */
  loops:     new Map(),
  /** steve type -> { at, path, namespaced } | { at, error } */
  types:     new Map(),
  /** Kept on the disk: pathKey -> { id -> { rv, n, ns } }, and triggerKey -> { id -> matched }. */
  seen:      null,
  dirty:     false,
  /** automation -> start times, for the burst limit. */
  starts:    new Map(),
};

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
      return !!script.runInNewContext({ resource: JSON.parse(JSON.stringify(resource)), event }, { timeout: 50 });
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
        headers: { authorization: `Bearer ${ TOKEN }` }, signal: loop.abort.signal,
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
  return agentsApiClient.write(path, payload, opts);
}

/**
 * A new conversation, its id allocated in the agent pod and its title written: `{ id, title }`. With
 * `launch` (launchOfAsk) what its CLI starts with goes beside it, for every start of its pane; one that
 * could not be written leaves the CLI's own defaults, which is said and is not a reason to fail.
 */
async function newConversation({
  workspace = '', location = '', title = '', launch = null,
} = {}) {
  const made = await agentsApiWrite('/conversations/new', { workspace, location, title });

  if (!CONVERSATION_ID.test(String(made?.id || ''))) {
    throw new Error(`The agent pod answered "${ String(made?.id || '').slice(0, 80) }" when asked for a conversation.`);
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

  return patient ? agentsApiClient.patiently(route, write) : write();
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
  listingTick(ended ? { fresh: true } : { read: false, one: id })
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
async function conversationCreate(body) {
  const ask = conversationRequest(body);

  if (ask.workspace && wsDeletingNames().has(ask.workspace)) {
    throw failure(409, `${ ask.workspace } is being deleted, so nothing is started in it.`);
  }
  // An ask of the Assistant's (spec step 2b) is held to the day's limit on asks, here where every one is made.
  const asked = !ask.workspace && locationSlug(ask.from) === 'assistant';

  if (asked) {
    const cap = await assistantCapToday();

    if (!cap.ok) {
      throw failure(429, cap.why);
    }
  }
  const launch = await launchOfAsk(ask.cli, ask.launch);
  const { id, title } = await newConversation({
    workspace: ask.workspace, location: locationSlug(ask.from), title: ask.title, launch,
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
  const prepared = ask.start && ask.prepare && ask.workspace ? await conversationPrepare(ask.workspace) : undefined;

  if (ask.start) {
    await conversationPaneStart(id, launch.cli).catch((e) => {
      conversationsRing(id);
      throw failure(paneStartStatus(e), `${ id } was made, but its pane did not start: ${ e.message || e }`);
    });
  }
  conversationsRing(id);
  await conversationsListFresh(id);

  return {
    id,
    title,
    workspace: ask.workspace,
    cli:       launch.cli,
    ...Object.fromEntries(['model', 'effort', 'mode'].filter((k) => launch[k]).map((k) => [k, launch[k]])),
    started:   ask.start,
    ...(prepared === undefined ? {} : { prepared }),
    ...(queued ? { queued } : {}),
  };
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
  conversationsRing(id);
  await conversationsListFresh(id);

  return { id, resting: true };
}

/** `DELETE /conversations/{id}`: its pane, its directory and what was waiting for it, as housekeeping ends one. */
async function conversationEnd(id) {
  if (!(await endHeldConversation(id))) {
    throw failure(502, `${ id } could not be ended: agents-api did not say it was.`);
  }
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
  const held = agentsHeld.conversations.get(id) || null;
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

/** `POST /conversations/{id}/image?name=`: the image's bytes, written where its pane can attach it. `path` is for the message. */
async function conversationImage(id, name, bytes) {
  if (!bytes.length) {
    throw failure(400, 'There is no image: send its bytes as the body.');
  }
  const written = await agentsApiWrite(`/conversations/image?${ new URLSearchParams({ id, name: String(name || '') }) }`, {}, { bytes });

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
function workspacesForAnswer(url) {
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

  return {
    repo:       repo || (bug ? '' : DEFAULT_REPO),
    pr,
    issue,
    bug,
    workspaces: workspacesWith(want).map((w) => ({
      name: w.name, repo: w.repo || '', createdAt: w.createdAt, ...identityRow(w.identity),
    })),
  };
}

// -- The workspace's own objects -------------------------------------------------------------

/** The person's own workspace Installations, newest first: their last Rancher, and who they are. */
function ownWorkspaces(instances) {
  return (instances || [])
    .filter((i) => i.metadata?.labels?.[LABEL_WORKSPACE] && i.spec?.app === LTE_APP)
    .sort((a, b) => String(b.metadata?.creationTimestamp || '').localeCompare(String(a.metadata?.creationTimestamp || '')));
}

/** The Installation: the workspace itself. Its Bundle is the next step's. */
async function wsMakeInstallation(name, asked, owner, instances) {
  const app = asked.app || LTE_APP;
  const known = await apps();

  if (!known.some((a) => a.id === app)) {
    throw failure(400, `There is no Apps Plus app called ${ app }. There is ${ known.map((a) => a.id).join(', ') || 'none' }.`);
  }
  const recent = ownWorkspaces(instances)[0];
  const rancherUrl = asked.rancherUrl || String(recent?.spec?.values?.rancherUrl || '');
  const who = owner || String(recent?.metadata?.labels?.['dev.rancher.io/owner'] || '');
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

/** A render that wrote nothing and waits: noted, and for the setup a failure its step tries again. */
function renderWaiting(name, why, detail) {
  renderNoted(name, why, 'waiting', detail);
  if (why === 'setup') {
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
 * tree-links gate will not restart yet (P1.9a). The setup's own render throws for that, so its step is
 * tried again; the render check asks again after RENDER_RETRY_MS.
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

    // Every Bundle read and every restart asked about first, and written after (P1.9a): a workspace whose pod may
    // not restart yet gets none of the render, and keeps its stamp, so it is asked again.
    for (const namespace of namespaces) {
      const held = await k8s(`${ FLEET_BUNDLES(namespace) }/${ bundleName }`).catch((e) => (e.status === 404 ? null : Promise.reject(e)));
      const want = wanted.find((w) => w.namespace === namespace);

      helds.set(namespace, held);
      if (want && held && !renderSame(held, want.spec)) {
        const gate = await renderRollGate(treeLinksGate, app, instance, held, want.spec);

        if (!gate.roll) {
          return renderWaiting(name, why, `${ name } waits to restart its pod: ${ gate.why || gate.waiting }`);
        }
      }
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
  await create(`/apis/rbac.authorization.k8s.io/v1/namespaces/${ namespace }/rolebindings`, {
    apiVersion: 'rbac.authorization.k8s.io/v1',
    kind:       'RoleBinding',
    metadata:   { namespace, name: WS_SA },
    roleRef:    { apiGroup: 'rbac.authorization.k8s.io', kind: 'ClusterRole', name: 'edit' },
    subjects:   [{ kind: 'ServiceAccount', name: WS_SA, namespace }],
  });
  // The agent pod's own copy of the terminal scripts, which is the one this release keeps.
  const seed = (await k8s(`/api/v1/namespaces/${ AGENT_NAMESPACE }/configmaps/agent`).catch(() => null))?.data || {};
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

  if (trimmed) {
    await k8s(`/api/v1/namespaces/${ namespace }`, { method: 'PATCH', body: JSON.stringify({ metadata: { annotations: { [TITLE_ANNOTATION]: trimmed } } }) }).catch(() => {});
  }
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
const WS_PROOF_KEY_PATH = `/api/v1/namespaces/${ NAMESPACE }/secrets/${ PROOF_KEY_SECRET }`;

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
async function wsRancherToken(target, workspace, host) {
  // The person's own kept token first (multi-user P1.6a): the helper fetches it from ext-api under the setup proof, so
  // it is in no exec's arguments; dev-api reads only where it was minted, as one more Rancher to try it on.
  const owner = String((await k8s(`${ INSTANCES }/${ workspace }`).catch(() => null))?.metadata?.labels?.['dev.rancher.io/owner'] || '');
  const userId = owner ? await wsPersonId(owner) : '';
  const kept = userId ? await personNamespaceTokenRead({ k8s, userId }).catch(() => null) : null;

  if (kept) {
    const said = String(await inWorkspacePod(target, workspace, firstWorkingTokenScript([], [host, kept.rancher], { helper: true }), false, { proof: true })).trim().split('\n').pop() || '';
    const [token = '', answered = ''] = said.split(' ');

    if (PERSON_ID_TOKEN_SHAPE.test(token)) {
      return { token, host: answered, handed: false };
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
  const version = seedMark(await seedVersion(), ctx, workspace);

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
    // No token in it (spec 2.7.12): the script asks the helper, under this step's proof, only to check one answers.
    rancher:       '',
    rancherHelper: true,
    github,
    login,
    ...(helper ? { helper } : {}),
    // The Rancher the token answered on, as the fallback the environment files it under.
    browser:    found.host || host,
    // A leased workspace drives the shared browser; an all-in-one one has its own beside it.
    browserCdp: identity.leased ? `${ await cdpBase() }` : 'http://localhost:9222',
    githubCdp:  GITHUB_BROWSER_CDP,
    devApi:     DEV_API_FOR_PODS,
  }), 'ENV-OK', false, { proof: true });
  if (!checkout) {
    return;
  }
  // The commit author is the workspace's own person's (onboarding P3, 3.3): what they confirmed before their first
  // fix, from their own store, never the standing owner's. A workspace with no owner label keeps the old rule.
  const authorOwner = String(instance?.metadata?.labels?.['dev.rancher.io/owner'] || '');
  const name = await secretFromStores('GIT_NAME', authorOwner).catch(() => '');
  const email = await secretFromStores('GIT_EMAIL', authorOwner).catch(() => '');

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
    out = String(await inWorkspacePod(target, workspace, script, true));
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
    const [main, index] = await Promise.all([releaseRunnerVersionAt('main').catch(() => ''), releaseRunnerIndex({ fresh: true })]);

    return releaseRunnerShipPrompt({ workspace, main, newest: index.newest });
  }
  // The person's edit of the action (action-registry.mjs's ids), filled with what is known here; else what shipped.
  const vars = {
    repo, workspace, pr: pr > 0 ? `#${ pr }` : '', prNumber: pr > 0 ? String(pr) : '', issue: issue > 0 ? `#${ issue }` : '', issueNumber: issue > 0 ? String(issue) : '',
    subject: pr > 0 ? `${ repo } PR #${ pr }` : `${ repo } issue #${ issue }`, context: pr > 0 ? `$CLAUDE_HARNESS_API/my-work/pr/${ pr }` : '', contextClause: pr > 0 ? ` - its context: $CLAUDE_HARNESS_API/my-work/pr/${ pr }.` : '.',
  };

  if (template === 'fix') {
    if (!(issue > 0)) {
      throw failure(400, 'A "fix" message is about an issue: send "issue", or name the workspace for one.');
    }
    const edited = await actionsEditedBody('fix-issue');

    return edited ? expandTemplate(edited, vars) : fixPrompt(issue, repo);
  }
  if (template === 'doc') {
    // My Work's "Start doc" (docs-work.mjs): the workspace is a checkout of the docs repository, and the issue is
    // one of the repository whose docs it holds, so the words name that one.
    const code = docMessageCheck(repo, issue, workspace);
    const edited = await actionsEditedBody('doc-issue');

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
    const edited = await actionsEditedBody(template === 'review' ? 'full-review' : 'review-new-commits');

    if (edited) {
      return expandTemplate(edited, vars);
    }

    return template === 'review' ? reviewPrompt(pr, repo) : reviewAgainPrompt(pr, repo);
  }
  const edited = await actionsEditedBody('address-feedback') || (await promptOverrides().catch(() => ({})))?.answerFeedback || ANSWER_FEEDBACK_TEMPLATE;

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
async function workspaceRequest(body, req, { wait = 0 } = {}) {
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
      instance = await wsMakeInstallation(name, { ...asked, app }, await secretOwnerOf(req).catch(() => ''), instances);
      created = true;
    } else if (asked.role && instance.metadata?.labels?.[LABEL_ROLE] !== asked.role) {
      await workspaceRole(name, asked.role).catch(() => {});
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
    const key = `${ target.pod }:${ target.restarts }:${ seedMark(await seedVersion(), opts.context || identityContext(workspaceIdentity(name)), name) }`;
    const held = wsSetup.prepared.get(name);

    if (!fresh && !force && held?.key === key && Date.now() - held.at < 60 * 60_000) {
      return { skipped: true };
    }
    await wsPrepare(target, name, opts, say, { strict });

    return { skipped: false };
  });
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
 * repository, or a save another process served, within SEED_ROLLOUT_EVERY_MS.
 */
const SEED_ROLLOUT_FILE = path.join(WORKSPACES_ROOT, '.seed-rollout.json');
const SEED_ROLLOUT_EVERY_MS = 60_000;

function readSeedRollout() {
  try {
    return JSON.parse(fs.readFileSync(SEED_ROLLOUT_FILE, 'utf8'));
  } catch {
    return null;
  }
}

const skillRollout = seedRollout({
  version: () => seedVersion(),
  running: () => (registrarDoc?.workspaces || [])
    .filter((w) => (w.cluster || 'local') === 'local' && !w.preview && w.state === 'running')
    .map((w) => w.name),
  prepare: async(name) => {
    const { skipped } = await workspacePrepare(name);

    console.log(`[dev-api] skill rollout: ${ name } ${ skipped ? 'already had this seed' : 'prepared' }`);
  },
  load: readSeedRollout,
  save: (record) => {
    try {
      fs.writeFileSync(SEED_ROLLOUT_FILE, JSON.stringify(record));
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
function seedRolloutAnswer() {
  return auto.holder ? skillRollout.answer() : (readSeedRollout() || skillRollout.answer());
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
/** The idle clocks (idle-stop.mjs), kept by the lease holder: when each workspace was first seen idle, and when a page last said it was looking. */
const wsIdle = { since: new Map(), viewed: new Map(), stopping: new Set() };

/**
 * Stop the workspaces nobody is using: once a minute, on the lease holder, what the sidebar's
 * autoStopIdle did in every tab until step 11 (idle-stop.mjs says what is stopped and why).
 */
async function idleStopTick() {
  if (!auto.holder) {
    return;
  }
  const now = Date.now();

  for (const [name, at] of wsIdle.viewed) {
    if (now - at >= IDLE_VIEW_MS) {
      wsIdle.viewed.delete(name);
    }
  }
  const { workspaces } = await registrarAnswer();

  // Only a workspace from before leasing runs anything to stop: with none, nothing is read. Leased is the
  // row's label (step 17), so a leased workspace whose name had no room for `lte-` is still leased.
  if (!workspaces.some((w) => !identityOf(w).leased)) {
    wsIdle.since.clear();

    return;
  }
  // Blind is not idle: with the listing stopped, failing or not yet run, every agent would read as `none`.
  const fresh = freshness();

  if (!fresh.watchedAt || fresh.stale || fresh.ok === false) {
    return;
  }
  for (const name of idleStops(workspaces, await agentsByWorkspace(), {
    now, since: wsIdle.since, viewed: wsIdle.viewed, stopping: wsIdle.stopping,
  })) {
    wsIdle.stopping.add(name);
    workspaceRunning(name, false)
      .then(() => console.log(`[dev-api] stopped ${ name }: its agent has been idle for ${ IDLE_STOP_MS / 60_000 } minutes and no page is showing it`))
      .catch((e) => console.error(`[dev-api] stopping idle ${ name }:`, e.message || e))
      .finally(() => wsIdle.stopping.delete(name));
  }
}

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

async function addressFeedbackHere(workspace, repo, number) {
  try {
    const answer = await workspaceRequest({
      name:    workspace,
      repo,
      create:  false,
      message: {
        template: 'address-feedback', pr: number, find: 'any', newTitle: `Feedback on #${ number }`, from: `pr-${ number }-feedback`,
      },
    }, null, { wait: WS_AUTOMATION_WAIT_S });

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

function addressFeedbackOnce(workspace, repo, number) {
  if (!feedbackFlights.has(workspace)) {
    feedbackFlights.set(workspace, addressFeedbackHere(workspace, repo, number).finally(() => feedbackFlights.delete(workspace)));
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

const VPN_DOC = 'dev-vpn-state';
const VPN_DOC_KEY = 'vpn.json';
/** An ask waits this long for a login before it lapses and stops prompting. */
const VPN_ASK_MS = 60 * 60_000;
const VPN_SECRETS = {
  remote: 'VPN_REMOTE', username: 'VPN_USERNAME', password: 'VPN_PASSWORD', ca: 'VPN_CA', ta: 'VPN_TLS_AUTH',
};
let vpnTokenHeld = '';
let vpnAppliedAt = 0;

/**
 * A lab machine to knock on (VPN_PROBE in the secret store, host:port): whether the lab answers from here, by
 * whatever route. The node's egress is every pod's, so another way in (the person's desktop VPN, while the
 * cluster's node runs on that desktop) reaches it too - and then nobody needs to be asked to log in to this one.
 * With no probe set, the lab is never taken to answer by another route.
 */
async function labAnswers(timeoutMs = 3_000) {
  const probe = vpnProbe(await secretFromStores('VPN_PROBE').catch(() => ''));

  if (!probe) {
    return false;
  }

  return new Promise((resolve) => {
    const socket = net.connect(probe.port, probe.host);
    const done = (ok) => {
      socket.destroy();
      resolve(ok);
    };

    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

/** dev-api's token for the pod's controller: in its Secret, or made now. */
async function vpnToken() {
  if (!vpnTokenHeld) {
    const secret = await k8s(`/api/v1/namespaces/${ NAMESPACE }/secrets/${ VPN_NAME }-token`).catch(() => null);

    vpnTokenHeld = secret?.data?.token ? Buffer.from(secret.data.token, 'base64').toString('utf8') : crypto.randomBytes(24).toString('hex');
  }

  return vpnTokenHeld;
}

/** The pod, its files, its token and its Service, made or brought up to date; at most every ten minutes. */
async function ensureVpnPod(force = false) {
  if (!force && Date.now() - vpnAppliedAt < 10 * 60_000) {
    return;
  }
  const token = await vpnToken();

  for (const object of vpnObjects({ namespace: NAMESPACE, token })) {
    await applyObject(object);
  }
  vpnAppliedAt = Date.now();
}

/** A call to the pod's controller, which only dev-api's token opens. */
async function vpnControl(method, route, body = null, timeoutMs = 8_000) {
  const response = await fetch(`http://${ VPN_NAME }.${ NAMESPACE }.svc:${ VPN_CONTROL_PORT }${ route }`, {
    method,
    headers: { authorization: `Bearer ${ await vpnToken() }`, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal:  AbortSignal.timeout(timeoutMs),
  });
  const answer = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw failure(response.status === 400 ? 400 : 502, answer.error || `The VPN pod answered ${ response.status }.`);
  }

  return answer;
}

/**
 * The four from the secret store: the login needs all of them. A store that could not be read throws
 * rather than reading as four empty keys - "set them in Settings" for keys that are there sent the person
 * to a page with nothing to fix, and kept the login prompt from offering the code field at all.
 */
async function vpnSecrets(caller = '', fresh = false) {
  if (fresh) {
    secretStores.forget();
  }
  const out = {};

  for (const [name, key] of Object.entries(VPN_SECRETS)) {
    out[name] = await secretFromStores(key, caller);
  }

  return out;
}

/** The secret store's keys a login needs and it does not hold. */
function vpnMissing(secrets) {
  return Object.entries(VPN_SECRETS).filter(([name]) => !secrets[name] || (name === 'remote' && !vpnRemotes(secrets[name]).length)).map(([, key]) => key);
}

/**
 * vpn.json, held: dev-api is the only thing that writes it, and it keeps what it wrote (vpnWriteDoc).
 * Read again after VPN_DOC_HOLD_MS for an ask taken by the other dev-api while two overlap during
 * a publish.
 */
const VPN_DOC_HOLD_MS = 5 * 60_000;
const vpnDocHeld = heldFor(VPN_DOC_HOLD_MS, () => readDoc(VPN_DOC, VPN_DOC_KEY));

async function vpnDoc() {
  const doc = (await vpnDocHeld.get().catch(() => null)) || {};
  const asks = (Array.isArray(doc.asks) ? doc.asks : []).filter((a) => Date.now() - (Date.parse(a.at) || 0) < VPN_ASK_MS);

  return { ...doc, asks };
}

/** Write vpn.json, keep it, and tell the pages watching /vpn. */
async function vpnWriteDoc(doc) {
  await writeDoc(VPN_DOC, VPN_DOC_KEY, doc);
  vpnDocHeld.put(doc);
  vpnChanged();
}

/** Logins under way here: while there is one, /vpn is read on its short floor (vpnWatchEvery). */
let vpnLoggingIn = 0;

/** /vpn has moved: the pages watching it read it now rather than at its floor. */
function vpnChanged() {
  hubPublish((p) => p === '/vpn');
}

/**
 * Where the VPN is: the controller's state when the pod answers, `starting` while it is being made,
 * `off` when there is none; the asks still waiting, and whether a login could be made at all.
 */
async function vpnStatus() {
  const [doc, secrets] = await Promise.all([vpnDoc(), vpnSecrets().catch((e) => ({ unread: String(e?.message || e) }))]);
  const live = await vpnControl('GET', '/status', null, 3_000).catch(() => null);
  const deployment = live ? null : await k8s(`/apis/apps/v1/namespaces/${ NAMESPACE }/deployments/${ VPN_NAME }`).catch(() => null);
  const phase = live?.phase || (deployment ? 'starting' : 'off');
  const connected = phase === 'connected';
  const missing = secrets.unread ? [] : vpnMissing(secrets);

  return {
    phase,
    // The pod's own word whenever it answers; the guesses below are only for a pod that does not.
    note:       live ? live.note || '' : deployment ? 'The VPN pod is starting.' : 'Not started: the first ask or login starts it.',
    since:      live?.since || '',
    address:    live?.address || '',
    server:     live?.server || '',
    // null when the store could not be read just now: not known, and a login reads it again.
    configured: secrets.unread ? null : !missing.length,
    missing,
    ...(secrets.unread ? { secretsUnread: secrets.unread } : {}),
    // An ask is news only while the tunnel is down, and only if it came after the last "not now".
    asks:       connected ? [] : doc.asks.filter((a) => !doc.dismissedAt || a.at > doc.dismissedAt),
    lastLogin:  doc.lastLogin || null,
    log:        (live?.log || []).slice(-12),
  };
}

/** Something wants the lab: remembered, so the person is asked to log in, unless it is already up. */
async function vpnRequest(req, body = {}, waitSeconds = 0) {
  const caller = await callerOf(req);
  const who = caller.workspace || String(body.from || '').slice(0, 80) || 'something on the cluster';
  let status = await vpnStatus();

  if (status.phase === 'connected') {
    return { connected: true, since: status.since, note: `The VPN is up (since ${ status.since }): the lab is reachable from every pod.` };
  }
  if (await labAnswers()) {
    return { connected: true, via: 'another route', note: 'The lab already answers from here (another VPN is up), so nobody was asked to log in.' };
  }
  await ensureVpnPod().catch(() => {});
  const doc = await vpnDoc();
  const ask = { who, reason: String(body.reason || '').slice(0, 200), at: new Date().toISOString() };

  await vpnWriteDoc({ ...doc, asks: [...doc.asks.filter((a) => a.who !== who), ask] });
  const until = Date.now() + Math.min(Math.max(Number(waitSeconds) || 0, 0), 600) * 1000;

  while (Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    status = await vpnStatus();
    if (status.phase === 'connected') {
      return { connected: true, since: status.since, note: 'The person logged in: the VPN is up, and the lab is reachable from every pod.' };
    }
  }

  return {
    connected: false,
    waiting:   true,
    note:      status.configured === false
      ? `The VPN is down and cannot be logged in to yet: ${ status.missing.join(', ') } ${ status.missing.length === 1 ? 'is' : 'are' } not in the secret store yet. The person has been asked to connect a VPN.`
      : 'The VPN is down. The person has been asked to log in on the dashboard; ask again (or pass ?wait=) once they have.',
  };
}

/** The person's login: their stored username, password and profile, and the code they typed now. */
async function vpnLogin(req, body = {}) {
  const otp = String(body.otp || '').trim();

  if (!/^[0-9A-Za-z]{4,12}$/.test(otp)) {
    throw failure(400, 'Send the one-time code: {otp}.');
  }
  const secrets = await vpnSecrets(await secretOwnerOf(req), true).catch((e) => {
    throw failure(Number(e?.status) === 409 ? 409 : 503, `Your secret store could not be read, so nothing was sent to the VPN: ${ e?.message || e }`);
  });
  const missing = vpnMissing(secrets);

  if (missing.length) {
    throw failure(409, `Connect a VPN first: ${ missing.join(', ') } ${ missing.length === 1 ? 'is' : 'are' } not saved.`);
  }
  // Said now and again at the end, and read on the short floor in between: the pod starting and the
  // tunnel coming up are steps nothing here is told about.
  vpnLoggingIn++;
  vpnChanged();
  try {
    await ensureVpnPod(true);
    // The pod may be new: openvpn and tinyproxy are installed as it starts.
    for (let i = 0; i < 45; i++) {
      if (await vpnControl('GET', '/status', null, 2_000).then(() => true, () => false)) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
    const state = await vpnControl('POST', '/login', {
      username: secrets.username, password: secrets.password, ca: secrets.ca, ta: secrets.ta, otp, waitMs: 45_000, server: { remotes: vpnRemotes(secrets.remote) },
    }, 60_000);

    if (state.phase === 'connected') {
      const doc = await vpnDoc();

      await vpnWriteDoc({
        ...doc, asks: [], dismissedAt: '', lastLogin: { at: new Date().toISOString(), since: state.since },
      });
    }

    return state;
  } finally {
    vpnLoggingIn--;
    vpnChanged();
  }
}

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
    return serveAgentsApi(res, url);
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
      const picture = strataImage(await strataDb(strataStoreOf(url)), strataPicture[1], !!strataPicture[2]);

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
      send(res, 500, { error: e.message || String(e) });
    }

    return;
  }

  const jiraAsset = /^\/jira-attachment\/(\d+)(?:\/.*)?$/.exec(url.pathname);

  if (jiraAsset && req.method === 'GET') {
    try {
      // Fetched by external-services-api with the token since step B2, and typed there as Jira's
      // record of the attachment says; held whole here so the page gets a length, as it always did.
      const upstream = await extServices.raw(`/jira/attachments/${ jiraAsset[1] }`, { what: 'jira', owner: await ownerOfCaller(req), timeoutMs: 125_000 });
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
  const conversationImageTo = /^\/conversations\/(agent(?:_[a-z0-9-]+)?-\d+|p-[a-z0-9-]+(?:_[a-z0-9-]+)?-\d+)\/image$/.exec(url.pathname);

  if (conversationImageTo && req.method === 'POST') {
    try {
      return send(res, 200, await conversationImage(conversationImageTo[1], url.searchParams.get('name'), await readBytes(req, CONVERSATION_IMAGE_MAX)));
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
        const body = method === 'GET' ? {} : await readBody(req);

        // `req` last and unused by almost everything: only /whoami needs the request itself,
        // and threading it through is cheaper than a second dispatch for one route. The same
        // request is put in the async store so a credential fetched deep inside a handler can
        // be the caller's own - see callerRequest and ownerOfCaller.
        const answer = await callerRequest.run(req, () => handler(m, url, body, req));

        // A write the holder makes says which process made it, and whether it came passed on (step 12).
        return send(res, 200, writeForwardWanted(method, url.pathname) ? writeForwardServed(answer, { pod: AUTO_HOST, holder: auto.holder, hop: req.headers[WRITE_FORWARD_HOP] }) : answer);
      }
    }

    return send(res, 404, { error: 'No such path.' });
  } catch (e) {
    return send(res, e.status || 500, { error: e.message });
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
  const wantsTerminal = /^\/conversations\/(agent(?:_[a-z0-9-]+)?-\d+|p-[a-z0-9-]+(?:_[a-z0-9-]+)?-\d+)\/terminal(?:\/([A-Za-z0-9_-]+))?$/.exec(url.pathname);
  const wantsChat = /^\/conversations\/(agent(?:_[a-z0-9-]+)?-\d+|p-[a-z0-9-]+(?:_[a-z0-9-]+)?-\d+)\/chat(?:\/([A-Za-z0-9_-]+))?$/.exec(url.pathname);

  if (!(await upgradeGuarded(req, socket, url))) {
    return;
  }
  if (wantsEvents) {
    serveEvents(req, socket, head).catch(() => socket.destroy());
  } else if (wantsTerminal) {
    serveTerminal(req, socket, head, wantsTerminal[1], url, wantsTerminal[2]).catch(() => socket.destroy());
  } else if (wantsChat) {
    serveChat(req, socket, head, wantsChat[1], url, wantsChat[2]).catch(() => socket.destroy());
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
 * One of sessions.sh's housekeeping verbs in the agent pod by exec, with nothing if there is no pod
 * to ask. podExec hands back only stdout. A conversation's own lifecycle is agents-api's, not this.
 */
async function askAgentSessions(...args) {
  const pod = await agentPod();

  return pod ? podExec(pod.metadata.namespace, pod.metadata.name, AGENT_CONTAINER, ['/bin/sh', '/seed/sessions.sh', ...args], 30_000) : '';
}

/** How often the plan's usage is asked for, and what was last heard (persisted across restarts). See `/system/usage`. */
const PLAN_USAGE_DOC = 'dev-plan-usage';
const PLAN_USAGE_KEY = 'usage.json';
const PLAN_USAGE_EVERY_MS = 5 * 60_000;
const planUsage = { at: 0, value: null, reading: null, loaded: false };

/**
 * The aggregator's group and version, whose discovery answers whether its APIService is Available: handed in by the
 * page that installs dev-api (DEV_UI_AGG_GROUP_VERSION, from the aggregator's own names), so it is spelled once.
 * Without it the APIService's state is unknown, never guessed.
 */
const UI_AGG_HEALTH_GROUP = process.env.DEV_UI_AGG_GROUP_VERSION || '';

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
    UI_AGG_HEALTH_GROUP ? k8s(`/apis/${ UI_AGG_HEALTH_GROUP }`).then(() => 200, (e) => Number(e?.status) || 0) : Promise.resolve(undefined),
    k8s(`/apis/apps/v1/namespaces/${ AGENT_NAMESPACE }/deployments/${ AGENT_APP }`).catch((e) => (e?.status === 404 ? null : undefined)),
    maybe(k8s(`/api/v1/namespaces/${ AGENT_NAMESPACE }/pods?labelSelector=app%3D${ AGENT_APP }`).then((l) => l.items || [])),
    maybe(secretStores.get().then((l) => l.items || [])),
    // A command proof used twice (P1.6a), from external-services-api's count.
    maybe(extServices.call('/system/credentials', { owner: '', what: 'credentials' })),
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
    owner:   process.env.DEV_SECRET_OWNER || '',
    usage:   planUsage.value,
    callers: routeGuard.recent(),
    rolls:   treeLinksGate.report(),
    network: networkPolicyLoop.report(),
    credentials,
    apps,
    instances,
    workspaceApp: LTE_APP,
  });
}

const systemHealth = heldFor(SYSTEM_HEALTH_HOLD_MS, readSystemHealth);

/**
 * The plan's usage, read in the agent pod by its seed script, kept when it cannot be read again.
 *
 * As the pane user's HOME, since the login is that home's. The last line of stdout is the answer;
 * a seed older than the script, or an exec cut off, gives none and changes nothing.
 */
async function readPlanUsage() {
  const pod = await agentPod().catch(() => null);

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
  const before = planUsage.value?.claude;
  const beforeAgy = planUsage.value?.agy;
  // Numbers that are no longer current beat no numbers: the bar stays, and says how old it is.
  const claude = fresh.claude.week || !before?.week
    ? fresh.claude
    : { ...before, error: fresh.claude.error || 'could not be read', staleSince: planUsage.value.at };
  const agy = !fresh.agy
    ? (beforeAgy || null)
    : (fresh.agy.week || !beforeAgy?.week
      ? fresh.agy
      : { ...beforeAgy, error: fresh.agy.error || 'could not be read', staleSince: planUsage.value.at });

  planUsage.value = {
    claude,
    ...(agy ? { agy } : {}),
    at: (fresh.claude.week || fresh.agy?.week) ? fresh.at : (planUsage.value?.at || ''),
    ok: !!(claude.week || agy?.week),
  };
  if (planUsage.value.ok) {
    writeDoc(PLAN_USAGE_DOC, PLAN_USAGE_KEY, planUsage.value).catch(() => {});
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
  const swept = /^SWEPT (\d+) (\d+)$/m.exec(await askAgentSessions('sweep-images'));

  return swept ? { owned: Number(swept[1]), loose: Number(swept[2]) } : null;
}

async function reapTerminalClients() {
  const reaped = /^REAPED (\d+) (\d+)$/m.exec(await askAgentSessions('reap-clients'));

  return reaped ? { stuck: Number(reaped[1]), idle: Number(reaped[2]) } : null;
}

/**
 * Close the idle conversations. What counts as idle is seed/agent/rest-idle.mjs's to decide, because
 * only the agent pod can see the processes. Often, unlike the sweep, because a close that comes
 * late only costs memory and one that is always late costs it for everybody.
 */
const REST_EVERY_MS = 5 * 60_000;
const restIdle = singleFlight(async() => {
  const pod = await agentPod();

  if (!pod) {
    return;
  }
  const out = await podExec(pod.metadata.namespace, pod.metadata.name, AGENT_CONTAINER, ['/bin/sh', '/seed/sessions.sh', 'rest-idle'], 60_000);
  const rested = out.split('\n').filter((line) => line.startsWith('RESTED '));

  if (rested.length) {
    console.log('[dev-api] closed idle conversations:', rested.map((line) => line.slice(7).trim()).join(' '));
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

  // The shared browser's contexts: an idle workspace's closed with its tabs, and old strays in the default one.
  setInterval(() => browserContextsSweep().catch((e) => console.error('[dev-api] browser sweep failed:', e.message || e)), 5 * 60_000);

  // The live build, always on: kept running on lte-live by the Lease holder (liveAlwaysTick).
  setTimeout(() => liveAlwaysTick().catch(() => {}), 25_000);
  setInterval(() => liveAlwaysTick().catch(() => {}), LIVE_SLOT_ALWAYS_EVERY_MS);

  // Idle workspaces stopped, by the lease holder (step 11): once a minute is finer than the 45 it waits.
  setInterval(() => idleStopTick().catch((e) => console.error('[dev-api] idle stop tick failed:', e.message || e)), 60_000);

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
  // Automations: the events log and its runs. Ticked in every process; recorded by the one holding
  // the lease, which it gives back on the way out so a rollout hands over in a look rather than in
  // the Lease's 45 s.
  setTimeout(() => automationTick().catch(() => {}), 8_000);
  // Workspace statuses: derived by the same process, once the lease is taken.
  setTimeout(() => workspaceStatusTick().catch(() => {}), 12_000);
  setInterval(() => workspaceStatusTick().catch((e) => console.error('[dev-api] workspace statuses tick failed:', e.message || e)), STATUS_TICK_MS);
  setInterval(() => automationTick().catch((e) => console.error('[dev-api] automations tick failed:', e.message || e)), AUTO_TICK_MS);
  // The events shadow (step B4c): the store's changes as events, by the same lease holder, never fired.
  setInterval(() => shadowTick().catch((e) => console.error('[dev-api] events shadow tick failed:', e.message || e)), SHADOW_TICK_MS);
  // The GitHub store is external-services-api's since step B1: every process follows its change
  // stream, to push what moved to the pages on its own hub, and the one holding the lease says who
  // wants what. See followGithub.
  setTimeout(() => followGithub().catch((e) => console.error('[dev-api] external-services-api\'s change stream stopped:', e.message || e)), 4_000);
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
